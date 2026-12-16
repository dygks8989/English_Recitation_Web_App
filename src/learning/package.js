/**
 * 패키지 삭제·내보내기·가져오기·무결성 검사(SRS-PKG-010~014, SRS-ERR-011).
 *
 * 패키지 = 원문 1건(문서·장절·문단·문장·개정 이력) + 학습 패키지 + 콘텐츠(단계·연결·문항) + 음성 캐시(선택) + 학습 이력(선택).
 *
 * .rpkg 파일(ZIP):
 *   manifest.json   형식·형식 버전·앱 버전·스키마 버전·생성일·패키지 ID·포함 옵션·파일별 크기와 SHA-256
 *   data.json       { package_id, stores: { 저장소 이름: 레코드[] } } 원문·구조·콘텐츠·문항·패키지 설정
 *   audio/<파일>    음성 캐시 파일(선택). data.json의 audio·file_meta가 가리킨다.
 *   history.json    { stores: { learning_history, writing_attempts, speech_attempts, quiz_results } } (선택)
 * 원본 파일(originals/)과 녹음 파일은 넣지 않는다(문서 레코드의 원본 참조는 비우고, 이력의 녹음 ID는 파일 없는 녹음으로 남는다).
 *
 * 가져오기 처리 로직(PKG-012~014):
 * 1. 검사(inspectPackage, 데이터 불변): 확장자·크기·ZIP 시그니처 → (1) ZIP 구조·manifest 필수 항목 → (2) 형식·스키마 버전
 *    → (3) 파일별 크기·SHA-256(음성 파일은 이때 OPFS tmp/rpkg-import/에 풀어 둔다) → (4) JSON 스키마 → (5) 참조 관계.
 *    다섯 항목 결과를 보고서로 돌려주고, 하나라도 실패하면 가져오기를 하지 않는다(E-PKG-001).
 * 2. 반영(importPackage): 같은 패키지(또는 원문) ID가 있으면 [새 패키지(ID 재부여) / 덮어쓰기 / 취소].
 *    음성 파일은 항상 새 파일 ID·경로로 임시 디렉터리에서 audio/로 복사하고, 레코드는 한 IndexedDB 트랜잭션으로 쓴다.
 *    덮어쓰기는 같은 트랜잭션에서 기존 패키지 레코드를 먼저 지운다. 숙련도·일별 요약은 같은 트랜잭션에서 다시 계산한다.
 * 3. 실패하면 새로 쓴 음성 파일과 임시 디렉터리를 지운다(트랜잭션은 자동 롤백 → 기존 데이터 불변). 성공하면 덮어쓴
 *    패키지의 옛 음성·원본 파일과 임시 디렉터리를 지운다.
 */
import {
  transaction, promisify, newId, now, KeyedError, STORES, log, deleteFile, DB_VERSION,
  ZipWriter, openZipBlob, ZIP_LIMITS, APP_FILE_TYPE, hasAppExtension, safeEntryName, bytesSha256, opfsRead, opfsWrite, opfsRemove, APP_VERSION,
  listAllCategories, categoryMap, resolveCategoriesInTx,
} from '../data/index.js';
import { selectHistory, readRawInTx, writeDerivedInTx, RAW_DERIVED_STORES } from './erase.js';

const S = STORES;

/** .rpkg 형식 이름·버전. */
export const PKG_FORMAT = 'rpkg';
export const PKG_FORMAT_VERSION = 1;
/** 가져올 수 있는 가장 낮은 스키마 버전(음성 캐시 저장소가 생긴 v8 이후 패키지 저장소 형식은 같다). */
export const PKG_MIN_SCHEMA = 8;
/** data.json에 담는 저장소. */
export const PKG_DATA_STORES = Object.freeze([
  S.documents, S.chapters, S.paragraphs, S.sentences, S.sentenceRevisions, S.packages,
  S.contents, S.contentSentences, S.contentSteps, S.stepSentences, S.quizzes, S.audio, S.fileMeta, S.sentenceNotes,
  S.translations, S.reading, S.summaries,
]);
/** 나중에 추가된 저장소: 이전 패키지에 없으면 빈 목록으로 본다. */
const PKG_OPTIONAL_STORES = Object.freeze([S.sentenceNotes, S.translations, S.reading, S.summaries]);
/** history.json에 담는 저장소. */
export const PKG_HISTORY_STORES = Object.freeze([S.learningHistory, S.writingAttempts, S.speechAttempts, S.quizResults]);
/** 가져오기 임시 디렉터리(OPFS). */
export const PKG_TMP = 'tmp/rpkg-import';
/** 무결성 검사 항목(PKG-013 순서). */
export const PKG_CHECKS = Object.freeze(['structure', 'version', 'hash', 'schema', 'refs']);

