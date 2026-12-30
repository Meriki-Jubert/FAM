package com.family.fams.notifications;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.os.Build;
import android.os.SystemClock;
import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.work.Data;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.ExistingWorkPolicy;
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
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;

/**
 * Backup WorkManager job + Wi-Fi PendingIntent handler for Phase 5 Auto Return Time.
 * - Uses ONLY Wi-Fi transport + FAMS HTTPS /health check (NO GPS, NO location permission).
 * - Preserves the phone's recorded arrival timestamp if the server call is delayed.
 * - Never overwrites a manual return time entry on the server.
 * - Never emits anything to parents.
 */
public class FamsHomeCheckWorker extends Worker {

    public static final String UNIQUE_PERIODIC_NAME = "fams_home_return_periodic";
    private static final String UNIQUE_ONESHOT_NAME = "fams_home_return_oneshot";
    private static final String KEY_TRIGGERED_BY_WIFI = "triggered_by_wifi";
    private static final String KEY_FLUSH_ONLY = "flush_only";
    public static final int WELCOME_HOME_NOTIF_ID = 41501;
    private static final int CALLBACK_REQ_CODE = 41502;

    public FamsHomeCheckWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    public static void ensureActive(Context context) {
        Context app = context.getApplicationContext();
        if (!PrefsStore.isSignedIn(app)
            || !PrefsStore.isStudentRole(app)
            || !PrefsStore.isAutoReturnTimeEnabled(app)) {
            cancelAll(app);
            return;
        }
        registerWifiCallback(app);
        schedulePeriodic(app);
    }

    public static void registerWifiCallback(Context context) {
        Context app = context.getApplicationContext();
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return;
        }
        try {
            ConnectivityManager cm = (ConnectivityManager) app.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return;
            PendingIntent pi = buildCallbackPendingIntent(app, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            // Unregister any previous callback first to stay idempotent
            try {
                cm.unregisterNetworkCallback(pi);
            } catch (Exception ignored) {}
            NetworkRequest req = new NetworkRequest.Builder()
                .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
                .build();
            cm.registerNetworkCallback(req, pi);
        } catch (Exception ignored) {}
    }

