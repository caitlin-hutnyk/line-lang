// tool/checker/outrec.js: the checker's path outcomes ("outs", made by prove.js pop() and cutOut()) as compact records.
// A worker writes every out of one task's result into one SharedArrayBuffer (all numbers as float64, so every value is kept bit for bit,
// -0 and NaN included) beside a table of the strings and string lists they use (their sort keys, nearly all distinct, in a list of their own: K);
// the main thread keeps the buffer (STORE too) and reads the
// numbers through the accessors below. Before, each out came over as ~66 cloned objects: deserializing them, the scavenges that copied the
// survivors and the full marks of STORE (1.8 GB of them on Roxanne) were most of the main thread's time. Strings are interned on the main
// thread, so a next-state key (~1 KB, a few thousand distinct per check) is held once instead of once per out.
// RNB_PROVE_COMPACT_CHECK=1: workers send both; every record is decoded and compared with its object (key order, types, -0, the arrays an
// out shares between its own fields), and every accessor read on the main thread is compared with the same read of the object (throws).
'use strict';
const CHECK = process.env.RNB_PROVE_COMPACT_CHECK === '1';

// ---------- record layout (float64 units from the record's start b; the header's section offsets are relative to b) ----------
// [n, x...] is a number list; pairs: [n, lo0, hi0, lo1, hi1...]; a table index of -1: absent (or null where the field is null)
const H_N = 0, H_F = 1, H_W = 2, H_CW = 3, H_PT = 4, H_BOX = 5, H_FROM = 6, H_BASE = 7, H_RT = 8, H_RHP = 9, H_HG = 10, H_RG = 11, H_V = 12,
  H_KEY = 13, H_END = 14, H_ME = 15, H_FOE = 16, H_WHY = 17, H_ND = 18, H_EVT = 19, H_SK = 20, HS = 21;
const F_CUT = 1, F_MODEL = 2, F_FIN = 4, F_SHARE = 8;   // a cut out (cutOut); cw, vary, base, hg, rg (model mode); fin (a finished branch); from === box
// the key orders an out can have (pop: the out literal, response()'s fields in model mode, fin's Object.assign, then sk; cutOut, then sk)
const KN = ['evt', 'key', 'end', 'box', 'w', 'rep', 'me', 'foe', 'why', 'ptape', 'from', 'nd'], KM = ['cw', 'vary', 'base', 'hg', 'rg'];
const ORDERS = [[...KN, 'sk'], [...KN, ...KM, 'sk'], [...KN, ...KM, 'fin', 'sk']], KCUT = ['end', 'ptape', 'from', 'box', 'cw', 'vary', 'rg', 'hg', 'base', 'sk'];
const KREP = ['tape', 'hp'], KD = ['k', 'hp', 'lo', 'rolls'], KROLL = ['pos', 'a', 'to', 'tab'];
const bad = (what, o) => { throw new Error('outrec: unexpected out (' + what + '): ' + JSON.stringify(o).slice(0, 300)); };
const keysAre = (o, ks) => { const q = Object.keys(o); if (q.length !== ks.length) return false; for (let i = 0; i < ks.length; i++) if (q[i] !== ks[i]) return false; return true; };

