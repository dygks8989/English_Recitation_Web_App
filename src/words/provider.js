/**
 * DictionaryProvider·TranslationProvider 인터페이스와 등록소(SRS-MNT-003, SRS-ITF-012/013).
 *
 * 내부 표준 스키마(SRS-ITF-013): 공급자는 응답을 아래 DictEntry로 바꿔 돌려준다.
 * @typedef {{ pos: string, ko: string, en: string, examples: string[], machine?: boolean }} DictSense
 *   pos: 내부 품사 키(noun, verb, adjective, …, POS_KEYS), ko: 한국어 뜻(없으면 ''), en: 영어 풀이(없으면 ''),
 *   examples: 영어 예문, machine: 번역 어댑터로 만든 한국어 뜻이면 true(SRS-DIC-003 "기계 번역" 표시)
 * @typedef {{ term: string, phonetic: string, senses: DictSense[], source: string, kind?: 'word'|'idiom' }} DictEntry
 *
 * @typedef {object} DictionaryProvider
 * @property {string} id
 * @property {string} labelKey 화면 표시 이름의 ko.json 키
 * @property {boolean} online 외부 호출 여부(true면 결과를 30일 캐시, SRS-PRF-005)
 * @property {() => boolean} isAvailable
 * @property {(term: string, opt?: { signal?: AbortSignal }) => Promise<DictEntry | null>} lookup
 *   결과 없음(빈 결과·404)은 null, 호출 실패는 DictError를 던진다(SRS-ITF-014).
 *
 * @typedef {object} TranslationProvider 한국어 뜻·구·문장 번역 어댑터(SRS-DIC-003/008, VWR-011). 구현은 translate.js.
 * @property {string} id
 * @property {string} labelKey
 * @property {boolean} [online] 외부 전송 여부
 * @property {() => boolean} isAvailable
 * @property {(texts: string[], opt: { from: string, to: string, signal?: AbortSignal }) => Promise<string[]>} translate
 */

/** 사전 요청 타임아웃(SRS-ITF-012, P-17). */
export const DICT_TIMEOUT_MS = 5000;

/** 내부 품사 키(SRS-DIC-004 한국어 표시: ko.json dict.pos.*). 표시 순서이기도 하다. */
export const POS_KEYS = Object.freeze(['verb', 'noun', 'adjective', 'adverb', 'pronoun', 'preposition', 'conjunction', 'determiner',
  'numeral', 'interjection', 'phrase', 'proverb', 'abbreviation', 'proper', 'other']);

/** 공급자 품사 이름 → 내부 키. */
export function normalizePos(name) {
  const n = String(name || '').toLowerCase().trim();
  if (n === 'proper noun') return 'proper';
  if (n === 'article') return 'determiner';
  if (n === 'number' || n === 'numeral') return 'numeral';
  if (n === 'prepositional phrase' || n === 'idiom' || n === 'phrase' || n === 'phrasal verb') return 'phrase';
  if (n === 'abbreviation' || n === 'initialism' || n === 'acronym' || n === 'contraction') return 'abbreviation';
  if (n === 'exclamation') return 'interjection';
  return POS_KEYS.includes(n) ? n : 'other';
}

/** 사전 호출 실패(검색 결과 없음과 구분, SRS-ITF-014 E-DIC-002). */
export class DictError extends Error {
  /** @param {'network'|'timeout'|'server'} code */
  constructor(code, cause) { super(`dict ${code}`); this.code = code; this.cause = cause; }
}

/** @type {Map<string, DictionaryProvider>} */
const dictionaries = new Map();
/** @type {Map<string, TranslationProvider>} */
const translators = new Map();

/** 사전 공급자 등록(어댑터 추가 + 등록만으로 새 공급자 지원). @param {DictionaryProvider} p */
export function registerDictionaryProvider(p) { dictionaries.set(p.id, p); }
/** @param {string} id */
export const getDictionaryProvider = (id) => dictionaries.get(id) || null;
export const listDictionaryProviders = () => [...dictionaries.values()];

/** 번역 어댑터 등록. @param {TranslationProvider} p */
export function registerTranslationProvider(p) { translators.set(p.id, p); }
/** 사용 가능한 첫 번역 어댑터(없으면 null). */
export const getTranslationProvider = () => [...translators.values()].find((p) => p.isAvailable()) || null;
/** 등록 순서대로의 번역 어댑터 목록(번역 서비스가 이 순서로 시도한다). */
export const listTranslationProviders = () => [...translators.values()];

/**
 * 타임아웃이 걸린 fetch. 네트워크 오류·타임아웃·서버 오류를 DictError로 바꾼다. 404는 그대로 돌려준다.
 * @param {string} url
 * @param {{ signal?: AbortSignal, timeoutMs?: number, fetchImpl?: typeof fetch, init?: RequestInit }} [opt] init: 메서드·헤더·본문
 */
export async function fetchWithTimeout(url, opt = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort('timeout'), opt.timeoutMs ?? DICT_TIMEOUT_MS);
  const onAbort = () => ctl.abort('cancel');
  opt.signal?.addEventListener('abort', onAbort);
  try {
    const res = await (opt.fetchImpl || fetch)(url, { ...opt.init, signal: ctl.signal });
    if (!res.ok && res.status !== 404) throw new DictError('server', res.status);
    return res;
  } catch (err) {
    if (err instanceof DictError) throw err;
    if (ctl.signal.aborted && ctl.signal.reason === 'cancel') throw err;
    throw new DictError(ctl.signal.aborted ? 'timeout' : 'network', err);
  } finally {
    clearTimeout(timer);
    opt.signal?.removeEventListener('abort', onAbort);
  }
}
