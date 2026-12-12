/**
 * 평가형 단계 진행(⑥ 범위 암송 말하기, ⑦ 첫 단어 단서 암송, ⑧ 쓰기 암송, ⑨ 빈칸 채우기).
 * SRS-LRN-005~007, SRS-WRT-003~007, SRS-SPK-005~009/013, SRS-BLK-005~008.
 *
 * 처리 로직:
 * 1. 대상 문장을 학습 단위로 나눈다(문장별 = 문장 1개씩, 묶음 = 전체 1단위).
 * 2. 단위마다 입력(쓰기 입력 또는 STT 결과)을 제출하면 원문과 비교해 일치율을 낸다.
 *    일치율 ≥ 통과 기준(passRate)이면 통과 → next()로 다음 단위(마지막이면 다음 회차, 반복 충족 시 완료).
 *    미달이면 retry()로 같은 단위를 다시 한다. 단계 완료 조건 = 반복 횟수 충족 + 모든 단위 통과(SRS-LRN-007).
 *    조건 allowSkip이면 미달 단위도 skip()으로 넘어갈 수 있다(시도는 미통과로 남는다).
 * 3. "틀린 부분 다시"(practice): 직전 결과에서 오류가 있는 문장만 다시 출제한다. 빈칸 옵션이면 오류 단어를
 *    빈칸으로 바꾼 문장을 단서로 보여 준다. 연습은 오류가 없어지거나 사용자가 끝낼 때까지 반복하며,
 *    통과 판정에는 쓰지 않는다(끝나면 단위 입력으로 돌아간다).
 * 4. 모든 제출은 시도(attempt)로 모아 단계 완료 시 이력과 함께 저장한다.
 * 5. 빈칸(kind 'blank'): 입력은 대상 문장별 빈칸 입력 배열. 빈칸마다 정답 비교(BLK-006)하고,
 *    단위 정답률 = 맞힌 빈칸 수 / 전체 빈칸 수 × 100(소수 첫째 자리)을 통과 기준과 비교한다. "틀린 부분 다시"는 없다.
 *
 * @typedef {'input'|'result'|'done'} EvalPhase
 * @typedef {{ phase: EvalPhase, unit: number, units: number, repeat: number, repeats: number,
 *             practice: { idxs: number[], blanks: boolean, cues: string[] } | null,
 *             last: import('./compare.js').CompareResult | null, passed: boolean }} EvalState
 */
import { compareTexts, errorSentences, blankedSentence, diffJson } from './compare.js';
import { gradeBlanks } from './blanks.js';
import { newId, now } from '../data/index.js';

/** 묶음 암송의 최대 녹음 시간 상한(SRS-SPK-002). */
export const RECORD_LIMIT_MAX_MS = 900000;

/**
 * 단위의 최대 녹음 시간(SRS-SPK-002): 기본은 설정값, 여러 문장(묶음) 암송은 단어 수로 예상한 길이
 * (단어 수 ÷ 2.2 단어/초 × 1.5)가 더 길면 그 길이까지(최대 900초).
 * @param {number} words 대상 단어 수
 * @param {number} sentences 대상 문장 수
 * @param {number} baseMs 설정의 최대 녹음 시간
 */
export function recordLimitMs(words, sentences, baseMs) {
  if (sentences < 2) return baseMs;
  const est = Math.round((words / 2.2) * 1.5 * 1000);
  return Math.max(baseMs, Math.min(RECORD_LIMIT_MAX_MS, est));
}

/**
 * 묶음(문장 ID 배열들) → 단위 목록(대상 문장 번호 배열들). 없는 ID는 빼고 빈 묶음은 버린다.
 * @param {string[][] | undefined} groups
 * @param {{ id: string }[]} sentences
 * @returns {number[][] | null} groups가 없거나 남는 묶음이 없으면 null
 */
export function groupUnits(groups, sentences) {
  if (!Array.isArray(groups)) return null;
  const at = new Map(sentences.map((s, i) => [s.id, i]));
  const out = groups.map((g) => g.map((id) => at.get(id)).filter((i) => i != null)).filter((g) => g.length);
  return out.length ? out : null;
}

