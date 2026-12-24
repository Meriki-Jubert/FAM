import crypto from 'node:crypto';
import path from 'node:path';
import zlib from 'node:zlib';

export const TOOL_MAX_UPLOAD_BYTES = 20 * 1024 * 1024; // 20 MB
export const TOOL_MAX_ZIP_ENTRIES = 250;
export const TOOL_MAX_ENTRY_BYTES = 10 * 1024 * 1024; // 10 MB per extracted file
export const TOOL_MAX_TOTAL_EXTRACTED_BYTES = 50 * 1024 * 1024; // 50 MB total uncompressed
export const TOOL_MAX_COMPRESSION_RATIO = 100;
export const TOOL_MAX_MANIFEST_BYTES = 64 * 1024;

export const TOOL_CATEGORIES = [
  'study',
  'math',
  'science',
  'language',
  'planning',
  'other',
] as const;
export type ToolCategory = (typeof TOOL_CATEGORIES)[number];

export interface ToolManifest {
  name?: string;
  description?: string;
  category?: ToolCategory;
  version?: string;
  entry?: string;
}

export interface ExtractedToolFile {
  relativePath: string;
  content: Buffer;
}

export type ArchiveValidationResult =
  | {
      ok: true;
      packageType: 'html' | 'zip';
      entryFile: string;
      files: ExtractedToolFile[];
      totalBytes: number;
      sha256: string;
      manifest: ToolManifest | null;
      sanitizedFilename: string;
    }
  | {
      ok: false;
      code:
        | 'EMPTY_FILE'
        | 'FILE_TOO_LARGE'
        | 'INVALID_TYPE'
        | 'INVALID_ZIP'
        | 'UNSAFE_PATH'
        | 'SYMLINK_FORBIDDEN'
        | 'ENCRYPTED_ZIP'
        | 'ZIP_BOMB'
        | 'MISSING_ENTRY'
        | 'INVALID_MANIFEST';
      error: string;
    };

const SAFE_EXTENSIONS = new Set([
  '.html',
  '.htm',
  '.js',
  '.mjs',
  '.cjs',
  '.css',
  '.json',
  '.svg',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.mp3',
  '.wav',
  '.ogg',
  '.txt',
  '.csv',
  '.xml',
  '.wasm',
]);

// Precomputed IEEE 802.3 CRC-32 lookup table
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

export function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function sanitizeToolFilename(rawName: string): string {
  const base = path.basename((rawName || 'tool').replace(/\\/g, '/'));
  const clean = base.replace(/[\x00-\x1f\x7f"';/\\<>|?*]/g, '_').trim();
  return (clean || 'tool').slice(0, 120);
}

/**
 * Strictly normalizes and validates a relative path inside a tool zip archive.
 * Rejects absolute paths, backslashes, drive letters, null bytes, control chars,
 * "." or ".." segments, empty segments, and overly long paths.
 */
export function validateArchiveEntryPath(rawPath: string): { ok: true; path: string } | { ok: false; error: string } {
  if (!rawPath || rawPath.length > 240) {
    return { ok: false, error: 'Archive contains an empty or overly long file path.' };
  }
  if (/[\x00-\x1f\x7f]/.test(rawPath)) {
    return { ok: false, error: 'Archive contains a path with invalid control characters.' };
  }
  if (rawPath.includes('\\')) {
    return { ok: false, error: 'Archive paths must not contain backslashes.' };
  }
  if (rawPath.startsWith('/') || /^[A-Za-z]:/.test(rawPath)) {
    return { ok: false, error: 'Archive must not contain absolute paths.' };
  }

  const trimmedTrailingSlash = rawPath.endsWith('/') ? rawPath.slice(0, -1) : rawPath;
  if (!trimmedTrailingSlash) {
    return { ok: false, error: 'Archive contains an invalid root directory entry.' };
  }

  const segments = trimmedTrailingSlash.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      return { ok: false, error: `Unsafe path segment in archive: "${rawPath}".` };
    }
    if (seg.includes(':')) {
      return { ok: false, error: `Unsafe colon in archive path: "${rawPath}".` };
    }
  }

  return { ok: true, path: segments.join('/') };
}

