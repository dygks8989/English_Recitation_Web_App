/**
 * 원문 참고 인식(문맥 바이어스, SRS-ITF-006). 암송할 원문을 알고 있으므로, 디코딩 중 원문을 이어 가는 토큰에
 * 작은 가산점(로짓 + weight)을 준다. 소리가 애매할 때만(1·2위 점수 차가 weight보다 작을 때) 원문 쪽으로 기울고,
 * 분명히 다른 단어를 말하면 그 단어가 그대로 이긴다(틀린 곳은 틀린 대로 잡힌다).
 *
 * 처리 로직:
 * 1. 원문·인식 중인 글을 비교형으로 바꾼다: 소문자, 영문·숫자·아포스트로피만, 단어 사이 공백 하나, 앞에 공백.
 *    토큰 조각도 같은 형태로 바꾼다(▁/Ġ → 공백, 문장부호만 있는 조각은 빈 문자열 → 가산점 없음).
 * 2. 원문에서 지금 위치(cursor)를 추적한다. 위치는 확실한 단서로만 옮긴다:
 *    끝 세 단어(쓰는 중인 단어 포함)가 원문에 있으면 그중 cursor에 가장 가까운 곳(앞뒤 모두),
 *    없으면 끝 두 단어가 cursor 앞뒤 STRONG_NEAR자 안에 있는 곳 중 가장 가까운 곳.
 *    약한 단서(끝 한 단어)는 cursor부터 WEAK_AHEAD자 안(몇 단어 건너뜀)에서만 쓰고 위치는 옮기지 않는다.
 *    — 긴 원문(장 전체)에서 "be"·"god's" 같은 흔한 단어 하나로 뒤쪽 절로 건너뛰어 그곳 원문을 밀어 넣던 문제를 막는다.
 *    앞 구간 결과(prefix)는 단어마다 같은 규칙으로 넣어 위치를 잡는다. 아무것도 없으면 원문 맨 앞.
 * 3. 찾은 위치에서 원문의 남은 부분이 그 토큰 조각으로 시작하면 가산점을 준다. 원문 단어를 끝까지 채우는 조각은
 *    전부, 단어 일부만 채우는 조각은 PARTIAL_RATIO만 준다: 같은 가산점이면 모델이 단어 앞 조각("ke", "sha")만 고른 뒤
 *    소리대로 나머지를 붙여 없는 단어("kenthe", "Shaul")를 만들었으므로, 단어를 통째로 고르는 쪽을 앞세운다. 원문을 다 읽었으면 가산점 없음
 *    (다 읽은 뒤 첫 단어가 다시 나와도 약한 단서는 앞쪽만 보므로 되돌아가 반복시키지 않는다).
 */

/** 끝 두 단어 단서로 위치를 옮길 수 있는 거리(자, 앞뒤). 더 먼 곳은 끝 세 단어가 맞아야 옮긴다. */
export const STRONG_NEAR = 150;
/** 끝 한 단어(약한 단서)로 가산점을 줄 수 있는 거리(자, 지금 위치부터 앞쪽만). 몇 단어 건너뛴 경우까지. */
export const WEAK_AHEAD = 40;

/** 원문 단어의 일부만 채우는 조각의 가산점 비율(단어를 끝까지 채우는 조각은 1). */
export const PARTIAL_RATIO = 0.5;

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

/**
 * @param {ReturnType<typeof indexPieces>} index
 * @param {{ text: string, prefix?: string, weight: number }} opt text = 원문, prefix = 이 녹음 앞 구간들의 인식 결과
 * @returns {{ weight: number, push: (id: number) => void, boosted: () => Map<number, number> }} boosted = 토큰 ID → 가산점
 */
export function createReferenceBias(index, opt) {
  const ref = normText(opt.text).replace(/ ?$/, ' ');
  let text = '';
  /** 원문에서 지금 위치(남은 원문의 시작 인덱스). 확실한 단서로만 옮긴다. */
  let cursor = 0;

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
    if (t1) { const k = nearest(ends(t1).filter((e) => e >= cursor && e <= cursor + WEAK_AHEAD + t1.length)); if (k != null) return { pos: k, strong: false }; }
    return null;
  }
  const update = () => { const r = locate(); if (r?.strong) cursor = r.pos; };

  for (const w of normText(opt.prefix || '').trim().split(' ').filter(Boolean)) { text += ' ' + w; update(); }

  return {
    weight: opt.weight,
    push(id) { text += index.norm[id] || ''; update(); },
    boosted() {
      const map = new Map();
      const r = locate();
      if (!r) return map;
      const rest = ref.slice(r.pos);
      if (!rest.trim()) return map;
      const add = (id) => {
        const q = index.norm[id];
        // 단어를 끝까지 채우면(다음 글자가 공백) 전부, 아니면 일부
        map.set(id, rest[q.length] === ' ' || q.length >= rest.length ? opt.weight : opt.weight * PARTIAL_RATIO);
      };
      for (const id of index.one.get(rest[0]) || []) add(id);
      for (const id of index.two.get(rest.slice(0, 2)) || []) if (rest.startsWith(index.norm[id])) add(id);
      return map;
    },
  };
}
