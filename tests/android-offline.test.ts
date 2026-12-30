import assert from 'node:assert/strict';
import test from 'node:test';
import type { NextFunction, Request, Response } from 'express';
import {
  extractBearerToken,
  isAllowedCapacitorOrigin,
  requireSameOrigin,
} from '../server/middleware/auth.ts';
import { ApiError } from '../src/lib/api.ts';
import {
  clearAllOfflineData,
  clearUserOfflineData,
  enqueueOfflineMutation,
  getCachedEntry,
  listOfflineMutations,
  setCachedEntry,
  type OfflineMutationItem,
} from '../src/lib/offlineStore.ts';
import {
  getOfflineSyncSnapshot,
  queueOfflineAction,
  setOfflineActiveUser,
  syncPendingOfflineActions,
} from '../src/lib/offlineSync.ts';
import {
  buildSandboxCspHeader,
  createToolLaunchToken,
  verifyToolLaunchToken,
} from '../server/modules/tools/toolSigning.ts';
import {
  extractFilenameFromContentDisposition,
  sanitizeNativeFilename,
} from '../src/lib/files.ts';
import { normalizeAndValidateServerUrl } from '../src/lib/platform.ts';

function makeMockRes() {
  let statusCode = 200;
  let body: unknown = null;
  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: unknown) {
      body = payload;
      return res;
    },
  } as unknown as Response;
  return {
    res,
    getStatus: () => statusCode,
    getBody: () => body,
  };
}

test('normalizeAndValidateServerUrl enforces HTTPS without credentials and strips trailing paths', () => {
  assert.deepEqual(normalizeAndValidateServerUrl('https://192.168.1.60:8443/some/path'), {
    ok: true,
    url: 'https://192.168.1.60:8443',
  });
  assert.deepEqual(normalizeAndValidateServerUrl('https://fams.example.test'), {
    ok: true,
    url: 'https://fams.example.test',
  });

  for (const invalid of [
    '',
    'http://192.168.1.60:8443',
    'javascript:alert(1)',
    'https://admin:secret@192.168.1.60:8443',
    '192.168.1.60:8443',
  ]) {
    const result = normalizeAndValidateServerUrl(invalid);
    assert.equal(result.ok, false, `Expected failure for "${invalid}"`);
  }
});

test('isAllowedCapacitorOrigin and extractBearerToken stay strictly scoped', () => {
  assert.equal(isAllowedCapacitorOrigin('https://localhost'), true);
  assert.equal(isAllowedCapacitorOrigin('capacitor://localhost'), true);
  assert.equal(isAllowedCapacitorOrigin('http://localhost'), false);
  assert.equal(isAllowedCapacitorOrigin('https://localhost.evil.test'), false);
  assert.equal(isAllowedCapacitorOrigin('https://evil.test'), false);

  const reqWithBearer = {
    headers: { authorization: 'Bearer test-session-token-123' },
  } as unknown as Request;
  assert.equal(extractBearerToken(reqWithBearer), 'test-session-token-123');

  const reqWithoutBearer = {
    headers: { authorization: 'Basic abc123' },
  } as unknown as Request;
  assert.equal(extractBearerToken(reqWithoutBearer), null);
});

test('requireSameOrigin allows Capacitor origin with Bearer/client header and blocks arbitrary cross-origin POSTs', () => {
  // 1. Arbitrary cross-origin POST must remain blocked (403)
  {
    const req = {
      method: 'POST',
      headers: {
        origin: 'https://attacker.example',
        host: '192.168.1.60:8443',
      },
    } as unknown as Request;
    const mock = makeMockRes();
    let called = false;
    requireSameOrigin(req, mock.res, (() => {
      called = true;
    }) as NextFunction);
    assert.equal(called, false);
    assert.equal(mock.getStatus(), 403);
  }

  // 2. Capacitor origin WITHOUT Bearer or mobile header must stay blocked (403)
  {
    const req = {
      method: 'POST',
      headers: {
        origin: 'https://localhost',
        host: '192.168.1.60:8443',
      },
    } as unknown as Request;
    const mock = makeMockRes();
    let called = false;
    requireSameOrigin(req, mock.res, (() => {
      called = true;
    }) as NextFunction);
    assert.equal(called, false);
    assert.equal(mock.getStatus(), 403);
  }

  // 3. Capacitor origin WITH Bearer token passes
  {
    const req = {
      method: 'POST',
      headers: {
        origin: 'https://localhost',
        host: '192.168.1.60:8443',
        authorization: 'Bearer fake-mobile-token',
      },
    } as unknown as Request;
    const mock = makeMockRes();
    let called = false;
    requireSameOrigin(req, mock.res, (() => {
      called = true;
    }) as NextFunction);
    assert.equal(called, true);
  }

  // 4. Capacitor origin WITH X-Fams-Client: capacitor (for mobile login) passes
  {
    const req = {
      method: 'POST',
      headers: {
        origin: 'capacitor://localhost',
        host: '192.168.1.60:8443',
        'x-fams-client': 'capacitor',
      },
    } as unknown as Request;
    const mock = makeMockRes();
    let called = false;
    requireSameOrigin(req, mock.res, (() => {
      called = true;
    }) as NextFunction);
    assert.equal(called, true);
  }
});

