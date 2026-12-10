/**
 * 문장 하이라이트·메모(SRS-VWR-012). 문장마다 레코드 1건(키 = 문장 ID):
 * { sentence_id, document_id, color: 하이라이트 색 키 | null, note: 메모 | '', created_at, updated_at }.
 * 색도 메모도 없으면 레코드를 지운다. 패키지 삭제·내보내기·가져오기는 learning/package.js, 문장 영구 삭제는 saveStructure가 함께 처리한다.
 */
import { transaction, promisify, now, STORES } from '../data/index.js';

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
    for (const id of sentenceIds) {
      const cur = await promisify(os.get(id));
      const rec = { sentence_id: id, document_id: documentId, color: null, note: '', created_at: t, ...cur, updated_at: t };
      if (patch.color !== undefined) rec.color = patch.color;
      if (note != null) rec.note = note;
      if (!rec.color && !rec.note) os.delete(id); else os.put(rec);
    }
  });
}
