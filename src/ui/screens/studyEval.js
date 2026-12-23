/**
 * 평가형 단계 화면(학습 화면 안에서 쓰는 부품): ⑧ 쓰기 암송(SRS-WRT), ⑥⑦ 말하기 암송(SRS-SPK), ⑨ 빈칸 채우기(SRS-BLK).
 * 진행 규칙은 learning의 EvalSession이 정하고, 이 파일은 입력·녹음·인식·결과 표시만 맡는다.
 *
 * - 쓰기: 원문 숨김 + 입력란(자동 수정·완성·맞춤법 검사 끔, 붙여넣기 기본 차단, SRS-WRT-001), 음성 재생(횟수 기록, WRT-002).
 * - 말하기: 녹음(레벨 미터·경과 시간·최대 시간·무음 자동 종료, SPK-002/003) + 음성 인식(STT, SPK-004).
 *   Web Speech는 녹음과 동시에 인식한다(live). 실패 시 재녹음(E-STT-001), 마이크 오류 시 쓰기 암송 대체(ERR-007).
 * - 결과: 일치율·오류 4종 개수, 원문/입력 2단 대조와 오류 항목 선택 시 양쪽 포커스(WRT-004/005),
 *   말하기는 "발음 평가" 영역을 분리하고(SPK-010/011) 내 녹음·원문 음성 A/B 재생(SPK-012).
 * - 빈칸: 문장 안 입력란(Enter·Tab 다음 빈칸, 마지막 Enter 제출), 힌트 3단계(첫 글자 → 글자 수·첫·끝 글자 → 문장 음성, BLK-007),
 *   결과는 빈칸별 정답/오답 색·아이콘, 문장별 정답률, 정답과 원문·원문 음성(BLK-006/008).
 * 키보드: 쓰기 Ctrl+Enter 제출, 말하기 R 녹음 시작/종료.
 */
