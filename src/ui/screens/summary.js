/**
 * 요약 정리(SRS-PKG-016): 패키지를 읽고 핵심 내용을 자유롭게 써서 저장·편집한다.
 * 모바일은 화면 위 절반에 원문, 아래 절반에 편집창을 두고, 넓은 화면은 좌우로 나눈다.
 * 원문은 뷰어("읽기")와 같은 모양(글꼴·크기·줄 간격·테마·하이라이트·장·절 제목)으로 보이고(v0.30.0 사용자 요구),
 * 뷰어처럼 단어를 길게 누르거나 두 번 누르면 사전, 문장을 누르면 고른 문장에 번역 보기·요약에 넣기·복사를 할 수 있다.
 * 쓰는 대로 자동 저장(AutoSaver), 화면을 떠나거나 앱을 내리면 바로 저장한다.
 */
import { h, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { renderTicket } from '../../core/router.js';
import { AutoSaver, getSetting } from '../../data/index.js';
import { getPackage, loadDocument, getSummary, saveSummary, SUMMARY_MAX, structure, listNotes } from '../../document/index.js';
import { wordTokens } from '../../words/index.js';
import { appBar } from '../components/shell.js';
import { icon } from '../components/icons.js';
import { copyText, toast } from '../components/feedback.js';
import { attachWordPicker } from '../components/wordPick.js';
import { openDictionaryForPick, openWordChooser } from '../components/dictPopup.js';
import { translateStored, trSourceLabel } from '../components/sentenceTr.js';

const WIDTHS = { narrow: 520, normal: 640, wide: 720 };

const fmtTime = (d) => d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });

/**
 * @param {HTMLElement} main
 * @param {string} packageId
 */
