import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RecordingMonitor, rmsDb } from '../src/audio/recorder.js';
import { createWebSpeechSTT, mapSpeechError } from '../src/audio/stt/webspeech.js';

test('SPK-002: 최대 녹음 시간 도달 시 자동 종료', () => {
  const m = new RecordingMonitor({ maxMs: 120000 });
  assert.equal(m.feed(-20, 119900), null);
  assert.equal(m.feed(-20, 120000), 'max');
});

test('SPK-003: −50dBFS 미만 3초 지속 시 무음 종료(말을 시작한 뒤부터)', () => {
  const m = new RecordingMonitor({ maxMs: 120000, silenceMs: 3000 });
  assert.equal(m.feed(-80, 0), null);
  assert.equal(m.feed(-80, 5000), null, '말하기 전 침묵은 세지 않는다');
  assert.equal(m.feed(-20, 5100), null);
  assert.equal(m.feed(-60, 5200), null);
  assert.equal(m.feed(-60, 8100), null);
  assert.equal(m.feed(-30, 8150), null, '소리가 나면 다시 센다');
  assert.equal(m.feed(-55, 8200), null);
  assert.equal(m.feed(-55, 11200), 'silence');
  const off = new RecordingMonitor({ maxMs: 120000, silenceMs: null });
  off.feed(-20, 0);
  assert.equal(off.feed(-90, 60000), null, '무음 종료 끔');
});

test('SPK-002: RMS dBFS', () => {
  assert.equal(rmsDb(new Float32Array(10)), -100);
  assert.equal(Math.round(rmsDb(new Float32Array(10).fill(1))), 0);
  assert.equal(Math.round(rmsDb(new Float32Array(10).fill(0.1))), -20);
});

/** 가짜 SpeechRecognition: 시험에서 이벤트를 직접 보낸다. */
function fakeEnv() {
  const env = { last: null };
  env.webkitSpeechRecognition = class {
    constructor() { env.last = this; this.starts = 0; }
    start() { this.starts++; }
    stop() { setTimeout(() => this.onend?.(), 0); }
    abort() { this.aborted = true; }
    emit(text, confidence = 0.8, index = 0) {
      const results = [];
      results[index] = Object.assign([{ transcript: text, confidence }], { isFinal: true });
      this.onresult?.({ resultIndex: index, results });
    }
  };
  return env;
}

test('ITF-006/008: 내장 인식 — 확정 결과 연결, 신뢰도, 브라우저 종료 시 재시작', async () => {
  const env = fakeEnv();
  const stt = createWebSpeechSTT(env);
  assert.equal(stt.isAvailable(), true);
  assert.equal(createWebSpeechSTT({}).isAvailable(), false, '미지원 환경 감지');
  const ses = stt.listen({ locale: 'en-GB' });
  const r = env.last;
  assert.equal(r.lang, 'en-GB');
  r.emit('four score and', 0.9);
  r.onend(); // 무음으로 브라우저가 끝냄 → 다시 시작
  assert.equal(r.starts, 2);
  r.emit('seven years ago', 0.7);
  const res = await ses.stop();
  assert.equal(res.text, 'four score and seven years ago');
  assert.equal(res.confidence, 0.8);
});

test('ITF-006: 내장 인식 — Android 누적·재전송 확정 결과는 한 번만 잇는다', async () => {
  const { mergeFinals } = await import('../src/audio/stt/webspeech.js');
  const m = (...a) => mergeFinals(a.map((text) => ({ text }))).map((f) => f.text).join(' ');
  assert.equal(m('four score', 'Four score and seven years ago.'), 'Four score and seven years ago.', '누적 결과는 대체');
  assert.equal(m('four score and', 'seven years ago', 'four score and seven years ago'), 'four score and seven years ago');
  assert.equal(m('four score and', 'seven years ago', 'seven years ago'), 'four score and seven years ago', '같은 결과 재전송은 버림');
  assert.equal(m('a new nation', 'conceived in liberty'), 'a new nation conceived in liberty');
  const env = fakeEnv();
  const ses = createWebSpeechSTT(env).listen({ locale: 'en-US' });
  const r = env.last;
  r.emit('four score', 0.9, 0);
  r.emit('four score and seven', 0.9, 0); // 같은 위치 다시 보냄 → 덮어씀
  r.emit('four score and seven years ago', 0.9, 1); // 다음 위치에 누적 문장
  r.onend();
  r.emit('four score and seven years ago', 0.9, 0); // 재시작 뒤 같은 문장
  assert.equal((await ses.stop()).text, 'four score and seven years ago');
});

test('ITF-008/ERR-007: 인식 오류 구분', async () => {
  assert.equal(mapSpeechError('not-allowed'), 'error.mic.denied');
  assert.equal(mapSpeechError('audio-capture'), 'error.mic.none');
  assert.equal(mapSpeechError('network'), 'error.stt.failed');
  const env = fakeEnv();
  const ses = createWebSpeechSTT(env).listen({ locale: 'en-US' });
  env.last.onerror({ error: 'network' });
  await assert.rejects(ses.stop(), (e) => e.key === 'error.stt.failed');
  const env2 = fakeEnv();
  const ses2 = createWebSpeechSTT(env2).listen({ locale: 'en-US' });
  env2.last.onerror({ error: 'no-speech' });
  assert.deepEqual(await ses2.stop(), { text: '', confidence: null, note: 'speech: no-speech' }, '무음은 빈 결과(원인 no-speech)');
});

test('ITF-006: Android 브라우저 인식 중에는 마이크를 열지 않고 시간만 잰다', async () => {
  const { createTimerRecorder, liveSttBlocksRecording } = await import('../src/audio/recorder.js');
  assert.equal(liveSttBlocksRecording('Mozilla/5.0 (Linux; Android 13; SM-S911N) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36'), true);
  assert.equal(liveSttBlocksRecording('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36'), false);
  const r = createTimerRecorder();
  const ticks = [];
  let auto = null;
  await r.start({ maxMs: 250, onTick: (x) => ticks.push(x), onAutoStop: (why) => { auto = why; } });
  await new Promise((res) => setTimeout(res, 450));
  assert.equal(auto, 'max');
  assert.ok(ticks.length >= 2 && ticks.every((x) => x.db === null), JSON.stringify(ticks));
  assert.equal(await r.stop(), null, '녹음 파일 없음');
  r.release();
});
