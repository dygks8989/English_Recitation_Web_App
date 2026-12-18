// SRS 문서 생성 스크립트: reqs_*.txt(요구사항 DSL)와 ssrs_ids.txt(상위 SSRS 목록)를 읽어 DOCX를 만든다.
// 실행: node docs/srs_src/build_srs.js
const fs = require('fs');
const path = require('path');
const {
  Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, WidthType, ShadingType,
  AlignmentType, HeadingLevel, PageOrientation, Header, Footer, PageNumber, TableOfContents,
  BorderStyle, LevelFormat, PageBreak, VerticalAlign,
} = require('docx');

const SRC = __dirname;
const OUT = path.join(SRC, '..', 'SRS_영어발음암송학습웹앱_v1.47.docx');
const FONT = '맑은 고딕';
const DOC_TITLE = '영어 발음·암송 학습 웹 애플리케이션';

// ---------- 데이터 로드 ----------
const ssrs = [];
for (const line of fs.readFileSync(path.join(SRC, 'ssrs_ids.txt'), 'utf8').split('\n')) {
  const t = line.trim();
  if (!t) continue;
  const i = t.indexOf(' ');
  ssrs.push({ id: t.slice(0, i), name: t.slice(i + 1) });
}
const ssrsMap = new Map(ssrs.map((s) => [s.id, s]));

const sections = [];
let cur = null;
let prio = '필수';
for (const f of ['reqs_1.txt', 'reqs_2.txt', 'reqs_3.txt', 'reqs_4.txt']) {
  for (const raw of fs.readFileSync(path.join(SRC, f), 'utf8').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('## ')) { cur = { title: line.slice(3), reqs: [] }; sections.push(cur); continue; }
    if (line.startsWith('@ ')) { prio = line.slice(2).trim(); continue; }
    const p = line.split(' | ');
    if (p.length < 6 || p.length > 7) throw new Error('형식 오류: ' + line.slice(0, 60));
    cur.reqs.push({
      id: p[0].trim(), name: p[1].trim(), detail: p[2].trim(), acc: p[3].trim(), method: p[4].trim(),
      traces: p[5].split(',').map((s) => s.trim()), prio: (p[6] || prio).trim(),
    });
  }
}
const allReqs = sections.flatMap((s) => s.reqs);

// 검증: ID 중복, 추적 대상 존재, SSRS 전 항목 커버리지
const seen = new Set();
for (const r of allReqs) {
  if (seen.has(r.id)) throw new Error('중복 ID ' + r.id);
  seen.add(r.id);
  for (const t of r.traces) if (!ssrsMap.has(t)) throw new Error(`${r.id}: 알 수 없는 추적 ID ${t}`);
  if (!['필수', '중요', '확장'].includes(r.prio)) throw new Error(`${r.id}: 우선순위 오류 ${r.prio}`);
}
const ssrsToSrs = new Map(ssrs.map((s) => [s.id, []]));
for (const r of allReqs) for (const t of r.traces) ssrsToSrs.get(t).push(r.id);
const uncovered = ssrs.filter((s) => ssrsToSrs.get(s.id).length === 0);
if (uncovered.length) throw new Error('미추적 SSRS: ' + uncovered.map((s) => s.id).join(', '));
console.log(`SRS 요구사항 ${allReqs.length}개, SSRS 항목 ${ssrs.length}개 전부 추적됨`);

const tcId = (id) => id.replace(/^SRS-/, 'TC-');

// ---------- 서식 헬퍼 ----------
const BORDER = { style: BorderStyle.SINGLE, size: 4, color: 'A6A6A6' };
const BORDERS = { top: BORDER, bottom: BORDER, left: BORDER, right: BORDER };
const HEAD_FILL = 'D9E2F3';
const SUB_FILL = 'F2F2F2';

function run(text, o = {}) {
  return new TextRun({ text, font: FONT, size: o.size || 20, bold: o.bold, italics: o.italics, color: o.color });
}
function para(text, o = {}) {
  const runs = Array.isArray(text) ? text : [run(text, o)];
  return new Paragraph({
    children: runs, alignment: o.align, spacing: { before: o.before ?? 0, after: o.after ?? 120, line: o.line ?? 300 },
    indent: o.indent, keepNext: o.keepNext,
  });
}
function bullet(text, level = 0) {
  return new Paragraph({ children: [run(text)], numbering: { reference: 'bullets', level }, spacing: { after: 60, line: 300 } });
}
function h(level, text) {
  const lv = { 1: HeadingLevel.HEADING_1, 2: HeadingLevel.HEADING_2, 3: HeadingLevel.HEADING_3 }[level];
  return new Paragraph({ heading: lv, children: [new TextRun({ text, font: FONT })] });
}
function cell(content, width, o = {}) {
  const size = o.size || 18;
  let children;
  if (Array.isArray(content)) {
    children = content.map((t) => new Paragraph({ children: [run(t, { size, bold: o.bold })], alignment: o.align, spacing: { after: 30, line: 260 } }));
  } else {
    children = [new Paragraph({ children: [run(String(content), { size, bold: o.bold })], alignment: o.align, spacing: { after: 0, line: 260 } })];
  }
  return new TableCell({
    children, width: { size: width, type: WidthType.DXA }, borders: BORDERS,
    shading: o.fill ? { fill: o.fill, type: ShadingType.CLEAR, color: 'auto' } : undefined,
    margins: { top: 50, bottom: 50, left: 80, right: 80 }, verticalAlign: o.vAlign || VerticalAlign.TOP,
    columnSpan: o.span,
  });
}
// 일반 표: headers, rows(문자열 또는 문자열 배열), widths
function table(headers, rows, widths, o = {}) {
  const total = widths.reduce((a, b) => a + b, 0);
  const size = o.size || 18;
  const head = new TableRow({
    tableHeader: true, cantSplit: true,
    children: headers.map((t, i) => cell(t, widths[i], { bold: true, fill: HEAD_FILL, align: AlignmentType.CENTER, size, vAlign: VerticalAlign.CENTER })),
  });
  const body = rows.map((r) => new TableRow({
    cantSplit: o.cantSplit !== false,
    children: r.map((t, i) => cell(t, widths[i], { size, align: (o.center || []).includes(i) ? AlignmentType.CENTER : undefined, fill: (o.firstColFill && i === 0) ? SUB_FILL : undefined })),
  }));
  return new Table({ width: { size: total, type: WidthType.DXA }, columnWidths: widths, rows: [head, ...body] });
}
const splitCircled = (s) => s.split(/(?=[①②③④⑤⑥⑦⑧⑨⑩])/).map((x) => x.trim()).filter(Boolean);
const gap = () => para('', { after: 60 });

// ---------- 페이지 설정 ----------
const MARGIN = { top: 1134, bottom: 1134, left: 1134, right: 1134, header: 567, footer: 567 };
const PORTRAIT_W = 11906 - 2 * 1134; // 9638
const LANDSCAPE_W = 16838 - 2 * 1134; // 14570

function headerFooter() {
  return {
    headers: { default: new Header({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [run(`${DOC_TITLE} 소프트웨어 요구사항 명세서(SRS) v1.47`, { size: 16, color: '7F7F7F' })] })] }) },
    footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ children: ['- ', PageNumber.CURRENT, ' -'], font: FONT, size: 18 })] })] }) },
  };
}

// ---------- 1부: 표지·개요 ----------
const front = [];
front.push(para('', { after: 2400 }));
front.push(para(DOC_TITLE, { size: 40, bold: true, align: AlignmentType.CENTER, after: 240 }));
front.push(para('소프트웨어 요구사항 명세서', { size: 48, bold: true, align: AlignmentType.CENTER, after: 120 }));
front.push(para('(Software Requirements Specification, SRS)', { size: 24, align: AlignmentType.CENTER, after: 1600 }));
front.push(table(['항목', '내용'], [
  ['문서 버전', '1.47'],
  ['작성일', '2026-12-07'],
  ['상위 문서', '시스템 요구사항 명세서(SSRS) v1.1'],
  ['문서 목적', 'SSRS 요구사항의 소프트웨어 수준 구체화, 정량적 합격 기준 정의 및 시험평가 기준 수립'],
  ['대상 시스템', '영어 문장 발음 및 암송 학습 웹 애플리케이션'],
], [2400, 5400], { firstColFill: true }));
front.push(new Paragraph({ children: [new PageBreak()] }));

