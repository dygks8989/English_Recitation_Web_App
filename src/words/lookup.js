/**
 * 사전 검색 서비스(SRS-DIC-002/003/007/008, SRS-ITF-012~014, SRS-PRF-005).
 *
 * 단어 검색 처리 로직:
 * 1. 원형 후보(lemma.js)를 구해 내장 사전(한국어 뜻)에서 처음 맞는 표제어를 찾는다. 소문자 후보가 모두 없으면
 *    원문 대소문자로 고유명사·약어 조각을 찾는다(Israel, NATO).
 * 2. 온라인 보강(설정 dictionary.online, 기본 켬)이면 온라인 공급자(영영 풀이·예문·발음 기호)를 부른다.
 *    결과는 성공·결과 없음 모두 30일 캐시하고(유효 기간 안 재호출 0회), 메모리에도 둔다.
 * 3. 상태: 내장 사전에 있으면 ok(온라인 실패는 무시). 없고 온라인에 있으면 ok(번역 어댑터가 있으면 영어 풀이를
 *    번역해 "기계 번역" 표시). 둘 다 없을 때 온라인 호출이 실패했으면 failed(E-DIC-002), 아니면 notFound(E-DIC-001) + 유사 단어.
 *
 * 구 검색 처리 로직(2~5단어):
 * 1. 구 전체의 원형 조합(phraseCandidates)이 숙어 표제어와 맞으면 "숙어".
 * 2. 아니면 구간 안에서 가장 긴(같으면 앞쪽) 숙어를 찾아 함께 보이고, 구 전체는 번역 어댑터로 직역
 *    (없으면 단어별 첫 뜻을 순서대로 이어 붙임), 단어별 뜻 목록을 만든다.
 */
import { lemmaCandidates, normalizeWord, phraseCandidates } from './lemma.js';
import { DictError } from './provider.js';

/** 온라인 사전 결과 캐시 유효 기간(SRS-PRF-005, P-19). */
export const DICT_CACHE_DAYS = 30;
/** 유사 단어 제안: 편집 거리 상한·최대 개수(SRS-ITF-014). */
export const SUGGEST_MAX_DISTANCE = 2;
export const SUGGEST_MAX = 5;
/** 구 검색 단어 수(SRS-DIC-008). */
export const PHRASE_MIN = 2;
export const PHRASE_MAX = 5;

/**
 * 편집 거리(레벤슈타인). max를 넘으면 max + 1을 돌려 일찍 끝낸다.
 * @param {string} a @param {string} b @param {number} [max]
 */
export function editDistance(a, b, max = Infinity) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (cur[j] < rowMin) rowMin = cur[j];
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

/** 뜻 문자열의 첫 뜻("달리다, 뛰다" → "달리다"). */
export const firstMeaning = (ko) => String(ko || '').split(/[,;]/)[0].trim();

/**
 * @typedef {{ get: (key: string) => Promise<{ result: any, at: number } | undefined>, put: (key: string, value: { result: any, at: number }) => Promise<void> }} DictCache
 * @typedef {import('./provider.js').DictEntry} DictEntry
 * @typedef {{ type: 'word', query: string, lemma: string, candidates: string[], entry: DictEntry | null, online: DictEntry | null,
 *   phonetic: string, status: 'ok'|'notFound'|'failed', error?: string, suggestions: string[] }} WordResult
 * @typedef {{ surface: string, lemma: string, meaning: string }} PhraseWord
 * @typedef {{ type: 'phrase', query: string, words: string[], status: 'ok', idiom: DictEntry | null,
 *   inner: { entry: DictEntry, start: number, end: number } | null, literal: { text: string, machine: boolean } | null, wordList: PhraseWord[] }} PhraseResult
 */

/**
 * @param {{
 *   bundled: ReturnType<typeof import('./bundled.js').createBundledDictionary>,
 *   online?: import('./provider.js').DictionaryProvider | null,
 *   cache?: DictCache | null,
 *   onlineEnabled?: () => boolean,
 *   getTranslator?: () => import('./provider.js').TranslationProvider | null,
 *   wordKeys?: () => Promise<string[]>,
 *   rank?: () => Promise<(w: string) => number>,
 *   now?: () => number,
 *   onCall?: (call: { provider: string, ms: number, status: number | string }) => void,
 * }} deps onCall: 온라인 공급자를 실제로 부를 때마다(캐시 적중 제외) 호출 — 사용량 집계·로그(SRS-ITF-015, MNT-004)
 */
