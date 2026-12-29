// The branch tree (line-tree/1, docs/design/line_tree_schema.md) of a plan the fight player played: read off its own fights (engine/src/poptree.inc
// over the passes' lineage), so its odds are the report's. A node = a turn and a spot told the way a person reads it (who is in, statuses, stages,
// field, who is down) with the case that acts there; its p = the share of the fights that stood there. An edge's p = the share that went that
// way (a node's edges add up to it). Texts, damage and who went first come from a few of the fights, told again with the same dice.
// Drawn: spots at o.eps of the fights or more, and the likeliest way into each open spot and top death; the rest of a node's fights is its 'cut' edge.
// x = pop.js's context, P = pop.js's exports, L = prove.js LASTPOP: {r: a fight()'s result, plan, warn}, o = {eps, v, json, file, threads}.
'use strict';
const os = require('os'), LIN = require('./line');
const ROW = 31, EDGE = 84;   // stride of popTreeRows / popTreeEdges

module.exports = function poptree(x, P, L, print, o) {
  const T0 = Date.now(), T = L.r, STAT = process.env.RNB_PROVE_POPSTAT ? [] : null, mark = k => { if (STAT) STAT.push(k + ' ' + (Date.now() - T0)); }, by = (a, b) => b.p - a.p;
  const parts = T.lin.parts || [{enter: () => {}, plan: L.plan, T, f: 1, S0: null, at: null}], tops = Object.entries(T.causes).filter(e => !e[1].sack).sort((a, b) => by(a[1], b[1]));
  // the deaths that get a trace: each cause's likeliest way (a gauntlet's: in the fight where it happens most)
  const traces = tops.filter(([k]) => parts.some(q => q.T.causes[k] && q.T.causes[k].at)).slice(0, o.v ? 99 : 6).map(([cause, v]) => { const L = parts.map((q, k) => [k, q.T.causes[cause]]).filter(q => q[1] && q[1].at).sort((a, b) => b[1].p * parts[b[0]].f - a[1].p * parts[a[0]].f); return {cause, p: v.p, k: L[0][0], at: L[0][1].at, B: [], keys: [], steps: [], dm: -1}; });
  // a gauntlet's fights from the last to the first: a won fight's edge leads to where the next one started
  parts.forEach((q, k) => { q.prev = parts[k - 1] || null; }); let step0 = 0; for (const q of parts) { q.enter(); q.step0 = step0; step0 += x.E.popTreeStarts(-1)[0]; }
  for (let k = parts.length - 1; k >= 0; k--) { parts[k].enter(); Object.assign(parts[k], build(x, P, parts[k], parts[k + 1] || null, traces.filter(t => t.k >= k), o, mark)); }
  const whole = parts.length > 1 ? join(parts, x) : parts[0], {nodes, edges, goals, NAMES, MAXHP} = whole, PLAN = L.plan;
  nodes.forEach((n, i) => { n.id = 'n' + (i + 1); }); edges.forEach((e, i) => { e.id = 'e' + (i + 1); }); goals.sort(by).forEach((g, i) => { g.id = 'g' + (i + 1); });
  for (const t of traces) { t.mon = t.dm >= 0 ? NAMES[t.dm] : t.cause.split(':')[0]; t.summary = parts[t.k].W.traceSummary(t.dm, t.B); t.key = t.keys; t.concrete = true; for (const q of t.steps) { q.node = q.node.id; q.edge = q.edge.id; } }

  const X = {NAMES, N1: x.N1, PLAN, MODE: 'model', MAXHP, EPS: o.eps, pc: x.report.pct}, safe = goals.filter(g => !g.afterDeath).reduce((a, g) => a + g.p, 0), {output} = require('./tree_out')(X, parts[0].dexOf);
  Object.assign(X, {anyDeath: T.any, wins: T.win, losses: T.loss, pruned: 0, open: T.open, perMon: T.deaths, top: tops, warn: L.warn, seconds: T.ms / 1000, runs: T.runs, caseDeath: new Map((PLAN.cases || []).map(c => [c, c.death || 0])), fights: parts.length > 1 ? parts.map((q, k) => ({trainer: q.plan.trainer, p: k ? parts[k - 1].T.win * parts[k - 1].f : 1, step: q.step0 + 1})) : null,
    verdict: safe > 0 ? 'INCOMPLETE PLAN' : T.any > 0 ? 'RISK' : T.open > 0 ? 'UNFINISHED' : 'SAFE', more: {se: T.se, runs: T.runs, afterDeath: goals.filter(g => g.afterDeath).reduce((a, g) => a + g.p, 0), undrawn: edges.filter(e => e.rare).reduce((a, e) => a + e.p, 0)}});
  for (const e of edges) for (const w of e.paths) delete w.rd;
  output({nodes, edges, goals, traces, T0}, print, o); mark('out'); if (STAT) print('TREESTAT ' + STAT.join('; '));
};

