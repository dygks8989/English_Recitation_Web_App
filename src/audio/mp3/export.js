/**
 * MP3 생성(SRS-MP3-001~003, 005, 006).
 *
 * 흐름: 문장 → 기기 내 TTS 합성(WAV, 캐시) → 워커에서 MP3 인코딩(모노, 64kbps, 합성 샘플레이트 22.05kHz)
 *       → audio 저장소 + OPFS audio/에 MP3로 캐시(캐시 키 형식 'mp3', MP3-006).
 * - 문장별: 문장 MP3 1개는 그대로, 여러 개는 ZIP(무압축 저장)으로 묶는다(MP3-002).
 * - 범위: 문장 MP3 프레임을 반복·무음과 함께 이어 붙인다(MP3-003). 결과도 문장 ID 목록과 함께 캐시한다(MP3-005).
 * 브라우저 내장 TTS는 음성 데이터를 주지 않으므로 기기 내 음성 모델이 있어야 한다(없으면 KeyedError('mp3.noModel')).
 * 의존성(공급자·인코더·캐시)은 주입할 수 있어 Node 시험에서 대역을 쓴다.
 */
import { KeyedError, ZipWriter } from '../../data/index.js';
import { cacheKey, dbAudioCache } from '../tts/cache.js';
import { wavToPcm16 } from '../tts/wav.js';
import { concatMp3, mp3DurationMs } from './frames.js';

/** 출력 규격(MP3-001: 모노, ≥ 22.05kHz, ≥ 48kbps). */
export const MP3_KBPS = 64;
/** 범위 MP3 무음·반복 한도(MP3-003). */
export const MP3_GAP = Object.freeze({ min: 0, max: 3000, step: 100, def: 500 });
export const MP3_REPEAT = Object.freeze({ min: 1, max: 10, def: 1 });
/** 한 번에 만들 수 있는 최대 문장 수(진행·메모리 보호). */
export const MP3_MAX_SENTENCES = 1000;

/**
 * MP3 인코더(워커 클라이언트).
 * @param {{ createWorker?: () => Worker }} [deps]
 * @returns {{ encode: (pcm: Int16Array, sampleRate: number) => Promise<Uint8Array>, terminate: () => void }}
 */
export function createMp3Encoder(deps = {}) {
  const createWorker = deps.createWorker || (() => new Worker(new URL('./mp3Worker.js', import.meta.url)));
  let worker = null;
  let seq = 0;
  const pending = new Map();
  function ensure() {
    if (worker) return worker;
    worker = createWorker();
    worker.onmessage = (e) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (e.data.ok) p.resolve(e.data.mp3); else p.reject(new KeyedError('mp3.err.encode', { cause: e.data.error }));
    };
    worker.onerror = (e) => {
      for (const p of pending.values()) p.reject(new KeyedError('mp3.err.encode', { cause: e.message || 'worker' }));
      pending.clear();
      worker = null;
    };
    return worker;
  }
  return {
    encode(pcm, sampleRate) {
      const id = ++seq;
      const w = ensure();
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        w.postMessage({ id, pcm, sampleRate, kbps: MP3_KBPS }, [pcm.buffer]);
      });
    },
    terminate() { worker?.terminate?.(); worker = null; },
  };
}

/** 파일 이름에 쓸 수 없는 문자를 바꾸고 길이를 줄인다. */
export function safeFilePart(s, max = 60) {
  const v = String(s ?? '').normalize('NFC').replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_').replace(/\s+/g, ' ').trim().replace(/^\.+/, '');
  return [...v].slice(0, max).join('').trim() || 'untitled';
}
const no4 = (n) => String(n).padStart(4, '0');

/**
 * 문장 MP3 파일 이름(MP3-002): "{문서제목}_{문장순번4자리}_{음성명}.mp3".
 * @param {string} title @param {number} seq 문서 안 문장 순번(1부터) @param {string} voice
 */
export const mp3FileName = (title, seq, voice) => `${safeFilePart(title)}_${no4(seq)}_${safeFilePart(voice, 30)}.mp3`;

/**
 * 범위·묶음 파일 이름: "{문서제목}_{첫순번}-{끝순번}_{음성명}.{ext}".
 * @param {string} title @param {number} first @param {number} last @param {string} voice @param {'mp3'|'zip'} ext
 */