// ---------- encoder (a worker; also the main thread when it runs tasks itself) ----------
let SC = new Float64Array(1 << 15), SN = 0;   // the scratch the records are written into, then copied into the result's buffer
const room = k => { if (SN + k > SC.length) { let c = SC.length * 2; while (c < SN + k) c *= 2; const a = new Float64Array(c); a.set(SC.subarray(0, SN)); SC = a; } };
const put = (x, what, o) => { if (typeof x !== 'number') bad(what, o); room(1); SC[SN++] = x; };
const nums = (a, what, o) => { if (!Array.isArray(a)) bad(what, o); const at = SN; room(a.length + 1); SC[SN++] = a.length; for (let i = 0; i < a.length; i++) { const x = a[i]; if (typeof x !== 'number' || !(i in a)) bad(what, o); SC[SN++] = x; } return at; };
const pairs = (a, what, o) => { if (!Array.isArray(a)) bad(what, o); const at = SN; room(2 * a.length + 1); SC[SN++] = a.length; for (let i = 0; i < a.length; i++) { const p = a[i]; if (!Array.isArray(p) || p.length !== 2 || typeof p[0] !== 'number' || typeof p[1] !== 'number') bad(what, o); SC[SN++] = p[0]; SC[SN++] = p[1]; } return at; };
const strList = a => Array.isArray(a) && a.every((s, i) => typeof s === 'string' && i in a);
class Enc {
  constructor() { SN = 0; this.S = []; this.K = []; this.sm = new Map(); this.lm = new Map(); }
  str(s, what, o) { if (typeof s !== 'string') bad(what, o); let i = this.sm.get(s); if (i === undefined) { this.sm.set(s, i = this.S.length); this.S.push(s); } return i; }
  list(a, what, o) { if (!strList(a)) bad(what, o); const k = JSON.stringify(a); let i = this.lm.get(k); if (i === undefined) { this.lm.set(k, i = this.S.length); this.S.push(a.slice()); } return i; }
  // one out; returns its offset b (from the buffer's start)
  out(o, cut) { const b = SN; room(HS); for (let i = 0; i < HS; i++) SC[SN++] = -1;
    const model = !cut && 'cw' in o, fin = !cut && 'fin' in o, share = o.from === o.box; if (!keysAre(o, cut ? KCUT : ORDERS[fin ? 2 : model ? 1 : 0])) bad('keys', o);
    if (fin && o.fin !== 1) bad('fin', o); const set = (h, at) => { SC[b + h] = at - b; };
    SC[b + H_F] = (cut ? F_CUT : 0) | (model ? F_MODEL : 0) | (fin ? F_FIN : 0) | (share ? F_SHARE : 0);
    if (!cut) { if (typeof o.w !== 'number') bad('w', o); SC[b + H_W] = o.w; }
    if (cut || model) { if (typeof o.cw !== 'number') bad('cw', o); SC[b + H_CW] = o.cw; }
    set(H_PT, nums(o.ptape, 'ptape', o)); const bx = pairs(o.box, 'box', o); set(H_BOX, bx); set(H_FROM, share ? bx : pairs(o.from, 'from', o));
    let rhp = null; if (!cut) { const r = o.rep; if (!r || typeof r !== 'object' || !keysAre(r, KREP)) bad('rep', o); set(H_RT, nums(r.tape, 'rep.tape', o)); set(H_RHP, nums(r.hp, 'rep.hp', o)); rhp = r.hp; }
    if (cut || model) { set(H_BASE, nums(o.base, 'base', o));
      const hg = o.hg; if (!Array.isArray(hg)) bad('hg', o); const hi = SN; room(hg.length + 1); SC[SN++] = hg.length; SN += hg.length; set(H_HG, hi);
      for (let t = 0; t < hg.length; t++) { const e = hg[t]; if (!Array.isArray(e) || e.length !== 3) bad('hg[]', o); SC[hi + 1 + t] = SN - b; put(e[0], 'hg.d', o); put(e[1], 'hg.l', o); nums(e[2], 'hg.v', o); }
      const rg = o.rg; if (!Array.isArray(rg)) bad('rg', o); const ri = SN; room(rg.length + 1); SC[SN++] = rg.length; SN += rg.length; set(H_RG, ri);
      for (let n = 0; n < rg.length; n++) { const e = rg[n]; if (!Array.isArray(e) || e.length !== 5) bad('rg[]', o); SC[ri + 1 + n] = SN - b; put(e[0], 'rg.a', o); put(e[1], 'rg.z', o); put(e[3], 'rg.j', o);
        if (e[2] === null) put(-1, 'rg.v', o); else nums(e[2], 'rg.v', o); if (e[4] === null) put(-1, 'rg.tab', o); else nums(e[4], 'rg.tab', o); }
      const vy = o.vary; if (!Array.isArray(vy)) bad('vary', o); const vi = SN; room(vy.length + 1); SC[SN++] = vy.length; SN += vy.length; set(H_V, vi);
      for (let k = 0; k < vy.length; k++) { const e = vy[k]; if (!Array.isArray(e) || e.length !== 4) bad('vary[]', o); SC[vi + 1 + k] = SN - b; put(e[0], 'vary.pos', o);
        if (Array.isArray(e[1])) { put(1, 'vary.v', o); nums(e[1], 'vary.v', o); } else { put(0, 'vary.v', o); put(e[1], 'vary.v', o); } put(e[2], 'vary.mid', o);
        const d = e[3]; if (d === null) { put(0, 'vary.d', o); continue; } if (!d || typeof d !== 'object' || Array.isArray(d) || !keysAre(d, KD)) bad('d', o);
        put(1, 'd', o); put(this.str(d.k, 'd.k', o), 'd.k', o); nums(d.hp, 'd.hp', o); if (d.lo === rhp) put(1, 'd.lo', o); else { put(0, 'd.lo', o); nums(d.lo, 'd.lo', o); }
        if (!Array.isArray(d.rolls)) bad('d.rolls', o); put(d.rolls.length, 'd.rolls', o);
        for (const r of d.rolls) { if (!r || typeof r !== 'object' || !keysAre(r, KROLL)) bad('roll', o); put(r.pos, 'roll.pos', o); put(r.a, 'roll.a', o); put(r.to, 'roll.to', o); nums(r.tab, 'roll.tab', o); } } }
    SC[b + H_END] = this.str(o.end, 'end', o); if (typeof o.sk !== 'string') bad('sk', o); SC[b + H_SK] = this.K.length; this.K.push(o.sk);
    if (!cut) { SC[b + H_KEY] = this.str(o.key, 'key', o); SC[b + H_ME] = this.str(o.me, 'me', o); SC[b + H_FOE] = this.str(o.foe, 'foe', o); SC[b + H_WHY] = this.list(o.why, 'why', o);
      SC[b + H_EVT] = o.evt === null ? -1 : this.list(o.evt, 'evt', o); SC[b + H_ND] = o.nd === null ? -1 : this.list(o.nd, 'nd', o); }
    SC[b + H_N] = SN - b; return b; }
  // the result's buffer (exactly the records' size), its string table and its sort keys
  done() { const sab = new SharedArrayBuffer(8 * Math.max(1, SN)), R = new Float64Array(sab); R.set(SC.subarray(0, SN)); return {R, S: this.S, K: this.K}; }
}
const enc = () => new Enc();

