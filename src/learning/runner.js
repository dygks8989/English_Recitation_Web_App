/**
 * 단계 실행기(①~⑤, SRS-LRN-001~006).
 *
 * 처리 로직:
 * 1. 대상 문장을 학습 단위로 나눈다. 문장별(sentence)이면 문장 1개씩, 묶음(bundle)이면 전체를 1단위로 한다.
 * 2. 반복 회차(repeat, 0=무한)마다 단위를 순서대로 진행한다. 한 단위는 단위 재생 회차(pass)를 차례로 한다:
 *    먼저 듣기(listenFirst, 따라 읽기 유형만, 대기 없음) 1회 + 단위 반복(unitRepeat)회. 회차가 2개 이상이고 hideLast면
 *    마지막 회차는 원문을 숨긴다(state.hidden — 화면이 원문을 DOM에서 뺀다).
 *    - 재생: 단위 안의 문장을 차례로 읽는다(문장 사이 gapMs). 실제 재생 시간을 now()로 측정해 합산한다.
 *      브라우저 TTS는 음성 길이를 미리 알 수 없으므로 "음성 길이" = 측정한 재생 시간이다.
 *    - 대기(따라 읽기 유형): 음성 길이 × waitFactor 동안 남은 시간을 100ms 간격으로 알린다. 녹음 옵션이면 대기 동안 녹음한다.
 *    - autoAdvance가 false인 유형(④)은 대기 후 'ready'에서 멈추고, 사용자가 next()를 누르면 다음 단위로 간다.
 * 3. 마지막 회차의 마지막 단위가 끝나면 'done'.
 * 일시정지·이동·다시 듣기는 runId를 올려 진행 중인 루프를 무효화하고, 현재 단위 처음부터 다시 시작한다.
 *
 * @typedef {'idle'|'playing'|'waiting'|'ready'|'paused'|'done'} Phase
 * @typedef {{ phase: Phase, unit: number, units: number, sentence: number, repeat: number, repeats: number,
 *             remainingMs: number, waitMs: number, voiceMs: number, recording: boolean,
 *             pass: number, passes: number, hidden: boolean }} RunnerState
 */
import { getStepType } from './stepTypes.js';

export const WAIT_TICK_MS = 100;

export class StepRunner {
  /**
   * @param {{ speak: (text: string, rate: number) => { done: Promise<void>, cancel: () => void },
   *           sleep?: (ms: number) => Promise<void>, now?: () => number,
   *           recorder?: { start: () => Promise<void>, stop: () => Promise<Blob | null>, release?: () => void } | null,
   *           onState?: (s: RunnerState) => void,
   *           onRecording?: (blob: Blob, sentenceIds: string[]) => void,
   *           onRecordError?: (err: any) => void,
   *           onDone?: () => void }} deps
   */
  constructor(deps) {
    this.deps = deps;
    this.sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = deps.now || (() => performance.now());
    this.runId = 0;
    this.handle = null;
    this.recording = false;
    /** @type {RunnerState} */
    this.state = { phase: 'idle', unit: 0, units: 0, sentence: 0, repeat: 0, repeats: 1, remainingMs: 0, waitMs: 0, voiceMs: 0, recording: false, pass: 0, passes: 1, hidden: false };
  }

  /**
   * 단계를 불러온다.
   * @param {{ step_type: string, settings: any }} step
   * @param {{ id: string, text: string }[]} sentences 대상 문장(학습 순서)
   * @param {number} [unitIndex] 이어하기 위치
   */
  load(step, sentences, unitIndex = 0) {
    this.stopActivity();
    this.type = getStepType(step.step_type);
    this.settings = step.settings;
    this.sentences = sentences;
    // 학습 단위: 문장별이면 [[0],[1],...], 묶음이면 [[0,1,...]]
    this.unitList = this.settings.unit === 'bundle' ? [sentences.map((_, i) => i)] : sentences.map((_, i) => [i]);
    const units = this.unitList.length;
    const unit = Math.max(0, Math.min(unitIndex, units - 1));
    // 단위 재생 회차: true = 따라 읽기 대기 있음
    const rep = Math.max(1, this.settings.unitRepeat || 1);
    this.passList = [...(this.type.wait && this.settings.listenFirst ? [false] : []), ...Array(rep).fill(this.type.wait)];
    this.set({ phase: 'idle', unit, units, sentence: this.unitList[unit]?.[0] ?? 0, repeat: 0, repeats: this.settings.repeat, remainingMs: 0, waitMs: 0, voiceMs: 0, pass: 0, passes: this.passList.length, hidden: false });
  }

  /** 현재 단위부터 재생 시작(재개). */
  start() {
    if (!this.unitList.length) return;
    if (this.state.phase === 'done') this.set({ unit: 0, repeat: 0 });
    this.run();
  }