export function createDictionaryService(deps) {
  const { bundled } = deps;
  const now = deps.now || Date.now;
  /** @type {Map<string, { result: any, at: number }>} */
  const memory = new Map();
  const ttl = DICT_CACHE_DAYS * 86400e3;

  /** 온라인 공급자 호출(캐시 우선). 실패는 DictError. */
  async function onlineLookup(term, signal) {
    const p = deps.online;
    if (!p || !(deps.onlineEnabled?.() ?? true) || !p.isAvailable()) return { result: null, skipped: true };
    const key = `${p.id}:${term.toLowerCase()}`;
    let hit = memory.get(key) || await deps.cache?.get(key).catch(() => undefined);
    if (hit && now() - hit.at < ttl) { memory.set(key, hit); return { result: hit.result }; }
    const t0 = now();
    let result;
    try {
      result = await p.lookup(term, { signal });
    } catch (err) {
      deps.onCall?.({ provider: p.id, ms: now() - t0, status: err?.code === 'server' ? err.cause : (err?.code || err?.name || 'error') });
      throw err;
    }
    deps.onCall?.({ provider: p.id, ms: now() - t0, status: result ? 200 : 404 });
    hit = { result, at: now() };
    memory.set(key, hit);
    await deps.cache?.put(key, hit).catch(() => {});
    return { result };
  }

  /** 영어 풀이만 있는 결과에 기계 번역 한국어 뜻을 붙인다(번역 어댑터가 있을 때). */
  async function translateSenses(entry, signal) {
    const tr = deps.getTranslator?.();
    if (!tr || !entry) return entry;
    try {
      const ko = await tr.translate(entry.senses.map((s) => s.en), { from: 'en', to: 'ko', signal });
      return { ...entry, senses: entry.senses.map((s, i) => ({ ...s, ko: ko[i] || '', machine: !!ko[i] })) };
    } catch { return entry; }
  }

  /**
   * 유사 단어(편집 거리 2 이하, 최대 5개, 거리 → 빈도 순).
   * @param {string} word
   */
  async function suggest(word) {
    const w = normalizeWord(word);
    if (!w || !deps.wordKeys) return [];
    const [keys, rank] = await Promise.all([deps.wordKeys(), deps.rank ? deps.rank() : Promise.resolve(() => 0)]);
    const found = [];
    for (const k of keys) {
      if (k === w || Math.abs(k.length - w.length) > SUGGEST_MAX_DISTANCE) continue;
      const d = editDistance(w, k, SUGGEST_MAX_DISTANCE);
      if (d <= SUGGEST_MAX_DISTANCE) found.push([k, d, rank(k)]);
    }
    found.sort((a, b) => a[1] - b[1] || a[2] - b[2] || a[0].localeCompare(b[0]));
    return found.slice(0, SUGGEST_MAX).map((x) => x[0]);
  }

  /**
   * 단어 검색.
   * @param {string} surface 원문 단어
   * @param {{ signal?: AbortSignal, lemma?: string }} [opt] lemma를 주면 원형 복원 없이 그 표제어를 찾는다(후보 전환).
   * @returns {Promise<WordResult>}
   */
  async function lookupWord(surface, opt = {}) {
    await bundled.ready();
    const candidates = opt.lemma ? [opt.lemma] : lemmaCandidates(surface, bundled.lemmaDict());
    let entry = null;
    for (const c of candidates) { entry = await bundled.lookup(c); if (entry) break; }
    if (!entry && !opt.lemma) {
      const cased = String(surface).replace(/[’‘]/g, "'").trim().replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9.]+$/g, '').replace(/'s$/i, '');
      if (/[A-Z]/.test(cased)) entry = await bundled.lookup(cased);
    }
    const lemma = entry?.term || candidates[0] || normalizeWord(surface);
    /** @type {WordResult} */
    const res = { type: 'word', query: surface, lemma, candidates, entry, online: null, phonetic: '', status: 'ok', suggestions: [] };
    let failure = null;
    try {
      res.online = (await onlineLookup(lemma, opt.signal)).result;
    } catch (err) {
      if (!(err instanceof DictError)) throw err;
      failure = err.code;
    }
    if (!entry && res.online) res.online = await translateSenses(res.online, opt.signal);
    res.phonetic = entry?.phonetic || res.online?.phonetic || bundled.phonetic(lemma);
    if (!entry && !res.online) {
      if (failure) { res.status = 'failed'; res.error = failure; }
      else { res.status = 'notFound'; res.suggestions = await suggest(surface); }
    }
    return res;
  }

  /** 단어들 중 숙어 표제어와 맞는 첫 원형 조합의 표제어. */
  function matchIdiom(words) {
    const dict = bundled.lemmaDict();
    return phraseCandidates(words, dict).find((k) => dict.has(k)) || null;
  }

  /**
   * 구 검색(2~5단어).
   * @param {string[]} words 원문 단어
   * @param {{ signal?: AbortSignal }} [opt]
   * @returns {Promise<PhraseResult>}
   */
  async function lookupPhrase(words, opt = {}) {
    await bundled.ready();
    const ws = words.slice(0, PHRASE_MAX);
    /** @type {PhraseResult} */
    const res = { type: 'phrase', query: ws.join(' '), words: ws, status: 'ok', idiom: null, inner: null, literal: null, wordList: [] };
    const whole = matchIdiom(ws);
    if (whole) { res.idiom = await bundled.lookup(whole); return res; }
    // 구간 안 가장 긴 숙어(길이 내림차순, 같은 길이면 앞쪽)
    outer: for (let len = ws.length - 1; len >= PHRASE_MIN; len--) {
      for (let s = 0; s + len <= ws.length; s++) {
        const k = matchIdiom(ws.slice(s, s + len));
        if (k) { const e = await bundled.lookup(k); if (e) { res.inner = { entry: e, start: s, end: s + len }; break outer; } }
      }
    }
    for (const w of ws) {
      const cands = lemmaCandidates(w, bundled.lemmaDict());
      let e = null;
      for (const c of cands) { e = await bundled.lookup(c); if (e) break; }
      res.wordList.push({ surface: w, lemma: e?.term || cands[0] || normalizeWord(w), meaning: firstMeaning(e?.senses.find((x) => x.ko)?.ko) });
    }
    const tr = deps.getTranslator?.();
    if (tr) {
      try { res.literal = { text: (await tr.translate([res.query], { from: 'en', to: 'ko', signal: opt.signal }))[0] || '', machine: true }; } catch { /* 아래 대체 */ }
    }
    if (!res.literal?.text) res.literal = { text: res.wordList.map((x) => x.meaning || x.surface).join(' '), machine: false };
    return res;
  }

  return { lookupWord, lookupPhrase, suggest, clearMemory: () => memory.clear() };
}
