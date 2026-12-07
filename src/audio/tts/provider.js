/**
 * TTSProvider 인터페이스(SRS-MNT-003, SRS-ITF-001/002).
 *
 * 공급자는 두 종류다.
 * - 오디오 생성형(클라우드: Azure 등): synthesize()로 오디오 Blob을 만들고, 캐시(OPFS)·MP3 생성에 쓴다.
 * - 직접 출력형(브라우저 Web Speech): 오디오 데이터를 얻을 수 없으므로 speak()로 바로 재생한다.
 * Player는 speak()만 사용한다. 오디오 생성형 어댑터는 synthesize 결과를 <audio>로 재생하는 speak()를 함께 구현한다.
 *
 * @typedef {{ id: string, name: string, locale: string, gender?: 'female'|'male'|'unknown', provider: string }} Voice
 * @typedef {{ locale: string, voiceId?: string, rate: number, volume: number }} SpeakOptions
 * @typedef {{ done: Promise<void>, cancel: () => void }} SpeakHandle
 *
 * @typedef {object} TTSProvider
 * @property {string} id 공급자 ID
 * @property {string} labelKey 화면 표시 이름의 ko.json 키
 * @property {boolean} producesAudio synthesize 지원 여부
 * @property {() => boolean} isAvailable 현재 환경에서 사용 가능 여부
 * @property {() => Promise<Voice[]>} listVoices
 * @property {(text: string, opt: SpeakOptions) => SpeakHandle} speak
 * @property {(text: string, opt: SpeakOptions & { format: string }) => Promise<Blob>} [synthesize]
 */

/** @type {Map<string, TTSProvider>} */
const registry = new Map();

/**
 * 공급자 등록. 새 공급자는 어댑터 작성 후 이 함수로 등록하면 된다.
 * @param {TTSProvider} provider
 */
export function registerTTSProvider(provider) {
  registry.set(provider.id, provider);
}

/**
 * 공급자 조회. 없거나 사용할 수 없으면 사용 가능한 첫 공급자로 대체한다.
 * @param {string} id
 * @returns {TTSProvider | null}
 */
export function getTTSProvider(id) {
  const p = registry.get(id);
  if (p && p.isAvailable()) return p;
  return [...registry.values()].find((x) => x.isAvailable()) || null;
}

/** 등록된 공급자 목록. */
export const listTTSProviders = () => [...registry.values()];
