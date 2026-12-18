/**
 * 설정(SRS-SYS-010): 화면·음성·뷰어·학습 그룹. 변경은 즉시 적용·저장된다(SRS-REL-008).
 * 저장·백업 그룹은 백업·복원(SRS-REL-004/005), 사전 그룹에 온라인 사용량(ITF-015), 로그는 MNT-004.
 */
import { h, replaceChildren } from '../../core/dom.js';
import { renderTicket } from '../../core/router.js';
import { t } from '../../core/i18n.js';
import { getSetting, setSetting, resetGroup, applyRecordingRetention, RECORDING_RETENTION, RECORDING_DAYS, storageStatus, requestPersist } from '../../data/index.js';
import { listSTTProviders, getSTTProvider, audioUsage } from '../../audio/index.js';
import { sizeText } from './audioManager.js';
import { voiceModelSection } from '../components/voiceModels.js';
import { voicePicker } from '../components/voicePicker.js';
import { THEME_PRESETS, computeTheme } from '../theme.js';
import { appBar } from '../components/shell.js';
import { icon } from '../components/icons.js';
import { toast } from '../components/feedback.js';
import { dictCacheCount, clearDictCache } from '../../words/index.js';
import { runBackup, pickAndRestore, lastBackupText } from '../components/backupUi.js';
import { BACKUP_REMIND_DAYS, APP_VERSION } from '../../data/index.js';
import { logSection, onlineUsageLines } from '../components/logSettings.js';
import { replayTours } from '../components/tutorial.js';
import { REMINDER_TIMES, reminderStatus, enableReminder, disableReminder, startReminderTimer } from '../../learning/index.js';

/**
 * 라디오 그룹(세그먼트) 생성.
 * @param {string} label
 * @param {{ value: string, label: string }[]} options
 * @param {string} current
 * @param {(v: string) => void} onPick
 */
function segmented(label, options, current, onPick) {
  return h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': label },
    options.map((o) => h('button', { role: 'radio', 'aria-checked': String(o.value === current), onClick: () => onPick(o.value) }, o.label)));
}

/** 그룹 카드. */
function group(titleKey, groupId, rerender, ...body) {
  return h('section', { class: 'card', style: 'display: flex; flex-direction: column; gap: 16px', 'aria-labelledby': `g-${groupId}` },
    h('div', { class: 'row' },
      h('h2', { id: `g-${groupId}`, style: 'margin: 0; font-size: 16px; flex: 1' }, t(titleKey)),
      h('button', { class: 'btn ghost', style: 'min-height: 36px; font-size: 13px; padding: 0 8px', onClick: async () => { await resetGroup(groupId); rerender(); } }, t('common.reset'))),
    ...body);
}

/**
 * 매일 학습 알림 켜기·시각(SRS-STA-014). 켤 때 알림 권한을 묻고, 이 기기에서 어떻게 동작하는지(닫아도/열려 있을 때만/차단) 알린다.
 * @param {string} status reminderStatus() 결과
 * @param {() => void} rerender
 */
function notifyFields(status, rerender) {
  const on = !!getSetting('notify.daily');
  const note = on || status === 'denied' || status === 'unsupported' ? t(`settings.notify.${status === 'prompt' ? 'appOnly' : status}`) : t('settings.notifyHint');
  const sw = h('input', { type: 'checkbox', checked: on, disabled: status === 'unsupported', onChange: async (e) => {
    sw.disabled = true;
    if (e.target.checked) {
      const r = await enableReminder();
      if (r === 'denied' || r === 'unsupported') toast(t(`settings.notify.${r}`));
    } else await disableReminder();
    rerender();
  } });
  return [
    h('label', { class: 'toggle' }, h('span', null, t('settings.notify'), h('span', { class: 'block small muted' }, note)), sw),
    on ? h('div', { class: 'field' }, h('label', { for: 'set-notify-time' }, t('settings.notifyTime')),
      h('select', { id: 'set-notify-time', class: 'select', onChange: async (e) => { await setSetting('notify.time', e.target.value); startReminderTimer(); } },
        REMINDER_TIMES.map((v) => h('option', { value: v, selected: v === getSetting('notify.time') }, v)))) : null,
  ];
}

/**
 * @param {HTMLElement} main
 * @param {string} [focus] 처음에 보여 줄 그룹 ID(예: 'voice' — 뷰어 더보기 "음성 설정"에서 옴). 주면 ←로 온 화면에 돌아간다.
 * @param {boolean} [again] 설정 변경 후 다시 그리기(스크롤 유지)
 */