/** 저장소별 필수 필드(JSON 스키마 검사). 값은 [필드, 형식] 목록. */
const REQUIRED = {
  [S.documents]: [['id', 'string'], ['title', 'string']],
  [S.chapters]: [['id', 'string'], ['document_id', 'string']],
  [S.paragraphs]: [['id', 'string'], ['document_id', 'string']],
  [S.sentences]: [['id', 'string'], ['document_id', 'string'], ['text', 'string']],
  [S.sentenceNotes]: [['sentence_id', 'string'], ['document_id', 'string']],
  [S.translations]: [['sentence_id', 'string'], ['document_id', 'string']],
  [S.reading]: [['document_id', 'string']],
  [S.summaries]: [['package_id', 'string'], ['text', 'string']],
  [S.sentenceRevisions]: [['id', 'string'], ['sentence_id', 'string']],
  [S.packages]: [['id', 'string'], ['document_id', 'string'], ['name', 'string']],
  [S.contents]: [['id', 'string'], ['package_id', 'string'], ['name', 'string']],
  [S.contentSentences]: [['content_id', 'string'], ['sentence_id', 'string'], ['order_no', 'number']],
  [S.contentSteps]: [['id', 'string'], ['content_id', 'string']],
  [S.stepSentences]: [['step_id', 'string'], ['sentence_id', 'string'], ['order_no', 'number']],
  [S.quizzes]: [['id', 'string'], ['content_id', 'string']],
  [S.audio]: [['id', 'string'], ['cache_key', 'string'], ['file_id', 'string']],
  [S.fileMeta]: [['id', 'string'], ['opfs_path', 'string']],
  [S.learningHistory]: [['id', 'string'], ['started_at', 'string']],
  [S.writingAttempts]: [['id', 'string'], ['history_id', 'string']],
  [S.speechAttempts]: [['id', 'string'], ['history_id', 'string']],
  [S.quizResults]: [['id', 'string'], ['history_id', 'string']],
};

const enc = new TextEncoder();
const dec = new TextDecoder();
const childRange = (id) => IDBKeyRange.bound([id], [id, []]);

/** 파일 이름에 쓸 수 없는 문자를 바꾼 패키지 파일 이름. */
export function packageFileName(name, d = new Date()) {
  const base = String(name || 'package').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().slice(0, 60) || 'package';
  const p2 = (n) => String(n).padStart(2, '0');
  return `${base}-${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}.rpkg`;
}

// ---------------------------------------------------------------------------
// 읽기

/**
 * 트랜잭션 안에서 패키지에 속한 레코드를 모은다.
 * @param {IDBTransaction} tx
 * @param {string} packageId
 * @param {{ history?: boolean }} [opt]
 * @returns {Promise<{ data: Record<string, any[]>, history: Record<string, any[]> | null, original: any | null } | null>}
 *   original = 원문 원본 파일의 file_meta(내보내기에는 넣지 않는다)
 */
async function readPackageInTx(tx, packageId, opt = {}) {
  const os = (s) => tx.objectStore(s);
  const byIndex = (s, index, key) => promisify(os(s).index(index).getAll(key));
  const pkg = await promisify(os(S.packages).get(packageId));
  if (!pkg) return null;
  const doc = await promisify(os(S.documents).get(pkg.document_id));
  if (!doc) return null;
  const [chapters, paragraphs, sentences, contents, audio, notes, translations, reading, summary] = await Promise.all([
    byIndex(S.chapters, 'document_id', doc.id), byIndex(S.paragraphs, 'document_id', doc.id), byIndex(S.sentences, 'document_id', doc.id),
    byIndex(S.contents, 'package_id', pkg.id), byIndex(S.audio, 'document_id', doc.id), byIndex(S.sentenceNotes, 'document_id', doc.id),
    byIndex(S.translations, 'document_id', doc.id), promisify(os(S.reading).get(doc.id)), promisify(os(S.summaries).get(pkg.id)),
  ]);
  const sentIds = new Set(sentences.map((s) => s.id));
  const revisions = (await promisify(os(S.sentenceRevisions).getAll())).filter((r) => sentIds.has(r.sentence_id));
  const contentSentences = [], steps = [], stepSentences = [], quizzes = [];
  for (const c of contents) {
    contentSentences.push(...await promisify(os(S.contentSentences).getAll(childRange(c.id))));
    const st = await byIndex(S.contentSteps, 'content_id', c.id);
    steps.push(...st);
    for (const s of st) stepSentences.push(...await promisify(os(S.stepSentences).getAll(childRange(s.id))));
    quizzes.push(...await byIndex(S.quizzes, 'content_id', c.id));
  }
  const fileMeta = [];
  for (const a of audio) {
    const m = await promisify(os(S.fileMeta).get(a.file_id));
    if (m) fileMeta.push(m);
  }
  const original = doc.original_file_id ? (await promisify(os(S.fileMeta).get(doc.original_file_id))) || null : null;
  let history = null;
  if (opt.history) {
    const hist = [];
    for (const c of contents) hist.push(...await byIndex(S.learningHistory, 'content_id', c.id));
    // 패키지 평가·복습 이력(콘텐츠 없음)
    hist.push(...(await byIndex(S.learningHistory, 'package_id', pkg.id)).filter((x) => !x.content_id));
    // 이력이 많을 수 있어(수만 건) 이력마다 조회하지 않고 저장소를 한 번 읽어 거른다.
    const hids = new Set(hist.map((x) => x.id));
    const attemptsOf = async (s) => (hids.size ? (await promisify(os(s).getAll())).filter((a) => hids.has(a.history_id)) : []);
    history = {
      [S.learningHistory]: hist,
      [S.writingAttempts]: await attemptsOf(S.writingAttempts),
      [S.speechAttempts]: await attemptsOf(S.speechAttempts),
      [S.quizResults]: await attemptsOf(S.quizResults),
    };
  }
  return {
    data: {
      [S.documents]: [doc], [S.chapters]: chapters, [S.paragraphs]: paragraphs, [S.sentences]: sentences, [S.sentenceRevisions]: revisions,
      [S.packages]: [pkg], [S.contents]: contents, [S.contentSentences]: contentSentences, [S.contentSteps]: steps,
      [S.stepSentences]: stepSentences, [S.quizzes]: quizzes, [S.audio]: audio, [S.fileMeta]: fileMeta, [S.sentenceNotes]: notes,
      [S.translations]: translations, [S.reading]: reading ? [reading] : [], [S.summaries]: summary ? [summary] : [],
    },
    history,
    original,
  };
}

