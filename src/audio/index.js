/**
 * audio 모듈 공개 인터페이스(음성 처리).
 */
import { registerTTSProvider } from './tts/provider.js';
import { createWebSpeechProvider } from './tts/webspeech.js';

export { registerTTSProvider, getTTSProvider, listTTSProviders } from './tts/provider.js';
export { Player } from './player.js';
export { createRecorder, mapMicError } from './recorder.js';

/** 기본 공급자를 등록한다(앱 시작 시 1회). 클라우드 어댑터는 이후 단계에서 추가한다. */
export function initAudio() {
  registerTTSProvider(createWebSpeechProvider());
}
