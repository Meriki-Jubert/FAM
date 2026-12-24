import crypto from 'node:crypto';
import type pg from 'pg';
import type { PublicUser } from '../../types.js';
import type { ToolCategory, ToolManifest } from './toolArchive.js';

export type ToolApprovalStatus = 'pending' | 'approved' | 'rejected';

export const TOOL_STORAGE_MAX_KEYS = 100;
export const TOOL_STORAGE_MAX_KEY_LEN = 200;
export const TOOL_STORAGE_MAX_VALUE_BYTES = 64 * 1024;
export const TOOL_STORAGE_MAX_TOTAL_BYTES = 512 * 1024;

export interface ToolVersionDTO {
  id: string;
  toolId: string;
  versionNumber: number;
  packageType: 'html' | 'zip';
  entryFile: string;
  originalFilename: string;
  fileCount: number;
  totalBytes: number;
  sha256Hash: string;
  manifest: ToolManifest | null;
  uploadedBy: string | null;
  uploadedByName: string | null;
  approvalStatus: ToolApprovalStatus;
  approvedAt: string | null;
  approvedByName: string | null;
  rejectionReason: string | null;
  notes: string | null;
  createdAt: string;
}

export interface ToolSummaryDTO {
  id: string;
  slug: string;
  name: string;
  description: string;
  category: ToolCategory;
  createdBy: string | null;
  createdByName: string | null;
  approvalStatus: ToolApprovalStatus;
  approvedAt: string | null;
  rejectionReason: string | null;
  activeVersionId: string | null;
  activeVersionNumber: number | null;
  latestVersionId: string | null;
  latestVersionNumber: number | null;
  pendingVersionCount: number;
  versionCount: number;
  hasSavedData: boolean;
  savedByteSize: number;
  createdAt: string;
  updatedAt: string;
}

export interface ToolDetailDTO extends ToolSummaryDTO {
  versions: ToolVersionDTO[];
}

export interface ToolVersionInternal {
  id: string;
  toolId: string;
  versionNumber: number;
  packageType: 'html' | 'zip';
  entryFile: string;
  storageDirName: string;
  approvalStatus: ToolApprovalStatus;
  toolApprovalStatus: ToolApprovalStatus;
  toolCreatedBy: string | null;
}

function slugifyName(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  const suffix = crypto.randomBytes(3).toString('hex');
  return `${base || 'tool'}-${suffix}`;
}

export function validateToolStorageData(
  raw: unknown,
):
  | { ok: true; data: Record<string, string>; byteSize: number }
  | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Saved tool data must be a key-value JSON object.' };
  }
  const obj = raw as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.length > TOOL_STORAGE_MAX_KEYS) {
    return { ok: false, error: `Maximum ${TOOL_STORAGE_MAX_KEYS} storage keys allowed per tool.` };
  }
  const clean: Record<string, string> = {};
  for (const key of keys) {
    if (!key || key.length > TOOL_STORAGE_MAX_KEY_LEN) {
      return { ok: false, error: 'Storage key name is invalid or too long.' };
    }
    const val = obj[key];
    if (typeof val !== 'string') {
      return { ok: false, error: `Value for key "${key}" must be a string.` };
    }
    if (Buffer.byteLength(val, 'utf8') > TOOL_STORAGE_MAX_VALUE_BYTES) {
      return { ok: false, error: `Value for key "${key}" exceeds 64 KB.` };
    }
    clean[key] = val;
  }
  const byteSize = Buffer.byteLength(JSON.stringify(clean), 'utf8');
  if (byteSize > TOOL_STORAGE_MAX_TOTAL_BYTES) {
    return { ok: false, error: 'Total saved tool data exceeds the 512 KB quota.' };
  }
  return { ok: true, data: clean, byteSize };
}

export function canUserAccessTool(
  viewer: Pick<PublicUser, 'id' | 'role'>,
  tool: { approvalStatus: ToolApprovalStatus; createdBy: string | null },
): boolean {
  if (viewer.role === 'admin') return true;
  if (tool.approvalStatus === 'approved') return true;
  if (tool.createdBy && tool.createdBy === viewer.id) return true;
  return false;
}

export function canUserLaunchVersion(
  viewer: Pick<PublicUser, 'id' | 'role'>,
  version: {
    approvalStatus: ToolApprovalStatus;
    toolCreatedBy: string | null;
  },
): boolean {
  if (viewer.role === 'admin') return true;
  if (version.approvalStatus === 'approved') return true;
  if (version.toolCreatedBy && version.toolCreatedBy === viewer.id) return true;
  return false;
}

