const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/**
 * Pure Uint8Array <-> base64 helpers with zero DOM (btoa/atob) or Node (Buffer) globals,
 * safe across Node.js, Web Workers, and browsers.
 */
export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = i + 1 < bytes.length ? bytes[i + 1]! : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2]! : 0;
    const triple = (a << 16) | (b << 8) | c;
    out += ALPHABET[(triple >> 18) & 0x3f]!;
    out += ALPHABET[(triple >> 12) & 0x3f]!;
    out += i + 1 < bytes.length ? ALPHABET[(triple >> 6) & 0x3f]! : '=';
    out += i + 2 < bytes.length ? ALPHABET[triple & 0x3f]! : '=';
  }
  return out;
}

export function base64ToBytes(encoded: string): Uint8Array {
  const clean = encoded.replace(/\s+/g, '');
  if (clean.length === 0) return new Uint8Array(0);
  if (clean.length % 4 !== 0) {
    throw new Error('Invalid base64 string length');
  }

  let padding = 0;
  if (clean.endsWith('==')) padding = 2;
  else if (clean.endsWith('=')) padding = 1;

  const byteLen = (clean.length / 4) * 3 - padding;
  const out = new Uint8Array(byteLen);

  let outIdx = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = ALPHABET.indexOf(clean[i]!);
    const c1 = ALPHABET.indexOf(clean[i + 1]!);
    const c2 = clean[i + 2] === '=' ? 0 : ALPHABET.indexOf(clean[i + 2]!);
    const c3 = clean[i + 3] === '=' ? 0 : ALPHABET.indexOf(clean[i + 3]!);
    if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) {
      throw new Error('Invalid base64 character');
    }
    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (outIdx < byteLen) out[outIdx++] = (triple >> 16) & 0xff;
    if (outIdx < byteLen) out[outIdx++] = (triple >> 8) & 0xff;
    if (outIdx < byteLen) out[outIdx++] = triple & 0xff;
  }
  return out;
}
