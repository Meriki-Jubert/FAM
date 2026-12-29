import { z } from 'zod';

export function stripJsonCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fullFence = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fullFence) return fullFence[1].trim();
  const embeddedFence = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (embeddedFence) return embeddedFence[1].trim();
  return trimmed;
}

export function parseJsonLenient(raw: string): unknown {
  const cleaned = stripJsonCodeFences(raw);
  try {
    return JSON.parse(cleaned);
  } catch {
    // Handle brief surrounding prose by slicing from the first JSON opener to its matching closer.
    const firstObj = cleaned.indexOf('{');
    const firstArr = cleaned.indexOf('[');
    let start = -1;
    let end = -1;
    if (firstObj !== -1 && (firstArr === -1 || firstObj < firstArr)) {
      start = firstObj;
      end = cleaned.lastIndexOf('}');
    } else if (firstArr !== -1) {
      start = firstArr;
      end = cleaned.lastIndexOf(']');
    }
    if (start !== -1 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1));
    }
    throw new SyntaxError('No valid JSON found');
  }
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
    (v) => (v === undefined || v === null || (typeof v === 'string' && v.trim() === '') ? null : v),
    z.string().trim().max(max).nullable(),
  );

const nullableOptionalBoolean = z.preprocess(
  (v) => (v === undefined ? null : v),
  z.boolean().nullable(),
);

const nullableOptionalEnergy = z.preprocess(
  (v) => (v === undefined || v === null || (typeof v === 'string' && v.trim() === '') ? null : v),
  z.enum(['low', 'ok', 'high']).nullable(),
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

export const PLANNER_DRAFT_PROMPT_EXAMPLE = JSON.stringify(
  {
    checkin: {
      isSchoolDay: null,
      returnTime: null,
      energy: 'low',
      heavyDay: null,
    },
    exams: [
      {
        courseCode: 'CSC201',
        courseName: 'Data Structures',
        kind: 'exam',
        title: 'Midterm test',
        dueDate: '2026-12-30',
        notes: null,
      },
    ],
    summary: 'Marked low energy for today and added your CSC201 midterm test.',
  },
  null,
  2,
);

const naturalCheckinSchema = z
  .object({
    isSchoolDay: nullableOptionalBoolean,
    returnTime: nullableTrimmed(5).refine((v) => v === null || hhmmRegex.test(v), {
      message: 'returnTime must be HH:MM (24-hour) or null.',
    }),
    energy: nullableOptionalEnergy,
    heavyDay: nullableOptionalBoolean,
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
    checkin: z.preprocess((v) => (v === undefined ? null : v), naturalCheckinSchema.nullable()),
    exams: z.array(naturalExamSchema).max(10),
    summary: z.string().trim().min(1).max(280),
  })
  .strict();

export type ValidatedNaturalPlannerDraft = z.infer<typeof naturalPlannerDraftSchema>;

export function parseNaturalPlannerDraftJson(rawJsonText: string): ValidatedNaturalPlannerDraft {
  let rawParsed: unknown;
  try {
    rawParsed = parseJsonLenient(rawJsonText);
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

export const PLANNER_INSIGHTS_PROMPT_EXAMPLE = JSON.stringify(
  {
    whyPlan: 'Your plan puts CSC201 first because the exam is coming up soon and it matches a recent weak topic.',
    topics: [
      {
        courseCode: 'CSC201',
        topic: 'Binary search tree deletions',
        source: 'quiz_mistake',
      },
    ],
  },
  null,
  2,
);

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
    rawParsed = parseJsonLenient(rawJsonText);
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

export const QUIZ_GENERATION_PROMPT_EXAMPLE = JSON.stringify(
  {
    title: 'Data Structures Practice Quiz',
    questions: [
      {
        question: 'What is the average lookup time in a balanced binary search tree?',
        options: ['O(1)', 'O(log n)', 'O(n)', 'O(n log n)'],
        correctIndex: 1,
        topic: 'Binary search trees',
        courseCode: 'CSC201',
        explanation: 'Each comparison cuts the remaining search space roughly in half, giving logarithmic time.',
      },
    ],
  },
  null,
  2,
);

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
    rawParsed = parseJsonLenient(rawJsonText);
  } catch {
    throw new Error('AI returned malformed JSON for the practice quiz.');
  }
  // Accept harmless slip: bare question array wrapped as { title, questions }.
  const normalized = Array.isArray(rawParsed)
    ? { title: 'Practice Quiz', questions: rawParsed }
    : rawParsed;
  const check = generatedQuizSchema.safeParse(normalized);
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

export const EXAM_TIMETABLE_PROMPT_EXAMPLE = JSON.stringify(
  {
    exams: [
      {
        courseCode: 'CSC201',
        courseName: 'Data Structures',
        kind: 'exam',
        title: 'CSC201 Final Exam',
        dueDate: '2026-12-30',
        startTime: '09:00',
        venue: 'Hall B',
        notes: null,
      },
    ],
    notes: null,
  },
  null,
  2,
);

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
    rawParsed = parseJsonLenient(rawJsonText);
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

// =========================================================================
// 5. AI Session-Based Daily Study Schedule
// =========================================================================
export const PLANNER_SCHEDULE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    summaryNote: { type: 'string' },
    whyPlan: { type: 'string' },
    sessions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          period: { type: 'string', enum: ['morning', 'afternoon', 'night'] },
          blocks: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                courseCode: { type: 'string' },
                startTime: { type: 'string', description: 'HH:MM 24h' },
                endTime: { type: 'string', description: 'HH:MM 24h' },
                suggestedTopic: { type: 'string' },
                reason: { type: 'string' },
              },
              required: ['courseCode', 'startTime', 'endTime', 'suggestedTopic', 'reason'],
            },
          },
        },
        required: ['period', 'blocks'],
      },
    },
    relax: {
      type: ['object', 'null'],
      properties: {
        label: { type: 'string' },
        startTime: { type: 'string', description: 'HH:MM 24h' },
        endTime: { type: 'string', description: 'HH:MM 24h' },
      },
      required: ['label', 'startTime', 'endTime'],
    },
  },
  required: ['summaryNote', 'whyPlan', 'sessions', 'relax'],
};

