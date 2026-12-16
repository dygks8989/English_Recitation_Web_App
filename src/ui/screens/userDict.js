/**
 * 내 사전 화면(SRS-DIC-009): 사용자가 정한 단어·구의 뜻 목록(검색·카테고리 필터), 만들기·고치기·삭제,
 * 사용자 정의 카테고리 관리(이름 바꾸기·삭제 — 삭제하면 패키지·항목에서 그 카테고리만 빠진다, SRS-PKG-015).
 */
import { h, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { renderTicket } from '../../core/router.js';
import { listAllCategories, categoryMap, renameCategory, deleteCategory, categoryUsage, CATEGORY_LIMITS } from '../../data/index.js';
import { listUserDict, invalidateUserDict, termKey } from '../../words/index.js';
import { appBar } from '../components/shell.js';
import { icon } from '../components/icons.js';
import { toast, confirmDialog, promptDialog, openSheet } from '../components/feedback.js';
import { categoryChips } from '../components/categoryUi.js';
import { openUserEntryEditor, sensesView } from '../components/userDictUi.js';
import { wordsSwitch } from './words.js';

/** 목록 상태(다시 그려도 유지). '' = 전체, '_all' = 공통(카테고리 없음). */
const view = { q: '', cat: '' };

/** @param {HTMLElement} main */
export async function renderUserDict(main) {
  const ticket = renderTicket();
  const rerender = () => renderUserDict(main);
  const [entries, cats] = await Promise.all([listUserDict(), listAllCategories()]);
  if (!ticket()) return;
  const map = categoryMap(cats);
  const used = [...new Set(entries.flatMap((e) => e.categories || []))].filter((id) => map.has(id))
    .sort((a, b) => map.get(a).name.localeCompare(map.get(b).name, 'ko'));
  if (view.cat && view.cat !== '_all' && !used.includes(view.cat)) view.cat = '';

  const list = h('ul', { class: 'udict-list' });
  const count = h('p', { class: 'small muted', role: 'status', 'aria-live': 'polite', style: 'margin: 0' });
  function paint() {
    const q = termKey(view.q);
    const qn = view.q.trim().toLowerCase();
    const shown = entries.filter((e) => (!view.cat || (view.cat === '_all' ? !(e.categories || []).length : (e.categories || []).includes(view.cat)))
      && (!qn || e.term_key.includes(q) || e.meaning.toLowerCase().includes(qn)))
      .sort((a, b) => a.term_key.localeCompare(b.term_key) || String(b.updated_at).localeCompare(String(a.updated_at)));
    count.textContent = t('udict.count', { n: shown.length, total: entries.length });
    replaceChildren(list, ...shown.map((e) => h('li', null, h('button', { class: 'card udict-row', onClick: async () => { if (await openUserEntryEditor({ entry: e })) rerender(); } },
      h('span', { class: 'udict-term', lang: 'en' }, e.term),
      h('span', { class: 'udict-mean' }, sensesView(e)),
      categoryChips(e.categories, map, 3) || h('span', { class: 'chip plain cat-chip' }, t('udict.allPackages'))))));
  }
  const search = h('input', { class: 'input', type: 'search', value: view.q, placeholder: t('udict.searchPh'), 'aria-label': t('udict.search'),
    onInput: (e) => { view.q = e.currentTarget.value; paint(); } });
  const filter = h('select', { class: 'select', 'aria-label': t('udict.filter'), onChange: (e) => { view.cat = e.currentTarget.value; paint(); } },
    h('option', { value: '' }, t('udict.filterAll')), h('option', { value: '_all', selected: view.cat === '_all' }, t('udict.allPackages')),
    used.map((id) => h('option', { value: id, selected: view.cat === id }, map.get(id).name)));
  paint();

  async function manageCategories() {
    const usage = await categoryUsage();
    const custom = cats.filter((c) => c.group === 'custom');
    if (!custom.length) { toast(t('category.customEmpty')); return; }
    openSheet({
      title: t('category.manage'),
      sub: t('category.manageSub'),
      items: custom.map((c) => {
        const u = usage.get(c.id) || { packages: 0, entries: 0 };
        return { label: c.name, desc: t('category.usage', { p: u.packages, e: u.entries }), icon: icon('label', 20), onSelect: () => openSheet({
          title: c.name,
          items: [
            { label: t('category.rename'), icon: icon('edit', 20), onSelect: async () => {
              const name = await promptDialog({ title: t('category.rename'), label: t('category.name'), value: c.name, maxlength: CATEGORY_LIMITS.name });
              if (name == null) return;
              try { await renameCategory(c.id, name); toast(t('category.saved')); rerender(); } catch (err) { toast(t(err.key || 'category.err.save', err.params)); }
            } },
            { label: t('category.delete'), icon: icon('trash', 20), onSelect: async () => {
              const ok = await confirmDialog({ title: t('category.deleteTitle', { name: c.name }), body: t('category.deleteBody', { p: u.packages, e: u.entries }),
                confirmLabel: t('category.delete'), danger: true });
              if (!ok) return;
              await deleteCategory(c.id);
              invalidateUserDict();
              toast(t('category.deleted', { name: c.name }));
              rerender();
            } },
          ],
        }) };
      }),
    });
  }

  replaceChildren(main, appBar({ title: t('wbk.title'), root: true, actions: [
      h('button', { class: 'icon-btn', 'aria-label': t('category.manage'), onClick: manageCategories }, icon('label')),
    ] }),
    h('div', { class: 'page stack' },
      wordsSwitch('dict'),
      h('p', { class: 'small muted', style: 'margin: 0' }, t('udict.intro')),
      h('div', { class: 'row', style: 'gap: 8px' }, search, filter),
      count,
      entries.length ? list : h('div', { class: 'empty' }, h('h2', null, t('udict.empty')), h('p', { class: 'muted', style: 'margin: 0' }, t('udict.emptyBody')))),
    h('button', { class: 'fab', onClick: async () => { if (await openUserEntryEditor({ categories: view.cat && view.cat !== '_all' ? [view.cat] : [] })) rerender(); } },
      icon('plus', 20), t('udict.new')),
  );
}
