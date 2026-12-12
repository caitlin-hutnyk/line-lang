// aishare.js: an AI answer table in shared memory for the line checker's worker pool (draft, 2026-11-28).
// The AI's answers are pure functions of their keys (prove.js model(): snapshot content id + HP + dice; aimemo.js: the inputs' content),
// so any thread may use any other's. Today a worker's new answers reach the others through the main thread (5 structured clones per batch,
// delivered only when the receiving worker's event loop is free), so workers often compute the same answer at once. Here a worker writes
// an answer once into shared memory and every thread (workers and the main thread) can read it at once.
// Layout: SLOTS open-addressing slots of 5 Int32 [state, h1, h2, off, len] (state 0 empty, 1 being written, 2 ready) + an arena of bytes
// (key bytes then the v8.serialize() bytes of the value; v8 serialization keeps -0, NaN, undefined: the value read back equals the one
// written, as structured clone does). Full table or arena: put() returns false (the caller keeps its answer locally, as before).
'use strict';
const v8 = require('v8');
const HDR = 4;   // Int32 header: [arenaTop, puts, full, gen]
function create(slotsLog2 = 18, arenaBytes = 64 << 20) {
  const slots = 1 << slotsLog2;
  return {slotsLog2, idx: new SharedArrayBuffer((HDR + slots * 5) * 4), arena: new SharedArrayBuffer(arenaBytes)};
}
function attach(sh) {
  const I = new Int32Array(sh.idx), A = new Uint8Array(sh.arena), mask = (1 << sh.slotsLog2) - 1, cap = A.length;
  const hash = k => { let h1 = 0x811c9dc5 | 0, h2 = 0x01000193 ^ k.length; for (let i = 0; i < k.length; i++) { const c = k.charCodeAt(i); h1 = Math.imul(h1 ^ c, 16777619); h2 = Math.imul(h2 ^ c, 2246822519) ^ (h2 >>> 13); } return [h1 | 0, (h2 ^ (h2 >>> 16)) | 0]; };
  const keyAt = (off, n) => { let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(A[off + i]); return s; };   // keys are ASCII (ids, digits, base64, \u0001)
  const ascii = k => { for (let i = 0; i < k.length; i++) if (k.charCodeAt(i) > 127) return false; return true; };
  function get(k) {
    const [h1, h2] = hash(k); let i = h1 & mask;
    for (let probe = 0; probe <= mask; probe++, i = (i + 1) & mask) { const b = HDR + i * 5, st = Atomics.load(I, b); if (st === 0) return undefined;
      if (st !== 2 || I[b + 1] !== h1 || I[b + 2] !== h2) continue;
      const off = I[b + 3], len = I[b + 4], kl = A[off] | (A[off + 1] << 8); if (kl !== k.length || keyAt(off + 2, kl) !== k) continue;
      const vo = off + 2 + kl; return v8.deserialize(Buffer.from(A.buffer, vo, len - 2 - kl)); }
    return undefined;
  }
  function put(k, v) {
    if (k.length > 65535 || !ascii(k) || Atomics.load(I, 2)) return false;
    const val = v8.serialize(v), len = 2 + k.length + val.length, off = Atomics.add(I, 0, (len + 7) & ~7);
    if (off + len > cap) { Atomics.store(I, 2, 1); return false; }
    A[off] = k.length & 255; A[off + 1] = k.length >> 8; for (let j = 0; j < k.length; j++) A[off + 2 + j] = k.charCodeAt(j); A.set(val, off + 2 + k.length);
    const [h1, h2] = hash(k); let i = h1 & mask;
    for (let probe = 0; probe < (mask >> 1); probe++, i = (i + 1) & mask) { const b = HDR + i * 5;
      if (Atomics.compareExchange(I, b, 0, 1) === 0) { I[b + 1] = h1; I[b + 2] = h2; I[b + 3] = off; I[b + 4] = len; Atomics.store(I, b, 2); Atomics.add(I, 1, 1); return true; } }
    Atomics.store(I, 2, 1); return false;   // half the slots probed: treat as full
  }
  // only while no thread reads or writes (between requests: the pool is idle)
  const reset = () => { I.fill(0); };
  const stats = () => ({bytes: Atomics.load(I, 0), puts: Atomics.load(I, 1), full: Atomics.load(I, 2), cap});
  return {get, put, reset, stats};
}
module.exports = {create, attach};
