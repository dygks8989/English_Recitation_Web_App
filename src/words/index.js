/**
 * words 모듈 공개 인터페이스: 사전·숙어 검색(SRS-DIC), 단어장(SRS-WBK), 단어 학습(SRS-WQZ).
 * 다른 모듈은 이 파일만 import한다(SRS-SYS-009).
 */
import { STORES, transaction, promisify, get, put, getSetting, addApiUsage, log } from '../data/index.js';
import { DictData } from './data.js';
import { createBundledDictionary } from './bundled.js';
import { createFreeDictionary } from './freeDictionary.js';
import { createDictionaryService } from './lookup.js';
import { lemmaCandidates } from './lemma.js';
import { registerDictionaryProvider, getDictionaryProvider, registerTranslationProvider, listTranslationProviders } from './provider.js';
import { findUserEntries, termsInText, glossaryText } from './userDict.js';
import { createBrowserTranslator, createMyMemoryTranslator, createTranslationService } from './translate.js';

export { wordTokens, normalizeWord, lemmaCandidates, phraseCandidates, suffixCandidates } from './lemma.js';
export { refineChunkTranslations, toPlainStyle, asQuoted } from './chunkTr.js';
export { POS_KEYS, normalizePos, DictError, DICT_TIMEOUT_MS, registerDictionaryProvider, registerTranslationProvider,
  getTranslationProvider, listDictionaryProviders, listTranslationProviders } from './provider.js';
export { createTranslationService, createBrowserTranslator, createMyMemoryTranslator, createDailyMeter, parseMyMemory, splitForLimit,
  decodeEntities, TranslateError, TRANSLATE_MAX_TEXTS, MYMEMORY_DAILY_CHARS } from './translate.js';

export { DictData } from './data.js';
export { createBundledDictionary } from './bundled.js';
export { createFreeDictionary, parseFreeDictionary } from './freeDictionary.js';
export { createDictionaryService, editDistance, firstMeaning, glossPhrase, DICT_CACHE_DAYS, SUGGEST_MAX, SUGGEST_MAX_DISTANCE, PHRASE_MIN, PHRASE_MAX } from './lookup.js';

/** IndexedDB 사전 캐시(dict_cache). */
const dbCache = {
  get: (key) => get(STORES.dictCache, key),
  put: (key, value) => put(STORES.dictCache, { key, ...value }),
};

/** @type {ReturnType<typeof createDictionaryService> | null} */
let service = null;
/** @type {ReturnType<typeof createTranslationService> | null} */
let translator = null;
/** 외부 번역 전송 동의 확인(SRS-SEC-003). 화면이 대화상자 함수로 바꾼다. 기본은 저장된 동의만 인정. */
let translateConsent = async () => !!getSetting('notice.translateConsent');

/**
 * 외부 번역 공급자에 원문을 처음 보내기 전에 부를 동의 함수를 정한다(ui가 대화상자로 등록).
 * @param {() => Promise<boolean>} fn
 */
export function setTranslateConsentHandler(fn) { translateConsent = fn; }

/** 번역 API 호출 기록: 성공 글자 수는 월 사용량(MyMemory)에, 모든 호출은 로그에(SRS-ITF-015, MNT-004). */
const onTranslateCall = ({ provider, ms, status, chars }) => {
  if (status === 200) addApiUsage(provider, 'translate', chars, 'char').catch(() => {});
  log(typeof status === 'number' && status < 400 ? 'INFO' : 'WARN', 'api', 'translate request', { provider, ms: Math.round(ms), status, chars });
};

/**
 * 앱 번역 서비스: 브라우저 내장 번역기(기기 안) → MyMemory(무료·키 없음, 하루 5,000자) 순.
 * 외부 공급자는 설정 dictionary.translateOnline과 외부 전송 동의를 따른다. 결과는 dict_cache에 30일 둔다.
 */
export function getTranslator() {
  if (!translator) {
    registerTranslationProvider(createBrowserTranslator());
    registerTranslationProvider(createMyMemoryTranslator({ enabled: () => !!getSetting('dictionary.translateOnline'), onCall: onTranslateCall }));
    translator = createTranslationService({ providers: listTranslationProviders, cache: dbCache, allowOnline: () => translateConsent() });
  }
  return translator;
}

/**
 * 앱 사전 서비스(내장 사전 + 온라인 보강 + 캐시). 처음 부를 때 공급자를 등록한다.
 */
