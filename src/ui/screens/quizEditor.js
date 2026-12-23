/**
 * 퀴즈 콘텐츠 편집(SRS-CNT-016~018): 문항 목록, 자동 생성, 직접 제작.
 * - 목록: 번호·유형·미리보기·난이도·출처. 순서 변경은 드래그·▲▼·Alt+↑/↓(CNT-018 = CNT-006과 같은 3가지 방식).
 * - 자동 생성: 유형(복수)·출제 대상(범위)·문제 수(1~200)·난이도·빈칸 형태·응답 방식 → 미리보기에서 문항별 재생성·삭제 → 추가.
 *   대상이 부족하면 E-QIZ-001로 가능한 최대 수를 안내한다.
 * - 직접 제작·수정: 유형 → 대상 문장 → 빈칸 위치(탭 지정)·응답 방식·난이도. 콘텐츠당 500문항.
 * - 뜻·단어 맞히기는 문장 대신 단어장 단어로 낸다: 자동 생성은 레이블(합집합·교집합, 없으면 전체), 직접 제작은 단어 하나를 고른다.
 * 편집 내용은 editor.js의 자동 저장(초안)으로 저장된다.
 */
import { h, replaceChildren } from '../../core/dom.js';
import { trackOverlay } from '../../core/router.js';
import { t } from '../../core/i18n.js';
import {
  QUIZ_TYPES, QUIZ_LIMITS, QUIZ_RULES, generateQuiz, regenerateQuizItem, manualQuizItem, buildQuizItem, quizCandidates, allocate,
  moveItem, addQuizItems, sentenceWords, blankTokens, quizAnswer, seededRandom, formatRanges, quizTarget, bigGroupScopes,
} from '../../learning/index.js';
import { structure } from '../../document/index.js';
import { listVocabulary, listLabels, selectQuizWords, meaningsOf, packageWordPool } from '../../words/index.js';
import { labelChip } from '../components/vocabUi.js';
import { icon } from '../components/icons.js';
import { openSheet, toast, confirmDialog, errMsg } from '../components/feedback.js';
import { blankPicker } from '../components/blankPicker.js';
import { startDrag, altArrowMove } from '../components/sortable.js';

/** 문항 유형 이름. */
export const quizTypeLabel = (type) => `${'①②③④⑤⑥⑦'[QUIZ_TYPES.find((x) => x.id === type).no - 1]} ${t(`quiz.type.${type}`)}`;

/**
 * 문항 미리보기 한 줄.
 * @param {any} q
 * @param {Map<string, any>} byId
 * @param {Map<string, number>} order
 */
export function quizPreview(q, byId, order) {
  const text = (id) => byId.get(id)?.text || '';
  const no = (id) => (order.has(id) ? order.get(id) + 1 : '?');
  switch (q.quiz_type) {
    case 'blank': {
      const s = text(q.sentence_ids[0]);
      const toks = blankTokens(s);
      let out = '';
      let pos = 0;
      for (const b of q.payload.blanks || []) { out += s.slice(pos, toks[b.s].coreStart) + '____'; pos = toks[b.e].coreEnd; }
      return out + s.slice(pos);
    }
    case 'word_order': { const w = sentenceWords(text(q.sentence_ids[0])); return q.payload.order.map((k) => w[k]).join(' · '); }
    case 'dictation': return t('quiz.preview.dictation', { n: no(q.sentence_ids[0]), rate: q.payload.rate.toFixed(1) });
    case 'sentence_order': return t('quiz.preview.sentenceOrder', { range: formatRanges(q.sentence_ids.map((id) => order.get(id) ?? -1)), count: q.sentence_ids.length });
    case 'next_sentence': return t('quiz.preview.next', { n: no(q.sentence_ids[0]), mode: t(`quiz.mode.${q.answer_mode}`) }) + ' — ' + text(q.sentence_ids[0]);
    case 'meaning': return `${q.payload.term} → ? (${t(`wqz.format.${q.payload.format}`)})`;
    case 'word': return `${q.payload.meanings?.[0] || ''} → ?`;
    default: return '';
  }
}

