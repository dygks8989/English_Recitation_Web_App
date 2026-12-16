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
import { beginTtsWait, loadEstimateMs, recordLoadMs } from '../tts/activity.js';

export const DEVICE_STT_ID = 'device';

/**
 * 원문 참고 인식의 가산점(로그 확률, engine/seq2seq.js 단어 단위 비교: 새 단어마다 들은 단어 전체와 원문 다음 단어 전체를 비교,
 * 한 단어 건너뛴 원문 단어는 SKIP_RATIO만큼). 0.25.0 실측(tiny):
 * 실사용 근사(4문장 원문·구간·잡음 0.05, 72문장, scratchpad exp/rep3.mjs) 가산점 0/8/10/12 → WER 41.3/20.9/17.2/16.5%,
 * 원문·사전에 없는 단어 23/6/4/2개(0.24.1 토큰 조각 가산 8: WER 19.6%, 없는 단어 13개).
 * 원문을 바꿔 넣었을 때 말하지 않은 원문 단어가 나온 경우(73문장, 철자 비슷한 45·무관한 73·끼워 넣기 73):
 * tiny 8 → 3·0·1, 10 → 7·0·2(깨끗한 음성 WER 2.5%), 12 → 9·1·3, 14 → 16·3·5 / base 10 → 4·0·2(WER 2.5%).
 * SRS 기준(무관한 단어 0%, 비슷한 단어 ≤ 20%, 끼워 넣기 ≤ 5%)을 지키는 가장 큰 값 10.
 */
export const STT_BIAS_WEIGHT = 10;

/** 구간 이음에서 겹침으로 볼 최소 연속 단어 수(3이면 "we can not dedicate / we can not consecrate" 같은 실제 반복을 자른다). */
export const SEGMENT_OVERLAP_MIN = 4;
/** 겹침을 찾는 범위: 앞 결과의 끝 단어 수. */
const SEGMENT_OVERLAP_WINDOW = 30;
/**
 * 다음 구간에서 겹침이 시작할 수 있는 가장 뒤 위치(단어). 지어낸 말은 다음 구간이 실제로 다시 말한 첫머리와 겹치므로
 * 다음 구간 앞쪽(0~4번째 단어)에서 시작하는 겹침만 인정한다. 제한이 없으면 글에 되풀이되는 구절("but he would not do so
 * / … escape, but he would not go")을 겹침으로 오인해 앞 문장 끝을 잘라 버린다(실측: LibriSpeech 72문장에서 6단어 누락 1건).
 */
export const SEGMENT_OVERLAP_NEXT_MAX = 4;
// 실측(LibriSpeech 72문장을 4·6문장씩 한 녹음으로 이어 전체 경로 실행, 잡음 0.02, 원문 참고 10, scratchpad exp/rep4.mjs):
// 고치기 전 tiny WER 4.1%·누락 1건(6단어) / base 2.6%·누락 1건·중복 1건 → 다음 구간 앞부분 제한 + 반복 지우기 + 12초 분할 후
// tiny 3.3%·base 1.9%(긴 녹음 2.3%), 누락·중복 0건.

/**
 * 구간 인식 결과를 잇는다. 구간 끝의 쉼에서 모델이 녹음에 없는 말을 지어내고(원문 참고 시 원문의 다음 부분),
 * 다음 구간이 실제 음성을 다시 인식하면 같은 구절이 두 번 들어간다. 앞 결과의 끝 범위와 다음 구간의 앞 범위에
 * 같은 단어가 SEGMENT_OVERLAP_MIN개 이상 이어지면 앞 결과를 그 구절 시작에서 자르고 다음 구간을 그대로 붙인다
 * (여러 곳이면 가장 긴 것, 같으면 앞 결과에서 가장 앞). 다음 구간 쪽 겹침은 앞부분(SEGMENT_OVERLAP_NEXT_MAX)에서 시작해야 한다.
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
    for (let j = 0; j <= Math.min(b.length - 1, SEGMENT_OVERLAP_NEXT_MAX); j++) {
      let k = 0;
      while (i + k < a.length && j + k < b.length && ka[i + k] && ka[i + k] === kb[j + k]) k++;
      if (k >= SEGMENT_OVERLAP_MIN && (!best || k > best.k)) best = { i, k };
    }
  }
  // 짧은 겹침(2~3단어)은 앞 결과의 끝과 다음 구간의 시작이 정확히 같을 때만 자른다(구간 끝에서 원문 다음 말을 지어낸 경우).
  if (!best) {
    for (let k = Math.min(SEGMENT_OVERLAP_MIN - 1, a.length, b.length); k >= 2; k--) {
      if (ka.slice(a.length - k).every((w, x) => w && w === kb[x])) { best = { i: a.length - k, k }; break; }
    }
  }
  return [...(best ? a.slice(0, best.i) : a), ...b].join(' ');
}

/**
 * 바로 이어 반복된 말 지우기(인식 결과 정리). 모델이 같은 구절을 두 번 내거나(디코더 반복), 구간 이음에서 겹친 1~3단어를 거른다.
 * - 원문이 있으면: 바로 이어 반복된 1~4단어 구절이 원문에 그렇게(반복해서) 나오지 않으면 두 번째를 지운다.
 * - 원문이 없으면: 2단어 이상 구절이 세 번 이상 이어질 때만 하나만 남긴다(실제 반복 말하기는 보존).
 * @param {string} text 인식 결과
 * @param {string} [reference] 원문
 * @returns {string}
 */
