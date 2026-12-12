/**
 * 백업·복원(SRS-REL-004/005, SRS-DAT-011, SRS-SEC-001/005/006).
 *
 * 백업 파일(.rbak) = ZIP:
 *   manifest.json                형식·앱 버전·스키마 버전·생성일·저장소별 건수·파일 목록(경로·크기·SHA-256)
 *   db/<저장소>/<0001>.json       IndexedDB 저장소 레코드 배열(저장소마다 CHUNK건씩 나눔)
 *   files/<OPFS 경로>             원본(originals/)·녹음(recordings/)·음성 캐시(audio/, 선택) 파일
 * 기기 내 음성 모델(voice_models, OPFS models/)은 다시 내려받을 수 있는 기기별 파일이라 넣지 않는다.
 * API 키 등 비밀 설정(isSecretSetting)은 어떤 경우에도 넣지 않는다(SEC-001, DAT-011 ②).
 *
 * 백업 처리 로직(스트리밍): 모든 저장소를 한 읽기 트랜잭션으로 읽어(일관된 시점) 저장소 조각 → 파일 순으로
 * 항목을 1개씩 워커에서 인코딩(CRC·압축·SHA-256)해 OPFS tmp/의 .rbak에 바로 쓴다. 메모리에는 항목 1개만 둔다.
 *
 * 복원 처리 로직:
 * 1. 검증(아무것도 바꾸기 전): 확장자·크기(≤1GB)·ZIP 시그니처 → 중앙 디렉터리 한도(SEC-006) → manifest 형식·버전
 *    → 저장소 조각의 SHA-256. 스키마 버전이 현재보다 높으면 거부, 낮으면 그 버전의 임시 DB에 넣고 현재 버전으로
 *    올려(db.js upgrade 재사용) 마이그레이션한 레코드를 쓴다.
 * 2. 파일 적재: 파일마다 SHA-256을 확인하며 OPFS 원래 경로에 쓴다. 같은 경로에 내용이 다른 기존 파일이 있으면
 *    먼저 OPFS 임시 스냅샷(snapshot/)으로 옮겨 둔다. 확인 실패 시 새로 쓴 파일을 지우고 스냅샷을 되돌린다.
 * 3. IndexedDB 교체: 백업 대상 저장소 전부를 한 readwrite 트랜잭션에서 비우고 채운다(실패 시 자동 롤백 = 원래 상태).
 *    기기별 설정(마지막 백업 시각 등)과 비밀 설정은 현재 기기 값을 유지한다.
 * 4. 성공하면 새 file_meta가 가리키지 않는 옛 파일과 스냅샷을 지운다.
 */
import { DB_VERSION, STORES, openDbAt, promisify } from './db.js';
import { transaction, KeyedError, now } from './repository.js';
import { log } from './log.js';
import { ZipWriter, ZipError, openZipBlob, encodeEntry, decodeEntry, sha256Hex, safeEntryName, ZIP_LIMITS, APP_FILE_TYPE, hasAppExtension } from './zip.js';

import { APP_VERSION } from './version.js';

export { APP_VERSION };
/** 백업 형식 이름·버전. */
export const BACKUP_FORMAT = 'rbak';
export const BACKUP_FORMAT_VERSION = 1;
/** 기기별 저장소(백업에 넣지 않고, 복원해도 현재 기기 값 유지): 설치 모델, 이 기기의 API 사용량·로그. */
export const BACKUP_EXCLUDED_STORES = Object.freeze([STORES.voiceModels, STORES.apiUsage, STORES.logs]);
/** 백업·복원 대상 저장소. */
export const BACKUP_STORES = Object.freeze(Object.values(STORES).filter((s) => !BACKUP_EXCLUDED_STORES.includes(s)));
/** 백업 대상 OPFS 디렉터리(file_meta 경로 앞부분). */
export const BACKUP_FILE_DIRS = Object.freeze(['originals', 'recordings', 'audio']);
/** 저장소 조각 크기(레코드 수). */
export const CHUNK = 2000;
/** 기기마다 따로 두는 설정 키(백업에 넣지 않고, 복원해도 현재 기기 값 유지). backup.saveFolder는 0.26.2~0.26.3이 남긴 폴더 핸들. */
export const DEVICE_SETTINGS = Object.freeze(['notice.lastBackupAt', 'notice.installedAt', 'voice.mp3CharsPerSec', 'backup.saveFolder']);
/** 백업 알림 주기 범위(P-23). */
export const BACKUP_REMIND_DAYS = Object.freeze({ min: 1, max: 30, def: 7 });

