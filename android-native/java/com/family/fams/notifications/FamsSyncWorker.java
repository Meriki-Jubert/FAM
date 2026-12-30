package com.family.fams.notifications;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;
import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * WorkManager background sync worker (15-min minimum periodic + one-shot on app open/Wi-Fi return).
 * Stays completely silent when the home LAN server is unreachable and never dumps stale bursts.
 */
public class FamsSyncWorker extends Worker {

    public static final String UNIQUE_WORK_NAME = "fams_notif_sync_periodic";
    private static final String UNIQUE_ONESHOT_NAME = "fams_notif_sync_oneshot";

    public FamsSyncWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    public static void schedulePeriodic(Context context) {
        if (!PrefsStore.isSignedIn(context)) {
            return;
        }
        Constraints constraints = new Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build();
        PeriodicWorkRequest request = new PeriodicWorkRequest.Builder(
            FamsSyncWorker.class,
            15,
            TimeUnit.MINUTES
        )
            .setConstraints(constraints)
            .build();
        WorkManager.getInstance(context.getApplicationContext()).enqueueUniquePeriodicWork(
            UNIQUE_WORK_NAME,
            ExistingPeriodicWorkPolicy.KEEP,
            request
        );
    }

    public static void enqueueOneShot(Context context) {
        if (!PrefsStore.isSignedIn(context)) {
            return;
        }
        Constraints constraints = new Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build();
        OneTimeWorkRequest request = new OneTimeWorkRequest.Builder(FamsSyncWorker.class)
            .setConstraints(constraints)
            .build();
        WorkManager.getInstance(context.getApplicationContext()).enqueueUniqueWork(
            UNIQUE_ONESHOT_NAME,
            ExistingWorkPolicy.REPLACE,
            request
        );
    }

    @NonNull
    @Override
    public Result doWork() {
        syncNow(getApplicationContext());
        return Result.success();
    }

