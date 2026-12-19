import { test } from 'node:test';
import assert from 'node:assert/strict';
import { THEME_PRESETS, contrast, computeTheme, resolveMode, SURFACES, MIN_CONTRAST } from '../src/ui/theme.js';
import { DEFAULTS } from '../src/data/settings.js';

test('USA-006: 프리셋 8종(첫 번째·기본값 = 로고 하늘색), 테마 색 위 글자는 4.5:1 이상', () => {
  assert.equal(THEME_PRESETS.length, 8);
  assert.equal(THEME_PRESETS[0].hex, '#2E9FE6');
  assert.equal(DEFAULTS['display.themeColor'], '#2E9FE6');
  for (const p of THEME_PRESETS) {
    const r = computeTheme(p.hex, 'light');
    assert.equal(r.accent, p.hex, p.id);
    assert.ok(contrast(r.onAccent, r.accent) >= MIN_CONTRAST, p.id);
  }
});

test('USA-006: 사용자가 고른 색은 바꾸지 않고 그 위 글자색만 고른다(v0.43.0)', () => {
  for (const hex of ['#FFD400', '#2E9FE6', '#111111', '#a0e0ff']) {
    for (const mode of /** @type {const} */ (['light', 'dark'])) {
      const r = computeTheme(hex, mode);
      assert.equal(r.accent, hex.toUpperCase(), `${hex} ${mode}`);
      assert.ok(contrast(r.onAccent, r.accent) >= MIN_CONTRAST, `${hex} ${mode}`);
    }
  }
  assert.equal(computeTheme('#2F4FD0', 'light').onAccent, '#FFFFFF');
  assert.equal(computeTheme('#FFD400', 'light').onAccent, '#0B1B2B');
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
