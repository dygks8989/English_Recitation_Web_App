/**
 * 홈 화면에 앱 추가(PWA 설치).
 * - Chrome은 설치 조건(매니페스트·서비스 워커·HTTPS)을 만족하면 `beforeinstallprompt`를 보낸다. 이 이벤트를 붙잡아 두었다가
 *   사용자가 버튼을 누를 때 `prompt()`로 설치 창을 띄운다(브라우저 메뉴를 찾지 않아도 되게).
 * - 이벤트는 앱 시작 직후(첫 화면 전) 올 수 있으므로 이 모듈을 불러오는 즉시 듣는다(main.js가 정적으로 import).
 * - 이벤트가 없으면(이미 설치됨·앱 안 브라우저·삼성 인터넷 등) 상황별 안내 문구를 보인다.
 */
import { h } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { getSetting, setSetting } from '../../data/index.js';
import { icon } from './icons.js';
import { toast } from './feedback.js';

/** @type {any} 붙잡아 둔 설치 요청 이벤트 */
let deferred = null;
const listeners = new Set();
const notify = () => listeners.forEach((fn) => { try { fn(); } catch { /* 화면이 사라짐 */ } });

if (typeof window !== 'undefined') {
  addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e; notify(); });
  addEventListener('appinstalled', () => { deferred = null; toast(t('install.done')); notify(); });
}

/** 홈 화면 앱(독립 창)으로 실행 중인지. */
export const isStandalone = () => typeof matchMedia === 'function'
  && (matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches);

/** 바로 설치 창을 띄울 수 있는지. */
export const canPromptInstall = () => !!deferred;

/**
 * 설치 상태가 바뀌면 부른다.
 * @param {() => void} fn
 * @returns {() => void} 해제 함수
 */
export function onInstallChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }

/** 설치 창을 띄운다. @returns {Promise<boolean>} 설치를 수락했는지 */
export async function promptInstall() {
  const e = deferred;
  if (!e) return false;
  deferred = null; // 한 이벤트는 한 번만 prompt할 수 있다
  e.prompt();
  const choice = await e.userChoice.catch(() => null);
  notify();
  return choice?.outcome === 'accepted';
}

/**
 * 설치 창을 띄울 수 없을 때의 안내 문구 키(브라우저별).
 * @param {string} [ua]
 */
export function installHelpKey(ua = navigator.userAgent) {
  if (/KAKAOTALK|NAVER\(inapp|Instagram|FBAN|FBAV|Line\/|DaumApps|everytimeApp|; wv\)/i.test(ua)) return 'install.help.inApp';
  if (/SamsungBrowser/i.test(ua)) return 'install.help.samsung';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'install.help.ios';
  if (/Android/i.test(ua)) return 'install.help.android';
  return 'install.help.desktop';
}

/** 설정 › 도움말의 "홈 화면에 앱 추가" 항목. */
export function installSettingRow() {
  const box = h('div', { class: 'stack install-row', style: 'gap: 8px' });
  const paint = () => {
    if (!box.isConnected && box.childNodes.length) { off(); return; }
    const parts = [h('span', { style: 'display: block' }, t('install.title'))];
    let action = null;
    if (isStandalone()) parts.push(h('span', { class: 'small muted' }, t('install.running')));
    else if (canPromptInstall()) {
      parts.push(h('span', { class: 'small muted' }, t('install.meta')));
      action = h('button', { class: 'btn primary small-btn', onClick: () => promptInstall() }, icon('plus', 18), t('install.go'));
    } else parts.push(h('span', { class: 'small muted' }, t(installHelpKey())));
    box.textContent = '';
    box.append(h('div', { class: 'row', style: 'gap: 8px; align-items: center' }, h('span', { style: 'flex: 1' }, ...parts), action));
  };
  const off = onInstallChange(paint);
  paint();
  return box;
}

/** 홈 화면 맨 위 설치 권유 카드(설치 창을 띄울 수 있고, 닫은 적이 없을 때만). 없으면 null. */
export function installBanner() {
  if (isStandalone() || getSetting('notice.installDismissed')) return null;
  const slot = h('div');
  const paint = () => {
    slot.textContent = '';
    if (!canPromptInstall() || getSetting('notice.installDismissed')) { slot.hidden = true; return; }
    slot.hidden = false;
    slot.append(h('section', { class: 'page', 'aria-labelledby': 'in-h', style: 'padding-bottom: 0' },
      h('div', { class: 'card review-card backup-card install-card' },
        h('img', { src: 'assets/icons/icon.svg', alt: '', width: '40', height: '40', class: 'appbar-logo', style: 'margin: 0' }),
        h('div', { class: 'stack', style: 'gap: 4px; flex: 1; min-width: 0' },
          h('h2', { id: 'in-h', class: 'section-title', style: 'margin: 0' }, t('install.title')),
          h('span', { class: 'small muted' }, t('install.meta'))),
        h('button', { class: 'btn primary small-btn', onClick: () => promptInstall() }, t('install.go')),
        h('button', { class: 'icon-btn', 'aria-label': t('install.dismiss'), onClick: () => { setSetting('notice.installDismissed', true).catch(() => {}); paint(); } }, icon('close', 18)))));
  };
  const off = onInstallChange(() => (slot.isConnected ? paint() : off()));
  paint();
  return slot;
}
