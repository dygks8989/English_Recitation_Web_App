/**
 * 레이블 관리(SRS-WBK-005~007): 목록(색·이름·설명·연결 단어 수), 만들기(최대 100개), 고치기, 삭제(연결 단어 수 확인, 단어는 유지).
 */
import { h, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { listLabels, deleteLabel, VOCAB_LIMITS } from '../../words/index.js';
import { appBar } from '../components/shell.js';
import { icon } from '../components/icons.js';
import { toast, confirmDialog } from '../components/feedback.js';
import { labelChip, openLabelEditor } from '../components/vocabUi.js';

/** @param {HTMLElement} main */
export async function renderLabels(main) {
  const rerender = () => renderLabels(main);
  const labels = await listLabels();
  const full = labels.length >= VOCAB_LIMITS.labels;

  async function create() {
    if (full) { toast(t('wbk.err.labelMax', { max: VOCAB_LIMITS.labels })); return; }
    if (await openLabelEditor()) rerender();
  }
  async function remove(l) {
    const ok = await confirmDialog({ title: t('wbk.labelDeleteTitle', { name: l.name }), body: t('wbk.labelDeleteBody', { n: l.count }), confirmLabel: t('wbk.labelDelete'), danger: true });
    if (!ok) return;
    await deleteLabel(l.id);
    toast(t('wbk.labelDeleted', { name: l.name }));
    rerender();
  }

  replaceChildren(main, appBar({ title: t('wbk.labels'), sub: t('wbk.labelCount', { n: labels.length, max: VOCAB_LIMITS.labels }), back: '#/words' }),
    h('div', { class: 'page' },
      labels.length ? h('ul', { class: 'label-list' }, labels.map((l) => h('li', { class: 'card' },
        h('div', { style: 'flex: 1; min-width: 0' }, labelChip(l), l.description ? h('p', { class: 'small muted', style: 'margin: 4px 0 0' }, l.description) : null),
        h('span', { class: 'small muted' }, t('wbk.labelWords', { n: l.count })),
        h('button', { class: 'icon-btn', 'aria-label': t('wbk.labelEditN', { name: l.name }), onClick: async () => { if (await openLabelEditor(l)) rerender(); } }, icon('edit', 20)),
        h('button', { class: 'icon-btn', 'aria-label': t('wbk.labelDeleteN', { name: l.name }), onClick: () => remove(l) }, icon('close', 20)))))
        : h('div', { class: 'empty' }, h('h2', null, t('wbk.noLabels')), h('p', { class: 'muted', style: 'margin: 0' }, t('wbk.labelsEmptyBody')))),
    h('button', { class: 'fab', onClick: create, 'aria-disabled': String(full) }, icon('plus', 20), t('wbk.labelNew')),
  );
}
