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
    // 기기 뒤로 가기 = "위로"(v0.48.0 사용자 요구): 떠난 화면의 앱 바 ← 목적지(부모 화면)가 있고 도착한 곳이 그것이 아니면
    // 도착한 기록 항목을 부모 화면으로 바꾼다(파일 탐색기의 "위로"처럼). 앱이 직접 이동한 경우(goBack 등)는 그대로.
    const up = upTarget;
    const isBack = !replacing && !pendingNav && !history.state?.ov && typeof history.state?.i === 'number' && history.state.i < pos;
    if (isBack && up && up !== path && current !== null) {
      stamp(path, false);
      replacing = true;
      location.replace('#' + up);
      return;
    }
    stamp(path, replacing);
    replacing = false;
    pendingNav = false;
    if (releaseTimer) { clearTimeout(releaseTimer); releaseTimer = null; }
    overlays.length = 0; // 화면이 바뀌면 이전 화면의 오버레이 기록은 버린다(닫기 함수는 부르지 않음: 선택 넘겨주기 등 보존)
    if (opt.beforeLeave) await opt.beforeLeave();
    // 이탈 확인(SRS-CNT-011): 거부하면 이전 주소로 되돌리고 화면을 유지한다. 확인 대화상자는 기록에 올리지 않는다.
    guarding = true;
    const stay = leaveGuard && current !== null && !(await leaveGuard().finally(() => { guarding = false; }));
    guarding = false;
    if (stay) {
      restoring = true;
      location.replace('#' + current);
      return;
    }
    leaveGuard = null;
    upTarget = null; // 새 화면이 앱 바를 그리며 다시 정한다
    current = path;
    if (typeof cleanup === 'function') cleanup();
    cleanup = null;
    for (const r of routes) {
      const params = matchRoute(r.pattern, path);
      if (params) { cleanup = await r.render(params); return; }
    }
    location.replace('#/');
  }
  // 오버레이 기록 항목을 되돌릴 때 브라우저가 예전 스크롤 위치로 되감지 않게 한다(화면이 직접 위치를 정한다).
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  addEventListener('hashchange', go);
  addEventListener('popstate', onPop);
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
/** @type {string | null} 지금 화면의 "위로" 목적지(앱 바 ← 주소). 기기 뒤로 가기가 이곳으로 간다. */
let upTarget = null;

/**
 * 지금 화면의 부모 화면을 알린다(앱 바 ← 목적지). 기기 뒤로 가기도 앞 기록 대신 이곳으로 간다.
 * @param {string | null} target '#/doc/1' 또는 '/doc/1'
 */
export function setUpTarget(target) { upTarget = target ? normPath(target) : null; }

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
  const depth = history.state?.ovDepth || 0; // 열린 오버레이 기록 항목은 함께 건너뛴다
  pendingNav = true;
  if (pos > 0 && trail[pos - 1] === to) { history.go(-1 - depth); return; }
  replacing = true;
  if (depth) { closeAllOverlays(); history.go(-depth); afterPop = () => location.replace('#' + to); return; }
  location.replace('#' + to);
}

/**
 * 현재 화면을 기록에 남기지 않고 다른 화면으로 바꾼다(등록 완료 → 뷰어처럼 끝난 화면으로 돌아가면 안 될 때).
 * @param {string} path
 */
