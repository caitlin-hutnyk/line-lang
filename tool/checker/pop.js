// The fight player's main side: a written line played as a population of weighted fights on the C++ engine (engine/src/pop.cpp), for the plans
// that have too many branches to follow one by one. The odds are the game's own (every die, the AI's exact move and send-in odds); the plan
// decides once per kind of situation and HP range, as in the exact check (pieces()).
// The fights are played in independent passes ("islands") of N fights each. A pass keeps N fights a turn: fights in the same kind of situation
// form a group, a group gets fights in proportion to sqrt(its share), so rare branches keep a few fights each, and every fight carries its
// weight. The passes give the error bar: they go on until it is under the target (o.se) or the time is up (o.ms).
// Loaded by prove.js (its server); x = its context.
'use strict';
const os = require('os'), {ownCase, nextScope, stepEvents, faintCauses, fieldTags, hzTags, blockedText} = require('./line');
const TR = require('./trust');
module.exports = x => {
  const {E, ENG, S, SN, mons, LID, sname} = x, REP = x.report, CH0 = 4;
  const hull = (z, v) => (z ? [Math.min(z[0], v), Math.max(z[1], v)] : [v, v]);
  // ---------- what is known of a situation (its description d and the choice strings of our actions) and of a course of events; both are the start
  // position's, so an edit of the plan keeps them
  let KEY = '', SITS = [], EVS = [], START = null, SITSTR = new Map(), EVKEY = new Map();
  const sitX = id => { let s = SITS[id]; if (s) return s; E.popSit(id); const b = ENG.popFacade(); x.setBAT(b); const d = x.descOf(b); s = SITS[id] = {id, d, act: new Map(), k: 0, pk: x.pairKey(d)}; const str = x.sitOf(d) + d.dead.map(v => +v).join(''); let k = SITSTR.get(str); if (k === undefined) SITSTR.set(str, k = SITSTR.size); s.k = k; return s; };
  // a trust block where it is called, as pop.cpp trustEnd reads it (trust.js apply says the same on the JS battle)
  const trustOf = (T, b) => { const up = q => q.active.filter(p => p && p.hp > 0 && !p.fainted), mes = up(b.p1), foes = up(b.p2), all = mons(b), ix = p => { const i = all.indexOf(p), n = x.N1; return i < n ? i : 6 + i - n; }, bad = m => { throw new Error(`trust ${T.name}: ${m}`); };
    if (!mes.length || !foes.length) bad('needs our mon and the foe on the field'); const E = T.ends;
    const gone = E.faints.map(n => (n === 'foe' ? foes[0] : foes.find(q => TR.isMon(n, q))) || bad(`ends says ${n} faints, but ${foes.map(q => q.name).join(' + ')} ${foes.length > 1 ? 'are' : 'is'} in`));
    const sets = E.mons.map(m => { const pm = Object.keys(m.pp); return [m, (m.n === 'me' ? mes[0] : m.n ? mes.find(q => TR.isMon(m.n, q)) : mes.find(q => pm.every(k => q.moveSlots.some(y => y.id === k))) || mes[0]) || bad(`ends sets ${m.n}'s HP, but ${mes.map(q => q.species.name).join(' + ')} ${mes.length > 1 ? 'are' : 'is'} in`)]; });
    const ST = ['atk', 'def', 'spa', 'spd', 'spe', 'accuracy', 'evasion'], one = ([m, p]) => 'm' + ix(p) + (m.hp ? ':h' + TR.points(m.hp, p.maxhp).join() : '') + (m.status !== undefined ? ':s' + (m.status ? ENG.vidOf(m.status) : 0) : '') + Object.entries(m.boosts).map(([k, v]) => `:b${ST.indexOf(k)}=${v}`).join('') + (m.noItem ? ':i' : '')
      + Object.entries(m.pp).map(([mv, n]) => { const i = p.moveSlots.findIndex(y => y.id === mv); if (i < 0) bad(`${p.species.name} has no ${mv}`); return `:p${i}=${Math.min(n, p.moveSlots[i].maxpp)}`; }).join('');
    const clear = E.clear.map(f => { const y = /^(our|foe) (.+)$/.exec(f); return y ? `c${y[1] === 'our' ? 0 : 1}=${ENG.vidOf(LID(y[2]))}` : / terrain$/.test(f) ? 't' : f === 'trick room' ? 'p' : 'w'; }).join('');
    return `trust ${T.risk || 0};${ix(sets.length ? sets[0][1] : mes[0])};${gone.map(ix).join()};${sets.map(one).join('')};${clear}`; };
  // our action as the battle's choice string there; {err} when it cannot be made
  const choiceOf = (s, act) => { let c = s.act.get(act); if (c !== undefined) return c; if (s.id < 0) E.popState(0); else E.popSit(s.id); const b = ENG.popFacade(); x.setBAT(b);
    try { const p = x.actOf(act, b); c = {s: p.trust ? trustOf(p.trust, b) : x.DBL ? SN.S2.toChoice(b, p, [null, null]) : S.toChoice(b, p)}; } catch (e) { c = {err: e.message}; } s.act.set(act, c); return c; };
  const evX = id => { let e = EVS[id]; if (e) return e; const lines = ENG.popLines(E.popEvents(id)), all = x.allMons(); const evt = stepEvents(lines, all), ev = REP.turnEvents(lines), k = evt.join();
    let kid = EVKEY.get(k); if (kid === undefined) EVKEY.set(k, kid = EVKEY.size); const inout = ev.filter(t => / fainted$| came in$/.test(t)).join(',');
    return EVS[id] = {evt, kid, why: faintCauses(lines, all), ai: lines.filter(l => /^\|move\|p2/.test(l)).map(l => LID(l.split('|')[3])).join('+') || '-', ev, inout}; };

  // one fight. gz: null, or a gauntlet's place: {k, K: the passes to play (0: as many as it takes), from: the starts per pass | null, more}
  async function fight(o, gz) {
    const {PLAN, NAMES, N1} = x, T0 = Date.now(), NM = NAMES.length, NG = (gz && gz.N) || o.popn || 0, npc = i => x.npc(i), sack = NAMES.map(n => x.isSack(n));
    const st = gz && gz.from ? gz.st : x.startState(); START = st; REP.setStart({mx: st.mx, hp: st.hp}); x.setMAXHP(st.mx);
    const op = gz && gz.from ? {id: gz.reg} : ENG.popOpen(st.snap); if (op.why) return {why: op.why};
    const usesPP = !!PLAN.foePP || (PLAN.cases || []).some(c => c.conds.some(q => q.pp || q.spare || q.foe)) || !!(PLAN.saves || []).length, key = st.id + '|' + (usesPP ? 1 : 0) + '|' + (PLAN.ready ? 1 : 0);
    if (key !== KEY) { KEY = key; SITS = []; EVS = []; SITSTR = new Map(); EVKEY = new Map(); }
    // plan-side interning: scopes, the case before, decisions
    const SCOPES = [[]], SCIX = new Map([['', 0]]), scopeId = a => { const k = a.join(); let i = SCIX.get(k); if (i === undefined) { SCIX.set(k, i = SCOPES.length); SCOPES.push(a); } return i; };
    const CASES = [null], CIX = new Map(), caseId = c => { if (!c) return 0; let i = CIX.get(c); if (i === undefined) { CIX.set(c, i = CASES.length); CASES.push(c); } return i; };
    const EVON = !!PLAN.events, CTX = new Map(), DK = new Map(); let CTXN = 0;
    let CARRY, KEEP, A, LIN, N = NG || 1000, pilot = !NG; const clean = () => { CARRY = []; KEEP = []; LIN = []; A = {win: 0, loss: 0, any: 0, open: 0, anyN: 0, deaths: {}, causes: new Map(), steer: new Map(), turns: [], cases: new Map(), isl: [], runs: 0}; }; clean();   // LIN: per pass, per turn: the runs' lineage and what they did (for the ways)
    const cst = c => { let z = A.cases.get(c); if (!z) A.cases.set(c, z = {p: 0, death: 0, n: 0, w: 0, ai: new Map(), h: new Float64Array(3 * NM), bp: 0, bwhy: {}, cp: 0, cby: {}}); return z; };
    const PATHS = new Map(); const pathId = (p, line, e) => { const k = p + '|' + line + '|' + e.inout; let i = PATHS.get(k); if (i === undefined) PATHS.set(k, i = PATHS.size + 1); return i; };
    // the decision of a (situation, events, scope, case before): its pieces over the HP seen there so far
    const deciOf = (sit, ev, sc, pv) => { const c = sc * 4096 + pv, ck = c * 1048576 + (EVON && ev >= 0 ? evX(ev).kid + 1 : 0); let cx = CTX.get(ck); if (cx === undefined) CTX.set(ck, cx = CTXN++); const k = sit * 1048576 + cx; let q = DK.get(k);
      if (!q) DK.set(k, q = {s: sitX(sit), evt: EVON && ev >= 0 ? evX(ev).evt : [], sc, pv, box: null, ps: null, turn: -1}); return q; };
    const grow = (q, lo, hi) => { let same = !!q.box; if (same) for (let i = 0; i < NM; i++) if (lo[i] < q.box[i][0] || hi[i] > q.box[i][1]) { same = false; break; } if (same && (q.turn === q.now || !x.ONCE)) return;
      q.box = q.box ? q.box.map((b, i) => [Math.min(b[0], lo[i]), Math.max(b[1], hi[i])]) : Array.from(lo, (v, i) => [v, hi[i]]);
      q.ps = x.pieces(q.s.d, q.box, SCOPES[q.sc], q.evt, CASES[q.pv]).map(p => ({p, dims: p.box.map((b, i) => [i, b[0], b[1]]).filter(([i, a, z]) => a > q.box[i][0] || z < q.box[i][1]), g: null, w: 0}));
      for (const z of q.ps) { const p = z.p; z.c = p.c; z.ci = caseId(p.c); z.scope = p.act ? scopeId(nextScope(SCOPES[q.sc], p.c, p.via)) : 0; z.err = p.err; if (p.act) { const c = choiceOf(q.s, p.act); if (c.err) { z.err = c.err; z.bad = true; } else z.ch = c.s; } } };
    const T1 = T0 + (o.ms || 6000), threads = o.threads || Math.max(1, Math.min(6, os.cpus().length - 2)); let bad = '';
    const maxT = x.horizon(); let PILOT = 0;
    for (let isl = 0; isl < (gz && gz.K || o.islands || 4000); isl++) {
      const TP = Date.now(); if (isl >= CH0 && TP > T1 && !(gz && gz.K)) break; if (o.gone && o.gone()) return {gone: true};
      const I = {win: 0, any: 0, loss: 0}, L = []; LIN.push(L); E.popBegin(op.id, (usesPP ? 1 : 0) | (isl ? 2 : 0), st.ivs); if (!isl) { E.popState(0); x.setBAT(ENG.popFacade()); }
      let G = 1, hp = Int16Array.from({length: 12}, (_, i) => st.hp[i] || 0), sit = null, ev = Int32Array.of(-1), w = Float64Array.of(1), hurt = new Uint8Array(1), sc = new Int32Array(1), pv = new Int32Array(1), path = new Int32Array(1), alive = [0];
      let S0 = null; if (gz && gz.from) { S0 = gz.from[isl]; const n = S0.w.length; G = n; hp = new Int16Array(12 * n); sit = new Int32Array(n); ev = new Int32Array(n).fill(-1); E.popStart(S0.reg, S0.hp, S0.pp, sit, hp); w = S0.w; hurt = S0.hurt; sc = new Int32Array(n); pv = new Int32Array(n); path = new Int32Array(n); alive = [...Array(n).keys()]; L.S0 = S0; }
      const CR = {w: [], hurt: [], v: []}; CARRY.push(CR);
      for (let t = 1; alive.length && t <= maxT; t++) {
        x.setTURN(t);
        // ---- the plan's decisions
        const seen = [];
        const dq = new Array(alive.length); for (let j = 0; j < alive.length; j++) { const r = alive[j]; let q;
          if (sit === null) { q = DK.get('start'); if (!q) { const d = st.d; const s = {id: -1, d, act: new Map(), k: -1, pk: x.pairKey(d)}; DK.set('start', q = {s, evt: [], sc: 0, pv: 0, box: null, ps: null, turn: -1}); } } else q = deciOf(sit[r], ev[r], sc[r], pv[r]);
          if (q.now !== t || !q.lo) { q.now = t; q.lo = new Int32Array(NM).fill(1e6); q.hi = new Int32Array(NM).fill(-1); seen.push(q); } const lo = q.lo, hi = q.hi, b = 12 * r; for (let i = 0; i < NM; i++) { const v = hp[b + i]; if (v < lo[i]) lo[i] = v; if (v > hi[i]) hi[i] = v; } dq[j] = q; }
        for (const q of seen) { grow(q, q.lo, q.hi); q.turn = t; q.lo = null; for (const z of q.ps) { z.g = null; z.w = 0; } }
        // ---- groups
        const byK = new Map(); let mass = 0;
        for (let j = 0; j < alive.length; j++) { const r = alive[j], q = dq[j], b = 12 * r; let z = null; const ps = q.ps; if (ps.length === 1) z = ps[0]; else { find: for (const y of ps) { for (const [i, a, e] of y.dims) { const v = hp[b + i]; if (v < a || v > e) continue find; } z = y; break; } } if (!z) return {why: 'no piece of the plan covers a fight'};
          z.w += w[r];
          if (!z.ch) { steer(q, z, r, t, w[r], hurt[r], path[r], isl, hp); continue; }
          if (!z.g) z.g = [null, null]; let g = z.g[hurt[r]]; if (!g) { const k = q.s.k + '|' + z.ci + '|' + z.p.act + '|' + q.sc + '|' + hurt[r]; g = byK.get(k); if (!g) byK.set(k, g = {k, w: 0, rs: [], zs: [], ck: [q.s.pk, q.s.d.forced, z.ci, q.sc, hurt[r]].join('|')}); z.g[hurt[r]] = g; }
          g.w += w[r]; g.rs.push(r); g.zs.push(z); }
        if (KEEP.length) { const at = E.popKeep(Int32Array.from(KEEP, e => e.r)); KEEP.forEach((e, i) => e.g.kept.push({id: at + i, w: e.w, hp: e.hp, d: e.d, t})); KEEP.length = 0; }
        for (const q of seen) for (const z of q.ps) if (z.w) book(q, z); if (!byK.size) { alive = []; break; }
        // very rare versions of a situation share one group
        { const C = new Map(); for (const [k, g] of [...byK]) if (g.w < 4 / N) { let e = C.get(g.ck); if (!e) C.set(g.ck, e = {k: '~' + g.ck, w: 0, rs: [], zs: []}); for (let i = 0; i < g.rs.length; i++) { e.rs.push(g.rs[i]); e.zs.push(g.zs[i]); } e.w += g.w; byK.delete(k); } for (const [k, g] of C) byK.set(k, g); }
        const GL = [...byK.values()], tot = GL.reduce((a, g) => a + Math.sqrt(g.w), 0), all = GL.reduce((a, g) => a + g.w, 0), NT = Math.max(20, N * Math.min(1, 2 * Math.sqrt(all)));
        const CHO = [], CIX2 = new Map(), choId = s => { let i = CIX2.get(s); if (i === undefined) { CIX2.set(s, i = CHO.length); CHO.push(s); } return i; };
        let cap = 0; for (const g of GL) cap += g.n = Math.max(1, Math.round(NT * Math.sqrt(g.w) / tot));
        const runs = new Int32Array(4 * cap), from = new Int32Array(cap), fz = new Array(cap), nw = new Float64Array(cap); let R = 0;
        for (const g of GL) { const n = g.n, each = g.w / n, m = g.rs.length;   // systematic choice in HP order: a chosen fight stands for g.w / n
          const ord = new Uint32Array(m), key2 = new Float64Array(m); const d0 = g.zs[0]; for (let i = 0; i < m; i++) { ord[i] = i; const b = 12 * g.rs[i]; let v = 0; for (let k = 0; k < NM; k++) v = v * 1.7 + hp[b + k]; key2[i] = v; } ord.sort((a, b) => key2[a] - key2[b] || a - b);
          let u = each * x.rng(), acc = 0, c = 0; for (let i = 0; i < m; i++) { const j = ord[i], r = g.rs[j]; acc += w[r]; while ((u < acc || i === m - 1) && c < n) { runs[4 * R] = r; runs[4 * R + 1] = choId(g.zs[j].ch); runs[4 * R + 2] = c; runs[4 * R + 3] = n; from[R] = r; fz[R] = g.zs[j]; nw[R] = each; R++; c++; u += each; } } }
        // ---- the turn
        const seed = Math.floor(x.rng() * 2 ** 48), out = {hp: new Int16Array(12 * R), sit: new Int32Array(R), ev: new Int32Array(R), end: new Uint8Array(R)};
        const res = E.popStep(runs.subarray(0, 4 * R), CHO, seed, out, threads); A.runs += R; if (res[2]) { bad = res[2]; return {why: bad}; }
        A.turns[t - 1] = A.turns[t - 1] || {t, n: 0, groups: 0}; A.turns[t - 1].n += R; A.turns[t - 1].groups = Math.max(A.turns[t - 1].groups, GL.length);
        L.push({runs, CHO, seed, from, fz, hp0: hp, hp: out.hp, ev: out.ev, R});
        const nh = new Uint8Array(R), ns = new Int32Array(R), np = new Int32Array(R), npa = new Int32Array(R), al = [], won = [];
        for (let r = 0; r < R; r++) { const f = from[r], z = fz[r], c = z.c, W = nw[r], e = evX(out.ev[r]), C = z.st || (z.st = cst(c)), b = 12 * r, b0 = 12 * f; C.n++; C.w += W; C.ai.set(e.ai, (C.ai.get(e.ai) || 0) + W);
          let hu = hurt[f], badD = false, any = false; for (let i = 0; i < NM; i++) { const h = out.hp[b + i]; C.h[3 * i] += W; C.h[3 * i + 1] += W * h; C.h[3 * i + 2] += W * h * h; if (i < N1 && h <= 0 && hp[b0 + i] > 0 && !npc(i)) any = true; }
          npa[r] = pathId(path[f], c.line, e);
          if (any) for (let i = 0; i < N1; i++) if (out.hp[b + i] <= 0 && hp[b0 + i] > 0 && !npc(i)) { const n = NAMES[i]; A.deaths[n] = (A.deaths[n] || 0) + W; if (!sack[i]) badD = true;
            const cz = e.why.find(y => LID(sname(y.split(':')[0])) === LID(sname(n))) || n + ': ?', k = `${cz}, turn ${t}`; let q = A.causes.get(k); if (!q) A.causes.set(k, q = {p: 0, n: 0, sack: sack[i], c, ways: new Map()}); q.p += W; q.n++; if (!sack[i]) { way(q.ways, npa[r], W, isl, t, r); const oc = cst(ownCase(PLAN, c)); oc.death += W; } }
          const en = out.end[r]; if ((badD || en === 2) && !hu) { hu = 1; I.any += W; A.anyN++; }
          nh[r] = hu; ns[r] = z.scope; np[r] = z.ci; if (en === 1) { I.win += W; if (gz && gz.more) { won.push(r); CR.w.push(W); CR.hurt.push(hu); } continue; } if (en === 2) { I.loss += W; continue; } al.push(r); }
        if (won.length) CR.v.push(E.popCarry(Int32Array.from(won)));
        hp = out.hp; sit = out.sit; ev = out.ev; w = nw; hurt = nh; sc = ns; pv = np; path = npa; alive = al;
      }
      for (const r of alive) A.open += w[r];
      // the first pass only learns the situations and how long a pass takes: then as many fights a pass as lets ~16 of them into the time
      if (pilot) { pilot = false; const left = Math.max(500, T1 - Date.now()), dt = Math.max(1, Date.now() - TP); N = Math.round(Math.max(600, Math.min(16000, 1000 * left / 24 / dt))); for (const q of DK.values()) for (const z of q.ps || []) z.st = null; clean(); isl = -1; PILOT = 1; continue; }
      A.isl.push(I); if (isl + 1 >= 12 && isl % 2 && !(gz && gz.K)) { const se = seOf(A.isl.map(q => q.any)), sw = seOf(A.isl.map(q => q.win)); if (o.tick) o.tick(A.isl.length, se); if (se <= (o.se || 0.0005) && sw <= 1.5 * (o.se || 0.0005)) break; }
      if (o.breathe) await new Promise(r => setImmediate(r));
    }
    function way(M, id, W, isl, t, r) { const e = M.get(id); if (!e) M.set(id, {w: W, top: W, at: [isl, t, r]}); else { e.w += W; if (W > e.top) { e.top = W; e.at = [isl, t, r]; } } }
    function book(q, z) { const p = z.p, W = z.w; for (const s of p.skips || []) { const c = cst(s.c); c.bp += W; c.bwhy[s.why] = (c.bwhy[s.why] || 0) + W; } if (p.c && !p.auto) for (const c of [...(p.via || []), p.c]) { const s = cst(c); s.p += W; s.used = 1; }
      if (!z.ch && p.blocked) { const c = cst(p.c), f = p.fit; c.bp += W; c.bwhy[p.err] = (c.bwhy[p.err] || 0) + W; if (f) { const g = cst(f); g.cp += W; g.cby[p.c.line] = (g.cby[p.c.line] || 0) + W; } } }
    function steer(q, z, r, t, W, hu, pa, isl, hp) { const p = z.p, d = q.s.d, bl = p.blocked ? {line: p.c.line, why: p.err, fits: p.fit ? p.fit.line : null} : null, err = z.err || null, k = [q.s.pk, d.forced, err || '', bl ? JSON.stringify(bl) : '', hu].join('|');
      let g = A.steer.get(k); if (!g) { const pl = /^steer by line (\d+)$/.exec(err || ''); A.steer.set(k, g = {d, p: 0, box: NAMES.map(() => null), t: null, err, bl, planned: pl ? {line: +pl[1]} : null, hurt: !!hu, ds: new Map(), ways: new Map(), at: []}); }
      if (o.keep && !hu && !g.planned) { g.kept = g.kept || []; KEEP.push({g, r, w: W, hp: Array.from(hp.subarray(12 * r, 12 * r + NM)), d}); }
      g.p += W; g.t = hull(g.t, t); for (let i = 0; i < NM; i++) g.box[i] = hull(g.box[i], hp[12 * r + i]); g.ds.set(q.s, (g.ds.get(q.s) || 0) + W); way(g.ways, pa, W, isl, t - 1, r); }

    // ---------- the report: every sum over the passes / their number
    const K = A.isl.length, sc1 = 1 / K, se = seOf(A.isl.map(q => q.any)), mean = f => A.isl.reduce((a, q) => a + f(q), 0) / K; REP.setStart({mx: st.mx, hp: st.hp});
    for (const c of PLAN.cases || []) { const z = A.cases.get(c); c.p = c.used = c.death = c.bp = c.cp = 0; c.st = null; c.bwhy = {}; c.cby = {}; if (!z) continue; c.p = z.p * sc1; c.used = z.used || 0; c.death = z.death * sc1; c.bp = z.bp * sc1; c.cp = z.cp * sc1; for (const [k, v] of Object.entries(z.bwhy)) c.bwhy[k] = v * sc1; for (const [k, v] of Object.entries(z.cby)) c.cby[k] = v * sc1;
      if (z.n) c.st = {n: z.n, w: z.w * sc1, ai: Object.fromEntries([...z.ai].map(([k, v]) => [k, v * sc1])), h: Object.fromEntries(NAMES.map((_, i) => [i, [z.h[3 * i] * sc1, z.h[3 * i + 1] * sc1, z.h[3 * i + 2] * sc1]]))}; }
    // the steps of a fight up to its run r of turn t (sample.js printWays' shape); say: the turn's text, by playing it again with the same dice
    const stepsOf = ([isl, t, r]) => { const L = LIN[isl], at = []; for (let k = t, q = r; k >= 1; k--) { at[k - 1] = q; q = L[k - 1].from[q]; } if (!at.length) return [];
      const q3 = new Int32Array(3 * t), ch = [], sd = new Float64Array(t); for (let k = 0; k < t; k++) { const g = L[k], q = at[k]; q3[3 * k] = q; q3[3 * k + 1] = g.runs[4 * q + 2]; q3[3 * k + 2] = g.runs[4 * q + 3]; ch.push(g.CHO[g.runs[4 * q + 1]]); sd[k] = g.seed; }
      const r0 = L[0].from[at[0]], recs = x.DBL ? null : L.S0 ? E.popReplay(q3, ch, sd, L.S0.reg[r0], L.S0.hp.slice(6 * r0, 6 * r0 + 6), L.S0.pp.slice(24 * r0, 24 * r0 + 24)) : E.popReplay(q3, ch, sd), b = recs && ENG.popFacade(); if (b) { x.setBAT(b); REP.setB(b); }
      return at.map((q, k) => { const g = L[k], z = g.fz[q], hp0 = Array.from(g.hp0.subarray(12 * g.from[q], 12 * g.from[q] + NM)), d = z.d || (z.d = dOf(z)), e = evX(g.ev[q]);
        return {t: k + 1, line: z.c.line, text: z.c.text, mes: d.mes || [d.me], foes: d.foes || [d.foe], forced: !!d.forced, hp: hp0, ev: e.ev, say: recs ? REP.sayLines(ENG.popLines(recs[k]), hp0) : null, st: x.DBL ? null : {[d.me]: REP.monText(d, d.me, d.boosts.me), [d.foe]: REP.monText(d, d.foe, d.boosts.foe)}}; }); };
    const PD = new Map(); for (const q of DK.values()) for (const z of q.ps || []) PD.set(z, q.s.d); const dOf = z => PD.get(z) || START.d;
    const waysOf = M => { const L = [...M.values()].sort((a, b) => b.w - a.w), tot = L.reduce((a, e) => a + e.w, 0) || 1; return L.filter((e, i) => i === 0 || e.w / tot >= 0.01).slice(0, 2).map(e => ({share: e.w / tot, steps: stepsOf(e.at)})); };
    const waysText = M => { const out = []; if (o.ways) REP.printWays(l => out.push(l), waysOf(M)); return out; };
    const rows = [...A.steer.values()].sort((a, b) => b.p - a.p).map(g => { const D = [...g.ds].map(([s, W]) => ({d: s.d, w: W})), sts = [...D.reduce((m, q) => { const k = REP.stText(q.d, NAMES); return m.set(k, (m.get(k) || 0) + q.w); }, new Map())].sort((a, b) => b[1] - a[1]).map(q => q[0]), fd = fieldTags(D, i => NAMES[i]);
      const tags = [...sts.slice(0, 1).filter(Boolean), ...fd].join(', ') + (sts.length > 1 ? ` or ${sts.length - 1} other version${sts.length > 2 ? 's' : ''}` : ''), tag = tags ? `  [${tags.trim()}]` : '';
      return {p: g.p * sc1, hurt: g.hurt, planned: g.planned, err: g.err, bl: g.bl, send: !!g.d.forced, head: REP.pairs(g.d, g.box, NAMES), tail: `${g.hurt ? '  (after a death)' : ''}${tag}   turn ${g.t[0] === g.t[1] ? g.t[0] : g.t.join('-')}`, blText: g.bl ? blockedText(PLAN, g.bl) : '', ai: () => '', party: NAMES.slice(0, N1).map((n, k) => (npc(k) ? '' : n + ' ' + REP.rgs(g.box[k], k))).filter(Boolean).join(', '), ways: waysText(g.ways)}; });
    const deaths = {}; for (const [k, v] of Object.entries(A.deaths)) deaths[k] = v * sc1;
    const causes = {}; { let i = 0; for (const [k, v] of [...A.causes].sort((a, b) => b[1].p - a[1].p)) causes[k] = {p: v.p * sc1, n: v.n, sack: v.sack, c: v.c, ways: v.sack || i++ >= (o.v ? 99 : 6) ? [] : waysText(v.ways)}; }
    return {win: mean(q => q.win), loss: mean(q => q.loss), any: mean(q => q.any), any2: se * se, anyN: A.anyN, deaths, causes, open: A.open * sc1, turns: A.turns, carry: CARRY, steer: A.steer, isl: A.isl, rows, fights: null, names: NAMES, islands: K, se, runs: A.runs, N, ms: Date.now() - T0, sits: SITS.length, evs: EVS.length};
  }
  // a gauntlet (several trainer: headers): its fights one after another, the same passes through all of them, each fight from the ways that pass
  // won the one before. One start is played out in JS per lead, items and statuses (and the lead's berry thresholds); HP and PP are set per fight
  function startsOf(C, regs) {
    const {line} = x, base = line._p1, ss = line.startState, pp0 = line.startPP, nm = s => s.handle || s.species, nM = base.length, SID = ['', ...ENG.ids().conditions];
    const n = C.w.length, v = new Int32Array(48 * n), out = {w: Float64Array.from(C.w), hurt: Uint8Array.from(C.hurt), reg: new Int32Array(n), hp: new Int16Array(6 * n).fill(-1), pp: new Int8Array(24 * n).fill(-1)}; { let o = 0; for (const a of C.v) { v.set(a, o); o += a.length; } }
    for (let r = 0; r < n; r++) { const q = v.subarray(48 * r, 48 * r + 48); let lead = 0; while (lead < nM && q[8 * lead] <= 0) lead++; const lh = q[8 * lead] / regs.mx[lead], k = [lead, lh > 0.5 ? 0 : lh > 1 / 3 ? 1 : lh > 0.25 ? 2 : 3, lh === 1, ...Array.from({length: nM}, (_, i) => (q[8 * i] > 0 ? q[8 * i + 1] + '.' + q[8 * i + 2] : 'x') + (q[8 * i + 3] ? 'i' : ''))].join();
      let g = regs.m.get(k); if (!g) { const c = Array.from({length: nM}, (_, i) => ({hp: q[8 * i], st: SID[q[8 * i + 1]] || '', slp: q[8 * i + 2], item: q[8 * i + 3] ? base[i].item || '' : '', pp: Array.from(q.subarray(8 * i + 4, 8 * i + 4 + base[i].moves.length))}));
        try { const sets = base.map((s, i) => Object.assign({}, s, {item: c[i].item})), order = [lead, ...sets.map((_, i) => i).filter(i => i !== lead)]; line._p1 = order.map(i => sets[i]);
          line.startState = {p1: Object.fromEntries(c.map((m, i) => [nm(sets[i]), m.hp + (m.st ? ':' + (m.st === 'slp' && m.slp ? 'slp' + m.slp : m.st) : '')]))}; line.startPP = Object.fromEntries(c.map((m, i) => [nm(sets[i]), m.pp]));
          const st = x.startState(b => { if (lead > 0) { const t = b.p1.team.slice(); b.p1.team = sets.map((_, i) => t[order.indexOf(i)]); } }), op = ENG.popOpen(st.snap); if (op.why) return {why: op.why}; g = {reg: op.id, st, dh: c.map((m, i) => st.hp[i] - m.hp)}; regs.m.set(k, g); regs.first = regs.first || g; }
        finally { line._p1 = base; line.startState = ss; if (pp0) line.startPP = pp0; else delete line.startPP; } }
      out.reg[r] = g.reg; for (let i = 0; i < nM; i++) { const h = q[8 * i]; out.hp[6 * r + i] = h > 0 ? Math.max(1, Math.min(g.st.mx[i], h + g.dh[i])) : 0; for (let j = 0; j < 4; j++) out.pp[24 * r + 4 * i + j] = q[8 * i + 4 + j]; } }
    return out; }
  async function gauntlet(o) {
    const P0 = x.PLAN.whole || x.PLAN, F = P0.fights, all = P0.cases || [], warn = new Set(), A = {win: 0, loss: 0, any: 0, anyN: 0, deaths: {}, causes: {}, open: 0, turns: [], rows: [], fights: [], runs: 0, ms: 0}; let from = null, K = 0, regs = null, anyI = null, winI = null, gN = 0;
    for (let k = 0; k < F.length; k++) {
      try { x.setPlan(Object.assign({}, P0, {whole: P0, trainer: F[k].trainer, cases: all.filter(c => c.fight === k || c.helper)}, k ? {start: {}, live: undefined} : {})); } catch (e) { return {bad: [`line ${F[k].line}: ${e.message}`]}; }
      if (x.DBL) return {bad: [`line ${F[k].line}: ${F[k].trainer} is a double battle: a gauntlet is singles for now`]};
      const s0 = x.startState(), chk = x.checkPlan(s0.mx); if (chk.bad.length) return {bad: chk.bad}; chk.warn.forEach(w => warn.add(w));
      let gz = {k, K, N: gN, from: null, more: k < F.length - 1}; if (k) { regs = {m: new Map(), mx: s0.mx, first: null}; const L = []; for (const C of from) { const z = startsOf(C, regs); if (z.why) return z; L.push(z); } if (!regs.first) break; gz = Object.assign(gz, {from: L, st: regs.first.st, reg: regs.first.reg}); }
      const T = await fight(Object.assign({}, o, {ms: (o.ms || 6000) / F.length}, {se: (o.se || 0.0005) / Math.sqrt(F.length)}), gz); if (T.why || T.gone) return T; K = T.islands; gN = T.N; from = T.carry;
      anyI = T.isl.map((q, i) => q.any + (anyI ? anyI[i] : 0)); winI = T.isl.map(q => q.win);
      for (const [m, p] of Object.entries(T.deaths)) A.deaths[m] = (A.deaths[m] || 0) + p; for (const [kk, v] of Object.entries(T.causes)) { const e = A.causes[kk] = A.causes[kk] || {p: 0, n: 0, sack: v.sack, c: v.c}; e.p += v.p; e.n += v.n; e.ways = e.ways && e.ways.length ? e.ways : v.ways; }
      A.any += T.any; A.anyN += T.anyN; A.loss += T.loss; A.open += T.open; A.runs += T.runs; A.ms += T.ms; A.turns.push(...T.turns.map(t => Object.assign({fight: k}, t))); A.fights.push({trainer: F[k].trainer, line: F[k].line, won: T.win, names: x.NAMES.slice()}); A.rows.push(...T.rows); if (!gz.more) A.win = T.win; }
    A.rows.sort((a, b) => b.p - a.p); A.se = seOf(anyI); A.any2 = A.se * A.se; A.islands = K; A.plan = P0; A.warn = [...warn]; return A; }
  const play = o => (x.PLAN.fights && x.PLAN.fights.length > 1 ? gauntlet(o) : fight(o, null));
  const seOf = L => { const n = L.length; if (n < 2) return 1; const m = L.reduce((a, b) => a + b, 0) / n; return Math.sqrt(L.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1) / n); };
  // --try: every option at the likeliest open spot (o.try: 'top', 'A vs X', '... #2'), one turn of each, from the fights that got there
  async function tryAll(print, o) {
    const T0 = Date.now(), {NAMES, N1} = x, pickN = /\s*#(\d+)$/.exec(o.try) || [0, 1], tq = o.try.replace(/\s*#\d+$/, '') || 'top', want = tq === 'top' ? null : /^(.+?)\s+vs\s+(.+)$/.exec(tq), pct = REP.pct;
    const T = await fight({popn: 3000, islands: 4, ms: 4000, keep: true, gone: o.gone, threads: o.threads}, null); if (T.why || T.gone) return T;
    const has = (L, s) => s.split('+').every(n => L.some(q => q >= 0 && x.nameIs(n.trim().replace(/ (full|any|[\d+-]+)$/, ''), q))), G = new Map();
    for (const g of T.steer.values()) { if (!g.kept || (want && !(has(g.d.mes || [g.d.me], want[1]) && has(g.d.foes || [g.d.foe], want[2])))) continue;   // a spot's versions apart (status, stages, field)
      for (const e of g.kept) { const st = REP.stText(e.d, NAMES), k = [x.pairKey(e.d), e.d.forced, st, JSON.stringify([e.d.mes, e.d.need, e.d.movesOf, e.d.moves, e.d.trapped])].join('|'); let v = G.get(k); if (!v) G.set(k, v = {d: e.d, st, p: 0, box: NAMES.map(() => null), t: null, L: []}); v.p += e.w / T.islands; v.t = hull(v.t, e.t); v.box = v.box.map((b, i) => hull(b, e.hp[i])); v.L.push(e); } }
    const SG = [...G.values()].sort((a, b) => b.p - a.p); if (!SG.length) { print('nothing uncovered there'); return {}; }
    const g = SG[Math.min(SG.length, +pickN[1]) - 1], d = g.d; print(`${REP.pairs(d, g.box, NAMES)}${g.st ? '  [' + g.st + ']' : ''}, turn ${g.t[0]}: ${pct(g.p)} of fights${SG.length > 1 ? `   [version ${SG.indexOf(g) + 1} of ${SG.length}; others: --try "A vs X #2"]` : ''}`);
    const opts = REP.optionsOf(d, g.box), L = g.L.sort((a, b) => b.w - a.w).slice(0, 400), wL = L.reduce((a, e) => a + e.w, 0), start = Int32Array.from(L, e => e.id); let runs = T.runs; const aiW = {w: 0, ai: {}};
    const measure = (list, N) => { for (const op of list) { E.popFrom(start); E.popState(0); const c = choiceAt(op.a); if (c.err) { op.err = c.err; continue; } const ns = L.map(e => Math.max(1, Math.round(N * e.w / wL))), R = ns.reduce((a, b) => a + b, 0), q = new Int32Array(4 * R), who = new Int32Array(R); let r = 0;
        ns.forEach((n, i) => { for (let k = 0; k < n; k++) { q[4 * r] = i; q[4 * r + 2] = k; q[4 * r + 3] = n; who[r++] = i; } }); const out = {hp: new Int16Array(12 * R), sit: new Int32Array(R), ev: new Int32Array(R), end: new Uint8Array(R)}, res = E.popStep(q, [c.s], Math.floor(x.rng() * 2 ** 48), out, 4); if (res[2]) { op.err = res[2]; continue; }
        runs += R; let w = 0; op.dead = {}; op.ko = {}; op.next = new Map(); op.risk = 0; const NM = NAMES.length;
        for (let i = 0; i < R; i++) { const e = L[who[i]], v = e.w / ns[who[i]], b = 12 * i; w += v; let any = 0; for (let m = 0; m < NM; m++) if (e.hp[m] > 0 && out.hp[b + m] <= 0) { if (m < N1 && x.npc(m)) continue; const D = m < N1 ? op.dead : op.ko; D[NAMES[m]] = (D[NAMES[m]] || 0) + v; if (m < N1 && !x.isSack(NAMES[m])) any = 1; } op.risk += any * v;
          const en = out.end[i], sd = en ? null : sitX(out.sit[i]).d, k = en ? (en === 1 ? 'WIN' : 'LOSS') : x.pairKey(sd) + sd.forced; let z = op.next.get(k); if (!z) op.next.set(k, z = {d: sd, end: en ? k : 'turn', p: 0, box: NAMES.map(() => null)}); z.p += v; for (let m = 0; m < NM; m++) z.box[m] = hull(z.box[m], out.hp[b + m]);
          const a = evX(out.ev[i]).ai; aiW.ai[a] = (aiW.ai[a] || 0) + v; aiW.w += v; }
        op.risk /= w; for (const D of [op.dead, op.ko]) for (const k of Object.keys(D)) D[k] /= w; for (const z of op.next.values()) z.p /= w; op.kos = Object.values(op.ko).reduce((a, b) => a + b, 0); } };
    measure(opts, 3000); const ok = opts.filter(q => !q.err).sort((a, b) => a.risk - b.risk || b.kos - a.kos); if (!ok.length) return {why: opts.length ? opts[0].err : 'no option there'};
    print('  ' + REP.aiText(aiW).trim()); REP.printTry(print, ok, o); print(`${opts.length} options, ${runs} turns played, ${((Date.now() - T0) / 1000).toFixed(2)} s`); return {}; }
  const choiceAt = act => { try { const b = ENG.popFacade(); x.setBAT(b); const p = x.actOf(act, b); return {s: x.DBL ? SN.S2.toChoice(b, p, [null, null]) : S.toChoice(b, p)}; } catch (e) { return {err: e.message}; } };
  return {play, tryAll};
};
