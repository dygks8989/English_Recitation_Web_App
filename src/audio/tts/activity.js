/**
 * 음성 합성 대기 상태(재생을 기다리는 동안의 모델 적재·합성 진행). 화면 표시(ui/components/ttsActivity.js)가 구독한다.
 *
 * 처리 로직:
 * - speak()가 합성을 기다리기 시작하면 begin()으로 작업을 등록하고, 합성 쪽이 update()로 단계·진행률을 알린다.
 * - 진행률은 실제 조각 진행(Kokoro 긴 문장은 여러 조각)과 예상 시간(글자 수 × 최근 글자당 합성 시간) 중 큰 값을 쓰고,
 *   끝나기 전에는 95%를 넘기지 않는다(estimateFraction).
 * - 표시 여부는 구독하는 쪽이 정한다(짧은 대기는 깜빡이지 않게 지연 표시).
 */

/** @typedef {{ phase: 'prepare'|'load'|'synth', startedAt: number, estimateMs: number, chunkDone: number, chunkTotal: number }} TtsJob */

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
  if (job.phase !== 'synth') return 0;
  const byTime = job.estimateMs > 0 ? (now - job.startedAt) / job.estimateMs : 0;
  const byChunk = job.chunkTotal > 0 ? job.chunkDone / job.chunkTotal : 0;
  return Math.max(0, Math.min(0.95, Math.max(byTime, byChunk)));
}

/**
 * 합성 대기 작업 등록. 돌려받은 객체로 단계를 바꾸고 끝나면 end()를 부른다.
 * @returns {{ job: TtsJob, update: (patch: Partial<TtsJob>) => void, end: () => void }}
 */
export function beginTtsWait() {
  /** @type {TtsJob} */
  const job = { phase: 'prepare', startedAt: performance.now(), estimateMs: 0, chunkDone: 0, chunkTotal: 0 };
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
