/**
 * 마이크 녹음(SRS-LRN-002/004, SRS-SPK-002/003): MediaRecorder(WebM/Opus).
 * 마이크 오류는 권한 거부(E-MIC-001)와 장치 없음(E-MIC-002)을 구분한다(SRS-ERR-007).
 * 녹음 중에는 100ms마다 입력 레벨(dBFS)과 경과 시간을 알리고, 최대 시간·무음 지속 시 자동 종료를 요청한다.
 */

/** 녹음 감시 주기. */
export const MONITOR_TICK_MS = 100;
/** 마이크를 막 연 뒤 음량 자동 조절이 자리 잡을 때까지 기다리는 시간(ms). */
const MIC_SETTLE_MS = 250;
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
 * 녹음기. 녹음마다 마이크를 열고 stop()·release() 때 닫는다(권한은 처음 한 번만 묻는다).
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
  /** 마이크 스트림·레벨 측정기를 닫는다. */
  const closeMic = () => {
    actx?.close?.().catch?.(() => {});
    actx = null;
    analyser = null;
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
  };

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
      const opened = !stream;
      if (!stream) {
        try {
          // 음성 인식용 원음: 잡음 억제·에코 제거를 끈다. Android의 잡음 억제는 말 시작 부분을 깎아 인식 정확도를 떨어뜨리고,
          // 에코 제거를 켜면 통화 모드로 열려 소리가 수화기 음질이 된다. 음량 자동 조절은 켜 둔다(작은 목소리 보정).
          stream = await getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: true } });
        } catch (err) {
          throw Object.assign(new Error('mic'), mapMicError(err));
        }
      }
      const mimeType = Rec.isTypeSupported?.('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : undefined;
      chunks = [];
      rec = new Rec(stream, mimeType ? { mimeType } : undefined);
      rec.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
      // 녹음기가 실제로 시작될 때(start 이벤트)까지 기다린 뒤 돌아간다: 그 전에 '녹음 중'을 보이면 바로 말한 앞부분이 빠진다.
      // 마이크를 막 연 직후의 짧은 구간은 음량 자동 조절이 자리 잡는 중이므로 조금 더 기다린다(MIC_SETTLE_MS).
      const r = rec;
      if ('onstart' in r) {
        await new Promise((resolve) => { const timer = setTimeout(resolve, 1000); r.onstart = () => { clearTimeout(timer); resolve(); }; r.start(); });
        if (opened) await new Promise((resolve) => setTimeout(resolve, MIC_SETTLE_MS));
      } else r.start();
      if (rec !== r) return; // 기다리는 동안 release()·stop()됨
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
      // 녹음이 끝나면 마이크를 바로 끈다: Android는 마이크가 열려 있는 동안 소리를 통화 모드(수화기 음질)로 내보내므로
      // 켜 둔 채 내 녹음을 재생하면 통화 음성처럼 들린다. 다음 녹음은 다시 연다(권한은 이미 허용되어 묻지 않음).
      if (!r || r.state === 'inactive') { closeMic(); return Promise.resolve(null); }
      return new Promise((resolve) => {
        r.onstop = () => { closeMic(); resolve(chunks.length ? new Blob(chunks, { type: chunks[0].type || 'audio/webm' }) : null); };
        r.stop();
      });
    },

    /** 진행 중 녹음을 버리고 마이크를 끈다. */
    release() {
      stopTimer();
      if (rec && rec.state !== 'inactive') { rec.ondataavailable = null; rec.onstop = null; rec.stop(); }
      rec = null;
      closeMic();
    },
  };
}

/**
 * 실시간(live) 음성 인식과 녹음을 동시에 할 수 없는 환경인지.
 * Android Chrome의 브라우저 음성 인식은 다른 앱(Google 앱)의 인식기가 마이크를 쓰는데, Android는 두 앱이 함께
 * 마이크를 잡으면 한쪽에 무음만 준다. 앱이 녹음 중이면 인식기는 아무것도 못 듣는다(입력 레벨은 정상으로 보임).
 * @param {string} [ua]
 */
export function liveSttBlocksRecording(ua = globalThis.navigator?.userAgent || '') {
  return /Android/i.test(ua);
}

/**
 * 마이크를 열지 않고 시간만 재는 녹음기(createRecorder와 같은 모양). 실시간 인식이 마이크를 혼자 써야 할 때 쓴다.
 * 입력 레벨은 없고(null) 무음 자동 종료도 하지 않으며, 최대 시간이 되면 onAutoStop('max')를 부른다. stop()은 null.
 */
export function createTimerRecorder() {
  let timer = null;
  const stopTimer = () => { clearInterval(timer); timer = null; };
  return {
    get supported() { return true; },
    /** @param {{ maxMs?: number, onTick?: (t: { elapsedMs: number, db: null }) => void, onAutoStop?: (reason: 'max') => void }} [opt] */
    async start(opt = {}) {
      stopTimer();
      const t0 = performance.now();
      const maxMs = opt.maxMs ?? 120000;
      timer = setInterval(() => {
        const elapsedMs = performance.now() - t0;
        opt.onTick?.({ elapsedMs, db: NO_LEVEL });
        if (elapsedMs >= maxMs) { stopTimer(); opt.onAutoStop?.('max'); }
      }, MONITOR_TICK_MS);
    },
    /** @returns {Promise<null>} */
    stop() { stopTimer(); return Promise.resolve(null); },
    release() { stopTimer(); },
  };
}
