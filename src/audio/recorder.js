/**
 * 마이크 녹음(SRS-LRN-002/004, SRS-SPK-002/003): MediaRecorder(WebM/Opus).
 * 마이크 오류는 권한 거부(E-MIC-001)와 장치 없음(E-MIC-002)을 구분한다(SRS-ERR-007).
 * 녹음 중에는 100ms마다 입력 레벨(dBFS)과 경과 시간을 알리고, 최대 시간·무음 지속 시 자동 종료를 요청한다.
 */

/** 녹음 감시 주기. */
export const MONITOR_TICK_MS = 100;
/** 레벨을 측정할 수 없을 때의 값(무음으로 보지 않는다). */
const NO_LEVEL = null;

/**
 * 자동 종료 판정기(SRS-SPK-002/003, P-15/P-16).
 * 처리 로직: 경과 시간 ≥ maxMs → 'max'. 무음 감지는 한 번이라도 기준 이상 소리가 난 뒤부터 센다
 * (말을 시작하기 전 침묵으로 바로 끝나지 않도록). 레벨 < silenceDb 가 silenceMs 동안 이어지면 'silence'.
 */
export class RecordingMonitor {
  /** @param {{ maxMs: number, silenceDb?: number, silenceMs?: number | null }} opt silenceMs가 없으면 무음 종료 끔 */
  constructor(opt) {
    this.maxMs = opt.maxMs;
    this.silenceDb = opt.silenceDb ?? -50;
    this.silenceMs = opt.silenceMs ?? null;
    this.heard = false;
    this.quietSince = null;
  }

  /**
   * 측정값 입력.
   * @param {number | null} db 입력 레벨(dBFS, 측정 불가면 null)
   * @param {number} elapsedMs 녹음 경과 시간
   * @returns {null | 'max' | 'silence'}
   */
  feed(db, elapsedMs) {
    if (elapsedMs >= this.maxMs) return 'max';
    if (db == null || !this.silenceMs) return null;
    if (db >= this.silenceDb) { this.heard = true; this.quietSince = null; return null; }
    if (!this.heard) return null;
    if (this.quietSince == null) this.quietSince = elapsedMs;
    return elapsedMs - this.quietSince >= this.silenceMs ? 'silence' : null;
  }
}

/**
 * 시간 영역 샘플의 RMS 레벨(dBFS). 무음이면 -100.
 * @param {Float32Array} buf
 */
export function rmsDb(buf) {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
  const rms = Math.sqrt(sum / (buf.length || 1));
  return rms > 0 ? Math.max(-100, 20 * Math.log10(rms)) : -100;
}

/**
 * getUserMedia 오류를 ko.json 키로 바꾼다.
 * @param {unknown} err
 * @returns {{ key: string }}
 */
export function mapMicError(err) {
  const name = /** @type {any} */ (err)?.name;
  if (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'NotReadableError') return { key: 'error.mic.none' };
  return { key: 'error.mic.denied' };
}

/**
 * 녹음기. 같은 마이크 스트림을 재사용해 문장마다 권한을 묻지 않는다. 끝나면 release()로 마이크를 끈다.
 * @param {{ getUserMedia?: (c: MediaStreamConstraints) => Promise<MediaStream>, MediaRecorder?: any, AudioContext?: any }} [env] 시험용 주입
 */
export function createRecorder(env = {}) {
  const getUserMedia = env.getUserMedia || ((c) => navigator.mediaDevices.getUserMedia(c));
  const Rec = env.MediaRecorder || globalThis.MediaRecorder;
  /** @type {MediaStream | null} */
  let stream = null;
  let rec = null;
  let chunks = [];
  let timer = null;
  /** @type {AudioContext | null} */
  let actx = null;
  let analyser = null;

  /** 입력 레벨 측정기 연결(AudioContext 미지원이면 레벨 없이 동작). */
  const levelOf = () => {
    try {
      if (!actx) {
        const AC = env.AudioContext || globalThis.AudioContext || globalThis.webkitAudioContext;
        if (!AC) return () => NO_LEVEL;
        actx = new AC();
        analyser = actx.createAnalyser();
        analyser.fftSize = 2048;
        actx.createMediaStreamSource(stream).connect(analyser);
      }
      actx.resume?.();
      const buf = new Float32Array(analyser.fftSize);
      return () => { analyser.getFloatTimeDomainData(buf); return rmsDb(buf); };
    } catch {
      return () => NO_LEVEL;
    }
  };
  const stopTimer = () => { clearInterval(timer); timer = null; };

  return {
    /** 녹음 가능 환경 여부. */
    get supported() { return !!Rec && (!!env.getUserMedia || !!globalThis.navigator?.mediaDevices?.getUserMedia); },

    /**
     * 녹음 시작. 마이크 오류는 { key } 오류로 던진다.
     * @param {{ maxMs?: number, silenceMs?: number | null, silenceDb?: number,
     *           onTick?: (t: { elapsedMs: number, db: number | null }) => void,
     *           onAutoStop?: (reason: 'max' | 'silence') => void }} [opt] 감시 옵션(없으면 감시하지 않음)
     */
    async start(opt) {
      if (!stream) {
        try {
          stream = await getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
        } catch (err) {
          throw Object.assign(new Error('mic'), mapMicError(err));
        }
      }
      const mimeType = Rec.isTypeSupported?.('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : undefined;
      chunks = [];
      rec = new Rec(stream, mimeType ? { mimeType } : undefined);
      rec.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
      rec.start();
      if (opt && (opt.onTick || opt.onAutoStop)) {
        const level = levelOf();
        const monitor = new RecordingMonitor({ maxMs: opt.maxMs ?? 120000, silenceMs: opt.silenceMs, silenceDb: opt.silenceDb });
        const t0 = performance.now();
        timer = setInterval(() => {
          const elapsedMs = performance.now() - t0;
          const db = level();
          opt.onTick?.({ elapsedMs, db });
          const why = monitor.feed(db, elapsedMs);
          if (why) { stopTimer(); opt.onAutoStop?.(why); }
        }, MONITOR_TICK_MS);
      }
    },

    /**
     * 녹음 종료.
     * @returns {Promise<Blob | null>} 녹음이 없으면 null
     */
    stop() {
      stopTimer();
      const r = rec;
      rec = null;
      if (!r || r.state === 'inactive') return Promise.resolve(null);
      return new Promise((resolve) => {
        r.onstop = () => resolve(chunks.length ? new Blob(chunks, { type: chunks[0].type || 'audio/webm' }) : null);
        r.stop();
      });
    },

    /** 진행 중 녹음을 버리고 마이크를 끈다. */
    release() {
      stopTimer();
      actx?.close?.().catch?.(() => {});
      actx = null;
      analyser = null;
      if (rec && rec.state !== 'inactive') { rec.ondataavailable = null; rec.onstop = null; rec.stop(); }
      rec = null;
      stream?.getTracks().forEach((t) => t.stop());
      stream = null;
    },
  };
}
