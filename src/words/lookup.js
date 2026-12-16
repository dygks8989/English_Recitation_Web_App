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
 * 사용자 사전(SRS-DIC-009): deps.userEntries가 있으면 단어(원형 후보·원문 형태)·구 전체 키로 찾아 res.user에 담는다
 * (opt.categories = 패키지 카테고리, 맥락에 적용되는 항목만). 화면은 이것을 맨 위에 보이고, 구의 단어별 뜻·직역도 사용자 뜻을 먼저 쓴다.
 * 구의 기계 번역도 deps.glossary로 내 사전 용어를 뜻으로 바꾼 원문을 보낸다(문장 번역과 같은 방식).
 *
 * 구 검색 처리 로직(2~5단어):
 * 1. 구 전체의 원형 조합(phraseCandidates)이 숙어 표제어와 맞으면 "숙어".
 * 2. 아니면 구간 안에서 가장 긴(같으면 앞쪽) 숙어를 찾아 함께 보이고, 구 전체는 번역 어댑터(translate.js)로 기계 번역한다.
 * 3. 번역 어댑터를 쓸 수 없으면 직역: 왼쪽부터 가장 긴 숙어 구간은 숙어 뜻으로, 나머지 단어는 첫 뜻으로 바꾸고
 *    관사(a·an·the)는 뺀 뒤 이어 붙인다(glossPhrase). 단어별 뜻 목록을 함께 만든다.
 */
import { lemmaCandidates, normalizeWord, phraseCandidates } from './lemma.js';
import { orderByPos, hasPos } from './senses.js';
import { PRIMARY } from './supplement.js';
import { DictError } from './provider.js';

/** 온라인 사전 결과 캐시 유효 기간(SRS-PRF-005, P-19). */
export const DICT_CACHE_DAYS = 30;
/** 유사 단어 제안: 편집 거리 상한·최대 개수(SRS-ITF-014). */
export const SUGGEST_MAX_DISTANCE = 2;
export const SUGGEST_MAX = 5;
/** 구 검색 단어 수(SRS-DIC-008). */
export const PHRASE_MIN = 2;
export const PHRASE_MAX = 50;
/** 숙어 대조 창의 최대 단어 수(숙어·구동사는 이보다 길지 않다). */
const IDIOM_SPAN_MAX = 8;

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

/** 직역에서 빼는 관사. */
const ARTICLES = new Set(['a', 'an', 'the']);

/**
 * 단어별 직역(번역 어댑터가 없을 때). 숙어 구간은 숙어 뜻 하나로, 관사는 빼고, 나머지는 단어 첫 뜻(없으면 원문).
 * 숙어 뜻이 "...에 따르면"처럼 목적어 자리(앞쪽 "..."·"…")로 시작하면, 뒤따르는 단어들(다음 숙어 전까지)의 직역을
 * 그 자리에 넣는다(한국어 어순: according to the Spirit → "정신에 따르면"). 끝의 자리 표시는 지운다.
 * @param {PhraseWord[]} wordList
 * @param {{ start: number, end: number, meaning: string }[]} spans 겹치지 않는 숙어 구간(앞에서부터)
 */
export function glossPhrase(wordList, spans) {
  const PH = /^(\.{2,}|…)\s*/;
  const word = (w) => (ARTICLES.has(w.surface.toLowerCase()) ? '' : w.meaning || w.surface);
  const out = [];
  for (let i = 0; i < wordList.length;) {
    const sp = spans.find((x) => x.start === i);
    if (!sp) { out.push(word(wordList[i++])); continue; }
    let meaning = sp.meaning.replace(/\s*(\.{2,}|…)$/, '');
    i = sp.end;
    if (PH.test(meaning)) {
      const next = spans.find((x) => x.start >= i)?.start ?? wordList.length;
      const obj = wordList.slice(i, next).map(word).filter(Boolean).join(' ');
      if (obj) { meaning = obj + meaning.replace(PH, ''); i = next; }
    }
    out.push(meaning);
  }
  return out.filter(Boolean).join(' ');
}

