import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  STEP_TYPES, defaultSettings, normalizeSettings, newComposition, newStep, addStep, moveItem, duplicateStep, splitStep,
  rangeIds, contentSentenceIds, validateComposition, hasDuplicateName, draftFrom, duplicateComposition, formatRanges,
  CONTENT_LIMITS, StepRunner, ActivityClock, buildHistoryRecords, IDLE_LIMIT_MS,
} from '../src/learning/index.js';

const comp = () => newComposition({ packageId: 'p1', type: 'recitation', name: '암송' });
const ids = (n) => Array.from({ length: n }, (_, i) => `s${i}`);

test('CNT-008: 단계 유형 9종, 모두 실행 가능', () => {
  assert.equal(STEP_TYPES.length, 9);
  assert.deepEqual(STEP_TYPES.map((x) => x.no), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(STEP_TYPES.filter((x) => x.runnable).map((x) => x.no), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(defaultSettings('listen_only').showText, false);
  assert.equal(defaultSettings('see_listen').unit, 'bundle');
  assert.equal(defaultSettings('first_word').hints.firstWord, true);
  assert.equal(defaultSettings('see_repeat').passRate, 80);
});

test('CNT-009: 조건값 범위 보정', () => {
  const s = normalizeSettings('see_repeat', { repeat: 150, rate: 0.1, gapMs: 9999, waitFactor: 5, passRate: -3, unit: 'x', blanks: { count: 0 } });
  assert.equal(s.repeat, 99);
  assert.equal(s.rate, 0.5);
  assert.equal(s.gapMs, 3000);
  assert.equal(s.waitFactor, 3.0);
  assert.equal(s.passRate, 0);
  assert.equal(s.unit, 'sentence');
  assert.equal(s.blanks.count, 1);
  assert.equal(normalizeSettings('see_repeat', { repeat: 0 }).repeat, 0, '0 = 무한');
});

test('CNT-006: 추가 순서 = 단계 번호, 단계 한도(200) 제한', () => {
  const c = comp();
  for (let i = 0; i < CONTENT_LIMITS.steps; i++) assert.equal(addStep(c, newStep('see_listen', [`s${i}`])), true);
  assert.equal(addStep(c, newStep('see_listen')), false);
  assert.equal(c.steps.length, CONTENT_LIMITS.steps);
  assert.equal(c.steps[2].sentence_ids[0], 's2');
});

test('CNT-006: 순서 변경·복제', () => {
  const c = comp();
  ['see_listen', 'see_repeat', 'listen_repeat'].forEach((t) => addStep(c, newStep(t)));
  assert.equal(moveItem(c.steps, 0, 1), true);
  assert.deepEqual(c.steps.map((s) => s.step_type), ['see_repeat', 'see_listen', 'listen_repeat']);
  assert.equal(moveItem(c.steps, 0, -1), false);
  moveItem(c.steps, 2, 0);
  assert.deepEqual(c.steps.map((s) => s.step_type), ['listen_repeat', 'see_repeat', 'see_listen']);
  const copy = duplicateStep(c, 0);
  assert.notEqual(copy.id, c.steps[0].id);
  assert.equal(c.steps[1], copy);
  assert.equal(c.steps.length, 4);
});

test('CNT-007: n문장씩 자동 분할 = ⌈m/n⌉ 단계', () => {
  const c = comp();
  addStep(c, newStep('see_listen', ['a']));
  addStep(c, newStep('see_repeat', ids(7)));
  addStep(c, newStep('see_listen', ['z']));
  assert.equal(splitStep(c, 1, 3), 3);
  assert.deepEqual(c.steps.map((s) => s.sentence_ids.length), [1, 3, 3, 1, 1]);
  assert.ok(c.steps.slice(1, 4).every((s) => s.step_type === 'see_repeat'));
  assert.equal(splitStep(c, 1, 21), 0);
  assert.equal(splitStep(c, 1, 0), 0);
});

test('CNT-007: 범위 지정과 콘텐츠 문장 자동 포함(문서 순서, 중복 제거)', () => {
  const doc = ids(10);
  assert.deepEqual(rangeIds(doc, 5, 2), ['s2', 's3', 's4', 's5']);
  const c = comp();
  addStep(c, newStep('see_listen', ['s5', 's1'], 'individual'));
  addStep(c, newStep('see_listen', rangeIds(doc, 0, 2), 'range'));
  const order = new Map(doc.map((id, i) => [id, i]));
  assert.deepEqual(contentSentenceIds(c, order), ['s0', 's1', 's2', 's5']);
});

test('CNT-011: 검증 — 단계 0개, 대상 없는 단계, 이름 없음', () => {
  const c = comp();
  assert.deepEqual(validateComposition(c).map((p) => p.key), ['editor.err.noStep']);
  const empty = newStep('see_listen');
  addStep(c, newStep('see_listen', ['s1']));
  addStep(c, empty);
  assert.deepEqual(validateComposition(c), [{ key: 'editor.err.emptyStep', stepId: empty.id }]);
  empty.sentence_ids.push('s2');
  c.content.name = '  ';
  assert.deepEqual(validateComposition(c).map((p) => p.key), ['editor.err.name']);
  c.content.name = 'ok';
  assert.deepEqual(validateComposition(c), []);
});

test('CNT-010: 같은 패키지 중복 이름 경고(자기 편집본·완료본 제외)', () => {
  const a = comp().content;
  const b = { ...comp().content, name: ' 암송 ' };
  assert.equal(hasDuplicateName(a, [a, b]), true);
  const draft = { ...a, id: 'd', draft_of: a.id };
  assert.equal(hasDuplicateName(draft, [a]), false);
  assert.equal(hasDuplicateName(a, [draft]), false);
});

test('CNT-012/013: 편집본은 원래 단계 ID를 기억하고, 복제본은 새 ID·사본 이름·진도 없음', () => {
  const c = comp();
  addStep(c, newStep('see_listen', ['s1']));
  c.content.status = 'done';
  c.content.progress = { step_index: 0 };
  const d = draftFrom(c);
  assert.equal(d.content.draft_of, c.content.id);
  assert.equal(d.content.status, 'draft');
  assert.equal(d.steps[0].source_step_id, c.steps[0].id);
  assert.notEqual(d.steps[0].id, c.steps[0].id);
  d.steps[0].sentence_ids.push('s2');
  assert.deepEqual(c.steps[0].sentence_ids, ['s1'], '완료본 불변');
  const x = duplicateComposition(c, ' (사본)');
  assert.equal(x.content.name, '암송 (사본)');
  assert.notEqual(x.content.id, c.content.id);
  assert.equal(x.content.progress, null);
  assert.deepEqual(x.steps[0].sentence_ids, ['s1']);
  assert.equal(duplicateComposition({ ...c, content: { ...c.content, name: 'x'.repeat(100) } }, ' (사본)').content.name.length, 100);
});

test('문장 범위 표기', () => {
  assert.equal(formatRanges([0, 1, 2, 4, 6, 7]), '1–3, 5, 7–8');
  assert.equal(formatRanges([]), '');
});

// ---------- 실행기 ----------

/** 가짜 시계: speak는 문장 길이(글자 × 10ms)만큼, sleep은 지정 시간만큼 시계를 앞당긴다. */
function harness(opts = {}) {
  let t = 0;
  const log = [];
  const states = [];
  const recs = [];
  const runner = new StepRunner({
    now: () => t,
    sleep: async (ms) => { t += ms; await null; },
    speak: (text) => { log.push(`speak:${text}@${t}`); t += text.length * 10; return { done: Promise.resolve(), cancel() {} }; },
    onState: (s) => states.push(s),
    recorder: opts.recorder,
    onRecording: (blob, sids) => recs.push(sids),
    onDone: () => log.push('done'),
  });
  return { runner, log, states, recs, time: () => t };
}
const settle = () => new Promise((r) => setTimeout(r, 0));
const S = [{ id: 'a', text: 'x'.repeat(100) }, { id: 'b', text: 'y'.repeat(200) }];

test('LRN-001: 보며 듣기 — 문장 연속 재생, 간격 적용, 완료', async () => {
  const h = harness();
  h.runner.load({ step_type: 'see_listen', settings: normalizeSettings('see_listen', { gapMs: 300, repeat: 2 }) }, S);
  h.runner.start();
  await settle();
  assert.deepEqual(h.log, ['speak:' + S[0].text + '@0', 'speak:' + S[1].text + '@1300', 'speak:' + S[0].text + '@3600', 'speak:' + S[1].text + '@4900', 'done']);
  assert.ok(!h.states.some((s) => s.phase === 'waiting'));
});

test('LRN-002: 따라 읽기 대기 = 음성 길이 × 배수, 남은 시간 표시, 자동 진행', async () => {
  const h = harness();
  h.runner.load({ step_type: 'see_repeat', settings: normalizeSettings('see_repeat', { gapMs: 0, waitFactor: 1.5 }) }, S);
  h.runner.start();
  await settle();
  const waits = h.states.filter((s) => s.phase === 'waiting');
  assert.equal(waits[0].waitMs, 1500);
  assert.equal(waits[0].voiceMs, 1000);
  assert.ok(waits.some((s) => s.remainingMs === 1500) && waits.some((s) => s.remainingMs === 100), '100ms 간격으로 남은 시간 알림');
  // 문장 a: 0~1000 재생, 1000~2500 대기 → 문장 b는 2500에 시작
  assert.equal(h.log[1], 'speak:' + S[1].text + '@2500');
  assert.equal(h.time(), 2500 + 2000 + 3000);
  assert.equal(h.log.at(-1), 'done');
});

test('LRN-004: 듣고 따라 읽기는 대기 후 ready에서 멈추고 next()로 진행', async () => {
  const h = harness();
  h.runner.load({ step_type: 'listen_repeat', settings: normalizeSettings('listen_repeat', { gapMs: 0 }) }, S);
  h.runner.start();
  await settle();
  assert.equal(h.runner.state.phase, 'ready');
  assert.equal(h.log.length, 1);
  h.runner.next();
  await settle();
  assert.equal(h.runner.state.phase, 'ready');
  assert.equal(h.runner.state.unit, 1);
  h.runner.next();
  assert.equal(h.runner.state.phase, 'done');
});

test('CNT-009: 먼저 듣기 + 단위 반복 2회 + 마지막 회차 숨김 — 문장마다 듣기 → 따라 읽기(보임) → 따라 읽기(숨김)', async () => {
  const h = harness();
  h.runner.load({ step_type: 'see_repeat', settings: normalizeSettings('see_repeat', { gapMs: 0, waitFactor: 1, listenFirst: true, unitRepeat: 2, hideLast: true }) }, S);
  h.runner.start();
  await settle();
  // 문장 a(1000ms): 듣기 0, 따라 1 재생 1000 → 대기 2000~3000, 따라 2 재생 3000 → 대기 4000~5000 → 문장 b 5000
  assert.deepEqual(h.log.slice(0, 4), ['speak:' + S[0].text + '@0', 'speak:' + S[0].text + '@1000', 'speak:' + S[0].text + '@3000', 'speak:' + S[1].text + '@5000']);
  const playA = h.states.filter((s) => s.phase === 'playing' && s.sentence === 0);
  assert.deepEqual(playA.map((s) => [s.pass, s.hidden]), [[0, false], [1, false], [2, true]]);
  assert.equal(h.states.filter((s, i) => s.phase === 'waiting' && s.sentence === 0 && h.states[i - 1]?.phase !== 'waiting').length, 2, '먼저 듣기는 대기 없음');
  assert.equal(h.runner.state.phase, 'done');
  assert.equal(h.runner.state.hidden, false);
});

test('CNT-009: 듣기 유형 단위 반복 2회 + 마지막 숨김 — 묶음 보며 듣기 → 안 보고 듣기', async () => {
  const h = harness();
  h.runner.load({ step_type: 'see_listen', settings: normalizeSettings('see_listen', { gapMs: 0, unitRepeat: 2, hideLast: true }) }, S);
  h.runner.start();
  await settle();
  assert.equal(h.log.length, 5);
  const plays = h.states.filter((s) => s.phase === 'playing');
  assert.deepEqual(plays.map((s) => `${s.sentence}${s.hidden ? 'h' : ''}`), ['0', '1', '0h', '1h']);
  assert.equal(normalizeSettings('see_listen', { unitRepeat: 9 }).unitRepeat, 5);
});

test('LRN-005: 묶음 단위 대기 = 전체 음성 길이 합 × 배수', async () => {
  const h = harness();
  h.runner.load({ step_type: 'chain_speak', settings: normalizeSettings('chain_speak', { unit: 'bundle', gapMs: 0, waitFactor: 2 }) }, S);
  h.runner.start();
  await settle();
  assert.equal(h.states.find((s) => s.phase === 'waiting').waitMs, 6000);
  assert.equal(h.runner.state.units, 1);
});

test('LRN-002: 녹음 옵션 — 대기 동안 녹음하고 문장별로 넘긴다', async () => {
  const calls = [];
  const recorder = { start: async () => calls.push('start'), stop: async () => { calls.push('stop'); return new Blob(['x']); } };
  const h = harness({ recorder });
  h.runner.load({ step_type: 'chain_speak', settings: normalizeSettings('chain_speak', { record: true, gapMs: 0 }) }, S);
  h.runner.start();
  await settle();
  assert.deepEqual(calls, ['start', 'stop', 'start', 'stop']);
  assert.deepEqual(h.recs, [['a'], ['b']]);
});

test('LRN-010: 이어하기 위치·일시정지 후 재개는 현재 문장부터', async () => {
  const h = harness();
  h.runner.load({ step_type: 'see_listen', settings: normalizeSettings('see_listen', { unit: 'sentence', gapMs: 0 }) }, S, 1);
  assert.equal(h.runner.state.unit, 1);
  assert.equal(h.runner.state.sentence, 1);
  h.runner.start();
  h.runner.pause();
  assert.equal(h.runner.state.phase, 'paused');
  h.runner.start();
  await settle();
  assert.deepEqual(h.log.filter((x) => x.startsWith('speak')).map((x) => x[6]), ['y', 'y']);
});

test('STA-001: 5분 이상 무입력 구간은 학습 시간에서 제외', () => {
  let t = 0;
  const c = new ActivityClock(() => t);
  t = 60_000; c.mark();
  t += IDLE_LIMIT_MS; c.mark(); // 5분 공백: 제외
  t += 30_000; c.mark();
  assert.equal(c.activeSeconds, 90);
});

test('LRN-005/006: 묶음은 이력 1건, 문장별은 문장 수만큼(스냅샷 포함)', () => {
  const p = {
    content: { id: 'c', name: '콘텐츠' }, sentences: S, startedAt: 'a', endedAt: 'b', activeSeconds: 7, round: 1, peekCount: 2,
    recordings: [{ fileId: 'f1', sentenceIds: ['b'] }],
  };
  const bundle = buildHistoryRecords({ ...p, step: { id: 'st', step_type: 'see_listen', settings: { unit: 'bundle', repeat: 1 } } });
  assert.equal(bundle.length, 1);
  assert.equal(bundle[0].target_snapshot, S[0].text + ' ' + S[1].text);
  assert.equal(bundle[0].content_name_snapshot, '콘텐츠');
  const each = buildHistoryRecords({ ...p, step: { id: 'st', step_type: 'see_repeat', settings: { unit: 'sentence', repeat: 1 } } });
  assert.equal(each.length, 2);
  assert.equal(each[0].active_seconds + each[1].active_seconds, 7);
  assert.deepEqual(each.map((r) => r.result_json.recordings), [[], ['f1']]);
  assert.equal(each[1].result_json.peek_count, 2);
});