function parseManifestBuffer(buf: Buffer): { ok: true; manifest: ToolManifest } | { ok: false; error: string } {
  if (buf.length > TOOL_MAX_MANIFEST_BYTES) {
    return { ok: false, error: 'manifest.json exceeds the 64 KB limit.' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(buf.toString('utf8'));
  } catch {
    return { ok: false, error: 'manifest.json is not valid JSON.' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'manifest.json must be a JSON object.' };
  }

  const obj = parsed as Record<string, unknown>;
  const manifest: ToolManifest = {};
  if (typeof obj.name === 'string' && obj.name.trim()) {
    manifest.name = obj.name.trim().slice(0, 120);
  }
  if (typeof obj.description === 'string') {
    manifest.description = obj.description.trim().slice(0, 600);
  }
  if (typeof obj.category === 'string') {
    const cat = obj.category.trim().toLowerCase() as ToolCategory;
    if ((TOOL_CATEGORIES as readonly string[]).includes(cat)) {
      manifest.category = cat;
    }
  }
  if (typeof obj.version === 'string' && obj.version.trim()) {
    manifest.version = obj.version.trim().slice(0, 40);
  }
  if (typeof obj.entry === 'string' && obj.entry.trim()) {
    const check = validateArchiveEntryPath(obj.entry.trim());
    if (!check.ok) {
      return { ok: false, error: `Invalid manifest entry path: ${check.error}` };
    }
    if (!check.path.toLowerCase().endsWith('.html') && !check.path.toLowerCase().endsWith('.htm')) {
      return { ok: false, error: 'manifest.json entry file must be an .html file.' };
    }
    manifest.entry = check.path;
  }

  return { ok: true, manifest };
}

function findEocdOffset(buf: Buffer): number {
  const minOffset = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOffset; i -= 1) {
    if (
      buf[i] === 0x50 &&
      buf[i + 1] === 0x4b &&
      buf[i + 2] === 0x05 &&
      buf[i + 3] === 0x06
    ) {
      return i;
    }
  }
  return -1;
}

export interface UnzipLimits {
  maxEntries?: number;
  maxEntryBytes?: number;
  maxTotalBytes?: number;
  maxCompressionRatio?: number;
}

/**
 * Safe zero-dependency ZIP extractor built on node:zlib.
 * Defends against path traversal, symlinks, encrypted archives, duplicate entries,
 * invalid compression methods, CRC mismatches, and zip bombs (via inflateRawSync maxOutputLength).
 */
