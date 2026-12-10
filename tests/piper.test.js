import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPiperProvider } from '../src/audio/tts/piper.js';
import { cacheKey, normalizeText } from '../src/audio/tts/cache.js';
import { pcmToWav, wavDurationMs } from '../src/audio/tts/wav.js';
import { Player } from '../src/audio/player.js';

const tick = () => new Promise((r) => setTimeout(r, 0));

/** 워커 대역: load·synth 요청을 세고 0.5초 분량 PCM을 돌려준다. */
function fakeWorker(log) {
  return () => {
    const w = {
      postMessage(msg) {
        log.push(msg.type + (msg.type === 'synth' ? `:${msg.text}@${msg.rate}` : `:${msg.modelId}`));
        setTimeout(() => w.onmessage({ data: msg.type === 'synth'
          ? { id: msg.id, ok: true, pcm: new Float32Array(11025).fill(0.1), sampleRate: 22050, ms: 5 }
          : { id: msg.id, ok: true } }), 0);
      },
    };
    return w;
  };
}
function memCache() {
  const m = new Map();
  return { m, get: async (k) => m.get(k)?.blob || null, put: async (k, blob, meta) => { m.set(k, { blob, meta }); } };
}
/** <audio> 대역: currentTime을 직접 움직인다. */
function fakeAudio(list) {
  return (url) => {
    const a = { url, currentTime: 0, paused: true, volume: 1, plays: 0,
      play() { a.paused = false; a.plays++; return Promise.resolve(); }, pause() { a.paused = true; } };
    list.push(a);
    return a;
  };
}
const models = [{ id: 'us', name: 'US', locale: 'en-US' }, { id: 'gb', name: 'GB', locale: 'en-GB' }];
function make() {
  const log = [], audios = [], cache = memCache();
  const p = createPiperProvider({ createWorker: fakeWorker(log), readModel: async () => ({ onnx: new Blob([]), config: {} }),
    listInstalled: async () => models, cache, createAudio: fakeAudio(audios) });
  return { p, log, audios, cache };
}

test('WAV: 16비트 모노 머리글·길이·범위 자르기', () => {
  const wav = pcmToWav(Float32Array.from([0, 1, -1, 2, -2]), 22050);
  assert.equal(wav.length, 44 + 10);
  assert.equal(new TextDecoder().decode(wav.slice(0, 4)), 'RIFF');
  const v = new DataView(wav.buffer);
  assert.equal(v.getInt16(46, true), 32767);
  assert.equal(v.getInt16(48, true), -32768);
  assert.equal(v.getInt16(50, true), 32767);
  assert.equal(wavDurationMs(pcmToWav(new Float32Array(22050), 22050)), 1000);
});

test('MP3-006: 캐시 키 — 정규화 텍스트 같으면 같고, 조건 1개만 달라도 다름', async () => {
  const base = { provider: 'piper', voice: 'us', locale: 'en-US', rate: 1, format: 'wav' };
  assert.equal(normalizeText('  Hello\n  world '), 'Hello world');
  const k = await cacheKey('Hello world', base);
  assert.equal(await cacheKey(' Hello   world', base), k);
  for (const [f, v] of [['provider', 'x'], ['voice', 'gb'], ['locale', 'en-GB'], ['rate', 1.2], ['format', 'mp3']]) {
    assert.notEqual(await cacheKey('Hello world', { ...base, [f]: v }), k, f);
  }
  assert.notEqual(await cacheKey('Hello world!', base), k);
});

test('ITF-001: 설치 모델이 없으면 사용 불가, 억양별 모델 선택', async () => {
  const empty = createPiperProvider({ listInstalled: async () => [] });
  await empty.refresh();
  assert.equal(empty.isAvailable(), false);
  await assert.rejects(empty.synthesize('Hi', { locale: 'en-US', rate: 1, volume: 1 }), (e) => e.key === 'tts.piper.noModel');
  const { p, log } = make();
  await p.refresh();
  assert.equal(p.isAvailable(), true);
  assert.deepEqual((await p.listVoices()).map((v) => v.locale), ['en-US', 'en-GB']);
  await p.synthesize('Hi', { locale: 'en-GB', rate: 1, volume: 1 });
  assert.deepEqual(log, ['load:gb', 'synth:Hi@1']);
  await p.synthesize('Hi', { locale: 'en-GB', voiceId: 'us', rate: 1, volume: 1 });
  assert.deepEqual(log.slice(2), ['load:us', 'synth:Hi@1'], 'voiceId 우선');
});