// a gauntlet's trees as one: the mons are the party, then every fight's foes; its steps count on from fight to fight
function join(parts, x) {
  const N1 = x.N1, NAMES = parts[0].NAMES.slice(0, N1), MAXHP = parts[0].MAXHP.slice(0, N1), nodes = [], edges = [], goals = [];
  for (const q of parts) { q.foe0 = NAMES.length; NAMES.push(...q.NAMES.slice(N1)); MAXHP.push(...q.MAXHP.slice(N1)); }
  parts.forEach((q, k) => { const ix = i => (i < N1 ? i : q.foe0 + i - N1), full = L => { const v = NAMES.map((_, i) => (i < N1 || (i >= q.foe0 && i < q.foe0 + q.NAMES.length - N1) ? null : i < q.foe0 ? [0, 0] : [MAXHP[i], MAXHP[i]])); L.forEach((b, i) => { v[ix(i)] = b; }); return v; }, at = z => (z ? Object.assign(z, {mon: ix(z.mon)}) : z);
    const D = new Map(), dOf = d => { let v = D.get(d); if (!v) D.set(d, v = Object.assign({}, d, {me: ix(d.me), foe: ix(d.foe)})); return v; };
    for (const n of q.nodes) { n.fight = k; n.step += q.step0; n.c.d = dOf(n.c.d); n.hp = full(n.hp); at(n.me); at(n.foe); const st = n.mons.map(m => m.status); n.mons = full(st).map((s, i) => ({mon: i, name: NAMES[i], hp: n.hp[i], status: typeof s === 'string' ? s : ''})); for (const h of n.dmg) { h.by = ix(h.by); h.target = ix(h.target); } nodes.push(n); }
    for (const g of q.goals) { g.fight = k; g.d = dOf(g.d); g.box = full(g.box); g.t = g.t.map(t => t + q.step0); goals.push(g); }
    for (const e of q.edges) { for (const h of e.hits) { h.by = ix(h.by); h.target = ix(h.target); } e.deaths.forEach(at); if (!e.cross) { e.sends.forEach(at); if (e.after) { at(e.after.me); at(e.after.foe); } } for (const w of e.paths) { for (const z of w.from) z[0] = ix(z[0]); if (!e.cross) for (const z of w.hp) z[0] = ix(z[0]); } edges.push(e); } });
  // (the edges into the next fight: its mons, once it has their places)
  parts.forEach((q, k) => { for (const e of q.edges) if (e.cross) { const b = e.to, d = b.c.d, t = parts[k + 1].plan.trainer; e.text += `${e.text ? '; ' : ''}the fight is won, then ${t}: ${NAMES[d.foe]}`; e.sends = [{mon: d.foe, name: NAMES[d.foe], p: 1}]; e.after = {me: {mon: d.me, name: NAMES[d.me], hp: e.ha[d.me]}, foe: {mon: d.foe, name: NAMES[d.foe], hp: b.hp[d.foe]}}; for (const w of e.paths) w.hp = [[d.me, ...w.hpAll[d.me]], [d.foe, ...b.hp[d.foe]]]; } });
  return {nodes, edges, goals, NAMES, MAXHP};
}

