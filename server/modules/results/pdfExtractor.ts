import {
  computeGpaMismatchFlag,
  computeGradeFlags,
  recomputeWeightedGpa,
  type ExtractionFlag,
} from './flags.js';

export type ExtractionStatus = 'extracted' | 'scanned' | 'failed';
export type ExtractionSource = 'local_pdfjs' | 'gemini_ai';

export interface ExtractedCourseRow {
  courseCode: string | null;
  courseName: string | null;
  creditValue: number | null;
  caMark: number | null;
  examMark: number | null;
  finalMark: number | null;
  grade: string | null;
  flags: ExtractionFlag[];
}

export interface PdfExtractionResult {
  status: ExtractionStatus;
  source: ExtractionSource;
  message: string;
  academicYear: string | null;
  semester: string | null;
  attemptedCredits: number | null;
  creditsEarned: number | null;
  printedGpa: number | null;
  printedGpaText: string | null;
  recomputedGpa: number | null;
  rows: ExtractedCourseRow[];
  flags: ExtractionFlag[];
  pageCount: number;
  extractedCharCount: number;
  extractedAt: string;
}

interface PositionedToken {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
  page: number;
}

interface VisualRow {
  page: number;
  y: number;
  tokens: PositionedToken[];
  text: string;
}

type ColumnKey =
  | 'courseCode'
  | 'courseName'
  | 'creditValue'
  | 'caMark'
  | 'examMark'
  | 'finalMark'
  | 'grade';

interface DetectedColumn {
  key: ColumnKey;
  centerX: number;
  leftX: number;
  rightX: number;
  minX: number;
  maxX: number;
}

const COLUMN_SYNONYMS: Record<ColumnKey, string[]> = {
  courseCode: [
    'course code',
    'module code',
    'subject code',
    'unit code',
    'course no',
    'course #',
    'code',
    'subj code',
    'subj',
    'ref',
  ],
  courseName: [
    'course title',
    'course name',
    'module title',
    'module name',
    'subject title',
    'subject name',
    'unit title',
    'description',
    'title',
    'course',
    'module',
    'subject',
    'name',
  ],
  creditValue: [
    'credit value',
    'credit hours',
    'credits attempted',
    'credit unit',
    'credits',
    'credit',
    'cv',
    'cr',
    'cu',
    'ects',
    'units',
    'wt',
  ],
  caMark: [
    'continuous assessment',
    'cont assessment',
    'cont assess',
    'coursework',
    'assignment',
    'midterm',
    'internal',
    'c.a.',
    'c.a',
    'ca mark',
    'ca',
    'cw',
    'cat',
    'test',
  ],
  examMark: [
    'final exam',
    'examination',
    'end sem',
    'written',
    'external',
    'exam mark',
    'exam',
    'see',
  ],
  finalMark: [
    'final mark',
    'total mark',
    'total score',
    'overall mark',
    'final score',
    'overall',
    'percent',
    'average',
    'final',
    'total',
    'marks',
    'mark',
    'score',
    'avg',
    '%',
  ],
  grade: [
    'letter grade',
    'grade letter',
    'letter',
    'grade',
    'grd',
    'rating',
    'result',
  ],
};

// Higher priority keys checked earlier when matching a single cell header.
const SYNONYM_MATCH_ORDER: ColumnKey[] = [
  'courseCode',
  'creditValue',
  'caMark',
  'examMark',
  'finalMark',
  'grade',
  'courseName',
];

const COURSE_CODE_RE = /^[A-Z]{2,6}\s?-?\d{2,4}[A-Z]?$/;
const LEADING_COURSE_CODE_RE = /^([A-Z]{2,6}\s?-?\d{2,4}[A-Z]?)\s+(.+)$/;
const GRADE_TOKEN_RE = /^(?:[A-F][+-]?|P|NP|S|U|W|I|X|INC|ABS|PASS|FAIL)$/i;
const SUMMARY_STOP_RE =
  /\b(semester\s+gpa|cumulative\s+gpa|term\s+gpa|\bcgpa\b|\bgpa\b|grade\s+point\s+average|credits?\s+attempted|attempted\s+credits?|credits?\s+earned|earned\s+credits?|credit\s+earned|total\s+credits?|totals?\b|summary\b|remarks?\b|standing\b|dean|registrar|signature|printed\s+on|page\s+\d+\s+of\s+\d+|end\s+of\s+transcript)\b/i;

