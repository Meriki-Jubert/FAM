package com.family.fams.notifications;

import android.app.AlarmManager;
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
import org.json.JSONObject;

/**
 * Ongoing foreground service showing Pause/Resume/Stop controls for the active study timer.
 * Schedules offline alarms for the 45-min "Still studying?" check-in, break over, and 3h auto-stop.
 */
public class FamsTimerService extends Service {

    private static final int NOTIFICATION_ID = 41001;
    public static final String EXTRA_TIMER_JSON = "timer_json";

    public static void startOrUpdate(Context context, JSONObject timerJson) {
        PrefsStore.setActiveTimerJson(context, timerJson.toString());
        Intent intent = new Intent(context, FamsTimerService.class);
        intent.putExtra(EXTRA_TIMER_JSON, timerJson.toString());
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent);
            } else {
                context.startService(intent);
            }
        } catch (Exception ignored) {}
    }

    public static void stopTimer(Context context) {
        PrefsStore.setActiveTimerJson(context, "");
        cancelTimerAlarms(context);
        try {
            context.stopService(new Intent(context, FamsTimerService.class));
        } catch (Exception ignored) {}
    }

    private static void cancelTimerAlarms(Context context) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        String[] keys = new String[] { "timer_still_studying_45", "timer_break_over", "timer_auto_stopped" };
        for (String key : keys) {
            Intent intent = new Intent(context, FamsAlarmReceiver.class);
            PendingIntent pi = PendingIntent.getBroadcast(
                context,
                PrefsStore.requestCodeForKey(key),
                intent,
                PendingIntent.FLAG_NO_CREATE | PendingIntent.FLAG_IMMUTABLE
            );
            if (pi != null) {
                am.cancel(pi);
                pi.cancel();
            }
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        NotificationChannels.ensureAll(this);
        String raw = intent != null ? intent.getStringExtra(EXTRA_TIMER_JSON) : null;
        if (raw == null || raw.isEmpty()) {
            JSONObject stored = PrefsStore.getActiveTimer(this);
            raw = stored != null ? stored.toString() : "";
        }
        if (raw.isEmpty() || !PrefsStore.isSignedIn(this)) {
            stopSelf();
            return START_NOT_STICKY;
        }

        try {
            JSONObject timer = new JSONObject(raw);
            String courseCode = timer.optString("courseCode", "Study");
            String courseName = timer.optString("courseName", "");
            String status = timer.optString("status", "running");
            long elapsedSeconds = timer.optLong("elapsedSeconds", 0L);
            long breakEndsAtMs = timer.optLong("breakEndsAtMs", 0L);
            boolean isRunning = "running".equalsIgnoreCase(status);

            Intent openIntent = getPackageManager().getLaunchIntentForPackage(getPackageName());
            if (openIntent != null) {
                openIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                openIntent.putExtra("fams_target_tab", "focus");
            }
            PendingIntent openPi = openIntent != null
                ? PendingIntent.getActivity(this, NOTIFICATION_ID, openIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE)
                : null;

            Intent toggleIntent = new Intent(this, FamsActionReceiver.class);
            toggleIntent.setAction(isRunning ? FamsActionReceiver.ACTION_TIMER_PAUSE : FamsActionReceiver.ACTION_TIMER_RESUME);
            PendingIntent togglePi = PendingIntent.getBroadcast(
                this,
                NOTIFICATION_ID + 1,
                toggleIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            );

            Intent stopIntent = new Intent(this, FamsActionReceiver.class);
            stopIntent.setAction(FamsActionReceiver.ACTION_TIMER_STOP);
            PendingIntent stopPi = PendingIntent.getBroadcast(
                this,
                NOTIFICATION_ID + 2,
                stopIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            );

            String title = isRunning ? "Studying · " + courseCode : "Paused · " + courseCode;
            String text = !courseName.isEmpty()
                ? courseName + (isRunning ? " · Timer running" : " · Timer paused")
                : (isRunning ? "Focus timer is running" : "Focus timer is paused");

            NotificationCompat.Builder builder = new NotificationCompat.Builder(this, NotificationChannels.TIMER_ONGOING)
                .setSmallIcon(android.R.drawable.ic_media_play)
                .setContentTitle(title)
                .setContentText(text)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .addAction(0, isRunning ? "Pause" : "Resume", togglePi)
                .addAction(0, "Stop", stopPi);

            if (isRunning) {
                builder.setUsesChronometer(true);
                builder.setWhen(System.currentTimeMillis() - (elapsedSeconds * 1000L));
            }
            if (openPi != null) {
                builder.setContentIntent(openPi);
            }

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                startForeground(NOTIFICATION_ID, builder.build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            } else {
                startForeground(NOTIFICATION_ID, builder.build());
            }

            cancelTimerAlarms(this);
            long now = System.currentTimeMillis();
            if (isRunning) {
                long remainingTo45 = (45L * 60L - elapsedSeconds) * 1000L;
                if (remainingTo45 > 5_000L) {
                    scheduleTimerAlert("timer_still_studying_45", now + remainingTo45, "Still studying?", "Quick check-in for " + courseCode + " — tap to keep your session running.");
                }
                long remainingTo3h = (180L * 60L - elapsedSeconds) * 1000L;
                if (remainingTo3h > 5_000L) {
                    scheduleTimerAlert("timer_auto_stopped", now + remainingTo3h, "Study timer auto-stopped", "Your " + courseCode + " session reached the 3-hour limit and was saved safely.");
                }
            } else if (breakEndsAtMs > now + 5_000L) {
                scheduleTimerAlert("timer_break_over", breakEndsAtMs, "Break over", "Ready to jump back into " + courseCode + "?");
            }
        } catch (Exception ignored) {
            stopSelf();
        }

        return START_STICKY;
    }

    private void scheduleTimerAlert(String key, long triggerAtMs, String title, String message) {
        Intent intent = new Intent(this, FamsAlarmReceiver.class);
        intent.putExtra(FamsAlarmReceiver.EXTRA_ALARM_ID, key);
        intent.putExtra(FamsAlarmReceiver.EXTRA_KIND, "timer");
        intent.putExtra(FamsAlarmReceiver.EXTRA_TITLE, title);
        intent.putExtra(FamsAlarmReceiver.EXTRA_MESSAGE, message);
        intent.putExtra(FamsAlarmReceiver.EXTRA_TARGET_TAB, "focus");
        FamsAlarmReceiver.scheduleExact(this, triggerAtMs, intent, PrefsStore.requestCodeForKey(key));
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
