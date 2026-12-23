/**
 * 단계 유형 9종(SRS-CNT-008)과 단계별 조건(SRS-CNT-009)을 데이터로 정의한다.
 *
 * 각 유형의 흐름 속성:
 * - showText: 원문 표시 기본값(조건 showText로 바꿀 수 있다)
 * - wait: 문장(또는 묶음) 재생 후 따라 읽기 대기를 두는지(대기 = 실제 음성 길이 × waitFactor)
 * - autoAdvance: 대기 후 다음 문장으로 자동 진행하는지(false면 사용자가 "다음 문장"을 누른다)
 * - evaluate: 평가 방식(null | 'speak' | 'write' | 'blank'). 평가형(speak·write·blank)은 EvalSession과 학습 화면 studyEval이 실행한다.
 * - runnable: 학습 실행 가능 여부
 * - fields: 편집 화면에 보이는 조건 항목
 *
 * 자동 생성(SRS-CNT-020)이 쓰는 조건(SRS-CNT-009):
 * - unitRepeat: 듣기·따라 읽기 유형에서 한 단위를 연달아 재생하는 횟수(1~5). repeat(단계 전체 반복)과 다르다.
 * - hideLast: 단위 재생이 2회 이상이면 마지막 회차는 원문을 숨긴다(보며 듣기 → 안 보고 듣기).
 * - translate: 원문이 보이는 동안 문장 아래에 해석(번역)을 보인다. 쓰기 암송에서는 원문 대신 해석을 단서로 보인다(해석 보고 쓰기).
 * - listenFirst: 따라 읽기 유형에서 대기 없이 한 번 먼저 듣는다(단위 재생 회차에 1회 더해진다).
 * - allowSkip: 평가형에서 통과 기준 미달이어도 다음 단위로 넘어갈 수 있다(미통과로 기록).
 * - hints.autoPlay: 평가형에서 단위가 시작되면 음성을 자동으로 1회 들려준다(1회 듣기 단서를 쓴 것으로 친다).
 * - chunks: 듣기 유형에서 문장을 의미 단위(끊어 읽기)로 나눠 "영어 구절 → 우리말 뜻"을 차례로 들려준다(강의식 해석).
 * - preview: 쓰기 암송에서 단위가 시작되면 원문을 보이며 1회 듣고, 다 들으면 원문을 숨기고 쓴다(보며 듣고 안 보고 쓰기).
 * - cycle: 문장 순환 묶음 이름(null = 없음). 같은 이름이 연달아 붙은 단계들은 한 문장씩 돌아가며 진행한다
 *   (문장 1: 단계 A → B → C, 문장 2: A → B → C …). 자동 생성이 정하고 편집 화면은 표시만 한다(조건 항목 아님).
 */

/** 조건 기본값(SRS-CNT-009, 파라미터 P-10/P-11/P-13). repeat 0 = 무한. */
export const BASE_SETTINGS = Object.freeze({
  repeat: 1,
  rate: 1.0,
  gapMs: 300,
  unit: 'sentence', // sentence(문장별) | bundle(묶음)
  passRate: 80,
  // 빈칸(SRS-BLK-003/004/005): mode count(고정 1~10)|ratio(10~100%), form single|span|scatter|mixed, spanLen 2~5,
  // difficulty low|mid|high, hideLength 길이 숨김, seed 자동 생성 시드("재생성" 시 바뀜)
  blanks: { mode: 'count', count: 3, ratio: 30, form: 'scatter', spanLen: 2, difficulty: 'mid', hideLength: false, seed: 1 },
  showText: true,
  waitFactor: 1.5,
  record: false,
  hints: { firstWord: false, listenOnce: false, autoPlay: false },
  unitRepeat: 1,
  hideLast: false,
  translate: false,
  listenFirst: false,
  allowSkip: false,
  chunks: false,
  preview: false,
  cycle: null,
});

/** 조건 항목 17종(hints 안의 자동 재생까지 18개 조건, SRS-CNT-009). */
export const SETTING_FIELDS = Object.freeze(['repeat', 'rate', 'gapMs', 'unit', 'passRate', 'blanks', 'showText', 'waitFactor', 'record', 'hints',
  'unitRepeat', 'hideLast', 'translate', 'listenFirst', 'allowSkip', 'chunks', 'preview']);

const LISTEN = ['repeat', 'rate', 'gapMs', 'unit', 'showText', 'unitRepeat', 'hideLast', 'translate', 'chunks'];
// 녹음은 암송(말하기 평가) 유형에만 둔다. 그냥 따라 읽는 단계에는 녹음이 없다.
const FOLLOW = ['repeat', 'rate', 'gapMs', 'unit', 'showText', 'waitFactor', 'unitRepeat', 'hideLast', 'translate', 'listenFirst'];
const SPEAK = ['repeat', 'rate', 'unit', 'passRate', 'showText', 'record', 'hints', 'allowSkip'];

/**
 * @typedef {{ id: string, no: number, group: 'listen'|'follow'|'recite', showText: boolean, wait: boolean, autoAdvance: boolean,
 *             evaluate: null|'speak'|'write'|'blank', runnable: boolean, fields: string[], defaults: Record<string, any> }} StepType
 */

