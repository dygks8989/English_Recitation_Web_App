import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resample, toMono, parseWav, speechSegments } from '../src/audio/stt/engine/audio16k.js';
import { createTokenDecoder } from '../src/audio/stt/engine/tokenizer.js';
import { createDeviceSTT, decodeTo16k } from '../src/audio/stt/device.js';
import { pcmToWav } from '../src/audio/tts/wav.js';

const sine = (hz, rate, sec) => Float32Array.from({ length: Math.round(rate * sec) }, (_, i) => Math.sin((2 * Math.PI * hz * i) / rate));
const rms = (a) => Math.sqrt(a.reduce((s, x) => s + x * x, 0) / a.length);

test('ITF-007: 44.1kHz 스테레오 WAV → 16kHz 모노(길이·통과 대역 유지·앨리어싱 억제)', async () => {
  const L = sine(440, 44100, 1), R = sine(440, 44100, 1);
  const st = new Uint8Array(44 + L.length * 4);
  st.set(pcmToWav(new Float32Array(0), 44100).subarray(0, 44));
  const v = new DataView(st.buffer);
  v.setUint16(22, 2, true); v.setUint32(28, 44100 * 4, true); v.setUint16(32, 4, true); v.setUint32(40, L.length * 4, true); v.setUint32(4, 36 + L.length * 4, true);
  for (let i = 0; i < L.length; i++) { v.setInt16(44 + i * 4, L[i] * 32767, true); v.setInt16(46 + i * 4, R[i] * 32767, true); }
  const w = parseWav(st);
  assert.equal(w.rate, 44100);
  assert.equal(w.channels.length, 2);
  const pcm = await decodeTo16k(new Blob([st]));
  assert.equal(pcm.length, 16000);
  assert.ok(Math.abs(rms(pcm.subarray(100, -100)) - Math.SQRT1_2) < 0.02, '440Hz 진폭 유지');
  // 나이퀴스트(8kHz) 위 12kHz 성분은 거의 사라진다
  const hi = resample(sine(12000, 44100, 0.5), 44100, 16000);
  assert.ok(rms(hi.subarray(100, -100)) < 0.05, 'aliasing ' + rms(hi));
  assert.deepEqual([...toMono([Float32Array.from([1, 0]), Float32Array.from([0, 0])])], [0.5, 0]);
  assert.equal(parseWav(new Uint8Array([1, 2, 3])), null);
});

test('ITF-006: 토큰 디코딩 — sentencepiece(바이트 폴백)·bytelevel, 특수 토큰 제외', () => {
  const sp = createTokenDecoder({ model: { vocab: { '<s>': 1, '</s>': 2, '▁Hello': 3, '▁world': 4, '<0xE2>': 5, '<0x80>': 6, '<0x99>': 7, 's': 8, '.': 9 } },
    added_tokens: [{ id: 1, content: '<s>', special: true }, { id: 2, content: '</s>', special: true }] }, 'sentencepiece');
  assert.equal(sp([1, 3, 4, 5, 6, 7, 8, 9, 2]), 'Hello world’s.');
  const bl = createTokenDecoder({ model: { vocab: { 'ĠAnd': 0, 'Ġso': 1, ',': 2, 'Ġcaf': 3, 'Ã©': 4 } },
    added_tokens: [{ id: 50257, content: '<|startoftranscript|>', special: true }] }, 'bytelevel');
  assert.equal(bl([50257, 0, 1, 2, 3, 4]), 'And so, café');
});

/** 워커 대역: 인식 요청마다 "hello" + 표본 수를 돌려준다. */
function fakeWorker(log, { delay = 0, fail = false } = {}) {
  return () => {
    const w = {
      postMessage(msg) {
        log.push(msg.type);
        setTimeout(() => w.onmessage({ data: fail && msg.type === 'recognize' ? { id: msg.id, ok: false, error: 'boom' }
          : msg.type === 'recognize' ? { id: msg.id, ok: true, text: `hello ${msg.pcm.length}`, ms: 3 } : { id: msg.id, ok: true } }), delay);
      },
      terminate() { log.push('terminate'); },
    };
    return w;
  };
}
const deps = (log, o) => ({ createWorker: fakeWorker(log, o), readModel: async () => ({ encoder: new Blob([]), decoder: new Blob([]), tokenizer: new Blob(['{}']), engine: {} }),
  listInstalled: async () => [{ id: 'm' }], decode: async () => tone(1) });
