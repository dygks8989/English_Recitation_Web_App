/**
 * 기기 내 음성 인식 어댑터(SRS-ITF-006/007/016). file 방식: 녹음 Blob을 받아 인식한다.
 * 처리 로직: 녹음(webm/ogg/wav) → decodeAudioData(16kHz OfflineAudioContext가 리샘플) → 채널 평균 모노(ITF-007)
 * → 워커에서 인식. 녹음 Blob은 화면이 그대로 들고 있으므로 실패해도 같은 녹음으로 다시 시도할 수 있다(ITF-011 ②).
 * 의존성(워커·모델 읽기·디코더)은 주입할 수 있어 Node 시험에서 대역을 쓴다.
 */
import { KeyedError } from '../../data/index.js';
import { STT_TIMEOUT_MS } from './provider.js';
import { toMono, resample, parseWav, speechSegments, STT_RATE } from './engine/audio16k.js';
import { listInstalledModels, readModelFile } from '../models/manager.js';
import { findModel } from '../models/catalog.js';
import { createRecorder } from '../recorder.js';

export const DEVICE_STT_ID = 'device';

/**
 * 원문 참고 인식의 로짓 가산점(engine/bias.js). LibriSpeech 표본 73문장 실측(tiny / base):
 * 가산점 0/4/6/7/8/10 → WER tiny 10.0/2.9/2.1/2.1/1.7/1.5%, base 8.7/2.9/2.5/2.1/–/–%.
 * 원문을 바꿔 넣었을 때 말하지 않은 원문 단어가 나온 경우(철자 비슷한 단어 45건·무관한 단어 73건·끼워 넣기 73건):
 * 4 → 0·0·0, 7 → tiny 5·0·2 / base 3·0·1, 10 → tiny 14·4·7.
 * 잘 발음해도 다른 단어로 잡히는 일이 더 문제라는 사용자 판단으로 7(무관한 단어 0건 유지, 비슷한 단어 ≤ 11%).
 * 0.23.3: 구간 끝에서 원문의 다음 문장을 지어내던 문제(base, 끝에 0.8초 쉼 + 다음 문장까지 원문: 39건 중 1건, WER 3.3%)를
 * 종료 토큰 우선(seq2seq.js)·가장 가까운 위치만(bias.js)으로 막음 → 0건, 73문장 WER tiny 2.1%·base 1.7%.
 * 0.24.0(보호 장치 적용 후 재측정, tiny / base): 8 → WER 1.8/1.7%, 비슷한 단어 7/4건, 무관한 단어 0/0, 끼워 넣기 3/3건.
 * 9 → WER 1.6/1.5%, 무관한 단어 tiny 1건 → 무관한 단어 0건을 지키는 가장 큰 값 8(사용자 요청: 인식률 조금 더).
 */
export const STT_BIAS_WEIGHT = 8;

/** 구간 이음에서 겹침으로 볼 최소 연속 단어 수(3이면 "we can not dedicate / we can not consecrate" 같은 실제 반복을 자른다). */
export const SEGMENT_OVERLAP_MIN = 4;
/** 겹침을 찾는 범위: 앞 결과의 끝·다음 구간의 앞 단어 수. */
const SEGMENT_OVERLAP_WINDOW = 30;

/**
 * 구간 인식 결과를 잇는다. 구간 끝의 쉼에서 모델이 녹음에 없는 말을 지어내고(원문 참고 시 원문의 다음 부분),
 * 다음 구간이 실제 음성을 다시 인식하면 같은 구절이 두 번 들어간다. 앞 결과의 끝 범위와 다음 구간의 앞 범위에
 * 같은 단어가 SEGMENT_OVERLAP_MIN개 이상 이어지면 앞 결과를 그 구절 시작에서 자르고 다음 구간을 그대로 붙인다
 * (여러 곳이면 가장 긴 것, 같으면 앞 결과에서 가장 앞).
 * @param {string} prev 지금까지 이은 글
 * @param {string} next 다음 구간 결과
 * @returns {string}
 */
