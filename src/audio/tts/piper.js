/**
 * 기기 내 TTS 어댑터(Piper, SRS-ITF-001/016). 오디오 생성형 공급자.
 *
 * - synthesize(): 캐시 키(SRS-MP3-006)로 캐시를 먼저 찾고, 없으면 워커에서 합성해 WAV로 저장한다.
 *   같은 키를 동시에 요청하면 합성을 한 번만 한다(진행 중 요청 공유).
 * - speak(): synthesize 결과를 <audio>로 재생한다. pause()/resume()은 재생 위치를 그대로 유지한다(SRS-AUD-005 ±100ms).
 * - prefetch(): 다음 문장을 미리 합성해 둔다(재생 간 지연 감소).
 * 의존성(워커·모델 읽기·캐시·Audio)은 주입할 수 있어 Node 시험에서 대역을 쓴다.
 */
import { KeyedError } from '../../data/index.js';
import { cacheKey, dbAudioCache } from './cache.js';
import { beginTtsWait, loadEstimateMs, recordLoadMs } from './activity.js';
import { pcmToWav, wavDurationMs } from './wav.js';
import { listInstalledModels, readModelFile } from '../models/manager.js';
import { findModel } from '../models/catalog.js';

export const PIPER_ID = 'piper';

/** 합성 엔진 파일(같은 출처 vendor/). 서비스 워커가 캐시하도록 모델 설치 직후 미리 받는다(MP3 인코더 포함, MP3-001). */
export const PIPER_ENGINE_FILES = [
  'src/audio/tts/piperWorker.js', 'src/audio/mp3/mp3Worker.js', 'vendor/lamejs/lame.min.js',
  'vendor/onnxruntime-web/ort.wasm.min.mjs', 'vendor/onnxruntime-web/ort-wasm-simd-threaded.mjs', 'vendor/onnxruntime-web/ort-wasm-simd-threaded.wasm',
  'vendor/piper-phonemize/piper_phonemize.js', 'vendor/piper-phonemize/piper_phonemize.wasm',
  ...['phontab', 'phonindex', 'phondata', 'intonations', 'en_dict', 'lang/gmw/en', 'lang/gmw/en-US', 'lang/gmw/en-GB-x-rp'].map((f) => 'vendor/piper-phonemize/espeak-ng-data/' + f),
];

/** 엔진 파일을 미리 받는다(오프라인 합성 대비, ITF-016 ④). */
export async function warmPiperEngine() {
  const base = new URL('../../../', import.meta.url);
  await Promise.all(PIPER_ENGINE_FILES.map((f) => fetch(new URL(f, base)).then((r) => r.arrayBuffer())));
}
const FORMAT = 'wav';

/** 기본 모델 적재: OPFS의 .onnx·.onnx.json. */
async function readModelDefault(id) {
  const entry = findModel(id);
  if (!entry) throw new KeyedError('voiceModel.err.unknown');
  const names = entry.files.map((f) => decodeURIComponent(new URL(f.url).pathname.split('/').pop()));
  const files = await Promise.all(names.map((n) => readModelFile(id, n)));
  if (files.some((f) => !f)) throw new KeyedError('tts.piper.missing');
  return { onnx: files[0], config: JSON.parse(await files[1].text()) };
}

/**
 * 설치 모델 → 고를 수 있는 목소리 목록(모델 하나 = 목소리 하나).
 * @param {{ id: string, name: string, locale: string, gender?: string }[]} models
 * @returns {{ id: string, modelId: string, name: string, locale: string, gender: string, engine: string }[]}
 */
export function expandVoices(models) {
  return models.flatMap((m) => {
    const entry = findModel(m.id);
    return [{ id: m.id, modelId: m.id, name: m.name, locale: m.locale, gender: m.gender || entry?.gender || 'unknown', engine: 'piper' }];
  });
}

/**
 * @param {{ createWorker?: () => Worker, readModel?: (id: string) => Promise<{ onnx: Blob, config: object }>,
 *           listInstalled?: () => Promise<{ id: string, name: string, locale: string }[]>,
 *           cache?: { get: (key: string) => Promise<Blob | null>, put: (key: string, blob: Blob, meta: object) => Promise<void> },
 *           createAudio?: (url: string) => HTMLAudioElement,
 *           fallback?: () => import('./provider.js').TTSProvider | null }} [deps] fallback: 억양에 맞는 모델이 없을 때 대신 읽을 공급자(DEC-003)
 */
