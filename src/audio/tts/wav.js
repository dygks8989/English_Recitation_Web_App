/**
 * PCM ↔ WAV(16비트 모노) 변환. 기기 내 TTS 합성 결과를 캐시·재생용 파일로 만든다.
 */

/**
 * float32 PCM(−1~1)을 16비트 모노 WAV로 만든다. 범위를 넘는 값은 자른다.
 * @param {Float32Array} pcm
 * @param {number} sampleRate
 * @returns {Uint8Array}
 */
export function pcmToWav(pcm, sampleRate) {
  const bytes = new Uint8Array(44 + pcm.length * 2);
  const v = new DataView(bytes.buffer);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + pcm.length * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) {
    const x = Math.max(-1, Math.min(1, pcm[i]));
    v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
  }
  return bytes;
}

/**
 * 16비트 모노 WAV의 재생 길이(ms). 형식이 다르면 null.
 * @param {Uint8Array} bytes
 */
export function wavDurationMs(bytes) {
  if (bytes.length < 44) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (v.getUint32(0, false) !== 0x52494646 || v.getUint32(8, false) !== 0x57415645) return null;
  const rate = v.getUint32(24, true);
  const dataLen = v.getUint32(40, true);
  return Math.round((dataLen / 2 / rate) * 1000);
}
