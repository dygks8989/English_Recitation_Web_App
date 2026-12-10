/**
 * 패키지 목록 검색·정렬·페이지(SRS-PKG-005/006). 순수 함수: 화면은 목록 전체를 한 번 읽고 이 함수로만 거른다.
 *
 * 카테고리(SRS-PKG-015): 패키지 categories(ID 배열) 중 하나라도 opt.category와 같으면 통과. 검색은 카테고리 이름(opt.names)도 본다.
 * 검색: 제목(패키지 이름·문서 제목)·설명·분류·태그·저자에서 부분 일치(대소문자 무시, NFC 정규화, 공백으로 나눈 낱말 모두 포함).
 * 정렬: name(이름 가나다·ABC) | created(생성일 최신) | studied(최근 학습일 최신, 학습 전은 뒤로) | progress(진도 높은 순).
 */

/** 정렬 기준. */
export const PACKAGE_SORTS = Object.freeze(['studied', 'name', 'created', 'progress']);
/** 페이지당 표시 수. */
export const PACKAGE_PAGE_SIZES = Object.freeze([20, 50, 100]);
/** 검색 디바운스(ms). */
export const PACKAGE_SEARCH_DEBOUNCE = 300;

const norm = (s) => String(s ?? '').normalize('NFC').toLowerCase();

/**
 * 검색 대상 문자열(필드별). 테스트·하이라이트용으로 필드를 나눠 둔다.
 * @param {{ pkg: any, doc: any }} it
 */
export function searchFields(it, names) {
  return {
    title: `${it.pkg.name ?? ''}\n${it.doc.title ?? ''}`,
    description: `${it.pkg.description ?? ''}\n${it.doc.description ?? ''}`,
    category: `${it.pkg.category ?? ''}\n${it.doc.category ?? ''}\n${names ? categoriesOf(it).map((id) => names.get(id) || '').join('\n') : ''}`,
    tags: (Array.isArray(it.pkg.tags) ? it.pkg.tags : []).join('\n'),
    author: it.doc.author ?? '',
  };
}

/** 패키지 분류 문자열(패키지 분류가 비었으면 문서 분류). */
export const categoryOf = (it) => it.pkg.category || it.doc.category || '';
/** 패키지 카테고리 ID 목록. */
export const categoriesOf = (it) => (Array.isArray(it.pkg.categories) ? it.pkg.categories : []);

/**
 * 검색·필터·정렬·페이지를 적용한다.
 * @param {{ pkg: any, doc: any, progress?: number }[]} items
 * @param {{ q?: string, category?: string, sort?: string, page?: number, size?: number, names?: Map<string, string> }} opt
 *   category: 카테고리 ID('' = 전체), page는 1부터, names: 카테고리 ID → 이름(검색·목록 정렬)
 * @returns {{ items: any[], total: number, pages: number, page: number, categories: string[] }} categories = 쓰이는 카테고리 ID(이름순)
 */
export function queryPackages(items, opt = {}) {
  const words = norm(opt.q).split(/\s+/).filter(Boolean);
  const cat = opt.category || '';
  const hay = (it) => norm(Object.values(searchFields(it, opt.names)).join('\n'));
  let list = items.filter((it) => (!cat || categoriesOf(it).includes(cat)) && (!words.length || words.every((w) => hay(it).includes(w))));
  const studied = (it) => it.pkg.last_studied_at || '';
  const by = {
    name: (a, b) => norm(a.pkg.name).localeCompare(norm(b.pkg.name), 'ko'),
    created: (a, b) => String(b.pkg.created_at).localeCompare(String(a.pkg.created_at)),
    studied: (a, b) => (studied(b) ? 1 : 0) - (studied(a) ? 1 : 0) || studied(b).localeCompare(studied(a)) || String(b.pkg.updated_at).localeCompare(String(a.pkg.updated_at)),
    progress: (a, b) => (b.progress ?? 0) - (a.progress ?? 0) || norm(a.pkg.name).localeCompare(norm(b.pkg.name), 'ko'),
  }[PACKAGE_SORTS.includes(opt.sort) ? opt.sort : 'studied'];
  list = [...list].sort(by);
  const size = PACKAGE_PAGE_SIZES.includes(Number(opt.size)) ? Number(opt.size) : PACKAGE_PAGE_SIZES[0];
  const pages = Math.max(1, Math.ceil(list.length / size));
  const page = Math.min(Math.max(1, Math.floor(Number(opt.page) || 1)), pages);
  const nm = (id) => opt.names?.get(id) ?? id;
  const categories = [...new Set(items.flatMap(categoriesOf))].filter((id) => !opt.names || opt.names.has(id)).sort((a, b) => nm(a).localeCompare(nm(b), 'ko'));
  return { items: list.slice((page - 1) * size, page * size), total: list.length, pages, page, categories };
}
