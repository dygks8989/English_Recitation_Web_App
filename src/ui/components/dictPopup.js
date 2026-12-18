/**
 * 사전 팝업(SRS-DIC-002~008, SRS-ITF-014).
 * 상단에 문맥 문장(선택 구간 강조), 표제어·발음 기호·발음 듣기, 품사별 번호 매긴 한국어 뜻(10개 초과는 더보기),
 * 온라인 보강 영영 풀이·예문(의미별 최대 3개), 구는 숙어/직역 + 단어별 뜻 목록(탭하면 그 단어 검색).
 * 결과 없음(E-DIC-001)·검색 실패(E-DIC-002)는 구분해 안내하고 유사 단어를 제안한다.
 * 팝업 안 이동(유사 단어·단어별 뜻·구간 숙어)은 내부 기록으로 "뒤로" 돌아갈 수 있다.
 */
import { h, replaceChildren } from '../../core/dom.js';
import { trackOverlay } from '../../core/router.js';
import { t } from '../../core/i18n.js';
import { getSetting } from '../../data/index.js';
import { getTTSProvider } from '../../audio/index.js';
import { getDictionary, findVocab, POS_KEYS, PHRASE_MIN, PHRASE_MAX, wordTokens } from '../../words/index.js';
import { tagWords } from '../../learning/index.js';
import { icon } from './icons.js';
import { copyText, errMsg, keepScroll } from './feedback.js';
import { clearPick } from './wordPick.js';
import { favoriteButton, openManualEntry, openMeaningEditor, favoritePayload } from './vocabUi.js';
import { openUserEntryEditor, userEntriesSection } from './userDictUi.js';

/** 한 번에 보이는 뜻 수(SRS-DIC-007: 10개 초과는 더보기). */
export const SENSE_LIMIT = 10;
/** 의미별 예문 수(SRS-DIC-005). */
export const EXAMPLE_LIMIT = 3;

/**
 * @typedef {{ kind: 'word', surface: string, lemma?: string, tag?: string | null, initial?: boolean } | { kind: 'phrase', words: string[], tags?: (string | null)[], initial?: boolean }} DictQuery initial: 문장 첫 단어(대소문자 구분)
 * @typedef {{ text: string, start: number, end: number }} DictContext 문맥 문장과 강조 구간(글자 위치)
 * @typedef {{
 *   context?: DictContext,
 *   sentenceId?: string,
 *   documentId?: string,
 *   actions?: (res: any, query: DictQuery) => Node | null,
 *   onManual?: (term: string) => void,
 *   categories?: string[],
 *   onClose?: () => void,
 * }} DictPopupOptions
 *   categories: 지금 패키지의 카테고리(사용자 사전 적용 범위, 없으면 모든 항목)
 *   onClose: 팝업이 닫힌 뒤(단어장 목록 새로 그리기 등)
 *   actions: 결과 머리에 붙일 버튼(기본: 단어장 즐겨찾기 ☆/★), onManual: 결과 없음·실패 시 "직접 등록"(기본: 단어장 직접 등록)
 */

/** 단어 발음 듣기. */
export function speakTerm(term) {
  const p = getTTSProvider(getSetting('voice.provider'));
  p?.speak(term, { locale: getSetting('voice.locale'), voiceId: getSetting('voice.voiceName') || undefined, rate: getSetting('voice.rate'), volume: getSetting('voice.volume') });
}

/** 품사 순서대로 묶는다(SRS-DIC-007). */
function groupByPos(senses) {
  const groups = new Map();
  for (const s of senses) {
    if (!groups.has(s.pos)) groups.set(s.pos, []);
    groups.get(s.pos).push(s);
  }
  return [...groups.entries()].sort((a, b) => POS_KEYS.indexOf(a[0]) - POS_KEYS.indexOf(b[0]));
}

/**
 * 품사별 번호 뜻 목록. mode 'ko': 한국어 뜻 + 영어 풀이(작게), 'en': 영어 풀이 + 예문.
 * @param {any[]} senses
 * @param {'ko'|'en'} mode
 */
