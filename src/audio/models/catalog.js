/**
 * 기기 내 음성 모델 목록(SRS-ITF-016). 상업 이용 제한이 없는 무료 라이선스 모델만 둔다.
 *
 * TTS: Piper 음성(rhasspy/piper-voices v1.0.0, Hugging Face). 모델 카드(MODEL_CARD) 기준으로
 * 데이터셋 라이선스가 퍼블릭 도메인이고 처음부터(from scratch) 학습한 음성만 골랐다
 * (lessac 음성에서 미세 조정한 모델은 lessac 데이터셋 라이선스 문제로 제외).
 * sha256은 Hugging Face LFS oid(= 파일 SHA-256)와 내려받은 파일로 대조해 확인한 값이다.
 *
 * 파일 순서는 모델·토크나이저(문자 → ID 표)·음성 스타일이다.
 *
 * STT: Moonshine tiny(Useful Sensors, MIT) 8비트 양자화 ONNX(onnx-community, 커밋 고정).
 * Whisper tiny.en(Apache-2.0)과 PC에서 비교해 골랐다(시험 음성 121개: 단어 오류율 5.8% vs 6.2%,
 * 잡음 9.9% vs 9.7%, 처리 시간/녹음 길이 0.08 vs 0.58, 크기 32MB vs 44MB).
 * 파일 순서는 인코더·디코더(merged)·토크나이저이고, engine은 워커의 디코딩 설정이다.
 */

const HF = 'https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en';

/**
 * @typedef {{ url: string, size: number, sha256: string }} ModelFile
 * @typedef {object} ModelEntry
 * @property {string} id 모델 ID(VoiceModel.id)
 * @property {'tts'|'stt'} kind 용도
 * @property {string} name 표시 이름
 * @property {string} locale 억양(en-US·en-GB)
 * @property {'female'|'male'} gender
 * @property {string} version
 * @property {string} license 라이선스(표시용)
 * @property {string} source 출처(표시용)
 * @property {string} sourceUrl 출처 URL
 * @property {ModelFile[]} files 내려받을 파일(첫 파일이 모델 본체)
 * @property {object} [engine] STT 디코딩 설정(kind·tokenizer·start·eos·maxTokens·tokensPerSec)
 * @property {number} [rank] STT: 여러 개 설치되어 있으면 큰 값(더 정확한 모델)을 쓴다
 * @property {string} [noteKey] 목록에 보일 한 줄 설명(ko.json 키)
 */

const MOONSHINE = 'https://huggingface.co/onnx-community/moonshine-tiny-ONNX/resolve/a6da1241cd305dcd64eab1edbd615f2bb9aabb95';
const MOONSHINE_BASE = 'https://huggingface.co/onnx-community/moonshine-base-ONNX/resolve/b1e9b6aae3c3c7298f10c3798393fdf38e8fbbad';

