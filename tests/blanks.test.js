import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  blankTokens, blankAnswer, generateBlanks, blankTarget, toggleBlank, addSpan, blankCorrect, gradeBlanks, blankHint,
  seededRandom, tagWords, STOPWORDS, syncStepBlanks, stepBlanksFor, newStep, normalizeSettings, EvalSession, BLANK_LIMITS,
} from '../src/learning/index.js';

const S = 'Four score and seven years ago our fathers brought forth on this continent, a new nation, conceived in Liberty, and dedicated to the proposition that all men are created equal.';
const LONG = 'The quick brown fox jumps over the lazy dog while the children watched the beautiful sunset from the hill.';
const opt = (o = {}) => ({ mode: 'count', count: 3, ratio: 30, form: 'scatter', spanLen: 2, difficulty: 'mid', ...o });
const words = (text, b) => { const toks = blankTokens(text); return b.map((x) => blankAnswer(text, toks, x)); };
const wordIdx = (text, b) => { // 빈칸의 단어 순번 범위
  const toks = blankTokens(text);
  const map = []; toks.forEach((t, i) => { if (t.word) map[i] = map.filter((x) => x !== undefined).length; });
  return b.map((x) => [map[x.s], map[x.e]]);
};

test('BLK: 토큰화 — 문장부호는 빈칸 밖, 정답은 원문 그대로', () => {
  const toks = blankTokens('Hello, world — "it\'s" fine.');
  assert.deepEqual(toks.map((t) => t.core), ['Hello', 'world', '', "it's", 'fine']);
  assert.equal(toks[2].word, false);
  assert.equal(blankAnswer('Hello, world — fine.', blankTokens('Hello, world — fine.'), { s: 0, e: 1 }), 'Hello, world');
});

test('BLK-001: 불용어 100개 이상, 난이도 하 외에는 불용어 제외', () => {
  assert.ok(STOPWORDS.size >= 100, String(STOPWORDS.size));
  for (const d of ['mid', 'high']) {
    for (let seed = 0; seed < 20; seed++) {
      const g = generateBlanks(S, opt({ difficulty: d, count: 5 }), seededRandom(seed));
      for (const w of words(S, g.blanks)) assert.ok(!STOPWORDS.has(w.toLowerCase()), `${d}: ${w}`);
    }
  }
});

test('BLK-003: 개수 — 고정 개수와 비율(반올림·최소 1)', () => {
  assert.equal(blankTarget(30, opt({ count: 4 })), 4);
  assert.equal(blankTarget(30, opt({ mode: 'ratio', ratio: 10 })), 3);
  assert.equal(blankTarget(4, opt({ mode: 'ratio', ratio: 10 })), 1);
  assert.equal(blankTarget(25, opt({ mode: 'ratio', ratio: 30 })), 8); // 7.5 → 8
  assert.equal(generateBlanks(S, opt({ difficulty: 'low', form: 'single', count: 4 }), seededRandom(1)).blanks.length, 4);
  const r = generateBlanks(S, opt({ difficulty: 'low', form: 'single', mode: 'ratio', ratio: 20 }), seededRandom(1));
  assert.equal(r.blanks.length, 6); // 30단어 × 20%
});

test('BLK-003: 형태 4종 — 한 단어·연속 구간·분산(인접 0건)·혼합', () => {
  for (let seed = 0; seed < 30; seed++) {
    const single = generateBlanks(LONG, opt({ form: 'single', difficulty: 'low', count: 5 }), seededRandom(seed));
    assert.ok(single.blanks.every((b) => b.s === b.e));
    const span = generateBlanks(LONG, opt({ form: 'span', spanLen: 3, count: 2 }), seededRandom(seed));
    for (const [a, b] of wordIdx(LONG, span.blanks)) assert.equal(b - a + 1, 3);
    const sc = generateBlanks(LONG, opt({ form: 'scatter', difficulty: 'low', count: 6 }), seededRandom(seed));
    const wi = wordIdx(LONG, sc.blanks);
    for (let i = 1; i < wi.length; i++) assert.ok(wi[i][0] - wi[i - 1][1] >= 2, '분산 인접 ' + JSON.stringify(wi));
    const mixed = generateBlanks(LONG, opt({ form: 'mixed', spanLen: 2, count: 4, difficulty: 'low' }), seededRandom(seed));
    const mw = wordIdx(LONG, mixed.blanks);
    for (const [a, b] of mw) assert.ok(b - a + 1 === 1 || b - a + 1 === 2);
    for (let i = 1; i < mw.length; i++) assert.ok(mw[i][0] - mw[i - 1][1] >= 2, '혼합 빈칸 맞닿음');
  }
});

