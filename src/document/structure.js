/**
 * 문서 구조 편집 모델(SRS-TXT-005~013, SRS-ERR-004). 저장소에 의존하지 않는 순수 함수만 둔다.
 *
 * 모델은 장·절과 문단을 문서 순서대로 늘어놓은 평면 목록(items)이다.
 * - 문단의 소속 장·절 = 앞쪽에서 가장 가까운 장·절, 장·절의 상위 = 앞쪽에서 레벨이 더 낮은(상위) 가장 가까운 장·절.
 * - 저장할 때 toRecords()가 parent_chapter_id·parent_id·순서 값(order_no)을 중복·누락 없이 다시 매긴다(SRS-TXT-010 ②).
 * - 휴지통(trash)과 병합으로 흡수된 문장(gone)도 모델에 들어 있어, 실행 취소는 모델 전체 사본으로 처리한다.
 *
 * - 장·절은 어느 문장 앞뒤에도 둘 수 있다. 문단 가운데에 넣으면 문단을 나누고 뒷부분에 cont(이어지는 문단) 표시를 하며,
 *   그 장·절이 빠지면 cont 문단을 앞 문단에 다시 붙인다.
 *
 * @typedef {{ id: string, text: string, merged_from?: string[], gap?: number, indent?: boolean }} SentenceItem gap: 앞 문장과의 간격(0 이어 쓰기, 1 줄바꿈, 2 빈 줄), indent: 문장 앞 들여쓰기
 * @typedef {{ kind: 'chapter', id: string, level: number, number: string, title: string }} ChapterItem
 * @typedef {{ kind: 'para', id: string, block_type: string, restored?: boolean, cont?: boolean, sentences: SentenceItem[] }} ParaItem
 * @typedef {{ id: string, text: string, paragraph_id: string, after_id: string|null, deleted_at: string, merged_from?: string[] }} TrashItem
 * @typedef {{ id: string, text: string, paragraph_id: string, merged_into: string, deleted_at: string }} GoneItem
 * @typedef {{ id: string, sentence_id: string, prev_text: string, change_type: 'edit'|'merge'|'split', created_at: string }} Revision
 * @typedef {{ documentId: string, items: (ChapterItem|ParaItem)[], trash: TrashItem[], gone: GoneItem[], revisions: Revision[] }} StructModel
 */

/** 문장 길이 제한(SRS-TXT-011). */
export const SENTENCE_MAX = 2000;
/** 분리 오류 의심 기준(SRS-ERR-004): 3단어 미만 또는 100단어 초과. */
export const SUSPECT = Object.freeze({ min: 3, max: 100 });
/** 장·절 최대 단계(SRS-TXT-008). */
export const MAX_LEVEL = 3;
/** 휴지통 최소 보관 일수(SRS-TXT-013). */
export const TRASH_DAYS = 30;

const uid = () => crypto.randomUUID();
const stamp = () => new Date().toISOString();
const words = (s) => s.trim().split(/\s+/).filter(Boolean);

/** 장·절 표시 이름. */
export const chapterLabel = (c) => [c.number, c.title].filter(Boolean).join(' ');

/** 분리 오류 의심 문장인지(SRS-ERR-004). */
export function isSuspect(text) {
  const n = words(text).length;
  return n < SUSPECT.min || n > SUSPECT.max;
}

/**
 * 저장소 레코드로 모델을 만든다.
 * @param {string} documentId
 * @param {{ chapters: any[], paragraphs: any[], sentences: any[] }} rec sentences에는 삭제·흡수된 문장도 포함
 * @returns {StructModel}
 */
