import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import zlib from 'node:zlib';
import {
  crc32,
  extractZipSafely,
  validateArchiveEntryPath,
  validateToolUpload,
} from '../server/modules/tools/toolArchive.js';
import {
  buildSandboxCspHeader,
  createToolLaunchToken,
  injectLocalStorageShim,
  verifyToolLaunchToken,
} from '../server/modules/tools/toolSigning.js';
import { validateToolStorageData } from '../server/modules/tools/tools.service.js';

interface ZipEntrySpec {
  name: string;
  content: Buffer;
  method?: 0 | 8;
  flags?: number;
  versionMadeBy?: number;
  externalAttrs?: number;
  declaredUncompressedSize?: number;
}

function buildTestZip(entries: ZipEntrySpec[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const method = entry.method ?? 8;
    const flags = entry.flags ?? 0;
    const versionMadeBy = entry.versionMadeBy ?? (3 << 8) | 20;
    const externalAttrs = (entry.externalAttrs ?? (0o100644 << 16)) >>> 0;
    const uncompressed = entry.content;
    const compressed = method === 0 ? uncompressed : zlib.deflateRawSync(uncompressed);
    const crc = crc32(uncompressed);
    const declaredSize = entry.declaredUncompressedSize ?? uncompressed.length;

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(flags, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt16LE(0, 10);
    lh.writeUInt16LE(0, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(compressed.length, 18);
    lh.writeUInt32LE(declaredSize, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);

    localParts.push(lh, nameBuf, compressed);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(versionMadeBy, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(flags, 8);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt16LE(0, 12);
    ch.writeUInt16LE(0, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(compressed.length, 20);
    ch.writeUInt32LE(declaredSize, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(externalAttrs, 38);
    ch.writeUInt32LE(offset, 42);

    centralParts.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + compressed.length;
  }

  const cdBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

describe('Phase 7 Tool Centre archive & unzip safety', () => {
  it('accepts a valid single .html tool upload and rejects empty or binary files', () => {
    const html = Buffer.from('<!doctype html><html><head></head><body><h1>Flashcards</h1></body></html>', 'utf8');
    const ok = validateToolUpload(html, 'flashcards.html');
    assert.equal(ok.ok, true);
    if (ok.ok) {
      assert.equal(ok.packageType, 'html');
      assert.equal(ok.entryFile, 'index.html');
      assert.equal(ok.files.length, 1);
    }

    const empty = validateToolUpload(Buffer.alloc(0), 'empty.html');
    assert.equal(empty.ok, false);
    if (!empty.ok) assert.equal(empty.code, 'EMPTY_FILE');

    const binaryHtml = validateToolUpload(Buffer.from([0x3c, 0x68, 0x00, 0x3e]), 'bad.html');
    assert.equal(binaryHtml.ok, false);
    if (!binaryHtml.ok) assert.equal(binaryHtml.code, 'INVALID_TYPE');

    const exe = validateToolUpload(Buffer.from('MZfake'), 'evil.exe');
    assert.equal(exe.ok, false);
    if (!exe.ok) assert.equal(exe.code, 'INVALID_TYPE');
  });

  it('extracts a valid .zip with manifest.json, index.html, and nested assets', () => {
    const zip = buildTestZip([
      {
        name: 'manifest.json',
        content: Buffer.from(JSON.stringify({ name: 'Quiz Helper', category: 'math', description: 'Practice' })),
      },
      {
        name: 'index.html',
        content: Buffer.from('<!doctype html><html><head></head><body><script src="./assets/app.js"></script></body></html>'),
      },
      {
        name: 'assets/app.js',
        content: Buffer.from('console.log("hi");'),
      },
    ]);

    const res = validateToolUpload(zip, 'quiz.zip');
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.packageType, 'zip');
      assert.equal(res.entryFile, 'index.html');
      assert.equal(res.manifest?.name, 'Quiz Helper');
      assert.equal(res.manifest?.category, 'math');
      assert.equal(res.files.length, 3);
      assert.ok(res.files.some((f) => f.relativePath === 'assets/app.js'));
    }
  });

  it('strips a single top-level wrapper folder when manifest.json is nested inside it', () => {
    const zip = buildTestZip([
      { name: 'my-tool/manifest.json', content: Buffer.from(JSON.stringify({ name: 'Wrapped Tool' })) },
      { name: 'my-tool/index.html', content: Buffer.from('<html><body>ok</body></html>') },
    ]);
    const res = extractZipSafely(zip);
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.manifest?.name, 'Wrapped Tool');
      assert.ok(res.files.some((f) => f.relativePath === 'index.html'));
    }
  });

  it('rejects path traversal, absolute paths, backslashes, and symlinks', () => {
    assert.equal(validateArchiveEntryPath('../evil.js').ok, false);
    assert.equal(validateArchiveEntryPath('a/../../evil.js').ok, false);
    assert.equal(validateArchiveEntryPath('/etc/passwd').ok, false);
    assert.equal(validateArchiveEntryPath('assets\\app.js').ok, false);
    assert.equal(validateArchiveEntryPath('C:/evil.html').ok, false);

    const traversalZip = buildTestZip([
      { name: 'manifest.json', content: Buffer.from('{}') },
      { name: 'index.html', content: Buffer.from('<html></html>') },
      { name: '../escape.js', content: Buffer.from('bad') },
    ]);
    const travRes = extractZipSafely(traversalZip);
    assert.equal(travRes.ok, false);
    if (!travRes.ok) assert.equal(travRes.code, 'UNSAFE_PATH');

    const symlinkZip = buildTestZip([
      { name: 'manifest.json', content: Buffer.from('{}') },
      { name: 'index.html', content: Buffer.from('<html></html>') },
      {
        name: 'link.js',
        content: Buffer.from('/etc/passwd'),
        externalAttrs: (0o120777 << 16) >>> 0,
      },
    ]);
    const symRes = extractZipSafely(symlinkZip);
    assert.equal(symRes.ok, false);
    if (!symRes.ok) assert.equal(symRes.code, 'SYMLINK_FORBIDDEN');
  });

  it('rejects encrypted archives, duplicate paths, disallowed extensions, and missing manifest/entry', () => {
    const encryptedZip = buildTestZip([
      { name: 'manifest.json', content: Buffer.from('{}'), flags: 0x1 },
      { name: 'index.html', content: Buffer.from('<html></html>') },
    ]);
    const encRes = extractZipSafely(encryptedZip);
    assert.equal(encRes.ok, false);
    if (!encRes.ok) assert.equal(encRes.code, 'ENCRYPTED_ZIP');

    const dupZip = buildTestZip([
      { name: 'manifest.json', content: Buffer.from('{}') },
      { name: 'index.html', content: Buffer.from('<html>1</html>') },
      { name: 'INDEX.HTML', content: Buffer.from('<html>2</html>') },
    ]);
    const dupRes = extractZipSafely(dupZip);
    assert.equal(dupRes.ok, false);
    if (!dupRes.ok) assert.equal(dupRes.code, 'UNSAFE_PATH');

    const badExtZip = buildTestZip([
      { name: 'manifest.json', content: Buffer.from('{}') },
      { name: 'index.html', content: Buffer.from('<html></html>') },
      { name: 'payload.sh', content: Buffer.from('#!/bin/sh') },
    ]);
    const extRes = extractZipSafely(badExtZip);
    assert.equal(extRes.ok, false);
    if (!extRes.ok) assert.equal(extRes.code, 'INVALID_TYPE');

    const noManifestZip = buildTestZip([
      { name: 'index.html', content: Buffer.from('<html></html>') },
    ]);
    const nmRes = extractZipSafely(noManifestZip);
    assert.equal(nmRes.ok, false);
    if (!nmRes.ok) assert.equal(nmRes.code, 'INVALID_MANIFEST');

    const noEntryZip = buildTestZip([
      { name: 'manifest.json', content: Buffer.from('{}') },
      { name: 'app.js', content: Buffer.from('1+1') },
    ]);
    const neRes = extractZipSafely(noEntryZip);
    assert.equal(neRes.ok, false);
    if (!neRes.ok) assert.equal(neRes.code, 'MISSING_ENTRY');
  });

  it('stops zip bombs via ratio check and maxOutputLength even when headers lie', () => {
    const bigZeros = Buffer.alloc(200 * 1024, 0x41); // compresses very tightly
    const bombZip = buildTestZip([
      { name: 'manifest.json', content: Buffer.from('{}') },
      { name: 'index.html', content: Buffer.from('<html></html>') },
      {
        name: 'bomb.txt',
        content: bigZeros,
        method: 8,
        declaredUncompressedSize: 100, // lie in header
      },
    ]);

    const res = extractZipSafely(bombZip, {
      maxEntryBytes: 64 * 1024,
      maxTotalBytes: 128 * 1024,
      maxCompressionRatio: 50,
    });
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.code, 'ZIP_BOMB');
  });
});

describe('Phase 7 Tool Centre signed URLs, CSP, shim, and storage limits', () => {
  const secret = Buffer.from('0123456789abcdef0123456789abcdef', 'utf8');

  it('creates and verifies HMAC-signed launch tokens and rejects tampering or expiry', () => {
    const now = 1_700_000_000_000;
    const { token } = createToolLaunchToken(
      {
        toolId: '11111111-1111-1111-1111-111111111111',
        versionId: '22222222-2222-2222-2222-222222222222',
        userId: '33333333-3333-3333-3333-333333333333',
      },
      { secret, ttlSeconds: 60, nowMs: now },
    );

    const valid = verifyToolLaunchToken(token, { secret, nowMs: now + 30_000 });
    assert.equal(valid.ok, true);
    if (valid.ok) {
      assert.equal(valid.payload.toolId, '11111111-1111-1111-1111-111111111111');
      assert.equal(valid.payload.userId, '33333333-3333-3333-3333-333333333333');
    }

    const expired = verifyToolLaunchToken(token, { secret, nowMs: now + 61_000 });
    assert.equal(expired.ok, false);
    if (!expired.ok) assert.equal(expired.reason, 'expired');

    const [p, s] = token.split('.');
    const tamperedSig = `${p}.${s.slice(0, -1)}${s.endsWith('a') ? 'b' : 'a'}`;
    const badSig = verifyToolLaunchToken(tamperedSig, { secret, nowMs: now + 1000 });
    assert.equal(badSig.ok, false);
    if (!badSig.ok) assert.equal(badSig.reason, 'bad_signature');

    const forgedPayload = Buffer.from(
      JSON.stringify({
        toolId: '11111111-1111-1111-1111-111111111111',
        versionId: '22222222-2222-2222-2222-222222222222',
        userId: '99999999-9999-9999-9999-999999999999',
        exp: now + 60_000,
      }),
    ).toString('base64url');
    const badPayload = verifyToolLaunchToken(`${forgedPayload}.${s}`, { secret, nowMs: now + 1000 });
    assert.equal(badPayload.ok, false);
    if (!badPayload.ok) assert.equal(badPayload.reason, 'bad_signature');

    assert.equal(verifyToolLaunchToken('not-a-valid-token', { secret }).ok, false);
  });

  it('builds strict sandbox CSP without allow-same-origin and blocking network calls', () => {
    const prefix = 'https://192.168.1.60:8443/sandbox/t/abc.def/';
    const csp = buildSandboxCspHeader(prefix);
    assert.match(csp, /sandbox allow-scripts allow-downloads/);
    assert.doesNotMatch(csp, /allow-same-origin/);
    assert.match(csp, /connect-src 'none'/);
    assert.match(csp, /form-action 'none'/);
    assert.match(csp, /base-uri 'none'/);
    assert.match(csp, /object-src 'none'/);
    assert.ok(csp.includes(`script-src ${prefix}`));
    assert.ok(csp.includes(`style-src ${prefix}`));
  });

  it('injects localStorage shim safely and escapes script-closing sequences', () => {
    const out = injectLocalStorageShim('<!doctype html><html><head><title>T</title></head><body></body></html>', {
      initialData: { note: '</script><img src=x onerror=alert(1)>' },
      bridgeId: 'bridge-123',
    });
    assert.ok(out.includes('fams-tool-storage'));
    assert.ok(out.includes('bridge-123'));
    assert.equal(out.includes('</script><img'), false);
    assert.ok(out.includes('\\u003c/script\\u003e'));
  });

  it('enforces per-student tool storage key, value, and total size limits', () => {
    const ok = validateToolStorageData({ deck: '["a","b"]', score: '42' });
    assert.equal(ok.ok, true);

    assert.equal(validateToolStorageData(['bad']).ok, false);
    assert.equal(validateToolStorageData({ num: 123 }).ok, false);
    assert.equal(validateToolStorageData({ '': 'x' }).ok, false);
    assert.equal(validateToolStorageData({ ['k'.repeat(201)]: 'x' }).ok, false);

    // > 64 KB single value
    assert.equal(validateToolStorageData({ big: 'a'.repeat(65 * 1024) }).ok, false);

    // > 100 keys
    const tooMany: Record<string, string> = {};
    for (let i = 0; i < 101; i += 1) tooMany[`k${i}`] = 'v';
    assert.equal(validateToolStorageData(tooMany).ok, false);

    // > 512 KB total across valid <=64 KB values
    const tooBigTotal: Record<string, string> = {};
    for (let i = 0; i < 10; i += 1) tooBigTotal[`p${i}`] = 'b'.repeat(60 * 1024);
    assert.equal(validateToolStorageData(tooBigTotal).ok, false);
  });
});
