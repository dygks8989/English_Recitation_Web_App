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
  async function go() {
    const path = location.hash.replace(/^#/, '') || '/';
    if (opt.beforeLeave) await opt.beforeLeave();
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

/** 화면 이동. */
export const navigate = (path) => { location.hash = path; };
