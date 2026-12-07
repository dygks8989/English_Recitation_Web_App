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
