import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { THIRD_PARTY } from '../src/ui/screens/licenses.js';

const root = new URL('..', import.meta.url).pathname;

/** vendor 아래 라이선스·고지 파일(LICENSE*, COPYING*, *USAGE*) 전부. */
function licenseFiles(dir, out = []) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) licenseFiles(p, out);
    else if (/^(LICENSE|COPYING)|USAGE/i.test(n)) out.push(p.slice(root.length));
  }
  return out;
}

test('TC-MNT-005 ①: vendor 구성 요소마다 고지 항목이 있고 버전이 VERSION.txt·README와 같다', () => {
  const dirs = readdirSync(join(root, 'vendor')).filter((n) => statSync(join(root, 'vendor', n)).isDirectory());
  for (const d of dirs) assert.ok(THIRD_PARTY.some((p) => p.dir === d), `고지 누락: vendor/${d}`);
  for (const p of THIRD_PARTY) {
    const meta = p.dir === 'dict' ? 'README.md' : 'VERSION.txt';
    const text = readFileSync(join(root, 'vendor', p.dir, meta), 'utf8');
    const ver = p.version.match(/\d+\.\d+\.\d+/)?.[0];
    assert.ok(ver && text.includes(ver), `${p.name}: 버전 ${ver}이 vendor/${p.dir}/${meta}에 없음`);
    assert.ok(p.license && p.holder && p.links.length, `${p.name}: 라이선스·저작권자·원본 링크`);
  }
});

test('TC-MNT-005 ②③: 라이선스 전문 파일이 모두 실재하고 vendor의 라이선스 파일은 모두 고지된다, GPL·LGPL은 소스 위치', () => {
  const listed = THIRD_PARTY.flatMap((p) => p.files.map((f) => f.path));
  for (const f of listed) assert.ok(existsSync(join(root, f)), `없는 파일: ${f}`);
  for (const f of licenseFiles(join(root, 'vendor'))) assert.ok(listed.includes(f), `고지 화면에 없는 라이선스 파일: ${f}`);
  for (const p of THIRD_PARTY.filter((x) => /GPL/.test(x.license))) assert.ok(p.links.some((l) => /github\.com|sourceforge/.test(l.url)), `${p.name}: 소스 위치`);
  assert.ok(THIRD_PARTY.find((p) => p.dir === 'lamejs').links.some((l) => l.url.includes('lame.sourceforge.io')), 'LAME 링크');
});