front.push(para('개정 이력', { size: 28, bold: true, after: 120 }));
front.push(table(['버전', '일자', '변경 내용', '작성'], [
  ['1.0', '2026-12-07', 'SSRS v1.1 기반 최초 작성(SRS 요구사항, 정량 기준, 설계 확정 사항, 추적 매트릭스, 시험 기준표 포함)', '개발팀'],
  ['1.1', '2026-12-07', '실행 구조 변경: Node.js 로컬 백엔드·SQLite → 서버 없는 PWA·IndexedDB/OPFS, 모바일(Android) 우선, API 키 사용자 기기 저장(DEC-001/002/006 재확정). 관련 요구사항 수정 및 SRS-AUD-014, SRS-REL-007 추가, 모바일 기준으로 정량 기준 조정', '개발팀'],
  ['1.2', '2026-12-07', '콘텐츠 모델 개정: 콘텐츠 유형(암송/퀴즈), 단계 유형 9종, 단계 추가 순서·간편 순서 변경, 초안/완료 상태 도입(SRS-CNT-001/006~009/011~013 수정). 암송 콘텐츠 학습·편집 모드 선택, 학습 모드 콘텐츠 선택, 퀴즈 문항 유형 6종·자동 생성·직접 제작·풀이(SRS-CNT-014~019), 자동 저장(SRS-REL-008), 메인 테마 색(SRS-USA-006), 다크 모드(SRS-USA-007) 추가. 설정 화면 그룹에 화면 그룹 추가(SRS-SYS-010)', '개발팀'],
  ['1.3', '2026-12-07', '퀴즈 문항 유형에 다음 문장 잇기(쓰기·말하기 응답) 추가(SRS-CNT-016~018). 빈칸 형태(한 단어·연속 구간·분산·혼합) 정의 및 분산 복수 빈칸 직접 지정(SRS-BLK-002~004). 드래그로 숙어·구 검색, 숙어 표시 및 비숙어 직역 표시(SRS-DIC-008)', '개발팀'],
  ['1.4', '2026-12-09', '사전 공급자 확정: 기기 내장 영한 사전(오프라인)을 기본으로 하고 외부 사전 API·번역 어댑터로 보강(DEC-002, SRS-ITF-012 수정). 사전 결과 캐시 엔터티(DictCache) 추가. WordQuizResult에 세션·형식·정답 인정·재출제 회차 속성 추가', '개발팀'],
  ['1.5', '2026-12-09', '무료 원칙 확정: 사용자 비용이 발생하는 유료 API 미사용. TTS·STT는 브라우저 내장 기능 기본 + 무료 기기 내 음성 모델 선택 다운로드(오프라인), 발음 평가는 무료 등급 온라인 API(본인 무료 키, 한도 초과 시 차단·과금 없음)로 한정(DEC-002~005·012, SRS-ITF-001/004/005/006/007/009/015 수정, SRS-ITF-016 추가, SRS-MP3-001/006·SPK-010·MNT-003·SEC-001/003/007·SYS-001/010·AUD-014 수정). VoiceModel·StatDaily 엔터티 추가. 백업 구성에서 기기 내 음성 모델 제외, 복원 시 데이터 보존 방식(단일 트랜잭션 교체 + 덮어쓰는 파일 스냅샷)·스키마 마이그레이션 명시(SRS-DAT-011, SRS-REL-005)', '개발팀'],
  ['1.6', '2026-12-09', '오픈 소스 고지 요구사항 추가(SRS-MNT-005: 제3자 라이브러리·사전 데이터·음성 모델의 라이선스·출처·원본 위치 고지, 라이선스 전문 열람, GPL·LGPL 소스 위치·LAME 링크). 사용자 데이터 삭제 시 숙련도·복습 일정·일별 통계를 남은 기록으로 다시 계산하도록 명확화(SRS-SEC-009)', '개발팀'],
  ['1.7', '2026-12-09', 'MP3 생성 시 예상 소요 시간(시작 전)과 남은 시간·전체 진행률(생성 중) 표시 추가, 100문장 30초 기준은 음성 생성 완료 후 병합 시간임을 합격 기준에 명시(SRS-MP3-003 ②~④)', '개발팀'],
  ['1.8', '2026-12-10', '뷰어 문장 선택 개편: 탭으로 추가·해제(점선 밑줄), 액션 시트 대신 아이콘 선택 도구 막대(VWR-005~007). 문장 번역 추가(VWR-011). 번역 어댑터 확정: 브라우저 내장 번역기 → 무료 온라인 번역(MyMemory, 동의 후, 하루 5,000자) → 숙어 반영 직역(DIC-008, ITF-012/015). 번역 타임아웃·한도 파라미터(P-17, P-32)'],
  ['1.9', '2026-12-10', '사용자 사전 추가(DIC-009): 단어·구 뜻을 직접 정하고 카테고리별로 적용, 검색 결과·직역·문장 번역에 우선 표시. 패키지 카테고리 추가(PKG-015): 학문·종교·직무 기본 카테고리 + 사용자 정의, 복수 지정, 서재 필터·내보내기 연동(PKG-004/006/009 분류 → 카테고리). 엔터티 Category·UserDictEntry 추가, Package.categories 추가', '개발팀'],
  ['1.15', '2026-12-10', '기기 뒤로 가기로 시트·대화상자·선택 닫기(SYS-006), 장·절 단계별 글자 크기·문장 앞 들여쓰기(TXT-009), 목차 이동 시 제목을 맨 위로·페이지 모드 장·절 새 쪽(VWR-004), 선택 복사(VWR-005), 읽는 문장 글자 파랑 표시(AUD-012), 브라우저 TTS 간격 보정(AUD-003), 자동 진행 기본 꺼짐(LRN-007), 구 선택 최대 20단어(DIC-001/008), 문장 번역에 내 사전 미표시(DIC-009), 쓰기 암송 단서는 조건을 켤 때만·단어 맞춤 대조(WRT-001). 데이터 사전 Sentence.indent 추가', '개발팀'],
  ['1.16', '2026-12-10', '음성 목록을 공급자·억양 구분 없이 영어 음성 전체로(이름·성별·억양 나라·오프라인 여부 표시, 목록 변경 시 다시 표시, VCE-001~004), 미리 듣기 1회 누름 = 1회 재생·다시 누르면 정지(VCE-005), 호주 억양은 OS 음성으로 대체 충족(VCE-003), 기기 내 음성에 Kokoro-82M 다중 목소리 모델 추가·교차 출처 격리 시 멀티스레드 합성(ITF-016, DEC-003), 설정 음성 그룹 항목 정리(SYS-010). 학습 모드에 평가 탭(전체 쓰기·말하기 암송 평가, 지난 평가, STA-009)·복습 탭(자주 틀리는 문장 보기·듣기·말하기·쓰기, STA-011) 추가, 패키지 학습 시간·쓰기/말하기 암송률(STA-010), CNT-015 탭 구성. 데이터 사전 LearningHistory.package_id·eval_id·eval_kind(DB v13 package_id 색인)', '개발팀'],
  ['1.17', '2026-12-10', '번역 어댑터에 본인 무료 키 공급자(Microsoft Azure AI Translator F0, 월 200만 자) 추가: 브라우저 내장 번역기 → 본인 키 번역 → 키 없는 무료 번역 → 직역 순, 키 오류·한도 시 다음 공급자로(ITF-012), 월 사용량·한도(ITF-015, P-32), 무료 원칙 범위에 선택 번역 포함(DEC-002)', '개발팀'],
  ['1.18', '2026-12-10', '음성 합성 대기 표시 추가(VCE-007): 기기 내 음성 합성이 0.3초 넘게 걸리면 단계·진행률(%)을 화면 위쪽에 표시', '개발팀'],
  ['1.19', '2026-12-10', '쪽 넘김 효과를 종이 모서리가 말려 올라가는 모습으로 변경, 짧은 끌기는 원래 쪽으로 되돌림(VWR-001). 문장 선택 막대에 메모 버튼을 두고 콘텐츠에 추가는 더보기로 이동(VWR-005)', '개발팀'],
  ['1.20', '2026-12-10', '기기 내 음성에서 Kokoro-82M 제외(사용자 평가: 브라우저 음성보다 부자연스러움), 지원을 끝낸 모델은 앱 시작 때 자동 삭제·음성 선택은 브라우저 음성으로 복귀(ITF-016, DEC-003)', '개발팀'],
  ['1.21', '2026-12-10', 'Android에서 브라우저 음성 인식 중에는 녹음하지 않음(Android 마이크 동시 사용 시 인식기에 무음 → 인식 실패 해결), 녹음 미저장·기기 내 인식 대안 안내(ITF-006)', '개발팀'],
  ['1.22', '2026-12-10', '앱 버전 관리·첫 화면 표시·새 버전 자동 반영(MNT-006 신설), 녹음 종료 시 마이크 해제·내 녹음 재생/정지 토글(SPK-012), 인식 실패 시 인식 방식·원인 표시', '개발팀'],
  ['1.23', '2026-12-10', '말하기 동음어·약어 동치(SPK-005), 기기 내 인식 무음 구간 처리·정확한 모델 우선·원음 녹음·녹음 시작 대기(ITF-006), Moonshine base 인식 모델 추가', '개발팀'],
  ['1.24', '2026-12-10', '기기 내 인식의 원문 참고 인식(문맥 바이어스, 가산점 4) 추가(ITF-006 ⑤), 설정 learning.sttReference', '개발팀'],
  ['1.28', '2026-12-11', '구 선택(드래그) 최대 단어 수 20 → 50(DIC-001/008)', '개발팀'],
  ['1.29', '2026-12-11', '사전 대소문자 구분(DIC-002 ③), 페이지 모드 고정 종이 틀·1단계 장·절만 새 쪽·단어 끌기 중 쪽 유지(VWR-001)', '개발팀'],
  ['1.30', '2026-12-11', '스크롤 모드 1단계 장·절 단위 넘김(VWR-001)', '개발팀'],
  ['1.31', '2026-12-11', '암송 콘텐츠 자동 생성(SRS-CNT-020) 추가. 단계 조건에 단위 반복·마지막 회차 원문 숨김·해석 보기(버튼으로 켤 때만 표시)·먼저 듣기·자동 1회 재생·미달 시 넘어가기 추가(CNT-009, LRN-007), 콘텐츠당 단계 100개(CNT-006, P-12), 묶음 암송 녹음 시간 연장(SPK-002), 자동 생성 한도(P-34), 패키지 평가 단위를 한 문장씩·작은 묶음씩·큰 묶음씩으로(STA-009), 학습 화면 원문 표시(문장별 = 한 문장, 묶음 = 작은 글씨·읽는 문장 강조·따라 스크롤, LRN-001), 단계 안내·회차 표시, 따라 읽기 녹음 제외(LRN-002, CNT-009), 자동 생성 따라 읽기 2회 모두 원문 표시·큰 묶음 골라 만들기(CNT-020), 문장 번역에 내 사전 뜻 우선 적용(DIC-009), 원문 참고 인식 가산점 상향·합격 기준 조정·앞으로만 이어 가기·음성 끝 이후 원문 생성 금지, 내장 인식 누적 결과 중복 제거(ITF-006), 평가 결과 "다시" = 재평가·틀린 부분 연습 제거(WRT-007), 원문 참고 가산점 8·구간 이음 겹침 제거·위치 추적(확실한 단서로만 이동), 패키지 평가 단위별 중간 저장·이어 하기·처음부터·지난 결과 틀린 곳 표시(STA-009), 원문 참고 인식을 단어 단위 비교로(들은 단어 전체와 원문 단어 전체, 없는 단어 생성 방지, ITF-006), 재평가(통과 후·패키지 평가의 "다시") 결과로 숙련도 판정(STA-003)', '개발팀'],
  ['1.34', '2026-12-12', '파일 저장을 브라우저 다운로드 한 가지로 단순화(사용자 결정): 백업·MP3·패키지 저장 대화상자에서 공유 시트·저장 위치 선택 제외(REL-004, MP3-004)', '개발팀'],
  ['1.35', '2026-12-13', '복습을 패키지 단위로 변경(사용자 결정): 하단 복습 탭·문장별 복습일 목록 제거(SYS-006), 암송률 80% 이상 패키지의 복습 일정(처음 30일 7일 간격, 그 뒤 30일, 설정 변경 가능)과 라이브러리 "마지막 학습 n일 전"·"복습 필요" 표시(STA-006, P-27, DEC-011), 패키지 복습 탭에 복습 일정·암송률 낮은 작은 묶음 평가·취약 문장 표시(STA-011, STA-005), 설정에 복습 그룹·음량·음소거(SYS-010)'],
  ['1.36', '2026-12-16', '사용자 요구 일괄 반영: 하단 탭을 라이브러리·단어장·하이라이트·성장·설정으로(SYS-006), 하이라이트 탭(VWR-014), 성장 탭(경험치·레벨·퀘스트·배지, STA-013), 책갈피·독해율·완독 횟수(VWR-013), 문장 번역 저장·내 번역(VWR-011), 번역본·전체 복사·번역율(VWR-015), 패키지 암송률 쓰기:말하기 1:2 가중(STA-010, STA-006, DEC-011), 읽은 시간을 학습 시간에 포함(STA-012, STA-007), 요약정리(PKG-016), 전체 본문 검색(PKG-017), 내 사전 여러 품사·뜻·단어장 안으로 이동(DIC-009), 구조 편집 새 문단 시작(TXT-016), 대기 남은 시간 표시(VCE-007), 자동 생성 단계 순서 변경(끊어 읽기 해석, 묶음마다 쓰기, 단계 수 4+8n, 작은 묶음 최대 12개, CNT-020, P-34), 단계 조건 17종(끊어 읽기 해석·먼저 보며 듣기, CNT-009), 단계 음성 안내(LRN-011), 뜻 서술형 채점(품사 일치+유사도 90%)·패키지 본문 단어 출제(CNT-016), 첫 실행 튜토리얼(USA-008), 기기 내 인식 구간 이음 규칙 보완(ITF-006 ⑥), 데이터 사전 SentenceTranslation·ReadingState·PackageSummary(DB v14), 설정 그룹 도움말(SYS-010)', '개발팀'],
  ['1.37', '2026-12-16', '사용자 요구 반영: 암송률을 말하기 기준으로(말하기 평가가 없으면 쓰기 × 80%, STA-006/010/011, DEC-011), 자동 생성 순서를 작은 묶음마다 문장 순환(듣기 → 끊어 읽기 해석 → 따라 말하기 → 쓰기 → 말하기를 한 문장씩) 뒤 작은 묶음 듣기·쓰기·말하기, 끝에 큰 묶음 듣기·쓰기·말하기로(단계 수 3 + 8n, CNT-020·P-34), 끊어 읽기를 절 단위(4~12단어)로(CNT-009), 튜토리얼을 화면별 코치 마크로(USA-008), 목차 책갈피 표시(VWR-013).'],
  ['1.47', '2026-12-18', '사용자 요구 반영: 사용자가 정하는 뜻을 내 사전 한 곳으로 통합(단어장 탭 = 즐겨찾기·내 사전, 사전 창 "뜻 추가"는 내 사전 등록 하나로), 항목별 "문장 번역에 적용"(기본 켬)과 카테고리 우선순위 명시(DIC-009), 즐겨찾기 단어 학습에 내 사전 뜻 포함(WBK-003), UserDictEntry.translate 추가.'],
  ['1.46', '2026-12-18', '사용자 요구 반영: 단어장 탭의 두 화면 이름을 "내 단어"(즐겨찾기 단어)·"용어집"(사용자 정의 실무·전문 용어, 이전 "내 사전")으로 바꾸고 같은 구성(검색·필터 칩·개수·정렬·카드 목록·추가 버튼)으로 통일, 내 단어에 "단어 추가"(사전 검색 후 담기) 추가(DIC-009, WBK-002).'],
  ['1.45', '2026-12-18', '사용자 요구 반영: 사전 결과에서 내 사전 등록 없이 단어장 뜻 추가·수정과 "내가 추가한 뜻" 표시, 단어장·내 사전 뜻 편집 화면 통일(WBK-003).'],
  ['1.44', '2026-12-17', '사용자 요구 반영: 요약정리를 읽기 창(뷰어 그대로)과 요약 창으로 나눈 멀티뷰, 경계 끌어 크기 조절(PKG-016).'],
  ['1.43', '2026-12-17', '사용자 요구 반영: 패키지 읽기로 뷰어를 열면 책갈피 위치로 바로 이동(VWR-013).'],
  ['1.42', '2026-12-17', '사용자 요구 반영: 교재형 DOCX·PDF 장·소제목 인식 보강(Unit·Module·Lesson 단원, 질문형 계층 번호 소제목, PDF 소제목 줄 분리·글자 크기 단서, TXT-008), 매일 학습 알림(설정에서 켜고 끔, STA-014 신설).'],
  ['1.41', '2026-12-16', '사용자 요구 반영: 앱 시작 후 한가할 때 사전·음성 목록·기기 내 TTS·인식 모델을 미리 준비(PRF-006 신설).'],
  ['1.40', '2026-12-16', '사용자 요구 반영: 구조 편집의 본문 추가·문장 수정 입력에 문장부호 뒤 띄어쓰기 자동 보정(숫자·약어·말줄임·주소 예외, TXT-015).'],
  ['1.39', '2026-12-16', '실제 소설(구텐베르크 9권) 점검 반영: 줄표로 끝나는 줄 제외, Volume·Book·Act·Scene 패턴, 로마 숫자만 있는 장 줄, 마침표로 끝나는 장 제목 합치기, 이야기 모음의 제목 > Chapter, 편집 표시·짝 없는 괄호 제외, 기준 말뭉치 15종(TXT-007).'],
  ['1.38', '2026-12-16', '사용자 요구 반영: 제목·소제목 인식을 점수 방식으로(본문에 붙은 제목 줄 분리, 장 번호 줄 + 제목 줄 합치기, Chapter 없는 장, 대사·시·서명 제외, 기준 말뭉치 10종, TXT-007), 문장 순환의 따라 말하기 2회를 모두 원문 보며(CNT-020), 끊어 읽기 규칙 보강(술어 시작·쉼표 목록·붙은 낱말, CNT-009), 요약정리 원문을 뷰어와 같은 본문 + 단어 사전·문장 번역·넣기로(PKG-016).'],
  ['1.33', '2026-12-12', 'Android 백업·패키지 파일 저장·가져오기 보완(SEC-005): 내려받기 형식 application/octet-stream(Android가 .zip을 붙이던 문제), 확장자 꼬리 .zip·중복 번호 허용, Android 파일 선택 필터 제거', '개발팀'],
  ['1.32', '2026-12-12', '외부 발음 평가(Azure AI Speech)와 본인 키 번역(Azure AI Translator) 제거(DEC-002/005/012 개정, 사용자 결정: 무료 키 발급 부담). SSRS FR-113·IF-009/010은 기기 내 인식 기반 발음 점검(SPK-010, 원문 참고 인식 끔 = 엄격 판정)으로 대체 충족, 이전 버전 키·설정은 시작 시 삭제(ITF-009, SEC-001). 설정 그룹 API → 사전·번역(SYS-010), 통계 평균 발음 점수 → 연속 학습일·홈 오늘 목표(STA-007), 번역 공급자 순서 내장 → 키 없는 무료 → 직역(ITF-012/015), 파라미터 P-24·P-25·P-32 정리, 오류 코드 E-API-401 삭제', '개발팀'],
  ['1.27', '2026-12-11', '홈 패키지 목록의 쓰기·말하기 암송률을 가로 막대로 표시(STA-010 ④)', '개발팀'],
  ['1.26', '2026-12-11', '구조 편집에서 문단 삭제(문장은 휴지통, 빈 문단은 확인 없이, 실행 취소) 추가(TXT-012 ④)', '개발팀'],
  ['1.25', '2026-12-11', '구조 편집에서 본문 추가(문서 처음·끝·문장 뒤, 등록과 같은 구조화·장·절 자동 인식 선택, 실행 취소) 추가(TXT-015)', '개발팀'],
  ['1.14', '2026-12-10', '페이지 넘김 모드의 쪽 경계를 줄 단위로 정해 잘린 줄 제거, 책장 넘김 효과 추가(VWR-001)', '개발팀'],
  ['1.13', '2026-12-10', '장·절 자유 배치(임의 문장 앞·뒤 삽입, 선택 후 버튼·끌어 놓기 이동, 기울임 표시)와 문장 앞 간격(TXT-009), 문단 첫 줄 들여쓰기(VWR-010), 문장 하이라이트·메모 추가(VWR-012). 엔터티 SentenceNote 추가, Paragraph.cont·Sentence.gap_before 추가', '개발팀'],
  ['1.12', '2026-12-10', '구조 편집 선택 개선(떨어진 문장 선택 불가, 적용 후 자동 해제, 한 줄 아이콘 바: TXT-005), 뒤로 가기 기록 규칙(SYS-006)', '개발팀'],
  ['1.11', '2026-12-10', '사전 뜻 품질: 문맥 품사에 따른 뜻·표제어 선택, 메타 설명 정리, 고빈도어 대표 뜻(DIC-002, DIC-003)', '개발팀'],
  ['1.10', '2026-12-10', '페이지 넘김 모드에 이전·다음 쪽 버튼과 손가락·마우스 끌기 추가(VWR-001). 원형 복원 시 원래 형태가 표제어면 추측 원형보다 우선(DIC-002). 내장 사전에 없는 숙어·접속 표현 보충 목록(DIC-008)', '개발팀'],
], [1000, 1500, 5638, 1500], { center: [0, 1, 3] }));
front.push(gap());
front.push(para('목차', { size: 28, bold: true, after: 120 }));
front.push(new TableOfContents('목차', { hyperlink: true, headingStyleRange: '1-2' }));
front.push(para('※ 목차가 비어 보이면 Word에서 목차를 클릭한 후 [필드 업데이트]를 실행하십시오.', { size: 16, color: '7F7F7F' }));
front.push(new Paragraph({ children: [new PageBreak()] }));

