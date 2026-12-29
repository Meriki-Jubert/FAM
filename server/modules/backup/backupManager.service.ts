import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type pg from 'pg';
import {
  BACKUP_RETENTION_LIMIT,
  getBackupStatus,
  type BackupStatusDTO,
} from './backupStatus.service.js';
import { parsePgDumpSql } from './pgDumpParser.js';
import {
  collectDirectoryEntries,
  createTarGzBuffer,
  extractTarGzEntries,
  sanitizeArchiveEntryPath,
  type TarEntryInput,
  type TarEntryOutput,
} from './tarArchive.js';

export { BACKUP_RETENTION_LIMIT };

export const MAX_BACKUP_UPLOAD_BYTES = 100 * 1024 * 1024; // 100 MB compressed upload cap
const STATUS_FILENAME = 'last_backup.json';
const BACKUP_FILENAME_REGEX = /^fams_backup_[A-Za-z0-9._-]+\.tar\.gz$/;

const RESERVED_ARCHIVE_FILES = new Set([
  'database.json',
  'database.sql',
  'backup_meta.json',
  'last_backup.json',
]);

export type BackupFormat = 'fams_json' | 'pg_dump_sql';

export interface BackupArchiveDTO {
  filename: string;
  sizeBytes: number;
  createdAt: string;
  isLatest: boolean;
  source: 'manual' | 'safety' | 'scheduled';
}

export interface BackupTableStatDTO {
  table: string;
  rowCount: number;
}

export interface BackupInspectResultDTO {
  format: BackupFormat;
  createdAt: string | null;
  tableCount: number;
  totalRowCount: number;
  tables: BackupTableStatDTO[];
  storageFileCount: number;
  storageTotalBytes: number;
  sequenceCount: number;
  warnings: string[];
}

export interface BackupRestoreResultDTO {
  format: BackupFormat;
  tablesRestored: number;
  rowsRestored: number;
  sequencesUpdated: number;
  storageFilesRestored: number;
  safetyBackupFilename: string | null;
  preservedCurrentSession: boolean;
  warnings: string[];
}

export interface SystemResetResultDTO {
  safetyBackupFilename: string | null;
  preservedAdminCount: number;
  preservedCurrentSession: boolean;
  tablesCleared: number;
  storageFilesRemoved: number;
  keptAiProviders: boolean;
  keptGradingScales: boolean;
}

export class BackupBusyError extends Error {
  readonly code = 'BACKUP_BUSY';
  readonly status = 409;
  constructor(message = 'Another backup or restore operation is currently running. Please wait and try again.') {
    super(message);
    this.name = 'BackupBusyError';
  }
}

export class BackupReadOnlyError extends Error {
  readonly code = 'BACKUP_READ_ONLY';
  readonly status = 409;
  constructor(
    message = 'The backups directory is mounted read-only. You can still export a snapshot directly or update docker-compose.yml to remove :ro on /app/backups.',
  ) {
    super(message);
    this.name = 'BackupReadOnlyError';
  }
}

export class BackupValidationError extends Error {
  readonly code = 'INVALID_BACKUP';
  readonly status = 400;
  constructor(message: string) {
    super(message);
    this.name = 'BackupValidationError';
  }
}

interface LiveColumnInfo {
  name: string;
  dataType: string;
  udtName: string;
  isNullable: boolean;
}

interface LiveTableInfo {
  name: string;
  columns: Map<string, LiveColumnInfo>;
  columnOrder: string[];
  primaryKey: string[];
}

interface ForeignKeyEdge {
  constraintName: string;
  childTable: string;
  parentTable: string;
  childColumns: string[];
  parentColumns: string[];
}

interface SerializedJsonBackup {
  format: 'fams_json';
  version: number;
  createdAt: string;
  tables: Record<string, { columns: string[]; rows: Array<Record<string, unknown>> }>;
  sequences: Array<{ sequence: string; value: number; isCalled: boolean }>;
}

interface NormalizedTableData {
  columns: string[];
  rows: Array<Record<string, unknown>>;
}

interface ParsedBackupPayload {
  format: BackupFormat;
  createdAt: string | null;
  tables: Map<string, NormalizedTableData>;
  sequences: Array<{ sequence: string; value: number; isCalled: boolean }>;
  storageEntries: TarEntryOutput[];
  warnings: string[];
}

let backupOperationInProgress = false;

export async function withBackupLock<T>(fn: () => Promise<T>): Promise<T> {
  if (backupOperationInProgress) {
    throw new BackupBusyError();
  }
  backupOperationInProgress = true;
  try {
    return await fn();
  } finally {
    backupOperationInProgress = false;
  }
}

export function isValidBackupFilename(filename: string): boolean {
  if (!filename || typeof filename !== 'string') return false;
  if (filename.includes('..') || filename.includes('/') || filename.includes('\\') || filename.includes('\0')) {
    return false;
  }
  return BACKUP_FILENAME_REGEX.test(filename);
}

export function resolveSafeBackupPath(backupDir: string, filename: string): string | null {
  if (!isValidBackupFilename(filename)) return null;
  const baseDir = path.resolve(backupDir);
  const resolved = path.resolve(baseDir, filename);
  if (!resolved.startsWith(baseDir + path.sep)) return null;
  return resolved;
}

export function formatTimestampSlug(date: Date = new Date()): string {
  const iso = date.toISOString(); // e.g. 2026-12-28T06:45:12.123Z
  return iso.replace(/\.\d{3}Z$/, 'Z').replace(/:/g, '-');
}

export function generateBackupFilename(kind: 'manual' | 'safety' = 'manual', date: Date = new Date()): string {
  const slug = formatTimestampSlug(date);
  return `fams_backup_${kind}_${slug}.tar.gz`;
}

function classifyArchiveSource(filename: string): BackupArchiveDTO['source'] {
  if (filename.startsWith('fams_backup_safety_')) return 'safety';
  if (filename.startsWith('fams_backup_manual_')) return 'manual';
  return 'scheduled';
}

