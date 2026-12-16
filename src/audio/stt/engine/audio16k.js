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

/** 말소리 구간 찾기 설정: 20ms 프레임, 1초 넘는 쉼에서 나눈다, 앞뒤 0.3초 여유. */
const FRAME = 320;
const SPLIT_GAP_FRAMES = 50;
const PAD = 4800;
const MIN_VOICED_FRAMES = 8;
const MIN_SPEECH_RMS = 0.004;
/** 긴 구간을 나눌 때 조각 최소 길이(1.2초)와 최대 길이(12초). */
const SUB_MIN_FRAMES = 60;
const MAX_SEG_FRAMES = 600;

/**
 * 녹음에서 말소리 구간만 잘라 낸다(기기 내 인식 전처리).
 * Moonshine은 앞에 몇 초 넘는 무음이 있으면 바로 종료 토큰을 내 빈 결과가 되므로(실측: 앞 무음 5초 → 빈 결과),
 * 앞뒤 무음을 잘라 내고 1초 넘게 쉰 곳에서 나눠 구간마다 인식한다.
 * 처리 로직: 20ms 프레임 RMS → 잡음 바닥(하위 20%)과 말소리 크기(상위 5%)로 문턱값을 정한다(말소리의 절반 이하)
 * → 문턱을 넘는 프레임을 1초 미만 간격끼리 묶는다 → 0.16초 미만 구간(딸깍 소리)은 버린다 → 앞뒤 0.3초를 붙인다.
 * @param {Float32Array} pcm 16kHz 모노
 * @returns {Float32Array[]} 말소리 구간(없으면 빈 배열)
 */
export function speechSegments(pcm) {
  const n = Math.floor(pcm.length / FRAME);
  if (!n) return [];
  const rms = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    let s = 0;
    for (let i = f * FRAME, e = i + FRAME; i < e; i++) s += pcm[i] * pcm[i];
    rms[f] = Math.sqrt(s / FRAME);
  }
  const sorted = Float32Array.from(rms).sort();
  const noise = sorted[Math.floor(n * 0.2)];
  const loud = sorted[Math.min(n - 1, Math.floor(n * 0.95))];
  if (loud < MIN_SPEECH_RMS) return []; // 가장 큰 부분도 잡음 수준이면 말소리 없음
  // 쉼 없이 말만 담긴 짧은 녹음은 잡음 바닥 = 말소리 크기이므로 문턱이 말소리의 절반을 넘지 않게 한다.
  const thr = Math.min(Math.max(0.002, noise * 3, noise + (loud - noise) * 0.1), loud * 0.5);
  /** @type {[number, number, number][]} [시작 프레임, 끝 프레임(제외), 말소리 프레임 수] */
  const runs = [];
  for (let f = 0; f < n; f++) {
    if (rms[f] <= thr) continue;
    const last = runs[runs.length - 1];
    if (last && f - last[1] < SPLIT_GAP_FRAMES) { last[1] = f + 1; last[2]++; } else runs.push([f, f + 1, 1]);
  }
  const kept = runs.filter((r) => r[2] >= MIN_VOICED_FRAMES);
  // 쉼 없이 긴 구간(MAX_SEG_FRAMES 초과)은 그 안에서 가장 조용한 0.2초에서 나눈다(긴 입력에서 모델이 일찍 끝내는 것 방지).
  // 나눈 자리에는 여유를 붙이지 않아 옆 조각과 소리가 겹치지 않는다.
  // (짧은 쉼마다 나누는 방식은 실측에서 WER이 나빠져 쓰지 않는다: base 2.6% → 4.3%)
  /** @type {[number, number, number, number][]} [시작, 끝, 앞 여유, 뒤 여유] 프레임 */
  const pieces = [];
  for (const [a, b] of kept) splitLong(a, b, true, true);
  /** 너무 긴 조각은 MAX_SEG_FRAMES 안쪽의 가장 조용한 0.2초에서 나눈다. */
  function splitLong(s0, e0, first, last) {
    let s = s0;
    while (e0 - s > MAX_SEG_FRAMES) {
      let best = s + Math.floor(MAX_SEG_FRAMES / 2), bestV = Infinity;
      for (let f = s + SUB_MIN_FRAMES; f + 10 <= Math.min(e0 - SUB_MIN_FRAMES, s + MAX_SEG_FRAMES); f++) {
        let v = 0;
        for (let x = 0; x < 10; x++) v += rms[f + x];
        if (v < bestV) { bestV = v; best = f + 5; }
      }
      pieces.push([s, best, s === s0 && first ? 1 : 0, 0]);
      s = best;
    }
    pieces.push([s, e0, s === s0 && first ? 1 : 0, last ? 1 : 0]);
  }
  const padF = PAD / FRAME;
  return pieces.map(([a, b, fa, fb]) => pcm.subarray(Math.max(0, Math.round((a - (fa ? padF : 0)) * FRAME)), Math.min(pcm.length, Math.round((b + (fb ? padF : 0)) * FRAME))));
}