// 1장
front.push(h(1, '1. 개요'));
front.push(h(2, '1.1 문서 목적'));
front.push(para('본 문서는 「영어 발음·암송 학습 웹 애플리케이션 시스템 요구사항 명세서(SSRS) v1.1」에 정의된 시스템 요구사항을 소프트웨어 수준에서 구체화한 소프트웨어 요구사항 명세서(SRS)이다. 본 문서의 목적은 다음과 같다.'));
for (const t of [
  'SSRS의 모든 요구사항(SYS, FR, NFR, DATA, IF, SEC, EX, CON, DEC, 데이터 구조 및 업무 흐름)을 누락 없이 만족하고 구체화한다.',
  '각 요구사항에 측정 가능한 정량적 기준과 합격 기준을 부여하여 시험평가가 SRS 요구사항 단위로 수행될 수 있도록 한다.',
  'SSRS 14장에서 상세 설계 단계로 유보된 설계 결정 사항(DEC-001~012)을 확정한다.',
  'SSRS → SRS → 시험 케이스로 이어지는 양방향 추적 관계를 정의한다.',
]) front.push(bullet(t));
front.push(h(2, '1.2 적용 범위'));
front.push(para('본 SRS는 SSRS 1.2절의 시스템 범위(문서 관리, 문서 열람, 음성 기능, 암송 학습, 암송 평가, 콘텐츠 관리, 단어 관리, 학습 관리) 전체에 적용된다. 각 기능의 개발 단계와 우선순위는 SSRS 12장을 따르며, 요구사항별 우선순위는 4장 표에 명시한다. SSRS 12장 8단계의 OCR 및 고급 발음 분석·통계는 본 버전 범위에서 제외하고(3.1절 DEC-008), 이미지 PDF 감지·안내만 구현한다. 시스템은 서버 없이 사용자 기기의 브라우저에서 동작하는 PWA로 구현하며, Android Chrome을 주 대상으로 하고 SSRS SYS-002·SYS-004에 따라 PC Chrome/Edge도 지원한다. iOS/iPadOS는 지원하지 않는다(3.1절 DEC-001).'));
front.push(h(2, '1.3 참조 문서'));
front.push(table(['구분', '문서명', '비고'], [
  ['상위 문서', '영어 발음·암송 학습 웹 애플리케이션 시스템 요구사항 명세서(SSRS) v1.1', '본 문서의 추적 기준'],
  ['후속 문서', '소프트웨어 설계서(SDD), 상세설계서', '설계 ID(DES-xxx) 부여'],
  ['후속 문서', '소프트웨어 시험 계획서·절차서·결과서', '시험 ID(TC-xxx)는 6.2절 기준표를 따름'],
  ['참고 표준', 'IEEE Std 830-1998 / ISO/IEC/IEEE 29148:2018', 'SRS 구성 참고'],
], [1400, 5638, 2600]));
front.push(h(2, '1.4 용어 및 약어'));
front.push(para('SSRS 1.3절의 용어 정의를 그대로 적용하며, 본 문서에서 추가로 사용하는 용어는 다음과 같다.'));
front.push(table(['용어', '정의'], [
  ['원문(Document)', '사용자가 등록한 최초의 영어 문서 (SSRS 정의 준용)'],
  ['문장(Sentence)', '학습 및 음성 처리의 기본 단위 (SSRS 정의 준용)'],
  ['학습 콘텐츠(Content)', '원문에서 선택한 문장들을 특정 학습 방식으로 구성한 자료 (SSRS 정의 준용)'],
  ['학습 패키지(Package)', '원문 하나와 해당 원문 기반 학습 콘텐츠를 묶은 단위 (SSRS 정의 준용)'],
  ['학습 단계(Step)', '암송 콘텐츠를 구성하는 순차 학습 단위. 단계 유형·대상 문장·조건을 가짐'],
  ['암송 콘텐츠', '학습 단계를 추가한 순서대로 진행하는 학습 콘텐츠 유형(SRS-CNT-006~009)'],
  ['퀴즈 콘텐츠', '자동 생성 또는 직접 제작한 문항(7종)으로 구성한 학습 콘텐츠 유형(SRS-CNT-016~019)'],
  ['단계 유형', '원문 표시 여부·재생·대기·녹음·평가 순서를 미리 정한 단계 템플릿 9종(SRS-CNT-008)'],
  ['초안 / 완료', '자동 저장되는 편집 중 콘텐츠(초안)와 "저장"으로 확정되어 학습 모드에 표시되는 콘텐츠(완료)'],
  ['TTS / STT', 'Text-to-Speech / Speech-to-Text (SSRS 정의 준용)'],
  ['발음 점검', '기기 내 음성 인식을 원문 참고 없이(엄격) 실행해 원문과 다르게 들린 단어를 표시하는 기능(외부 발음 평가 API는 사용하지 않음)'],
  ['일치율', '원문과 사용자 입력(쓰기) 또는 STT 결과(말하기)를 단어 단위로 비교한 텍스트 일치도(%). SRS-WRT-006에 정의. 발음 정확도와 구별됨'],
  ['숙련도', '문장·단어별 0~5 단계 학습 수준 지표. SRS-STA-003에 정의'],
  ['취약 문장', '반복적으로 일치율 기준에 미달한 문장. SRS-STA-005에 정의'],
  ['PWA', 'Progressive Web App. 정적 웹 파일로 제공되며 홈 화면 설치·오프라인 실행이 가능한 웹 애플리케이션'],
  ['앱 저장소', '앱 출처(origin) 전용 브라우저 저장소. 구조화 데이터는 IndexedDB, 파일(원본·음성·녹음)은 OPFS에 저장'],
  ['IndexedDB', '브라우저 내장 객체 저장소. 별도 설치·서버 없이 트랜잭션과 인덱스를 지원'],
  ['OPFS', 'Origin Private File System. 앱 출처 전용 브라우저 파일 저장소'],
  ['캐시 키', '동일 음성 판정을 위한 해시값. SHA-256(정규화 텍스트+공급자+음성+억양+속도+형식)'],
  ['공급자 / 어댑터', 'TTS·STT·사전·번역 기능을 제공하는 외부 서비스 / 이를 내부 표준 인터페이스에 맞춘 구현 모듈'],
  ['레이블(Label)', '단어를 목적별로 분류하기 위한 사용자 정의 분류값 (SSRS 정의 준용)'],
  ['95백분위', '동일 조건 반복 측정값을 오름차순 정렬했을 때 95% 위치의 값. 성능 기준 판정에 사용'],
  ['기준 환경', '성능·호환성 시험에 사용하는 표준 하드웨어·소프트웨어 환경. 2.5절에 정의'],
  ['기준 말뭉치/데이터셋', '정확도 기준 판정에 사용하는 정답 레이블이 부여된 시험 데이터. 부록 A에 정의'],
  ['.rpkg / .rbak', '패키지 내보내기 파일 / 전체 데이터 백업 파일 (ZIP 기반)'],
], [2400, 7238], { firstColFill: true }));
front.push(h(2, '1.5 문서 구성'));
for (const t of [
  '1장 개요, 2장 요구사항 작성 및 검증 기준, 3장 설계 확정 사항 및 공통 기준',
  '4장 상세 소프트웨어 요구사항(기능, 비기능, 데이터, 인터페이스, 보안, 예외, 업무 흐름) — 시험평가의 기준 항목',
  '5장 데이터 사전, 6장 요구사항 추적 매트릭스 및 시험 기준표, 7장 요구사항 통계',
  '부록 A 기준 시험 데이터셋, 부록 B 오류 코드 카탈로그',
]) front.push(bullet(t));

