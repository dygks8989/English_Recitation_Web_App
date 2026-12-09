/**
 * 인식용 오디오 변환(SRS-ITF-007): 모노·16kHz float32 PCM.
 * 브라우저는 decodeAudioData로 녹음 파일(webm/ogg/wav)을 PCM으로 풀고, 여기서 채널 평균·리샘플한다.
 */

export const STT_RATE = 16000;

/**
 * 여러 채널을 평균해 모노로 만든다.
 * @param {Float32Array[]} channels
 */
export function toMono(channels) {
  if (channels.length === 1) return channels[0];
  const n = channels[0].length;
  const out = new Float32Array(n);
  for (const ch of channels) for (let i = 0; i < n; i++) out[i] += ch[i];
  for (let i = 0; i < n; i++) out[i] /= channels.length;
  return out;
}

/**
 * 리샘플(windowed-sinc 저역 통과 + 보간). 내릴 때 앨리어싱을 막도록 차단 주파수를 낮은 쪽 나이퀴스트에 맞춘다.
 * 처리 로직: 출력 표본 t마다 원본 위치 x = t·from/to 주변 ±HALF·step 표본에 Hann 창을 씌운 sinc 가중합.
 * @param {Float32Array} pcm
 * @param {number} from 원본 표본율
 * @param {number} [to]
 * @returns {Float32Array}
 */
export function resample(pcm, from, to = STT_RATE) {
  if (from === to) return pcm;
  const ratio = from / to;
  const cutoff = Math.min(1, to / from); // 정규화 차단 주파수(원본 나이퀴스트 = 1)
  const HALF = 16;
  const span = Math.ceil(HALF / cutoff);
  const out = new Float32Array(Math.floor(pcm.length / ratio));
  for (let t = 0; t < out.length; t++) {
    const x = t * ratio;
    const c = Math.floor(x);
    let sum = 0;
    let wsum = 0;
    for (let k = c - span + 1; k <= c + span; k++) {
      if (k < 0 || k >= pcm.length) continue;
      const d = (x - k) * cutoff;
      const sinc = d === 0 ? 1 : Math.sin(Math.PI * d) / (Math.PI * d);
      const win = 0.5 + 0.5 * Math.cos((Math.PI * (x - k)) / (span + 1));
      const w = sinc * win;
      sum += pcm[k] * w;
      wsum += w;
    }
    out[t] = wsum ? sum / wsum : 0;
  }
  return out;
}

/**
 * 16비트 PCM WAV를 읽는다(시험·WAV 녹음용). 다른 형식이면 null.
 * @param {Uint8Array} bytes
 * @returns {{ rate: number, channels: Float32Array[] } | null}
 */
export function parseWav(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
  if (bytes.length < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;
  let off = 12; let fmt = null;
  while (off + 8 <= bytes.length) {
    const id = tag(off); const size = v.getUint32(off + 4, true);
    if (id === 'fmt ') fmt = { format: v.getUint16(off + 8, true), nch: v.getUint16(off + 10, true), rate: v.getUint32(off + 12, true), bits: v.getUint16(off + 22, true) };
    else if (id === 'data' && fmt) {
      if (fmt.format !== 1 || fmt.bits !== 16) return null;
      const frames = Math.floor(Math.min(size, bytes.length - off - 8) / 2 / fmt.nch);
      const channels = Array.from({ length: fmt.nch }, () => new Float32Array(frames));
      for (let i = 0; i < frames; i++) for (let c = 0; c < fmt.nch; c++) channels[c][i] = v.getInt16(off + 8 + (i * fmt.nch + c) * 2, true) / 32768;
      return { rate: fmt.rate, channels };
    }
    off += 8 + size + (size & 1);
  }
  return null;
}
