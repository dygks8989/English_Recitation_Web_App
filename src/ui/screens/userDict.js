/**
 * 내 사전 화면(SRS-DIC-009): 사용자가 직접 정한 뜻(사전 뜻 보완·실무·전문 용어) 목록(검색·카테고리 필터·정렬), 만들기·고치기·삭제,
 * 단어장 "즐겨찾기" 목록과 같은 구성(검색 → 필터 칩 → 개수·정렬 → 카드 목록, 아래 추가 버튼),
 * 사용자 정의 카테고리 관리(이름 바꾸기·삭제 — 삭제하면 패키지·항목에서 그 카테고리만 빠진다, SRS-PKG-015).
 */
import { h, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { renderTicket } from '../../core/router.js';
import { listAllCategories, categoryMap, renameCategory, deleteCategory, categoryUsage, CATEGORY_LIMITS } from '../../data/index.js';
import { listUserDict, invalidateUserDict, termKey, listVocabulary } from '../../words/index.js';
import { appBar } from '../components/shell.js';
import { icon } from '../components/icons.js';
import { toast, confirmDialog, promptDialog, openSheet } from '../components/feedback.js';
import { categoryChips } from '../components/categoryUi.js';
import { openUserEntryEditor, sensesView } from '../components/userDictUi.js';
import { toggleFavoriteTerm } from '../components/vocabUi.js';
import { wordsSwitch } from './words.js';

/** 목록 상태(다시 그려도 유지). '' = 전체, '_all' = 공통(카테고리 없음). */
const view = { q: '', cat: '', sort: /** @type {'alpha'|'date'} */ ('alpha') };

/** @param {HTMLElement} main */
export async function renderUserDict(main) {
  const ticket = renderTicket();
  const rerender = () => renderUserDict(main);
  const [entries, cats, vocab] = await Promise.all([listUserDict(), listAllCategories(), listVocabulary().catch(() => [])]);
  if (!ticket()) return;
  const map = categoryMap(cats);
  // 표제어 → 즐겨찾기 항목(★ 표시)
  const favByKey = new Map(vocab.map(({ vocab: v }) => [termKey(v.lemma), v]));
  const used = [...new Set(entries.flatMap((e) => e.categories || []))].filter((id) => map.has(id))
    .sort((a, b) => map.get(a).name.localeCompare(map.get(b).name, 'ko'));
  if (view.cat && view.cat !== '_all' && !used.includes(view.cat)) view.cat = '';

  const list = h('ul', { class: 'vocab-list', 'aria-label': t('udict.list') });
  const count = h('span', { class: 'small muted', role: 'status', 'aria-live': 'polite' });
  const filterRow = h('div', { class: 'chip-row', role: 'group', 'aria-label': t('udict.filter') });
  function paintFilters() {
    // 카테고리 칩은 하나만 고른다(다시 누르면 해제). "모든 패키지" = 카테고리 없는 항목(모든 패키지에 적용).
    const chip = (id, label) => h('button', { class: 'toggle-chip', 'aria-pressed': String(view.cat === id),
      onClick: () => { view.cat = view.cat === id ? '' : id; paintFilters(); paint(); } }, label);
    replaceChildren(filterRow, chip('_all', t('udict.allPackages')), ...used.map((id) => chip(id, map.get(id).name)));
  }
  // 단어(표제어) 단위로 묶는다: 같은 단어의 카테고리별 항목은 카드 하나 안에 뜻 묶음으로 보인다.
  const terms = [...entries.reduce((m, e) => m.set(e.term_key, [...(m.get(e.term_key) || []), e]), new Map()).values()]
    .map((list) => list.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.created_at).localeCompare(String(b.created_at))))
    .map((list) => ({ key: list[0].term_key, term: list[0].term, list, updated: list.map((e) => String(e.updated_at)).sort().pop() }));
  const catOk = (e) => !view.cat || (view.cat === '_all' ? !(e.categories || []).length : (e.categories || []).includes(view.cat));
  function paint() {
    const q = termKey(view.q);
    const qn = view.q.trim().toLowerCase();
    const shown = terms.filter((g) => g.list.some(catOk) && (!qn || g.key.includes(q) || g.list.some((e) => e.meaning.toLowerCase().includes(qn))))
      .sort((a, b) => (view.sort === 'date' ? b.updated.localeCompare(a.updated) : a.key.localeCompare(b.key)) || b.updated.localeCompare(a.updated));
    count.textContent = t('udict.count', { n: shown.length, total: terms.length });
    if (!entries.length) {
      replaceChildren(list, h('li', { class: 'empty' }, h('h2', null, t('udict.empty')), h('p', { class: 'muted', style: 'margin: 0' }, t('udict.emptyBody'))));
      return;
    }
    if (!shown.length) { replaceChildren(list, h('li', { class: 'muted small', style: 'padding: 16px 4px' }, t('udict.noMatch'))); return; }
    replaceChildren(list, ...shown.map((g) => {
      // 카드(편집) 위 오른쪽에 즐겨찾기 ☆/★(버튼 안에 버튼을 넣지 않게 옆 요소로 겹쳐 둔다)
      const fav = favByKey.get(g.key) || null;
      const favBtn = h('button', { class: 'icon-btn fav-btn' + (fav ? ' on' : ''), 'aria-pressed': String(!!fav),
        'aria-label': t(fav ? 'udict.unfav' : 'udict.fav', { term: g.term }), title: t(fav ? 'udict.unfav' : 'udict.fav', { term: g.term }),
        onClick: async () => {
          const r = await toggleFavoriteTerm(g.term, favByKey.get(g.key) || null);
          if (r === undefined) return;
          if (r) favByKey.set(g.key, r); else favByKey.delete(g.key);
          paint();
        } }, icon(fav ? 'starFill' : 'star', 20));
      return h('li', { class: 'udict-row' }, h('button', { class: 'vocab-item udict-item', onClick: async () => { if (await openUserEntryEditor({ entry: g.list[0] })) rerender(); } },
        h('span', { class: 'vocab-head' }, h('strong', { lang: 'en' }, g.term)),
        h('span', { class: 'vocab-mean udict-mean udict-groups' }, g.list.map((e) => h('span', { class: 'udict-group' },
          sensesView(e),
          h('span', { class: 'vocab-meta small muted' }, categoryChips(e.categories, map, 3) || h('span', { class: 'chip plain cat-chip' }, t('udict.allPackages'))))))), favBtn);
    }));
  }
  const search = h('input', { class: 'input', type: 'search', value: view.q, placeholder: t('udict.searchPh'), 'aria-label': t('udict.search'),
    onInput: (e) => { view.q = e.currentTarget.value; paint(); } });
  const sortSel = h('select', { class: 'select compact', 'aria-label': t('wbk.sort'), onChange: (e) => { view.sort = e.currentTarget.value; paint(); } },
    ['alpha', 'date'].map((k) => h('option', { value: k, selected: view.sort === k }, t(`udict.sort.${k}`))));
  paintFilters();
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

  const addEntry = async () => { if (await openUserEntryEditor({ categories: view.cat && view.cat !== '_all' ? [view.cat] : [] })) rerender(); };
  replaceChildren(main, appBar({ title: t('wbk.title'), root: true, actions: [
      h('button', { class: 'icon-btn', 'aria-label': t('category.manage'), title: t('category.manage'), onClick: manageCategories }, icon('settings')),
      h('button', { class: 'icon-btn add-btn', 'aria-label': t('udict.new'), title: t('udict.new'), onClick: addEntry }, icon('plus', 20)),
    ] }),
    h('div', { class: 'page vocab-page' },
      wordsSwitch('dict'),
      h('p', { class: 'small muted', style: 'margin: 0' }, t('udict.intro')),
      search,
      used.length ? filterRow : null,
      h('div', { class: 'row' }, count, h('span', { class: 'spacer' }), sortSel),
      list),
  );
}