function normalizeHeaderText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ') // strip "(30)", "(100%)", etc.
    .replace(/[/:|_-]+/g, ' ')
    .replace(/[^a-z0-9.#% ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function matchHeaderKey(rawText: string): ColumnKey | null {
  const norm = normalizeHeaderText(rawText);
  if (!norm) return null;

  // Exact match first across all column synonyms
  for (const key of SYNONYM_MATCH_ORDER) {
    if (COLUMN_SYNONYMS[key].some((syn) => norm === syn)) {
      return key;
    }
  }
  // Starts-with / whole-word match for longer multi-word labels (e.g., "ca 30", "exam 70", "cv")
  for (const key of SYNONYM_MATCH_ORDER) {
    for (const syn of COLUMN_SYNONYMS[key]) {
      const escaped = syn.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`(?:^|\\s)${escaped}(?:$|\\s)`);
      if (re.test(norm)) {
        return key;
      }
    }
  }
  return null;
}

function groupTokensIntoRows(tokens: PositionedToken[]): VisualRow[] {
  const byPage = new Map<number, PositionedToken[]>();
  for (const t of tokens) {
    const arr = byPage.get(t.page) ?? [];
    arr.push(t);
    byPage.set(t.page, arr);
  }

  const rows: VisualRow[] = [];
  const sortedPages = Array.from(byPage.keys()).sort((a, b) => a - b);

  for (const page of sortedPages) {
    const pageTokens = byPage.get(page)!;
    // Sort top-to-bottom (higher PDF y first), then left-to-right
    pageTokens.sort((a, b) => {
      if (Math.abs(b.y - a.y) > 0.5) return b.y - a.y;
      return a.x - b.x;
    });

    const pageRows: Array<{ y: number; tokens: PositionedToken[] }> = [];
    for (const token of pageTokens) {
      const tol = Math.max(3.5, Math.min(token.height || 8, 10) * 0.45);
      let matched = pageRows.find((r) => Math.abs(r.y - token.y) <= tol);
      if (!matched) {
        matched = { y: token.y, tokens: [] };
        pageRows.push(matched);
      }
      matched.tokens.push(token);
      // Running average y keeps wrapped/baseline-shifted glyphs together
      matched.y = matched.tokens.reduce((sum, item) => sum + item.y, 0) / matched.tokens.length;
    }

    pageRows.sort((a, b) => b.y - a.y);

    for (const r of pageRows) {
      r.tokens.sort((a, b) => a.x - b.x);
      rows.push({
        page,
        y: r.y,
        tokens: r.tokens,
        text: r.tokens.map((t) => t.str.trim()).filter(Boolean).join(' '),
      });
    }
  }

  return rows;
}

/**
 * Merges very close tokens (e.g., individual words or kerning fragments) into cell clusters
 * when horizontal gap is small relative to character width.
 */
function clusterRowTokens(tokens: PositionedToken[]): PositionedToken[] {
  if (tokens.length <= 1) return tokens;
  const sorted = [...tokens].sort((a, b) => a.x - b.x);
  const clusters: PositionedToken[] = [{ ...sorted[0] }];

  for (let i = 1; i < sorted.length; i += 1) {
    const prev = clusters[clusters.length - 1];
    const curr = sorted[i];
    const prevEnd = prev.x + (prev.width || prev.str.length * 4.5);
    const gap = curr.x - prevEnd;
    if (gap <= 7) {
      prev.str = `${prev.str}${gap > 1.5 ? ' ' : ''}${curr.str}`.replace(/\s+/g, ' ').trim();
      prev.width = Math.max(prevEnd, curr.x + curr.width) - prev.x;
    } else {
      clusters.push({ ...curr });
    }
  }
  return clusters;
}

