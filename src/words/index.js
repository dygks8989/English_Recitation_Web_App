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
import { registerDictionaryProvider, getDictionaryProvider, getTranslationProvider } from './provider.js';

export { wordTokens, normalizeWord, lemmaCandidates, phraseCandidates, suffixCandidates } from './lemma.js';
export { POS_KEYS, normalizePos, DictError, DICT_TIMEOUT_MS, registerDictionaryProvider, registerTranslationProvider,
  getTranslationProvider, listDictionaryProviders } from './provider.js';
export { DictData } from './data.js';
export { createBundledDictionary } from './bundled.js';
export { createFreeDictionary, parseFreeDictionary } from './freeDictionary.js';
export { createDictionaryService, editDistance, firstMeaning, DICT_CACHE_DAYS, SUGGEST_MAX, SUGGEST_MAX_DISTANCE, PHRASE_MIN, PHRASE_MAX } from './lookup.js';

/** IndexedDB 사전 캐시(dict_cache). */
const dbCache = {
  get: (key) => get(STORES.dictCache, key),
  put: (key, value) => put(STORES.dictCache, { key, ...value }),
};

/** @type {ReturnType<typeof createDictionaryService> | null} */
let service = null;

/**
 * 앱 사전 서비스(내장 사전 + 온라인 보강 + 캐시). 처음 부를 때 공급자를 등록한다.
 */
export function getDictionary() {
  if (!service) {
    const data = new DictData();
    registerDictionaryProvider(createBundledDictionary(data));
    registerDictionaryProvider(createFreeDictionary());
    service = createDictionaryService({
      bundled: /** @type {any} */ (getDictionaryProvider('bundled')),
      online: getDictionaryProvider('freedictionary'),
      cache: dbCache,
      onlineEnabled: () => !!getSetting('dictionary.online'),
      getTranslator: getTranslationProvider,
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

/** 사전 캐시 건수(SRS-PRF-005 ③). */
export async function dictCacheCount() {
  return transaction([STORES.dictCache], 'readonly', (tx) => promisify(tx.objectStore(STORES.dictCache).count()));
}

/** 사전 캐시 비우기(메모리 포함). */
export async function clearDictCache() {
  await transaction([STORES.dictCache], 'readwrite', (tx) => promisify(tx.objectStore(STORES.dictCache).clear()));
  service?.clearMemory();
}

export { VOCAB_LIMITS, LABEL_COLORS, lemmaKey, findVocab, addFavorite, removeFavorites, updateVocab, removeContext, saveLabel, deleteLabel,
  listLabels, setLabelFor, setWordLabels, statsByWord, listVocabulary, filterSortVocab, getVocabDetail,
  listAllContexts } from './vocab.js';
export { WQZ_LIMITS, WQZ_TYPES, enKey, koKey, meaningsOf, primaryMeaning, selectQuizWords, findTermSpan, contextSentence, meaningChoices,
  buildWordQuestions, gradeWordAnswer, WordQuizSession, wordResultRecord, shuffleWith } from './wordQuiz.js';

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
