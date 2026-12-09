/**
 * PronunciationProvider(SRS-ITF-009): 녹음 + 참조 텍스트 → 발음 평가 결과(PronResult, azure.js).
 * 앱에는 공급자 하나(Azure F0)만 둔다. 키가 없으면 getPronunciationProvider()가 null → 화면은 "발음 평가 미사용"과 사유를 표시한다.
 *
 * 평가 처리 로직(assess):
 * 1. 비활성 사유 확인(키 없음·오프라인·월 한도 소진) → 사유별 오류.
 * 2. 녹음을 16kHz 모노로 디코딩 → 길이·크기 제한(limits.js) 확인.
 * 3. 이번 달 사용량 + 이번 음성 길이가 월 한도를 넘으면 보내지 않는다(SRS-ITF-015 ②, E-API-009).
 * 4. 키를 복호화해 공급자 도메인으로만 요청(SEC-001 ③) → 호출 로그(공급자·소요 시간·결과 코드, MNT-004).
 * 5. HTTP 200이면 음성 초를 사용량에 더하고 응답을 표준 스키마로 바꾼다.
 */
import { KeyedError, getSetting, log, secretInfo, readSecret, getApiUsage, addApiUsage, usageLevel, checkQuota, nextMonthStart } from '../../data/index.js';
import { decodeTo16k } from '../stt/device.js';
import { pcmToWav } from '../tts/wav.js';
import { PRON_LIMITS, monthlyLimitSec } from './limits.js';
import { AZURE_ID, azureEndpoint, assessmentHeader, parseAzureResult, azureErrorKey } from './azure.js';

/** 비밀 저장 이름(settings 'api.azureSpeech'). */
export const AZURE_SECRET = 'azureSpeech';
const RATE = 16000;

/** 할당량 초과 오류(E-API-009): 공급자와 다음 달 재개 시점을 담는다. */
export const quotaError = (at = new Date()) => new KeyedError('error.api.quota', { provider: 'Microsoft Azure', date: nextMonthStart(at).toLocaleDateString('ko-KR') });

/**
 * @param {{ fetchImpl?: typeof fetch, decode?: (b: Blob) => Promise<Float32Array>,
 *   info?: () => Promise<any>, readKey?: () => Promise<string | null>,
 *   usage?: { get: () => Promise<number>, add: (sec: number) => Promise<any> },
 *   limitSec?: () => number, log?: typeof log, now?: () => number }} [deps] 시험용 주입
 */