// ---------- decoder: a record as the object it was made from (the check, and readers that want the whole field) ----------
const hd = (R, b, h) => b + R[b + h];
const dnums = (R, at) => { const n = R[at], a = new Array(n); for (let i = 0; i < n; i++) a[i] = R[at + 1 + i]; return a; };
const dpairs = (R, at) => { const n = R[at], a = new Array(n); for (let i = 0; i < n; i++) a[i] = [R[at + 1 + 2 * i], R[at + 2 + 2 * i]]; return a; };
const dlist = x => (Array.isArray(x) ? x.slice() : x);
function dhg(R, b) { const at = hd(R, b, H_HG), n = R[at], a = new Array(n); for (let t = 0; t < n; t++) { const e = b + R[at + 1 + t]; a[t] = [R[e], R[e + 1], dnums(R, e + 2)]; } return a; }
function drg(R, b) { const at = hd(R, b, H_RG), n = R[at], a = new Array(n); for (let k = 0; k < n; k++) { let e = b + R[at + 1 + k]; const x = R[e], z = R[e + 1], j = R[e + 2]; e += 3; let v = null, tab = null;
    if (R[e] < 0) e++; else { v = dnums(R, e); e += 1 + R[e]; } if (R[e] >= 0) tab = dnums(R, e); a[k] = [x, z, v, j, tab]; } return a; }
function dvary(R, S, b, rhp) { const at = hd(R, b, H_V), n = R[at], a = new Array(n);
  for (let k = 0; k < n; k++) { let e = b + R[at + 1 + k]; const pos = R[e]; let v; if (R[e + 1] === 1) { v = dnums(R, e + 2); e += 3 + R[e + 2]; } else { v = R[e + 2]; e += 3; } const mid = R[e++];
    let d = null; if (R[e++] === 1) { const kk = S[R[e++]], hp = dnums(R, e); e += 1 + R[e]; let lo; if (R[e++] === 1) lo = rhp || dnums(R, hd(R, b, H_RHP)); else { lo = dnums(R, e); e += 1 + R[e]; }
      const nr = R[e++], rolls = new Array(nr); for (let r = 0; r < nr; r++) { const pos2 = R[e], a2 = R[e + 1], to = R[e + 2]; e += 3; const tab = dnums(R, e); e += 1 + R[e]; rolls[r] = {pos: pos2, a: a2, to, tab}; } d = {k: kk, hp, lo, rolls}; }
    a[k] = [pos, v, mid, d]; } return a; }
