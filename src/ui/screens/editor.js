/**
 * 암송 콘텐츠 편집(SRS-CNT-006~012, SRS-REL-008).
 * - 변경은 초안으로 자동 저장(AutoSaver), "저장"(또는 Ctrl+S)에서 검증 후 완료본으로 확정한다.
 * - 단계 순서 변경: 드래그 핸들, ▲▼ 버튼(1칸), Alt+↑/↓. 번호는 배열 위치로 즉시 다시 매긴다.
 * - 새 단계는 뷰어에서 고른 문장으로 대상을 미리 채운다(SRS-CNT-014).
 */
import { h } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { navigate, setLeaveGuard } from '../../core/router.js';
import { AutoSaver } from '../../data/index.js';
import { loadPackageText } from '../../document/index.js';
import {
  STEP_TYPES, CONTENT_LIMITS, loadEditable, saveDraft, commitComposition, listContents, newStep, addStep, moveItem,
  duplicateStep, splitStep, rangeIds, hasDuplicateName, normalizeSettings, getStepType,
} from '../../learning/index.js';
import { appBar } from '../components/shell.js';
import { icon } from '../components/icons.js';
import { openSheet, toast, confirmDialog, promptDialog } from '../components/feedback.js';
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
  if (!comp || !ctx) { main.replaceChildren(appBar({ title: t('editor.notFound'), back: '#/' })); return () => {}; }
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
  const saver = new AutoSaver(async () => { if (!committed) await saveDraft(comp, order); }, {
    onStatus: (s, info) => {
      if (s === 'pending' || s === 'saving') setStatus('editor.status.saving');
      else if (s === 'saved') setStatus('editor.status.saved', { time: fmtTime(info.at) });
      else if (s === 'error') setStatus('error.save');
    },
  });
  /** @type {Set<string>} 검증 실패로 강조할 단계 */
  let invalid = new Set();
  const changed = () => { saver.change(comp); };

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
    list.replaceChildren(...comp.steps.map((s, i) => {
      const li = h('li', {
        class: 'step' + (invalid.has(s.id) ? ' invalid' : ''), tabindex: 0, dataset: { id: s.id },
        'aria-label': t('editor.stepAria', { n: i + 1, name: stepName(s) }),
        onKeydown: (e) => {
          if (e.target !== li) return;
          if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); move(i, i + (e.key === 'ArrowUp' ? -1 : 1)); }
          else if (e.key === 'Enter') { e.preventDefault(); openStepPanel(s.id); }
        },
      },
        h('span', { class: 'drag', 'aria-hidden': 'true', title: t('editor.dragHint'), onPointerdown: (e) => startDrag(e, i) }, icon('drag', 20)),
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

  // 드래그 앤 드롭: 핸들을 누른 채 움직이면 놓을 위치를 표시하고, 놓으면 그 자리로 옮긴다.
  function startDrag(e, from) {
    e.preventDefault();
    const items = [...list.children];
    const li = /** @type {HTMLElement} */ (items[from]);
    li.classList.add('dragging');
    let to = from;
    const onMove = (ev) => {
      const y = ev.clientY;
      to = items.findIndex((el) => { const r = el.getBoundingClientRect(); return y < r.top + r.height / 2; });
      if (to === -1) to = items.length - 1;
      else if (to > from) to -= 1;
      items.forEach((el, k) => el.classList.toggle('drop-before', k === (to < from ? to : -1)));
      items.forEach((el, k) => el.classList.toggle('drop-after', k === (to > from ? to : -1)));
    };
    const onUp = () => {
      removeEventListener('pointermove', onMove);
      removeEventListener('pointerup', onUp);
      li.classList.remove('dragging');
      items.forEach((el) => el.classList.remove('drop-before', 'drop-after'));
      move(from, to);
    };
    addEventListener('pointermove', onMove);
    addEventListener('pointerup', onUp);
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
        targetBox.replaceChildren(
          h('div', { class: 'field' }, h('label', { for: 'tg-from' }, t('editor.rangeFrom')), from),
          h('div', { class: 'field' }, h('label', { for: 'tg-to' }, t('editor.rangeTo')), to));
      } else {
        targetBox.replaceChildren(h('ul', { class: 'pick-list', lang: 'en', 'aria-label': t('editor.target') }, docSentences.map((x, i) => h('li', null,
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
    const renderSummary = () => { summary.textContent = stepSummary(s, order); };
    const modeSeg = segmented(t('editor.targetMode'), [{ value: 'individual', label: t('editor.mode.individual') }, { value: 'range', label: t('editor.mode.range') }],
      s.target_mode, (v) => { s.target_mode = v; changed(); renderTarget(); renderSummary(); });

    // 조건(유형별로 의미 있는 항목만 표시)
    const st = s.settings;
    const f = type.fields;
    const num = (id, label, value, attrs, set) => h('div', { class: 'field' }, h('label', { for: id }, label),
      h('input', { id, class: 'input', type: 'number', value, ...attrs, onChange: (e) => { set(Number(e.target.value)); update(); e.target.value = String(get(id)); renderSummary(); } }));
    const get = (id) => ({ 'c-rate': s.settings.rate, 'c-gap': s.settings.gapMs, 'c-wait': s.settings.waitFactor, 'c-pass': s.settings.passRate, 'c-blank': s.settings.blanks.count, 'c-rep': s.settings.repeat })[id];
    const check = (label, value, set) => h('label', { class: 'toggle' }, label, h('input', { type: 'checkbox', checked: value, onChange: (e) => { set(e.target.checked); update(); renderSummary(); } }));
    const repInf = h('input', { type: 'checkbox', checked: st.repeat === 0 });
    const repNum = h('input', { id: 'c-rep', class: 'input', type: 'number', min: 1, max: 99, value: st.repeat || 1, disabled: st.repeat === 0,
      onChange: (e) => { s.settings.repeat = Math.max(1, Number(e.target.value)); update(); e.target.value = String(s.settings.repeat); renderSummary(); } });
    repInf.addEventListener('change', () => { repNum.disabled = repInf.checked; s.settings.repeat = repInf.checked ? 0 : Math.max(1, Number(repNum.value)); update(); renderSummary(); });
    const conds = h('div', { class: 'cond-grid' },
      f.includes('repeat') && h('div', { class: 'field' }, h('label', { for: 'c-rep' }, t('cond.repeat')), h('div', { class: 'row' }, repNum, h('label', { class: 'row small', style: 'white-space: nowrap' }, repInf, t('cond.infinite')))),
      f.includes('rate') && num('c-rate', t('cond.rate'), st.rate, { min: 0.5, max: 2, step: 0.1 }, (v) => { s.settings.rate = v; }),
      f.includes('gapMs') && num('c-gap', t('cond.gap'), st.gapMs, { min: 0, max: 3000, step: 100 }, (v) => { s.settings.gapMs = v; }),
      f.includes('waitFactor') && num('c-wait', t('cond.wait'), st.waitFactor, { min: 1, max: 3, step: 0.1 }, (v) => { s.settings.waitFactor = v; }),
      f.includes('passRate') && num('c-pass', t('cond.pass'), st.passRate, { min: 0, max: 100, step: 5 }, (v) => { s.settings.passRate = v; }),
      f.includes('blanks') && num('c-blank', t('cond.blanks'), st.blanks.count, { min: 1, max: 10 }, (v) => { s.settings.blanks.count = v; }),
      f.includes('blanks') && h('div', { class: 'field' }, h('span', { class: 'label' }, t('cond.blankLevel')),
        segmented(t('cond.blankLevel'), ['low', 'mid', 'high'].map((v) => ({ value: v, label: t(`cond.level.${v}`) })), st.blanks.difficulty, (v) => { s.settings.blanks.difficulty = v; update(); })),
      f.includes('unit') && h('div', { class: 'field wide' }, h('span', { class: 'label' }, t('cond.unit')),
        segmented(t('cond.unit'), [{ value: 'sentence', label: t('cond.unit.sentence') }, { value: 'bundle', label: t('cond.unit.bundle') }], st.unit, (v) => { s.settings.unit = v; update(); renderSummary(); })),
      f.includes('showText') && h('div', { class: 'wide' }, check(t('cond.showText'), st.showText, (v) => { s.settings.showText = v; })),
      f.includes('record') && h('div', { class: 'wide' }, check(t('cond.record'), st.record, (v) => { s.settings.record = v; })),
      f.includes('hints') && h('div', { class: 'wide' }, check(t('cond.hintFirst'), st.hints.firstWord, (v) => { s.settings.hints.firstWord = v; })),
      f.includes('hints') && h('div', { class: 'wide' }, check(t('cond.hintListen'), st.hints.listenOnce, (v) => { s.settings.hints.listenOnce = v; })));

    const close = () => { scrim.remove(); document.removeEventListener('keydown', onKey); renderSteps(s.id); if (!list.contains(document.activeElement)) /** @type {any} */ (prevFocus)?.focus?.(); };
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
        h('section', { class: 'field' }, h('h2', { class: 'section-title' }, t('editor.conditions')), conds)));
    const scrim = h('div', { class: 'panel-scrim' }, panel);
    document.body.append(scrim);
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
      const doneId = await commitComposition(comp, order);
      committed = true;
      toast(t('editor.committed'));
      navigate(`/pkg/${packageId}/edit`);
      return doneId;
    } catch (err) {
      if (err.key === 'error.cnt001') {
        const problems = err.params.problems;
        invalid = new Set(problems.filter((p) => p.stepId).map((p) => p.stepId));
        errorEl.replaceChildren(h('strong', null, t('error.cnt001')),
          h('ul', null, [...new Set(problems.map((p) => p.key))].map((k) => h('li', null, t(k)))));
        errorEl.hidden = false;
        renderSteps();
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

  const body = isQuiz
    ? [h('p', { class: 'note' }, t('editor.quizSoon'))]
    : [
      h('div', { class: 'row', style: 'align-items: baseline' },
        h('h2', { id: 'ed-steps-h', class: 'section-title', style: 'flex: 1' }, t('editor.steps'), ' ', countEl),
        h('span', { class: 'small muted' }, t('editor.stepsHint'))),
      list,
      h('button', { class: 'btn add-step', onClick: addStepSheet }, icon('plus', 20), t('editor.addStep')),
    ];

  main.replaceChildren(
    appBar({ title: t('mode.edit'), sub: statusEl, back: `#/pkg/${packageId}/edit`,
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
