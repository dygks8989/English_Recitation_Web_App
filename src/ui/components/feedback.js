/**
 * 토스트 알림과 하단 시트(모바일 액션 시트, PC에서는 가운데 대화상자).
 */
import { h } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { trackOverlay } from '../../core/router.js';

let toastTimer = null;
let toastAt = 0;
// 토스트는 띄운 직후의 화면 이동(저장 → 목록 복귀 등)까지만 따라가고, 그 뒤 다른 화면으로 가면 지운다.
// 열린 시트·대화상자도 주소가 바뀌면 닫는다(다른 화면 위에 남지 않게).
globalThis.addEventListener?.('hashchange', () => {
  if (Date.now() - toastAt > 600) { document.querySelector('.toast')?.remove(); clearTimeout(toastTimer); }
});
/** 주소가 바뀌면 fn을 부르는 감시를 건다. 돌려받은 함수로 해제한다. */
function onLeave(fn) {
  const hash = location.hash;
  const handler = () => { if (location.hash !== hash) fn(); };
  addEventListener('hashchange', handler);
  return () => removeEventListener('hashchange', handler);
}

/**
 * 짧은 알림을 띄운다.
 * @param {string} message
 * @param {number} [ms]
 */
export function toast(message, ms = 2600) {
  document.querySelector('.toast')?.remove();
  const el = h('div', { class: 'toast', role: 'status', 'aria-live': 'polite' }, message);
  document.body.append(el);
  toastAt = Date.now();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.remove(), ms);
}

/**
 * 오류 문구에서 오류 코드(SRS-USA-005의 "(E-영역-번호)")를 떼어 본문 아래 작은 글씨로 보인다.
 * 사용자는 무엇이 왜 안 되는지를 먼저 읽고, 코드는 문의·기록용으로만 남긴다.
 * @param {string} text
 * @returns {(string | Node)[]}
 */
export function errMsg(text) {
  const m = /\s*\(?(E-[A-Z]{3}-\d{3})\)?\.?/.exec(text);
  if (!m) return [text];
  const body = (text.slice(0, m.index) + (text.slice(m.index + m[0].length).startsWith('.') ? '' : ' ') + text.slice(m.index + m[0].length)).trim();
  return [body, h('span', { class: 'err-code' }, t('common.errCode', { code: m[1] }))];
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
  const close = () => { if (!open) return; open = false; untrack(); unwatch(); scrim.remove(); document.removeEventListener('keydown', onKey); prevFocus?.focus?.({ preventScroll: true }); };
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
  const unwatch = onLeave(dismiss);
  sheet.querySelector('button')?.focus();
  return close;
}

// 시트·대화상자를 닫을 때 포커스는 preventScroll로 돌려준다: 가상 키보드가 아직 화면을 줄인 상태면
// 포커스 복귀가 본문을 스크롤시켜 읽던 위치가 바뀐다(내 번역 저장 후 위치 이동 문제).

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
    const done = (v) => { if (!open) return; open = false; untrack(); unwatch(); scrim.remove(); document.removeEventListener('keydown', onKey); prevFocus?.focus?.({ preventScroll: true }); resolve(v); };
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
    const unwatch = onLeave(() => done(false));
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

/**
 * 결과 점수에 맞춘 한 줄 격려(성장 관점: 낮은 점수도 다음 행동을 알려 준다).
 * @param {number} rate 0~100
 * @returns {HTMLElement}
 */
export function cheer(rate) {
  const band = rate >= 90 ? 'top' : rate >= 80 ? 'good' : rate >= 50 ? 'mid' : 'low';
  return h('p', { class: 'cheer' }, t(`cheer.${band}`));
}

/**
 * 완료 축하: 화면 위에서 색종이가 잠깐 떨어진다(1.6초, 클릭을 막지 않음). 동작 줄이기 설정이면 생략한다.
 */
export function celebrate() {
  if (globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  document.querySelector('.confetti')?.remove();
  const colors = ['var(--accent)', '#F2B705', '#2BB673', '#EF5D60', '#7C5CFF'];
  const box = h('div', { class: 'confetti', 'aria-hidden': 'true' },
    Array.from({ length: 28 }, (_, i) => h('i', { style: `left: ${(i * 37) % 100}%; background: ${colors[i % colors.length]}; animation-delay: ${(i % 7) * 60}ms; --dx: ${((i * 53) % 60) - 30}px; --rot: ${(i * 97) % 360}deg` })));
  document.body.append(box);
  setTimeout(() => box.remove(), 1800);
}