/**
 * 비밀 설정(API 키 등) 여부. secret.·api. 그룹이거나 이름이 key로 끝나거나 apikey·token·password를 담으면 비밀로 본다(SEC-001).
 * @param {string} key
 */
export const isSecretSetting = (key) => /(^secret\.|^api\.|apikey|api_key|key$|token|password)/i.test(String(key));

const enc = new TextEncoder();
const pad = (n) => String(n).padStart(4, '0');

/**
 * 저장소 레코드를 백업 항목(조각)으로 나눈다(순수 함수).
 * settings는 비밀·기기별 키를, includeAudioCache가 false면 audio 저장소와 audio/ file_meta를 뺀다.
 * @param {Record<string, any[]>} data 저장소 이름 → 레코드
 * @param {{ includeAudioCache: boolean }} opt
 * @returns {{ entries: { name: string, store: string, records: any[] }[], counts: Record<string, number>, fileMetas: any[] }}
 */
export function planBackup(data, opt) {
  const entries = [];
  const counts = {};
  let fileMetas = [];
  for (const store of BACKUP_STORES) {
    let rows = data[store] || [];
    if (store === STORES.settings) rows = rows.filter((r) => !isSecretSetting(r.key) && !DEVICE_SETTINGS.includes(r.key));
    if (!opt.includeAudioCache && store === STORES.audio) rows = [];
    if (store === STORES.fileMeta) {
      rows = rows.filter((m) => {
        const dir = String(m.opfs_path).split('/')[0];
        if (dir === 'audio' && !opt.includeAudioCache) return false;
        return BACKUP_FILE_DIRS.includes(dir);
      });
      fileMetas = rows;
    }
    counts[store] = rows.length;
    for (let i = 0; i < rows.length; i += CHUNK) {
      entries.push({ name: `db/${store}/${pad(i / CHUNK + 1)}.json`, store, records: rows.slice(i, i + CHUNK) });
    }
  }
  return { entries, counts, fileMetas };
}

/**
 * manifest 검증(순수 함수). 문제가 있으면 KeyedError.
 * @param {any} m manifest.json 내용
 * @param {string[]} zipNames ZIP 항목 이름
 * @param {number} [schemaNow] 현재 스키마 버전
 */
export function validateManifest(m, zipNames, schemaNow = DB_VERSION) {
  const bad = () => new KeyedError('backup.err.manifest');
  if (!m || typeof m !== 'object' || m.format !== BACKUP_FORMAT) throw bad();
  if (!Number.isInteger(m.format_version) || m.format_version < 1) throw bad();
  if (m.format_version > BACKUP_FORMAT_VERSION) throw new KeyedError('backup.err.newer', { version: m.app_version || '?' });
  if (!Number.isInteger(m.schema_version) || m.schema_version < 1) throw bad();
  if (m.schema_version > schemaNow) throw new KeyedError('backup.err.newer', { version: m.app_version || '?' });
  if (!m.stores || typeof m.stores !== 'object' || !Array.isArray(m.files)) throw bad();
  for (const s of Object.keys(m.stores)) if (!BACKUP_STORES.includes(s)) throw bad();
  const listed = new Set();
  for (const f of m.files) {
    if (!f || typeof f.path !== 'string' || !safeEntryName(f.path) || !/^[0-9a-f]{64}$/.test(f.sha256) || !Number.isInteger(f.size)) throw bad();
    if (!f.path.startsWith('db/') && !BACKUP_FILE_DIRS.some((d) => f.path.startsWith(`files/${d}/`))) throw bad();
    if (f.path.startsWith('files/') && f.path.split('/').length !== 3) throw bad();
    listed.add(f.path);
  }
  // ZIP 항목과 manifest 목록이 정확히 같아야 한다(누락·끼워 넣기 거부).
  const names = zipNames.filter((n) => n !== 'manifest.json');
  if (names.length !== listed.size || names.some((n) => !listed.has(n))) throw new KeyedError('backup.err.corrupt');
}

