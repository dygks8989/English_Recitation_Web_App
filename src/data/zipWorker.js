/**
 * 백업 압축·해제 워커(SRS-PRF-004): CRC-32·deflate·SHA-256을 메인 스레드 밖에서 계산한다.
 * 메시지: { id, op: 'encode', bytes, compress } → { id, method, crc, size, data, sha256 }
 *         { id, op: 'decode', data, entry } → { id, bytes, sha256 } / 실패 시 { id, error: ZipError.cause }
 */
import { encodeEntry, decodeEntry, sha256Hex, ZipError } from './zip.js';

self.onmessage = async ({ data: m }) => {
  try {
    if (m.op === 'encode') {
      const sha256 = await sha256Hex(m.bytes);
      const r = await encodeEntry(m.bytes, m.compress);
      self.postMessage({ id: m.id, ...r, sha256 }, [r.data.buffer]);
    } else {
      const bytes = await decodeEntry(m.data, m.entry);
      const sha256 = await sha256Hex(bytes);
      self.postMessage({ id: m.id, bytes, sha256 }, [bytes.buffer]);
    }
  } catch (e) {
    self.postMessage({ id: m.id, error: e instanceof ZipError ? e.cause : 'corrupt' });
  }
};