export function isBackupDirWritable(backupDir: string): boolean {
  const baseDir = path.resolve(backupDir);
  try {
    if (!fs.existsSync(baseDir)) {
      fs.mkdirSync(baseDir, { recursive: true });
    }
    const probe = path.join(baseDir, `.fams_write_probe_${crypto.randomBytes(6).toString('hex')}`);
    fs.writeFileSync(probe, 'ok', { flag: 'wx', mode: 0o600 });
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

function writeStatusFileAtomic(
  backupDir: string,
  data: {
    status: 'ok' | 'failed' | 'none';
    lastSuccessAt: string | null;
    lastAttemptAt: string;
    lastArchiveName: string | null;
    lastArchiveSizeBytes: number | null;
    archiveCount: number;
    lastError: string | null;
  },
): void {
  const baseDir = path.resolve(backupDir);
  const tmpPath = path.join(baseDir, `.${STATUS_FILENAME}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  const finalPath = path.join(baseDir, STATUS_FILENAME);
  if (!tmpPath.startsWith(baseDir + path.sep) || !finalPath.startsWith(baseDir + path.sep)) {
    return;
  }
  const serialized = `${JSON.stringify(data)}\n`;
  fs.writeFileSync(tmpPath, serialized, { encoding: 'utf8', mode: 0o644 });
  fs.renameSync(tmpPath, finalPath);
}

export function listBackupArchives(backupDir: string): BackupArchiveDTO[] {
  const baseDir = path.resolve(backupDir);
  if (!fs.existsSync(baseDir)) return [];

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(baseDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const found: Array<{ archive: Omit<BackupArchiveDTO, 'isLatest'>; mtimeMs: number }> = [];
  for (const entry of entries) {
    if (!entry.isFile() || entry.isSymbolicLink()) continue;
    if (!isValidBackupFilename(entry.name)) continue;
    const fullPath = resolveSafeBackupPath(baseDir, entry.name);
    if (!fullPath) continue;
    try {
      const stat = fs.statSync(fullPath);
      if (!stat.isFile()) continue;
      found.push({
        archive: {
          filename: entry.name,
          sizeBytes: stat.size,
          createdAt: stat.mtime.toISOString(),
          source: classifyArchiveSource(entry.name),
        },
        mtimeMs: stat.mtimeMs,
      });
    } catch {
      // Skip unreadable file
    }
  }

  found.sort((a, b) => {
    if (b.mtimeMs !== a.mtimeMs) return b.mtimeMs - a.mtimeMs;
    return b.archive.filename.localeCompare(a.archive.filename);
  });

  return found.map((item, idx) => ({
    ...item.archive,
    isLatest: idx === 0,
  }));
}

function pruneOldArchives(backupDir: string, retentionLimit: number = BACKUP_RETENTION_LIMIT): void {
  const archives = listBackupArchives(backupDir);
  if (archives.length <= retentionLimit) return;
  for (let i = retentionLimit; i < archives.length; i += 1) {
    const safePath = resolveSafeBackupPath(backupDir, archives[i].filename);
    if (safePath) {
      try {
        fs.unlinkSync(safePath);
      } catch {
        // Ignore individual deletion failures during pruning
      }
    }
  }
}

function syncStatusAfterChange(backupDir: string): BackupStatusDTO {
  const prev = getBackupStatus(backupDir);
  const archives = listBackupArchives(backupDir);
  const latest = archives[0] ?? null;
  const nowIso = new Date().toISOString();

  const stillExists =
    prev.lastArchiveName !== null && archives.some((a) => a.filename === prev.lastArchiveName);

  try {
    writeStatusFileAtomic(backupDir, {
      status: latest ? (prev.status === 'failed' ? 'failed' : 'ok') : 'none',
      lastSuccessAt: stillExists ? prev.lastSuccessAt : latest ? latest.createdAt : null,
      lastAttemptAt: prev.lastAttemptAt ?? nowIso,
      lastArchiveName: stillExists ? prev.lastArchiveName : latest ? latest.filename : null,
      lastArchiveSizeBytes: stillExists ? prev.lastArchiveSizeBytes : latest ? latest.sizeBytes : null,
      archiveCount: archives.length,
      lastError: stillExists ? prev.lastError : null,
    });
  } catch {
    // Ignore status sync failure if directory became read-only
  }
  return getBackupStatus(backupDir);
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function escapePgCopyValue(value: unknown, colInfo?: LiveColumnInfo): string {
  if (value === null || value === undefined) return '\\N';
  if (Buffer.isBuffer(value)) {
    return `\\x${value.toString('hex')}`;
  }
  if (value instanceof Date) {
    return escapePgCopyString(value.toISOString());
  }
  if (typeof value === 'boolean') {
    return value ? 't' : 'f';
  }
  if (typeof value === 'number' || typeof value === 'bigint') {
    return String(value);
  }
  if (colInfo && (colInfo.dataType === 'json' || colInfo.dataType === 'jsonb')) {
    return escapePgCopyString(typeof value === 'string' ? value : JSON.stringify(value));
  }
  if (Array.isArray(value)) {
    return escapePgCopyString(formatPgArrayLiteral(value));
  }
  if (typeof value === 'object') {
    return escapePgCopyString(JSON.stringify(value));
  }
  return escapePgCopyString(String(value));
}

function formatPgArrayLiteral(arr: unknown[]): string {
  const parts = arr.map((item) => {
    if (item === null || item === undefined) return 'NULL';
    if (Array.isArray(item)) return formatPgArrayLiteral(item);
    const str = String(item);
    if (str === '' || str.toUpperCase() === 'NULL' || /[,{}"\\\s]/.test(str)) {
      return `"${str.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
    }
    return str;
  });
  return `{${parts.join(',')}}`;
}

function escapePgCopyString(str: string): string {
  let out = '';
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i];
    if (ch === '\\') out += '\\\\';
    else if (ch === '\b') out += '\\b';
    else if (ch === '\f') out += '\\f';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (ch === '\v') out += '\\v';
    else out += ch;
  }
  return out;
}

