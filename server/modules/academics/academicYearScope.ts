import type pg from 'pg';
import { doualaLocalMidnightUtcMs, formatDoualaDateKey } from '../focus/doualaTime.js';
import { canonicalSemesterName, normalizeAcademicYearKey } from '../wrapped/wrappedEngine.js';
import {
  getStudentAcademicProfile,
  type KnownTermDateDTO,
  type StudentAcademicProfileDTO,
} from './academics.service.js';

export const MIN_SELECTABLE_START_YEAR = 2015;

export interface AcademicYearHistoryRecordDTO {
  id: string;
  studentId: string;
  academicYear: string;
  institution: string | null;
  faculty: string | null;
  department: string | null;
  programLevel: string | null;
  specialization: string | null;
  source: 'current' | 'manual' | 'backfill';
  updatedAt: string;
}

export interface SelectableAcademicYearDTO {
  academicYear: string;
  startYear: number;
  hasRecords: boolean;
  isCurrent: boolean;
  programLevel: string | null;
  department: string | null;
  source: 'current' | 'manual' | 'backfill' | 'none';
}

export function parseAcademicYearStart(raw: string | null | undefined): number | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const norm = normalizeAcademicYearKey(trimmed);
  const candidate = norm ?? trimmed;
  const match = /^(19|20)\d{2}/.exec(candidate);
  if (!match) return null;
  const parsed = Number.parseInt(match[0], 10);
  return Number.isFinite(parsed) ? parsed : null;
}

export function normalizeSelectableYear(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === 'all' || trimmed.toLowerCase() === 'current') {
    return null;
  }
  const norm = normalizeAcademicYearKey(trimmed);
  if (norm) return norm;
  const start = parseAcademicYearStart(trimmed);
  return start ? `${start}/${start + 1}` : null;
}

export function formatAcademicYearFromStart(startYear: number): string {
  return `${startYear}/${startYear + 1}`;
}

export function getDefaultCurrentAcademicYear(nowMs: number = Date.now()): string {
  const dateKey = formatDoualaDateKey(nowMs);
  const [yStr, mStr] = dateKey.split('-');
  const year = Number.parseInt(yStr ?? '2025', 10);
  const month = Number.parseInt(mStr ?? '1', 10);
  const startYear = month >= 9 ? year : year - 1;
  return formatAcademicYearFromStart(startYear);
}

export function getAcademicYearForUtcMs(utcMs: number): string {
  const dateKey = formatDoualaDateKey(utcMs);
  const [yStr, mStr] = dateKey.split('-');
  const year = Number.parseInt(yStr ?? '2025', 10);
  const month = Number.parseInt(mStr ?? '1', 10);
  const startYear = month >= 9 ? year : year - 1;
  return formatAcademicYearFromStart(startYear);
}

export function resolveYearDateBounds(academicYear: string): {
  academicYear: string;
  startYear: number;
  startDateKey: string;
  endDateKey: string;
  startMs: number;
  endMs: number;
} | null {
  const norm = normalizeSelectableYear(academicYear);
  const startYear = parseAcademicYearStart(norm);
  if (!norm || !startYear) return null;
  return {
    academicYear: norm,
    startYear,
    startDateKey: `${startYear}-09-01`,
    endDateKey: `${startYear + 1}-08-31`,
    startMs: doualaLocalMidnightUtcMs(startYear, 9, 1),
    endMs: doualaLocalMidnightUtcMs(startYear + 1, 9, 1) - 1,
  };
}

