/**
 * TC-STA-003/005/006/007/008: 숙련도·복습일·취약 문장 규칙, 통계 집계·CSV.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  nextSentenceMastery, nextWordMastery, nextReviewAt, isDue, judgeWeak, applySentenceScore, applyWordResult, sessionScores, sessionWordResults,
  masteryState, REVIEW_INTERVALS,
} from '../src/learning/mastery.js';
import { bucketKey, presetRange, dayRange, filterStatData, aggregateStats, dailyRows, mergeDaily, aggregateDaily, completionRate, resultRows, toCsv } from '../src/learning/stats.js';

test('TC-STA-003 ① 숙련도 산출 시나리오 20건', () => {
  // [이전 숙련도, 일치율, 기대]
  const cases = [
    [0, 100, 1], [0, 95, 1], [0, 94.9, 0], [0, 80, 0], [0, 79.9, 0], [0, 0, 0],
    [1, 95, 2], [1, 85, 1], [1, 50, 0], [2, 99, 3], [2, 80, 2], [2, 79, 1],
    [3, 96, 4], [3, 70, 2], [4, 100, 5], [4, 90, 4], [5, 100, 5], [5, 95, 5],
    [5, 60, 4], [5, 80, 5],
  ];
  assert.equal(cases.length, 20);
  for (const [m, r, want] of cases) assert.equal(nextSentenceMastery(m, r), want, `${m} + ${r}`);
});

test('TC-STA-003 ② 학습 완료 표시(숙련도 3 이상)', () => {
  assert.equal(masteryState(null), 'new');
  assert.equal(masteryState(2), 'learning');
  assert.equal(masteryState(3), 'done');
  assert.equal(masteryState(5), 'done');
});

test('TC-STA-006 ① 복습일 산출 시나리오 20건(문장 12 + 단어 8)', () => {
  const at = new Date(2026, 2, 10, 15, 30); // 3월 10일 15:30(기기 시간대)
  const day = (iso) => { const d = new Date(iso); return [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes()]; };
  const sent = [[0, 100, 11], [0, 50, 10], [1, 96, 13], [1, 85, 11], [2, 95, 17], [2, 10, 11], [3, 95, 24], [3, 80, 17], [4, 100, 40], [4, 70, 17], [5, 100, 40], [5, 79, 24]];
  for (const [m, rate, wantDay] of sent) {
    const r = applySentenceScore({ mastery: m, recent_scores_json: [], is_weak: 0 }, 's', rate, at.toISOString());
    const want = new Date(2026, 2, wantDay);
    assert.deepEqual(day(r.next_review_at), day(want.toISOString()), `${m} ${rate}`);
  }
  const words = [[0, true, 11], [0, false, 10], [1, true, 13], [2, true, 17], [3, true, 24], [4, true, 40], [5, false, 24], [3, false, 13]];
  for (const [m, ok, wantDay] of words) {
    const r = applyWordResult(m, ok, at.toISOString());
    assert.equal(r.mastery, nextWordMastery(m, ok));
    assert.deepEqual(day(r.next_review_at), day(new Date(2026, 2, wantDay).toISOString()), `word ${m} ${ok}`);
  }
  assert.deepEqual([...REVIEW_INTERVALS], [0, 1, 3, 7, 14, 30]);
});

test('TC-STA-006 ② 오늘의 복습 대상(기한 경과 포함)', () => {
  const now = new Date(2026, 2, 10, 9, 0);
  assert.equal(isDue(nextReviewAt(0, new Date(2026, 2, 10, 8)), now), true); // 당일
  assert.equal(isDue(nextReviewAt(1, new Date(2026, 2, 8)), now), true); // 기한 경과
  assert.equal(isDue(nextReviewAt(1, new Date(2026, 2, 10, 8)), now), false); // 내일
  assert.equal(isDue(null, now), false);
});

test('TC-STA-005 ① 취약 분류·해제 시나리오 10건', () => {
  const run = (scores) => scores.reduce((rec, r, i) => applySentenceScore(rec, 's', r, new Date(2026, 0, i + 1).toISOString()), null);
  const cases = [
    [[70, 70], 1], // 2회 연속 80 미만
    [[70, 90, 70], 0], // 연속 아님, 5회 중 2회
    [[70, 90, 70, 90, 70], 1], // 5회 중 3회
    [[70, 90, 90, 70, 90, 90], 0], // 최근 5회 중 2회(첫 70은 창 밖)
    [[70, 70, 90, 90], 1], // 취약 후 90 이상 2회: 유지
    [[70, 70, 90, 90, 90], 0], // 3회 연속 90 이상: 해제
    [[70, 70, 85, 95, 95], 1], // 85는 90 미만: 유지
    [[79.9, 79.9], 1],
    [[80, 80, 80], 0], // 80은 미만 아님
    [[70, 70, 90, 90, 90, 70], 0], // 해제 후 1회 80 미만, 최근 5회 중 2회
  ];
  for (const [scores, want] of cases) assert.equal(run(scores).is_weak, want, scores.join(','));
  assert.equal(judgeWeak([60, 60, 60], false), true);
  assert.deepEqual(run([1, 2, 3, 4, 5, 6, 7]).recent_scores_json, [3, 4, 5, 6, 7]);
});

test('평가 1회의 문장별 점수: 첫 본 시도(연습 제외), 재평가(retake)는 그 결과로, 퀴즈는 문항 평균', () => {
  const m = sessionScores([
    { kind: 'write', sentence_ids: ['a'], match_rate: 60, practice: false },
    { kind: 'write', sentence_ids: ['a'], match_rate: 100, practice: true },
    { kind: 'write', sentence_ids: ['a'], match_rate: 90, practice: false },
    { kind: 'speak', sentence_ids: ['b', 'c'], match_rate: 97, practice: false },
    { kind: 'write', sentence_ids: ['e'], match_rate: 95, practice: false },
    { kind: 'write', sentence_ids: ['e'], match_rate: 70, practice: false, retake: true },
    { kind: 'write', sentence_ids: ['f'], match_rate: 50, practice: false },
    { kind: 'write', sentence_ids: ['f'], match_rate: 92, practice: false, retake: true },
    { kind: 'quiz', sentence_ids: ['d'], match_rate: null, is_correct: true },
    { kind: 'quiz', sentence_ids: ['d'], match_rate: 70, is_correct: false },
    { kind: 'quiz', sentence_ids: [], vocabulary_id: 'v1', is_correct: true },
  ]);
  assert.deepEqual(Object.fromEntries(m), { a: 60, b: 97, c: 97, d: 85, e: 70, f: 92 });
  const w = sessionWordResults([
    { kind: 'quiz', vocabulary_id: 'v1', is_correct: true }, { kind: 'quiz', vocabulary_id: 'v2', is_correct: true }, { kind: 'quiz', vocabulary_id: 'v2', is_correct: false },
  ]);
  assert.deepEqual(Object.fromEntries(w), { v1: true, v2: false });
});

// ---------- 통계 ----------
const iso = (y, mo, d, h = 10) => new Date(y, mo - 1, d, h).toISOString();
function sample() {
  const history = [
    // 단계 완료 1번(문장별 2건)
    { id: 'h1', content_id: 'c1', step_id: 's1', method: 'write_recite', started_at: iso(2026, 3, 2), active_seconds: 60, score: 90, target_snapshot: 'A.', content_name_snapshot: 'C1' },
    { id: 'h2', content_id: 'c1', step_id: 's1', method: 'write_recite', started_at: iso(2026, 3, 2), active_seconds: 60, score: 100, target_snapshot: 'B.', content_name_snapshot: 'C1' },
    // 퀴즈 1번
    { id: 'h3', content_id: 'c2', step_id: null, method: 'quiz', started_at: iso(2026, 3, 3), active_seconds: 120, score: 50, target_snapshot: 'Q', content_name_snapshot: 'C2' },
    // 다른 달
    { id: 'h4', content_id: 'c1', step_id: 's2', method: 'see_listen', started_at: iso(2026, 4, 1), active_seconds: 30, score: null, target_snapshot: 'A. B.', content_name_snapshot: 'C1' },
  ];
  const attempts = [
    { kind: 'write', history_id: 'h1', created_at: iso(2026, 3, 2), match_rate: 80, practice: false },
    { kind: 'write', history_id: 'h1', created_at: iso(2026, 3, 2), match_rate: 100, practice: true },
    { kind: 'write', history_id: 'h2', created_at: iso(2026, 3, 2), match_rate: 100, practice: false },
    { kind: 'quiz', history_id: 'h3', created_at: iso(2026, 3, 3), is_correct: true },
    { kind: 'quiz', history_id: 'h3', created_at: iso(2026, 3, 3), is_correct: false },
  ];
  const wordResults = [
    { session_id: 'w1', created_at: iso(2026, 3, 3, 11), round: 0, is_correct: true, response_ms: 30000 },
    { session_id: 'w1', created_at: iso(2026, 3, 3, 11), round: 0, is_correct: false, response_ms: 30000 },
    { session_id: 'w1', created_at: iso(2026, 3, 3, 11), round: 1, is_correct: true, response_ms: 0 },
  ];
  return { history, attempts, wordResults };
}
const pkgOf = new Map([['c1', 'p1'], ['c2', 'p2']]);

test('TC-STA-007 ① 지표 산출(세션·시간·정답률·평균 일치율·발음·완료율)', () => {
  const all = aggregateStats(filterStatData(sample(), {}, pkgOf), 'month');
  assert.deepEqual(all.total, { sessions: 4, minutes: 5.5, accuracy: 50, questions: 4, avgMatch: 90, avgPron: null });
  assert.deepEqual(all.rows.map((r) => [r.key, r.sessions]), [['2026-03', 3], ['2026-04', 1]]);
  const day = aggregateStats(filterStatData(sample(), {}, pkgOf), 'day');
  assert.deepEqual(day.rows.map((r) => r.key), ['2026-03-02', '2026-03-03', '2026-04-01']);
  assert.equal(bucketKey(iso(2026, 3, 4), 'week'), '2026-03-02'); // 수 → 그 주 월요일
  assert.equal(bucketKey(iso(2026, 3, 8), 'week'), '2026-03-02'); // 일요일
  const pron = aggregateStats({ history: [], wordResults: [], attempts: [{ kind: 'speak', created_at: iso(2026, 3, 2), match_rate: 90, practice: false, pron_scores_json: { overall: 70 } }] }, 'day');
  assert.equal(pron.total.avgPron, 70);
  assert.deepEqual(completionRate(['a', 'b', 'b', 'c', 'd'], new Map([['a', 3], ['b', 5], ['c', 2]]), 3), { done: 2, total: 4, rate: 50 });
  assert.deepEqual(completionRate([], new Map(), 3), { done: 0, total: 0, rate: null });
});

test('TC-STA-007 ② 1년치 이력 집계 ≤ 2초', () => {
  const history = []; const attempts = [];
  const base = new Date(2025, 0, 1).getTime();
  for (let i = 0; i < 365 * 60; i++) { // 하루 60건(문장별 이력) × 365일
    const at = new Date(base + Math.floor(i / 60) * 86400000 + (i % 60) * 60000).toISOString();
    history.push({ id: 'h' + i, content_id: 'c' + (i % 5), step_id: 's' + (i % 9), method: 'write_recite', started_at: at, active_seconds: 30, score: 90 });
    attempts.push({ kind: 'write', history_id: 'h' + i, created_at: at, match_rate: 90, practice: false });
  }
  const pk = new Map([...Array(5)].map((_, i) => ['c' + i, 'p' + (i % 2)]));
  const t0 = performance.now();
  for (const unit of ['day', 'week', 'month']) aggregateStats(filterStatData({ history, attempts, wordResults: [] }, { packageId: 'p1' }, pk), unit);
  resultRows(filterStatData({ history, attempts, wordResults: [] }, {}, pk));
  assert.ok(performance.now() - t0 < 2000);
});

test('TC-STA-008 ① 필터 조합(기간·패키지·콘텐츠·학습 방식)', () => {
  const d = sample();
  const march = dayRange('2026-03-01', '2026-03-31');
  assert.equal(aggregateStats(filterStatData(d, march, pkgOf), 'day').total.sessions, 3);
  assert.equal(aggregateStats(filterStatData(d, { packageId: 'p1' }, pkgOf), 'day').total.sessions, 2); // 단어 학습 제외
  assert.equal(aggregateStats(filterStatData(d, { contentId: 'c2' }, pkgOf), 'day').total.accuracy, 50);
  const w = filterStatData(d, { method: 'word' }, pkgOf);
  assert.equal(w.history.length, 0);
  assert.equal(w.wordResults.length, 3);
  const wq = filterStatData(d, { method: 'write_recite', ...march }, pkgOf);
  assert.equal(wq.attempts.length, 3);
  assert.equal(aggregateStats(wq, 'day').total.avgMatch, 90);
  const r7 = presetRange(7, new Date(2026, 2, 10, 12));
  assert.equal(new Date(r7.to).getDate(), 11);
  assert.equal(new Date(r7.from).getDate(), 4);
  assert.deepEqual(presetRange(0), { from: null, to: null });
  const rows = resultRows(filterStatData(d, {}, pkgOf));
  assert.deepEqual(rows.map((r) => [r.method, r.count, r.score]), [['see_listen', 1, null], ['word', 2, 50], ['quiz', 1, 50], ['write_recite', 2, 95]]);
  assert.equal(rows[3].target, 'A. B.');
});

test('TC-STA-008 ② CSV: UTF-8 BOM·CRLF·따옴표·수식 주입 방지', () => {
  const csv = toCsv([['일시', '대상'], ['2026-03-02', 'He said, "hi"\nbye'], ['x', '=SUM(A1)'], [1, null]]);
  assert.ok(csv.startsWith('﻿일시,대상\r\n'));
  assert.ok(csv.includes('"He said, ""hi""\nbye"'));
  assert.ok(csv.includes("'=SUM(A1)"));
  assert.ok(csv.endsWith('1,\r\n'));
});

test('TC-STA-004 ② 녹음 보존 정책 3종', async () => {
  const { recordingsToDelete } = await import('../src/data/files.js');
  const now = new Date('2026-03-31T00:00:00Z');
  const metas = [
    { id: 'r1', opfs_path: 'recordings/a.webm', created_at: '2026-03-30T00:00:00Z' },
    { id: 'r2', opfs_path: 'recordings/b.webm', created_at: '2026-02-01T00:00:00Z' },
    { id: 'o1', opfs_path: 'originals/c.pdf', created_at: '2025-01-01T00:00:00Z' },
    { id: 'a1', opfs_path: 'audio/d.wav', created_at: '2025-01-01T00:00:00Z' },
  ];
  assert.deepEqual(recordingsToDelete(metas, 'keep', 30, now), []);
  assert.deepEqual(recordingsToDelete(metas, 'result', 30, now), ['r1', 'r2']);
  assert.deepEqual(recordingsToDelete(metas, 'days', 30, now), ['r2']);
  assert.deepEqual(recordingsToDelete(metas, 'days', 1, now), ['r2']); // 최소 7일로 보정
  assert.deepEqual(recordingsToDelete(metas, 'days', 365, now), []);
});

test('TC-STA-007 일별 요약(stat_daily) 집계 = 원자료 집계, 나눠 저장해 더해도 같다', () => {
  const d = sample();
  const filters = [{}, dayRange('2026-03-01', '2026-03-31'), { packageId: 'p1' }, { contentId: 'c2' }, { method: 'word' }, { method: 'write_recite' }, dayRange('2026-03-03', '2026-03-03')];
  // 한 번에 만든 요약
  const once = [...dailyRows(d).values()];
  // 저장 단위(세션)마다 더한 요약: 단계 1(h1,h2) / 퀴즈(h3) / 보기(h4) / 단어 결과 하나씩
  const acc = new Map();
  const add = (part, byId) => { for (const r of dailyRows(part, byId).values()) acc.set(r.key, mergeDaily(acc.get(r.key), r)); };
  const byId = new Map(d.history.map((r) => [r.id, r]));
  add({ history: d.history.slice(0, 2), attempts: d.attempts.slice(0, 3), wordResults: [] });
  add({ history: [d.history[2]], attempts: d.attempts.slice(3), wordResults: [] });
  add({ history: [d.history[3]], attempts: [], wordResults: [] });
  for (const w of d.wordResults) add({ history: [], attempts: [], wordResults: [w] }, byId);
  for (const f of filters) {
    for (const unit of ['day', 'week', 'month']) {
      const want = aggregateStats(filterStatData(d, f, pkgOf), unit);
      assert.deepEqual(aggregateDaily(once, f, unit, pkgOf), want, JSON.stringify(f) + unit);
      assert.deepEqual(aggregateDaily([...acc.values()], f, unit, pkgOf), want, 'merged ' + JSON.stringify(f) + unit);
    }
  }
});

test('연속 학습일: 오늘부터(오늘 안 했으면 어제부터) 거슬러 센다, 최장 기록', async () => {
  const { studyStreak } = await import('../src/learning/stats.js');
  const now = new Date(2026, 11, 12, 10);
  const row = (day, sessions = 1) => ({ day, sessions, word_sessions: [], seconds: 60 });
  assert.deepEqual(studyStreak([row('2026-12-10'), row('2026-12-11'), row('2026-12-12')], now), { days: 3, studiedToday: true, best: 3, todaySeconds: 60 });
  assert.equal(studyStreak([row('2026-12-10'), row('2026-12-11')], now).days, 2); // 오늘 아직 안 함 → 이어짐
  assert.equal(studyStreak([row('2026-12-09'), row('2026-12-10')], now).days, 0); // 어제 끊김
  assert.equal(studyStreak([row('2026-11-01'), row('2026-11-02'), row('2026-11-03'), row('2026-11-04'), row('2026-12-12')], now).best, 4);
  assert.equal(studyStreak([], now).days, 0);
});
