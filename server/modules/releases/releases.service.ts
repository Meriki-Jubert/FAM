import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type pg from 'pg';

export const MAX_APK_UPLOAD_BYTES = 150 * 1024 * 1024; // 150 MB
const ZIP_APK_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const UUID_APK_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.apk$/i;

export interface AppReleaseDTO {
  id: string;
  versionName: string;
  versionCode: number;
  releaseNotes: string | null;
  githubReleaseUrl: string | null;
  hasServerApk: boolean;
  originalFilename: string | null;
  fileSizeBytes: number | null;
  sha256Checksum: string | null;
  downloadUrl: string | null;
  isActive: boolean;
  uploadedBy: string | null;
  uploadedByName: string | null;
  createdAt: string;
  updatedAt: string;
}

interface AppReleaseRow {
  id: string;
  version_name: string;
  version_code: number;
  release_notes: string | null;
  github_release_url: string | null;
  stored_filename: string | null;
  original_filename: string | null;
  file_size_bytes: string | number | null;
  sha256_checksum: string | null;
  is_active: boolean;
  uploaded_by: string | null;
  uploaded_by_name: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface StoredAppReleaseRecord {
  dto: AppReleaseDTO;
  storedFilename: string | null;
}

export function getReleasesDir(baseStorageDir: string): string {
  return path.join(path.resolve(baseStorageDir), 'releases');
}

export function getReleasesTempDir(baseStorageDir: string): string {
  return path.join(getReleasesDir(baseStorageDir), '.tmp');
}

export function ensureReleasesDirs(baseStorageDir: string): { releasesDir: string; tempDir: string } {
  const releasesDir = getReleasesDir(baseStorageDir);
  const tempDir = getReleasesTempDir(baseStorageDir);
  fs.mkdirSync(releasesDir, { recursive: true });
  fs.mkdirSync(tempDir, { recursive: true });
  return { releasesDir, tempDir };
}

export function resolveSafeReleasePath(baseStorageDir: string, storedFilename: string): string {
  if (!UUID_APK_REGEX.test(storedFilename)) {
    throw new Error('Invalid stored APK filename.');
  }
  const releasesDir = getReleasesDir(baseStorageDir);
  const resolved = path.resolve(releasesDir, storedFilename);
  if (!resolved.startsWith(releasesDir + path.sep)) {
    throw new Error('Resolved APK path escapes releases storage directory.');
  }
  return resolved;
}

export function sanitizeDownloadApkName(versionName: string): string {
  const cleaned = versionName
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return `FAMS-${cleaned || 'android'}.apk`;
}

export function validateGitHubReleaseUrl(raw: string | null | undefined): string | null {
  if (raw === undefined || raw === null) return null;
  const trimmed = raw.trim();
  if (trimmed === '') return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('GitHub release URL must be a valid HTTPS URL.');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('GitHub release URL must use HTTPS.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('GitHub release URL must not include embedded credentials.');
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== 'github.com' && host !== 'www.github.com') {
    throw new Error('GitHub release URL must point to github.com.');
  }
  if (!parsed.pathname || parsed.pathname === '/') {
    throw new Error('GitHub release URL must link to a repository or release.');
  }
  return parsed.toString();
}

export function isValidApkMagic(header: Buffer): boolean {
  if (header.length < 4) return false;
  return header.subarray(0, 4).equals(ZIP_APK_MAGIC);
}

export function validateApkUploadMeta(originalFilename: string, sizeBytes: number): void {
  const cleanName = path.basename(originalFilename || '').trim();
  if (!cleanName.toLowerCase().endsWith('.apk')) {
    throw new Error('Uploaded file must have a .apk extension.');
  }
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    throw new Error('Uploaded APK file is empty.');
  }
  if (sizeBytes > MAX_APK_UPLOAD_BYTES) {
    throw new Error(`APK file exceeds the ${Math.round(MAX_APK_UPLOAD_BYTES / (1024 * 1024))} MB upload limit.`);
  }
}