/**
 * 백업 알림 필요 여부(순수 함수, REL-004 ③). 마지막 백업(없으면 설치 시각)부터 days일 이상 지났으면 경과 일수, 아니면 0.
 * @param {string | null} lastAt
 * @param {string | null} installedAt
 * @param {number} days
 * @param {Date} [nowDate]
 */
export function backupOverdueDays(lastAt, installedAt, days, nowDate = new Date()) {
  const from = lastAt || installedAt;
  if (!from) return 0;
  const d = Number(days);
  const n = Math.max(BACKUP_REMIND_DAYS.min, Math.min(BACKUP_REMIND_DAYS.max, Number.isFinite(d) ? Math.round(d) : BACKUP_REMIND_DAYS.def));
  const elapsed = Math.floor((nowDate.getTime() - new Date(from).getTime()) / 86400000);
  return elapsed >= n ? elapsed : 0;
}

/** 백업 파일 이름(기기 시각). */
export function backupFileName(d = new Date()) {
  const p2 = (n) => String(n).padStart(2, '0');
  return `recitation-backup-${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}.rbak`;
}

// ---------------------------------------------------------------------------
// 인코딩 워커(SRS-PRF-004). Worker가 없는 환경(Node 시험)에서는 같은 스레드에서 계산한다.

function createCodec() {
  let worker = null;
  try {
    if (typeof Worker !== 'undefined') worker = new Worker(new URL('./zipWorker.js', import.meta.url), { type: 'module' });
  } catch { worker = null; }
  if (!worker) {
    return {
      encode: async (bytes, compress) => ({ ...(await encodeEntry(bytes, compress)), sha256: await sha256Hex(bytes) }),
      decode: async (data, entry) => { const bytes = await decodeEntry(data, entry); return { bytes, sha256: await sha256Hex(bytes) }; },
      close() {},
    };
  }
  let seq = 0;
  const waiting = new Map();
  worker.onmessage = ({ data }) => {
    const w = waiting.get(data.id);
    waiting.delete(data.id);
    if (data.error) w.reject(new ZipError(data.error)); else w.resolve(data);
  };
  worker.onerror = (e) => { for (const w of waiting.values()) w.reject(e); waiting.clear(); };
  const call = (msg, transfer) => new Promise((resolve, reject) => {
    const id = ++seq;
    waiting.set(id, { resolve, reject });
    worker.postMessage({ id, ...msg }, transfer);
  });
  return {
    encode: (bytes, compress) => call({ op: 'encode', bytes, compress }, [bytes.buffer]),
    decode: (data, entry) => call({ op: 'decode', data, entry }, [data.buffer]),
    close: () => worker.terminate(),
  };
}

// ---------------------------------------------------------------------------
// OPFS 도우미

const opfsRoot = () => navigator.storage.getDirectory();

/** 경로의 디렉터리 핸들(없으면 create에 따라 만든다). */
async function dirOf(path, create) {
  const parts = path.split('/');
  let dir = await opfsRoot();
  for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p, { create });
  return { dir, name: parts[parts.length - 1] };
}

/** @returns {Promise<File | null>} */
async function opfsFile(path) {
  try {
    const { dir, name } = await dirOf(path, false);
    return await (await dir.getFileHandle(name)).getFile();
  } catch { return null; }
}

async function opfsWrite(path, data) {
  const { dir, name } = await dirOf(path, true);
  const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
  await w.write(data);
  await w.close();
}

async function opfsRemove(path, recursive = false) {
  try {
    const { dir, name } = await dirOf(path, false);
    await dir.removeEntry(name, { recursive });
  } catch { /* 없음 */ }
}

/** 디렉터리 안 파일 이름 목록(없으면 빈 배열). */
async function opfsList(dirName) {
  try {
    const dir = await (await opfsRoot()).getDirectoryHandle(dirName);
    const names = [];
    for await (const [name, h] of dir.entries()) if (h.kind === 'file') names.push(name);
    return names;
  } catch { return []; }
}

/** 작은 쓰기를 모아 4MB 단위로 내보내는 sink. */
function bufferedSink(write) {
  const LIMIT = 4 * 1024 * 1024;
  let parts = [];
  let size = 0;
  const flush = async () => {
    if (!size) return;
    const b = new Blob(parts);
    parts = [];
    size = 0;
    await write(b);
  };
  return {
    async write(bytes) {
      parts.push(bytes);
      size += bytes.length;
      if (size >= LIMIT) await flush();
    },
    flush,
  };
}