// 2장
front.push(h(1, '2. 요구사항 작성 및 검증 기준'));
front.push(h(2, '2.1 요구사항 식별자 체계'));
front.push(para('SRS 요구사항 ID는 "SRS-영역코드-일련번호(3자리)" 형식을 사용하며, 대응하는 시험 케이스 ID는 "TC-영역코드-일련번호"로 1:1 부여한다(예: SRS-DOC-001 → TC-DOC-001). 각 SRS 요구사항은 "상위 SSRS" 열에 근거가 되는 SSRS 요구사항 ID를 명시한다.'));
const areaRows = sections.map((s) => {
  const m = s.title.match(/^(\d+\.\d+)\s+(.+?)\s+\((SRS-[A-Z0-9]+)\)$/);
  const ids = s.reqs.map((r) => r.id);
  const parents = [...new Set(s.reqs.flatMap((r) => r.traces))];
  const famil = [...new Set(parents.map((p) => p.replace(/-\d+$/, '').replace(/^§.*/, 'SSRS 절')))].join(', ');
  return [m[3], m[2], `${ids[0].slice(-3)}~${ids[ids.length - 1].slice(-3)} (${ids.length}개)`, famil, m[1]];
});
front.push(table(['영역 코드', '영역명', '번호 범위(개수)', '주요 상위 SSRS 구분', '절'], areaRows, [1500, 3000, 1900, 2338, 900], { center: [2, 4] }));
front.push(h(2, '2.2 우선순위'));
front.push(table(['우선순위', '정의', 'SSRS 개발 단계'], [
  ['필수', '최초 릴리스에 반드시 포함되어야 하며 미충족 시 인수 불가', '1~4단계 및 시스템·비기능·데이터·보안 기본 요구'],
  ['중요', '최초 릴리스 포함을 원칙으로 하며, 외부 API 계약 등 사유로 지연 시 승인 필요', '5~6단계(말하기 암송·STT·발음 점검, 단어 기능)'],
  ['확장', '후속 릴리스 포함 가능. 단, 데이터 구조는 최초 릴리스부터 수용', '7단계(통계·취약 문장·복습)'],
], [1300, 5338, 3000], { center: [0] }));
front.push(h(2, '2.3 검증 방법'));
front.push(table(['코드', '검증 방법', '설명'], [
  ['T', '시험(Test)', '실제 시스템을 실행하여 기능 및 정량 기준 충족 여부를 측정·확인'],
  ['A', '분석(Analysis)', '계산 결과, 데이터 구조, 처리 로직, 정적 분석 결과를 분석'],
  ['I', '검사(Inspection)', '화면, 문서, 설정, DB 스키마 및 소스코드를 육안·도구로 확인'],
  ['D', '시연(Demonstration)', '사용자가 실제 기능을 실행하는 과정을 확인'],
], [900, 2200, 6538], { center: [0] }));
front.push(para('복수 방법이 표기된 경우(예: T/A) 모든 방법을 적용하여 검증한다.', { before: 80 }));
front.push(h(2, '2.4 합격 판정 원칙'));
for (const t of [
  '각 SRS 요구사항은 4장 표의 "합격 기준" 항목(①, ②, …)을 모두 충족한 경우에만 합격으로 판정한다. 하나라도 미충족이면 불합격이다.',
  '성능(시간) 기준은 별도 명시가 없는 한 2.5절 기준 환경에서 동일 조건 20회 이상 측정한 값의 95백분위로 판정한다. 외부 API 응답이 포함된 기준은 네트워크 정상(RTT 50ms 이하) 조건에서 측정한다.',
  '정확도 기준(%, F1)은 부록 A의 기준 데이터셋으로 산출하며, 데이터셋은 시험 착수 전 형상 관리하여 고정한다.',
  '"0건" 기준은 해당 시험 절차 전체 수행 중 한 번이라도 발생하면 불합격으로 판정한다.',
  '"필수" 요구사항은 전부 합격해야 하며, "중요"·"확장" 요구사항의 불합격 또는 미시험 항목은 승인된 처리 계획을 첨부해야 한다.',
]) front.push(bullet(t));
front.push(h(2, '2.5 기준 시험 환경'));
front.push(table(['구분', '기준'], [
  ['기준 Android 기기(주)', 'Android 13 이상, RAM 6GB, 중급 AP(Snapdragon 7 Gen 1 또는 동급), 여유 저장 공간 5GB 이상, 화면 폭 360~412dp (호환성 시험은 Android 10 기기 1종 포함)'],
  ['기준 PC(보조)', 'CPU 4코어 2.0GHz 이상(Intel Core i5 8세대 또는 동급), RAM 8GB, SSD, 1920×1080, Windows 11 및 macOS 14 (호환성 시험은 Windows 10, macOS 13 포함)'],
  ['실행 환경', 'HTTPS 정적 호스팅에 배포된 PWA를 각 기기에 설치한 상태(별도 서버·DB 설치 없음)'],
  ['브라우저', 'Android Chrome, PC Chrome, PC Edge 각 최신 안정 버전(N) 및 직전 주 버전(N-1)'],
  ['네트워크', '유선 또는 Wi-Fi 100Mbps 이상, 외부 API까지 RTT 50ms 이하(오프라인 시험 시 네트워크 차단)'],
  ['오디오', '내장 또는 USB 마이크, 주변 소음 40dB(A) 이하, 스피커 또는 헤드셋'],
  ['화면 폭 확인', '기준 Android 실기기 및 브라우저 개발자 도구 에뮬레이션(폭 360px, 768px, 1280px, 1920px)'],
], [1600, 8038], { firstColFill: true }));
front.push(h(2, '2.6 기준 시험 데이터셋'));
front.push(para('정확도·처리 시간 등 정량 기준의 판정에 사용하는 시험 데이터셋(DS-01~DS-10)은 부록 A에 정의한다. 4장에서 "기준 말뭉치" 또는 "표본"으로 언급된 데이터는 부록 A의 해당 데이터셋을 의미한다.'));