export function getDictionary() {
  if (!service) {
    const data = new DictData();
    dictData = data;
    registerDictionaryProvider(createBundledDictionary(data));
    registerDictionaryProvider(createFreeDictionary());
    service = createDictionaryService({
      bundled: /** @type {any} */ (getDictionaryProvider('bundled')),
      online: getDictionaryProvider('freedictionary'),
      cache: dbCache,
      onlineEnabled: () => !!getSetting('dictionary.online'),
      getTranslator,
      userEntries: (keys, cats) => findUserEntries(keys, cats).catch(() => []),
      glossary: (text, cats) => glossaryText(text, cats, { lemmaDict: /** @type {any} */ (getDictionaryProvider('bundled')).lemmaDict?.() || null }),
      wordKeys: () => data.wordKeys(),
      rank: () => data.rank(),
      // 사전 호출 수 집계(SRS-ITF-015)와 API 호출 로그(SRS-MNT-004). 실패해도 검색은 계속한다.
      onCall: ({ provider, ms, status }) => {
        addApiUsage(provider, 'dict', 1, 'call').catch(() => {});
        log(typeof status === 'number' && status < 500 ? 'INFO' : 'WARN', 'api', 'dictionary request', { provider, ms: Math.round(ms), status });
      },
    });
  }
  return service;
}

/** @type {DictData | null} */
let dictData = null;

/**
 * 앱 시작 후 한가할 때 내장 사전(영한·원형 복원·발음 기호, 약 7MB)을 미리 읽어 둔다. 첫 단어 찾기·문장 번역 직역·
 * 퀴즈 단어 뜻 대기를 없앤다. 번역 서비스도 함께 만든다(외부 전송은 하지 않음).
 * @returns {Promise<void>}
 */
export async function warmDictionary() {
  getDictionary();
  getTranslator();
  await /** @type {any} */ (getDictionaryProvider('bundled')).ready();
  await dictData?.rank(); // 빈도 순위(퀴즈 본문 단어·뜻 순서)
}

/** 패키지 본문 단어 출제 한도(P-31 퀴즈 생성 최대와 같은 규모). */
export const PACKAGE_WORD_LIMITS = Object.freeze({ max: 300, skipTop: { low: 300, mid: 1000, high: 3000 } });

/**
 * 패키지 본문 단어 모음(퀴즈 뜻·단어 맞히기용 가짜 단어장 항목). 단어장에 넣지 않은 본문 단어로도 문제를 낸다(사용자 요구).
 * 처리: 본문 단어 → 원형(lemmaCandidates) → 내장 사전에 한국어 뜻이 있는 단어만, 빈도 순위 상위(skipTop, 너무 쉬운 기능어)는 뺀다.
 * 내 사전 뜻이 있으면 그 뜻을 쓴다. 본문에 처음 나온 순서, 최대 max개.
 * @param {string[]} texts 문장들
 * @param {{ difficulty?: 'low'|'mid'|'high', categories?: string[], max?: number }} [opt]
 * @returns {Promise<{ id: string, display: string, phonetic: string, senses: { pos: string, ko: string, en: string, examples: [] }[] }[]>} id = 'pkgw:원형'
 */