    public static void unregisterWifiCallback(Context context) {
        Context app = context.getApplicationContext();
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return;
        }
        try {
            ConnectivityManager cm = (ConnectivityManager) app.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return;
            PendingIntent pi = buildCallbackPendingIntent(app, PendingIntent.FLAG_NO_CREATE | PendingIntent.FLAG_IMMUTABLE);
            if (pi != null) {
                cm.unregisterNetworkCallback(pi);
                pi.cancel();
            }
        } catch (Exception ignored) {}
    }

    private static PendingIntent buildCallbackPendingIntent(Context app, int flags) {
        Intent intent = new Intent(app, FamsHomeArrivalReceiver.class);
        return PendingIntent.getBroadcast(app, CALLBACK_REQ_CODE, intent, flags);
    }

    public static void schedulePeriodic(Context context) {
        Context app = context.getApplicationContext();
        // Deliberately NO network constraint so periodic checks also observe leaving home (cellular / offline).
        PeriodicWorkRequest request = new PeriodicWorkRequest.Builder(
            FamsHomeCheckWorker.class,
            15,
            TimeUnit.MINUTES
        ).build();
        WorkManager.getInstance(app).enqueueUniquePeriodicWork(
            UNIQUE_PERIODIC_NAME,
            ExistingPeriodicWorkPolicy.KEEP,
            request
        );
    }

    public static void enqueueOneShot(Context context, boolean triggeredByWifiConnect, boolean flushOnly) {
        Context app = context.getApplicationContext();
        Data input = new Data.Builder()
            .putBoolean(KEY_TRIGGERED_BY_WIFI, triggeredByWifiConnect)
            .putBoolean(KEY_FLUSH_ONLY, flushOnly)
            .build();
        OneTimeWorkRequest request = new OneTimeWorkRequest.Builder(FamsHomeCheckWorker.class)
            .setInputData(input)
            .build();
        WorkManager.getInstance(app).enqueueUniqueWork(
            UNIQUE_ONESHOT_NAME,
            ExistingWorkPolicy.REPLACE,
            request
        );
    }

    public static void cancelAll(Context context) {
        Context app = context.getApplicationContext();
        unregisterWifiCallback(app);
        try {
            WorkManager wm = WorkManager.getInstance(app);
            wm.cancelUniqueWork(UNIQUE_PERIODIC_NAME);
            wm.cancelUniqueWork(UNIQUE_ONESHOT_NAME);
        } catch (Exception ignored) {}
    }

    @NonNull
    @Override
    public Result doWork() {
        Context context = getApplicationContext();
        if (!PrefsStore.isSignedIn(context) || !PrefsStore.isStudentRole(context)) {
            return Result.success();
        }

        boolean flushOnly = getInputData().getBoolean(KEY_FLUSH_ONLY, false);
        boolean triggeredByWifi = getInputData().getBoolean(KEY_TRIGGERED_BY_WIFI, false);

        // 1. Always retry any pending auto-return timestamp / energy selection first.
        submitPendingAutoReturn(context);

        if (flushOnly || !PrefsStore.isAutoReturnTimeEnabled(context)) {
            return Result.success();
        }

        // 2. Check Wi-Fi transport (NO GPS / NO location permission) and probe FAMS /health
        boolean onWifi = isConnectedToWifi(context);
        boolean serverReachable = onWifi && isFamsServerHealthy(PrefsStore.getServerUrl(context));

        HomeArrivalEvaluator.State current = new HomeArrivalEvaluator.State();
        current.lastSeenAtHomeMs = PrefsStore.getHomeLastSeenMs(context);
        current.awaySinceMs = PrefsStore.getHomeAwaySinceMs(context);
        current.lastBootAtMs = PrefsStore.getHomeLastBootAtMs(context);
        current.lastAutoReturnDateKey = PrefsStore.getHomeLastAutoReturnDateKey(context);
        current.isCurrentlyAtHome = PrefsStore.isHomeCurrentlyAtHome(context);

        long nowMs = System.currentTimeMillis();
        long elapsedMs = SystemClock.elapsedRealtime();

        HomeArrivalEvaluator.Decision decision = HomeArrivalEvaluator.evaluate(
            nowMs,
            elapsedMs,
            true,
            true,
            onWifi,
            serverReachable,
            triggeredByWifi,
            PrefsStore.getRoutineSettingsJson(context),
            current
        );

        PrefsStore.saveHomeArrivalState(
            context,
            decision.nextState.lastSeenAtHomeMs,
            decision.nextState.awaySinceMs,
            decision.nextState.isCurrentlyAtHome,
            decision.nextState.lastAutoReturnDateKey
        );

        if (!decision.shouldTrigger) {
            return Result.success();
        }

        // 3. Store the phone's exact arrival timestamp immediately before calling the server
        String detectedAtIso = formatIsoUtc(nowMs);
        try {
            JSONObject pending = new JSONObject();
            pending.put("planDate", decision.detectedDateKey);
            pending.put("returnTime", decision.detectedTimeHhmm);
            pending.put("detectedAtIso", detectedAtIso);
            pending.put("submittedPreFill", false);
            PrefsStore.setPendingAutoReturnJson(context, pending.toString());
        } catch (Exception ignored) {}

        // 4. Pre-fill today's return time on the server immediately if reachable.
        String serverStatus = postAutoReturn(
            context,
            decision.detectedDateKey,
            decision.detectedTimeHhmm,
            detectedAtIso,
            null
        );

        if ("skipped_manual".equals(serverStatus)) {
            // Student already entered today's return time manually -> stay quiet and clear pending.
            PrefsStore.setPendingAutoReturnJson(context, "");
            return Result.success();
        }

        if ("auto_filled".equals(serverStatus) || "already_auto_filled".equals(serverStatus) || "stale_day".equals(serverStatus)) {
            // Keep date/time saved in pendingAutoReturn until student taps Low / OK / High (or dismisses).
            try {
                JSONObject p = PrefsStore.getPendingAutoReturnJson(context);
                if (p != null) {
                    p.put("submittedPreFill", true);
                    PrefsStore.setPendingAutoReturnJson(context, p.toString());
                }
            } catch (Exception ignored) {}
        }

        if (!"stale_day".equals(serverStatus)) {
            showWelcomeHomeNotification(context, decision.detectedTimeHhmm);
        }

        return Result.success();
    }

    /**
     * Retries sending a queued arrival timestamp (or tapped Low/OK/High energy check-in) to the server.
     * Returns true when synced cleanly.
     */
    public static boolean submitPendingAutoReturn(Context context) {
        if (!PrefsStore.isSignedIn(context) || !PrefsStore.isStudentRole(context)) {
            return false;
        }
        JSONObject pending = PrefsStore.getPendingAutoReturnJson(context);
        if (pending == null) return false;

        String planDate = pending.optString("planDate", "");
        String returnTime = pending.optString("returnTime", "");
        String detectedAtIso = pending.optString("detectedAtIso", "");
        String energy = pending.optString("energy", "");
        boolean submittedPreFill = pending.optBoolean("submittedPreFill", false);

        if (planDate.isEmpty() || returnTime.isEmpty()) {
            PrefsStore.setPendingAutoReturnJson(context, "");
            return false;
        }
        if (energy.isEmpty() && submittedPreFill) {
            return true;
        }

        String status = postAutoReturn(context, planDate, returnTime, detectedAtIso, energy.isEmpty() ? null : energy);
        if (status == null) {
            // Server still unreachable / delayed — keep phone's exact timestamp for next retry
            return false;
        }

        if ("stale_day".equals(status) || "skipped_manual".equals(status)) {
            PrefsStore.setPendingAutoReturnJson(context, "");
            return true;
        }

        if (!energy.isEmpty()) {
            PrefsStore.setPendingAutoReturnJson(context, "");
            showPlanReadyNotification(context, energy);
            return true;
        }

        try {
            pending.put("submittedPreFill", true);
            PrefsStore.setPendingAutoReturnJson(context, pending.toString());
        } catch (Exception ignored) {}
        return true;
    }

    private static String postAutoReturn(
        Context context,
        String planDate,
        String returnTime,
        String detectedAtIso,
        String energy
    ) {
        String expectedUserId = PrefsStore.getUserId(context);
        String serverUrl = PrefsStore.getServerUrl(context);
        String token = PrefsStore.getMobileToken(context);
        if (expectedUserId.isEmpty() || !serverUrl.toLowerCase(Locale.US).startsWith("https://") || token.isEmpty()) {
            return null;
        }

        HttpURLConnection conn = null;
        try {
            URL url = new URL(serverUrl + "/api/app/notifications/auto-return");
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(6000);
            conn.setReadTimeout(12000);
            conn.setDoOutput(true);
            conn.setRequestProperty("Authorization", "Bearer " + token);
            conn.setRequestProperty("X-Fams-Client", "capacitor");
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("Accept", "application/json");

            JSONObject payload = new JSONObject();
            payload.put("planDate", planDate);
            payload.put("returnTime", returnTime);
            if (!detectedAtIso.isEmpty()) {
                payload.put("detectedAtIso", detectedAtIso);
            }
            if (energy != null && !energy.isEmpty()) {
                payload.put("energy", energy);
                payload.put("buildPlan", true);
            }

            byte[] bytes = payload.toString().getBytes(StandardCharsets.UTF_8);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(bytes);
            }
            int code = conn.getResponseCode();
            if (code == 401 || code == 403) {
                return "skipped_manual";
            }
            if (code < 200 || code >= 300) {
                return null;
            }
            if (!expectedUserId.equals(PrefsStore.getUserId(context))) {
                return null;
            }
            String body = readStream(conn.getInputStream());
            JSONObject resp = new JSONObject(body);
            return resp.optString("status", "auto_filled");
        } catch (Exception ignored) {
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    public static boolean isConnectedToWifi(Context context) {
        try {
            ConnectivityManager cm = (ConnectivityManager) context.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return false;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                Network active = cm.getActiveNetwork();
                if (active != null) {
                    NetworkCapabilities caps = cm.getNetworkCapabilities(active);
                    if (caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
                        return true;
                    }
                }
                for (Network net : cm.getAllNetworks()) {
                    NetworkCapabilities caps = cm.getNetworkCapabilities(net);
                    if (caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
                        return true;
                    }
                }
                return false;
            }
            return false;
        } catch (Exception e) {
            return false;
        }
    }

    private static boolean isFamsServerHealthy(String serverUrl) {
        if (serverUrl == null || !serverUrl.toLowerCase(Locale.US).startsWith("https://")) {
            return false;
        }
        HttpURLConnection conn = null;
        try {
            URL url = new URL(serverUrl + "/health");
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(5000);
            conn.setReadTimeout(5000);
            conn.setRequestProperty("X-Fams-Client", "capacitor");
            conn.setRequestProperty("Accept", "application/json");
            if (conn.getResponseCode() != 200) {
                return false;
            }
            String body = readStream(conn.getInputStream());
            JSONObject json = new JSONObject(body);
            return "fams".equals(json.optString("service")) && "ok".equals(json.optString("status"));
        } catch (Exception ignored) {
            return false;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static void showWelcomeHomeNotification(Context context, String returnTimeHhmm) {
        NotificationChannels.ensureAll(context);
        Intent launch = context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
        if (launch != null) {
            launch.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            launch.putExtra("fams_target_tab", "planner");
        }
        PendingIntent openPi = launch != null
            ? PendingIntent.getActivity(context, WELCOME_HOME_NOTIF_ID, launch, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE)
            : null;

        PendingIntent lowPi = buildEnergyActionPi(context, FamsActionReceiver.ACTION_ENERGY_LOW, 41511);
        PendingIntent okPi = buildEnergyActionPi(context, FamsActionReceiver.ACTION_ENERGY_OK, 41512);
        PendingIntent highPi = buildEnergyActionPi(context, FamsActionReceiver.ACTION_ENERGY_HIGH, 41513);

        Notification publicVersion = new NotificationCompat.Builder(context, NotificationChannels.STUDY_ALARMS)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle("Welcome home")
            .setContentText("Open FAMS to check in for today.")
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .build();

        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, NotificationChannels.STUDY_ALARMS)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle("Welcome home. How's your energy?")
            .setContentText("Return time filled at " + returnTimeHhmm + ". Tap Low, OK, or High to build today's plan.")
            .setStyle(new NotificationCompat.BigTextStyle()
                .bigText("Return time filled at " + returnTimeHhmm + " (you can edit it anytime). Tap Low, OK, or High to build today's plan."))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setPublicVersion(publicVersion)
            .setAutoCancel(true)
            .addAction(0, "Low", lowPi)
            .addAction(0, "OK", okPi)
            .addAction(0, "High", highPi);

        if (openPi != null) {
            builder.setContentIntent(openPi);
        }

        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.notify(WELCOME_HOME_NOTIF_ID, builder.build());
        }
    }

    private static void showPlanReadyNotification(Context context, String energy) {
        NotificationChannels.ensureAll(context);
        Intent launch = context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
        if (launch != null) {
            launch.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            launch.putExtra("fams_target_tab", "planner");
        }
        PendingIntent openPi = launch != null
            ? PendingIntent.getActivity(context, WELCOME_HOME_NOTIF_ID + 1, launch, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE)
            : null;

        String label = "high".equals(energy) ? "High" : "low".equals(energy) ? "Low" : "OK";
        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, NotificationChannels.STUDY_ALARMS)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle("Today's study plan is ready")
            .setContentText("Built for " + label + " energy. Tap to view or edit your return time.")
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setAutoCancel(true);
        if (openPi != null) {
            builder.setContentIntent(openPi);
        }

        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.notify(WELCOME_HOME_NOTIF_ID, builder.build());
        }
    }

    private static PendingIntent buildEnergyActionPi(Context context, String action, int reqCode) {
        Intent i = new Intent(context, FamsActionReceiver.class);
        i.setAction(action);
        i.putExtra(FamsActionReceiver.EXTRA_NOTIF_ID, WELCOME_HOME_NOTIF_ID);
        return PendingIntent.getBroadcast(context, reqCode, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private static String formatIsoUtc(long epochMs) {
        SimpleDateFormat sdf = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US);
        sdf.setTimeZone(TimeZone.getTimeZone("UTC"));
        return sdf.format(new Date(epochMs));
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
