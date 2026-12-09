import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  DictData, createBundledDictionary, createDictionaryService, createFreeDictionary, parseFreeDictionary, lemmaCandidates,
  phraseCandidates, wordTokens, normalizeWord, editDistance, firstMeaning, DictError, normalizePos, SUGGEST_MAX,
} from '../src/words/index.js';

const fsLoader = async (path) => JSON.parse(await readFile(new URL(`../vendor/dict/${path}`, import.meta.url), 'utf8'));
const data = new DictData(fsLoader);
const bundled = createBundledDictionary(data);
const svc = (deps = {}) => createDictionaryService({ bundled, online: null, wordKeys: () => data.wordKeys(), rank: () => data.rank(), ...deps });

test('토큰·정규화: 하이픈·아포스트로피 단어, 소유격·문장부호 제거', () => {
  assert.deepEqual(wordTokens('A battle-field, isn’t it?').map((x) => x.text), ['A', 'battle-field', 'isn’t', 'it']);
  assert.deepEqual(wordTokens('Hi, you.')[1], { text: 'you', start: 4, end: 7 });
  assert.equal(normalizeWord('“Nation’s,'), 'nation');
  assert.equal(normalizeWord('Liberty.'), 'liberty');
});

test('DIC-002 ①: 원형 복원 시험 데이터 50건 정확도 ≥ 95%', async () => {
  await bundled.ready();
  const dict = bundled.lemmaDict();
  const cases = {
    running: 'run', studies: 'study', went: 'go', children: 'child', brought: 'bring', conceived: 'conceive', dedicated: 'dedicate',
    men: 'man', gave: 'give', lives: 'life', mice: 'mouse', was: 'be', is: 'be', are: 'be', been: 'be', had: 'have', has: 'have',
    did: 'do', does: 'do', said: 'say', made: 'make', took: 'take', came: 'come', saw: 'see', knew: 'know', thought: 'think',
    found: 'find', told: 'tell', felt: 'feel', became: 'become', left: 'leave', kept: 'keep', began: 'begin', written: 'write',
    spoke: 'speak', stood: 'stand', heard: 'hear', fathers: 'father', nations: 'nation', battles: 'battle', created: 'create',
    testing: 'test', engaged: 'engage', larger: 'large', happiest: 'happy', stopped: 'stop', carried: 'carry', begat: 'beget',
    feet: 'foot', women: 'woman',
  };
  assert.equal(Object.keys(cases).length, 50);
  const wrong = Object.entries(cases).filter(([w, l]) => lemmaCandidates(w, dict)[0] !== l);
  assert.ok(wrong.length <= 2, `원형 복원 오답 ${wrong.length}건: ${JSON.stringify(wrong.map(([w]) => [w, lemmaCandidates(w, dict)]))}`);
  // 원래 형태도 표제어면 후보로 남긴다(running "달리기").
  assert.deepEqual(lemmaCandidates('running', dict), ['run', 'running']);
  assert.deepEqual(lemmaCandidates('battle-field', dict), ['battlefield']);
  // 사전에 없는 단어는 정규화 형태
  assert.deepEqual(lemmaCandidates('Zzyzxq,', dict), ['zzyzxq']);
});

test('DIC-003 ①: 빈도 상위 1,000단어 중 한국어 뜻 표시율 ≥ 95%', async () => {
  const freq = (await fsLoader('en/freq.json')).slice(0, 1000);
  const s = svc();
  let shown = 0;
  const miss = [];
  for (const w of freq) {
    const r = await s.lookupWord(w);
    if (r.entry?.senses.some((x) => x.ko)) shown++; else miss.push(w);
  }
  assert.ok(shown / 1000 >= 0.95, `표시율 ${shown / 10}% 미표시: ${miss.join(', ')}`);
});

test('DIC-004·DIC-007: 품사 키 정규화, 의미 목록', async () => {
  assert.equal(normalizePos('proper noun'), 'proper');
  assert.equal(normalizePos('prepositional phrase'), 'phrase');
  assert.equal(normalizePos('unknown'), 'other');
  const r = await svc().lookupWord('Running');
  assert.equal(r.status, 'ok');
  assert.equal(r.lemma, 'run');
  assert.ok(r.entry.senses.length >= 3);
  assert.ok(r.entry.senses.every((x) => x.pos && x.ko));
  assert.equal(r.phonetic, '/ɹʌn/');
  // 고유명사(대문자 조각)
  const il = await svc().lookupWord('Israel');
  assert.equal(il.status, 'ok');
  assert.equal(il.entry.term, 'Israel');
});

