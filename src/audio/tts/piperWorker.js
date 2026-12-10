/**
 * 기기 내 TTS 합성 워커(SRS-ITF-001/016). classic 워커(importScripts 필요)로 띄운다.
 *
 * 처리 로직
 * 1) 음소 변환: vendor/piper-phonemize(espeak-ng WASM, Piper용 rhasspy 포크). 원본 .data 묶음(18MB, 전 언어) 대신
 *    영어 파일만 FS에 직접 쓴다. `$ww: true`는 내장 .data 로더를 건너뛰게 하는 Emscripten 플래그다.
 *    callMain 출력(JSON)의 phoneme_ids는 Piper 기본 음소 표(모든 espeak 계열 Piper 음성 공통)에 따른 ID다.
 * 2) 추론: vendor/onnxruntime-web(WASM). 페이지가 교차 출처 격리(서비스 워커가 COOP/COEP를 붙임)되어 있으면
 *    여러 스레드(최대 4)로, 아니면 단일 스레드로 돈다.
 *    - Piper: 입력 input(int64 ID)·input_lengths·scales[noise, length, noise_w] → output(float32 PCM).
 *      속도는 length_scale을 나눠 반영한다(rate 2 = 길이 절반).
 *    - Kokoro: 음소 문자열(espeak 출력의 phonemes, kokoro.js와 같은 치환)을 토크나이저 표로 문자별 ID로 바꾸고
 *      앞뒤에 0을 붙여 input_ids로, 음성 스타일 표(510×256)의 (토큰 수 − 2)번째 행을 style로, rate를 speed로 넣어
 *      waveform(24kHz)을 얻는다. 510 토큰을 넘으면 구두점·공백에서 나눠 합성하고 이어 붙인다.
 * 모든 파일은 같은 출처(vendor/)와 OPFS 모델에서만 읽으므로 합성 중 외부 네트워크 요청이 없다(ITF-001 ②).
 *
 * 메시지: { type:'load', id, modelId, onnx: Blob, config, voices? } → { id, ok }
 *          (Kokoro는 config = { engine: 'kokoro', vocab, sampleRate }, voices = { 음성ID: Blob })
 *        { type:'synth', id, text, rate, voice?, lang? } → { id, ok, pcm: Float32Array, sampleRate }
 */
/* eslint-env worker */
/* global importScripts, createPiperPhonemize */

const VENDOR = new URL('../../../vendor/', self.location.href).href;
const ESPEAK_FILES = ['phontab', 'phonindex', 'phondata', 'intonations', 'en_dict', 'lang/gmw/en', 'lang/gmw/en-US', 'lang/gmw/en-GB-x-rp'];

let phonemizer = null; // Promise<{ M, takeOut }>
let ort = null;
let session = null; // { modelId, s, config, styles? }

/** 스레드 수: 교차 출처 격리일 때만 SharedArrayBuffer를 쓸 수 있다. */
const threads = () => (self.crossOriginIsolated ? Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1)) : 1);

function loadPhonemizer() {
  if (phonemizer) return phonemizer;
  phonemizer = (async () => {
    importScripts(VENDOR + 'piper-phonemize/piper_phonemize.js');
    const [wasm, ...files] = await Promise.all([
      fetch(VENDOR + 'piper-phonemize/piper_phonemize.wasm').then((r) => r.arrayBuffer()),
      ...ESPEAK_FILES.map((f) => fetch(VENDOR + 'piper-phonemize/espeak-ng-data/' + f).then((r) => {
        if (!r.ok) throw new Error('espeak data ' + f);
        return r.arrayBuffer();
      })),
    ]);
    let out = null;
    const M = await createPiperPhonemize({
      $ww: true, noExitRuntime: true, wasmBinary: wasm,
      print: (s) => { out = s; }, printErr: () => {},
      preRun: [(m) => {
        ESPEAK_FILES.forEach((f, i) => {
          const p = '/espeak-ng-data/' + f;
          m.FS.mkdirTree(p.slice(0, p.lastIndexOf('/')));
          m.FS.writeFile(p, new Uint8Array(files[i]));
        });
      }],
    });
    return { M, takeOut: () => { const o = out; out = null; return o; } };
  })();
  phonemizer.catch(() => { phonemizer = null; });
  return phonemizer;
}

async function loadOrt() {
  if (ort) return ort;
  ort = await import(VENDOR + 'onnxruntime-web/ort.wasm.min.mjs');
  ort.env.wasm.numThreads = threads();
  ort.env.wasm.wasmPaths = VENDOR + 'onnxruntime-web/';
  return ort;
}

async function load({ modelId, onnx, config, voices }) {
  if (session?.modelId === modelId) return;
  const o = await loadOrt();
  await loadPhonemizer();
  const buf = new Uint8Array(await onnx.arrayBuffer());
  const styles = {};
  for (const [k, b] of Object.entries(voices || {})) styles[k] = new Float32Array(await b.arrayBuffer());
  const prev = session;
  session = null;
  prev?.s.release?.();
  session = { modelId, s: await o.InferenceSession.create(buf), config, styles };
}

