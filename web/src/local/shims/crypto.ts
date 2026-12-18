// Synchronous SHA-1, enough of node:crypto for the server code's cache keys. It must match Node byte for byte, or
// the static site would miss every saved run.
function sha1(bytes: Uint8Array): Uint8Array {
  const ml = bytes.length;
  const withPad = ((ml + 9 + 63) >> 6) << 6;
  const m = new Uint8Array(withPad);
  m.set(bytes); m[ml] = 0x80;
  const dv = new DataView(m.buffer);
  dv.setUint32(withPad - 8, Math.floor((ml * 8) / 2 ** 32)); dv.setUint32(withPad - 4, (ml * 8) >>> 0);
  let h0 = 0x67452301, h1 = 0xefcdab89, h2 = 0x98badcfe, h3 = 0x10325476, h4 = 0xc3d2e1f0;
  const w = new Uint32Array(80);
  for (let off = 0; off < withPad; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4);
    for (let i = 16; i < 80; i++) { const x = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]; w[i] = (x << 1) | (x >>> 31); }
    let a = h0, b = h1, c = h2, d = h3, e = h4;
    for (let i = 0; i < 80; i++) {
      const [f, k] = i < 20 ? [(b & c) | (~b & d), 0x5a827999] : i < 40 ? [b ^ c ^ d, 0x6ed9eba1] : i < 60 ? [(b & c) | (b & d) | (c & d), 0x8f1bbcdc] : [b ^ c ^ d, 0xca62c1d6];
      const t = (((a << 5) | (a >>> 27)) + f + e + k + w[i]) >>> 0;
      e = d; d = c; c = (b << 30) | (b >>> 2); b = a; a = t;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0; h4 = (h4 + e) >>> 0;
  }
  const out = new Uint8Array(20);
  const odv = new DataView(out.buffer);
  [h0, h1, h2, h3, h4].forEach((h, i) => odv.setUint32(i * 4, h));
  return out;
}

class Hash {
  private parts: Uint8Array[] = [];
  constructor(algo: string) { if (algo !== 'sha1') throw new Error(`only sha1 is available here, not ${algo}`); }
  update(data: string | Uint8Array) { this.parts.push(typeof data === 'string' ? new TextEncoder().encode(data) : data); return this; }
  digest(): Uint8Array;
  digest(enc: 'hex'): string;
  digest(enc?: 'hex'): string | Uint8Array {
    const all = new Uint8Array(this.parts.reduce((n, p) => n + p.length, 0));
    let o = 0; for (const p of this.parts) { all.set(p, o); o += p.length; }
    const d = sha1(all);
    return enc === 'hex' ? [...d].map((b) => b.toString(16).padStart(2, '0')).join('') : d;
  }
}
export const createHash = (algo: string) => new Hash(algo);
export default { createHash };
