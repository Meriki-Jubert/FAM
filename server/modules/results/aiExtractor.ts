import { GoogleGenAI } from '@google/genai';
import { computeGradeFlags } from './flags.js';
import {
  buildExtractionSummary,
  type ExtractedCourseRow,
  type PdfExtractionResult,
} from './pdfExtractor.js';

export function isAiFallbackEnabled(apiKey: string | null | undefined): boolean {
  return typeof apiKey === 'string' && apiKey.trim().length > 0;
}

const EXTRACTION_JSON_SCHEMA = {
  type: 'object',
  properties: {
    academicYear: { type: ['string', 'null'] },
    semester: { type: ['string', 'null'] },
    attemptedCredits: { type: ['number', 'null'] },
    creditsEarned: { type: ['number', 'null'] },
    printedGpaText: {
      type: ['string', 'null'],
      description: 'Exact GPA string as printed on the transcript, e.g. "3.40". Null if absent.',
    },
    rows: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          courseCode: { type: ['string', 'null'] },
          courseName: { type: ['string', 'null'] },
          creditValue: { type: ['number', 'null'] },
          caMark: { type: ['number', 'null'] },
          examMark: { type: ['number', 'null'] },
          finalMark: { type: ['number', 'null'] },
          grade: { type: ['string', 'null'] },
        },
        required: [
          'courseCode',
          'courseName',
          'creditValue',
          'caMark',
          'examMark',
          'finalMark',
          'grade',
        ],
      },
    },
  },
  required: ['academicYear', 'semester', 'attemptedCredits', 'creditsEarned', 'printedGpaText', 'rows'],
} as const;

interface AiExtractedPayload {
  academicYear?: string | null;
  semester?: string | null;
  attemptedCredits?: number | null;
  creditsEarned?: number | null;
  printedGpaText?: string | null;
  rows?: Array<{
    courseCode?: string | null;
    courseName?: string | null;
    creditValue?: number | null;
    caMark?: number | null;
    examMark?: number | null;
    finalMark?: number | null;
    grade?: string | null;
  }>;
}

function toFiniteOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

export async function extractResultWithGemini(
  buffer: Buffer,
  options: {
    apiKey: string;
    gradePoints?: Record<string, number>;
  },
): Promise<PdfExtractionResult> {
  const ai = new GoogleGenAI({
    apiKey: options.apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  const base64Pdf = buffer.toString('base64');

  const interaction = await ai.interactions.create({
    model: 'gemini-helium',
    store: false,
    system_instruction:
      'Extract academic transcript fields verbatim from the PDF. Never compute, fix, or invent missing values. Return exact printed GPA text (preserving trailing decimals), exact attempted/earned credits, and every course row including CA, exam, final mark, and grade as printed. If the same course code appears more than once on the transcript (for example two rows with different grades such as B and F), extract EVERY printed row separately — NEVER merge, deduplicate, or drop repeated course codes. Merge wrapped multi-line course titles into courseName. Return null for any field not present in the document.',
    input: [
      {
        type: 'document',
        mime_type: 'application/pdf',
        data: base64Pdf,
      },
      {
        type: 'text',
        text: 'Extract the academic year, semester, attempted credits, credits earned, printed GPA text, and all course rows (courseCode, courseName, creditValue, caMark, examMark, finalMark, grade) as JSON.',
      },
    ],
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: EXTRACTION_JSON_SCHEMA,
    },
  });

  const rawJson = interaction.output_text?.trim() ?? '';
  if (!rawJson) {
    throw new Error('AI extraction returned an empty response.');
  }

  let parsed: AiExtractedPayload;
  try {
    parsed = JSON.parse(rawJson) as AiExtractedPayload;
  } catch {
    throw new Error('AI extraction returned malformed JSON.');
  }

  const rawRows = Array.isArray(parsed.rows) ? parsed.rows : [];
  const hasCaExam = rawRows.some(
    (r) => toFiniteOrNull(r.caMark) !== null || toFiniteOrNull(r.examMark) !== null,
  );
  const hasMark = rawRows.some(
    (r) => toFiniteOrNull(r.finalMark) !== null || hasCaExam,
  );

  const rows: ExtractedCourseRow[] = rawRows.map((r) => {
    const row = {
      courseCode: r.courseCode?.trim().toUpperCase() || null,
      courseName: r.courseName?.trim() || null,
      creditValue: toFiniteOrNull(r.creditValue),
      caMark: toFiniteOrNull(r.caMark),
      examMark: toFiniteOrNull(r.examMark),
      finalMark: toFiniteOrNull(r.finalMark),
      grade: r.grade?.trim().toUpperCase() || null,
    };
    return {
      ...row,
      flags: computeGradeFlags(row, {
        expectCaExam: hasCaExam,
        expectMark: hasMark,
      }),
    };
  });

  const printedGpaText = parsed.printedGpaText?.trim() || null;
  const printedGpaNum = printedGpaText ? toFiniteOrNull(printedGpaText.split('/')[0]?.trim()) : null;

  return buildExtractionSummary({
    source: 'gemini_ai',
    academicYear: parsed.academicYear?.trim() || null,
    semester: parsed.semester?.trim() || null,
    attemptedCredits: toFiniteOrNull(parsed.attemptedCredits),
    creditsEarned: toFiniteOrNull(parsed.creditsEarned),
    printedGpa: printedGpaNum,
    printedGpaText,
    rows,
    pageCount: 0,
    extractedCharCount: rawJson.length,
    gradePoints: options.gradePoints,
    message:
      rows.length > 0
        ? `AI fallback extracted ${rows.length} course ${rows.length === 1 ? 'row' : 'rows'}. Review carefully before saving — never auto-verified.`
        : 'AI fallback did not find any course rows. Please enter grades manually.',
  });
}