export const PLANNER_SCHEDULE_PROMPT_EXAMPLE = JSON.stringify(
  {
    summaryNote: 'Balanced 3-session day (3h total) leaving meals and late afternoon free.',
    whyPlan: 'Prioritizes your upcoming exam first while keeping evening blocks light for recovery.',
    sessions: [
      {
        period: 'morning',
        blocks: [
          {
            courseCode: 'CSC201',
            startTime: '08:30',
            endTime: '09:15',
            suggestedTopic: 'Review binary tree traversals and time complexity',
            reason: 'Exam in 3 days; highest priority morning focus.',
          },
          {
            courseCode: 'MAT204',
            startTime: '09:25',
            endTime: '10:10',
            suggestedTopic: 'Practice eigenvalue exercises',
            reason: 'Needs extra weekly hours.',
          },
        ],
      },
      {
        period: 'afternoon',
        blocks: [
          {
            courseCode: 'PHY201',
            startTime: '15:00',
            endTime: '15:45',
            suggestedTopic: 'Gauss law worked problems',
            reason: 'Keep active resit course moving steadily.',
          },
        ],
      },
      {
        period: 'night',
        blocks: [
          {
            courseCode: 'CSC201',
            startTime: '20:30',
            endTime: '21:15',
            suggestedTopic: 'Light flashcard recap on weak quiz topics',
            reason: 'Calm review before wind-down.',
          },
        ],
      },
    ],
    relax: {
      label: 'Short walk or stretch',
      startTime: '21:20',
      endTime: '21:45',
    },
  },
  null,
  2,
);

const aiScheduleBlockSchema = z
  .object({
    courseCode: z.string().trim().min(1).max(32).transform((v) => v.toUpperCase()),
    startTime: z.string().trim().regex(hhmmRegex, 'startTime must be HH:MM'),
    endTime: z.string().trim().regex(hhmmRegex, 'endTime must be HH:MM'),
    suggestedTopic: z.string().trim().min(2).max(160),
    reason: z.string().trim().min(2).max(200),
  })
  .strict();

const aiScheduleSessionSchema = z
  .object({
    period: z.enum(['morning', 'afternoon', 'night']),
    blocks: z.array(aiScheduleBlockSchema).min(1).max(3),
  })
  .strict();

const aiScheduleRelaxSchema = z
  .object({
    label: z.string().trim().min(1).max(100),
    startTime: z.string().trim().regex(hhmmRegex, 'relax.startTime must be HH:MM'),
    endTime: z.string().trim().regex(hhmmRegex, 'relax.endTime must be HH:MM'),
  })
  .strict();

export const aiPlannerScheduleSchema = z
  .object({
    summaryNote: z.string().trim().min(2).max(280),
    whyPlan: z.string().trim().min(2).max(360),
    sessions: z.array(aiScheduleSessionSchema).min(0).max(3),
    relax: z.preprocess((v) => (v === undefined ? null : v), aiScheduleRelaxSchema.nullable()),
  })
  .strict();

export type ValidatedAiPlannerSchedule = z.infer<typeof aiPlannerScheduleSchema>;

export function parseAiPlannerScheduleJson(rawJsonText: string): ValidatedAiPlannerSchedule {
  let rawParsed: unknown;
  try {
    rawParsed = parseJsonLenient(rawJsonText);
  } catch {
    throw new Error('AI returned malformed JSON for the daily study schedule.');
  }
  const check = aiPlannerScheduleSchema.safeParse(rawParsed);
  if (!check.success) {
    const issue = check.error.issues[0];
    throw new Error(
      `AI study schedule failed schema validation (${issue?.path.join('.') || 'root'}: ${issue?.message}).`,
    );
  }
  return check.data;
}

