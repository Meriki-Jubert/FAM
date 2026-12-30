package com.family.fams.notifications;

import android.Manifest;
import android.app.AlarmManager;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import org.json.JSONObject;

/**
 * Local Capacitor v8 plugin bridging JS <-> native Android notifications,
 * channels, permissions, exact study alarms, ongoing timer, WorkManager sync,
 * and optional Instant Mode foreground service. Zero Firebase / cloud push.
 */
@CapacitorPlugin(
    name = "FamsNotifications",
    permissions = {
        @Permission(strings = { Manifest.permission.POST_NOTIFICATIONS }, alias = "notifications")
    }
)
public class FamsNotificationsPlugin extends Plugin {

    @Override
    public void load() {
        NotificationChannels.ensureAll(getContext());
        captureIntentNavigation(getActivity() != null ? getActivity().getIntent() : null);
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        captureIntentNavigation(intent);
        String raw = PrefsStore.consumePendingNavigationJson(getContext());
        if (!raw.isEmpty()) {
            try {
                JSObject payload = new JSObject(raw);
                notifyListeners("notificationTap", payload, true);
            } catch (Exception ignored) {}
        }
    }

    private void captureIntentNavigation(Intent intent) {
        if (intent == null) return;
        String targetTab = intent.getStringExtra("fams_target_tab");
        if (targetTab == null || targetTab.isEmpty()) return;
        try {
            JSObject nav = new JSObject();
            String action = intent.getStringExtra("fams_action");
            nav.put("type", action != null && !action.isEmpty() ? "action" : "tap");
            nav.put("targetTab", targetTab);
            if (action != null && !action.isEmpty()) nav.put("action", action);
            String studentId = intent.getStringExtra("fams_student_id");
            if (studentId != null && !studentId.isEmpty()) nav.put("studentId", studentId);
            String resultId = intent.getStringExtra("fams_result_id");
            if (resultId != null && !resultId.isEmpty()) nav.put("resultId", resultId);
            String itemId = intent.getStringExtra("fams_item_id");
            if (itemId != null && !itemId.isEmpty()) nav.put("itemId", itemId);
            String courseCode = intent.getStringExtra("fams_course_code");
            if (courseCode != null && !courseCode.isEmpty()) nav.put("courseCode", courseCode);
            String courseName = intent.getStringExtra("fams_course_name");
            if (courseName != null && !courseName.isEmpty()) nav.put("courseName", courseName);
            PrefsStore.setPendingNavigationJson(getContext(), nav.toString());
            intent.removeExtra("fams_target_tab");
        } catch (Exception ignored) {}
    }

    @PluginMethod
    public void configureAuth(PluginCall call) {
        String serverUrl = call.getString("serverUrl", "");
        String mobileToken = call.getString("mobileToken", "");
        String userId = call.getString("userId", "");
        String userRole = call.getString("userRole", "");

        String previousUserId = PrefsStore.getUserId(getContext());
        if (!previousUserId.isEmpty() && !previousUserId.equals(userId)) {
            // Never let one user's queued alerts or alarms bleed into another account
            PrefsStore.clearAll(getContext());
        }

        PrefsStore.setAuthConfig(getContext(), serverUrl, mobileToken, userId);
        if (!userRole.isEmpty()) {
            PrefsStore.setUserRole(getContext(), userRole);
        }
        NotificationChannels.ensureAll(getContext());
        if (PrefsStore.isSignedIn(getContext())) {
            FamsSyncWorker.schedulePeriodic(getContext());
            FamsSyncWorker.enqueueOneShot(getContext());
            FamsHomeCheckWorker.ensureActive(getContext());
            if (PrefsStore.isInstantModeEnabled(getContext())) {
                FamsInstantService.start(getContext());
            }
        }
        call.resolve();
    }

    @PluginMethod
    public void clearAll(PluginCall call) {
        PrefsStore.clearAll(getContext());
        call.resolve();
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        Context ctx = getContext();
        JSObject ret = new JSObject();
        ret.put("sdkInt", Build.VERSION.SDK_INT);
        boolean notifEnabled = NotificationManagerCompat.from(ctx).areNotificationsEnabled();
        String permState = Build.VERSION.SDK_INT >= 33
            ? (getPermissionState("notifications") == PermissionState.GRANTED ? "granted" : "denied")
            : (notifEnabled ? "granted" : "denied");
        ret.put("notificationsGranted", notifEnabled && "granted".equals(permState));
        ret.put("permissionState", permState);

        boolean exactAllowed = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
            exactAllowed = am != null && am.canScheduleExactAlarms();
        }
        ret.put("exactAlarmsAllowed", exactAllowed);

