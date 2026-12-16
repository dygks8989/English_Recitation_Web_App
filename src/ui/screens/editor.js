/**
 * 암송 콘텐츠 편집(SRS-CNT-006~012, SRS-REL-008).
 * - 변경은 초안으로 자동 저장(AutoSaver), "저장"(또는 Ctrl+S)에서 검증 후 완료본으로 확정한다.
 * - 단계 순서 변경: 드래그 핸들, ▲▼ 버튼(1칸), Alt+↑/↓. 번호는 배열 위치로 즉시 다시 매긴다.
 * - 새 단계는 뷰어에서 고른 문장으로 대상을 미리 채운다(SRS-CNT-014).
 * - ⑨ 빈칸 채우기 단계는 문장별 빈칸 미리보기·직접 지정·재생성을 제공하고, 저장 전에 문제를 맞춘다(SRS-BLK-002/003/009).
 * - 퀴즈 콘텐츠는 문항 목록·자동 생성·직접 제작 화면(quizEditor.js)을 쓴다(SRS-CNT-016~018).
 */
import { h, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { goBack, setLeaveGuard, trackOverlay } from '../../core/router.js';
import { AutoSaver } from '../../data/index.js';
import { loadPackageText } from '../../document/index.js';
import {
  STEP_TYPES, CONTENT_LIMITS, loadEditable, saveDraft, commitComposition, listContents, newStep, addStep, moveItem,
  duplicateStep, splitStep, rangeIds, hasDuplicateName, normalizeSettings, getStepType, syncStepBlanks, stepBlanksFor,
} from '../../learning/index.js';
import { blankPicker } from '../components/blankPicker.js';
import { startDrag, altArrowMove } from '../components/sortable.js';
import { mountQuizEditor } from './quizEditor.js';
import { appBar } from '../components/shell.js';
import { icon } from '../components/icons.js';
import { openSheet, toast, confirmDialog, promptDialog, errMsg } from '../components/feedback.js';
import { stepName, stepSummary, typeLabel, targetLabel } from '../components/steps.js';
import { getViewerSelection } from '../selection.js';

const fmtTime = (d) => d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });

/**
 * @param {HTMLElement} main
 * @param {string} contentId
 * @returns {Promise<() => void>}
 */
