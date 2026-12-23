import crypto from 'node:crypto';
import type pg from 'pg';

export type AuditOutcome = 'success' | 'failure' | 'denied';

export interface AuditEventInput {
  actorUserId: string | null;
  targetUserId?: string | null;
  action: string;
  outcome: AuditOutcome;
  details?: Record<string, unknown>;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export interface AuditLogRecord {
  id: string;
  actorUserId: string | null;
  actorUsername: string | null;
  actorDisplayName: string | null;
  targetUserId: string | null;
  targetUsername: string | null;
  targetDisplayName: string | null;
  action: string;
  outcome: AuditOutcome;
  details: Record<string, unknown>;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
}

export async function recordAuditEvent(pool: pg.Pool, event: AuditEventInput): Promise<void> {
  try {
    await pool.query(
      `INSERT INTO audit_logs
         (id, actor_user_id, target_user_id, action, outcome, details, ip_address, user_agent)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)`,
      [
        crypto.randomUUID(),
        event.actorUserId,
        event.targetUserId ?? null,
        event.action,
        event.outcome,
        JSON.stringify(event.details ?? {}),
        event.ipAddress ?? null,
        event.userAgent ? event.userAgent.slice(0, 512) : null,
      ],
    );
  } catch (err) {
    console.error('Failed to record audit log:', err instanceof Error ? err.message : String(err));
  }
}

export interface ListAuditLogsParams {
  limit: number;
  offset: number;
  action?: string;
  actionPrefix?: string;
  targetUserIds?: string[];
  outcome?: AuditOutcome;
  query?: string;
}

interface AuditLogRow {
  id: string;
  actor_user_id: string | null;
  actor_username: string | null;
  actor_display_name: string | null;
  target_user_id: string | null;
  target_username: string | null;
  target_display_name: string | null;
  action: string;
  outcome: AuditOutcome;
  details: Record<string, unknown>;
  ip_address: string | null;
  user_agent: string | null;
  created_at: Date;
}

export async function listAuditLogs(
  pool: pg.Pool,
  params: ListAuditLogsParams,
): Promise<{ items: AuditLogRecord[]; total: number }> {
  const conditions: string[] = [];
  const values: unknown[] = [];

  if (params.targetUserIds) {
    if (params.targetUserIds.length === 0) {
      return { items: [], total: 0 };
    }
    values.push(params.targetUserIds);
    conditions.push(`a.target_user_id = ANY($${values.length}::uuid[])`);
  }
  if (params.actionPrefix) {
    values.push(`${params.actionPrefix}%`);
    conditions.push(`a.action LIKE $${values.length}`);
  }
  if (params.action && params.action !== 'all') {
    values.push(params.action);
    conditions.push(`a.action = $${values.length}`);
  }
  if (params.outcome) {
    values.push(params.outcome);
    conditions.push(`a.outcome = $${values.length}`);
  }
  if (params.query && params.query.trim() !== '') {
    values.push(`%${params.query.trim().toLowerCase()}%`);
    const idx = values.length;
    conditions.push(
      `(LOWER(a.action) LIKE $${idx}
        OR LOWER(COALESCE(actor.username, '')) LIKE $${idx}
        OR LOWER(COALESCE(target.username, '')) LIKE $${idx}
        OR LOWER(COALESCE(a.ip_address, '')) LIKE $${idx}
        OR LOWER(a.details::text) LIKE $${idx})`,
    );
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const countResult = await pool.query<{ total: string }>(
    `SELECT COUNT(*)::text AS total
     FROM audit_logs a
     LEFT JOIN users actor ON actor.id = a.actor_user_id
     LEFT JOIN users target ON target.id = a.target_user_id
     ${whereClause}`,
    values,
  );
  const total = Number.parseInt(countResult.rows[0]?.total ?? '0', 10);

  const listValues = [...values, params.limit, params.offset];
  const rowsResult = await pool.query<AuditLogRow>(
    `SELECT
       a.id,
       a.actor_user_id,
       actor.username AS actor_username,
       actor.display_name AS actor_display_name,
       a.target_user_id,
       target.username AS target_username,
       target.display_name AS target_display_name,
       a.action,
       a.outcome,
       a.details,
       a.ip_address,
       a.user_agent,
       a.created_at
     FROM audit_logs a
     LEFT JOIN users actor ON actor.id = a.actor_user_id
     LEFT JOIN users target ON target.id = a.target_user_id
     ${whereClause}
     ORDER BY a.created_at DESC
     LIMIT $${listValues.length - 1}
     OFFSET $${listValues.length}`,
    listValues,
  );

  return {
    total,
    items: rowsResult.rows.map((row) => ({
      id: row.id,
      actorUserId: row.actor_user_id,
      actorUsername: row.actor_username,
      actorDisplayName: row.actor_display_name,
      targetUserId: row.target_user_id,
      targetUsername: row.target_username,
      targetDisplayName: row.target_display_name,
      action: row.action,
      outcome: row.outcome,
      details: row.details ?? {},
      ipAddress: row.ip_address,
      userAgent: row.user_agent,
      createdAt: row.created_at.toISOString(),
    })),
  };
}
