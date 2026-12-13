// createHash('md5' | 'sha1') with update(text) and digest('hex' | 'base64' | none): exact, so seeds and cache keys match Node's
const utf8 = s => new TextEncoder().encode(s);
const cat = parts => { const n = parts.reduce((a, p) => a + p.length, 0), out = new Uint8Array(n); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
const pad = (bytes, bigEndian) => {   // Merkle-Damgard padding to a multiple of 64 bytes, the bit length in the last 8
  const n = bytes.length, total = ((n + 9 + 63) >> 6) << 6, out = new Uint8Array(total); out.set(bytes); out[n] = 0x80;
  const bits = n * 8, lo = bits >>> 0, hi = Math.floor(bits / 0x100000000) >>> 0;
  for (let i = 0; i < 4; i++) { if (bigEndian) { out[total - 1 - i] = (lo >>> (8 * i)) & 255; out[total - 5 - i] = (hi >>> (8 * i)) & 255; } else { out[total - 8 + i] = (lo >>> (8 * i)) & 255; out[total - 4 + i] = (hi >>> (8 * i)) & 255; } }
  return out;
};
const rol = (x, c) => (x << c) | (x >>> (32 - c));
const S = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
const K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0);
function md5(bytes) {
  const m = pad(bytes, false); let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476; const M = new Array(16);
  for (let off = 0; off < m.length; off += 64) {
    for (let i = 0; i < 16; i++) M[i] = m[off + 4 * i] | (m[off + 4 * i + 1] << 8) | (m[off + 4 * i + 2] << 16) | (m[off + 4 * i + 3] << 24);
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i++) {
      let F, g;
      if (i < 16) { F = (B & C) | (~B & D); g = i; } else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; } else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; } else { F = C ^ (B | ~D); g = (7 * i) % 16; }
      F = (F + A + K[i] + M[g]) | 0; A = D; D = C; C = B; B = (B + rol(F, S[i])) | 0;
    }
    a0 = (a0 + A) | 0; b0 = (b0 + B) | 0; c0 = (c0 + C) | 0; d0 = (d0 + D) | 0;
  }
  const out = new Uint8Array(16); [a0, b0, c0, d0].forEach((w, j) => { for (let i = 0; i < 4; i++) out[4 * j + i] = (w >>> (8 * i)) & 255; }); return out;
}
function sha1(bytes) {
  const m = pad(bytes, true); let h0 = 0x67452301, h1 = 0xefcdab89, h2 = 0x98badcfe, h3 = 0x10325476, h4 = 0xc3d2e1f0; const W = new Array(80);
  for (let off = 0; off < m.length; off += 64) {
    for (let i = 0; i < 16; i++) W[i] = (m[off + 4 * i] << 24) | (m[off + 4 * i + 1] << 16) | (m[off + 4 * i + 2] << 8) | m[off + 4 * i + 3];
    for (let i = 16; i < 80; i++) W[i] = rol(W[i - 3] ^ W[i - 8] ^ W[i - 14] ^ W[i - 16], 1);
    let a = h0, b = h1, c = h2, d = h3, e = h4;
    for (let i = 0; i < 80; i++) {
      const f = i < 20 ? (b & c) | (~b & d) : i < 40 ? b ^ c ^ d : i < 60 ? (b & c) | (b & d) | (c & d) : b ^ c ^ d;
      const k = i < 20 ? 0x5a827999 : i < 40 ? 0x6ed9eba1 : i < 60 ? 0x8f1bbcdc : 0xca62c1d6;
      const t = (rol(a, 5) + f + e + k + W[i]) | 0; e = d; d = c; c = rol(b, 30); b = a; a = t;
    }
    h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0; h4 = (h4 + e) | 0;
  }
  const out = new Uint8Array(20); [h0, h1, h2, h3, h4].forEach((w, j) => { for (let i = 0; i < 4; i++) out[4 * j + i] = (w >>> (24 - 8 * i)) & 255; }); return out;
}
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const encode = (b, enc) => {
  if (enc === 'hex') return Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
  if (enc === 'base64') { let s = ''; for (let i = 0; i < b.length; i += 3) { const n = (b[i] << 16) | ((b[i + 1] || 0) << 8) | (b[i + 2] || 0); s += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (i + 1 < b.length ? B64[(n >> 6) & 63] : '=') + (i + 2 < b.length ? B64[n & 63] : '='); } return s; }
  return b;
};
exports.createHash = algo => {
  const f = { md5, sha1 }[String(algo).toLowerCase()]; if (!f) throw new Error('hash ' + algo + ' is not available in the browser');
  const parts = []; const h = { update(x) { parts.push(typeof x === 'string' ? utf8(x) : new Uint8Array(x)); return h; }, digest: enc => encode(f(cat(parts)), enc) }; return h;
};
exports.randomBytes = n => Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(n)));   // a Buffer, as Node's: .toString('base64' | 'hex') works
exports.randomUUID = () => globalThis.crypto.randomUUID();
exports.getRandomValues = a => globalThis.crypto.getRandomValues(a);
