/**
 * 마이크 녹음(SRS-LRN-002/004, SRS-SPK-002 일부): MediaRecorder(WebM/Opus).
 * 마이크 오류는 권한 거부(E-MIC-001)와 장치 없음(E-MIC-002)을 구분한다(SRS-ERR-007).
 */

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
 * @param {{ getUserMedia?: (c: MediaStreamConstraints) => Promise<MediaStream>, MediaRecorder?: any }} [env] 시험용 주입
 */
export function createRecorder(env = {}) {
  const getUserMedia = env.getUserMedia || ((c) => navigator.mediaDevices.getUserMedia(c));
  const Rec = env.MediaRecorder || globalThis.MediaRecorder;
  /** @type {MediaStream | null} */
  let stream = null;
  let rec = null;
  let chunks = [];

  return {
    /** 녹음 가능 환경 여부. */
    get supported() { return !!Rec && (!!env.getUserMedia || !!globalThis.navigator?.mediaDevices?.getUserMedia); },

    /** 녹음 시작. 마이크 오류는 { key } 오류로 던진다. */
    async start() {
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
    },

    /**
     * 녹음 종료.
     * @returns {Promise<Blob | null>} 녹음이 없으면 null
     */
    stop() {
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
      if (rec && rec.state !== 'inactive') { rec.ondataavailable = null; rec.onstop = null; rec.stop(); }
      rec = null;
      stream?.getTracks().forEach((t) => t.stop());
      stream = null;
    },
  };
}