function buildColumnsFromClusters(clusters: PositionedToken[]): DetectedColumn[] | null {
  const matched: Array<{ key: ColumnKey; token: PositionedToken }> = [];
  const usedKeys = new Set<ColumnKey>();

  for (const cluster of clusters) {
    // Handle cases where pdfjs puts two short headers in one cluster separated by spaces
    const key = matchHeaderKey(cluster.str);
    if (key && !usedKeys.has(key)) {
      usedKeys.add(key);
      matched.push({ key, token: cluster });
    }
  }

  // Must find at least 3 distinct table columns including either courseCode or courseName
  // and at least one numeric/grade column.
  const hasCourseId = usedKeys.has('courseCode') || usedKeys.has('courseName');
  const hasResultCol =
    usedKeys.has('creditValue') ||
    usedKeys.has('caMark') ||
    usedKeys.has('examMark') ||
    usedKeys.has('finalMark') ||
    usedKeys.has('grade');

  if (matched.length < 3 || !hasCourseId || !hasResultCol) {
    return null;
  }

  matched.sort((a, b) => a.token.x - b.token.x);

  return matched.map((item, idx) => {
    const itemWidth = item.token.width || item.token.str.length * 5;
    const centerX = item.token.x + itemWidth / 2;
    const prev = matched[idx - 1];
    const next = matched[idx + 1];
    const prevRight = prev ? prev.token.x + (prev.token.width || prev.token.str.length * 5) : -Infinity;
    const prevCenter = prev ? prev.token.x + (prev.token.width || prev.token.str.length * 5) / 2 : -Infinity;
    const nextCenter = next ? next.token.x + (next.token.width || next.token.str.length * 5) / 2 : Infinity;

    const minX = prev ? (prevCenter + centerX) / 2 : -Infinity;
    const maxX = next ? (centerX + nextCenter) / 2 : Infinity;

    return {
      key: item.key,
      centerX,
      leftX: item.token.x,
      rightX: Math.max(item.token.x + itemWidth, prevRight),
      minX,
      maxX,
    };
  });
}

function detectHeaderAt(rows: VisualRow[], startIdx: number): {
  columns: DetectedColumn[];
  consumedRows: number;
} | null {
  const row = rows[startIdx];
  const singleClusters = clusterRowTokens(row.tokens);
  const singleCols = buildColumnsFromClusters(singleClusters);
  if (singleCols && singleCols.length >= 4) {
    return { columns: singleCols, consumedRows: 1 };
  }

  // Try merging with the next visually close row on the same page (two-line table headers)
  const nextRow = rows[startIdx + 1];
  if (nextRow && nextRow.page === row.page && Math.abs(row.y - nextRow.y) <= 18) {
    const combinedTokens = [...row.tokens, ...nextRow.tokens].sort((a, b) => a.x - b.x);
    const merged: PositionedToken[] = [];
    for (const tok of combinedTokens) {
      const target = merged.find((m) => Math.abs(m.x - tok.x) <= 18);
      if (target) {
        target.str = `${target.str} ${tok.str}`.replace(/\s+/g, ' ').trim();
        target.width = Math.max(target.x + target.width, tok.x + tok.width) - Math.min(target.x, tok.x);
        target.x = Math.min(target.x, tok.x);
      } else {
        merged.push({ ...tok });
      }
    }
    const mergedCols = buildColumnsFromClusters(merged);
    if (mergedCols && mergedCols.length > (singleCols?.length ?? 0)) {
      return { columns: mergedCols, consumedRows: 2 };
    }
  }

  if (singleCols) {
    return { columns: singleCols, consumedRows: 1 };
  }
  return null;
}

