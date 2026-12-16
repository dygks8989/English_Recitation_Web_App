/**
 * 음성 합성 대기 상태(재생을 기다리는 동안의 모델 적재·합성 진행). 화면 표시(ui/components/ttsActivity.js)가 구독한다.
 *
 * 처리 로직:
 * - speak()가 합성을 기다리기 시작하면 begin()으로 작업을 등록하고, 합성 쪽이 update()로 단계·진행률을 알린다.
 * - 진행률은 실제 조각 진행(엔진이 조각 단위로 알릴 때)과 예상 시간(글자 수 × 최근 글자당 합성 시간) 중 큰 값을 쓰고,
 *   끝나기 전에는 95%를 넘기지 않는다(estimateFraction).
 * - 표시 여부는 구독하는 쪽이 정한다(짧은 대기는 깜빡이지 않게 지연 표시).
 */

/**
 * kind: tts(음성 합성) | stt(기기 내 음성 인식). phase: prepare(준비) | load(모델 적재) | synth(합성) | recog(인식).
 * startedAt·estimateMs: 지금 단계의 시작 시각과 예상 시간(0 = 모름). 남은 시간 표시는 이 둘로 계산한다.
 * @typedef {{ kind: 'tts'|'stt', phase: 'prepare'|'load'|'synth'|'recog', startedAt: number, estimateMs: number, chunkDone: number, chunkTotal: number }} TtsJob
 */

/** @type {Set<TtsJob>} */
const jobs = new Set();
/** @type {Set<() => void>} */
const listeners = new Set();
const emit = () => { for (const fn of listeners) fn(); };

/**
 * 예상 진행률(0~0.95). 실제 조각 진행과 경과 시간/예상 시간 중 큰 값.
 * @param {TtsJob} job
 * @param {number} [now]
 */
export function estimateFraction(job, now = performance.now()) {
  if (job.phase === 'prepare') return 0;
  const byTime = job.estimateMs > 0 ? (now - job.startedAt) / job.estimateMs : 0;
  const byChunk = job.chunkTotal > 0 ? job.chunkDone / job.chunkTotal : 0;
  return Math.max(0, Math.min(0.95, Math.max(byTime, byChunk)));
}

/**
 * 합성 대기 작업 등록. 돌려받은 객체로 단계를 바꾸고 끝나면 end()를 부른다.
 * @returns {{ job: TtsJob, update: (patch: Partial<TtsJob>) => void, end: () => void }}
 */
export function beginTtsWait(init = {}) {
  /** @type {TtsJob} */
  const job = { kind: 'tts', phase: 'prepare', startedAt: performance.now(), estimateMs: 0, chunkDone: 0, chunkTotal: 0, ...init };
  jobs.add(job);
  emit();
  return {
    job,
    update(patch) { if (!jobs.has(job)) return; Object.assign(job, patch); emit(); },
    end() { if (jobs.delete(job)) emit(); },
  };
}

/** 지금 기다리는 작업(가장 먼저 시작한 것). 없으면 null. */
export const currentTtsWait = () => jobs.values().next().value || null;

/**
 * 변경 구독.
 * @param {() => void} fn
 * @returns {() => void} 구독 해제
 */
export function onTtsWait(fn) { listeners.add(fn); return () => listeners.delete(fn); }

/**
 * 지금 단계의 남은 시간(ms). 예상 시간을 모르면 null, 예상보다 오래 걸리면 0.
 * 조각 진행을 알면(합성) 경과 시간 ÷ 진행률로 다시 추정한 값과 예상 시간 중 늦은 쪽을 쓴다.
 * @param {TtsJob} job
 * @param {number} [now]
 * @returns {number|null}
 */
export function waitRemainingMs(job, now = performance.now()) {
  if (!job || job.phase === 'prepare' || !(job.estimateMs > 0)) return null;
  const elapsed = now - job.startedAt;
  let total = job.estimateMs;
  if (job.chunkTotal > 0 && job.chunkDone > 0) total = Math.max(total, elapsed * (job.chunkTotal / job.chunkDone));
  return Math.max(0, total - elapsed);
}

/** 모델 적재 시간 기록(키별 최근 값, 다음 적재의 예상 시간). 기기마다 다르므로 localStorage에 둔다. */
const LOAD_KEY = 'recitation.loadMs';
const loadMs = (() => {
  try { return new Map(Object.entries(JSON.parse(globalThis.localStorage?.getItem(LOAD_KEY) || '{}'))); } catch { return new Map(); }
})();

/**
 * 모델 적재 예상 시간(ms). 처음이면 기본값.
 * @param {string} key 예: 'tts:<모델 ID>'
 * @param {number} [fallback]
 */
export function loadEstimateMs(key, fallback = 5000) { return Number(loadMs.get(key)) || fallback; }

/**
 * 모델 적재에 걸린 시간을 기록한다(이동 평균).
 * @param {string} key
 * @param {number} ms
 */
export function recordLoadMs(key, ms) {
  if (!(ms > 0)) return;
  const prev = Number(loadMs.get(key)) || 0;
  loadMs.set(key, Math.round(prev ? prev * 0.5 + ms * 0.5 : ms));
  try { globalThis.localStorage?.setItem(LOAD_KEY, JSON.stringify(Object.fromEntries(loadMs))); } catch { /* 저장 실패는 무시 */ }
}
