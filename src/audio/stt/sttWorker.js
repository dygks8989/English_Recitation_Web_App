/**
 * 기기 내 음성 인식 워커(SRS-ITF-006/016). module 워커.
 * 입력은 16kHz 모노 float32 PCM(SRS-ITF-007 변환은 화면 쪽 공급자가 한다).
 * 모델 종류(engine.kind)에 따라 Moonshine(원시 파형 입력) 또는 Whisper(log-mel 입력)로 인코딩한 뒤
 * seq2seq.js 탐욕 디코딩 → tokenizer.js로 텍스트를 만든다. 같은 출처 vendor/와 OPFS 모델만 쓰므로 외부 요청이 없다.
 *
 * 메시지: { type:'load', id, modelId, encoder: Blob, decoder: Blob, tokenizer: Blob, engine } → { id, ok }
 *        { type:'recognize', id, pcm: Float32Array } → { id, ok, text, ms }
 */
import { greedyDecode } from './engine/seq2seq.js';
import { createTokenDecoder } from './engine/tokenizer.js';
import { whisperFeatures } from './engine/whisperMel.js';

const VENDOR = new URL('../../../vendor/', import.meta.url).href;
let ort = null;
let model = null; // { modelId, sessions, decode, engine }

async function loadOrt() {
  if (ort) return ort;
  ort = await import(VENDOR + 'onnxruntime-web/ort.wasm.min.mjs');
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = VENDOR + 'onnxruntime-web/';
  return ort;
}

async function load(msg) {
  if (model?.modelId === msg.modelId) return;
  const o = await loadOrt();
  const [enc, dec, tok] = await Promise.all([msg.encoder.arrayBuffer(), msg.decoder.arrayBuffer(), msg.tokenizer.text()]);
  const sessions = {
    encoder: await o.InferenceSession.create(new Uint8Array(enc)),
    decoder: await o.InferenceSession.create(new Uint8Array(dec)),
  };
  const engine = msg.engine;
  const prev = model;
  model = { modelId: msg.modelId, sessions, engine, decode: createTokenDecoder(JSON.parse(tok), engine.tokenizer) };
  prev?.sessions.encoder.release?.();
  prev?.sessions.decoder.release?.();
}

async function recognize({ pcm }) {
  if (!model) throw new Error('model not loaded');
  const e = model.engine;
  const sec = pcm.length / 16000;
  const maxTokens = Math.min(e.maxTokens, Math.ceil(sec * e.tokensPerSec) + 10);
  const common = { start: e.start, eos: e.eos, maxTokens, suppress: e.suppress, beginSuppress: e.beginSuppress };
  const ids = e.kind === 'whisper'
    ? await greedyDecode(ort, model.sessions, { ...common, encoderInput: 'input_features', input: whisperFeatures(pcm), dims: [1, 80, 3000] })
    : await greedyDecode(ort, model.sessions, { ...common, encoderInput: 'input_values', input: pcm, dims: [1, pcm.length] });
  return model.decode(ids);
}

let queue = Promise.resolve();
self.onmessage = (ev) => {
  const msg = ev.data;
  queue = queue.then(async () => {
    try {
      if (msg.type === 'load') { await load(msg); self.postMessage({ id: msg.id, ok: true }); }
      else if (msg.type === 'recognize') {
        const t0 = performance.now();
        const text = await recognize(msg);
        self.postMessage({ id: msg.id, ok: true, text, ms: performance.now() - t0 });
      }
    } catch (err) {
      self.postMessage({ id: msg.id, ok: false, error: String(err?.message || err) });
    }
  });
};