test('DIC-008: 활용형 숙어 원형 대조(brought forth → bring forth), 숙어 표본 30건 표시율 ≥ 90%', async () => {
  const s = svc();
  const bf = await s.lookupPhrase(['brought', 'forth']);
  assert.equal(bf.idiom?.term, 'bring forth');
  assert.ok(bf.idiom.senses[0].ko);
  const samples = [
    'give up', 'gave up', 'look forward to', 'took care of', 'in spite of', 'by the way', 'pressed on', 'ran out of', 'make up',
    'turned out', 'carry on', 'put off', 'looked after', 'set up', 'broke down', 'get rid of', 'came across', 'figure out', 'at least',
    'as well as', 'in front of', 'on the other hand', 'kept up with', 'find out', 'went on', 'brought up', 'once upon a time', 'all of a sudden',
    'made up his mind', 'at the same time',
  ];
  assert.equal(samples.length, 30);
  const miss = [];
  for (const p of samples) {
    const r = await s.lookupPhrase(p.split(' '));
    if (!r.idiom?.senses.some((x) => x.ko)) miss.push(p);
  }
  assert.ok(miss.length <= 3, `숙어 미표시 ${miss.length}건: ${miss.join(', ')}`);
});

test('DIC-008 ③④: 비숙어 구는 가장 긴 숙어 + 단어별 뜻 이어 붙인 직역(번역 어댑터 없음)', async () => {
  const r = await svc().lookupPhrase(['we', 'gave', 'up', 'the', 'fight']);
  assert.equal(r.idiom, null);
  assert.equal(r.inner?.entry.term, 'give up');
  assert.deepEqual([r.inner.start, r.inner.end], [1, 3]);
  assert.equal(r.wordList.length, 5);
  assert.equal(r.wordList[1].lemma, 'give');
  assert.equal(r.literal.machine, false);
  assert.equal(r.literal.text, r.wordList.map((x) => x.meaning || x.surface).join(' '));
  // 번역 어댑터가 있으면 직역 = 번역 결과(기계 번역 표시)
  const tr = { id: 'fake', labelKey: '', isAvailable: () => true, translate: async (xs) => xs.map(() => '우리는 싸움을 포기했다') };
  const r2 = await svc({ getTranslator: () => tr }).lookupPhrase(['we', 'gave', 'up', 'the', 'fight']);
  assert.deepEqual(r2.literal, { text: '우리는 싸움을 포기했다', machine: true });
});

test('구 후보: 소유격 대명사 → one\'s, 재귀대명사 → oneself', async () => {
  const c = phraseCandidates(['made', 'up', 'his', 'mind'], bundled.lemmaDict());
  assert.ok(c.includes("make up one's mind"));
  assert.ok(phraseCandidates(['enjoyed', 'himself'], bundled.lemmaDict()).includes('enjoy oneself'));
});

test('ITF-014 ②: 결과 없음 → 편집 거리 2 이하 유사 단어 최대 5개', async () => {
  assert.equal(editDistance('nation', 'natoin'), 2);
  assert.equal(editDistance('kitten', 'sitting', 2), 3);
  const r = await svc().lookupWord('libarty');
  assert.equal(r.status, 'notFound');
  assert.ok(r.suggestions.length > 0 && r.suggestions.length <= SUGGEST_MAX);
  assert.ok(r.suggestions.includes('liberty'), r.suggestions.join(','));
  for (const w of r.suggestions) assert.ok(editDistance('libarty', w) <= 2);
});

const freeJson = [{ word: 'endure', phonetic: '/ɪnˈdjʊə/', meanings: [
  { partOfSpeech: 'verb', definitions: [{ definition: 'To continue in existence.', example: 'The nation can long endure.' }, { definition: 'To tolerate.' }] },
] }];
const fakeFetch = (handler) => { const calls = []; const f = async (url, init) => { calls.push(url); return handler(url, init); }; f.calls = calls; return f; };
const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });

