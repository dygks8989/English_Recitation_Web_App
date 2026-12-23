import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evalSessions, packageRates, packageSeconds, wrongSentences, evalScopes, bigGroupScopes } from '../src/learning/packageStats.js';

const rec = (o) => ({ id: Math.random().toString(36).slice(2), content_id: null, active_seconds: 10, target_ids: [], score: 0, result_json: {}, ...o });

test('평가 기록: eval_id로 묶고 최근 순, 점수 = 문장 점수 평균', () => {
  const rs = [
    rec({ package_id: 'p', eval_id: 'e1', eval_kind: 'write', ended_at: '2026-01-01T00:00:00Z', target_ids: ['a'], score: 100 }),
    rec({ package_id: 'p', eval_id: 'e1', eval_kind: 'write', ended_at: '2026-01-01T00:01:00Z', target_ids: ['b'], score: 51, result_json: { scope: '1장' } }),
    rec({ package_id: 'p', eval_id: 'e2', eval_kind: 'speak', ended_at: '2026-01-02T00:00:00Z', target_ids: ['a'], score: 70 }),
    rec({ package_id: 'q', eval_id: 'e3', eval_kind: 'speak', ended_at: '2026-01-03T00:00:00Z', target_ids: ['a'], score: 70 }),
    rec({ package_id: 'p', ended_at: '2026-01-04T00:00:00Z', target_ids: ['a'], score: 10 }), // 패키지 복습(평가 아님)
  ];
  const s = evalSessions(rs, 'p');
  assert.deepEqual(s.map((x) => [x.id, x.kind, x.score, x.sentenceIds.length, x.seconds]), [['e2', 'speak', 70, 1, 10], ['e1', 'write', 76, 2, 20]]);
});

test('평가 기록: 단위별 중간 저장 — 저장된 단위가 전체보다 적으면 미완료(이어 하기)', () => {
  const m = { eval_units: 3, eval_scope_id: 'c1', eval_unit: 'small' };
  const rs = [
    rec({ package_id: 'p', eval_id: 'e1', eval_kind: 'speak', ended_at: '2026-01-01', target_ids: ['a'], score: 80, result_json: m }),
    rec({ package_id: 'p', eval_id: 'e1', eval_kind: 'speak', ended_at: '2026-01-02', target_ids: ['b'], score: 60, result_json: m }),
    rec({ package_id: 'p', eval_id: 'e0', eval_kind: 'write', ended_at: '2025-12-01', target_ids: ['a'], score: 50 }), // 이전 형식(전체 단위 수 없음) = 완료
  ];
  const [e1, e0] = evalSessions(rs, 'p');
  assert.deepEqual([e1.unfinished, e1.unitsDone, e1.units, e1.scopeId, e1.unit, e1.score], [true, 2, 3, 'c1', 'small', 70]);
  assert.deepEqual([e0.unfinished, e0.units, e0.scopeId, e0.unit], [false, 1, 'all', 'sentence']);
});

test('패키지 암송률: 문장별 최근 평가 점수 평균(평가 안 한 문장 0), 쓰기·말하기 따로', () => {
  const rs = [
    rec({ package_id: 'p', eval_id: 'e1', eval_kind: 'write', ended_at: '2026-01-01', target_ids: ['a', 'b'], score: 50 }),
    rec({ package_id: 'p', eval_id: 'e2', eval_kind: 'write', ended_at: '2026-01-02', target_ids: ['a'], score: 90 }),
    rec({ package_id: 'p', eval_id: 'e3', eval_kind: 'speak', ended_at: '2026-01-02', target_ids: ['c'], score: 80 }),
    rec({ package_id: 'p', eval_id: 'e4', eval_kind: 'write', ended_at: '2026-01-03', target_ids: ['gone'], score: 100 }),
  ];
  const r = packageRates(rs, 'p', ['a', 'b', 'c', 'd']);
  assert.deepEqual(r.write, { rate: 35, covered: 2, total: 4 }); // (90 + 50) / 4
  assert.deepEqual(r.speak, { rate: 20, covered: 1, total: 4 });
});

