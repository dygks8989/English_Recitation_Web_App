/**
 * MP3(MPEG-1/2/2.5 Layer III) 프레임 처리(SRS-MP3-001/003).
 *
 * - 프레임 머리글을 읽어 재생 길이를 계산한다(프레임 수 × 프레임당 샘플 수 ÷ 샘플레이트).
 * - 범위 MP3는 다시 인코딩하지 않고 같은 형식 프레임을 이어 붙여 만든다(MP3-003).
 *   인코더가 비트 저장소를 쓰지 않으므로(main_data_begin = 0) 프레임 경계에서 잘라 이어도 된다.
 * - 문장 사이 무음은 같은 형식의 "빈 프레임"(부가 정보 0 = 스펙트럼 값 없음)으로 넣는다.
 *   무음 프레임 수 = round(무음 ms × 샘플레이트 ÷ 1000 ÷ 프레임당 샘플 수) → 간격당 오차 ≤ 반 프레임(22.05kHz에서 13ms).
 */

const BITRATES = {
  1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};
const RATES = { 1: [44100, 48000, 32000], 2: [22050, 24000, 16000], 2.5: [11025, 12000, 8000] };
const VERSION_BITS = { 0: 2.5, 2: 2, 3: 1 };

/**
 * @typedef {{ version: 1|2|2.5, bitrate: number, sampleRate: number, padding: number, crc: boolean,
 *   mono: boolean, size: number, samples: number, sideInfo: number }} FrameHeader
 */

/**
 * 프레임 머리글 해석. Layer III가 아니거나 형식이 맞지 않으면 null.
 * @param {Uint8Array} b
 * @param {number} o 오프셋
 * @returns {FrameHeader | null}
 */
export function parseHeader(b, o) {
  if (o + 4 > b.length || b[o] !== 0xff || (b[o + 1] & 0xe0) !== 0xe0) return null;
  const version = VERSION_BITS[(b[o + 1] >> 3) & 3];
  const layer = (b[o + 1] >> 1) & 3;
  if (!version || layer !== 1) return null;
  const bi = (b[o + 2] >> 4) & 15;
  const si = (b[o + 2] >> 2) & 3;
  if (bi === 0 || bi === 15 || si === 3) return null; // 자유 형식·예약 값은 다루지 않는다.
  const bitrate = BITRATES[version === 1 ? 1 : 2][bi];
  const sampleRate = RATES[version][si];
  const padding = (b[o + 2] >> 1) & 1;
  const mono = ((b[o + 3] >> 6) & 3) === 3;
  const size = Math.floor(((version === 1 ? 144000 : 72000) * bitrate) / sampleRate) + padding;
  const samples = version === 1 ? 1152 : 576;
  const sideInfo = version === 1 ? (mono ? 17 : 32) : (mono ? 9 : 17);
  return { version, bitrate, sampleRate, padding, crc: (b[o + 1] & 1) === 0, mono, size, samples, sideInfo };
}

/** ID3v2 태그 길이(없으면 0). */
function id3Size(b) {
  if (b.length < 10 || b[0] !== 0x49 || b[1] !== 0x44 || b[2] !== 0x33) return 0;
  return 10 + (((b[6] & 0x7f) << 21) | ((b[7] & 0x7f) << 14) | ((b[8] & 0x7f) << 7) | (b[9] & 0x7f)) + ((b[5] & 0x10) ? 10 : 0);
}

/** Xing/Info(VBR 정보) 프레임인지: 오디오가 아니라 길이 계산·병합에서 뺀다. */
function isInfoFrame(b, o, f) {
  const p = o + 4 + (f.crc ? 2 : 0) + f.sideInfo;
  const tag = String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);
  return tag === 'Xing' || tag === 'Info';
}

/**
 * 오디오 프레임 목록. 앞의 ID3v2와 끝의 ID3v1(TAG), Xing/Info 프레임은 건너뛴다.
 * 동기가 깨진 바이트는 다음 동기 패턴까지 건너뛴다.
 * @param {Uint8Array} b
 * @returns {{ offset: number, header: FrameHeader }[]}
 */
