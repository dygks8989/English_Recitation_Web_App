/**
 * 인코더-디코더 음성 인식 모델의 탐욕(greedy) 디코딩. Optimum이 내보낸 merged 디코더(past_key_values.*, use_cache_branch)를 쓴다.
 * 처리 로직: 인코더 1회 → 첫 단계는 시작 토큰 전체와 길이 0인 past를 넣고(use_cache_branch=false),
 * 이후에는 마지막 토큰 하나와 직전 present.*를 past로 넣는다. 인코더 쪽 past(cross-attention)는 첫 단계 값을 계속 쓴다.
 * 로짓 최댓값 토큰을 고르고(금지 토큰 제외) 종료 토큰 또는 최대 길이에서 멈춘다.
 *
 * 원문 참고 인식(bias, SRS-ITF-006) — 단어 단위:
 * 새 단어를 시작하는 자리(최댓값 토큰이 ▁로 시작)마다
 *  ① 모델이 들은 단어: 그 자리부터 다음 단어 시작·문장부호·종료 전까지 탐욕으로 이어 만든 단어와 로그 확률 합
 *  ② 원문 단어(다음 단어, 한 단어 건너뛴 경우 그다음 단어): 그 단어의 토큰을 차례로 넣어 본 로그 확률 합
 * 을 구해 원문 단어에 가산점(bias.weight)을 더한 뒤 가장 큰 쪽을 고른다. 들은 단어가 원문 단어 후보 중 하나면 들은 단어도 가산점을 받는다
 * (다음 단어를 맞게 들었는데 그다음 단어가 가산점으로 이겨 단어가 빠지지 않게). 들은 단어와 같은 후보는 다시 계산하지 않는다.
 * 결과는 언제나 단어 전체라서 조각이 섞인 없는 단어("ke"+"nthe")가 생기지 않고, 소리가 원문 단어를 충분히 뒷받침할 때만 원문 단어가 된다.
 * 종료 토큰이 최댓값이면 비교 없이 멈춘다(음성이 끝났는데 원문의 다음 단어를 지어내지 않게).
 */

/**
 * 디코더 반복 루프 감지: 출력 끝이 같은 토큰 구절(2~LOOP_MAX_TOKENS개)의 세 번 연속 반복이면 루프로 보고
 * 한 번만 남긴 길이를 돌려준다(없으면 -1). 탐욕 디코딩은 무음·잡음에서 같은 구절을 상한까지 되풀이하곤 한다.
 * @param {number[]} ids
 * @returns {number} 잘라 낼 길이(-1 = 루프 아님)
 */
export function loopCut(ids) {
  const n = ids.length;
  for (let k = 2; k <= LOOP_MAX_TOKENS && 3 * k <= n; k++) {
    let same = true;
    for (let x = 0; x < k && same; x++) same = ids[n - 1 - x] === ids[n - 1 - x - k] && ids[n - 1 - x] === ids[n - 1 - x - 2 * k];
    if (same) return n - 2 * k;
  }
  return -1;
}
const LOOP_MAX_TOKENS = 16;

/** 한 단어 건너뛴 원문 단어(그다음 단어)의 가산점 비율(다음 단어 = 1). */
export const SKIP_RATIO = 0.5;

/**
 * @param {any} ort onnxruntime-web 모듈
 * @param {{ encoder: any, decoder: any }} sessions
 * @param {{ encoderInput: string, input: Float32Array, dims: number[], start: number[], eos: number, maxTokens: number,
 *           suppress?: number[], beginSuppress?: number[],
 *           bias?: { weight: number, push: (id: number) => void, nextWords: () => string[] },
 *           encodeWord?: ((word: string) => number[] | null) | null, pieces?: { norm: string[] } }} o
 *   bias·encodeWord·pieces: 원문 참고 인식(bias.js 위치 추적, tokenizer.js 단어 → 토큰, 토큰 비교형)
 * @returns {Promise<number[]>} 생성 토큰(시작 토큰 제외)
 */
