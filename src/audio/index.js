/**
 * audio 모듈 공개 인터페이스(음성 처리).
 */
import { registerTTSProvider } from './tts/provider.js';
import { createWebSpeechProvider } from './tts/webspeech.js';
import { registerSTTProvider } from './stt/provider.js';
import { createWebSpeechSTT } from './stt/webspeech.js';

export { registerTTSProvider, getTTSProvider, listTTSProviders } from './tts/provider.js';
export { Player } from './player.js';
export { MODEL_CATALOG, findModel, modelSize } from './models/catalog.js';
export { installModel, deleteModel, listInstalledModels, getInstalledModel, readModelFile } from './models/manager.js';
export { createRecorder, mapMicError, RecordingMonitor, rmsDb } from './recorder.js';
export { registerSTTProvider, getSTTProvider, listSTTProviders, getPronunciationProvider, STT_TIMEOUT_MS } from './stt/provider.js';
export { createWebSpeechSTT, mapSpeechError } from './stt/webspeech.js';

/** 기본 공급자를 등록한다(앱 시작 시 1회). 클라우드 어댑터는 이후 단계에서 추가한다. */
export function initAudio() {
  registerTTSProvider(createWebSpeechProvider());
  registerSTTProvider(createWebSpeechSTT());
}