/** 이전 백업이 tmp/에 남긴 .rbak을 지운다(앱 시작·새 백업 때). */
export async function cleanupBackupTemp() {
  if (!navigator.storage?.getDirectory) return;
  for (const n of await opfsList('tmp')) if (n.endsWith('.rbak')) await opfsRemove(`tmp/${n}`);
}

// ---------------------------------------------------------------------------
// 백업

/**
 * 백업 파일을 만든다(REL-004). 결과 File은 OPFS tmp/에 있는 디스크 파일이다(공유·다운로드 후 다음 백업 때 정리).
 * @param {{ includeAudioCache?: boolean, onProgress?: (p: { done: number, total: number }) => void }} [opt]
 * @returns {Promise<{ file: File, manifest: any }>}
 */
export async function createBackup(opt = {}) {
  const includeAudioCache = !!opt.includeAudioCache;
  // 1. 모든 저장소를 한 트랜잭션에서 읽는다(일관된 시점).
  const data = await transaction([...BACKUP_STORES], 'readonly', async (tx) => {
    const out = {};
    await Promise.all(BACKUP_STORES.map(async (s) => { out[s] = await promisify(tx.objectStore(s).getAll()); }));
    return out;
  });
  const plan = planBackup(data, { includeAudioCache });
  const total = plan.entries.length + plan.fileMetas.length + 1;
  let done = 0;
  const tick = () => opt.onProgress?.({ done: ++done, total });

  await cleanupBackupTemp();
  const name = backupFileName();
  const path = `tmp/${name}`;
  const { dir } = await dirOf(path, true);
  const handle = await dir.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  const sink = bufferedSink((b) => writable.write(b));
  const codec = createCodec();
  const files = [];
  const missing = [];
  try {
    const zip = new ZipWriter(sink);
    const add = async (entryName, bytes, compress) => {
      const r = await codec.encode(bytes, compress);
      await zip.add(entryName, null, { encoded: r });
      files.push({ path: entryName, size: r.size, sha256: r.sha256 });
    };
    for (const e of plan.entries) {
      await add(e.name, enc.encode(JSON.stringify(e.records)), true);
      tick();
    }
    // 2. OPFS 파일: 이미 압축된 음성(webm·ogg·mp3)과 원본(docx·pdf)은 저장으로, 그 밖(wav·txt)은 압축한다.
    for (const m of plan.fileMetas) {
      const f = await opfsFile(m.opfs_path);
      if (!f) { missing.push(m.opfs_path); tick(); continue; }
      const compress = /\.(wav|txt|bin)$/i.test(m.opfs_path);
      await add(`files/${m.opfs_path}`, new Uint8Array(await f.arrayBuffer()), compress);
      tick();
    }
    const counts = {};
    for (const s of BACKUP_STORES) counts[s] = plan.counts[s];
    const manifest = {
      format: BACKUP_FORMAT, format_version: BACKUP_FORMAT_VERSION, app_version: APP_VERSION, schema_version: DB_VERSION,
      created_at: now(), include_audio_cache: includeAudioCache, excluded_stores: [...BACKUP_EXCLUDED_STORES],
      stores: counts, files, missing_files: missing,
    };
    await zip.add('manifest.json', JSON.stringify(manifest, null, 1), { compress: true });
    tick();
    await zip.finish();
    await sink.flush();
    await writable.close();
    const file = await handle.getFile();
    log('INFO', 'op', 'backup created', { bytes: file.size, files: manifest.files.length, audio: includeAudioCache });
    return { file: new File([file], name, { type: APP_FILE_TYPE }), manifest };
  } catch (err) {
    await writable.abort?.().catch(() => {});
    await opfsRemove(path);
    throw err;
  } finally {
    codec.close();
  }
}

// ---------------------------------------------------------------------------
// 복원

/** ZipError → 사용자 오류 키. */
function zipErrorKey(e) {
  if (e instanceof KeyedError) return e;
  if (e instanceof ZipError) {
    if (e.cause === 'tooLarge') return new KeyedError('backup.err.size', { mb: ZIP_LIMITS.maxArchive / 1024 / 1024 });
    if (['tooMany', 'bomb', 'path'].includes(e.cause)) return new KeyedError('backup.err.unsafe');
  }
  return new KeyedError('backup.err.corrupt');
}