/**
 * 패키지 레코드를 읽는다(시험·점검용). 내보내기와 같은 범위.
 * @param {string} packageId
 * @param {{ history?: boolean }} [opt]
 */
export async function readPackage(packageId, opt = {}) {
  return transaction([...PKG_DATA_STORES, ...PKG_HISTORY_STORES], 'readonly', (tx) => readPackageInTx(tx, packageId, opt));
}

/**
 * 삭제 확인용 요약(PKG-010): 콘텐츠 수(편집본 제외)·학습 이력 수.
 * @param {string} packageId
 * @returns {Promise<{ contents: number, history: number, audio: number } | null>}
 */
export async function packageSummary(packageId) {
  return transaction([S.packages, S.documents, S.contents, S.learningHistory, S.audio], 'readonly', async (tx) => {
    const pkg = await promisify(tx.objectStore(S.packages).get(packageId));
    if (!pkg) return null;
    const contents = await promisify(tx.objectStore(S.contents).index('package_id').getAll(packageId));
    let history = 0;
    for (const c of contents) history += await promisify(tx.objectStore(S.learningHistory).index('content_id').count(c.id));
    history += (await promisify(tx.objectStore(S.learningHistory).index('package_id').getAll(packageId))).filter((x) => !x.content_id).length;
    const audio = await promisify(tx.objectStore(S.audio).index('document_id').count(pkg.document_id));
    return { contents: contents.filter((c) => !c.draft_of).length, history, audio };
  });
}

// ---------------------------------------------------------------------------
// 삭제(PKG-010)

/**
 * 트랜잭션 안에서 패키지 레코드(원문·구조·콘텐츠·음성 캐시·원본 file_meta)를 지운다. 학습 이력은 건드리지 않는다.
 * 단어장 문맥은 그대로 둔다(문장 사본 텍스트로 표시하고, 같은 패키지를 다시 가져오면 같은 문장 ID로 원문 연결이 살아난다).
 * 지운 문장의 숙련도 레코드는 지운다.
 * @returns {Promise<string[]>} 트랜잭션이 끝난 뒤 지울 OPFS 경로
 */
async function removePackageInTx(tx, rec) {
  const paths = [];
  const os = (s) => tx.objectStore(s);
  const del = (s, rows, key = (r) => r.id) => { for (const r of rows) os(s).delete(key(r)); };
  const d = rec.data;
  del(S.documents, d[S.documents]);
  del(S.chapters, d[S.chapters]);
  del(S.paragraphs, d[S.paragraphs]);
  del(S.sentences, d[S.sentences]);
  del(S.sentenceRevisions, d[S.sentenceRevisions]);
  del(S.packages, d[S.packages]);
  del(S.contents, d[S.contents]);
  del(S.contentSentences, d[S.contentSentences], (r) => [r.content_id, r.order_no]);
  del(S.contentSteps, d[S.contentSteps]);
  del(S.stepSentences, d[S.stepSentences], (r) => [r.step_id, r.order_no]);
  del(S.quizzes, d[S.quizzes]);
  del(S.audio, d[S.audio]);
  del(S.sentenceNotes, d[S.sentenceNotes] || [], (r) => r.sentence_id);
  del(S.translations, d[S.translations] || [], (r) => r.sentence_id);
  del(S.reading, d[S.reading] || [], (r) => r.document_id);
  del(S.summaries, d[S.summaries] || [], (r) => r.package_id);
  for (const m of [...d[S.fileMeta], ...(rec.original ? [rec.original] : [])]) {
    os(S.fileMeta).delete(m.id);
    paths.push(m.opfs_path);
  }
  const sentIds = new Set(d[S.sentences].map((s) => s.id));
  for (const id of sentIds) os(S.sentenceMastery).delete(id);
  return paths;
}

const DELETE_STORES = [...new Set([...PKG_DATA_STORES, ...RAW_DERIVED_STORES])];

/**
 * 패키지를 삭제한다(PKG-010, DAT-007). 패키지·원문·콘텐츠·음성 파일을 지우고, 학습 이력은 keepHistory(기본)면 남긴다.
 * 이력을 함께 지우면 숙련도·일별 요약을 남은 기록으로 다시 계산하고, 남은 기록이 쓰지 않는 녹음 파일도 지운다.
 * @param {string} packageId
 * @param {{ keepHistory?: boolean }} [opt]
 * @returns {Promise<{ contents: number, history: number, files: number }>}
 */
