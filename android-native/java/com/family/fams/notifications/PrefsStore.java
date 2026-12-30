package com.family.fams.notifications;

import android.app.AlarmManager;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import androidx.work.WorkManager;
import java.util.HashSet;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Private SharedPreferences store for Android notification state, auth config,
 * deduplication IDs, scheduled study alarms, and pending notification tap/action payloads.
 * Everything is wiped completely on logout so one user never sees another's alerts.
 */
public final class PrefsStore {

    private static final String PREF_NAME = "fams_android_notifications";
    private static final String KEY_SERVER_URL = "server_url";
    private static final String KEY_TOKEN = "mobile_token";
    private static final String KEY_USER_ID = "user_id";
    private static final String KEY_LAST_SYNC = "last_sync_at";
    private static final String KEY_SEEN_IDS = "seen_event_ids";
    private static final String KEY_ALARMS = "scheduled_alarms_json";
    private static final String KEY_PREFS = "prefs_json";
    private static final String KEY_INSTANT_MODE = "instant_mode_enabled";
    private static final String KEY_TIMER = "active_timer_json";
    private static final String KEY_PENDING_NAV = "pending_nav_json";
    private static final String KEY_USER_ROLE = "user_role";
    private static final String KEY_ROUTINE_SETTINGS = "routine_settings_json";
    private static final String KEY_HOME_LAST_SEEN = "home_last_seen_ms";
    private static final String KEY_HOME_AWAY_SINCE = "home_away_since_ms";
    private static final String KEY_HOME_LAST_BOOT = "home_last_boot_ms";
    private static final String KEY_HOME_AT_HOME = "home_is_at_home";
    private static final String KEY_HOME_LAST_DATE = "home_last_auto_return_date";
    private static final String KEY_PENDING_AUTO_RETURN = "pending_auto_return_json";
    private static final int MAX_SEEN_IDS = 500;

    private PrefsStore() {}