/**
 * 백업 파일 1차 검증(SEC-005): 확장자·크기·ZIP 시그니처. 내용 해석 전에 부른다.
 * @param {File} file
 */
export async function checkBackupFile(file) {
  if (!hasAppExtension(file.name, 'rbak')) throw new KeyedError('backup.err.ext');
  if (!file.size || file.size > ZIP_LIMITS.maxArchive) throw new KeyedError('backup.err.size', { mb: ZIP_LIMITS.maxArchive / 1024 / 1024 });
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  if (!(head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04)) throw new KeyedError('backup.err.signature');
}

/**
 * 백업 파일을 열어 검증하고 요약을 돌려준다(복원 확인 대화상자용). 데이터는 바꾸지 않는다.
 * @param {File} file
 * @returns {Promise<{ manifest: any, zip: Awaited<ReturnType<typeof openZipBlob>> }>}
 */
export async function inspectBackup(file) {
  await checkBackupFile(file);
  let zip;
  let manifest;
  try {
    zip = await openZipBlob(file);
    const text = await zip.text('manifest.json');
    if (text == null) throw new KeyedError('backup.err.manifest');
    try { manifest = JSON.parse(text); } catch { throw new KeyedError('backup.err.manifest'); }
  } catch (e) { throw zipErrorKey(e); }
  validateManifest(manifest, zip.names);
  return { manifest, zip };
}

/**
 * 이전 스키마 버전 레코드를 임시 DB에서 현재 버전으로 마이그레이션한다.
 * @param {Record<string, any[]>} records
 * @param {number} fromVersion
 */
