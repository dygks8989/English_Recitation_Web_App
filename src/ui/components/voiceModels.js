/**
 * 설정 > 음성의 기기 내 음성 모델 관리(SRS-ITF-016, SRS-ITF-001 ③).
 * 목록(용도·억양·크기·라이선스·출처) → 동의 후 내려받기(진행률·취소) → 삭제, 저장 용량 표시.
 * 내려받기는 화면을 다시 그려도 이어지도록 모듈 상태(downloads)에 둔다.
 */
import { h } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { getSetting, setSetting } from '../../data/index.js';
import { MODEL_CATALOG, modelSize, installModel, deleteModel, listInstalledModels, piperProvider, deviceSTT, warmPiperEngine, warmSttEngine } from '../../audio/index.js';
import { confirmDialog, toast } from './feedback.js';
import { accentLabel } from './voicePicker.js';

/** @type {Map<string, { loaded: number, total: number, ac: AbortController }>} */
const downloads = new Map();
const mb = (n) => (n / 1048576).toFixed(n >= 10485760 ? 0 : 1);

/**
 * @param {() => void} rerender 설치·삭제 후 설정 화면 다시 그리기
 * @returns {Promise<HTMLElement>}
 */
export async function voiceModelSection(rerender) {
  const installed = new Map((await listInstalledModels().catch(() => [])).map((m) => [m.id, m]));
  const used = [...installed.values()].reduce((s, m) => s + (m.size || 0), 0);

  async function start(entry) {
    const ok = await confirmDialog({
      title: t('voiceModel.confirmTitle', { name: entry.name }),
      body: t('voiceModel.confirmBody', { size: mb(modelSize(entry)), license: entry.license, source: entry.source }),
      confirmLabel: t('voiceModel.download'),
    });
    if (!ok) return;
    const ac = new AbortController();
    downloads.set(entry.id, { loaded: 0, total: modelSize(entry), ac });
    rerender();
    try {
      await installModel(entry.id, { signal: ac.signal, onProgress: (p) => paintProgress(entry.id, p) });
      if (entry.kind === 'tts') {
        await warmPiperEngine().catch(() => {}); // 엔진 파일을 미리 받아 서비스 워커에 캐시(오프라인 대비)
        await piperProvider?.refresh();
        // 방금 받은 음성으로 바로 읽는다(여러 목소리 모델은 첫 목소리).
        const first = entry.voices?.[0];
        await setSetting('voice.provider', 'piper');
        await setSetting('voice.voiceName', first ? `${entry.id}/${first.id}` : entry.id);
        await setSetting('voice.locale', first ? first.locale : entry.locale);
        toast(t('voiceModel.done', { name: entry.name }));
      } else {
        await warmSttEngine().catch(() => {});
        await deviceSTT?.refresh();
        await setSetting('learning.sttProvider', 'device');
        toast(t('voiceModel.doneStt', { name: entry.name }));
      }
    } catch (err) {
      toast(t(err.key || 'voiceModel.err.network', err.params || { cause: String(err?.message || err) }));
    } finally {
      downloads.delete(entry.id);
      rerender();
    }
  }

  function paintProgress(id, p) {
    const d = downloads.get(id);
    if (d) { d.loaded = p.loaded; d.total = p.total; }
    const bar = document.getElementById(`vm-bar-${id}`);
    const txt = document.getElementById(`vm-txt-${id}`);
    const pct = Math.floor((p.loaded / p.total) * 100);
    if (bar) bar.style.width = `${pct}%`;
    if (txt) txt.textContent = t('voiceModel.progress', { pct, done: mb(p.loaded), total: mb(p.total) });
  }

  async function remove(entry) {
    const ok = await confirmDialog({ title: t('voiceModel.deleteTitle', { name: entry.name }), body: t('voiceModel.deleteBody'), confirmLabel: t('voiceModel.delete'), danger: true });
    if (!ok) return;
    await deleteModel(entry.id);
    await Promise.all([piperProvider?.refresh(), deviceSTT?.refresh()]);
    const cur = getSetting('voice.voiceName');
    if (cur === entry.id || cur.startsWith(`${entry.id}/`)) await setSetting('voice.voiceName', '');
    if (!piperProvider?.isAvailable() && getSetting('voice.provider') === 'piper') await setSetting('voice.provider', 'webspeech');
    if (!deviceSTT?.isAvailable() && getSetting('learning.sttProvider') === 'device') await setSetting('learning.sttProvider', 'webspeech');
    rerender();
  }

  const rows = MODEL_CATALOG.map((entry) => {
    const d = downloads.get(entry.id);
    const has = installed.has(entry.id);
    const pct = d ? Math.floor((d.loaded / d.total) * 100) : 0;
    const action = has
      ? h('button', { class: 'btn ghost', style: 'min-height: 36px', onClick: () => remove(entry) }, t('voiceModel.delete'))
      : d
        ? h('button', { class: 'btn', style: 'min-height: 36px', onClick: () => d.ac.abort() }, t('common.cancel'))
        : h('button', { class: 'btn', style: 'min-height: 36px', disabled: downloads.size > 0, onClick: () => start(entry) }, t('voiceModel.download'));
    return h('li', { class: 'vm-item', 'data-model': entry.id },
      h('div', { class: 'row', style: 'gap: 8px' },
        h('strong', null, entry.name), has ? h('span', { class: 'chip ok' }, t('voiceModel.installed')) : null,
        h('span', { class: 'spacer' }), action),
      h('div', { class: 'small muted' }, [
        t(`voiceModel.kind.${entry.kind}`),
        entry.voices ? t('voiceModel.voices', { n: entry.voices.length, accents: [...new Set(entry.voices.map((v) => accentLabel(v.locale)))].join('·') })
          : entry.kind === 'tts' ? accentLabel(entry.locale) : t('voiceModel.english'),
        entry.gender ? t(`voiceModel.gender.${entry.gender}`) : null,
        entry.engine?.kind === 'kokoro' ? t('voice.veryNatural') : null,
        t('voiceModel.meta', { size: mb(modelSize(entry)), license: entry.license }),
      ].filter(Boolean).join(' · ')),
      entry.engine?.kind === 'kokoro' ? h('span', { class: 'small muted' }, t('voiceModel.kokoroNote')) : null,
      h('a', { class: 'small', href: entry.sourceUrl, target: '_blank', rel: 'noopener' }, entry.source),
      d ? h('div', { style: 'margin-top: 8px' },
        h('div', { class: 'track', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': pct }, h('div', { id: `vm-bar-${entry.id}`, style: `width: ${pct}%` })),
        h('span', { id: `vm-txt-${entry.id}`, class: 'small muted', role: 'status' }, t('voiceModel.progress', { pct, done: mb(d.loaded), total: mb(d.total) }))) : null);
  });

  return h('div', { class: 'field' },
    h('span', { class: 'label' }, t('voiceModel.title')),
    h('p', { class: 'small muted', style: 'margin: 0' }, t('voiceModel.intro')),
    h('ul', { class: 'vm-list' }, rows),
    h('span', { class: 'small muted' }, t('voiceModel.used', { size: mb(used) })),
    h('details', { class: 'small' }, h('summary', null, t('voiceModel.androidTitle')), h('p', { class: 'note', style: 'margin-top: 8px' }, t('voiceModel.androidBody'))));
}
