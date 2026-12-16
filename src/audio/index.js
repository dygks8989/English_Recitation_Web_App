/**
 * audio 모듈 공개 인터페이스(음성 처리).
 */
import { registerTTSProvider, listTTSProviders } from './tts/provider.js';
import { createWebSpeechProvider } from './tts/webspeech.js';
import { createPiperProvider, PIPER_ID } from './tts/piper.js';
import { registerSTTProvider } from './stt/provider.js';
import { createWebSpeechSTT } from './stt/webspeech.js';
import { createDeviceSTT, DEVICE_STT_ID } from './stt/device.js';
import { createMp3Service } from './mp3/export.js';
import { pruneRetiredModels } from './models/manager.js';
import { getSetting, setSetting } from '../data/index.js';

export { registerTTSProvider, getTTSProvider, listTTSProviders } from './tts/provider.js';
export { Player, REPEAT_LIMITS, normalizeRepeat, nextPosition } from './player.js';
export { bindMediaSession, mediaTitle } from './mediaSession.js';
export { MODEL_CATALOG, findModel, modelSize } from './models/catalog.js';
export { installModel, deleteModel, pruneRetiredModels, listInstalledModels, getInstalledModel, readModelFile } from './models/manager.js';
export { createRecorder, createTimerRecorder, liveSttBlocksRecording, mapMicError, RecordingMonitor, rmsDb } from './recorder.js';
export { registerSTTProvider, getSTTProvider, listSTTProviders, STT_TIMEOUT_MS } from './stt/provider.js';
export { createWebSpeechSTT, mapSpeechError } from './stt/webspeech.js';

export { createPiperProvider, PIPER_ID, warmPiperEngine } from './tts/piper.js';
export { cacheKey, normalizeText, textHash } from './tts/cache.js';
export { beginTtsWait, currentTtsWait, onTtsWait, estimateFraction, waitRemainingMs } from './tts/activity.js';
export { shortVoiceName } from './tts/voiceInfo.js';
export { speakKorean, hasKoreanVoice, readMs } from './tts/korean.js';
export { buildAudioInventory, listAudioInventory, deleteAudio, audioUsage, audioKind } from './manage.js';

export { createMp3Service, createMp3Encoder, mp3FileName, rangeFileName, safeFilePart, MP3_KBPS, MP3_GAP, MP3_REPEAT, MP3_MAX_SENTENCES } from './mp3/export.js';
export { concatMp3, scanFrames, parseHeader, mp3DurationMs, silentFrame } from './mp3/frames.js';
export { MP3_DEFAULT_CPS, estimateMs, remainingMs, nextCps, overallPct, splitDuration } from './mp3/eta.js';

export { createDeviceSTT, DEVICE_STT_ID, warmSttEngine, decodeTo16k } from './stt/device.js';

/** 기기 내 TTS 공급자(앱에 하나). 설치·삭제 후 refresh()로 목록을 갱신한다. */
export let piperProvider = null;
/** MP3 생성 서비스(기기 내 TTS 사용, 앱에 하나). */
export let mp3Service = null;
/** 기기 내 음성 인식 공급자(앱에 하나). */
export let deviceSTT = null;

/** 기본 공급자를 등록한다(앱 시작 시 1회). 설치된 기기 내 모델 목록을 읽은 뒤 끝난다. */
/**
 * 앱 시작 후 한가할 때 음성 엔진을 미리 준비한다(첫 재생·첫 인식 대기 줄이기, SRS-PRF-006).
 * 1. 브라우저 음성 목록(Chrome은 비동기로 채움 — 한국어 해설 음성 선택에 필요).
 * 2. 기기 내 TTS를 고른 상태면 그 모델 적재 + 짧은 합성 1회.
 * 3. 기기 내 인식을 고른 상태면 인식 모델 적재.
 * 순서대로 하나씩(동시에 올리면 메모리·CPU가 몰린다). 실패는 무시하고 실제 사용 때 다시 시도된다.
 * @param {{ lowMemory?: boolean }} [opt] lowMemory: 메모리가 작은 기기면 인식 모델은 미리 올리지 않는다
 * @returns {Promise<string[]>} 준비한 항목
 */
export async function warmAudio(opt = {}) {
  const done = [];
  const synth = globalThis.speechSynthesis;
  if (synth?.getVoices) {
    if (!synth.getVoices().length) await new Promise((r) => { synth.addEventListener?.('voiceschanged', r, { once: true }); setTimeout(r, 2000); });
    done.push('voices');
  }
  if (piperProvider && getSetting('voice.provider') === PIPER_ID && piperProvider.isAvailable()) {
    const ok = await piperProvider.warm({ voiceId: getSetting('voice.voiceName') || undefined, locale: getSetting('voice.locale') }).catch(() => false);
    if (ok) done.push('tts');
  }
  if (!opt.lowMemory && deviceSTT && getSetting('learning.sttProvider') === DEVICE_STT_ID && deviceSTT.isAvailable()) {
    await deviceSTT.warm().then(() => done.push('stt'), () => {});
  }
  return done;
}

export async function initAudio() {
  registerTTSProvider(createWebSpeechProvider());
  registerSTTProvider(createWebSpeechSTT());
  piperProvider = createPiperProvider({ fallback: () => listTTSProviders().find((p) => p.id === 'webspeech' && p.isAvailable()) || null });
  registerTTSProvider(piperProvider);
  mp3Service = createMp3Service({ provider: piperProvider });
  deviceSTT = createDeviceSTT();
  registerSTTProvider(deviceSTT);
  // 지원을 끝낸 모델(예: Kokoro)이 남아 있으면 지우고, 그 음성을 고른 상태였으면 브라우저 음성으로 되돌린다.
  const gone = await pruneRetiredModels().catch(() => []);
  const cur = String(getSetting('voice.voiceName') || '');
  if (gone.some((id) => cur === id || cur.startsWith(`${id}/`))) {
    await setSetting('voice.voiceName', '').catch(() => {});
    await setSetting('voice.provider', 'webspeech').catch(() => {});
  }
  await Promise.all([piperProvider.refresh(), deviceSTT.refresh()]);
}
