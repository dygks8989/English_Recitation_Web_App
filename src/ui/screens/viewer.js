/**
 * 문서 뷰어(SRS-VWR-001~010)와 재생(SRS-AUD-002~007/009~014: 반복 재생, 잠금 화면 제어).
 * 선택(SRS-VWR-005~007): 문장 탭 = 선택에 추가·해제(점선 밑줄, 화면을 가리는 메뉴 없음), Shift+클릭·Shift+↑/↓·더보기 "범위로 채우기" = 범위.
 *   선택이 있으면 앱바 자리에 아이콘 선택 막대(개수·재생·번역·단어 찾기·암송 콘텐츠·MP3·더보기·닫기)가 겹쳐 뜬다(본문이 밀리지 않음).
 * 문장 번역(SRS-VWR-011): 선택 막대 "번역" = 선택 문장 아래에 한국어 번역을 펼친다(다시 누르면 접기).
 * 키보드: Space 재생/일시정지, ←/→ 이전·다음 문장(페이지 모드에서는 이전·다음 쪽), Esc 선택 해제→정지,
 *         문장에서 Enter=선택, Shift+↑/↓ 범위 확장, Ctrl+F 검색.
 * 목차(장·절 3단계, 접기/펼치기, 현재 장·절 강조), 문서 내 검색, 스크롤/페이지 모드, 원문 표시 설정, 문서 정보 수정.
 * 단어 검색(SRS-DIC-001/008): 단어 길게 누르기·더블클릭 = 단어, 길게 누른 뒤 끌기·마우스 끌기 = 구, 문장 메뉴 "단어 찾기".
 * 마우스 단일 클릭의 선택·문장 메뉴는 더블클릭과 구분하려고 260ms 늦게 처리한다.
 */
import { h, replaceChildren } from '../../core/dom.js';
import { trackOverlay } from '../../core/router.js';
import { t } from '../../core/i18n.js';
import { loadDocument, getPackageByDocument, saveReadingPosition, structure, searchSentences, QUERY_MAX,
  updateDocumentInfo, LIMITS, listNotes, updateNotes, HIGHLIGHT_COLORS, NOTE_MAX, listTranslations, pickTranslation, getReading, setBookmark } from '../../document/index.js';
import { ActivityClock, recordReading } from '../../learning/index.js';
import { translateStored, trSourceLabel, editUserTranslation, openTranslationSheet, copyWholeText } from '../components/sentenceTr.js';
import { Player, getTTSProvider, bindMediaSession, normalizeRepeat, REPEAT_LIMITS } from '../../audio/index.js';
import { AutoSaver, getSetting, setSetting, listAllCategories, categoryMap } from '../../data/index.js';
import { appBar } from '../components/shell.js';
import { icon } from '../components/icons.js';
import { openSheet, toast, confirmDialog, copyText, celebrate } from '../components/feedback.js';
import { setViewerSelection } from '../selection.js';
import { IS_EMBED, sendToHost } from '../../core/embed.js';
import { openRecitationEntry } from './recitationEntry.js';
import { openMp3Dialog } from '../components/mp3Ui.js';
import { attachWordPicker } from '../components/wordPick.js';
import { createPageCurl } from '../components/pageCurl.js';
import { openDictionaryForPick, openWordChooser } from '../components/dictPopup.js';
import { wordTokens, TRANSLATE_MAX_TEXTS } from '../../words/index.js';
import { categoryPicker, categoryNames } from '../components/categoryUi.js';
import { maybeStartTour } from '../components/tutorial.js';

const { chapterLabel } = structure;
const RATES = [0.5, 0.7, 0.8, 0.9, 1.0, 1.2, 1.5, 2.0];
/** 원문 표시 설정 범위(SRS-VWR-010). */
export const READER_LIMITS = Object.freeze({ fontSize: [12, 32, 2], lineHeight: [1.0, 2.5, 0.1] });
const WIDTHS = { narrow: 520, normal: 640, wide: 720 };
/** 스크롤이 멈춘 뒤 현재 위치를 갱신하기까지(SRS-VWR-009 ≤ 0.3초). */
const SCROLL_IDLE_MS = 150;

/**
 * @param {HTMLElement} main
 * @param {string} documentId
 * @param {string} [focusSid] 이 문장으로 바로 이동해 잠깐 강조한다(단어장 문맥 문장 "원문 위치로", SRS-WBK-010).
 * @returns {Promise<() => void>} 정리 함수
 */
