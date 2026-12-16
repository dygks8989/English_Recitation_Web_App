import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  QUIZ_TYPES, allocate, quizCandidates, generateQuiz, gradeQuizItem, buildQuizItem, regenerateQuizItem, nextSentenceClue,
  seededRandom, sentenceWords, shuffleOrder, newComposition, addQuizItems, validateComposition, draftFrom, contentSentenceIds, QUIZ_LIMITS,
} from '../src/learning/index.js';

// 문단 p1: 4문장, p2: 6문장
const P1 = ['Four score and seven years ago our fathers brought forth a new nation.', 'It was conceived in Liberty.', 'All men are created equal.',
  'Now we are engaged in a great civil war, testing whether that nation can long endure.'];
const P2 = ['We are met on a great battle-field of that war.', 'We have come to dedicate a portion of that field.', 'It is fitting.',
  'We should do this.', 'But we can not dedicate this ground.', 'The brave men, living and dead, who struggled here, have consecrated it.'];
const docSentences = [...P1.map((text, i) => ({ id: `a${i}`, text, paragraph_id: 'p1' })), ...P2.map((text, i) => ({ id: `b${i}`, text, paragraph_id: 'p2' }))];
const ctx = { docSentences, targetIds: docSentences.map((s) => s.id) };
const text = (id) => docSentences.find((s) => s.id === id).text;

test('CNT-016: 유형 7종, 문장 기반 5종', () => {
  assert.equal(QUIZ_TYPES.length, 7);
  assert.deepEqual(QUIZ_TYPES.filter((x) => !x.wordBased).map((x) => x.id), ['blank', 'word_order', 'dictation', 'sentence_order', 'next_sentence']);
});

test('CNT-017: 균등 배분(나머지는 먼저 고른 유형부터)', () => {
  assert.deepEqual(allocate(10, 3), [4, 3, 3]);
  assert.deepEqual(allocate(11, 3), [4, 4, 3]);
  assert.deepEqual(allocate(2, 3), [1, 1, 0]);
});

test('CNT-017: 난이도 규칙 — 단어 배열 길이, 문장 순서 수, 받아쓰기 속도, 다음 문장 단서', () => {
  const len = (d) => quizCandidates('word_order', d, ctx).map(([id]) => sentenceWords(text(id)).length);
  assert.ok(len('low').every((n) => n <= 8) && len('low').length > 0);
  assert.ok(len('mid').every((n) => n >= 9 && n <= 15) && len('mid').length > 0);
  assert.ok(len('high').every((n) => n >= 16) && len('high').length > 0);
  assert.ok(quizCandidates('sentence_order', 'low', ctx).every((w) => w.length === 3));
  assert.equal(quizCandidates('sentence_order', 'high', ctx).length, 3); // 10문장 중 연속 8문장 시작 위치 3곳
  const rand = seededRandom(1);
  assert.equal(buildQuizItem('dictation', ['a0'], 'low', ctx, rand).payload.rate, 0.8);
  assert.equal(buildQuizItem('dictation', ['a0'], 'high', ctx, rand).payload.playLimit, 1);
  const ns = (d) => nextSentenceClue(buildQuizItem('next_sentence', ['a0', 'a1'], d, ctx, rand), text);
  assert.deepEqual(ns('low'), { first: 'It', count: 5 });
  assert.deepEqual(ns('mid'), { first: null, count: 5 });
  assert.deepEqual(ns('high'), { first: null, count: null });
});

test('CNT-016 ⑦: 다음 문장 잇기 후보 — 문단·문서의 마지막 문장 제외', () => {
  const firsts = quizCandidates('next_sentence', 'mid', ctx).map((x) => x[0]);
  assert.ok(!firsts.includes('a3') && !firsts.includes('b5'));
  assert.equal(firsts.length, 8);
  assert.deepEqual(quizCandidates('next_sentence', 'mid', ctx)[0], ['a0', 'a1']);
});

test('CNT-017: 지정 수·유형 배분대로 생성, 같은 유형 안 대상 중복 없음', () => {
  const r = generateQuiz({ types: ['dictation', 'next_sentence', 'word_order'], count: 7, difficulty: 'mid', seed: 3 }, ctx);
  assert.equal(r.ok, true);
  const by = (t) => r.items.filter((x) => x.quiz_type === t);
  assert.deepEqual([by('dictation').length, by('next_sentence').length, by('word_order').length], [3, 2, 2]);
  for (const t of ['dictation', 'next_sentence']) assert.equal(new Set(by(t).map((x) => x.sentence_ids.join())).size, by(t).length);
  assert.ok(r.items.every((x) => x.source === 'auto' && x.difficulty === 'mid'));
});

