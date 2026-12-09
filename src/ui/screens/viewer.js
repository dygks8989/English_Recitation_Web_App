/**
 * 문서 뷰어(SRS-VWR-001/002/005~007/009)와 재생(SRS-AUD-002~007/012).
 * 선택: 탭=단일+액션 시트, Shift+클릭·"범위 선택"=범위, Ctrl/Cmd+클릭·"다중 선택"=비연속.
 * 키보드: Space 재생/일시정지, ←/→ 이전·다음 문장, Esc 선택 해제→정지, 문장에서 Enter=선택, Shift+↑/↓ 범위 확장.
 */
import { h } from '../../core/dom.js';
import { structure } from '../../document/index.js';

const { chapterLabel } = structure;
import { t } from '../../core/i18n.js';
import { loadDocument, getPackageByDocument, saveReadingPosition } from '../../document/index.js';
import { Player, getTTSProvider } from '../../audio/index.js';
import { AutoSaver, getSetting, setSetting } from '../../data/index.js';
import { appBar } from '../components/shell.js';
import { icon } from '../components/icons.js';
import { openSheet, toast } from '../components/feedback.js';
import { setViewerSelection } from '../selection.js';
import { openRecitationEntry } from './recitationEntry.js';

const RATES = [0.5, 0.7, 0.8, 0.9, 1.0, 1.2, 1.5, 2.0];

/**
 * @param {HTMLElement} main
 * @param {string} documentId
 * @returns {Promise<() => void>} 정리 함수
 */
