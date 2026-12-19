/**
 * 선 아이콘(장식용, aria-hidden). 의미가 필요한 곳은 버튼에 aria-label을 단다.
 */
import { s } from '../../core/dom.js';

const PATHS = {
  library: 'M4 5h6v14H4zM14 5h6v14h-6z',
  // 학습 콘텐츠: 학사모(암송·퀴즈·평가를 묶는 "학습")
  learn: 'M2 9l10-5 10 5-10 5zM6 11v5c3 2.5 9 2.5 12 0v-5M22 9v6',
  // 책갈피·요약 정리·하이라이트 묶음
  // 연속 학습(불꽃)
  flame: 'M12 3c1 3.5 5 5.5 5 10a5 5 0 0 1-10 0c0-2 .9-3.4 2-4.4 0 1.8.9 2.9 2 2.9 0-2.8-1-5.6 1-8.5z',
  // 성장 배지: 시계(학습 시간)·새싹(첫걸음)
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
  sprout: 'M12 21v-8M12 13c0-4-3-6-7-6 0 4 3 6 7 6zM12 11c0-3.5 2.5-6 7-6 0 4-2.5 6-7 6z',
  bookmark: 'M6 3h12v18l-6-4-6 4z',
  summary: 'M5 3h10l4 4v14H5zM14 3v5h5M8 12h8M8 16h5',
  words: 'M6 3h12v18l-6-4-6 4z',
  review: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5',
  stats: 'M3 17l6-6 4 4 8-8M15 7h6v6',
  settings: 'M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1',
  back: 'M15 5l-7 7 7 7',
  toc: 'M4 6h16M8 12h12M8 18h12M4 12h.01M4 18h.01',
  close: 'M6 6l12 12M18 6 6 18',
  translate: 'M3 5h10M8 3v2M5 5c1 4 4 7 7 8M11 5c-1 4-4 7-7 9M13 21l4-10 4 10M14.5 17h5',
  book: 'M4 4h6a3 3 0 0 1 3 3v13a2 2 0 0 0-2-2H4zM20 4h-5a3 3 0 0 0-3 3v13a2 2 0 0 1 2-2h6z',
  range: 'M5 4v16M19 4v16M8 12h8M11 9l-3 3 3 3M13 9l3 3-3 3',
  plus: 'M12 5v14M5 12h14',
  search: 'm20 20-3.5-3.5',
  chevron: 'M9 5l7 7-7 7',
  edit: 'M4 20h4L19 9l-4-4L4 16zM13 7l4 4',
  up: 'M6 15l6-6 6 6',
  down: 'M6 9l6 6 6-6',
  check: 'M5 12l5 5 9-10',
  replay: 'M4 12a8 8 0 1 0 2.3-5.7L4 8.6M4 4v4.6h4.6',
  eye: 'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z',
  recite: 'M12 3v10M8 9a4 4 0 0 0 8 0M6 11a6 6 0 0 0 12 0M12 17v4',
  file: 'M6 3h8l4 4v14H6zM14 3v4h4',
  upload: 'M12 16V4M7 9l5-5 5 5M5 20h14',
  download: 'M12 4v12M7 11l5 5 5-5M5 20h14',
  volume: 'M4 9h4l5-4v14l-5-4H4zM16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11',
  star: 'M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8-5.2-2.8-5.2 2.8 1-5.8-4.3-4.1 5.9-.8z',
  label: 'M3 12V4h8l10 10-8 8zM7.5 7.5h.01',
  enter: 'M20 5v7a3 3 0 0 1-3 3H5M9 11l-4 4 4 4',
  highlight: 'M15 4l5 5-9 9H6v-5zM12 7l5 5M4 21h8',
  highlights: 'M15 4l5 5-9 9H6v-5zM12 7l5 5M4 21h8',
  note: 'M5 4h14v11l-5 5H5zM14 20v-5h5M8 9h8M8 13h4',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  merge: 'M4 6h5c3 0 4 6 7 6h4M4 18h5c3 0 4-6 7-6M17 9l3 3-3 3',
  split: 'M4 12h5c3 0 4-6 7-6h4M9 12c3 0 4 6 7 6h4M17 3l3 3-3 3M17 15l3 3-3 3',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6',
  repeat: 'M17 2l3 3-3 3M4 11V9a4 4 0 0 1 4-4h12M7 22l-3-3 3-3M20 13v2a4 4 0 0 1-4 4H4',
};
const FILLED = {
  play: 'M7 4v16l13-8z',
  starFill: 'M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8-5.2-2.8-5.2 2.8 1-5.8-4.3-4.1 5.9-.8z',
  pause: 'M7 5h4v14H7zM13 5h4v14h-4z',
  prev: 'M6 5h2v14H6zM20 5v14L9 12z',
  next: 'M16 5h2v14h-2zM4 5v14l11-7z',
  stop: 'M6 6h12v12H6z',
  more: 'M12 5.5a1.6 1.6 0 1 0 0 .01zM12 12a1.6 1.6 0 1 0 0 .01zM12 18.5a1.6 1.6 0 1 0 0 .01z',
  drag: 'M9 6a1.5 1.5 0 1 0 0 .01zM15 6a1.5 1.5 0 1 0 0 .01zM9 12a1.5 1.5 0 1 0 0 .01zM15 12a1.5 1.5 0 1 0 0 .01zM9 18a1.5 1.5 0 1 0 0 .01zM15 18a1.5 1.5 0 1 0 0 .01z',
};

/**
 * @param {keyof PATHS | keyof FILLED} name
 * @param {number} [size]
 */
export function icon(name, size = 22) {
  const attrs = { width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': 'true' };
  if (FILLED[name]) return s('svg', { ...attrs, fill: 'currentColor' }, s('path', { d: FILLED[name] }));
  const extra = name === 'settings' ? [s('circle', { cx: 12, cy: 12, r: 3 })] : name === 'search' ? [s('circle', { cx: 11, cy: 11, r: 7 })] : [];
  return s('svg', { ...attrs, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' },
    ...extra, s('path', { d: PATHS[name] }));
}