/** 말소리 대역: 초 단위 길이의 0.3 진폭 사인파. */
function tone(sec, amp = 0.3) { return Float32Array.from({ length: Math.round(sec * 16000) }, (_, i) => amp * Math.sin(i / 8)); }

test('ITF-006 ①②: 모델이 없으면 사용 불가, 있으면 file 방식으로 인식(외부 전송 없음 표시)', async () => {
  const none = createDeviceSTT({ listInstalled: async () => [] });
  await none.refresh();
  assert.equal(none.isAvailable(), false);
  const log = [];
  const p = createDeviceSTT(deps(log));
  await p.refresh();
  assert.equal(p.isAvailable(), true);
  assert.equal(p.mode, 'file');
  assert.equal(p.external, false);
  assert.deepEqual(await p.recognize(new Blob([])), { text: 'hello 16000', confidence: null, note: '' });
  await p.recognize(new Blob([]));
  assert.deepEqual(log, ['load', 'recognize', 'recognize'], '모델은 한 번만 적재');
});

test('ITF-011 ②: 실패·시간 초과 후 같은 녹음으로 다시 인식할 수 있다', async () => {
  const log = [];
  const p = createDeviceSTT({ ...deps(log, { fail: true }) });
  await p.refresh();
  await assert.rejects(p.recognize(new Blob([])), (e) => e.key === 'error.stt.deviceFailed');
  // 시간 한도 = timeoutMs + 녹음 길이(가짜 디코더 1초) → 1,010ms보다 늦으면 시간 초과
  const slow = createDeviceSTT({ ...deps(log, { delay: 1200 }), timeoutMs: 10 });
  await slow.refresh();
  await assert.rejects(slow.recognize(new Blob([])), (e) => e.key === 'error.stt.timeout');
  assert.ok(log.includes('terminate'), '시간 초과 시 워커 재시작');
  const ok = createDeviceSTT(deps(log));
  await ok.refresh();
  const blob = new Blob(['same']);
  const badAudio = createDeviceSTT({ ...deps(log), decode: async () => { throw new Error('x'); } });
  await badAudio.refresh();
  await assert.rejects(badAudio.recognize(blob), (e) => e.key === 'error.stt.deviceFailed');
  assert.equal((await ok.recognize(blob)).text, 'hello 16000');
});

test('ITF-006: listen() 대응 — 녹음 후 stop()에서 인식', async () => {
  const log = [];
  const rec = { start: async () => { log.push('rec.start'); }, stop: async () => { log.push('rec.stop'); return new Blob(['x']); }, release: () => log.push('rec.release') };
  const p = createDeviceSTT({ ...deps(log), createRecorder: () => rec });
  await p.refresh();
  const s = p.listen({ locale: 'en-US' });
  assert.equal((await s.stop()).text, 'hello 16000');
  assert.deepEqual(log, ['rec.start', 'rec.stop', 'rec.release', 'load', 'recognize']);
  const denied = createDeviceSTT({ ...deps(log), createRecorder: () => ({ ...rec, start: async () => { throw Object.assign(new Error('d'), { key: 'error.mic.denied' }); } }) });
  await denied.refresh();
  await assert.rejects(denied.listen({ locale: 'en-US' }).stop(), (e) => e.key === 'error.mic.denied');
});

