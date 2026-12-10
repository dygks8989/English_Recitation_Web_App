/**
 * MP3 만들기 화면 흐름(SRS-MP3-001~004).
 * 대상 문장 → (기기 내 음성 없으면 안내) → 옵션(음성, 문장별/하나로 합치기, 무음·반복) → 진행(취소 가능) → 저장 방법(공유·다운로드·위치 선택).
 */
import { h } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { getSetting, setSetting, log } from '../../data/index.js';
import { mp3Service, piperProvider, mp3DurationMs, MP3_GAP, MP3_REPEAT, MP3_MAX_SENTENCES, estimateMs, remainingMs, nextCps, overallPct, splitDuration } from '../../audio/index.js';
import { confirmDialog, toast } from './feedback.js';
import { voiceDescription } from './voicePicker.js';
import { progressDialog } from './backupUi.js';
import { saveFileDialog } from './saveFile.js';

const kb = (n) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))}KB` : `${(n / 1024 / 1024).toFixed(1)}MB`);
/** 예상·남은 시간 문구(5초 단위, 1분 이상은 분·초). @param {number} ms */
const durationText = (ms) => { const d = splitDuration(ms); return d.min ? t(d.sec ? 'mp3.minSec' : 'mp3.min', { m: d.min, s: d.sec }) : t('mp3.sec', { s: d.sec }); };
const clock = (ms) => { const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

/** 기기 내 음성이 없을 때 안내(MP3-001 ②). 모델 받기를 고르면 설정으로 간다. */
async function needModel() {
  const go = await confirmDialog({ title: t('mp3.needModelTitle'), body: t('mp3.needModelBody'), confirmLabel: t('mp3.needModelGo') });
  if (go) location.hash = '#/settings';
}

/** 숫자 입력란(범위 검사는 reportValidity). */
function numField(id, label, value, lim, unit) {
  const input = h('input', { id, class: 'input', type: 'number', inputmode: 'numeric', min: lim.min, max: lim.max, step: lim.step || 1, value: String(value), required: true, style: 'max-width: 120px' });
  return { input, el: h('div', { class: 'field' }, h('label', { for: id }, label), h('div', { class: 'row', style: 'gap: 8px; align-items: center' }, input, h('span', { class: 'small muted' }, unit))) };
}

/**
 * MP3 만들기.
 * @param {{ title: string, documentId: string, sentences: { id: string, text: string, seq: number }[] }} opt seq = 문서 안 순번(1부터)
 */
export async function openMp3Dialog(opt) {
  const list = opt.sentences.filter((s) => s.text?.trim());
  if (!list.length) return;
  if (!mp3Service || !piperProvider?.isAvailable()) { await needModel(); return; }
  if (list.length > MP3_MAX_SENTENCES) { toast(t('mp3.err.count', { max: MP3_MAX_SENTENCES })); return; }

  const voices = await piperProvider.listVoices();
  const cur = piperProvider.resolveVoice({ voiceId: getSetting('voice.voiceName') || undefined, locale: getSetting('voice.locale') }) || voices[0];
  const voiceSel = h('select', { id: 'mp3-voice', class: 'input' },
    voices.map((v) => h('option', { value: v.id, selected: v.id === cur.id }, `${v.name} · ${voiceDescription(v)}`)));
  const multi = list.length > 1;
  let merge = multi && getSetting('voice.mp3Mode') === 'merge';
  const gap = numField('mp3-gap', t('mp3.gap'), getSetting('voice.mp3GapMs'), MP3_GAP, 'ms');
  const rep = numField('mp3-rep', t('mp3.repeat'), getSetting('voice.mp3Repeat'), MP3_REPEAT, t('mp3.times'));
  const mergeBox = h('div', { class: 'stack', style: 'gap: 12px' }, gap.el, rep.el);
  const modeBtns = [['each', t('mp3.modeEach')], ['merge', t('mp3.modeMerge')]].map(([v, l]) => h('button', {
    type: 'button', role: 'radio', 'aria-checked': String((v === 'merge') === merge),
    onClick: () => { merge = v === 'merge'; paint(); },
  }, l));
  const modeHint = h('span', { class: 'small muted' });
  function paint() {
    modeBtns.forEach((b, i) => b.setAttribute('aria-checked', String((i === 1) === merge)));
    mergeBox.hidden = !merge;
    modeHint.textContent = merge ? t('mp3.mergeHint') : t('mp3.eachHint', { n: list.length });
  }
  // 예상 소요 시간(MP3-003 ③): 음성을 바꾸면 캐시 여부가 달라지므로 다시 계산한다.
  const estimateEl = h('span', { class: 'small muted', role: 'status' }, t('mp3.estimating'));
  let estimateRun = 0;
  async function paintEstimate() {
    const run = ++estimateRun;
    estimateEl.textContent = t('mp3.estimating');
    const v = { voiceId: voiceSel.value, locale: voices.find((x) => x.id === voiceSel.value)?.locale || cur.locale, rate: Number(getSetting('voice.rate')) || 1 };
    const need = await mp3Service.pending(list, v).catch(() => null);
    if (run !== estimateRun || !need) return;
    const cps = Number(getSetting('voice.mp3CharsPerSec')) || 0;
    estimateEl.textContent = !need.sentences ? t('mp3.estimateCached')
      : t('mp3.estimate', { time: durationText(estimateMs(need.chars, cps)), n: need.sentences }) + (cps ? '' : ' ' + t('mp3.estimateFirst'));
  }
  voiceSel.addEventListener('change', paintEstimate);
  const seqs = list.map((s) => s.seq);
  const content = h('div', { class: 'dialog-body stack', style: 'gap: 12px' },
    h('span', null, multi ? t('mp3.targetMany', { n: list.length, a: Math.min(...seqs), b: Math.max(...seqs) }) : t('mp3.targetOne', { n: list[0].seq })),
    getSetting('voice.provider') !== 'piper' ? h('span', { class: 'small muted' }, t('mp3.browserNote')) : null,
    h('div', { class: 'field' }, h('label', { for: 'mp3-voice' }, t('mp3.voice')), voiceSel),
    multi ? h('div', { class: 'field' }, h('span', { class: 'label' }, t('mp3.mode')),
      h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': t('mp3.mode') }, modeBtns), modeHint) : null,
    multi ? mergeBox : null,
    estimateEl);
  paint();
  paintEstimate();
  const ok = await confirmDialog({
    title: t('mp3.title'), content, confirmLabel: t('mp3.make'),
    onConfirm: () => !merge || (gap.input.reportValidity() && rep.input.reportValidity()),
  });
  if (!ok) return;

  const voice = { voiceId: voiceSel.value, locale: voices.find((v) => v.id === voiceSel.value)?.locale || cur.locale, rate: Number(getSetting('voice.rate')) || 1 };
  const gapMs = Number(gap.input.value);
  const repeat = Number(rep.input.value);
  if (multi) {
    await setSetting('voice.mp3Mode', merge ? 'merge' : 'each');
    if (merge) { await setSetting('voice.mp3GapMs', gapMs); await setSetting('voice.mp3Repeat', repeat); }
  }

  const ac = new AbortController();
  const p = progressDialog(t('mp3.running'), {
    onCancel: () => ac.abort(),
    format: (x) => t(x.phase === 'merge' ? 'mp3.progressMerge' : 'mp3.progressSynth', { pct: x.pct, done: x.done, total: x.total }) + ' · ' + x.eta,
  });
  // 남은 시간: 새로 합성한 글자 수와 실제 경과 시간으로 계산한다(eta.js). 캐시된 문장은 시간에 넣지 않는다.
  const cps = Number(getSetting('voice.mp3CharsPerSec')) || 0;
  const need = await mp3Service.pending(list, voice).catch(() => ({ sentences: list.length, chars: list.reduce((n, s) => n + s.text.length, 0) }));
  const c = { doneChars: 0, totalChars: need.chars };
  let synthMs = 0, lastAt = 0;
  const t0 = performance.now();
  /** @param {{ phase: 'synth'|'merge', done: number, total: number, chars?: number, cached?: boolean }} x */
  const onProgress = (x) => {
    const at = performance.now();
    if (x.phase === 'synth' && x.cached === false) { c.doneChars += x.chars || 0; synthMs += at - (lastAt || t0); }
    lastAt = at;
    const left = x.phase === 'merge' ? 0 : remainingMs({ elapsedMs: synthMs, doneChars: c.doneChars, totalChars: c.totalChars, cps });
    p.update({ ...x, pct: overallPct(x, c), eta: left > 0 ? t('mp3.eta', { time: durationText(left) }) : t('mp3.etaSoon') });
  };
  p.update({ phase: 'synth', done: 0, total: list.length, pct: 0, eta: need.chars ? t('mp3.eta', { time: durationText(estimateMs(need.chars, cps)) }) : t('mp3.etaSoon') });
  let file;
  try {
    const common = { title: opt.title, sentences: list, voice, documentId: opt.documentId, signal: ac.signal, onProgress };
    file = merge ? await mp3Service.exportMerged({ ...common, gapMs, repeat }) : await mp3Service.exportEach(common);
  } catch (err) {
    if (err?.key === 'mp3.canceled') { toast(t('mp3.canceled')); return; }
    if (err?.key === 'mp3.noModel') { await needModel(); return; }
    console.error(err);
    log('error', 'op', 'mp3 failed', { count: list.length, merge, error: err?.key || err?.name || 'error' });
    toast(err?.key ? t(err.key, err.params) : t('mp3.err.create'));
    return;
  } finally {
    p.close();
  }
  // 이 기기의 합성 속도를 갱신해 다음 예상 소요 시간에 쓴다.
  const nextRate = nextCps(cps, c.doneChars, synthMs);
  if (nextRate !== cps) setSetting('voice.mp3CharsPerSec', nextRate).catch(() => {});
  log('info', 'op', 'mp3 created', { count: list.length, merge, repeat: merge ? repeat : 1, size: file.size, ms: Math.round(performance.now() - t0) });

  const isZip = file.name.endsWith('.zip');
  const duration = isZip ? null : mp3DurationMs(new Uint8Array(await file.arrayBuffer()));
  await saveFileDialog(file, {
    title: t('mp3.readyTitle'), typeLabel: t(isZip ? 'mp3.zipType' : 'mp3.fileType'),
    body: [
      h('span', { style: 'word-break: break-all' }, file.name),
      h('span', { class: 'small muted' }, isZip ? t('mp3.readyZip', { n: list.length, size: kb(file.size) }) : t('mp3.readyMp3', { len: clock(duration), size: kb(file.size) })),
    ],
  });
}