test('DEC-003: 억양에 맞는 기기 내 모델이 없으면 브라우저 음성으로 대체', async () => {
  const said = [];
  const fb = { speak: (text) => { said.push(text); return { done: Promise.resolve(), cancel() {} }; } };
  const p = createPiperProvider({ listInstalled: async () => [models[0]], fallback: () => fb, createWorker: fakeWorker([]),
    readModel: async () => ({ onnx: new Blob([]), config: {} }), cache: memCache(), createAudio: fakeAudio([]) });
  await p.refresh();
  await p.speak('Cheerio', { locale: 'en-AU', rate: 1, volume: 1 }).done;
  assert.deepEqual(said, ['Cheerio']);
  p.speak('Howdy', { locale: 'en-US', rate: 1, volume: 1 }).cancel();
  assert.deepEqual(said, ['Cheerio'], '모델이 있으면 기기 내 음성');
});

test('MP3-006 ①②/REL-006: 같은 조건 2회(동시 포함) 합성 1회, 속도만 달라도 새로 합성', async () => {
  const { p, log, cache } = make();
  await p.refresh();
  const opt = { locale: 'en-US', rate: 1, volume: 1, sentenceId: 's1' };
  const [a, b] = await Promise.all([p.synthesize('Good morning.', opt), p.synthesize('Good morning.', opt)]);
  await p.synthesize('Good morning.', opt);
  assert.equal(log.filter((x) => x.startsWith('synth')).length, 1);
  assert.equal(a, b);
  assert.equal(a.type, 'audio/wav');
  assert.equal(cache.m.size, 1);
  const meta = [...cache.m.values()][0].meta;
  assert.deepEqual([meta.provider, meta.voice, meta.locale, meta.rate, meta.format, meta.durationMs, meta.sentenceId], ['piper', 'us', 'en-US', 1, 'wav', 500, 's1']);
  await p.synthesize('Good morning.', { ...opt, rate: 1.5 });
  assert.deepEqual(log.filter((x) => x.startsWith('synth')), ['synth:Good morning.@1', 'synth:Good morning.@1.5']);
});

test('AUD-005: 일시정지 후 재개는 같은 오디오를 그 위치부터 이어 재생(처음부터 다시 합성·재생하지 않음)', async () => {
  const { p, log, audios } = make();
  await p.refresh();
  const player = new Player({ getProvider: () => p, getOptions: () => ({ locale: 'en-US', rate: 1, volume: 1, gapMs: 0 }), wait: async () => {} });
  player.play([{ id: 'a', text: 'One.' }, { id: 'b', text: 'Two.' }]);
  for (let i = 0; i < 10; i++) await tick();
  const first = audios.find((x) => x.url && x.plays);
  assert.ok(first);
  first.currentTime = 1.234;
  player.pause();
  assert.equal(player.state, 'paused');
  assert.equal(first.paused, true);
  player.resume();
  assert.equal(player.state, 'playing');
  assert.equal(first.paused, false);
  assert.equal(first.currentTime, 1.234, '위치 유지(오차 0ms)');
  assert.equal(first.plays, 2);
  assert.ok(log.includes('synth:Two.@1'), '다음 문장 미리 합성');
  assert.equal(log.filter((x) => x === 'synth:One.@1').length, 1);
  first.onended();
  for (let i = 0; i < 10; i++) await tick();
  assert.equal(player.current.id, 'b');
  assert.equal(log.filter((x) => x === 'synth:Two.@1').length, 1, '미리 합성한 음성 재사용');
  player.stop();
});

test('VCE-004/ITF-016: Kokoro — 모델 하나의 목소리가 각각 항목이 되고, 합성 요청에 목소리·espeak 억양을 넘긴다', async () => {
  const msgs = [];
  const worker = () => {
    const w = { postMessage(msg) { msgs.push(msg); setTimeout(() => w.onmessage({ data: msg.type === 'synth'
      ? { id: msg.id, ok: true, pcm: new Float32Array(2400), sampleRate: 24000, ms: 1 } : { id: msg.id, ok: true } }), 0); } };
    return w;
  };
  const loads = [];
  const p = createPiperProvider({ createWorker: worker, cache: memCache(),
    readModel: async (id) => { loads.push(id); return { onnx: new Blob([]), config: { engine: 'kokoro' }, voices: { af_heart: new Blob([]), bm_george: new Blob([]) } }; },
    listInstalled: async () => [{ id: 'kokoro-82m-v1.0-q8', name: 'Kokoro', locale: 'en-US' }, { id: 'us', name: 'US', locale: 'en-US' }] });
  await p.refresh();
  const voices = await p.listVoices();
  assert.equal(voices.length, 8, 'Kokoro 7 + Piper 1');
  const george = voices.find((v) => v.id === 'kokoro-82m-v1.0-q8/bm_george');
  assert.deepEqual([george.name, george.locale, george.gender, george.engine, george.local], ['Kokoro George', 'en-GB', 'male', 'kokoro', true]);
  assert.equal(p.resolveVoice({ locale: 'en-GB' }).id, 'kokoro-82m-v1.0-q8/bf_emma', '이름이 없으면 억양으로');
  await p.synthesize('Hello.', { voiceId: george.id, locale: 'en-US', rate: 1.2 });
  await p.synthesize('Hello.', { voiceId: 'kokoro-82m-v1.0-q8/af_heart', locale: 'en-US', rate: 1.2 });
  assert.deepEqual(loads, ['kokoro-82m-v1.0-q8'], '같은 모델은 한 번만 적재');
  const synth = msgs.filter((m) => m.type === 'synth');
  assert.deepEqual(synth.map((m) => [m.voice, m.lang]), [['bm_george', 'en-gb-x-rp'], ['af_heart', 'en-us']]);
  assert.ok(msgs.find((m) => m.type === 'load').voices.af_heart, '목소리 스타일을 함께 적재');
});

