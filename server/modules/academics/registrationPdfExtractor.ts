import { normalizeCourseCode, type EnrollmentType } from './academicsEngine.js';

export interface ParsedRegistrationCourse {
  courseCode: string;
  courseName: string;
  creditValue: number;
  enrollmentType: EnrollmentType;
}

const COURSE_CODE_LINE_RE = /\b([A-Z]{2,5})\s*([0-9]{3}[A-Z]?)\b/g;

function inferEnrollmentTypeFromLine(line: string): EnrollmentType {
  const lower = line.toLowerCase();
  if (/\bcarry[\s-]?over\b|\bco\b/.test(lower)) return 'carry_over';
  if (/\bresit\b|\bretake\b|\brepeat\b/.test(lower)) return 'resit';
  return 'regular';
}

function cleanCourseTitle(raw: string): string {
  return raw
    .replace(/\b(compulsory|elective|core|required|regular|resit|retake|repeat|carry[\s-]?over)\b/gi, '')
    .replace(/\b\d+(?:\.\d+)?\s*(?:cr(?:edit)?s?|cv|cu)?\s*$/i, '')
    .replace(/[|•·–—-]+$/g, '')
    .replace(/^[|•·–—:\-\s]+/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

/**
 * Pure local parser for Form B / course registration PDF text.
 * Does NOT touch server/modules/results/pdfExtractor.ts.
 * Always produces an editable preview draft; students review before saving.
 */
export function parseRegistrationTextLocally(rawText: string): ParsedRegistrationCourse[] {
  const lines = rawText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('--- Page '));

  const seen = new Map<string, ParsedRegistrationCourse>();

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    // Skip obvious header/summary rows
    if (/^(course\s+code|total\s+credit|signature|student\s+name|matricule|faculty|department|academic\s+year|semester)\b/i.test(line)) {
      continue;
    }

    COURSE_CODE_LINE_RE.lastIndex = 0;
    const match = COURSE_CODE_LINE_RE.exec(line);
    if (!match) continue;

    // Ignore year-like false positives (e.g., "UB 2026")
    if (match[1] === 'UB' || match[1] === 'AY' || match[1] === 'YEAR' || match[1] === 'PAGE') {
      continue;
    }

    const code = normalizeCourseCode(`${match[1]}${match[2]}`);
    const afterCode = line.slice(match.index + match[0].length).trim();
    if (!afterCode) continue;

    // Look for credit value near the end of the line (commonly 1..12, e.g. "4" or "4.0" or "4 cr")
    let creditValue = 0;
    let titleSegment = afterCode;

    const trailingCredit = /(?:^|\s)([1-9]|1[0-5])(?:\.(0|5))?(?:\s*(?:cr(?:edit)?s?|cv|cu))?\s*(?:\b(?:C|E|R|Compulsory|Elective|Core|Regular|Resit|Carry[\s-]?over)\b.*)?$/i.exec(
      afterCode,
    );
    if (trailingCredit) {
      const parsed = Number.parseFloat(trailingCredit[1] + (trailingCredit[2] ? `.${trailingCredit[2]}` : ''));
      if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 15) {
        creditValue = parsed;
        titleSegment = afterCode.slice(0, trailingCredit.index).trim();
      }
    }

    // If title wrapped onto the next line and doesn't start with another course code, append it
    if (titleSegment.length < 3 && i + 1 < lines.length) {
      const nextLine = lines[i + 1];
      COURSE_CODE_LINE_RE.lastIndex = 0;
      if (!COURSE_CODE_LINE_RE.test(nextLine) && !/^(total|signature|date)\b/i.test(nextLine)) {
        titleSegment = `${titleSegment} ${nextLine}`.trim();
      }
    }

    const cleanedTitle = cleanCourseTitle(titleSegment);
    if (cleanedTitle.length < 3) continue;

    const nextLine = i + 1 < lines.length ? lines[i + 1] : '';
    COURSE_CODE_LINE_RE.lastIndex = 0;
    const nextIsCourseRow = nextLine.length > 0 && COURSE_CODE_LINE_RE.test(nextLine);
    const enrollmentType = inferEnrollmentTypeFromLine(nextIsCourseRow ? line : `${line} ${nextLine}`);

    if (!seen.has(code)) {
      seen.set(code, {
        courseCode: code,
        courseName: cleanedTitle,
        creditValue,
        enrollmentType,
      });
    }
  }

  return Array.from(seen.values());
}
