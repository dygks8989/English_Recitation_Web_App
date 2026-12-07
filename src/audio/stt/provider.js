/**
 * STTProvider 인터페이스(SRS-ITF-006~008, SRS-SPK-004).
 *
 * 공급자는 두 방식 중 하나다.
 * - live(브라우저 Web Speech): 녹음과 동시에 마이크로 직접 인식한다. listen()으로 시작하고 stop()에서 결과를 받는다.
 *   녹음 파일을 다시 보낼 수 없으므로 실패 시 [다시 시도] 대신 재녹음만 가능하다.
 * - file(클라우드: Azure 등, S7): 녹음 Blob을 recognize()로 보낸다. 실패 시 녹음을 유지한 채 다시 시도할 수 있다(SRS-ITF-011).
 *
 * 오류는 { key } 를 가진 Error로 던진다(ko.json 키: error.stt.failed / error.stt.timeout / error.mic.denied / error.mic.none).
 *
 * @typedef {{ text: string, confidence: number | null, words?: { word: string, start: number, end: number }[] }} STTResult
 * @typedef {{ stop: () => Promise<STTResult>, abort: () => void }} STTSession
 * @typedef {object} STTProvider
 * @property {string} id
 * @property {string} labelKey 화면 표시 이름의 ko.json 키
 * @property {'live'|'file'} mode
 * @property {boolean} external 음성이 외부 서버로 전송될 수 있는지(안내 표시, SRS-ITF-006 ③)
 * @property {() => boolean} isAvailable
 * @property {(opt: { locale: string }) => STTSession} [listen]
 * @property {(blob: Blob, opt: { locale: string }) => Promise<STTResult>} [recognize]
 */

/** STT 요청 타임아웃(P-17). */
export const STT_TIMEOUT_MS = 30000;

/** @type {Map<string, STTProvider>} */
const registry = new Map();

/**
 * 공급자 등록.
 * @param {STTProvider} provider
 */
export function registerSTTProvider(provider) {
  registry.set(provider.id, provider);
}

/**
 * 공급자 조회. 없거나 사용할 수 없으면 사용 가능한 첫 공급자, 그것도 없으면 null.
 * @param {string} id
 * @returns {STTProvider | null}
 */
export function getSTTProvider(id) {
  const p = registry.get(id);
  if (p && p.isAvailable()) return p;
  return [...registry.values()].find((x) => x.isAvailable()) || null;
}

/** 등록된 공급자 목록. */
export const listSTTProviders = () => [...registry.values()];

/**
 * 발음 평가 공급자(SRS-ITF-009). 클라우드 어댑터(S7) 전까지는 없음 → 화면은 "발음 평가 미사용"을 표시한다.
 * @returns {null}
 */
export function getPronunciationProvider() {
  return null;
}
