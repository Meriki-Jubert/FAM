import fs from 'node:fs';
import path from 'node:path';

export interface BackupStatusDTO {
  available: boolean;
  status: 'ok' | 'failed' | 'none';
  lastSuccessAt: string | null;
  lastAttemptAt: string | null;
  lastArchiveName: string | null;
  lastArchiveSizeBytes: number | null;
  archiveCount: number;
  retentionLimit: number;
  lastError: string | null;
}

const STATUS_FILENAME = 'last_backup.json';
export const BACKUP_RETENTION_LIMIT = 14;

export function parseBackupStatusJson(raw: string): BackupStatusDTO {
  try {
    const data = JSON.parse(raw) as Record<string, unknown>;
    const rawStatus = data.status;
    const status: BackupStatusDTO['status'] =
      rawStatus === 'ok' || rawStatus === 'failed' ? rawStatus : 'none';
    const lastSuccessAt =
      typeof data.lastSuccessAt === 'string' && data.lastSuccessAt.trim() !== ''
        ? data.lastSuccessAt.trim()
        : null;
    const lastAttemptAt =
      typeof data.lastAttemptAt === 'string' && data.lastAttemptAt.trim() !== ''
        ? data.lastAttemptAt.trim()
        : null;
    const lastArchiveName =
      typeof data.lastArchiveName === 'string' && data.lastArchiveName.trim() !== ''
        ? path.basename(data.lastArchiveName.trim())
        : null;
    const sizeRaw = Number(data.lastArchiveSizeBytes);
    const lastArchiveSizeBytes =
      Number.isFinite(sizeRaw) && sizeRaw >= 0 ? Math.floor(sizeRaw) : null;
    const countRaw = Number(data.archiveCount);
    const archiveCount = Number.isFinite(countRaw) && countRaw >= 0 ? Math.floor(countRaw) : 0;
    const lastError =
      typeof data.lastError === 'string' && data.lastError.trim() !== ''
        ? data.lastError.trim().slice(0, 300)
        : null;

    return {
      available: true,
      status,
      lastSuccessAt,
      lastAttemptAt,
      lastArchiveName,
      lastArchiveSizeBytes,
      archiveCount,
      retentionLimit: BACKUP_RETENTION_LIMIT,
      lastError,
    };
  } catch {
    return {
      available: false,
      status: 'failed',
      lastSuccessAt: null,
      lastAttemptAt: null,
      lastArchiveName: null,
      lastArchiveSizeBytes: null,
      archiveCount: 0,
      retentionLimit: BACKUP_RETENTION_LIMIT,
      lastError: 'Backup status file could not be parsed.',
    };
  }
}

export function getBackupStatus(backupDir: string): BackupStatusDTO {
  const baseDir = path.resolve(backupDir);
  const statusPath = path.resolve(baseDir, STATUS_FILENAME);

  if (!statusPath.startsWith(baseDir + path.sep)) {
    return {
      available: false,
      status: 'none',
      lastSuccessAt: null,
      lastAttemptAt: null,
      lastArchiveName: null,
      lastArchiveSizeBytes: null,
      archiveCount: 0,
      retentionLimit: BACKUP_RETENTION_LIMIT,
      lastError: null,
    };
  }

  try {
    if (!fs.existsSync(statusPath)) {
      return {
        available: false,
        status: 'none',
        lastSuccessAt: null,
        lastAttemptAt: null,
        lastArchiveName: null,
        lastArchiveSizeBytes: null,
        archiveCount: 0,
        retentionLimit: BACKUP_RETENTION_LIMIT,
        lastError: null,
      };
    }
    const raw = fs.readFileSync(statusPath, 'utf8');
    return parseBackupStatusJson(raw);
  } catch {
    return {
      available: false,
      status: 'none',
      lastSuccessAt: null,
      lastAttemptAt: null,
      lastArchiveName: null,
      lastArchiveSizeBytes: null,
      archiveCount: 0,
      retentionLimit: BACKUP_RETENTION_LIMIT,
      lastError: null,
    };
  }
}
