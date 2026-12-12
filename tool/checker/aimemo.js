// Content-keyed answers of the AI model for the line checker (2026-11-28).
// The AI's scorers (ai.js scoreMoves / switchIn, run by prove.js on the fixed random stream) are pure functions of what they are handed: the
// calc views of the mons and the state object. prove.js already keeps their answers per snapshot + every mon's HP + the dice so far; that key
// misses whenever two runs hand the AI the same views from another snapshot, another bench HP or other dice (Brawly: 14,145 scorings of 4,307
// distinct inputs, 23 of the AI's 34 s spent recomputing). This key is the inputs themselves: every own enumerable property in insertion order
// (getters read), the class of each object by constructor name, shared and cyclic references as back-references, functions by identity, Maps
// and Sets by their entries, numbers exactly (-0 apart), then a SHA-1 of that text. Equal key = the same inputs = the same answer.
// RNB_AIMEMO=0 turns it off; RNB_AIMEMO_VERIFY=1 recomputes every hit and throws on the first answer that differs (tool/checker/test.js).
'use strict';
const crypto = require('crypto');
const ON = process.env.RNB_AIMEMO !== '0', VERIFY = process.env.RNB_AIMEMO_VERIFY === '1';
const FNID = new WeakMap(); let FNN = 0;
const GENP = Object.getPrototypeOf(require('../lib/data').gen);   // the calc's Generation class (calc views hold the dex as .gen)
const pname = new Map();   // prototype -> its tag (constructor name; null prototype = '0')
const protoTag = p => { let t = pname.get(p); if (t === undefined) { t = p === null ? '0' : p === Object.prototype ? 'O' : p === Array.prototype ? 'A' : 'C' + ((p.constructor && p.constructor.name) || '?'); pname.set(p, t); } return t; };
function canon(root) {
  const seen = new Map(); const parts = [];
  const walk = x => {
    switch (typeof x) {
      case 'number': parts.push(Object.is(x, -0) ? 'n-0' : 'n' + x); return;
      case 'string': parts.push('s' + x.length + ':' + x); return;
      case 'boolean': parts.push(x ? 'T' : 'F'); return;
      case 'undefined': parts.push('u'); return;
      case 'bigint': parts.push('b' + x); return;
      case 'symbol': throw new Error('aimemo: symbol value');
      case 'function': { let id = FNID.get(x); if (id === undefined) FNID.set(x, id = ++FNN); parts.push('f' + id); return; }
    }
    if (x === null) { parts.push('N'); return; }
    const r = seen.get(x); if (r !== undefined) { parts.push('@' + r); return; } seen.set(x, seen.size);
    if (Array.isArray(x)) { parts.push('[' + x.length); for (let i = 0; i < x.length; i++) walk(x[i]); parts.push(']'); return; }
    const proto = Object.getPrototypeOf(x);
    if (proto === Map.prototype) { parts.push('M' + x.size); for (const [k, v] of x) { walk(k); walk(v); } parts.push('}'); return; }
    if (proto === Set.prototype) { parts.push('S' + x.size); for (const v of x) walk(v); parts.push('}'); return; }
    if (proto === GENP) { parts.push('G' + x.num); return; }   // the calc's Generation (the dex): shared and never changed, so by its number
    if (Object.getOwnPropertySymbols(x).length) throw new Error('aimemo: symbol key');
    parts.push('{' + protoTag(proto)); for (const k of Object.keys(x)) { parts.push('k' + k.length + ':' + k); walk(x[k]); } parts.push('}');
  };
  walk(root); return parts.join('|');
}
const keyOf = (tag, args) => tag + crypto.createHash('sha1').update(canon(args)).digest('base64');
// the data the checker keeps of an answer (prove.js aiFields: no closures), as a deep copy, so a shared answer is never aliased
const plain = x => (typeof x === 'function' ? undefined : x === null || typeof x !== 'object' ? x : Array.isArray(x) ? x.map(plain) : Object.fromEntries(Object.entries(x).filter(e => typeof e[1] !== 'function').map(([k, v]) => [k, plain(v)])));
const STAT = {hits: 0, misses: 0, verified: 0};
// memo(store, tag, args, f, pick): f() computes the answer from args; pick(answer) = the part that is kept (and compared under VERIFY).
// store: a Map shared with the caller (prove.js CACHE, whose entries travel between workers: onNew(k, v) hands a new one over); returns the kept part.
function memo(store, tag, args, f, pick, onNew) {
  if (!ON) return pick(f());
  const k = keyOf('\u0001' + tag, args), hit = store.get(k);
  if (hit !== undefined) { STAT.hits++;
    if (VERIFY) { const fresh = pick(f()); if (JSON.stringify(plain(fresh)) !== JSON.stringify(plain(hit))) throw new Error('aimemo: a cached AI answer differs from a fresh one (' + tag + ')'); STAT.verified++; }
    return hit; }
  STAT.misses++; const v = pick(f()); store.set(k, v); if (onNew) onNew(k, v); return v;
}
module.exports = {canon, keyOf, memo, STAT, ON, VERIFY};