export async function listToolsForViewer(
  pool: pg.Pool,
  viewer: Pick<PublicUser, 'id' | 'role'>,
  filters: { category?: string; status?: ToolApprovalStatus } = {},
): Promise<ToolSummaryDTO[]> {
  const conditions: string[] = [];
  const params: unknown[] = [viewer.id];

  if (viewer.role !== 'admin') {
    conditions.push(`(t.approval_status = 'approved' OR t.created_by = $1)`);
  }
  if (filters.category && filters.category !== 'all') {
    params.push(filters.category);
    conditions.push(`t.category = $${params.length}`);
  }
  if (filters.status) {
    params.push(filters.status);
    conditions.push(`t.approval_status = $${params.length}`);
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const res = await pool.query<{
    id: string;
    slug: string;
    name: string;
    description: string;
    category: ToolCategory;
    created_by: string | null;
    created_by_name: string | null;
    approval_status: ToolApprovalStatus;
    approved_at: Date | null;
    rejection_reason: string | null;
    active_version_id: string | null;
    active_version_number: number | null;
    latest_version_id: string | null;
    latest_version_number: number | null;
    pending_version_count: string;
    version_count: string;
    saved_byte_size: number | null;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT t.id, t.slug, t.name, t.description, t.category,
            t.created_by, u.display_name AS created_by_name,
            t.approval_status, t.approved_at, t.rejection_reason,
            t.active_version_id,
            av.version_number AS active_version_number,
            lv.id AS latest_version_id,
            lv.version_number AS latest_version_number,
            (SELECT COUNT(*)::text FROM tool_versions pv WHERE pv.tool_id = t.id AND pv.approval_status = 'pending') AS pending_version_count,
            (SELECT COUNT(*)::text FROM tool_versions vc WHERE vc.tool_id = t.id) AS version_count,
            tss.byte_size AS saved_byte_size,
            t.created_at, t.updated_at
     FROM tools t
     LEFT JOIN users u ON u.id = t.created_by
     LEFT JOIN tool_versions av ON av.id = t.active_version_id
     LEFT JOIN LATERAL (
       SELECT id, version_number
       FROM tool_versions
       WHERE tool_id = t.id
       ORDER BY version_number DESC
       LIMIT 1
     ) lv ON TRUE
     LEFT JOIN tool_student_storage tss ON tss.tool_id = t.id AND tss.student_id = $1
     ${whereSql}
     ORDER BY
       CASE WHEN t.approval_status = 'pending' THEN 0 ELSE 1 END,
       t.updated_at DESC`,
    params,
  );

  return res.rows.map((r) => ({
    id: r.id,
    slug: r.slug,
    name: r.name,
    description: r.description,
    category: r.category,
    createdBy: r.created_by,
    createdByName: r.created_by_name,
    approvalStatus: r.approval_status,
    approvedAt: r.approved_at ? r.approved_at.toISOString() : null,
    rejectionReason: r.rejection_reason,
    activeVersionId: r.active_version_id,
    activeVersionNumber: r.active_version_number,
    latestVersionId: r.latest_version_id,
    latestVersionNumber: r.latest_version_number,
    pendingVersionCount: Number.parseInt(r.pending_version_count, 10) || 0,
    versionCount: Number.parseInt(r.version_count, 10) || 0,
    hasSavedData: r.saved_byte_size !== null && r.saved_byte_size > 2,
    savedByteSize: r.saved_byte_size ?? 0,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  }));
}

export async function getToolDetail(
  pool: pg.Pool,
  toolId: string,
  viewer: Pick<PublicUser, 'id' | 'role'>,
): Promise<ToolDetailDTO | null> {
  const res = await pool.query<{
    id: string;
    slug: string;
    name: string;
    description: string;
    category: ToolCategory;
    created_by: string | null;
    created_by_name: string | null;
    approval_status: ToolApprovalStatus;
    approved_at: Date | null;
    rejection_reason: string | null;
    active_version_id: string | null;
    active_version_number: number | null;
    saved_byte_size: number | null;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT t.id, t.slug, t.name, t.description, t.category,
            t.created_by, u.display_name AS created_by_name,
            t.approval_status, t.approved_at, t.rejection_reason,
            t.active_version_id,
            av.version_number AS active_version_number,
            tss.byte_size AS saved_byte_size,
            t.created_at, t.updated_at
     FROM tools t
     LEFT JOIN users u ON u.id = t.created_by
     LEFT JOIN tool_versions av ON av.id = t.active_version_id
     LEFT JOIN tool_student_storage tss ON tss.tool_id = t.id AND tss.student_id = $2
     WHERE t.id = $1
     LIMIT 1`,
    [toolId, viewer.id],
  );
  const t = res.rows[0];
  if (!t) return null;

  const versionsRes = await pool.query<{
    id: string;
    tool_id: string;
    version_number: number;
    package_type: 'html' | 'zip';
    entry_file: string;
    original_filename: string;
    file_count: number;
    total_bytes: string;
    sha256_hash: string;
    manifest: ToolManifest | null;
    uploaded_by: string | null;
    uploaded_by_name: string | null;
    approval_status: ToolApprovalStatus;
    approved_at: Date | null;
    approved_by_name: string | null;
    rejection_reason: string | null;
    notes: string | null;
    created_at: Date;
  }>(
    `SELECT v.id, v.tool_id, v.version_number, v.package_type, v.entry_file,
            v.original_filename, v.file_count, v.total_bytes::text AS total_bytes,
            v.sha256_hash, v.manifest, v.uploaded_by,
            up.display_name AS uploaded_by_name,
            v.approval_status, v.approved_at,
            ap.display_name AS approved_by_name,
            v.rejection_reason, v.notes, v.created_at
     FROM tool_versions v
     LEFT JOIN users up ON up.id = v.uploaded_by
     LEFT JOIN users ap ON ap.id = v.approved_by
     WHERE v.tool_id = $1
     ORDER BY v.version_number DESC`,
    [toolId],
  );

  const canSeeAllVersions = viewer.role === 'admin' || t.created_by === viewer.id;
  const visibleVersions = canSeeAllVersions
    ? versionsRes.rows
    : versionsRes.rows.filter((v) => v.approval_status === 'approved');

  const versions: ToolVersionDTO[] = visibleVersions.map((v) => ({
    id: v.id,
    toolId: v.tool_id,
    versionNumber: v.version_number,
    packageType: v.package_type,
    entryFile: v.entry_file,
    originalFilename: v.original_filename,
    fileCount: v.file_count,
    totalBytes: Number.parseInt(v.total_bytes, 10) || 0,
    sha256Hash: v.sha256_hash.trim(),
    manifest: v.manifest,
    uploadedBy: v.uploaded_by,
    uploadedByName: v.uploaded_by_name,
    approvalStatus: v.approval_status,
    approvedAt: v.approved_at ? v.approved_at.toISOString() : null,
    approvedByName: v.approved_by_name,
    rejectionReason: v.rejection_reason,
    notes: v.notes,
    createdAt: v.created_at.toISOString(),
  }));

  const latest = versions[0];
  const pendingCount = versions.filter((v) => v.approvalStatus === 'pending').length;

  return {
    id: t.id,
    slug: t.slug,
    name: t.name,
    description: t.description,
    category: t.category,
    createdBy: t.created_by,
    createdByName: t.created_by_name,
    approvalStatus: t.approval_status,
    approvedAt: t.approved_at ? t.approved_at.toISOString() : null,
    rejectionReason: t.rejection_reason,
    activeVersionId: t.active_version_id,
    activeVersionNumber: t.active_version_number,
    latestVersionId: latest?.id ?? null,
    latestVersionNumber: latest?.versionNumber ?? null,
    pendingVersionCount: pendingCount,
    versionCount: versions.length,
    hasSavedData: t.saved_byte_size !== null && t.saved_byte_size > 2,
    savedByteSize: t.saved_byte_size ?? 0,
    createdAt: t.created_at.toISOString(),
    updatedAt: t.updated_at.toISOString(),
    versions,
  };
}

export async function createToolWithFirstVersion(
  pool: pg.Pool,
  input: {
    name: string;
    description: string;
    category: ToolCategory;
    createdBy: string;
    packageType: 'html' | 'zip';
    entryFile: string;
    storageDirName: string;
    originalFilename: string;
    fileCount: number;
    totalBytes: number;
    sha256Hash: string;
    manifest: ToolManifest | null;
    notes: string | null;
  },
): Promise<{ toolId: string; versionId: string }> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const toolId = crypto.randomUUID();
    const versionId = crypto.randomUUID();
    const slug = slugifyName(input.name);

    await client.query(
      `INSERT INTO tools (
         id, slug, name, description, category, created_by, approval_status
       ) VALUES ($1, $2, $3, $4, $5, $6, 'pending')`,
      [toolId, slug, input.name, input.description, input.category, input.createdBy],
    );

    await client.query(
      `INSERT INTO tool_versions (
         id, tool_id, version_number, package_type, entry_file, storage_dir_name,
         original_filename, file_count, total_bytes, sha256_hash, manifest,
         uploaded_by, approval_status, notes
       ) VALUES ($1, $2, 1, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, 'pending', $12)`,
      [
        versionId,
        toolId,
        input.packageType,
        input.entryFile,
        input.storageDirName,
        input.originalFilename,
        input.fileCount,
        input.totalBytes,
        input.sha256Hash,
        input.manifest ? JSON.stringify(input.manifest) : null,
        input.createdBy,
        input.notes,
      ],
    );

    await client.query('COMMIT');
    return { toolId, versionId };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function addToolVersion(
  pool: pg.Pool,
  input: {
    toolId: string;
    uploadedBy: string;
    packageType: 'html' | 'zip';
    entryFile: string;
    storageDirName: string;
    originalFilename: string;
    fileCount: number;
    totalBytes: number;
    sha256Hash: string;
    manifest: ToolManifest | null;
    notes: string | null;
  },
): Promise<{ versionId: string; versionNumber: number }> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const maxRes = await client.query<{ next_ver: number }>(
      `SELECT COALESCE(MAX(version_number), 0) + 1 AS next_ver
       FROM tool_versions
       WHERE tool_id = $1`,
      [input.toolId],
    );
    const versionNumber = maxRes.rows[0]?.next_ver ?? 1;
    const versionId = crypto.randomUUID();

    await client.query(
      `INSERT INTO tool_versions (
         id, tool_id, version_number, package_type, entry_file, storage_dir_name,
         original_filename, file_count, total_bytes, sha256_hash, manifest,
         uploaded_by, approval_status, notes
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, 'pending', $13)`,
      [
        versionId,
        input.toolId,
        versionNumber,
        input.packageType,
        input.entryFile,
        input.storageDirName,
        input.originalFilename,
        input.fileCount,
        input.totalBytes,
        input.sha256Hash,
        input.manifest ? JSON.stringify(input.manifest) : null,
        input.uploadedBy,
        input.notes,
      ],
    );

    await client.query(`UPDATE tools SET updated_at = NOW() WHERE id = $1`, [input.toolId]);
    await client.query('COMMIT');
    return { versionId, versionNumber };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function approveToolVersion(
  pool: pg.Pool,
  toolId: string,
  versionId: string | undefined,
  adminUserId: string,
): Promise<{ ok: true; versionId: string; versionNumber: number } | { ok: false; error: string }> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const targetRes = versionId
      ? await client.query<{ id: string; version_number: number }>(
          `SELECT id, version_number FROM tool_versions WHERE id = $1 AND tool_id = $2 LIMIT 1`,
          [versionId, toolId],
        )
      : await client.query<{ id: string; version_number: number }>(
          `SELECT id, version_number FROM tool_versions WHERE tool_id = $1 ORDER BY version_number DESC LIMIT 1`,
          [toolId],
        );
    const target = targetRes.rows[0];
    if (!target) {
      await client.query('ROLLBACK');
      return { ok: false, error: 'Tool version not found.' };
    }

    await client.query(
      `UPDATE tool_versions
       SET approval_status = 'approved',
           approved_by = $2,
           approved_at = NOW(),
           rejection_reason = NULL
       WHERE id = $1`,
      [target.id, adminUserId],
    );

    await client.query(
      `UPDATE tools
       SET approval_status = 'approved',
           approved_by = $2,
           approved_at = NOW(),
           rejection_reason = NULL,
           active_version_id = $3,
           updated_at = NOW()
       WHERE id = $1`,
      [toolId, adminUserId, target.id],
    );

    await client.query('COMMIT');
    return { ok: true, versionId: target.id, versionNumber: target.version_number };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function rejectToolVersion(
  pool: pg.Pool,
  toolId: string,
  versionId: string | undefined,
  reason: string | null,
): Promise<{ ok: true; versionId: string; versionNumber: number } | { ok: false; error: string }> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const targetRes = versionId
      ? await client.query<{ id: string; version_number: number }>(
          `SELECT id, version_number FROM tool_versions WHERE id = $1 AND tool_id = $2 LIMIT 1`,
          [versionId, toolId],
        )
      : await client.query<{ id: string; version_number: number }>(
          `SELECT id, version_number FROM tool_versions WHERE tool_id = $1 ORDER BY version_number DESC LIMIT 1`,
          [toolId],
        );
    const target = targetRes.rows[0];
    if (!target) {
      await client.query('ROLLBACK');
      return { ok: false, error: 'Tool version not found.' };
    }

    await client.query(
      `UPDATE tool_versions
       SET approval_status = 'rejected',
           rejection_reason = $2
       WHERE id = $1`,
      [target.id, reason],
    );

    // Only mark parent tool rejected if it has no active approved version remaining
    await client.query(
      `UPDATE tools
       SET approval_status = CASE WHEN active_version_id IS NULL OR active_version_id = $2 THEN 'rejected' ELSE approval_status END,
           rejection_reason = CASE WHEN active_version_id IS NULL OR active_version_id = $2 THEN $3 ELSE rejection_reason END,
           updated_at = NOW()
       WHERE id = $1`,
      [toolId, target.id, reason],
    );

    await client.query('COMMIT');
    return { ok: true, versionId: target.id, versionNumber: target.version_number };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function rollbackToolToVersion(
  pool: pg.Pool,
  toolId: string,
  versionId: string,
  adminUserId: string,
): Promise<{ ok: true; versionId: string; versionNumber: number } | { ok: false; error: string }> {
  return approveToolVersion(pool, toolId, versionId, adminUserId);
}

export async function getToolVersionInternal(
  pool: pg.Pool,
  toolId: string,
  versionId: string,
): Promise<ToolVersionInternal | null> {
  const res = await pool.query<{
    id: string;
    tool_id: string;
    version_number: number;
    package_type: 'html' | 'zip';
    entry_file: string;
    storage_dir_name: string;
    approval_status: ToolApprovalStatus;
    tool_approval_status: ToolApprovalStatus;
    tool_created_by: string | null;
  }>(
    `SELECT v.id, v.tool_id, v.version_number, v.package_type, v.entry_file,
            v.storage_dir_name, v.approval_status,
            t.approval_status AS tool_approval_status,
            t.created_by AS tool_created_by
     FROM tool_versions v
     JOIN tools t ON t.id = v.tool_id
     WHERE v.tool_id = $1 AND v.id = $2
     LIMIT 1`,
    [toolId, versionId],
  );
  const r = res.rows[0];
  if (!r) return null;
  return {
    id: r.id,
    toolId: r.tool_id,
    versionNumber: r.version_number,
    packageType: r.package_type,
    entryFile: r.entry_file,
    storageDirName: r.storage_dir_name,
    approvalStatus: r.approval_status,
    toolApprovalStatus: r.tool_approval_status,
    toolCreatedBy: r.tool_created_by,
  };
}

export async function deleteToolRecord(
  pool: pg.Pool,
  toolId: string,
): Promise<{ storageDirNames: string[]; name: string } | null> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const toolRes = await client.query<{ name: string }>(
      `SELECT name FROM tools WHERE id = $1 LIMIT 1`,
      [toolId],
    );
    const tool = toolRes.rows[0];
    if (!tool) {
      await client.query('ROLLBACK');
      return null;
    }
    const verRes = await client.query<{ storage_dir_name: string }>(
      `SELECT storage_dir_name FROM tool_versions WHERE tool_id = $1`,
      [toolId],
    );
    await client.query(`DELETE FROM tools WHERE id = $1`, [toolId]);
    await client.query('COMMIT');
    return {
      name: tool.name,
      storageDirNames: verRes.rows.map((r) => r.storage_dir_name),
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function getStudentToolStorage(
  pool: pg.Pool,
  toolId: string,
  studentId: string,
): Promise<{ data: Record<string, string>; byteSize: number; updatedAt: string | null }> {
  const res = await pool.query<{
    data: Record<string, string>;
    byte_size: number;
    updated_at: Date;
  }>(
    `SELECT data, byte_size, updated_at
     FROM tool_student_storage
     WHERE tool_id = $1 AND student_id = $2
     LIMIT 1`,
    [toolId, studentId],
  );
  const row = res.rows[0];
  if (!row) {
    return { data: {}, byteSize: 0, updatedAt: null };
  }
  return {
    data: row.data && typeof row.data === 'object' ? row.data : {},
    byteSize: row.byte_size,
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function saveStudentToolStorage(
  pool: pg.Pool,
  toolId: string,
  studentId: string,
  data: Record<string, string>,
  byteSize: number,
): Promise<{ byteSize: number; updatedAt: string }> {
  const res = await pool.query<{ byte_size: number; updated_at: Date }>(
    `INSERT INTO tool_student_storage (tool_id, student_id, data, byte_size, updated_at)
     VALUES ($1, $2, $3::jsonb, $4, NOW())
     ON CONFLICT (tool_id, student_id) DO UPDATE
     SET data = EXCLUDED.data,
         byte_size = EXCLUDED.byte_size,
         updated_at = NOW()
     RETURNING byte_size, updated_at`,
    [toolId, studentId, JSON.stringify(data), byteSize],
  );
  return {
    byteSize: res.rows[0].byte_size,
    updatedAt: res.rows[0].updated_at.toISOString(),
  };
}