export async function renderSummary(main, packageId) {
  const ticket = renderTicket();
  const pkg = await getPackage(packageId);
  const data = pkg && await loadDocument(pkg.document_id);
  const cur = pkg && await getSummary(packageId).catch(() => null);
  if (!ticket()) return () => {};
  if (!pkg || !data) { replaceChildren(main, appBar({ title: t('viewer.notFound'), back: '#/' })); return () => {}; }

  const statusEl = h('span', { class: 'sub', role: 'status' }, cur ? t('sum.savedAt', { time: fmtTime(new Date(cur.updated_at)) }) : t('sum.autosave'));
  const count = h('span', { class: 'small muted sum-count', 'aria-live': 'off' });
  const ta = h('textarea', { id: 'sum-text', class: 'textarea sum-editor', maxlength: SUMMARY_MAX, placeholder: t('sum.ph'), 'aria-label': t('sum.editor') }, cur?.text || '');
  const paintCount = () => { count.textContent = t('sum.count', { n: ta.value.length, max: SUMMARY_MAX }); };
  const saver = new AutoSaver(async () => { await saveSummary(packageId, ta.value); }, {
    onStatus: (s, info) => {
      if (s === 'pending' || s === 'saving') statusEl.textContent = t('editor.status.saving');
      else if (s === 'saved') statusEl.textContent = t('sum.savedAt', { time: fmtTime(info.at) });
      else if (s === 'error') statusEl.textContent = t('error.save');
    },
  });
  ta.addEventListener('input', () => { saver.change(null); paintCount(); });
  paintCount();

  // 고른 문장을 편집창 커서 자리에 넣는다.
  const insert = (text) => {
    const s = ta.selectionStart ?? ta.value.length, e = ta.selectionEnd ?? s;
    const pre = ta.value.slice(0, s);
    const add = (pre && !/\s$/.test(pre) ? ' ' : '') + text;
    ta.setRangeText(add, s, e, 'end');
    ta.dispatchEvent(new Event('input'));
    toast(t('sum.inserted'));
  };
  // 원문: 뷰어와 같은 본문(.reader). 문장 누르기 = 고르기(점선 밑줄) → 위 도구 막대로 번역·넣기·복사.
  const documentId = pkg.document_id;
  const notes = await listNotes(documentId).catch(() => new Map());
  if (!ticket()) return () => {};
  /** @type {{ id: string, text: string }[]} */
  const sentences = [];
  /** @type {HTMLElement[]} */
  const spans = [];
  let pno = 0;
  const reader = h('article', { class: 'reader', lang: 'en', 'aria-label': t('sum.source') },
    data.items.map((it) => (it.kind === 'chapter'
      ? h(`h${it.level + 1}`, { class: `rh rh${it.level}` }, structure.chapterLabel(it))
      : it.sentences?.length ? [h('div', { class: 'pno', 'aria-hidden': 'true' }, t('viewer.paragraph', { n: ++pno })),
        h('p', { class: it.block_type === 'list' ? 'li' : it.block_type === 'table' ? 'tr' : null }, it.sentences.flatMap((x, k) => {
        const i = sentences.push(x) - 1;
        const color = notes.get(x.id)?.color;
        const el = h('span', { class: 's' + (color ? ` hl hl-${color}` : ''), tabindex: 0, role: 'button', dataset: { i, n: i + 1 } }, x.text);
        spans[i] = el;
        const gap = k > 0 ? x.gap_before || 0 : 0;
        const lead = gap ? [h('br', { class: 'gap' }), gap === 2 ? h('span', { class: 'gap-blank', 'aria-hidden': 'true' }) : null] : [];
        return [...lead, el, ' '];
      }))] : null)));
  const source = h('div', { class: 'viewer sum-source', tabindex: '-1' }, reader);
  // 뷰어 표시 설정(글꼴·크기·줄 간격·폭·테마·문장 번호·들여쓰기)을 그대로 쓴다.
  source.style.setProperty('--read-size', getSetting('viewer.fontSize') + 'px');
  source.style.setProperty('--read-lh', String(getSetting('viewer.lineHeight')));
  source.style.setProperty('--read-width', (WIDTHS[getSetting('viewer.width')] || WIDTHS.normal) + 'px');
  if (getSetting('viewer.theme') !== 'app') source.dataset.rt = getSetting('viewer.theme');
  source.dataset.font = getSetting('viewer.font');
  source.classList.toggle('show-no', !!getSetting('viewer.showNumbers'));
  source.classList.toggle('indent', !!getSetting('viewer.indent'));

  // 문장 고르기와 도구 막대
  /** @type {Set<number>} */
  const picked = new Set();
  /** @type {Map<number, HTMLElement>} 펼친 번역 */
  const trEls = new Map();
  const pickCount = h('span', { class: 'small', 'aria-live': 'polite' });
  const sorted = () => [...picked].sort((a, b) => a - b);
  const pickedText = () => sorted().map((i) => sentences[i].text).join(' ');
  const clearPicked = () => { for (const i of picked) spans[i].classList.remove('sel'); picked.clear(); paintTools(); };
  async function toggleTranslation() {
    const ids = sorted();
    const open = ids.filter((i) => !trEls.has(i));
    if (!open.length) { for (const i of ids) { trEls.get(i)?.remove(); trEls.delete(i); } clearPicked(); return; }
    const wait = new Map(open.map((i) => {
      const el = h('span', { class: 's-tr', lang: 'ko' }, h('span', { class: 's-tr-text muted' }, t('study.translating')));
      spans[i].after(el); trEls.set(i, el); return [i, el];
    }));
    const r = await translateStored(documentId, open.map((i) => sentences[i]), pkg.categories || []);
    for (const [i, el] of wait) {
      const tr = r.map.get(sentences[i].id);
      if (!tr) { el.remove(); trEls.delete(i); continue; }
      replaceChildren(el, h('span', { class: 's-tr-text' }, tr.text), ' ', h('span', { class: 's-tr-src' }, trSourceLabel(tr)));
      if (tr.source === 'user') el.classList.add('mine');
    }
    if (r.error && wait.size && ![...wait.keys()].some((i) => trEls.has(i))) toast(t('translate.unavailable'));
    clearPicked();
  }
  const tools = h('div', { class: 'sum-tools', hidden: true },
    pickCount,
    h('button', { class: 'btn small', onClick: () => { toggleTranslation(); } }, icon('translate', 16), t('sum.tr')),
    h('button', { class: 'btn small', onClick: () => { insert(pickedText()); clearPicked(); } }, icon('plus', 16), t('sum.insert')),
    h('button', { class: 'btn small', onClick: () => { copyText(pickedText()); clearPicked(); } }, icon('copy', 16), t('sum.copySel')),
    h('button', { class: 'icon-btn', 'aria-label': t('common.close'), onClick: clearPicked }, icon('close', 18)));
  const hint = h('span', { class: 'small muted' }, t('sum.sourceHint'));
  function paintTools() {
    tools.hidden = !picked.size;
    hint.hidden = !!picked.size;
    pickCount.textContent = t('sum.picked', { n: picked.size });
  }
  const togglePick = (i) => {
    if (picked.has(i)) picked.delete(i); else picked.add(i);
    spans[i].classList.toggle('sel', picked.has(i));
    paintTools();
  };
  // 단어·구: 길게 누르기·두 번 누르기·끌기 → 사전(뷰어와 같은 방식)
  const lookupOpts = (i) => ({ sentenceId: sentences[i].id, documentId, categories: pkg.categories || [] });
  let pickedWord = false;
  const picker = attachWordPicker(reader, {
    selector: '.s',
    getText: (el) => sentences[Number(el.dataset.i)].text,
    onPick: (p) => { pickedWord = true; openDictionaryForPick(p, lookupOpts(Number(p.el.dataset.i))); },
  });
  reader.addEventListener('click', (e) => {
    const el = /** @type {HTMLElement} */ (e.target).closest?.('.s');
    if (!el) return;
    // 단어 고르기(두 번 누르기)의 첫 클릭이 문장 고르기로 겹치지 않게 잠깐 기다린다.
    const i = Number(el.dataset.i);
    pickedWord = false;
    setTimeout(() => { if (!pickedWord) togglePick(i); }, 260);
  });
  reader.addEventListener('keydown', (e) => {
    const el = /** @type {HTMLElement} */ (e.target).closest?.('.s');
    if (!el) return;
    const i = Number(el.dataset.i);
    if (e.key === 'Enter') { e.preventDefault(); togglePick(i); }
    else if (e.key === 'd' || e.key === 'D') { e.preventDefault(); const text = sentences[i].text; openWordChooser(text, wordTokens(text), (from, to, tokens) => openDictionaryForPick({ text, tokens, from, to }, lookupOpts(i))); }
  });

  replaceChildren(main,
    appBar({ title: t('sum.title'), sub: pkg.name, back: '#/', actions: [
      h('button', { class: 'icon-btn', 'aria-label': t('sum.copy'), onClick: () => copyText(ta.value) }, icon('copy')),
    ] }),
    h('div', { class: 'sum-page' },
      h('section', { class: 'sum-pane', 'aria-label': t('sum.source') },
        h('div', { class: 'sum-pane-head' }, hint, tools),
        source),
      h('section', { class: 'sum-pane edit', 'aria-label': t('sum.editor') },
        h('div', { class: 'sum-pane-head' }, statusEl, count),
        ta)));
  // 첫 화면은 편집창이 비어 있으면 거기에 커서를 둔다(모바일 자판이 아래 절반 위로 올라온다).
  if (!ta.value) ta.focus({ preventScroll: true });
  return () => { picker?.dispose?.(); saver.dispose().catch(() => {}); };
}