/** 텍스트 → espeak 출력(JSON: phoneme_ids, phonemes). */
async function phonemize(text, voice) {
  const { M, takeOut } = await loadPhonemizer();
  M.callMain(['-l', voice, '--input', JSON.stringify([{ text }]), '--espeak_data', '/espeak-ng-data']);
  const out = takeOut();
  if (!out) throw new Error('phonemize failed');
  return JSON.parse(out);
}

const KOKORO_MAX = 510; // 스타일 표 행 수 = 앞뒤 0을 뺀 최대 토큰 수

/** Kokoro 음소 문자열: 구두점 뒤 공백, espeak 기호를 Kokoro 표 기호로(kokoro.js와 같은 치환). */
const kokoroPhonemes = (list) => list.join(' ')
  .replace(/([.!?;:,])(?=\S)/g, '$1 ').replace(/ʲ/g, 'j').replace(/r/g, 'ɹ').replace(/x/g, 'k').replace(/ɬ/g, 'l')
  .replace(/\s+/g, ' ').trim();

/** 음소 문자열을 KOKORO_MAX 이하 조각으로: 구두점 뒤 → 공백 → 강제 순으로 자른다. */
function chunkPhonemes(ps, max = KOKORO_MAX - 10) {
  const out = [];
  let rest = ps;
  while (rest.length > max) { // 음소 기호는 모두 BMP 문자라 길이 = 토큰 수
    const head = rest.slice(0, max);
    let cut = Math.max(...['. ', '! ', '? ', '; ', ': ', ', '].map((p) => head.lastIndexOf(p)));
    cut = cut > max / 3 ? cut + 1 : head.lastIndexOf(' ');
    if (cut <= 0) cut = head.length;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

async function synthKokoro({ id, text, rate, voice, lang }) {
  const { s, config, styles } = session;
  const style = styles[voice] || Object.values(styles)[0];
  if (!style) throw new Error('voice not loaded');
  const ps = kokoroPhonemes((await phonemize(text, lang || 'en-us')).phonemes || []);
  const parts = [];
  const pieces = chunkPhonemes(ps);
  let done = 0;
  for (const piece of pieces) {
    // 긴 문장은 조각마다 진행을 알린다(화면의 "음성 합성 중 n%", 마지막 조각은 결과와 함께 끝난다)
    if (pieces.length > 1 && done > 0) self.postMessage({ id, progress: { done, total: pieces.length } });
    done++;
    const ids = [...piece].map((c) => config.vocab[c]).filter((x) => x != null);
    if (!ids.length) continue;
    const n = Math.min(ids.length, KOKORO_MAX - 1);
    const feeds = {
      input_ids: new ort.Tensor('int64', BigInt64Array.from([0, ...ids.slice(0, n), 0], (x) => BigInt(x)), [1, n + 2]),
      style: new ort.Tensor('float32', style.slice(n * 256, n * 256 + 256), [1, 256]),
      speed: new ort.Tensor('float32', Float32Array.from([rate || 1]), [1]),
    };
    parts.push((await s.run(feeds)).waveform.data);
  }
  const pcm = new Float32Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) { pcm.set(p, o); o += p.length; }
  return { pcm, sampleRate: config.sampleRate || 24000 };
}

async function synth({ id, text, rate, voice, lang }) {
  if (!session) throw new Error('model not loaded');
  if (session.config.engine === 'kokoro') return synthKokoro({ id, text, rate, voice, lang });
  const { s, config } = session;
  const ids = (await phonemize(text, config.espeak?.voice || 'en-us')).phoneme_ids;
  const inf = config.inference || {};
  const feeds = {
    input: new ort.Tensor('int64', BigInt64Array.from(ids, (x) => BigInt(x)), [1, ids.length]),
    input_lengths: new ort.Tensor('int64', BigInt64Array.from([BigInt(ids.length)]), [1]),
    scales: new ort.Tensor('float32', Float32Array.from([inf.noise_scale ?? 0.667, (inf.length_scale ?? 1) / (rate || 1), inf.noise_w ?? 0.8]), [3]),
  };
  if ((config.num_speakers || 1) > 1) feeds.sid = new ort.Tensor('int64', BigInt64Array.from([0n]), [1]);
  const r = await s.run(feeds);
  return { pcm: Float32Array.from(r.output.data), sampleRate: config.audio?.sample_rate || 22050 };
}

// 요청은 하나씩 순서대로 처리한다(세션 run 동시 호출 방지).
let queue = Promise.resolve();
self.onmessage = (e) => {
  const msg = e.data;
  queue = queue.then(async () => {
    try {
      if (msg.type === 'load') { await load(msg); self.postMessage({ id: msg.id, ok: true }); }
      else if (msg.type === 'synth') {
        const t0 = performance.now();
        const r = await synth(msg);
        self.postMessage({ id: msg.id, ok: true, ...r, ms: performance.now() - t0 }, [r.pcm.buffer]);
      }
    } catch (err) {
      self.postMessage({ id: msg.id, ok: false, error: String(err?.message || err) });
    }
  });
};
