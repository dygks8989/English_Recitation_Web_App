import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { matchRoute } from '../src/core/router.js';
import { t, hasKey } from '../src/core/i18n.js';

test('라우트 대조', () => {
  assert.deepEqual(matchRoute('/doc/:id', '/doc/abc-1'), { id: 'abc-1' });
  assert.deepEqual(matchRoute('/', '/'), {});
  assert.equal(matchRoute('/doc/:id', '/doc'), null);
});

test('i18n 치환', () => {
  assert.equal(t('viewer.selected', { count: 3 }), '3문장 선택됨');
});

/** src 아래 모든 .js 파일. */
function files(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : p.endsWith('.js') ? [p] : [];
  });
}

test('SYS-007: 코드에서 쓰는 문자열 키가 ko.json에 모두 있다', () => {
  const missing = [];
  for (const f of files('src')) {
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(/\bt\('([a-zA-Z][\w.-]*)'/g)) if (!hasKey(m[1])) missing.push(`${f}: ${m[1]}`);
    for (const m of src.matchAll(/\bkey: '([a-z][\w.-]*)'/g)) if (!hasKey(m[1])) missing.push(`${f}: ${m[1]}`);
  }
  assert.deepEqual(missing, []);
});

test('화면 코드는 네이티브 replaceChildren 대신 dom.js replaceChildren을 쓴다(null이 "null" 글자로 그려지지 않게)', () => {
  const bad = files('src/ui').filter((f) => /\.replaceChildren\(/.test(readFileSync(f, 'utf8')));
  assert.deepEqual(bad, []);
});
