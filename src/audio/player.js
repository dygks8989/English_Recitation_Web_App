/**
 * 문장 재생기(SRS-AUD-002~007, SRS-AUD-012).
 * 문장 목록을 순서대로 재생하고 상태 변화를 알린다. 실제 소리는 TTSProvider.speak()가 낸다.
 */

/** @typedef {{ id: string, text: string }} PlayItem */
/** @typedef {'idle'|'playing'|'paused'} PlayState */

export class Player {
  /**
   * @param {{ getProvider: () => import('./tts/provider.js').TTSProvider | null,
   *           getOptions: () => { locale: string, voiceId?: string, rate: number, volume: number, gapMs: number },
   *           onChange?: (s: { state: PlayState, index: number, item: PlayItem | null }) => void,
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
    this.set('idle');
  }

  /** 이전/다음 문장으로 이동(재생 중이면 이어서 재생). */
  step(delta) {
    if (!this.items.length) return;
    const was = this.state;
    this.stopSpeech();
    this.index = Math.max(0, Math.min(this.items.length - 1, this.index + delta));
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
    this.deps.onChange?.({ state, index: this.index, item: state === 'idle' ? null : this.current });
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
      this.handle = provider.speak(this.current.text, { ...opt, sentenceId: this.current.id });
      const next = this.items[this.index + 1];
      if (next && provider.prefetch) provider.prefetch(next.text, { ...opt, sentenceId: next.id }); // 다음 문장 미리 합성
      try {
        await this.handle.done;
        if (id === this.runId) this.handle = null; // 끝난 핸들: 문장 사이 대기 중 일시정지는 루프를 멈춘다
      } catch (err) {
        if (id === this.runId) { this.set('paused'); this.deps.onError?.(err); }
        return;
      }
      if (id !== this.runId) return; // 일시정지·정지·이동으로 중단됨
      if (this.index >= this.items.length - 1) break;
      if (opt.gapMs > 0) await this.wait(opt.gapMs);
      if (id !== this.runId) return;
      this.index++;
    }
    if (id === this.runId) { this.index = 0; this.set('idle'); }
  }
}