function decode(R, S, K, b) { const f = R[b + H_F], o = {};
  if (f & F_CUT) { o.end = S[R[b + H_END]]; o.ptape = dnums(R, hd(R, b, H_PT)); o.from = dpairs(R, hd(R, b, H_FROM)); o.box = f & F_SHARE ? o.from : dpairs(R, hd(R, b, H_BOX)); o.cw = R[b + H_CW];
    o.vary = dvary(R, S, b, null); o.rg = drg(R, b); o.hg = dhg(R, b); o.base = dnums(R, hd(R, b, H_BASE)); o.sk = K[R[b + H_SK]]; return o; }
  o.evt = R[b + H_EVT] < 0 ? null : dlist(S[R[b + H_EVT]]); o.key = S[R[b + H_KEY]]; o.end = S[R[b + H_END]]; o.box = dpairs(R, hd(R, b, H_BOX)); o.w = R[b + H_W];
  o.rep = {tape: dnums(R, hd(R, b, H_RT)), hp: dnums(R, hd(R, b, H_RHP))}; o.me = S[R[b + H_ME]]; o.foe = S[R[b + H_FOE]]; o.why = dlist(S[R[b + H_WHY]]); o.ptape = dnums(R, hd(R, b, H_PT));
  o.from = f & F_SHARE ? o.box : dpairs(R, hd(R, b, H_FROM)); o.nd = R[b + H_ND] < 0 ? null : dlist(S[R[b + H_ND]]);
  if (f & F_MODEL) { o.cw = R[b + H_CW]; o.vary = dvary(R, S, b, o.rep.hp); o.base = dnums(R, hd(R, b, H_BASE)); o.hg = dhg(R, b); o.rg = drg(R, b); }
  if (f & F_FIN) o.fin = 1; o.sk = K[R[b + H_SK]]; return o; }

// ---------- the main thread's out: a record handle with the strings the readers use as fields, and the fields the main thread sets ----------
// The numbers are only in the record: reading box, from, ptape... as fields throws, so a reader not moved to the accessors fails at once
class Out {
  constructor(R, S, K, b) { this.R = R; this.S = S; this.K = K; this.b = b; const f = R[b + H_F], cut = (f & F_CUT) !== 0;
    this.end = S[R[b + H_END]]; this.sk = K[R[b + H_SK]];
    this.evt = cut ? undefined : R[b + H_EVT] < 0 ? null : S[R[b + H_EVT]]; this.key = cut ? undefined : S[R[b + H_KEY]]; this.me = cut ? undefined : S[R[b + H_ME]]; this.foe = cut ? undefined : S[R[b + H_FOE]];
    this.why = cut ? undefined : S[R[b + H_WHY]]; this.nd = cut ? undefined : R[b + H_ND] < 0 ? null : S[R[b + H_ND]];
    this.p = undefined; this.parts = undefined; this.par = undefined; this.scope = undefined; this.to = undefined; this.rc = undefined; this.rs = undefined; this.PTA = undefined; this.VA = undefined; this.O = undefined; }
}
for (const k of ['box', 'from', 'base', 'ptape', 'rep', 'w', 'cw', 'vary', 'hg', 'rg', 'fin']) Object.defineProperty(Out.prototype, k, {get() { throw new Error('outrec: ' + k + ' of a record out is read through its accessor (outrec.js)'); }});

// ---------- interning (main thread): a result's table entries replaced by the process's copies of the same strings and lists ----------
// Bounded: past the bound the maps start again (a string kept by an older table stays valid; only its sharing is lost)
const IS = new Map(), IL = new Map(), IMAX = 200000;
function intern(S) { if (IS.size > IMAX) IS.clear(); if (IL.size > IMAX) IL.clear();
  for (let i = 0; i < S.length; i++) { const x = S[i];
    if (typeof x === 'string') { const y = IS.get(x); if (y === undefined) IS.set(x, x); else S[i] = y; }
    else { if (!Object.isFrozen(x)) for (let j = 0; j < x.length; j++) { const y = IS.get(x[j]); if (y === undefined) IS.set(x[j], x[j]); else x[j] = y; } const k = JSON.stringify(x), y = IL.get(k); if (y === undefined) IL.set(k, Object.freeze(x)); else S[i] = y; } }   // a frozen list was interned already: one list can sit in several tables (a disk record keeps the sharing)
  return S; }

