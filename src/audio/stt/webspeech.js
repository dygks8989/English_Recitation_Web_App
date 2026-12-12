/**
 * 브라우저 내장 음성 인식(Web Speech API, SRS-ITF-006) 어댑터. live 방식.
 * Chrome은 인식 음성을 Google 서버로 보낸다(external: true → 화면에 안내).
 *
 * 처리 로직: continuous 모드로 시작하고 확정(isFinal) 결과만 모은다. 사용자가 멈추기 전에 브라우저가
 * 인식을 끝내면(무음 등) 다시 시작해 녹음 시간 전체를 듣는다. stop()은 마지막 결과가 확정될 때(end 이벤트)까지 기다린다.
 * Android Chrome은 continuous 모드에서 같은 결과 위치를 다시 보내거나, 앞 확정 결과를 포함한 누적 문장을 새 확정
 * 결과로 보낸다("four score" → "four score and seven"). 그대로 이으면 같은 문장이 여러 번 들어가므로
 * ① 결과는 (시작 회차, 위치)별로 덮어쓰고 ② 이을 때 `mergeFinals`로 앞 결과를 포함한 결과는 대체, 이미 들어간 결과는 버린다.
 */

/** 비교형: 소문자, 영문·숫자·아포스트로피만, 공백 하나. @param {string} s */
const normFinal = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * 확정 결과를 차례로 잇되 누적 결과의 중복을 없앤다.
 * 새 결과가 지금까지 이은 글(또는 마지막 결과)로 시작하면 그것을 대체하고, 이미 이은 글의 끝부분과 같으면 버린다.
 * @template {{ text: string }} T
 * @param {T[]} finals
 * @returns {T[]}
 */
export function mergeFinals(finals) {
  /** @type {T[]} */
  const out = [];
  for (const f of finals) {
    const n = normFinal(f.text);
    if (!n) continue;
    const all = normFinal(out.map((x) => x.text).join(' '));
    const last = out.length ? normFinal(out[out.length - 1].text) : '';
    if (all && (n === all || n.startsWith(all + ' '))) { out.length = 0; out.push(f); continue; }
    if (last && (n === last || n.startsWith(last + ' '))) { out[out.length - 1] = f; continue; }
    if (all === n || all.endsWith(' ' + n)) continue;
    out.push(f);
  }
  return out;
}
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
      /** @type {Map<string, { text: string, confidence: number }>} 키 = 시작 회차:결과 위치(다시 보내면 덮어씀) */
      const finals = new Map();
      let round = 0;
      let error = '';
      /** 무시한 오류(no-speech 등): 결과가 비었을 때 원인으로 알린다. */
      let ignored = '';
      let stopping = false;
      let ended;
      const endP = new Promise((r) => { ended = r; });
      rec.onresult = (e) => {
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const r = e.results[i];
          if (r.isFinal) finals.set(`${round}:${i}`, { text: String(r[0].transcript || '').trim(), confidence: r[0].confidence });
        }
      };
      rec.onerror = (e) => {
        if (e.error === 'no-speech' || e.error === 'aborted') { if (e.error === 'no-speech') ignored = e.error; return; }
        error = e.error;
      };
      rec.onend = () => {
        if (!stopping && !error) {
          try { round++; rec.start(); return; } catch { /* 다시 시작 실패: 끝낸다 */ }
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
          const list = mergeFinals([...finals.values()]);
          const conf = list.map((f) => f.confidence).filter((c) => typeof c === 'number' && c > 0);
          return {
            text: list.map((f) => f.text).join(' '),
            confidence: conf.length ? Math.round((conf.reduce((a, b) => a + b, 0) / conf.length) * 100) / 100 : null,
            note: list.length ? '' : (ignored ? `speech: ${ignored}` : 'speech: no result'),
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
