/**
 * 암송 콘텐츠 학습(SRS-LRN-001~010, SRS-CNT-015).
 * - 단계 순서대로 진행하고, 단계 완료 시 이력을 기록한 뒤 다음 단계로 자동 진행한다(설정 learning.autoNextStep).
 * - 원문 숨김 단계는 원문 텍스트를 DOM에 넣지 않는다. "원문 보기"는 현재 문장만 잠깐 보이고 횟수를 기록한다(SRS-LRN-003).
 * - 진행 위치(단계·문장)는 자동 저장되어 다음 진입 시 "이어하기"로 재개한다(SRS-LRN-008/010).
 * - 평가형 단계(⑥⑦⑧⑨)는 studyEval.js의 mountEval이 맡고, 완료 시 시도(attempt)를 이력과 함께 저장한다.
 * - 단위 반복의 숨김 회차(runner.state.hidden)는 원문 숨김 단계처럼 그린다. 해석(settings.translate)은
 *   "해석 보기" 버튼으로 켤 때만 번역해 원문이 보이는 동안 문장 아래에 보인다(기본 끔, 선택은 기기에 기억, SRS-CNT-009).
 * - 원문 표시: 문장별 단위는 지금 문장 하나만, 묶음 단위는 모든 문장을 작은 글씨로 보이고 읽는 문장을 파랗게 표시하며 따라 스크롤한다(SRS-LRN-001).
 * - 자동 생성 콘텐츠(content.auto)의 마지막 묶음을 마치면 패키지 평가로 안내한다(SRS-CNT-020).
 * 경로: #/study/:id/:from — from = resume | restart | 단계 번호(1부터)
 * 키보드: Space 재생/일시정지, ←/→ 이전·다음 문장, R 다시 듣기(평가형 단계의 키는 studyEval.js).
 */
