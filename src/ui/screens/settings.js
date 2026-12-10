/**
 * 설정(SRS-SYS-010): 화면·음성·뷰어·학습 그룹. 변경은 즉시 적용·저장된다(SRS-REL-008).
 * 저장·백업 그룹은 백업·복원(SRS-REL-004/005), 발음 평가 그룹은 API 키·월 한도·사용량(SEC-001, ITF-015), 로그는 MNT-004.
 */
import { h } from '../../core/dom.js';
import { renderTicket } from '../../core/router.js';
import { t } from '../../core/i18n.js';
import { getSetting, setSetting, resetGroup, applyRecordingRetention, RECORDING_RETENTION, RECORDING_DAYS, storageStatus, requestPersist } from '../../data/index.js';
import { getTTSProvider, listTTSProviders, listSTTProviders, getSTTProvider, audioUsage } from '../../audio/index.js';
import { sizeText } from './audioManager.js';
import { voiceModelSection } from '../components/voiceModels.js';
import { THEME_PRESETS, computeTheme } from '../theme.js';
import { appBar } from '../components/shell.js';
import { icon } from '../components/icons.js';
import { toast } from '../components/feedback.js';
import { dictCacheCount, clearDictCache } from '../../words/index.js';
import { runBackup, pickAndRestore, lastBackupText } from '../components/backupUi.js';
import { BACKUP_REMIND_DAYS } from '../../data/index.js';
import { pronSettingsBody, logSection } from '../components/pronSettings.js';

const LOCALES = ['en-US', 'en-GB', 'en-AU'];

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
 * @param {HTMLElement} main
 * @param {string} [focus] 처음에 보여 줄 그룹 ID(예: 'voice' — 뷰어 더보기 "음성 설정"에서 옴). 주면 ←로 온 화면에 돌아간다.
 * @param {boolean} [again] 설정 변경 후 다시 그리기(스크롤 유지)
 */