function encodeValueForJson(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (Buffer.isBuffer(value)) {
    return { __famsType: 'bytea', base64: value.toString('base64') };
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  return value;
}

async function loadLiveSchema(client: pg.PoolClient): Promise<{
  tables: Map<string, LiveTableInfo>;
  foreignKeys: ForeignKeyEdge[];
  sequences: Set<string>;
}> {
  const tablesRes = await client.query<{ table_name: string }>(`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
    ORDER BY table_name ASC
  `);

  const tables = new Map<string, LiveTableInfo>();
  for (const row of tablesRes.rows) {
    tables.set(row.table_name, {
      name: row.table_name,
      columns: new Map(),
      columnOrder: [],
      primaryKey: [],
    });
  }

  const colsRes = await client.query<{
    table_name: string;
    column_name: string;
    data_type: string;
    udt_name: string;
    is_nullable: 'YES' | 'NO';
  }>(`
    SELECT table_name, column_name, data_type, udt_name, is_nullable
    FROM information_schema.columns
    WHERE table_schema = 'public'
    ORDER BY table_name ASC, ordinal_position ASC
  `);

  for (const row of colsRes.rows) {
    const info = tables.get(row.table_name);
    if (!info) continue;
    info.columns.set(row.column_name, {
      name: row.column_name,
      dataType: row.data_type,
      udtName: row.udt_name,
      isNullable: row.is_nullable === 'YES',
    });
    info.columnOrder.push(row.column_name);
  }

  const pkRes = await client.query<{ table_name: string; column_name: string }>(`
    SELECT tc.table_name, kcu.column_name
    FROM information_schema.table_constraints tc
    JOIN information_schema.key_column_usage kcu
      ON tc.constraint_name = kcu.constraint_name
     AND tc.table_schema = kcu.table_schema
    WHERE tc.table_schema = 'public'
      AND tc.constraint_type = 'PRIMARY KEY'
    ORDER BY tc.table_name ASC, kcu.ordinal_position ASC
  `);

  for (const row of pkRes.rows) {
    const info = tables.get(row.table_name);
    if (info) info.primaryKey.push(row.column_name);
  }

  const fkRes = await client.query<{
    constraint_name: string;
    child_table: string;
    parent_table: string;
    child_columns: string[];
    parent_columns: string[];
  }>(`
    SELECT
      con.conname AS constraint_name,
      child_cls.relname AS child_table,
      parent_cls.relname AS parent_table,
      ARRAY(
        SELECT att.attname
        FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = k.attnum
        ORDER BY k.ord
      ) AS child_columns,
      ARRAY(
        SELECT att.attname
        FROM unnest(con.confkey) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_attribute att ON att.attrelid = con.confrelid AND att.attnum = k.attnum
        ORDER BY k.ord
      ) AS parent_columns
    FROM pg_constraint con
    JOIN pg_class child_cls ON child_cls.oid = con.conrelid
    JOIN pg_namespace child_ns ON child_ns.oid = child_cls.relnamespace
    JOIN pg_class parent_cls ON parent_cls.oid = con.confrelid
    JOIN pg_namespace parent_ns ON parent_ns.oid = parent_cls.relnamespace
    WHERE con.contype = 'f'
      AND child_ns.nspname = 'public'
      AND parent_ns.nspname = 'public'
    ORDER BY child_cls.relname ASC, con.conname ASC
  `);

  const foreignKeys: ForeignKeyEdge[] = fkRes.rows.map((row) => ({
    constraintName: row.constraint_name,
    childTable: row.child_table,
    parentTable: row.parent_table,
    childColumns: row.child_columns,
    parentColumns: row.parent_columns,
  }));

  const seqRes = await client.query<{ sequencename: string }>(`
    SELECT sequencename
    FROM pg_sequences
    WHERE schemaname = 'public'
    ORDER BY sequencename ASC
  `);

  const sequences = new Set(seqRes.rows.map((r) => r.sequencename));
  return { tables, foreignKeys, sequences };
}

export async function createBackupBuffer(
  pool: pg.Pool,
  storageDir: string,
): Promise<{
  buffer: Buffer;
  tableCount: number;
  totalRowCount: number;
  storageFileCount: number;
  createdAt: string;
}> {
  const client = await pool.connect();
  const createdAt = new Date().toISOString();

  try {
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const schema = await loadLiveSchema(client);

    const jsonTables: SerializedJsonBackup['tables'] = {};
    const sqlLines: string[] = [
      `-- FAMS PostgreSQL Data Snapshot`,
      `-- Created at: ${createdAt}`,
      `-- Format: COPY data snapshot (compatible with FAMS Admin restore & psql)`,
      '',
    ];

    let totalRowCount = 0;

    for (const tableName of schema.tables.keys()) {
      const tableInfo = schema.tables.get(tableName)!;
      const colList = tableInfo.columnOrder;
      const selectCols = colList.map(quoteIdent).join(', ');
      const rowsRes = await client.query<Record<string, unknown>>(
        `SELECT ${selectCols} FROM "public".${quoteIdent(tableName)}`,
      );

      const jsonRows = rowsRes.rows.map((row) => {
        const out: Record<string, unknown> = {};
        for (const col of colList) {
          out[col] = encodeValueForJson(row[col]);
        }
        return out;
      });

      jsonTables[tableName] = {
        columns: colList,
        rows: jsonRows,
      };
      totalRowCount += jsonRows.length;

      if (colList.length > 0) {
        sqlLines.push(
          `COPY "public".${quoteIdent(tableName)} (${selectCols}) FROM stdin;`,
        );
        for (const row of rowsRes.rows) {
          sqlLines.push(
            colList
              .map((col) => escapePgCopyValue(row[col], tableInfo.columns.get(col)))
              .join('\t'),
          );
        }
        sqlLines.push('\\.');
        sqlLines.push('');
      }
    }

    const sequences: SerializedJsonBackup['sequences'] = [];
    for (const seqName of schema.sequences) {
      const seqRes = await client.query<{ last_value: string | number; is_called: boolean }>(
        `SELECT last_value, is_called FROM "public".${quoteIdent(seqName)}`,
      );
      const row = seqRes.rows[0];
      if (row) {
        const val = Number(row.last_value);
        if (Number.isSafeInteger(val)) {
          sequences.push({
            sequence: seqName,
            value: val,
            isCalled: Boolean(row.is_called),
          });
          sqlLines.push(
            `SELECT pg_catalog.setval('public.${seqName.replace(/'/g, "''")}', ${val}, ${
              row.is_called ? 'true' : 'false'
            });`,
          );
        }
      }
    }

    await client.query('COMMIT');

    const storageEntries = collectDirectoryEntries(storageDir);
    const jsonPayload: SerializedJsonBackup = {
      format: 'fams_json',
      version: 1,
      createdAt,
      tables: jsonTables,
      sequences,
    };

    const meta = {
      format: 'fams_json',
      version: 1,
      createdAt,
      tableCount: schema.tables.size,
      totalRowCount,
      storageFileCount: storageEntries.length,
      tables: Object.fromEntries(
        Object.entries(jsonTables).map(([t, d]) => [t, d.rows.length]),
      ),
    };

    const mtimeSeconds = Math.floor(Date.parse(createdAt) / 1000);
    const tarEntries: TarEntryInput[] = [
      {
        name: 'backup_meta.json',
        data: Buffer.from(JSON.stringify(meta, null, 2), 'utf8'),
        mtimeSeconds,
      },
      {
        name: 'database.json',
        data: Buffer.from(JSON.stringify(jsonPayload), 'utf8'),
        mtimeSeconds,
      },
      {
        name: 'database.sql',
        data: Buffer.from(sqlLines.join('\n') + '\n', 'utf8'),
        mtimeSeconds,
      },
      ...storageEntries,
    ];

    const buffer = createTarGzBuffer(tarEntries);
    return {
      buffer,
      tableCount: schema.tables.size,
      totalRowCount,
      storageFileCount: storageEntries.length,
      createdAt,
    };
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Ignore rollback error
    }
    throw err;
  } finally {
    client.release();
  }
}

async function saveBackupBufferToDisk(
  backupDir: string,
  buffer: Buffer,
  kind: 'manual' | 'safety',
  createdAt: string,
): Promise<{ archive: BackupArchiveDTO; backupStatus: BackupStatusDTO }> {
  if (!isBackupDirWritable(backupDir)) {
    throw new BackupReadOnlyError();
  }

  const baseDir = path.resolve(backupDir);
  let filename = generateBackupFilename(kind, new Date(createdAt));
  // Avoid collision if two backups are created within the same second
  if (fs.existsSync(path.join(baseDir, filename))) {
    const uniqueSuffix = crypto.randomBytes(2).toString('hex');
    filename = filename.replace(/\.tar\.gz$/, `_${uniqueSuffix}.tar.gz`);
  }

  const finalPath = resolveSafeBackupPath(baseDir, filename);
  if (!finalPath) {
    throw new BackupValidationError('Generated backup filename failed safety validation.');
  }
  const tmpPath = path.join(baseDir, `.${filename}.${crypto.randomBytes(4).toString('hex')}.tmp`);

  try {
    fs.writeFileSync(tmpPath, buffer, { mode: 0o600 });
    fs.renameSync(tmpPath, finalPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup error
    }
    throw err;
  }

  pruneOldArchives(baseDir, BACKUP_RETENTION_LIMIT);
  const archives = listBackupArchives(baseDir);
  const saved = archives.find((a) => a.filename === filename) ?? {
    filename,
    sizeBytes: buffer.length,
    createdAt,
    isLatest: true,
    source: kind,
  };

  try {
    writeStatusFileAtomic(baseDir, {
      status: 'ok',
      lastSuccessAt: createdAt,
      lastAttemptAt: createdAt,
      lastArchiveName: filename,
      lastArchiveSizeBytes: buffer.length,
      archiveCount: archives.length,
      lastError: null,
    });
  } catch {
    // Non-fatal
  }

  return {
    archive: saved,
    backupStatus: getBackupStatus(baseDir),
  };
}

