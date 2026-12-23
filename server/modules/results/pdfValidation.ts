import crypto from 'node:crypto';

export const MAX_PDF_BYTES = 10 * 1024 * 1024; // 10 MB

export interface PdfValidationSuccess {
  ok: true;
  sha256: string;
  sizeBytes: number;
  sanitizedOriginalName: string;
}

export interface PdfValidationFailure {
  ok: false;
  code: 'EMPTY_FILE' | 'FILE_TOO_LARGE' | 'INVALID_PDF_CONTENT';
  error: string;
}

export type PdfValidationResult = PdfValidationSuccess | PdfValidationFailure;

export function sanitizeOriginalFilename(rawName: string): string {
  const base = rawName.split(/[/\\]/).pop() ?? 'result.pdf';
  const cleaned = base
    .replace(/[\r\n\t\0"]/g, '')
    .replace(/[^a-zA-Z0-9._ -]/g, '_')
    .trim();
  if (!cleaned) return 'result.pdf';
  const truncated = cleaned.length > 180 ? cleaned.slice(0, 180) : cleaned;
  return truncated.toLowerCase().endsWith('.pdf') ? truncated : `${truncated}.pdf`;
}

export function validatePdfBuffer(buffer: Buffer, originalFilename: string): PdfValidationResult {
  if (!buffer || buffer.length === 0) {
    return {
      ok: false,
      code: 'EMPTY_FILE',
      error: 'The uploaded file is empty.',
    };
  }

  if (buffer.length > MAX_PDF_BYTES) {
    return {
      ok: false,
      code: 'FILE_TOO_LARGE',
      error: 'PDF exceeds the maximum allowed size of 10 MB.',
    };
  }

  // Verify PDF magic header (%PDF-1.x or %PDF-2.x) within the first 8 bytes.
  const headerSlice = buffer.subarray(0, Math.min(buffer.length, 16)).toString('ascii');
  if (!/^%PDF-[12]\.\d/.test(headerSlice)) {
    return {
      ok: false,
      code: 'INVALID_PDF_CONTENT',
      error: 'Only valid PDF files are accepted. The file content does not match a PDF header.',
    };
  }

  // Verify PDF trailer marker (%%EOF) near the end of the file.
  const tailStart = Math.max(0, buffer.length - 2048);
  const tailSlice = buffer.subarray(tailStart).toString('latin1');
  if (!tailSlice.includes('%%EOF')) {
    return {
      ok: false,
      code: 'INVALID_PDF_CONTENT',
      error: 'The uploaded file appears truncated or is not a valid PDF document.',
    };
  }

  // Guard against disguised text/HTML files with spoofed header & EOF.
  const contentSample = buffer.subarray(0, Math.min(buffer.length, 65536)).toString('latin1');
  if (!/\bobj\b/.test(contentSample) || !/\bendobj\b/.test(contentSample)) {
    return {
      ok: false,
      code: 'INVALID_PDF_CONTENT',
      error: 'The uploaded file does not contain valid PDF object structure.',
    };
  }

  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');

  return {
    ok: true,
    sha256,
    sizeBytes: buffer.length,
    sanitizedOriginalName: sanitizeOriginalFilename(originalFilename),
  };
}
