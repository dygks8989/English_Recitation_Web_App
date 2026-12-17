/**
 * 요약 정리(SRS-PKG-016): 패키지를 읽고 핵심 내용을 자유롭게 써서 저장·편집한다.
 * 화면을 둘로 나눈 멀티뷰(v0.36.0 사용자 요구): 한쪽은 진짜 "읽기" 화면(뷰어를 화면 안 창으로 — 쪽 넘김·목차·재생·사전·번역·책갈피 그대로),
 * 다른 쪽은 요약 편집 창. 모바일은 위·아래, 넓은 화면은 좌·우로 나누고 가운데 경계를 끌어 크기를 바꾼다(비율은 기기에 기억).
 * 읽기 창에서 문장을 고르고 "넣기"를 누르면 편집 창 커서 자리에 들어간다(창 사이 메시지, core/embed.js).
 * 쓰는 대로 자동 저장(AutoSaver), 화면을 떠나거나 앱을 내리면 바로 저장한다.
 */
import { h, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { renderTicket, navigate } from '../../core/router.js';
import { EMBED_MSG } from '../../core/embed.js';
import { AutoSaver } from '../../data/index.js';
import { getPackage, getSummary, saveSummary, SUMMARY_MAX } from '../../document/index.js';
import { appBar } from '../components/shell.js';
import { icon } from '../components/icons.js';
import { copyText, toast } from '../components/feedback.js';

/** 읽기 창 비율(0.2~0.8) 기억 키. */
const SPLIT_KEY = 'recitation.sumSplit';
const clampSplit = (v) => Math.min(0.8, Math.max(0.2, Number(v) || 0.5));

const fmtTime = (d) => d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });

/**
 * @param {HTMLElement} main
 * @param {string} packageId
 */
export async function renderSummary(main, packageId) {
  const ticket = renderTicket();
  const pkg = await getPackage(packageId);
  const cur = pkg && await getSummary(packageId).catch(() => null);
  if (!ticket()) return () => {};
  if (!pkg) { replaceChildren(main, appBar({ title: t('viewer.notFound'), back: '#/' })); return () => {}; }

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
  // 읽기 창: 같은 앱의 뷰어를 화면 안 창으로(책갈피 위치에서 열린다).
  const frame = h('iframe', { class: 'sum-frame', title: t('sum.frame'), src: `./?embed=1#/doc/${pkg.document_id}` });
  const onMessage = (e) => {
    if (e.origin !== location.origin || e.source !== frame.contentWindow || e.data?.app !== EMBED_MSG) return;
    if (e.data.type === 'sum-insert' && e.data.text) insert(String(e.data.text));
    else if (e.data.type === 'navigate' && typeof e.data.hash === 'string' && e.data.hash.startsWith('#/')) navigate(e.data.hash);
  };
  addEventListener('message', onMessage);

  // 가운데 경계: 끌거나 화살표 키로 읽기 창 비율을 바꾼다.
  const page = h('div', { class: 'sum-page' });
  let split = clampSplit(localStorage.getItem(SPLIT_KEY));
  const wide = () => matchMedia('(min-width: 768px)').matches;
  const handle = h('div', { class: 'sum-split', role: 'separator', tabindex: 0, 'aria-label': t('sum.split'), 'aria-valuemin': 20, 'aria-valuemax': 80 },
    h('span', { class: 'sum-grip', 'aria-hidden': 'true' }));
  const applySplit = () => {
    page.style.setProperty('--split', String(split));
    handle.setAttribute('aria-orientation', wide() ? 'vertical' : 'horizontal');
    handle.setAttribute('aria-valuenow', String(Math.round(split * 100)));
  };
  const saveSplit = () => { try { localStorage.setItem(SPLIT_KEY, String(split)); } catch { /* 저장 안 됨 */ } };
  handle.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    page.classList.add('dragging'); // 끄는 동안 iframe이 포인터를 가져가지 않게
    const r = page.getBoundingClientRect();
    const move = (ev) => {
      split = clampSplit(wide() ? (ev.clientX - r.left) / r.width : (ev.clientY - r.top) / r.height);
      applySplit();
    };
    const up = () => {
      page.classList.remove('dragging');
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      saveSplit();
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  });
  handle.addEventListener('keydown', (e) => {
    const d = { ArrowUp: -0.05, ArrowLeft: -0.05, ArrowDown: 0.05, ArrowRight: 0.05 }[e.key];
    if (!d) return;
    e.preventDefault();
    split = clampSplit(split + d);
    applySplit(); saveSplit();
  });
  const onResize = () => applySplit();
  addEventListener('resize', onResize);
  applySplit();

  replaceChildren(page,
    h('section', { class: 'sum-pane read', 'aria-label': t('sum.frame') }, frame),
    handle,
    h('section', { class: 'sum-pane edit', 'aria-label': t('sum.editor') },
      h('div', { class: 'sum-pane-head' }, statusEl, count),
      ta));
  replaceChildren(main,
    appBar({ title: t('sum.title'), sub: pkg.name, back: '#/', actions: [
      h('button', { class: 'icon-btn', 'aria-label': t('sum.copy'), onClick: () => copyText(ta.value) }, icon('copy')),
    ] }),
    page);
  return () => {
    removeEventListener('message', onMessage);
    removeEventListener('resize', onResize);
    saver.dispose().catch(() => {});
  };
}
