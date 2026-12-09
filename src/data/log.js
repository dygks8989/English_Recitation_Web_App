/**
 * 로그 관리(SRS-MNT-004): 오류·외부 API 호출·주요 작업을 레벨별로 IndexedDB logs 저장소에 남긴다.
 * - 최대 LOG_MAX건 유지(초과 시 오래된 순 삭제, P-22). 쓰기마다 세지 않고 LOG_TRIM_EVERY건마다 정리한다.
 * - API 키·녹음 내용·원문 전문은 기록하지 않는다: 메타 값 중 비밀 이름(key·token·password·secret)은 빼고,
 *   문자열은 LOG_TEXT_MAX자로 자르며, 등록된 비밀 문자열(registerRedaction)은 '***'로 바꾼다.
 * 로그 쓰기 실패는 앱 동작을 막지 않는다(조용히 무시).
 */
import { openDb, promisify, STORES } from './db.js';

export const LOG_LEVELS = Object.freeze(['ERROR', 'WARN', 'INFO', 'DEBUG']);
/** 최대 보관 건수(P-22). */
export const LOG_MAX = 10000;
/** 이 건수만큼 쓸 때마다 순환 삭제를 확인한다. */
export const LOG_TRIM_EVERY = 50;
/** 메타 문자열 최대 길이(원문 전문 기록 방지). */
export const LOG_TEXT_MAX = 80;

/** @type {Set<string>} 로그에서 가릴 비밀 문자열(복호화한 API 키 등). 메모리에만 둔다. */
const redactions = new Set();

/**
 * 로그에서 가릴 문자열을 등록한다(API 키를 복호화할 때 secrets.js가 부른다).
 * @param {string} value
 */
export function registerRedaction(value) {
  if (value && String(value).length >= 8) redactions.add(String(value));
}

const SECRET_NAME = /(key|token|password|secret|authorization)/i;

/**
 * 문자열에서 비밀 값을 가리고 길이를 자른다.
 * @param {string} s
 * @param {number} [max]
 */
export function scrubText(s, max = LOG_TEXT_MAX) {
  let out = String(s);
  for (const r of redactions) out = out.split(r).join('***');
  return out.length > max ? out.slice(0, max) + '…' : out;
}

/**
 * 메타 객체를 로그에 남겨도 되는 값으로 바꾼다(순수 함수, 1단계 깊이).
 * 비밀 이름 키는 빼고, 문자열은 자르고 가리며, 객체·배열은 요약(개수)만 남긴다.
 * @param {Record<string, any> | undefined} meta
 * @returns {Record<string, any> | null}
 */
export function sanitizeMeta(meta) {
  if (!meta || typeof meta !== 'object') return null;
  /** @type {Record<string, any>} */
  const out = {};
  for (const [k, v] of Object.entries(meta)) {
    if (SECRET_NAME.test(k) || v === undefined) continue;
    if (v === null || typeof v === 'number' || typeof v === 'boolean') out[k] = v;
    else if (typeof v === 'string') out[k] = scrubText(v);
    else if (Array.isArray(v)) out[k] = `[${v.length}]`;
    else out[k] = '{…}';
  }
  return out;
}

/**
 * 로그 레코드를 만든다(순수 함수).
 * @param {string} level
 * @param {string} category error|api|op 등
 * @param {string} message
 * @param {Record<string, any>} [meta]
 */
export function makeLogEntry(level, category, message, meta) {
  const lv = LOG_LEVELS.includes(level) ? level : 'INFO';
  return { level: lv, category: String(category), message: scrubText(message, 200), meta_json: sanitizeMeta(meta), created_at: new Date().toISOString() };
}

/**
 * 순환 삭제 범위 계산(순수 함수): 건수가 max를 넘으면 가장 오래된 seq부터 지울 마지막 seq를 돌려준다.
 * @param {number} count
 * @param {number} firstSeq 가장 오래된 seq
 * @param {number} [max]
 * @returns {number | null} 이 seq 이하를 지운다. 지울 것이 없으면 null.
 */
export function trimUpTo(count, firstSeq, max = LOG_MAX) {
  const excess = count - max;
  return excess > 0 ? firstSeq + excess - 1 : null;
}

let sinceTrim = 0;
/** @type {Promise<void>} 쓰기 순서 보장 */
let chain = Promise.resolve();

/**
 * 로그 1건 기록(비동기, 실패 무시).
 * @param {'ERROR'|'WARN'|'INFO'|'DEBUG'} level
 * @param {string} category
 * @param {string} message
 * @param {Record<string, any>} [meta]
 * @returns {Promise<void>}
 */
export function log(level, category, message, meta) {
  const entry = makeLogEntry(level, category, message, meta);
  chain = chain.then(async () => {
    const db = await openDb();
    const tx = db.transaction([STORES.logs], 'readwrite');
    tx.objectStore(STORES.logs).add(entry);
    await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); });
    if (++sinceTrim >= LOG_TRIM_EVERY) { sinceTrim = 0; await trimLogs(); }
  }).catch(() => {});
  return chain;
}

/**
 * 최대 건수를 넘은 오래된 로그를 지운다.
 * @param {number} [max]
 * @returns {Promise<number>} 지운 건수
 */
export async function trimLogs(max = LOG_MAX) {
  const db = await openDb();
  const tx = db.transaction([STORES.logs], 'readwrite');
  const os = tx.objectStore(STORES.logs);
  const count = await promisify(os.count());
  if (count <= max) return 0;
  const cur = await promisify(os.openKeyCursor());
  const upTo = trimUpTo(count, /** @type {number} */ (cur.key), max);
  if (upTo != null) os.delete(IDBKeyRange.upperBound(upTo));
  await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
  return count - max;
}

/** 로그 건수. */
export async function logCount() {
  await chain;
  const db = await openDb();
  return promisify(db.transaction([STORES.logs], 'readonly').objectStore(STORES.logs).count());
}

/**
 * 로그를 JSON Lines 텍스트로 내보낸다(오래된 순).
 * @returns {Promise<string>}
 */
export async function exportLogs() {
  await chain;
  const db = await openDb();
  const rows = await promisify(db.transaction([STORES.logs], 'readonly').objectStore(STORES.logs).getAll());
  return rows.map((r) => JSON.stringify({ seq: r.seq, created_at: r.created_at, level: r.level, category: r.category, message: r.message, meta: r.meta_json })).join('\n') + (rows.length ? '\n' : '');
}