export async function renderViewer(main, documentId) {
  const data = await loadDocument(documentId);
  if (!data) {
    main.replaceChildren(appBar({ title: t('viewer.notFound'), back: '#/' }));
    return () => {};
  }
  const { doc, items, sentences } = data;
  const total = sentences.length;
  const indexOf = new Map(sentences.map((s, i) => [s.id, i]));
  const pkg = await getPackageByDocument(documentId);

  // ---------- 상태 ----------
  /** @type {Set<number>} */
  let selection = new Set();
  let anchor = null;
  /** @type {'normal'|'range'|'multi'} */
  let mode = 'normal';
  let current = indexOf.get(pkg?.last_position?.sentence_id) ?? 0;
  let playingIdx = null;

  const position = new AutoSaver((sid) => saveReadingPosition(documentId, sid));

  // ---------- 본문 ----------
  /** @type {HTMLElement[]} */
  const spans = [];
  let pno = 0;
  const reader = h('article', { class: 'reader', lang: 'en', 'aria-label': doc.title },
    items.map((p) => p.kind === 'chapter' ? h(`h${p.level + 1}`, { class: `rh rh${p.level}`, id: `ch-${p.id}` }, chapterLabel(p)) : !p.sentences.length ? null : [
      h('div', { class: 'pno', 'aria-hidden': 'true' }, t('viewer.paragraph', { n: ++pno })),
      h('p', { class: p.block_type === 'list' ? 'li' : p.block_type === 'table' ? 'tr' : null }, p.sentences.flatMap((s) => {
        const i = indexOf.get(s.id);
        const el = h('span', { class: 's', tabindex: 0, role: 'button', 'aria-label': `${t('viewer.sentenceLabel', { n: i + 1 })}: ${s.text}`, dataset: { i } }, s.text);
        spans[i] = el;
        return [el, ' '];
      })),
    ]));

  // ---------- 선택 바·상태 표시 ----------
  const selText = h('span', { style: 'flex: 1' });
  const selbar = h('div', { class: 'selbar', hidden: true },
    selText,
    h('button', { class: 'btn', style: 'min-height: 36px; padding: 0 12px', onClick: () => playSelection() }, icon('play', 16), t('viewer.play')),
    h('button', { class: 'btn', style: 'min-height: 36px; padding: 0 12px', disabled: !pkg, onClick: () => openEntry() }, icon('recite', 16), t('viewer.recitation')),
    h('button', { class: 'icon-btn', 'aria-label': t('viewer.clear'), onClick: () => clearSelection() }, icon('close', 20)));
  const status = h('span', { class: 'sub' });

  // ---------- 재생기 ----------
  const opts = () => ({
    locale: getSetting('voice.locale'), voiceId: getSetting('voice.voiceName') || undefined,
    rate: getSetting('voice.rate'), volume: getSetting('voice.volume'), gapMs: getSetting('voice.gapMs'),
  });
  const playIcon = h('span', null, icon('play', 26));
  const playBtn = h('button', { class: 'playbtn', 'aria-label': t('player.play'), onClick: () => togglePlay() }, playIcon);
  const rateBtn = h('button', { class: 'ratebtn', 'aria-label': t('player.rate'), onClick: () => chooseRate() });
  const progressText = h('span');
  const trackFill = h('div', { style: 'width: 0%' });
  const player = new Player({
    getProvider: () => getTTSProvider(getSetting('voice.provider')),
    getOptions: opts,
    onChange: ({ state, item }) => {
      playingIdx = item ? indexOf.get(item.id) : null;
      if (playingIdx !== null) setCurrent(playingIdx, getSetting('viewer.autoScroll'));
      const playing = state === 'playing';
      playIcon.replaceChildren(icon(playing ? 'pause' : 'play', 26));
      playBtn.setAttribute('aria-label', t(playing ? 'player.pause' : 'player.play'));
      paint();
    },
    onError: (err) => toast(t(err.key || 'player.error')),
  });
  const playerbar = h('div', { class: 'playerbar' },
    h('div', { class: 'progress' }, progressText, h('div', { class: 'track' }, trackFill)),
    h('div', { class: 'controls' },
      rateBtn,
      h('button', { class: 'icon-btn', 'aria-label': t('player.prev'), onClick: () => stepSentence(-1) }, icon('prev', 24)),
      playBtn,
      h('button', { class: 'icon-btn', 'aria-label': t('player.next'), onClick: () => stepSentence(1) }, icon('next', 24)),
      h('button', { class: 'icon-btn', 'aria-label': t('player.stop'), onClick: () => player.stop() }, icon('stop', 22))));

  // ---------- 동작 ----------
  function sortedSelection() { return [...selection].sort((a, b) => a - b); }

  function setCurrent(i, scroll) {
    current = i;
    position.change(sentences[i].id);
    if (scroll) spans[i]?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  function paint() {
    setViewerSelection(documentId, sortedSelection().map((i) => sentences[i].id));
    spans.forEach((el, i) => {
      el.classList.toggle('sel', selection.has(i));
      el.classList.toggle('now', i === playingIdx);
    });
    selbar.hidden = selection.size === 0 && mode === 'normal';
    selText.textContent = mode === 'range' ? t('viewer.rangeHint') : mode === 'multi' && selection.size === 0 ? t('viewer.multiHint') : t('viewer.selected', { count: selection.size });
    const pct = Math.round(((current + 1) / total) * 100);
    status.textContent = t('viewer.status', { index: current + 1, total, percent: pct });
    progressText.textContent = `${current + 1}/${total}`;
    trackFill.style.width = pct + '%';
    rateBtn.textContent = `${Number(getSetting('voice.rate')).toFixed(1)}×`;
  }

  /** "암송 콘텐츠" 진입(SRS-CNT-014). 선택 문장은 편집 모드의 새 단계에 미리 채워진다. */
  function openEntry() {
    if (pkg) openRecitationEntry({ pkg, title: doc.title, selectionCount: selection.size });
  }

  function clearSelection() { selection = new Set(); anchor = null; mode = 'normal'; paint(); }

  function selectRange(a, b) {
    selection = new Set();
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) selection.add(i);
  }

  function playItems(idxs) {
    player.play(idxs.map((i) => ({ id: sentences[i].id, text: sentences[i].text })));
  }

  function playSelection() {
    if (selection.size) playItems(sortedSelection());
  }

  function togglePlay() {
    if (player.state === 'idle') {
      if (selection.size) playSelection();
      else playItems(sentences.map((_, i) => i).slice(current));
    } else player.toggle();
  }

  function stepSentence(d) {
    if (player.state !== 'idle') { player.step(d); return; }
    setCurrent(Math.max(0, Math.min(total - 1, current + d)), true);
    spans[current].focus({ preventScroll: true });
    paint();
  }

  function chooseRate() {
    openSheet({
      title: t('player.rate'),
      items: RATES.map((r) => ({ label: `${r.toFixed(1)}×`, onSelect: async () => { await setSetting('voice.rate', r); player.refresh(); paint(); } })),
    });
  }

  function openActions(i) {
    openSheet({
      title: t('viewer.sentenceLabel', { n: i + 1 }),
      items: [
        { label: t('viewer.play'), icon: icon('play', 20), onSelect: () => playItems([i]) },
        { label: t('viewer.playFromHere'), icon: icon('next', 20), onSelect: () => { clearSelection(); playItems(sentences.map((_, k) => k).slice(i)); } },
        { label: t('viewer.selectRange'), onSelect: () => { mode = 'range'; anchor = i; paint(); } },
        { label: t('viewer.selectMulti'), onSelect: () => { mode = 'multi'; paint(); } },
        { label: t('viewer.editStructure'), icon: icon('edit', 20), onSelect: () => { location.hash = `#/doc/${doc.id}/structure/${sentences[i].id}`; } },
      ],
    });
  }

  function onSentence(i, e) {
    if (mode === 'range' && anchor !== null) { selectRange(anchor, i); mode = 'normal'; }
    else if (mode === 'multi' || e.ctrlKey || e.metaKey) { selection.has(i) ? selection.delete(i) : selection.add(i); anchor = i; }
    else if (e.shiftKey && anchor !== null) selectRange(anchor, i);
    else { selection = new Set([i]); anchor = i; openActions(i); }
    setCurrent(i, false);
    paint();
  }

  reader.addEventListener('click', (e) => {
    const el = /** @type {HTMLElement} */ (e.target).closest?.('.s');
    if (el) onSentence(Number(el.dataset.i), e);
  });
  reader.addEventListener('keydown', (e) => {
    const el = /** @type {HTMLElement} */ (e.target).closest?.('.s');
    if (!el) return;
    const i = Number(el.dataset.i);
    if (e.key === 'Enter') { e.preventDefault(); onSentence(i, e); }
    else if (e.shiftKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      const j = Math.max(0, Math.min(total - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
      if (anchor === null) anchor = i;
      selectRange(anchor, j);
      setCurrent(j, false);
      spans[j].focus();
      paint();
    }
  });

  const onKey = (e) => {
    if (document.querySelector('.sheet-scrim')) return;
    const tag = /** @type {HTMLElement} */ (e.target).tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.key === ' ' && !(e.target instanceof HTMLButtonElement)) { e.preventDefault(); togglePlay(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); stepSentence(-1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); stepSentence(1); }
    else if (e.key === 'Escape') { if (selection.size || mode !== 'normal') clearSelection(); else player.stop(); }
  };
  document.addEventListener('keydown', onKey);

  main.replaceChildren(
    h('div', { class: 'viewer' }, appBar({ title: doc.title, sub: status, back: '#/',
      actions: [h('a', { class: 'icon-btn', href: `#/doc/${doc.id}/structure`, 'aria-label': t('viewer.editStructure') }, icon('edit')),
        h('button', { class: 'icon-btn', 'aria-label': t('viewer.recitation'), disabled: !pkg, onClick: () => openEntry() }, icon('recite'))] }), selbar, reader),
    playerbar,
  );
  paint();
  if (current > 0) spans[current].scrollIntoView({ block: 'center' });

  return () => {
    document.removeEventListener('keydown', onKey);
    player.stop();
    position.dispose();
  };
}
