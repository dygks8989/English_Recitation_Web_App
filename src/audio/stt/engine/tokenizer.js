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
