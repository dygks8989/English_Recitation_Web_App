/**
 * 문장 재생기(SRS-AUD-002~007/009~012).
 * 문장 목록을 순서대로 재생하고 상태 변화를 알린다. 실제 소리는 TTSProvider.speak()가 낸다.
 *
 * 반복(AUD-009~011): count 1~99 또는 0(무한), mode 'each'(문장별 n회 반복 후 다음 문장) | 'range'(범위 전체를 n회).
 * 문장 하나만 재생하면 두 방식이 같다(AUD-009 문장 반복). 회차(round)는 1부터 세어 onChange로 알린다.
 * 무한 반복은 사용자가 정지할 때까지 계속하며, 회차마다 새 상태를 쌓지 않는다(메모리 일정, AUD-011).
 */

/** @typedef {{ id: string, text: string }} PlayItem */
/** @typedef {'idle'|'playing'|'paused'} PlayState */
/** @typedef {{ count: number, mode: 'each'|'range' }} RepeatOpt count 0 = 무한 */

/** 반복 횟수 범위(AUD-009/010). 0은 무한(AUD-011). */
export const REPEAT_LIMITS = Object.freeze({ min: 1, max: 99, infinite: 0 });

/**
 * 반복 설정을 정리한다(범위 밖 값은 가까운 값으로, 숫자가 아니면 1회).
 * @param {Partial<RepeatOpt>} [r]
 * @returns {RepeatOpt}
 */
export function normalizeRepeat(r = {}) {
  const n = Math.round(Number(r.count));
  const count = n === REPEAT_LIMITS.infinite ? 0 : Number.isFinite(n) ? Math.max(REPEAT_LIMITS.min, Math.min(REPEAT_LIMITS.max, n)) : 1;
  return { count, mode: r.mode === 'range' ? 'range' : 'each' };
}

/**
 * 한 문장을 끝낸 뒤 다음 재생 위치(순수 함수). 끝이면 null.
 * @param {{ index: number, round: number }} pos
 * @param {number} length 목록 길이
 * @param {RepeatOpt} repeat
 * @returns {{ index: number, round: number } | null}
 */
export function nextPosition(pos, length, repeat) {
  const more = repeat.count === 0 || pos.round < repeat.count;
  const last = pos.index >= length - 1;
  if (repeat.mode === 'each') {
    if (more) return { index: pos.index, round: pos.round + 1 };
    return last ? null : { index: pos.index + 1, round: 1 };
  }
  if (!last) return { index: pos.index + 1, round: pos.round };
  return more ? { index: 0, round: pos.round + 1 } : null;
}

export class Player {
  /**
   * @param {{ getProvider: () => import('./tts/provider.js').TTSProvider | null,
   *           getOptions: () => { locale: string, voiceId?: string, rate: number, volume: number, gapMs: number },
   *           onChange?: (s: { state: PlayState, index: number, item: PlayItem | null, round: number, rounds: number }) => void,
   *           onError?: (err: Error) => void,
   *           wait?: (ms: number) => Promise<void> }} deps
   */
  constructor(deps) {
    this.deps = deps;
    this.wait = deps.wait || ((ms) => new Promise((r) => setTimeout(r, ms)));
    /** @type {PlayItem[]} */
    this.items = [];
    this.index = 0;
    /** @type {PlayState} */
    this.state = 'idle';
    this.handle = null;
    this.heldHandle = false;
    this.runId = 0;
    /** @type {RepeatOpt} */
    this.repeat = { count: 1, mode: 'each' };
    this.round = 1;
    /** @type {number | null} 브라우저 TTS 시작 지연 평균(ms) */
    this.startLag = null;
  }

  /**
   * 반복 설정(AUD-009~011). 재생 중에 바꾸면 다음 문장 경계부터 따른다(회차는 1부터 다시 센다).
   * @param {Partial<RepeatOpt>} r
   */
  setRepeat(r) {
    this.repeat = normalizeRepeat(r);
    this.round = 1;
    if (this.state !== 'idle') this.set(this.state);
  }

  /**
   * 새 목록으로 재생 시작(범위·복수 선택은 문서 순서로 넘긴다, SRS-AUD-003).
   * @param {PlayItem[]} items
   * @param {number} [startIndex]
   */
  play(items, startIndex = 0) {
    this.stopSpeech();
    this.items = items;
    this.index = Math.max(0, Math.min(startIndex, items.length - 1));
    this.round = 1;
    this.run();
  }

