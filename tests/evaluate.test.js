import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EvalSession, normalizeSettings, buildHistoryRecords } from '../src/learning/index.js';

const SENTS = [
  { id: 's1', text: 'Four score and seven years ago.' },
  { id: 's2', text: 'We are met on a great battle-field.' },
];
const mk = (type, patch = {}, kind = 'write') => new EvalSession({
  kind, step: { id: 'st', content_id: 'c', settings: normalizeSettings(type, patch) }, sentences: SENTS,
});

test('LRN-007/WRT: 통과 기준 미달이면 재시도, 통과해야 다음 단위', () => {
  const s = mk('write_recite', { unit: 'sentence', passRate: 80 });
  assert.equal(s.state.units, 2);
  assert.deepEqual(s.targets.map((x) => x.id), ['s1']);
  const a1 = s.submit('Four score and years');
  assert.equal(a1.passed, false);
  assert.equal(a1.match_rate, 66.7);
  assert.equal(s.next(), false);
  assert.equal(s.state.unit, 0, '미달이면 이동하지 않는다');
  s.retry();
  assert.equal(s.submit('four score and seven years ago').passed, true);
  assert.equal(s.next(), false);
  assert.equal(s.state.unit, 1);
  s.submit('We are met on a great battle field');
  assert.equal(s.next(), true, '마지막 단위 통과 → 완료');
  assert.equal(s.state.phase, 'done');
  assert.equal(s.attempts.length, 3);
  assert.equal(s.attempts[0].input_text, 'Four score and years');
});

test('LRN-007: 반복 횟수 2회 = 모든 단위를 두 번 통과', () => {
  const s = mk('write_recite', { unit: 'bundle', repeat: 2 });
  const all = SENTS.map((x) => x.text).join(' ');
  s.submit(all);
  assert.equal(s.next(), false);
  assert.equal(s.state.repeat, 1);
  s.submit(all);
  assert.equal(s.next(), true);
});

test('WRT-007: 틀린 부분 다시 — 오류 문장만, 빈칸 단서, 연습은 통과 판정에 쓰지 않는다', () => {
  const s = mk('write_recite', { unit: 'bundle', passRate: 95 });
  s.submit('Four score and seven years ago. We are met on a battle-field.');
  assert.equal(s.state.passed, false);
  assert.equal(s.practiceErrors({ blanks: true }), true);
  assert.deepEqual(s.targets.map((x) => x.id), ['s2']);
  assert.deepEqual(s.state.practice.cues, ['We are met on a _____ battle-field.']);
  const p = s.submit('We are met on a great battle-field.');
  assert.equal(p.practice, true);
  assert.equal(p.passed, false);
  assert.equal(s.hasErrors, false);
  s.endPractice();
  assert.equal(s.state.phase, 'input');
  assert.deepEqual(s.targets.map((x) => x.id), ['s1', 's2'], '단위 입력으로 복귀');
});

test('SPK: 말하기 비교는 동치 규칙을 적용하고 STT 텍스트를 기록한다', () => {
  const s = mk('first_word', {}, 'speak');
  const a = s.submit('um four score and 7 years ago', { stt_confidence: 0.9, recording_path: 'f1' });
  assert.equal(a.match_rate, 100);
  assert.equal(a.stt_text, 'um four score and 7 years ago');
  assert.equal(a.pron_scores_json, null);
  assert.equal(a.recording_path, 'f1');
});

test('STA-004: 이력 score = 마지막 통과 시도 일치율, 시도에 history_id 연결', () => {
  const s = mk('write_recite', { unit: 'sentence', passRate: 50 });
  s.submit('Four score');
  s.retry();
  s.submit('Four score and seven years');
  s.next();
  s.submit('We are met on a great battle-field');
  s.next();
  const recs = buildHistoryRecords({
    content: { id: 'c', name: 'n' }, step: { id: 'st', step_type: 'write_recite', settings: s.settings }, sentences: SENTS,
    startedAt: 'a', endedAt: 'b', activeSeconds: 10, round: 1, peekCount: 0, recordings: [], attempts: s.attempts,
  });
  assert.equal(recs.length, 2);
  assert.equal(recs[0].score, 83.3);
  assert.equal(recs[1].score, 100);
  assert.equal(recs[0].result_json.attempts, 2);
  assert.ok(s.attempts.every((a) => a.history_id));
  assert.equal(s.attempts[0].history_id, recs[0].id);
});
