/**
 * 메인 테마 색(SRS-USA-006)과 화면 모드(SRS-USA-007).
 * 색 계산은 순수 함수로 두어 Node에서 시험한다. applyTheme()만 DOM을 만진다.
 */

/** 프리셋 8종(흰 글자 대비 4.5:1 이상). 이름은 ko.json의 theme.preset.<id>. */
export const THEME_PRESETS = Object.freeze([
  { id: 'indigo', hex: '#2F4FD0' },
  { id: 'ocean', hex: '#0E6BA8' },
  { id: 'teal', hex: '#0F766E' },
  { id: 'green', hex: '#2F7D32' },
  { id: 'amber', hex: '#A35208' },
  { id: 'rose', hex: '#BE185D' },
  { id: 'purple', hex: '#6D28D9' },
  { id: 'graphite', hex: '#3F3F46' },
]);

/** 모드별 바탕색(대비 계산 기준). styles/tokens.css의 --bg와 같아야 한다. */
export const SURFACES = Object.freeze({ light: '#F6F5F1', dark: '#121214' });

export const MIN_CONTRAST = 4.5;

/** @param {string} hex '#RRGGBB' */
export function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) throw new Error(`색 형식 오류: ${hex}`);
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** @param {number[]} rgb */
export const rgbToHex = (rgb) => '#' + rgb.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('').toUpperCase();

/** WCAG 상대 휘도. */
export function luminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 대비(1~21). */
export function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * 기준색과의 대비가 min 이상이 될 때까지 색을 흰색 또는 검은색 쪽으로 섞는다.
 * @param {string} hex 원래 색
 * @param {string} against 대비 기준색
 * @param {'darken'|'lighten'} direction
 * @param {number} [min]
 * @returns {string}
 */
export function adjustForContrast(hex, against, direction, min = MIN_CONTRAST) {
  const rgb = hexToRgb(hex);
  const target = direction === 'darken' ? [0, 0, 0] : [255, 255, 255];
  for (let t = 0; t <= 1.0001; t += 0.02) {
    const c = rgbToHex(rgb.map((v, i) => v + (target[i] - v) * t));
    if (contrast(c, against) >= min) return c;
  }
  return rgbToHex(target);
}

/**
 * 화면 모드 결정.
 * @param {'system'|'light'|'dark'} mode
 * @param {boolean} systemDark prefers-color-scheme: dark 여부
 * @returns {'light'|'dark'}
 */
export const resolveMode = (mode, systemDark) => (mode === 'system' ? (systemDark ? 'dark' : 'light') : mode);

/**
 * 테마 토큰 계산.
 * - accent: 버튼·선택 바탕(흰 글자 4.5:1 보장, 부족하면 어둡게 보정).
 * - accentInk: 바탕 위 글자·아이콘·하이라이트 테두리(현재 모드 바탕과 4.5:1 보장).
 * - accentSoft: 선택·하이라이트 옅은 바탕.
 * @param {string} themeColor 사용자 선택 색
 * @param {'light'|'dark'} mode
 * @returns {{ accent: string, accentInk: string, accentSoft: string, adjusted: boolean }}
 */
export function computeTheme(themeColor, mode) {
  const accent = adjustForContrast(themeColor, '#FFFFFF', 'darken');
  const bg = SURFACES[mode];
  const accentInk = mode === 'dark' ? adjustForContrast(accent, bg, 'lighten') : adjustForContrast(accent, bg, 'darken');
  const [r, g, b] = hexToRgb(accent);
  const accentSoft = mode === 'dark'
    ? rgbToHex([r, g, b].map((v, i) => hexToRgb(bg)[i] + (v - hexToRgb(bg)[i]) * 0.28))
    : rgbToHex([r, g, b].map((v) => v + (255 - v) * 0.86));
  return { accent, accentInk, accentSoft, adjusted: accent !== themeColor.toUpperCase() };
}

/**
 * 문서에 테마를 적용한다(200ms 이내 반영, SRS-USA-006).
 * @param {{ themeColor: string, colorMode: 'system'|'light'|'dark' }} s
 * @param {Document} [doc]
 */
export function applyTheme(s, doc = globalThis.document) {
  const systemDark = globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
  const mode = resolveMode(s.colorMode, systemDark);
  const t = computeTheme(s.themeColor, mode);
  const root = doc.documentElement;
  root.dataset.mode = mode;
  root.style.setProperty('--accent', t.accent);
  root.style.setProperty('--accent-ink', t.accentInk);
  root.style.setProperty('--accent-soft', t.accentSoft);
  doc.querySelector('meta[name="theme-color"]')?.setAttribute('content', mode === 'dark' ? SURFACES.dark : t.accent);
  return t;
}
