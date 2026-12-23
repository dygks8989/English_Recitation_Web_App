import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chunkSentence, planAuto, autoSteps, autoStepCount, autoCompositions, balancedCuts, countWords, validateComposition, AUTO_LIMITS } from '../src/learning/index.js';

// 시험 문서: n단어 문장을 만든다(단어 = w).
let seq = 0;
const sent = (n, gap = 0) => ({ id: `s${++seq}`, text: Array(n).fill('w').join(' ') + '.', gap_before: gap });
const para = (...sents) => ({ kind: 'para', id: `p${++seq}`, sentences: sents });
const ch = (level, number, title = '') => ({ kind: 'chapter', id: `c${++seq}`, level, number, title });
const label = (k, p) => (p?.n ? `${k}#${p.n}` : k);
const wordsOf = (big) => big.groups.map((g) => g.words);

test('countWords: 축약형·하이픈은 한 단어', () => {
  assert.equal(countWords("I'm a well-known man, 3 times."), 6);
  assert.equal(countWords(''), 0);
});

test('balancedCuts: 누적 합이 목표에 가장 가까운 경계', () => {
  assert.deepEqual(balancedCuts([10, 10, 10, 10], 2), [2]);
  assert.deepEqual(balancedCuts([30, 5, 5, 20], 2), [1]);
  assert.deepEqual(balancedCuts([1, 1, 1], 5), [1, 2], '항목 수보다 많이 나누지 않는다');
  assert.deepEqual(balancedCuts([10, 10, 10, 10], 2, new Set([1, 3])), [1]);
});

test('CNT-020 ①: 장 = 큰 묶음, 문단 = 작은 묶음, 장 앞 본문은 따로, 문장 앞 간격도 나눔', () => {
  const items = [
    para(sent(50)),
    ch(1, '1장', 'Grace'), para(sent(60), sent(60)), para(sent(50), sent(45, 1)),
    ch(1, '2장'), para(sent(100)),
  ];
  const plan = planAuto(items);
  assert.equal(plan.length, 3);
  assert.equal(plan[0].chapter, null);
  assert.deepEqual(wordsOf(plan[1]), [120, 50, 45]);
  assert.deepEqual(wordsOf(plan[2]), [100]);
  assert.equal(plan[1].parts, 1);
});

test('CNT-020 ①: 160단어 넘는 문단은 ⌈단어 ÷ 160⌉개로 문장 경계에서 고르게', () => {
  const plan = planAuto([ch(1, '1'), para(sent(60), sent(60), sent(60), sent(60), sent(60))]); // 300 → 2개
  assert.deepEqual(wordsOf(plan[0]), [120, 180]);
  const p2 = planAuto([ch(1, '1'), para(...Array(10).fill(0).map(() => sent(40)))]); // 400 → 3개
  assert.equal(p2[0].groups.length, 3);
  assert.ok(wordsOf(p2[0]).every((w) => w >= 120 && w <= 160), JSON.stringify(wordsOf(p2[0])));
  const one = planAuto([ch(1, '1'), para(sent(200))]);
  assert.deepEqual(wordsOf(one[0]), [200], '한 문장은 나누지 않는다');
});

test('CNT-020 ①: 40단어 미만은 같은 장·절 안에서 160 한도 내로 다음(없으면 앞)과 합침', () => {
  const items = [ch(1, '1'), para(sent(10)), para(sent(15)), para(sent(100)), para(sent(150)), para(sent(20))];
  // 10+15 → 25(<40) → +100 = 125, 150은 그대로, 20은 뒤가 없고 앞(150)과 합치면 170 > 160이라 그대로
  assert.deepEqual(wordsOf(planAuto(items)[0]), [125, 150, 20]);
  const items2 = [ch(1, '1'), para(sent(100)), para(sent(20))];
  assert.deepEqual(wordsOf(planAuto(items2)[0]), [120], '뒤가 없으면 앞과 합친다');
  const items3 = [ch(1, '1'), para(sent(20)), ch(2, '1.1'), para(sent(20))];
  assert.deepEqual(wordsOf(planAuto(items3)[0]), [20, 20], '다른 절과는 합치지 않는다');
});

