/**
 * Azure AI Speech 발음 평가 어댑터(SRS-ITF-009/010, DEC-005). 무료 등급(F0) 본인 키만 지원한다.
 * 요청: 단문 음성 인식 REST(https://<지역>.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1)
 *   + Pronunciation-Assessment 헤더(참조 텍스트·100점 척도·음소 단위·미스큐·운율을 담은 JSON의 Base64).
 *   음성은 16kHz·16비트 모노 WAV로 바꿔 보낸다. 키는 이 공급자 도메인 요청의 헤더에만 붙인다(SEC-001 ③).
 * 응답(format=detailed): NBest[0]의 점수(직접 또는 PronunciationAssessment 객체 안)와 Words[]
 *   (Word, ErrorType, AccuracyScore, Phonemes[])를 내부 표준 스키마(PronResult)로 바꾼다.
 *
 * @typedef {{ phoneme: string, accuracy: number }} PronPhoneme
 * @typedef {{ word: string, accuracy: number | null, error: 'none'|'omission'|'insertion'|'mispronunciation'|'break'|'monotone', phonemes: PronPhoneme[] }} PronWord
 * @typedef {{ provider: string, locale: string, overall: number | null, accuracy: number | null, fluency: number | null,
 *   completeness: number | null, prosody: number | null, recognized: string, duration_sec: number, words: PronWord[], assessed_at: string }} PronResult
 */
import { KeyedError } from '../../data/index.js';

export const AZURE_ID = 'azure';

/** 지역 이름 형식(예: koreacentral, eastus). URL 조작 방지를 위해 영문 소문자·숫자만 허용한다. */
export const isValidRegion = (r) => /^[a-z0-9]{3,30}$/.test(String(r));

/**
 * 요청 URL.
 * @param {string} region
 * @param {string} locale
 */
export function azureEndpoint(region, locale) {
  if (!isValidRegion(region)) throw new KeyedError('error.pron.region');
  return `https://${region}.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1?language=${encodeURIComponent(locale)}&format=detailed`;
}

/** UTF-8 문자열 → Base64. */
function b64(s) {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

/**
 * Pronunciation-Assessment 헤더 값.
 * @param {string} referenceText
 * @param {{ granularity?: 'Phoneme'|'Word', prosody?: boolean }} [opt]
 */
export function assessmentHeader(referenceText, opt = {}) {
  return b64(JSON.stringify({
    ReferenceText: referenceText,
    GradingSystem: 'HundredMark',
    Granularity: opt.granularity || 'Phoneme',
    Dimension: 'Comprehensive',
    EnableMiscue: true,
    EnableProsodyAssessment: opt.prosody !== false,
  }));
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10) / 10 : null);
const ERROR_TYPES = { none: 'none', omission: 'omission', insertion: 'insertion', mispronunciation: 'mispronunciation', unexpectedbreak: 'break', missingbreak: 'break', monotone: 'monotone' };

/**
 * 응답 JSON → 표준 스키마(SRS-ITF-010). 인식 실패(NoMatch·InitialSilenceTimeout 등)는 error.pron.noSpeech.
 * @param {any} json
 * @param {{ locale?: string, durationSec?: number }} [opt]
 * @returns {PronResult}
 */
export function parseAzureResult(json, opt = {}) {
  const status = String(json?.RecognitionStatus || '');
  const nb = json?.NBest?.[0];
  if (status !== 'Success' || !nb) throw new KeyedError('error.pron.noSpeech');
  const pa = nb.PronunciationAssessment || nb;
  const words = (nb.Words || []).map((w) => {
    const wa = w.PronunciationAssessment || w;
    const et = String(wa.ErrorType || 'None').toLowerCase();
    return {
      word: String(w.Word || ''),
      accuracy: num(wa.AccuracyScore),
      error: /** @type {PronWord['error']} */ (ERROR_TYPES[et] || 'none'),
      phonemes: (w.Phonemes || []).map((p) => ({ phoneme: String(p.Phoneme || ''), accuracy: num((p.PronunciationAssessment || p).AccuracyScore) ?? 0 })),
    };
  });
  const parts = [num(pa.AccuracyScore), num(pa.FluencyScore), num(pa.CompletenessScore), num(pa.ProsodyScore)].filter((x) => x != null);
  const overall = num(pa.PronScore) ?? (parts.length ? num(parts.reduce((a, b) => a + b, 0) / parts.length) : null);
  return {
    provider: AZURE_ID, locale: opt.locale || '',
    overall, accuracy: num(pa.AccuracyScore), fluency: num(pa.FluencyScore), completeness: num(pa.CompletenessScore), prosody: num(pa.ProsodyScore),
    recognized: String(nb.Display || json.DisplayText || ''),
    duration_sec: opt.durationSec ?? (typeof json.Duration === 'number' ? Math.round(json.Duration / 1e5) / 100 : 0),
    words, assessed_at: new Date().toISOString(),
  };
}

/**
 * HTTP 상태 → 오류 키.
 * @param {number} status
 */
export function azureErrorKey(status) {
  if (status === 401 || status === 403) return 'error.api.auth'; // E-API-401
  if (status === 429) return 'error.api.quota'; // E-API-009(공급자 할당량)
  if (status === 400) return 'error.pron.bad';
  return 'error.pron.failed';
}
