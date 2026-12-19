/**
 * 사용자 사전 UI(SRS-DIC-009): 항목 편집 대화상자, 사전 팝업·문장 번역의 "내 사전" 표시.
 */
import { h, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { listAllCategories, categoryMap } from '../../data/index.js';
import { saveUserTerm, termEntries, deleteUserEntries, USER_DICT_LIMITS, entrySenses } from '../../words/index.js';
import { senseEditor } from './senseEditor.js';
import { icon } from './icons.js';
import { toast, confirmDialog } from './feedback.js';
import { openCategoryDialog, categoryChips, categoryNames } from './categoryUi.js';

/** 편집기 줄 수 한도(저장 한도는 품사 10개 × 품사마다 뜻 20개). */
const SENSE_ROWS_MAX = 30;

const field = (id, label, control, hint) => h('div', { class: 'field' }, h('label', { for: id }, label), control, hint ? h('span', { class: 'small muted' }, hint) : null);

/**
 * 한 단어(표제어)의 내 사전 뜻 만들기·고치기. 같은 표제어의 항목(카테고리 묶음)을 모두 모아 줄마다 [품사][뜻] + 적용 카테고리로 보이고,
 * 저장하면 카테고리가 같은 줄끼리 항목 하나로 다시 나눈다(saveUserTerm). 한 줄의 "은혜, 호의"는 그대로 한 줄로 보인다.
 * @param {{ entry?: any, term?: string, categories?: string[] }} [opt]
 *   entry: 고칠 항목(그 표제어의 다른 카테고리 뜻도 함께 연다). term: 새로 열 표제어(이미 뜻이 있으면 그 뜻에 새 줄을 더한다).
 *   categories: 새 줄의 기본 카테고리(보통 지금 패키지의 카테고리)
 * @returns {Promise<any | null>} 저장한 첫 항목, 삭제했으면 { deleted: true }
 */
export async function openUserEntryEditor(opt = {}) {
  const e = opt.entry || null;
  const siblings = await termEntries(e?.term ?? opt.term ?? '');
  const defaultCats = opt.categories || [];
  const first = e || siblings[0] || null;
  const term = h('input', { id: 'ud-term', class: 'input', lang: 'en', value: first?.term ?? opt.term ?? '', maxlength: USER_DICT_LIMITS.term, required: true });
  // 뜻(SRS-DIC-009 ⑤): 줄마다 [품사][뜻][지우기] + 적용 카테고리. 항목 안에서는 같은 품사 뜻이 합쳐져 있으므로 품사·카테고리마다 한 줄로 보인다.
  const rows = siblings.flatMap((x) => entrySenses(x).map((sn) => ({ pos: sn.pos, ko: sn.meanings.join(', '), cats: [...(x.categories || [])] })));
  // 사전 창 "다른 카테고리용 뜻 추가": 이미 뜻이 있으면 패키지 카테고리로 빈 줄을 하나 더 연다.
  if (!rows.length || (!e && siblings.length)) rows.push({ pos: '', ko: '', cats: [...defaultCats] });
  const catMap = categoryMap(await listAllCategories());
  const catLabel = (ids) => {
    const names = categoryNames(ids, catMap);
    return !names.length ? t('udict.allPackages') : names.length > 2 ? t('udict.catsMore', { names: names.slice(0, 2).join(', '), n: names.length - 2 }) : names.join(', ');
  };
  // 줄 아래 적용 카테고리 버튼: 누르면 카테고리 창을 겹쳐 연다.
  const rowExtra = (row, i) => {
    const btn = h('button', { type: 'button', class: 'chip-btn ud-row-cats', id: `ud-cats-${i}`, 'aria-label': t('udict.rowCatsN', { n: i + 1, cats: catLabel(row.cats) }),
      onClick: async () => {
        const r = await openCategoryDialog({ title: t('udict.rowCatsTitle', { n: i + 1 }), selected: row.cats, hint: t('udict.categoriesHint'), confirmLabel: t('common.ok') });
        if (!r) return;
        row.cats = r.ids;
        catMap.clear();
        for (const [k, v] of categoryMap(await listAllCategories())) catMap.set(k, v);
        paintBtn();
      } });
    const paintBtn = () => {
      replaceChildren(btn, icon('label', 14), catLabel(row.cats));
      btn.setAttribute('aria-label', t('udict.rowCatsN', { n: i + 1, cats: catLabel(row.cats) }));
      btn.classList.toggle('on', !!row.cats.length);
    };
    paintBtn();
    return btn;
  };
  const editor = senseEditor({ rows, allowNoPos: true, max: SENSE_ROWS_MAX, maxLength: USER_DICT_LIMITS.meaning, placeholder: t('udict.meaningPh'), idPrefix: 'ud',
    rowExtra, newRow: (last) => ({ cats: [...(last ? last.cats : defaultCats)] }) });
  const notes = [...new Set(siblings.map((x) => String(x.note || '').trim()).filter(Boolean))];
  const note = h('textarea', { id: 'ud-note', class: 'textarea', maxlength: USER_DICT_LIMITS.note, style: 'min-height: 64px; font-family: var(--font-ui); font-size: 15px' },
    notes.join('\n').slice(0, USER_DICT_LIMITS.note));
  // 문장 번역에 적용(기본 켬): 끄면 사전 창에만 보이고 문장 번역 때 원문을 바꾸지 않는다. 단어 단위(모든 카테고리 뜻에 같게).
  const translate = h('input', { id: 'ud-translate', type: 'checkbox', checked: first ? first.translate !== false : true });
  let deleted = false;
  const content = h('div', { class: 'stack' },
    field('ud-term', t('udict.term'), term),
    h('div', { class: 'field' }, h('span', { class: 'label' }, t('udict.senses')), editor.el, h('span', { class: 'small muted' }, t('udict.meaningHint'))),
    field('ud-note', t('udict.note'), note),
    h('div', { class: 'field' }, h('label', { class: 'toggle' }, t('udict.translate'), translate), h('span', { class: 'small muted' }, t('udict.translateHint'))),
    siblings.length ? h('button', { type: 'button', class: 'btn danger-text', style: 'align-self: flex-start', onClick: async () => {
      if (!(await confirmDialog({ title: t('udict.deleteTitle', { term: first.term }), body: t('udict.deleteBody'), confirmLabel: t('udict.delete'), danger: true }))) return;
      await deleteUserEntries(siblings.map((x) => x.id));
      deleted = true;
      toast(t('udict.deleted', { term: first.term }));
      // 편집 대화상자를 취소 경로로 닫는다(첫 버튼 = 취소).
      content.closest('.dialog')?.querySelector('.dialog-actions .btn')?.click();
    } }, icon('trash', 16), t('udict.delete')) : null);
  const ok = await confirmDialog({ title: t(siblings.length ? 'udict.editTitle' : 'udict.newTitle'), content, confirmLabel: t('common.save'), pinTop: true,
    onConfirm: () => {
      if (!term.value.trim()) { term.focus(); toast(t('udict.err.term')); return false; }
      if (!rows.some((r) => r.ko.trim())) { editor.focusFirstEmpty(); toast(t('udict.err.meaning')); return false; }
      return true;
    } });
  if (deleted) return { deleted: true };
  if (!ok) return null;
  try {
    const valid = new Set((await listAllCategories()).map((c) => c.id));
    const saved = await saveUserTerm({ ids: siblings.map((x) => x.id), term: term.value, rows, note: note.value, translate: translate.checked }, valid);
    toast(t('udict.saved', { term: saved[0].term }));
    return saved[0];
  } catch (err) { toast(t(err.key || 'udict.err.save', err.params)); return null; }
}

/**
 * 품사별 뜻 표시: "명사 보혜사, 변호자 / 동사 옹호하다". 품사가 하나도 없으면 뜻만.
 * @param {any} e 사용자 사전 항목
 */
export function sensesView(e) {
  const senses = entrySenses(e);
  return h('span', { class: 'ud-senses-view' }, senses.map((x) => h('span', { class: 'ud-sense-view' },
    h('span', { class: 'pos-tag', dataset: { pos: x.pos || 'other' } }, t(`dict.pos.${x.pos || 'other'}`)),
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