export function computeSha256Buffer(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export async function inspectAndFinalizeUploadedApk(
  baseStorageDir: string,
  tempFilePath: string,
  originalFilename: string,
): Promise<{
  storedFilename: string;
  originalFilename: string;
  fileSizeBytes: number;
  sha256Checksum: string;
}> {
  const { releasesDir, tempDir } = ensureReleasesDirs(baseStorageDir);
  const resolvedTemp = path.resolve(tempFilePath);
  if (!resolvedTemp.startsWith(tempDir + path.sep)) {
    throw new Error('Invalid temporary upload path.');
  }

  const stat = await fs.promises.stat(resolvedTemp);
  validateApkUploadMeta(originalFilename, stat.size);

  // Verify ZIP/APK magic bytes on the first 4 bytes
  const fd = await fs.promises.open(resolvedTemp, 'r');
  try {
    const header = Buffer.alloc(4);
    const { bytesRead } = await fd.read(header, 0, 4, 0);
    if (bytesRead < 4 || !isValidApkMagic(header)) {
      throw new Error('Uploaded file is not a valid Android APK archive.');
    }
  } finally {
    await fd.close();
  }

  // Stream SHA-256 digest so large APKs do not spike memory
  const sha256Checksum = await new Promise<string>((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(resolvedTemp);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });

  const storedFilename = `${crypto.randomUUID()}.apk`;
  const finalPath = resolveSafeReleasePath(baseStorageDir, storedFilename);
  await fs.promises.mkdir(releasesDir, { recursive: true });
  await fs.promises.rename(resolvedTemp, finalPath);
  await fs.promises.chmod(finalPath, 0o600).catch(() => undefined);

  return {
    storedFilename,
    originalFilename: path.basename(originalFilename).slice(0, 180),
    fileSizeBytes: stat.size,
    sha256Checksum,
  };
}

export async function safeDeleteApkFile(
  baseStorageDir: string,
  storedFilename: string | null | undefined,
): Promise<void> {
  if (!storedFilename) return;
  try {
    const filePath = resolveSafeReleasePath(baseStorageDir, storedFilename);
    await fs.promises.unlink(filePath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== 'ENOENT') {
      throw err;
    }
  }
}

export function apkFileExists(baseStorageDir: string, storedFilename: string | null): boolean {
  if (!storedFilename) return false;
  try {
    return fs.existsSync(resolveSafeReleasePath(baseStorageDir, storedFilename));
  } catch {
    return false;
  }
}

function mapReleaseRow(row: AppReleaseRow): StoredAppReleaseRecord {
  const hasServerApk = Boolean(row.stored_filename);
  const sizeNum =
    row.file_size_bytes === null ? null : Number.parseInt(String(row.file_size_bytes), 10);
  return {
    storedFilename: row.stored_filename,
    dto: {
      id: row.id,
      versionName: row.version_name,
      versionCode: row.version_code,
      releaseNotes: row.release_notes,
      githubReleaseUrl: row.github_release_url,
      hasServerApk,
      originalFilename: row.original_filename,
      fileSizeBytes: sizeNum !== null && Number.isFinite(sizeNum) ? sizeNum : null,
      sha256Checksum: row.sha256_checksum,
      downloadUrl: hasServerApk ? `/api/app/releases/${row.id}/download` : null,
      isActive: row.is_active,
      uploadedBy: row.uploaded_by,
      uploadedByName: row.uploaded_by_name,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    },
  };
}

const RELEASE_SELECT_SQL = `
  SELECT
    r.id,
    r.version_name,
    r.version_code,
    r.release_notes,
    r.github_release_url,
    r.stored_filename,
    r.original_filename,
    r.file_size_bytes,
    r.sha256_checksum,
    r.is_active,
    r.uploaded_by,
    u.display_name AS uploaded_by_name,
    r.created_at,
    r.updated_at
  FROM app_releases r
  LEFT JOIN users u ON u.id = r.uploaded_by
`;

export async function listAppReleases(
  pool: pg.Pool,
  options: { includeInactive?: boolean } = {},
): Promise<AppReleaseDTO[]> {
  const sql = options.includeInactive
    ? `${RELEASE_SELECT_SQL} ORDER BY r.is_active DESC, r.version_code DESC, r.created_at DESC`
    : `${RELEASE_SELECT_SQL} WHERE r.is_active = TRUE ORDER BY r.version_code DESC, r.created_at DESC`;
  const result = await pool.query<AppReleaseRow>(sql);
  return result.rows.map((row) => mapReleaseRow(row).dto);
}

export async function getLatestActiveRelease(pool: pg.Pool): Promise<AppReleaseDTO | null> {
  const result = await pool.query<AppReleaseRow>(
    `${RELEASE_SELECT_SQL} WHERE r.is_active = TRUE ORDER BY r.version_code DESC, r.created_at DESC LIMIT 1`,
  );
  const row = result.rows[0];
  return row ? mapReleaseRow(row).dto : null;
}

export async function getAppReleaseRecordById(
  pool: pg.Pool,
  id: string,
): Promise<StoredAppReleaseRecord | null> {
  const result = await pool.query<AppReleaseRow>(
    `${RELEASE_SELECT_SQL} WHERE r.id = $1 LIMIT 1`,
    [id],
  );
  const row = result.rows[0];
  return row ? mapReleaseRow(row) : null;
}

export async function createAppRelease(
  pool: pg.Pool,
  input: {
    versionName: string;
    versionCode: number;
    releaseNotes: string | null;
    githubReleaseUrl: string | null;
    storedFilename: string | null;
    originalFilename: string | null;
    fileSizeBytes: number | null;
    sha256Checksum: string | null;
    isActive: boolean;
    uploadedBy: string;
  },
): Promise<AppReleaseDTO> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (input.isActive) {
      await client.query('UPDATE app_releases SET is_active = FALSE, updated_at = NOW() WHERE is_active = TRUE');
    }
    const id = crypto.randomUUID();
    await client.query(
      `INSERT INTO app_releases (
        id, version_name, version_code, release_notes, github_release_url,
        stored_filename, original_filename, file_size_bytes, sha256_checksum,
        is_active, uploaded_by
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        id,
        input.versionName,
        input.versionCode,
        input.releaseNotes,
        input.githubReleaseUrl,
        input.storedFilename,
        input.originalFilename,
        input.fileSizeBytes,
        input.sha256Checksum,
        input.isActive,
        input.uploadedBy,
      ],
    );
    await client.query('COMMIT');
    const created = await getAppReleaseRecordById(pool, id);
    if (!created) throw new Error('Failed to load created release.');
    return created.dto;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function updateAppRelease(
  pool: pg.Pool,
  id: string,
  patch: {
    versionName?: string;
    versionCode?: number;
    releaseNotes?: string | null;
    githubReleaseUrl?: string | null;
    isActive?: boolean;
  },
): Promise<AppReleaseDTO | null> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existingRes = await client.query<{
      id: string;
      stored_filename: string | null;
      github_release_url: string | null;
    }>('SELECT id, stored_filename, github_release_url FROM app_releases WHERE id = $1 LIMIT 1', [id]);
    const existing = existingRes.rows[0];
    if (!existing) {
      await client.query('ROLLBACK');
      return null;
    }

    const nextGithubUrl =
      patch.githubReleaseUrl !== undefined ? patch.githubReleaseUrl : existing.github_release_url;
    if (!existing.stored_filename && !nextGithubUrl) {
      await client.query('ROLLBACK');
      throw new Error('A release must have either an uploaded APK file or a GitHub release URL.');
    }

    if (patch.isActive === true) {
      await client.query(
        'UPDATE app_releases SET is_active = FALSE, updated_at = NOW() WHERE is_active = TRUE AND id <> $1',
        [id],
      );
    }

    const sets: string[] = ['updated_at = NOW()'];
    const values: unknown[] = [];

    if (patch.versionName !== undefined) {
      values.push(patch.versionName);
      sets.push(`version_name = $${values.length}`);
    }
    if (patch.versionCode !== undefined) {
      values.push(patch.versionCode);
      sets.push(`version_code = $${values.length}`);
    }
    if (patch.releaseNotes !== undefined) {
      values.push(patch.releaseNotes);
      sets.push(`release_notes = $${values.length}`);
    }
    if (patch.githubReleaseUrl !== undefined) {
      values.push(patch.githubReleaseUrl);
      sets.push(`github_release_url = $${values.length}`);
    }
    if (patch.isActive !== undefined) {
      values.push(patch.isActive);
      sets.push(`is_active = $${values.length}`);
    }

    values.push(id);
    await client.query(`UPDATE app_releases SET ${sets.join(', ')} WHERE id = $${values.length}`, values);
    await client.query('COMMIT');

    const updated = await getAppReleaseRecordById(pool, id);
    return updated ? updated.dto : null;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function deleteAppRelease(
  pool: pg.Pool,
  id: string,
): Promise<{ dto: AppReleaseDTO; storedFilename: string | null } | null> {
  const existing = await getAppReleaseRecordById(pool, id);
  if (!existing) return null;
  await pool.query('DELETE FROM app_releases WHERE id = $1', [id]);
  return existing;
}
