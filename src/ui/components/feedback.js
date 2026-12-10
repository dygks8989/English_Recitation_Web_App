/**
 * 토스트 알림과 하단 시트(모바일 액션 시트, PC에서는 가운데 대화상자).
 */
import { h } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { trackOverlay } from '../../core/router.js';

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
 * 글자를 클립보드에 복사하고 알린다(클립보드 API가 막히면 임시 입력란으로 복사).
 * @param {string} text
 * @returns {Promise<boolean>}
 */
export async function copyText(text) {
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; } catch {
    const ta = h('textarea', { style: 'position: fixed; opacity: 0; top: 0; left: 0', readonly: true }, text);
    document.body.append(ta);
    ta.select();
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
  }
  toast(t(ok ? 'common.copied' : 'common.copyFail'));
  return ok;
}

/**
 * 하단 시트를 연다. Esc·바깥 탭으로 닫힌다.
 * 항목은 label(필수)·desc(보조 설명)·group(앞에 붙는 그룹 제목)을 가질 수 있다.
 * onDismiss는 항목을 고르지 않고 닫았을 때(취소·Esc·바깥 탭)만 불린다.
 * content: 항목 위에 넣을 내용(라이선스 전문 등), closeLabel: 닫기 버튼 문구(기본 '취소').
 * @param {{ title?: string, sub?: string, content?: Node, closeLabel?: string, items: { label: string, desc?: string, group?: string, icon?: Node, onSelect: () => void, disabled?: boolean, primary?: boolean }[], onDismiss?: () => void }} opt
 * @returns {() => void} 닫기 함수
 */
export function openSheet(opt) {
  const prevFocus = document.activeElement;
  let open = true;
  const close = () => { if (!open) return; open = false; untrack(); scrim.remove(); document.removeEventListener('keydown', onKey); prevFocus?.focus?.(); };
  const dismiss = () => { if (!open) return; close(); opt.onDismiss?.(); };
  const onKey = (e) => { if (e.key === 'Escape') dismiss(); };
  const sheet = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': opt.title || '' },
    opt.title && h('h2', null, opt.title),
    opt.sub && h('p', { class: 'small muted sheet-sub' }, opt.sub),
    opt.content || null,
    opt.items.map((it) => [
      it.group && h('div', { class: 'sheet-group' }, it.group),
      h('button', {
        class: 'sheet-item' + (it.desc ? ' rich' : '') + (it.primary ? ' primary' : ''), disabled: it.disabled,
        onClick: () => { close(); it.onSelect(); },
      }, it.icon || null, it.desc ? h('span', { class: 'sheet-text' }, h('span', { class: 'sheet-label' }, it.label), h('span', { class: 'sheet-desc' }, it.desc)) : it.label),
    ]),
    h('button', { class: 'sheet-item muted', onClick: dismiss }, opt.closeLabel || t('common.cancel')),
  );
  const scrim = h('div', { class: 'sheet-scrim', onClick: (e) => { if (e.target === scrim) dismiss(); } }, sheet);
  document.body.append(scrim);
  document.addEventListener('keydown', onKey);
  const untrack = trackOverlay(dismiss);
  sheet.querySelector('button')?.focus();
  return close;
}

/**
 * 공통 대화상자(SRS-USA-002): 버튼 순서는 [취소][확인]으로 통일한다.
 * @param {{ title: string, body?: string | Node, confirmLabel?: string, danger?: boolean, content?: Node,
 *           onConfirm?: () => boolean | void }} opt onConfirm이 false를 돌려주면 닫지 않는다.
 * @returns {Promise<boolean>}
 */
export function confirmDialog(opt) {
  return new Promise((resolve) => {
    const prevFocus = document.activeElement;
    let open = true;
    const done = (v) => { if (!open) return; open = false; untrack(); scrim.remove(); document.removeEventListener('keydown', onKey); prevFocus?.focus?.(); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') done(false); };
    const ok = h('button', { class: 'btn ' + (opt.danger ? 'danger' : 'primary'), onClick: () => { if (opt.onConfirm?.() !== false) done(true); } }, opt.confirmLabel || t('common.ok'));
    const box = h('div', { class: 'dialog', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'dlg-t' },
      h('h2', { id: 'dlg-t' }, opt.title),
      opt.body ? h('div', { class: 'dialog-body' }, opt.body) : null,
      opt.content || null,
      h('div', { class: 'dialog-actions' }, h('button', { class: 'btn', onClick: () => done(false) }, t('common.cancel')), ok));
    const scrim = h('div', { class: 'sheet-scrim center', onClick: (e) => { if (e.target === scrim) done(false); } }, box);
    document.body.append(scrim);
    document.addEventListener('keydown', onKey);
    const untrack = trackOverlay(() => done(false));
    (box.querySelector('input, select') || ok).focus();
  });
}

/**
 * 값 하나를 입력받는 대화상자.
 * @param {{ title: string, label: string, value?: string, type?: string, min?: number, max?: number, maxlength?: number, confirmLabel?: string }} opt
 * @returns {Promise<string | null>} 취소하면 null
 */
export async function promptDialog(opt) {
  const input = h('input', { id: 'dlg-in', class: 'input', type: opt.type || 'text', value: opt.value ?? '', min: opt.min, max: opt.max, maxlength: opt.maxlength });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); input.closest('.dialog')?.querySelector('.dialog-actions .btn:last-child')?.click(); } });
  const content = h('div', { class: 'field' }, h('label', { for: 'dlg-in' }, opt.label), input);
  const ok = await confirmDialog({ title: opt.title, content, confirmLabel: opt.confirmLabel, onConfirm: () => input.reportValidity() });
  return ok ? input.value : null;
}
