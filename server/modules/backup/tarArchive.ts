import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

export interface TarEntryInput {
  /** Normalized POSIX path inside archive (no leading slash, no '..'). */
  name: string;
  data: Buffer;
  mode?: number;
  mtimeSeconds?: number;
}

export interface TarEntryOutput {
  name: string;
  data: Buffer;
  size: number;
  typeFlag: string;
}

export interface SafeTarLimits {
  maxEntries: number;
  maxFileBytes: number;
  maxTotalBytes: number;
}

export const DEFAULT_TAR_LIMITS: SafeTarLimits = {
  maxEntries: 5000,
  maxFileBytes: 120 * 1024 * 1024, // 120 MB single file
  maxTotalBytes: 250 * 1024 * 1024, // 250 MB total uncompressed
};

const BLOCK_SIZE = 512;

export function sanitizeArchiveEntryPath(rawName: string): string | null {
  if (!rawName || typeof rawName !== 'string') return null;
  if (rawName.includes('\0') || rawName.includes('\\')) return null;
  if (/[\x00-\x1f\x7f]/.test(rawName)) return null;

  let normalized = rawName.trim();
  // Strip repeated leading "./" produced by `tar -C /storage .`
  while (normalized.startsWith('./')) {
    normalized = normalized.slice(2);
  }
  if (normalized === '' || normalized === '.') return null;
  if (normalized.startsWith('/')) return null;
  // Ignore trailing slash directory entries separately
  if (normalized.endsWith('/')) return null;

  const parts = normalized.split('/');
  const cleanParts: string[] = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') return null;
    cleanParts.push(part);
  }
  if (cleanParts.length === 0) return null;
  const joined = cleanParts.join('/');
  if (joined.length > 512) return null;
  return joined;
}

function writeOctal(buf: Buffer, offset: number, length: number, value: number): void {
  const safe = Math.max(0, Math.floor(value));
  const octal = safe.toString(8);
  const padded = octal.padStart(length - 1, '0');
  if (padded.length > length - 1) {
    throw new Error(`Tar numeric header overflow at offset ${offset}`);
  }
  buf.write(padded, offset, length - 1, 'ascii');
  buf[offset + length - 1] = 0;
}

function computeChecksum(header: Buffer): number {
  let sum = 0;
  for (let i = 0; i < BLOCK_SIZE; i += 1) {
    // Checksum field (bytes 148..155) is treated as ASCII spaces during calculation
    sum += i >= 148 && i < 156 ? 0x20 : header[i];
  }
  return sum;
}

function splitUstarPath(posixPath: string): { name: string; prefix: string } | null {
  const buf = Buffer.from(posixPath, 'utf8');
  if (buf.length <= 100) {
    return { name: posixPath, prefix: '' };
  }
  // Find slash boundary where prefix <= 155 bytes and name <= 100 bytes
  for (let i = posixPath.length - 1; i > 0; i -= 1) {
    if (posixPath[i] !== '/') continue;
    const prefix = posixPath.slice(0, i);
    const name = posixPath.slice(i + 1);
    if (Buffer.byteLength(prefix, 'utf8') <= 155 && Buffer.byteLength(name, 'utf8') <= 100) {
      return { name, prefix };
    }
  }
  return null;
}