export async function deletePackage(packageId, opt = {}) {
  const keepHistory = opt.keepHistory !== false;
  let paths = [], recFiles = [], counts = { contents: 0, history: 0, files: 0 };
  await transaction(DELETE_STORES, 'readwrite', async (tx) => {
    const rec = await readPackageInTx(tx, packageId);
    if (!rec) throw new KeyedError('pkg.err.notFound');
    const contentIds = rec.data[S.contents].map((c) => c.id);
    counts.contents = rec.data[S.contents].filter((c) => !c.draft_of).length;
    if (!keepHistory) {
      const raw = await readRawInTx(tx);
      const picked = selectHistory(raw, { contentIds, packageId });
      for (const id of picked.history) tx.objectStore(S.learningHistory).delete(id);
      for (const a of raw.attempts) if (picked.attempts.has(a.id)) tx.objectStore(a._store).delete(a.id);
      await writeDerivedInTx(tx, {
        history: raw.history.filter((x) => !picked.history.has(x.id)),
        attempts: raw.attempts.filter((a) => !picked.attempts.has(a.id)),
        wordResults: raw.wordResults,
      });
      recFiles = picked.files;
      counts.history = picked.history.size;
    }
    paths = await removePackageInTx(tx, rec);
  });
  for (const p of paths) await opfsRemove(p);
  for (const id of recFiles) await deleteFile(id).catch(() => {});
  counts.files = paths.length + recFiles.length;
  log('INFO', 'op', 'package deleted', { package_id: packageId, keep_history: keepHistory, contents: counts.contents, history: counts.history });
  return counts;
}

// ---------------------------------------------------------------------------
// 내보내기(PKG-011)

/**
 * 패키지를 .rpkg 파일로 만든다.
 * @param {string} packageId
 * @param {{ audio?: boolean, history?: boolean }} [opt] 음성 캐시·학습 이력 포함 여부
 * @returns {Promise<{ file: File, manifest: any }>}
 */
export async function exportPackage(packageId, opt = {}) {
  const includeAudio = !!opt.audio, includeHistory = !!opt.history;
  const rec = await transaction([...PKG_DATA_STORES, ...PKG_HISTORY_STORES], 'readonly', (tx) => readPackageInTx(tx, packageId, { history: includeHistory }));
  if (!rec) throw new KeyedError('pkg.err.notFound');
  const data = { ...rec.data };
  // 원본 파일은 넣지 않는다: 문서의 원본 참조를 비운다.
  data[S.documents] = data[S.documents].map((d) => ({ ...d, original_path: null, original_file_id: null }));
  /** @type {{ meta: any, file: File }[]} */
  const audioFiles = [];
  if (includeAudio) {
    const metaById = new Map(data[S.fileMeta].map((m) => [m.id, m]));
    const keepAudio = [];
    for (const a of data[S.audio]) {
      const m = metaById.get(a.file_id);
      const f = m && await opfsRead(m.opfs_path);
      if (!f) continue; // 파일이 없는 캐시는 빼고 내보낸다
      keepAudio.push(a);
      audioFiles.push({ meta: m, file: f });
    }
    data[S.audio] = keepAudio;
    data[S.fileMeta] = audioFiles.map((x) => x.meta);
  } else {
    data[S.audio] = [];
    data[S.fileMeta] = [];
  }
  // 카테고리는 이 기기 ID라서 이름을 함께 넣어 가져오는 기기에서 이름으로 맞출 수 있게 한다(SRS-PKG-015).
  const catMap = categoryMap(await listAllCategories());
  const pkg = { ...data[S.packages][0] };
  pkg.category_defs = (pkg.categories || []).filter((id) => catMap.has(id)).map((id) => ({ id, name: catMap.get(id).name }));
  data[S.packages] = [pkg];
  const chunks = [];
  const zip = new ZipWriter({ write: (b) => { chunks.push(b); } });
  const files = [];
  const add = async (name, bytes, compress) => {
    await zip.add(name, bytes, { compress });
    files.push({ path: name, size: bytes.length, sha256: await bytesSha256(bytes) });
  };
  await add('data.json', enc.encode(JSON.stringify({ package_id: pkg.id, stores: data })), true);
  if (includeHistory) await add('history.json', enc.encode(JSON.stringify({ stores: rec.history })), true);
  for (const { meta, file } of audioFiles) {
    await add(`audio/${meta.opfs_path.split('/').pop()}`, new Uint8Array(await file.arrayBuffer()), /\.wav$/i.test(meta.opfs_path));
  }
  const manifest = {
    format: PKG_FORMAT, format_version: PKG_FORMAT_VERSION, app_version: APP_VERSION, schema_version: DB_VERSION,
    created_at: now(), package_id: pkg.id, name: pkg.name, include_audio: includeAudio, include_history: includeHistory, files,
  };
  await zip.add('manifest.json', JSON.stringify(manifest, null, 1), { compress: true });
  await zip.finish();
  const name = packageFileName(pkg.name);
  log('INFO', 'op', 'package exported', { package_id: pkg.id, audio: audioFiles.length, history: includeHistory });
  return { file: new File(chunks, name, { type: APP_FILE_TYPE }), manifest };
}

// ---------------------------------------------------------------------------
// 무결성 검사(PKG-013, 순수 함수)

/**
 * @typedef {{ key: string, params?: Record<string, any> }} PkgIssue
 * @typedef {{ id: string, status: 'pass'|'fail'|'skip', errors: PkgIssue[] }} PkgCheck
 */

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const MAX_ERRORS = 20;

/**
 * 무결성 검사 5항목. 앞 항목이 실패하면 그 뒤 항목은 건너뛴다(skip).
 * @param {{ manifest: any, names: string[], hashes: Map<string, { size: number, sha256: string }>,
 *   data: any, history: any, schemaNow?: number }} input
 *   names = ZIP 항목 이름, hashes = 실제로 푼 항목의 크기·SHA-256(manifest 제외), data/history = 파싱한 JSON(실패 시 undefined)
 * @returns {{ ok: boolean, checks: PkgCheck[] }}
 */
