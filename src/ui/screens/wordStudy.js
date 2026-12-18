/**
 * 단어 학습(SRS-WQZ-001~011): 설정 → 문제 풀이 → 결과.
 * - 설정: 레이블(합집합·교집합), 범위(전체·등록 기간·오답률 상위 n·미학습), 개수(5~200·전체), 순서, 문제 유형, 오답 재출제 횟수
 * - 풀이: 문제마다 정답 확인 즉시 정오·정답 표시, 오답은 "정답으로 인정" 가능, 오답은 말미에 다시(최대 3회)
 * - 결과: 문제 수·정답 수·정답률·오답 목록, "오답만 다시 학습"
 * 시도는 답할 때마다 word_quiz_results에 저장한다(중간에 나가도 남는다).
 */
import { h, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { getSetting, setSetting, newId } from '../../data/index.js';
import {
  listVocabulary, listLabels, listAllContexts, listUserDict, withUserSenses, selectQuizWords, buildWordQuestions, WordQuizSession, wordResultRecord,
  getLemmaOf, WQZ_LIMITS,
} from '../../words/index.js';
import { recordWordResults } from '../../learning/index.js';
import { appBar } from '../components/shell.js';
import { icon } from '../components/icons.js';
import { toast, cheer, celebrate } from '../components/feedback.js';

/** 같은 결과로 화면을 다시 그려도 축하는 한 번만. @type {WeakSet<object>} */
const celebrated = new WeakSet();
const celebrateOnce = (key) => { if (key && !celebrated.has(key)) { celebrated.add(key); setTimeout(celebrate, 0); } return null; };
import { labelChip } from '../components/vocabUi.js';
import { speakTerm } from '../components/dictPopup.js';

/** 화면 간 유지하는 설정(메모리). */
const setup = {
  labels: /** @type {string[]} */ ([]), mode: /** @type {'or'|'and'} */ ('or'),
  range: /** @type {'all'|'period'|'wrong'|'unlearned'|'due'} */ ('all'), from: '', to: '', top: 10,
  count: /** @type {number|'all'} */ (20), order: /** @type {'random'|'date'} */ ('random'),
  types: ['meaning', 'word', 'context'], meaningFormat: /** @type {'input'|'choice'} */ ('choice'),
};

/** 단어장 목록 화면의 레이블 필터를 학습 설정의 시작값으로 넘긴다. */
export function presetWordStudy(labels, mode) {
  setup.labels = [...labels];
  setup.mode = mode;
}

/** 복습 화면에서 "단어 복습": 레이블 없이 복습할 단어 전부(SRS-STA-006). */
export function presetDueWordStudy() {
  setup.labels = [];
  setup.range = 'due';
  setup.count = 'all';
}

function segmented(label, options, current, onPick) {
  const box = h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': label });
  const paint = (v) => box.querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === v)));
  box.append(...options.map((o) => h('button', { type: 'button', role: 'radio', dataset: { v: o.value }, 'aria-checked': String(o.value === current), onClick: () => { paint(o.value); onPick(o.value); } }, o.label)));
  return box;
}

/**
 * @param {HTMLElement} main
 * @returns {Promise<() => void>}
 */
