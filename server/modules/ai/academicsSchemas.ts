import { z } from 'zod';
import { parseJsonLenient } from './phase10bSchemas.js';

const nullableTrimmed = (max: number) =>
  z.preprocess(
    (v) => (v === undefined || v === null || (typeof v === 'string' && v.trim() === '') ? null : v),
    z.string().trim().max(max).nullable(),
  );

// =========================================================================
// 1. Registration PDF / Form B AI Fallback Extraction
// =========================================================================
export const REGISTRATION_PDF_JSON_SCHEMA = {
  type: 'object',
  properties: {
    courses: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          courseCode: { type: 'string' },
          courseName: { type: 'string' },
          creditValue: { type: 'number' },
          enrollmentType: { type: 'string', enum: ['regular', 'resit', 'carry_over'] },
        },
        required: ['courseCode', 'courseName', 'creditValue', 'enrollmentType'],
      },
    },
    notes: { type: ['string', 'null'] },
  },
  required: ['courses', 'notes'],
};

export const REGISTRATION_PDF_PROMPT_EXAMPLE = JSON.stringify(
  {
    courses: [
      {
        courseCode: 'CSC201',
        courseName: 'Data Structures',
        creditValue: 4,
        enrollmentType: 'regular',
      },
      {
        courseCode: 'MAT201',
        courseName: 'Linear Algebra',
        creditValue: 3,
        enrollmentType: 'resit',
      },
    ],
    notes: null,
  },
  null,
  2,
);

const registrationCourseRowSchema = z
  .object({
    courseCode: z
      .string()
      .trim()
      .min(2)
      .max(32)
      .transform((v) => v.toUpperCase().replace(/\s+/g, ' ')),
    courseName: z.string().trim().min(2).max(160),
    creditValue: z.preprocess(
      (v) => (v === null || v === undefined || v === '' ? 0 : Number(v)),
      z.number().finite().min(0).max(30),
    ),
    enrollmentType: z.preprocess(
      (v) => {
        if (typeof v !== 'string') return 'regular';
        const lower = v.trim().toLowerCase().replace(/[\s-]+/g, '_');
        if (lower === 'carry_over' || lower === 'carryover' || lower === 'co') return 'carry_over';
        if (lower === 'resit' || lower === 'retake' || lower === 'repeat') return 'resit';
        return 'regular';
      },
      z.enum(['regular', 'resit', 'carry_over']),
    ),
  })
  .strict();

export const registrationPdfSchema = z
  .object({
    courses: z.array(registrationCourseRowSchema).max(40),
    notes: nullableTrimmed(300),
  })
  .strict();

export type ValidatedRegistrationPdf = z.infer<typeof registrationPdfSchema>;

export function parseRegistrationPdfJson(rawJsonText: string): ValidatedRegistrationPdf {
  let rawParsed: unknown;
  try {
    rawParsed = parseJsonLenient(rawJsonText);
  } catch {
    throw new Error('AI returned malformed JSON for course registration courses.');
  }
  // Accept harmless slip: bare course array wrapped as { courses, notes: null }
  const normalized = Array.isArray(rawParsed)
    ? { courses: rawParsed, notes: null }
    : rawParsed;
  const check = registrationPdfSchema.safeParse(normalized);
  if (!check.success) {
    const issue = check.error.issues[0];
    throw new Error(
      `AI registration PDF output failed validation (${issue?.path.join('.') || 'root'}: ${issue?.message}).`,
    );
  }
  return check.data;
}

// =========================================================================
// 2. AI Academic Outlook (term_outlook)
// =========================================================================
export const ACADEMIC_OUTLOOK_JSON_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    priorityRisks: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          courseCode: { type: 'string' },
          level: { type: 'string', enum: ['low', 'watch', 'high'] },
          reason: { type: 'string' },
          nextAction: { type: 'string' },
        },
        required: ['courseCode', 'level', 'reason', 'nextAction'],
      },
    },
    nextTermFoundations: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          courseOrTopic: { type: 'string' },
          whyImportant: { type: 'string' },
          prepIdea: { type: 'string' },
        },
        required: ['courseOrTopic', 'whyImportant', 'prepIdea'],
      },
    },
    actionSteps: {
      type: 'array',
      items: { type: 'string' },
    },
  },
  required: ['summary', 'priorityRisks', 'nextTermFoundations', 'actionSteps'],
};