// ---------- accessors: the reads on a record (REC), and the same reads on the object a record was made from (OBJ: the check's reference) ----------
const pt0 = o => hd(o.R, o.b, H_PT), bx0 = o => hd(o.R, o.b, H_BOX), fr0 = o => hd(o.R, o.b, H_FROM);
const hgE = (o, t) => o.b + o.R[hd(o.R, o.b, H_HG) + 1 + t], rgE = (o, n) => o.b + o.R[hd(o.R, o.b, H_RG) + 1 + n];
const rgTabAt = (R, e) => (R[e + 3] < 0 ? e + 4 : e + 4 + R[e + 3]);   // an rg entry's tab list ([n, x...] or -1)
const has = (o, f) => (o.R[o.b + H_F] & f) !== 0, modelish = o => (o.R[o.b + H_F] & (F_CUT | F_MODEL)) !== 0;
const REC = {
  PTN: o => o.R[pt0(o)], PTJ: (o, j) => { const at = pt0(o); return j >= 0 && j < o.R[at] ? o.R[at + 1 + j] : undefined; },
  PT: o => o.PTA || (o.PTA = dnums(o.R, pt0(o))),
  BXN: o => o.R[bx0(o)], BXL: (o, i) => { const at = bx0(o); if (!(i >= 0 && i < o.R[at])) throw new TypeError('outrec: box[' + i + ']'); return o.R[at + 1 + 2 * i]; }, BXH: (o, i) => { const at = bx0(o); if (!(i >= 0 && i < o.R[at])) throw new TypeError('outrec: box[' + i + ']'); return o.R[at + 2 + 2 * i]; },
  BOX: o => dpairs(o.R, bx0(o)), BOXLO: o => { const at = bx0(o), n = o.R[at], a = new Array(n); for (let i = 0; i < n; i++) a[i] = o.R[at + 1 + 2 * i]; return a; }, BOXHI: o => { const at = bx0(o), n = o.R[at], a = new Array(n); for (let i = 0; i < n; i++) a[i] = o.R[at + 2 + 2 * i]; return a; },
  INFROM: (o, h) => { const at = fr0(o), n = o.R[at]; for (let i = 0; i < n; i++) { const x = h[i]; if (!(x >= o.R[at + 1 + 2 * i] && x <= o.R[at + 2 + 2 * i])) return false; } return true; },   // = FROM(o).every((z, i) => h[i] >= z[0] && h[i] <= z[1]), no arrays made
  FRN: o => o.R[fr0(o)], FRL: (o, i) => { const at = fr0(o); if (!(i >= 0 && i < o.R[at])) throw new TypeError('outrec: from[' + i + ']'); return o.R[at + 1 + 2 * i]; }, FRH: (o, i) => { const at = fr0(o); if (!(i >= 0 && i < o.R[at])) throw new TypeError('outrec: from[' + i + ']'); return o.R[at + 2 + 2 * i]; },
  FROM: o => dpairs(o.R, fr0(o)), FROMLO: o => { const at = fr0(o), n = o.R[at], a = new Array(n); for (let i = 0; i < n; i++) a[i] = o.R[at + 1 + 2 * i]; return a; },
  BASE: o => (modelish(o) ? dnums(o.R, hd(o.R, o.b, H_BASE)) : undefined), BSN: o => o.R[hd(o.R, o.b, H_BASE)],
  REPHP: o => (has(o, F_CUT) ? undefined : dnums(o.R, hd(o.R, o.b, H_RHP))), REPTAPE: o => (has(o, F_CUT) ? undefined : dnums(o.R, hd(o.R, o.b, H_RT))),
  OUTW: o => (has(o, F_CUT) ? undefined : o.R[o.b + H_W]), CW: o => (modelish(o) ? o.R[o.b + H_CW] : undefined),
  VARY: o => (modelish(o) ? o.VA || (o.VA = dvary(o.R, o.S, o.b, null)) : undefined),
  HG: o => (modelish(o) ? dhg(o.R, o.b) : undefined), HGN: o => o.R[hd(o.R, o.b, H_HG)], HGD: (o, t) => o.R[hgE(o, t)], HGL: (o, t) => o.R[hgE(o, t) + 1],
  HGV: (o, t, i) => { const e = hgE(o, t); return i >= 0 && i < o.R[e + 2] ? o.R[e + 3 + i] : undefined; },
  RG: o => (modelish(o) ? drg(o.R, o.b) : undefined), RGAZ: o => { const n = o.R[hd(o.R, o.b, H_RG)], a = new Array(n); for (let k = 0; k < n; k++) { const e = rgE(o, k); a[k] = [o.R[e], o.R[e + 1]]; } return a; }, RGN: o => o.R[hd(o.R, o.b, H_RG)], RGA: (o, n) => o.R[rgE(o, n)], RGZ: (o, n) => o.R[rgE(o, n) + 1], RGJ: (o, n) => o.R[rgE(o, n) + 2],
  RGV: (o, n, i) => { const e = rgE(o, n); if (o.R[e + 3] < 0) throw new TypeError('outrec: rg[' + n + '] has no v'); return i >= 0 && i < o.R[e + 3] ? o.R[e + 4 + i] : undefined; },
  RGTAB: (o, n) => { const R = o.R, at = rgTabAt(R, rgE(o, n)); return R[at] < 0 ? null : R.subarray(at + 1, at + 1 + R[at]); },
  REPSET: (o, cid, snap) => { o.rc = cid; o.rs = snap; }, REPCID: o => o.rc, REPSNAP: o => o.rs,
};
const OBJ = {
  PTN: o => o.ptape.length, PTJ: (o, j) => o.ptape[j], PT: o => o.ptape,
  BXN: o => o.box.length, BXL: (o, i) => o.box[i][0], BXH: (o, i) => o.box[i][1], BOX: o => o.box, BOXLO: o => o.box.map(b => b[0]), BOXHI: o => o.box.map(b => b[1]),
  INFROM: (o, h) => o.from.every((z, i) => h[i] >= z[0] && h[i] <= z[1]),
  FRN: o => o.from.length, FRL: (o, i) => o.from[i][0], FRH: (o, i) => o.from[i][1], FROM: o => o.from, FROMLO: o => o.from.map(b => b[0]),
  BASE: o => o.base, BSN: o => o.base.length, REPHP: o => o.rep && o.rep.hp, REPTAPE: o => o.rep && o.rep.tape, OUTW: o => o.w, CW: o => o.cw,
  VARY: o => o.vary, HG: o => o.hg, HGN: o => o.hg.length, HGD: (o, t) => o.hg[t][0], HGL: (o, t) => o.hg[t][1], HGV: (o, t, i) => o.hg[t][2][i],
  RG: o => o.rg, RGAZ: o => o.rg, RGN: o => o.rg.length, RGA: (o, n) => o.rg[n][0], RGZ: (o, n) => o.rg[n][1], RGJ: (o, n) => o.rg[n][3], RGV: (o, n, i) => o.rg[n][2][i], RGTAB: (o, n) => o.rg[n][4],
  REPSET: (o, cid, snap) => { o.rep.cid = cid; o.rep.snap = snap; }, REPCID: o => o.rep.cid, REPSNAP: o => o.rep.snap,
};

