// 취약 부분 재학습 대상 추출(SRS-SPK-013 ①).
import test from 'node:test';
import assert from 'node:assert/strict';
import { weakSpots, attemptErrorWords, PRON_WEAK_SCORE } from '../src/learning/weakSpots.js';
import { compareTexts, diffJson } from '../src/learning/compare.js';

const A = (id, ids, ref, hyp, at, extra = {}) => {
  const res = compareTexts([ref], hyp, {});
  return { id, sentence_ids: ids, diff_json: diffJson(res), match_rate: res.rate, passed: res.rate >= 80, practice: false, created_at: at, pron_scores_json: null, ...extra };
};

test('TC-SPK-013 ①: 통과 미만·누락/추가/순서 오류·발음 60점 미만 문장만, 단위별 최근 시도 기준', () => {
  const list = [
    A('a1', ['s1'], 'Four score and seven years ago.', 'four score and seven years ago', '2026-12-01T01:00:00Z'), // 완벽 → 제외
    A('a2', ['s2'], 'Now we are engaged in a great civil war.', 'now we engaged in a great big civil war', '2026-12-01T02:00:00Z'), // 누락 are, 추가 big
    A('a3', ['s3'], 'We are met on a great battle-field.', 'we are met on a great battle-field', '2026-12-01T03:00:00Z',
      { pron_scores_json: { words: [{ word: 'battle-field', accuracy: 45 }, { word: 'great', accuracy: 90 }] } }), // 발음 저점
    A('a4', ['s4'], 'It is altogether fitting and proper.', 'proper', '2026-12-01T04:00:00Z'), // 통과 미만
    A('a5', ['s4'], 'It is altogether fitting and proper.', 'it is altogether fitting and proper', '2026-12-01T05:00:00Z'), // 최근 시도 통과 → 제외
    A('a6', ['s5'], 'The world will little note.', 'world the will little note', '2026-12-01T06:00:00Z'), // 순서 오류
    A('a7', ['s6'], 'Hello there.', 'nope', '2026-12-01T07:00:00Z', { practice: true }), // 연습 제외
  ];
  const r = weakSpots(list);
  assert.deepEqual(r.map((x) => x.sentenceIds[0]).sort(), ['s2', 's3', 's5']);
  const s2 = r.find((x) => x.sentenceIds[0] === 's2');
  assert.deepEqual(s2.words.map((w) => [w.text, w.reasons]).sort(), [['are', ['miss']], ['big', ['extra']]]);
  const s3 = r.find((x) => x.sentenceIds[0] === 's3');
  assert.deepEqual(s3.words, [{ text: 'battle-field', reasons: ['pron'], score: 45 }]);
  assert.ok(r.find((x) => x.sentenceIds[0] === 's5').words.some((w) => w.reasons.includes('order')));
  // 통과 미만이면 오류 단어가 없어도 대상
  const low = weakSpots([{ id: 'x', sentence_ids: ['s9'], match_rate: 50, passed: false, diff_json: { ops: [] }, created_at: '2026-12-02T00:00:00Z' }]);
  assert.equal(low.length, 1);
  assert.equal(PRON_WEAK_SCORE, 60);
  assert.deepEqual(attemptErrorWords({ diff_json: null, pron_scores_json: { words: [{ word: 'X,', accuracy: 59 }, { word: 'x', accuracy: 30 }] } }), [{ text: 'x', reasons: ['pron'], score: 30 }]);
});
