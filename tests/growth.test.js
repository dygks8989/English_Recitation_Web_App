import test from 'node:test';
import assert from 'node:assert/strict';
import { growthSummary, levelOf, xpForLevel } from '../src/learning/index.js';

test('성장: 레벨 경계(50 × L × (L − 1))', () => {
  assert.equal(xpForLevel(1), 0);
  assert.equal(xpForLevel(2), 100);
  assert.equal(xpForLevel(3), 300);
  assert.deepEqual(levelOf(0), { level: 1, xp: 0, base: 0, next: 100, pct: 0 });
  assert.equal(levelOf(99).level, 1);
  assert.equal(levelOf(100).level, 2);
  assert.equal(levelOf(450).pct, 50);
});

test('성장: XP·퀘스트·배지·이번 주는 일별 요약에서 계산', () => {
  const now = new Date(2026, 11, 16, 12); // 수요일
  const daily = [
    { day: '2026-12-16', method: 'see_listen', sessions: 3, seconds: 600, word_sessions: [] },
    { day: '2026-12-16', method: 'read', sessions: 1, seconds: 660, word_sessions: [] },
    { day: '2026-12-16', method: 'quiz', sessions: 1, seconds: 60, q_ok: 4, q_n: 5, word_sessions: [] },
    { day: '2026-12-14', method: 'word', sessions: 0, seconds: 120, word_sessions: ['w1'] },
  ];
  const g = growthSummary({ daily, completions: 1, recited: 1, vocab: 10, highlightSets: 2, goalMin: 10, streak: { days: 1, best: 3 } }, now);
  // 오늘: 22분(목표 10분 ✓), 세션 4(읽기 제외, ✓), 읽기 11분(✓), 퀴즈 1회(✓) → 퀘스트 4개
  assert.deepEqual(g.quests.map((q) => [q.id, q.done]), [['goal', true], ['sessions', true], ['read', true], ['words', true]]);
  assert.equal(g.todayMinutes, 22);
  // 12-14: 2분, 단어 학습 1회 → words 퀘스트 1개
  assert.equal(g.stats.questsDone, 5);
  // XP = 시간 24 + 세션 4×5 + 단어 1×5 + 정답 4 + 퀘스트 5×20 + 완독 50 + 암송 100
  assert.equal(g.xp, 24 + 20 + 5 + 4 + 100 + 50 + 100);
  assert.equal(g.level, 3); // 303 XP
  assert.deepEqual(g.week.map((d) => d.studied), [true, false, true, false, false, false, false]);
  assert.equal(g.weekDays, 2);
  const earned = g.badges.filter((b) => b.earned).map((b) => b.id);
  assert.deepEqual(earned, ['first', 'streak3', 'finish1', 'recite1']);
  assert.equal(g.title.id, 'reader');
});