export async function greedyDecode(ort, { encoder, decoder }, o) {
  const enc = await encoder.run({ [o.encoderInput]: new ort.Tensor('float32', o.input, o.dims) });
  const hidden = enc.last_hidden_state;
  const meta = decoder.inputMetadata || [];
  const pastNames = decoder.inputNames.filter((n) => n.startsWith('past_key_values.'));
  const shapeOf = (name) => meta.find((m) => m.name === name)?.shape;
  /** @type {Record<string, any>} */
  const past0 = {};
  for (const n of pastNames) {
    const s = shapeOf(n) || [1, 8, 0, 64];
    past0[n] = new ort.Tensor('float32', new Float32Array(0), [1, s[1], 0, s[3]]);
  }
  const useBranch = decoder.inputNames.includes('use_cache_branch');
  const suppress = new Set(o.suppress || []);

  /**
   * 디코더 한 단계. 상태는 바꾸지 않고 새 상태를 돌려준다(분기 비교에서 같은 상태를 여러 번 쓴다).
   * @param {{ past: Record<string, any>, first: boolean }} st
   * @param {number[]} ids
   */
  async function run(st, ids) {
    const feeds = { input_ids: new ort.Tensor('int64', BigInt64Array.from(ids, (x) => BigInt(x)), [1, ids.length]), encoder_hidden_states: hidden, ...st.past };
    if (useBranch) feeds.use_cache_branch = new ort.Tensor('bool', [!st.first], [1]);
    const r = await decoder.run(feeds);
    const V = r.logits.dims[2];
    const off = (r.logits.dims[1] - 1) * V;
    const logits = r.logits.data.subarray(off, off + V);
    const past = {};
    for (const n of pastNames) {
      const p = r[n.replace('past_key_values', 'present')];
      past[n] = !st.first && n.includes('.encoder.') ? st.past[n] : p;
    }
    return { past, first: false, logits, lse: null, step: st.first ? 0 : 1 };
  }
  /** 금지 토큰을 뺀 최댓값 토큰. */
  const argmax = (st, step0) => {
    let best = -1, bestV = -Infinity;
    for (let i = 0; i < st.logits.length; i++) {
      if (suppress.has(i) || (step0 && o.beginSuppress?.includes(i))) continue;
      if (st.logits[i] > bestV) { bestV = st.logits[i]; best = i; }
    }
    return best;
  };
  /** 토큰의 로그 확률(log-softmax). */
  const logp = (st, id) => {
    if (st.lse == null) { let m = -Infinity; for (const v of st.logits) if (v > m) m = v; let s = 0; for (const v of st.logits) s += Math.exp(v - m); st.lse = m + Math.log(s); }
    return st.logits[id] - st.lse;
  };
  const norm = o.pieces?.norm;
  const wordBias = o.bias && o.encodeWord && norm;
  /** 새 단어를 시작하는 토큰인지(비교형이 공백 + 글자). */
  const startsWord = (id) => /^ [a-z0-9']/.test(norm[id] || '');
  /** 단어를 잇는 토큰인지(공백 없이 글자로 시작). 문장부호·특수 토큰은 단어 끝. */
  const continuesWord = (id) => /^[a-z0-9']/.test(norm[id] || '');
  const key = (ids) => ids.map((id) => norm[id] || '').join('').trim();

  const out = [];
  let st = await run({ past: past0, first: true }, o.start);
  let step0 = true;
  while (out.length < o.maxTokens) {
    const raw = argmax(st, step0);
    step0 = false;
    if (raw === o.eos) break;
    if (!wordBias || !startsWord(raw)) {
      out.push(raw);
      o.bias?.push(raw);
      const cut = loopCut(out);
      if (cut >= 0) { out.length = cut; break; }
      st = await run(st, [raw]);
      continue;
    }
    // ① 모델이 들은 단어
    const heard = { ids: [raw], score: logp(st, raw), st: await run(st, [raw]) };
    while (out.length + heard.ids.length < o.maxTokens) {
      const nx = argmax(heard.st, false);
      if (nx === o.eos || !continuesWord(nx)) break;
      heard.score += logp(heard.st, nx);
      heard.ids.push(nx);
      heard.st = await run(heard.st, [nx]);
    }
    // ② 원문 단어: 다음 단어는 가산점 전체, 한 단어 건너뛴 그다음 단어는 SKIP_RATIO만큼(건너뛰기는 드물다).
    //    들은 단어가 그중 하나면 들은 단어도 그 가산점을 받는다 — 다음 단어를 맞게 들었을 때 그다음 단어가 이겨
    //    단어가 빠지지 않고, 모델이 단어를 건너뛰어 들었을 때는 다음 단어가 더 큰 가산점으로 되살아난다.
    const heardKey = key(heard.ids);
    const bonus = (i) => o.bias.weight * (i === 0 ? 1 : SKIP_RATIO);
    const cands = o.bias.nextWords().map((w, i) => ({ ids: o.encodeWord(w), bonus: bonus(i) })).filter((c) => c.ids?.length);
    const same = cands.find((c) => key(c.ids) === heardKey);
    let best = heard;
    let bestScore = heard.score + (same ? same.bonus : 0);
    for (const c of cands) {
      if (c === same || key(c.ids) === heardKey || out.length + c.ids.length > o.maxTokens) continue;
      let cur = st;
      let score = 0;
      for (const id of c.ids) { score += logp(cur, id); cur = await run(cur, [id]); }
      if (score + c.bonus > bestScore) { best = { ids: c.ids, score, st: cur }; bestScore = score + c.bonus; }
    }
    for (const id of best.ids) { out.push(id); o.bias.push(id); }
    st = best.st;
    const cut = loopCut(out);
    if (cut >= 0) { out.length = cut; break; }
  }
  return out;
}