// 3장
front.push(h(1, '3. 설계 확정 사항 및 공통 기준'));
front.push(h(2, '3.1 설계 결정 확정 사항'));
front.push(para('SSRS 14장의 설계 검토 항목(DEC-001~012)을 다음과 같이 확정한다. 확정 내용은 괄호 안의 SRS 요구사항으로 구체화되어 시험 대상이 된다.'));
const decRows = [
  ['DEC-001', '실행 환경', '서버 없는 PWA. HTTPS 정적 호스팅으로 배포하고 모든 처리를 사용자 기기 브라우저에서 수행. Android Chrome 우선, PC Chrome/Edge 지원, iOS 미지원. SSRS CON-003의 로컬 백엔드 권장은 모바일 우선 요구로 채택하지 않으며, 그 목적(로컬 저장·API 키 보호)은 SRS-REL-007, SRS-SEC-001로 대체 충족'],
  ['DEC-002', 'AI 처리 방식', '무료 원칙. 사용자에게 비용이 발생하는 유료 API는 사용하지 않는다. TTS·STT는 브라우저 내장 기능(Web Speech API)을 기본으로 하고, 무료 라이선스의 기기 내 음성 모델을 사용자가 선택해 한 번 내려받아 오프라인으로 쓴다(SRS-ITF-016). 사용자 키가 필요한 외부 API는 쓰지 않는다(v1.32: 무료 키 발급 부담으로 Azure 발음 평가·번역 제거). 온라인 기능은 키 없는 무료 API(외부 사전 보강, 문장 번역)만 쓰며 설정에서 끌 수 있다. SSRS의 외부 TTS·STT API 연동(IF-001~008)은 기기 내 모델 어댑터로 대체 충족한다. 공급자 추상화 인터페이스로 교체 가능. 단어 사전은 공개 라이선스 영한 사전 데이터를 앱에 내장해 오프라인 기본 공급자로 쓰고, 외부 사전 API·번역 어댑터는 보강용으로 사용(SRS-ITF-012)'],
  ['DEC-003', 'TTS 공급자', '브라우저 Web Speech API를 기본 어댑터로 적용(Android는 OS 설정의 무료 오프라인 영어 음성 설치 안내). 상업 이용 제한이 없는 무료 라이선스의 기기 내 신경망 TTS 모델(Piper 계열 영어 음성. Kokoro-82M은 실사용 품질 평가에서 브라우저 음성보다 낮아 v1.20에서 제외)을 선택 다운로드 어댑터로 적용. 설정은 공급자·억양 구분 없이 쓸 수 있는 음성 전체를 한 목록으로 보여 준다. 기기 내 모델이 없는 억양은 브라우저 음성으로 대체'],
  ['DEC-004', 'STT 공급자', '브라우저 Web Speech API(실시간 인식, 브라우저에 따라 외부 서버 경유, 사용자 비용 없음)를 기본, 무료 라이선스의 기기 내 영어 음성 인식 모델(예: Whisper·Moonshine 계열 소형 모델)을 선택 다운로드 어댑터(녹음 파일 인식·오프라인)로 적용'],
  ['DEC-005', '발음 평가', '"암송 일치율"(내부 텍스트 비교 알고리즘)과 단어별 오류 표시를 구분. 외부 발음 평가 API는 사용하지 않는다(v1.32 개정: 본인 무료 키 발급이 일반 사용자에게 어려워 사용자 결정으로 제외). SSRS FR-113·IF-009/010은 기기 내 음성 인식의 엄격 판정(원문 참고 인식 끔)으로 다르게 들린 단어를 표시하는 발음 점검(SRS-SPK-010)으로 대체 충족하며, 일치율이 발음 정확도와 다르다는 점은 도움말로 알린다(CON-011)'],
  ['DEC-006', '파일 저장', 'DB 서버·SQLite를 사용하지 않음. 구조화 데이터는 브라우저 IndexedDB, 파일은 OPFS에 저장하고, 영구 저장 요청·사용량 감시·백업 파일 내보내기(다운로드·공유)로 브라우저 저장소 삭제 위험에 대응'],
  ['DEC-007', 'HWP 지원', 'HWPX만 지원. 구형 HWP는 미지원으로 처리하고 HWPX 변환 방법을 안내'],
  ['DEC-008', 'OCR', '본 버전 미적용. 이미지 기반 PDF를 감지하여 안내만 제공(SSRS 8단계에서 재검토)'],
  ['DEC-009', '녹음 파일 보존', '원본 녹음 보존을 기본으로 하고, 사용자가 "평가 결과만 보존" 또는 "n일 후 삭제"를 선택 가능'],
  ['DEC-010', '문장 수정 정책', '문장 ID를 유지한 채 개정 이력을 기록. 콘텐츠는 문장 ID 참조로 최신 텍스트를 사용하고, 학습 이력은 학습 시점 텍스트 스냅샷을 보존'],
  ['DEC-011', '학습 알고리즘', '숙련도 0~5 단계(일치율 95% 이상 +1, 80% 미만 −1). 복습은 패키지 단위(사용자 결정 v1.35): 암송률(말하기 기준, 말하기 평가가 없으면 쓰기 × 80%, v1.37) 80% 이상 패키지를 처음 한 달 7일·그 뒤 30일 간격으로 복습(설정 변경 가능), 낮은 작은 묶음 복습. 단어는 숙련도별 고정 간격(당일/1/3/7/14/30일)'],
  ['DEC-012', 'API 무료 한도 관리', '외부 API(온라인 사전·번역) 월간 사용량 집계·표시. 키 없는 번역 공급자의 하루 무료 한도(5,000자) 전에 멈추고 다음 공급자로 대체. 사용자 키·과금 공급자가 없으므로 비용 한도는 필요 없음'],
];
for (const r of decRows) r.push(ssrsToSrs.get(r[0]).join(', '));
front.push(table(['DEC ID', '검토 항목', '확정 내용', '반영 SRS'], decRows, [1000, 1300, 5138, 2200], { center: [0] }));
front.push(h(2, '3.2 시스템 구성 요소'));
front.push(para('SSRS 9장의 권장 아키텍처를 기반으로 하되, DEC-001·DEC-006에 따라 Local Backend와 SQLite 대신 Service Worker·Web Worker·IndexedDB·OPFS를 사용한다. 구성 요소별 책임과 관련 SRS 영역은 다음과 같다.'));
front.push(table(['구성 요소', '기술', '책임', '관련 SRS 영역'], [
  ['Frontend (PWA)', 'HTML/CSS/Vanilla JavaScript', '화면 표시, 문서 뷰어, 재생·녹음 제어, 학습 화면', 'SYS, VWR, AUD, LRN, USA'],
  ['Service Worker', 'Service Worker, Web App Manifest', '앱 설치, 오프라인 기동, 업데이트 감지, 공유 대상(Share Target) 수신', 'SYS, DOC'],
  ['Web Worker', 'Dedicated Worker', '문서 파싱, MP3 병합·인코딩, 백업 압축 등 고부하 작업', 'PRF, EXT, MP3, REL'],
  ['Document Parser', 'PDF.js, Mammoth.js 등, ZIP/XML 파서', 'TXT/PDF/DOCX/HWPX 텍스트·구조 추출', 'DOC, EXT'],
  ['Text Processor', '자체 구현(약어 사전, 품사 태거)', '전처리, 문장·문단 분리, 제목·장절 인식', 'TXT'],
  ['Audio Engine', 'TTSProvider 어댑터, MP3 인코더', 'TTS 요청, 재생, MP3 생성·병합, 음성 캐시', 'AUD, VCE, MP3'],
  ['Learning Engine', '자체 구현', '콘텐츠·단계 실행, 퀴즈 자동 생성·채점, 텍스트 비교·일치율 산출', 'CNT, LRN, BLK, WRT'],
  ['Speech Engine', 'MediaRecorder, STT 어댑터(Web Speech·기기 내 모델)', '녹음, 음성 인식, 발음 점검', 'SPK, ITF'],
  ['Data Manager', '자체 구현', '패키지·단어장·이력·통계 관리, 백업·복원, 내보내기·가져오기', 'PKG, WBK, WQZ, STA, REL'],
  ['Structured Storage', 'IndexedDB', '구조화 데이터 저장(Repository 계층으로 참조 무결성 보장)', 'DAT, REL'],
  ['File Storage', 'OPFS', '원본·음성·녹음 파일 저장. 백업·내보내기 파일은 다운로드·공유로 기기 저장소에 저장', 'DAT, SEC, REL'],
  ['External API', '키 없는 무료 사전·번역 API(CORS 지원)', '브라우저에서 직접 호출(설정에서 끔 가능): 단어 정보 보강, 문장 번역', 'ITF'],
], [1700, 2400, 3438, 2100]));
front.push(h(2, '3.3 공통 정량 파라미터'));
front.push(para('4장 요구사항에서 사용하는 주요 정량 파라미터를 요약한다. "설정 범위"가 있는 항목은 사용자가 설정 화면에서 범위 내로 변경할 수 있으며, 시험은 기본값과 범위 경계값으로 수행한다.'));
front.push(table(['No', '파라미터', '기본값', '설정 범위 / 기준', '정의 SRS'], [
  ['P-01', '파일 최대 크기', '20MB', '5~50MB', 'SRS-DOC-005'],
  ['P-02', '1회 등록 파일 수', '최대 10개', '-', 'SRS-DOC-002'],
  ['P-03', '직접 입력 최대 길이', '500,000자', '-', 'SRS-DOC-001'],
  ['P-04', '최대 처리 문서 규모', '200페이지 / 500,000자', '-', 'SRS-PRF-002'],
  ['P-05', '유사 문서 판정 임계값', 'Jaccard 0.90', '-', 'SRS-DOC-007'],
  ['P-06', '문장 최대 길이', '2,000자', '-', 'SRS-TXT-011, SRS-AUD-001'],
  ['P-07', '휴지통 보관 기간', '30일 이상', '-', 'SRS-TXT-013'],
  ['P-08', '재생 속도', '1.0배', '0.5~2.0배, 0.1 단위', 'SRS-AUD-007'],
  ['P-09', '음량', '100%', '0~100%, 5% 단위', 'SRS-AUD-008'],
  ['P-10', '반복 횟수', '1회', '1~99회, 무한', 'SRS-AUD-009~011'],
  ['P-11', '문장 간 무음 간격', '재생 300ms / MP3 500ms', '0~3,000ms', 'SRS-AUD-003, SRS-MP3-003'],
  ['P-12', '콘텐츠 규모', '패키지당 200개, 콘텐츠당 1,000문장, 100단계, 퀴즈 500문항', '-', 'SRS-CNT-001/002/006/018'],
  ['P-13', '통과 기준 일치율', '80%', '0~100%', 'SRS-CNT-009'],
  ['P-14', '빈칸 개수', '설정값', '1~10개 또는 10~100%', 'SRS-BLK-003'],
  ['P-15', '최대 녹음 시간', '120초', '10~300초', 'SRS-SPK-002'],
  ['P-16', '무음 자동 종료', '−50dBFS 미만 3초', '설정 가능', 'SRS-SPK-003'],
  ['P-17', '처리 타임아웃', 'TTS 합성 15초 / STT 30초 / 사전 5초 / 번역 8초', '-', 'SRS-ITF-003/008/012, SRS-VWR-011'],
  ['P-18', '자동 재시도', '3회(1·2·4초 백오프)', '-', 'SRS-ITF-005/011'],
  ['P-19', '캐시', '음성 1GB(LRU) / 사전 30일 / 음성 목록 24시간', '음성 200MB~5GB (할당량 50% 이하)', 'SRS-PRF-005'],
  ['P-20', '단어장 규모', '레이블 100개, 단어당 레이블 20개·문맥 20개', '-', 'SRS-WBK-004/005/008'],
  ['P-21', '자동 저장', '1초 디바운스, 최대 5초 간격, 백그라운드 전환 시 즉시', '-', 'SRS-TXT-014, SRS-REL-001/008'],
  ['P-22', '로그 보관', '최대 10,000건(순환)', '-', 'SRS-MNT-004'],
  ['P-23', '백업 알림 주기', '7일', '1~30일', 'SRS-REL-004'],
  ['P-24', 'API 사용량 차단', '키 없는 번역 하루 한도 100%', '-', 'SRS-ITF-015'],
  ['P-25', '취약 단어 기준', '누락·추가·순서·대체 오류(이전 버전 이력은 발음 점수 60점 미만 포함)', '-', 'SRS-SPK-013'],
  ['P-26', '숙련도 변화 기준', '≥95% +1, <80% −1', '0~5단계', 'SRS-STA-003'],
  ['P-27', '복습 간격', '패키지: 암송 완료 기준 80%, 처음 30일 동안 7일 간격, 그 뒤 30일 간격 / 단어: 숙련도 0:당일 1:1일 2:3일 3:7일 4:14일 5:30일', '패키지: 기준 50~100%, 처음 간격 1~60일, 기간 0~365일, 이후 간격 1~365일', 'SRS-STA-006/011'],
  ['P-28', '취약 문장 기준', '최근 5회 중 3회 또는 연속 2회 80% 미만', '연속 3회 90% 이상 해제', 'SRS-STA-005'],
  ['P-29', '저장소 사용량 경고', '할당량의 80%', '-', 'SRS-REL-007'],
  ['P-30', 'MP3 출력 규격', '모노, 24kHz 이상, 48kbps 이상(1분 약 0.36MB)', '-', 'SRS-MP3-001'],
  ['P-31', '퀴즈 자동 생성', '문제 수 설정값, 난이도 중', '1~200문항, 하/중/상', 'SRS-CNT-017'],
  ['P-32', '메인 테마 색', '인디고 #2F4FD0', '프리셋 8종 또는 사용자 지정(대비 4.5:1 자동 보정)', 'SRS-USA-006'],
  ['P-33', '화면 모드', '시스템 설정 따름', '시스템 / 라이트 / 다크', 'SRS-USA-007'],
  ['P-34', '암송 콘텐츠 자동 생성', '큰 묶음 1,000단어, 작은 묶음 160단어(40단어 미만 합침), 큰 묶음당 작은 묶음 12개(단계 수 3 + 8n ≤ 100), 재생 1.0배', '큰 묶음 500~1,500단어, 작은 묶음 80~300단어, 0.5~2.0배', 'SRS-CNT-020'],
  ['P-35', '온라인 번역 한도', '키 없는 공급자 하루 5,000자(공급자 무료 한도)·요청당 500바이트, 한 번에 20문장', '-', 'SRS-ITF-012/015, SRS-VWR-011'],
], [700, 2300, 2900, 1838, 1900], { center: [0], size: 17 }));
front.push(h(2, '3.4 공통 알고리즘 정의'));
front.push(table(['알고리즘', '정의 요약', '정의 SRS'], [
  ['텍스트 정규화', '대소문자 통일, 문장부호 제거, 연속 공백 축약. 말하기 비교 시 축약형·숫자·영/미 철자 동치 추가 적용', 'SRS-WRT-003, SRS-SPK-005'],
  ['단어 정렬', '정규화 후 단어 단위 최소 편집 거리(삽입·삭제·대체 비용 1) 정렬', 'SRS-WRT-003'],
  ['오류 분류', '누락·추가·철자 오류(편집 거리 ≤ max(1, ⌊길이/3⌋))·순서 오류(누락·추가 쌍이 동일 단어) 4종', 'SRS-WRT-004'],
  ['일치율', 'max(0, (N − (M + A + S + O)) / N) × 100, 소수점 첫째 자리 반올림', 'SRS-WRT-006, SRS-SPK-009'],
  ['중복 문서 판정', 'SHA-256 동일 → 동일 문서, 단어 5-gram Jaccard ≥ 0.90 → 유사 문서', 'SRS-DOC-007'],
  ['음성 캐시 키', 'SHA-256(정규화 텍스트 + 공급자 + 음성 + 억양 + 속도 + 형식)', 'SRS-MP3-006'],
  ['숙련도·복습·취약 판정', '3.3절 P-26~P-28 규칙', 'SRS-STA-003/005/006'],
], [1800, 5538, 2300]));