test('ITF-006: 기기 내 인식 전처리 — 앞뒤 무음 제거·긴 쉼에서 나눔·무음만이면 빈 결과', async () => {
  const cat = (...a) => { const o = new Float32Array(a.reduce((n, x) => n + x.length, 0)); let k = 0; for (const x of a) { o.set(x, k); k += x.length; } return o; };
  const noise = (sec) => Float32Array.from({ length: sec * 16000 }, () => (Math.random() * 2 - 1) * 0.005);
  // 앞 6초 무음(Moonshine이 빈 결과를 내던 조건) → 말소리 2초 + 앞뒤 0.3초만 남는다
  const one = speechSegments(cat(noise(6), tone(2), noise(3)));
  assert.equal(one.length, 1);
  assert.ok(Math.abs(one[0].length / 16000 - 2.6) < 0.05, `구간 길이 ${one[0].length / 16000}`);
  // 1초 넘는 쉼 → 두 구간, 짧은 쉼(0.5초)은 한 구간
  assert.equal(speechSegments(cat(tone(1.5), noise(2), tone(1.5))).length, 2);
  assert.equal(speechSegments(cat(tone(1.5), noise(0.5), tone(1.5))).length, 1);
  // 쉼 없이 말만 있는 녹음도 통째로 남는다
  assert.equal(speechSegments(tone(1.2))[0].length, tone(1.2).length);
  // 무음(잡음)만 · 딸깍 소리(0.1초)만이면 구간 없음
  assert.equal(speechSegments(noise(4)).length, 0);
  assert.equal(speechSegments(cat(noise(2), tone(0.1), noise(2))).length, 0);
  // 공급자: 구간마다 인식해 이어 붙이고, 말소리가 없으면 워커를 부르지 않고 원인을 남긴다
  const log = [];
  const p = createDeviceSTT({ ...deps(log), decode: async () => cat(noise(6), tone(1), noise(2), tone(1)) });
  await p.refresh();
  assert.equal((await p.recognize(new Blob([]))).text, 'hello 25600 hello 20800');
  const quiet = createDeviceSTT({ ...deps(log), decode: async () => noise(3) });
  await quiet.refresh();
  const r = await quiet.recognize(new Blob([]));
  assert.equal(r.text, '');
  assert.match(r.note, /^device: no speech/);
});

test('ITF-006: 원문 참고 인식 — 원문을 잇는 토큰만 가산점, 벗어나면 다음 단어에서 다시 맞춤', async () => {
  const { indexPieces, createReferenceBias, normPiece } = await import('../src/audio/stt/engine/bias.js');
  const pieces = ['<s>', '</s>', '▁four', '▁score', '▁and', '▁seven', '▁sev', 'en', '▁years', '▁ears', ',', '▁for', '<0xE2>', '▁ago'];
  const id = (p) => pieces.indexOf(p);
  assert.equal(normPiece('<0xE2>'), '');
  assert.equal(normPiece('▁Four,'), ' four');
  const idx = indexPieces(pieces);
  const b = createReferenceBias(idx, { text: 'Four score, and seven years ago.', weight: 4 });
  const has = (p) => b.boosted().has(id(p));
  assert.ok(has('▁four') && !has('▁for') && !has('▁score'), '맨 앞은 원문 첫 단어');
  b.push(id('▁four')); b.push(id(','));
  assert.ok(has('▁score') && !has('▁and'), '문장부호는 건너뛰고 다음 단어');
  b.push(id('▁score')); b.push(id('▁and'));
  assert.ok(has('▁seven') && has('▁sev'), '단어 전체·앞 조각 모두');
  assert.equal(b.boosted().get(id('▁seven')), 4, '단어를 끝까지 채우는 조각은 가산점 전부');
  assert.equal(b.boosted().get(id('▁sev')), 2, '단어 앞 조각은 절반(앞 조각만 고르고 다른 소리를 붙여 없는 단어가 되지 않게)');
  b.push(id('▁sev'));
  assert.ok(has('en') && !has('▁years'), '단어 중간이면 나머지 조각');
  b.push(id('en'));
  assert.ok(has('▁years') && !has('▁ears'));
  b.push(id('▁ears')); // 원문과 다르게 인식됨
  assert.equal(b.boosted().size, 0, '원문에서 벗어나면 가산점 없음');
  b.push(id('▁ago'));
  assert.equal(b.boosted().size, 0, '원문 끝');
  b.push(id('▁four'));
  assert.equal(b.boosted().size, 0, '다 읽은 뒤 첫 단어가 다시 나와도 앞으로 되돌아가 반복시키지 않음');
  // 원문에 같은 구절이 두 번 있으면 지나온 쪽으로는 돌아가지 않는다
  const r2 = createReferenceBias(idx, { text: 'four score and seven, and four score', weight: 4 });
  for (const p of ['▁four', '▁score', '▁and', '▁seven', '▁and', '▁four', '▁score']) r2.push(id(p));
  assert.equal(r2.boosted().size, 0, '두 번째 구절 뒤 = 원문 끝(첫 구절 뒤의 and로 돌아가지 않음)');
  // 같은 단어가 앞으로 여러 번 있으면 가장 가까운 곳만 잇는다(뒤쪽 문장으로 건너뛰지 않음)
  const r3 = createReferenceBias(idx, { text: 'and seven. and years', weight: 4 });
  r3.push(id('▁and'));
  assert.ok(r3.boosted().has(id('▁seven')) && !r3.boosted().has(id('▁years')));
  // 앞 구간의 결과(prefix) 뒤에서 이어 간다
  const c = createReferenceBias(idx, { text: 'four score and seven years ago', prefix: 'Four score and', weight: 4 });
  assert.ok(c.boosted().has(id('▁seven')) && !c.boosted().has(id('▁four')));
});

