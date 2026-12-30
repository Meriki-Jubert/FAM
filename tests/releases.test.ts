import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  MAX_APK_UPLOAD_BYTES,
  computeSha256Buffer,
  ensureReleasesDirs,
  inspectAndFinalizeUploadedApk,
  isValidApkMagic,
  resolveSafeReleasePath,
  safeDeleteApkFile,
  sanitizeDownloadApkName,
  validateApkUploadMeta,
  validateGitHubReleaseUrl,
} from '../server/modules/releases/releases.service.ts';

test('validateGitHubReleaseUrl accepts valid HTTPS GitHub URLs and normalizes empty values', () => {
  assert.equal(validateGitHubReleaseUrl(undefined), null);
  assert.equal(validateGitHubReleaseUrl(null), null);
  assert.equal(validateGitHubReleaseUrl('   '), null);

  const valid = validateGitHubReleaseUrl('https://github.com/example-family/fams/releases/tag/v1.0.0');
  assert.equal(valid, 'https://github.com/example-family/fams/releases/tag/v1.0.0');

  const validWww = validateGitHubReleaseUrl('https://www.github.com/example-family/fams/releases/latest');
  assert.equal(validWww, 'https://www.github.com/example-family/fams/releases/latest');
});

test('validateGitHubReleaseUrl rejects insecure schemes, non-GitHub hosts, credentials, and bare root', () => {
  const rejected = [
    'http://github.com/example-family/fams/releases/tag/v1.0.0',
    'javascript:alert(1)',
    'https://evil.example.com/github.com/releases/v1.0.0',
    'https://github.com.evil.example/releases/v1.0.0',
    'https://user:pass@github.com/example-family/fams/releases/tag/v1.0.0',
    'https://github.com/',
    'not-a-url',
  ];

  for (const url of rejected) {
    assert.throws(() => validateGitHubReleaseUrl(url), `Expected rejection for ${url}`);
  }
});

test('resolveSafeReleasePath allows UUID .apk names and blocks traversal or arbitrary names', () => {
  const baseDir = path.join(os.tmpdir(), 'fams-release-test-base');
  const uuidName = `${crypto.randomUUID()}.apk`;
  const resolved = resolveSafeReleasePath(baseDir, uuidName);
  assert.equal(resolved, path.join(path.resolve(baseDir), 'releases', uuidName));

  const badNames = [
    '../secret.apk',
    '../../etc/passwd',
    'fams-release.apk',
    `${crypto.randomUUID()}.exe`,
    `${crypto.randomUUID()}.apk.txt`,
    '',
  ];
  for (const bad of badNames) {
    assert.throws(() => resolveSafeReleasePath(baseDir, bad), `Expected rejection for ${bad}`);
  }
});

test('sanitizeDownloadApkName produces safe download filename', () => {
  assert.equal(sanitizeDownloadApkName('1.2.3'), 'FAMS-1.2.3.apk');
  assert.equal(sanitizeDownloadApkName('1.2.3/../../evil\r\n'), 'FAMS-1.2.3-..-..-evil.apk');
  assert.equal(sanitizeDownloadApkName('   '), 'FAMS-android.apk');
});

test('isValidApkMagic checks ZIP PK header bytes', () => {
  assert.equal(isValidApkMagic(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00])), true);
  assert.equal(isValidApkMagic(Buffer.from([0x25, 0x50, 0x44, 0x46])), false); // %PDF
  assert.equal(isValidApkMagic(Buffer.from([0x50, 0x4b])), false);
});

test('validateApkUploadMeta enforces .apk extension, non-empty size, and size limit', () => {
  assert.doesNotThrow(() => validateApkUploadMeta('fams-1.0.0.apk', 1024));
  assert.throws(() => validateApkUploadMeta('malware.exe', 1024));
  assert.throws(() => validateApkUploadMeta('empty.apk', 0));
  assert.throws(() => validateApkUploadMeta('huge.apk', MAX_APK_UPLOAD_BYTES + 1));
});

test('inspectAndFinalizeUploadedApk validates magic bytes, streams SHA-256, moves atomically, and deletes safely', async () => {
  const tempRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'fams-apk-flow-'));
  try {
    const { tempDir } = ensureReleasesDirs(tempRoot);
    const fakeApkBytes = Buffer.concat([
      Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      Buffer.from('fake-android-apk-content-for-testing'),
    ]);
    const expectedSha = computeSha256Buffer(fakeApkBytes);

    const validTempPath = path.join(tempDir, 'upload-valid.tmp');
    await fs.promises.writeFile(validTempPath, fakeApkBytes);

    const finalized = await inspectAndFinalizeUploadedApk(
      tempRoot,
      validTempPath,
      'FAMS-1.0.0-fake.apk',
    );
    assert.match(finalized.storedFilename, /^[0-9a-f-]{36}\.apk$/i);
    assert.equal(finalized.originalFilename, 'FAMS-1.0.0-fake.apk');
    assert.equal(finalized.fileSizeBytes, fakeApkBytes.length);
    assert.equal(finalized.sha256Checksum, expectedSha);
    assert.equal(fs.existsSync(validTempPath), false);
    assert.equal(fs.existsSync(resolveSafeReleasePath(tempRoot, finalized.storedFilename)), true);

    await safeDeleteApkFile(tempRoot, finalized.storedFilename);
    assert.equal(fs.existsSync(resolveSafeReleasePath(tempRoot, finalized.storedFilename)), false);

    // Reject non-ZIP payload disguised with .apk extension
    const badTempPath = path.join(tempDir, 'upload-bad.tmp');
    await fs.promises.writeFile(badTempPath, Buffer.from('not-a-real-apk-archive'));
    await assert.rejects(() =>
      inspectAndFinalizeUploadedApk(tempRoot, badTempPath, 'fake.apk'),
    );
  } finally {
    await fs.promises.rm(tempRoot, { recursive: true, force: true });
  }
});