export async function renderSettings(main, focus, again = false) {
  const current = renderTicket();
  const rerender = () => renderSettings(main, focus, true);
  const set = async (key, value) => { await setSetting(key, value); rerender(); };
  // 서로 무관한 비동기 준비(음성 목록·모델·사용량·저장소·캐시·로그)는 한꺼번에 시작하고 그릴 때 기다린다(PRF-001).
  const pending = {
    voice: voicePicker(rerender), models: voiceModelSection(rerender),
    au: audioUsage().catch(() => ({ count: 0, size: 0 })), storage: storageStatus(),
    cacheN: dictCacheCount().catch(() => 0), online: onlineUsageLines(), log: logSection(), notify: reminderStatus().catch(() => 'unsupported'),
  };
  for (const v of Object.values(pending)) v.catch(() => {}); // 먼저 실패해도 처리되지 않은 거부로 남지 않게(그릴 때 다시 던짐)

  // ---------- 화면 ----------
  const color = String(getSetting('display.themeColor')).toUpperCase();
  const adjusted = computeTheme(color, 'light');
  const isPreset = THEME_PRESETS.some((p) => p.hex === color);
  const swatches = h('div', { class: 'swatches', role: 'radiogroup', 'aria-label': t('settings.themeColor') },
    THEME_PRESETS.map((p) => h('button', {
      class: 'swatch', role: 'radio', 'aria-checked': String(p.hex === color), 'aria-label': t(`theme.preset.${p.id}`),
      style: `background: ${p.hex}`, onClick: () => set('display.themeColor', p.hex),
    }, p.hex === color ? '✓' : '')),
    h('label', { class: 'swatch custom', 'aria-checked': String(!isPreset), style: isPreset ? null : `background: ${adjusted.accent}; border: 0; color: #fff` },
      isPreset ? '+' : '✓',
      h('span', { class: 'visually-hidden' }, t('settings.customColor')),
      h('input', { type: 'color', value: color.toLowerCase(), onChange: (e) => set('display.themeColor', e.target.value.toUpperCase()) })));
  const display = group('settings.display', 'display', rerender,
    h('div', { class: 'field' }, h('span', { class: 'label' }, t('settings.themeColor')), swatches,
      adjusted.adjusted ? h('span', { class: 'small muted', role: 'status' }, t('settings.adjusted', { from: color, to: adjusted.accent })) : null),
    h('div', { class: 'field' }, h('span', { class: 'label' }, t('settings.colorMode')),
      segmented(t('settings.colorMode'), ['system', 'light', 'dark'].map((m) => ({ value: m, label: t(`settings.mode.${m}`) })),
        getSetting('display.colorMode'), (v) => set('display.colorMode', v))));

  // ---------- 음성 ----------
  const rate = Number(getSetting('voice.rate'));
  const gap = Number(getSetting('voice.gapMs'));
  const rateOut = h('output', { for: 'set-rate' }, `${rate.toFixed(1)}×`);
  const gapOut = h('output', { for: 'set-gap' }, `${gap}ms`);
  const vol = Math.round(Number(getSetting('voice.volume') ?? 1) * 100);
  const volOut = h('output', { for: 'set-volume' }, `${vol}%`);
  const voice = group('settings.voice', 'voice', rerender,
    await pending.voice,
    h('div', { class: 'field' }, h('label', { for: 'set-rate', class: 'row' }, t('settings.rate'), h('span', { class: 'spacer' }), rateOut),
      h('input', { id: 'set-rate', type: 'range', min: 0.5, max: 2, step: 0.1, value: rate, style: 'accent-color: var(--accent)',
        onInput: (e) => { rateOut.textContent = `${Number(e.target.value).toFixed(1)}×`; },
        onChange: (e) => setSetting('voice.rate', Number(e.target.value)) })),
    h('div', { class: 'field' }, h('label', { for: 'set-volume', class: 'row' }, t('settings.volume'), h('span', { class: 'spacer' }), volOut),
      h('input', { id: 'set-volume', type: 'range', min: 0, max: 100, step: 5, value: vol, style: 'accent-color: var(--accent)',
        onInput: (e) => { volOut.textContent = `${e.target.value}%`; },
        onChange: (e) => setSetting('voice.volume', Number(e.target.value) / 100) }),
      h('span', { class: 'small muted' }, t('settings.volumeHint'))),
    // 음소거(SRS-AUD-008 ②): 켜면 지금 음량을 기억하고 0%로, 끄면 기억한 음량으로 되돌린다.
    h('label', { class: 'toggle' }, t('settings.mute'),
      h('input', { type: 'checkbox', checked: vol === 0, onChange: async (e) => {
        if (e.target.checked) { await setSetting('voice.unmuteVolume', vol / 100 || 1); await set('voice.volume', 0); }
        else await set('voice.volume', Number(getSetting('voice.unmuteVolume')) || 1);
      } })),
    h('div', { class: 'field' }, h('label', { for: 'set-gap', class: 'row' }, t('settings.gap'), h('span', { class: 'spacer' }), gapOut),
      h('input', { id: 'set-gap', type: 'range', min: 0, max: 3000, step: 100, value: gap, style: 'accent-color: var(--accent)',
        onInput: (e) => { gapOut.textContent = `${e.target.value}ms`; },
        onChange: (e) => setSetting('voice.gapMs', Number(e.target.value)) })),
    await pending.models);

  // ---------- 뷰어 ----------
  const viewer = group('settings.viewer', 'viewer', rerender,
    h('label', { class: 'toggle' }, t('settings.autoScroll'),
      h('input', { type: 'checkbox', checked: getSetting('viewer.autoScroll'), onChange: (e) => setSetting('viewer.autoScroll', e.target.checked) })));

  // ---------- 학습 ----------
  const toggle = (key, labelKey, hint) => h('label', { class: 'toggle' },
    h('span', null, t(labelKey), hint ? h('span', { class: 'block small muted' }, hint) : null),
    h('input', { type: 'checkbox', checked: getSetting(key), onChange: (e) => setSetting(key, e.target.checked) }));
  /** 숫자 고르기(설정값이 목록에 없으면 그 값도 넣어 보인다). */
  const numSelect = (id, labelKey, key, values, label) => {
    const cur = Number(getSetting(key));
    const vs = values.includes(cur) ? values : [...values, cur].sort((a, b) => a - b);
    return h('div', { class: 'field' }, h('label', { for: id }, t(labelKey)),
      h('select', { id, class: 'select', onChange: (e) => setSetting(key, Number(e.target.value)) },
        vs.map((n) => h('option', { value: n, selected: n === cur }, label(n)))));
  };
  const maxRec = Number(getSetting('learning.maxRecordSec'));
  const maxOut = h('output', { for: 'set-maxrec' }, t('settings.seconds', { n: maxRec }));
  const sttList = listSTTProviders();
  const sttOk = sttList.filter((x) => x.isAvailable());
  const learning = group('settings.learning', 'learning', rerender,
    h('div', { class: 'field' }, h('label', { for: 'set-goal' }, t('settings.dailyGoal')),
      h('select', { id: 'set-goal', class: 'select', onChange: (e) => setSetting('learning.dailyGoalMin', Number(e.target.value)) },
        [5, 10, 15, 20, 30, 45, 60].map((n) => h('option', { value: n, selected: n === Number(getSetting('learning.dailyGoalMin')) }, t('settings.minutesN', { n })))),
      h('span', { class: 'small muted' }, t('settings.dailyGoalHint'))),
    ...notifyFields(await pending.notify, rerender),
    toggle('learning.autoNextStep', 'settings.autoNextStep'),
    toggle('learning.voiceGuide', 'settings.voiceGuide', t('settings.voiceGuideHint')),
    h('h3', { class: 'settings-sub' }, t('settings.review')),
    h('span', { class: 'small muted' }, t('settings.reviewHint')),
    numSelect('set-rv-rate', 'settings.reviewRate', 'learning.reviewRate', [60, 70, 75, 80, 85, 90, 95, 100], (n) => `${n}%`),
    numSelect('set-rv-early', 'settings.reviewEarlyDays', 'learning.reviewEarlyDays', [1, 2, 3, 5, 7, 10, 14], (n) => t('settings.daysN', { n })),
    numSelect('set-rv-period', 'settings.reviewEarlyPeriod', 'learning.reviewEarlyPeriod', [0, 14, 30, 60, 90], (n) => (n ? t('settings.daysN', { n }) : t('settings.reviewNoEarly'))),
    numSelect('set-rv-late', 'settings.reviewLateDays', 'learning.reviewLateDays', [7, 14, 30, 60, 90], (n) => t('settings.daysN', { n })),
    h('h3', { class: 'settings-sub' }, t('settings.writing')),
    toggle('learning.strictWriting', 'settings.strictWriting', t('settings.strictWritingHint')),
    toggle('learning.allowPaste', 'settings.allowPaste'),
    h('h3', { class: 'settings-sub' }, t('settings.speaking')),
    h('div', { class: 'field' }, h('span', { class: 'label' }, t('settings.stt')),
      sttOk.length
        ? h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': t('settings.stt') },
          sttList.map((x) => h('button', { role: 'radio', 'aria-checked': String(x.id === getSTTProvider(getSetting('learning.sttProvider'))?.id), disabled: !x.isAvailable(),
            onClick: () => set('learning.sttProvider', x.id) }, t(x.labelKey))))
        : h('p', { class: 'note' }, t('settings.sttNone')),
      getSTTProvider(getSetting('learning.sttProvider'))?.external ? h('span', { class: 'small muted' }, t('stt.externalNote')) : null,
      sttList.some((x) => !x.isAvailable()) ? h('span', { class: 'small muted' }, t('settings.sttDeviceNone')) : null),
    toggle('learning.sttReference', 'settings.sttReference', t('settings.sttReferenceHint')),
    toggle('learning.ignoreFillers', 'settings.ignoreFillers'),
    h('div', { class: 'field' }, h('label', { for: 'set-maxrec', class: 'row' }, t('settings.maxRecord'), h('span', { class: 'spacer' }), maxOut),
      h('input', { id: 'set-maxrec', type: 'range', min: 10, max: 300, step: 10, value: maxRec, style: 'accent-color: var(--accent)',
        onInput: (e) => { maxOut.textContent = t('settings.seconds', { n: e.target.value }); },
        onChange: (e) => setSetting('learning.maxRecordSec', Number(e.target.value)) })),
    toggle('learning.silenceStop', 'settings.silenceStop'),
    h('div', { class: 'field' }, h('label', { for: 'set-silence' }, t('settings.silenceSec')),
      h('select', { id: 'set-silence', class: 'select', disabled: !getSetting('learning.silenceStop'), onChange: (e) => setSetting('learning.silenceSec', Number(e.target.value)) },
        [2, 3, 4, 5, 7, 10].map((n) => h('option', { value: n, selected: n === Number(getSetting('learning.silenceSec')) }, t('settings.seconds', { n }))))),
    // 녹음 보존 정책(SRS-STA-004): 바꾸면 바로 적용한다.
    h('div', { class: 'field' }, h('label', { for: 'set-retain' }, t('settings.retention')),
      h('select', { id: 'set-retain', class: 'select', onChange: async (e) => { await setSetting('learning.recordingRetention', e.target.value); await retain(); rerender(); } },
        RECORDING_RETENTION.map((k) => h('option', { value: k, selected: k === getSetting('learning.recordingRetention') }, t(`settings.retention.${k}`)))),
      h('span', { class: 'small muted' }, t('settings.retentionHint'))),
    getSetting('learning.recordingRetention') === 'days' ? h('div', { class: 'field' }, h('label', { for: 'set-retain-days' }, t('settings.retentionDays')),
      h('input', { id: 'set-retain-days', class: 'input', type: 'number', min: RECORDING_DAYS.min, max: RECORDING_DAYS.max, value: getSetting('learning.recordingDays'),
        onChange: async (e) => {
          const n = Math.max(RECORDING_DAYS.min, Math.min(RECORDING_DAYS.max, Math.round(Number(e.target.value)) || 30));
          e.target.value = String(n);
          await setSetting('learning.recordingDays', n);
          await retain();
        } })) : null);
  async function retain() {
    const n = await applyRecordingRetention(getSetting('learning.recordingRetention'), getSetting('learning.recordingDays')).catch(() => 0);
    if (n) toast(t('settings.retentionDeleted', { n }));
  }

  // ---------- 저장·백업(SRS-REL-004/005) ----------
  const days = [];
  for (let n = BACKUP_REMIND_DAYS.min; n <= BACKUP_REMIND_DAYS.max; n++) days.push(n);
  const au = await pending.au;
  const backupGroup = group('settings.backup', 'backup', rerender,
    h('div', { class: 'stack', style: 'gap: 8px' },
      h('span', { class: 'small', id: 'bk-last' }, lastBackupText()),
      h('div', { class: 'row', style: 'gap: 8px; flex-wrap: wrap' },
        h('button', { class: 'btn primary', onClick: async () => { await runBackup(); rerender(); } }, t('backup.now')),
        h('button', { class: 'btn', onClick: () => pickAndRestore() }, t('backup.restore'))),
      h('span', { class: 'small muted' }, t('settings.backupHint'))),
    toggle('backup.includeAudioCache', 'settings.backupAudio', t('settings.backupAudioHint')),
    // 음성 파일 관리(SRS-MP3-007)
    h('a', { class: 'row', href: '#/settings/audio', style: 'gap: 8px; min-height: 44px; color: inherit; text-decoration: none' },
      h('span', { style: 'flex: 1' }, h('span', { style: 'display: block' }, t('settings.audioManage')),
        h('span', { class: 'small muted', id: 'audio-usage' }, t('settings.audioManageMeta', { n: au.count, size: sizeText(au.size) }))),
      icon('chevron', 20)),
    // 데이터 삭제(SRS-SEC-009)
    h('a', { class: 'row', href: '#/settings/data', style: 'gap: 8px; min-height: 44px; color: inherit; text-decoration: none' },
      h('span', { style: 'flex: 1' }, h('span', { style: 'display: block' }, t('settings.dataErase')),
        h('span', { class: 'small muted' }, t('settings.dataEraseMeta'))),
      icon('chevron', 20)),
    h('div', { class: 'field' }, h('label', { for: 'set-remind' }, t('settings.backupRemind')),
      h('select', { id: 'set-remind', class: 'select', onChange: (e) => setSetting('backup.remindDays', Number(e.target.value)) },
        days.map((n) => h('option', { value: n, selected: n === Number(getSetting('backup.remindDays')) }, t('settings.days', { n }))))));

  // ---------- 저장 공간(SRS-REL-007) ----------
  const storage = await pending.storage;
  const pct = storage.ratio == null ? null : Math.round(storage.ratio * 100);
  const storageGroup = h('section', { class: 'card', style: 'display: flex; flex-direction: column; gap: 10px', 'aria-labelledby': 'g-storage' },
    h('h2', { id: 'g-storage', style: 'margin: 0; font-size: 16px' }, t('storage.title')),
    h('div', { class: 'row', style: 'gap: 8px' },
      h('span', { style: 'flex: 1' }, t('storage.mode')),
      h('span', { id: 'storage-mode', class: 'chip ' + (storage.persisted ? 'ok' : 'warn') },
        t(storage.persisted == null ? 'storage.unknown' : storage.persisted ? 'storage.persistent' : 'storage.besteffort'))),
    storage.persisted === false ? h('div', { class: 'stack', style: 'gap: 6px' },
      h('span', { class: 'small' }, t('storage.deniedHelp')),
      h('button', { class: 'btn', style: 'align-self: flex-start', onClick: async () => {
        const ok = await requestPersist();
        toast(t(ok ? 'storage.granted' : 'storage.denied'));
        rerender();
      } }, t('storage.requestAgain'))) : null,
    storage.usage != null ? h('div', { class: 'stack', style: 'gap: 6px' },
      h('span', { class: 'small', id: 'storage-usage' }, t('storage.usage', { used: sizeText(storage.usage), quota: sizeText(storage.quota), pct })),
      h('div', { class: 'track storage-track' + (storage.warn ? ' warn' : ''), role: 'progressbar', 'aria-label': t('storage.usageLabel'), 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': pct },
        h('div', { style: `width: ${Math.min(100, pct)}%` }))) : null,
    storage.warn ? h('div', { class: 'stack', role: 'alert', style: 'gap: 6px' },
      h('strong', { class: 'small', style: 'color: var(--danger, #b3261e)' }, t('storage.warn', { pct })),
      h('a', { class: 'btn', href: '#/settings/audio', style: 'align-self: flex-start' }, t('storage.cleanAudio'))) : null,
    h('p', { class: 'small muted', style: 'margin: 0' }, t('storage.deleteNotice')));

  // ---------- 문서 등록 ----------
  const docGroup = group('settings.document', 'document', rerender,
    h('div', { class: 'field' }, h('label', { for: 'set-maxfile' }, t('settings.maxFile')),
      h('select', { id: 'set-maxfile', class: 'select', onChange: (e) => setSetting('document.maxFileMB', Number(e.target.value)) },
        [5, 10, 15, 20, 25, 30, 35, 40, 45, 50].map((n) => h('option', { value: n, selected: n === Number(getSetting('document.maxFileMB')) }, t('settings.mb', { n }))))));

  // ---------- 사전(SRS-ITF-012, SRS-PRF-005 ③) ----------
  const cacheN = await pending.cacheN;
  const dictGroup = group('settings.dictionary', 'dictionary', rerender,
    toggle('dictionary.online', 'settings.dictOnline', t('settings.dictOnlineHint')),
    toggle('dictionary.translateOnline', 'settings.translateOnline', t('settings.translateOnlineHint')),
    ...(await pending.online),
    h('div', { class: 'row' }, h('span', { class: 'small', style: 'flex: 1' }, t('settings.dictCache', { n: cacheN })),
      h('button', { class: 'btn', style: 'min-height: 36px', disabled: !cacheN, onClick: async () => { await clearDictCache(); toast(t('settings.dictCacheCleared')); rerender(); } }, t('settings.dictCacheClear'))),
    h('p', { class: 'small muted', style: 'margin: 0' }, t('settings.dictSource')));

  // ---------- 로그(SRS-MNT-004) ----------
  const logGroup = await pending.log;

  // ---------- 도움말: 첫 실행 튜토리얼 다시 보기 ----------
  const helpGroup = h('section', { class: 'card', style: 'display: flex; flex-direction: column; gap: 8px', 'aria-labelledby': 'g-help' },
    h('h2', { id: 'g-help', style: 'margin: 0; font-size: 16px' }, t('settings.help')),
    h('button', { class: 'row', style: 'gap: 8px; min-height: 44px; background: none; border: 0; padding: 0; color: inherit; text-align: left; font: inherit; cursor: pointer', onClick: () => replayTours() },
      h('span', { style: 'flex: 1' }, h('span', { style: 'display: block' }, t('settings.tutorial')),
        h('span', { class: 'small muted' }, t('settings.tutorialMeta'))),
      icon('chevron', 20)));

  // ---------- 정보: 이용약관·개인정보처리방침·오픈 소스 라이선스(SRS-MNT-005) ----------
  const aboutGroup = h('section', { class: 'card', style: 'display: flex; flex-direction: column; gap: 8px', 'aria-labelledby': 'g-about' },
    h('h2', { id: 'g-about', style: 'margin: 0; font-size: 16px' }, t('settings.about')),
    ...[['terms', 'settings.terms'], ['privacy', 'settings.privacy'], ['licenses', 'settings.licenses']].map(([path, key]) =>
      h('a', { class: 'row', href: `#/settings/${path}`, style: 'gap: 8px; min-height: 44px; color: inherit; text-decoration: none' },
        h('span', { style: 'flex: 1' }, h('span', { style: 'display: block' }, t(key)),
          h('span', { class: 'small muted' }, t(`${key}Meta`))),
        icon('chevron', 20))),
    h('p', { class: 'small muted', style: 'margin: 0' }, t('settings.version', { version: APP_VERSION })));

  if (!current()) return; // 그리는 동안 다른 화면으로 이동함
  replaceChildren(main, appBar({ title: t('settings.title'), root: !focus, back: focus ? () => history.back() : undefined, actions: [h('span', { class: 'status-dot', style: 'padding-right: 8px' }, t('settings.autosave'))] }),
    // 긴 설정 화면: 맨 위에 그룹 바로 가기(가로로 넘기는 칩)를 둔다.
    h('nav', { class: 'settings-jump', 'aria-label': t('settings.jump') },
      [['display', 'settings.display'], ['voice', 'settings.voice'], ['viewer', 'settings.viewer'], ['learning', 'settings.learning'], ['backup', 'settings.backup'],
        ['storage', 'storage.title'], ['document', 'settings.document'], ['dictionary', 'settings.dictionary'], ['log', 'settings.log'], ['help', 'settings.help'], ['about', 'settings.about']]
        .map(([id, key]) => h('button', { class: 'toggle-chip', onClick: () => main.querySelector(`#g-${id}`)?.closest('section')?.scrollIntoView({ block: 'start', behavior: 'smooth' }) }, t(key)))),
    h('div', { class: 'page' }, display, voice, viewer, learning, backupGroup, storageGroup, docGroup, dictGroup, logGroup, helpGroup, aboutGroup),
  );
  if (focus && !again) main.querySelector(`#g-${CSS.escape(focus)}`)?.closest('section')?.scrollIntoView({ block: 'start' });
}
