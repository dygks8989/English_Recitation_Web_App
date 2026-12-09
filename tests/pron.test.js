import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseAzureResult, assessmentHeader, azureEndpoint, azureErrorKey, isValidRegion, AZURE_ID,
} from '../src/audio/pron/azure.js';
import { createAzurePronProvider } from '../src/audio/pron/provider.js';
import { monthlyLimitSec, PRON_LIMITS, PRON_MONTHLY_MINUTES } from '../src/audio/pron/limits.js';
import { usageLevel, checkQuota, yearMonth, nextMonthStart } from '../src/data/apiUsage.js';
import { sanitizeMeta, scrubText, registerRedaction, makeLogEntry, trimUpTo, LOG_MAX } from '../src/data/log.js';
import { encryptWith, decryptWith, generateMasterKey, last4 } from '../src/data/secrets.js';
import { isSecretSetting, BACKUP_STORES } from '../src/data/backup.js';

const fromB64 = (s) => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0))));

/** Azure 단문 REST 응답 표본(점수가 NBest에 바로 있는 형식). */
const flat = {
  RecognitionStatus: 'Success', Offset: 400000, Duration: 21300000, DisplayText: 'Four score and seven years ago.',
  NBest: [{
    Confidence: 0.97, Lexical: 'four score and seven years ago', Display: 'Four score and seven years ago.',
    AccuracyScore: 88.4, FluencyScore: 92, CompletenessScore: 83.3, PronScore: 86.71,
    Words: [
      { Word: 'four', AccuracyScore: 98, ErrorType: 'None', Phonemes: [{ Phoneme: 'f', AccuracyScore: 100 }, { Phoneme: 'ɔ', AccuracyScore: 96 }] },
      { Word: 'score', AccuracyScore: 45, ErrorType: 'Mispronunciation', Phonemes: [] },
      { Word: 'and', AccuracyScore: 0, ErrorType: 'Omission' },
      { Word: 'seven', AccuracyScore: 99, ErrorType: 'None' },
      { Word: 'uh', AccuracyScore: 0, ErrorType: 'Insertion' },
      { Word: 'years', AccuracyScore: 90, ErrorType: 'UnexpectedBreak' },
    ],
  }],
};
/** 점수가 PronunciationAssessment 객체 안에 있는 형식(운율 포함). */
const nested = {
  RecognitionStatus: 'Success', DisplayText: 'Hello world.',
  NBest: [{ Display: 'Hello world.', PronunciationAssessment: { AccuracyScore: 70, FluencyScore: 80, CompletenessScore: 100, ProsodyScore: 65.5, PronScore: 77 },
    Words: [{ Word: 'hello', PronunciationAssessment: { AccuracyScore: 59.9, ErrorType: 'None' }, Phonemes: [{ Phoneme: 'h', PronunciationAssessment: { AccuracyScore: 40 } }] }] }],
};

test('ITF-010 ①: Azure 응답 표본 → 표준 스키마(종합 4종·단어 점수·오류 유형·음소)', () => {
  const r = parseAzureResult(flat, { locale: 'en-US', durationSec: 2.13 });
  assert.equal(r.provider, AZURE_ID);
  assert.deepEqual([r.overall, r.accuracy, r.fluency, r.completeness, r.prosody], [86.7, 88.4, 92, 83.3, null]);
  assert.equal(r.recognized, 'Four score and seven years ago.');
  assert.equal(r.duration_sec, 2.13);
  assert.deepEqual(r.words.map((w) => w.error), ['none', 'mispronunciation', 'omission', 'none', 'insertion', 'break']);
  assert.deepEqual(r.words[0].phonemes, [{ phoneme: 'f', accuracy: 100 }, { phoneme: 'ɔ', accuracy: 96 }]);
  assert.equal(r.words[1].accuracy, 45);
  const n = parseAzureResult(nested);
  assert.deepEqual([n.overall, n.accuracy, n.fluency, n.completeness, n.prosody], [77, 70, 80, 100, 65.5]);
  assert.deepEqual(n.words[0], { word: 'hello', accuracy: 59.9, error: 'none', phonemes: [{ phoneme: 'h', accuracy: 40 }] });
  // PronScore가 없으면 있는 점수의 평균
  const noPron = structuredClone(nested); delete noPron.NBest[0].PronunciationAssessment.PronScore;
  assert.equal(parseAzureResult(noPron).overall, 78.9);
  // 인식 실패 응답
  assert.throws(() => parseAzureResult({ RecognitionStatus: 'NoMatch' }), { key: 'error.pron.noSpeech' });
  assert.throws(() => parseAzureResult({ RecognitionStatus: 'InitialSilenceTimeout' }), { key: 'error.pron.noSpeech' });
});

