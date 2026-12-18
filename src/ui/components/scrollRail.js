// 화면 스크롤 막대 대신 쓰는 얇은 스크롤 막대(읽기 화면).
// 창 전체가 스크롤되므로 브라우저 막대는 위 고정 막대(앱 바)·아래 재생 막대까지 겹쳐 그려진다.
// 브라우저 막대를 숨기고, 위·아래 고정 막대 사이에만 같은 역할의 막대를 그린다(창 스크롤 위치·이동 로직은 그대로).
// 스크롤 중·마우스를 올렸을 때 보이고 잠시 뒤 흐려진다. 보이는 막대를 마우스·터치로 끌면 그 위치로 스크롤한다.

import { h } from '../../core/dom.js';

const MIN_THUMB = 36;
const IDLE_MS = 1200;

/**
 * 고정 막대 사이 스크롤 막대를 붙인다.
 * @param {{ top: () => number, bottom: () => number }} edges 위 고정 막대 아래 끝(px), 아래 고정 막대 높이(px)
 * @returns {() => void} 떼기
 */
export function mountScrollRail(edges) {
  const thumb = h('div', { class: 'srail-thumb' });
  const rail = h('div', { class: 'srail', 'aria-hidden': 'true' }, thumb);
  document.body.append(rail);
  document.documentElement.classList.add('srail-on');

  let raf = 0, idle = 0, drag = null;
  const metrics = () => {
    const se = document.scrollingElement || document.documentElement;
    const top = Math.max(0, edges.top()), bottom = Math.max(0, edges.bottom());
    const track = Math.max(0, innerHeight - top - bottom);
    const max = se.scrollHeight - innerHeight;
    const size = max > 0 ? Math.max(MIN_THUMB, Math.min(track, (track * innerHeight) / se.scrollHeight)) : 0;
    return { top, bottom, track, max, size };
  };
  function update() {
    raf = 0;
    const m = metrics();
    rail.hidden = m.max <= 1 || m.track < MIN_THUMB * 1.5; // 스크롤할 것이 없으면(페이지 모드 포함) 숨김
    if (rail.hidden) return;
    rail.style.top = `${m.top}px`;
    rail.style.bottom = `${m.bottom}px`;
    thumb.style.height = `${m.size}px`;
    thumb.style.transform = `translateY(${((m.track - m.size) * Math.min(1, scrollY / m.max)).toFixed(1)}px)`;
  }
  const schedule = () => { if (!raf) raf = requestAnimationFrame(update); };
  function wake() {
    rail.classList.add('on');
    clearTimeout(idle);
    if (!drag) idle = setTimeout(() => rail.classList.remove('on'), IDLE_MS);
  }
  const onScroll = () => { schedule(); wake(); };

  // 막대 끌기: 잡은 지점과 막대 위치의 차이를 유지하며 따라간다(막대 밖은 눌러도 반응하지 않아 본문 스크롤을 막지 않는다).
  const onDown = (e) => {
    if (e.button > 0) return;
    e.preventDefault();
    e.stopPropagation();
    const m = metrics();
    if (m.max <= 0) return;
    const ratio = Math.min(1, scrollY / m.max);
    const thumbTop = m.top + (m.track - m.size) * ratio;
    const grab = e.clientY - thumbTop;
    drag = { id: e.pointerId, grab };
    thumb.setPointerCapture?.(e.pointerId);
    rail.classList.add('grab');
    move(e);
  };
  function move(e) {
    if (!drag) return;
    const m = metrics();
    const free = m.track - m.size;
    const pos = Math.max(0, Math.min(free, e.clientY - m.top - drag.grab));
    scrollTo({ top: free > 0 ? (pos / free) * m.max : 0, behavior: 'instant' });
  }
  const onMove = (e) => { if (drag && e.pointerId === drag.id) { e.preventDefault(); move(e); } };
  const onUp = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null;
    rail.classList.remove('grab');
    wake();
  };
  thumb.addEventListener('pointerdown', onDown);
  thumb.addEventListener('pointermove', onMove);
  thumb.addEventListener('pointerup', onUp);
  thumb.addEventListener('pointercancel', onUp);
  thumb.addEventListener('pointerenter', wake);
  addEventListener('scroll', onScroll, { passive: true });
  addEventListener('resize', schedule);
  // 장 바꾸기·번역 펼침·글자 크기 변경처럼 스크롤 없이 길이가 바뀌는 경우
  const ro = new ResizeObserver(schedule);
  ro.observe(document.body);
  update();

  return () => {
    cancelAnimationFrame(raf);
    clearTimeout(idle);
    ro.disconnect();
    removeEventListener('scroll', onScroll);
    removeEventListener('resize', schedule);
    rail.remove();
    document.documentElement.classList.remove('srail-on');
  };
}
