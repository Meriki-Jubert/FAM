import { z } from 'zod';

function stripJsonCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

const hhmmRegex = /^([01]\d|2[0-3]):[0-5]\d$/;
const dateKeyRegex = /^\d{4}-\d{2}-\d{2}$/;

function isValidCalendarDate(dateKey: string): boolean {
  if (!dateKeyRegex.test(dateKey)) return false;
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const nullableTrimmed = (max: number) =>
  z.preprocess(
    (v) => (v === undefined || v === null || String(v).trim() === '' ? null : String(v).trim()),
    z.string().max(max).nullable(),
  );

// =========================================================================
// 1. Natural-language Planner Draft ("I'm tired, test Friday")
// =========================================================================
export const PLANNER_DRAFT_JSON_SCHEMA = {
  type: 'object',
  properties: {
    checkin: {
      type: ['object', 'null'],
      properties: {
        isSchoolDay: { type: ['boolean', 'null'] },
        returnTime: { type: ['string', 'null'], description: 'HH:MM 24h format or null' },
        energy: { type: ['string', 'null'], enum: ['low', 'ok', 'high', null] },
        heavyDay: { type: ['boolean', 'null'] },
      },
      required: ['isSchoolDay', 'returnTime', 'energy', 'heavyDay'],
    },
    exams: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          courseCode: { type: ['string', 'null'] },
          courseName: { type: ['string', 'null'] },
          kind: { type: 'string', enum: ['exam', 'assignment'] },
          title: { type: 'string' },
          dueDate: { type: 'string', description: 'YYYY-MM-DD' },
          notes: { type: ['string', 'null'] },
        },
        required: ['courseCode', 'courseName', 'kind', 'title', 'dueDate', 'notes'],
      },
    },
    summary: { type: 'string' },
  },
  required: ['checkin', 'exams', 'summary'],
};

const naturalCheckinSchema = z
  .object({
    isSchoolDay: z.boolean().nullable(),
    returnTime: nullableTrimmed(5).refine((v) => v === null || hhmmRegex.test(v), {
      message: 'returnTime must be HH:MM (24-hour) or null.',
    }),
    energy: z.enum(['low', 'ok', 'high']).nullable(),
    heavyDay: z.boolean().nullable(),
  })
  .strict();

const naturalExamSchema = z
  .object({
    courseCode: nullableTrimmed(32).transform((v) => (v ? v.toUpperCase() : null)),
    courseName: nullableTrimmed(160),
    kind: z.enum(['exam', 'assignment']),
    title: z.string().trim().min(1).max(180),
    dueDate: z.string().trim().refine(isValidCalendarDate, {
      message: 'dueDate must be a valid YYYY-MM-DD date.',
    }),
    notes: nullableTrimmed(400),
  })
  .strict();

export const naturalPlannerDraftSchema = z
  .object({
    checkin: naturalCheckinSchema.nullable(),
    exams: z.array(naturalExamSchema).max(10),
    summary: z.string().trim().min(1).max(280),
  })
  .strict();

export type ValidatedNaturalPlannerDraft = z.infer<typeof naturalPlannerDraftSchema>;

export function parseNaturalPlannerDraftJson(rawJsonText: string): ValidatedNaturalPlannerDraft {
  let rawParsed: unknown;
  try {
    rawParsed = JSON.parse(stripJsonCodeFences(rawJsonText));
  } catch {
    throw new Error('AI returned malformed JSON for the planner draft.');
  }
  const check = naturalPlannerDraftSchema.safeParse(rawParsed);
  if (!check.success) {
    const issue = check.error.issues[0];
    throw new Error(
      `AI planner draft failed validation (${issue?.path.join('.') || 'root'}: ${issue?.message}).`,
    );
  }
  return check.data;
}

// =========================================================================
// 2. Planner Insights (suggested topic per course + short "why this plan")
// =========================================================================
export const PLANNER_INSIGHTS_JSON_SCHEMA = {
  type: 'object',
  properties: {
    whyPlan: { type: 'string', description: 'Short 1-2 sentence explanation of why today is structured this way.' },
    topics: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          courseCode: { type: 'string' },
          topic: { type: 'string' },
          source: { type: 'string', enum: ['notes', 'quiz_mistake', 'mixed'] },
        },
        required: ['courseCode', 'topic', 'source'],
      },
    },
  },
  required: ['whyPlan', 'topics'],
};

const plannerTopicSchema = z
  .object({
    courseCode: z.string().trim().min(1).max(32).transform((v) => v.toUpperCase()),
    topic: z.string().trim().min(1).max(140),
    source: z.enum(['notes', 'quiz_mistake', 'mixed']),
  })
  .strict();

export const plannerInsightsSchema = z
  .object({
    whyPlan: z.string().trim().min(1).max(360),
    topics: z.array(plannerTopicSchema).max(20),
  })
  .strict();

export type ValidatedPlannerInsights = z.infer<typeof plannerInsightsSchema>;