    private static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE);
    }

    public static void setAuthConfig(Context context, String serverUrl, String token, String userId) {
        String safeUrl = serverUrl != null ? serverUrl.trim() : "";
        if (!safeUrl.isEmpty() && !safeUrl.toLowerCase().startsWith("https://")) {
            // Never allow cleartext HTTP server endpoints
            safeUrl = "";
        }
        if (safeUrl.endsWith("/")) {
            safeUrl = safeUrl.substring(0, safeUrl.length() - 1);
        }
        prefs(context)
            .edit()
            .putString(KEY_SERVER_URL, safeUrl)
            .putString(KEY_TOKEN, token != null ? token.trim() : "")
            .putString(KEY_USER_ID, userId != null ? userId.trim() : "")
            .apply();
    }

    public static String getServerUrl(Context context) {
        return prefs(context).getString(KEY_SERVER_URL, "");
    }

    public static String getMobileToken(Context context) {
        return prefs(context).getString(KEY_TOKEN, "");
    }

    public static String getUserId(Context context) {
        return prefs(context).getString(KEY_USER_ID, "");
    }

    public static boolean isSignedIn(Context context) {
        return !getServerUrl(context).isEmpty()
            && !getMobileToken(context).isEmpty()
            && !getUserId(context).isEmpty();
    }

    public static void setLastSyncAt(Context context, String iso) {
        prefs(context).edit().putString(KEY_LAST_SYNC, iso != null ? iso : "").apply();
    }

    public static String getLastSyncAt(Context context) {
        return prefs(context).getString(KEY_LAST_SYNC, "");
    }

    public static void setPreferencesJson(Context context, String json) {
        prefs(context).edit().putString(KEY_PREFS, json != null ? json : "{}").apply();
    }

    public static JSONObject getPreferencesJson(Context context) {
        try {
            return new JSONObject(prefs(context).getString(KEY_PREFS, "{}"));
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    public static boolean isAlarmSoundFull(Context context) {
        return "alarm".equalsIgnoreCase(getPreferencesJson(context).optString("alarmSoundMode", "notification"));
    }

    public static boolean isStudyAlarmsEnabled(Context context) {
        return getPreferencesJson(context).optBoolean("studyAlarmsEnabled", true);
    }

    public static void setInstantModeEnabled(Context context, boolean enabled) {
        prefs(context).edit().putBoolean(KEY_INSTANT_MODE, enabled).apply();
    }

    public static boolean isInstantModeEnabled(Context context) {
        return prefs(context).getBoolean(KEY_INSTANT_MODE, false);
    }

    public static void setUserRole(Context context, String role) {
        prefs(context).edit().putString(KEY_USER_ROLE, role != null ? role.trim().toLowerCase() : "").apply();
    }

    public static String getUserRole(Context context) {
        return prefs(context).getString(KEY_USER_ROLE, "");
    }

    public static boolean isStudentRole(Context context) {
        return "student".equalsIgnoreCase(getUserRole(context));
    }

    public static boolean isAutoReturnTimeEnabled(Context context) {
        return getPreferencesJson(context).optBoolean("autoReturnTimeEnabled", false);
    }

    public static void setRoutineSettingsJson(Context context, String json) {
        prefs(context).edit().putString(KEY_ROUTINE_SETTINGS, json != null ? json : "").apply();
    }

    public static JSONObject getRoutineSettingsJson(Context context) {
        String raw = prefs(context).getString(KEY_ROUTINE_SETTINGS, "");
        if (raw == null || raw.isEmpty()) return null;
        try {
            return new JSONObject(raw);
        } catch (Exception e) {
            return null;
        }
    }

    public static long getHomeLastSeenMs(Context context) {
        return prefs(context).getLong(KEY_HOME_LAST_SEEN, 0L);
    }

    public static long getHomeAwaySinceMs(Context context) {
        return prefs(context).getLong(KEY_HOME_AWAY_SINCE, 0L);
    }

    public static long getHomeLastBootAtMs(Context context) {
        return prefs(context).getLong(KEY_HOME_LAST_BOOT, 0L);
    }

    public static void setHomeLastBootAtMs(Context context, long epochMs) {
        prefs(context).edit().putLong(KEY_HOME_LAST_BOOT, epochMs).apply();
    }

    public static boolean isHomeCurrentlyAtHome(Context context) {
        return prefs(context).getBoolean(KEY_HOME_AT_HOME, false);
    }

    public static String getHomeLastAutoReturnDateKey(Context context) {
        return prefs(context).getString(KEY_HOME_LAST_DATE, "");
    }

    public static void saveHomeArrivalState(
        Context context,
        long lastSeenAtHomeMs,
        long awaySinceMs,
        boolean isCurrentlyAtHome,
        String lastAutoReturnDateKey
    ) {
        prefs(context)
            .edit()
            .putLong(KEY_HOME_LAST_SEEN, lastSeenAtHomeMs)
            .putLong(KEY_HOME_AWAY_SINCE, awaySinceMs)
            .putBoolean(KEY_HOME_AT_HOME, isCurrentlyAtHome)
            .putString(KEY_HOME_LAST_DATE, lastAutoReturnDateKey != null ? lastAutoReturnDateKey : "")
            .apply();
    }

    public static void setPendingAutoReturnJson(Context context, String json) {
        prefs(context).edit().putString(KEY_PENDING_AUTO_RETURN, json != null ? json : "").apply();
    }

    public static JSONObject getPendingAutoReturnJson(Context context) {
        String raw = prefs(context).getString(KEY_PENDING_AUTO_RETURN, "");
        if (raw == null || raw.isEmpty()) return null;
        try {
            return new JSONObject(raw);
        } catch (Exception e) {
            return null;
        }
    }

    public static void setScheduledAlarmsJson(Context context, String json) {
        prefs(context).edit().putString(KEY_ALARMS, json != null ? json : "[]").apply();
    }

    public static JSONArray getScheduledAlarms(Context context) {
        try {
            return new JSONArray(prefs(context).getString(KEY_ALARMS, "[]"));
        } catch (Exception e) {
            return new JSONArray();
        }
    }

    public static void setActiveTimerJson(Context context, String json) {
        prefs(context).edit().putString(KEY_TIMER, json != null ? json : "").apply();
    }

    public static JSONObject getActiveTimer(Context context) {
        String raw = prefs(context).getString(KEY_TIMER, "");
        if (raw == null || raw.isEmpty()) return null;
        try {
            return new JSONObject(raw);
        } catch (Exception e) {
            return null;
        }
    }

    public static void setPendingNavigationJson(Context context, String json) {
        prefs(context).edit().putString(KEY_PENDING_NAV, json != null ? json : "").apply();
    }

    public static String consumePendingNavigationJson(Context context) {
        SharedPreferences p = prefs(context);
        String val = p.getString(KEY_PENDING_NAV, "");
        p.edit().remove(KEY_PENDING_NAV).apply();
        return val != null ? val : "";
    }

    public static synchronized boolean hasSeenEvent(Context context, String eventId) {
        if (eventId == null || eventId.isEmpty()) return false;
        Set<String> set = readSeenSet(context);
        return set.contains(eventId);
    }

    public static synchronized void markEventSeen(Context context, String eventId) {
        if (eventId == null || eventId.isEmpty()) return;
        try {
            JSONArray arr = new JSONArray(prefs(context).getString(KEY_SEEN_IDS, "[]"));
            for (int i = 0; i < arr.length(); i++) {
                if (eventId.equals(arr.optString(i))) {
                    return;
                }
            }
            arr.put(eventId);
            JSONArray trimmed = new JSONArray();
            int start = Math.max(0, arr.length() - MAX_SEEN_IDS);
            for (int i = start; i < arr.length(); i++) {
                trimmed.put(arr.optString(i));
            }
            prefs(context).edit().putString(KEY_SEEN_IDS, trimmed.toString()).apply();
        } catch (Exception ignored) {}
    }

    private static Set<String> readSeenSet(Context context) {
        Set<String> out = new HashSet<>();
        try {
            JSONArray arr = new JSONArray(prefs(context).getString(KEY_SEEN_IDS, "[]"));
            for (int i = 0; i < arr.length(); i++) {
                out.add(arr.optString(i));
            }
        } catch (Exception ignored) {}
        return out;
    }

    public static int requestCodeForKey(String key) {
        return (key != null ? key.hashCode() : 0) & 0x7fffffff;
    }

    public static void cancelAllScheduledAlarms(Context context) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        JSONArray alarms = getScheduledAlarms(context);
        for (int i = 0; i < alarms.length(); i++) {
            JSONObject obj = alarms.optJSONObject(i);
            if (obj == null) continue;
            String id = obj.optString("alarmId", "");
            if (id.isEmpty()) continue;
            Intent intent = new Intent(context, FamsAlarmReceiver.class);
            PendingIntent pi = PendingIntent.getBroadcast(
                context,
                requestCodeForKey(id),
                intent,
                PendingIntent.FLAG_NO_CREATE | PendingIntent.FLAG_IMMUTABLE
            );
            if (pi != null) {
                am.cancel(pi);
                pi.cancel();
            }
        }
        // Also cancel timer check-in / break-over / auto-stop alarms
        String[] timerKeys = new String[] { "timer_still_studying_45", "timer_break_over", "timer_auto_stopped" };
        for (String key : timerKeys) {
            Intent intent = new Intent(context, FamsAlarmReceiver.class);
            PendingIntent pi = PendingIntent.getBroadcast(
                context,
                requestCodeForKey(key),
                intent,
                PendingIntent.FLAG_NO_CREATE | PendingIntent.FLAG_IMMUTABLE
            );
            if (pi != null) {
                am.cancel(pi);
                pi.cancel();
            }
        }
    }

    public static void clearAll(Context context) {
        Context app = context.getApplicationContext();
        cancelAllScheduledAlarms(app);

        try {
            NotificationManager nm = (NotificationManager) app.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.cancelAll();
            }
        } catch (Exception ignored) {}

        try {
            WorkManager.getInstance(app).cancelUniqueWork(FamsSyncWorker.UNIQUE_WORK_NAME);
        } catch (Exception ignored) {}

        try {
            FamsHomeCheckWorker.cancelAll(app);
        } catch (Exception ignored) {}

        try {
            app.stopService(new Intent(app, FamsTimerService.class));
        } catch (Exception ignored) {}
        try {
            app.stopService(new Intent(app, FamsInstantService.class));
        } catch (Exception ignored) {}

        prefs(app).edit().clear().apply();
    }
}