test('CNT-017 ②: 대상 부족 시 최대 문제 수 안내(E-QIZ-001)', () => {
  const r = generateQuiz({ types: ['sentence_order'], count: 5, difficulty: 'high', seed: 1 }, ctx);
  assert.deepEqual(r, { ok: false, max: 3 });
  const r2 = generateQuiz({ types: ['dictation', 'sentence_order'], count: 20, difficulty: 'high', seed: 1 }, ctx);
  assert.deepEqual(r2, { ok: false, max: 7 }); // 균등 배분 4+3까지
  assert.equal(generateQuiz({ types: ['sentence_order'], count: 1, difficulty: 'high' }, { docSentences, targetIds: ['a0'] }).ok, false);
});

test('CNT-017 ③: 100문항 생성 ≤ 2초', () => {
  const many = Array.from({ length: 120 }, (_, i) => ({ id: `s${i}`, text: [...P1, ...P2][i % 10], paragraph_id: `p${Math.floor(i / 10)}` }));
  const t0 = performance.now();
  const r = generateQuiz({ types: ['blank', 'word_order', 'dictation', 'sentence_order', 'next_sentence'], count: 100, difficulty: 'low', seed: 1 },
    { docSentences: many, targetIds: many.map((s) => s.id) });
  assert.equal(r.ok, true);
  assert.equal(r.items.length, 100);
  assert.ok(performance.now() - t0 < 2000);
});

test('CNT-016: 채점 — 빈칸·단어 배열·문장 순서(완전 일치)·받아쓰기·다음 문장(일치율 ≥ 80)', () => {
  const rand = seededRandom(5);
  const blank = { ...buildQuizItem('blank', ['a1'], 'mid', ctx, rand), payload: { blanks: [{ s: 2, e: 2 }, { s: 4, e: 4 }], form: 'scatter' } };
  assert.equal(gradeQuizItem(blank, ['conceived', 'liberty'], text).correct, true);
  assert.equal(gradeQuizItem(blank, ['conceived', 'freedom'], text).correct, false);
  assert.equal(gradeQuizItem(blank, ['conceived', 'freedom'], text).rate, 50);

  const wo = buildQuizItem('word_order', ['a2'], 'low', ctx, rand);
  const words = sentenceWords(P1[2]);
  const right = words.map((w) => wo.payload.order.findIndex((o, k) => words[o] === w && true));
  // 정답 배치: 원래 단어 순서대로 칩 번호를 고른다
  const pick = []; const usedK = new Set();
  for (const w of words) { const k = wo.payload.order.findIndex((o, kk) => words[o] === w && !usedK.has(kk)); usedK.add(k); pick.push(k); }
  assert.ok(right.length === words.length);
  assert.equal(gradeQuizItem(wo, pick, text).correct, true);
  assert.equal(gradeQuizItem(wo, [...pick].reverse(), text).correct, false);
  assert.equal(gradeQuizItem(wo, pick.slice(1), text).correct, false);
  assert.ok(wo.payload.order.some((o, i) => o !== i), '섞여 있어야 함');

  const so = buildQuizItem('sentence_order', ['b0', 'b1', 'b2'], 'low', ctx, rand);
  const inv = [0, 1, 2].map((i) => so.payload.order.indexOf(i));
  assert.equal(gradeQuizItem(so, inv, text).correct, true);
  assert.equal(gradeQuizItem(so, [...inv].reverse(), text).correct, false);

  const dic = buildQuizItem('dictation', ['a1'], 'mid', ctx, rand);
  assert.equal(gradeQuizItem(dic, 'it was conceived in liberty', text).correct, true);
  assert.equal(gradeQuizItem(dic, 'it was conceived', text).correct, false);

  const nsw = buildQuizItem('next_sentence', ['a1', 'a2'], 'mid', ctx, rand, { answerMode: 'write' });
  assert.equal(gradeQuizItem(nsw, 'All men are created equal', text).correct, true);
  const nss = buildQuizItem('next_sentence', ['a0', 'a1'], 'mid', ctx, rand, { answerMode: 'speak' });
  assert.equal(nss.answer_mode, 'speak');
  assert.equal(gradeQuizItem(nss, 'um it was conceived in liberty', text).correct, true);
  assert.equal(nss.answer, P1[1]);
});

test('shuffleOrder: 원래 순서와 다름, 같은 단어만 있으면 그대로', () => {
  for (let i = 0; i < 20; i++) {
    const o = shuffleOrder(['a', 'b', 'c'], seededRandom(i));
    assert.notDeepEqual(o.map((k) => ['a', 'b', 'c'][k]), ['a', 'b', 'c']);
  }
  assert.deepEqual(shuffleOrder(['x', 'x'], seededRandom(1)), [0, 1]);
});

test('CNT-017 ④: 재생성 — ID·유형 유지, 다른 대상 우선', () => {
  const item = buildQuizItem('dictation', ['a0'], 'mid', ctx, seededRandom(1));
  const re = regenerateQuizItem(item, ctx, [['a0']]);
  assert.equal(re.id, item.id);
  assert.equal(re.quiz_type, 'dictation');
  assert.notDeepEqual(re.sentence_ids, ['a0']);
});

