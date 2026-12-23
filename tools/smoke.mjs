// 브라우저 스모크 시험: 서버 기동 → 문서 등록 → 뷰어 → 설정(다크 모드) → 새로고침 후 유지 확인
// → 암송 콘텐츠 편집·학습(S2) → 쓰기·말하기 암송 평가(S3, 가짜 마이크·가짜 음성 인식)
// → 빈칸 채우기 단계(⑨)·퀴즈 자동 생성 → 풀이 → 결과(S4)
// → 파일 등록(S5: DOCX·PDF·HWPX·미지원 형식, 미리보기 선택, 중복 확인, 공유 수신)
// → 사전·숙어 검색(S6: 더블클릭·끌기·문장 메뉴, 온라인 사전은 가짜 응답) → 단어장·레이블(S6)
// → 기기 내 TTS·STT(S7: 실제 Piper·Moonshine 모델. Hugging Face 요청은 .cache/piper의 파일로 응답, 없으면 한 번 내려받아 둔다)
// → 통계·복습 → 백업·복원(S7 ④: 왕복 일치, 손상·위조 백업 거부, 백업 알림).
// 사용: node tools/smoke.mjs [스크린샷 폴더]
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { MODEL_CATALOG } from '../src/audio/models/catalog.js';
import { openZipBlob } from '../src/data/zip.js';
import { makeDocx, makeHwpx, makePdf } from '../tests/helpers/fixtures.js';
import { createRequire } from 'node:module';
import { layoutIssues } from './layoutCheck.js';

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
// S7 기기 내 TTS 시험 모델(LJSpeech)을 .cache/piper에 준비한다(SHA-256 확인).
const TTS_MODEL = MODEL_CATALOG.find((m) => m.id === 'piper-en_US-ljspeech-medium');
const STT_MODEL = MODEL_CATALOG.find((m) => m.id === 'moonshine-tiny-en-q8');
mkdirSync('.cache/piper', { recursive: true });
const cachePath = (url) => '.cache/piper/' + url.split('/').pop();
for (const f of [...TTS_MODEL.files, ...STT_MODEL.files]) {
  const path = cachePath(f.url);
  if (existsSync(path) && createHash('sha256').update(readFileSync(path)).digest('hex') === f.sha256) continue;
  const res = await fetch(f.url);
  if (!res.ok) fail('모델 내려받기 실패 ' + f.url);
  writeFileSync(path, Buffer.from(await res.arrayBuffer()));
}