/** @type {readonly StepType[]} */
export const STEP_TYPES = Object.freeze([
  { id: 'see_listen', no: 1, group: 'listen', showText: true, wait: false, autoAdvance: true, evaluate: null, runnable: true, fields: LISTEN, defaults: { unit: 'bundle' } },
  { id: 'listen_only', no: 2, group: 'listen', showText: false, wait: false, autoAdvance: true, evaluate: null, runnable: true, fields: LISTEN, defaults: { unit: 'bundle', showText: false } },
  { id: 'see_repeat', no: 3, group: 'follow', showText: true, wait: true, autoAdvance: true, evaluate: null, runnable: true, fields: FOLLOW, defaults: {} },
  { id: 'listen_repeat', no: 4, group: 'follow', showText: false, wait: true, autoAdvance: false, evaluate: null, runnable: true, fields: FOLLOW, defaults: { showText: false } },
  { id: 'chain_speak', no: 5, group: 'follow', showText: false, wait: true, autoAdvance: true, evaluate: null, runnable: true, fields: FOLLOW, defaults: { showText: false } },
  { id: 'range_recite', no: 6, group: 'recite', showText: false, wait: false, autoAdvance: true, evaluate: 'speak', runnable: true, fields: SPEAK, defaults: { unit: 'bundle', showText: false, record: true } },
  { id: 'first_word', no: 7, group: 'recite', showText: false, wait: false, autoAdvance: true, evaluate: 'speak', runnable: true, fields: SPEAK, defaults: { showText: false, record: true, hints: { firstWord: true, listenOnce: false } } },
  { id: 'write_recite', no: 8, group: 'recite', showText: false, wait: false, autoAdvance: true, evaluate: 'write', runnable: true, fields: ['repeat', 'rate', 'unit', 'passRate', 'showText', 'hints', 'allowSkip', 'preview', 'translate'], defaults: { showText: false } },
  { id: 'fill_blank', no: 9, group: 'recite', showText: true, wait: false, autoAdvance: true, evaluate: 'blank', runnable: true, fields: ['repeat', 'unit', 'passRate', 'blanks', 'showText'], defaults: {} },
]);

const BY_ID = new Map(STEP_TYPES.map((x) => [x.id, x]));

/**
 * 유형 조회.
 * @param {string} id
 * @returns {StepType}
 */
export function getStepType(id) {
  const x = BY_ID.get(id);
  if (!x) throw new Error('unknown step type ' + id);
  return x;
}

/**
 * 유형의 조건 기본값(공통 기본값 위에 유형별 기본값을 덮는다).
 * @param {string} typeId
 */
export function defaultSettings(typeId) {
  const d = getStepType(typeId).defaults;
  return structuredClone({ ...BASE_SETTINGS, ...d, blanks: { ...BASE_SETTINGS.blanks, ...d.blanks }, hints: { ...BASE_SETTINGS.hints, ...d.hints } });
}

const clamp = (v, lo, hi, dflt) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
};

/**
 * 조건값을 허용 범위로 보정한다(SRS-CNT-009 범위). 빠진 항목은 유형 기본값으로 채운다.
 * @param {string} typeId
 * @param {Record<string, any>} [s]
 */
export function normalizeSettings(typeId, s = {}) {
  const d = defaultSettings(typeId);
  const blankDiff = ['low', 'mid', 'high'];
  return {
    repeat: Math.round(clamp(s.repeat, 0, 99, d.repeat)),
    rate: Math.round(clamp(s.rate, 0.5, 2.0, d.rate) * 10) / 10,
    gapMs: Math.round(clamp(s.gapMs, 0, 3000, d.gapMs)),
    unit: s.unit === 'bundle' || s.unit === 'sentence' ? s.unit : d.unit,
    passRate: Math.round(clamp(s.passRate, 0, 100, d.passRate)),
    blanks: {
      mode: s.blanks?.mode === 'ratio' ? 'ratio' : 'count',
      count: Math.round(clamp(s.blanks?.count, 1, 10, d.blanks.count)),
      ratio: Math.round(clamp(s.blanks?.ratio, 10, 100, d.blanks.ratio) / 10) * 10,
      form: ['single', 'span', 'scatter', 'mixed'].includes(s.blanks?.form) ? s.blanks.form : d.blanks.form,
      spanLen: Math.round(clamp(s.blanks?.spanLen, 2, 5, d.blanks.spanLen)),
      difficulty: blankDiff.includes(s.blanks?.difficulty) ? s.blanks.difficulty : d.blanks.difficulty,
      hideLength: typeof s.blanks?.hideLength === 'boolean' ? s.blanks.hideLength : d.blanks.hideLength,
      seed: Number.isInteger(s.blanks?.seed) ? s.blanks.seed >>> 0 : d.blanks.seed,
    },
    showText: typeof s.showText === 'boolean' ? s.showText : d.showText,
    waitFactor: Math.round(clamp(s.waitFactor, 1.0, 3.0, d.waitFactor) * 10) / 10,
    record: typeof s.record === 'boolean' ? s.record : d.record,
    hints: {
      firstWord: typeof s.hints?.firstWord === 'boolean' ? s.hints.firstWord : d.hints.firstWord,
      listenOnce: typeof s.hints?.listenOnce === 'boolean' ? s.hints.listenOnce : d.hints.listenOnce,
      autoPlay: typeof s.hints?.autoPlay === 'boolean' ? s.hints.autoPlay : d.hints.autoPlay,
    },
    unitRepeat: Math.round(clamp(s.unitRepeat, 1, 5, d.unitRepeat)),
    hideLast: typeof s.hideLast === 'boolean' ? s.hideLast : d.hideLast,
    translate: typeof s.translate === 'boolean' ? s.translate : d.translate,
    listenFirst: typeof s.listenFirst === 'boolean' ? s.listenFirst : d.listenFirst,
    allowSkip: typeof s.allowSkip === 'boolean' ? s.allowSkip : d.allowSkip,
    chunks: typeof s.chunks === 'boolean' ? s.chunks : d.chunks,
    preview: typeof s.preview === 'boolean' ? s.preview : d.preview,
    cycle: typeof s.cycle === 'string' && s.cycle ? s.cycle.slice(0, 40) : null,
  };
}
