/* global lamejs */
/**
 * MP3 인코딩 워커(SRS-MP3-001, classic 워커). vendor/lamejs(LAME 포팅, LGPL-3.0)를 수정 없이 불러 쓴다.
 * 요청: { id, pcm: Int16Array(모노), sampleRate, kbps } → 응답: { id, ok, mp3: Uint8Array, ms }.
 * 샘플레이트가 MIN_RATE보다 낮으면 선형 보간으로 MIN_RATE에 맞춘다(규격: 22.05kHz 이상).
 * lamejs는 비트 저장소를 쓰지 않고(disable_reservoir) Xing 태그를 쓰지 않으므로 결과 프레임을 그대로 이어 붙일 수 있다.
 */
importScripts('../../../vendor/lamejs/lame.min.js');

const MIN_RATE = 22050;
const BLOCK = 1152;

/** 선형 보간 재표본화. */
function resample(pcm, from, to) {
  const n = Math.floor((pcm.length * to) / from);
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i * from) / to;
    const k = Math.floor(x);
    const a = pcm[k] || 0;
    const b = pcm[Math.min(k + 1, pcm.length - 1)] || 0;
    out[i] = Math.round(a + (b - a) * (x - k));
  }
  return out;
}

self.onmessage = (e) => {
  const { id, kbps } = e.data;
  try {
    const t0 = performance.now();
    let { pcm, sampleRate } = e.data;
    if (sampleRate < MIN_RATE) { pcm = resample(pcm, sampleRate, MIN_RATE); sampleRate = MIN_RATE; }
    const enc = new lamejs.Mp3Encoder(1, sampleRate, kbps);
    const parts = [];
    let size = 0;
    const push = (buf) => { if (buf.length) { parts.push(buf); size += buf.length; } };
    for (let i = 0; i < pcm.length; i += BLOCK) push(enc.encodeBuffer(pcm.subarray(i, i + BLOCK)));
    push(enc.flush());
    const mp3 = new Uint8Array(size);
    let o = 0;
    for (const p of parts) { mp3.set(new Uint8Array(p.buffer, p.byteOffset, p.length), o); o += p.length; }
    self.postMessage({ id, ok: true, mp3, ms: performance.now() - t0 }, [mp3.buffer]);
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err?.message || err) });
  }
};