test('BLK-003: 후보 부족 시 가능한 최대 개수 + 부족 표시', () => {
  const g = generateBlanks('I am in it.', opt({ difficulty: 'mid', count: 3 }), seededRandom(1));
  assert.equal(g.blanks.length, 0);
  assert.equal(g.short, true);
  const g2 = generateBlanks('Cats sleep.', opt({ difficulty: 'low', form: 'scatter', count: 5 }), seededRandom(1));
  assert.equal(g2.blanks.length, 1); // 2단어 분산 → 최대 1
  assert.equal(g2.short, true);
});

test('BLK-004: 난이도 규칙 — 하: 앞 1/2·4자 이하 우선, 상: 6자 이상·뒤 1/2 우선, 중: 명사·동사', () => {
  for (let seed = 0; seed < 20; seed++) {
    const low = generateBlanks(S, opt({ difficulty: 'low', form: 'single', count: 3 }), seededRandom(seed));
    const lw = wordIdx(S, low.blanks);
    assert.ok(lw.every(([a]) => a < 15), '하: 앞 1/2');
    assert.ok(words(S, low.blanks).every((w) => w.length <= 4), '하: 4자 이하');
    const high = generateBlanks(S, opt({ difficulty: 'high', form: 'single', count: 3 }), seededRandom(seed));
    assert.ok(words(S, high.blanks).every((w) => w.length >= 6), '상: 6자 이상');
    const mid = generateBlanks(S, opt({ difficulty: 'mid', form: 'single', count: 4 }), seededRandom(seed));
    const tags = tagWords(blankTokens(S).filter((t) => t.word).map((t) => t.core));
    for (const [a] of wordIdx(S, mid.blanks)) assert.ok(['NOUN', 'VERB'].includes(tags[a]), '중: ' + tags[a]);
  }
});

test('품사 태거: 대표 문장', () => {
  const tg = (s) => tagWords(s.split(' '));
  assert.deepEqual(tg('The cat sat on the mat'), ['DET', 'NOUN', 'VERB', 'PREP', 'DET', 'NOUN']);
  assert.deepEqual(tg('She quickly opened the heavy door'), ['PRON', 'ADV', 'VERB', 'DET', 'ADJ', 'NOUN']);
  assert.deepEqual(tg('We want to learn English'), ['PRON', 'VERB', 'PREP', 'VERB', 'NOUN']);
  assert.deepEqual(tg('The beautiful garden was full of flowers'), ['DET', 'ADJ', 'NOUN', 'AUX', 'ADJ', 'PREP', 'NOUN']);
});

test('BLK-001: 100문장 생성 ≤ 2초, 같은 시드 = 같은 결과', () => {
  const t0 = performance.now();
  for (let i = 0; i < 100; i++) generateBlanks(S, opt({ form: 'mixed', difficulty: ['low', 'mid', 'high'][i % 3] }), seededRandom(i));
  assert.ok(performance.now() - t0 < 2000);
  assert.deepEqual(generateBlanks(S, opt(), seededRandom(7)), generateBlanks(S, opt(), seededRandom(7)));
});

test('BLK-002: 직접 지정 — 한 단어 토글, 연속 구간(2~5단어), 분산 복수, 11번째 제한', () => {
  const toks = blankTokens(LONG);
  let r = toggleBlank([], 3);
  assert.deepEqual(r.blanks, [{ s: 3, e: 3 }]);
  r = toggleBlank(r.blanks, 7);
  r = addSpan(r.blanks, toks, 10, 12);
  assert.deepEqual(r.blanks, [{ s: 3, e: 3 }, { s: 7, e: 7 }, { s: 10, e: 12 }]);
  assert.equal(addSpan(r.blanks, toks, 0, 6).error, 'blank.err.span');
  assert.equal(addSpan(r.blanks, toks, 0, 0).error, 'blank.err.span');
  r = toggleBlank(r.blanks, 11); // 구간 안 탭 = 구간 해제
  assert.deepEqual(r.blanks, [{ s: 3, e: 3 }, { s: 7, e: 7 }]);
  let many = [];
  for (let i = 0; i < BLANK_LIMITS.perSentence; i++) many = toggleBlank(many, i * 2).blanks;
  assert.equal(many.length, 10);
  assert.equal(toggleBlank(many, 1).error, 'blank.err.limit');
});

