// 매일 학습 알림 규칙(SRS-STA-014).
import test from 'node:test';
import assert from 'node:assert/strict';
import { reminderDue, msUntil, REMINDER_TIMES } from '../src/learning/reminder.js';
import { readFileSync } from 'node:fs';

const at = (h, m = 0) => new Date(2026, 11, 17, h, m);

test('STA-014: 알림 조건 — 켬·시각 지남·오늘 학습 안 함·오늘 안 알림', () => {
  const base = { enabled: true, time: '20:00', lastShown: '', studiedToday: false };
  assert.equal(reminderDue(base, at(19, 59)), false, '시각 전');
  assert.equal(reminderDue(base, at(20, 0)), true, '시각 됨');
  assert.equal(reminderDue(base, at(23, 30)), true, '시각 뒤 처음 깨어날 때');
  assert.equal(reminderDue({ ...base, enabled: false }, at(21)), false, '꺼짐');
  assert.equal(reminderDue({ ...base, studiedToday: true }, at(21)), false, '오늘 학습함');
  assert.equal(reminderDue({ ...base, lastShown: '2026-12-17' }, at(21)), false, '하루 한 번');
  assert.equal(reminderDue({ ...base, lastShown: '2026-12-16' }, at(21)), true, '어제 알린 것은 상관없음');
  assert.equal(reminderDue({ ...base, time: '06:30' }, at(6, 29)), false);
  assert.equal(reminderDue({ ...base, time: '06:30' }, at(6, 30)), true);
});

test('STA-014: 남은 시간·시각 목록', () => {
  assert.equal(msUntil('20:00', at(19, 30)), 30 * 60 * 1000);
  assert.equal(msUntil('20:00', at(21)), 0);
  assert.equal(REMINDER_TIMES[0], '06:00');
  assert.equal(REMINDER_TIMES.at(-1), '23:30');
  assert.ok(REMINDER_TIMES.includes('20:00'));
});

test('STA-014: 서비스 워커가 같은 태그·설정 키·문구 키를 쓴다', () => {
  const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  const ko = JSON.parse(readFileSync(new URL('../src/i18n/ko.json', import.meta.url), 'utf8'));
  assert.match(sw, /REMINDER_TAG = 'daily-reminder'/);
  for (const k of ['notify.daily', 'notify.time', 'notify.lastShown']) assert.ok(sw.includes(`'${k}'`), k);
  for (const k of ['notify.title', 'notify.body', 'notify.bodyStreak']) { assert.ok(sw.includes(`'${k}'`), k); assert.ok(ko[k], k); }
  assert.match(sw, /addEventListener\('periodicsync'/);
  assert.match(sw, /addEventListener\('notificationclick'/);
});
