/**
 * 설정 관리(SRS-SYS-010). 값은 IndexedDB settings 저장소에 키별로 저장한다.
 * 화면 그룹 값은 첫 화면 표시 전에 적용해야 하므로(SRS-USA-007) localStorage에도 사본을 둔다.
 */
import { getAll, put, now, STORES } from './repository.js';

/** 설정 그룹별 기본값. 키는 '그룹.항목'. */
export const DEFAULTS = Object.freeze({
  'display.themeColor': '#2E9FE6',
  'display.colorMode': 'system', // system | light | dark
  'voice.provider': 'webspeech',
  'voice.locale': 'en-US',
  'voice.voiceName': '',
  'voice.rate': 1.0,
  'voice.volume': 1.0,
  'voice.unmuteVolume': 1.0, // 음소거를 끌 때 되돌릴 음량
  'voice.gapMs': 300,
  'voice.mp3Mode': 'each', // MP3 여러 문장: each(문장별 ZIP) | merge(하나로 합치기) (SRS-MP3-002/003)
  'voice.mp3GapMs': 500, // 범위 MP3 문장 사이 무음 0~3,000ms
  'voice.mp3Repeat': 1, // 범위 MP3 문장별 반복 1~10회
  'voice.mp3CharsPerSec': 0, // 이 기기의 MP3 합성 속도(초당 글자 수, 실측, 0 = 아직 없음). 예상 소요 시간용, 기기별(백업 제외)
  'viewer.autoScroll': true,
  'viewer.mode': 'scroll', // scroll | page (SRS-VWR-001)
  'viewer.fontSize': 18, // 12~32px, 2px 단위 (SRS-VWR-010)
  'viewer.lineHeight': 1.7, // 1.0~2.5, 0.1 단위
  'viewer.width': 'normal', // narrow | normal | wide
  'viewer.theme': 'app', // app(앱 화면 설정) | light | dark | sepia
  'viewer.font': 'serif', // serif | sans
  'viewer.showNumbers': false, // 문장 번호 표시
  'viewer.indent': false, // 문단 첫 줄 들여쓰기
  'viewer.repeatCount': 1, // 반복 횟수 1~99, 0 = 무한(SRS-AUD-009~011)
  'viewer.repeatMode': 'each', // each(문장별 n회 후 다음) | range(범위 전체 n회)
  'learning.autoNextStep': false, // 단계 완료 시 다음 단계 자동 진행(SRS-LRN-007, 기본 꺼짐: 사용자가 직접 넘긴다)
  'learning.voiceGuide': true, // 단계 시작 때 할 일을 우리말 음성으로 안내(한국어 음성이 있는 기기, SRS-LRN-011)
  // 첫 실행 튜토리얼(화면 위 말풍선)을 봤는지 — 화면별(건너뛰기 포함, 설정 › 도움말에서 다시 보기)
  'help.tour.home': false,
  'help.tour.viewer': false,
  'help.tour.learn': false,
  'learning.strictWriting': false, // 쓰기 비교 엄격 모드: 대소문자·문장부호 비교(SRS-WRT-003)
  'learning.allowPaste': false, // 쓰기 입력란 붙여넣기 허용(SRS-WRT-001)
  'learning.ignoreFillers': true, // 말하기 간투어 무시(SRS-SPK-007)
  'learning.maxRecordSec': 120, // 최대 녹음 시간 10~300초(P-15)
  'learning.silenceStop': true, // 무음 자동 종료(SRS-SPK-003, P-16)
  'learning.silenceSec': 3, // 무음 지속 기준(초)
  'learning.sttProvider': 'webspeech', // 음성 인식 공급자(SRS-ITF-006)
  'learning.sttReference': true, // 기기 내 인식에서 원문 참고(애매한 소리를 원문 단어 쪽으로, SRS-ITF-006)
  'learning.recordingRetention': 'keep', // 녹음 보존 정책 keep|result|days(SRS-STA-004)
  'learning.recordingDays': 30, // n일 후 삭제의 n(7~365)
  'learning.reviewRate': 80, // 암송 완료 기준 암송률 50~100%(복습 일정 시작, SRS-STA-006)
  'learning.reviewEarlyDays': 7, // 암송 완료 후 처음 기간의 복습 간격(일)
  'learning.reviewEarlyPeriod': 30, // 처음 간격을 쓰는 기간(완료일부터, 일)
  'learning.reviewLateDays': 30, // 그 뒤의 복습 간격(일)
  'learning.dailyGoalMin': 10, // 하루 학습 목표(분). 홈 '오늘의 학습' 카드의 진행 막대
  'notify.daily': false, // 매일 학습 알림(SRS-STA-014, 켤 때 알림 권한을 묻는다)
  'notify.time': '20:00', // 알림 시각(이 시각이 지나고 오늘 학습하지 않았으면 하루 한 번)
  'notify.lastShown': '', // 마지막으로 알린 날(YYYY-MM-DD, 하루 한 번 제한 — 앱·서비스 워커 공용)
  'learning.wordRetry': 3, // 단어 학습 오답 말미 재출제 횟수 0~3(SRS-WQZ-010)
  'dictionary.online': true, // 온라인 사전 보강(영영 풀이·예문, SRS-ITF-012). 끄면 내장 사전만 쓴다.
  'dictionary.translateOnline': true, // 온라인 번역(Azure 번역 키·MyMemory, VWR-011·DIC-008). 끄면 브라우저 내장 번역기만, 없으면 단어별 직역.
  'document.maxFileMB': 20, // 단일 파일 최대 크기 5~50MB(SRS-DOC-005)
  'backup.remindDays': 7, // 백업 알림 주기 1~30일(SRS-REL-004, P-23)
  'backup.includeAudioCache': false, // 백업에 음성 캐시 포함(기본 제외: 다시 합성 가능)
  'library.sort': 'studied', // 패키지 목록 정렬(SRS-PKG-005): studied | name | created | progress
  'library.view': 'card', // card | list
  'library.pageSize': 20, // 20 | 50 | 100
  'notice.lastBackupAt': null, // 마지막 백업 시각(기기별, 백업·복원 대상 아님)
  'notice.installDismissed': false, // 홈 화면 설치 권유 카드를 닫음(기기별)
  'notice.installedAt': null, // 첫 실행 시각(백업한 적이 없을 때 알림 기준)
  'notice.translateConsent': false, // 온라인 번역 외부 전송 동의(SRS-SEC-003). 기본값 복원 대상 아님.
  'notice.copyrightAck': false, // 저작권 고지 최초 확인(SRS-DOC-008). GROUPS에 넣지 않아 기본값 복원 대상이 아니다.
});

