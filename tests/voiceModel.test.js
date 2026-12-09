import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { MODEL_CATALOG, modelSize } from '../src/audio/models/catalog.js';
import { downloadModelFiles, readModelFile, fileNameOf } from '../src/audio/models/manager.js';

/** 메모리 OPFS 대역(시험에 필요한 메서드만). */
class FakeDir {
  constructor() { this.entries = new Map(); }
  async getDirectoryHandle(name, o = {}) {
    if (!this.entries.has(name)) { if (!o.create) throw new DOMException('nf', 'NotFoundError'); this.entries.set(name, new FakeDir()); }
    return this.entries.get(name);
  }
  async getFileHandle(name, o = {}) {
    if (!this.entries.has(name)) { if (!o.create) throw new DOMException('nf', 'NotFoundError'); this.entries.set(name, new FakeFile()); }
    return this.entries.get(name);
  }
  async removeEntry(name) { if (!this.entries.delete(name)) throw new DOMException('nf', 'NotFoundError'); }
}
class FakeFile {
  constructor() { this.parts = []; }
  async createWritable() { const parts = []; return { write: async (c) => parts.push(c), close: async () => { this.parts = parts; } }; }
  async getFile() { return new Blob(this.parts); }
}

const sha = (b) => createHash('sha256').update(b).digest('hex');
const bytes = (n, v) => new Uint8Array(n).fill(v);
/** 가짜 모델 항목과 그 파일 내용. */
function fakeEntry() {
  const a = bytes(5000, 1), b = bytes(30, 2);
  const entry = { id: 'm1', kind: 'tts', files: [
    { url: 'https://x.test/v/m1.onnx', size: a.length, sha256: sha(a) },
    { url: 'https://x.test/v/m1.onnx.json', size: b.length, sha256: sha(b) },
  ] };
  return { entry, bodies: { [entry.files[0].url]: a, [entry.files[1].url]: b } };
}
/** 1000바이트씩 나눠 흘리는 fetch 대역. */
const fakeFetch = (bodies, { corrupt } = {}) => async (url, { signal } = {}) => {
  const data = bodies[url];
  if (!data) return { ok: false, status: 404 };
  let i = 0;
  return { ok: true, status: 200, body: new ReadableStream({ pull(c) {
    if (signal?.aborted) { c.error(new DOMException('aborted', 'AbortError')); return; }
    if (i >= data.length) { c.close(); return; }
    const chunk = data.slice(i, i + 1000); i += 1000;
    if (corrupt && url.endsWith('.onnx') && i === 1000) chunk[0] = 9;
    c.enqueue(chunk);
  } }) };
};

test('ITF-016: 목록 — 용도·억양·크기·라이선스·출처, en-US·en-GB 각 1개 이상, SHA-256 형식', () => {
  for (const m of MODEL_CATALOG) {
    assert.ok(m.kind && m.locale && modelSize(m) > 0 && m.license && m.source && m.sourceUrl, m.id);
    for (const f of m.files) assert.match(f.sha256, /^[0-9a-f]{64}$/);
    assert.equal(fileNameOf(m.files[0].url).endsWith('.onnx'), true);
  }
  assert.ok(MODEL_CATALOG.some((m) => m.kind === 'tts' && m.locale === 'en-US'));
  assert.ok(MODEL_CATALOG.some((m) => m.kind === 'tts' && m.locale === 'en-GB'));
});

test('ITF-016 ②: 내려받기 진행률·OPFS 저장·해시 대조 통과', async () => {
  const { entry, bodies } = fakeEntry();
  const root = new FakeDir();
  const seen = [];
  await downloadModelFiles(entry, { root, fetchFn: fakeFetch(bodies), onProgress: (p) => seen.push(p) });
  assert.equal(seen.at(-1).loaded, modelSize(entry));
  assert.equal(seen.at(-1).total, modelSize(entry));
  assert.ok(seen.length >= 6, '조각마다 진행률');
  const f = await readModelFile('m1', 'm1.onnx', { root });
  assert.equal(f.size, 5000);
});

test('ITF-016 ③: 해시 불일치 시 폐기·오류 키', async () => {
  const { entry, bodies } = fakeEntry();
  const root = new FakeDir();
  await assert.rejects(downloadModelFiles(entry, { root, fetchFn: fakeFetch(bodies, { corrupt: true }) }), (e) => e.key === 'voiceModel.err.hash');
  assert.equal(await readModelFile('m1', 'm1.onnx', { root }), null, '부분 파일을 남기지 않음');
});

test('ITF-016 ②: 취소 시 폐기, 네트워크 오류 키', async () => {
  const { entry, bodies } = fakeEntry();
  const root = new FakeDir();
  const ac = new AbortController();
  await assert.rejects(downloadModelFiles(entry, { root, signal: ac.signal, fetchFn: fakeFetch(bodies),
    onProgress: (p) => { if (p.loaded >= 2000) ac.abort(); } }), (e) => e.key === 'voiceModel.err.canceled');
  assert.equal(await readModelFile('m1', 'm1.onnx', { root }), null);
  await assert.rejects(downloadModelFiles(entry, { root, fetchFn: fakeFetch({}) }), (e) => e.key === 'voiceModel.err.network');
  await assert.rejects(downloadModelFiles(entry, { root, fetchFn: async () => { throw new TypeError('Failed to fetch'); } }), (e) => e.key === 'voiceModel.err.network');
});