test('패키지 학습 시간: 패키지 콘텐츠 이력 + 패키지 평가·복습 이력', () => {
  const rs = [rec({ content_id: 'c1', active_seconds: 30 }), rec({ content_id: 'c9', active_seconds: 99 }), rec({ package_id: 'p', active_seconds: 5 })];
  assert.equal(packageSeconds(rs, 'p', new Set(['c1'])), 35);
});

test('자주 틀리는 문장: 연습 제외, 통과 못 한 횟수 순, 묶음은 각 문장에', () => {
  const at = (o) => ({ practice: false, created_at: '2026-01-01', ...o });
  const list = wrongSentences([
    at({ kind: 'write', sentence_ids: ['a'], passed: false, match_rate: 40 }),
    at({ kind: 'speak', sentence_ids: ['a'], passed: false, match_rate: 60, created_at: '2026-01-02' }),
    at({ kind: 'speak', sentence_ids: ['b', 'c'], passed: false, match_rate: 30 }),
    at({ kind: 'write', sentence_ids: ['c'], passed: true, match_rate: 95, created_at: '2026-01-03' }),
    at({ kind: 'write', sentence_ids: ['d'], passed: false, practice: true }),
    at({ kind: 'write', sentence_ids: ['x'], passed: false }),
  ], new Set(['a', 'b', 'c', 'd']));
  assert.deepEqual(list.map((x) => [x.id, x.wrong, x.tries, x.lastRate, x.kinds.join()]), [['a', 2, 2, 60, 'write,speak'], ['b', 1, 1, 30, 'speak'], ['c', 1, 2, 95, 'speak']]);
});

test('평가 범위: 문서 전체 + 장·절마다 다음 같은 단계 이상 장·절 전까지', () => {
  const para = (...ids) => ({ kind: 'para', sentences: ids.map((id) => ({ id })) });
  const items = [para('s0'), { kind: 'chapter', id: 'c1', level: 1, title: 'One' }, para('s1'), { kind: 'chapter', id: 'c11', level: 2, title: 'A' }, para('s2'),
    { kind: 'chapter', id: 'c2', level: 1, title: 'Two' }, para('s3'), { kind: 'chapter', id: 'empty', level: 1, title: 'E' }];
  const sc = evalScopes(items, (c) => c.title);
  // 장·절 범위는 이전 평가를 이어 하려고 남기되 고르는 목록에서는 숨긴다(v0.48.0: 큰 묶음으로 고른다)
  const chapters = sc.filter((x) => x.hidden);
  assert.deepEqual(chapters.map((x) => [x.id, x.label, x.sentenceIds.join()]), [['c1', 'One', 's1,s2'], ['c11', 'A', 's2'], ['c2', 'Two', 's3']]);
  assert.deepEqual([sc[0].id, sc[0].sentenceIds.join()], ['all', 's0,s1,s2,s3']);
});

test('평가·퀴즈 범위: 큰 묶음(자동 생성과 같은 묶음)마다 하나', () => {
  const words = (n, k) => Array.from({ length: n }, (_, i) => `w${k}x${i}`).join(' ') + '.';
  const para = (...ids) => ({ kind: 'para', sentences: ids.map((id) => ({ id, text: words(30, id) })) });
  const items = [{ kind: 'chapter', id: 'c1', level: 1, title: 'One' }, para('a1', 'a2'), { kind: 'chapter', id: 'c2', level: 1, title: 'Two' }, para('b1')];
  const big = bigGroupScopes(items, (c) => c.title);
  assert.deepEqual(big.map((x) => [x.id, x.label, x.bigIndex, x.sentenceIds.join()]), [['big:a1', 'One', 1, 'a1,a2'], ['big:b1', 'Two', 2, 'b1']]);
  const sc = evalScopes(items, (c) => c.title).filter((x) => !x.hidden);
  assert.deepEqual(sc.map((x) => x.id), ['all', 'big:a1', 'big:b1']);
});