export function senseList(senses, mode) {
  const list = mode === 'ko' ? senses.filter((s) => s.ko) : senses.filter((s) => s.en);
  const wrap = h('div', { class: 'senses' });
  let expanded = false;
  const paint = () => {
    let shown = 0;
    const parts = [];
    for (const [pos, ss] of groupByPos(list)) {
      const items = [];
      for (const s of ss) {
        if (!expanded && shown >= SENSE_LIMIT) break;
        shown++;
        items.push(h('li', null,
          mode === 'ko'
            ? [h('span', { class: 'ko' }, s.ko), s.machine ? h('span', { class: 'chip warn small-chip' }, t('dict.machine')) : null,
              s.en ? h('span', { class: 'en', lang: 'en' }, s.en) : null]
            : [s.ko ? [h('span', { class: 'ko' }, s.ko), s.machine ? h('span', { class: 'chip warn small-chip' }, t('dict.machine')) : null] : null,
              h('span', { class: mode === 'en' && !s.ko ? 'def' : 'en', lang: 'en' }, s.en),
              s.examples.slice(0, EXAMPLE_LIMIT).map((x) => h('span', { class: 'ex', lang: 'en' }, x))]));
      }
      if (items.length) parts.push(h('section', { class: 'pos-group' }, h('h4', null, h('span', { class: 'pos-tag', dataset: { pos } }, t(`dict.pos.${pos}`))), h('ol', null, items)));
    }
    const more = !expanded && list.length > SENSE_LIMIT
      ? h('button', { class: 'btn ghost more', onClick: () => { expanded = true; paint(); } }, t('dict.more', { n: list.length - SENSE_LIMIT })) : null;
    replaceChildren(wrap, ...parts, ...(more ? [more] : []));
  };
  paint();
  return wrap;
}

/** 출처 표시(CC BY-SA 저작자 표시, AI 작성 뜻 구분). */
function sourceNote(entry, online) {
  const parts = [];
  if (entry) parts.push(t(entry.source === 'bundled:ai' ? 'dict.sourceAi' : entry.source === 'bundled:app' ? 'dict.sourceApp' : 'dict.sourceBundled'));
  if (online) parts.push(t('dict.sourceOnline'));
  return parts.length ? h('p', { class: 'dict-source small muted' }, parts.join(' · ')) : null;
}

/**
 * 단어장 "내 뜻" 영역: 단어장 단어의 뜻 가운데 사용자가 더하거나 고친 뜻(mine). 없으면 null.
 * @param {any} vocab 단어장 단어(없으면 null)
 * @param {() => void} onEdit
 */
function vocabMeanings(vocab, onEdit) {
  const list = (vocab?.senses || []).filter((s) => s.mine && s.ko);
  if (!list.length) return null;
  return h('section', { class: 'dict-user dict-mine', 'aria-label': t('wbk.myMeanings') },
    h('h3', null, icon('starFill', 16), t('wbk.myMeanings')),
    h('div', { class: 'dict-user-row' },
      h('ul', { class: 'dict-mine-list' }, list.map((s) => h('li', null,
        h('span', { class: 'pos-tag', dataset: { pos: s.pos } }, t(`dict.pos.${s.pos}`)), ' ', h('strong', { class: 'dict-user-mean' }, s.ko)))),
      h('button', { class: 'icon-btn', 'aria-label': t('wbk.meaningEditN', { term: vocab.display }), onClick: onEdit }, icon('edit', 18))));
}

/**
 * 사전 팝업을 연다.
 * @param {DictQuery} query
 * @param {DictPopupOptions} [opt]
 * @returns {() => void} 닫기
 */