export function checkPackage(input) {
  const schemaNow = input.schemaNow ?? DB_VERSION;
  const checks = [];
  let failed = false;
  const run = (id, fn) => {
    if (failed) { checks.push({ id, status: 'skip', errors: [] }); return; }
    const errors = [];
    const add = (key, params) => { if (errors.length < MAX_ERRORS) errors.push(params ? { key, params } : { key }); };
    fn(add);
    if (errors.length) failed = true;
    checks.push({ id, status: errors.length ? 'fail' : 'pass', errors });
  };
  const m = input.manifest;

  // (1) ZIP 구조와 manifest 필수 항목
  run('structure', (add) => {
    if (!isObj(m)) { add('pkg.chk.noManifest'); return; }
    for (const k of ['format', 'format_version', 'app_version', 'schema_version', 'created_at', 'package_id', 'files']) {
      if (m[k] === undefined || m[k] === null || m[k] === '') add('pkg.chk.field', { field: k });
    }
    if (m.format !== undefined && m.format !== PKG_FORMAT) add('pkg.chk.format');
    if (!Array.isArray(m.files)) return;
    const listed = new Set();
    for (const f of m.files) {
      if (!isObj(f) || typeof f.path !== 'string' || !safeEntryName(f.path) || !Number.isInteger(f.size) || !/^[0-9a-f]{64}$/.test(String(f.sha256))) { add('pkg.chk.fileEntry'); continue; }
      if (!(f.path === 'data.json' || f.path === 'history.json' || /^audio\/[^/]+$/.test(f.path))) add('pkg.chk.unknownFile', { path: f.path });
      listed.add(f.path);
    }
    if (!listed.has('data.json')) add('pkg.chk.missing', { path: 'data.json' });
    if (m.include_history && !listed.has('history.json')) add('pkg.chk.missing', { path: 'history.json' });
    const names = input.names.filter((n) => n !== 'manifest.json');
    for (const n of names) if (!listed.has(n)) add('pkg.chk.unlisted', { path: n });
    for (const p of listed) if (!input.names.includes(p)) add('pkg.chk.missing', { path: p });
  });

  // (2) 형식 버전 호환성
  run('version', (add) => {
    if (!Number.isInteger(m.format_version) || m.format_version < 1) add('pkg.chk.formatVersion', { version: String(m.format_version) });
    else if (m.format_version > PKG_FORMAT_VERSION) add('pkg.chk.newer', { version: m.app_version });
    if (!Number.isInteger(m.schema_version) || m.schema_version < PKG_MIN_SCHEMA) add('pkg.chk.schemaOld', { version: String(m.schema_version) });
    else if (m.schema_version > schemaNow) add('pkg.chk.newer', { version: m.app_version });
  });

  // (3) 파일별 SHA-256
  run('hash', (add) => {
    for (const f of m.files) {
      const got = input.hashes.get(f.path);
      if (!got) add('pkg.chk.unreadable', { path: f.path });
      else if (got.size !== f.size || got.sha256 !== f.sha256) add('pkg.chk.hash', { path: f.path });
    }
  });

  // (4) JSON 스키마
  const d = input.data;
  const hist = input.history;
  run('schema', (add) => {
    if (!isObj(d) || !isObj(d.stores) || typeof d.package_id !== 'string') { add('pkg.chk.dataShape'); return; }
    if (d.package_id !== m.package_id) add('pkg.chk.packageId');
    const checkStores = (stores, names) => {
      for (const s of Object.keys(stores)) if (!names.includes(s)) add('pkg.chk.unknownStore', { store: s });
      for (const s of names) {
        if (stores[s] === undefined && PKG_OPTIONAL_STORES.includes(s)) continue;
        const rows = stores[s];
        if (!Array.isArray(rows)) { add('pkg.chk.storeShape', { store: s }); continue; }
        for (const r of rows) {
          if (!isObj(r)) { add('pkg.chk.record', { store: s, field: '-' }); continue; }
          for (const [k, type] of REQUIRED[s]) if (typeof r[k] !== type) { add('pkg.chk.record', { store: s, field: k }); break; }
        }
      }
    };
    checkStores(d.stores, PKG_DATA_STORES);
    if (Array.isArray(d.stores[S.packages]) && d.stores[S.packages].length !== 1) add('pkg.chk.one', { store: S.packages });
    if (Array.isArray(d.stores[S.documents]) && d.stores[S.documents].length !== 1) add('pkg.chk.one', { store: S.documents });
    if (m.include_history) {
      if (!isObj(hist) || !isObj(hist.stores)) add('pkg.chk.historyShape');
      else checkStores(hist.stores, PKG_HISTORY_STORES);
    }
    // 같은 저장소 안 ID 중복
    for (const s of PKG_DATA_STORES) {
      if (!Array.isArray(d.stores[s]) || !REQUIRED[s].some(([k]) => k === 'id')) continue;
      const ids = new Set();
      for (const r of d.stores[s]) { if (ids.has(r?.id)) add('pkg.chk.dupId', { store: s }); ids.add(r?.id); }
    }
  });

  // (5) 참조 관계: 콘텐츠→문장, 문장→문서, 음성→문장(+ 패키지·콘텐츠·단계·이력 연결)
  run('refs', (add) => {
    const st = d.stores;
    const doc = st[S.documents][0], pkg = st[S.packages][0];
    if (pkg.id !== d.package_id) add('pkg.chk.packageId');
    if (pkg.document_id !== doc.id) add('pkg.chk.ref', { from: 'packages', to: 'documents' });
    for (const s of [S.chapters, S.paragraphs, S.sentences]) {
      if (st[s].some((r) => r.document_id !== doc.id)) add('pkg.chk.ref', { from: s, to: 'documents' });
    }
    const sent = new Set(st[S.sentences].map((s) => s.id));
    if ((st[S.sentenceNotes] || []).some((r) => r.document_id !== doc.id || !sent.has(r.sentence_id))) add('pkg.chk.ref', { from: 'sentence_notes', to: 'sentences' });
    if ((st[S.translations] || []).some((r) => r.document_id !== doc.id || !sent.has(r.sentence_id))) add('pkg.chk.ref', { from: 'translations', to: 'sentences' });
    if ((st[S.reading] || []).some((r) => r.document_id !== doc.id || (r.bookmark && !sent.has(r.bookmark.sentence_id)))) add('pkg.chk.ref', { from: 'reading', to: 'sentences' });
    if ((st[S.summaries] || []).some((r) => r.package_id !== pkg.id)) add('pkg.chk.ref', { from: 'summaries', to: 'packages' });
    const contents = new Set(st[S.contents].map((c) => c.id));
    const steps = new Set(st[S.contentSteps].map((s) => s.id));
    if (st[S.sentenceRevisions].some((r) => !sent.has(r.sentence_id))) add('pkg.chk.ref', { from: 'sentence_revisions', to: 'sentences' });
    if (st[S.contents].some((c) => c.package_id !== pkg.id)) add('pkg.chk.ref', { from: 'contents', to: 'packages' });
    if (st[S.contents].some((c) => c.draft_of && !contents.has(c.draft_of))) add('pkg.chk.ref', { from: 'contents', to: 'contents' });
    if (st[S.contentSentences].some((r) => !contents.has(r.content_id) || !sent.has(r.sentence_id))) add('pkg.chk.ref', { from: 'content_sentences', to: 'sentences' });
    if (st[S.contentSteps].some((r) => !contents.has(r.content_id))) add('pkg.chk.ref', { from: 'content_steps', to: 'contents' });
    if (st[S.stepSentences].some((r) => !steps.has(r.step_id) || !sent.has(r.sentence_id))) add('pkg.chk.ref', { from: 'step_sentences', to: 'sentences' });
    if (st[S.quizzes].some((q) => !contents.has(q.content_id) || (q.step_id && !steps.has(q.step_id)))) add('pkg.chk.ref', { from: 'quizzes', to: 'contents' });
    if (st[S.quizzes].some((q) => Array.isArray(q.sentence_ids_json) && q.sentence_ids_json.some((x) => !sent.has(x)))) add('pkg.chk.ref', { from: 'quizzes', to: 'sentences' });
    const metas = new Map(st[S.fileMeta].map((f) => [f.id, f]));
    for (const a of st[S.audio]) {
      if ((a.sentence_id && !sent.has(a.sentence_id)) || (Array.isArray(a.sentence_ids) && a.sentence_ids.some((x) => !sent.has(x))) || (a.document_id && a.document_id !== doc.id)) {
        add('pkg.chk.ref', { from: 'audio', to: 'sentences' });
      }
      const f = metas.get(a.file_id);
      if (!f) add('pkg.chk.ref', { from: 'audio', to: 'file_meta' });
      else if (!input.names.includes(`audio/${String(f.opfs_path).split('/').pop()}`) || !/^audio\/[^/]+$/.test(f.opfs_path)) add('pkg.chk.audioFile', { path: f.opfs_path });
    }
    if (m.include_history) {
      const hs = hist.stores;
      const hids = new Set(hs[S.learningHistory].map((x) => x.id));
      // 콘텐츠 이력 또는 이 패키지의 평가·복습 이력(content_id 없음, package_id = 패키지)
      if (hs[S.learningHistory].some((x) => (x.content_id ? !contents.has(x.content_id) : x.package_id !== pkg.id))) add('pkg.chk.ref', { from: 'learning_history', to: 'contents' });
      for (const s of [S.writingAttempts, S.speechAttempts, S.quizResults]) {
        if (hs[s].some((x) => !hids.has(x.history_id))) add('pkg.chk.ref', { from: s, to: 'learning_history' });
      }
    }
  });
  return { ok: checks.every((c) => c.status === 'pass'), checks };
}

