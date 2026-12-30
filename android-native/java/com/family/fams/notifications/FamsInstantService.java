package com.family.fams.notifications;

import android.app.Notification;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Optional "Instant mode" foreground service (OFF by default).
 * Holds a lightweight SSE connection to the home LAN FAMS server so alerts arrive within seconds.
 * Stays silent with exponential backoff when away from home Wi-Fi.
 */
public class FamsInstantService extends Service {

    private static final int NOTIFICATION_ID = 41002;
    private volatile boolean running = false;
    private Thread workerThread;
    private ExecutorService syncExecutor;
    private volatile HttpURLConnection activeConnection;

    public static void start(Context context) {
        if (!PrefsStore.isSignedIn(context) || !PrefsStore.isInstantModeEnabled(context)) {
            return;
        }
        Intent intent = new Intent(context, FamsInstantService.class);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent);
            } else {
                context.startService(intent);
            }
        } catch (Exception ignored) {}
    }

    public static void stop(Context context) {
        try {
            context.stopService(new Intent(context, FamsInstantService.class));
        } catch (Exception ignored) {}
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        NotificationChannels.ensureAll(this);
        if (!PrefsStore.isSignedIn(this) || !PrefsStore.isInstantModeEnabled(this)) {
            stopSelf();
            return START_NOT_STICKY;
        }

        Intent openIntent = getPackageManager().getLaunchIntentForPackage(getPackageName());
        if (openIntent != null) {
            openIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            openIntent.putExtra("fams_target_tab", "account");
        }
        PendingIntent openPi = openIntent != null
            ? PendingIntent.getActivity(this, NOTIFICATION_ID, openIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE)
            : null;

        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, NotificationChannels.INSTANT_SERVICE)
            .setSmallIcon(android.R.drawable.ic_popup_sync)
            .setContentTitle("FAMS Instant mode")
            .setContentText("Listening for live updates on home Wi-Fi")
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setVisibility(Notification.VISIBILITY_SECRET);
        if (openPi != null) {
            builder.setContentIntent(openPi);
        }

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                startForeground(NOTIFICATION_ID, builder.build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            } else {
                startForeground(NOTIFICATION_ID, builder.build());
            }
        } catch (Exception ignored) {
            stopSelf();
            return START_NOT_STICKY;
        }

        if (!running) {
            running = true;
            syncExecutor = Executors.newSingleThreadExecutor();
            workerThread = new Thread(this::runStreamLoop, "fams-instant-sse");
            workerThread.setDaemon(true);
            workerThread.start();
        }
        return START_STICKY;
    }

    private void runStreamLoop() {
        long backoffMs = 15_000L;
        while (running && PrefsStore.isSignedIn(this) && PrefsStore.isInstantModeEnabled(this)) {
            String serverUrl = PrefsStore.getServerUrl(this);
            String token = PrefsStore.getMobileToken(this);
            if (!serverUrl.toLowerCase().startsWith("https://") || token.isEmpty()) {
                break;
            }

            HttpURLConnection conn = null;
            try {
                URL url = new URL(serverUrl + "/api/app/notifications/stream");
                conn = (HttpURLConnection) url.openConnection();
                activeConnection = conn;
                conn.setRequestMethod("GET");
                conn.setConnectTimeout(8000);
                conn.setReadTimeout(65_000);
                conn.setRequestProperty("Authorization", "Bearer " + token);
                conn.setRequestProperty("X-Fams-Client", "capacitor");
                conn.setRequestProperty("Accept", "text/event-stream");

                int code = conn.getResponseCode();
                if (code == 401 || code == 403) {
                    break;
                }
                if (code == 200) {
                    backoffMs = 15_000L;
                    try (BufferedReader reader = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                        String line;
                        while (running && (line = reader.readLine()) != null) {
                            if (line.startsWith("event:")) {
                                String eventName = line.substring(6).trim();
                                if ("notify".equals(eventName) || "ready".equals(eventName)) {
                                    ExecutorService exec = syncExecutor;
                                    if (exec != null && !exec.isShutdown()) {
                                        exec.execute(() -> FamsSyncWorker.syncNow(FamsInstantService.this));
                                    } else {
                                        FamsSyncWorker.enqueueOneShot(this);
                                    }
                                }
                            }
                        }
                    }
                }
            } catch (Exception ignored) {
                // Away from home Wi-Fi or connection reset — stay silent and back off
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
                activeConnection = null;
            }

            if (!running) break;
            try {
                Thread.sleep(backoffMs);
            } catch (InterruptedException ignored) {
                break;
            }
            backoffMs = Math.min(180_000L, backoffMs * 2L);
        }
        stopSelf();
    }

    @Override
    public void onDestroy() {
        running = false;
        HttpURLConnection conn = activeConnection;
        if (conn != null) {
            conn.disconnect();
        }
        if (workerThread != null) {
            workerThread.interrupt();
        }
        if (syncExecutor != null) {
            syncExecutor.shutdownNow();
            syncExecutor = null;
        }
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
