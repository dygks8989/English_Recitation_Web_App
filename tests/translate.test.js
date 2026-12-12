import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createTranslationService, createBrowserTranslator, createMyMemoryTranslator, createDailyMeter, parseMyMemory, splitForLimit,
  decodeEntities, TranslateError, MYMEMORY_DAILY_CHARS,
} from '../src/words/translate.js';

const memStore = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) }; };
const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });

test('MyMemory 응답: 정확 일치 메모리 > 기계 번역 후보, 엔터티 풀기, 한도 초과', () => {
  const mt = { 'created-by': 'MT!', translation: '그러나 성령을 따라' };
  assert.equal(parseMyMemory({ responseStatus: 200, responseData: { translatedText: '엉뚱한 메모리', match: 0.7 }, matches: [{ translation: '엉뚱한 메모리' }, mt] }), '그러나 성령을 따라');
  assert.equal(parseMyMemory({ responseStatus: 200, responseData: { translatedText: '사람&#39;s 말 &amp; 글', match: 1 }, matches: [mt] }), "사람's 말 & 글");
  assert.equal(parseMyMemory({ responseStatus: 200, responseData: { translatedText: '번역', match: 0.85 }, matches: [] }), '번역');
  assert.throws(() => parseMyMemory({ responseStatus: 429, responseData: { translatedText: 'MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY' } }), (e) => e.code === 'quota');
  assert.throws(() => parseMyMemory({ responseStatus: '403', responseData: { translatedText: 'INVALID LANGUAGE PAIR' } }), (e) => e.code === 'server');
  assert.equal(decodeEntities('&quot;a&quot; &#x41;'), '"a" A');
});

test('요청당 500바이트: 문장·절 경계로 나누고 원문을 잃지 않는다', () => {
  const s = Array.from({ length: 12 }, (_, i) => `This is clause number ${i} of a very long sentence, with some words`).join('; ') + '.';
  const parts = splitForLimit(s, 200);
  assert.ok(parts.length > 1);
  assert.ok(parts.every((p) => new TextEncoder().encode(p).length <= 200), parts.map((p) => p.length).join());
  assert.equal(parts.join(' ').replace(/\s+/g, ' '), s.replace(/\s+/g, ' '));
  assert.deepEqual(splitForLimit('Short.', 200), ['Short.']);
});

test('MyMemory 어댑터: 요청 URL, 하루 한도(초과 응답 후 차단), 호출 기록', async () => {
  const urls = [];
  const calls = [];
  const meter = createDailyMeter(memStore());
  let quota = false;
  const fetchImpl = async (url) => { urls.push(url); return json(quota ? { responseStatus: 429, quotaFinished: true, responseData: { translatedText: 'MYMEMORY WARNING' } }
    : { responseStatus: 200, responseData: { translatedText: '안녕', match: 1 }, matches: [] }); };
  const p = createMyMemoryTranslator({ fetchImpl, meter, onCall: (c) => calls.push(c) });
  assert.deepEqual(await p.translate(['Hello there'], { from: 'en', to: 'ko' }), ['안녕']);
  assert.match(urls[0], /^https:\/\/api\.mymemory\.translated\.net\/get\?q=Hello%20there&langpair=en\|ko&mt=1$/);
  assert.equal(calls[0].status, 200);
  assert.equal(meter.remaining(), MYMEMORY_DAILY_CHARS - 'Hello there'.length);
  quota = true;
  await assert.rejects(p.translate(['Again']), (e) => e instanceof TranslateError && e.code === 'quota');
  assert.equal(meter.remaining(), 0);
  const n = urls.length;
  await assert.rejects(p.translate(['More']), (e) => e.code === 'quota');
  assert.equal(urls.length, n, '한도 초과 뒤에는 요청하지 않는다');
  // 끄면 사용 불가
  assert.equal(createMyMemoryTranslator({ enabled: () => false }).isAvailable(), false);
});

test('브라우저 내장 번역기: 지원 안 하면 사용 불가, 있으면 기기 안 번역', async () => {
  assert.equal(createBrowserTranslator({ api: null }).isAvailable(), false);
  const none = createBrowserTranslator({ api: { availability: async () => 'unavailable' } });
  assert.equal(none.isAvailable(), true);
  await assert.rejects(none.translate(['x']), (e) => e.code === 'unsupported');
  assert.equal(none.isAvailable(), false);
  const api = { availability: async () => 'available', create: async () => ({ translate: async (s) => `[ko]${s}` }) };
  assert.deepEqual(await createBrowserTranslator({ api }).translate(['a', 'b']), ['[ko]a', '[ko]b']);
  // 모델 내려받기가 오래 걸리면 기다리지 않고 실패로 넘긴다
  const slow = createBrowserTranslator({ waitMs: 20, api: { availability: async () => 'downloadable', create: () => new Promise(() => {}) } });
  await assert.rejects(slow.translate(['x']), (e) => e.code === 'timeout');
});

test('번역 서비스: 공급자 순서·대체, 캐시 적중 시 호출 0회, 모두 실패 시 null', async () => {
  const store = new Map();
  const cache = { get: async (k) => store.get(k), put: async (k, v) => { store.set(k, v); } };
  let aCalls = 0, bCalls = 0;
  const a = { id: 'browser', isAvailable: () => true, translate: async () => { aCalls++; throw new TranslateError('unsupported'); } };
  const b = { id: 'mymemory', isAvailable: () => true, translate: async (xs) => { bCalls++; return xs.map((x) => `번역:${x}`); } };
  const svc = createTranslationService({ providers: () => [a, b], cache });
  assert.deepEqual(await svc.translateDetailed(['one', 'two']), { texts: ['번역:one', '번역:two'], provider: 'mymemory' });
  assert.equal(aCalls, 1);
  svc.clearMemory();
  // 캐시 적중: 공급자 호출 없음, 일부만 없으면 그것만 요청
  assert.deepEqual((await svc.translateDetailed(['one'])).texts, ['번역:one']);
  assert.equal(bCalls, 1);
  await svc.translateDetailed(['one', 'three']);
  assert.equal(bCalls, 2);
  // 모두 실패: 한도만 걸렸으면 quota
  const q = { id: 'mymemory', isAvailable: () => true, translate: async () => { throw new TranslateError('quota'); } };
  assert.deepEqual(await createTranslationService({ providers: () => [a, q] }).translateDetailed(['x']), { texts: null, error: 'quota' });
  assert.deepEqual(await createTranslationService({ providers: () => [] }).translateDetailed(['x']), { texts: null, error: 'unavailable' });
  await assert.rejects(createTranslationService({ providers: () => [a] }).translate(['x']), TranslateError);
  // SEC-003: 외부 공급자는 동의(allowOnline)가 있어야 호출
  let sent = 0;
  const online = { id: 'mymemory', online: true, isAvailable: () => true, translate: async (xs) => { sent++; return xs; } };
  assert.deepEqual(await createTranslationService({ providers: () => [online], allowOnline: async () => false }).translateDetailed(['x']), { texts: null, error: 'unavailable' });
  assert.equal(sent, 0);
  assert.deepEqual((await createTranslationService({ providers: () => [online], allowOnline: async () => true }).translateDetailed(['x'])).texts, ['x']);
});