test('BLK-006: 정답 판정 — 공백·대소문자·문장부호 무시, 엄격 모드 구분', () => {
  const cases = [
    ['Liberty', ' liberty ', true], ['Liberty', 'Liberty.', true], ['continent, a', 'continent a', true], ["it's", 'it’s', true],
    ['nation', 'nations', false], ['nation', '', false], ['battle-field', 'battlefield', true], ['our fathers', 'our  fathers', true],
  ];
  for (const [a, b, ok] of cases) assert.equal(blankCorrect(a, b), ok, `${a} / ${b}`);
  assert.equal(blankCorrect('Liberty', 'liberty', true), false);
  assert.equal(blankCorrect('continent, a', 'continent a', true), false);
  assert.equal(blankCorrect('Liberty', ' Liberty ', true), true);
  const g = gradeBlanks(['a', 'b', 'c'], ['A', 'x', 'c']);
  assert.deepEqual(g.ok, [true, false, true]);
  assert.equal(g.rate, 66.7);
});

test('BLK-007: 힌트 1·2단계', () => {
  assert.deepEqual(blankHint('Liberty', 1), { first: 'L' });
  assert.deepEqual(blankHint('our fathers', 2), { first: 'o', last: 's', length: 10 });
});

test('BLK-009: 단계 빈칸 저장 — 조건 같으면 유지, 조건 변경 시 자동 문제 재생성, 직접 지정 유지', () => {
  const step = newStep('fill_blank', ['a', 'b']);
  const byId = new Map([['a', { id: 'a', text: S }], ['b', { id: 'b', text: LONG }]]);
  assert.equal(syncStepBlanks(step, byId), true);
  const first = structuredClone(step.blank_items);
  assert.equal(syncStepBlanks(step, byId), false);
  assert.deepEqual(stepBlanksFor(step, byId.get('a')).blanks, first.a.blanks);
  step.blank_items.b = { ...step.blank_items.b, blanks: [{ s: 0, e: 0 }], manual: true };
  step.settings = normalizeSettings('fill_blank', { ...step.settings, blanks: { ...step.settings.blanks, seed: 999, count: 2 } });
  assert.equal(syncStepBlanks(step, byId), true);
  assert.deepEqual(step.blank_items.b.blanks, [{ s: 0, e: 0 }]);
  assert.equal(step.blank_items.b.answer, 'The');
  step.sentence_ids = ['b'];
  syncStepBlanks(step, byId);
  assert.deepEqual(Object.keys(step.blank_items), ['b']);
});

test('⑨ EvalSession blank: 정답률·통과 기준·이력 시도', () => {
  const step = { id: 'st', content_id: 'c', settings: normalizeSettings('fill_blank', { passRate: 60, unit: 'sentence' }) };
  const sess = new EvalSession({ kind: 'blank', step, sentences: [{ id: 'a', text: S }, { id: 'b', text: LONG }],
    blanks: [{ quizId: 'st:a', answers: ['seven', 'fathers', 'Liberty'] }, { quizId: 'st:b', answers: ['fox'] }] });
  const at = sess.submit([['seven', 'father', 'liberty']]);
  assert.equal(sess.state.last.rate, 66.7);
  assert.equal(sess.state.passed, true);
  assert.equal(at.quiz_id, 'st:a');
  assert.deepEqual(sess.state.last.sentences[0].ok, [true, false, true]);
  assert.equal(sess.hasErrors, true);
  assert.equal(sess.practiceErrors(), false);
  sess.next();
  sess.submit([['dog']]);
  assert.equal(sess.state.passed, false);
  sess.retry();
  sess.submit([['Fox']]);
  assert.equal(sess.next(), true);
  assert.equal(sess.attempts.length, 3);
});
