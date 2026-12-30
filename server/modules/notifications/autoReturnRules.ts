import { getDoualaClockParts, isValidHhmm } from './appNotificationRules.js';

export const MIN_AWAY_FOR_ARRIVAL_MS = 2 * 60 * 60 * 1000; // 2 hours
export const BOOT_GRACE_MS = 15 * 60 * 1000; // 15 min after phone restart -> never count as arriving
export const RETURN_WINDOW_EARLY_MINUTES = 90; // 1h30m before usual return time
export const RETURN_WINDOW_LATE_MINUTES = 150; // 2h30m after usual return time

export interface WeekdaySchoolWindowLike {
  enabled: boolean;
  startTime: string;
  endTime: string;
}

export interface AutoReturnRoutineSettings {
  usualLeaveTime?: string | null;
  usualReturnTime?: string | null;
  bedtime?: string | null;
  weekdaySchoolHours?: Record<string, WeekdaySchoolWindowLike> | null;
}

export interface HomeArrivalState {
  lastSeenAtHomeMs: number;
  awaySinceMs: number;
  lastBootAtMs: number;
  lastAutoReturnDateKey: string;
  isCurrentlyAtHome: boolean;
}

export interface HomeArrivalInput {
  nowMs: number;
  elapsedRealtimeMs: number;
  autoReturnEnabled: boolean;
  isStudent: boolean;
  isOnWifi: boolean;
  famsServerReachable: boolean;
  triggeredByWifiConnect?: boolean;
  settings: AutoReturnRoutineSettings | null;
  state: HomeArrivalState;
}

export type HomeArrivalReason =
  | 'arrived'
  | 'disabled'
  | 'not_student'
  | 'not_on_wifi'
  | 'server_unreachable'
  | 'first_observation'
  | 'already_at_home'
  | 'short_away_or_drop'
  | 'recent_boot'
  | 'already_recorded_today'
  | 'not_school_day'
  | 'outside_return_window';

export interface HomeArrivalDecision {
  shouldTrigger: boolean;
  reason: HomeArrivalReason;
  detectedDateKey: string;
  detectedTimeHhmm: string;
  nextState: HomeArrivalState;
}

function hhmmToMinutes(value: string | null | undefined): number {
  if (!value || !isValidHhmm(value)) return -1;
  const [h, m] = value.trim().split(':').map(Number);
  return h * 60 + m;
}

export interface UsualReturnWindow {
  isSchoolDay: boolean;
  windowStartMin: number;
  windowEndMin: number;
  usualReturnMin: number;
}

/**
 * Computes the allowed return-home time window in Africa/Douala from Routine settings.
 * - On a weekday where school hours are explicitly disabled (or weekend default), returns isSchoolDay=false.
 * - Uses that weekday's school endTime when configured, otherwise settings.usualReturnTime (default 15:30).
 * - Window spans [usualReturn - 90m, min(usualReturn + 150m, bedtime - 30m)], clamped after leaveTime + 60m.
 */
export function getUsualReturnWindow(
  settings: AutoReturnRoutineSettings | null,
  weekday: number,
): UsualReturnWindow {
  const dayRule = settings?.weekdaySchoolHours?.[String(weekday)];
  const defaultIsSchoolDay = weekday >= 1 && weekday <= 5;
  const isSchoolDay = dayRule ? dayRule.enabled !== false : defaultIsSchoolDay;

  if (!isSchoolDay) {
    return {
      isSchoolDay: false,
      windowStartMin: -1,
      windowEndMin: -1,
      usualReturnMin: -1,
    };
  }

  let usualReturnMin = hhmmToMinutes(settings?.usualReturnTime ?? '15:30');
  let schoolStartMin = hhmmToMinutes(settings?.usualLeaveTime ?? '07:30');

  if (dayRule) {
    const ruleEnd = hhmmToMinutes(dayRule.endTime);
    const ruleStart = hhmmToMinutes(dayRule.startTime);
    if (ruleEnd >= 0) usualReturnMin = ruleEnd;
    if (ruleStart >= 0) schoolStartMin = ruleStart;
  }

  if (usualReturnMin < 0) usualReturnMin = 15 * 60 + 30;
  if (schoolStartMin < 0) schoolStartMin = 7 * 60 + 30;

  const bedtimeMin = hhmmToMinutes(settings?.bedtime ?? '22:00');
  const latestAllowed = bedtimeMin > 120 ? Math.min(21 * 60 + 30, bedtimeMin - 30) : 21 * 60 + 30;

  const windowStartMin = Math.max(schoolStartMin + 60, usualReturnMin - RETURN_WINDOW_EARLY_MINUTES);
  const windowEndMin = Math.max(windowStartMin, Math.min(latestAllowed, usualReturnMin + RETURN_WINDOW_LATE_MINUTES));

  return {
    isSchoolDay: true,
    windowStartMin,
    windowEndMin,
    usualReturnMin,
  };
}

export function isWithinUsualReturnWindow(
  hhmm: string,
  weekday: number,
  settings: AutoReturnRoutineSettings | null,
): { ok: boolean; reason?: 'not_school_day' | 'outside_return_window' } {
  const win = getUsualReturnWindow(settings, weekday);
  if (!win.isSchoolDay) {
    return { ok: false, reason: 'not_school_day' };
  }
  const nowMin = hhmmToMinutes(hhmm);
  if (nowMin < 0 || nowMin < win.windowStartMin || nowMin > win.windowEndMin) {
    return { ok: false, reason: 'outside_return_window' };
  }
  return { ok: true };
}

