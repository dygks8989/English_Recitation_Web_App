/**
 * 브라우저 내장 TTS 어댑터(Web Speech API, DEC-003 대체 어댑터).
 * 제약: 오디오 데이터를 얻을 수 없어 캐시·MP3 생성 불가, 일시정지 후 재개는 문장 처음부터 다시 읽는다.
 */

import { guessGender, isEnglishVoice, normalizeLocale } from './voiceInfo.js';

/** 이 간격(ms) 이하면 다음 문장을 미리 큐에 넣어 이어 읽는다. */
const GAPLESS_MS = 80;

/** 음성 목록 로딩 대기(Chrome은 voiceschanged 이후에 채워진다). */
function loadVoices(synth) {
  const voices = synth.getVoices();
  if (voices.length) return Promise.resolve(voices);
  return new Promise((resolve) => {
    const done = () => resolve(synth.getVoices());
    synth.addEventListener('voiceschanged', done, { once: true });
    setTimeout(done, 1500);
  });
}

/**
 * @param {SpeechSynthesis} [synth]
 * @returns {import('./provider.js').TTSProvider}
 */
export function createWebSpeechProvider(synth = globalThis.speechSynthesis) {
  /** @type {{ key: string, handle: any } | null} */
  let pending = null;
  const keyOf = (text, opt) => [String(text).replace(/\s+/g, ' ').trim(), opt.voiceId || '', opt.locale, opt.rate, opt.volume].join('\u0001');
  /** 발화 하나를 엔진 큐에 넣고 핸들을 돌려준다. started = 실제로 소리가 나기 시작한 때. */
  function utter(text, opt) {
    // 줄바꿈·연속 공백은 엔진이 쉼으로 읽으므로 한 칸 공백으로 바꿔 한 문장을 이어 읽게 한다.
    const u = new SpeechSynthesisUtterance(String(text).replace(/\s+/g, ' ').trim());
    u.lang = opt.locale;
    u.rate = opt.rate;
    u.volume = opt.volume;
    const voice = synth.getVoices().find((v) => v.voiceURI === opt.voiceId)
      || synth.getVoices().find((v) => normalizeLocale(v.lang) === opt.locale);
    if (voice) {
      u.voice = voice;
      // Android는 voice보다 lang으로 엔진 음성을 고르므로 고른 음성의 언어(억양)를 그대로 넣는다.
      if (voice.lang) u.lang = String(voice.lang).replace('_', '-');
    }
    let settle;
    let onStart;
    const started = new Promise((r) => { onStart = r; });
    const done = new Promise((resolve, reject) => {
      settle = { resolve, reject };
      u.onstart = () => onStart();
      u.onend = () => { onStart(); resolve(); };
      u.onerror = (e) => { onStart(); (e.error === 'interrupted' || e.error === 'canceled' ? resolve() : reject(new Error(e.error))); };
    });
    synth.speak(u);
    return {
      done,
      started,
      cancel: () => { pending = null; synth.cancel(); settle.resolve(); },
    };
  }
  return {
    id: 'webspeech',
    labelKey: 'tts.webspeech',
    producesAudio: false,
    isAvailable: () => !!synth && typeof globalThis.SpeechSynthesisUtterance === 'function',

    /** 영어 음성 전체(억양 구분 없이). local = 기기 안에서 합성(인터넷 불필요). */
    async listVoices() {
      const voices = await loadVoices(synth);
      return voices
        .filter(isEnglishVoice)
        .map((v) => ({ id: v.voiceURI, name: v.name, locale: normalizeLocale(v.lang), gender: guessGender(v.name),
          local: v.localService !== false, natural: /natural|neural|enhanced|premium/i.test(v.name), isDefault: !!v.default, provider: 'webspeech' }));
    },

    /** 음성 목록이 바뀌면(시스템 음성 설치·Chrome 지연 로딩) 알린다. 해제 함수를 돌려준다. */
    onVoicesChanged(fn) {
      synth?.addEventListener?.('voiceschanged', fn);
      return () => synth?.removeEventListener?.('voiceschanged', fn);
    },

    speak(text, opt) {
      const key = keyOf(text, opt);
      // 미리 큐에 넣어 둔 다음 문장이면 그 핸들을 그대로 쓴다(엔진이 이어 읽어 문장 사이 지연이 없다).
      if (pending) {
        const p = pending;
        pending = null;
        if (p.key === key) return p.handle;
        synth.cancel();
      }
      return utter(text, opt);
    },

    /**
     * 문장 간 간격이 거의 0이면 다음 문장을 엔진 큐에 미리 넣는다(SRS-AUD-003: 엔진의 끝 알림·시작 지연이 간격을 늘리지 않게).
     * 간격이 있으면 넣지 않는다(재생기가 시작 지연을 빼고 기다린다).
     */
    prefetch(text, opt) {
      if (pending || !(Number(opt.gapMs) <= GAPLESS_MS) || !synth.speaking) return;
      pending = { key: keyOf(text, opt), handle: utter(text, opt) };
    },
  };
}
