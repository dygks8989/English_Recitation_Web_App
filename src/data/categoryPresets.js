/**
 * 기본 카테고리(SRS-PKG-015, DIC-009). 학문·종교·직무(국가직무능력표준 NCS 대분류 기준으로 줄인 목록) 묶음.
 * ID는 고정('p:' 접두사)이라 패키지·사용자 사전 항목이 기기·백업·패키지 사이에서 같은 카테고리를 가리킨다.
 * 사용자 정의 카테고리는 categories 저장소에 group 'custom'으로 둔다.
 */

/** 묶음 순서(화면 표시 순서). */
export const CATEGORY_GROUPS = Object.freeze(['academic', 'religion', 'job', 'custom']);

const P = (group, list) => list.map(([id, name]) => Object.freeze({ id: `p:${id}`, name, group, preset: true }));

/** @type {ReadonlyArray<{ id: string, name: string, group: string, preset: true }>} */
export const PRESET_CATEGORIES = Object.freeze([
  ...P('academic', [
    ['science', '과학'], ['physics', '물리학'], ['chemistry', '화학'], ['biology', '생명과학'], ['earth', '지구과학'], ['math', '수학'],
    ['cs', '컴퓨터공학'], ['ee', '전기·전자공학'], ['me', '기계공학'], ['medicine', '의학'], ['nursing', '간호학'], ['pharmacy', '약학'],
    ['law', '법학'], ['economics', '경제학'], ['business', '경영학'], ['psychology', '심리학'], ['philosophy', '철학'], ['history', '역사'],
    ['literature', '문학'], ['linguistics', '언어학'], ['education', '교육학'], ['sociology', '사회학'], ['politics', '정치학'], ['arts', '예술'],
  ]),
  ...P('religion', [['christianity', '기독교'], ['catholic', '천주교'], ['buddhism', '불교'], ['islam', '이슬람교'], ['judaism', '유대교']]),
  ...P('job', [
    ['accounting', '회계'], ['finance', '재무·금융'], ['marketing', '마케팅'], ['hr', '인사'], ['legal', '법무'], ['sales', '영업'],
    ['trade', '무역·물류'], ['dev', 'IT 개발'], ['data', '데이터 분석'], ['design', '디자인'], ['health', '보건·의료'], ['construction', '건설'],
    ['manufacturing', '제조·생산'], ['teaching', '교육'], ['rnd', '연구개발'], ['admin', '행정·사무'],
  ]),
]);

/** 이름 비교용 정규화(공백·대소문자 무시). */
export const categoryNameKey = (name) => String(name || '').normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
