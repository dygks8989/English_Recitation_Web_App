import { test } from 'node:test';
import assert from 'node:assert/strict';
import { packageReview, groupRates, reviewOptions, smallGroupScopes, reciteRate, REVIEW_DEFAULTS } from '../src/learning/packageReview.js';

// 날짜는 기기 시간대 낮 12시로 만들어 0시 경계 문제를 피한다.
const day = (n) => new Date(2026, 0, 1 + n, 12).toISOString();
const at = (n) => new Date(2026, 0, 1 + n, 12);
const ev = (n, kind, ids, score) => ({ id: `e${n}${kind}${ids}`, package_id: 'P', content_id: null, eval_kind: kind, target_ids: ids, score, ended_at: day(n) });
const study = (n) => ({ id: `c${n}`, package_id: null, content_id: 'C1', target_ids: ['a'], score: 50, ended_at: day(n) });
const C = new Set(['C1']);
const S = ['a', 'b'];

test('STA-006: 암송률 기준 미만이면 복습 일정 없음, 마지막 학습일은 콘텐츠 이력 포함', () => {
  const r = packageReview([ev(0, 'write', ['a', 'b'], 70), ev(0, 'speak', ['a', 'b'], 70), study(3), { ...study(5), method: 'read' }], 'P', C, S, {}, at(10));
  assert.deepEqual([r.rate, r.done, r.due, r.daysSince, r.nextAt], [70, false, false, 7, null]); // 읽은 시간 이력은 마지막 학습일에서 뺀다
  assert.equal(packageReview([], 'P', C, S, {}, at(1)).lastStudy, null);
});

test('STA-006: 처음 한 달은 7일, 그 뒤는 30일 간격', () => {
  const base = [ev(0, 'speak', ['a', 'b'], 90), ev(0, 'write', ['a', 'b'], 90)];
  const r6 = packageReview(base, 'P', C, S, {}, at(6));
  assert.deepEqual([r6.done, r6.interval, r6.due], [true, 7, false]);
  const r7 = packageReview(base, 'P', C, S, {}, at(7));
  assert.deepEqual([r7.due, r7.overdue], [true, 0]);
  assert.equal(packageReview(base, 'P', C, S, {}, at(9)).overdue, 2);
  // 28일째 복습(완료 후 30일 안) → 다음은 7일 뒤
  const r28 = packageReview([...base, study(28)], 'P', C, S, {}, at(30));
  assert.deepEqual([r28.interval, r28.due], [7, false]);
  // 35일째 복습(완료 후 30일 지남) → 30일 간격
  const r35 = packageReview([...base, study(35)], 'P', C, S, {}, at(60));
  assert.deepEqual([r35.interval, r35.due, r35.daysSince], [30, false, 25]);
  assert.equal(packageReview([...base, study(35)], 'P', C, S, {}, at(65)).due, true);
});

test('STA-006: 암송률 = 말하기 암송률(말하기 평가가 없으면 쓰기 × 80%), 기준 아래로 내려가면 완료가 풀리고 다시 넘은 날이 완료일', () => {
  assert.deepEqual([reciteRate(90, 60), reciteRate(100, 0), reciteRate(0, 100), reciteRate(80, 80), reciteRate(90, 0, true), reciteRate(95, 0, false)], [60, 80, 100, 80, 0, 76]);
  // 날마다: 68(쓰기만, 완료) → 56(풀림) → 70(말하기, 다시 완료) → 말하기가 있으면 쓰기는 암송률에 안 들어감
  const recs = [ev(0, 'write', ['a', 'b'], 85), ev(2, 'write', ['a'], 55), ev(5, 'speak', ['a', 'b'], 70), ev(9, 'write', ['a'], 10)];
  const r = packageReview(recs, 'P', C, S, { rate: 60 }, at(10));
  assert.equal(r.rate, 70);
  assert.equal(r.doneSince, day(5));
  // 문장 일부만 평가하면 평가 안 한 문장은 0으로 센다
  assert.equal(packageReview([ev(0, 'speak', ['a'], 100)], 'P', C, S, {}, at(1)).rate, 50);
  // 다른 패키지 이력은 무시
  assert.equal(packageReview([{ ...ev(0, 'write', ['a', 'b'], 100), package_id: 'Q' }], 'P', C, S, {}, at(1)).rate, 0);
  // 문장 수로 나누는 목록 요약
  assert.equal(packageReview([ev(0, 'speak', ['a', 'b'], 90)], 'P', C, 4, {}, at(1)).rate, 45);
});

test('STA-006: 설정값(기준·간격·기간)과 범위 정리', () => {
  const base = [ev(0, 'write', ['a', 'b'], 75), ev(0, 'speak', ['a', 'b'], 75)];
  assert.equal(packageReview(base, 'P', C, S, { rate: 70, earlyDays: 3 }, at(3)).due, true);
  assert.equal(packageReview(base, 'P', C, S, { rate: 80 }, at(3)).done, false);
  assert.equal(packageReview([...base, study(2)], 'P', C, S, { rate: 70, earlyPeriod: 0, lateDays: 10 }, at(5)).interval, 10);
  assert.deepEqual(reviewOptions({ rate: 10, earlyDays: 'x', lateDays: 999 }), { ...REVIEW_DEFAULTS, rate: 50, lateDays: 365 });
});

test('STA-011: 묶음별 암송률(최근 점수 평균, 말하기 기준)·묶음 범위', () => {
  const groups = [{ id: 'g1', sentenceIds: ['a', 'b'] }, { id: 'g2', sentenceIds: ['c'] }];
  const m = groupRates([ev(0, 'write', ['a', 'b'], 50), ev(1, 'write', ['a'], 90), ev(2, 'speak', ['b'], 70)], 'P', groups);
  assert.deepEqual(m.get('g1'), { write: 70, speak: 35, rate: 35, evaluated: true, lastAt: day(2) });
  assert.deepEqual(m.get('g2'), { write: 0, speak: 0, rate: 0, evaluated: false, lastAt: '' });
  assert.equal(groupRates([ev(0, 'write', ['c'], 90)], 'P', groups).get('g2').rate, 72);
  const para = (id, n) => ({ kind: 'para', id, sentences: Array.from({ length: n }, (_, i) => ({ id: `${id}s${i}`, text: 'one two three four five six seven eight nine ten '.repeat(5) })) });
  const items = [{ kind: 'chapter', id: 'ch1', level: 1, title: 'Intro' }, para('p1', 3), para('p2', 3)];
  const sc = smallGroupScopes(items, (c) => c.title);
  assert.ok(sc.length >= 2);
  assert.equal(sc[0].id, 'grp:p1s0');
  assert.match(sc[0].label, /^Intro · #1$/);
  assert.deepEqual(sc.flatMap((x) => x.sentenceIds), ['p1s0', 'p1s1', 'p1s2', 'p2s0', 'p2s1', 'p2s2']);
});