test('CNT-020 ①: 큰 묶음 1,000단어 초과 → 작은 묶음 경계에서 고르게, 크게 어긋나면 문장 경계', () => {
  const items = [ch(1, '3장', 'Faith'), ...Array(12).fill(0).map(() => para(sent(50), sent(50)))]; // 1,200 → 2개(600씩)
  const plan = planAuto(items);
  assert.equal(plan.length, 2);
  assert.deepEqual(plan.map((p) => [p.part, p.parts, p.words]), [[1, 2, 600], [2, 2, 600]]);
  assert.ok(plan.every((p) => p.groups.every((g) => g.words === 100)), '작은 묶음은 나뉘지 않음');
  // 작은 묶음 경계가 목표(550)에서 25% 넘게 벗어나면 문장 경계에서 자른다: 묶음 [150, 950(문장 19개 × 50)] → 문장 단위
  const items2 = [ch(1, '1'), para(sent(150)), para(...Array(19).fill(0).map(() => sent(50)))];
  const plan2 = planAuto(items2, { smallMax: 300 });
  assert.equal(plan2.length, 2);
  assert.ok(Math.abs(plan2[0].words - 550) <= 50, String(plan2[0].words));
});

test('CNT-020 ①: 작은 묶음 12개 초과 → 큰 묶음당 작은 묶음 12개 이하가 되게 큰 묶음을 더 나눈다', () => {
  const items = [ch(1, '1'), ...Array(20).fill(0).map(() => para(sent(45)))]; // 900단어, 묶음 20개
  const plan = planAuto(items);
  assert.equal(plan.length, 2);
  assert.ok(plan.every((p) => p.groups.length <= AUTO_LIMITS.groupMax && autoStepCount(p.groups.length) <= 200));
});

test('CNT-020 ②: 단계 = 3 + 9 × 작은 묶음 수, 묶음마다 [한 문장씩 듣기 → 해석 → 따라 말하기 → 해석 보고 쓰기 → 듣고 쓰기 → 말하기] → 묶음 듣기·쓰기·말하기 → 큰 묶음', () => {
  const items = [ch(1, '1장', 'Gal'), para(sent(50), sent(50)), para(sent(60))];
  const [big] = planAuto(items);
  const steps = autoSteps(big, { label, rate: 0.9 });
  assert.equal(steps.length, autoStepCount(2));
  assert.equal(autoStepCount(10), 93);
  assert.ok(autoStepCount(AUTO_LIMITS.groupMax) <= 200);
  const group = ['see_listen', 'see_listen', 'see_repeat', 'write_recite', 'write_recite', 'range_recite', 'see_listen', 'write_recite', 'range_recite'];
  assert.deepEqual(steps.map((s) => s.step_type), [...group, ...group, 'see_listen', 'write_recite', 'range_recite']);
  const [g1, g2] = big.groups.map((g) => g.sentenceIds);
  const all = [...g1, ...g2];
  assert.ok(steps.slice(0, 9).every((s) => JSON.stringify(s.sentence_ids) === JSON.stringify(g1)));
  assert.ok(steps.slice(9, 18).every((s) => JSON.stringify(s.sentence_ids) === JSON.stringify(g2)));
  assert.ok(steps.slice(18).every((s) => JSON.stringify(s.sentence_ids) === JSON.stringify(all)));
  // 문장 순환: 묶음마다 앞 6단계가 같은 cycle 이름, 묶음 단계·큰 묶음 단계는 순환 없음
  assert.deepEqual(steps.map((s) => s.settings.cycle), [...Array(6).fill('g1'), null, null, null, ...Array(6).fill('g2'), null, null, null, null, null, null]);
  // 문장 듣기(해석 보기) → 끊어 읽기 해석 → 따라 말하기 2회(두 번 다 원문 보며, v0.30.0) → 해석 보고 쓰기 → 듣고 안 보고 쓰기(v0.48.0) → 말하기
  assert.deepEqual([steps[0].settings.unit, steps[0].settings.translate, steps[0].settings.chunks], ['sentence', true, false]);
  assert.deepEqual([steps[1].settings.unit, steps[1].settings.chunks], ['sentence', true]);
  const f = steps[2].settings;
  assert.deepEqual([f.unit, f.listenFirst, f.unitRepeat, f.hideLast, f.translate, f.rate], ['sentence', false, 2, false, true, 0.9]);
  assert.deepEqual([steps[3].settings.unit, steps[3].settings.translate, steps[3].settings.hints.autoPlay, steps[3].settings.preview], ['sentence', true, false, false]);
  assert.deepEqual([steps[4].settings.unit, steps[4].settings.translate, steps[4].settings.hints.autoPlay, steps[4].settings.preview], ['sentence', false, true, false]);
  assert.deepEqual([steps[5].settings.unit, steps[5].settings.record], ['sentence', true]);
  // 묶음 보며 듣기 → 숨기고 듣기, 묶음 쓰기·말하기
  assert.deepEqual([steps[6].settings.unit, steps[6].settings.unitRepeat, steps[6].settings.hideLast], ['bundle', 2, true]);
  assert.deepEqual([steps[7].settings.unit, steps[7].settings.preview, steps[8].settings.unit], ['bundle', false, 'bundle']);
  // 쓰기·말하기: 원문 숨김, 자동 1회 재생, 80%, 넘어가기 허용
  for (const s of steps.filter((x) => x.step_type === 'write_recite' || x.step_type === 'range_recite')) {
    assert.equal(s.settings.showText, false);
    assert.equal(s.settings.hints.autoPlay, !s.settings.translate); // 해석 보고 쓰기만 자동 재생 없음
    assert.equal(s.settings.passRate, 80);
    assert.equal(s.settings.allowSkip, true);
  }
  assert.equal(steps[2].name, 'auto.step.follow#1');
  const single = autoSteps(planAuto([ch(1, '1'), para(sent(50))])[0], { label });
  assert.equal(single[2].name, 'auto.step.followOne', '묶음이 하나면 번호 없음');
  assert.equal(single.length, autoStepCount(1));
  assert.deepEqual(single.map((s) => s.step_type), group, '같은 범위의 전체 단계는 뺀다');
});