test('ITF-009: 요청 헤더(참조 텍스트·100점·음소 단위·미스큐·운율), 지역 URL, 상태 코드 → 오류 키', () => {
  const hd = fromB64(assessmentHeader('Café “quote”'));
  assert.deepEqual(hd, { ReferenceText: 'Café “quote”', GradingSystem: 'HundredMark', Granularity: 'Phoneme', Dimension: 'Comprehensive', EnableMiscue: true, EnableProsodyAssessment: true });
  assert.equal(azureEndpoint('koreacentral', 'en-GB'), 'https://koreacentral.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1?language=en-GB&format=detailed');
  for (const bad of ['evil.com/x', 'a', 'Korea Central', 'x?y', '']) assert.equal(isValidRegion(bad), false, bad);
  assert.throws(() => azureEndpoint('evil.com#', 'en-US'), { key: 'error.pron.region' });
  assert.deepEqual([401, 403, 429, 400, 500].map(azureErrorKey), ['error.api.auth', 'error.api.auth', 'error.api.quota', 'error.pron.bad', 'error.pron.failed']);
});

test('ITF-015 ②③: 월 한도 = 무료 한도 이하로만, 80% 경고·100% 차단, 요청 전 초과 차단', () => {
  assert.equal(PRON_LIMITS.azure.freeMonthlySec, 18000);
  assert.equal(PRON_MONTHLY_MINUTES.max, 300);
  assert.equal(monthlyLimitSec(600), 18000); // 무료 한도 초과 설정 불가
  assert.equal(monthlyLimitSec(120), 7200);
  assert.equal(monthlyLimitSec(NaN), 18000);
  assert.deepEqual([usageLevel(0, 100), usageLevel(79.9, 100), usageLevel(80, 100), usageLevel(100, 100), usageLevel(5, 0)], ['ok', 'ok', 'warn', 'blocked', 'blocked']);
  assert.equal(checkQuota(90, 10, 100), true);
  assert.equal(checkQuota(90, 10.5, 100), false);
  assert.equal(checkQuota(100, 0, 100), false);
  assert.equal(yearMonth(new Date(2026, 0, 31, 23, 59)), '2026-01');
  assert.equal(nextMonthStart(new Date(2026, 11, 9)).getTime(), new Date(2027, 0, 1).getTime());
});

/** 시험용 공급자: 1초 = 16000 표본. */
function provider(opt = {}) {
  const calls = [];
  const logs = [];
  let used = opt.used ?? 0;
  const p = createAzurePronProvider({
    info: async () => (opt.noKey ? null : { region: 'koreacentral', last4: 'WXYZ' }),
    readKey: async () => 'SECRETKEY0123456789abcdefWXYZ',
    decode: async () => new Float32Array(Math.round(16000 * (opt.sec ?? 2))),
    usage: { get: async () => used, add: async (s) => { used += s; return used; } },
    limitSec: () => opt.limit ?? 18000,
    log: (level, cat, msg, meta) => { logs.push({ level, cat, msg, meta }); },
    fetchImpl: async (url, init) => { calls.push({ url, init }); return opt.respond ? opt.respond() : { ok: true, status: 200, json: async () => flat }; },
    now: () => 0,
  });
  return { p, calls, logs, used: () => used };
}

test('ITF-009 ①②·SEC-001 ③: 평가 요청 성공(키는 Azure 도메인 헤더에만), 사용량 = 음성 초, 미설정 시 비활성', async () => {
  const { p, calls, logs, used } = provider({ sec: 2.5 });
  await p.refresh();
  assert.equal(p.unavailableReason(), null);
  const r = await p.assess(new Blob([new Uint8Array(10)]), 'Four score and seven years ago.', { locale: 'en-US' });
  assert.equal(r.overall, 86.7);
  assert.equal(calls.length, 1);
  assert.equal(new URL(calls[0].url).hostname, 'koreacentral.stt.speech.microsoft.com');
  assert.equal(calls[0].init.headers['Ocp-Apim-Subscription-Key'], 'SECRETKEY0123456789abcdefWXYZ');
  assert.equal(calls[0].init.headers['Content-Type'], 'audio/wav; codecs=audio/pcm; samplerate=16000');
  assert.equal(calls[0].init.body.length, 44 + 2.5 * 16000 * 2); // 16kHz 16비트 모노 WAV
  assert.equal(used(), 2.5);
  assert.equal(p.state.used, 2.5);
  // 호출 로그: 공급자·소요 시간·결과 코드, 키 없음
  assert.deepEqual(logs.map((l) => [l.cat, l.meta.provider, l.meta.status]), [['api', 'azure', 200]]);
  assert.equal(JSON.stringify(logs).includes('SECRETKEY'), false);

  const off = provider({ noKey: true });
  await off.p.refresh();
  assert.equal(off.p.unavailableReason(), 'noKey');
  await assert.rejects(off.p.assess(new Blob([]), 'x'), { key: 'error.pron.noKey' });
  assert.equal(off.calls.length, 0);
});