test('offlineStore isolates cache per user and year, deduplicates clientOpId, and wipes per user', async () => {
  await clearAllOfflineData();

  await setCachedEntry('fake-student-a', 'current', '/api/dashboard', { gpa: 3.4 });
  await setCachedEntry('fake-student-a', '2024/2025', '/api/dashboard', { gpa: 2.9 });
  await setCachedEntry('fake-student-b', 'current', '/api/dashboard', { gpa: 3.8 });

  const aCurrent = await getCachedEntry<{ gpa: number }>('fake-student-a', 'current', '/api/dashboard');
  const aPast = await getCachedEntry<{ gpa: number }>('fake-student-a', '2024/2025', '/api/dashboard');
  const bCurrent = await getCachedEntry<{ gpa: number }>('fake-student-b', 'current', '/api/dashboard');

  assert.equal(aCurrent?.payload.gpa, 3.4);
  assert.equal(aPast?.payload.gpa, 2.9);
  assert.equal(bCurrent?.payload.gpa, 3.8);

  const op: OfflineMutationItem = {
    id: 'op-dup-1',
    clientOpId: 'op-dup-1',
    userId: 'fake-student-a',
    kind: 'planner_item_action',
    label: 'Accept block',
    payload: { itemId: 'item-1', action: 'accept' },
    createdAt: '2026-01-01T10:00:00.000Z',
    attempts: 0,
    status: 'pending',
    lastError: null,
  };
  await enqueueOfflineMutation(op);
  await enqueueOfflineMutation({ ...op, id: 'op-dup-2' }); // same clientOpId

  const listA = await listOfflineMutations('fake-student-a');
  assert.equal(listA.length, 1);

  await clearUserOfflineData('fake-student-a');
  assert.equal(await getCachedEntry('fake-student-a', 'current', '/api/dashboard'), null);
  assert.equal((await listOfflineMutations('fake-student-a')).length, 0);
  // Student B cache must remain untouched
  assert.equal(
    (await getCachedEntry<{ gpa: number }>('fake-student-b', 'current', '/api/dashboard'))?.payload.gpa,
    3.8,
  );
  await clearAllOfflineData();
});

