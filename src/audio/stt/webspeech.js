/**
 * 브라우저 내장 음성 인식(Web Speech API, SRS-ITF-006) 어댑터. live 방식.
 * Chrome은 인식 음성을 Google 서버로 보낸다(external: true → 화면에 안내).
 *
 * 처리 로직: continuous 모드로 시작하고 확정(isFinal) 결과만 모은다. 사용자가 멈추기 전에 브라우저가
 * 인식을 끝내면(무음 등) 다시 시작해 녹음 시간 전체를 듣는다. stop()은 마지막 결과가 확정될 때(end 이벤트)까지 기다린다.
 */
import { STT_TIMEOUT_MS } from './provider.js';

/**
 * 오류 이름 → ko.json 키.
 * @param {string} code SpeechRecognitionErrorEvent.error
 */
export function mapSpeechError(code) {
  if (code === 'not-allowed' || code === 'service-not-allowed') return 'error.mic.denied';
  if (code === 'audio-capture') return 'error.mic.none';
  return 'error.stt.failed';
}

/**
 * @param {any} [env] 시험용 전역(SpeechRecognition 주입)
 * @returns {import('./provider.js').STTProvider}
 */
export function createWebSpeechSTT(env = globalThis) {
  const Rec = () => env.SpeechRecognition || env.webkitSpeechRecognition;
  return {
    id: 'webspeech',
    labelKey: 'stt.webspeech',
    mode: 'live',
    external: true,
    isAvailable: () => !!Rec(),
    listen({ locale }) {
      const R = Rec();
      const rec = new R();
      rec.lang = locale;
      rec.continuous = true;
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      /** @type {{ text: string, confidence: number }[]} */
      const finals = [];
      let error = '';
      /** 무시한 오류(no-speech 등): 결과가 비었을 때 원인으로 알린다. */
      let ignored = '';
      let stopping = false;
      let ended;
      const endP = new Promise((r) => { ended = r; });
      rec.onresult = (e) => {
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const r = e.results[i];
          if (r.isFinal) finals.push({ text: String(r[0].transcript || '').trim(), confidence: r[0].confidence });
        }
      };
      rec.onerror = (e) => {
        if (e.error === 'no-speech' || e.error === 'aborted') { if (e.error === 'no-speech') ignored = e.error; return; }
        error = e.error;
      };
      rec.onend = () => {
        if (!stopping && !error) {
          try { rec.start(); return; } catch { /* 다시 시작 실패: 끝낸다 */ }
        }
        ended();
      };
      rec.start();
      return {
        async stop() {
          stopping = true;
          try { rec.stop(); } catch { /* 이미 끝남 */ }
          let timer;
          const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(Object.assign(new Error('stt timeout'), { key: 'error.stt.timeout' })), STT_TIMEOUT_MS); });
          try { await Promise.race([endP, timeout]); } finally { clearTimeout(timer); }
          if (error) throw Object.assign(new Error('stt ' + error), { key: mapSpeechError(error), cause: `speech: ${error}` });
          const conf = finals.map((f) => f.confidence).filter((c) => typeof c === 'number' && c > 0);
          return {
            text: finals.map((f) => f.text).filter(Boolean).join(' '),
            confidence: conf.length ? Math.round((conf.reduce((a, b) => a + b, 0) / conf.length) * 100) / 100 : null,
            note: finals.length ? '' : (ignored ? `speech: ${ignored}` : 'speech: no result'),
          };
        },
        abort() {
          stopping = true;
          rec.onresult = null;
          try { rec.abort(); } catch { /* 이미 끝남 */ }
        },
      };
    },
  };
}
