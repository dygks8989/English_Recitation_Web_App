/**
 * 인코더-디코더 음성 인식 모델의 탐욕(greedy) 디코딩. Optimum이 내보낸 merged 디코더(past_key_values.*, use_cache_branch)를 쓴다.
 * 처리 로직: 인코더 1회 → 첫 단계는 시작 토큰 전체와 길이 0인 past를 넣고(use_cache_branch=false),
 * 이후에는 마지막 토큰 하나와 직전 present.*를 past로 넣는다. 인코더 쪽 past(cross-attention)는 첫 단계 값을 계속 쓴다.
 * 로짓 최댓값 토큰을 고르고(금지 토큰 제외, 원문 참고 시 원문을 잇는 토큰에 가산점) 종료 토큰 또는 최대 길이에서 멈춘다.
 * 가산점 없이도 종료 토큰이 최댓값이면 멈춘다: 음성이 끝났는데 가산점이 원문의 다음 단어를 밀어 녹음에 없는 문장을
 * 지어내지 않게 한다(구간마다 원문 전체를 참고하므로 구간 끝에서 다음 문장이 이어질 수 있었다).
 */

/**
 * @param {any} ort onnxruntime-web 모듈
 * @param {{ encoder: any, decoder: any }} sessions
 * @param {{ encoderInput: string, input: Float32Array, dims: number[], start: number[], eos: number, maxTokens: number,
 *           suppress?: number[], beginSuppress?: number[],
 *           bias?: { weight: number, push: (id: number) => void, boosted: () => Map<number, number> } }} o 원문 참고 가산점(bias.js, 토큰 ID → 가산점)
 * @returns {Promise<number[]>} 생성 토큰(시작 토큰 제외)
 */
export async function greedyDecode(ort, { encoder, decoder }, o) {
  const enc = await encoder.run({ [o.encoderInput]: new ort.Tensor('float32', o.input, o.dims) });
  const hidden = enc.last_hidden_state;
  const meta = decoder.inputMetadata || [];
  const pastNames = decoder.inputNames.filter((n) => n.startsWith('past_key_values.'));
  const shapeOf = (name) => meta.find((m) => m.name === name)?.shape;
  /** @type {Record<string, any>} */
  let past = {};
  for (const n of pastNames) {
    const s = shapeOf(n) || [1, 8, 0, 64];
    past[n] = new ort.Tensor('float32', new Float32Array(0), [1, s[1], 0, s[3]]);
  }
  const useBranch = decoder.inputNames.includes('use_cache_branch');
  const suppress = new Set(o.suppress || []);
  const out = [];
  let ids = o.start;
  for (let step = 0; step < o.maxTokens; step++) {
    const feeds = {
      input_ids: new ort.Tensor('int64', BigInt64Array.from(ids, (x) => BigInt(x)), [1, ids.length]),
      encoder_hidden_states: hidden,
      ...past,
    };
    if (useBranch) feeds.use_cache_branch = new ort.Tensor('bool', [step > 0], [1]);
    const r = await decoder.run(feeds);
    const logits = r.logits;
    const V = logits.dims[2];
    const off = (logits.dims[1] - 1) * V;
    let best = -1, bestV = -Infinity, raw = -1, rawV = -Infinity;
    const boost = o.bias ? o.bias.boosted() : null;
    for (let i = 0; i < V; i++) {
      if (suppress.has(i) || (step === 0 && o.beginSuppress?.includes(i))) continue;
      const l = logits.data[off + i];
      if (l > rawV) { rawV = l; raw = i; }
      const v = l + (boost?.get(i) || 0);
      if (v > bestV) { bestV = v; best = i; }
    }
    if (raw === o.eos) best = o.eos;
    const next = {};
    for (const n of pastNames) {
      const p = r[n.replace('past_key_values', 'present')];
      next[n] = step > 0 && n.includes('.encoder.') ? past[n] : p;
    }
    past = next;
    if (best === o.eos) break;
    out.push(best);
    o.bias?.push(best);
    ids = [best];
  }
  return out;
}
