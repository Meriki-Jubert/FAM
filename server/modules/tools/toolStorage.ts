import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { StorageHandle } from '../results/storage.js';
import { validateArchiveEntryPath, type ExtractedToolFile } from './toolArchive.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function getToolsBaseDir(storage: StorageHandle): string {
  return path.join(storage.baseDir, 'tools');
}

export function resolveSafeToolDir(storage: StorageHandle, storageDirName: string): string {
  if (!UUID_RE.test(storageDirName)) {
    throw new Error('Invalid tool storage directory identifier.');
  }
  const toolsBase = path.resolve(getToolsBaseDir(storage));
  const resolved = path.resolve(toolsBase, storageDirName);
  if (!resolved.startsWith(toolsBase + path.sep)) {
    throw new Error('Resolved tool directory escapes storage volume.');
  }
  return resolved;
}

export function resolveSafeToolAssetPath(
  storage: StorageHandle,
  storageDirName: string,
  relativePath: string,
): string {
  const dir = resolveSafeToolDir(storage, storageDirName);
  const check = validateArchiveEntryPath(relativePath);
  if (!check.ok) {
    throw new Error(check.error);
  }
  const resolved = path.resolve(dir, check.path);
  if (!resolved.startsWith(dir + path.sep)) {
    throw new Error('Requested tool asset escapes tool directory.');
  }
  return resolved;
}

export async function saveToolFilesToStorage(
  storage: StorageHandle,
  files: ExtractedToolFile[],
): Promise<{ storageDirName: string; absoluteDir: string }> {
  const toolsBase = getToolsBaseDir(storage);
  await fs.promises.mkdir(toolsBase, { recursive: true });

  const storageDirName = crypto.randomUUID();
  const absoluteDir = resolveSafeToolDir(storage, storageDirName);
  const tempDir = `${absoluteDir}.tmp`;

  try {
    await fs.promises.mkdir(tempDir, { recursive: true, mode: 0o700 });
    for (const file of files) {
      const check = validateArchiveEntryPath(file.relativePath);
      if (!check.ok) {
        throw new Error(check.error);
      }
      const targetPath = path.resolve(tempDir, check.path);
      if (!targetPath.startsWith(tempDir + path.sep)) {
        throw new Error('Tool file write escapes staging directory.');
      }
      await fs.promises.mkdir(path.dirname(targetPath), { recursive: true, mode: 0o700 });
      await fs.promises.writeFile(targetPath, file.content, { mode: 0o600 });
    }
    await fs.promises.rename(tempDir, absoluteDir);
    return { storageDirName, absoluteDir };
  } catch (err) {
    await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    throw err;
  }
}

export async function deleteToolFilesFromStorage(
  storage: StorageHandle,
  storageDirNames: string[],
): Promise<void> {
  for (const name of storageDirNames) {
    try {
      const dir = resolveSafeToolDir(storage, name);
      await fs.promises.rm(dir, { recursive: true, force: true });
    } catch {
      // Ignore missing or already cleaned directories
    }
  }
}

const MIME_MAP: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.wasm': 'application/wasm',
};

export function getSafeToolMimeType(relativePath: string): { mime: string; inlineAllowed: boolean } {
  const ext = path.posix.extname(relativePath).toLowerCase();
  const mime = MIME_MAP[ext];
  if (mime) {
    return { mime, inlineAllowed: true };
  }
  return { mime: 'application/octet-stream', inlineAllowed: false };
}
