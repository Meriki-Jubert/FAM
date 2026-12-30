package com.family.fams.notifications;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;

/**
 * Registers the 6 user-facing FAMS Android notification channels plus silent
 * foreground channels for the ongoing study timer and optional Instant Mode.
 */
public final class NotificationChannels {

    public static final String STUDY_ALARMS = "study_alarms";
    public static final String STUDY_ALARMS_LOUD = "study_alarms_loud";
    public static final String RESULTS = "results";
    public static final String PARENT_ACTIVITY = "parent_activity";
    public static final String ACHIEVEMENTS = "achievements";
    public static final String DEADLINES = "deadlines";
    public static final String SYSTEM = "system";
    public static final String TIMER_ONGOING = "fams_timer_ongoing";
    public static final String INSTANT_SERVICE = "fams_instant_service";

    private NotificationChannels() {}

    public static void ensureAll(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return;
        }
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null) {
            return;
        }

        // 1. Study alarms (default normal notification sound)
        NotificationChannel studyAlarms = new NotificationChannel(
            STUDY_ALARMS,
            "Study alarms",
            NotificationManager.IMPORTANCE_HIGH
        );
        studyAlarms.setDescription("Heads-up reminders and scheduled study session alerts");
        studyAlarms.enableVibration(true);
        studyAlarms.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        manager.createNotificationChannel(studyAlarms);

        // Optional full alarm sound variant (only used if the student opts in)
        NotificationChannel studyAlarmsLoud = new NotificationChannel(
            STUDY_ALARMS_LOUD,
            "Study alarms (full alarm sound)",
            NotificationManager.IMPORTANCE_HIGH
        );
        studyAlarmsLoud.setDescription("Uses alarm ringtone sound for study session start alerts");
        studyAlarmsLoud.enableVibration(true);
        studyAlarmsLoud.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        Uri alarmSound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM);
        if (alarmSound == null) {
            alarmSound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
        }
        if (alarmSound != null) {
            AudioAttributes attrs = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build();
            studyAlarmsLoud.setSound(alarmSound, attrs);
        }
        manager.createNotificationChannel(studyAlarmsLoud);

        // 2. Results (private on lock screen — hides marks and GPA)
        NotificationChannel results = new NotificationChannel(
            RESULTS,
            "Results",
            NotificationManager.IMPORTANCE_DEFAULT
        );
        results.setDescription("New results, verifications, GPA updates, and edits");
        results.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        manager.createNotificationChannel(results);

        // 3. Parent activity (private on lock screen)
        NotificationChannel parentActivity = new NotificationChannel(
            PARENT_ACTIVITY,
            "Parent activity",
            NotificationManager.IMPORTANCE_DEFAULT
        );
        parentActivity.setDescription("Comments, replies, study sessions, and summaries");
        parentActivity.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        manager.createNotificationChannel(parentActivity);

        // 4. Achievements
        NotificationChannel achievements = new NotificationChannel(
            ACHIEVEMENTS,
            "Achievements",
            NotificationManager.IMPORTANCE_DEFAULT
        );
        achievements.setDescription("Streaks, badges, weekly champions, family goals, and Wrapped");
        achievements.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        manager.createNotificationChannel(achievements);

        // 5. Deadlines
        NotificationChannel deadlines = new NotificationChannel(
            DEADLINES,
            "Deadlines",
            NotificationManager.IMPORTANCE_HIGH
        );
        deadlines.setDescription("Exams, assignments, CA reminders, resits, and morning planner");
        deadlines.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        manager.createNotificationChannel(deadlines);

        // 6. System
        NotificationChannel system = new NotificationChannel(
            SYSTEM,
            "System",
            NotificationManager.IMPORTANCE_DEFAULT
        );
        system.setDescription("App updates, backups, storage, AI status, and security notices");
        system.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        manager.createNotificationChannel(system);

        // Silent persistent channel for ongoing study timer
        NotificationChannel timerOngoing = new NotificationChannel(
            TIMER_ONGOING,
            "Active study timer",
            NotificationManager.IMPORTANCE_LOW
        );
        timerOngoing.setDescription("Shows pause and stop controls while a study timer runs");
        timerOngoing.setShowBadge(false);
        timerOngoing.setSound(null, null);
        timerOngoing.enableVibration(false);
        timerOngoing.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        manager.createNotificationChannel(timerOngoing);

        // Silent persistent channel for optional Instant Mode foreground service
        NotificationChannel instantSvc = new NotificationChannel(
            INSTANT_SERVICE,
            "Instant sync service",
            NotificationManager.IMPORTANCE_MIN
        );
        instantSvc.setDescription("Keeps a lightweight home Wi-Fi connection when Instant Mode is on");
        instantSvc.setShowBadge(false);
        instantSvc.setSound(null, null);
        instantSvc.enableVibration(false);
        instantSvc.setLockscreenVisibility(Notification.VISIBILITY_SECRET);
        manager.createNotificationChannel(instantSvc);
    }

    public static String resolveChannelId(String channelKey, boolean useFullAlarmSound) {
        if (channelKey == null) return SYSTEM;
        switch (channelKey) {
            case STUDY_ALARMS:
                return useFullAlarmSound ? STUDY_ALARMS_LOUD : STUDY_ALARMS;
            case RESULTS:
                return RESULTS;
            case PARENT_ACTIVITY:
                return PARENT_ACTIVITY;
            case ACHIEVEMENTS:
                return ACHIEVEMENTS;
            case DEADLINES:
                return DEADLINES;
            default:
                return SYSTEM;
        }
    }
}
