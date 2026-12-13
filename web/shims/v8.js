// node:v8 for the browser. serialize / deserialize: a tagged binary format with the round trip structured clone (and v8.serialize) give:
// -0, NaN, undefined, array holes, Map, Set, Date, BigInt, typed arrays, shared references kept. Not v8's own bytes: only this
// runtime reads them back (the checker's shared AI table, tool/checker/aishare.js). Heap figures: rough (performance.memory, Chrome only).
const heap = () => { const m = typeof performance !== 'undefined' && performance.memory; return m ? m.usedJSHeapSize : 0; };
const TA = [Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array, BigInt64Array, BigUint64Array];
const T = { undef: 0, nul: 1, f: 2, t: 3, num: 4, str: 5, arr: 6, obj: 7, map: 8, set: 9, date: 10, big: 11, ta: 12, ref: 13, ab: 14, int: 15, hole: 16 };
function serialize(v) {
  let buf = new Uint8Array(256), dv = new DataView(buf.buffer), n = 0; const seen = new Map();
  const need = k => { if (n + k <= buf.length) return; let m = buf.length * 2; while (m < n + k) m *= 2; const b = new Uint8Array(m); b.set(buf); buf = b; dv = new DataView(buf.buffer); };
  const u8 = x => { need(1); buf[n++] = x; }, u32 = x => { need(4); dv.setUint32(n, x, true); n += 4; }, f64 = x => { need(8); dv.setFloat64(n, x, true); n += 8; };
  const str = s => { u32(s.length); need(2 * s.length); for (let i = 0; i < s.length; i++) { dv.setUint16(n, s.charCodeAt(i), true); n += 2; } };
  const bytes = (b, off, len) => { u32(len); need(len); buf.set(new Uint8Array(b, off, len), n); n += len; };
  const w = x => {
    if (x === undefined) return u8(T.undef); if (x === null) return u8(T.nul); if (x === true) return u8(T.t); if (x === false) return u8(T.f);
    const ty = typeof x;
    if (ty === 'number') { if ((x | 0) === x && !Object.is(x, -0)) { u8(T.int); need(4); dv.setInt32(n, x, true); n += 4; return; } u8(T.num); return f64(x); }
    if (ty === 'string') { u8(T.str); return str(x); }
    if (ty === 'bigint') { u8(T.big); return str(x.toString()); }
    if (ty !== 'object') throw new Error(`v8.serialize: ${ty} could not be cloned`);
    if (seen.has(x)) { u8(T.ref); return u32(seen.get(x)); } seen.set(x, seen.size);
    if (Array.isArray(x)) { u8(T.arr); u32(x.length); for (let i = 0; i < x.length; i++) { if (i in x) w(x[i]); else u8(T.hole); } return; }
    if (x instanceof Map) { u8(T.map); u32(x.size); for (const [k, val] of x) { w(k); w(val); } return; }
    if (x instanceof Set) { u8(T.set); u32(x.size); for (const k of x) w(k); return; }
    if (x instanceof Date) { u8(T.date); return f64(x.getTime()); }
    if (ArrayBuffer.isView(x) && !(x instanceof DataView)) { const k = TA.findIndex(C => x instanceof C); u8(T.ta); u8(k); return bytes(x.buffer, x.byteOffset, x.byteLength); }
    if (x instanceof ArrayBuffer || (typeof SharedArrayBuffer !== 'undefined' && x instanceof SharedArrayBuffer)) { u8(T.ab); return bytes(x, 0, x.byteLength); }
    const ks = Object.keys(x); u8(T.obj); u32(ks.length); for (const k of ks) { str(k); w(x[k]); }
  };
  w(v); const B = globalThis.Buffer; return B ? B.from(buf.buffer, 0, n) : buf.subarray(0, n);
}
function deserialize(b) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength); let n = 0; const refs = [];
  const u8 = () => dv.getUint8(n++), u32 = () => { const x = dv.getUint32(n, true); n += 4; return x; }, f64 = () => { const x = dv.getFloat64(n, true); n += 8; return x; };
  const str = () => { const len = u32(); let s = ''; for (let i = 0; i < len; i += 4096) { const c = []; for (let j = i; j < Math.min(len, i + 4096); j++) { c.push(dv.getUint16(n, true)); n += 2; } s += String.fromCharCode.apply(null, c); } return s; };
  const bytes = () => { const len = u32(), out = new ArrayBuffer(len); new Uint8Array(out).set(new Uint8Array(b.buffer, b.byteOffset + n, len)); n += len; return out; };
  const r = () => {
    const t = u8();
    switch (t) {
      case T.undef: return undefined; case T.nul: return null; case T.t: return true; case T.f: return false;
      case T.int: { const x = dv.getInt32(n, true); n += 4; return x; }
      case T.num: return f64(); case T.str: return str(); case T.big: return BigInt(str());
      case T.ref: return refs[u32()];
      case T.arr: { const len = u32(), a = new Array(len); refs.push(a); for (let i = 0; i < len; i++) { if (dv.getUint8(n) === T.hole) n++; else a[i] = r(); } return a; }
      case T.map: { const m = new Map(); refs.push(m); const len = u32(); for (let i = 0; i < len; i++) { const k = r(); m.set(k, r()); } return m; }
      case T.set: { const s = new Set(); refs.push(s); const len = u32(); for (let i = 0; i < len; i++) s.add(r()); return s; }
      case T.date: { const d = new Date(f64()); refs.push(d); return d; }
      case T.ta: { const C = TA[u8()], ab = bytes(), a = new C(ab); refs.push(a); return a; }
      case T.ab: { const ab = bytes(); refs.push(ab); return ab; }
      case T.obj: { const o = {}; refs.push(o); const len = u32(); for (let i = 0; i < len; i++) { const k = str(); o[k] = r(); } return o; }
      default: throw new Error('v8.deserialize: bad data (tag ' + t + ')');
    }
  };
  return r();
}
module.exports = {
  serialize, deserialize,
  getHeapStatistics: () => ({ used_heap_size: heap(), total_heap_size: heap(), heap_size_limit: 4e9, total_available_size: 4e9, external_memory: 0, malloced_memory: 0 }),
  getHeapSpaceStatistics: () => [], setFlagsFromString: () => {}
};
