import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimateMs, remainingMs, nextCps, overallPct, splitDuration, MP3_DEFAULT_CPS } from '../src/audio/mp3/eta.js';

test('예상 소요 시간: 새로 합성할 글자 수 ÷ 초당 글자 수, 실측 없으면 기본값', () => {
  assert.equal(estimateMs(0, 40), 0);
  assert.equal(estimateMs(4000, 40), 100000);
  assert.equal(estimateMs(MP3_DEFAULT_CPS * 10, 0), 10000);
});

test('남은 시간: 실측이 쌓이면 실제 속도, 그 전에는 예상에서 경과 시간을 뺀다', () => {
  // 1초 미만 경과: 예상 4000자 / 40자 = 100초에서 0.5초 뺌
  assert.equal(remainingMs({ elapsedMs: 500, doneChars: 10, totalChars: 4000, cps: 40 }), 99500);
  // 20초에 1000자 합성 → 남은 3000자 = 60초(기기가 예상보다 느려도 실측을 따른다)
  assert.equal(remainingMs({ elapsedMs: 20000, doneChars: 1000, totalChars: 4000, cps: 100 }), 60000);
  assert.equal(remainingMs({ elapsedMs: 20000, doneChars: 4000, totalChars: 4000 }), 0);
  // 예상보다 오래 걸려도 음수가 되지 않는다
  assert.equal(remainingMs({ elapsedMs: 900, doneChars: 0, totalChars: 10, cps: 1000 }), 0);
});

test('합성 속도 갱신: 짧은 실행은 무시, 직전 값과 평균', () => {
  assert.equal(nextCps(0, 50, 5000), 0);
  assert.equal(nextCps(0, 1000, 500), 0);
  assert.equal(nextCps(0, 1000, 25000), 40);
  assert.equal(nextCps(40, 1000, 50000), 30);
});

test('전체 진행률: 합성은 글자 기준 95%, 합치기 5%, 단계가 바뀌어도 뒤로 가지 않는다', () => {
  const c = { doneChars: 500, totalChars: 1000 };
  assert.equal(overallPct({ phase: 'synth', done: 3, total: 10 }, c), 47);
  assert.equal(overallPct({ phase: 'synth', done: 10, total: 10 }, { doneChars: 1000, totalChars: 1000 }), 95);
  assert.equal(overallPct({ phase: 'merge', done: 0, total: 10 }, c), 95);
  assert.equal(overallPct({ phase: 'merge', done: 10, total: 10 }, c), 100);
  // 모두 캐시(새로 합성할 글자 0)면 문장 수 기준
  assert.equal(overallPct({ phase: 'synth', done: 5, total: 10 }, { doneChars: 0, totalChars: 0 }), 47);
});

test('시간 표시: 5초 단위 올림, 분·초', () => {
  assert.deepEqual(splitDuration(0), { min: 0, sec: 5 });
  assert.deepEqual(splitDuration(42000), { min: 0, sec: 45 });
  assert.deepEqual(splitDuration(60000), { min: 1, sec: 0 });
  assert.deepEqual(splitDuration(97000), { min: 1, sec: 40 });
});