export function scanFrames(b) {
  const out = [];
  let o = id3Size(b);
  while (o + 4 <= b.length) {
    const f = parseHeader(b, o);
    if (!f || o + f.size > b.length) {
      if (b[o] === 0x54 && b[o + 1] === 0x41 && b[o + 2] === 0x47 && b.length - o === 128) break; // ID3v1
      o++;
      continue;
    }
    if (!(out.length === 0 && isInfoFrame(b, o, f))) out.push({ offset: o, header: f });
    o += f.size;
  }
  return out;
}

/**
 * 재생 길이(ms). 프레임이 없으면 0.
 * @param {Uint8Array} b
 */
export function mp3DurationMs(b) {
  const frames = scanFrames(b);
  if (!frames.length) return 0;
  const { samples, sampleRate } = frames[0].header;
  return Math.round((frames.length * samples * 1000) / sampleRate);
}

/** 형식 비교용 서명(버전·샘플레이트·채널). 비트레이트는 달라도 이어 붙일 수 있다. */
const signature = (f) => `${f.version}/${f.sampleRate}/${f.mono ? 1 : 2}`;

/**
 * 무음 프레임: 견본 머리글(버전·비트레이트·샘플레이트·채널)을 따르고 CRC·패딩 없이 부가 정보·주 데이터를 0으로 채운다.
 * @param {Uint8Array} b 견본 프레임이 든 바이트
 * @param {number} o 견본 프레임 오프셋
 */
export function silentFrame(b, o) {
  const f = parseHeader(b, o);
  if (!f) throw new Error('mp3.format');
  const size = f.size - f.padding;
  const out = new Uint8Array(size);
  out[0] = b[o];
  out[1] = b[o + 1] | 1; // 보호 비트 1 = CRC 없음
  out[2] = b[o + 2] & ~2; // 패딩 없음
  out[3] = b[o + 3];
  return out;
}

/**
 * 무음 길이(ms)에 해당하는 프레임 수.
 * @param {number} ms
 * @param {FrameHeader} f
 */
export const silenceFrameCount = (ms, f) => Math.max(0, Math.round((ms * f.sampleRate) / 1000 / f.samples));

/**
 * 문장 MP3들을 하나로 병합한다(SRS-MP3-003). 각 항목을 repeat번 이어 붙이고, 이어지는 두 항목 사이에 무음을 넣는다.
 * 결과 길이 = Σ(항목 길이 × 반복) + 무음 × (전체 재생 항목 수 − 1) (무음은 프레임 단위로 반올림).
 * @param {Uint8Array[]} parts 같은 형식의 MP3
 * @param {{ gapMs?: number, repeat?: number, onProgress?: (p: { done: number, total: number }) => void }} [opt]
 * @returns {{ blob: Blob, durationMs: number, frames: number }}
 */
export function concatMp3(parts, opt = {}) {
  const gapMs = Math.max(0, Number(opt.gapMs) || 0);
  const repeat = Math.max(1, Math.floor(Number(opt.repeat) || 1));
  const scanned = parts.map((p) => ({ bytes: p, frames: scanFrames(p) }));
  const first = scanned.find((s) => s.frames.length);
  if (!first) throw new Error('mp3.empty');
  const f0 = first.frames[0].header;
  const sig = signature(f0);
  if (scanned.some((s) => s.frames.some((fr) => signature(fr.header) !== sig))) throw new Error('mp3.format');
  const silence = silentFrame(first.bytes, first.frames[0].offset);
  const gapFrames = silenceFrameCount(gapMs, f0);
  /** @type {Uint8Array[]} */
  const chunks = [];
  let frames = 0;
  let played = 0;
  scanned.forEach((s, i) => {
    if (!s.frames.length) return;
    const start = s.frames[0].offset;
    const last = s.frames[s.frames.length - 1];
    const body = s.bytes.subarray(start, last.offset + last.header.size); // 프레임 구간(태그 제외). 중간 잡음 바이트는 디코더가 건너뛴다.
    for (let r = 0; r < repeat; r++) {
      if (played++ > 0) for (let k = 0; k < gapFrames; k++) { chunks.push(silence); frames++; }
      chunks.push(body);
      frames += s.frames.length;
    }
    opt.onProgress?.({ done: i + 1, total: scanned.length });
  });
  return { blob: new Blob(chunks, { type: 'audio/mpeg' }), durationMs: Math.round((frames * f0.samples * 1000) / f0.sampleRate), frames };
}