const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  // 오버레이(대화상자·시트)를 닫으면 앱이 기록 항목을 history.back()으로 되돌린다(비동기). 닫은 직후 goto·reload하면
  // 그 되돌림과 겹쳐 이동이 취소되거나 화면이 그대로 남을 수 있으므로, 그런 자리에서는 이 대기 뒤에 이동한다.
  const afterOverlay = () => page.waitForTimeout(200);
  // 화면 글자 배치 점검(보고만): 스크린샷을 찍을 때마다 넘침·꺾인 버튼 글자·끝 한두 글자 줄바꿈을 모아 layout.txt로 남긴다.
  const layout = [];
  const shot = page.screenshot.bind(page);
  page.screenshot = async (opts) => {
    const found = await page.evaluate(layoutIssues).catch(() => []);
    if (found.length) layout.push(`${(opts?.path || '').split('/').pop()} ${page.url().split('#')[1] || '/'}`, ...found.map((x) => '    ' + x));
    return shot(opts);
  };
  page.on('pageerror', (e) => errors.push(String(e)));
  // 온라인 사전의 404·차단 응답은 의도한 것이므로 콘솔 오류에서 뺀다.
  page.on('console', (m) => { if (m.type() === 'error' && !/dictionaryapi|mymemory|microsofttranslator/.test(m.location().url || '')) errors.push(m.text()); });
  // 온라인 번역(MyMemory) 가짜 응답: "[번역] 원문", trDown이면 네트워크 실패. 브라우저 내장 번역기는 지워 MyMemory 경로를 시험한다.
  let trDown = false;
  const trCalls = [];
  await page.route('https://api.mymemory.translated.net/**', (route) => {
    const q = new URL(route.request().url()).searchParams.get('q');
    trCalls.push(q);
    if (trDown) return route.abort('internetdisconnected');
    return route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: { responseStatus: 200, responseData: { translatedText: '메모리 일부', match: 0.6 },
      matches: [{ translation: '메모리 일부', 'created-by': 'tm' }, { translation: `[번역] ${q}`, 'created-by': 'MT!' }] } });
  });
  await page.addInitScript(() => { delete self.Translator; });
  // 온라인 사전(Free Dictionary API) 가짜 응답: endure = 예문 포함, window.__dictDown이면 네트워크 실패, 그 밖은 404.
  let dictDown = false;
  await page.route('https://api.dictionaryapi.dev/**', (route) => {
    const w = decodeURIComponent(route.request().url().split('/').pop());
    if (dictDown) return route.abort('internetdisconnected');
    if (w === 'endure') return route.fulfill({ json: [{ word: 'endure', phonetic: '/ɪnˈdjʊə/', meanings: [{ partOfSpeech: 'verb', definitions: [
      { definition: 'To continue in existence; to last.', example: 'Can a nation so conceived long endure?' }, { definition: 'To tolerate or put up with something unpleasant.' }] }] }] });
    return route.fulfill({ status: 404, json: { title: 'No Definitions Found' } });
  });
  // 음성 엔진을 가짜로 바꿔 재생 흐름만 확인한다(헤드리스에는 음성이 없다).
  // Hugging Face(음성 모델)는 로컬 사본으로 응답한다. window.__hfCorrupt면 내용을 바꿔 해시 불일치를 만든다.
  await page.route('https://huggingface.co/**', async (route) => {
    const name = route.request().url().split('/').pop();
    const path = cachePath(route.request().url());
    if (!existsSync(path)) return route.fulfill({ status: 404 });
    // Playwright 가짜 응답은 약 80MB를 넘으면 브라우저가 끊긴다 → 큰 파일은 개발 서버의 같은 파일로 보낸다(CORS 허용).
    if (statSync(path).size > 70 * 1048576) return route.fulfill({ status: 302, headers: { location: base + path, 'access-control-allow-origin': '*' } });
    const body = readFileSync(path);
    if (name.endsWith('.onnx') && await page.evaluate(() => window.__hfCorrupt).catch(() => false)) body[1000] ^= 0xff;
    return route.fulfill({ body });
  });
  const external = [];
  page.on('request', (r) => { const u = new URL(r.url()); if (u.hostname !== 'localhost') external.push(u.hostname); });
  await page.addInitScript(() => {
    // REL-007 ①: 영구 저장 요청 횟수를 기록한다(다시 불러와도 남도록 localStorage, 앱 초기화 대상 'recitation.*' 밖의 키).
    if (navigator.storage?.persist) {
      const realPersist = navigator.storage.persist.bind(navigator.storage);
      navigator.storage.persist = () => { localStorage.setItem('smoke.persistCalls', String(Number(localStorage.getItem('smoke.persistCalls') || 0) + 1)); return realPersist(); };
    }
    // 기기 내 TTS 재생에 쓰인 <audio>를 기록한다(일시정지·재개 위치 확인용).
    window.__audios = [];
    const RealAudio = window.Audio;
    window.Audio = function (src) { const a = new RealAudio(src); window.__audios.push(a); return a; };
    window.__spoken = [];
    window.SpeechSynthesisUtterance = function (text) { this.text = text; };
    Object.defineProperty(window, 'speechSynthesis', { value: {
      getVoices: () => [{ voiceURI: 'v1', name: 'Test US', lang: 'en-US', localService: true },
        { voiceURI: 'v2', name: 'Microsoft Sonia Online (Natural) - English (United Kingdom)', lang: 'en-GB', localService: false },
        { voiceURI: 'v3', name: 'English India', lang: 'en_IN', localService: true },
        { voiceURI: 'v4', name: 'Google français', lang: 'fr-FR', localService: false }],
      addEventListener() {},
      removeEventListener() {},
      speak(u) { window.__spoken.push(u.text); setTimeout(() => u.onend && u.onend(), window.__ttsDelay || 30); },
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
    window.__gum = 0;
    navigator.mediaDevices.getUserMedia = (c) => { window.__gum++; return window.__denyMic ? Promise.reject(new DOMException('denied', 'NotAllowedError')) : gum(c); };
  });

  await page.goto(base);
  // 첫 실행 튜토리얼(USA-008): 실제 화면 요소 위 말풍선. 빈 홈 = 8단계(패키지 카드 단계 없음), 본 뒤에는 다시 뜨지 않는다
  const tut = page.locator('.coach-bubble');
  await tut.getByRole('heading', { name: '환영합니다!' }).waitFor();
  await tut.getByRole('button', { name: '다음' }).click();
  await tut.getByRole('heading', { name: '패키지 넣기' }).waitFor();
  {
    // 강조 구멍이 "문서 등록" 버튼을 감싼다
    const box = await page.evaluate(() => {
      const hr = document.querySelector('.coach-hole').getBoundingClientRect();
      const tr = [...document.querySelectorAll('a[href="#/register"]')].map((x) => x.getBoundingClientRect()).find((r) => r.width > 0);
      return tr && hr.left <= tr.left && hr.top <= tr.top && hr.right >= tr.right && hr.bottom >= tr.bottom;
    });
    if (!box) fail('튜토리얼: 말풍선 강조가 대상 버튼을 감싸지 않음');
  }
  await page.screenshot({ path: `${OUT}/00-tutorial.png` });
  for (let k = 0; k < 6; k++) await tut.getByRole('button', { name: '다음' }).click();
  await tut.getByText('8 / 8').waitFor();
  await tut.getByRole('button', { name: '시작하기' }).click();
  await tut.waitFor({ state: 'detached' });
  await page.waitForTimeout(300); // 설정 저장(IndexedDB) 완료 대기
  await page.reload();
  await page.getByText('아직 등록한 문서가 없어요').waitFor();
  await page.waitForTimeout(800);
  if (await tut.count()) fail('튜토리얼: 본 뒤에 다시 뜸');
  // 이후 화면별 투어(읽기 화면·학습 콘텐츠, 초기화 뒤 홈)는 뜨면 건너뛴다
  await page.addLocatorHandler(page.locator('.coach'), async () => { await page.locator('.coach-bubble').getByRole('button', { name: '건너뛰기' }).click(); });
  await page.getByText('아직 등록한 문서가 없어요').waitFor();
  // REL-007 ④: 최초 실행 안내에 사이트 데이터·앱 삭제 시 데이터 삭제 고지
  await page.getByText('사이트 데이터를 지우거나 앱을 삭제하면 함께 지워지니', { exact: false }).waitFor();
  // MNT-006: 첫 화면에 앱 버전
  const { APP_VERSION } = await import(new URL('../src/data/version.js', import.meta.url));
  await page.getByText(`버전 ${APP_VERSION}`, { exact: true }).waitFor();
  await page.screenshot({ path: `${OUT}/01-empty.png` });

  await page.getByRole('link', { name: '문서 등록' }).first().click();
  await page.locator('#reg-text').fill(TEXT);
  await page.getByText('문단 2 · 문장 4').waitFor();
  await page.getByRole('button', { name: '첫 줄로 채우기' }).click();
  await page.locator('#reg-title').fill('The Gettysburg Address');
  if (!(await page.getByRole('button', { name: '등록', exact: true }).isDisabled())) fail('DOC-008: 저작권 확인 전 등록 버튼 활성');
  await page.locator('#rp-text label.toggle input').check();
  await page.screenshot({ path: `${OUT}/02-register.png` });
  await page.getByRole('button', { name: '등록', exact: true }).click();

  await page.locator('.reader .s').first().waitFor();
  const n = await page.locator('.reader .s').count();
  if (n !== 4) fail(`문장 수 ${n} (기대 4)`);
  // VWR-005: 문장 탭 = 선택(점선 밑줄, 메뉴 시트 없음) → 아이콘 선택 막대 "재생"
  const selPlay = () => page.locator('.selbar').getByRole('button', { name: '재생', exact: true }).click();
  const selCount = (n) => page.locator('.selbar .sel-count', { hasText: new RegExp(`^${n}$`) }).waitFor();
  await page.locator('.reader .s').nth(1).click();
  await selCount(1);
  if (await page.locator('.sheet-scrim').count()) fail('VWR-005: 문장 탭에 화면을 가리는 메뉴가 열림');
  if (!(await page.locator('.reader .s').nth(1).evaluate((el) => getComputedStyle(el).textDecorationStyle === 'dotted'))) fail('VWR-005: 선택 문장 점선 밑줄 아님');
  await selPlay();
  await page.waitForFunction(() => window.__spoken.length >= 1, null, { timeout: 4000 }).catch(async () => fail('재생 안 됨: ' + errors.join(' / ') + ' spoken=' + JSON.stringify(await page.evaluate(() => [window.__spoken, typeof speechSynthesis, document.querySelector('.toast')?.textContent]))));
  // VWR-007: 다른 문장 탭 = 추가, 다시 탭 = 해제 / VWR-006: 더보기 "사이 문장까지 범위로 선택"
  await page.locator('.reader .s').nth(3).click();
  await selCount(2);
  await page.locator('.reader .s').nth(2).click();
  await selCount(3);
  await page.locator('.reader .s').nth(2).click();
  await selCount(2);
  await page.locator('.selbar').getByRole('button', { name: '선택한 문장 더보기' }).click();
  await page.getByRole('menuitem', { name: '사이 문장까지 범위로 선택' }).click();
  await selCount(3);
  await page.screenshot({ path: `${OUT}/03-viewer.png` });
  await selPlay();
  await page.waitForFunction(() => window.__spoken.length >= 4, null, { timeout: 5000 });
  const spoken = await page.evaluate(() => window.__spoken);
  if (!spoken.at(-1).startsWith('We have come')) fail('범위 재생 순서 오류: ' + spoken.join(' | '));

  // ---------- 반복 재생(SRS-AUD-009~011)·잠금 화면 정보(AUD-014) ----------
  // AUD-014 ③: 내장 TTS로 처음 재생하면 백그라운드 재생 비보장 안내(세션당 1회)
  if (!(await page.evaluate(() => localStorage.getItem('recitation.bgNotice')))) fail('AUD-014 ③: 내장 TTS 안내 없음');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('.playbtn')?.getAttribute('aria-label') === '재생');
  const sents = await page.locator('.reader .s').allTextContents();
  const setRepeat = async (mode, n) => {
    await page.locator('.repeat-btn').click();
    await page.getByRole('radio', { name: mode }).click();
    const inf = page.getByLabel('무한 반복(∞, 정지할 때까지)');
    if (n === 0) { if (!(await inf.isChecked())) await inf.check(); } else { if (await inf.isChecked()) await inf.uncheck(); await page.getByLabel('반복 횟수(1~99회)').fill(String(n)); }
    await page.getByRole('alertdialog').getByRole('button', { name: '확인' }).click();
    const want = n === 1 ? '반복 재생' : `반복 재생: ${mode} ${n === 0 ? '∞' : n}회`;
    await page.waitForFunction((w) => document.querySelector('.repeat-btn')?.getAttribute('aria-label') === w, want);
  };
  const playOne = async (i) => {
    await page.locator('.reader .s').nth(i).click();
    await selPlay();
    await page.locator('.selbar').getByRole('button', { name: '선택 해제' }).click();
  };
  const idle = () => page.waitForFunction(() => document.querySelector('.playbtn')?.getAttribute('aria-label') === '재생', null, { timeout: 15000 });
  // AUD-009: 문장 3회, 회차 표시
  await setRepeat('문장별 반복', 3);
  await page.evaluate(() => { window.__spoken = []; window.__ttsDelay = 600; });
  await playOne(0);
  await page.locator('.playerbar .round').filter({ hasText: '반복 2/3' }).waitFor();
  const msMeta = await page.evaluate(() => ({ title: navigator.mediaSession?.metadata?.title, album: navigator.mediaSession?.metadata?.album, state: navigator.mediaSession?.playbackState }));
  if (!msMeta.title || !sents[0].trim().startsWith(msMeta.title.replace(/…$/, '')) || msMeta.title.length > 80 || !msMeta.album.includes('2/3') || msMeta.state !== 'playing') fail('AUD-014 ②: 잠금 화면 정보 ' + JSON.stringify(msMeta));
  await page.screenshot({ path: `${OUT}/03b-repeat.png` });
  await idle();
  await page.evaluate(() => { window.__ttsDelay = 0; });
  let sp = await page.evaluate(() => window.__spoken);
  if (sp.length !== 3 || sp.some((x) => x !== sents[0].trim())) fail('AUD-009 ①: 문장 반복 ' + JSON.stringify(sp));
  // AUD-010: 범위 전체 반복(1·2 → 1·2)과 문장별 반복(1·1 → 2·2)
  const playRange = async () => {
    await page.evaluate(() => { window.__spoken = []; });
    await page.locator('.reader .s').nth(1).click();
    await page.locator('.reader .s').nth(2).click();
    await selCount(2);
    await selPlay();
    await page.waitForFunction(() => window.__spoken.length >= 1);
    await idle();
    await page.keyboard.press('Escape');
    return page.evaluate(() => window.__spoken.map((x) => x.slice(0, 12)));
  };
  const k = (i) => sents[i].trim().slice(0, 12);
  await setRepeat('범위 전체 반복', 2);
  sp = await playRange();
  if (sp.join('|') !== [k(1), k(2), k(1), k(2)].join('|')) fail('AUD-010 ①: 범위 전체 반복 ' + sp.join('|'));
  await setRepeat('문장별 반복', 2);
  sp = await playRange();
  if (sp.join('|') !== [k(1), k(1), k(2), k(2)].join('|')) fail('AUD-010 ①: 문장별 반복 ' + sp.join('|'));
  // AUD-011: 무한 반복 → 정지할 때까지 계속, 정지 후 멈춤
  await setRepeat('문장별 반복', 0);
  await page.evaluate(() => { window.__spoken = []; });
  await playOne(3);
  await page.waitForFunction(() => window.__spoken.length >= 6, null, { timeout: 15000 });
  await page.locator('.playerbar .round').filter({ hasText: '/∞' }).waitFor();
  await page.getByRole('button', { name: '정지', exact: true }).click();
  const stopped = await page.evaluate(() => window.__spoken.length);
  await page.waitForTimeout(800);
  if ((await page.evaluate(() => window.__spoken.length)) !== stopped) fail('AUD-011: 정지 후에도 재생');
  await setRepeat('문장별 반복', 1);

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
  await page.locator('.pkg-name', { hasText: 'The Gettysburg Address' }).waitFor();
  await page.screenshot({ path: `${OUT}/05-library-dark.png` });

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.locator('.pkg-name', { hasText: 'The Gettysburg Address' }).click();
  await page.locator('.reader .s').first().waitFor();
  await page.screenshot({ path: `${OUT}/06-desktop-viewer.png` });

  // ---------- 스프린트 2: 암송 콘텐츠 만들기 → 저장 → 학습 → 새로고침 후 이어하기 ----------
  await page.setViewportSize({ width: 390, height: 844 });
  const dialog = page.getByRole('dialog');
  // 뷰어에서 문장 1~2 범위 선택 → 암송 콘텐츠 → 편집 모드
  await page.locator('.reader .s').nth(0).click();
  await page.locator('.reader .s').nth(1).click();
  await page.locator('.selbar .sel-count', { hasText: /^2$/ }).waitFor();
  await page.locator('.selbar').getByRole('button', { name: '더보기' }).click();
  await page.locator('.sel-menu').getByRole('menuitem', { name: '학습 콘텐츠' }).click();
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

  // 학습 모드 → 처음부터 → 2단계(원문 숨김) 확인 → 3단계 진입. 단계 자동 진행은 기본 꺼짐(LRN-007) → 이 시험에서만 켠다.
  if (await page.evaluate(() => import('/src/data/index.js').then((m) => m.getSetting('learning.autoNextStep')))) fail('LRN-007: 자동 진행 기본값이 켜짐');
  await page.evaluate(() => import('/src/data/index.js').then((m) => m.setSetting('learning.autoNextStep', true)));
  await page.getByRole('link', { name: '학습 모드' }).click();
  // 가짜 음성(기본 30ms)이면 3단계가 새로고침 전에 끝나 버릴 수 있다 → 이 구간만 문장 재생을 1.2초로 늘린다(새로고침하면 원래대로).
  await page.evaluate(() => { window.__ttsDelay = 1200; });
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
    req.onsuccess = () => { const r = req.result.transaction('learning_history').objectStore('learning_history').getAll(); r.onsuccess = () => resolve(r.result.filter((x) => x.method !== 'read').length); };
  }));
  // 읽기 시간 이력(method 'read', 뷰어 체류)은 빼고 센다.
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

  // ---------- 스프린트 3: 쓰기 암송(⑧) 오답 → 다시(재평가) → 통과, 말하기 암송(⑥) 녹음 → 인식 → 통과 ----------
  const S1 = 'Four score and seven years ago our fathers brought forth on this continent, a new nation, conceived in Liberty, and dedicated to the proposition that all men are created equal.';
  const S2 = 'Now we are engaged in a great civil war, testing whether that nation, or any nation so conceived and so dedicated, can long endure.';
  await page.goto(base);
  await page.locator('.pkg-name', { hasText: 'The Gettysburg Address' }).click();
  await page.locator('.reader .s').nth(0).click();
  await page.locator('.reader .s').nth(1).click();
  await page.locator('.selbar .sel-count', { hasText: /^2$/ }).waitFor();
  await page.locator('.selbar').getByRole('button', { name: '더보기' }).click();
  await page.locator('.sel-menu').getByRole('menuitem', { name: '학습 콘텐츠' }).click();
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
  // 조건(음성 1회 듣기·원문 보기 허용)을 켜지 않은 단계에는 두 단서 버튼이 없다.
  if (await page.locator('.eval-cue').getByRole('button', { name: /음성|원문 보기/ }).count()) fail('WRT-001: 끈 단서 버튼 노출');
  await ta.fill('Four score and years ago our father brought forth a nation conceived in Liberty and dedicated to all men are created equal');
  await page.getByRole('button', { name: '제출' }).click();
  await page.getByText(/미달\(기준 80%\)/).waitFor();
  const rate1 = await page.locator('.rate').textContent();
  if (!/^[0-7][0-9]?(\.\d)?%$/.test(rate1)) fail('일치율 표시 이상: ' + rate1);
  await page.locator('.err-item').first().click();
  if ((await page.locator('.diff .w.hl').count()) < 1) fail('WRT-005: 오류 위치 포커스 안 됨');
  await page.screenshot({ path: `${OUT}/13-write-result.png`, fullPage: true });
  // 결과의 "다시" = 연습이 아닌 재평가(틀린 부분 연습 버튼 없음): 미달 → 다시 → 통과 → 다시(재평가) → 통과
  if (await page.getByRole('button', { name: /틀린 부분/ }).count()) fail('LRN-007: 틀린 부분 연습 버튼이 남아 있음');
  await page.getByRole('button', { name: '다시', exact: true }).click();
  await ta.fill(S1);
  await page.getByRole('button', { name: '제출' }).click();
  await page.getByText(/통과\(기준 80%\)/).waitFor();
  await page.getByRole('button', { name: '다시', exact: true }).click();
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
  if (await page.getByText('발음 평가', { exact: false }).count()) fail('DEC-002 v1.32: 말하기 결과에 발음 평가 영역이 남음');
  if (await page.getByRole('button', { name: '내 녹음' }).isDisabled()) fail('SPK-012: 녹음 재생 불가');
  // SPK-012: 내 녹음은 재생 중 다시 누르면 정지(토글)
  await page.getByRole('button', { name: '내 녹음' }).click();
  await page.getByRole('button', { name: '정지', exact: true }).waitFor({ timeout: 4000 });
  await page.getByRole('button', { name: '정지', exact: true }).click();
  await page.getByRole('button', { name: '내 녹음' }).waitFor({ timeout: 4000 });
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
  // Android: 브라우저 인식(live) 중에는 마이크를 열지 않는다(Android는 두 앱이 함께 마이크를 쓰면 인식기에 무음) → 녹음 없이 인식 결과로 채점
  const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36';
  await page.evaluate((ua) => { window.__gum = 0; Object.defineProperty(navigator, 'userAgent', { value: ua, configurable: true }); }, ANDROID_UA);
  const studyHash = await page.evaluate(() => location.hash);
  await page.goto(base + '#/');
  await page.goto(base + studyHash);
  await page.getByRole('heading', { name: /^4단계 · / }).waitFor(); // 이어 하기는 저장된 진도(4단계)에서 연다
  await page.getByRole('button', { name: /^다음 단계/ }).click();
  await page.getByRole('heading', { name: /^5단계 · 범위 암송 말하기/ }).waitFor();
  await page.evaluate(() => { window.__sttText = 'four score and seven years ago our fathers brought forth on this continent a new nation conceived in liberty and dedicated to the proposition that all men are created equal now we are engaged in a great civil war testing whether that nation or any nation so conceived and so dedicated can long endure'; });
  await page.getByRole('button', { name: '녹음 시작' }).click();
  await page.getByText('듣는 중… 또박또박 말하세요').waitFor();
  await page.getByText('이 녹음은 저장되지 않아요', { exact: false }).waitFor();
  await page.getByRole('button', { name: '녹음 종료 후 제출' }).click();
  await page.locator('.rate', { hasText: '100%' }).waitFor({ timeout: 6000 });
  if (await page.evaluate(() => window.__gum) !== 0) fail('Android 브라우저 인식 중 getUserMedia 호출됨');
  await page.evaluate(() => { delete navigator.userAgent; }); // 원래 값(프로토타입 getter)으로

  // ---------- 스프린트 4: ⑨ 빈칸 채우기 단계 ----------
  const idb = (fn, arg) => page.evaluate(([src, a]) => new Promise((resolve) => {
    const req = indexedDB.open('recitation');
    // 쓰고 나면 연결을 닫는다(열린 연결이 남으면 전체 초기화의 deleteDatabase가 막힌다)
    req.onsuccess = () => resolve(Promise.resolve(new Function('db', 'arg', `return (${src})(db, arg)`)(req.result, a)).finally(() => req.result.close()));
  }), [fn.toString(), arg]);
  const quizRows = (cid) => idb((db, id) => new Promise((res) => {
    db.transaction('quizzes').objectStore('quizzes').index('content_id').getAll(id).onsuccess = (e) => res(e.target.result.sort((a, b) => a.order_no - b.order_no));
  }), cid);
  await page.goto(base + `#/content/${contentId}/edit`);
  await page.locator('#ed-name').waitFor();
  await page.getByRole('button', { name: '단계 추가' }).click();
  await dialog.getByRole('button', { name: /^⑨ 빈칸 채우기/ }).click();
  // 뷰어 선택(문장 1–2)이 미리 채워져 패널이 바로 열리지 않는다 → 단계를 눌러 열고 대상을 문장 1만 남긴다
  await page.locator('.step-body').last().click();
  await page.locator('.panel').waitFor();
  await page.locator('.panel').getByRole('radio', { name: '개별 지정' }).click();
  await page.locator('.panel .pick input[type=checkbox]').nth(1).uncheck();
  await page.locator('.blank-list li').nth(1).waitFor({ state: 'detached' });
  await page.locator('.blank-list .pw.on').first().waitFor();
  const autoCount = await page.locator('.blank-list li').first().locator('.pw.on').count();
  if (autoCount < 1) fail('BLK-001: 자동 빈칸 없음');
  // 직접 지정: "Liberty," 탭(이미 빈칸이면 해제 후 다시) → 직접 지정 표시
  const lib = page.locator('.blank-list li').first().getByRole('button', { name: 'Liberty,' });
  if ((await lib.getAttribute('aria-pressed')) === 'true') await lib.click(); // 해제
  await lib.click(); // 지정
  await page.getByText('직접 지정', { exact: false }).first().waitFor();
  await page.screenshot({ path: `${OUT}/17-blank-editor.png`, fullPage: true });
  await page.locator('.panel').getByRole('button', { name: '완료' }).click();
  await page.locator('.savebar').getByRole('button', { name: '저장' }).click();
  await page.getByText('완료', { exact: true }).waitFor();
  const blankRows = (await quizRows(contentId)).filter((r) => r.step_id);
  if (blankRows.length !== 1 || blankRows[0].source !== 'manual' || !blankRows[0].answer.includes('Liberty')) fail('BLK-009: 빈칸 문제 저장 이상: ' + JSON.stringify(blankRows));
  const answers = blankRows[0].answer.split(' / ');

  await page.goto(base + `#/study/${contentId}/6`);
  await page.getByRole('heading', { name: /^6단계 · 빈칸 채우기/ }).waitFor();
  const inputs = page.locator('.blank-input');
  if ((await inputs.count()) !== answers.length) fail('빈칸 입력란 수 이상');
  if ((await inputs.first().getAttribute('spellcheck')) !== 'false' || (await inputs.first().getAttribute('autocorrect')) !== 'off') fail('BLK-005: 입력란 속성');
  await page.getByRole('button', { name: '힌트', exact: true }).click();
  await page.locator('.hint-box').getByText('으)로 시작해요').waitFor();
  // 1차: 모두 틀림 → 미달 → 다시 풀기 → 모두 맞힘(대소문자 무시, Enter로 이동·제출)
  for (let i = 0; i < answers.length; i++) await inputs.nth(i).fill('zzz');
  await page.getByRole('button', { name: '정답 확인' }).click();
  await page.getByText(/미달\(기준 80%\)/).waitFor();
  if ((await page.locator('.blank-wrap.bad').count()) !== answers.length) fail('BLK-006: 오답 표시');
  await page.screenshot({ path: `${OUT}/18-blank-result.png`, fullPage: true });
  await page.getByRole('button', { name: '다시 풀기' }).click();
  for (let i = 0; i < answers.length; i++) { await inputs.nth(i).fill(answers[i].toUpperCase()); }
  await inputs.nth(answers.length - 1).press('Enter');
  await page.getByText(/통과\(기준 80%\)/).waitFor();
  if ((await page.locator('.rate').textContent()) !== '100%') fail('BLK-006: 대소문자 무시 판정');
  await page.getByRole('button', { name: '단계 완료 ›', exact: true }).click();
  await page.getByText('콘텐츠의 모든 단계를 마쳤어요').waitFor();
  const blankResults = await idb((db) => new Promise((res) => { db.transaction('quiz_results').objectStore('quiz_results').getAll().onsuccess = (e) => res(e.target.result); }));
  if (blankResults.length !== 2 || !blankResults.every((r) => r.history_id && r.quiz_id === blankRows[0].id) || !blankResults.some((r) => r.hints.length)) fail('BLK 시도 저장 이상: ' + JSON.stringify(blankResults));

  // ---------- 스프린트 4: 퀴즈 콘텐츠 자동 생성 → 저장 → 풀이 → 결과 ----------
  await page.goto(base + `#/pkg/${pkgId}/edit`);
  await page.getByRole('button', { name: '새 콘텐츠' }).click();
  await dialog.getByRole('button', { name: /^퀴즈/ }).click();
  await page.locator('#ed-name').fill('Gettysburg 퀴즈');
  const quizId = await page.evaluate(() => location.hash.split('/')[2]);
  await page.locator('.savebar').getByRole('button', { name: '저장' }).click();
  await page.getByText('퀴즈 문항을 1개 이상 추가하세요.').waitFor();
  await page.getByRole('button', { name: '자동 생성' }).click();
  // 대상 부족 안내(E-QIZ-001): 문장 순서(상 = 8문장)는 4문장 문서에서 불가
  await page.getByRole('button', { name: '빈칸 채우기', exact: false }).first().click(); // 기본 선택 해제
  await page.getByRole('button', { name: '문장 순서 맞추기' }).click();
  await page.getByRole('radio', { name: '상' }).click();
  await page.getByRole('button', { name: /문항 생성$/ }).click();
  await page.getByText('E-QIZ-001').waitFor();
  await page.getByRole('button', { name: /문장 순서 맞추기/ }).click();
  for (const name of ['빈칸 채우기', '받아쓰기', '단어 배열']) await page.getByRole('button', { name, exact: true }).click();
  await page.getByRole('radio', { name: '중' }).click();
  await page.locator('#qg-count').fill('4');
  await page.locator('#qg-count').dispatchEvent('change');
  await page.getByText(/배분: 빈칸 채우기 2 · 받아쓰기 1 · 단어 배열 1/).waitFor();
  await page.getByRole('button', { name: '4문항 생성' }).click();
  await page.locator('.gen-item').nth(3).waitFor();
  await page.screenshot({ path: `${OUT}/19-quiz-gen.png`, fullPage: true });
  await page.getByRole('button', { name: '1번 문항 재생성' }).click();
  await page.getByRole('button', { name: '문항 4개 추가' }).click();
  if ((await page.locator('.step').count()) !== 4) fail('CNT-017: 문항 추가 수');
  // 직접 추가: 다음 문장 잇기(쓰기)
  await page.getByRole('button', { name: '직접 추가' }).click();
  await dialog.getByRole('button', { name: /다음 문장 잇기/ }).click();
  await page.locator('.panel').getByRole('button', { name: '추가', exact: true }).click();
  if ((await page.locator('.step').count()) !== 5) fail('CNT-018: 직접 제작 추가');
  // 순서 변경(▲) 후 저장
  await page.locator('.step').nth(4).getByRole('button', { name: '위로 이동' }).click();
  await page.screenshot({ path: `${OUT}/20-quiz-editor.png`, fullPage: true });
  await page.locator('.savebar').getByRole('button', { name: '저장' }).click();
  await page.getByText('완료', { exact: true }).first().waitFor();
  const items = (await quizRows(quizId)).filter((r) => !r.step_id);
  if (items.length !== 5 || items[3].quiz_type !== 'next_sentence') fail('퀴즈 저장 순서 이상: ' + items.map((x) => x.quiz_type));

  await page.goto(base + `#/pkg/${pkgId}/learn`);
  await page.getByRole('tab', { name: /퀴즈/ }).click();
  await page.getByText('문항 5개', { exact: false }).first().waitFor();
  await page.getByRole('link', { name: '처음부터' }).click();
  await page.getByText('문항 1 / 5').waitFor();
  const sentenceTexts = await idb((db) => new Promise((res) => { db.transaction('sentences').objectStore('sentences').getAll().onsuccess = (e) => res(e.target.result); }));
  const words = (t) => t.split(/\s+/).map((w) => w.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '')).filter(Boolean);
  for (let i = 0; i < items.length; i++) {
    const q = items[i];
    const wrong = i === 0; // 1번은 일부러 틀린다 → 오답만 다시 풀기
    if (q.quiz_type === 'blank') {
      const ans = q.answer.split(' / ');
      for (let k = 0; k < ans.length; k++) await page.locator('.blank-input').nth(k).fill(wrong ? 'nope' : ans[k]);
      await page.getByRole('button', { name: '정답 확인' }).click();
    } else if (q.quiz_type === 'word_order') {
      const ws = words(q.answer);
      for (let k = 0; k < ws.length; k++) await page.locator('.chip-pool .order-chip', { hasText: new RegExp(`^${ws[k]}$`) }).first().click();
      if (wrong) { await page.getByRole('button', { name: '처음 상태로' }).click(); for (const w of [...ws].reverse()) await page.locator('.chip-pool .order-chip', { hasText: new RegExp(`^${w}$`) }).first().click(); }
      await page.getByRole('button', { name: '정답 확인' }).click();
    } else {
      if (q.quiz_type === 'dictation') { await page.getByRole('button', { name: /문장 듣기/ }).click(); }
      await page.locator('#quiz-text').fill(wrong ? 'no idea' : q.answer);
      await page.getByRole('button', { name: '정답 확인' }).click();
    }
    await page.getByText(wrong ? '오답이에요' : '정답이에요').waitFor();
    if (i === 0) await page.screenshot({ path: `${OUT}/21-quiz-wrong.png`, fullPage: true });
    await page.locator('.quiz-feedback').getByRole('button', { name: i < items.length - 1 ? /다음 문항/ : /결과 보기/ }).click();
  }
  await page.getByText('5문항 중 4문항 정답').waitFor();
  if ((await page.locator('.rate').textContent()) !== '80%') fail('CNT-019: 정답률');
  await page.screenshot({ path: `${OUT}/22-quiz-result.png`, fullPage: true });
  await page.getByRole('button', { name: '오답만 다시 풀기(1)' }).click();
  await page.getByText('문항 1 / 1').waitFor();
  const q0 = items[0];
  if (q0.quiz_type === 'blank') { const ans = q0.answer.split(' / '); for (let k = 0; k < ans.length; k++) await page.locator('.blank-input').nth(k).fill(ans[k]); }
  else if (q0.quiz_type === 'word_order') { for (const w of words(q0.answer)) await page.locator('.chip-pool .order-chip', { hasText: new RegExp(`^${w}$`) }).first().click(); }
  else await page.locator('#quiz-text').fill(q0.answer);
  await page.getByRole('button', { name: '정답 확인' }).click();
  await page.locator('.quiz-feedback').getByRole('button', { name: /결과 보기/ }).click();
  await page.getByText('모든 문항을 맞혔어요!').waitFor();
  const qh = await idb((db) => new Promise((res) => {
    const tx = db.transaction(['learning_history', 'quiz_results']);
    tx.objectStore('learning_history').getAll().onsuccess = (e) => {
      const hs = e.target.result.filter((r) => r.method === 'quiz');
      tx.objectStore('quiz_results').getAll().onsuccess = (e2) => res({ hs: hs.map((x) => [x.score, x.result_json.total]), results: e2.target.result.filter((r) => !r.step_id).length });
    };
  }));
  if (JSON.stringify(qh.hs.sort()) !== JSON.stringify([[100, 1], [80, 5]]) || qh.results !== 6) fail('CNT-019: 퀴즈 이력 이상: ' + JSON.stringify(qh));
  void sentenceTexts;

  // ---------- S5 파일 등록 ----------
  const FD = `${OUT}/files`;
  mkdirSync(FD, { recursive: true });
  writeFileSync(`${FD}/lincoln.docx`, makeDocx([
    { h: 1, t: 'Lincoln Reader' }, { p: 'Abraham Lincoln gave a short speech. It became famous.' },
    { table: [['Year', 'Event'], ['1863', 'The speech was given at Gettysburg.']] }, { h: 2, t: 'Notes' }, { li: 'Read it aloud every day.' },
  ], { header: 'Lincoln Reader', footnote: 'Source: public domain.' }));
  const pdfPage = (n) => [[72, 770, 9, 'Speech Collection'], [72, 700, 12, `Page ${n} begins with a clear sentence about history.`], [72, 686, 12, 'The second line keeps the same paragraph going.'], [300, 30, 9, String(n)]];
  writeFileSync(`${FD}/speeches.pdf`, makePdf([pdfPage(1), pdfPage(2), pdfPage(3)]));
  writeFileSync(`${FD}/old.hwp`, 'HWP Document File');
  writeFileSync(`${FD}/korean.hwpx`, makeHwpx([[{ h: 1, t: 'HWPX Sample' }, { p: 'This text came from a Hancom file. It has two sentences.' }]]));

  await page.goto(base + '#/register/file');
  await page.getByText('파일을 여기에 끌어다 놓거나 선택하세요').waitFor();
  await page.locator('#reg-files').setInputFiles([`${FD}/lincoln.docx`, `${FD}/speeches.pdf`, `${FD}/old.hwp`]);
  // 1) DOCX 미리보기: 블록 유형·요약·표 제외 반영
  await page.getByRole('heading', { name: /추출 결과 미리보기.*lincoln\.docx/ }).waitFor();
  if (await page.locator('#fp-h').count() !== 1) fail('EXT-007: 미리보기 없음');
  await page.getByText('등록하면 문단 4 · 문장 7').waitFor();
  if ((await page.locator('.block-item .chip', { hasText: '제목 1' }).count()) !== 1) fail('EXT-007: 제목 블록 표시');
  await page.getByText('표 포함 (1개)').click();
  await page.getByText('등록하면 문단 2 · 문장 3').waitFor();
  await page.getByText('각주 포함 (1개)').click();
  await page.getByText('등록하면 문단 3 · 문장 4').waitFor();
  if ((await page.locator('#f0-title').inputValue()) !== 'Lincoln Reader') fail('DOC-006: 제목 자동 제안');
  await page.screenshot({ path: `${OUT}/23-file-preview.png`, fullPage: true });
  await page.locator('.file-preview').getByRole('button', { name: '등록', exact: true }).click();
  // 2) PDF: 반복 머리글·쪽 번호 후보 6개 제거
  await page.getByRole('heading', { name: /speeches\.pdf/ }).waitFor();
  await page.getByText('쪽 번호·반복 머리글/바닥글 제거 (6개)').waitFor();
  await page.getByText(/페이지 3/).first().waitFor();
  await page.getByText('등록하면 문단 3 · 문장 6').waitFor();
  await page.locator('.file-preview').getByRole('button', { name: '등록', exact: true }).click();
  // 3) .hwp: 변환 안내(E-DOC-001), 전체 결과·재등록/직접 입력
  await page.getByText('파일 3개 중 2개를 등록했어요.').waitFor();
  await page.getByText('구형 .hwp 형식은 지원하지 않아요.').waitFor();
  await page.getByText(/HWPX 형식으로 다시 저장한 뒤/).waitFor();
  if ((await page.locator('.file-item.done').count()) !== 2) fail('DOC-002: 파일별 결과');
  await page.getByRole('button', { name: '텍스트 직접 입력' }).waitFor();
  await page.screenshot({ path: `${OUT}/24-file-results.png`, fullPage: true });
  const stored = await idb((db) => new Promise((res) => {
    const tx = db.transaction(['documents', 'chapters', 'file_meta']);
    tx.objectStore('documents').getAll().onsuccess = (e) => {
      const docs = e.target.result.filter((d) => d.file_name);
      tx.objectStore('chapters').getAll().onsuccess = (e2) => {
        tx.objectStore('file_meta').getAll().onsuccess = (e3) => res({
          docs: docs.map((d) => [d.file_name, !!d.original_path, d.file_hash?.length, d.sentence_count]).sort(),
          headings: e2.target.result.map((c) => [c.level, c.title]).sort(),
          originals: e3.target.result.filter((f) => f.owner_type === 'document').length,
        });
      };
    };
  }));
  if (JSON.stringify(stored.docs) !== JSON.stringify([['lincoln.docx', true, 64, 4], ['speeches.pdf', true, 64, 6]])) fail('DOC/DAT-009: 저장 이상 ' + JSON.stringify(stored));
  if (!stored.headings.some((x) => x[1] === 'Lincoln Reader') || stored.originals !== 2) fail('EXT-006: 제목 블록·원본 저장 ' + JSON.stringify(stored));
  // 4) 같은 PDF 재등록 → 동일 문서 경고 → 기존 문서 열기(저장 0건)
  await page.goto(base + '#/register/file');
  await page.locator('#reg-files').setInputFiles([`${FD}/speeches.pdf`]);
  await page.locator('.file-preview').getByRole('button', { name: '등록', exact: true }).click();
  await page.getByText(/동일 문서: speeches/).waitFor();
  await page.screenshot({ path: `${OUT}/25-duplicate.png` });
  await page.getByRole('dialog').getByRole('button', { name: '기존 문서 열기' }).click();
  await page.locator('.reader .s').first().waitFor();
  const docCount = await idb((db) => new Promise((res) => { db.transaction('documents').objectStore('documents').count().onsuccess = (e) => res(e.target.result); }));
  if (docCount !== 3) fail('DOC-007: 중복 문서 저장됨 ' + docCount);
  // 5) DOCX 뷰어: 제목 스타일 표시
  await page.goto(base + '#/');
  await page.getByRole('link', { name: /Lincoln Reader/ }).click();
  await page.locator('.reader .rh1', { hasText: 'Lincoln Reader' }).waitFor();
  await page.screenshot({ path: `${OUT}/26-docx-viewer.png` });
  // 5-1) 구조 편집: 병합 → 분리 → 수정 → 삭제 → 복원 → 실행 취소 → 저장
  await page.getByRole('button', { name: '더보기' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '구조 편집' }).click();
  await page.locator('.st-ch-label', { hasText: 'Notes' }).waitFor();
  const sbtn = (txt) => page.locator('.st-s-btn', { hasText: txt });
  await sbtn('gave a short speech').click();
  await sbtn('It became famous.').click();
  await page.locator('.struct-bar').getByRole('button', { name: '병합' }).click();
  await sbtn('Abraham Lincoln gave a short speech. It became famous.').waitFor();
  if ((await page.locator('.st-s').count()) !== 3) fail('TXT-005: 병합 후 문장 수');
  if (!(await page.locator('.struct-bar').isHidden())) fail('TXT-005: 병합 후 선택이 풀려야 함');
  // 떨어진 문장은 함께 선택되지 않는다(이어진 구간만): 1번 선택 후 3번 탭 → 3번만 선택
  await page.locator('.st-s-btn').nth(0).click();
  await page.locator('.st-s-btn').nth(2).click();
  if ((await page.locator('.st-s.selected').count()) !== 1 || !(await page.locator('.st-s').nth(2).evaluate((e) => e.classList.contains('selected')))) fail('TXT-005: 떨어진 문장 선택');
  await page.locator('.struct-bar').getByRole('button', { name: '선택 해제' }).click();
  await sbtn('Abraham Lincoln gave a short speech. It became famous.').click();
  await page.locator('.struct-bar').getByRole('button', { name: '분리' }).click();
  await page.locator('.split-word', { hasText: /^It$/ }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '분리' }).click();
  await sbtn(/^\d+It became famous\.$/).waitFor();
  await sbtn('It became famous.').click();
  await page.locator('.struct-bar').getByRole('button', { name: '수정' }).click();
  await page.locator('.st-edit').fill('It became very famous.');
  await page.locator('.st-edit').press('Enter');
  await sbtn('It became very famous.').waitFor();
  if (!(await page.locator('.struct-bar').isHidden())) fail('TXT-007: 수정 적용 후 선택이 풀려야 함');
  await sbtn('Source: public domain.').click();
  await page.locator('.struct-bar').getByRole('button', { name: '삭제' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '삭제' }).click();
  await page.getByRole('button', { name: '휴지통 1' }).click();
  await page.getByRole('dialog', { name: '휴지통' }).getByRole('button', { name: '복원' }).click();
  await page.getByRole('dialog', { name: '휴지통' }).getByText('휴지통이 비어 있습니다.').waitFor();
  await page.getByRole('dialog', { name: '휴지통' }).getByRole('button', { name: '닫기' }).click();
  await sbtn('Source: public domain.').waitFor();
  await page.keyboard.press('Control+z');
  await page.getByRole('button', { name: '휴지통 1' }).waitFor();
  // TXT-009: 문장 앞에 장·절 넣기(문단 나눔) → 선택해 삭제하면 문단이 다시 붙는다. 문장 앞 줄바꿈.
  const famousPara = () => page.locator('.st-para', { has: sbtn('It became very famous.') });
  await sbtn('It became very famous.').click();
  await page.locator('.struct-bar').getByRole('button', { name: '소제목' }).click();
  await page.locator('#ch-title').fill('Inserted');
  await page.getByRole('alertdialog').getByRole('button', { name: '추가' }).click();
  await page.locator('.st-ch-label', { hasText: 'Inserted' }).waitFor();
  if (await famousPara().locator('.st-s-btn', { hasText: 'Abraham Lincoln' }).count()) fail('TXT-009: 문장 앞 장·절이 문단을 나누지 않음');
  if (!(await page.locator('.st-ch-label', { hasText: 'Inserted' }).evaluate((e) => getComputedStyle(e).fontStyle === 'italic'))) fail('TXT-009: 장·절 기울임');
  await page.locator('.st-ch-btn', { hasText: 'Inserted' }).click();
  await page.locator('.struct-bar').getByRole('button', { name: '위로' }).click();
  await page.locator('.struct-bar').getByRole('button', { name: '삭제' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '삭제' }).click();
  await page.locator('.st-ch-label', { hasText: 'Inserted' }).waitFor({ state: 'detached' });
  if (!(await famousPara().locator('.st-s-btn', { hasText: 'Abraham Lincoln' }).count())) fail('TXT-009: 장·절 삭제 후 문단이 다시 붙지 않음');
  // TXT-015: 본문 추가(문장 뒤, 문단 가운데면 나눔, 장·절 자동 인식) → 실행 취소
  await sbtn('Abraham Lincoln gave a short speech.').click();
  await page.locator('.struct-bar').getByRole('button', { name: '더보기' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '이 문장 뒤에 본문 추가' }).click();
  await page.locator('#st-add-text').fill('Chapter 7: Added Part\n\nAdded one is here. Added two is here.\n\nAdded three is here.');
  await page.getByText('문단 2 · 문장 3 · 소제목 1').waitFor();
  await page.getByRole('alertdialog').getByRole('button', { name: '추가', exact: true }).click();
  await page.locator('.st-ch-label', { hasText: 'Chapter 7 Added Part' }).waitFor();
  const addOrder = await page.locator('.st-s-btn, .st-ch-label').evaluateAll((els) => els.map((e) => e.textContent));
  const ia = addOrder.findIndex((x) => x.includes('Abraham Lincoln')), ic = addOrder.findIndex((x) => x.includes('Added Part')), i3 = addOrder.findIndex((x) => x.includes('Added three')), ifm = addOrder.findIndex((x) => x.includes('It became very famous.'));
  if (!(ia < ic && ic < i3 && i3 < ifm)) fail('TXT-015: 본문 추가 위치 ' + JSON.stringify(addOrder));
  if (await famousPara().locator('.st-s-btn', { hasText: 'Abraham Lincoln' }).count()) fail('TXT-015: 문단 가운데 추가 시 문단을 나누지 않음');
  await page.keyboard.press('Control+z');
  await page.locator('.st-ch-label', { hasText: 'Added Part' }).waitFor({ state: 'detached' });
  // TXT-012 ④: 문단 삭제(확인 → 문장 휴지통) → 실행 취소
  await famousPara().locator('.st-para-head button[aria-label$="메뉴"]').click();
  await page.getByRole('dialog').getByRole('button', { name: '문단 삭제' }).click();
  await page.getByRole('alertdialog').getByText(/문장 \d+개는 휴지통에/).waitFor();
  await page.getByRole('alertdialog').getByRole('button', { name: '삭제' }).click();
  await sbtn('It became very famous.').waitFor({ state: 'detached' });
  await page.keyboard.press('Control+z');
  await sbtn('It became very famous.').waitFor();
  await sbtn('It became very famous.').click();
  await page.locator('.struct-bar').getByRole('button', { name: '더보기' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '앞에서 줄바꿈' }).click();
  await famousPara().locator('.st-gap').waitFor();
  await page.screenshot({ path: `${OUT}/27-structure.png`, fullPage: true });
  await page.locator('.appbar').getByRole('button', { name: '저장', exact: true }).click();
  await page.locator('.appbar').getByText(/저장됨/).waitFor();
  const st = await idb((db) => new Promise((res) => {
    const tx = db.transaction(['sentences', 'sentence_revisions']);
    tx.objectStore('sentences').getAll().onsuccess = (e) => tx.objectStore('sentence_revisions').getAll().onsuccess = (e2) => res({
      texts: e.target.result.filter((x) => !x.merged_into && /Lincoln|famous|Source/.test(x.text)).map((x) => [x.text, !!x.deleted_at]).sort(),
      revs: e2.target.result.map((r) => r.change_type).sort(),
    });
  }));
  if (JSON.stringify(st.texts) !== JSON.stringify([['Abraham Lincoln gave a short speech.', false], ['It became very famous.', false], ['Source: public domain.', true]])) fail('TXT-005~013: 저장 결과 ' + JSON.stringify(st));
  if (JSON.stringify(st.revs) !== JSON.stringify(['edit', 'merge', 'split'])) fail('TXT-014: 개정 이력 ' + JSON.stringify(st));
  await page.locator('.appbar a[aria-label="뒤로"]').click();
  await page.locator('.reader .s', { hasText: 'It became very famous.' }).waitFor();
  if (await page.locator('.reader .s', { hasText: 'Source: public domain.' }).count()) fail('TXT-012: 삭제 문장 표시됨');
  // 뒤로 가기: 앱 바 ←로 구조 편집을 떠나면 기록에서 빠져, 기기 뒤로 가기가 구조 편집으로 돌아가지 않는다.
  await page.goBack();
  await page.waitForFunction(() => !/structure/.test(location.hash) && !/^#\/doc\//.test(location.hash));
  await page.goForward();
  await page.locator('.reader .s', { hasText: 'It became very famous.' }).waitFor();
  if ((await page.locator('.reader br.gap').count()) !== 1) fail('TXT-009: 뷰어 줄바꿈 표시');
  if (!(await page.locator('.reader .rh').first().evaluate((e) => getComputedStyle(e).fontStyle === 'italic'))) fail('VWR: 장·절 제목 기울임');
  // VWR-012: 하이라이트·메모(문장 선택 → 하이라이트 → 색, 메모), 목록
  const famous = page.locator('.reader .s', { hasText: 'It became very famous.' });
  await famous.click();
  await page.locator('.selbar').getByRole('button', { name: '하이라이트' }).click();
  await page.locator('.selbar').getByRole('menuitemradio', { name: '초록' }).click();
  await page.locator('.reader .s.hl-green').waitFor();
  if (!(await page.locator('.selbar').isHidden())) fail('VWR-012: 하이라이트 후 선택 해제');
  await famous.click();
  await page.locator('.selbar').getByRole('button', { name: '메모', exact: true }).click();
  await page.locator('#note-text').fill('Lincoln was brief.');
  await page.getByRole('alertdialog').getByRole('button', { name: '저장' }).click();
  await page.locator('.note-mark').waitFor();
  const noteRows = await idb((db) => new Promise((res) => { db.transaction('sentence_notes').objectStore('sentence_notes').getAll().onsuccess = (e) => res(e.target.result); }));
  if (noteRows.length !== 1 || noteRows[0].color !== 'green' || noteRows[0].note !== 'Lincoln was brief.') fail('VWR-012: 저장 ' + JSON.stringify(noteRows));
  await page.getByRole('button', { name: '더보기' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '하이라이트·메모 목록' }).click();
  await page.getByRole('dialog').getByText('Lincoln was brief.').waitFor();
  await page.screenshot({ path: `${OUT}/27b-notes.png` });
  await page.getByRole('dialog').getByRole('button', { name: '닫기' }).click();
  // 5-2) 뷰어: 목차(접기·이동·현재 장·절), 검색(옵션·이동), 표시 설정·페이지 모드(재실행 유지), 문서 정보 수정
  await page.getByRole('button', { name: '목차' }).click();
  const toc = page.locator('.toc-panel');
  if ((await toc.locator('.toc-link').count()) !== 2) fail('VWR-003: 목차 항목 수');
  await toc.getByRole('button', { name: 'Lincoln Reader 접기' }).click();
  if ((await toc.locator('.toc-link').count()) !== 1) fail('VWR-003: 접기');
  await toc.getByRole('button', { name: 'Lincoln Reader 펼치기' }).click();
  if (!(await page.locator('.toc-scrim').isVisible())) fail('VWR-003: 모바일 오버레이');
  await page.screenshot({ path: `${OUT}/28-toc.png` });
  await toc.getByRole('button', { name: 'Notes', exact: true }).click();
  await toc.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.querySelector('.appbar h1 .sub')?.textContent.startsWith('Notes · 문장 3/3'), null, { timeout: 3000 }).catch(async () => fail('VWR-009: 상태 표시 ' + await page.locator('.appbar h1 .sub').first().textContent()));
  await page.getByRole('button', { name: '목차' }).click();
  if ((await toc.locator('[aria-current]').textContent()) !== 'Notes') fail('VWR-009: 목차 현재 위치 강조');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '문서 내 검색' }).click();
  await page.locator('#vw-search').fill('it');
  await page.locator('.search-count', { hasText: '2건' }).waitFor();
  if ((await page.locator('mark.hit').count()) !== 2) fail('VWR-008: 하이라이트');
  // 현재 위치(Notes의 문장 3) 이후 결과부터 → 끝에서 처음으로 순환 → Shift+Enter 이전
  await page.locator('#vw-search').press('Enter');
  await page.locator('.search-count', { hasText: '2/2' }).waitFor();
  await page.locator('#vw-search').press('Enter');
  await page.locator('.search-count', { hasText: '1/2' }).waitFor();
  if ((await page.locator('mark.hit.cur').textContent()) !== 'It') fail('VWR-008: 현재 결과 강조');
  await page.locator('#vw-search').press('Shift+Enter');
  await page.locator('.search-count', { hasText: '2/2' }).waitFor();
  await page.getByRole('button', { name: '대소문자 구분' }).click();
  await page.locator('.search-count', { hasText: '1건' }).waitFor();
  await page.getByRole('button', { name: '대소문자 구분' }).click();
  await page.getByRole('button', { name: '완전 단어' }).click();
  await page.locator('#vw-search').fill('famou');
  await page.locator('.search-count', { hasText: '결과 없음' }).waitFor();
  await page.locator('#vw-search').fill('very famous');
  await page.locator('.search-count', { hasText: '1건' }).waitFor();
  await page.screenshot({ path: `${OUT}/29-search.png` });
  await page.getByRole('button', { name: '검색 닫기' }).click();
  if (await page.locator('mark.hit').count()) fail('VWR-008: 닫으면 하이라이트 제거');
  await page.getByRole('button', { name: '더보기' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '표시 설정' }).click();
  const disp = page.getByRole('dialog', { name: '표시 설정' });
  for (let k = 0; k < 7; k++) await disp.getByRole('button', { name: '글자 크기 늘리기' }).click();
  if ((await disp.locator('output').first().textContent()) !== '32px' || !(await disp.getByRole('button', { name: '글자 크기 늘리기' }).isDisabled())) fail('VWR-010: 글자 크기 최댓값');
  await disp.getByRole('button', { name: '글자 크기 줄이기' }).click();
  await disp.getByRole('button', { name: '글자 크기 줄이기' }).click();
  await disp.getByRole('radio', { name: '세피아' }).click();
  await disp.getByRole('radio', { name: '페이지 넘김' }).click();
  await disp.getByRole('checkbox', { name: '문장·문단 번호 표시' }).check();
  await page.screenshot({ path: `${OUT}/30-display.png` });
  await disp.getByRole('button', { name: '닫기' }).click();
  await afterOverlay();
  await page.reload();
  await page.locator('.viewer.paged[data-rt="sepia"].show-no').waitFor();
  if ((await page.locator('.viewer').evaluate((el) => el.style.getPropertyValue('--read-size'))) !== '28px') fail('VWR-010: 재실행 후 유지');
  await page.locator('.page-foot', { hasText: /쪽/ }).waitFor();
  await page.screenshot({ path: `${OUT}/31-page-mode.png` });
  // VWR-001: 페이지 모드 쪽 넘기기 — 버튼, 손가락 끌기(CDP 터치), 마우스 끌기(문장 밖 여백). 짧은 문서라 화면을 낮춰 여러 쪽을 만든다.
  await page.setViewportSize({ width: 390, height: 400 });
  await page.locator('.viewer-body > .page-sheet .page-no', { hasText: /\/[2-9]/ }).waitFor();
  const pageNo = () => page.locator('.viewer-body > .page-sheet .page-no').textContent();
  const pgTotal = Number((await pageNo()).split('/')[1].replace(/\D/g, ''));
  if (!(pgTotal > 1)) fail('VWR-001: 쪽 수 ' + (await pageNo()));
  while (!(await page.getByRole('button', { name: '이전 쪽' }).isDisabled())) { await page.getByRole('button', { name: '이전 쪽' }).click(); await page.locator('.page-curl').waitFor({ state: 'detached' }); }
  if (!(await page.getByRole('button', { name: '이전 쪽' }).isDisabled())) fail('VWR-001: 첫 쪽 이전 버튼 활성 ' + await pageNo());
  await page.getByRole('button', { name: '다음 쪽' }).click();
  await page.locator('.viewer-body > .page-sheet .page-no', { hasText: /^2\// }).waitFor();
  // 쪽 경계는 줄 단위: 보이는 영역(clip-path 아래쪽 제외)에 걸쳐 잘린 줄이 없어야 한다. 넘김 효과(.page-curl)는 끝나면 제거된다.
  await page.locator('.page-curl').waitFor({ state: 'detached' });
  const cutLines = await page.locator('.reader').evaluate((r) => {
    // 페이지 모드 = 다단(한 단 = 한 쪽): 지금 쪽(가로 범위 안) 줄 중 위·아래로 잘린 줄 수
    const rr = r.getBoundingClientRect(); const bottom = rr.bottom; let n = 0;
    for (const el of r.querySelectorAll('.s, .rh, .pno')) for (const b of el.getClientRects()) if (b.left >= rr.left - 1 && b.left < rr.right && b.bottom > rr.top + 0.5 && b.top < bottom - 0.5 && (b.top < rr.top - 0.5 || b.bottom > bottom + 0.5)) n++;
    return n;
  });
  if (cutLines) fail('VWR-001: 쪽 경계에서 잘린 줄 ' + cutLines);
  // 끝 쪽까지 넘기면 n/n이어야 하고(끝 쪽이 앞 쪽으로 되돌아가던 문제), 어느 쪽에도 다음 줄 윗부분이 비치거나 잘린 줄이 없어야 한다.
  const visibleCut = () => page.locator('.reader').evaluate((r) => {
    // 페이지 모드 = 다단(한 단 = 한 쪽): 지금 쪽(가로 범위 안) 줄 중 위·아래로 잘린 줄 수
    const rr = r.getBoundingClientRect(); const bottom = rr.bottom; let n = 0;
    for (const el of r.querySelectorAll('.s, .rh, .pno')) for (const b of el.getClientRects()) if (b.left >= rr.left - 1 && b.left < rr.right && b.bottom > rr.top + 0.5 && b.top < bottom - 0.5 && (b.top < rr.top - 0.5 || b.bottom > bottom + 0.5)) n++;
    return n;
  });
  for (let k = 2; k < pgTotal; k++) {
    await page.getByRole('button', { name: '다음 쪽' }).click();
    await page.locator('.page-curl').waitFor({ state: 'detached' });
    await page.locator('.viewer-body > .page-sheet .page-no', { hasText: new RegExp(`^${k + 1}/`) }).waitFor();
    if (await visibleCut()) fail(`VWR-001: ${k + 1}쪽 잘린 줄`);
  }
  await page.waitForTimeout(400); // 스크롤 멈춤 처리 뒤에도 끝 쪽 유지
  if ((await pageNo()).split('/')[0].replace(/\D/g, '') !== String(pgTotal)) fail('VWR-001: 끝 쪽 유지 안 됨 ' + await pageNo());
  // 화면 크기가 바뀌었다 돌아와도 같은 쪽(픽셀 위치가 아니라 보던 줄 기준)
  const vp0 = page.viewportSize();
  await page.setViewportSize({ width: 700, height: 360 }); await page.waitForTimeout(300);
  await page.setViewportSize(vp0); await page.waitForTimeout(300);
  if ((await pageNo()).split('/')[0].replace(/\D/g, '') !== String(pgTotal)) fail('VWR-001: 크기 변경 후 쪽 ' + await pageNo());
  for (let k = pgTotal; k > 1; k--) {
    await page.getByRole('button', { name: '이전 쪽' }).click();
    await page.locator('.page-curl').waitFor({ state: 'detached' });
  }
  await page.locator('.viewer-body > .page-sheet .page-no', { hasText: /^1\// }).waitFor();
  const rbox = await page.locator('.reader').boundingBox();
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  const ty = rbox.y + rbox.height / 2;
  // 짧게 끌면(60px 미만) 말렸던 종이가 제자리로 돌아가고 쪽은 그대로
  await touch('touchStart', rbox.x + rbox.width * 0.8, ty + 40);
  for (let k = 1; k <= 4; k++) await touch('touchMove', rbox.x + rbox.width * 0.8 - k * 10, ty + 40);
  await page.locator('.page-curl').waitFor();
  await touch('touchEnd');
  await page.locator('.page-curl').waitFor({ state: 'detached' });
  if (!/^1\//.test(await pageNo())) fail('VWR-001: 짧은 끌기에 쪽이 넘어감 ' + await pageNo());
  // 끄는 동안 종이 모서리가 손가락을 따라 말려 올라간다(말림 효과 = 앞면·그림자·뒷면)
  await touch('touchStart', rbox.x + rbox.width * 0.8, ty + 40);
  for (let k = 1; k <= 6; k++) await touch('touchMove', rbox.x + rbox.width * (0.8 - k * 0.08), ty + 40 - k * 4);
  await page.locator('.page-curl .curl-back').waitFor();
  if (!(await page.locator('.page-curl .curl-front').evaluate((el) => el.style.clipPath.startsWith('polygon(')))) fail('VWR-001: 말림 효과 없음');
  // 넘어가는 종이 = 종이 틀 전체(본문 + 아래 쪽 번호): 앞면의 쪽 번호가 넘기기 전 쪽(1쪽)이다.
  if (!/^1\//.test(await page.locator('.page-curl .curl-front .page-foot .page-no').textContent())) fail('VWR-001: 넘김 효과에 쪽 번호 틀 없음');
  await page.screenshot({ path: `${OUT}/31b-page-curl.png` });
  await touch('touchEnd');
  await page.locator('.viewer-body > .page-sheet .page-no', { hasText: /^2\// }).waitFor();
  await page.locator('.page-curl').waitFor({ state: 'detached' });
  if (await page.locator('.reader .s.sel').count()) fail('VWR-001: 끌기 후 문장이 선택됨');
  await touch('touchStart', rbox.x + rbox.width * 0.2, ty);
  for (let k = 1; k <= 6; k++) await touch('touchMove', rbox.x + rbox.width * (0.2 + k * 0.08), ty);
  await touch('touchEnd');
  await page.locator('.viewer-body > .page-sheet .page-no', { hasText: /^1\// }).waitFor();
  // 길게 눌러 단어를 고른 뒤 가로로 끌면 구 선택만 하고 쪽은 넘기지 않는다(오른쪽 → 왼쪽으로 끌기)
  const wpos = (w) => page.locator('.reader .s').first().evaluate((el, w) => {
    const tn = el.firstChild; const i = el.textContent.indexOf(w); const r = document.createRange(); r.setStart(tn, i); r.setEnd(tn, i + w.length);
    const b = r.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  }, w);
  // (첫 단어에서 왼쪽 여백 쪽으로 끌어 한 단어로 남긴다 — 구가 되면 번역 동의 창이 뜬다. 고치기 전에는 10px 넘게 끌면 종이가 말렸다.)
  const wa = await wpos('Abraham');
  await touch('touchStart', wa.x, wa.y);
  await page.waitForTimeout(700);
  for (let k = 1; k <= 8; k++) await touch('touchMove', wa.x - k * 5, wa.y);
  if (await page.locator('.page-curl').count()) fail('VWR-001: 단어 끌기 중 쪽 넘김 효과');
  await touch('touchEnd');
  await page.locator('.dict-sheet .dict-term h2', { hasText: /^Abraham$/ }).waitFor();
  if (!/^1\//.test(await pageNo())) fail('VWR-001: 단어 끌기에 쪽이 넘어감 ' + await pageNo());
  await page.keyboard.press('Escape');
  await page.locator('.dict-sheet').waitFor({ state: 'detached' });
  // 마우스: 문장(.s)이 아닌 본문 여백 지점에서 왼쪽으로 끌기
  const gap = await page.locator('.reader').evaluate((el) => {
    const r = el.getBoundingClientRect();
    for (let y = r.top + 20; y < r.bottom - 20; y += 6) for (const x of [r.right - 6, r.left + 4]) {
      const t = document.elementFromPoint(x, y);
      if (t && el.contains(t) && !t.closest('.s')) return { x, y };
    }
    return null;
  });
  if (!gap) fail('VWR-001: 마우스 끌기 시작 지점 없음');
  await page.mouse.move(gap.x, gap.y); await page.mouse.down();
  await page.mouse.move(gap.x - 150, gap.y + 4, { steps: 8 }); await page.mouse.up();
  await page.locator('.viewer-body > .page-sheet .page-no', { hasText: /^2\// }).waitFor();
  await cdp.detach();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: '더보기' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '스크롤 보기로 전환' }).click();
  await page.locator('.viewer:not(.paged)').waitFor();
  await page.getByRole('button', { name: '더보기' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '문서 정보' }).click();
  await page.locator('#di-title').fill('Lincoln Reader (edited)');
  await page.locator('#di-author').fill('A. Lincoln');
  await page.getByRole('alertdialog').getByRole('button', { name: '저장' }).click();
  await page.locator('.appbar h1', { hasText: 'Lincoln Reader (edited)' }).waitFor();
  const info = await idb((db) => new Promise((res) => {
    db.transaction('documents').objectStore('documents').getAll().onsuccess = (e) => res(e.target.result.filter((d) => d.author === 'A. Lincoln').map((d) => d.title));
  }));
  if (JSON.stringify(info) !== '["Lincoln Reader (edited)"]') fail('DOC-006: 정보 수정 ' + JSON.stringify(info));
  await page.evaluate(async () => { const r = indexedDB.open('recitation'); await new Promise((ok) => { r.onsuccess = ok; });
    const tx = r.result.transaction('settings', 'readwrite'); for (const key of ['viewer.theme', 'viewer.fontSize', 'viewer.showNumbers']) tx.objectStore('settings').delete(key); });
  // 스크롤 모드의 1단계 장·절 넘김(VWR-001): 1단계마다 한 장씩, 끝의 다음 버튼·가로 끌기로 넘김. 시험 뒤 패키지 삭제.
  const secDoc = await page.evaluate(async () => {
    const D = await import('./src/document/index.js');
    const para = (c) => Array.from({ length: 6 }, (_, k) => `Part ${c} sentence ${k} is here.`).join(' ');
    return D.registerText({ title: 'Sections', text: ['Part One', para(1), 'Part Two', para(2), 'Part Three', para(3)].join('\n\n') });
  });
  await page.goto(base + `#/doc/${secDoc.documentId}`);
  await page.locator('.sec-foot .sec-no', { hasText: '1/3' }).waitFor();
  if (await page.locator('.reader .rh1:visible').count() !== 1) fail('VWR-001: 스크롤 모드 장·절 한 장씩');
  await page.locator('.sec-foot').getByRole('button', { name: '다음' }).click();
  await page.locator('.reader .rh1:visible', { hasText: 'Part Two' }).waitFor();
  await page.locator('.page-curl').waitFor({ state: 'detached' });
  await page.screenshot({ path: `${OUT}/31c-scroll-section.png` });
  const scdp = await page.context().newCDPSession(page);
  const stouch = (type, x, y) => scdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  await stouch('touchStart', 330, 400); for (let k = 1; k <= 8; k++) await stouch('touchMove', 330 - k * 25, 400 + k); await stouch('touchEnd');
  await page.locator('.reader .rh1:visible', { hasText: 'Part Three' }).waitFor();
  await page.locator('.page-curl').waitFor({ state: 'detached' });
  await scdp.detach();
  await page.evaluate(async (id) => { const L = await import('./src/learning/index.js'); await L.deletePackage(id, { keepHistory: false }); }, secDoc.packageId);
  // 6) 11개 선택 제한, HWPX 단일 파일은 등록 후 바로 뷰어
  await page.goto(base + '#/register/file');
  await page.locator('#reg-files').setInputFiles(Array.from({ length: 11 }, () => `${FD}/korean.hwpx`));
  await page.getByText('한 번에 10개까지 등록할 수 있어요. 11개를 골랐어요.').waitFor();
  await page.locator('#reg-files').setInputFiles([`${FD}/korean.hwpx`]);
  await page.locator('.file-preview').getByRole('button', { name: '등록', exact: true }).click();
  await page.locator('.reader .rh1', { hasText: 'HWPX Sample' }).waitFor();
  if ((await page.locator('.reader .s').count()) !== 2) fail('EXT-004: HWPX 문장 수');
  // 7) 공유 수신(Web Share Target): 서비스 워커가 받은 파일을 등록 화면으로 넘긴다
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  const shareStatus = await page.evaluate(async () => {
    const fd = new FormData();
    fd.append('files', new File(['Shared from another app. It arrives through the share menu.'], 'shared.txt', { type: 'text/plain' }));
    const r = await fetch('./share-target', { method: 'POST', body: fd });
    return r.url;
  });
  if (!shareStatus.includes('index.html') && !shareStatus.endsWith('/')) fail('DOC-002: 공유 수신 리디렉션 ' + shareStatus);
  await page.goto(base + '#/register/shared');
  await page.getByRole('heading', { name: /shared\.txt/ }).waitFor();
  await page.getByText('등록하면 문단 1 · 문장 2').waitFor();

  // ---------- S6 ① 사전·숙어 검색 ----------
  const gid = await idb((db) => new Promise((res) => {
    db.transaction('documents').objectStore('documents').getAll().onsuccess = (e) => res(e.target.result.find((d) => d.title === 'The Gettysburg Address').id);
  }));
  await page.goto(base + `#/doc/${gid}`);
  await page.locator('.reader .s').first().waitFor();
  // 위치 복원 스크롤이 끝난 뒤 좌표를 잰다(goto 직후 측정하면 빗나감)
  const wordAt = async (n, w) => { await page.waitForTimeout(400); return page.locator('.reader .s').nth(n).evaluate((el, w) => {
    el.scrollIntoView({ block: 'center', behavior: 'instant' });
    const tn = el.firstChild; const i = el.textContent.indexOf(w); const r = document.createRange(); r.setStart(tn, i); r.setEnd(tn, i + w.length);
    const b = r.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  }, w); };
  // 1) 더블클릭(PC) → 원형 복원(brought → bring), 품사 한국어, 문맥 문장 강조, 문장 메뉴는 열리지 않음
  let pt = await wordAt(0, 'brought');
  await page.mouse.dblclick(pt.x, pt.y);
  const dsheet = page.locator('.dict-sheet');
  await dsheet.locator('.dict-term h2', { hasText: /^bring$/ }).waitFor();
  await dsheet.locator('.pos-group h4', { hasText: '동사' }).first().waitFor();
  if ((await dsheet.locator('.dict-context mark').innerText()) !== 'brought') fail('DIC-006: 문맥 강조');
  await page.waitForTimeout(350);
  if (await page.locator('.sheet:not(.dict-sheet)').count()) fail('DIC-001: 더블클릭에 문장 메뉴가 열림');
  await page.keyboard.press('Escape');
  // 2) 끌기(2단어) → 숙어(brought forth → bring forth)
  pt = await wordAt(0, 'brought');
  const pt2 = await wordAt(0, 'forth');
  await page.mouse.move(pt.x, pt.y); await page.mouse.down(); await page.mouse.move(pt2.x, pt2.y, { steps: 5 }); await page.mouse.up();
  await dsheet.locator('.dict-term h2', { hasText: 'bring forth' }).waitFor();
  await dsheet.locator('.chip', { hasText: '숙어' }).waitFor();
  await page.screenshot({ path: `${OUT}/32-dict-idiom.png` });
  await page.keyboard.press('Escape');
  // 3) 문장 메뉴 "단어 찾기" → endure: 내장 한국어 뜻 + 온라인 영영 풀이·예문
  await page.locator('.reader .s').nth(1).click();
  await page.locator('.selbar').getByRole('button', { name: '단어 찾기' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'endure', exact: true }).click();
  await dsheet.locator('.dict-term h2', { hasText: 'endure' }).waitFor();
  await dsheet.locator('.dict-online summary').click();
  await dsheet.locator('.dict-online .ex', { hasText: 'Can a nation so conceived long endure?' }).waitFor();
  await page.screenshot({ path: `${OUT}/33-dict-word.png` });
  await page.keyboard.press('Escape');
  // 4) 구(비숙어) → 직역(번역 어댑터 차단 → 숙어 반영 단어별 직역) + 단어별 뜻 → 단어 탭 이동 → 뒤로
  trDown = true;
  await page.locator('.selbar').getByRole('button', { name: '단어 찾기' }).click();
  await page.getByRole('dialog').getByText('구 선택(2~50단어)').click();
  await page.getByRole('dialog').getByRole('button', { name: 'great', exact: true }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'war', exact: true }).first().click();
  // SEC-003: 온라인 번역은 처음 보내기 전에 동의를 묻고, 동의 전 요청 0건
  const trConsent = page.getByRole('alertdialog').filter({ hasText: '번역을 위해 외부로 전송할까요?' });
  await trConsent.getByText(/공급자: .*MyMemory/).waitFor();
  if (trCalls.length) fail('SEC-003: 번역 동의 전 외부 요청 ' + trCalls.length);
  await trConsent.getByRole('button', { name: '동의하고 번역' }).click();
  await dsheet.locator('.chip', { hasText: '직역' }).waitFor();
  if (!trCalls.length) fail('SEC-003: 동의 후 번역 요청 없음');
  if ((await dsheet.locator('.dict-words li').count()) !== 3) fail('DIC-008: 단어별 뜻 목록');
  await dsheet.locator('.dict-words button', { hasText: 'civil' }).click();
  await dsheet.locator('.dict-term h2', { hasText: 'civil' }).waitFor();
  await dsheet.getByRole('button', { name: '뒤로' }).click();
  await dsheet.locator('.chip', { hasText: '직역' }).waitFor();
  await page.keyboard.press('Escape');
  // 4-1) 번역 가능 → 같은 구가 기계 번역(공급자 표시)으로
  trDown = false;
  await page.locator('.selbar').getByRole('button', { name: '단어 찾기' }).click();
  await page.getByRole('dialog').getByText('구 선택(2~50단어)').click();
  await page.getByRole('dialog').getByRole('button', { name: 'great', exact: true }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'war', exact: true }).first().click();
  await dsheet.locator('.chip', { hasText: '기계 번역' }).waitFor();
  await dsheet.locator('.dict-literal', { hasText: '[번역] great civil war' }).waitFor();
  await dsheet.locator('.dict-tr-source', { hasText: 'MyMemory 번역' }).waitFor();
  await page.keyboard.press('Escape');
  // 4-2) 문장 번역(VWR-011): 선택 막대 "번역" → 문장 아래 펼침 → 다시 누르면 접힘, 캐시 재사용(추가 요청 0)
  await page.locator('.reader .s').nth(0).click();
  await page.locator('.selbar .sel-count', { hasText: /^2$/ }).waitFor();
  await page.locator('.selbar').getByRole('button', { name: '번역' }).click();
  await page.locator('.reader .s-tr', { hasText: '[번역] Four score' }).waitFor();
  await page.locator('.reader .s-tr', { hasText: '[번역] Now we are' }).waitFor();
  if ((await page.locator('.reader .s-tr .s-tr-src', { hasText: 'MyMemory 번역' }).count()) !== 2) fail('VWR-011: 번역 공급자 표시');
  if (await page.locator('.sheet-scrim').count()) fail('VWR-011: 문장 번역이 화면을 가림');
  await page.screenshot({ path: `${OUT}/03c-viewer-translate.png` });
  await page.locator('.selbar').getByRole('button', { name: '번역' }).click();
  if (await page.locator('.reader .s-tr').count()) fail('VWR-011: 번역 접기');
  const nTr = trCalls.length;
  await page.locator('.selbar').getByRole('button', { name: '번역' }).click();
  await page.locator('.reader .s-tr', { hasText: '[번역] Four score' }).waitFor();
  if (trCalls.length !== nTr) fail('VWR-011: 번역 캐시 미사용');
  await page.locator('.selbar').getByRole('button', { name: '번역' }).click();
  await page.locator('.selbar').getByRole('button', { name: '선택 해제' }).click();
  // 4-2b) 요약 정리(PKG-016, v0.36.0 멀티뷰): 위 = 진짜 뷰어(화면 안 창, 탭 바·뒤로 가기 없음, 뷰어 글자 크기),
  //       아래 = 편집 창. 뷰어에서 번역(저장본 재사용)·"넣기" → 편집 창, 단어 두 번 누르기 → 사전, 경계 끌기 → 크기 조절
  {
    const sumPkg = await page.evaluate(async () => { const D = await import('/src/document/index.js'); return (await D.getPackageByDocument(location.hash.split('/')[2])).id; });
    await page.goto(base + `#/pkg/${sumPkg}/summary`);
    const fr = page.frameLocator('.sum-frame');
    await fr.locator('.reader .s').first().waitFor();
    const sumSize = await fr.locator('.reader').evaluate((e) => getComputedStyle(e).fontSize);
    const want = await page.evaluate(() => import('/src/data/index.js').then((d) => d.getSetting('viewer.fontSize') + 'px'));
    if (sumSize !== want) fail(`PKG-016: 요약 정리 읽기 창 글자 크기 ${sumSize} ≠ 뷰어 ${want}`);
    if (await fr.locator('.tabbar:visible, [data-back]:visible, .to-top:visible').count()) fail('PKG-016: 읽기 창에 탭 바·뒤로 가기·맨 위로가 보임');
    const nTr2 = trCalls.length;
    await fr.locator('.reader .s').nth(1).click();
    await fr.locator('.selbar').getByRole('button', { name: '번역' }).click();
    await fr.locator('.reader .s-tr', { hasText: '[번역] Now we are' }).waitFor();
    if (trCalls.length !== nTr2) fail('PKG-016: 요약 정리 번역이 저장 번역을 다시 쓰지 않음');
    await fr.locator('.selbar').getByRole('button', { name: '번역' }).click();
    await fr.locator('.selbar').getByRole('button', { name: '선택 해제' }).click();
    await fr.locator('.reader .s').nth(0).click();
    await fr.locator('.selbar').getByRole('button', { name: '요약에 넣기' }).click();
    await page.waitForFunction(() => document.querySelector('#sum-text')?.value.startsWith('Four score'), null, { timeout: 3000 })
      .catch(() => fail('PKG-016: 고른 문장 넣기'));
    await fr.locator('.reader .s').nth(2).dblclick();
    await fr.locator('.dict-sheet').waitFor();
    await page.screenshot({ path: `${OUT}/03d-summary.png` });
    await fr.locator('.dict-sheet').press('Escape');
    await fr.locator('.dict-sheet').waitFor({ state: 'detached' });
    // 경계를 아래로 끌면 읽기 창이 커진다
    const h0 = (await page.locator('.sum-frame').boundingBox()).height;
    const hb = await page.locator('.sum-split').boundingBox();
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
    await page.mouse.down();
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2 + 120, { steps: 5 });
    await page.mouse.up();
    const h1 = (await page.locator('.sum-frame').boundingBox()).height;
    if (!(h1 > h0 + 60)) fail(`PKG-016: 경계 끌기로 크기 조절 안 됨 ${h0} → ${h1}`);
    await page.evaluate(() => localStorage.removeItem('recitation.sumSplit'));
    await page.locator('#sum-text').fill('');
    await page.waitForTimeout(1200); // 자동 저장(빈 글)
  }
  // 4-3) 패키지 카테고리(PKG-015)·내 사전(DIC-009): 서재 카드 메뉴 → 카테고리 "역사" 지정
  await page.goto(base + '#/');
  await page.getByRole('button', { name: 'The Gettysburg Address 메뉴' }).click();
  await page.getByRole('button', { name: '카테고리 설정' }).click();
  const catDlg = page.getByRole('alertdialog');
  await catDlg.locator('summary', { hasText: '학문' }).click();
  await catDlg.getByRole('button', { name: '역사', exact: true }).click();
  await catDlg.getByText('선택: 역사').waitFor();
  await page.screenshot({ path: `${OUT}/03d-category-dialog.png` });
  await catDlg.getByRole('button', { name: '저장', exact: true }).click();
  await page.locator('.pkg-card', { hasText: 'The Gettysburg Address' }).locator('.cat-chip', { hasText: '역사' }).waitFor();
  // 내 사전 화면: "nation"을 기독교 카테고리로(역사 패키지에는 적용 안 됨)
  await page.goto(base + '#/words');
  await page.getByRole('link', { name: '내 사전' }).click();
  await page.getByText('아직 등록한 뜻이 없어요').waitFor();
  await page.getByRole('button', { name: '뜻 추가' }).click();
  let udDlg = page.getByRole('alertdialog');
  await udDlg.locator('#ud-term').fill('nation');
  await udDlg.locator('#ud-ko-0').fill('민족(교회)');
  // 뜻별 적용 카테고리(DIC-009 ⑩): 뜻 1 아래 버튼 → 카테고리 창(대화상자 위에 겹침) → 기독교
  await udDlg.locator('#ud-cats-0').click();
  const rowCatDlg = page.getByRole('alertdialog').last();
  await rowCatDlg.locator('summary', { hasText: '종교' }).click();
  await rowCatDlg.getByRole('button', { name: '기독교', exact: true }).click();
  await rowCatDlg.getByRole('button', { name: '확인', exact: true }).click();
  await udDlg.locator('#ud-cats-0.on', { hasText: '기독교' }).waitFor({ timeout: 3000 }).catch(() => fail('DIC-009 ⑩: 뜻 1 카테고리 표시'));
  // 여러 품사·품사별 여러 뜻(DIC-009 ⑤): 새 줄은 앞 줄의 카테고리를 이어받는다
  await udDlg.getByRole('button', { name: '뜻 추가' }).click();
  await udDlg.getByLabel('뜻 2 품사', { exact: true }).selectOption('verb');
  await udDlg.getByLabel('뜻 2', { exact: true }).fill('나라를 세우다, 민족을 이루다');
  if ((await udDlg.locator('#ud-cats-1').innerText()).trim() !== '기독교') fail('DIC-009 ⑩: 새 줄 카테고리 이어받기');
  await page.screenshot({ path: `${OUT}/03c2-udict-row-cats.png` });
  await udDlg.getByRole('button', { name: '저장', exact: true }).click();
  await page.locator('.udict-item', { hasText: '민족(교회)' }).locator('.cat-chip', { hasText: '기독교' }).waitFor();
  await page.locator('.udict-item .ud-sense-view', { hasText: '나라를 세우다, 민족을 이루다' }).locator('.pos-tag', { hasText: '동사' }).waitFor();
  // 다시 열면 한 줄에 쉼표로 넣은 뜻이 그대로 한 줄이다
  await page.locator('.udict-item', { hasText: '민족(교회)' }).click();
  udDlg = page.getByRole('alertdialog');
  if ((await udDlg.locator('#ud-ko-1').inputValue()) !== '나라를 세우다, 민족을 이루다' || await udDlg.locator('#ud-ko-2').count()) fail('DIC-009 ⑩: 쉼표 뜻 줄 유지');
  await udDlg.getByRole('button', { name: '취소', exact: true }).click();
  // 사전 팝업에서 바로 추가(기본 카테고리 = 패키지 카테고리 "역사")
  await page.goto(base + `#/doc/${gid}`);
  await page.locator('.reader .s').first().waitFor();
  pt = await wordAt(0, 'nation');
  await page.mouse.dblclick(pt.x, pt.y);
  await dsheet.locator('.dict-term h2', { hasText: /^nation$/ }).waitFor();
  if (await dsheet.locator('.dict-user').count()) fail('DIC-009: 다른 카테고리 뜻이 표시됨');
  await dsheet.getByRole('button', { name: '내 사전에 뜻 추가' }).click();
  udDlg = page.getByRole('alertdialog');
  if ((await udDlg.locator('#ud-term').inputValue()) !== 'nation') fail('DIC-009: 표제어 기본값');
  // 이미 있는 이 단어의 뜻(기독교 2줄) 아래에 패키지 카테고리(역사)로 새 줄이 열린다
  if ((await udDlg.locator('#ud-cats-2').innerText()).trim() !== '역사') fail('DIC-009 ⑩: 새 줄 기본 카테고리 = 패키지 카테고리');
  await udDlg.locator('#ud-ko-2').fill('국가(역사)');
  await udDlg.getByRole('button', { name: '저장', exact: true }).click();
  await dsheet.locator('.dict-user .dict-user-mean', { hasText: '국가(역사)' }).waitFor();
  if (await dsheet.locator('.dict-user', { hasText: '민족(교회)' }).count()) fail('DIC-009: 카테고리 밖 뜻 표시');
  await page.screenshot({ path: `${OUT}/03e-dict-user.png` });
  await page.keyboard.press('Escape');
  // 문장 번역에 내 사전 뜻을 우선 적용: 번역기에 보내는 원문에서 nation → "국가"(이 패키지 카테고리 역사), 교회 뜻은 쓰지 않음
  await page.locator('.reader .s').nth(0).click();
  await page.locator('.selbar').getByRole('button', { name: '번역' }).click();
  await page.locator('.reader .s-tr .s-tr-src').first().waitFor();
  const trWithDict = await page.locator('.reader .s-tr .s-tr-text').first().textContent();
  if (!trWithDict.includes('국가') || trWithDict.includes('민족') || /\bnation\b/i.test(trWithDict)) fail('DIC-009: 번역에 내 사전 적용 ' + trWithDict);
  if (await page.locator('.reader .s-tr .s-tr-terms').count()) fail('DIC-009: 번역 아래 내 사전 표시');
  await page.locator('.selbar').getByRole('button', { name: '번역' }).click();
  await page.locator('.selbar').getByRole('button', { name: '선택 해제' }).click();
  await page.goto(base + '#/words/dict');
  await page.getByText('단어 1개 / 전체 1개').waitFor();
  if ((await page.locator('.udict-item .udict-group').count()) !== 2) fail('DIC-009 ⑩: 한 단어 카드 안 카테고리별 뜻 묶음');
  const nationUd = await page.evaluate(async () => (await (await import('/src/words/index.js')).listUserDict()).filter((e) => e.term_key === 'nation').map((e) => e.categories.join()).sort());
  if (nationUd.join('|') !== 'p:christianity|p:history') fail('DIC-009 ⑩: 저장 항목 ' + nationUd.join('|'));
  await page.screenshot({ path: `${OUT}/03f-user-dict.png` });
  // 내 사전 표제어 즐겨찾기(☆): 내장 사전 뜻과 함께 단어장에 담기고 ★로 바뀐다 → 다시 누르면 확인 후 뺀다
  await page.getByRole('button', { name: 'nation 즐겨찾기에 추가' }).click();
  await page.getByRole('button', { name: 'nation 즐겨찾기 해제' }).waitFor();
  const favNation = await page.evaluate(async () => (await (await import('/src/words/index.js')).findVocab('nation')));
  if (!favNation || favNation.source !== 'dict' || !favNation.senses.length) fail('DIC-009: 내 사전 즐겨찾기 ' + JSON.stringify(favNation && { source: favNation.source, n: favNation.senses.length }));
  await page.screenshot({ path: `${OUT}/03f2-user-dict-fav.png` });
  await page.getByRole('button', { name: 'nation 즐겨찾기 해제' }).click();
  await page.locator('.dialog').getByRole('button', { name: '즐겨찾기 해제', exact: true }).click();
  await page.getByRole('button', { name: 'nation 즐겨찾기에 추가' }).waitFor();
  if (await page.evaluate(async () => (await (await import('/src/words/index.js')).findVocab('nation')))) fail('DIC-009: 내 사전 즐겨찾기 해제');
  // 5) 검색 실패(E-DIC-002) → 다시 시도 → 결과 없음(E-DIC-001) + 유사 단어 → 이동
  await page.goto(base + '#/register');
  await page.locator('#reg-text').fill('The qwzlt nation was liberti. We thank God, not a god. Then Cephas came.');
  await page.locator('#reg-title').fill('Dict test');
  await page.getByRole('button', { name: '등록', exact: true }).click();
  await page.locator('.reader .s').first().waitFor();
  dictDown = true;
  pt = await wordAt(0, 'qwzlt');
  await page.mouse.dblclick(pt.x, pt.y);
  await dsheet.locator('.err-code', { hasText: 'E-DIC-002' }).first().waitFor();
  await dsheet.getByText('사전 검색에 실패했습니다').first().waitFor();
  dictDown = false;
  await dsheet.getByRole('button', { name: '다시 시도' }).click();
  await dsheet.locator('.err-code', { hasText: 'E-DIC-001' }).first().waitFor();
  await dsheet.getByText('검색 결과가 없습니다').first().waitFor();
  await page.keyboard.press('Escape');
  pt = await wordAt(0, 'liberti');
  await page.mouse.dblclick(pt.x, pt.y);
  await dsheet.locator('.err-code', { hasText: 'E-DIC-001' }).first().waitFor();
  await dsheet.getByText('검색 결과가 없습니다').first().waitFor();
  await dsheet.locator('.dict-problem').getByRole('button', { name: 'liberty' }).waitFor();
  await page.screenshot({ path: `${OUT}/34-dict-notfound.png` });
  await dsheet.locator('.dict-problem').getByRole('button', { name: 'liberty' }).click();
  await dsheet.locator('.dict-term h2', { hasText: 'liberty' }).waitFor();
  await page.keyboard.press('Escape');
  // 대소문자 구분(DIC-002): 문장 가운데 God = 하느님(고유명사), god = 신(일반 명사) + 대문자 후보 칩
  pt = await wordAt(1, 'God');
  await page.mouse.dblclick(pt.x, pt.y);
  await dsheet.locator('.dict-term h2', { hasText: /^God$/ }).waitFor();
  await dsheet.getByText('하느님').first().waitFor();
  await page.keyboard.press('Escape');
  pt = await wordAt(1, 'god');
  await page.mouse.dblclick(pt.x, pt.y);
  await dsheet.locator('.dict-term h2', { hasText: /^god$/ }).waitFor();
  if (await dsheet.getByText('하느님').count()) fail('DIC-002: 소문자 god에 God 뜻');
  await dsheet.locator('.dict-forms').getByRole('button', { name: 'God', exact: true }).waitFor();
  await page.screenshot({ path: `${OUT}/34b-dict-case.png` });
  await page.keyboard.press('Escape');
  // 사전에 없는 고유명사는 원문 형태 그대로(Cephas → cephas로 바꾸지 않음)
  pt = await wordAt(2, 'Cephas');
  await page.mouse.dblclick(pt.x, pt.y);
  await dsheet.locator('.dict-term h2', { hasText: /^Cephas$/ }).waitFor();
  if (await dsheet.getByText('cephas', { exact: true }).count()) fail('DIC-002: 고유명사를 소문자로 검색');
  await page.keyboard.press('Escape');
  // 온라인 결과 캐시(30일): endure 1건 이상 저장
  const cached = await idb((db) => new Promise((res) => { db.transaction('dict_cache').objectStore('dict_cache').getAll().onsuccess = (e) => res(e.target.result.map((x) => x.key)); }));
  if (!cached.includes('freedictionary:endure')) fail('PRF-005: 사전 캐시 ' + JSON.stringify(cached));
  // 직접 등록(ITF-014 ③): 결과 없음 → 뜻·품사·메모
  pt = await wordAt(0, 'qwzlt');
  await page.mouse.dblclick(pt.x, pt.y);
  // 뜻은 내 사전에(즐겨찾기에서 뜻을 받지 않음, v0.41.0), 단어는 즐겨찾기에 함께 등록
  await dsheet.getByRole('button', { name: '내 사전에 직접 등록' }).click();
  await page.locator('#ud-ko-0').fill('시험 단어');
  await page.locator('#ud-note').fill('직접 입력');
  await page.getByRole('alertdialog').getByRole('button', { name: '저장', exact: true }).click();
  await page.getByText('"qwzlt"을(를) 즐겨찾기에 추가했습니다. 뜻은 내 사전에 있어요.').waitFor();

  // ---------- S6 ② 단어장·레이블 ----------
  await page.goto(base + `#/doc/${gid}`);
  await page.locator('.reader .s').first().waitFor();
  // ☆ 등록 → ★, 같은 원형을 다른 문장에서 → 문맥만 추가(레코드 1건)
  pt = await wordAt(0, 'nation');
  await page.mouse.dblclick(pt.x, pt.y);
  await dsheet.getByRole('button', { name: '단어장에 추가' }).click();
  await page.getByText('"nation"을(를) 단어장에 추가했습니다.').waitFor();
  await dsheet.getByRole('button', { name: '단어장에 있음' }).waitFor();
  await page.screenshot({ path: `${OUT}/35-dict-star.png` });
  await page.keyboard.press('Escape');
  pt = await wordAt(1, 'nation');
  await page.mouse.dblclick(pt.x, pt.y);
  await dsheet.getByRole('button', { name: '단어장에 있음' }).click();
  await page.getByRole('dialog', { name: 'nation' }).getByRole('button', { name: '이 문장을 문맥에 추가' }).click();
  await page.getByText('"nation"에 이 문장을 문맥으로 추가했습니다.').waitFor();
  await page.keyboard.press('Escape');
  const nat = await idb((db) => new Promise((res) => { db.transaction('vocabulary').objectStore('vocabulary').index('lemma').getAll('nation').onsuccess = (e) => res(e.target.result); }));
  const natCtx = await idb((db, id) => new Promise((res) => { db.transaction('vocabulary_contexts').objectStore('vocabulary_contexts').index('vocabulary_id').getAll(id).onsuccess = (e) => res(e.target.result); }), nat[0]?.id);
  if (nat.length !== 1 || natCtx.length !== 2 || !natCtx.every((c) => c.sentence_id && c.sentence_snapshot)) fail('WBK-001/004: 재등록 ' + JSON.stringify([nat.length, natCtx.length]));
  // 숙어 등록
  pt = await wordAt(0, 'brought');
  const pf = await wordAt(0, 'forth');
  await page.mouse.move(pt.x, pt.y); await page.mouse.down(); await page.mouse.move(pf.x, pf.y, { steps: 5 }); await page.mouse.up();
  await dsheet.getByRole('button', { name: '단어장에 추가' }).click();
  await page.getByText('"bring forth"을(를) 단어장에 추가했습니다.').waitFor();
  await page.keyboard.press('Escape');
  // 사전 창에서 내 사전에 뜻 추가(기본 카테고리 = 패키지 카테고리) + "문장 번역에 적용" 끄기 → 사전 창 "내 사전" 칸, 저장값 translate false
  pt = await wordAt(1, 'endure');
  await page.mouse.dblclick(pt.x, pt.y);
  await dsheet.getByRole('button', { name: '내 사전에 뜻 추가' }).click();
  udDlg = page.getByRole('alertdialog');
  if (!(await udDlg.locator('#ud-translate').isChecked())) fail('DIC-009 ⑥: 문장 번역에 적용 기본값');
  await udDlg.locator('#ud-ko-0').fill('지속하다(실무)');
  await udDlg.locator('#ud-translate').uncheck();
  await udDlg.getByRole('button', { name: '저장', exact: true }).click();
  await dsheet.locator('.dict-user .dict-user-mean', { hasText: '지속하다(실무)' }).waitFor();
  if (await dsheet.getByRole('button', { name: '뜻 추가', exact: true }).count()) fail('DIC-009: 사전 창에 별도 "뜻 추가" 남음');
  const endureUd = await page.evaluate(async () => (await (await import('/src/words/index.js')).listUserDict()).filter((e) => e.term === 'endure'));
  if (endureUd.length !== 1 || endureUd[0].translate !== false || endureUd[0].categories.join() !== 'p:history') fail('DIC-009 ⑥: 저장값 ' + JSON.stringify(endureUd));
  await dsheet.getByRole('button', { name: '단어장에 추가' }).click();
  await page.getByText('"endure"을(를) 단어장에 추가했습니다.').waitFor();
  await page.screenshot({ path: `${OUT}/35b-dict-mydict.png` });
  await page.keyboard.press('Escape');
  // 0.37.0 "뜻 추가"로 단어장에 넣은 뜻(mine) → 내 사전(카테고리 없음)으로 옮기고 표시만 지운다
  const mig = await page.evaluate(async () => {
    const W = await import('/src/words/index.js'), D = await import('/src/data/index.js');
    const id = 'mig-test';
    await D.transaction([D.STORES.vocabulary], 'readwrite', (tx) => tx.objectStore(D.STORES.vocabulary).put({ id, lemma: 'liberty', display: 'liberty', entry_kind: 'word',
      senses: [{ pos: 'noun', ko: '자유', en: '', examples: [] }, { pos: 'noun', ko: '자유권(실무)', en: '', examples: [], mine: true }], phonetic: '', memo: '', source: 'dict', mastery: 0,
      next_review_at: new Date().toISOString(), created_at: new Date().toISOString(), updated_at: new Date().toISOString() }));
    const n = await W.migrateVocabMeanings();
    const again = await W.migrateVocabMeanings();
    const ud = (await W.listUserDict()).filter((e) => e.term === 'liberty');
    const v = (await W.findVocab('liberty'));
    await W.removeFavorites([id]);
    await W.deleteUserEntries(ud.map((e) => e.id));
    return { n, again, ud: ud.map((e) => ({ m: e.meaning, c: e.categories.length, tr: e.translate })), senses: v.senses.length, mine: v.senses.some((x) => x.mine) };
  });
  if (mig.n !== 1 || mig.again !== 0 || mig.ud.length !== 1 || mig.ud[0].m !== '자유권(실무)' || mig.ud[0].c || !mig.ud[0].tr || mig.senses !== 2 || mig.mine) fail('DIC-009: 0.37.0 뜻 이전 ' + JSON.stringify(mig));
  // 레이블 만들기(색 선택) + 중복 이름 거부
  await afterOverlay();
  await page.goto(base + '#/words');
  await page.getByText('단어 4개 / 전체 4개').waitFor();
  // 즐겨찾기 "단어 추가": 단어를 입력하면 사전 창이 열린다(내 사전 "뜻 추가"와 같은 자리)
  await page.getByRole('button', { name: '단어 추가' }).click();
  await page.locator('#dlg-in').fill('endure');
  await page.getByRole('alertdialog').getByRole('button', { name: '찾기' }).click();
  await dsheet.locator('.dict-term h2', { hasText: /^endure$/ }).waitFor();
  await dsheet.getByRole('button', { name: '단어장에 있음' }).waitFor();
  await page.keyboard.press('Escape');
  await page.getByText('단어 4개 / 전체 4개').waitFor();
  await page.getByRole('link', { name: '레이블', exact: true }).click();
  for (const [name, i] of [['Gettysburg', 3], ['verbs', 6]]) {
    await page.getByRole('button', { name: '새 레이블' }).click();
    await page.locator('#lb-name').fill(name);
    await page.getByRole('radio', { name: `색 ${i}` }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: '저장' }).click();
    await page.getByText(name, { exact: true }).waitFor();
  }
  await page.getByRole('button', { name: '새 레이블' }).click();
  await page.locator('#lb-name').fill('VERBS');
  await page.getByRole('alertdialog').getByRole('button', { name: '저장' }).click();
  await page.getByText('"VERBS" 레이블이 이미 있어요.').waitFor();
  // 일괄 지정(전체 → Gettysburg)
  await page.goto(base + '#/words');
  await page.getByRole('button', { name: '선택', exact: true }).click();
  await page.getByRole('button', { name: '모두 선택' }).click();
  await page.locator('.vocab-selbar').getByRole('button', { name: '레이블 지정' }).click();
  await page.getByRole('checkbox', { name: /Gettysburg/ }).click();
  await page.locator('[role=checkbox][aria-checked="true"]', { hasText: 'Gettysburg' }).waitFor();
  await page.getByRole('dialog').getByRole('button', { name: '완료' }).click();
  await page.getByRole('button', { name: '취소', exact: true }).click();
  // 상세: 레이블 추가, 뜻·메모 수정(자동 저장), 원문 위치 이동
  await page.locator('.vocab-item', { hasText: 'endure' }).click();
  await page.getByRole('button', { name: '레이블 지정' }).click();
  await page.getByRole('checkbox', { name: /verbs/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: '완료' }).click();
  await page.locator('.label-chip', { hasText: 'verbs' }).waitFor();
  // 뜻은 보기 전용(편집 칸 없음) → "다른 카테고리용 뜻 추가"(이미 실무 뜻이 내 사전에 있음) → 내 사전 편집기에 새 줄
  if (await page.locator('.word-detail #ws-ko-0, .word-detail .sense-edit').count()) fail('WBK-003: 즐겨찾기 상세에 뜻 편집 칸이 남음');
  await page.locator('.word-detail .dict-user .dict-user-mean', { hasText: '지속하다(실무)' }).waitFor();
  await page.getByRole('button', { name: '다른 카테고리용 뜻 추가' }).click();
  udDlg = page.getByRole('alertdialog');
  await udDlg.locator('#ud-ko-1').fill('견디다, 오래가다');
  await udDlg.getByRole('button', { name: '저장', exact: true }).click();
  await page.locator('.word-detail .dict-user .dict-user-mean', { hasText: '견디다, 오래가다' }).waitFor();
  await page.locator('#wd-memo').fill('long endure = 오래 지속되다');
  await page.getByText(/자동 저장됨/).waitFor();
  await page.screenshot({ path: `${OUT}/36-word-detail.png` });
  await page.getByRole('link', { name: '원문 위치로' }).click();
  await page.locator('.reader .s.flash', { hasText: 'long endure' }).waitFor();
  // 필터: 두 레이블 모두/하나라도, 정렬
  await page.goto(base + '#/words');
  await page.locator('.label-filter', { hasText: 'Gettysburg' }).click();
  await page.locator('.label-filter', { hasText: 'verbs' }).click();
  await page.getByRole('radio', { name: '모두 포함' }).click();
  await page.getByText('단어 1개 / 전체 4개').waitFor();
  await page.getByRole('radio', { name: '하나라도 포함' }).click();
  await page.getByText('단어 4개 / 전체 4개').waitFor();
  await page.getByLabel('정렬').selectOption('alpha');
  const order = await page.locator('.vocab-head strong').allInnerTexts();
  if (order.join(',') !== 'bring forth,endure,nation,qwzlt') fail('WBK-009: 알파벳 정렬 ' + order);
  // 목록에서 누르기 전에 여러 뜻이 보인다(내 사전 뜻 먼저, 품사별)
  const endureMean = await page.locator('.vocab-item', { hasText: 'endure' }).locator('.vocab-mean').innerText();
  // 품사 묶음마다 한 줄, 품사 없는 뜻은 "기타" 표시
  const endureLines = endureMean.split('\n').map((x) => x.trim()).filter(Boolean);
  if (endureLines[0] !== '기타견디다, 오래가다' || !endureLines.some((x) => x.includes('지속하다(실무)')) || endureLines.length < 3) fail('WBK-003: 목록 뜻 표시 ' + endureMean);
  await page.screenshot({ path: `${OUT}/37-words.png` });
  // 단어 상세: 사전 뜻의 품사 태그를 눌러 품사를 직접 정한다(v0.47.0)
  await page.locator('.vocab-item', { hasText: 'nation' }).click();
  await page.locator('.wd-dict-senses .pos-btn').first().click();
  await page.locator('.sheet').getByRole('button', { name: '부사', exact: true }).click();
  await page.getByText('품사를 부사(으)로 정했어요.').waitFor();
  await page.screenshot({ path: `${OUT}/37b-word-pos.png` });
  const natPos = await page.evaluate(async () => (await (await import('/src/words/index.js')).findVocab('nation')).senses[0].pos);
  if (natPos !== 'adverb') fail('v0.47.0: 사전 뜻 품사 지정 ' + natPos);
  await page.goto(base + '#/words');
  await page.getByLabel('정렬').selectOption('alpha');
  // 레이블 삭제: 연결 단어 수 확인, 단어 유지
  await page.goto(base + '#/words/labels');
  await page.getByRole('button', { name: 'Gettysburg 레이블 삭제' }).click();
  await page.getByText('연결된 단어 4개에서').waitFor();
  await page.getByRole('alertdialog').getByRole('button', { name: '삭제' }).click();
  await page.getByText('"Gettysburg" 레이블을 삭제했습니다.').waitFor();
  const maps = await idb((db) => new Promise((res) => { db.transaction('vocabulary_label_map').objectStore('vocabulary_label_map').getAll().onsuccess = (e) => res(e.target.result.length); }));
  if (maps !== 1) fail('WBK-007: 연결 정보 ' + maps);
  // 즐겨찾기 해제(상세 ★)
  await afterOverlay();
  await page.goto(base + '#/words');
  await page.locator('.label-filter', { hasText: 'verbs' }).click();
  await page.getByText('단어 4개 / 전체 4개').waitFor();
  await page.locator('.vocab-item', { hasText: 'qwzlt' }).click();
  await page.getByRole('button', { name: '단어장에 있음' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '즐겨찾기 해제' }).click();
  await page.getByText('단어 3개 / 전체 3개').waitFor();

  // ---------- S6 ③ 단어 학습(WQZ) ----------
  await page.getByRole('link', { name: '단어 학습' }).click();
  await page.locator('.label-filter', { hasText: 'verbs' }).click();
  await page.getByText('조건에 맞는 단어 1개 중 1개를 냅니다.').waitFor(); // WQZ-002
  await page.locator('.label-filter', { hasText: 'verbs' }).click();
  await page.getByText('조건에 맞는 단어 3개 중 3개를 냅니다.').waitFor();
  await page.getByRole('radio', { name: '등록순' }).click();
  await page.locator('#wq-retry').selectOption('1');
  await page.screenshot({ path: `${OUT}/38-wqz-setup.png`, fullPage: true });
  await page.getByRole('button', { name: '학습 시작' }).click();
  await page.getByText('문항 1 / 3').waitFor();
  await page.screenshot({ path: `${OUT}/39-wqz-question.png` });
  // 1번: 오답 → 정답으로 인정, 2·3번: 오답 → 말미 재출제(1회) → 다시 오답
  for (let i = 0; i < 5; i++) {
    if (await page.locator('.wq-choice').count()) await page.locator('.wq-choice:not(.ok)').first().click();
    else { await page.locator('#wq-input').fill('zzz'); await page.keyboard.press('Enter'); }
    await page.locator('.quiz-feedback.is-bad').waitFor();
    if (i === 0) { await page.getByRole('button', { name: '정답으로 인정' }).click(); await page.getByText('정답(인정)').waitFor(); }
    if (i === 3) await page.getByText('다시 풀기 1 / 2').waitFor();
    await page.locator('.quiz-feedback .btn.primary').click();
  }
  await page.getByText('3문제 중 1개 정답').waitFor(); // WQZ-009
  await page.screenshot({ path: `${OUT}/40-wqz-result.png`, fullPage: true });
  const wres = await idb((db) => new Promise((res) => { db.transaction('word_quiz_results').objectStore('word_quiz_results').getAll().onsuccess = (e) => res(e.target.result); }));
  if (wres.length !== 5 || wres.filter((r) => r.round === 1).length !== 2 || wres.filter((r) => r.accepted && r.is_correct).length !== 1
    || !wres.every((r) => r.vocabulary_id && r.quiz_type && typeof r.response_ms === 'number' && r.created_at)) fail('WQZ-011: 결과 저장 ' + JSON.stringify(wres));
  await page.getByRole('button', { name: '오답만 다시 학습 (2)' }).click(); // WQZ-010 ②
  await page.getByText('문항 1 / 2').waitFor();
  await page.getByRole('button', { name: '학습 종료' }).click();
  await page.locator('select[aria-label="범위"]').selectOption('period');
  await page.locator('#wq-from').fill('2099-01-01');
  await page.locator('#wq-from').dispatchEvent('change');
  await page.getByText('조건에 맞는 단어가 없습니다', { exact: false }).first().waitFor(); // WQZ-001 ②
  // 퀴즈 콘텐츠 ②뜻·③단어 맞히기(CNT-016)
  await page.goto(base + `#/pkg/${pkgId}/edit`);
  await page.getByRole('button', { name: '새 콘텐츠' }).click();
  await dialog.getByRole('button', { name: /^퀴즈/ }).click();
  await page.locator('#ed-name').fill('단어 퀴즈');
  const wqId = await page.evaluate(() => location.hash.split('/')[2]);
  await page.getByRole('button', { name: '자동 생성' }).click();
  await page.getByRole('button', { name: '✓ 빈칸 채우기' }).click();
  await page.getByRole('button', { name: '뜻 맞히기', exact: true }).click();
  await page.getByRole('button', { name: '단어 맞히기', exact: true }).click();
  await page.getByText('뜻이 있는 단어 3개에서 냅니다.', { exact: false }).waitFor();
  // 단어 출처: 이 패키지 본문(단어장에 없는 본문 단어도 출제)
  await page.getByRole('radio', { name: '이 패키지 본문' }).click();
  const pkgWordTxt = await page.getByText(/^본문에서 뜻이 있는 단어 \d+개/).textContent({ timeout: 20000 });
  if (!(Number(pkgWordTxt.match(/(\d+)개/)[1]) > 3)) fail('CNT-016: 패키지 본문 단어 ' + pkgWordTxt);
  await page.getByRole('radio', { name: '단어장' }).click();
  await page.getByText('뜻이 있는 단어 3개에서 냅니다.', { exact: false }).waitFor();
  await page.locator('#qg-count').fill('4');
  await page.locator('#qg-count').dispatchEvent('change');
  await page.getByRole('button', { name: '4문항 생성' }).click();
  await page.locator('.gen-item').nth(3).waitFor();
  await page.getByRole('button', { name: '문항 4개 추가' }).click();
  await page.locator('.savebar').getByRole('button', { name: '저장' }).click();
  await page.getByText('완료', { exact: true }).first().waitFor();
  const wItems = (await quizRows(wqId)).filter((r) => !r.step_id);
  if (wItems.length !== 4 || !wItems.every((r) => r.vocabulary_id && r.payload_json.term)) fail('CNT-016 ②③: 단어 문항 저장 ' + JSON.stringify(wItems.map((r) => r.quiz_type)));
  await page.goto(base + `#/quiz/${wqId}/restart`);
  for (let i = 0; i < wItems.length; i++) {
    const q = wItems[i];
    await page.getByText(`문항 ${i + 1} / 4`).waitFor();
    if (q.payload_json.format === 'choice') await page.locator('.wq-choice', { hasText: q.answer }).click();
    else if (q.payload_json.senses?.length) {
      // 서술형 뜻: 품사를 고르고 뜻을 쓴다(품사 일치 + 유사도 90%). 먼저 품사 없이 내면 안내만.
      await page.locator('#quiz-word').fill(q.payload_json.senses[0].meanings[0]);
      await page.keyboard.press('Enter');
      await page.getByText('품사를 먼저 골라 주세요').waitFor();
      await page.locator(`.pos-pick button[data-pos="${q.payload_json.senses[0].pos}"]`).click();
      await page.locator('#quiz-word').press('Enter');
      await page.getByText('품사 맞음', { exact: false }).waitFor();
    } else { await page.locator('#quiz-word').fill(q.quiz_type === 'word' ? q.payload_json.term.toUpperCase() : q.answer); await page.keyboard.press('Enter'); }
    await page.getByText('정답이에요').waitFor();
    if (i === 0) await page.screenshot({ path: `${OUT}/41-quiz-word.png` });
    await page.locator('.quiz-feedback').getByRole('button', { name: i < 3 ? /다음 문항/ : /결과 보기/ }).click();
  }
  await page.getByText('4문항 중 4문항 정답').waitFor();

  // ---------- S7 MP3-001 ②: 기기 내 음성 없이 MP3 → 모델 내려받기 안내 ----------
  await page.goto(base + `#/doc/${gid}`);
  await page.locator('.reader .s').first().click();
  await page.locator('.selbar').getByRole('button', { name: '더보기' }).click();
  await page.locator('.sel-menu').getByRole('menuitem', { name: 'MP3 만들기' }).click();
  await page.getByRole('alertdialog').getByText('기기 내 음성이 필요합니다').waitFor();
  await page.screenshot({ path: `${OUT}/58-mp3-need-model.png` });
  await page.getByRole('alertdialog').getByRole('button', { name: '취소' }).click();

  // ---------- 음성 목록(SRS-VCE-001~005): 억양 구분 없이 영어 음성 전체 + 설명, 미리 듣기 1회 ----------
  await page.goto(base + '#/settings');
  const vlist = page.locator('.voice-list');
  const vItem = (name) => vlist.locator('.voice-item').filter({ hasText: name });
  await vItem('Sonia').getByText('영국 억양 · 온라인 · 자연스러운 음성').waitFor();
  await vItem('English India').getByText('인도 억양 · 오프라인').waitFor();
  await vItem('Test US').getByText('미국 억양 · 오프라인').waitFor();
  if (await vItem('français').count()) fail('VCE-004: 영어가 아닌 음성이 목록에 있음');
  await vlist.getByRole('radio', { name: /기본 음성\(자동\)/ }).and(page.locator('[aria-checked="true"]')).waitFor();
  await page.evaluate(() => { window.__spoken = []; window.__ttsDelay = 5000; });
  const soniaPv = vItem('Sonia').locator('[data-preview]');
  await soniaPv.click();
  await vItem('Sonia').locator('[data-preview][aria-pressed="true"]').waitFor();
  await soniaPv.click(); // 읽는 중에 다시 누르면 멈춤(다시 쌓이지 않음)
  await vItem('Sonia').locator('[data-preview][aria-pressed="false"]').waitFor();
  if ((await page.evaluate(() => window.__spoken.length)) !== 1) fail('VCE-005: 미리 듣기 한 번 누름 = 한 번 읽기 ' + await page.evaluate(() => window.__spoken.length));
  await page.evaluate(() => { window.__ttsDelay = 0; });
  await vItem('Sonia').getByRole('radio').click();
  await vItem('Sonia').locator('[aria-checked="true"]').waitFor();
  const vs = await page.evaluate(async () => { const d = await import('./src/data/index.js'); return ['voice.provider', 'voice.voiceName', 'voice.locale'].map((k) => d.getSetting(k)); });
  if (vs.join() !== 'webspeech,v2,en-GB') fail('VCE-006: 음성 선택 저장 ' + vs.join());
  await vlist.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${OUT}/42a-voice-list.png` });
  await vlist.getByRole('radio', { name: /기본 음성\(자동\)/ }).click();
  await vlist.getByRole('radio', { name: /기본 음성\(자동\)/ }).and(page.locator('[aria-checked="true"]')).waitFor();

  // ---------- S7 ① 기기 내 TTS(SRS-ITF-001/016, AUD-005, MP3-005/006) ----------
  const ljRow = page.locator('[data-model="piper-en_US-ljspeech-medium"]');
  await ljRow.waitFor();
  // 해시 불일치 → 폐기·안내(ITF-016 ③)
  await page.evaluate(() => { window.__hfCorrupt = true; });
  await ljRow.getByRole('button', { name: '내려받기' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '내려받기' }).click();
  await page.getByText('원본과 달라 삭제했습니다').waitFor({ timeout: 60000 });
  if ((await idb((db) => new Promise((res) => { db.transaction('voice_models').objectStore('voice_models').count().onsuccess = (e) => res(e.target.result); }))) !== 0) fail('ITF-016 ③: 해시 불일치 모델이 기록됨');
  await page.evaluate(() => { window.__hfCorrupt = false; });
  await ljRow.getByRole('button', { name: '내려받기' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '내려받기' }).click();
  await ljRow.getByRole('progressbar').waitFor();
  await page.screenshot({ path: `${OUT}/42-voice-model-progress.png` });
  await ljRow.getByText('설치됨').waitFor({ timeout: 120000 });
  await vItem('LJSpeech').locator('[aria-checked="true"]').waitFor(); // 받은 음성이 바로 선택됨
  await vItem('LJSpeech').getByText('여성 · 미국 억양 · 오프라인').waitFor();
  await page.getByText('기기 내 음성 모델 사용 용량: 61MB').waitFor();
  await ljRow.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${OUT}/43-voice-models.png` });
  const vm = await idb((db) => new Promise((res) => { db.transaction('voice_models').objectStore('voice_models').getAll().onsuccess = (e) => res(e.target.result); }));
  if (vm.length !== 1 || vm[0].sha256 !== TTS_MODEL.files[0].sha256 || !vm[0].license || !vm[0].opfs_path) fail('ITF-016: voice_models 레코드 ' + JSON.stringify(vm));

  // 뷰어 재생: 합성 중 외부 요청 0건(ITF-001 ②), 일시정지 위치에서 재개(AUD-005)
  await page.goto(base + `#/doc/${gid}`);
  await page.locator('.reader .s').first().waitFor();
  external.length = 0;
  await page.evaluate(() => { window.__audios = []; });
  await page.locator('.playbtn').click();
  await page.waitForFunction(() => window.__audios[0]?.currentTime > 0.8, null, { timeout: 30000 });
  await page.locator('.playbtn').click(); // 일시정지
  const pausedAt = await page.evaluate(() => window.__audios[0].currentTime);
  await page.waitForTimeout(400);
  await page.locator('.playbtn').click(); // 재개
  const resumed = await page.evaluate(() => ({ t: window.__audios[0].currentTime, paused: window.__audios[0].paused, n: window.__audios.length }));
  if (resumed.paused || resumed.n !== 1 || Math.abs(resumed.t - pausedAt) > 0.1) fail('AUD-005: 재개 위치 ' + JSON.stringify({ pausedAt, resumed }));
  await page.screenshot({ path: `${OUT}/44-viewer-device-tts.png` });
  await page.locator('[aria-label="정지"]').click();
  if (external.length) fail('ITF-001 ②: 합성 중 외부 요청 ' + external.join(','));
  const audioRecs = await idb((db) => new Promise((res) => { db.transaction('audio').objectStore('audio').getAll().onsuccess = (e) => res(e.target.result); }));
  const ar = audioRecs[0];
  if (!ar || !ar.sentence_id || ar.provider !== 'piper' || ar.voice !== TTS_MODEL.id || ar.locale !== 'en-US' || !ar.rate || !ar.text_hash || !ar.opfs_path?.startsWith('audio/') || !(ar.duration_ms > 0) || !ar.created_at) fail('MP3-005: Audio 레코드 ' + JSON.stringify(ar));
  // 네트워크 차단 상태 합성(ITF-016 ④)과 캐시 재사용(MP3-006): 같은 문장은 합성 횟수가 늘지 않는다.
  await page.context().setOffline(true);
  const off = await page.evaluate(async () => {
    const a = await import('./src/audio/index.js');
    const p = a.piperProvider;
    const t0 = performance.now();
    const blob = await p.synthesize('We are met on a great battle-field of that war, and we will remember it for many years to come.', { locale: 'en-US', rate: 1, volume: 1 });
    const ms = performance.now() - t0;
    const n = p.stats.synthCount;
    await p.synthesize('We are met on a great battle-field of that war, and we will remember it for many years to come.', { locale: 'en-US', rate: 1, volume: 1 });
    return { size: blob.size, ms, again: p.stats.synthCount - n };
  });
  await page.context().setOffline(false);
  if (!(off.size > 44) || off.again !== 0) fail('ITF-016 ④/MP3-006: ' + JSON.stringify(off));
  console.log('기기 내 TTS 20단어 합성(PC, 모델 적재 후) ms:', Math.round(off.ms));

  // ---------- S7 MP3(SRS-MP3-001~006) ----------
  await page.goto(base + `#/doc/${gid}`);
  await page.locator('.reader .s').first().waitFor();
  const nSent = await page.locator('.reader .s').count();
  const openDocMp3 = async () => {
    await page.getByRole('button', { name: '더보기' }).click();
    await page.getByRole('button', { name: '문서 전체 MP3 만들기' }).click();
    return page.getByRole('alertdialog').filter({ hasText: 'MP3 만들기' });
  };
  const mp3Ready = page.getByRole('dialog').filter({ hasText: 'MP3를 만들었습니다' });
  const saveMp3 = async () => {
    await mp3Ready.waitFor({ timeout: 180000 });
    const [d] = await Promise.all([page.waitForEvent('download'), mp3Ready.getByRole('button', { name: '다운로드' }).click()]);
    const path = `${OUT}/files/${d.suggestedFilename()}`;
    await d.saveAs(path);
    await mp3Ready.getByRole('button', { name: '닫기' }).click();
    return path;
  };
  // 하나로 합치기(MP3-003): 무음 500ms, 반복 2회
  let mdlg = await openDocMp3();
  // 예상 소요 시간(새로 만들 문장 수, 첫 실행은 기기 성능 안내)
  await mdlg.getByText(new RegExp(`^예상 소요 시간 약 .+\\(새로 만들 음성 ${nSent}문장\\)\\. 처음 만들 때는`)).waitFor();
  await mdlg.getByRole('radio', { name: '하나로 합치기' }).click();
  await mdlg.locator('#mp3-gap').fill('500');
  await mdlg.locator('#mp3-rep').fill('2');
  await page.screenshot({ path: `${OUT}/59-mp3-options.png` });
  const tMerge = Date.now();
  await mdlg.getByRole('button', { name: '만들기' }).click();
  await page.getByRole('progressbar').first().waitFor().catch(() => {});
  await page.getByText(/^음성 만드는 중 \d+\/\d+문장 \(\d+%\) · (남은 시간 약 .+|곧 끝납니다)$/).first().waitFor().catch(() => {});
  await page.screenshot({ path: `${OUT}/60-mp3-progress.png` });
  await mp3Ready.waitFor({ timeout: 180000 });
  const cpsSaved = await page.evaluate(async () => (await import('/src/data/index.js')).getSetting('voice.mp3CharsPerSec'));
  if (!(cpsSaved > 0)) fail('MP3 예상 시간: 합성 속도 실측 저장 안 됨 ' + cpsSaved);
  console.log('MP3 범위(문장', nSent, '× 2회) 생성 ms:', Date.now() - tMerge, '실측 합성 속도(자/초):', cpsSaved);
  await page.screenshot({ path: `${OUT}/61-mp3-ready.png` });
  const mergedPath = await saveMp3();
  if (!/_0001-00\d\d_LJSpeech\.mp3$/.test(mergedPath)) fail('MP3-003: 파일 이름 ' + mergedPath);
  const probe = (f) => {
    const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,sample_rate,channels,bit_rate:format=duration', '-of', 'json', f], { encoding: 'utf8' });
    if (r.error) return null; // ffprobe가 없으면 규격 확인을 건너뛴다.
    const j = JSON.parse(r.stdout);
    const dec = spawnSync('ffmpeg', ['-v', 'error', '-i', f, '-f', 'null', '-'], { encoding: 'utf8' });
    return { ...j.streams[0], duration: Number(j.format.duration), decodeErr: dec.status !== 0 || dec.stderr.trim() };
  };
  const mi = probe(mergedPath);
  if (mi && (mi.codec_name !== 'mp3' || Number(mi.sample_rate) < 22050 || mi.channels !== 1 || Number(mi.bit_rate) < 48000 || mi.decodeErr)) fail('MP3-001 ①: 규격 ' + JSON.stringify(mi));
  const mp3Recs = await idb((db) => new Promise((res) => { db.transaction('audio').objectStore('audio').getAll().onsuccess = (e) => res(e.target.result.filter((r) => r.format === 'mp3')); }));
  const sentRecs = mp3Recs.filter((r) => r.sentence_id && r.document_id === gid);
  const rangeRec = mp3Recs.find((r) => r.sentence_ids?.length === nSent);
  if (sentRecs.length !== nSent || !rangeRec) fail('MP3-005: MP3 레코드 ' + JSON.stringify({ n: sentRecs.length, range: !!rangeRec }));
  const expectMs = sentRecs.reduce((s, r) => s + r.duration_ms, 0) * 2 + 500 * (nSent * 2 - 1);
  if (Math.abs(rangeRec.duration_ms - expectMs) > expectMs * 0.01) fail('MP3-003 ①: 길이 ' + JSON.stringify({ got: rangeRec.duration_ms, expectMs }));
  if (mi && Math.abs(mi.duration * 1000 - expectMs) > expectMs * 0.01) fail('MP3-003 ①: 파일 길이 ' + JSON.stringify({ probe: mi.duration, expectMs }));
  for (const r of [rangeRec, sentRecs[0]]) {
    if (!r.document_id || r.provider !== 'piper' || r.voice !== TTS_MODEL.id || r.locale !== 'en-US' || !r.rate || !r.text_hash || !(r.duration_ms > 0) || !r.created_at || !r.opfs_path?.startsWith('audio/')) fail('MP3-005 ①: ' + JSON.stringify(r));
    const exists = await page.evaluate(async (p) => { try { const [d, n] = p.split('/'); const root = await navigator.storage.getDirectory(); return (await (await (await root.getDirectoryHandle(d)).getFileHandle(n)).getFile()).size > 0; } catch { return false; } }, r.opfs_path);
    if (!exists) fail('MP3-005 ②: 파일 없음 ' + r.opfs_path);
  }
  // 문장별 파일(MP3-002): ZIP, 파일 이름 규칙
  mdlg = await openDocMp3();
  await mdlg.getByText('모든 문장의 음성이 이미 있어 곧 끝납니다.').waitFor();
  await mdlg.getByRole('radio', { name: '문장별 파일' }).click();
  await mdlg.getByRole('button', { name: '만들기' }).click();
  const zipPath = await saveMp3();
  const mz = await openZipBlob(new Blob([readFileSync(zipPath)]));
  if (!zipPath.endsWith('.zip') || mz.names.length !== nSent || !/^The Gettysburg Address_0001_LJSpeech\.mp3$/.test(mz.names[0])) fail('MP3-002: ZIP ' + JSON.stringify(mz.names.slice(0, 3)));
  // 단일 문장(MP3-002 ①) + 캐시 재사용(MP3-006): 새 레코드 없음
  const recCount = async () => idb((db) => new Promise((res) => { db.transaction('audio').objectStore('audio').count().onsuccess = (e) => res(e.target.result); }));
  const mp3Before = await recCount();
  await page.keyboard.press('Escape');
  await page.locator('.reader .s').nth(1).click();
  await page.locator('.selbar .sel-count', { hasText: /^1$/ }).waitFor();
  await page.locator('.selbar').getByRole('button', { name: '더보기' }).click();
  await page.locator('.sel-menu').getByRole('menuitem', { name: 'MP3 만들기' }).click();
  await page.getByRole('alertdialog').filter({ hasText: 'MP3 만들기' }).getByRole('button', { name: '만들기' }).click();
  const onePath = await saveMp3();
  if (!onePath.endsWith('/The Gettysburg Address_0002_LJSpeech.mp3')) fail('MP3-002 ②: 이름 ' + onePath);
  if ((await recCount()) !== mp3Before) fail('MP3-006: 같은 조건에서 새 레코드');
  const oi = probe(onePath);
  if (oi && (Number(oi.sample_rate) < 22050 || oi.decodeErr)) fail('MP3-001 ①: 단일 ' + JSON.stringify(oi));
  console.log('MP3: 범위', rangeRec.duration_ms, 'ms, ZIP', mz.names.length, '개');

  // ---------- S7 음성 파일 관리(SRS-MP3-007, SEC-009 음성 캐시, TXT-011 ③) ----------
  const audioAll = () => idb((db) => new Promise((res) => { db.transaction('audio').objectStore('audio').getAll().onsuccess = (e) => res(e.target.result); }));
  const opfsAudio = () => page.evaluate(async () => {
    const out = {};
    try { for await (const [n, hd] of (await (await navigator.storage.getDirectory()).getDirectoryHandle('audio')).entries()) out[`audio/${n}`] = (await hd.getFile()).size; } catch { /* 없음 */ }
    return out;
  });
  const metaIds = () => idb((db) => new Promise((res) => { db.transaction('file_meta').objectStore('file_meta').getAllKeys().onsuccess = (e) => res(e.target.result); }));
  const sizeLabel = (n) => (n < 1048576 ? `${Math.max(n ? 1 : 0, Math.round(n / 1024))}KB` : `${(n / 1048576).toFixed(1)}MB`);
  let arecs = await audioAll();
  let afiles = await opfsAudio();
  // 용량 합계 정확(MP3-007 ②): 표시 = 레코드 size 합 = OPFS 실제 파일 크기 합
  const recSum = arecs.reduce((s, r) => s + r.size, 0);
  const fileSum = arecs.reduce((s, r) => s + (afiles[r.opfs_path] ?? -1e9), 0);
  if (recSum !== fileSum) fail('MP3-007 ②: 레코드·파일 크기 불일치 ' + JSON.stringify({ recSum, fileSum }));
  await page.goto(base + '#/settings');
  await page.locator('#audio-usage').filter({ hasText: `저장된 음성 ${arecs.length}개 · ${sizeLabel(recSum)}` }).waitFor();
  // 문장 2 원문 수정(TXT-011 ③): 그 문장의 음성과 문장 2를 포함한 범위 MP3가 "오래된 음성"
  const docSents = await idb((db, id) => new Promise((res) => { db.transaction('sentences').objectStore('sentences').index('document_id').getAll(id).onsuccess = (e) => res(e.target.result.filter((s) => !s.deleted_at && !s.merged_into).sort((a, b) => a.order_no - b.order_no)); }), gid);
  const s2 = docSents[1];
  const putSentence = (s) => idb((db, row) => new Promise((res) => { const tx = db.transaction('sentences', 'readwrite'); tx.objectStore('sentences').put(row); tx.oncomplete = res; }), s);
  await putSentence({ ...s2, text: s2.text + ' Edited.' });
  const staleIds = arecs.filter((r) => r.sentence_id === s2.id || r.sentence_ids?.includes(s2.id)).map((r) => r.id);
  if (staleIds.length < 2) fail('TXT-011 ③: 준비 — 문장 2 음성 ' + staleIds.length);
  await page.locator('a[href="#/settings/audio"]').click();
  await page.locator('#audio-total').filter({ hasText: `저장된 음성 ${arecs.length}개 · ${sizeLabel(recSum)}` }).waitFor();
  const staleSize = arecs.filter((r) => staleIds.includes(r.id)).reduce((s, r) => s + r.size, 0);
  await page.locator('#audio-stale').filter({ hasText: `오래된 음성 ${staleIds.length}개 · ${sizeLabel(staleSize)}` }).waitFor();
  await page.locator('.audio-group summary').first().click();
  await page.screenshot({ path: `${OUT}/62-audio-manage.png`, fullPage: true });
  await page.getByRole('button', { name: '오래된 음성 삭제' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '삭제' }).click();
  await page.getByText(`음성 ${staleIds.length}개(${sizeLabel(staleSize)})를 삭제했어요.`).waitFor();
  await putSentence(s2); // 원문 복구(이후 시험용)
  // 삭제 후 파일·레코드 모두 제거(MP3-007 ①, SEC-009 ①)
  const gone = arecs.filter((r) => staleIds.includes(r.id));
  arecs = await audioAll(); afiles = await opfsAudio();
  let metas = await metaIds();
  for (const r of gone) if (arecs.some((x) => x.id === r.id) || afiles[r.opfs_path] != null || metas.includes(r.file_id)) fail('MP3-007 ①: 오래된 음성 남음 ' + r.id);
  // 개별 선택 삭제
  for (const sm of await page.locator('.audio-group summary').all()) await sm.click();
  const pick = arecs[0];
  await page.locator(`.audio-item input[value="${pick.id}"]`).check();
  await page.locator('.selbar').filter({ hasText: `1개 선택 · ${sizeLabel(pick.size)}` }).waitFor();
  await page.screenshot({ path: `${OUT}/63-audio-select.png` });
  await page.getByRole('button', { name: '선택 삭제' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '삭제' }).click();
  await page.getByText(`음성 1개(${sizeLabel(pick.size)})를 삭제했어요.`).waitFor();
  arecs = await audioAll(); afiles = await opfsAudio(); metas = await metaIds();
  if (arecs.some((x) => x.id === pick.id) || afiles[pick.opfs_path] != null || metas.includes(pick.file_id)) fail('MP3-007 ①: 선택 삭제 남음');
  await page.locator('#audio-total').filter({ hasText: `저장된 음성 ${arecs.length}개 · ${sizeLabel(arecs.reduce((s, r) => s + r.size, 0))}` }).waitFor();
  // 전체 삭제 → 레코드·파일 0
  await page.getByRole('button', { name: '전체 삭제' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '삭제' }).click();
  await page.getByRole('heading', { name: '저장된 음성이 없어요' }).waitFor();
  await page.screenshot({ path: `${OUT}/64-audio-empty.png` });
  if ((await audioAll()).length || Object.keys(await opfsAudio()).length) fail('MP3-007 ①: 전체 삭제 후 남음');
  // 다음 재생 시 재생성(MP3-007 ③): 같은 문장 합성 → 합성 횟수 증가, 새 레코드
  const regen = await page.evaluate(async (s) => {
    const a = await import('./src/audio/index.js');
    const n = a.piperProvider.stats.synthCount;
    const blob = await a.piperProvider.synthesize(s.text, { locale: 'en-US', rate: 1, volume: 1, sentenceId: s.id });
    return { size: blob.size, synth: a.piperProvider.stats.synthCount - n };
  }, { id: s2.id, text: s2.text });
  const regenRecs = await audioAll();
  if (regen.synth !== 1 || regenRecs.length !== 1 || regenRecs[0].sentence_id !== s2.id) fail('MP3-007 ③: 재생성 ' + JSON.stringify({ regen, n: regenRecs.length }));
  console.log('음성 관리: 오래된', staleIds.length, '개 삭제, 재생성', regen.size, 'B');

  // ---------- S7 ② 기기 내 STT(SRS-ITF-006/007/011/016) ----------
  await page.goto(base + '#/settings');
  const msRow = page.locator('[data-model="moonshine-tiny-en-q8"]');
  await msRow.getByRole('button', { name: '내려받기' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '내려받기' }).click();
  await msRow.getByText('설치됨').waitFor({ timeout: 120000 });
  await page.getByRole('radio', { name: '기기 내 인식' }).and(page.locator('[aria-checked="true"]')).waitFor();
  await page.getByRole('radio', { name: '기기 내 인식' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${OUT}/45-settings-device-stt.png` });
  // 기기 내 TTS로 만든 음성(22.05kHz WAV)을 오프라인에서 인식 → 원문과 비교. 가짜 마이크 녹음(webm)도 디코딩·인식이 끝나야 한다.
  external.length = 0;
  await page.context().setOffline(true);
  const sttRes = await page.evaluate(async () => {
    const a = await import('./src/audio/index.js');
    const text = 'Thank you very much for your kind help.';
    const wav = await a.piperProvider.synthesize(text, { locale: 'en-US', rate: 1, volume: 1 });
    const t0 = performance.now();
    const r = await a.deviceSTT.recognize(wav);
    const ms = performance.now() - t0;
    const t1 = performance.now();
    const again = await a.deviceSTT.recognize(wav); // 같은 녹음으로 다시 인식(ITF-011 ②)
    const msWarm = performance.now() - t1;
    const rec = a.createRecorder();
    await rec.start({});
    await new Promise((res) => setTimeout(res, 1500));
    const blob = await rec.stop();
    rec.release();
    const mic = await a.deviceSTT.recognize(blob);
    return { text: r.text, again: again.text, ms, msWarm, micType: blob.type, micText: typeof mic.text };
  });
  await page.context().setOffline(false);
  const norm = (x) => x.toLowerCase().replace(/[^a-z ]/g, '').trim();
  if (norm(sttRes.text) !== norm('Thank you very much for your kind help.') || sttRes.again !== sttRes.text || sttRes.micText !== 'string') fail('ITF-006/016 ④: 기기 내 인식 ' + JSON.stringify(sttRes));
  if (external.length) fail('ITF-016 ④: 인식 중 외부 요청 ' + external.join(','));
  // 말하기 단계 화면에서 기기 내 인식(file 방식): 가짜 마이크(삐 소리) 녹음 → 인식 결과 또는 인식 실패 안내까지 진행, 외부 요청 0건.
  await page.evaluate(() => { window.__denyMic = false; });
  await page.goto(base + `#/study/${contentId}/5`);
  await page.getByRole('heading', { name: /^5단계 · 범위 암송 말하기/ }).waitFor();
  await page.getByRole('button', { name: '녹음 시작' }).click();
  await page.locator('.rec-time').waitFor();
  await page.waitForTimeout(1500);
  await page.getByRole('button', { name: '녹음 종료 후 제출' }).click();
  await page.locator('.rate').or(page.getByText('음성이 인식되지 않음')).first().waitFor({ timeout: 30000 });
  await page.screenshot({ path: `${OUT}/46-speak-device-stt.png` });
  // ITF-011 ②: 인식이 한 번 실패하면 녹음을 지우지 않고 "녹음 그대로 다시 인식"으로 같은 녹음을 다시 인식한다.
  await page.evaluate(async () => {
    const a = await import('/src/audio/index.js');
    const orig = a.deviceSTT.recognize.bind(a.deviceSTT);
    window.__sttBlobs = [];
    a.deviceSTT.recognize = async (blob) => {
      window.__sttBlobs.push(blob);
      if (window.__sttBlobs.length === 1) throw Object.assign(new Error('forced'), { key: 'error.stt.deviceFailed' });
      return orig(blob);
    };
  });
  await page.getByRole('button', { name: '재녹음' }).or(page.getByRole('button', { name: /다시 녹음/ })).first().click();
  if (await page.getByRole('button', { name: '녹음 시작' }).isVisible()) await page.getByRole('button', { name: '녹음 시작' }).click();
  await page.locator('.rec-time').waitFor();
  await page.waitForTimeout(1200);
  await page.getByRole('button', { name: '녹음 종료 후 제출' }).click();
  await page.getByText('기기 내 인식에 실패했습니다').waitFor({ timeout: 30000 });
  await page.screenshot({ path: `${OUT}/47-speak-device-retry.png` });
  await page.getByRole('button', { name: '녹음 그대로 다시 인식' }).click();
  await page.locator('.rate').or(page.getByText('음성이 인식되지 않음')).first().waitFor({ timeout: 30000 });
  if (await page.evaluate(() => document.scrollingElement.scrollLeft !== 0 || document.querySelector('.study-main')?.scrollLeft)) fail('학습 화면이 가로로 밀림(단계 줄 스크롤)');
  const sameBlob = await page.evaluate(() => window.__sttBlobs.length === 2 && window.__sttBlobs[0] === window.__sttBlobs[1]);
  if (!sameBlob) fail('ITF-011 ②: 같은 녹음으로 다시 인식하지 않음');
  if (external.some((h) => h !== 'fonts.googleapis.com' && h !== 'fonts.gstatic.com')) fail('ITF-006: 기기 내 인식 화면에서 외부 요청 ' + external.join(','));
  console.log('기기 내 STT(PC) 첫 인식(모델 적재 포함) ms:', Math.round(sttRes.ms), '두 번째 ms:', Math.round(sttRes.msWarm), '마이크 형식:', sttRes.micType);

  // ---------- S7 ③ 통계·복습(SRS-STA-002~008, CNT-019 ④) ----------
  const mst = await idb((db) => new Promise((res) => {
    const tx = db.transaction(['sentence_mastery', 'word_quiz_results', 'vocabulary']);
    tx.objectStore('sentence_mastery').getAll().onsuccess = (e) => {
      const m = e.target.result;
      tx.objectStore('word_quiz_results').getAll().onsuccess = (e2) => {
        const w = e2.target.result;
        tx.objectStore('vocabulary').getAll().onsuccess = (e3) => res({ m, w, v: e3.target.result });
      };
    };
  }));
  if (!mst.m.length || !mst.m.every((r) => r.next_review_at && r.recent_scores_json.length && r.mastery >= 0 && r.mastery <= 5)) fail('STA-003: 문장 숙련도 미반영 ' + JSON.stringify(mst.m));
  if (!mst.w.filter((r) => r.round === 0).every((r) => typeof r.mastery_before === 'number')) fail('STA-006: 단어 결과 mastery_before 없음');
  if (!mst.v.some((v) => v.mastery > 0) || !mst.v.every((v) => v.next_review_at)) fail('STA-006: 단어 숙련도·복습일 미반영 ' + JSON.stringify(mst.v.map((v) => [v.lemma, v.mastery, v.next_review_at])));
  // 문장 재학습(#/review/study, 취약 부분 재학습이 쓰는 화면) 2회: 매번 첫 시도는 틀리고(일치율 < 80) 다시 써서 통과
  // → 2회 연속 80 미만 = 취약(STA-005). 0.27.0부터 하단 복습 탭·문장별 복습일 목록은 없다(패키지 복습은 아래 패키지 복습 탭).
  const allSents = await idb((db) => new Promise((res) => { db.transaction('sentences').objectStore('sentences').getAll().onsuccess = (e) => res(e.target.result); }));
  const sentBy = new Map(allSents.map((x) => [x.id, x]));
  const reviewList = mst.m.map((r) => sentBy.get(r.sentence_id)).filter((x) => x && !x.deleted_at && !x.merged_into).slice(0, 20).map((x) => ({ id: x.id, text: x.text }));
  const startStudy = (list) => page.evaluate((l) => import('/src/ui/screens/review.js').then((m) => m.startSentenceStudy(l, 'write', 'weak', '#/')), list);
  const reviewOnce = async () => {
    await page.goto(base + '#/');
    await page.locator('.app-version').waitFor();
    await startStudy(reviewList);
    const texts = reviewList.map((x) => x.text);
    for (let i = 0; i < texts.length; i++) {
      await page.getByText(`문장 ${i + 1} / ${texts.length}`).waitFor();
      await page.locator('#eval-write').fill('nothing at all');
      await page.getByRole('button', { name: '제출' }).click();
      await page.getByText(/미달\(기준 80%\)/).waitFor();
      await page.getByRole('button', { name: '다시', exact: true }).click();
      await page.locator('#eval-write').fill(texts[i]);
      await page.getByRole('button', { name: '제출' }).click();
      await page.getByText(/통과\(기준 80%\)/).waitFor();
      await page.getByRole('button', { name: i < texts.length - 1 ? '다음 ›' : '단계 완료 ›', exact: true }).click();
    }
    await page.getByText('복습을 마쳤습니다').waitFor();
    return texts;
  };
  const reviewed = await reviewOnce();
  await page.screenshot({ path: `${OUT}/48-review-done.png`, fullPage: true });
  await reviewOnce();
  const weakIds = await idb((db) => new Promise((res) => { db.transaction('sentence_mastery').objectStore('sentence_mastery').getAll().onsuccess = (e) => res(e.target.result.filter((r) => r.is_weak).map((r) => r.sentence_id)); }));
  const weakCount = weakIds.length;
  if (weakCount < reviewed.length) fail(`STA-005: 취약 문장 분류 ${weakCount} < ${reviewed.length}`);
  const rv = await idb((db) => new Promise((res) => { db.transaction('learning_history').objectStore('learning_history').getAll().onsuccess = (e) => res(e.target.result.filter((r) => r.result_json.review)); }));
  if (rv.length !== reviewed.length * 2 || !rv.every((r) => r.content_id === null && r.method === 'write_recite' && r.score === 100)) fail('STA-001: 복습 이력 ' + JSON.stringify(rv.map((r) => [r.method, r.score])));
  // 바로 학습(취약 문장 1개): 첫 시도 정답 → 숙련도 +1
  const weakOne = reviewList.find((x) => weakIds.includes(x.id));
  await page.goto(base + '#/');
  await page.locator('.app-version').waitFor();
  await startStudy([weakOne]);
  await page.getByText('문장 1 / 1').waitFor();
  await page.locator('#eval-write').fill(weakOne.text);
  await page.getByRole('button', { name: '제출' }).click();
  await page.getByRole('button', { name: '단계 완료 ›', exact: true }).click();
  const change = (await page.getByText(/숙련도 \d → \d · 일치율 100%/).textContent()).match(/(\d) → (\d)/);
  if (Number(change[2]) !== Number(change[1]) + 1) fail('STA-003: 바로 학습 숙련도 변화 ' + change[0]);
  await page.screenshot({ path: `${OUT}/49-restudy-done.png`, fullPage: true });

  // 성장 탭: 레벨·경험치·오늘의 퀘스트·이번 주·배지·칭호(이력 요약으로 계산)
  await page.goto(base + '#/stats');
  await page.locator('.growth-level').getByText(/^\d+레벨 · /).waitFor();
  if ((await page.locator('.quest-list li').count()) !== 4 || (await page.locator('.badge-grid .badge').count()) !== 16) fail('성장: 퀘스트·배지 수');
  if (!(await page.locator('.badge.earned').count())) fail('성장: 학습 이력이 있는데 첫걸음 배지 없음');
  await page.screenshot({ path: `${OUT}/49b-growth.png`, fullPage: true });
  // 통계(STA-007/008): 성장 탭 안 "자세한 통계"
  await page.getByRole('link', { name: '자세한 통계' }).click();
  await page.locator('.stat-tile').first().waitFor();
  await page.getByRole('radio', { name: '전체' }).click();
  await page.locator('.bar-chart').waitFor();
  const tileText = async (k) => (await page.locator(`.stat-tile[data-metric="${k}"] strong`).textContent()).trim();
  if (Number(await tileText('sessions')) < 5) fail('STA-007: 학습 횟수 ' + await tileText('sessions'));
  if (!/%$/.test(await tileText('accuracy')) || !/%$/.test(await tileText('avgMatch')) || !/%$/.test(await tileText('completion'))) fail('STA-007: 지표 표시');
  const statMs = Number(await page.evaluate(() => document.querySelector('[data-load-ms]')?.dataset.loadMs));
  await page.screenshot({ path: `${OUT}/50-stats.png`, fullPage: true });
  await page.locator('#st-method').selectOption('quiz');
  await page.waitForFunction(() => { const xs = [...document.querySelectorAll('.result-list li strong')]; return xs.length && xs.every((x) => x.textContent === '퀴즈'); });
  const methods = await page.locator('.result-list li strong').allTextContents();
  if (!methods.length || !methods.every((m) => m === '퀴즈')) fail('STA-008: 학습 방식 필터 ' + methods);
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'CSV 내보내기' }).click()]);
  const csvBuf = readFileSync(await download.path());
  if (csvBuf[0] !== 0xEF || csvBuf[1] !== 0xBB || csvBuf[2] !== 0xBF || !csvBuf.toString('utf8').includes('\r\n') || !csvBuf.toString('utf8').includes('퀴즈')) fail('STA-008: CSV 형식');
  await page.locator('#st-method').selectOption('');
  // 이력 저장 때 더해 온 일별 요약 = 원자료로 다시 만든 요약
  const dailyNow = () => idb((db) => new Promise((res) => { db.transaction('stat_daily').objectStore('stat_daily').getAll().onsuccess = (e) => res(e.target.result.filter((r) => r.key !== '_built').map((r) => ({ ...r, word_sessions: [...r.word_sessions].sort(), m_sum: Math.round(r.m_sum * 10), p_sum: Math.round(r.p_sum * 10), seconds: Math.round(r.seconds) }))); }));
  const incDaily = await dailyNow();
  await page.evaluate(() => import('/src/learning/index.js').then((m) => m.rebuildDaily()));
  if (JSON.stringify(incDaily) !== JSON.stringify(await dailyNow())) fail('STA-007: 일별 요약 누적 ≠ 재계산\n' + JSON.stringify(incDaily) + '\n' + JSON.stringify(await dailyNow()));
  // 1년치 이력 집계 ≤ 2초(STA-007 ②): 하루 60건 × 365일 이력 + 같은 수의 쓰기 시도를 넣고 "전체"로 연다
  await idb((db) => new Promise((res) => {
    const tx = db.transaction(['learning_history', 'writing_attempts'], 'readwrite');
    const base0 = Date.now() - 365 * 86400000;
    for (let i = 0; i < 365 * 60; i++) {
      const at = new Date(base0 + Math.floor(i / 60) * 86400000 + (i % 60) * 60000).toISOString();
      tx.objectStore('learning_history').put({ id: 'perf-h' + i, content_id: 'perf', step_id: 'perf-s' + (i % 9), method: 'write_recite', content_name_snapshot: 'perf',
        target_type: 'sentence', target_id: 'perf', target_ids: ['perf'], target_snapshot: 'Four score and seven years ago.', started_at: at, ended_at: at, active_seconds: 30, score: 90, result_json: {} });
      tx.objectStore('writing_attempts').put({ id: 'perf-a' + i, history_id: 'perf-h' + i, sentence_ids: ['perf'], created_at: at, match_rate: 90, practice: false });
    }
    tx.oncomplete = () => res(true);
  }));
  const rebuildMs = await page.evaluate(async () => { const t0 = performance.now(); await (await import('/src/learning/index.js')).rebuildDaily(); return Math.round(performance.now() - t0); });
  await page.goto(base + '#/');
  await page.locator('.pkg-card').first().waitFor();
  const t1 = Date.now();
  await page.goto(base + '#/stats/detail');
  await page.locator('.bar-chart').waitFor();
  const yearMs = Date.now() - t1;
  if (yearMs > 2000) fail('STA-007 ②: 1년치 집계 ' + yearMs + 'ms');
  console.log('1년치(21,900건) 통계 화면 표시 ms:', yearMs, '요약 재계산(1회) ms:', rebuildMs, '요약 읽기 ms:', await page.evaluate(() => document.querySelector('[data-load-ms]')?.dataset.loadMs));
  // 녹음 보존 정책(STA-004 ②): "평가 결과만 보존"으로 바꾸면 녹음 파일만 지우고 이력·시도는 남는다
  const recMeta = () => idb((db) => new Promise((res) => { db.transaction('file_meta').objectStore('file_meta').getAll().onsuccess = (e) => res(e.target.result.filter((m) => m.opfs_path.startsWith('recordings/')).length); }));
  const recBefore = await recMeta();
  if (!recBefore) fail('STA-004: 시험 전 녹음 없음');
  await page.goto(base + '#/settings');
  await page.locator('#set-retain').selectOption('result');
  await page.getByText(`녹음 ${recBefore}개를 지웠습니다.`).waitFor();
  if ((await recMeta()) !== 0) fail('STA-004: 녹음 삭제 안 됨');
  await page.locator('#set-retain').selectOption('days');
  await page.locator('#set-retain-days').waitFor();
  await page.locator('#set-retain').selectOption('keep');
  console.log('통계 요약 읽기 ms:', statMs, '복습 문장:', reviewed.length, '취약:', weakCount, '삭제한 녹음:', recBefore);


  // ---------- S7 ④ 백업·복원(REL-004/005, DAT-011, SEC-005/006) ----------
  // 현재 상태 전체(음성 모델 제외 모든 저장소 + OPFS 원본·녹음·음성 파일)를 문자열로 떠서 비교한다.
  const dumpAll = () => page.evaluate(async () => {
    const db = await new Promise((res) => { const r = indexedDB.open('recitation'); r.onsuccess = () => res(r.result); });
    const names = [...db.objectStoreNames].filter((n) => !['voice_models', 'logs', 'api_usage'].includes(n)); // 기기별 저장소(백업 제외)
    const out = {};
    await new Promise((res) => {
      const tx = db.transaction(names);
      for (const n of names) tx.objectStore(n).getAll().onsuccess = (e) => { out[n] = e.target.result; };
      tx.oncomplete = res;
    });
    db.close();
    out.settings = out.settings.filter((r) => !['notice.lastBackupAt', 'notice.installedAt'].includes(r.key)).map(({ updated_at, ...r }) => r);
    const root = await navigator.storage.getDirectory();
    const files = [];
    for (const d of ['originals', 'recordings', 'audio']) {
      try { for await (const [n, hd] of (await root.getDirectoryHandle(d)).entries()) files.push(`${d}/${n}:${(await hd.getFile()).size}`); } catch { /* 없음 */ }
    }
    out.__files = files.sort();
    return JSON.stringify(out);
  });
  const setS = (k, v) => page.evaluate(([k2, v2]) => import('/src/data/index.js').then((m) => m.setSetting(k2, v2)), [k, v]);
  // API 키 대용 비밀 설정(백업에 들어가면 안 됨, DAT-011 ②)
  const SECRET = 'SMOKE-SECRET-KEY-7Q4Z';
  await setS('smoke.deviceKey', SECRET);
  await page.goto(base + '#/settings');
  await page.getByRole('heading', { name: '저장 · 백업' }).waitFor();
  await page.getByText('아직 백업한 적이 없습니다.').waitFor();
  // 음성 캐시 포함(기기 내 TTS 시험에서 만든 audio/ 파일)
  await page.getByText('음성 캐시 포함').click();
  await page.waitForFunction(() => import('/src/data/index.js').then((m) => m.getSetting('backup.includeAudioCache') === true));
  await page.getByRole('heading', { name: '저장 · 백업' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${OUT}/51-settings-backup.png` });
  const before = await dumpAll();
  const counts0 = JSON.parse(before);
  if (!counts0.__files.some((f) => f.startsWith('audio/')) || !counts0.__files.some((f) => f.startsWith('originals/'))) fail('백업 시험 전 파일 부족 ' + counts0.__files.length);
  const tb = Date.now();
  await page.getByRole('button', { name: '지금 백업' }).click();
  await page.getByRole('heading', { name: '백업 파일을 만들었습니다' }).waitFor({ timeout: 60000 });
  const backupMs = Date.now() - tb;
  await page.screenshot({ path: `${OUT}/52-backup-ready.png` });
  const [bdl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '다운로드' }).click()]);
  if (!/^recitation-backup-\d{8}-\d{4}\.rbak$/.test(bdl.suggestedFilename())) fail('REL-004: 파일 이름 ' + bdl.suggestedFilename());
  const RBAK = `${OUT}/files/smoke.rbak`;
  writeFileSync(RBAK, readFileSync(await bdl.path()));
  await page.getByText('다운로드를 시작했습니다').waitFor();
  await page.getByRole('button', { name: '닫기' }).click();
  await page.locator('#bk-last').filter({ hasText: '마지막 백업:' }).waitFor();
  // 백업 파일 구성(DAT-011 ①②): manifest 항목, 저장소 조각, 파일, 비밀 설정 없음
  const rbak = readFileSync(RBAK);
  const zipR = await openZipBlob(new Blob([rbak]));
  const mf = JSON.parse(await zipR.text('manifest.json'));
  for (const k of ['format', 'app_version', 'schema_version', 'created_at', 'files', 'stores']) if (mf[k] == null) fail('DAT-011: manifest ' + k);
  if (mf.stores.learning_history !== counts0.learning_history.length || mf.stores.voice_models !== undefined) fail('DAT-011: 저장소 건수 ' + JSON.stringify(mf.stores));
  const media = mf.files.filter((f) => f.path.startsWith('files/'));
  if (media.length !== counts0.__files.length) fail(`DAT-011: 파일 ${media.length} ≠ ${counts0.__files.length}`);
  let allText = '';
  for (const n of zipR.names) allText += Buffer.from(await zipR.bytes(n)).toString('latin1');
  if (allText.includes(SECRET) || rbak.includes(SECRET)) fail('DAT-011 ②: 백업에 API 키 포함');
  // 데이터 변경: 이력 일부 삭제, 설정 변경, 녹음 파일 하나 삭제
  await idb((db) => new Promise((res) => { const tx = db.transaction(['learning_history', 'vocabulary'], 'readwrite'); tx.objectStore('learning_history').clear(); tx.objectStore('vocabulary').put({ id: 'smoke-new', lemma: 'zzzsmoke', created_at: new Date().toISOString() }); tx.oncomplete = () => res(true); }));
  await setS('display.colorMode', 'light');
  await page.evaluate(async () => { const r = await navigator.storage.getDirectory(); const d = await r.getDirectoryHandle('originals'); for await (const [n] of d.entries()) { await d.removeEntry(n); break; } });
  if ((await dumpAll()) === before) fail('REL-005: 변경이 반영되지 않음');
  // 손상 백업(SEC-005, REL-005 ②): 파일 항목 데이터 1바이트 변조 → 체크섬 거부, 데이터 불변
  const changed = await dumpAll();
  const bad = Buffer.from(rbak);
  const victim = zipR.entries.get(media[0].path);
  const dataAt = victim.offset + 30 + Buffer.byteLength(media[0].path) + 10;
  bad[dataAt] ^= 0xff;
  writeFileSync(`${OUT}/files/bad.rbak`, bad);
  writeFileSync(`${OUT}/files/fake.rbak`, 'not a zip');
  const restoreWith = async (path) => {
    await page.goto(base + '#/settings');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: '백업 파일로 복원' }).click()]);
    await chooser.setFiles(path);
  };
  await restoreWith(`${OUT}/files/fake.rbak`);
  await page.getByText('ZIP 시그니처 불일치').waitFor();
  await page.getByRole('button', { name: '확인' }).click();
  await restoreWith(`${OUT}/files/bad.rbak`);
  await page.getByRole('heading', { name: '백업으로 복원할까요?' }).waitFor();
  await page.getByRole('button', { name: '복원', exact: true }).click();
  await page.getByText('체크섬이 맞지 않습니다').waitFor({ timeout: 60000 });
  await page.getByText('기존 데이터는 바뀌지 않았습니다.').waitFor();
  await page.getByRole('button', { name: '확인' }).click();
  if ((await dumpAll()) !== changed) fail('REL-005 ②: 손상 백업 복원 시도 후 데이터 변경됨');
  // 홈의 가져오기로 백업 파일을 고르면 복원 확인으로 넘어간다(v0.46.3)
  await page.goto(base + '#/');
  {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('.appbar').getByRole('button', { name: '패키지·백업 가져오기' }).click()]);
    await chooser.setFiles(RBAK);
  }
  await page.getByRole('heading', { name: '백업으로 복원할까요?' }).waitFor({ timeout: 30000 }).catch(() => fail('v0.46.3: 홈 가져오기로 백업 복원 안 됨'));
  await page.getByRole('button', { name: '취소' }).click();
  // 정상 복원(REL-005 ①): 백업 시점과 100% 일치, 비밀 설정은 기기 값 유지
  await restoreWith(RBAK);
  await page.getByRole('heading', { name: '백업으로 복원할까요?' }).waitFor();
  await page.screenshot({ path: `${OUT}/53-restore-confirm.png` });
  const tr = Date.now();
  await page.getByRole('button', { name: '복원', exact: true }).click();
  await page.getByText('백업을 복원했습니다.').waitFor({ timeout: 60000 });
  const restoreMs = Date.now() - tr;
  const after = await dumpAll();
  if (after !== before) {
    const a = JSON.parse(after); const b = JSON.parse(before);
    fail('REL-005 ①: 복원 결과 불일치 ' + Object.keys(b).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k])).join(','));
  }
  if (await page.evaluate(() => import('/src/data/index.js').then((m) => m.getSetting('smoke.deviceKey'))) !== SECRET) fail('SEC-001: 복원 후 기기 비밀 설정 유실');
  if (!(await page.evaluate(() => document.documentElement.dataset.mode || getComputedStyle(document.documentElement).colorScheme))) fail('복원 후 테마');
  // 백업 알림(REL-004 ③): 마지막 백업이 10일 전이면 홈에 1탭 백업 카드
  await setS('notice.lastBackupAt', new Date(Date.now() - 10 * 86400000).toISOString());
  await page.goto(base + '#/settings');
  await page.goto(base + '#/');
  await page.getByRole('heading', { name: '백업할 때가 됐어요' }).waitFor();
  await page.getByText('마지막 백업 후 10일이 지났습니다.').waitFor();
  await page.screenshot({ path: `${OUT}/54-home-backup-reminder.png` });
  await page.locator('.backup-card').getByRole('button', { name: '지금 백업' }).click();
  await page.getByRole('heading', { name: '백업 파일을 만들었습니다' }).waitFor({ timeout: 60000 });
  await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '다운로드' }).click()]);
  await page.getByRole('button', { name: '닫기' }).click();
  await page.locator('.backup-card').waitFor({ state: 'detached' });
  await setS('notice.lastBackupAt', new Date(Date.now() - 3 * 86400000).toISOString());
  await setS('backup.remindDays', 7);
  await page.goto(base + '#/stats');
  await page.goto(base + '#/');
  await page.locator('.pkg-card').first().waitFor();
  if (await page.locator('.backup-card').count()) fail('REL-004 ③: 주기 전 알림 표시');
  // tmp/에 남은 백업 파일은 다음 시작 때 정리된다
  await page.reload();
  await page.locator('.pkg-card').first().waitFor();
  await page.waitForFunction(async () => { const r = await navigator.storage.getDirectory(); try { for await (const [n] of (await r.getDirectoryHandle('tmp')).entries()) if (n.endsWith('.rbak')) return false; } catch { /* 없음 */ } return true; });
  console.log('백업:', (rbak.length / 1024 / 1024).toFixed(1) + 'MB', '항목', zipR.names.length, '파일', media.length, '이력', counts0.learning_history.length, '만들기 ms', backupMs, '복원 ms', restoreMs);

  // ---------- Azure 키 기능 제거(DEC-002 v1.32): 옛 키·발음 평가 설정은 시작 때 지워지고, 설정에 키 입력란이 없다. 로그(MNT-004) ----------
  await setS('api.azureSpeech', { iv: [1], ct: [2], last4: 'Q7Z9' });
  await setS('secret.masterKey', 'x');
  await setS('pron.monthlyMinutes', 300);
  await page.reload();
  await page.locator('.pkg-card').first().waitFor();
  await page.waitForFunction(() => new Promise((res) => { const r = indexedDB.open('recitation'); r.onsuccess = () => { r.result.transaction('settings').objectStore('settings').getAllKeys().onsuccess = (e) => { res(!e.target.result.some((k) => /^(api|secret|pron)\./.test(k))); r.result.close(); }; }; }), null, { timeout: 5000 })
    .catch(() => fail('DEC-002 v1.32: 옛 API 키 설정이 남음'));
  await page.goto(base + '#/settings');
  await page.getByRole('heading', { name: '저장 · 백업' }).waitFor();
  if (await page.getByRole('heading', { name: '발음 평가' }).count()) fail('DEC-002 v1.32: 발음 평가 설정이 남음');
  if (await page.locator('input[type=password]').count()) fail('DEC-002 v1.32: 키 입력란이 남음');
  const [ldl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '로그 내보내기' }).click()]);
  const logText = readFileSync(await ldl.path(), 'utf8');
  const logLines = logText.trim().split('\n').map((l) => JSON.parse(l));
  for (const m of ['backup created', 'backup restored']) if (!logLines.some((l) => l.message === m)) fail('MNT-004 ①: 로그 없음 ' + m);
  if (logText.includes('Four score and seven years ago our fathers')) fail('MNT-004 ④: 로그에 원문');
  console.log('로그:', logLines.length, '줄');

  // ---------- 저장소 보호(SRS-REL-007) ----------
  await page.goto(base + '#/settings');
  await page.getByRole('heading', { name: '저장 공간' }).waitFor();
  const stMode = (await page.locator('#storage-mode').textContent()) || '';
  if (!['영구 저장', '일반 저장'].includes(stMode)) fail('REL-007 ①: 상태 ' + stMode);
  if (stMode === '일반 저장') await page.getByText('홈 화면에 설치하고 정기적으로 백업하세요', { exact: false }).waitFor(); // ②
  await page.locator('#storage-usage').filter({ hasText: /^사용 .+ \/ 할당 .+ \(\d+%\)$/ }).waitFor(); // ③
  await page.getByText('사이트 데이터를 지우거나 앱을 삭제하면 학습 데이터도', { exact: false }).waitFor(); // ④
  const persistCalls = Number(await page.evaluate(() => localStorage.getItem('smoke.persistCalls')));
  if (persistCalls < 1) fail('REL-007 ①: 최초 실행 영구 저장 요청 없음');
  // ③ 80% 도달: 사용량을 85%로 바꿔 홈 카드와 설정 경고(음성 캐시 정리 제안)를 확인한다.
  await page.evaluate(() => { navigator.storage.estimate = async () => ({ usage: 85 * 1048576, quota: 100 * 1048576 }); });
  await page.goto(base + '#/');
  await page.getByRole('heading', { name: '저장 공간이 거의 찼습니다' }).waitFor();
  await page.goto(base + '#/settings');
  await page.getByText('저장 공간을 85% 사용했습니다.', { exact: false }).waitFor();
  await page.getByRole('link', { name: '음성 파일 정리' }).waitFor();
  await page.getByRole('heading', { name: '저장 공간' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${OUT}/75-storage.png` });
  await page.reload();

  // ---------- S8 오픈 소스 라이선스(SRS-MNT-005) ----------
  await page.goto(base + '#/settings');
  await page.getByRole('link', { name: /오픈 소스 라이선스/ }).click();
  await page.getByRole('heading', { name: '앱에 포함된 구성 요소' }).waitFor();
  const licN = await page.locator('.license-item').count();
  const licExpect = await page.evaluate(async () => (await import('/src/ui/screens/licenses.js')).THIRD_PARTY.length + (await import('/src/audio/index.js')).MODEL_CATALOG.length);
  if (licN !== licExpect) fail('MNT-005 ①: 고지 항목 수 ' + JSON.stringify({ licN, licExpect }));
  await page.getByText('이 앱은 MP3 인코딩에 LAME(lame.sourceforge.io)을 사용합니다', { exact: false }).waitFor();
  await page.screenshot({ path: `${OUT}/68-licenses.png` });
  await page.getByRole('button', { name: 'LGPL-3.0 전문 보기' }).click();
  await page.locator('.license-text').filter({ hasText: 'GNU LESSER GENERAL PUBLIC LICENSE' }).waitFor();
  await page.screenshot({ path: `${OUT}/69-license-text.png` });
  await page.getByRole('dialog').getByRole('button', { name: '닫기' }).click();
  for (const b of await page.getByRole('button', { name: /전문 보기$/ }).all()) {
    await b.click();
    const txt = (await page.locator('.license-text').textContent()) || '';
    if (txt.trim().length < 200) fail('MNT-005 ②: 라이선스 전문 짧음 ' + (await b.textContent()));
    await page.getByRole('dialog').getByRole('button', { name: '닫기' }).click();
  }

  // ---------- 패키지 목록·검색·내보내기·삭제·가져오기(SRS-PKG-005/006/010~014, ERR-011) ----------
  const pkgSnap = (pid) => page.evaluate(async (id) => {
    const P = await import('/src/learning/package.js');
    const r = await P.readPackage(id, { history: true });
    if (!r) return null;
    const strip = (o, ks) => { const c = { ...o }; for (const k of ks) delete c[k]; return c; };
    const sorted = (a) => a.map((x) => JSON.stringify(x)).sort();
    const out = {};
    for (const [k, rows] of Object.entries(r.data)) {
      let rs = rows;
      if (k === 'documents') rs = rows.map((x) => strip(x, ['original_path', 'original_file_id']));
      if (k === 'audio') rs = rows.map((x) => strip(x, ['id', 'file_id', 'opfs_path']));
      if (k === 'file_meta') rs = rows.map((x) => strip(x, ['id', 'opfs_path', 'owner_id']));
      out[k] = sorted(rs);
    }
    for (const [k, rows] of Object.entries(r.history)) out[`h.${k}`] = sorted(rows);
    // 음성 파일 실제 크기 = 메타 크기
    const root = await navigator.storage.getDirectory();
    for (const m of r.data.file_meta) {
      const [d, n] = m.opfs_path.split('/');
      const f = await (await (await root.getDirectoryHandle(d)).getFileHandle(n)).getFile().catch(() => null);
      if (!f || f.size !== m.size) out.__badFile = m.opfs_path;
    }
    return JSON.stringify(out);
  }, pid);
  // 일별 요약(원자료로 다시 만든 값). 숙련도는 시험 데이터 일부를 저장소에 직접 넣어 증분 값과 재계산 값이 다를 수 있어 비교하지 않는다.
  const derived = () => idb((db) => new Promise((res) => {
    db.transaction('stat_daily').objectStore('stat_daily').getAll().onsuccess = (e) => res(JSON.stringify(e.target.result.filter((r) => r.key !== '_built')));
  }));
  const tmpLeft = () => page.evaluate(async () => {
    try { const t = await (await navigator.storage.getDirectory()).getDirectoryHandle('tmp'); await t.getDirectoryHandle('rpkg-import'); return true; } catch { return false; }
  });
  await page.goto(base + '#/');
  await page.locator('.pkg-card').first().waitFor();
  const tpk = await page.evaluate(async () => {
    const P = await import('/src/learning/package.js');
    const D = await import('/src/document/index.js');
    let best = null;
    for (const { pkg } of await D.listPackages()) {
      const s = await P.packageSummary(pkg.id);
      const score = (s.audio && s.history ? 1e9 : 0) + s.history + s.audio; // 음성·이력이 모두 있는 패키지 우선
      if (!best || score > best.score) best = { id: pkg.id, doc: pkg.document_id, name: pkg.name, score, ...s };
    }
    return best;
  });
  if (!tpk || !tpk.history || !tpk.contents) fail('PKG: 이력 있는 패키지 없음 ' + JSON.stringify(tpk));
  if (!tpk.audio) {
    // 이력 있는 패키지에 음성 캐시가 없으면 문장 1개의 음성 캐시를 만든다(음성 포함 내보내기 확인용).
    await page.evaluate(async (pk) => {
      const C = await import('/src/audio/tts/cache.js');
      const D = await import('/src/data/index.js');
      const s = (await D.getAll('sentences', { index: 'document_id', query: pk.doc }))[0];
      const wav = new Uint8Array(44 + 200); wav.set([82, 73, 70, 70]);
      await C.dbAudioCache.put(`smoke-pkg|${s.id}`, new Blob([wav], { type: 'audio/wav' }), { text: s.text, provider: 'piper', voice: 'smoke', locale: 'en-US', rate: 1, format: 'wav', durationMs: 10, sentenceId: s.id, documentId: pk.doc });
    }, tpk);
    tpk.audio = 1;
  }
  const pkgCount = () => idb((db) => new Promise((res) => { db.transaction('packages').objectStore('packages').count().onsuccess = (e) => res(e.target.result); }));
  const nPkg0 = await pkgCount();
  // PKG-006: 제목 부분 일치 검색(대소문자 무시) → 디바운스 후 결과
  const pkTerm = tpk.name.slice(0, Math.min(6, tpk.name.length)).toUpperCase();
  await page.getByRole('searchbox', { name: '패키지 검색' }).fill(pkTerm);
  await page.getByText(/개 찾음$/).waitFor();
  const pkShown = await page.locator('.pkg-card .pkg-name').allTextContents();
  if (!pkShown.length || pkShown.some((n) => !n.toLowerCase().includes(pkTerm.toLowerCase()))) fail('PKG-006: 검색 결과 ' + JSON.stringify({ pkTerm, pkShown }));
  await page.screenshot({ path: `${OUT}/70-library-search.png` });
  await page.getByRole('searchbox', { name: '패키지 검색' }).fill('zzz-no-such-package');
  await page.getByText('조건에 맞는 패키지가 없습니다.').waitFor();
  await page.getByRole('searchbox', { name: '패키지 검색' }).fill('');
  await page.waitForFunction((n) => document.querySelectorAll('.pkg-card').length === n, Math.min(nPkg0, 20));
  const cardOf = () => page.locator('.pkg-card', { has: page.locator(`a[href="#/doc/${tpk.doc}"]`) });
  const snap0 = await pkgSnap(tpk.id);
  const derived0 = await derived();
  if (JSON.parse(snap0).__badFile) fail('PKG: 시험 전 음성 파일 불일치');
  // PKG-011: 내보내기(음성·이력 포함) → 다운로드
  await cardOf().getByRole('button', { name: /메뉴$/ }).click();
  await page.getByRole('button', { name: '내보내기(.rpkg)' }).click();
  await page.getByRole('heading', { name: '패키지 내보내기' }).waitFor();
  await page.getByText('음성 파일 포함').click();
  await page.getByText('학습 이력 포함').click();
  await page.getByRole('button', { name: '만들기' }).click();
  await page.getByRole('heading', { name: '패키지 파일을 만들었습니다' }).waitFor({ timeout: 60000 });
  const [pdl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '다운로드' }).click()]);
  if (!/\.rpkg$/.test(pdl.suggestedFilename())) fail('PKG-011: 파일 이름 ' + pdl.suggestedFilename());
  const RPKG = `${OUT}/files/smoke.rpkg`;
  writeFileSync(RPKG, readFileSync(await pdl.path()));
  await page.getByRole('button', { name: '닫기' }).click();
  const rpkg = readFileSync(RPKG);
  const zp = await openZipBlob(new Blob([rpkg]));
  const pm = JSON.parse(await zp.text('manifest.json'));
  for (const k of ['format', 'format_version', 'app_version', 'created_at', 'files']) if (pm[k] == null) fail('PKG-011: manifest ' + k);
  if (!zp.names.includes('data.json') || !zp.names.includes('history.json') || !zp.names.some((n) => n.startsWith('audio/'))) fail('PKG-011: 구성 ' + zp.names.join(','));
  for (const f of pm.files) if (createHash('sha256').update(await zp.bytes(f.path)).digest('hex') !== f.sha256) fail('PKG-011: SHA-256 ' + f.path);
  if (zp.names.some((n) => !/^(manifest\.json|data\.json|history\.json|audio\/[^/]+)$/.test(n))) fail('PKG-011: 규격 외 항목');
  // 포함 옵션 반영(PKG-011 ②): 음성·이력 없이 만들면 data.json만
  const plainFiles = await page.evaluate(async (id) => {
    const P = await import('/src/learning/package.js');
    const r = await P.exportPackage(id, {});
    return r.manifest.files.map((f) => f.path);
  }, tpk.id);
  if (plainFiles.join() !== 'data.json') fail('PKG-011 ②: 옵션 미반영 ' + plainFiles.join());
  // PKG-010: 삭제 확인(콘텐츠·이력 수) → 이력도 함께 삭제
  await cardOf().getByRole('button', { name: /메뉴$/ }).click();
  await page.getByRole('button', { name: '패키지 삭제' }).click();
  await page.getByText(`콘텐츠 ${tpk.contents}개, 학습 이력 ${tpk.history}건`).waitFor();
  await page.getByText('이력도 함께 삭제').click();
  await page.screenshot({ path: `${OUT}/71-pkg-delete.png` });
  await page.getByRole('button', { name: '삭제', exact: true }).click();
  await page.getByText(`패키지와 학습 이력 ${tpk.history}건을 삭제했습니다.`).waitFor();
  await cardOf().waitFor({ state: 'detached' });
  if (await pkgSnap(tpk.id) !== null) fail('PKG-010: 삭제 후 패키지 남음');
  const pkgGone = await idb((db, id) => new Promise((res) => {
    const out = {};
    const tx = db.transaction(['contents', 'learning_history', 'audio']);
    tx.objectStore('contents').index('package_id').count(id.id).onsuccess = (e) => { out.c = e.target.result; };
    tx.objectStore('audio').index('document_id').count(id.doc).onsuccess = (e) => { out.a = e.target.result; };
    tx.objectStore('learning_history').getAll().onsuccess = (e) => { out.h = e.target.result.length; };
    tx.oncomplete = () => res(out);
  }), tpk);
  if (pkgGone.c || pkgGone.a) fail('PKG-010 ①: 삭제 범위 ' + JSON.stringify(pkgGone));
  // PKG-012 ①: 가져오기 → 삭제 전과 100% 일치(원본 파일 참조·음성 파일 ID 제외)
  const importWith = async (path) => {
    await page.getByText(/패키지를 가져왔습니다\.$/).waitFor({ state: 'detached', timeout: 15000 }).catch(() => {});
    await page.goto(base + '#/');
    await page.getByRole('heading', { name: '라이브러리' }).waitFor();
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: '패키지·백업 가져오기' }).first().click()]);
    await chooser.setFiles(path);
  };
  await importWith(RPKG);
  await page.getByRole('heading', { name: '패키지 가져오기' }).waitFor({ timeout: 60000 });
  await page.getByRole('button', { name: '가져오기', exact: true }).click();
  await page.getByText(/패키지를 가져왔습니다\.$/).waitFor({ timeout: 60000 });
  await cardOf().waitFor();
  const snap1 = await pkgSnap(tpk.id);
  if (snap1 !== snap0) {
    const a = JSON.parse(snap1), b = JSON.parse(snap0);
    fail('PKG-012 ①: 가져오기 결과 불일치 ' + Object.keys({ ...a, ...b }).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k])).join(','));
  }
  if (await derived() !== derived0) fail('PKG-012 ①: 일별 요약 불일치');
  if (await tmpLeft()) fail('PKG-014 ②: 임시 파일 남음');
  // PKG-012 ②: 충돌 — 취소(변경 없음)
  const full0 = await dumpAll();
  await importWith(RPKG);
  await page.getByRole('heading', { name: '같은 패키지가 이미 있습니다' }).waitFor({ timeout: 60000 });
  await page.screenshot({ path: `${OUT}/72-pkg-conflict.png` });
  await page.getByRole('dialog').getByRole('button', { name: '취소' }).click();
  await page.waitForTimeout(300);
  if (await dumpAll() !== full0 || await tmpLeft()) fail('PKG-012 ②: 취소 후 변경');
  // 덮어쓰기 → 같은 ID, 내용 일치, 패키지 수 불변
  await importWith(RPKG);
  await page.getByRole('heading', { name: '같은 패키지가 이미 있습니다' }).waitFor({ timeout: 60000 });
  await page.getByRole('button', { name: /^덮어쓰기/ }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '덮어쓰기' }).click();
  await page.getByText(/패키지를 가져왔습니다\.$/).waitFor({ timeout: 60000 });
  if (await pkgSnap(tpk.id) !== snap0 || await pkgCount() !== nPkg0) fail('PKG-012 ②: 덮어쓰기 결과');
  // 새 패키지로 가져오기 → ID 재부여, 패키지 +1, 원래 패키지 불변
  const idsBeforeCopy = await idb((db) => new Promise((res) => { db.transaction('packages').objectStore('packages').getAllKeys().onsuccess = (e) => res(e.target.result); }));
  await importWith(RPKG);
  await page.getByRole('heading', { name: '같은 패키지가 이미 있습니다' }).waitFor({ timeout: 60000 });
  await page.getByRole('button', { name: /^새 패키지로 가져오기/ }).click();
  await page.getByText(/패키지를 가져왔습니다\.$/).waitFor({ timeout: 60000 });
  for (let i = 0; i < 100 && await pkgCount() !== nPkg0 + 1; i++) await page.waitForTimeout(200);
  if (await pkgCount() !== nPkg0 + 1) fail('PKG-012 ②: 새 패키지 수 ' + await pkgCount() + ' (기대 ' + (nPkg0 + 1) + ')');
  if (await pkgSnap(tpk.id) !== snap0) fail('PKG-012 ②: 새 패키지 가져오기 후 원래 패키지 변경');
  const pkgIds = () => idb((db) => new Promise((res) => { db.transaction('packages').objectStore('packages').getAllKeys().onsuccess = (e) => res(e.target.result); }));
  const copyId = (await pkgIds()).find((id) => !idsBeforeCopy.includes(id));
  const copySnap = JSON.parse(await pkgSnap(copyId));
  if (copySnap.sentences.length !== JSON.parse(snap0).sentences.length || copySnap.sentences.some((s) => JSON.parse(snap0).sentences.includes(s))) fail('PKG-012 ②: 새 패키지 ID 재부여');
  await page.evaluate(async (id) => (await import('/src/learning/package.js')).deletePackage(id, { keepHistory: false }), copyId);
  // PKG-013/014, ERR-011: 손상 패키지(SHA-256 불일치, 참조 오류) → 보고서·거부, 기존 데이터·OPFS 불변, 임시 파일 0
  const full1 = await dumpAll();
  const badP = Buffer.from(rpkg);
  const de = zp.entries.get('data.json');
  badP[de.offset + 30 + Buffer.byteLength('data.json') + 5] ^= 0xff;
  writeFileSync(`${OUT}/files/bad-hash.rpkg`, badP);
  const { ZipWriter } = await import('../src/data/zip.js');
  const rebuild = async (mutate) => {
    const parts = [];
    const zw = new ZipWriter({ write: (b) => { parts.push(b.slice()); } });
    const files = [];
    const data = JSON.parse(await zp.text('data.json'));
    mutate(data);
    for (const n of zp.names.filter((x) => x !== 'manifest.json')) {
      const bytes = n === 'data.json' ? Buffer.from(JSON.stringify(data)) : await zp.bytes(n);
      await zw.add(n, bytes, { compress: true });
      files.push({ path: n, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
    }
    await zw.add('manifest.json', JSON.stringify({ ...pm, files }));
    await zw.finish();
    return Buffer.concat(parts.map((p) => Buffer.from(p)));
  };
  writeFileSync(`${OUT}/files/bad-ref.rpkg`, await rebuild((d) => { d.stores.content_sentences[0].sentence_id = 'missing-sentence'; }));
  await importWith(`${OUT}/files/bad-hash.rpkg`);
  await page.getByText('패키지 파일이 손상되었습니다(E-PKG-001). 검사 결과:').waitFor({ timeout: 60000 });
  await page.getByText(/^(SHA-256이 맞지 않습니다\(손상 또는 변조\)|파일을 읽을 수 없습니다\(CRC 오류 등\)): data\.json$/).waitFor();
  await page.screenshot({ path: `${OUT}/73-pkg-report.png` });
  await page.getByRole('button', { name: '확인' }).click();
  await importWith(`${OUT}/files/bad-ref.rpkg`);
  await page.getByText('content_sentences → sentences 참조가 맞지 않습니다.').waitFor({ timeout: 60000 });
  await page.getByRole('button', { name: '확인' }).click();
  if (await dumpAll() !== full1 || await tmpLeft()) fail('PKG-014: 손상 패키지 후 데이터 변경·임시 파일');
  // PKG-014 ①: 단계별 오류 주입(덮어쓰기·새 패키지 × 파일 복사·트랜잭션 전·트랜잭션 중·커밋 직전) → 불변·임시 파일 0
  const b64 = rpkg.toString('base64');
  for (const mode of ['overwrite', 'new']) {
    for (const at of ['file', 'beforeTx', 'inTx', 'endTx']) {
      const r = await page.evaluate(async ([s, m, a]) => {
        const P = await import('/src/learning/package.js');
        const bytes = Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
        const x = await P.inspectPackage(new File([bytes], 'smoke.rpkg'));
        try { await P.importPackage(x, { mode: m, failAt: a }); return 'no-error'; } catch (e) { return e.key || String(e); }
      }, [b64, mode, at]);
      if (r !== 'pkg.err.importFailed') fail(`PKG-014: 오류 주입 ${mode}/${at} → ${r}`);
      if (await dumpAll() !== full1 || await tmpLeft()) fail(`PKG-014 ①: 오류 주입 ${mode}/${at} 후 데이터 변경·임시 파일`);
    }
  }
  // PKG-005: 패키지 1,000개 목록 표시 ≤ 1초(페이지당 100개), 4개 정렬 기준
  await idb((db) => new Promise((res) => {
    const tx = db.transaction(['packages', 'documents'], 'readwrite');
    for (let i = 0; i < 1000; i++) {
      const d = `bulk-doc-${i}`, iso = new Date(Date.UTC(2025, 0, 1, 0, i)).toISOString();
      tx.objectStore('documents').put({ id: d, title: `Bulk ${String(i).padStart(4, '0')}`, author: i % 7 ? '' : 'Lincoln', description: '', category: i % 3 ? 'Bulk' : 'Speech', sentence_count: 3, created_at: iso, updated_at: iso });
      tx.objectStore('packages').put({ id: `bulk-pkg-${i}`, document_id: d, name: `Bulk ${String(i).padStart(4, '0')}`, description: i === 500 ? 'needle description' : '', categories: i % 3 ? ['p:arts'] : ['p:history'], tags: i === 700 ? ['needletag'] : [], settings_json: {}, created_at: iso, updated_at: iso, last_studied_at: null });
    }
    tx.oncomplete = () => res(true);
  }));
  await setS('library.pageSize', 100);
  const tl = Date.now();
  await page.goto(base + '#/');
  await page.reload();
  await page.waitForFunction(() => document.querySelectorAll('.pkg-card').length === 100);
  const listMs = Date.now() - tl;
  if (listMs > 1000) fail('PKG-005: 1,000개 목록 ' + listMs + 'ms');
  await page.getByRole('combobox', { name: '정렬' }).selectOption('name');
  const pkNames = await page.locator('.pkg-card .pkg-name').allTextContents();
  if (pkNames.slice(0, 3).join() !== 'Bulk 0000,Bulk 0001,Bulk 0002') fail('PKG-005: 이름순 ' + pkNames.slice(0, 3));
  await page.getByRole('combobox', { name: '정렬' }).selectOption('created');
  if ((await page.locator('.pkg-card .pkg-name').first().textContent()) === 'Bulk 0000') fail('PKG-005: 생성일순');
  // PKG-006: 설명·태그·저자·분류 필터, 디바운스 후 결과 ≤ 0.5초
  // 기존(대량 입력 외) 패키지 중 일치하는 수를 더한다
  const extra = await page.evaluate(async () => {
    const M = await import('/src/document/index.js');
    const own = (await M.listPackages()).filter((x) => !x.pkg.id.startsWith('bulk-'));
    return { lincoln: M.queryPackages(own, { q: 'lincoln' }).total, speech: M.queryPackages(own, { category: 'p:history' }).total };
  });
  const searchMs = [];
  for (const [q, n] of [['needle desc', 1], ['NEEDLETAG', 1], ['lincoln', 143 + extra.lincoln]]) {
    // 페이지 안에서: 입력 이벤트 → 목록 다시 그림(+다음 프레임) 시간에서 디바운스 300ms를 뺀다
    searchMs.push(await page.evaluate((qq) => new Promise((res) => {
      const inp = document.querySelector('input[type=search]');
      const list = document.querySelector('.pkg-list-body');
      const t0 = performance.now();
      const ob = new MutationObserver(() => { ob.disconnect(); requestAnimationFrame(() => setTimeout(() => res(Math.round(performance.now() - t0 - 300)))); });
      ob.observe(list, { childList: true });
      inp.value = qq;
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    }), q));
    await page.getByText(`${n}개 찾음`).waitFor();
  }
  if (Math.max(...searchMs) > 500) fail('PKG-006: 검색 시간 ' + searchMs);
  await page.getByRole('searchbox', { name: '패키지 검색' }).fill('');
  await page.getByRole('combobox', { name: '카테고리' }).selectOption('p:history');
  await page.getByText(`${334 + extra.speech}개 찾음`).waitFor();
  await page.screenshot({ path: `${OUT}/74-library-1000.png` });
  await page.getByRole('combobox', { name: '카테고리' }).selectOption('');
  await idb((db) => new Promise((res) => {
    const tx = db.transaction(['packages', 'documents'], 'readwrite');
    for (let i = 0; i < 1000; i++) { tx.objectStore('documents').delete(`bulk-doc-${i}`); tx.objectStore('packages').delete(`bulk-pkg-${i}`); }
    tx.oncomplete = () => res(true);
  }));
  await setS('library.pageSize', 20);
  await setS('library.sort', 'studied');
  console.log(`  패키지: 1,000개 목록 ${listMs}ms, 검색 ${searchMs.join('/')}ms(디바운스 제외)`);

  // ---------- 취약 부분 재학습(SRS-SPK-013) ----------
  await setS('learning.sttProvider', 'webspeech');
  const weakC = await page.evaluate(async () => {
    const D = await import('/src/data/index.js');
    const L = await import('/src/learning/index.js');
    const c = (await D.getAll('contents')).find((x) => x.status === 'done' && x.content_type === 'recitation' && !x.draft_of);
    const link = (await D.getAll('content_sentences', { index: 'content_id', query: c.id }))[0];
    const s = await D.get('sentences', link.sentence_id);
    const words = s.text.split(' ');
    const res = L.compareTexts([s.text], [...words.slice(1), 'banana'].join(' '), {});
    await D.put('speech_attempts', { id: 'smoke-weak', kind: 'speak', content_id: c.id, history_id: 'smoke-none', sentence_id: s.id, sentence_ids: [s.id], stt_text: '',
      diff_json: L.diffJson(res), match_rate: res.rate, passed: res.rate >= 80, practice: false, created_at: new Date().toISOString(), pron_scores_json: null });
    return { cid: c.id, pkg: c.package_id, name: c.name, words: L.attemptErrorWords({ diff_json: L.diffJson(res) }).map((w) => w.text) };
  });
  if (!weakC.words.includes('banana')) fail('SPK-013: 오류 단어 ' + weakC.words);
  await page.goto(base + `#/pkg/${weakC.pkg}/learn`);
  await page.locator('.learn-head', { hasText: weakC.name }).first().click();
  const weakLink = page.getByRole('link', { name: /^틀린 부분만 연습 \(\d+\)$/ });
  if (!(await weakLink.count())) await page.locator('.learn-head', { hasText: weakC.name }).first().click();
  await weakLink.first().click();
  await page.getByRole('heading', { name: '틀린 부분만 연습' }).waitFor();
  const missWord = weakC.words.find((w) => w !== 'banana');
  await page.getByRole('button', { name: new RegExp(`^${missWord} 반복 연습`) }).first().click();
  await page.getByRole('heading', { name: '단어 반복' }).waitFor();
  await page.evaluate((w) => { window.__sttText = w; }, missWord);
  await page.locator('.weak-drill').getByRole('button', { name: '말하기' }).click();
  await page.locator('.weak-drill').getByRole('button', { name: '녹음 끝' }).click();
  await page.locator('.weak-drill').getByText('맞음', { exact: true }).waitFor();
  await page.evaluate(() => { window.__sttText = 'something else'; });
  await page.locator('.weak-drill').getByRole('button', { name: '말하기' }).click();
  await page.locator('.weak-drill').getByRole('button', { name: '녹음 끝' }).click();
  await page.locator('.weak-drill').getByText('연습 2회 · 맞음 1회').waitFor();
  await page.screenshot({ path: `${OUT}/76-weak-study.png` });
  await page.getByRole('button', { name: /^문장 다시 말하기/ }).click();
  await page.getByRole('heading', { name: /말하기/ }).first().waitFor();
  await idb((db) => new Promise((res) => { const tx = db.transaction('speech_attempts', 'readwrite'); tx.objectStore('speech_attempts').delete('smoke-weak'); tx.oncomplete = () => res(true); }));
  await page.goto(base + '#/');

  // ---------- 패키지 평가 탭(전체 쓰기·말하기 암송, 암송률·학습 시간·지난 평가)·패키지 복습 탭 ----------
  const pkgSents = await page.evaluate(async (id) => (await (await import('/src/document/index.js')).loadPackageText(id)).sentences.map((x) => ({ id: x.id, text: x.text })), pkgId);
  await page.goto(base + `#/pkg/${pkgId}/learn`);
  await page.getByRole('tab', { name: '평가' }).click();
  await page.locator('.pkg-stats').getByText('쓰기 암송률').waitFor();
  await page.getByRole('radio', { name: '큰 묶음씩' }).click();
  await page.screenshot({ path: `${OUT}/77-eval-tab.png`, fullPage: true });
  await page.getByRole('link', { name: '쓰기 평가', exact: true }).click();
  await page.locator('#eval-write').fill(pkgSents.slice(0, 2).map((x) => x.text).join(' ')); // 앞 절반만
  await page.getByRole('button', { name: '제출' }).click();
  await page.getByRole('button', { name: '단계 완료 ›', exact: true }).click();
  await page.getByText(/평가 완료 · 이번 점수 \d+%/).waitFor();
  const evRecs = await idb((db) => new Promise((res) => { db.transaction('learning_history').objectStore('learning_history').getAll().onsuccess = (e) => res(e.target.result.filter((r) => r.eval_id)); }));
  if (evRecs.length !== 1 || evRecs[0].package_id !== pkgId || evRecs[0].eval_kind !== 'write' || evRecs[0].content_id !== null
    || evRecs[0].target_ids.length !== pkgSents.length || !(evRecs[0].score > 20 && evRecs[0].score < 80)) fail('평가 이력 ' + JSON.stringify(evRecs.map((r) => [r.eval_kind, r.score, r.target_ids.length])));
  const evScore = evRecs[0].score;
  const evPct = Math.round(evScore); // 목록·요약은 반올림 표시
  await page.getByRole('link', { name: '문장별 결과 보기' }).click();
  await page.getByRole('heading', { name: '쓰기 평가 결과' }).waitFor();
  await page.locator('.review-item .chip', { hasText: `${evScore}%` }).first().waitFor();
  if (!(await page.locator('.eval-detail .diff').count())) fail('STA-009: 지난 평가 결과에 틀린 곳 표시 없음');
  await page.screenshot({ path: `${OUT}/78-eval-result.png`, fullPage: true });
  await page.goto(base + `#/pkg/${pkgId}/learn/eval`);
  await page.locator('.eval-hist li').first().getByText(`${evPct}%`).waitFor();
  await page.locator('.pkg-stats .pkg-stat', { hasText: '쓰기 암송률' }).getByText(`${evPct}%`).waitFor(); // 모든 문장 같은 점수 → 평균 = 점수
  await page.locator('.pkg-stats .pkg-stat', { hasText: '쓰기 암송률' }).getByText(`평가한 문장 ${pkgSents.length}/${pkgSents.length}`).waitFor();
  await page.goto(base + '#/');
  await page.locator('.pkg-card').first().waitFor();
  // 라이브러리 카드의 암송률 가로 막대(말하기 기준, role=meter): 목록 첫 쪽에 있을 때. 쓰기만 평가 → 쓰기 × 80%
  const rateEl = page.locator(`[data-rates-for="${pkgId}"]`);
  const recPct = Math.min(100, Math.round(evScore * 0.8));
  if (await rateEl.count()) {
    await rateEl.locator(`.pkg-rate.recite [role=meter][aria-valuenow="${recPct}"]`).waitFor();
    const w = await rateEl.locator('.pkg-rate.recite .pkg-rate-fill').evaluate((e) => e.style.width);
    if (w !== `${recPct}%`) fail('라이브러리 암송률 막대 너비 ' + w);
    await page.locator(`[data-stat-for="${pkgId}"]`).getByText(/학습 /).waitFor();
    await rateEl.locator('xpath=ancestor::article').screenshot({ path: `${OUT}/78b-library-rates.png` });
  }
  // 평가 중간 저장·이어 하기: 한 문장씩 → 1문장 끝내고 나감 → 이어서 하기 → 2번째 문장부터 → 끝나면 같은 평가로 전체 저장
  {
    await page.goto(base + `#/pkg/${pkgId}/learn/eval`);
    await page.getByRole('radio', { name: '한 문장씩' }).click();
    await page.getByRole('link', { name: '쓰기 평가', exact: true }).click();
    await page.locator('#eval-write').fill(pkgSents[0].text);
    await page.getByRole('button', { name: '제출' }).click();
    await page.getByRole('button', { name: '다음 ›', exact: true }).click();
    await page.getByText(`문장 2 / ${pkgSents.length}`).waitFor();
    await page.getByRole('link', { name: '학습 종료' }).click();
    await page.getByRole('heading', { name: '하던 평가가 있어요' }).waitFor();
    await page.locator('.eval-resume').getByText(`1/${pkgSents.length} 단위 저장됨`).waitFor();
    if (!(await page.locator('.eval-resume').getByRole('link', { name: '처음부터' }).count())) fail('STA-009: 처음부터 버튼 없음');
    await page.locator('.eval-hist li').first().getByText(`진행 중 1/${pkgSents.length}`).waitFor();
    await page.screenshot({ path: `${OUT}/78c-eval-resume.png`, fullPage: true });
    await page.getByRole('link', { name: '이어서 하기' }).click();
    await page.getByText(`문장 2 / ${pkgSents.length}`).waitFor();
    for (let i = 1; i < pkgSents.length; i++) {
      await page.locator('#eval-write').fill(pkgSents[i].text);
      await page.getByRole('button', { name: '제출' }).click();
      await page.getByRole('button', { name: i < pkgSents.length - 1 ? '다음 ›' : '단계 완료 ›', exact: true }).click();
    }
    await page.getByText('평가 완료 · 이번 점수 100%').waitFor();
    const ev2 = await idb((db) => new Promise((res) => { db.transaction('learning_history').objectStore('learning_history').getAll().onsuccess = (e) => res(e.target.result.filter((r) => r.eval_id)); })).then((rs) => rs.filter((r) => r.eval_id !== evRecs[0].eval_id));
    if (new Set(ev2.map((r) => r.eval_id)).size !== 1 || ev2.length !== pkgSents.length || ev2.some((r) => r.result_json.eval_units !== pkgSents.length))
      fail('평가 이어 하기 이력 ' + JSON.stringify(ev2.map((r) => [r.eval_id, r.target_ids.length, r.result_json.eval_units])));
    await page.goto(base + `#/pkg/${pkgId}/learn/eval`);
    await page.locator('.eval-hist li').first().waitFor();
    if (await page.getByRole('heading', { name: '하던 평가가 있어요' }).count()) fail('평가 이어 하기: 끝난 평가가 미완료로 남음');
  }
  // 복습 일정(SRS-STA-006): 방금 쓰기 100% + 같은 점수의 말하기 평가 이력(복제) → 암송률 100% = 암송 완료, 오늘 학습했으니 다음 복습은 7일 뒤
  await idb((db) => new Promise((res) => {
    const tx = db.transaction('learning_history', 'readwrite');
    const os = tx.objectStore('learning_history');
    os.getAll().onsuccess = (e) => {
      const last = e.target.result.filter((r) => r.eval_kind === 'write' && r.score === 100);
      for (const r of last) os.put({ ...r, id: r.id + '-sp', eval_id: r.eval_id + '-sp', eval_kind: 'speak' });
    };
    tx.oncomplete = () => res(true);
  }));
  await page.goto(base + `#/pkg/${pkgId}/learn/review`);
  await page.locator('.review-plan .chip', { hasText: '암송 완료' }).waitFor();
  await page.locator('.review-plan').getByText(/오늘 학습함 · 다음 복습/).waitFor();
  // 시간 경과 모의: 이 패키지 이력을 8일 전으로 당긴다 → 라이브러리 "복습 필요"·홈 복습 카드 → 복습 탭(끝나면 되돌린다)
  const shiftPkgHistory = (days) => idb((db, { pkgId, days }) => new Promise((res) => {
    const tx = db.transaction(['learning_history', 'contents'], 'readwrite');
    tx.objectStore('contents').getAll().onsuccess = (e) => {
      const cids = new Set(e.target.result.filter((c) => c.package_id === pkgId).map((c) => c.id));
      tx.objectStore('learning_history').getAll().onsuccess = (e2) => {
        const mv = (iso) => (iso ? new Date(new Date(iso).getTime() + days * 86400000).toISOString() : iso);
        for (const r of e2.target.result) if (r.package_id === pkgId || cids.has(r.content_id)) tx.objectStore('learning_history').put({ ...r, started_at: mv(r.started_at), ended_at: mv(r.ended_at) });
      };
    };
    tx.oncomplete = () => res(true);
  }), { pkgId, days });
  await shiftPkgHistory(-8);
  await page.goto(base + '#/');
  await page.reload();
  await page.locator('.review-card').getByText('복습할 패키지 1개').waitFor();
  const dueBadge = page.locator(`[data-review-for="${pkgId}"] .review-due`);
  if (await page.locator(`[data-review-for="${pkgId}"]`).count()) {
    await dueBadge.waitFor();
    await page.locator(`[data-review-for="${pkgId}"]`).getByText('마지막 학습 8일 전').waitFor();
    await page.locator(`[data-review-for="${pkgId}"]`).locator('xpath=ancestor::article').screenshot({ path: `${OUT}/79a-library-review.png` });
  }
  await page.screenshot({ path: `${OUT}/79b-home-review.png`, fullPage: true });
  await page.locator('.review-card').getByRole('link', { name: '복습하기' }).click();
  await page.locator('.review-plan .chip', { hasText: '복습 필요' }).waitFor();
  await page.locator('.review-plan').getByText('마지막 학습 8일 전 · 복습할 때예요').waitFor();
  await shiftPkgHistory(8);
  // 묶음 복습(SRS-STA-011): 모든 묶음 → 첫 묶음 쓰기 평가(일부만 써서 낮은 점수) → 복습할 묶음에 나온다
  await page.goto(base + `#/pkg/${pkgId}/learn/review`);
  await page.locator('.all-groups summary').click();
  const g1 = page.locator('.all-groups .group-item').first();
  const g1Ids = await page.evaluate(async (id) => {
    const L = await import('/src/learning/index.js'); const D = await import('/src/document/index.js');
    const ctx = await D.loadPackageText(id); const doc = await D.loadDocument(ctx.doc.id);
    return L.smallGroupScopes(doc.items, D.structure.chapterLabel)[0].sentenceIds;
  }, pkgId);
  await g1.getByRole('link', { name: /쓰기 평가$/ }).click();
  await page.locator('.study-head h1').getByText(/#1/).waitFor();
  await page.locator('#eval-write').fill(pkgSents.find((x) => x.id === g1Ids[0]).text.split(' ').slice(0, 2).join(' '));
  await page.getByRole('button', { name: '제출' }).click();
  await page.getByRole('button', { name: '단계 완료 ›', exact: true }).click();
  await page.getByText(/평가 완료 · 이번 점수 \d+%/).waitFor();
  const gRecs = await idb((db, scope) => new Promise((res) => { db.transaction('learning_history').objectStore('learning_history').getAll().onsuccess = (e) => res(e.target.result.filter((r) => r.result_json?.eval_scope_id === scope)); }), `grp:${g1Ids[0]}`);
  if (gRecs.length !== 1 || JSON.stringify(gRecs[0].target_ids) !== JSON.stringify(g1Ids) || gRecs[0].score >= 80) fail('STA-011: 묶음 평가 이력 ' + JSON.stringify(gRecs.map((r) => [r.target_ids.length, r.score])));
  // 암송률은 말하기 기준: 앞서 복제한 말하기 100%가 있으니 쓰기만 낮으면 복습할 묶음이 아니다 → 같은 점수의 말하기 묶음 평가(복제)를 넣는다.
  await page.getByRole('link', { name: '복습 탭으로' }).click();
  await page.locator('#rg-h').getByText('복습할 묶음 0').waitFor();
  await idb((db, id) => new Promise((res) => {
    const tx = db.transaction('learning_history', 'readwrite');
    const os = tx.objectStore('learning_history');
    os.get(id).onsuccess = (e) => { const r = e.target.result; os.put({ ...r, id: r.id + '-sp', eval_id: r.eval_id + '-sp', eval_kind: 'speak' }); };
    tx.oncomplete = () => res(true);
  }), gRecs[0].id);
  await page.reload();
  await page.locator('#rg-h').getByText(/복습할 묶음 [1-9]/).waitFor();
  await page.screenshot({ path: `${OUT}/79c-pkg-review.png`, fullPage: true });
  // 자주 틀리는 문장(위 평가에서 미달) → 보기 → 듣기 → 말하기 → 쓰기
  await page.locator('.wrong-item').first().waitFor();
  const nWrong = await page.locator('.wrong-item').count();
  for (let i = 1; i < nWrong; i++) await page.locator('.wrong-item').nth(i).locator('input[type=checkbox]').uncheck();
  await page.getByRole('button', { name: '1문장 연습 시작' }).click();
  await page.locator('.practice-stages li.now', { hasText: '보기' }).waitFor();
  await page.screenshot({ path: `${OUT}/79-pkg-practice.png` });
  await page.getByRole('button', { name: '다음 단계로' }).click();
  await page.locator('.practice-stages li.now', { hasText: '듣기' }).waitFor();
  if (!(await page.locator('.practice-text.hidden-text').count())) fail('패키지 복습: 듣기 단계에서 문장이 보임');
  await page.getByRole('button', { name: '다음 단계로' }).click();
  await page.locator('.practice-stages li.now', { hasText: '말하기' }).waitFor();
  await page.getByRole('button', { name: '말하기 대신 쓰기' }).or(page.getByRole('button', { name: /녹음/ })).first().waitFor();
  // 없앤 복습 탭 주소는 홈으로
  await page.goto(base + '#/review');
  await page.getByRole('heading', { name: '라이브러리' }).waitFor();
  await page.goto(base + '#/');

  // ---------- 암송 콘텐츠 자동 생성(SRS-CNT-020)·해석·숨김 회차·자동 듣기·넘어가기(CNT-009)·묶음 녹음 시간(SPK-002) ----------
  {
    const P = (n, w) => Array.from({ length: n }, (_, i) => `Line ${i + 1} of this part has ${'many words '.repeat(w)}inside.`).join(' ');
    const autoText = ['Chapter 1: Grace', '', P(3, 8), '', P(2, 6), '', 'Short one.', '', 'Chapter 2: Faith', '', ...Array.from({ length: 12 }, () => [P(4, 10), '']).flat()].join('\n');
    await page.goto(base + '#/register');
    await page.locator('#reg-text').fill(autoText);
    await page.locator('#reg-title').fill('Auto build');
    const cr = page.locator('#rp-text label.toggle input');
    if (await cr.count() && !(await cr.isChecked())) await cr.check();
    await page.getByRole('button', { name: '등록', exact: true }).click();
    await page.locator('.reader .s').first().waitFor();
    const autoPkg = await page.evaluate(async () => {
      const d = await import('/src/data/index.js');
      const docs = await d.getAll(d.STORES.documents);
      const doc = docs.find((x) => x.title === 'Auto build');
      return (await d.getAll(d.STORES.packages)).find((x) => x.document_id === doc.id).id;
    });
    await page.goto(base + `#/pkg/${autoPkg}/edit`);
    await page.getByRole('button', { name: '새 콘텐츠' }).click();
    await page.getByRole('button', { name: /자동 생성/ }).click();
    const prev = page.locator('.auto-preview');
    await prev.getByText(/^3개 중 3개 선택/).waitFor();
    const prevItems = await prev.locator('li').allInnerTexts();
    if (!/^Chapter 1 Grace[\s\S]*묶음 2개 · 21단계/.test(prevItems[0]) || !/^Chapter 2 Faith \(1\/2\)[\s\S]*묶음 6개 · 57단계/.test(prevItems[1]) || !/^Chapter 2 Faith \(2\/2\)/.test(prevItems[2])) fail('CNT-020: 미리 보기 ' + JSON.stringify(prevItems));
    const bigIn = page.locator('.auto-fields input').first();
    await bigIn.fill('1500'); await bigIn.press('Tab');
    await prev.getByText(/^2개 중 2개 선택/).waitFor();
    await bigIn.fill('1000'); await bigIn.press('Tab');
    await prev.getByText(/^3개 중 3개 선택/).waitFor();
    await page.screenshot({ path: `${OUT}/79-auto-build.png` });
    await page.getByRole('button', { name: '만들기' }).click();
    await page.getByText('암송 콘텐츠 3개를 만들었습니다.').waitFor();
    await page.waitForFunction(() => document.querySelectorAll('.content-card .content-name').length === 3, null, { timeout: 5000 }).catch(() => {});
    const names = await page.locator('.content-card .content-name').allInnerTexts();
    if (names.join('|') !== 'Chapter 1 Grace|Chapter 2 Faith (1/2)|Chapter 2 Faith (2/2)') fail('CNT-020: 목록 순서 ' + names.join('|'));
    const autoC = await page.evaluate(async (pk) => {
      const d = await import('/src/data/index.js');
      const L = await import('/src/learning/index.js');
      const cs = (await d.getAll(d.STORES.contents)).filter((c) => c.package_id === pk).sort((a, b) => a.auto.index - b.auto.index);
      return Promise.all(cs.map(async (c) => { const comp = await L.loadComposition(c.id); return { id: c.id, status: c.status, auto: c.auto, steps: comp.steps.map((x) => ({ id: x.id, type: x.step_type, ids: x.sentence_ids })) }; }));
    }, autoPkg);
    if (autoC.length !== 3 || autoC.some((c) => c.status !== 'done') || autoC.map((c) => c.steps.length).join() !== '21,57,57') fail('CNT-020: 저장 ' + JSON.stringify(autoC.map((c) => [c.status, c.steps.length])));
    await page.goto(base + `#/pkg/${autoPkg}/learn`);
    await page.getByText('Chapter 2 Faith (2/2)').waitFor();
    // 3단계: 듣고 따라 말하기(문장마다 원문·해석을 보며 따라 읽기 2번)
    // 재생 순서를 세려고 가짜 브라우저 음성으로 바꾼다(앞 시험에서 기기 내 음성을 골랐을 수 있다).
    const prevVoice = await page.evaluate(() => import('/src/data/index.js').then(async (d) => { const v = [d.getSetting('voice.provider'), d.getSetting('voice.voiceName')]; await d.setSetting('voice.provider', 'webspeech'); await d.setSetting('voice.voiceName', ''); return v; }));
    await page.evaluate(() => { window.__spoken = []; window.__ttsDelay = 500; });
    await page.evaluate(() => localStorage.removeItem('recitation.study.translate'));
    await page.goto(base + `#/study/${autoC[0].id}/3`);
    await page.getByRole('button', { name: '해석 보기' }).waitFor();
    if (await page.locator('.study-text .s-tr').count()) fail('CNT-009: 해석은 기본으로 숨겨야 함');
    await page.getByRole('button', { name: '해석 보기' }).click();
    await page.locator('.study-text .s-tr .s-tr-text', { hasText: '[번역] Line 1 of this part' }).waitFor({ timeout: 8000 });
    await page.screenshot({ path: `${OUT}/80-auto-follow.png` });
    if ((await page.locator('.study-text .s').count()) !== 1) fail('LRN-001: 문장별 단위는 지금 문장 하나만 보여야 함');
    // 단계 안내(무엇을 할지 미리)와 회차 안내, 따라 말하기에는 녹음 없음
    await page.locator('.step-guide', { hasText: '따라' }).waitFor();
    if (await page.getByText('따라 읽은 음성 녹음').count()) fail('따라 말하기 단계에 녹음 토글이 있으면 안 됨');
    await page.getByText('따라 말하기 2/2').first().waitFor({ timeout: 10000 });
    if (!(await page.locator('.study-text').getByText('Line 1 of this part').count())) fail('CNT-020: 따라 말하기 2회차도 원문을 보여야 함(v0.30.0)');
    await page.screenshot({ path: `${OUT}/81-auto-follow2.png` });
    await page.waitForFunction(() => window.__spoken.filter((x) => x.startsWith('Line 1 of')).length >= 2, null, { timeout: 8000 }).catch(() => {});
    const first = await page.evaluate(() => window.__spoken.filter((x) => x.startsWith('Line 1 of')).length);
    if (first !== 2) fail('CNT-009: 따라 읽기 2회 = 2회 재생이어야 함: ' + first);
    // 2단계: 끊어 읽기 해석 — 구절마다 영어 → 우리말 뜻, 끝으로 문장 전체
    await page.evaluate(() => { window.__ttsDelay = 30; window.__spoken = []; });
    await page.goto(base + `#/study/${autoC[0].id}/2`);
    await page.getByRole('heading', { name: /^2단계 · 묶음 1 · 끊어 읽기 해석/ }).waitFor();
    await page.locator('.lecture .chunk .chunk-ko', { hasText: '[번역]' }).first().waitFor({ timeout: 10000 });
    const chunkN = await page.locator('.lecture .chunk').count();
    if (chunkN < 2) fail('CNT-020: 끊어 읽기 구절 ' + chunkN);
    await page.waitForFunction(() => window.__spoken.some((x) => x.startsWith('Line 1 of') && x.endsWith('inside.') && x.length > 60), null, { timeout: 10000 })
      .catch(async () => fail('CNT-020: 끊어 읽기 끝에 문장 전체 재생 없음 ' + JSON.stringify(await page.evaluate(() => window.__spoken.slice(0, 6)))));
    await page.screenshot({ path: `${OUT}/81a-auto-chunks.png` });
    await page.evaluate(() => { window.__ttsDelay = 500; });
    // 7단계: 묶음 보며 듣기 — 모든 문장을 작은 글씨로, 읽는 문장은 파란 글자로 따라간다
    await page.goto(base + `#/study/${autoC[0].id}/7`);
    await page.locator('.study-sentences.bundle .s.now', { hasText: /^Line 2 of/ }).waitFor({ timeout: 8000 });
    const bund = await page.evaluate(() => {
      const p = document.querySelector('.study-sentences.bundle');
      const now = p.querySelector('.s.now');
      return { n: p.querySelectorAll('.s').length, size: getComputedStyle(p).fontSize, nowColor: getComputedStyle(now).color, otherColor: getComputedStyle(p.querySelector('.s:not(.now)')).color };
    });
    if (bund.n < 2 || bund.size !== '18px' || bund.nowColor === bund.otherColor) fail('LRN-001: 묶음 표시 ' + JSON.stringify(bund));
    await page.screenshot({ path: `${OUT}/81b-auto-bundle.png` });
    await page.getByText('이번에는 원문 없이 들어요').waitFor({ timeout: 10000 });
    if (await page.locator('.study-text').getByText('Line 1 of this part').count()) fail('CNT-009: 숨김 회차에 원문 노출');
    await page.screenshot({ path: `${OUT}/81c-auto-hidden.png` });
    await page.evaluate(() => { window.__ttsDelay = 30; window.__spoken = []; });
    // 4단계: 묶음 1 문장 해석 보고 쓰기(문장 순환, v0.48.0) — 원문 대신 해석 단서, 자동 재생 없이 바로 쓰기 칸
    await page.goto(base + `#/study/${autoC[0].id}/4`);
    await page.getByRole('heading', { name: /^4단계 · 묶음 1 · 문장 해석 보고 쓰기/ }).waitFor();
    await page.locator('.eval-cue .tr-cue').waitFor({ timeout: 6000 }).catch(() => fail('CNT-020: 해석 보고 쓰기에 해석 단서 없음'));
    await page.locator('#eval-write').waitFor({ timeout: 4000 });
    if (await page.locator('.eval-cue').getByText(/^Line 1 of/).count()) fail('CNT-020: 해석 보고 쓰기에 원문 노출');
    await page.locator('#eval-write').fill('nothing here');
    await page.getByRole('button', { name: '제출' }).click();
    await page.getByRole('button', { name: '넘어가기 ›' }).click();
    // 5단계: 같은 문장을 아무것도 안 보고 들은 뒤 쓰기(자동 1회 재생)
    await page.getByRole('heading', { name: /^5단계 · 묶음 1 · 문장 듣고 안 보고 쓰기/ }).waitFor({ timeout: 6000 }).catch(() => fail('CNT-020: 해석 보고 쓰기 다음은 같은 문장 듣고 쓰기'));
    await page.locator('#eval-write').waitFor({ timeout: 6000 });
    await page.waitForFunction(() => window.__spoken.some((x) => x.startsWith('Line 1 of')), null, { timeout: 4000 }).catch(() => fail('CNT-009: 자동 1회 재생 안 됨'));
    if (await page.locator('.eval-cue .study-sentences.preview, .eval-cue .tr-cue').count()) fail('CNT-020: 듣고 쓰기에 원문·해석 노출');
    if (!(await page.getByRole('button', { name: '음성 1회 사용함' }).isDisabled())) fail('CNT-009: 자동 재생 후 1회 듣기 사용 표시 없음');
    await page.locator('#eval-write').fill('nothing here');
    await page.getByRole('button', { name: '제출' }).click();
    await page.getByRole('button', { name: '넘어가기 ›' }).click();
    await page.getByRole('heading', { name: /^6단계 · 묶음 1 ·/ }).waitFor({ timeout: 6000 }).catch(() => fail('CNT-020: 문장 쓰기 다음은 같은 문장 말하기 단계여야 함'));
    if (!/문장 1\/\d+ · 활동 6\/6/.test(await page.locator('#main').innerText())) fail('CNT-020: 문장 순환 진행 표시');
    // 마지막 묶음 콘텐츠의 마지막 단계(전체 듣고 말하기)를 마치면 전체 평가로 안내, 묶음 녹음 시간 연장
    const last = autoC[2];
    const lastIds = last.steps.at(-1).ids;
    await page.evaluate(async ([c, steps]) => {
      const L = await import('/src/learning/index.js');
      await L.saveProgress(c, { step_id: steps.at(-1), step_index: steps.length - 1, unit_index: 0, done_step_ids: steps.slice(0, -1), round: 1 });
    }, [last.id, last.steps.map((x) => x.id)]);
    const sttAll = await page.evaluate(async ([pk, ids]) => {
      const D = await import('/src/document/index.js');
      const ctx = await D.loadPackageText(pk);
      return ids.map((id) => ctx.byId.get(id).text).join(' ');
    }, [autoPkg, lastIds]);
    await page.goto(base + `#/study/${last.id}/57`);
    await page.getByRole('heading', { name: /^57단계 · 전체 듣고 말하기/ }).waitFor();
    const words = sttAll.split(/\s+/).length;
    const expectMax = Math.min(900, Math.floor(Math.round(words / 2.2 * 1.5 * 1000) / 1000));
    const mm = `${Math.floor(expectMax / 60)}:${String(expectMax % 60).padStart(2, '0')}`;
    await page.getByText(mm, { exact: false }).first().waitFor({ timeout: 3000 }).catch(() => fail(`SPK-002: 묶음 녹음 시간 ${mm} 표시 없음`));
    await page.evaluate((txt) => { window.__sttText = txt; }, sttAll);
    await page.getByRole('button', { name: '녹음 시작' }).click();
    await page.locator('.rec-time').waitFor();
    await page.waitForTimeout(800);
    await page.getByRole('button', { name: '녹음 종료 후 제출' }).click();
    await page.getByText(/통과\(기준 80%\)/).waitFor({ timeout: 8000 });
    await page.getByRole('button', { name: '단계 완료 ›', exact: true }).click();
    await page.getByText('모든 묶음을 마쳤어요').waitFor();
    if ((await page.getByRole('link', { name: '전체 평가하러 가기' }).getAttribute('href')) !== `#/pkg/${autoPkg}/learn/eval`) fail('CNT-020 ⑤: 평가 안내 링크');
    const wide = await page.evaluate(() => document.scrollingElement.scrollWidth - innerWidth);
    if (wide > 1) fail(`학습 화면 가로 넘침 ${wide}px(단계 줄 완료 표시)`);
    await page.screenshot({ path: `${OUT}/82-auto-finish.png` });
    // 큰 묶음 골라 만들기: 이미 만든 장은 "이미 있음"으로 선택 해제, 하나만 골라 만든다
    await page.goto(base + `#/pkg/${autoPkg}/edit`);
    await page.getByRole('button', { name: '새 콘텐츠' }).click();
    await page.getByRole('button', { name: /자동 생성/ }).click();
    await prev.getByText(/^3개 중 0개 선택/).waitFor();
    if ((await prev.getByText('이미 있음').count()) !== 3) fail('CNT-020: 이미 만든 장 표시');
    await prev.locator('li').nth(0).getByRole('checkbox').check();
    await prev.getByText(/^3개 중 1개 선택/).waitFor();
    await page.screenshot({ path: `${OUT}/82b-auto-pick.png` });
    await page.getByRole('button', { name: '만들기' }).click();
    await page.getByText('암송 콘텐츠 1개를 만들었습니다.').waitFor();
    await page.waitForFunction(() => document.querySelectorAll('.content-card').length === 4, null, { timeout: 5000 }).catch(() => {});
    const pickedNames = await page.locator('.content-card .content-name').allInnerTexts();
    if (pickedNames.length !== 4 || pickedNames.filter((x) => x === 'Chapter 1 Grace').length !== 2) fail('CNT-020: 고른 장만 생성 ' + pickedNames.join('|'));
    await page.evaluate(([p, n]) => import('/src/data/index.js').then(async (d) => { await d.setSetting('voice.provider', p); await d.setSetting('voice.voiceName', n); }), prevVoice);
  }

  // ---------- S8 접근성·사용성 점검(USA-003/004/007, 외부 도구 없음) ----------
  // 화면마다: 이름 없는 조작 요소, 모바일 터치 대상 48×48px 미만(USA-004 ①), 글자 대비 4.5:1(큰 글자 3:1) 미만(USA-007 ④), 중복 id, lang.
  const audit = (label) => page.evaluate((screen) => {
    const out = [];
    const vis = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && !el.closest('[hidden],[aria-hidden="true"]'); };
    const desc = (el) => `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/).join('.') : ''} "${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 30)}"`;
    const nameOf = (el) => {
      if (el.getAttribute('aria-label')) return el.getAttribute('aria-label');
      const lb = el.getAttribute('aria-labelledby');
      if (lb) return lb.split(' ').map((id) => document.getElementById(id)?.textContent || '').join(' ').trim();
      if (el.labels?.length) return [...el.labels].map((l) => l.textContent).join(' ').trim();
      if (el.closest('label')) return el.closest('label').textContent.trim();
      return (el.textContent || el.getAttribute('title') || el.getAttribute('alt') || '').trim();
    };
    const ctrls = [...document.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=tab], [role=radio], summary')].filter(vis);
    for (const el of ctrls) if (!nameOf(el)) out.push(['name', desc(el)]);
    // 터치 대상: 체크박스·라디오는 감싼 label 크기, 문장 안 링크(인라인 텍스트)는 제외
    for (const el of ctrls) {
      let t = el;
      if (el.matches('input[type=checkbox], input[type=radio]')) t = el.closest('label') || el;
      if (t.matches('a') && getComputedStyle(t).display === 'inline') continue;
      if (t.closest('.reader')) continue; // 원문 문장(읽기 영역)은 문장 단위 대상
      if (t.matches('.pw, .blank-input')) continue; // 문장 안 단어 단위 버튼(인라인 대상, app.css 예외)
      const r = t.getBoundingClientRect();
      if (r.width < 47.5 || r.height < 47.5) out.push(['target', `${desc(t)} ${Math.round(r.width)}×${Math.round(r.height)}`]);
    }
    // 대비
    const rgb = (c) => { const m = c.match(/rgba?\\(([^)]+)\\)/); if (!m) return null; const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p[3] ?? 1 }; };
    const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
    const bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c && c.a > 0.9) return c; } return rgb(getComputedStyle(document.body).backgroundColor) || { r: 255, g: 255, b: 255 }; };
    const seen = new Set();
    for (const el of document.querySelectorAll('body *')) {
      if (!vis(el) || el.closest('svg')) continue;
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
      if (!own) continue;
      const cs = getComputedStyle(el);
      if (el.disabled || el.closest('[disabled],[aria-disabled="true"]')) continue;
      const fg = rgb(cs.color); if (!fg) continue;
      const bg = bgOf(el);
      const a = fg.a ?? 1;
      const mix = { r: fg.r * a + bg.r * (1 - a), g: fg.g * a + bg.g * (1 - a), b: fg.b * a + bg.b * (1 - a) };
      const [l1, l2] = [lum(mix), lum(bg)].sort((x, y) => y - x);
      const ratio = (l1 + 0.05) / (l2 + 0.05);
      const size = parseFloat(cs.fontSize); const bold = Number(cs.fontWeight) >= 700;
      const need = size >= 24 || (bold && size >= 18.66) ? 3 : 4.5;
      if (ratio < need - 0.01) { const k = desc(el) + ratio.toFixed(2); if (!seen.has(k)) { seen.add(k); out.push(['contrast', `${desc(el)} ${ratio.toFixed(2)}`]); } }
    }
    const ids = new Map();
    for (const el of document.querySelectorAll('[id]')) ids.set(el.id, (ids.get(el.id) || 0) + 1);
    for (const [id, n] of ids) if (n > 1) out.push(['dupId', id]);
    if (document.documentElement.lang !== 'ko') out.push(['lang', document.documentElement.lang]);
    return out.map(([k, v]) => `${screen} ${k}: ${v}`);
  }, label);
  const a11y = [];
  const auditAt = async (hash, label, ready) => {
    await page.goto(base + hash);
    await ready();
    await page.waitForTimeout(200);
    a11y.push(...await audit(label));
  };
  const firstDoc = await page.evaluate(async () => (await (await import('/src/document/index.js')).listPackages())[0]);
  const screensA11y = [
    ['#/', 'home', () => page.getByRole('heading', { name: '라이브러리' }).waitFor()],
    ['#/settings', 'settings', () => page.getByRole('heading', { name: '저장 공간' }).waitFor()],
    [`#/doc/${firstDoc.doc.id}`, 'viewer', () => page.locator('.reader .s').first().waitFor()],
    [`#/pkg/${firstDoc.pkg.id}/learn/recitation`, 'learn', () => page.locator('#main .learn-card, #main .empty').first().waitFor()],
    [`#/pkg/${firstDoc.pkg.id}/edit`, 'contents', () => page.locator('#main .card, #main .page').first().waitFor()],
    [`#/pkg/${firstDoc.pkg.id}/learn/review`, 'review', () => page.locator('#rp-h').waitFor()],
    ['#/stats', 'growth', () => page.locator('.growth-level').waitFor()],
    ['#/stats/detail', 'stats', () => page.locator('.card').first().waitFor()],
    ['#/words', 'words', () => page.locator('.vocab-list').waitFor()],
    ['#/words/dict', 'userDict', () => page.locator('.vocab-list .udict-item').first().waitFor()],
    ['#/register', 'register', () => page.locator('#reg-text').waitFor()],
    ['#/settings/data', 'erase', () => page.locator('.card').first().waitFor()],
    ['#/settings/audio', 'audio', () => page.locator('.page').first().waitFor()],
    ['#/settings/licenses', 'licenses', () => page.locator('.license-item').first().waitFor()],
  ];
  for (const modeA of ['light', 'dark']) {
    await setS('display.colorMode', modeA);
    for (const [hash, label, ready] of screensA11y) await auditAt(hash, `${modeA}/${label}`, ready);
  }
  await setS('display.colorMode', 'system');
  // PRF-001 ①(PC 참고값): 주요 화면 12종 × 5회 전환. 이전 화면 요소가 사라지고 새 화면의 준비 요소가 보일 때까지.
  const navMs = [], navBy = {};
  writeFileSync(`${OUT}/a11y.txt`, a11y.join('\n'));
  for (let r = 0; r < 5; r++) {
    for (const [hash, label, ready] of screensA11y) {
      await page.evaluate(() => document.querySelector('#main')?.firstElementChild?.setAttribute('data-stale', ''));
      const t0 = Date.now();
      await page.evaluate((hh) => { location.hash = hh; }, hash);
      await page.waitForFunction(() => !document.querySelector('#main [data-stale]'));
      await ready();
      navMs.push(Date.now() - t0);
      (navBy[label] ||= []).push(Date.now() - t0);
    }
  }
  navMs.sort((x, y) => x - y);
  const navP95 = navMs[Math.ceil(navMs.length * 0.95) - 1];
  console.log(`화면 전환(PC, ${navMs.length}회): 중앙값 ${navMs[navMs.length >> 1]}ms, 95백분위 ${navP95}ms`);
  console.log('  화면별 최대 ms:', Object.entries(navBy).map(([k, v]) => `${k} ${Math.max(...v)}`).join(', '));
  if (navP95 > 1000) fail('PRF-001 ①: 화면 전환 95백분위 ' + navP95 + 'ms');
  writeFileSync(`${OUT}/a11y.txt`, a11y.join('\n'));
  console.log(`접근성 점검: 화면 ${screensA11y.length}×2, 위반 ${a11y.length}`);
  if (a11y.length) fail(`접근성 위반 ${a11y.length}건(a11y.txt): ` + a11y.slice(0, 8).join(" | "));

  // ---------- 지원 끝낸 기기 내 모델 정리(예전 Kokoro 설치분): 앱 시작 때 레코드·파일 삭제, 고른 음성은 브라우저 음성으로 ----------
  await page.evaluate(async () => {
    const d = await import('/src/data/index.js');
    await d.put(d.STORES.voiceModels, { id: 'kokoro-82m-v1.0-q8', kind: 'tts', name: 'Kokoro', locale: 'en-US', installed_at: Date.now() });
    const root = await navigator.storage.getDirectory();
    const dir = await (await root.getDirectoryHandle('models', { create: true })).getDirectoryHandle('kokoro-82m-v1.0-q8', { create: true });
    const w = await (await dir.getFileHandle('model_quantized.onnx', { create: true })).createWritable();
    await w.write(new Uint8Array(16)); await w.close();
    await d.setSetting('voice.provider', 'piper');
    await d.setSetting('voice.voiceName', 'kokoro-82m-v1.0-q8/af_heart');
  });
  await page.goto(base + '#/settings');
  await page.reload();
  await page.locator('.voice-list').waitFor();
  const pruned = await page.evaluate(async () => {
    const d = await import('/src/data/index.js');
    const models = await (await navigator.storage.getDirectory()).getDirectoryHandle('models');
    let dirGone = false;
    try { await models.getDirectoryHandle('kokoro-82m-v1.0-q8'); } catch { dirGone = true; }
    return { iso: self.crossOriginIsolated, rec: !!(await d.get(d.STORES.voiceModels, 'kokoro-82m-v1.0-q8')), dirGone, provider: d.getSetting('voice.provider'), name: d.getSetting('voice.voiceName') };
  });
  if (!pruned.iso) fail('교차 출처 격리 안 됨(멀티스레드 합성 불가)');
  if (pruned.rec || !pruned.dirGone || pruned.provider !== 'webspeech' || pruned.name !== '') fail('지원 끝낸 모델 정리 ' + JSON.stringify(pruned));
  if (await page.locator('.voice-list').getByText('Kokoro').count()) fail('음성 목록에 Kokoro가 남음');
  // VCE-007: 합성이 늦으면 "음성 합성 중… n%" 표시 → 끝나면 사라짐(새로 연 화면 = 모델 적재부터, 처음 쓰는 속도 = 캐시 없음)
  await page.evaluate(async () => {
    const d = await import('/src/data/index.js');
    await d.setSetting('voice.provider', 'piper');
    await d.setSetting('voice.voiceName', 'piper-en_US-ljspeech-medium');
    await d.setSetting('voice.rate', 0.9);
  });
  await page.goto(base + `#/doc/${gid}`);
  await page.reload();
  await page.locator('.reader .s').first().waitFor();
  await page.locator('.reader .s').nth(0).click();
  await selPlay();
  const ttsWait = page.locator('.tts-wait:not([hidden])');
  await ttsWait.waitFor({ timeout: 5000 });
  await ttsWait.getByText(/음성 (합성 중|모델 불러오는 중)…/).waitFor();
  await page.screenshot({ path: `${OUT}/42c-tts-wait.png` });
  // 남은 시간(약 n초 남음)은 적재·합성 단계에서 보인다(Piper는 합성이 짧아 못 볼 수도 있음): 같은 단계에서 늘지 않는지 확인
  const pcts = [];
  let lastPhase = '';
  while (await ttsWait.count()) {
    const txt = (await ttsWait.locator('.tts-wait-pct').textContent().catch(() => '')) || '';
    // 같은 대기의 같은 단계 안에서만 비교한다(다음 문장 합성은 새 대기 data-seq — 남은 시간을 새로 센다).
    const ph = ((await ttsWait.locator('.tts-wait-label').textContent().catch(() => '')) || '') + '|' + ((await ttsWait.getAttribute('data-seq').catch(() => '')) || '');
    if (ph !== lastPhase) { pcts.length = 0; lastPhase = ph; }
    const m = /^약 (\d+)초 남음$/.exec(txt);
    if (m) pcts.push(Number(m[1]));
    await page.waitForTimeout(100);
  }
  if (pcts.some((v, i) => i && v > pcts[i - 1])) fail('VCE-007: 남은 시간이 늘어남 ' + pcts.join(','));
  await page.locator('.tts-wait').waitFor({ state: 'hidden', timeout: 60000 });
  await page.locator('.selbar').getByRole('button', { name: '선택 해제' }).click();
  const [pctA, pctB] = [pcts[0] ?? '-', pcts.at(-1) ?? '-'];
  console.log('합성 대기 표시: 남은 초', pctA, '→', pctB);
  await page.evaluate(async () => { const d = await import('/src/data/index.js'); await d.setSetting('voice.rate', 1); });

  // ---------- S7 데이터 삭제(SRS-SEC-009) ----------
  const countAll = (names) => idb((db, ns) => new Promise((res) => {
    const out = {};
    const tx = db.transaction(ns);
    for (const n of ns) tx.objectStore(n).getAll().onsuccess = (e) => { out[n] = e.target.result; };
    tx.oncomplete = () => res(out);
  }), names);
  const opfsList = () => page.evaluate(async () => {
    const out = [];
    const walk = async (dir, p) => { for await (const [n, hd] of dir.entries()) { if (hd.kind === 'directory') await walk(hd, `${p}${n}/`); else out.push(p + n); } };
    await walk(await navigator.storage.getDirectory(), '');
    return out;
  });
  const recMetas = async () => (await countAll(['file_meta'])).file_meta.filter((m) => m.opfs_path.startsWith('recordings/'));
  const confirmDel = async (btn = '삭제') => { await page.getByRole('alertdialog').getByRole('button', { name: btn, exact: true }).click(); await page.getByRole('alertdialog').waitFor({ state: 'detached' }); };
  // 녹음 준비: 학습 녹음이 보존 정책으로 지워졌을 수 있어 시험용 녹음 2개를 만든다(단계 소유)
  await page.evaluate(async () => {
    const d = await import('/src/data/index.js');
    for (let i = 0; i < 2; i++) await d.saveFile('recordings', new Blob([new Uint8Array(2048 + i)], { type: 'audio/webm' }), { ownerType: 'content_step', ownerId: 'smoke-step' });
  });
  await page.goto(base + '#/settings');
  await page.getByRole('link', { name: /데이터 삭제/ }).click();
  let recs0 = await recMetas();
  await page.locator('#rec-total').filter({ hasText: `녹음 ${recs0.length}개` }).waitFor();
  await page.screenshot({ path: `${OUT}/65-data-erase.png`, fullPage: true });
  // ① 녹음 개별 삭제: 파일·메타 모두 제거
  await page.getByText(`녹음 ${recs0.length}개 보기`).click();
  const oneRec = recs0[0];
  await page.locator(`.audio-item input[value="${oneRec.id}"]`).check();
  await page.getByRole('button', { name: '선택 삭제' }).click();
  await confirmDel();
  await page.locator('#rec-total').filter({ hasText: `녹음 ${recs0.length - 1}개` }).waitFor();
  if ((await recMetas()).some((m) => m.id === oneRec.id) || (await opfsList()).includes(oneRec.opfs_path)) fail('SEC-009 ①: 녹음 개별 삭제');
  // 녹음 기간 삭제(오늘 = 전부)
  const today = await page.evaluate(() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; });
  await page.locator('#rec-from').fill(today);
  await page.locator('#rec-to').fill(today);
  await page.getByRole('button', { name: '기간 삭제' }).first().click();
  await confirmDel();
  await page.locator('#rec-total').filter({ hasText: '녹음 0개' }).waitFor();
  if ((await recMetas()).length || (await opfsList()).some((p) => p.startsWith('recordings/'))) fail('SEC-009 ①: 녹음 기간 삭제 후 남음');
  // ② 학습 이력 콘텐츠별 삭제: 그 콘텐츠의 이력·시도만, 통계 요약 재계산, 숙련도는 남은 기록으로
  const H0 = await countAll(['learning_history', 'writing_attempts', 'speech_attempts', 'quiz_results', 'word_quiz_results', 'stat_daily', 'sentence_mastery']);
  const firstC = await page.locator('.erase-contents input').first().getAttribute('value');
  await page.locator('.erase-contents input').first().check();
  await page.getByRole('button', { name: '선택한 콘텐츠 이력 삭제' }).click();
  await confirmDel();
  await page.getByText(/학습 기록 \d+건을 삭제했어요/).waitFor();
  const H1 = await countAll(['learning_history', 'writing_attempts', 'speech_attempts', 'quiz_results', 'word_quiz_results', 'stat_daily', 'sentence_mastery']);
  const goneH = new Set(H0.learning_history.filter((h) => (h.content_id ?? '__review') === firstC).map((h) => h.id));
  if (!goneH.size || H1.learning_history.length !== H0.learning_history.length - goneH.size || H1.learning_history.some((h) => goneH.has(h.id))) fail('SEC-009 ①: 콘텐츠별 이력 ' + JSON.stringify({ gone: goneH.size, before: H0.learning_history.length, after: H1.learning_history.length }));
  for (const st of ['writing_attempts', 'speech_attempts', 'quiz_results']) if (H1[st].some((a) => goneH.has(a.history_id))) fail('SEC-009 ①: 시도 남음 ' + st);
  if (H1.word_quiz_results.length !== H0.word_quiz_results.length) fail('SEC-009: 콘텐츠별 삭제가 단어 결과를 지움');
  if (!H1.stat_daily.some((r) => r.key === '_built') || H1.stat_daily.some((r) => r.content_id === firstC)) fail('SEC-009: 통계 요약 재계산');
  // ② 기간 삭제(오늘): 오늘 시작한 이력·단어 결과만 지운다
  const dayR = await page.evaluate((d) => { const [y, m, dd] = d.split('-').map(Number); return [new Date(y, m - 1, dd).toISOString(), new Date(y, m - 1, dd + 1).toISOString()]; }, today);
  const inToday = (x) => x >= dayR[0] && x < dayR[1];
  await page.locator('#hist-from').fill(today);
  await page.locator('#hist-to').fill(today);
  await page.getByRole('button', { name: '기간 삭제' }).nth(1).click();
  await confirmDel();
  await page.getByText(/학습 기록 \d+건을 삭제했어요/).last().waitFor();
  const HP = await countAll(['learning_history', 'word_quiz_results']);
  const expectH = H1.learning_history.filter((h) => !inToday(h.started_at)).length;
  const expectW = H1.word_quiz_results.filter((w) => !inToday(w.created_at)).length;
  if (HP.learning_history.length !== expectH || HP.word_quiz_results.length !== expectW || HP.learning_history.some((h) => inToday(h.started_at))) fail('SEC-009: 기간 삭제 ' + JSON.stringify({ h: HP.learning_history.length, expectH, w: HP.word_quiz_results.length, expectW }));
  // ② 전체 삭제: 이력·시도·단어 결과 0, 숙련도·통계 비움, 단어 숙련도 초기화
  await page.locator('#hist-total').filter({ hasText: `학습 이력 ${expectH}건` }).waitFor();
  await page.getByRole('button', { name: '전체 삭제' }).nth(1).click();
  await confirmDel();
  await page.locator('#hist-total').filter({ hasText: '학습 이력 0건 · 단어 학습 결과 0건' }).waitFor();
  const H2 = await countAll(['learning_history', 'writing_attempts', 'speech_attempts', 'quiz_results', 'word_quiz_results', 'stat_daily', 'sentence_mastery', 'vocabulary']);
  if (H2.learning_history.length || H2.writing_attempts.length || H2.speech_attempts.length || H2.quiz_results.filter((q) => q.history_id).length || H2.word_quiz_results.length || H2.sentence_mastery.length) fail('SEC-009: 전체 삭제 후 남음 ' + JSON.stringify(Object.fromEntries(Object.entries(H2).map(([k, v]) => [k, v.length]))));
  if (H2.stat_daily.some((r) => r.key !== '_built') || H2.vocabulary.some((v) => v.mastery !== 0 || v.next_review_at !== v.created_at)) fail('SEC-009: 통계·단어 숙련도 초기화');
  console.log('데이터 삭제: 녹음', recs0.length, '이력', H0.learning_history.length, '(콘텐츠별', goneH.size, ')');
  // ④ 전체 초기화: 2단계 확인(문구 틀리면 진행 안 함) → 다시 불러오기 → 저장소 0건·OPFS 비어 있음(SEC-009 ②)
  // 다시 불러와 앱 연결만 남긴다(앱 연결은 onversionchange로 닫힘, 시험 도우미 idb는 쓸 때마다 닫는다).
  await page.reload();
  await page.getByRole('heading', { name: '전체 데이터 초기화' }).waitFor();
  await page.getByRole('button', { name: '전체 데이터 초기화' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '계속' }).click();
  await page.locator('#reset-word').fill('초기');
  await page.getByRole('alertdialog').getByRole('button', { name: '모두 지우기' }).click();
  await page.getByText('‘초기화’를 정확히 입력하세요.').waitFor();
  await page.screenshot({ path: `${OUT}/66-reset-confirm.png` });
  if (!(await countAll(['documents'])).documents.length) fail('SEC-009: 문구가 틀렸는데 지움');
  await page.locator('#reset-word').fill('초기화');
  const loaded = page.waitForEvent('load', { timeout: 20000 }).then(() => true, () => false);
  await page.getByRole('alertdialog').getByRole('button', { name: '모두 지우기' }).click();
  const toastSeen = page.locator('.toast').first().textContent({ timeout: 20000 }).catch(() => null);
  if (!(await loaded)) fail('SEC-009 ②: 초기화 후 다시 불러오지 않음 ' + (await toastSeen));
  await page.getByRole('heading', { name: '라이브러리' }).first().waitFor().catch(() => {});
  await page.waitForTimeout(500);
  const afterReset = await page.evaluate(() => new Promise((res) => {
    const r = indexedDB.open('recitation');
    r.onsuccess = () => {
      const db = r.result;
      const names = [...db.objectStoreNames];
      const tx = db.transaction(names);
      const out = {};
      for (const n of names) tx.objectStore(n).count().onsuccess = (e) => { out[n] = e.target.result; };
      tx.oncomplete = () => { db.close(); res(out); };
    };
  }));
  // 새 DB가 처음 만들 때 넣는 stat_daily '_built' 1행과 첫 실행 시각 설정은 초기 상태에 포함된다.
  // 초기화 뒤 다시 시작한 앱이 남기는 '시작 후 미리 준비' 로그(PRF-006)도 초기 상태다.
  const warmLogs = (await countAll(['logs'])).logs.filter((l) => l.message === 'warm-up done').length;
  const nonEmpty = Object.entries(afterReset).filter(([n, c]) => c && n !== 'settings' && !(n === 'stat_daily' && c === 1) && !(n === 'logs' && c === warmLogs));
  const leftSettings = (await countAll(['settings'])).settings.map((s) => s.key).filter((k) => !['notice.installedAt', 'help.tour.home'].includes(k)); // 초기화 뒤 홈 튜토리얼을 건너뛰면 저장됨
  const resetFiles = await opfsList();
  await page.screenshot({ path: `${OUT}/67-after-reset.png` });
  if (nonEmpty.length || leftSettings.length || resetFiles.length) fail('SEC-009 ②: 초기화 후 남음 ' + JSON.stringify({ nonEmpty, leftSettings, files: resetFiles }));
  console.log('전체 초기화: 저장소', Object.keys(afterReset).length, '개 모두 비어 있음, OPFS 파일 0');

  writeFileSync(`${OUT}/layout.txt`, layout.join('\n'));
  console.log('글자 배치 점검(layout.txt):', layout.filter((x) => x.startsWith('    ')).length + '건');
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