function assignTokenToColumn(
  token: PositionedToken,
  columns: DetectedColumn[],
): ColumnKey {
  const tokenCenter = token.x + (token.width || token.str.length * 4) / 2;

  // For long left-aligned text (like course titles), prefer left-edge proximity when it fits inside the column
  const text = token.str.trim();
  const isLikelyTitle = text.length > 8 && !/^[\d.,]+$/.test(text) && !GRADE_TOKEN_RE.test(text);

  if (isLikelyTitle) {
    const byLeft = columns.find((c) => token.x >= c.minX - 6 && token.x <= c.maxX + 6);
    if (byLeft) return byLeft.key;
  }

  // Exact midpoint range check first
  const inRange = columns.find((c) => tokenCenter >= c.minX && tokenCenter < c.maxX);
  if (inRange) return inRange.key;

  // Fallback: nearest column center
  let best = columns[0];
  let bestDist = Math.abs(tokenCenter - best.centerX);
  for (let i = 1; i < columns.length; i += 1) {
    const dist = Math.abs(tokenCenter - columns[i].centerX);
    if (dist < bestDist) {
      best = columns[i];
      bestDist = dist;
    }
  }
  return best.key;
}

function parseNumericToken(raw: string): number | null {
  const cleaned = raw.trim().replace(/,/g, '.').replace(/%$/, '');
  if (!cleaned || cleaned === '-' || cleaned === '—' || cleaned === 'N/A' || cleaned === 'n/a') {
    return null;
  }
  // Handle values like "16.5/20" or "72/100"
  const fractionMatch = /^(\d+(?:\.\d+)?)\s*\/\s*\d+(?:\.\d+)?$/.exec(cleaned);
  if (fractionMatch) {
    const val = Number(fractionMatch[1]);
    return Number.isFinite(val) ? val : null;
  }
  const numMatch = /^-?\d+(?:\.\d+)?$/.exec(cleaned);
  if (!numMatch) return null;
  const val = Number(cleaned);
  return Number.isFinite(val) ? val : null;
}

function parseGradeToken(raw: string): string | null {
  const cleaned = raw.trim().toUpperCase();
  if (!cleaned || cleaned === '-' || cleaned === '—') return null;
  // Extract leading grade letter preserving +/- modifiers (e.g. "B+", "C+", "A-").
  // Do NOT use \b here because + and - are non-word characters and \b would backtrack to "B".
  const match = /^([A-F][+-]?|PASS|FAIL|ABS|INC|P|NP|S|U|W|I|X)(?=$|[\s,;()\/|*])/.exec(cleaned);
  return match ? match[1] : null;
}

function extractMetadata(fullText: string): {
  academicYear: string | null;
  semester: string | null;
  attemptedCredits: number | null;
  creditsEarned: number | null;
  printedGpa: number | null;
  printedGpaText: string | null;
} {
  // Academic Year: e.g. "Academic Year: 2024/2025", "AY 2025-2026", or bare "2024/2025"
  let academicYear: string | null = null;
  const yearLabelMatch =
    /(?:academic\s+year|session|year|ay)\s*[:\-]?\s*(\d{4}\s*[/\-]\s*\d{2,4})/i.exec(fullText);
  if (yearLabelMatch) {
    academicYear = yearLabelMatch[1].replace(/\s+/g, '');
  } else {
    const yearBareMatch = /\b(20\d{2}\s*[/\-]\s*20\d{2})\b/.exec(fullText);
    if (yearBareMatch) {
      academicYear = yearBareMatch[1].replace(/\s+/g, '');
    }
  }

  // Semester
  let semester: string | null = null;
  const semPatterns = [
    /(?:semester|term)\s*[:\-]\s*([A-Za-z0-9 ]{2,28}?)(?:\s{2,}|\n|$|\||,)/i,
    /\b((?:first|second|third|resit|summer)\s+semester)\b/i,
    /\b(semester\s*(?:1|2|3|I|II|III|one|two|three))\b/i,
    /\b((?:fall|spring|summer|winter)\s+20\d{2})\b/i,
  ];
  for (const pat of semPatterns) {
    const m = pat.exec(fullText);
    if (m && m[1]) {
      semester = m[1].replace(/\s+/g, ' ').trim();
      break;
    }
  }

  // Attempted Credits
  let attemptedCredits: number | null = null;
  const attMatch =
    /(?:total\s+)?(?:credits?\s+attempted|attempted\s+credits?|credit\s+value\s+attempted|cv\s+attempted|att\.?\s*credits?)\s*[:\-=]?\s*(\d+(?:\.\d+)?)/i.exec(
      fullText,
    );
  if (attMatch) {
    attemptedCredits = Number(attMatch[1]);
  }

  // Credits Earned
  let creditsEarned: number | null = null;
  const earnedMatch =
    /(?:total\s+)?(?:credits?\s+earned|earned\s+credits?|credit\s+earned|cr\.?\s*earned|cv\s+earned)\s*[:\-=]?\s*(\d+(?:\.\d+)?)/i.exec(
      fullText,
    );
  if (earnedMatch) {
    creditsEarned = Number(earnedMatch[1]);
  }

  // Printed GPA (preserve exact decimal text like "3.40")
  let printedGpa: number | null = null;
  let printedGpaText: string | null = null;
  const gpaPatterns = [
    /(?:semester\s+gpa|term\s+gpa|session\s+gpa|sgpa)\s*[:\-=]?\s*(\d+(?:\.\d{1,3})?)(?:\s*\/\s*\d+(?:\.\d+)?)?/i,
    /\bgpa\s*[:\-=]?\s*(\d+(?:\.\d{1,3})?)(?:\s*\/\s*\d+(?:\.\d+)?)?/i,
    /(?:grade\s+point\s+average)\s*[:\-=]?\s*(\d+(?:\.\d{1,3})?)/i,
    /\bcgpa\s*[:\-=]?\s*(\d+(?:\.\d{1,3})?)/i,
  ];
  for (const pat of gpaPatterns) {
    const m = pat.exec(fullText);
    if (m && m[1]) {
      const num = Number(m[1]);
      if (Number.isFinite(num) && num >= 0 && num <= 10) {
        printedGpa = num;
        printedGpaText = m[1];
        break;
      }
    }
  }

  return {
    academicYear,
    semester,
    attemptedCredits: attemptedCredits !== null && Number.isFinite(attemptedCredits) ? attemptedCredits : null,
    creditsEarned: creditsEarned !== null && Number.isFinite(creditsEarned) ? creditsEarned : null,
    printedGpa,
    printedGpaText,
  };
}