export function openDictionary(query, opt = {}) {
  const prevFocus = document.activeElement;
  const vocabCtx = opt.context ? { text: opt.context.text, sentenceId: opt.sentenceId || null, documentId: opt.documentId || null } : null;
  const actions = opt.actions || ((res) => favoriteButton(res, vocabCtx));
  const onManual = opt.onManual || ((term) => { openManualEntry(term, vocabCtx); });
  /** @type {DictQuery[]} */
  const stack = [];
  let current = query;
  let ctl = new AbortController();
  const body = h('div', { class: 'dict-body', 'aria-live': 'polite' });
  const backBtn = h('button', { class: 'icon-btn sm', 'aria-label': t('common.back'), hidden: true, onClick: () => back() }, icon('back', 20));
  const closeBtn = h('button', { class: 'icon-btn sm', 'aria-label': t('common.close'), onClick: () => close() }, icon('close', 20));
  const ctxEl = opt.context ? h('blockquote', { class: 'dict-context', lang: 'en', 'aria-label': t('dict.context') },
    opt.context.text.slice(0, opt.context.start), h('mark', null, opt.context.text.slice(opt.context.start, opt.context.end)), opt.context.text.slice(opt.context.end)) : null;
  const sheet = h('div', { class: 'sheet dict-sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('dict.title'), tabindex: '-1' },
    h('div', { class: 'dict-top' }, backBtn, h('span', { class: 'small muted', style: 'flex: 1' }, t('dict.title')), closeBtn),
    ctxEl, body);
  const scrim = h('div', { class: 'sheet-scrim', onClick: (e) => { if (e.target === scrim) close(); } }, sheet);
  const restoreScroll = keepScroll(scrim);
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };

  let untrack = () => {};
  function close() {
    if (!scrim.isConnected) return;
    untrack();
    ctl.abort();
    scrim.remove();
    document.removeEventListener('keydown', onKey, true);
    clearPick();
    /** @type {any} */ (prevFocus)?.focus?.({ preventScroll: true });
    restoreScroll();
    opt.onClose?.();
  }
  function go(q) { stack.push(current); current = q; run(); }
  function back() { if (stack.length) { current = /** @type {DictQuery} */ (stack.pop()); run(); } }

  /** 머리: 표제어·발음 기호·발음 듣기·추가 버튼. */
  function head(term, phonetic, res, badge) {
    return h('div', { class: 'dict-head' },
      h('div', { class: 'dict-term' },
        h('h2', { lang: 'en' }, term),
        badge || null,
        phonetic ? h('span', { class: 'phon', lang: 'en' }, phonetic) : null),
      h('button', { class: 'icon-btn', 'aria-label': t('dict.speak', { term }), onClick: () => speakTerm(term) }, icon('volume', 22)),
      h('button', { class: 'icon-btn', 'aria-label': t('dict.copy', { term }), title: t('common.copy'), onClick: () => copyText(term) }, icon('copy', 20)),
      actions(res, current) || null);
  }

  /** 결과 없음·실패 안내(SRS-ITF-014). */
  function problem(res, term) {
    const code = res.status === 'failed' ? 'E-DIC-002' : 'E-DIC-001';
    return h('div', { class: 'dict-problem' },
      h('div', { class: 'error-box', role: 'alert' },
        h('strong', null, errMsg(t(`dict.err.${code}`))),
        h('div', null, t(`dict.cause.${code}`)),
        h('div', null, t(`dict.action.${code}`))),
      res.suggestions?.length ? h('div', { class: 'field' }, h('span', { class: 'label' }, t('dict.suggest')),
        h('div', { class: 'chip-row' }, res.suggestions.map((w) => h('button', { class: 'toggle-chip', lang: 'en', onClick: () => go({ kind: 'word', surface: w }) }, w)))) : null,
      h('div', { class: 'row' },
        res.status === 'failed' ? h('button', { class: 'btn', onClick: () => run() }, t('dict.retry')) : null,
        h('button', { class: 'btn', onClick: () => { close(); onManual(term); } }, t('dict.manual'))));
  }

  function renderWord(res) {
    const e = res.entry, o = res.online;
    const term = e?.term || res.lemma;
    const out = [head(term, res.phonetic, res, null)];
    // 원형 복원 안내와 다른 후보(running → run · running)
    if (res.candidates.length > 1 || (e && e.term.toLowerCase() !== String(res.query).toLowerCase().replace(/[^a-z'-]/g, ''))) {
      out.push(h('div', { class: 'chip-row dict-forms' },
        h('span', { class: 'small muted' }, t('dict.forms', { query: res.query })),
        // 대소문자가 다른 표제어(god · God)는 다른 후보다: 표제어와 같은 철자만 눌림 표시
        res.candidates.map((c) => h('button', { class: 'toggle-chip', lang: 'en', 'aria-pressed': String(c === term || (!res.candidates.includes(term) && c === term.toLowerCase())),
          onClick: () => { if (c !== term) { current = { kind: 'word', surface: res.query, lemma: c, initial: current.initial }; run(); } } }, c))));
    }
    if (res.status !== 'ok') { out.push(problem(res, term)); return out; }
    if (e) out.push(senseList(e.senses, 'ko'));
    else out.push(h('p', { class: 'note' }, t(o?.senses.some((s) => s.ko) ? 'dict.machineOnly' : 'dict.noKorean')));
    if (o?.senses.length) out.push(h('details', { class: 'dict-online', open: !e },
      h('summary', null, t('dict.online')), senseList(o.senses, 'en')));
    out.push(sourceNote(e, o));
    return out;
  }

  function renderPhrase(res) {
    if (res.idiom) {
      return [head(res.idiom.term, res.idiom.phonetic, res, h('span', { class: 'chip ok' }, t('dict.idiom'))),
        senseList(res.idiom.senses, 'ko'), sourceNote(res.idiom, null)];
    }
    // 기계 번역(번역 어댑터)이면 "기계 번역" + 공급자, 아니면 숙어를 반영한 단어별 "직역"(SRS-DIC-003/008)
    const lit = res.literal;
    const out = [head(res.query, '', res, h('span', { class: 'chip plain' }, t(lit.machine ? 'dict.machine' : 'dict.literal')))];
    out.push(h('p', { class: 'dict-literal', lang: 'ko' }, lit.text));
    out.push(h('p', { class: 'small muted dict-tr-source' }, lit.machine ? t('translate.by', { provider: t(`translate.provider.${lit.provider}`) }) : t('dict.literalHint')));
    if (res.inner) {
      const e = res.inner.entry;
      out.push(h('button', { class: 'dict-inner', onClick: () => go({ kind: 'phrase', words: res.words.slice(res.inner.start, res.inner.end) }) },
        h('span', { class: 'chip ok' }, t('dict.idiom')), h('strong', { lang: 'en' }, e.term),
        h('span', { class: 'muted' }, e.senses.find((s) => s.ko)?.ko || ''), icon('chevron', 16)));
    }
    out.push(h('div', { class: 'field' }, h('span', { class: 'label' }, t('dict.wordList')),
      h('ul', { class: 'dict-words' }, res.wordList.map((w, i) => h('li', null, h('button', { onClick: () => go({ kind: 'word', surface: w.surface, tag: res.tags?.[i], initial: i === 0 && !!current.initial }) },
        h('strong', { lang: 'en' }, w.surface), w.lemma !== w.surface.toLowerCase() ? h('span', { class: 'muted small', lang: 'en' }, ` (${w.lemma})`) : null,
        h('span', { class: 'mean' }, w.meaning || t('dict.noMeaning')), icon('chevron', 16)))))));
    return out;
  }

  async function run() {
    ctl.abort();
    ctl = new AbortController();
    const signal = ctl.signal;
    backBtn.hidden = !stack.length;
    replaceChildren(body, h('p', { class: 'muted' }, t('dict.loading')));
    const dict = getDictionary();
    try {
      const cats = opt.categories;
      const res = current.kind === 'phrase' && current.words.length >= PHRASE_MIN
        ? await dict.lookupPhrase(current.words, { signal, categories: cats, tags: current.tags, initial: !!current.initial })
        : await dict.lookupWord(current.kind === 'word' ? current.surface : current.words[0],
          { signal, lemma: current.kind === 'word' ? current.lemma : undefined, categories: cats, tag: current.kind === 'word' ? current.tag : current.tags?.[0], initial: !!current.initial });
      if (signal.aborted) return;
      const nodes = (res.type === 'phrase' ? renderPhrase(res) : renderWord(res)).flat().filter(Boolean);
      // 사용자 사전(SRS-DIC-009): 표제어 바로 아래에 "내 사전" 뜻, 없으면 등록 버튼
      const myTerm = res.type === 'phrase' ? (res.idiom?.term || res.query) : (res.entry?.term || res.lemma);
      const edit = async (entry) => { const r = await openUserEntryEditor(entry ? { entry } : { term: myTerm, categories: cats || [] }); if (r) run(); };
      const mine = await userEntriesSection(res.user, edit, myTerm);
      // 단어장 "내 뜻": 내 사전에 등록하지 않고 이 단어에 더하거나 고친 뜻(단어장에 저장, 기본 동작일 때만)
      const payload = opt.actions ? null : favoritePayload(res);
      const vocab = payload ? await findVocab(payload.term).catch(() => null) : null;
      if (signal.aborted) return;
      const editMeaning = async () => { if (await openMeaningEditor(res, vocabCtx)) run(); };
      const myMeanings = vocabMeanings(vocab, editMeaning);
      const addRow = h('div', { class: 'row dict-user-add' },
        payload ? h('button', { class: 'btn ghost small-btn', onClick: editMeaning }, icon('plus', 16), t('wbk.meaningAdd')) : null,
        h('button', { class: 'btn ghost small-btn', onClick: () => edit(null) }, icon('plus', 16), t(res.user?.length ? 'udict.addAnother' : 'udict.addHere')));
      const at = nodes[0]?.classList?.contains('dict-head') ? 1 : 0;
      nodes.splice(at, 0, myMeanings, mine, addRow);
      replaceChildren(body, ...nodes);
    } catch (err) {
      if (signal.aborted) return;
      console.error(err);
      const term = current.kind === 'word' ? current.surface : current.words.join(' ');
      replaceChildren(body, problem({ status: 'failed', suggestions: [] }, term));
    }
  }

  document.body.append(scrim);
  untrack = trackOverlay(close);
  document.addEventListener('keydown', onKey, true);
  sheet.focus();
  run();
  return close;
}

/**
 * 키보드·보조기기용 단어 고르기(SRS-DIC-001 대체 경로): 문장 단어를 칩으로 보여 주고,
 * 탭하면 그 단어를, "구 선택"을 켜면 시작·끝 두 단어를 골라 구를 검색한다.
 * @param {string} text 문장
 * @param {(from: number, to: number, tokens: { text: string, start: number, end: number }[]) => void} onPick
 * @param {{ text: string, start: number, end: number }[]} tokens
 */
export function openWordChooser(text, tokens, onPick) {
  let phrase = false;
  let first = -1;
  let untrack = () => {};
  const close = () => { if (!scrim.isConnected) return; untrack(); scrim.remove(); document.removeEventListener('keydown', onKey, true); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  const hint = h('p', { class: 'small muted sheet-sub' }, t('dict.chooseHint'));
  const chips = h('div', { class: 'chip-row word-chooser', lang: 'en' });
  const paint = () => {
    hint.textContent = t(phrase ? (first < 0 ? 'dict.choosePhraseStart' : 'dict.choosePhraseEnd') : 'dict.chooseHint');
    replaceChildren(chips, ...tokens.map((tk, i) => h('button', { class: 'toggle-chip', 'aria-pressed': String(i === first), onClick: () => {
      if (!phrase) { close(); onPick(i, i, tokens); return; }
      if (first < 0) { first = i; paint(); return; }
      const a = Math.min(first, i), b = Math.max(first, i);
      close();
      onPick(a, Math.min(b, a + PHRASE_MAX - 1), tokens);
    } }, tk.text)));
  };
  const toggle = h('label', { class: 'toggle' }, t('dict.phraseMode'),
    h('input', { type: 'checkbox', onChange: (e) => { phrase = e.currentTarget.checked; first = -1; paint(); } }));
  const sheet = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('dict.lookupWord') },
    h('h2', null, t('dict.lookupWord')), hint, chips, toggle, h('button', { class: 'sheet-item muted', onClick: close }, t('common.cancel')));
  const scrim = h('div', { class: 'sheet-scrim', onClick: (e) => { if (e.target === scrim) close(); } }, sheet);
  paint();
  document.body.append(scrim);
  untrack = trackOverlay(close);
  document.addEventListener('keydown', onKey, true);
  /** @type {HTMLElement | null} */ (chips.querySelector('button'))?.focus();
  return close;
}

/**
 * 선택 결과(WordPick)로 사전 팝업을 연다: 1단어 = 단어 검색, 2~50단어 = 구 검색.
 * @param {{ text: string, tokens: { text: string, start: number, end: number }[], from: number, to: number }} pick
 * @param {DictPopupOptions} [opt]
 */
export function openDictionaryForPick(pick, opt = {}) {
  const words = pick.tokens.slice(pick.from, pick.to + 1).map((x) => x.text);
  const context = { text: pick.text, start: pick.tokens[pick.from].start, end: pick.tokens[pick.to].end };
  const tags = contextTags(pick.text, pick.tokens.slice(pick.from, pick.to + 1));
  const initial = isSentenceInitial(pick.text, pick.tokens[pick.from].start);
  return openDictionary(words.length > 1 ? { kind: 'phrase', words, tags, initial } : { kind: 'word', surface: words[0], tag: tags[0], initial }, { context, ...opt });
}

/**
 * 문장 첫 단어인지(대소문자 구분용): 앞에 따옴표·괄호만 있거나 바로 앞이 문장 끝 부호(. ! ?)이면 참.
 * @param {string} text @param {number} start
 */
export function isSentenceInitial(text, start) {
  const before = String(text).slice(0, start).replace(/[\s"'“”‘’(\[{—–-]+$/, '');
  return !before || /[.!?…]$/.test(before);
}

/**
 * 문장 속 품사(SRS-DIC-002): 문장 전체를 태깅해 고른 단어들의 태그를 돌려준다(못 맞추면 null).
 * @param {string} text @param {{ start: number }[]} picked
 * @returns {(string | null)[]}
 */
export function contextTags(text, picked) {
  try {
    const toks = wordTokens(text);
    const tags = tagWords(toks.map((x) => x.text));
    return picked.map((p) => { const i = toks.findIndex((x) => x.start === p.start); return i < 0 ? null : tags[i] || null; });
  } catch { return picked.map(() => null); }
}
