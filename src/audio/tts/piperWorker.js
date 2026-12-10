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
 * 모든 파일은 같은 출처(vendor/)와 OPFS 모델에서만 읽으므로 합성 중 외부 네트워크 요청이 없다(ITF-001 ②).
 *
 * 메시지: { type:'load', id, modelId, onnx: Blob, config } → { id, ok }
 *        { type:'synth', id, text, rate } → { id, ok, pcm: Float32Array, sampleRate }
 */
/* eslint-env worker */
/* global importScripts, createPiperPhonemize */

const VENDOR = new URL('../../../vendor/', self.location.href).href;
const ESPEAK_FILES = ['phontab', 'phonindex', 'phondata', 'intonations', 'en_dict', 'lang/gmw/en', 'lang/gmw/en-US', 'lang/gmw/en-GB-x-rp'];

let phonemizer = null; // Promise<{ M, takeOut }>
let ort = null;
let session = null; // { modelId, s, config }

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

async function load({ modelId, onnx, config }) {
  if (session?.modelId === modelId) return;
  const o = await loadOrt();
  await loadPhonemizer();
  const buf = new Uint8Array(await onnx.arrayBuffer());
  const prev = session;
  session = null;
  prev?.s.release?.();
  session = { modelId, s: await o.InferenceSession.create(buf), config };
}

/** 텍스트 → espeak 출력(JSON: phoneme_ids). */
async function phonemize(text, voice) {
  const { M, takeOut } = await loadPhonemizer();
  M.callMain(['-l', voice, '--input', JSON.stringify([{ text }]), '--espeak_data', '/espeak-ng-data']);
  const out = takeOut();
  if (!out) throw new Error('phonemize failed');
  return JSON.parse(out);
}

async function synth({ text, rate }) {
  if (!session) throw new Error('model not loaded');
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
