import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHeader, scanFrames, mp3DurationMs, silentFrame, concatMp3, silenceFrameCount } from '../src/audio/mp3/frames.js';
import { createMp3Service, mp3FileName, rangeFileName, safeFilePart, MP3_KBPS } from '../src/audio/mp3/export.js';
import { pcmToWav, wavToPcm16 } from '../src/audio/tts/wav.js';
import { openZipBlob } from '../src/data/zip.js';

/** MPEG-2 Layer III, 64kbps, 22.05kHz, 모노 프레임 n개(208바이트, 패딩 없음). 본문 첫 바이트에 표시값을 넣는다. */
function frames(n, mark = 0, { padding = false, rate = 0 } = {}) {
  const one = () => {
    const size = 208 + (padding ? 1 : 0);
    const f = new Uint8Array(size);
    f.set([0xff, 0xf3, 0x80 | (rate << 2) | (padding ? 2 : 0), 0xc0]);
    f[13] = mark;
    return f;
  };
  const out = new Uint8Array(n * one().length);
  for (let i = 0; i < n; i++) out.set(one(), i * one().length);
  return out;
}
const join = (...a) => { const o = new Uint8Array(a.reduce((s, x) => s + x.length, 0)); let p = 0; for (const x of a) { o.set(x, p); p += x.length; } return o; };

test('MP3 머리글: MPEG-2 L3 64kbps 22.05kHz 모노 → 크기 208·576샘플', () => {
  const f = parseHeader(frames(1), 0);
  assert.deepEqual([f.version, f.bitrate, f.sampleRate, f.mono, f.size, f.samples, f.sideInfo], [2, 64, 22050, true, 208, 576, 9]);
  assert.equal(parseHeader(frames(1, 0, { padding: true }), 0).size, 209);
  // MPEG-1 128kbps 44.1kHz 스테레오: 417바이트, 1152샘플
  const m1 = parseHeader(Uint8Array.from([0xff, 0xfb, 0x90, 0x00]), 0);
  assert.deepEqual([m1.version, m1.bitrate, m1.sampleRate, m1.size, m1.samples, m1.mono], [1, 128, 44100, 417, 1152, false]);
  assert.equal(parseHeader(Uint8Array.from([0xff, 0xfd, 0x90, 0x00]), 0), null, 'Layer II는 거부');
});

test('MP3 프레임 찾기: ID3v2·ID3v1·Info 프레임·잡음 바이트를 건너뛴다', () => {
  const id3 = new Uint8Array(10 + 20); id3.set([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 20]);
  const info = frames(1); info.set([0x49, 0x6e, 0x66, 0x6f], 4 + 9); // 'Info'
  const tag = new Uint8Array(128); tag.set([0x54, 0x41, 0x47]);
  const b = join(id3, info, frames(3), Uint8Array.of(1, 2, 3), frames(2), tag);
  assert.equal(scanFrames(b).length, 5);
  assert.equal(mp3DurationMs(frames(100)), Math.round((100 * 576 * 1000) / 22050));
  assert.equal(mp3DurationMs(new Uint8Array(50)), 0);
});

test('MP3 무음 프레임: 견본 형식을 따르고 패딩·CRC 없음, 부가 정보 0', () => {
  const s = silentFrame(frames(1, 7, { padding: true }), 0);
  const f = parseHeader(s, 0);
  assert.equal(s.length, 208);
  assert.equal(f.padding, 0);
  assert.equal(f.crc, false);
  assert.ok(s.subarray(4).every((x) => x === 0));
});

test('MP3-003 ①: 병합 길이 = 문장 길이 합 + 무음 × (문장 수 − 1) ± 1%, 반복 반영', () => {
  const parts = [frames(80, 1), frames(120, 2), frames(95, 3)];
  const each = parts.map(mp3DurationMs);
  for (const gapMs of [0, 500, 1234, 3000]) {
    const r = concatMp3(parts, { gapMs });
    const expect = each.reduce((a, b) => a + b, 0) + gapMs * (parts.length - 1);
    assert.ok(Math.abs(r.durationMs - expect) <= expect * 0.01, `gap ${gapMs}: ${r.durationMs} vs ${expect}`);
  }
  // 반복 3회: 항목 9개, 간격 8개
  const r = concatMp3(parts, { gapMs: 500, repeat: 3 });
  const expect = each.reduce((a, b) => a + b, 0) * 3 + 500 * 8;
  assert.ok(Math.abs(r.durationMs - expect) <= expect * 0.01);
  assert.equal(silenceFrameCount(500, parseHeader(frames(1), 0)), 19);
});

