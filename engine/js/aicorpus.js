// Corpus of real AI computes for the native AI (docs/design/fast_engine.md phase 3).
// A capture preload records every exact AI compute the line checker makes (tool/lib/ai.js scoreMoves / switchIn with state.exact, the call
// prove.js model() runs on a cache miss): the inputs as the JS AI sees them (calc views + state, an object graph) and the fields the checker
// keeps of the answer (prove.js aiFields). The native AI is checked against it field for field, bit for bit.
//   capture: AICAP_DIR=<dir> (not an RNB_ variable: those turn the engine off) node -r engine/js/aicorpus.js tool/checker/prove.js ...   (one file per thread: <dir>/cap.<pid>.<thread>.jsonl)
//   merge:   node engine/js/aicorpus.js merge <out.jsonl.gz> <dir>...                (dedupe by input content, keep the first answer, count)
//   replay:  node engine/js/aicorpus.js replay <corpus.jsonl.gz> [--limit N]         (recompute every record on the JS AI: the corpus' fidelity)
// Graph encoding (enc / dec): numbers exactly (-0, NaN, Infinity tagged), every own enumerable property in insertion order (getters read), the
// class of each object (plain, array, calc Pokemon / Move with the calc's own prototypes, Map, Set, the calc's Generation by number), shared
// and cyclic references as back-references, and the one closure the views carry (the type-restoring clone of tool/sim/sim.js applyCurTypes
// and tool/lib/mons.js setTypes, rebuilt with the view's types).
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const REPO = path.join(__dirname, '..', '..');
let D = null, CALC = null, PROTOS = null, TAGOF = null;
function lib() {
  if (D) return;
  D = require(path.join(REPO, 'tool/lib/data')); CALC = D.calc;
  const base = p => Object.getPrototypeOf(p);
  PROTOS = {O: Object.prototype, P: CALC.Pokemon.prototype, P0: base(CALC.Pokemon.prototype), V: CALC.Move.prototype, V0: base(CALC.Move.prototype), F: CALC.Field.prototype, S: CALC.Side.prototype};
  TAGOF = new Map(Object.entries(PROTOS).map(([k, v]) => [v, k]));
}
const GENP = () => Object.getPrototypeOf(D.gen);
// the clone wrappers of a view whose types were set (sim.js applyCurTypes, mons.js setTypes): same behaviour = clone, then those types again
const CLONE_SRC = [/^function \(\) \{ return set\(oc\.call\(this\)\); \}$/, /^function \(\) \{ const c = orig\.call\(this\); setTypes\(c, ty\); return c; \}$/];
// enc(root, dict): pass 1 counts references, so only shared objects get an id; pass 2 encodes. dict (optional): a Map(json -> id) of interned
// subtrees, filled as new ones appear (dict.fresh collects the new [id, node] pairs to write). A subtree is interned when it is at least 120
// bytes and self-contained: every reference inside it points inside it and every reference to an object inside it is inside it; its ids are
// then renumbered from 0, so equal content gives equal text in every record.
function enc(root, dict) {
  lib(); const cnt = new Map();
  const count = x => { if (x === null || typeof x !== 'object' || Object.getPrototypeOf(x) === GENP()) return; const c = cnt.get(x); if (c) { cnt.set(x, c + 1); return; } cnt.set(x, 1);
    if (Array.isArray(x)) { for (const v of x) count(v); return; } const proto = Object.getPrototypeOf(x);
    if (proto === Map.prototype) { for (const [k, v] of x) { count(k); count(v); } return; } if (proto === Set.prototype) { for (const v of x) count(v); return; }
    for (const k of Object.keys(x)) count(x[k]); };
  count(root);
  const ids = new Map(); let fr = null;   // fr: the open subtree's frame {first, minRef, need, got}
  const renum = (t, d) => { if (t === null || typeof t !== 'object') return t; if (Array.isArray(t)) return t.map(v => renum(v, d)); if (t.$ === 'x') return t;
    const o = {}; for (const k of Object.keys(t)) o[k] = k === 'i' && t.$ !== 'n' ? t[k] - d : renum(t[k], d); return o; };
  const intern = (node, f) => { if (!dict) return node; const n2 = f.need ? renum(node, f.first) : node, j = JSON.stringify(n2); if (j.length < 120) return node;
    let d = dict.get(j); if (d === undefined) { d = dict.size; dict.set(j, d); (dict.fresh || (dict.fresh = [])).push([d, n2]); } return {$: 'x', d}; };
  const walk = (x, owner, key) => {
    switch (typeof x) {
      case 'number': return Number.isFinite(x) && !Object.is(x, -0) ? x : {$: 'n', v: Object.is(x, -0) ? '-0' : String(x)};
      case 'string': case 'boolean': return x;
      case 'undefined': return {$: 'u'};
      case 'function': { const s = x.toString(); if (key === 'clone' && owner && CLONE_SRC.some(r => r.test(s))) return {$: 'clone'}; throw new Error('aicorpus: function at ' + key + ': ' + s.slice(0, 120)); }
      case 'bigint': case 'symbol': throw new Error('aicorpus: ' + typeof x);
    }
    if (x === null) return null;
    if (Object.getPrototypeOf(x) === GENP()) return {$: 'G', n: x.num};   // the dex: a singleton, never an id
    const r = ids.get(x); if (r !== undefined) { if (fr) { fr.minRef = Math.min(fr.minRef, r); fr.got++; } return {$: 'r', i: r}; }
    const shared = cnt.get(x) > 1, parent = fr, f = fr = {first: ids.size, minRef: Infinity, need: 0, got: 0}; let id;
    if (shared) { id = ids.size; ids.set(x, id); f.need += cnt.get(x); f.got++; }
    let node;
    try {
      if (Array.isArray(x)) { if (Object.keys(x).length !== x.length) throw new Error('aicorpus: array with extra keys'); node = {$: 'A', v: x.map((v, k) => walk(v, x, k))}; }
      else { const proto = Object.getPrototypeOf(x);
        if (proto === Map.prototype) node = {$: 'M', v: [...x].map(([k, v]) => [walk(k, x, '?'), walk(v, x, '?')])};
        else if (proto === Set.prototype) node = {$: 'S', v: [...x].map(v => walk(v, x, '?'))};
        else { if (Object.getOwnPropertySymbols(x).length) throw new Error('aicorpus: symbol key');
          const tag = proto === null ? 'N' : TAGOF.get(proto); if (!tag) throw new Error('aicorpus: class ' + ((proto.constructor && proto.constructor.name) || '?'));
          node = {$: tag, v: Object.keys(x).map(k => [k, walk(x[k], x, k)])}; } }
    } finally { fr = parent; }
    if (shared) node.i = id;
    const closed = f.minRef >= f.first && f.got === f.need;
    if (parent) { parent.minRef = Math.min(parent.minRef, f.minRef); parent.need += f.need; parent.got += f.got; }
    if (!closed) return node;
    if (parent) { parent.need -= f.need; parent.got -= f.got; }   // a closed subtree is invisible from outside
    return intern(node, f);
  };
  return walk(root, null, '');
}
// dec(node, dict): dict = an array of the interned nodes (by id); each use of one builds fresh objects with its own id space
function dec(t, dict) {
  lib(); const clones = [];
  const walk = (t, objs) => {
    if (t === null || typeof t !== 'object') return t;
    switch (t.$) {
      case 'n': return t.v === '-0' ? -0 : Number(t.v);
      case 'u': return undefined;
      case 'r': return objs[t.i];
      case 'x': return walk(dict[t.d], []);
      case 'A': { const a = []; if (t.i !== undefined) objs[t.i] = a; for (const v of t.v) a.push(walk(v, objs)); return a; }
      case 'M': { const m = new Map(); if (t.i !== undefined) objs[t.i] = m; for (const [k, v] of t.v) m.set(walk(k, objs), walk(v, objs)); return m; }
      case 'S': { const s = new Set(); if (t.i !== undefined) objs[t.i] = s; for (const v of t.v) s.add(walk(v, objs)); return s; }
      case 'G': return D.gen;
    }
    if (!PROTOS[t.$] && t.$ !== 'N') throw new Error('aicorpus: tag ' + t.$);
    const o = t.$ === 'N' ? Object.create(null) : Object.create(PROTOS[t.$]); if (t.i !== undefined) objs[t.i] = o;
    for (const [k, v] of t.v) {
      if (v && v.$ === 'clone') { o[k] = null; clones.push(o); continue; }   // the slot keeps its place; the wrapper is set once the view's types are read back
      o[k] = walk(v, objs);
    }
    return o;
  };
  const out = walk(t, []);
  for (const o of clones) { const ty = o.types.slice(), base = Object.getPrototypeOf(o).clone; o.clone = function () { return setT(base.call(this), ty); }; }
  return out;
}
const setT = (x, ty) => { x.species = Object.assign({}, x.species, {types: ty.slice()}); x.types = ty.slice(); const oc = x.clone; x.clone = function () { return setT(oc.call(this), ty); }; return x; };
// the fields prove.js keeps of an answer (aiFields), data only
const dataOnly = x => (typeof x === 'function' ? undefined : x === null || typeof x !== 'object' ? x : Array.isArray(x) ? x.map(dataOnly) : Object.fromEntries(Object.entries(x).filter(e => typeof e[1] !== 'function').map(([k, v]) => [k, dataOnly(v)])));
const aiFields = r => { const o = {}; if (r.probs !== undefined) o.probs = r.probs; if (r.detail !== undefined) o.detail = dataOnly(r.detail); if (r.probsByIndex !== undefined) o.probsByIndex = r.probsByIndex; return o; };
const outKey = o => JSON.stringify(enc(o));
// the fixed random stream prove.js computes under (fixed(): mulberry32(12345))
function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const fixed = f => { const k = Math.random; Math.random = mulberry32(12345); try { return f(); } finally { Math.random = k; } };
const KINDS = {M: 'scoreMoves', S: 'switchIn'};

