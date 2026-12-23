// 사용자 사전(SRS-DIC-009)·패키지 카테고리(SRS-PKG-015) 순수 함수 시험.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { termKey, appliesTo, rankEntries, cleanEntry, findUserEntries, termsInText, glossaryText, glossMeaning, withUserSenses, USER_DICT_LIMITS, groupRowsByCategories, termEntries, entrySenses } from '../src/words/userDict.js';
import { DictData, createBundledDictionary, createDictionaryService } from '../src/words/index.js';
import { queryPackages } from '../src/document/packageQuery.js';
import { PRESET_CATEGORIES, CATEGORY_GROUPS, categoryNameKey } from '../src/data/categoryPresets.js';
import { STORES, DB_VERSION } from '../src/data/db.js';

const E = (id, term, meaning, categories = [], updated_at = '2026-01-01') => ({ id, term, term_key: termKey(term), meaning, categories, updated_at });
const LIST = [
  E('1', 'grace', '은혜', ['p:christianity']),
  E('2', 'grace', '우아함'),
  E('3', 'ledger', '원장', ['p:accounting']),
  E('4', 'set off', '상계하다', ['p:accounting']),
  E('5', 'compiler', '컴파일러', ['p:cs', 'p:dev']),
];

test('TC-DIC-009 ①: 표제어 키는 대소문자·따옴표·문장부호·공백을 무시한다', () => {
  assert.equal(termKey('  Set   Off! '), 'set off');
  assert.equal(termKey('Lord’s'), "lord's");
  assert.equal(termKey('...'), '');
});

test('TC-DIC-009 ②: 카테고리 적용 규칙(공통 = 모든 패키지, 겹치면 적용, 패키지 밖 = 모두)', () => {
  assert.equal(appliesTo(LIST[0], ['p:christianity', 'p:history']), true);
  assert.equal(appliesTo(LIST[0], ['p:cs']), false);
  assert.equal(appliesTo(LIST[0], []), false);
  assert.equal(appliesTo(LIST[1], ['p:cs']), true);
  assert.equal(appliesTo(LIST[1], []), true);
  assert.equal(appliesTo(LIST[0], undefined), true);
  // 카테고리가 겹치는 항목 → 공통 → 나머지
  const r = rankEntries(LIST.slice(0, 2), ['p:christianity']).map((e) => e.id);
  assert.deepEqual(r, ['1', '2']);
  assert.deepEqual(rankEntries(LIST.slice(0, 2), undefined).map((e) => e.id), ['2', '1']);
});

test('TC-DIC-009 ③: 맥락별 찾기 — 기독교 패키지는 "은혜", 회계 패키지는 공통 뜻만', async () => {
  assert.deepEqual((await findUserEntries(['grace'], ['p:christianity'], LIST)).map((e) => e.meaning), ['은혜', '우아함']);
  assert.deepEqual((await findUserEntries(['Grace'], ['p:accounting'], LIST)).map((e) => e.meaning), ['우아함']);
  assert.deepEqual(await findUserEntries(['ledger'], ['p:christianity'], LIST), []);
});

test('TC-DIC-009 ④: 입력 검증(빈 값·길이·카테고리 수·없는 카테고리 제거·품사)', () => {
  assert.throws(() => cleanEntry({ term: ' ', meaning: 'x' }), { key: 'udict.err.term' });
  assert.throws(() => cleanEntry({ term: 'a', meaning: '' }), { key: 'udict.err.meaning' });
  assert.throws(() => cleanEntry({ term: 'a'.repeat(USER_DICT_LIMITS.term + 1), meaning: 'x' }), { key: 'udict.err.long' });
  const many = Array.from({ length: USER_DICT_LIMITS.categories + 1 }, (_, i) => `c:${i}`);
  assert.throws(() => cleanEntry({ term: 'a', meaning: 'x', categories: many }), { key: 'udict.err.cats' });
  const c = cleanEntry({ term: ' Set  off ', meaning: ' 상계하다 ', pos: 'verb', categories: ['p:accounting', 'p:accounting', 'gone'] }, new Set(['p:accounting']));
  assert.deepEqual(c, { term: 'Set off', term_key: 'set off', meaning: '상계하다', note: '', pos: 'verb', senses: [{ pos: 'verb', meanings: ['상계하다'] }], categories: ['p:accounting'], translate: true });
  assert.equal(cleanEntry({ term: 'a', meaning: 'x', pos: 'bogus' }).pos, '');
});

