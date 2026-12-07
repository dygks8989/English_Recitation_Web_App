/**
 * 평가형 단계 진행(⑥ 범위 암송 말하기, ⑦ 첫 단어 단서 암송, ⑧ 쓰기 암송).
 * SRS-LRN-005~007, SRS-WRT-003~007, SRS-SPK-005~009/013.
 *
 * 처리 로직:
 * 1. 대상 문장을 학습 단위로 나눈다(문장별 = 문장 1개씩, 묶음 = 전체 1단위).
 * 2. 단위마다 입력(쓰기 입력 또는 STT 결과)을 제출하면 원문과 비교해 일치율을 낸다.
 *    일치율 ≥ 통과 기준(passRate)이면 통과 → next()로 다음 단위(마지막이면 다음 회차, 반복 충족 시 완료).
 *    미달이면 retry()로 같은 단위를 다시 한다. 단계 완료 조건 = 반복 횟수 충족 + 모든 단위 통과(SRS-LRN-007).
 * 3. "틀린 부분 다시"(practice): 직전 결과에서 오류가 있는 문장만 다시 출제한다. 빈칸 옵션이면 오류 단어를
 *    빈칸으로 바꾼 문장을 단서로 보여 준다. 연습은 오류가 없어지거나 사용자가 끝낼 때까지 반복하며,
 *    통과 판정에는 쓰지 않는다(끝나면 단위 입력으로 돌아간다).
 * 4. 모든 제출은 시도(attempt)로 모아 단계 완료 시 이력과 함께 저장한다.
 *
 * @typedef {'input'|'result'|'done'} EvalPhase
 * @typedef {{ phase: EvalPhase, unit: number, units: number, repeat: number, repeats: number,
 *             practice: { idxs: number[], blanks: boolean, cues: string[] } | null,
 *             last: import('./compare.js').CompareResult | null, passed: boolean }} EvalState
 */
import { compareTexts, errorSentences, blankedSentence, diffJson } from './compare.js';
import { newId, now } from '../data/index.js';

export class EvalSession {
  /**
   * @param {{ kind: 'write'|'speak', step: { id: string, content_id?: string, settings: any },
   *           sentences: { id: string, text: string }[], unitIndex?: number,
   *           compare?: { strict?: boolean, ignoreFillers?: boolean } }} p
   */
  constructor(p) {
    this.kind = p.kind;
    this.step = p.step;
    this.settings = p.step.settings;
    this.sentences = p.sentences;
    this.compareOpt = { ...p.compare, speech: p.kind === 'speak' };
    this.unitList = this.settings.unit === 'bundle' ? [p.sentences.map((_, i) => i)] : p.sentences.map((_, i) => [i]);
    /** @type {any[]} */
    this.attempts = [];
    /** @type {import('./compare.js').CompareResult | null} 마지막 단위(연습 제외) 결과 */
    this.unitResult = null;
    const unit = Math.max(0, Math.min(p.unitIndex || 0, this.unitList.length - 1));
    /** @type {EvalState} */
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
    const targets = this.targets;
    const res = compareTexts(targets.map((s) => s.text), text, this.compareOpt);
    const practice = !!this.state.practice;
    const passed = !practice && res.rate >= this.settings.passRate;
    const attempt = {
      id: newId(), kind: this.kind, content_id: this.step.content_id, step_id: this.step.id, history_id: null,
      sentence_id: targets[0]?.id, sentence_ids: targets.map((s) => s.id),
      [this.kind === 'write' ? 'input_text' : 'stt_text']: text,
      diff_json: diffJson(res), match_rate: res.rate, passed, practice, round_repeat: this.state.repeat,
      created_at: now(), ...extra,
    };
    if (this.kind === 'speak' && !('pron_scores_json' in attempt)) attempt.pron_scores_json = null;
    this.attempts.push(attempt);
    if (!practice) this.unitResult = res;
    this.set({ phase: 'result', last: res, passed: practice ? this.state.passed : passed });
    return attempt;
  }

  /** 같은 문제를 다시(재입력·재녹음). */
  retry() {
    if (this.state.phase === 'done') return;
    this.set({ phase: 'input' });
  }

  /** 직전 결과에 오류가 남아 있는지. */
  get hasErrors() { return !!this.state.last && errorSentences(this.state.last).length > 0; }

  /**
   * 틀린 부분 다시(SRS-WRT-007, SRS-SPK-013): 직전 결과의 오류 문장만 출제한다.
   * @param {{ blanks?: boolean }} [opt] blanks: 오류 단어를 빈칸으로 바꾼 문장을 단서로 제공
   * @returns {boolean} 출제할 오류가 있으면 true
   */
  practiceErrors(opt = {}) {
    const res = this.state.last;
    if (!res || this.state.phase !== 'result') return false;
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
    const { unit, units, repeat, repeats } = this.state;
    if (unit + 1 < units) { this.set({ unit: unit + 1, phase: 'input', last: null, passed: false }); return false; }
    if (repeats === 0 || repeat + 1 < repeats) { this.set({ unit: 0, repeat: repeat + 1, phase: 'input', last: null, passed: false }); return false; }
    this.set({ phase: 'done' });
    return true;
  }

  /** 단위 이동(이전·다음 단위 버튼, 통과 여부와 무관). */
  goUnit(i) {
    const unit = Math.max(0, Math.min(i, this.state.units - 1));
    this.set({ unit, phase: 'input', practice: null, last: null, passed: false });
  }

  /** @param {Partial<EvalState>} patch */
  set(patch) { this.state = { ...this.state, ...patch }; }
}