/** 그룹 이름 목록(기본값 복원 단위). */
export const GROUPS = ['display', 'voice', 'viewer', 'learning', 'backup', 'document', 'dictionary'];

export const DISPLAY_MIRROR_KEY = 'recitation.display';

/** @type {Map<string, any>} */
const cache = new Map();
/** @type {Set<(key: string, value: any) => void>} */
const listeners = new Set();

/** 저장된 설정을 메모리로 읽는다(앱 시작 시 1회). */
export async function loadSettings() {
  const rows = await getAll(STORES.settings);
  for (const r of rows) cache.set(r.key, r.value);
  mirrorDisplay();
}

/**
 * 설정값 조회(미설정이면 기본값).
 * @param {keyof DEFAULTS} key
 */
export function getSetting(key) {
  return cache.has(key) ? cache.get(key) : DEFAULTS[key];
}

/**
 * 설정값 변경. 즉시 적용(리스너 호출)하고 바로 저장한다.
 * @param {keyof DEFAULTS} key
 * @param {any} value
 */
export async function setSetting(key, value) {
  cache.set(key, value);
  if (key.startsWith('display.')) mirrorDisplay();
  listeners.forEach((fn) => fn(key, value));
  await put(STORES.settings, { key, value, updated_at: now() });
}

/**
 * 그룹 기본값 복원.
 * @param {string} group
 */
export async function resetGroup(group) {
  for (const key of Object.keys(DEFAULTS)) {
    if (key.startsWith(group + '.')) await setSetting(/** @type {any} */ (key), DEFAULTS[key]);
  }
}

/** 설정 변경 구독. 해제 함수를 반환한다. */
export function onSettingChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function mirrorDisplay() {
  try {
    globalThis.localStorage?.setItem(DISPLAY_MIRROR_KEY, JSON.stringify({
      themeColor: getSetting('display.themeColor'),
      colorMode: getSetting('display.colorMode'),
    }));
  } catch { /* 저장소 차단 환경: 사본 없이 동작 */ }
}
