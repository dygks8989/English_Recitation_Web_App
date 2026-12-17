/**
 * 첫 실행 튜토리얼(SRS-USA-008): 실제 화면 요소 위에 말풍선(코치 마크)을 띄워 주요 기능을 차례로 짚는다.
 * 화면마다 투어가 하나씩 있고(홈·읽기 화면·학습 콘텐츠), 그 화면을 처음 열 때 한 번 보인다(설정 help.tour.<id>).
 * 건너뛸 수 있고, 설정 › 도움말 "튜토리얼 다시 보기"가 모든 투어를 다시 켠 뒤 홈 투어부터 보여 준다.
 *
 * 처리 로직:
 * - 단계마다 target(선택자 또는 함수)으로 요소를 찾는다. 없거나 보이지 않으면 그 단계를 건너뛴다
 *   (center 단계는 요소 없이 가운데에 뜬다). 화면 밖이면 scrollIntoView로 가운데로 가져온 뒤 잰다.
 * - 강조 = 요소 둘레의 구멍(.coach-hole, 큰 box-shadow로 나머지를 어둡게), 말풍선은 요소가 화면 위쪽 절반이면
 *   아래에, 아니면 위에 둔다. 가로는 화면 안으로 맞추고 꼬리(.coach-arrow)는 요소 가운데를 가리킨다.
 * - 크기 변경·스크롤 때 다시 잰다. 덮개가 화면 조작을 막으므로 투어 중 실수로 다른 곳을 누르지 않는다.
 * - 화면 위에 여는 것이므로 trackOverlay로 기기 뒤로 가기가 투어만 닫게 한다.
 */
