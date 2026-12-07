/**
 * 목록 순서 변경 도우미(SRS-CNT-006/018): 드래그 핸들, ▲▼ 1칸, Alt+↑/↓ 세 가지 방식 공용.
 */

/**
 * 드래그 앤 드롭: 핸들을 누른 채 움직이면 놓을 위치를 표시하고, 놓으면 move(from, to)를 부른다.
 * @param {PointerEvent} e
 * @param {HTMLElement} list 항목(li)들의 부모
 * @param {number} from
 * @param {(from: number, to: number) => void} move
 */
export function startDrag(e, list, from, move) {
  e.preventDefault();
  const items = [...list.children];
  const li = /** @type {HTMLElement} */ (items[from]);
  li.classList.add('dragging');
  let to = from;
  const onMove = (ev) => {
    const y = ev.clientY;
    to = items.findIndex((el) => { const r = el.getBoundingClientRect(); return y < r.top + r.height / 2; });
    if (to === -1) to = items.length - 1;
    else if (to > from) to -= 1;
    items.forEach((el, k) => el.classList.toggle('drop-before', k === (to < from ? to : -1)));
    items.forEach((el, k) => el.classList.toggle('drop-after', k === (to > from ? to : -1)));
  };
  const onUp = () => {
    removeEventListener('pointermove', onMove);
    removeEventListener('pointerup', onUp);
    li.classList.remove('dragging');
    items.forEach((el) => el.classList.remove('drop-before', 'drop-after'));
    move(from, to);
  };
  addEventListener('pointermove', onMove);
  addEventListener('pointerup', onUp);
}

/**
 * Alt+↑/↓ 키 처리(항목 자체에 포커스가 있을 때).
 * @param {KeyboardEvent} e
 * @param {number} i
 * @param {(from: number, to: number) => void} move
 * @returns {boolean} 처리했으면 true
 */
export function altArrowMove(e, i, move) {
  if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return false;
  e.preventDefault();
  move(i, i + (e.key === 'ArrowUp' ? -1 : 1));
  return true;
}