export function joinSegments(prev, next) {
  const a = prev.trim() ? prev.trim().split(/\s+/) : [];
  const b = next.trim() ? next.trim().split(/\s+/) : [];
  if (!a.length) return b.join(' ');
  if (!b.length) return a.join(' ');
  const key = (w) => w.toLowerCase().replace(/[‘’ʼ]/g, "'").replace(/[^a-z0-9']/g, '');
  const ka = a.map(key);
  const kb = b.map(key);
  let best = null;
  for (let i = Math.max(0, a.length - SEGMENT_OVERLAP_WINDOW); i < a.length; i++) {
    for (let j = 0; j < Math.min(b.length, SEGMENT_OVERLAP_WINDOW); j++) {
      let k = 0;
      while (i + k < a.length && j + k < b.length && ka[i + k] && ka[i + k] === kb[j + k]) k++;
      if (k >= SEGMENT_OVERLAP_MIN && (!best || k > best.k)) best = { i, k };
    }
  }
  return [...(best ? a.slice(0, best.i) : a), ...b].join(' ');
}

/** 인식 엔진 파일(같은 출처). 모델 설치 직후 미리 받아 서비스 워커에 캐시한다(오프라인 대비). */
export const STT_ENGINE_FILES = ['src/audio/stt/sttWorker.js', 'src/audio/stt/engine/seq2seq.js', 'src/audio/stt/engine/tokenizer.js',
  'src/audio/stt/engine/whisperMel.js', 'src/audio/stt/engine/bias.js', 'vendor/onnxruntime-web/ort.wasm.min.mjs', 'vendor/onnxruntime-web/ort-wasm-simd-threaded.mjs',
  'vendor/onnxruntime-web/ort-wasm-simd-threaded.wasm'];

/** 엔진 파일 미리 받기. */
export async function warmSttEngine() {
  const base = new URL('../../../', import.meta.url);
  await Promise.all(STT_ENGINE_FILES.map((f) => fetch(new URL(f, base)).then((r) => r.arrayBuffer())));
}

/**
 * 녹음 Blob → 16kHz 모노 PCM. 16비트 WAV는 직접 읽고, 그 밖은 브라우저 디코더를 쓴다.
 * @param {Blob} blob
 * @returns {Promise<Float32Array>}
 */
export async function decodeTo16k(blob) {
  const buf = await blob.arrayBuffer();
  const wav = parseWav(new Uint8Array(buf));
  if (wav) return resample(toMono(wav.channels), wav.rate, STT_RATE);
  const Ctx = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  if (!Ctx) throw new KeyedError('error.stt.deviceFailed');
  const audio = await new Ctx(1, 1, STT_RATE).decodeAudioData(buf);
  const chans = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i));
  return resample(toMono(chans), audio.sampleRate, STT_RATE);
}

/** 기본 모델 적재: 목록 파일 순서(인코더·디코더·토크나이저)대로 OPFS에서 읽는다. */
async function readModelDefault(id) {
  const entry = findModel(id);
  if (!entry) throw new KeyedError('voiceModel.err.unknown');
  const names = entry.files.map((f) => decodeURIComponent(new URL(f.url).pathname.split('/').pop()));
  const [encoder, decoder, tokenizer] = await Promise.all(names.map((n) => readModelFile(id, n)));
  if (!encoder || !decoder || !tokenizer) throw new KeyedError('tts.piper.missing');
  return { encoder, decoder, tokenizer, engine: entry.engine };
}

/**
 * @param {{ createWorker?: () => Worker, readModel?: (id: string) => Promise<any>,
 *           listInstalled?: () => Promise<{ id: string }[]>, decode?: (blob: Blob) => Promise<Float32Array>,
 *           timeoutMs?: number, createRecorder?: typeof createRecorder }} [deps]
 * @returns {import('./provider.js').STTProvider & { refresh: () => Promise<any[]>, stats: { count: number, lastMs: number } }}
 */