test('ITF-006: 원문 참고 인식 — 긴 원문에서 흔한 단어 하나로 뒤쪽 절로 건너뛰지 않는다(로마서 12장 실기기 사례)', async () => {
  const { indexPieces, createReferenceBias } = await import('../src/audio/stt/engine/bias.js');
  const pieces = ['<s>', '</s>', '▁to', '▁offer', '▁of', 'fe', '▁your', '▁bodies', '▁as', '▁and', '▁be', '▁transformed', '▁tr', "▁god's", '▁will', '▁is', '▁mercy', '▁living'];
  const id = (p) => pieces.indexOf(p);
  const idx = indexPieces(pieces);
  const text = "in view of God's mercy, to offer your bodies as a living sacrifice, holy and pleasing to God. Do not conform to the pattern of this world, but be transformed by the renewing of your mind. Then you will be able to test and approve what God's will is.";
  const b = createReferenceBias(idx, { text, weight: 8 });
  for (const p of ['▁of', "▁god's", '▁mercy', '▁to', '▁of', 'fe']) b.push(id(p)); // "of God's mercy to offe"
  b.push(id('▁and')); // 원문과 다르게 인식
  assert.ok(!b.boosted().has(id('▁be')), '"and" 하나로 뒤쪽 "and"로 건너뛰지 않음');
  b.push(id('▁be'));
  assert.ok(!b.boosted().has(id('▁transformed')) && !b.boosted().has(id('▁tr')), '"be" 하나로 2절로 건너뛰지 않음');
  b.push(id("▁god's"));
  assert.ok(!b.boosted().has(id('▁will')), '"god\'s" 하나로 뒤쪽 "God\'s will"로 건너뛰지 않음');
  // 실제 음성으로 돌아오면(끝 세 단어가 원문과 맞으면) 다시 이어 간다
  for (const p of ['▁to', '▁offer', '▁your']) b.push(id(p));
  assert.ok(b.boosted().has(id('▁bodies')));
  b.push(id('▁bodies'));
  assert.ok(b.boosted().has(id('▁as')));
  // 앞 구간 결과(prefix)가 길어도 위치를 잡는다: 두 번째 "to"(to the pattern) 뒤가 아니라 마지막 단어들 뒤
  const c = createReferenceBias(idx, { text, prefix: "in view of God's mercy, to offer your bodies as a", weight: 8 });
  assert.ok(c.boosted().has(id('▁living')));
});