// ---------------------------------------------------------------------------
// ID 재부여(새 패키지로 가져오기)

const UUIDISH = /^[0-9a-zA-Z-]{8,}$/;

/**
 * 레코드 묶음의 ID를 새로 매긴다(순수 함수, map은 바깥에서 받은 old→new).
 * 문자열 값 중 ① ID와 같은 값 ② "단계ID:문장ID" 형식(⑨ 빈칸 문항) ③ "디렉터리/ID.확장자" 경로를 바꾼다.
 * @param {any} value
 * @param {Map<string, string>} map
 */
export function remapIds(value, map) {
  if (typeof value === 'string') {
    if (map.has(value)) return map.get(value);
    const c = value.indexOf(':');
    if (c > 0) {
      const a = value.slice(0, c), b = value.slice(c + 1);
      if (map.has(a) && map.has(b)) return `${map.get(a)}:${map.get(b)}`;
    }
    const p = /^([a-z]+)\/([^/.]+)(\.[a-z0-9]+)$/i.exec(value);
    if (p && map.has(p[2])) return `${p[1]}/${map.get(p[2])}${p[3]}`;
    return value;
  }
  if (Array.isArray(value)) return value.map((v) => remapIds(v, map));
  if (isObj(value)) {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = remapIds(v, map);
    return out;
  }
  return value;
}