// one fight's nodes, edges and goals. part: {plan, T (its report), f (the share of all fights that got to it), S0 (its starts per pass), at (which pass of
// the gauntlet each of its passes was), step0}; next: the fight after it, built; traces: the deaths whose way runs through it
function build(x, P, part, next, traces, o, mark) {
  const {E, ENG, NAMES, N1} = x, {T, plan: PLAN} = part, {PIECE, SCOPES, W0, st} = T.lin, S0S = part.S0, NM = NAMES.length, threads = o.threads || Math.max(1, Math.min(6, os.cpus().length - 2)), sc1 = part.f / W0, STAT = process.env.RNB_PROVE_POPSTAT;
  const isFoe = i => i >= N1, tail = PLAN.trainer.split(' ').pop();
  x.setMAXHP(st.mx); E.popState(0); const X = {NAMES, N1, PLAN, MODE: 'model', MAXHP: st.mx, EPS: o.eps, pc: x.report.pct}; let DX = null; const dexOf = () => DX || (DX = ENG.popFacade().dex);
  const W = require('./tree_out')(X, dexOf), {nm, hull, rg, moveName, evWords, SEC, firstOf, goalWords, sides, traceKeys} = W;
  const {readLog, sayBeats} = require('./beats')({nm, isFoe, mons: x.mons, perishBy: () => LIN.perishCause(x.allMons())}), linesOf = rec => ENG.popLines(rec);

  // ---------- the plan's side of a spot: what acts there, in which lines' reach, after which events a case asks about
  const CLS = [], CIX = new Map(), cls = Int32Array.from(PIECE, z => { const p = z.p, scope = SCOPES[z.q.sc], acts = z.ch !== undefined, held = PLAN.events ? LIN.evTests(PLAN, scope).filter(t => LIN.evHolds(t, z.q.evt, q => x.monIx(z.q.s.d, q, true), N1)).map(evWords) : null;
    const e = acts ? '' : z.err || '', k = JSON.stringify([p.c && p.c.line, acts ? p.act : null, e, p.blocked ? (p.fit ? p.fit.line : null) : '', !!p.auto, scope, (p.via || []).map(c => c.line), held]); let i = CIX.get(k);
    if (i === undefined) { CIX.set(k, i = CLS.length); CLS.push({cl: p.c, fact: acts ? p.act : null, ferr: e, blk: !!p.blocked && !acts, fit: p.fit || null, auto: !!p.auto, via: p.via || [], scope, held}); } return i; });

  // ---------- the spots: rows of the lineage (turn, kind of situation, what acts there), put together when they read the same
  const R = E.popTreeRows(cls, threads), nR = R.length / ROW; mark('rows ' + nR);
  const G = []; for (let i = 0; i < nR; i++) { const g = R[ROW * i + 1], w = R[ROW * i + 4]; let e = G[g]; if (!e) e = G[g] = {w: 0, top: -1, i: 0, goal: false}; e.w += w; if (w > e.top) { e.top = w; e.i = i; } if (!CLS[R[ROW * i + 2]].fact) e.goal = true; }
  const first = (L, d) => { const v = L.filter(i => i >= 0), k = v.find(i => !d.dead[i]); return k === undefined ? v[0] : k; }, seen = d => (d.mes ? Object.assign({}, d, {me: first(d.mes, d), foe: first(d.foes, d)}) : d), act = d => (d.mes ? [...d.mes, ...d.foes].filter(i => i >= 0) : [d.me, d.foe]);
  const starts = S0S, retell = L => { const q = new Int32Array(3 * L.length); L.forEach((f, i) => q.set(f, 3 * i)); const r = E.popRetell(q, threads, starts); if (r.bad) mark('RETOLD DIFFERENTLY ' + r.bad); r.roll = new Map(); for (let k = 0; k < r.rolls.length; k += 5) { const i = r.rolls[k]; if (!r.roll.has(i)) r.roll.set(i, []); r.roll.get(i).push({roll: r.rolls[k + 1], by: r.rolls[k + 2], lo: r.rolls[k + 3], hi: r.rolls[k + 4]}); } r.recOf = i => r.rec.subarray(r.off[i], r.off[i + 1]); return r; };
  const fightOf = i => [R[ROW * i + 5], R[ROW * i] - 1, R[ROW * i + 6]];
  // (doubles: me / foe = the first of a side's active mons that still stands; mes / foes are both)
  const looks = d => JSON.stringify([d.mes, d.foes, d.need, d.me, d.foe, d.forced, d.status, d.dead, d.boosts, d.fx, d.web, d.fweb, d.rocks, d.spikes, d.tspikes]);
  const N = new Map(), rowN = new Array(nR).fill(null), rowsOf = G.map(() => []); for (let i = 0; i < nR; i++) rowsOf[R[ROW * i + 1]].push(i);
  // kinds of situation looked at: a fight of each is told again for what it looks like, its rows go to the spots
  let told = 0; const look = gs => { const L = gs.filter(g => !G[g].d), r1 = L.length ? retell(L.map(g => fightOf(G[g].i))) : null; told += L.length; L.forEach((g, j) => { const e = G[g]; e.d = seen(P.sitX(r1.sit[j]).d); const k0 = looks(e.d);
    for (const i of rowsOf[g]) { const b = ROW * i, c = CLS[R[b + 2]], hurt = R[b + 3], k = [R[b], R[b + 2], c.fact ? '' : hurt, k0].join('|'); let n = N.get(k); if (!n) N.set(k, n = {step: R[b], c: Object.assign({}, c, {d: e.d, key: k0, me: nm(e.d.me), foe: nm(e.d.foe)}), w: 0, top: -1, row: i, hurt: 0, hp: NAMES.map(() => null), out: [], in: [], keep: false, ix: -1});
      const w = R[b + 4]; n.w += w; if (w > n.top) { n.top = w; n.row = i; } n.hurt = Math.max(n.hurt, hurt); for (let m = 0; m < NM; m++) n.hp[m] = hull(n.hp[m], [Math.max(0, R[b + 7 + m]), Math.max(0, R[b + 19 + m])]); rowN[i] = n; } }); };
  // the open spots' kinds all, the others by weight until what is left is a tenth of the cut; a rarer one when a way that is drawn runs through it
  { let n = 0, rest = G.reduce((a, e) => a + (e.goal ? 0 : e.w), 0); const gs = G.map((e, g) => g).sort((a, b) => G[b].w - G[a].w).filter(g => { const e = G[g]; if (e.goal) return true; const yes = rest > 0.1 * o.eps * W0 && n++ < 3000; rest -= e.w; return yes; }); look(gs); mark('kinds ' + G.length + ' looked at ' + told); }
  const every = () => { const L = [...N.values()]; for (const n of L) n.p = n.w * sc1; return L; }, all = every(); mark('spots ' + all.length);

  // ---------- goals: the open spots in the same situation (statuses and stages apart, as a case can ask for them); together they are the report's rows
  const stOf = d => d.mes ? x.report.stText(d, NAMES) : [d.forced ? 'send' : '', d.web ? 'web' : '', d.fweb ? 'foe web' : '', d.rocks ? 'rocks' : '', ...LIN.hzTags(d), d.status[d.me] && d.status[d.me] !== 'fnt' && 'me ' + d.status[d.me], d.status[d.foe] && d.status[d.foe] !== 'fnt' && 'foe ' + d.status[d.foe], ...['me', 'foe'].flatMap(s => Object.entries(d.boosts[s]).filter(z => z[1]).map(([k, v]) => `${s} ${k} ${v > 0 ? '+' : ''}${v}`))].filter(Boolean).join(', ');
  const keptKey = (d, s, err, hurt) => JSON.stringify([d.me, d.foe, s, err || '', !!hurt]);
  const GG = new Map(); for (const n of all) { if (n.c.fact) continue; const c = n.c, d = c.d, s = stOf(d), blocked = W.blockedOf(c), pl = /^steer by line (\d+)$/.exec(c.ferr), k = JSON.stringify([d.me, d.foe, s, c.ferr, blocked, n.hurt]), kk = keptKey(d, s, c.ferr, n.hurt); let g = GG.get(k);
    if (!g) GG.set(k, g = {st: s, p: 0, nodes: [], box: null, t: null, reason: c.ferr || null, blocked, planned: pl ? {line: +pl[1]} : null, forced: !!d.forced, afterDeath: !!n.hurt, kept: new Set()}); g.p += n.p; g.nodes.push(n); g.kept.add(kk); g.box = g.box ? g.box.map((r, i) => hull(r, n.hp[i])) : n.hp.slice(); g.t = hull(g.t, [n.step, n.step]); }

  // many tiny ones (a double's stages): those under a tenth of the cut go with the biggest of the same mons and reason, as versions of it
  { const L = [...GG].sort((a, b) => b[1].p - a[1].p), big = new Map(); L.forEach(([k, g], i) => { const d = g.nodes[0].c.d, q = JSON.stringify([(d.mes || [d.me]).slice().sort(), (d.foes || [d.foe]).slice().sort(), g.forced, g.reason, g.blocked, g.afterDeath]), b = big.get(q); if (!b) big.set(q, g); else if (i >= 20 && g.p < o.eps / 10) { GG.delete(k); b.p += g.p; b.nodes.push(...g.nodes); g.kept.forEach(q => b.kept.add(q)); b.box = b.box.map((r, m) => hull(r, g.box[m])); b.t = hull(b.t, g.t); b.versions = (b.versions || 1) + 1; } }); }

  // ---------- which of them are drawn: the ones at the cut or above, and the likeliest way into each open spot and each top death
  const by = (a, b) => b.p - a.p;
  for (const n of all) if (n.p >= o.eps || (!n.c.fact && n.p >= o.eps / 4)) n.keep = true; for (const g of GG.values()) { g.n0 = g.nodes.reduce((a, b) => (b.p > a.p ? b : a)); g.n0.keep = true; }   // (a goal's p counts its spots that are too rare to draw)
  const walks = (L, f) => { const q = new Int32Array(3 * L.length); L.forEach((z, i) => q.set(z, 3 * i)); const v = E.popTreePaths(q); let at = 0; { const more = new Set(); for (const k of v) if (k >= 0 && !rowN[k]) more.add(R[ROW * k + 1]); if (more.size) look([...more]); } L.forEach((z, i) => { f(Array.from(v.subarray(at, at += z[1] + 1), k => (k < 0 ? null : rowN[k])), i); }); };
  walks(all.filter(n => !n.c.fact && n.keep).map(n => fightOf(n.row)), w => w.forEach(n => { if (n) n.keep = true; }));
  const ways = []; walks(traces.map(t => t.at), (w, i) => { ways[i] = w; w.forEach(n => { if (n) n.keep = true; }); });
  // what happened there: per node, course of events and where it led; an edge = everything that led to the same place. A node only reached through
  // ones that are not drawn gets its likeliest way drawn too
  let nodes, M; const NX = 1 << 24, lead = next ? part.at.map(p => { const j = next.at.indexOf(p); return j < 0 ? new Int32Array(0) : next.startAt[j]; }) : null;
  for (let go = 0; go < 3; go++) { nodes = every().filter(n => n.keep).sort((a, b) => a.step - b.step || by(a, b)); nodes.forEach((n, i) => { n.ix = i; }); M = E.popTreeEdges(Int32Array.from(rowN, n => (n && n.keep ? n.ix : -1)), threads, lead);
    const into = new Set(); for (let b = 0; b < M.length; b += EDGE) if (M[b + 2] >= 0 && M[b + 2] < NX) into.add(M[b + 2]); const lone = nodes.filter(n => n.step > 1 && !into.has(n.ix)); if (!lone.length) break; walks(lone.map(n => fightOf(n.row)), w => w.forEach(n => { if (n) n.keep = true; })); }
  mark('drawn ' + nodes.length); const edges = [], END = {'-1': 'win', '-2': 'loss', '-3': 'open', '-4': 'cut'}, box = (b, k) => NAMES.map((_, m) => [Math.max(0, M[b + 12 + 24 * k + m]), Math.max(0, M[b + 24 + 24 * k + m])]);
  const from = nodes.map(() => new Map());
  for (let b = 0; b < M.length; b += EDGE) { const n = nodes[M[b]], to = M[b + 2]; if (!n.c.fact) continue; let e = from[n.ix].get(to); if (!e) from[n.ix].set(to, e = {from: n, to: to >= NX ? next.nodes[to - NX] : to >= 0 ? nodes[to] : null, cross: to >= NX, end: to >= 0 ? 'turn' : END[to], w: 0, L: [], rare: to === -4});
    e.w += M[b + 3]; e.L.push({ev: M[b + 1], w: M[b + 3], b, ats: [b + 5, b + 8].map(k => [M[k], M[k + 1], M[k + 2]]).filter(z => z[0] >= 0)}); }
  for (const n of nodes) { n.lost = 0; if (!n.c.fact) continue; const L = [...from[n.ix].values()], tot = L.reduce((a, e) => a + e.w, 0); if (!(tot > 0)) L.push({from: n, to: null, end: 'cut', w: 1, L: [], rare: true});
    for (const e of L) e.p = n.p * e.w / (tot || 1); for (const e of L.sort(by)) { edges.push(e); n.out.push(e); if (e.to) e.to.in.push(e); e.L.sort((a, b) => b.w - a.w); } }
  mark('edges ' + edges.length + ' of ' + M.length / EDGE + ' courses');

  // ---------- a few of the fights told again: each node's heaviest, the commonest courses of each edge, the ones with a death, the deaths' ways
  const ask = [], tell = f => ask.push(f) - 1;
  for (const n of nodes) n.told = tell(fightOf(n.row));
  for (const e of edges) { if (e.rare) continue; let k = 0; for (const q of e.L) { q.x = P.evX(q.ev); q.dead = q.x.evt.filter(t => t[0] === 'k' && +t.slice(1) < N1 && !x.npc(+t.slice(1))).map(t => +t.slice(1)); if (k++ < (e.p >= 5 * o.eps ? 3 : e.p >= o.eps ? 2 : 1) || (q.dead.length && k < 12)) q.told = tell(q.ats[0]); } }
  const chains = traces.map((tr, i) => { const [isl, t, r] = tr.at, S = E.popSteps(isl, t, r).v; return Array.from({length: t}, (_, k) => ({n: ways[i][k], to: ways[i][k + 1], hp: Array.from(S.subarray(18 * k + 6, 18 * k + 6 + NM)), told: tell([isl, k + 1, S[18 * k]])})); });
  const r2 = retell(ask); mark('retold ' + ask.length);

  // ---------- a node's facts: its heaviest fight there
  const F = E.popFacts(r2.sit.subarray(0, nodes.length));
  nodes.forEach((n, i) => { const id = r2.sit[n.told], d = seen(P.sitX(id).d), c = n.c; c.d = d; n.turn = F[5 * i]; E.popSit(id); const ms = x.mons(ENG.popFacade()), dex = dexOf();
    const mon = (m, s) => { const p = ms[m], stt = d.status[m] && d.status[m] !== 'fnt' ? d.status[m] : '', B = d.mes ? d.boosts[m] : s ? d.boosts.foe : d.boosts.me, spe = F[5 * i + 1 + s + (d.mes && (s ? d.foes : d.mes)[1] === m ? 2 : 0)]; return {mon: m, name: nm(m), hp: n.hp[m], max: st.mx[m], status: stt, boosts: Object.fromEntries(Object.entries(B || {}).filter(z => z[1])), spe: spe < 0 ? null : spe, item: p.item ? dex.items.get(p.item).name : null, ability: p.ability ? dex.abilities.get(p.ability).name : null, dry: p.moveSlots.filter(v => v.pp <= 0).map(v => moveName(v.id))}; };
    n.me = mon(d.me, 0); n.foe = mon(d.foe, 1); if (d.mes) { n.mes = d.mes.filter(m => m >= 0).map(m => mon(m, 0)); n.foes = d.foes.filter(m => m >= 0).map(m => mon(m, 1)); } n.mons = NAMES.map((_, m) => ({mon: m, name: nm(m), hp: n.hp[m], status: d.status[m] && d.status[m] !== 'fnt' ? d.status[m] : ''}));
    n.field = [...(d.fx || []).map(f => { const m = /^(\d+):(.*)$/.exec(f); return m ? `${nm(+m[1])} ${m[2]}` : f; }), ...(d.web ? ['web'] : []), ...(d.fweb ? ['foe web'] : []), ...(d.rocks ? ['rocks'] : []), ...LIN.hzTags(d)]; n.events = c.held; });
  E.popState(0); const FB = ENG.popFacade(); mark('facts');

  // ---------- the words: what decided an outcome besides plain hits (the AI's pick, crits, misses, added effects, send-ins), off a turn's log
  const whoIs = s => { const m = /^(p[12])[a-z]?: (.*)$/.exec(s || ''); return m ? x.mons(FB).findIndex(p => p.side.id === m[1] && p.name === m[2]) : -1; };
  const chanceOf = (mv, hit) => { const m = dexOf().moves.get(mv), S = m && m.exists ? [...(m.secondaries || []), ...(m.secondary ? [m.secondary] : [])] : [], s = S.find(q => q.chance && q.chance < 100 && hit(q)); return s ? `${m.name} ${SEC(m.id, s.chance)} (${s.chance}%)` : null; };
  const sure = mv => { const m = dexOf().moves.get(mv), s = m && m.secondary; return !!(s && s.volatileStatus === 'flinch' && s.chance >= 100); };   // (Fake Out's flinch decides nothing)
  const eventsOf = lines => { const out = [], add = t => { if (t && !out.includes(t)) out.push(t); }; let mv = null, foeMv = [], last = null;
    for (const l of lines) { const p = l.split('|'), t = p[1], src = p.some(q => q.startsWith('[from]'));
      if (t === 'move') { const i = whoIs(p[2]); mv = last = p[3]; if (isFoe(i)) { if (x.DBL ? !foeMv.some(q => q.mon === i) : !foeMv.length) foeMv.push(x.DBL ? {mon: i, move: p[3]} : {move: p[3]}); add(`${nm(i)} ${p[3]}`); } }
      else if (t === '-crit') add(`${mv} crit`); else if (t === '-miss') add(`${mv} missed`);
      else if (t === 'cant') { const i = whoIs(p[2]); add(p[3] === 'flinch' ? (sure(last) ? null : chanceOf(last, q => q.volatileStatus === 'flinch') || `${nm(i)} flinched`) : p[3] === 'par' ? `${nm(i)} fully paralyzed` : null); mv = null; }
      else if (t === '-status' && !src && mv) add(chanceOf(mv, q => q.status === p[3])); else if (t === '-start' && p[3] === 'confusion' && !src && mv) add(chanceOf(mv, q => q.volatileStatus === 'confusion'));
      else if ((t === '-boost' || t === '-unboost') && !src && mv) add(chanceOf(mv, q => { const b = q.boosts || (q.self && q.self.boosts); return b && b[p[3]] !== undefined && (b[p[3]] > 0) === (t === '-boost'); }));
      else if (t === '-activate' && /^item: (Focus Band|Quick Claw)$/.test(p[3] || '')) add(`${nm(whoIs(p[2]))} ${p[3].slice(6)}`);
      else if (t === 'switch' || t === 'drag') { const i = whoIs(p[2]); if (isFoe(i)) add(`${tail} sends ${nm(i)}`); mv = null; } }
    return {ev: out, ai: foeMv}; };
  // a told turn's beats, its damage as the range over the rolls: the sixteen's, no wider than what the fights that went this way lost
  const read = (k, q) => { const lines = linesOf(r2.recOf(k)), hp0 = q.hp0 || Array.from(r2.hp.subarray(12 * k, 12 * k + NM)), rd = readLog({log: lines, bat: FB, ev: r2.roll.get(k) || []}, hp0); rd.lines = lines;
    // a multi-hit's rolls are one die for the total, told with its first hit: lowest hit to lowest hit + what all of them can add
    rd.beats.forEach((b, i, L) => { if (b.k !== 'hit' || b.lo === undefined || (i && L[i - 1].k === 'hit')) return; let n = 1; while (L[i + n] && L[i + n].k === 'hit' && L[i + n].move === b.move && L[i + n].target === b.target) n++; const H = L.slice(i, i + n), add = (b.hi - b.lo) / n; if (n < 2 || H.slice(1).some(h => h.lo !== undefined || h.crit !== b.crit) || add % 1) return; for (const h of H) { h.lo = b.lo; h.hi = b.lo + add; } });
    if (q.b !== undefined) for (const b of rd.beats) if (b.k === 'hit' && b.lo !== undefined && b.hp > 0) { const m = b.target; if (rd.beats.some(z => z !== b && z.k === 'hit' && z.target === m)) continue;
      const other = hp0[m] - rd.hp[m] - b.dmg, lo = Math.max(b.lo, M[q.b + 12 + m] - other), hi = Math.min(b.hi, M[q.b + 24 + m] - other); if (lo <= b.dmg && b.dmg <= hi) { b.lo = lo; b.hi = hi; } }
    return rd; };
  const put = (A, a, w) => { const k = (a.mon === undefined ? '' : a.mon) + '|' + a.move, q = A.get(k); if (q) q.w += w; else A.set(k, {a, w}); };   // a pick of the AI's: {move, mon: in doubles}
  const COURSE = new Map(), course = ev => { let v = COURSE.get(ev); if (!v) COURSE.set(ev, v = eventsOf(linesOf(E.popEvents(ev)))); return v; };
  for (const e of edges) { e.reads = []; e.sends = []; e.deaths = []; e.picks = []; e.paths = []; e.events = []; e.hits = []; e.first = null; e.after = null; if (e.rare) { e.text = 'rarer branches: played, not drawn'; continue; }
    const f = n => n / e.w, W1 = new Map(), A = new Map(), S = new Map(), D = new Map(); let hb = null, ha = null, sum = 0, w1 = null;
    // (the last hundredth of an edge's fights, when it takes many courses: with its likeliest way, unread)
    for (const q of e.L) { const tiny = q.told === undefined && !q.dead.length && sum > 0.99 * e.w && W1.size >= 8; sum += q.w; if (tiny) { const a = box(q.b, 1); ha = ha.map((r, i) => hull(r, a[i])); w1.w += q.w; continue; } const rd = q.told === undefined ? null : read(q.told, q), v = rd ? eventsOf(rd.lines) : course(q.ev), k = v.ev.join('|'); q.rd = rd; if (rd) e.reads.push(rd);
      for (const a of v.ai) put(A, a, q.w); for (const t of q.x.evt) if (t[0] === 'i' && isFoe(+t.slice(1))) S.set(+t.slice(1), (S.get(+t.slice(1)) || 0) + q.w);
      for (const m of q.dead) { let z = D.get(m); const y = q.x.why.find(s => x.LID(x.sname(s.split(':')[0])) === x.LID(x.sname(nm(m)))) || '', c = / \(crit\)$/.test(y); if (!z) D.set(m, z = {mon: m, name: nm(m), by: y.replace(/^[^:]*: /, '').replace(/ \(crit\)$/, '') || 'unknown', crit: c, sack: x.isSack(nm(m))}); }
      const a = box(q.b, 1), z = box(q.b, 2); ha = ha ? ha.map((r, i) => hull(r, a[i])) : a; let w = W1.get(k); if (!w) W1.set(k, w = {w: 0, events: v.ev, rd: null, from: null, hp: null}); w1 = w1 || w; w.w += q.w; w.rd = w.rd || q.rd; w.from = w.from ? w.from.map((r, i) => hull(r, z[i])) : z; w.hp = w.hp ? w.hp.map((r, i) => hull(r, a[i])) : a; }
    e.picks = [...A.values()].map(({a, w}) => Object.assign({}, a, {p: f(w)})).sort(by); e.sends = [...S].map(([m, w]) => ({mon: m, name: nm(m), p: f(w)})).sort(by); e.deaths = [...D.values()];
    const span = (B, d) => (d ? act(d) : []).map(i => [i, B[i][0], B[i][1]]);
    e.paths = [...W1.values()].sort((a, b) => b.w - a.w).slice(0, 40).map(w => ({p: e.p * f(w.w), events: w.events, ...(w.rd ? {text: sayBeats(w.rd.beats, false)} : {}), from: span(w.from, e.from.c.d), hp: e.to && !e.cross ? span(w.hp, e.to.c.d) : [], ...(e.cross ? {hpAll: w.hp} : {}), rd: w.rd})); const w0 = e.paths[0], R0 = w0.rd || e.reads[0]; e.events = w0.events;
    e.text = R0 ? sayBeats(R0.beats, false) : e.events.join('; '); e.first = R0 ? R0.first : null; e.hits = R0 ? R0.beats.filter(b => b.k === 'hit').map(b => ({by: b.by, target: b.target, move: b.move, dmg: b.lo === undefined ? [b.dmg, b.dmg] : [b.lo, b.hi], crit: !!b.crit, ko: b.hp === 0})) : [];
    const D1 = !e.cross && e.to && e.to.c.d.mes ? e.to.c.d : null, sd = L => L.filter(i => i >= 0).map(i => ({mon: i, name: nm(i), hp: ha[i]})); let me = e.from.c.d.me, foe = e.from.c.d.foe; if (e.cross) e.ha = ha; else if (e.to) { me = e.to.c.d.me; foe = e.to.c.d.foe; } else if (R0) for (const b of R0.beats) if (b.k === 'in') { if (isFoe(b.who)) foe = b.who; else me = b.who; }
    e.after = {me: {mon: me, name: nm(me), hp: ha[me]}, foe: {mon: foe, name: nm(foe), hp: ha[foe]}, ...(D1 ? {mes: sd(D1.mes), foes: sd(D1.foes)} : {})}; }
  mark('words');

  // ---------- per node: the AI's picks (what it did there: a foe that fell or flinched before its move shows none), who moves first, the damage seen
  for (const n of nodes) { const A = new Map(), H = new Map(), tot = {}; for (const e of n.out) for (const {p, ...a} of e.picks) { put(A, a, p * e.p); tot[a.mon] = (tot[a.mon] || 0) + p * e.p; }
    n.ai = [...A.values()].map(({a, w}) => Object.assign({}, a, {p: w / tot[a.mon]})).sort((a, b) => (a.mon || 0) - (b.mon || 0) || b.p - a.p); n.first = firstOf(n);
    for (const e of n.out) for (const rd of e.reads) for (const b of rd.beats) if (b.k === 'hit' && !b.crit && b.lo !== undefined) { const k = b.by + '|' + b.move + '|' + b.target; H.set(k, hull(H.get(k), [b.lo, b.hi])); }
    n.dmg = [...H].map(([k, r]) => { const [a, move, t] = k.split('|'); return {by: +a, move, target: +t, dmg: r}; }); }

  // ---------- the goals' words
  // the AI's exact odds at an open spot (its turn there was never played): asked in up to 1200 of the fights the player kept there. [] at a send-in, null: none kept
  const KEPT = new Map(); for (const g of T.steer.values()) for (const e of g.kept || []) { const d = seen(e.d), k = keptKey(d, stOf(d), g.err, g.hurt); if (!KEPT.has(k)) KEPT.set(k, []); KEPT.get(k).push(e); }
  const goalAi = g => { if (g.forced) return []; const L = [...g.kept].flatMap(k => KEPT.get(k) || []), step = Math.max(1, Math.ceil(L.length / 1200)), K = L.filter((_, i) => i % step === 0); if (!K.length) return null;
    const R = E.popOdds(Int32Array.from(K, e => e.id), Float64Array.from(K, e => e.w)), A = new Map(), tot = new Map(), at = r => nm(r < 6 ? r : N1 + r - 6), ids = ENG.ids().moves;
    for (let k = 0; k < R.length; k += 5) { const mon = N1 + R[k] - 6, w = R[k + 4]; if (!(w > 0)) continue; tot.set(mon, (tot.get(mon) || 0) + w); put(A, {...(x.DBL ? {mon} : {}), move: R[k + 1] === 2 ? 'switch ' + nm(N1 + R[k + 2]) : moveName(ids[R[k + 2] - 1]) + (x.DBL && R[k + 3] >= 0 ? ' > ' + at(R[k + 3]) : '')}, w); }
    return [...A.values()].map(({a, w}) => Object.assign({}, a, {p: w / tot.get(a.mon === undefined ? N1 + R[0] - 6 : a.mon)})).sort((a, b) => (a.mon || 0) - (b.mon || 0) || b.p - a.p); };
  const goals = [...GG.values()].sort(by); goals.forEach(g => { g.d = g.n0.c.d; for (const n of g.nodes) n.goal = g; goalWords(g); g.nodes = g.nodes.filter(n => n.keep).sort(by); const pin = g.n0.in.slice().sort(by)[0]; g.parentCase = pin && pin.from.c.cl && pin.from.c.cl.line ? pin.from.c.cl.line : null; g.ai = goalAi(g); });

  // ---------- the deaths: the fight that stands for each top cause, turn by turn (a gauntlet's: from the fight before, back to the first)
  traces.forEach((tr, i) => { const B = [], keys = [], who = tr.cause.split(':')[0], dm = NAMES.findIndex((n, m) => m < N1 && x.LID(x.sname(n)) === x.LID(x.sname(who)));
    const steps = chains[i].map(s => { const rd = read(s.told, {hp0: s.hp}), n = s.n, d = n.c.d, at = n.step + part.step0, e = n.out.find(z => (s.to ? z.to === s.to : (!z.to || z.cross) && !z.rare)) || n.out.find(z => z.rare) || n.out[0]; keys.push(...traceKeys(rd.beats, at)); B.push(...rd.beats.map(b => Object.assign({step: at}, b)));
      return {node: n, edge: e, step: at, turn: n.turn, case: n.c.cl ? n.c.cl.line : null, text: `${sides(d, i => nm(i) + ' ' + s.hp[i])}, ${W.actText(n)}: ${sayBeats(rd.beats, true)}`}; });
    tr.dm = dm; tr.B.unshift(...B); tr.keys.unshift(...keys); tr.steps.unshift(...steps); });
  if (part.prev) { const q = new Int32Array(3 * traces.length); traces.forEach((t, i) => q.set(t.at, 3 * i)); const O = E.popOrigin(q); part.prev.enter(); traces.forEach((t, i) => { const j = part.prev.at.indexOf(part.at[t.at[0]]), v = E.popWonRuns(j); t.at = [j, v[2 * O[i]], v[2 * O[i] + 1]]; }); part.enter(); }
  mark('goals, traces'); const startAt = part.at ? part.at.map((_, j) => Int32Array.from(E.popTreeStarts(j), r => (r >= 0 && rowN[r] && rowN[r].keep ? rowN[r].ix : -1))) : null;
  return {nodes, edges, goals, NAMES: NAMES.slice(), MAXHP: st.mx.slice(), W, dexOf, startAt};
}
