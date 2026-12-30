package com.family.fams.notifications;

import java.util.Calendar;
import java.util.Locale;
import java.util.TimeZone;
import org.json.JSONObject;

/**
 * Pure Java mirror of server/modules/notifications/autoReturnRules.ts.
 * Evaluates whether connecting to home Wi-Fi (with FAMS server reachable)
 * counts as arriving home from school today. Uses Africa/Douala (UTC+1, no DST).
 */
public final class HomeArrivalEvaluator {

    public static final long MIN_AWAY_MS = 2L * 60L * 60L * 1000L; // 2 hours
    public static final long BOOT_GRACE_MS = 15L * 60L * 1000L; // 15 min after restart
    public static final int RETURN_WINDOW_EARLY_MIN = 90;
    public static final int RETURN_WINDOW_LATE_MIN = 150;
    private static final long DOUALA_OFFSET_MS = 60L * 60L * 1000L;

    public static final class State {
        public long lastSeenAtHomeMs;
        public long awaySinceMs;
        public long lastBootAtMs;
        public String lastAutoReturnDateKey;
        public boolean isCurrentlyAtHome;
    }

    public static final class Decision {
        public boolean shouldTrigger;
        public String reason;
        public String detectedDateKey;
        public String detectedTimeHhmm;
        public State nextState;
    }

    private HomeArrivalEvaluator() {}

    public static final class DoualaClock {
        public String dateKey;
        public int weekday; // 0 = Sun ... 6 = Sat
        public int minutesOfDay;
        public String hhmm;
    }

    public static DoualaClock getDoualaClock(long epochMs) {
        Calendar cal = Calendar.getInstance(TimeZone.getTimeZone("UTC"));
        cal.setTimeInMillis(epochMs + DOUALA_OFFSET_MS);
        int y = cal.get(Calendar.YEAR);
        int m = cal.get(Calendar.MONTH) + 1;
        int d = cal.get(Calendar.DAY_OF_MONTH);
        int h = cal.get(Calendar.HOUR_OF_DAY);
        int min = cal.get(Calendar.MINUTE);
        int calDow = cal.get(Calendar.DAY_OF_WEEK); // 1 = Sun ... 7 = Sat

        DoualaClock c = new DoualaClock();
        c.dateKey = String.format(Locale.US, "%04d-%02d-%02d", y, m, d);
        c.weekday = calDow - 1;
        c.minutesOfDay = h * 60 + min;
        c.hhmm = String.format(Locale.US, "%02d:%02d", h, min);
        return c;
    }

    private static int parseHhmm(String value) {
        if (value == null) return -1;
        String trimmed = value.trim();
        if (trimmed.length() != 5 || trimmed.charAt(2) != ':') return -1;
        try {
            int h = Integer.parseInt(trimmed.substring(0, 2));
            int m = Integer.parseInt(trimmed.substring(3, 5));
            if (h < 0 || h > 23 || m < 0 || m > 59) return -1;
            return h * 60 + m;
        } catch (Exception e) {
            return -1;
        }
    }

    public static boolean isWithinReturnWindow(int minutesOfDay, int weekday, JSONObject settings) {
        JSONObject weekdayHours = settings != null ? settings.optJSONObject("weekdaySchoolHours") : null;
        JSONObject dayRule = weekdayHours != null ? weekdayHours.optJSONObject(String.valueOf(weekday)) : null;

        boolean defaultIsSchoolDay = weekday >= 1 && weekday <= 5;
        boolean isSchoolDay = dayRule != null ? dayRule.optBoolean("enabled", true) : defaultIsSchoolDay;
        if (!isSchoolDay) {
            return false;
        }

        int usualReturnMin = parseHhmm(settings != null ? settings.optString("usualReturnTime", "15:30") : "15:30");
        int schoolStartMin = parseHhmm(settings != null ? settings.optString("usualLeaveTime", "07:30") : "07:30");
        if (dayRule != null) {
            int ruleEnd = parseHhmm(dayRule.optString("endTime", ""));
            int ruleStart = parseHhmm(dayRule.optString("startTime", ""));
            if (ruleEnd >= 0) usualReturnMin = ruleEnd;
            if (ruleStart >= 0) schoolStartMin = ruleStart;
        }
        if (usualReturnMin < 0) usualReturnMin = 15 * 60 + 30;
        if (schoolStartMin < 0) schoolStartMin = 7 * 60 + 30;

        int bedtimeMin = parseHhmm(settings != null ? settings.optString("bedtime", "22:00") : "22:00");
        int latestAllowed = bedtimeMin > 120 ? Math.min(21 * 60 + 30, bedtimeMin - 30) : 21 * 60 + 30;

        int windowStartMin = Math.max(schoolStartMin + 60, usualReturnMin - RETURN_WINDOW_EARLY_MIN);
        int windowEndMin = Math.max(windowStartMin, Math.min(latestAllowed, usualReturnMin + RETURN_WINDOW_LATE_MIN));

        return minutesOfDay >= windowStartMin && minutesOfDay <= windowEndMin;
    }

