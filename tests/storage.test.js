// 저장소 보호(SRS-REL-007): 영구 저장 요청·상태, 사용량 80% 경고.
import test from 'node:test';
import assert from 'node:assert/strict';
import { storageLevel, storageStatus, requestPersist, STORAGE_WARN } from '../src/data/storage.js';

const fakeNav = (o) => ({ storage: {
  persisted: async () => o.persisted,
  persist: async () => { o.asked = (o.asked || 0) + 1; o.persisted = o.grant; return o.grant; },
  estimate: async () => ({ usage: o.usage, quota: o.quota }),
} });

test('TC-REL-007 ③: 사용량이 할당량의 80%에 도달하면 경고', () => {
  assert.equal(STORAGE_WARN, 0.8);
  assert.deepEqual(storageLevel(79, 100), { ratio: 0.79, warn: false });
  assert.deepEqual(storageLevel(80, 100), { ratio: 0.8, warn: true });
  assert.deepEqual(storageLevel(undefined, 100), { ratio: null, warn: false });
  assert.deepEqual(storageLevel(10, 0), { ratio: null, warn: false });
});

test('TC-REL-007 ①②: 영구 저장 요청과 상태(영구/일반), 미지원 브라우저', async () => {
  const o = { persisted: false, grant: false, usage: 900, quota: 1000 };
  const nav = fakeNav(o);
  assert.equal(await requestPersist(nav), false);
  const s = await storageStatus(nav);
  assert.deepEqual(s, { persisted: false, usage: 900, quota: 1000, ratio: 0.9, warn: true });
  o.grant = true;
  assert.equal(await requestPersist(nav), true);
  assert.equal(await requestPersist(nav), true); // 이미 영구면 다시 묻지 않는다
  assert.equal(o.asked, 2);
  assert.equal((await storageStatus(nav)).persisted, true);
  assert.equal(await requestPersist({}), null);
  assert.deepEqual(await storageStatus({}), { persisted: null, usage: null, quota: null, ratio: null, warn: false });
});
