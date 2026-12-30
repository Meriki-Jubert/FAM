import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type pg from 'pg';
import {
  emitLiveEventToUsers,
  formatSseFrame,
  getLiveSubscriberCount,
  resolveAuthorizedViewerIdsForStudent,
  subscribeUserLiveEvents,
  type LiveEventMessage,
} from '../server/modules/realtime/liveEvents.js';
import { createSseStreamParser, type ParsedSseFrame } from '../src/lib/liveEvents.js';

describe('liveEvents server hub', () => {
  it('delivers events strictly to subscribed recipient user IDs', () => {
    const receivedA: LiveEventMessage[] = [];
    const receivedB: LiveEventMessage[] = [];
    const unsubA = subscribeUserLiveEvents('user-a', (e) => receivedA.push(e));
    const unsubB = subscribeUserLiveEvents('user-b', (e) => receivedB.push(e));

    try {
      const delivered = emitLiveEventToUsers(['user-a'], {
        type: 'notification:created',
        payload: { eventType: 'result_new' },
      });
      assert.equal(delivered, 1);
      assert.equal(receivedA.length, 1);
      assert.equal(receivedA[0].type, 'notification:created');
      assert.deepEqual(receivedA[0].payload, { eventType: 'result_new' });
      assert.equal(receivedB.length, 0);
    } finally {
      unsubA();
      unsubB();
    }

    assert.equal(getLiveSubscriberCount('user-a'), 0);
    assert.equal(getLiveSubscriberCount('user-b'), 0);
  });

  it('deduplicates recipients and isolates unsubscribed listeners', () => {
    const received: LiveEventMessage[] = [];
    const unsub = subscribeUserLiveEvents('user-c', (e) => received.push(e));

    const first = emitLiveEventToUsers(['user-c', 'user-c'], {
      type: 'focus:updated',
      payload: { action: 'started' },
    });
    assert.equal(first, 1);
    assert.equal(received.length, 1);

    unsub();
    const second = emitLiveEventToUsers(['user-c'], {
      type: 'focus:updated',
      payload: { action: 'stopped' },
    });
    assert.equal(second, 0);
    assert.equal(received.length, 1);
  });

  it('never queries or includes parents/admins when studentOnly is true', async () => {
    let queryCalls = 0;
    const fakePool = {
      query: async () => {
        queryCalls += 1;
        return { rows: [{ id: 'parent-1' }] };
      },
    } as unknown as pg.Pool;

    const viewers = await resolveAuthorizedViewerIdsForStudent(fakePool, 'student-1', {
      studentOnly: true,
    });
    assert.deepEqual(viewers, ['student-1']);
    assert.equal(queryCalls, 0);
  });

  it('includes student, linked parents, and active admins for shared student events', async () => {
    const fakePool = {
      query: async (sql: string) => {
        if (sql.includes("role = 'admin'")) {
          return { rows: [{ id: 'admin-1' }] };
        }
        return {
          rows: [
            {
              id: 'parent-1',
              username: 'mum',
              display_name: 'Mum',
              role: 'parent',
              is_active: true,
              must_change_password: false,
              last_login_at: null,
              created_at: new Date(),
            },
          ],
        };
      },
    } as unknown as pg.Pool;

    const viewers = await resolveAuthorizedViewerIdsForStudent(fakePool, 'student-1');
    assert.deepEqual(viewers.sort(), ['admin-1', 'parent-1', 'student-1']);
  });

  it('formats SSE frames cleanly', () => {
    const frame = formatSseFrame('focus:updated', { studentId: 's1', action: 'started' });
    assert.equal(
      frame,
      'event: focus:updated\ndata: {"studentId":"s1","action":"started"}\n\n',
    );
  });
});

describe('liveEvents SSE stream parser', () => {
  it('parses frames split across arbitrary chunk boundaries and CRLF newlines', () => {
    const frames: ParsedSseFrame[] = [];
    const parser = createSseStreamParser((frame) => frames.push(frame));

    parser.push(': comment\r\nevent: focus:');
    parser.push('updated\r\ndata: {"studentId":');
    parser.push('"s1","action":"started"}\r\n\r\n');
    parser.push('event: ping\ndata: {"at":"2026-12-30T00:00:00Z"}\n\n');

    assert.deepEqual(frames, [
      { event: 'focus:updated', data: '{"studentId":"s1","action":"started"}' },
      { event: 'ping', data: '{"at":"2026-12-30T00:00:00Z"}' },
    ]);
  });

  it('joins multi-line data fields and ignores empty comment-only blocks', () => {
    const frames: ParsedSseFrame[] = [];
    const parser = createSseStreamParser((frame) => frames.push(frame));

    parser.push(': keepalive\n\n');
    parser.push('event: notification:created\ndata: line1\ndata: line2\n\n');

    assert.deepEqual(frames, [
      { event: 'notification:created', data: 'line1\nline2' },
    ]);
  });
});
