/**
 * 사용자 사전 UI(SRS-DIC-009): 항목 편집 대화상자, 사전 팝업·문장 번역의 "내 사전" 표시.
 */
import { h } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { listAllCategories, categoryMap } from '../../data/index.js';
import { saveUserEntry, deleteUserEntries, USER_DICT_LIMITS, POS_KEYS } from '../../words/index.js';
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
  const meaning = h('input', { id: 'ud-meaning', class: 'input', value: e?.meaning ?? '', maxlength: USER_DICT_LIMITS.meaning, required: true, placeholder: t('udict.meaningPh') });
  const pos = h('select', { id: 'ud-pos', class: 'select' }, h('option', { value: '' }, t('udict.posNone')),
    POS_KEYS.map((p) => h('option', { value: p, selected: p === e?.pos }, t(`dict.pos.${p}`))));
  const note = h('textarea', { id: 'ud-note', class: 'textarea', maxlength: USER_DICT_LIMITS.note, style: 'min-height: 64px; font-family: var(--font-ui); font-size: 15px' }, e?.note ?? '');
  const picker = await categoryPicker(e ? e.categories : (opt.categories || []), { id: 'ud-cats' });
  let deleted = false;
  const content = h('div', { class: 'stack' },
    field('ud-term', t('udict.term'), term),
    field('ud-meaning', t('udict.meaning'), meaning, t('udict.meaningHint')),
    field('ud-pos', t('udict.pos'), pos),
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
      if (!meaning.value.trim()) { meaning.focus(); toast(t('udict.err.meaning')); return false; }
      return true;
    } });
  if (deleted) return { deleted: true };
  if (!ok) return null;
  try {
    const valid = new Set((await listAllCategories()).map((c) => c.id));
    saved = await saveUserEntry({ id: e?.id, term: term.value, meaning: meaning.value, pos: pos.value, note: note.value, categories: picker.value() }, valid);
    toast(t('udict.saved', { term: saved.term }));
    return saved;
  } catch (err) { toast(t(err.key || 'udict.err.save', err.params)); return null; }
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
        h('strong', { class: 'dict-user-mean' }, e.meaning),
        e.pos ? h('span', { class: 'small muted' }, t(`dict.pos.${e.pos}`)) : null,
        categoryChips(e.categories, map, 3) || h('span', { class: 'chip plain cat-chip' }, t('udict.allPackages')),
        e.note ? h('p', { class: 'small muted', style: 'margin: 4px 0 0' }, e.note) : null),
      h('button', { class: 'icon-btn', 'aria-label': t('udict.editN', { term: e.term }), onClick: () => onEdit(e) }, icon('edit', 18))))));
}
