// 브라우저 스모크 시험: 서버 기동 → 문서 등록 → 뷰어 → 설정(다크 모드) → 새로고침 후 유지 확인.
// 사용: node tools/smoke.mjs [스크린샷 폴더]
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';

// 전역 설치된 playwright는 ESM import로 찾지 못하므로 require로 불러온다.
const { chromium } = createRequire(import.meta.url)('playwright');

const OUT = process.argv[2] || 'tmp-smoke';
mkdirSync(OUT, { recursive: true });
const PORT = 5199;
const server = spawn(process.execPath, ['tools/serve.mjs', String(PORT)], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 500));
const base = `http://localhost:${PORT}/`;
const errors = [];
const fail = (m) => { throw new Error(m); };

const TEXT = `Four score and seven years ago our fathers brought forth on this continent, a new nation, conceived in Liberty, and dedicated to the proposition that all men are created equal.

Now we are engaged in a great civil war, testing whether that nation, or any nation so conceived and so dedicated, can long endure. We are met on a great battle-field of that war. We have come to dedicate a portion of that field, as a final resting place for those who here gave their lives that that nation might live.`;

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  // 음성 엔진을 가짜로 바꿔 재생 흐름만 확인한다(헤드리스에는 음성이 없다).
  await page.addInitScript(() => {
    window.__spoken = [];
    window.SpeechSynthesisUtterance = function (text) { this.text = text; };
    Object.defineProperty(window, 'speechSynthesis', { value: {
      getVoices: () => [{ voiceURI: 'v1', name: 'Test US', lang: 'en-US' }],
      addEventListener() {},
      speak(u) { window.__spoken.push(u.text); setTimeout(() => u.onend && u.onend(), 30); },
      cancel() {},
    } });
  });

  await page.goto(base);
  await page.getByText('아직 등록한 문서가 없어요').waitFor();
  await page.screenshot({ path: `${OUT}/01-empty.png` });

  await page.getByRole('link', { name: '문서 등록' }).first().click();
  await page.locator('#reg-text').fill(TEXT);
  await page.getByText('문단 2 · 문장 4').waitFor();
  await page.getByRole('button', { name: '첫 줄로 채우기' }).click();
  await page.locator('#reg-title').fill('The Gettysburg Address');
  await page.screenshot({ path: `${OUT}/02-register.png` });
  await page.getByRole('button', { name: '등록', exact: true }).click();

  await page.locator('.reader .s').first().waitFor();
  const n = await page.locator('.reader .s').count();
  if (n !== 4) fail(`문장 수 ${n} (기대 4)`);
  await page.locator('.reader .s').nth(1).click();
  await page.getByRole('dialog').getByRole('button', { name: '재생', exact: true }).click();
  await page.waitForFunction(() => window.__spoken.length >= 1, null, { timeout: 4000 }).catch(async () => fail('재생 안 됨: ' + errors.join(' / ') + ' spoken=' + JSON.stringify(await page.evaluate(() => [window.__spoken, typeof speechSynthesis, document.querySelector('.toast')?.textContent]))));
  await page.locator('.reader .s').nth(1).click();
  await page.getByRole('dialog').getByRole('button', { name: '범위 선택' }).click();
  await page.locator('.reader .s').nth(3).click();
  await page.getByText('3문장 선택됨').waitFor();
  await page.screenshot({ path: `${OUT}/03-viewer.png` });
  await page.locator('.selbar').getByRole('button', { name: '재생' }).click();
  await page.waitForFunction(() => window.__spoken.length >= 4, null, { timeout: 5000 });
  const spoken = await page.evaluate(() => window.__spoken);
  if (!spoken.at(-1).startsWith('We have come')) fail('범위 재생 순서 오류: ' + spoken.join(' | '));

  await page.goto(base + '#/settings');
  await page.getByRole('radio', { name: '다크' }).click();
  await page.getByRole('radio', { name: '틸' }).click();
  await page.waitForTimeout(100);
  const mode = await page.evaluate(() => document.documentElement.dataset.mode);
  if (mode !== 'dark') fail('다크 모드 미적용');
  await page.screenshot({ path: `${OUT}/04-settings-dark.png` });

  await page.reload();
  await page.locator('.swatch[aria-checked="true"]').waitFor();
  const kept = await page.evaluate(() => [document.documentElement.dataset.mode, getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()]);
  if (kept[0] !== 'dark' || kept[1] !== '#0F766E') fail('재시작 후 설정 유지 실패: ' + kept);
  await page.goto(base);
  await page.getByText('The Gettysburg Address').waitFor();
  await page.screenshot({ path: `${OUT}/05-library-dark.png` });

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByText('The Gettysburg Address').click();
  await page.locator('.reader .s').first().waitFor();
  await page.screenshot({ path: `${OUT}/06-desktop-viewer.png` });

  if (errors.length) fail('콘솔 오류: ' + errors.join('\n'));
  console.log('SMOKE OK', { spoken: spoken.length });
} finally {
  await browser.close();
  server.kill();
}
