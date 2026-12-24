import type pg from 'pg';

export type RetakePolicy = 'all_attempts' | 'latest_attempt';

export interface AppSettings {
  retakePolicy: RetakePolicy;
  weakCourseThreshold: number;
  maxWeeklyStudyHours: number;
  updatedAt: string | null;
}

export async function getAppSettings(pool: pg.Pool): Promise<AppSettings> {
  const res = await pool.query<{
    key: string;
    value: unknown;
    updated_at: Date | null;
  }>('SELECT key, value, updated_at FROM app_settings WHERE key IN ($1, $2, $3)', [
    'retake_policy',
    'weak_course_threshold',
    'max_weekly_study_hours',
  ]);

  let retakePolicy: RetakePolicy = 'all_attempts';
  let weakCourseThreshold = 50;
  let maxWeeklyStudyHours = 21;
  let latestUpdate: Date | null = null;

  for (const row of res.rows) {
    if (row.key === 'retake_policy') {
      if (row.value === 'latest_attempt' || row.value === 'all_attempts') {
        retakePolicy = row.value;
      }
    } else if (row.key === 'weak_course_threshold') {
      const n = Number(row.value);
      if (Number.isFinite(n) && n >= 0 && n <= 100) {
        weakCourseThreshold = n;
      }
    } else if (row.key === 'max_weekly_study_hours') {
      const n = Number(row.value);
      if (Number.isFinite(n) && n >= 1 && n <= 84) {
        maxWeeklyStudyHours = n;
      }
    }
    if (row.updated_at && (!latestUpdate || row.updated_at > latestUpdate)) {
      latestUpdate = row.updated_at;
    }
  }

  return {
    retakePolicy,
    weakCourseThreshold,
    maxWeeklyStudyHours,
    updatedAt: latestUpdate ? latestUpdate.toISOString() : null,
  };
}

export async function updateAppSettings(
  pool: pg.Pool,
  input: {
    retakePolicy?: RetakePolicy;
    weakCourseThreshold?: number;
    maxWeeklyStudyHours?: number;
  },
  updatedBy: string,
): Promise<AppSettings> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (input.retakePolicy !== undefined) {
      await client.query(
        `INSERT INTO app_settings (key, value, updated_by, updated_at)
         VALUES ('retake_policy', $1::jsonb, $2, NOW())
         ON CONFLICT (key)
         DO UPDATE SET value = EXCLUDED.value,
                       updated_by = EXCLUDED.updated_by,
                       updated_at = NOW()`,
        [JSON.stringify(input.retakePolicy), updatedBy],
      );
    }
    if (input.weakCourseThreshold !== undefined) {
      const clamped = Math.min(100, Math.max(0, Number(input.weakCourseThreshold)));
      await client.query(
        `INSERT INTO app_settings (key, value, updated_by, updated_at)
         VALUES ('weak_course_threshold', $1::jsonb, $2, NOW())
         ON CONFLICT (key)
         DO UPDATE SET value = EXCLUDED.value,
                       updated_by = EXCLUDED.updated_by,
                       updated_at = NOW()`,
        [JSON.stringify(clamped), updatedBy],
      );
    }
    if (input.maxWeeklyStudyHours !== undefined) {
      const clamped = Math.min(84, Math.max(1, Number(input.maxWeeklyStudyHours)));
      await client.query(
        `INSERT INTO app_settings (key, value, updated_by, updated_at)
         VALUES ('max_weekly_study_hours', $1::jsonb, $2, NOW())
         ON CONFLICT (key)
         DO UPDATE SET value = EXCLUDED.value,
                       updated_by = EXCLUDED.updated_by,
                       updated_at = NOW()`,
        [JSON.stringify(clamped), updatedBy],
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  return getAppSettings(pool);
}