  /** 일시정지(SRS-AUD-004). 오디오 생성형 공급자는 재생 위치를 유지한 채 멈춘다. */
  pause() {
    if (this.state !== 'playing') return;
    if (this.handle?.pause) { this.handle.pause(); this.heldHandle = true; }
    else this.stopSpeech();
    this.set('paused');
  }

  /** 재개(SRS-AUD-005). 위치를 유지한 핸들이 있으면 그 자리부터, 브라우저 TTS는 현재 문장 처음부터 다시 읽는다. */
  resume() {
    if (this.state !== 'paused') return;
    if (this.heldHandle && this.handle?.resume) { this.heldHandle = false; this.handle.resume(); this.set('playing'); return; }
    this.run();
  }

  /** 재생/일시정지 전환(Space 키). */
  toggle() {
    if (this.state === 'playing') this.pause();
    else if (this.state === 'paused') this.resume();
    else if (this.items.length) this.run();
  }

  /** 정지: 위치를 범위 첫 문장으로 초기화하고 하이라이트를 해제한다(SRS-AUD-006). */
  stop() {
    this.stopSpeech();
    this.index = 0;
    this.round = 1;
    this.set('idle');
  }

  /** 이전/다음 문장으로 이동(재생 중이면 이어서 재생). */
  step(delta) {
    if (!this.items.length) return;
    const was = this.state;
    this.stopSpeech();
    this.index = Math.max(0, Math.min(this.items.length - 1, this.index + delta));
    if (this.repeat.mode === 'each') this.round = 1;
    if (was === 'playing') this.run(); else this.set(was === 'idle' ? 'paused' : was);
  }

  /** 재생 중 설정(속도 등) 변경 반영: 현재 문장을 새 설정으로 다시 읽는다(SRS-AUD-007). */
  refresh() {
    if (this.state === 'playing') { this.stopSpeech(); this.run(); }
  }

  get current() { return this.items[this.index] || null; }

  /** @param {PlayState} state */
  set(state) {
    this.state = state;
    this.deps.onChange?.({ state, index: this.index, item: state === 'idle' ? null : this.current, round: this.round, rounds: this.repeat.count });
  }

  stopSpeech() {
    this.heldHandle = false;
    this.runId++;
    this.handle?.cancel();
    this.handle = null;
  }

  async run() {
    const id = ++this.runId;
    const provider = this.deps.getProvider();
    if (!provider) { this.deps.onError?.(Object.assign(new Error('no TTS provider'), { key: 'player.noEngine' })); return; }
    while (this.index < this.items.length) {
      this.set('playing');
      const opt = this.deps.getOptions();
      const t0 = performance.now();
      this.handle = provider.speak(this.current.text, { ...opt, sentenceId: this.current.id });
      // 엔진 시작 지연(브라우저 TTS)을 재 두었다가 문장 간 대기에서 뺀다(SRS-AUD-003 간격 오차 ≤ 200ms).
      this.handle.started?.then(() => { const d = performance.now() - t0; if (d < 3000) this.startLag = this.startLag == null ? d : this.startLag * 0.6 + d * 0.4; });
      const following = nextPosition({ index: this.index, round: this.round }, this.items.length, this.repeat);
      const next = following && this.items[following.index];
      if (next && next !== this.current && provider.prefetch) provider.prefetch(next.text, { ...opt, sentenceId: next.id }); // 다음 문장 미리 합성
      try {
        await this.handle.done;
        if (id === this.runId) this.handle = null; // 끝난 핸들: 문장 사이 대기 중 일시정지는 루프를 멈춘다
      } catch (err) {
        if (id === this.runId) { this.set('paused'); this.deps.onError?.(err); }
        return;
      }
      if (id !== this.runId) return; // 일시정지·정지·이동으로 중단됨
      // 반복 설정이 재생 중 바뀌었을 수 있어 끝난 뒤 다시 계산한다.
      const pos = nextPosition({ index: this.index, round: this.round }, this.items.length, this.repeat);
      if (!pos) break;
      const gap = opt.gapMs - (provider.producesAudio ? 0 : this.startLag || 0);
      if (gap > 0) await this.wait(gap);
      if (id !== this.runId) return;
      this.index = pos.index;
      this.round = pos.round;
    }
    if (id === this.runId) { this.index = 0; this.round = 1; this.set('idle'); }
  }
}