test('ITF-013: 온라인 응답 → 표준 스키마', () => {
  const e = parseFreeDictionary(freeJson);
  assert.equal(e.term, 'endure');
  assert.equal(e.phonetic, '/ɪnˈdjʊə/');
  assert.deepEqual(e.senses[0], { pos: 'verb', ko: '', en: 'To continue in existence.', examples: ['The nation can long endure.'] });
  assert.equal(parseFreeDictionary({ title: 'No Definitions Found' }), null);
});

test('PRF-005 ①: 온라인 결과 30일 캐시 → 같은 요청 재호출 0회, 기간이 지나면 다시 호출', async () => {
  const f = fakeFetch(() => json(freeJson));
  const store = new Map();
  const cache = { get: async (k) => store.get(k), put: async (k, v) => { store.set(k, v); } };
  let t = 0;
  const deps = { online: createFreeDictionary({ fetchImpl: f }), cache, now: () => t };
  const s = svc(deps);
  const r = await s.lookupWord('endured');
  assert.equal(r.online.senses[0].examples[0], 'The nation can long endure.');
  await s.lookupWord('endure');
  assert.equal(f.calls.length, 1);
  // 새 서비스(앱 재시작)도 IndexedDB 캐시를 쓴다
  await svc(deps).lookupWord('endure');
  assert.equal(f.calls.length, 1);
  t = 31 * 86400e3;
  await svc(deps).lookupWord('endure');
  assert.equal(f.calls.length, 2);
});