// ---------- 2부: 4장 상세 요구사항(가로) ----------
const reqPart = [];
reqPart.push(h(1, '4. 상세 소프트웨어 요구사항'));
reqPart.push(para('본 장의 각 행은 하나의 SRS 요구사항이며 시험평가의 기준 항목이다. "요구사항 상세"는 시스템이 만족해야 할 기능·성능을 정량 기준과 함께 기술하고, "합격 기준"은 해당 요구사항의 시험 시 판정 조건을 기술한다. 검증 방법은 T(시험), A(분석), I(검사), D(시연)이며, "상위 SSRS"는 본 요구사항이 만족·구체화하는 SSRS 항목이다(§는 SSRS 절 번호).'));
const RW = [1450, 1350, 5200, 4100, 600, 600, 1270]; // 합계 14570
for (const s of sections) {
  reqPart.push(h(2, s.title));
  const rows = s.reqs.map((r) => [r.id, r.name, r.detail, splitCircled(r.acc), r.method, r.prio, r.traces]);
  reqPart.push(table(['ID', '요구사항명', '요구사항 상세 (정량 기준 포함)', '합격 기준', '검증', '우선', '상위 SSRS'], rows, RW, { size: 17, center: [4, 5], cantSplit: false }));
}

// ---------- 3부: 5장 이후(세로) ----------
const back = [];
back.push(h(1, '5. 데이터 사전'));
back.push(para('SSRS 5.1절의 데이터 객체(15개)를 기준으로 본 SRS의 요구사항을 만족하기 위한 엔터티를 추가하여 다음과 같이 정의한다. 엔터티는 IndexedDB 객체 저장소(파일 본문은 OPFS)로 구현하고, FK 표시 속성의 참조 무결성은 데이터 관리 계층이 보장한다(SRS-REL-002). 모든 엔터티의 기본키는 UUID v4 문자열(SRS-DAT-002)이며, 일시는 ISO 8601 문자열(UTC)로 저장한다. "구분" 열의 SSRS는 SSRS 5.1 객체, 추가는 본 SRS에서 추가한 엔터티를 의미한다.'));
back.push(table(['엔터티', '구분', '설명', '주요 속성 (FK: 참조 속성, NN: 필수)', '관련 SRS'], [
  ['Document', 'SSRS', '원문 정보', 'id, title(NN), author, description, category, source, file_name, file_hash, original_path, created_at, updated_at', 'DOC-001~007'],
  ['DocumentSnapshot', '추가', '최초 추출 원문 스냅샷', 'id, document_id(FK,NN), extracted_json, created_at', 'DAT-007'],
  ['Chapter', 'SSRS', '장 정보', 'id, document_id(FK,NN), parent_chapter_id, level(1~3), number, title, order_no', 'TXT-008/009'],
  ['Verse', 'SSRS', '절 정보', 'id, chapter_id(FK,NN), number, title, order_no', 'TXT-008/009'],
  ['Paragraph', 'SSRS', '문단 정보', 'id, document_id(FK,NN), parent_id(장 또는 절), parent_type, order_no, block_type(제목/문단/목록/표), content, cont(장·절 삽입으로 나뉜 이어지는 문단)', 'TXT-003, TXT-009'],
  ['Sentence', 'SSRS', '문장 정보', 'id, document_id(FK,NN), paragraph_id(FK,NN), order_no, text(NN, ≤2,000자), deleted_at, merged_from, gap_before(0 이어 쓰기·1 줄바꿈·2 빈 줄), indent(1 = 문장 앞 들여쓰기, 없으면 0)', 'TXT-004~013, DAT-003'],
  ['SentenceRevision', '추가', '문장 개정 이력', 'id, sentence_id(FK,NN), prev_text, change_type(수정/병합/분리), created_at', 'TXT-011, DAT-007'],
  ['Audio', 'SSRS', '음성 정보', 'id, sentence_id(FK, 단일 문장), document_id(FK), provider, voice, locale, rate, format, cache_key(UNIQUE), opfs_path, size, duration_ms, sha256, created_at', 'MP3-005/006'],
  ['AudioSentence', '추가', '범위 MP3-문장 연결', 'audio_id(FK), sentence_id(FK), order_no', 'MP3-003/005'],
  ['Package', 'SSRS', '학습 패키지', 'id, document_id(FK,NN,UNIQUE), name(NN), description, category(표시용 카테고리 이름), categories(카테고리 ID 배열, 다중 인덱스), tags, settings_json, created_at, updated_at', 'PKG-001~012, PKG-015'],
  ['Content', 'SSRS', '학습 콘텐츠', 'id, package_id(FK,NN), content_type(암송/퀴즈,NN), status(초안/완료,NN), draft_of(FK, 완료본 편집본일 때), name(NN), description, voice_settings_json, created_at, updated_at', 'CNT-001~020'],
  ['ContentSentence', '추가', '콘텐츠-문장 참조', 'content_id(FK), sentence_id(FK), order_no', 'CNT-002~005, DAT-005'],
  ['ContentStep', 'SSRS', '학습 단계', 'id, content_id(FK,NN), order_no, name, step_type(9종), target_mode(개별/범위), settings_json(반복·속도·간격·단위·통과 기준·빈칸·원문 표시·대기 배수·녹음·단서·단위 반복·마지막 회차 숨김·해석 보기·먼저 듣기·미달 시 넘어가기)', 'CNT-006~009'],
  ['StepSentence', '추가', '단계-문장 배치', 'step_id(FK), sentence_id(FK), order_no', 'CNT-007'],
  ['Quiz', 'SSRS', '문제 정보', 'id, content_id(FK,NN), step_id(FK), order_no, quiz_type(7종), answer_mode(쓰기/말하기), difficulty, source(자동/직접), sentence_ids_json, vocabulary_id(FK), payload_json(빈칸 위치·보기·섞인 순서), answer', 'BLK-009, CNT-016~018'],
  ['QuizResult', '추가', '퀴즈 문항 결과', 'id, quiz_id(FK, 복습 빈칸은 NULL), history_id(FK,NN), response, is_correct, match_rate, vocabulary_id(단어 문항), response_ms, created_at', 'CNT-019'],
  ['Vocabulary', 'SSRS', '단어 정보', 'id, lemma(UNIQUE,NN, 숙어는 원형 구), entry_kind(단어/숙어/구), senses_json(품사·뜻·예문), phonetic, memo, mastery, next_review_at, created_at', 'WBK-001~004, DIC-008'],
  ['VocabularyContext', '추가', '단어 문맥 문장', 'id, vocabulary_id(FK,NN), sentence_id(FK, 삭제 시 NULL), sentence_snapshot(NN), created_at', 'WBK-004'],
  ['VocabularyLabel', 'SSRS', '단어 레이블', 'id, name(UNIQUE,NN), description, color', 'WBK-005~007'],
  ['VocabularyLabelMap', 'SSRS', '단어-레이블 연결', 'vocabulary_id(FK), label_id(FK) — 복합 PK', 'WBK-008'],
  ['LearningHistory', 'SSRS', '학습 이력', 'id, target_type, target_id, content_id, step_id, method, target_snapshot, content_name_snapshot, started_at, ended_at, active_seconds, score, result_json, package_id(패키지 평가·복습), eval_id, eval_kind(write|speak)', 'STA-001, DAT-010, STA-009'],
  ['SpeechAttempt', 'SSRS', '말하기 시도', 'id, sentence_id, history_id(FK), recording_path, stt_text, stt_confidence, diff_json, match_rate, pron_scores_json(이전 버전 이력만, 읽기 전용), created_at', 'SPK-004~011, STA-004'],
  ['WritingAttempt', '추가', '쓰기 시도', 'id, sentence_id, history_id(FK), input_text, diff_json, match_rate, play_count, created_at', 'WRT-003~006, STA-004'],
  ['WordQuizResult', '추가', '단어 문제 결과', 'id, session_id, vocabulary_id, quiz_type(meaning·word·context), format(input·choice), response, is_correct, accepted(정답 인정), response_ms, round(0 = 본 출제, 1~3 = 말미 재출제, 누적 정답률은 0만 집계), mastery_before(본 출제 반영 전 단어 숙련도), created_at', 'WQZ-011, STA-006'],
  ['SentenceMastery', '추가', '문장 숙련도·복습', 'sentence_id(PK,FK), mastery(0~5), is_weak(0/1), next_review_at, recent_scores_json(최근 5회 일치율), eval_count, last_rate, evaluated_at', 'STA-003/005/006'],
  ['StatDaily', '추가', '일별 학습 요약', 'key(PK: 날짜|content_id|method), day(기기 시간대 날짜), content_id, method, sessions, word_sessions(단어 학습 세션 ID), seconds, 정답·문항 수, 일치율 합·수, 발음 점수 합·수 — 이력 저장과 같은 트랜잭션에서 누적, 원자료로 재계산 가능', 'STA-007'],
  ['Category', '추가', '사용자 정의 카테고리', 'id(PK), name(NN, 30자, 중복 불가), group(custom), created_at (기본 카테고리는 앱 코드의 고정 ID "p:…"로 저장소에 두지 않음)', 'PKG-015, DIC-009'],
  ['SentenceNote', '추가', '문장 하이라이트·메모', 'sentence_id(PK, FK), document_id(FK,NN, 인덱스), color(yellow/green/blue/pink/orange 또는 null), note(≤2,000자), hl_set(한 번에 칠한 하이라이트 세트 ID), hl_at, created_at, updated_at (색·메모 모두 없으면 삭제)', 'VWR-012, VWR-014'],
  ['SentenceTranslation', '추가', '문장 번역(내 번역·저장 기계 번역)', 'sentence_id(PK, FK), document_id(FK,NN, 인덱스), user_text(내 번역, 2,000자), machine_text, machine_for(번역한 원문), machine_src(내 사전 뜻으로 바꿔 보낸 글), provider, updated_at — 문장 수정 시 machine_* 삭제', 'VWR-011, VWR-015'],
  ['ReadingState', '추가', '읽기 상태(책갈피)', 'document_id(PK, FK), bookmark(sentence_id·where before/after 또는 NULL), rate(독해율 0~100), completions(완독 횟수), completed_at(완독 시각 목록), updated_at', 'VWR-013'],
  ['PackageSummary', '추가', '요약정리', 'document_id(PK, FK), text(20,000자), updated_at', 'PKG-016'],
  ['UserDictEntry', '추가', '사용자 사전 항목', 'id(PK), term(NN), term_key(정규화 표제어, 인덱스), meaning(NN, 대표 뜻), pos, senses(품사별 뜻 묶음 [{pos, meanings[]}]), note, categories(카테고리 ID 배열, 다중 인덱스, 빈 배열 = 모든 패키지), translate(문장 번역에 적용, 기본 true), created_at, updated_at', 'DIC-009'],
  ['DictCache', '추가', '외부 사전 결과 캐시', 'key(PK: 공급자:표제어), result(표준 스키마 또는 결과 없음), at(조회 시각) — 30일 유효', 'PRF-005, ITF-012'],
  ['ApiUsage', '추가', 'API 월간 사용량', 'provider, kind, year_month, amount, unit — 복합 PK', 'ITF-015'],
  ['VoiceModel', '추가', '기기 내 음성 모델', 'id(PK), kind(tts·stt), name, locale, version, size, sha256, license, source_url, opfs_path, downloaded_at', 'ITF-016'],
  ['Setting', '추가', '설정', 'key(PK), value_json, updated_at (화면: theme_color·color_mode·learning.dailyGoalMin·learning.review*(복습 기준·간격)·learning.voiceGuide(단계 음성 안내)·notify.daily·notify.time·notify.lastShown(매일 학습 알림)·help.tutorialSeen(튜토리얼 본 여부)·voice.volume 포함. API 키는 저장하지 않으며 이전 버전 키는 시작 시 삭제)', 'SYS-010, SEC-001, USA-006/007'],
  ['LogEntry', '추가', '로그', 'id, level, category, message, meta_json, created_at (최대 10,000건)', 'MNT-004'],
  ['FileMeta', '추가', '파일 메타데이터', 'id, opfs_path, size, mime, sha256, owner_type, owner_id, created_at', 'DAT-009'],
], [1700, 650, 1500, 4288, 1500], { size: 16, center: [1] }));