export async function packageWordPool(texts, opt = {}) {
  getDictionary();
  const bundled = /** @type {any} */ (getDictionaryProvider('bundled'));
  await bundled.ready();
  const dict = bundled.lemmaDict();
  const rank = await dictData.rank();
  const skip = PACKAGE_WORD_LIMITS.skipTop[opt.difficulty || 'low'] ?? 300;
  const max = opt.max ?? PACKAGE_WORD_LIMITS.max;
  const seen = new Set();
  const out = [];
  for (const text of texts) {
    for (const w of String(text || '').match(/[A-Za-z]+(?:['’-][A-Za-z]+)*/g) || []) {
      if (out.length >= max) return out;
      if (w.length < 3) continue;
      const lemma = lemmaCandidates(w, dict)[0];
      if (!lemma || seen.has(lemma) || !/^[a-z][a-z'-]*$/.test(lemma)) continue;
      seen.add(lemma);
      if (rank(lemma) < skip) continue;
      const mine = (await findUserEntries([lemma], opt.categories).catch(() => []))[0];
      let senses;
      if (mine) senses = (mine.senses || [{ pos: mine.pos || 'other', meanings: [mine.meaning] }]).map((g) => ({ pos: g.pos || 'other', ko: (g.meanings || []).join(', '), en: '', examples: [] }));
      else {
        const e = await bundled.lookup(lemma);
        senses = (e?.senses || []).filter((x) => x.ko).slice(0, 4).map((x) => ({ pos: x.pos, ko: x.ko, en: '', examples: [] }));
      }
      if (!senses.length) continue;
      out.push({ id: `pkgw:${lemma}`, display: lemma, phonetic: bundled.phonetic(lemma), senses });
    }
  }
  return out;
}

/** 사전 캐시 건수(SRS-PRF-005 ③). */
export async function dictCacheCount() {
  return transaction([STORES.dictCache], 'readonly', (tx) => promisify(tx.objectStore(STORES.dictCache).count()));
}

/** 사전 캐시 비우기(메모리 포함). */
export async function clearDictCache() {
  await transaction([STORES.dictCache], 'readwrite', (tx) => promisify(tx.objectStore(STORES.dictCache).clear()));
  service?.clearMemory();
  translator?.clearMemory();
}

export { VOCAB_LIMITS, LABEL_COLORS, lemmaKey, findVocab, addFavorite, removeFavorites, updateVocab, removeContext, saveLabel, deleteLabel,
  listLabels, setLabelFor, setWordLabels, statsByWord, listVocabulary, filterSortVocab, getVocabDetail,
  listAllContexts } from './vocab.js';
export { WQZ_LIMITS, WQZ_TYPES, enKey, koKey, meaningsOf, primaryMeaning, selectQuizWords, findTermSpan, contextSentence, meaningChoices,
  buildWordQuestions, gradeWordAnswer, senseGroups, meaningSimilarity, gradeMeaningAnswer, MEANING_PASS, WordQuizSession, wordResultRecord, shuffleWith } from './wordQuiz.js';

/**
 * 원형 후보 함수(내장 사전 원형 표 사용). 사전 데이터를 불러온 뒤 돌려준다.
 * @returns {Promise<(w: string) => string[]>}
 */
export async function getLemmaOf() {
  getDictionary();
  const bundled = /** @type {any} */ (getDictionaryProvider('bundled'));
  await bundled.ready();
  const dict = bundled.lemmaDict();
  return (w) => lemmaCandidates(w, dict);
}

export { USER_DICT_LIMITS, termKey, appliesTo, rankEntries, cleanEntry, listUserDict, saveUserEntry, saveUserTerm, termEntries, groupRowsByCategories, deleteUserEntries, invalidateUserDict,
  findUserEntries, glossMeaning, normalizeSenses, entrySenses, sensesText, withUserSenses, migrateVocabMeanings } from './userDict.js';

/**
 * 문장 기계 번역(내 사전 우선 적용, SRS-DIC-009·VWR-011). 원문 속 내 사전 용어를 대표 뜻으로 바꿔 번역기에 보낸다
 * (glossaryText). 바꾼 문장이 캐시 키가 되므로 내 사전을 고치면 다음 번역부터 반영된다.
 * @param {string[]} texts
 * @param {string[] | undefined} categories 패키지 카테고리(맥락 밖이면 undefined = 모든 항목)
 * @param {{ signal?: AbortSignal, reuse?: (i: number, src: string) => ({ text: string, provider?: string|null } | null) }} [opt]
 *   reuse: 저장된 번역 확인(src = 번역기에 보낼 글). 돌려주면 그 문장은 보내지 않는다.
 * @returns {Promise<{ texts: string[], provider: string|null, providers: (string|null)[], srcs: string[], reused: boolean[],
 *   applied: { term: string, meaning: string }[][] } | { texts: null, error: string }>}
 */
export async function translateSentences(texts, categories, opt = {}) {
  getDictionary();
  const bundled = /** @type {any} */ (getDictionaryProvider('bundled'));
  await bundled.ready().catch(() => {});
  const lemmaDict = bundled.lemmaDict?.() || null;
  const prepared = await Promise.all(texts.map((x) => glossaryText(x, categories, { lemmaDict }).catch(() => ({ text: x, applied: [] }))));
  // 저장된 번역 재사용(SRS-VWR-011): reuse(i, 보낼 글)가 번역을 돌려주면 그 문장은 번역기에 보내지 않는다.
  const reused = prepared.map((x, i) => (opt.reuse ? opt.reuse(i, x.text) : null) || null);
  const todo = prepared.map((_, i) => i).filter((i) => !reused[i]);
  const providers = reused.map((r) => (r ? r.provider || null : null));
  const out = reused.map((r) => (r ? r.text : ''));
  let provider = providers.find(Boolean) || null;
  if (todo.length) {
    const r = await getTranslator().translateDetailed(todo.map((i) => prepared[i].text), opt);
    if (!r.texts) return r;
    // 번역기가 끼워 넣은 뜻을 다른 말로 바꾸면 적용되지 않은 것이다. 원인을 가를 수 있게 공급자·건수만 남긴다(원문은 남기지 않음).
    const dropped = todo.reduce((n, i, k) => n + prepared[i].applied.filter((a) => !String(r.texts[k] || '').includes(a.meaning)).length, 0);
    if (dropped) log('WARN', 'api', 'glossary meaning dropped by translator', { provider: r.provider, dropped });
    todo.forEach((i, k) => { out[i] = r.texts[k]; providers[i] = r.provider; });
    provider = r.provider;
  }
  return { texts: out, provider, providers, srcs: prepared.map((x) => x.text), reused: reused.map(Boolean), applied: prepared.map((x) => x.applied) };
}

/**
 * 문장 안 사용자 사전 용어(문장 번역 아래 "내 사전" 줄, SRS-DIC-009).
 * @param {string} text
 * @param {string[] | undefined} categories 패키지 카테고리
 */
export async function userTermsIn(text, categories) {
  getDictionary();
  const bundled = /** @type {any} */ (getDictionaryProvider('bundled'));
  await bundled.ready().catch(() => {});
  return termsInText(text, categories, { lemmaDict: bundled.lemmaDict?.() || null });
}