test('ITF-015 ②·ERR-009: 한도 도달·초과 예정이면 요청 0건 + 다음 달 재개일 안내, 공급자 429도 같은 안내', async () => {
  const near = provider({ used: 17990, sec: 15 });
  await near.p.refresh();
  assert.equal(near.p.unavailableReason(), null); // 99.9%: 아직 차단 아님
  await assert.rejects(near.p.assess(new Blob([]), 'Hello there.'), (e) => e.key === 'error.api.quota' && e.params.provider === 'Microsoft Azure' && !!e.params.date);
  assert.equal(near.calls.length, 0);
  const full = provider({ used: 18000 });
  await full.p.refresh();
  assert.equal(full.p.unavailableReason(), 'quota');
  await assert.rejects(full.p.assess(new Blob([]), 'Hi.'), { key: 'error.api.quota' });
  const q = provider({ respond: () => ({ ok: false, status: 429, json: async () => ({}) }) });
  await q.p.refresh();
  await assert.rejects(q.p.assess(new Blob([]), 'Hi.'), { key: 'error.api.quota' });
  assert.equal(q.used(), 0); // 거부된 요청은 사용량에 넣지 않는다
  const auth = provider({ respond: () => ({ ok: false, status: 401, json: async () => ({}) }) });
  await auth.p.refresh();
  await assert.rejects(auth.p.assess(new Blob([]), 'Hi.'), { key: 'error.api.auth' });
  assert.equal(auth.logs[0].level, 'WARN');
});

test('ITF-015 ④: 공급자 제한값(최대 길이) 적용, 너무 짧은 녹음·네트워크 오류', async () => {
  const long = provider({ sec: PRON_LIMITS.azure.maxAudioSec + 0.5 });
  await long.p.refresh();
  await assert.rejects(long.p.assess(new Blob([]), 'Long text.'), (e) => e.key === 'error.pron.tooLong' && e.params.max === 30);
  assert.equal(long.calls.length, 0);
  const short = provider({ sec: 0.1 });
  await short.p.refresh();
  await assert.rejects(short.p.assess(new Blob([]), 'Hi.'), { key: 'error.pron.noSpeech' });
  const net = createAzurePronProvider({
    info: async () => ({ region: 'eastus', last4: 'abcd' }), readKey: async () => 'k'.repeat(32), decode: async () => new Float32Array(16000),
    usage: { get: async () => 0, add: async () => 0 }, limitSec: () => 100, log: () => {},
    fetchImpl: async () => { throw new TypeError('Failed to fetch'); },
  });
  await net.refresh();
  await assert.rejects(net.assess(new Blob([]), 'Hi.'), { key: 'error.pron.network' });
});

test('MNT-004 ④: 로그 메타에서 비밀 이름 제거·원문 길이 제한·등록된 키 문자열 가림, 순환 삭제 범위', () => {
  registerRedaction('MYSECRETKEY123456');
  const m = sanitizeMeta({ provider: 'azure', apiKey: 'MYSECRETKEY123456', token: 'x', password: 'y', ms: 12, ok: true, note: 'sent MYSECRETKEY123456 now', text: 'a'.repeat(500), list: [1, 2], obj: { a: 1 } });
  assert.deepEqual(Object.keys(m).sort(), ['list', 'ms', 'note', 'obj', 'ok', 'provider', 'text']);
  assert.equal(m.note, 'sent *** now');
  assert.ok(m.text.length <= 81);
  assert.deepEqual([m.list, m.obj], ['[2]', '{…}']);
  const e = makeLogEntry('BOGUS', 'api', 'error MYSECRETKEY123456', { key: 'MYSECRETKEY123456' });
  assert.equal(e.level, 'INFO');
  assert.equal(JSON.stringify(e).includes('MYSECRETKEY123456'), false);
  assert.equal(scrubText('x'.repeat(10)), 'x'.repeat(10));
  assert.equal(LOG_MAX, 10000);
  assert.equal(trimUpTo(10000, 1), null);
  assert.equal(trimUpTo(10050, 1), 50); // seq 1~50 삭제 → 10,000건
  assert.equal(trimUpTo(10001, 300), 300);
});

test('SEC-001 ②④: 키는 추출 불가 AES-GCM으로 암호화, 마지막 4자만 표시, api./secret. 설정은 백업 제외', async () => {
  const key = await generateMasterKey();
  assert.equal(key.extractable, false);
  await assert.rejects(crypto.subtle.exportKey('raw', key));
  const plain = 'abcdef0123456789ABCDEF0123456789';
  const rec = await encryptWith(key, plain);
  assert.equal(rec.last4, '6789');
  assert.equal(last4(plain), '6789');
  assert.equal(Buffer.from(rec.ct).toString('latin1').includes(plain), false);
  assert.equal(await decryptWith(key, rec), plain);
  const other = await generateMasterKey();
  await assert.rejects(decryptWith(other, rec));
  assert.ok(isSecretSetting('api.azureSpeech'));
  assert.ok(isSecretSetting('secret.masterKey'));
  assert.equal(isSecretSetting('pron.monthlyMinutes'), false);
  assert.equal(BACKUP_STORES.includes('logs'), false);
  assert.equal(BACKUP_STORES.includes('api_usage'), false);
});
