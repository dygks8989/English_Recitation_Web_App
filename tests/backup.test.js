// 백업·복원(SRS-REL-004/005, SRS-DAT-011, SRS-SEC-005/006): ZIP 쓰기·읽기, 보안 한도, manifest 검증, 백업 구성.
import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32 as nodeCrc, inflateRawSync } from 'node:zlib';
import {
  ZipWriter, openZipBlob, crc32, checkZipEntries, safeEntryName, ZipError, ZIP_LIMITS, encodeEntry, sha256Hex,
} from '../src/data/zip.js';
import {
  planBackup, validateManifest, backupOverdueDays, isSecretSetting, backupFileName, BACKUP_STORES, CHUNK, BACKUP_FORMAT_VERSION,
} from '../src/data/backup.js';
import { DB_VERSION, STORES } from '../src/data/db.js';
import { openZip } from '../src/document/extract/zip.js';
import { makeZip } from './helpers/fixtures.js';

/** 메모리 sink로 ZIP을 만든다. */
async function build(entries) {
  const parts = [];
  const zip = new ZipWriter({ write: (b) => { parts.push(b.slice()); } });
  for (const [name, content, compress] of entries) await zip.add(name, content, { compress });
  const size = await zip.finish();
  const blob = new Blob(parts);
  assert.equal(blob.size, size);
  return blob;
}

test('TC-REL-004: CRC-32가 zlib과 같다', () => {
  const b = new TextEncoder().encode('Four score and seven years ago 한국어');
  assert.equal(crc32(b), nodeCrc(Buffer.from(b)));
  assert.equal(crc32(b.subarray(10), crc32(b.subarray(0, 10))), crc32(b));
  assert.equal(crc32(new Uint8Array()), 0);
});

test('TC-REL-004: ZipWriter → openZipBlob 왕복(압축·저장, UTF-8 이름, 빈 항목)', async () => {
  const big = JSON.stringify(Array.from({ length: 300 }, (_, i) => ({ id: 'id-' + i * 7919, n: (i * 37) % 101, text: 'Four score ' + i })));
  const bin = new Uint8Array(5000).map((_, i) => (i * 7919) % 251);
  const blob = await build([['manifest.json', '{"a":1}', true], ['db/문장/0001.json', big, true], ['files/recordings/x.webm', bin, false], ['empty.txt', '', true]]);
  const zip = await openZipBlob(blob);
  assert.deepEqual(zip.names, ['manifest.json', 'db/문장/0001.json', 'files/recordings/x.webm', 'empty.txt']);
  assert.equal(await zip.text('db/문장/0001.json'), big);
  assert.equal(zip.entries.get('db/문장/0001.json').method, 8);
  assert.ok(zip.entries.get('db/문장/0001.json').csize < big.length / 5);
  assert.equal(zip.entries.get('files/recordings/x.webm').method, 0);
  assert.deepEqual(await zip.bytes('files/recordings/x.webm'), bin);
  assert.equal(await zip.text('empty.txt'), '');
  assert.equal(await zip.bytes('none'), null);
  // 기존 문서용 리더(DOCX·HWPX)와 Node zlib으로도 읽힌다(표준 형식).
  const bytes = new Uint8Array(await blob.arrayBuffer());
  assert.equal(await openZip(bytes).text('manifest.json'), '{"a":1}');
  const e = zip.entries.get('db/문장/0001.json');
  const raw = await zip.raw('db/문장/0001.json');
  assert.equal(inflateRawSync(raw).toString(), big);
  assert.equal(e.size, new TextEncoder().encode(big).length);
});

test('TC-REL-004: 압축비가 너무 큰 항목은 저장 방식으로 둬서 복원 한도에 걸리지 않는다', async () => {
  const zeros = new Uint8Array(1024 * 1024);
  const r = await encodeEntry(zeros, true);
  assert.equal(r.method, 0);
  const blob = await build([['db/x/0001.json', zeros, true]]);
  await openZipBlob(blob); // 한도 통과
  const moderate = new TextEncoder().encode(JSON.stringify(Array.from({ length: 500 }, (_, i) => ({ id: 'id-' + i, score: i % 100, at: new Date(1e12 + i * 6e4).toISOString() }))));
  assert.equal((await encodeEntry(moderate, true)).method, 8);
});

test('TC-SEC-006: 경로 조작·절대 경로 항목 거부', () => {
  for (const bad of ['../x', 'a/../../x', '/etc/passwd', 'C:/x', 'a\\b', '', 'a\0b']) assert.equal(safeEntryName(bad), false, bad);
  for (const ok of ['manifest.json', 'files/audio/a.wav', 'a..b/c', '.hidden']) assert.equal(safeEntryName(ok), true, ok);
  assert.throws(() => checkZipEntries([{ name: '../evil', csize: 1, size: 1 }]), (e) => e instanceof ZipError && e.cause === 'path');
});