export function parsePlannerInsightsJson(rawJsonText: string): ValidatedPlannerInsights {
  let rawParsed: unknown;
  try {
    rawParsed = JSON.parse(stripJsonCodeFences(rawJsonText));
  } catch {
    throw new Error('AI returned malformed JSON for planner insights.');
  }
  const check = plannerInsightsSchema.safeParse(rawParsed);
  if (!check.success) {
    const issue = check.error.issues[0];
    throw new Error(
      `AI planner insights failed validation (${issue?.path.join('.') || 'root'}: ${issue?.message}).`,
    );
  }
  return check.data;
}

// =========================================================================
// 3. Quiz Room Generation
// =========================================================================
export const QUIZ_GENERATION_JSON_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    questions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          question: { type: 'string' },
          options: { type: 'array', items: { type: 'string' } },
          correctIndex: { type: 'integer', minimum: 0, maximum: 3 },
          topic: { type: 'string' },
          courseCode: { type: ['string', 'null'] },
          explanation: { type: 'string' },
        },
        required: ['question', 'options', 'correctIndex', 'topic', 'courseCode', 'explanation'],
      },
    },
  },
  required: ['title', 'questions'],
};

const quizQuestionSchema = z
  .object({
    question: z.string().trim().min(5).max(500),
    options: z.array(z.string().trim().min(1).max(240)).length(4),
    correctIndex: z.number().int().min(0).max(3),
    topic: z.string().trim().min(1).max(120),
    courseCode: nullableTrimmed(32).transform((v) => (v ? v.toUpperCase() : null)),
    explanation: z.string().trim().min(5).max(600),
  })
  .strict();

export const generatedQuizSchema = z
  .object({
    title: z.string().trim().min(2).max(120),
    questions: z.array(quizQuestionSchema).min(1).max(15),
  })
  .strict();

export type ValidatedQuizQuestion = z.infer<typeof quizQuestionSchema>;
export type ValidatedGeneratedQuiz = z.infer<typeof generatedQuizSchema>;

export function parseGeneratedQuizJson(rawJsonText: string): ValidatedGeneratedQuiz {
  let rawParsed: unknown;
  try {
    rawParsed = JSON.parse(stripJsonCodeFences(rawJsonText));
  } catch {
    throw new Error('AI returned malformed JSON for the practice quiz.');
  }
  const check = generatedQuizSchema.safeParse(rawParsed);
  if (!check.success) {
    const issue = check.error.issues[0];
    throw new Error(
      `AI quiz output failed validation (${issue?.path.join('.') || 'root'}: ${issue?.message}).`,
    );
  }
  return check.data;
}

// =========================================================================
// 4. Exam Timetable Reader
// =========================================================================
export const EXAM_TIMETABLE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    exams: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          courseCode: { type: ['string', 'null'] },
          courseName: { type: ['string', 'null'] },
          kind: { type: 'string', enum: ['exam', 'assignment'] },
          title: { type: 'string' },
          dueDate: { type: ['string', 'null'], description: 'YYYY-MM-DD or null if unclear' },
          startTime: { type: ['string', 'null'], description: 'HH:MM 24h or null' },
          venue: { type: ['string', 'null'] },
          notes: { type: ['string', 'null'] },
        },
        required: ['courseCode', 'courseName', 'kind', 'title', 'dueDate', 'startTime', 'venue', 'notes'],
      },
    },
    notes: { type: ['string', 'null'] },
  },
  required: ['exams', 'notes'],
};

const timetableExamRowSchema = z
  .object({
    courseCode: nullableTrimmed(32).transform((v) => (v ? v.toUpperCase() : null)),
    courseName: nullableTrimmed(160),
    kind: z.enum(['exam', 'assignment']),
    title: z.string().trim().min(1).max(180),
    dueDate: nullableTrimmed(10).refine((v) => v === null || isValidCalendarDate(v), {
      message: 'dueDate must be a valid YYYY-MM-DD date or null.',
    }),
    startTime: nullableTrimmed(10).refine((v) => v === null || hhmmRegex.test(v), {
      message: 'startTime must be HH:MM (24-hour) or null.',
    }),
    venue: nullableTrimmed(120),
    notes: nullableTrimmed(300),
  })
  .strict();

export const examTimetableSchema = z
  .object({
    exams: z.array(timetableExamRowSchema).max(60),
    notes: nullableTrimmed(300),
  })
  .strict();

export type ValidatedTimetableExam = z.infer<typeof timetableExamRowSchema>;
export type ValidatedExamTimetable = z.infer<typeof examTimetableSchema>;

export function parseExamTimetableJson(rawJsonText: string): ValidatedExamTimetable {
  let rawParsed: unknown;
  try {
    rawParsed = JSON.parse(stripJsonCodeFences(rawJsonText));
  } catch {
    throw new Error('AI returned malformed JSON for the exam timetable.');
  }
  const check = examTimetableSchema.safeParse(rawParsed);
  if (!check.success) {
    const issue = check.error.issues[0];
    throw new Error(
      `AI timetable output failed validation (${issue?.path.join('.') || 'root'}: ${issue?.message}).`,
    );
  }
  return check.data;
}