async function migrateRecords(records, fromVersion) {
  const name = 'recitation-restore-tmp';
  await promisify(indexedDB.deleteDatabase(name)).catch(() => {});
  try {
    const oldDb = await openDbAt(name, fromVersion);
    const names = [...oldDb.objectStoreNames].filter((s) => records[s]?.length);
    if (names.length) {
      await new Promise((resolve, reject) => {
        const tx = oldDb.transaction(names, 'readwrite');
        for (const s of names) for (const r of records[s]) tx.objectStore(s).put(r);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    }
    oldDb.close();
    const db = await openDbAt(name, DB_VERSION);
    const out = {};
    await new Promise((resolve, reject) => {
      const tx = db.transaction([...BACKUP_STORES], 'readonly');
      for (const s of BACKUP_STORES) tx.objectStore(s).getAll().onsuccess = (e) => { out[s] = e.target.result; };
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    return out;
  } finally {
    await promisify(indexedDB.deleteDatabase(name)).catch(() => {});
  }
}

/**
 * 백업을 복원한다(REL-005). 실패하면 기존 데이터는 그대로다.
 * 끝나면 화면은 앱을 다시 불러와 메모리 상태(설정 등)를 새로 읽어야 한다.
 * @param {File} file
 * @param {{ onProgress?: (p: { done: number, total: number }) => void, inspected?: Awaited<ReturnType<typeof inspectBackup>> }} [opt]
 * @returns {Promise<{ manifest: any, stores: Record<string, number>, files: number }>}
 */
export async function restoreBackup(file, opt = {}) {
  const { manifest, zip } = opt.inspected || await inspectBackup(file);
  const total = manifest.files.length + 1;
  let done = 0;
  const tick = () => opt.onProgress?.({ done: ++done, total });
  const codec = createCodec();
  const sha = new Map(manifest.files.map((f) => [f.path, f]));
  /** 항목을 풀고 manifest의 크기·SHA-256과 대조한다. */
  const readVerified = async (path) => {
    let r;
    // 항목 데이터의 CRC·해제 실패는 내용 손상·변조이므로 체크섬 오류로 알린다.
    try { r = await codec.decode(await zip.raw(path), zip.entries.get(path)); } catch (e) { throw e instanceof ZipError && e.cause === 'corrupt' ? new KeyedError('backup.err.checksum') : zipErrorKey(e); }
    const f = sha.get(path);
    if (r.bytes.length !== f.size || r.sha256 !== f.sha256) throw new KeyedError('backup.err.checksum');
    return r.bytes;
  };

  /** @type {string[]} 이번 복원이 새로 만든 파일 */
  const written = [];
  /** @type {string[]} 스냅샷으로 옮긴 기존 파일 */
  const snapped = [];
  const SNAP = 'snapshot';
  try {
    // 1. 저장소 레코드(검증 포함)
    let records = {};
    for (const s of BACKUP_STORES) records[s] = [];
    const dec = new TextDecoder();
    for (const f of manifest.files) {
      if (!f.path.startsWith('db/')) continue;
      const store = f.path.split('/')[1];
      if (!BACKUP_STORES.includes(store)) throw new KeyedError('backup.err.manifest');
      let rows;
      try { rows = JSON.parse(dec.decode(await readVerified(f.path))); } catch (e) { throw e instanceof KeyedError ? e : new KeyedError('backup.err.corrupt'); }
      if (!Array.isArray(rows)) throw new KeyedError('backup.err.corrupt');
      records[store].push(...rows);
      tick();
    }
    for (const [s, n] of Object.entries(manifest.stores)) if (records[s].length !== n) throw new KeyedError('backup.err.corrupt');
    records[STORES.settings] = records[STORES.settings].filter((r) => !isSecretSetting(r.key) && !DEVICE_SETTINGS.includes(r.key));
    if (manifest.schema_version < DB_VERSION) records = await migrateRecords(records, manifest.schema_version);

    // 2. 파일 적재. 같은 경로·같은 크기·같은 해시의 기존 파일은 그대로 둔다.
    await opfsRemove(SNAP, true);
    const current = await transaction([STORES.fileMeta], 'readonly', (tx) => promisify(tx.objectStore(STORES.fileMeta).getAll()));
    const curByPath = new Map(current.map((m) => [m.opfs_path, m]));
    for (const f of manifest.files) {
      if (!f.path.startsWith('files/')) continue;
      const path = f.path.slice('files/'.length);
      const bytes = await readVerified(f.path);
      const existing = await opfsFile(path);
      if (existing) {
        const cur = curByPath.get(path);
        if (cur && cur.sha256 === f.sha256 && existing.size === f.size) { tick(); continue; }
        await opfsWrite(`${SNAP}/${path}`, existing);
        snapped.push(path);
      } else written.push(path);
      await opfsWrite(path, bytes);
      tick();
    }

    // 3. IndexedDB 교체(한 트랜잭션). 비밀·기기별 설정은 현재 값을 남긴다.
    const counts = {};
    await transaction([...BACKUP_STORES], 'readwrite', async (tx) => {
      const keep = (await promisify(tx.objectStore(STORES.settings).getAll()))
        .filter((r) => isSecretSetting(r.key) || DEVICE_SETTINGS.includes(r.key));
      for (const s of BACKUP_STORES) {
        const os = tx.objectStore(s);
        os.clear();
        const rows = s === STORES.settings ? [...records[s], ...keep] : records[s];
        for (const r of rows) os.put(r);
        counts[s] = records[s].length;
      }
    });

    // 4. 정리: 새 file_meta가 가리키지 않는 옛 파일, 스냅샷.
    const keepPaths = new Set(records[STORES.fileMeta].map((m) => m.opfs_path));
    for (const dir of BACKUP_FILE_DIRS) {
      for (const n of await opfsList(dir)) if (!keepPaths.has(`${dir}/${n}`)) await opfsRemove(`${dir}/${n}`);
    }
    await opfsRemove(SNAP, true);
    tick();
    log('INFO', 'op', 'backup restored', { schema: manifest.schema_version ?? null, files: manifest.files.length });
    return { manifest, stores: counts, files: manifest.files.filter((f) => f.path.startsWith('files/')).length };
  } catch (err) {
    log('ERROR', 'op', 'restore failed', { error: err?.key || err?.name || 'error' });
    // 되돌리기: 새로 쓴 파일 삭제, 스냅샷 복귀.
    for (const p of written) await opfsRemove(p);
    for (const p of snapped) {
      const f = await opfsFile(`${SNAP}/${p}`);
      if (f) await opfsWrite(p, f);
    }
    await opfsRemove(SNAP, true);
    throw err instanceof KeyedError ? err : Object.assign(new KeyedError('backup.err.failed'), { cause: err });
  } finally {
    codec.close();
  }
}
