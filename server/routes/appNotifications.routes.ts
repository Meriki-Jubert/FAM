import { Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { requireRole, type createAuthMiddleware } from '../middleware/auth.js';
import type { AiEnvConfig } from '../modules/ai/aiService.js';
import { getDoualaClockParts, isValidHhmm, normalizeHhmm } from '../modules/notifications/appNotificationRules.js';
import { resolveAutoReturnApplyPlan } from '../modules/notifications/autoReturnRules.js';
import {
  ackAppNotifications,
  createTestAppNotification,
  getAppNotificationFeedForUser,
  getAppNotificationPreferences,
  subscribeUserNotificationStream,
  updateAppNotificationPreferences,
} from '../modules/notifications/appNotifications.service.js';
import {
  generateAndSaveTodayPlan,
  getPlannerCheckin,
  upsertPlannerCheckin,
} from '../modules/planner/planner.service.js';
import { emitStudentDomainEvent } from '../modules/realtime/liveEvents.js';

const hhmmSchema = z
  .string()
  .transform((value) => normalizeHhmm(value) ?? value.trim())
  .refine(isValidHhmm, 'Time must be formatted as HH:MM.');

const updatePrefsSchema = z.object({
  studyAlarmsEnabled: z.boolean().optional(),
  resultsEnabled: z.boolean().optional(),
  parentActivityEnabled: z.boolean().optional(),
  achievementsEnabled: z.boolean().optional(),
  deadlinesEnabled: z.boolean().optional(),
  systemEnabled: z.boolean().optional(),
  quietHoursEnabled: z.boolean().optional(),
  quietStart: hhmmSchema.optional(),
  quietEnd: hhmmSchema.optional(),
  alarmSoundMode: z.enum(['notification', 'alarm']).optional(),
  dailyStudySummaryEnabled: z.boolean().optional(),
  instantModeEnabled: z.boolean().optional(),
  autoReturnTimeEnabled: z.boolean().optional(),
});

const dateKeySchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must use YYYY-MM-DD format.');

const autoReturnSchema = z.object({
  planDate: dateKeySchema,
  returnTime: hhmmSchema,
  detectedAtIso: z.string().trim().max(64).optional(),
  energy: z.enum(['low', 'ok', 'high']).optional(),
  buildPlan: z.boolean().optional(),
});

const ackSchema = z.object({
  deliveredIds: z.array(z.string().max(64)).max(200).optional(),
  readIds: z.array(z.string().max(64)).max(200).optional(),
  markAllRead: z.boolean().optional(),
  pushedNonAlarmCount: z.number().int().min(0).max(20).optional(),
});

/**
 * Android-app-only notification routes mounted at /api/app/notifications.
 * Completely separate from the legacy web bell endpoint GET /api/notifications.
 */
export function createAppNotificationsRouter(
  pool: pg.Pool,
  requireAuth: ReturnType<typeof createAuthMiddleware>,
  aiEnv: AiEnvConfig = {},
): Router {
  const router = Router();
  router.use((req, res, next) => void requireAuth(req, res, next));

  // GET /api/app/notifications/feed?since=<iso>&limit=<n>
  router.get('/feed', asyncHandler(async (req, res) => {
    const rawLimit = Number(req.query.limit);
    const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.floor(rawLimit), 1), 100) : 50;
    const sinceIso = typeof req.query.since === 'string' && req.query.since.trim() ? req.query.since.trim() : null;
    const feed = await getAppNotificationFeedForUser(pool, req.auth!.user.id, {
      limit,
      sinceIso,
      markSync: true,
    });
    res.status(200).json(feed);
  }));

  // GET /api/app/notifications/preferences
  router.get('/preferences', asyncHandler(async (req, res) => {
    const preferences = await getAppNotificationPreferences(pool, req.auth!.user.id);
    res.status(200).json({ preferences });
  }));

  // PUT /api/app/notifications/preferences
  router.put('/preferences', asyncHandler(async (req, res) => {
    const parsed = updatePrefsSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid notification preferences.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }
    const preferences = await updateAppNotificationPreferences(pool, req.auth!.user.id, parsed.data);
    res.status(200).json({ preferences });
  }));

  // POST /api/app/notifications/ack
  router.post('/ack', asyncHandler(async (req, res) => {
    const parsed = ackSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid acknowledgment payload.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }
    const result = await ackAppNotifications(pool, req.auth!.user.id, parsed.data);
    res.status(200).json(result);
  }));

  // POST /api/app/notifications/test
  router.post('/test', asyncHandler(async (req, res) => {
    const id = await createTestAppNotification(pool, req.auth!.user.id);
    res.status(201).json({ ok: true, id });
  }));

  // GET /api/app/notifications/study-schedule — returns today's & tomorrow's study blocks for Android AlarmManager
  router.get('/study-schedule', asyncHandler(async (req, res) => {
    const user = req.auth!.user;
    if (user.role !== 'student') {
      res.status(200).json({ days: [], settings: null });
      return;
    }

    const nowMs = Date.now();
    const todayKey = getDoualaClockParts(nowMs).dateKey;
    const tomorrowKey = getDoualaClockParts(nowMs + 24 * 60 * 60 * 1000).dateKey;

    const settingsRes = await pool.query<{
      usual_leave_time: string;
      usual_return_time: string;
      bedtime: string;
      wake_time: string;
      weekday_school_hours: Record<string, { enabled: boolean; startTime: string; endTime: string }>;
      meals: unknown[];
      preferred_sessions: unknown[];
      session_windows: Record<string, unknown>;
      preferred_block_minutes: number;
      fixed_commitments: unknown[];
      relaxation_activities: unknown[];
      updated_at: Date;
    }>(
      `SELECT usual_leave_time, usual_return_time, bedtime, wake_time,
              weekday_school_hours, meals, preferred_sessions, session_windows,
              preferred_block_minutes, fixed_commitments, relaxation_activities, updated_at
       FROM planner_settings
       WHERE student_id = $1
       LIMIT 1`,
      [user.id],
    );
    const s = settingsRes.rows[0];
    const settings = s
      ? {
          usualLeaveTime: s.usual_leave_time.trim(),
          usualReturnTime: s.usual_return_time.trim(),
          bedtime: s.bedtime.trim(),
          wakeTime: s.wake_time.trim(),
          weekdaySchoolHours: s.weekday_school_hours ?? {},
          meals: s.meals ?? [],
          preferredSessions: s.preferred_sessions ?? ['morning', 'afternoon', 'night'],
          sessionWindows: s.session_windows ?? {},
          preferredBlockMinutes: s.preferred_block_minutes ?? 45,
          fixedCommitments: s.fixed_commitments ?? [],
          relaxationActivities: s.relaxation_activities ?? [],
          updatedAt: s.updated_at.toISOString(),
        }
      : null;

    const plansRes = await pool.query<{
      id: string;
      plan_date: string;
      day_type: string;
      is_school_day: boolean;
      cap_minutes: number;
      planned_study_minutes: number;
      summary_note: string;
      plan_source: string;
      generated_at: Date;
    }>(
      `SELECT id, TO_CHAR(plan_date, 'YYYY-MM-DD') AS plan_date, day_type, is_school_day,
              cap_minutes, planned_study_minutes, summary_note, plan_source, generated_at
       FROM planner_day_plans
       WHERE student_id = $1 AND plan_date IN ($2::date, $3::date)
       ORDER BY plan_date ASC`,
      [user.id, todayKey, tomorrowKey],
    );

    const days = [];
    for (const plan of plansRes.rows) {
      const itemsRes = await pool.query<{
        id: string;
        plan_id: string;
        sort_order: number;
        item_type: string;
        session_period: string | null;
        subject_key: string;
        course_code: string | null;
        course_name: string | null;
        credit_value: string | null;
        title: string;
        start_time: string;
        end_time: string;
        duration_minutes: number;
        priority_score: string;
        reason: string;
        status: string;
        focus_session_id: string | null;
        responded_at: Date | null;
      }>(
        `SELECT id, plan_id, sort_order, item_type, session_period, subject_key,
                course_code, course_name, credit_value, title, start_time, end_time,
                duration_minutes, priority_score, reason, status, focus_session_id, responded_at
         FROM planner_plan_items
         WHERE plan_id = $1
         ORDER BY sort_order ASC`,
        [plan.id],
      );
      days.push({
        id: plan.id,
        planDate: plan.plan_date,
        dayType: plan.day_type,
        isSchoolDay: plan.is_school_day,
        capMinutes: plan.cap_minutes,
        plannedStudyMinutes: plan.planned_study_minutes,
        summaryNote: plan.summary_note,
        planSource: plan.plan_source,
        generatedAt: plan.generated_at.toISOString(),
        items: itemsRes.rows.map((i) => ({
          id: i.id,
          planId: i.plan_id,
          sortOrder: i.sort_order,
          itemType: i.item_type,
          sessionPeriod: i.session_period,
          subjectKey: i.subject_key,
          courseCode: i.course_code,
          courseName: i.course_name,
          creditValue: i.credit_value !== null ? Number(i.credit_value) : null,
          title: i.title,
          startTime: i.start_time.trim(),
          endTime: i.end_time.trim(),
          durationMinutes: i.duration_minutes,
          priorityScore: Number(i.priority_score),
          reason: i.reason,
          status: i.status,
          focusSessionId: i.focus_session_id,
          respondedAt: i.responded_at ? i.responded_at.toISOString() : null,
        })),
      });
    }

    res.status(200).json({ days, settings });
  }));

  // POST /api/app/notifications/auto-return — strictly student-only (parents NEVER see or call this)
  // Pre-fills today's return time using the phone's recorded arrival timestamp without overwriting manual entries.
  // When energy ('low' | 'ok' | 'high') is included, builds today's plan immediately.
  router.post('/auto-return', requireRole(pool, 'student'), asyncHandler(async (req, res) => {
    const parsed = autoReturnSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid auto return payload.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    const studentId = req.auth!.user.id;
    const todayKey = getDoualaClockParts(Date.now()).dateKey;
    if (parsed.data.planDate !== todayKey) {
      // Never retroactively overwrite another day's check-in if a delayed request crossed midnight.
      res.status(200).json({ status: 'stale_day', checkin: null, plan: null });
      return;
    }

    const existing = await getPlannerCheckin(pool, studentId, todayKey);
    const applyPlan = resolveAutoReturnApplyPlan(
      existing
        ? {
            returnTime: existing.returnTime,
            returnTimeSource: existing.returnTimeSource === 'auto' ? 'auto' : 'manual',
            energy: existing.energy,
          }
        : null,
      {
        returnTime: parsed.data.returnTime,
        energy: parsed.data.energy,
        buildPlan: parsed.data.buildPlan,
      },
    );

    const detectedAtIso =
      parsed.data.detectedAtIso && !Number.isNaN(Date.parse(parsed.data.detectedAtIso))
        ? new Date(parsed.data.detectedAtIso).toISOString()
        : new Date().toISOString();

    if (applyPlan.action === 'skip_manual') {
      res.status(200).json({ status: 'skipped_manual', checkin: existing, plan: null });
      return;
    }

    if (applyPlan.action === 'skip_duplicate_auto') {
      res.status(200).json({ status: 'already_auto_filled', checkin: existing, plan: null });
      return;
    }

    if (applyPlan.action === 'insert_auto') {
      const checkin = await upsertPlannerCheckin(
        pool,
        studentId,
        {
          planDate: todayKey,
          dayType: 'school_day',
          isSchoolDay: true,
          returnTime: applyPlan.returnTime,
          energy: applyPlan.energy,
          heavyDay: false,
        },
        { source: 'auto', autoDetectedAtIso: detectedAtIso },
      );

      if (applyPlan.shouldBuildPlan) {
        const { plan } = await generateAndSaveTodayPlan(pool, studentId, {
          overrideCheckin: checkin,
          aiEnv,
        });
        void emitStudentDomainEvent(
          pool,
          studentId,
          'planner:updated',
          { studentId, action: 'auto_return' },
          { studentOnly: true },
        ).catch(() => undefined);
        res.status(200).json({ status: 'plan_built', checkin, plan });
        return;
      }
      void emitStudentDomainEvent(
        pool,
        studentId,
        'planner:updated',
        { studentId, action: 'auto_return' },
        { studentOnly: true },
      ).catch(() => undefined);
      res.status(200).json({ status: 'auto_filled', checkin, plan: null });
      return;
    }

    if (applyPlan.action === 'update_energy_keep_manual' && existing) {
      // Student tapped Low / OK / High on the welcome-home notification after already entering a manual time.
      // Keep the manual return_time and manual source intact; only update energy and rebuild today's plan.
      const checkin = await upsertPlannerCheckin(
        pool,
        studentId,
        {
          planDate: todayKey,
          dayType: existing.dayType,
          isSchoolDay: existing.isSchoolDay,
          returnTime: existing.returnTime,
          energy: applyPlan.energy,
          heavyDay: existing.heavyDay,
        },
        { source: 'manual' },
      );
      const { plan } = await generateAndSaveTodayPlan(pool, studentId, {
        overrideCheckin: checkin,
        aiEnv,
      });
      void emitStudentDomainEvent(
        pool,
        studentId,
        'planner:updated',
        { studentId, action: 'auto_return' },
        { studentOnly: true },
      ).catch(() => undefined);
      res.status(200).json({ status: 'energy_updated_kept_manual', checkin, plan });
      return;
    }

    // update_energy_keep_auto
    const checkin = await upsertPlannerCheckin(
      pool,
      studentId,
      {
        planDate: todayKey,
        dayType: existing?.dayType ?? 'school_day',
        isSchoolDay: existing?.isSchoolDay ?? true,
        returnTime: existing?.returnTime ?? parsed.data.returnTime,
        energy: applyPlan.energy,
        heavyDay: existing?.heavyDay ?? false,
      },
      {
        source: 'auto',
        autoDetectedAtIso: existing?.autoDetectedAt ?? detectedAtIso,
      },
    );
    const { plan } = await generateAndSaveTodayPlan(pool, studentId, {
      overrideCheckin: checkin,
      aiEnv,
    });
    void emitStudentDomainEvent(
      pool,
      studentId,
      'planner:updated',
      { studentId, action: 'auto_return' },
      { studentOnly: true },
    ).catch(() => undefined);
    res.status(200).json({ status: 'plan_built', checkin, plan });
  }));

  // GET /api/app/notifications/stream — optional Instant Mode SSE stream (scoped strictly to authenticated user)
  router.get('/stream', (req, res) => {
    const userId = req.auth!.user.id;
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const writeEvent = (event: string, data: Record<string, unknown>) => {
      try {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      } catch {
        // Connection closed
      }
    };

    writeEvent('ready', { serverNow: new Date().toISOString() });

    const unsubscribe = subscribeUserNotificationStream(userId, () => {
      writeEvent('notify', { at: new Date().toISOString() });
    });

    const heartbeat = setInterval(() => {
      writeEvent('ping', { at: new Date().toISOString() });
    }, 25_000);
    heartbeat.unref?.();

    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  return router;
}