export async function createBackupOnDisk(
  pool: pg.Pool,
  storageDir: string,
  backupDir: string,
): Promise<{
  archive: BackupArchiveDTO;
  backupStatus: BackupStatusDTO;
  tableCount: number;
  totalRowCount: number;
  storageFileCount: number;
}> {
  return withBackupLock(async () => {
    if (!isBackupDirWritable(backupDir)) {
      throw new BackupReadOnlyError();
    }
    const created = await createBackupBuffer(pool, storageDir);
    const saved = await saveBackupBufferToDisk(
      backupDir,
      created.buffer,
      'manual',
      created.createdAt,
    );
    return {
      archive: saved.archive,
      backupStatus: saved.backupStatus,
      tableCount: created.tableCount,
      totalRowCount: created.totalRowCount,
      storageFileCount: created.storageFileCount,
    };
  });
}

export function deleteBackupArchive(
  backupDir: string,
  filename: string,
): { deleted: boolean; backupStatus: BackupStatusDTO } {
  const safePath = resolveSafeBackupPath(backupDir, filename);
  if (!safePath) {
    throw new BackupValidationError('Invalid backup filename.');
  }
  if (!isBackupDirWritable(backupDir)) {
    throw new BackupReadOnlyError();
  }
  if (!fs.existsSync(safePath)) {
    return { deleted: false, backupStatus: getBackupStatus(backupDir) };
  }
  fs.unlinkSync(safePath);
  const backupStatus = syncStatusAfterChange(backupDir);
  return { deleted: true, backupStatus };
}

function parseBackupArchiveBuffer(gzipBuffer: Buffer): ParsedBackupPayload {
  let entries: TarEntryOutput[];
  try {
    entries = extractTarGzEntries(gzipBuffer);
  } catch (err) {
    throw new BackupValidationError(
      err instanceof Error ? err.message : 'Unable to read backup archive.',
    );
  }

  const byName = new Map<string, TarEntryOutput>();
  const storageEntries: TarEntryOutput[] = [];

  for (const entry of entries) {
    if (RESERVED_ARCHIVE_FILES.has(entry.name)) {
      byName.set(entry.name, entry);
    } else {
      storageEntries.push(entry);
    }
  }

  const warnings: string[] = [];

  // Prefer structured database.json (Admin UI backups)
  const jsonEntry = byName.get('database.json');
  if (jsonEntry) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonEntry.data.toString('utf8'));
    } catch {
      throw new BackupValidationError('database.json inside the backup archive is corrupted.');
    }
    if (!parsed || typeof parsed !== 'object') {
      throw new BackupValidationError('database.json has an invalid format.');
    }
    const obj = parsed as Record<string, unknown>;
    if (!obj.tables || typeof obj.tables !== 'object' || Array.isArray(obj.tables)) {
      throw new BackupValidationError('database.json is missing the "tables" map.');
    }

    const tables = new Map<string, NormalizedTableData>();
    for (const [tableName, rawTable] of Object.entries(obj.tables as Record<string, unknown>)) {
      if (!rawTable || typeof rawTable !== 'object' || Array.isArray(rawTable)) {
        throw new BackupValidationError(`Table "${tableName}" inside database.json is invalid.`);
      }
      const tbl = rawTable as Record<string, unknown>;
      const columns = Array.isArray(tbl.columns)
        ? tbl.columns.filter((c): c is string => typeof c === 'string')
        : [];
      const rows = Array.isArray(tbl.rows)
        ? tbl.rows.filter(
            (r): r is Record<string, unknown> => Boolean(r) && typeof r === 'object' && !Array.isArray(r),
          )
        : [];
      tables.set(tableName, { columns, rows });
    }

    const sequences: ParsedBackupPayload['sequences'] = [];
    if (Array.isArray(obj.sequences)) {
      for (const s of obj.sequences) {
        if (!s || typeof s !== 'object') continue;
        const so = s as Record<string, unknown>;
        if (typeof so.sequence === 'string' && typeof so.value === 'number' && Number.isSafeInteger(so.value)) {
          sequences.push({
            sequence: so.sequence,
            value: so.value,
            isCalled: Boolean(so.isCalled),
          });
        }
      }
    }

    const aiProviders = tables.get('ai_providers');
    if (aiProviders && aiProviders.rows.length > 0) {
      warnings.push(
        'Encrypted AI provider API keys are included, but AI_SECRET_KEY lives in .env and must match to decrypt them.',
      );
    }

    return {
      format: 'fams_json',
      createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : null,
      tables,
      sequences,
      storageEntries,
      warnings,
    };
  }

  // Fallback: scheduled backup container's pg_dump plain SQL (`database.sql`)
  const sqlEntry = byName.get('database.sql');
  if (sqlEntry) {
    let parsedSql;
    try {
      parsedSql = parsePgDumpSql(sqlEntry.data.toString('utf8'));
    } catch (err) {
      throw new BackupValidationError(
        err instanceof Error ? err.message : 'Unable to parse database.sql inside backup archive.',
      );
    }

    const tables = new Map<string, NormalizedTableData>();
    for (const block of parsedSql.copyBlocks) {
      const existing = tables.get(block.table) ?? { columns: [...block.columns], rows: [] };
      if (existing.columns.length === 0) existing.columns = [...block.columns];
      for (const rawRow of block.rows) {
        const record: Record<string, unknown> = {};
        for (let i = 0; i < block.columns.length; i += 1) {
          record[block.columns[i]] = rawRow[i] ?? null;
        }
        existing.rows.push(record);
      }
      tables.set(block.table, existing);
    }

    for (const ins of parsedSql.inserts) {
      const existing = tables.get(ins.table) ?? { columns: [...ins.columns], rows: [] };
      const record: Record<string, unknown> = {};
      for (let i = 0; i < ins.columns.length; i += 1) {
        record[ins.columns[i]] = ins.values[i] ?? null;
      }
      existing.rows.push(record);
      tables.set(ins.table, existing);
    }

    if (tables.size === 0) {
      throw new BackupValidationError('database.sql did not contain any recognizable table data.');
    }

    warnings.push(
      'Detected a scheduled pg_dump SQL archive. Data rows will be restored cleanly into existing tables.',
    );

    const aiProviders = tables.get('ai_providers');
    if (aiProviders && aiProviders.rows.length > 0) {
      warnings.push(
        'Encrypted AI provider API keys are included, but AI_SECRET_KEY lives in .env and must match to decrypt them.',
      );
    }

    return {
      format: 'pg_dump_sql',
      createdAt: null,
      tables,
      sequences: parsedSql.sequences,
      storageEntries,
      warnings,
    };
  }

  throw new BackupValidationError(
    'Archive does not contain a FAMS database backup (missing database.json or database.sql).',
  );
}

function summarizePayload(payload: ParsedBackupPayload): BackupInspectResultDTO {
  const tableStats: BackupTableStatDTO[] = [];
  let totalRowCount = 0;
  for (const [table, data] of payload.tables.entries()) {
    tableStats.push({ table, rowCount: data.rows.length });
    totalRowCount += data.rows.length;
  }
  tableStats.sort((a, b) => a.table.localeCompare(b.table));

  let storageTotalBytes = 0;
  for (const entry of payload.storageEntries) {
    storageTotalBytes += entry.size;
  }

  return {
    format: payload.format,
    createdAt: payload.createdAt,
    tableCount: tableStats.length,
    totalRowCount,
    tables: tableStats,
    storageFileCount: payload.storageEntries.length,
    storageTotalBytes,
    sequenceCount: payload.sequences.length,
    warnings: [...payload.warnings],
  };
}

export function inspectBackupBuffer(gzipBuffer: Buffer): BackupInspectResultDTO {
  const payload = parseBackupArchiveBuffer(gzipBuffer);
  return summarizePayload(payload);
}