test('syncPendingOfflineActions replays FIFO, reconciles offline focus session IDs, and marks 409 conflicts', async () => {
  await clearAllOfflineData();
  setOfflineActiveUser('fake-student-sync');

  await queueOfflineAction({
    userId: 'fake-student-sync',
    kind: 'focus_start',
    label: 'Start CSC101',
    clientOpId: 'sync-op-1',
    payload: { localSessionId: 'offline-local-1', courseCode: 'CSC101', courseName: 'Intro' },
  });
  await queueOfflineAction({
    userId: 'fake-student-sync',
    kind: 'focus_stop',
    label: 'Stop CSC101',
    clientOpId: 'sync-op-2',
    payload: { sessionId: 'offline-local-1' },
  });
  await queueOfflineAction({
    userId: 'fake-student-sync',
    kind: 'planner_item_action',
    label: 'Accept stale item',
    clientOpId: 'sync-op-3',
    payload: { itemId: 'stale-item', action: 'accept' },
  });

  const replayed: Array<{ kind: string; resolvedId?: string }> = [];
  await syncPendingOfflineActions(async (item, sessionIdMap) => {
    if (item.kind === 'focus_start') {
      sessionIdMap.set(String(item.payload.localSessionId), 'server-session-42');
      replayed.push({ kind: item.kind, resolvedId: 'server-session-42' });
      return;
    }
    if (item.kind === 'focus_stop') {
      const target = sessionIdMap.get(String(item.payload.sessionId)) ?? String(item.payload.sessionId);
      replayed.push({ kind: item.kind, resolvedId: target });
      return;
    }
    if (item.kind === 'planner_item_action') {
      throw new ApiError('Item already removed on server', 409, 'CONFLICT');
    }
  });

  assert.deepEqual(replayed, [
    { kind: 'focus_start', resolvedId: 'server-session-42' },
    { kind: 'focus_stop', resolvedId: 'server-session-42' },
  ]);

  const remaining = await listOfflineMutations('fake-student-sync');
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0]?.status, 'conflict');
  assert.equal(getOfflineSyncSnapshot().failedCount, 1);

  setOfflineActiveUser(null);
  await clearAllOfflineData();
});

test('extractFilenameFromContentDisposition and sanitizeNativeFilename handle server headers safely', () => {
  assert.equal(
    extractFilenameFromContentDisposition('attachment; filename="semester-1-result.pdf"'),
    'semester-1-result.pdf',
  );
  assert.equal(
    extractFilenameFromContentDisposition("attachment; filename*=UTF-8''My%20Result%20Slip.pdf"),
    'My Result Slip.pdf',
  );
  assert.equal(extractFilenameFromContentDisposition('inline'), null);
  assert.equal(extractFilenameFromContentDisposition(null), null);

  assert.equal(sanitizeNativeFilename('../../etc/passwd', 'fallback.pdf'), 'passwd');
  assert.equal(sanitizeNativeFilename('CS101: Result (2025).pdf', 'fallback.pdf'), 'CS101- Result -2025-.pdf');
  assert.equal(sanitizeNativeFilename('   ', 'result.pdf'), 'result.pdf');
});

test('sandbox tool tokens keep web frame-ancestors strict and pin Capacitor framing to exact app origins', () => {
  const secret = Buffer.from('0123456789abcdef0123456789abcdef', 'utf8');
  const now = 1_700_000_000_000;
  const prefix = 'https://192.168.1.60:8443/sandbox/t/tok/';

  const webLaunch = createToolLaunchToken(
    { toolId: 'tool-1', versionId: 'ver-1', userId: 'usr-1' },
    { secret, ttlSeconds: 60, nowMs: now },
  );
  const webVerified = verifyToolLaunchToken(webLaunch.token, { secret, nowMs: now + 1000 });
  assert.equal(webVerified.ok, true);
  if (webVerified.ok) {
    assert.equal(webVerified.payload.allowCapacitorParent, undefined);
    const webCsp = buildSandboxCspHeader(prefix, {
      allowCapacitorParent: webVerified.payload.allowCapacitorParent,
    });
    assert.match(webCsp, /frame-ancestors 'self'$/);
    assert.doesNotMatch(webCsp, /allow-same-origin/);
  }

  const capLaunch = createToolLaunchToken(
    { toolId: 'tool-1', versionId: 'ver-1', userId: 'usr-1', allowCapacitorParent: true },
    { secret, ttlSeconds: 60, nowMs: now },
  );
  const capVerified = verifyToolLaunchToken(capLaunch.token, { secret, nowMs: now + 1000 });
  assert.equal(capVerified.ok, true);
  if (capVerified.ok) {
    assert.equal(capVerified.payload.allowCapacitorParent, true);
    const capCsp = buildSandboxCspHeader(prefix, {
      allowCapacitorParent: capVerified.payload.allowCapacitorParent,
    });
    assert.match(capCsp, /frame-ancestors 'self' https:\/\/localhost capacitor:\/\/localhost$/);
    assert.match(capCsp, /sandbox allow-scripts allow-downloads allow-modals/);
    assert.doesNotMatch(capCsp, /allow-same-origin/);
    assert.match(capCsp, /connect-src 'none'/);
    assert.match(capCsp, /form-action 'none'/);
  }
});