test('TC-DIC-009 ⑥: 한 단어에 여러 품사, 줄별 여러 뜻(괄호 안 쉼표 유지·같은 품사도 줄마다 따로)·대표 뜻', async () => {
  const c = cleanEntry({ term: 'advocate', senses: [{ pos: 'noun', meanings: '보혜사(성령, 위로자), 변호자' }, { pos: 'verb', meanings: '옹호하다; 지지하다' }, { pos: 'noun', meanings: '변호자, 대변자' }, { pos: 'adverb', meanings: ' ' }] });
  assert.deepEqual(c.senses, [{ pos: 'noun', meanings: ['보혜사(성령, 위로자)', '변호자'] }, { pos: 'verb', meanings: ['옹호하다', '지지하다'] }, { pos: 'noun', meanings: ['변호자', '대변자'] }]);
  assert.equal(c.pos, 'noun');
  assert.equal(c.meaning, '보혜사(성령, 위로자), 변호자, 옹호하다, 지지하다, 변호자, 대변자');
  const many = Array.from({ length: USER_DICT_LIMITS.meanings + 1 }, (_, i) => `뜻${i}`).join(',');
  assert.throws(() => cleanEntry({ term: 'a', senses: [{ pos: 'noun', meanings: many }] }), { key: 'udict.err.senses' });
  const r = await glossaryText('My Advocate will come.', undefined, { list: [{ id: '1', ...c, term_key: 'advocate', updated_at: '' }] });
  assert.equal(r.text, 'My 보혜사 will come.');
});

const data = new DictData(async (path) => JSON.parse(await readFile(new URL(`../vendor/dict/${path}`, import.meta.url), 'utf8')));
const bundled = createBundledDictionary(data);

test('TC-DIC-009 ⑤: 문장 속 용어(활용형 원형 복원·구·등장 순·맥락)', async () => {
  await bundled.ready();
  const lemmaDict = bundled.lemmaDict();
  const text = 'They set off the debt against the ledgers, by grace.';
  const acc = await termsInText(text, ['p:accounting'], { list: LIST, lemmaDict });
  assert.deepEqual(acc.map((x) => x.entry.meaning), ['상계하다', '원장', '우아함']);
  const chr = await termsInText(text, ['p:christianity'], { list: LIST, lemmaDict });
  assert.deepEqual(chr.map((x) => x.entry.meaning), ['은혜']);
});

test('TC-DIC-009: 기계 번역 전 원문 속 내 사전 용어를 대표 뜻으로 바꾼다', async () => {
  await bundled.ready();
  const lemmaDict = bundled.lemmaDict();
  assert.equal(glossMeaning('국가(역사); 나라, 민족'), '국가');
  assert.equal(glossMeaning(' 성령 / 영 '), '성령');
  const list = [...LIST, E('9', 'Holy Spirit', '성령(기독교), 거룩한 영', ['p:christianity']), E('10', 'justified', '의롭게 된')];
  // 여러 단어 항목이 먼저, 대소문자 무시, 원형(ledgers → ledger), 같은 용어 여러 번
  const a = await glossaryText('The Holy  Spirit gave grace; grace again.', ['p:christianity'], { list, lemmaDict });
  assert.equal(a.text, 'The 성령 gave 은혜; 은혜 again.');
  assert.deepEqual(a.applied.map((x) => x.term), ['Holy Spirit', 'grace']);
  const b = await glossaryText('Post two ledgers and set off the balance.', ['p:accounting'], { list, lemmaDict });
  assert.equal(b.text, 'Post two 원장 and 상계하다 the balance.');
  // 카테고리 밖 항목은 쓰지 않고, 공통 항목은 쓴다
  const c = await glossaryText('He was justified by grace.', ['p:cs'], { list, lemmaDict });
  assert.equal(c.text, 'He was 의롭게 된 by 우아함.');
  const d = await glossaryText('Nothing here.', [], { list, lemmaDict });
  assert.deepEqual(d, { text: 'Nothing here.', applied: [] });
});

