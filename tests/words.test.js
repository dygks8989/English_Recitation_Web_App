import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  DictData, createBundledDictionary, createDictionaryService, createFreeDictionary, parseFreeDictionary, lemmaCandidates,
  phraseCandidates, wordTokens, normalizeWord, editDistance, firstMeaning, glossPhrase, DictError, normalizePos, SUGGEST_MAX,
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

test('DIC-002: 대소문자 구분 — god ≠ God, polish ≠ Polish, 문장 첫 단어는 소문자 우선', async () => {
  const s = svc();
  const god = await s.lookupWord('god');
  assert.equal(god.entry.term, 'god');
  assert.deepEqual(god.candidates, ['god', 'God']); // 대문자 표제어는 후보로만
  const God = await s.lookupWord('God');
  assert.equal(God.entry.term, 'God');
  assert.match(God.entry.senses[0].ko, /하느님/);
  assert.ok(God.candidates.includes('god'));
  assert.equal((await s.lookupWord('Polish')).entry.term, 'Polish');
  assert.equal((await s.lookupWord('polish')).entry.term, 'polish');
  assert.equal((await s.lookupWord('Mark')).entry.term, 'Mark');
  // 문장 첫 단어: 대문자가 문법상일 수 있으므로 소문자 표제어 먼저, 대문자 표제어는 후보
  const first = await s.lookupWord('Mark', { initial: true });
  assert.equal(first.entry.term, 'mark');
  assert.ok(first.candidates.includes('Mark'));
  // 문장 첫 단어라도 소문자 표제어가 없으면 대문자 표제어
  assert.equal((await s.lookupWord('Israel', { initial: true })).entry.term, 'Israel');
  // 소문자로 쓴 china는 China(중국)로 바꿔 찾지 않는다(후보로만)
  const china = await s.lookupWord('china');
  assert.notEqual(china.entry?.term, 'China');
  assert.ok(china.candidates.includes('China'));
  // 사전에 없는 대문자 단어(고유명사)는 원문 형태 그대로 찾는다(cephas로 바꾸지 않음)
  for (const [w, o] of [['Cephas', {}], ['Cephas', { initial: true }], ['Cephas.', {}]]) {
    const r = await s.lookupWord(w, o);
    assert.equal(r.lemma, 'Cephas', `${w} ${JSON.stringify(o)}`);
    assert.equal(r.candidates[0], 'Cephas');
    assert.ok(!r.candidates.includes('cephas'));
  }
  // 후보 전환은 그 철자 그대로
  assert.equal((await s.lookupWord('God', { lemma: 'god' })).entry.term, 'god');
  assert.equal((await s.lookupWord('god', { lemma: 'God' })).entry.term, 'God');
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

test('DIC-008 ③④: 비숙어 구는 가장 긴 숙어 + 숙어를 반영한 직역(번역 어댑터 없음)', async () => {
  const r = await svc().lookupPhrase(['we', 'gave', 'up', 'the', 'fight']);
  assert.equal(r.idiom, null);
  assert.equal(r.inner?.entry.term, 'give up');
  assert.deepEqual([r.inner.start, r.inner.end], [1, 3]);
  assert.equal(r.wordList.length, 5);
  assert.equal(r.wordList[1].lemma, 'give');
  assert.equal(r.literal.machine, false);
  // 숙어 구간(gave up)은 숙어 뜻 하나로, 관사(the)는 뺀다.
  const giveUp = firstMeaning(r.inner.entry.senses.find((x) => x.ko).ko);
  assert.equal(r.literal.text, [r.wordList[0].meaning, giveUp, r.wordList[4].meaning].join(' '));
  // 목적어 자리 숙어(...에 따르면)는 뒤 단어를 앞에 넣는다(한국어 어순).
  const acc = await svc().lookupPhrase(['but', 'according', 'to', 'the', 'Spirit']);
  assert.equal(acc.inner?.entry.term, 'according to');
  assert.match(acc.literal.text, /^그러나 \S+에 따르면$/);
  // 번역 어댑터가 있으면 직역 대신 번역 결과(기계 번역 표시·공급자)
  const tr = { id: 'fake', labelKey: '', isAvailable: () => true, translate: async (xs) => xs.map(() => '우리는 싸움을 포기했다') };
  const r2 = await svc({ getTranslator: () => tr }).lookupPhrase(['we', 'gave', 'up', 'the', 'fight']);
  assert.deepEqual(r2.literal, { text: '우리는 싸움을 포기했다', machine: true, provider: 'fake' });
  // 내 사전(SRS-DIC-009): 번역기에는 용어를 내 뜻으로 바꾼 원문을 보낸다(끌어서 고른 구의 기계 번역)
  const sent = [];
  const echo = { ...tr, translate: async (xs) => { sent.push(...xs); return xs; } };
  const glossary = async (text, cats) => ({ text: cats?.includes('p:christianity') ? text.replace(/\badvocate\b/i, '보혜사') : text });
  const g = await svc({ getTranslator: () => echo, glossary }).lookupPhrase(['give', 'you', 'another', 'Advocate'], { categories: ['p:christianity'] });
  assert.deepEqual([sent[0], g.literal.text], ['give you another 보혜사', 'give you another 보혜사']);
  // 내 사전 처리가 실패해도 원문으로 번역한다
  await svc({ getTranslator: () => echo, glossary: async () => { throw new Error('x'); } }).lookupPhrase(['another', 'Advocate']);
  assert.equal(sent.at(-1), 'another Advocate');
  // 번역이 실패하면 직역으로 대체
  const bad = { ...tr, translate: async () => { throw new Error('x'); } };
  assert.equal((await svc({ getTranslator: () => bad }).lookupPhrase(['we', 'gave', 'up', 'the', 'fight'])).literal.machine, false);
});

test('glossPhrase: 관사 제거, 숙어 구간, 목적어 자리 표시', () => {
  const W = (surface, meaning) => ({ surface, lemma: surface, meaning });
  const ws = [W('but', '그러나'), W('according', '협정'), W('to', '...으로'), W('the', '그'), W('Spirit', '정신')];
  assert.equal(glossPhrase(ws, []), '그러나 협정 ...으로 정신');
  assert.equal(glossPhrase(ws, [{ start: 1, end: 3, meaning: '...에 따르면' }]), '그러나 정신에 따르면');
  assert.equal(glossPhrase(ws.slice(0, 3), [{ start: 1, end: 3, meaning: '...에 따르면' }]), '그러나 ...에 따르면');
  assert.equal(glossPhrase([W('gave', '주다'), W('up', '위에')], [{ start: 0, end: 2, meaning: '포기하다…' }]), '포기하다');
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

test('ITF-015 ①: 사전 호출 수 집계는 실제 네트워크 호출만(캐시 적중 제외), 실패도 1회로 센다', async () => {
  const calls = [];
  const store = new Map();
  const cache = { get: async (k) => store.get(k), put: async (k, v) => { store.set(k, v); } };
  const s = svc({ online: createFreeDictionary({ fetchImpl: fakeFetch(() => json(freeJson)) }), cache, onCall: (c) => calls.push(c) });
  await s.lookupWord('endure');
  await s.lookupWord('endured');
  assert.equal(calls.length, 1);
  assert.deepEqual([calls[0].provider, calls[0].status], ['freedictionary', 200]);
  const bad = svc({ online: createFreeDictionary({ fetchImpl: fakeFetch(() => json({}, 503)) }), onCall: (c) => calls.push(c) });
  await bad.lookupWord('qwxzv');
  assert.deepEqual([calls.length, calls[1].status], [2, 503]);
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

// ---------- 단어 학습(SRS-WQZ) ----------
import {
  selectQuizWords, buildWordQuestions, gradeWordAnswer, WordQuizSession, findTermSpan, meaningChoices, meaningsOf, wordResultRecord, koKey,
  statsByWord as statsOf,
} from '../src/words/index.js';
import { seededRandom } from '../src/learning/index.js';

const W = (id, lemma, ko, extra = {}) => ({ id, lemma, display: lemma, senses: [{ pos: 'noun', ko, en: '', examples: [] }], created_at: extra.at || `2026-12-0${(id.charCodeAt(0) % 9) + 1}T03:00:00.000Z`, phonetic: '', ...extra });
const qItem = (v, labelIds = [], stats = { total: 0, correct: 0, rate: null }) => ({ vocab: v, labelIds, stats });

test('WQZ-002~004: 레이블 합집합·교집합(중복 없음)·범위·순서·개수', () => {
  const vs = Array.from({ length: 30 }, (_, i) => W('w' + String(i).padStart(2, '0'), 'word' + i, '뜻' + i, { at: new Date(Date.UTC(2026, 11, 1 + (i % 9), 3)).toISOString() }));
  const items = vs.map((v, i) => qItem(v, [i % 2 ? 'A' : null, i % 3 ? null : 'B'].filter(Boolean),
    i < 10 ? { total: 4, correct: i % 5, rate: Math.round(((i % 5) / 4) * 100) } : { total: 0, correct: 0, rate: null }));
  const rand = seededRandom(1);
  const or = selectQuizWords(items, { labels: ['A', 'B'], mode: 'or', count: 'all' }, rand);
  assert.equal(or.length, items.filter((x) => x.labelIds.length).length);
  assert.equal(new Set(or.map((v) => v.id)).size, or.length);
  const and = selectQuizWords(items, { labels: ['A', 'B'], mode: 'and', count: 'all' }, rand);
  assert.ok(and.length > 0 && and.every((v) => { const x = items.find((y) => y.vocab.id === v.id); return x.labelIds.includes('A') && x.labelIds.includes('B'); }));
  const onlyA = selectQuizWords(items, { labels: ['A'], count: 'all' }, rand);
  assert.ok(onlyA.every((v) => items.find((y) => y.vocab.id === v.id).labelIds.includes('A')));
  assert.equal(selectQuizWords(items, { range: 'unlearned', count: 'all' }, rand).length, 20);
  const wrong = selectQuizWords(items, { range: 'wrong', top: 2, order: 'date', count: 'all' }, rand);
  assert.equal(wrong.length, 2);
  assert.ok(wrong.every((v) => items.find((y) => y.vocab.id === v.id).stats.correct === 0));
  const period = selectQuizWords(items, { range: 'period', from: '2026-12-02', to: '2026-12-03', count: 'all', order: 'date' }, rand);
  assert.ok(period.length > 0 && period.every((v) => { const d = new Date(v.created_at); return d.getDate() >= 2 && d.getDate() <= 3; }));
  assert.equal(selectQuizWords(items, { count: 7 }, rand).length, 7);
  assert.equal(selectQuizWords(items, { count: 2 }, rand).length, 5); // 최소 5
  const byDate = selectQuizWords(items, { count: 'all', order: 'date' }, rand);
  assert.ok(byDate.every((v, i) => i === 0 || byDate[i - 1].created_at <= v.created_at));
});

test('WQZ-005: 4지선다 보기 중복 0건, 보기가 모자라면 입력형', () => {
  const pool = [W('a', 'endure', '견디다, 오래가다'), W('b', 'tolerate', '견디다'), W('c', 'nation', '국가'), W('d', 'country', '국가'),
    W('e', 'liberty', '자유'), W('f', 'equal', '평등한'), W('g', 'war', '전쟁'), W('h', 'field', '들판')];
  for (let s = 0; s < 200; s++) {
    const ch = meaningChoices(pool[0], pool, seededRandom(s));
    assert.equal(ch.length, 4);
    assert.equal(new Set(ch.map(koKey)).size, 4);
    assert.ok(ch.includes('견디다, 오래가다') && !ch.includes('견디다'));
  }
  const qs = buildWordQuestions([pool[0]], { types: ['meaning'], meaningFormat: 'choice' }, { pool: pool.slice(0, 3), contextsOf: () => [], lemmaOf: () => [], rand: seededRandom(2) });
  assert.equal(qs[0].format, 'input');
});

test('WQZ-007: 문맥 빈칸(활용형·숙어) → 문맥 없으면 예문 → 둘 다 없으면 다른 유형', async () => {
  await bundled.ready();
  const dict = bundled.lemmaDict();
  const lemmaOf = (w) => lemmaCandidates(w, dict);
  const s = 'Four score and seven years ago our fathers brought forth on this continent, a new nation.';
  const span = findTermSpan(s, 'bring forth', lemmaOf);
  assert.equal(s.slice(span.start, span.end), 'brought forth');
  const t2 = 'He finally made up his mind.';
  const sp2 = findTermSpan(t2, "make up one's mind", lemmaOf);
  assert.equal(t2.slice(sp2.start, sp2.end), 'made up his mind');
  assert.equal(findTermSpan('It endured for years.', 'endure', lemmaOf) && 'ok', 'ok');
  assert.equal(findTermSpan('Nothing here.', 'endure', lemmaOf), null);
  const v1 = W('x', 'endure', '견디다');
  const v2 = W('y', 'liberty', '자유', { senses: [{ pos: 'noun', ko: '자유', en: '', examples: ['They fought for liberty.'] }] });
  const v3 = W('z', 'equal', '평등한');
  const ctx = { x: [{ sentence_snapshot: 'Can a nation so conceived long endure?' }] };
  const qs = buildWordQuestions([v1, v2, v3], { types: ['context'] }, { pool: [], contextsOf: (id) => ctx[id] || [], lemmaOf, rand: seededRandom(3) });
  assert.equal(qs[0].type, 'context');
  assert.equal(qs[0].sentence.source, 'context');
  assert.equal(qs[0].answer, 'endure');
  assert.equal(qs[1].sentence.source, 'example');
  assert.equal(qs[1].answer, 'liberty');
  assert.equal(qs[2].type, 'meaning');
  assert.ok(qs[2].fallback);
});

test('WQZ-008: 판정 시험 데이터 100건 정확도 100%', () => {
  const qm = { type: 'meaning', format: 'input', meanings: meaningsOf({ senses: [{ ko: '견디다, 오래가다' }, { ko: '(고통을) 참다' }] }), answer: '견디다, 오래가다', term: 'endure' };
  const qc = { type: 'meaning', format: 'choice', meanings: ['국가'], answer: '국가', choices: ['국가', '자유', '전쟁', '들판'], term: 'nation' };
  const qw = { type: 'word', format: 'input', meanings: ['국가'], answer: 'Nation', term: 'Nation' };
  const qi = { type: 'word', format: 'input', meanings: ['낳다'], answer: 'bring forth', term: 'bring forth' };
  const qx = { type: 'context', format: 'input', meanings: ['낳다'], answer: 'brought forth', term: 'bring forth' };
  const qa = { type: 'context', format: 'input', meanings: ['아니다'], answer: 'isn’t', term: 'is not' };
  const cases = [
    [qm, '견디다', true], [qm, '오래가다', true], [qm, ' 견디다 ', true], [qm, '견 디 다', true], [qm, '견디다.', true], [qm, '견디다, 오래가다', true],
    [qm, '견디다,오래가다', true], [qm, '참다', true], [qm, '(고통을) 참다', true], [qm, '고통을참다', true], [qm, '견디', false], [qm, '오래', false],
    [qm, '참기', false], [qm, '', false], [qm, '   ', false], [qm, 'endure', false], [qm, '견디다!', true], [qm, '「견디다」', true], [qm, '견디다?', true], [qm, '버티다', false],
    [qc, '국가', true], [qc, '자유', false], [qc, '전쟁', false], [qc, '들판', false], [qc, ' 국가', false], [qc, '', false],
    [qw, 'nation', true], [qw, 'Nation', true], [qw, 'NATION', true], [qw, ' nation ', true], [qw, 'nations', false], [qw, 'natoin', false], [qw, 'na tion', false], [qw, '', false],
    [qi, 'bring forth', true], [qi, 'Bring Forth', true], [qi, 'bring  forth', true], [qi, ' bring forth ', true], [qi, 'bringforth', false], [qi, 'brought forth', false], [qi, 'bring', false],
    [qx, 'brought forth', true], [qx, 'Brought Forth', true], [qx, 'brought  forth', true], [qx, 'bring forth', false], [qx, 'brought', false], [qx, 'broughtforth', false],
    [qa, "isn't", true], [qa, 'isn’t', true], [qa, 'ISN\'T', true], [qa, 'is not', false], [qa, 'isnt', false],
  ];
  // 100건: 위 사례 + 무작위 대소문자·공백 변형
  const rand = seededRandom(9);
  while (cases.length < 100) {
    const [q, r, ok] = cases[Math.floor(rand() * 54)];
    if (q.format === 'choice' || q.type === 'meaning') continue;
    const v = r.split('').map((c) => (rand() < 0.5 ? c.toUpperCase() : c)).join('');
    cases.push([q, `  ${v} `, ok]);
  }
  assert.equal(cases.length, 100);
  for (const [q, r, ok] of cases) assert.equal(gradeWordAnswer(q, r), ok, `${q.answer} ← "${r}"`);
});

test('WQZ-009/010/011: 말미 재출제(최대 n회)·정답 인정·요약·저장 레코드·누적 정답률', () => {
  let t0 = 1000;
  const qs = ['a', 'b', 'c'].map((id) => ({ key: id + ':word', vocabulary_id: id, type: 'word', format: 'input', term: id + 'x', meanings: ['뜻'], answer: id + 'x', choices: null, sentence: null, fallback: false, phonetic: '' }));
  const s = new WordQuizSession(qs, { retry: 2, clock: () => t0 });
  t0 += 1500; s.answer('ax'); s.next();          // a 정답
  t0 += 500; s.answer('wrong'); s.next();        // b 오답 → 말미
  t0 += 500; s.answer('nope'); s.accept(); s.next(); // c 오답 → 정답 인정(재출제 없음)
  assert.equal(s.queue.length, 4);
  assert.equal(s.current.q.vocabulary_id, 'b');
  assert.equal(s.current.round, 1);
  s.answer('no'); s.next();                      // b 재출제 1 오답 → 2
  s.answer('no'); s.next();                      // b 재출제 2 오답 → 끝(최대 2회)
  assert.ok(s.done);
  const sum = s.summary();
  assert.deepEqual([sum.total, sum.correct, sum.rate, sum.wrong.map((q) => q.vocabulary_id), sum.retries], [3, 2, 67, ['b'], 2]);
  const recs = s.attempts.map((a, i) => wordResultRecord(a, 'S', 'r' + i));
  assert.deepEqual(Object.keys(recs[0]).sort(), ['accepted', 'created_at', 'format', 'id', 'is_correct', 'quiz_type', 'response', 'response_ms', 'round', 'session_id', 'vocabulary_id'].sort());
  assert.equal(recs[0].response_ms, 1500);
  assert.ok(recs[2].accepted && recs[2].is_correct);
  const st = statsOf([...recs, { vocabulary_id: 'b', is_correct: true, round: 0, created_at: '2026-01-01' }]);
  assert.deepEqual([st.get('b').total, st.get('b').correct, st.get('b').rate], [2, 1, 50]); // 재출제 시도 제외
  const s0 = new WordQuizSession(qs, { retry: 0 });
  s0.answer('x'); s0.next(); s0.answer('x'); s0.next(); s0.answer('x'); s0.next();
  assert.ok(s0.done);
});

test('TC-DIC-002: 원래 형태가 표제어면 접미사 추측보다 먼저(his ≠ hi, news ≠ new), 활용형은 그대로 원형', async () => {
  await bundled.ready();
  const dict = bundled.lemmaDict();
  for (const [w, first] of [['his', 'his'], ['its', 'its'], ['yes', 'yes'], ['gas', 'gas'], ['news', 'news'], ['us', 'us'],
    ['goes', 'go'], ['dogs', 'dog'], ['books', 'book'], ['studies', 'study'], ['was', 'be'], ['running', 'run']]) {
    assert.equal(lemmaCandidates(w, dict)[0], first, w);
  }
  const r = await svc().lookupWord('his');
  assert.equal(r.entry.senses[0].ko, '그의');
});

test('TC-DIC-008: 보충 숙어(내장 사전에 없는 in order that 등)를 숙어로 찾는다', async () => {
  for (const [p, ko] of [['in order that', '하도록'], ['in order to', '위하여'], ['so that', '하도록'], ['rather than', '대신'], ['in terms of', '면에서']]) {
    const r = await svc().lookupPhrase(p.split(' '));
    assert.equal(r.idiom?.term, p, p);
    assert.match(r.idiom.senses[0].ko, new RegExp(ko));
    assert.equal(r.idiom.source, 'bundled:app');
  }
  // 내장 사전에 있는 숙어는 그대로 내장 사전 출처
  const b = await svc().lookupPhrase(['in', 'spite', 'of']);
  assert.notEqual(b.idiom.source, 'bundled:app');
});

import { cleanKo, refineSenses } from '../src/words/senses.js';
import { tagWords } from '../src/learning/index.js';

test('TC-DIC-003: 뜻 정리 — 메타 설명 정리·대표 뜻 우선·중복 제거', async () => {
  assert.equal(cleanKo('(타동사) 얻다; 획득하다'), '얻다, 획득하다');
  assert.equal(cleanKo('...에 따르면'), '...에 따르면');
  const r = refineSenses('zz', [{ pos: 'noun', ko: '라틴어(로마자) 알파벳의 셋째 소문자' }, { pos: 'noun', ko: '시험' }]);
  assert.equal(r[0].ko, '시험'); // 메타 뜻은 뒤로
  for (const [w, ko] of [['him', '그를'], ['should', '해야'], ['want', '원하다'], ['to', '로']]) {
    const res = await svc().lookupWord(w);
    assert.match(res.entry.senses[0].ko, new RegExp(ko), w);
  }
  const him = await svc().lookupWord('him');
  const kos = him.entry.senses.map((s) => s.ko);
  assert.equal(new Set(kos).size, kos.length);
});

test('TC-DIC-002: 문맥 품사로 표제어·뜻 순서를 고른다', async () => {
  const ctx = async (sentence, word) => {
    const words = sentence.split(' ');
    const i = words.indexOf(word);
    const tag = tagWords(words)[i];
    return svc().lookupWord(word, { tag });
  };
  const g = await ctx('we can not hallow this ground', 'ground');
  assert.equal(g.lemma, 'ground'); // grind의 과거형이 아님
  assert.equal(g.entry.senses[0].pos, 'noun');
  const k = await ctx('what kind of book is it', 'kind');
  assert.equal(k.entry.senses[0].pos, 'noun');
  const l = await ctx('I like apples', 'like');
  assert.equal(l.entry.senses[0].pos, 'verb');
  const s = await ctx('the still water', 'still');
  assert.equal(s.entry.senses[0].pos, 'adjective');
});