/** @type {ModelEntry[]} */
export const MODEL_CATALOG = Object.freeze([
  {
    id: 'piper-en_US-ljspeech-medium', kind: 'tts', name: 'LJSpeech', locale: 'en-US', gender: 'female', version: 'piper-voices 1.0.0',
    license: 'Public domain (LJ Speech)', source: 'Piper (rhasspy/piper-voices), Bryce Beattie', sourceUrl: 'https://huggingface.co/rhasspy/piper-voices/tree/v1.0.0/en/en_US/ljspeech/medium',
    files: [
      { url: `${HF}/en_US/ljspeech/medium/en_US-ljspeech-medium.onnx`, size: 63531379, sha256: '6f52a751e2349abe7a76735eb09dc1875298c77ea2342ffd2fef79ff81b87f22' },
      { url: `${HF}/en_US/ljspeech/medium/en_US-ljspeech-medium.onnx.json`, size: 4972, sha256: '141d612cc0a95ed7efc1ca936b845c2364967f2e9217c5dbfcf69fc4d6c65860' },
    ],
  },
  {
    id: 'piper-en_US-norman-medium', kind: 'tts', name: 'Norman', locale: 'en-US', gender: 'male', version: 'piper-voices 1.0.0',
    license: 'Public domain (LibriVox)', source: 'Piper (rhasspy/piper-voices), Bryce Beattie', sourceUrl: 'https://huggingface.co/rhasspy/piper-voices/tree/v1.0.0/en/en_US/norman/medium',
    files: [
      { url: `${HF}/en_US/norman/medium/en_US-norman-medium.onnx`, size: 63531379, sha256: 'b9739443232a80a59c7d18810dd856899bf16a7964725f5ab81ea49b1351cb71' },
      { url: `${HF}/en_US/norman/medium/en_US-norman-medium.onnx.json`, size: 4968, sha256: '6c2db7f558a4a8deb9fe822583c1c5105f6c4e834dd0f9de8ad17a888ee9fe1d' },
    ],
  },
  {
    id: 'piper-en_GB-cori-medium', kind: 'tts', name: 'Cori', locale: 'en-GB', gender: 'female', version: 'piper-voices 1.0.0',
    license: 'Public domain (LibriVox)', source: 'Piper (rhasspy/piper-voices), Bryce Beattie', sourceUrl: 'https://huggingface.co/rhasspy/piper-voices/tree/v1.0.0/en/en_GB/cori/medium',
    files: [
      { url: `${HF}/en_GB/cori/medium/en_GB-cori-medium.onnx`, size: 63531379, sha256: '1899f98e5fb8310154f3c2973f4b8a929ba7245e722b3d3a85680b833d95f10d' },
      { url: `${HF}/en_GB/cori/medium/en_GB-cori-medium.onnx.json`, size: 4966, sha256: 'e262c16d7f192f69d4edd6b4ef8a5915379e67495fcc402f1ab15eeb33da3d36' },
    ],
  },
  {
    id: 'moonshine-tiny-en-q8', kind: 'stt', name: 'Moonshine tiny', locale: 'en', gender: null, version: 'onnx-community a6da124',
    license: 'MIT (Useful Sensors)', source: 'Moonshine (Useful Sensors), ONNX: onnx-community', sourceUrl: 'https://huggingface.co/onnx-community/moonshine-tiny-ONNX',
    files: [
      { url: `${MOONSHINE}/onnx/encoder_model_quantized.onnx`, size: 7937661, sha256: 'c6fc4b7bc5af75c0591fd157a1f3829b533d18e9769a888fd95a62e470dd4f4a' },
      { url: `${MOONSHINE}/onnx/decoder_model_merged_quantized.onnx`, size: 20243286, sha256: 'eed87831c3a6103534aae7d47a5d485025c659a1323901513961c39fe8a1a367' },
      { url: `${MOONSHINE}/tokenizer.json`, size: 3761754, sha256: '7b913404bdd039af4756783218af4440bc07fb7d6d8258d677e34f95b3ec416f' },
    ],
    engine: { kind: 'moonshine', tokenizer: 'sentencepiece', start: [1], eos: 2, maxTokens: 194, tokensPerSec: 6.5 },
    rank: 1, noteKey: 'voiceModel.note.sttTiny',
  },
  // Moonshine base(q8, 67MB): 실제 사람 음성(LibriSpeech 표본 73문장, 8분) WER 8.7%(tiny 10.0%, Whisper base.en 9.8%),
  // PC 처리 시간 ÷ 음성 길이 0.15(tiny 0.07, Whisper base.en 0.6). 설치되어 있으면 tiny보다 먼저 쓴다(rank).
  {
    id: 'moonshine-base-en-q8', kind: 'stt', name: 'Moonshine base', locale: 'en', gender: null, version: 'onnx-community b1e9b6a',
    license: 'MIT (Useful Sensors)', source: 'Moonshine (Useful Sensors), ONNX: onnx-community', sourceUrl: 'https://huggingface.co/onnx-community/moonshine-base-ONNX',
    files: [
      { url: `${MOONSHINE_BASE}/onnx/encoder_model_quantized.onnx`, size: 20513063, sha256: '1dd9ab0a7f987113d30affcba5a068d11c8f90fa0223caa3e491ade431ad9751' },
      { url: `${MOONSHINE_BASE}/onnx/decoder_model_merged_quantized.onnx`, size: 42498870, sha256: 'cc9f3cd6698a369c6008b41aa60aa3fb3322e7f03c9bdf19d8e6b7200afca4f3' },
      { url: `${MOONSHINE_BASE}/tokenizer.json`, size: 3761754, sha256: '7b913404bdd039af4756783218af4440bc07fb7d6d8258d677e34f95b3ec416f' },
    ],
    engine: { kind: 'moonshine', tokenizer: 'sentencepiece', start: [1], eos: 2, maxTokens: 194, tokensPerSec: 6.5 },
    rank: 2, noteKey: 'voiceModel.note.sttBase',
  },
]);

/** 모델 전체 크기(바이트). @param {ModelEntry} m */
export const modelSize = (m) => m.files.reduce((s, f) => s + f.size, 0);

/** ID로 목록 항목 찾기. @param {string} id */
export const findModel = (id) => MODEL_CATALOG.find((m) => m.id === id) || null;
