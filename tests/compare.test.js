import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  compareTexts, matchRate, isSpellingError, errorSentences, blankedSentence, errorRefIndexes, CONTRACTIONS, diffJson, HOMOPHONES,
} from '../src/learning/index.js';

const types = (r) => r.ops.map((o) => o.type);
const counts = (ref, inp, opt) => { const r = compareTexts(ref, inp, opt); return [r.counts.M, r.counts.A, r.counts.S, r.counts.O, r.rate]; };

test('WRT-003: 기본 정규화 — 대소문자·문장부호·연속 공백 무시', () => {
  const r = compareTexts('Four score, and seven years ago!', 'four   score and SEVEN years ago');
  assert.equal(r.rate, 100);
  assert.ok(types(r).every((x) => x === 'eq'));
  assert.equal(compareTexts('battle-field', 'battlefield').rate, 100);
  assert.equal(compareTexts('a great battle-field', 'a great battle field').rate, 100);
  const sp = compareTexts('a great battle field', 'a great battlefield');
  assert.equal(sp.rate, 100);
  assert.equal(sp.counts.N, 4, '합쳐도 N은 원문 단어 수');
  assert.equal(compareTexts('It’s here', "it's here").rate, 100, '곡선 아포스트로피 통일');
});

test('WRT-003: 엄격 모드는 대소문자·문장부호를 비교한다', () => {
  assert.deepEqual(counts('Four score, and', 'four score and', { strict: true }), [0, 0, 2, 0, 33.3]);
  assert.equal(compareTexts('Four score, and', 'Four score, and', { strict: true }).rate, 100);
});

test('WRT-004: 누락', () => {
  const r = compareTexts('we are met on a great battle field', 'we are met on a battle field');
  assert.deepEqual(types(r), ['eq', 'eq', 'eq', 'eq', 'eq', 'miss', 'eq', 'eq']);
  assert.deepEqual(counts('four score and seven', 'four seven'), [2, 0, 0, 0, 50]);
});

test('WRT-004: 추가', () => {
  const r = compareTexts('testing whether that nation', 'testing whether the that nation');
  assert.deepEqual(types(r), ['eq', 'eq', 'extra', 'eq', 'eq']);
  assert.deepEqual(counts('final resting', 'final xxx resting yyy'), [0, 2, 0, 0, 0]);
});

test('WRT-004: 철자 오류 기준 max(1, ⌊길이/3⌋)', () => {
  assert.equal(isSpellingError('conceived', 'concieved'), true); // 거리 2 ≤ 3
  assert.equal(isSpellingError('cat', 'cut'), true); // 거리 1 ≤ max(1,1)
  assert.equal(isSpellingError('cat', 'dog'), false);
  assert.equal(isSpellingError('nation', 'notion'), true); // 거리 1 ≤ 2
  assert.equal(isSpellingError('nation', 'station'), true); // 거리 2 ≤ 2
  assert.equal(isSpellingError('war', 'were'), false); // 거리 2 > 1
  const r = compareTexts('so conceived and so dedicated', 'so concieved and so dedicatted');
  assert.deepEqual(types(r), ['eq', 'spell', 'eq', 'eq', 'spell']);
  assert.equal(r.rate, 60);
});

test('WRT-004: 철자 기준을 넘는 대체는 누락 1 + 추가 1', () => {
  const r = compareTexts('a great civil war', 'a great civil peace');
  assert.deepEqual(types(r), ['eq', 'eq', 'eq', 'miss', 'extra']);
  assert.deepEqual(counts('a great civil war', 'a great civil peace'), [1, 1, 0, 0, 50]);
});

test('WRT-004: 순서 오류 — 같은 단어의 누락·추가 쌍 1개 = 1건', () => {
  const r = compareTexts('so conceived and so dedicated', 'so conceived and dedicated so');
  assert.deepEqual(r.counts, { N: 5, M: 0, A: 0, S: 0, O: 1 });
  assert.equal(r.rate, 80);
  const pairs = r.ops.filter((o) => o.type === 'order');
  assert.equal(pairs.length, 2);
  assert.equal(pairs[0].pair, pairs[1].pair);
  // 인접 두 단어 교환도 쌍 1개
  assert.deepEqual(counts('long may it', 'long it may'), [0, 0, 0, 1, 66.7]);
  // 멀리 이동
  assert.deepEqual(counts('one two three four five six', 'two three four five six one'), [0, 0, 0, 1, 83.3]);
});

test('WRT-006: 일치율 공식과 반올림, 하한 0', () => {
  assert.equal(matchRate({ N: 3, M: 1, A: 0, S: 0, O: 0 }), 66.7);
  assert.equal(matchRate({ N: 7, M: 1, A: 1, S: 1, O: 0 }), 57.1);
  assert.equal(matchRate({ N: 2, M: 0, A: 5, S: 0, O: 0 }), 0);
  assert.equal(matchRate({ N: 0, M: 0, A: 0, S: 0, O: 0 }), 100);
  assert.equal(compareTexts('hello world', '').rate, 0);
  // 수기 계산: N=10, 누락 1(great), 추가 1(the), 철자 1(nashon), 순서 1(long/endure) → (10-4)/10 = 60%
  assert.deepEqual(counts('that nation might live great civil war can long endure', 'the that nashon might live civil war can endure long'), [1, 1, 1, 1, 60]);
});

