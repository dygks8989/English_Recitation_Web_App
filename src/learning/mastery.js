/**
 * 숙련도·복습 일정·취약 문장 규칙(SRS-STA-003/005/006, DEC-011). 저장소를 쓰지 않는 순수 함수만 둔다.
 *
 * 처리 로직:
 * 1. 문장 숙련도(0~5): 평가 1회의 일치율이 95 이상이면 +1, 80 이상 95 미만이면 유지, 80 미만이면 −1.
 *    단어 숙련도: 정답 +1, 오답 −1. 둘 다 0~5로 자른다.
 * 2. 다음 복습일 = 평가한 날(기기 시간대)의 0시 + 숙련도별 간격(0: 당일, 1: 1일, 2: 3일, 3: 7일, 4: 14일, 5: 30일).
 *    next_review_at ≤ 지금이면 "오늘의 복습" 대상(기한 경과 포함).
 * 3. 취약 문장: 최근 5회 중 80 미만이 3회 이상이거나 최근 2회 연속 80 미만이면 취약, 취약 상태에서는
 *    최근 3회 연속 90 이상이 되어야 해제한다.
 * 4. 평가 1회 = 이력 저장 1번(단계 완료 또는 퀴즈 풀이 1회)에서 문장마다 점수 1개:
 *    평가형 단계는 그 문장의 첫 본 시도(연습 제외) 일치율(미달이라 통과하려고 다시 한 결과가 아니라 처음 떠올린 결과).
 *    다만 재평가 시도(retake: 통과한 뒤 "다시", 또는 패키지 평가의 "다시")는 그 결과로 바꾼다,
 *    퀴즈는 그 문장을 쓴 문항 점수의 평균(일치율형은 일치율, 나머지는 정답 100·오답 0).
 */

export const MASTERY_MAX = 5;
/** 숙련도 이 값 이상이면 "학습 완료"(STA-003). */
export const MASTERY_DONE = 3;
/** 숙련도별 복습 간격(일, STA-006). */
export const REVIEW_INTERVALS = Object.freeze([0, 1, 3, 7, 14, 30]);
/** 숙련도 판정 경계(STA-003). */
export const MASTERY_RATES = Object.freeze({ up: 95, keep: 80 });
/** 취약 문장 규칙(STA-005). */
export const WEAK_RULES = Object.freeze({ recent: 5, low: 80, lowCount: 3, lowStreak: 2, release: 90, releaseStreak: 3 });

const clamp = (m) => Math.max(0, Math.min(MASTERY_MAX, Math.round(Number(m) || 0)));

/**
 * 문장 평가 1회 반영 후 숙련도.
 * @param {number} mastery
 * @param {number} rate 일치율(0~100)
 */
export function nextSentenceMastery(mastery, rate) {
  const m = clamp(mastery);
  if (rate >= MASTERY_RATES.up) return clamp(m + 1);
  if (rate >= MASTERY_RATES.keep) return m;
  return clamp(m - 1);
}

/**
 * 단어 문제 1회 반영 후 숙련도.
 * @param {number} mastery
 * @param {boolean} correct
 */
export const nextWordMastery = (mastery, correct) => clamp(clamp(mastery) + (correct ? 1 : -1));

/**
 * 기기 시간대 기준 그날 0시.
 * @param {Date | string | number} at
 */