export async function renderWordStudy(main) {
  const [rawItems, labels, userDict] = await Promise.all([listVocabulary(), listLabels(), listUserDict()]);
  // 즐겨찾기 단어의 내 사전 뜻을 출제·채점에 함께 쓴다(내 뜻 우선).
  const items = rawItems.map((x) => ({ ...x, vocab: withUserSenses(x.vocab, userDict) }));
  const labelIds = new Set(labels.map((l) => l.id));
  setup.labels = setup.labels.filter((id) => labelIds.has(id));
  let disposed = false;
  /** @type {WordQuizSession | null} */
  let session = null;
  let sessionId = '';
  /** 이번 세션의 응답 기록 ID(정답 인정 시 같은 레코드를 덮어쓴다). */
  let lastRecordId = '';
  /** @type {any[]} 직전 세션 출제 단어(오답만 다시) */
  let lastWords = [];
  let wrongOnly = false;

  if (!items.length) {
    replaceChildren(main, appBar({ title: t('wqz.title'), back: '#/words' }),
      h('div', { class: 'empty page' }, h('h2', null, t('wqz.noWords')), h('p', { class: 'muted' }, t('wbk.empty.body')), h('a', { class: 'btn', href: '#/words', dataset: { back: '' } }, t('wbk.title'))));
    return () => {};
  }

  // ---------- 설정 ----------
  const countEl = h('p', { class: 'small muted', role: 'status', style: 'margin: 0' });
  const pickTargets = () => selectQuizWords(items, setup);
  const refreshCount = () => {
    const n = selectQuizWords(items, { ...setup, count: 'all' }).length;
    const take = setup.count === 'all' ? n : Math.min(n, Number(setup.count));
    countEl.textContent = n ? t('wqz.targetCount', { n, take }) : t('wqz.none');
  };

  function setupView() {
    const labelBox = h('div', { class: 'stack', style: 'gap: 8px' });
    const paintLabels = () => replaceChildren(labelBox, h('div', { class: 'chip-row', role: 'group', 'aria-label': t('wqz.labels') }, labels.map((l) => h('button', {
        type: 'button', class: 'toggle-chip label-filter', 'aria-pressed': String(setup.labels.includes(l.id)), onClick: () => {
          setup.labels = setup.labels.includes(l.id) ? setup.labels.filter((x) => x !== l.id) : [...setup.labels, l.id];
          paintLabels(); refreshCount();
        } }, labelChip(l), h('span', { class: 'small muted' }, ` ${l.count}`)))),
      setup.labels.length > 1 ? segmented(t('wqz.labelMode'), [{ value: 'or', label: t('wqz.mode.or') }, { value: 'and', label: t('wqz.mode.and') }], setup.mode,
        (v) => { setup.mode = /** @type {any} */ (v); refreshCount(); }) : '',
      h('p', { class: 'small muted', style: 'margin: 0' }, setup.labels.length ? t('wqz.labelsOn', { n: setup.labels.length }) : t('wqz.allWords')));
    paintLabels();

    const rangeExtra = h('div', { class: 'cond-grid' });
    const paintRange = () => {
      if (setup.range === 'period') {
        replaceChildren(rangeExtra, h('div', { class: 'field' }, h('label', { for: 'wq-from' }, t('wqz.from')), h('input', { id: 'wq-from', class: 'input', type: 'date', value: setup.from, onChange: (e) => { setup.from = e.target.value; refreshCount(); } })),
          h('div', { class: 'field' }, h('label', { for: 'wq-to' }, t('wqz.to')), h('input', { id: 'wq-to', class: 'input', type: 'date', value: setup.to, onChange: (e) => { setup.to = e.target.value; refreshCount(); } })));
      } else if (setup.range === 'wrong') {
        replaceChildren(rangeExtra, h('div', { class: 'field' }, h('label', { for: 'wq-top' }, t('wqz.top')),
          h('input', { id: 'wq-top', class: 'input', type: 'number', min: 1, max: WQZ_LIMITS.countMax, value: setup.top, onChange: (e) => {
            setup.top = Math.max(1, Math.min(WQZ_LIMITS.countMax, Math.round(Number(e.target.value)) || 10)); e.target.value = String(setup.top); refreshCount();
          } })));
      } else replaceChildren(rangeExtra);
    };
    paintRange();

    const countInput = h('input', { id: 'wq-count', class: 'input', type: 'number', min: WQZ_LIMITS.countMin, max: WQZ_LIMITS.countMax, value: setup.count === 'all' ? 20 : setup.count,
      disabled: setup.count === 'all', onChange: (e) => {
        setup.count = Math.max(WQZ_LIMITS.countMin, Math.min(WQZ_LIMITS.countMax, Math.round(Number(e.target.value)) || 20)); e.target.value = String(setup.count); refreshCount();
      } });
    const allBox = h('input', { type: 'checkbox', checked: setup.count === 'all', onChange: (e) => {
      setup.count = e.target.checked ? 'all' : Math.max(WQZ_LIMITS.countMin, Number(countInput.value) || 20); countInput.disabled = e.target.checked; refreshCount();
    } });

    const typeBox = h('div', { class: 'chip-row', role: 'group', 'aria-label': t('wqz.types') });
    const fmtBox = h('div');
    const paintTypes = () => {
      replaceChildren(typeBox, ...['meaning', 'word', 'context'].map((k) => h('button', {
        type: 'button', class: 'toggle-chip', 'aria-pressed': String(setup.types.includes(k)), onClick: () => {
          const next = setup.types.includes(k) ? setup.types.filter((x) => x !== k) : [...setup.types, k];
          if (!next.length) { toast(t('wqz.typeRequired')); return; }
          setup.types = next; paintTypes();
        } }, setup.types.includes(k) ? '✓ ' : '', t(`wqz.type.${k}`))));
      replaceChildren(fmtBox, setup.types.includes('meaning') ? h('div', { class: 'field' }, h('span', { class: 'label' }, t('wqz.meaningFormat')),
        segmented(t('wqz.meaningFormat'), [{ value: 'input', label: t('wqz.format.input') }, { value: 'choice', label: t('wqz.format.choice') }], setup.meaningFormat,
          (v) => { setup.meaningFormat = /** @type {any} */ (v); })) : '');
    };
    paintTypes();

    const retrySel = h('select', { id: 'wq-retry', class: 'select', onChange: (e) => { setSetting('learning.wordRetry', Number(e.target.value)); } },
      [0, 1, 2, 3].map((n) => h('option', { value: n, selected: Number(getSetting('learning.wordRetry')) === n }, n ? t('wqz.retryN', { n }) : t('wqz.retryOff'))));

    refreshCount();
    return h('div', { class: 'page stack wq-setup' },
      labels.length ? h('section', { class: 'card stack' }, h('h2', { class: 'result-label' }, t('wqz.labels')), labelBox) : null,
      h('section', { class: 'card stack' },
        h('h2', { class: 'result-label' }, t('wqz.range')),
        h('select', { class: 'select', 'aria-label': t('wqz.range'), onChange: (e) => { setup.range = e.target.value; paintRange(); refreshCount(); } },
          ['all', 'due', 'period', 'wrong', 'unlearned'].map((k) => h('option', { value: k, selected: setup.range === k }, t(`wqz.range.${k}`)))),
        rangeExtra,
        h('div', { class: 'cond-grid' },
          h('div', { class: 'field' }, h('label', { for: 'wq-count' }, t('wqz.count')), h('div', { class: 'row' }, countInput,
            h('label', { class: 'row small', style: 'white-space: nowrap' }, allBox, t('wqz.countAll')))),
          h('div', { class: 'field' }, h('span', { class: 'label' }, t('wqz.order')),
            segmented(t('wqz.order'), [{ value: 'random', label: t('wqz.order.random') }, { value: 'date', label: t('wqz.order.date') }], setup.order,
              (v) => { setup.order = /** @type {any} */ (v); })))),
      h('section', { class: 'card stack' },
        h('h2', { class: 'result-label' }, t('wqz.types')), typeBox, fmtBox,
        h('div', { class: 'field' }, h('label', { for: 'wq-retry' }, t('wqz.retry')), retrySel)),
      countEl,
      h('button', { class: 'btn primary', onClick: () => start(pickTargets(), false) }, icon('play', 18), t('wqz.start')));
  }

  // ---------- 세션 ----------
  async function start(words, onlyWrong) {
    if (!words.length) { toast(t('wqz.none')); return; } // WQZ-001 ②
    const [contexts, lemmaOf] = await Promise.all([listAllContexts(), setup.types.includes('context') ? getLemmaOf() : Promise.resolve(() => [])]);
    if (disposed) return;
    const byWord = new Map();
    for (const c of contexts) { if (!byWord.has(c.vocabulary_id)) byWord.set(c.vocabulary_id, []); byWord.get(c.vocabulary_id).push(c); }
    const questions = buildWordQuestions(words, setup, { pool: items.map((x) => x.vocab), contextsOf: (id) => byWord.get(id) || [], lemmaOf, rand: Math.random });
    if (!questions.length) { toast(t('wqz.none')); return; }
    lastWords = words;
    wrongOnly = onlyWrong;
    session = new WordQuizSession(questions, { retry: Number(getSetting('learning.wordRetry')) });
    sessionId = newId();
    paint();
  }

  const body = h('main', { class: 'study-main wq-main' });
  const titleEl = h('h1');
  const progressFill = h('div');
  const progressText = h('span');
  /** 현재 문제의 마지막 응답(채점 후 표시). */
  let answered = null;

  async function submit(response) {
    if (!session || answered) return;
    if (!String(response).trim()) { toast(t('eval.typeFirst')); return; }
    answered = session.answer(response);
    lastRecordId = newId();
    recordWordResults([wordResultRecord(answered, sessionId, lastRecordId)]).catch(() => toast(t('error.save')));
    paint();
  }

  function accept() {
    const att = session.accept();
    if (att) recordWordResults([wordResultRecord(att, sessionId, lastRecordId)]).catch(() => toast(t('error.save')));
    toast(t('wqz.accepted'));
    paint();
  }

  function next() {
    answered = null;
    session.next();
    paint();
  }

  /** 문맥 문장에서 정답 구간을 빈칸으로. */
  const blanked = (s) => h('p', { class: 'study-sentences wq-sentence', lang: 'en' }, s.text.slice(0, s.start),
    h('span', { class: 'wq-blank', 'aria-label': t('wqz.blank') }, answered ? s.text.slice(s.start, s.end) : '＿＿＿＿'), s.text.slice(s.end));

  function questionView(q) {
    const listen = h('button', { class: 'icon-btn', 'aria-label': t('wqz.listen'), onClick: () => speakTerm(q.term) }, icon('volume'));
    const meaningList = h('ol', { class: 'wq-meanings' }, q.meanings.filter((m, i, a) => !a.some((x, j) => j !== i && x.length > m.length && x.includes(m))).slice(0, 5).map((m) => h('li', null, m)));
    let prompt;
    if (q.type === 'meaning') prompt = [h('p', { class: 'muted small', style: 'margin: 0' }, t('wqz.prompt.meaning')),
      h('div', { class: 'wq-term' }, h('strong', { lang: 'en' }, q.term), q.phonetic ? h('span', { class: 'muted' }, q.phonetic) : null, listen)];
    else if (q.type === 'word') prompt = [h('p', { class: 'muted small', style: 'margin: 0' }, t('wqz.prompt.word')), meaningList,
      h('div', { class: 'cue-actions' }, h('button', { class: 'btn', onClick: () => speakTerm(q.term) }, icon('volume', 18), t('wqz.hintListen')))];
    else prompt = [h('p', { class: 'muted small', style: 'margin: 0' }, t(q.sentence.source === 'context' ? 'wqz.prompt.context' : 'wqz.prompt.example')),
      blanked(q.sentence), h('p', { class: 'small muted', style: 'margin: 0' }, q.meanings[0] ? t('wqz.clueMeaning', { m: q.meanings[0] }) : '')];
    const head = h('section', { class: 'study-text eval-cue' }, ...prompt);
    if (q.format === 'choice') {
      return [head, h('div', { class: 'wq-choices', role: 'group', 'aria-label': t('wqz.choices') }, q.choices.map((c, i) => h('button', {
        class: 'wq-choice' + (answered ? (c === q.answer ? ' ok' : c === answered.response ? ' bad' : '') : ''), disabled: !!answered,
        onClick: () => submit(c) }, h('span', { class: 'chip-no' }, i + 1), c)))];
    }
    const input = h('input', { id: 'wq-input', class: 'input wq-input', type: 'text', lang: q.type === 'meaning' ? 'ko' : 'en', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
      'aria-label': t('eval.inputLabel'), placeholder: t(q.type === 'meaning' ? 'wqz.ph.meaning' : 'wqz.ph.word'), readOnly: !!answered,
      onKeydown: (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); answered ? next() : submit(input.value); } } });
    if (answered) input.value = answered.response;
    return [head, h('div', { class: 'row', style: 'gap: 8px' }, input,
      answered ? null : h('button', { class: 'btn primary', onClick: () => submit(input.value) }, t('blank.check'))),
    () => { if (!answered) input.focus(); }];
  }

  function feedback(q) {
    const a = answered;
    const nextBtn = h('button', { class: 'btn primary', onClick: next }, t(session.pos + 1 < session.queue.length ? 'quiz.next' : 'quiz.finish'), ' ›');
    return h('section', { class: 'card result-card quiz-feedback ' + (a.correct ? 'is-ok' : 'is-bad'), role: 'status' },
      h('div', { class: 'row', style: 'align-items: center; gap: 10px' },
        h('span', { class: 'fb-icon', 'aria-hidden': 'true' }, a.correct ? '✓' : '✕'),
        h('strong', { style: 'flex: 1' }, t(a.accepted ? 'wqz.acceptedMark' : a.correct ? 'quiz.correct' : 'quiz.wrong'))),
      h('p', { style: 'margin: 0' }, h('span', { class: 'small muted' }, t('quiz.answerIs'), ' '),
        h('strong', { lang: q.type === 'meaning' ? 'ko' : 'en' }, q.type === 'meaning' && q.format === 'input' ? q.meanings[0] : q.answer)),
      q.type !== 'meaning' ? h('p', { class: 'small muted', style: 'margin: 0' }, q.term, ' · ', q.meanings[0]) : null,
      !a.correct && session.current && session.queue.slice(session.pos + 1).some((x) => x.q === q) ? h('p', { class: 'small muted', style: 'margin: 0' }, t('wqz.willRetry')) : null,
      h('div', { class: 'cue-actions' },
        h('button', { class: 'btn', onClick: () => speakTerm(q.term) }, icon('volume', 18), t('wqz.listen')),
        !a.correct && q.format === 'input' ? h('button', { class: 'btn', onClick: accept }, t('wqz.accept')) : null,
        nextBtn));
  }

  function resultView() {
    const s = session.summary();
    return h('div', { class: 'eval-result' },
      h('section', { class: 'card result-card', 'aria-labelledby': 'wq-rate' },
        h('h2', { id: 'wq-rate', class: 'result-label' }, t('wqz.resultTitle')),
        h('div', { class: 'row', style: 'align-items: flex-end' },
          h('div', { class: 'rate' + (s.rate >= 80 ? ' ok' : ''), style: 'flex: 1' }, String(s.rate), h('span', null, '%')),
          h('div', { class: 'small muted', style: 'text-align: right' }, t('wqz.resultStat', { ok: s.correct, total: s.total }),
            s.retries ? [h('br'), t('wqz.retryStat', { n: s.retries, ok: s.recovered })] : null)),
        cheer(s.rate), s.rate >= 80 ? celebrateOnce(session) : null),
      s.wrong.length ? h('section', { class: 'card', 'aria-labelledby': 'wq-wrong' },
        h('h2', { id: 'wq-wrong', class: 'result-label' }, t('quiz.wrongList'), ' ', h('span', { class: 'muted' }, s.wrong.length)),
        h('ol', { class: 'wrong-list' }, s.wrong.map((q) => h('li', null,
          h('a', { href: `#/word/${q.vocabulary_id}`, lang: 'en' }, q.term), h('span', { class: 'small muted' }, q.meanings[0] || ''))))) : h('p', { class: 'note' }, t('quiz.allCorrect')),
      h('div', { class: 'row', style: 'gap: 8px; flex-wrap: wrap' },
        s.wrong.length ? h('button', { class: 'btn primary', onClick: () => start(lastWords.filter((v) => s.wrong.some((q) => q.vocabulary_id === v.id)), true) },
          t('wqz.retryWrong', { n: s.wrong.length })) : null,
        h('button', { class: 'btn', onClick: () => start(lastWords, false) }, t('study.againAll')),
        h('button', { class: 'btn', onClick: () => { session = null; paint(); } }, t('wqz.toSetup')),
        h('a', { class: 'btn', href: '#/words', dataset: { back: '' } }, t('wbk.title'))));
  }

  function paint() {
    if (disposed) return;
    if (!session) {
      replaceChildren(main, appBar({ title: t('wqz.title'), back: '#/words' }), setupView());
      return;
    }
    if (!main.querySelector('.study')) {
      replaceChildren(main, h('div', { class: 'study' },
        h('header', { class: 'study-head' },
          h('div', { class: 'appbar' }, h('button', { class: 'icon-btn', 'aria-label': t('study.close'), onClick: () => { session = null; answered = null; paint(); } }, icon('close')), titleEl),
          h('div', { class: 'progress' }, h('div', { class: 'track' }, progressFill), progressText)),
        body));
    }
    const p = session.progress();
    replaceChildren(titleEl, t('wqz.title'), h('span', { class: 'sub' }, session.done ? t('wqz.resultTitle')
      : t(`wqz.type.${session.current.q.type}`) + (wrongOnly ? ` · ${t('wqz.wrongMode')}` : '')));
    progressFill.style.width = `${Math.round(((session.done ? p.total : p.index) / p.total) * 100)}%`;
    progressText.textContent = session.done ? t('quiz.done') : p.inRetry ? t('wqz.posRetry', { m: p.index - p.main + 1, total: p.total - p.main }) : t('quiz.pos', { m: p.index + 1, total: p.main });
    if (session.done) { replaceChildren(body, resultView()); return; }
    const q = session.current.q;
    const parts = questionView(q);
    const after = parts.filter((x) => typeof x === 'function');
    replaceChildren(body, ...parts.filter((x) => x && typeof x !== 'function'), answered ? feedback(q) : null);
    after.forEach((fn) => fn());
    if (answered) body.querySelector('.quiz-feedback .btn.primary')?.focus();
  }

  paint();
  return () => { disposed = true; };
}