    /**
     * Synchronized immediate feed sync shared by WorkManager and Instant Mode SSE service.
     * Prevents overlapping fetches from racing on seen-event state.
     */
    public static synchronized void syncNow(Context context) {
        if (context == null) return;
        Context appContext = context.getApplicationContext();
        String expectedUserId = PrefsStore.getUserId(appContext);
        String serverUrl = PrefsStore.getServerUrl(appContext);
        String token = PrefsStore.getMobileToken(appContext);

        if (expectedUserId.isEmpty() || serverUrl.isEmpty() || token.isEmpty()) {
            return;
        }
        if (!serverUrl.toLowerCase().startsWith("https://")) {
            return;
        }

        NotificationChannels.ensureAll(appContext);
        if (PrefsStore.isStudentRole(appContext)) {
            FamsHomeCheckWorker.submitPendingAutoReturn(appContext);
        }
        HttpURLConnection conn = null;
        try {
            URL url = new URL(serverUrl + "/api/app/notifications/feed?limit=50");
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(10000);
            conn.setRequestProperty("Authorization", "Bearer " + token);
            conn.setRequestProperty("X-Fams-Client", "capacitor");
            conn.setRequestProperty("Accept", "application/json");

            int code = conn.getResponseCode();
            if (code == 401 || code == 403) {
                // Token expired or revoked — stop posting until user signs in again
                return;
            }
            if (code < 200 || code >= 300) {
                // Server unreachable or temporary error — stay silent
                return;
            }

            String body = readStream(conn.getInputStream());
            JSONObject root = new JSONObject(body);

            // Safety check: confirm logout/user switch didn't happen while fetching
            if (!expectedUserId.equals(PrefsStore.getUserId(appContext))) {
                return;
            }

            String serverNow = root.optString("serverNow", "");
            if (!serverNow.isEmpty()) {
                PrefsStore.setLastSyncAt(appContext, serverNow);
            }

            JSONObject prefs = root.optJSONObject("preferences");
            if (prefs != null) {
                PrefsStore.setPreferencesJson(appContext, prefs.toString());
            }

            JSONObject plan = root.optJSONObject("deliveryPlan");
            if (plan == null) {
                return;
            }

            JSONArray pushGroups = plan.optJSONArray("pushGroups");
            JSONArray ackIds = new JSONArray();
            int nonAlarmPushed = 0;

            if (pushGroups != null) {
                NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
                for (int i = 0; i < pushGroups.length(); i++) {
                    JSONObject group = pushGroups.optJSONObject(i);
                    if (group == null) continue;
                    JSONArray eventIds = group.optJSONArray("eventIds");
                    boolean anyUnseen = false;
                    if (eventIds != null) {
                        for (int j = 0; j < eventIds.length(); j++) {
                            String eid = eventIds.optString(j, "");
                            if (!eid.isEmpty() && !PrefsStore.hasSeenEvent(context, eid)) {
                                anyUnseen = true;
                            }
                        }
                    }
                    if (!anyUnseen) {
                        continue;
                    }

                    String channelKey = group.optString("channel", NotificationChannels.SYSTEM);
                    String title = group.optString("title", "FAMS update");
                    String message = group.optString("message", "Open FAMS to view details.");
                    String lockTitle = group.optString("lockScreenTitle", "FAMS update");
                    String lockMsg = group.optString("lockScreenMessage", "Open FAMS to view details securely.");
                    String targetTab = group.optString("targetTab", "home");
                    String studentId = group.isNull("relatedStudentId") ? "" : group.optString("relatedStudentId", "");
                    String resultId = group.isNull("relatedResultId") ? "" : group.optString("relatedResultId", "");
                    String groupId = group.optString("groupId", title);

                    String channelId = NotificationChannels.resolveChannelId(
                        channelKey,
                        PrefsStore.isAlarmSoundFull(context)
                    );
                    int notifId = PrefsStore.requestCodeForKey("srv:" + groupId);

                    Intent launch = context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
                    if (launch != null) {
                        launch.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                        launch.putExtra("fams_target_tab", targetTab);
                        if (!studentId.isEmpty()) launch.putExtra("fams_student_id", studentId);
                        if (!resultId.isEmpty()) launch.putExtra("fams_result_id", resultId);
                    }
                    PendingIntent contentPi = launch != null
                        ? PendingIntent.getActivity(
                            context,
                            notifId,
                            launch,
                            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
                        )
                        : null;

                    Notification publicVersion = new NotificationCompat.Builder(context, channelId)
                        .setSmallIcon(android.R.drawable.ic_dialog_info)
                        .setContentTitle(lockTitle)
                        .setContentText(lockMsg)
                        .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                        .build();

                    NotificationCompat.Builder builder = new NotificationCompat.Builder(context, channelId)
                        .setSmallIcon(android.R.drawable.ic_dialog_info)
                        .setContentTitle(title)
                        .setContentText(message)
                        .setStyle(new NotificationCompat.BigTextStyle().bigText(message))
                        .setPriority(NotificationChannels.DEADLINES.equals(channelKey)
                            ? NotificationCompat.PRIORITY_HIGH
                            : NotificationCompat.PRIORITY_DEFAULT)
                        .setVisibility(Notification.VISIBILITY_PRIVATE)
                        .setPublicVersion(publicVersion)
                        .setAutoCancel(true);

                    if (contentPi != null) {
                        builder.setContentIntent(contentPi);
                    }

                    if (nm != null) {
                        nm.notify(notifId, builder.build());
                    }

                    if (!NotificationChannels.STUDY_ALARMS.equals(channelKey)) {
                        nonAlarmPushed += 1;
                    }
                    if (eventIds != null) {
                        for (int j = 0; j < eventIds.length(); j++) {
                            String eid = eventIds.optString(j, "");
                            if (!eid.isEmpty()) {
                                PrefsStore.markEventSeen(context, eid);
                                ackIds.put(eid);
                            }
                        }
                    }
                }
            }

            if (ackIds.length() > 0) {
                postAck(serverUrl, token, ackIds, nonAlarmPushed);
            }
        } catch (Exception ignored) {
            // Away from home Wi-Fi or server offline — stay completely silent and try next cycle
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }

    private static void postAck(String serverUrl, String token, JSONArray deliveredIds, int nonAlarmPushed) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(serverUrl + "/api/app/notifications/ack");
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(6000);
            conn.setReadTimeout(8000);
            conn.setDoOutput(true);
            conn.setRequestProperty("Authorization", "Bearer " + token);
            conn.setRequestProperty("X-Fams-Client", "capacitor");
            conn.setRequestProperty("Content-Type", "application/json");

            JSONObject payload = new JSONObject();
            payload.put("deliveredIds", deliveredIds);
            payload.put("pushedNonAlarmCount", nonAlarmPushed);
            byte[] bytes = payload.toString().getBytes(StandardCharsets.UTF_8);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(bytes);
            }
            conn.getResponseCode();
        } catch (Exception ignored) {
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static String readStream(InputStream is) throws Exception {
        StringBuilder sb = new StringBuilder();
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) {
                sb.append(line);
            }
        }
        return sb.toString();
    }
}