test('CNT-018: 문항 500개 제한, 검증, 편집본 ID 연결, 콘텐츠 문장 포함', () => {
  const comp = newComposition({ packageId: 'p', type: 'quiz', name: '퀴즈' });
  assert.deepEqual(validateComposition(comp).map((p) => p.key), ['editor.err.noQuiz']);
  const item = buildQuizItem('dictation', ['a1'], 'mid', ctx, seededRandom(1));
  assert.equal(addQuizItems(comp, Array.from({ length: 499 }, () => ({ ...item }))), 499);
  assert.equal(addQuizItems(comp, [item, item]), 1);
  assert.equal(comp.quizzes.length, QUIZ_LIMITS.perContent);
  assert.deepEqual(validateComposition(comp), []);
  comp.quizzes = [item];
  const d = draftFrom(comp);
  assert.notEqual(d.quizzes[0].id, item.id);
  assert.equal(d.quizzes[0].source_quiz_id, item.id);
  assert.deepEqual(contentSentenceIds(comp, new Map([['a1', 1]])), ['a1']);
});

test('CNT-016 ②③: 뜻·단어 맞히기 문항 생성·채점(단어장 단어)', async () => {
  const { generateQuiz, gradeQuizItem, quizAnswer, quizTarget, wordClue, regenerateQuizItem, QUIZ_RULES: R } = await import('../src/learning/index.js');
  const V = (id, lemma, ko) => ({ id, lemma, display: lemma, phonetic: '', senses: [{ pos: 'verb', ko, en: '', examples: [] }], created_at: '2026-12-01T00:00:00Z' });
  const vocab = [V('a', 'endure', '견디다, 오래가다'), V('b', 'nation', '국가'), V('c', 'liberty', '자유'), V('d', 'equal', '평등한'), V('e', 'bring forth', '낳다'), { ...V('f', 'blank', ''), senses: [] }];
  const ctx = { docSentences: [{ id: 's1', text: 'A b c.' }], targetIds: ['s1'], vocab, vocabPool: vocab };
  const r = generateQuiz({ types: ['meaning', 'word'], count: 10, difficulty: 'low', seed: 3 }, ctx);
  assert.equal(r.ok, true);
  assert.equal(r.items.length, 10);
  const m = r.items.filter((q) => q.quiz_type === 'meaning');
  assert.equal(m.length, 5);
  assert.ok(m.every((q) => q.payload.format === 'choice' && new Set(q.payload.choices).size === 4 && q.sentence_ids.length === 0));
  const w = r.items.filter((q) => q.quiz_type === 'word');
  assert.ok(w.every((q) => q.payload.clue === 'first'));
  // 뜻 없는 단어(f)는 후보가 아니다 → 6개 요청 시 E-QIZ-001
  assert.deepEqual(generateQuiz({ types: ['word'], count: 6, difficulty: 'mid', seed: 1 }, ctx), { ok: false, max: 5 });
  const qe = generateQuiz({ types: ['meaning'], count: 5, difficulty: 'mid', seed: 1 }, ctx).items.find((q) => q.payload.term === 'endure');
  assert.equal(qe.payload.format, 'input');
  assert.equal(quizAnswer(qe, () => ''), '견디다, 오래가다');
  // 서술형: 품사 일치 + 뜻 유사도 90% 이상(사용자 요구)
  assert.deepEqual(qe.payload.senses, [{ pos: 'verb', meanings: ['견디다, 오래가다', '견디다', '오래가다'] }]);
  assert.equal(gradeQuizItem(qe, { pos: 'verb', text: '오래 가다' }, () => '').correct, true);
  assert.equal(gradeQuizItem(qe, { pos: 'noun', text: '오래 가다' }, () => '').correct, false, '품사가 틀리면 오답');
  assert.equal(gradeQuizItem(qe, '오래 가다', () => '').correct, false, '품사를 고르지 않으면 오답');
  const g1 = gradeQuizItem(qe, { pos: 'verb', text: '견디어' }, () => '');
  assert.equal(g1.correct, false);
  assert.ok(g1.rate > 50 && g1.rate < 90, String(g1.rate));
  assert.equal(gradeQuizItem(qe, { pos: 'verb', text: '견디는' }, () => '').correct, true, '어미 차이(-다/-는)는 같은 뜻');
  const qw = generateQuiz({ types: ['word'], count: 5, difficulty: 'low', seed: 1 }, ctx).items.find((q) => q.payload.term === 'bring forth');
  assert.equal(gradeQuizItem(qw, ' Bring  Forth ', () => '').correct, true);
  assert.deepEqual(wordClue(qw), { first: 'b', lengths: [5, 5] });
  assert.deepEqual(wordClue({ payload: { term: 'nation', clue: 'none' } }), { first: null, lengths: null });
  assert.deepEqual(quizTarget(qw), ['vocab:e']);
  const re = regenerateQuizItem(qw, ctx, [quizTarget(qw)]);
  assert.equal(re.id, qw.id);
  assert.notEqual(re.payload.vocabulary_id, 'e');
  assert.equal(R.meaning.high, 'input');
});
