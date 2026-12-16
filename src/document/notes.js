/**
 * 문장 하이라이트·메모(SRS-VWR-012). 문장마다 레코드 1건(키 = 문장 ID):
 * { sentence_id, document_id, color: 하이라이트 색 키 | null, note: 메모 | '', hl_set: 하이라이트 묶음 ID | null, hl_at: 칠한 시각,
 *   created_at, updated_at }.
 * 하이라이트 묶음(SRS-VWR-014): 한 번에 칠한 문장들은 같은 hl_set을 가진다(하이라이트 탭에서 한 세트로 보인다).
 * 다시 칠하면 새 묶음이 되고, 색을 지우면 묶음에서 빠진다. 메모만 바꾸면 묶음은 그대로다.
 * 색도 메모도 없으면 레코드를 지운다. 패키지 삭제·내보내기·가져오기는 learning/package.js, 문장 영구 삭제는 saveStructure가 함께 처리한다.
 */
import { transaction, promisify, now, newId, STORES } from '../data/index.js';

/** 하이라이트 색 키(표시 색은 CSS `--hl-<키>`, 라이트·다크 각각). */
export const HIGHLIGHT_COLORS = Object.freeze(['yellow', 'green', 'blue', 'pink', 'orange']);
/** 메모 최대 길이. */
export const NOTE_MAX = 2000;

/**
 * 문서의 하이라이트·메모.
 * @param {string} documentId
 * @returns {Promise<Map<string, { sentence_id: string, document_id: string, color: string|null, note: string, created_at: string, updated_at: string }>>} 문장 ID → 레코드
 */
export async function listNotes(documentId) {
  const rows = await transaction([STORES.sentenceNotes], 'readonly', (tx) => promisify(tx.objectStore(STORES.sentenceNotes).index('document_id').getAll(documentId)));
  return new Map(rows.map((r) => [r.sentence_id, r]));
}

/**
 * 여러 문장의 하이라이트·메모를 한 트랜잭션으로 바꾼다. patch에 없는 항목은 그대로 둔다.
 * @param {string} documentId
 * @param {string[]} sentenceIds
 * @param {{ color?: string|null, note?: string }} patch
 * @returns {Promise<void>}
 */
export async function updateNotes(documentId, sentenceIds, patch) {
  if (patch.color != null && !HIGHLIGHT_COLORS.includes(patch.color)) throw new Error('note: color');
  const note = patch.note == null ? null : String(patch.note).trim().slice(0, NOTE_MAX);
  await transaction([STORES.sentenceNotes], 'readwrite', async (tx) => {
    const os = tx.objectStore(STORES.sentenceNotes);
    const t = now();
    const set = patch.color ? newId() : null;
    for (const id of sentenceIds) {
      const cur = await promisify(os.get(id));
      const rec = { sentence_id: id, document_id: documentId, color: null, note: '', created_at: t, ...cur, updated_at: t };
      if (patch.color !== undefined) {
        rec.color = patch.color;
        rec.hl_set = set;
        rec.hl_at = patch.color ? t : null;
      }
      if (note != null) rec.note = note;
      if (!rec.color && !rec.note) os.delete(id); else os.put(rec);
    }
  });
}

/**
 * @typedef {{ id: string, document_id: string, color: string, at: string,
 *   sentences: { id: string, text: string, order: number, note: string }[] }} HighlightSet
 */

/**
 * 하이라이트 묶음 목록(하이라이트 탭, SRS-VWR-014): 최근에 칠한 순. 이전 버전에서 칠한 문장(묶음 ID 없음)은 문장마다 한 묶음.
 * 묶음 안 문장은 문서 순이고, 지운 문장(휴지통·병합)은 뺀다.
 * @returns {Promise<HighlightSet[]>}
 */
export async function listHighlightSets() {
  return transaction([STORES.sentenceNotes, STORES.sentences], 'readonly', async (tx) => {
    const notes = (await promisify(tx.objectStore(STORES.sentenceNotes).getAll())).filter((r) => r.color);
    const sents = tx.objectStore(STORES.sentences);
    const sets = new Map();
    for (const r of notes) {
      const s = await promisify(sents.get(r.sentence_id));
      if (!s || s.deleted_at || s.merged_into) continue;
      const key = r.hl_set || `s:${r.sentence_id}`;
      if (!sets.has(key)) sets.set(key, { id: key, document_id: r.document_id, color: r.color, at: r.hl_at || r.updated_at || r.created_at, sentences: [] });
      const g = sets.get(key);
      g.sentences.push({ id: s.id, text: s.text, order: s.order_no ?? 0, note: r.note || '' });
      if ((r.hl_at || '') > g.at) g.at = r.hl_at;
    }
    const out = [...sets.values()];
    for (const g of out) g.sentences.sort((a, b) => a.order - b.order);
    return out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  });
}

/**
 * 하이라이트 묶음 지우기(색만 지우고 메모는 남긴다).
 * @param {HighlightSet} set
 */
export async function removeHighlightSet(set) {
  await updateNotes(set.document_id, set.sentences.map((s) => s.id), { color: null });
}