export const rangeFileName = (title, first, last, voice, ext) =>
  `${safeFilePart(title)}_${no4(first)}${last !== first ? '-' + no4(last) : ''}_${safeFilePart(voice, 30)}.${ext}`;

/** 범위 MP3 캐시 키: 문장 캐시 키 목록 + 무음 + 반복(같으면 다시 병합하지 않는다). */
async function rangeKey(keys, gapMs, repeat) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(['range', gapMs, repeat, ...keys].join('\u001f')));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** 중단 확인. */
function checkAbort(signal) {
  if (signal?.aborted) throw new KeyedError('mp3.canceled');
}

/**
 * @typedef {{ id: string, text: string, seq: number }} Mp3Sentence seq = 문서 안 순번(1부터)
 * @typedef {{ voiceId?: string, locale: string, rate: number }} Mp3Voice
 * @typedef {(p: { phase: 'synth'|'merge', done: number, total: number }) => void} Mp3Progress
 */

/**
 * MP3 생성 서비스.
 * @param {{ provider: { id: string, isAvailable: () => boolean, synthesize: Function, resolveVoice: Function },
 *           encoder?: ReturnType<typeof createMp3Encoder>,
 *           cache?: { get: (key: string) => Promise<Blob | null>, put: (key: string, blob: Blob, meta: object) => Promise<void> } }} deps
 */
