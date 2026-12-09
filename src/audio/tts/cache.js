/**
 * 음성 캐시(SRS-MP3-005/006, SRS-REL-006).
 * 캐시 키 = SHA-256(정규화 텍스트 + 공급자 + 음성 + 억양 + 속도 + 출력 형식). 키가 같으면 다시 합성하지 않는다.
 * 파일은 OPFS audio/(data.saveFile), 레코드는 audio 저장소(cache_key 유일 인덱스).
 */
import { getAll, put, newId, now, saveFile, readFile, deleteFile, transaction, promisify, STORES } from '../../data/index.js';

/** 정규화: NFC, 공백 한 칸, 앞뒤 공백 제거(대소문자·문장부호는 발음에 영향이 있어 유지). @param {string} text */
export const normalizeText = (text) => String(text).normalize('NFC').replace(/\s+/g, ' ').trim();

/**
 * 캐시 키.
 * @param {string} text
 * @param {{ provider: string, voice: string, locale: string, rate: number, format: string }} o
 */
export async function cacheKey(text, o) {
  const src = [normalizeText(text), o.provider, o.voice, o.locale, Number(o.rate).toFixed(2), o.format].join('\u001f');
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(src));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** 원문 해시(Audio.text_hash): 공급자·음성과 무관하게 텍스트만으로 만든다. 문장 수정 여부 판정에 쓴다(SRS-TXT-011 ③). @param {string} text */
export const textHash = (text) => cacheKey(text, { provider: '', voice: '', locale: '', rate: 0, format: '' });

/**
 * 음성 레코드와 파일을 지운다(SRS-MP3-007 ①): 파일(OPFS + file_meta)을 먼저 지우고 audio 레코드를 한 트랜잭션으로 지운다.
 * 중간에 멈춰도 파일 없는 레코드는 다음 get()이 정리하므로 캐시가 막히지 않는다.
 * @param {{ id: string, file_id: string }[]} recs
 */
export async function removeAudioRecords(recs) {
  for (const r of recs) await deleteFile(r.file_id).catch(() => {});
  await transaction([STORES.audio], 'readwrite', (tx) => Promise.all(recs.map((r) => promisify(tx.objectStore(STORES.audio).delete(r.id)))));
}

/** IndexedDB·OPFS 캐시 저장소(앱 기본). */
export const dbAudioCache = {
  /** @param {string} key @returns {Promise<Blob | null>} */
  async get(key) {
    const [rec] = await getAll(STORES.audio, { index: 'cache_key', query: key });
    if (!rec) return null;
    const file = await readFile(rec.file_id);
    // 파일이 없는 레코드(삭제 도중 중단 등)는 지워서 다시 합성한 결과를 같은 키로 저장할 수 있게 한다(cache_key 유일).
    if (!file) await removeAudioRecords([rec]).catch(() => {});
    return file || null;
  },
  /**
   * @param {string} key
   * @param {Blob} blob
   * @param {{ text: string, provider: string, voice: string, locale: string, rate: number, format: string,
   *           durationMs: number | null, sentenceId?: string, sentenceIds?: string[], documentId?: string }} m
   *   sentenceIds: 범위 MP3의 문장 ID 목록(MP3-005)
   */
  async put(key, blob, m) {
    const id = newId();
    const file = await saveFile('audio', blob, { ownerType: 'audio', ownerId: id });
    const th = await textHash(m.text);
    await put(STORES.audio, {
      id, sentence_id: m.sentenceId || null, ...(m.sentenceIds ? { sentence_ids: m.sentenceIds } : {}), document_id: m.documentId || null, provider: m.provider, voice: m.voice,
      locale: m.locale, rate: m.rate, format: m.format, cache_key: key, text_hash: th, file_id: file.id,
      opfs_path: file.opfs_path, size: file.size, duration_ms: m.durationMs, sha256: file.sha256, created_at: now(),
    });
  },
};
