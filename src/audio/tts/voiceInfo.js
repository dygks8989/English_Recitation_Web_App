/**
 * 음성 설명 정보(SRS-VCE-004): 브라우저 음성은 이름만 주므로 이름으로 성별을 추정한다.
 * 이름에 Female/Male이 있으면 그것을, 없으면 알려진 음성 이름(Microsoft·Google·Apple 영어 음성)으로 찾고,
 * 모르면 'unknown'(설명에서 성별을 뺀다).
 */

const FEMALE = new Set(('aria jenny ana michelle sonia libby maisie natasha clara neerja emily molly leah yan asilia ezinne rosa luna imani zira hazel susan '
  + 'heera catherine linda samantha karen moira tessa veena fiona victoria allison ava susan serena kate nicky kathy princess vicki zoe '
  + 'emma ashley cora elizabeth jane monica nancy amber sara aria ').split(' ').filter(Boolean));
const MALE = new Set(('guy christopher eric roger steffan ryan thomas william liam prabhat connor mitchell luke sam chilemba abeo wayne james elimu david mark '
  + 'george sean ravi richard daniel alex fred oliver arthur rishi aaron gordon tom ralph bruce junior albert brian davis jason tony andrew brandon '
  + 'christopher jacob kai').split(' ').filter(Boolean));

/**
 * 음성 이름으로 성별 추정.
 * @param {string} name
 * @returns {'female'|'male'|'unknown'}
 */
export function guessGender(name) {
  const n = String(name || '').toLowerCase();
  if (/\bfemale\b|여성/.test(n)) return 'female';
  if (/\bmale\b|남성/.test(n)) return 'male';
  if (/google us english/.test(n)) return 'female'; // Chrome PC 기본 미국 음성
  const words = n.replace(/^microsoft\s+|^google\s+/, '').split(/[^a-z]+/).filter(Boolean);
  for (const w of words.slice(0, 2)) {
    if (FEMALE.has(w)) return 'female';
    if (MALE.has(w)) return 'male';
  }
  return 'unknown';
}

/**
 * 영어 음성인지(언어 태그 en, en-XX, en_XX, eng-XXX 또는 이름에 English).
 * @param {{ lang?: string, name?: string }} v
 */
export const isEnglishVoice = (v) => /^en(g)?([-_]|$)/i.test(v.lang || '') || (!v.lang && /english/i.test(v.name || ''));

/**
 * 언어 태그 정규화(en_US → en-US, eng-USA → en-US).
 * @param {string} lang
 */
export function normalizeLocale(lang) {
  const m = /^([a-z]{2,3})(?:[-_]([a-z]{2,3}))?/i.exec(String(lang || ''));
  if (!m) return 'en-US';
  const region = m[2] ? (m[2].length === 3 ? ({ USA: 'US', GBR: 'GB', AUS: 'AU', IND: 'IN', CAN: 'CA', IRL: 'IE', NZL: 'NZ', ZAF: 'ZA' }[m[2].toUpperCase()] || '') : m[2].toUpperCase()) : '';
  return region ? `en-${region}` : 'en';
}

/**
 * 목록에 보일 짧은 음성 이름. 브라우저 음성 이름의 공급사·"Online"·"(Natural)"·"- English (…)" 같은 꼬리를 뗀다
 * (억양·온라인 여부·자연스러움은 설명 줄에 따로 나온다). 남는 것이 없으면 원래 이름을 그대로 쓴다.
 * 예: 'Microsoft Sonia Online (Natural) - English (United Kingdom)' → 'Sonia'.
 * @param {string} name
 */
export function shortVoiceName(name) {
  const full = String(name || '').trim();
  const s = full
    .replace(/^(microsoft|google|apple)\s+/i, '')
    .replace(/\s+-\s+(english|영어).*$/i, '')
    .replace(/\((natural|enhanced|premium)\)/ig, '')
    .replace(/\bonline\b/ig, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return s || full;
}