test('ITF-014 ①·ITF-012 ②: 결과 없음(404)과 검색 실패(네트워크·타임아웃·서버) 구분', async () => {
  const unknown = 'qwxzv';
  const nf = await svc({ online: createFreeDictionary({ fetchImpl: fakeFetch(() => json({ title: 'No Definitions Found' }, 404)) }) }).lookupWord(unknown);
  assert.equal(nf.status, 'notFound');
  const net = await svc({ online: createFreeDictionary({ fetchImpl: async () => { throw new TypeError('Failed to fetch'); } }) }).lookupWord(unknown);
  assert.deepEqual([net.status, net.error], ['failed', 'network']);
  const srv = await svc({ online: createFreeDictionary({ fetchImpl: fakeFetch(() => json({}, 503)) }) }).lookupWord(unknown);
  assert.deepEqual([srv.status, srv.error], ['failed', 'server']);
  // 타임아웃: 응답하지 않는 fetch → DictError('timeout')
  const { fetchWithTimeout } = await import('../src/words/provider.js');
  const hang = (url, { signal }) => new Promise((_, rej) => signal.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError'))));
  await assert.rejects(fetchWithTimeout('x', { fetchImpl: hang, timeoutMs: 20 }), (e) => e instanceof DictError && e.code === 'timeout');
  // 내장 사전에 있으면 온라인 실패는 무시
  const ok = await svc({ online: createFreeDictionary({ fetchImpl: async () => { throw new TypeError('x'); } }) }).lookupWord('nation');
  assert.equal(ok.status, 'ok');
  // 온라인 보강을 끄면 호출하지 않는다
  const f = fakeFetch(() => json(freeJson));
  await svc({ online: createFreeDictionary({ fetchImpl: f }), onlineEnabled: () => false }).lookupWord('nation');
  assert.equal(f.calls.length, 0);
});

test('DIC-003 ②: 내장 사전에 없고 영어 풀이만 있으면 번역 어댑터로 기계 번역 표시', async () => {
  const online = createFreeDictionary({ fetchImpl: fakeFetch(() => json([{ word: 'qwxzv', meanings: [{ partOfSpeech: 'noun', definitions: [{ definition: 'A test.' }] }] }])) });
  const tr = { id: 'fake', labelKey: '', isAvailable: () => true, translate: async (xs) => xs.map(() => '시험') };
  const r = await svc({ online, getTranslator: () => tr }).lookupWord('qwxzv');
  assert.equal(r.status, 'ok');
  assert.deepEqual([r.online.senses[0].ko, r.online.senses[0].machine], ['시험', true]);
  assert.equal(firstMeaning('달리다, 뛰다'), '달리다');
});

import { filterSortVocab, statsByWord, lemmaKey, LABEL_COLORS, VOCAB_LIMITS } from '../src/words/index.js';

const item = (lemma, created, labelIds = [], stats = { total: 0, correct: 0, rate: null }) => ({
  vocab: { id: lemma, lemma, display: lemma, created_at: created, senses: [{ pos: 'noun', ko: `${lemma}-뜻`, en: '', examples: [] }] }, labelIds, stats });

test('WBK-009 ①: 레이블 필터(하나라도/모두)·정렬(알파벳·등록일·오답률)', () => {
  const items = [
    item('nation', '2026-12-01', ['a', 'b'], { total: 4, correct: 1, rate: 25 }),
    item('liberty', '2026-12-03', ['a'], { total: 2, correct: 2, rate: 100 }),
    item('endure', '2026-12-02', ['b']),
    item('field', '2026-12-04', []),
  ];
  const ids = (xs) => xs.map((x) => x.vocab.lemma);
  assert.deepEqual(ids(filterSortVocab(items, { sort: 'alpha' })), ['endure', 'field', 'liberty', 'nation']);
  assert.deepEqual(ids(filterSortVocab(items, { sort: 'date' })), ['field', 'liberty', 'endure', 'nation']);
  assert.deepEqual(ids(filterSortVocab(items, { sort: 'wrong' })), ['nation', 'liberty', 'endure', 'field'], '기록 없는 단어는 뒤');
  assert.deepEqual(ids(filterSortVocab(items, { labels: ['a', 'b'], mode: 'or', sort: 'alpha' })), ['endure', 'liberty', 'nation']);
  assert.deepEqual(ids(filterSortVocab(items, { labels: ['a', 'b'], mode: 'and', sort: 'alpha' })), ['nation']);
  assert.deepEqual(ids(filterSortVocab(items, { labels: ['b'], sort: 'alpha' })), ['endure', 'nation']);
  assert.deepEqual(ids(filterSortVocab(items, { query: 'LIB' })), ['liberty']);
  assert.deepEqual(ids(filterSortVocab(items, { query: 'endure-뜻' })), ['endure'], '뜻으로도 찾는다');
});

test('WBK-009 ②: 5,000단어 필터·정렬 ≤ 0.5초', () => {
  const items = Array.from({ length: 5000 }, (_, i) => item(`w${(i * 7919) % 5000}`, new Date(2026, 0, 1 + (i % 300)).toISOString(),
    Array.from({ length: i % 5 }, (_, k) => `l${(i + k) % 20}`), i % 3 ? { total: 10, correct: i % 10, rate: (i % 10) * 10 } : { total: 0, correct: 0, rate: null }));
  const t0 = performance.now();
  for (const sort of ['alpha', 'date', 'wrong']) {
    filterSortVocab(items, { sort });
    filterSortVocab(items, { sort, labels: ['l1', 'l2', 'l3'], mode: 'or' });
    filterSortVocab(items, { sort, labels: ['l1', 'l2'], mode: 'and' });
  }
  const per = (performance.now() - t0) / 9;
  assert.ok(per <= 500, `조회 1회 ${per.toFixed(1)}ms`);
});

test('WQZ-011 ②: 단어별 누적 정답률', () => {
  const m = statsByWord([
    { vocabulary_id: 'a', is_correct: true, created_at: '1' }, { vocabulary_id: 'a', is_correct: false, created_at: '3' },
    { vocabulary_id: 'a', is_correct: true, created_at: '2' }, { vocabulary_id: 'b', is_correct: false, created_at: '1' },
  ]);
  assert.deepEqual(m.get('a'), { total: 3, correct: 2, rate: 67, last_at: '3' });
  assert.equal(m.get('b').rate, 0);
});

test('WBK-001·005: 표제어 키, 레이블 색 12종·한도', () => {
  assert.equal(lemmaKey('  Bring   Forth '), 'bring forth');
  assert.equal(LABEL_COLORS.length, 12);
  assert.equal(new Set(LABEL_COLORS).size, 12);
  assert.deepEqual([VOCAB_LIMITS.contexts, VOCAB_LIMITS.labels, VOCAB_LIMITS.labelsPerWord, VOCAB_LIMITS.memo], [20, 100, 20, 500]);
});
