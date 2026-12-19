/**
 * 앱 진입점: 설정 로드 → 테마 적용 → 음성 엔진 등록 → 라우팅 → 서비스 워커 등록.
 */
import { t } from './core/i18n.js';
import { startRouter } from './core/router.js';
import { IS_EMBED, sendToHost } from './core/embed.js';
import {
  APP_VERSION, loadSettings, getSetting, setSetting, onSettingChange, installLifecycleFlush, flushAll, applyRecordingRetention, cleanupBackupTemp, now, log, trimLogs,
  requestPersist, purgeRetiredSecrets,
} from './data/index.js';
import { toast } from './ui/components/feedback.js';
import { initAudio, warmAudio } from './audio/index.js';
import { setTranslateConsentHandler, warmDictionary, migrateVocabMeanings } from './words/index.js';
import { setReminderText, startReminderTimer } from './learning/index.js';
import { askTranslateConsent } from './ui/components/translateConsent.js';
import { mountTtsActivity } from './ui/components/ttsActivity.js';
import './ui/components/install.js'; // 설치 요청 이벤트(beforeinstallprompt)를 첫 화면 전부터 듣는다
import { showSplash, hideSplash, hideSplashWhenReady } from './ui/components/splash.js';
import { applyTheme, computeTheme } from './ui/theme.js';
import { createShell } from './ui/components/shell.js';
import { renderLibrary } from './ui/screens/library.js';
import { renderRegister } from './ui/screens/register.js';
import { renderViewer } from './ui/screens/viewer.js';
import { renderStructure } from './ui/screens/structure.js';
import { renderSettings } from './ui/screens/settings.js';
import { renderAudioManager } from './ui/screens/audioManager.js';
import { renderDataErase } from './ui/screens/dataErase.js';
import { renderLicenses } from './ui/screens/licenses.js';
import { renderLegal } from './ui/screens/legal.js';
import { renderReviewStudy } from './ui/screens/review.js';
import { renderStats } from './ui/screens/stats.js';
import { renderGrowth } from './ui/screens/growth.js';
import { renderHighlights } from './ui/screens/highlights.js';
import { renderTextSearch } from './ui/screens/textSearch.js';
import { renderSummary } from './ui/screens/summary.js';
import { renderContentList } from './ui/screens/contentList.js';
import { renderEvalRun, renderEvalDetail, renderPractice } from './ui/screens/pkgEval.js';
import { renderLearnList } from './ui/screens/learnList.js';
import { renderWeakStudy } from './ui/screens/weakStudy.js';
import { renderEditor } from './ui/screens/editor.js';
import { renderStudy } from './ui/screens/study.js';
import { renderQuizPlay } from './ui/screens/quizPlay.js';
import { renderWords } from './ui/screens/words.js';
import { renderWordStudy } from './ui/screens/wordStudy.js';
import { renderWordDetail } from './ui/screens/wordDetail.js';
import { renderLabels } from './ui/screens/labels.js';
import { renderUserDict } from './ui/screens/userDict.js';

const TOKENS_KEY = 'recitation.themeTokens';

/** 현재 설정으로 테마를 적용하고, 다음 시작 시 첫 화면 전에 쓸 토큰 사본을 남긴다. */
function refreshTheme() {
  const display = { themeColor: getSetting('display.themeColor'), colorMode: getSetting('display.colorMode') };
  applyTheme(display);
  try {
    localStorage.setItem(TOKENS_KEY, JSON.stringify({
      light: computeTheme(display.themeColor, 'light'),
      dark: computeTheme(display.themeColor, 'dark'),
    }));
  } catch { /* 저장소 차단 */ }
}

const UPDATE_KEY = 'recitation.updatedTo';

/**
 * 새 버전 적용: 서버의 version.json(서비스 워커·HTTP 캐시를 거치지 않음)과 지금 버전을 비교해 다르면
 * 앱 캐시를 비우고 한 번 다시 불러온다. 서비스 워커는 저장된 파일로 먼저 응답하므로 이것이 없으면
 * 새 배포가 다음 실행에야 반영된다. 같은 버전으로 두 번 다시 불러오지 않는다(오프라인·개발 서버면 건너뜀).
 */
async function checkForUpdate() {
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 5000);
    const res = await fetch('./version.json', { cache: 'no-store', signal: ctl.signal }).finally(() => clearTimeout(timer));
    if (!res.ok) return;
    const { version } = await res.json();
    if (!version || version === APP_VERSION || sessionStorage.getItem(UPDATE_KEY) === version) return;
    sessionStorage.setItem(UPDATE_KEY, version);
    showSplash(t('app.updating', { version })); // 캐시를 비우고 다시 불러오는 동안 빈 화면 대신 시작 화면
    for (const k of await caches.keys()) if (k.startsWith('recitation-')) await caches.delete(k);
    location.reload();
  } catch { /* 오프라인 등: 지금 버전으로 계속 */ }
}