function buildRowsFromTable(
  rows: VisualRow[],
  options: { gradePoints?: Record<string, number> },
): {
  extractedRows: ExtractedCourseRow[];
  hasCaExamCols: boolean;
  hasMarkCol: boolean;
  detectedHeader: boolean;
} {
  let activeColumns: DetectedColumn[] | null = null;
  let detectedHeader = false;
  let hasCaExamCols = false;
  let hasMarkCol = false;
  const extracted: Array<Omit<ExtractedCourseRow, 'flags'>> = [];

  let i = 0;
  while (i < rows.length) {
    const row = rows[i];
    const text = row.text.trim();
    if (!text) {
      i += 1;
      continue;
    }

    // Check if this line is a header (initial header or repeated header on subsequent page)
    const headerCandidate = detectHeaderAt(rows, i);
    if (headerCandidate) {
      activeColumns = headerCandidate.columns;
      detectedHeader = true;
      const keys = new Set(activeColumns.map((c) => c.key));
      if (keys.has('caMark') || keys.has('examMark')) hasCaExamCols = true;
      if (keys.has('finalMark') || keys.has('caMark') || keys.has('examMark')) hasMarkCol = true;
      i += headerCandidate.consumedRows;
      continue;
    }

    if (!activeColumns) {
      i += 1;
      continue;
    }

    // Stop or skip summary/footer rows once we're inside a table
    if (SUMMARY_STOP_RE.test(text)) {
      i += 1;
      continue;
    }

    // Bucket row tokens into detected column keys
    const buckets: Partial<Record<ColumnKey, string[]>> = {};
    for (const token of row.tokens) {
      const piece = token.str.trim();
      if (!piece) continue;
      const colKey = assignTokenToColumn(token, activeColumns);
      if (!buckets[colKey]) buckets[colKey] = [];
      buckets[colKey]!.push(piece);
    }

    let rawCode = (buckets.courseCode ?? []).join(' ').replace(/\s+/g, ' ').trim();
    let rawName = (buckets.courseName ?? []).join(' ').replace(/\s+/g, ' ').trim();
    const rawCredit = (buckets.creditValue ?? []).join(' ').trim();
    const rawCa = (buckets.caMark ?? []).join(' ').trim();
    const rawExam = (buckets.examMark ?? []).join(' ').trim();
    const rawFinal = (buckets.finalMark ?? []).join(' ').trim();
    const rawGrade = (buckets.grade ?? []).join(' ').trim();

    // Handle combined "CSC201 Introduction to Programming" token placed in courseCode or courseName
    if (rawCode && !COURSE_CODE_RE.test(rawCode)) {
      const split = LEADING_COURSE_CODE_RE.exec(rawCode);
      if (split) {
        rawCode = split[1].replace(/\s+/g, '');
        rawName = `${split[2]} ${rawName}`.trim();
      }
    } else if (!rawCode && rawName) {
      const split = LEADING_COURSE_CODE_RE.exec(rawName);
      if (split) {
        rawCode = split[1].replace(/\s+/g, '');
        rawName = split[2].trim();
      }
    }

    const normalizedCode = rawCode ? rawCode.replace(/\s+/g, '').toUpperCase() : '';
    const looksLikeCode = normalizedCode.length > 0 && COURSE_CODE_RE.test(normalizedCode);

    const creditValue = parseNumericToken(rawCredit);
    const caMark = parseNumericToken(rawCa);
    const examMark = parseNumericToken(rawExam);
    const finalMark = parseNumericToken(rawFinal);
    const grade = parseGradeToken(rawGrade);

    const hasAnyScore =
      creditValue !== null ||
      caMark !== null ||
      examMark !== null ||
      finalMark !== null ||
      grade !== null;

    // Wrapped course title continuation line: no course code, no scores, has title words, previous row exists
    if (!looksLikeCode && !hasAnyScore && extracted.length > 0) {
      const continuation = [rawName, rawCode]
        .filter((s) => s && !/^\d+$/.test(s))
        .join(' ')
        .trim();
      if (continuation && continuation.length <= 120 && !/^page\s+\d+/i.test(continuation)) {
        const prev = extracted[extracted.length - 1];
        prev.courseName = [prev.courseName, continuation].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
        i += 1;
        continue;
      }
    }

    // New course row if it has a valid course code OR has scores/grade plus some title text
    if (looksLikeCode || (hasAnyScore && rawName.length >= 2)) {
      extracted.push({
        courseCode: looksLikeCode ? normalizedCode : rawCode ? normalizedCode : null,
        courseName: rawName || null,
        creditValue,
        caMark,
        examMark,
        finalMark,
        grade,
      });
    }

    i += 1;
  }

  void options;
  const extractedRows: ExtractedCourseRow[] = extracted.map((row) => ({
    ...row,
    flags: computeGradeFlags(row, {
      expectCaExam: hasCaExamCols,
      expectMark: hasMarkCol,
    }),
  }));

  return { extractedRows, hasCaExamCols, hasMarkCol, detectedHeader };
}

