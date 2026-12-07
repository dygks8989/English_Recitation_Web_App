/**
 * 브라우저 내장 TTS 어댑터(Web Speech API, DEC-003 대체 어댑터).
 * 제약: 오디오 데이터를 얻을 수 없어 캐시·MP3 생성 불가, 일시정지 후 재개는 문장 처음부터 다시 읽는다.
 */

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
  return {
    id: 'webspeech',
    labelKey: 'tts.webspeech',
    producesAudio: false,
    isAvailable: () => !!synth && typeof globalThis.SpeechSynthesisUtterance === 'function',

    async listVoices() {
      const voices = await loadVoices(synth);
      return voices
        .filter((v) => /^en[-_]/i.test(v.lang))
        .map((v) => ({ id: v.voiceURI, name: v.name, locale: v.lang.replace('_', '-'), gender: 'unknown', provider: 'webspeech' }));
    },

    speak(text, opt) {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = opt.locale;
      u.rate = opt.rate;
      u.volume = opt.volume;
      const voice = synth.getVoices().find((v) => v.voiceURI === opt.voiceId)
        || synth.getVoices().find((v) => v.lang.replace('_', '-') === opt.locale);
      if (voice) u.voice = voice;
      let settle;
      const done = new Promise((resolve, reject) => {
        settle = { resolve, reject };
        u.onend = () => resolve();
        u.onerror = (e) => (e.error === 'interrupted' || e.error === 'canceled' ? resolve() : reject(new Error(e.error)));
      });
      synth.speak(u);
      return {
        done,
        cancel: () => { synth.cancel(); settle.resolve(); },
      };
    },
  };
}
