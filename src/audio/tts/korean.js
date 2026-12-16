/**
 * 우리말 음성(학습 안내·끊어 읽기 해석의 뜻 읽기). 영어 공급자(Piper 등)와 따로 브라우저 내장 TTS의 한국어 음성을 쓴다.
 * 한국어 음성이 없으면 소리 없이 글을 읽을 시간만큼 기다린다(readMs). 기기 밖으로 보내는 것은 없다(무료 원칙).
 */

const KO = /^ko([-_]|$)/i;

/** @param {SpeechSynthesis | undefined} synth */
function koreanVoice(synth) {
  const voices = synth?.getVoices?.() || [];
  const ko = voices.filter((v) => KO.test(String(v.lang || '')));
  return ko.find((v) => v.localService) || ko[0] || null;
}

/** 한국어 음성으로 읽을 수 있는지. */
export function hasKoreanVoice(synth = globalThis.speechSynthesis) {
  return typeof globalThis.SpeechSynthesisUtterance === 'function' && !!koreanVoice(synth);
}

/**
 * 소리 없이 글을 읽는 데 드는 시간(ms): 0.4초 + 글자당 60ms, 최대 5초.
 * @param {string} text
 */
export const readMs = (text) => Math.min(5000, 400 + String(text || '').length * 60);

/**
 * 우리말을 읽는다.
 * @param {string} text
 * @param {{ volume?: number, rate?: number, silentWait?: boolean, synth?: SpeechSynthesis }} [opt]
 *   silentWait: 한국어 음성이 없을 때 읽는 시간만큼 기다린다(기본 true, false면 바로 끝남)
 * @returns {{ done: Promise<void>, cancel: () => void, voiced: boolean }}
 */
export function speakKorean(text, opt = {}) {
  const synth = opt.synth || globalThis.speechSynthesis;
  const voice = text && typeof globalThis.SpeechSynthesisUtterance === 'function' ? koreanVoice(synth) : null;
  if (!voice) {
    let timer = 0;
    let finish = () => {};
    const done = new Promise((resolve) => {
      finish = resolve;
      if (opt.silentWait === false || !text) resolve();
      else timer = setTimeout(resolve, readMs(text));
    });
    return { done, voiced: false, cancel: () => { clearTimeout(timer); finish(); } };
  }
  const u = new SpeechSynthesisUtterance(String(text).replace(/\s+/g, ' ').trim());
  u.lang = voice.lang;
  u.voice = voice;
  u.rate = opt.rate ?? 1;
  u.volume = opt.volume ?? 1;
  let settle = () => {};
  const done = new Promise((resolve) => {
    settle = resolve;
    u.onend = () => resolve();
    u.onerror = () => resolve(); // 안내 음성 오류는 학습을 막지 않는다
  });
  // 엔진이 끝 알림을 주지 않는 경우에 대비한 상한(글 길이 × 넉넉한 시간)
  const guard = setTimeout(settle, 4000 + String(text).length * 250);
  done.then(() => clearTimeout(guard));
  synth.speak(u);
  return { done, voiced: true, cancel: () => { synth.cancel(); settle(); } };
}