export class EvalSession {
  /**
   * @param {{ kind: 'write'|'speak'|'blank', step: { id: string, content_id?: string, settings: any },
   *           sentences: { id: string, text: string }[], unitIndex?: number,
   *           blanks?: { quizId: string, answers: string[] }[],
   *           compare?: { strict?: boolean, ignoreFillers?: boolean } }} p
   *   blanks: kind 'blank'일 때 sentences와 같은 순서의 문장별 빈칸 정답
   *   step.groups: 문장 ID 배열의 배열이면 그 묶음 하나하나가 단위(패키지 평가의 작은·큰 묶음, settings.unit보다 우선)
   */
  constructor(p) {
    this.kind = p.kind;
    this.step = p.step;
    this.settings = p.step.settings;
    this.sentences = p.sentences;
    this.blanks = p.blanks || [];
    this.compareOpt = { ...p.compare, speech: p.kind === 'speak' };
    this.unitList = groupUnits(p.step.groups, p.sentences)
      || (this.settings.unit === 'bundle' ? [p.sentences.map((_, i) => i)] : p.sentences.map((_, i) => [i]));
    /** @type {any[]} */
    this.attempts = [];
    /** @type {import('./compare.js').CompareResult | null} 마지막 단위(연습 제외) 결과 */
    this.unitResult = null;
    const unit = Math.max(0, Math.min(p.unitIndex || 0, this.unitList.length - 1));
    /** @type {EvalState} */
    /** 다음 시도가 재평가인지(retry 참고). */
    this.retake = false;
    this.state = { phase: 'input', unit, units: this.unitList.length, repeat: 0, repeats: this.settings.repeat, practice: null, last: null, passed: false };
  }

  /** 현재 출제 문장 번호(대상 문장 배열 기준). */
  get targetIdxs() {
    return this.state.practice ? this.state.practice.idxs : this.unitList[this.state.unit];
  }

  /** 현재 출제 문장. */
  get targets() { return this.targetIdxs.map((i) => this.sentences[i]); }

  /** 진행 위치(문장 m/M 표시용): 현재 단위의 첫 문장 번호. */
  get sentenceIndex() { return this.unitList[this.state.unit][0]; }

  /**
   * 입력을 제출해 비교한다.
   * @param {string} text 쓰기 입력 또는 STT 결과
   * @param {Record<string, any>} [extra] 시도 레코드에 덧붙일 값(play_count, recording_path, stt_confidence …)
   * @returns {any} 시도 레코드
   */
  submit(text, extra = {}) {
    if (this.state.phase !== 'input') throw new Error('not accepting input');
    if (this.kind === 'blank') return this.submitBlanks(/** @type {any} */ (text), extra);
    const targets = this.targets;
    const res = compareTexts(targets.map((s) => s.text), text, this.compareOpt);
    const practice = !!this.state.practice;
    const passed = !practice && res.rate >= this.settings.passRate;
    const attempt = {
      id: newId(), kind: this.kind, content_id: this.step.content_id, step_id: this.step.id, history_id: null,
      sentence_id: targets[0]?.id, sentence_ids: targets.map((s) => s.id),
      [this.kind === 'write' ? 'input_text' : 'stt_text']: text,
      diff_json: diffJson(res), match_rate: res.rate, passed, practice, round_repeat: this.state.repeat,
      retake: !practice && !!this.retake, created_at: now(), ...extra,
    };
    if (this.kind === 'speak' && !('pron_scores_json' in attempt)) attempt.pron_scores_json = null;
    this.attempts.push(attempt);
    if (!practice) this.unitResult = res;
    this.set({ phase: 'result', last: res, passed: practice ? this.state.passed : passed });
    return attempt;
  }

  /**
   * 빈칸 제출(BLK-006).
   * @param {string[][]} inputs 대상 문장별 빈칸 입력
   * @param {Record<string, any>} [extra] hints 등
   */
  submitBlanks(inputs, extra = {}) {
    const idxs = this.targetIdxs;
    const per = idxs.map((i, k) => ({ ...gradeBlanks(this.blanks[i]?.answers || [], inputs[k] || [], !!this.compareOpt.strict), inputs: inputs[k] || [] }));
    const total = per.reduce((n, x) => n + x.total, 0);
    const correct = per.reduce((n, x) => n + x.correct, 0);
    const rate = total ? Math.round((correct / total) * 1000) / 10 : 100;
    const passed = rate >= this.settings.passRate;
    const res = { kind: 'blank', rate, correct, total, sentences: per };
    const attempt = {
      id: newId(), kind: 'blank', quiz_id: this.blanks[idxs[0]]?.quizId ?? null, content_id: this.step.content_id, step_id: this.step.id, history_id: null,
      sentence_id: this.sentences[idxs[0]]?.id, sentence_ids: idxs.map((i) => this.sentences[i].id),
      response: inputs, is_correct: rate === 100, match_rate: rate, passed, practice: false, round_repeat: this.state.repeat,
      retake: !!this.retake, created_at: now(), ...extra,
    };
    this.attempts.push(attempt);
    this.unitResult = /** @type {any} */ (res);
    this.set({ phase: 'result', last: /** @type {any} */ (res), passed });
    return attempt;
  }