export function createPiperProvider(deps = {}) {
  const createWorker = deps.createWorker || (() => new Worker(new URL('./piperWorker.js', import.meta.url)));
  const readModel = deps.readModel || readModelDefault;
  const listInstalled = deps.listInstalled || (() => listInstalledModels('tts'));
  const cache = deps.cache || dbAudioCache;
  const createAudio = deps.createAudio || ((url) => new Audio(url));

  /** @type {ReturnType<typeof expandVoices>} */
  let installed = [];
  let worker = null;
  let seq = 0;
  const pending = new Map();
  let loadedModel = null; // Promise<void> 적재 중/적재된 모델의 ID를 loadedId에 둔다.
  let loadedId = null;
  const inflight = new Map();
  const stats = { synthCount: 0, lastMs: 0 };

  /**
   * 워커 요청.
   * @param {any} msg
   * @param {Transferable[]} [transfer]
   * @param {(p: { done: number, total: number }) => void} [onProgress] 중간 진행 알림
   */
  function call(msg, transfer, onProgress) {
    if (!worker) {
      worker = createWorker();
      worker.onmessage = (e) => {
        const p = pending.get(e.data.id);
        if (!p) return;
        if (e.data.progress) { p.onProgress?.(e.data.progress); return; } // 중간 진행(조각 단위)
        pending.delete(e.data.id);
        if (e.data.ok) p.resolve(e.data); else p.reject(new KeyedError('tts.piper.error', { cause: e.data.error }));
      };
      worker.onerror = (e) => {
        for (const p of pending.values()) p.reject(new KeyedError('tts.piper.error', { cause: e.message || 'worker' }));
        pending.clear();
        worker = null; loadedModel = null; loadedId = null;
      };
    }
    const id = ++seq;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject, onProgress });
      worker.postMessage({ ...msg, id }, transfer || []);
    });
  }

  let modelReady = false; // loadedId 모델 적재가 끝났는지(대기 표시 "모델 불러오는 중" 판단)
  /** 진행 중 모델 적재의 시작 시각(미리 적재 중이던 모델을 기다릴 때 남은 시간 계산용). */
  let loadStartedAt = 0;
  function ensureModel(modelId) {
    if (loadedId === modelId && loadedModel) return loadedModel;
    loadedId = modelId;
    modelReady = false;
    const t0 = loadStartedAt = performance.now();
    const p = readModel(modelId).then((m) => call({ type: 'load', modelId, onnx: m.onnx, config: m.config }).then(() => undefined));
    loadedModel = p;
    p.then(() => { recordLoadMs(`tts:${modelId}`, performance.now() - t0); if (loadedModel === p) modelReady = true; }, () => { if (loadedId === modelId) { loadedModel = null; loadedId = null; } });
    return p;
  }

  /** 엔진별 글자당 합성 시간(ms, 최근 값의 이동 평균). 대기 표시의 예상 진행률에 쓴다. 기본값은 기준 기기 추정치. */
  let msPerChar = 15;
  /** 진행 중 합성 작업의 대기 상태(같은 문장을 여러 곳에서 기다리면 모두에게 알린다). */
  const jobInfo = new Map();

  /** 옵션에 맞는 설치 목소리: voiceId 일치 → 같은 억양. 없으면 null(브라우저 음성으로 대체, DEC-003). */
  function resolveModel(opt) {
    return installed.find((m) => m.id === opt.voiceId)
      || installed.find((m) => m.locale === opt.locale) || null;
  }

  /**
   * 합성(캐시 우선).
   * @param {string} text
   * @param {import('./provider.js').SpeakOptions & { sentenceId?: string, documentId?: string }} opt
   * @param {(patch: Partial<import('./activity.js').TtsJob>) => void} [watch] 대기 단계·진행 알림(재생을 기다리는 쪽)
   * @returns {Promise<Blob>}
   */
  async function synthesize(text, opt, watch) {
    const model = resolveModel(opt);
    if (!model) throw new KeyedError('tts.piper.noModel');
    const rate = Number(opt.rate) || 1;
    const meta = { provider: PIPER_ID, voice: model.id, locale: model.locale, rate, format: FORMAT };
    const key = await cacheKey(text, meta);
    if (inflight.has(key)) {
      // 미리 합성 중인 문장을 기다린다: 지금까지의 상태를 받고 이후 알림도 받는다.
      const info = jobInfo.get(key);
      if (watch && info) { info.watchers.add(watch); watch({ ...info.state }); }
      return inflight.get(key);
    }
    const info = { state: {}, watchers: new Set(watch ? [watch] : []) };
    const notify = (patch) => { Object.assign(info.state, patch); for (const w of info.watchers) w(patch); };
    jobInfo.set(key, info);
    const job = (async () => {
      const hit = await cache.get(key).catch(() => null);
      if (hit) return hit;
      if (!(loadedId === model.modelId && modelReady)) notify({ phase: 'load', startedAt: loadedId === model.modelId && loadStartedAt ? loadStartedAt : performance.now(), estimateMs: loadEstimateMs(`tts:${model.modelId}`) });
      await ensureModel(model.modelId);
      notify({ phase: 'synth', startedAt: performance.now(), estimateMs: text.length * msPerChar, chunkDone: 0, chunkTotal: 0 });
      const r = await call({ type: 'synth', text, rate });
      stats.synthCount++; stats.lastMs = r.ms;
      if (text.length >= 20) msPerChar = Math.round(msPerChar * 0.5 + (r.ms / text.length) * 0.5);
      const wav = pcmToWav(r.pcm, r.sampleRate);
      const blob = new Blob([wav], { type: 'audio/wav' });
      await cache.put(key, blob, { ...meta, text, durationMs: wavDurationMs(wav), sentenceId: opt.sentenceId, documentId: opt.documentId })
        .catch(() => { /* 캐시 저장 실패는 재생을 막지 않는다 */ });
      return blob;
    })();
    inflight.set(key, job);
    try { return await job; } finally { inflight.delete(key); jobInfo.delete(key); }
  }

  return {
    id: PIPER_ID,
    labelKey: 'tts.piper',
    producesAudio: true,
    stats,
    isAvailable: () => installed.length > 0,

    /** 설치 모델 목록을 다시 읽는다(앱 시작·설치·삭제 후). */
    async refresh() {
      installed = expandVoices(await listInstalled().catch(() => []));
      if (loadedId && !installed.some((m) => m.modelId === loadedId)) { loadedId = null; loadedModel = null; }
      return installed;
    },

    async listVoices() {
      return installed.map((m) => ({ id: m.id, name: m.name, locale: m.locale, gender: m.gender, engine: m.engine, local: true, provider: PIPER_ID }));
    },

    synthesize,

    /** 옵션(voiceId·locale)에 맞는 설치 모델. 없으면 null(MP3 생성 전 확인용). */
    resolveVoice: (opt) => resolveModel(opt),

    /**
     * 앱 시작 후 미리 준비: 고른 목소리 모델을 워커에 적재하고 짧은 글을 한 번 합성해 첫 추론 지연(그래프 최적화·메모리 할당)까지
     * 치러 둔다. 결과는 캐시에 넣지 않고, 대기 표시도 하지 않는다. 맞는 모델이 없으면 아무것도 하지 않는다.
     * @param {{ voiceId?: string, locale?: string }} opt
     * @returns {Promise<boolean>} 준비했으면 true
     */
    async warm(opt) {
      const model = resolveModel(opt);
      if (!model) return false;
      await ensureModel(model.modelId);
      await call({ type: 'synth', text: 'Ready.', rate: 1 });
      return true;
    },

    /** 다음 문장 미리 합성(오류 무시). */
    prefetch(text, opt) { synthesize(text, opt).catch(() => {}); },

    /** @returns {import('./provider.js').SpeakHandle & { pause: () => void, resume: () => void }} */
    speak(text, opt) {
      const fb = !resolveModel(opt) && deps.fallback?.();
      if (fb && fb !== this) return fb.speak(text, opt);
      let audio = null;
      let url = null;
      let canceled = false;
      let paused = false;
      let settle;
      const cleanup = () => { if (audio) { audio.onended = null; audio.onerror = null; audio.pause(); } if (url) URL.revokeObjectURL(url); };
      const done = new Promise((resolve, reject) => { settle = { resolve, reject }; });
      // 재생 전 합성 대기를 화면에 알린다(SRS-VCE-007: 짧은 대기는 표시하지 않음, 표시 판단은 화면 쪽).
      const wait = beginTtsWait();
      synthesize(text, opt, (patch) => wait.update(patch)).then((blob) => {
        wait.end();
        if (canceled) return;
        url = URL.createObjectURL(blob);
        audio = createAudio(url);
        audio.volume = Math.max(0, Math.min(1, Number(opt.volume ?? 1)));
        audio.onended = () => { cleanup(); settle.resolve(); };
        audio.onerror = () => { cleanup(); settle.reject(new KeyedError('tts.piper.error', { cause: 'audio' })); };
        if (!paused) audio.play().catch((err) => { if (!canceled && !paused) { cleanup(); settle.reject(err); } });
      }, (err) => { wait.end(); if (!canceled) settle.reject(err); });
      return {
        done,
        cancel: () => { canceled = true; wait.end(); cleanup(); settle.resolve(); },
        pause: () => { paused = true; audio?.pause(); },
        resume: () => { paused = false; audio?.play().catch(() => {}); },
      };
    },
  };
}
