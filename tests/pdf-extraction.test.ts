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

  it('extracts Layout 3 (stacked headers, titles wrapped above/below row, footer warning after totals)', async () => {
    const pdf = buildFakePdf([
      [
        { text: 'FACULTY OF SCIENCE - FAKE TRANSCRIPT', x: 140, y: 745, size: 13 },
        { text: 'Academic Year: 2025/2026', x: 50, y: 715 },
        { text: 'First Semester', x: 320, y: 715 },

        // Stacked 2-line headers ("Course" over "Code", "Course" over "Title", "Credit" over "Value")
        { text: 'Course', x: 42, y: 685 },
        { text: 'Course', x: 120, y: 685 },
        { text: 'Credit', x: 295, y: 685 },
        { text: 'CA', x: 350, y: 685 },
        { text: 'Exam', x: 405, y: 685 },
        { text: 'Final', x: 460, y: 685 },
        { text: 'Grade', x: 515, y: 685 },

        { text: 'Code', x: 46, y: 673 },
        { text: 'Title', x: 124, y: 673 },
        { text: 'Value', x: 297, y: 673 },

        // Row 1: title wrapped BOTH above and below the main course row
        { text: 'Introduction to', x: 120, y: 646 },
        { text: 'CSC211', x: 42, y: 635 },
        { text: 'Algorithms', x: 120, y: 635 },
        { text: '4', x: 305, y: 635 },
        { text: '26', x: 352, y: 635 },
        { text: '54', x: 408, y: 635 },
        { text: '80', x: 462, y: 635 },
        { text: 'A', x: 522, y: 635 },
        { text: 'and Complexity', x: 120, y: 624 },

        // Row 2: title wrapped below the main course row
        { text: 'MTH204', x: 42, y: 590 },
        { text: 'Discrete', x: 120, y: 590 },
        { text: '3', x: 305, y: 590 },
        { text: '20', x: 352, y: 590 },
        { text: '40', x: 408, y: 590 },
        { text: '60', x: 462, y: 590 },
        { text: 'B', x: 522, y: 590 },
        { text: 'Mathematics', x: 120, y: 579 },

        // Summary line ends the table
        { text: 'Attempted Credits: 7', x: 50, y: 540 },
        { text: 'Credits Earned: 7', x: 220, y: 540 },
        { text: 'GPA: 3.57', x: 410, y: 540 },

        // Footer warning after totals must NOT be parsed as a course or title continuation
        { text: 'WARNING: Any alteration invalidates this result slip.', x: 50, y: 515 },
        { text: 'Keep this unofficial copy safe for your records.', x: 50, y: 503 },
      ],
    ]);

    const result = await extractResultFromPdfBuffer(pdf, { gradePoints: UB_4_POINTS });

    assert.equal(result.status, 'extracted');
    assert.equal(result.attemptedCredits, 7);
    assert.equal(result.creditsEarned, 7);
    assert.equal(result.printedGpa, 3.57);
    assert.equal(result.rows.length, 2);

    const csc = result.rows.find((r) => r.courseCode === 'CSC211');
    assert.ok(csc, 'Expected CSC211 row');
    assert.equal(csc.courseName, 'Introduction to Algorithms and Complexity');
    assert.equal(csc.creditValue, 4);
    assert.equal(csc.caMark, 26);
    assert.equal(csc.examMark, 54);
    assert.equal(csc.finalMark, 80);
    assert.equal(csc.grade, 'A');

    const mth = result.rows.find((r) => r.courseCode === 'MTH204');
    assert.ok(mth, 'Expected MTH204 row');
    assert.equal(mth.courseName, 'Discrete Mathematics');
    assert.equal(mth.creditValue, 3);
    assert.equal(mth.finalMark, 60);
    assert.equal(mth.grade, 'B');
  });

  it('extracts Layout 4 (ignored Status and GP columns, totals printed under labels, GPA like "3.45 / 4.00")', async () => {
    const pdf = buildFakePdf([
      [
        { text: 'FAKE INSTITUTE OF TECHNOLOGY', x: 150, y: 745, size: 13 },
        { text: 'Academic Year: 2025/2026', x: 50, y: 715 },
        { text: 'Semester 2', x: 320, y: 715 },

        // Header row including S/N, Status, and GP columns that should be ignored
        { text: 'S/N', x: 30, y: 675 },
        { text: 'Code', x: 65, y: 675 },
        { text: 'Title', x: 125, y: 675 },
        { text: 'CV', x: 275, y: 675 },
        { text: 'Status', x: 315, y: 675 },
        { text: 'CA', x: 365, y: 675 },
        { text: 'Exam', x: 410, y: 675 },
        { text: 'Total', x: 455, y: 675 },
        { text: 'Grade', x: 500, y: 675 },
        { text: 'GP', x: 545, y: 675 },

        // Row 1 (serial 1, status C, GP 14 ignored)
        { text: '1', x: 33, y: 645 },
        { text: 'SEN301', x: 62, y: 645 },
        { text: 'Software Engineering', x: 125, y: 645 },
        { text: '4', x: 278, y: 645 },
        { text: 'C', x: 324, y: 645 },
        { text: '25', x: 368, y: 645 },
        { text: '50', x: 414, y: 645 },
        { text: '75', x: 459, y: 645 },
        { text: 'B+', x: 506, y: 645 },
        { text: '14', x: 546, y: 645 },

        // Row 2 (serial 2, status C, GP 6 ignored)
        { text: '2', x: 33, y: 618 },
        { text: 'NET302', x: 62, y: 618 },
        { text: 'Computer Networks', x: 125, y: 618 },
        { text: '2', x: 278, y: 618 },
        { text: 'C', x: 324, y: 618 },
        { text: '22', x: 368, y: 618 },
        { text: '48', x: 414, y: 618 },
        { text: '70', x: 459, y: 618 },
        { text: 'B', x: 506, y: 618 },
        { text: '6', x: 548, y: 618 },

        // Totals printed underneath their labels, GPA formatted as "3.45 / 4.00"
        { text: 'Credits Attempted', x: 60, y: 555 },
        { text: 'GPA', x: 255, y: 555 },
        { text: 'Credit Earn', x: 410, y: 555 },

        { text: '6', x: 96, y: 539 },
        { text: '3.45 / 4.00', x: 245, y: 539 },
        { text: '6', x: 433, y: 539 },
      ],
    ]);

    const result = await extractResultFromPdfBuffer(pdf, { gradePoints: UB_4_POINTS });

    assert.equal(result.status, 'extracted');
    assert.equal(result.attemptedCredits, 6);
    assert.equal(result.creditsEarned, 6);
    assert.equal(result.printedGpa, 3.45);
    assert.equal(result.printedGpaText, '3.45');
    assert.equal(result.rows.length, 2);

    const sen = result.rows.find((r) => r.courseCode === 'SEN301');
    assert.ok(sen, 'Expected SEN301 row');
    assert.equal(sen.courseName, 'Software Engineering');
    assert.equal(sen.creditValue, 4);
    assert.equal(sen.caMark, 25);
    assert.equal(sen.examMark, 50);
    assert.equal(sen.finalMark, 75);
    assert.equal(sen.grade, 'B+');

    const net = result.rows.find((r) => r.courseCode === 'NET302');
    assert.ok(net, 'Expected NET302 row');
    assert.equal(net.courseName, 'Computer Networks');
    assert.equal(net.creditValue, 2);
    assert.equal(net.caMark, 22);
    assert.equal(net.examMark, 48);
    assert.equal(net.finalMark, 70);
    assert.equal(net.grade, 'B');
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
