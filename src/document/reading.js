/**
 * 읽기 상태(책갈피·독해율·완독 횟수, SRS-VWR-013·STA-010). 문서마다 레코드 1건(키 = 문서 ID):
 * { document_id, bookmark: { sentence_id, where: 'before'|'after' } | null, rate: 독해율 0~100, completions: 완독 횟수,
 *   completed_at: 완독한 시각 목록, updated_at }.
 *
 * 처리 로직:
 * - 독해율 = 책갈피 앞에 있는 문장 수 / 전체 문장 수(문장 앞 = 그 문장 전까지, 문장 뒤 = 그 문장까지).
 * - 마지막 문장 뒤에 꽂으면 독해율 100% = 완독. 직전 책갈피가 이미 마지막 문장 뒤가 아니었을 때만 완독 횟수를 1 올린다
 *   (같은 자리에 다시 꽂아도 늘지 않음). 다시 앞쪽에 꽂으면 독해율은 그 위치로 내려가고 완독 횟수는 그대로 남는다.
 * - 독해율을 저장해 두므로 라이브러리는 문장을 읽지 않고 이 저장소만 읽는다.
 */
import { transaction, promisify, now, STORES } from '../data/index.js';

/**
 * @typedef {{ document_id: string, bookmark: { sentence_id: string, where: 'before'|'after' } | null, rate: number,
 *   completions: number, completed_at: string[], updated_at: string }} ReadingRecord
 */

/**
 * 책갈피 위치의 독해율(0~100).
 * @param {{ sentence_id: string, where: 'before'|'after' } | null} bookmark
 * @param {string[]} order 문서 순 문장 ID
 */
export function readRate(bookmark, order) {
  if (!bookmark || !order.length) return 0;
  const i = order.indexOf(bookmark.sentence_id);
  if (i < 0) return 0;
  const read = bookmark.where === 'after' ? i + 1 : i;
  return Math.min(100, Math.floor((read / order.length) * 100));
}

/** 마지막 문장 뒤(완독 위치)인지. */
export const isFinished = (bookmark, order) => !!bookmark && bookmark.where === 'after' && order.length > 0 && bookmark.sentence_id === order[order.length - 1];

/**
 * 문서의 읽기 상태.
 * @param {string} documentId
 * @returns {Promise<ReadingRecord | null>}
 */
export async function getReading(documentId) {
  return (await transaction([STORES.reading], 'readonly', (tx) => promisify(tx.objectStore(STORES.reading).get(documentId)))) || null;
}

/**
 * 모든 문서의 읽기 상태(라이브러리).
 * @returns {Promise<Map<string, ReadingRecord>>}
 */
export async function listReading() {
  const rows = await transaction([STORES.reading], 'readonly', (tx) => promisify(tx.objectStore(STORES.reading).getAll()));
  return new Map(rows.map((r) => [r.document_id, r]));
}

/**
 * 책갈피를 꽂거나(bookmark) 뺀다(null). 마지막 문장 뒤면 완독 횟수를 올린다.
 * @param {string} documentId
 * @param {{ sentence_id: string, where: 'before'|'after' } | null} bookmark
 * @param {string[]} order 문서 순 문장 ID
 * @returns {Promise<{ record: ReadingRecord, finished: boolean }>} finished = 이번에 완독함
 */
export async function setBookmark(documentId, bookmark, order) {
  return transaction([STORES.reading], 'readwrite', async (tx) => {
    const os = tx.objectStore(STORES.reading);
    const cur = /** @type {ReadingRecord | undefined} */ (await promisify(os.get(documentId)));
    const t = now();
    const rec = { document_id: documentId, bookmark: null, rate: 0, completions: 0, completed_at: [], ...cur, updated_at: t };
    const finished = isFinished(bookmark, order) && !isFinished(cur?.bookmark || null, order);
    rec.bookmark = bookmark ? { sentence_id: bookmark.sentence_id, where: bookmark.where === 'after' ? 'after' : 'before' } : null;
    rec.rate = readRate(rec.bookmark, order);
    if (finished) { rec.completions = (rec.completions || 0) + 1; rec.completed_at = [...(rec.completed_at || []), t].slice(-100); }
    os.put(rec);
    return { record: rec, finished };
  });
}

/** 요약 정리 최대 길이(자). */
export const SUMMARY_MAX = 20000;

/**
 * 패키지 요약 정리(SRS-PKG-016).
 * @param {string} packageId
 * @returns {Promise<{ package_id: string, text: string, created_at: string, updated_at: string } | null>}
 */
export async function getSummary(packageId) {
  return (await transaction([STORES.summaries], 'readonly', (tx) => promisify(tx.objectStore(STORES.summaries).get(packageId)))) || null;
}

/**
 * 요약 정리 저장(빈 글이면 지운다).
 * @param {string} packageId
 * @param {string} text
 */
export async function saveSummary(packageId, text) {
  const v = String(text || '').slice(0, SUMMARY_MAX);
  await transaction([STORES.summaries], 'readwrite', async (tx) => {
    const os = tx.objectStore(STORES.summaries);
    if (!v.trim()) { os.delete(packageId); return; }
    const cur = await promisify(os.get(packageId));
    const t = now();
    os.put({ package_id: packageId, created_at: cur?.created_at || t, text: v, updated_at: t });
  });
}

/**
 * 요약 정리가 있는 패키지 ID(라이브러리 단추 표시).
 * @returns {Promise<Set<string>>}
 */
export async function summaryIds() {
  const keys = await transaction([STORES.summaries], 'readonly', (tx) => promisify(tx.objectStore(STORES.summaries).getAllKeys()));
  return new Set(/** @type {string[]} */ (keys));
}
