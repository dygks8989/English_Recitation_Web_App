/**
 * 음성 파일 관리(SRS-MP3-007, SRS-SEC-009 음성 캐시, SRS-TXT-011 ③).
 * audio 저장소의 레코드를 문서별로 묶어 개수·용량을 보여 주고, 개별·문서·전체·오래된 음성을 지운다.
 * 지운 음성은 캐시 키가 사라지므로 다음 재생·MP3 요청 때 다시 합성된다.
 */
import { getAll, get, STORES } from '../data/index.js';
import { textHash, removeAudioRecords } from './tts/cache.js';

/**
 * @typedef {{ id: string, kind: 'wav'|'mp3'|'range', voice: string, size: number, created_at: string,
 *   sentenceId: string|null, seq: number|null, seqTo: number|null, text: string, stale: boolean }} AudioItem
 *   seq/seqTo = 문서 안 문장 순번(범위 MP3는 첫~끝). stale = 문장이 바뀌었거나 없어져 다시 쓰이지 않는 음성.
 * @typedef {{ documentId: string|null, title: string|null, items: AudioItem[], count: number, size: number,
 *   staleCount: number, staleSize: number }} AudioGroup
 *   documentId null = 문서와 연결되지 않은 음성(사전 발음 등). title null = 문서가 삭제됨.
 */

/** 음성 종류: 범위 MP3 | 문장 MP3 | 문장 WAV. @param {{ sentence_ids?: string[], format: string }} rec */
export const audioKind = (rec) => (rec.sentence_ids ? 'range' : rec.format === 'mp3' ? 'mp3' : 'wav');

const KIND_ORDER = { wav: 0, mp3: 1, range: 2 };

/**
 * 음성 목록을 문서별로 묶는다.
 * 처리: ① 문서마다 살아 있는 문장(삭제·병합 제외)을 order_no 순으로 세어 순번을 매긴다.
 * ② 레코드의 문서 = document_id, 없으면 문장의 문서(뷰어 재생 음성은 문장 ID만 가진다).
 * ③ 오래된 음성: 문장이 없거나 지금 문장 원문 해시가 레코드의 text_hash와 다르다(범위는 문장 원문을 공백으로 이은 해시).
 * ④ 그룹은 용량 큰 순(연결 없는 음성은 마지막), 항목은 문장 순번·종류 순.
 * @param {object[]} records audio 레코드
 * @param {{ id: string, title: string }[]} documents
 * @param {{ id: string, document_id: string, text: string, order_no: number, deleted_at?: string|null, merged_into?: string|null }[]} sentences
 * @returns {Promise<AudioGroup[]>}
 */
export async function buildAudioInventory(records, documents, sentences) {
  const titles = new Map(documents.map((d) => [d.id, d.title]));
  const live = new Map();
  const byDoc = new Map();
  for (const s of sentences) {
    if (s.deleted_at || s.merged_into) continue;
    live.set(s.id, s);
    if (!byDoc.has(s.document_id)) byDoc.set(s.document_id, []);
    byDoc.get(s.document_id).push(s);
  }
  const seqOf = new Map();
  for (const list of byDoc.values()) list.sort((a, b) => a.order_no - b.order_no).forEach((s, i) => seqOf.set(s.id, i + 1));
  const docOf = new Map(sentences.map((s) => [s.id, s.document_id]));

  const groups = new Map();
  for (const r of records) {
    const kind = audioKind(r);
    const ids = kind === 'range' ? r.sentence_ids : r.sentence_id ? [r.sentence_id] : [];
    const docId = r.document_id || (ids.length ? docOf.get(ids[0]) || null : null);
    const cur = ids.map((id) => live.get(id));
    let stale = false;
    if (ids.length) {
      stale = cur.some((s) => !s);
      if (!stale && r.text_hash) stale = (await textHash(cur.map((s) => s.text).join(' '))) !== r.text_hash;
    }
    const seqs = ids.map((id) => seqOf.get(id)).filter((n) => n != null);
    const item = {
      id: r.id, kind, voice: r.voice, size: Number(r.size) || 0, created_at: r.created_at, sentenceId: r.sentence_id || null,
      seq: seqs.length ? Math.min(...seqs) : null, seqTo: kind === 'range' && seqs.length ? Math.max(...seqs) : null,
      text: cur[0]?.text || '', stale,
    };
    if (!groups.has(docId)) groups.set(docId, { documentId: docId, title: docId ? titles.get(docId) ?? null : null, items: [], count: 0, size: 0, staleCount: 0, staleSize: 0 });
    const g = groups.get(docId);
    g.items.push(item);
    g.count++;
    g.size += item.size;
    if (stale) { g.staleCount++; g.staleSize += item.size; }
  }
  const out = [...groups.values()];
  for (const g of out) g.items.sort((a, b) => (a.seq ?? Infinity) - (b.seq ?? Infinity) || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.created_at.localeCompare(b.created_at));
  return out.sort((a, b) => (a.documentId ? 0 : 1) - (b.documentId ? 0 : 1) || b.size - a.size);
}

/** 저장된 음성 목록(문서별). @returns {Promise<AudioGroup[]>} */
export async function listAudioInventory() {
  const [records, documents, sentences] = await Promise.all([getAll(STORES.audio), getAll(STORES.documents), getAll(STORES.sentences)]);
  return buildAudioInventory(records, documents, sentences);
}

/**
 * 음성을 지운다(파일 + 레코드). 이미 없는 ID는 건너뛴다.
 * @param {string[]} ids audio 레코드 ID
 * @returns {Promise<{ count: number, size: number }>}
 */
export async function deleteAudio(ids) {
  const recs = (await Promise.all(ids.map((id) => get(STORES.audio, id)))).filter(Boolean);
  if (recs.length) await removeAudioRecords(recs);
  return { count: recs.length, size: recs.reduce((s, r) => s + (Number(r.size) || 0), 0) };
}

/** 음성 캐시 합계(설정 화면 요약용, 해시 계산 없음). @returns {Promise<{ count: number, size: number }>} */
export async function audioUsage() {
  const recs = await getAll(STORES.audio);
  return { count: recs.length, size: recs.reduce((s, r) => s + (Number(r.size) || 0), 0) };
}