export function createDeviceSTT(deps = {}) {
  const createWorker = deps.createWorker || (() => new Worker(new URL('./sttWorker.js', import.meta.url), { type: 'module' }));
  const readModel = deps.readModel || readModelDefault;
  const listInstalled = deps.listInstalled || (() => listInstalledModels('stt'));
  const decode = deps.decode || decodeTo16k;
  const timeoutMs = deps.timeoutMs ?? STT_TIMEOUT_MS;
  let installed = [];
  let worker = null;
  let seq = 0;
  const pending = new Map();
  let loaded = null;
  let loadedId = null;
  const stats = { count: 0, lastMs: 0 };

  function reset() {
    worker?.terminate?.();
    worker = null; loaded = null; loadedId = null;
  }

  function call(msg) {
    if (!worker) {
      worker = createWorker();
      worker.onmessage = (e) => {
        const p = pending.get(e.data.id);
        if (!p) return;
        pending.delete(e.data.id);
        if (e.data.ok) p.resolve(e.data); else p.reject(new KeyedError('error.stt.deviceFailed', { cause: e.data.error }));
      };
      worker.onerror = (ev) => {
        const cause = `worker: ${ev?.message || 'error'}`;
        for (const p of pending.values()) p.reject(new KeyedError('error.stt.deviceFailed', { cause }));
        pending.clear();
        reset();
      };
    }
    const id = ++seq;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      worker.postMessage({ ...msg, id });
    });
  }

  function ensureModel(id) {
    if (loadedId === id && loaded) return loaded;
    loadedId = id;
    loaded = readModel(id).then((m) => call({ type: 'load', modelId: id, ...m }).then(() => undefined));
    loaded.catch(() => { if (loadedId === id) { loaded = null; loadedId = null; } });
    return loaded;
  }

  return {
    id: DEVICE_STT_ID,
    labelKey: 'stt.device',
    mode: 'file',
    external: false,
    stats,
    isAvailable: () => installed.length > 0,

    async refresh() {
      // 여러 모델이 있으면 더 정확한 모델(rank 큰 것)을 쓴다.
      installed = (await listInstalled().catch(() => [])).slice().sort((a, b) => (findModel(b.id)?.rank || 0) - (findModel(a.id)?.rank || 0));
      if (loadedId && !installed.some((m) => m.id === loadedId)) reset();
      return installed;
    },

    /** 앱 시작 후 한가할 때 모델을 미리 적재해 첫 인식 지연을 줄인다. */
    warm() { if (installed[0]) ensureModel(installed[0].id).catch(() => {}); },

    /**
     * live 방식만 받는 화면(퀴즈 다음 문장 잇기)용: 녹음을 시작하고 stop()에서 녹음을 인식한다.
     * @returns {import('./provider.js').STTSession}
     */
    listen(opt = {}) {
      const rec = (deps.createRecorder || createRecorder)();
      const started = rec.start({ maxMs: 120000 });
      started.catch(() => {});
      return {
        stop: async () => {
          await started;
          const blob = await rec.stop();
          rec.release?.();
          if (!blob) throw new KeyedError('error.stt.deviceFailed');
          return this.recognize(blob, { reference: opt.reference });
        },
        abort: () => { started.then(() => rec.stop()).catch(() => {}).finally(() => rec.release?.()); },
      };
    },

    /**
     * @param {Blob} blob 녹음
     * @param {{ locale?: string, reference?: string }} [opt] reference = 원문(주면 원문 참고 인식)
     */
    async recognize(blob, opt = {}) {
      const model = installed[0];
      if (!model) throw new KeyedError('error.stt.deviceFailed');
      let timer;
      let fail;
      const arm = (ms) => { clearTimeout(timer); timer = setTimeout(() => fail(new KeyedError('error.stt.timeout')), ms); };
      const timeout = new Promise((_, reject) => { fail = reject; });
      arm(timeoutMs);
      try {
        return await Promise.race([timeout, (async () => {
          const pcm = await decode(blob).catch((e) => { throw Object.assign(new KeyedError('error.stt.deviceFailed'), { cause: `decode: ${e?.message || e}` }); });
          // 긴 녹음(묶음 암송)은 길이만큼 시간을 더 준다(기준 기기에서 인식은 실시간보다 빠르다).
          arm(timeoutMs + Math.round((pcm.length / STT_RATE) * 1000));
          // 앞뒤 무음을 자르고 긴 쉼에서 나눠 구간마다 인식한다(앞 무음이 길면 Moonshine이 빈 결과를 낸다).
          const segs = speechSegments(pcm);
          if (!segs.length) return { text: '', confidence: null, note: `device: no speech (${(pcm.length / STT_RATE).toFixed(1)}s)` };
          await ensureModel(model.id);
          let text = '';
          let ms = 0;
          for (const seg of segs) {
            const bias = opt.reference ? { text: opt.reference, prefix: text, weight: STT_BIAS_WEIGHT } : undefined;
            const r = await call({ type: 'recognize', pcm: seg, bias });
            ms += r.ms;
            if (r.text.trim()) text = joinSegments(text, r.text);
          }
          stats.count++; stats.lastMs = ms;
          return { text, confidence: null, note: text ? '' : `device: empty (${segs.length} seg)` };
        })()]);
      } catch (err) {
        // 시간 초과면 워커를 새로 띄운다(진행 중 계산을 멈출 수 없으므로).
        if (err?.key === 'error.stt.timeout') { for (const p of pending.values()) p.reject(err); pending.clear(); reset(); }
        throw err;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