export function computeBackfilledProgramLevel(
  currentLevel: string | null | undefined,
  currentAcademicYear: string | null | undefined,
  targetAcademicYear: string,
): string | null {
  if (!currentLevel || !currentLevel.trim()) return null;
  const trimmed = currentLevel.trim();
  const currentStart = parseAcademicYearStart(currentAcademicYear);
  const targetStart = parseAcademicYearStart(targetAcademicYear);
  if (!currentStart || !targetStart || currentStart === targetStart) {
    return trimmed;
  }
  const diff = currentStart - targetStart;

  const levelMatch = /^(level\s*)?([1-9]\d{2})$/i.exec(trimmed);
  if (levelMatch) {
    const prefix = levelMatch[1] ? 'Level ' : '';
    const num = Number.parseInt(levelMatch[2], 10);
    const adjusted = Math.max(100, num - diff * 100);
    return `${prefix}${adjusted}`;
  }

  const yearMatch = /^year\s*(\d+)$/i.exec(trimmed);
  if (yearMatch) {
    const num = Number.parseInt(yearMatch[1], 10);
    const adjusted = Math.max(1, num - diff);
    return `Year ${adjusted}`;
  }

  return trimmed;
}

export async function getStudentCurrentAcademicYear(
  pool: pg.Pool,
  studentId: string,
  nowMs: number = Date.now(),
): Promise<string> {
  const res = await pool.query<{ academic_year: string | null }>(
    `SELECT academic_year FROM student_academic_profiles WHERE student_id = $1 LIMIT 1`,
    [studentId],
  );
  const fromProfile = normalizeSelectableYear(res.rows[0]?.academic_year);
  return fromProfile ?? getDefaultCurrentAcademicYear(nowMs);
}

export async function checkStudentViewYearState(
  pool: pg.Pool,
  studentId: string | null,
  rawViewYear: string | null | undefined,
  nowMs: number = Date.now(),
): Promise<{
  normalizedViewYear: string | null;
  currentAcademicYear: string;
  isPast: boolean;
}> {
  const currentAcademicYear = studentId
    ? await getStudentCurrentAcademicYear(pool, studentId, nowMs)
    : getDefaultCurrentAcademicYear(nowMs);
  const normalizedViewYear = normalizeSelectableYear(rawViewYear);
  if (!normalizedViewYear) {
    return {
      normalizedViewYear: null,
      currentAcademicYear,
      isPast: false,
    };
  }
  const viewStart = parseAcademicYearStart(normalizedViewYear);
  const currentStart = parseAcademicYearStart(currentAcademicYear);
  const isPast = viewStart !== null && currentStart !== null && viewStart < currentStart;
  return {
    normalizedViewYear,
    currentAcademicYear,
    isPast,
  };
}