/**
 * 시작 후 미리 준비(SRS-PRF-006): 첫 화면을 그린 뒤 한가할 때, 나중에 기다리게 되는 것들을 한 번에 순서대로 준비한다.
 * 내장 사전(단어 찾기·직역·퀴즈 뜻) → 브라우저 음성 목록 → 고른 기기 내 TTS 모델 적재·첫 합성 → 고른 기기 내 인식 모델.
 * 화면 입력을 막지 않도록 하나씩 하고, 실패는 무시한다(실제로 쓸 때 다시 준비된다). 결과는 로그에 남긴다.
 */
function warmUp() {
  const run = async () => {
    const t0 = performance.now();
    const parts = [];
    await warmDictionary().then(() => parts.push('dict'), () => {});
    const lowMemory = Number(/** @type {any} */ (navigator).deviceMemory || 8) < 4;
    parts.push(...await warmAudio({ lowMemory }).catch(() => []));
    log('INFO', 'app', 'warm-up done', { parts: parts.join(','), ms: Math.round(performance.now() - t0) });
  };
  const idle = globalThis.requestIdleCallback || ((fn) => setTimeout(fn, 800));
  idle(() => { run(); }, { timeout: 2000 });
}

async function main() {
  if (IS_EMBED) document.documentElement.classList.add('embed');
  else checkForUpdate();
  // 방금 새 버전으로 다시 불러왔으면 알린다.
  try {
    if (sessionStorage.getItem(UPDATE_KEY) === APP_VERSION) {
      sessionStorage.removeItem(UPDATE_KEY);
      setTimeout(() => toast(t('app.updated', { version: APP_VERSION })), 600);
    }
  } catch { /* 저장소 차단 */ }
  const root = /** @type {HTMLElement} */ (document.getElementById('app'));
  try {
    await loadSettings();
    purgeRetiredSecrets().catch(() => {}); // 옛 버전의 Azure 키·발음 평가 설정 정리(DEC-002 v1.32)
    migrateVocabMeanings().catch(() => {}); // 0.37.0 "뜻 추가"로 단어장에 넣은 뜻을 내 사전으로 옮김(0.39.0)
  } catch (err) {
    console.error(err);
    hideSplash();
    root.textContent = t('error.db');
    return;
  }
  refreshTheme();
  setTranslateConsentHandler(askTranslateConsent);
  mountTtsActivity();
  onSettingChange((key) => { if (key.startsWith('display.')) refreshTheme(); });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', refreshTheme);

  // 오류 로그(SRS-MNT-004): 처리되지 않은 오류·거부를 남긴다(메시지는 log.js가 자르고 비밀 값을 가린다).
  addEventListener('error', (e) => log('ERROR', 'error', e.message || 'error', { source: String(e.filename || '').split('/').pop(), line: e.lineno }));
  addEventListener('unhandledrejection', (e) => log('ERROR', 'error', String(e.reason?.message || e.reason || 'rejection'), { code: e.reason?.key || null }));
  trimLogs().catch(() => {});

  await initAudio();
  installLifecycleFlush();
  // 녹음 보존 정책(SRS-STA-004): 시작할 때 기한이 지난(또는 결과만 보존) 녹음을 정리한다.
  applyRecordingRetention(getSetting('learning.recordingRetention'), getSetting('learning.recordingDays')).catch(() => {});
  // 백업(SRS-REL-004): 첫 실행 시각(알림 기준)을 남기고, 지난 백업이 tmp/에 남긴 파일을 지운다.
  if (!getSetting('notice.installedAt')) {
    setSetting('notice.installedAt', now()).catch(() => {});
    // 저장소 보호(SRS-REL-007): 최초 실행 때 영구 저장을 요청한다. 결과는 설정 화면이 표시한다.
    requestPersist().catch(() => {});
  }
  cleanupBackupTemp().catch(() => {});

  // 화면 안 뷰어: 뷰어 밖으로 가는 이동(설정·구조 편집 등)은 바깥 화면에서 열고, 이 창은 뷰어로 되돌린다.
  if (IS_EMBED) {
    const home = location.hash;
    addEventListener('hashchange', () => {
      if (location.hash.startsWith('#/doc/') && !location.hash.includes('/structure')) return;
      sendToHost({ type: 'navigate', hash: location.hash });
      location.replace(home);
    });
  }
  const shell = createShell(root);
  const { main: el } = shell;
  hideSplashWhenReady(el);
  startRouter([
    { pattern: '/', render: () => { shell.setTab('library'); return renderLibrary(el); } },
    { pattern: '/register', render: () => { shell.setTab(null); return renderRegister(el); } },
    { pattern: '/register/:mode', render: (p) => { shell.setTab(null); return renderRegister(el, /** @type {any} */ (p.mode)); } },
    { pattern: '/doc/:id', render: (p) => { shell.setTab(null); return renderViewer(el, p.id); } },
    { pattern: '/doc/:id/s/:sid', render: (p) => { shell.setTab(null); return renderViewer(el, p.id, p.sid); } },
    { pattern: '/doc/:id/structure', render: (p) => { shell.setTab(null); return renderStructure(el, p.id); } },
    { pattern: '/doc/:id/structure/:sid', render: (p) => { shell.setTab(null); return renderStructure(el, p.id, p.sid); } },
    { pattern: '/pkg/:id/edit', render: (p) => { shell.setTab(null); return renderContentList(el, p.id); } },
    { pattern: '/pkg/:id/learn', render: (p) => { shell.setTab(null); return renderLearnList(el, p.id); } },
    { pattern: '/pkg/:id/learn/:tab', render: (p) => { shell.setTab(null); return renderLearnList(el, p.id, p.tab); } },
    { pattern: '/pkg/:id/eval/r/:evalId', render: (p) => { shell.setTab(null); return renderEvalDetail(el, p.id, p.evalId); } },
    { pattern: '/pkg/:id/eval/:kind/c/:evalId', render: (p) => { shell.setTab(null); return renderEvalRun(el, p.id, /** @type {any} */ (p.kind), p.evalId); } },
    { pattern: '/pkg/:id/eval/:kind/g/:sid', render: (p) => { shell.setTab(null); return renderEvalRun(el, p.id, /** @type {any} */ (p.kind), undefined, `grp:${p.sid}`); } },
    { pattern: '/pkg/:id/eval/:kind', render: (p) => { shell.setTab(null); return renderEvalRun(el, p.id, /** @type {any} */ (p.kind)); } },
    { pattern: '/pkg/:id/practice', render: (p) => { shell.setTab(null); return renderPractice(el, p.id); } },
    { pattern: '/weak/:id', render: (p) => { shell.setTab(null); return renderWeakStudy(el, p.id); } },
    { pattern: '/content/:id/edit', render: (p) => { shell.setTab(null); return renderEditor(el, p.id); } },
    { pattern: '/study/:id/:from', render: (p) => { shell.setTab(null); return renderStudy(el, p.id, p.from); } },
    { pattern: '/quiz/:id/:from', render: (p) => { shell.setTab(null); return renderQuizPlay(el, p.id, p.from); } },
    { pattern: '/settings', render: () => { shell.setTab('settings'); return renderSettings(el); } },
    { pattern: '/settings/licenses', render: () => { shell.setTab('settings'); return renderLicenses(el); } },
    { pattern: '/settings/terms', render: () => { shell.setTab('settings'); return renderLegal(el, 'terms'); } },
    { pattern: '/settings/privacy', render: () => { shell.setTab('settings'); return renderLegal(el, 'privacy'); } },
    { pattern: '/settings/data', render: () => { shell.setTab('settings'); return renderDataErase(el); } },
    { pattern: '/settings/audio', render: () => { shell.setTab('settings'); return renderAudioManager(el); } },
    { pattern: '/settings/g/:group', render: (p) => { shell.setTab(null); return renderSettings(el, p.group); } },
    { pattern: '/words', render: () => { shell.setTab('words'); return renderWords(el); } },
    { pattern: '/words/study', render: () => { shell.setTab(null); return renderWordStudy(el); } },
    { pattern: '/words/dict', render: () => { shell.setTab('words'); return renderUserDict(el); } },
    { pattern: '/words/labels', render: () => { shell.setTab('words'); return renderLabels(el); } },
    { pattern: '/word/:id', render: (p) => { shell.setTab('words'); return renderWordDetail(el, p.id); } },
    // 0.27.0에서 없앤 복습 탭: 예전 주소·바로가기는 홈으로
    { pattern: '/review', render: () => { location.replace('#/'); } },
    { pattern: '/review/study', render: () => { shell.setTab(null); return renderReviewStudy(el); } },
    { pattern: '/stats', render: () => { shell.setTab('stats'); return renderGrowth(el); } },
    { pattern: '/stats/detail', render: () => { shell.setTab('stats'); return renderStats(el); } },
    { pattern: '/pkg/:id/summary', render: (p) => { shell.setTab(null); return renderSummary(el, p.id); } },
    { pattern: '/search', render: () => { shell.setTab(null); return renderTextSearch(el); } },
    { pattern: '/search/:q', render: (p) => { shell.setTab(null); return renderTextSearch(el, p.q); } },
    { pattern: '/highlights', render: () => { shell.setTab('highlights'); return renderHighlights(el); } },
  ], {
    beforeLeave: async () => { await flushAll(); window.scrollTo(0, 0); },
  });

  if (sessionStorage.getItem('recitation.restored')) {
    sessionStorage.removeItem('recitation.restored');
    toast(t('backup.restored'));
  }

  if (IS_EMBED) return; // 미리 준비·서비스 워커·알림은 바깥 화면이 이미 했다

  warmUp();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch((err) => console.warn('service worker', err));
  }
  // 매일 학습 알림(SRS-STA-014): 문구를 넣고, 켜져 있으면 앱이 열린 동안의 타이머와 주기적 동기화 등록을 확인한다.
  setReminderText((days) => ({ title: t('notify.title'), body: days ? t('notify.bodyStreak', { n: days }) : t('notify.body') }));
  startReminderTimer();
}

main();
