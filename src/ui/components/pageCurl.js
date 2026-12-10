/**
 * 책장 말림 넘김 효과(뷰어 페이지 모드). 종이 모서리를 잡아 끌면 접힘선을 따라 종이가 말려 올라가고 뒷면이 보인다.
 *
 * 기하(쪽 좌표, 원점 = 쪽 왼쪽 위, 크기 W×H):
 * - C = 잡은 모서리(오른쪽 아래 (W,H) 또는 오른쪽 위 (W,0)), P = 모서리가 지금 있는 곳(손가락).
 * - 접힘선 = 선분 CP의 수직 이등분선(중점 M, 단위 법선 n = (C-P)/|C-P|, C 쪽이 +).
 * - 접힘선의 C 쪽 부분이 들려 접힘선에 대해 반사된 자리(뒷면)로 간다. 나머지는 평평하게 남는다.
 * - 들린 자리(C 쪽 영역)에는 아래 쪽(다음 쪽)이 보이고, 접힘선 가까이에 들린 종이의 그림자가 진다.
 * - 뒷면은 같은 내용을 흐리게(비침) 보이고, 접힘선 → 먼 끝으로 밝은 띠 → 어두움 음영을 주어 말린 곡면처럼 보이게 한다.
 * DOM: 평평한 앞면(clip-path), 아래 그림자(clip-path + 그라디언트), 뒷면(반사 행렬 transform + clip-path + 그라디언트).
 */
import { h } from '../../core/dom.js';

/**
 * 직사각형 [0,W]×[0,H]를 반평면으로 자른 다각형(Sutherland–Hodgman). side(p) ≥ 0인 쪽을 남긴다.
 * @param {number} W @param {number} H
 * @param {(p: [number, number]) => number} side
 * @returns {[number, number][]}
 */
