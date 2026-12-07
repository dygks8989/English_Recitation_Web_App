import { test } from 'node:test';
import assert from 'node:assert/strict';
import { THEME_PRESETS, contrast, computeTheme, resolveMode, SURFACES, MIN_CONTRAST } from '../src/ui/theme.js';

test('USA-006: 프리셋 8종은 흰 글자 대비 4.5:1 이상이고 보정 없이 쓰인다', () => {
  assert.equal(THEME_PRESETS.length, 8);
  for (const p of THEME_PRESETS) {
    assert.ok(contrast(p.hex, '#FFFFFF') >= MIN_CONTRAST, p.id);
    assert.equal(computeTheme(p.hex, 'light').adjusted, false, p.id);
  }
});

test('USA-006: 대비 미달 사용자 색은 자동 보정된다', () => {
  const r = computeTheme('#FFD400', 'light');
  assert.equal(r.adjusted, true);
  assert.ok(contrast(r.accent, '#FFFFFF') >= MIN_CONTRAST);
});

test('USA-007: 두 모드에서 accentInk가 바탕과 4.5:1 이상', () => {
  for (const p of [...THEME_PRESETS.map((x) => x.hex), '#FFD400', '#111111']) {
    for (const mode of /** @type {const} */ (['light', 'dark'])) {
      const r = computeTheme(p, mode);
      assert.ok(contrast(r.accentInk, SURFACES[mode]) >= MIN_CONTRAST, `${p} ${mode}`);
    }
  }
});

test('USA-007: 모드 결정', () => {
  assert.equal(resolveMode('system', true), 'dark');
  assert.equal(resolveMode('system', false), 'light');
  assert.equal(resolveMode('light', true), 'light');
});
