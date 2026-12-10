/**
 * 해시 라우터. 경로 형식: #/path/:param. 정적 호스팅에서 새로고침해도 404가 나지 않도록 해시를 쓴다.
 */

/**
 * @typedef {{ pattern: string, render: (params: Record<string,string>) => (void | (() => void) | Promise<void | (() => void)>) }} Route
 */

/**
 * 경로를 패턴과 대조한다.
 * @param {string} pattern 예: '/doc/:id'
 * @param {string} path 예: '/doc/abc'
 * @returns {Record<string,string> | null}
 */
export function matchRoute(pattern, path) {
  const ps = pattern.split('/').filter(Boolean);
  const xs = path.split('/').filter(Boolean);
  if (ps.length !== xs.length) return null;
  const params = {};
  for (let i = 0; i < ps.length; i++) {
    if (ps[i].startsWith(':')) params[ps[i].slice(1)] = decodeURIComponent(xs[i]);
    else if (ps[i] !== xs[i]) return null;
  }
  return params;
}

/**
 * 라우터 시작.
 * @param {Route[]} routes
 * @param {{ beforeLeave?: () => Promise<void> }} [opt]
 */
export function startRouter(routes, opt = {}) {
  let cleanup = null;
  let current = null;
  let restoring = false;
  async function go() {
    const path = location.hash.replace(/^#/, '') || '/';
    if (restoring) { restoring = false; stamp(path, true); return; }
    stamp(path, replacing);
    replacing = false;
    if (opt.beforeLeave) await opt.beforeLeave();
    // 이탈 확인(SRS-CNT-011): 거부하면 이전 주소로 되돌리고 화면을 유지한다.
    if (leaveGuard && current !== null && !(await leaveGuard())) {
      restoring = true;
      location.replace('#' + current);
      return;
    }
    leaveGuard = null;
    current = path;
    if (typeof cleanup === 'function') cleanup();
    cleanup = null;
    for (const r of routes) {
      const params = matchRoute(r.pattern, path);
      if (params) { cleanup = await r.render(params); return; }
    }
    location.replace('#/');
  }
  addEventListener('hashchange', go);
  // data-back 링크(앱 바 ←, 학습 닫기·목록으로) = 뒤로 가기, data-replace 링크(다시 하기 등) = 현재 화면 교체.
  document.addEventListener('click', (e) => {
    const a = /** @type {HTMLElement} */ (e.target)?.closest?.('a[data-back], a[data-replace]');
    if (!a || e.defaultPrevented || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    const href = a.getAttribute('href') || '#/';
    if (a.hasAttribute('data-back')) goBack(href); else replaceTo(href);
  });
  go();
}

/** @type {(() => Promise<boolean>) | null} */
let leaveGuard = null;

// ---------- 방문 기록(뒤로 가기 목적지 판단) ----------
// history.state.i = 이 항목의 기록 위치. trail[i] = 그 위치의 경로. 새로고침해도 이어지게 sessionStorage에 둔다.
const TRAIL_KEY = 'recitation.trail';
/** @type {string[]} */
let trail = [];
try { trail = JSON.parse(sessionStorage.getItem(TRAIL_KEY) || '[]'); } catch { trail = []; }
let pos = -1;
let replacing = false;
const normPath = (p) => String(p).replace(/^#/, '') || '/';

/** 현재 기록 항목에 위치를 매긴다. 위치가 없는 항목은 새로 쌓인 것(교체면 현재 위치를 이어받는다). */
function stamp(path, replaced) {
  const i = typeof history.state?.i === 'number' ? history.state.i : replaced && pos >= 0 ? pos : pos + 1;
  if (history.state?.i !== i) history.replaceState({ ...(history.state || {}), i }, '');
  if (i > pos && !replaced) trail.length = i; // 새 항목: 앞으로 가기 기록은 버린다.
  trail[i] = path;
  pos = i;
  try { sessionStorage.setItem(TRAIL_KEY, JSON.stringify(trail)); } catch { /* 저장 실패는 무시 */ }
}

/**
 * 앱 화면의 "뒤로"(앱 바 ← 버튼, 작업 완료 후 복귀). 바로 앞 기록이 목적지면 브라우저 기록을 한 칸 되돌리고,
 * 아니면 현재 항목을 목적지로 교체한다. 어느 쪽이든 떠난 화면이 기록에 남지 않아,
 * 그다음 기기 뒤로 가기가 방금 떠난 화면(예: 구조 편집)으로 돌아가지 않는다.
 * @param {string} target '#/doc/1' 또는 '/doc/1'
 */
export function goBack(target) {
  const to = normPath(target);
  if (pos > 0 && trail[pos - 1] === to) { history.back(); return; }
  replacing = true;
  location.replace('#' + to);
}

/**
 * 현재 화면을 기록에 남기지 않고 다른 화면으로 바꾼다(등록 완료 → 뷰어처럼 끝난 화면으로 돌아가면 안 될 때).
 * @param {string} path
 */
export function replaceTo(path) {
  replacing = true;
  location.replace('#' + normPath(path));
}

/**
 * 현재 화면의 이탈 확인 함수를 등록한다. false를 돌려주면 이동을 취소한다. 화면이 바뀌면 자동 해제된다.
 * @param {(() => Promise<boolean>) | null} fn
 */
export function setLeaveGuard(fn) { leaveGuard = fn; }

/**
 * 비동기 화면 그리기가 끝났을 때 아직 같은 주소인지 확인하는 함수를 만든다.
 * 느린 화면(설정 등)이 다른 화면으로 이동한 뒤 늦게 끝나 새 화면을 덮어쓰지 않게 한다.
 * @returns {() => boolean}
 */
export function renderTicket() {
  const hash = location.hash;
  return () => location.hash === hash;
}

/** 화면 이동. */
export const navigate = (path) => { location.hash = path; };
