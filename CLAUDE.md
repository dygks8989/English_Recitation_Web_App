# CLAUDE.md

영어 발음·암송 학습 웹앱(PWA). 애자일 스프린트로 구현 중.
**작업 시작 전 `handoff.md`를 먼저 읽는다.** 바로 할 다음 작업이 그곳에 있다.

## 유지 규칙 (매 작업 필수)
- **handoff.md**: 작업을 마칠 때마다 커밋 전에 갱신한다. 다음 할 일만(바로 착수할 수 있게 구체적으로) 쓰고 끝난 항목은 지운다. 현재 상태·지난 작업은 쓰지 않고, 오래 지킬 주의점은 CLAUDE.md에 쓴다(사용자 지시).
- **CLAUDE.md**: 결정·구조·명령·주의점이 바뀐 경우에만 갱신하고, 갱신했다면 사용자 보고에 한 줄로 알린다. 갱신할 때 낡은 내용은 지우고 중복은 합친다. 코드에서 바로 알 수 있는 내용은 쓰지 않고, 약 100줄 이내로 유지한다.
- 작업 기록은 쓰지 않는다(git log의 역할).

## 확정된 결정 (변경 시 사용자 확인 필수)
- **구조**: 서버 없는 정적 PWA(HTML/CSS/Vanilla JS, ES 모듈, 빌드 도구 없음). HTTPS 정적 호스팅(예: GitHub Pages).
- **저장**: IndexedDB(구조화 데이터) + OPFS(음성·녹음·원본 파일). 참조 무결성은 Repository 계층에서 보장(FK 없음).
- **플랫폼**: Android Chrome 우선, PC Chrome/Edge 지원, iOS 미지원.
- **무료 원칙**: 사용자 비용이 생기는 유료 API는 쓰지 않는다(SRS DEC-002).
- **음성**: TTS·STT는 브라우저 Web Speech 기본 + 무료 라이선스 기기 내 모델(선택 다운로드 → OPFS, 오프라인, SRS-ITF-016). 사용자 키가 필요한 외부 API는 쓰지 않는다(v0.26.0에서 Azure 발음 평가·번역 키 제거, 사용자 결정). 발음은 일치율·단어별 오류 표시로 점검(SRS-SPK-010). 공급자 어댑터(TTSProvider 등)로 추상화.
- **API 키**: 저장하지 않는다. 이전 버전이 남긴 키·설정(`api.`/`secret.`/`pron.`)은 시작 때 `data/secrets.js` `purgeRetiredSecrets`가 지운다. 소스·백업·로그에 키 포함 금지.
- **사전·번역**: 내장 영한 사전(`vendor/dict/`, CC BY-SA 4.0, 오프라인 기본) + 외부 사전 API(Free Dictionary, 무료·키 없음, 설정에서 끔 가능). 번역은 브라우저 내장 번역기(Chrome Translator API) → MyMemory(무료·키 없음, 하루 5,000자) → 숙어 반영 단어별 직역. 외부 번역은 첫 전송 전 동의, 설정에서 끔. 출처 표시 필수.
- **기타**: HWPX만 지원, OCR 미적용(이미지 PDF는 안내만), 자동 백업 없음(사용자 결정) → 백업 알림 + 1탭 백업, 저장은 다운로드만.
- **앱 성격**: 암송과 독해가 둘 다 주 기능(사용자 강조). 하단 탭 = 라이브러리·단어장·하이라이트·성장·설정. 단어장 탭 = "내 단어"(즐겨찾기 단어, `ui/screens/words.js`) + "용어집"(사용자 정의 실무·전문 용어 = 코드의 userDict, `userDict.js`) — v0.38.0 사용자 요청으로 "내 사전"에서 이름 변경, 두 화면은 같은 구성(검색 → 필터 칩 → 개수·정렬 → `.vocab-item` 카드 → 추가 버튼)을 유지한다.
- **콘텐츠 모델**: "학습 콘텐츠"(= 암송·퀴즈·평가) 버튼 → 학습/편집 모드. 암송 콘텐츠(단계 유형 9종을 추가 순서대로 진행, 최대 100단계. 문서 구조로 자동 생성 가능: 1단계 장·절 = 큰 묶음(1,000단어, 작은 묶음 최대 12개), 문단 = 작은 묶음(160단어, 40 미만 합침). 작은 묶음마다 [문장 순환: 보며 듣기 → 끊어 읽기 해석 → 따라 말하기(원문 보며 2번, v0.30.0) → 보며 듣고 안 보고 쓰기 → 말하기를 한 문장씩 다 하고 다음 문장] → 묶음 듣기·쓰기·말하기, 끝에 큰 묶음 듣기·쓰기·말하기 — v0.29.0 사용자 요구. 단계 수 3 + 8n(하나면 8). 문장별 단계는 작은 묶음마다 하나이고 문장 순환은 단계 설정 `cycle`(같은 값의 이웃 단계)로 묶는다 — 문장마다 단계를 쪼개지 않음(사용자 확정)) / 퀴즈 콘텐츠(문항 7종, 자동 생성·직접 제작). 편집은 초안으로 자동 저장, "저장" 시 완료되고 완료본만 학습 모드에 노출.
- **복습**: 패키지 단위(v0.27.0 사용자 결정). 암송률(말하기 기준, 말하기 평가가 없으면 쓰기 × 80% — v0.29.0 사용자 결정) 80% 이상 = 암송 완료 → 처음 30일은 7일, 그 뒤 30일 간격(설정 변경 가능)으로 라이브러리에 "복습 필요". 하단 복습 탭·문장별 복습일 목록 없음. 단어는 숙련도별 간격 그대로.
- **화면**: 메인 테마 색(프리셋 8 + 사용자 지정, 대비 자동 보정), 다크 모드(시스템/라이트/다크), 자동 저장.
- 근거와 전체 목록: SRS 3.1절(DEC-001~012), 4장.