export function inspectBackupFile(backupDir: string, filename: string): BackupInspectResultDTO {
  const safePath = resolveSafeBackupPath(backupDir, filename);
  if (!safePath || !fs.existsSync(safePath)) {
    throw new BackupValidationError('Backup archive not found.');
  }
  const buffer = fs.readFileSync(safePath);
  return inspectBackupBuffer(buffer);
}

function coerceValueForPgColumn(value: unknown, colInfo: LiveColumnInfo): unknown {
  if (value === null || value === undefined) return null;

  if (colInfo.dataType === 'bytea') {
    if (Buffer.isBuffer(value)) return value;
    if (
      typeof value === 'object' &&
      value !== null &&
      (value as Record<string, unknown>).__famsType === 'bytea' &&
      typeof (value as Record<string, unknown>).base64 === 'string'
    ) {
      return Buffer.from((value as Record<string, unknown>).base64 as string, 'base64');
    }
    if (typeof value === 'string' && value.startsWith('\\x')) {
      return Buffer.from(value.slice(2), 'hex');
    }
    return value;
  }

  if (colInfo.dataType === 'json' || colInfo.dataType === 'jsonb') {
    if (typeof value === 'string') return value;
    return JSON.stringify(value);
  }

  if (colInfo.dataType === 'boolean') {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'string') {
      const lower = value.toLowerCase();
      if (lower === 't' || lower === 'true' || lower === '1') return true;
      if (lower === 'f' || lower === 'false' || lower === '0') return false;
    }
  }

  return value;
}

interface RestorePlan {
  orderedTables: string[];
  deferredEdges: ForeignKeyEdge[];
  selfEdges: ForeignKeyEdge[];
}

function buildRestoreOrder(
  targetTables: Set<string>,
  foreignKeys: ForeignKeyEdge[],
  liveTables: Map<string, LiveTableInfo>,
): RestorePlan {
  const activeEdges: ForeignKeyEdge[] = [];
  const selfEdges: ForeignKeyEdge[] = [];

  for (const fk of foreignKeys) {
    if (!targetTables.has(fk.childTable) || !targetTables.has(fk.parentTable)) continue;
    if (fk.childTable === fk.parentTable) {
      selfEdges.push(fk);
    } else {
      activeEdges.push(fk);
    }
  }

  const remainingEdges = [...activeEdges];
  const deferredEdges: ForeignKeyEdge[] = [];
  const ordered: string[] = [];
  const placed = new Set<string>();
  const remainingNodes = new Set(targetTables);

  while (remainingNodes.size > 0) {
    // Find tables with zero unplaced parent dependencies
    const ready: string[] = [];
    for (const table of remainingNodes) {
      const hasUnplacedParent = remainingEdges.some(
        (e) => e.childTable === table && !placed.has(e.parentTable),
      );
      if (!hasUnplacedParent) {
        ready.push(table);
      }
    }

    if (ready.length > 0) {
      ready.sort();
      for (const table of ready) {
        ordered.push(table);
        placed.add(table);
        remainingNodes.delete(table);
      }
      continue;
    }

    // Cycle detected — defer one nullable edge involving remaining nodes
    const breakIdx = remainingEdges.findIndex((edge) => {
      if (!remainingNodes.has(edge.childTable) || !remainingNodes.has(edge.parentTable)) {
        return false;
      }
      const tblInfo = liveTables.get(edge.childTable);
      if (!tblInfo) return false;
      return edge.childColumns.every((colName) => tblInfo.columns.get(colName)?.isNullable === true);
    });

    if (breakIdx === -1) {
      throw new BackupValidationError(
        'Database foreign key cycle could not be broken automatically (no nullable FK column found).',
      );
    }

    const [broken] = remainingEdges.splice(breakIdx, 1);
    deferredEdges.push(broken);
  }

  return { orderedTables: ordered, deferredEdges, selfEdges };
}

