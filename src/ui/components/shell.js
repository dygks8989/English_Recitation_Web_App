/**
 * 앱 골격: 모바일 하단 탭 바 / 태블릿·데스크톱 좌측 내비게이션(SRS-SYS-006).
 */
import { h, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { icon } from './icons.js';
import { setUpTarget } from '../../core/router.js';

export const TABS = [
  { id: 'library', href: '#/', label: 'nav.library' },
  { id: 'words', href: '#/words', label: 'nav.words' },
  { id: 'highlights', href: '#/highlights', label: 'nav.highlights' },
  { id: 'stats', href: '#/stats', label: 'nav.stats' },
  { id: 'settings', href: '#/settings', label: 'nav.settings' },
];

/**
 * 골격을 만든다.
 * @param {HTMLElement} root
 * @returns {{ main: HTMLElement, setTab: (id: string | null) => void }}
 */
export function createShell(root) {
  const links = TABS.map((tab) => h('a', { href: tab.href, dataset: { tab: tab.id } }, icon(tab.id), t(tab.label)));
  const nav = h('nav', { class: 'tabbar', 'aria-label': t('nav.main') }, h('div', { class: 'brand' }, t('app.name')), links);
  const main = h('main', { class: 'app-main', id: 'main' });
  replaceChildren(root, main, nav);
  mountToTop(root);
  return {
    main,
    /** 현재 탭 표시. null이면 탭 바를 숨긴다(학습·뷰어 등 전체 화면). 넓은 화면에서는 항상 보인다. */
    setTab(id) {
      root.classList.toggle('no-tabs', id === null);
      for (const a of links) {
        if (a.dataset.tab === id) a.setAttribute('aria-current', 'page');
        else a.removeAttribute('aria-current');
      }
    },
  };
}

/** 아래쪽에 깔리는 고정 막대·버튼(맨 위로 버튼이 피해야 하는 것). */
const BOTTOM_UI = '.tabbar, .playerbar, .savebar, .study-foot, .struct-bar, .vocab-selbar, .fab, .study-cta';

/**
 * 맨 위로 버튼: 화면을 한 화면 넘게 내리면 오른쪽 아래에 나타난다(사용자 요구 v0.32.1: 가운데 아래가 아니라 오른쪽 아래, 다른 것과 겹치지 않게).
 * 높이는 그때 보이는 아래 고정 막대(탭 바·재생 막대·저장 막대·학습 하단·구조 편집 막대)와 오른쪽 추가 버튼 위로 잡는다.
 * @param {HTMLElement} root
 */
function mountToTop(root) {
  const btn = h('button', { class: 'to-top', type: 'button', hidden: true, 'aria-label': t('common.toTop'), title: t('common.toTop'),
    onClick: () => (scrollBox() || window).scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' }) }, icon('up', 22));
  root.append(btn);
  // 창 대신 자기 영역을 스크롤하는 화면(읽기 화면 본문, data-scroller)은 그 영역의 위치를 본다.
  const scrollBox = () => /** @type {HTMLElement | null} */ (document.querySelector('[data-scroller]'));
  let raf = 0;
  const place = () => {
    raf = 0;
    const box = scrollBox();
    const show = (box ? box.scrollTop : scrollY) > innerHeight * 0.8;
    btn.hidden = !show;
    if (!show) return;
    let occupied = 0;
    for (const el of document.querySelectorAll(BOTTOM_UI)) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || r.top < innerHeight * 0.5) continue; // 숨김·옆 막대(넓은 화면 탭 바)
      const wide = r.width >= innerWidth * 0.5;
      const right = r.right > innerWidth - 96;
      if (wide || right) occupied = Math.max(occupied, innerHeight - r.top);
    }
    btn.style.bottom = `${Math.round(occupied + 12)}px`;
  };
  const schedule = () => { if (!raf) raf = requestAnimationFrame(place); };
  addEventListener('scroll', schedule, { passive: true, capture: true }); // capture: 영역 스크롤도 받는다
  addEventListener('resize', schedule);
  addEventListener('hashchange', () => setTimeout(schedule, 50));
}

/**
 * 상단 앱 바.
 * @param {{ title: string, sub?: string, back?: string, actions?: Node[], root?: boolean, logo?: boolean }} opt (logo: 제목 앞 앱 로고 — 주메뉴(root) 화면은 기본으로 붙는다)
 */
export function appBar(opt) {
  if (typeof opt.back === 'string') setUpTarget(opt.back); // 기기 뒤로 가기도 같은 곳(부모 화면)으로
  return h('header', { class: 'appbar' + (opt.root ? ' root' : '') },
    // ← = 실제 뒤로 가기(앞 화면이 목적지면 기록을 되돌린다). 떠난 화면이 기록에 남지 않게 한다.
    typeof opt.back === 'function' ? h('button', { class: 'icon-btn', 'aria-label': t('common.back'), onClick: opt.back }, icon('back'))
      : opt.back && h('a', { class: 'icon-btn', href: opt.back, 'aria-label': t('common.back'), dataset: { back: '' } }, icon('back')),
    h('h1', null, (opt.logo ?? opt.root) && h('img', { class: 'appbar-logo', src: 'assets/icons/icon.svg', alt: '', width: '40', height: '40' }), opt.title, opt.sub && h('span', { class: 'sub' }, opt.sub)),
    ...(opt.actions || []),
  );
}