## 코드 구조와 규칙
- `index.html`(첫 화면 전 테마 적용 인라인 스크립트), `sw.js`, `manifest.webmanifest`, `styles/app.css`(토큰·컴포넌트), `src/main.js`(진입점).
- `src/` 모듈(SRS-SYS-009): `document`(원문·구조화), `audio`(TTS·재생·녹음), `learning`(콘텐츠 구성·저장, 단계 실행기, 학습 이력), `words`(사전·원형 복원·단어장·단어 학습), `data`(IndexedDB·OPFS·자동 저장·설정), `core`(dom·router·i18n), `ui`(theme·components·screens).
  - 다른 모듈은 반드시 그 모듈의 `index.js`로만 import한다. ui는 각 모듈의 index만 사용한다.
- UI 문자열은 전부 `src/i18n/ko.json`에 두고 `t('키')`로 쓴다(SRS-SYS-007). 도메인 오류는 data의 `KeyedError(key, params)`로 던지고 화면이 번역한다. `tests/core.test.js`가 리터럴 누락 키를 잡는다(템플릿 리터럴 키는 직접 확인).
- DOM은 `core/dom.js`의 `h()`로 만든다. innerHTML 금지(원문 XSS 방지).
- DB 스키마 변경: `src/data/db.js`의 `DB_VERSION`을 올리고 `upgrade()`에 `if (to(N))` 분기를 추가한다(기존 분기 수정 금지). 목표 버전까지만 올리는 구조라 복원이 이전 버전 백업을 그 버전 임시 DB에서 마이그레이션한다.
- 백업·복원: `data/backup.js`(.rbak = `manifest.json` + `db/<저장소>/NNNN.json` + `files/<OPFS 경로>`), ZIP 쓰기·Blob 읽기·SEC-006 한도는 `data/zip.js`(문서 ZIP 리더도 같은 한도), 압축·해시는 `zipWorker.js`. 새 저장소는 자동 포함되므로 기기별 저장소는 `BACKUP_EXCLUDED_STORES`에 넣고, 비밀 설정(API 키)은 `isSecretSetting`에 걸리는 이름(`api.`/`secret.` 그룹, `...Key`)으로 짓는다.
- 여러 번 await한 뒤 그리는 화면은 `core/router.js`의 `renderTicket()`으로 주소가 그대로인지 확인하고 그린다(늦게 끝난 화면이 새 화면을 덮어쓰지 않게).
- 뒤로 가기: 앱 바 `back`과 학습 닫기·목록으로 링크는 `data-back`(라우터가 `goBack`: 앞 기록이 목적지면 `history.back()`, 아니면 교체), 다시 하기는 `data-replace`. 작업 완료 후 이동(저장·등록 완료)은 `goBack`/`replaceTo`로 해서 끝난 화면이 기록에 남지 않게 한다. `navigate`는 새 화면으로 나아갈 때만. 시트·대화상자·패널·선택처럼 화면 위에 여는 것은 `trackOverlay(close)`로 등록해 기기 뒤로 가기가 그것만 닫게 하고, 스스로 닫힐 때 돌려받은 함수를 부른다(`history.scrollRestoration = 'manual'`). 닫을 때 포커스 복귀는 `focus({ preventScroll: true })`, 화면 위 창은 `feedback.js` `keepScroll(overlay)`로 연 때의 스크롤 위치를 닫으며 되돌린다(Android Chrome은 키보드가 뜰 때 입력칸을 보이려고 뒤 화면을 스크롤한다 — 내 번역 위치 이동 원인). 직접 만든 창도 이것을 쓴다. 내용이 늘어나는 대화상자는 `confirmDialog({ pinTop: true })`(가운데 정렬 창이 위로 밀리지 않게). 맨 위로 버튼은 `shell.js` `mountToTop`(아래 고정 막대를 피해 높이를 잡으므로 새 아래 고정 막대는 `BOTTOM_UI`에 넣는다).
- 편집 화면의 저장은 `AutoSaver`(1초 디바운스, 최대 5초, 이탈·백그라운드 시 즉시)를 쓴다. 미저장 이탈 확인은 `core/router.js`의 `setLeaveGuard`.
- 콘텐츠 초안/완료: 완료본 편집은 편집본(`draft_of`)에 자동 저장하고 "저장" 때 완료본 ID로 덮어쓴다(단계는 `source_step_id`로 원래 ID 유지 → 진도·이력 연결 보존). 쓰기는 `learning/store.js`의 한 트랜잭션으로만.
- 단계 유형의 흐름(원문 표시·대기·자동 진행·평가)은 `learning/stepTypes.js` 데이터로 정의한다(단위 반복·마지막 회차 숨김·해석·먼저 듣기·자동 재생·넘어가기 조건 포함, 녹음은 말하기 암송 유형만). 학습 화면은 단계마다 할 일 안내(`stepGuide`/`evalGuide`)와 회차 안내(`passInfo`)를 보인다(사용자 요구: 하기 전에 무엇을 할지 알린다). 암송 콘텐츠 자동 생성은 `learning/autoBuild.js`(순수 함수) + `store.js` `createAutoContents`. 실행 로직은 ①~⑤ `StepRunner`(시계·음성 주입), 평가형 ⑥⑦⑧⑨ `EvalSession`(+화면 `ui/screens/studyEval.js`). 텍스트 비교·일치율은 `learning/compare.js` 하나로 쓰기·말하기·퀴즈가 공유한다.
- 빈칸은 `learning/blanks.js`(토큰 위치 [s,e], 시드 난수 → 같은 시드 = 같은 문제), 품사는 `pos.js`, 퀴즈 생성·채점은 `quiz.js`. 퀴즈 문항과 ⑨ 단계 빈칸 문제는 같은 `quizzes` 저장소(⑨는 step_id, ID = `단계ID:문장ID`), 결과는 `quiz_results`. 편집본 문항은 `source_quiz_id`로 원래 ID를 유지한다.
- 파일 등록: `document/extract/`(sniff 검증 → txt·docx·hwpx·pdf 추출 → 블록 중간 구조) → `structureBlocks` → `registerDocument`. 검증(크기·확장자·시그니처)을 통과하기 전에는 파서를 부르지 않는다. ZIP·XML은 자체 구현(DecompressionStream), PDF만 `vendor/pdfjs/`(pdfjs-dist legacy 빌드, 수정 금지, 필요 시에만 동적 import)를 쓴다. 오류는 `DocError(code, cause)` → ko.json `doc.err.*`/`doc.cause.*`/`doc.action.*`.
- 제목·장·절 인식은 `document/headings.js` 점수 방식(`titleScore`·`detectHeadings`, 단서 = `normalize.js` `splitParagraphBlocks`의 앞 빈 줄 수·본문에서 뗀 제목 줄, docx 굵게·가운데 `emph`, pdf 쪽 바뀜). 규칙을 바꾸면 `tests/headings.test.js` 기준 말뭉치(실제 구텐베르크 소설 형식 포함) F1과 `tests/textbook.test.js` 교재형 DOCX·PDF를 확인한다. PDF는 글자 크기 제목이 있어도 텍스트 특징 제목을 그 아래 레벨로 찾는다(`structureBlocks` levelBase).
- 문서 구조: 장·절은 `chapters`(최대 3단계), 문단은 `parent_id/parent_type`로 장·절에 속한다. 구조 편집은 `document/structure.js`의 평면 모델(문서 순 chapter/para 항목)에서 조작하고 `toRecords`로 부모·순서를 계산, `saveStructure`가 바뀐 레코드만 한 트랜잭션으로 쓴다. 문장 ID는 병합 시 첫 ID 유지(`merged_into`), 수정·병합·분리는 `sentence_revisions`. 장·절은 문장 경계 어디에나(문단 가운데면 `cont` 문단으로 나누고 빠지면 다시 붙임), 문장 앞 간격은 `gap_before`. 문장 하이라이트·메모는 `document/notes.js`(`sentence_notes`, 키 = 문장 ID)로만.
- 사전: `vendor/dict/`는 npm `@langle/en-ko`·`@langle/en` 파일 원본(수정 금지, 형식·버전은 그 README). 검색은 `words/lookup.js` `createDictionaryService`(원형 복원 `lemma.js` → 내장 `bundled.js`(빠진 숙어는 앱 작성 `supplement.js`로 보충, 뜻 정리·대표 뜻·품사 순은 `senses.js`) → 온라인 보강 `freeDictionary.js`, 결과 30일 `dict_cache`)로만 한다. 번역은 `words/translate.js`(공급자 연쇄·캐시 `tr:` 키·하루 한도)를 `getTranslator()`로만 쓰고(문장 번역은 용어집 용어를 뜻으로 바꿔 보내는 `translateSentences`), 외부 전송 동의는 `ui/components/translateConsent.js`를 `setTranslateConsentHandler`로 등록. 단어·구 선택은 `ui/components/wordPick.js`(길게 누르기·더블클릭·끌기, CSS Highlight로 표시해 DOM 불변), 팝업은 `dictPopup.js`(문장을 `tagWords`로 태깅해 문맥 품사 `tag`를 검색에 넘긴다). 시험은 vendor 파일을 fs로 읽어 실제 데이터로 한다.
- 번역 저장·독해: 문장 번역(내 번역·저장 기계 번역)은 `document/translations.js`(`translations`, 문장 글이 바뀌면 `saveStructure`가 기계 번역을 지움 → 레코드 수 = 번역율, 펼침은 `ui/components/sentenceTr.js`), 책갈피·독해율·완독 횟수와 요약정리는 `document/reading.js`(`reading`·`summaries`). 요약정리 화면은 멀티뷰: 위(넓으면 왼쪽)는 같은 앱 뷰어를 iframe `?embed=1#/doc/<id>`로 띄우고(`core/embed.js` `IS_EMBED` — 탭·뒤로·투어·업데이트·SW 등록 생략, 뷰어 밖 주소는 `sendToHost` `navigate`로 바깥 창이 연다), 선택 막대 "요약에 넣기"는 postMessage `sum-insert`, 경계 비율은 `recitation.sumSplit`. 뷰어에서 읽은 시간은 `learning/readTime.js` 이력(method `read`, 세션 수·복습 마지막 학습일에서 제외). 하이라이트 세트는 `notes.js` `hl_set`.
- 카테고리(패키지·용어집 공용): 기본은 `data/categoryPresets.js` 고정 ID `p:…`(저장소에 없음), 사용자 정의는 `data/categories.js`(삭제 시 참조 제거). 패키지는 `categories` ID 배열. 용어집은 `words/userDict.js`(`appliesTo` 규칙, 사전 서비스 `userEntries` 의존성), 선택기 UI는 `ui/components/categoryUi.js`.
- 뜻 편집 UI는 `ui/components/senseEditor.js` 하나(단어장 상세·사전 팝업 "뜻 추가"·직접 등록·용어집 공용, 한 줄 = 품사 + 뜻). 팝업 "뜻 추가"는 용어집이 아니라 단어장에 저장하고(없으면 등록), 사용자가 더하거나 고친 뜻은 `mine: true`로 팝업 "내가 추가한 뜻"에 보인다(사용자 결정: 용어집 = 카테고리별 전문 용어, 내 단어 = 사전 뜻 보완).
- 단어장 쓰기는 `words/vocab.js`, 단어 학습 출제·채점·세션은 `words/wordQuiz.js`(순수 함수). 뜻 서술형은 `gradeMeaningAnswer`(품사 일치 + 유사도 90%, 문항 payload `senses`). 퀴즈 콘텐츠 ②③(wordBased)도 이 채점을 쓰고(단어장 대신 패키지 본문 단어 `packageWordPool` 가능), 문항에 표제어·뜻을 복사해 둔다(sentence_ids 빈 배열, payload.vocabulary_id).
- 기기 내 음성 모델: 목록은 `audio/models/catalog.js`(무료·상업 이용 가능 라이선스만, URL·크기·SHA-256 고정), 내려받기·검증·삭제는 `manager.js`(OPFS `models/<id>/`, `voice_models`). TTS는 `tts/piper.js` 공급자(Piper. 목록에서 빠진 모델은 앱 시작 때 `pruneRetiredModels`가 지운다) + `piperWorker.js`(classic 워커: `vendor/piper-phonemize` espeak-ng WASM(GPL-3.0, 영어 데이터만) + `vendor/onnxruntime-web`, 둘 다 수정 금지, 교차 출처 격리면 멀티스레드 — `sw.js`가 같은 출처 응답에 COOP/COEP를 붙인다). 설정의 음성 선택은 `ui/components/voicePicker.js` 한 목록(설명은 `tts/voiceInfo.js`). 재생 전 합성 대기(모델 적재·합성 진행률)는 `tts/activity.js`로 알리고 `ui/components/ttsActivity.js`가 0.3초 넘게 걸릴 때만 표시한다. 오디오 생성형 공급자의 합성 결과는 `tts/cache.js` 캐시 키로 `audio` 저장소 + OPFS `audio/`에 재사용하고, speak 핸들의 pause/resume으로 위치를 유지한다.
- MP3: `audio/mp3/export.js`(문장 MP3 = 기기 내 TTS WAV → `mp3Worker.js`(classic, `vendor/lamejs` LGPL-3.0, 수정 금지) 64kbps 모노 → `audio` 캐시 형식 'mp3', 범위 = `frames.js`로 프레임 연결 + 무음 프레임, 결과도 `sentence_ids`와 캐시). 화면은 `ui/components/mp3Ui.js`, 저장은 `saveFile.js`(백업·패키지 공용, 다운로드 한 가지만 — 공유·위치 선택은 사용자 결정으로 제외. 앱 파일은 `APP_FILE_TYPE` octet-stream으로 내려받아 Android가 이름에 .zip을 붙이지 않게 한다). 음성 캐시 목록·삭제는 `audio/manage.js`(문서별 묶음, 원문 해시로 오래된 음성 판정)로만 한다(파일·레코드 함께 삭제).
- 사용자 데이터 삭제(SEC-009): 이력은 `learning/erase.js` `deleteHistory`(한 트랜잭션에서 숙련도 `replayMastery`·stat_daily 재작성), 전체 초기화는 `data/reset.js`(`closeDb` → DB·OPFS·`recitation.*` 키 삭제).
- 패키지(문서 1:1) 삭제·내보내기·가져오기는 `learning/package.js`로만 한다. `.rpkg` = `manifest.json`(파일별 SHA-256) + `data.json` + 선택 `audio/`·`history.json`(원본 파일·녹음 제외). 가져오기는 `checkPackage` 5항목(구조·버전·해시·스키마·참조) 통과 후 한 트랜잭션, 음성은 OPFS `tmp/rpkg-import`에 두었다가 새 파일 ID로 옮긴다. 이력을 함께 지우는 경로는 `erase.js` `writeDerivedInTx`로 숙련도·요약을 재작성한다. 목록 검색·정렬·페이지는 `document/packageQuery.js`(순수 함수).
- 뷰어 문장 선택: 탭 = 추가·해제(점선 밑줄), 액션 시트 없음. 선택 도구는 앱바 위에 겹치는 아이콘 막대(`.selbar.vsel`, 본문 안 밀림)와 그 더보기 작은 메뉴(`.sel-menu`), 문장 번역은 문장 뒤 `.s-tr`로 펼친다. 페이지 모드는 고정 틀 `.page-sheet`(본문 + 쪽 번호 `.page-foot`) 안에서 CSS 다단(한 단 = 한 쪽, `scrollLeft`)으로 나누므로 위치 이동은 `showPage`/`showElement`로만 한다. 스크롤 모드는 1단계 장·절이 둘 이상이면 한 장씩 보이므로(`.sec-off` 숨김) 다른 장·절 요소로 가는 이동은 `reveal`(→ `ensureSection`)로 한다. 넘김(`turnPage`·끌기)은 `unit()`이 모드별 쪽/장·절을 고른다. 스크롤 모드도 창이 아니라 `.viewer-body`(`data-scroller`, 높이 = 화면 − 재생 막대 `--pb`)만 스크롤한다 — 브라우저 스크롤 막대가 위 메뉴 막대와 겹치지 않게(사용자 요구). 뷰어에서 스크롤 위치는 `scroller.scrollTop`으로, 맨 위로 버튼·`keepScroll`은 `[data-scroller]`를 본다. 쪽 넘김 효과(종이 말림 기하·그리기)는 `ui/components/pageCurl.js`, 복제는 `makeCurl`(쪽 틀)·`makeSecCurl`(보이는 범위).
- 반복 재생은 `audio/player.js` `nextPosition`(문장별/범위 전체, 0 = 무한), 잠금 화면 정보는 `audio/mediaSession.js`. 저장소 영구 보호·사용량은 `data/storage.js`. 취약 부분(오류 단어) 선별은 `learning/weakSpots.js`, 화면은 `ui/screens/weakStudy.js`.
- 패키지 평가·복습(학습 모드 평가·복습 탭): 화면 `ui/screens/pkgEval.js`, 계산 `learning/packageStats.js`, 복습 일정·묶음 암송률은 `learning/packageReview.js`(이력만으로 계산, 저장값 없음). 묶음 하나 평가 = 범위 `grp:<첫 문장 ID>`(`smallGroupScopes`, 주소 `#/pkg/:id/eval/:kind/g/:sid`). 평가 단위 묶음은 `evalGroups`(자동 생성 `planAuto`와 같은 묶음) → 가상 단계 `step.groups` → `EvalSession`·`buildHistoryRecords`가 묶음별로 처리. 평가는 단위를 마칠 때마다 저장하고(`mountEval` `onUnitDone`, `result_json.eval_units`가 저장 수보다 크면 미완료) `#/pkg/:id/eval/:kind/c/:evalId`로 이어 한다. 평가 이력은 content_id null + `package_id`·`eval_id`·`eval_kind`(패키지 삭제·내보내기·가져오기 검사도 이 이력을 포함). 이력 전체를 읽는 요약(홈 목록 암송률·복습 표시·홈 복습 카드)은 화면을 그린 뒤 채운다(PRF-001).
- 첫 실행 안내는 `ui/components/tutorial.js` 화면별 코치 마크(`TOURS` 홈·뷰어·학습 모드, 설정 `help.tour.<id>`, 홈을 본 뒤에 다른 화면 안내, 설정 › 도움말에서 다시 보기). 단계 음성 안내(`learning.voiceGuide`)·끊어 읽기 해석의 한국어 음성은 `audio/tts/korean.js`(브라우저 ko 음성, 없으면 안내 생략), 의미 단위 끊기는 `learning/chunks.js`(절 단위 4~12단어, 긴 절은 접속사 > 술어 시작(`pos.js` 태그) > 전치사 순으로 둘로, 쉼표 목록·붙은 낱말은 안 끊음 — 바꾸면 `tests/autoBuild.test.js` 사례 확인). 성장 탭(경험치·레벨·퀘스트·배지)은 `learning/growth.js` 순수 계산(저장값 없음).
- 매일 학습 알림(STA-014)은 `learning/reminder.js`(조건 `reminderDue`, 앱이 열린 동안 타이머, 켤 때 권한·주기적 동기화 등록, 문구는 main.js `setReminderText`) + `sw.js` `periodicsync`(classic이라 같은 규칙을 다시 씀 — 규칙을 바꾸면 둘 다, `tests/reminder.test.js`). 서비스 워커는 앱 DB가 없으면 만들지 않는다(`openAppDb`). 헤드리스 시험은 `channel: 'chromium'`이어야 알림 권한이 보인다.
- 시작 후 미리 준비(PRF-006): `main.js` `warmUp`(첫 화면 뒤 idle) → `words` `warmDictionary` → `audio` `warmAudio`(음성 목록·고른 기기 내 TTS 적재+시험 합성·고른 기기 내 인식 모델, 순서대로). 처음 쓸 때 오래 걸리는 것을 새로 만들면 여기에 넣는다.
- 첫 사용: 홈 빈 화면의 샘플 체험·"바로 학습 시작"은 `ui/components/quickStart.js`(기본 과정 자동 생성). 오류 문구는 `feedback.js` `errMsg`(코드는 작게), 결과 축하는 `cheer`·`celebrate`. ui에서 `el.replaceChildren(...)` 금지(null이 글자로 찍힘) — dom.js `replaceChildren(el, ...)`.
- 숙련도·통계: 규칙은 `learning/mastery.js`·`stats.js`(순수 함수, 연속 학습일 `studyStreak` — 홈 오늘 카드·하루 목표 `learning.dailyGoalMin`), 저장은 `review.js`. 문장 재학습 진행 화면 `ui/screens/review.js`(`#/review/study`)는 취약 부분 재학습이 쓴다. 문장·단어 숙련도와 일별 요약(`stat_daily`)은 `addHistory`·`recordWordResults`와 같은 트랜잭션에서 갱신하므로 학습 결과는 반드시 이 둘로 저장한다. 통계 화면은 `stat_daily`만 집계하고, `_built` 행이 없으면 원자료로 `rebuildDaily()`.
- 음성 인식은 `STTProvider`(live: Web Speech / file: 기기 내 모델) 어댑터로만 쓴다. Android에서 live 인식 중에는 녹음기를 열지 않는다(`liveSttBlocksRecording` → `createTimerRecorder`, 마이크를 같이 잡으면 인식기에 무음). 기기 내 인식은 `stt/device.js`(녹음 → `decodeTo16k` 16kHz 모노 → `speechSegments`(앞뒤 무음 제거·1초 넘는 쉼 분할·12초 넘는 구간은 가장 조용한 곳에서 나눔, 짧은 쉼 분할은 WER을 올려 쓰지 않음, Moonshine은 앞 무음이 길면 빈 결과) → `sttWorker.js` 모듈 워커, Moonshine tiny/base 중 catalog `rank` 큰 것 + vendor onnxruntime-web, `stt/engine/`의 디코딩·토크나이저, 원문 참고 인식 = 단어 단위: 새 단어마다 `seq2seq.js`가 들은 단어 전체와 원문 다음 단어들(`bias.js` 위치 추적 `nextWords`, 단어 → 토큰 `tokenizer.js` `createWordEncoder`)의 로그 확률을 비교해 원문 쪽에 가산점(`recognize(blob, { reference })`, 설정 `learning.sttReference`). 토큰 조각 가산은 없는 단어를 만들어 쓰지 않는다). 구간 잇기 `joinSegments`는 다음 구간 앞쪽(4번째 단어 이내)의 겹침만 자른다 — 가운데의 같은 구절을 자르면 문장이 통째로 빠진다(실측). 반복 환각은 `loopCut`·`removeRepeats`. 말하기 비교는 동음어 동치(`compare.js` `HOMOPHONES`, 쓰기는 구별). 평가 시도는 단계 완료 시 이력과 한 트랜잭션(`addHistory(records, attempts)`)으로 저장한다.
- 외부 API 호출(사전·번역)은 `data/apiUsage.js`로 월 사용량을 더하고(설정 사전 그룹에 `ui/components/logSettings.js`로 표시), 외부 호출·오류·주요 작업은 `data/log.js` `log(level, category, message, meta)`로 남긴다(메타에 녹음·원문 금지, sanitize가 비밀 이름 제거·자르기·가림). `api_usage`·`logs`는 기기별 저장소(백업 제외). 이전 이력의 발음 점수(`pron_scores_json`)는 읽기만 한다.
- 오픈 소스 고지(SRS-MNT-005): vendor 구성 요소를 추가·갱신하면 `ui/screens/licenses.js` `THIRD_PARTY`와 `vendor/<폴더>/VERSION.txt`를 함께 고친다(`tests/licenses.test.js`가 폴더·버전·라이선스 파일 누락을 잡는다). 음성 모델은 카탈로그에서 자동 표시.
- 공개 함수에는 JSDoc을 단다. 주요 알고리즘에는 처리 로직 주석을 단다(SRS-MNT-002).

