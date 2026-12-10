import { test } from 'node:test';
import assert from 'node:assert/strict';
import { foldGeometry, clipRect } from '../src/ui/components/pageCurl.js';

const area = (pts) => Math.abs(pts.reduce((s, [x, y], i) => { const [x2, y2] = pts[(i + 1) % pts.length]; return s + x * y2 - x2 * y; }, 0)) / 2;
const apply = (m, [x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

test('책장 말림 기하: 접힘 없음, 반사(모서리 → 손가락), 두 영역 넓이 합 = 쪽 넓이', () => {
  const W = 390, H = 600;
  assert.equal(foldGeometry(W, H, [W, H], [W, H]), null);
  for (const P of [[300, 560], [150, 480], [-60, 520], [200, 650], [100, -50]]) {
    const g = foldGeometry(W, H, [W, H], P);
    const [x, y] = apply(g.matrix, [W, H]);
    assert.ok(Math.abs(x - P[0]) < 1e-6 && Math.abs(y - P[1]) < 1e-6, `C → P ${P}`);
    // 접힘선 위의 점은 그대로
    const [mx, my] = apply(g.matrix, g.M);
    assert.ok(Math.abs(mx - g.M[0]) < 1e-6 && Math.abs(my - g.M[1]) < 1e-6);
    assert.ok(Math.abs(area(g.flat) + area(g.lifted) - W * H) < 1e-3, `넓이 ${P}`);
  }
  // 다 넘어감: 접힘선이 쪽 왼쪽 밖 → 들린 영역 = 쪽 전체
  const away = foldGeometry(W, H, [W, H], [-W * 1.08, H]);
  assert.ok(Math.abs(area(away.lifted) - W * H) < 1e-3);
  assert.equal(away.flat.length, 0);
  // 반평면 자르기
  assert.deepEqual(clipRect(10, 10, ([x]) => x - 5).map((p) => p.map(Math.round)), [[5, 0], [10, 0], [10, 10], [5, 10]]);
});
