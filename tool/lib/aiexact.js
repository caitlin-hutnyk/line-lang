// Exact odds for the AI model's random decisions (Line checker, 2026-11-28).
// The AI model (ai.js) draws its ROM randomness through rBelow / rIndex / rPick. Sampling runs a trial many times on Math.random and
// counts. explore() instead runs the trial once per outcome: an explorer answers each draw from a tape, and every tape is enumerated depth
// first with its probability (the product of its branch weights). The sum over the leaves is the exact expectation the sampled counts
// estimate, up to floating-point rounding.
//   rBelow(p): true with weight p, false with weight 1 - p (no branch when p >= 1 or p <= 0, like Math.random() < p)
//   rIndex(n): k = 0..n-1, weight 1/n each
//   rPick(a, n): each distinct value of a[0..n-1], weight (its count)/n (the trial only reads the value)
//   dist(os): one draw from a distribution ai.js computed exactly, os = [{v, w}]: the maximum or the test that independent rolls only
//     matter through, so outcomes that act alike are one branch. With naive set, the explorer offers no dist and ai.js draws every
//     roll itself: a slow brute-force reference for the same numbers.
// A trial must be a pure function of its draws (the explorer replays it from the start for every leaf).
'use strict';
function options(d) {
  if (d.t === 'b') { const p = d.p; if (p >= 1) return [{v: true, w: 1}]; if (p <= 0) return [{v: false, w: 1}]; return [{v: true, w: p}, {v: false, w: 1 - p}]; }
  if (d.t === 'i') { const o = []; for (let k = 0; k < d.n; k++) o.push({v: k, w: 1 / d.n}); return o; }
  if (d.t === 'd') { const o = d.os.filter(x => x.w > 0); if (!o.length) throw new Error('aiexact: an empty distribution'); return o; }
  const m = new Map(); for (let k = 0; k < d.n; k++) { const v = d.a[k]; m.set(v, (m.get(v) || 0) + 1); }   // pick: distinct values in first-seen order
  return [...m].map(([v, c]) => ({v, w: c / d.n}));
}
// explore(RNG, trial, onLeaf, limit): RNG = ai.js's {x} switch; trial() -> result; onLeaf(result, weight) for every outcome.
// Throws if more than `limit` leaves (default 2e6) would be run. Returns the number of leaves. Nested calls are fine (each keeps its own tapes).
function explore(RNG, trial, onLeaf, limit = 2e6) {
  const stack = [[]]; let leaves = 0;
  const prev = RNG.x, naive = module.exports.naive;
  try {
    while (stack.length) {
      const prefix = stack.pop(); let pos = 0, w = 1;
      const take = d => {
        if (pos < prefix.length) { const c = prefix[pos++]; w *= c.w; return c.v; }
        const os = options(d); for (let k = os.length - 1; k >= 1; k--) stack.push(prefix.slice(0, pos).concat([os[k]]));
        prefix.length = pos; prefix.push(os[0]); pos++; w *= os[0].w; return os[0].v; };
      RNG.x = {below: p => take({t: 'b', p}), index: n => take({t: 'i', n}), pick: (a, n) => take({t: 'p', a, n})};
      if (!naive) RNG.x.dist = os => take({t: 'd', os});
      const r = trial(); RNG.x = null;
      if (++leaves > limit) throw new Error('aiexact: more than ' + limit + ' outcomes');
      onLeaf(r, w);
    }
  } finally { RNG.x = prev; }
  return leaves;
}
module.exports = {explore, options, naive: false};