export async function listStudentSelectableAcademicYears(
  pool: pg.Pool,
  studentId: string,
  nowMs: number = Date.now(),
): Promise<{
  currentAcademicYear: string;
  years: SelectableAcademicYearDTO[];
  history: AcademicYearHistoryRecordDTO[];
}> {
  const [profileRes, resultsRes, coursesRes, wrappedRes, focusRes, historyRes] = await Promise.all([
    pool.query<{
      academic_year: string | null;
      program_level: string | null;
      department: string | null;
      faculty: string | null;
      institution: string | null;
      specialization: string | null;
    }>(
      `SELECT academic_year, program_level, department, faculty, institution, specialization
       FROM student_academic_profiles
       WHERE student_id = $1
       LIMIT 1`,
      [studentId],
    ),
    pool.query<{ academic_year: string }>(
      `SELECT DISTINCT academic_year
       FROM academic_results
       WHERE student_id = $1 AND deleted_at IS NULL AND academic_year IS NOT NULL`,
      [studentId],
    ),
    pool.query<{ academic_year: string }>(
      `SELECT DISTINCT academic_year
       FROM enrolled_courses
       WHERE student_id = $1 AND academic_year IS NOT NULL`,
      [studentId],
    ),
    pool.query<{ academic_year: string }>(
      `SELECT DISTINCT academic_year
       FROM semester_wrapped_periods
       WHERE student_id = $1 AND academic_year IS NOT NULL`,
      [studentId],
    ),
    pool.query<{ started_at: Date }>(
      `SELECT started_at
       FROM focus_sessions
       WHERE student_id = $1 AND deleted_at IS NULL`,
      [studentId],
    ),
    pool.query<{
      id: string;
      student_id: string;
      academic_year: string;
      institution: string | null;
      faculty: string | null;
      department: string | null;
      program_level: string | null;
      specialization: string | null;
      source: 'current' | 'manual' | 'backfill';
      updated_at: Date;
    }>(
      `SELECT id, student_id, academic_year, institution, faculty, department,
              program_level, specialization, source, updated_at
       FROM student_academic_year_history
       WHERE student_id = $1
       ORDER BY academic_year DESC`,
      [studentId],
    ),
  ]);

  const profileRow = profileRes.rows[0] ?? null;
  const fallbackCurrent = getDefaultCurrentAcademicYear(nowMs);
  const currentAcademicYear = normalizeSelectableYear(profileRow?.academic_year) ?? fallbackCurrent;
  const currentStartYear =
    parseAcademicYearStart(currentAcademicYear) ?? parseAcademicYearStart(fallbackCurrent)!;

  const recordYears = new Set<string>();
  const addRecordYear = (raw: string | null | undefined) => {
    const norm = normalizeSelectableYear(raw);
    if (norm) recordYears.add(norm);
  };

  for (const r of resultsRes.rows) addRecordYear(r.academic_year);
  for (const c of coursesRes.rows) addRecordYear(c.academic_year);
  for (const w of wrappedRes.rows) addRecordYear(w.academic_year);
  for (const f of focusRes.rows) {
    recordYears.add(getAcademicYearForUtcMs(f.started_at.getTime()));
  }

  const historyMap = new Map<string, AcademicYearHistoryRecordDTO>();
  const historyList: AcademicYearHistoryRecordDTO[] = [];
  for (const h of historyRes.rows) {
    const norm = normalizeSelectableYear(h.academic_year) ?? h.academic_year;
    const dto: AcademicYearHistoryRecordDTO = {
      id: h.id,
      studentId: h.student_id,
      academicYear: norm,
      institution: h.institution,
      faculty: h.faculty,
      department: h.department,
      programLevel: h.program_level,
      specialization: h.specialization,
      source: h.source,
      updatedAt: h.updated_at.toISOString(),
    };
    historyMap.set(norm, dto);
    historyList.push(dto);
    if (h.source === 'manual') {
      recordYears.add(norm);
    }
  }

  let maxStartYear = Math.max(currentStartYear, MIN_SELECTABLE_START_YEAR);
  for (const yr of recordYears) {
    const s = parseAcademicYearStart(yr);
    if (s !== null && s > maxStartYear) {
      maxStartYear = s;
    }
  }

  const years: SelectableAcademicYearDTO[] = [];
  for (let start = maxStartYear; start >= MIN_SELECTABLE_START_YEAR; start -= 1) {
    const academicYear = formatAcademicYearFromStart(start);
    const saved = historyMap.get(academicYear);
    const isCurrent = academicYear === currentAcademicYear;
    const hasRecords = recordYears.has(academicYear);
    const programLevel = isCurrent
      ? profileRow?.program_level ?? saved?.programLevel ?? null
      : saved?.programLevel ??
        computeBackfilledProgramLevel(profileRow?.program_level, currentAcademicYear, academicYear);
    const department = isCurrent
      ? profileRow?.department ?? saved?.department ?? null
      : saved?.department ?? (hasRecords ? profileRow?.department ?? null : null);

    years.push({
      academicYear,
      startYear: start,
      hasRecords,
      isCurrent,
      programLevel,
      department,
      source: isCurrent ? 'current' : saved ? saved.source : 'none',
    });
  }

  return {
    currentAcademicYear,
    years,
    history: historyList,
  };
}