// ---------- the check (RNB_PROVE_COMPACT_CHECK=1) ----------
// same(): the same value as JSON-free deep equality sees it: numbers by Object.is, arrays (and a typed array against an array) element by element,
// plain objects key by key in order, strings and null by ===
function same(x, y) { if (typeof x === 'number' || typeof y === 'number') return Object.is(x, y);
  if (x === y) return true; if (x === null || y === null || typeof x !== 'object' || typeof y !== 'object') return false;
  const ax = Array.isArray(x) || ArrayBuffer.isView(x), ay = Array.isArray(y) || ArrayBuffer.isView(y); if (ax !== ay) return false;
  if (ax) { if (x.length !== y.length) return false; for (let i = 0; i < x.length; i++) { if ((i in x) !== (i in y) || !same(x[i], y[i])) return false; } return true; }
  const kx = Object.keys(x), ky = Object.keys(y); if (kx.length !== ky.length) return false; for (let i = 0; i < kx.length; i++) if (kx[i] !== ky[i] || !same(x[kx[i]], y[kx[i]])) return false; return true; }
// the arrays an out shares between its own fields (cutOut: from is box; response(): a pick's d.lo is rep.hp), the same way in both
function shareOf(o) { const s = [o.from === o.box]; if (Array.isArray(o.vary)) for (const e of o.vary) if (e && e[3]) s.push(!!o.rep && e[3].lo === o.rep.hp); return s.join(); }
function checkRec(R, S, K, b, o) { const d = decode(R, S, K, b); if (!same(d, o)) throw new Error('outrec check: a record decodes to another out: ' + JSON.stringify(d).slice(0, 400) + ' vs ' + JSON.stringify(o).slice(0, 400));
  if (shareOf(d) !== shareOf(o)) throw new Error('outrec check: shared arrays differ (' + shareOf(d) + ' vs ' + shareOf(o) + ')'); return d; }
