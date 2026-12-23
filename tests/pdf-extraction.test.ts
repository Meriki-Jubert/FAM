import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isAiFallbackEnabled } from '../server/modules/results/aiExtractor.js';
import {
  computeGpaMismatchFlag,
  computeGradeFlags,
  recomputeWeightedGpa,
} from '../server/modules/results/flags.js';
import { extractResultFromPdfBuffer } from '../server/modules/results/pdfExtractor.js';
import { buildFakePdf, buildScannedEmptyFakePdf } from './helpers/fakePdf.js';

const UB_4_POINTS: Record<string, number> = {
  A: 4,
  'B+': 3.5,
  B: 3,
  'C+': 2.5,
  C: 2,
  'D+': 1.5,
  D: 1,
  F: 0,
};

describe('Phase 2.5 PDF auto-reading (local pdfjs-dist, multi-layout fake PDFs)', () => {
  it('extracts Layout 1 (UB-style columns, wrapped course title, CA/exam mismatch, exam 0, printed GPA mismatch)', async () => {
    const pdf = buildFakePdf([
      [
        { text: 'UNIVERSITY OF BUEA - FAKE RESULT SLIP', x: 140, y: 745, size: 13 },
        { text: 'Academic Year: 2024/2025', x: 50, y: 715 },
        { text: 'Semester 1', x: 320, y: 715 },

        // Header row
        { text: 'Code', x: 45, y: 675 },
        { text: 'Course Title', x: 115, y: 675 },
        { text: 'CV', x: 320, y: 675 },
        { text: 'CA', x: 365, y: 675 },
        { text: 'Exam', x: 410, y: 675 },
        { text: 'Total', x: 465, y: 675 },
        { text: 'Grade', x: 520, y: 675 },

        // Row 1: clean row with wrapped 2-line course title
        { text: 'CSC201', x: 45, y: 645 },
        { text: 'Data Structures and', x: 115, y: 645 },
        { text: '4', x: 325, y: 645 },
        { text: '24', x: 368, y: 645 },
        { text: '52', x: 414, y: 645 },
        { text: '76', x: 468, y: 645 },
        { text: 'B+', x: 525, y: 645 },
        { text: 'Algorithms Analysis', x: 115, y: 632 },

        // Row 2: CA (18) + Exam (30) = 48 != Total (55) -> CA_EXAM_MISMATCH
        { text: 'MTH202', x: 45, y: 608 },
        { text: 'Linear Algebra', x: 115, y: 608 },
        { text: '3', x: 325, y: 608 },
        { text: '18', x: 368, y: 608 },
        { text: '30', x: 414, y: 608 },
        { text: '55', x: 468, y: 608 },
        { text: 'C', x: 525, y: 608 },

        // Row 3: Exam mark is 0 -> EXAM_ZERO
        { text: 'ENG101', x: 45, y: 584 },
        { text: 'Technical Writing', x: 115, y: 584 },
        { text: '2', x: 325, y: 584 },
        { text: '15', x: 368, y: 584 },
        { text: '0', x: 414, y: 584 },
        { text: '15', x: 468, y: 584 },
        { text: 'F', x: 525, y: 584 },

        // Summary line: true UB GPA = (4*3.5 + 3*2 + 2*0)/9 = 20/9 = 2.22 != printed 3.10
        { text: 'Attempted Credits: 9', x: 50, y: 530 },
        { text: 'Credits Earned: 7', x: 220, y: 530 },
        { text: 'GPA: 3.10', x: 410, y: 530 },
      ],
    ]);

    const result = await extractResultFromPdfBuffer(pdf, { gradePoints: UB_4_POINTS });

    assert.equal(result.status, 'extracted');
    assert.equal(result.source, 'local_pdfjs');
    assert.equal(result.academicYear, '2024/2025');
    assert.match(result.semester ?? '', /1/);
    assert.equal(result.attemptedCredits, 9);
    assert.equal(result.creditsEarned, 7);
    assert.equal(result.printedGpa, 3.1);
    assert.equal(result.printedGpaText, '3.10');
    assert.equal(result.recomputedGpa, 2.222);

    assert.equal(result.rows.length, 3);

    const csc = result.rows.find((r) => r.courseCode === 'CSC201');
    assert.ok(csc, 'Expected CSC201 row');
    assert.equal(csc.courseName, 'Data Structures and Algorithms Analysis');
    assert.equal(csc.creditValue, 4);
    assert.equal(csc.caMark, 24);
    assert.equal(csc.examMark, 52);
    assert.equal(csc.finalMark, 76);
    assert.equal(csc.grade, 'B+');
    assert.equal(csc.flags.length, 0);

    const mth = result.rows.find((r) => r.courseCode === 'MTH202');
    assert.ok(mth, 'Expected MTH202 row');
    assert.ok(mth.flags.some((f) => f.code === 'CA_EXAM_MISMATCH'));

    const eng = result.rows.find((r) => r.courseCode === 'ENG101');
    assert.ok(eng, 'Expected ENG101 row');
    assert.equal(eng.examMark, 0);
    assert.ok(eng.flags.some((f) => f.code === 'EXAM_ZERO'));

    assert.ok(result.flags.some((f) => f.code === 'GPA_MISMATCH'));
  });

  it('extracts Layout 2 (reordered columns, synonym headers, wrapped title, matching GPA)', async () => {
    const pdf = buildFakePdf([
      [
        { text: 'POLYTECHNIC ACADEMIC TRANSCRIPT (FAKE SAMPLE)', x: 110, y: 745, size: 13 },
        { text: 'AY 2024-2025', x: 50, y: 715 },
        { text: 'Second Semester', x: 260, y: 715 },

        // Reordered synonym header row
        { text: 'Module Code', x: 40, y: 675 },
        { text: 'Credits', x: 125, y: 675 },
        { text: 'Subject', x: 185, y: 675 },
        { text: 'Coursework', x: 350, y: 675 },
        { text: 'Written', x: 420, y: 675 },
        { text: 'Letter', x: 475, y: 675 },
        { text: 'Final Mark', x: 520, y: 675 },

        // Row 1 (wrapped title)
        { text: 'PHY110', x: 40, y: 645 },
        { text: '3', x: 135, y: 645 },
        { text: 'Electricity and', x: 185, y: 645 },
        { text: '28', x: 365, y: 645 },
        { text: '54', x: 430, y: 645 },
        { text: 'A', x: 482, y: 645 },
        { text: '82', x: 530, y: 645 },
        { text: 'Magnetism Laboratory', x: 185, y: 632 },

        // Row 2
        { text: 'CHM105', x: 40, y: 608 },
        { text: '3', x: 135, y: 608 },
        { text: 'Organic Chemistry', x: 185, y: 608 },
        { text: '22', x: 365, y: 608 },
        { text: '44', x: 430, y: 608 },
        { text: 'B', x: 482, y: 608 },
        { text: '66', x: 530, y: 608 },

        // Summary: true UB GPA = (3*4 + 3*3)/6 = 3.50 (matches printed!)
        { text: 'Credit Attempted: 6', x: 50, y: 550 },
        { text: 'Credit Earned: 6', x: 220, y: 550 },
        { text: 'GPA: 3.50', x: 410, y: 550 },
      ],
    ]);

    const result = await extractResultFromPdfBuffer(pdf, { gradePoints: UB_4_POINTS });

    assert.equal(result.status, 'extracted');
    assert.equal(result.source, 'local_pdfjs');
    assert.equal(result.academicYear, '2024-2025');
    assert.match(result.semester ?? '', /2|Second/i);
    assert.equal(result.attemptedCredits, 6);
    assert.equal(result.creditsEarned, 6);
    assert.equal(result.printedGpaText, '3.50');
    assert.equal(result.recomputedGpa, 3.5);
    assert.ok(!result.flags.some((f) => f.code === 'GPA_MISMATCH'));

    assert.equal(result.rows.length, 2);

    const phy = result.rows.find((r) => r.courseCode === 'PHY110');
    assert.ok(phy, 'Expected PHY110 row');
    assert.equal(phy.courseName, 'Electricity and Magnetism Laboratory');
    assert.equal(phy.creditValue, 3);
    assert.equal(phy.caMark, 28);
    assert.equal(phy.examMark, 54);
    assert.equal(phy.finalMark, 82);
    assert.equal(phy.grade, 'A');
    assert.equal(phy.flags.length, 0);

    const chm = result.rows.find((r) => r.courseCode === 'CHM105');
    assert.ok(chm, 'Expected CHM105 row');
    assert.equal(chm.grade, 'B');
    assert.equal(chm.finalMark, 66);
  });

  it('detects scanned/image-only PDFs and tells user to enter manually', async () => {
    const scannedPdf = buildScannedEmptyFakePdf();
    const result = await extractResultFromPdfBuffer(scannedPdf, { gradePoints: UB_4_POINTS });

    assert.equal(result.status, 'scanned');
    assert.equal(result.source, 'local_pdfjs');
    assert.equal(result.rows.length, 0);
    assert.match(result.message, /can't read.*enter manually/i);
  });
});

describe('Phase 2.5 UB /4.0 GPA recomputation, flags, and AI fallback gating', () => {
  it('computes exact weighted GPA using UB /4.0 grade points', () => {
    const calc = recomputeWeightedGpa(
      [
        { creditValue: 3, grade: 'A' },   // 12
        { creditValue: 4, grade: 'B+' },  // 14
        { creditValue: 3, grade: 'B' },   // 9
        { creditValue: 2, grade: 'C+' },  // 5
        { creditValue: 2, grade: 'C' },   // 4
        { creditValue: 2, grade: 'D+' },  // 3
        { creditValue: 2, grade: 'D' },   // 2
        { creditValue: 2, grade: 'F' },   // 0
      ],
      UB_4_POINTS,
    );
    // Total QP = 49, Credits = 20, GPA = 2.45
    assert.equal(calc.creditsUsed, 20);
    assert.equal(calc.qualityPoints, 49);
    assert.equal(calc.gpa, 2.45);
    assert.deepEqual(calc.unrecognizedGrades, []);
  });

  it('flags missing fields, exam mark 0, CA+exam mismatch, and GPA mismatch', () => {
    const flags = computeGradeFlags(
      {
        courseCode: 'CSC101',
        courseName: '',
        creditValue: 3,
        caMark: 15,
        examMark: 0,
        finalMark: 20,
        grade: '',
      },
      { expectCaExam: true, expectMark: true },
    );

    const codes = flags.map((f) => f.code);
    assert.ok(codes.includes('MISSING_FIELDS'));
    assert.ok(codes.includes('EXAM_ZERO'));
    assert.ok(codes.includes('CA_EXAM_MISMATCH'));

    const gpaFlag = computeGpaMismatchFlag(3.4, '3.40', 3.1);
    assert.ok(gpaFlag);
    assert.equal(gpaFlag.code, 'GPA_MISMATCH');
    assert.match(gpaFlag.message, /3\.40/);
    assert.equal(computeGpaMismatchFlag(3.4, '3.40', 3.41), null);
  });

  it('keeps optional Gemini AI fallback strictly disabled unless an API key is set', () => {
    assert.equal(isAiFallbackEnabled(undefined), false);
    assert.equal(isAiFallbackEnabled(null), false);
    assert.equal(isAiFallbackEnabled(''), false);
    assert.equal(isAiFallbackEnabled('   '), false);
    assert.equal(isAiFallbackEnabled('AIza-test-key'), true);
  });
});