export async function getYearScopedAcademicProfile(
  pool: pg.Pool,
  studentId: string,
  rawViewYear?: string | null,
  nowMs: number = Date.now(),
): Promise<{
  profile: StudentAcademicProfileDTO;
  viewYear: string;
  currentAcademicYear: string;
  isPastYearView: boolean;
}> {
  const baseProfile = await getStudentAcademicProfile(pool, studentId, nowMs);
  const currentAcademicYear =
    normalizeSelectableYear(baseProfile.academicYear) ?? getDefaultCurrentAcademicYear(nowMs);
  const requestedYear = normalizeSelectableYear(rawViewYear);

  if (!requestedYear || requestedYear === currentAcademicYear) {
    return {
      profile: {
        ...baseProfile,
        academicYear: baseProfile.academicYear ?? currentAcademicYear,
      },
      viewYear: baseProfile.academicYear ?? currentAcademicYear,
      currentAcademicYear,
      isPastYearView: false,
    };
  }

  const reqStart = parseAcademicYearStart(requestedYear);
  const curStart = parseAcademicYearStart(currentAcademicYear);
  const isPastYearView = reqStart !== null && curStart !== null && reqStart < curStart;

  const [histRes, wrappedRes] = await Promise.all([
    pool.query<{
      institution: string | null;
      faculty: string | null;
      department: string | null;
      program_level: string | null;
      specialization: string | null;
    }>(
      `SELECT institution, faculty, department, program_level, specialization
       FROM student_academic_year_history
       WHERE student_id = $1 AND academic_year = $2
       LIMIT 1`,
      [studentId, requestedYear],
    ),
    pool.query<{
      academic_year: string | null;
      semester_name: string | null;
      start_date: Date | string;
      end_date: Date | string;
    }>(
      `SELECT academic_year, semester_name, start_date, end_date
       FROM semester_wrapped_periods
       WHERE student_id = $1
       ORDER BY end_date DESC`,
      [studentId],
    ),
  ]);

  const hist = histRes.rows[0];
  const knownTermDates: KnownTermDateDTO[] = [];
  for (const w of wrappedRes.rows) {
    const ny = normalizeSelectableYear(w.academic_year);
    const ns = canonicalSemesterName(w.semester_name);
    if (ny === requestedYear && ns) {
      const sd =
        typeof w.start_date === 'string'
          ? w.start_date.slice(0, 10)
          : w.start_date.toISOString().slice(0, 10);
      const ed =
        typeof w.end_date === 'string'
          ? w.end_date.slice(0, 10)
          : w.end_date.toISOString().slice(0, 10);
      knownTermDates.push({ academicYear: ny, semester: ns, startDate: sd, endDate: ed });
    }
  }

  const scopedLevel =
    hist?.program_level ??
    computeBackfilledProgramLevel(baseProfile.programLevel, currentAcademicYear, requestedYear);

  return {
    profile: {
      ...baseProfile,
      institution: hist?.institution ?? baseProfile.institution,
      faculty: hist?.faculty ?? baseProfile.faculty,
      department: hist?.department ?? baseProfile.department,
      programLevel: scopedLevel,
      specialization: hist?.specialization ?? baseProfile.specialization,
      academicYear: requestedYear,
      termStartDate: knownTermDates[0]?.startDate ?? null,
      termEndDate: knownTermDates[0]?.endDate ?? null,
      knownTermDates,
      effectiveHoliday: isPastYearView
        ? {
            isHoliday: false,
            reason: 'active_term',
            holidayKind: null,
            effectiveEndDate: null,
            label: `Viewing archived academic year ${requestedYear} (read-only).`,
          }
        : baseProfile.effectiveHoliday,
    },
    viewYear: requestedYear,
    currentAcademicYear,
    isPastYearView,
  };
}