test('TC-SEC-006: 압축 폭탄(압축비·총량)·항목 수 초과 거부', async () => {
  assert.throws(() => checkZipEntries([{ name: 'a', csize: 10, size: 1001 }]), (e) => e.cause === 'bomb');
  checkZipEntries([{ name: 'a', csize: 10, size: 1000 }]);
  assert.throws(() => checkZipEntries([{ name: 'a', csize: 0, size: 5 }]), (e) => e.cause === 'bomb');
  assert.throws(() => checkZipEntries([{ name: 'a', csize: 3e7, size: 2e9 }, { name: 'b', csize: 3e7, size: 2e9 }]), (e) => e.cause === 'bomb');
  const many = Array.from({ length: ZIP_LIMITS.maxEntries + 1 }, (_, i) => ({ name: 'f' + i, csize: 1, size: 1 }));
  assert.throws(() => checkZipEntries(many), (e) => e.cause === 'tooMany');
  // 실제 폭탄 표본: 0으로 채운 10MB를 deflate(약 10KB, 1000:1)
  const bomb = makeZip({ 'word/document.xml': Buffer.alloc(10 * 1024 * 1024), '[Content_Types].xml': '<x/>' });
  await assert.rejects(openZipBlob(new Blob([bomb])), (e) => e.cause === 'bomb');
  assert.throws(() => openZip(new Uint8Array(bomb)), (e) => e.cause === 'unsafe');
  const trav = makeZip({ '../../evil.txt': 'x', 'mimetype': 'application/hwp+zip' });
  await assert.rejects(openZipBlob(new Blob([trav])), (e) => e.cause === 'path');
  assert.throws(() => openZip(new Uint8Array(trav)), (e) => e.cause === 'unsafe');
});

test('TC-SEC-006: 선언 크기보다 크게 풀리는 항목·CRC 불일치·잘린 파일 거부', async () => {
  const blob = await build([['a.txt', 'hello hello hello hello hello', true]]);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  // 중앙 디렉터리의 해제 크기를 줄여 선언보다 크게 풀리게 한다.
  const cd = bytes.length - 22 - (46 + 5);
  const lie = bytes.slice();
  new DataView(lie.buffer).setUint32(cd + 24, 3, true);
  await assert.rejects((await openZipBlob(new Blob([lie]))).bytes('a.txt'), (e) => e.cause === 'bomb');
  const flip = bytes.slice();
  new DataView(flip.buffer).setUint32(cd + 16, 12345, true);
  await assert.rejects((await openZipBlob(new Blob([flip]))).bytes('a.txt'), (e) => e.cause === 'corrupt');
  await assert.rejects(openZipBlob(new Blob([bytes.subarray(0, bytes.length - 30)])), (e) => e.cause === 'corrupt');
  await assert.rejects(openZipBlob(new Blob([new Uint8Array(100)])), (e) => e.cause === 'corrupt');
});

test('TC-DAT-011: 백업 구성 — 저장소 조각, 음성 캐시 선택, 비밀·기기별 설정 제외', () => {
  const data = {
    [STORES.settings]: [{ key: 'display.colorMode', value: 'dark' }, { key: 'api.azureKey', value: 'sk' }, { key: 'secret.pron', value: 'x' },
      { key: 'notice.lastBackupAt', value: '2026-01-01' }],
    [STORES.sentences]: Array.from({ length: CHUNK * 2 + 1 }, (_, i) => ({ id: 's' + i })),
    [STORES.audio]: [{ id: 'au1' }],
    [STORES.fileMeta]: [{ id: 'f1', opfs_path: 'recordings/a.webm' }, { id: 'f2', opfs_path: 'audio/b.wav' }, { id: 'f3', opfs_path: 'originals/c.pdf' }, { id: 'f4', opfs_path: 'tmp/d.bin' }],
    [STORES.voiceModels]: [{ id: 'piper' }],
  };
  const a = planBackup(data, { includeAudioCache: false });
  assert.deepEqual(a.entries.filter((e) => e.store === STORES.sentences).map((e) => [e.name, e.records.length]),
    [['db/sentences/0001.json', CHUNK], ['db/sentences/0002.json', CHUNK], ['db/sentences/0003.json', 1]]);
  assert.deepEqual(a.entries.find((e) => e.store === STORES.settings).records.map((r) => r.key), ['display.colorMode']);
  assert.equal(a.counts[STORES.audio], 0);
  assert.deepEqual(a.fileMetas.map((m) => m.id), ['f1', 'f3']);
  assert.ok(!a.entries.some((e) => e.store === STORES.voiceModels));
  assert.ok(!BACKUP_STORES.includes(STORES.voiceModels));
  const b = planBackup(data, { includeAudioCache: true });
  assert.deepEqual(b.fileMetas.map((m) => m.id), ['f1', 'f2', 'f3']);
  assert.equal(b.counts[STORES.audio], 1);
  assert.ok(!JSON.stringify(b.entries).includes('sk'));
  for (const k of ['api.azureKey', 'api.limit', 'secret.x', 'pron.apiKey', 'azure.key', 'x.token']) assert.ok(isSecretSetting(k), k);
  for (const k of ['display.themeColor', 'voice.voiceName', 'backup.remindDays', 'learning.sttProvider']) assert.ok(!isSecretSetting(k), k);
});

