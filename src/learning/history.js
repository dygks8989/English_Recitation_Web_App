/**
 * 학습 이력 생성(SRS-STA-001, SRS-LRN-005/006/009, SRS-DAT-010).
 */
import { newId } from '../data/index.js';
import { groupUnits } from './evaluate.js';
import { countWords } from './autoBuild.js';

/** 무입력 구간 기준(SRS-STA-001): 5분 이상 활동이 없으면 그 구간을 학습 시간에서 뺀다. */
export const IDLE_LIMIT_MS = 5 * 60 * 1000;

/**
 * 순수 학습 시간 측정기. 사용자 입력·재생 진행 같은 활동마다 mark()를 부른다.
 * 직전 활동과의 간격이 5분 미만이면 더하고, 5분 이상이면 그 구간 전체를 뺀다.
 */
export class ActivityClock {
  /** @param {() => number} [nowFn] */
  constructor(nowFn = () => Date.now()) {
    this.nowFn = nowFn;
    this.reset();
  }

  /** 측정 다시 시작. */
  reset() {
    this.last = this.nowFn();
    this.activeMs = 0;
  }

  /** 활동 기록. */
  mark() {
    const t = this.nowFn();
    const d = t - this.last;
    if (d > 0 && d < IDLE_LIMIT_MS) this.activeMs += d;
    this.last = t;
  }

  /** 누적 순수 학습 시간(초). */
  get activeSeconds() { return Math.round(this.activeMs / 1000); }
}

/**
 * 단계 완료 시 이력 레코드를 만든다.
 * - 학습 단위 "문장별": 문장마다 1건(SRS-LRN-006), "묶음": 1건(SRS-LRN-005).
 * - 대상 텍스트·콘텐츠명 스냅샷을 함께 저장해 이후 수정·삭제와 무관하게 조회 결과가 같다(SRS-DAT-010).
 * @param {{ content: { id: string, name: string }, step: { id: string, step_type: string, settings: any },
 *           sentences: { id: string, text: string }[], startedAt: string, endedAt: string, activeSeconds: number,
 *           round: number, peekCount: number, recordings: { fileId: string, sentenceIds: string[] }[], attempts?: any[] }} p
 *   attempts: 평가형 단계의 시도(EvalSession.attempts). 주면 각 레코드의 score = 해당 대상의 마지막 시도(연습 제외)가 통과면 그 일치율이고
 *   ("다시" = 재평가: 통과 뒤 다시 해서 미달이면 미통과),
 *   시도의 history_id를 이 레코드 ID로 채운다(SRS-LRN-007, SRS-STA-004).
 * @returns {any[]}
 */
export function buildHistoryRecords(p) {
  const base = {
    content_id: p.content.id, step_id: p.step.id, method: p.step.step_type, content_name_snapshot: p.content.name,
    started_at: p.startedAt, ended_at: p.endedAt, score: null,
  };
  const attempts = p.attempts || [];
  const result = (ids) => ({
    round: p.round, repeat: p.step.settings.repeat, peek_count: p.peekCount,
    recordings: p.recordings.filter((r) => r.sentenceIds.some((s) => ids.includes(s))).map((r) => r.fileId),
    ...(attempts.length ? { attempts: attempts.filter((a) => ids.includes(a.sentence_ids[0])).length } : {}),
  });
  const records = buildRecords(p, base, result);
  // 시도 연결: 시도의 첫 문장을 대상에 포함하는 레코드
  for (const r of records) {
    const mine = attempts.filter((a) => r.target_ids.includes(a.sentence_ids[0]));
    mine.forEach((a) => { a.history_id = r.id; });
    const last = mine.filter((a) => !a.practice).at(-1);
    if (last?.passed) r.score = last.match_rate;
  }
  return records;
}