export async function renderEditor(main, contentId) {
  const comp = await loadEditable(contentId);
  const ctx = comp && await loadPackageText(comp.content.package_id);
  if (!comp || !ctx) { replaceChildren(main, appBar({ title: t('editor.notFound'), back: '#/' })); return () => {}; }
  const { order, sentences: docSentences } = ctx;
  const docIds = docSentences.map((s) => s.id);
  const packageId = ctx.pkg.id;
  const others = (await listContents(packageId)).flatMap((x) => [x.content, x.draft].filter(Boolean));
  const isQuiz = comp.content.content_type === 'quiz';

  // ---------- 자동 저장 ----------
  let committed = false;
  const statusEl = h('span', { class: 'sub', role: 'status' });
  const setStatus = (key, params) => { statusEl.textContent = t(key, params); };
  setStatus(comp.content.draft_of && !others.some((o) => o.id === comp.content.id) ? 'editor.status.fromDone' : 'editor.status.draft');
  /** ⑨ 단계의 빈칸 문제를 대상·조건에 맞춘다(BLK-009). */
  const syncBlanks = () => { for (const s of comp.steps) if (s.step_type === 'fill_blank') syncStepBlanks(s, ctx.byId); };
  const saver = new AutoSaver(async () => { if (!committed) { syncBlanks(); await saveDraft(comp, order); } }, {
    onStatus: (s, info) => {
      if (s === 'pending' || s === 'saving') setStatus('editor.status.saving');
      else if (s === 'saved') setStatus('editor.status.saved', { time: fmtTime(info.at) });
      else if (s === 'error') setStatus('error.save');
    },
  });
  /** @type {Set<string>} 검증 실패로 강조할 단계 */
  let invalid = new Set();
  // 고치기 시작하면 지난 저장 실패 요약은 내린다(단계별 표시는 그 단계를 고칠 때 지워진다).
  const changed = () => { errorEl.hidden = true; saver.change(comp); };

  // ---------- 이름·설명 ----------
  const dupWarn = h('span', { class: 'small warn-text', role: 'status' });
  const checkName = () => { dupWarn.textContent = hasDuplicateName(comp.content, others) ? t('editor.dupName') : ''; };
  const nameInput = h('input', {
    id: 'ed-name', class: 'input', value: comp.content.name, maxlength: CONTENT_LIMITS.name, required: true,
    onInput: (e) => { comp.content.name = e.target.value; checkName(); changed(); },
  });
  const descInput = h('textarea', {
    id: 'ed-desc', class: 'textarea', style: 'min-height: 80px; font-family: var(--font-ui); font-size: 15px', maxlength: CONTENT_LIMITS.description,
    onInput: (e) => { comp.content.description = e.target.value; changed(); },
  });
  descInput.value = comp.content.description || '';
  checkName();

  // ---------- 단계 목록 ----------
  const countEl = h('span', { class: 'muted' });
  const list = h('ol', { class: 'steps', 'aria-labelledby': 'ed-steps-h' });
  const errorEl = h('div', { class: 'error-box', role: 'alert', hidden: true });

  function renderSteps(focusId) {
    countEl.textContent = String(comp.steps.length);
    replaceChildren(list, ...comp.steps.map((s, i) => {
      const li = h('li', {
        class: 'step' + (invalid.has(s.id) ? ' invalid' : ''), tabindex: 0, dataset: { id: s.id },
        'aria-label': t('editor.stepAria', { n: i + 1, name: stepName(s) }),
        onKeydown: (e) => {
          if (e.target !== li) return;
          if (altArrowMove(e, i, move)) return;
          if (e.key === 'Enter') { e.preventDefault(); openStepPanel(s.id); }
        },
      },
        h('span', { class: 'drag', 'aria-hidden': 'true', title: t('editor.dragHint'), onPointerdown: (e) => startDrag(e, list, i, move) }, icon('drag', 20)),
        h('span', { class: 'step-no' }, i + 1),
        h('button', { class: 'step-body', onClick: () => openStepPanel(s.id) },
          h('span', { class: 'step-name' }, stepName(s), !getStepType(s.step_type).runnable ? h('span', { class: 'chip small-chip' }, t('step.soon')) : null),
          h('span', { class: 'step-sub' }, stepSummary(s, order)),
          invalid.has(s.id) ? h('span', { class: 'step-err' }, t('editor.err.emptyStep')) : null),
        h('button', { class: 'icon-btn sm', 'aria-label': t('editor.moveUp'), disabled: i === 0, onClick: () => move(i, i - 1) }, icon('up', 18)),
        h('button', { class: 'icon-btn sm', 'aria-label': t('editor.moveDown'), disabled: i === comp.steps.length - 1, onClick: () => move(i, i + 1) }, icon('down', 18)),
        h('button', { class: 'icon-btn sm', 'aria-label': t('editor.stepMenu', { n: i + 1 }), onClick: () => stepMenu(i) }, icon('more', 20)));
      return li;
    }));
    if (focusId) /** @type {HTMLElement} */ (list.querySelector(`[data-id="${focusId}"]`))?.focus();
  }

  function move(from, to) {
    const id = comp.steps[from]?.id;
    if (moveItem(comp.steps, from, to)) { changed(); renderSteps(id); }
  }

  function stepMenu(i) {
    const s = comp.steps[i];
    openSheet({
      title: t('editor.stepTitle', { n: i + 1, name: stepName(s) }),
      items: [
        { label: t('editor.editStep'), icon: icon('edit', 20), onSelect: () => openStepPanel(s.id) },
        { label: t('editor.rename'), onSelect: async () => {
          const v = await promptDialog({ title: t('editor.rename'), label: t('editor.stepName'), value: stepName(s), maxlength: 50 });
          if (v === null) return;
          s.name = v.trim() === t(`step.${s.step_type}`) ? '' : v.trim();
          changed(); renderSteps(s.id);
        } },
        { label: t('editor.split'), disabled: s.sentence_ids.length < 2, onSelect: async () => {
          const v = await promptDialog({ title: t('editor.split'), label: t('editor.splitLabel', { count: s.sentence_ids.length }), value: '1', type: 'number', min: 1, max: CONTENT_LIMITS.splitMax });
          if (v === null) return;
          const made = splitStep(comp, i, Number(v));
          if (!made) { toast(t('editor.splitFail', { max: CONTENT_LIMITS.steps })); return; }
          toast(t('editor.splitDone', { count: made }));
          changed(); renderSteps();
        } },
        { label: t('editor.duplicateStep'), onSelect: () => {
          const copy = duplicateStep(comp, i);
          if (!copy) { toast(t('editor.err.tooManySteps')); return; }
          changed(); renderSteps(copy.id);
        } },
        { label: t('editor.deleteStep'), onSelect: async () => {
          if (!(await confirmDialog({ title: t('editor.deleteStepTitle', { n: i + 1 }), confirmLabel: t('editor.deleteStep'), danger: true }))) return;
          comp.steps.splice(i, 1);
          invalid.delete(s.id);
          changed(); renderSteps();
        } },
      ],
    });
  }

  function addStepSheet() {
    if (comp.steps.length >= CONTENT_LIMITS.steps) { toast(t('editor.err.tooManySteps')); return; }
    const pre = getViewerSelection(ctx.doc.id).filter((id) => order.has(id)).sort((a, b) => order.get(a) - order.get(b));
    openSheet({
      title: t('editor.addStep'),
      sub: t('editor.addStepSub', { n: comp.steps.length + 1 }) + (pre.length ? ' · ' + t('editor.prefill', { target: targetLabel(pre, order) }) : ''),
      items: STEP_TYPES.map((x) => ({
        group: x.group !== STEP_TYPES[x.no - 2]?.group ? t(`step.group.${x.group}`) : undefined,
        label: typeLabel(x.id) + (x.runnable ? '' : ` · ${t('step.soon')}`), desc: t(`step.desc.${x.id}`),
        onSelect: () => {
          const s = newStep(x.id, pre, pre.length > 1 && order.get(pre.at(-1)) - order.get(pre[0]) === pre.length - 1 ? 'range' : 'individual');
          addStep(comp, s);
          changed(); renderSteps(s.id);
          if (!pre.length) openStepPanel(s.id); // 대상이 비었으면 바로 지정하게 한다
        },
      })),
    });
  }

  // ---------- 단계 편집 패널(대상 문장·조건) ----------
  function openStepPanel(stepId) {
    const s = comp.steps.find((x) => x.id === stepId);
    if (!s) return;
    const type = getStepType(s.step_type);
    const prevFocus = document.activeElement;
    const update = () => { s.settings = normalizeSettings(s.step_type, s.settings); changed(); };

    // 대상 문장: 개별(체크) / 범위(시작~끝)
    const targetBox = h('div', { class: 'target-box' });
    const renderTarget = () => {
      const chosen = new Set(s.sentence_ids);
      if (s.target_mode === 'range') {
        const first = chosen.size ? Math.min(...s.sentence_ids.map((id) => order.get(id) ?? 0)) : 0;
        const last = chosen.size ? Math.max(...s.sentence_ids.map((id) => order.get(id) ?? 0)) : Math.min(2, docIds.length - 1);
        const opt = (sel) => docSentences.map((x, i) => h('option', { value: i, selected: i === sel }, `${i + 1}. ${x.text.slice(0, 40)}`));
        const from = h('select', { id: 'tg-from', class: 'select', onChange: apply }, opt(first));
        const to = h('select', { id: 'tg-to', class: 'select', onChange: apply }, opt(last));
        function apply() { s.sentence_ids = rangeIds(docIds, Number(from.value), Number(to.value)); changed(); renderSummary(); }
        if (!chosen.size) apply();
        replaceChildren(targetBox, h('div', { class: 'field' }, h('label', { for: 'tg-from' }, t('editor.rangeFrom')), from),
          h('div', { class: 'field' }, h('label', { for: 'tg-to' }, t('editor.rangeTo')), to));
      } else {
        replaceChildren(targetBox, h('ul', { class: 'pick-list', lang: 'en', 'aria-label': t('editor.target') }, docSentences.map((x, i) => h('li', null,
          h('label', { class: 'pick' },
            h('input', { type: 'checkbox', checked: chosen.has(x.id), onChange: (e) => {
              const set = new Set(s.sentence_ids);
              e.target.checked ? set.add(x.id) : set.delete(x.id);
              s.sentence_ids = docIds.filter((id) => set.has(id));
              changed(); renderSummary();
            } }),
            h('span', { class: 'pick-no' }, i + 1), h('span', null, x.text))))));
      }
    };
    const summary = h('span', { class: 'small muted' });
    const renderSummary = () => { summary.textContent = stepSummary(s, order); renderBlankPreview(); };
    const modeSeg = segmented(t('editor.targetMode'), [{ value: 'individual', label: t('editor.mode.individual') }, { value: 'range', label: t('editor.mode.range') }],
      s.target_mode, (v) => { s.target_mode = v; changed(); renderTarget(); renderSummary(); });

    // 조건(유형별로 의미 있는 항목만 표시)
    const st = s.settings;
    const f = type.fields;
    const num = (id, label, value, attrs, set) => h('div', { class: 'field' }, h('label', { for: id }, label),
      h('input', { id, class: 'input', type: 'number', value, ...attrs, onChange: (e) => { set(Number(e.target.value)); update(); e.target.value = String(get(id)); renderSummary(); } }));
    const get = (id) => ({ 'c-rate': s.settings.rate, 'c-gap': s.settings.gapMs, 'c-wait': s.settings.waitFactor, 'c-pass': s.settings.passRate, 'c-blank': s.settings.blanks.count, 'c-ratio': s.settings.blanks.ratio, 'c-span': s.settings.blanks.spanLen, 'c-rep': s.settings.repeat, 'c-urep': s.settings.unitRepeat })[id];
    const check = (label, value, set) => h('label', { class: 'toggle' }, label, h('input', { type: 'checkbox', checked: value, onChange: (e) => { set(e.target.checked); update(); renderSummary(); } }));
    const repInf = h('input', { type: 'checkbox', checked: st.repeat === 0 });
    const repNum = h('input', { id: 'c-rep', class: 'input', type: 'number', min: 1, max: 99, value: st.repeat || 1, disabled: st.repeat === 0,
      onChange: (e) => { s.settings.repeat = Math.max(1, Number(e.target.value)); update(); e.target.value = String(s.settings.repeat); renderSummary(); } });
    repInf.addEventListener('change', () => { repNum.disabled = repInf.checked; s.settings.repeat = repInf.checked ? 0 : Math.max(1, Number(repNum.value)); update(); renderSummary(); });
    // 빈칸 조건(BLK-003/004/005)과 문장별 미리보기·직접 지정(BLK-002/009)
    const blankPreview = h('div', { class: 'blank-preview' });
    const blanksChanged = () => { update(); syncStepBlanks(s, ctx.byId); renderBlankPreview(); };
    function blankConds() {
      const b = s.settings.blanks;
      const box = h('div', { class: 'wide cond-grid', style: 'padding: 0' });
      const paintConds = () => replaceChildren(box, h('div', { class: 'field wide' }, h('span', { class: 'label' }, t('cond.blankMode')),
          segmented(t('cond.blankMode'), [{ value: 'count', label: t('cond.blankMode.count') }, { value: 'ratio', label: t('cond.blankMode.ratio') }], b.mode,
            (v) => { s.settings.blanks.mode = v; blanksChanged(); paintConds(); })),
        s.settings.blanks.mode === 'count'
          ? num('c-blank', t('cond.blanks'), s.settings.blanks.count, { min: 1, max: 10 }, (v) => { s.settings.blanks.count = v; blanksChanged(); })
          : num('c-ratio', t('cond.blankRatio'), s.settings.blanks.ratio, { min: 10, max: 100, step: 10 }, (v) => { s.settings.blanks.ratio = v; blanksChanged(); }),
        ['span', 'mixed'].includes(s.settings.blanks.form)
          ? num('c-span', t('cond.blankSpan'), s.settings.blanks.spanLen, { min: 2, max: 5 }, (v) => { s.settings.blanks.spanLen = v; blanksChanged(); }) : h('div'),
        h('div', { class: 'field wide' }, h('span', { class: 'label' }, t('cond.blankForm')),
          segmented(t('cond.blankForm'), ['scatter', 'single', 'span', 'mixed'].map((v) => ({ value: v, label: t(`cond.form.${v}`) })), s.settings.blanks.form,
            (v) => { s.settings.blanks.form = v; blanksChanged(); paintConds(); })),
        h('div', { class: 'field wide' }, h('span', { class: 'label' }, t('cond.blankLevel')),
          segmented(t('cond.blankLevel'), ['low', 'mid', 'high'].map((v) => ({ value: v, label: t(`cond.level.${v}`) })), s.settings.blanks.difficulty,
            (v) => { s.settings.blanks.difficulty = v; blanksChanged(); })),
        h('div', { class: 'wide' }, check(t('cond.hideLength'), s.settings.blanks.hideLength, (v) => { s.settings.blanks.hideLength = v; })));
      paintConds();
      return box;
    }
    function renderBlankPreview() {
      if (s.step_type !== 'fill_blank') return;
      syncStepBlanks(s, ctx.byId);
      const sents = s.sentence_ids.map((id) => ctx.byId.get(id)).filter(Boolean);
      const short = sents.filter((x) => { const g = stepBlanksFor(s, x); return !s.blank_items[x.id]?.manual && g.blanks.length < (s.settings.blanks.mode === 'count' ? s.settings.blanks.count : 1); });
      replaceChildren(blankPreview, ...[
        h('div', { class: 'row', style: 'gap: 8px; align-items: baseline' },
          h('h2', { class: 'section-title', style: 'flex: 1' }, t('blank.preview')),
          h('button', { class: 'btn small-btn', onClick: () => {
            s.settings.blanks.seed = Math.floor(Math.random() * 2 ** 31);
            s.blank_items = {};
            blanksChanged();
            toast(t('blank.regenerated'));
          } }, icon('replay', 16), t('blank.regenerate'))),
        h('p', { class: 'small muted', style: 'margin: 0' }, t('blank.previewHint')),
        short.length ? h('p', { class: 'note small', role: 'status' }, t('blank.short', { count: short.length })) : null,
        sents.length ? h('ol', { class: 'blank-list' }, sents.map((x) => {
          const item = s.blank_items[x.id];
          return h('li', null,
            h('div', { class: 'small muted' }, t('step.target', { ranges: String(order.get(x.id) + 1) }), item?.manual ? ' · ' + t('blank.manual') : ''),
            blankPicker({ text: x.text, blanks: item?.blanks || [], label: x.text, onChange: (bl) => {
              s.blank_items[x.id] = { ...s.blank_items[x.id], blanks: bl, manual: true }; // 정답은 저장 전 syncStepBlanks가 다시 계산
              changed();
            } }));
        })) : h('p', { class: 'muted small' }, t('editor.noTarget'))].filter(Boolean));
    }

    const conds = h('div', { class: 'cond-grid' },
      f.includes('repeat') && h('div', { class: 'field' }, h('label', { for: 'c-rep' }, t('cond.repeat')), h('div', { class: 'row' }, repNum, h('label', { class: 'row small', style: 'white-space: nowrap' }, repInf, t('cond.infinite')))),
      f.includes('rate') && num('c-rate', t('cond.rate'), st.rate, { min: 0.5, max: 2, step: 0.1 }, (v) => { s.settings.rate = v; }),
      f.includes('gapMs') && num('c-gap', t('cond.gap'), st.gapMs, { min: 0, max: 3000, step: 100 }, (v) => { s.settings.gapMs = v; }),
      f.includes('waitFactor') && num('c-wait', t('cond.wait'), st.waitFactor, { min: 1, max: 3, step: 0.1 }, (v) => { s.settings.waitFactor = v; }),
      f.includes('passRate') && num('c-pass', t('cond.pass'), st.passRate, { min: 0, max: 100, step: 5 }, (v) => { s.settings.passRate = v; }),
      f.includes('blanks') && blankConds(),
      f.includes('unit') && h('div', { class: 'field wide' }, h('span', { class: 'label' }, t('cond.unit')),
        segmented(t('cond.unit'), [{ value: 'sentence', label: t('cond.unit.sentence') }, { value: 'bundle', label: t('cond.unit.bundle') }], st.unit, (v) => { s.settings.unit = v; update(); renderSummary(); })),
      f.includes('showText') && h('div', { class: 'wide' }, check(t(type.evaluate ? 'cond.allowPeek' : 'cond.showText'), st.showText, (v) => { s.settings.showText = v; })),
      f.includes('record') && h('div', { class: 'wide' }, check(t('cond.record'), st.record, (v) => { s.settings.record = v; })),
      f.includes('hints') && h('div', { class: 'wide' }, check(t('cond.hintFirst'), st.hints.firstWord, (v) => { s.settings.hints.firstWord = v; })),
      f.includes('hints') && h('div', { class: 'wide' }, check(t('cond.hintListen'), st.hints.listenOnce, (v) => { s.settings.hints.listenOnce = v; })),
      f.includes('hints') && h('div', { class: 'wide' }, check(t('cond.autoPlay'), st.hints.autoPlay, (v) => { s.settings.hints.autoPlay = v; })),
      f.includes('allowSkip') && h('div', { class: 'wide' }, check(t('cond.allowSkip'), st.allowSkip, (v) => { s.settings.allowSkip = v; })),
      // 단위 반복·먼저 듣기·마지막 회차 숨김·해석(SRS-CNT-009, 자동 생성 단계가 쓰는 조건)
      f.includes('unitRepeat') && num('c-urep', t('cond.unitRepeat'), st.unitRepeat, { min: 1, max: 5 }, (v) => { s.settings.unitRepeat = v; }),
      f.includes('listenFirst') && h('div', { class: 'wide' }, check(t('cond.listenFirst'), st.listenFirst, (v) => { s.settings.listenFirst = v; })),
      f.includes('hideLast') && h('div', { class: 'wide' }, check(t('cond.hideLast'), st.hideLast, (v) => { s.settings.hideLast = v; })),
      f.includes('translate') && h('div', { class: 'wide' }, check(t('cond.translate'), st.translate, (v) => { s.settings.translate = v; })),
      f.includes('chunks') && h('div', { class: 'wide' }, check(t('cond.chunks'), st.chunks, (v) => { s.settings.chunks = v; })),
      f.includes('preview') && h('div', { class: 'wide' }, check(t('cond.preview'), st.preview, (v) => { s.settings.preview = v; })));

    let untrack = () => {};
    const close = () => { if (!scrim.isConnected) return; untrack(); scrim.remove(); document.removeEventListener('keydown', onKey); renderSteps(s.id); if (!list.contains(document.activeElement)) /** @type {any} */ (prevFocus)?.focus?.({ preventScroll: true }); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    const panel = h('div', { class: 'panel', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'sp-t' },
      h('header', { class: 'appbar' },
        h('button', { class: 'icon-btn', 'aria-label': t('common.close'), onClick: close }, icon('close')),
        h('h1', { id: 'sp-t' }, t('editor.stepTitle', { n: comp.steps.indexOf(s) + 1, name: stepName(s) }), h('span', { class: 'sub' }, typeLabel(s.step_type))),
        h('button', { class: 'btn primary small-btn', onClick: close }, t('common.done'))),
      h('div', { class: 'page' },
        !type.runnable ? h('p', { class: 'note' }, t('step.soonBody')) : null,
        h('section', { class: 'field' },
          h('h2', { class: 'section-title' }, t('editor.target')), summary, modeSeg, targetBox),
        h('section', { class: 'field' }, h('h2', { class: 'section-title' }, t('editor.conditions')), conds),
        s.step_type === 'fill_blank' ? h('section', { class: 'field' }, blankPreview) : null));
    const scrim = h('div', { class: 'panel-scrim' }, panel);
    document.body.append(scrim);
    untrack = trackOverlay(close);
    document.addEventListener('keydown', onKey);
    renderTarget();
    renderSummary();
    /** @type {HTMLElement} */ (panel.querySelector('.page button, .page input, .page select'))?.focus();
  }

  // ---------- 저장(완료) ----------
  async function commit() {
    invalid = new Set();
    errorEl.hidden = true;
    try {
      await saver.flush();
      syncBlanks();
      const doneId = await commitComposition(comp, order);
      committed = true;
      toast(t('editor.committed'));
      goBack(`/pkg/${packageId}/edit`); // 저장 완료: 편집 화면을 기록에서 뺀다
      return doneId;
    } catch (err) {
      if (err.key === 'error.cnt001') {
        const problems = err.params.problems;
        invalid = new Set(problems.filter((p) => p.stepId || p.quizId).map((p) => p.stepId || p.quizId));
        replaceChildren(errorEl, h('strong', null, errMsg(t('error.cnt001'))),
          h('ul', null, [...new Map(problems.map((p) => [p.key, p])).values()].map((p) => h('li', null, t(p.key, p.params)))));
        errorEl.hidden = false;
        if (isQuiz) quizEd.render(); else renderSteps();
        (list.querySelector('.invalid') || (problems.some((p) => p.key.startsWith('editor.err.name')) ? nameInput : errorEl)).scrollIntoView?.({ block: 'center' });
        if (problems.some((p) => p.key.startsWith('editor.err.name'))) nameInput.focus();
      } else toast(err.key ? t(err.key, err.params) : t('error.save'));
    }
  }

  // ---------- 이탈 확인(SRS-CNT-011) ----------
  setLeaveGuard(async () => {
    if (committed || !saver.hasPending) return true;
    return confirmDialog({ title: t('editor.leaveTitle'), body: t('editor.leaveBody'), confirmLabel: t('editor.leave'), danger: true });
  });
  const onBeforeUnload = (e) => { if (!committed && saver.hasPending) { e.preventDefault(); e.returnValue = ''; } };
  addEventListener('beforeunload', onBeforeUnload);
  const onKey = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); commit(); }
  };
  document.addEventListener('keydown', onKey);

  const quizEd = isQuiz ? mountQuizEditor({ comp, ctx, changed, invalid: () => invalid }) : null;
  const body = isQuiz
    ? [quizEd.el]
    : [
      h('div', { class: 'row', style: 'align-items: baseline' },
        h('h2', { id: 'ed-steps-h', class: 'section-title', style: 'flex: 1' }, t('editor.steps'), ' ', countEl),
        h('span', { class: 'small muted' }, t('editor.stepsHint'))),
      list,
      h('button', { class: 'btn add-step', onClick: addStepSheet }, icon('plus', 20), t('editor.addStep')),
    ];

  replaceChildren(main, appBar({ title: t('mode.edit'), sub: statusEl, back: `#/pkg/${packageId}/edit`,
      actions: [h('a', { class: 'btn ghost small-btn', href: `#/pkg/${packageId}/learn` }, t('mode.learn'))] }),
    h('div', { class: 'page editor' },
      h('div', { class: 'field' },
        h('label', { for: 'ed-name' }, t('editor.name'), ' · ', h('span', { class: 'muted' }, t(`content.type.${comp.content.content_type}`))),
        nameInput, dupWarn),
      h('details', null, h('summary', { class: 'summary' }, t('editor.description')), h('div', { style: 'padding-top: 8px' }, descInput)),
      ...body,
      errorEl),
    h('div', { class: 'savebar' },
      h('span', { class: 'small muted' }, comp.content.draft_of ? t('editor.saveHintEdit') : t('editor.saveHint')),
      h('button', { class: 'btn primary', onClick: commit, 'aria-keyshortcuts': 'Control+S' }, t('common.save'))),
  );
  if (!isQuiz) renderSteps();

  return () => {
    document.removeEventListener('keydown', onKey);
    removeEventListener('beforeunload', onBeforeUnload);
    document.querySelector('.panel-scrim')?.remove();
    saver.dispose();
  };
}

/** 라디오 세그먼트. */
function segmented(label, options, current, onPick) {
  const box = h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': label });
  const paint = (v) => box.querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === v)));
  box.append(...options.map((o) => h('button', { type: 'button', role: 'radio', dataset: { v: o.value }, 'aria-checked': String(o.value === current), onClick: () => { paint(o.value); onPick(o.value); } }, o.label)));
  return box;
}
