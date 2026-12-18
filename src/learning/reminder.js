/**
 * 매일 학습 알림(SRS-STA-014, v0.34.0 사용자 요구: 설정에서 켜고 끈다).
 *
 * 서버가 없어 푸시를 보낼 수 없으므로 두 길로 알린다.
 * 1. 앱이 열려 있을 때: 정한 시각에 타이머로 확인해 알린다(startReminderTimer).
 * 2. 앱이 닫혀 있을 때: 설치된 앱(PWA)이면 Chrome 주기적 백그라운드 동기화(periodicSync)가 서비스 워커를 가끔 깨우고,
 *    sw.js가 같은 조건(reminderDue)을 확인해 알린다. 깨우는 때는 브라우저가 정하므로(대개 하루 1~2번, 절전 중이면 늦음)
 *    정확한 시각이 아니라 "그 시각이 지난 뒤 처음 깨어날 때" 알린다.
 * 조건: 알림 켬 · 정한 시각이 지남 · 오늘 아직 학습하지 않음 · 오늘 이미 알리지 않음. 하루 최대 1번.
 */
import { getSetting, setSetting, log } from '../data/index.js';
import { loadStreak } from './review.js';

/** 주기적 동기화 태그(sw.js와 같은 값). */
export const REMINDER_TAG = 'daily-reminder';
/** 주기적 동기화 최소 간격(브라우저가 더 늘릴 수 있다). 12시간이면 하루에 한 번은 정한 시각 뒤에 깨어날 가능성이 높다. */
export const REMINDER_MIN_INTERVAL_MS = 12 * 3600 * 1000;
/** 고를 수 있는 알림 시각(30분 단위, 06:00~23:30). */
export const REMINDER_TIMES = Array.from({ length: 36 }, (_, i) => `${String(6 + Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`);

/** 'YYYY-MM-DD'(현지 날짜). */
export const localDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/**
 * 지금 알릴 때인지(순수 함수, sw.js가 같은 규칙을 따른다).
 * @param {{ enabled: boolean, time: string, lastShown?: string, studiedToday: boolean }} s
 * @param {Date} [now]
 */
export function reminderDue(s, now = new Date()) {
  if (!s.enabled || s.studiedToday || s.lastShown === localDay(now)) return false;
  const [hh, mm] = String(s.time || '20:00').split(':').map(Number);
  return now.getHours() * 60 + now.getMinutes() >= hh * 60 + (mm || 0);
}

/**
 * 오늘 정한 시각까지 남은 시간(ms). 이미 지났으면 0, 내일 시각은 다루지 않는다(자정이 지나면 다시 계산).
 * @param {string} time 'HH:MM'
 * @param {Date} [now]
 */
export function msUntil(time, now = new Date()) {
  const [hh, mm] = String(time).split(':').map(Number);
  const at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm || 0);
  return Math.max(0, at - now);
}

/**
 * 이 기기에서 알림이 어떻게 동작하는지.
 * @returns {Promise<'unsupported' | 'denied' | 'prompt' | 'background' | 'appOnly'>}
 *   background = 앱을 닫아도 알림(설치 + 주기적 동기화 허용), appOnly = 앱이 열려 있을 때만
 */
export async function reminderStatus() {
  if (typeof Notification === 'undefined' || !('serviceWorker' in navigator)) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  if (Notification.permission !== 'granted') return 'prompt';
  return (await periodicAllowed()) ? 'background' : 'appOnly';
}

async function periodicAllowed() {
  try {
    if (typeof ServiceWorkerRegistration === 'undefined' || !('periodicSync' in ServiceWorkerRegistration.prototype)) return false;
    const st = await navigator.permissions.query({ name: /** @type {any} */ ('periodic-background-sync') });
    return st.state === 'granted';
  } catch { return false; }
}

/** 서비스 워커 등록(최대 3초 기다림, 없으면 null). */
async function registration() {
  if (!('serviceWorker' in navigator)) return null;
  return Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(() => r(null), 3000))]);
}

