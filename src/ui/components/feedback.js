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
  let restoreScroll = () => {};
  let open = true;
  const close = () => { if (!open) return; open = false; untrack(); unwatch(); scrim.remove(); document.removeEventListener('keydown', onKey); prevFocus?.focus?.({ preventScroll: true }); restoreScroll(); };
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
  restoreScroll = keepScroll(scrim);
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
 * 화면 위에 여는 창 동안 뒤 화면의 스크롤 위치를 지킨다. Android Chrome은 창 안 입력칸에 키보드가 뜨면 입력칸을 보이게 하려고
 * 문서 자체를 스크롤하고, 키보드가 닫혀도 되돌리지 않는다(내 번역 저장 후 읽던 위치가 바뀌던 원인, v0.32.0).
 * 열 때 문서·스크롤 영역(페이지 모드 본문 등)의 위치를 적어 두고, 닫을 때 바로 + 키보드가 닫히는 동안(화면 크기 변화·0.7초)
 * 되돌린다. 닫은 뒤 사용자가 직접 스크롤하면(터치·휠·키) 더 되돌리지 않는다.
 * 키보드가 닫히는 동안의 지연 복원은 창 안에서 입력칸을 썼을 때만 하고, 주소가 바뀌면(다른 화면으로 이동) 하지 않는다 —
 * 목차 이동처럼 닫은 직후 일부러 옮기는 위치를 되돌리지 않게.
 * @param {HTMLElement} overlay 창(바깥 틀). 안에서 입력칸에 포커스가 가면 키보드가 뜬 것으로 본다
 * @returns {() => void} 닫을 때 부를 복원 함수
 */
export function keepScroll(overlay) {
  const x = scrollX, y = scrollY;
  const hash = location.hash;
  const boxes = [...document.querySelectorAll('.reader, main, [data-scroller]')].map((el) => ({ el, left: el.scrollLeft, top: el.scrollTop }));
  let typed = false;
  overlay.addEventListener('focusin', (e) => { if (/** @type {HTMLElement} */ (e.target).matches?.('input, textarea, select, [contenteditable]')) typed = true; });
  return () => {
    let stop = false;
    const restore = () => {
      if (stop || location.hash !== hash) return;
      if (scrollX !== x || scrollY !== y) scrollTo({ left: x, top: y, behavior: 'instant' });
      for (const b of boxes) if (b.el.isConnected && (b.el.scrollLeft !== b.left || b.el.scrollTop !== b.top)) { b.el.scrollLeft = b.left; b.el.scrollTop = b.top; }
    };
    const end = () => { stop = true; vv?.removeEventListener('resize', restore); for (const ev of ['touchstart', 'wheel', 'keydown']) removeEventListener(ev, end, true); };
    const vv = globalThis.visualViewport;
    restore();
    if (!typed) return;
    vv?.addEventListener('resize', restore);
    for (const ev of ['touchstart', 'wheel', 'keydown']) addEventListener(ev, end, { capture: true, passive: true });
    requestAnimationFrame(restore);
    setTimeout(restore, 300);
    setTimeout(() => { restore(); end(); }, 700);
  };
}

/** 대화상자 제목 ID 일련번호(겹쳐 열린 창끼리 ID가 겹치지 않게). */
let dialogSeq = 0;

/**
 * 공통 대화상자(SRS-USA-002): 버튼 순서는 [취소][확인]으로 통일한다.
 * @param {{ title: string, body?: string | Node, confirmLabel?: string, danger?: boolean, content?: Node,
 *           onConfirm?: () => boolean | void, pinTop?: boolean }} opt onConfirm이 false를 돌려주면 닫지 않는다.
 *   pinTop: 처음 열린 자리에서 위 끝을 고정한다(내용이 늘어도 창이 위로 움직이지 않고 아래로만 늘어난다).
 * @returns {Promise<boolean>}
 */
export function confirmDialog(opt) {
  return new Promise((resolve) => {
    const prevFocus = document.activeElement;
    let restoreScroll = () => {};
    let open = true;
    const done = (v) => { if (!open) return; open = false; untrack(); unwatch(); scrim.remove(); document.removeEventListener('keydown', onKey); prevFocus?.focus?.({ preventScroll: true }); restoreScroll(); resolve(v); };
    // 대화상자 위에 대화상자를 겹쳐 열 수 있다(내 사전 뜻별 카테고리) → Esc는 맨 위 창만 닫는다.
    const onKey = (e) => { if (e.key === 'Escape' && [...document.querySelectorAll('.sheet-scrim')].pop() === scrim) done(false); };
    const ok = h('button', { class: 'btn ' + (opt.danger ? 'danger' : 'primary'), onClick: () => { if (opt.onConfirm?.() !== false) done(true); } }, opt.confirmLabel || t('common.ok'));
    const titleId = `dlg-t${++dialogSeq}`;
    const box = h('div', { class: 'dialog', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': titleId },
      h('h2', { id: titleId }, opt.title),
      opt.body ? h('div', { class: 'dialog-body' }, opt.body) : null,
      opt.content || null,
      h('div', { class: 'dialog-actions' }, h('button', { class: 'btn', onClick: () => done(false) }, t('common.cancel')), ok));
    const scrim = h('div', { class: 'sheet-scrim center', onClick: (e) => { if (e.target === scrim) done(false); } }, box);
    restoreScroll = keepScroll(scrim);
    document.body.append(scrim);
    if (opt.pinTop) {
      // 가운데 정렬 창은 내용이 늘면 절반만큼 위로 올라간다 → 지금 위치를 위 여백으로 바꿔 고정한다.
      const top = Math.max(16, Math.round(box.getBoundingClientRect().top));
      scrim.style.alignItems = 'flex-start';
      scrim.style.paddingTop = `${top}px`;
      box.style.maxHeight = `calc(100dvh - ${top + 16}px)`;
    }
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
