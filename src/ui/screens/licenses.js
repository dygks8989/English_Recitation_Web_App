/**
 * 오픈 소스 라이선스(SRS-MNT-005): 앱에 포함하거나 내려받아 쓰는 제3자 구성 요소의 이름·버전·라이선스·저작권자/출처·원본 위치.
 * 라이선스 전문은 vendor/ 안의 원본 파일을 그대로 읽어 보여 주고(textContent), 파일이 없는 구성 요소는 원본 저장소 링크를 둔다.
 * 기기 내 음성 모델은 audio 모듈의 카탈로그(MODEL_CATALOG)에서 그대로 가져와 목록과 고지가 어긋나지 않게 한다.
 * 구성 요소를 추가·갱신하면 THIRD_PARTY와 vendor/<폴더>/VERSION.txt를 함께 고친다(tests/licenses.test.js가 대조).
 */
import { h, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { MODEL_CATALOG } from '../../audio/index.js';
import { appBar } from '../components/shell.js';
import { openSheet, toast } from '../components/feedback.js';

/**
 * @typedef {{ name: string, version: string, license: string, holder: string, dir: string|null,
 *   files: { label: string, path: string }[], links: { label: string, url: string }[], noteKey?: string }} ThirdParty
 *   dir = vendor/ 아래 폴더(앱에 포함), files = 라이선스 전문 파일, noteKey = 사용 방식 고지(ko.json)
 */

/** @type {ThirdParty[]} */
export const THIRD_PARTY = Object.freeze([
  {
    name: 'eSpeak NG', version: 'rhasspy 포크(piper-wasm 1.0.0 빌드)', license: 'GPL-3.0-or-later', holder: 'eSpeak NG 기여자', dir: 'piper-phonemize',
    files: [{ label: 'GPL-3.0', path: 'vendor/piper-phonemize/COPYING-espeak-ng' }],
    links: [{ label: 'github.com/rhasspy/espeak-ng', url: 'https://github.com/rhasspy/espeak-ng' }],
    noteKey: 'lic.note.espeak',
  },
  {
    name: 'piper-phonemize · piper-wasm', version: '@diffusionstudio/piper-wasm 1.0.0', license: 'MIT', holder: 'Michael Hansen(rhasspy), Diffusion Studio', dir: 'piper-phonemize',
    files: [],
    links: [{ label: 'github.com/rhasspy/piper-phonemize', url: 'https://github.com/rhasspy/piper-phonemize' }, { label: 'github.com/diffusion-studio/piper-wasm', url: 'https://github.com/diffusion-studio/piper-wasm' }],
  },
  {
    name: 'LAME (lamejs)', version: 'lamejs 1.2.1 (LAME 3.100 포팅)', license: 'LGPL-3.0', holder: 'LAME 프로젝트, lamejs 기여자', dir: 'lamejs',
    files: [{ label: 'LGPL-3.0', path: 'vendor/lamejs/COPYING.LESSER' }, { label: 'GPL-3.0', path: 'vendor/lamejs/COPYING' }, { label: 'LAME 사용 안내', path: 'vendor/lamejs/LAME-USAGE.txt' }],
    links: [{ label: 'lame.sourceforge.io', url: 'https://lame.sourceforge.io' }, { label: 'github.com/zhuker/lamejs', url: 'https://github.com/zhuker/lamejs' }],
    noteKey: 'lic.note.lame',
  },
  {
    name: 'ONNX Runtime Web', version: '1.31.1', license: 'MIT', holder: 'Microsoft Corporation', dir: 'onnxruntime-web',
    files: [{ label: 'MIT', path: 'vendor/onnxruntime-web/LICENSE' }],
    links: [{ label: 'github.com/microsoft/onnxruntime', url: 'https://github.com/microsoft/onnxruntime' }],
  },
  {
    name: 'PDF.js', version: 'pdfjs-dist 6.4.299', license: 'Apache-2.0', holder: 'Mozilla Foundation', dir: 'pdfjs',
    files: [
      { label: 'Apache-2.0', path: 'vendor/pdfjs/LICENSE' }, { label: 'CMap(Adobe)', path: 'vendor/pdfjs/cmaps/LICENSE' },
      { label: '표준 글꼴(PDFium)', path: 'vendor/pdfjs/standard_fonts/LICENSE_FOXIT' }, { label: '표준 글꼴(Liberation)', path: 'vendor/pdfjs/standard_fonts/LICENSE_LIBERATION' },
    ],
    links: [{ label: 'github.com/mozilla/pdf.js', url: 'https://github.com/mozilla/pdf.js' }],
  },
  {
    name: '영한 사전 데이터(@langle/en-ko)', version: '2026.1208.0', license: 'CC BY-SA 4.0', holder: 'Wiktionary·위키낱말사전 기여자', dir: 'dict',
    files: [{ label: 'CC BY-SA 4.0', path: 'vendor/dict/en-ko/LICENSE' }],
    links: [{ label: 'creativecommons.org/licenses/by-sa/4.0', url: 'https://creativecommons.org/licenses/by-sa/4.0/' }],
  },
  {
    name: '영어 원형·발음·빈도 데이터(@langle/en)', version: '2026.1205.0', license: 'CC BY-SA 4.0', holder: 'Wiktionary 기여자 외(LICENSE 참고)', dir: 'dict',
    files: [{ label: 'CC BY-SA 4.0', path: 'vendor/dict/en/LICENSE' }],
    links: [{ label: 'creativecommons.org/licenses/by-sa/4.0', url: 'https://creativecommons.org/licenses/by-sa/4.0/' }],
  },
]);

/** 라이선스 전문을 읽어 시트로 보여 준다(원문 그대로, textContent). */
async function showText(name, f) {
  let text;
  try {
    const res = await fetch(f.path);
    if (!res.ok) throw new Error(String(res.status));
    text = await res.text();
  } catch {
    toast(t('lic.loadFailed'));
    return;
  }
  openSheet({ title: `${name} · ${f.label}`, content: h('pre', { class: 'license-text', tabindex: 0 }, text), items: [], closeLabel: t('common.close') });
}

const link = (l) => h('a', { href: l.url, target: '_blank', rel: 'noopener noreferrer' }, l.label);

/** 구성 요소 카드. */
function card(p) {
  return h('li', { class: 'card license-item' },
    h('h2', null, p.name),
    h('dl', { class: 'license-meta' },
      h('dt', null, t('lic.version')), h('dd', null, p.version),
      h('dt', null, t('lic.license')), h('dd', null, p.license),
      h('dt', null, t('lic.holder')), h('dd', null, p.holder),
      h('dt', null, t('lic.source')), h('dd', { class: 'license-links' }, p.links.map(link))),
    p.noteKey ? h('p', { class: 'small', style: 'margin: 0' }, t(p.noteKey)) : null,
    p.files.length ? h('div', { class: 'row', style: 'gap: 8px; flex-wrap: wrap' },
      p.files.map((f) => h('button', { class: 'btn', style: 'min-height: 40px', onClick: () => showText(p.name, f) }, t('lic.view', { label: f.label })))) : null);
}

/** @param {HTMLElement} main */
export function renderLicenses(main) {
  const models = MODEL_CATALOG.map((m) => ({
    name: `${m.name} (${t(m.kind === 'tts' ? 'lic.modelTts' : 'lic.modelStt')})`, version: m.version, license: m.license, holder: m.source,
    files: [], links: [{ label: t('lic.modelCard'), url: m.sourceUrl }],
  }));
  replaceChildren(main, appBar({ title: t('lic.title'), back: '#/settings' }),
    h('div', { class: 'page' },
      h('p', { class: 'small muted', style: 'margin: 0' }, t('lic.intro')),
      h('h2', { class: 'license-group' }, t('lic.bundled')),
      h('ul', { class: 'license-list' }, THIRD_PARTY.map(card)),
      h('h2', { class: 'license-group' }, t('lic.models')),
      h('p', { class: 'small muted', style: 'margin: 0' }, t('lic.modelsHint')),
      h('ul', { class: 'license-list' }, models.map(card))),
  );
}