export function fromRecords(documentId, rec) {
  const flow = [
    ...rec.chapters.map((c) => ({ f: c.flow_no ?? 0, item: /** @type {ChapterItem} */ ({ kind: 'chapter', id: c.id, level: c.level, number: c.number || '', title: c.title || '' }) })),
    ...rec.paragraphs.map((p) => ({ f: p.flow_no ?? p.order_no, item: /** @type {ParaItem} */ ({ kind: 'para', id: p.id, block_type: p.block_type || 'paragraph', restored: !!p.restored, cont: !!p.cont, sentences: [] }) })),
  ].sort((a, b) => a.f - b.f || (a.item.kind === 'chapter' ? -1 : 1));
  const items = flow.map((x) => x.item);
  const paraById = new Map(items.filter((i) => i.kind === 'para').map((p) => [p.id, p]));
  const trash = [];
  const gone = [];
  for (const s of [...rec.sentences].sort((a, b) => a.order_no - b.order_no)) {
    if (s.merged_into) gone.push({ id: s.id, text: s.text, paragraph_id: s.paragraph_id, merged_into: s.merged_into, deleted_at: s.deleted_at });
    else if (s.deleted_at) trash.push({ id: s.id, text: s.text, paragraph_id: s.paragraph_id, after_id: s.restore_after ?? null, deleted_at: s.deleted_at, merged_from: s.merged_from || undefined });
    else paraById.get(s.paragraph_id)?.sentences.push({ id: s.id, text: s.text, merged_from: s.merged_from || undefined, gap: s.gap_before || 0, indent: !!s.indent });
  }
  return { documentId, items, trash, gone, revisions: [] };
}

/**
 * 등록용: 구조화 문단(제목 문단 포함)을 모델로 만든다. 제목 문단은 장·절이 된다.
 * @param {string} documentId
 * @param {{ block_type: string, level?: number, number?: string, text: string, sentences: string[] }[]} paragraphs
 * @returns {StructModel}
 */
export function fromStructure(documentId, paragraphs) {
  const items = paragraphs.map((p) => p.block_type === 'heading'
    ? { kind: 'chapter', id: uid(), level: Math.min(Math.max(p.level || 1, 1), MAX_LEVEL), number: p.number || '', title: p.text }
    : { kind: 'para', id: uid(), block_type: p.block_type, sentences: p.sentences.map((text) => ({ id: uid(), text })) });
  return { documentId, items: /** @type {any} */ (items), trash: [], gone: [], revisions: [] };
}

/**
 * 모델을 저장소 레코드로 바꾼다. 순서 값은 0부터 빈틈없이 다시 매긴다.
 * @param {StructModel} m
 * @returns {{ chapters: any[], paragraphs: any[], sentences: any[] }}
 */
export function toRecords(m) {
  const chapters = [];
  const paragraphs = [];
  const sentences = [];
  /** @type {any[]} 현재 장·절 경로(레벨별) */
  const stack = [];
  const sibling = new Map();
  let prevLevel = 0;
  let pOrder = 0;
  let sOrder = 0;
  m.items.forEach((it, flow) => {
    if (it.kind === 'chapter') {
      const level = Math.min(Math.max(1, it.level), prevLevel + 1, MAX_LEVEL);
      prevLevel = level;
      while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
      const parent = stack[stack.length - 1]?.id ?? null;
      const order = sibling.get(parent) ?? 0;
      sibling.set(parent, order + 1);
      const rec = { id: it.id, document_id: m.documentId, parent_chapter_id: parent, level, number: it.number, title: it.title, order_no: order, flow_no: flow };
      chapters.push(rec);
      stack.push(rec);
      return;
    }
    const parent = stack[stack.length - 1]?.id ?? null;
    paragraphs.push({
      id: it.id, document_id: m.documentId, parent_id: parent, parent_type: parent ? 'chapter' : null, order_no: pOrder++, flow_no: flow,
      block_type: it.block_type, level: null, content: it.sentences.map((s) => s.text).join(' '), restored: !!it.restored, cont: !!it.cont,
    });
    let prev = null;
    for (const s of it.sentences) {
      sentences.push({ id: s.id, document_id: m.documentId, paragraph_id: it.id, order_no: sOrder++, text: s.text, deleted_at: null, merged_from: s.merged_from?.length ? s.merged_from : null, merged_into: null, restore_after: null, gap_before: s.gap || 0, ...(s.indent ? { indent: 1 } : {}) });
      prev = s.id;
    }
    void prev;
  });
  for (const t of m.trash) sentences.push({ id: t.id, document_id: m.documentId, paragraph_id: t.paragraph_id, order_no: sOrder++, text: t.text, deleted_at: t.deleted_at, merged_from: t.merged_from?.length ? t.merged_from : null, merged_into: null, restore_after: t.after_id });
  for (const g of m.gone) sentences.push({ id: g.id, document_id: m.documentId, paragraph_id: g.paragraph_id, order_no: sOrder++, text: g.text, deleted_at: g.deleted_at, merged_from: null, merged_into: g.merged_into, restore_after: null });
  return { chapters, paragraphs, sentences };
}