test('VCE-007: 합성 대기 상태 — 모델 적재 → 합성(조각 진행) → 끝, 캐시 적중은 적재·합성 단계 없음, 미리 합성을 기다리면 이어서 알림', async () => {
  const { beginTtsWait, currentTtsWait, onTtsWait, estimateFraction } = await import('../src/audio/tts/activity.js');
  // 진행률: 조각 진행과 예상 시간 중 큰 값, 95% 상한, 합성 전 단계는 0
  assert.equal(estimateFraction({ phase: 'load', startedAt: 0, estimateMs: 100, chunkDone: 0, chunkTotal: 0 }, 50), 0);
  assert.equal(estimateFraction({ phase: 'synth', startedAt: 0, estimateMs: 1000, chunkDone: 0, chunkTotal: 0 }, 400), 0.4);
  assert.equal(estimateFraction({ phase: 'synth', startedAt: 0, estimateMs: 1000, chunkDone: 2, chunkTotal: 3 }, 100), 2 / 3);
  assert.equal(estimateFraction({ phase: 'synth', startedAt: 0, estimateMs: 100, chunkDone: 0, chunkTotal: 0 }, 5000), 0.95);
  const w = beginTtsWait();
  assert.equal(currentTtsWait().phase, 'prepare');
  w.end();
  assert.equal(currentTtsWait(), null);

  // 워커가 조각 진행을 먼저 보내고 결과를 보낸다
  const log = [];
  const worker = () => {
    const wk = { postMessage(msg) {
      log.push(msg.type);
      setTimeout(() => {
        if (msg.type === 'synth') wk.onmessage({ data: { id: msg.id, progress: { done: 1, total: 2 } } });
        wk.onmessage({ data: msg.type === 'synth' ? { id: msg.id, ok: true, pcm: new Float32Array(2205), sampleRate: 22050, ms: 5 } : { id: msg.id, ok: true } });
      }, 0);
    } };
    return wk;
  };
  const audios = [];
  const p = createPiperProvider({ createWorker: worker, readModel: async () => ({ onnx: new Blob([]), config: {} }),
    listInstalled: async () => models, cache: memCache(), createAudio: fakeAudio(audios) });
  await p.refresh();
  const seen = [];
  const off = onTtsWait(() => { const j = currentTtsWait(); seen.push(j ? `${j.phase}:${j.chunkDone}/${j.chunkTotal}` : 'none'); });
  await new Promise((r) => { p.speak('A fairly long sentence to synthesize.', { voiceId: 'us', locale: 'en-US' }); const t = setInterval(() => { if (audios.length) { clearInterval(t); r(); } }, 1); });
  assert.ok(seen.includes('load:0/0'), seen.join(','));
  assert.ok(seen.includes('synth:0/0'), seen.join(','));
  assert.ok(seen.includes('synth:1/2'), seen.join(','));
  assert.equal(seen.at(-1), 'none');
  // 같은 문장 다시 = 캐시 적중: 적재·합성 단계 없이 끝
  seen.length = 0;
  await new Promise((r) => { const n = audios.length; p.speak('A fairly long sentence to synthesize.', { voiceId: 'us', locale: 'en-US' }); const t = setInterval(() => { if (audios.length > n) { clearInterval(t); r(); } }, 1); });
  assert.ok(!seen.some((s) => s.startsWith('load') || s.startsWith('synth')), seen.join(','));
  // 미리 합성 중인 문장을 재생하면 그 작업의 단계를 이어 받는다(이미 적재된 모델 → 적재 단계 없음)
  seen.length = 0;
  p.prefetch('Another sentence here, prefetched.', { voiceId: 'us', locale: 'en-US' });
  await new Promise((r) => { const n = audios.length; p.speak('Another sentence here, prefetched.', { voiceId: 'us', locale: 'en-US' }); const t = setInterval(() => { if (audios.length > n) { clearInterval(t); r(); } }, 1); });
  assert.ok(seen.some((s) => s.startsWith('synth')), seen.join(','));
  assert.ok(!seen.some((s) => s.startsWith('load')), seen.join(','));
  assert.equal(seen.at(-1), 'none');
  off();
});