export function extractZipSafely(
  zipBuffer: Buffer,
  limits: UnzipLimits = {},
): ArchiveValidationResult {
  const maxEntries = limits.maxEntries ?? TOOL_MAX_ZIP_ENTRIES;
  const maxEntryBytes = limits.maxEntryBytes ?? TOOL_MAX_ENTRY_BYTES;
  const maxTotalBytes = limits.maxTotalBytes ?? TOOL_MAX_TOTAL_EXTRACTED_BYTES;
  const maxRatio = limits.maxCompressionRatio ?? TOOL_MAX_COMPRESSION_RATIO;

  if (zipBuffer.length < 22) {
    return { ok: false, code: 'INVALID_ZIP', error: 'File is too small to be a valid ZIP archive.' };
  }

  const eocdOffset = findEocdOffset(zipBuffer);
  if (eocdOffset < 0) {
    return { ok: false, code: 'INVALID_ZIP', error: 'Invalid ZIP archive (missing end-of-central-directory record).' };
  }

  const diskNumber = zipBuffer.readUInt16LE(eocdOffset + 4);
  const cdDisk = zipBuffer.readUInt16LE(eocdOffset + 6);
  const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
  const cdSize = zipBuffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16);
  const commentLen = zipBuffer.readUInt16LE(eocdOffset + 20);

  if (diskNumber !== 0 || cdDisk !== 0) {
    return { ok: false, code: 'INVALID_ZIP', error: 'Multi-disk ZIP archives are not supported.' };
  }
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    return { ok: false, code: 'ZIP_BOMB', error: 'Zip64 archives are not allowed.' };
  }
  if (eocdOffset + 22 + commentLen > zipBuffer.length) {
    return { ok: false, code: 'INVALID_ZIP', error: 'Corrupted ZIP archive header.' };
  }
  if (cdOffset + cdSize > eocdOffset) {
    return { ok: false, code: 'INVALID_ZIP', error: 'Corrupted ZIP central directory bounds.' };
  }
  if (totalEntries > maxEntries) {
    return {
      ok: false,
      code: 'ZIP_BOMB',
      error: `Archive has ${totalEntries} entries (max allowed is ${maxEntries}).`,
    };
  }

  interface ParsedEntryMeta {
    rawName: string;
    safePath: string;
    isDir: boolean;
    method: number;
    crc: number;
    compressedSize: number;
    uncompressedSize: number;
    localHeaderOffset: number;
  }

  const entries: ParsedEntryMeta[] = [];
  let cursor = cdOffset;
  let totalDeclaredBytes = 0;

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > eocdOffset) {
      return { ok: false, code: 'INVALID_ZIP', error: 'Truncated ZIP central directory entry.' };
    }
    const sig = zipBuffer.readUInt32LE(cursor);
    if (sig !== 0x02014b50) {
      return { ok: false, code: 'INVALID_ZIP', error: 'Invalid ZIP central directory signature.' };
    }

    const versionMadeBy = zipBuffer.readUInt16LE(cursor + 4);
    const flags = zipBuffer.readUInt16LE(cursor + 8);
    const method = zipBuffer.readUInt16LE(cursor + 10);
    const expectedCrc = zipBuffer.readUInt32LE(cursor + 16);
    const compressedSize = zipBuffer.readUInt32LE(cursor + 20);
    const uncompressedSize = zipBuffer.readUInt32LE(cursor + 24);
    const nameLen = zipBuffer.readUInt16LE(cursor + 28);
    const extraLen = zipBuffer.readUInt16LE(cursor + 30);
    const fileCommentLen = zipBuffer.readUInt16LE(cursor + 32);
    const externalAttrs = zipBuffer.readUInt32LE(cursor + 38);
    const localHeaderOffset = zipBuffer.readUInt32LE(cursor + 42);

    const nextCursor = cursor + 46 + nameLen + extraLen + fileCommentLen;
    if (nextCursor > eocdOffset) {
      return { ok: false, code: 'INVALID_ZIP', error: 'Truncated ZIP entry metadata.' };
    }

    if ((flags & 0x1) !== 0) {
      return { ok: false, code: 'ENCRYPTED_ZIP', error: 'Password-protected ZIP archives are not allowed.' };
    }

    // Check Unix symlink/special-file mode bits (high 16 bits of external attributes)
    const unixType = (externalAttrs >>> 16) & 0o170000;
    const madeByUnix = (versionMadeBy >>> 8) === 3 || (versionMadeBy >>> 8) === 19;
    if (unixType === 0o120000) {
      return { ok: false, code: 'SYMLINK_FORBIDDEN', error: 'ZIP archive contains a forbidden symbolic link.' };
    }
    if (
      madeByUnix &&
      unixType !== 0 &&
      unixType !== 0o100000 && // regular file
      unixType !== 0o040000 // directory
    ) {
      return { ok: false, code: 'SYMLINK_FORBIDDEN', error: 'ZIP archive contains a forbidden special file type.' };
    }

    const rawName = zipBuffer.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    cursor = nextCursor;

    const isDir = rawName.endsWith('/') || unixType === 0o040000;
    const pathCheck = validateArchiveEntryPath(rawName);
    if (!pathCheck.ok) {
      return { ok: false, code: 'UNSAFE_PATH', error: pathCheck.error };
    }

    if (!isDir) {
      if (method !== 0 && method !== 8) {
        return { ok: false, code: 'INVALID_ZIP', error: `Unsupported ZIP compression method (${method}) for "${pathCheck.path}".` };
      }
      if (uncompressedSize > maxEntryBytes) {
        return {
          ok: false,
          code: 'ZIP_BOMB',
          error: `File "${pathCheck.path}" exceeds the maximum uncompressed size limit.`,
        };
      }
      totalDeclaredBytes += uncompressedSize;
      if (totalDeclaredBytes > maxTotalBytes) {
        return {
          ok: false,
          code: 'ZIP_BOMB',
          error: 'Archive total uncompressed size exceeds the safety limit.',
        };
      }
      if (uncompressedSize > 64 * 1024 && compressedSize > 0 && uncompressedSize / compressedSize > maxRatio) {
        return {
          ok: false,
          code: 'ZIP_BOMB',
          error: `Suspicious compression ratio detected in "${pathCheck.path}".`,
        };
      }
    }

    entries.push({
      rawName,
      safePath: pathCheck.path,
      isDir,
      method,
      crc: expectedCrc,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
  }

  const fileEntries = entries.filter((e) => !e.isDir && !e.safePath.startsWith('__MACOSX/'));
  if (fileEntries.length === 0) {
    return { ok: false, code: 'INVALID_ZIP', error: 'ZIP archive contains no usable files.' };
  }

  // Strip a single common top-level wrapper folder if manifest.json/index.html are inside it
  const hasRootManifest = fileEntries.some((e) => e.safePath.toLowerCase() === 'manifest.json');
  const firstSegments = new Set(fileEntries.map((e) => e.safePath.split('/')[0]));
  const hasWrapperFolder =
    !hasRootManifest &&
    firstSegments.size === 1 &&
    fileEntries.every((e) => e.safePath.includes('/'));
  const stripPrefix = hasWrapperFolder ? `${Array.from(firstSegments)[0]}/` : '';

  const seenPaths = new Set<string>();
  const extractedFiles: ExtractedToolFile[] = [];
  let totalActualBytes = 0;

  for (const entry of fileEntries) {
    const normalizedRel = stripPrefix ? entry.safePath.slice(stripPrefix.length) : entry.safePath;
    const relCheck = validateArchiveEntryPath(normalizedRel);
    if (!relCheck.ok) {
      return { ok: false, code: 'UNSAFE_PATH', error: relCheck.error };
    }
    const lowerKey = relCheck.path.toLowerCase();
    if (seenPaths.has(lowerKey)) {
      return { ok: false, code: 'UNSAFE_PATH', error: `Duplicate file path in archive: "${relCheck.path}".` };
    }
    seenPaths.add(lowerKey);

    // Filter macOS junk files quietly
    const baseName = path.posix.basename(relCheck.path);
    if (baseName === '.DS_Store') continue;

    // Validate extension against safe web asset allowlist
    const ext = path.posix.extname(relCheck.path).toLowerCase();
    if (ext && !SAFE_EXTENSIONS.has(ext)) {
      return {
        ok: false,
        code: 'INVALID_TYPE',
        error: `Disallowed file type "${ext}" in archive (${relCheck.path}).`,
      };
    }

    // Read local file header and extract safely
    const lh = entry.localHeaderOffset;
    if (lh + 30 > cdOffset) {
      return { ok: false, code: 'INVALID_ZIP', error: 'Invalid local file header offset.' };
    }
    if (zipBuffer.readUInt32LE(lh) !== 0x04034b50) {
      return { ok: false, code: 'INVALID_ZIP', error: 'Invalid ZIP local file header signature.' };
    }
    const localNameLen = zipBuffer.readUInt16LE(lh + 26);
    const localExtraLen = zipBuffer.readUInt16LE(lh + 28);
    const dataStart = lh + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + entry.compressedSize;
    if (dataEnd > cdOffset || dataEnd > zipBuffer.length) {
      return { ok: false, code: 'INVALID_ZIP', error: 'Truncated ZIP file payload.' };
    }

    const compressedSlice = zipBuffer.subarray(dataStart, dataEnd);
    let content: Buffer;
    const remainingBudget = maxTotalBytes - totalActualBytes;
    const entryBudget = Math.min(maxEntryBytes, remainingBudget);

    if (entry.method === 0) {
      if (compressedSlice.length > entryBudget) {
        return {
          ok: false,
          code: 'ZIP_BOMB',
          error: `Extracted file "${relCheck.path}" exceeds safety budget.`,
        };
      }
      content = Buffer.from(compressedSlice);
    } else {
      try {
        content = zlib.inflateRawSync(compressedSlice, { maxOutputLength: entryBudget });
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg.includes('maxOutputLength') || (err as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') {
          return {
            ok: false,
            code: 'ZIP_BOMB',
            error: `ZIP bomb protection triggered while decompressing "${relCheck.path}".`,
          };
        }
        return {
          ok: false,
          code: 'INVALID_ZIP',
          error: `Failed to decompress "${relCheck.path}".`,
        };
      }
    }

    // Double-check actual compression ratio after decompression
    if (
      entry.method === 8 &&
      content.length > 64 * 1024 &&
      compressedSlice.length > 0 &&
      content.length / compressedSlice.length > maxRatio
    ) {
      return {
        ok: false,
        code: 'ZIP_BOMB',
        error: `Decompressed ratio exceeded safety limit in "${relCheck.path}".`,
      };
    }

    if (crc32(content) !== entry.crc) {
      return {
        ok: false,
        code: 'INVALID_ZIP',
        error: `CRC checksum mismatch for "${relCheck.path}".`,
      };
    }

    totalActualBytes += content.length;
    if (totalActualBytes > maxTotalBytes) {
      return {
        ok: false,
        code: 'ZIP_BOMB',
        error: 'Total extracted size exceeds the safety limit.',
      };
    }

    extractedFiles.push({ relativePath: relCheck.path, content });
  }

  // Require manifest.json and entry HTML file (default index.html)
  const manifestFile = extractedFiles.find((f) => f.relativePath.toLowerCase() === 'manifest.json');
  if (!manifestFile) {
    return {
      ok: false,
      code: 'INVALID_MANIFEST',
      error: 'ZIP tool packages must include a manifest.json file at the root.',
    };
  }
  const manifestCheck = parseManifestBuffer(manifestFile.content);
  if (!manifestCheck.ok) {
    return { ok: false, code: 'INVALID_MANIFEST', error: manifestCheck.error };
  }

  const targetEntry = manifestCheck.manifest.entry ?? 'index.html';
  const entryFileObj = extractedFiles.find(
    (f) => f.relativePath.toLowerCase() === targetEntry.toLowerCase(),
  );
  if (!entryFileObj) {
    return {
      ok: false,
      code: 'MISSING_ENTRY',
      error: `ZIP tool package must include "${targetEntry}".`,
    };
  }

  const sha256 = crypto.createHash('sha256').update(zipBuffer).digest('hex');

  return {
    ok: true,
    packageType: 'zip',
    entryFile: entryFileObj.relativePath,
    files: extractedFiles,
    totalBytes: totalActualBytes,
    sha256,
    manifest: manifestCheck.manifest,
    sanitizedFilename: 'tool.zip',
  };
}

