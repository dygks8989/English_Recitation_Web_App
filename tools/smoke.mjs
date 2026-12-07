// 브라우저 스모크 시험: 서버 기동 → 문서 등록 → 뷰어 → 설정(다크 모드) → 새로고침 후 유지 확인
// → 암송 콘텐츠 편집·학습(S2) → 쓰기·말하기 암송 평가(S3, 가짜 마이크·가짜 음성 인식).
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

// 가짜 마이크(Chromium 내장 가짜 장치, 권한 자동 허용)
const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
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
    // 가짜 음성 인식: 녹음 종료(stop) 시 window.__sttText를 확정 결과로 돌려준다.
    window.__sttText = '';
    window.SpeechRecognition = window.webkitSpeechRecognition = class {
      start() { window.__sttListening = true; }
      stop() {
        window.__sttListening = false;
        setTimeout(() => {
          if (window.__sttText) this.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: window.__sttText, confidence: 0.92 }], { isFinal: true })] });
          this.onend?.();
        }, 50);
      }
      abort() { window.__sttListening = false; }
    };
    // 마이크 권한 거부 흉내(window.__denyMic = true)
    const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = (c) => (window.__denyMic ? Promise.reject(new DOMException('denied', 'NotAllowedError')) : gum(c));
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

  // ---------- 스프린트 2: 암송 콘텐츠 만들기 → 저장 → 학습 → 새로고침 후 이어하기 ----------
  await page.setViewportSize({ width: 390, height: 844 });
  const dialog = page.getByRole('dialog');
  // 뷰어에서 문장 1~2 범위 선택 → 암송 콘텐츠 → 편집 모드
  await page.locator('.reader .s').nth(0).click();
  await dialog.getByRole('button', { name: '범위 선택' }).click();
  await page.locator('.reader .s').nth(1).click();
  await page.getByText('2문장 선택됨').waitFor();
  await page.locator('.selbar').getByRole('button', { name: '암송 콘텐츠' }).click();
  await dialog.getByText('선택한 2문장이 새 단계에 미리 채워져요').waitFor();
  await page.screenshot({ path: `${OUT}/07-mode-select.png` });
  await dialog.getByRole('button', { name: /^편집 모드/ }).click();
  await page.getByText('아직 만든 콘텐츠가 없어요').waitFor();
  const pkgId = await page.evaluate(() => location.hash.split('/')[2]);
  await page.getByRole('button', { name: '새 콘텐츠' }).click();
  await dialog.getByRole('button', { name: /^암송/ }).click();
  await page.locator('#ed-name').waitFor();

  // 단계 0개로 저장 → E-CNT-001
  await page.locator('.savebar').getByRole('button', { name: '저장' }).click();
  await page.getByText('E-CNT-001').waitFor();
  // ① 보며 듣기 · ② 듣기만 · ③ 보며 따라 읽기(뷰어 선택 문장 미리 채움)
  for (const name of [/^① 보며 듣기/, /^② 듣기만/, /^③ 보며 따라 읽기/]) {
    await page.getByRole('button', { name: '단계 추가' }).click();
    await dialog.getByRole('button', { name }).click();
  }
  const subs = await page.locator('.step-sub').allTextContents();
  if (subs.length !== 3 || !subs.every((x) => x.startsWith('문장 1–2'))) fail('단계 미리 채움 오류: ' + subs.join(' | '));
  // ▲로 3단계를 2단계로 옮겼다가 Alt+↓로 되돌린다(번호 재부여 확인)
  await page.locator('.step').nth(2).getByRole('button', { name: '위로 이동' }).click();
  if ((await page.locator('.step-name').nth(1).textContent()) !== '보며 따라 읽기') fail('▲ 이동 실패');
  await page.locator('.step').nth(1).focus();
  await page.keyboard.press('Alt+ArrowDown');
  if ((await page.locator('.step-name').nth(2).textContent()) !== '보며 따라 읽기') fail('Alt+↓ 이동 실패');
  await page.locator('#ed-name').fill('Gettysburg 1문단');
  await page.getByText(/자동 저장됨/).waitFor();
  await page.screenshot({ path: `${OUT}/08-editor.png` });
  await page.locator('.savebar').getByRole('button', { name: '저장' }).click();
  await page.getByText('완료', { exact: true }).waitFor();
  await page.screenshot({ path: `${OUT}/09-content-list.png` });

  // 학습 모드 → 처음부터 → 2단계(원문 숨김) 확인 → 3단계 진입
  await page.getByRole('link', { name: '학습 모드' }).click();
  await page.getByRole('link', { name: '처음부터' }).click();
  await page.getByRole('heading', { name: /^1단계 · 보며 듣기/ }).waitFor();
  await page.getByRole('heading', { name: /^2단계 · 듣기만/ }).waitFor({ timeout: 8000 });
  const hiddenText = await page.locator('.study-text').textContent();
  if (hiddenText.includes('Four score') || hiddenText.includes('Now we are')) fail('LRN-003: 숨김 단계에 원문 노출');
  await page.screenshot({ path: `${OUT}/10-study-hidden.png` });
  await page.getByRole('heading', { name: /^3단계 · 보며 따라 읽기/ }).waitFor({ timeout: 8000 });

  // 새로고침 후 이어하기
  await page.reload();
  await page.goto(base + `#/pkg/${pkgId}/learn`);
  await page.getByText('2/3 완료').waitFor();
  await page.screenshot({ path: `${OUT}/11-learn-list.png` });
  await page.getByRole('link', { name: '이어하기 · 3단계부터' }).click();
  await page.getByRole('heading', { name: /^3단계 · 보며 따라 읽기/ }).waitFor();
  await page.locator('.wait').waitFor({ timeout: 4000 }).catch(() => {}); // 따라 읽기 대기(짧아서 지나갔을 수 있음)
  await page.getByText('콘텐츠의 모든 단계를 마쳤어요').waitFor({ timeout: 8000 });
  await page.screenshot({ path: `${OUT}/12-study-done.png` });
  const historyCount = await page.evaluate(() => new Promise((resolve) => {
    const req = indexedDB.open('recitation');
    req.onsuccess = () => { const r = req.result.transaction('learning_history').objectStore('learning_history').count(); r.onsuccess = () => resolve(r.result); };
  }));
  if (historyCount !== 4) fail(`학습 이력 ${historyCount}건 (기대 4: 묶음 1 + 묶음 1 + 문장별 2)`);

  // 완료본 재편집: 편집본에 자동 저장되는 동안 학습 모드는 기존 완료본 사용, 저장하면 반영(진도 유지)
  await page.goto(base + `#/pkg/${pkgId}/edit`);
  await page.getByRole('link', { name: /Gettysburg 1문단/ }).click();
  await page.locator('#ed-name').fill('Gettysburg 전체');
  await page.getByText(/자동 저장됨/).waitFor();
  await page.goto(base + `#/pkg/${pkgId}/learn`);
  await page.getByText('Gettysburg 1문단').waitFor();
  await page.goto(base + `#/pkg/${pkgId}/edit`);
  await page.getByText('완료 · 편집 중').waitFor();
  await page.getByRole('link', { name: /Gettysburg 1문단/ }).click();
  if ((await page.locator('#ed-name').inputValue()) !== 'Gettysburg 전체') fail('편집본을 다시 열지 못함');
  await page.locator('.savebar').getByRole('button', { name: '저장' }).click();
  await page.getByText('완료', { exact: true }).waitFor();
  await page.goto(base + `#/pkg/${pkgId}/learn`);
  await page.getByText('Gettysburg 전체').waitFor();
  await page.getByText('3/3 완료').waitFor();

  // ---------- 스프린트 3: 쓰기 암송(⑧) 오답 → 틀린 부분 다시 → 통과, 말하기 암송(⑥) 녹음 → 인식 → 통과 ----------
  const S1 = 'Four score and seven years ago our fathers brought forth on this continent, a new nation, conceived in Liberty, and dedicated to the proposition that all men are created equal.';
  const S2 = 'Now we are engaged in a great civil war, testing whether that nation, or any nation so conceived and so dedicated, can long endure.';
  await page.goto(base);
  await page.getByText('The Gettysburg Address').click();
  await page.locator('.reader .s').nth(0).click();
  await dialog.getByRole('button', { name: '범위 선택' }).click();
  await page.locator('.reader .s').nth(1).click();
  await page.locator('.selbar').getByRole('button', { name: '암송 콘텐츠' }).click();
  await dialog.getByRole('button', { name: /^편집 모드/ }).click();
  await page.getByRole('link', { name: /Gettysburg 전체/ }).click();
  await page.locator('#ed-name').waitFor();
  const contentId = await page.evaluate(() => location.hash.split('/')[2]);
  for (const name of [/^⑧ 쓰기 암송/, /^⑥ 범위 암송 말하기/]) {
    await page.getByRole('button', { name: '단계 추가' }).click();
    await dialog.getByRole('button', { name }).click();
  }
  if ((await page.locator('.step').count()) !== 5) fail('평가 단계 추가 실패');
  await page.locator('.savebar').getByRole('button', { name: '저장' }).click();
  await page.getByText('완료', { exact: true }).waitFor();

  await page.goto(base + `#/study/${contentId}/4`);
  await page.getByRole('heading', { name: /^4단계 · 쓰기 암송/ }).waitFor();
  const ta = page.locator('#eval-write');
  if ((await ta.getAttribute('spellcheck')) !== 'false' || (await ta.getAttribute('autocomplete')) !== 'off') fail('WRT-001: 입력란 자동 수정 해제 안 됨');
  if ((await page.locator('.eval-cue').textContent()).includes('Four score')) fail('WRT-001: 원문 노출');
  await page.getByRole('button', { name: '음성 듣기' }).click();
  await ta.fill('Four score and years ago our father brought forth a nation conceived in Liberty and dedicated to all men are created equal');
  await page.getByRole('button', { name: '제출' }).click();
  await page.getByText(/미달\(기준 80%\)/).waitFor();
  const rate1 = await page.locator('.rate').textContent();
  if (!/^[0-7][0-9]?(\.\d)?%$/.test(rate1)) fail('일치율 표시 이상: ' + rate1);
  await page.locator('.err-item').first().click();
  if ((await page.locator('.diff .w.hl').count()) < 1) fail('WRT-005: 오류 위치 포커스 안 됨');
  await page.screenshot({ path: `${OUT}/13-write-result.png`, fullPage: true });
  // 틀린 부분 다시(빈칸) → 다 맞힘 → 연습 끝내기 → 다시 쓰기로 통과
  await page.getByLabel('틀린 단어를 빈칸으로 보여주기').check();
  await page.getByRole('button', { name: '틀린 부분 다시' }).click();
  const cue = await page.locator('.eval-cue .cue').textContent();
  if (!cue.includes('_____') || !cue.includes('Four score and')) fail('WRT-007: 빈칸 단서 이상: ' + cue);
  await ta.fill(S1);
  await page.getByRole('button', { name: '제출' }).click();
  await page.getByText('틀린 부분을 모두 맞혔어요').waitFor();
  await page.getByRole('button', { name: '연습 끝내기' }).click();
  await ta.fill(S1.toLowerCase().replace(/[,.]/g, ''));
  await page.getByRole('button', { name: '제출' }).click();
  await page.getByText(/통과\(기준 80%\)/).waitFor();
  await page.getByRole('button', { name: '다음 ›', exact: true }).click();
  await ta.fill(S2);
  await page.getByRole('button', { name: '제출' }).click();
  await page.getByRole('button', { name: '단계 완료 ›', exact: true }).click();

  // 5단계 ⑥ 범위 암송 말하기(자동 진행)
  await page.getByRole('heading', { name: /^5단계 · 범위 암송 말하기/ }).waitFor({ timeout: 6000 });
  await page.evaluate((txt) => { window.__sttText = txt; }, 'um four score and 7 years ago our fathers brought forth on this continent a new nation conceived in liberty and dedicated to the proposition that all men are created equal now we are engaged in a great civil war testing whether that nation or any nation so conceived and so dedicated can long endure');
  await page.getByRole('button', { name: '녹음 시작' }).click();
  await page.locator('.rec-time').waitFor();
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${OUT}/14-speak-recording.png` });
  await page.getByRole('button', { name: '녹음 종료 후 제출' }).click();
  await page.getByText(/통과\(기준 80%\)/).waitFor({ timeout: 6000 });
  if ((await page.locator('.rate').textContent()) !== '100%') fail('SPK-005: 동치 규칙 적용 후 100% 아님: ' + await page.locator('.rate').textContent());
  await page.getByText('발음 평가 미사용', { exact: false }).waitFor();
  if (await page.getByRole('button', { name: '내 녹음' }).isDisabled()) fail('SPK-012: 녹음 재생 불가');
  await page.screenshot({ path: `${OUT}/15-speak-result.png`, fullPage: true });
  await page.getByRole('button', { name: '단계 완료 ›', exact: true }).click();
  await page.getByText('콘텐츠의 모든 단계를 마쳤어요').waitFor();
  const counts = await page.evaluate(() => new Promise((resolve) => {
    const req = indexedDB.open('recitation');
    req.onsuccess = () => {
      const tx = req.result.transaction(['writing_attempts', 'speech_attempts', 'learning_history']);
      const out = {};
      let n = 0;
      for (const s of ['writing_attempts', 'speech_attempts']) tx.objectStore(s).count().onsuccess = (e) => { out[s] = e.target.result; if (++n === 3) resolve(out); };
      tx.objectStore('learning_history').getAll().onsuccess = (e) => { out.scores = e.target.result.filter((r) => r.score != null).map((r) => r.score); if (++n === 3) resolve(out); };
    };
  }));
  if (counts.writing_attempts !== 4 || counts.speech_attempts !== 1 || counts.scores.length !== 3) fail('시도·이력 저장 이상: ' + JSON.stringify(counts));

  // 마이크 거부 → 구분 안내(E-MIC-001) → 쓰기 암송 대체(ERR-007)
  await page.evaluate(() => { window.__denyMic = true; });
  await page.getByRole('button', { name: '현재 단계 다시' }).click();
  await page.getByRole('button', { name: '녹음 시작' }).click();
  await page.getByText('E-MIC-001').waitFor();
  await page.screenshot({ path: `${OUT}/16-mic-denied.png` });
  await page.getByRole('button', { name: '쓰기 암송으로 대신 학습' }).click();
  await page.locator('#eval-write').waitFor();
  await page.getByText('쓰기 암송으로 대신하고 있어요').waitFor();

  if (errors.length) fail('콘솔 오류: ' + errors.join('\n'));
  console.log('SMOKE OK', { spoken: spoken.length });
} catch (err) {
  // 실패 시점 화면을 남긴다
  await browser.contexts()[0]?.pages()[0]?.screenshot({ path: `${OUT}/fail.png`, fullPage: true }).catch(() => {});
  console.error('콘솔 오류:', errors.join('\n'));
  throw err;
} finally {
  await browser.close();
  server.kill();
}
