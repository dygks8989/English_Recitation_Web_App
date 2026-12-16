/**
 * 성장(게임화) 계산: 경험치·레벨·칭호(보상)·배지·오늘 퀘스트·이번 주 목표. 순수 함수.
 * 저장값 없이 일별 요약(stat_daily)과 누적 수치(완독·암송 완료·단어장·하이라이트)만으로 계산한다
 * → 이력을 지우면 함께 줄고, 백업·복원·다른 기기에서도 같은 값이 나온다.
 *
 * 경험치(XP) 규칙:
 * - 학습 1분당 1 XP(읽기 시간 포함), 학습 세션(단계·평가·퀴즈 1회) 1회당 5 XP, 단어 학습 세션 1회당 5 XP, 퀴즈·평가 정답 1개당 1 XP
 * - 그날의 퀘스트(아래 QUESTS)를 하나 끝낼 때마다 20 XP(지난날 것도 기록으로 다시 계산)
 * - 완독 1회당 50 XP, 암송 완료 패키지 1개당 100 XP
 * 레벨: L레벨에 필요한 누적 XP = 50 × L × (L − 1)  (2레벨 100, 3레벨 300, 4레벨 600, …)
 */

/** XP 규칙 값. */
export const XP_RULES = Object.freeze({ perMinute: 1, perSession: 5, perWordSession: 5, perCorrect: 1, perQuest: 20, perCompletion: 50, perRecited: 100 });

/** 레벨 L에 필요한 누적 XP. */
export const xpForLevel = (L) => 50 * L * (L - 1);

/**
 * 누적 XP → 레벨과 다음 레벨까지 진행.
 * @param {number} xp
 * @returns {{ level: number, xp: number, base: number, next: number, pct: number }}
 */
export function levelOf(xp) {
  const x = Math.max(0, Math.floor(xp));
  let L = 1;
  while (xpForLevel(L + 1) <= x) L++;
  const base = xpForLevel(L);
  const next = xpForLevel(L + 1);
  return { level: L, xp: x, base, next, pct: Math.floor(((x - base) / (next - base)) * 100) };
}

/** 레벨 칭호(보상). id는 i18n `growth.title.<key>`. */
export const TITLES = Object.freeze([
  { level: 1, id: 'sprout' }, { level: 3, id: 'reader' }, { level: 5, id: 'learner' }, { level: 8, id: 'diligent' },
  { level: 12, id: 'reciter' }, { level: 16, id: 'scholar' }, { level: 20, id: 'master' }, { level: 30, id: 'legend' },
]);

/** 레벨의 칭호(가장 높은 받은 칭호). */
export const titleOf = (level) => [...TITLES].reverse().find((x) => level >= x.level) || TITLES[0];

/**
 * 오늘의 퀘스트. check(day) → { value, target }.
 * id는 i18n `growth.quest.<key>`.
 */
export const QUESTS = Object.freeze([
  { id: 'goal', target: (g) => g.goalMin, value: (d) => Math.floor(d.seconds / 60) },
  { id: 'sessions', target: () => 3, value: (d) => d.sessions },
  { id: 'read', target: () => 10, value: (d) => Math.floor(d.readSeconds / 60) },
  { id: 'words', target: () => 1, value: (d) => d.wordSessions + (d.quizN > 0 ? 1 : 0) },
]);

/**
 * 배지. value(s) → 현재 값, 단계별 목표. id는 i18n `growth.badge.<key>`.
 */
export const BADGES = Object.freeze([
  { id: 'first', icon: '🌱', goal: 1, value: (s) => s.totalSessions },
  { id: 'streak3', icon: '🔥', goal: 3, value: (s) => s.bestStreak },
  { id: 'streak7', icon: '🔥', goal: 7, value: (s) => s.bestStreak },
  { id: 'streak30', icon: '🏆', goal: 30, value: (s) => s.bestStreak },
  { id: 'hours1', icon: '⏱️', goal: 60, value: (s) => s.totalMinutes },
  { id: 'hours10', icon: '⏱️', goal: 600, value: (s) => s.totalMinutes },
  { id: 'hours50', icon: '⏳', goal: 3000, value: (s) => s.totalMinutes },
  { id: 'finish1', icon: '📖', goal: 1, value: (s) => s.completions },
  { id: 'finish5', icon: '📚', goal: 5, value: (s) => s.completions },
  { id: 'recite1', icon: '🎤', goal: 1, value: (s) => s.recited },
  { id: 'recite5', icon: '🎙️', goal: 5, value: (s) => s.recited },
  { id: 'words50', icon: '🔤', goal: 50, value: (s) => s.vocab },
  { id: 'words200', icon: '📒', goal: 200, value: (s) => s.vocab },
  { id: 'correct100', icon: '✅', goal: 100, value: (s) => s.correct },
  { id: 'highlight10', icon: '🖍️', goal: 10, value: (s) => s.highlightSets },
  { id: 'quest30', icon: '⭐', goal: 30, value: (s) => s.questsDone },
]);

const localDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/**
 * 일별 요약 행 → 날짜별 합계.
 * @param {{ day: string, method: string, sessions?: number, word_sessions?: any[], seconds?: number, q_ok?: number, q_n?: number }[]} rows
 */
export function dayTotals(rows) {
  /** @type {Map<string, { day: string, seconds: number, readSeconds: number, sessions: number, wordSessions: number, quizN: number, correct: number }>} */
  const by = new Map();
  for (const r of rows) {
    if (!r.day) continue;
    if (!by.has(r.day)) by.set(r.day, { day: r.day, seconds: 0, readSeconds: 0, sessions: 0, wordSessions: 0, quizN: 0, correct: 0 });
    const d = by.get(r.day);
    d.seconds += r.seconds || 0;
    if (r.method === 'read') d.readSeconds += r.seconds || 0;
    // 읽기 시간 기록은 세션으로 세지 않는다(뷰어에 머문 시간)
    else d.sessions += r.sessions || 0;
    d.wordSessions += r.word_sessions?.length || 0;
    if (r.method === 'quiz') d.quizN += r.q_n || 0;
    d.correct += r.q_ok || 0;
  }
  return by;
}

/**
 * 성장 요약.
 * @param {{ daily: any[], completions?: number, recited?: number, vocab?: number, highlightSets?: number, goalMin?: number,
 *           streak?: { days: number, best: number }, weekGoalDays?: number }} p
 * @param {Date} [now]
 */
export function growthSummary(p, now = new Date()) {
  const goalMin = Math.max(1, p.goalMin || 10);
  const days = dayTotals(p.daily || []);
  const questOf = (d) => QUESTS.map((q) => {
    const target = q.target({ goalMin });
    const value = d ? q.value(d) : 0;
    return { id: q.id, target, value: Math.min(value, target), done: value >= target };
  });
  let questsDone = 0;
  let totalSeconds = 0, totalSessions = 0, wordSessions = 0, correct = 0;
  for (const d of days.values()) {
    questsDone += questOf(d).filter((x) => x.done).length;
    totalSeconds += d.seconds;
    totalSessions += d.sessions;
    wordSessions += d.wordSessions;
    correct += d.correct;
  }
  const completions = p.completions || 0;
  const recited = p.recited || 0;
  const R = XP_RULES;
  const xpParts = {
    time: Math.floor(totalSeconds / 60) * R.perMinute,
    sessions: totalSessions * R.perSession + wordSessions * R.perWordSession,
    correct: correct * R.perCorrect,
    quests: questsDone * R.perQuest,
    completions: completions * R.perCompletion,
    recited: recited * R.perRecited,
  };
  const xp = Object.values(xpParts).reduce((a, b) => a + b, 0);
  const lv = levelOf(xp);
  const today = localDay(now);
  // 이번 주(월요일 시작) 학습한 날
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
  const week = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
    const k = localDay(d);
    const t = days.get(k);
    return { day: k, minutes: t ? Math.floor(t.seconds / 60) : 0, studied: !!t && (t.seconds > 0 || t.sessions > 0 || t.wordSessions > 0), future: k > today };
  });
  const stats = {
    totalSessions: totalSessions + wordSessions, totalMinutes: Math.floor(totalSeconds / 60), bestStreak: p.streak?.best || 0,
    completions, recited, vocab: p.vocab || 0, correct, highlightSets: p.highlightSets || 0, questsDone,
  };
  const badges = BADGES.map((b) => { const v = b.value(stats); return { id: b.id, icon: b.icon, goal: b.goal, value: Math.min(v, b.goal), earned: v >= b.goal }; });
  const t0 = days.get(today);
  return {
    xp, xpParts, ...lv, title: titleOf(lv.level), nextTitle: TITLES.find((x) => x.level > lv.level) || null,
    quests: questOf(t0), todayMinutes: t0 ? Math.floor(t0.seconds / 60) : 0, goalMin,
    week, weekDays: week.filter((d) => d.studied).length, weekGoalDays: p.weekGoalDays || 5,
    badges, stats, streak: p.streak?.days || 0,
  };
}