        boolean ignoringBattery = false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
            ignoringBattery = pm != null && pm.isIgnoringBatteryOptimizations(ctx.getPackageName());
        }
        ret.put("ignoringBatteryOptimizations", ignoringBattery);
        ret.put("lastSyncAt", PrefsStore.getLastSyncAt(ctx));
        ret.put("instantModeEnabled", PrefsStore.isInstantModeEnabled(ctx));
        call.resolve(ret);
    }

    @PluginMethod
    public void requestPermissions(PluginCall call) {
        if (Build.VERSION.SDK_INT < 33) {
            JSObject ret = new JSObject();
            ret.put("granted", NotificationManagerCompat.from(getContext()).areNotificationsEnabled());
            call.resolve(ret);
            return;
        }
        if (getPermissionState("notifications") == PermissionState.GRANTED) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            call.resolve(ret);
            return;
        }
        requestPermissionForAlias("notifications", call, "notificationsPermissionCallback");
    }

    @PermissionCallback
    private void notificationsPermissionCallback(PluginCall call) {
        JSObject ret = new JSObject();
        boolean granted = getPermissionState("notifications") == PermissionState.GRANTED
            && NotificationManagerCompat.from(getContext()).areNotificationsEnabled();
        ret.put("granted", granted);
        call.resolve(ret);
    }

    @PluginMethod
    public void openNotificationSettings(PluginCall call) {
        Context ctx = getContext();
        try {
            Intent intent = new Intent();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                intent.setAction(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
                intent.putExtra(Settings.EXTRA_APP_PACKAGE, ctx.getPackageName());
            } else {
                intent.setAction(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                intent.setData(Uri.parse("package:" + ctx.getPackageName()));
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
        } catch (Exception ignored) {}
        call.resolve();
    }

    @PluginMethod
    public void openExactAlarmSettings(PluginCall call) {
        Context ctx = getContext();
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                Intent intent = new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM);
                intent.setData(Uri.parse("package:" + ctx.getPackageName()));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(intent);
            }
        } catch (Exception ignored) {}
        call.resolve();
    }

    @PluginMethod
    public void openBatterySettings(PluginCall call) {
        Context ctx = getContext();
        try {
            Intent intent = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
        } catch (Exception ignored) {}
        call.resolve();
    }

    @PluginMethod
    public void setPreferences(PluginCall call) {
        JSObject prefs = call.getObject("preferences");
        if (prefs != null) {
            PrefsStore.setPreferencesJson(getContext(), prefs.toString());
            if (!PrefsStore.isStudyAlarmsEnabled(getContext())) {
                PrefsStore.cancelAllScheduledAlarms(getContext());
            } else {
                FamsAlarmReceiver.rescheduleStoredAlarms(getContext());
            }
            FamsHomeCheckWorker.ensureActive(getContext());
        }
        call.resolve();
    }

    @PluginMethod
    public void setRoutineSettings(PluginCall call) {
        JSObject settings = call.getObject("settings");
        if (settings != null) {
            PrefsStore.setRoutineSettingsJson(getContext(), settings.toString());
        }
        FamsHomeCheckWorker.ensureActive(getContext());
        call.resolve();
    }

    @PluginMethod
    public void scheduleStudyAlarms(PluginCall call) {
        JSArray alarms = call.getArray("alarms");
        PrefsStore.cancelAllScheduledAlarms(getContext());
        if (alarms == null) {
            PrefsStore.setScheduledAlarmsJson(getContext(), "[]");
            call.resolve();
            return;
        }
        PrefsStore.setScheduledAlarmsJson(getContext(), alarms.toString());
        FamsAlarmReceiver.rescheduleStoredAlarms(getContext());
        JSObject ret = new JSObject();
        ret.put("scheduledCount", alarms.length());
        call.resolve(ret);
    }

    @PluginMethod
    public void updateTimerNotification(PluginCall call) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("sessionId", call.getString("sessionId", ""));
            obj.put("courseCode", call.getString("courseCode", "Study"));
            obj.put("courseName", call.getString("courseName", ""));
            obj.put("status", call.getString("status", "running"));
            obj.put("elapsedSeconds", call.getLong("elapsedSeconds", 0L));
            obj.put("breakEndsAtMs", call.getLong("breakEndsAtMs", 0L));
            FamsTimerService.startOrUpdate(getContext(), obj);
        } catch (Exception ignored) {}
        call.resolve();
    }

    @PluginMethod
    public void stopTimerNotification(PluginCall call) {
        FamsTimerService.stopTimer(getContext());
        call.resolve();
    }

    @PluginMethod
    public void syncNow(PluginCall call) {
        final Context appContext = getContext().getApplicationContext();
        Thread t = new Thread(() -> FamsSyncWorker.syncNow(appContext), "fams-sync-now");
        t.setDaemon(true);
        t.start();
        call.resolve();
    }

    @PluginMethod
    public void setInstantMode(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        PrefsStore.setInstantModeEnabled(getContext(), enabled);
        if (enabled && PrefsStore.isSignedIn(getContext())) {
            FamsInstantService.start(getContext());
        } else {
            FamsInstantService.stop(getContext());
        }
        call.resolve();
    }

    @PluginMethod
    public void sendTestNotification(PluginCall call) {
        Context ctx = getContext();
        NotificationChannels.ensureAll(ctx);
        String title = call.getString("title", "FAMS notifications are working");
        String message = call.getString("message", "Local Android notification check succeeded.");
        int notifId = 41999;

        Intent launch = ctx.getPackageManager().getLaunchIntentForPackage(ctx.getPackageName());
        if (launch != null) {
            launch.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            launch.putExtra("fams_target_tab", "account");
        }
        PendingIntent pi = launch != null
            ? PendingIntent.getActivity(ctx, notifId, launch, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE)
            : null;

        NotificationCompat.Builder builder = new NotificationCompat.Builder(ctx, NotificationChannels.SYSTEM)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle(title)
            .setContentText(message)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setAutoCancel(true);
        if (pi != null) {
            builder.setContentIntent(pi);
        }

        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.notify(notifId, builder.build());
        }
        call.resolve();
    }

    @PluginMethod
    public void consumePendingNavigation(PluginCall call) {
        String raw = PrefsStore.consumePendingNavigationJson(getContext());
        if (raw.isEmpty()) {
            call.resolve(new JSObject());
            return;
        }
        try {
            call.resolve(new JSObject(raw));
        } catch (Exception e) {
            call.resolve(new JSObject());
        }
    }
}
