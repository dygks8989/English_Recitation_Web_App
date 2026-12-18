/**
 * 시작 화면(로딩, index.html `#splash`): 앱을 불러오는 동안과 새 버전을 적용하는 동안 로고·상태를 보인다.
 * 첫 화면이 그려지면 `hideSplash`로 닫고, 업데이트로 다시 불러오기 직전에는 `showSplash`로 다시 띄운다.
 */

const el = () => document.getElementById('splash');

/**
 * 시작 화면을 바로 보이고 상태 문구를 바꾼다(없으면 만들지 않는다: 화면 안 뷰어 등).
 * @param {string} [message]
 */
export function showSplash(message) {
  const s = el();
  if (!s) return;
  s.className = 'now';
  const msg = s.querySelector('.sp-msg');
  if (message && msg) msg.textContent = message;
}

/** 시작 화면을 서서히 닫고 문서에서 뗀다. */
export function hideSplash() {
  const s = el();
  if (!s || s.classList.contains('out')) return;
  s.classList.add('out');
  setTimeout(() => s.remove(), 300);
}

/**
 * 화면 영역에 첫 내용이 들어오면 시작 화면을 닫는다(늦어도 `maxMs` 뒤에는 닫는다).
 * @param {HTMLElement} main 첫 화면이 그려질 요소
 * @param {number} [maxMs]
 */
export function hideSplashWhenReady(main, maxMs = 8000) {
  if (!el()) return;
  if (main.childElementCount) { hideSplash(); return; }
  const done = () => { obs.disconnect(); clearTimeout(timer); hideSplash(); };
  const obs = new MutationObserver(() => { if (main.childElementCount) done(); });
  const timer = setTimeout(done, maxMs);
  obs.observe(main, { childList: true });
}