export async function renderSettings(main, focus, again = false) {
  const current = renderTicket();
  const rerender = () => renderSettings(main, focus, true);
  const set = async (key, value) => { await setSetting(key, value); rerender(); };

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
  const provider = getTTSProvider(getSetting('voice.provider'));
  const locale = getSetting('voice.locale');
  const allVoices = provider ? await provider.listVoices() : [];
  const voices = allVoices.filter((v) => v.locale === locale);
  const ttsList = listTTSProviders();
  const rate = Number(getSetting('voice.rate'));
  const gap = Number(getSetting('voice.gapMs'));
  const rateOut = h('output', { for: 'set-rate' }, `${rate.toFixed(1)}×`);
  const gapOut = h('output', { for: 'set-gap' }, `${gap}ms`);
  const voice = group('settings.voice', 'voice', rerender,
    h('div', { class: 'field' }, h('span', { class: 'label' }, t('settings.ttsEngine')),
      h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': t('settings.ttsEngine') },
        ttsList.map((p) => h('button', { role: 'radio', 'aria-checked': String(p.id === provider?.id), disabled: !p.isAvailable(),
          onClick: async () => { await setSetting('voice.voiceName', ''); await set('voice.provider', p.id); } }, t(p.labelKey)))),
      ttsList.some((p) => !p.isAvailable()) ? h('span', { class: 'small muted' }, t('settings.ttsEngineNone')) : null),
    h('div', { class: 'field' }, h('span', { class: 'label' }, t('settings.locale')),
      segmented(t('settings.locale'), LOCALES.map((l) => ({ value: l, label: t(`settings.locale.${l}`) })), locale,
        async (v) => { await setSetting('voice.voiceName', ''); await set('voice.locale', v); })),
    h('div', { class: 'field' }, h('label', { for: 'set-voice' }, t('settings.voiceName')),
      h('select', { id: 'set-voice', class: 'select', onChange: (e) => setSetting('voice.voiceName', e.target.value) },
        h('option', { value: '' }, t('settings.voiceAuto')),
        voices.map((v) => h('option', { value: v.id, selected: v.id === getSetting('voice.voiceName') }, v.name))),
      !voices.length && allVoices.length ? h('span', { class: 'small muted' }, t('settings.voiceNone')) : null),
    h('div', { class: 'field' }, h('label', { for: 'set-rate', class: 'row' }, t('settings.rate'), h('span', { class: 'spacer' }), rateOut),
      h('input', { id: 'set-rate', type: 'range', min: 0.5, max: 2, step: 0.1, value: rate, style: 'accent-color: var(--accent)',
        onInput: (e) => { rateOut.textContent = `${Number(e.target.value).toFixed(1)}×`; },
        onChange: (e) => setSetting('voice.rate', Number(e.target.value)) })),
    h('div', { class: 'field' }, h('label', { for: 'set-gap', class: 'row' }, t('settings.gap'), h('span', { class: 'spacer' }), gapOut),
      h('input', { id: 'set-gap', type: 'range', min: 0, max: 3000, step: 100, value: gap, style: 'accent-color: var(--accent)',
        onInput: (e) => { gapOut.textContent = `${e.target.value}ms`; },
        onChange: (e) => setSetting('voice.gapMs', Number(e.target.value)) })),
    h('button', { class: 'btn', disabled: !provider, onClick: () => provider?.speak(t('settings.previewText'), {
      locale: getSetting('voice.locale'), voiceId: getSetting('voice.voiceName') || undefined, rate: getSetting('voice.rate'), volume: getSetting('voice.volume'),
    }) }, icon('play', 18), t('settings.preview')),
    await voiceModelSection(rerender));

  // ---------- 뷰어 ----------
  const viewer = group('settings.viewer', 'viewer', rerender,
    h('label', { class: 'toggle' }, t('settings.autoScroll'),
      h('input', { type: 'checkbox', checked: getSetting('viewer.autoScroll'), onChange: (e) => setSetting('viewer.autoScroll', e.target.checked) })));

  // ---------- 학습 ----------
  const toggle = (key, labelKey, hint) => h('label', { class: 'toggle' },
    h('span', null, t(labelKey), hint ? h('span', { class: 'block small muted' }, hint) : null),
    h('input', { type: 'checkbox', checked: getSetting(key), onChange: (e) => setSetting(key, e.target.checked) }));
  const maxRec = Number(getSetting('learning.maxRecordSec'));
  const maxOut = h('output', { for: 'set-maxrec' }, t('settings.seconds', { n: maxRec }));
  const sttList = listSTTProviders();
  const sttOk = sttList.filter((x) => x.isAvailable());
  const learning = group('settings.learning', 'learning', rerender,
    toggle('learning.autoNextStep', 'settings.autoNextStep'),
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
  const au = await audioUsage().catch(() => ({ count: 0, size: 0 }));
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
  const storage = await storageStatus();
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
  const cacheN = await dictCacheCount().catch(() => 0);
  const dictGroup = group('settings.dictionary', 'dictionary', rerender,
    toggle('dictionary.online', 'settings.dictOnline', t('settings.dictOnlineHint')),
    toggle('dictionary.translateOnline', 'settings.translateOnline', t('settings.translateOnlineHint')),
    h('div', { class: 'row' }, h('span', { class: 'small', style: 'flex: 1' }, t('settings.dictCache', { n: cacheN })),
      h('button', { class: 'btn', style: 'min-height: 36px', disabled: !cacheN, onClick: async () => { await clearDictCache(); toast(t('settings.dictCacheCleared')); rerender(); } }, t('settings.dictCacheClear'))),
    h('a', { class: 'row', href: '#/words/dict', style: 'gap: 8px; min-height: 44px; color: inherit; text-decoration: none' },
      h('span', { style: 'flex: 1' }, h('span', { style: 'display: block' }, t('udict.title')), h('span', { class: 'small muted' }, t('udict.settingsHint'))),
      icon('chevron', 20)),
    h('p', { class: 'small muted', style: 'margin: 0' }, t('settings.dictSource')));

  // ---------- 발음 평가(SRS-SEC-001, ITF-009/015) ----------
  const pronGroup = group('settings.pron', 'pron', rerender, ...(await pronSettingsBody(rerender)));
  const logGroup = await logSection();

  // ---------- 정보: 오픈 소스 라이선스(SRS-MNT-005) ----------
  const aboutGroup = h('section', { class: 'card', style: 'display: flex; flex-direction: column; gap: 8px', 'aria-labelledby': 'g-about' },
    h('h2', { id: 'g-about', style: 'margin: 0; font-size: 16px' }, t('settings.about')),
    h('a', { class: 'row', href: '#/settings/licenses', style: 'gap: 8px; min-height: 44px; color: inherit; text-decoration: none' },
      h('span', { style: 'flex: 1' }, h('span', { style: 'display: block' }, t('settings.licenses')),
        h('span', { class: 'small muted' }, t('settings.licensesMeta'))),
      icon('chevron', 20)));

  if (!current()) return; // 그리는 동안 다른 화면으로 이동함
  main.replaceChildren(
    appBar({ title: t('settings.title'), root: !focus, back: focus ? () => history.back() : undefined, actions: [h('span', { class: 'status-dot', style: 'padding-right: 8px' }, t('settings.autosave'))] }),
    h('div', { class: 'page' }, display, voice, viewer, learning, pronGroup, backupGroup, storageGroup, docGroup, dictGroup, logGroup, aboutGroup),
  );
  if (focus && !again) main.querySelector(`#g-${CSS.escape(focus)}`)?.closest('section')?.scrollIntoView({ block: 'start' });
}