/** 문서 순서의 살아 있는 문장 목록(문단 위치 포함). */
export function liveSentences(m) {
  const out = [];
  for (const it of m.items) if (it.kind === 'para') it.sentences.forEach((s, i) => out.push({ s, para: it, index: i }));
  return out;
}

const findSentence = (m, id) => liveSentences(m).find((x) => x.s.id === id);
const chapterIndex = (m, id) => m.items.findIndex((i) => i.kind === 'chapter' && i.id === id);
const revise = (m, sentenceId, prevText, type) => m.revisions.push({ id: uid(), sentence_id: sentenceId, prev_text: prevText, change_type: type, created_at: stamp() });

/**
 * 선택한 문장들을 병합할 수 있는지: 2개 이상이고 문서 순서로 붙어 있어야 한다(SRS-TXT-005 ②).
 * @param {StructModel} m
 * @param {string[]} ids
 */
export function canMerge(m, ids) {
  if (ids.length < 2) return false;
  const pos = liveSentences(m).map((x) => x.s.id);
  const idx = ids.map((id) => pos.indexOf(id)).sort((a, b) => a - b);
  return idx[0] >= 0 && idx.every((v, i) => i === 0 || v === idx[i - 1] + 1);
}

/**
 * 문장 병합(SRS-TXT-005): 공백 1개로 잇고 첫 문장 ID를 유지한다. 흡수된 문장은 gone에 남아 콘텐츠 참조를 첫 ID로 옮기는 데 쓴다.
 * @param {StructModel} m
 * @param {string[]} ids
 * @returns {string} 남은(첫) 문장 ID
 */
export function mergeSentences(m, ids) {
  if (!canMerge(m, ids)) throw new Error('merge: not adjacent');
  const order = liveSentences(m);
  const picked = order.filter((x) => ids.includes(x.s.id));
  const [first, ...rest] = picked;
  revise(m, first.s.id, first.s.text, 'merge');
  first.s.text = picked.map((x) => x.s.text.trim()).join(' ');
  first.s.merged_from = [...(first.s.merged_from || []), ...rest.map((x) => x.s.id)];
  const t = stamp();
  for (const x of rest) {
    x.para.sentences.splice(x.para.sentences.indexOf(x.s), 1);
    m.gone.push({ id: x.s.id, text: x.s.text, paragraph_id: x.para.id, merged_into: first.s.id, deleted_at: t });
  }
  return first.s.id;
}

/**
 * 문장 재분리(SRS-TXT-006): cuts는 새 문장이 시작할 단어 위치(1~단어 수-1). 첫 부분이 원래 ID를 갖는다.
 * @param {StructModel} m
 * @param {string} id
 * @param {number[]} cuts
 * @returns {string[]} 분리된 문장 ID들(첫 ID 포함)
 */
export function splitSentence(m, id, cuts) {
  const x = findSentence(m, id);
  if (!x) throw new Error('split: not found');
  const w = words(x.s.text);
  const at = [...new Set(cuts)].filter((c) => c > 0 && c < w.length).sort((a, b) => a - b);
  if (!at.length) return [id];
  const parts = [];
  let start = 0;
  for (const c of [...at, w.length]) { parts.push(w.slice(start, c).join(' ')); start = c; }
  revise(m, id, x.s.text, 'split');
  x.s.text = parts[0];
  const added = parts.slice(1).map((text) => ({ id: uid(), text }));
  x.para.sentences.splice(x.index + 1, 0, ...added);
  return [id, ...added.map((s) => s.id)];
}

/**
 * 본문 추가(SRS-TXT-015): 등록 때처럼 구조화한 문단(제목 문단은 장·절)을 문서 처음·끝이나 어떤 문장 바로 뒤에 넣는다.
 * 문장 뒤가 문단 가운데면 그 문단을 나눠 뒷부분을 새 문단으로 만들고 사이에 넣는다(새 문장·문단·장·절은 새 ID).
 * @param {StructModel} m
 * @param {{ block_type: string, level?: number, number?: string, text: string, sentences: string[] }[]} paragraphs
 * @param {'start'|'end'|{ after: string }} at
 * @returns {{ items: string[], sentences: string[] }} 넣은 항목·문장 ID(문서 순)
 */
