/**
 * 원문 참고 인식(문맥 바이어스, SRS-ITF-006). 암송할 원문을 알고 있으므로, 디코딩 중 새 단어를 시작할 때마다
 * 모델이 들은 단어와 원문의 다음 단어(한 단어 건너뛴 경우 포함)를 단어 전체로 비교해 원문 단어에 가산점을 준다
 * (seq2seq.js). 이 파일은 그 비교에 쓸 "원문의 다음 단어"를 정한다(원문에서 지금 위치 추적).
 * 결과는 언제나 모델이 들은 단어 전체 또는 원문 단어 전체라서 조각이 섞인 없는 단어가 생기지 않는다.
 *
 * 처리 로직:
 * 1. 원문을 단어로 나눠 원래 표기(대소문자·아포스트로피)와 비교형(소문자, 영문·숫자·아포스트로피)을 함께 둔다.
 *    인식 중인 글도 비교형으로 바꾼다(토큰 ▁/Ġ → 공백, 문장부호만 있는 조각은 빈 문자열).
 * 2. 원문에서 지금 위치(cursor)를 추적한다. 위치는 확실한 단서로만 옮긴다:
 *    끝 세 단어(쓰는 중인 단어 포함)가 원문에 있으면 그중 cursor에 가장 가까운 곳(앞뒤 모두),
 *    없으면 끝 두 단어가 cursor 앞뒤 STRONG_NEAR자 안에 있는 곳 중 가장 가까운 곳.
 *    약한 단서(끝 한 단어)는 cursor 다음 단어부터 WEAK_AHEAD단어 건너뛴 곳까지만 쓰고 위치는 옮기지 않는다.
 *    — 긴 원문(장 전체)에서 "be"·"god's" 같은 흔한 단어 하나로 뒤쪽 절로 건너뛰지 않게 한다.
 *    단서가 전혀 없으면(원문과 다르게 인식된 단어) 그 단어가 원문 단어를 대신했다고 보고
 *    cursor 뒤 단어 수만큼 나아간 곳을 쓴다(SUBST_MAX단어까지. 더 어긋나면 후보 없음).
 *    앞 구간 결과(prefix)는 단어마다 같은 규칙으로 넣어 위치를 잡는다. 아무것도 없으면 원문 맨 앞.
 * 3. 찾은 위치가 단어 경계면 그 뒤 두 단어(원래 표기)를 후보로 돌려준다. 원문을 다 읽었으면 후보 없음
 *    (다 읽은 뒤 첫 단어가 다시 나와도 약한 단서는 앞쪽만 보므로 되돌아가 반복시키지 않는다).
 */

/** 끝 두 단어 단서로 위치를 옮길 수 있는 거리(자, 앞뒤). 더 먼 곳은 끝 세 단어가 맞아야 옮긴다. */
export const STRONG_NEAR = 150;
/** 끝 한 단어(약한 단서)로 쓸 수 있는 거리(단어 수, 지금 위치부터 앞쪽만). 0 = 바로 다음 단어, 2 = 두 단어 건너뜀까지. */
export const WEAK_AHEAD = 2;
/** 단서가 없을 때 "다르게 인식된 단어 = 원문 단어를 대신함"으로 보고 따라갈 최대 단어 수. */
export const SUBST_MAX = 2;