import { h, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { getSetting, saveFile, opfsAvailable, log } from '../../data/index.js';
import { getTTSProvider, getSTTProvider, createRecorder, createTimerRecorder, liveSttBlocksRecording } from '../../audio/index.js';
import { EvalSession, recordLimitMs, countWords } from '../../learning/index.js';
import { icon } from '../components/icons.js';
import { toast, errMsg } from '../components/feedback.js';
import { blankSentence } from '../components/blankSentence.js';
import { attachWordPicker } from '../components/wordPick.js';
import { openDictionaryForPick } from '../components/dictPopup.js';

/** 외부 음성 인식 안내를 이번 실행에서 이미 보였는지(처음 녹음 전에 한 번만 보인다). */
let externalNoted = false;
/** 마우스·키보드 기기인지(단축키 안내용). */
const fineInput = () => typeof matchMedia === 'function' && matchMedia('(pointer: fine)').matches;

/** 오류 유형 표시(색은 CSS에서 테마와 무관하게 고정, SRS-USA-006 ④). */
const MARK = { miss: '−', extra: '+', spell: '~', order: '⇄' };

/**
 * 비교 결과를 원문/입력 2단 대조로 그린다(SRS-WRT-004/005).
 * @param {import('../../learning/compare.js').CompareResult} res
 * @param {'write'|'speak'} kind
 */
export function renderDiff(res, kind) {
  const refOp = new Map();
  const hypOp = new Map();
  const errNo = new Map(); // op → 오류 번호(순서 오류 쌍은 같은 번호)
  const items = [];
  const pairNo = new Map();
  for (const o of res.ops) {
    if (o.r != null) refOp.set(o.r, o);
    if (o.h != null) hypOp.set(o.h, o);
    if (o.type === 'eq') continue;
    if (o.type === 'order' && pairNo.has(o.pair)) { errNo.set(o, pairNo.get(o.pair)); continue; }
    const k = items.length;
    errNo.set(o, k);
    if (o.type === 'order') pairNo.set(o.pair, k);
    const word = o.r != null ? (res.ref[o.r].raw || res.ref[o.r].key) : res.hyp[o.h].raw;
    items.push({ type: o.type, word: o.type === 'spell' ? `${word} → ${res.hyp[o.h].raw}` : word });
  }
  const label = (type) => t(type === 'spell' && kind === 'speak' ? 'eval.err.sub' : `eval.err.${type}`);
  const word = (tok, op, show) => {
    if (!op || op.type === 'eq') return tok.raw ? h('span', null, tok.raw) : null;
    const k = errNo.get(op);
    return h('span', { class: `w w-${op.type}`, 'data-e': k, tabindex: '-1' },
      h('span', { 'aria-hidden': 'true' }, MARK[op.type]), show,
      h('span', { class: 'visually-hidden' }, ` (${label(op.type)})`));
  };
  // 원문·입력을 단어 단위로 맞춰 위아래로 놓는다(같은 칸끼리 함께 줄바꿈 → 두 줄의 줄바꿈 위치가 항상 같다).
  // ops는 정렬 순서이므로 차례로 칸을 만들고, 누락 바로 뒤의 추가는 한 칸(바뀐 단어)으로 묶는다.
  const cols = [];
  for (const o of res.ops) {
    const prev = cols[cols.length - 1];
    if (o.h != null && o.r == null && prev && prev.h == null && prev.r != null && prev.op.type === 'miss' && o.type === 'extra') { prev.h = o.h; prev.hop = o; continue; }
    cols.push({ r: o.r ?? null, h: o.h ?? null, op: o, hop: o });
  }
  const cell = (tok, op) => (tok ? word(tok, op, tok.raw || tok.key) : null) || h('span', { class: 'al-empty', 'aria-hidden': 'true' }, '\u00a0');
  const rows = h('div', { class: 'diff-al', lang: 'en' },
    h('span', { class: 'al al-head', 'aria-hidden': 'true' }, h('span', { class: 'al-r' }, t('eval.reference')), h('span', { class: 'al-h' }, t(kind === 'speak' ? 'eval.recognized' : 'eval.yourInput'))),
    cols.map((c) => h('span', { class: 'al' },
      h('span', { class: 'al-r' }, cell(c.r != null ? res.ref[c.r] : null, c.op.type === 'extra' ? null : c.op)),
      // 맞힌 칸의 아래 줄(내 입력)은 흐리게: 원문 줄은 그대로 읽히고, 아래 줄에서는 틀린 곳만 눈에 띈다.
      h('span', { class: 'al-h' + (c.op.type === 'eq' ? ' same' : '') }, cell(c.h != null ? res.hyp[c.h] : null, c.hop.type === 'miss' ? null : c.hop)))));
  // 화면 읽기 프로그램용: 원문·입력 각각 한 줄
  const plain = (toks) => toks.map((x) => x.raw || x.key).join(' ');
  const refEl = rows;
  const focus = (k) => {
    const box = refEl.closest('.diff') || refEl.parentElement;
    box?.querySelectorAll('.w.hl').forEach((x) => x.classList.remove('hl'));
    const els = box ? [...box.querySelectorAll(`[data-e="${k}"]`)] : [];
    els.forEach((x) => x.classList.add('hl'));
    els[0]?.focus({ preventScroll: true });
    els[0]?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  };
  const list = items.length ? h('ul', { class: 'err-list', 'aria-label': t('eval.errList') }, items.map((it, k) =>
    h('li', null, h('button', { class: `err-item w-${it.type}`, onClick: () => focus(k) },
      h('span', { 'aria-hidden': 'true' }, MARK[it.type]), ` ${label(it.type)} · `, h('span', { lang: 'en' }, it.word))))) : null;
  return h('div', { class: 'diff' },
    h('p', { class: 'visually-hidden', lang: 'en' }, `${t('eval.reference')}: ${plain(res.ref)}. ${t(kind === 'speak' ? 'eval.recognized' : 'eval.yourInput')}: ${res.hyp.length ? plain(res.hyp) : t('eval.emptyInput')}.`),
    res.hyp.length ? rows : h('div', { class: 'diff-al' }, rows, h('p', { class: 'muted small', style: 'margin: 0; width: 100%' }, t('eval.emptyInput'))),
    list);
}

/** 오류 유형별 개수(표시용, 순서 오류는 쌍 수). */
function opCounts(res) {
  const c = { miss: 0, extra: 0, spell: 0, order: res.counts.O };
  for (const o of res.ops) if (o.type in c && o.type !== 'order') c[o.type]++;
  return c;
}

const mmss = (ms) => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

/**
 * 평가형 단계를 붙인다.
 * @param {{ host: HTMLElement, kind: 'write'|'speak'|'blank', step: any, sentences: { id: string, text: string }[], unitIndex: number,
 *           blanks?: { quizId: string, blanks: any[], tokens: any[], answers: string[] }[],
 *           onActivity: () => void, onPeek: () => number, onUnit: (unit: number) => void,
 *           onUnitDone?: (nextUnit: number, settled: Promise<any>) => void,
 *           onComplete: (attempts: any[], recordings: { fileId: string, sentenceIds: string[] }[]) => void,
 *           onFallbackWrite: () => void, onState: () => void }} p
 *   onUnitDone: 단위를 마치고 다음 단위로 갔을 때(마지막 단위는 onComplete). settled = 저장 전에 기다릴 약속(지금은 바로 풀림)
 *   — 단위별로 바로 저장하는 패키지 평가(중간 저장·이어 하기)가 쓴다.
 * @returns {{ session: EvalSession, progress: () => { pos: number, total: number }, dispose: () => void }}
 */
export function mountEval(p) {
  const { host, kind, step } = p;
  const settings = step.settings;
  const session = new EvalSession({
    kind, step, sentences: p.sentences, unitIndex: p.unitIndex, blanks: p.blanks,
    compare: { strict: !!getSetting('learning.strictWriting'), ignoreFillers: getSetting('learning.ignoreFillers') !== false },
  });
  const recordings = [];
  let disposed = false;
  let peeking = false;
  let peekCount = 0;
  let playCount = 0;
  let listenUsed = false;
  /** 해석 보고 쓰기 단서(settings.translate). 문장 ID → 해석(없으면 ''), 준비 중이면 없음. */
  const trCue = kind === 'write' && !!settings.translate && typeof p.translate === 'function';
  const trCache = new Map();
  let trLoading = false;
  function loadTr(targets) {
    if (trLoading) return;
    trLoading = true;
    p.translate(targets).then((list) => { targets.forEach((x, k) => trCache.set(x.id, list?.[k] || '')); })
      .catch(() => { for (const x of targets) trCache.set(x.id, ''); })
      .finally(() => { trLoading = false; if (!disposed) paint(); });
  }
  let draft = '';
  let tts = null;
  /** @type {HTMLAudioElement | null} */
  let audio = null;

  // 말하기 상태
  const recorder = kind === 'speak' ? createRecorder() : null;
  // Android 브라우저 인식(live)은 마이크를 혼자 써야 하므로 그동안은 녹음하지 않고 시간만 잰다(liveSttBlocksRecording).
  const timerRec = kind === 'speak' ? createTimerRecorder() : null;
  let activeRec = recorder;
  /** 이번 녹음이 인식 전용(녹음 파일 없음)인지. */
  let liveOnly = false;
  /** @type {'ready'|'recording'|'recognizing'|'error'|'mic'} */
  let rec = 'ready';
  let recErr = '';
  /** 인식 실패 원인(화면에 엔진·원인을 보여 문제를 알릴 수 있게 한다). */
  let recCause = '';
  let elapsed = 0;
  let level = null;
  let sttSession = null;
  let lastBlob = null;
  let lastUrl = '';
  let stopping = false;
  const baseMaxMs = Math.round(Number(getSetting('learning.maxRecordSec')) * 1000);
  /** 이번 단위의 최대 녹음 시간: 묶음 암송은 단어 수로 예상한 길이까지 늘린다(SRS-SPK-002). */
  const unitMaxMs = () => recordLimitMs(session.targets.reduce((n, x) => n + countWords(x.text), 0), session.targets.length, baseMaxMs);

  const stt = () => getSTTProvider(getSetting('learning.sttProvider'));

  // 결과 화면의 원문 단어 검색(SRS-DIC-001): .lookup-s 문장에서 길게 누르기·더블클릭·끌기
  const picker = attachWordPicker(host, {
    selector: '.lookup-s',
    onPick: (pick) => openDictionaryForPick(pick, { sentenceId: pick.el.dataset.sid }),
  });
  /** 결과 아래 원문(단어 검색 대상). */
  // 원문은 위 비교에 이미 있으므로 접어 두고, 단어를 찾을 때만 펼친다.
  const lookupCard = (sentences) => h('details', { class: 'card result-card lookup-card' },
    h('summary', { class: 'result-label' }, t('eval.originalLookup')),
    sentences.map((s) => h('p', { class: 'lookup-s', lang: 'en', dataset: { sid: s.id } }, s.text)),
    h('p', { class: 'small muted', style: 'margin: 0' }, t('eval.lookupHint')));

  // ---------- 음성 ----------
  const stopAudio = () => { tts?.cancel(); tts = null; if (audio) { audio.pause(); audio = null; } };
  /** 문장들을 차례로 읽는다. */
  async function speakTexts(texts) {
    stopAudio();
    const provider = getTTSProvider(getSetting('voice.provider'));
    if (!provider) { toast(t('player.noEngine')); return true; }
    const opt = { locale: getSetting('voice.locale'), voiceId: getSetting('voice.voiceName') || undefined, rate: settings.rate, volume: getSetting('voice.volume') };
    for (const text of texts) {
      const handle = provider.speak(text, opt);
      tts = handle;
      try { await handle.done; } catch { /* 재생 오류: 다음 문장 */ }
      if (tts !== handle) return false; // 중단됨
    }
    tts = null;
    return true;
  }
  const playTargets = () => { p.onActivity(); playCount++; speakTexts(session.targets.map((s) => s.text)); paint(); };
  /** 내 녹음 재생 버튼들(재생 중이면 '정지'로 바뀐다). */
  const recBtns = new Set();
  const recPlaying = () => !!audio && audio.dataset?.kind === 'rec' && !audio.paused && !audio.ended;
  const paintRecBtns = () => {
    const on = recPlaying();
    for (const b of recBtns) {
      if (!b.isConnected) { recBtns.delete(b); continue; }
      replaceChildren(b, icon(on ? 'stop' : 'play', 18), t(on ? 'eval.myRecordingStop' : 'eval.myRecording'));
    }
  };
  const playRecording = () => new Promise((resolve) => {
    if (!lastUrl) return resolve();
    stopAudio();
    const a = new Audio(lastUrl);
    a.dataset.kind = 'rec';
    audio = a;
    const done = () => { if (audio === a) audio = null; paintRecBtns(); resolve(); };
    a.onended = done;
    a.onerror = done;
    a.onpause = done; // 정지 버튼·다른 재생으로 멈춤
    a.play().then(paintRecBtns, done);
  });
  /** 내 녹음: 한 번 누르면 재생, 재생 중에 다시 누르면 정지. */
  const toggleRecording = () => { p.onActivity(); if (recPlaying()) { audio.pause(); return; } playRecording(); };
  const recBtn = (extra = {}) => {
    const b = h('button', { class: 'btn', disabled: !lastUrl, onClick: toggleRecording, ...extra }, icon('play', 18), t('eval.myRecording'));
    recBtns.add(b);
    return b;
  };
  /** A/B 비교 재생: 내 녹음 → 원문 음성(SRS-SPK-012). */
  const playAB = async () => { p.onActivity(); await playRecording(); if (!disposed) speakTexts(session.targets.map((s) => s.text)); };

  // ---------- 쓰기 ----------
  function submitWriting(text) {
    if (!text.trim()) { toast(t('eval.typeFirst')); return; }
    p.onActivity();
    stopAudio();
    session.submit(text, { play_count: playCount });
    draft = '';
    playCount = 0;
    afterSubmit();
  }

  // ---------- 말하기 ----------
  async function startRecording() {
    if (rec === 'recording' || rec === 'recognizing' || rec === 'starting') return;
    p.onActivity();
    stopAudio();
    const provider = stt();
    if (!provider) { rec = 'error'; recErr = 'error.stt.unsupported'; paint(); return; }
    if (provider.external) externalNoted = true; // 외부 전송 안내는 한 번만
    elapsed = 0;
    level = null;
    liveOnly = provider.mode === 'live' && liveSttBlocksRecording();
    if (liveOnly) recorder.release(); // 열린 마이크를 닫아 인식기가 소리를 받게 한다
    activeRec = liveOnly ? timerRec : recorder;
    // 마이크가 실제로 소리를 받기 시작할 때까지 '준비 중'을 보인다(바로 말하면 앞부분이 잘리던 문제).
    rec = 'starting';
    paint();
    try {
      await activeRec.start({
        maxMs: unitMaxMs(),
        silenceMs: getSetting('learning.silenceStop') ? Number(getSetting('learning.silenceSec')) * 1000 : null,
        onTick: ({ elapsedMs, db }) => { elapsed = elapsedMs; level = db; paintMeter(); },
        onAutoStop: (why) => { toast(t(why === 'max' ? 'eval.autoStopMax' : 'eval.autoStopSilence')); stopRecording(); },
      });
    } catch (err) {
      rec = 'mic';
      recErr = err.key || 'error.mic.denied';
      paint();
      return;
    }
    if (disposed) { activeRec.release(); return; }
    sttSession = provider.mode === 'live' ? provider.listen({ locale: getSetting('voice.locale') }) : null;
    rec = 'recording';
    paint();
  }

  async function stopRecording() {
    if (rec !== 'recording' || stopping) return;
    stopping = true;
    p.onActivity();
    rec = 'recognizing';
    paint();
    const blob = await activeRec.stop();
    if (lastUrl) URL.revokeObjectURL(lastUrl);
    lastBlob = blob;
    lastUrl = blob ? URL.createObjectURL(blob) : '';
    await recognize();
    stopping = false;
  }

  /** 인식(녹음 유지 재시도는 file 방식 공급자만 가능, SRS-ITF-011). */
  async function recognize() {
    const provider = stt();
    let result;
    try {
      if (sttSession) { const s = sttSession; sttSession = null; result = await s.stop(); }
      else if (provider?.mode === 'file' && lastBlob) {
        // 원문 참고 인식(설정): 소리가 애매한 단어는 원문 단어 쪽으로 맞춘다(분명히 다르게 말한 단어는 그대로).
        const reference = getSetting('learning.sttReference') ? session.targets.map((x) => x.text).join(' ') : undefined;
        result = await provider.recognize(lastBlob, { locale: getSetting('voice.locale'), reference });
      }
      else throw Object.assign(new Error('no stt'), { key: 'error.stt.failed' });
    } catch (err) {
      if (disposed) return;
      rec = err.key?.startsWith('error.mic') ? 'mic' : 'error';
      recErr = err.key || 'error.stt.failed';
      recCause = String((err?.key ? err.params?.cause || err.cause?.message || err.cause : err?.message) || '').slice(0, 120);
      log('warn', 'stt', 'recognize failed', { provider: provider?.id, key: recErr, cause: recCause, blobBytes: lastBlob?.size || 0 });
      paint();
      return;
    }
    if (disposed) return;
    if (!result.text.trim()) {
      rec = 'error'; recErr = 'error.stt.empty'; recCause = result.note || '';
      log('warn', 'stt', 'empty result', { provider: provider?.id, note: result.note || '', blobBytes: lastBlob?.size || 0, ms: Math.round(elapsed) });
      paint();
      return;
    }
    let fileId = null;
    if (lastBlob && opfsAvailable()) {
      try {
        const meta = await saveFile('recordings', lastBlob, { ownerType: 'content_step', ownerId: step.id });
        fileId = meta.id;
        recordings.push({ fileId, sentenceIds: session.targets.map((s) => s.id) });
      } catch { toast(t('error.save')); }
    }
    const attempt = session.submit(result.text, { stt_confidence: result.confidence, recording_path: fileId, duration_ms: Math.round(elapsed) });
    rec = 'ready';
    afterSubmit();
  }

  /** 재녹음: 진행 중 녹음·인식을 버리고 다시 시작(SRS-SPK-003 ②). */
  function rerecord() {
    sttSession?.abort();
    sttSession = null;
    activeRec.stop();
    rec = 'ready';
    stopping = false;
    startRecording();
  }

  function afterSubmit() {
    paint();
    p.onState();
    host.querySelector('.eval-result')?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  }

  /** @param {boolean} [skip] 미달 단위 넘어가기(allowSkip) */
  async function goNext(skip = false) {
    p.onActivity();
    listenUsed = false;
    peeking = false;
    const done = skip === true ? session.skip() : session.next();
    p.onUnit(session.state.unit);
    if (!done && p.onUnitDone) {
      p.onUnitDone(session.state.unit, Promise.resolve());
    }
    if (done) {
      dispose(); p.onComplete(session.attempts, recordings); return;
    }
    paint();
    p.onState();
  }

  // ---------- 빈칸(⑨) ----------
  /** @type {ReturnType<typeof blankSentence>[]} */
  let blankViews = [];
  let blankHintLog = [];
  let hintMsg = '';
  let lastFocus = 0;
  function blankBox(result) {
    const idxs = session.targetIdxs;
    const res = result ? session.state.last : null;
    blankViews = idxs.map((i, k) => {
      const b = p.blanks[i];
      const v = blankSentence({
        text: p.sentences[i].text, tokens: b.tokens, blanks: b.blanks, answers: b.answers, hideLength: settings.blanks.hideLength,
        values: res ? res.sentences[k].inputs : undefined, idPrefix: `bl${k}`,
        onInput: () => p.onActivity(),
        onLast: () => { if (k + 1 < idxs.length) blankViews[k + 1].focus(0); else submitBlank(); },
      });
      if (res) v.showResult(res.sentences[k].ok);
      return v;
    });
    // 문장 경계를 넘는 다음 빈칸 이동(Enter)은 onLast가, 포커스 위치는 힌트 대상 계산에 쓴다.
    blankViews.forEach((v, k) => v.inputs.forEach((x, j) => x.addEventListener('focus', () => { lastFocus = k * 100 + j; })));
    return blankViews.map((v, k) => h('div', { class: 'blank-item' },
      v.el,
      res ? h('div', { class: 'small muted' }, t('blank.sentenceRate', { rate: res.sentences[k].rate, ok: res.sentences[k].correct, total: res.sentences[k].total })) : null,
      res ? h('p', { class: 'blank-original', lang: 'en' }, h('span', { class: 'small muted', lang: 'ko' }, t('blank.original'), ' '),
        h('span', { class: 'lookup-s', dataset: { sid: p.sentences[idxs[k]].id } }, p.sentences[idxs[k]].text)) : null));
  }
  function requestHint() {
    p.onActivity();
    const k = Math.floor(lastFocus / 100);
    let j = lastFocus % 100;
    const v = blankViews[k];
    if (!v) return;
    if (v.hints[j] >= 2) { const free = v.hints.findIndex((n, x) => n < 2 && !v.inputs[x].value.trim()); if (free >= 0) j = free; }
    const msg = v.hint(j);
    if (msg) { blankHintLog.push({ sentence: k, blank: j, level: v.hints[j] }); hintMsg = msg; }
    else { hintMsg = t('blank.hintMax'); }
    hintEl.textContent = hintMsg;
    v.focus(j);
  }
  const hintEl = h('p', { class: 'hint-box', role: 'status' });
  function submitBlank() {
    if (session.state.phase !== 'input') return;
    p.onActivity();
    stopAudio();
    const inputs = blankViews.map((v) => v.values());
    if (inputs.flat().every((x) => !x.trim())) { toast(t('blank.typeFirst')); return; }
    session.submit(/** @type {any} */ (inputs), { hints: blankHintLog, play_count: playCount });
    blankHintLog = [];
    hintMsg = '';
    playCount = 0;
    afterSubmit();
  }

  // ---------- 그리기 ----------
  const meterEl = h('div', { class: 'meter', 'aria-hidden': 'true' });
  const timeEl = h('div', { class: 'rec-time' });
  const levelEl = h('div', { class: 'small muted' });
  function paintMeter() {
    replaceChildren(timeEl, mmss(elapsed), h('span', null, ' / ', mmss(unitMaxMs())));
    const bars = 16;
    const on = level == null ? 0 : Math.round(Math.max(0, Math.min(1, (level + 60) / 50)) * bars);
    if (meterEl.childElementCount !== bars) replaceChildren(meterEl, ...Array.from({ length: bars }, () => h('span')));
    [...meterEl.children].forEach((b, i) => b.classList.toggle('on', i < on));
    // 입력 레벨 수치(dBFS)는 막대로 충분하므로 글자로 쓰지 않는다(글자 줄이기, v0.30.0).
    levelEl.textContent = liveOnly ? t('eval.liveListening') : getSetting('learning.silenceStop') ? t('eval.silenceHint', { sec: getSetting('learning.silenceSec') }) : '';
  }

  /** 원문 숨김 영역: 단서(첫 단어·빈칸), 원문 보기, 음성. */
  function cueBox() {
    if (kind === 'blank') return blankCue();
    const st = session.state;
    const targets = session.targets;
    const range = targets.length > 1 ? t('eval.sentRange', { a: p.sentences.indexOf(targets[0]) + 1, b: p.sentences.indexOf(targets.at(-1)) + 1 })
      : t('eval.sentOne', { n: p.sentences.indexOf(targets[0]) + 1 });
    let body;
    if (previewing) body = h('p', { class: 'study-sentences preview', lang: 'en' }, targets.map((s) => s.text).join(' '));
    else if (peeking) body = h('p', { class: 'study-sentences', lang: 'en' }, targets.map((s) => s.text).join(' '));
    else if (trCue && kind === 'write') {
      // 해석 보고 쓰기(settings.translate): 원문 대신 우리말 해석을 단서로 보인다. 해석은 비동기로 준비되면 다시 그린다.
      const tr = targets.map((x) => trCache.get(x.id));
      if (tr.some((x) => x === undefined)) loadTr(targets);
      body = h('p', { class: 'study-sentences tr-cue', lang: 'ko' }, tr.every((x) => x === undefined) ? h('span', { class: 'muted' }, t('study.translating'))
        : tr.some((x) => x) ? tr.filter(Boolean).join(' ') : h('span', { class: 'muted' }, t('eval.trCueNone')));
    } else if (st.practice?.blanks) body = h('p', { class: 'study-sentences cue', lang: 'en' }, st.practice.cues.join(' '));
    else if (settings.hints.firstWord) {
      body = h('p', { class: 'study-sentences cue', lang: 'en' }, targets.map((s) => {
        const words = s.text.trim().split(/\s+/);
        return [h('strong', null, words[0]), ' ', h('span', { class: 'blank', 'aria-label': t('eval.restHidden') }, words.slice(1).map((w) => '_'.repeat(Math.min(w.length, 8))).join(' ')), ' '];
      }));
    } else body = null; // "원문은 숨겨져 있어요" 같은 설명은 단계 안내와 겹치므로 두지 않는다
    // 편집에서 정한 단서만 준다: 음성 1회 듣기(hints.listenOnce), 원문 보기(showText = 원문 보기 허용).
    const listenOnce = settings.hints.listenOnce || settings.hints.autoPlay;
    return h('section', { class: 'study-text eval-cue', 'aria-label': t('study.text') },
      h('div', { class: 'small muted' }, range, ' · ', previewing ? t('eval.previewHint') : st.practice ? t('eval.practiceMode') : t(kind === 'speak' ? 'eval.speakHint' : 'eval.writeHint')),
      body,
      previewing ? h('div', { class: 'cue-actions' },
        h('button', { class: 'btn primary', onClick: () => { p.onActivity(); endPreview(); } }, t('eval.previewSkip'))) : h('div', { class: 'cue-actions' },
        listenOnce ? h('button', { class: 'btn', disabled: listenUsed, onClick: () => { listenUsed = true; playTargets(); } }, icon('play', 18), t(listenUsed ? 'eval.listenUsed' : 'eval.listenOnce')) : null,
        settings.showText ? h('button', { class: 'btn', 'aria-pressed': String(peeking), onClick: () => { p.onActivity(); peeking = !peeking; if (peeking) peekCount = p.onPeek(); paint(); } },
          icon('eye', 18), t(peeking ? 'study.hide' : 'study.peek'), peekCount ? ` (${peekCount})` : '') : null));
  }

  function blankCue() {
    const st = session.state;
    const targets = session.targets;
    const range = targets.length > 1 ? t('eval.sentRange', { a: p.sentences.indexOf(targets[0]) + 1, b: p.sentences.indexOf(targets.at(-1)) + 1 })
      : t('eval.sentOne', { n: p.sentences.indexOf(targets[0]) + 1 });
    const input = st.phase === 'input';
    hintEl.textContent = hintMsg;
    return h('section', { class: 'study-text eval-cue', 'aria-label': t('study.text') },
      h('div', { class: 'small muted' }, range),
      blankBox(!input),
      input ? hintEl : null,
      h('div', { class: 'cue-actions' },
        input ? h('button', { class: 'btn', onClick: requestHint }, t('blank.hint')) : null,
        h('button', { class: 'btn', onClick: () => { if (input) blankHintLog.push({ level: 3 }); playTargets(); } }, icon('play', 18), t(input ? 'blank.listenHint' : 'eval.original'), playCount ? ` (${playCount})` : ''),
        input ? h('button', { class: 'btn primary', onClick: submitBlank }, t('blank.check')) : null));
  }

  function writeInput() {
    const ta = h('textarea', {
      class: 'input write-input', id: 'eval-write', rows: 5, lang: 'en', autocomplete: 'off', autocorrect: 'off', autocapitalize: 'off',
      spellcheck: 'false', 'data-gramm': 'false', 'aria-label': t('eval.inputLabel'), placeholder: t('eval.inputPlaceholder'),
      onInput: (e) => { draft = e.target.value; p.onActivity(); },
      onPaste: (e) => { if (!getSetting('learning.allowPaste')) { e.preventDefault(); toast(t('eval.pasteBlocked')); } },
      onDrop: (e) => { if (!getSetting('learning.allowPaste')) e.preventDefault(); },
      onKeydown: (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submitWriting(ta.value); } },
    });
    ta.value = draft;
    return h('section', { class: 'eval-input' }, ta,
      h('div', { class: 'row', style: 'gap: 8px' },
        h('span', { class: 'small muted', style: 'flex: 1' }, t('eval.submitKey')),
        h('button', { class: 'btn primary', onClick: () => submitWriting(ta.value) }, t('eval.submit'))));
  }

  function speakInput() {
    const provider = stt();
    if (rec === 'mic') {
      return h('section', { class: 'eval-alert', role: 'alert' },
        h('strong', null, errMsg(t(recErr))),
        h('p', { class: 'small', style: 'margin: 0' }, t('eval.micHelp')),
        h('div', { class: 'row', style: 'gap: 8px; flex-wrap: wrap' },
          h('button', { class: 'btn', onClick: () => { rec = 'ready'; startRecording(); } }, t('eval.tryAgain')),
          h('button', { class: 'btn primary', onClick: () => { dispose(); p.onFallbackWrite(); } }, t('eval.toWriting'))));
    }
    if (rec === 'error') {
      const canRetry = provider?.mode === 'file' && lastBlob && recErr !== 'error.stt.empty';
      return h('section', { class: 'eval-alert', role: 'alert' },
        h('strong', null, t(recErr)),
        provider ? h('p', { class: 'small muted', style: 'margin: 0' }, t('eval.sttEngine', { name: t(provider.labelKey) }), recCause ? ` · ${recCause}` : '') : null,
        recErr === 'error.stt.unsupported' || (provider?.external === false && !canRetry) ? null
          : h('p', { class: 'small', style: 'margin: 0' }, t(provider?.external === false ? 'eval.sttHelpDevice' : 'eval.sttHelp')),
        h('div', { class: 'row', style: 'gap: 8px; flex-wrap: wrap' },
          lastUrl ? recBtn() : null,
          canRetry ? h('button', { class: 'btn', onClick: () => { rec = 'recognizing'; paint(); recognize(); } }, t('eval.retryStt')) : null,
          recErr === 'error.stt.unsupported' ? h('button', { class: 'btn primary', onClick: () => { dispose(); p.onFallbackWrite(); } }, t('eval.toWriting'))
            : h('button', { class: 'btn primary', onClick: () => { rec = 'ready'; startRecording(); } }, t('eval.rerecord'))));
    }
    if (rec === 'recognizing' || rec === 'starting') {
      return h('section', { class: 'rec-panel', 'aria-live': 'polite' }, h('div', { class: 'spinner', 'aria-hidden': 'true' }),
        h('strong', null, t(rec === 'starting' ? 'eval.micStarting' : 'eval.recognizing')));
    }
    const recording = rec === 'recording';
    if (recording) paintMeter();
    return h('section', { class: 'rec-panel', 'aria-label': t('eval.recState') },
      recording ? [timeEl, meterEl, levelEl] : h('p', { class: 'muted', style: 'margin: 0; text-align: center' }, t('eval.recReady', { max: mmss(unitMaxMs()) })),
      h('div', { class: 'rec-buttons' },
        recording ? h('button', { class: 'btn ghost', onClick: rerecord }, icon('replay', 20), t('eval.rerecord')) : h('span'),
        h('button', {
          class: 'rec-btn' + (recording ? ' on' : ''), 'aria-keyshortcuts': 'R',
          'aria-label': t(recording ? 'eval.stopRec' : 'eval.startRec'), onClick: () => (recording ? stopRecording() : startRecording()),
        }, h('span', { class: 'rec-icon', 'aria-hidden': 'true' })),
        h('span')),
      h('p', { class: 'small muted', style: 'margin: 0; text-align: center' },
        // 키보드 단축키 안내는 마우스·키보드 기기에서만, 외부 음성 인식 안내는 앱을 연 뒤 처음 한 번만(글자 줄이기).
        fineInput() ? t(recording ? 'eval.recHintStop' : 'eval.recHintStart') : null,
        provider?.external && !externalNoted ? h('span', { class: 'block' }, t('stt.externalNote')) : null,
        provider?.mode === 'live' && liveSttBlocksRecording() ? h('span', { class: 'block' }, t('eval.liveOnlyNote')) : null));
  }

  function resultBox() {
    const st = session.state;
    const res = st.last;
    const c = opCounts(res);
    const practice = !!st.practice;
    const pass = settings.passRate;
    const passed = !practice && res.rate >= pass;
    const head = practice ? (session.hasErrors ? t('eval.practiceAgain') : t('eval.practiceClear'))
      : pass <= 0 ? t('eval.recorded') // 패키지 평가(통과 기준 없음): 한 번 답하면 기록
        : passed ? t('eval.passed', { pass }) : t('eval.failed', { pass });
    // "다시" = 같은 단위 재평가(연습이 아니라 정식 시도로 기록·판정). 통과했으면 보조 버튼, 미달이면 주 버튼.
    const again = (primary) => h('button', { class: 'btn' + (primary ? ' primary' : ''), onClick: () => { p.onActivity(); session.retry(); paint(); } }, t('eval.again'));
    const actions = [];
    if (practice) {
      actions.push(h('button', { class: 'btn primary', onClick: () => { p.onActivity(); session.endPractice(); paint(); } }, t('eval.endPractice')));
    } else {
      if (passed) actions.push(again(false));
      if (session.canSkip) actions.push(h('button', { class: 'btn', onClick: () => goNext(true) }, t('eval.skip'), ' ›'));
      if (passed) actions.push(h('button', { class: 'btn primary', onClick: () => goNext() }, t(session.state.unit + 1 < session.state.units || st.repeats === 0 || st.repeat + 1 < st.repeats ? 'eval.next' : 'eval.finishStep'), ' ›'));
      else actions.push(again(true));
    }
    return h('div', { class: 'eval-result' },
      h('section', { class: 'card result-card', 'aria-labelledby': 'res-rate' },
        h('div', { class: 'row', style: 'align-items: flex-end' },
          h('div', { style: 'flex: 1' },
            h('h2', { id: 'res-rate', class: 'result-label' }, t('eval.rate'),
              h('span', { class: 'help', tabindex: '0', role: 'note', title: t('eval.rateHelp'), 'aria-label': t('eval.rateHelp') }, '?')),
            h('div', { class: 'rate' + (passed || (practice && !session.hasErrors) ? ' ok' : '') }, String(res.rate), h('span', null, '%'))),
          h('div', { class: 'small muted', style: 'text-align: right' },
            t('eval.wordStat', { n: res.counts.N, ok: res.ops.filter((o) => o.type === 'eq').length }), h('br'),
            h('strong', { class: passed ? 'ok-ink' : '' }, head))),
        h('ul', { class: 'err-counts' },
          ['miss', 'extra', 'spell', 'order'].map((k) => h('li', { class: `w-${k}` },
            h('b', { 'aria-hidden': 'true' }, MARK[k]), ` ${t(k === 'spell' && kind === 'speak' ? 'eval.err.sub' : `eval.err.${k}`)} ${c[k]}`))),
        renderDiff(res, kind),
        kind === 'write' ? null : h('div', { class: 'row', style: 'gap: 8px; flex-wrap: wrap' },
          recBtn(),
          h('button', { class: 'btn', onClick: () => { p.onActivity(); speakTexts(session.targets.map((s) => s.text)); } }, icon('play', 18), t('eval.original')),
          h('button', { class: 'btn', disabled: !lastUrl, onClick: playAB }, t('eval.ab')))),
      lookupCard(session.targets),
      h('div', { class: 'eval-actions' },
        h('div', { class: 'row', style: 'gap: 8px' }, actions)));
  }

  function blankResultBox() {
    const st = session.state;
    const res = st.last;
    const pass = settings.passRate;
    const passed = res.rate >= pass;
    const last = !(session.state.unit + 1 < session.state.units || st.repeats === 0 || st.repeat + 1 < st.repeats);
    return h('div', { class: 'eval-result' },
      h('section', { class: 'card result-card', 'aria-labelledby': 'res-rate' },
        h('div', { class: 'row', style: 'align-items: flex-end' },
          h('div', { style: 'flex: 1' },
            h('h2', { id: 'res-rate', class: 'result-label' }, t('blank.rate')),
            h('div', { class: 'rate' + (passed ? ' ok' : '') }, String(res.rate), h('span', null, '%'))),
          h('div', { class: 'small muted', style: 'text-align: right' },
            t('blank.stat', { ok: res.correct, total: res.total }), h('br'),
            h('strong', { class: passed ? 'ok-ink' : '' }, t(passed ? 'eval.passed' : 'eval.failed', { pass }))))),
      h('div', { class: 'eval-actions' }, h('div', { class: 'row', style: 'gap: 8px' },
        h('button', { class: 'btn' + (passed ? '' : ' primary'), onClick: () => { p.onActivity(); session.retry(); paint(); blankViews[0]?.focus(0); } }, t('blank.again')),
        passed ? h('button', { class: 'btn primary', onClick: () => goNext() }, t(last ? 'eval.finishStep' : 'eval.next'), ' ›') : null,
        session.canSkip ? h('button', { class: 'btn', onClick: () => goNext(true) }, t('eval.skip'), ' ›') : null)));
  }

  /** 단위가 시작되면 음성을 자동으로 1회 들려준다(hints.autoPlay, 다시 쓰기·연습에서는 다시 틀지 않음). */
  let autoPlayedKey = '';
  /**
   * 보며 듣고 안 보고 쓰기(settings.preview, 쓰기 암송): 단위가 시작되면 원문을 보이며 음성을 1회 들려주고,
   * 다 들으면(또는 "바로 쓰기") 원문을 숨기고 쓰기 칸을 연다. 미리 본 원문은 원문 보기 횟수에 넣지 않는다.
   */
  let previewing = false;
  const usePreview = kind === 'write' && !!settings.preview;
  function endPreview() {
    if (!previewing) return;
    previewing = false;
    stopAudio();
    paint();
    host.querySelector('#eval-write')?.focus();
  }
  function maybeAutoPlay() {
    const st = session.state;
    if (!(settings.hints.autoPlay || usePreview) || st.phase !== 'input' || st.practice) return;
    const key = `${st.unit}:${st.repeat}`;
    if (key === autoPlayedKey) return;
    autoPlayedKey = key;
    listenUsed = true;
    playCount++;
    previewing = usePreview;
    speakTexts(session.targets.map((x) => x.text)).then((done) => {
      if (disposed || autoPlayedKey !== key) return;
      if (done) endPreview();
    });
  }

  function paint() {
    if (disposed) return;
    maybeAutoPlay();
    const st = session.state;
    const parts = [cueBox()];
    if (st.phase === 'input') { if (kind !== 'blank' && !previewing) parts.push(kind === 'write' ? writeInput() : speakInput()); }
    else if (st.phase === 'result') parts.push(kind === 'blank' ? blankResultBox() : resultBox());
    replaceChildren(host, parts);
    if (kind === 'blank' && st.phase === 'input' && !host.contains(document.activeElement)) blankViews[0]?.focus(0);
  }

  const onKey = (e) => {
    if (document.querySelector('.sheet-scrim, .panel-scrim')) return;
    const tag = /** @type {HTMLElement} */ (e.target).tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.ctrlKey || e.metaKey || e.altKey) return;
    if (kind === 'speak' && (e.key === 'r' || e.key === 'R') && session.state.phase === 'input' && (rec === 'ready' || rec === 'recording')) {
      e.preventDefault();
      if (rec === 'recording') stopRecording(); else startRecording();
    }
  };
  document.addEventListener('keydown', onKey);

  function dispose() {
    if (disposed) return;
    disposed = true;
    document.removeEventListener('keydown', onKey);
    picker.dispose();
    stopAudio();
    sttSession?.abort();
    recorder?.release();
    timerRec?.release();
    if (lastUrl) URL.revokeObjectURL(lastUrl);
  }

  paint();
  return {
    session,
    progress: () => ({ pos: Math.min(p.sentences.length, (session.state.phase === 'done' ? p.sentences.length : session.unitList[session.state.unit].at(-1) + 1)), total: p.sentences.length }),
    dispose,
  };
}
