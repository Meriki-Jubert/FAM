import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { NextFunction, Request, Response } from 'express';
import type pg from 'pg';
import {
  MIN_SELECTABLE_START_YEAR,
  computeBackfilledProgramLevel,
  formatAcademicYearFromStart,
  getAcademicYearForUtcMs,
  normalizeSelectableYear,
  parseAcademicYearStart,
  resolveYearDateBounds,
} from '../server/modules/academics/academicYearScope.js';
import { createReadOnlyYearGuard } from '../server/middleware/readOnlyYear.js';

describe('Part 3 Academic Year History & Past-Year Read-Only Scope', () => {
  it('normalizes selectable years from 2015/2016 onward and computes Douala bounds', () => {
    assert.equal(MIN_SELECTABLE_START_YEAR, 2015);
    assert.equal(normalizeSelectableYear('2022-2023'), '2022/2023');
    assert.equal(normalizeSelectableYear('2023/24'), '2023/2024');
    assert.equal(normalizeSelectableYear('current'), null);
    assert.equal(normalizeSelectableYear('all'), null);
    assert.equal(parseAcademicYearStart('2015/2016'), 2015);
    assert.equal(formatAcademicYearFromStart(2015), '2015/2016');

    const bounds = resolveYearDateBounds('2023/2024');
    assert.ok(bounds);
    assert.equal(bounds.academicYear, '2023/2024');
    assert.equal(bounds.startDateKey, '2023-09-01');
    assert.equal(bounds.endDateKey, '2024-08-31');
    assert.ok(bounds.endMs > bounds.startMs);

    // October 2022 belongs to 2022/2023; March 2023 also belongs to 2022/2023
    assert.equal(getAcademicYearForUtcMs(Date.UTC(2022, 9, 10, 12, 0, 0)), '2022/2023');
    assert.equal(getAcademicYearForUtcMs(Date.UTC(2023, 2, 15, 12, 0, 0)), '2022/2023');
  });

  it('backfills program level cleanly across earlier academic years with sensible floor', () => {
    assert.equal(computeBackfilledProgramLevel('Level 300', '2025/2026', '2025/2026'), 'Level 300');
    assert.equal(computeBackfilledProgramLevel('Level 300', '2025/2026', '2024/2025'), 'Level 200');
    assert.equal(computeBackfilledProgramLevel('Level 300', '2025/2026', '2023/2024'), 'Level 100');
    assert.equal(computeBackfilledProgramLevel('Level 300', '2025/2026', '2020/2021'), 'Level 100');
    assert.equal(computeBackfilledProgramLevel('300', '2025/2026', '2024/2025'), '200');
    assert.equal(computeBackfilledProgramLevel('Year 4', '2025/2026', '2023/2024'), 'Year 2');
    assert.equal(computeBackfilledProgramLevel('Masters', '2025/2026', '2024/2025'), 'Masters');
  });

  it('blocks mutations when X-Fams-View-Year is a past year while allowing GETs, allowPaths, and current-year uploads', async () => {
    const fakePool = {
      query: async () => ({ rows: [{ academic_year: '2025/2026' }] }),
    } as unknown as pg.Pool;

    const guard = createReadOnlyYearGuard(fakePool, { allowPaths: [/\/launch$/] });

    const invoke = async (opts: { method: string; path: string; headerYear?: string }) => {
      let statusCode = 200;
      let jsonBody: unknown = null;
      let nextCalled = false;

      const req = {
        method: opts.method,
        path: opts.path,
        headers: opts.headerYear ? { 'x-fams-view-year': opts.headerYear } : {},
        query: {},
        params: {},
        body: {},
        auth: {
          user: {
            id: '11111111-1111-4111-8111-111111111111',
            role: 'student',
          },
        },
      } as unknown as Request;

      const res = {
        status(code: number) {
          statusCode = code;
          return this;
        },
        json(payload: unknown) {
          jsonBody = payload;
          return this;
        },
      } as unknown as Response;

      const next: NextFunction = () => {
        nextCalled = true;
      };

      await guard(req, res, next);
      return { statusCode, jsonBody: jsonBody as Record<string, unknown> | null, nextCalled };
    };

    // 1. GET allowed even on past year
    const getPast = await invoke({ method: 'GET', path: '/courses', headerYear: '2023/2024' });
    assert.equal(getPast.nextCalled, true);

    // 2. POST rejected on past year
    const postPast = await invoke({ method: 'POST', path: '/courses', headerYear: '2023/2024' });
    assert.equal(postPast.nextCalled, false);
    assert.equal(postPast.statusCode, 403);
    assert.equal(postPast.jsonBody?.code, 'PAST_YEAR_READ_ONLY');

    // 3. POST allowed on allowPaths (e.g. tool launch preview)
    const launchPast = await invoke({
      method: 'POST',
      path: '/abc/launch',
      headerYear: '2023/2024',
    });
    assert.equal(launchPast.nextCalled, true);

    // 4. POST allowed when viewing current academic year (2025/2026) or no header
    const postCurrent = await invoke({ method: 'POST', path: '/results', headerYear: '2025/2026' });
    assert.equal(postCurrent.nextCalled, true);

    const postNoHeader = await invoke({ method: 'POST', path: '/results' });
    assert.equal(postNoHeader.nextCalled, true);
  });
});