## 명령
- 개발 서버: `npm start` (http://localhost:5173, 의존성 없음)
- 단위 시험: `npm test` (node:test)
- 배포 묶음: `npm run site` → `_site/`(`tools/build-site.mjs`, 앱 파일만 복사·크기·절대 경로 검사). GitHub Pages는 `.github/workflows/pages.yml`(main push → 시험 → 배포 → HTTPS 확인), 저장소 설정 Pages 소스를 "GitHub Actions"로 한 번 지정해야 한다.
- 스모크 시험: `npm run smoke -- <스크린샷 폴더>` (전역 Playwright·Chromium 사용, 가짜 브라우저 TTS·가짜 음성 인식 주입, Chromium 가짜 마이크 장치, 시험 파일은 `tests/helpers/fixtures.js`로 생성. 기기 내 TTS·STT는 실제 Piper·Moonshine 모델: 처음 한 번 Hugging Face에서 `.cache/piper/`로 받아 두고 이후 HF 요청은 그 파일로 응답. 실패 시 fail.png. 접근성 점검 결과는 `<폴더>/a11y.txt`, 글자 배치 점검(`tools/layoutCheck.js`: 넘침·꺾인 버튼 글자·끝 한두 글자 줄바꿈, 보고만)은 `<폴더>/layout.txt`, 성능 참고값은 콘솔 출력 → `docs/perf.md`)
- SRS 재생성: `node docs/srs_src/build_srs.js` (`docx` npm 패키지). 렌더 확인은 LibreOffice → PDF → `pdftoppm`.

## 문서
- SSRS 원문: `docs/ssrs/SSRS_v1.1.txt`(수정 금지, 필요한 ID만 grep). 추적용 ID 목록: `docs/srs_src/ssrs_ids.txt`.
- SRS: `docs/SRS_영어발음암송학습웹앱_v1.46.docx`는 생성 산출물이므로 직접 편집 금지. 원본은 `docs/srs_src/reqs_1~4.txt`(DSL)와 `build_srs.js`(1~3장·5장 이후 표·부록).
  - DSL 한 줄: `ID | 명칭 | 상세 | 합격기준(①②…) | 검증(T/A/I/D) | 상위 SSRS ID(쉼표) | [우선순위]`. 절 헤더는 `## 4.x 제목 (SRS-XXX)`, `@ 우선순위`는 기본 우선순위. 본문에 `|` 사용 금지.
  - 빌드 시 ID 중복, 상위 ID 존재, SSRS 전 항목 추적을 검증한다(실패 시 빌드 중단).
- UI 시안: claude.ai 디자인 캔버스 https://claude.ai/artifact/E45aToYNUuV65nnXkkDNeg (저장소 밖. 화면을 추가·변경하면 함께 갱신).

## 작업 규칙
- 요구사항을 바꾸면 DSL과 build_srs.js의 관련 표(3.1 DEC, 3.3 파라미터, 5장 데이터 사전, 부록 A/B)를 함께 고치고 재생성한다. 개정 이력 행을 추가하고, 필요하면 버전을 올린다(파일명·헤더·표지).
- 모든 SRS 요구사항은 정량적 합격 기준을 가진다. 시험 ID는 `TC-` + SRS ID 접미사.
- SSRS 요구사항을 빠뜨리거나 약화하지 않는다. 플랫폼 제약 때문에 불가피하면 대체 충족 방식을 SRS에 명시한다.
- 성능 기준은 기준 Android 기기(Android 13, RAM 6GB, Snapdragon 7 Gen 1급)로 판단한다.
- 작업 순서는 handoff.md의 순서대로 스스로 정해 진행한다. 순서·우선순위를 사용자에게 묻지 않는다(확정된 결정을 바꾸는 경우만 확인).
- 문서와 커뮤니케이션은 한국어로 한다. 개발 브랜치: `ccr-b454a061-g3qr8n`.
- 배포: 작업을 마치고 시험(`npm test`·스모크)이 통과하면 묻지 않고 개발 브랜치를 push한 뒤 `main`에도 push해 배포하고, Actions 결과(build·deploy 성공)를 확인한다(사용자 지시).
- 버전(SRS-MNT-006): 배포마다 `src/data/version.js` `APP_VERSION`·`package.json`·`CHANGELOG.md` 맨 위 항목을 함께 올린다(기능 = 0.x.0, 수정 = 0.x.y, `tests/version.test.js`가 일치 확인). 첫 화면에 표시되고, `main.js` `checkForUpdate`가 `version.json`(배포 묶음·개발 서버가 생성, SW 캐시 제외)과 다르면 캐시를 비우고 다시 불러온다.
