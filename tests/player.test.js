import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Player } from '../src/audio/player.js';

/** 말하기가 수동으로 끝나는 가짜 공급자. */
function fakeProvider() {
  const spoken = [];
  let finish = null;
  return {
    spoken,
    end: () => finish?.(),
    provider: {
      id: 'fake', labelKey: 'x', producesAudio: false, isAvailable: () => true, listVoices: async () => [],
      speak(text) {
        spoken.push(text);
        let res;
        const done = new Promise((r) => { res = r; });
        finish = res;
        return { done, cancel: () => res() };
      },
    },
  };
}
const tick = () => new Promise((r) => setImmediate(r));
const items = ['A', 'B', 'C'].map((x) => ({ id: x, text: x }));

function make() {
  const f = fakeProvider();
  const states = [];
  const p = new Player({
    getProvider: () => f.provider,
    getOptions: () => ({ locale: 'en-US', rate: 1, volume: 1, gapMs: 0 }),
    onChange: (s) => states.push(`${s.state}:${s.item?.id ?? '-'}`),
    wait: async () => {},
  });
  return { f, p, states };
}

test('AUD-003: 목록을 순서대로 끝까지 재생하고 idle로 돌아온다', async () => {
  const { f, p, states } = make();
  p.play(items);
  for (let i = 0; i < 3; i++) { await tick(); f.end(); }
  await tick();
  assert.deepEqual(f.spoken, ['A', 'B', 'C']);
  assert.equal(states.at(-1), 'idle:-');
  assert.equal(p.index, 0);
});

test('AUD-004/005: 일시정지 후 재개하면 같은 문장부터 이어진다', async () => {
  const { f, p } = make();
  p.play(items);
  await tick(); f.end(); await tick(); // A 끝, B 재생 중
  p.pause();
  assert.equal(p.state, 'paused');
  p.resume();
  await tick();
  assert.deepEqual(f.spoken, ['A', 'B', 'B']);
});

test('AUD-006: 정지하면 위치가 첫 문장으로 초기화된다', async () => {
  const { f, p } = make();
  p.play(items, 1);
  await tick();
  p.stop();
  assert.equal(p.state, 'idle');
  assert.equal(p.index, 0);
  f.end();
});

test('다음 문장 이동은 재생 중이면 이어서 재생', async () => {
  const { f, p } = make();
  p.play(items);
  await tick();
  p.step(1);
  await tick();
  assert.deepEqual(f.spoken, ['A', 'B']);
  assert.equal(p.current.id, 'B');
});

// ---------- 반복 재생(SRS-AUD-009~011) ----------
import { nextPosition, normalizeRepeat } from '../src/audio/player.js';

/** 끝까지 재생시키며 (문장, 회차/전체) 순서를 모은다. */
async function playAll(list, repeat, limit = 400) {
  const f = fakeProvider();
  const seen = [];
  const p = new Player({
    getProvider: () => f.provider,
    getOptions: () => ({ locale: 'en-US', rate: 1, volume: 1, gapMs: 0 }),
    onChange: (s) => { if (s.state === 'playing') seen.push(`${s.item.id}${s.round}/${s.rounds}`); },
    wait: async () => {},
  });
  p.setRepeat(repeat);
  p.play(list);
  for (let i = 0; i < limit && p.state !== 'idle'; i++) { await tick(); f.end(); }
  await tick();
  return { spoken: f.spoken, seen, p };
}

test('TC-AUD-009: 문장 반복 — 지정 횟수만큼 정확히 재생하고 회차(3/10)를 알린다', async () => {
  const one = [{ id: 'A', text: 'A' }];
  const r = await playAll(one, { count: 10, mode: 'each' });
  assert.equal(r.spoken.length, 10);
  assert.deepEqual([...new Set(r.seen)], Array.from({ length: 10 }, (_, i) => `A${i + 1}/10`));
  assert.equal(r.p.state, 'idle');
  for (const n of [1, 2, 99]) assert.equal((await playAll(one, { count: n })).spoken.length, n);
});

test('TC-AUD-010: 범위 반복 — 범위 전체 반복과 문장별 n회 반복 후 다음 문장의 순서', async () => {
  const range = await playAll(items, { count: 2, mode: 'range' });
  assert.deepEqual(range.spoken, ['A', 'B', 'C', 'A', 'B', 'C']);
  assert.deepEqual([...new Set(range.seen)], ['A1/2', 'B1/2', 'C1/2', 'A2/2', 'B2/2', 'C2/2']);
  const each = await playAll(items, { count: 3, mode: 'each' });
  assert.deepEqual(each.spoken, ['A', 'A', 'A', 'B', 'B', 'B', 'C', 'C', 'C']);
  assert.deepEqual([...new Set(each.seen)], ['A1/3', 'A2/3', 'A3/3', 'B1/3', 'B2/3', 'B3/3', 'C1/3', 'C2/3', 'C3/3']);
});

test('TC-AUD-011: 무한 반복 — 정지할 때까지 계속하고 정지하면 회차를 초기화한다', async () => {
  const f = fakeProvider();
  const p = new Player({ getProvider: () => f.provider, getOptions: () => ({ locale: 'en-US', rate: 1, volume: 1, gapMs: 0 }), wait: async () => {} });
  p.setRepeat({ count: 0, mode: 'range' });
  p.play(items);
  for (let i = 0; i < 3000; i++) { await tick(); f.end(); }
  await tick();
  assert.equal(p.state, 'playing');
  assert.ok(f.spoken.length >= 2999);
  assert.equal(p.round, Math.floor((f.spoken.length - 1) / 3) + 1);
  p.stop();
  assert.equal(p.state, 'idle');
  assert.equal(p.round, 1);
  // 순수 함수: 무한이면 끝이 없다.
  assert.deepEqual(nextPosition({ index: 2, round: 500 }, 3, { count: 0, mode: 'range' }), { index: 0, round: 501 });
  assert.deepEqual(nextPosition({ index: 0, round: 9 }, 1, { count: 0, mode: 'each' }), { index: 0, round: 10 });
});

test('반복 설정 정리: 1~99, 0 = 무한, 잘못된 값은 1회·문장별', () => {
  assert.deepEqual(normalizeRepeat({ count: 150, mode: 'range' }), { count: 99, mode: 'range' });
  assert.deepEqual(normalizeRepeat({ count: -3 }), { count: 1, mode: 'each' });
  assert.deepEqual(normalizeRepeat({ count: 0 }), { count: 0, mode: 'each' });
  assert.deepEqual(normalizeRepeat({ count: 'x', mode: 'z' }), { count: 1, mode: 'each' });
});
