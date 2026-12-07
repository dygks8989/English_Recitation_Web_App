/**
 * 자동 저장(SRS-REL-008, 파라미터 P-21).
 * - 마지막 변경 후 1초(디바운스)에 저장하되, 연속 변경 중에도 첫 미저장 변경부터 최대 5초 안에 저장한다.
 * - 화면 이탈·백그라운드 전환 시 flushAll()로 즉시 저장한다.
 * - 상태: idle | pending | saving | saved | error. 화면은 onStatus로 받아 표시한다.
 */

export const DEBOUNCE_MS = 1000;
export const MAX_WAIT_MS = 5000;

/** @type {Set<AutoSaver>} */
const active = new Set();

export class AutoSaver {
  /**
   * @param {(value: any) => Promise<void>} saveFn 실제 저장 함수
   * @param {{ onStatus?: (status: string, info?: { at?: Date, error?: unknown }) => void,
   *           debounceMs?: number, maxWaitMs?: number, timers?: { set: Function, clear: Function } }} [opt]
   */
  constructor(saveFn, opt = {}) {
    this.saveFn = saveFn;
    this.onStatus = opt.onStatus || (() => {});
    this.debounceMs = opt.debounceMs ?? DEBOUNCE_MS;
    this.maxWaitMs = opt.maxWaitMs ?? MAX_WAIT_MS;
    // 브라우저의 setTimeout은 window 이외의 this로 호출하면 Illegal invocation이므로 감싼다.
    this.timers = opt.timers || { set: (fn, ms) => setTimeout(fn, ms), clear: (id) => clearTimeout(id) };
    this.value = undefined;
    this.dirty = false;
    this.debounceTimer = null;
    this.maxTimer = null;
    this.saving = null;
    active.add(this);
  }

  /** 변경을 알린다. 저장할 최신 값을 넘긴다. */
  change(value) {
    this.value = value;
    this.dirty = true;
    this.onStatus('pending');
    if (this.debounceTimer) this.timers.clear(this.debounceTimer);
    this.debounceTimer = this.timers.set(() => this.flush(), this.debounceMs);
    if (!this.maxTimer) this.maxTimer = this.timers.set(() => this.flush(), this.maxWaitMs);
  }

  /** 미저장 변경이 있으면 즉시 저장한다. */
  async flush() {
    if (this.debounceTimer) { this.timers.clear(this.debounceTimer); this.debounceTimer = null; }
    if (this.maxTimer) { this.timers.clear(this.maxTimer); this.maxTimer = null; }
    if (this.saving) await this.saving;
    if (!this.dirty) return;
    const value = this.value;
    this.dirty = false;
    this.onStatus('saving');
    this.saving = (async () => {
      try {
        await this.saveFn(value);
        this.onStatus(this.dirty ? 'pending' : 'saved', { at: new Date() });
      } catch (error) {
        this.dirty = true; // 실패한 변경은 다시 저장 대상
        this.onStatus('error', { error });
      } finally {
        this.saving = null;
      }
    })();
    await this.saving;
  }

  /** 저장되지 않은 변경이 있는지(이탈 확인 대화상자 판단용, SRS-CNT-011). */
  get hasPending() { return this.dirty || !!this.saving; }

  /** 남은 변경을 저장하고 등록을 해제한다. */
  async dispose() {
    await this.flush();
    active.delete(this);
  }
}

/** 활성 AutoSaver 전부 즉시 저장. */
export function flushAll() {
  return Promise.all([...active].map((a) => a.flush()));
}

/**
 * 백그라운드 전환·페이지 종료 시 즉시 저장하도록 연결한다(앱 시작 시 1회).
 * @param {Window} win
 */
export function installLifecycleFlush(win = globalThis) {
  win.document?.addEventListener('visibilitychange', () => {
    if (win.document.visibilityState === 'hidden') flushAll();
  });
  win.addEventListener?.('pagehide', () => { flushAll(); });
}