/**
 * 알림 켜기: 권한을 묻고(사용자 동작 안에서 불러야 한다), 가능하면 주기적 동기화를 등록하고 설정을 저장한다.
 * @returns {Promise<'unsupported' | 'denied' | 'background' | 'appOnly'>} denied·unsupported면 켜지 않는다.
 */
export async function enableReminder() {
  if (typeof Notification === 'undefined' || !('serviceWorker' in navigator)) return 'unsupported';
  const perm = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  if (perm !== 'granted') return 'denied';
  await setSetting('notify.daily', true);
  await registerPeriodic();
  startReminderTimer();
  const st = await reminderStatus();
  log('info', 'reminder', 'enabled', { status: st });
  return st === 'background' ? 'background' : 'appOnly';
}

/** 알림 끄기: 설정을 끄고 주기적 동기화·타이머를 멈춘다. */
export async function disableReminder() {
  await setSetting('notify.daily', false);
  stopTimer();
  try {
    const reg = await registration();
    await reg?.periodicSync?.unregister(REMINDER_TAG);
  } catch { /* 지원 안 함 */ }
}

/** 주기적 동기화 등록(허용된 경우만, 이미 있으면 그대로). */
async function registerPeriodic() {
  try {
    if (!(await periodicAllowed())) return false;
    const reg = await registration();
    if (!reg?.periodicSync) return false;
    await reg.periodicSync.register(REMINDER_TAG, { minInterval: REMINDER_MIN_INTERVAL_MS });
    return true;
  } catch (e) {
    log('warn', 'reminder', 'periodic sync register failed', { error: String(e?.message || e) });
    return false;
  }
}

/** 알림 문구(화면 계층이 setReminderText로 넣는다 — 도메인은 문자열을 갖지 않는다). */
let textOf = (days) => ({ title: 'Study reminder', body: days ? `${days}` : '' });

/**
 * 알림 문구 만들기 함수를 등록한다.
 * @param {(streakDays: number) => { title: string, body: string }} fn
 */
export function setReminderText(fn) { textOf = fn; }

let timer = 0;
function stopTimer() { clearTimeout(timer); timer = 0; }

/**
 * 지금 조건이 맞으면 알림을 띄운다(앱이 열려 있을 때). 띄웠으면 true.
 * @param {Date} [now]
 */
export async function checkReminder(now = new Date()) {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return false;
  const streak = await loadStreak(now).catch(() => null);
  const s = { enabled: !!getSetting('notify.daily'), time: getSetting('notify.time'), lastShown: getSetting('notify.lastShown'), studiedToday: !!streak?.studiedToday };
  if (!reminderDue(s, now)) return false;
  const reg = await registration();
  if (!reg) return false;
  const text = textOf(streak?.days || 0);
  await reg.showNotification(text.title, {
    body: text.body,
    tag: REMINDER_TAG, icon: './assets/icons/icon-192.png', badge: './assets/icons/icon-monochrome-512.png', data: { url: './#/' },
  });
  await setSetting('notify.lastShown', localDay(now));
  return true;
}

/**
 * 앱이 열려 있는 동안의 알림 타이머(시작할 때·설정을 바꿀 때 부른다). 켜져 있으면 주기적 동기화 등록도 다시 확인한다.
 * 오늘 시각 전이면 그 시각에 확인한다. 자정 뒤에는 다음 날 시각으로 다시 잡는다.
 */
export function startReminderTimer() {
  stopTimer();
  if (!getSetting('notify.daily')) return;
  registerPeriodic();
  const now = new Date();
  const wait = msUntil(getSetting('notify.time'), now);
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 5) - now;
  // 정한 시각 전이면 그때 확인하고, 지났으면 자정 뒤에 다시 잡는다(앱을 여러 날 켜 두어도 날마다 한 번).
  // 시각이 지난 뒤 앱을 열었을 때는 알리지 않는다(이미 앱 안에 있다).
  timer = setTimeout(async () => {
    if (wait > 0) await checkReminder().catch(() => {});
    startReminderTimer();
  }, wait > 0 ? wait : midnight);
}