test('SPK-005: 축약형 동치(50개 이상), 부정형·모호한 \'s·\'d', () => {
  assert.ok(Object.keys(CONTRACTIONS).length >= 50);
  const sp = { speech: true };
  assert.equal(compareTexts("I'm here", 'I am here', sp).rate, 100);
  assert.equal(compareTexts('he is not ready', "he isn't ready", sp).rate, 100);
  assert.equal(compareTexts('he is not ready', "he's not ready", sp).rate, 100);
  assert.equal(compareTexts('she has gone', "she's gone", sp).rate, 100);
  assert.equal(compareTexts('I would go', "I'd go", sp).rate, 100);
  assert.equal(compareTexts('we cannot dedicate', "we can't dedicate", sp).rate, 100);
  assert.equal(compareTexts('we can not dedicate', 'we cannot dedicate', sp).rate, 100);
  assert.equal(compareTexts("let's go", 'let us go', sp).rate, 100);
  assert.equal(compareTexts("they'll come", 'they will come', sp).rate, 100);
  assert.equal(compareTexts("I'm here", 'I am here').rate < 100, true, '쓰기 비교에는 적용하지 않는다');
  // 축약이 틀리면 오류
  assert.ok(compareTexts("he isn't ready", 'he is ready', sp).rate < 100);
});

test('SPK-005: 숫자-단어 동치 0~1,000', () => {
  const sp = { speech: true };
  assert.equal(compareTexts('four score and seven years ago', 'four score and 7 years ago', sp).rate, 100);
  assert.equal(compareTexts('twenty-five men', '25 men', sp).rate, 100);
  assert.equal(compareTexts('twenty five men', '25 men', sp).rate, 100);
  assert.equal(compareTexts('one hundred and five days', '105 days', sp).rate, 100);
  assert.equal(compareTexts('a hundred days', '100 days', sp).rate, 100);
  assert.equal(compareTexts('one thousand men', '1,000 men', sp).rate, 100);
  assert.equal(compareTexts('zero', '0', sp).rate, 100);
  assert.equal(compareTexts('nine hundred ninety-nine', '999', sp).rate, 100);
  const r = compareTexts('one hundred and five days', '105 days', sp);
  assert.equal(r.counts.N, 5, 'N은 원문 단어 수');
});

test('SPK-005: 영국/미국 철자 동치', () => {
  const sp = { speech: true };
  assert.equal(compareTexts('the colour of honour', 'the color of honor', sp).rate, 100);
  assert.equal(compareTexts('colours centre organised travelled', 'colors center organized traveled', sp).rate, 100);
});

test('SPK-007: 간투어 무시 옵션(기본 켜짐)', () => {
  assert.equal(compareTexts('we are met', 'um we are uh met', { speech: true }).rate, 100);
  assert.deepEqual(counts('we are met', 'um we are uh met', { speech: true, ignoreFillers: false }), [0, 2, 0, 0, 33.3]);
});

test('SPK-006/008: 말하기 누락·추가·순서 식별', () => {
  const r = compareTexts('Now we are engaged in a great civil war', 'now we are engaged in a civil war the', { speech: true });
  assert.deepEqual(r.counts, { N: 9, M: 1, A: 1, S: 0, O: 0 });
  assert.equal(r.ref[r.ops.find((o) => o.type === 'miss').r].raw, 'great');
});

test('WRT-007: 오류 문장·빈칸 변환', () => {
  const r = compareTexts(['We are met on a great battle-field.', 'We have come to dedicate.'], 'We are met on a battle-field. We have come to dedicate.');
  assert.deepEqual(errorSentences(r), [0]);
  assert.equal(blankedSentence(r, 0), 'We are met on a _____ battle-field.');
  assert.equal(errorRefIndexes(r).size, 1);
  const r2 = compareTexts(['four score', 'seven years'], 'four score xxxx seven years');
  assert.deepEqual(errorSentences(r2), [0], '추가 단어는 앞 원문 단어의 문장');
  const j = diffJson(r);
  assert.equal(j.ops.length, r.ops.length);
  assert.ok(JSON.stringify(j).length > 0);
});

test('WRT-003: 1,000단어 비교 ≤ 500ms', () => {
  const words = 'we are met on a great battle field of that war and have come to dedicate a portion'.split(' ');
  const ref = Array.from({ length: 1000 }, (_, i) => words[i % words.length] + (i % 7)).join(' ');
  const hyp = ref.split(' ').map((w, i) => (i % 13 === 0 ? w + 'x' : i % 17 === 0 ? 'zzz' : w)).filter((_, i) => i % 29 !== 0).join(' ');
  const t0 = performance.now();
  const r = compareTexts(ref, hyp);
  const ms = performance.now() - t0;
  assert.ok(ms <= 500, `${ms.toFixed(0)}ms`);
  assert.ok(r.rate > 70 && r.rate < 100);
});

test('SPK-005: 말하기 동음어·약어 동치(인식기가 소리로 구별 못 하는 철자), 쓰기는 구별', () => {
  const sp = (r, h) => compareTexts(r, h, { speech: true }).rate;
  assert.equal(sp('Here I stand for two hours.', 'hear i stand 4 to hours'), 100);
  assert.equal(sp('Their house is right there.', 'there house is write their'), 100);
  assert.equal(sp('I know Mr. Smith.', 'I no mister Smith'), 100);
  assert.equal(sp('I knew it was new.', 'I new it was knew'), 100);
  assert.ok(sp('Here I stand.', 'there I stand') < 100, '동음어가 아니면 오류');
  assert.ok(compareTexts('Here I stand.', 'hear I stand').rate < 100, '쓰기는 철자를 구별');
  assert.ok(HOMOPHONES.length >= 60);
});
