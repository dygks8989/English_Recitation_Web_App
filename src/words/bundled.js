/**
 * 내장 영한 사전 공급자(오프라인, 기본). DictionaryProvider 구현(SRS-MNT-003).
 * 데이터: vendor/dict(en-ko 한국어 뜻·숙어, en 원형·IPA). 처음 검색할 때 소문자 표제어 조각과 원형·IPA를 불러오고,
 * 대문자 표제어(고유명사·약어) 조각은 필요할 때만 불러온다.
 */
import { DictData } from './data.js';
import { normalizePos } from './provider.js';
import { SUPPLEMENT, PRIMARY } from './supplement.js';
import { refineSenses } from './senses.js';

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/**
 * @param {DictData} [data]
 */
export function createBundledDictionary(data = new DictData()) {
  /** @type {Promise<{ lemmas: Record<string, any>, ipa: Record<string, string>, lower: Record<string, any>[], sources: string[] }> | null} */
  let base = null;
  /** @type {{ lemmas: Record<string, any>, ipa: Record<string, string>, lower: Record<string, any>[], sources: string[] } | null} */
  let loaded = null;

  /** 기본 데이터 적재(1회). 실패하면 다음 호출 때 다시 시도한다. */
  function ready() {
    if (!base) {
      base = (async () => {
        const index = await data.index();
        const files = index.shards.filter((s) => s.file !== 'capital.json').map((s) => data.file(`en-ko/${s.file}`));
        const [lemmas, ipa, ...lower] = await Promise.all([data.lemmas(), data.ipa(), ...files]);
        loaded = { lemmas, ipa, lower, sources: index.sources };
        return loaded;
      })();
      base.catch(() => { base = null; });
    }
    return base;
  }

  /** 소문자 표제어 존재 여부(ready 후 동기). */
  const has = (w) => !!loaded && (loaded.lower.some((s) => own(s, w)) || own(SUPPLEMENT, w) || own(PRIMARY, w));
  /** 원시 항목 [뜻 목록, 출처 번호]. 내장 사전에 없으면 보충 숙어·대표 뜻 보정표(출처 'app'). */
  const raw = (w) => {
    for (const s of loaded?.lower || []) if (own(s, w)) return s[w];
    const sup = own(SUPPLEMENT, w) ? SUPPLEMENT[w] : own(PRIMARY, w) ? PRIMARY[w] : null;
    return sup ? [sup.map(([pos, ko]) => [pos, ko, '']), 'app'] : null;
  };

  /**
   * 표제어 원시 항목: 소문자 조각 → (대문자가 있거나 없으면) 대문자 조각에서 원래 형태·첫 글자 대문자·전부 대문자 순.
   * exact: 대소문자를 바꿔 찾지 않는다(소문자 → 소문자 표제어만, 대문자 → 대문자 표제어만).
   * @param {string} term @param {boolean} [exact]
   */
  async function findRaw(term, exact = false) {
    await ready();
    const lower = term.toLowerCase();
    const viaLower = term === lower ? raw(lower) : null;
    if (viaLower) return { key: lower, entry: viaLower };
    if (exact && term === lower) return null;
    for (const k of [term, lower.charAt(0).toUpperCase() + lower.slice(1), term.toUpperCase()]) {
      if (!/[A-Z]/.test(k)) continue;
      const e = await data.entry(k);
      if (e) return { key: k, entry: e };
    }
    if (exact) return null;
    const fallback = raw(lower);
    return fallback ? { key: lower, entry: fallback } : null;
  }

  return {
    id: 'bundled',
    labelKey: 'dict.provider.bundled',
    online: false,
    isAvailable: () => true,
    ready,
    /** 원형 복원용 사전 뷰(ready 후 사용). */
    lemmaDict: () => ({ lemmas: loaded?.lemmas || {}, has }),
    has,
    /** 발음 기호(IPA, 없으면 ''). */
    phonetic: (w) => loaded?.ipa[w.toLowerCase()] || '',
    /**
     * @param {string} term
     * @param {{ exact?: boolean }} [opt] exact: 대소문자 그대로만 찾기(findRaw)
     * @returns {Promise<import('./provider.js').DictEntry | null>}
     */
    async lookup(term, opt = {}) {
      const hit = await findRaw(String(term || '').trim(), !!opt.exact);
      if (!hit) return null;
      const [senses, src] = hit.entry;
      const source = src === 'app' ? 'app' : loaded?.sources[src] || 'unknown';
      return {
        term: hit.key,
        phonetic: loaded?.ipa[hit.key.toLowerCase()] || '',
        // 표시용 정리·대표 뜻 보정(senses.js)
        senses: refineSenses(hit.key, senses.map(([pos, ko, en]) => ({ pos: normalizePos(pos), ko: ko || '', en: en || '', examples: [] }))),
        source: `bundled:${source}`,
        kind: hit.key.includes(' ') ? 'idiom' : 'word',
      };
    },
  };
}
