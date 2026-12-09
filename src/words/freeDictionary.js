/**
 * 온라인 영영 사전 어댑터: Free Dictionary API(https://dictionaryapi.dev, CORS 지원, 키 불필요).
 * 내장 사전을 보강한다: 발음 기호, 의미별 영어 풀이·예문(SRS-DIC-005). 한국어 뜻은 없다.
 * 응답 형식: [{ word, phonetic, phonetics: [{ text }], meanings: [{ partOfSpeech, definitions: [{ definition, example }] }] }]
 * 404({ title: 'No Definitions Found' })는 결과 없음(null), 그 밖의 실패는 DictError(SRS-ITF-014).
 */
import { fetchWithTimeout, normalizePos } from './provider.js';

const ENDPOINT = 'https://api.dictionaryapi.dev/api/v2/entries/en/';

/**
 * 응답 JSON → 표준 스키마(SRS-ITF-013).
 * @param {any} json
 * @returns {import('./provider.js').DictEntry | null}
 */
export function parseFreeDictionary(json) {
  if (!Array.isArray(json) || !json.length) return null;
  const senses = [];
  let phonetic = '';
  for (const e of json) {
    phonetic ||= e.phonetic || (e.phonetics || []).find((p) => p.text)?.text || '';
    for (const m of e.meanings || []) {
      for (const d of m.definitions || []) {
        if (!d.definition) continue;
        senses.push({ pos: normalizePos(m.partOfSpeech), ko: '', en: String(d.definition), examples: d.example ? [String(d.example)] : [] });
      }
    }
  }
  if (!senses.length) return null;
  return { term: String(json[0].word || ''), phonetic, senses, source: 'freedictionary', kind: 'word' };
}

/**
 * @param {{ fetchImpl?: typeof fetch }} [opt] 시험용 fetch 주입
 * @returns {import('./provider.js').DictionaryProvider}
 */
export function createFreeDictionary(opt = {}) {
  return {
    id: 'freedictionary',
    labelKey: 'dict.provider.freedictionary',
    online: true,
    isAvailable: () => globalThis.navigator?.onLine !== false,
    async lookup(term, { signal } = {}) {
      const res = await fetchWithTimeout(ENDPOINT + encodeURIComponent(term.toLowerCase()), { signal, fetchImpl: opt.fetchImpl });
      if (res.status === 404) return null;
      let json;
      try { json = await res.json(); } catch { return null; }
      return parseFreeDictionary(json);
    },
  };
}
