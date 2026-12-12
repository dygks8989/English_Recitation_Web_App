/**
 * 인식 결과 토큰 ID → 텍스트(디코딩만). tokenizer.json(Hugging Face tokenizers)의 두 형식을 지원한다.
 * - 'sentencepiece'(Moonshine): ▁ → 공백, <0xNN> 바이트 폴백을 UTF-8로 합친 뒤 앞 공백 하나 제거.
 * - 'bytelevel'(Whisper): GPT-2 바이트↔유니코드 표를 거꾸로 적용해 UTF-8로 푼다.
 * 특수 토큰(added_tokens의 special)은 건너뛴다.
 */

/** GPT-2 bytes_to_unicode의 역표: 유니코드 문자 → 바이트. */
function unicodeToBytes() {
  const bs = [];
  for (let i = 33; i <= 126; i++) bs.push(i);
  for (let i = 161; i <= 172; i++) bs.push(i);
  for (let i = 174; i <= 255; i++) bs.push(i);
  const cs = [...bs];
  let n = 0;
  for (let b = 0; b < 256; b++) if (!bs.includes(b)) { bs.push(b); cs.push(256 + n++); }
  const map = new Map();
  bs.forEach((b, i) => map.set(String.fromCharCode(cs[i]), b));
  return map;
}

/**
 * @param {any} json tokenizer.json 내용
 * @param {'sentencepiece'|'bytelevel'} kind
 * @returns {(ids: number[]) => string}
 */
export function createTokenDecoder(json, kind) {
  const vocab = [];
  for (const [tok, id] of Object.entries(json.model.vocab)) vocab[id] = tok;
  const special = new Set();
  for (const a of json.added_tokens || []) { vocab[a.id] = a.content; if (a.special) special.add(a.id); }
  const utf8 = new TextDecoder();
  if (kind === 'bytelevel') {
    const u2b = unicodeToBytes();
    return (ids) => {
      const bytes = [];
      for (const id of ids) {
        if (special.has(id) || vocab[id] == null) continue;
        for (const ch of vocab[id]) { const b = u2b.get(ch); if (b != null) bytes.push(b); }
      }
      return utf8.decode(new Uint8Array(bytes)).trim();
    };
  }
  return (ids) => {
    const bytes = [];
    const enc = new TextEncoder();
    for (const id of ids) {
      if (special.has(id) || vocab[id] == null) continue;
      const tok = vocab[id];
      const m = /^<0x([0-9A-Fa-f]{2})>$/.exec(tok);
      if (m) bytes.push(parseInt(m[1], 16));
      else bytes.push(...enc.encode(tok.replace(/▁/g, ' ')));
    }
    return utf8.decode(new Uint8Array(bytes)).replace(/^ /, '').trim();
  };
}

/**
 * 단어 하나 → 토큰 ID(원문 참고 인식이 원문 단어를 모델이 쓰는 조각으로 나눌 때). sentencepiece BPE(Moonshine)만 지원한다.
 * 처리 로직: "▁단어"를 글자로 나눈 뒤 merges 순위가 가장 높은(번호가 작은) 이웃 쌍을 더 합칠 수 없을 때까지 합친다(BPE 인코딩).
 * 어휘에 없는 글자는 바이트 폴백(<0xNN>)으로, 그것도 없으면 null.
 * @param {any} json tokenizer.json 내용
 * @param {'sentencepiece'|'bytelevel'} kind
 * @returns {((word: string) => number[] | null) | null} bytelevel이면 null(원문 참고 인식은 단어 비교 없이 진행)
 */
export function createWordEncoder(json, kind) {
  if (kind !== 'sentencepiece' || json?.model?.type !== 'BPE') return null;
  const vocab = json.model.vocab;
  const rank = new Map();
  (json.model.merges || []).forEach((m, i) => rank.set(Array.isArray(m) ? m.join(' ') : m, i));
  const cache = new Map();
  return (word) => {
    if (cache.has(word)) return cache.get(word);
    let parts = [...('▁' + word)];
    while (parts.length > 1) {
      let best = -1, bestRank = Infinity;
      for (let i = 0; i < parts.length - 1; i++) {
        const r = rank.get(parts[i] + ' ' + parts[i + 1]);
        if (r != null && r < bestRank) { bestRank = r; best = i; }
      }
      if (best < 0) break;
      parts = [...parts.slice(0, best), parts[best] + parts[best + 1], ...parts.slice(best + 2)];
    }
    const ids = [];
    for (const p of parts) {
      if (vocab[p] != null) { ids.push(vocab[p]); continue; }
      for (const b of new TextEncoder().encode(p)) {
        const id = vocab[`<0x${b.toString(16).toUpperCase().padStart(2, '0')}>`];
        if (id == null) { cache.set(word, null); return null; }
        ids.push(id);
      }
    }
    cache.set(word, ids);
    return ids;
  };
}
