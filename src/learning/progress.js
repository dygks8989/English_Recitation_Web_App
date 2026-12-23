/**
 * 암송 콘텐츠 진도(순수 함수).
 * 완료한 단계 수만 세면 문장 순환(같은 settings.cycle의 연속 단계, 문장마다 듣기→…→말하기)은 묶음의 마지막 문장까지
 * 끝내야 단계가 완료되므로 여러 문장을 해도 진도가 0%로 보였다. 지금 위치(단계·문장)까지 한 칸을 비율로 더한다.
 */

/**
 * @param {{ id: string, settings?: any, sentence_ids?: string[], n?: number }[]} steps 순서대로(n = 단위 수, 없으면 sentence_ids 길이)
 * @param {{ step_index?: number, unit_index?: number, done_step_ids?: string[] } | null | undefined} progress
 * @returns {{ done: number, total: number, pct: number }} done은 소수(칸 비율 포함)
 */
export function contentProgress(steps, progress) {
  const total = steps.length;
  if (!total || !progress) return { done: 0, total, pct: 0 };
  const doneIds = new Set(progress.done_step_ids || []);
  const isDone = (s) => doneIds.has(s.id);
  let done = steps.filter(isDone).length;
  const i = Math.min(Math.max(0, progress.step_index ?? 0), total - 1);
  const cur = steps[i];
  const units = (s) => s.n ?? s.sentence_ids?.length ?? 0;
  const unit = Math.max(0, progress.unit_index || 0);
  if (cur && !isDone(cur)) {
    const c = cur.settings?.cycle;
    if (c) {
      // 순환 묶음 [k0..k1]: 칸 = 문장 × 활동, 지금까지 지난 칸 / 문장 수 = 단계 단위 진행
      let k0 = i, k1 = i;
      while (k0 > 0 && steps[k0 - 1].settings?.cycle === c) k0--;
      while (k1 < total - 1 && steps[k1 + 1].settings?.cycle === c) k1++;
      const K = k1 - k0 + 1;
      const n = units(cur);
      if (n) {
        const group = steps.slice(k0, k1 + 1);
        const groupDone = group.filter(isDone).length;
        const partial = Math.min(K, (Math.min(unit, n) * K + (i - k0)) / n);
        done += Math.max(0, partial - groupDone);
      }
    } else {
      const n = units(cur);
      if (n > 1) done += Math.min(unit, n) / n;
    }
  }
  done = Math.min(done, total);
  return { done, total, pct: Math.floor((done / total) * 100) };
}
