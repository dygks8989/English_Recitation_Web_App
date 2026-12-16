/**
 * 취약 부분 재학습(SRS-SPK-013): 콘텐츠의 말하기 결과 중 통과 기준 미만 문장, 누락·추가·순서 오류 단어나
 * 발음 점수 60점 미만 단어가 있는 문장만 모아 보여 준다.
 * - 문장 재학습: 모은 문장으로 말하기 복습을 시작한다(복습 학습 화면, 이력·숙련도 반영).
 * - 단어 반복: 오류 단어를 골라 듣기(원문 음성)·말하기(녹음 → 음성 인식 → 맞음/틀림)를 원하는 만큼 반복한다.
 */
import { h, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { renderTicket } from '../../core/router.js';
import { getSetting, get, STORES } from '../../data/index.js';
import { loadPackageText } from '../../document/index.js';
import { loadWeakSpots, compareTexts } from '../../learning/index.js';
import { getTTSProvider, getSTTProvider, createRecorder, createTimerRecorder, liveSttBlocksRecording } from '../../audio/index.js';
import { appBar } from '../components/shell.js';
import { icon } from '../components/icons.js';
import { toast } from '../components/feedback.js';
import { startSentenceStudy } from './review.js';

/** 단어 말하기 최대 녹음(ms)·무음 종료(ms). */
const WORD_MAX_MS = 6000;
const WORD_SILENCE_MS = 1500;

/**
 * 말한 결과가 목표 단어를 포함하는지(누락이 없으면 맞음).
 * @param {string} word
 * @param {string} said
 */
export function wordSpoken(word, said) {
  return !!said.trim() && compareTexts([word], said, {}).counts.M === 0;
}

/**
 * @param {HTMLElement} main
 * @param {string} contentId
 */
export async function renderWeakStudy(main, contentId) {
  const current = renderTicket();
  const content = await get(STORES.contents, contentId);
  const ctx = content && await loadPackageText(content.package_id);
  const spots = content ? await loadWeakSpots(contentId) : [];
  if (!current()) return () => {};
  const back = content ? `#/pkg/${content.package_id}/learn` : '#/';
  if (!content || !ctx) { replaceChildren(main, appBar({ title: t('viewer.notFound'), back })); return () => {}; }
  const textOf = (ids) => ids.map((id) => ctx.byId.get(id)?.text).filter(Boolean).join(' ');
  const items = spots.filter((s) => s.sentenceIds.every((id) => ctx.byId.has(id)))
    .sort((a, b) => (ctx.order.get(a.sentenceIds[0]) ?? 0) - (ctx.order.get(b.sentenceIds[0]) ?? 0));

  const recorder = createRecorder();
  const timerRec = createTimerRecorder(); // Android 브라우저 인식 중에는 녹음하지 않는다(liveSttBlocksRecording)
  let activeRec = recorder;
  let disposed = false;
  /** @type {{ word: string, tries: number, ok: number, last: boolean | null, said: string, rec: 'idle'|'recording'|'recognizing' } | null} */
  let drill = null;
  let sttSession = null;
  const drillBox = h('section', { class: 'card weak-drill', 'aria-live': 'polite', hidden: true });

  const tts = () => getTTSProvider(getSetting('voice.provider'));
  const ttsOpts = () => ({ locale: getSetting('voice.locale'), voiceId: getSetting('voice.voiceName') || undefined, rate: Number(getSetting('voice.rate')), volume: Number(getSetting('voice.volume')) });
  let speaking = null;
  function listen(text) {
    speaking?.cancel();
    const p = tts();
    if (!p) { toast(t('player.noEngine')); return; }
    speaking = p.speak(text, ttsOpts());
    speaking.done.catch(() => toast(t('player.error')));
  }

  async function startWord() {
    if (!drill || drill.rec !== 'idle') return;
    speaking?.cancel();
    const provider = getSTTProvider(getSetting('learning.sttProvider'));
    if (!provider) { toast(t('error.stt.unsupported')); return; }
    const liveOnly = provider.mode === 'live' && liveSttBlocksRecording();
    if (liveOnly) recorder.release();
    activeRec = liveOnly ? timerRec : recorder;
    try {
      await activeRec.start({ maxMs: WORD_MAX_MS, silenceMs: WORD_SILENCE_MS, onAutoStop: () => stopWord() });
    } catch (err) { toast(t(err.key || 'error.mic.denied')); return; }
    if (disposed) { activeRec.release(); return; }
    sttSession = provider.mode === 'live' ? provider.listen({ locale: getSetting('voice.locale') }) : null;
    drill.rec = 'recording';
    paintDrill();
  }

  async function stopWord() {
    if (!drill || drill.rec !== 'recording') return;
    drill.rec = 'recognizing';
    paintDrill();
    const blob = await activeRec.stop();
    let text = '';
    try {
      const provider = getSTTProvider(getSetting('learning.sttProvider'));
      if (sttSession) { const s = sttSession; sttSession = null; text = (await s.stop()).text; }
      else if (provider?.mode === 'file' && blob) {
        const reference = getSetting('learning.sttReference') ? drill.word : undefined;
        text = (await provider.recognize(blob, { locale: getSetting('voice.locale'), reference })).text;
      }
    } catch { text = ''; }
    if (disposed || !drill) return;
    drill.rec = 'idle';
    if (!text.trim()) { toast(t('error.stt.empty')); paintDrill(); return; }
    drill.tries++;
    drill.last = wordSpoken(drill.word, text);
    if (drill.last) drill.ok++;
    drill.said = text;
    paintDrill();
  }

  function openDrill(word) {
    drill = { word, tries: 0, ok: 0, last: null, said: '', rec: 'idle' };
    paintDrill();
    drillBox.scrollIntoView({ block: 'nearest' });
    listen(word);
  }

  function paintDrill() {
    drillBox.hidden = !drill;
    if (!drill) return;
    const d = drill;
    replaceChildren(drillBox, h('div', { class: 'row' },
        h('h2', { class: 'section-title', style: 'margin: 0; flex: 1' }, t('weak.drillTitle')),
        h('button', { class: 'icon-btn', 'aria-label': t('common.close'), onClick: () => { drill = null; speaking?.cancel(); paintDrill(); } }, icon('close'))),
      h('p', { class: 'weak-word', lang: 'en' }, d.word),
      h('div', { class: 'row', style: 'gap: 8px; flex-wrap: wrap' },
        h('button', { class: 'btn', onClick: () => listen(d.word) }, icon('volume', 18), t('weak.listen')),
        h('button', { class: 'btn primary', disabled: d.rec === 'recognizing', onClick: () => (d.rec === 'recording' ? stopWord() : startWord()) },
          icon('recite', 18), t(d.rec === 'recording' ? 'weak.stop' : d.rec === 'recognizing' ? 'weak.recognizing' : 'weak.speak'))),
      d.last == null ? h('p', { class: 'small muted', style: 'margin: 0' }, t('weak.drillHint'))
        : h('p', { class: 'small', role: 'status', style: 'margin: 0' },
          h('span', { class: 'chip ' + (d.last ? 'ok' : 'warn') }, t(d.last ? 'weak.correct' : 'weak.wrong')), ' ',
          t('weak.said', { text: d.said })),
      h('p', { class: 'small muted', style: 'margin: 0' }, t('weak.tally', { tries: d.tries, ok: d.ok })));
  }

  const reasonText = (w) => w.reasons.map((r) => t(`weak.reason.${r}`)).join(' · ') + (w.score != null ? ` ${w.score}` : '');
  const list = items.length
    ? h('ul', { class: 'review-list' }, items.map((s) => h('li', { class: 'review-item' },
      h('div', { class: 'review-text' },
        h('p', { lang: 'en', class: 'review-sentence' }, textOf(s.sentenceIds)),
        h('div', { class: 'row small', style: 'gap: 6px; flex-wrap: wrap' },
          h('span', { class: 'chip ' + (s.passed ? 'plain' : 'warn') }, t('weak.rate', { rate: s.rate })),
          s.words.map((w) => h('button', { class: 'toggle-chip weak-chip', lang: 'en', title: reasonText(w), 'aria-label': t('weak.wordLabel', { word: w.text, why: reasonText(w) }), onClick: () => openDrill(w.text) }, w.text)))),
      h('button', { class: 'icon-btn', 'aria-label': t('weak.listenSentence'), onClick: () => listen(textOf(s.sentenceIds)) }, icon('volume')))))
    : h('div', { class: 'empty' }, h('h2', null, t('weak.empty')), h('p', { class: 'muted' }, t('weak.emptyBody')));

  const sentences = items.flatMap((s) => s.sentenceIds).filter((id, i, a) => a.indexOf(id) === i).map((id) => ({ id, text: ctx.byId.get(id).text }));
  replaceChildren(main, appBar({ title: t('weak.title'), sub: content.name, back }),
    h('div', { class: 'page' },
      h('p', { class: 'small muted', style: 'margin: 0' }, t('weak.hint')),
      items.length ? h('button', { class: 'btn primary', onClick: () => startSentenceStudy(sentences, 'speak', 'weak', location.hash) }, t('weak.restudy', { n: sentences.length })) : null,
      drillBox,
      list));
  paintDrill();
  return () => { disposed = true; speaking?.cancel(); sttSession?.stop?.().catch?.(() => {}); recorder.release(); timerRec.release(); };
}