/**
 * 묶음 안의 모든 레코드 ID(id 필드)로 old→new 표를 만든다. 오디오 파일 이름(file_meta 경로의 파일 이름)도 포함한다.
 * @param {Record<string, any[]>[]} groups
 * @param {() => string} [make]
 */
export function idMap(groups, make = newId) {
  const map = new Map();
  for (const g of groups) {
    for (const rows of Object.values(g || {})) {
      for (const r of rows) if (typeof r.id === 'string' && UUIDISH.test(r.id) && !map.has(r.id) && !r.id.includes(':')) map.set(r.id, make());
    }
  }
  return map;
}

// ---------------------------------------------------------------------------
// 가져오기(PKG-012/014)

/** .rpkg 1차 검증: 확장자·크기·ZIP 시그니처. */
export async function checkPackageFile(file) {
  if (!hasAppExtension(file.name, 'rpkg')) throw new KeyedError('pkg.err.ext');
  if (!file.size || file.size > ZIP_LIMITS.maxArchive) throw new KeyedError('pkg.err.size', { mb: ZIP_LIMITS.maxArchive / 1024 / 1024 });
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  if (!(head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04)) throw new KeyedError('pkg.err.signature');
}

/**
 * 가져올 파일을 검사한다(데이터 불변). 음성 파일은 검사하면서 OPFS 임시 디렉터리에 풀어 둔다.
 * 보고서가 실패면 임시 파일을 지운 뒤 돌려준다.
 * @param {File} file
 * @returns {Promise<{ report: { ok: boolean, checks: PkgCheck[] }, manifest: any, data: any, history: any,
 *   conflict: { pkg: any | null } | null, summary: { name: string, sentences: number, contents: number, audio: number, history: number } | null }>}
 */
export async function inspectPackage(file) {
  await checkPackageFile(file);
  await opfsRemove(PKG_TMP, true);
  let zip;
  try { zip = await openZipBlob(file); } catch { throw new KeyedError('pkg.err.zip'); }
  let manifest = null, data, history;
  const hashes = new Map();
  try { manifest = JSON.parse((await zip.text('manifest.json')) ?? 'null'); } catch { manifest = null; }
  const listed = Array.isArray(manifest?.files) ? manifest.files.filter((f) => f && typeof f.path === 'string' && zip.entries.has(f.path)) : [];
  // 항목을 하나씩 풀어 크기·해시를 잰다(CRC 오류·해제 실패 = 읽을 수 없음).
  for (const f of listed) {
    let bytes;
    try { bytes = await zip.bytes(f.path); } catch { continue; }
    if (!bytes) continue;
    hashes.set(f.path, { size: bytes.length, sha256: await bytesSha256(bytes) });
    if (f.path === 'data.json') { try { data = JSON.parse(dec.decode(bytes)); } catch { data = undefined; } }
    else if (f.path === 'history.json') { try { history = JSON.parse(dec.decode(bytes)); } catch { history = undefined; } }
    else if (/^audio\/[^/]+$/.test(f.path) && safeEntryName(f.path)) {
      try { await opfsWrite(`${PKG_TMP}/${f.path.slice(6)}`, bytes); } catch (e) { await opfsRemove(PKG_TMP, true); throw e; }
    }
  }
  const report = checkPackage({ manifest, names: zip.names, hashes, data, history });
  if (!report.ok) {
    await opfsRemove(PKG_TMP, true);
    log('WARN', 'op', 'package rejected', { checks: report.checks.filter((c) => c.status === 'fail').map((c) => c.id).join(',') });
    return { report, manifest, data: null, history: null, conflict: null, summary: null };
  }
  const st = data.stores;
  const pkg = st[S.packages][0], doc = st[S.documents][0];
  const conflict = await transaction([S.packages, S.documents], 'readonly', async (tx) => {
    const p = await promisify(tx.objectStore(S.packages).get(pkg.id));
    const dd = await promisify(tx.objectStore(S.documents).get(doc.id));
    const byDoc = dd ? (await promisify(tx.objectStore(S.packages).index('document_id').getAll(doc.id)))[0] : null;
    return p || dd ? { pkg: p || byDoc || null } : null;
  });
  return {
    report, manifest, data, history: manifest.include_history ? history : null, conflict,
    summary: {
      name: pkg.name, sentences: st[S.sentences].filter((s) => !s.deleted_at && !s.merged_into).length,
      contents: st[S.contents].filter((c) => !c.draft_of).length, audio: st[S.audio].length,
      history: manifest.include_history ? history.stores[S.learningHistory].length : 0,
    },
  };
}

/** 가져오기를 그만둘 때 임시 파일을 지운다. */
export const discardImport = () => opfsRemove(PKG_TMP, true);

const IMPORT_STORES = [...new Set([...PKG_DATA_STORES, ...PKG_HISTORY_STORES, ...RAW_DERIVED_STORES, S.categories])];

/**
 * 검사를 통과한 패키지를 반영한다(PKG-012/014). 실패하면 기존 데이터는 그대로이고 새로 쓴 파일·임시 파일은 지운다.
 * @param {Awaited<ReturnType<typeof inspectPackage>>} inspected
 * @param {{ mode?: 'new'|'overwrite', failAt?: string }} [opt] mode = 충돌 시 처리(충돌이 없으면 무시), failAt = 시험용 오류 주입 지점
 * @returns {Promise<{ packageId: string, documentId: string, mode: 'add'|'new'|'overwrite' }>}
 */