  /**
   * 같은 문제를 다시(재입력·재녹음). 통과한 뒤 다시 하거나 재평가 설정(settings.reevaluate, 패키지 평가)이면
   * 다음 시도는 재평가(retake: true)라서 숙련도 점수를 그 결과로 바꾼다. 미달이라 통과하려고 다시 하는 것은
   * 학습 과정이므로 처음 결과가 점수로 남는다(mastery.sessionScores).
   */
  retry() {
    if (this.state.phase === 'done') return;
    this.retake = !!(this.state.passed || this.settings.reevaluate);
    this.set({ phase: 'input' });
  }

  /** 직전 결과에 오류가 남아 있는지. */
  get hasErrors() {
    const last = this.state.last;
    if (!last) return false;
    return this.kind === 'blank' ? last.rate < 100 : errorSentences(last).length > 0;
  }

  /**
   * 오류 문장만 연습 출제(통과 판정에 쓰지 않음). 0.24.0부터 평가 화면은 쓰지 않고 "다시"(retry = 재평가)만 둔다(SRS-WRT-007).
   * @param {{ blanks?: boolean }} [opt] blanks: 오류 단어를 빈칸으로 바꾼 문장을 단서로 제공
   * @returns {boolean} 출제할 오류가 있으면 true
   */
  practiceErrors(opt = {}) {
    const res = this.state.last;
    if (!res || this.state.phase !== 'result' || this.kind === 'blank') return false;
    const sents = errorSentences(res);
    if (!sents.length) return false;
    const base = this.targetIdxs;
    this.set({
      phase: 'input',
      practice: { idxs: sents.map((k) => base[k]), blanks: !!opt.blanks, cues: opt.blanks ? sents.map((k) => blankedSentence(res, k)) : [] },
    });
    return true;
  }

  /** 연습을 끝내고 단위 입력으로 돌아간다(이미 통과했다면 결과 상태를 유지해 다음으로 갈 수 있다). */
  endPractice() {
    this.set({ practice: null, phase: this.state.passed ? 'result' : 'input', last: this.state.passed ? this.unitResult : null });
  }

  /**
   * 통과한 단위에서 다음으로.
   * @returns {boolean} 단계가 끝났으면 true
   */
  next() {
    if (!this.state.passed || this.state.practice) return false;
    return this.forward();
  }

  /** 미달 단위를 넘어갈 수 있는지(조건 allowSkip, SRS-CNT-009·LRN-007). */
  get canSkip() {
    return !!this.settings.allowSkip && this.state.phase === 'result' && !this.state.passed && !this.state.practice;
  }

  /**
   * 미달 단위 넘어가기(미통과 시도는 그대로 기록된다).
   * @returns {boolean} 단계가 끝났으면 true
   */
  skip() {
    if (!this.canSkip) return false;
    return this.forward();
  }

  /** 다음 단위·회차로(마지막이면 완료). */
  forward() {
    const { unit, units, repeat, repeats } = this.state;
    if (unit + 1 < units) { this.set({ unit: unit + 1, phase: 'input', last: null, passed: false }); return false; }
    if (repeats === 0 || repeat + 1 < repeats) { this.set({ unit: 0, repeat: repeat + 1, phase: 'input', last: null, passed: false }); return false; }
    this.set({ phase: 'done' });
    return true;
  }

  /** 단위 이동(이전·다음 단위 버튼, 통과 여부와 무관). */
  goUnit(i) {
    const unit = Math.max(0, Math.min(i, this.state.units - 1));
    this.retake = false;
    this.set({ unit, phase: 'input', practice: null, last: null, passed: false });
  }

  /** @param {Partial<EvalState>} patch */
  set(patch) { this.state = { ...this.state, ...patch }; }
}
