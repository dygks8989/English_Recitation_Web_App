/**
 * TXT 인코딩 자동 판별과 디코딩(SRS-EXT-001): UTF-8, UTF-8 BOM, UTF-16LE/BE, CP949.
 *
 * 처리 로직:
 * 1. BOM이 있으면 그대로 따른다(EF BB BF = UTF-8, FF FE = UTF-16LE, FE FF = UTF-16BE).
 * 2. BOM이 없으면 짝수·홀수 위치의 NUL 바이트 비율로 UTF-16을 추정한다(영문 위주 텍스트는 한쪽에 NUL이 몰림).
 * 3. 그다음 UTF-8로 엄격(fatal) 디코딩해 보고, 실패하면 CP949(euc-kr 레이블, WHATWG 기준 CP949 상위집합)로 연다.
 * 4. CP949로도 대체 문자(U+FFFD)가 나오면 판별 실패로 본다.
 */

/**
 * @param {Uint8Array} b
 * @returns {{ text: string, encoding: 'utf-8'|'utf-8-bom'|'utf-16le'|'utf-16be'|'cp949' } | null} 판별 실패 시 null
 */
export function decodeText(b) {
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return { text: new TextDecoder('utf-8').decode(b.subarray(3)), encoding: 'utf-8-bom' };
  if (b[0] === 0xff && b[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(b.subarray(2)), encoding: 'utf-16le' };
  if (b[0] === 0xfe && b[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(b.subarray(2)), encoding: 'utf-16be' };
  const sample = b.subarray(0, Math.min(b.length, 4096));
  let evenNul = 0, oddNul = 0;
  for (let i = 0; i < sample.length; i++) if (sample[i] === 0) (i % 2 ? oddNul++ : evenNul++);
  const half = sample.length / 2;
  if (half >= 1 && oddNul / half > 0.3 && evenNul / half < 0.05) return { text: new TextDecoder('utf-16le').decode(b), encoding: 'utf-16le' };
  if (half >= 1 && evenNul / half > 0.3 && oddNul / half < 0.05) return { text: new TextDecoder('utf-16be').decode(b), encoding: 'utf-16be' };
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(b), encoding: 'utf-8' };
  } catch { /* UTF-8 아님 */ }
  const text = new TextDecoder('euc-kr').decode(b);
  if (text.includes('�')) return null;
  return { text, encoding: 'cp949' };
}

/** NUL 바이트 비율(SRS-DOC-004 TXT 판정: 1% 미만). UTF-16은 BOM 또는 짝 패턴으로 먼저 걸러낸다. */
export function nulRatio(b) {
  const n = Math.min(b.length, 65536);
  if (!n) return 0;
  let z = 0;
  for (let i = 0; i < n; i++) if (b[i] === 0) z++;
  return z / n;
}