export function insertParagraphs(m, paragraphs, at) {
  const items = fromStructure(m.documentId, paragraphs).items.filter((it) => it.kind === 'chapter' || it.sentences.length);
  if (!items.length) return { items: [], sentences: [] };
  let k;
  if (at === 'start') k = 0;
  else if (at === 'end') k = m.items.length;
  else {
    const x = findSentence(m, at.after);
    if (!x) throw new Error('insert: sentence not found');
    k = m.items.indexOf(x.para) + 1;
    const rest = x.para.sentences.splice(x.index + 1);
    if (rest.length) m.items.splice(k, 0, { kind: 'para', id: uid(), block_type: x.para.block_type, sentences: rest });
  }
  m.items.splice(k, 0, ...items);
  return {
    items: items.map((it) => it.id),
    sentences: items.flatMap((it) => (it.kind === 'para' ? it.sentences.map((s) => s.id) : [])),
  };
}

/**
 * 문장 텍스트 수정(SRS-TXT-011): ID 유지, 이전 텍스트는 개정 이력으로.
 * @param {StructModel} m
 * @param {string} id
 * @param {string} text
 * @returns {boolean} 바뀌었으면 true
 */
export function editSentence(m, id, text) {
  const v = text.replace(/\s+/g, ' ').trim();
  if (!v || v.length > SENTENCE_MAX) throw new Error('edit: length');
  const x = findSentence(m, id);
  if (!x || x.s.text === v) return false;
  revise(m, id, x.s.text, 'edit');
  x.s.text = v;
  return true;
}

/**
 * 문장 논리 삭제(SRS-TXT-012): 휴지통으로 옮기고 원래 문단·앞 문장을 기억한다.
 * @param {StructModel} m
 * @param {string[]} ids
 */
export function deleteSentences(m, ids) {
  const t = stamp();
  // 앞 문장은 지우기 전에 모두 정해 둔다(이웃 문장을 함께 지워도 복원 때 원래 순서를 따르도록).
  const afters = new Map();
  for (const id of ids) {
    const x = findSentence(m, id);
    if (x) afters.set(id, x.index > 0 ? x.para.sentences[x.index - 1].id : null);
  }
  for (const [id, after] of afters) {
    const x = findSentence(m, id);
    x.para.sentences.splice(x.index, 1);
    m.trash.push({ id, text: x.s.text, paragraph_id: x.para.id, after_id: after, deleted_at: t, merged_from: x.s.merged_from });
  }
}

/**
 * 문단 삭제(SRS-TXT-012 ④): 문단의 문장은 모두 휴지통으로 옮기고(원래 문단·앞 문장 기억) 문단 항목을 뺀다.
 * 지운 문단이 소제목으로 나뉜 뒤쪽 문단(cont)의 앞부분이었으면 이어짐 표시를 없앤다(다시 붙을 앞 문단이 없으므로).
 * 원래 문단이 없어진 문장을 복원하면 문서 끝 "복원된 문장" 문단으로 간다(restoreSentence).
 * @param {StructModel} m
 * @param {string} id 문단 ID
 * @returns {number} 휴지통으로 옮긴 문장 수
 */
export function deleteParagraph(m, id) {
  const k = m.items.findIndex((i) => i.kind === 'para' && i.id === id);
  if (k < 0) return 0;
  const para = /** @type {ParaItem} */ (m.items[k]);
  const n = para.sentences.length;
  deleteSentences(m, para.sentences.map((s) => s.id));
  m.items.splice(k, 1);
  for (let j = k; j < m.items.length; j++) {
    const it = m.items[j];
    if (it.kind === 'chapter') continue;
    if (it.cont) delete it.cont;
    break;
  }
  return n;
}

/**
 * 휴지통 문장 복원(SRS-TXT-013): 원래 문단의 원래 앞 문장 뒤(없으면 문단 처음)로. 원래 문단이 없으면 문서 끝 "복원된 문장" 문단으로.
 * @param {StructModel} m
 * @param {string} id
 */