function stageStorageRestore(
  storageDir: string,
  entries: TarEntryOutput[],
): { stageDir: string; backupPrevDir: string; tempId: string } {
  const baseDir = path.resolve(storageDir);
  if (!fs.existsSync(baseDir)) {
    fs.mkdirSync(baseDir, { recursive: true });
  }
  const tempId = crypto.randomBytes(6).toString('hex');
  const stageDir = path.join(baseDir, `.restore-stage-${tempId}`);
  const backupPrevDir = path.join(baseDir, `.restore-prev-${tempId}`);
  fs.mkdirSync(stageDir, { recursive: true, mode: 0o700 });

  for (const entry of entries) {
    const cleanRel = sanitizeArchiveEntryPath(entry.name);
    if (!cleanRel) continue;
    const dest = path.resolve(stageDir, cleanRel);
    if (!dest.startsWith(stageDir + path.sep)) {
      throw new BackupValidationError(`Refusing to extract unsafe storage path: ${entry.name}`);
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
    fs.writeFileSync(dest, entry.data, { mode: 0o600 });
  }

  return { stageDir, backupPrevDir, tempId };
}

function swapStagedStorageIntoPlace(
  storageDir: string,
  stageDir: string,
  backupPrevDir: string,
): void {
  const baseDir = path.resolve(storageDir);
  fs.mkdirSync(backupPrevDir, { recursive: true, mode: 0o700 });

  const movedOld: string[] = [];
  const movedNew: string[] = [];

  try {
    // 1. Move existing non-hidden top-level entries aside
    const currentItems = fs.readdirSync(baseDir, { withFileTypes: true });
    for (const item of currentItems) {
      if (item.name.startsWith('.')) continue;
      const src = path.join(baseDir, item.name);
      const dst = path.join(backupPrevDir, item.name);
      fs.renameSync(src, dst);
      movedOld.push(item.name);
    }

    // 2. Move staged entries into baseDir
    const newItems = fs.readdirSync(stageDir, { withFileTypes: true });
    for (const item of newItems) {
      const src = path.join(stageDir, item.name);
      const dst = path.join(baseDir, item.name);
      fs.renameSync(src, dst);
      movedNew.push(item.name);
    }

    // 3. Remove previous snapshot & empty stage dir
    fs.rmSync(backupPrevDir, { recursive: true, force: true });
    fs.rmSync(stageDir, { recursive: true, force: true });
  } catch (err) {
    // Best-effort rollback of filesystem swap
    for (const name of movedNew) {
      try {
        fs.rmSync(path.join(baseDir, name), { recursive: true, force: true });
      } catch {
        // Ignore rollback failure
      }
    }
    for (const name of movedOld) {
      try {
        fs.renameSync(path.join(backupPrevDir, name), path.join(baseDir, name));
      } catch {
        // Ignore rollback failure
      }
    }
    throw err;
  }
}

export async function restoreBackupBuffer(params: {
  pool: pg.Pool;
  storageDir: string;
  backupDir: string;
  gzipBuffer: Buffer;
  createSafetyBackup?: boolean;
  keepCurrentSession?: boolean;
  currentSessionId?: string | null;
}): Promise<BackupRestoreResultDTO> {
  const {
    pool,
    storageDir,
    backupDir,
    gzipBuffer,
    createSafetyBackup = true,
    keepCurrentSession = true,
    currentSessionId = null,
  } = params;

  return withBackupLock(async () => {
    const payload = parseBackupArchiveBuffer(gzipBuffer);
    const warnings = [...payload.warnings];

    // Optional pre-restore safety backup
    let safetyBackupFilename: string | null = null;
    if (createSafetyBackup) {
      if (isBackupDirWritable(backupDir)) {
        const safety = await createBackupBuffer(pool, storageDir);
        const saved = await saveBackupBufferToDisk(
          backupDir,
          safety.buffer,
          'safety',
          safety.createdAt,
        );
        safetyBackupFilename = saved.archive.filename;
      } else {
        warnings.push(
          'Pre-restore safety backup was skipped because /app/backups is mounted read-only.',
        );
      }
    }

    // Stage storage files BEFORE touching the database
    let staged: { stageDir: string; backupPrevDir: string; tempId: string } | null = null;
    if (payload.storageEntries.length > 0 || payload.format === 'fams_json') {
      staged = stageStorageRestore(storageDir, payload.storageEntries);
    }

    const client = await pool.connect();
    let committed = false;
    let tablesRestored = 0;
    let rowsRestored = 0;
    let sequencesUpdated = 0;
    let preservedCurrentSession = false;

    try {
      await client.query('BEGIN');
      const schema = await loadLiveSchema(client);

      // Capture active admin session row before truncating so they stay logged in if user still exists
      let capturedSessionRow: Record<string, unknown> | null = null;
      if (keepCurrentSession && currentSessionId && schema.tables.has('sessions')) {
        const sesRes = await client.query<Record<string, unknown>>(
          'SELECT * FROM "public"."sessions" WHERE id = $1 LIMIT 1',
          [currentSessionId],
        );
        if (sesRes.rows[0]) {
          capturedSessionRow = sesRes.rows[0];
        }
      }

      // Match archive tables against live PostgreSQL public tables
      const matchedTables = new Set<string>();
      for (const tableName of payload.tables.keys()) {
        if (schema.tables.has(tableName)) {
          matchedTables.add(tableName);
        } else {
          warnings.push(`Skipped unknown table "${tableName}" (not present in current schema).`);
        }
      }

      if (matchedTables.size === 0) {
        throw new BackupValidationError('None of the tables in this backup match the current database schema.');
      }

      // Preserve schema_migrations if the archive omitted it
      const tablesToTruncate = new Set<string>(matchedTables);
      if (!tablesToTruncate.has('schema_migrations') && schema.tables.has('schema_migrations')) {
        warnings.push('Preserved existing schema_migrations history.');
      }

      const plan = buildRestoreOrder(tablesToTruncate, schema.foreignKeys, schema.tables);

      // Map of table -> deferred nullable FK column names to set NULL on insert and UPDATE afterward
      const deferredColsByTable = new Map<string, Set<string>>();
      for (const edge of plan.deferredEdges) {
        let set = deferredColsByTable.get(edge.childTable);
        if (!set) {
          set = new Set();
          deferredColsByTable.set(edge.childTable, set);
        }
        for (const col of edge.childColumns) set.add(col);
      }

      // Truncate all matched tables together inside the transaction (no superuser required)
      const truncateList = Array.from(tablesToTruncate)
        .map((t) => `"public".${quoteIdent(t)}`)
        .join(', ');
      await client.query(`TRUNCATE TABLE ${truncateList} CASCADE`);

      const deferredUpdates: Array<{
        table: string;
        pkColumns: string[];
        pkValues: unknown[];
        colValues: Array<{ col: string; value: unknown }>;
      }> = [];

      const batchInsert = async (
        tableName: string,
        columns: string[],
        rows: Array<Record<string, unknown>>,
        tableInfo: LiveTableInfo,
      ) => {
        if (rows.length === 0 || columns.length === 0) return;
        const maxRowsPerBatch = Math.max(1, Math.min(200, Math.floor(60000 / columns.length)));
        const colListSql = columns.map(quoteIdent).join(', ');
        for (let start = 0; start < rows.length; start += maxRowsPerBatch) {
          const slice = rows.slice(start, start + maxRowsPerBatch);
          const paramsArr: unknown[] = [];
          const rowPlaceholders: string[] = [];
          let p = 1;
          for (const row of slice) {
            const ph: string[] = [];
            for (const col of columns) {
              const colInfo = tableInfo.columns.get(col)!;
              paramsArr.push(coerceValueForPgColumn(row[col], colInfo));
              ph.push(`$${p++}`);
            }
            rowPlaceholders.push(`(${ph.join(', ')})`);
          }
          await client.query(
            `INSERT INTO "public".${quoteIdent(tableName)} (${colListSql}) VALUES ${rowPlaceholders.join(', ')}`,
            paramsArr,
          );
        }
      };

      for (const tableName of plan.orderedTables) {
        const archiveTable = payload.tables.get(tableName);
        const tableInfo = schema.tables.get(tableName);
        if (!archiveTable || !tableInfo) continue;

        const validColumns = archiveTable.columns.filter((c) => tableInfo.columns.has(c));
        if (validColumns.length === 0) continue;

        const deferredCols = deferredColsByTable.get(tableName);
        const selfEdgesForTable = plan.selfEdges.filter((e) => e.childTable === tableName);

        // Prepare rows (nulling deferred FK columns for cycle breaking)
        const preparedRows = archiveTable.rows.map((row) => {
          const next: Record<string, unknown> = {};
          const pendingCols: Array<{ col: string; value: unknown }> = [];
          for (const col of validColumns) {
            if (deferredCols && deferredCols.has(col) && row[col] !== null && row[col] !== undefined) {
              pendingCols.push({ col, value: row[col] });
              next[col] = null;
            } else {
              next[col] = row[col];
            }
          }
          if (pendingCols.length > 0 && tableInfo.primaryKey.length > 0) {
            deferredUpdates.push({
              table: tableName,
              pkColumns: tableInfo.primaryKey,
              pkValues: tableInfo.primaryKey.map((pk) =>
                coerceValueForPgColumn(row[pk], tableInfo.columns.get(pk)!),
              ),
              colValues: pendingCols,
            });
          }
          return next;
        });

        // Handle self-referencing FKs (e.g., result_comments.parent_comment_id)
        if (
          selfEdgesForTable.length === 1 &&
          selfEdgesForTable[0].childColumns.length === 1 &&
          selfEdgesForTable[0].parentColumns.length === 1
        ) {
          const childCol = selfEdgesForTable[0].childColumns[0];
          const parentCol = selfEdgesForTable[0].parentColumns[0];
          if (validColumns.includes(childCol) && validColumns.includes(parentCol)) {
            const insertedKeys = new Set<string>();
            let pending = [...preparedRows];
            while (pending.length > 0) {
              const ready: Array<Record<string, unknown>> = [];
              const nextPending: Array<Record<string, unknown>> = [];
              for (const row of pending) {
                const refVal = row[childCol];
                if (refVal === null || refVal === undefined || insertedKeys.has(String(refVal))) {
                  ready.push(row);
                } else {
                  nextPending.push(row);
                }
              }
              if (ready.length === 0) {
                // Break any self-referential cycle / orphan safely
                for (const row of nextPending) {
                  const refVal = row[childCol];
                  if (tableInfo.primaryKey.length > 0 && tableInfo.columns.get(childCol)?.isNullable) {
                    deferredUpdates.push({
                      table: tableName,
                      pkColumns: tableInfo.primaryKey,
                      pkValues: tableInfo.primaryKey.map((pk) =>
                        coerceValueForPgColumn(row[pk], tableInfo.columns.get(pk)!),
                      ),
                      colValues: [{ col: childCol, value: refVal }],
                    });
                    ready.push({ ...row, [childCol]: null });
                  } else {
                    ready.push(row);
                  }
                }
                pending = [];
              } else {
                pending = nextPending;
              }
              await batchInsert(tableName, validColumns, ready, tableInfo);
              for (const r of ready) {
                if (r[parentCol] !== null && r[parentCol] !== undefined) {
                  insertedKeys.add(String(r[parentCol]));
                }
              }
            }
          } else {
            await batchInsert(tableName, validColumns, preparedRows, tableInfo);
          }
        } else {
          await batchInsert(tableName, validColumns, preparedRows, tableInfo);
        }

        tablesRestored += 1;
        rowsRestored += archiveTable.rows.length;
      }

      // Restore deferred cycle-breaking FK columns now that all referenced rows exist
      for (const upd of deferredUpdates) {
        const tableInfo = schema.tables.get(upd.table);
        if (!tableInfo) continue;
        const setParts: string[] = [];
        const paramsArr: unknown[] = [];
        let p = 1;
        for (const cv of upd.colValues) {
          const colInfo = tableInfo.columns.get(cv.col);
          if (!colInfo) continue;
          setParts.push(`${quoteIdent(cv.col)} = $${p++}`);
          paramsArr.push(coerceValueForPgColumn(cv.value, colInfo));
        }
        if (setParts.length === 0) continue;
        const whereParts = upd.pkColumns.map((pk, idx) => {
          paramsArr.push(upd.pkValues[idx]);
          return `${quoteIdent(pk)} = $${p++}`;
        });
        await client.query(
          `UPDATE "public".${quoteIdent(upd.table)} SET ${setParts.join(', ')} WHERE ${whereParts.join(' AND ')}`,
          paramsArr,
        );
      }

      // Restore sequences against live pg_sequences allowlist
      for (const seq of payload.sequences) {
        if (!schema.sequences.has(seq.sequence)) continue;
        await client.query(`SELECT pg_catalog.setval($1::regclass, $2, $3)`, [
          `public.${quoteIdent(seq.sequence)}`,
          seq.value,
          seq.isCalled,
        ]);
        sequencesUpdated += 1;
      }

      // Preserve the current admin session if requested and the account still exists & is active
      if (capturedSessionRow && schema.tables.has('sessions') && schema.tables.has('users')) {
        const userId = capturedSessionRow.user_id;
        if (typeof userId === 'string') {
          const userCheck = await client.query<{ is_active: boolean }>(
            'SELECT is_active FROM "public"."users" WHERE id = $1 LIMIT 1',
            [userId],
          );
          if (userCheck.rows[0]?.is_active) {
            const sesInfo = schema.tables.get('sessions')!;
            const cols = sesInfo.columnOrder.filter((c) => c in capturedSessionRow!);
            const colSql = cols.map(quoteIdent).join(', ');
            const ph = cols.map((_, idx) => `$${idx + 1}`).join(', ');
            const vals = cols.map((c) =>
              coerceValueForPgColumn(capturedSessionRow![c], sesInfo.columns.get(c)!),
            );
            await client.query(
              `INSERT INTO "public"."sessions" (${colSql}) VALUES (${ph}) ON CONFLICT (id) DO NOTHING`,
              vals,
            );
            preservedCurrentSession = true;
          }
        }
      }

      await client.query('COMMIT');
      committed = true;
    } catch (err) {
      if (!committed) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // Ignore rollback failure
        }
      }
      if (staged) {
        fs.rmSync(staged.stageDir, { recursive: true, force: true });
        fs.rmSync(staged.backupPrevDir, { recursive: true, force: true });
      }
      throw err;
    } finally {
      client.release();
    }

    // Swap staged storage files into place after DB commit succeeds
    if (staged) {
      swapStagedStorageIntoPlace(storageDir, staged.stageDir, staged.backupPrevDir);
    }

    if (isBackupDirWritable(backupDir)) {
      syncStatusAfterChange(backupDir);
    }

    return {
      format: payload.format,
      tablesRestored,
      rowsRestored,
      sequencesUpdated,
      storageFilesRestored: payload.storageEntries.length,
      safetyBackupFilename,
      preservedCurrentSession,
      warnings,
    };
  });
}