export function clipRect(W, H, side) {
  const pts = /** @type {[number, number][]} */ ([[0, 0], [W, 0], [W, H], [0, H]]);
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const sa = side(a), sb = side(b);
    if (sa >= 0) out.push(a);
    if ((sa >= 0) !== (sb >= 0)) {
      const t = sa / (sa - sb);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}

/**
 * 접힘 기하(순수 함수).
 * @param {number} W @param {number} H
 * @param {[number, number]} C 잡은 모서리
 * @param {[number, number]} P 모서리의 현재 위치
 * @returns {null | { flat: [number, number][], lifted: [number, number][], matrix: number[], n: [number, number], M: [number, number], depth: number }}
 *   null = 접힘 없음(P ≈ C). matrix = CSS matrix(a,b,c,d,e,f): 접힘선에 대한 반사. depth = 접힘선 ~ C 거리.
 */
export function foldGeometry(W, H, C, P) {
  const dx = C[0] - P[0], dy = C[1] - P[1];
  const len = Math.hypot(dx, dy);
  if (len < 0.5) return null;
  const n = /** @type {[number, number]} */ ([dx / len, dy / len]);
  const M = /** @type {[number, number]} */ ([(C[0] + P[0]) / 2, (C[1] + P[1]) / 2]);
  const side = (p) => (p[0] - M[0]) * n[0] + (p[1] - M[1]) * n[1];
  const k = M[0] * n[0] + M[1] * n[1];
  // 반사: X' = (I - 2nnᵀ)X + 2(M·n)n
  const matrix = [1 - 2 * n[0] * n[0], -2 * n[0] * n[1], -2 * n[0] * n[1], 1 - 2 * n[1] * n[1], 2 * k * n[0], 2 * k * n[1]];
  return { flat: clipRect(W, H, (p) => -side(p)), lifted: clipRect(W, H, side), matrix, n, M, depth: len / 2 };
}

const poly = (pts) => (pts.length >= 3 ? `polygon(${pts.map(([x, y]) => `${x.toFixed(1)}px ${y.toFixed(1)}px`).join(',')})` : 'polygon(0 0,0 0,0 0)');

/**
 * 법선 n 방향 그라디언트(접힘선에서 거리 s px 기준 색 정지점). CSS 각도는 위 = 0deg, 오른쪽 = 90deg.
 * @param {number} W @param {number} H
 * @param {[number, number]} n
 * @param {[number, number]} M
 * @param {[string, number][]} stops [색, 접힘선에서 n 방향 거리(px)]
 */
function foldGradient(W, H, n, M, stops) {
  const ang = Math.atan2(n[0], -n[1]);
  const L = Math.abs(W * Math.sin(ang)) + Math.abs(H * Math.cos(ang)); // 그라디언트 선 길이
  const s0 = (M[0] - W / 2) * n[0] + (M[1] - H / 2) * n[1] + L / 2; // 접힘선의 그라디언트 선 위치
  return `linear-gradient(${(ang * 180 / Math.PI).toFixed(2)}deg, ${stops.map(([c, s]) => `${c} ${(s0 + s).toFixed(1)}px`).join(', ')})`;
}

/**
 * 쪽 말림 효과 요소.
 * @param {{ content: HTMLElement, rect: { left: number, top: number, width: number, height: number }, host: HTMLElement }} o
 *   content: 쪽 내용(복제본). 앞면에 쓰고 뒷면 비침용으로 한 번 더 복제한다.
 */
export function createPageCurl({ content, rect, host }) {
  const W = rect.width, H = rect.height;
  const back = /** @type {HTMLElement} */ (content.cloneNode(true));
  const front = h('div', { class: 'curl-front' }, content);
  const under = h('div', { class: 'curl-under' });
  const backFace = h('div', { class: 'curl-back' }, h('div', { class: 'curl-bleed' }, back), h('div', { class: 'curl-back-shade' }));
  const backWrap = h('div', { class: 'curl-back-wrap' }, backFace);
  const root = h('div', { class: 'page-curl', 'aria-hidden': 'true', style: `left: ${rect.left}px; top: ${rect.top}px; width: ${W}px; height: ${H}px` },
    front, under, backWrap);
  host.append(root);
  const shade = /** @type {HTMLElement} */ (backFace.lastElementChild);
  let C = /** @type {[number, number]} */ ([W, H]);
  let P = /** @type {[number, number]} */ ([W, H]);
  let raf = 0;

  /** 모서리 위치를 그린다. */
  function set(p) {
    P = p;
    const g = foldGeometry(W, H, C, P);
    if (!g) {
      front.style.clipPath = ''; under.style.display = 'none'; backWrap.style.display = 'none';
      return;
    }
    under.style.display = ''; backWrap.style.display = '';
    front.style.clipPath = poly(g.flat);
    // 들린 자리에 지는 그림자: 접힘선에서 진하고 깊이의 40%까지 옅어진다.
    under.style.clipPath = poly(g.lifted);
    const sh = Math.min(48, g.depth * 0.45);
    under.style.background = foldGradient(W, H, g.n, g.M, [['rgba(0,0,0,.30)', 0], ['rgba(0,0,0,.10)', sh * 0.45], ['rgba(0,0,0,0)', sh]]);
    // 뒷면: 반사 + 같은 영역으로 자르기, 접힘선 → 먼 끝 음영(말린 곡면)
    backFace.style.transform = `matrix(${g.matrix.map((v) => v.toFixed(5)).join(',')})`;
    backFace.style.clipPath = poly(g.lifted);
    const d = g.depth * 2; // 접힘선 ~ 들린 끝(모서리 C)까지 n 방향 거리의 상한
    shade.style.background = foldGradient(W, H, g.n, g.M, [
      ['rgba(0,0,0,.22)', 0], ['rgba(255,255,255,.18)', Math.min(28, d * 0.18)], ['rgba(255,255,255,0)', Math.min(70, d * 0.45)], ['rgba(0,0,0,.10)', d]]);
  }

  /**
   * 모서리를 to로 옮기는 애니메이션(가운데쯤 lift만큼 들어 올림).
   * @param {[number, number]} to
   * @param {{ duration?: number, lift?: number }} [o]
   * @returns {Promise<void>}
   */
  function animateTo(to, o = {}) {
    cancelAnimationFrame(raf);
    const from = /** @type {[number, number]} */ ([...P]);
    const dur = o.duration ?? 560;
    const lift = o.lift ?? 0;
    const t0 = performance.now();
    return new Promise((resolve) => {
      const step = (now) => {
        const t = Math.min(1, (now - t0) / dur);
        const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; // easeInOutCubic
        set([from[0] + (to[0] - from[0]) * e, from[1] + (to[1] - from[1]) * e - lift * Math.sin(Math.PI * e)]);
        if (t < 1) raf = requestAnimationFrame(step); else resolve();
      };
      raf = requestAnimationFrame(step);
    });
  }

  return {
    root,
    W, H,
    /** 잡을 모서리: 'bottom'(오른쪽 아래) 또는 'top'(오른쪽 위). */
    grab(corner) { C = [W, corner === 'top' ? 0 : H]; },
    get corner() { return C; },
    /** 내용 세로 위치 보정(앞면·뒷면 비침 모두). */
    setOffset(y) { content.style.transform = back.style.transform = `translateY(${y}px)`; },
    set,
    animateTo,
    destroy() { cancelAnimationFrame(raf); root.remove(); },
  };
}
