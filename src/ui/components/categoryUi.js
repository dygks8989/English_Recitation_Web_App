/**
 * 카테고리 선택 UI(SRS-PKG-015, DIC-009): 학문·종교·직무 기본 카테고리와 사용자 정의 카테고리를 칩으로 여러 개 고른다.
 * 묶음은 접을 수 있고(고른 것이 있는 묶음은 펼침), 사용자 정의 묶음에서 새 카테고리를 바로 만든다.
 */
import { h, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { listAllCategories, categoryMap, addCustomCategory, CATEGORY_GROUPS, CATEGORY_LIMITS } from '../../data/index.js';
import { icon } from './icons.js';
import { toast, confirmDialog } from './feedback.js';

/**
 * 카테고리 ID → 이름(없는 ID는 뺀다).
 * @param {string[]} ids @param {Map<string, any>} map
 */
export const categoryNames = (ids, map) => (ids || []).map((id) => map.get(id)?.name).filter(Boolean);

/**
 * 카테고리 칩 목록(표시용).
 * @param {string[]} ids @param {Map<string, any>} map @param {number} [max] 넘으면 "+n"
 */
export function categoryChips(ids, map, max = Infinity) {
  const names = categoryNames(ids, map);
  if (!names.length) return null;
  return h('span', { class: 'cat-chips' }, names.slice(0, max).map((n) => h('span', { class: 'chip plain cat-chip' }, n)),
    names.length > max ? h('span', { class: 'chip plain cat-chip' }, `+${names.length - max}`) : null);
}

/**
 * 카테고리 고르기 영역.
 * @param {string[]} selected
 * @param {{ id?: string }} [opt]
 * @returns {Promise<{ el: HTMLElement, value: () => string[], names: () => string[] }>}
 */
export async function categoryPicker(selected, opt = {}) {
  const chosen = new Set(selected || []);
  let all = await listAllCategories();
  const el = h('div', { class: 'cat-picker', id: opt.id || null });
  const summary = h('p', { class: 'small muted cat-summary', 'aria-live': 'polite' });
  const open = new Set(CATEGORY_GROUPS.filter((g) => g === 'custom' || all.some((c) => c.group === g && chosen.has(c.id))));

  function paintSummary() {
    const names = categoryNames([...chosen], categoryMap(all));
    summary.textContent = names.length ? t('category.chosen', { names: names.join(', ') }) : t('category.none');
  }
  function paint() {
    paintSummary();
    const groups = CATEGORY_GROUPS.map((g) => {
      const list = all.filter((c) => c.group === g);
      const chips = list.map((c) => h('button', { type: 'button', class: 'toggle-chip', 'aria-pressed': String(chosen.has(c.id)),
        onClick: (e) => { chosen.has(c.id) ? chosen.delete(c.id) : chosen.add(c.id); e.currentTarget.setAttribute('aria-pressed', String(chosen.has(c.id))); paintSummary(); } }, c.name));
      const extra = g === 'custom' ? addRow() : null;
      const det = h('details', { class: 'cat-group', open: open.has(g), onToggle: (e) => { e.currentTarget.open ? open.add(g) : open.delete(g); } },
        h('summary', null, t(`category.group.${g}`), h('span', { class: 'small muted' }, ` ${list.filter((c) => chosen.has(c.id)).length || ''}`)),
        h('div', { class: 'cat-chip-row' }, chips, !list.length && g === 'custom' ? h('span', { class: 'small muted' }, t('category.customEmpty')) : null),
        extra);
      return det;
    });
    replaceChildren(el, summary, ...groups);
  }
  function addRow() {
    const input = h('input', { class: 'input', maxlength: CATEGORY_LIMITS.name, placeholder: t('category.newPh'), 'aria-label': t('category.new'),
      onKeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } } });
    async function add() {
      try {
        const rec = await addCustomCategory(input.value);
        all = await listAllCategories();
        chosen.add(rec.id);
        paint();
        /** @type {HTMLInputElement | null} */ (el.querySelector('.cat-add input'))?.focus();
      } catch (err) { toast(t(err.key || 'category.err.save', err.params)); }
    }
    return h('div', { class: 'row cat-add', style: 'gap: 8px' }, input,
      h('button', { type: 'button', class: 'btn', onClick: add }, icon('plus', 16), t('category.add')));
  }
  paint();
  return { el, value: () => [...chosen], names: () => categoryNames([...chosen], categoryMap(all)) };
}

/**
 * 카테고리 고르기 대화상자.
 * @param {{ title: string, selected: string[], hint?: string, confirmLabel?: string }} opt
 * @returns {Promise<{ ids: string[], names: string[] } | null>}
 */
export async function openCategoryDialog(opt) {
  const picker = await categoryPicker(opt.selected);
  const content = h('div', { class: 'stack cat-dialog' }, opt.hint ? h('p', { class: 'small muted', style: 'margin: 0' }, opt.hint) : null, picker.el);
  const ok = await confirmDialog({ title: opt.title, content, confirmLabel: opt.confirmLabel || t('common.save') });
  if (!ok) return null;
  const ids = picker.value();
  return { ids, names: categoryNames(ids, categoryMap(await listAllCategories())) };
}
