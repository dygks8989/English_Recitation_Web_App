/**
 * 퀴즈 풀이(SRS-CNT-019): 문항 단위 진행, 이전/다음 문항, 정답 확인과 정답·오답 즉시 표시.
 * 완료 시 정답률·소요 시간·오답 목록과 "오답만 다시 풀기"를 보여 주고, 이력 1건 + 문항 결과를 한 트랜잭션으로 저장한다.
 * 문항 유형별 입력:
 * - 빈칸: 문장 안 입력란 + 힌트 3단계(BLK-005~008)
 * - 단어 배열·문장 순서: 섞인 칩을 탭해 순서대로 놓기(놓은 칩을 탭하면 되돌림)
 * - 받아쓰기: 문장 음성(난이도별 속도·재생 횟수 제한·단어 수 표시) 듣고 입력
 * - 다음 문장 잇기: 제시 문장 + 단서, 쓰기 입력 또는 말하기(음성 인식, 실패 시 쓰기로 대신 답하기)
 * - 뜻 맞히기: 영어 단어(발음 듣기) → 한국어 뜻 입력 또는 4지선다 / 단어 맞히기: 뜻 → 영어 입력(난이도별 단서 + 발음 듣기 힌트)
 * 경로: #/quiz/:id/:from — from = resume | restart
 */
