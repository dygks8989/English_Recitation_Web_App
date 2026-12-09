/**
 * Whisper 입력 특징(log-mel 80채널, 30초 = 3000프레임). Hugging Face WhisperFeatureExtractor와 같은 계산.
 * 처리 로직: 16kHz PCM을 480,000표본(30초)으로 자르거나 0으로 채움 → 반사 패딩(n_fft/2) →
 * Hann 창 400 / hop 160 STFT 파워 → Slaney 멜 필터(80개, 0~8kHz, slaney 정규화) →
 * log10(max(x, 1e-10)) → 최댓값−8 아래 자름 → (x+4)/4. 마지막 프레임은 버린다(3000프레임).
 */
const N_FFT = 400;
const HOP = 160;
const N_MELS = 80;
const N_SAMPLES = 480000;
const FRAMES = 3000;
const SR = 16000;

/** Slaney 멜 눈금(librosa htk=False). */
const hzToMel = (f) => (f < 1000 ? (3 * f) / 200 : 15 + (27 * Math.log(f / 1000)) / Math.log(6.4));
const melToHz = (m) => (m < 15 ? (200 * m) / 3 : 1000 * Math.exp((Math.log(6.4) / 27) * (m - 15)));

let filters = null;
/** 멜 필터 [80][201]. */
function melFilters() {
  if (filters) return filters;
  const nBins = N_FFT / 2 + 1;
  const fftFreqs = Array.from({ length: nBins }, (_, i) => (i * SR) / N_FFT);
  const mMin = hzToMel(0), mMax = hzToMel(SR / 2);
  const pts = Array.from({ length: N_MELS + 2 }, (_, i) => melToHz(mMin + ((mMax - mMin) * i) / (N_MELS + 1)));
  filters = [];
  for (let m = 0; m < N_MELS; m++) {
    const row = new Float32Array(nBins);
    const enorm = 2 / (pts[m + 2] - pts[m]);
    for (let k = 0; k < nBins; k++) {
      const lower = (fftFreqs[k] - pts[m]) / (pts[m + 1] - pts[m]);
      const upper = (pts[m + 2] - fftFreqs[k]) / (pts[m + 2] - pts[m + 1]);
      row[k] = Math.max(0, Math.min(lower, upper)) * enorm;
    }
    filters.push(row);
  }
  return filters;
}

/** 길이 400 실수 DFT 파워(직접 계산 대신 미리 만든 cos/sin 표, 400×201). */
let twiddle = null;
function powerSpectrum(frame, out) {
  const nBins = N_FFT / 2 + 1;
  if (!twiddle) {
    twiddle = { cos: new Float32Array(N_FFT * nBins), sin: new Float32Array(N_FFT * nBins) };
    for (let k = 0; k < nBins; k++) for (let n = 0; n < N_FFT; n++) {
      const a = (-2 * Math.PI * k * n) / N_FFT;
      twiddle.cos[k * N_FFT + n] = Math.cos(a);
      twiddle.sin[k * N_FFT + n] = Math.sin(a);
    }
  }
  for (let k = 0; k < nBins; k++) {
    let re = 0, im = 0;
    const base = k * N_FFT;
    for (let n = 0; n < N_FFT; n++) { re += frame[n] * twiddle.cos[base + n]; im += frame[n] * twiddle.sin[base + n]; }
    out[k] = re * re + im * im;
  }
}

/**
 * @param {Float32Array} pcm16k
 * @returns {Float32Array} [80 × 3000] 행 우선
 */
export function whisperFeatures(pcm16k) {
  const audio = new Float32Array(N_SAMPLES);
  audio.set(pcm16k.subarray(0, N_SAMPLES));
  const pad = N_FFT / 2;
  const padded = new Float32Array(N_SAMPLES + 2 * pad);
  padded.set(audio, pad);
  for (let i = 0; i < pad; i++) { padded[pad - 1 - i] = audio[i + 1]; padded[pad + N_SAMPLES + i] = audio[N_SAMPLES - 2 - i]; }
  const hann = Float32Array.from({ length: N_FFT }, (_, n) => 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / N_FFT));
  const fb = melFilters();
  const out = new Float32Array(N_MELS * FRAMES);
  const frame = new Float32Array(N_FFT);
  const spec = new Float32Array(N_FFT / 2 + 1);
  // 무음 구간(전부 0 프레임)은 스펙트럼 계산을 건너뛴다(녹음 길이만큼만 계산 → 속도).
  const lastVoiced = Math.ceil((pcm16k.length + pad) / HOP);
  let max = -Infinity;
  for (let t = 0; t < FRAMES; t++) {
    if (t <= lastVoiced) {
      for (let n = 0; n < N_FFT; n++) frame[n] = padded[t * HOP + n] * hann[n];
      powerSpectrum(frame, spec);
    } else spec.fill(0);
    for (let m = 0; m < N_MELS; m++) {
      let s = 0;
      const row = fb[m];
      for (let k = 0; k < spec.length; k++) s += row[k] * spec[k];
      const v = Math.log10(Math.max(s, 1e-10));
      out[m * FRAMES + t] = v;
      if (v > max) max = v;
    }
  }
  for (let i = 0; i < out.length; i++) out[i] = (Math.max(out[i], max - 8) + 4) / 4;
  return out;
}