// ---------------------------------------------------------------- capture (preload)
function install(dir) {
  lib(); const AI = require(path.join(REPO, 'tool/lib/ai')), AIM = require(path.join(REPO, 'tool/checker/aimemo'));
  const WT = require('worker_threads'); fs.mkdirSync(dir, {recursive: true});
  const file = path.join(dir, `cap.${process.pid}.${WT.threadId}.jsonl`); let fd = null, n = 0, bad = 0; const DICT = new Map();
  const MAX = +(process.env.AICAP_MAX || 200000);
  for (const [t, f] of Object.entries(KINDS)) {
    const f0 = AI[f]; let depth = 0;
    AI[f] = function (...a) {
      const last = a[a.length - 1];
      if (depth || !last || !last.exact || last.exactPass || n >= MAX) return f0.apply(this, a);
      let i = null, k = null; try { k = AIM.keyOf(t, a); i = enc(a, DICT); } catch (e) { bad++; if (bad <= 5) process.stderr.write('AICAP skip: ' + e.message + '\n'); }
      depth++; let r; try { r = f0.apply(this, a); } finally { depth--; }
      if (i) { const o = enc(aiFields(r)); if (fd === null) fd = fs.openSync(file, 'a'); let s = ''; for (const [d, v] of DICT.fresh || []) s += JSON.stringify({d, v}) + '\n'; DICT.fresh = [];
        fs.writeSync(fd, s + JSON.stringify({t, k, i, o}) + '\n'); n++; }
      return r;
    };
  }
}
if (process.env.AICAP_DIR && require.main !== module) install(process.env.AICAP_DIR);

