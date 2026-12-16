/**
 * 요약 정리(SRS-PKG-016): 패키지를 읽고 핵심 내용을 자유롭게 써서 저장·편집한다.
 * 모바일은 화면 위 절반에 원문(복사 가능), 아래 절반에 편집창을 두고, 넓은 화면은 좌우로 나눈다.
 * 쓰는 대로 자동 저장(AutoSaver), 화면을 떠나거나 앱을 내리면 바로 저장한다.
 */
import { h, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { renderTicket } from '../../core/router.js';
import { AutoSaver } from '../../data/index.js';
import { getPackage, loadDocument, getSummary, saveSummary, SUMMARY_MAX, structure } from '../../document/index.js';
import { appBar } from '../components/shell.js';
import { icon } from '../components/icons.js';
import { copyText, toast } from '../components/feedback.js';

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

  // 원문: 장·절 제목과 문단(일반 글자라 길게 눌러 골라 복사할 수 있다). 문장을 두 번 누르면 편집창 커서 자리에 넣는다.
  const insert = (text) => {
    const s = ta.selectionStart ?? ta.value.length, e = ta.selectionEnd ?? s;
    const pre = ta.value.slice(0, s);
    const add = (pre && !/\s$/.test(pre) ? ' ' : '') + text;
    ta.setRangeText(add, s, e, 'end');
    ta.dispatchEvent(new Event('input'));
    toast(t('sum.inserted'));
  };
  const source = h('div', { class: 'sum-source', lang: 'en', tabindex: '0', 'aria-label': t('sum.source') },
    data.items.map((it) => (it.kind === 'chapter'
      ? h('h3', null, structure.chapterLabel(it))
      : it.sentences?.length ? h('p', null, it.sentences.map((s) => [h('span', { class: 'sum-s', onDblclick: () => insert(s.text) }, s.text), ' '])) : null)));

  replaceChildren(main,
    appBar({ title: t('sum.title'), sub: pkg.name, back: '#/', actions: [
      h('button', { class: 'icon-btn', 'aria-label': t('sum.copy'), onClick: () => copyText(ta.value) }, icon('copy')),
    ] }),
    h('div', { class: 'sum-page' },
      h('section', { class: 'sum-pane', 'aria-label': t('sum.source') },
        h('div', { class: 'sum-pane-head' }, h('span', { class: 'small muted' }, t('sum.sourceHint'))),
        source),
      h('section', { class: 'sum-pane edit', 'aria-label': t('sum.editor') },
        h('div', { class: 'sum-pane-head' }, statusEl, count),
        ta)));
  // 첫 화면은 편집창이 비어 있으면 거기에 커서를 둔다(모바일 자판이 아래 절반 위로 올라온다).
  if (!ta.value) ta.focus({ preventScroll: true });
  return () => { saver.dispose().catch(() => {}); };
}