export function restoreSentence(m, id) {
  const k = m.trash.findIndex((t) => t.id === id);
  if (k < 0) return;
  const [t] = m.trash.splice(k, 1);
  let para = /** @type {ParaItem|undefined} */ (m.items.find((i) => i.kind === 'para' && i.id === t.paragraph_id));
  if (!para) {
    para = /** @type {ParaItem|undefined} */ (m.items.find((i) => i.kind === 'para' && i.restored));
    if (!para) { para = { kind: 'para', id: uid(), block_type: 'paragraph', restored: true, sentences: [] }; m.items.push(para); }
  }
  const after = t.after_id ? para.sentences.findIndex((s) => s.id === t.after_id) : -1;
  para.sentences.splice(after + 1, 0, { id: t.id, text: t.text, merged_from: t.merged_from });
}

/** 휴지통에서 영구 삭제(저장 시 레코드가 지워진다). */
export function purgeSentence(m, id) {
  m.trash = m.trash.filter((t) => t.id !== id);
}

/**
 * 보관 기간(30일)이 지난 휴지통 문장을 영구 삭제한다(SRS-TXT-013).
 * @param {StructModel} m
 * @param {number} [now]
 * @returns {number} 지운 개수
 */
export function purgeExpired(m, now = Date.now()) {
  const limit = now - TRASH_DAYS * 864e5;
  const before = m.trash.length;
  m.trash = m.trash.filter((t) => Date.parse(t.deleted_at) > limit);
  return before - m.trash.length;
}

/**
 * 문장 한 칸 이동(SRS-TXT-010): 문단 끝에서는 이웃 문단으로 넘어간다.
 * @param {StructModel} m
 * @param {string} id
 * @param {-1|1} dir
 * @returns {boolean}
 */
export function moveSentence(m, id, dir) {
  const x = findSentence(m, id);
  if (!x) return false;
  const ss = x.para.sentences;
  const j = x.index + dir;
  if (j >= 0 && j < ss.length) { [ss[x.index], ss[j]] = [ss[j], ss[x.index]]; return true; }
  const paras = m.items.filter((i) => i.kind === 'para');
  const target = /** @type {ParaItem|undefined} */ (paras[paras.indexOf(x.para) + dir]);
  if (!target) return false;
  ss.splice(x.index, 1);
  if (dir < 0) target.sentences.push(x.s); else target.sentences.unshift(x.s);
  return true;
}

/**
 * 문단 순서 변경(SRS-TXT-010): 평면 목록에서 문단 항목을 from → to 위치로 옮긴다. 장·절 제목을 넘으면 소속도 바뀐다.
 * @param {StructModel} m
 * @param {string} paraId
 * @param {-1|1} dir
 * @returns {boolean}
 */
export function moveParagraph(m, paraId, dir) {
  const i = m.items.findIndex((x) => x.id === paraId);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= m.items.length) return false;
  [m.items[i], m.items[j]] = [m.items[j], m.items[i]];
  return true;
}

/**
 * 문단을 목록의 다른 위치로 옮긴다(드래그). to는 옮긴 뒤의 위치.
 * @param {StructModel} m
 * @param {number} from
 * @param {number} to
 */
export function moveItem(m, from, to) {
  if (from === to || to < 0 || to >= m.items.length) return;
  const [it] = m.items.splice(from, 1);
  if (it.kind === 'para') it.cont = false; // 직접 옮긴 문단은 독립 문단
  m.items.splice(to, 0, it);
}

/**
 * 문단의 소속 장·절 변경(SRS-TXT-009): 대상 장·절의 자기 문단 끝(다음 장·절 제목 앞)으로 옮긴다. null이면 문서 처음(첫 장·절 앞).
 * @param {StructModel} m
 * @param {string} paraId
 * @param {string|null} chapterId
 */
export function assignParagraph(m, paraId, chapterId) {
  const i = m.items.findIndex((x) => x.id === paraId);
  if (i < 0) return;
  const [it] = m.items.splice(i, 1);
  let at;
  if (chapterId == null) at = m.items.findIndex((x) => x.kind === 'chapter');
  else {
    const c = chapterIndex(m, chapterId);
    at = m.items.findIndex((x, k) => k > c && x.kind === 'chapter');
  }
  m.items.splice(at < 0 ? m.items.length : at, 0, it);
}