back.push(h(1, '6. 요구사항 추적 매트릭스 및 시험 기준표'));
back.push(h(2, '6.1 SSRS → SRS 추적 매트릭스'));
back.push(para(`SSRS의 모든 항목(${ssrs.length}개: SYS, FR, NFR, DATA, IF, SEC, EX, CON, DEC 및 5.1·10장)이 하나 이상의 SRS 요구사항으로 만족·구체화됨을 보인다. 미추적 항목은 0건이다.`));
back.push(table(['SSRS ID', 'SSRS 요구사항명', '대응 SRS 요구사항', '충족'],
  ssrs.map((s) => [s.id, s.name, ssrsToSrs.get(s.id).join(', '), '충족']), [1200, 2900, 4738, 800], { size: 16, center: [3] }));
back.push(h(2, '6.2 SRS 시험 기준표'));
back.push(para('시험평가는 아래의 모든 SRS 요구사항을 기준으로 수행하며, 시험 ID는 SRS ID와 1:1로 대응한다. 설계 ID와 구현 ID는 설계·구현 단계에서, 시험 결과(합격/불합격/미시험)는 시험 수행 후 기입한다.'));
back.push(table(['SRS ID', '요구사항명', '우선순위', '검증', '설계 ID', '구현 ID', '시험 ID', '시험 결과'],
  allReqs.map((r) => [r.id, r.name, r.prio, r.method, '', '', tcId(r.id), '']), [1350, 2350, 800, 650, 1100, 1100, 1350, 938], { size: 16, center: [2, 3] }));