export async function syncCurrentProfileToYearHistory(
  pool: pg.Pool,
  studentId: string,
  actorUserId: string,
  profile: {
    academicYear: string | null;
    institution: string | null;
    faculty: string | null;
    department: string | null;
    programLevel: string | null;
    specialization: string | null;
  },
): Promise<void> {
  const normYear = normalizeSelectableYear(profile.academicYear);
  if (!normYear) return;
  await pool.query(
    `INSERT INTO student_academic_year_history (
       student_id, academic_year, institution, faculty, department,
       program_level, specialization, source, updated_by, updated_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'current', $8, NOW())
     ON CONFLICT (student_id, academic_year) DO UPDATE SET
       institution = COALESCE(EXCLUDED.institution, student_academic_year_history.institution),
       faculty = COALESCE(EXCLUDED.faculty, student_academic_year_history.faculty),
       department = COALESCE(EXCLUDED.department, student_academic_year_history.department),
       program_level = COALESCE(EXCLUDED.program_level, student_academic_year_history.program_level),
       specialization = COALESCE(EXCLUDED.specialization, student_academic_year_history.specialization),
       source = 'current',
       updated_by = EXCLUDED.updated_by,
       updated_at = NOW()`,
    [
      studentId,
      normYear,
      profile.institution,
      profile.faculty,
      profile.department,
      profile.programLevel,
      profile.specialization,
      actorUserId,
    ],
  );
}

export async function upsertAcademicYearHistory(
  pool: pg.Pool,
  studentId: string,
  academicYear: string,
  actorUserId: string,
  patch: {
    institution?: string | null;
    faculty?: string | null;
    department?: string | null;
    programLevel?: string | null;
    specialization?: string | null;
  },
): Promise<AcademicYearHistoryRecordDTO> {
  const normYear = normalizeSelectableYear(academicYear);
  if (!normYear) {
    throw new Error('Academic year must use YYYY/YYYY format (e.g. 2023/2024).');
  }

  const existingRes = await pool.query<{
    institution: string | null;
    faculty: string | null;
    department: string | null;
    program_level: string | null;
    specialization: string | null;
  }>(
    `SELECT institution, faculty, department, program_level, specialization
     FROM student_academic_year_history
     WHERE student_id = $1 AND academic_year = $2
     LIMIT 1`,
    [studentId, normYear],
  );
  const prev = existingRes.rows[0];

  const res = await pool.query<{
    id: string;
    student_id: string;
    academic_year: string;
    institution: string | null;
    faculty: string | null;
    department: string | null;
    program_level: string | null;
    specialization: string | null;
    source: 'current' | 'manual' | 'backfill';
    updated_at: Date;
  }>(
    `INSERT INTO student_academic_year_history (
       student_id, academic_year, institution, faculty, department,
       program_level, specialization, source, updated_by, updated_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'manual', $8, NOW())
     ON CONFLICT (student_id, academic_year) DO UPDATE SET
       institution = EXCLUDED.institution,
       faculty = EXCLUDED.faculty,
       department = EXCLUDED.department,
       program_level = EXCLUDED.program_level,
       specialization = EXCLUDED.specialization,
       source = 'manual',
       updated_by = EXCLUDED.updated_by,
       updated_at = NOW()
     RETURNING id, student_id, academic_year, institution, faculty, department,
               program_level, specialization, source, updated_at`,
    [
      studentId,
      normYear,
      patch.institution !== undefined ? patch.institution : (prev?.institution ?? null),
      patch.faculty !== undefined ? patch.faculty : (prev?.faculty ?? null),
      patch.department !== undefined ? patch.department : (prev?.department ?? null),
      patch.programLevel !== undefined ? patch.programLevel : (prev?.program_level ?? null),
      patch.specialization !== undefined ? patch.specialization : (prev?.specialization ?? null),
      actorUserId,
    ],
  );

  const row = res.rows[0];
  return {
    id: row.id,
    studentId: row.student_id,
    academicYear: row.academic_year,
    institution: row.institution,
    faculty: row.faculty,
    department: row.department,
    programLevel: row.program_level,
    specialization: row.specialization,
    source: row.source,
    updatedAt: row.updated_at.toISOString(),
  };
}