test('MP3-003: 병합 순서·무음 프레임 배치, 형식이 다르면 거부', async () => {
  const r = concatMp3([frames(2, 1), frames(1, 2)], { gapMs: 100, repeat: 2 }); // 100ms → 4프레임
  const b = new Uint8Array(await r.blob.arrayBuffer());
  const marks = scanFrames(b).map((f) => b[f.offset + 13]);
  assert.deepEqual(marks, [1, 1, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2]);
  assert.equal(r.blob.type, 'audio/mpeg');
  assert.throws(() => concatMp3([frames(2), frames(2, 0, { rate: 1 })]), /mp3.format/);
  assert.throws(() => concatMp3([new Uint8Array(10)]), /mp3.empty/);
});

test('WAV → PCM16: 머리글 청크 순서대로 읽기', () => {
  const wav = pcmToWav(Float32Array.from([0, 0.5, -1]), 22050);
  const { pcm, sampleRate } = wavToPcm16(wav);
  assert.equal(sampleRate, 22050);
  assert.deepEqual([...pcm], [0, 16383, -32768]);
  assert.throws(() => wavToPcm16(new Uint8Array(20)));
});

test('MP3-002: 파일 이름 규칙 {문서제목}_{순번4}_{음성명}.mp3, 금지 문자 치환', () => {
  assert.equal(mp3FileName('My Doc', 7, 'LJSpeech'), 'My Doc_0007_LJSpeech.mp3');
  assert.equal(mp3FileName('a/b:c?', 12, 'Cori'), 'a_b_c__0012_Cori.mp3');
  assert.equal(rangeFileName('Doc', 3, 22, 'Norman', 'zip'), 'Doc_0003-0022_Norman.zip');
  assert.equal(rangeFileName('Doc', 3, 3, 'Norman', 'mp3'), 'Doc_0003_Norman.mp3');
  assert.equal(safeFilePart('   '), 'untitled');
  assert.equal([...safeFilePart('가'.repeat(100))].length, 60);
});

/** 서비스 대역: 합성은 0.1초당 1프레임 분량 PCM, 인코더는 PCM 길이에 맞는 프레임 + 지연 2프레임. */
function makeService() {
  const log = { synth: [], encode: 0 };
  const models = [{ id: 'us', name: 'LJSpeech', locale: 'en-US' }];
  let avail = true;
  const provider = {
    id: 'piper', isAvailable: () => avail,
    resolveVoice: (o) => models.find((m) => m.id === o.voiceId) || models.find((m) => m.locale === o.locale) || null,
    async synthesize(text, opt) { log.synth.push(`${text}@${opt.rate}`); return new Blob([pcmToWav(new Float32Array(text.length * 576), 22050)], { type: 'audio/wav' }); },
  };
  const encoder = { async encode(pcm, rate) { log.encode++; assert.equal(rate, 22050); return frames(Math.ceil(pcm.length / 576) + 2, 9); } };
  const m = new Map();
  const cache = { m, get: async (k) => m.get(k)?.blob || null, put: async (k, blob, meta) => { m.set(k, { blob, meta }); } };
  const svc = createMp3Service({ provider, encoder, cache });
  return { svc, log, cache, setAvail: (v) => { avail = v; } };
}
const sents = (n) => Array.from({ length: n }, (_, i) => ({ id: `s${i + 1}`, text: `Sentence ${i + 1}.`, seq: i + 1 }));
const voice = { locale: 'en-US', rate: 1 };

test('MP3-001 ②: 기기 내 음성 모델이 없으면 mp3.noModel', async () => {
  const { svc, setAvail } = makeService();
  setAvail(false);
  await assert.rejects(svc.exportEach({ title: 'D', sentences: sents(1), voice }), (e) => e.key === 'mp3.noModel');
  assert.equal(MP3_KBPS >= 48, true);
});

