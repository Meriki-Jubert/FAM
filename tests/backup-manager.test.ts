import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import zlib from 'node:zlib';
import {
  deleteBackupArchive,
  inspectBackupBuffer,
  isValidBackupFilename,
  listBackupArchives,
  resolveSafeBackupPath,
  selectTablesToTruncateForReset,
} from '../server/modules/backup/backupManager.service.js';
import { parsePgDumpSql, unescapePgCopyField } from '../server/modules/backup/pgDumpParser.js';
import {
  collectDirectoryEntries,
  createTarGzBuffer,
  extractTarGzEntries,
  sanitizeArchiveEntryPath,
} from '../server/modules/backup/tarArchive.js';

function buildRawTarGz(
  entries: Array<{ name: string; data?: Buffer; typeFlag?: string }>,
): Buffer {
  const blocks: Buffer[] = [];
  for (const entry of entries) {
    const data = entry.data ?? Buffer.alloc(0);
    const header = Buffer.alloc(512, 0);
    header.write(entry.name, 0, Math.min(100, entry.name.length), 'utf8');
    header.write('0000644\0', 100, 8, 'ascii');
    header.write('0001750\0', 108, 8, 'ascii');
    header.write('0001750\0', 116, 8, 'ascii');
    header.write(data.length.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii');
    header.write('14700000000\0', 136, 12, 'ascii');
    header.fill(0x20, 148, 156);
    header.write(entry.typeFlag ?? '0', 156, 1, 'ascii');
    header.write('ustar\0', 257, 6, 'ascii');
    header.write('00', 263, 2, 'ascii');
    let sum = 0;
    for (let i = 0; i < 512; i += 1) sum += header[i];
    header.write(sum.toString(8).padStart(6, '0'), 148, 6, 'ascii');
    header[154] = 0;
    header[155] = 0x20;
    blocks.push(header);
    if (data.length > 0) {
      blocks.push(data);
      const pad = (512 - (data.length % 512)) % 512;
      if (pad > 0) blocks.push(Buffer.alloc(pad, 0));
    }
  }
  blocks.push(Buffer.alloc(1024, 0));
  return zlib.gzipSync(Buffer.concat(blocks));
}

describe('tarArchive safe writer & reader', () => {
  it('round-trips regular files, empty files, ustar prefixes, and GNU long paths', () => {
    const longPrefixPath = `tools/${'a'.repeat(55)}/${'b'.repeat(55)}/index.html`;
    const veryLongPath = `tools/${'segment'.repeat(30)}/${'c'.repeat(80)}.txt`;

    const archive = createTarGzBuffer([
      { name: 'database.json', data: Buffer.from('{"ok":true}', 'utf8') },
      { name: 'results/empty.pdf', data: Buffer.alloc(0) },
      { name: longPrefixPath, data: Buffer.from('<h1>Hi</h1>', 'utf8') },
      { name: veryLongPath, data: Buffer.from('deep file', 'utf8') },
    ]);

    const extracted = extractTarGzEntries(archive);
    assert.equal(extracted.length, 4);
    assert.equal(extracted[0].name, 'database.json');
    assert.equal(extracted[0].data.toString('utf8'), '{"ok":true}');
    assert.equal(extracted[1].name, 'results/empty.pdf');
    assert.equal(extracted[1].size, 0);
    assert.equal(extracted[2].name, longPrefixPath);
    assert.equal(extracted[2].data.toString('utf8'), '<h1>Hi</h1>');
    assert.equal(extracted[3].name, veryLongPath);
    assert.equal(extracted[3].data.toString('utf8'), 'deep file');
  });

  it('normalizes ./ prefixes and blocks traversal, absolute paths, and backslashes', () => {
    assert.equal(sanitizeArchiveEntryPath('./results/file.pdf'), 'results/file.pdf');
    assert.equal(sanitizeArchiveEntryPath('././database.sql'), 'database.sql');
    assert.equal(sanitizeArchiveEntryPath('../etc/passwd'), null);
    assert.equal(sanitizeArchiveEntryPath('results/../../secret'), null);
    assert.equal(sanitizeArchiveEntryPath('/etc/passwd'), null);
    assert.equal(sanitizeArchiveEntryPath('results\\evil.pdf'), null);
    assert.equal(sanitizeArchiveEntryPath('bad\0name.txt'), null);
    assert.equal(sanitizeArchiveEntryPath('.'), null);
    assert.equal(sanitizeArchiveEntryPath('results/'), null);
  });

  it('blocks symlinks, hardlinks, corrupted checksums, and tar-bomb limits', () => {
    const symlinkArchive = buildRawTarGz([{ name: 'link', typeFlag: '2' }]);
    assert.throws(() => extractTarGzEntries(symlinkArchive), /unsafe entry type/i);

    const hardlinkArchive = buildRawTarGz([{ name: 'hard', typeFlag: '1' }]);
    assert.throws(() => extractTarGzEntries(hardlinkArchive), /unsafe entry type/i);

    const traversalArchive = buildRawTarGz([
      { name: '../escape.txt', data: Buffer.from('nope', 'utf8') },
    ]);
    assert.throws(() => extractTarGzEntries(traversalArchive), /unsafe file path/i);

    const valid = createTarGzBuffer([
      { name: 'a.txt', data: Buffer.from('hello world', 'utf8') },
      { name: 'b.txt', data: Buffer.from('second file', 'utf8') },
    ]);
    assert.throws(
      () =>
        extractTarGzEntries(valid, {
          maxEntries: 1,
          maxFileBytes: 1024,
          maxTotalBytes: 2048,
        }),
      /too many files/i,
    );
    assert.throws(
      () =>
        extractTarGzEntries(valid, {
          maxEntries: 10,
          maxFileBytes: 5,
          maxTotalBytes: 2048,
        }),
      /single-file size/i,
    );

    const rawTar = zlib.gunzipSync(valid);
    rawTar[10] ^= 0xff; // Corrupt first header byte without updating checksum
    assert.throws(
      () => extractTarGzEntries(zlib.gzipSync(rawTar)),
      /checksum/i,
    );
  });

  it('collectDirectoryEntries skips dotfiles and symlinks', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fams-tar-test-'));
    try {
      fs.mkdirSync(path.join(tmpDir, 'results'), { recursive: true });
      fs.mkdirSync(path.join(tmpDir, '.restore-stage-old'), { recursive: true });
      fs.writeFileSync(path.join(tmpDir, 'results', 'sample.pdf'), 'pdf-bytes');
      fs.writeFileSync(path.join(tmpDir, '.hidden'), 'skip-me');
      fs.writeFileSync(path.join(tmpDir, '.restore-stage-old', 'tmp.pdf'), 'skip-me');
      try {
        fs.symlinkSync(path.join(tmpDir, 'results', 'sample.pdf'), path.join(tmpDir, 'sym.pdf'));
      } catch {
        // Ignore if environment disallows symlinks
      }

      const collected = collectDirectoryEntries(tmpDir);
      assert.deepEqual(
        collected.map((e) => e.name),
        ['results/sample.pdf'],
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('pgDumpParser', () => {
  it('unescapes PG COPY fields correctly', () => {
    assert.equal(unescapePgCopyField('\\N'), null);
    assert.equal(unescapePgCopyField('a\\tb\\nc\\\\d'), 'a\tb\nc\\d');
    assert.equal(unescapePgCopyField('\\x41\\102'), 'AB');
  });

  it('parses COPY blocks, INSERT statements, and setval while ignoring DDL and non-public schemas', () => {
    const sql = [
      '-- PostgreSQL database dump',
      'CREATE TABLE public.users (id uuid PRIMARY KEY, username text);',
      'ALTER TABLE ONLY public.users ADD CONSTRAINT users_pkey PRIMARY KEY (id);',
      'COPY public.users (id, username, display_name, is_active) FROM stdin;',
      '11111111-1111-1111-1111-111111111111\talice\tAlice\\tSmith\tt',
      '22222222-2222-2222-2222-222222222222\tbob\t\\N\tf',
      '\\.',
      'COPY other_schema.secret (id) FROM stdin;',
      'should-be-skipped',
      '\\.',
      `INSERT INTO public.app_settings (key, value_json, updated_at) VALUES ('retake_policy', '{"mode":"latest"}'::jsonb, NULL);`,
      `INSERT INTO public.notes (id, body) VALUES (1, E'Line 1\\nO''Brien');`,
      `SELECT pg_catalog.setval('public.notes_id_seq', 42, true);`,
    ].join('\n');

    const parsed = parsePgDumpSql(sql);
    assert.equal(parsed.copyBlocks.length, 1);
    assert.equal(parsed.copyBlocks[0].table, 'users');
    assert.equal(parsed.copyBlocks[0].rows.length, 2);
    assert.deepEqual(parsed.copyBlocks[0].rows[0], [
      '11111111-1111-1111-1111-111111111111',
      'alice',
      'Alice\tSmith',
      't',
    ]);
    assert.equal(parsed.copyBlocks[0].rows[1][2], null);

    assert.equal(parsed.inserts.length, 2);
    assert.equal(parsed.inserts[0].table, 'app_settings');
    assert.deepEqual(parsed.inserts[0].values, ['retake_policy', '{"mode":"latest"}', null]);
    assert.equal(parsed.inserts[1].values[1], "Line 1\nO'Brien");

    assert.equal(parsed.sequences.length, 1);
    assert.deepEqual(parsed.sequences[0], {
      sequence: 'notes_id_seq',
      value: 42,
      isCalled: true,
    });
  });
});

describe('backupManager helpers', () => {
  it('validates backup filenames and blocks path traversal', () => {
    assert.equal(isValidBackupFilename('fams_backup_manual_2026-12-28T06-00-00Z.tar.gz'), true);
    assert.equal(isValidBackupFilename('fams_backup_safety_2026-12-28T06-00-00Z.tar.gz'), true);
    assert.equal(isValidBackupFilename('fams_backup_2026-12-28T06-00-00Z.tar.gz'), true);
    assert.equal(isValidBackupFilename('../fams_backup_2026.tar.gz'), false);
    assert.equal(isValidBackupFilename('fams_backup_..2026.tar.gz'), false);
    assert.equal(isValidBackupFilename('arbitrary.tar.gz'), false);
    assert.equal(isValidBackupFilename('fams_backup_test.zip'), false);

    const baseDir = path.join(os.tmpdir(), 'fams-path-check');
    assert.equal(resolveSafeBackupPath(baseDir, '../fams_backup_2026.tar.gz'), null);
    assert.ok(
      resolveSafeBackupPath(baseDir, 'fams_backup_2026-12-28T06-00-00Z.tar.gz')?.startsWith(
        path.resolve(baseDir) + path.sep,
      ),
    );
  });

  it('inspects both fams_json and pg_dump_sql archives cleanly', () => {
    const jsonArchive = createTarGzBuffer([
      {
        name: 'database.json',
        data: Buffer.from(
          JSON.stringify({
            format: 'fams_json',
            version: 1,
            createdAt: '2026-12-28T06:00:00.000Z',
            tables: {
              users: { columns: ['id'], rows: [{ id: '1' }, { id: '2' }] },
              ai_providers: { columns: ['id'], rows: [{ id: 'p1' }] },
            },
            sequences: [{ sequence: 'demo_seq', value: 5, isCalled: true }],
          }),
          'utf8',
        ),
      },
      { name: 'results/slip-1.pdf', data: Buffer.from('%PDF-1.4 demo', 'utf8') },
    ]);

    const jsonInspect = inspectBackupBuffer(jsonArchive);
    assert.equal(jsonInspect.format, 'fams_json');
    assert.equal(jsonInspect.tableCount, 2);
    assert.equal(jsonInspect.totalRowCount, 3);
    assert.equal(jsonInspect.storageFileCount, 1);
    assert.equal(jsonInspect.sequenceCount, 1);
    assert.ok(jsonInspect.warnings.some((w) => w.includes('AI_SECRET_KEY')));

    const sqlArchive = createTarGzBuffer([
      {
        name: 'database.sql',
        data: Buffer.from(
          [
            'COPY public.users (id, username) FROM stdin;',
            'u1\talice',
            '\\.',
          ].join('\n'),
          'utf8',
        ),
      },
      { name: './results/slip-2.pdf', data: Buffer.from('%PDF-1.4', 'utf8') },
    ]);

    const sqlInspect = inspectBackupBuffer(sqlArchive);
    assert.equal(sqlInspect.format, 'pg_dump_sql');
    assert.equal(sqlInspect.tableCount, 1);
    assert.equal(sqlInspect.totalRowCount, 1);
    assert.equal(sqlInspect.storageFileCount, 1);

    const emptyArchive = createTarGzBuffer([
      { name: 'notes.txt', data: Buffer.from('not a backup', 'utf8') },
    ]);
    assert.throws(() => inspectBackupBuffer(emptyArchive), /missing database\.json or database\.sql/i);
  });

  it('lists archives newest-first with source tags and updates status count on delete', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fams-backups-test-'));
    try {
      const f1 = 'fams_backup_2026-12-26T00-00-00Z.tar.gz';
      const f2 = 'fams_backup_manual_2026-12-27T00-00-00Z.tar.gz';
      const f3 = 'fams_backup_safety_2026-12-28T00-00-00Z.tar.gz';

      fs.writeFileSync(path.join(tmpDir, f1), 'old');
      fs.utimesSync(path.join(tmpDir, f1), new Date('2026-12-26T00:00:00Z'), new Date('2026-12-26T00:00:00Z'));
      fs.writeFileSync(path.join(tmpDir, f2), 'manual');
      fs.utimesSync(path.join(tmpDir, f2), new Date('2026-12-27T00:00:00Z'), new Date('2026-12-27T00:00:00Z'));
      fs.writeFileSync(path.join(tmpDir, f3), 'safety');
      fs.utimesSync(path.join(tmpDir, f3), new Date('2026-12-28T00:00:00Z'), new Date('2026-12-28T00:00:00Z'));
      fs.writeFileSync(path.join(tmpDir, 'ignore_me.txt'), 'nope');

      const listed = listBackupArchives(tmpDir);
      assert.equal(listed.length, 3);
      assert.equal(listed[0].filename, f3);
      assert.equal(listed[0].source, 'safety');
      assert.equal(listed[0].isLatest, true);
      assert.equal(listed[1].source, 'manual');
      assert.equal(listed[2].source, 'scheduled');

      const del = deleteBackupArchive(tmpDir, f3);
      assert.equal(del.deleted, true);
      assert.equal(del.backupStatus.archiveCount, 2);
      assert.equal(del.backupStatus.lastArchiveName, f2);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('excludes schema_migrations when selecting tables to truncate on system reset', () => {
    const selected = selectTablesToTruncateForReset([
      'users',
      'sessions',
      'schema_migrations',
      'academic_results',
      'ai_providers',
      'student_academic_profiles',
    ]);
    assert.deepEqual(selected, [
      'academic_results',
      'ai_providers',
      'sessions',
      'student_academic_profiles',
      'users',
    ]);
    assert.equal(selected.includes('schema_migrations'), false);
  });
});
