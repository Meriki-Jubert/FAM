import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  type GradingScaleRecord,
  validateGradeAgainstScale,
} from '../server/modules/results/gradingScales.service.js';
import {
  MAX_PDF_BYTES,
  sanitizeOriginalFilename,
  validatePdfBuffer,
} from '../server/modules/results/pdfValidation.js';
import {
  createStorageHandle,
  ensureStorageWritable,
  fileExistsInStorage,
  resolveSafeResultPath,
  savePdfToStorage,
} from '../server/modules/results/storage.js';

function makeMinimalValidPdf(tag = 'FAMS Test'): Buffer {
  return Buffer.from(
    [
      '%PDF-1.4',
      '1 0 obj',
      '<< /Type /Catalog /Pages 2 0 R >>',
      'endobj',
      '2 0 obj',
      `<< /Type /Pages /Count 0 /Kids [] /Comment (${tag}) >>`,
      'endobj',
      'trailer',
      '<< /Root 1 0 R >>',
      '%%EOF',
      '',
    ].join('\n'),
    'latin1',
  );
}

describe('PDF content validation and sanitization', () => {
  it('accepts a valid PDF buffer and returns deterministic SHA-256 hash', () => {
    const pdf = makeMinimalValidPdf('Semester 1');
    const res1 = validatePdfBuffer(pdf, 'transcript.pdf');
    const res2 = validatePdfBuffer(pdf, 'transcript.pdf');

    assert.equal(res1.ok, true);
    assert.equal(res2.ok, true);
    if (res1.ok && res2.ok) {
      const expected = crypto.createHash('sha256').update(pdf).digest('hex');
      assert.equal(res1.sha256, expected);
      assert.equal(res1.sha256, res2.sha256);
      assert.equal(res1.sizeBytes, pdf.length);
      assert.equal(res1.sanitizedOriginalName, 'transcript.pdf');
    }
  });

  it('rejects empty buffers', () => {
    const res = validatePdfBuffer(Buffer.alloc(0), 'empty.pdf');
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.code, 'EMPTY_FILE');
  });

  it('rejects files larger than 10 MB', () => {
    const oversized = Buffer.alloc(MAX_PDF_BYTES + 1, 0x20);
    const res = validatePdfBuffer(oversized, 'huge.pdf');
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.code, 'FILE_TOO_LARGE');
  });

  it('rejects HTML, PNG, and plain text disguised with a .pdf extension', () => {
    const html = Buffer.from('<html><body><script>alert(1)</script></body></html>');
    const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
    const text = Buffer.from('Just some notes pretending to be a PDF');

    for (const buf of [html, pngHeader, text]) {
      const res = validatePdfBuffer(buf, 'fake.pdf');
      assert.equal(res.ok, false);
      if (!res.ok) assert.equal(res.code, 'INVALID_PDF_CONTENT');
    }
  });

  it('rejects spoofed PDF header missing %%EOF trailer', () => {
    const truncated = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n', 'latin1');
    const res = validatePdfBuffer(truncated, 'truncated.pdf');
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.code, 'INVALID_PDF_CONTENT');
  });

  it('rejects spoofed header + EOF missing PDF object structure', () => {
    const spoofed = Buffer.from('%PDF-1.4\n<html>not a pdf</html>\n%%EOF\n', 'latin1');
    const res = validatePdfBuffer(spoofed, 'spoofed.pdf');
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.code, 'INVALID_PDF_CONTENT');
  });

  it('sanitizes filenames with path traversal, quotes, and newlines', () => {
    assert.equal(sanitizeOriginalFilename('../../etc/passwd'), 'passwd.pdf');
    assert.equal(sanitizeOriginalFilename('..\\evil\r\n"name".PDF'), 'evilname.PDF');
    assert.equal(sanitizeOriginalFilename('   '), 'result.pdf');
  });
});

describe('PDF storage confinement and atomic writes', () => {
  it('checks writeability, saves with random UUID filename, and blocks traversal', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fams-storage-test-'));
    try {
      const handle = createStorageHandle(tmpDir);
      ensureStorageWritable(handle);

      const pdf = makeMinimalValidPdf('Storage test');
      const saved = await savePdfToStorage(handle, pdf);

      assert.match(
        saved.storedFilename,
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.pdf$/i,
      );
      assert.equal(fileExistsInStorage(handle, saved.storedFilename), true);
      assert.deepEqual(fs.readFileSync(saved.absolutePath), pdf);

      // Traversal and non-UUID names are rejected
      assert.throws(() => resolveSafeResultPath(handle, '../secret.pdf'));
      assert.throws(() => resolveSafeResultPath(handle, 'report.pdf'));
      assert.throws(() => resolveSafeResultPath(handle, '../../etc/passwd'));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Grading scale validation', () => {
  const now = new Date().toISOString();
  const scale20: GradingScaleRecord = {
    id: 'scale-20',
    name: 'Scale /20',
    scaleType: 'numeric',
    maxScore: 20,
    letterGrades: [],
    description: null,
    createdAt: now,
    updatedAt: now,
  };
  const scale100: GradingScaleRecord = {
    id: 'scale-100',
    name: 'Scale /100',
    scaleType: 'numeric',
    maxScore: 100,
    letterGrades: [],
    description: null,
    createdAt: now,
    updatedAt: now,
  };
  const letterScale: GradingScaleRecord = {
    id: 'scale-letter',
    name: 'Letter Grades (A-F)',
    scaleType: 'letter',
    maxScore: null,
    letterGrades: ['A+', 'A', 'A-', 'B+', 'B', 'C', 'D', 'F'],
    description: null,
    createdAt: now,
    updatedAt: now,
  };

  it('enforces numeric /20 range', () => {
    assert.deepEqual(validateGradeAgainstScale(scale20, { mark: 16.5, grade: '16.5/20' }), {
      ok: true,
      mark: 16.5,
      grade: '16.5/20',
    });
    assert.equal(validateGradeAgainstScale(scale20, { mark: 21, grade: '21/20' }).ok, false);
    assert.equal(validateGradeAgainstScale(scale20, { mark: -1, grade: '-1' }).ok, false);
    assert.equal(validateGradeAgainstScale(scale20, { mark: null, grade: 'Pass' }).ok, false);
  });

  it('enforces numeric /100 range', () => {
    assert.equal(validateGradeAgainstScale(scale100, { mark: 92, grade: '92%' }).ok, true);
    assert.equal(validateGradeAgainstScale(scale100, { mark: 101, grade: '101%' }).ok, false);
  });

  it('enforces allowed letter grades and normalizes casing', () => {
    assert.deepEqual(validateGradeAgainstScale(letterScale, { mark: null, grade: 'a-' }), {
      ok: true,
      mark: null,
      grade: 'A-',
    });
    assert.equal(validateGradeAgainstScale(letterScale, { mark: null, grade: 'Z+' }).ok, false);
    assert.equal(validateGradeAgainstScale(letterScale, { mark: -2, grade: 'B' }).ok, false);
  });
});
