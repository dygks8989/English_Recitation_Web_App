/**
 * 토스트 알림과 하단 시트(모바일 액션 시트, PC에서는 가운데 대화상자).
 */
import { h } from '../../core/dom.js';
import { t } from '../../core/i18n.js';

let toastTimer = null;

/**
 * 짧은 알림을 띄운다.
 * @param {string} message
 * @param {number} [ms]
 */
export function toast(message, ms = 2600) {
  document.querySelector('.toast')?.remove();
  const el = h('div', { class: 'toast', role: 'status', 'aria-live': 'polite' }, message);
  document.body.append(el);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.remove(), ms);
}

/**
 * 하단 시트를 연다. Esc·바깥 탭으로 닫힌다.
 * @param {{ title?: string, items: { label: string, icon?: Node, onSelect: () => void, disabled?: boolean }[] }} opt
 * @returns {() => void} 닫기 함수
 */
export function openSheet(opt) {
  const prevFocus = document.activeElement;
  const close = () => { scrim.remove(); document.removeEventListener('keydown', onKey); prevFocus?.focus?.(); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  const sheet = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': opt.title || '' },
    opt.title && h('h2', null, opt.title),
    opt.items.map((it) => h('button', {
      class: 'sheet-item', disabled: it.disabled,
      onClick: () => { close(); it.onSelect(); },
    }, it.icon || null, it.label)),
    h('button', { class: 'sheet-item muted', onClick: close }, t('common.cancel')),
  );
  const scrim = h('div', { class: 'sheet-scrim', onClick: (e) => { if (e.target === scrim) close(); } }, sheet);
  document.body.append(scrim);
  document.addEventListener('keydown', onKey);
  sheet.querySelector('button')?.focus();
  return close;
}
