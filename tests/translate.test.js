import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createTranslationService, createBrowserTranslator, createMyMemoryTranslator, createDailyMeter, parseMyMemory, splitForLimit,
  decodeEntities, TranslateError, MYMEMORY_DAILY_CHARS, createAzureTranslator, parseAzureTranslation, azureTranslatorError,
  AZURE_TRANSLATOR_MONTHLY_CHARS,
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

/** Azure 어댑터 시험 대역: 요청 기록·사용량·키 정보. */
function azureRig(respond, { info = { region: 'koreacentral', last4: 'abcd' }, used = 0 } = {}) {
  const reqs = [], calls = [];
  const usage = { n: used, get: async () => usage.n, add: async (c) => { usage.n += c; } };
  const p = createAzureTranslator({
    fetchImpl: async (url, init) => { reqs.push({ url, init }); return respond(url, init); },
    info: async () => info, readKey: async () => 'SECRETKEY1234567890ABCD', usage, onCall: (c) => calls.push(c),
  });
  return { p, reqs, calls, usage };
}

test('Azure 번역 응답 변환·오류 코드', () => {
  assert.deepEqual(parseAzureTranslation([{ translations: [{ text: ' 안녕 ', to: 'ko' }] }, { translations: [{ text: '세계' }] }], 2), ['안녕', '세계']);
  assert.throws(() => parseAzureTranslation([{ translations: [] }], 2), (e) => e.code === 'server');
  assert.equal(azureTranslatorError(401), 'auth');
  assert.equal(azureTranslatorError(403), 'quota');
  assert.equal(azureTranslatorError(429), 'quota');
  assert.equal(azureTranslatorError(500), 'server');
});

test('Azure 번역 어댑터: 키 없으면 쓰지 않음, 요청 형식(키·지역 헤더·본문), 사용량, 월 한도, 키 오류', async () => {
  // 키 없음 → prepare 후에도 사용 불가
  const none = azureRig(() => json([]), { info: null });
  await none.p.prepare();
  assert.equal(none.p.isAvailable(), false);

  const ok = azureRig((url, init) => json(JSON.parse(init.body).map((x) => ({ translations: [{ text: `번역:${x.Text}` }] }))));
  assert.equal(ok.p.isAvailable(), false); // 읽기 전
  await ok.p.prepare();
  assert.equal(ok.p.isAvailable(), true);
  assert.deepEqual(await ok.p.translate(['Hello', 'World']), ['번역:Hello', '번역:World']);
  const r = ok.reqs[0];
  assert.equal(r.url, 'https://api.cognitive.microsofttranslator.com/translate?api-version=3.0&from=en&to=ko');
  assert.equal(r.init.method, 'POST');
  assert.equal(r.init.headers['Ocp-Apim-Subscription-Key'], 'SECRETKEY1234567890ABCD');
  assert.equal(r.init.headers['Ocp-Apim-Subscription-Region'], 'koreacentral');
  assert.deepEqual(JSON.parse(r.init.body), [{ Text: 'Hello' }, { Text: 'World' }]);
  assert.equal(ok.usage.n, 10);
  assert.deepEqual(ok.calls.map((c) => [c.provider, c.status, c.chars]), [['azure', 200, 10]]);
  assert.ok(!JSON.stringify(ok.calls).includes('SECRETKEY')); // 호출 기록에 키 없음

  // global 리소스는 지역 헤더를 보내지 않는다
  const glob = azureRig((url, init) => json([{ translations: [{ text: 'x' }] }]), { info: { region: 'global', last4: 'abcd' } });
  await glob.p.prepare();
  await glob.p.translate(['a']);
  assert.equal('Ocp-Apim-Subscription-Region' in glob.reqs[0].init.headers, false);

  // 월 한도: 보내기 전에 막는다(요청 0건)
  const full = azureRig(() => json([]), { used: AZURE_TRANSLATOR_MONTHLY_CHARS - 3 });
  await full.p.prepare();
  await assert.rejects(full.p.translate(['Hello']), (e) => e.code === 'quota');
  assert.equal(full.reqs.length, 0);

  // 401 → auth, 상태 기억(설정 안내), 키를 바꾸면 지운다. 403 → quota
  const bad = azureRig(() => json({ error: { code: 401000 } }, 401));
  await bad.p.prepare();
  await assert.rejects(bad.p.translate(['Hi']), (e) => e.code === 'auth');
  assert.equal(bad.p.state.authError, true);
  assert.equal(bad.usage.n, 0);
  await bad.p.prepare({ force: true });
  assert.equal(bad.p.state.authError, true);
  await bad.p.prepare({ force: true, resetError: true });
  assert.equal(bad.p.state.authError, false);
  const q = azureRig(() => json({ error: { code: 403001 } }, 403));
  await q.p.prepare();
  await assert.rejects(q.p.translate(['Hi']), (e) => e.code === 'quota');
});

test('번역 서비스: 브라우저 → Azure(키 있을 때) → MyMemory 순, Azure 실패 시 MyMemory로', async () => {
  const browser = { id: 'browser', isAvailable: () => false, translate: async () => { throw new Error('no'); } };
  const mm = { id: 'mymemory', online: true, isAvailable: () => true, translate: async (xs) => xs.map((x) => `MM:${x}`) };
  const az = azureRig((url, init) => json(JSON.parse(init.body).map((x) => ({ translations: [{ text: `AZ:${x.Text}` }] }))));
  // prepare는 서비스가 부른다(처음 번역 직전)
  const svc = createTranslationService({ providers: () => [browser, az.p, mm], allowOnline: async () => true });
  assert.deepEqual(await svc.translateDetailed(['one']), { texts: ['AZ:one'], provider: 'azure' });
  const bad = azureRig(() => json({}, 401));
  const svc2 = createTranslationService({ providers: () => [browser, bad.p, mm], allowOnline: async () => true });
  assert.deepEqual(await svc2.translateDetailed(['two']), { texts: ['MM:two'], provider: 'mymemory' });
  const noKey = azureRig(() => json([]), { info: null });
  const svc3 = createTranslationService({ providers: () => [browser, noKey.p, mm], allowOnline: async () => true });
  assert.deepEqual(await svc3.translateDetailed(['three']), { texts: ['MM:three'], provider: 'mymemory' });
  assert.equal(noKey.reqs.length, 0);
});
