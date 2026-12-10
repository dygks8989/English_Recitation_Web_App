/**
 * 번역 어댑터(TranslationProvider)와 번역 서비스(SRS-DIC-003/008, SRS-VWR-011, SRS-ITF-012/015).
 *
 * 공급자(무료 원칙, DEC-002):
 * - browser: 브라우저 내장 번역기(Chrome Translator API). 기기 안에서 번역(외부 전송 없음, 오프라인), 키·비용 없음.
 *   브라우저가 지원하지 않으면(unavailable) 건너뛴다. 언어 모델을 처음 내려받는 동안은 기다리지 않고 다음 공급자로 넘긴다.
 * - azure: Microsoft Azure AI Translator(본인 무료 F0 키, 월 200만 자, CORS 지원). 키를 등록했을 때만 쓰고, 앱 내부 월 한도를
 *   넘기 전에 멈춘다(무료 등급은 한도에서 끊길 뿐 과금되지 않는다). 키는 요청 헤더에만 붙인다(SEC-001).
 * - mymemory: MyMemory 번역 API(https://mymemory.translated.net, CORS 지원, 키 불필요, 익명 하루 5,000자).
 *   요청당 500바이트 한도라 긴 문장은 절·구두점 경계로 나눠 보내고 이어 붙인다.
 *
 * 서비스 처리 로직:
 * 1. 텍스트마다 캐시(30일)를 먼저 본다. 모두 적중하면 외부 호출 0회.
 * 2. 캐시에 없는 텍스트를 등록 순서대로(브라우저 → Azure(키 있을 때) → MyMemory) 공급자에 보낸다. 공급자가 실패(지원 안 함·네트워크·한도)하면 다음 공급자로.
 *    외부 공급자(online)는 보내기 직전 allowOnline(외부 전송 동의, SRS-SEC-003)이 true일 때만 쓴다.
 * 3. 모든 공급자가 실패하면 null(호출한 쪽이 단어별 직역으로 대체하거나 안내). 한도 초과만 있었으면 error = 'quota'.
 */
import { fetchWithTimeout } from './provider.js';

/** 번역 결과 캐시 유효 기간(일). */
export const TRANSLATE_CACHE_DAYS = 30;
/** MyMemory 익명 하루 한도(글자)와 요청당 한도(UTF-8 바이트). */
export const MYMEMORY_DAILY_CHARS = 5000;
export const MYMEMORY_MAX_BYTES = 500;
/** 번역 요청 타임아웃(ms). 문장 번역은 사전보다 느릴 수 있어 8초. */
export const TRANSLATE_TIMEOUT_MS = 8000;
/** 한 번에 번역하는 최대 문장 수(뷰어 문장 번역). */
export const TRANSLATE_MAX_TEXTS = 20;

/** Azure Translator 무료 등급(F0) 월 한도(글자)와 요청당 한도(글자, 공식 50,000자보다 여유 있게). */
export const AZURE_TRANSLATOR_MONTHLY_CHARS = 2_000_000;
export const AZURE_TRANSLATOR_MAX_CHARS = 40_000;
/** Azure Translator 공급자 ID(사용량·로그·출처 표시). */
export const AZURE_TRANSLATOR_ID = 'azure';

/** 번역 실패. code: unsupported(지원 안 함)·quota(한도)·auth(키·지역 오류)·network·timeout·server. */
export class TranslateError extends Error {
  /** @param {'unsupported'|'quota'|'auth'|'network'|'timeout'|'server'} code */
  constructor(code, cause) { super(`translate ${code}`); this.code = code; this.cause = cause; }
}

const utf8Len = (s) => new TextEncoder().encode(s).length;

/**
 * 텍스트를 maxBytes 이하 조각으로 나눈다. 문장 끝 → 쉼표·세미콜론·콜론 → 공백 순으로 경계를 찾는다.
 * @param {string} text
 * @param {number} [maxBytes]
 * @returns {string[]}
 */
