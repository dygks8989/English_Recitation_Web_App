/**
 * 원문 참고 인식(문맥 바이어스, SRS-ITF-006). 암송할 원문을 알고 있으므로, 디코딩 중 원문을 이어 가는 토큰에
 * 작은 가산점(로짓 + weight)을 준다. 소리가 애매할 때만(1·2위 점수 차가 weight보다 작을 때) 원문 쪽으로 기울고,
 * 분명히 다른 단어를 말하면 그 단어가 그대로 이긴다(틀린 곳은 틀린 대로 잡힌다).
 *
 * 처리 로직:
 * 1. 원문·인식 중인 글을 비교형으로 바꾼다: 소문자, 영문·숫자·아포스트로피만, 단어 사이 공백 하나, 앞에 공백.
 *    토큰 조각도 같은 형태로 바꾼다(▁/Ġ → 공백, 문장부호만 있는 조각은 빈 문자열 → 가산점 없음).
 * 2. 지금까지 인식한 글의 끝 두 단어(쓰는 중인 단어 포함)가 원문 어디에 있는지 찾는다(없으면 한 단어, 그래도 없으면 가산점 없음).
 *    아직 아무것도 없으면 원문 맨 앞(이전 구간의 결과가 있으면 그 뒤)에서 시작한다.
 * 3. 찾은 위치마다 원문의 남은 부분이 그 토큰 조각으로 시작하면 가산점을 준다.
 * 4. 원문에서는 앞으로만, 가장 가까운 곳으로 간다: 지금까지 맞춘 위치(cursor)보다 앞의 위치는 버리고, 남은 위치 중
 *    가장 앞의 하나만 쓴다. 원문을 다 읽은 뒤 첫 단어가 다시 나오거나 원문에 같은 구절("the Spirit")이 여러 번 있을 때,
 *    가산점이 되돌아가 같은 문장을 반복시키거나 뒤쪽 문장으로 건너뛰지 않게 한다.
 */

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
 * @returns {{ weight: number, push: (id: number) => void, boosted: () => Set<number> }}
 */
export function createReferenceBias(index, opt) {
  const ref = normText(opt.text).replace(/ ?$/, ' ');
  const prefix = normText(opt.prefix || '').trimEnd();
  let hyp = '';
  /** 원문에서 지금까지 맞춘 위치. 이보다 앞의 위치로는 돌아가지 않는다. */
  let cursor = 0;

  /** 원문에서 지금 이어 쓸 위치(남은 원문의 시작 인덱스)들. */
  function positions() {
    const all = (prefix + hyp).replace(/\s+/g, ' ');
    if (!all.trim()) return [0];
    // 끝 두 단어 → 한 단어 순으로 원문에서 찾는다.
    const starts = [];
    for (let i = all.length - 1; i >= 0 && starts.length < 2; i--) if (all[i] === ' ') starts.push(i);
    for (const s of starts.map((i) => all.slice(i))) {
      const out = [];
      for (let at = ref.indexOf(s); at >= 0; at = ref.indexOf(s, at + 1)) if (at + s.length >= cursor) { out.push(at + s.length); break; }
      if (out.length) return out;
    }
    return [];
  }

  if (prefix.trim()) { const at = positions(); if (at.length) cursor = Math.min(...at); }

  return {
    weight: opt.weight,
    push(id) {
      hyp += index.norm[id] || '';
      const at = positions();
      if (at.length) cursor = Math.min(...at);
    },
    boosted() {
      const set = new Set();
      for (const k of positions()) {
        const rest = ref.slice(k);
        if (!rest.trim()) continue;
        for (const id of index.one.get(rest[0]) || []) set.add(id);
        for (const id of index.two.get(rest.slice(0, 2)) || []) if (rest.startsWith(index.norm[id])) set.add(id);
      }
      return set;
    },
  };
}