export function startOfDay(at) {
  const d = new Date(at);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/**
 * 다음 복습 일시(ISO). 평가한 날 0시 + 간격 일수(일광 절약 시간에도 날짜 기준으로 더한다).
 * @param {number} mastery
 * @param {Date | string | number} at 평가 일시
 */
export function nextReviewAt(mastery, at) {
  const d = startOfDay(at);
  d.setDate(d.getDate() + REVIEW_INTERVALS[clamp(mastery)]);
  return d.toISOString();
}

/**
 * 복습할 때가 됐는지(기한 경과 포함).
 * @param {string | null | undefined} next next_review_at
 * @param {Date} [now]
 */
export const isDue = (next, now = new Date()) => !!next && new Date(next).getTime() <= now.getTime();

/**
 * 최근 점수로 취약 여부를 정한다.
 * @param {number[]} recent 오래된 것 → 최근 순, 최대 5개
 * @param {boolean} wasWeak 직전 취약 여부
 */
export function judgeWeak(recent, wasWeak) {
  const r = recent.slice(-WEAK_RULES.recent);
  if (wasWeak) {
    const tail = r.slice(-WEAK_RULES.releaseStreak);
    return !(tail.length === WEAK_RULES.releaseStreak && tail.every((x) => x >= WEAK_RULES.release));
  }
  const lows = r.filter((x) => x < WEAK_RULES.low).length;
  const tail = r.slice(-WEAK_RULES.lowStreak);
  return lows >= WEAK_RULES.lowCount || (tail.length === WEAK_RULES.lowStreak && tail.every((x) => x < WEAK_RULES.low));
}

/**
 * 문장 숙련도 레코드(sentence_mastery)에 평가 1회를 반영한 새 레코드.
 * @param {any | null} rec 기존 레코드(없으면 숙련도 0에서 시작)
 * @param {string} sentenceId
 * @param {number} rate
 * @param {string} at 평가 일시(ISO)
 * @returns {{ sentence_id: string, mastery: number, is_weak: 0|1, next_review_at: string, recent_scores_json: number[], eval_count: number, last_rate: number, evaluated_at: string }}
 */
export function applySentenceScore(rec, sentenceId, rate, at) {
  const r = Math.round(Number(rate) * 10) / 10;
  const mastery = nextSentenceMastery(rec?.mastery ?? 0, r);
  const recent = [...(rec?.recent_scores_json || []), r].slice(-WEAK_RULES.recent);
  return {
    sentence_id: sentenceId, mastery, is_weak: judgeWeak(recent, !!rec?.is_weak) ? 1 : 0, next_review_at: nextReviewAt(mastery, at),
    recent_scores_json: recent, eval_count: (rec?.eval_count || 0) + 1, last_rate: r, evaluated_at: at,
  };
}

/**
 * 단어에 문제 결과 1회를 반영한 숙련도·다음 복습일.
 * @param {number} mastery 반영 전 숙련도
 * @param {boolean} correct
 * @param {string} at
 */
export function applyWordResult(mastery, correct, at) {
  const m = nextWordMastery(mastery, correct);
  return { mastery: m, next_review_at: nextReviewAt(m, at) };
}

/**
 * 이력 저장 1번에 딸린 시도에서 문장별 평가 점수를 뽑는다(처리 로직 4).
 * @param {any[]} attempts kind write|speak|blank|quiz
 * @returns {Map<string, number>} sentence_id → 점수
 */
export function sessionScores(attempts) {
  const last = new Map();
  const quiz = new Map();
  for (const a of attempts) {
    if (a.kind === 'quiz') {
      if (!a.sentence_ids?.length) continue;
      const rate = a.match_rate != null ? Number(a.match_rate) : a.is_correct ? 100 : 0;
      for (const id of a.sentence_ids) {
        const q = quiz.get(id) || { sum: 0, n: 0 };
        q.sum += rate; q.n++;
        quiz.set(id, q);
      }
    } else if (!a.practice && a.match_rate != null) {
      for (const id of a.sentence_ids || []) if (!last.has(id) || a.retake) last.set(id, Number(a.match_rate));
    }
  }
  const out = new Map(last);
  for (const [id, q] of quiz) if (!out.has(id)) out.set(id, Math.round((q.sum / q.n) * 10) / 10);
  return out;
}

/**
 * 퀴즈 단어 문항(뜻·단어 맞히기) 결과: vocabulary_id → 정답 여부(같은 단어가 여럿이면 모두 맞아야 정답).
 * @param {any[]} attempts
 * @returns {Map<string, boolean>}
 */
export function sessionWordResults(attempts) {
  const out = new Map();
  for (const a of attempts) {
    if (a.kind !== 'quiz' || !a.vocabulary_id) continue;
    out.set(a.vocabulary_id, (out.get(a.vocabulary_id) ?? true) && !!a.is_correct);
  }
  return out;
}

/**
 * 숙련도 표시 상태.
 * @param {number | null | undefined} mastery
 * @returns {'new'|'learning'|'done'}
 */
export const masteryState = (mastery) => (mastery == null ? 'new' : mastery >= MASTERY_DONE ? 'done' : 'learning');

/**
 * 남은 학습 기록으로 숙련도를 처음부터 다시 계산한다(SRS-SEC-009 이력 삭제 후).
 * 처리: ① 시도를 이력(history_id)별로 묶어 이력의 종료 일시 순으로 놓는다. 한 번의 저장(addHistory)에서 나온
 *  여러 이력은 문장이 겹치지 않으므로 이력 단위로 나눠 반영해도 결과가 같다.
 * ② 단어 사건 = 퀴즈 이력의 단어 문항 결과(sessionWordResults, 이력 종료 일시) + 단어 학습 본 출제(round 0, 생성 일시).
 * ③ 모든 사건을 시간 순으로 applySentenceScore·applyWordResult에 차례로 넣는다(같은 시각은 문장 → 단어 순).
 * @param {{ history: any[], attempts: any[], wordResults: any[] }} data attempts는 kind(write|speak|blank|quiz) 포함
 * @returns {{ sentences: Map<string, any>, words: Map<string, { mastery: number, next_review_at: string }> }}
 *   sentences: sentence_mastery 레코드, words: 사건이 있는 단어의 숙련도(없는 단어는 초기 상태로 되돌린다)
 */
export function replayMastery(data) {
  const ended = new Map(data.history.map((h) => [h.id, h.ended_at || h.started_at || '']));
  const bySession = new Map();
  for (const a of data.attempts) {
    if (!a.history_id || !ended.has(a.history_id)) continue;
    if (!bySession.has(a.history_id)) bySession.set(a.history_id, []);
    bySession.get(a.history_id).push(a);
  }
  /** @type {{ at: string, order: number, run: () => void }[]} */
  const events = [];
  const sentences = new Map();
  const words = new Map();
  const word = (vid, ok, at) => words.set(vid, applyWordResult(words.get(vid)?.mastery ?? 0, ok, at));
  for (const [hid, list] of bySession) {
    const at = ended.get(hid);
    events.push({ at, order: 0, run: () => {
      for (const [id, rate] of sessionScores(list)) sentences.set(id, applySentenceScore(sentences.get(id) || null, id, rate, at));
      for (const [vid, ok] of sessionWordResults(list)) word(vid, ok, at);
    } });
  }
  for (const r of data.wordResults) if ((r.round ?? 0) === 0) events.push({ at: r.created_at, order: 1, run: () => word(r.vocabulary_id, !!r.is_correct, r.created_at) });
  events.sort((a, b) => a.at.localeCompare(b.at) || a.order - b.order);
  for (const e of events) e.run();
  return { sentences, words };
}