back.push(h(1, '7. 요구사항 통계'));
const count = (fn) => { const m = new Map(); for (const r of allReqs) { const k = fn(r); m.set(k, (m.get(k) || 0) + 1); } return m; };
const byPrio = count((r) => r.prio);
const statRows = sections.map((s) => {
  const p = (x) => s.reqs.filter((r) => r.prio === x).length;
  return [s.title.replace(/\s+\(SRS-.*\)$/, ''), s.title.match(/\((SRS-[A-Z0-9]+)\)/)[1], String(s.reqs.length), String(p('필수')), String(p('중요')), String(p('확장'))];
});
statRows.push(['합계', '-', String(allReqs.length), String(byPrio.get('필수') || 0), String(byPrio.get('중요') || 0), String(byPrio.get('확장') || 0)]);
back.push(table(['영역', '코드', '요구사항 수', '필수', '중요', '확장'], statRows, [3638, 1600, 1300, 1000, 1000, 1100], { center: [1, 2, 3, 4, 5] }));
back.push(gap());
const methodCount = (c) => allReqs.filter((r) => r.method.split('/').includes(c)).length;
back.push(table(['검증 방법', '적용 요구사항 수(복수 방법 중복 계산)'], [
  ['T 시험', String(methodCount('T'))], ['A 분석', String(methodCount('A'))], ['I 검사', String(methodCount('I'))], ['D 시연', String(methodCount('D'))],
], [3000, 6638], { center: [1] }));
back.push(gap());
const fam = count(() => 0);
void fam;
const famCover = ['SYS', 'FR', 'NFR', 'DATA', 'IF', 'SEC', 'EX', 'CON', 'DEC', '§'].map((p) => {
  const items = ssrs.filter((s) => (p === '§' ? s.id.startsWith('§') : s.id.startsWith(p + '-')));
  return [p === '§' ? 'SSRS 5.1·10장' : p, String(items.length), String(items.filter((s) => ssrsToSrs.get(s.id).length).length), '100%'];
});
back.push(table(['SSRS 구분', 'SSRS 항목 수', 'SRS로 추적된 항목 수', '추적률'], famCover, [3000, 2200, 2638, 1800], { center: [1, 2, 3] }));

back.push(h(1, '부록 A. 기준 시험 데이터셋'));
back.push(table(['ID', '데이터셋', '구성 및 정답 기준', '사용 SRS'], [
  ['DS-01', '문장 분리 기준 말뭉치', '영어 산문·기사·대화문·경전식 텍스트 1,000문장(약어·소수점·생략부호·인용문 포함 문장 200개 이상), 문장 경계 정답 레이블', 'TXT-004'],
  ['DS-02', '구조 인식 말뭉치', '문서 20종(장·절 표기 7개 패턴 각 2종 이상 포함), 문단·제목·장·절 정답 레이블', 'TXT-003/007/008'],
  ['DS-03', '파일 표본', 'TXT 5종(인코딩별), 텍스트 PDF 10종, 스캔 PDF 3종, 혼합 PDF 1종, 암호 PDF 1종, DOCX 10종, HWPX 5종, HWP·DOC 각 1종, 위조 파일 10종, 손상 파일 5종, 20MB·50MB 경계 파일', 'DOC, EXT, ERR'],
  ['DS-04', '쓰기 비교 시험 데이터', '오류 유형(누락·추가·철자·순서)별 20건, 일치율 산출 50건(수기 계산 정답 포함), 1,000단어 성능용 1건', 'WRT-003~006'],
  ['DS-05', '말하기 비교 시험 데이터', '원문-STT 결과 텍스트 쌍 30건(누락·추가·순서·동치 규칙 포함), 30초 녹음 표본 20건', 'SPK-004~009'],
  ['DS-06', '빈칸·품사 시험 데이터', '빈칸 판정 100건, 난이도 규칙 점검 문장 50개, 품사 정답 레이블 500토큰', 'BLK-001~006'],
  ['DS-07', '단어 시험 데이터', '원형 복원 50건, 숙어·구동사 30건(활용형 10건 포함) 및 비숙어 구 10건, 단어 정답 판정 100건, 빈도 상위 1,000단어 목록', 'DIC, WQZ'],
  ['DS-08', '성능 시험 데이터', '텍스트 PDF 100·200페이지, 10,000문장 문서, 패키지 1,000개·단어 5,000개·1년치 이력이 적재된 앱 저장소, 500MB 규모 백업 대상 데이터', 'PRF, VWR, PKG, WBK, STA, REL'],
  ['DS-09', '학습 알고리즘 시나리오', '숙련도 20건, 패키지 복습 일정 10건·단어 복습일 10건, 묶음 암송률 2건, 취약 문장 분류·해제 10건(기대 결과 포함)', 'STA-003/005/006'],
  ['DS-10', '보안 시험 표본', '압축 폭탄, 경로 조작 ZIP, XXE 포함 XML, 스크립트 삽입 PDF·텍스트(XSS), 경로 조작 API 요청 20종', 'SEC-005~007'],
], [800, 2000, 5038, 1800], { center: [0] }));

back.push(h(1, '부록 B. 오류 코드 카탈로그'));
back.push(para('모든 오류 메시지는 SRS-USA-005의 형식([발생한 문제] [원인] [조치 방법] [오류 코드])을 따른다.'));
back.push(table(['오류 코드', '상황', '메시지 예시(문제 / 원인 / 조치)', '관련 SRS'], [
  ['E-DOC-001', '미지원 형식', '파일을 등록할 수 없습니다 / 지원하지 않는 형식(.hwp) / TXT·PDF·DOCX·HWPX로 변환 후 등록하세요', 'ERR-001, DOC-003'],
  ['E-DOC-002', '형식 불일치', '파일을 등록할 수 없습니다 / 확장자와 실제 형식이 다름 / 원본 파일을 확인하세요', 'DOC-004'],
  ['E-DOC-003', '파일 손상·암호', '파일을 읽을 수 없습니다 / 손상 또는 암호 보호 / 암호 해제 또는 다시 저장 후 등록하세요', 'ERR-002'],
  ['E-DOC-004', '크기 초과', '파일이 너무 큽니다 / 최대 20MB 초과 / 파일을 분할하거나 설정에서 한도를 조정하세요', 'DOC-005'],
  ['E-EXT-001', '추출 실패', '텍스트를 추출하지 못했습니다 / (원인별) / 다른 형식으로 변환하거나 직접 입력하세요', 'EXT-008, ERR-003'],
  ['E-EXT-002', '이미지 PDF', '이미지로 된 PDF입니다 / 텍스트 레이어 없음 / OCR 변환 후 재등록 또는 직접 입력하세요', 'EXT-005'],
  ['E-TTS-001', 'TTS 실패', '음성을 만들지 못했습니다 / 서비스 응답 오류 / 다시 시도하거나 브라우저 음성으로 재생하세요', 'ITF-005, ERR-005'],
  ['E-STT-001', 'STT·평가 실패', '음성을 인식하지 못했습니다 / 서비스 응답 오류 / 다시 시도하거나 재녹음하세요', 'ITF-011, ERR-006'],
  ['E-MIC-001', '마이크 권한 거부', '녹음할 수 없습니다 / 마이크 권한 거부 / 주소창 권한 설정에서 마이크를 허용하세요', 'ERR-007'],
  ['E-MIC-002', '마이크 없음', '녹음할 수 없습니다 / 마이크 장치 없음 / 마이크 연결 후 다시 시도하세요', 'ERR-007'],
  ['E-NET-001', '네트워크 단절', '오프라인 상태입니다 / 네트워크 연결 없음 / 연결 후 외부 기능을 사용하세요', 'ERR-008'],
  ['E-API-009', '사용량 초과', '사용 한도에 도달했습니다 / 공급자 무료 한도 초과 / 다음 공급자로 대체, 다음 날 다시 사용', 'ITF-015, ERR-009'],
  ['E-SAV-001', '저장 실패', '저장하지 못했습니다 / 저장 공간(할당량) 부족 / 음성 캐시 정리 또는 백업 후 다시 시도하세요(입력은 임시 보관됨)', 'ERR-010'],
  ['E-CNT-001', '콘텐츠 검증 실패', '콘텐츠를 저장할 수 없습니다 / 대상 문장 없는 단계 또는 문항 0개 / 강조된 단계·문항을 완성하세요(편집 내용은 초안에 보관됨)', 'CNT-011'],
  ['E-QIZ-001', '퀴즈 대상 부족', '요청한 문제 수를 만들 수 없습니다 / 출제 가능 대상 부족(최대 n문항) / 대상 범위를 넓히거나 문제 수를 줄이세요', 'CNT-017'],
  ['E-PKG-001', '패키지 손상', '패키지를 가져올 수 없습니다 / 무결성 검사 실패 / 보고서를 확인하고 원본 파일을 다시 받으세요', 'PKG-013, ERR-011'],
  ['E-REF-001', '참조 문장 삭제', '일부 문장을 찾을 수 없습니다 / 원문에서 삭제됨 / 참조를 제거하거나 휴지통에서 복원하세요', 'ERR-012'],
  ['E-AUD-001', '음성 파일 누락', '음성 파일이 없습니다 / 파일 삭제 또는 이동 / 재생성을 선택하세요', 'ERR-013'],
  ['E-DIC-001', '사전 결과 없음', '검색 결과가 없습니다 / 사전에 없는 단어 / 유사 단어를 확인하거나 직접 등록하세요', 'ITF-014'],
  ['E-DIC-002', '사전 검색 실패', '사전 검색에 실패했습니다 / 서비스 응답 오류 / 다시 시도하거나 직접 등록하세요', 'ITF-014, ERR-014'],
], [1200, 1500, 5138, 1800], { size: 16 }));
back.push(para('— 문서 끝 —', { align: AlignmentType.CENTER, before: 240 }));

// ---------- 문서 조립 ----------
const doc = new Document({
  creator: '개발팀', title: `${DOC_TITLE} SRS`, features: { updateFields: true },
  styles: {
    default: { document: { run: { font: FONT, size: 20 } } },
    paragraphStyles: [
      { id: 'Heading1', name: 'Heading 1', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { font: FONT, size: 30, bold: true, color: '1F3864' }, paragraph: { spacing: { before: 360, after: 160 }, keepNext: true, outlineLevel: 0 } },
      { id: 'Heading2', name: 'Heading 2', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { font: FONT, size: 24, bold: true, color: '2F5496' }, paragraph: { spacing: { before: 240, after: 120 }, keepNext: true, outlineLevel: 1 } },
      { id: 'Heading3', name: 'Heading 3', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { font: FONT, size: 22, bold: true }, paragraph: { spacing: { before: 200, after: 100 }, keepNext: true, outlineLevel: 2 } },
    ],
  },
  numbering: { config: [{ reference: 'bullets', levels: [
    { level: 0, format: LevelFormat.BULLET, text: '•', alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 500, hanging: 280 } } } },
    { level: 1, format: LevelFormat.BULLET, text: '–', alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 900, hanging: 280 } } } },
  ] }] },
  sections: [
    { properties: { page: { size: { width: 11906, height: 16838 }, margin: MARGIN } }, ...headerFooter(), children: front },
    { properties: { page: { size: { width: 11906, height: 16838, orientation: PageOrientation.LANDSCAPE }, margin: MARGIN } }, ...headerFooter(), children: reqPart },
    { properties: { page: { size: { width: 11906, height: 16838 }, margin: MARGIN } }, ...headerFooter(), children: back },
  ],
});

Packer.toBuffer(doc).then((buf) => { fs.writeFileSync(OUT, buf); console.log('생성: ' + OUT); });