test('CNT-020: 끊어 읽기 구절 나누기', () => {
  assert.deepEqual(chunkSentence('But the Advocate, the Holy Spirit, whom the Father will send in my name, will teach you all things.'),
    ['But the Advocate, the Holy Spirit,', 'whom the Father will send in my name,', 'will teach you all things.']);
  // v0.30.0 재검토: 긴 주어 뒤 술어에서, 여러 낱말 접속사 앞에서 끊고, 쉼표 목록·맨 앞 한 낱말·one of 사이는 끊지 않는다.
  const cases = {
    'The man who is standing next to the window is my uncle from Canada.': ['The man who is standing next to the window', 'is my uncle from Canada.'],
    'I think that the book you lent me last week is one of the most interesting stories I have ever read.': ['I think that the book you lent me last week', 'is one of the most interesting stories I have ever read.'],
    'She said that she would call me as soon as she arrived at the airport in New York.': ['She said that she would call me', 'as soon as she arrived at the airport in New York.'],
    'Learning a new language takes time, patience, and a lot of practice.': ['Learning a new language takes time, patience, and a lot of practice.'],
    'But, in a larger sense, we can not dedicate, we can not consecrate, we can not hallow this ground.': ['But, in a larger sense,', 'we can not dedicate,', 'we can not consecrate,', 'we can not hallow this ground.'],
  };
  for (const [sent, want] of Object.entries(cases)) assert.deepEqual(chunkSentence(sent), want, sent);
  // 관계사가 이어 나와도 2단어 조각("which they")을 만들지 않고, 관계사로 시작하는 조각은 뒤 절에 붙는다.
  assert.deepEqual(chunkSentence('It is for us the living, rather, to be dedicated here to the unfinished work which they who fought here have thus far so nobly advanced.'),
    ['It is for us the living, rather,', 'to be dedicated here to the unfinished work', 'which they who fought here have thus far so nobly advanced.']);
  // 절 단위(너무 잘게 쪼개지 않음): 4단어 미만 조각은 붙이고, 12단어 넘는 절은 둘로
  const long = 'Four score and seven years ago our fathers brought forth on this continent, a new nation, conceived in Liberty, and dedicated to the proposition that all men are created equal.';
  const lc = chunkSentence(long);
  assert.ok(lc.length >= 2 && lc.length <= 5, lc.join(' / '));
  assert.ok(lc.every((x) => x.split(' ').length >= 4 && x.split(' ').length <= 12), lc.join(' / '));
  assert.deepEqual(chunkSentence('I love you.'), ['I love you.']);
  assert.deepEqual(chunkSentence(''), []);
  // 관사·소유격 바로 뒤에서는 끊지 않고, 이어 붙이면 원문 그대로
  const s = 'Four score and seven years ago our fathers brought forth on this continent, a new nation, conceived in Liberty.';
  const c = chunkSentence(s);
  assert.equal(c.join(' '), s);
  assert.ok(c.every((x) => !/\b(our|the|a)$/.test(x)), c.join(' / '));
});

