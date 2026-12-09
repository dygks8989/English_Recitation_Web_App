/**
 * 내장 사전 데이터 적재(vendor/dict, 출처·형식은 vendor/dict/README.md).
 * 파일은 처음 필요할 때 한 번만 불러와 메모리에 둔다(서비스 워커가 같은 출처 파일을 캐시하므로 두 번째 실행부터는 오프라인에서도 동작).
 * - 소문자 표제어: en-ko/dict-1·dict-2(index.json의 first~last 범위로 고름)
 * - 대문자가 들어간 표제어(고유명사·약어): en-ko/capital.json
 * - 원형(lemmas)·발음 기호(ipa)·빈도(freq): en/
 */

/** @typedef {(path: string) => Promise<any>} JsonLoader vendor/dict 기준 상대 경로 → JSON */

/** 브라우저 기본 적재기: 모듈 위치 기준 vendor/dict 파일을 fetch한다. */
export const fetchLoader = async (path) => {
  const res = await fetch(new URL(`../../vendor/dict/${path}`, import.meta.url));
  if (!res.ok) throw new Error(`dict data ${path}: ${res.status}`);
  return res.json();
};

/** 원시 항목: [[품사, 한국어 뜻, 영어 풀이?][], 출처 번호, 종류?] */
/** @typedef {[Array<[string, string, string?]>, number, string?]} RawEntry */

export class DictData {
  /** @param {JsonLoader} load */
  constructor(load = fetchLoader) {
    this.load = load;
    /** @type {Map<string, Promise<any>>} */
    this.files = new Map();
  }

  /** 파일 1개를 한 번만 불러온다. 실패하면 다음 호출 때 다시 시도한다. */
  file(path) {
    if (!this.files.has(path)) {
      const p = this.load(path);
      p.catch(() => this.files.delete(path));
      this.files.set(path, p);
    }
    return /** @type {Promise<any>} */ (this.files.get(path));
  }

  /** @returns {Promise<{ shards: { file: string, first: string, last: string }[], sources: string[] }>} */
  index() { return this.file('en-ko/index.json'); }

  /** 표제어가 들어 있는 조각 파일 이름. */
  async shardOf(term) {
    const { shards } = await this.index();
    if (/[A-Z]/.test(term)) return 'capital.json';
    const lower = shards.filter((s) => s.file !== 'capital.json');
    return (lower.find((s) => term >= s.first && term <= s.last) || (term < lower[0].first ? lower[0] : lower[lower.length - 1])).file;
  }

  /**
   * 표제어 정확 일치 항목(대소문자 구분).
   * @param {string} term
   * @returns {Promise<RawEntry | null>}
   */
  async entry(term) {
    if (!term) return null;
    const shard = await this.file(`en-ko/${await this.shardOf(term)}`);
    return Object.prototype.hasOwnProperty.call(shard, term) ? shard[term] : null;
  }

  /** 출처 번호 → 출처 ID(index.json sources). */
  async sourceId(n) { return (await this.index()).sources[n] || 'unknown'; }

  /** @returns {Promise<Record<string, string | string[]>>} 활용형 → 원형 */
  lemmas() { return this.file('en/lemmas.json'); }

  /** @returns {Promise<Record<string, string>>} 단어 → IPA */
  ipa() { return this.file('en/ipa.json'); }

  /** 빈도 순위(0부터, 없으면 Infinity)를 돌려주는 함수. */
  async rank() {
    if (!this._rank) {
      this._rank = this.file('en/freq.json').then((list) => {
        const m = new Map(list.map((w, i) => [w, i]));
        return (w) => m.get(w) ?? Infinity;
      });
    }
    return this._rank;
  }

  /** 소문자 단일 단어 표제어 전체(유사 단어 제안용). */
  async wordKeys() {
    if (!this._keys) {
      this._keys = (async () => {
        const { shards } = await this.index();
        const keys = [];
        for (const s of shards) {
          if (s.file === 'capital.json') continue;
          for (const k of Object.keys(await this.file(`en-ko/${s.file}`))) if (/^[a-z][a-z'-]*$/.test(k)) keys.push(k);
        }
        return keys;
      })();
    }
    return this._keys;
  }
}