// what each check compares: the record's read and the object's, the latter cut to what the reader uses where the two differ by design (RGAZ:
// the rolls' [a, z]; the object path hands rollsMemo the whole rg entries, which it reads only so far)
const NORM = {RGAZ: x => x && x.map(e => [e[0], e[1]])};
const CK = {}; for (const k of Object.keys(REC)) { const r = REC[k], j = NORM[k] ? (o, a, c) => NORM[k](OBJ[k](o, a, c)) : OBJ[k];
  CK[k] = k === 'REPSET' ? (o, cid, snap) => { r(o, cid, snap); if (o.O.rep) { o.O.rep.cid = cid; o.O.rep.snap = snap; } } : (o, a, c) => { const x = r(o, a, c), y = j(o.O, a, c); if (!same(x, y)) throw new Error('outrec check: ' + k + '(' + [a, c].filter(z => z !== undefined).join(', ') + ') reads ' + JSON.stringify(x === undefined ? 'undefined' : x).slice(0, 200) + ', the object ' + JSON.stringify(y === undefined ? 'undefined' : y).slice(0, 200)); return x; }; }
const A = CHECK ? CK : REC;

// ---------- results and STORE entries ----------
// a worker's result: every out and cut out of its sub-results into one record set (x.offs / x.coffs: their offsets); CHECK keeps the objects too
function packResult(res) { const E = enc(), subs = res.sub || [res];
  for (const x of subs) { const offs = new Array(x.out.length); for (let i = 0; i < x.out.length; i++) offs[i] = E.out(x.out[i], false); const cs = x.cuts || [], coffs = new Array(cs.length); for (let i = 0; i < cs.length; i++) coffs[i] = E.out(cs[i], true);
    x.offs = offs; x.coffs = coffs; if (!CHECK) { x.out = null; x.cuts = null; } }
  res.rec = E.done(); return res; }
// the main thread's handles for a result's records (RX: {R, S} after intern); CHECK: each record against the object it was made from
const handle = (RX, b, o) => { const h = new Out(RX.R, RX.S, RX.K, b); if (CHECK) { h.O = o || decode(RX.R, RX.S, RX.K, b); checkHandle(h); } return h; };
function checkHandle(h) { const o = h.O; for (const k of ['end', 'sk', 'evt', 'key', 'me', 'foe', 'why', 'nd']) if (!same(h[k], o[k])) throw new Error('outrec check: handle field ' + k + ' differs'); }
// a STORE entry: the records of its outs (in order) and cut outs by result: R / S / K per result, ix / cx = (result, offset) pairs
function packEntry(outs, cuts, rest) { const RS = [], SS = [], KS = [], at = new Map(), ref = h => { let i = at.get(h.R); if (i === undefined) { at.set(h.R, i = RS.length); RS.push(h.R); SS.push(h.S); KS.push(h.K); } return i; };
  const ix = new Int32Array(2 * outs.length), cx = new Int32Array(2 * cuts.length); outs.forEach((h, k) => { ix[2 * k] = ref(h); ix[2 * k + 1] = h.b; }); cuts.forEach((h, k) => { cx[2 * k] = ref(h); cx[2 * k + 1] = h.b; });
  return Object.assign({rec: 1, R: RS, S: SS, K: KS, ix, cx}, rest); }
const unpack = (e, x) => { const n = x.length >> 1, out = new Array(n); for (let k = 0; k < n; k++) { const i = x[2 * k]; out[k] = handle({R: e.R[i], S: e.S[i], K: e.K[i]}, x[2 * k + 1], null); } return out; };
const entryOuts = e => unpack(e, e.ix), entryCuts = e => unpack(e, e.cx);

module.exports = Object.assign({CHECK, enc, decode, Out, intern, packResult, handle, checkRec, packEntry, entryOuts, entryCuts, same, REC, OBJ}, A);