/**
 * 장·절 추가(SRS-TXT-009): beforeId 항목 앞에 넣는다(없으면 끝).
 * @param {StructModel} m
 * @param {{ level: number, number?: string, title: string }} c
 * @param {string|null} beforeId
 * @returns {string}
 */
export function addChapter(m, c, beforeId) {
  const item = { kind: 'chapter', id: uid(), level: Math.min(Math.max(c.level, 1), MAX_LEVEL), number: c.number || '', title: c.title };
  const at = beforeId ? m.items.findIndex((x) => x.id === beforeId) : -1;
  m.items.splice(at < 0 ? m.items.length : at, 0, /** @type {any} */ (item));
  return item.id;
}

/** 장·절 삭제: 제목만 지우고 문단은 앞 장·절(또는 문서 처음)에 붙는다. 장·절 때문에 나뉜 문단은 다시 붙인다. */
export function deleteChapter(m, id) {
  takeChapter(m, id);
}

/** 문서 순 살아 있는 문장 수. */
const liveCount = (m) => m.items.reduce((n, it) => n + (it.kind === 'para' ? it.sentences.length : 0), 0);
const hasText = (it) => it.kind === 'para' && it.sentences.length > 0;

/**
 * 장·절의 위치 = 그 뒤에 오는 첫 문장의 문서 순 번호(0부터). 뒤에 문장이 없으면 문장 수.
 * @param {StructModel} m
 * @param {string} id
 * @returns {number} 없으면 -1
 */
export function chapterPosition(m, id) {
  let n = 0;
  let found = false;
  for (const it of m.items) {
    if (it.kind === 'chapter') { if (it.id === id) found = true; continue; }
    if (found && it.sentences.length) return n;
    n += it.sentences.length;
  }
  return found ? n : -1;
}

/** 장·절 항목을 빼고, 그 자리에서 cont 문단이 앞 문단과 맞닿으면 다시 붙인다. */
function takeChapter(m, id) {
  const i = chapterIndex(m, id);
  if (i < 0) return null;
  const [item] = m.items.splice(i, 1);
  const a = m.items[i - 1];
  const b = m.items[i];
  if (a?.kind === 'para' && b?.kind === 'para' && b.cont) {
    a.sentences.push(...b.sentences);
    m.items.splice(i, 1);
    for (const t of m.trash) if (t.paragraph_id === b.id) t.paragraph_id = a.id;
  }
  return /** @type {ChapterItem} */ (item);
}

/**
 * 장·절을 문서 순 pos번째 문장 바로 앞에 넣는다(pos = 문장 수면 문서 끝). 문단 가운데면 문단을 나눈다.
 * 같은 자리에 다른 장·절이 있으면 arrive가 'top'(위에서 내려옴)일 때 그 앞, 'bottom'일 때 그 뒤(문장 바로 앞)에 둔다.
 */
function putChapter(m, item, pos, arrive) {
  let k = m.items.length;
  let n = 0;
  for (let j = 0; j < m.items.length; j++) {
    const it = m.items[j];
    if (it.kind !== 'para' || !it.sentences.length) continue;
    if (pos < n + it.sentences.length) {
      const at = pos - n;
      if (at === 0) k = j;
      else {
        const rest = { kind: 'para', id: uid(), block_type: it.block_type, cont: true, sentences: it.sentences.splice(at) };
        m.items.splice(j + 1, 0, /** @type {ParaItem} */ (rest));
        k = j + 1;
      }
      break;
    }
    n += it.sentences.length;
  }
  if (arrive === 'top') while (k > 0 && !hasText(m.items[k - 1])) k--;
  m.items.splice(k, 0, item);
}

/**
 * 장·절을 문장 앞이나 뒤에 새로 넣는다(SRS-TXT-009).
 * @param {StructModel} m
 * @param {{ level: number, number?: string, title: string }} c
 * @param {string} sentenceId
 * @param {'before'|'after'} where
 * @returns {string} 새 장·절 ID
 */