export function validateToolUpload(
  buffer: Buffer,
  originalFilename: string,
  limits: UnzipLimits = {},
): ArchiveValidationResult {
  if (!buffer || buffer.length === 0) {
    return { ok: false, code: 'EMPTY_FILE', error: 'Uploaded file is empty.' };
  }
  if (buffer.length > TOOL_MAX_UPLOAD_BYTES) {
    return {
      ok: false,
      code: 'FILE_TOO_LARGE',
      error: 'Tool package exceeds the 20 MB maximum upload size.',
    };
  }

  const sanitizedFilename = sanitizeToolFilename(originalFilename);
  const ext = path.extname(sanitizedFilename).toLowerCase();

  if (ext === '.html' || ext === '.htm') {
    if (buffer.includes(0x00)) {
      return { ok: false, code: 'INVALID_TYPE', error: 'HTML tool file contains invalid binary data.' };
    }
    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    return {
      ok: true,
      packageType: 'html',
      entryFile: 'index.html',
      files: [{ relativePath: 'index.html', content: buffer }],
      totalBytes: buffer.length,
      sha256,
      manifest: null,
      sanitizedFilename,
    };
  }

  if (ext === '.zip') {
    const result = extractZipSafely(buffer, limits);
    if (result.ok) {
      return { ...result, sanitizedFilename };
    }
    return result;
  }

  return {
    ok: false,
    code: 'INVALID_TYPE',
    error: 'Upload a single .html file or a .zip package containing manifest.json and index.html.',
  };
}