/** 토큰 조각 → 비교형. 바이트 폴백(<0xNN>)·특수 토큰(<s> 등)은 빈 문자열. @param {string} piece */
export function normPiece(piece) {
  if (!piece || /^<.*>$/.test(piece)) return '';
  return piece.replace(/[▁Ġ]/g, ' ').toLowerCase().replace(/[‘’ʼ]/g, "'").replace(/[^a-z0-9' ]/g, '');
}

/** 글 → 비교형(앞 공백 하나, 단어 사이 공백 하나). 하이픈은 띄어 쓴다(battle-field). @param {string} text */
export function normText(text) {
  return (' ' + String(text || '').toLowerCase().replace(/[‘’ʼ]/g, "'").replace(/-/g, ' ').replace(/[^a-z0-9' ]+/g, ' '))
    .replace(/\s+/g, ' ');
}

/**
 * 토큰 조각 색인(첫 한 글자·두 글자별). 모델마다 한 번 만든다.
 * @param {string[]} pieces 토큰 ID → 조각
 */
export function indexPieces(pieces) {
  const norm = pieces.map((p) => normPiece(p || ''));
  /** @type {Map<string, number[]>} */
  const one = new Map();
  /** @type {Map<string, number[]>} */
  const two = new Map();
  norm.forEach((q, id) => {
    if (!q || !q.trim()) return;
    const map = q.length === 1 ? one : two;
    const key = q.length === 1 ? q : q.slice(0, 2);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(id);
  });
  return { norm, one, two };
}

/** 원문 → 단어 목록(원래 표기·비교형)과 비교형 원문(앞뒤 공백, 단어 사이 공백 하나). @param {string} text */
export function referenceWords(text) {
  const orig = [];
  const norm = [];
  for (const tok of String(text || '').split(/\s+/)) {
    for (const part of tok.split(/[^A-Za-z0-9'‘’ʼ]+/)) {
      const n = normText(part).trim();
      if (!n) continue;
      orig.push(part.replace(/[‘’ʼ]/g, "'").replace(/^'+|'+$/g, '') || part);
      norm.push(n);
    }
  }
  const starts = [];
  let at = 1;
  for (const n of norm) { starts.push(at); at += n.length + 1; }
  return { orig, norm, starts, ref: ' ' + norm.join(' ') + ' ' };
}

/**
 * @param {ReturnType<typeof indexPieces>} index
 * @param {{ text: string, prefix?: string, weight: number }} opt text = 원문, prefix = 이 녹음 앞 구간들의 인식 결과, weight = 원문 단어 가산점(로그 확률)
 * @returns {{ weight: number, push: (id: number) => void, nextWords: () => string[] }} nextWords = 지금 단어 경계에서 비교할 원문 단어(원래 표기, 다음·그다음)
 */
export function createReferenceBias(index, opt) {
  const words = referenceWords(opt.text);
  const ref = words.ref;
  const wordAt = new Map(words.starts.map((s, i) => [s, i]));
  let text = '';
  /** 원문에서 지금 위치(남은 원문의 시작 인덱스). 확실한 단서로만 옮긴다. */
  let cursor = 0;
  /** cursor를 옮긴 때의 인식 글 길이(그 뒤에 인식된 단어 수 = 대신한 단어 수). */
  let textAtCursor = 0;
  /** 위치 at 뒤에서 처음 시작하는 원문 단어 번호(단어 가운데면 그 다음 단어). @param {number} at */
  const nextIdx = (at) => { let i = 0; while (i < words.starts.length && words.starts[i] <= at) i++; return i; };

  /** 원문에서 s가 끝나는 위치들. @param {string} s */
  const ends = (s) => { const out = []; for (let at = ref.indexOf(s); at >= 0; at = ref.indexOf(s, at + 1)) out.push(at + s.length); return out; };
  const nearest = (list) => list.reduce((m, k) => (m == null || Math.abs(k - cursor) < Math.abs(m - cursor) ? k : m), null);

  /** 지금 이어 쓸 위치와 그 단서의 세기. @returns {{ pos: number, strong: boolean } | null} */
  function locate() {
    const all = text.replace(/\s+/g, ' ');
    if (!all.trim()) return { pos: cursor, strong: false };
    const sp = [];
    for (let i = all.length - 1; i >= 0 && sp.length < 3; i--) if (all[i] === ' ') sp.push(i);
    const tail = (n) => (sp.length >= n ? all.slice(sp[n - 1]) : null);
    const t3 = tail(3);
    if (t3) { const k = nearest(ends(t3)); if (k != null) return { pos: k, strong: true }; }
    const t2 = tail(2);
    if (t2) { const k = nearest(ends(t2).filter((e) => Math.abs(e - cursor) <= STRONG_NEAR)); if (k != null) return { pos: k, strong: true }; }
    const t1 = tail(1);
    if (t1) {
      const from = nextIdx(cursor);
      const k = nearest(ends(t1).filter((e) => {
        const j = wordAt.get(e - t1.length + 1);
        return j != null && j >= from && j <= from + WEAK_AHEAD;
      }));
      if (k != null) return { pos: k, strong: false };
    }
    return null;
  }
  const update = () => { const r = locate(); if (r?.strong) { cursor = r.pos; textAtCursor = text.length; } };

  for (const w of normText(opt.prefix || '').trim().split(' ').filter(Boolean)) { text += ' ' + w; update(); }

  return {
    weight: opt.weight,
    push(id) { text += index.norm[id] || ''; update(); },
    nextWords() {
      const r = locate();
      let i;
      if (r) {
        if (ref[r.pos] !== ' ') return [];
        i = wordAt.get(r.pos + 1);
      } else {
        // 단서 없음: cursor 뒤에 인식된 단어들이 원문 단어를 하나씩 대신했다고 본다.
        const n = (text.slice(textAtCursor).match(/ /g) || []).length;
        if (n > SUBST_MAX) return [];
        i = nextIdx(cursor) + n;
      }
      return i == null ? [] : words.orig.slice(i, i + 2);
    },
  };
}