export async function importPackage(inspected, opt = {}) {
  if (!inspected.report.ok) throw new KeyedError('pkg.err.integrity');
  const mode = inspected.conflict ? (opt.mode === 'overwrite' ? 'overwrite' : 'new') : 'add';
  const fail = (at) => { if (opt.failAt === at) throw new Error(`injected ${at}`); };
  const data = structuredClone(inspected.data.stores);
  const history = inspected.history ? structuredClone(inspected.history.stores) : null;
  // 음성 파일은 어느 경우에나 새 파일 ID·경로를 쓴다(덮어쓰기 때 옛 파일 정리와 겹치지 않게).
  const fileMap = new Map(data[S.fileMeta].map((m) => [m.id, newId()]));
  const audioMap = new Map(data[S.audio].map((a) => [a.id, newId()]));
  let st = data, hs = history;
  if (mode === 'new') {
    const map = idMap([data, history || {}]);
    for (const [k, v] of fileMap) map.set(k, v);
    for (const [k, v] of audioMap) map.set(k, v);
    st = remapIds(data, map);
    hs = history && remapIds(history, map);
    const t = now();
    st[S.packages] = st[S.packages].map((p) => ({ ...p, created_at: t, updated_at: t }));
  } else {
    const map = new Map([...fileMap, ...audioMap]);
    st = { ...data, [S.audio]: remapIds(data[S.audio], map), [S.fileMeta]: remapIds(data[S.fileMeta], map) };
  }
  // 임시 디렉터리의 음성 파일을 새 경로로 복사한다(원래 이름 = 내보낸 파일 이름).
  const srcName = new Map(data[S.fileMeta].map((m) => [fileMap.get(m.id), m.opfs_path.split('/').pop()]));
  const written = [];
  let oldPaths = [];
  try {
    for (const m of st[S.fileMeta]) {
      const f = await opfsRead(`${PKG_TMP}/${srcName.get(m.id)}`);
      if (!f) throw new KeyedError('pkg.err.integrity');
      fail('file');
      await opfsWrite(m.opfs_path, f);
      written.push(m.opfs_path);
    }
    fail('beforeTx');
    let skippedAudio = [];
    await transaction(IMPORT_STORES, 'readwrite', async (tx) => {
      const os = (s) => tx.objectStore(s);
      const doc = st[S.documents][0];
      if (mode === 'overwrite') {
        const rec = inspected.conflict.pkg && await readPackageInTx(tx, inspected.conflict.pkg.id);
        if (rec) {
          // 이 기기에 있던 원본 파일은 그대로 둔다(내보내기에 원본이 없으므로).
          const cur = rec.data[S.documents][0];
          if (cur.id === doc.id && rec.original) {
            st[S.documents] = [{ ...doc, original_path: cur.original_path, original_file_id: cur.original_file_id }];
            rec.original = null;
          }
          oldPaths = await removePackageInTx(tx, rec);
        }
      } else {
        st[S.documents] = st[S.documents].map((d) => ({ ...d, original_path: null, original_file_id: null }));
      }
      // 같은 음성(cache_key)이 이미 있으면 그 음성을 쓰고 가져온 사본은 넣지 않는다(cache_key 유일).
      const keys = os(S.audio).index('cache_key');
      const keepAudio = [];
      for (const a of st[S.audio]) {
        if (await promisify(keys.count(a.cache_key))) skippedAudio.push(a.file_id); else keepAudio.push(a);
      }
      fail('inTx');
      // 카테고리: 이 기기 ID로 맞춘다(같은 ID·같은 이름 → 기존, 없으면 사용자 정의로 추가).
      st[S.packages] = await Promise.all(st[S.packages].map(async ({ category_defs: defs, ...p }) => ({ ...p,
        categories: await resolveCategoriesInTx(tx, Array.isArray(defs) ? defs : (Array.isArray(p.categories) ? p.categories.map((id) => ({ id, name: '' })) : [])) })));
      for (const s of PKG_DATA_STORES) {
        const rows = s === S.audio ? keepAudio : s === S.fileMeta ? st[s].filter((m) => !skippedAudio.includes(m.id)) : st[s] || [];
        for (const r of rows) os(s).put(r);
      }
      if (hs) for (const s of PKG_HISTORY_STORES) for (const r of hs[s]) os(s).put(r);
      // 숙련도·일별 요약을 지금 원자료로 다시 계산한다(가져온 이력 반영, 덮어쓴 문장의 숙련도 정리).
      await writeDerivedInTx(tx, await readRawInTx(tx));
      fail('endTx');
    });
    const skippedPaths = st[S.fileMeta].filter((m) => skippedAudio.includes(m.id)).map((m) => m.opfs_path);
    for (const p of skippedPaths) await opfsRemove(p);
  } catch (err) {
    for (const p of written) await opfsRemove(p);
    await opfsRemove(PKG_TMP, true);
    log('ERROR', 'op', 'package import failed', { error: err?.key || err?.name || 'error' });
    throw err instanceof KeyedError ? err : Object.assign(new KeyedError('pkg.err.importFailed'), { cause: err });
  }
  for (const p of oldPaths) await opfsRemove(p);
  await opfsRemove(PKG_TMP, true);
  const pkg = st[S.packages][0];
  log('INFO', 'op', 'package imported', { package_id: pkg.id, mode, history: !!hs });
  return { packageId: pkg.id, documentId: pkg.document_id, mode };
}