/**
 * Pure mirror of the Android native arrival evaluator (HomeArrivalEvaluator.java).
 * Guarantees:
 * - Only triggers when opted in, student role, on Wi-Fi, and FAMS server reachable.
 * - First observation after enabling / reinstalling sets baseline instead of triggering.
 * - Short Wi-Fi drops (< 2 hours away) do not trigger.
 * - Periodic checks while continuously on home Wi-Fi never false-trigger after Doze pauses.
 * - Phone restarts (elapsedRealtime < 15m OR within 15m of last boot broadcast) do not trigger.
 * - Only fires once per Africa/Douala calendar day.
 * - Only fires within usual return hours set in Routine.
 */
export function evaluateHomeArrival(input: HomeArrivalInput): HomeArrivalDecision {
  const clock = getDoualaClockParts(input.nowMs);
  const nextState: HomeArrivalState = { ...input.state };

  const base = (shouldTrigger: boolean, reason: HomeArrivalReason): HomeArrivalDecision => ({
    shouldTrigger,
    reason,
    detectedDateKey: clock.dateKey,
    detectedTimeHhmm: clock.hhmm,
    nextState,
  });

  if (!input.autoReturnEnabled) return base(false, 'disabled');
  if (!input.isStudent) return base(false, 'not_student');

  const atHomeNow = input.isOnWifi && input.famsServerReachable;
  if (!atHomeNow) {
    if (nextState.isCurrentlyAtHome || nextState.awaySinceMs <= 0) {
      nextState.isCurrentlyAtHome = false;
      nextState.awaySinceMs = input.nowMs;
    }
    return base(false, input.isOnWifi ? 'server_unreachable' : 'not_on_wifi');
  }

  // Phone is currently connected to Wi-Fi and FAMS server responded cleanly.
  const prevLastSeen = nextState.lastSeenAtHomeMs;
  const prevAwaySince = nextState.awaySinceMs;
  const wasHome = nextState.isCurrentlyAtHome;

  // Update live home tracking timestamp
  nextState.isCurrentlyAtHome = true;
  nextState.lastSeenAtHomeMs = input.nowMs;
  nextState.awaySinceMs = 0;

  // Recent phone restart -> treat as resuming at home, never arriving
  const recentByUptime = input.elapsedRealtimeMs >= 0 && input.elapsedRealtimeMs < BOOT_GRACE_MS;
  const recentByBroadcast =
    input.state.lastBootAtMs > 0 && input.nowMs - input.state.lastBootAtMs < BOOT_GRACE_MS;
  if (recentByUptime || recentByBroadcast) {
    return base(false, 'recent_boot');
  }

  // Never seen at home before (first run / just turned setting on) -> establish baseline only
  if (prevLastSeen <= 0) {
    return base(false, 'first_observation');
  }

  // Avoid false arrivals if Doze delayed periodic WorkManager while continuously on home Wi-Fi
  if (wasHome && prevAwaySince <= 0 && !input.triggeredByWifiConnect) {
    return base(false, 'already_at_home');
  }

  const awayDurationMs =
    prevAwaySince > 0
      ? Math.max(input.nowMs - prevLastSeen, input.nowMs - prevAwaySince)
      : input.nowMs - prevLastSeen;

  if (awayDurationMs < MIN_AWAY_FOR_ARRIVAL_MS) {
    return base(false, 'short_away_or_drop');
  }

  // First time per day only
  if (input.state.lastAutoReturnDateKey === clock.dateKey) {
    return base(false, 'already_recorded_today');
  }

  // Must be within usual return hours (Routine)
  const windowCheck = isWithinUsualReturnWindow(clock.hhmm, clock.weekday, input.settings);
  if (!windowCheck.ok) {
    return base(false, windowCheck.reason ?? 'outside_return_window');
  }

  nextState.lastAutoReturnDateKey = clock.dateKey;
  return base(true, 'arrived');
}

export interface ExistingCheckinForAutoReturn {
  returnTime: string | null;
  returnTimeSource: 'manual' | 'auto';
  energy: 'low' | 'ok' | 'high';
}

export type AutoReturnApplyPlan =
  | { action: 'insert_auto'; returnTime: string; energy: 'low' | 'ok' | 'high'; shouldBuildPlan: boolean }
  | { action: 'skip_manual'; reason: 'manual_entry_exists' }
  | { action: 'update_energy_keep_manual'; energy: 'low' | 'ok' | 'high'; shouldBuildPlan: true }
  | { action: 'skip_duplicate_auto'; reason: 'already_auto_filled' }
  | { action: 'update_energy_keep_auto'; energy: 'low' | 'ok' | 'high'; shouldBuildPlan: true };

/**
 * Decides how an Android auto-return submission interacts with today's planner check-in.
 * Core invariant: NEVER overwrites a manual return time entry, and keeps the first auto time of the day.
 */
export function resolveAutoReturnApplyPlan(
  existing: ExistingCheckinForAutoReturn | null,
  incoming: {
    returnTime: string;
    energy?: 'low' | 'ok' | 'high';
    buildPlan?: boolean;
  },
): AutoReturnApplyPlan {
  if (!existing) {
    return {
      action: 'insert_auto',
      returnTime: incoming.returnTime,
      energy: incoming.energy ?? 'ok',
      shouldBuildPlan: Boolean(incoming.energy || incoming.buildPlan),
    };
  }

  if (existing.returnTimeSource === 'manual') {
    if (incoming.energy) {
      return {
        action: 'update_energy_keep_manual',
        energy: incoming.energy,
        shouldBuildPlan: true,
      };
    }
    return { action: 'skip_manual', reason: 'manual_entry_exists' };
  }

  // Existing row is 'auto'
  if (incoming.energy) {
    return {
      action: 'update_energy_keep_auto',
      energy: incoming.energy,
      shouldBuildPlan: true,
    };
  }
  return { action: 'skip_duplicate_auto', reason: 'already_auto_filled' };
}
