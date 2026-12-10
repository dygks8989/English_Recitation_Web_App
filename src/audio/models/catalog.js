/**
 * 기기 내 음성 모델 목록(SRS-ITF-016). 상업 이용 제한이 없는 무료 라이선스 모델만 둔다.
 *
 * TTS: Piper 음성(rhasspy/piper-voices v1.0.0, Hugging Face). 모델 카드(MODEL_CARD) 기준으로
 * 데이터셋 라이선스가 퍼블릭 도메인이고 처음부터(from scratch) 학습한 음성만 골랐다
 * (lessac 음성에서 미세 조정한 모델은 lessac 데이터셋 라이선스 문제로 제외).
 * sha256은 Hugging Face LFS oid(= 파일 SHA-256)와 내려받은 파일로 대조해 확인한 값이다.
 *
 * Kokoro-82M v1.0(hexgrad, Apache-2.0) 8비트 양자화 ONNX(onnx-community, 커밋 고정): 하나의 모델에
 * 음성 스타일(voices/*.bin, 각 510×256 float32)을 바꿔 여러 목소리를 낸다. 억양·리듬이 Piper보다 자연스럽다
 * (PC 4스레드 기준 합성 시간/음성 길이 ≈ 0.5, 1스레드 ≈ 1.4). voices의 품질 등급(A~C)이 높은 것만 골랐다.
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
 * @property {object} [engine] STT 디코딩 설정(kind·tokenizer·start·eos·maxTokens·tokensPerSec) / TTS 엔진(kind: 'kokoro', sampleRate)
 * @property {{ id: string, name: string, locale: string, gender: 'female'|'male' }[]} [voices] 한 모델에 든 여러 목소리(Kokoro)
 */

const KOKORO = 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231';
const KOKORO_VOICES = [
  ['af_heart', 'Heart', 'en-US', 'female', 'd583ccff3cdca2f7fae535cb998ac07e9fcb90f09737b9a41fa2734ec44a8f0b'],
  ['af_bella', 'Bella', 'en-US', 'female', 'f69d836209b78eb8c66e75e3cda491e26ea838a3674257e9d4e5703cbaf55c8b'],
  ['af_nicole', 'Nicole', 'en-US', 'female', 'cd2191ab31b914ed7b318416b0e4440fdf392ddad9106a060819aa600a64f59a'],
  ['am_michael', 'Michael', 'en-US', 'male', '1d1f21dd8da39c30705cd4c75d039d265e9bc4a2a93ed09bc9e1b1225eb95ba1'],
  ['am_fenrir', 'Fenrir', 'en-US', 'male', 'c27989f741f7ee34d273a39d8a595cc0837d35f5ced9a29b7cc162614616df43'],
  ['bf_emma', 'Emma', 'en-GB', 'female', '669fe0647f9dd04fcab92f1439a40eeb4c8b4ab1f82e4996fe3d918ce4a63b73'],
  ['bm_george', 'George', 'en-GB', 'male', 'c4b235a4c1f2cd3b939fed08b899ce9385638b763f7b73a59616c4fc9bd6c9bc'],
];

const MOONSHINE = 'https://huggingface.co/onnx-community/moonshine-tiny-ONNX/resolve/a6da1241cd305dcd64eab1edbd615f2bb9aabb95';

/** @type {ModelEntry[]} */
export const MODEL_CATALOG = Object.freeze([
  {
    id: 'kokoro-82m-v1.0-q8', kind: 'tts', name: 'Kokoro', locale: 'en-US', gender: null, version: 'Kokoro-82M v1.0 (onnx-community 1939ad2)',
    license: 'Apache-2.0 (hexgrad)', source: 'Kokoro-82M (hexgrad), ONNX: onnx-community', sourceUrl: 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX',
    files: [
      { url: `${KOKORO}/onnx/model_quantized.onnx`, size: 92361116, sha256: 'fbae9257e1e05ffc727e951ef9b9c98418e6d79f1c9b6b13bd59f5c9028a1478' },
      { url: `${KOKORO}/tokenizer.json`, size: 3497, sha256: '77a02c8e164413299b4b4c403b14f8e0e1c1b727db4d46a09d6327b861060a34' },
      ...KOKORO_VOICES.map(([id, , , , sha256]) => ({ url: `${KOKORO}/voices/${id}.bin`, size: 522240, sha256 })),
    ],
    engine: { kind: 'kokoro', sampleRate: 24000 },
    voices: KOKORO_VOICES.map(([id, name, locale, gender]) => ({ id, name, locale, gender })),
  },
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
  },
]);

/** 모델 전체 크기(바이트). @param {ModelEntry} m */
export const modelSize = (m) => m.files.reduce((s, f) => s + f.size, 0);

/** ID로 목록 항목 찾기. @param {string} id */
export const findModel = (id) => MODEL_CATALOG.find((m) => m.id === id) || null;
