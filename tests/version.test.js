// 앱 버전 일관성(SRS-MNT-006): version.js = package.json = CHANGELOG.md 맨 위 항목
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION } from '../src/data/version.js';

test('APP_VERSION이 package.json·CHANGELOG와 같다', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.version, APP_VERSION);
  const log = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8');
  const top = log.match(/^## (\d+\.\d+\.\d+)/m);
  assert.ok(top, 'CHANGELOG.md에 ## x.y.z 항목이 있어야 한다');
  assert.equal(top[1], APP_VERSION);
  assert.match(APP_VERSION, /^\d+\.\d+\.\d+$/);
});
