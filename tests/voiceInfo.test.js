import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guessGender, isEnglishVoice, normalizeLocale } from '../src/audio/tts/voiceInfo.js';
import { createWebSpeechProvider } from '../src/audio/tts/webspeech.js';

test('VCE-004: 음성 이름으로 성별 추정', () => {
  assert.equal(guessGender('Google UK English Female'), 'female');
  assert.equal(guessGender('Google UK English Male'), 'male');
  assert.equal(guessGender('Google US English'), 'female');
  assert.equal(guessGender('Microsoft Aria Online (Natural) - English (United States)'), 'female');
  assert.equal(guessGender('Microsoft Guy Online (Natural) - English (United States)'), 'male');
  assert.equal(guessGender('Daniel'), 'male');
  assert.equal(guessGender('English United States'), 'unknown');
});

test('VCE-004: 영어 음성 판정·언어 태그 정규화', () => {
  assert.ok(isEnglishVoice({ lang: 'en-US' }) && isEnglishVoice({ lang: 'en_IN' }) && isEnglishVoice({ lang: 'eng-USA' }) && isEnglishVoice({ lang: 'en' }));
  assert.ok(!isEnglishVoice({ lang: 'fr-FR', name: 'Google français' }) && !isEnglishVoice({ lang: 'es-US' }));
  assert.equal(normalizeLocale('en_gb'), 'en-GB');
  assert.equal(normalizeLocale('eng-USA'), 'en-US');
  assert.equal(normalizeLocale('en'), 'en');
});

test('VCE-004: 브라우저 음성 목록 — 억양 구분 없이 영어 전체, 설명 정보 포함', async () => {
  const synth = { getVoices: () => [
    { voiceURI: 'a', name: 'Google US English', lang: 'en-US', localService: false },
    { voiceURI: 'b', name: 'English India', lang: 'en_IN', localService: true, default: true },
    { voiceURI: 'c', name: 'Microsoft Libby Online (Natural)', lang: 'en-GB', localService: false },
    { voiceURI: 'd', name: 'Google 日本語', lang: 'ja-JP' },
  ], addEventListener() {}, removeEventListener() {} };
  const p = createWebSpeechProvider(synth);
  const list = await p.listVoices();
  assert.deepEqual(list.map((v) => [v.id, v.locale, v.gender, v.local, v.natural]),
    [['a', 'en-US', 'female', false, false], ['b', 'en-IN', 'unknown', true, false], ['c', 'en-GB', 'female', false, true]]);
});