test('MP3-002 ①·005·006: 단일 MP3, 20문장 ZIP, 캐시 재사용·조건 변경 시 새로 생성', async () => {
  const { svc, log, cache } = makeService();
  const one = await svc.exportEach({ title: 'Doc', sentences: sents(1), voice, documentId: 'd1' });
  assert.equal(one.name, 'Doc_0001_LJSpeech.mp3');
  assert.equal(one.type, 'audio/mpeg');
  const rec = [...cache.m.values()][0].meta;
  assert.deepEqual([rec.sentenceId, rec.documentId, rec.provider, rec.voice, rec.locale, rec.rate, rec.format], ['s1', 'd1', 'piper', 'us', 'en-US', 1, 'mp3']);
  assert.ok(rec.durationMs > 0 && rec.text);

  const progress = [];
  const zip = await svc.exportEach({ title: 'Doc', sentences: sents(20), voice, documentId: 'd1', onProgress: (p) => progress.push(p) });
  assert.equal(zip.name, 'Doc_0001-0020_LJSpeech.zip');
  const z = await openZipBlob(zip);
  assert.equal(z.names.length, 20);
  assert.equal(z.names[19], 'Doc_0020_LJSpeech.mp3');
  assert.ok(mp3DurationMs(await z.bytes(z.names[0])) > 0);
  assert.deepEqual((({ phase, done, total }) => ({ phase, done, total }))(progress.filter((p) => p.phase === 'synth').at(-1)), { phase: 'synth', done: 20, total: 20 });
  assert.equal(log.encode, 20, '문장 1은 캐시 재사용(인코딩 20회 = 1 + 새 19)');

  await svc.exportEach({ title: 'Doc', sentences: sents(1), voice: { locale: 'en-US', rate: 1.2 } });
  assert.equal(log.encode, 21, '속도가 다르면 새로 생성');
  assert.equal(log.synth.at(-1), 'Sentence 1.@1.2');
});

test('MP3-003·005: 범위 MP3 = 문장 MP3 병합, 문장 ID 목록 기록, 같은 조건은 다시 병합하지 않음', async () => {
  const { svc, cache } = makeService();
  const list = sents(5);
  const f = await svc.exportMerged({ title: 'Doc', sentences: list, voice, gapMs: 500, repeat: 2, documentId: 'd1' });
  assert.equal(f.name, 'Doc_0001-0005_LJSpeech.mp3');
  const each = await Promise.all(list.map(async (s) => mp3DurationMs(new Uint8Array(await (await svc.sentenceMp3(s, voice)).blob.arrayBuffer()))));
  const expect = each.reduce((a, b) => a + b, 0) * 2 + 500 * (list.length * 2 - 1);
  const got = mp3DurationMs(new Uint8Array(await f.arrayBuffer()));
  assert.ok(Math.abs(got - expect) <= expect * 0.01, `${got} vs ${expect}`);
  const range = [...cache.m.values()].find((v) => v.meta.sentenceIds);
  assert.deepEqual(range.meta.sentenceIds, ['s1', 's2', 's3', 's4', 's5']);
  assert.equal(range.meta.durationMs, got);
  const size = cache.m.size;
  await svc.exportMerged({ title: 'Doc', sentences: list, voice, gapMs: 500, repeat: 2 });
  assert.equal(cache.m.size, size, '같은 조건 재요청 시 새 레코드 없음');
  await svc.exportMerged({ title: 'Doc', sentences: list, voice, gapMs: 600, repeat: 2 });
  assert.equal(cache.m.size, size + 1, '무음이 다르면 새 범위 MP3');
});

test('MP3-003 ②: 100문장 병합(음성 생성 후)은 빠르다(Node 참고값)', async () => {
  const parts = Array.from({ length: 100 }, (_, i) => frames(150, i % 200)); // 문장당 약 3.9초
  const t0 = performance.now();
  const r = concatMp3(parts, { gapMs: 500, repeat: 1 });
  const ms = performance.now() - t0;
  assert.ok(r.frames > 15000);
  assert.ok(ms < 3000, `${ms}ms`);
});

test('MP3 생성 취소: 중단 신호면 mp3.canceled', async () => {
  const { svc } = makeService();
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(svc.exportMerged({ title: 'D', sentences: sents(3), voice, gapMs: 0, repeat: 1, signal: ac.signal }), (e) => e.key === 'mp3.canceled');
});
