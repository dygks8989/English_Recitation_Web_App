/**
 * 발음 평가 공급자별 제한값(설정 파일, SRS-ITF-015 ④). 값을 바꿀 때는 이 파일만 고친다.
 * - freeMonthlySec: 공급자 무료 등급 월 한도(앱 내부 한도의 상한, P-24). 사용자는 이보다 낮게만 설정할 수 있다.
 * - maxAudioSec: 요청 1건의 최대 음성 길이. Azure 단문 REST는 60초까지 받지만 발음 평가는 30초 이하를 권장한다.
 * - maxBytes: 요청 1건 최대 크기(16kHz·16비트 모노 WAV 30초 ≈ 0.96MB).
 * - maxRefChars: 참조 텍스트 최대 길이.
 * - timeoutMs: 응답 대기 한도.
 */
export const PRON_LIMITS = Object.freeze({
  azure: Object.freeze({ freeMonthlySec: 5 * 3600, maxAudioSec: 30, maxBytes: 1_200_000, maxRefChars: 1000, timeoutMs: 30000 }),
});

/** 월 한도 설정 범위(분). 상한 = 무료 한도. */
export const PRON_MONTHLY_MINUTES = Object.freeze({ min: 30, step: 30, max: PRON_LIMITS.azure.freeMonthlySec / 60 });

/** 단어 발음 취약 기준(P-25): 이 점수 미만 단어를 강조한다(SRS-SPK-011 ③). */
export const PRON_WEAK_WORD = 60;

/**
 * 설정값(분)을 적용 한도(초)로 바꾼다. 무료 한도를 넘는 값은 무료 한도로 자른다(SRS-ITF-015 ③).
 * @param {number} minutes
 * @param {keyof typeof PRON_LIMITS} [provider]
 */
export function monthlyLimitSec(minutes, provider = 'azure') {
  const free = PRON_LIMITS[provider].freeMonthlySec;
  const m = Number(minutes);
  if (!Number.isFinite(m) || m <= 0) return free;
  return Math.min(free, Math.round(m * 60));
}
