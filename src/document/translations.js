/**
 * 문장 번역 저장(SRS-VWR-011·015). 문장마다 레코드 1건(키 = 문장 ID):
 * { sentence_id, document_id, user_text: 내 번역 | null, machine_text: 저장한 기계 번역 | null,
 *   machine_for: 번역한 영어 원문, machine_src: 번역기에 보낸 글(내 사전 뜻으로 바꾼 글), provider, updated_at }.
 *
 * 처리 로직:
 * - 번역을 펼칠 때 내 번역이 있으면 그것을, 없으면 저장한 기계 번역을 쓴다. 기계 번역은 원문(machine_for)과
 *   보낼 글(machine_src)이 지금과 같을 때만 다시 쓴다 → 문장을 고치거나 내 사전 뜻이 바뀌면 새로 번역한다.
 * - 구조 편집에서 문장 글이 바뀌면 같은 트랜잭션에서 기계 번역을 지우고(내 번역은 남김), 영구 삭제한 문장은 레코드를 지운다
 *   (document/index.js saveStructure). 그래서 저장된 레코드 수로 번역률을 바로 셀 수 있다.
 * - 패키지 삭제·내보내기·가져오기는 learning/package.js가 함께 처리한다.
 */
import { transaction, promisify, now, STORES } from '../data/index.js';

/** 내 번역 최대 길이. */
export const USER_TRANSLATION_MAX = 2000;

/**
 * @typedef {{ sentence_id: string, document_id: string, user_text: string|null, machine_text: string|null,
 *   machine_for: string|null, machine_src: string|null, provider: string|null, updated_at: string }} TranslationRecord
 */

/**
 * 문서의 저장된 번역.
 * @param {string} documentId
 * @returns {Promise<Map<string, TranslationRecord>>} 문장 ID → 레코드
 */
export async function listTranslations(documentId) {
  const rows = await transaction([STORES.translations], 'readonly', (tx) => promisify(tx.objectStore(STORES.translations).index('document_id').getAll(documentId)));
  return new Map(rows.map((r) => [r.sentence_id, r]));
}

/**
 * 문서별 번역된 문장 수(라이브러리 번역률, 저장소 하나만 읽는다).
 * @returns {Promise<Map<string, number>>} 문서 ID → 내 번역이나 기계 번역이 있는 문장 수
 */
export async function translatedCounts() {
  const rows = await transaction([STORES.translations], 'readonly', (tx) => promisify(tx.objectStore(STORES.translations).getAll()));
  const out = new Map();
  for (const r of rows) if (r.user_text || r.machine_text) out.set(r.document_id, (out.get(r.document_id) || 0) + 1);
  return out;
}

/**
 * 지금 쓸 번역: 내 번역 → 원문·보낼 글이 같은 저장 기계 번역. 없으면 null.
 * @param {TranslationRecord | undefined} rec
 * @param {string} text 지금 영어 원문
 * @param {string} [src] 지금 보낼 글(내 사전 반영). 주지 않으면 원문만 비교한다.
 * @returns {{ text: string, source: 'user'|'machine', provider: string|null } | null}
 */
export function pickTranslation(rec, text, src) {
  if (!rec) return null;
  if (rec.user_text) return { text: rec.user_text, source: 'user', provider: null };
  if (rec.machine_text && rec.machine_for === text && (src == null || rec.machine_src === src)) return { text: rec.machine_text, source: 'machine', provider: rec.provider };
  return null;
}

/**
 * 기계 번역 저장(내 번역은 그대로 둔다).
 * @param {string} documentId
 * @param {{ sentence_id: string, text: string, src: string, translated: string, provider: string }[]} items
 */
export async function saveMachineTranslations(documentId, items) {
  if (!items.length) return;
  await transaction([STORES.translations], 'readwrite', async (tx) => {
    const os = tx.objectStore(STORES.translations);
    const t = now();
    for (const it of items) {
      if (!it.translated) continue;
      const cur = await promisify(os.get(it.sentence_id));
      os.put({ sentence_id: it.sentence_id, document_id: documentId, user_text: null, ...cur,
        machine_text: it.translated, machine_for: it.text, machine_src: it.src, provider: it.provider, updated_at: t });
    }
  });
}

/**
 * 내 번역 저장·삭제(빈 글 = 삭제). 기계 번역도 없으면 레코드를 지운다.
 * @param {string} documentId
 * @param {string} sentenceId
 * @param {string} text
 * @returns {Promise<TranslationRecord | null>} 저장 후 레코드
 */
export async function saveUserTranslation(documentId, sentenceId, text) {
  const v = String(text || '').trim().slice(0, USER_TRANSLATION_MAX) || null;
  return transaction([STORES.translations], 'readwrite', async (tx) => {
    const os = tx.objectStore(STORES.translations);
    const cur = await promisify(os.get(sentenceId));
    const rec = { sentence_id: sentenceId, document_id: documentId, machine_text: null, machine_for: null, machine_src: null, provider: null, ...cur, user_text: v, updated_at: now() };
    if (!rec.user_text && !rec.machine_text) { os.delete(sentenceId); return null; }
    os.put(rec);
    return rec;
  });
}

/**
 * 구조 편집 저장 트랜잭션 안에서: 글이 바뀐 문장은 기계 번역을 지우고, 없어진 문장은 레코드를 지운다.
 * @param {IDBTransaction} tx translations 저장소 포함
 * @param {Map<string, string>} changed 문장 ID → 새 글
 * @param {string[]} removed 영구 삭제·병합으로 없어진 문장 ID
 */
export async function reconcileTranslationsInTx(tx, changed, removed) {
  const os = tx.objectStore(STORES.translations);
  for (const id of removed) os.delete(id);
  for (const [id, text] of changed) {
    const cur = await promisify(os.get(id));
    if (!cur || cur.machine_for === text) continue;
    const rec = { ...cur, machine_text: null, machine_for: null, machine_src: null, provider: null, updated_at: now() };
    if (!rec.user_text) os.delete(id); else os.put(rec);
  }
}

/**
 * 번역본 글(SRS-VWR-015): 장·절 제목은 그대로, 문장은 내 번역 → 저장한 기계 번역 → 영어 원문 순으로 고르고 문단은 빈 줄로 나눈다.
 * @param {any[]} items loadDocument().items(문서 순 장·절/문단)
 * @param {Map<string, TranslationRecord>} map
 * @param {(c: any) => string} chapterLabel
 * @returns {{ text: string, translated: number, total: number }}
 */
export function buildTranslationText(items, map, chapterLabel) {
  const out = [];
  let translated = 0;
  let total = 0;
  for (const it of items) {
    if (it.kind === 'chapter') { out.push(chapterLabel(it)); continue; }
    if (!it.sentences?.length) continue;
    const line = it.sentences.map((s) => {
      total++;
      const p = pickTranslation(map.get(s.id), s.text);
      if (p) translated++;
      return p ? p.text : s.text;
    }).join(' ');
    out.push(line);
  }
  return { text: out.join('\n\n'), translated, total };
}

/**
 * 패키지 전체 영어 원문(장·절 제목 + 문단, 빈 줄로 구분).
 * @param {any[]} items
 * @param {(c: any) => string} chapterLabel
 */
export function buildPlainText(items, chapterLabel) {
  return items.map((it) => (it.kind === 'chapter' ? chapterLabel(it) : (it.sentences || []).map((s) => s.text).join(' '))).filter(Boolean).join('\n\n');
}
