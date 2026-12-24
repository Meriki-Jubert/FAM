import crypto from 'node:crypto';
import type pg from 'pg';

export interface ResultCommentDTO {
  id: string;
  resultId: string;
  studentId: string;
  parentCommentId: string | null;
  authorUserId: string;
  authorUsername: string;
  authorDisplayName: string;
  authorRole: 'parent' | 'student';
  body: string;
  createdAt: string;
}

interface ResultCommentRow {
  id: string;
  result_id: string;
  student_id: string;
  parent_comment_id: string | null;
  author_user_id: string;
  author_username: string;
  author_display_name: string;
  author_role: 'parent' | 'student';
  body: string;
  created_at: Date;
}

function mapComment(row: ResultCommentRow): ResultCommentDTO {
  return {
    id: row.id,
    resultId: row.result_id,
    studentId: row.student_id,
    parentCommentId: row.parent_comment_id,
    authorUserId: row.author_user_id,
    authorUsername: row.author_username,
    authorDisplayName: row.author_display_name,
    authorRole: row.author_role,
    body: row.body,
    createdAt: row.created_at.toISOString(),
  };
}

export async function listCommentsForResult(
  pool: pg.Pool,
  resultId: string,
): Promise<ResultCommentDTO[]> {
  const res = await pool.query<ResultCommentRow>(
    `SELECT c.id, c.result_id, c.student_id, c.parent_comment_id,
            c.author_user_id, u.username AS author_username,
            u.display_name AS author_display_name, c.author_role,
            c.body, c.created_at
     FROM result_comments c
     JOIN users u ON u.id = c.author_user_id
     WHERE c.result_id = $1
     ORDER BY c.created_at ASC`,
    [resultId],
  );
  return res.rows.map(mapComment);
}

export async function getCommentById(
  pool: pg.Pool,
  commentId: string,
): Promise<{ id: string; resultId: string; studentId: string; authorRole: 'parent' | 'student' } | null> {
  const res = await pool.query<{
    id: string;
    result_id: string;
    student_id: string;
    author_role: 'parent' | 'student';
  }>(
    `SELECT id, result_id, student_id, author_role
     FROM result_comments
     WHERE id = $1
     LIMIT 1`,
    [commentId],
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    resultId: row.result_id,
    studentId: row.student_id,
    authorRole: row.author_role,
  };
}

export async function createResultComment(
  pool: pg.Pool,
  input: {
    resultId: string;
    studentId: string;
    parentCommentId: string | null;
    authorUserId: string;
    authorRole: 'parent' | 'student';
    body: string;
  },
): Promise<ResultCommentDTO> {
  const id = crypto.randomUUID();
  const cleanBody = input.body.trim();
  await pool.query(
    `INSERT INTO result_comments (
       id, result_id, student_id, parent_comment_id, author_user_id, author_role, body
     ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      id,
      input.resultId,
      input.studentId,
      input.parentCommentId,
      input.authorUserId,
      input.authorRole,
      cleanBody,
    ],
  );

  const res = await pool.query<ResultCommentRow>(
    `SELECT c.id, c.result_id, c.student_id, c.parent_comment_id,
            c.author_user_id, u.username AS author_username,
            u.display_name AS author_display_name, c.author_role,
            c.body, c.created_at
     FROM result_comments c
     JOIN users u ON u.id = c.author_user_id
     WHERE c.id = $1`,
    [id],
  );
  return mapComment(res.rows[0]);
}