export function replaceTo(path) {
  pendingNav = true;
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
export const navigate = (path) => { pendingNav = true; location.hash = path; };

// ---------- 오버레이(시트·대화상자·패널)와 기기 뒤로 가기 ----------
// 오버레이를 열면 같은 주소의 기록 항목을 하나 쌓는다(state.ov = 오버레이 번호, ovDepth = 화면 위 오버레이 수).
// 기기 뒤로 가기는 그 항목을 꺼내므로 화면은 그대로 두고 맨 위 오버레이만 닫는다.
// 오버레이를 버튼·Esc로 닫으면 쌓았던 항목을 되돌린다(이번 작업이 끝난 뒤 history.back).
//  - 되돌리기 전에 새 오버레이가 열리면(메뉴 → 대화상자) 그 항목을 새 오버레이 것으로 바꿔 쓴다.
//  - 되돌리는 중(비동기)에 열리면 되돌리기가 끝난 뒤 쌓는다(새 항목이 되돌리기에 지워지지 않게).
//  - 닫으면서 다른 화면으로 가면 항목이 아래에 남는데, 나중에 뒤로 가기로 그 항목에 도착하면 한 칸 더 뒤로 간다.
/** @type {{ id: number, close: () => void, hash: string, pushed: boolean }[]} */
const overlays = [];
let ovSeq = Date.now();
let pendingNav = false;
let guarding = false;
let backInFlight = false;
/** @type {ReturnType<typeof setTimeout> | null} */
let releaseTimer = null;
let releaseId = 0;
/** @type {(() => void) | null} */
let afterPop = null;

function pushEntry(o) {
  history.pushState({ ...(history.state || {}), ov: o.id, ovDepth: (history.state?.ovDepth || 0) + 1 }, '');
  o.pushed = true;
}

function onPop() {
  backInFlight = false;
  if (afterPop) { const f = afterPop; afterPop = null; f(); return; }
  const ov = history.state?.ov || 0;
  // 지금 항목보다 위에 있던 오버레이를 닫는다(번호는 열린 순서대로 커진다). 아직 쌓지 않은 것은 남긴다.
  for (let k = overlays.length - 1; k >= 0; k--) {
    const o = overlays[k];
    if (!o.pushed || o.id <= ov) continue;
    overlays.splice(k, 1);
    // 다른 화면으로 가는 뒤로 가기면 닫지 않는다(그 화면은 곧 정리된다).
    if (o.hash === location.hash) { try { o.close(); } catch { /* 닫기 실패는 무시 */ } }
  }
  // 이미 닫힌 오버레이의 남은 항목에 도착했으면 한 칸 더 뒤로.
  if (ov && !overlays.some((o) => o.id === ov && o.pushed)) { backInFlight = true; history.back(); return; }
  for (const o of overlays) if (!o.pushed && o.hash === location.hash) pushEntry(o);
}

function closeAllOverlays() {
  while (overlays.length) { try { overlays.pop().close(); } catch { /* 무시 */ } }
}

/**
 * 오버레이를 기기 뒤로 가기와 연결한다. 오버레이를 열 때 부르고, 스스로 닫힐 때는 돌려받은 함수를 부른다.
 * 기기 뒤로 가기를 누르면 close가 불린다(그때 close 안에서 돌려받은 함수를 다시 불러도 된다).
 * 화면 이탈 확인 중에 열리는 대화상자는 기록에 올리지 않는다.
 * @param {() => void} close 오버레이를 닫는 함수
 * @returns {() => void} 오버레이가 닫혔음을 알리는 함수(여러 번 불러도 된다)
 */
export function trackOverlay(close) {
  if (guarding || typeof history.pushState !== 'function') return () => {};
  const o = { id: ++ovSeq, close, hash: location.hash, pushed: false };
  overlays.push(o);
  if (releaseTimer && history.state?.ov === releaseId) {
    // 방금 닫힌 오버레이의 항목을 이어받는다.
    clearTimeout(releaseTimer);
    releaseTimer = null;
    history.replaceState({ ...history.state, ov: o.id }, '');
    o.pushed = true;
  } else if (!backInFlight) pushEntry(o);
  return () => {
    const k = overlays.findIndex((x) => x.id === o.id);
    if (k < 0) return; // 뒤로 가기로 이미 닫힘
    overlays.splice(k, 1);
    if (!o.pushed || history.state?.ov !== o.id || releaseTimer || backInFlight) return;
    // 닫는 함수 안에서 바로 다른 화면으로 이동하거나 다른 오버레이를 열 수 있으므로, 이번 작업이 끝난 뒤 정한다.
    releaseId = o.id;
    releaseTimer = setTimeout(() => {
      releaseTimer = null;
      if (!pendingNav && history.state?.ov === o.id) { backInFlight = true; history.back(); }
    }, 0);
  };
}
