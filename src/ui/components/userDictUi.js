/**
 * 사용자 사전 UI(SRS-DIC-009): 항목 편집 대화상자, 사전 팝업·문장 번역의 "내 사전" 표시.
 */
import { h, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { listAllCategories, categoryMap } from '../../data/index.js';
import { saveUserEntry, deleteUserEntries, USER_DICT_LIMITS, POS_KEYS, entrySenses } from '../../words/index.js';
import { icon } from './icons.js';
import { toast, confirmDialog } from './feedback.js';
import { categoryPicker, categoryChips } from './categoryUi.js';

const field = (id, label, control, hint) => h('div', { class: 'field' }, h('label', { for: id }, label), control, hint ? h('span', { class: 'small muted' }, hint) : null);

/**
 * 항목 만들기·고치기.
 * @param {{ entry?: any, term?: string, categories?: string[] }} [opt] categories: 새 항목의 기본 카테고리(보통 지금 패키지의 카테고리)
 * @returns {Promise<any | null>} 저장한 항목, 삭제했으면 { deleted: true }
 */
export async function openUserEntryEditor(opt = {}) {
  const e = opt.entry || null;
  const term = h('input', { id: 'ud-term', class: 'input', lang: 'en', value: e?.term ?? opt.term ?? '', maxlength: USER_DICT_LIMITS.term, required: true });
  // 품사별 뜻(SRS-DIC-009 ⑤): 줄마다 [품사][뜻들(쉼표로 여러 개)][지우기], "품사 추가"로 줄을 늘린다.
  const rows = (e ? entrySenses(e) : [{ pos: '', meanings: [] }]).map((x) => ({ pos: x.pos, text: x.meanings.join(', ') }));
  const sensesBox = h('div', { class: 'ud-senses', id: 'ud-senses' });
  const paintSenses = () => replaceChildren(sensesBox, ...rows.map((r, i) => h('div', { class: 'ud-sense' },
    h('select', { class: 'select', 'aria-label': t('udict.posN', { n: i + 1 }), onChange: (ev) => { r.pos = ev.currentTarget.value; } },
      h('option', { value: '' }, t('udict.posNone')), POS_KEYS.map((p) => h('option', { value: p, selected: p === r.pos }, t(`dict.pos.${p}`)))),
    h('input', { class: 'input', id: i === 0 ? 'ud-meaning' : undefined, value: r.text, maxlength: USER_DICT_LIMITS.meaning, placeholder: t('udict.meaningPh'), 'aria-label': t('udict.meaningN', { n: i + 1 }),
      onInput: (ev) => { r.text = ev.currentTarget.value; } }),
    rows.length > 1 ? h('button', { type: 'button', class: 'icon-btn', 'aria-label': t('udict.senseRemove', { n: i + 1 }), onClick: () => { rows.splice(i, 1); paintSenses(); } }, icon('close', 18)) : null)),
    rows.length < USER_DICT_LIMITS.senses ? h('button', { type: 'button', class: 'btn ghost', style: 'align-self: flex-start', onClick: () => {
      rows.push({ pos: '', text: '' }); paintSenses();
      /** @type {HTMLElement} */ (sensesBox.querySelectorAll('.ud-sense select')[rows.length - 1])?.focus();
    } }, icon('plus', 18), t('udict.senseAdd')) : null);
  paintSenses();
  const note = h('textarea', { id: 'ud-note', class: 'textarea', maxlength: USER_DICT_LIMITS.note, style: 'min-height: 64px; font-family: var(--font-ui); font-size: 15px' }, e?.note ?? '');
  const picker = await categoryPicker(e ? e.categories : (opt.categories || []), { id: 'ud-cats' });
  let deleted = false;
  const content = h('div', { class: 'stack' },
    field('ud-term', t('udict.term'), term),
    h('div', { class: 'field' }, h('span', { class: 'label' }, t('udict.senses')), sensesBox, h('span', { class: 'small muted' }, t('udict.meaningHint'))),
    field('ud-note', t('udict.note'), note),
    h('div', { class: 'field' }, h('span', { class: 'label' }, t('udict.categories')), h('span', { class: 'small muted' }, t('udict.categoriesHint')), picker.el),
    e ? h('button', { type: 'button', class: 'btn danger-text', style: 'align-self: flex-start', onClick: async () => {
      if (!(await confirmDialog({ title: t('udict.deleteTitle', { term: e.term }), body: t('udict.deleteBody'), confirmLabel: t('udict.delete'), danger: true }))) return;
      await deleteUserEntries([e.id]);
      deleted = true;
      toast(t('udict.deleted', { term: e.term }));
      // 편집 대화상자를 취소 경로로 닫는다(첫 버튼 = 취소).
      content.closest('.dialog')?.querySelector('.dialog-actions .btn')?.click();
    } }, icon('trash', 16), t('udict.delete')) : null);
  let saved = null;
  const ok = await confirmDialog({ title: t(e ? 'udict.editTitle' : 'udict.newTitle'), content, confirmLabel: t('common.save'),
    onConfirm: () => {
      if (!term.value.trim()) { term.focus(); toast(t('udict.err.term')); return false; }
      if (!rows.some((r) => r.text.trim())) { /** @type {HTMLElement} */ (sensesBox.querySelector('input'))?.focus(); toast(t('udict.err.meaning')); return false; }
      return true;
    } });
  if (deleted) return { deleted: true };
  if (!ok) return null;
  try {
    const valid = new Set((await listAllCategories()).map((c) => c.id));
    saved = await saveUserEntry({ id: e?.id, term: term.value, senses: rows.map((r) => ({ pos: r.pos, meanings: r.text })), note: note.value, categories: picker.value() }, valid);
    toast(t('udict.saved', { term: saved.term }));
    return saved;
  } catch (err) { toast(t(err.key || 'udict.err.save', err.params)); return null; }
}

/**
 * 품사별 뜻 표시: "명사 보혜사, 변호자 / 동사 옹호하다". 품사가 하나도 없으면 뜻만.
 * @param {any} e 사용자 사전 항목
 */
export function sensesView(e) {
  const senses = entrySenses(e);
  return h('span', { class: 'ud-senses-view' }, senses.map((x) => h('span', { class: 'ud-sense-view' },
    x.pos ? h('span', { class: 'pos-tag', dataset: { pos: x.pos } }, t(`dict.pos.${x.pos}`)) : null,
    h('strong', { class: 'dict-user-mean' }, x.meanings.join(', ')))));
}

/**
 * 사전 팝업의 "내 사전" 영역.
 * @param {any[]} entries 적용 순서대로
 * @param {(e: any) => void} onEdit
 * @param {string} [headTerm] 팝업 표제어. 이와 다른 형태로 등록한 항목은 그 형태를 함께 보인다.
 */
export async function userEntriesSection(entries, onEdit, headTerm) {
  if (!entries?.length) return null;
  // 표제어와 같은 형태의 뜻을 먼저, 다른 형태(justified 등)는 그 뒤에(각각 적용 순서 유지).
  if (headTerm) entries = [...entries.filter((e) => e.term === headTerm), ...entries.filter((e) => e.term !== headTerm)];
  const map = categoryMap(await listAllCategories());
  return h('section', { class: 'dict-user', 'aria-label': t('udict.title') },
    h('h3', null, icon('book', 16), t('udict.title')),
    h('ul', null, entries.map((e) => h('li', null,
      h('div', { class: 'dict-user-main' },
        // 표제어와 다른 형태로 등록한 뜻(justify 아래의 justified 등)은 그 형태를 대소문자 그대로 앞에 밝힌다.
        headTerm && e.term !== headTerm ? h('span', { class: 'dict-user-term', lang: 'en' }, e.term) : null,
        sensesView(e),
        categoryChips(e.categories, map, 3) || h('span', { class: 'chip plain cat-chip' }, t('udict.allPackages')),
        e.note ? h('p', { class: 'small muted', style: 'margin: 4px 0 0' }, e.note) : null),
      h('button', { class: 'icon-btn', 'aria-label': t('udict.editN', { term: e.term }), onClick: () => onEdit(e) }, icon('edit', 18))))));
}