export async function restoreBackupFile(params: {
  pool: pg.Pool;
  storageDir: string;
  backupDir: string;
  filename: string;
  createSafetyBackup?: boolean;
  keepCurrentSession?: boolean;
  currentSessionId?: string | null;
}): Promise<BackupRestoreResultDTO> {
  const safePath = resolveSafeBackupPath(params.backupDir, params.filename);
  if (!safePath || !fs.existsSync(safePath)) {
    throw new BackupValidationError('Backup archive not found.');
  }
  const gzipBuffer = fs.readFileSync(safePath);
  return restoreBackupBuffer({
    pool: params.pool,
    storageDir: params.storageDir,
    backupDir: params.backupDir,
    gzipBuffer,
    createSafetyBackup: params.createSafetyBackup,
    keepCurrentSession: params.keepCurrentSession,
    currentSessionId: params.currentSessionId,
  });
}

export function selectTablesToTruncateForReset(allPublicTables: ReadonlyArray<string>): string[] {
  return allPublicTables.filter((t) => t !== 'schema_migrations').sort();
}

function sanitizeNullableCreator(
  rows: Array<Record<string, unknown>>,
  column: string,
  allowedUserIds: Set<string>,
): Array<Record<string, unknown>> {
  return rows.map((row) => {
    const val = row[column];
    if (typeof val === 'string' && !allowedUserIds.has(val)) {
      return { ...row, [column]: null };
    }
    return row;
  });
}

async function insertCapturedRows(
  client: pg.PoolClient,
  tableName: string,
  rows: Array<Record<string, unknown>>,
  tableInfo: LiveTableInfo | undefined,
): Promise<void> {
  if (!tableInfo || rows.length === 0) return;
  const cols = tableInfo.columnOrder.filter((c) => c in rows[0]);
  if (cols.length === 0) return;
  const colSql = cols.map(quoteIdent).join(', ');
  for (const row of rows) {
    const ph = cols.map((_, idx) => `$${idx + 1}`).join(', ');
    const vals = cols.map((col) => coerceValueForPgColumn(row[col], tableInfo.columns.get(col)!));
    await client.query(
      `INSERT INTO "public".${quoteIdent(tableName)} (${colSql}) VALUES (${ph}) ON CONFLICT DO NOTHING`,
      vals,
    );
  }
}

