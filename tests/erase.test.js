import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectHistory, inPeriod, REVIEW_KEY } from '../src/learning/erase.js';
import { replayMastery, applySentenceScore, applyWordResult } from '../src/learning/mastery.js';

const iso = (d, h = 10) => new Date(2026, 10, d, h).toISOString(); // 2026-11-d 기기 시간대
const H = (id, content, d, recs = []) => ({ id, content_id: content, started_at: iso(d), ended_at: iso(d, 11), result_json: { recordings: recs } });
const data = {
  history: [H('h1', 'c1', 1, ['f1']), H('h2', 'c2', 3, ['f2', 'shared']), H('h3', null, 5), H('h4', 'c1', 7, ['shared'])],
  attempts: [
    { id: 'a1', history_id: 'h1', kind: 'write', sentence_ids: ['s1'], match_rate: 100, created_at: iso(1) },
    { id: 'a2', history_id: 'h2', kind: 'speak', sentence_ids: ['s2'], match_rate: 70, recording_path: 'f3', created_at: iso(3) },
    { id: 'a3', history_id: 'h4', kind: 'write', sentence_ids: ['s1'], match_rate: 96, created_at: iso(7) },
  ],
  wordResults: [{ id: 'w1', vocabulary_id: 'v1', is_correct: true, round: 0, created_at: iso(4) }],
};

test('TC-SEC-009: 콘텐츠별 삭제 — 이력·시도, 남은 기록이 쓰지 않는 녹음만, 단어 결과 제외', () => {
  const r = selectHistory(data, { contentIds: ['c2'] });
  assert.deepEqual([...r.history], ['h2']);
  assert.deepEqual([...r.attempts], ['a2']);
  assert.equal(r.wordResults.size, 0);
  assert.deepEqual(r.files.sort(), ['f2', 'f3']); // shared는 h4가 아직 쓴다
  assert.deepEqual([...selectHistory(data, { contentIds: [REVIEW_KEY] }).history], ['h3']);
});

test('TC-SEC-009: 기간 삭제(양 끝 날짜 포함, 기기 시간대)·전체 삭제', () => {
  const r = selectHistory(data, { from: '2026-11-03', to: '2026-11-05' });
  assert.deepEqual([...r.history].sort(), ['h2', 'h3']);
  assert.deepEqual([...r.wordResults], ['w1']);
  const all = selectHistory(data, { all: true });
  assert.equal(all.history.size, 4);
  assert.equal(all.attempts.size, 3);
  assert.deepEqual(all.files.sort(), ['f1', 'f2', 'f3', 'shared']);
  assert.equal(selectHistory(data, {}).history.size, 0); // 조건 없으면 아무것도 지우지 않는다
  assert.deepEqual(inPeriod([{ created_at: iso(2) }, { created_at: iso(9) }], '2026-11-01', '2026-11-02').length, 1);
});

test('TC-SEC-009: 숙련도 재계산 = 남은 기록을 시간 순으로 반영한 결과', () => {
  const quiz = { id: 'q1', history_id: 'h5', kind: 'quiz', sentence_ids: ['s2'], vocabulary_id: 'v1', is_correct: false, match_rate: null, created_at: iso(6) };
  const full = { history: [...data.history, H('h5', 'c3', 6)], attempts: [...data.attempts, quiz], wordResults: data.wordResults };
  const m = replayMastery(full);
  // 문장 s1: 11/1 100 → 11/7 96, s2: 11/3 70 → 11/6 퀴즈 0
  let s1 = applySentenceScore(null, 's1', 100, iso(1, 11));
  s1 = applySentenceScore(s1, 's1', 96, iso(7, 11));
  assert.deepEqual(m.sentences.get('s1'), s1);
  let s2 = applySentenceScore(null, 's2', 70, iso(3, 11));
  s2 = applySentenceScore(s2, 's2', 0, iso(6, 11));
  assert.deepEqual(m.sentences.get('s2'), s2);
  // 단어 v1: 11/4 단어 학습 정답 → 11/6 퀴즈 오답
  const w = applyWordResult(applyWordResult(0, true, iso(4)).mastery, false, iso(6, 11));
  assert.deepEqual(m.words.get('v1'), w);
  // h1 삭제 후: s1은 96 한 번만
  const rest = replayMastery({ history: full.history.filter((h) => h.id !== 'h1'), attempts: full.attempts.filter((a) => a.history_id !== 'h1'), wordResults: [] });
  assert.deepEqual(rest.sentences.get('s1'), applySentenceScore(null, 's1', 96, iso(7, 11)));
  assert.equal(rest.words.get('v1').mastery, 0);
  assert.equal(replayMastery({ history: [], attempts: [], wordResults: [] }).sentences.size, 0);
});
