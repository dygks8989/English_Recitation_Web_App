/**
 * 문서 등록(SRS-DOC-001~008, SRS-EXT-007/008, SRS-ERR-001~003).
 * - 직접 입력 탭: 붙여넣기·입력 → 등록.
 * - 파일 탭: 선택·드래그 앤 드롭·공유 수신(1~10개) → 파일별 순차 처리(검증 → 추출 → 미리보기 → 중복 확인 → 등록),
 *   파일별 성공/실패 결과 표시. 실패하면 원인·조치와 [다시 등록]·[텍스트 직접 입력]을 보여 준다.
 */
import { h, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { navigate, replaceTo } from '../../core/router.js';
import { getSetting, setSetting } from '../../data/index.js';
import {
  registerText, registerDocument, structureText, structureBlocks, suggestTitle, LIMITS,
  extractFile, summarize, DocError, findDuplicates, sha256Hex,
} from '../../document/index.js';
import { appBar } from '../components/shell.js';
import { toast, openSheet, errMsg } from '../components/feedback.js';
import { icon } from '../components/icons.js';
import { categoryPicker } from '../components/categoryUi.js';

/** 한 번에 고를 수 있는 파일 수(SRS-DOC-002). */
export const MAX_FILES = 10;
/** 미리보기에 그리는 최대 블록 수. */
const PREVIEW_BLOCKS = 300;
const ACCEPT = '.txt,.pdf,.docx,.hwpx,.hwp,.doc,text/plain,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const SHARE_CACHE = 'share-inbox';

const fmtDate = (iso) => new Date(iso).toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric' });
const stripExt = (name) => name.replace(/\.[^.]+$/, '');

/**
 * @param {HTMLElement} main
 * @param {'text'|'file'|'shared'} [mode]
 */
export async function renderRegister(main, mode = 'text') {
  let ack = !!getSetting('notice.copyrightAck');
  /** 저작권 확인 체크(최초 등록 1회, SRS-DOC-008). 확인 전에는 등록 버튼이 비활성이다. */
  const ackBoxes = [];
  const ackChanged = () => { for (const fn of onAck) fn(); };
  const onAck = [];
  const copyright = () => {
    if (ack) return h('p', { class: 'small muted', style: 'margin: 0' }, t('register.copyrightNotice'));
    const box = h('input', { type: 'checkbox', onChange: (e) => { for (const b of ackBoxes) b.checked = e.target.checked; ackChanged(); } });
    ackBoxes.push(box);
    // 체크하지 않으면 등록 버튼이 꺼져 있으므로, 왜 꺼져 있는지 체크 칸 바로 옆에 적어 둔다.
    return h('label', { class: 'toggle small ack-card' },
      h('span', null, h('strong', null, t('register.copyrightAck')), h('span', { class: 'ack-hint' }, t('register.ackNeeded'))), box);
  };
  const acked = () => ack || ackBoxes.some((b) => b.checked);
  const markAcked = async () => { if (!ack) { ack = true; await setSetting('notice.copyrightAck', true); } };

  const metaFields = (prefix, title = '', titleAction = null) => {
    const field = (id, key, max, multiline) => h('div', { class: 'field' },
      h('label', { for: `${prefix}-${id}` }, t(key), h('span', { class: 'muted small' }, ` (${t('common.optional')})`)),
      h(multiline ? 'textarea' : 'input', {
        id: `${prefix}-${id}`, class: multiline ? 'textarea' : 'input', maxlength: max,
        style: multiline ? 'min-height: 96px; font-family: var(--font-ui); font-size: 15px' : null,
      }));
    // 패키지 카테고리(SRS-PKG-015, 복수): 사용자 사전 적용 범위와 라이브러리 분류에 쓴다.
    let picker = null;
    const catHolder = h('div', { class: 'field' }, h('span', { class: 'label' }, t('category.title'), h('span', { class: 'muted small' }, ` (${t('common.optional')})`)),
      h('span', { class: 'small muted' }, t('category.pkgHint')));
    categoryPicker([], { id: `${prefix}-cats` }).then((p) => { picker = p; catHolder.append(p.el); });
    const titleInput = h('input', { id: `${prefix}-title`, class: 'input', maxlength: LIMITS.title, value: title, required: true });
    const node = h('div', { style: 'display: flex; flex-direction: column; gap: 12px' },
      h('div', { class: 'field' }, h('label', { for: `${prefix}-title` }, t('register.titleLabel')),
        titleAction ? h('div', { class: 'row' }, titleInput, titleAction) : titleInput),
      h('details', null,
        h('summary', { class: 'more-summary' }, t('register.more')),
        h('div', { style: 'display: flex; flex-direction: column; gap: 12px; padding-top: 8px' },
          field('author', 'register.author', LIMITS.author),
          catHolder,
          field('source', 'register.source', LIMITS.source),
          field('desc', 'register.description', LIMITS.description, true))));
    const read = () => {
      const v = (id) => /** @type {HTMLInputElement} */ (node.querySelector(`#${prefix}-${id}`))?.value || '';
      return { title: titleInput.value, author: v('author'), category: (picker?.names() || []).join(', ').slice(0, LIMITS.category),
        categories: picker?.value() || [], source: v('source'), description: v('desc') };
    };
    return { node, titleInput, read };
  };

  /**
   * 중복 확인(SRS-DOC-007). 계속 등록이면 true, 기존 문서를 열거나 취소하면 false.
   * @param {{ hash?: string|null, text: string }} input
   */
  async function checkDuplicates(input) {
    const dups = await findDuplicates(input);
    if (!dups.length) return true;
    return new Promise((resolve) => {
      openSheet({
        title: t('dup.title'),
        sub: dups.slice(0, 3).map((d) => t(d.kind === 'same' ? 'dup.same' : 'dup.similar', { title: d.doc.title, date: fmtDate(d.doc.created_at), pct: Math.round(d.similarity * 100) })).join('\n'),
        items: [
          { label: t('dup.continue'), primary: true, onSelect: () => resolve(true) },
          { label: t('dup.open'), onSelect: () => { resolve(false); navigate(`/doc/${dups[0].doc.id}`); } },
        ],
        onDismiss: () => resolve(false),
      });
    });
  }

  // ===================== 직접 입력 =====================
  const textPane = (() => {
    const text = h('textarea', { id: 'reg-text', class: 'textarea', maxlength: LIMITS.textMax + 1, 'aria-describedby': 'reg-count reg-hint', lang: 'en', spellcheck: 'false' });
    const count = h('span', { id: 'reg-count', class: 'small muted', 'aria-live': 'polite' });
    const preview = h('span', { class: 'small muted' });
    const suggest = h('button', { type: 'button', class: 'btn', style: 'flex-shrink: 0', onClick: () => { meta.titleInput.value = suggestTitle(text.value); } }, t('register.titleSuggest'));
    const meta = metaFields('reg', '', suggest);
    const submit = h('button', { class: 'btn primary block', type: 'submit', disabled: true }, t('register.submit'));
    const error = h('p', { class: 'small', role: 'alert', style: 'margin: 0; color: var(--err-ink)' });
    let previewTimer = null;
    const refresh = () => { submit.disabled = !text.value.trim() || text.value.length > LIMITS.textMax || !acked(); };
    function update() {
      const len = text.value.length;
      count.textContent = t('register.count', { count: len.toLocaleString(), max: LIMITS.textMax.toLocaleString() });
      count.style.color = len > LIMITS.textMax ? 'var(--err-ink)' : '';
      error.textContent = len > LIMITS.textMax ? t('register.err.tooLong', { max: LIMITS.textMax.toLocaleString() }) : '';
      refresh();
      clearTimeout(previewTimer);
      previewTimer = setTimeout(() => {
        const s = structureText(text.value.slice(0, LIMITS.textMax));
        preview.textContent = text.value.trim() ? t('register.preview', { paragraphs: s.paragraphCount, sentences: s.sentenceCount }) : '';
      }, 300);
    }
    text.addEventListener('input', update);
    onAck.push(refresh);
    const form = h('form', { class: 'page', novalidate: true, onSubmit: async (e) => {
      e.preventDefault();
      if (!meta.titleInput.value.trim()) meta.titleInput.value = suggestTitle(text.value);
      submit.disabled = true;
      try {
        const s = structureText(text.value);
        if (!(await checkDuplicates({ text: s.paragraphs.flatMap((p) => p.sentences).join(' ') }))) { refresh(); return; }
        const r = await registerText({ text: text.value, ...meta.read() });
        await markAcked();
        toast(t('register.done', { count: r.sentenceCount }));
        replaceTo(`/doc/${r.documentId}`); // 등록 완료: 뒤로 가기가 빈 등록 화면으로 가지 않게
      } catch (err) {
        error.textContent = err.key ? t(err.key, err.params) : t('error.save');
        refresh();
      }
    } },
      h('div', { class: 'field' },
        h('label', { for: 'reg-text' }, t('register.text')),
        h('span', { id: 'reg-hint', class: 'small muted' }, t('register.textHint')),
        text,
        h('div', { class: 'row' }, preview, h('span', { class: 'spacer' }), count)),
      meta.node, copyright(), error, submit);
    return { node: form, setText: (v) => { text.value = v; update(); }, focus: () => text.focus(), update };
  })();

  // ===================== 파일 =====================
  /** @typedef {{ file: File, status: 'wait'|'working'|'preview'|'done'|'skipped'|'error', progress?: string, error?: DocError, docId?: string, count?: number }} Item */
  /** @type {Item[]} */
  let queue = [];
  let running = false;
  const input = h('input', { type: 'file', multiple: true, accept: ACCEPT, class: 'visually-hidden', id: 'reg-files', onChange: (e) => { addFiles([...e.target.files]); e.target.value = ''; } });
  const notice = h('p', { class: 'small', role: 'alert', style: 'margin: 0; color: var(--err-ink)' });
  const listEl = h('ol', { class: 'file-list', 'aria-live': 'polite' });
  const stage = h('div', { class: 'file-stage' });
  const maxMB = Number(getSetting('document.maxFileMB'));
  const drop = h('div', { class: 'dropzone' },
    icon('upload', 32),
    h('strong', null, t('file.drop')),
    h('span', { class: 'small muted' }, t('file.dropHint', { max: MAX_FILES, mb: maxMB })),
    h('label', { class: 'btn primary', for: 'reg-files' }, icon('file', 18), t('file.pick')), input);
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); addFiles([...(e.dataTransfer?.files || [])]); });
  const filePane = h('div', { class: 'page' }, drop, notice, listEl, stage, copyright());

  /** 파일을 받는다(1~10개). */
  function addFiles(files) {
    notice.textContent = '';
    if (!files.length) return;
    if (running) return;
    if (files.length > MAX_FILES) { notice.textContent = t('file.tooMany', { max: MAX_FILES, count: files.length }); return; }
    queue = files.map((file) => ({ file, status: 'wait' }));
    run();
  }

  function paintList() {
    replaceChildren(listEl, ...queue.map((it) => {
      const st = it.status;
      const label = st === 'working' && it.progress ? it.progress : st === 'done' ? t('file.status.done', { count: it.count }) : t(`file.status.${st}`);
      return h('li', { class: `file-item ${st}` },
        icon('file', 20),
        h('span', { class: 'file-name' }, it.file.name),
        h('span', { class: 'chip file-status' }, label),
        st === 'done' ? h('a', { class: 'btn small-btn', href: `#/doc/${it.docId}` }, t('file.open')) : null,
        st === 'error' && it.error ? errorBox(it.error) : null);
    }));
  }

  /** 오류 안내(SRS-EXT-008): 코드·원인·조치. */
  function errorBox(err) {
    return h('div', { class: 'error-box file-error', role: 'alert' },
      h('strong', null, errMsg(t(`doc.err.${err.code}`))),
      h('div', null, t(`doc.cause.${err.cause}`, err.params)),
      h('div', null, t(`doc.action.${err.cause}`, err.params)));
  }

  async function run() {
    running = true;
    replaceChildren(stage);
    paintList();
    for (const it of queue) {
      it.status = 'working';
      paintList();
      let x;
      try {
        x = await extractFile(it.file, {
          maxBytes: maxMB * 1048576,
          onProgress: (done, total) => { it.progress = t('file.status.progress', { done, total }); paintList(); },
        });
      } catch (e) {
        it.status = 'error';
        it.error = e instanceof DocError ? e : new DocError('E-DOC-003', 'corrupt');
        paintList();
        continue;
      }
      it.status = 'preview';
      paintList();
      const r = await previewAndRegister(it, x);
      if (r) { it.status = 'done'; it.docId = r.documentId; it.count = r.sentenceCount; } else it.status = 'skipped';
      paintList();
    }
    running = false;
    const ok = queue.filter((i) => i.status === 'done');
    const failed = queue.some((i) => i.status === 'error');
    if (queue.length === 1 && ok.length === 1) { replaceTo(`/doc/${ok[0].docId}`); return; }
    replaceChildren(stage, queue.length > 1 ? h('p', { class: 'note', role: 'status' }, t('file.summaryDone', { total: queue.length, ok: ok.length })) : null,
      failed ? h('div', { class: 'row', style: 'flex-wrap: wrap' },
        h('label', { class: 'btn', for: 'reg-files' }, icon('replay', 18), t('file.retry')),
        h('button', { class: 'btn', onClick: () => selectTab('text') }, icon('edit', 18), t('file.toText'))) : null);
  }

  /**
   * 미리보기(SRS-EXT-007)를 보여 주고 등록 또는 건너뛰기를 기다린다.
   * @returns {Promise<{ documentId: string, sentenceCount: number } | null>}
   */
  function previewAndRegister(it, x) {
    return new Promise((resolve) => {
      const sum = summarize(x);
      const opt = { includeTables: true, includeHeaderFooter: false, includeFootnotes: false, removeCandidates: true };
      const firstHeading = x.blocks.find((b) => b.type === 'heading' && !b.origin && b.text.length <= LIMITS.title);
      const meta = metaFields(`f${queue.indexOf(it)}`, firstHeading?.text || stripExt(it.file.name).slice(0, LIMITS.title));
      const resultLine = h('p', { class: 'small', style: 'margin: 0; font-weight: 600' });
      const blockList = h('ol', { class: 'block-list' });
      const error = h('p', { class: 'small', role: 'alert', style: 'margin: 0; color: var(--err-ink)' });
      const excluded = (b) => (b.candidate && opt.removeCandidates) || ((b.origin === 'header' || b.origin === 'footer') && !opt.includeHeaderFooter)
        || (b.origin === 'footnote' && !opt.includeFootnotes) || (b.type === 'table' && !opt.includeTables);
      const badge = (b) => b.candidate ? t('block.candidate') : b.origin && b.origin !== 'body' ? t(`block.${b.origin}`) : b.type === 'heading' ? t('block.heading', { level: b.level }) : t(`block.${b.type}`);
      const paint = () => {
        const s = structureBlocks(x.blocks, opt);
        resultLine.textContent = t('file.result', { paragraphs: s.paragraphCount, sentences: s.sentenceCount });
        submit.disabled = !s.sentenceCount || !acked();
        replaceChildren(blockList, ...x.blocks.slice(0, PREVIEW_BLOCKS).map((b) => h('li', { class: `block-item ${b.type}` + (excluded(b) ? ' excluded' : '') },
          h('span', { class: 'chip' }, badge(b)),
          h('span', { class: 'block-text', lang: 'en' }, b.text))),
        x.blocks.length > PREVIEW_BLOCKS ? h('li', { class: 'small muted' }, t('file.blocksMore', { n: x.blocks.length - PREVIEW_BLOCKS })) : '');
      };
      const toggle = (key, label, n) => n ? h('label', { class: 'toggle' }, t(label, { n }),
        h('input', { type: 'checkbox', checked: opt[key], onChange: (e) => { opt[key] = e.target.checked; paint(); } })) : null;
      const finish = (v) => { replaceChildren(stage); onAck.splice(onAck.indexOf(paint), 1); resolve(v); };
      const submit = h('button', { class: 'btn primary', onClick: async () => {
        error.textContent = '';
        const m = meta.read();
        if (!m.title.trim()) { error.textContent = t('register.err.title'); meta.titleInput.focus(); return; }
        submit.disabled = true;
        try {
          const s = structureBlocks(x.blocks, opt);
          const hash = await sha256Hex(x.bytes);
          if (!(await checkDuplicates({ hash, text: s.paragraphs.flatMap((p) => p.sentences).join(' ') }))) { finish(null); return; }
          const r = await registerDocument(m, s.paragraphs, { file: it.file, fileName: it.file.name, fileHash: hash });
          await markAcked();
          finish(r);
        } catch (err) {
          error.textContent = err.key ? t(err.key, err.params) : t('error.save');
          submit.disabled = false;
        }
      } }, t('file.register'));
      onAck.push(paint);
      const pages = x.pages ? t('file.summaryPages', { chars: sum.chars.toLocaleString(), blocks: sum.blocks, pages: sum.pages }) : t('file.summary', { chars: sum.chars.toLocaleString(), blocks: sum.blocks });
      replaceChildren(stage, h('section', { class: 'card file-preview', 'aria-labelledby': 'fp-h' },
        h('h2', { id: 'fp-h', class: 'section-title', style: 'margin: 0' }, t('file.preview'), ' ', h('span', { class: 'muted' }, it.file.name)),
        h('p', { class: 'small muted', style: 'margin: 0' }, pages, x.encoding ? ` · ${t('file.encoding', { enc: x.encoding.toUpperCase() })}` : ''),
        x.emptyPages.length ? h('p', { class: 'note small' }, t('file.emptyPages', { pages: x.emptyPages.join(', ') })) : null,
        toggle('includeTables', 'file.opt.tables', sum.tables),
        toggle('includeHeaderFooter', 'file.opt.headerFooter', sum.headerFooter),
        toggle('includeFootnotes', 'file.opt.footnotes', sum.footnotes),
        toggle('removeCandidates', 'file.opt.candidates', sum.candidates),
        blockList, resultLine, meta.node, error,
        h('div', { class: 'row' }, h('button', { class: 'btn', onClick: () => finish(null) }, t('file.skip')), h('span', { class: 'spacer' }), submit)));
      paint();
      stage.querySelector('h2')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    });
  }

  // ===================== 탭 =====================
  const tabs = /** @type {const} */ (['text', 'file']);
  const tabBtns = tabs.map((id) => h('button', { role: 'tab', id: `rt-${id}`, 'aria-controls': `rp-${id}`, onClick: () => selectTab(id) }, t(`register.tab.${id}`)));
  const panes = { text: h('div', { role: 'tabpanel', id: 'rp-text', 'aria-labelledby': 'rt-text' }, textPane.node), file: h('div', { role: 'tabpanel', id: 'rp-file', 'aria-labelledby': 'rt-file' }, filePane) };
  function selectTab(id) {
    tabBtns.forEach((b, i) => { b.setAttribute('aria-selected', String(tabs[i] === id)); b.tabIndex = tabs[i] === id ? 0 : -1; });
    for (const k of tabs) panes[k].hidden = k !== id;
    if (id === 'text') textPane.focus();
  }
  const tablist = h('div', { class: 'tabs', role: 'tablist', 'aria-label': t('register.title') }, tabBtns);
  tablist.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const cur = tabs.findIndex((id) => !panes[id].hidden);
    const next = tabs[(cur + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
    selectTab(next);
    tabBtns[tabs.indexOf(next)].focus();
  });

  replaceChildren(main, appBar({ title: t('register.title'), back: '#/' }), tablist, panes.text, panes.file);
  textPane.update();
  selectTab(mode === 'text' ? 'text' : 'file');
  if (mode === 'shared') await receiveShared();

  /** Android 공유 메뉴로 받은 파일·텍스트(SRS-DOC-002, 서비스 워커가 share-inbox 캐시에 넣어 둠). */
  async function receiveShared() {
    if (!('caches' in self)) return;
    const cache = await caches.open(SHARE_CACHE);
    const keys = await cache.keys();
    const files = [];
    let text = '';
    for (const req of keys) {
      const res = await cache.match(req);
      if (!res) continue;
      const kind = res.headers.get('x-kind');
      if (kind === 'file') files.push(new File([await res.blob()], decodeURIComponent(res.headers.get('x-name') || 'shared.txt'), { type: res.headers.get('content-type') || '' }));
      else text += (text ? '\n\n' : '') + await res.text();
      await cache.delete(req);
    }
    if (files.length) addFiles(files);
    else if (text) { selectTab('text'); textPane.setText(text); }
  }
}
