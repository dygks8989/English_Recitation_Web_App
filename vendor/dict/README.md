# 내장 사전 데이터 (수정 금지)

앱이 처음 단어를 찾을 때 필요한 파일만 내려받아 쓴다(`src/words/data.js`). 파일은 npm 패키지에서 그대로 복사했고 내용을 바꾸지 않는다.
갱신할 때는 같은 패키지의 새 버전 파일로 통째로 바꾼다.

| 폴더 | 출처 | 버전 | 쓰는 파일 | 라이선스 |
|---|---|---|---|---|
| `en-ko/` | npm `@langle/en-ko` (영어 단어·숙어의 한국어 뜻, Wiktionary·위키낱말사전 기반) | 2026.1208.0 | index.json, dict-1.json, dict-2.json, capital.json | CC BY-SA 4.0 (각 폴더 LICENSE·README) |
| `en/` | npm `@langle/en` (원형·IPA·빈도 순위) | 2026.1205.0 | lemmas.json, ipa.json, freq.json | CC BY-SA 4.0 (각 폴더 LICENSE·README) |

- 표시 출처: 설정 > 사전 화면과 사전 팝업 하단에 "Wiktionary·위키낱말사전 기여자(CC BY-SA 4.0)"를 표시한다.
- 형식
  - `en-ko/dict-*.json`: `표제어: [[[품사, 한국어 뜻, 영어 풀이?], ...], 출처 번호, 종류?]`. 출처 번호는 `index.json`의 `sources` 순서.
  - `en/lemmas.json`: `활용형: 원형 | [원형, ...]`, `en/ipa.json`: `단어: "/IPA/"`, `en/freq.json`: 빈도 순 단어 배열.