export function insertChapterAt(m, c, sentenceId, where) {
  const pos = liveSentences(m).findIndex((x) => x.s.id === sentenceId);
  if (pos < 0) throw new Error('chapter: sentence not found');
  const item = { kind: 'chapter', id: uid(), level: Math.min(Math.max(c.level, 1), MAX_LEVEL), number: c.number || '', title: c.title };
  putChapter(m, item, where === 'after' ? pos + 1 : pos, where === 'after' ? 'top' : 'bottom');
  return item.id;
}

/**
 * 장·절 한 칸 이동: 바로 옆이 장·절(또는 빈 문단)이면 순서만 바꾸고, 아니면 문장 하나를 건너 그 앞·뒤로 간다.
 * @param {StructModel} m
 * @param {string} id
 * @param {-1|1} dir
 * @returns {boolean}
 */
export function moveChapter(m, id, dir) {
  const i = chapterIndex(m, id);
  if (i < 0) return false;
  const nb = m.items[i + dir];
  if (!nb) return false;
  if (!hasText(nb)) { [m.items[i], m.items[i + dir]] = [nb, m.items[i]]; return true; }
  const to = chapterPosition(m, id) + dir;
  if (to < 0 || to > liveCount(m)) return false;
  const item = takeChapter(m, id);
  putChapter(m, item, to, dir > 0 ? 'top' : 'bottom');
  return true;
}

/**
 * 장·절을 pos번째 문장 바로 앞으로 옮긴다(끌어 놓기). pos = 문장 수면 문서 끝.
 * @param {StructModel} m
 * @param {string} id
 * @param {number} pos
 */
export function placeChapter(m, id, pos) {
  const from = chapterPosition(m, id);
  if (from < 0 || from === pos) return false;
  const item = takeChapter(m, id);
  putChapter(m, item, Math.min(Math.max(0, pos), liveCount(m)), pos > from ? 'top' : 'bottom');
  return true;
}

/**
 * 문장 앞 간격(줄바꿈·빈 줄). 문단 첫 문장은 의미가 없어 0으로 둔다.
 * @param {StructModel} m
 * @param {string} id
 * @param {0|1|2} gap
 */
export function setGap(m, id, gap) {
  const x = findSentence(m, id);
  if (!x) return false;
  x.s.gap = x.index === 0 ? 0 : gap;
  return true;
}

/**
 * 이 문장부터 새 문단으로 나눈다(구조 편집 "새 문단으로 시작"). 문단 첫 문장이면 아무것도 하지 않는다.
 * 뒤쪽 문장 뒤에 복원될 휴지통 문장도 새 문단으로 따라간다.
 * @param {StructModel} m
 * @param {string} id
 * @returns {string|null} 새 문단 ID
 */
export function splitParagraphAt(m, id) {
  const x = findSentence(m, id);
  if (!x || x.index === 0) return null;
  const k = m.items.indexOf(x.para);
  const rest = x.para.sentences.splice(x.index);
  rest[0].gap = 0;
  const para = { kind: 'para', id: uid(), block_type: x.para.block_type, sentences: rest };
  m.items.splice(k + 1, 0, /** @type {ParaItem} */ (para));
  const moved = new Set(rest.map((s) => s.id));
  for (const t of m.trash) if (t.paragraph_id === x.para.id && moved.has(t.after_id)) t.paragraph_id = para.id;
  return para.id;
}

/**
 * 문단 첫 문장의 문단을 바로 앞 문단에 붙인다(사이에 장·절이 있으면 하지 않는다).
 * @param {StructModel} m
 * @param {string} id 문단 첫 문장 ID
 * @returns {boolean}
 */
export function joinParagraphWithPrevious(m, id) {
  const x = findSentence(m, id);
  if (!x || x.index !== 0) return false;
  const k = m.items.indexOf(x.para);
  const prev = m.items[k - 1];
  if (!prev || prev.kind !== 'para') return false;
  prev.sentences.push(...x.para.sentences);
  m.items.splice(k, 1);
  for (const t of m.trash) if (t.paragraph_id === x.para.id) t.paragraph_id = prev.id;
  return true;
}