export async function resetSystemData(params: {
  pool: pg.Pool;
  storageDir: string;
  backupDir: string;
  currentAdminUserId: string;
  currentSessionId: string | null;
  keepAiProviders?: boolean;
  keepGradingScales?: boolean;
}): Promise<SystemResetResultDTO> {
  const {
    pool,
    storageDir,
    backupDir,
    currentAdminUserId,
    currentSessionId,
    keepAiProviders = true,
    keepGradingScales = true,
  } = params;

  return withBackupLock(async () => {
    if (!isBackupDirWritable(backupDir)) {
      throw new BackupReadOnlyError(
        'Cannot reset system database: backup directory is read-only or unavailable, so a mandatory safety backup cannot be created first.',
      );
    }

    const safety = await createBackupBuffer(pool, storageDir);
    const saved = await saveBackupBufferToDisk(
      backupDir,
      safety.buffer,
      'safety',
      safety.createdAt,
    );
    const safetyBackupFilename = saved.archive.filename;

    const storageFilesRemoved = collectDirectoryEntries(storageDir).length;
    const stagedEmpty = stageStorageRestore(storageDir, []);

    const client = await pool.connect();
    let committed = false;
    let preservedAdminCount = 0;
    let preservedCurrentSession = false;
    let tablesCleared = 0;

    try {
      await client.query('BEGIN');
      const schema = await loadLiveSchema(client);

      // 1. Capture admin users (and ensure the acting admin exists)
      const adminUsersRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM "public"."users" WHERE role = 'admin'`,
      );
      const adminUsers = adminUsersRes.rows;
      if (!adminUsers.some((u) => u.id === currentAdminUserId)) {
        throw new BackupValidationError('Current administrator account could not be verified for preservation.');
      }
      const adminUserIds = new Set(
        adminUsers
          .map((u) => u.id)
          .filter((id): id is string => typeof id === 'string'),
      );

      // 2. Capture active admin session so admin stays signed in
      let capturedSessionRow: Record<string, unknown> | null = null;
      if (currentSessionId && schema.tables.has('sessions')) {
        const sesRes = await client.query<Record<string, unknown>>(
          `SELECT * FROM "public"."sessions" WHERE id = $1 AND user_id = $2 LIMIT 1`,
          [currentSessionId, currentAdminUserId],
        );
        capturedSessionRow = sesRes.rows[0] ?? null;
      }

      // 3. Optionally capture AI providers/settings & grading scales
      let capturedAiProviders: Array<Record<string, unknown>> = [];
      let capturedAiSettings: Array<Record<string, unknown>> = [];
      if (keepAiProviders) {
        if (schema.tables.has('ai_providers')) {
          const res = await client.query<Record<string, unknown>>(
            `SELECT * FROM "public"."ai_providers"`,
          );
          capturedAiProviders = sanitizeNullableCreator(res.rows, 'created_by', adminUserIds);
        }
        if (schema.tables.has('ai_settings')) {
          const res = await client.query<Record<string, unknown>>(
            `SELECT * FROM "public"."ai_settings"`,
          );
          capturedAiSettings = sanitizeNullableCreator(res.rows, 'updated_by', adminUserIds);
        }
      }

      let capturedGradingScales: Array<Record<string, unknown>> = [];
      if (keepGradingScales && schema.tables.has('grading_scales')) {
        const res = await client.query<Record<string, unknown>>(
          `SELECT * FROM "public"."grading_scales"`,
        );
        capturedGradingScales = sanitizeNullableCreator(res.rows, 'created_by', adminUserIds);
      }

      // 4. Truncate all public tables except schema_migrations
      const tablesToTruncate = selectTablesToTruncateForReset(Array.from(schema.tables.keys()));
      tablesCleared = tablesToTruncate.length;
      if (tablesToTruncate.length > 0) {
        const truncateList = tablesToTruncate.map((t) => `"public".${quoteIdent(t)}`).join(', ');
        await client.query(`TRUNCATE TABLE ${truncateList} RESTART IDENTITY CASCADE`);
      }

      // 5. Re-insert preserved admin account(s) and current session
      await insertCapturedRows(client, 'users', adminUsers, schema.tables.get('users'));
      preservedAdminCount = adminUsers.length;

      if (capturedSessionRow) {
        await insertCapturedRows(
          client,
          'sessions',
          [capturedSessionRow],
          schema.tables.get('sessions'),
        );
        preservedCurrentSession = true;
      }

      // 6. Re-seed baseline system defaults & optional preserved configuration
      if (schema.tables.has('grading_scales')) {
        if (keepGradingScales && capturedGradingScales.length > 0) {
          await insertCapturedRows(
            client,
            'grading_scales',
            capturedGradingScales,
            schema.tables.get('grading_scales'),
          );
        } else {
          await client.query(`
            INSERT INTO grading_scales (id, name, scale_type, max_score, letter_grades, grade_points, grade_earns_credit, description)
            VALUES
              ('10000000-0000-4000-8000-000000000001', 'Scale /20', 'numeric', 20, '[]'::jsonb, '{}'::jsonb, '{}'::jsonb, 'Standard numeric scale out of 20.'),
              ('10000000-0000-4000-8000-000000000002', 'Scale /100', 'numeric', 100, '[]'::jsonb, '{}'::jsonb, '{}'::jsonb, 'Percentage numeric scale out of 100.'),
              ('10000000-0000-4000-8000-000000000003', 'Letter Grades (A-F)', 'letter', NULL, '["A+","A","A-","B+","B","B-","C+","C","C-","D+","D","F"]'::jsonb, '{}'::jsonb, '{}'::jsonb, 'Standard letter grading scale.'),
              ('10000000-0000-4000-8000-000000000004', 'UB /4.0', 'letter', 100, '["A","B+","B","C+","C","D+","D","F"]'::jsonb, '{"A":4,"B+":3.5,"B":3,"C+":2.5,"C":2,"D+":1.5,"D":1,"F":0}'::jsonb, '{"A":true,"B+":true,"B":true,"C+":true,"C":true,"D+":false,"D":false,"F":false}'::jsonb, 'University of Buea 4.0 grading scale (A=4, B+=3.5, B=3, C+=2.5, C=2, D+=1.5, D=1, F=0).')
            ON CONFLICT (name) DO NOTHING
          `);
        }
      }

      if (schema.tables.has('app_settings')) {
        await client.query(`
          INSERT INTO app_settings (key, value)
          VALUES
            ('retake_policy', '"all_attempts"'::jsonb),
            ('weak_course_threshold', '50'::jsonb),
            ('max_weekly_study_hours', '21'::jsonb)
          ON CONFLICT (key) DO NOTHING
        `);
      }

      if (schema.tables.has('league_family_goal')) {
        await client.query(`
          INSERT INTO league_family_goal (id, weekly_hours_target, reward_text)
          VALUES (1, 25, 'Family movie & treat night')
          ON CONFLICT (id) DO NOTHING
        `);
      }

      if (schema.tables.has('ai_settings')) {
        if (keepAiProviders && capturedAiSettings.length > 0) {
          await insertCapturedRows(
            client,
            'ai_settings',
            capturedAiSettings,
            schema.tables.get('ai_settings'),
          );
        } else {
          await client.query(`
            INSERT INTO ai_settings (id, daily_message_limit, env_gemini_enabled, env_gemini_model, env_gemini_priority)
            VALUES (1, 30, TRUE, 'gemini-helium', 900)
            ON CONFLICT (id) DO NOTHING
          `);
        }
      }

      if (keepAiProviders && capturedAiProviders.length > 0 && schema.tables.has('ai_providers')) {
        await insertCapturedRows(
          client,
          'ai_providers',
          capturedAiProviders,
          schema.tables.get('ai_providers'),
        );
      }

      await client.query('COMMIT');
      committed = true;
    } catch (err) {
      if (!committed) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // Ignore rollback failure
        }
      }
      fs.rmSync(stagedEmpty.stageDir, { recursive: true, force: true });
      fs.rmSync(stagedEmpty.backupPrevDir, { recursive: true, force: true });
      throw err;
    } finally {
      client.release();
    }

    swapStagedStorageIntoPlace(storageDir, stagedEmpty.stageDir, stagedEmpty.backupPrevDir);

    if (isBackupDirWritable(backupDir)) {
      syncStatusAfterChange(backupDir);
    }

    return {
      safetyBackupFilename,
      preservedAdminCount,
      preservedCurrentSession,
      tablesCleared,
      storageFilesRemoved,
      keptAiProviders: Boolean(keepAiProviders),
      keptGradingScales: Boolean(keepGradingScales),
    };
  });
}
