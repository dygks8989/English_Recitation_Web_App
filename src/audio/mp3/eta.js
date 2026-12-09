/**
 * MP3 만들기의 예상 소요 시간·남은 시간·전체 진행률(순수 함수).
 *
 * 처리 로직: 시간 대부분은 새로 합성하는 문장(캐시에 없는 문장)에 들고 합성 시간은 글자 수에 거의 비례한다.
 * 그래서 시작 전에는 "새로 만들 글자 수 ÷ 이 기기에서 지난번에 잰 초당 글자 수"로 예상하고,
 * 만드는 중에는 지금까지 실제로 걸린 시간과 합성한 글자 수의 비율로 남은 글자의 시간을 다시 계산한다.
 * 이미 있는 음성(캐시)과 프레임 연결(합치기)은 짧아 시간 계산에서 빼고, 진행률에서만 작은 몫을 준다.
 */

/** 이 기기에서 잰 값이 없을 때 쓰는 초당 합성 글자 수(PC 실측 약 40자/초보다 보수적으로 잡은 값). */
export const MP3_DEFAULT_CPS = 25;
/** 전체 진행률에서 합치기(범위 MP3 프레임 연결·ZIP 묶기) 단계가 차지하는 몫. */
export const MP3_MERGE_SHARE = 0.05;
/** 남은 시간을 실측으로 계산하기 시작하는 최소 경과 시간·합성 글자 수(그 전에는 예상값 사용). */
const MIN_MS = 1000;
const MIN_CHARS = 20;

/**
 * 시작 전 예상 소요 시간.
 * @param {number} chars 새로 합성할 글자 수
 * @param {number} [cps] 초당 글자 수(0·없음 = 기본값)
 * @returns {number} ms
 */
export function estimateMs(chars, cps) {
  if (!(chars > 0)) return 0;
  return Math.round((chars / (cps > 0 ? cps : MP3_DEFAULT_CPS)) * 1000);
}

/**
 * 만드는 중 남은 시간.
 * @param {{ elapsedMs: number, doneChars: number, totalChars: number, cps?: number }} p
 *   doneChars = 지금까지 새로 합성한 글자 수, totalChars = 새로 합성할 전체 글자 수
 * @returns {number} ms(0 = 곧 끝남)
 */
export function remainingMs({ elapsedMs, doneChars, totalChars, cps }) {
  const left = Math.max(0, totalChars - doneChars);
  if (!left) return 0;
  // 실측이 충분하면 실제 속도로, 아니면 예상 속도로 계산한다(예상은 경과 시간만큼 줄여 간다).
  if (elapsedMs >= MIN_MS && doneChars >= MIN_CHARS) return Math.round((elapsedMs / doneChars) * left);
  return Math.max(0, estimateMs(totalChars, cps) - elapsedMs);
}

/**
 * 이번 실행의 실측으로 초당 글자 수를 갱신한다(직전 값과 평균, 짧은 실행은 무시).
 * @param {number} prev 지금 저장된 값(0 = 없음)
 * @param {number} chars 새로 합성한 글자 수
 * @param {number} ms 합성에 걸린 시간
 * @returns {number}
 */
export function nextCps(prev, chars, ms) {
  if (chars < MIN_CHARS * 5 || ms < MIN_MS) return prev;
  const measured = chars / (ms / 1000);
  return Math.round((prev > 0 ? (prev + measured) / 2 : measured) * 10) / 10;
}

/**
 * 전체 진행률(0~100). 합성 단계는 글자 수 기준(새로 합성할 글자가 없으면 문장 수 기준).
 * @param {{ phase: 'synth'|'merge', done: number, total: number }} p
 * @param {{ doneChars: number, totalChars: number }} c
 * @returns {number}
 */
export function overallPct(p, c) {
  const frac = (a, b) => (b > 0 ? Math.min(1, Math.max(0, a / b)) : 1);
  const synth = p.phase === 'merge' ? 1 : c.totalChars > 0 ? frac(c.doneChars, c.totalChars) : frac(p.done, p.total);
  const merge = p.phase === 'merge' ? frac(p.done, p.total) : 0;
  return Math.floor((synth * (1 - MP3_MERGE_SHARE) + merge * MP3_MERGE_SHARE) * 100);
}

/**
 * 시간 표시용으로 나눈다(5초 단위 올림, 1분 이상은 분·초).
 * @param {number} ms
 * @returns {{ min: number, sec: number }}
 */
export function splitDuration(ms) {
  const s = Math.max(5, Math.ceil(ms / 5000) * 5);
  return { min: Math.floor(s / 60), sec: s % 60 };
}
