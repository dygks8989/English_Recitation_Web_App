/**
 * 단어장 목록(SRS-WBK-002/008/009): 레이블 필터(단일·복수, 하나라도/모두), 검색, 정렬(등록일·알파벳·오답률),
 * 선택 모드에서 일괄 레이블 지정·즐겨찾기 해제. 필터·정렬은 화면을 다시 열어도 유지한다(메모리).
 */
import { h, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { listVocabulary, listLabels, filterSortVocab, removeFavorites, listUserDict, termKey, rankEntries, entrySenses } from '../../words/index.js';
import { listAllCategories, categoryMap } from '../../data/index.js';
import { dueWordCount } from '../../learning/index.js';
import { categoryChips } from '../components/categoryUi.js';
import { appBar } from '../components/shell.js';
import { icon } from '../components/icons.js';
import { toast, confirmDialog, promptDialog } from '../components/feedback.js';
import { openDictionary } from '../components/dictPopup.js';
import { labelChip, openLabelAssign, meaningsView } from '../components/vocabUi.js';
import { presetWordStudy } from './wordStudy.js';

/** 화면 간 유지하는 필터 상태. */
const view = { labels: /** @type {string[]} */ ([]), mode: /** @type {'and'|'or'} */ ('or'), sort: /** @type {'date'|'alpha'|'wrong'} */ ('date'), query: '' };

/** @param {HTMLElement} main */
export async function renderWords(main) {
  let [items, userDict, cats, due] = await Promise.all([listVocabulary(), listUserDict(), listAllCategories(), dueWordCount().catch(() => 0)]);
  const catById = categoryMap(cats);
  // 표제어 → 내 사전 항목(카테고리 묶음). 공통 뜻 먼저(rankEntries).
  const mineByKey = new Map();
  for (const e of rankEntries(userDict, undefined)) mineByKey.set(e.term_key, [...(mineByKey.get(e.term_key) || []), e]);
  let labels = await listLabels();
  const labelById = new Map(labels.map((l) => [l.id, l]));
  view.labels = view.labels.filter((id) => labelById.has(id));
  let selecting = false;
  /** @type {Set<string>} */
  let picked = new Set();

  const countEl = h('span', { class: 'small muted', role: 'status' });
  const listEl = h('ul', { class: 'vocab-list', 'aria-label': t('wbk.list') });
  const filterRow = h('div', { class: 'chip-row', role: 'group', 'aria-label': t('wbk.filter') });
  const modeRow = h('div');
  const selBar = h('div', { class: 'selbar vocab-selbar', hidden: true });

  const search = h('input', { class: 'input', type: 'search', placeholder: t('wbk.searchPh'), 'aria-label': t('wbk.search'), value: view.query,
    onInput: (e) => { view.query = e.currentTarget.value; paintList(); } });
  const sortSel = h('select', { class: 'select compact', 'aria-label': t('wbk.sort'), onChange: (e) => { view.sort = e.currentTarget.value; paintList(); } },
    ['date', 'alpha', 'wrong'].map((k) => h('option', { value: k, selected: view.sort === k }, t(`wbk.sort.${k}`))));
  const selectBtn = h('button', { class: 'btn ghost', style: 'min-height: 40px', onClick: () => { selecting = !selecting; picked = new Set(); paintList(); } });

  function paintFilters() {
    replaceChildren(filterRow, ...labels.map((l) => h('button', { class: 'toggle-chip label-filter', 'aria-pressed': String(view.labels.includes(l.id)), onClick: () => {
      view.labels = view.labels.includes(l.id) ? view.labels.filter((x) => x !== l.id) : [...view.labels, l.id];
      paintFilters(); paintList();
    } }, labelChip(l), h('span', { class: 'small muted' }, ` ${l.count}`))));
    replaceChildren(modeRow, view.labels.length > 1 ? h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': t('wbk.mode') },
      ['or', 'and'].map((m) => h('button', { role: 'radio', 'aria-checked': String(view.mode === m), onClick: () => { view.mode = /** @type {any} */ (m); paintFilters(); paintList(); } }, t(`wbk.mode.${m}`)))) : '');
  }

  function paintList() {
    const shown = filterSortVocab(items, view);
    countEl.textContent = t('wbk.count', { n: shown.length, total: items.length });
    selectBtn.textContent = t(selecting ? 'common.cancel' : 'wbk.select');
    replaceChildren(listEl, ...shown.map(({ vocab: v, labelIds, stats }) => {
      // 누르기 전에 여러 뜻을 본다: 내 사전 뜻(카테고리 묶음마다 카테고리 칩) → 사전 뜻(품사별), 최대 3줄.
      const mine = mineByKey.get(termKey(v.lemma)) || [];
      const means = [
        ...mine.map((e) => h('span', { class: 'my-means' }, icon('book', 13),
          meaningsView(entrySenses(e).flatMap((x) => x.meanings.map((m) => ({ pos: x.pos || 'other', ko: m })))),
          categoryChips(e.categories, catById, 2))),
        meaningsView(v.senses),
      ];
      const body = [
        h('span', { class: 'vocab-head' }, h('strong', { lang: 'en' }, v.display),
          v.entry_kind !== 'word' ? h('span', { class: 'chip small-chip' }, t(`wbk.kind.${v.entry_kind}`)) : null,
          v.source === 'manual' ? h('span', { class: 'chip plain small-chip' }, t('wbk.manualChip')) : null),
        h('span', { class: 'vocab-mean vocab-means' }, means),
        h('span', { class: 'vocab-meta small muted' },
          labelIds.map((id) => labelById.get(id)).filter(Boolean).map((l) => h('i', { class: 'dot', style: `background: ${l.color}`, title: l.name })),
          stats.total ? t('wbk.rate', { rate: stats.rate }) : t('wbk.noStudy')),
      ];
      // 숙련도(0~5)를 점 다섯 개로
      const lv = Math.max(0, Math.min(5, v.mastery || 0));
      const dots = h('span', { class: 'mastery-dots', role: 'img', 'aria-label': t('wbk.mastery', { n: lv }) },
        [1, 2, 3, 4, 5].map((i) => h('i', { class: i <= lv ? 'on' : '' })));
      if (!selecting) return h('li', null, h('a', { class: 'vocab-item', href: `#/word/${v.id}` }, body, dots));
      const checked = picked.has(v.id);
      return h('li', null, h('label', { class: 'vocab-item' + (checked ? ' on' : '') },
        h('input', { type: 'checkbox', checked, 'aria-label': v.display, onChange: (e) => { e.currentTarget.checked ? picked.add(v.id) : picked.delete(v.id); paintList(); } }), body));
    }));
    if (!items.length) replaceChildren(listEl, h('li', { class: 'empty' }, h('h2', null, t('wbk.empty.title')), h('p', { class: 'muted', style: 'margin: 0' }, t('wbk.empty.body'))));
    else if (!shown.length) replaceChildren(listEl, h('li', { class: 'muted small', style: 'padding: 16px 4px' }, t('wbk.noMatch')));
    selBar.hidden = !selecting;
    main.querySelector('.study-cta')?.toggleAttribute('hidden', selecting);
    replaceChildren(selBar, h('span', { style: 'flex: 1' }, t('wbk.picked', { n: picked.size })),
      h('button', { class: 'btn small-btn', onClick: () => { picked = new Set(shown.map((x) => x.vocab.id)); paintList(); } }, t('wbk.pickAll')),
      h('button', { class: 'btn small-btn', disabled: !picked.size, onClick: assign }, icon('label', 18), t('wbk.assign')),
      h('button', { class: 'btn small-btn danger-text', disabled: !picked.size, onClick: removePicked }, t('wbk.remove')));
  }

  async function reload() {
    items = await listVocabulary();
    labels = await listLabels();
    labelById.clear();
    for (const l of labels) labelById.set(l.id, l);
    paintFilters(); paintList();
  }

  async function assign() {
    const ids = [...picked];
    await openLabelAssign(ids, new Map(items.map((x) => [x.vocab.id, [...x.labelIds]])));
    await reload();
  }

  async function removePicked() {
    const n = picked.size;
    const ok = await confirmDialog({ title: t('wbk.removeManyTitle', { n }), body: t('wbk.removeBody'), confirmLabel: t('wbk.remove'), danger: true });
    if (!ok) return;
    await removeFavorites([...picked]);
    picked = new Set();
    selecting = false;
    toast(t('wbk.removedMany', { n }));
    await reload();
  }

  /** 단어 추가: 단어·구를 입력하면 사전 창을 열어 ☆로 담는다(내 사전 "뜻 추가"와 같은 자리). */
  async function addWord() {
    const term = (await promptDialog({ title: t('wbk.addWordTitle'), label: t('wbk.term'), maxlength: 100, confirmLabel: t('wbk.addWordGo') }))?.trim();
    if (!term) return;
    const words = term.split(/\s+/);
    openDictionary(words.length > 1 ? { kind: 'phrase', words } : { kind: 'word', surface: words[0] }, { onClose: () => { reload(); } });
  }

  paintFilters();
  paintList();
  replaceChildren(main, appBar({ title: t('wbk.title'), root: true, actions: [
      h('a', { class: 'icon-btn', href: '#/words/labels', 'aria-label': t('wbk.labels') }, icon('label')),
      h('button', { class: 'icon-btn add-btn', 'aria-label': t('wbk.addWord'), title: t('wbk.addWord'), onClick: addWord }, icon('plus', 20)),
    ] }),
    h('div', { class: 'page vocab-page' },
      wordsSwitch('words'),
      search,
      labels.length ? h('div', { class: 'stack', style: 'gap: 8px' }, filterRow, modeRow)
        : h('p', { class: 'small muted', style: 'margin: 0' }, t('wbk.noLabelsHint'), ' ', h('a', { class: 'btn small-btn', href: '#/words/labels' }, t('wbk.labelsManage'))),
      h('div', { class: 'row' }, countEl, h('span', { class: 'spacer' }), sortSel, selectBtn),
      listEl),
    selBar,
    // 아래 고정 "단어 학습 시작"(복습할 단어 수 함께)
    items.length ? h('a', { class: 'study-cta', href: '#/words/study', onClick: () => presetWordStudy(view.labels, view.mode) },
      icon('play', 18), due ? t('wbk.studyDue', { n: due }) : t('wbk.studyStart')) : null,
  );
}

/**
 * 단어장 탭 위쪽 전환(즐겨찾기 / 내 사전, SRS-DIC-009 ⑥): 즐겨찾기 = 별표로 담은 단어(단어 학습),
 * 내 사전 = 사용자가 직접 정한 뜻(사전 뜻 보완·전문 용어, 카테고리별로 사전 창·문장 번역에 먼저 적용). 두 화면은 같은 구성으로 그린다.
 * @param {'words'|'dict'} cur
 */
export function wordsSwitch(cur) {
  return h('nav', { class: 'segmented words-switch', 'aria-label': t('wbk.switch') },
    [['words', '#/words', 'wbk.tabMine'], ['dict', '#/words/dict', 'udict.title']].map(([id, href, key]) =>
      h('a', { href, dataset: { replace: '' }, 'aria-current': cur === id ? 'page' : null }, t(key))));
}