// ---------------------------------------------------------------- corpus files
function* readLines(file) {
  const buf = /\.gz$/.test(file) ? zlib.gunzipSync(fs.readFileSync(file)) : fs.readFileSync(file); let s = 0;
  for (let j = buf.indexOf(10, s); j >= 0; s = j + 1, j = buf.indexOf(10, s)) if (j > s) yield buf.toString('utf8', s, j);
}
// records(file): the record lines, each with .dict = the file's interned nodes (dict lines {d, v} come before their first use)
function* records(file) { const dict = []; for (const l of readLines(file)) { const r = JSON.parse(l); if (r.d !== undefined && r.v !== undefined && r.t === undefined) { dict[r.d] = r.v; continue; } r.dict = dict; yield r; } }
const remap = (t, m) => { if (t === null || typeof t !== 'object') return t; if (Array.isArray(t)) return t.map(v => remap(v, m)); if (t.$ === 'x') return {$: 'x', d: m[t.d]};
  const o = {}; for (const k of Object.keys(t)) o[k] = remap(t[k], m); return o; };
function merge(out, dirs) {
  const seen = new Map(), G = new Map(), lines = []; let total = 0, conflicts = 0;
  const files = []; for (const d of dirs) for (const f of fs.readdirSync(d).filter(x => /^cap\..*\.jsonl$/.test(x)).sort()) files.push(path.join(d, f));
  for (const f of files) { const local = [];
    for (const l of readLines(f)) { const r = JSON.parse(l);
      if (r.t === undefined) { const g = remap(r.v, local), j = JSON.stringify(g); let id = G.get(j); if (id === undefined) { id = G.size; G.set(j, id); lines.push(JSON.stringify({d: id, v: g})); } local[r.d] = id; continue; }
      total++; const e = seen.get(r.k);
      if (e) { e.n++; if (JSON.stringify(e.r.o) !== JSON.stringify(r.o)) conflicts++; continue; }
      r.i = remap(r.i, local); const e2 = {r, n: 1, at: lines.length}; seen.set(r.k, e2); lines.push(null); } }
  for (const {r, n, at} of seen.values()) { r.n = n; lines[at] = JSON.stringify(r); }
  fs.writeFileSync(out, zlib.gzipSync(lines.join('\n') + '\n'));
  console.log(`merged ${total} records from ${files.length} files -> ${seen.size} distinct (${conflicts} with differing answers), ${G.size} interned nodes -> ${out}`);
}
function replay(file, opt = {}) {
  lib(); const AI = require(path.join(REPO, 'tool/lib/ai')); let n = 0, bad = 0, ms = 0;
  const by = {}; for (const r of records(file)) {
    if (opt.limit && n >= opt.limit) break; n++;
    const a = dec(r.i, r.dict), t0 = process.hrtime.bigint(), res = fixed(() => AI[KINDS[r.t]](...a)), dt = Number(process.hrtime.bigint() - t0) / 1e6; ms += dt;
    const e = by[r.t] || (by[r.t] = {n: 0, ms: 0, bad: 0}); e.n++; e.ms += dt;
    if (outKey(aiFields(res)) !== JSON.stringify(r.o)) { bad++; e.bad++; if (bad <= 3) console.log('MISMATCH', r.t, r.k, '\n  got ', outKey(aiFields(res)).slice(0, 400), '\n  want', JSON.stringify(r.o).slice(0, 400)); }
  }
  console.log(`replayed ${n} records: ${bad} mismatches, ${ms.toFixed(0)} ms (${(ms / Math.max(1, n)).toFixed(3)} ms each) ${JSON.stringify(by, (k, v) => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v))}`);
  return bad;
}
module.exports = {enc, dec, aiFields, outKey, fixed, mulberry32, records, readLines, install, KINDS};
if (require.main === module) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'merge') merge(rest[0], rest.slice(1));
  else if (cmd === 'replay') { const li = rest.indexOf('--limit'); process.exitCode = replay(rest[0], {limit: li >= 0 ? +rest[li + 1] : 0}) ? 1 : 0; }
  else if (cmd !== 'survey' && cmd !== 'coverage') { console.error('usage: aicorpus.js merge <out.jsonl.gz> <dir>... | replay <corpus> [--limit N]'); process.exitCode = 2; }
}
// survey: what the corpus' inputs use (species, abilities, items, moves per role; state keys and values; field) -> the native AI's scope
function survey(file) {
  lib(); const J = v => (v === undefined ? 'undef' : JSON.stringify(v).slice(0, 60)), C = {}, add = (k, v) => { const m = C[k] || (C[k] = new Map()); m.set(v, (m.get(v) || 0) + 1); }; let n = 0;
  const mon = (p, role) => { add(role + '.species', p.name); add(role + '.ability', p.ability); add(role + '.item', p.item || '-'); add(role + '.status', p.status || '-');
    for (const m of p.moves || []) add(role + '.move', m.name); for (const k of Object.keys(p.meta || {})) add(role + '.meta', k + '=' + J(p.meta[k]));
    for (const k of Object.keys(p)) add('monkeys', k); for (const [b, v] of Object.entries(p.boosts || {})) if (v) add(role + '.boost', b + v); };
  for (const r of records(file)) { n++; const a = dec(r.i, r.dict); add('kind', r.t);
    if (r.t === 'M') { const [ai, pl, st] = a; mon(ai, 'ai'); mon(pl, 'player'); (st.aiBench || []).forEach(b => mon(b, 'bench'));
      for (const [k, v] of Object.entries(st)) { if (k === 'aiBench') continue; add('st', k); if (k === 'f') { for (const [fk, fv] of Object.entries(v)) add('f', fk + '=' + J(fv)); } else add('st.' + k, J(v)); } }
    else { const [cands, pl, o] = a; cands.forEach(c => mon(c, 'cand')); mon(pl, 'splayer'); for (const [k, v] of Object.entries(o)) { if (k === 'f') { for (const [fk, fv] of Object.entries(v)) add('sf', fk + '=' + J(fv)); } else add('o.' + k, J(v)); } } }
  console.log('records', n); for (const [k, m] of Object.entries(C)) console.log(k.padEnd(18), [...m].sort((a, b) => b[1] - a[1]).map(([v, c]) => v + ':' + c).join('  '));
}
if (require.main === module && process.argv[2] === 'survey') survey(process.argv[3]);
// coverage: replay the corpus on the JS AI under V8 precise coverage; per file and function: bytes of code that ran at least once
// (the native port's surface: what the corpus reaches), plus the line ranges inside reached functions that never ran (bail points)
function coverage(file, outJson) {
  lib(); const AI = require(path.join(REPO, 'tool/lib/ai')), insp = require('inspector'), s = new insp.Session(); s.connect();
  let res = null; s.post('Profiler.enable'); s.post('Profiler.startPreciseCoverage', {callCount: true, detailed: true});
  let n = 0; for (const r of records(file)) { n++; const a = dec(r.i, r.dict); fixed(() => AI[KINDS[r.t]](...a)); }
  s.post('Profiler.takePreciseCoverage', (e, r) => { res = r; }); s.post('Profiler.stopPreciseCoverage');
  const want = /tool\/lib\/(ai|engine|aiexact|mons|data)\.js$|calc\/dist\/calc\//; const out = [];
  for (const sc of res.result) { if (!want.test(sc.url)) continue; const src = fs.readFileSync(sc.url.replace(/^file:\/\//, ''), 'utf8');
    const lineOf = o => { let l = 1; for (let i = 0; i < o && i < src.length; i++) if (src.charCodeAt(i) === 10) l++; return l; };
    for (const fn of sc.functions) { const top = fn.ranges[0]; if (!top || !top.count) continue;
      // bytes that ran: the function's range minus nested ranges with count 0 (V8 ranges nest; a later range overrides an earlier one)
      const size = top.endOffset - top.startOffset; let dead = 0; const holes = [];
      for (const rg of fn.ranges.slice(1)) if (rg.count === 0) { dead += rg.endOffset - rg.startOffset; holes.push(lineOf(rg.startOffset) + '-' + lineOf(rg.endOffset)); }
      out.push({file: sc.url.split('/').slice(-2).join('/'), fn: fn.functionName || '(anon)', line: lineOf(top.startOffset), size, ran: size - dead, calls: top.count, holes}); } }
  out.sort((a, b) => b.ran - a.ran);
  const byFile = {}; for (const o of out) { const e = byFile[o.file] || (byFile[o.file] = {fns: 0, ran: 0}); e.fns++; e.ran += o.ran; }
  console.log('records', n, JSON.stringify(byFile));
  for (const o of out.slice(0, +(process.env.COV_TOP || 80))) console.log(String(o.ran).padStart(6), String(o.size).padStart(6), String(o.calls).padStart(9), o.file.padEnd(22), (o.fn + ':' + o.line).padEnd(34), o.holes.length + ' holes');
  if (outJson) fs.writeFileSync(outJson, JSON.stringify(out));
}
if (require.main === module && process.argv[2] === 'coverage') coverage(process.argv[3], process.argv[4]);