export const ACADEMIC_OUTLOOK_PROMPT_EXAMPLE = JSON.stringify(
  {
    summary:
      'Focus on stabilizing your two high-credit core courses and clearing your pending resit before finals.',
    priorityRisks: [
      {
        courseCode: 'CSC201',
        level: 'watch',
        reason: 'Borderline CA mark and recent missed quiz topics on trees.',
        nextAction: 'Schedule two 45-minute practice blocks on binary search trees this week.',
      },
    ],
    nextTermFoundations: [
      {
        courseOrTopic: 'Algorithms & Complexity',
        whyImportant:
          'Directly builds on Data Structures and is a core requirement in Computer Science.',
        prepIdea: 'Revisit Big-O notation and recursion exercises before next semester starts.',
      },
    ],
    actionSteps: [
      'Complete a timed quiz on your weakest enrolled course before Friday.',
      'Bring your CA log up to date as soon as new marks are posted.',
    ],
  },
  null,
  2,
);

const priorityRiskSchema = z
  .object({
    courseCode: z.string().trim().min(1).max(32).transform((v) => v.toUpperCase()),
    level: z.enum(['low', 'watch', 'high']),
    reason: z.string().trim().min(3).max(260),
    nextAction: z.string().trim().min(3).max(260),
  })
  .strict();

const nextTermFoundationSchema = z
  .object({
    courseOrTopic: z.string().trim().min(2).max(160),
    whyImportant: z.string().trim().min(3).max(280),
    prepIdea: z.string().trim().min(3).max(260),
  })
  .strict();

export const academicOutlookSchema = z
  .object({
    summary: z.string().trim().min(5).max(520),
    priorityRisks: z.preprocess(
      (v) => (v === undefined ? [] : v),
      z.array(priorityRiskSchema).max(10),
    ),
    nextTermFoundations: z.preprocess(
      (v) => (v === undefined ? [] : v),
      z.array(nextTermFoundationSchema).max(8),
    ),
    actionSteps: z.preprocess(
      (v) => (v === undefined ? [] : v),
      z.array(z.string().trim().min(3).max(220)).max(8),
    ),
  })
  .strict();

export type ValidatedAcademicOutlook = z.infer<typeof academicOutlookSchema>;

export function parseAcademicOutlookJson(rawJsonText: string): ValidatedAcademicOutlook {
  let rawParsed: unknown;
  try {
    rawParsed = parseJsonLenient(rawJsonText);
  } catch {
    throw new Error('AI returned malformed JSON for the academic outlook.');
  }
  const check = academicOutlookSchema.safeParse(rawParsed);
  if (!check.success) {
    const issue = check.error.issues[0];
    throw new Error(
      `AI academic outlook failed validation (${issue?.path.join('.') || 'root'}: ${issue?.message}).`,
    );
  }
  return check.data;
}

// =========================================================================
// 3. Holiday Prep Roadmap (sem2_prep | end_of_year_review)
// =========================================================================
export const HOLIDAY_PREP_JSON_SCHEMA = {
  type: 'object',
  properties: {
    headline: { type: 'string' },
    strategyNote: { type: 'string' },
    suggestedCourses: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          courseCodeOrName: { type: 'string' },
          priority: { type: 'string', enum: ['high', 'medium', 'light'] },
          why: { type: 'string' },
        },
        required: ['courseCodeOrName', 'priority', 'why'],
      },
    },
    prepTopics: {
      type: 'array',
      items: { type: 'string' },
    },
  },
  required: ['headline', 'strategyNote', 'suggestedCourses', 'prepTopics'],
};