test('ITF-006: 원문 참고 인식 — 가산점이 있어도 모델이 끝(종료 토큰)을 가장 높게 보면 멈춘다', async () => {
  const { greedyDecode } = await import('../src/audio/stt/engine/seq2seq.js');
  class Tensor { constructor(type, data, dims) { Object.assign(this, { type, data, dims }); } }
  // 토큰 0 = 종료, 1 = 원문 단어. 첫 단계는 1이 최고, 다음 단계는 종료가 1보다 3 높다(가산점 7이면 뒤집힐 차이).
  let step = 0;
  const steps = [[0, 5, 0], [3, 0, -9]];
  const sessions = {
    encoder: { run: async () => ({ last_hidden_state: new Tensor('float32', new Float32Array(1), [1, 1, 1]) }) },
    decoder: { inputNames: ['input_ids', 'encoder_hidden_states'], run: async () => ({ logits: new Tensor('float32', Float32Array.from(steps[Math.min(step++, 1)]), [1, 1, 3]) }) },
  };
  const bias = { weight: 7, push() {}, boosted: () => new Map([[1, 7]]) };
  const out = await greedyDecode({ Tensor }, sessions, { encoderInput: 'x', input: new Float32Array(1), dims: [1, 1], start: [9], eos: 0, maxTokens: 10, bias });
  assert.deepEqual(out, [1], '음성이 끝났으면 원문의 다음 단어를 지어내지 않음');
});

test('ITF-006: 구간 이음 — 구간 끝에서 지어낸 말이 다음 구간과 겹치면 잘라 낸다(실기기 보고 사례)', async () => {
  const { joinSegments } = await import('../src/audio/stt/device.js');
  assert.equal(joinSegments('works for the good of those who have been called a God forept.', 'Who love him? Who have been called according to his purpose.'),
    'works for the good of those Who love him? Who have been called according to his purpose.');
  assert.equal(joinSegments('are the children of God the Spirit you received does not make you slaves so that you receive the Spirit that we are God\'s children',
    'the Spirit you received does not make you slaves So that you live in fear again'),
  'are the children of God the Spirit you received does not make you slaves So that you live in fear again');
  assert.equal(joinSegments('we can not dedicate', 'we can not consecrate'), 'we can not dedicate we can not consecrate', '3단어 반복은 실제 반복으로 둔다');
  assert.equal(joinSegments('', 'four score'), 'four score');
  assert.equal(joinSegments('four score', ''), 'four score');
});

test('ITF-006: 원문 참고 인식 — 공급자가 구간마다 원문·앞 구간 결과를 워커에 넘긴다', async () => {
  const sent = [];
  const createWorker = () => {
    const w = { postMessage(msg) { if (msg.type === 'recognize') sent.push(msg.bias); setTimeout(() => w.onmessage({ data: msg.type === 'recognize' ? { id: msg.id, ok: true, text: `part${sent.length}`, ms: 1 } : { id: msg.id, ok: true } }), 0); }, terminate() {} };
    return w;
  };
  const noise = (sec) => new Float32Array(sec * 16000).map(() => (Math.random() * 2 - 1) * 0.003);
  const cat = (...a) => { const o = new Float32Array(a.reduce((n, x) => n + x.length, 0)); let k = 0; for (const x of a) { o.set(x, k); k += x.length; } return o; };
  const p = createDeviceSTT({ ...deps([]), createWorker, decode: async () => cat(tone(1), noise(2), tone(1)) });
  await p.refresh();
  const r = await p.recognize(new Blob([]), { reference: 'Four score and seven' });
  assert.equal(r.text, 'part1 part2');
  assert.deepEqual(sent.map((b) => [b.text, b.prefix, b.weight > 0]), [['Four score and seven', '', true], ['Four score and seven', 'part1', true]]);
  sent.length = 0;
  await p.recognize(new Blob([]));
  assert.deepEqual(sent, [undefined, undefined], '원문이 없으면 가산점 없음');
});