test('TC-DIC-009 ⑥: 사전 검색 결과에 맥락에 맞는 사용자 뜻이 먼저 나온다', async () => {
  const svc = createDictionaryService({ bundled, online: null, wordKeys: () => data.wordKeys(), rank: () => data.rank(),
    userEntries: (keys, cats) => findUserEntries(keys, cats, LIST) });
  const w = await svc.lookupWord('ledgers', { categories: ['p:accounting'] });
  assert.equal(w.user[0]?.meaning, '원장');
  const w2 = await svc.lookupWord('ledgers', { categories: ['p:cs'] });
  assert.equal(w2.user.length, 0);
  const g = await svc.lookupWord('grace', { categories: ['p:christianity'] });
  assert.deepEqual(g.user.map((e) => e.meaning), ['은혜', '우아함']);
});

test('TC-PKG-015 ①: 기본 카테고리(학문·종교·직무) ID·이름이 유일하고 요청한 예시를 포함한다', () => {
  const ids = PRESET_CATEGORIES.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(new Set(PRESET_CATEGORIES.map((c) => categoryNameKey(c.name))).size, ids.length);
  for (const n of ['과학', '컴퓨터공학', '화학', '기독교', '회계']) assert.ok(PRESET_CATEGORIES.some((c) => c.name === n), n);
  for (const c of PRESET_CATEGORIES) assert.ok(c.id.startsWith('p:') && CATEGORY_GROUPS.includes(c.group));
  assert.ok(DB_VERSION >= 11 && STORES.categories && STORES.userDict);
});

test('TC-PKG-015 ②: 패키지 목록 카테고리 필터(복수 소속)·이름 검색·사용 중인 카테고리 목록', () => {
  const mk = (id, name, categories) => ({ pkg: { id, name, categories, updated_at: '2026-01-01' }, doc: { id: `d${id}`, title: name } });
  const items = [mk('a', 'Romans', ['p:christianity', 'p:history']), mk('b', 'Ledger basics', ['p:accounting']), mk('c', 'Misc', [])];
  const names = new Map(PRESET_CATEGORIES.map((c) => [c.id, c.name]));
  assert.deepEqual(queryPackages(items, { category: 'p:history', names }).items.map((it) => it.pkg.id), ['a']);
  assert.deepEqual(queryPackages(items, { q: '회계', names }).items.map((it) => it.pkg.id), ['b']);
  assert.deepEqual(queryPackages(items, { names }).categories, ['p:christianity', 'p:history', 'p:accounting'].sort((x, y) => names.get(x).localeCompare(names.get(y), 'ko')));
});

test('TC-DIC-009 ⑨: "문장 번역에 적용"(기본 켬)·카테고리 우선순위', async () => {
  assert.equal(cleanEntry({ term: 'grace', meaning: '은혜' }).translate, true);
  assert.equal(cleanEntry({ term: 'grace', meaning: '은혜', translate: false }).translate, false);
  // 패키지 카테고리에 맞는 뜻 → 카테고리 없는 뜻 순, 카테고리가 안 맞는 뜻은 쓰지 않는다(기본 뜻 = 번역기)
  assert.equal((await glossaryText('By grace alone.', ['p:christianity'], { list: LIST })).text, 'By 은혜 alone.');
  assert.equal((await glossaryText('By grace alone.', ['p:history'], { list: LIST })).text, 'By 우아함 alone.');
  assert.equal((await glossaryText('The ledger.', ['p:history'], { list: LIST })).text, 'The ledger.');
  // 번역 적용을 끈 항목은 건너뛰고 다음 우선 항목을 쓴다
  const off = LIST.map((e) => (e.id === '1' ? { ...e, translate: false } : e));
  assert.equal((await glossaryText('By grace alone.', ['p:christianity'], { list: off })).text, 'By 우아함 alone.');
  const allOff = LIST.map((e) => (e.term_key === 'grace' ? { ...e, translate: false } : e));
  assert.equal((await glossaryText('By grace alone.', ['p:christianity'], { list: allOff })).text, 'By grace alone.');
});