import { h, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { navigate, setUpTarget } from '../../core/router.js';
import { AutoSaver, getSetting, saveFile, opfsAvailable, now, applyRecordingRetention } from '../../data/index.js';
import { getTTSProvider, createRecorder, speakKorean, hasKoreanVoice } from '../../audio/index.js';
import { translateSentences, getDictionary, refineChunkTranslations } from '../../words/index.js';
import { loadPackageText, markPackageStudied } from '../../document/index.js';
import { translateStored, trSourceLabel } from '../components/sentenceTr.js';
import {
  loadComposition, getStepType, StepRunner, chunkSentence, ActivityClock, buildHistoryRecords, addHistory, saveProgress, stepBlanksFor, blankItemId,
} from '../../learning/index.js';
import { icon } from '../components/icons.js';
import { toast, openSheet, celebrate } from '../components/feedback.js';
import { stepName } from '../components/steps.js';
import { mountEval } from './studyEval.js';

const AUTO_NEXT_DELAY_MS = 1500;
/** 문장 순환에서 듣기 칸이 끝나고 다음 칸으로 넘어가기 전 쉬는 시간. */
const CELL_NEXT_DELAY_MS = 700;
/** "해석 보기" 선택을 기억하는 키(recitation.* = 전체 초기화 때 함께 지움). */
const TR_SHOW_KEY = 'recitation.study.translate';

/**
 * @param {HTMLElement} main
 * @param {string} contentId
 * @param {string} from
 * @returns {Promise<() => void>}
 */
export async function renderStudy(main, contentId, from) {
  const comp = await loadComposition(contentId);
  const ctx = comp && comp.content.status === 'done' && await loadPackageText(comp.content.package_id);
  if (!comp || !ctx) {
    replaceChildren(main, h('div', { class: 'empty page' }, h('h2', null, t('study.notFound')), h('a', { class: 'btn', href: '#/' }, t('nav.library'))));
    return () => {};
  }
  const { content, steps } = comp;
  const listHref = `#/pkg/${ctx.pkg.id}/learn`;
  setUpTarget(listHref); // 기기 뒤로 가기 = 학습 목록으로(위로)
  // 삭제·누락된 문장 참조는 건너뛴다(SRS-ERR-012).
  const stepSentences = (s) => s.sentence_ids.map((id) => ctx.byId.get(id)).filter(Boolean);

  // ---------- 문장 순환(자동 생성, v0.29.0 사용자 요구) ----------
  // 같은 settings.cycle 이름의 연속 단계 [k0..k1]은 한 문장씩 돌아가며 한다: 문장 1로 k0 → … → k1, 문장 2로 k0 → … .
  // 한 칸(단계 k, 문장 u)은 그 문장 하나만 대상으로 실행기·평가를 띄우고, 끝나면 이력을 그 문장으로 저장한다.
  // 단계는 마지막 문장 칸을 마칠 때 완료로 친다. 위치 저장의 unit_index = 문장 번호 u(이어하기도 그 칸에서).
  /** @param {number} i @returns {{ k0: number, k1: number } | null} */
  function cycleRange(i) {
    const c = steps[i]?.settings.cycle;
    if (!c) return null;
    let k0 = i, k1 = i;
    while (k0 > 0 && steps[k0 - 1].settings.cycle === c) k0--;
    while (k1 < steps.length - 1 && steps[k1 + 1].settings.cycle === c) k1++;
    return { k0, k1 };
  }
  /** @type {{ k0: number, k1: number, u: number, n: number } | null} 지금 순환 칸 */
  let cyc = null;
  /** 칸 사이를 넘어가는 중(완료 상자 대신 "다음으로" 표시). */
  let cellMoving = false;
  /** 지금 실행하는 문장들: 순환 칸이면 그 문장 하나. */
  const activeSentences = (s) => (cyc ? stepSentences(s).slice(cyc.u, cyc.u + 1) : stepSentences(s));
  /**
   * 순환 안에서 앞뒤 칸. 순환 밖으로 나가면 다음(이전) 단계의 처음.
   * @param {1|-1} d
   */
  function cellTarget(d) {
    if (!cyc) return { i: stepIndex + d, unit: 0 };
    const { k0, k1, u, n } = cyc;
    let i = stepIndex + d, v = u;
    if (i > k1) { i = k0; v = u + 1; } else if (i < k0) { i = k1; v = u - 1; }
    if (v >= n) return { i: k1 + 1, unit: 0 };
    if (v < 0) return { i: k0 - 1, unit: 0 };
    return { i, unit: v };
  }

  // ---------- 진행 상태 ----------
  const prev = content.progress;
  let doneIds = new Set(from === 'restart' ? [] : prev?.done_step_ids || []);
  const round = from === 'restart' ? (prev?.round || 0) + 1 : prev?.round || 1;
  let stepIndex = 0;
  let startUnit = 0;
  if (from === 'resume' && prev) { stepIndex = Math.min(prev.step_index, steps.length - 1); startUnit = prev.unit_index || 0; }
  else if (/^\d+$/.test(from)) stepIndex = Math.max(0, Math.min(Number(from) - 1, steps.length - 1));

  const position = new AutoSaver((p) => saveProgress(contentId, p));
  /** 위치 저장. 문장 이동은 자동 저장(디바운스)하고, 단계 이동·완료는 바로 저장한다(SRS-LRN-008). */
  const savePosition = (immediate = false) => {
    position.change({
      step_id: steps[stepIndex].id, step_index: stepIndex, unit_index: cyc ? cyc.u : evalCtl ? evalCtl.session.state.unit : runner.state.unit,
      done_step_ids: [...doneIds], round,
    });
    if (immediate) position.flush();
  };

  // ---------- 단계별 학습 기록 ----------
  const clock = new ActivityClock();
  let stepStartedAt = now();
  let peekCount = 0;
  let peeking = false;
  /** @type {{ fileId: string, sentenceIds: string[] }[]} */
  let recordings = [];
  /** @type {Map<number, string>} 단위 → 녹음 재생 URL(이번 진입 동안) */
  const recordUrls = new Map();
  let recordOn = false;
  let autoTimer = null;
  /** @type {ReturnType<typeof mountEval> | null} 평가형 단계 제어기 */
  let evalCtl = null;
  let evalDone = false;
  /** @type {Set<string>} 마이크 문제로 쓰기 암송으로 대체한 단계(이번 학습 동안, SRS-ERR-007) */
  const writeFallback = new Set();
  /** 단계의 평가 방식(쓰기 대체 반영). */
  const evalKind = (s) => {
    const ev = getStepType(s.step_type).evaluate;
    return ev === 'speak' && writeFallback.has(s.id) ? 'write' : ev;
  };
  const evalHost = h('div', { class: 'eval' });

  // ---------- 해석 표시(번역은 단계마다 한 번, 문장 ID별로 기억) ----------
  /** @type {Map<string, import('../components/sentenceTr.js').ShownTranslation>} */
  const trText = new Map();
  let trFailed = false;
  let trBusy = false;
  /** 사용자가 "해석 보기"를 켰는지(기본 끔, 기기에 기억). */
  let trShow = localStorage.getItem(TR_SHOW_KEY) === '1';
  async function ensureTranslations(s) {
    if (!s.settings.translate || !trShow || trFailed || trBusy) return;
    const todo = stepSentences(s).filter((x) => !trText.has(x.id));
    if (!todo.length) return;
    trBusy = true;
    try {
      // 뷰어와 같은 규칙: 내 번역 → 저장된 기계 번역 → 새 번역(저장)
      const r = await translateStored(ctx.doc.id, todo, ctx.pkg.categories || [], { onPart: (m) => { for (const [k, v] of m) trText.set(k, v); paint(); } });
      if (r.error) { trFailed = true; toast(t(r.error === 'quota' ? 'translate.quota' : 'translate.unavailable'), 5000); }
    } finally { trBusy = false; paint(); }
  }
  /** 문장 아래 해석(원문이 보일 때만). */
  function trNote(x) {
    const tr = trText.get(x.id);
    if (tr == null) return trBusy ? h('span', { class: 's-tr', lang: 'ko' }, h('span', { class: 's-tr-text muted' }, t('study.translating'))) : null;
    // 학습 화면은 글자를 줄이려고 번역 출처는 내 번역일 때만 표시한다(기계 번역 출처는 뷰어·설정에서 안내).
    return h('span', { class: 's-tr' + (tr.source === 'user' ? ' mine' : ''), lang: 'ko', role: 'note' }, h('span', { class: 's-tr-text' }, tr.text),
      tr.source === 'user' ? [' ', h('span', { class: 's-tr-src' }, trSourceLabel(tr))] : null);
  }

  // ---------- 재생기·녹음기 ----------
  const recorder = createRecorder();
  /** 영어 한 번 읽기(선택한 음성 공급자). */
  const speakEnglish = (text, rate) => {
    const provider = getTTSProvider(getSetting('voice.provider'));
    if (!provider) { toast(t('player.noEngine')); return { done: Promise.reject(new Error('no engine')), cancel() {} }; }
    return provider.speak(text, { locale: getSetting('voice.locale'), voiceId: getSetting('voice.voiceName') || undefined, rate, volume: getSetting('voice.volume') });
  };

  // ---------- 끊어 읽기 해석(조건 chunks): 구절마다 영어 → 우리말 뜻, 끝으로 문장 전체 ----------
  /** @type {Map<string, Promise<{ chunks: string[], ko: string[], whole: string }>>} 문장 글 → 구절·뜻·문장 전체 해석 */
  const chunkInfo = new Map();
  /** 지금 강의 위치(화면 표시용). k = 구절 번호, -2 = 문장 전체 영어, -3 = 문장 전체 해석. */
  let lecture = { text: '', k: -1, ko: false, preparing: false };
  /** 문장 전체 해석: 내 번역 → 저장된 기계 번역 → 새로 번역해 저장(뷰어와 같은 규칙). */
  async function wholeTranslation(text) {
    const sen = steps[stepIndex] ? stepSentences(steps[stepIndex]).find((x) => x.text === text) : null;
    if (!sen) return '';
    if (trText.has(sen.id)) return trText.get(sen.id).text || '';
    const r = await translateStored(ctx.doc.id, [sen], ctx.pkg.categories || []).catch(() => null);
    const tr = r?.map.get(sen.id);
    if (tr) trText.set(sen.id, tr);
    return tr?.text || '';
  }
  function prepareChunks(text) {
    if (!chunkInfo.has(text)) {
      chunkInfo.set(text, (async () => {
        const chunks = chunkSentence(text);
        const cats = ctx.pkg.categories || [];
        const [r, whole] = await Promise.all([translateSentences(chunks, cats).catch(() => null), wholeTranslation(text).catch(() => '')]);
        // 구절은 문맥 없이 번역되므로 문장 전체 해석을 기준으로 문체·인용(~다고)·종속절·2인칭을 맞춘다.
        if (r?.texts) return { chunks, ko: refineChunkTranslations(chunks, r.texts, whole), whole };
        // 번역기를 못 쓰면(오프라인·동의 안 함) 내장 사전으로 구절을 직역한다(숙어 반영, 내 사전 우선).
        const dict = getDictionary();
        const ko = [];
        for (const c of chunks) {
          const words = c.split(/\s+/).map((w) => w.replace(/^[^A-Za-z0-9']+|[^A-Za-z0-9']+$/g, '')).filter(Boolean);
          const res = words.length >= 2 ? await dict.lookupPhrase(words, { categories: cats, noTranslate: true }).catch(() => null)
            : words.length ? await dict.lookupWord(words[0], { categories: cats }).catch(() => null) : null;
          ko.push(res?.literal?.text || res?.entry?.senses?.find((x) => x.ko)?.ko || '');
        }
        return { chunks, ko, whole };
      })());
    }
    return chunkInfo.get(text);
  }
  /** 한 문장 강의를 하나의 재생 핸들로 묶는다(실행기는 문장 하나를 재생하는 것으로 본다. 멈추면 그 문장 처음부터). */
  function speakLecture(text, rate) {
    let cancelled = false;
    let cur = null;
    const step = async (h1) => { cur = h1; try { await h1.done; } catch { /* 계속 */ } if (cancelled) throw new Error('cancel'); };
    const done = (async () => {
      lecture = { text, k: -1, ko: false, preparing: true };
      paint();
      const info = await prepareChunks(text);
      if (cancelled) return;
      for (let k = 0; k < info.chunks.length; k++) {
        lecture = { text, k, ko: false, preparing: false };
        paint();
        await step(speakEnglish(info.chunks[k], rate));
        if (!info.ko[k]) continue;
        lecture = { text, k, ko: true, preparing: false };
        paint();
        await step(speakKorean(info.ko[k], { volume: getSetting('voice.volume') }));
      }
      // 끝으로 문장 전체를 한 번 이어서 듣는다.
      lecture = { text, k: -2, ko: false, preparing: false };
      paint();
      await step(speakEnglish(text, rate));
      // 그다음 문장 전체 해석(저장된 번역을 쓰고, 없으면 번역해 저장한 것).
      if (info.whole) {
        lecture = { text, k: -3, ko: true, preparing: false };
        paint();
        await step(speakKorean(info.whole, { volume: getSetting('voice.volume') }));
      }
    })().catch(() => {}).finally(() => { if (lecture.text === text) lecture = { text: '', k: -1, ko: false, preparing: false }; });
    return { done, cancel: () => { cancelled = true; cur?.cancel(); } };
  }
  /** 강의 중인 문장 표시: 구절을 / 로 나누고 지금 구절을 강조, 들은 구절 아래에 뜻. */
  function lectureView(x) {
    const info = lecture.text === x.text ? lecture : null;
    const p = chunkInfo.get(x.text);
    const box = h('div', { class: 'lecture', lang: 'en' }, h('span', { class: 's' }, x.text));
    if (!info && !p) return box;
    // 구절·뜻은 비동기로 준비되므로, 준비된 뒤 이 상자만 채운다.
    p?.then((d) => {
      const mine = lecture.text === x.text;
      const end = mine && lecture.k <= -2;
      replaceChildren(box, h('ol', { class: 'chunks' }, d.chunks.map((c, k) => {
        const now = mine && lecture.k === k;
        const heard = mine && (lecture.k > k || end || (now && lecture.ko));
        return h('li', { class: 'chunk' + (now ? ' now' : '') + (end ? ' whole' : '') },
          h('span', { class: 'chunk-en' }, c),
          heard && d.ko[k] ? h('span', { class: 'chunk-ko', lang: 'ko' }, d.ko[k]) : null);
      })), mine && lecture.k === -3 && d.whole ? h('p', { class: 'lecture-whole', lang: 'ko' }, h('span', { class: 'lecture-whole-label' }, t('study.wholeTr')), ' ', d.whole) : null);
      // 지금 구절이 조작 막대에 가리면 보이게 스크롤한다.
      const now = box.querySelector('.chunk.now');
      if (now) {
        const r = now.getBoundingClientRect();
        const bottom = window.innerHeight - (controls.parentElement?.offsetHeight || 0) - 16;
        if (r.bottom > bottom || r.top < 0) now.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    });
    return box;
  }

  const runner = new StepRunner({
    speak: (text, rate) => (steps[stepIndex]?.settings.chunks && getStepType(steps[stepIndex].step_type).fields.includes('chunks')
      ? speakLecture(text, rate) : speakEnglish(text, rate)),
    recorder: recorder.supported ? {
      start: () => (recordOn ? recorder.start() : Promise.reject(Object.assign(new Error('off'), { off: true }))),
      stop: () => recorder.stop(),
      release: () => recorder.release(),
    } : null,
    onRecordError: (err) => {
      if (err.off) return;
      recordOn = false;
      toast(t(err.key || 'error.mic.denied'), 5000);
      paint();
    },
    onRecording: async (blob, sentenceIds) => {
      const unit = runner.state.unit;
      const old = recordUrls.get(unit);
      if (old) URL.revokeObjectURL(old);
      recordUrls.set(unit, URL.createObjectURL(blob));
      paint();
      if (!opfsAvailable()) return;
      try {
        const meta = await saveFile('recordings', blob, { ownerType: 'content_step', ownerId: steps[stepIndex].id });
        recordings.push({ fileId: meta.id, sentenceIds });
      } catch { toast(t('error.save')); }
    },
    onState: () => { clock.mark(); paint(); if (runner.state.phase !== 'done') savePosition(); },
    onDone: () => completeStep(),
  });

  // ---------- 화면 요소 ----------
  const titleEl = h('h1');
  const progressFill = h('div');
  const progressText = h('span');
  const stepStrip = h('ol', { class: 'step-strip', 'aria-label': t('study.steps') });
  const textBox = h('section', { class: 'study-text', 'aria-label': t('study.text') });
  const guideBox = h('p', { class: 'step-guide' });
  const statusBox = h('section', { class: 'study-status', 'aria-live': 'polite' });
  const extras = h('div', { class: 'study-extras' });
  const playIcon = h('span');
  const playBtn = h('button', { class: 'playbtn', onClick: () => { userInput(); runner.toggle(); } }, playIcon);
  const prevBtn = h('button', { class: 'btn', onClick: () => { userInput(); runner.prev(); } }, '◀ ', t('study.prevSentence'));
  const replayBtn = h('button', { class: 'icon-btn', 'aria-label': t('study.replay'), 'aria-keyshortcuts': 'R', onClick: () => { userInput(); runner.replay(); } }, icon('replay', 22));
  const nextBtn = h('button', { class: 'btn primary', onClick: () => { userInput(); runner.next(); } }, t('study.nextSentence'), ' ▶');
  const stepNav = (d) => { const tg = cellTarget(d); goStep(tg.i, tg.unit); };
  const prevStepBtn = h('button', { class: 'btn ghost', onClick: () => stepNav(-1) }, '‹ ', t('study.prevStep'));
  const nextStepBtn = h('button', { class: 'btn ghost', onClick: () => stepNav(1) }, t('study.nextStep'), ' ›');
  const controls = h('div', { class: 'study-controls' }, prevBtn, replayBtn, playBtn, nextBtn);

  function userInput() { clock.mark(); clearTimeout(autoTimer); }

  // ---------- 단계 이동 ----------
  function goStep(i, unit = 0, autoStart = true) {
    if (i < 0 || i >= steps.length) return;
    clearTimeout(autoTimer);
    guide?.cancel();
    guide = null;
    followAt = -1;
    runner.dispose();
    evalCtl?.dispose();
    evalCtl = null;
    evalDone = false;
    recordUrls.forEach((u) => URL.revokeObjectURL(u));
    recordUrls.clear();
    stepIndex = i;
    cellMoving = false;
    {
      const range = cycleRange(i);
      const n = range ? stepSentences(steps[i]).length : 0;
      cyc = range && n ? { ...range, u: Math.max(0, Math.min(unit, n - 1)), n } : null;
    }
    const runUnit = cyc ? 0 : unit;
    peekCount = 0;
    peeking = false;
    recordings = [];
    stepStartedAt = now();
    clock.reset();
    const s = steps[i];
    const type = getStepType(s.step_type);
    recordOn = type.fields.includes('record') && !!s.settings.record && recorder.supported;
    const ev = evalKind(s);
    // 단계 시작 안내 음성(설정 learning.voiceGuide, 한국어 음성이 있을 때만): 안내가 끝나면 시작한다.
    const guideText = autoStart && unit === 0 && getSetting('learning.voiceGuide') && hasKoreanVoice() && activeSentences(s).length && type.runnable
      ? voiceGuideText(s, type, ev) : '';
    const begin = (fn) => {
      if (!guideText) { fn(); return; }
      const g = speakKorean(guideText, { volume: getSetting('voice.volume') });
      guide = g;
      g.done.then(() => { if (guide !== g) return; guide = null; fn(); paint(); });
    };
    if (ev && activeSentences(s).length) {
      runner.load({ ...s, step_type: 'see_listen' }, [], 0);
      begin(() => mountStepEval(s, i, ev, runUnit));
    } else if (type.runnable && activeSentences(s).length) {
      // 녹음 여부는 학습 화면의 토글(recordOn)이 정하므로 실행기에는 항상 녹음 시도로 넘긴다.
      runner.load({ ...s, settings: { ...s.settings, record: true } }, activeSentences(s), runUnit);
      ensureTranslations(s);
      if (autoStart) begin(() => runner.start());
    } else {
      runner.load({ ...s, step_type: 'see_listen' }, [], 0);
    }
    savePosition(true);
    paintStrip();
    paint();
  }

  /** 평가형 단계 화면을 붙인다. */
  function mountStepEval(s, i, ev, unit) {
    evalCtl = mountEval({
        host: evalHost, kind: ev, step: s, sentences: activeSentences(s), unitIndex: unit,
        blanks: ev === 'blank' ? activeSentences(s).map((x) => ({ quizId: blankItemId(s.id, x.id), ...stepBlanksFor(s, x) })) : undefined,
        onActivity: () => userInput(),
        // 해석 보고 쓰기 단서: 내 번역 → 저장된 기계 번역 → 새로 번역해 저장
        translate: async (list) => {
          const todo = list.filter((x) => !trText.has(x.id));
          if (todo.length) {
            const r = await translateStored(ctx.doc.id, todo, ctx.pkg.categories || []).catch(() => null);
            for (const [k, v] of r?.map || []) trText.set(k, v);
          }
          return list.map((x) => trText.get(x.id)?.text || '');
        },
        onPeek: () => ++peekCount,
        onUnit: () => savePosition(),
        onState: () => { paint(); savePosition(); },
        onComplete: (attempts, recs) => { recordings = recs; evalDone = true; completeStep(attempts); },
        onFallbackWrite: () => { const u = cyc ? cyc.u : evalCtl?.session.state.unit || 0; writeFallback.add(s.id); evalCtl = null; goStep(i, u); },
      });
  }

  /** @type {{ done: Promise<void>, cancel: () => void } | null} 재생 중인 단계 안내 음성 */
  let guide = null;
  /** 안내 음성 재생 중 표시(건너뛰기 버튼). */
  const guideStatus = () => h('div', { class: 'guide-voice' },
    h('span', { class: 'study-now-msg' }, icon('volume', 18), ' ', t('study.guideSpeaking')),
    h('button', { class: 'btn', onClick: () => { userInput(); skipGuide(); } }, t('study.guideSkip')));
  /** 안내 건너뛰기: 바로 시작한다. */
  function skipGuide() {
    if (!guide) return;
    const g = guide;
    g.cancel(); // done이 풀리면서 begin의 시작 함수가 불린다
  }

  /**
   * 단계 시작 안내 음성 문장(짧게: 무엇을 하는지).
   * @param {any} s
   * @param {any} type
   * @param {string|null} ev 평가 방식
   */
  function voiceGuideText(s, type, ev) {
    const st = s.settings;
    const bundle = st.unit === 'bundle' && s.sentence_ids.length > 1;
    if (ev === 'write') return t(st.translate ? 'vg.writeTr' : st.preview ? 'vg.writePreview' : bundle ? 'vg.writeBundle' : 'vg.write');
    if (ev === 'speak') return t(bundle ? 'vg.speakBundle' : 'vg.speak');
    if (ev === 'blank') return t('vg.blank');
    if (st.chunks && type.fields.includes('chunks')) return t('vg.chunks');
    if (type.wait) return t(st.showText ? (st.hideLast && st.unitRepeat > 1 ? 'vg.followHide' : 'vg.follow') : 'vg.followHidden');
    if (!st.showText) return t('vg.listenHidden');
    if (st.hideLast && st.unitRepeat > 1) return t(bundle ? 'vg.listenBundleHide' : 'vg.listenHide');
    return t(bundle ? 'vg.listenBundle' : 'vg.listen');
  }

  /** @param {any[]} [attempts] 평가형 단계의 시도 */
  async function completeStep(attempts = []) {
    const s = steps[stepIndex];
    clock.mark();
    // 순환 칸은 마지막 문장을 마칠 때 단계 완료
    if (!cyc || cyc.u === cyc.n - 1) doneIds.add(s.id);
    try {
      const records = buildHistoryRecords({
        content, step: s, sentences: activeSentences(s), startedAt: stepStartedAt, endedAt: now(),
        activeSeconds: clock.activeSeconds, round, peekCount, recordings, attempts,
      });
      if (writeFallback.has(s.id)) records.forEach((r) => { r.result_json.substitute = 'write'; });
      await addHistory(records, attempts);
      // 녹음 보존 정책 "평가 결과만 보존"(SRS-STA-004): 이력 저장 뒤 녹음 파일을 지운다(화면의 다시 듣기는 메모리 사본).
      if (getSetting('learning.recordingRetention') === 'result') await applyRecordingRetention('result', 0);
    } catch { toast(t('error.save')); }
    // 순환 안의 다음 칸은 바로 이어 간다(한 문장을 듣기부터 말하기까지 끝내고 다음 문장으로).
    if (cyc) {
      const tg = cellTarget(1);
      if (tg.i >= cyc.k0 && tg.i <= cyc.k1) {
        cellMoving = true;
        savePosition(true);
        paintStrip();
        paint();
        const at = stepIndex;
        autoTimer = setTimeout(() => { if (stepIndex === at && cellMoving) goStep(tg.i, tg.unit); }, evalDone ? 0 : CELL_NEXT_DELAY_MS);
        return;
      }
    }
    savePosition(true);
    paintStrip();
    paint();
    if (getSetting('learning.autoNextStep') && stepIndex < steps.length - 1) {
      const at = stepIndex;
      autoTimer = setTimeout(() => { if (stepIndex === at && (runner.state.phase === 'done' || evalDone)) goStep(at + 1); }, AUTO_NEXT_DELAY_MS);
    }
  }

  // ---------- 그리기 ----------
  /** 단계가 이보다 많으면 이름 줄 대신 얇은 진행 막대 + "단계 n/N" 버튼(목록 시트)으로 보인다. */
  const STRIP_LABEL_MAX = 6;
  function paintStrip() {
    if (steps.length > STRIP_LABEL_MAX) {
      // 단계가 많으면(자동 생성은 수십 개) 잘린 이름을 늘어놓지 않고, 전체 진행은 막대로, 이동은 목록 시트로 한다.
      stepStrip.classList.add('compact');
      const done = steps.filter((x) => doneIds.has(x.id)).length;
      replaceChildren(stepStrip,
        h('li', { class: 'seg-row', 'aria-hidden': 'true' }, steps.map((x, i) => h('span', { class: 'seg' + (i === stepIndex ? ' now' : doneIds.has(x.id) ? ' done' : '') }))),
        h('li', null, h('button', { class: 'step-pick', 'aria-haspopup': 'dialog', onClick: openStepList },
          h('span', { class: 'step-pick-no' }, t('study.stepOf', { n: stepIndex + 1, total: steps.length })),
          h('span', { class: 'visually-hidden' }, stepName(steps[stepIndex]) + ' · ' + t('study.stepsDone', { done, total: steps.length })),
          icon('chevron', 18))));
      return;
    }
    stepStrip.classList.remove('compact');
    replaceChildren(stepStrip, ...steps.map((s, i) => h('li', { class: (i === stepIndex ? 'now' : '') + (doneIds.has(s.id) ? ' done' : '') },
      h('button', { 'aria-current': i === stepIndex ? 'step' : null, onClick: () => goStep(i) },
        h('span', { class: 'bar', 'aria-hidden': 'true' }),
        h('span', null, `${i + 1} ${stepName(s)}`),
        doneIds.has(s.id) ? h('span', { class: 'visually-hidden' }, t('learn.stepDone')) : null))));
    // scrollIntoView는 바깥 스크롤 영역(화면 전체)까지 가로로 밀어 내므로 단계 줄만 직접 스크롤한다.
    const now = stepStrip.querySelector('.now');
    if (now) {
      const left = now.getBoundingClientRect().left - stepStrip.getBoundingClientRect().left + stepStrip.scrollLeft;
      stepStrip.scrollLeft = left - (stepStrip.clientWidth - now.offsetWidth) / 2;
    }
  }

  /** 단계 목록 시트: 완료 표시와 함께 모든 단계를 보이고 골라 이동한다. */
  function openStepList() {
    userInput();
    openSheet({
      title: t('study.steps'),
      sub: content.name,
      items: steps.map((x, i) => ({
        label: `${i + 1}. ${stepName(x)}`,
        desc: i === stepIndex ? t('study.stepHere') : doneIds.has(x.id) ? t('learn.stepDone') : '',
        icon: doneIds.has(x.id) ? icon('check', 18) : i === stepIndex ? icon('play', 18) : h('span', { class: 'sheet-icon-gap', 'aria-hidden': 'true' }),
        primary: i === stepIndex,
        onSelect: () => goStep(i),
      })),
    });
  }

  /** 단계 완료 안내. */
  let celebratedDone = false;
  function doneBox(last) {
    // 자동 생성 콘텐츠의 마지막 묶음을 다 마치면 전체 평가로 안내(SRS-CNT-020)
    const auto = content.auto;
    const finish = last && auto && auto.index === auto.total - 1 && steps.every((x) => doneIds.has(x.id));
    // 콘텐츠의 모든 단계를 마친 순간 한 번 축하한다.
    if (last && !celebratedDone) { celebratedDone = true; setTimeout(celebrate, 0); }
    // 완료 카드는 하나만: 자동 생성 콘텐츠를 모두 마쳤으면 전체 평가 안내가 곧 완료 카드다(겹쳐 보이지 않게).
    if (finish) {
      return h('div', { class: 'done-box auto-finish' },
        h('strong', null, t('auto.finishTitle')), h('span', { class: 'small muted' }, t('auto.finishBody')),
        h('a', { class: 'btn primary', href: `#/pkg/${ctx.pkg.id}/learn/eval` }, t('auto.toEval')),
        h('div', { class: 'row', style: 'gap: 8px; flex-wrap: wrap; justify-content: center' },
          h('button', { class: 'btn', onClick: () => goStep(stepIndex) }, t('study.againStep')),
          h('a', { class: 'btn', href: listHref, dataset: { back: '' } }, t('study.toList'))));
    }
    return h('div', { class: 'done-box' },
      h('strong', null, last ? t('study.allDone') : t('study.stepDone')),
      h('span', { class: 'small muted' }, last ? t('study.allDoneBody') : getSetting('learning.autoNextStep') ? t('study.autoNext') : ''),
      h('div', { class: 'row', style: 'gap: 8px; flex-wrap: wrap; justify-content: center' },
        h('button', { class: 'btn', onClick: () => goStep(stepIndex) }, t('study.againStep')),
        last
          ? [h('a', { class: 'btn', href: `#/study/${contentId}/restart`, dataset: { replace: '' } }, t('study.againAll')), h('a', { class: 'btn primary', href: listHref, dataset: { back: '' } }, t('study.toList'))]
          : h('button', { class: 'btn primary', onClick: () => goStep(stepIndex + 1) }, t('study.nextStep'), ' ›')));
  }

  let peekSentence = -1;
  /**
   * 단계 안내 문장: 이 단계에서 무엇을 하는지(몇 번 듣고, 언제 따라 말하는지)를 시작 전에 알린다.
   * @param {any} s 단계
   * @param {any} type 단계 유형
   * @param {number} count 대상 문장 수
   */
  function stepGuide(s, type, count) {
    const st = s.settings;
    const n = Math.max(1, st.unitRepeat || 1);
    const scope = t(st.unit === 'bundle' && count > 1 ? 'study.guide.scopeBundle' : 'study.guide.scopeSentence');
    const times = n > 1 ? t('study.guide.times', { n }) : t('study.guide.once');
    let text;
    if (st.chunks && type.fields.includes('chunks')) {
      text = t('study.guide.chunks');
    } else if (type.wait) {
      text = t('study.guide.follow', { scope, first: st.listenFirst ? t('study.guide.first') : '', times })
        + (st.showText ? '' : ' ' + t('study.guide.noText'))
        + (st.showText && st.hideLast && n > 1 ? ' ' + t('study.guide.lastHidden') : '');
    } else {
      text = t(st.showText ? 'study.guide.listen' : 'study.guide.listenHidden', { scope, times })
        + (st.showText && st.hideLast && n > 1 ? ' ' + t('study.guide.lastHidden') : '');
    }
    if (st.repeat === 0) text += ' ' + t('study.guide.repeatInf');
    else if (st.repeat > 1) text += ' ' + t('study.guide.repeat', { n: st.repeat });
    return text;
  }

  /**
   * 평가형 단계 안내: 무엇을 하고 어떻게 판정하는지.
   * @param {any} s 단계
   * @param {'write'|'speak'|'blank'} kind
   * @param {number} count
   */
  function evalGuide(s, kind, count) {
    const st = s.settings;
    const scope = t(st.unit === 'bundle' && count > 1 ? 'study.guide.scopeBundle' : 'study.guide.scopeSentence');
    let text = kind === 'write' && st.translate ? t('study.guide.eval.writeTr', { scope }) : t(`study.guide.eval.${kind}`, { scope });
    // 자동 재생·넘어가기는 화면의 버튼으로 드러나므로 안내에 적지 않는다(글자 줄이기, v0.30.0).
    text += ' ' + t('study.guide.pass', { rate: st.passRate });
    return text;
  }

  /**
   * 지금 회차 안내: 먼저 듣기 / 따라 말하기 k/n / 듣기 k/n.
   * @returns {{ playing: string, label: string }}
   */
  function passInfo(type, st) {
    const passes = runner.passList || [];
    const cur = passes[st.pass];
    if (type.wait) {
      const total = passes.filter(Boolean).length;
      const k = passes.slice(0, st.pass + 1).filter(Boolean).length;
      if (!cur) return { playing: t('study.now.listenFirst'), label: '' };
      const label = total > 1 ? t('study.now.followNo', { k, n: total }) : '';
      return { playing: label || t('study.now.listenThenFollow'), label };
    }
    const label = passes.length > 1 ? t('study.now.listenNo', { k: st.pass + 1, n: passes.length }) : '';
    return { playing: t('study.listening') + (label ? ` · ${label}` : ''), label };
  }

  /** 묶음 단위에서 읽는 문장이 바뀌면 그 문장이 화면(아래 조작 막대 위)에 들어오게 스크롤한다. */
  let followAt = -1;
  function followReading(i) {
    if (i === followAt) return;
    followAt = i;
    const el = i >= 0 ? textBox.querySelector('.s.now') : null;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const head = textBox.closest('.study')?.querySelector('.study-head');
    const top = head ? head.getBoundingClientRect().bottom + 8 : 72;
    const bottom = window.innerHeight - (controls.parentElement?.offsetHeight || 0) - 16;
    if (r.top < top || r.bottom > bottom) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  function paint() {
    const s = steps[stepIndex];
    const type = getStepType(s.step_type);
    const sents = activeSentences(s);
    const st = runner.state;
    if (peeking && st.sentence !== peekSentence) peeking = false; // 원문 보기는 해당 문장 동안만

    replaceChildren(titleEl, t('study.title', { n: stepIndex + 1, name: stepName(s) }), h('span', { class: 'sub' }, t('study.sub', { name: content.name, total: steps.length })));
    const evalMode = !!evalKind(s) && sents.length > 0;
    const runnable = type.runnable && sents.length > 0 && !evalMode;
    const last = stepIndex === steps.length - 1;
    evalHost.hidden = !evalCtl || evalDone;
    textBox.hidden = evalMode;
    if (evalMode) {
      guideBox.hidden = evalDone;
      guideBox.textContent = evalGuide(s, evalKind(s), sents.length);
      // 평가형 단계: 진행 표시만 여기서, 본문은 evalHost(studyEval.js)가 그린다.
      const pr = evalCtl ? evalCtl.progress() : { pos: sents.length, total: sents.length };
      const es = evalCtl?.session.state;
      progressFill.style.width = `${Math.round((pr.pos / pr.total) * 100)}%`;
      progressText.textContent = t('study.sentencePos', { m: pr.pos, total: pr.total })
        + (es && es.repeats !== 1 ? ' · ' + (es.repeats === 0 ? t('study.repeatInf', { r: es.repeat + 1 }) : t('study.repeatPos', { r: es.repeat + 1, total: es.repeats })) : '');
      replaceChildren(statusBox, evalDone ? (cellMoving ? cellNextBox() : doneBox(last)) : guide ? guideStatus() : '');
      if (evalKind(s) !== type.evaluate && !evalDone) replaceChildren(statusBox, h('p', { class: 'note' }, t('eval.substituted')));
      replaceChildren(extras);
      controls.hidden = true;
      prevStepBtn.disabled = stepIndex === 0;
      nextStepBtn.disabled = last;
      paintCycleProgress(evalDone);
      return;
    }

    // 진행 표시(단계 n/N은 제목, 문장 m/M과 반복 회차)
    const m = sents.length;
    const pos = st.phase === 'done' ? m : Math.min(m, st.sentence + 1);
    progressFill.style.width = m ? `${Math.round((pos / m) * 100)}%` : '0%';
    progressText.textContent = runnable
      ? t('study.sentencePos', { m: pos, total: m }) + (st.repeats !== 1 ? ' · ' + (st.repeats === 0 ? t('study.repeatInf', { r: st.repeat + 1 }) : t('study.repeatPos', { r: Math.min(st.repeat + 1, st.repeats), total: st.repeats })) : '')
      : '';

    // 원문(단위 반복의 숨김 회차는 숨김 단계처럼)
    const show = s.settings.showText && !st.hidden;
    if (!runnable) {
      replaceChildren(textBox, h('div', { class: 'note' },
        h('strong', null, type.runnable ? t('study.noSentence') : t('study.soonTitle', { name: t(`step.${s.step_type}`) })),
        h('p', { style: 'margin: 6px 0 0' }, type.runnable ? t('study.noSentenceBody') : t('study.soonBody'))));
    } else if (show) {
      // 문장별 단위는 지금 문장 하나만 보인다(여러 문장을 한꺼번에 늘어놓지 않는다).
      // 묶음 단위는 모든 문장을 조금 작은 글씨로 보이고, 음성이 읽는 문장을 파란 글자로 표시하며 화면이 따라간다.
      const bundle = s.settings.unit === 'bundle' && sents.length > 1;
      if (s.settings.chunks && type.fields.includes('chunks') && !bundle) {
        const x = sents[Math.min(st.sentence, sents.length - 1)];
        const nextX = cyc ? stepSentences(s)[cyc.u + 1] : sents[st.sentence + 1];
        if (nextX && st.phase === 'playing') prepareChunks(nextX.text); // 다음 문장 구절 뜻을 미리 준비
        replaceChildren(textBox, lectureView(x),
          lecture.preparing && lecture.text === x.text ? h('p', { class: 'small muted' }, t('study.lecturePreparing')) : null);
      } else {
      const trOn = s.settings.translate && trShow && !trFailed;
      const reading = st.phase !== 'done' && st.phase !== 'idle';
      const shown = bundle ? sents.map((x, i) => [x, i]) : [[sents[Math.min(st.sentence, sents.length - 1)], st.sentence]];
      replaceChildren(textBox, h('p', { class: 'study-sentences' + (bundle ? ' bundle' : ''), lang: 'en' }, shown.flatMap(([x, i]) => [
        h('span', { class: 's' + (bundle && reading && i === st.sentence ? ' now' : '') }, x.text), ' ',
        trOn ? trNote(x) : null])),
        // 해석 켜고 끄기: 원문 카드 오른쪽 아래의 작은 버튼(화면 폭 버튼으로 늘어놓지 않는다)
        s.settings.translate && type.fields.includes('translate') ? h('div', { class: 'study-text-tools' },
          h('button', { class: 'pill-btn', type: 'button', 'aria-pressed': String(trShow), onClick: () => {
            userInput();
            trShow = !trShow;
            localStorage.setItem(TR_SHOW_KEY, trShow ? '1' : '0');
            paint();
            ensureTranslations(s);
          } }, t(trShow ? 'study.trHide' : 'study.trShow'))) : null);
      if (bundle) followReading(reading ? st.sentence : -1);
      }
    } else {
      // 숨김: 현재 문장 외 텍스트는 DOM에 넣지 않는다.
      const cur = sents[st.sentence];
      replaceChildren(textBox, h('div', { class: 'hidden-text' },
          peeking && cur ? h('p', { class: 'study-sentences', lang: 'en' }, h('span', { class: 's now' }, cur.text))
            : h('p', { class: 'muted' }, t(st.hidden ? 'study.hiddenPass' : 'study.hidden', { n: (cyc ? cyc.u : st.sentence) + 1 })),
          h('button', { class: 'btn', 'aria-pressed': String(peeking), onClick: () => {
            userInput();
            peeking = !peeking;
            if (peeking) { peekCount++; peekSentence = st.sentence; }
            paint();
          } }, icon('eye', 18), t(peeking ? 'study.hide' : 'study.peek')),
          peekCount ? h('span', { class: 'small muted' }, t('study.peekCount', { count: peekCount })) : null));
    }

    // 단계 안내(무엇을 할지 미리): 원문 카드 위 한 줄
    guideBox.hidden = !runnable;
    guideBox.textContent = runnable ? stepGuide(s, type, sents.length) : '';

    // 상태(재생·대기·완료) — 지금 무엇을 하는지 회차와 함께 알린다
    const pl = passInfo(type, st);
    if (!runnable) replaceChildren(statusBox);
    else if (guide) replaceChildren(statusBox, guideStatus());
    else if (st.phase === 'waiting') {
      replaceChildren(statusBox, h('div', { class: 'wait' },
        h('div', { class: 'count' }, (st.remainingMs / 1000).toFixed(1), h('span', null, t('study.sec'))),
        h('div', { class: 'wait-text' },
          h('strong', null, t(show ? 'study.readNow' : 'study.speakNow')),
          pl.label ? h('span', { class: 'small muted' }, pl.label) : null),
        st.recording ? h('span', { class: 'rec' }, t('study.recording')) : null));
    } else if (st.phase === 'done') {
      replaceChildren(statusBox, cellMoving ? cellNextBox() : doneBox(last));
    } else {
      const msg = st.phase === 'playing' ? pl.playing : t({ ready: 'study.ready', paused: 'study.paused', idle: 'study.idle' }[st.phase]);
      replaceChildren(statusBox, h('p', { class: 'study-now-msg' }, msg));
    }

    // 녹음 옵션·다시 듣기
    const fields = type.fields;
    const url = recordUrls.get(st.unit);
    replaceChildren(extras,
      runnable && fields.includes('record') && recorder.supported ? h('label', { class: 'toggle' }, t('study.recordToggle'),
        h('input', { type: 'checkbox', checked: recordOn, onChange: (e) => { recordOn = e.target.checked; } })) : null,
      url ? h('button', { class: 'btn', onClick: () => { new Audio(url).play().catch(() => {}); } }, icon('play', 18), t('study.playRecording')) : null);

    // 버튼 상태
    const playing = st.phase === 'playing' || st.phase === 'waiting';
    replaceChildren(playIcon, icon(playing ? 'pause' : 'play', 26));
    playBtn.setAttribute('aria-label', t(playing ? 'player.pause' : 'player.play'));
    controls.hidden = !runnable;
    prevBtn.disabled = st.unit === 0 && st.phase !== 'done';
    nextBtn.disabled = st.phase === 'done';
    replayBtn.disabled = st.phase === 'done';
    playBtn.disabled = false;
    prevStepBtn.disabled = stepIndex === 0;
    nextStepBtn.disabled = last;
    paintCycleProgress(st.phase === 'done');
  }

  /** 순환 칸 진행 표시: "문장 u/n · 활동 k/K"와 순환 전체 막대. */
  function paintCycleProgress(cellDone) {
    if (!cyc) return;
    const K = cyc.k1 - cyc.k0 + 1;
    const pos = cyc.u * K + (stepIndex - cyc.k0) + (cellDone ? 1 : 0);
    progressFill.style.width = `${Math.round((pos / (cyc.n * K)) * 100)}%`;
    progressText.textContent = t('study.cyclePos', { m: cyc.u + 1, total: cyc.n, k: stepIndex - cyc.k0 + 1, kk: K });
    prevStepBtn.disabled = cellTarget(-1).i < 0;
  }
  /** 순환에서 다음 칸으로 넘어가는 중 표시. */
  function cellNextBox() {
    const tg = cellTarget(1);
    return h('p', { class: 'study-now-msg' }, t(tg.unit !== cyc?.u ? 'study.cycleNextSentence' : 'study.cycleNext', { name: stepName(steps[tg.i]) }));
  }

  const onKey = (e) => {
    if (document.querySelector('.sheet-scrim, .panel-scrim')) return;
    const tag = /** @type {HTMLElement} */ (e.target).tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.ctrlKey || e.metaKey || e.altKey) return;
    if (controls.hidden) return;
    if (e.key === ' ' && !(e.target instanceof HTMLButtonElement)) { e.preventDefault(); userInput(); runner.toggle(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); userInput(); runner.prev(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); userInput(); runner.next(); }
    else if (e.key === 'r' || e.key === 'R') { e.preventDefault(); userInput(); runner.replay(); }
  };
  document.addEventListener('keydown', onKey);

  replaceChildren(main, h('div', { class: 'study' },
    h('header', { class: 'study-head' },
      h('div', { class: 'appbar' },
        h('a', { class: 'icon-btn', href: listHref, dataset: { back: '' }, 'aria-label': t('study.close') }, icon('close')),
        titleEl),
      h('div', { class: 'progress' }, h('div', { class: 'track' }, progressFill), progressText)),
    stepStrip,
    h('main', { class: 'study-main' }, guideBox, textBox, evalHost, statusBox, extras),
    h('div', { class: 'study-foot' }, controls, h('div', { class: 'study-stepnav' }, prevStepBtn, nextStepBtn))));
  goStep(stepIndex, startUnit, true);
  markPackageStudied(content.package_id, contentId).catch(() => {}); // 홈 "이어하기"가 이 콘텐츠로 이어 가게

  return () => {
    clearTimeout(autoTimer);
    document.removeEventListener('keydown', onKey);
    const g = guide;
    guide = null;
    g?.cancel();
    runner.dispose();
    evalCtl?.dispose();
    recordUrls.forEach((u) => URL.revokeObjectURL(u));
    position.dispose();
  };
}
