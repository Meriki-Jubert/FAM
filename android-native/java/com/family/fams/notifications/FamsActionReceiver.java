package com.family.fams.notifications;

import android.app.NotificationManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import org.json.JSONObject;

/**
 * Handles action buttons pressed directly on Android study alarm and timer notifications.
 */
public class FamsActionReceiver extends BroadcastReceiver {

    public static final String ACTION_START_TIMER = "com.family.fams.ACTION_START_TIMER";
    public static final String ACTION_SNOOZE = "com.family.fams.ACTION_SNOOZE";
    public static final String ACTION_SKIP = "com.family.fams.ACTION_SKIP";
    public static final String ACTION_TIMER_PAUSE = "com.family.fams.ACTION_TIMER_PAUSE";
    public static final String ACTION_TIMER_RESUME = "com.family.fams.ACTION_TIMER_RESUME";
    public static final String ACTION_TIMER_STOP = "com.family.fams.ACTION_TIMER_STOP";
    public static final String ACTION_ENERGY_LOW = "com.family.fams.ACTION_ENERGY_LOW";
    public static final String ACTION_ENERGY_OK = "com.family.fams.ACTION_ENERGY_OK";
    public static final String ACTION_ENERGY_HIGH = "com.family.fams.ACTION_ENERGY_HIGH";
    public static final String EXTRA_NOTIF_ID = "notif_id";

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent.getAction();
        if (action == null) return;

        int notifId = intent.getIntExtra(EXTRA_NOTIF_ID, -1);
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (notifId >= 0 && nm != null && (
            ACTION_START_TIMER.equals(action)
                || ACTION_SNOOZE.equals(action)
                || ACTION_SKIP.equals(action)
                || ACTION_ENERGY_LOW.equals(action)
                || ACTION_ENERGY_OK.equals(action)
                || ACTION_ENERGY_HIGH.equals(action)
        )) {
            nm.cancel(notifId);
        }

        try {
            if (ACTION_SNOOZE.equals(action)) {
                String alarmId = intent.getStringExtra(FamsAlarmReceiver.EXTRA_ALARM_ID);
                String snoozeId = (alarmId != null ? alarmId : "study") + ":snooze";
                Intent next = new Intent(context, FamsAlarmReceiver.class);
                next.putExtra(FamsAlarmReceiver.EXTRA_ALARM_ID, snoozeId);
                next.putExtra(FamsAlarmReceiver.EXTRA_KIND, "start");
                next.putExtra(FamsAlarmReceiver.EXTRA_ITEM_ID, intent.getStringExtra(FamsAlarmReceiver.EXTRA_ITEM_ID));
                next.putExtra(FamsAlarmReceiver.EXTRA_COURSE_CODE, intent.getStringExtra(FamsAlarmReceiver.EXTRA_COURSE_CODE));
                next.putExtra(FamsAlarmReceiver.EXTRA_COURSE_NAME, intent.getStringExtra(FamsAlarmReceiver.EXTRA_COURSE_NAME));
                next.putExtra(FamsAlarmReceiver.EXTRA_TITLE, intent.getStringExtra(FamsAlarmReceiver.EXTRA_TITLE));
                next.putExtra(FamsAlarmReceiver.EXTRA_MESSAGE, "Snoozed reminder · ready to start!");
                next.putExtra(FamsAlarmReceiver.EXTRA_TARGET_TAB, "planner");
                long triggerAtMs = System.currentTimeMillis() + (10L * 60L * 1000L);
                FamsAlarmReceiver.scheduleExact(context, triggerAtMs, next, PrefsStore.requestCodeForKey(snoozeId));
                return;
            }

            if (ACTION_SKIP.equals(action)) {
                JSONObject nav = new JSONObject();
                nav.put("type", "action");
                nav.put("action", "skip_block");
                nav.put("itemId", intent.getStringExtra(FamsAlarmReceiver.EXTRA_ITEM_ID));
                nav.put("courseCode", intent.getStringExtra(FamsAlarmReceiver.EXTRA_COURSE_CODE));
                nav.put("targetTab", "planner");
                PrefsStore.setPendingNavigationJson(context, nav.toString());
                return;
            }

            if (ACTION_START_TIMER.equals(action)) {
                String courseCode = intent.getStringExtra(FamsAlarmReceiver.EXTRA_COURSE_CODE);
                String courseName = intent.getStringExtra(FamsAlarmReceiver.EXTRA_COURSE_NAME);
                String itemId = intent.getStringExtra(FamsAlarmReceiver.EXTRA_ITEM_ID);

                JSONObject nav = new JSONObject();
                nav.put("type", "action");
                nav.put("action", "start_timer");
                nav.put("itemId", itemId != null ? itemId : "");
                nav.put("courseCode", courseCode != null ? courseCode : "");
                nav.put("courseName", courseName != null ? courseName : "");
                nav.put("targetTab", "focus");
                PrefsStore.setPendingNavigationJson(context, nav.toString());

                Intent launch = context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
                if (launch != null) {
                    launch.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                    launch.putExtra("fams_target_tab", "focus");
                    launch.putExtra("fams_action", "start_timer");
                    launch.putExtra("fams_course_code", courseCode);
                    launch.putExtra("fams_course_name", courseName);
                    launch.putExtra("fams_item_id", itemId);
                    context.startActivity(launch);
                }
                return;
            }

            if (ACTION_TIMER_PAUSE.equals(action) || ACTION_TIMER_RESUME.equals(action) || ACTION_TIMER_STOP.equals(action)) {
                JSONObject nav = new JSONObject();
                nav.put("type", "action");
                nav.put("action", ACTION_TIMER_PAUSE.equals(action) ? "timer_pause" : ACTION_TIMER_RESUME.equals(action) ? "timer_resume" : "timer_stop");
                nav.put("targetTab", "focus");
                PrefsStore.setPendingNavigationJson(context, nav.toString());

                if (ACTION_TIMER_STOP.equals(action)) {
                    FamsTimerService.stopTimer(context);
                } else {
                    JSONObject timer = PrefsStore.getActiveTimer(context);
                    if (timer != null) {
                        timer.put("status", ACTION_TIMER_PAUSE.equals(action) ? "paused" : "running");
                        PrefsStore.setActiveTimerJson(context, timer.toString());
                        FamsTimerService.startOrUpdate(context, timer);
                    }
                }
                return;
            }

            if (ACTION_ENERGY_LOW.equals(action) || ACTION_ENERGY_OK.equals(action) || ACTION_ENERGY_HIGH.equals(action)) {
                String energy = ACTION_ENERGY_LOW.equals(action)
                    ? "low"
                    : ACTION_ENERGY_HIGH.equals(action)
                        ? "high"
                        : "ok";
                JSONObject pending = PrefsStore.getPendingAutoReturnJson(context);
                if (pending == null) {
                    HomeArrivalEvaluator.DoualaClock clock = HomeArrivalEvaluator.getDoualaClock(System.currentTimeMillis());
                    pending = new JSONObject();
                    pending.put("planDate", clock.dateKey);
                    pending.put("returnTime", clock.hhmm);
                    pending.put("submittedPreFill", false);
                }
                pending.put("energy", energy);
                PrefsStore.setPendingAutoReturnJson(context, pending.toString());
                // Flush right away via WorkManager (keeps exact phone arrival time if delayed)
                FamsHomeCheckWorker.enqueueOneShot(context, false, true);
            }
        } catch (Exception ignored) {}
    }
}