/**
 * @typedef {{ get: (key: string) => Promise<{ result: any, at: number } | undefined>, put: (key: string, value: { result: any, at: number }) => Promise<void> }} DictCache
 * @typedef {import('./provider.js').DictEntry} DictEntry
 * @typedef {{ type: 'word', query: string, lemma: string, candidates: string[], entry: DictEntry | null, online: DictEntry | null,
 *   phonetic: string, status: 'ok'|'notFound'|'failed', error?: string, suggestions: string[], user: any[] }} WordResult
 * @typedef {{ surface: string, lemma: string, meaning: string, user?: boolean }} PhraseWord
 * @typedef {{ type: 'phrase', query: string, words: string[], status: 'ok', idiom: DictEntry | null,
 *   inner: { entry: DictEntry, start: number, end: number } | null, literal: { text: string, machine: boolean, provider?: string } | null,
 *   wordList: PhraseWord[], user: any[] }} PhraseResult
 *   literal.machine: 번역 어댑터 결과(provider = 공급자 id)면 true, 단어별 직역이면 false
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
 *   userEntries?: (keys: string[], categories: string[] | undefined) => Promise<any[]>,
 *   glossary?: (text: string, categories: string[] | undefined) => Promise<{ text: string }>,
 * }} deps userEntries: 사용자 사전 항목 찾기(SRS-DIC-009) glossary: 기계 번역 전 원문 속 내 사전 용어를 그 뜻으로 바꾼다(userDict.js glossaryText) onCall: 온라인 공급자를 실제로 부를 때마다(캐시 적중 제외) 호출 — 사용량 집계·로그(SRS-ITF-015, MNT-004)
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
   * 원형 후보 → 내장 사전 항목(문맥 품사 반영). 단어 검색과 구의 단어별 뜻이 함께 쓴다.
   * @param {string} surface @param {string | null} [tag] @param {string} [lemmaOpt] @param {boolean} [initial] 문장 첫 단어(대문자가 문법상일 수 있음)
   * @returns {Promise<{ entry: any, candidates: string[] }>}
   */
  async function lookupEntry(surface, tag, lemmaOpt, initial = false) {
    const opt = { tag, lemma: lemmaOpt };
    let candidates = opt.lemma ? [opt.lemma] : lemmaCandidates(surface, bundled.lemmaDict());
    // 문맥 품사(SRS-DIC-002): 원형 후보 중 그 품사 뜻이 있는 것을 고른다(this ground → ground 명사, grind 아님).
    // 조동사 자리의 should·would·could·might는 원형(shall·will·can·may)보다 원래 형태 표제어가 뜻이 정확하다.
    const surf = normalizeWord(surface);
    if (!opt.lemma && opt.tag && surf && !candidates.includes(surf) && bundled.has(surf)) candidates = [...candidates, surf];
    // 앱 대표 뜻이 있는 형태(should·him·living 등)는 원형보다 그 형태 자체를 먼저 보인다(문맥 없을 때).
    if (!opt.lemma && !opt.tag && surf && Object.hasOwn(PRIMARY, surf) && candidates[0] !== surf) candidates = [surf, ...candidates.filter((c) => c !== surf)];
    const found = [];
    // 원형 후보는 소문자이므로 소문자 표제어만 찾는다(대문자 표제어는 아래 대소문자 구분에서).
    for (const c of candidates) { const e = await bundled.lookup(c, { exact: !opt.lemma }); if (e) found.push(e); }
    let entry = found[0] || null;
    if (!opt.lemma && opt.tag) {
      const own = found.find((e) => e.term === surf);
      if (opt.tag === 'AUX' && own) entry = own;
      else if (entry && !hasPos(entry.senses, opt.tag)) entry = found.find((e) => hasPos(e.senses, opt.tag)) || entry;
      if (entry && entry !== found[0]) candidates = [entry.term, ...candidates.filter((c) => c !== entry.term)];
    }
    if (!opt.lemma) ({ entry, candidates } = await applyCase(surface, entry, candidates, initial));
    if (entry && opt.tag) entry = { ...entry, senses: orderByPos(entry.senses, opt.tag) };
    return { entry, candidates };
  }

  /**
   * 대소문자 구분(SRS-DIC-002): 원문에 쓰인 형태의 표제어를 고른다(god ≠ God, polish ≠ Polish).
   * - 소문자 단어: 소문자 표제어만. 같은 철자의 대문자 표제어(고유명사 등)는 후보로만 보인다.
   * - 대문자가 든 단어: 대문자 표제어(원래 형태 → 첫 글자 대문자 → 전부 대문자, 원형 후보도 같은 순)를 먼저,
   *   소문자 뜻은 후보로. 단 문장 첫 단어는 대문자가 문법상일 수 있으므로 소문자 표제어가 있으면 그것을 먼저.
   * @param {string} surface @param {any} entry 소문자 표제어 결과 @param {string[]} candidates @param {boolean} initial
   */
  async function applyCase(surface, entry, candidates, initial) {
    const cased = String(surface).replace(/[’‘]/g, "'").trim().replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9.]+$/g, '').replace(/'s$/i, '');
    if (!cased) return { entry, candidates };
    const hasUpper = /[A-Z]/.test(cased);
    const cap = (w) => w.charAt(0).toUpperCase() + w.slice(1);
    const keys = [...new Set([hasUpper ? cased : cap(cased), ...candidates.map(cap)])];
    let upper = null;
    for (const k of keys) { upper = await bundled.lookup(k, { exact: true }); if (upper) break; }
    if (!upper) {
      // 내장 사전에 어느 쪽도 없는 대문자 단어(Cephas 등 고유명사): 원문 형태 그대로를 표제어로 쓴다
      // (온라인 사전·내 사전·직접 등록도 이 형태로). 끝 마침표는 약어(U.S.)가 아니면 뗀다.
      if (hasUpper && !entry) {
        const bare = /[A-Za-z]\.[A-Za-z]/.test(cased) ? cased : cased.replace(/\.+$/, '');
        return { entry, candidates: [bare, ...candidates.filter((c) => c !== bare.toLowerCase() && c !== bare)] };
      }
      return { entry, candidates };
    }
    const rest = candidates.filter((c) => c !== upper.term);
    if (hasUpper && !(initial && entry)) return { entry: upper, candidates: [upper.term, ...rest] };
    return { entry, candidates: [...rest, upper.term] };
  }

  /**
   * 단어 검색.
   * @param {string} surface 원문 단어
   * @param {{ signal?: AbortSignal, lemma?: string, categories?: string[], tag?: string, initial?: boolean }} [opt] lemma를 주면 원형 복원 없이 그 표제어를 찾는다(후보 전환).
   *   categories: 패키지 카테고리(사용자 사전 적용 범위), tag: 문장 속 품사 태그(learning tagWords, 없으면 문맥 없음)
   * @returns {Promise<WordResult>}
   */
  async function lookupWord(surface, opt = {}) {
    await bundled.ready();
    const { entry, candidates } = await lookupEntry(surface, opt.tag, opt.lemma, !!opt.initial);
    const lemma = entry?.term || candidates[0] || normalizeWord(surface);
    /** @type {WordResult} */
    const res = { type: 'word', query: surface, lemma, candidates, entry, online: null, phonetic: '', status: 'ok', suggestions: [], user: [] };
    if (deps.userEntries) res.user = await deps.userEntries([...new Set([lemma, ...candidates, normalizeWord(surface)])], opt.categories);
    let failure = null;
    try {
      res.online = (await onlineLookup(lemma, opt.signal)).result;
    } catch (err) {
      if (!(err instanceof DictError)) throw err;
      failure = err.code;
    }
    if (!entry && res.online) res.online = await translateSenses(res.online, opt.signal);
    res.phonetic = entry?.phonetic || res.online?.phonetic || bundled.phonetic(lemma);
    if (!entry && !res.online && !res.user.length) {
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
   * 구 검색(2~50단어).
   * @param {string[]} words 원문 단어
   * @param {{ signal?: AbortSignal, categories?: string[], tags?: (string | null)[], initial?: boolean, noTranslate?: boolean }} [opt] tags: 단어별 문장 속 품사 태그(직역·단어별 뜻), initial: 첫 단어가 문장 첫 단어,
   *   noTranslate: 번역기를 부르지 않고 사전 직역만(이미 번역이 실패한 경우)
   * @returns {Promise<PhraseResult>}
   */
  async function lookupPhrase(words, opt = {}) {
    await bundled.ready();
    const ws = words.slice(0, PHRASE_MAX);
    /** @type {PhraseResult} */
    const res = { type: 'phrase', query: ws.join(' '), words: ws, tags: opt.tags || null, status: 'ok', idiom: null, inner: null, literal: null, wordList: [], user: [] };
    if (deps.userEntries) res.user = await deps.userEntries([res.query], opt.categories);
    const whole = matchIdiom(ws);
    if (whole) { res.idiom = await bundled.lookup(whole); return res; }
    // 구간 안 가장 긴 숙어(길이 내림차순, 같은 길이면 앞쪽)
    outer: for (let len = Math.min(ws.length - 1, IDIOM_SPAN_MAX); len >= PHRASE_MIN; len--) {
      for (let s = 0; s + len <= ws.length; s++) {
        const k = matchIdiom(ws.slice(s, s + len));
        if (k) { const e = await bundled.lookup(k); if (e) { res.inner = { entry: e, start: s, end: s + len }; break outer; } }
      }
    }
    for (const [i, w] of ws.entries()) {
      const tag = opt.tags?.[i] || null;
      const r = await lookupEntry(w, tag, undefined, i === 0 && !!opt.initial);
      const { entry: e, candidates: cands } = r;
      const lemma = e?.term || cands[0] || normalizeWord(w);
      const mine = deps.userEntries ? (await deps.userEntries([...new Set([lemma, ...cands, normalizeWord(w)])], opt.categories))[0] : null;
      res.wordList.push(mine ? { surface: w, lemma, meaning: firstMeaning(mine.senses?.[0]?.meanings?.[0] ?? mine.meaning), user: true }
        : { surface: w, lemma, meaning: firstMeaning(e?.senses.find((x) => x.ko)?.ko) });
    }
    const tr = opt.noTranslate ? null : deps.getTranslator?.();
    if (tr?.isAvailable()) {
      try {
        const src = deps.glossary ? (await deps.glossary(res.query, opt.categories).catch(() => null))?.text || res.query : res.query;
        const r = tr.translateDetailed ? await tr.translateDetailed([src], { from: 'en', to: 'ko', signal: opt.signal })
          : { texts: await tr.translate([src], { from: 'en', to: 'ko', signal: opt.signal }), provider: tr.id };
        if (r.texts?.[0]) res.literal = { text: r.texts[0], machine: true, provider: r.provider };
      } catch (err) { if (opt.signal?.aborted) throw err; /* 아래 직역으로 대체 */ }
    }
    if (!res.literal?.text) {
      // 왼쪽부터 가장 긴 숙어 구간(겹치지 않게)을 숙어 뜻으로 묶는다.
      const spans = [];
      for (let s = 0; s < ws.length - 1;) {
        let found = null;
        for (let len = Math.min(IDIOM_SPAN_MAX, ws.length - s); len >= PHRASE_MIN && !found; len--) {
          const k = len === ws.length ? null : matchIdiom(ws.slice(s, s + len));
          const e = k ? await bundled.lookup(k) : null;
          const meaning = firstMeaning(e?.senses.find((x) => x.ko)?.ko);
          if (meaning) found = { start: s, end: s + len, meaning };
        }
        if (found) { spans.push(found); s = found.end; } else s++;
      }
      res.literal = { text: glossPhrase(res.wordList, spans), machine: false };
    }
    return res;
  }

  return { lookupWord, lookupPhrase, suggest, clearMemory: () => memory.clear() };
}
