/**
 * 설정 > 음성의 음성 목록(SRS-VCE-001~005): 억양 구분 없이 쓸 수 있는 영어 음성을 모두 보여 주고 고르게 한다.
 * - 기기 내 음성(내려받은 Piper 모델)과 브라우저·시스템 음성(Web Speech)을 한 목록에 둔다.
 * - 항목마다 설명(성별·억양 나라·오프라인 여부·자연스러움)과 미리 듣기 버튼이 있다.
 * - 미리 듣기는 한 번 누르면 한 번만 읽고, 읽는 중에 다시 누르면 멈춘다(겹쳐 쌓이지 않음).
 * - 시스템 음성이 나중에 설치·로딩되면(voiceschanged) 목록을 다시 그린다.
 */
import { h, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { getSetting, setSetting } from '../../data/index.js';
import { getTTSProvider, listTTSProviders, shortVoiceName } from '../../audio/index.js';
import { icon } from './icons.js';

/** @type {{ key: string, handle: { cancel: () => void } } | null} */
let preview = null;
let unsubscribe = null;
const LOCALE_ORDER = ['en-US', 'en-GB', 'en-AU', 'en-CA', 'en-IE', 'en-NZ', 'en-IN', 'en-ZA'];

let regionNames = null;
/** 억양 설명: 'en-GB' → "영국 억양". */
export function accentLabel(locale) {
  const region = String(locale || '').split('-')[1];
  if (!region) return t('voice.accent.none');
  try {
    regionNames ||= new Intl.DisplayNames(['ko'], { type: 'region' });
    return t('voice.accent', { country: regionNames.of(region) || region });
  } catch {
    return t('voice.accent', { country: region });
  }
}

/**
 * 음성 설명 한 줄(성별 · 억양 · 오프라인/온라인 · 자연스러움).
 * @param {{ gender?: string, locale: string, local?: boolean, natural?: boolean, engine?: string, provider: string }} v
 */
export function voiceDescription(v) {
  return [
    v.gender === 'female' || v.gender === 'male' ? t(`voiceModel.gender.${v.gender}`) : null,
    accentLabel(v.locale),
    v.local === false ? t('voice.online') : t('voice.offline'),
    v.natural ? t('voice.natural') : null,
  ].filter(Boolean).join(' · ');
}

const rank = (l) => { const i = LOCALE_ORDER.indexOf(l); return i < 0 ? LOCALE_ORDER.length : i; };

const isAndroid = (ua = globalThis.navigator?.userAgent || '') => /Android/i.test(ua);
const isWindows = (ua = globalThis.navigator?.userAgent || '') => /Windows/i.test(ua);

/** 억양 이름: 'en-GB' → "영어(영국)". */
function accentName(locale) {
  const region = String(locale || '').split('-')[1];
  try {
    regionNames ||= new Intl.DisplayNames(['ko'], { type: 'region' });
    return region ? t('voice.accentName', { country: regionNames.of(region) || region }) : t('voice.accentNameNone');
  } catch { return locale; }
}

/** 음성 데이터(언어팩) 설치 화면 주소. Android는 TTS 설정(열리지 않으면 Google 음성 엔진 스토어 페이지), Windows는 음성 설정. */
export function voicePackUrl(ua = globalThis.navigator?.userAgent || '') {
  if (isAndroid(ua)) {
    const fallback = encodeURIComponent('https://play.google.com/store/apps/details?id=com.google.android.tts');
    return `intent:#Intent;action=com.android.settings.TTS_SETTINGS;S.browser_fallback_url=${fallback};end`;
  }
  if (isWindows(ua)) return 'ms-settings:speech';
  return '';
}

/** 다른 억양 음성을 쓰려면 기기에 그 음성 데이터를 설치해야 한다는 안내 + 설정으로 가는 링크. */
function voicePackHelp() {
  const url = voicePackUrl();
  const key = isAndroid() ? 'voice.packAndroid' : isWindows() ? 'voice.packWindows' : 'voice.packOther';
  return h('div', { class: 'voice-pack' },
    h('p', { class: 'small muted', style: 'margin: 0' }, t(key)),
    url ? h('a', { class: 'btn small-btn', href: url, rel: 'noopener' }, icon('settings', 16), t('voice.packOpen')) : null);
}

/** 미리 듣기 멈춤(화면을 떠날 때도 부른다). */
export function stopPreview() {
  const p = preview;
  preview = null;
  p?.handle.cancel();
  paintPreview();
}

function paintPreview() {
  for (const b of document.querySelectorAll('.voice-list [data-preview]')) {
    const on = preview?.key === b.dataset.preview;
    b.setAttribute('aria-pressed', String(on));
    replaceChildren(b, icon(on ? 'stop' : 'play', 18));
    b.setAttribute('aria-label', t(on ? 'voice.previewStop' : 'voice.previewOf', { name: b.dataset.name }));
  }
}

/** 한 음성으로 미리 듣기: 같은 음성을 다시 누르면 멈추고, 다른 음성이면 앞의 것을 멈추고 새로 읽는다. */
function togglePreview(v) {
  const key = `${v.provider}:${v.id}`;
  const same = preview?.key === key;
  stopPreview();
  if (same) return;
  const provider = getTTSProvider(v.provider);
  if (!provider?.isAvailable()) return;
  const handle = provider.speak(t('settings.previewText'), { locale: v.locale, voiceId: v.id || undefined, rate: getSetting('voice.rate'), volume: getSetting('voice.volume') });
  const cur = { key, handle };
  preview = cur;
  paintPreview();
  handle.done.catch(() => {}).finally(() => { if (preview === cur) { preview = null; paintPreview(); } });
}

/**
 * 음성 목록 필드.
 * @param {() => void} rerender 음성 목록이 바뀌었을 때 설정 화면 다시 그리기
 * @returns {Promise<HTMLElement>}
 */
export async function voicePicker(rerender) {
  // getTTSProvider는 없는 공급자를 다른 공급자로 대체하므로 등록 목록에서 직접 찾는다.
  const byId = (id) => listTTSProviders().find((p) => p.id === id) || null;
  const web = byId('webspeech');
  const device = byId('piper');
  const [webVoices, deviceVoices] = await Promise.all([
    web?.isAvailable() ? web.listVoices().catch(() => []) : [],
    device?.isAvailable() ? device.listVoices().catch(() => []) : [],
  ]);
  webVoices.sort((a, b) => rank(a.locale) - rank(b.locale) || a.locale.localeCompare(b.locale)
    || Number(b.natural) - Number(a.natural) || Number(b.local) - Number(a.local) || a.name.localeCompare(b.name));
  // Android Chrome은 같은 억양의 음성을 여러 개(온라인·오프라인·변형) 돌려주지만 실제로는 그 언어의 시스템 음성 하나로 읽는다.
  // 억양마다 하나(기기 안 음성 우선)만 남기고 이름 대신 억양으로 보인다.
  const android = isAndroid();
  const allWeb = [...webVoices];
  if (android) {
    const best = new Map(); // 억양 → 음성(기기 안 음성 우선, 같으면 정렬 순서상 앞의 것)
    for (const v of webVoices) { const b = best.get(v.locale); if (!b || (!b.local && v.local)) best.set(v.locale, v); }
    webVoices.splice(0, webVoices.length, ...webVoices.filter((v) => best.get(v.locale) === v));
  }

  unsubscribe?.();
  let timer = 0;
  unsubscribe = web?.onVoicesChanged?.(() => {
    clearTimeout(timer);
    timer = setTimeout(() => { if (document.querySelector('.voice-list')) rerender(); else unsubscribe?.(); }, 300);
  }) || null;

  // 지금 실제로 읽을 음성: 기기 내 음성은 이름이 비었거나 지워졌으면 억양으로 고른 것, 없으면 브라우저 음성(DEC-003).
  let curProvider = getSetting('voice.provider');
  let curName = getSetting('voice.voiceName');
  if (curProvider === 'piper') {
    const r = device?.isAvailable() ? device.resolveVoice({ voiceId: curName || undefined, locale: getSetting('voice.locale') }) : null;
    if (r) curName = r.id; else { curProvider = 'webspeech'; curName = ''; }
  } else if (curName && !webVoices.some((v) => v.id === curName)) {
    // 억양마다 하나로 줄여 빠진 음성을 골라 두었으면 같은 억양의 대표 음성을 고른 것으로 보인다.
    const was = allWeb.find((v) => v.id === curName);
    curName = (was && webVoices.find((v) => v.locale === was.locale)?.id) || '';
  }
  const isCurrent = (v) => v.provider === curProvider && (v.id || '') === curName;

  const pick = async (v) => {
    stopPreview();
    await setSetting('voice.provider', v.provider);
    await setSetting('voice.voiceName', v.id || '');
    await setSetting('voice.locale', /^en-[A-Z]{2}$/.test(v.locale) ? v.locale : 'en-US');
    rerender();
  };

  const item = (v) => {
    const name = v.provider === 'webspeech' && v.id ? (android ? accentName(v.locale) : shortVoiceName(v.name)) : v.name;
    const checked = isCurrent(v);
    return h('li', { class: 'voice-item' + (checked ? ' on' : '') },
      h('button', { class: 'voice-choose', role: 'radio', 'aria-checked': String(checked), onClick: () => pick(v) },
        h('span', { class: 'voice-dot', 'aria-hidden': 'true' }),
        h('span', { class: 'voice-text' },
          h('span', { class: 'voice-name' }, name),
          h('span', { class: 'small muted' }, v.desc || voiceDescription(v)))),
      h('button', { class: 'icon-btn', 'data-preview': `${v.provider}:${v.id}`, 'data-name': name, 'aria-pressed': 'false',
        'aria-label': t('voice.previewOf', { name }), onClick: () => togglePreview(v) }, icon('play', 18)));
  };

  const auto = { provider: 'webspeech', id: '', name: t('settings.voiceAuto'), locale: 'en-US', desc: t('voice.autoDesc') };
  const list = h('div', { class: 'voice-list', role: 'radiogroup', 'aria-label': t('settings.voiceName') },
    deviceVoices.length ? h('h3', { class: 'voice-group' }, t('voice.groupDevice')) : null,
    deviceVoices.length ? h('ul', null, deviceVoices.map(item)) : null,
    h('h3', { class: 'voice-group' }, t('voice.groupBrowser', { n: webVoices.length })),
    h('ul', null, web?.isAvailable() ? item(auto) : null, webVoices.map(item)));
  const el = h('div', { class: 'field' },
    h('span', { class: 'label' }, t('settings.voiceName')),
    list,
    !webVoices.length && !deviceVoices.length ? h('p', { class: 'note' }, t('voice.none')) : null,
    h('span', { class: 'small muted' }, deviceVoices.length ? t('voice.hint') : t('voice.hintNoDevice')),
    voicePackHelp());
  queueMicrotask(paintPreview);
  return el;
}
