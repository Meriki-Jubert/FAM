package com.family.fams.notifications;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Fires offline-capable study block alarms (10-min heads-up, start with Start/Snooze/Skip)
 * and timer events (45-min "Still studying?", break over, auto-stopped).
 */
public class FamsAlarmReceiver extends BroadcastReceiver {

    public static final String EXTRA_ALARM_ID = "alarm_id";
    public static final String EXTRA_KIND = "kind";
    public static final String EXTRA_ITEM_ID = "item_id";
    public static final String EXTRA_COURSE_CODE = "course_code";
    public static final String EXTRA_COURSE_NAME = "course_name";
    public static final String EXTRA_TITLE = "title";
    public static final String EXTRA_MESSAGE = "message";
    public static final String EXTRA_TARGET_TAB = "target_tab";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (!PrefsStore.isSignedIn(context)) {
            return;
        }
        NotificationChannels.ensureAll(context);
        if (!PrefsStore.isStudyAlarmsEnabled(context)) {
            return;
        }

        String alarmId = intent.getStringExtra(EXTRA_ALARM_ID);
        String kind = intent.getStringExtra(EXTRA_KIND);
        String itemId = intent.getStringExtra(EXTRA_ITEM_ID);
        String courseCode = intent.getStringExtra(EXTRA_COURSE_CODE);
        String courseName = intent.getStringExtra(EXTRA_COURSE_NAME);
        String title = intent.getStringExtra(EXTRA_TITLE);
        String message = intent.getStringExtra(EXTRA_MESSAGE);
        String targetTab = intent.getStringExtra(EXTRA_TARGET_TAB);

        if (title == null || title.isEmpty()) {
            title = "Study reminder";
        }
        if (message == null || message.isEmpty()) {
            message = "Open FAMS to continue your study plan.";
        }
        if (targetTab == null || targetTab.isEmpty()) {
            targetTab = "planner";
        }

        boolean useFullAlarmSound = "start".equals(kind) && PrefsStore.isAlarmSoundFull(context);
        String channelId = NotificationChannels.resolveChannelId(NotificationChannels.STUDY_ALARMS, useFullAlarmSound);
        int notifId = PrefsStore.requestCodeForKey(alarmId != null ? alarmId : title);

        Intent openIntent = context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
        if (openIntent != null) {
            openIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            openIntent.putExtra("fams_target_tab", targetTab);
            if (itemId != null) openIntent.putExtra("fams_item_id", itemId);
        }
        PendingIntent contentPending = openIntent != null
            ? PendingIntent.getActivity(
                context,
                notifId,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            )
            : null;

        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, channelId)
            .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
            .setContentTitle(title)
            .setContentText(message)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(message))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory("start".equals(kind) ? NotificationCompat.CATEGORY_ALARM : NotificationCompat.CATEGORY_REMINDER)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setAutoCancel(true);

        if (contentPending != null) {
            builder.setContentIntent(contentPending);
        }

        if ("start".equals(kind)) {
            Intent startIntent = new Intent(context, FamsActionReceiver.class);
            startIntent.setAction(FamsActionReceiver.ACTION_START_TIMER);
            startIntent.putExtra(FamsActionReceiver.EXTRA_NOTIF_ID, notifId);
            startIntent.putExtra(EXTRA_ITEM_ID, itemId);
            startIntent.putExtra(EXTRA_COURSE_CODE, courseCode);
            startIntent.putExtra(EXTRA_COURSE_NAME, courseName);
            PendingIntent startPi = PendingIntent.getBroadcast(
                context,
                notifId + 1,
                startIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            );

            Intent snoozeIntent = new Intent(context, FamsActionReceiver.class);
            snoozeIntent.setAction(FamsActionReceiver.ACTION_SNOOZE);
            snoozeIntent.putExtra(FamsActionReceiver.EXTRA_NOTIF_ID, notifId);
            snoozeIntent.putExtra(EXTRA_ALARM_ID, alarmId);
            snoozeIntent.putExtra(EXTRA_ITEM_ID, itemId);
            snoozeIntent.putExtra(EXTRA_COURSE_CODE, courseCode);
            snoozeIntent.putExtra(EXTRA_COURSE_NAME, courseName);
            snoozeIntent.putExtra(EXTRA_TITLE, title);
            snoozeIntent.putExtra(EXTRA_MESSAGE, message);
            PendingIntent snoozePi = PendingIntent.getBroadcast(
                context,
                notifId + 2,
                snoozeIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            );

            Intent skipIntent = new Intent(context, FamsActionReceiver.class);
            skipIntent.setAction(FamsActionReceiver.ACTION_SKIP);
            skipIntent.putExtra(FamsActionReceiver.EXTRA_NOTIF_ID, notifId);
            skipIntent.putExtra(EXTRA_ITEM_ID, itemId);
            skipIntent.putExtra(EXTRA_COURSE_CODE, courseCode);
            PendingIntent skipPi = PendingIntent.getBroadcast(
                context,
                notifId + 3,
                skipIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            );

            builder.addAction(0, "Start timer", startPi);
            builder.addAction(0, "Snooze 10m", snoozePi);
            builder.addAction(0, "Skip", skipPi);
        }

        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.notify(notifId, builder.build());
        }
    }

    public static void scheduleExact(Context context, long triggerAtMs, Intent intent, int requestCode) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        PendingIntent pi = PendingIntent.getBroadcast(
            context,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                if (am.canScheduleExactAlarms()) {
                    am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pi);
                } else {
                    am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pi);
                }
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pi);
            } else {
                am.setExact(AlarmManager.RTC_WAKEUP, triggerAtMs, pi);
            }
        } catch (SecurityException e) {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pi);
        }
    }

    public static void rescheduleStoredAlarms(Context context) {
        if (!PrefsStore.isSignedIn(context) || !PrefsStore.isStudyAlarmsEnabled(context)) {
            return;
        }
        long now = System.currentTimeMillis();
        JSONArray alarms = PrefsStore.getScheduledAlarms(context);
        for (int i = 0; i < alarms.length(); i++) {
            JSONObject obj = alarms.optJSONObject(i);
            if (obj == null) continue;
            String alarmId = obj.optString("alarmId", "");
            long triggerAtMs = obj.optLong("triggerAtMs", 0L);
            if (alarmId.isEmpty() || triggerAtMs <= now + 5_000L) {
                continue;
            }
            Intent intent = new Intent(context, FamsAlarmReceiver.class);
            intent.putExtra(EXTRA_ALARM_ID, alarmId);
            intent.putExtra(EXTRA_KIND, obj.optString("kind", "start"));
            intent.putExtra(EXTRA_ITEM_ID, obj.optString("itemId", ""));
            intent.putExtra(EXTRA_COURSE_CODE, obj.optString("courseCode", ""));
            intent.putExtra(EXTRA_COURSE_NAME, obj.optString("courseName", ""));
            intent.putExtra(EXTRA_TITLE, obj.optString("title", "Study reminder"));
            intent.putExtra(EXTRA_MESSAGE, obj.optString("message", "Open FAMS to start studying."));
            intent.putExtra(EXTRA_TARGET_TAB, obj.optString("targetTab", "planner"));
            scheduleExact(context, triggerAtMs, intent, PrefsStore.requestCodeForKey(alarmId));
        }
    }
}