    public static Decision evaluate(
        long nowMs,
        long elapsedRealtimeMs,
        boolean autoReturnEnabled,
        boolean isStudent,
        boolean isOnWifi,
        boolean famsServerReachable,
        boolean triggeredByWifiConnect,
        JSONObject settings,
        State state
    ) {
        DoualaClock clock = getDoualaClock(nowMs);
        State next = new State();
        next.lastSeenAtHomeMs = state.lastSeenAtHomeMs;
        next.awaySinceMs = state.awaySinceMs;
        next.lastBootAtMs = state.lastBootAtMs;
        next.lastAutoReturnDateKey = state.lastAutoReturnDateKey != null ? state.lastAutoReturnDateKey : "";
        next.isCurrentlyAtHome = state.isCurrentlyAtHome;

        Decision res = new Decision();
        res.detectedDateKey = clock.dateKey;
        res.detectedTimeHhmm = clock.hhmm;
        res.nextState = next;
        res.shouldTrigger = false;

        if (!autoReturnEnabled) {
            res.reason = "disabled";
            return res;
        }
        if (!isStudent) {
            res.reason = "not_student";
            return res;
        }

        boolean atHomeNow = isOnWifi && famsServerReachable;
        if (!atHomeNow) {
            if (next.isCurrentlyAtHome || next.awaySinceMs <= 0L) {
                next.isCurrentlyAtHome = false;
                next.awaySinceMs = nowMs;
            }
            res.reason = isOnWifi ? "server_unreachable" : "not_on_wifi";
            return res;
        }

        long prevLastSeen = next.lastSeenAtHomeMs;
        long prevAwaySince = next.awaySinceMs;
        boolean wasHome = next.isCurrentlyAtHome;

        next.isCurrentlyAtHome = true;
        next.lastSeenAtHomeMs = nowMs;
        next.awaySinceMs = 0L;

        // Ignore recent phone restarts (never treat boot reconnection as arriving home)
        boolean recentByUptime = elapsedRealtimeMs >= 0L && elapsedRealtimeMs < BOOT_GRACE_MS;
        boolean recentByBroadcast = state.lastBootAtMs > 0L && (nowMs - state.lastBootAtMs) < BOOT_GRACE_MS;
        if (recentByUptime || recentByBroadcast) {
            res.reason = "recent_boot";
            return res;
        }

        // First observation after enabling / reinstall -> set baseline only
        if (prevLastSeen <= 0L) {
            res.reason = "first_observation";
            return res;
        }

        // Ignore Doze pauses when continuously connected on home Wi-Fi
        if (wasHome && prevAwaySince <= 0L && !triggeredByWifiConnect) {
            res.reason = "already_at_home";
            return res;
        }

        long awayDurationMs = prevAwaySince > 0L
            ? Math.max(nowMs - prevLastSeen, nowMs - prevAwaySince)
            : (nowMs - prevLastSeen);
        if (awayDurationMs < MIN_AWAY_MS) {
            res.reason = "short_away_or_drop";
            return res;
        }

        // First time per Africa/Douala calendar day only
        if (clock.dateKey.equals(state.lastAutoReturnDateKey)) {
            res.reason = "already_recorded_today";
            return res;
        }

        if (!isWithinReturnWindow(clock.minutesOfDay, clock.weekday, settings)) {
            res.reason = "outside_return_window";
            return res;
        }

        next.lastAutoReturnDateKey = clock.dateKey;
        res.shouldTrigger = true;
        res.reason = "arrived";
        return res;
    }
}
