package com.family.fams.notifications;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Restores notification channels, scheduled study alarms, WorkManager background sync,
 * and optional Instant Mode service after reboot, app update, or clock/timezone change.
 */
public class FamsBootReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent != null ? intent.getAction() : null;
        if (action == null) return;

        if (Intent.ACTION_BOOT_COMPLETED.equals(action)
            || Intent.ACTION_LOCKED_BOOT_COMPLETED.equals(action)
            || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)
            || Intent.ACTION_TIME_CHANGED.equals(action)
            || Intent.ACTION_TIMEZONE_CHANGED.equals(action)) {
            NotificationChannels.ensureAll(context);
            if (Intent.ACTION_BOOT_COMPLETED.equals(action)
                || Intent.ACTION_LOCKED_BOOT_COMPLETED.equals(action)) {
                PrefsStore.setHomeLastBootAtMs(context, System.currentTimeMillis());
            }
            if (!PrefsStore.isSignedIn(context)) {
                return;
            }
            FamsAlarmReceiver.rescheduleStoredAlarms(context);
            FamsSyncWorker.schedulePeriodic(context);
            FamsHomeCheckWorker.ensureActive(context);
            if (PrefsStore.isInstantModeEnabled(context)) {
                FamsInstantService.start(context);
            }
        }
    }
}
