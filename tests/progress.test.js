import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contentProgress } from '../src/learning/progress.js';

const cyc = (id, c) => ({ id, settings: { cycle: c }, sentence_ids: ['a', 'b', 'c', 'd'] });
// 순환 5칸(문장 4개) + 묶음 단계 3개
const steps = [cyc('s1', 'g1'), cyc('s2', 'g1'), cyc('s3', 'g1'), cyc('s4', 'g1'), cyc('s5', 'g1'),
  { id: 'b1', settings: {}, sentence_ids: ['a', 'b', 'c', 'd'] }, { id: 'b2', settings: {}, sentence_ids: [] }, { id: 'b3', settings: {}, sentence_ids: [] }];

test('진도: 문장 순환 중인 칸까지 비율로 오른다', () => {
  assert.equal(contentProgress(steps, null).pct, 0);
  // 문장 1의 5칸을 다 하고 문장 2 첫 칸: 5칸 / (4문장×5칸) × 5단계 = 1.25단계 / 8단계
  const p = contentProgress(steps, { step_index: 0, unit_index: 1, done_step_ids: [] });
  assert.equal(p.done, 1.25);
  assert.equal(p.pct, 15);
  // 문장 4의 말하기(마지막 칸) 하는 중: 19칸/20칸
  assert.equal(contentProgress(steps, { step_index: 4, unit_index: 3, done_step_ids: [] }).done, 19 / 4);
  // 순환을 다 마치면 단계 5개 완료 + 다음 단계 문장 2부터: 5 + 2/4
  assert.equal(contentProgress(steps, { step_index: 5, unit_index: 2, done_step_ids: ['s1', 's2', 's3', 's4', 's5'] }).done, 5.5);
  // 모두 완료
  assert.equal(contentProgress(steps, { step_index: 7, unit_index: 0, done_step_ids: steps.map((s) => s.id) }).pct, 100);
});