function buildRecords(p, base, result) {
  const units = groupUnits(p.step.groups, p.sentences);
  if (units && units.length > 1) {
    // 묶음별: 학습 시간을 단어 수 비율로 나눠 배분한다(합계 보존).
    const words = units.map((u) => u.reduce((n, i) => n + countWords(p.sentences[i].text), 0) || 1);
    const sum = words.reduce((a, b) => a + b, 0);
    let left = p.activeSeconds;
    return units.map((u, k) => {
      const secs = k === units.length - 1 ? left : Math.floor((p.activeSeconds * words[k]) / sum);
      left -= secs;
      const ss = u.map((i) => p.sentences[i]);
      const ids = ss.map((s) => s.id);
      return {
        ...base, id: newId(), target_type: ids.length === 1 ? 'sentence' : 'sentences', target_id: ids.length === 1 ? ids[0] : p.step.id,
        target_ids: ids, target_snapshot: ss.map((s) => s.text).join(' '), active_seconds: secs, result_json: result(ids),
      };
    });
  }
  if (p.step.settings.unit === 'bundle' || units || p.sentences.length <= 1) {
    const ids = p.sentences.map((s) => s.id);
    return [{
      ...base, id: newId(), target_type: p.sentences.length === 1 ? 'sentence' : 'sentences', target_id: p.sentences.length === 1 ? ids[0] : p.step.id,
      target_ids: ids, target_snapshot: p.sentences.map((s) => s.text).join(' '), active_seconds: p.activeSeconds, result_json: result(ids),
    }];
  }
  // 문장별: 학습 시간을 문장 수로 나눠 배분한다(합계 보존).
  const n = p.sentences.length;
  const per = Math.floor(p.activeSeconds / n);
  return p.sentences.map((s, i) => ({
    ...base, id: newId(), target_type: 'sentence', target_id: s.id, target_ids: [s.id], target_snapshot: s.text,
    active_seconds: per + (i < p.activeSeconds - per * n ? 1 : 0), result_json: result([s.id]),
  }));
}

/**
 * 퀴즈 풀이 완료 시 이력 1건과 문항 결과를 만든다(SRS-CNT-019, SRS-STA-001).
 * 정답률 = 정답 문항 / 출제 문항 × 100(반올림). 답하지 않은 문항은 오답으로 센다.
 * @param {{ content: { id: string, name: string }, items: any[], results: Map<string, { response: any, correct: boolean, rate: number | null, ms: number, hints?: any[] }>,
 *           startedAt: string, endedAt: string, activeSeconds: number, round: number, retryWrong: boolean }} p
 * @returns {{ record: any, attempts: any[], rate: number, correct: number, wrongIds: string[] }}
 */
export function buildQuizHistory(p) {
  const id = newId();
  const correct = p.items.filter((q) => p.results.get(q.id)?.correct).length;
  const rate = p.items.length ? Math.round((correct / p.items.length) * 100) : 0;
  const wrongIds = p.items.filter((q) => !p.results.get(q.id)?.correct).map((q) => q.id);
  const record = {
    id, content_id: p.content.id, step_id: null, method: 'quiz', content_name_snapshot: p.content.name,
    target_type: 'quiz', target_id: p.content.id, target_ids: [...new Set(p.items.flatMap((q) => q.sentence_ids))],
    target_snapshot: p.items.map((q) => q.answer).join('\n'), started_at: p.startedAt, ended_at: p.endedAt, active_seconds: p.activeSeconds,
    score: rate,
    result_json: { round: p.round, total: p.items.length, correct, wrong_ids: wrongIds, unanswered: p.items.filter((q) => !p.results.has(q.id)).length, retry_wrong: p.retryWrong },
  };
  const attempts = p.items.filter((q) => p.results.has(q.id)).map((q) => {
    const r = p.results.get(q.id);
    return {
      kind: 'quiz', id: newId(), quiz_id: q.id, history_id: id, content_id: p.content.id, quiz_type: q.quiz_type, sentence_ids: q.sentence_ids,
      vocabulary_id: q.payload?.vocabulary_id ?? null,
      response: r.response, is_correct: r.correct, match_rate: r.rate, response_ms: r.ms, hints: r.hints || [], created_at: p.endedAt,
    };
  });
  return { record, attempts, rate, correct, wrongIds };
}
