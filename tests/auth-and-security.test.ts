import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { hashPassword, verifyPassword } from '../server/modules/auth/password.js';
import { LoginRateLimiter } from '../server/modules/auth/rateLimit.js';
import { generateSessionToken, hashSessionToken } from '../server/modules/auth/session.js';
import { loadTlsCredentials } from '../server/tls.js';
import { requireSameOrigin } from '../server/middleware/auth.js';
import type { Request, Response } from 'express';

describe('Password hashing', () => {
  it('hashes and verifies matching passwords with bcrypt', async () => {
    const hash = await hashPassword('CorrectHorseBatteryStaple!', 4);
    assert.ok(hash.startsWith('$2'));
    assert.notEqual(hash, 'CorrectHorseBatteryStaple!');
    assert.equal(await verifyPassword('CorrectHorseBatteryStaple!', hash), true);
    assert.equal(await verifyPassword('WrongPassword', hash), false);
    assert.equal(await verifyPassword('', hash), false);
  });

  it('produces unique salts for identical passwords', async () => {
    const hashA = await hashPassword('SamePassword123', 4);
    const hashB = await hashPassword('SamePassword123', 4);
    assert.notEqual(hashA, hashB);
  });
});

describe('Session tokens', () => {
  it('generates high-entropy tokens and deterministic SHA-256 hashes', () => {
    const tokenA = generateSessionToken();
    const tokenB = generateSessionToken();
    assert.notEqual(tokenA, tokenB);
    assert.ok(tokenA.length >= 40);
    const hashA = hashSessionToken(tokenA);
    assert.equal(hashA.length, 64);
    assert.equal(hashA, hashSessionToken(tokenA));
    assert.notEqual(hashA, hashSessionToken(tokenB));
  });
});

describe('Login rate limiter', () => {
  it('blocks repeated failures and resets after success or window expiry', () => {
    const limiter = new LoginRateLimiter(60_000, 3);
    const start = 1_000_000;

    assert.equal(limiter.check('192.168.1.10', 'student1', start).allowed, true);
    limiter.recordFailure('192.168.1.10', 'student1', start + 1_000);
    limiter.recordFailure('192.168.1.10', 'student1', start + 2_000);
    assert.equal(limiter.check('192.168.1.10', 'student1', start + 3_000).allowed, true);

    limiter.recordFailure('192.168.1.10', 'student1', start + 4_000);
    const blocked = limiter.check('192.168.1.10', 'student1', start + 5_000);
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.retryAfterSeconds > 0);

    // Different user from same IP is still allowed until IP aggregate limit (2x = 6)
    assert.equal(limiter.check('192.168.1.10', 'parent1', start + 5_000).allowed, true);

    // After window expires, pair is allowed again
    assert.equal(limiter.check('192.168.1.10', 'student1', start + 62_000).allowed, true);

    // Success clears pair bucket
    limiter.recordFailure('192.168.1.20', 'admin', start);
    limiter.recordFailure('192.168.1.20', 'admin', start + 100);
    limiter.recordFailure('192.168.1.20', 'admin', start + 200);
    assert.equal(limiter.check('192.168.1.20', 'admin', start + 300).allowed, false);
    limiter.recordSuccess('192.168.1.20', 'admin');
    assert.equal(limiter.check('192.168.1.20', 'admin', start + 300).allowed, true);
  });
});

describe('Strict TLS loader (never falls back to HTTP)', () => {
  it('throws when certificate directory does not exist', () => {
    const missingDir = path.join(os.tmpdir(), `fams-missing-${Date.now()}`);
    assert.throws(() => loadTlsCredentials(missingDir), /NEVER fall back to HTTP/);
  });

  it('throws when cert.pem or key.pem is missing', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fams-tls-'));
    try {
      fs.writeFileSync(path.join(tmpDir, 'cert.pem'), '-----BEGIN CERTIFICATE-----\ntest\n-----END CERTIFICATE-----\n');
      assert.throws(() => loadTlsCredentials(tmpDir), /key\.pem/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('throws on invalid PEM contents', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fams-tls-bad-'));
    try {
      fs.writeFileSync(path.join(tmpDir, 'cert.pem'), 'not a certificate');
      fs.writeFileSync(path.join(tmpDir, 'key.pem'), 'not a key');
      assert.throws(() => loadTlsCredentials(tmpDir), /Invalid TLS certificate format/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('CSRF same-origin middleware', () => {
  function runMiddleware(method: string, headers: Record<string, string>) {
    let statusCode = 200;
    let body: unknown = null;
    let nextCalled = false;

    const req = { method, headers } as unknown as Request;
    const res = {
      status(code: number) {
        statusCode = code;
        return this;
      },
      json(payload: unknown) {
        body = payload;
        return this;
      },
    } as unknown as Response;

    requireSameOrigin(req, res, () => {
      nextCalled = true;
    });
    return { statusCode, body, nextCalled };
  }

  it('allows same-origin POST and safe GET requests', () => {
    const getRes = runMiddleware('GET', { origin: 'https://evil.example', host: 'fams.local:8443' });
    assert.equal(getRes.nextCalled, true);

    const postOk = runMiddleware('POST', { origin: 'https://fams.local:8443', host: 'fams.local:8443' });
    assert.equal(postOk.nextCalled, true);
  });

  it('blocks cross-origin POST requests', () => {
    const blocked = runMiddleware('POST', { origin: 'https://evil.example', host: 'fams.local:8443' });
    assert.equal(blocked.nextCalled, false);
    assert.equal(blocked.statusCode, 403);
  });
});