  /** 일시정지: 진행 중 재생·대기·녹음을 멈춘다. */
  pause() {
    if (!['playing', 'waiting'].includes(this.state.phase)) return;
    this.stopActivity();
    this.set({ phase: 'paused', remainingMs: 0 });
  }

  /** 재생/일시정지 전환. */
  toggle() {
    if (this.state.phase === 'playing' || this.state.phase === 'waiting') this.pause();
    else this.start();
  }

  /** 현재 단위 다시 듣기. */
  replay() { this.stopActivity(); this.run(); }

  /** 다음 단위(마지막이면 다음 회차 또는 완료). */
  next() {
    if (this.state.phase === 'done') return;
    this.stopActivity();
    if (this.advance()) this.run();
  }

  /** 이전 단위. */
  prev() {
    this.stopActivity();
    const unit = Math.max(0, this.state.unit - 1);
    this.set({ unit, sentence: this.unitList[unit][0], pass: 0, hidden: false });
    this.run();
  }

  /** 정리(화면 이탈). */
  dispose() {
    this.stopActivity();
    this.deps.recorder?.release?.();
  }

  /** 회차 k에서 원문을 숨기는지. */
  hiddenAt(k) { return !!this.settings.hideLast && this.passList.length > 1 && k === this.passList.length - 1; }

  /** @param {Partial<RunnerState>} patch */
  set(patch) {
    this.state = { ...this.state, ...patch, recording: this.recording };
    this.deps.onState?.(this.state);
  }

  stopActivity() {
    this.runId++;
    this.handle?.cancel();
    this.handle = null;
    if (this.recording) {
      this.recording = false;
      this.deps.recorder?.stop(); // 중단된 녹음은 버린다
    }
  }

  /**
   * 다음 단위로 위치를 옮긴다.
   * @returns {boolean} 더 진행할 단위가 있으면 true(없으면 done 처리)
   */
  advance() {
    const { unit, units, repeat, repeats } = this.state;
    if (unit + 1 < units) { this.set({ unit: unit + 1, sentence: this.unitList[unit + 1][0], pass: 0, hidden: false }); return true; }
    if (repeats === 0 || repeat + 1 < repeats) { this.set({ unit: 0, sentence: this.unitList[0][0], repeat: repeat + 1, pass: 0, hidden: false }); return true; }
    this.set({ phase: 'done', remainingMs: 0, pass: 0, hidden: false });
    this.deps.onDone?.();
    return false;
  }

  async run() {
    const id = ++this.runId;
    const alive = () => id === this.runId;
    const { rate, gapMs, waitFactor, record } = this.settings;
    for (;;) {
      const idxs = this.unitList[this.state.unit];
      for (let pass = 0; pass < this.passList.length; pass++) {
        const follow = this.passList[pass];
        if (pass > 0 && gapMs > 0) { await this.sleep(gapMs); if (!alive()) return; }
        // ---- 재생 ----
        let voiceMs = 0;
        for (let k = 0; k < idxs.length; k++) {
          this.set({ phase: 'playing', sentence: idxs[k], remainingMs: 0, waitMs: 0, pass, hidden: this.hiddenAt(pass) });
          const t0 = this.now();
          this.handle = this.deps.speak(this.sentences[idxs[k]].text, rate);
          try { await this.handle.done; } catch { /* 재생 오류는 화면이 알린다. 다음 문장으로 계속 */ }
          if (!alive()) return;
          voiceMs += this.now() - t0;
          if (k < idxs.length - 1 && gapMs > 0) { await this.sleep(gapMs); if (!alive()) return; }
        }
        if (!follow) continue;
        // ---- 따라 읽기 대기 ----
        const waitMs = Math.round(voiceMs * waitFactor);
        this.set({ phase: 'waiting', waitMs, voiceMs: Math.round(voiceMs), remainingMs: waitMs });
        if (record && this.deps.recorder) {
          try {
            await this.deps.recorder.start();
            if (!alive()) { this.deps.recorder.stop(); return; }
            this.recording = true;
            this.set({});
          } catch (err) {
            if (!alive()) return;
            this.deps.onRecordError?.(err);
          }
        }
        const end = this.now() + waitMs;
        for (let left = waitMs; left > 0; left = end - this.now()) {
          this.set({ remainingMs: Math.max(0, Math.round(left)) });
          await this.sleep(Math.min(WAIT_TICK_MS, left));
          if (!alive()) return;
        }
        if (this.recording) {
          this.recording = false;
          const blob = await this.deps.recorder.stop();
          if (blob) this.deps.onRecording?.(blob, idxs.map((i) => this.sentences[i].id));
          if (!alive()) return;
        }
        this.set({ remainingMs: 0 });
      }
      if (this.type.wait && !this.type.autoAdvance) { this.set({ phase: 'ready' }); return; }
      if (!this.advance()) return;
      if (gapMs > 0) { await this.sleep(gapMs); if (!alive()) return; }
    }
  }
}
