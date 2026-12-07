import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { AutoSaver } from '../src/data/autosave.js';

const tick = () => new Promise((r) => setImmediate(r));

test('REL-008: 마지막 변경 1초 후 저장', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const saved = [];
  const a = new AutoSaver(async (v) => { saved.push(v); });
  a.change(1); mock.timers.tick(500); a.change(2); mock.timers.tick(999);
  assert.deepEqual(saved, []);
  mock.timers.tick(1); await tick();
  assert.deepEqual(saved, [2]);
  mock.timers.reset();
});

test('REL-008: 연속 변경 중에도 최대 5초 간격으로 저장', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const saved = [];
  const a = new AutoSaver(async (v) => { saved.push(v); });
  for (let i = 0; i < 12; i++) { a.change(i); mock.timers.tick(450); }
  await tick();
  assert.equal(saved.length, 1, '5초 시점에 1회 저장');
  mock.timers.reset();
});

test('REL-008: flush는 즉시 저장하고 상태를 알린다', async () => {
  const states = [];
  const a = new AutoSaver(async () => {}, { onStatus: (s) => states.push(s) });
  a.change('x');
  assert.equal(a.hasPending, true);
  await a.flush();
  assert.deepEqual(states, ['pending', 'saving', 'saved']);
  assert.equal(a.hasPending, false);
  await a.dispose();
});

test('REL-008: 저장 실패 시 error 상태, 변경은 다시 저장 대상', async () => {
  let fail = true;
  const states = [];
  const a = new AutoSaver(async () => { if (fail) throw new Error('quota'); }, { onStatus: (s) => states.push(s) });
  a.change('x');
  await a.flush();
  assert.equal(states.at(-1), 'error');
  assert.equal(a.hasPending, true);
  fail = false;
  await a.flush();
  assert.equal(states.at(-1), 'saved');
  await a.dispose();
});