/**
 * 문장 앞 들여쓰기(문단 첫 줄 들여쓰기와 별개로 문장마다 켠다).
 * @param {StructModel} m
 * @param {string} id
 * @param {boolean} on
 */
export function setIndent(m, id, on) {
  const x = findSentence(m, id);
  if (!x) return false;
  x.s.indent = !!on;
  return true;
}

/** 장·절 이름·번호 변경. */
export function updateChapter(m, id, patch) {
  const c = /** @type {ChapterItem|undefined} */ (m.items[chapterIndex(m, id)]);
  if (!c) return;
  if (patch.title != null) c.title = patch.title.trim();
  if (patch.number != null) c.number = patch.number.trim();
}

/**
 * 수준 승격(-1)·강등(+1). 1~3 안에서, 강등은 앞 장·절 레벨 + 1까지만.
 * @returns {boolean}
 */
export function shiftLevel(m, id, delta) {
  const i = chapterIndex(m, id);
  if (i < 0) return false;
  const c = /** @type {ChapterItem} */ (m.items[i]);
  const prev = /** @type {ChapterItem|undefined} */ (m.items.slice(0, i).reverse().find((x) => x.kind === 'chapter'));
  const max = Math.min(MAX_LEVEL, (prev?.level ?? 0) + 1);
  const next = Math.min(Math.max(c.level + delta, 1), max);
  if (next === c.level) return false;
  c.level = next;
  return true;
}

/**
 * 목차 트리(SRS-VWR-003)와 장·절별 첫 문장 위치.
 * @param {StructModel|{ items: any[] }} m
 * @returns {{ id: string, level: number, label: string, parent: string|null, firstSentence: string|null, children: any[] }[]} 최상위 노드
 */
export function chapterTree(m) {
  const roots = [];
  const stack = [];
  let prevLevel = 0;
  const pending = [];
  for (const it of m.items) {
    if (it.kind === 'chapter') {
      const level = Math.min(Math.max(1, it.level), prevLevel + 1, MAX_LEVEL);
      prevLevel = level;
      while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
      const node = { id: it.id, level, label: chapterLabel(it), parent: stack[stack.length - 1]?.id ?? null, firstSentence: null, children: [] };
      (stack[stack.length - 1]?.children ?? roots).push(node);
      stack.push(node);
      pending.push(node);
    } else if (it.sentences.length) {
      for (const n of pending) n.firstSentence = it.sentences[0].id;
      pending.length = 0;
    }
  }
  return roots;
}

/**
 * 모델 전체를 다시 인식(TXT-007/008)한 장·절로 바꾼다: 기존 장·절은 지우고 제목 문단(한 문장 문단)을 장·절로 바꾼다.
 * @param {StructModel} m
 * @param {(texts: string[]) => ({ level: number, number: string, title: string } | null)[]} detect
 * @returns {number} 인식한 장·절 수
 */
export function redetect(m, detect) {
  // 장·절을 모두 지우므로 장·절 때문에 나뉜(cont) 문단은 앞 문단에 다시 붙인다.
  /** @type {ParaItem[]} */
  const paras = [];
  for (const it of m.items) {
    if (it.kind !== 'para') continue;
    const prev = paras[paras.length - 1];
    if (it.cont && prev) { prev.sentences.push(...it.sentences); for (const t of m.trash) if (t.paragraph_id === it.id) t.paragraph_id = prev.id; }
    else paras.push(it);
  }
  const found = detect(paras.map((p) => p.sentences.map((s) => s.text).join(' ')));
  const items = [];
  let n = 0;
  paras.forEach((p, k) => {
    const h = found[k];
    if (h && p.sentences.length === 1) {
      // skip = 앞 장 번호 줄("CHAPTER 1")의 제목으로 합쳐진 줄 → 장·절 없이 문장만 휴지통으로
      if (!h.skip) { items.push({ kind: 'chapter', id: uid(), level: h.level, number: h.number, title: h.title }); n++; }
      // 제목이 된 문장은 휴지통으로(복원 가능).
      m.trash.push({ id: p.sentences[0].id, text: p.sentences[0].text, paragraph_id: p.id, after_id: null, deleted_at: stamp() });
    } else items.push(p);
  });
  m.items = items;
  return n;
}