function buildHeaderBlock(params: {
  name: string;
  prefix: string;
  size: number;
  typeFlag: string;
  mode: number;
  mtimeSeconds: number;
}): Buffer {
  const header = Buffer.alloc(BLOCK_SIZE, 0);
  header.write(params.name, 0, Math.min(100, Buffer.byteLength(params.name, 'utf8')), 'utf8');
  writeOctal(header, 100, 8, params.mode);
  writeOctal(header, 108, 8, 1000); // uid
  writeOctal(header, 116, 8, 1000); // gid
  writeOctal(header, 124, 12, params.size);
  writeOctal(header, 136, 12, params.mtimeSeconds);
  header.fill(0x20, 148, 156); // checksum placeholder
  header.write(params.typeFlag, 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  header.write('node', 265, 4, 'ascii');
  header.write('node', 297, 4, 'ascii');
  if (params.prefix) {
    header.write(params.prefix, 345, Math.min(155, Buffer.byteLength(params.prefix, 'utf8')), 'utf8');
  }

  const checksum = computeChecksum(header);
  const checksumStr = checksum.toString(8).padStart(6, '0');
  header.write(checksumStr, 148, 6, 'ascii');
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

function appendFileBlocks(chunks: Buffer[], entry: TarEntryInput): void {
  const cleanName = sanitizeArchiveEntryPath(entry.name);
  if (!cleanName) {
    throw new Error(`Invalid archive entry path: ${entry.name}`);
  }
  const mtimeSeconds = entry.mtimeSeconds ?? Math.floor(Date.now() / 1000);
  const mode = entry.mode ?? 0o600;
  const split = splitUstarPath(cleanName);

  if (split) {
    chunks.push(
      buildHeaderBlock({
        name: split.name,
        prefix: split.prefix,
        size: entry.data.length,
        typeFlag: '0',
        mode,
        mtimeSeconds,
      }),
    );
  } else {
    // Emit GNU LongLink ('L') header for paths longer than ustar's 100/155 limit
    const nameBytes = Buffer.from(`${cleanName}\0`, 'utf8');
    chunks.push(
      buildHeaderBlock({
        name: '././@LongLink',
        prefix: '',
        size: nameBytes.length,
        typeFlag: 'L',
        mode: 0o644,
        mtimeSeconds,
      }),
    );
    chunks.push(nameBytes);
    const namePad = (BLOCK_SIZE - (nameBytes.length % BLOCK_SIZE)) % BLOCK_SIZE;
    if (namePad > 0) chunks.push(Buffer.alloc(namePad, 0));

    chunks.push(
      buildHeaderBlock({
        name: cleanName.slice(0, 100),
        prefix: '',
        size: entry.data.length,
        typeFlag: '0',
        mode,
        mtimeSeconds,
      }),
    );
  }

  if (entry.data.length > 0) {
    chunks.push(entry.data);
    const dataPad = (BLOCK_SIZE - (entry.data.length % BLOCK_SIZE)) % BLOCK_SIZE;
    if (dataPad > 0) chunks.push(Buffer.alloc(dataPad, 0));
  }
}

export function createTarGzBuffer(entries: TarEntryInput[]): Buffer {
  const chunks: Buffer[] = [];
  for (const entry of entries) {
    appendFileBlocks(chunks, entry);
  }
  // Standard end-of-archive marker: two 512-byte zero blocks
  chunks.push(Buffer.alloc(BLOCK_SIZE * 2, 0));
  const tarBuffer = Buffer.concat(chunks);
  return zlib.gzipSync(tarBuffer, { level: 6 });
}

function parseOctal(buf: Buffer, offset: number, length: number): number {
  const slice = buf.subarray(offset, offset + length);
  // Handle GNU base-256 size encoding (unlikely for our backups, reject negative/huge)
  if (slice.length > 0 && (slice[0] & 0x80) !== 0) {
    let val = 0;
    for (let i = 1; i < slice.length; i += 1) {
      val = val * 256 + slice[i];
      if (!Number.isSafeInteger(val)) {
        throw new Error('Archive entry size exceeds safe integer bounds.');
      }
    }
    return val;
  }
  const str = slice.toString('ascii').replace(/\0.*$/, '').trim();
  if (!str) return 0;
  if (!/^[0-7]+$/.test(str)) {
    throw new Error(`Invalid tar header octal value: "${str}"`);
  }
  return Number.parseInt(str, 8);
}

function readNullTerminatedUtf8(buf: Buffer, offset: number, length: number): string {
  const end = Math.min(buf.length, offset + length);
  let zeroIdx = buf.indexOf(0, offset);
  if (zeroIdx === -1 || zeroIdx > end) zeroIdx = end;
  return buf.subarray(offset, zeroIdx).toString('utf8');
}

function parsePaxPath(data: Buffer): string | null {
  const text = data.toString('utf8');
  let pos = 0;
  while (pos < text.length) {
    const spaceIdx = text.indexOf(' ', pos);
    if (spaceIdx === -1) break;
    const lenStr = text.slice(pos, spaceIdx);
    const len = Number.parseInt(lenStr, 10);
    if (!Number.isFinite(len) || len <= 0) break;
    const record = text.slice(spaceIdx + 1, pos + len);
    const eqIdx = record.indexOf('=');
    if (eqIdx !== -1) {
      const key = record.slice(0, eqIdx);
      const value = record.slice(eqIdx + 1).replace(/\n$/, '');
      if (key === 'path') {
        return value;
      }
    }
    pos += len;
  }
  return null;
}

export function extractTarGzEntries(
  gzipBuffer: Buffer,
  limits: SafeTarLimits = DEFAULT_TAR_LIMITS,
): TarEntryOutput[] {
  let tarBuffer: Buffer;
  try {
    tarBuffer = zlib.gunzipSync(gzipBuffer, {
      maxOutputLength: limits.maxTotalBytes + BLOCK_SIZE * 4096,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.toLowerCase().includes('buffer') && msg.toLowerCase().includes('length')) {
      throw new Error('Backup archive exceeds the maximum allowed uncompressed size.');
    }
    throw new Error('Backup file is not a valid .tar.gz archive.');
  }

  const entries: TarEntryOutput[] = [];
  let offset = 0;
  let totalBytes = 0;
  let pendingLongName: string | null = null;
  let pendingPaxPath: string | null = null;

  while (offset + BLOCK_SIZE <= tarBuffer.length) {
    const header = tarBuffer.subarray(offset, offset + BLOCK_SIZE);
    offset += BLOCK_SIZE;

    // Zero block indicates end of archive
    let allZero = true;
    for (let i = 0; i < BLOCK_SIZE; i += 1) {
      if (header[i] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) break;

    const storedChecksum = parseOctal(header, 148, 8);
    const expectedChecksum = computeChecksum(header);
    if (storedChecksum !== expectedChecksum) {
      throw new Error('Backup archive header checksum verification failed.');
    }

    const rawName = readNullTerminatedUtf8(header, 0, 100);
    const rawPrefix = readNullTerminatedUtf8(header, 345, 155);
    const size = parseOctal(header, 124, 12);
    const typeFlag = header[156] === 0 ? '0' : String.fromCharCode(header[156]);

    if (size < 0 || size > limits.maxFileBytes) {
      throw new Error(`Archive entry exceeds the maximum single-file size (${limits.maxFileBytes} bytes).`);
    }
    if (offset + size > tarBuffer.length) {
      throw new Error('Backup archive is truncated or corrupted.');
    }

    const data = Buffer.from(tarBuffer.subarray(offset, offset + size));
    const paddedSize = Math.ceil(size / BLOCK_SIZE) * BLOCK_SIZE;
    offset += paddedSize;

    // GNU LongLink filename metadata
    if (typeFlag === 'L') {
      pendingLongName = data.toString('utf8').replace(/\0.*$/, '');
      continue;
    }
    // PAX extended header for this entry
    if (typeFlag === 'x') {
      pendingPaxPath = parsePaxPath(data);
      continue;
    }
    // PAX global header — skip safely
    if (typeFlag === 'g') {
      continue;
    }

    const combinedName =
      pendingPaxPath ??
      pendingLongName ??
      (rawPrefix ? `${rawPrefix}/${rawName}` : rawName);
    pendingLongName = null;
    pendingPaxPath = null;

    // Block symlinks, hardlinks, FIFOs, char/block devices
    if (typeFlag === '1' || typeFlag === '2' || typeFlag === '3' || typeFlag === '4' || typeFlag === '6') {
      throw new Error(`Backup archive contains an unsafe entry type ("${typeFlag}"): ${combinedName}`);
    }

    // Directories are allowed if their path doesn't escape, then skipped (files recreate dirs)
    if (typeFlag === '5') {
      const trimmedDir = combinedName.replace(/\/+$/, '');
      if (trimmedDir && trimmedDir !== '.' && trimmedDir !== './') {
        const check = sanitizeArchiveEntryPath(trimmedDir);
        if (!check) {
          throw new Error(`Backup archive contains an unsafe directory path: ${combinedName}`);
        }
      }
      continue;
    }

    // Only regular files ('0' or '\0')
    if (typeFlag !== '0') {
      continue;
    }

    const cleanName = sanitizeArchiveEntryPath(combinedName);
    if (!cleanName) {
      throw new Error(`Backup archive contains an unsafe file path: ${combinedName}`);
    }

    if (entries.length >= limits.maxEntries) {
      throw new Error(`Backup archive contains too many files (limit: ${limits.maxEntries}).`);
    }
    totalBytes += size;
    if (totalBytes > limits.maxTotalBytes) {
      throw new Error('Backup archive exceeds the maximum allowed uncompressed size.');
    }

    entries.push({
      name: cleanName,
      data,
      size,
      typeFlag,
    });
  }

  return entries;
}

export function collectDirectoryEntries(baseDir: string): TarEntryInput[] {
  const resolvedBase = path.resolve(baseDir);
  if (!fs.existsSync(resolvedBase)) return [];

  const entries: TarEntryInput[] = [];
  const walk = (dir: string) => {
    const items = fs.readdirSync(dir, { withFileTypes: true });
    for (const item of items) {
      // Skip temp files, hidden lock/check files, and any previous restore staging folders
      if (item.name.startsWith('.')) continue;
      const fullPath = path.join(dir, item.name);
      if (!fullPath.startsWith(resolvedBase + path.sep)) continue;

      if (item.isSymbolicLink()) {
        continue;
      }
      if (item.isDirectory()) {
        walk(fullPath);
      } else if (item.isFile()) {
        const relPath = path.relative(resolvedBase, fullPath).split(path.sep).join('/');
        const clean = sanitizeArchiveEntryPath(relPath);
        if (!clean) continue;
        const stat = fs.statSync(fullPath);
        const data = fs.readFileSync(fullPath);
        entries.push({
          name: clean,
          data,
          mode: 0o600,
          mtimeSeconds: Math.floor(stat.mtimeMs / 1000),
        });
      }
    }
  };
  walk(resolvedBase);
  return entries.sort((a, b) => a.name.localeCompare(b.name));
}