export function createMp3Service(deps) {
  const provider = deps.provider;
  const cache = deps.cache || dbAudioCache;
  let encoder = deps.encoder || null;
  const enc = () => (encoder ||= createMp3Encoder());
  const inflight = new Map();
  const stats = { encodeCount: 0 };

  /** 쓸 기기 내 음성. 없으면 KeyedError('mp3.noModel'). @param {Mp3Voice} v */
  function voiceFor(v) {
    const m = provider?.isAvailable() ? provider.resolveVoice(v) : null;
    if (!m) throw new KeyedError('mp3.noModel');
    return m;
  }
  /** @param {Mp3Voice} v */
  function metaFor(v) {
    const m = voiceFor(v);
    return { model: m, meta: { provider: provider.id, voice: m.id, locale: m.locale, rate: Number(v.rate) || 1, format: 'mp3' } };
  }

  /**
   * 문장 1개의 MP3(캐시 우선). 같은 키 동시 요청은 한 번만 만든다.
   * @param {Mp3Sentence} s @param {Mp3Voice} v @param {string} [documentId]
   * @returns {Promise<{ blob: Blob, key: string, cached: boolean }>}
   */
  async function sentenceMp3(s, v, documentId) {
    const { model, meta } = metaFor(v);
    const key = await cacheKey(s.text, meta);
    if (inflight.has(key)) return inflight.get(key);
    const job = (async () => {
      const hit = await cache.get(key).catch(() => null);
      if (hit) return { blob: hit, key, cached: true };
      const wav = await provider.synthesize(s.text, { voiceId: model.id, locale: model.locale, rate: meta.rate, volume: 1, sentenceId: s.id, documentId });
      const { pcm, sampleRate } = wavToPcm16(new Uint8Array(await wav.arrayBuffer()));
      const mp3 = await enc().encode(pcm, sampleRate);
      stats.encodeCount++;
      const blob = new Blob([mp3], { type: 'audio/mpeg' });
      await cache.put(key, blob, { ...meta, text: s.text, durationMs: mp3DurationMs(mp3), sentenceId: s.id, documentId })
        .catch(() => { /* 캐시 저장 실패는 생성을 막지 않는다 */ });
      return { blob, key, cached: false };
    })();
    inflight.set(key, job);
    try { return await job; } finally { inflight.delete(key); }
  }

  /**
   * 아직 음성이 없어 새로 합성해야 하는 문장 수와 글자 수(예상 소요 시간 계산용, 캐시만 조회).
   * @param {Mp3Sentence[]} list @param {Mp3Voice} v
   * @returns {Promise<{ sentences: number, chars: number }>}
   */
  async function pending(list, v) {
    const { meta } = metaFor(v);
    let sentences = 0, chars = 0;
    for (const s of list) {
      const hit = await cache.get(await cacheKey(s.text, meta)).catch(() => null);
      if (!hit) { sentences++; chars += s.text.length; }
    }
    return { sentences, chars };
  }

  /** 문장들의 MP3를 차례로 만든다(진행률: 합성 단계). */
  async function allSentences(list, v, opt) {
    const out = [];
    for (let i = 0; i < list.length; i++) {
      checkAbort(opt.signal);
      const r = await sentenceMp3(list[i], v, opt.documentId);
      out.push(r);
      // chars·cached: 화면이 남은 시간을 계산한다(새로 합성한 글자만 시간에 넣는다, eta.js)
      opt.onProgress?.({ phase: 'synth', done: i + 1, total: list.length, chars: list[i].text.length, cached: r.cached });
    }
    return out;
  }

  return {
    stats,
    voiceFor,
    sentenceMp3,
    pending,

    /**
     * 문장별 MP3(MP3-002). 1문장이면 MP3 파일, 여러 문장이면 문장별 MP3를 담은 ZIP.
     * @param {{ title: string, sentences: Mp3Sentence[], voice: Mp3Voice, documentId?: string, signal?: AbortSignal, onProgress?: Mp3Progress }} opt
     * @returns {Promise<File>}
     */
    async exportEach(opt) {
      const list = opt.sentences;
      if (!list.length || list.length > MP3_MAX_SENTENCES) throw new KeyedError('mp3.err.count', { max: MP3_MAX_SENTENCES });
      const { model } = metaFor(opt.voice);
      const made = await allSentences(list, opt.voice, opt);
      if (list.length === 1) return new File([made[0].blob], mp3FileName(opt.title, list[0].seq, model.name), { type: 'audio/mpeg' });
      checkAbort(opt.signal);
      const parts = [];
      const zip = new ZipWriter({ write: (b) => { parts.push(b); } });
      for (let i = 0; i < list.length; i++) {
        // 같은 이름(같은 순번)이 두 번 오지 않도록 순번 기준으로만 짓는다(목록은 중복 없는 문장).
        await zip.add(mp3FileName(opt.title, list[i].seq, model.name), new Uint8Array(await made[i].blob.arrayBuffer()), { compress: false });
        opt.onProgress?.({ phase: 'merge', done: i + 1, total: list.length });
      }
      await zip.finish();
      const seqs = list.map((s) => s.seq);
      return new File(parts, rangeFileName(opt.title, Math.min(...seqs), Math.max(...seqs), model.name, 'zip'), { type: 'application/zip' });
    },

    /**
     * 범위 MP3(MP3-003): 문장별 MP3를 반복 횟수만큼 잇고 사이에 무음을 넣어 하나로 만든다. 결과는 문장 ID 목록과 함께 캐시한다.
     * @param {{ title: string, sentences: Mp3Sentence[], voice: Mp3Voice, gapMs: number, repeat: number,
     *           documentId?: string, signal?: AbortSignal, onProgress?: Mp3Progress }} opt
     * @returns {Promise<File>}
     */
    async exportMerged(opt) {
      const list = opt.sentences;
      if (!list.length || list.length > MP3_MAX_SENTENCES) throw new KeyedError('mp3.err.count', { max: MP3_MAX_SENTENCES });
      const gapMs = Math.min(MP3_GAP.max, Math.max(MP3_GAP.min, Math.round(Number(opt.gapMs) || 0)));
      const repeat = Math.min(MP3_REPEAT.max, Math.max(MP3_REPEAT.min, Math.round(Number(opt.repeat) || 1)));
      const { model, meta } = metaFor(opt.voice);
      const seqs = list.map((s) => s.seq);
      const name = rangeFileName(opt.title, Math.min(...seqs), Math.max(...seqs), model.name, 'mp3');
      const made = await allSentences(list, opt.voice, opt);
      checkAbort(opt.signal);
      const key = await rangeKey(made.map((m) => m.key), gapMs, repeat);
      const hit = await cache.get(key).catch(() => null);
      if (hit) { opt.onProgress?.({ phase: 'merge', done: list.length, total: list.length }); return new File([hit], name, { type: 'audio/mpeg' }); }
      const bytes = await Promise.all(made.map(async (m) => new Uint8Array(await m.blob.arrayBuffer())));
      const r = concatMp3(bytes, { gapMs, repeat, onProgress: (p) => opt.onProgress?.({ phase: 'merge', ...p }) });
      await cache.put(key, r.blob, { ...meta, text: list.map((s) => s.text).join(' '), durationMs: r.durationMs,
        sentenceIds: list.map((s) => s.id), documentId: opt.documentId }).catch(() => {});
      return new File([r.blob], name, { type: 'audio/mpeg' });
    },
  };
}
