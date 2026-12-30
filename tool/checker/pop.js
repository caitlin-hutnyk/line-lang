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
  const WARM = new Map(), GIX = new Map(); let LASTN = null;   // the last check's: the plan family by context, the group classes, its size
  let SEQ = 0, KEY = '', SITS = [], EVS = [], START = null, EVKEY = new Map(), IOKEY = new Map();
  const sitX = id => { let s = SITS[id]; if (s) return s; E.popSit(id); const b = ENG.popFacade(); x.setBAT(b); const d = x.descOf(b); s = SITS[id] = {id, d, act: new Map(), pk: x.pairKey(d)}; return s; };
  // a trust block where it is called, as pop.cpp trustEnd reads it (trust.js apply says the same on the JS battle)
  const trustOf = (T, b) => { const up = q => q.active.filter(p => p && p.hp > 0 && !p.fainted), mes = up(b.p1), foes = up(b.p2), all = mons(b), ix = p => { const i = all.indexOf(p), n = x.N1; return i < n ? i : 6 + i - n; }, bad = m => { throw new Error(`trust ${T.name}: ${m}`); };
    if (!mes.length || !foes.length) bad('needs our mon and the foe on the field'); const E = T.ends;
    const gone = E.faints.map(n => (n === 'foe' ? foes[0] : foes.find(q => TR.isMon(n, q))) || bad(`ends says ${n} faints, but ${foes.map(q => q.name).join(' + ')} ${foes.length > 1 ? 'are' : 'is'} in`));
    const sets = E.mons.map(m => { const pm = Object.keys(m.pp); return [m, (m.n === 'me' ? mes[0] : m.n ? mes.find(q => TR.isMon(m.n, q)) : mes.find(q => pm.every(k => q.moveSlots.some(y => y.id === k))) || mes[0]) || bad(`ends sets ${m.n}'s HP, but ${mes.map(q => q.species.name).join(' + ')} ${mes.length > 1 ? 'are' : 'is'} in`)]; });
    const ST = ['atk', 'def', 'spa', 'spd', 'spe', 'accuracy', 'evasion'], one = ([m, p]) => 'm' + ix(p) + (m.hp ? ':h' + TR.points(m.hp, p.maxhp).join() : '') + (m.status !== undefined ? ':s' + (m.status ? ENG.vidOf(m.status) : 0) : '') + Object.entries(m.boosts).map(([k, v]) => `:b${ST.indexOf(k)}=${v}`).join('') + (m.noItem ? ':i' : '')
      + Object.entries(m.pp).map(([mv, n]) => { const i = p.moveSlots.findIndex(y => y.id === mv); if (i < 0) bad(`${p.species.name} has no ${mv}`); return `:p${i}=${Math.min(n, p.moveSlots[i].maxpp)}`; }).join('');
    const clear = E.clear.map(f => { const y = /^(our|foe) (.+)$/.exec(f); return y ? `c${y[1] === 'our' ? 0 : 1}=${ENG.vidOf(LID(y[2]))}` : / terrain$/.test(f) ? 't' : f === 'trick room' ? 'p' : 'w'; }).join('');
    return `trust ${T.risk || 0};${ix(sets.length ? sets[0][1] : mes[0])};${gone.map(ix).join()};${sets.map(one).join('')};${clear}`; };
  // "switch 3" as "switch @<team index>": the party's order differs between the fights of a situation (pop.cpp ourChoice)
  const teamed = (b, s) => String(s).replace(/switch (\d+)/g, (m, n) => 'switch @' + mons(b).indexOf(b.p1.pokemon[n - 1]));
  // our action as the battle's choice string there; {err} when it cannot be made
  const choiceOf = (s, act) => { let c = s.act.get(act); if (c !== undefined) return c; if (s.id < 0) E.popState(0); else E.popSit(s.id); const b = ENG.popFacade(); x.setBAT(b);
    try { const p = x.actOf(act, b); c = {s: p.trust ? trustOf(p.trust, b) : teamed(b, x.DBL ? SN.S2.toChoice(b, p, Object.assign([null, null], {oursOnly: true})) : S.toChoice(b, p))}; } catch (e) { c = {err: e.message}; } s.act.set(act, c); return c; };
  const evX = id => { let e = EVS[id]; if (e) return e; const lines = ENG.popLines(E.popEvents(id)), all = x.allMons(); const evt = stepEvents(lines, all), ev = REP.turnEvents(lines), k = evt.join();
    let kid = EVKEY.get(k); if (kid === undefined) EVKEY.set(k, kid = EVKEY.size); const inout = ev.filter(t => / fainted$| came in$/.test(t)).join(',');
    let io = IOKEY.get(inout); if (io === undefined) IOKEY.set(inout, io = IOKEY.size); return EVS[id] = {evt, kid, io, why: faintCauses(lines, all), ai: lines.filter(l => /^\|move\|p2/.test(l)).map(l => LID(l.split('|')[3])).join('+') || '-', ev}; };

  // one fight, set up: {pass(N, S0): one pass of N fights (S0: a gauntlet's later fight: the starts); report(): the sums in the plan's words}. gz:
  // null, or a gauntlet's place: {k, st + reg: the start its situations belong to (later fights), more: another fight follows}. Between the passes of
  // several fights each has its own native side (popCtx) and its own situations: enter() brings them back
  function setup(o, gz) {
    const {PLAN, NAMES, N1} = x, T0 = Date.now(), NM = NAMES.length, npc = i => x.npc(i), sack = NAMES.map(n => x.isSack(n));
    const st = gz && gz.st ? gz.st : x.startState(); E.popCtx(gz ? gz.k : 0); KEY = ''; START = st; REP.setStart({mx: st.mx, hp: st.hp}); x.setMAXHP(st.mx);
    const op = gz && gz.st ? {id: gz.reg} : ENG.popOpen(st.snap); if (op.why) return {why: op.why};
    const usesPP = !!PLAN.foePP || (PLAN.cases || []).some(c => c.conds.some(q => q.pp || q.spare || q.foe)) || !!(PLAN.saves || []).length;
    // plan-side interning: scopes, the line before, group classes; PIECE: what each native piece is
    const SCOPES = [[]], SCIX = new Map([['', 0]]), scopeId = a => { const k = a.join(); let i = SCIX.get(k); if (i === undefined) { SCIX.set(k, i = SCOPES.length); SCOPES.push(a); } return i; };
    const CASES = [null], CIX = new Map(), caseId = c => { if (!c) return 0; let i = CIX.get(c); if (i === undefined) { CIX.set(c, i = CASES.length); CASES.push(c); } return i; };
    // group classes keep their numbers over edits (a case is its text): what the last check of this fight learnt about them starts this one off
    const fam = JSON.stringify([PLAN.trainer, x.line._p1.map(s => [s.species, s.item]), gz && gz.k]), warm = WARM.get(gz ? gz.k : 0) === fam; WARM.set(gz ? gz.k : 0, fam); if (!warm || GIX.size > 5e5) GIX.clear(); const TXC = new Map(), txt = c => { if (!c) return ''; let s = TXC.get(c); if (s === undefined) { let n = 0; for (const q of TXC.keys()) if (q.text === c.text) n++; TXC.set(c, s = c.text + '#' + n); } return s; }; for (const c of PLAN.cases || []) txt(c);
    const BYL = new Map((PLAN.cases || []).map(c => [c.line, c])), scTxt = sc => SCOPES[sc].map(l => (BYL.has(l) ? txt(BYL.get(l)) : JSON.stringify(l))).join('&'), grpId = k => { let i = GIX.get(k); if (i === undefined) GIX.set(k, i = GIX.size); return i; }, CHOS = [], choId = s => { const i = E.popChoice(s); CHOS[i] = s; return i; }; let MEM = null;
    const EVON = !!PLAN.events, PIECE = [], bits = f => NAMES.slice(0, N1).reduce((a, _, i) => a | (f(i) ? 1 << i : 0), 0); let evN = 0;
    SEQ++; E.popNew(x.ONCE ? 1 : 0, bits(npc), bits(i => sack[i]), NM, N1, o.keep ? 1e9 : 300, gz ? 1 : 0, warm ? 1 : 0);
    // what the cases' conditions ask about: whose status and marks (item, confusion ...), which stat stages; the rest makes no new decision
    { let sm = 0, mm = 0, bm = 0; const who = n => (n === 'me' ? 1 << 12 : n === 'foe' ? 1 << 13 : NAMES.reduce((a, _, i) => a | (x.nameIs(n, i) ? 1 << (i < N1 ? i : 6 + i - N1) : 0), 0) || ~0);
      for (const c of PLAN.cases || []) for (const q of c.conds) { if (q.mk) mm |= who(q.n); else if (q.b) bm |= 1 << ['atk', 'def', 'spa', 'spd', 'spe', 'accuracy', 'evasion'].indexOf(q.b); else if (q.s !== undefined) sm |= who(q.n); }
      // PP: only on which side of a condition's numbers it is; PP to spare counts foes still to come, so exact
      const pps = new Map(), ids = ENG.ids().moves, put = (side, mv, exact, r) => { const k = side + mv; let e = pps.get(k); if (!e) pps.set(k, e = {side, mv: ids.indexOf(mv) + 1, exact: 0, at: new Set()}); if (exact) e.exact = 1; if (r) { e.at.add(r[0]); e.at.add(r[1] + 1); } };
      for (const c of PLAN.cases || []) for (const q of c.conds) if (q.foe) put(1, q.pp, false, q.r || [1, 1e8]); else if (q.pp) put(0, q.pp, false, q.r || [1, 1e8]); else if (q.spare) put(0, q.spare, true); for (const s of PLAN.saves || []) put(0, s.pp, true);
      E.popSee(sm, mm, bm, Int32Array.from([...pps.values()].flatMap(e => [e.side, e.mv, e.exact, e.at.size, ...e.at]))); }
    const evInfo = n => { if (n <= evN) return; const v = new Int32Array(2 * (n - evN)); for (let i = evN; i < n; i++) { const e = evX(i); v[2 * (i - evN)] = EVON ? e.kid + 1 : 0; v[2 * (i - evN) + 1] = e.io; } E.popEvInfo(evN, v); evN = n; };
    // a decision: its pieces over the HP range seen there so far
    const decide = (id, sit, ev, sc, pv, box) => { const evt = EVON && ev >= 0 ? evX(ev).evt : [], q = {s: sitX(sit), box, sc, evt}; q.ps = x.pieces(q.s.d, box, SCOPES[sc], evt, CASES[pv]).map(p => ({p, q})); const v = [q.ps.length];
      for (const z of q.ps) { const p = z.p; z.c = p.c; z.scope = p.act ? scopeId(nextScope(SCOPES[sc], p.c, p.via)) : 0; z.err = p.err; if (p.act) { const c = choiceOf(q.s, p.act); if (c.err) z.err = c.err; else z.ch = c.s; } const ci = caseId(p.c), dims = []; let nd = 0; p.box.forEach((b, i) => { if (b[0] > box[i][0] || b[1] < box[i][1]) { nd++; dims.push(i, b[0], b[1]); } });
        v.push(z.ch === undefined ? -1 : choId(z.ch), z.scope, ci, grpId([txt(p.c), p.act, scTxt(sc)].join('|')), grpId('~' + [q.s.pk, q.s.d.forced, txt(p.c), scTxt(sc)].join('|')), nd, ...dims); }
      const at = E.popPieces(id, Int32Array.from(v)); q.ps.forEach((z, i) => { PIECE[at + i] = z; }); };
    const threads = o.threads || Math.max(1, Math.min(6, os.cpus().length - 2)), maxT = x.horizon(), ISL = [], S0S = []; let W0 = 0, CARRY = null, lastN = 0;
    const enter = () => { if (!gz) return; E.popCtx(gz.k); x.planBack(gz.plan); START = st; op.id = ENG.popOpen(st.snap).id; E.popState(0); x.setBAT(ENG.popFacade()); REP.setStart({mx: st.mx, hp: st.hp}); x.setMAXHP(st.mx); [KEY, SITS, EVS, EVKEY, IOKEY] = MEM; }, leave = () => { MEM = [KEY, SITS, EVS, EVKEY, IOKEY]; }; leave();
    const pass = (N, S0) => { const isl = ISL.length; lastN = N; CARRY = null;
      E.popTag(x.TAG ? x.line._p1.reduce((a, m, i) => a | (m.npcPartner ? 1 << i : 0), 0) : 0, (x.line.partnerSend || SN.S2.TAG_PARTNER_SEND[x.line.trainer]) === 'score'); const era = E.popBegin(op.id, (usesPP ? 1 : 0) | (isl ? 2 : 0) | (PLAN.ready ? 4 : 0), st.ivs); if (era !== KEY) { KEY = era; SITS = []; EVS = []; EVKEY = new Map(); IOKEY = new Map(); } if (!isl || gz) { E.popState(0); x.setBAT(ENG.popFacade()); }
      const rs = Math.floor(x.rng() * 2 ** 48); S0S.push(S0 || null); if (S0) { const n = S0.w.length; E.popStart(S0.reg, S0.hp, S0.pp, new Int32Array(n), new Int16Array(12 * n)); E.popPass(rs, S0.wt, S0.w, S0.hurt); } else E.popPass(rs, N / 1000);
      for (let t = 1; t <= maxT; t++) { x.setTURN(t); const L = E.popAsk(t); for (let k = 0; k < L.length; k += 30) { const box = []; for (let i = 0; i < NM; i++) box.push([L[k + 6 + i], L[k + 18 + i]]); decide(L[k], L[k + 1], L[k + 2], L[k + 3], L[k + 4], box); }
        const r = E.popGo(t, N, threads); if (r[2]) return r[2]; evInfo(r[1]); if (!r[4]) break; }
      const R = E.popPassEnd(), wt = N / 1000; W0 += wt; ISL.push({w: wt, any: R[0], win: R[1], loss: R[2]}); if (gz && gz.more) { const q = E.popWon(); CARRY = {wt, w: q.w, hurt: q.hurt, v: [q.v]}; } leave(); return ''; };
    const report = () => {
    // ---------- the sums, back in the plan's words
    const Z = E.popTake(), A = {deaths: {}, causes: new Map(), steer: new Map(), turns: Array.from(Z.tn, (n, i) => ({t: i + 1, n, groups: Z.tg[i]})), cases: new Map(), isl: ISL, runs: Z.sum[0], anyN: Z.sum[1], open: Z.sum[2]};
    const cst = c => { let z = A.cases.get(c); if (!z) A.cases.set(c, z = {p: 0, death: 0, n: 0, w: 0, ai: new Map(), h: new Float64Array(3 * NM), bp: 0, bwhy: {}, cp: 0, cby: {}}); return z; };
    const way = (M, id, W, top, at) => { const e = M.get(id); if (!e) M.set(id, {w: W, top, at}); else { e.w += W; if (top > e.top) { e.top = top; e.at = at; } } };
    PIECE.forEach((z, i) => { const W = Z.pw[2 * i] + Z.pw[2 * i + 1], p = z.p; if (!W) return; for (const s of p.skips || []) { const c = cst(s.c); c.bp += W; c.bwhy[s.why] = (c.bwhy[s.why] || 0) + W; } if (p.c && !p.auto) for (const c of [...(p.via || []), p.c]) { const s = cst(c); s.p += W; s.used = 1; }
      if (z.ch === undefined && p.blocked) { const c = cst(p.c), f = p.fit; c.bp += W; c.bwhy[p.err] = (c.bwhy[p.err] || 0) + W; if (f) { const g = cst(f); g.cp += W; g.cby[p.c.line] = (g.cby[p.c.line] || 0) + W; } }
      if (Z.pn[i]) { const C = cst(z.c); C.n += Z.pn[i]; C.w += Z.pword[i]; for (let k = 0; k < NM; k++) { C.h[3 * k] += Z.pword[i]; C.h[3 * k + 1] += Z.ph[24 * i + 2 * k]; C.h[3 * k + 2] += Z.ph[24 * i + 2 * k + 1]; } } });
    for (let k = 0; k < Z.ai.length; k += 3) { const C = cst(PIECE[Z.ai[k]].c), a = evX(Z.ai[k + 1]).ai; C.ai.set(a, (C.ai.get(a) || 0) + Z.ai[k + 2]); }
    for (let k = 0; k < Z.deaths.length; k += 10) { const [pid, ev, died, t, path, W, top, n, isl, r] = Z.deaths.subarray(k, k + 10), z = PIECE[pid], c = z.c, e = evX(ev);
      for (let i = 0; i < N1; i++) if (died >> i & 1) { const nm = NAMES[i], cz = e.why.find(y => LID(sname(y.split(':')[0])) === LID(sname(nm))) || nm + ': ?', key = `${cz}, turn ${t}`; A.deaths[nm] = (A.deaths[nm] || 0) + W; let q = A.causes.get(key); if (!q) A.causes.set(key, q = {p: 0, n: 0, sack: sack[i], c, ways: new Map()}); q.p += W; q.n += n; if (!sack[i]) { way(q.ways, path + '|' + c.line + '|' + e.io, W, top, [isl, t, r]); cst(ownCase(PLAN, c)).death += W; } } }
    const SGR = new Map(); for (let k = 0; k < Z.steer.length; k += 28) { const row = Z.steer.subarray(k, k + 28), id = row[0], z = PIECE[id >> 1], hu = id & 1, p = z.p, d = z.q.s.d, W = row[1], bl = p.blocked ? {line: p.c.line, why: p.err, fits: p.fit ? p.fit.line : null} : null, err = z.err || null, key = [z.q.s.pk, d.forced, err || '', bl ? JSON.stringify(bl) : '', hu].join('|');
      let g = A.steer.get(key); if (!g) { const pl = /^steer by line (\d+)$/.exec(err || ''); A.steer.set(key, g = {d, top: 0, p: 0, box: NAMES.map(() => null), t: null, err, bl, planned: pl ? {line: +pl[1]} : null, hurt: !!hu, ds: new Map(), ways: new Map()}); }
      SGR.set(id, g); g.p += W; g.t = hull(hull(g.t, row[2]), row[3]); for (let i = 0; i < NM; i++) g.box[i] = hull(hull(g.box[i], row[4 + i]), row[16 + i]);  }
    for (let k = 0; k < Z.steerSits.length; k += 3) { const g = SGR.get(Z.steerSits[k]), s = sitX(Z.steerSits[k + 1]); g.ds.set(s, (g.ds.get(s) || 0) + Z.steerSits[k + 2]); }
    for (let k = 0; k < Z.ways.length; k += 7) { const [id, path, w, top, isl, t, r] = Z.ways.subarray(k, k + 7); way(SGR.get(id).ways, path, w, top, [isl, t, r]); }
    for (let k = 0; k < Z.kept.length; k += 17) { const g = SGR.get(Z.kept[k + 1]); (g.kept = g.kept || []).push({id: Z.kept[k], w: Z.kept[k + 3], hp: Array.from(Z.kept.subarray(k + 5, k + 5 + NM)), d: sitX(Z.kept[k + 4]).d, t: Z.kept[k + 2]}); }

    // ---------- the report: every sum over the passes / their number
    const K = A.isl.length, sc1 = 1 / W0, se = seOf(A.isl, 'any'), mean = f => A.isl.reduce((a, q) => a + f(q), 0) / W0; REP.setStart({mx: st.mx, hp: st.hp});
    for (const c of PLAN.cases || []) { const z = A.cases.get(c); c.p = c.used = c.death = c.bp = c.cp = 0; c.st = null; c.bwhy = {}; c.cby = {}; if (!z) continue; c.p = z.p * sc1; c.used = z.used || 0; c.death = z.death * sc1; c.bp = z.bp * sc1; c.cp = z.cp * sc1; for (const [k, v] of Object.entries(z.bwhy)) c.bwhy[k] = v * sc1; for (const [k, v] of Object.entries(z.cby)) c.cby[k] = v * sc1;
      if (z.n) c.st = {n: z.n, w: z.w * sc1, ai: Object.fromEntries([...z.ai].map(([k, v]) => [k, v * sc1])), h: Object.fromEntries(NAMES.map((_, i) => [i, [z.h[3 * i] * sc1, z.h[3 * i + 1] * sc1, z.h[3 * i + 2] * sc1]]))}; }
    // the steps of a fight up to its run r of turn t (sample.js printWays' shape); say: the turn's text, by playing it again with the same dice
    const stepsOf = ([isl, t, r]) => { if (!t) return []; const L = E.popSteps(isl, t, r), q3 = new Int32Array(3 * t), ch = [], S0 = S0S[isl], r0 = L.start; for (let k = 0; k < t; k++) { q3.set(L.v.subarray(18 * k, 18 * k + 3), 3 * k); ch.push(CHOS[L.v[18 * k + 3]]); }
      const recs = x.DBL ? null : S0 ? E.popReplay(q3, ch, L.seeds, S0.reg[r0], S0.hp.slice(6 * r0, 6 * r0 + 6), S0.pp.slice(24 * r0, 24 * r0 + 24)) : E.popReplay(q3, ch, L.seeds), b = recs && ENG.popFacade(); if (b) { x.setBAT(b); REP.setB(b); }
      return ch.map((_, k) => { const v = L.v.subarray(18 * k, 18 * k + 18), z = PIECE[v[4]], d = recs ? sitX(recs[t][k]).d : z.q.s.d, hp0 = Array.from(v.subarray(6, 6 + NM)), e = evX(v[5]);
        return {t: k + 1, line: z.c.line, text: z.c.text, mes: d.mes || [d.me], foes: d.foes || [d.foe], forced: !!d.forced, hp: hp0, ev: e.ev, say: recs ? REP.sayLines(ENG.popLines(recs[k]), hp0) : null, st: x.DBL ? null : {[d.me]: REP.monText(d, d.me, d.boosts.me), [d.foe]: REP.monText(d, d.foe, d.boosts.foe)}}; }); };
    const waysOf = M => { const L = [...M.values()].sort((a, b) => b.w - a.w), tot = L.reduce((a, e) => a + e.w, 0) || 1; return L.filter((e, i) => i === 0 || e.w / tot >= 0.01).slice(0, 2).map(e => ({share: e.w / tot, steps: stepsOf(e.at)})); };
    const waysText = M => { const out = []; if (o.ways) REP.printWays(l => out.push(l), waysOf(M)); return out; };
    // the AI's exact odds there: "Dedenne: Dazzling Gleam 68%, Electroweb > Parasect 32%; Clefairy: Follow Me 50%"
    const MVN = id => require('../node_modules/@pkmn/sim').Dex.mod('gen8').moves.get(ENG.ids().moves[id - 1]).name, oddsOf = g => { const L = g.kept || [], st = Math.max(1, Math.ceil(L.length / 1200)), K = L.filter((_, i) => i % st === 0); if (!K.length || g.d.forced) return ''; const R = E.popOdds(Int32Array.from(K, e => e.id), Float64Array.from(K, e => e.w)), by = new Map(), nmOf = r => NAMES[r < 6 ? r : N1 + r - 6];
      for (let k = 0; k < R.length; k += 5) { let e = by.get(R[k]); if (!e) by.set(R[k], e = {w: 0, m: []}); e.w += R[k + 4]; e.m.push([R[k + 1] === 2 ? 'switch ' + NAMES[N1 + R[k + 2]] : MVN(R[k + 2]) + (R[k + 3] >= 0 ? ' > ' + nmOf(R[k + 3]) : ''), R[k + 4]]); }
      return [...by].map(([r, e]) => `${nmOf(r)}: ` + e.m.map(([n, v]) => [n, Math.round(100 * v / e.w)]).filter(z => z[1] >= 1).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([n, v]) => `${n} ${v}%`).join(', ')).join('; '); };
    const rows = [...A.steer.values()].sort((a, b) => b.p - a.p).map(g => { const D = [...g.ds].map(([s, W]) => ({d: s.d, w: W})), sts = [...D.reduce((m, q) => { const k = REP.stText(q.d, NAMES); return m.set(k, (m.get(k) || 0) + q.w); }, new Map())].sort((a, b) => b[1] - a[1]).map(q => q[0]), fd = fieldTags(D, i => NAMES[i]);
      const tags = [...sts.slice(0, 1).filter(Boolean), ...fd].join(', ') + (sts.length > 1 ? ` or ${sts.length - 1} other version${sts.length > 2 ? 's' : ''}` : ''), tag = tags ? `  [${tags.trim()}]` : '';
      return {p: g.p * sc1, hurt: g.hurt, planned: g.planned, err: g.err, bl: g.bl, send: !!g.d.forced, head: REP.pairs(g.d, g.box, NAMES), tail: `${g.hurt ? '  (after a death)' : ''}${tag}   turn ${g.t[0] === g.t[1] ? g.t[0] : g.t.join('-')}`, blText: g.bl ? blockedText(PLAN, g.bl) : '', ai: () => oddsOf(g), party: NAMES.slice(0, N1).map((n, k) => (npc(k) ? '' : n + ' ' + REP.rgs(g.box[k], k))).filter(Boolean).join(', '), ways: waysText(g.ways)}; });
    const deaths = {}; for (const [k, v] of Object.entries(A.deaths)) deaths[k] = v * sc1;
    const causes = {}; { let i = 0; for (const [k, v] of [...A.causes].sort((a, b) => b[1].p - a[1].p)) causes[k] = {p: v.p * sc1, n: v.n, sack: v.sack, c: v.c, at: ([...v.ways.values()].sort((a, b) => b.w - a.w)[0] || {}).at || null, ways: v.sack || i++ >= (o.v ? 99 : 6) ? [] : waysText(v.ways)}; }
    return {win: mean(q => q.win), loss: mean(q => q.loss), any: mean(q => q.any), any2: se * se, anyN: A.anyN, deaths, causes, open: A.open * sc1, turns: A.turns, steer: A.steer, isl: A.isl, rows, fights: null, names: NAMES, islands: K, W0, se, runs: A.runs, N: lastN, ms: Date.now() - T0, sits: SITS.length, evs: EVS.length,
      lin: {seq: SEQ, PIECE, SCOPES, W0, st}}; };   // what the branch tree reads (poptree.js), good until the next popNew
    return {n: 0, enter, pass, report, ISL, carry: () => CARRY, names: NAMES};
  }
  // the passes of a check, until the error bars are under the target or the time is up. one(N): one pass through the whole plan (a reason why not, or '')
  async function passes(o, ISL, one) {
    // the time is the whole wait (o.t0: when the client asked; a new server starts for a second first), but never under half of it for the fights
    const T0 = Date.now(), MS = o.ms || 8000, T1 = Math.max(T0 + MS / 2, Math.min(T0, o.t0 || T0) + MS + 300); const fk = JSON.stringify([x.PLAN.trainer, x.PLAN.party]), warm = !o.popn && LASTN && LASTN.k === fk; let N = o.popn || (warm ? Math.max(500, Math.min(60000, Math.round(LASTN.n / 12))) : Math.min(1000, Math.round(MS / 5))), tot = 0;
    const goal = o.se || 0.0005; for (let isl = 0; isl < (o.islands || 4000); isl++) { const TP = Date.now(); if (isl >= CH0 && TP > T1) break; if (o.gone && o.gone()) return {gone: true}; tot += N; const why = one(N); if (why) return {why};
      const L = ISL(), se = Math.max(seOf(L, 'any'), seOf(L, 'win') / 1.5), W = L.reduce((a, q) => a + q.w, 0); if (o.tick) o.tick(L.length, se); if (isl + 1 >= 12 && se <= goal) break;
      // big passes tell more per fight than many small ones: about 12 of them, as big as the error bar so far asks for. The first four are small
      // (their situations are new); a pass takes at most a sixth of the time that is left
      if (!o.popn) { const left = Math.max(200, T1 - Date.now()), dt = Math.max(0.3, Date.now() - TP); let n = 2000; if (warm && isl < 3) n = N; else if (isl >= 3) n = 1000 * (W * (se / goal) ** 2 * 1.15 - W) / Math.max(isl < 12 ? 12 - isl - 1 : 4, 1);
        N = Math.round(Math.max(left > 200 ? 500 : 200, Math.min(60000, 4 * N, n, N * left / 6 / dt))); }
      if (o.breathe) await new Promise(r => setImmediate(r)); }
    if (!o.popn) { const L = ISL(), r = Math.max(seOf(L, 'any'), seOf(L, 'win') / 1.5) / goal; LASTN = {k: fk, n: tot * Math.max(0.2, Math.min(1.5, 1.3 * r * r))}; } return null; }
  async function fight(o) { const T0 = Date.now(), F = setup(o, null); if (F.why) return F; const e = await passes(o, () => F.ISL, N => F.pass(N, null)); return e || Object.assign(F.report(), {ms: Date.now() - T0}); }
  // a gauntlet (several trainer: headers): its fights one after another, the same passes through all of them, each fight from the ways that pass
  // won the one before. One start is played out in JS per lead, items and statuses (and the lead's berry thresholds); HP and PP are set per fight
  function startsOf(C, regs) {
    const {line} = x, base = line._p1, ss = line.startState, pp0 = line.startPP, nm = s => s.handle || s.species, nM = base.length, SID = ['', ...ENG.ids().conditions];
    const n = C.w.length, v = new Int32Array(48 * n), out = {wt: C.wt, w: Float64Array.from(C.w), hurt: Uint8Array.from(C.hurt), reg: new Int32Array(n), hp: new Int16Array(6 * n).fill(-1), pp: new Int8Array(24 * n).fill(-1)}; { let o = 0; for (const a of C.v) { v.set(a, o); o += a.length; } }
    for (let r = 0; r < n; r++) { const q = v.subarray(48 * r, 48 * r + 48); let lead = 0; while (lead < nM && q[8 * lead] <= 0) lead++; const lh = q[8 * lead] / regs.mx[lead], k = [lead, lh > 0.5 ? 0 : lh > 1 / 3 ? 1 : lh > 0.25 ? 2 : 3, lh === 1, ...Array.from({length: nM}, (_, i) => (q[8 * i] > 0 ? q[8 * i + 1] + '.' + q[8 * i + 2] : 'x') + (q[8 * i + 3] ? 'i' : ''))].join();
      let g = regs.m.get(k); if (!g) { const c = Array.from({length: nM}, (_, i) => ({hp: q[8 * i], st: SID[q[8 * i + 1]] || '', slp: q[8 * i + 2], item: q[8 * i + 3] ? base[i].item || '' : '', pp: Array.from(q.subarray(8 * i + 4, 8 * i + 4 + base[i].moves.length))}));
        try { const sets = base.map((s, i) => Object.assign({}, s, {item: c[i].item})), order = [lead, ...sets.map((_, i) => i).filter(i => i !== lead)]; line._p1 = order.map(i => sets[i]);
          line.startState = {p1: Object.fromEntries(c.map((m, i) => [nm(sets[i]), m.hp + (m.st ? ':' + (m.st === 'slp' && m.slp ? 'slp' + m.slp : m.st) : '')]))}; line.startPP = Object.fromEntries(c.map((m, i) => [nm(sets[i]), m.pp]));
          const st = x.startState(b => { if (lead > 0) { const t = b.p1.team.slice(); b.p1.team = sets.map((_, i) => t[order.indexOf(i)]); } }), op = ENG.popOpen(st.snap); if (op.why) return {why: op.why}; g = {reg: op.id, st, dh: c.map((m, i) => st.hp[i] - m.hp)}; regs.m.set(k, g); regs.first = regs.first || g; }
        finally { line._p1 = base; line.startState = ss; if (pp0) line.startPP = pp0; else delete line.startPP; } }
      out.reg[r] = g.reg; for (let i = 0; i < nM; i++) { const h = q[8 * i]; out.hp[6 * r + i] = h > 0 ? Math.max(1, Math.min(g.st.mx[i], h + g.dh[i])) : 0; for (let j = 0; j < 4; j++) out.pp[24 * r + 4 * i + j] = q[8 * i + 4 + j]; } }
    return out; }
  async function gauntlet(o) {
    const T0 = Date.now(), P0 = x.PLAN.whole || x.PLAN, F = P0.fights, all = P0.cases || [], warn = new Set(), A = {win: 0, loss: 0, any: 0, anyN: 0, deaths: {}, causes: {}, open: 0, turns: [], rows: [], fights: [], runs: 0, ms: 0}, G = [], PARTS = [];
    for (let k = 0; k < F.length; k++) {
      const plan = Object.assign({}, P0, {whole: P0, trainer: F[k].trainer, cases: all.filter(c => c.fight === k || c.helper)}, k ? {start: {}, live: undefined} : {}); try { x.setPlan(plan); } catch (e) { return {bad: [`line ${F[k].line}: ${e.message}`]}; }
      if (x.DBL) return {bad: [`line ${F[k].line}: ${F[k].trainer} is a double battle: a gauntlet is singles for now`]};
      const s0 = x.startState(), chk = x.checkPlan(s0.mx); if (chk.bad.length) return {bad: chk.bad}; chk.warn.forEach(w => warn.add(w)); G.push({k, plan: x.planKeep(), more: k < F.length - 1, F: null, regs: {m: new Map(), mx: s0.mx, first: null}, ISL: [], w: 0, S0: [], at: []}); }
    const TOT = []; const one = N => { let C = null, any = 0, win = 0; for (const g of G) { let S0 = null;
        if (g.F) g.F.enter(); else x.planBack(g.plan);
        if (g.k) { if (!C || !C.w.length) break; S0 = startsOf(C, g.regs); if (S0.why) return S0.why; }
        if (!g.F) { const f = setup(o, g.k ? {k: g.k, plan: g.plan, more: g.more, st: g.regs.first.st, reg: g.regs.first.reg} : {k: 0, plan: g.plan, more: g.more}); if (f.why) return f.why; g.F = f; }
        const why = g.F.pass(N, S0); if (why) return why; g.S0.push(S0); g.at.push(TOT.length);   // (S0, at: for the branch tree)
        const q = g.F.ISL[g.F.ISL.length - 1]; any += q.any; win = g.more ? 0 : q.win; C = g.F.carry(); }
      // what the pass taught, from the last fight back: a won fight is worth what followed it
      { let v; for (let k = G.length - 1; k >= 0; k--) { const f = G[k].F; if (!f || f.ISL.length < f.n + 1) continue; f.n++; E.popCtx(k); v = v ? E.popLearn(v) : E.popLearn(); } }
      TOT.push({w: N / 1000, any, win}); return ''; };
    const bad = await passes(o, () => TOT, one); if (bad) return bad; const W = TOT.reduce((a, q) => a + q.w, 0);
    for (const g of G) { if (!g.F) break; const k = g.k; g.F.enter(); const f = g.F.ISL.reduce((a, q) => a + q.w, 0) / W, T = g.F.report();   // (f: a fight no pass reached counts as not reached)
      // the AI's odds at the spots the report can show, now: they are looked up in this fight's native side, and after the loop the last fight's is
      // in place (its ids there are other fights: 'popOdds: bad id' or another spot's odds; pyreb2b.line, 2026-12-29)
      if (!o.json) for (const L of [T.rows.filter(r => r.planned), T.rows.filter(r => !r.planned)]) for (const r of L.slice(0, o.v ? 999 : 8)) { const ai = r.ai(); r.ai = () => ai; }
      for (const r of T.rows) r.p *= f; for (const [m, p] of Object.entries(T.deaths)) A.deaths[m] = (A.deaths[m] || 0) + p * f; for (const [kk, v] of Object.entries(T.causes)) { const e = A.causes[kk] = A.causes[kk] || {p: 0, n: 0, sack: v.sack, c: v.c}; e.p += v.p * f; e.n += v.n; e.ways = e.ways && e.ways.length ? e.ways : v.ways; }
      A.any += T.any * f; A.anyN += T.anyN; A.loss += T.loss * f; A.open += T.open * f; A.runs += T.runs; A.turns.push(...T.turns.map(t => Object.assign({fight: k}, t))); A.fights.push({trainer: F[k].trainer, line: F[k].line, won: T.win * f, names: x.NAMES.slice()}); PARTS.push({enter: g.F.enter, plan: g.plan.PLAN, T, f, S0: g.k ? g.S0 : null, at: g.at}); A.rows.push(...T.rows); if (!g.more) A.win = T.win * f; }
    A.rows.sort((a, b) => b.p - a.p); A.se = seOf(TOT, 'any'); A.any2 = A.se * A.se; A.islands = TOT.length; A.ms = Date.now() - T0; A.plan = P0; A.warn = [...warn]; A.lin = {seq: SEQ, parts: PARTS}; return A; }
  const play = o => (x.PLAN.fights && x.PLAN.fights.length > 1 ? gauntlet(o) : fight(o, null));
  // the standard error of the passes' weighted mean (q[k]: the pass's sum, q.w its weight)
  const seOf = (L, k) => { const n = L.length; if (n < 2) return 1; const W = L.reduce((a, q) => a + q.w, 0), m = L.reduce((a, q) => a + q[k], 0) / W; return Math.sqrt(L.reduce((a, q) => a + (q[k] - q.w * m) ** 2, 0) * n / (n - 1)) / W; };
  // --try: every option at the likeliest open spot (o.try: 'top', 'A vs X', '... #2'), one turn of each, from the fights that got there
  async function tryAll(print, o) {
    const T0 = Date.now(), {NAMES, N1} = x, pickN = /\s*#(\d+)$/.exec(o.try) || [0, 1], tq = o.try.replace(/\s*#\d+$/, '') || 'top', want = tq === 'top' ? null : /^(.+?)\s+vs\s+(.+)$/.exec(tq), pct = REP.pct;
    const T = await fight({popn: 3000, islands: 4, ms: 4000, keep: true, gone: o.gone, threads: o.threads}, null); if (T.why || T.gone) return T;
    const has = (L, s) => s.split('+').every(n => L.some(q => q >= 0 && x.nameIs(n.trim().replace(/ (full|any|[\d+-]+)$/, ''), q))), G = new Map();
    for (const g of T.steer.values()) { if (!g.kept || g.hurt || g.planned || (want && !(has(g.d.mes || [g.d.me], want[1]) && has(g.d.foes || [g.d.foe], want[2])))) continue;   // a spot's versions apart (status, stages, field)
      for (const e of g.kept) { const st = REP.stText(e.d, NAMES), k = [x.pairKey(e.d), e.d.forced, st, JSON.stringify([e.d.mes, e.d.need, e.d.movesOf, e.d.moves, e.d.trapped])].join('|'); let v = G.get(k); if (!v) G.set(k, v = {d: e.d, st, p: 0, box: NAMES.map(() => null), t: null, L: []}); v.p += e.w / T.W0; v.t = hull(v.t, e.t); v.box = v.box.map((b, i) => hull(b, e.hp[i])); v.L.push(e); } }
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
  const choiceAt = act => { try { const b = ENG.popFacade(); x.setBAT(b); const p = x.actOf(act, b); return {s: teamed(b, x.DBL ? SN.S2.toChoice(b, p, Object.assign([null, null], {oursOnly: true})) : S.toChoice(b, p))}; } catch (e) { return {err: e.message}; } };
  return {play, tryAll, sitX, evX, seq: () => SEQ};
};
