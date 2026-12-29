import type { NextFunction, Request, Response } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { checkStudentViewYearState } from '../modules/academics/academicYearScope.js';

const uuidSchema = z.string().uuid();
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function extractRequestedViewYear(req: Request): string | null {
  const headerVal = req.headers['x-fams-view-year'];
  if (typeof headerVal === 'string' && headerVal.trim()) {
    return headerVal.trim();
  }
  const queryVal = req.query.viewYear;
  if (typeof queryVal === 'string' && queryVal.trim()) {
    return queryVal.trim();
  }
  return null;
}

export function createReadOnlyYearGuard(
  pool: pg.Pool,
  options: { allowPaths?: RegExp[] } = {},
) {
  return async function readOnlyYearGuard(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    if (!MUTATING_METHODS.has(req.method.toUpperCase())) {
      next();
      return;
    }

    if (options.allowPaths?.some((re) => re.test(req.path))) {
      next();
      return;
    }

    const rawViewYear = extractRequestedViewYear(req);
    if (!rawViewYear) {
      next();
      return;
    }

    try {
      const viewer = req.auth?.user;
      let targetStudentId: string | null = null;
      if (viewer?.role === 'student') {
        targetStudentId = viewer.id;
      } else {
        const candidate =
          (typeof req.params?.studentId === 'string' && req.params.studentId) ||
          (typeof req.query?.studentId === 'string' && req.query.studentId) ||
          (typeof (req.body as { studentId?: unknown } | undefined)?.studentId === 'string'
            ? String((req.body as { studentId?: unknown }).studentId)
            : '');
        if (uuidSchema.safeParse(candidate).success) {
          targetStudentId = candidate;
        }
      }

      const check = await checkStudentViewYearState(pool, targetStudentId, rawViewYear);
      if (check.isPast && check.normalizedViewYear) {
        res.status(403).json({
          code: 'PAST_YEAR_READ_ONLY',
          error: `Viewing ${check.normalizedViewYear} is read-only. Switch back to the current academic year (${check.currentAcademicYear}) to make changes.`,
          viewYear: check.normalizedViewYear,
          currentAcademicYear: check.currentAcademicYear,
        });
        return;
      }

      next();
    } catch (err) {
      next(err);
    }
  };
}