export function removeRepeats(text, reference) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (words.length < 2) return words.join(' ');
  const key = (w) => w.toLowerCase().replace(/[‘’ʼ]/g, "'").replace(/[^a-z0-9']/g, '');
  const ref = reference ? ` ${String(reference).toLowerCase().replace(/[‘’ʼ]/g, "'").replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/).filter(Boolean).join(' ')} ` : null;
  const out = [];
  for (const w of words) {
    out.push(w);
    // 방금 넣은 단어로 끝나는 반복(X X)을 찾는다. 긴 구절부터.
    for (let k = Math.min(4, Math.floor(out.length / 2)); k >= 1; k--) {
      const ks = out.slice(out.length - 2 * k).map(key);
      if (ks.some((x) => !x)) continue;
      const x1 = ks.slice(0, k).join(' '), x2 = ks.slice(k).join(' ');
      if (x1 !== x2) continue;
      if (ref) {
        if (ref.includes(` ${x1} ${x1} `)) continue; // 원문에도 반복되어 있으면 둔다
        out.splice(out.length - k, k);
        break;
      }
      // 원문 없음: 세 번째 반복일 때만(X X X → X)
      if (k >= 2 && out.length >= 3 * k && out.slice(out.length - 3 * k, out.length - 2 * k).map(key).join(' ') === x1) { out.splice(out.length - 2 * k, 2 * k); break; }
    }
  }
  return out.join(' ');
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

  /** 모델 적재 시작 시각(0 = 적재 끝남). 남은 시간 표시용. */
  let loadStartedAt = 0;
  /** 녹음 1초당 인식 시간(ms, 최근 값의 이동 평균). 기본값은 기준 기기 추정치. */
  let msPerSec = 400;
  function ensureModel(id) {
    if (loadedId === id && loaded) return loaded;
    loadedId = id;
    const t0 = loadStartedAt = Date.now();
    loaded = readModel(id).then((m) => call({ type: 'load', modelId: id, ...m }).then(() => { recordLoadMs(`stt:${id}`, Date.now() - t0); loadStartedAt = 0; }));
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
    /** @returns {Promise<void>} */
    warm() { return installed[0] ? ensureModel(installed[0].id).then(() => undefined) : Promise.resolve(); },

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
      // 대기 표시(남은 시간): 모델 적재 → 인식. 화면 공용 표시(ui/components/ttsActivity.js)가 구독한다.
      const wait = beginTtsWait({ kind: 'stt' });
      try {
        return await Promise.race([timeout, (async () => {
          const pcm = await decode(blob).catch((e) => { throw Object.assign(new KeyedError('error.stt.deviceFailed'), { cause: `decode: ${e?.message || e}` }); });
          // 긴 녹음(묶음 암송)은 길이만큼 시간을 더 준다(기준 기기에서 인식은 실시간보다 빠르다).
          arm(timeoutMs + Math.round((pcm.length / STT_RATE) * 1000));
          // 앞뒤 무음을 자르고 긴 쉼에서 나눠 구간마다 인식한다(앞 무음이 길면 Moonshine이 빈 결과를 낸다).
          const segs = speechSegments(pcm);
          if (!segs.length) return { text: '', confidence: null, note: `device: no speech (${(pcm.length / STT_RATE).toFixed(1)}s)` };
          const sec = segs.reduce((n, x) => n + x.length, 0) / STT_RATE;
          const ready = ensureModel(model.id);
          if (loadStartedAt) wait.update({ phase: 'load', startedAt: performance.now() - (Date.now() - loadStartedAt), estimateMs: loadEstimateMs(`stt:${model.id}`, 4000) });
          await ready;
          wait.update({ phase: 'recog', startedAt: performance.now(), estimateMs: Math.max(300, sec * msPerSec), chunkDone: 0, chunkTotal: segs.length });
          let text = '';
          let ms = 0;
          for (const seg of segs) {
            const bias = opt.reference ? { text: opt.reference, prefix: text, weight: STT_BIAS_WEIGHT } : undefined;
            const r = await call({ type: 'recognize', pcm: seg, bias });
            ms += r.ms;
            if (r.text.trim()) text = joinSegments(text, r.text);
            wait.update({ chunkDone: wait.job.chunkDone + 1 });
          }
          text = removeRepeats(text, opt.reference);
          if (sec >= 1 && ms > 0) msPerSec = Math.round(msPerSec * 0.5 + (ms / sec) * 0.5);
          stats.count++; stats.lastMs = ms;
          return { text, confidence: null, note: text ? '' : `device: empty (${segs.length} seg)` };
        })()]);
      } catch (err) {
        // 시간 초과면 워커를 새로 띄운다(진행 중 계산을 멈출 수 없으므로).
        if (err?.key === 'error.stt.timeout') { for (const p of pending.values()) p.reject(err); pending.clear(); reset(); }
        throw err;
      } finally {
        clearTimeout(timer);
        wait.end();
      }
    },
  };
}