export function splitForLimit(text, maxBytes = MYMEMORY_MAX_BYTES) {
  const s = String(text).trim();
  if (utf8Len(s) <= maxBytes) return s ? [s] : [];
  const out = [];
  let rest = s;
  while (utf8Len(rest) > maxBytes) {
    // maxBytes 안에 들어가는 가장 긴 앞부분(글자 수 기준으로 줄여 가며)
    let cut = rest.length;
    while (cut > 1 && utf8Len(rest.slice(0, cut)) > maxBytes) cut = Math.floor(cut * 0.9);
    const head = rest.slice(0, cut);
    let at = -1;
    for (const re of [/[.!?]["')\]]?\s/g, /[,;:]\s/g, /\s/g]) {
      let m;
      re.lastIndex = 0;
      while ((m = re.exec(head))) if (m.index + m[0].length > head.length * 0.3) at = m.index + m[0].length;
      if (at > 0) break;
    }
    if (at <= 0) at = cut;
    out.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) out.push(rest);
  return out.filter(Boolean);
}

/** HTML 엔터티 몇 가지(MyMemory 응답에 섞여 온다)를 푼다. */
export function decodeEntities(s) {
  return String(s || '').replace(/&(#\d+|#x[0-9a-f]+|quot|amp|apos|lt|gt|nbsp);/gi, (all, e) => {
    const k = e.toLowerCase();
    if (k[0] === '#') { const n = k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10); return Number.isFinite(n) ? String.fromCodePoint(n) : all; }
    return { quot: '"', amp: '&', apos: "'", lt: '<', gt: '>', nbsp: ' ' }[k] ?? all;
  });
}

/**
 * MyMemory 응답 → 번역문. 원문 전체와 일치하는 번역 메모리(match ≥ 0.95)는 그대로, 아니면 기계 번역(created-by "MT!") 후보를 쓴다
 * (부분 일치 번역 메모리는 엉뚱한 문장일 수 있어서). 한도 초과는 TranslateError('quota').
 * @param {any} json
 * @returns {string}
 */
export function parseMyMemory(json) {
  const status = Number(json?.responseStatus);
  const main = String(json?.responseData?.translatedText || '');
  if (json?.quotaFinished || status === 429 || /MYMEMORY WARNING/i.test(main)) throw new TranslateError('quota', status || 429);
  if (status && status !== 200) throw new TranslateError('server', status);
  const exact = Number(json?.responseData?.match) >= 0.95;
  const mt = (json?.matches || []).find((m) => m?.['created-by'] === 'MT!' && m.translation);
  const text = exact || !mt ? main : String(mt.translation);
  return decodeEntities(text).trim();
}

/** 기기 시간대 기준 날짜 문자열(하루 한도용). */
const today = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/**
 * MyMemory 하루 사용량(기기별, localStorage `recitation.translate.daily`). 저장소가 막히면 메모리만 쓴다.
 */
export function createDailyMeter(storage = globalThis.localStorage, key = 'recitation.translate.daily') {
  let mem = { d: '', chars: 0, blocked: false };
  const read = () => {
    try { mem = JSON.parse(storage?.getItem(key) || 'null') || mem; } catch { /* 저장소 차단 */ }
    if (mem.d !== today()) mem = { d: today(), chars: 0, blocked: false };
    return mem;
  };
  const write = () => { try { storage?.setItem(key, JSON.stringify(mem)); } catch { /* 저장소 차단 */ } };
  return {
    /** 남은 글자 수(한도 초과 응답을 받았으면 0). */
    remaining: (limit = MYMEMORY_DAILY_CHARS) => { const m = read(); return m.blocked ? 0 : Math.max(0, limit - m.chars); },
    add: (n) => { read(); mem.chars += n; write(); },
    block: () => { read(); mem.blocked = true; write(); },
  };
}

/**
 * MyMemory 번역 어댑터.
 * @param {{ fetchImpl?: typeof fetch, enabled?: () => boolean, meter?: ReturnType<typeof createDailyMeter>,
 *   onCall?: (call: { provider: string, ms: number, status: number|string, chars: number }) => void, now?: () => number }} [opt]
 * @returns {import('./provider.js').TranslationProvider}
 */
export function createMyMemoryTranslator(opt = {}) {
  const meter = opt.meter || createDailyMeter();
  const now = opt.now || Date.now;
  return {
    id: 'mymemory',
    labelKey: 'translate.provider.mymemory',
    online: true,
    isAvailable: () => (opt.enabled?.() ?? true) && globalThis.navigator?.onLine !== false,
    async translate(texts, { from = 'en', to = 'ko', signal } = {}) {
      const chars = texts.reduce((n, s) => n + s.length, 0);
      if (chars > meter.remaining()) throw new TranslateError('quota');
      const out = [];
      for (const text of texts) {
        const parts = [];
        for (const piece of splitForLimit(text)) {
          const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(piece)}&langpair=${from}|${to}&mt=1`;
          const t0 = now();
          let status = 'error';
          try {
            const res = await fetchWithTimeout(url, { signal, fetchImpl: opt.fetchImpl, timeoutMs: TRANSLATE_TIMEOUT_MS });
            status = res.status;
            if (res.status === 404) throw new TranslateError('server', 404);
            const json = await res.json().catch(() => { throw new TranslateError('server', 'json'); });
            meter.add(piece.length);
            parts.push(parseMyMemory(json));
          } catch (err) {
            if (err?.code === 'quota') { meter.block(); status = 429; }
            else if (!(err instanceof TranslateError) && err?.code) { status = err.code === 'server' ? err.cause : err.code; err = new TranslateError(err.code, err.cause); }
            throw err;
          } finally {
            opt.onCall?.({ provider: 'mymemory', ms: now() - t0, status, chars: piece.length });
          }
        }
        out.push(parts.join(' '));
      }
      return out;
    },
  };
}

/**
 * Azure Translator 응답 → 번역문 배열. 형식: [{ translations: [{ text, to }] }, ...].
 * @param {any} json
 * @param {number} n 보낸 텍스트 수
 * @returns {string[]}
 */
export function parseAzureTranslation(json, n) {
  if (!Array.isArray(json) || json.length !== n) throw new TranslateError('server', 'shape');
  return json.map((r) => String(r?.translations?.[0]?.text || '').trim());
}

/**
 * Azure Translator HTTP 상태 → 오류 코드. 401 = 키 오류, 403 = 무료 한도 소진(403001 등)·권한, 429 = 요청 과다·한도.
 * @param {number} status
 */
export const azureTranslatorError = (status) => (status === 401 ? 'auth' : status === 403 || status === 429 ? 'quota' : 'server');

/**
 * Azure AI Translator 어댑터(본인 키). 처리 로직:
 * 1. prepare()로 키 등록 여부·지역을 읽는다(키 평문은 읽지 않음). 키가 없으면 isAvailable() = false → 다음 공급자.
 * 2. 이번 달 사용량 + 보낼 글자 수가 앱 내부 월 한도를 넘으면 보내지 않는다(quota).
 * 3. 요청 직전에만 키를 복호화해 api.cognitive.microsofttranslator.com에 한 번에 보낸다(지역이 global이 아니면 지역 헤더).
 * 4. 200이면 글자 수를 월 사용량에 더한다. 401이면 키 오류 상태를 기억해 설정 화면이 안내한다.
 * @param {{ fetchImpl?: typeof fetch, enabled?: () => boolean,
 *   info: () => Promise<{ region?: string, last4?: string } | null>, readKey: () => Promise<string | null>,
 *   usage: { get: () => Promise<number>, add: (chars: number) => Promise<any> }, limit?: () => number,
 *   onCall?: (call: { provider: string, ms: number, status: number|string, chars: number }) => void, now?: () => number }} opt
 */
export function createAzureTranslator(opt) {
  const now = opt.now || Date.now;
  const limit = opt.limit || (() => AZURE_TRANSLATOR_MONTHLY_CHARS);
  const state = { configured: false, region: '', last4: '', authError: false, loaded: false };
  return {
    id: AZURE_TRANSLATOR_ID,
    labelKey: 'translate.provider.azure',
    online: true,
    state,
    /**
     * 키 등록 정보를 읽는다(처음 한 번, force면 다시). 키를 바꿨으면 resetError로 키 오류 표시를 지운다.
     * @param {{ force?: boolean, resetError?: boolean }} [o]
     */
    async prepare(o = {}) {
      if (state.loaded && !o.force) return state;
      const i = await opt.info().catch(() => null);
      Object.assign(state, { configured: !!i, region: i?.region || '', last4: i?.last4 || '', loaded: true });
      if (o.resetError) state.authError = false;
      return state;
    },
    isAvailable: () => state.configured && (opt.enabled?.() ?? true) && globalThis.navigator?.onLine !== false,
    async translate(texts, { from = 'en', to = 'ko', signal } = {}) {
      const chars = texts.reduce((n, s) => n + s.length, 0);
      if (chars > AZURE_TRANSLATOR_MAX_CHARS) throw new TranslateError('unsupported', 'tooLong');
      const used = await opt.usage.get().catch(() => 0);
      if (used + chars > limit()) throw new TranslateError('quota');
      const key = await opt.readKey();
      if (!key) { state.configured = false; throw new TranslateError('auth'); }
      const headers = { 'Ocp-Apim-Subscription-Key': key, 'Content-Type': 'application/json; charset=UTF-8' };
      if (state.region && state.region !== 'global') headers['Ocp-Apim-Subscription-Region'] = state.region;
      const url = `https://api.cognitive.microsofttranslator.com/translate?api-version=3.0&from=${from}&to=${to}`;
      const t0 = now();
      let status = 'error';
      try {
        const res = await fetchWithTimeout(url, {
          signal, fetchImpl: opt.fetchImpl, timeoutMs: TRANSLATE_TIMEOUT_MS,
          init: { method: 'POST', headers, body: JSON.stringify(texts.map((Text) => ({ Text }))) },
        });
        status = res.status;
        if (!res.ok) throw new TranslateError(/** @type {any} */ (azureTranslatorError(res.status)), res.status);
        const json = await res.json().catch(() => { throw new TranslateError('server', 'json'); });
        const out = parseAzureTranslation(json, texts.length);
        state.authError = false;
        await opt.usage.add(chars).catch(() => {});
        return out;
      } catch (err) {
        // fetchWithTimeout는 404 외 오류 상태를 DictError('server', 상태)로 던진다 → 상태별 코드로 바꾼다.
        if (!(err instanceof TranslateError) && err?.code) {
          status = err.code === 'server' ? err.cause : err.code;
          err = new TranslateError(/** @type {any} */ (typeof status === 'number' ? azureTranslatorError(status) : err.code), err.cause);
        }
        if (err?.code === 'auth') state.authError = true;
        throw err;
      } finally {
        opt.onCall?.({ provider: AZURE_TRANSLATOR_ID, ms: now() - t0, status, chars });
      }
    },
  };
}

/**
 * 브라우저 내장 번역기 어댑터(Chrome Translator API: `Translator.availability/create`, 기기 안 번역).
 * @param {{ api?: any, waitMs?: number }} [opt] api: 시험용 Translator 대역
 * @returns {import('./provider.js').TranslationProvider}
 */
export function createBrowserTranslator(opt = {}) {
  const api = () => opt.api ?? globalThis.Translator;
  /** @type {Map<string, Promise<any>>} */
  const instances = new Map();
  let unsupported = false;
  /** 언어 쌍 번역기(한 번 만들어 재사용). 모델을 내려받는 중이면 waitMs만 기다리고 실패로 넘긴다(받기는 계속된다). */
  async function instance(from, to) {
    const key = `${from}>${to}`;
    let p = instances.get(key);
    if (!p) {
      p = (async () => {
        const T = api();
        const langs = { sourceLanguage: from, targetLanguage: to };
        const a = await T.availability(langs);
        if (a === 'unavailable' || a === 'no') { unsupported = true; throw new TranslateError('unsupported'); }
        return T.create(langs);
      })();
      instances.set(key, p);
      p.catch(() => instances.delete(key));
    }
    let timer;
    const wait = new Promise((_, rej) => { timer = setTimeout(() => rej(new TranslateError('timeout')), opt.waitMs ?? 4000); });
    try { return await Promise.race([p, wait]); } finally { clearTimeout(timer); }
  }
  return {
    id: 'browser',
    labelKey: 'translate.provider.browser',
    online: false,
    isAvailable: () => !unsupported && typeof api()?.availability === 'function',
    async translate(texts, { from = 'en', to = 'ko', signal } = {}) {
      const tr = await instance(from, to);
      try {
        return await Promise.all(texts.map((s) => tr.translate(s, { signal })));
      } catch (err) {
        if (signal?.aborted) throw err;
        throw new TranslateError('unsupported', err);
      }
    },
  };
}

/**
 * 번역 서비스(공급자 연쇄 + 캐시). TranslationProvider처럼 translate(texts)도 제공한다.
 * @param {{ providers: () => import('./provider.js').TranslationProvider[],
 *   cache?: { get: (key: string) => Promise<{ result: any, at: number } | undefined>, put: (key: string, v: { result: any, at: number }) => Promise<void> } | null,
 *   allowOnline?: (p: import('./provider.js').TranslationProvider) => Promise<boolean>,
 *   now?: () => number }} deps allowOnline: 외부 공급자에 보내기 전 동의 확인(없으면 허용)
 */
export function createTranslationService(deps) {
  const now = deps.now || Date.now;
  const ttl = TRANSLATE_CACHE_DAYS * 86400e3;
  /** @type {Map<string, { result: any, at: number }>} */
  const memory = new Map();
  const keyOf = (from, to, text) => `tr:${from}>${to}:${text}`;

  /**
   * @param {string[]} texts
   * @param {{ from?: string, to?: string, signal?: AbortSignal }} [opt]
   * @returns {Promise<{ texts: string[], provider: string } | { texts: null, error: string }>}
   *   provider: 캐시 적중만이면 처음 번역한 공급자. 실패 시 error = quota(한도만 걸림) | unavailable.
   */
  async function translateDetailed(texts, opt = {}) {
    const from = opt.from || 'en', to = opt.to || 'ko';
    const out = new Array(texts.length).fill(null);
    let provider = '';
    const missing = [];
    for (let i = 0; i < texts.length; i++) {
      const k = keyOf(from, to, texts[i]);
      let hit = memory.get(k) || await deps.cache?.get(k).catch(() => undefined);
      if (hit && now() - hit.at < ttl && hit.result?.text) { memory.set(k, hit); out[i] = hit.result.text; provider ||= hit.result.provider; } else missing.push(i);
    }
    if (!missing.length) return { texts: out, provider };
    let quota = false;
    for (const p of deps.providers()) {
      await p.prepare?.().catch(() => {});
      if (!p.isAvailable()) continue;
      if (p.online && deps.allowOnline && !(await deps.allowOnline(p))) continue;
      try {
        const got = await p.translate(missing.map((i) => texts[i]), { from, to, signal: opt.signal });
        if (got.length !== missing.length || got.some((x) => !x)) throw new TranslateError('server', 'empty');
        missing.forEach((i, j) => {
          out[i] = got[j];
          const hit = { result: { text: got[j], provider: p.id }, at: now() };
          memory.set(keyOf(from, to, texts[i]), hit);
          deps.cache?.put(keyOf(from, to, texts[i]), hit).catch(() => {});
        });
        return { texts: out, provider: p.id };
      } catch (err) {
        if (opt.signal?.aborted) throw err;
        if (err?.code === 'quota') quota = true;
      }
    }
    return { texts: null, error: quota ? 'quota' : 'unavailable' };
  }

  return {
    id: 'chain',
    labelKey: 'translate.provider.chain',
    isAvailable: () => deps.providers().some((p) => p.isAvailable()),
    translateDetailed,
    /** TranslationProvider 호환: 실패하면 TranslateError를 던진다. */
    async translate(texts, opt = {}) {
      const r = await translateDetailed(texts, opt);
      if (!r.texts) throw new TranslateError(/** @type {any} */ (r.error === 'quota' ? 'quota' : 'unsupported'));
      return r.texts;
    },
    clearMemory: () => memory.clear(),
  };
}
