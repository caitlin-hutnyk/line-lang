// Sampled line checker (the default for .line files): plays the written line on the unmodified simulator as a population of weighted fights,
// one turn at a time. Every fight = a real battle snapshot + a weight. Fights in the same kind of situation form a group; groups get runs in
// proportion to sqrt(probability), so rare branches are followed with a few runs each instead of being dropped, and total weight is kept.
// A turn already played (same battle, same action, same dice) is never played again: editing a case only replays the fights it changes.
// Loaded by prove.js (which owns the .line semantics); x = its context.
'use strict';
const crypto = require('crypto'), WT = require('worker_threads'), {ownCase, nextScope, skipTally, stepEvents, faintCauses, perishCause, warnJson, warnText, PLANNED_WHAT, UNPLANNED_WHAT, blockedText, caseNote, trustText, trustRows} = require('./line');
const toID = t => String(t || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const sha = (...a) => crypto.createHash('sha1').update(a.join('\u0000')).digest('base64').slice(0, 20);
module.exports = x => {
  const {S, SN, R, mons, line, LID, sname} = x, {PRNG} = x;
  const argn = (k, d) => { const i = process.argv.indexOf('--' + k); return i < 0 ? d : +process.argv[i + 1]; }, RS = argn('rs', 0) || '', EXPO = argn('expo', 0.5), CRITX = argn('critx', 3);   // the AI's critical hits are drawn this many times more often and weighted down: rare crit deaths show up with fewer fights
  // ---------- worker side: one real turn ----------
  class Stop extends Error {}
  let ACT = null, W = 1, B = null; const LIB = !!x.LIB;   // LIB: only the reports, for pop.js in the exact checker's server (nothing of the simulator is changed there)
  const rc = x.LIB ? null : PRNG.prototype.randomChance; let BOOST = false;
  if (!LIB) PRNG.prototype.randomChance = function (num, den) {
    const b = B, m = BOOST && b && b.activeMove, by = m && b.activePokemon;
    if (m && by && by.side === b.p2 && num === 1 && (den === 24 || den === 16 || den === 8) && m.category !== 'Status' && inDamage) { const p = num / den, q = Math.min(0.3, p * CRITX), hit = this.random(1e6) < q * 1e6; W *= hit ? p / q : (1 - p) / (1 - q); return hit; }
    return rc.call(this, num, den); };
  let inDamage = 0; const BA = require('path').join(__dirname, '../node_modules/@pkmn/sim/build/cjs/sim/battle-actions');
  if (!LIB) { const P = require(BA).BattleActions.prototype, g0 = P.getDamage; P.getDamage = function (...a) { inDamage++; try { return g0.apply(this, a); } finally { inDamage--; } }; }
  const PARSED = new Map();
  // what happened on a turn, in order, for "how you get here" (--ways): every move and its target, crits, misses, flinches, faints, send-ins, berries
  const turnEvents = log => { const nm = v => String(v || '').replace(/^p\d[a-z]?: /, ''), out = [];
    for (let i = 0; i < log.length; i++) { const l = log[i], p = l.split('|');
      if (p[1] === 'split') { i++; continue; }   // a split line comes twice (the side's own copy, then the public one): keep the public one
      if (p[1] === 'move') out.push(`${nm(p[2])}: ${p[3]}${p[4] && /^p\d[a-z]?: /.test(p[4]) && !/\[spread\]/.test(l) && nm(p[4]) !== nm(p[2]) ? ' > ' + nm(p[4]) : ''}`);
      else if (p[1] === '-crit') out.push(`crit on ${nm(p[2])}`);
      else if (p[1] === '-miss') out.push(`${nm(p[2])} missed`);
      else if (p[1] === 'cant') out.push(`${nm(p[2])} ${({flinch: 'flinched', par: 'is fully paralyzed', slp: 'is asleep', frz: 'is frozen', recharge: 'must recharge', 'ability: Truant': 'loafs around (Truant)'})[p[3]] || "can't move"}`);
      else if (p[1] === 'faint') out.push(`${nm(p[2])} fainted`);
      else if (p[1] === 'switch' || p[1] === 'drag') out.push(`${nm(p[2])} came in`);
      else if (p[1] === '-enditem' && /Berry/.test(p[3] || '') && /\[eat\]/.test(l)) out.push(`${nm(p[2])} ate ${p[3]}`); }
    return out; };
  // singles tell a turn as the branch tree does (beats.js: damage, stat changes, what the game says), doubles as turnEvents does (targets)
  const {readLog, sayBeats} = require('./beats')({nm: i => x.NAMES[i], isFoe: i => i >= x.N1, mons, perishBy: () => perishCause(mons(B)), gaps: true});
  const policy = c => { if (ACT === null) throw new Stop(); const a = ACT; ACT = null; return a === 'R' ? x.ruleOf(c) : x.actOf(a, B); };
  function meta(b) { const d = x.descOf(b); return {d, hp: mons(b).map(p => p.hp)}; }
  function start(fix) { ACT = null; let out = null; line.policy = c => { if (out) throw new Stop(); out = 1; throw new Stop(); }; try { x.runStart(); } catch (e) { if (!(e instanceof Stop)) throw e; }
    const b = x.BAT; if (fix) fix(b); if (x.LIVE) require('./live').field(b, x.LIVE); if (x.DBL) SN.keep2(b, {lastPartner: b.p2.active.map(p => p && p.getTypes().slice())}); return Object.assign({snap: SN.snapshot(b), mx: mons(b).map(p => p.maxhp)}, meta(b)); }
  function step(snap, act, seed) {
    const s = parseInt(crypto.createHash('md5').update(snap.id + act + seed + RS).digest('hex').slice(0, 8), 16);
    let ps = PARSED.get(snap.id); if (!ps) { if (PARSED.size > 24) PARSED.clear(); PARSED.set(snap.id, ps = JSON.parse(snap.s)); }
    const b = B = SN.restore(Object.assign({}, ps, {log: ps.log.slice()})), mem = x.DBL ? SN.mem2(b) : {warnings: new Set(), notes: []}; x.setBAT(b); if (x.DBL) SN.hook2(b, line);
    b.prng = new PRNG(S.battleSeed([s, 7, 13, 101])); const rr = Math.random; Math.random = S.mulberry32(S.aiSeed([s, 11], line.trainer)); line.policy = policy; ACT = act; W = 1; BOOST = true; let end = 'turn', L = b.log.length; const hp0 = mons(b).map(p => p.hp);
    try { const r = (x.DBL ? SN.drive2 : SN.drive)(b, line, mem); end = r.win ? 'WIN' : 'LOSS'; } catch (e) { if (/plan has no rule/.test(e.message)) return {norule: e.message, w: 1}; if (!(e instanceof Stop)) throw e; } finally { Math.random = rr; BOOST = false; }
    const m = meta(b), log = b.log.slice(L), o = {end, w: W, d: end === 'turn' ? m.d : null, hp: m.hp, evt: stepEvents(log, mons(b)), why: faintCauses(log, mons(b)), ai: log.filter(l => /^\|move\|p2/.test(l)).map(l => { const p = l.split('|'); return LID(p[3]); }), ev: turnEvents(log), say: x.DBL ? null : sayBeats(readLog({log, bat: b}, hp0).beats, false)};
    // a gauntlet's fight won: our side as the next fight starts it (HP, status, sleep turns left, held item, PP; stages and volatiles end with the battle)
    if (end === 'WIN') o.carry = b.p1.team.map(t => b.p1.pokemon.find(p => p.set === t)).map(p => ({hp: p.hp, st: p.hp > 0 && p.status && p.status !== 'fnt' ? p.status : '', slp: p.status === 'slp' && p.statusState && p.statusState.time ? Math.min(3, p.statusState.time) : 0, item: p.item ? p.set.item || '' : '', pp: (p.baseMoveSlots || p.moveSlots).map(m => m.pp)}));
    if (end === 'turn') { if (x.STRIP) { const cut = Math.max(0, b.log.length - 60); b.log.splice(0, cut); b.lastMoveLine = Math.max(-1, b.lastMoveLine - cut); } o.snap = SN.snapshot(b); } return o; }
  if (x.WORKER) { WT.parentPort.on('message', m => { if (m.plan) { x.setPlan(m.plan, 'model'); PARSED.clear(); return; } try { WT.parentPort.postMessage({id: m.id, out: m.list.map(j => j.seeds.map(s => step(j.snap, j.act, s)))}); } catch (e) { WT.parentPort.postMessage({id: m.id, err: e.stack}); } }); return {}; }

  // ---------- main side ----------
  let POOL = null; const MEMO = new Map(); let memoN = 0, CORE = '';
  function pool(n) { const ws = [], cb = new Map(); let nid = 0, q = []; for (let k = 0; k < n; k++) { const w = new WT.Worker(x.file, {argv: process.argv.slice(2).filter(a => a !== '--serve').concat('--sample'), workerData: {plan: x.PLAN}}); w.load = 0; ws.push(w); w.on('message', r => { w.load--; const f = cb.get(r.id); cb.delete(r.id); f(r); pump(); }); w.on('error', e => { console.error(e); process.exit(1); }); }
    const pump = () => { while (q.length) { const w = ws.reduce((a, b) => (b.load < a.load ? b : a)); if (w.load >= 2) return; const m = q.shift(); w.load++; w.postMessage(m); } };
    return {plan: p => ws.forEach(w => w.postMessage({plan: p})), kill: () => ws.forEach(w => w.terminate()), run: list => new Promise((ok, no) => { let open = 0; const out = []; list.forEach((l, i) => { open++; const id = nid++; cb.set(id, r => { if (r.err) return no(new Error(r.err)); out[i] = r.out; if (!--open) ok(out); }); q.push({id, list: l}); }); if (!open) ok(out); pump(); })}; }
  let runs = 0, reused = 0;
  // jobs: [{snap {id, s}, act, n}] -> per job an array of n outcomes
  async function play(jobs, memo) {
    const need = []; for (const j of jobs) { j.key = j.snap.id + '|' + j.act; let m = memo && MEMO.get(j.key); if (!m) { m = []; if (memo) MEMO.set(j.key, m); } j.out = m; const k = m.length; reused += Math.min(k, j.n); for (let a = k; a < j.n; a += 8) need.push({j, seeds: Array.from({length: Math.min(8, j.n - a)}, (_, i) => a + i)}); }
    // the same battle asked twice in one call: one job, the largest count
    const chunks = []; let cur = [], c = 0; for (const t of need) { cur.push(t); c += t.seeds.length; if (c >= 8) { chunks.push(cur); cur = []; c = 0; } } if (cur.length) chunks.push(cur);
    const res = await POOL.run(chunks.map(ch => ch.map(t => ({snap: t.j.snap, act: t.j.act, seeds: t.seeds})))); chunks.forEach((ch, i) => ch.forEach((t, k) => { runs += t.seeds.length; t.seeds.forEach((s, q) => { const o = res[i][k][q]; if (o.snap) { o.snap = {id: sha(o.snap.replace(/\|t:\|\d+/g, '|t:|')), s: o.snap}; } t.j.out[s] = o; memoN++; }); })); }
  const pct = v => { v *= 100; return (v === 0 ? '0' : v >= 99.95 && v < 100 - 1e-9 ? '>99.9' : v >= 10 ? v.toFixed(1) : v >= 0.0095 ? String(+v.toPrecision(2)) : '<0.01') + '%'; };
  const hull = (z, v) => (z ? [Math.min(z[0], v), Math.max(z[1], v)] : [v, v]);
  let START = null;
  // a fight's steps so far and this one (--ways): who faced whom with what HP (singles: status and stat stages too), the line that acted, what happened
  const monText = (d, q, b) => [d.status[q] && d.status[q] !== 'fnt' ? d.status[q] : '', ...Object.entries(b || {}).filter(y => y[1]).map(([k, v]) => `${k} ${v > 0 ? '+' : ''}${v}`)].filter(Boolean).join(', ');
  const pathTo = (p, o, t) => (p.path || []).concat([{t, line: p.c.line, text: p.c.text, mes: p.d.mes || [p.d.me], foes: p.d.foes || [p.d.foe], forced: !!p.d.forced, hp: p.hp, ev: o.ev || [], say: o.say, st: x.DBL ? null : {[p.d.me]: monText(p.d, p.d.me, p.d.boosts.me), [p.d.foe]: monText(p.d, p.d.foe, p.d.boosts.foe)}}]);
  async function advance(N, memo, until, init, more) {   // init: a gauntlet fight's starting fights (the winners of the one before); more: another fight follows (keep each win's carry)   // plays the plan; returns everything the reports need
    const {PLAN, NAMES, N1} = x, nm = i => NAMES[i], isSack = x.isSack; const sh = START.hp.slice(0, N1);
    const sit = (d, hp) => x.sitOf(d) + hp.map(h => (h <= 0 ? 1 : 0)).join('');
    const RULEC = {line: 0}; const T = {win: 0, loss: 0, steer: [], deaths: {}, any: 0, any2: 0, causes: {}, dec: 0, open: 0, turns: [], live: [], carries: []};
    let pop = init || [{snap: START.snap, d: START.d, hp: START.hp, w: 1, hurt: false, path: []}];
    for (let t = 1; pop.length && t <= (argn('horizon', 0) || Math.max(40, x.HORIZON)); t++) {
      if (process.env.SDBG) console.error('turn', t, pop.length, runs); x.setTURN(t); const go = [], byK = new Map(); x.setMAXHP(START.mx);
      for (const p of pop) { const q = PLAN.cases ? x.pieces(p.d, p.hp.map(h => [h, h]), p.scope, p.evt, p.prev)[0] : p.norule ? {err: p.norule} : {c: RULEC, act: 'R'}; skipTally(q.skips, p.w); if (q.c && !q.auto) for (const z of [...(q.via || []), q.c]) { z.used = 1; z.p = (z.p || 0) + p.w; } if (!q.act) { const bl = q.blocked ? {line: q.c.line, why: q.err, fits: q.fit ? q.fit.line : null} : null; if (bl) { const z = q.c, f = q.fit; z.bp = (z.bp || 0) + p.w; (z.bwhy = z.bwhy || {})[q.err] = (z.bwhy[q.err] || 0) + p.w; if (f) { f.cp = (f.cp || 0) + p.w; (f.cby = f.cby || {})[z.line] = (f.cby[z.line] || 0) + p.w; } } T.steer.push({p, t, err: q.err, bl, snap: p.snap}); continue; } p.c = q.c; p.act = q.act; p.via = q.via; const k = sit(p.d, p.hp) + (q.c.line || 0) + q.act + (p.scope && p.scope.length ? '|' + p.scope.join() + '|' : '') + (p.hurt ? 1 : 0); let g = byK.get(k); if (!g) byK.set(k, g = {k, ps: [], w: 0}); g.ps.push(p); g.w += p.w; }
      if (until && t === until) { T.live = [...byK.values()]; return T; }
      // how many runs each group gets
      { const C = new Map(); for (const [k, g] of [...byK]) if (g.w < 4 / N) { const p = g.ps[0], ck = '~' + [x.pairKey(p.d), p.d.forced, p.c.line, g.k.slice(-1), (p.scope || []).join()].join('|'); let e = C.get(ck); if (!e) C.set(ck, e = {k: ck, ps: [], w: 0}); e.ps.push(...g.ps); e.w += g.w; byK.delete(k); } for (const [k, g] of C) byK.set(k, g); }   // very rare versions of a situation share one group
      const G = [...byK.values()].sort((a, b) => (a.k < b.k ? -1 : 1)), tot = G.reduce((a, g) => a + Math.pow(g.w, EXPO), 0), jobs = [], NT = Math.max(20, N * Math.min(1, 2 * Math.sqrt(G.reduce((a, g) => a + g.w, 0))));
      for (const g of G) { const n = Math.max(1, Math.round(NT * Math.pow(g.w, EXPO) / tot)); g.ps.sort((a, b) => b.w - a.w || (a.snap.id < b.snap.id ? -1 : 1));
        // systematic choice: every chosen run stands for g.w / n (a fight can be chosen several times: different dice)
        const M = new Map(); let u = g.w / n * (parseInt(crypto.createHash('md5').update(g.k + RS).digest('hex').slice(0, 8), 16) + 0.5) / 4294967296, acc = 0; for (const p of g.ps) { acc += p.w; let k = 0; while (u < acc) { k++; u += g.w / n; } if (k) { const key = p.snap.id; const e = M.get(key); if (e) e.n += k; else M.set(key, {snap: p.snap, act: p.act, n: k, g, p}); } } for (const j of M.values()) { j.each = g.w / n; jobs.push(j); } }
      await play(jobs, memo); const next = []; let mass = 0, sum = 0; for (const j of jobs) for (let i = 0; i < j.n; i++) { mass += j.each; sum += j.each * j.out[i].w; }
      const line1 = {t, n: jobs.reduce((a, j) => a + j.n, 0), groups: G.length};
      T.turns.push(line1);
      for (const j of jobs) { let gs = 0, gm = 0; for (let i = 0; i < j.n; i++) { const o = j.out[i], w = j.each * o.w * mass / sum; if (o.norule) { T.steer.push({p: Object.assign({}, j.p, {w}), t, err: o.norule}); continue; } gs++; { const c = j.p.c, st = c.st = c.st || {n: 0, w: 0, ai: {}, h: {}}; st.n++; st.w += w; const k = o.ai.join('+') || '-'; st.ai[k] = (st.ai[k] || 0) + w; o.hp.forEach((h, q) => { const z = st.h[q] = st.h[q] || [0, 0, 0]; z[0] += w; z[1] += w * h; z[2] += w * h * h; }); } const dead = []; for (let q = 0; q < N1; q++) if (j.p.hp[q] > 0 && o.hp[q] <= 0 && !x.npc(q)) dead.push(nm(q));
        const bad = dead.filter(n => !isSack(n)); let hurt = j.p.hurt; for (const n of dead) { T.deaths[n] = (T.deaths[n] || 0) + w; const cz = o.why.find(y => LID(sname(y.split(':')[0])) === LID(sname(n))) || n + ': ?', k = `${cz}, turn ${t}`; const e = T.causes[k] = T.causes[k] || {p: 0, n: 0, sack: isSack(n), c: j.p.c, ps: []}; e.p += w; e.n++; if (!isSack(n)) e.ps.push({p: {w, path: pathTo(j.p, o, t)}}); if (!isSack(n)) { const c = ownCase(PLAN, j.p.c); c.death = (c.death || 0) + w; } }
        if ((bad.length || (o.end === 'LOSS')) && !hurt) { hurt = true; T.any += w; T.anyN = (T.anyN || 0) + 1; T.any2 += w * w; }
        if (o.end === 'WIN') { T.win += w; if (more) T.carries.push({carry: o.carry, w, hurt}); continue; } if (o.end === 'LOSS') { T.loss += w; continue; }
        next.push({snap: o.snap, d: o.d, hp: o.hp, w, hurt, scope: nextScope(j.p.scope, j.p.c, j.p.via), prev: j.p.c, evt: o.evt, path: pathTo(j.p, o, t)}); } }
      if (!memo) for (const p of pop) p.snap = null;
      // identical battles count once
      const U = new Map(); for (const p of next) { const k = p.snap.id + (p.hurt ? 1 : 0) + (p.scope.length ? '|' + p.scope.join() : '') + (p.evt && p.evt.length ? '|' + p.evt.join() : ''), e = U.get(k); if (e) { if (p.w > e.w0) { e.path = p.path; e.w0 = p.w; } e.w += p.w; } else { p.w0 = p.w; U.set(k, p); } } pop = [...U.values()]; }
    T.open = pop.reduce((a, p) => a + p.w, 0); return T; }
  // gz (a gauntlet's later fight): the memo stays (a step's key is its whole battle, so fights never share one), the stats of the cases too
  async function begin(N, gz) { if (!POOL) POOL = pool(x.JOBS); const {PLAN} = x, base = [PLAN.party, PLAN.start, PLAN.live, PLAN.box, PLAN.cases ? '' : PLAN.rules], core = JSON.stringify([gz ? gz.all : PLAN.trainer, ...base]), phase = JSON.stringify([PLAN.trainer, ...base]);
    if (core !== CORE) { CORE = core; MEMO.clear(); memoN = 0; PHASE = ''; }
    if (phase !== PHASE) { PHASE = phase; POOL.plan(Object.assign({}, PLAN)); START = start(); START.snap = {id: sha(START.snap.replace(/\|t:\|\d+/g, '|t:|')), s: START.snap}; }
    if (memoN > 30000) { MEMO.clear(); memoN = 0; } if (gz && !gz.first) return; for (const c of (gz ? gz.cases : PLAN.cases) || []) { c.p = 0; c.used = 0; c.death = 0; c.st = null; } runs = reused = 0; }
  let PHASE = '';
  const rgs = (z, i) => (z[1] <= 0 ? 'fainted' : z[0] === z[1] ? (z[0] === START.mx[i] ? 'full' : '' + z[0]) : z[0] + '-' + z[1]);
  const stText = (d, NAMES) => [d.forced ? 'send' : '', d.web ? 'web' : '', d.fweb ? 'foe web' : '', d.rocks ? 'rocks' : '', ...require('./line').hzTags(d), ...[...(d.mes || [d.me]), ...(d.foes || [d.foe])].filter(q => q >= 0).flatMap(q => [d.status[q] && d.status[q] !== 'fnt' && NAMES[q] + ' ' + d.status[q], ...Object.entries((d.mes ? d.boosts[q] : q === d.me ? d.boosts.me : d.boosts.foe) || {}).filter(y => y[1]).map(([k, v]) => `${NAMES[q]} ${k} ${v > 0 ? '+' : ''}${v}`)])].filter(Boolean).join(', ');
  const pairs = (d, box, NAMES) => [d.mes || [d.me], d.foes || [d.foe]].map(L => L.filter(q => q >= 0).map(q => NAMES[q] + ' ' + rgs(box[q], q)).join(' + ')).join(' vs ');
  function steers(T, coarse) { const G = new Map(); for (const s of T.steer) { const st = stText(s.p.d, x.NAMES), k = [x.pairKey(s.p.d), s.p.d.forced, coarse ? '' : st, s.err || '', s.bl ? JSON.stringify(s.bl) : '', s.p.hurt].join('|'); let g = G.get(k); if (!g) { const pl = /^steer by line (\d+)$/.exec(s.err || ''); G.set(k, g = {d: s.p.d, st, p: 0, box: x.NAMES.map(() => null), t: null, err: s.err, bl: s.bl || null, planned: pl ? {line: +pl[1]} : null, hurt: s.p.hurt, ps: [], sts: new Set()}); } g.p += s.p.w; g.ps.push(s); g.sts.add(st); g.t = hull(g.t, s.t); g.box = g.box.map((b, i) => hull(b, s.p.hp[i])); } return [...G.values()].sort((a, b) => b.p - a.p); }
  const aiText = st => { if (!st || !st.w) return ''; const L = Object.entries(st.ai).sort((a, b) => b[1] - a[1]).filter(e => e[1] / st.w > 0.02 && e[0] !== '-'); return L.length ? '   AI: ' + L.slice(0, 4).map(([k, v]) => `${k} ${Math.round(100 * v / st.w)}%`).join(', ') : ''; };   // the moves it used (a foe killed first or flinched shows nothing)
  // the AI's exact odds at an open spot (no case acts there, so its turn was never played): over EVERY battle that reached the spot,
  // weighted. Doubles: slot 1's picks and slot 2's for each of them (sim2.aiMoveOdds), "Emolga: Discharge 64%, Icy Wind > Grotle 36%; Lanturn: Brine > Hariyama 100%".
  // Singles (a gauntlet has no branch tree to say it; Caitlin, 2026-12-24): sim.js aiMoveOdds, "Kingdra: Waterfall 80%, Dragon Dance 20%"
  // (It used the 3 likeliest battles until 2026-12-02: Rhett & Marcos showed "Crobat: Tailwind 100%" while 4% of the spot, Floatzel low after a crit, saw a
  // Dual Wingbeat kill. Each sampled fight stops at one spot at most, so this costs one odds call per fight; battles the AI sees the same way, the
  // state without the RNG and the log but with the last turn's moves (the only log the AI reads, sim2 lastTurnEvents), share one call.)
  const sameToAi = s => { const o = JSON.parse(s), L = o.log || []; let k = L.length - 1; while (k >= 0 && !L[k].startsWith('|turn|')) k--; let j = k - 1; while (j >= 0 && !L[j].startsWith('|turn|')) j--;
    const last = L.slice(j + 1, Math.max(k, 0)).filter(l => l.startsWith('|move|')); delete o.prng; delete o.log; delete o.inputLog; delete o.messageLog; delete o.lastMoveLine; delete o.__rnbTgt; return sha(JSON.stringify(o), last.join('\n')); };
  const steerAi = g => { if (process.env.RNB_NO_STEER_AI) return ''; const G = new Map();
    for (const z of g.ps) { if (!z.snap || !z.snap.s) continue; const k = sameToAi(z.snap.s), e = G.get(k); if (e) e.w += z.p.w; else G.set(k, {z, w: z.p.w}); }
    const A = new Map(); let W = 0;
    for (const {z, w} of G.values()) { let odds = null; try { const fresh = () => { const ps = JSON.parse(z.snap.s), b = SN.restore(Object.assign({}, ps, {log: ps.log.slice()})), mem = x.DBL ? SN.mem2(b) : {warnings: new Set(), notes: []}; if (x.DBL) SN.hook2(b, line); x.setBAT(b); return {battle: b, mem}; }; odds = x.DBL ? SN.S2.aiMoveOdds(fresh, line) : S.aiMoveOdds(fresh); } catch (e) { if (process.env.RNB_DEBUG) console.error('steerAi', e); }
      if (!odds || !odds.length) continue; W += w; for (const e of odds) { let m = A.get(e.slot); if (!m) A.set(e.slot, m = {mon: e.mon, picks: new Map()}); for (const [k, v] of e.picks) m.picks.set(k, (m.picks.get(k) || 0) + w * v); } }
    if (!W) return ''; return [...A].sort((a, b) => a[0] - b[0]).map(([, m]) => `${m.mon}: ` + [...m.picks].map(([k, v]) => [k.replace(/ -> /g, ' > '), Math.round(100 * v / W)]).filter(q => q[1] >= 1).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, v]) => `${k} ${v}%`).join(', ')).join('; '); };
  // --ways: the likeliest ways into an open spot, or to a death (its cause), turn by turn (each sampled fight carries the steps it took; identical battles keep the
  // heavier one's). Ways are told apart by their plan lines and who fainted / came in; each prints its heaviest fight's steps.
  const waysOf = g => { const W = new Map(); for (const z of g.ps) { const path = z.p.path || []; if (!path.length) continue; const k = path.map(q => q.t + ':' + q.line + ':' + q.ev.filter(e => / fainted$| came in$/.test(e)).join(',')).join('>');
      let e = W.get(k); if (!e) W.set(k, e = {w: 0, rep: path, rw: -1}); e.w += z.p.w; if (z.p.w > e.rw) { e.rw = z.p.w; e.rep = path; } }
    const tot = [...W.values()].reduce((a, e) => a + e.w, 0) || 1; return [...W.values()].sort((a, b) => b.w - a.w).filter((e, i) => i === 0 || e.w / tot >= 0.01).slice(0, 2).map(e => ({share: e.w / tot, steps: e.rep})); };
  const printWays = (print, g) => { const NAMES = x.NAMES, side = (L, h, st) => L.filter(q => q >= 0).map(q => NAMES[q] + ' ' + (h[q] <= 0 ? 'fainted' : h[q] === START.mx[q] ? 'full' : h[q]) + (st && st[q] && h[q] > 0 ? ` (${st[q]})` : '')).join(' + '), act = t => { const i = String(t || '').lastIndexOf('->'); return i >= 0 ? t.slice(i + 2).trim() : ''; };
    for (const way of Array.isArray(g) ? g : waysOf(g)) { print(`          way ${pct(way.share)}:`); for (const q of way.steps) { print(`            T${q.t}  ${side(q.mes, q.hp, q.st)} vs ${side(q.foes, q.hp, q.st)}  [line ${q.line}]${q.forced ? ' send-in:' : ''} ${act(q.text)}`); const said = typeof q.say === 'string' ? q.say : q.ev.join('; '); if (said) print('                ' + said); } } };
  // the steers of one fight, as the report prints them: rendered while that fight's names, HP and AI are loaded (a gauntlet's fights each
  // have their own); eager: the doubles AI odds now (a later fight replaces the battle state they read), else when the row is printed
  const sts0 = g => { const sts = [...g.sts].filter(Boolean), fd = require('./line').fieldTags(g.ps.map(s => ({d: s.p.d, w: s.p.w})), i => x.NAMES[i]); return sts.length || fd.length ? `  [${[...sts.slice(0, 1), ...fd].join(', ')}${sts.length > 1 ? ` or ${sts.length - 1} other version${sts.length > 2 ? 's' : ''}` : ''}]` : ''; }, turnOf = g => `   turn ${g.t[0] === g.t[1] ? g.t[0] : g.t.join('-')}`;
  const waysLines = g => { const L = []; printWays(l => L.push(l), g); return L; };
  // the ways of the causes the report lists, printed as an open spot's are; while this fight's names and HP are loaded
  const causeWays = (T, o) => { if (o.ways) for (const v of Object.values(T.causes).filter(v => !v.sack).sort((a, b) => b.p - a.p).slice(0, o.v ? 99 : 6)) v.ways = waysLines(v); };
  const render = (g, o, eager) => { const ai = eager ? steerAi(g) : null; return {p: g.p, hurt: g.hurt, planned: g.planned, err: g.err, bl: g.bl, send: !!g.d.forced,
    head: pairs(g.d, g.box, x.NAMES), tail: `${g.hurt ? '  (after a death)' : ''}${sts0(g)}${turnOf(g)}`, blText: g.bl ? blockedText(x.PLAN, g.bl) : '',
    ai: eager ? () => ai : () => steerAi(g), party: x.NAMES.slice(0, x.N1).map((n, k) => (x.npc(k) ? '' : n + ' ' + rgs(g.box[k], k))).filter(Boolean).join(', '), ways: o.ways ? waysLines(g) : []}; };
  // a gauntlet's next fight starts from each way the fight before was won (our HP, status, sleep turns, items, PP), weighted; a lead that
  // fainted is not sent out first: the first mon that can fight is (the party order is the party's again, as in the game)
  function startsFrom(carries) {
    const G = new Map(); for (const c of carries) { const k = JSON.stringify(c.carry) + (c.hurt ? '!' : ''), e = G.get(k); if (e) e.w += c.w; else G.set(k, {carry: c.carry, w: c.w, hurt: c.hurt}); }
    const base = line._p1, ss = line.startState, pp0 = line.startPP, out = [], nm = s => s.handle || s.species;
    try { for (const g of G.values()) { const c = g.carry, sets = base.map((s, i) => Object.assign({}, s, {item: c[i].item})), lead = c.findIndex(m => m.hp > 0), order = [lead, ...sets.map((_, i) => i).filter(i => i !== lead)];
        line._p1 = order.map(i => sets[i]);
        line.startState = {p1: Object.fromEntries(c.map((m, i) => [nm(sets[i]), m.hp + (m.st ? ':' + (m.st === 'slp' && m.slp ? 'slp' + m.slp : m.st) : '')]))};
        line.startPP = Object.fromEntries(c.map((m, i) => [nm(sets[i]), m.pp]));
        const S0 = start(b => { if (lead > 0) { const t = b.p1.team.slice(); b.p1.team = sets.map((_, i) => t[order.indexOf(i)]); } });   // the checker counts our mons in party order
        out.push({snap: {id: sha(S0.snap.replace(/\|t:\|\d+/g, '|t:|')), s: S0.snap}, d: S0.d, hp: S0.hp, w: g.w, hurt: g.hurt, path: []}); } }
    finally { line._p1 = base; line.startState = ss; if (pp0) line.startPP = pp0; else delete line.startPP; }
    return out; }
  // a gauntlet (several trainer: headers, user 2026-12-03: the Winstrates): its fights one after another, each from the ways the one before was
  // won. each(T, k, fight) runs while fight k is loaded (its names, its AI); returning false stops there. The cases of fight k are the ones
  // under its trainer: line (and every def's).
  async function runPhases(o, each, memo) {
    const P0 = x.PLAN.whole || x.PLAN, F = P0.fights, all = P0.cases || [], warn = new Set(); let carries = null;   // whole: the plan of every fight (x.PLAN is the last fight's after a run)
    for (let k = 0; k < F.length; k++) {
      const Pk = Object.assign({}, P0, {whole: P0, trainer: F[k].trainer, cases: all.filter(c => c.fight === k || c.helper)}, k ? {start: {}, live: undefined} : {});
      try { x.setPlan(Pk, 'model'); } catch (e) { return {bad: [`line ${F[k].line}: ${e.message}`], P0}; }
      await begin(o.n, {all: F.map(f => f.trainer).join(' > '), first: k === 0, cases: all});
      if (x.DBL) return {bad: [`line ${F[k].line}: ${F[k].trainer} is a double battle: a gauntlet is singles for now`], P0};
      const chk = x.checkPlan(START.mx); if (chk.bad.length) return {bad: chk.bad, P0}; chk.warn.forEach(w => warn.add(w));
      const init = k ? startsFrom(carries) : null; if (k && !init.length) break;
      const T = await advance(o.n, memo === undefined ? o.n <= 3000 : memo, 0, init, k < F.length - 1); carries = T.carries;
      if ((await each(T, k, F[k])) === false) return {stopped: true, P0, warn: [...warn]};
    }
    return {P0, warn: [...warn]}; }
  const gauntlet = () => !!(x.PLAN.fights && x.PLAN.fights.length > 1);
  async function check(print, o) {
    const T0 = Date.now();
    if (gauntlet()) { const A = {win: 0, loss: 0, any: 0, any2: 0, anyN: 0, deaths: {}, causes: {}, open: 0, turns: [], rows: [], fights: []}, n = x.PLAN.fights.length;
      const r = await runPhases(o, (T, k, f) => { causeWays(T, o); for (const [m, p] of Object.entries(T.deaths)) A.deaths[m] = (A.deaths[m] || 0) + p;
        for (const [kk, v] of Object.entries(T.causes)) { const e = A.causes[kk] = A.causes[kk] || {p: 0, n: 0, sack: v.sack, c: v.c}; e.p += v.p; e.n += v.n; e.ways = e.ways || v.ways; }
        A.any += T.any; A.any2 += T.any2; A.anyN += T.anyN || 0; A.loss += T.loss; A.open += T.open; A.turns.push(...T.turns.map(t => Object.assign({fight: k}, t))); if (k === n - 1) A.win = T.win;
        A.fights.push({trainer: f.trainer, line: f.line, won: T.win, names: x.NAMES.slice()}); steers(T, true).forEach((g, i) => A.rows.push(render(g, o, o.v || i < 8))); });
      if (r.bad) { print(r.bad.map(y => 'PLAN ERROR ' + y).join('\n')); return; }
      A.rows.sort((a, b) => b.p - a.p); return report(print, o, A, r.P0, r.warn, T0); }
    const {PLAN} = x; await begin(); const chk = x.checkPlan(START.mx); if (chk.bad.length) { print(chk.bad.map(y => 'PLAN ERROR ' + y).join('\n')); return; }
    const T = await advance(o.n, o.n <= 3000); causeWays(T, o);
    report(print, o, {win: T.win, loss: T.loss, any: T.any, any2: T.any2, anyN: T.anyN, deaths: T.deaths, causes: T.causes, open: T.open, turns: T.turns, rows: steers(T, true).map(g => render(g, o, false)), fights: null, names: x.NAMES}, PLAN, chk.warn, T0); }
  function report(print, o, A, PLAN, warn, T0) {
    const SG = A.rows, sum0 = L => L.reduce((a, g) => a + g.p, 0), st = sum0(SG.filter(g => !g.hurt)), af = sum0(SG.filter(g => g.hurt)), se = Math.sqrt(A.any2), sec = (Date.now() - T0) / 1000;
    // planned steers (a case says -> steer) apart from unplanned ones (no case matches, or the one that matches can't act); planned + unplanned = steer + steerAfterDeath
    const PS = SG.filter(g => g.planned), US = SG.filter(g => !g.planned), pl = sum0(PS), un = sum0(US.filter(g => !g.hurt)), afU = sum0(US.filter(g => g.hurt));
    const plannedBy = [...PS.reduce((m, g) => m.set(g.planned.line, (m.get(g.planned.line) || 0) + g.p), new Map())].map(([line, p]) => ({line, p})).sort((a, b) => b.p - a.p);
    const sum = A.win + A.loss + st + af + A.open;
    if (o.json) { print(JSON.stringify({warnings: [...warn, ...warnJson(PLAN)], win: A.win, loss: A.loss, anyDeath: A.any, se, deaths: A.deaths, steer: st, steerAfterDeath: af, planned: pl, plannedBy, unplanned: un + afU, open: A.open, ...(PLAN.trusts ? {trusted: trustRows(PLAN)} : {}), unaccounted: 1 - sum, causes: Object.entries(A.causes).map(([k, v]) => ({what: k, p: v.p, n: v.n})).sort((a, b) => b.p - a.p), runs: A.runs === undefined ? runs : A.runs, reused, seconds: sec, turns: A.turns, ...(A.fights ? {fights: A.fights, names: A.fights[0].names} : {names: A.names}), cases: (PLAN.cases || []).map(c => ({line: c.line, ...(A.fights ? {fight: c.fight} : {}), text: c.text, p: c.p, death: c.death, st: c.st, blocked: c.bp ? {p: c.bp, why: Object.entries(c.bwhy || {}).map(([why, p]) => ({why, p})).sort((a, b) => b.p - a.p)} : null, caughtBy: c.cp ? Object.entries(c.cby || {}).map(([line, p]) => ({line: +line, p})).sort((a, b) => b.p - a.p)[0] : null}))})); return; }
    for (const w of warn) print('WARNING ' + w); for (const w of warnText(PLAN)) print('WARNING ' + w);
    for (const c of PLAN.cases || []) print(`${String(c.line).padStart(3)}  ${c.text.replace(/\s+/g, ' ').padEnd(62)} ${c.used ? (c.p > 1.02 ? ('x' + c.p.toFixed(1)).padStart(7) : pct(Math.min(1, c.p)).padStart(7)) + (c.death ? '  death ' + pct(c.death) : '') : ' unused'}${caseNote(c, pct)}${aiText(c.st)}`);
    print('  -  unplanned steer (no case acts)'.padEnd(67) + ' ' + pct(un + afU).padStart(7));
    const list = (L, head, each) => { if (!L.length) return; print(head); L.slice(0, o.v ? 999 : 8).forEach(each); if (L.length > 8 && !o.v) print(`          and ${L.length - 8} more (-v)`); };
    list(PS, `\nPLANNED STEERS (${PLANNED_WHAT}${PS.some(g => g.p >= 0.001) ? '; at 0.1% of fights or more a card still needs a case there' : ''}):`, g => { print(`${pct(g.p).padStart(8)}  planned, line ${g.planned.line}  ${g.head}${g.tail}`); print(`          paste: ${g.head} -> ${g.send ? 'send ' : ''}`); { const ai = g.ai(); if (ai) print('          AI: ' + ai); } g.ways.forEach(l => print(l)); });
    list(US, `\nUNPLANNED STEERS (${UNPLANNED_WHAT}${US.some(g => g.p >= 0.001) ? '; ERROR = 0.1% of fights or more: each needs a case' : ''}):`, g => { print(`${pct(g.p).padStart(8)}  ${g.p >= 0.001 ? 'ERROR ' : ''}${g.head}${g.err && !g.bl ? '  !! ' + g.err : ''}${g.tail}`);
      if (g.bl) print('          ' + g.blText); { const ai = g.ai(); if (ai) print('          AI: ' + ai); } if (g.p > 0.2 * (st + af) || o.v) print('          party: ' + g.party); g.ways.forEach(l => print(l)); });
    if (A.open > 0) print(`${pct(A.open)} still going after ${argn('horizon', 0) || Math.max(40, x.HORIZON)} turns`);
    print(`\nunplanned death ${A.any ? (A.anyN < 8 ? `${pct(A.any)}, seen in only ${A.anyN} run${A.anyN > 1 ? 's' : ''} (under about ${pct(A.any + 3 / o.n)}; --final or --prove prices it)` : pct(A.any) + ' (+-' + pct(se) + ')') : `none seen (under about ${pct(3 / o.n)})`}   win ${pct(A.win)}   planned steer ${pct(pl)}   unplanned steer ${pct(un)}${afU ? `   unplanned after a death ${pct(afU)}` : ''}${A.open ? `   still going ${pct(A.open)}` : ''}${A.loss ? '   loss ' + pct(A.loss) : ''}`);
    if (A.fights) print('gauntlet: ' + A.fights.map(f => `${f.trainer} ${pct(f.won)}`).join(' > ') + '   (the share of all fights that won each one)');
    for (const [n, p] of Object.entries(A.deaths).sort((a, b) => b[1] - a[1])) print(`  ${n.padEnd(14)} ${pct(p)}${x.isSack(n) ? '  (planned)' : ''}`);
    Object.entries(A.causes).filter(e => !e[1].sack).sort((a, b) => b[1].p - a[1].p).slice(0, o.v ? 99 : 6).forEach(([k, v]) => { print(`  ${pct(v.p).padStart(7)}  ${k}${v.c.line ? `  [line ${v.c.line}]` : ''}`); (v.ways || []).forEach(l => print(l)); });
    for (const l of trustText(PLAN, pct)) print(l);
    print(A.islands ? `${A.runs} turns played, ${A.islands} passes, ${sec.toFixed(2)} s` : `${runs} turns played, ${reused} reused, ${sec.toFixed(2)} s`); }
  const printTry = (print, list, o) => { const NAMES = x.NAMES;
    for (const op of list.slice(0, o.v ? 99 : 12)) { print(`  ${op.s.padEnd(52)} death ${(Object.entries(op.dead).map(([n, v]) => n + ' ' + pct(v)).join(', ') || '0').padEnd(20)} KO ${Object.entries(op.ko).map(([n, v]) => n + ' ' + pct(v)).join(', ') || '-'}`); for (const e of [...op.next.values()].sort((a, b) => b.p - a.p).slice(0, o.v ? 3 : 1)) print(`        ${pct(e.p).padStart(6)} -> ${e.end !== 'turn' ? e.end : pairs(e.d, e.box, NAMES) + (e.d.forced ? ' (send in)' : '')}`); } };
  // every option at a spot (--try): [{a: the act, s: its text}]
  function optionsOf(d, box) { const {NAMES, N1} = x, g = {box};
    const bench = NAMES.slice(0, N1).map((_, i) => i).filter(i => !x.npc(i) && !(d.mes || [d.me]).includes(i) && g.box[i][1] > 0), foes = (d.foes || [d.foe]).filter(i => i >= 0 && g.box[i][1] > 0);
    let opts; const mname = (i, m) => line._p1[i].moves.find(q => LID(q) === m) || m;
    if (!x.DBL) opts = [...(d.forced ? [] : d.moves.map(m => ({a: 'move ' + mname(d.me, m), s: mname(d.me, m)}))), ...(d.trapped && !d.forced ? [] : bench.map(i => ({a: 'switch ' + NAMES[i], s: (d.forced ? 'send ' : 'switch ') + NAMES[i]})))];
    else { const per = d.mes.map((i, s) => { if (!d.need[s]) return [{a: null, s: '-'}]; const L = bench.map(b => ({a: {switch: NAMES[b]}, s: (d.forced ? 'send ' : 'switch ') + NAMES[b], sw: b})); if (d.forced) return L.length ? L : [{a: null, s: '-'}]; if (d.trap[s]) L.length = 0;
        for (const m of d.movesOf[s]) { const mi = x.moveTarget(m); if (mi === 'one') for (const f of foes) L.push({a: {move: mname(i, m), target: NAMES[f]}, s: mname(i, m) + ' > ' + NAMES[f]}); else L.push({a: {move: mname(i, m)}, s: mname(i, m)}); } return L; });
      opts = []; for (const p of per[0]) for (const q of per[1] || [{a: null, s: '-'}]) if (p.sw === undefined || p.sw !== q.sw) opts.push({a: 'D:' + JSON.stringify(d.mes.length > 1 ? [x.fixT(p.a, d), x.fixT(q.a, d)] : [x.fixT(p.a, d)]), s: x.TAG ? p.s : p.s + ' | ' + q.s}); }
    return opts; }
  // --try: at the likeliest steer situation, every option, a few turns of dice each
  async function tryAll(print, o) {
    const T0 = Date.now(), pickN = /\s*#(\d+)$/.exec(o.try) || [0, 1], tq = o.try.replace(/\s*#\d+$/, '') || 'top', want = tq === 'top' ? null : /^(.+?)\s+vs\s+(.+)$/.exec(tq);
    const pick = T => { const NAMES = x.NAMES, has = (L, s) => s.split('+').every(n => L.some(q => q >= 0 && x.nameIs(n.trim().replace(/ (full|any|[\d+-]+)$/, ''), q))); return steers(T, false).filter(g => !g.hurt && (!want || (has(g.d.mes || [g.d.me], want[1]) && has(g.d.foes || [g.d.foe], want[2])))); };
    let T;
    if (gauntlet()) {   // the fight whose spot it is (top: the likeliest spot of any fight), then the fights up to it again (from the memo) to stand there
      let best = -1, bp = -1; const r = await runPhases(o, (Tk, k) => { const SG = pick(Tk); if (SG.length && SG[0].p > bp) { bp = SG[0].p; best = k; } }, true);
      if (r.bad) { print(r.bad.map(y => 'PLAN ERROR ' + y).join('\n')); return; } if (best < 0) { print('nothing uncovered there'); return; }
      await runPhases(o, (Tk, k) => { if (k === best) { T = Tk; return false; } }, true); }
    else { await begin(); const chk = x.checkPlan(START.mx); if (chk.bad.length) { print(chk.bad.map(y => 'PLAN ERROR ' + y).join('\n')); return; } T = await advance(o.n, true); }
    const {NAMES, N1} = x, SG = pick(T); if (!SG.length) { print('nothing uncovered there'); return; }
    const g = SG[Math.min(SG.length, +pickN[1]) - 1], d = g.d; print(`${pairs(d, g.box, NAMES)}${g.st ? '  [' + g.st + ']' : ''}, turn ${g.t[0]}: ${pct(g.p)} of fights${SG.length > 1 ? `   [version ${SG.indexOf(g) + 1} of ${SG.length}; others: --try "A vs X #2"]` : ''}`);
    const opts = optionsOf(d, g.box);
    const ps = g.ps.map(s => s.p).filter(p => JSON.stringify([p.d.mes, p.d.need, p.d.movesOf]) === JSON.stringify([d.mes, d.need, d.movesOf])).sort((a, b) => b.w - a.w), K = 4; // two rounds: a quick look at everything, then the best ones properly
    const measure = async (list, n) => { const jobs = []; for (const op of list) { op.jobs = []; const per = Math.max(1, Math.ceil(n / Math.min(ps.length, 12))); for (const p of ps.slice(0, 12)) { const j = {snap: p.snap, act: op.a, n: per, p}; op.jobs.push(j); jobs.push(j); } }
      await play(jobs, true); for (const op of list) { let w = 0; op.dead = {}; op.ko = {}; op.next = new Map(); op.risk = 0; for (const j of op.jobs) for (let i = 0; i < j.n; i++) { const r = j.out[i], v = j.p.w * r.w; w += v; let any = 0; r.hp.forEach((h, q) => { if (j.p.hp[q] > 0 && h <= 0) { if (q < N1 && x.npc(q)) return; if (q < N1) { op.dead[NAMES[q]] = (op.dead[NAMES[q]] || 0) + v; if (!x.isSack(NAMES[q])) any = 1; } else op.ko[NAMES[q]] = (op.ko[NAMES[q]] || 0) + v; } }); op.risk += any * v; const k = r.end !== 'turn' ? r.end : x.pairKey(r.d) + r.d.forced; let e = op.next.get(k); if (!e) op.next.set(k, e = {d: r.d, end: r.end, p: 0, box: NAMES.map(() => null)}); e.p += v; e.box = e.box.map((b, q) => hull(b, r.hp[q])); }
        op.risk /= w; for (const D of [op.dead, op.ko]) for (const k of Object.keys(D)) D[k] /= w; for (const e of op.next.values()) e.p /= w; op.kos = Object.values(op.ko).reduce((a, b) => a + b, 0); } list.sort((a, b) => a.risk - b.risk || b.kos - a.kos); };
    let list = opts.slice(); await measure(list, 12); list = list.slice(0, 24); await measure(list, 96);
    { const A = {}; let w = 0; for (const op of list) for (const j of op.jobs) for (let i = 0; i < j.n; i++) { const r = j.out[i], k = r.ai.join('+') || '-', v = j.p.w * r.w; A[k] = (A[k] || 0) + v; w += v; } const st = {w, ai: A}; print('  ' + aiText(st).trim()); }
    printTry(print, list, o);
    print(`${opts.length} options, ${runs} turns played, ${((Date.now() - T0) / 1000).toFixed(2)} s`); }
  if (LIB) return {report, turnEvents, sayLines: (lines, hp0) => sayBeats(readLog({log: lines, bat: B}, hp0).beats, false), setB: b => { B = b; }, setStart: v => { START = v; }, stText, pairs, rgs, monText, hull, printWays, pct, optionsOf, printTry, aiText};
  return {check, tryAll, kill: () => { if (POOL) POOL.kill(); POOL = null; CORE = ''; PHASE = ''; }};
};