export function createAzurePronProvider(deps = {}) {
  const fetchImpl = deps.fetchImpl || ((url, init) => fetch(url, init));
  const decode = deps.decode || decodeTo16k;
  const info = deps.info || (() => secretInfo(AZURE_SECRET));
  const readKey = deps.readKey || (() => readSecret(AZURE_SECRET));
  const usage = deps.usage || { get: () => getApiUsage(AZURE_ID, 'pron'), add: (sec) => addApiUsage(AZURE_ID, 'pron', sec, 'sec') };
  const limitSec = deps.limitSec || (() => monthlyLimitSec(getSetting('pron.monthlyMinutes')));
  const writeLog = deps.log || log;
  const clock = deps.now || (() => performance.now());
  const limits = PRON_LIMITS.azure;
  const state = { configured: false, region: '', last4: '', used: 0 };

  /** @returns {'noKey'|'offline'|'quota'|null} */
  function unavailableReason() {
    if (!state.configured) return 'noKey';
    if (globalThis.navigator?.onLine === false) return 'offline';
    if (usageLevel(state.used, limitSec()) === 'blocked') return 'quota';
    return null;
  }

  return {
    id: AZURE_ID,
    labelKey: 'pron.azure',
    external: true,
    state,
    limits,
    unavailableReason,
    /** 키 등록 여부·사용량을 다시 읽는다(앱 시작·키 변경·평가 후). */
    async refresh() {
      const i = await info().catch(() => null);
      state.configured = !!i;
      state.region = i?.region || '';
      state.last4 = i?.last4 || '';
      state.used = await usage.get().catch(() => 0);
      return state;
    },
    /**
     * 발음 평가 요청.
     * @param {Blob} blob 녹음
     * @param {string} referenceText 원문
     * @param {{ locale?: string, signal?: AbortSignal }} [opt]
     * @returns {Promise<import('./azure.js').PronResult>}
     */
    async assess(blob, referenceText, opt = {}) {
      const reason = unavailableReason();
      if (reason === 'quota') throw quotaError();
      if (reason) throw new KeyedError(`error.pron.${reason}`);
      const ref = String(referenceText).replace(/\s+/g, ' ').trim();
      if (!ref || ref.length > limits.maxRefChars) throw new KeyedError('error.pron.tooLong', { max: limits.maxAudioSec });
      const pcm = await decode(blob).catch(() => { throw new KeyedError('error.pron.failed'); });
      const sec = Math.round((pcm.length / RATE) * 100) / 100;
      if (sec < 0.3) throw new KeyedError('error.pron.noSpeech');
      if (sec > limits.maxAudioSec) throw new KeyedError('error.pron.tooLong', { max: limits.maxAudioSec });
      state.used = await usage.get().catch(() => state.used);
      if (!checkQuota(state.used, sec, limitSec())) throw quotaError();
      const wav = pcmToWav(pcm, RATE);
      if (wav.length > limits.maxBytes) throw new KeyedError('error.pron.tooLong', { max: limits.maxAudioSec });
      const key = await readKey();
      if (!key) throw new KeyedError('error.pron.noKey');
      const locale = opt.locale || 'en-US';
      const url = azureEndpoint(state.region, locale);

      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort('timeout'), limits.timeoutMs);
      const onAbort = () => ctl.abort('cancel');
      opt.signal?.addEventListener('abort', onAbort);
      const t0 = clock();
      let res;
      try {
        res = await fetchImpl(url, {
          method: 'POST',
          headers: {
            'Ocp-Apim-Subscription-Key': key,
            'Content-Type': 'audio/wav; codecs=audio/pcm; samplerate=16000',
            Accept: 'application/json',
            'Pronunciation-Assessment': assessmentHeader(ref),
          },
          body: wav,
          signal: ctl.signal,
        });
      } catch (err) {
        const why = ctl.signal.reason === 'timeout' ? 'timeout' : ctl.signal.aborted ? 'cancel' : 'network';
        writeLog('WARN', 'api', 'pron request failed', { provider: AZURE_ID, ms: Math.round(clock() - t0), status: why, sec });
        if (why === 'cancel') throw err;
        throw new KeyedError(why === 'timeout' ? 'error.pron.timeout' : 'error.pron.network');
      } finally {
        clearTimeout(timer);
        opt.signal?.removeEventListener('abort', onAbort);
      }
      writeLog(res.ok ? 'INFO' : 'WARN', 'api', 'pron request', { provider: AZURE_ID, ms: Math.round(clock() - t0), status: res.status, sec });
      if (!res.ok) {
        const k = azureErrorKey(res.status);
        throw k === 'error.api.quota' ? quotaError() : new KeyedError(k, { status: res.status });
      }
      state.used = await usage.add(sec).catch(() => state.used + sec);
      let json;
      try { json = await res.json(); } catch { throw new KeyedError('error.pron.failed'); }
      return parseAzureResult(json, { locale, durationSec: sec });
    },
  };
}

/** @type {ReturnType<typeof createAzurePronProvider> | null} */
let current = null;

/**
 * 발음 평가 공급자 등록(앱 시작 시).
 * @param {ReturnType<typeof createAzurePronProvider>} p
 */
export function registerPronProvider(p) { current = p; }

/** 등록된 공급자(키 등록 여부와 무관, 설정 화면용). */
export const pronProvider = () => current;

/**
 * 발음 평가 공급자(SRS-ITF-009 ②). 키가 없으면 null → 기능 비활성.
 */
export function getPronunciationProvider() {
  return current?.state.configured ? current : null;
}