import { IS_EMBED } from '../../core/embed.js';
import { h, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { trackOverlay } from '../../core/router.js';
import { getSetting, setSetting } from '../../data/index.js';

/**
 * @typedef {{ id: string, target?: string | (() => Element | null), center?: boolean }} CoachStep
 *  문구는 tut.<투어>.<id>.title / .body(줄마다 '|')
 */

/** @param {string} sel */
function visible(sel) {
  for (const el of document.querySelectorAll(sel)) if (isShown(el)) return el;
  return null;
}
/** @param {string} scope @param {string} name i18n 키 */
const byLabel = (scope, name) => visible(`${scope} [aria-label="${CSS.escape(t(name))}"]`);
/** @param {Element} el */
function isShown(el) {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
}

/** 화면별 투어 단계. */
export const TOURS = Object.freeze({
  home: [
    { id: 'welcome', center: true },
    { id: 'register', target: () => visible('.fab[href="#/register"]') || visible('a[href="#/register"]') },
    { id: 'import', target: () => byLabel('.appbar', 'pkg.import') },
    { id: 'search', target: '.appbar a[href="#/search"]' },
    { id: 'actions', target: '.pkg-card .pkg-actions' },
    { id: 'rates', target: '.pkg-card .pkg-rates' },
    { id: 'words', target: '.tabbar [data-tab="words"]' },
    { id: 'highlights', target: '.tabbar [data-tab="highlights"]' },
    { id: 'growth', target: '.tabbar [data-tab="stats"]' },
    { id: 'settings', target: () => visible('.tabbar [data-tab="settings"]') || byLabel('.appbar', 'nav.settings') },
  ],
  viewer: [
    { id: 'sentence', target: '.reader .s' },
    { id: 'play', target: '.playbtn' },
    { id: 'repeat', target: '.repeat-btn' },
    { id: 'toc', target: () => byLabel('.appbar', 'viewer.toc') },
    { id: 'search', target: () => byLabel('.appbar', 'viewer.search') },
    { id: 'learn', target: () => byLabel('.appbar', 'viewer.recitation') },
    { id: 'more', target: () => byLabel('.appbar', 'viewer.more') },
  ],
  learn: [
    { id: 'tabs', target: '.tabs[role="tablist"]' },
    { id: 'card', target: '.learn-card' },
    { id: 'edit', target: '.appbar a[href$="/edit"]' },
  ],
});

/** 다시 보기·초기화 대상 설정 키. */
export const TOUR_KEYS = Object.freeze(Object.keys(TOURS).map((id) => `help.tour.${id}`));

/** @param {CoachStep} s */
function findTarget(s) {
  if (!s.target) return null;
  const el = typeof s.target === 'function' ? s.target() : visible(s.target);
  return el && isShown(el) ? el : null;
}

let running = false;

/**
 * 투어 열기.
 * @param {keyof typeof TOURS} tourId
 * @returns {Promise<void>} 닫히면 끝남
 */
export function startTour(tourId) {
  if (running) return Promise.resolve();
  // 지금 화면에 있는 단계만(빈 홈이면 패키지 카드 단계 없음).
  const steps = TOURS[tourId].filter((s) => s.center || findTarget(s));
  if (!steps.length) return Promise.resolve();
  running = true;
  return new Promise((resolve) => {
    let i = 0;
    /** @type {Element | null} */
    let target = null;
    const prevFocus = document.activeElement;
    const hole = h('div', { class: 'coach-hole', 'aria-hidden': 'true' });
    const arrow = h('div', { class: 'coach-arrow', 'aria-hidden': 'true' });
    const body = h('div', { class: 'coach-body', 'aria-live': 'polite' });
    const pos = h('span', { class: 'small muted coach-pos' });
    const prevBtn = h('button', { class: 'btn small-btn', onClick: () => go(i - 1) }, t('tut.prev'));
    const nextBtn = h('button', { class: 'btn primary small-btn', onClick: () => (i === steps.length - 1 ? close() : go(i + 1)) });
    const skipBtn = h('button', { class: 'btn ghost small-btn coach-skip', onClick: () => close() }, t('tut.skip'));
    const bubble = h('div', { class: 'coach-bubble', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'coach-t' },
      arrow, body,
      h('div', { class: 'coach-actions' }, pos, h('span', { class: 'spacer' }), skipBtn, prevBtn, nextBtn));
    const root = h('div', { class: 'coach', dataset: { tour: tourId } }, hole, bubble);

    const onKey = (e) => {
      if (e.key === 'Escape') close();
      else if (e.key === 'ArrowRight') go(i + 1);
      else if (e.key === 'ArrowLeft') go(i - 1);
    };
    let raf = 0;
    const relayout = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(place); };

    function go(k) {
      if (k < 0 || k >= steps.length) return;
      i = k;
      const s = steps[i];
      target = s.center ? null : findTarget(s);
      const base = `tut.${tourId}.${s.id}`;
      replaceChildren(body,
        h('h2', { id: 'coach-t' }, t(`${base}.title`)),
        h('ul', { class: 'coach-list' }, t(`${base}.body`).split('|').map((line) => h('li', null, line))));
      pos.textContent = t('tut.pos', { n: i + 1, total: steps.length });
      prevBtn.hidden = i === 0;
      nextBtn.textContent = i === steps.length - 1 ? t('tut.done') : t('tut.next');
      if (target) {
        const r = target.getBoundingClientRect();
        if (r.top < 56 || r.bottom > innerHeight - 8) target.scrollIntoView({ block: 'center' });
      }
      place();
      nextBtn.focus({ preventScroll: true });
    }

    function place() {
      const vw = document.documentElement.clientWidth;
      const vh = innerHeight;
      const bw = Math.min(360, vw - 24);
      bubble.style.width = `${bw}px`;
      if (!target || !target.isConnected) {
        root.classList.add('centered');
        hole.removeAttribute('style');
        bubble.style.left = `${(vw - bw) / 2}px`;
        bubble.style.top = `${Math.max(12, (vh - bubble.offsetHeight) / 2)}px`;
        return;
      }
      root.classList.remove('centered');
      const r = target.getBoundingClientRect();
      const pad = 6;
      Object.assign(hole.style, { left: `${r.left - pad}px`, top: `${r.top - pad}px`, width: `${r.width + pad * 2}px`, height: `${r.height + pad * 2}px` });
      const bh = bubble.offsetHeight;
      const below = r.top + r.height / 2 < vh / 2;
      const gap = 14;
      let top = below ? r.bottom + pad + gap : r.top - pad - gap - bh;
      top = Math.max(8, Math.min(vh - bh - 8, top));
      const cx = r.left + r.width / 2;
      const left = Math.max(12, Math.min(vw - bw - 12, cx - bw / 2));
      bubble.style.left = `${left}px`;
      bubble.style.top = `${top}px`;
      bubble.classList.toggle('below', below);
      bubble.classList.toggle('above', !below);
      arrow.style.left = `${Math.max(16, Math.min(bw - 16, cx - left))}px`;
    }

    let untrack = () => {};
    function close() {
      if (!root.isConnected) return;
      untrack();
      root.remove();
      document.removeEventListener('keydown', onKey);
      removeEventListener('resize', relayout);
      removeEventListener('scroll', relayout, true);
      cancelAnimationFrame(raf);
      running = false;
      setSetting(/** @type {any} */ (`help.tour.${tourId}`), true).catch(() => {});
      /** @type {any} */ (prevFocus)?.focus?.({ preventScroll: true });
      resolve();
    }
    document.body.append(root);
    document.addEventListener('keydown', onKey);
    addEventListener('resize', relayout);
    addEventListener('scroll', relayout, true);
    untrack = trackOverlay(close);
    go(0);
  });
}

/**
 * 그 화면의 투어를 아직 안 봤으면 연다(그린 직후 부른다. 늦게 채워지는 요소를 위해 잠깐 기다린다).
 * @param {keyof typeof TOURS} tourId
 * @param {() => boolean} [stillHere] 기다리는 동안 다른 화면으로 갔는지
 */
export function maybeStartTour(tourId, stillHere = () => true) {
  if (IS_EMBED) return; // 화면 안 뷰어(요약정리)에서는 안내하지 않는다
  if (getSetting(/** @type {any} */ (`help.tour.${tourId}`))) return;
  // 홈 투어를 보기 전에는 다른 화면 투어를 미룬다(처음 연 사람이 홈부터 보도록).
  if (tourId !== 'home' && !getSetting(/** @type {any} */ ('help.tour.home'))) return;
  setTimeout(() => { if (stillHere() && !document.querySelector('.sheet-scrim, .coach')) startTour(tourId); }, 400);
}

/** 설정 › 도움말: 모든 투어를 다시 켜고 홈으로 가서 홈 투어부터 보인다. */
export async function replayTours() {
  for (const k of TOUR_KEYS) await setSetting(/** @type {any} */ (k), false);
  if (location.hash === '#/' || location.hash === '') startTour('home');
  else location.hash = '#/';
}
