/**
 * 음성 합성 대기 표시(SRS-VCE-007). 기기 내 음성으로 읽을 문장을 아직 합성 중이라 재생이 늦어지면
 * 화면 위쪽에 "음성 합성 중… 42%"(모델 적재 중이면 "음성 모델 불러오는 중…")와 진행 막대를 띄운다.
 * - 짧은 대기(SHOW_DELAY_MS 미만)는 깜빡이지 않게 표시하지 않는다.
 * - 진행률은 audio의 estimateFraction(조각 진행·예상 시간)이고, 표시 중에는 화면을 주기적으로 갱신한다.
 * - 화면 조작을 막지 않는다(pointer-events 없음). 스크린 리더에는 단계 문구(role=status)만 알리고 바뀌는 숫자는 막대 값으로 둔다.
 */
import { h } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { currentTtsWait, onTtsWait, estimateFraction } from '../../audio/index.js';

/** 이 시간보다 오래 기다릴 때만 표시(ms). */
export const SHOW_DELAY_MS = 300;

/**
 * 표시 요소를 body에 붙이고 대기 상태를 구독한다(앱 시작 시 한 번).
 * @returns {HTMLElement}
 */
export function mountTtsActivity() {
  const label = h('span', { class: 'tts-wait-label', role: 'status' });
  const pct = h('span', { class: 'tts-wait-pct' });
  const bar = h('span', { class: 'tts-wait-fill' });
  const track = h('span', { class: 'tts-wait-bar', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-label': t('ttsWait.synth') }, bar);
  const el = h('div', { class: 'tts-wait', hidden: true },
    h('span', { class: 'tts-wait-row' }, h('span', { class: 'spinner small', 'aria-hidden': 'true' }), label, pct), track);
  document.body.append(el);

  let showTimer = 0, tick = 0, shownPhase = '';
  const paint = () => {
    const job = currentTtsWait();
    if (!job) return;
    const f = estimateFraction(job);
    const synth = job.phase === 'synth';
    const text = job.phase === 'load' ? t('ttsWait.load') : synth ? t('ttsWait.synth') : t('ttsWait.prepare');
    if (shownPhase !== job.phase) { label.textContent = text; shownPhase = job.phase; } // 단계가 바뀔 때만 읽어 준다
    pct.textContent = synth ? t('ttsWait.pct', { n: Math.round(f * 100) }) : '';
    track.classList.toggle('indeterminate', !synth);
    bar.style.width = synth ? `${Math.max(3, f * 100)}%` : '';
    track.setAttribute('aria-valuenow', String(Math.round(f * 100)));
  };
  const hide = () => {
    clearTimeout(showTimer); showTimer = 0;
    clearInterval(tick); tick = 0;
    el.hidden = true; shownPhase = '';
  };
  onTtsWait(() => {
    if (!currentTtsWait()) { hide(); return; }
    if (!el.hidden) { paint(); return; }
    if (!showTimer) showTimer = setTimeout(() => {
      showTimer = 0;
      if (!currentTtsWait()) return;
      el.hidden = false;
      paint();
      tick = setInterval(paint, 200);
    }, SHOW_DELAY_MS);
  });
  return el;
}