export async function renderViewer(main, documentId, focusSid) {
  const data = await loadDocument(documentId);
  if (!data) {
    replaceChildren(main, appBar({ title: t('viewer.notFound'), back: '#/' }));
    return () => {};
  }
  const { items, tree, sentences } = data;
  let doc = data.doc;
  const total = sentences.length;
  const indexOf = new Map(sentences.map((s, i) => [s.id, i]));
  let pkg = await getPackageByDocument(documentId);
  /** 문장 하이라이트·메모(SRS-VWR-012): 문장 ID → 레코드 */
  let notes = await listNotes(documentId).catch(() => new Map());
  let reading = await getReading(documentId).catch(() => null);

  // ---------- 상태 ----------
  /** @type {Set<number>} */
  let selection = new Set();
  let anchor = null;
  /** 펼친 문장 번역(문장 위치 → 번역 요소). */
  /** @type {Map<number, HTMLElement>} */
  const trEls = new Map();
  // 처음 위치: 지정 문장 → 책갈피(읽기를 누르면 책갈피로, v0.35.0 사용자 요구) → 마지막 재생 위치 → 처음.
  // 다 읽은 책갈피(마지막 문장 뒤)는 처음부터 다시 읽도록 쓰지 않는다.
  const bm = reading?.bookmark;
  const bmIdx = bm && !(bm.where === 'after' && indexOf.get(bm.sentence_id) === sentences.length - 1) ? indexOf.get(bm.sentence_id) : undefined;
  let current = indexOf.get(focusSid) ?? bmIdx ?? indexOf.get(pkg?.last_position?.sentence_id) ?? 0;
  let playingIdx = null;

  const position = new AutoSaver((sid) => saveReadingPosition(documentId, sid));

  // 문장 → 속한 장·절(가장 가까운 앞 제목). 목차 강조·상태 표시에 쓴다.
  /** @type {(string|null)[]} */
  const chapterOf = [];
  const chapterById = new Map();
  { let cur = null;
    for (const it of items) {
      if (it.kind === 'chapter') { cur = it.id; chapterById.set(it.id, it); }
      else for (const s of it.sentences) chapterOf[indexOf.get(s.id)] = cur;
    } }

  // ---------- 본문 ----------
  /** @type {HTMLElement[]} */
  const spans = [];
  let pno = 0;
  const reader = h('article', { class: 'reader', lang: 'en', 'aria-label': doc.title },
    items.map((p) => p.kind === 'chapter' ? h(`h${p.level + 1}`, { class: `rh rh${p.level}`, id: `ch-${p.id}` }, chapterLabel(p)) : !p.sentences.length ? null : [
      h('div', { class: 'pno', 'aria-hidden': 'true' }, t('viewer.paragraph', { n: ++pno })),
      h('p', { class: p.block_type === 'list' ? 'li' : p.block_type === 'table' ? 'tr' : null }, p.sentences.flatMap((s, k) => {
        const i = indexOf.get(s.id);
        const el = h('span', { class: 's', tabindex: 0, role: 'button', 'aria-label': `${t('viewer.sentenceLabel', { n: i + 1 })}: ${s.text}`, dataset: { i, n: i + 1 } }, s.text);
        spans[i] = el;
        // 구조 편집의 문장 앞 간격(1 줄바꿈, 2 빈 줄)
        const gap = k > 0 ? s.gap_before || 0 : 0;
        const lead = gap ? [h('br', { class: 'gap' }), gap === 2 ? h('span', { class: 'gap-blank', 'aria-hidden': 'true' }) : null].filter(Boolean) : [];
        if (s.indent) lead.push(h('span', { class: 's-indent', 'aria-hidden': 'true' })); // 문장별 들여쓰기
        return [...lead, el, ' '];
      })),
    ]));

  // ---------- 스크롤 모드의 1단계 장·절 나눔 ----------
  // 스크롤 모드에서 1단계 장·절은 한 장씩 보인다(그 안에서는 스크롤). 다른 장·절로는 끝의 이전·다음 버튼이나
  // 가로 끌기로 종이를 넘기듯 넘어간다. 1단계 장·절이 둘 이상일 때만 나눈다. 페이지 모드는 쪽 단위라 나누지 않는다.
  /** @type {HTMLElement[]} 본문 블록(제목·문단 번호·문단) */
  const blocks = /** @type {HTMLElement[]} */ ([...reader.children]);
  /** 블록·문장이 속한 장·절 번호와 장·절별 문장 범위 [첫 문장, 끝 문장 + 1) */
  const secOfBlock = new Map();
  const spanSec = new Array(total).fill(0);
  const secRange = [];
  {
    let k = 0, has = false;
    for (const b of blocks) {
      if (b.classList.contains('rh1') && has) k++;
      has = true;
      secOfBlock.set(b, k);
      for (const el of b.querySelectorAll('.s')) {
        const i = Number(/** @type {HTMLElement} */ (el).dataset.i);
        spanSec[i] = k;
        const r = secRange[k] || (secRange[k] = [i, i + 1]);
        r[0] = Math.min(r[0], i); r[1] = Math.max(r[1], i + 1);
      }
    }
    for (let j = 0; j <= k; j++) if (!secRange[j]) secRange[j] = [j ? secRange[j - 1][1] : 0, j ? secRange[j - 1][1] : 0];
  }
  const secCount = secRange.length;
  let secIdx = spanSec[current] ?? 0;
  const secNo = h('span', { class: 'sec-no', 'aria-live': 'polite' });
  const secPrev = h('button', { class: 'btn ghost sec-btn', onClick: () => turnPage(-1) }, icon('back', 18), t('viewer.prevSection'));
  const secNext = h('button', { class: 'btn ghost sec-btn', onClick: () => turnPage(1) }, t('viewer.nextSection'), icon('chevron', 18));
  const secFoot = h('nav', { class: 'sec-foot', 'aria-label': t('viewer.sectionNav'), hidden: true }, secPrev, secNo, secNext);
  reader.append(secFoot);

  // ---------- 선택 바·상태 표시 ----------
  // 아이콘 선택 막대: 글자는 선택 개수만, 이름은 aria-label·title로(SRS-VWR-005, USA-004)
  const selText = h('span', { class: 'sel-count', 'aria-live': 'polite' });
  // 선택 도구는 아이콘 아래에 짧은 이름을 붙인다(아이콘만으로는 뜻을 짐작하기 어렵다). 닫기는 아이콘만.
  const selBtn = (name, key, onClick, extra = {}, cap = '') => h('button', { class: 'icon-btn' + (cap ? ' cap-btn' : ''), 'aria-label': t(key), title: t(key), onClick, ...extra },
    icon(name, cap ? 20 : 22), cap ? h('span', { class: 'cap', 'aria-hidden': 'true' }, t(cap)) : null);
  const trBtn = selBtn('translate', 'viewer.translate', () => translateSelection(), { 'aria-pressed': 'false' }, 'viewer.cap.translate');
  const moreSelBtn = selBtn('more', 'viewer.selMore', () => openSelMore(), { 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, 'viewer.cap.more');
  const hlBtn = selBtn('highlight', 'viewer.highlight', () => openPalette(), { 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, 'viewer.cap.highlight');
  const bmBtn = selBtn('bookmark', 'viewer.bookmark', () => openBookmarkMenu(), { 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, 'viewer.cap.bookmark');
  const selbar = h('div', { class: 'selbar vsel', hidden: true, role: 'toolbar', 'aria-label': t('viewer.selTools') },
    selBtn('close', 'viewer.clear', () => clearSelection()),
    selText,
    h('span', { class: 'spacer' }),
    selBtn('play', 'viewer.play', () => playSelection(), {}, 'viewer.cap.play'),
    hlBtn,
    trBtn,
    selBtn('book', 'viewer.lookup', () => chooseWord(anchor ?? sortedSelection()[0]), {}, 'viewer.cap.lookup'),
    selBtn('note', 'viewer.note', () => editNote(sortedSelection()[0]), {}, 'viewer.cap.note'),
    bmBtn,
    // 요약정리 화면 안 뷰어: 고른 문장을 옆 편집 창에 넣는다(v0.36.0).
    IS_EMBED ? selBtn('plus', 'viewer.toSummary', () => { sendToHost({ type: 'sum-insert', text: sortedSelection().map((i) => sentences[i].text).join(' ') }); clearSelection(); }, {}, 'viewer.cap.toSummary') : null,
    moreSelBtn);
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
  const roundText = h('span', { class: 'round', 'aria-live': 'polite' });
  const trackFill = h('div', { style: 'width: 0%' });
  const repeatBadge = h('span', { class: 'repeat-badge' });
  const repeatBtn = h('button', { class: 'icon-btn repeat-btn', 'aria-label': t('player.repeat'), onClick: () => chooseRepeat() }, icon('repeat', 22), repeatBadge);
  // 잠금 화면·알림 영역 제어(AUD-014)
  const media = bindMediaSession({
    album: doc.title,
    onPlay: () => { if (player.state === 'paused') player.resume(); else if (player.state === 'idle') togglePlay(); },
    onPause: () => player.pause(),
    onPrev: () => stepSentence(-1),
    onNext: () => stepSentence(1),
    onStop: () => player.stop(),
  });
  const player = new Player({
    getProvider: () => getTTSProvider(getSetting('voice.provider')),
    getOptions: opts,
    onChange: ({ state, item, round, rounds }) => {
      media.update({ state, item, round, rounds, artist: doc.author || doc.title });
      // 반복 회차 표시(AUD-009 ②): 반복 중일 때만 "반복 3/10", 무한이면 "반복 3/∞"
      roundText.textContent = state !== 'idle' && rounds !== 1 ? t('player.round', { round, rounds: rounds === 0 ? '∞' : rounds }) : '';
      const playing = state === 'playing';
      const at = item ? indexOf.get(item.id) : null;
      if (at != null && at !== playingIdx) setCurrent(at, getSetting('viewer.autoScroll'));
      playingIdx = at;
      // 읽는 동안에만 글자 색으로 표시한다(일시 정지·정지 시 표시 없음).
      reader.classList.toggle('reading', playing);
      replaceChildren(playIcon, icon(playing ? 'pause' : 'play', 26));
      playBtn.setAttribute('aria-label', t(playing ? 'player.pause' : 'player.play'));
      paint();
    },
    onError: (err) => toast(t(err.key || 'player.error')),
  });
  player.setRepeat({ count: getSetting('viewer.repeatCount'), mode: getSetting('viewer.repeatMode') });
  const playerbar = h('div', { class: 'playerbar' },
    h('div', { class: 'progress' }, progressText, roundText, h('div', { class: 'track' }, trackFill)),
    h('div', { class: 'controls' },
      rateBtn,
      repeatBtn,
      h('button', { class: 'icon-btn', 'aria-label': t('player.prev'), onClick: () => stepSentence(-1) }, icon('prev', 24)),
      playBtn,
      h('button', { class: 'icon-btn', 'aria-label': t('player.next'), onClick: () => stepSentence(1) }, icon('next', 24)),
      h('button', { class: 'icon-btn', 'aria-label': t('player.stop'), onClick: () => player.stop() }, icon('stop', 22))));

  // ---------- 동작 ----------
  function sortedSelection() { return [...selection].sort((a, b) => a - b); }

  function setCurrent(i, scroll) {
    current = i;
    position.change(sentences[i].id);
    if (scroll) reveal(spans[i], 'center');
  }

  /** 요소가 보이게 한다. 페이지 모드는 쪽 단위로, 스크롤 모드는 부드럽게. */
  function reveal(el, block = 'center') {
    if (!el) return;
    quietScroll();
    if (paged) showElement(el);
    else { const moved = ensureSection(el); el.scrollIntoView({ block, behavior: block === 'start' || moved ? 'auto' : 'smooth' }); }
  }

  function paint() {
    setViewerSelection(documentId, sortedSelection().map((i) => sentences[i].id));
    spans.forEach((el, i) => {
      el.classList.toggle('sel', selection.has(i));
      el.classList.toggle('now', i === playingIdx);
    });
    selbar.hidden = selection.size === 0;
    // 선택 중에는 기기 뒤로 가기 = 선택 해제
    if (selection.size && !selUntrack) selUntrack = trackOverlay(clearSelection);
    else if (!selection.size && selUntrack) { selUntrack(); selUntrack = null; }
    selText.textContent = String(selection.size);
    selText.setAttribute('aria-label', t('viewer.selected', { count: selection.size }));
    trBtn.setAttribute('aria-pressed', String(selection.size > 0 && [...selection].every((i) => trEls.has(i))));
    const pct = Math.round(((current + 1) / total) * 100);
    const ch = chapterById.get(chapterOf[current]);
    status.textContent = ch ? t('viewer.statusChapter', { chapter: chapterLabel(ch), index: current + 1, total, percent: pct })
      : t('viewer.status', { index: current + 1, total, percent: pct });
    paintTocCurrent(ch?.id ?? null);
    progressText.textContent = `${current + 1}/${total}`;
    trackFill.style.width = pct + '%';
    rateBtn.textContent = `${Number(getSetting('voice.rate')).toFixed(1)}×`;
    const rp = player.repeat;
    repeatBadge.textContent = rp.count === 1 ? '' : rp.count === 0 ? '∞' : String(rp.count);
    repeatBtn.setAttribute('aria-pressed', String(rp.count !== 1));
    repeatBtn.setAttribute('aria-label', rp.count === 1 ? t('player.repeat') : t('player.repeatOn', { mode: t(`player.repeatMode.${rp.mode}`), n: rp.count === 0 ? '∞' : rp.count }));
  }

  /** "암송 콘텐츠" 진입(SRS-CNT-014). 선택 문장은 편집 모드의 새 단계에 미리 채워진다. */
  function openEntry() {
    if (pkg) openRecitationEntry({ pkg, title: doc.title, selectionCount: selection.size });
  }

  /** 문장 위치(인덱스) 목록의 MP3를 만든다(SRS-MP3-002/003). */
  function makeMp3(idxs) {
    if (!idxs.length) return;
    player.stop();
    openMp3Dialog({ title: doc.title, documentId, sentences: idxs.map((k) => ({ id: sentences[k].id, text: sentences[k].text, seq: k + 1 })) });
  }

  /** @type {(() => void) | null} */
  let selUntrack = null;
  let menuUntrack = () => {};
  let tocUntrack = () => {};
  let searchUntrack = () => {};
  function clearSelection() { selection = new Set(); anchor = null; closeSelMore(); paint(); }

  // ---------- 선택 막대 더보기(작은 메뉴, 화면을 덮지 않음) ----------
  let selMenu = null;
  function closeSelMore() {
    if (!selMenu) return;
    menuUntrack();
    selMenu.remove(); selMenu = null;
    moreSelBtn.setAttribute('aria-expanded', 'false');
    hlBtn.setAttribute('aria-expanded', 'false');
    bmBtn.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', onMenuOutside, true);
  }
  function onMenuOutside(e) { if (selMenu && !selMenu.contains(e.target) && !moreSelBtn.contains(e.target) && !hlBtn.contains(e.target) && !bmBtn.contains(e.target)) closeSelMore(); }

  // ---------- 책갈피·독해율·완독(SRS-VWR-013) ----------
  /** @type {HTMLElement | null} */
  let bmEl = null;
  const order = sentences.map((x) => x.id);
  /** 책갈피 표시: 문장 앞이나 뒤(번역·메모 표시 뒤)에 작은 리본. */
  function paintBookmark() {
    bmEl?.remove(); bmEl = null;
    const b = reading?.bookmark;
    const i = b ? indexOf.get(b.sentence_id) : undefined;
    if (i == null || !spans[i]) return;
    bmEl = h('span', { class: 'bm-mark ' + b.where, role: 'note', 'aria-label': t(b.where === 'after' ? 'viewer.bmAfterLabel' : 'viewer.bmBeforeLabel', { n: i + 1, rate: reading.rate }) },
      icon('bookmark', 14), h('span', { 'aria-hidden': 'true' }, t('viewer.bmMark', { rate: reading.rate })));
    if (b.where === 'before') spans[i].before(bmEl);
    else {
      let at = spans[i];
      while (at.nextElementSibling && (at.nextElementSibling.classList.contains('s-tr') || at.nextElementSibling.classList.contains('note-mark'))) at = /** @type {HTMLElement} */ (at.nextElementSibling);
      at.after(bmEl);
    }
  }
  async function putBookmark(where) {
    const i = anchor ?? sortedSelection()[0];
    if (i == null) return;
    try {
      const r = await setBookmark(documentId, where ? { sentence_id: sentences[i].id, where } : null, order);
      reading = r.record;
      paintBookmark();
      if (tocOpen) paintTocBookmark();
      clearSelection();
      if (r.finished) { celebrate(); toast(t('viewer.bmFinished', { n: reading.completions }), 4000); }
      else toast(where ? t('viewer.bmSaved', { rate: reading.rate }) : t('viewer.bmRemoved'));
    } catch { toast(t('error.save')); }
  }
  function openBookmarkMenu() {
    if (selMenu) { const was = selMenu.classList.contains('bm-menu'); closeSelMore(); if (was) return; }
    const item = (name, key, where, disabled = false) => h('button', { class: 'menu-item', role: 'menuitem', disabled,
      onClick: () => { closeSelMore(); putBookmark(where); } }, icon(name, 20), t(key));
    selMenu = h('div', { class: 'sel-menu bm-menu', role: 'menu', 'aria-label': t('viewer.bookmark') },
      item('up', 'viewer.bmBefore', 'before'), item('down', 'viewer.bmAfter', 'after'),
      item('close', 'viewer.bmRemove', null, !reading?.bookmark),
      reading?.completions ? h('p', { class: 'small muted', style: 'margin: 4px 12px 6px' }, t('viewer.bmCount', { n: reading.completions })) : null);
    selbar.append(selMenu);
    bmBtn.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', onMenuOutside, true);
    menuUntrack = trackOverlay(closeSelMore);
    /** @type {HTMLElement} */ (selMenu.querySelector('button'))?.focus();
  }
  function goBookmark() {
    const b = reading?.bookmark;
    const i = b ? indexOf.get(b.sentence_id) : undefined;
    if (i == null) return;
    current = i; reveal(spans[i], 'center'); spans[i].focus({ preventScroll: true }); paint();
  }

  // ---------- 읽은 시간(SRS-STA-012): 화면을 보며 조작(스크롤·탭·키)하거나 재생 중인 시간을 학습 시간으로 기록 ----------
  const readClock = new ActivityClock();
  let readStart = new Date().toISOString();
  const markRead = () => { if (document.visibilityState === 'visible') readClock.mark(); };
  async function flushRead() {
    markRead();
    const seconds = readClock.activeSeconds;
    const startedAt = readStart;
    readClock.reset();
    readStart = new Date().toISOString();
    if (!pkg) return;
    await recordReading({ packageId: pkg.id, documentId, name: doc.title, startedAt, endedAt: readStart, seconds }).catch(() => {});
  }
  const onVisibility = () => { if (document.visibilityState === 'hidden') flushRead(); else { readClock.reset(); readStart = new Date().toISOString(); } };
  document.addEventListener('visibilitychange', onVisibility);
  for (const ev of ['pointerdown', 'keydown', 'wheel', 'scroll']) addEventListener(ev, markRead, { passive: true, capture: true });
  const readTimer = setInterval(() => { if (player.state === 'playing') markRead(); }, 20000);
  const readFlushTimer = setInterval(flushRead, 5 * 60000);

  // ---------- 하이라이트·메모(SRS-VWR-012) ----------
  /** @type {Map<number, HTMLElement>} 메모 표시(문장 뒤 작은 아이콘) */
  const noteEls = new Map();
  /** 문장 하나(없으면 전체)의 하이라이트 색·메모 표시를 그린다. */
  function paintNotes(only) {
    for (const i of only ?? sentences.map((_, k) => k)) {
      const el = spans[i];
      if (!el) continue;
      const r = notes.get(sentences[i].id);
      for (const c of HIGHLIGHT_COLORS) el.classList.toggle(`hl-${c}`, r?.color === c);
      el.classList.toggle('hl', !!r?.color);
      const has = !!r?.note;
      if (has && !noteEls.has(i)) {
        const b = h('button', { class: 'note-mark', lang: 'ko', 'aria-label': t('viewer.noteOpen', { n: i + 1 }), title: t('viewer.note'),
          onClick: (e) => { e.stopPropagation(); editNote(i); } }, icon('note', 14));
        el.after(b);
        noteEls.set(i, b);
      } else if (!has && noteEls.has(i)) { noteEls.get(i).remove(); noteEls.delete(i); }
    }
  }
  async function saveNotes(idxs, patch) {
    const ids = idxs.map((i) => sentences[i].id);
    try {
      await updateNotes(documentId, ids, patch);
      notes = await listNotes(documentId);
      paintNotes(idxs);
    } catch { toast(t('error.save')); }
  }
  /** 하이라이트 색 고르기: 선택 막대 아래 작은 팔레트. 고르면 적용하고 선택을 푼다. */
  function openPalette() {
    if (selMenu) { const was = selMenu.classList.contains('palette'); closeSelMore(); if (was) return; }
    const idxs = sortedSelection();
    const cur = new Set(idxs.map((i) => notes.get(sentences[i].id)?.color || ''));
    const done = async (color) => { closeSelMore(); await saveNotes(idxs, { color }); clearSelection(); toast(t(color ? 'viewer.highlighted' : 'viewer.highlightRemoved', { n: idxs.length })); };
    selMenu = h('div', { class: 'sel-menu palette', role: 'menu', 'aria-label': t('viewer.highlight') },
      h('div', { class: 'hl-swatches' }, HIGHLIGHT_COLORS.map((c) => h('button', { class: `hl-swatch hl-${c}`, role: 'menuitemradio', 'aria-checked': String(cur.size === 1 && cur.has(c)),
        'aria-label': t(`viewer.hl.${c}`), title: t(`viewer.hl.${c}`), onClick: () => done(c) }))),
      h('button', { class: 'menu-item', role: 'menuitem', disabled: !idxs.some((i) => notes.get(sentences[i].id)?.color), onClick: () => done(null) }, icon('close', 20), t('viewer.highlightRemove')));
    selbar.append(selMenu);
    hlBtn.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', onMenuOutside, true);
    menuUntrack = trackOverlay(closeSelMore);
    /** @type {HTMLElement} */ (selMenu.querySelector('button'))?.focus();
  }
  /** 메모 쓰기·고치기. 비우고 저장하면 메모를 지운다. */
  async function editNote(i) {
    const r = notes.get(sentences[i].id);
    const ta = h('textarea', { id: 'note-text', class: 'textarea', maxlength: NOTE_MAX, rows: 5, placeholder: t('viewer.notePlaceholder') }, r?.note || '');
    queueMicrotask(() => ta.focus());
    const ok = await confirmDialog({
      title: t('viewer.noteTitle', { n: i + 1 }),
      content: h('div', { class: 'stack', style: 'gap: 8px' },
        h('p', { class: 'note-quote', lang: 'en' }, sentences[i].text),
        h('label', { for: 'note-text', class: 'visually-hidden' }, t('viewer.note')), ta,
        h('span', { class: 'small muted' }, t('viewer.noteHint'))),
      confirmLabel: t('common.save'),
    });
    if (!ok) return;
    await saveNotes([i], { note: ta.value });
    clearSelection();
    toast(t(ta.value.trim() ? 'viewer.noteSaved' : 'viewer.noteRemoved'));
  }
  /** 하이라이트·메모 목록: 문서 순, 누르면 그 문장으로 간다. */
  function openNotesList() {
    const rows = sentences.map((s, i) => ({ i, r: notes.get(s.id) })).filter((x) => x.r);
    openSheet({
      title: t('viewer.notesList'),
      sub: rows.length ? t('viewer.notesCount', { n: rows.length }) : t('viewer.notesEmpty'),
      closeLabel: t('common.close'),
      items: rows.map(({ i, r }) => ({
        icon: h('span', { class: `swatch-dot${r.color ? ` hl-${r.color}` : ''}`, 'aria-hidden': 'true' }, r.color ? null : icon('note', 14)),
        label: `${i + 1}. ${sentences[i].text}`,
        desc: r.note || t(`viewer.hl.${r.color}`),
        onSelect: () => { current = i; reveal(spans[i], 'center'); spans[i].focus({ preventScroll: true }); paint(); },
      })),
    });
  }
  function openSelMore() {
    if (selMenu) { closeSelMore(); return; }
    const idxs = sortedSelection();
    const gaps = idxs.length > 1 && idxs.at(-1) - idxs[0] + 1 > idxs.length;
    const first = idxs[0];
    const item = (name, key, onClick, disabled = false) => h('button', { class: 'menu-item', role: 'menuitem', disabled,
      onClick: () => { closeSelMore(); onClick(); } }, icon(name, 20), t(key));
    selMenu = h('div', { class: 'sel-menu', role: 'menu', 'aria-label': t('viewer.selMore') },
      item('copy', 'common.copy', () => { copyText(idxs.map((k) => sentences[k].text).join(' ')); }),
      item('edit', 'translate.mineAdd', async () => {
        const i = anchor ?? first;
        const saved = await listTranslations(documentId).catch(() => new Map());
        const cur = pickTranslation(saved.get(sentences[i].id), sentences[i].text);
        const next = await editUserTranslation({ documentId, sentence: sentences[i], current: cur, title: t('translate.mineTitleN', { n: i + 1 }) });
        if (next !== undefined && trEls.has(i)) paintTr(i, next);
      }),
      item('next', 'viewer.playFromHere', () => { const from = first; clearSelection(); playItems(sentences.map((_, k) => k).slice(from)); }),
      item('download', 'mp3.title', () => makeMp3(sortedSelection())),
      item('learn', 'viewer.recitation', () => openEntry(), !pkg),
      item('range', 'viewer.fillRange', () => { selectRange(idxs[0], idxs.at(-1)); paint(); }, !gaps),
      item('edit', 'viewer.editStructure', () => { location.hash = `#/doc/${doc.id}/structure/${sentences[anchor ?? first].id}`; }));
    selbar.append(selMenu);
    moreSelBtn.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', onMenuOutside, true);
    menuUntrack = trackOverlay(closeSelMore);
    /** @type {HTMLElement} */ (selMenu.querySelector('button:not([disabled])'))?.focus();
  }

  // ---------- 문장 번역(SRS-VWR-011): 선택 문장 아래에 펼친다 ----------
  function removeTr(i) { trEls.get(i)?.remove(); trEls.delete(i); }
  /** 번역 한 줄: 번역문 + 출처(내 번역/공급자) + 내 번역 쓰기·고치기 단추. */
  function paintTr(i, tr) {
    const el = trEls.get(i);
    if (!el) return;
    el.removeAttribute('aria-busy');
    el.classList.toggle('mine', tr?.source === 'user');
    replaceChildren(el, tr ? h('span', { class: 's-tr-text' }, tr.text) : h('span', { class: 's-tr-text muted' }, t('translate.none')), ' ',
      tr ? h('span', { class: 's-tr-src' }, trSourceLabel(tr)) : null,
      h('button', { class: 's-tr-edit', type: 'button', 'aria-label': t(tr?.source === 'user' ? 'translate.mineEdit' : 'translate.mineAdd'), title: t(tr?.source === 'user' ? 'translate.mineEdit' : 'translate.mineAdd'),
        onClick: async (e) => {
          e.stopPropagation();
          const next = await editUserTranslation({ documentId, sentence: sentences[i], current: tr, title: t('translate.mineTitleN', { n: i + 1 }) });
          if (next !== undefined) paintTr(i, next);
        } }, icon('edit', 16)));
  }
  async function translateSelection() {
    const idxs = sortedSelection();
    if (!idxs.length) return;
    // 모두 펼쳐져 있으면 접는다.
    if (idxs.every((i) => trEls.has(i))) { idxs.forEach(removeTr); paint(); return; }
    let todo = idxs.filter((i) => !trEls.has(i));
    if (todo.length > TRANSLATE_MAX_TEXTS) { toast(t('translate.tooMany', { n: TRANSLATE_MAX_TEXTS })); todo = todo.slice(0, TRANSLATE_MAX_TEXTS); }
    for (const i of todo) {
      const el = h('span', { class: 's-tr', lang: 'ko', role: 'note', 'aria-busy': 'true' }, h('span', { class: 's-tr-text muted' }, t('translate.loading')));
      spans[i].after(el);
      trEls.set(i, el);
    }
    paint();
    // 내 번역 → 저장된 기계 번역(원문·내 사전 반영 글이 같을 때) → 새 번역(저장). 번역문에는 내 사전 뜻이 들어가 있다.
    const r = await translateStored(documentId, todo.map((i) => sentences[i]), pkg ? (pkg.categories || []) : undefined,
      { onPart: (m) => todo.forEach((i) => { if (m.has(sentences[i].id)) paintTr(i, m.get(sentences[i].id)); }) });
    if (r.error) {
      const left = todo.filter((i) => !r.map.has(sentences[i].id));
      left.forEach(removeTr);
      paint();
      toast(t(r.error === 'quota' ? 'translate.quota' : 'translate.unavailable'), 5000);
    }
  }

  function selectRange(a, b) {
    selection = new Set();
    for (let i = Math.min(a, b); i <= Math.max(a, b) && selection.size < SELECT_MAX; i++) selection.add(i);
  }

  /** 지금 재생 목록(선택 재생일 때만, 문장 ID를 이은 값). */
  let playingKey = '';
  function playItems(idxs, fromSelection = false) {
    backgroundNotice();
    playingKey = fromSelection ? idxs.map((i) => sentences[i].id).join() : '';
    player.play(idxs.map((i) => ({ id: sentences[i].id, text: sentences[i].text })));
  }

  function playSelection() {
    if (selection.size) playItems(sortedSelection(), true);
  }

  /** 브라우저 내장 TTS는 화면이 꺼지면 멈출 수 있음을 처음 재생할 때 한 번 알린다(AUD-014 ③, 기기당 한 번). */
  function backgroundNotice() {
    if (getSetting('voice.provider') !== 'webspeech') return;
    try {
      if (localStorage.getItem('recitation.bgNotice')) return; // 기기에서 처음 재생할 때 한 번만
      localStorage.setItem('recitation.bgNotice', '1');
    } catch { /* 저장소 차단 */ }
    toast(t('player.bgNotice'), 6000);
  }

  /** 반복 설정(AUD-009~011): 방식(문장별 n회 후 다음 / 범위 전체)과 횟수(1~99, ∞). */
  async function chooseRepeat() {
    const cur = normalizeRepeat({ count: getSetting('viewer.repeatCount'), mode: getSetting('viewer.repeatMode') });
    let modeV = cur.mode;
    const seg = h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': t('player.repeatMode') });
    const paintSeg = () => seg.querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === modeV)));
    seg.append(...['each', 'range'].map((v) => h('button', { type: 'button', role: 'radio', dataset: { v }, onClick: () => { modeV = v; paintSeg(); } }, t(`player.repeatMode.${v}`))));
    paintSeg();
    const count = h('input', { id: 'rp-n', class: 'input', type: 'number', min: REPEAT_LIMITS.min, max: REPEAT_LIMITS.max, step: 1, inputmode: 'numeric', value: cur.count || 1 });
    const inf = h('input', { type: 'checkbox', checked: cur.count === 0, onChange: () => { count.disabled = inf.checked; } });
    count.disabled = inf.checked;
    const box = h('div', { class: 'dialog-body stack', style: 'gap: 10px' },
      h('span', { class: 'small muted' }, t('player.repeatHelp')),
      seg,
      h('div', { class: 'field' }, h('label', { for: 'rp-n' }, t('player.repeatCount')), count),
      h('label', { class: 'toggle' }, t('player.repeatInfinite'), inf));
    const ok = await confirmDialog({ title: t('player.repeat'), content: box, confirmLabel: t('common.ok'),
      onConfirm: () => inf.checked || count.reportValidity() });
    if (!ok) return;
    const next = normalizeRepeat({ count: inf.checked ? 0 : Number(count.value), mode: modeV });
    await setSetting('viewer.repeatCount', next.count);
    await setSetting('viewer.repeatMode', next.mode);
    player.setRepeat(next);
    paint();
  }

  function togglePlay() {
    backgroundNotice();
    // 선택이 지금 재생 목록과 다르면(재생 중 선택을 바꿈) 이어 재생이 아니라 새 선택을 처음부터 재생한다.
    if (player.state !== 'idle' && selection.size && sortedSelection().map((k) => sentences[k].id).join() !== playingKey) { playSelection(); return; }
    if (player.state === 'idle') {
      if (selection.size) playSelection();
      else playItems(sentences.map((_, i) => i).slice(current));
    } else player.toggle();
  }

  function stepSentence(d) {
    if (player.state !== 'idle') { player.step(d); return; }
    if (!total) return;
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

  let actionTimer = 0;
  /** 마우스 클릭으로 미뤄 둔 토글의 문장 위치(-1 = 없음). */
  let pendingIdx = -1;
  /** 최대 선택 문장 수(SRS-VWR-007 ②). */
  const SELECT_MAX = 1000;
  function onSentence(i, e) {
    clearTimeout(actionTimer);
    // 다른 문장을 빨리 이어 누르면 미뤄 둔 토글을 바로 적용한다(같은 문장이면 더블클릭일 수 있어 다시 미룸).
    if (pendingIdx >= 0 && pendingIdx !== i) toggleOne(pendingIdx);
    pendingIdx = -1;
    if (e.shiftKey && anchor !== null) { selectRange(anchor, i); setCurrent(i, false); paint(); return; }
    // 마우스 단일 클릭은 더블클릭(단어 검색)과 구분하려고 잠시 미룬다. 더블클릭이면 단어 선택이 타이머를 취소한다.
    if (e.pointerType === 'mouse' && !(e.ctrlKey || e.metaKey)) {
      pendingIdx = i;
      actionTimer = setTimeout(() => { pendingIdx = -1; toggleOne(i); }, 260);
      return;
    }
    toggleOne(i);
  }

  /** 탭한 문장을 선택에 추가하거나 해제한다(SRS-VWR-005/007). */
  function toggleOne(i) {
    // 선택 문장을 재생(또는 일시 정지) 중에 선택 밖의 다른 문장을 누르면 그 문장으로 바꾼다: 선택을 그 문장 하나로 하고,
    // 재생 중이면 바로 그 문장을 재생한다(반복 재생 중 다른 문장으로 넘어가기). 전체 재생 중의 탭은 선택만 한다.
    if (player.state !== 'idle' && playingKey && !selection.has(i)) {
      selection = new Set([i]);
      anchor = i;
      setCurrent(i, false);
      if (player.state === 'playing') playSelection();
      else player.stop();
      paint();
      return;
    }
    if (selection.has(i)) {
      selection.delete(i);
      if (anchor === i) anchor = selection.size ? sortedSelection().at(-1) : null;
    } else {
      if (selection.size >= SELECT_MAX) { toast(t('viewer.selectMax', { n: SELECT_MAX })); return; }
      selection.add(i);
      anchor = i;
    }
    if (!selection.size) closeSelMore();
    setCurrent(i, false);
    paint();
  }

  // ---------- 단어·구 검색(SRS-DIC-001/008) ----------
  // 사용자 사전은 이 패키지 카테고리에 맞는 항목만 쓴다(SRS-DIC-009).
  const lookupOpts = (i) => ({ sentenceId: sentences[i].id, documentId, categories: pkg?.categories || [] });
  const picker = attachWordPicker(reader, {
    selector: '.s',
    getText: (el) => sentences[Number(el.dataset.i)].text,
    onPick: (pick) => { clearTimeout(actionTimer); pendingIdx = -1; openDictionaryForPick(pick, lookupOpts(Number(pick.el.dataset.i))); },
  });
  function chooseWord(i) {
    const text = sentences[i].text;
    openWordChooser(text, wordTokens(text), (from, to, tokens) => openDictionaryForPick({ text, tokens, from, to }, lookupOpts(i)));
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
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); openSearch(); return; }
    const tag = /** @type {HTMLElement} */ (e.target).tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.key === ' ' && !(e.target instanceof HTMLButtonElement)) { e.preventDefault(); togglePlay(); }
    else if (e.key === 'ArrowLeft' || (paged && e.key === 'PageUp')) { e.preventDefault(); paged ? turnPage(-1) : stepSentence(-1); }
    else if (e.key === 'ArrowRight' || (paged && e.key === 'PageDown')) { e.preventDefault(); paged ? turnPage(1) : stepSentence(1); }
    else if (e.key === 'Escape') {
      if (tocOpen && !wideToc()) closeToc();
      else if (selMenu) { closeSelMore(); moreSelBtn.focus(); }
      else if (selection.size) clearSelection(); else player.stop();
    }
  };
  document.addEventListener('keydown', onKey);

  // ---------- 목차(SRS-VWR-003/004) ----------
  let tocOpen = false;
  /** @type {Map<string, HTMLElement>} */
  const tocItems = new Map();
  const collapsed = new Set();
  const wideToc = () => matchMedia('(min-width: 1200px)').matches;
  const tocList = h('ul', { class: 'toc-tree', role: 'tree', 'aria-label': t('viewer.toc') });
  function tocNode(n) {
    const hasKids = n.children.length > 0;
    const open = !collapsed.has(n.id);
    const btn = h('button', { class: 'toc-link', dataset: { id: n.id }, onClick: () => jumpChapter(n) }, n.label || t('struct.untitled'));
    tocItems.set(n.id, btn);
    return h('li', { role: 'treeitem', 'aria-expanded': hasKids ? String(open) : null, class: `lv${n.level}` },
      h('div', { class: 'toc-row' },
        hasKids ? h('button', { class: 'icon-btn sm toc-fold', 'aria-label': t(open ? 'viewer.tocCollapse' : 'viewer.tocExpand', { name: n.label }),
          onClick: () => { open ? collapsed.add(n.id) : collapsed.delete(n.id); paintToc(); } }, icon(open ? 'down' : 'chevron', 16)) : h('span', { class: 'toc-fold' }),
        btn),
      hasKids && open ? h('ul', { role: 'group' }, n.children.map(tocNode)) : null);
  }
  function paintToc() {
    tocItems.clear();
    replaceChildren(tocList, ...tree.map(tocNode));
    paintTocCurrent(chapterOf[current] ?? null);
    paintTocBookmark();
  }
  // 책갈피 위치: 목차 맨 위에 바로 가기 줄, 책갈피가 있는 장·절(접혀 있으면 보이는 가장 가까운 상위) 옆에 리본.
  const tocBm = h('div', { class: 'toc-bm-row' });
  function paintTocBookmark() {
    const b = reading?.bookmark;
    const i = b ? indexOf.get(b.sentence_id) : undefined;
    tocItems.forEach((el) => el.parentElement?.querySelector('.toc-bm')?.remove());
    if (i == null) { replaceChildren(tocBm); tocBm.hidden = true; return; }
    tocBm.hidden = false;
    replaceChildren(tocBm, h('button', { class: 'toc-bm-go', onClick: () => { if (!wideToc()) closeToc(); goBookmark(); } },
      icon('bookmark', 18), h('span', null, t('viewer.tocBm', { n: i + 1, rate: reading.rate })),
      reading.completions ? h('span', { class: 'small muted' }, t('viewer.bmCount', { n: reading.completions })) : null));
    for (let c = chapterOf[i]; c; c = findNode(c)?.parent) {
      const el = tocItems.get(c);
      // 장·절 옆 리본을 누르면 책갈피 위치로 간다(장·절 처음이 아니라).
      if (el) { el.after(h('button', { class: 'icon-btn sm toc-bm', 'aria-label': t('viewer.bmGo'), title: t('viewer.bmGo'), onClick: () => { if (!wideToc()) closeToc(); goBookmark(); } }, icon('bookmark', 16))); break; }
    }
  }
  function paintTocCurrent(id) {
    // 현재 장·절과 그 상위를 강조(SRS-VWR-009).
    const chain = new Set();
    for (let c = id; c; c = findNode(c)?.parent) chain.add(c);
    tocItems.forEach((el, cid) => {
      el.classList.toggle('in', chain.has(cid));
      if (cid === id) el.setAttribute('aria-current', 'location'); else el.removeAttribute('aria-current');
    });
  }
  const nodeIndex = new Map();
  (function walk(ns) { for (const n of ns) { nodeIndex.set(n.id, n); walk(n.children); } })(tree);
  const findNode = (id) => nodeIndex.get(id);
  function jumpChapter(n) {
    const el = reader.querySelector(`#ch-${CSS.escape(n.id)}`);
    if (!wideToc()) closeToc();
    if (n.firstSentence != null && indexOf.has(n.firstSentence)) { current = indexOf.get(n.firstSentence); position.change(n.firstSentence); }
    reveal(el, 'start');
    paint();
    spans[current]?.focus({ preventScroll: true });
  }
  const tocScrim = h('div', { class: 'toc-scrim', hidden: true, onClick: () => closeToc() });
  const tocPanel = h('aside', { class: 'toc-panel', hidden: true, 'aria-label': t('viewer.toc') },
    h('div', { class: 'toc-head' }, h('h2', null, t('viewer.toc')), h('span', { class: 'small muted' }, t('viewer.tocCount', { n: nodeIndex.size })),
      h('span', { class: 'spacer' }), h('button', { class: 'icon-btn', 'aria-label': t('common.close'), onClick: () => closeToc() }, icon('close', 20))),
    tocBm,
    tree.length ? tocList : h('p', { class: 'small muted', style: 'padding: 0 16px' }, t('viewer.tocEmpty')));
  function openToc() {
    tocOpen = true; tocPanel.hidden = false; tocScrim.hidden = wideToc();
    viewer.classList.add('toc-on');
    paintToc();
    if (!wideToc()) tocUntrack = trackOverlay(closeToc);
    (tocPanel.querySelector('[aria-current]') || tocPanel.querySelector('button'))?.focus();
  }
  function closeToc() { tocUntrack(); tocUntrack = () => {}; tocOpen = false; tocPanel.hidden = true; tocScrim.hidden = true; viewer.classList.remove('toc-on'); }

  // ---------- 문서 내 검색(SRS-VWR-008) ----------
  let hits = [];
  let hitAt = -1;
  /** @type {Set<number>} */
  let marked = new Set();
  const sopt = { caseSensitive: false, wholeWord: false };
  const sInput = h('input', { id: 'vw-search', class: 'input', type: 'search', maxlength: QUERY_MAX, placeholder: t('viewer.searchPh'), 'aria-label': t('viewer.search'), lang: 'en' });
  const sCount = h('span', { class: 'small search-count', role: 'status' });
  const optBtn = (key, label) => h('button', { class: 'toggle-chip', 'aria-pressed': 'false', onClick: (e) => {
    sopt[key] = !sopt[key]; e.currentTarget.setAttribute('aria-pressed', String(sopt[key])); runSearch();
  } }, label);
  const searchbar = h('div', { class: 'searchbar', hidden: true },
    h('div', { class: 'row' }, sInput,
      h('button', { class: 'icon-btn sm', 'aria-label': t('viewer.searchPrev'), onClick: () => gotoHit(-1) }, icon('up', 18)),
      h('button', { class: 'icon-btn sm', 'aria-label': t('viewer.searchNext'), onClick: () => gotoHit(1) }, icon('down', 18)),
      h('button', { class: 'icon-btn sm', 'aria-label': t('viewer.searchClose'), onClick: () => closeSearch() }, icon('close', 18))),
    h('div', { class: 'row' }, optBtn('caseSensitive', t('viewer.optCase')), optBtn('wholeWord', t('viewer.optWord')), h('span', { class: 'spacer' }), sCount));
  let searchTimer = 0;
  sInput.addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(runSearch, 150); });
  sInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); clearTimeout(searchTimer); if (sInput.value !== lastQuery) runSearch(); gotoHit(e.shiftKey ? -1 : 1); }
    else if (e.key === 'Escape') { e.preventDefault(); closeSearch(); }
  });
  let lastQuery = '';
  function runSearch() {
    lastQuery = sInput.value;
    hits = searchSentences(sentences, sInput.value, sopt);
    hitAt = -1;
    // 다음 결과는 현재 문장 이후부터.
    const k = hits.findIndex((x) => x.i >= current);
    hitAt = hits.length ? (k < 0 ? 0 : k) - 1 : -1;
    paintHits();
    if (!sInput.value.trim()) sCount.textContent = '';
    else sCount.textContent = hits.length ? t('viewer.searchCount', { n: hits.length }) : t('viewer.searchNone');
  }
  function paintHits() {
    const byS = new Map();
    hits.forEach((x, k) => { if (!byS.has(x.i)) byS.set(x.i, []); byS.get(x.i).push([x, k]); });
    for (const i of marked) if (!byS.has(i)) spans[i].textContent = sentences[i].text;
    for (const [i, list] of byS) {
      const text = sentences[i].text;
      const parts = [];
      let p = 0;
      for (const [x, k] of list) {
        if (x.start > p) parts.push(text.slice(p, x.start));
        parts.push(h('mark', { class: 'hit' + (k === hitAt ? ' cur' : '') }, text.slice(x.start, x.end)));
        p = x.end;
      }
      if (p < text.length) parts.push(text.slice(p));
      replaceChildren(spans[i], parts);
    }
    marked = new Set(byS.keys());
  }
  function gotoHit(d) {
    if (!hits.length) return;
    hitAt = (hitAt + d + hits.length) % hits.length;
    paintHits();
    const x = hits[hitAt];
    current = x.i;
    position.change(sentences[x.i].id);
    reveal(spans[x.i].querySelector('mark.cur') || spans[x.i], 'center');
    sCount.textContent = t('viewer.searchAt', { k: hitAt + 1, n: hits.length });
    paint();
  }
  function openSearch() { if (searchbar.hidden) searchUntrack = trackOverlay(closeSearch); searchbar.hidden = false; sInput.focus(); sInput.select(); layout(); }
  function closeSearch() { searchUntrack(); searchUntrack = () => {}; searchbar.hidden = true; sInput.value = ''; hits = []; paintHits(); sCount.textContent = ''; const keep = current; layout(); current = keep; if (paged && spans[keep]) { showElement(spans[keep]); syncPosition(true); } position.change(sentences[current].id); paint(); spans[keep]?.focus({ preventScroll: true }); }

  // ---------- 스크롤/페이지 모드(SRS-VWR-001)·현재 위치(SRS-VWR-009) ----------
  // 페이지 모드 = 고정된 종이 틀(.page-sheet) 안에 본문을 브라우저 다단(CSS columns)으로 흘려 쪽을 만든다.
  // - 한 단 = 한 쪽(단 너비 = 본문 너비, 높이 고정). 줄은 브라우저가 단 경계에서 나누므로 잘린 줄이 생기지 않는다.
  // - 쪽 이동 = reader.scrollLeft = k × (단 너비 + 단 간격). 쪽 번호는 종이 아래(.page-foot)에 표시한다.
  // - 쪽 넘김 효과는 종이 틀 전체(본문 + 쪽 번호)를 복제해 말아 올린다.
  let paged = getSetting('viewer.mode') === 'page';
  /** 첫 배치 중에는 위치를 동기화하지 않는다(이어 읽을 문장을 첫 배치가 바꾸지 않도록). */
  let booting = true;
  const PAGE_GAP = 48;
  const pageNo = h('span', { class: 'page-no', 'aria-live': 'polite' });
  const prevPageBtn = h('button', { class: 'icon-btn page-btn', 'aria-label': t('viewer.prevPage'), onClick: () => turnPage(-1) }, icon('back', 20));
  const nextPageBtn = h('button', { class: 'icon-btn page-btn', 'aria-label': t('viewer.nextPage'), onClick: () => turnPage(1) }, icon('chevron', 20));
  const pageFoot = h('div', { class: 'page-foot small' }, prevPageBtn, pageNo, nextPageBtn);
  const sheet = h('div', { class: 'page-sheet' }, reader, pageFoot);
  // 스크롤 모드의 스크롤 영역: 창 전체가 아니라 위 막대와 아래 재생 막대 사이만 스크롤해 브라우저 스크롤 막대도 그 사이에만 그려진다.
  // (창 스크롤이면 막대가 화면 전체 높이로 위 메뉴 막대까지 겹친다.) 맨 위로 버튼·keepScroll은 data-scroller를 찾는다.
  const scroller = h('div', { class: 'viewer-body', dataset: { scroller: '' } }, sheet, tocPanel);
  let quietUntil = 0;
  const quietScroll = () => { quietUntil = performance.now() + 700; };
  /** 쪽 크기(단 너비 W, 한 쪽 이동 폭 step)와 쪽 수. */
  let W = 0, step = 1, pageCount = 1, pageIdx = 0;
  function layout() {
    const wasPaged = viewer.classList.contains('paged');
    viewer.classList.toggle('paged', paged);
    applySections();
    viewer.style.setProperty('--pb', playerbar.offsetHeight + 'px');
    if (!paged) {
      reader.style.height = ''; reader.style.columnWidth = ''; reader.style.columnGap = '';
      return;
    }
    // 틀 높이: 화면 높이에서 앱 바·검색 막대·재생 막대를 뺀 나머지(종이 틀이 flex로 채운다). 본문 높이를 px로 고정해야 다단이 쪽이 된다.
    reader.style.height = '';
    reader.style.columnWidth = '';
    const H = Math.max(100, Math.floor(reader.getBoundingClientRect().height));
    W = Math.max(100, Math.floor(reader.clientWidth));
    step = W + PAGE_GAP;
    reader.style.height = H + 'px';
    reader.style.columnWidth = W + 'px';
    reader.style.columnGap = PAGE_GAP + 'px';
    measure();
    showPage(wasPaged && topLine ? pageOfRect(lineRect(topLine)) : (spans[current] ? pageOfEl(spans[current]) : 0), wasPaged);
    if (wasPaged) syncPosition(true);
  }
  /** 쪽 수를 다시 센다. */
  function measure() { pageCount = Math.max(1, Math.round((reader.scrollWidth + PAGE_GAP) / step)); }
  const readerLeft = () => reader.getBoundingClientRect().left;
  /** 화면 좌표 사각형이 든 쪽 번호. */
  function pageOfRect(q) {
    if (!q) return pageIdx;
    return Math.max(0, Math.min(pageCount - 1, Math.floor((q.left - readerLeft() + reader.scrollLeft + 1) / step)));
  }
  /** 요소(첫 줄)가 든 쪽 번호. */
  const pageOfEl = (el) => pageOfRect(el.getClientRects()[0] || el.getBoundingClientRect());
  /**
   * @type {{ i: number, frac: number } | null} 지금 쪽에 처음 보이는 문장 줄(문장 i의 줄 중 frac 비율 위치).
   * 글자 크기·화면 크기·글꼴 로드로 줄 배치가 바뀌어도 이 줄이 든 쪽을 보인다(줄 수가 바뀌어도 비율로 같은 글 위치).
   */
  let topLine = null;
  const lineRect = (tl) => { const r = spans[tl.i]?.getClientRects(); return r?.length ? r[Math.min(r.length - 1, Math.floor(tl.frac * r.length))] : undefined; };
  /** 지금 쪽에 처음 보이는 문장 줄(이진 탐색: 마지막 줄이 이 쪽 이상인 첫 문장). */
  function firstLineOnPage() {
    if (!total) return null;
    let lo = 0, hi = total - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const r = spans[mid].getClientRects();
      if (r.length && pageOfRect(r[r.length - 1]) >= pageIdx) hi = mid; else lo = mid + 1;
    }
    const r = [...spans[lo].getClientRects()];
    const line = Math.max(0, r.findIndex((q) => pageOfRect(q) >= pageIdx));
    return { i: lo, frac: r.length ? line / r.length : 0 };
  }
  /** k쪽을 보인다. keep = 배치가 바뀌어 다시 보이는 경우(기준 줄 유지). */
  function showPage(k, keep = false) {
    pageIdx = Math.max(0, Math.min(pageCount - 1, k));
    reader.scrollLeft = pageIdx * step;
    if (!keep || !topLine) topLine = firstLineOnPage();
    paintPage();
  }
  /** 요소의 첫 줄이 든 쪽으로 간다. */
  function showElement(el) {
    if (!el || !paged) return;
    const k = pageOfEl(el);
    if (k !== pageIdx || reader.scrollLeft !== pageIdx * step) showPage(k);
  }
  function paintPage() {
    if (!paged) { pageNo.textContent = ''; return; }
    pageNo.textContent = t('viewer.page', { k: pageIdx + 1, n: pageCount });
    prevPageBtn.disabled = pageIdx <= 0;
    nextPageBtn.disabled = pageIdx >= pageCount - 1;
  }

  /** 스크롤 모드에서 1단계 장·절 단위로 나누어 보이는지. */
  const sectioned = () => !paged && secCount > 1;
  /** 지금 장·절 블록만 보이게 한다(나누지 않으면 모두 보임). */
  function applySections() {
    const on = sectioned();
    for (const b of blocks) b.classList.toggle('sec-off', on && secOfBlock.get(b) !== secIdx);
    secFoot.hidden = !on;
    secNo.textContent = t('viewer.section', { k: secIdx + 1, n: secCount });
    secPrev.disabled = secIdx <= 0;
    secNext.disabled = secIdx >= secCount - 1;
  }
  /** k번째 장·절을 보인다(바뀌었으면 true). */
  function showSection(k) {
    k = Math.max(0, Math.min(secCount - 1, k));
    if (k === secIdx) return false;
    secIdx = k;
    applySections();
    return true;
  }
  /** 요소가 든 장·절로 바꾼다(스크롤 모드에서 나눈 경우만, 바뀌었으면 true). */
  function ensureSection(el) {
    if (!sectioned() || !el) return false;
    let b = el;
    while (b && b.parentElement !== reader) b = b.parentElement;
    return b && secOfBlock.has(b) ? showSection(secOfBlock.get(b)) : false;
  }
  /** 화면에서 본문이 보이는 세로 범위(앱 바·검색 막대 아래 ~ 재생 막대 위). */
  function visibleBand() {
    const top = (searchbar.hidden ? titleBar : searchbar).getBoundingClientRect().bottom;
    return { top, bottom: Math.max(top + 100, playerbar.getBoundingClientRect().top) };
  }
  /**
   * 스크롤 모드 장·절 넘김 효과용 복제: 보이는 범위만 한 장의 종이로 만든다.
   * atTop = 그 장·절의 맨 위(넘어갈 곳), 아니면 지금 스크롤 위치(지금 화면).
   */
  function makeSecCurl(k, atTop) {
    const { top, bottom } = visibleBand();
    const rr = reader.getBoundingClientRect();
    const strip = (el) => { const c = /** @type {HTMLElement} */ (el.cloneNode(true)); c.removeAttribute('id'); c.classList.remove('sec-off'); c.querySelectorAll('[id]').forEach((x) => x.removeAttribute('id')); return c; };
    const copy = /** @type {HTMLElement} */ (reader.cloneNode(false));
    copy.removeAttribute('aria-label');
    const foot = strip(secFoot);
    foot.hidden = false;
    foot.querySelector('.sec-no').textContent = t('viewer.section', { k: k + 1, n: secCount });
    const fb = foot.querySelectorAll('button');
    fb[0].disabled = k <= 0; fb[1].disabled = k >= secCount - 1;
    copy.append(...blocks.filter((b) => secOfBlock.get(b) === k).map(strip), foot);
    // 맨 위: 스크롤이 0일 때 본문 위치(페이지 맨 위에서 본문까지의 거리)
    const y = (atTop ? rr.top + scroller.scrollTop : rr.top) - top;
    const content = h('div', { class: 'sec-snap' }, h('div', { style: `transform: translateY(${y}px)` }, copy));
    return createPageCurl({ content, rect: { left: rr.left, top, width: rr.width, height: bottom - top }, host: viewer });
  }
  /** 장·절 맨 위로 넘어간다. */
  function gotoSection(k) {
    showSection(k);
    quietScroll();
    scroller.scrollTo({ top: 0, behavior: 'instant' });
    const [a] = secRange[secIdx];
    if (spans[a]) { current = a; position.change(sentences[a].id); paint(); }
  }
  /** 넘김 단위(페이지 모드 = 쪽, 스크롤 모드 = 1단계 장·절)의 지금 번호·개수·이동·복제. */
  const unit = () => (paged
    ? { idx: pageIdx, count: pageCount, go: (k) => { showPage(k); syncPosition(true); }, curl: (k) => makeCurl(k), back: () => { const k = pageIdx; return () => showPage(k); } }
    : { idx: secIdx, count: sectioned() ? secCount : 1, go: gotoSection, curl: (k, atTop) => makeSecCurl(k, atTop),
      back: () => { const k = secIdx, y = scroller.scrollTop, c = current; return () => { showSection(k); scroller.scrollTo({ top: y, behavior: 'instant' }); current = c; position.change(sentences[c].id); paint(); }; } });

  // ---------- 쪽 넘김 효과: 종이 틀 전체가 모서리부터 말려 올라가며 넘어간다(ui/components/pageCurl.js) ----------
  /** @type {(() => void) | null} 진행 중인 넘김을 바로 끝내는 함수 */
  let flipDone = null;
  const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  /**
   * k쪽 종이 틀의 복제(말림 효과용). 본문은 그 쪽에 걸친 블록만 복제한다: 첫 블록이 시작한 쪽(p0)·높이(y0)를
   * 빈 칸으로 똑같이 맞추면 단 나눔이 원본과 같아지므로, 복제본을 (k - p0)쪽만큼 가로로 밀면 k쪽 모습이 된다.
   */
  function makeCurl(k) {
    const rr = reader.getBoundingClientRect();
    const blocks = [...reader.children];
    const pagesOf = (el) => { const r = el.getClientRects(); return r.length ? [pageOfRect(r[0]), pageOfRect(r[r.length - 1])] : null; };
    // 마지막 쪽이 k 이상인 첫 블록(이진 탐색)부터 첫 쪽이 k 이하인 블록까지
    let lo = 0, hi = blocks.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; const p = pagesOf(blocks[mid]); if (p && p[1] >= k) hi = mid; else lo = mid + 1; }
    const part = [];
    for (let j = lo; j < blocks.length; j++) { const p = pagesOf(blocks[j]); if (!p) continue; if (p[0] > k) break; part.push(blocks[j]); }
    const strip = (el) => { const c = /** @type {HTMLElement} */ (el.cloneNode(true)); c.removeAttribute('id'); c.querySelectorAll('[id]').forEach((x) => x.removeAttribute('id')); return c; };
    const copy = /** @type {HTMLElement} */ (reader.cloneNode(false));
    copy.removeAttribute('aria-label');
    let p0 = k;
    if (part.length) {
      const r0 = part[0].getClientRects()[0];
      p0 = pageOfRect(r0);
      const first = strip(part[0]);
      first.style.marginTop = '0';
      copy.append(h('div', { style: `height: ${Math.max(0, r0.top - rr.top)}px` }), first, ...part.slice(1).map(strip));
    }
    // 쪽 번호 줄도 실제와 같은 모양(버튼 포함)으로 복제해 본문 높이가 같게 한다.
    const foot = /** @type {HTMLElement} */ (pageFoot.cloneNode(true));
    foot.querySelector('.page-no').textContent = t('viewer.page', { k: k + 1, n: pageCount });
    const fb = foot.querySelectorAll('button');
    fb[0].disabled = k <= 0; fb[1].disabled = k >= pageCount - 1;
    const sheetCopy = h('div', { class: 'page-sheet page-clone' }, copy, foot);
    const sr = sheet.getBoundingClientRect();
    const curl = createPageCurl({ content: sheetCopy, rect: { left: sr.left, top: sr.top, width: sr.width, height: sr.height }, host: viewer });
    for (const c of curl.root.querySelectorAll('.reader')) c.scrollLeft = (k - p0) * step;
    return curl;
  }
  /** 다 넘어간 모서리 위치(접힘선이 쪽 왼쪽 끝 너머). */
  const turnedAway = (curl) => /** @type {[number, number]} */ ([-curl.W * 1.08, curl.corner[1]]);
  /** 쪽 넘김: d = +1 다음 쪽(지금 쪽이 말려 넘어감), -1 이전 쪽(앞 쪽이 되돌아와 덮음). */
  function turnPage(d) {
    flipDone?.();
    const u = unit();
    const to = u.idx + d;
    if (to < 0 || to >= u.count) return;
    const finish = () => u.go(to);
    if (reduceMotion()) { finish(); return; }
    const curl = d > 0 ? u.curl(u.idx, false) : u.curl(to, true);
    curl.grab('bottom');
    const lift = { lift: curl.H * 0.16, duration: 640 };
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      flipDone = null;
      curl.destroy();
      if (d < 0) finish();
    };
    flipDone = end;
    if (d > 0) { finish(); curl.set(curl.corner); curl.animateTo(turnedAway(curl), lift).then(end); }
    else { curl.set(turnedAway(curl)); curl.animateTo(curl.corner, lift).then(end); }
  }
  /** 화면(쪽) 맨 위에 보이는 첫 문장을 현재 위치로(이진 탐색: 10,000문장에서도 수십 번 측정). */
  function syncPosition(force = false) {
    if (!total || booting || (!force && (performance.now() < quietUntil || player.state === 'playing'))) return;
    let lo;
    if (paged) {
      // 이 쪽에서 시작하는 첫 문장(앞 쪽에서 이어진 문장은 건너뜀 → 다시 열면 이 쪽이 나온다). 없으면 이어진 문장.
      lo = firstLineOnPage()?.i ?? 0;
      const r0 = spans[lo].getClientRects()[0];
      if (r0 && pageOfRect(r0) < pageIdx && lo + 1 < total && pageOfEl(spans[lo + 1]) === pageIdx) lo++;
    }
    else {
      const edge = (searchbar.hidden ? 56 : searchbar.getBoundingClientRect().bottom) + 4;
      // 장·절로 나눈 경우 보이는 장·절의 문장만(다른 장·절은 숨김)
      const [a, b] = sectioned() ? secRange[secIdx] : [0, total];
      if (b <= a) return;
      lo = a; let hi = b - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (spans[mid].getBoundingClientRect().bottom > edge) hi = mid; else lo = mid + 1;
      }
    }
    if (lo !== current) { current = lo; position.change(sentences[lo].id); paint(); }
  }
  let scrollTimer = 0;
  const onScroll = () => {
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => {
      // 페이지 모드에서 포커스 이동 등으로 본문이 쪽 경계를 벗어나 가로로 밀리면 그 요소가 든 쪽으로 다시 맞춘다.
      if (paged && reader.scrollLeft !== pageIdx * step) {
        const a = /** @type {HTMLElement} */ (document.activeElement);
        if (a && reader.contains(a)) showElement(a); else showPage(pageIdx);
      }
      if (!paged) syncPosition();
      paintPage();
    }, SCROLL_IDLE_MS);
  };
  scroller.addEventListener('scroll', onScroll, { passive: true });
  reader.addEventListener('scroll', onScroll, { passive: true });
  addEventListener('resize', layout);
  // 끌어서 쪽 넘기기(페이지 모드): 손가락(어디서나) 또는 마우스(문장 밖 여백에서 시작 — 문장 위 끌기는 구 선택)로
  // 가로로 끌면 종이 모서리가 손가락을 따라 말려 올라간다(위쪽 절반에서 잡으면 위 모서리). 놓을 때 60px 이상 끌었으면
  // 끝까지 넘기고, 아니면 제자리로 돌아간다. 뒤따르는 클릭은 무시한다.
  // 터치는 touch 이벤트로 받는다(포인터 이벤트는 브라우저가 가로 이동을 제스처로 가져가면 pointercancel로 끊긴다).
  let drag = null;
  let swallowClick = false;
  const SWIPE_PX = 60;
  const dragStart = (x, y) => { if (paged || sectioned()) drag = { x, y, dx: 0, dy: 0, horiz: null, curl: null, dir: 0, restore: null }; };
  /** 끌기 시작: 넘길 방향의 쪽을 아래에 두고 말림 효과를 만든다. */
  function beginCurl(dir) {
    flipDone?.();
    const u = unit();
    const to = u.idx + dir;
    if (to < 0 || to >= u.count || reduceMotion()) return null;
    drag.restore = u.back();
    drag.to = to;
    const curl = dir > 0 ? u.curl(u.idx, false) : u.curl(to, true);
    const top = parseFloat(curl.root.style.top) || 0;
    curl.grab(drag.y - top < curl.H / 2 ? 'top' : 'bottom');
    if (dir > 0) { u.go(to); curl.set(curl.corner); } else curl.set(turnedAway(curl));
    return curl;
  }
  const dragMove = (x, y, e) => {
    if (!drag) return;
    // 단어·구를 끌어 고르는 중이면 쪽 넘김을 하지 않는다(이미 말리기 시작했으면 원래 쪽으로 되돌림).
    if (picker.active()) {
      const { curl, restore } = drag;
      drag = null;
      if (curl) { flipDone = null; curl.destroy(); restore?.(); }
      return;
    }
    const dx = x - drag.x, dy = y - drag.y;
    if (drag.horiz == null && Math.hypot(dx, dy) > 10) {
      // 스크롤 모드는 세로 스크롤이 기본이므로 확실히 가로일 때만(가로가 세로의 2배 넘게) 넘김으로 본다.
      drag.horiz = Math.abs(dx) > Math.abs(dy) * (paged ? 1 : 2);
      if (drag.horiz) { drag.dir = dx < 0 ? 1 : -1; drag.curl = beginCurl(drag.dir); }
    }
    if (!drag.horiz) return;
    if (e?.cancelable) e.preventDefault();
    drag.dx = dx; drag.dy = dy;
    const c = drag.curl;
    if (!c) return;
    const [cx, cy] = c.corner;
    const py = Math.max(-c.H * 0.25, Math.min(c.H * 1.25, cy + dy * 0.8));
    // 다음 쪽: 모서리가 오른쪽 끝에서 손가락만큼(1.6배) 왼쪽으로, 이전 쪽: 왼쪽 밖에서 들어온다.
    const px = drag.dir > 0 ? Math.min(cx, cx + dx * 1.6) : Math.min(cx, -c.W * 1.08 + Math.max(0, dx) * 1.6);
    c.set([px, py]);
  };
  const dragEnd = () => {
    if (!drag) return;
    const { dx, horiz, curl, dir, restore, to } = drag;
    drag = null;
    if (!horiz) return;
    swallowClick = true; setTimeout(() => { swallowClick = false; }, 0);
    if (!curl) { if (Math.abs(dx) > SWIPE_PX) turnPage(dx < 0 ? 1 : -1); return; } // 첫·끝 쪽 또는 움직임 줄이기
    const commit = Math.abs(dx) > SWIPE_PX && Math.sign(-dx) === dir;
    // 넘기면: 다음 쪽 = 마저 넘어감, 이전 쪽 = 덮으며 내려앉음. 취소하면 반대로 되돌아간다.
    const target = (dir > 0) === commit ? turnedAway(curl) : curl.corner;
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true; flipDone = null;
      curl.destroy();
      if (dir > 0 && !commit) restore?.();
      if (dir < 0 && commit) unit().go(to);
      if (paged) syncPosition(true);
      paintPage();
    };
    flipDone = end;
    curl.animateTo(target, { duration: commit ? 420 : 300 }).then(end);
  };
  sheet.addEventListener('touchstart', (e) => { if (e.touches.length === 1) dragStart(e.touches[0].clientX, e.touches[0].clientY); else drag = null; }, { passive: true });
  sheet.addEventListener('touchmove', (e) => { if (e.touches.length === 1) dragMove(e.touches[0].clientX, e.touches[0].clientY, e); }, { passive: false });
  sheet.addEventListener('touchend', dragEnd);
  sheet.addEventListener('touchcancel', () => { if (drag) { drag.dx = 0; dragEnd(); } });
  sheet.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'mouse' || e.button !== 0 || /** @type {Element} */ (e.target).closest?.('.s, button')) return;
    dragStart(e.clientX, e.clientY);
  });
  const onDragMove = (e) => { if (drag && e.pointerType === 'mouse') dragMove(e.clientX, e.clientY, e); };
  const onDragUp = (e) => { if (drag && e.pointerType === 'mouse') dragEnd(); };
  addEventListener('pointermove', onDragMove);
  addEventListener('pointerup', onDragUp);
  sheet.addEventListener('click', (e) => { if (swallowClick) { e.stopImmediatePropagation(); swallowClick = false; } }, true);
  async function setMode(m) {
    const keep = current;
    paged = m === 'page';
    secIdx = spanSec[keep] ?? secIdx;
    await setSetting('viewer.mode', m);
    layout();
    reveal(spans[keep], 'start');
    if (paged) showElement(spans[keep]);
    current = keep;
    position.change(sentences[keep].id);
    paintPage(); paint();
  }

  // ---------- 원문 표시 설정(SRS-VWR-010) ----------
  function applyDisplay() {
    const v = viewer.style;
    v.setProperty('--read-size', getSetting('viewer.fontSize') + 'px');
    v.setProperty('--read-lh', String(getSetting('viewer.lineHeight')));
    v.setProperty('--read-width', (WIDTHS[getSetting('viewer.width')] || WIDTHS.normal) + 'px');
    const th = getSetting('viewer.theme');
    if (th === 'app') delete viewer.dataset.rt; else viewer.dataset.rt = th;
    viewer.dataset.font = getSetting('viewer.font');
    viewer.classList.toggle('show-no', !!getSetting('viewer.showNumbers'));
    viewer.classList.toggle('indent', !!getSetting('viewer.indent'));
    if (paged) layout();
  }
  function openDisplay() {
    let untrack = () => {};
    const close = () => { if (!scrim.isConnected) return; untrack(); scrim.remove(); document.removeEventListener('keydown', onEsc, true); };
    const onEsc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    const set = async (key, val) => { const p = setSetting(key, val); applyDisplay(); paintSheet(); await p; };
    const stepper = (key, label, [min, max, step], fmt) => {
      const val = Number(getSetting(key));
      const to = (d) => Math.round(Math.min(max, Math.max(min, Number(getSetting(key)) + d * step)) * 10) / 10;
      return h('div', { class: 'toggle' }, h('span', null, label),
        h('div', { class: 'row stepper' },
          h('button', { class: 'icon-btn sm', 'aria-label': t('viewer.dec', { name: label }), disabled: val <= min, onClick: () => set(key, to(-1)) }, '−'),
          h('output', { 'aria-live': 'polite' }, fmt(val)),
          h('button', { class: 'icon-btn sm', 'aria-label': t('viewer.inc', { name: label }), disabled: val >= max, onClick: () => set(key, to(1)) }, '+')));
    };
    const seg = (key, label, opts) => h('div', { class: 'field' }, h('span', { class: 'label' }, label),
      h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': label }, opts.map(([v, l]) => h('button', {
        type: 'button', role: 'radio', 'aria-checked': String(getSetting(key) === v), onClick: () => (key === 'viewer.mode' ? setMode(v).then(paintSheet) : set(key, v)),
      }, l))));
    const body = h('div', { class: 'display-sheet' });
    const paintSheet = () => replaceChildren(body, seg('viewer.mode', t('viewer.mode'), [['scroll', t('viewer.modeScroll')], ['page', t('viewer.modePage')]]),
      stepper('viewer.fontSize', t('viewer.fontSize'), READER_LIMITS.fontSize, (v) => `${v}px`),
      stepper('viewer.lineHeight', t('viewer.lineHeight'), READER_LIMITS.lineHeight, (v) => v.toFixed(1)),
      seg('viewer.width', t('viewer.width'), [['narrow', t('viewer.widthNarrow')], ['normal', t('viewer.widthNormal')], ['wide', t('viewer.widthWide')]]),
      seg('viewer.theme', t('viewer.theme'), [['app', t('viewer.themeApp')], ['light', t('viewer.themeLight')], ['dark', t('viewer.themeDark')], ['sepia', t('viewer.themeSepia')]]),
      seg('viewer.font', t('viewer.font'), [['serif', t('viewer.fontSerif')], ['sans', t('viewer.fontSans')]]),
      h('label', { class: 'toggle' }, t('viewer.showNumbers'), h('input', { type: 'checkbox', checked: !!getSetting('viewer.showNumbers'), onChange: (e) => set('viewer.showNumbers', e.currentTarget.checked) })),
      h('label', { class: 'toggle' }, t('viewer.indent'), h('input', { type: 'checkbox', checked: !!getSetting('viewer.indent'), onChange: (e) => set('viewer.indent', e.currentTarget.checked) })));
    paintSheet();
    const sheet = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('viewer.display') },
      h('h2', null, t('viewer.display')), body, h('button', { class: 'sheet-item muted', onClick: close }, t('common.close')));
    const scrim = h('div', { class: 'sheet-scrim light', onClick: (e) => { if (e.target === scrim) close(); } }, sheet);
    document.body.append(scrim);
    untrack = trackOverlay(close);
    document.addEventListener('keydown', onEsc, true);
    sheet.querySelector('button')?.focus();
  }

  // ---------- 문서 정보 수정(SRS-DOC-006 ③) ----------
  async function editInfo() {
    const picker = await categoryPicker(pkg?.categories || [], { id: 'di-cats' });
    const field = (id, label, max, value, opt = {}) => h('div', { class: 'field' },
      h('label', { for: `di-${id}` }, label, opt.required ? null : h('span', { class: 'muted small' }, ` (${t('common.optional')})`)),
      h(opt.multiline ? 'textarea' : 'input', { id: `di-${id}`, class: opt.multiline ? 'textarea' : 'input', maxlength: max, required: !!opt.required,
        list: id === 'category' ? 'di-cats' : null, style: opt.multiline ? 'min-height: 88px; font-family: var(--font-ui); font-size: 15px' : null }, opt.multiline ? value : null));
    const box = h('div', { class: 'doc-info-form' },
      field('title', t('register.titleLabel'), LIMITS.title, null, { required: true }),
      field('author', t('register.author'), LIMITS.author),
      field('source', t('register.source'), LIMITS.source),
      field('desc', t('register.description'), LIMITS.description, doc.description || '', { multiline: true }),
      pkg ? h('div', { class: 'field' }, h('span', { class: 'label' }, t('category.title')), h('span', { class: 'small muted' }, t('category.pkgHint')), picker.el) : null);
    const inp = (id) => /** @type {HTMLInputElement} */ (box.querySelector(`#di-${id}`));
    inp('title').value = doc.title; inp('author').value = doc.author || ''; inp('source').value = doc.source || '';
    const read = async () => {
      const ids = picker.value();
      const names = categoryNames(ids, categoryMap(await listAllCategories()));
      return { title: inp('title').value, author: inp('author').value, category: names.join(', ').slice(0, LIMITS.category), categories: pkg ? ids : undefined,
        source: inp('source').value, description: inp('desc').value };
    };
    const ok = await confirmDialog({ title: t('viewer.docInfo'), content: box, confirmLabel: t('common.save'),
      onConfirm: () => { if (!inp('title').value.trim()) { inp('title').focus(); toast(t('register.err.title')); return false; } return true; } });
    if (!ok) return;
    try {
      doc = await updateDocumentInfo(documentId, await read());
      pkg = await getPackageByDocument(documentId);
      titleEl.firstChild.nodeValue = doc.title;
      reader.setAttribute('aria-label', doc.title);
      toast(t('viewer.docInfoSaved'));
    } catch (err) { toast(t(err.key || 'player.error', err.params)); }
  }

  function openMore() {
    openSheet({
      title: doc.title,
      items: [
        { label: t('viewer.docInfo'), icon: icon('file', 20), onSelect: editInfo },
        { label: t('viewer.display'), icon: icon('settings', 20), onSelect: openDisplay },
        { label: t('viewer.notesList'), icon: icon('highlight', 20), onSelect: openNotesList },
        { label: t('viewer.bmGo'), desc: reading?.bookmark ? t('viewer.bmGoDesc', { rate: reading.rate, n: reading.completions || 0 }) : t('viewer.bmNone'), icon: icon('bookmark', 20), disabled: !reading?.bookmark, onSelect: goBookmark },
        { label: t('translate.book'), icon: icon('translate', 20), onSelect: () => openTranslationSheet({ documentId, title: doc.title, categories: pkg ? (pkg.categories || []) : undefined }) },
        { label: t('viewer.copyAll'), icon: icon('copy', 20), onSelect: () => copyWholeText(documentId) },
        { label: t('viewer.voiceSettings'), icon: icon('volume', 20), onSelect: () => { location.hash = '#/settings/g/voice'; } },
        { label: t('viewer.mp3All'), icon: icon('download', 20), onSelect: () => makeMp3(sentences.map((_, k) => k)) },
        { label: t(paged ? 'viewer.toScroll' : 'viewer.toPage'), onSelect: () => setMode(paged ? 'scroll' : 'page') },
        { label: t('viewer.editStructure'), icon: icon('edit', 20), onSelect: () => { location.hash = `#/doc/${doc.id}/structure`; } },
      ],
    });
  }

  const titleBar = appBar({ title: doc.title, sub: status, back: IS_EMBED ? null : '#/',
    actions: [
      h('button', { class: 'icon-btn', 'aria-label': t('viewer.toc'), onClick: () => (tocOpen ? closeToc() : openToc()) }, icon('toc')),
      h('button', { class: 'icon-btn', 'aria-label': t('viewer.search'), 'aria-keyshortcuts': 'Control+F', onClick: () => (searchbar.hidden ? openSearch() : closeSearch()) }, icon('search')),
      IS_EMBED ? null : h('button', { class: 'icon-btn', 'aria-label': t('viewer.recitation'), disabled: !pkg, onClick: () => openEntry() }, icon('learn')),
      h('button', { class: 'icon-btn', 'aria-label': t('viewer.more'), onClick: openMore }, icon('more'))] });
  titleBar.classList.add('two-line'); // 긴 제목이 아이콘 4개에 밀려 '…'로 잘리지 않게 두 줄까지 보인다
  const titleEl = /** @type {HTMLElement} */ (titleBar.querySelector('h1'));
  const viewer = h('div', { class: 'viewer' }, titleBar, searchbar, selbar,
    scroller, tocScrim, playerbar);
  replaceChildren(main, viewer);
  { const here = location.hash; maybeStartTour('viewer', () => location.hash === here); }
  // 번역 펼침·메모 표시 등 본문이 바뀌거나 글꼴이 늦게 로드되면 쪽을 다시 나눈다(지금 보던 줄 유지).
  let relayoutQueued = false;
  const repaginate = () => { relayoutQueued = false; if (!paged) return; measure(); showPage(topLine ? pageOfRect(lineRect(topLine)) : pageIdx, true); syncPosition(true); };
  const mo = new MutationObserver(() => { if (paged && !relayoutQueued) { relayoutQueued = true; requestAnimationFrame(repaginate); } });
  mo.observe(reader, { childList: true, subtree: true, characterData: true });
  // 글꼴이 늦게 로드되면 줄 길이가 바뀌어 쪽 수가 달라진다(fonts.ready는 로드 시작 전이면 바로 끝나므로 loadingdone도 본다).
  const onFonts = () => { if (reader.isConnected) repaginate(); };
  document.fonts?.ready.then(onFonts);
  document.fonts?.addEventListener('loadingdone', onFonts);
  paintNotes();
  paintBookmark();
  applyDisplay();
  paint();
  layout();
  if (current > 0) {
    quietScroll();
    if (paged) { showElement(spans[current]); topLine = { i: current, frac: 0 }; }
    else { ensureSection(spans[current]); spans[current].scrollIntoView({ block: 'center' }); }
  }
  booting = false;
  if (focusSid && indexOf.has(focusSid)) { spans[current].classList.add('flash'); spans[current].focus({ preventScroll: true }); }

  return () => {
    flushRead();
    clearInterval(readTimer);
    clearInterval(readFlushTimer);
    document.removeEventListener('visibilitychange', onVisibility);
    for (const ev of ['pointerdown', 'keydown', 'wheel', 'scroll']) removeEventListener(ev, markRead, { capture: true });
    mo.disconnect();
    document.fonts?.removeEventListener('loadingdone', onFonts);
    flipDone?.();
    document.removeEventListener('keydown', onKey);
    scroller.removeEventListener('scroll', onScroll);
    removeEventListener('resize', layout);
    removeEventListener('pointermove', onDragMove);
    removeEventListener('pointerup', onDragUp);
    clearTimeout(scrollTimer);
    clearTimeout(searchTimer);
    clearTimeout(actionTimer);
    picker.dispose();
    closeSelMore();
    player.stop();
    media.dispose();
    position.dispose();
  };
}