export const HOLIDAY_PREP_PROMPT_EXAMPLE = JSON.stringify(
  {
    headline: 'Bridge the break with light daily review and strong foundations',
    strategyNote:
      'Keep sessions balanced under your free-day cap while tackling weak topics and previewing key next-term prerequisites.',
    suggestedCourses: [
      {
        courseCodeOrName: 'CSC204 Operating Systems',
        priority: 'high',
        why: 'Builds directly on Computer Architecture and is central to your department track.',
      },
    ],
    prepTopics: [
      'Review core recursion and pointer problems for 30 minutes a day.',
      'Re-read lecture notes for any weak course before registering for next semester.',
    ],
  },
  null,
  2,
);

export const holidayPrepSchema = z
  .object({
    headline: z.string().trim().min(4).max(180),
    strategyNote: z.string().trim().min(5).max(520),
    suggestedCourses: z.preprocess(
      (v) => (v === undefined ? [] : v),
      z
        .array(
          z
            .object({
              courseCodeOrName: z.string().trim().min(2).max(160),
              priority: z.enum(['high', 'medium', 'light']),
              why: z.string().trim().min(3).max(280),
            })
            .strict(),
        )
        .max(10),
    ),
    prepTopics: z.preprocess(
      (v) => (v === undefined ? [] : v),
      z.array(z.string().trim().min(3).max(220)).max(10),
    ),
  })
  .strict();

export type ValidatedHolidayPrep = z.infer<typeof holidayPrepSchema>;

export function parseHolidayPrepJson(rawJsonText: string): ValidatedHolidayPrep {
  let rawParsed: unknown;
  try {
    rawParsed = parseJsonLenient(rawJsonText);
  } catch {
    throw new Error('AI returned malformed JSON for the holiday prep roadmap.');
  }
  const check = holidayPrepSchema.safeParse(rawParsed);
  if (!check.success) {
    const issue = check.error.issues[0];
    throw new Error(
      `AI holiday prep failed validation (${issue?.path.join('.') || 'root'}: ${issue?.message}).`,
    );
  }
  return check.data;
}

// =========================================================================
// 4. Parent Safe Academic Brief (parent_brief)
// =========================================================================
export const PARENT_BRIEF_JSON_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    strengths: { type: 'array', items: { type: 'string' } },
    focusAreas: { type: 'array', items: { type: 'string' } },
    supportTips: { type: 'array', items: { type: 'string' } },
  },
  required: ['summary', 'strengths', 'focusAreas', 'supportTips'],
};

export const PARENT_BRIEF_PROMPT_EXAMPLE = JSON.stringify(
  {
    summary:
      'Child 1 is keeping steady weekly study habits and has a clear list of core courses this term.',
    strengths: ['Consistent focus sessions across core courses.'],
    focusAreas: ['One carry-over course needs extra attention ahead of exams.'],
    supportTips: ['Check in gently about progress on upcoming exam deadlines.'],
  },
  null,
  2,
);

export const parentBriefSchema = z
  .object({
    summary: z.string().trim().min(5).max(480),
    strengths: z.preprocess(
      (v) => (v === undefined ? [] : v),
      z.array(z.string().trim().min(3).max(220)).max(6),
    ),
    focusAreas: z.preprocess(
      (v) => (v === undefined ? [] : v),
      z.array(z.string().trim().min(3).max(220)).max(6),
    ),
    supportTips: z.preprocess(
      (v) => (v === undefined ? [] : v),
      z.array(z.string().trim().min(3).max(220)).max(6),
    ),
  })
  .strict();

export type ValidatedParentBrief = z.infer<typeof parentBriefSchema>;

export function parseParentBriefJson(rawJsonText: string): ValidatedParentBrief {
  let rawParsed: unknown;
  try {
    rawParsed = parseJsonLenient(rawJsonText);
  } catch {
    throw new Error('AI returned malformed JSON for the parent academic brief.');
  }
  const check = parentBriefSchema.safeParse(rawParsed);
  if (!check.success) {
    const issue = check.error.issues[0];
    throw new Error(
      `AI parent brief failed validation (${issue?.path.join('.') || 'root'}: ${issue?.message}).`,
    );
  }
  return check.data;
}