export function buildExtractionSummary(input: {
  source: ExtractionSource;
  academicYear: string | null;
  semester: string | null;
  attemptedCredits: number | null;
  creditsEarned: number | null;
  printedGpa: number | null;
  printedGpaText: string | null;
  rows: ExtractedCourseRow[];
  pageCount: number;
  extractedCharCount: number;
  gradePoints?: Record<string, number>;
  message?: string;
}): PdfExtractionResult {
  const gpaCalc = recomputeWeightedGpa(
    input.rows.map((r) => ({ creditValue: r.creditValue, grade: r.grade })),
    input.gradePoints ?? {},
  );
  const topFlags: ExtractionFlag[] = [];
  const gpaFlag = computeGpaMismatchFlag(
    input.printedGpa,
    input.printedGpaText,
    gpaCalc.gpa,
  );
  if (gpaFlag) topFlags.push(gpaFlag);

  const rowFlagCount = input.rows.reduce((sum, r) => sum + r.flags.length, 0);
  const status: ExtractionStatus = input.rows.length > 0 || input.extractedCharCount >= 25 ? 'extracted' : 'scanned';

  let message = input.message;
  if (!message) {
    if (status === 'scanned') {
      message = "Can't read this PDF (looks scanned or image-only) — enter manually.";
    } else if (input.rows.length === 0) {
      message = 'Text was extracted, but no course table matched known column headers. Enter grades manually or try optional AI fallback if enabled.';
    } else if (topFlags.length > 0 || rowFlagCount > 0) {
      message = `Extracted ${input.rows.length} course ${input.rows.length === 1 ? 'row' : 'rows'} with ${topFlags.length + rowFlagCount} flag(s) to review before saving. Never auto-verified.`;
    } else {
      message = `Extracted ${input.rows.length} course ${input.rows.length === 1 ? 'row' : 'rows'}. Review and save below — never auto-verified.`;
    }
  }

  return {
    status,
    source: input.source,
    message,
    academicYear: input.academicYear,
    semester: input.semester,
    attemptedCredits: input.attemptedCredits,
    creditsEarned: input.creditsEarned,
    printedGpa: input.printedGpa,
    printedGpaText: input.printedGpaText,
    recomputedGpa: gpaCalc.gpa,
    rows: input.rows,
    flags: topFlags,
    pageCount: input.pageCount,
    extractedCharCount: input.extractedCharCount,
    extractedAt: new Date().toISOString(),
  };
}