test('TC-REL-005: manifest 검증 — 형식·버전·파일 목록 일치', () => {
  const sha = 'a'.repeat(64);
  const ok = () => ({ format: 'rbak', format_version: BACKUP_FORMAT_VERSION, app_version: '0.1.0', schema_version: DB_VERSION,
    stores: { sentences: 1 }, files: [{ path: 'db/sentences/0001.json', size: 10, sha256: sha }, { path: 'files/recordings/a.webm', size: 3, sha256: sha }] });
  const names = ['manifest.json', 'db/sentences/0001.json', 'files/recordings/a.webm'];
  validateManifest(ok(), names);
  validateManifest({ ...ok(), schema_version: 1 }, names); // 이전 스키마는 마이그레이션 대상
  const key = (fn) => { try { fn(); } catch (e) { return e.key; } return null; };
  assert.equal(key(() => validateManifest({ ...ok(), format: 'zip' }, names)), 'backup.err.manifest');
  assert.equal(key(() => validateManifest({ ...ok(), schema_version: DB_VERSION + 1 }, names)), 'backup.err.newer');
  assert.equal(key(() => validateManifest({ ...ok(), format_version: BACKUP_FORMAT_VERSION + 1 }, names)), 'backup.err.newer');
  assert.equal(key(() => validateManifest({ ...ok(), stores: { voice_models: 1 } }, names)), 'backup.err.manifest');
  assert.equal(key(() => validateManifest(ok(), [...names, 'extra.bin'])), 'backup.err.corrupt');
  assert.equal(key(() => validateManifest(ok(), names.slice(0, 2))), 'backup.err.corrupt');
  const m = ok(); m.files[1].path = 'files/models/x.onnx';
  assert.equal(key(() => validateManifest(m, ['manifest.json', 'db/sentences/0001.json', 'files/models/x.onnx'])), 'backup.err.manifest');
  const m2 = ok(); m2.files[1].sha256 = 'zz';
  assert.equal(key(() => validateManifest(m2, names)), 'backup.err.manifest');
  assert.equal(key(() => validateManifest(null, names)), 'backup.err.manifest');
});

test('TC-REL-004 ③: 백업 알림 주기', () => {
  const at = (d) => new Date(Date.UTC(2026, 0, d, 12)).toISOString();
  const nowD = new Date(Date.UTC(2026, 0, 15, 12));
  assert.equal(backupOverdueDays(at(8), null, 7, nowD), 7);
  assert.equal(backupOverdueDays(at(9), null, 7, nowD), 0);
  assert.equal(backupOverdueDays(null, at(1), 7, nowD), 14);
  assert.equal(backupOverdueDays(null, null, 7, nowD), 0);
  assert.equal(backupOverdueDays(at(14), null, 1, nowD), 1);
  assert.equal(backupOverdueDays(at(14), null, 0, nowD), 1); // 범위 밖 → 1일
  assert.equal(backupOverdueDays(at(1), null, 99, nowD), 0); // 범위 밖 → 30일
  assert.match(backupFileName(new Date(2026, 11, 9, 8, 5)), /^recitation-backup-20261209-0805\.rbak$/);
});

test('TC-REL-005: SHA-256 16진', async () => {
  assert.equal(await sha256Hex(new TextEncoder().encode('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('SEC-005: 앱 파일 확장자 — Android가 붙인 .zip·중복 번호 허용, 다른 확장자 거부', async () => {
  const { hasAppExtension, APP_FILE_TYPE } = await import('../src/data/zip.js');
  for (const n of ['recitation-backup-20261212-0900.rbak', 'a.RBAK', 'a.rbak.zip', 'a (1).rbak', 'a.rbak (2)', 'a.rbak (1).zip']) assert.ok(hasAppExtension(n, 'rbak'), n);
  for (const n of ['a.zip', 'a.rpkg', 'a.rbak.txt', 'rbak', '', 'a.rbakx']) assert.ok(!hasAppExtension(n, 'rbak'), n);
  assert.ok(hasAppExtension('pkg.rpkg.zip', 'rpkg'));
  // application/zip이면 Android MediaStore가 이름 끝에 .zip을 붙인다.
  assert.equal(APP_FILE_TYPE, 'application/octet-stream');
  const { appFileAccept } = await import('../src/ui/components/saveFile.js');
  // Android: 비우면 사진 선택 창이 뜨므로 MIME으로 문서 선택 창을 연다
  assert.equal(appFileAccept('rbak', 'Mozilla/5.0 (Linux; Android 13; SM-S911N) Chrome/131'), 'application/octet-stream,application/zip,application/x-zip-compressed,.rbak,.zip');
  assert.equal(appFileAccept(['rpkg', 'rbak'], 'Mozilla/5.0 (Windows NT 10.0) Chrome/131'), '.rpkg,.rbak,.zip');
  assert.equal(appFileAccept('rbak', 'Mozilla/5.0 (Windows NT 10.0) Chrome/131'), '.rbak,.zip');
});