import { h, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { setUpTarget } from '../../core/router.js';
import { getSetting, now } from '../../data/index.js';
import { getTTSProvider, getSTTProvider } from '../../audio/index.js';
import { loadPackageText, markPackageStudied } from '../../document/index.js';
import {
  loadComposition, gradeQuizItem, sentenceWords, blankTokens, blankAnswer, nextSentenceClue, ActivityClock, buildQuizHistory,
  addHistory, saveProgress, wordClue,
} from '../../learning/index.js';
import { speakTerm } from '../components/dictPopup.js';
import { icon } from '../components/icons.js';
import { toast, cheer, celebrate } from '../components/feedback.js';

/** 같은 결과로 화면을 다시 그려도 축하는 한 번만. @type {WeakSet<object>} */
const celebrated = new WeakSet();
const celebrateOnce = (key) => { if (key && !celebrated.has(key)) { celebrated.add(key); setTimeout(celebrate, 0); } return null; };
import { blankSentence } from '../components/blankSentence.js';
import { renderDiff } from './studyEval.js';
import { quizTypeLabel } from './quizEditor.js';

const mmss = (sec) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;

/**
 * @param {HTMLElement} main
 * @param {string} contentId
 * @param {string} from
 * @returns {Promise<() => void>}
 */
export async function renderQuizPlay(main, contentId, from) {
  const comp = await loadComposition(contentId);
  const ctx = comp && comp.content.status === 'done' && comp.content.content_type === 'quiz' && await loadPackageText(comp.content.package_id);
  if (!comp || !ctx) {
    replaceChildren(main, h('div', { class: 'empty page' }, h('h2', null, t('study.notFound')), h('a', { class: 'btn', href: '#/' }, t('nav.library'))));
    return () => {};
  }
  const { content } = comp;
  const listHref = `#/pkg/${ctx.pkg.id}/learn`;
  setUpTarget(listHref); // 기기 뒤로 가기 = 학습 목록으로(위로)
  const text = (id) => ctx.byId.get(id)?.text || '';
  // 삭제된 문장을 참조하는 문항은 건너뛴다(SRS-ERR-012).
  const allItems = comp.quizzes.filter((q) => q.sentence_ids.every((id) => ctx.byId.has(id)));
  const strict = !!getSetting('learning.strictWriting');
  markPackageStudied(ctx.pkg.id, contentId, 'quiz').catch(() => {});
  const prev = content.progress;
  let round = from === 'restart' ? (prev?.round || 0) + 1 : prev?.round || 1;

  // ---------- 상태 ----------
  let items = allItems;
  let retryWrong = false;
  let idx = from === 'resume' && prev && !prev.done ? Math.min(prev.quiz_index || 0, items.length - 1) : 0;
  /** @type {Map<string, { response: any, correct: boolean, rate: number | null, ms: number, hints?: any[], detail?: any }>} */
  let results = new Map();
  /** @type {Map<string, any>} 입력 중 응답(문항 이동 시 유지) */
  let drafts = new Map();
  let startedAt = now();
  const clock = new ActivityClock();
  let shownAt = Date.now();
  let finished = null;
  let tts = null;
  let stt = null;
  let disposed = false;
  /** @type {Map<string, number>} 받아쓰기 재생 횟수 */
  const plays = new Map();
  let hintMsg = '';
  let speakFallback = false;

  const activity = () => clock.mark();
  const stopAudio = () => { tts?.cancel(); tts = null; };
  async function speak(texts, rate = 1.0) {
    stopAudio();
    const provider = getTTSProvider(getSetting('voice.provider'));
    if (!provider) { toast(t('player.noEngine')); return; }
    for (const s of texts) {
      const handle = provider.speak(s, { locale: getSetting('voice.locale'), voiceId: getSetting('voice.voiceName') || undefined, rate, volume: getSetting('voice.volume') });
      tts = handle;
      try { await handle.done; } catch { /* 다음 문장 */ }
      if (tts !== handle) return;
    }
    tts = null;
  }

  const savePos = () => { saveProgress(contentId, { quiz_index: idx, done: false, round, step_id: null, step_index: 0, unit_index: 0, done_step_ids: [] }).catch(() => {}); };

  // ---------- 화면 요소 ----------
  const titleEl = h('h1');
  const progressFill = h('div');
  const progressText = h('span');
  const body = h('main', { class: 'study-main quiz-main' });
  const prevBtn = h('button', { class: 'btn ghost', onClick: () => go(idx - 1) }, '‹ ', t('quiz.prev'));
  const nextBtn = h('button', { class: 'btn ghost' }, t('quiz.next'), ' ›'); // 동작은 paint()가 정한다(다음 또는 완료)
  const foot = h('div', { class: 'study-foot' }, h('div', { class: 'study-stepnav' }, prevBtn, nextBtn));

  function go(i) {
    if (i < 0 || i >= items.length) return;
    activity();
    stopAudio();
    stt?.abort();
    stt = null;
    idx = i;
    shownAt = Date.now();
    hintMsg = '';
    speakFallback = false;
    savePos();
    paint();
  }

  /** 응답 채점·기록. */
  function check(q, response, extra = {}) {
    activity();
    stopAudio();
    const g = gradeQuizItem(q, response, text, { strict, ignoreFillers: getSetting('learning.ignoreFillers') !== false });
    results.set(q.id, { response, correct: g.correct, rate: g.rate, ms: Date.now() - shownAt, detail: g.detail, ...extra });
    paint();
    body.querySelector('.quiz-feedback')?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  }

  // ---------- 유형별 입력 ----------
  function blankView(q, res) {
    const s = text(q.sentence_ids[0]);
    const toks = blankTokens(s);
    const answers = q.payload.blanks.map((b) => blankAnswer(s, toks, b));
    const hints = [];
    const v = blankSentence({ text: s, tokens: toks, blanks: q.payload.blanks, answers, values: res ? res.response : drafts.get(q.id),
      onInput: () => { activity(); drafts.set(q.id, v.values()); }, onLast: () => submit() });
    let focus = 0;
    v.inputs.forEach((x, j) => x.addEventListener('focus', () => { focus = j; }));
    if (res) v.showResult(res.detail?.ok || []);
    const hintEl = h('p', { class: 'hint-box', role: 'status' }, hintMsg);
    const submit = () => {
      if (v.values().every((x) => !x.trim())) { toast(t('blank.typeFirst')); return; }
      check(q, v.values(), { hints });
    };
    return [h('section', { class: 'study-text' }, v.el),
      res ? null : hintEl,
      h('div', { class: 'cue-actions' },
        res ? null : h('button', { class: 'btn', onClick: () => { const m = v.hint(focus); hintMsg = m || t('blank.hintMax'); if (m) hints.push({ blank: focus, level: v.hints[focus] }); hintEl.textContent = hintMsg; v.focus(focus); } }, t('blank.hint')),
        res ? null : h('button', { class: 'btn', onClick: () => { hints.push({ level: 3 }); speak([s]); } }, icon('play', 18), t('blank.listenHint')),
        res ? null : h('button', { class: 'btn primary', onClick: submit }, t('blank.check'))),
      () => { if (!res) v.focus(0); }];
  }

  /** 단어 배열·문장 순서: 칩 놓기. */
  function orderView(q, res, labels, block) {
    const order = q.payload.order; // 칩 k = labels[order[k]]
    /** @type {number[]} */
    const placed = res ? res.response : (drafts.get(q.id) || []);
    const pool = h('div', { class: 'chip-pool' + (block ? ' block' : ''), 'aria-label': t('quiz.pool') });
    const answer = h('div', { class: 'chip-answer' + (block ? ' block' : ''), 'aria-label': t('quiz.yourOrder'), 'aria-live': 'polite' });
    const paintChips = () => {
      replaceChildren(answer, ...(placed.length ? placed.map((k, i) => h('button', {
        class: 'order-chip placed', lang: 'en', disabled: !!res, 'aria-label': t('quiz.removeChip', { n: i + 1, word: labels[order[k]] }),
        onClick: () => { activity(); placed.splice(i, 1); drafts.set(q.id, [...placed]); paintChips(); },
      }, block ? h('span', { class: 'chip-no' }, i + 1) : null, labels[order[k]])) : [h('span', { class: 'muted small' }, t(block ? 'quiz.tapSentences' : 'quiz.tapWords'))]));
      replaceChildren(pool, ...order.map((o, k) => (placed.includes(k) ? null : h('button', {
        class: 'order-chip', lang: 'en', disabled: !!res, onClick: () => { activity(); placed.push(k); drafts.set(q.id, [...placed]); paintChips(); },
      }, labels[o]))).filter(Boolean));
      checkBtn.disabled = placed.length !== order.length;
    };
    const checkBtn = h('button', { class: 'btn primary', onClick: () => check(q, [...placed]) }, t('blank.check'));
    paintChips();
    return [answer, res ? null : pool,
      h('div', { class: 'cue-actions' },
        res ? null : h('button', { class: 'btn', disabled: !placed.length, onClick: () => { placed.length = 0; drafts.delete(q.id); paintChips(); } }, t('quiz.resetOrder')),
        res ? null : checkBtn)];
  }

  function textAnswer(q, res, placeholder, onSubmit) {
    const ta = h('textarea', {
      class: 'input write-input', id: 'quiz-text', rows: 3, lang: 'en', autocomplete: 'off', autocorrect: 'off', autocapitalize: 'off', spellcheck: 'false',
      'aria-label': t('eval.inputLabel'), placeholder, readOnly: !!res,
      onInput: (e) => { activity(); drafts.set(q.id, e.target.value); },
      onKeydown: (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); onSubmit(ta.value); } },
    });
    ta.value = res ? String(res.response || '') : drafts.get(q.id) || '';
    return [ta, res ? null : h('div', { class: 'row', style: 'gap: 8px' },
      h('span', { class: 'small muted', style: 'flex: 1' }, t('eval.submitKey')),
      h('button', { class: 'btn primary', onClick: () => onSubmit(ta.value) }, t('blank.check'))),
    () => { if (!res) ta.focus(); }];
  }

  function dictationView(q, res) {
    const s = text(q.sentence_ids[0]);
    const n = plays.get(q.id) || 0;
    const limit = q.payload.playLimit || 0;
    const left = limit ? Math.max(0, limit - n) : null;
    const submit = (v) => { if (!v.trim()) { toast(t('eval.typeFirst')); return; } check(q, v); };
    return [
      h('section', { class: 'study-text eval-cue' },
        h('p', { class: 'muted', style: 'margin: 0' }, t('quiz.dictationPrompt')),
        q.payload.showCount ? h('p', { class: 'small', style: 'margin: 0' }, t('quiz.wordCount', { n: sentenceWords(s).length })) : null,
        h('div', { class: 'cue-actions' },
          h('button', { class: 'btn', disabled: !res && left === 0, onClick: () => { activity(); plays.set(q.id, n + 1); speak([s], q.payload.rate); paint(); } },
            icon('play', 18), t('quiz.listen', { rate: q.payload.rate.toFixed(1) }), left != null && !res ? ` · ${t('quiz.playsLeft', { n: left })}` : n ? ` (${n})` : ''))),
      ...textAnswer(q, res, t('eval.inputPlaceholder'), submit)];
  }

  function nextView(q, res) {
    const clue = nextSentenceClue(q, text);
    const speakMode = q.answer_mode === 'speak' && !speakFallback;
    const submit = (v) => { if (!v.trim()) { toast(t('eval.typeFirst')); return; } check(q, v); };
    const cue = h('section', { class: 'study-text eval-cue' },
      h('div', { class: 'small muted' }, t('quiz.nextPrompt')),
      h('p', { class: 'study-sentences', lang: 'en' }, text(q.sentence_ids[0])),
      clue.count != null ? h('p', { class: 'small', style: 'margin: 0' },
        clue.first ? t('quiz.clueFirst', { first: clue.first, n: clue.count }) : t('quiz.clueCount', { n: clue.count })) : h('p', { class: 'small muted', style: 'margin: 0' }, t('quiz.noClue')));
    if (!speakMode || res) return [cue, ...textAnswer(q, res, t('quiz.nextPlaceholder'), submit)];
    const provider = getSTTProvider(getSetting('learning.sttProvider'));
    const listening = !!stt;
    return [cue,
      h('section', { class: 'rec-panel' },
        h('p', { class: 'muted', style: 'margin: 0; text-align: center' }, t(listening ? 'quiz.listening' : 'quiz.speakPrompt')),
        h('div', { class: 'rec-buttons' }, h('span'),
          h('button', { class: 'rec-btn' + (listening ? ' on' : ''), 'aria-label': t(listening ? 'eval.stopRec' : 'eval.startRec'), onClick: async () => {
            activity();
            if (!provider) { toast(t('error.stt.unsupported')); speakFallback = true; paint(); return; }
            if (!stt) { stopAudio(); stt = provider.listen({ locale: getSetting('voice.locale') }); paint(); return; }
            const sess = stt;
            stt = null;
            paint();
            try {
              const r = await sess.stop();
              if (disposed) return;
              if (!r.text.trim()) { toast(t('error.stt.empty')); paint(); return; }
              check(q, r.text, { stt_confidence: r.confidence });
            } catch (err) { toast(t(err.key || 'error.stt.failed'), 5000); paint(); }
          } }, h('span', { class: 'rec-icon', 'aria-hidden': 'true' })), h('span')),
        provider?.external ? h('p', { class: 'small muted', style: 'margin: 0; text-align: center' }, t('stt.externalNote')) : null),
      h('div', { class: 'cue-actions' }, h('button', { class: 'btn', onClick: () => { stt?.abort(); stt = null; speakFallback = true; paint(); } }, t('quiz.writeInstead')))];
  }

  /** 서술형 뜻 맞히기에서 고르는 품사. */
  const MEANING_POS = ['noun', 'verb', 'adjective', 'adverb', 'preposition', 'conjunction', 'pronoun', 'interjection', 'phrase'];

  /** 뜻·단어 맞히기(SRS-WQZ-005/006과 같은 규칙). */
  function wordView(q, res) {
    const p = q.payload;
    const listen = (label) => h('button', { class: 'btn', onClick: () => { activity(); speakTerm(p.term); } }, icon('volume', 18), label);
    if (q.quiz_type === 'meaning') {
      const head = h('section', { class: 'study-text eval-cue' },
        h('p', { class: 'muted small', style: 'margin: 0' }, t('quiz.prompt.meaning')),
        h('div', { class: 'wq-term' }, h('strong', { lang: 'en' }, p.term), p.phonetic ? h('span', { class: 'muted' }, p.phonetic) : null,
          h('button', { class: 'icon-btn', 'aria-label': t('wqz.listen'), onClick: () => speakTerm(p.term) }, icon('volume'))));
      if (p.format === 'choice') {
        return [head, h('div', { class: 'wq-choices', role: 'group', 'aria-label': t('wqz.choices') }, p.choices.map((c, i) => h('button', {
          class: 'wq-choice' + (res ? (c === q.answer ? ' ok' : c === res.response ? ' bad' : '') : ''), disabled: !!res,
          onClick: () => check(q, c) }, h('span', { class: 'chip-no' }, i + 1), c)))];
      }
      return [head, ...(p.senses?.length ? meaningInput(q, res) : wordInput(q, res, 'ko'))];
    }
    const clue = wordClue(q);
    const clueText = clue.lengths ? (clue.first ? `${clue.first}… · ` : '') + clue.lengths.map((n) => t('quiz.clueLetters', { n })).join(' + ') : '';
    return [h('section', { class: 'study-text eval-cue' },
      h('p', { class: 'muted small', style: 'margin: 0' }, t('quiz.prompt.word')),
      h('ol', { class: 'wq-meanings' }, p.meanings.filter((m, i, a) => !a.some((x, j) => j !== i && x.length > m.length && x.includes(m))).slice(0, 5).map((m) => h('li', null, m))),
      clueText ? h('p', { class: 'small', style: 'margin: 0' }, t('quiz.clueWord', { clue: clueText })) : null,
      h('div', { class: 'cue-actions' }, listen(t('wqz.hintListen')))),
    ...wordInput(q, res, 'en')];
  }

  /** 서술형 뜻 맞히기: 품사 고르기 + 뜻 쓰기(품사 일치 + 뜻 유사도 90% 이상이면 정답). */
  function meaningInput(q, res) {
    const d = res ? res.response : drafts.get(q.id) || { pos: '', text: '' };
    const draft = { pos: d?.pos || '', text: typeof d === 'string' ? d : d?.text || '' };
    const save = () => drafts.set(q.id, { ...draft });
    const posRow = h('div', { class: 'chip-row pos-pick', role: 'radiogroup', 'aria-label': t('quiz.posPick') }, MEANING_POS.map((pos) => h('button', {
      type: 'button', role: 'radio', class: 'toggle-chip', 'aria-checked': String(draft.pos === pos), 'aria-pressed': String(draft.pos === pos), disabled: !!res,
      onClick: () => { activity(); draft.pos = pos; save(); posRow.querySelectorAll('button').forEach((b) => { const on = b.dataset.pos === pos; b.setAttribute('aria-checked', String(on)); b.setAttribute('aria-pressed', String(on)); }); },
      dataset: { pos } }, t(`dict.pos.${pos}`))));
    const input = h('input', { id: 'quiz-word', class: 'input wq-input', type: 'text', lang: 'ko', autocomplete: 'off', spellcheck: 'false',
      'aria-label': t('eval.inputLabel'), placeholder: t('wqz.ph.meaning'), readOnly: !!res,
      onInput: (e) => { activity(); draft.text = e.target.value; save(); },
      onKeydown: (e) => { if (e.key === 'Enter' && !e.isComposing && !res) { e.preventDefault(); submit(); } } });
    input.value = draft.text;
    const submit = () => {
      if (!draft.pos) { toast(t('quiz.posFirst')); return; }
      if (!input.value.trim()) { toast(t('eval.typeFirst')); return; }
      check(q, { pos: draft.pos, text: input.value });
    };
    return [h('p', { class: 'small muted', style: 'margin: 0' }, t('quiz.meaningRule')), posRow,
      h('div', { class: 'row', style: 'gap: 8px' }, input, res ? null : h('button', { class: 'btn primary', onClick: submit }, t('blank.check'))),
      () => { if (!res) input.focus(); }];
  }

  function wordInput(q, res, lang) {
    const input = h('input', { id: 'quiz-word', class: 'input wq-input', type: 'text', lang, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
      'aria-label': t('eval.inputLabel'), placeholder: t(lang === 'ko' ? 'wqz.ph.meaning' : 'wqz.ph.word'), readOnly: !!res,
      onInput: (e) => { activity(); drafts.set(q.id, e.target.value); },
      onKeydown: (e) => { if (e.key === 'Enter' && !e.isComposing && !res) { e.preventDefault(); submit(); } } });
    input.value = res ? String(res.response || '') : drafts.get(q.id) || '';
    const submit = () => { if (!input.value.trim()) { toast(t('eval.typeFirst')); return; } check(q, input.value); };
    return [h('div', { class: 'row', style: 'gap: 8px' }, input, res ? null : h('button', { class: 'btn primary', onClick: submit }, t('blank.check'))),
      () => { if (!res) input.focus(); }];
  }

  /** 서술형 뜻 맞히기 결과: 품사 일치 여부·가장 가까운 뜻과 유사도, 품사별 정답. */
  function meaningAnswer(q, res) {
    const d = res.detail || {};
    return h('div', { class: 'meaning-answer' },
      h('p', { class: 'small', style: 'margin: 0' }, t(d.posOk ? 'quiz.posOk' : 'quiz.posBad', { pos: t(`dict.pos.${res.response?.pos || 'other'}`) }),
        ' · ', t('quiz.meaningSim', { rate: res.rate ?? 0, best: d.best || '' })),
      h('ul', { class: 'ud-senses-view' }, q.payload.senses.map((g) => h('li', null, h('span', { class: 'pos-tag', dataset: { pos: g.pos } }, t(`dict.pos.${g.pos}`)), ' ',
        g.meanings[0]))));
  }

  /** 채점 결과(정답·오답 즉시 표시). */
  function feedback(q, res) {
    const showDiff = (q.quiz_type === 'dictation' || q.quiz_type === 'next_sentence') && res.detail?.ops;
    return h('section', { class: 'card result-card quiz-feedback ' + (res.correct ? 'is-ok' : 'is-bad'), role: 'status' },
      h('div', { class: 'row', style: 'align-items: center; gap: 10px' },
        h('span', { class: 'fb-icon', 'aria-hidden': 'true' }, res.correct ? '✓' : '✕'),
        h('strong', { style: 'flex: 1' }, t(res.correct ? 'quiz.correct' : 'quiz.wrong')),
        res.rate != null && q.quiz_type !== 'meaning' ? h('span', { class: 'small muted' }, t(q.quiz_type === 'blank' ? 'quiz.blankRate' : 'quiz.rateOf', { rate: res.rate })) : null),
      showDiff ? renderDiff(res.detail, q.answer_mode === 'speak' && !speakFallback ? 'speak' : 'write')
        : q.payload?.senses?.length && q.payload.format === 'input' ? meaningAnswer(q, res)
        : h('p', { class: 'blank-original', lang: 'en', style: 'margin: 0' }, h('span', { class: 'small muted', lang: 'ko' }, t('quiz.answerIs'), ' '), q.answer),
      h('div', { class: 'cue-actions' },
        q.payload?.vocabulary_id ? h('button', { class: 'btn', onClick: () => speakTerm(q.payload.term) }, icon('volume', 18), t('wqz.listen'))
          : h('button', { class: 'btn', onClick: () => speak(q.quiz_type === 'next_sentence' ? [text(q.sentence_ids[1])] : q.sentence_ids.map(text)) }, icon('play', 18), t('eval.original')),
        h('button', { class: 'btn', onClick: () => { results.delete(q.id); drafts.delete(q.id); shownAt = Date.now(); paint(); } }, t('quiz.retryItem')),
        h('button', { class: 'btn primary', onClick: () => (idx + 1 < items.length ? go(idx + 1) : finish()) }, t(idx + 1 < items.length ? 'quiz.next' : 'quiz.finish'), ' ›')));
  }

  // ---------- 완료(결과·이력) ----------
  async function finish() {
    stopAudio();
    clock.mark();
    const h0 = buildQuizHistory({ content, items, results, startedAt, endedAt: now(), activeSeconds: clock.activeSeconds, round, retryWrong });
    finished = h0;
    try {
      await addHistory([h0.record], h0.attempts);
      await saveProgress(contentId, { quiz_index: 0, done: true, last_score: h0.rate, round, step_id: null, step_index: 0, unit_index: 0, done_step_ids: [] });
    } catch { toast(t('error.save')); }
    paint();
  }

  function restart(list, wrongOnly) {
    items = list;
    retryWrong = wrongOnly;
    if (!wrongOnly) round++;
    results = new Map();
    drafts = new Map();
    plays.clear();
    finished = null;
    startedAt = now();
    clock.reset();
    go(0);
  }

  function resultView() {
    const f = finished;
    const wrong = items.filter((q) => f.wrongIds.includes(q.id));
    return h('div', { class: 'eval-result' },
      h('section', { class: 'card result-card', 'aria-labelledby': 'qz-rate' },
        h('h2', { id: 'qz-rate', class: 'result-label' }, t('quiz.resultTitle')),
        h('div', { class: 'row', style: 'align-items: flex-end' },
          h('div', { class: 'rate' + (f.rate >= 80 ? ' ok' : ''), style: 'flex: 1' }, String(f.rate), h('span', null, '%')),
          h('div', { class: 'small muted', style: 'text-align: right' },
            t('quiz.resultStat', { ok: f.correct, total: items.length }), h('br'), t('quiz.time', { time: mmss(f.record.active_seconds) }))),
        cheer(f.rate), f.rate >= 80 ? celebrateOnce(f.record) : null),
      wrong.length ? h('section', { class: 'card', 'aria-labelledby': 'qz-wrong' },
        h('h2', { id: 'qz-wrong', class: 'result-label' }, t('quiz.wrongList'), ' ', h('span', { class: 'muted' }, wrong.length)),
        h('ol', { class: 'wrong-list' }, wrong.map((q) => h('li', null,
          h('span', { class: 'small muted' }, t('quiz.itemNo', { n: items.indexOf(q) + 1 }), ' · ', t(`quiz.type.${q.quiz_type}`), results.has(q.id) ? '' : ` · ${t('quiz.unanswered')}`),
          h('span', { lang: 'en' }, q.answer))))) : h('p', { class: 'note' }, t('quiz.allCorrect')),
      h('div', { class: 'row', style: 'gap: 8px; flex-wrap: wrap' },
        wrong.length ? h('button', { class: 'btn primary', onClick: () => restart(wrong, true) }, t('quiz.retryWrong', { count: wrong.length })) : null,
        h('button', { class: 'btn', onClick: () => restart(allItems, false) }, t('study.againAll')),
        h('a', { class: 'btn', href: listHref, dataset: { back: '' } }, t('study.toList'))));
  }

  // ---------- 그리기 ----------
  function paint() {
    if (disposed) return;
    replaceChildren(titleEl, content.name, h('span', { class: 'sub' }, finished ? t('quiz.resultTitle') : `${quizTypeLabel(items[idx].quiz_type)} · ${t('quiz.levelOf', { level: t(`cond.level.${items[idx].difficulty}`) })}`
      + (retryWrong ? ` · ${t('quiz.wrongMode')}` : '')));
    const answered = items.filter((q) => results.has(q.id)).length;
    progressFill.style.width = `${Math.round(((finished ? items.length : answered) / items.length) * 100)}%`;
    progressText.textContent = finished ? t('quiz.done') : t('quiz.pos', { m: idx + 1, total: items.length });
    foot.hidden = !!finished;
    if (finished) { replaceChildren(body, resultView()); return; }
    const q = items[idx];
    const res = results.get(q.id);
    let parts;
    if (q.quiz_type === 'blank') parts = blankView(q, res);
    else if (q.quiz_type === 'word_order') parts = [h('p', { class: 'muted', style: 'margin: 0' }, t('quiz.wordOrderPrompt')), ...orderView(q, res, sentenceWords(text(q.sentence_ids[0])), false)];
    else if (q.quiz_type === 'sentence_order') parts = [h('p', { class: 'muted', style: 'margin: 0' }, t('quiz.sentenceOrderPrompt')), ...orderView(q, res, q.sentence_ids.map(text), true)];
    else if (q.quiz_type === 'dictation') parts = dictationView(q, res);
    else if (q.quiz_type === 'meaning' || q.quiz_type === 'word') parts = wordView(q, res);
    else parts = nextView(q, res);
    const after = parts.filter((x) => typeof x === 'function');
    replaceChildren(body, ...parts.filter((x) => x && typeof x !== 'function'), res ? feedback(q, res) : null);
    after.forEach((fn) => fn());
    prevBtn.disabled = idx === 0;
    nextBtn.disabled = false;
    replaceChildren(nextBtn, idx + 1 < items.length ? t(res ? 'quiz.next' : 'quiz.skip') : t('quiz.finish'), ' ›');
    nextBtn.onclick = () => (idx + 1 < items.length ? go(idx + 1) : finish());
  }

  if (!items.length) {
    replaceChildren(main, h('div', { class: 'empty page' }, h('h2', null, t('quiz.noItems')), h('a', { class: 'btn', href: listHref, dataset: { back: '' } }, t('study.toList'))));
    return () => {};
  }
  replaceChildren(main, h('div', { class: 'study' },
    h('header', { class: 'study-head' },
      h('div', { class: 'appbar' }, h('a', { class: 'icon-btn', href: listHref, dataset: { back: '' }, 'aria-label': t('study.close') }, icon('close')), titleEl),
      h('div', { class: 'progress' }, h('div', { class: 'track' }, progressFill), progressText)),
    body, foot));
  savePos();
  paint();

  return () => {
    disposed = true;
    stopAudio();
    stt?.abort();
  };
}