test('CNT-020: 콘텐츠 이름·완료 상태·검증 통과·묶음 정보', () => {
  const items = [para(sent(30)), ch(1, '3장', 'Faith'), ...Array(12).fill(0).map(() => para(sent(50), sent(50)))];
  const comps = autoCompositions(planAuto(items), { packageId: 'pk', fallbackName: 'Galatians', batch: 'b1', label });
  assert.deepEqual(comps.map((c) => c.content.name), ['Galatians', '3장 Faith (1/2)', '3장 Faith (2/2)']);
  assert.ok(comps.every((c) => c.content.status === 'done' && validateComposition(c).length === 0));
  assert.deepEqual(comps.map((c) => c.content.auto), [0, 1, 2].map((index) => ({ batch: 'b1', index, total: 3 })));
});

test('CNT-020 ③: 1,000문장 문서 계획 + 구성 ≤ 2초', () => {
  const items = [];
  for (let c = 0; c < 10; c++) { items.push(ch(1, String(c + 1))); for (let p = 0; p < 25; p++) items.push(para(sent(12), sent(20), sent(8), sent(25))); }
  const t0 = performance.now();
  const plan = planAuto(items);
  const comps = autoCompositions(plan, { packageId: 'pk', fallbackName: 'x', batch: 'b', label });
  const ms = performance.now() - t0;
  // 목록(최근 수정 순)에 문서 순서로 보이도록 시각이 앞 콘텐츠일수록 늦어야 한다(생성 중 시계가 넘어가도).
  assert.ok(comps.every((c, i) => i === 0 || c.content.updated_at < comps[i - 1].content.updated_at));
  assert.equal(comps.reduce((n, c) => n + new Set(c.steps.flatMap((s) => s.sentence_ids)).size, 0), 1000);
  assert.ok(ms < 2000, `${ms}ms`);
});

test('STA-009: 평가 단위 묶음(작은·큰)과 묶음별 이력', async () => {
  const { evalGroups, groupUnits, EvalSession, buildHistoryRecords, defaultSettings } = await import('../src/learning/index.js');
  const a = sent(100), b = sent(100), c = sent(30), d = sent(90);
  const items = [ch(1, '1'), para(a, b), para(c), ch(1, '2'), para(d)];
  const ids = [a, b, c, d].map((s) => s.id);
  assert.equal(evalGroups(items, ids, 'sentence'), undefined);
  // 작은 묶음: 자동 생성과 같은 규칙(200단어 문단은 둘로 나뉨), 모든 문장을 문서 순으로 덮는다
  const small = evalGroups(items, ids, 'small');
  assert.deepEqual(small.flat(), ids);
  assert.ok(small.length >= 3);
  assert.deepEqual(evalGroups(items, ids, 'big'), [[a.id, b.id, c.id], [d.id]]);
  // 범위로 거른다(2장만)
  assert.deepEqual(evalGroups(items, [d.id], 'big'), [[d.id]]);
  const sentences = [a, b, c, d].map((s) => ({ id: s.id, text: s.text }));
  assert.deepEqual(groupUnits([[a.id, b.id, c.id], [d.id]], sentences), [[0, 1, 2], [3]]);
  const step = { id: null, content_id: null, step_type: 'write_recite', settings: { ...defaultSettings('write_recite'), unit: 'bundle', passRate: 0 }, groups: [[a.id, b.id, c.id], [d.id]] };
  const s = new EvalSession({ kind: 'write', step, sentences });
  assert.equal(s.state.units, 2);
  const recs = buildHistoryRecords({ content: { id: null, name: 'x' }, step, sentences, startedAt: '2026-01-01T00:00:00Z', endedAt: '2026-01-01T00:01:00Z',
    activeSeconds: 64, round: 1, peekCount: 0, recordings: [], attempts: [] });
  assert.deepEqual(recs.map((r) => r.target_ids.length), [3, 1]);
  assert.equal(recs.reduce((n, r) => n + r.active_seconds, 0), 64);
  assert.equal(recs[0].active_seconds, 46); // 230 : 90 단어 비율 → 64 × 230/320
});
