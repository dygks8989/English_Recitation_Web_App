/**
 * 기기 내 음성 모델 목록(SRS-ITF-016). 상업 이용 제한이 없는 무료 라이선스 모델만 둔다.
 *
 * TTS: Piper 음성(rhasspy/piper-voices v1.0.0, Hugging Face). 모델 카드(MODEL_CARD) 기준으로
 * 데이터셋 라이선스가 퍼블릭 도메인이고 처음부터(from scratch) 학습한 음성만 골랐다
 * (lessac 음성에서 미세 조정한 모델은 lessac 데이터셋 라이선스 문제로 제외).
 * sha256은 Hugging Face LFS oid(= 파일 SHA-256)와 내려받은 파일로 대조해 확인한 값이다.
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
 */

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
]);

/** 모델 전체 크기(바이트). @param {ModelEntry} m */
export const modelSize = (m) => m.files.reduce((s, f) => s + f.size, 0);

/** ID로 목록 항목 찾기. @param {string} id */
export const findModel = (id) => MODEL_CATALOG.find((m) => m.id === id) || null;
