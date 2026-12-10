/**
 * audio 모듈 공개 인터페이스(음성 처리).
 */
import { registerTTSProvider, listTTSProviders } from './tts/provider.js';
import { createWebSpeechProvider } from './tts/webspeech.js';
import { createPiperProvider } from './tts/piper.js';
import { registerSTTProvider } from './stt/provider.js';
import { createWebSpeechSTT } from './stt/webspeech.js';
import { createDeviceSTT } from './stt/device.js';
import { createAzurePronProvider, registerPronProvider } from './pron/provider.js';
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
export { beginTtsWait, currentTtsWait, onTtsWait, estimateFraction } from './tts/activity.js';
export { shortVoiceName } from './tts/voiceInfo.js';
export { buildAudioInventory, listAudioInventory, deleteAudio, audioUsage, audioKind } from './manage.js';

export { getPronunciationProvider, pronProvider, registerPronProvider, createAzurePronProvider, AZURE_SECRET, quotaError } from './pron/provider.js';
export { parseAzureResult, assessmentHeader, azureEndpoint, azureErrorKey, isValidRegion, AZURE_ID } from './pron/azure.js';
export { PRON_LIMITS, PRON_MONTHLY_MINUTES, PRON_WEAK_WORD, monthlyLimitSec } from './pron/limits.js';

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
export async function initAudio() {
  registerTTSProvider(createWebSpeechProvider());
  registerSTTProvider(createWebSpeechSTT());
  piperProvider = createPiperProvider({ fallback: () => listTTSProviders().find((p) => p.id === 'webspeech' && p.isAvailable()) || null });
  registerTTSProvider(piperProvider);
  mp3Service = createMp3Service({ provider: piperProvider });
  deviceSTT = createDeviceSTT();
  registerSTTProvider(deviceSTT);
  const pron = createAzurePronProvider();
  registerPronProvider(pron);
  // 지원을 끝낸 모델(예: Kokoro)이 남아 있으면 지우고, 그 음성을 고른 상태였으면 브라우저 음성으로 되돌린다.
  const gone = await pruneRetiredModels().catch(() => []);
  const cur = String(getSetting('voice.voiceName') || '');
  if (gone.some((id) => cur === id || cur.startsWith(`${id}/`))) {
    await setSetting('voice.voiceName', '').catch(() => {});
    await setSetting('voice.provider', 'webspeech').catch(() => {});
  }
  await Promise.all([piperProvider.refresh(), deviceSTT.refresh(), pron.refresh()]);
}
