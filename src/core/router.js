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
    if (restoring) { restoring = false; return; }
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
  go();
}

/** @type {(() => Promise<boolean>) | null} */
let leaveGuard = null;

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