/** 라디오 세그먼트. */
function segmented(label, options, current, onPick) {
  const box = h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': label });
  const paint = (v) => box.querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === v)));
  box.append(...options.map((o) => h('button', { type: 'button', role: 'radio', dataset: { v: o.value }, 'aria-checked': String(o.value === current), onClick: () => { paint(o.value); onPick(o.value); } }, o.label)));
  return box;
}

/** 전체 화면 패널. */
function openPanel({ title, sub, body, onClose, doneLabel, onDone }) {
  const prevFocus = document.activeElement;
  let untrack = () => {};
  const close = () => { if (!scrim.isConnected) return; untrack(); scrim.remove(); document.removeEventListener('keydown', onKey); onClose?.(); /** @type {any} */ (prevFocus)?.focus?.({ preventScroll: true }); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  const panel = h('div', { class: 'panel', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'qp-t' },
    h('header', { class: 'appbar' },
      h('button', { class: 'icon-btn', 'aria-label': t('common.close'), onClick: close }, icon('close')),
      h('h1', { id: 'qp-t' }, title, sub ? h('span', { class: 'sub' }, sub) : null),
      onDone ? h('button', { class: 'btn primary small-btn', onClick: () => { if (onDone() !== false) close(); } }, doneLabel || t('common.done')) : null),
    h('div', { class: 'page' }, body));
  const scrim = h('div', { class: 'panel-scrim' }, panel);
  document.body.append(scrim);
  untrack = trackOverlay(close);
  document.addEventListener('keydown', onKey);
  /** @type {HTMLElement} */ (panel.querySelector('.page button, .page input, .page select'))?.focus();
  return close;
}

/**
 * @param {{ comp: any, ctx: { sentences: any[], byId: Map<string, any>, order: Map<string, number> }, changed: () => void, invalid: () => Set<string> }} p
 * @returns {{ el: HTMLElement, render: (focusId?: string) => void }}
 */
export function mountQuizEditor(p) {
  const { comp, ctx, changed } = p;
  const { byId, order } = ctx;
  const docSentences = ctx.sentences;
  const allIds = docSentences.map((s) => s.id);
  const text = (id) => byId.get(id)?.text || '';
  /** 단어장(단어 문항용). 패널을 열 때 다시 읽는다. */
  let vocabItems = /** @type {any[]} */ ([]);
  let vocabLabels = /** @type {any[]} */ ([]);
  const loadVocab = async () => { [vocabItems, vocabLabels] = await Promise.all([listVocabulary(), listLabels()]); };
  /** 패키지 본문 단어(단어장에 없어도 출제, 난이도별로 한 번 만든다). */
  let pkgWords = /** @type {any[]} */ ([]);
  const pkgWordsBy = new Map();
  const loadPkgWords = async (difficulty) => {
    if (!pkgWordsBy.has(difficulty)) pkgWordsBy.set(difficulty, packageWordPool(docSentences.map((x) => x.text), { difficulty }).catch(() => []));
    pkgWords = await pkgWordsBy.get(difficulty);
    return pkgWords;
  };
  const pool = () => [...vocabItems.map((x) => x.vocab), ...pkgWords];
  const quizCtx = (targetIds = allIds, vocab = pool()) => ({ docSentences, targetIds, vocab, vocabPool: pool() });
  const countEl = h('span', { class: 'muted' });
  const list = h('ol', { class: 'steps', 'aria-labelledby': 'qz-h' });

  function chips(q) {
    return [
      h('span', { class: 'chip plain small-chip' }, t(`cond.level.${q.difficulty}`)),
      h('span', { class: 'chip plain small-chip' }, t(`quiz.source.${q.source}`)),
      q.answer_mode ? h('span', { class: 'chip plain small-chip' }, t(`quiz.mode.${q.answer_mode}`)) : null,
    ];
  }

  function render(focusId) {
    const invalid = p.invalid();
    countEl.textContent = `${comp.quizzes.length} / ${QUIZ_LIMITS.perContent}`;
    replaceChildren(list, ...comp.quizzes.map((q, i) => {
      const li = h('li', {
        class: 'step' + (invalid.has(q.id) ? ' invalid' : ''), tabindex: 0, dataset: { id: q.id },
        'aria-label': t('quiz.itemAria', { n: i + 1, type: t(`quiz.type.${q.quiz_type}`) }),
        onKeydown: (e) => {
          if (e.target !== li) return;
          if (altArrowMove(e, i, move)) return;
          if (e.key === 'Enter') { e.preventDefault(); editItem(q.id); }
        },
      },
        h('span', { class: 'drag', 'aria-hidden': 'true', title: t('editor.dragHint'), onPointerdown: (e) => startDrag(e, list, i, move) }, icon('drag', 20)),
        h('span', { class: 'step-no' }, i + 1),
        h('button', { class: 'step-body', onClick: () => editItem(q.id) },
          h('span', { class: 'step-name' }, quizTypeLabel(q.quiz_type), chips(q)),
          h('span', { class: 'step-sub quiz-sub', lang: 'en' }, quizPreview(q, byId, order)),
          invalid.has(q.id) ? h('span', { class: 'step-err' }, t('editor.err.emptyQuiz')) : null),
        h('button', { class: 'icon-btn sm', 'aria-label': t('editor.moveUp'), disabled: i === 0, onClick: () => move(i, i - 1) }, icon('up', 18)),
        h('button', { class: 'icon-btn sm', 'aria-label': t('editor.moveDown'), disabled: i === comp.quizzes.length - 1, onClick: () => move(i, i + 1) }, icon('down', 18)),
        h('button', { class: 'icon-btn sm', 'aria-label': t('quiz.menu', { n: i + 1 }), onClick: () => itemMenu(i) }, icon('more', 20)));
      return li;
    }));
    if (focusId) /** @type {HTMLElement} */ (list.querySelector(`[data-id="${focusId}"]`))?.focus();
  }

  function move(from, to) {
    const id = comp.quizzes[from]?.id;
    if (moveItem(comp.quizzes, from, to)) { changed(); render(id); }
  }

  function itemMenu(i) {
    const q = comp.quizzes[i];
    openSheet({
      title: t('quiz.itemTitle', { n: i + 1, type: t(`quiz.type.${q.quiz_type}`) }),
      items: [
        { label: t('quiz.edit'), icon: icon('edit', 20), onSelect: () => editItem(q.id) },
        { label: t('quiz.regenerate'), icon: icon('replay', 20), onSelect: async () => {
          if (QUIZ_TYPES.find((x) => x.id === q.quiz_type).wordBased) await loadVocab();
          comp.quizzes[i] = regenerateQuizItem(q, quizCtx(), comp.quizzes.filter((x) => x.quiz_type === q.quiz_type).map(quizTarget));
          changed(); render(q.id); toast(t('quiz.regenerated'));
        } },
        { label: t('quiz.delete'), onSelect: async () => {
          if (!(await confirmDialog({ title: t('quiz.deleteTitle', { n: i + 1 }), confirmLabel: t('quiz.delete'), danger: true }))) return;
          comp.quizzes.splice(i, 1);
          changed(); render();
        } },
      ],
    });
  }

  // ---------- 자동 생성(CNT-017) ----------
  async function openGenerate() {
    if (comp.quizzes.length >= QUIZ_LIMITS.perContent) { toast(t('quiz.limit', { max: QUIZ_LIMITS.perContent })); return; }
    await loadVocab();
    // 범위(v0.48.0 사용자 요구): 큰 묶음(자동 생성과 같은 묶음)을 골라 만든다. 고른 게 없으면 전체. "문장 범위"는 처음·끝 문장으로.
    const bigs = ctx.items ? bigGroupScopes(ctx.items, structure.chapterLabel) : [];
    const opt = { types: ['blank'], count: 10, difficulty: 'mid', blankForm: 'scatter', answerMode: 'write', from: 0, to: docSentences.length - 1,
      rangeMode: bigs.length ? 'big' : 'sentence', bigs: /** @type {string[]} */ ([]),
      labels: /** @type {string[]} */ ([]), labelMode: 'or', wordSource: vocabItems.length ? 'vocab' : 'package' };
    // 단어 출처: 단어장(레이블로 고르기) 또는 이 패키지 본문 단어
    const wordTargets = () => (opt.wordSource === 'package' ? pkgWords
      : selectQuizWords(vocabItems, { labels: opt.labels, mode: /** @type {any} */ (opt.labelMode), count: 'all', order: 'date' }));
    let pkgLoading = false;
    const ensurePkgWords = () => {
      if (opt.wordSource !== 'package' || pkgLoading) return;
      if (pkgWordsBy.has(opt.difficulty)) { pkgWordsBy.get(opt.difficulty).then((w) => { if (pkgWords !== w) { pkgWords = w; paintForm(); } }); return; }
      pkgLoading = true;
      loadPkgWords(opt.difficulty).finally(() => { pkgLoading = false; paintForm(); });
    };
    /** @type {any[]} */
    let preview = [];
    const form = h('div', { class: 'field', style: 'gap: 14px' });
    const result = h('section', { class: 'field', 'aria-live': 'polite' });
    const targets = () => {
      if (opt.rangeMode === 'big') {
        const on = opt.bigs.length ? bigs.filter((b) => opt.bigs.includes(b.id)) : bigs;
        const ids = new Set(on.flatMap((b) => b.sentenceIds));
        return allIds.filter((id) => ids.has(id));
      }
      return allIds.slice(Math.min(opt.from, opt.to), Math.max(opt.from, opt.to) + 1);
    };
    const bigName = (b) => t('eval.scopeBig', { n: b.bigIndex, name: b.label ? ` · ${b.label}` : '' });
    /** 범위 고르기: 큰 묶음 칩(여러 개) / 문장 범위(처음·끝). */
    const rangeField = (sel) => h('fieldset', { class: 'chips-field wide' },
      h('legend', { class: 'label' }, t('quiz.gen.range')),
      bigs.length ? segmented(t('quiz.gen.range'), [{ value: 'big', label: t('quiz.gen.rangeBig') }, { value: 'sentence', label: t('quiz.gen.rangeSentence') }], opt.rangeMode,
        (v) => { opt.rangeMode = v; paintForm(); }) : null,
      opt.rangeMode === 'big'
        ? [h('div', { class: 'chip-row' },
          h('button', { type: 'button', class: 'toggle-chip', 'aria-pressed': String(!opt.bigs.length), onClick: () => { opt.bigs = []; paintForm(); } }, !opt.bigs.length ? '✓ ' : '', t('eval.scopeAll')),
          bigs.map((b) => {
            const on = opt.bigs.includes(b.id);
            return h('button', { type: 'button', class: 'toggle-chip', 'aria-pressed': String(on),
              onClick: () => { opt.bigs = on ? opt.bigs.filter((x) => x !== b.id) : [...opt.bigs, b.id]; if (opt.bigs.length === bigs.length) opt.bigs = []; paintForm(); } },
            on ? '✓ ' : '', bigName(b));
          })),
        h('p', { class: 'small muted', style: 'margin: 0' }, t('quiz.gen.rangeCount', { n: targets().length }))]
        : h('div', { class: 'cond-grid' },
          h('div', { class: 'field' }, h('label', { for: 'qg-from' }, t('editor.rangeFrom')), sel('qg-from', opt.from, (v) => { opt.from = v; })),
          h('div', { class: 'field' }, h('label', { for: 'qg-to' }, t('editor.rangeTo')), sel('qg-to', opt.to, (v) => { opt.to = v; }))));

    function paintForm() {
      const sel = (id, v, on) => h('select', { id, class: 'select', onChange: (e) => { on(Number(e.target.value)); paintForm(); } },
        docSentences.map((x, i) => h('option', { value: i, selected: i === v }, `${i + 1}. ${x.text.slice(0, 40)}`)));
      const alloc = allocate(opt.count, Math.max(1, opt.types.length));
      replaceChildren(form,
        h('fieldset', { class: 'chips-field' },
          h('legend', { class: 'label' }, t('quiz.gen.types')),
          h('div', { class: 'chip-row' }, QUIZ_TYPES.map((x) => {
            const on = opt.types.includes(x.id);
            return h('button', {
              type: 'button', class: 'toggle-chip', 'aria-pressed': String(on),
              onClick: () => { opt.types = on ? opt.types.filter((y) => y !== x.id) : [...opt.types, x.id]; /* 선택 순서 = 나머지 배분 순서 */ paintForm(); },
            }, on ? '✓ ' : '', t(`quiz.type.${x.id}`));
          }))),
        opt.types.some((x) => QUIZ_TYPES.find((y) => y.id === x).wordBased) ? h('fieldset', { class: 'chips-field' },
          h('legend', { class: 'label' }, t('quiz.gen.words')),
          segmented(t('quiz.gen.words'), [{ value: 'vocab', label: t('quiz.src.vocab') }, { value: 'package', label: t('quiz.src.package') }], opt.wordSource,
            (v) => { opt.wordSource = v; paintForm(); }),
          opt.wordSource === 'package' ? h('p', { class: 'small muted', style: 'margin: 0' },
            pkgLoading ? t('quiz.src.loading') : t('quiz.src.pkgCount', { n: pkgWords.length })) : null,
          opt.wordSource === 'vocab' && vocabLabels.length ? h('div', { class: 'chip-row' }, vocabLabels.map((l) => h('button', {
            type: 'button', class: 'toggle-chip label-filter', 'aria-pressed': String(opt.labels.includes(l.id)), onClick: () => {
              opt.labels = opt.labels.includes(l.id) ? opt.labels.filter((y) => y !== l.id) : [...opt.labels, l.id]; paintForm();
            } }, labelChip(l)))) : null,
          opt.wordSource === 'vocab' && opt.labels.length > 1 ? segmented(t('wqz.labelMode'), [{ value: 'or', label: t('wqz.mode.or') }, { value: 'and', label: t('wqz.mode.and') }], opt.labelMode,
            (v) => { opt.labelMode = v; paintForm(); }) : null,
          opt.wordSource === 'package' ? null : h('p', { class: 'small muted', style: 'margin: 0' }, vocabItems.length ? t('quiz.gen.wordCount', { n: wordTargets().filter((v) => meaningsOf(v).length).length }) : t('quiz.gen.noVocab'))) : null,
        rangeField(sel),
        h('div', { class: 'cond-grid' },
          h('div', { class: 'field' }, h('label', { for: 'qg-count' }, t('quiz.gen.count')),
            h('input', { id: 'qg-count', class: 'input', type: 'number', min: 1, max: QUIZ_LIMITS.generateMax, value: opt.count,
              onChange: (e) => { opt.count = Math.max(1, Math.min(QUIZ_LIMITS.generateMax, Math.round(Number(e.target.value) || 1))); paintForm(); } })),
          h('div', { class: 'field' }, h('span', { class: 'label' }, t('quiz.level')),
            segmented(t('quiz.level'), ['low', 'mid', 'high'].map((v) => ({ value: v, label: t(`cond.level.${v}`) })), opt.difficulty, (v) => { opt.difficulty = v; paintForm(); })),
          opt.types.includes('blank') ? h('div', { class: 'field wide' }, h('span', { class: 'label' }, t('cond.blankForm')),
            segmented(t('cond.blankForm'), ['scatter', 'single', 'span', 'mixed'].map((v) => ({ value: v, label: t(`cond.form.${v}`) })), opt.blankForm, (v) => { opt.blankForm = v; })) : null,
          opt.types.includes('next_sentence') ? h('div', { class: 'field wide' }, h('span', { class: 'label' }, t('quiz.answerMode')),
            segmented(t('quiz.answerMode'), ['write', 'speak'].map((v) => ({ value: v, label: t(`quiz.mode.${v}`) })), opt.answerMode, (v) => { opt.answerMode = v; })) : null),
        h('p', { class: 'small muted', style: 'margin: 0' }, opt.types.length
          ? t('quiz.gen.alloc', { list: opt.types.map((x, i) => `${t(`quiz.type.${x}`)} ${alloc[i]}`).join(' · '), rule: ruleText(opt) })
          : t('quiz.gen.noType')),
        h('button', { class: 'btn', disabled: !opt.types.length || pkgLoading, onClick: generate }, t('quiz.gen.run', { count: opt.count })));
      if (opt.types.some((x) => QUIZ_TYPES.find((y) => y.id === x).wordBased)) ensurePkgWords();
    }

    function generate() {
      const r = generateQuiz({ ...opt }, quizCtx(targets(), wordTargets()));
      if (!r.ok) {
        replaceChildren(result, h('div', { class: 'error-box', role: 'alert' },
          h('strong', null, errMsg(t('error.qiz001'))), h('p', { style: 'margin: 4px 0' }, t('error.qiz001.body', { max: r.max })),
          r.max > 0 ? h('button', { class: 'btn', onClick: () => { opt.count = r.max; paintForm(); generate(); } }, t('quiz.gen.useMax', { max: r.max })) : null));
        preview = [];
        return;
      }
      preview = r.items;
      paintPreview();
    }

    function paintPreview() {
      const room = QUIZ_LIMITS.perContent - comp.quizzes.length;
      replaceChildren(result, 
        h('h2', { class: 'section-title' }, t('quiz.gen.result'), ' ', h('span', { class: 'muted' }, t('quiz.gen.resultSub', { count: preview.length }))),
        h('ul', { class: 'gen-list' }, preview.map((q, i) => h('li', { class: 'gen-item' },
          h('span', { class: 'chip' }, t(`quiz.type.${q.quiz_type}`)),
          h('span', { class: 'gen-text', lang: 'en' }, quizPreview(q, byId, order)),
          h('button', { class: 'icon-btn sm', 'aria-label': t('quiz.regenerateN', { n: i + 1 }), onClick: () => {
            preview[i] = regenerateQuizItem(q, quizCtx(targets(), wordTargets()), preview.filter((x) => x.quiz_type === q.quiz_type).map(quizTarget));
            paintPreview();
          } }, icon('replay', 18)),
          h('button', { class: 'icon-btn sm', 'aria-label': t('quiz.deleteN', { n: i + 1 }), onClick: () => { preview.splice(i, 1); paintPreview(); } }, icon('close', 18))))),
        preview.length > room ? h('p', { class: 'note small' }, t('quiz.limitPart', { max: QUIZ_LIMITS.perContent, room })) : null,
        h('button', { class: 'btn primary', disabled: !preview.length, onClick: () => {
          const n = addQuizItems(comp, preview);
          changed(); render(); closePanel(); toast(t('quiz.added', { count: n }));
        } }, t('quiz.gen.add', { count: Math.min(preview.length, room) })));
    }

    paintForm();
    const closePanel = openPanel({ title: t('quiz.gen.title'), sub: t('quiz.gen.sub'), body: [form, result] });
  }

  // ---------- 직접 제작·수정(CNT-018) ----------
  async function addManual() {
    if (comp.quizzes.length >= QUIZ_LIMITS.perContent) { toast(t('quiz.limit', { max: QUIZ_LIMITS.perContent })); return; }
    await loadVocab();
    openSheet({
      title: t('quiz.manual'),
      items: QUIZ_TYPES.map((x) => ({
        label: quizTypeLabel(x.id), desc: t(`quiz.desc.${x.id}`),
        onSelect: () => {
          if (x.wordBased) {
            const v = pool().find((y) => meaningsOf(y).length);
            if (!v) { toast(t('quiz.gen.noVocab')); return; }
            itemPanel(manualQuizItem(x.id, [`vocab:${v.id}`], quizCtx(), { difficulty: 'mid' }), true);
            return;
          }
          const cands = quizCandidates(x.id, 'low', quizCtx(), { blankForm: 'single' });
          const first = x.id === 'next_sentence' ? quizCandidates('next_sentence', 'mid', quizCtx())[0]
            : x.id === 'sentence_order' ? allIds.slice(0, Math.min(3, allIds.length)) : cands[0] || [allIds[0]];
          if (!first || !first.length || (x.id === 'sentence_order' && first.length < 2)) { toast(t('error.qiz001.body', { max: 0 })); return; }
          const item = manualQuizItem(x.id, first, quizCtx(), { difficulty: 'mid' });
          if (x.id === 'blank') item.payload.blanks = [];
          itemPanel(item, true);
        },
      })),
    });
  }

  async function editItem(id) {
    const q = comp.quizzes.find((x) => x.id === id);
    if (!q) return;
    if (QUIZ_TYPES.find((x) => x.id === q.quiz_type).wordBased) await loadVocab();
    itemPanel(structuredClone(q), false);
  }

  /**
   * 문항 편집 패널.
   * @param {any} item 편집 사본
   * @param {boolean} isNew
   */
  function itemPanel(item, isNew) {
    const body = h('div', { class: 'field', style: 'gap: 16px' });
    const wordType = QUIZ_TYPES.find((x) => x.id === item.quiz_type).wordBased;
    const rebuild = (ids, extra = {}) => {
      const keep = { id: item.id, source: item.source, source_quiz_id: item.source_quiz_id };
      if (wordType && !pool().some((v) => `vocab:${v.id}` === ids[0])) return; // 단어장에서 지운 단어: 복사해 둔 내용 유지
      const next = buildQuizItem(item.quiz_type, ids, item.difficulty, quizCtx(), seededRandom(Date.now()), { blankForm: item.payload.form, answerMode: item.answer_mode, source: item.source, ...extra });
      Object.assign(item, next, keep);
      if (item.quiz_type === 'blank' && item.source === 'manual') item.payload.blanks = [];
    };
    const sentenceSelect = (id, value, ids, on) => h('select', { id, class: 'select', onChange: (e) => { on(e.target.value); paint(); } },
      ids.map((sid) => h('option', { value: sid, selected: sid === value }, `${order.get(sid) + 1}. ${text(sid).slice(0, 48)}`)));

    function paint() {
      const type = item.quiz_type;
      const nextCands = type === 'next_sentence' ? quizCandidates('next_sentence', 'mid', quizCtx()).map((x) => x[0]) : [];
      replaceChildren(body, 
        h('div', { class: 'field' }, h('span', { class: 'label' }, t('quiz.level')),
          segmented(t('quiz.level'), ['low', 'mid', 'high'].map((v) => ({ value: v, label: t(`cond.level.${v}`) })), item.difficulty, (v) => {
            item.difficulty = v;
            if (type === 'dictation') item.payload = { ...QUIZ_RULES.dictation[v] };
            if (type === 'next_sentence') item.payload = { clue: QUIZ_RULES.next_sentence[v] };
            if (wordType) { rebuild(quizTarget(item), { meaningFormat: item.payload.format }); paint(); }
          })),
        wordType ? h('div', { class: 'field' }, h('label', { for: 'qi-v' }, t('quiz.targetWord')),
          h('select', { id: 'qi-v', class: 'select', onChange: (e) => { rebuild([`vocab:${e.target.value}`], { meaningFormat: item.payload.format }); paint(); } },
            pool().some((v) => v.id === item.payload.vocabulary_id) ? null : h('option', { value: item.payload.vocabulary_id, selected: true }, `${item.payload.term} (${t('quiz.wordRemoved')})`),
            pool().filter((v) => meaningsOf(v).length).map((v) => h('option', { value: v.id, selected: v.id === item.payload.vocabulary_id }, `${v.display} — ${meaningsOf(v)[0]}`)))) : null,
        type === 'meaning' ? h('div', { class: 'field' }, h('span', { class: 'label' }, t('wqz.meaningFormat')),
          segmented(t('wqz.meaningFormat'), ['input', 'choice'].map((v) => ({ value: v, label: t(`wqz.format.${v}`) })), item.payload.format, (v) => {
            rebuild(quizTarget(item), { meaningFormat: v });
            if (v === 'choice' && item.payload.format !== 'choice') toast(t('quiz.choiceShort'));
            paint();
          })) : null,
        wordType ? null : type === 'sentence_order'
          ? h('div', { class: 'cond-grid' },
            h('div', { class: 'field' }, h('label', { for: 'qi-from' }, t('editor.rangeFrom')),
              sentenceSelect('qi-from', item.sentence_ids[0], allIds.slice(0, -1), (sid) => {
                const a = order.get(sid);
                rebuild(allIds.slice(a, Math.min(allIds.length, a + Math.max(2, item.sentence_ids.length))));
              })),
            h('div', { class: 'field' }, h('label', { for: 'qi-n' }, t('quiz.orderCount')),
              h('input', { id: 'qi-n', class: 'input', type: 'number', min: 2, max: 10, value: item.sentence_ids.length, onChange: (e) => {
                const a = order.get(item.sentence_ids[0]);
                const n = Math.max(2, Math.min(10, Number(e.target.value) || 2));
                rebuild(allIds.slice(a, Math.min(allIds.length, a + n)));
                paint();
              } })))
          : h('div', { class: 'field' }, h('label', { for: 'qi-s' }, t(type === 'next_sentence' ? 'quiz.promptSentence' : 'quiz.targetSentence')),
            sentenceSelect('qi-s', item.sentence_ids[0], type === 'next_sentence' ? nextCands : allIds, (sid) => {
              rebuild(type === 'next_sentence' ? [sid, allIds[order.get(sid) + 1]] : [sid]);
            })),
        type === 'next_sentence' ? h('div', { class: 'field' }, h('span', { class: 'label' }, t('quiz.answerMode')),
          segmented(t('quiz.answerMode'), ['write', 'speak'].map((v) => ({ value: v, label: t(`quiz.mode.${v}`) })), item.answer_mode, (v) => { item.answer_mode = v; })) : null,
        type === 'blank' ? h('div', { class: 'field' }, h('span', { class: 'label' }, t('blank.preview')),
          blankPicker({ text: text(item.sentence_ids[0]), blanks: item.payload.blanks || [], onChange: (bl) => { item.payload.blanks = bl; item.source = 'manual'; } })) : null,
        type === 'word_order' || type === 'sentence_order' ? h('div', { class: 'field' },
          h('span', { class: 'label' }, t('quiz.shuffled')),
          h('p', { class: 'small', lang: 'en', style: 'margin: 0' }, quizPreview(item, byId, order)),
          h('button', { class: 'btn small-btn', onClick: () => { rebuild(item.sentence_ids); paint(); } }, icon('replay', 16), t('quiz.reshuffle'))) : null,
        h('div', { class: 'field' }, h('span', { class: 'label' }, t('quiz.answer')), h('p', { class: 'small', lang: 'en', style: 'margin: 0' }, quizAnswer(item, text) || '—')));
    }

    paint();
    openPanel({
      title: quizTypeLabel(item.quiz_type), sub: isNew ? t('quiz.manual') : t('quiz.edit'), body,
      doneLabel: isNew ? t('quiz.addOne') : t('common.done'),
      onDone: () => {
        if (item.quiz_type === 'blank' && !item.payload.blanks?.length) { toast(t('blank.needOne')); return false; }
        item.answer = quizAnswer(item, text);
        if (isNew) {
          if (!addQuizItems(comp, [item])) { toast(t('quiz.limit', { max: QUIZ_LIMITS.perContent })); return false; }
        } else {
          const i = comp.quizzes.findIndex((x) => x.id === item.id);
          if (i >= 0) comp.quizzes[i] = item;
        }
        changed(); render(item.id);
        return true;
      },
    });
  }

  const el = h('div', { class: 'field', style: 'gap: 12px' },
    h('div', { class: 'row', style: 'align-items: baseline' },
      h('h2', { id: 'qz-h', class: 'section-title', style: 'flex: 1' }, t('quiz.items'), ' ', countEl),
      h('span', { class: 'small muted' }, t('editor.stepsHint'))),
    list,
    h('div', { class: 'row', style: 'gap: 8px' },
      h('button', { class: 'btn primary add-step', style: 'flex: 1', onClick: openGenerate }, icon('plus', 20), t('quiz.gen.title')),
      h('button', { class: 'btn add-step', style: 'flex: 1', onClick: addManual }, icon('edit', 20), t('quiz.manual'))));
  render();
  return { el, render };
}

/** 난이도 규칙 요약(CNT-017). */
function ruleText(opt) {
  const d = opt.difficulty;
  const parts = [];
  if (opt.types.includes('blank')) parts.push(t('quiz.rule.blank', { n: QUIZ_RULES.blankCount[d] }));
  if (opt.types.includes('word_order')) parts.push(t(`quiz.rule.wordOrder.${d}`));
  if (opt.types.includes('dictation')) parts.push(t(`quiz.rule.dictation.${d}`));
  if (opt.types.includes('sentence_order')) parts.push(t('quiz.rule.sentenceOrder', { n: QUIZ_RULES.sentence_order[d] }));
  if (opt.types.includes('next_sentence')) parts.push(t(`quiz.rule.next.${d}`));
  if (opt.types.includes('meaning')) parts.push(t(`quiz.rule.meaning.${d}`));
  if (opt.types.includes('word')) parts.push(t(`quiz.rule.word.${d}`));
  return `${t(`cond.level.${d}`)} = ${parts.join(' / ')}`;
}
