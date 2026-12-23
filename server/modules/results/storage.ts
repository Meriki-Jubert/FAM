import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface StorageHandle {
  baseDir: string;
  resultsDir: string;
}

export function createStorageHandle(storageDir: string): StorageHandle {
  const baseDir = path.resolve(storageDir);
  const resultsDir = path.join(baseDir, 'results');
  return { baseDir, resultsDir };
}

export function ensureStorageWritable(handle: StorageHandle): void {
  try {
    fs.mkdirSync(handle.resultsDir, { recursive: true });
    const probePath = path.join(handle.resultsDir, `.write-check-${crypto.randomUUID()}`);
    fs.writeFileSync(probePath, 'ok', { mode: 0o600 });
    fs.unlinkSync(probePath);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Storage directory is not writable: ${handle.resultsDir} (${message}).\n` +
        'Ensure the fams_storage Docker volume is owned by UID 1000 (node:node) so PDF uploads can be saved.',
    );
  }
}

export function resolveSafeResultPath(handle: StorageHandle, storedFilename: string): string {
  // Accept strictly UUID.pdf filenames to eliminate path traversal.
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.pdf$/i.test(storedFilename)) {
    throw new Error('Invalid stored document filename.');
  }
  const resolved = path.resolve(handle.resultsDir, storedFilename);
  if (!resolved.startsWith(handle.resultsDir + path.sep)) {
    throw new Error('Resolved document path escapes storage directory.');
  }
  return resolved;
}

export async function savePdfToStorage(
  handle: StorageHandle,
  buffer: Buffer,
): Promise<{ storedFilename: string; absolutePath: string }> {
  await fs.promises.mkdir(handle.resultsDir, { recursive: true });
  const storedFilename = `${crypto.randomUUID()}.pdf`;
  const absolutePath = resolveSafeResultPath(handle, storedFilename);
  const tempPath = `${absolutePath}.tmp`;

  try {
    await fs.promises.writeFile(tempPath, buffer, { mode: 0o600 });
    await fs.promises.rename(tempPath, absolutePath);
    return { storedFilename, absolutePath };
  } catch (err) {
    await fs.promises.unlink(tempPath).catch(() => undefined);
    throw err;
  }
}

export function fileExistsInStorage(handle: StorageHandle, storedFilename: string): boolean {
  try {
    const absolutePath = resolveSafeResultPath(handle, storedFilename);
    return fs.existsSync(absolutePath);
  } catch {
    return false;
  }
}
