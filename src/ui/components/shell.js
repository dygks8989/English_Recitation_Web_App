/**
 * 앱 골격: 모바일 하단 탭 바 / 태블릿·데스크톱 좌측 내비게이션(SRS-SYS-006).
 */
import { h, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { icon } from './icons.js';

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

/**
 * 상단 앱 바.
 * @param {{ title: string, sub?: string, back?: string, actions?: Node[], root?: boolean }} opt
 */
export function appBar(opt) {
  return h('header', { class: 'appbar' + (opt.root ? ' root' : '') },
    // ← = 실제 뒤로 가기(앞 화면이 목적지면 기록을 되돌린다). 떠난 화면이 기록에 남지 않게 한다.
    typeof opt.back === 'function' ? h('button', { class: 'icon-btn', 'aria-label': t('common.back'), onClick: opt.back }, icon('back'))
      : opt.back && h('a', { class: 'icon-btn', href: opt.back, 'aria-label': t('common.back'), dataset: { back: '' } }, icon('back')),
    h('h1', null, opt.title, opt.sub && h('span', { class: 'sub' }, opt.sub)),
    ...(opt.actions || []),
  );
}
