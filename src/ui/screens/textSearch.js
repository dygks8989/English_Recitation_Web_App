/**
 * 라이브러리 전체 본문 검색(SRS-PKG-017): 모든 패키지의 문장에서 단어·구를 찾아 패키지별로 보이고, 누르면 그 문장으로 간다.
 */
import { h, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { renderTicket } from '../../core/router.js';
import { searchAllText, listPackages, QUERY_MAX } from '../../document/index.js';
import { appBar } from '../components/shell.js';

/** 화면을 다시 열어도 검색어·옵션 유지. */
const state = { q: '', wholeWord: true };
const DEBOUNCE = 300;
const LIMIT = 300;

/** 일치 부분을 <mark>로 감싼 문장. */
function marked(text, ranges) {
  const out = [];
  let at = 0;
  for (const [s, e] of ranges) { out.push(text.slice(at, s), h('mark', null, text.slice(s, e))); at = e; }
  out.push(text.slice(at));
  return out;
}

/**
 * @param {HTMLElement} main
 * @param {string} [initial] 처음 검색어(라이브러리 검색창에서 넘어옴)
 */
export async function renderTextSearch(main, initial) {
  const ticket = renderTicket();
  if (initial != null) state.q = initial;
  const pkgs = await listPackages().catch(() => []);
  if (!ticket()) return;
  const pkgOf = new Map(pkgs.map((x) => [x.doc.id, x]));
  const status = h('p', { class: 'small muted', role: 'status', 'aria-live': 'polite', style: 'margin: 0' });
  const body = h('div', { class: 'ts-results' });
  let timer = 0;
  let seq = 0;
  const input = h('input', { class: 'input', type: 'search', value: state.q, maxlength: QUERY_MAX, placeholder: t('ts.ph'), 'aria-label': t('ts.title'),
    onInput: () => { clearTimeout(timer); timer = setTimeout(() => { state.q = input.value; run(); }, DEBOUNCE); } });
  const whole = h('input', { type: 'checkbox', checked: state.wholeWord, onChange: () => { state.wholeWord = whole.checked; run(); } });

  async function run() {
    const my = ++seq;
    const q = state.q.trim();
    if (!q) { status.textContent = ''; replaceChildren(body, h('p', { class: 'muted' }, t('ts.hint'))); return; }
    status.textContent = t('ts.searching');
    const r = await searchAllText(q, { wholeWord: state.wholeWord, limit: LIMIT }).catch(() => ({ hits: [], perDoc: new Map(), total: 0 }));
    if (my !== seq) return;
    status.textContent = r.total ? t('ts.found', { n: r.total, p: r.perDoc.size }) + (r.total > r.hits.length ? ` ${t('ts.limited', { n: r.hits.length })}` : '') : t('ts.none');
    // 패키지별(일치 많은 순), 안에서는 문서 순
    const groups = new Map();
    for (const x of r.hits) {
      if (!groups.has(x.document_id)) groups.set(x.document_id, []);
      groups.get(x.document_id).push(x);
    }
    const list = [...groups].sort((a, b) => (r.perDoc.get(b[0]) || 0) - (r.perDoc.get(a[0]) || 0));
    replaceChildren(body, ...list.map(([docId, hits], gi) => {
      const p = pkgOf.get(docId);
      hits.sort((a, b) => a.order - b.order);
      return h('section', { class: 'ts-group', 'aria-labelledby': `tsg-${gi}` },
        h('h2', { id: `tsg-${gi}`, class: 'section-title' }, p?.pkg.name || p?.doc.title || t('hls.noPackage'), ' ',
          h('span', { class: 'muted' }, t('ts.countIn', { n: r.perDoc.get(docId) || hits.length }))),
        h('ul', { class: 'ts-list' }, hits.map((x) => h('li', null,
          h('a', { class: 'card ts-hit', href: `#/doc/${docId}/s/${x.id}`, lang: 'en' }, marked(x.text, x.ranges))))));
    }));
  }

  replaceChildren(main, appBar({ title: t('ts.title'), back: '#/' }),
    h('div', { class: 'page stack', style: 'gap: 10px' },
      input,
      h('label', { class: 'toggle' }, t('ts.wholeWord'), whole),
      status, body));
  run();
  input.focus();
}
