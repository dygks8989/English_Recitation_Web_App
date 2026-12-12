/**
 * words 모듈 공개 인터페이스: 사전·숙어 검색(SRS-DIC), 단어장(SRS-WBK), 단어 학습(SRS-WQZ).
 * 다른 모듈은 이 파일만 import한다(SRS-SYS-009).
 */
import { STORES, transaction, promisify, get, put, getSetting, addApiUsage, getApiUsage, log, secretInfo, readSecret } from '../data/index.js';
import { DictData } from './data.js';
import { createBundledDictionary } from './bundled.js';
import { createFreeDictionary } from './freeDictionary.js';
import { createDictionaryService } from './lookup.js';
import { lemmaCandidates } from './lemma.js';
import { registerDictionaryProvider, getDictionaryProvider, registerTranslationProvider, listTranslationProviders } from './provider.js';
import { findUserEntries, termsInText, glossaryText } from './userDict.js';
import { createBrowserTranslator, createAzureTranslator, createMyMemoryTranslator, createTranslationService, AZURE_TRANSLATOR_ID } from './translate.js';

export { wordTokens, normalizeWord, lemmaCandidates, phraseCandidates, suffixCandidates } from './lemma.js';
export { POS_KEYS, normalizePos, DictError, DICT_TIMEOUT_MS, registerDictionaryProvider, registerTranslationProvider,
  getTranslationProvider, listDictionaryProviders, listTranslationProviders } from './provider.js';
export { createTranslationService, createBrowserTranslator, createMyMemoryTranslator, createDailyMeter, parseMyMemory, splitForLimit,
  decodeEntities, TranslateError, TRANSLATE_MAX_TEXTS, MYMEMORY_DAILY_CHARS, createAzureTranslator, parseAzureTranslation, azureTranslatorError,
  AZURE_TRANSLATOR_ID, AZURE_TRANSLATOR_MONTHLY_CHARS } from './translate.js';

/** Azure Translator 키 비밀 이름(settings 'api.azureTranslator', 백업·로그 제외). */
export const AZURE_TRANSLATOR_SECRET = 'azureTranslator';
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

/** @type {ReturnType<typeof createAzureTranslator> | null} */
let azureTranslator = null;

/** 번역 API 호출 기록: 성공 글자 수는 월 사용량(MyMemory)에, 모든 호출은 로그에(SRS-ITF-015, MNT-004). Azure는 어댑터가 직접 더한다. */
const onTranslateCall = ({ provider, ms, status, chars }) => {
  if (status === 200 && provider !== AZURE_TRANSLATOR_ID) addApiUsage(provider, 'translate', chars, 'char').catch(() => {});
  log(typeof status === 'number' && status < 400 ? 'INFO' : 'WARN', 'api', 'translate request', { provider, ms: Math.round(ms), status, chars });
};

/**
 * 앱 번역 서비스: 브라우저 내장 번역기(기기 안) → Azure Translator(본인 키를 등록했을 때, 월 200만 자) → MyMemory(하루 5,000자) 순.
 * 외부 공급자 둘은 설정 dictionary.translateOnline과 외부 전송 동의를 따른다. 결과는 dict_cache에 30일 둔다.
 */
export function getTranslator() {
  if (!translator) {
    registerTranslationProvider(createBrowserTranslator());
    azureTranslator = createAzureTranslator({
      enabled: () => !!getSetting('dictionary.translateOnline'),
      info: () => secretInfo(AZURE_TRANSLATOR_SECRET),
      readKey: () => readSecret(AZURE_TRANSLATOR_SECRET),
      usage: { get: () => getApiUsage(AZURE_TRANSLATOR_ID, 'translate'), add: (n) => addApiUsage(AZURE_TRANSLATOR_ID, 'translate', n, 'char') },
      onCall: onTranslateCall,
    });
    registerTranslationProvider(azureTranslator);
    registerTranslationProvider(createMyMemoryTranslator({ enabled: () => !!getSetting('dictionary.translateOnline'), onCall: onTranslateCall }));
    translator = createTranslationService({ providers: listTranslationProviders, cache: dbCache, allowOnline: () => translateConsent() });
  }
  return translator;
}

/**
 * Azure Translator 키 상태(설정 화면용). 키를 저장·삭제했으면 keyChanged로 키 오류 표시를 지운다.
 * @param {boolean} [keyChanged]
 * @returns {Promise<{ configured: boolean, region: string, last4: string, authError: boolean }>}
 */
export async function azureTranslatorState(keyChanged = false) {
  getTranslator();
  return /** @type {any} */ (azureTranslator).prepare({ force: true, resetError: keyChanged });
}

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
      getTranslator,
      userEntries: (keys, cats) => findUserEntries(keys, cats).catch(() => []),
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
  translator?.clearMemory();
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

export { USER_DICT_LIMITS, termKey, appliesTo, rankEntries, cleanEntry, listUserDict, saveUserEntry, deleteUserEntries, invalidateUserDict,
  findUserEntries, glossMeaning } from './userDict.js';

/**
 * 문장 기계 번역(내 사전 우선 적용, SRS-DIC-009·VWR-011). 원문 속 내 사전 용어를 대표 뜻으로 바꿔 번역기에 보낸다
 * (glossaryText). 바꾼 문장이 캐시 키가 되므로 내 사전을 고치면 다음 번역부터 반영된다.
 * @param {string[]} texts
 * @param {string[] | undefined} categories 패키지 카테고리(맥락 밖이면 undefined = 모든 항목)
 * @param {{ signal?: AbortSignal }} [opt]
 * @returns {Promise<{ texts: string[], provider: string, applied: { term: string, meaning: string }[][] } | { texts: null, error: string }>}
 */
export async function translateSentences(texts, categories, opt = {}) {
  getDictionary();
  const bundled = /** @type {any} */ (getDictionaryProvider('bundled'));
  await bundled.ready().catch(() => {});
  const lemmaDict = bundled.lemmaDict?.() || null;
  const prepared = await Promise.all(texts.map((x) => glossaryText(x, categories, { lemmaDict }).catch(() => ({ text: x, applied: [] }))));
  const r = await getTranslator().translateDetailed(prepared.map((x) => x.text), opt);
  if (!r.texts) return r;
  return { ...r, applied: prepared.map((x) => x.applied) };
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