test('TC-WBK-003 ③: 즐겨찾기 단어 학습에 내 사전 뜻을 먼저 합친다(공통 항목 먼저, 중복 제거)', () => {
  const vocab = { lemma: 'grace', senses: [{ pos: 'noun', ko: '은혜', en: 'favor', examples: [] }, { pos: 'noun', ko: '품위', en: '', examples: [] }] };
  const list = [
    { ...E('1', 'grace', '은혜', ['p:christianity']), senses: [{ pos: 'noun', meanings: ['은혜'] }] },
    { ...E('2', 'grace', '우아함'), senses: [{ pos: '', meanings: ['우아함'] }] },
  ];
  const out = withUserSenses(vocab, list);
  assert.deepEqual(out.senses.map((s) => `${s.pos}:${s.ko}`), ['other:우아함', 'noun:은혜', 'noun:품위']);
  assert.equal(withUserSenses({ lemma: 'ledger', senses: [] }, list).senses.length, 0);
  assert.equal(vocab.senses.length, 2); // 원본은 그대로
});

test('TC-DIC-009 ⑩: 뜻별 카테고리 — 같은 카테고리 집합의 줄끼리 항목 하나로, 빈 줄 제외·카테고리 순서 무시', () => {
  const groups = groupRowsByCategories([
    { pos: 'noun', ko: '성령', cats: ['p:christianity'] },
    { pos: 'noun', ko: '정신, 기백', cats: [] },
    { pos: 'verb', ko: '북돋우다', cats: [] },
    { pos: 'noun', ko: '  ', cats: ['p:philosophy'] },
    { pos: 'noun', ko: '영(靈)', cats: ['p:philosophy', 'p:christianity'] },
    { pos: 'noun', ko: '혼', cats: ['p:christianity', 'p:philosophy'] },
  ]);
  assert.deepEqual(groups.map((g) => g.categories), [['p:christianity'], [], ['p:christianity', 'p:philosophy']]);
  assert.deepEqual(groups[2].senses.map((x) => x.meanings), ['영(靈)', '혼']);
  // 묶음마다 항목으로 정리하면 한 줄의 쉼표 뜻은 따로 채점되는 뜻 둘이 된다.
  const e = cleanEntry({ term: 'spirit', senses: groups[1].senses, categories: groups[1].categories });
  assert.deepEqual(entrySenses(e), [{ pos: 'noun', meanings: ['정신', '기백'] }, { pos: 'verb', meanings: ['북돋우다'] }]);
  // 같은 품사라도 다른 줄의 뜻은 합치지 않는다(v0.48.0). 품사·뜻이 같은 줄만 하나로.
  assert.deepEqual(cleanEntry({ term: 'run', senses: [{ pos: 'verb', meanings: '달리다' }, { pos: 'verb', meanings: '운영하다' }, { pos: 'verb', meanings: '달리다' }] }).senses,
    [{ pos: 'verb', meanings: ['달리다'] }, { pos: 'verb', meanings: ['운영하다'] }]);
  // 편집기는 줄마다 한 줄("정신, 기백")로 다시 보인다 → 저장·열기를 되풀이해도 같은 결과
  const again = groupRowsByCategories(entrySenses(e).map((sn) => ({ pos: sn.pos, ko: sn.meanings.join(', '), cats: e.categories })));
  assert.deepEqual(cleanEntry({ term: 'spirit', senses: again[0].senses }).senses, e.senses);
});

test('TC-DIC-009 ⑩: 한 표제어의 항목은 저장 순서(order) → 만든 순으로 모은다', async () => {
  const list = [
    { ...E('a', 'Spirit', '정신'), order: 1, created_at: '2026-01-01' },
    { ...E('b', 'spirit', '성령', ['p:christianity']), order: 0, created_at: '2026-02-01' },
    { ...E('c', 'grace', '은혜'), created_at: '2026-01-01' },
  ];
  assert.deepEqual((await termEntries('SPIRIT', list)).map((x) => x.id), ['b', 'a']);
  assert.deepEqual(await termEntries('', list), []);
});