export async function extractResultFromPdfBuffer(
  buffer: Buffer,
  options: { gradePoints?: Record<string, number> } = {},
): Promise<PdfExtractionResult> {
  try {
    // Dynamically import pdfjs legacy build so Node 22 handles it without browser DOM globals.
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const loadingTask = pdfjs.getDocument({
      data: new Uint8Array(buffer),
      disableFontFace: true,
      useSystemFonts: false,
      verbosity: 0,
    });

    const doc = await loadingTask.promise;
    const pageCount = doc.numPages;
    const allTokens: PositionedToken[] = [];

    for (let pageNum = 1; pageNum <= pageCount; pageNum += 1) {
      const page = await doc.getPage(pageNum);
      const textContent = await page.getTextContent();
      for (const rawItem of textContent.items) {
        if (!('str' in rawItem) || !('transform' in rawItem)) continue;
        const str = rawItem.str ?? '';
        if (!str.trim()) continue;
        const transform = rawItem.transform;
        allTokens.push({
          str,
          x: Number(transform[4] ?? 0),
          y: Number(transform[5] ?? 0),
          width: Number(rawItem.width ?? 0),
          height: Number(rawItem.height ?? Math.abs(transform[3] ?? 0)),
          page: pageNum,
        });
      }
    }

    await loadingTask.destroy();

    const rows = groupTokensIntoRows(allTokens);
    const fullText = rows.map((r) => r.text).join('\n');
    const extractedCharCount = fullText.replace(/\s+/g, '').length;

    // Scanned / image-only PDF detection
    if (extractedCharCount < 25) {
      return {
        status: 'scanned',
        source: 'local_pdfjs',
        message: "Can't read this PDF (looks scanned or image-only) — enter manually.",
        academicYear: null,
        semester: null,
        attemptedCredits: null,
        creditsEarned: null,
        printedGpa: null,
        printedGpaText: null,
        recomputedGpa: null,
        rows: [],
        flags: [],
        pageCount,
        extractedCharCount,
        extractedAt: new Date().toISOString(),
      };
    }

    const meta = extractMetadata(fullText);
    const table = buildRowsFromTable(rows, options);

    return buildExtractionSummary({
      source: 'local_pdfjs',
      ...meta,
      rows: table.extractedRows,
      pageCount,
      extractedCharCount,
      gradePoints: options.gradePoints,
    });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    return {
      status: 'failed',
      source: 'local_pdfjs',
      message: `Can't read this PDF automatically (${errMsg}) — enter manually.`,
      academicYear: null,
      semester: null,
      attemptedCredits: null,
      creditsEarned: null,
      printedGpa: null,
      printedGpaText: null,
      recomputedGpa: null,
      rows: [],
      flags: [],
      pageCount: 0,
      extractedCharCount: 0,
      extractedAt: new Date().toISOString(),
    };
  }
}
