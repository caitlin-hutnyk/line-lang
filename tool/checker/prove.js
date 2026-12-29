#!/usr/bin/env node
// Line checker: proves or prices a written battle line. What it does, plan format, limits: docs/reference/checker.md. History: docs/design/checker_spikes.md.
// usage: tool/checker/prove <plan.json> [--ai any] [--set key=json] [--full] [--json] [-v]   (warm server; this file directly also takes the audit flags:
// --mc N --fuzz N --verify-bounds --no-bounds --no-cache --full-corners --slow-events --exact --jobs N --repeat N --points N --probes N --rs seed
// --reverse-arrivals: outcome lists reversed before they are sorted; the answer must not change, test.js)
'use strict';
const path = require('path'), fs = require('fs'), ROOT = path.join(__dirname, '..');
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i < 0 ? d : process.argv[i + 1]; };
const WT = require('worker_threads'), WORKER = !WT.isMainThread, SERVE = !WORKER && process.argv[2] === '--serve';
let PLAN = WORKER || SERVE ? (WORKER ? WT.workerData : JSON.parse(process.env.RNB_PROVE_INIT)).plan : (/\.line$/.test(process.argv[2]) ? require('./line').parse(fs.readFileSync(process.argv[2], 'utf8')) : JSON.parse(fs.readFileSync(process.argv[2], 'utf8')));
if (!WORKER && !SERVE) process.argv.forEach((a, i) => { if (a === '--set') { const s = process.argv[i + 1], j = s.indexOf('='); PLAN[s.slice(0, j)] = JSON.parse(s.slice(j + 1)); } });
if (!WORKER && !SERVE) require('./line').resolvePaths(PLAN, process.argv[2], path.join(ROOT, '..'));
if (PLAN.box) process.env.RNB_BOX = path.resolve(ROOT, '..', PLAN.box);
const S = require(ROOT + '/sim/sim'), AI = require(ROOT + '/lib/ai'), D = require(ROOT + '/lib/data'), R = require(ROOT + '/sim/rnbmod'), SN = require('./snap');
// RNB_PROVE_UNIFORM_AI=1 (tests): every usable move and every send-in equally likely, no hard switches: the fight player against the exact check without the AI
const UNIAI = process.env.RNB_PROVE_UNIFORM_AI === '1'; if (UNIAI) { AI.scoreMoves = a => ({probs: Object.fromEntries(a.moves.map(m => [m.name, 1 / a.moves.length])), detail: a.moves.map(m => ({move: m.name, scoreRange: [100, 100]})), notes: []}); AI.switchIn = c => ({probsByIndex: c.map(() => 1 / c.length)}); AI.hardSwitchPossible = () => ({possible: false}); AI.perishSwitch = () => ({possible: false}); }
// the outs as compact records (outrec.js): their numeric fields are read through these accessors
const OR = require('./outrec'), {PT, PTN, PTJ, BXL, BXH, BOX, BOXLO, BOXHI, FRN, FRL, FRH, FROM, BASE, BSN, REPHP, REPTAPE, OUTW, CW, VARY, HG, HGN, HGD, HGL, HGV, RG, RGAZ, RGN, RGA, RGZ, RGJ, RGV, RGTAB, REPSET} = OR;
const rgIx = (o, p) => { for (let n = 0, N = RGN(o); n < N; n++) if (RGJ(o, n) === p) return n; return -1; };   // o.rg.findIndex(x => x[3] === p)
const {PRNG} = require(ROOT + '/node_modules/@pkmn/sim/build/cjs/sim/prng'), {Battle} = require(ROOT + '/node_modules/@pkmn/sim');
let QUICK = !WORKER && !SERVE && process.argv.includes('--quick') ? true : null, MODE; const EXACT = process.argv.includes('--exact'), MC = +arg('mc', 0), TRIALS = 2000, AIKEY = 'exact-ai-1', HORIZON = +arg('horizon', PLAN && PLAN.horizon ? PLAN.horizon : PLAN && PLAN.cases ? 40 : 20), GAP = +arg('gap', 0.25), PARTS = +arg('points', 300), PROBES = +arg('probes', 48), ROLLS = +arg('rolls', 300); let V, EPS, STOPAT, JSONOUT, MAXHP = [];
// per-request options (the warm server gets them from the client)
const OPTS = a => { const g = (k, d) => { const i = a.indexOf('--' + k); return i < 0 ? d : a[i + 1]; }; return {ai: g('ai', 'model'), eps: +g('eps', 1e-6), stop: a.includes('--full') ? 2 : +g('stop', 0.05), json: a.includes('--json'), v: a.includes('-v'), tree: a.includes('--tree'), file: /\.line$/.test(a[2] || '') ? a[2] : null}; };
const setOpts = o => { MODE = o.ai; EPS = +arg('fuzz', 0) ? 0 : o.eps; STOPAT = o.stop; JSONOUT = o.json; V = o.v; TREE = o.tree ? o : null; }; let TREE = null; setOpts(OPTS(process.argv));
const toID = D.toID, now = () => Number(process.hrtime.bigint()) / 1e6;
// Illusion only changes the name the battle log gives a mon (a Zoroark's "Slaking Pursuit"): the checker always says who it really is, so it is never
// disguised here (the engine too: effects.cpp illusionNone)
{ const X = require('../node_modules/@pkmn/sim').Dex.mod('gen8'), a = X.data.Abilities.illusion; if (a) X.data.Abilities.illusion = Object.assign({}, a, {onBeforeSwitchIn: undefined}); const g = X.abilities.get('illusion'); if (g.onBeforeSwitchIn) throw new Error('Illusion: the ability was read before the checker changed it'); }

// ---------- plan -> policy ----------
// rules, first match wins: {when: JS expression over foe/me/forced/hp()/full()/dead()/status()/foehp, do: "move X [mega]" | "switch Y"}; old form {vs, mon, move}.
// A "switch" whose target is fainted or already in is skipped. HPR = the decision read an HP value (then it can differ inside an HP range).
let ACTS = null, HPR = false, ACT = '', RULE = null; const USED = new Set(); const FN = new Map(), sname = x => String(x).replace(/-(Hisui|Alola|Galar|Mega.*)$/, '');
function planMove(c) { HPR = false; if (DBL) { planMove0(c); return ACTS; } const r = planMove0(c); if (r.trust) { ACT = 'trust ' + r.trust.name; return r; } ACT = r.switch ? 'switch ' + r.switch : 'move ' + r.move + (r.mega ? ' mega' : ''); if (!r.mega) return r;
  const q = BAT.p1.activeRequest.active[0], k = q.moves.findIndex(m => toID(m.move) === toID(r.move)); return 'move ' + (k + 1) + (q.canMegaEvo ? ' mega' : ''); }
// .line plans: what a case can see besides HP (d), and the first matching case for an HP vector or the pieces of an HP box
const LIN = require('./line'), LID = LIN.id, ORDER = LIN.ordered, NSCOPE = LIN.nextScope; let FACT = null, MCSCOPE = [], MCLOG = -1;
const actives = (b, s) => s.active.map((p, i) => (p ? mons(b).indexOf(p) : -1));
const WTH = {sunnyday: 'sun', desolateland: 'sun', raindance: 'rain', primordialsea: 'rain', sandstorm: 'sand', hail: 'hail', snow: 'hail'}, SC = {tailwind: 'tailwind', reflect: 'reflect', lightscreen: 'light screen', auroraveil: 'aurora veil', safeguard: 'safeguard'};
// field, screens, and per-mon marks (index:mark) a case can ask about
function fxOf(b) { const out = [WTH[b.field.weather], b.field.terrain && b.field.terrain.replace('terrain', ' terrain'), b.field.pseudoWeather.trickroom && 'trick room']; for (const [s, n] of [[b.p1, 'our'], [b.p2, 'foe']]) for (const k of Object.keys(SC)) if (s.sideConditions[k]) out.push(n + ' ' + SC[k]);
  mons(b).forEach((p, i) => { if (p.volatiles.confusion) out.push(i + ':confused'); if (p.volatiles.encore) out.push(i + ':encore'); if (p.volatiles.substitute) out.push(i + ':substitute'); if (p.volatiles.destinybond) out.push(i + ':destiny bond'); if (p.volatiles.truant && p.hasAbility('truant')) out.push(i + ':loafing'); if (!p.item) out.push(i + ':no item'); }); return out.filter(Boolean); }
// turns left of the field effects in fxOf, by the same words: the turn being chosen counts, so 1 = its last turn; one that does not run out (Sand Stream) is not in it
function fxtOf(b) { const out = {}, put = (k, e) => { if (k && e && e.duration > 0) out[k] = e.duration; }; put(WTH[b.field.weather], b.field.weatherState); put(b.field.terrain && b.field.terrain.replace('terrain', ' terrain'), b.field.terrainState); put('trick room', b.field.pseudoWeather.trickroom);
  for (const [s, n] of [[b.p1, 'our'], [b.p2, 'foe']]) for (const k of Object.keys(SC)) put(n + ' ' + SC[k], s.sideConditions[k]); return out; }
// PP of every foe's moves, by mon index ("no foe Bolt Beak left"); only looked up when the plan asks. A move a Choice item or Disable blocks still has its PP
const fppOf = b => (Object.fromEntries(b.p2.pokemon.map(p => [mons(b).indexOf(p), Object.fromEntries(p.moveSlots.map(m => [m.id, m.pp]))])));
// per active slot of ours: its Protect-like moves that are certain to work now (PP left, not disabled, no streak: the stall volatile, which a failed
// Protect or a turn of anything else clears); rdOf: does "<move> ready" hold for the case's mon (pm: the slot of each mon the case names)
const rdyOf = b => b.p1.active.map(p => (p && p.hp > 0 && !p.volatiles.stall ? p.moveSlots.filter(m => m.pp > 0 && !m.disabled && b.dex.moves.get(m.id).stallingMove).map(m => m.id) : []));
const hzOf = (b, k) => { const s = b.p1.sideConditions[k]; return s ? s.layers || 1 : 0; };   // hazard layers on our side (spikes / toxicspikes)
const rdOf = (x, c, d, pm) => c.our.some((q, k) => (!x.on || LID(q.n) === LID(x.on)) && (d.rdy[pm[k]] || []).includes(x.rd));
function desc2(b) { const rq = b.p1.activeRequest, fs = rq && rq.forceSwitch, all = mons(b), me = actives(b, b.p1), foe = actives(b, b.p2), on = b.p1.active;
  return {mes: me, foes: foe, me: me[0], foe: foe[0], forced: !!fs, need: on.map((p, i) => (TAG && i === 1 ? false : fs ? !!fs[i] : !!(p && p.hp > 0))), fainted: [...me, ...foe].filter(i => i >= 0 && all[i].hp <= 0), status: all.map(p => p.status || ''), dead: all.map(p => !!p && p.hp <= 0), boosts: Object.fromEntries([...me, ...foe].filter(i => i >= 0 && all[i].hp > 0).map(i => [i, Object.assign({}, all[i].boosts)])),
    fx: fxOf(b), fxt: fxtOf(b), fpp: fppOf(b), rdy: rdyOf(b), web: !!b.p1.sideConditions.stickyweb, fweb: !!b.p2.sideConditions.stickyweb, rocks: !!b.p1.sideConditions.stealthrock, spikes: hzOf(b, 'spikes'), tspikes: hzOf(b, 'toxicspikes'), first: false, firsts: on.map(p => !!p && p.activeMoveActions === 0 && p.activeTurns <= 1), movesOf: on.map((p, i) => (!(TAG && i === 1) && rq && rq.active && rq.active[i] ? rq.active[i].moves.filter(m => !m.disabled && m.pp !== 0).map(m => LID(m.move)) : [])), ppOf: on.map((p, i) => (rq && rq.active && rq.active[i] ? Object.fromEntries(rq.active[i].moves.map(m => [LID(m.move), m.disabled ? 0 : m.pp])) : {})), trap: on.map((p, i) => !!(rq && rq.active && rq.active[i] && (rq.active[i].trapped || rq.active[i].maybeTrapped)))}; }
function descOf(b) { if (DBL) return desc2(b); const me = b.p1.active[0], foe = b.p2.active[0], rq = b.p1.activeRequest, all = mons(b);
  return {me: all.indexOf(me), foe: all.indexOf(foe), forced: !!(rq && rq.forceSwitch), status: all.map(p => p.status || ''), dead: all.map(p => !!p && p.hp <= 0), boosts: {me: Object.assign({}, me.boosts), foe: Object.assign({}, foe.boosts)}, fx: fxOf(b), fxt: fxtOf(b), fpp: fppOf(b), rdy: rdyOf(b), web: !!b.p1.sideConditions.stickyweb, fweb: !!b.p2.sideConditions.stickyweb, rocks: !!b.p1.sideConditions.stealthrock, spikes: hzOf(b, 'spikes'), tspikes: hzOf(b, 'toxicspikes'),
    first: me.activeMoveActions === 0 && me.activeTurns <= 1, moves: rq && rq.active ? rq.active[0].moves.filter(m => !m.disabled && m.pp !== 0).map(m => LID(m.move)) : [], pp: rq && rq.active ? Object.fromEntries(rq.active[0].moves.map(m => [LID(m.move), m.disabled ? 0 : m.pp])) : {}, trapped: !!(rq && rq.active && (rq.active[0].trapped || rq.active[0].maybeTrapped))}; }
// does name n, as a plan writes it, mean mon i? Its own name ("Luvdisc Lv80", "Dugtrio-Alola"), or the species without form or tag when no mon of
// that side has exactly that name (Dugtrio next to Dugtrio-Alola is the plain one; "Luvdisc" next to three tagged ones is any of them)
const NIS = new Map(), nameIs = (n, i) => { const k = i + '|' + n; let v = NIS.get(k); if (v !== undefined) return v; const q = LIN.nameKey(n), side = i < N1 ? NAMES.slice(0, N1) : NAMES.slice(N1);
  v = q === LIN.nameKey(NAMES[i]) || (!side.some(x => LIN.nameKey(x) === q) && LID(sname(n)) === LID(sname(SPEC[i]))); NIS.set(k, v); return v; };
const foesNamed = n => NAMES.map((_, i) => i).filter(i => i >= N1 && nameIs(n, i));
const monIx = (d, n, foeOk) => { if (n === 'me') return d.me; if (n === 'foe') return d.foe; const i = NAMES.findIndex((x, j) => j < N1 && nameIs(n, j)); if (i >= 0 || !foeOk) return i;
  const L = foesNamed(n); return L.length > 1 && L.includes(d.foe) ? d.foe : L.length ? L[0] : N1 - 1; };   // a name several foes share: the one that is in
const same = (n, i) => (n === 'none' ? i < 0 : i >= 0 && (n === '*' || nameIs(n, i)));
function perms(list, act, dead) { const ok = (q, i) => same(q.n, i) || (q.n === 'none' && dead.includes(i)), [a, b] = list; return list.length < 2 ? (ok(a, act[0]) && (act[1] < 0 || dead.includes(act[1])) ? [0] : ok(a, act[1]) && (act[0] < 0 || dead.includes(act[0])) ? [1] : null) : ok(a, act[0]) && ok(b, act[1]) ? [0, 1] : ok(a, act[1]) && ok(b, act[0]) ? [1, 0] : null; }   // which slot each named mon is in
// the send-in after "<move> to <mon>": the slot that must choose and whose mon is the one that pivoted, still standing
const pivotSlot = (c, d) => (d.forced ? d.mes.findIndex((i, s) => d.need[s] && i >= 0 && !d.fainted.includes(i) && same(c.our[0].n, i)) : -1);
// "<move> left / spare" in doubles: the mon of the case named before it, else the first one written that knows the move
const ppSlot2 = (x, m, c, d, pm) => { if (x.on) { const k = c.our.findIndex(q => LID(q.n) === LID(x.on)); if (k >= 0) return pm[k]; } const s = pm.find(q => (d.ppOf[q] || {})[m] !== undefined); return s === undefined ? pm[0] : s; };
// "foe Bolt Beak 2+ left": does mon i of the trainer's side have that much PP left in it?
const foePP = (d, i, x) => { const v = ((d.fpp || {})[i] || {})[x.pp] || 0, r = x.r || [1, 1e9]; return v >= r[0] && v <= r[1]; };
// which slot each of the case's own mons is in. In a tag battle a case that names only our mon takes in whatever the partner has out
const permsOurs = (c, d) => (TAG && c.our.length === 1 ? (same(c.our[0].n, d.mes[0]) ? [0] : null) : perms(c.our, d.mes, d.fainted));
function caseBox2(c, d, evt) { const WHO = n => who(n);
  if (c.pivot) return pivotSlot(c, d) < 0 ? null : NAMES.map((_, i) => [0, MAXHP[i]]);
  const pm = permsOurs(c, d), pf = perms(c.foes, d.foes, d.fainted); if (!pm || !pf) return null;
  const lastIn = d.forced && d.need[0] && d.need[1] && d.dead.slice(0, N1).filter((x, i) => !x && !d.mes.includes(i)).length === 1;   // both down and one mon left: one send, the other slot stays empty
  for (let k = 0; k < c.our.length; k++) { const a = c.acts[k], s = pm[k]; if (!a) return null; if (a.kind === 'trust' ? d.forced : a.kind !== 'steer' && a.kind !== 'def' && !(lastIn && c.acts.filter(q => q && q.kind === 'send').length === 1 && a.kind === '-') && (d.forced ? (a.kind === 'send') !== d.need[s] : (a.kind === '-') === d.need[s] || a.kind === 'send')) return null; } if (c.our.length < 2 && d.need[1 - pm[0]]) return null;
  const who = x => (x === 'me' ? d.mes[pm[0]] : x === 'foe' ? d.foes[pf[0]] : monIx(d, x, true));
  for (const x of c.conds) { if (x.fx || x.mk) { if (d.fx.includes(x.fx || (WHO(x.n) + ':' + x.mk)) === !!x.not) return null; } else if (x.hz) { if (((d[x.hz] || 0) >= x.lv) === !!x.not) return null; } else if (x.f) { const k = x.f.replace(/^no(t)? /, '').replace(/^foe web$/, 'fweb'), v = k === 'first turn' ? d.firsts[pm[0]] : d[k]; if (v === /^no/.test(x.f)) return null; } else if (x.ft) { if (!!d.firsts[d.mes.indexOf(WHO(x.n))] === !!x.not) return null; } else if (x.b) { const B = d.boosts[who(x.who)] || {}; if (((B[x.b] || 0) === x.v) === x.not) return null; } else if (x.ev) { if (LIN.evHolds(x, evt, who, N1) === !!x.not) return null; } else if (x.rd) { if (rdOf(x, c, d, pm) === !!x.not) return null; } else if (x.foe) { if (foePP(d, who(x.n), x) === !!x.not) return null; } else if (x.pp || x.spare) { const m = x.pp || x.spare, s = ppSlot2(x, m, c, d, pm), v = (((d.ppOf || [])[s] || {})[m] || 0) - (x.spare ? saveHold(d, m, d.mes[s]) : 0), r = x.r || [1, 1e9]; if ((v >= r[0] && v <= r[1]) === !!x.not) return null; } else if ((d.status[who(x.n)] !== x.s) !== !!x.not) return null; }
  const box = NAMES.map((_, i) => [0, MAXHP[i]]), put = (i, r) => { if (i < 0) return; const q = r[0] === 'full' ? [MAXHP[i], MAXHP[i]] : r; box[i] = [Math.max(box[i][0], q[0]), Math.min(box[i][1], q[1])]; };
  c.our.forEach((q, k) => put(d.mes[pm[k]], q.r)); c.foes.forEach((q, k) => put(d.foes[pf[k]], q.r)); for (const m of c.mons) put(who(m.n), m.r);
  return box.every(b => b[0] <= b[1]) ? box : null; }
// a turn the game plays by itself: our mon is locked into its move (Bounce / Dig / Solar Beam's second turn, Outrage, Rollout, recharging), so there
// is no menu and nothing to write a case for (2026-12-15). Showdown's request then holds that one move without PP and no switch. Struggle
// is a choice (Fight is pressed). autoAct: the action when no active mon of ours has a choice, else null
const lockedIn = (moves, pp, trapped) => (trapped && moves.length === 1 && moves[0] !== 'struggle' && pp[moves[0]] == null ? moves[0] : null);
const lockOf2 = (d, s) => (d.forced || !d.need[s] ? null : lockedIn(d.movesOf[s], d.ppOf[s], d.trap[s]));
function autoAct(d) { if (d.forced) return null; if (!DBL) { const m = lockedIn(d.moves, d.pp, d.trapped); return m && 'move ' + m; }
  const L = d.mes.map((_, s) => (d.need[s] ? lockOf2(d, s) : undefined)); return L.some(Boolean) && !L.includes(null) ? 'D:' + JSON.stringify([0, 1].map(s => (L[s] ? {move: L[s]} : null))) : null; }
const AUTOC = {line: 0, text: '', our: [], foes: [], conds: [], mons: [], acts: [], act: {kind: 'auto'}};
function caseAct2(c, d, box) { if (c.act.kind === 'trust') return {act: 'D:' + JSON.stringify([{trust: c.act.name, sig: LIN.trustSig(c.act.trust)}])};   /* the whole turn: both slots */
  const pm = c.pivot ? [pivotSlot(c, d)] : permsOurs(c, d), acts = [null, null], to = new Set();
  for (let k = 0; k < c.our.length; k++) { const a = c.acts[k], s = pm[k], me = NAMES[d.mes[s]]; if (a.kind === '-') continue; { const m = lockOf2(d, s); if (m) { acts[s] = {move: m}; continue; } }
    if (a.kind === 'move') { if (!d.movesOf[s].includes(LID(a.move))) return {err: `${me} cannot use ${a.move} here`}; let t = a.target; if (t && LID(t) !== 'ally') { const j = d.foes.findIndex(i => i >= 0 && nameIs(t, i)), al = d.mes.findIndex((i, q) => q !== s && i >= 0 && nameIs(t, i)); if (j < 0 && al < 0) return {err: `${t} is not in`}; t = j >= 0 ? j : 'ally'; } acts[s] = {move: a.move, target: t, mega: a.mega}; continue; }
    const i = monIx(d, a.to); if (d.mes.includes(i)) return {err: `${a.to} is already in`}; if (to.has(i)) return {err: `${a.to} named twice`}; if (box[i][0] <= 0) return {err: `${a.to} has fainted`}; if (a.kind === 'switch' && d.trap[s]) return {err: `${me} is trapped`}; to.add(i); acts[s] = {switch: NAMES[i]}; }
  return {act: 'D:' + JSON.stringify(acts)}; }
function caseBox(c, d, evt) { const WHO = n => monIx(d, n, true); if (DBL) return caseBox2(c, d, evt);   // the HP box a case claims in this situation, or null
  if (d.foe < N1 || (c.me !== '*' && !nameIs(c.me, d.me)) || (c.foe !== '*' && !nameIs(c.foe, d.foe)) || (c.act.kind !== 'def' && c.act.kind !== 'steer' && (c.act.kind === 'send') !== d.forced)) return null;
  for (const x of c.conds) { if (x.fx || x.mk) { if (d.fx.includes(x.fx || (WHO(x.n) + ':' + x.mk)) === !!x.not) return null; } else if (x.hz) { if (((d[x.hz] || 0) >= x.lv) === !!x.not) return null; } else if (x.f) { const k = x.f.replace(/^no(t)? /, '').replace(/^foe web$/, 'fweb'), v = k === 'first turn' ? d.first : d[k]; if (v === /^no/.test(x.f)) return null; } else if (x.ft) { if ((WHO(x.n) === d.me && d.first) === !!x.not) return null; } else if (x.b) { const i = x.n ? WHO(x.n) : -1, B = x.n ? (i === d.me ? d.boosts.me : i === d.foe ? d.boosts.foe : {}) : d.boosts[x.who]; if (((B[x.b] || 0) === x.v) === x.not) return null; } else if (x.ev) { if (LIN.evHolds(x, evt, WHO, N1) === !!x.not) return null; } else if (x.rd) { if (rdOf(x, c, d, [0]) === !!x.not) return null; } else if (x.foe) { if (foePP(d, x.n === 'foe' ? d.foe : WHO(x.n), x) === !!x.not) return null; } else if (x.pp) { const v = (d.pp || {})[x.pp] || 0, r = x.r || [1, 1e9]; if ((v >= r[0] && v <= r[1]) === !!x.not) return null; } else if (x.spare) { const v = ((d.pp || {})[x.spare] || 0) - saveHold(d, x.spare), r = x.r || [1, 1e9]; if ((v >= r[0] && v <= r[1]) === !!x.not) return null; } else if ((d.status[monIx(d, x.n, true)] !== x.s) !== !!x.not) return null; }
  const box = NAMES.map((_, i) => [0, MAXHP[i]]), put = (i, r) => { const q = r[0] === 'full' ? [MAXHP[i], MAXHP[i]] : r; box[i] = [Math.max(box[i][0], q[0]), Math.min(box[i][1], q[1])]; }; put(d.me, c.mh); put(d.foe, c.fh); for (const m of c.mons) put(monIx(d, m.n, true), m.r);
  return box.every(b => b[0] <= b[1]) ? box : null; }
// PP that save: keeps back for move m of our active mon: one per listed foe that is still alive and not the one in now
const saveHold = (d, m, me = d.me) => (PLAN.saves || []).filter(s => s.pp === m && LID(sname(s.mon)) === LID(sname(NAMES[me]))).flatMap(s => s.foes).filter(f => { const i = monIx(d, f, true); return i >= N1 && !(d.foes || [d.foe]).includes(i) && !(d.dead || [])[i]; }).length;
function caseAct(c, d, box) { if (DBL) return caseAct2(c, d, box);   // {act} or {err}
  const a = c.act; if (a.kind === 'trust') return {act: 'trust ' + a.name + ' ' + LIN.trustSig(a.trust)};   /* the block's contents in the action: the proof caches key on it */ if (a.kind === 'move') { const k = LID(a.move); return d.moves.includes(k) ? {act: 'move ' + a.move + (a.mega ? ' mega' : '')} : {err: `${NAMES[d.me]} cannot use ${a.move} here`}; }
  const i = monIx(d, a.to); if (i === d.me) return {err: `${a.to} is already in`}; if (box[i][0] <= 0) return {err: `${a.to} has fainted`}; if (a.kind === 'switch' && d.trapped) return {err: 'trapped'}; return {act: 'switch ' + NAMES[i]}; }
let TURN = 0; const sitOf = d => JSON.stringify([d.me, d.foe, d.forced, (d.web ? 1 : 0) + (d.fweb ? 2 : 0), d.rocks + '' + (d.spikes || 0) + (d.tspikes || 0), d.status, d.boosts, d.fx, PLAN.ready ? d.rdy : undefined].slice(0, PLAN.ready ? 9 : 8));
// a --try option's case (once) claims the open spot's own HP boxes and nothing the plan already covers there: it claimed every HP at that step, so
// line 11's 58% of fights counted into the rows of a 30% spot (KO 296.5%; danielle.line, 2026-12-15)
const spotKey = (d, scope, evt) => JSON.stringify([d && Object.assign({}, d, {fxt: undefined, fpp: PLAN.foePP ? d.fpp : null}), scope || [], evt || []]);   // the turns a field effect has left, and foe PP nobody asks for, make no other spot
const boxesOf = (c, d, scope, evt) => { if (!c.once) return [caseBox(c, d, evt)]; if (c.sit !== sitOf(d)) return []; const k = spotKey(d, scope, evt); return c.spots.filter(q => q.k === k).map(q => q.box); };
// the cases of a list that can name this matchup at all (its two mons, a send-in or not): a plan of 100 cases asks a handful per situation, not all
let CAND = new WeakMap(); const candOf = (list, d) => { if (DBL || d.foe < N1 || list.length < 4) return list; let m = CAND.get(list); if (!m) CAND.set(list, m = new Map()); const k = (d.me * 32 + d.foe) * 2 + (d.forced ? 1 : 0); let r = m.get(k);
  if (!r) m.set(k, r = list.filter(c => c.once || !((c.me !== '*' && !nameIs(c.me, d.me)) || (c.foe !== '*' && !nameIs(c.foe, d.foe)) || (c.act.kind !== 'def' && c.act.kind !== 'steer' && (c.act.kind === 'send') !== d.forced)))); return r; };
function pieces(d, box, scope, evt, prev) {   // [{box, c, act|err, via}] covering box; c null = steer; prev = the case of the step before (an automatic turn goes on with it); scope = then-parents / helpers in reach on this branch, evt = the last step's events (line.js)
  const au = autoAct(d); if (au) return [{box, c: prev || AUTOC, act: au, auto: true, via: []}];
  const skips = [], out = [], walk = (list, rest, via) => { for (const c of candOf(list, d)) { if (c.once && c.once !== TURN) continue; for (const b of boxesOf(c, d, scope, evt)) { if (!b) continue; const nx = []; for (let r of rest) { const it = r.map((x, i) => [Math.max(x[0], b[i][0]), Math.min(x[1], b[i][1])]); if (it.some(x => x[0] > x[1])) { nx.push(r); continue; }
      for (let i = 0; i < r.length; i++) { if (r[i][0] < it[i][0]) { const [a, z] = splitBox(r, i, it[i][0]); nx.push(a); r = z; } if (r[i][1] > it[i][1]) { const [a, z] = splitBox(r, i, it[i][1] + 1); nx.push(z); r = a; } }
      if (c.acts.some(a => a.kind === 'steer')) out.push({box: r, c, via, err: 'steer by line ' + c.line}); else if (c.act.kind !== 'def') { const a = caseAct(c, d, r); if (a.act) out.push({box: r, c, via, act: a.act}); else if (c.seq) { skips.push({box: r, c, why: a.err}); nx.push(r); } else for (const f of fitsOf(d, r, scope, evt)) out.push({box: f.box, c, via, err: a.err, blocked: true, fit: f.fit && ([...f.fit.via, f.fit.c].find(q => (q.then == null ? c.then == null : q.then === c.then)) || f.fit.c)}); } else if (via.includes(c) || via.length > 8) out.push({box: r, c, via, err: `helper ${c.act.name} calls itself`}); else nx.push(...walk(LIN.helperCases(PLAN, c.act.line), [r], [...via, c])); } rest = nx; } } return rest; };
  for (const r of walk(ORDER(PLAN, scope), [box], [])) out.push(...(d.forced ? [{box: r, c: null}] : sendMeant(d, r, scope, evt)));
  // a step (then -> a, then -> b) that can't act ends the steps: the cases after it decide, and its row says how often (skips)
  if (skips.length) for (const q of out) { const s = skips.filter(k => k.box.every((x, i) => x[0] <= q.box[i][0] && q.box[i][1] <= x[1])); if (s.length) q.skips = s; } return out; }
// a move turn no case covers, where a `-> send X` case would fit if it said switch ("Conkeldurr vs Lanturn -> send Roserade" with Conkeldurr
// standing; it read "unused: nothing reaches this case", 2026-12-29): the spot stays unplanned, blamed on that line with what to write. A case
// for any mon is left out (a send-in for after a faint, not a slip), and so is a step under a U-turn-like move (its send-in after the pivot). [{box, c, ...}] covering r, c null where no such case fits
const ASSW = new WeakMap(), SLIPS = new WeakMap(), slip = c => !c.once && !c.pivot && c.our.length > 0 && c.our.every(q => q.n !== '*') && c.acts.some(a => a && a.kind === 'send')
  && !(c.then != null && PLAN.cases.some(q => q.line === c.then && q.acts.some(a => a && a.kind === 'move' && LIN.PIVOTS.has(LID(a.move)))));
const asSwitch = c => { let q = ASSW.get(c); if (!q) { const sw = a => (a && a.kind === 'send' ? Object.assign({}, a, {kind: 'switch'}) : a); ASSW.set(c, q = Object.assign({}, c, {act: sw(c.act), acts: c.acts.map(sw)})); } return q; };
function sendMeant(d, r, scope, evt) {
  let L = SLIPS.get(PLAN); if (!L) SLIPS.set(PLAN, L = new Set((PLAN.cases || []).filter(slip))); if (!L.size) return [{box: r, c: null}];
  const out = [], walk = (list, rest, via) => { for (const c of list) { if (!rest.length) break; const def = c.act.kind === 'def'; if (!def && !L.has(c)) continue; const w = def ? c : asSwitch(c), b = caseBox(w, d, evt); if (!b) continue; const nx = [];
    for (let q of rest) { if (q.some((x, i) => Math.max(x[0], b[i][0]) > Math.min(x[1], b[i][1]))) { nx.push(q); continue; }
      for (let i = 0; i < q.length; i++) { if (q[i][0] < b[i][0]) { const [a, z] = splitBox(q, i, b[i][0]); nx.push(a); q = z; } if (q[i][1] > b[i][1]) { const [a, z] = splitBox(q, i, b[i][1] + 1); nx.push(z); q = a; } }
      if (def) nx.push(...(via.includes(c) || via.length > 8 ? [q] : walk(LIN.helperCases(PLAN, c.act.line), [q], [...via, c]))); else if (caseAct(w, d, q).act) { const k = c.acts.findIndex(a => a && a.kind === 'send'), to = c.acts[k].to; out.push({box: q, c, via, err: `${c.our[k].n} is still in (write "switch ${to}")`, blocked: true, fit: null}); } else nx.push(q); } rest = nx; } return rest; };
  for (const q of walk(ORDER(PLAN, scope), [r], [])) out.push({box: q, c: null}); return out; }
// a spot where the case that matches can't act ("Paras is already in"): which case after it would act there, sub-box by sub-box. It is the
// walk of pieces() with every case that can't act there seen through (another blocked case, -> steer, a helper calling itself): [{box, fit}]
// covering r, fit = {c, via} for the case that acts (via = the helper calls on the way), null where none does. The cases before the blocked one
// never reach r, so this is the first case after it, in the order the checker tries them (brawly2: line 17 "any vs Combusken full
// -> switch Paras" above the Paras cases; 2026-11-28)
function fitsOf(d, r, scope, evt) {
  const out = [], walk = (list, rest, via) => { for (const c of list) { if (!rest.length) break; if (c.once && c.once !== TURN) continue; for (const b of boxesOf(c, d, scope, evt)) { if (!b) continue; const nx = []; for (let q of rest) { const it = q.map((x, i) => [Math.max(x[0], b[i][0]), Math.min(x[1], b[i][1])]); if (it.some(x => x[0] > x[1])) { nx.push(q); continue; }
      for (let i = 0; i < q.length; i++) { if (q[i][0] < it[i][0]) { const [a, z] = splitBox(q, i, it[i][0]); nx.push(a); q = z; } if (q[i][1] > it[i][1]) { const [a, z] = splitBox(q, i, it[i][1] + 1); nx.push(z); q = a; } }
      if (c.acts.some(a => a.kind === 'steer')) nx.push(q); else if (c.act.kind === 'def') nx.push(...(via.includes(c) || via.length > 8 ? [q] : walk(LIN.helperCases(PLAN, c.act.line), [q], [...via, c]))); else if (caseAct(c, d, q).act) out.push({box: q, fit: {c, via}}); else nx.push(q); } rest = nx; } } return rest; };
  for (const q of walk(ORDER(PLAN, scope), [r], [])) out.push({box: q, fit: null}); return out; }
function planMove0(c) {
  if (PLAN.cases) { let act = FACT; if (!act) { if (!MAXHP.length) MAXHP = mons(BAT).map(p => p.maxhp); const d = descOf(BAT), hp = mons(BAT).map(p => p.hp), ev = PLAN.events && MCLOG >= 0 ? LIN.stepEvents(BAT.log.slice(MCLOG), mons(BAT)) : [], q = (MCLOG = BAT.log.length, pieces(d, hp.map(h => [h, h]), MCSCOPE, ev)[0]); act = q.act; MCSCOPE = NSCOPE(MCSCOPE, q.c, q.via); if (!act) throw new Error('plan has no rule vs ' + NAMES[d.foe] + ' with ' + NAMES[d.me]); }
    ACT = act; if (DBL) { ACTS = JSON.parse(act.slice(2)); if (ACTS[0] && ACTS[0].trust) ACTS = {trust: PLAN.trusts[ACTS[0].trust.toLowerCase()]}; return null; }
    const tr = /^trust (\S+)/.exec(act); if (tr) return {trust: PLAN.trusts[tr[1].toLowerCase()]};
    const m = /^(move|switch) (.*?)( mega)?$/.exec(act); return m[1] === 'switch' ? {switch: m[2]} : {move: m[2], mega: !!m[3]}; }
  const eq = (a, b) => toID(sname(a)) === toID(sname(b)), mon = n => c.team.find(p => eq(p.species, n)) || (() => { throw new Error('no mon ' + n); })();
  const env = {foe: sname(c.foe.species), me: sname(c.me.species), forced: c.forceSwitch, hp: n => (HPR = true, mon(n).hp), full: n => (HPR = true, mon(n).hp === mon(n).maxhp), dead: n => mon(n).hp <= 0, status: n => mon(n).status,
    get foehp() { HPR = true; return c.foe.hp; }, foestatus: c.foe.status, get first() { return BAT.p1.active[0].activeMoveActions === 0 && BAT.p1.active[0].activeTurns <= 1; }, web: !!BAT.p1.sideConditions.stickyweb, fweb: !!BAT.p2.sideConditions.stickyweb, rocks: !!BAT.p1.sideConditions.stealthrock, spikes: hzOf(BAT, 'spikes'), tspikes: hzOf(BAT, 'toxicspikes')};
  for (const r of PLAN.rules) { RULE = r;
    if (r.vs) { if (!eq(r.vs, c.foe.species)) continue; if (!eq(c.me.species, r.mon) && mon(r.mon).hp <= 0) continue; if (c.forceSwitch && eq(c.me.species, r.mon)) continue; return eq(c.me.species, r.mon) ? {move: r.move} : {switch: mon(r.mon).species}; }
    if (!FN.has(r.when)) FN.set(r.when, new Function('e', 'with (e) { return (' + r.when + '); }')); if (!FN.get(r.when)(env)) continue;
    const m = /^(move|switch) (.*?)( mega)?$/.exec(r.do); if (m[1] === 'move' && c.forceSwitch) continue;
    if (m[1] === 'switch') { const t = mon(m[2]); if (t.hp <= 0 || t.active || eq(c.me.species, t.species)) continue; return {switch: t.species}; }
    return {move: m[2], mega: !!m[3]};
  }
  RULE = null; if (c.forceSwitch) { const t = c.team.find(p => p.hp > 0 && !p.active && !eq(p.species, c.me.species)); if (t) return {switch: t.species}; }
  throw new Error('plan has no rule vs ' + c.foe.species + ' with ' + c.me.species + (c.forceSwitch ? ' (forced)' : ''));
}
// plan mistakes that would otherwise show up as strange results
function checkPlan(mx) {
  const bad = [], warn = [], OWN = line._p1.map(s => (s.npcPartner ? '' : toID(sname(s.species)))), PN = TAG ? NAMES.filter((_, i) => npc(i)) : [], P = [...OWN, ...PN.map(n => toID(sname(n)))], whose = n => (PN.some(q => toID(sname(q)) === toID(sname(n))) ? `${n} is ${LIN.tagOf(line.trainer).partner}'s, not yours` : `${n} is not in the party`), F = line._p2.map(s => toID(sname(s.species))), moves = new Set(line._p1.flatMap(s => s.moves.map(toID)));
  const own = (() => { try { return new Set(fs.readFileSync(PLAN.ownedFile, 'utf8').split('\n').filter(l => !l.startsWith('#')).flatMap(l => [toID(l), toID(l.split(/[\t(:|]/)[0])])); } catch (e) { return null; } })();
  line._p1.forEach(s => { if (s.item && own && !/berry$/i.test(s.item) && !own.has(toID(s.item))) warn.push(`${s.species}: ${s.item} is not in docs/owned_items.txt`); });
  for (const k of PLAN.sacks || []) if (!OWN.includes(toID(sname(k)))) bad.push(`sacks: ${whose(k)}`);
  for (const k of Object.keys(PLAN.start || {})) { const i = OWN.indexOf(toID(sname(k))); if (i >= 0) PLAN.start[k] = String(PLAN.start[k]).replace(/^full(?=:|$)/, mx[i]); }   // full:brn
  for (const [k, v] of Object.entries(PLAN.start || {})) { const ss = LIN.startStatus(k, v); if (ss.err) { bad.push(ss.err); delete PLAN.start[k]; continue; } PLAN.start[k] = ss.v; }   // JSON plans / --set start= skip line.js
  for (const [k, v] of Object.entries(PLAN.start || {})) { const i = OWN.indexOf(toID(sname(k))), h = parseInt(v, 10); if (i < 0) bad.push(`start: ${whose(k)}`); else if (h > mx[i]) bad.push(`start: ${k} ${h} HP, but its max is ${mx[i]}`); else if (!(h > 0)) bad.push(`start: ${k} "${v}" is not an HP value`); }
  // no pre-damage / pre-status in a gym (gym trainers and leaders; user 2026-12-01): every start: entry there must be full HP, no status
  if (!PLAN.live && Object.keys(PLAN.start || {}).length) { const doc = D.docEntryFor(line.trainer), at = PLAN.startLine ? `line ${PLAN.startLine}: ` : '';
    if (doc && /\bGym\b/i.test(doc.location || '')) for (const [k, v] of Object.entries(PLAN.start)) { const i = P.indexOf(toID(sname(k))); if (i < 0) continue; const [h, st] = String(v).split(':');
      if (parseInt(h, 10) < mx[i]) bad.push(at + `start: ${k} ${h} HP: no pre-damage in a gym (${doc.location}); start it full`);
      if (st && !/^none$/i.test(st)) bad.push(at + `start: ${k} :${st}: no pre-status in a gym (${doc.location})`); } }
  // a name that fits none of the foes, or several where one is meant: say the names to use
  const dupOf = n => [...new Set(NAMES.slice(N1).filter((x, j) => x !== SPEC[N1 + j] && LID(x).startsWith(LID(LIN.plainName(n).replace(/\s+(lvl?|level)$/i, '')))))], noFoe = n => `the trainer has no ${n}` + (dupOf(n).length ? ` (${dupOf(n).join(', ')})` : ''), whichFoe = (n, L) => `the trainer has ${L.length} ${n}: say which one (${L.map(i => NAMES[i]).join(', ')})`;
  if (PLAN.cases) { for (const e of PLAN.errors) bad.push(e); for (const sv of PLAN.saves || []) { const at = `line ${sv.line}: `, o = line._p1.find(z => toID(sname(z.species)) === toID(sname(sv.mon))); if (!OWN.includes(toID(sname(sv.mon)))) bad.push(at + `save: ${whose(sv.mon)}`); else if (o && !o.moves.some(z => toID(z) === sv.pp)) bad.push(at + `save: ${sv.mon} does not know ${sv.move}`); for (const f of sv.foes) { const L = foesNamed(f); if (!L.length) bad.push(at + 'save: ' + noFoe(f)); else if (L.length > 1) bad.push(at + 'save: ' + whichFoe(f, L)); } } for (const c of PLAN.cases) { const at = `line ${c.line}: `, P2 = n => n === 'me' || n === 'foe' || P.includes(toID(sname(n))); for (const q of c.our) if (q.n !== 'none' && q.n !== '*' && !P.includes(toID(sname(q.n)))) bad.push(at + `${q.n} is not in the party`); for (const q of c.foes) if (q.n !== 'none' && q.n !== '*' && !foesNamed(q.n).length) bad.push(at + noFoe(q.n)); if (!DBL && (c.our.length > 1 || c.foes.length > 1)) bad.push(at + 'this is a single battle');
      for (const x of [...c.mons, ...c.conds.filter(y => y.n)]) { if (P2(x.n)) continue; const L = foesNamed(x.n); if (!L.length) bad.push(at + (dupOf(x.n).length ? noFoe(x.n) : `${x.n} is not in the party`)); else if (L.length > 1 && (DBL || LIN.nameKey(x.n) !== LIN.nameKey(c.foe) || (x.r && x.r[0] === 0 && x.r[1] === 0))) bad.push(at + whichFoe(x.n, L)); } c.acts.forEach((q, k) => { if (q.to && !OWN.includes(toID(sname(q.to)))) bad.push(at + whose(q.to)); if (q.pivotTo && !OWN.includes(toID(sname(q.pivotTo)))) bad.push(at + whose(q.pivotTo)); const o = line._p1.find(z => c.our[k] && toID(sname(z.species)) === toID(sname(c.our[k].n))); if (q.move && o && !o.moves.some(z => toID(z) === toID(q.move))) bad.push(at + `${c.our[k].n} does not know ${q.move}`); });
      for (const y of c.conds.filter(z => z.ft)) if (!P.includes(toID(sname(y.n)))) bad.push(at + `${y.n} first turn: first turn is about our mons`);
      // doubles: a move at one foe without a target goes at whichever foe stands on the left
      if (DBL && c.foes.length > 1 && c.foes.every(q => q.n !== 'none' && q.r[1] !== 0)) c.acts.forEach((q, k) => { if (q.kind !== 'move' || q.target) return; const mv = BAT.dex.moves.get(q.move); if (['normal', 'any', 'adjacentFoe'].includes(mv.target)) warn.push(`line ${c.line}: ${mv.name} has no target, so it hits the foe on the left; write ${mv.name} > ${c.foes.map(f => f.n).filter(n => n !== '*').join(' or > ') || '<foe>'}`); });
      for (const x of c.conds.filter(y => y.rd)) { const mv = BAT.dex.moves.get(x.rd), any = c.our.some(q => q.n === '*') && !x.on, L = line._p1.filter(z => (x.on ? toID(sname(z.species)) === toID(sname(x.on)) : any || c.our.some(q => toID(sname(q.n)) === toID(sname(z.species))))), K = L.filter(z => z.moves.some(w => toID(w) === x.rd));
        if (!mv.exists) bad.push(at + `"${x.move}" is not a move`); else if (!mv.stallingMove) bad.push(at + `${mv.name} never fails from being used twice, so "ready" does not apply: write "${x.move} left"`); else if (L.length && !K.length) bad.push(at + `${L.map(z => sname(z.species)).join(' and ')} ${any ? 'do' : L.length > 1 ? 'do' : 'does'} not know ${x.move}`);
        else if (!any && K.length > 1) bad.push(at + `both mons know ${x.move}: name one ("${sname(K[0].species)} ${x.move} ready")`); }
      for (const x of c.conds.filter(y => y.foe)) { const one = x.n === 'foe' ? (c.foes[0] || {}).n : x.n, L = one && one !== '*' && one !== 'none' ? foesNamed(one) : null, K = L && L.length ? L.map(i => line._p2[i - N1]) : line._p2;
        if (!K.some(z => z.moves.some(w => toID(w) === x.pp))) { const own = x.n === 'foe' ? (L ? one : null) : x.n; bad.push(at + (own ? `${own} does not know ${x.move}` + (L && L.length === 1 ? ` (it knows ${K[0].moves.join(', ')})` : '') : `nobody on the trainer's side knows ${x.move}`)); } }
      for (const x of c.conds.filter(y => !y.foe && (y.pp || y.spare)).map(y => Object.assign({}, y, {pp: y.pp || y.spare}))) { const W = x.on ? [x.on] : c.our.map(q => q.n).filter(n => n !== 'none'), K = W.map(n => line._p1.find(z => toID(sname(z.species)) === toID(sname(n)))).filter(Boolean); if (DBL && !W.includes('*') && K.length) { if (!K.some(z => z.moves.some(w => toID(w) === x.pp))) bad.push(at + `${W.join(' and ')} ${W.length > 1 ? 'do' : 'does'} not know ${x.move}`); continue; } const o = c.our[0] && c.our[0].n !== '*' && line._p1.find(z => toID(sname(z.species)) === toID(sname(c.our[0].n))); if (o ? !o.moves.some(z => toID(z) === x.pp) : !line._p1.some(z => z.moves.some(w => toID(w) === x.pp))) bad.push(at + (o ? `${c.our[0].n} does not know ${x.move}` : `nobody in the party knows ${x.move}`) + (x.pp && !x.on && line._p2.some(z => z.moves.some(w => toID(w) === x.pp)) ? ` (for the foe's PP write "${x.not ? 'no ' : ''}foe ${x.move}${x.r ? ' ' + (x.r[1] >= 9999 ? x.r[0] + '+' : x.r[0] === x.r[1] ? x.r[0] : x.r.join('-')) : ''} left")` : '')); } } }
  PLAN.rules.forEach((r, n) => { const at = `rule ${n + 1}: `; if (r.vs) { if (!F.includes(toID(sname(r.vs)))) bad.push(at + `the trainer has no ${r.vs}`); if (!P.includes(toID(sname(r.mon)))) bad.push(at + `${r.mon} is not in the party`); if (!moves.has(toID(r.move))) bad.push(at + `nobody in the party knows ${r.move}`); return; }
    const m = /^(move|switch) (.*?)( mega)?$/.exec(r.do || ''); if (!m) return bad.push(at + `"do" must be "move X", "move X mega" or "switch Y", not "${r.do}"`);
    if (m[1] === 'move' && !moves.has(toID(m[2]))) bad.push(at + `nobody in the party knows ${m[2]}`); if (m[1] === 'switch' && !P.includes(toID(sname(m[2])))) bad.push(at + `${m[2]} is not in the party`);
    try { new Function('e', 'with (e) { return (' + r.when + '); }'); } catch (e) { return bad.push(at + `condition does not parse: ${r.when}`); }
    for (const [, v, n2] of r.when.matchAll(/\b(foe|me)\s*[!=]==?\s*['"]([^'"]+)['"]/g)) if (!(v === 'foe' ? F : P).includes(toID(sname(n2)))) bad.push(at + `${v} is never ${n2}`);
    for (const [, n2] of r.when.matchAll(/\b(?:hp|full|dead|status)\(['"]([^'"]+)['"]\)/g)) if (!P.includes(toID(sname(n2)))) bad.push(at + `${n2} is not in the party`); });
  return {bad, warn}; }
class Stop extends Error { constructor() { const k = Error.stackTraceLimit; Error.stackTraceLimit = 0; super(); Error.stackTraceLimit = k; } }   // thrown twice per run: no stack trace
let FIRST = true, ATCALL = null, BAT = null;
const lf = R.locationField; R.locationField = function (b, ...a) { BAT = b; return lf.call(this, b, ...a); };
const line = {trainer: null, party: PLAN.party, startState: {p1: PLAN.start || {}},
  policy(c) { if (!FIRST) throw new Stop(); FIRST = false; if (ATCALL) ATCALL(); Math.random = diceRandom; return planMove(c); }};
// the trainer and both parties are resolved by setPlan (below), so a warm server survives a bad plan at start (INIT_OK)
const monsJS = b => [...b.p1.team.map(s => b.p1.pokemon.find(p => p.set === s)), ...b.p2.team.map(s => b.p2.pokemon.find(p => p.set === s))];
const mons = b => (b.__isFacade ? b.monsByIdx : monsJS(b));   // the engine's facade keeps its mons in this order (team order: checker_run.js prep / setup); callers only read the array
let N1, NAMES, SPEC, DBL = false, TAG = false;   // TAG: a tag battle, doubles with an NPC partner in our second slot (sim2.js TAG_PARTNER)
const npc = i => TAG && i < N1 && !!line._p1[i].npcPartner;   // mon i is the partner's
   // NAMES: one name per mon, all different on a side (LIN.foeNames); SPEC: their species
let LIVE = null; const runStart = () => { const l0 = globalThis.console.log; globalThis.console.log = () => {}; try { return (DBL ? SN.S2 : S).runOne(line, [1, 7, 13, 101]); } finally { globalThis.console.log = l0; } };
// all of what setPlan resolves, kept and put back: the fight player goes through a gauntlet's fights again and again
const planKeep = () => ({PLAN, MODE, CORE, LIVE, TAG, DBL, N1, SPEC, NAMES, line: Object.assign({}, line)});
function planBack(o) { ({PLAN, MODE, CORE, LIVE, TAG, DBL, N1, SPEC, NAMES} = o); for (const k of Object.keys(line)) if (!(k in o.line)) delete line[k]; Object.assign(line, o.line); for (const m of [NIS, CACHE, SWC, OD, AIW, SID, PARSED, RUNM, AIMEMO]) m.clear(); }
let CORE = null; function setPlan(plan, mode) { if (!(plan.party || []).length) throw new Error('party: missing: list your six from the box, e.g. party: Huntail@Oran Berry, Breloom@Oran Berry');   // a file being started has no party yet (was a TypeError in sim.js playerSets, 2026-11-28)
  PLAN = plan; MODE = mode; const ck = JSON.stringify([plan.trainer, plan.party, plan.start, plan.live, plan.box, plan.cases ? 'line' : plan.rules, mode]); if (ck === CORE) return; CORE = ck; try { line.trainer = D.findTrainer(PLAN.trainer); line.trainer = SN.S2.TAG_LEAD[line.trainer] || line.trainer; line.party = PLAN.party; LIVE = null; line.startState = {p1: PLAN.start || {}}; for (const k of ['startOurs', 'startFoe', 'startSides']) delete line[k]; if (PLAN.live) try { LIVE = require('./live').read(PLAN.live); line.startState = {p1: LIVE.start}; if (LIVE.ours) line.startOurs = LIVE.ours; if (LIVE.foe) line.startFoe = LIVE.foe; if (LIVE.sides) line.startSides = LIVE.sides; } catch (e) { (PLAN.errors = PLAN.errors || []).push('live: ' + e.message); }
  line._p1 = (() => { try { return S.playerSets(line.party); } catch (e) {   // an edit: change the box can't take names its line
    const ed = (plan.edits || []).filter(x => e.message.toLowerCase().startsWith(x.mon.toLowerCase())).pop(); if (ed) e.message = `line ${ed.line}: edit: ${e.message}`; throw e; } })(); line._p2 = S.trainerSets(line.trainer); TAG = D.battleType(line.trainer).kind === 'tag'; DBL = TAG || /double/i.test(D.battleType(line.trainer).kind); line._tag = false;
  if (TAG && line._p1.length > 3) throw new Error(`party: ${PLAN.trainer} is a tag battle: you bring at most 3 mons (${(LIN.tagOf(line.trainer) || {}).partner || 'the partner'} brings the rest)`);
  if (DBL && !TAG && line._p1.length < 2) throw new Error(`party: ${PLAN.trainer} is a double battle: list at least two mons (the first two lead)`);   /* a file being started (dez-luke.line, 2026-12-23: a TypeError about forceSwitchFlag) */ line._isT1 = null; line._p2order = null; if (DBL) { const ss = SN.S2.prepare(Object.assign(line, {split: PLAN.split})); } { const O = line._p2order || line._p2; LIN.foeNames(O).forEach((n, i) => { if (n !== O[i].species) O[i].name = n; }); }   /* the battle's own name for the mon: its log lines say which one */ N1 = line._p1.length; SPEC = [...line._p1, ...line._p2].map(s => s.species); if (TAG) line._p1.forEach(s => { if (s.npcPartner && line._p1.some(o => !o.npcPartner && LIN.id(sname(o.species)) === LIN.id(sname(s.species)))) s.name = s.handle; else if (s.npcPartner) s.handle = s.species; });   /* the partner's mon goes by its species, or, when we brought the same one, by "Chelle-Rhyperior" */
  NAMES = SPEC.map((s, i) => (i < N1 ? (line._p1[i].npcPartner ? line._p1[i].handle : s) : line._p2[i - N1].name || s)); NIS.clear(); CAND = new WeakMap(); CACHE.clear(); SWC.clear(); OD.clear(); AIW.clear(); SID.clear(); PARSED.clear(); RUNM.clear(); AIMEMO.clear(); } catch (e) { CORE = null; throw e; } }
// a Map that, while .log is an array, logs each key it gains (the warm server saves only those); touch() moves a key to the end without
// logging it. A value set again under a key it has is the same value: every cache here is keyed by what its value is computed from.
class LogMap extends Map { constructor() { super(); this.log = null; } set(k, v) { if (this.log !== null && !super.has(k)) this.log.push(k); return super.set(k, v); } touch(k, v) { super.delete(k); return super.set(k, v); } }
let seed = 12345; const SWC = new Map(), OD = new LogMap(), AIW = new Map(), CACHE = new Map(), SID = new Map(), PARSED = new Map(), RUNM = new Map(), AIMEMO = new Map();
// the AI's answers shared by every thread of a check through shared memory (aishare.js; the pool's makePool creates it): see model() / memoAI
const AISH = require('./aishare'), NOSHARE = process.env.L10X_NOSHARE === '1'; let SHM = null, SHT = WORKER && WT.workerData && WT.workerData.aish ? AISH.attach(WT.workerData.aish) : null;
// a shared AI answer goes to the map its key belongs to: content keys (aimemo.js, first char \u0001) are kept apart from CACHE, so they never push
// CACHE past its bound (a cleared CACHE costs a warm server every AI answer it had)
const putAI = (k, v) => { const m = k.charCodeAt(0) === 1 ? AIMEMO : CACHE; if (!m.has(k)) m.set(k, v); };
// A warm server starts with the plan of the client that spawned it. A bad plan (a party mon not in the box...) must not kill it before it listens,
// or the client waits 40 s and prints "server did not start" (2026-11-27); the request reports it as a PLAN ERROR instead.
let INIT_OK = true; try { setPlan(PLAN, MODE); } catch (e) { if (!SERVE) throw e; INIT_OK = false; }

if (MC && !WORKER) {   // Monte Carlo on the unmodified sim, same plan
  const SD = +arg('seed', 0); line.policy = planMove;
  let w = 0; const d = {}, lo = {}; for (let i = 0; i < MC; i++) { let r = {}; MCSCOPE = []; MCLOG = -1; try { r = (DBL ? SN.S2 : S).runOne(line, [SD + i + 1, 7, 13, 101]); } catch (e) { if (!(e instanceof Stop) && !/plan has no rule/.test(e.message)) throw e; } if (r.win) w++; mons(BAT).slice(0, N1).forEach((p, j) => { if (p.hp <= 0) d[NAMES[j]] = (d[NAMES[j]] || 0) + 1; lo[NAMES[j]] = Math.min(lo[NAMES[j]] === undefined ? 999 : lo[NAMES[j]], p.hp); }); }
  console.log(JSON.stringify({mc: MC, wins: w, deaths: d, minEndHP: lo})); process.exit(0);
}

// ---------- event lookup shortcut: skip callback names that no loaded effect defines (identical results; --slow-events disables) ----------
// sim/fastev.js: runEvent skips the handler search when no effect in the battle has a callback for the event (~99% of events).
// snap.js restoreFast: each run copies a per-snapshot template instead of deserializing (--slow-restore: the old restore).
const FASTRS = !process.argv.includes('--slow-restore'); if (!process.argv.includes('--slow-events')) require(ROOT + '/sim/fastev').install(Battle, require(ROOT + '/node_modules/@pkmn/sim').Pokemon);
if (!process.argv.includes('--slow-events')) { let DEF = null; const fp = Battle.prototype.findPokemonEventHandlers;
  const keysOf = o => { const out = []; for (; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) for (const k of Object.getOwnPropertyNames(o)) if (k.startsWith('on')) out.push(k); return out; };
  let KNOWN = new Set();
  const scan = b => { const set = new Set(), add = o => keysOf(o).forEach(k => set.add(k));
    for (const id of Object.keys(b.dex.data.Conditions)) add(b.dex.conditions.get(id));
    for (const id of Object.keys(b.dex.data.Moves)) { const m = b.dex.moves.get(id); add(m); if (m.condition) add(m.condition); }
    // abilities and items also live in volatiles under their own condition: those conditions are scanned when the ability or item first shows up
    for (const t of ['abilities', 'items']) for (const id of Object.keys(b.dex.data[t === 'abilities' ? 'Abilities' : 'Items'])) { const c = b.dex[t].get(id).condition; if (c) add(c); }
    return set; };
  const learn = (b, p) => { for (const o of [p.getAbility(), p.getItem(), p.baseSpecies, p.species]) { const k = o.effectType + o.id; if (KNOWN.has(k)) continue; KNOWN.add(k); keysOf(o).forEach(x => DEF.add(x)); } for (const v of Object.keys(p.volatiles)) if (!KNOWN.has('v' + v)) { KNOWN.add('v' + v); keysOf(b.dex.conditions.getByID(v)).forEach(x => DEF.add(x)); } if (DEF.has('onStart')) DEF.add('onSwitchIn'); };
  Battle.prototype.findPokemonEventHandlers = function (p, cb, key) { if (!DEF) DEF = scan(this); if (p.__pvA !== p.ability || p.__pvI !== p.item || p.__pvS !== p.species.id) { learn(this, p); Object.defineProperties(p, {__pvA: {value: p.ability, writable: true, configurable: true}, __pvI: {value: p.item, writable: true, configurable: true}, __pvS: {value: p.species.id, writable: true, configurable: true}}); }
    if (!key && !DEF.has(cb)) { for (const v in p.volatiles) if (!KNOWN.has('v' + v)) { learn(this, p); break; } if (!DEF.has(cb)) return []; } return fp.call(this, p, cb, key); }; }

const LOCK = require('./lock'); let DYING = 0; const JOBS = LOCK.jobs(), MEMCAP = +process.env.RNB_PROVE_MEMCAP || LOCK.memCap(JOBS);   // server pool size: cores / lock slots (was a fixed 4); RNB_PROVE_MEMCAP: tests (the memory guard's path)
// ---------- sampled mode (sample.js): real fights on the unmodified sim, none of the machinery below ----------
if (process.argv.includes('--sample')) {
  const STG = new Set(['normal', 'any', 'adjacentFoe', 'randomNormal']);
  const api = require('./sample')({S, SN, R, PRNG, mons, line, LID, sname, WORKER, file: __filename, HORIZON, JOBS: +arg('jobs', 4), STRIP: !process.argv.includes('--keep-log'), descOf, pieces, sitOf, checkPlan, setPlan: (p, m) => setPlan(p, m), runStart: () => runStart(), get LIVE() { return LIVE; }, setBAT: b => { BAT = b; }, setTURN: t => { TURN = t; }, setMAXHP: m => { MAXHP = m; },
    get BAT() { return BAT; }, get PLAN() { return PLAN; }, get NAMES() { return NAMES; }, get N1() { return N1; }, nameIs: (n, i) => nameIs(n, i), get DBL() { return DBL; }, npc: i => npc(i), get TAG() { return TAG; }, isSack: n => (PLAN.sacks || []).some(x => toID(sname(x)) === toID(sname(n))),
    actOf: (act, b) => { BAT = b; FACT = act; try { return planMove({}); } finally { FACT = null; } }, ruleOf: c => planMove(c), pairKey: d => [(d.mes || [d.me]).slice().sort().join(), (d.foes || [d.foe]).slice().sort().join()].join('|'),
    moveTarget: m => { const t = BAT.dex.moves.get(m).target; return STG.has(t) ? 'one' : t; }, fixT: (a, d) => { if (!a || !a.target) return a; const j = d.foes.findIndex(i => i >= 0 && NAMES[i] === a.target); return Object.assign({}, a, {target: j}); }});
  if (WORKER) return; const num = o => o.n || 600; if (SERVE) { LOCK.nice(); LOCK.register(); } else { LOCK.take(); LOCK.nice(); }
  if (SERVE) { let busy = Promise.resolve(), idle; const arm = () => { clearTimeout(idle); idle = setTimeout(() => process.exit(0), 18e5); }; arm();
    const READ0 = Object.keys(require.cache).map(f => [f, fs.statSync(f).mtimeMs]);
    require('net').createServer(c => { let d = ''; c.on('error', () => {}); c.on('data', x => { d += x; if (!d.endsWith('\n')) return; const q = JSON.parse(d); arm(); if (DYING || READ0.some(([f, m]) => fs.statSync(f).mtimeMs !== m)) { c.done = 1; c.end('RESTART\n'); setTimeout(() => process.exit(0), 20); return; }
      busy = busy.then(async () => { if (c.gone) return; const w = y => c.write(y + '\n'); try { setOpts(q.opts); try { setPlan(q.plan, 'model'); } catch (e) { w('PLAN ERROR ' + e.message); return; } q.opts.n = num(q.opts); await (q.opts.try ? api.tryAll(w, q.opts) : api.check(w, q.opts)); } catch (e) { api.kill(); w('ERROR ' + e.stack); } }).then(() => { c.done = 1; c.end('\u0004'); if (process.memoryUsage().rss > MEMCAP) { DYING = 1; setTimeout(() => process.exit(0), 300); } }); }); c.on('close', () => { if (!c.done && d) c.gone = 1; }); }).listen(process.argv[3]); return; }   // a client that hangs up: skipped if queued, the server stays warm
  const o = {n: +arg('n', 600), json: JSONOUT, v: V, ways: process.argv.includes('--ways'), try: process.argv.includes('--try') ? arg('try', 'top') : undefined}; (o.try ? api.tryAll(console.log, o) : api.check(console.log, o)).then(() => process.exit(0), e => { console.error(e); process.exit(1); }); return; }

// enumeration runs: a .line plan's policy never reads makeCtx's context, so drive() skips building it (sim.js ctxTouch keeps its effect)
line.lazyCtx = mk => { if (!FIRST) throw new Stop(); FIRST = false; if (ATCALL) ATCALL(); Math.random = diceRandom; return planMove(PLAN.cases ? null : mk()); };
// ---------- choice tape ----------
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; }; let RND = false;
const pickRoll = () => { const x = rnd(); return x < 0.35 ? 0 : x < 0.7 ? 15 : Math.floor(rnd() * 16); };   // extremes first
const pickW = w => { const ok = w.map((x, i) => [x, i]).filter(x => x[0] > 0); return ok[Math.floor(rnd() * ok.length)][1]; };
// roll range on the tape: -1 = 0..15, -(2 + 16 lo + hi) = lo..hi, a value >= 0 = itself; a wide roll (a multi-hit move's total, deferHit: up
// to 4096 weighted values) -(WIDE + 4096 lo + hi). rw(c): the odds of record c's range (16 even rolls, or the sum of its weights c.w)
const WIDE = 300, rlo = t => (t >= 0 ? t : t === -1 ? 0 : t <= -WIDE ? (-t - WIDE) >> 12 : (-t - 2) >> 4), rhi = t => (t >= 0 ? t : t === -1 ? 15 : t <= -WIDE ? (-t - WIDE) & 4095 : (-t - 2) & 15);
const rng = (lo, hi, wide) => (lo === hi ? lo : wide ? -(WIDE + 4096 * lo + hi) : -(2 + 16 * lo + hi)), rwT = (c, t) => { const lo = rlo(t), hi = rhi(t); if (!c.w) return (hi - lo + 1) / 16; let s = 0; for (let i = lo; i <= hi; i++) s += c.w[i]; return s; }, rw = c => rwT(c, c.t);
const rndIn = t => { const x = rnd(), l = rlo(t), h = rhi(t); return x < 0.35 ? l : x < 0.7 ? h : l + Math.floor(rnd() * (h - l + 1)); };
let TAPE = [], POS = 0, REC = [], ROLLV = new Map(), ROLLING = false;
let ACTED = new Set(); let PROBE = -1, PROBED = null;
let DIVOK = false;   // inside pop(): a replay whose tape no longer fits this HP point (a taped value past the options of the call there) ends as DIVERGED instead of throwing
let SENDIN = false; const odKey = (k, hv) => k + '|' + hv.join();
function choose(n, w, kind, label, mv) {
  if (POS === PROBE) { if (SENDIN && w && MODE === 'model') OD.set(odKey(sha(SKNOW || skey(BAT), R.movedFirstLast(BAT), n, SKX), mons(BAT).map(p => p.hp)), w.slice()); PROBED = kind === 'ai' && w ? w.slice() : null; PAT = kind + n; throw new Stop(); }
  const t = POS < TAPE.length ? (TAPE[POS] < 0 && RND ? rndIn(TAPE[POS]) : TAPE[POS]) : RND ? (kind === 'roll' ? (w ? rlo(rndIn(rng(0, n - 1, true))) : pickRoll()) : w ? pickW(w) : Math.floor(rnd() * n)) : (kind === 'roll' && !EXACT ? (w ? rng(0, n - 1, true) : -1) : kind === 'ai' && w && MODE === 'model' && !EXACT ? w.indexOf(Math.max(...w)) : 0);
  const v = t < 0 ? (ROLLV.has(POS) ? ROLLV.get(POS) : rlo(t)) : t; if (v >= n) throw new Error('tape index out of range');
  let at = null; if (SENDIN && w && MODE === 'model') { const hv = mons(BAT).map(p => p.hp); at = {k: sha(SKNOW || skey(BAT), R.movedFirstLast(BAT), n, SKX), hp: hv}; if (OD.size > 50000) OD.clear(); OD.set(odKey(at.k, hv), w.slice()); }
  REC.push({at, mv, n, w, kind, t, v, label: label ? label(v) : ''}); POS++; return v;
}
const dieName = m => (m ? m.name : BAT && BAT.effect && BAT.effect.name) || (BAT && BAT.event && BAT.event.id) || 'chance';
const chanceLabel = (m, num, den, v) => (BAT && BAT.effect && BAT.effect.id === 'focusband' ? (v ? '' : 'Focus Band holds') : den === 100 ? (v ? dieName(m) + ' misses' : '') : m && num === 1 && (den === 16 || den === 24 || den === 8 || (den === 2 && m.critRatio > 2)) ? (v ? '' : dieName(m) + ' crit') : v ? '' : dieName(m) + ' ' + num + '/' + den);
let LASTB = 0; const rz = Battle.prototype.randomizer; Battle.prototype.randomizer = function (b) { LASTB = b; ROLLING = true; try { return rz.call(this, b); } finally { ROLLING = false; } };
PRNG.prototype.random = function (from, to) {
  if (from === undefined) throw new Error('real-valued random()');
  from = Math.floor(from); if (to) to = Math.floor(to);
  if (FORCEV !== null) { if (ROLLING && from === 16) { ROLLING = false; return FORCEV; } ev({stop: 'dice'}); return 0; }
  if (ROLLING && from === 16 && !to) { ROLLING = false; return choose(16, null, 'roll', v => 'roll ' + v); }
  const m = BAT && BAT.activeMove;
  if (!to && from === 100 && BAT && BAT.effect && BAT.effect.id === 'effectspore') return [0, 11, 21, 50][choose(4, [0.11, 0.10, 0.09, 0.70], 'sec', v => ['Effect Spore sleep', 'Effect Spore paralysis', 'Effect Spore poison', ''][v])];   // abilities.js effectspore thresholds
  if (!to && from === 100 && !(m && ((m.secondaries || []).length || m.self))) throw new Error('unmodelled die: random(100) in ' + ((BAT && BAT.effect && BAT.effect.id) || '?') + ' / ' + (m && m.id));   // never a silent default
  // King's Rock / Razor Fang / Stench (tagged by rnbmod): their own roll, beside the move's own secondaries
  const ownRoll = s => (s.__rnbKR ? 'kingsrock' : s.__rnbStench ? 'stench' : null), rk = (BAT && BAT.__rnbRollKind) || null;
  if (!to && from === 100 && m && m.__dfs) { if (!m.lastHit) return 99;   // a deferred multi-hit's flinch: one die on the last hit, "any of the hits flinched" (deferHit)
    const c = m.secondaries[0].chance, p = 1 - (1 - c / 100) ** m.hit; return choose(2, [p, 1 - p], 'sec', v => (v ? '' : `${m.name} flinch`)) ? 99 : 0; }
  if (!to && from === 100) { const ch = new Set(); if (m) { for (const s of m.secondaries || []) if (s.chance !== undefined && ownRoll(s) === rk) ch.add(s.chance); if (!rk && m.self && m.self.chance !== undefined) ch.add(m.self.chance); }
    const cs = [...ch].filter(c => c > 0 && c < 100); if (!cs.length) return 0; if (cs.length > 1) throw new Error('several secondary chances');
    return choose(2, [cs[0] / 100, 1 - cs[0] / 100], 'sec', v => (v ? '' : `${m.name} secondary ${cs[0]}%`)) ? 99 : 0; }
  const n = to ? to - from : from; return (to ? from : 0) + choose(n, null, 'die', v => `die ${v}/${n}`);
};
// a sample with repeated items is one die per distinct item, weighted by its count: a multi-hit move's hit count, battle.sample of 7x2, 7x3, 3x4,
// 3x5 (prng.random(20)), is 4 weighted branches, not 20 (each of the 7 "2 hits" ran the same battle again). Same odds; engine: moves.cpp, checker_run.js
let MHK = 0;   // the last sampled hit count
const sample0 = PRNG.prototype.sample; PRNG.prototype.sample = function (items) {
  if (FORCEV !== null || !items.length || items.some(x => x === null || typeof x === 'object')) return sample0.call(this, items);
  const vals = [...new Set(items)]; if (vals.length === items.length) return sample0.call(this, items);
  const w = vals.map(v => items.reduce((a, x) => a + (x === v ? 1 : 0), 0) / items.length); return MHK = vals[choose(vals.length, w, 'die', v => `die ${vals[v]} (of ${vals.join('/')})`)]; };
// the crits of a deferred multi-hit (deferHit): every hit has the same odds and the same damage, so only their number counts. It is drawn as
// "the first n hits crit": hit h crits with P(N >= h | N >= h - 1), and after the first hit without one there is no die left (k + 1 outcomes, not 2^k)
let CRITD = null, DEFER_OK = null;
// a crit against Shell / Battle / Magma Armor is no crit (the raw ability: rnbmod R7 S301), so there is no die for it. Engine: moves.cpp getDamage
const NOCRIT = new Set(process.env.RNB_ARMOR_NGAS_SHOWDOWN ? [] : ['shellarmor', 'battlearmor', 'magmaarmor']); let ARMOR = false; global.__rnbLateBand = true;   // (rnbmod's Focus Band)
{ const P = require(ROOT + '/node_modules/@pkmn/sim/build/cjs/sim/battle-actions').BattleActions.prototype, g0 = P.getDamage;
  P.getDamage = function (pk, tg, mv, ...a) { if (FORCEV === null && mv && mv.willCrit === undefined && tg && NOCRIT.has(tg.ability)) { ARMOR = true; try { return g0.call(this, pk, tg, mv, ...a); } finally { ARMOR = false; } }
    if (FORCEV !== null || !mv || !mv.multihit || !(mv.hit >= 1)) return g0.call(this, pk, tg, mv, ...a); CRITD = {b: this.battle, pk, tg, mv}; try { return g0.call(this, pk, tg, mv, ...a); } finally { CRITD = null; } }; }
function critTail(k, num, den) { const t = [], C = [1]; for (let j = 1; j <= k; j++) C[j] = C[j - 1] * (k - j + 1) / j; let s = 0; for (let j = k; j >= 0; j--) { s += C[j] * num ** j * (den - num) ** (k - j); t[j] = s; } return t; }   // t[j] / den^k = P(at least j of k crit)
function critDie(c, num, den) {   // -> true / false, or null: an ordinary die
  const {b, pk, tg, mv} = c; if (mv.hit === 1) { const mh = mv.multihit, k = typeof mh === 'number' ? mh : mh[0] === 2 && mh[1] === 5 && !pk.hasItem('loadeddice') ? MHK : 0;
    mv.__dfc = k > 1 && k <= 5 && !mv.lastHit && !FULLHP.has(tg.ability) && !pk.volatiles.gem && !curesMid(pk) && !curesMid(tg) && DEFER_OK(b, pk, tg, mv) ? {tg, on: true, t: critTail(k, num, den)} : null; }
  const st = mv.__dfc; if (!st || st.tg !== tg) return null; if (!st.on) return false;
  const p = st.t[mv.hit] / st.t[mv.hit - 1]; return st.on = choose(2, [p, 1 - p], 'chance', v => (v ? '' : mv.name + ' crit')) === 0; }
const FULLHP = new Set(['multiscale', 'shadowshield', 'terashell']);   // the first hit's damage differs from the others'
// (and a gem: R&B boosts only the first hit, rnbmod ROM-DIFF C13; it is already used up at the first getDamage, so its 'gem' volatile is the test)
// (and a status its holder's berry has not cured yet: a Flare Blitz burn waits for the next move's hits (rnbmod __rnbHoldBerry), so Rawst Salamence's
// first Dual Wingbeat hit is halved and the second is not. Each hit then draws its own crit; the rolls are still one die, from each hit's own table)
const CUREB = new Set(['lumberry', 'cheriberry', 'chestoberry', 'pechaberry', 'rawstberry', 'aspearberry']), curesMid = p => !!p.status && CUREB.has(p.item);
PRNG.prototype.randomChance = function (num, den) { if (FORCEV !== null) { ev({stop: 'dice'}); return false; } if (ARMOR && num === 1) { ARMOR = false; return false; } const cd = CRITD; CRITD = null; if (cd && num > 0 && num < den) { const r = critDie(cd, num, den); if (r !== null) return r; } if (num <= 0) return false; if (num >= den) return true; const p = num / den, m = BAT && BAT.activeMove;
  // the band's die is there only when the hit kills (__rnbLateBand), so it can be missing at another HP or roll of the same path: no bounds for this
  // path, its corners are run (Overheat's top roll 202 kills Aggron at 200-202, not at 203: "203, Stone Edge hits" was lost, mho2 2026-12-25)
  if (BAT && BAT.effect && BAT.effect.id === 'focusband') ev({stop: 'dice'});
  return choose(2, [p, 1 - p], 'chance', v => `${chanceLabel(m, num, den, v)}`) === 0; };
line.trustDice = {chance: (p, label) => choose(2, [p, 1 - p], 'chance', v => (v ? '' : label)) === 0, die: (n, label) => choose(n, null, 'die', label)};   // trust.js (a trust block's risk and HP point)
function diceRandom() { if (global.__rnbPick) return 0.5;   /* sim.js / sim2.js pick() calls Math.random itself: it is always the caller */ return choose(2, [0.5, 0.5], 'coin', v => 'AI coin ' + v) ? 0.75 : 0.25; }

// ---------- AI: an adversarial (any) or model-weighted choice ----------
const fixed = f => { const k = Math.random; Math.random = S.mulberry32(12345); try { return f(); } finally { Math.random = k; } };
const sm = AI.scoreMoves, swi = AI.switchIn; let CKEY = '';
// the AI's exact scoring in C++ (engine/js/ainative.js; on with RNB_ENGINE, RNB_ENGINE_AI=0 = off): asked first on every exact compute below,
// it answers what the JS AI would (the fields kept here), or null and the JS AI runs
const NAI = UNIAI ? null : (() => { try { return require(path.join(ROOT, '..', 'engine', 'js', 'ainative.js')).init({AI, scoreMoves: sm, switchIn: swi, scoreMovesDoubles: AI.scoreMovesDoubles, fixed}); } catch (e) { return null; } })();
// the AI's answers keyed by its inputs too (aimemo.js): a miss of the snapshot+HP+dice key below often hands the AI views it has scored before
const AIMS = {get: k => { let v = AIMEMO.get(k); if (v === undefined && SHT) { v = SHT.get(k); if (v !== undefined) AIMEMO.set(k, v); } return v; }, set: (k, v) => AIMEMO.set(k, v)};   // this thread's answers, then the shared table
const AIM = require('./aimemo'), memoAI = (tag, args, f) => { if (AIMEMO.size > 40000) AIMEMO.clear(); return AIM.memo(AIMS, tag, args, f, aiFields, (k, v) => { if (SHT && SHT.put(k, v)) return; if (WORKER) FRESH.push([k, v]); }); };
const hpk = () => { const ms = mons(BAT), p1 = BAT.p1; let s = ''; for (let i = 0; i < ms.length; i++) { const p = ms[i]; s += (i ? ',' : '') + (!DBL && p.side === p1 && !p.isActive ? (p.hp > 0 ? 'L' : 'D') : p.hp); } s += '|'; for (const r of REC) s += r.v; return s; };   // our benched mons: alive or fainted only (the AI reads them only as counts)
// AI answers are shared between workers (a pure function of a key built on the snapshot's content id, so any worker may use another's).
// Cached and shared as the fields the checker reads (probs, detail, probsByIndex; data only: the AI's result also holds closures).
const FRESH = []; let GKEY = false;
const dataOnly = x => (typeof x === 'function' ? undefined : x === null || typeof x !== 'object' ? x : Array.isArray(x) ? x.map(dataOnly) : Object.fromEntries(Object.entries(x).filter(e => typeof e[1] !== 'function').map(([k, v]) => [k, dataOnly(v)])));
const aiFields = r => { const o = {}; if (r.probs !== undefined) o.probs = r.probs; if (r.detail !== undefined) o.detail = dataOnly(r.detail); if (r.probsByIndex !== undefined) o.probsByIndex = r.probsByIndex; return o; };
function model(tag, f) { const k = CKEY + tag + hpk(); let v = CACHE.get(k); if (v === undefined && SHT && GKEY) { v = SHT.get(k); if (v !== undefined) CACHE.set(k, v); }
  if (v === undefined) {
    // the AI's turn-start pick (no choice yet in this run): an answer kept for this snapshot whose HP box holds the actives' HP (ainative.js turnGet)
    const tk = tag === 'M' && REC.length === 0 && NAI && NAI.TURNBOX ? turnKey() : null;
    if (tk) { v = NAI.turnGet(tk.k, tk.ha, tk.hp); if (v !== undefined && NAI.BOXVERIFY) NAI.turnVerify(tk.k, tk.ha, tk.hp, v, () => aiFields(fixed(f))); }
    if (v === undefined) { if (tk) NAI.takeBox(); v = aiFields(fixed(f)); if (tk) NAI.turnPut(tk.k, NAI.takeBox(), tk.ha, v); }
    CACHE.set(k, v); if (GKEY && !(SHT && SHT.put(k, v)) && WORKER) FRESH.push([k, v]); } return v; }
// the turn-start key without the HPs (the snapshot; which mons are the actives, alive or fainted) and the actives' HP (model(), modelPeek, boxTurn)
function turnKey() { const a = BAT.p2.active[0], p = BAT.p1.active[0]; if (!a || !p) return null; let s = CKEY + 'M#';
  for (const m of mons(BAT)) s += m === a ? 'a' : m === p ? 'p' : m && m.hp > 0 ? 'L' : 'D'; return {k: s, ha: a.hp, hp: p.hp}; }
let SKNOW = null;   // skey(BAT) of the switch-in decision being made (sendIn and choose ask for it; the battle does not change in between)
function sendIn(f) { if (process.argv.includes('--no-odds-table')) return model('S', f); const k = sha(SKNOW || skey(BAT), R.movedFirstLast(BAT), mons(BAT).map(p => p.hp).join(), SKX); if (!SWC.has(k)) { if (SWC.size > 20000) SWC.clear(); SWC.set(k, fixed(f)); } return SWC.get(k); }
let HS = null, HSU = false; const low = r => Object.assign({}, r, {detail: (r.detail || []).map(d => d.scoreRange ? Object.assign({}, d, {scoreRange: [d.scoreRange[0], d.scoreRange[0]]}) : d)});   // lowest score per move: a superset of 'all moves <= 95'
// sim.js hands the AI's calc views over as builders (AI.scoreMovesLazy): a cached answer needs none of them built (they are pure)
AI.scoreMoves = function (a, p, st) { return AI.scoreMovesLazy.call(this, () => a, () => p, st); };
// derived once per cached answer (answers are never changed after they are cached, and the callers only read what this hands back): the lowest
// score view, the sorted labels, their weights, the choice's label text and the one-pick answers
const DERIV = new WeakMap();
function derived(r, model) { let d = DERIV.get(r); if (d) return d;
  const res = model ? low(r) : r, keys = Object.keys(res.probs).sort();
  const lab = new Array(keys.length);
  d = {res, keys, w: model ? keys.map(k => res.probs[k]) : null, label: v => lab[v] !== undefined ? lab[v] : (lab[v] = `AI ${keys[v]}${model ? ' ' + (100 * res.probs[keys[v]]).toFixed(1) + '%' : ''}`), out: new Array(keys.length)};
  DERIV.set(r, d); return d; }
// src (sim.js aiMoveChoice: {me, foe, battle, req}): the mons the views are built from (the native AI may pack them straight from these)
AI.scoreMovesLazy = function (ga, gp, st, src) {
  if (!st || st.trials !== 1) return sm.call(this, ga(), gp(), st);
  // any mode: only the labels matter (cached per snapshot); scores are computed lazily, only if the hard-switch gates are open
  // exact odds (ai.js state.exact: every outcome of the AI's random draws, weighted), so 'H' (the hard-switch scores) is the same scoring as 'M'
  const exactM = () => model('M', () => { const nat = NAI && NAI.scoreMovesB(ga, gp, st, src); if (nat) return nat;
    const a = ga(), p = gp(), s2 = Object.assign({}, st, {trials: TRIALS, exact: true}), J = () => memoAI('M', [a, p, s2], () => sm.call(AI, a, p, s2)); return NAI ? NAI.js('M', J) : J(); });
  HS = () => (HSU = true, derived(exactM(), true).res);
  let r0; if (MODE === 'model') r0 = exactM();
  else { const k = CKEY + 'L'; if (!CACHE.has(k)) CACHE.set(k, {probs: fixed(() => sm.call(AI, ga(), gp(), st)).probs}); r0 = CACHE.get(k); }
  const d = derived(r0, MODE === 'model'), i = choose(d.keys.length, d.w, 'ai', d.label, {by: mons(BAT).indexOf(BAT.p2.active[0]), m: d.keys});
  return d.out[i] || (d.out[i] = Object.assign({}, d.res, {probs: {[d.keys[i]]: 1}}));
};
const smd = AI.scoreMovesDoubles, ALLYM = new Set(['fling', 'shadowsneak', 'aquajet', 'iceshard', 'psychup']), SELFT = new Set(['self', 'allySide', 'all', 'adjacentAlly', 'adjacentAllyOrSelf', 'allies', 'foeSide', 'allyTeam']);
AI.scoreMovesDoubles = function (a, partner, targets, st) {
  if (!st || st.trials !== 1) return smd.call(this, a, partner, targets, st);
  const opts = new Map(); for (const m of a.moves) { const info = D.moveInfo(m.name), un = info && (SELFT.has(info.target) || info.isSpread); if (un) opts.set(m.name, {move: m.name, target: null}); else targets.forEach((t, i) => { if (t && t.curHP() > 0) opts.set(m.name + ' -> ' + ((t.meta && t.meta.handle) || t.name), {move: m.name, target: i}); }); if (partner && ALLYM.has(toID(m.name))) opts.set(m.name + ' -> ally', {move: m.name, target: 'ally'}); }
  let res = null; if (MODE === 'model') { res = model('D' + a.name, () => { const nat = NAI && NAI.scoreDoubles(a, partner, targets, st); if (nat) return nat;
    const s2 = Object.assign({}, st, {trials: TRIALS, exact: true}), J = () => memoAI('D', [a, partner, targets, s2], () => smd.call(AI, a, partner, targets, s2)); return NAI ? NAI.js('D', J) : J(); }); for (const k of Object.keys(res.probs)) if (!opts.has(k)) { const m = k.split(' -> '), q = targets.findIndex(t => t && ((t.meta && t.meta.handle) || t.name) === m[1]); opts.set(k, {move: m[0], target: m[1] === 'ally' ? 'ally' : q >= 0 ? q : null}); } }
  const keys = [...opts.keys()].sort(), w = res ? keys.map(k => res.probs[k] || 0) : null, i = choose(keys.length, w, 'ai', v => `AI ${a.name} ${keys[v]}${w ? ' ' + (100 * w[v]).toFixed(1) + '%' : ''}`, {by: mons(BAT).indexOf(BAT.p2.active[(st.dbl && st.dbl.aiSlot) || 0]), m: keys.map(k => opts.get(k).move)});
  return {probs: {[keys[i]]: 1}, detail: [], notes: [], pick: Object.assign({key: keys[i], score: 0}, opts.get(keys[i]))};
};
// sim.js hands over the candidates' and our mon's calc names plus builders for the views (AI.switchInLazy): a cached answer builds none
let SKX = ''; AI.switchIn = function (c, p, o = {}) { return AI.switchInLazy.call(this, c.map(x => x.name), p && p.name, () => c, () => p, o); };
// src (sim.js aiSwitchChoice: {cands, foe, battle}): the mons the views are built from (the native AI may pack them straight from these)
AI.switchInLazy = function (names, pname, gc, gp, o = {}, src) { SKX = [names, pname, FACT || ACT].join();
  if (o.trials !== 1) return swi.call(this, gc(), gp(), o);
  if (names.length === 1 && !DBL) return {probsByIndex: [1]};   // one candidate: sim.js sends it whatever the odds (it reads only probsByIndex)
  if (names.length <= 1) return fixed(() => swi.call(AI, gc(), gp(), o));
  SKNOW = MODE === 'model' && !process.argv.includes('--no-odds-table') ? skey(BAT) : null;
  try { const res = MODE === 'model' ? sendIn(() => { const nat = NAI && NAI.switchInB(gc, gp, o, src); if (nat) return nat;
    const c = gc(), p = gp(), o2 = Object.assign({}, o, {trials: TRIALS, exact: true}), J = () => memoAI('S', [c, p, o2], () => swi.call(AI, c, p, o2)); return NAI ? NAI.js('S', J) : J(); }) : fixed(() => swi.call(AI, gc(), gp(), o));
  SENDIN = true; let i; try { i = choose(names.length, MODE === 'model' ? res.probsByIndex : null, 'ai', v => 'AI sends ' + ((src && src.cands && src.cands[v] && src.cands[v].p.set && src.cands[v].p.set.name) || names[v] || v)); } finally { SENDIN = false; }
  return Object.assign({}, res, {probsByIndex: names.map((_, j) => (j === i ? 1 : 0))}); } finally { SKNOW = null; }
};
// the switch pickers' exact target odds: pick() = one AI choice among the targets with a chance (-1 = no eligible switch-in, ROM 6)
const hsPick = (g, bench) => Object.assign({}, g, {pick() { const outs = [], w = []; if (g.distNone > 0) { outs.push(-1); w.push(g.distNone); } (g.dist || []).forEach((p, i) => { if (p > 0) { outs.push(i); w.push(p); } });
  if (outs.length <= 1) return outs.length ? outs[0] : -1;
  return outs[choose(outs.length, MODE === 'model' ? w : null, 'ai', v => (outs[v] < 0 ? 'AI finds no switch-in' : 'AI switch target ' + ((bench && bench[outs[v]] && bench[outs[v]].name) || outs[v])) + (MODE === 'model' ? ' ' + (100 * w[v]).toFixed(1) + '%' : ''))]; }});
{ const h0 = AI.hardSwitchPossible; AI.hardSwitchPossible = function (sc, ai, bench, player, f, o) { const o2 = Object.assign({}, o, {exact: true}); let g = fixed(() => h0.call(AI, sc, ai, bench, player, f, o2));
  if (MODE !== 'model' && g.possible) { const s2 = {}; HS().detail.forEach((d, i) => { s2[d.move + '#' + i] = d.scoreRange ? d.scoreRange[1] : 0; }); g = fixed(() => h0.call(AI, s2, ai, bench, player, f, o2)); }
  return g.possible && g.dist ? hsPick(g, bench) : g; };
  // its first gate reads only the scores (and usually closes): try it with stand-ins that throw when touched, build the real views only then.
  // hardSwitchPossible is pure, so the second call gives what one call with the real views would.
  const UNBUILT = new Error('unbuilt'), stand = t => new Proxy(t, {get() { throw UNBUILT; }, has() { throw UNBUILT; }, ownKeys() { throw UNBUILT; }, getOwnPropertyDescriptor() { throw UNBUILT; }, getPrototypeOf() { throw UNBUILT; }});
  const SA = stand({}), SB = stand([]), SP = stand({});
  AI.hardSwitchPossibleLazy = function (sc, ga, gb, gp, f, o) { try { return AI.hardSwitchPossible(sc, SA, SB, SP, f, o); } catch (e) { if (e !== UNBUILT) throw e; } return AI.hardSwitchPossible(sc, ga(), gb(), gp(), f, o); }; }
{ const p0 = AI.perishSwitch; AI.perishSwitch = function (ai, bench, player, f, st) { const g = fixed(() => p0.call(AI, ai, bench, player, f, Object.assign({}, st, {exact: true}))); return g.possible && g.dist ? hsPick(g, bench) : g; };
  const t0 = AI.hardSwitchTarget; AI.hardSwitchTarget = function (bench, player, f, o) { const g = fixed(() => t0.call(AI, bench, player, f, Object.assign({}, o, {exact: true}))); return g.dist ? Object.assign({}, g, {idx: hsPick(g, bench).pick()}) : g; }; }

// ---------- structure key: everything except HP; PP that cannot run out within the horizon is 'ok' ----------
// (prim: an object's number / string / boolean fields as k=v by key; effs: per key, k{prim}. Loops, not map / filter / join: the key is built
// at every run's end)
const prim = o => { if (!o) return ''; const ks = Object.keys(o).sort(); let s = '', n = 0;
  for (let i = 0; i < ks.length; i++) { const v = o[ks[i]], t = typeof v; if (t === 'number' || t === 'string' || t === 'boolean') s += (n++ ? ';' : '') + ks[i] + '=' + v; } return s; };
const effs = o => { if (!o) return ''; const ks = Object.keys(o).sort(); let s = ''; for (let i = 0; i < ks.length; i++) s += (i ? ',' : '') + ks[i] + '{' + prim(o[ks[i]]) + '}'; return s; };
// moves a PP condition names keep their exact PP in the key ("Fake Out 2+ left" must tell 1 from 2 even when PP is plenty)
const ppKeep = () => (PLAN && (PLAN.__ppk || Object.defineProperty(PLAN, '__ppk', {value: new Set([...(PLAN.cases || []).flatMap(c => c.conds.filter(x => !x.foe && (x.pp || x.spare)).map(x => x.pp || x.spare)), ...(PLAN.saves || []).map(s => s.pp)]), configurable: true}).__ppk)) || new Set();
// What a .line plan keeps out of the structure key, so that situations which differ only in things that cannot change what happens next merge:
// - exact PP far from zero: PP only matters when a move runs out, so a move keeps its exact PP at 2 or less, or when a PP condition or save:
//   names it. A plan that asks about a foe's PP is a PP stall: there every foe move keeps its exact PP (which move runs out first decides the
//   stall; merged, cristin.line's 86.6% read 87.0%, and who dies in the stall was off by far more). A battle with a move that drains PP faster than one per use (Spite, Eerie Spell, Grudge) keeps the old horizon rule.
// - the last move used, unless something in the battle reads it (Encore, Torment, Gigaton Hammer...; doubles always keep it: the AI reads
//   its partner's last move). Stomping Tantrum needs only __rnbLMF, which stays in the key.
// Our side keeps which of its moves have been used, because the AI reads them (playerRevealed, tool/sim/sim.js).
const LASTMOVE_READERS = new Set(['encore', 'disable', 'torment', 'instruct', 'copycat', 'mirrormove', 'mimic', 'sketch', 'spite', 'eeriespell', 'grudge', 'gigatonhammer', 'bloodmoon', 'transform']), PP_DRAINERS = new Set(['spite', 'eeriespell', 'grudge']);
const keyMode = b => (PLAN && PLAN.__km) || (() => { const all = [...b.p1.pokemon, ...b.p2.pokemon], ids = new Set(all.flatMap(p => [...p.moveSlots, ...(p.baseMoveSlots || [])].map(m => m.id))), abil = new Set(all.flatMap(p => [toID(p.ability), toID(p.baseAbility || '')])), line = !!(PLAN && PLAN.cases);
  const km = {lastMove: !line || DBL || abil.has('dancer') || abil.has('imposter') || [...ids].some(i => LASTMOVE_READERS.has(i)), ppNear: line && ![...ids].some(i => PP_DRAINERS.has(i)),
    fusion: ids.has('fusionflare') || ids.has('fusionbolt'), lashout: ids.has('lashout'), raised: ids.has('burningjealousy'), mirror: ids.has('mirrormove'), hitBy: ['revenge', 'avalanche', 'metalburst', 'comeuppance'].some(i => ids.has(i)), burst: ids.has('metalburst') || ids.has('comeuppance')}; if (PLAN) Object.defineProperty(PLAN, '__km', {value: km, configurable: true}); return km; })();
const SKC = new WeakMap();   // a facade mon (engine) -> its part of skey at a version of its fields, for a plan and mode
// which PP the state key keeps apart is part of a stored step: its outs are grouped by that key, so a step stored for a plan without a PP
// condition is no answer once the plan has one (the warm editor checker, cristin.line, 2026-12-23)
// (nothing for a plan without one: the key also seeds the thinning of HP points, so its numbers stay what they were)
const ppSig = () => (PLAN && (PLAN.foePP || ppKeep().size) ? ['pp:' + (PLAN.foePP ? 'foe' : '') + '/' + [...ppKeep()].sort().join()] : []);
// what else a later step reads of a mon ('' for an ordinary one): Eject Pack set off, Neutralizing Gas ending, Disguise / Ice Face broken, Trace still
// looking, held berries, Moxie done, Battle Bond used, a Thrash ending, Emergency Exit, Transform, an Intimidate / Download that waits, Gorilla Tactics'
// move, an ability or types that are not its own. The engine's facade has the bits (checker.cpp M_XFLAGS)
const xmon = p => { let x = p.__xb, mv = p.__xm; if (x === undefined) { const i = p.itemState || {}, a = p.abilityState || {}, t = p.battle.turn;
    x = (i.eject ? 1 : 0) | (a.ending ? 2 : 0) | (a.busted ? 4 : 0) | (a.seek ? 8 : 0) | (p.__rnbHoldEOT ? 16 : 0) | (p.__rnbStoleBlock ? 32 : 0) | (p.__rnbMoxieDone ? 64 : 0) | (p.bondTriggered ? 128 : 0) | (p.__rnbFatigue === t ? 256 : 0) | (p.__rnbEEPend ? 512 : 0) |
      (p.__rnbEEOutTurn === t ? 1024 : 0) | (i.eject && p.__rnbEPOwnDrop ? 2048 : 0) | (p.transformed ? 4096 : 0) | (p.__rnbIntimPending ? 8192 : 0) | (p.__rnbDLPending ? 16384 : 0) | (toID(p.ability) !== toID(p.baseAbility) ? 32768 : 0); mv = p.ability === 'gorillatactics' && a.choiceLock || ''; }
  const ty = p.types, st = p.species.types; let own = ty.length === st.length; for (let k = 0; own && k < st.length; k++) own = ty[k] === st[k];
  return !x && !mv && own ? '' : '|x' + x + '.' + mv + (x & 32768 ? '.' + p.ability : '') + (own ? '' : '.' + ty.join('/')) + (x & 4096 ? '.' + p.moveSlots.map(m => m.id).join('/') : ''); };
// more a later step reads, only where the fight has what reads it: slot conditions (Future Sight, Wish, Healing Wish), who hit a mon this turn
// (Revenge, Avalanche, Metal Burst), a stat lowered this turn (Lash Out) or raised (Burning Jealousy), stats or a weight that are not the mon's own (Power Split, Autotomize), Mirror Move's record, the last move used by anyone (the Fusion moves), rnbmod S83's pending action
const atkOf = p => p.__atk || ['Physical', 'Special'].map(c => { let r = null; for (const a of p.attackedBy || []) if (a.thisTurn && a.damage > 0 && p.battle.dex.moves.get(a.move).category === c) r = [/^p[12][a-c]$/.test(a.slot) ? (a.slot[1] === '1' ? 0 : 1) + 2 * (a.slot.charCodeAt(2) - 97) : -1, a.damage]; return r; });
const STATK = ['atk', 'def', 'spa', 'spd', 'spe'];
const x2Of = (b, p) => p.__ver !== undefined ? p.__x2 || {raised: false, wt: 0, st: '', ltm: null} : {raised: b.turn > 0 && p.__rnbRaisedTurn === b.turn, wt: p.weighthg !== p.species.weighthg ? p.weighthg : 0,
  st: p.baseStoredStats && STATK.some(k => p.storedStats[k] !== p.baseStoredStats[k]) ? STATK.map(k => p.storedStats[k]).join('.') : '', ltm: [p.__rnbLTM || '', ...[0, 1, 2, 3].map(i => (p.__rnbLTMFrom && p.__rnbLTMFrom[i]) || '')]};
function xtra(b, km) { const out = [], sides = [b.p1, b.p2], ix = p => (p ? (p.side === b.p2 ? 6 : 0) + p.side.team.indexOf(p.set) : -1);
  const slot = (s, bid, w) => { const t = s.endingTurn !== undefined ? s.endingTurn : s.startingTurn, n = s.__rnbSnap; out.push([w, s.id, bid, t === undefined ? '' : t - b.turn, ix(s.source), s.hp || '', s.move || '', n ? [JSON.stringify(n.boosts), n.types.join('/'), n.status || '', n.item || ''].join('.') : ''].join(':')); };
  for (const sd of sides) (sd.slotConditions || []).forEach((sc, p) => { for (const id in sc) slot(sc[id], (sd === b.p2 ? 1 : 0) + 2 * p, 'slot'); });
  for (const x of b.__rnbFSPending || []) slot(x.state, (x.side === b.p2 ? 1 : 0) + 2 * x.pos, 'pend');
  if (km.fusion && b.__rnbLastUsedMove && /^fusion/.test(b.__rnbLastUsedMove)) out.push('last ' + b.__rnbLastUsedMove);
  for (const sd of sides) for (const p of sd.pokemon) { if (p.hp <= 0) continue; if (p.__rnbInherit) out.push('inherit ' + ix(p) + '.' + p.__rnbInherit.idx);
    { const x = x2Of(b, p); if (x.wt) out.push('wt ' + ix(p) + '.' + x.wt); if (x.st) out.push('st ' + ix(p) + '.' + x.st); if (km.mirror && x.ltm && x.ltm.some(Boolean)) out.push('ltm ' + ix(p) + '.' + x.ltm.join('.')); if (km.raised && b.midTurn && p.isActive && x.raised) out.push('raised ' + ix(p)); }
    if (!b.midTurn || !p.isActive) continue; if (km.lashout && b.turn > 0 && p.__rnbLoweredTurn === b.turn) out.push('low ' + ix(p));
    if (km.hitBy) atkOf(p).forEach((a, i) => { if (a) out.push('hit ' + ix(p) + '.' + i + '.' + a[0] + (km.burst ? '.' + a[1] : '')); }); }
  return out.join('\n'); }
function skey(b) {
  const km = keyMode(b), ppOf = (m, foe) => ((foe && PLAN && PLAN.foePP ? m.pp >= HORIZON : km.ppNear ? m.pp > 2 : m.pp >= HORIZON / 2 - 2) && (foe || !ppKeep().has(m.id)) ? 'ok' : m.pp);
  const mon = p => { if (p.__ver === undefined) return mon0(p); const e = SKC.get(p); if (e !== undefined && e.v === p.__ver && e.P === PLAN && e.M === MODE) return e.s; const s = mon0(p); SKC.set(p, {v: p.__ver, P: PLAN, M: MODE, s}); return s; };
  const mon0 = p => p.hp <= 0 ? p.species.name + '|fnt' + (DBL && p.isActive ? p.position : '') : [p.species.name, 'alive', p.status, prim(p.statusState), JSON.stringify(p.boosts), effs(p.volatiles), p.moveSlots.map(m => ppOf(m, p.side === b.p2) + (m.disabled ? 'd' : '') + (km.ppNear && p.side === b.p1 && m.used ? 'u' : '')).join('/'),
    p.item, p.isActive ? 'A' + (DBL ? p.position : '') : '', p.activeTurns > 1 ? 'T' : 't', p.activeMoveActions > 0 ? 1 : 0, MODE === 'model' && km.lastMove && p.lastMove ? p.lastMove.id : '', p.lastItem || '', p.ateBerry ? 1 : 0, p.usedItemThisTurn ? 1 : 0, p.__rnbLMF ? 1 : 0, p.__rnbProtUses || 0].join('|') + xmon(p);
  const side = s => effs(s.sideConditions) + '#' + s.team.map(t => mon(s.pokemon.find(p => p.set === t))).join(';');
  const rq = r => (!r ? '' : r.wait ? 'w' : r.forceSwitch ? 'f' : 'm'); const qs = () => (b.queue && b.queue.list || []).map(a => [a.choice, a.move ? a.move.id : '', a.pokemon ? a.pokemon.species.id : '', DBL ? a.targetLoc : ''].join('.')).join(',');
  const k = [rq(b.p1.activeRequest), rq(b.p2.activeRequest), b.requestState === 'switch' ? qs() : '', b.field.weather, prim(b.field.weatherState), b.field.terrain && b.field.terrainState.duration > 0 ? b.field.terrain + '=' + b.field.terrainState.duration : b.field.terrain, effs(b.field.pseudoWeather), side(b.p1), side(b.p2)].join('\n'), xk = xtra(b, km);
  if (xk) return (k + '\n' + xk).replace(/pokemon=[^;}]*/g, '');
  return k.indexOf('pokemon=') < 0 ? k : k.replace(/pokemon=[^;}]*/g, '');   // (the regex pass only where there is something to remove)
}

// ---------- one run of one turn ----------
let RUNS = 0, AIC = [], PAT = null; for (const f of ['aiMoveChoice', 'aiSwitchChoice']) { const f0 = S[f]; S[f] = function (...a) { const r = f0.apply(this, a); AIC.push(r); return r; }; }
// HP of every mon when the AI makes pick i of this path, for start HP h and roll values rv (pos -> value); exact for settled paths
const decHP = (at, h) => at.hp.map((x, j) => (x === 0 ? 0 : Math.max(0, x + h[j])));
function decAt(r0, i, lo) { const at = r0.rec[i].at; if (!at || !r0.ev) return null; return {k: at.k, hp: at.hp, lo, rolls: r0.ev.filter(x => x.roll !== undefined && x.pos < i && x.tab).map(x => ({pos: x.pos, a: rlo(r0.rec[x.pos].t), to: x.roll, tab: x.tab}))}; }
const decVec = (d, h, val) => { const off = h.map((x, j) => x - d.lo[j]); for (const r of d.rolls) off[r.to] += r.tab[0] - r.tab[val(r.pos) - r.a]; return decHP(d, off); };
// the AI's odds at another HP corner of the same path: run only up to the die after that AI choice; null = something else changed there too
function aiOdds(snap, hp, r0, i, cb = [], d = null) { if (d) { const w = OD.get(odKey(d.k, decVec(d, hp, p => { const y = cb.find(z => z[0] === p); return y ? y[1] : rlo(r0.rec[p].t); }))); if (w) { STAT.odHit = (STAT.odHit || 0) + 1; return w; } } const tape = r0.rec.slice(0, i + 1).map((x, j) => { if (x.t >= 0) return x.v; const y = cb.find(z => z[0] === j); return y ? y[1] : rlo(x.t); }), k = sidOf(snap) + '|' + hp + '|' + tape; if (!AIW.has(k)) { if (AIW.size > 20000) AIW.clear();
    const probe = () => { PROBE = i + 1; PAT = null; PROBED = null; let r; try { r = run(snap, hp, tape, new Map()); } catch (e) { if (!/out of range/.test(e.message)) throw e; } finally { PROBE = -1; } return r && r.rec[i] && r.rec[i].kind === 'ai' ? {w: r.rec[i].w, n: r.rec[i].n, a: r.a, hpr: r.hpr, aic: r.aic[r.rec.slice(0, i + 1).filter(x => x.kind === 'ai').length - 1], next: PAT} : null; };
    AIW.set(k, i === 0 && ENG ? ENG.turnOdds(snap, sidOf(snap), SIDG.has(snap), hp, tape[0], probe) : probe()); }   /* a turn-start pick: the engine answers from the AI's cache when it can (else the probe run) */
  const q = AIW.get(k), nx = r0.rec[i + 1]; if (!q || q.n !== r0.rec[i].n || q.next !== (nx ? nx.kind + nx.n : null) || q.aic !== r0.aic[r0.rec.slice(0, i + 1).filter(x => x.kind === 'ai').length - 1]) return null; return q.w; }
// the AI mon died before it could act: picks that could not have made it act sooner all lead to the same thing
const READS = /suckerpunch|thunderclap|upperhand|mefirst|copycat|encore|torment|pursuit/, EARLY = new Set(['focuspunch', 'beakblast', 'shelltrap', 'pursuit']), PRAB = new Set(['prankster', 'galewings', 'triage', 'stall', 'myceliummight']), ACT0x = () => ACT || FACT || '';
function sameFate(c, mon, act) { if (!process.argv.includes('--merge-picks') || PRAB.has(mon.ability) || READS.test(toID(act)) || mons(BAT).some(p => p.hp > 0 && p.isActive && p.volatiles.snatch)) return null;
  const pr = m => { const x = BAT.dex.moves.get(m); return EARLY.has(x.id) || !x.exists ? null : x.priority; }, p0 = pr(c.mv.m[c.v]); if (p0 === null) return null; const g = c.mv.m.map((m, j) => j).filter(j => { const p = pr(c.mv.m[j]); return p === p0; }); return g.length > 1 ? g : null; }
// ---------- C++ engine (engine/, docs/design/fast_engine.md): RNB_ENGINE=1 runs what it can on the engine, RNB_ENGINE=shadow runs both and compares;
// off when unset or 0. Fights it cannot run (and a missing build) run on JS with a one-line notice (engineNotice) ----------
const ENGON = !!process.env.RNB_ENGINE && process.env.RNB_ENGINE !== '0'; let ENG = null, ENGERR = '';
if (ENGON) try { ENG = require(path.join(ROOT, '..', 'engine', 'js', 'checker_run.js')).bind({src: __filename, ROOT, S, SN, R, AI, Stop, line,
  choose: (...a) => choose(...a), chanceLabel: (...a) => chanceLabel(...a), readsHP: o => readsHP(o), deferFlags: e => deferFlags(e), deferMove: m => deferMove(m), get NODEFER() { return NODEFER; }, get DEFER_COUNTERS() { return DEFER_COUNTERS; }, tokSnapJS: (t, root) => tokSnapJS(t, root),
  get POS() { return POS; }, set POS(v) { POS = v; }, get TAPE() { return TAPE; }, get ROLLV() { return ROLLV; }, get PROBE() { return PROBE; }, get RND() { return RND; }, get SENDIN() { return SENDIN; }, EXACT, get CKEY() { return CKEY; }, get GKEY() { return GKEY; },
  modelPeek: tag => { const k = CKEY + tag + hpk(); let v = CACHE.get(k); if (v === undefined && SHT && GKEY) { v = SHT.get(k); if (v !== undefined) CACHE.set(k, v); }
    if (v === undefined && tag === 'M' && REC.length === 0 && NAI && NAI.TURNBOX && !NAI.BOXVERIFY) { const tk = turnKey(); if (tk) { v = NAI.turnGet(tk.k, tk.ha, tk.hp); if (v !== undefined) CACHE.set(k, v); } }   // (the turn-start reuse, as model())
    return v; },
  // the engine's turn answer (checker_run.js turnAnswer): the turn-start reuse for a key and the actives' HP, put under the full key mk as model() would
  boxTurn: (kk, ha, hp, mk, gkey) => { if (!NAI || !NAI.TURNBOX || NAI.BOXVERIFY) return undefined; const v = NAI.turnGet(kk, ha, hp); if (v !== undefined) { CACHE.set(mk, v); if (gkey && !(SHT && SHT.put(mk, v)) && WORKER) FRESH.push([mk, v]); } return v; },   /* model()'s lookup without the compute (the engine's lean AI pick) */ aicPush: c => { AIC.push(c); }, takeFact: a => { FIRST = false; if (ATCALL) ATCALL(); Math.random = diceRandom; HPR = false; ACT = a; },   /* line.lazyCtx + planMove for the case's fixed act a (the engine took the choice) */ aiTurn: (snap, bat) => { const k = [CKEY, GKEY, BAT, REC, POS, PROBE, PROBED, PAT, TAPE]; CKEY = sidOf(snap) + '|'; GKEY = SIDG.has(snap); BAT = bat; REC = []; POS = 0; PROBE = 0; TAPE = [];   /* the AI's turn-start move answer on bat (the facade at an HP point), computed and cached as a run's first pick computes it: aiMoveChoice up to its pick */
    try { S.aiMoveChoice(bat, {warnings: new Set(), notes: []}); } catch (e) { if (!(e instanceof Stop)) throw e; } finally { [CKEY, GKEY, BAT, REC, POS, PROBE, PROBED, PAT, TAPE] = k; } }, set FRD(v) { FRD = v; }, set BAT(v) { BAT = v; }, fieldReads: b => fieldReads(b), peekKey: (k, gkey) => { let v = CACHE.get(k); if (v === undefined && SHT && gkey) { v = SHT.get(k); if (v !== undefined) CACHE.set(k, v); } return v; }, get FACT() { return FACT; }, get REC() { return REC; }, get EV() { return EV; }, get ACTED() { return ACTED; }, get FRD() { return FRD; }, get RUNS() { return RUNS; }, set RUNS(v) { RUNS = v; },
  get INERT() { return INERT; }, get PINCH() { return PINCH; }, get HALF() { return HALF; }, get QUART() { return QUART; }, get PLAN() { return PLAN; }, get MODE() { return MODE; }, get DBL() { return DBL; }});
} catch (e) { ENGERR = 'not built (' + String(e.message).split('\n')[0].slice(0, 100) + '); build it with: cd engine && make'; }
const engineNotice = () => (!ENGON ? '' : ENGERR ? `(engine: ${ENGERR}; this check runs on JS)` : ENG.notice());
let ENGRUN = false; const setEng = v => { ENGRUN = v; };
function runE(snap, hp, tape, rollv, wantSnap) { if (FACT && FACT.startsWith('trust ')) { ENGRUN = false; return run0(snap, hp, tape, rollv, wantSnap); } return ENG ? ENG.run(run0, snap, hp, tape, rollv, wantSnap, setEng) : run0(snap, hp, tape, rollv, wantSnap); }   // the run memo below calls this
// exact repeats of a plain run on a .line plan (same snapshot content, HP, tape, roll values and action) come back from memory: the lower half of
// a split path starts where the path did, the redo of a leaky case walks its paths again, split searches retry corners (Brawly: 17% of runs).
// Each call gets its own copy (callers set top-level fields), and the send-in odds the run recorded go back into OD, as the run would have put
// them. Not memoized: probes (their answer is in PROBED), snapshot runs, random replays, rules plans, doubles, and the --tree replays (they read
// BAT, the battle after the run). --no-run-memo turns it off; RNB_RUNMEMO_VERIFY=1 reruns every hit and throws if anything differs.
const RUNMAX = 1500, NO_RUNMEMO = process.argv.includes('--no-run-memo'), RUNMV = process.env.RNB_RUNMEMO_VERIFY === '1', SKV = process.env.RNB_PROVE_SORTKEY_VERIFY === '1';
const runJSON = r => JSON.stringify(r, (k, v) => (v instanceof Set ? [...v] : v instanceof Map ? [...v] : v));
function run(snap, hp, tape, rollv, wantSnap) {
  if (NO_RUNMEMO || PROBE >= 0 || RND || wantSnap || FORCEV !== null || !PLAN.cases || !FACT || DBL) return runE(snap, hp, tape, rollv, wantSnap);
  const k = snapId(snap) + '|' + hp.join() + '|' + tape.join() + '|' + (rollv.size ? [...rollv].join(';') : '') + '|' + FACT + '|' + MODE;
  let r = RUNM.get(k);
  if (r !== undefined) { RUNM.delete(k); RUNM.set(k, r); for (const x of r.rec) if (x.at) { if (OD.size > 50000) OD.clear(); OD.set(odKey(x.at.k, x.at.hp), x.w.slice()); }
    if (RUNMV) { const f = runE(snap, hp, tape, rollv, wantSnap); if (runJSON(f) !== runJSON(r)) throw new Error('run memo: a repeated run differs from the first'); } }
  else { r = runE(snap, hp, tape, rollv, wantSnap); RUNM.set(k, r); if (RUNM.size > RUNMAX) RUNM.delete(RUNM.keys().next().value); }
  return Object.assign({}, r); }
let LOGBASE = 0;   // run0: the length of the log the run started from (a replay's log is what came after it)
function run0(snap, hp, tape, rollv, wantSnap) {
  CKEY = sidOf(snap) + '|'; GKEY = SIDG.has(snap);
  RUNS++; AIC = []; TAPE = tape; POS = 0; REC = []; ROLLV = rollv; FIRST = true; ATCALL = null;
  if (ENGRUN && ENG.native) { EV = []; ACTED = new Set(); ACT = ''; HPR = false; HSU = false; FRD = null;   /* the engine's whole turn (engine/js/checker_run.js native): its battle at the end, the tail below */
    let nr = null; try { nr = ENG.native(snap, hp, wantSnap); } catch (e) { if (!(DIVOK && PROBE < 0 && !(e instanceof Stop) && /tape index out of range/.test(e.message))) throw e; TAPE = tape; POS = 0; REC = []; AIC = []; ROLLV = rollv; FIRST = true; ATCALL = null; }   /* a tape that no longer fits (pop's DIVERGED): the facade path below meets the same die and ends the run as JS does */
    if (nr) { BAT = nr.bat; LOGBASE = nr.ps.log.length; return runTail(nr.end, hp, tape, rollv, wantSnap, nr.a0, nr.mx, nr.ps); } }
  let ps; if (ENGRUN && (BAT = ENG.open(snap, hp))) ps = BAT.psLike; else if (FASTRS) { BAT = SN.restoreFast(snap); ps = SN.template(snap).b; } else { ps = PARSED.get(snap); if (!ps) PARSED.set(snap, ps = JSON.parse(snap)); BAT = SN.restore(Object.assign({}, ps, {log: ps.log.slice()})); }   /* ps.log = the snapshot's own log */ LOGBASE = ps.log.length; const mem = DBL ? SN.mem2(BAT) : {warnings: new Set(), notes: []}; if (DBL) SN.hook2(BAT, line); mons(BAT).forEach((p, i) => { if (hp[i] > 0 && p.hp !== hp[i]) p.sethp(hp[i]); });
  const a0 = mons(BAT).map(p => !!p.isActive), mx = mons(BAT).map(p => p.maxhp); EV = []; ACTED = new Set(); ACT = ''; HPR = false; HSU = false; FRD = null; FRD = fieldReads(BAT); let end = 'turn'; const rr = Math.random;
  try { const r = (DBL ? SN.drive2 : SN.drive)(BAT, line, mem); end = r.win ? 'WIN' : 'LOSS'; } catch (e) { if (DIVOK && PROBE < 0 && !(e instanceof Stop) && /tape index out of range/.test(e.message)) end = 'DIVERGED'; else if (!(e instanceof Stop)) throw e; } finally { Math.random = rr; }
  return runTail(end, hp, tape, rollv, wantSnap, a0, mx, ps);
}
function runTail(end, hp, tape, rollv, wantSnap, a0, mx, ps) {   // the run's result from the battle it ended on
  const ms = mons(BAT), dead = ms.slice(0, N1).map((p, i) => (p.hp <= 0 ? NAMES[i] : null)).filter(Boolean);
  const feasible = end !== 'DIVERGED' && REC.every(r => !r.w || r.w[r.v] > 0);
  const PR = PROBE >= 0;   /* a probe (aiOdds, a probe task): its caller reads rec, a, hpr and aic only, so no structure key, step events, end fieldReads or eq */
  if (!PR && BAT.p1.active[0]) FRD = fieldReads(BAT); const evs = EV; EV = null; const ACT0 = ACT, HPR0 = HPR; const last = PR ? -1 : REC.map(x => !!x.mv).lastIndexOf(true), q = last >= 0 && REC[last].mv; let eq = null; if (q && q.by >= 0 && !ACTED.has(q.by) && ms[q.by].hp <= 0 && hp[q.by] > 0 && a0[q.by]) eq = {i: last, g: sameFate(REC[last], ms[q.by], ACT0x())}; return {evt: PR ? null : LIN.stepEvents(BAT.log.slice(ps.log.length), ms), eq, acted: [...ACTED].join(), end, dead, aic: AIC, a: ACT0, hpr: HPR0, ev: evs, mx, hs: HSU, frd: FRD, act: [a0, ms.map(p => !!p.isActive)], rec: REC, hp: ms.map(p => p.hp), key: end !== 'turn' ? end : PR ? null : skey(BAT), feasible, snap: wantSnap && end === 'turn' ? (BAT.__isFacade ? ENG.tokSave(hp, tape, FACT, rollv) : SN.snapshot(BAT)) : null, foe: BAT.p2.active.filter(Boolean).map(p => NAMES[ms.indexOf(p)]).join(' + '), me: BAT.p1.active.filter(Boolean).map(p => NAMES[ms.indexOf(p)]).join(' + ')};
}
const sig = r => r.rec.map(c => (c.t < 0 ? 'R' : c.kind + c.n + ':' + c.v)).join(',') + '|' + r.a + '|' + r.end + '|' + r.dead.join() + '|' + r.key;

// ---------- one step: every AI move x every die, over the whole HP box ----------
function corners(box) {   // every corner of the box, the first varying dimension slowest (lo before hi)
  const dims = []; for (let i = 0; i < box.length; i++) if (box[i][0] !== box[i][1]) dims.push(i);
  const k = dims.length, n = 1 << k, cs = new Array(n), lo = new Array(box.length); for (let i = 0; i < box.length; i++) lo[i] = box[i][0];
  for (let m = 0; m < n; m++) { const c = lo.slice(); for (let j = 0; j < k; j++) if (m & (1 << (k - 1 - j))) c[dims[j]] = box[dims[j]][1]; cs[m] = c; }
  return cs; }
function splitBox(box, i, cut) { const a = box.map(x => x.slice()), b = box.map(x => x.slice()); a[i][1] = cut - 1; b[i][0] = cut; return [a, b]; }
// ---------- cheap bounds: one real run + the two extreme damages of every rolled hit give the HP interval of each mon after every hit.
// If no interval straddles a point where the game reacts to HP (0, full, 1/8 1/5 1/4 1/3 1/2 2/3 3/4), the other corners cannot differ and are not run.
// Anything the argument does not cover (healing, recoil, drain, set-HP, HP-based power, Substitute, AI scoring that reads HP) -> not settled, run the corners.
const USE_BOUNDS = !process.argv.includes('--no-bounds'), VERIFY = process.argv.includes('--verify-bounds'), STAT = {paths: 0, settled: 0, verified: 0, mism: 0};
let EV = null, FORCEV = null; const ev = x => { if (EV) EV.push(x); };
{ const P = require(ROOT + '/node_modules/@pkmn/sim').Pokemon.prototype; const ix = p => mons(p.battle).indexOf(p);
  { const f0 = P.sethp; P.sethp = function (...a) { ev({stop: 'sethp'}); return f0.apply(this, a); }; }
  const CH = new Set(['leftovers', 'sitrusberry', 'oranberry', 'iapapaberry', 'figyberry', 'wikiberry', 'magoberry', 'aguavberry']);   // heals by a fixed amount (a share of max HP), whatever the HP
  { const f0 = P.heal; P.heal = function (d, src, eff, ...a) { const e = eff || this.battle.effect; if (EV && e && CH.has(e.id) && this.hp) { const h0 = this.hp, r = f0.call(this, d, src, eff, ...a); ev({i: ix(this), d: -this.battle.trunc(d), hp: h0, heal: true}); if (this.hp - h0 !== this.battle.trunc(d) && this.hp !== this.maxhp) ev({stop: 'heal'}); return r; } ev({stop: 'heal'}); return f0.call(this, d, src, eff, ...a); }; }
  const d0 = P.damage; P.damage = function (d, ...a) { if (EV && this.hp) ev({i: ix(this), d: this.battle.trunc(d), hp: this.hp}); return d0.call(this, d, ...a); };
  const HPBP = new Set(['eruption', 'waterspout', 'dragonenergy', 'flail', 'reversal', 'crushgrip', 'wringout', 'hardpress']);
  const {BattleActions} = require(ROOT + '/node_modules/@pkmn/sim/build/cjs/sim/battle-actions'), md0 = BattleActions.prototype.modifyDamage;
  // A multi-hit move's damage rolls as one die (deferHit): hits 1..k-1 deal their lowest roll, the last hit the rest, drawn as one weighted die
  // over the distinct totals of the k rolls (the exact odds: counts of 16^k). Final HP and KO are the same as with k separate rolls when nothing
  // reacts between the hits (deferOK: no Sitrus it could eat, contact punisher, Sturdy, substitute, secondary effect, Counter...). The checker then splits
  // one total at a KO line (2 pieces) instead of a staircase over k rolls (Brooke's Icicle Spear: 82k runs a step, 2026-12-06). Engine: moves.cpp.
  const effs = (b, p) => [p.getAbility(), p.getItem(), p.getStatus(), ...Object.keys(p.volatiles).map(id => b.dex.conditions.getByID(id))].filter(e => e && e.id);
  const deferOK = (b, pk, tg, mv) => { if (NODEFER || !tg || tg === pk || !deferMove(b.dex.moves.get(mv.id)) || !deferSec(mv)) return false;
    // (the target's HP berry is no reaction while the attacker's Unnerve keeps it from being eaten: Aerodactyl's Rock Blast into a Sitrus holder)
    const nob = (HALF.has(tg.item) || QUART.has(tg.item)) && pk.side !== tg.side && pk.hasAbility('unnerve') && pk.abilityState.unnerved;
    for (const e of effs(b, tg)) if (deferFlags(e) & 1 && !(nob && e.effectType === 'Item')) return false; for (const e of effs(b, pk)) if (deferFlags(e) & 2) return false;
    for (const p of mons(b)) if (p.isActive && p.hp) for (const e of effs(b, p)) if (deferFlags(e) & 4) return false;
    return !tg.moveSlots.some(m => DEFER_COUNTERS.includes(m.id)); };
  DEFER_OK = deferOK;
  const deferHit = (acts, fn, Bd, pk, tg, mv, sup) => { const b = acts.battle;
    if (mv.hit === 1) mv.__dfr = !mv.lastHit && deferOK(b, pk, tg, mv) ? {tg, tabs: []} : null, mv.__dfs = !!mv.__dfr && !!(mv.secondaries && mv.secondaries.length);
    const st = mv.__dfr; if (!st || st.tg !== tg) return null; if (st.tabs.length !== mv.hit - 1) throw new Error('multi-hit deferral out of step');
    const fp = () => [tg.item, pk.item, tg.hp, pk.hp, Object.keys(tg.volatiles).join(), Object.keys(pk.volatiles).join(), POS, (b.prng.seed || []).join()].join('|'), f0 = fp(), L = b.log.length, at = v => { FORCEV = v; try { return fn.call(acts, Bd, pk, tg, mv, true); } finally { FORCEV = null; } };
    const tab = []; for (let v = 0; v < 16; v++) tab.push(at(v)); b.log.length = L; if (fp() !== f0) throw new Error('multi-hit deferral: a forced roll changed the battle (' + mv.id + ')');
    { const cr = !!tg.getMoveHitData(mv).crit, o = mv.__dfc && (st['c' + cr] || (st['c' + cr] = tab)); if (o && o.some((x, i) => x !== tab[i])) throw new Error('multi-hit crits: two hits with different damage (' + mv.id + ')'); }
    st.tabs.push(tab); let k = -1;
    if (mv.lastHit) { let cnt = new Map([[0, 1]]); for (const t of st.tabs) { const nx = new Map(); for (const [x, c] of cnt) for (const d of t) { const y = x + d - t[15]; nx.set(y, (nx.get(y) || 0) + c); } cnt = nx; }
      const vals = [...cnt.keys()].sort((x, y) => y - x); if (vals.length > 4096) throw new Error('multi-hit total: more than 4096 values (' + mv.id + ')'); const den = 16 ** st.tabs.length, w = vals.map(x => cnt.get(x) / den), p0 = POS, n = st.tabs.length;
      k = choose(vals.length, w, 'roll', i => `${mv.name} ${n} hits +${vals[i]}`); st.vals = vals; st.pos = p0; }
    let res; FORCEV = 15; try { res = fn.call(acts, Bd, pk, tg, mv, sup); } finally { FORCEV = null; }
    if (k < 0) return res;
    const r = REC[st.pos], dmg = i => res + st.vals[i]; mv.__dfr = null;
    if (EV && r.t < 0) { const lo = rlo(r.t), hi = rhi(r.t); ev({roll: mons(b).indexOf(tg), by: mons(b).indexOf(pk), pinch: PINCH.get(pk.ability) === mv.type, pos: st.pos, z: dmg(hi), res: dmg(k), lo: dmg(hi), hi: dmg(lo), tab: MODE === 'model' ? Array.from({length: hi - lo + 1}, (_, j) => dmg(lo + j)) : null}); }
    return dmg(k); };
  const wrap = fn => function (Bd, pk, tg, mv, sup) { if (FORCEV === null && mv.multihit && mv.hit >= 1) { const d = deferHit(this, fn, Bd, pk, tg, mv, sup); if (d !== null) return d; }
    const p0 = POS, res = fn.call(this, Bd, pk, tg, mv, sup); if (!EV || FORCEV !== null) return res;
    if (mv.drain || mv.recoil || mv.mindBlownRecoil || tg.volatiles.substitute || mv.damageCallback || HPBP.has(mv.id)) ev({stop: 'move'});
    const r = REC[p0]; if (POS !== p0 + 1 || r.kind !== 'roll') { if (POS !== p0) ev({stop: 'dice'}); return res; }
    if (r.t >= 0) return res;
    const b = this.battle, fp = () => [tg.item, pk.item, tg.hp, pk.hp, Object.keys(tg.volatiles).join(), Object.keys(pk.volatiles).join(), POS].join('|'), f0 = fp(), L = b.log.length, at = v => { FORCEV = v; try { return fn.call(this, Bd, pk, tg, mv, true); } finally { FORCEV = null; } };
    const a = at(rhi(r.t)), z = at(rlo(r.t)), same = at(r.v); b.log.length = L; if (same !== res || fp() !== f0) ev({stop: 'side effect'}); else ev({roll: mons(b).indexOf(tg), by: mons(b).indexOf(pk), pinch: PINCH.get(pk.ability) === mv.type, pos: p0, z: a, res, lo: Math.min(a, z), hi: Math.max(a, z), tab: MODE === 'model' ? tabOf(b, r.t, a, z, at) : null}); b.log.length = L; return res; };
  // the damage of every roll value: modifyDamage depends on the roll only through the randomizer's result, so roll values that give the same
  // randomized base damage give the same damage (one modifyDamage call per distinct base, not per roll; low bases repeat 2-4 times)
  const tabOf = (b, t, a, z, at) => { const lo = rlo(t), hi = rhi(t), B = LASTB, X = v => { FORCEV = v; try { return b.randomizer(B); } finally { FORCEV = null; } }, M = new Map([[X(lo), z], [X(hi), a]]);
    return Array.from({length: hi - lo + 1}, (_, k) => { if (k === 0) return z; if (k === hi - lo) return a; const x = X(lo + k); let d = M.get(x); if (d === undefined) M.set(x, d = at(lo + k)); return d; }); };
  Object.defineProperty(BattleActions.prototype, 'modifyDamage', {configurable: true, get() { return this.__pvMD || (this.__pvMD = wrap(md0)); }, set(v) { this.__pvMD = wrap(v); }}); }
// spread moves: Showdown draws a random 'target' that nothing uses
{ const g0 = Battle.prototype.getRandomTarget, NT = new Set(['allAdjacentFoes', 'allAdjacent', 'foeSide', 'all']); Battle.prototype.getRandomTarget = function (pokemon, move) { const m = this.dex.moves.get(move); if (this.gameType === 'doubles' && NT.has(m.target)) { const f = pokemon.adjacentFoes ? pokemon.adjacentFoes() : pokemon.foes(); if (f.length) return f[0]; } return g0.call(this, pokemon, move); }; }
// deferHit's eligibility (the engine reads the same bits: checker_run.js init, moves.cpp deferOK). A move: multi-hit, at most 5 hits, one target,
// no per-hit effect of its own. An effect: 1 = blocks on the target (reacts to a hit or to its HP), 2 = on the attacker (reacts to its hits),
// 4 = on any active mon (Any / Foe / Ally hit or update handlers). A target knowing a Counter-family move blocks too (it reads the last hit).
const NODEFER = process.argv.includes('--no-defer') || process.env.RNB_NO_DEFER === '1', DEFER_COUNTERS = ['counter', 'mirrorcoat', 'metalburst', 'comeuppance', 'bide'];
function deferMove(m) { const n = m && m.multihit; return !!n && (Array.isArray(n) ? n[1] : n) <= 5 && !(m.smartTarget || m.multiaccuracy || m.drain || m.recoil || m.mindBlownRecoil || m.damageCallback || m.basePowerCallback || m.ohko || m.self || m.onHit || m.onAfterHit || m.onDamage || m.onAfterSubDamage); }
// its secondary effects: none, or just a flinch chance (King's Rock): nothing between the hits reads the flinch, so one die after the last hit decides it
const deferSec = mv => { const S = mv.secondaries; if (!S || !S.length) return true; const s = S[0]; return S.length === 1 && s.volatileStatus === 'flinch' && s.chance > 0 && s.chance < 100 && Object.keys(s).every(k => ['chance', 'volatileStatus', '__rnbKR', '__rnbStench'].includes(k)); };
function deferFlags(e) { if (!e || !e.id) return 0; const c = deferFlags.c || (deferFlags.c = new Map()), k = e.effectType + e.id; if (c.has(k)) return c.get(k);
  const DT = ['onDamagingHit', 'onDamage', 'onAfterHit', 'onHit', 'onTryHit', 'onTryPrimaryHit', 'onAfterMoveSecondary', 'onEmergencyExit'], DS = ['onSourceDamagingHit', 'onSourceAfterHit', 'onSourceHit', 'onAfterMoveSecondarySelf', 'onAfterHit'];
  const DA = /^on(Any|Foe|Ally)(DamagingHit|AfterHit|Hit|Damage|TryHit|TryPrimaryHit|AfterMoveSecondary|Update)$/;
  const f = (DT.some(q => e[q]) || (e.onUpdate && readsHP(e)) || (e.effectType === 'Item' && (e.onSourceModifyDamage || e.onEat)) ? 1 : 0) | (e.id !== 'lifeorb' && DS.some(q => e[q]) ? 2 : 0) | (Object.keys(e).some(q => DA.test(q)) ? 4 : 0);
  c.set(k, f); return f; }
// does an effect react to HP fractions? Scan its functions (full-HP, KO and truthiness tests don't count) and the R&B mod's lines that name it.
const HPS = new Map(); let RNBL = null;
function readsHP(o) { if (!o || !o.id) return false; const k = o.effectType + o.id; if (HPS.has(k)) return HPS.get(k);
  let src = ''; const walk = (x, d) => { for (const q of Object.keys(x)) { const v = x[q]; if (typeof v === 'function') src += v.toString() + '\n'; else if (v && typeof v === 'object' && d < 3 && !Array.isArray(v)) walk(v, d + 1); } }; walk(o, 0);
  if (!RNBL) { const t = fs.readFileSync(ROOT + '/sim/rnbmod.js', 'utf8').split('\n').map(l => l.replace(/\/\/.*$/, '')); RNBL = t.map((l, i) => (/\.hp\b/.test(t.slice(Math.max(0, i - 3), i + 4).join('\n')) ? l : '')).join('\n'); RNBL = new Set(Array.from(RNBL.matchAll(/['"](?=([\w-]+)['"])/g), y => y[1])); }   // the ids it names, quoted
  src = src.replace(/\w+\.hp\s*(===|>=|<|!==)\s*\w+\.maxhp(?!\s*[\/*])/g, '').replace(/damage\s*>=?\s*\w+\.hp\b/g, '').replace(/!\w+\.hp\b/g, '').replace(/\w+\.hp\s*(?=&&|\|\||\))/g, '');
  const full = new Set(['sturdy', 'focussash', 'multiscale', 'shadowshield', 'brn', 'par', 'psn', 'tox', 'slp', 'frz']);   // full-HP / KO checks only (the generic 'full' and 0 thresholds cover them)
  const r = !full.has(o.id) && (/\.hp\b/.test(src) || RNBL.has(o.id)); HPS.set(k, r); return r; }
// hand-checked: inert = never looks at HP; pinch = only its holder at 1/3. Everything else flagged -> all fractions for every mon.
const INERT = new Set(['quickclaw', 'sheerforce', 'explosion', 'selfdestruct', 'unnerve', 'intimidate', 'moldbreaker', 'stickyweb', 'stealthrock', 'lifeorb', 'confusion', 'detect', 'protect', 'flareblitz', 'burnup', 'leftovers']), PINCH = new Map([['torrent', 'Water'], ['blaze', 'Fire'], ['overgrow', 'Grass'], ['swarm', 'Bug']]);
const QUART = new Set(['iapapaberry', 'figyberry', 'wikiberry', 'magoberry', 'aguavberry']);   // only their holder, at 1/4 (1/2 with Gluttony)
const HALF = new Set(['sitrusberry', 'oranberry', 'emergencyexit', 'wimpout']);   // only their holder, at 1/2
function fieldReads(b) { const c = b.dex.conditions, out = FRD || new Set(); const ms = mons(b);
  for (const p of ms) { if (!p.isActive) continue; const ab = p.getAbility(), it = p.getItem();
    if (PINCH.has(ab.id)) out.add(ms.indexOf(p)); else if (HALF.has(ab.id)) out.add('half' + ms.indexOf(p)); else if (!INERT.has(ab.id) && readsHP(ab)) out.add('all');
    if (QUART.has(it.id)) out.add('quart' + ms.indexOf(p)); if (HALF.has(it.id)) out.add('half' + ms.indexOf(p)); if ((!INERT.has(it.id) && !HALF.has(it.id) && !QUART.has(it.id) && readsHP(it)) || (p.status && readsHP(p.getStatus())) || Object.keys(p.volatiles).some(v => !INERT.has(v) && readsHP(c.getByID(v)))) out.add('all'); } return out; }
let FRD = null; { const um = require(ROOT + '/node_modules/@pkmn/sim/build/cjs/sim/battle-actions').BattleActions.prototype; const u0 = um.runMove; um.runMove = function (m, ...a) { if (EV) { ACTED.add(mons(this.battle).indexOf(a[0]));  const mv = this.dex.moves.get(typeof m === 'string' ? m : m.id); FRD = fieldReads(this.battle); if (!INERT.has(mv.id) && readsHP(mv)) FRD.add('all'); } return u0.call(this, m, ...a); }; }
const FR = [1, 2 / 3, 3 / 4, 1 / 2, 1 / 3, 1 / 4, 1 / 5, 1 / 8, 0];
let KO = null; function settle(r, box, idle) { KO = null;
  let aiRoll = false; const e = r.ev; if (!e || e.some(x => x.stop) || r.rec.some((x, i) => x.t < 0 && !e.some(y => y.roll !== undefined && y.pos === i))) return null; const point = box.every((b, i) => b[0] === b[1] || idle[i]);
  if (!point && r.hs && MODE === 'any') return null;
  if (MODE === 'model') { const k = r.rec.findIndex(x => x.t < 0); if (k >= 0 && r.rec.slice(k).some(x => x.kind === 'ai')) aiRoll = true; }
  // a pinch ability (fieldReads adds its holder as a bare index) splits at 1/3 too: without it a range straddling 1/3 was one block and
  // Torrent's x1.5 was spread linearly over it (WI Shelly: Primarina 37-79 after Close Combat, Flip Turn priced 105-124 at every HP, 2026-12-18)
  const FQ0 = i => (r.frd.has('all') ? FR : r.frd.has('quart' + i) ? [1, 1 / 2, 1 / 4, 0] : r.frd.has('half' + i) ? [1, 1 / 2, 0] : [1, 0]), FQi = i => { const f = FQ0(i); return r.frd.has(i) && !f.includes(1 / 3) ? [...f, 1 / 3].sort((a, b) => b - a) : f; }, iv = box.map(b => b.slice()), mx = r.mx, pend = iv.map(() => []), cum = iv.map(() => [0, 0]), healed = {}; 
  const cell = (i, h) => { let c = 0; for (const f of FQi(i)) { const t = mx[i] * f; if (h > t) c++; if (h >= t) c++; } return c; }, ok = i => iv[i][0] === iv[i][1] || cell(i, iv[i][0]) === cell(i, iv[i][1]);
  for (let i = 0; i < iv.length; i++) if (!idle[i] && !ok(i)) return null;
  for (const x of e) { if (x.roll !== undefined) { if (x.roll < 0) return null; if (x.pinch && iv[x.by][0] <= mx[x.by] / 3 && iv[x.by][1] > mx[x.by] / 3) return null; pend[x.roll].push(x); continue; }
    if (x.i < 0) return null; if (x.heal) { const h = -x.d; if (iv[x.i][0] < 1 || iv[x.i][1] + h > mx[x.i] && !(iv[x.i][0] === mx[x.i])) return null; if (iv[x.i][0] !== mx[x.i]) { iv[x.i] = [iv[x.i][0] + h, iv[x.i][1] + h]; healed[x.i] = 1; } if (!ok(x.i)) return null; continue; } const q = pend[x.i].shift(); if (q && q.res !== x.d) return null; const [lo, hi] = q ? [q.lo, q.hi] : [x.d, x.d];
    cum[x.i][0] += lo; cum[x.i][1] += hi; iv[x.i] = [Math.max(0, iv[x.i][0] - hi), Math.max(0, iv[x.i][1] - lo)]; if (!ok(x.i)) { const T = healed[x.i] ? undefined : [0, ...FQi(x.i).filter(f => f > 0 && f < 1).map(f => Math.floor(mx[x.i] * f))].find(t => iv[x.i][0] <= t && iv[x.i][1] > t); if (T !== undefined) KO = {i: x.i, T, lo: cum[x.i][0] + T, hi: cum[x.i][1] + T, q, free: cum[x.i][1] - cum[x.i][0] - (hi - lo)}; return null; } }
  if (pend.some(q => q.length)) return null; if (!r.hp.every((h, i) => h >= iv[i][0] && h <= iv[i][1])) return null;
  iv.aiRoll = aiRoll; iv.cornersToo = aiRoll || ((MODE === 'model' || r.hpr) && !point); return iv; }
// an rg entry's tab: the fractions, then (a wide roll only: deferHit's weighted total) its odds in the range, summing to 1 (rgW reads them; rollsOf samples by them)
const withW = (c, fr) => { if (!c.w) return fr; const a = rlo(c.t), z = rhi(c.t), s = rwT(c, c.t); for (let k = a; k <= z; k++) fr.push(c.w[k] / s); return fr; };
// how this path moves HP and how likely it is, as plain numbers: new hp = base + HP slopes + roll slopes (ends are exact runs, in between is linear)
function response(r0, all, box, idle, c0, F, settled, eq) {
  let cw = 1; const vary = []; r0.rec.forEach((c, i) => { if (c.t < 0) { cw *= rw(c); return; } if (!c.w) { cw /= c.n; return; }
    if (c.kind !== 'ai') { cw *= c.w[c.v]; return; } const ps = all.map(r => r.rec[i].w[c.v]), a = Math.min(...ps), z = Math.max(...ps); if (z - a < 1e-9) cw *= z; else vary.push([i, eq && eq.i === i ? eq.g : c.v, (a + z) / 2, settled ? decAt(r0, i, c0) : null]); });
  const hg = [], rg = [], lo = j => rlo(r0.rec[j].t), near = (c, cb) => all.find(r => r.c.every((v, i) => v === c[i]) && r.cb.every(([j, v]) => v === (cb.has(j) ? cb.get(j) : lo(j))));
  box.forEach(([l, h], d) => { if (l === h) return; const v = r0.hp.map((_, i) => (i === d && r0.hp[i] > 0 ? 1 : 0)); if (!settled && !idle[d]) { const q = near(c0.map((x, i) => (i === d ? h : x)), new Map()); if (q) { hg.push([d, l, q.hp.map((x, i) => (x - r0.hp[i]) / (h - l))]); return; } } hg.push([d, l, v]); });
  for (const j of F) { const a = lo(j), z = rhi(r0.rec[j].t), e = r0.ev.find(x => x.pos === j && x.roll !== undefined && x.tab), v = r0.hp.map(() => 0);   // v = change from the first to the last roll, fr = how far each roll is along
    if (settled && e) v[e.roll] = e.res - e.z; else { const q = near(c0, new Map([[j, z]])); if (q) q.hp.forEach((x, i) => (v[i] = x - r0.hp[i])); }
    rg.push([a, z, v, j, withW(r0.rec[j], Array.from({length: z - a + 1}, (_, k) => (e && e.res !== e.z ? (e.res - e.tab[k]) / (e.res - e.z) : k / (z - a))))]); }
  return {cw, vary, base: r0.hp, hg, rg}; }
const isSack = n => (PLAN.sacks || []).some(x => toID(sname(x)) === toID(sname(n)));
// a branch too rare to follow, in the redo of a leaky case: flow() prices it like a path, with every AI pick on the way asked at the case's points.
// Priced at the box's low corner instead, a send-in made only inside the box costs 0 there and its share went missing (Brawly n8, 2026-11-27).
const cutOut = (r, i, j, box) => { let cw = 1; const vary = [], rg = []; for (let k = 0; k <= i; k++) { const c = r.rec[k], v = k === i ? j : c.v;
    if (c.t < 0) { cw *= rw(c); rg.push([rlo(c.t), rhi(c.t), null, k, c.w ? withW(c, Array.from({length: rhi(c.t) - rlo(c.t) + 1}, (_, q) => q / Math.max(1, rhi(c.t) - rlo(c.t)))) : null]); } else if (c.kind === 'ai' && c.w) vary.push([k, v, c.w[v], null]); else cw *= c.w ? c.w[v] : 1 / c.n; }
  return {end: 'cut', ptape: r.rec.slice(0, i).map(x => x.t).concat([j]), from: box, box, cw, vary, rg, hg: [], base: r.hp}; };
// the last-step events some case of the next step can ask about (line.js evTests), true/false on this path: only those keep branches apart
const evKey = o => { if (!PLAN.events) return ''; const T = LIN.evTests(PLAN, o.scope); if (!T.length) return ''; const at = {me: NAMES.slice(0, N1).indexOf(o.me), foe: N1 + NAMES.slice(N1).indexOf(o.foe)}, ix = n => (n === 'me' ? at.me : n === 'foe' ? at.foe : monIx(at, n, true));
  return '|ev ' + T.map(x => (LIN.evHolds(x, o.evt, ix, N1) ? 1 : 0)).join(''); };
// likely split points (only guesses, each is run): the HP / roll at which the mon's total damage in this path reaches its HP (or half of it)
const koHP = (r0, d) => { let t = 0; const out = []; for (const x of r0.ev || []) if (x.i === d) { t += x.d; out.push(t + 1, t + (r0.mx[d] >> 1) + 1); } return out; };
const koRolls = (r0, e, c) => { let t = 0; for (const x of r0.ev) if (x.i === e.roll) t += x.d; const left = c[e.roll] - (t - e.res), out = []; for (const lim of [left, left - (r0.mx[e.roll] >> 1)]) { const k = e.tab.findIndex(v => v < lim); if (k > 0) out.push(rlo(r0.rec[e.pos].t) + k); } return out; };
const INNER = +(process.argv.includes('--inner') ? process.argv[process.argv.indexOf('--inner') + 1] : 0), hal = (i, b) => { let f = 1, r = 0; for (i++; i > 0; i = Math.floor(i / b)) { f /= b; r += f * (i % b); } return r; };
const inner = (box, idle) => { const ds = box.map((b, i) => (b[1] - b[0] > 3 && !idle[i] ? i : -1)).filter(i => i >= 0); return !ds.length ? [] : Array.from({length: INNER || 12}, (_, k) => box.map((b, i) => (ds.includes(i) ? b[0] + Math.round((b[1] - b[0]) * (ds.length === 1 ? (k + 1) / ((INNER || 12) + 1) : hal(k, [2, 3, 5, 7, 11, 13][ds.indexOf(i) % 6]))) : b[0]))); };
// In a case that holds about 1% of fights or more, a dice path too rare to explore (under the case's floor, but at least a tenth of it) is
// finished instead of dropped: it runs once on the likeliest choices after its cut point and its outcome carries the branch's whole weight.
// When that outcome is one the case already reaches (a sure kill whose double crit splits at a Focus Sash line), its share lands there; a lone
// one is still pruned as too rare at the next step, and a finished branch never adds a death. Deeper, smaller cases and tinier paths are still
// dropped: finishing those made Roxanne's tree 68% slower for 14 points of too rare (the merges are the fix there). Line plans with the AI
// model only; --no-finish turns it off, --finish-share N moves the path cap (floor / N), --finish-top N the case cap (floor at most N x eps).
const FINISH = () => MODE === 'model' && !!(PLAN && PLAN.cases) && !process.argv.includes('--no-finish'), FINISH_SHARE = +arg('finish-share', 10), FINISH_TOP = +arg('finish-top', 100);
function pop(cs, it) {   // one path of one case; cs: {snap}; returns sibling paths to visit, the outcome, or a failing leaf
  const stack = [], out = [], cuts = [], tape0 = it.tape; let fail = null, cut = 0;   // tape0: without the picks pinned below (a split half pins its own)
  let ALL = null; const aiW = (c, v) => { if (!ALL || !c.w || MODE !== 'model') return 1; const i = cur.rec.indexOf(c), ws = ALL.map(r => (r.rec[i] && r.rec[i].w ? r.rec[i].w[v] : 1)), a = Math.max(...ws); return a - Math.min(...ws) < 1e-9 ? a : Math.max(a, 0.05); };
  const wOf = (c, v) => (c.t < 0 ? rw(c) : c.kind === 'ai' ? aiW(c, v) : c.w ? c.w[v] : 1 / c.n);   // AI picks count as 1 here: their odds can differ at other HPs
  let E = null; const sib = (i, ch, can) => { let pre = 1, est = 1; for (let k = 0; k < i; k++) { const c = cur.rec[k]; pre *= wOf(c, c.v); est *= c.kind === 'ai' ? (c.w ? c.w[c.v] : 1) : wOf(c, c.v); }
    for (let j = 0; j < ch.n; j++) if (j !== ch.v && (!can || can(j))) { const w = pre * wOf(ch, j); if (w < (it.min || 0)) { const mass = est * (ch.kind === 'ai' ? (ch.w ? ch.w[j] : 1) : wOf(ch, j)); if (FINISH() && !it.inner && w * FINISH_SHARE >= (it.min || 0) && (it.min || 0) <= FINISH_TOP * EPS) { stack.push({tape: cur.rec.slice(0, i).map(x => x.t).concat([j]), box: it.box, from: 1e9, min: it.min, fin: mass}); continue; } cut += mass; if (it.inner && MODE === 'model') cuts.push(cutOut(cur, i, j, it.box)); continue; } stack.push({tape: cur.rec.slice(0, i).map(x => x.t).concat([j]), box: it.box, from: i + 1, min: it.min, peq: E && i > E.i ? E : null}); } }; let cur;
  // AI picks made before any damage roll: their odds at every HP corner of the box (null = cannot tell, keep all)
  const early = (i, ch) => { if (MODE !== 'model' || ch.kind !== 'ai' || !ch.w || cur.rec.slice(0, i).some(x => x.t < 0)) return null; const ws = [ch.w]; for (const c of corners(it.box).slice(1).concat(INNER || it.inner ? inner(it.box, it.box.map(() => false)) : [])) { const w = aiOdds(cs.snap, c, cur, i); if (!w) return null; ws.push(w); } return j => ws.some(w => w[j] > 0); };
  // two halves of roll f: lo..a and z..hi; the alternatives of choices before it are pushed once, here
  const splitRoll = (f, a, z) => { const e0 = it.peq || (cur.eq && cur.eq.g && cur.eq.i >= it.from && cur.eq.i < f ? cur.eq : null); E = e0; const rt = cur.rec[f].t, base = tape0.slice(); while (base.length < f) base.push(cur.rec[base.length].t); for (let i = it.from; i < f; i++) { const ch = cur.rec[i]; if (ch.t >= 0) { const ok = early(i, ch); sib(i, ch, !it.peq && e0 && e0.i === i ? j => !e0.g.includes(j) && (!ok || ok(j)) : ok); } }
    for (const t0 of EXACT ? [...Array(cur.rec[f].n).keys()] : [rng(rlo(rt), a, rt <= -WIDE), rng(z, rhi(rt), rt <= -WIDE)]) { const t = base.slice(); t[f] = t0; stack.push({tape: t, box: it.box, from: Math.max(it.from, f + 1), min: it.min, peq: e0, fin: it.fin ? it.fin * rwT(cur.rec[f], t0) / rwT(cur.rec[f], rt) : undefined}); } };
  const dv0 = DIVOK; DIVOK = true; try { do {
    const r0 = run(cs.snap, it.box.map(b => b[0]), it.tape, new Map()), s0 = sig(r0); cur = r0;
    // the path's tape does not fit this corner (it was taped where an earlier pick or roll went another way): halve the box, a single point opens nothing (like an infeasible path)
    if (r0.end === 'DIVERGED') { STAT.diverged = (STAT.diverged || 0) + 1; const d = it.box.map((b, i) => [b[1] - b[0], i]).filter(x => x[0] > 0).sort((a, b) => b[0] - a[0]); if (d.length) { const i = d[0][1]; for (const b of splitBox(it.box, i, Math.floor((it.box[i][0] + it.box[i][1] + 1) / 2))) stack.push({tape: tape0, box: b, from: it.from, min: it.min, peq: it.peq, fin: it.fin}); } continue; }
    // the AI's likeliest pick at this corner is the default: pin it, so every other HP of the box follows the same path
    { let k = -1; r0.rec.forEach((x, i) => { if (x.kind === 'ai') k = i; }); if (k >= it.tape.length) it = Object.assign({}, it, {tape: it.tape.concat(r0.rec.slice(it.tape.length, k + 1).map(x => x.t))}); }
    const idle = it.box.map((b, i) => b[0] < b[1] && (i < N1 || MODE === 'any') && !EXACT && r0.act.every(x => x[i] === false) && r0.hp[i] === b[0] && r0.hp[i] > 0);
    const C = corners(it.box.map((b, i) => (idle[i] ? [b[0], b[0]] : b)));
    const F = r0.rec.map((c, i) => (c.t < 0 ? i : -1)).filter(i => i >= 0);
    let combos = [[]]; for (const f of F) combos = combos.flatMap(c => [[...c, [f, rlo(r0.rec[f].t)]], [...c, [f, rhi(r0.rec[f].t)]]]);
    const all = []; let bad = null; const B = USE_BOUNDS && !EXACT ? settle(r0, it.box, idle) : null; STAT.paths++; if (B) STAT.settled++;
    // the KO threshold lies inside this path's range: split there at once (a KO always changes the situation; splitting is always allowed)
    if (!B && KO && !EXACT && USE_BOUNDS && !process.argv.includes('--no-ko-split')) { const [a, b] = it.box[KO.i], cutAt = !idle[KO.i] ? (a <= KO.hi && b > KO.hi ? KO.hi + 1 : a <= KO.lo && b > KO.lo ? KO.lo + 1 : 0) : 0;
      if (cutAt) { for (const bx of splitBox(it.box, KO.i, cutAt)) stack.push({tape: tape0, box: bx, from: it.from, min: it.min, peq: it.peq, fin: it.fin}); continue; }
      if (!idle[KO.i] && KO.free === 0 && KO.q && KO.q.tab) { const left = a - (KO.hi - KO.q.hi), k = KO.q.tab.findIndex(v => v < left), f = KO.q.pos, rt = r0.rec[f].t; if (k > 0 && rt < 0) { splitRoll(f, rlo(rt) + k - 1, rlo(rt) + k); continue; } } }
    if (B && !VERIFY && B.cornersToo && !B.aiRoll) combos = [combos[0]];
    let fast = null; if (B && !VERIFY && B.cornersToo && MODE === 'model' && !r0.hpr && !process.argv.includes('--full-corners')) { fast = [r0]; r0.c = C[0]; r0.cb = combos[0]; const seen = new Set();
      for (const c of C) { for (const cb of combos) { let hk = c.slice(), q = new Map(); for (const x of r0.ev) { if (x.roll !== undefined) q.set(x.roll, [...(q.get(x.roll) || []), (cb.find(z => z[0] === x.pos) || [0, -1])[1] === rlo(r0.rec[x.pos].t) ? x.res : x.z]); else if (x.i >= 0) { const d = (q.get(x.i) || []).shift(); hk[x.i] = Math.max(0, hk[x.i] - (d === undefined ? x.d : d)); } } hk = (B.aiRoll ? hk : c).join() + (B.aiRoll ? '|' + c : ''); if (seen.has(hk)) continue; seen.add(hk); if (c === C[0] && cb === combos[0]) continue;
        const rec = r0.rec.map((x, i) => { if (x.kind !== 'ai' || !fast) return x; const w = aiOdds(cs.snap, c, r0, i, cb, B ? decAt(r0, i, C[0]) : null); if (!w) { fast = null; return x; } return Object.assign({}, x, {w}); }); if (!fast) break; fast.push({rec, c, cb, hp: r0.hp, feasible: rec.every(r => !r.w || r.w[r.v] > 0)}); } if (!fast) break; } }
    if (fast) all.push(...fast); else if (B && !VERIFY && !B.cornersToo) (r0.c = C[0], r0.cb = combos[0], all.push(r0)); else for (const c of C) { for (const cb of combos) { const r = c === C[0] && cb.every(x => x[1] === rlo(r0.rec[x[0]].t)) ? r0 : run(cs.snap, c, it.tape, new Map(cb)); r.c = c; r.cb = cb; all.push(r); if (sig(r) !== s0) { bad = {c, cb}; break; } } if (bad) break; }
    if (VERIFY && B) { const full = r0.hp.map((_, i) => (idle[i] ? it.box[i] : [Math.min(...all.map(r => r.hp[i])), Math.max(...all.map(r => r.hp[i]))]));
      if (B.cornersToo && bad && C.some(c => sig(run(cs.snap, c, it.tape, new Map(combos[0]))) !== s0)) STAT.caught = (STAT.caught || 0) + 1; else if (bad || JSON.stringify(full) !== JSON.stringify(B)) { STAT.mism++; if (STAT.mism < 4) process.stderr.write('BOUNDS MISMATCH ' + JSON.stringify({bad, B, full, box: it.box, rec: r0.rec.map(x => x.label)}) + '\n'); } else STAT.verified++; }
    if (bad) {   // roll first (same HP corner, other roll values change the structure?), else split the HP box along the differing dim
      const sameHP = bad.c.every((v, i) => v === C[0][i]);
      const atBad0 = sameHP ? null : sig(run(cs.snap, bad.c, it.tape, new Map()));
      if (F.length && (sameHP || atBad0 === s0)) { // flip rolls one at a time to find the one that changes the structure, then binary-search its flip point
        let f = F[0], fixedv = new Map(); for (const [g, v] of bad.cb) { const t = new Map(fixedv); t.set(g, v); if (sig(run(cs.snap, bad.c, it.tape, t)) !== s0) { f = g; break; } fixedv = t; }
        const rt = r0.rec[f].t; let a = rlo(rt), z = rhi(rt); const at = v => { const t = new Map(fixedv); t.set(f, v); return sig(run(cs.snap, bad.c, it.tape, t)) === s0; };
        { const e = r0.ev.find(x => x.pos === f && x.tab); for (let gs = e ? koRolls(r0, e, bad.c, C[0]) : []; gs.length && z - a > 1;) { const m = gs.shift(); if (m > a && m < z) { if (at(m)) a = m; else z = m; if (z - a > 1 && m - 1 > a && m === z) { if (at(m - 1)) a = m - 1; else z = m - 1; } } } }
        while (z - a > 1) { const m = (a + z) >> 1; if (at(m)) a = m; else z = m; }
        splitRoll(f, a, z);
        continue; }
      const dims = it.box.map((x, i) => [x[1] - x[0], i]).filter(x => x[0] > 0 && !idle[x[1]]).sort((a, b) => b[0] - a[0]);
      if (!dims.length) throw new Error('structure differs on one HP point with no roll to unfold');
      let i = dims.map(x => x[1]).find(d => bad.c[d] !== C[0][d]); if (i === undefined) i = dims[0][1];
      // flip point along dim i: walk from the good corner towards the bad one, dim by dim
      let g = C[0].slice(), cut = null; for (const [, d] of dims) { if (bad.c[d] === g[d]) continue; const h = g.slice(); h[d] = bad.c[d]; if (sig(run(cs.snap, h, it.tape, new Map())) !== s0) { i = d; let a = g[d], z = h[d]; const same = m => { const q = g.slice(); q[d] = m; return sig(run(cs.snap, q, it.tape, new Map())) === s0; }; for (const m of koHP(r0, d)) if (m > a && m < z) { if (same(m)) a = m; else { z = m; if (m - 1 > a) { if (same(m - 1)) a = m - 1; else z = m - 1; } } } while (z - a > 1) { const m = (a + z) >> 1; if (same(m)) a = m; else z = m; } cut = z; break; } g = h; }
      const mid = cut !== null ? cut : Math.floor((it.box[i][0] + it.box[i][1] + 1) / 2); for (const b of splitBox(it.box, i, mid)) stack.push({tape: tape0, box: b, from: it.from, min: it.min, peq: it.peq, fin: it.fin}); continue;
    }
    // the AI's odds inside the box too: a pick can be impossible at every corner and likely in the middle (a kill that is sure at one end and hopeless at the other)
    const pre = r0.rec.findIndex(x => x.t < 0), aiPre = r0.rec.map((x, i) => (x.kind === 'ai' && x.w && (pre < 0 || i < pre) ? i : -1)).filter(i => i >= 0);
    if (MODE === 'model' && !EXACT && aiPre.length && (INNER || it.inner)) for (const c of inner(it.box, idle)) { const rec = r0.rec.slice(); let okk = true; for (const i of aiPre) { const w = aiOdds(cs.snap, c, r0, i); if (!w) { okk = false; break; } rec[i] = Object.assign({}, rec[i], {w}); } if (okk) all.push({rec, c, cb: [], hp: r0.hp, feasible: rec.every(r => !r.w || r.w[r.v] > 0)}); }
    // and at the points where flow() saw the AI make a pick that no path of a leaky case follows (it.hint: HP and the choices up to the pick, rolls
    // included). Send-ins come after the damage rolls, so a send-in that only happens inside the box was never pushed and its fights were lost
    // (Brawly sends Poliwhirl at Masquerain 14, Hitmontop at 43 and Combusken only at 32-42; 88.6% of that node, 2026-11-27).
    if (MODE === 'model' && !EXACT && it.hint) for (const h of it.hint) { const n = h.tape.length, x = r0.rec[n]; if (!x || x.kind !== 'ai' || !x.w || !h.hp.every((v, d) => v >= it.box[d][0] && v <= it.box[d][1]) || !r0.rec.slice(0, n).every((y, j) => (y.t >= 0 ? y.v === h.tape[j] : h.tape[j] >= rlo(y.t) && h.tape[j] <= rhi(y.t)))) continue;
      const cb = h.tape.map((v, j) => [j, v]).filter(([j]) => r0.rec[j].t < 0), rec = r0.rec.slice(); let okk = true; for (let i = 0; i <= n && okk; i++) if (rec[i].kind === 'ai' && rec[i].w) { const w = aiOdds(cs.snap, h.hp, r0, i, cb); if (w) rec[i] = Object.assign({}, rec[i], {w}); else okk = false; }
      if (okk) all.push({rec, c: h.hp, cb, hp: r0.hp, feasible: rec.every(r => !r.w || r.w[r.v] > 0)}); }
    // accepted: push the sibling choices
    // an AI pick nobody makes at any corner opens nothing: no siblings with 0 odds everywhere, no dice below an impossible pick
    let eq = r0.eq && r0.eq.g && (r0.eq.i >= it.from || it.peq) && all.every(r => r.eq === undefined || (r.eq && r.eq.i === r0.eq.i && String(r.eq.g) === String(r0.eq.g))) ? r0.eq : null;
    if (it.peq) { if (eq && eq.i === it.peq.i && String(eq.g) === String(it.peq.g)) {} else { eq = null; for (const j of it.peq.g) if (j !== r0.rec[it.peq.i].v && !(MODE === 'model' && r0.rec[it.peq.i].w && !(Math.max(...all.map(r => (r.rec[it.peq.i] && r.rec[it.peq.i].w ? r.rec[it.peq.i].w[j] : 1))) > 0))) { const t = it.tape.slice(); t[it.peq.i] = j; stack.push({tape: t, box: it.box, from: it.from, min: it.min}); } } }
    E = eq; const inEq = (i, j) => eq && eq.i === i && eq.g.includes(j);
    if (eq) { STAT.merged = (STAT.merged || 0) + 1; for (const r of all) { const c = r.rec[eq.i]; if (c && c.w) { r.rec = r.rec.slice(); r.rec[eq.i] = Object.assign({}, c, {w: c.w.map((x, j) => (j === c.v ? eq.g.reduce((y, q) => y + c.w[q], 0) : eq.g.includes(j) ? 0 : x))}); r.feasible = r.rec.every(x => !x.w || x.w[x.v] > 0); } } }
    const maxw = (i, j) => Math.max(...all.map(r => (r.rec[i] && r.rec[i].w ? r.rec[i].w[j] : 1))); let dead0 = r0.rec.length; ALL = all;
    if (MODE === 'model') for (let i = 0; i < r0.rec.length; i++) if (r0.rec[i].kind === 'ai' && r0.rec[i].w && !(maxw(i, r0.rec[i].v) > 0)) { dead0 = i + 1; break; }
    for (let i = it.from; i < Math.min(dead0, r0.rec.length); i++) { const ch = r0.rec[i]; if (ch.t < 0) continue; sib(i, ch, inEq(i, ch.v) ? j => !inEq(i, j) && !(MODE === 'model' && ch.w && !(maxw(i, j) > 0)) : MODE === 'model' && ch.kind === 'ai' && ch.w ? j => maxw(i, j) > 0 : null); }
    if (!all.some(r => r.feasible)) continue;
    const wt = r => r.rec.reduce((a, c) => a * (c.t < 0 ? rw(c) : c.kind === 'ai' && MODE === 'any' ? 1 : c.w ? c.w[c.v] : 1 / c.n), 1), w = Math.max(...all.filter(r => r.feasible).map(wt));
    const hull = B && !VERIFY ? B : r0.hp.map((_, i) => { if (idle[i]) return it.box[i]; let lo = 1e9, hi = -1; for (const r of all) { lo = Math.min(lo, r.hp[i]); hi = Math.max(hi, r.hp[i]); } return [lo, hi]; });
    const why = r0.rec.filter(c => c.label && c.t >= 0).map(c => c.label);
    const nd = r0.dead.filter(n => it.box[NAMES.indexOf(n)][1] > 0), bad0 = nd.length || r0.end === 'LOSS', hurt = r0.end === 'LOSS' || nd.some(n => !isSack(n));
    if (it.fin && bad0) { cut += it.fin; continue; }   // a finished branch never adds a death or a loss: it stays not followed
    if (bad0) fail = {w, dead: r0.end === 'LOSS' ? ['LOSS'] : nd, end: r0.end, why, from: it.box, tape: r0.rec.map(x => x.t)};
    if (hurt && MODE === 'any') continue; if (MODE === 'any') fail = null;
    out.push(Object.assign({evt: r0.evt, key: r0.key, end: r0.end, box: hull, w, rep: {tape: it.tape, hp: C[0]}, me: r0.me, foe: r0.foe, why, ptape: r0.rec.map(x => x.t), from: it.box, nd: bad0 ? fail.dead : null}, MODE === 'model' ? response(r0, all, it.box, idle, C[0], F, B && !VERIFY, eq) : null));
    if (it.fin) Object.assign(out[out.length - 1], {w: it.fin, cw: it.fin, vary: [], fin: 1});
  } while (false); } finally { DIVOK = dv0; }
  if (it.inner) for (const x of stack) { x.inner = 1; x.hint = it.hint; }
  // sortByTape's key, built here (off the main thread): the outs' ptape and box never change after this
  for (const o of out) o.sk = JSON.stringify([o.ptape, o.box]); for (const o of cuts) o.sk = JSON.stringify([o.ptape, o.box]);
  return {push: stack, out, fail, cut, cuts};
}

// ---------- worker pool: one task = one path (pop), one representative snapshot (rep), probe points (probe), --tree replays (reps) or facts ----------
// snapshot ids in AI cache keys: the content id the main thread sends with a task (the same in every worker), else a local number
const SNAPS = new Map(), SIDG = new Map(), sidOf = snap => { const g = SIDG.get(snap); if (g !== undefined) return g; if (!SID.has(snap)) SID.set(snap, SID.size); return SID.get(snap); };
// live heap of this thread after a full GC: the warm server's memory check, so garbage V8 has not collected yet never counts
const engMem = () => (ENG && ENG.memBytes ? ENG.memBytes(!WORKER) : 0);   // the engine's native memory (its states; the main thread counts the process-wide stores once)
// FLOWSAB: the bytes of flow()'s point buffers (placePoints: SharedArrayBuffers, which V8 leaves out of its external-memory count) it has not
// collected yet; a FinalizationRegistry takes each one off once V8 has collected it. The memory guard adds them, as external_memory did before
// (usedMem; after liveMem's GC, over() reads it once that GC's registry callbacks have run: regSentinel / regSettle)
let FLOWSAB = 0; const SABFR = new FinalizationRegistry(n => { if (typeof n === 'number') FLOWSAB -= n; else n.done = 1; });   /* n: bytes, or a sentinel (regSettle) */
// RECSAB: the same for the outs' record buffers (outrec.js: one per worker result, kept by STORE and the request's outs; a STORE entry evicted or
// cleared lets them go). recvRec: a result's records as they arrive (strings interned); recvOuts: its outs and cut outs as record handles (CHECK:
// each record against the object the worker made it from)
let RECSAB = 0; const RECFR = new FinalizationRegistry(n => { if (typeof n === 'number') RECSAB -= n; else n.done = 1; }), recBytes = buf => { RECSAB += buf.byteLength; RECFR.register(buf, buf.byteLength); };
const recvRec = X => { OR.intern(X.S); recBytes(X.R.buffer); return X; };
// a registry's callbacks run after its GC, in one later task per registry (none had run 4 ms after a GC, all by ~500 ms), so FLOWSAB / RECSAB
// read just after a GC still count buffers it freed. regSentinel() registers an object in each registry and drops it, just before a GC; that
// GC clears it with the buffers, and its callback runs in the same cleanup as theirs: regSettle() waits for both (at most 2 s)
const regSentinel = () => { const t = [{done: 0}, {done: 0}]; { let a = {}, b = {}; SABFR.register(a, t[0]); RECFR.register(b, t[1]); a = b = null; } return t; };
const regSettle = async t => { for (const t0 = Date.now(); !(t[0].done && t[1].done) && Date.now() - t0 < 2000; ) await new Promise(r => setTimeout(r, 5)); };
const recvOuts = (RX, x, pure, outs, pc, co) => { for (let i = 0; i < x.offs.length; i++) { const b = x.offs[i], o = x.out ? x.out[i] : null; if (o) OR.checkRec(RX.R, RX.S, RX.K, b, o); if (pure) pure.push(OR.handle(RX, b, o)); outs.push(OR.handle(RX, b, o && {...o, rep: {...o.rep}})); }
  for (let i = 0; i < x.coffs.length; i++) { const b = x.coffs[i], o = x.cuts ? x.cuts[i] : null; if (o) OR.checkRec(RX.R, RX.S, RX.K, b, o); pc.push(OR.handle(RX, b, o)); if (co) co.push(OR.handle(RX, b, o && {...o})); } };
const usedMem = () => { const h = require('v8').getHeapStatistics(); return h.used_heap_size + (h.external_memory || 0) + engMem() + FLOWSAB + RECSAB; };   // before a GC: at least the live size
let GCF = null; const liveMem = () => { if (!GCF) { if (typeof global.gc === 'function') GCF = global.gc; else { require('v8').setFlagsFromString('--expose-gc'); GCF = require('vm').runInNewContext('gc'); } }
  GCF(); const h = require('v8').getHeapStatistics(); return h.used_heap_size + (h.external_memory || 0) + engMem(); };   // (+ FLOWSAB: over)
const LOCALMS = 250, STEAL = WORKER && WT.workerData.steal ? new Int32Array(WT.workerData.steal) : null; let LASTAI = 0;
// one path task, then (m.local) its follow-ups depth-first on this worker: each finished path is a sub-result with its own box (cuts are per box)
function popLocal(snap, it0) { const T0 = now(), sub = [], st = [it0], push = [];
  while (st.length) { const it = st.pop(), r = pop({snap}, it); sub.push({box: it.box, out: r.out, fail: r.fail, cut: r.cut, cuts: r.cuts});
    if (FRESH.length && now() - LASTAI > 40) { LASTAI = now(); WT.parentPort.postMessage({interim: 1, ai: FRESH.splice(0)}); }   // other workers get new AI answers while this one goes on
    if (now() - T0 < LOCALMS && !(STEAL && Atomics.load(STEAL, 0))) for (const x of r.push) st.push(x); else for (const x of r.push) push.push(x); }
  return {sub, push}; }
// a representative replay: the next step's snapshot, its content id and its description (descMemo's: same restore, same descOf)
const repOut = (snap, q) => { const s = run(snap, q.hp, q.tape, new Map(), true).snap; if (!s) return {snap: s}; let desc = null; try { desc = descOf(FASTRS ? SN.template(s).b : SN.restore(s)); } catch (e) { desc = null; } const sid = snapId.raw(s);
  if (ENG && FASTRS) ENG.preload(s, sid + '|', () => { const t = SN.TPL.get(s); return t && t.b; });   /* the engine state of the next step's snapshot for every worker (its template is restored here already) */ return {snap: s, sid, desc}; };
function doTask(m) { FACT = m.act || null; if (m.eps !== undefined) EPS = m.eps;   /* the request's eps: a warm server's workers start with their own (pop's finish gate reads it) */ if (m.snap && !m.once) SNAPS.set(m.cid, m.snap); const snap = m.once ? m.snap : SNAPS.get(m.cid), r1 = RUNS;   /* once: a snapshot used by this task only */
  if (SID.size > 4000 || SIDG.size > 4000 || CACHE.size > 60000) { SID.clear(); SIDG.clear(); CACHE.clear(); AIW.clear(); }   // a long-lived server editing one plan: bound the AI caches
  if (m.sid !== undefined) SIDG.set(snap, m.sid);
  const res = m.probe ? {probs: m.probe.map(q => { const pr = () => { PROBE = q.tape.length; PROBED = null; try { run(snap, q.hp, q.tape, new Map()); } finally { PROBE = -1; } return PROBED; }; return !q.tape.length && ENG ? ENG.turnPick(snap, sidOf(snap), SIDG.has(snap), q.hp, pr) : pr(); })} : m.facts ? {facts: factsOf(snap, m.facts)} : m.reps ? {reps: m.reps.map(([hp, tape, act, rollv, wantSnap, tok]) => { try { const x = replay1(tok || snap, hp, tape, act, rollv, wantSnap, snap); if (x && x.snap) x.sid = snapId.raw(x.snap); return x; } catch (e) { return {err: 1}; } })} : m.rep ? repOut(snap, m.rep) : m.local ? popLocal(snap, m.it) : pop({snap}, m.it); if (m.once) SIDG.delete(snap); if (!m.probe && !m.facts && !m.reps && !m.rep) OR.packResult(res);   /* a path task's outs as records */ return Object.assign(res, {id: m.id, runs: RUNS - r1}, FRESH.length ? {ai: FRESH.splice(0)} : null); }
if (WORKER) { WT.parentPort.on('message', m => { if (m.mem && m.cheap) { WT.parentPort.postMessage({mem: usedMem()}); return; } if (m.mem) { if (m.trim) { SNAPS.clear(); SN.TPL.clear(); RUNM.clear(); snapId.clear(); SIDG.clear(); if (m.trim > 1) { CACHE.clear(); AIMEMO.clear(); } if (ENG && ENG.trim) ENG.trim(m.trim); } WT.parentPort.postMessage({mem: liveMem()}); return; }   /* trim: between requests, before the server's memory check */ if (m.ai) { for (const [k, v] of m.ai) putAI(k, v); return; } if (m.plan) { setPlan(m.plan, m.mode); if (!m.keep) SNAPS.clear(); return; }
  try { WT.parentPort.postMessage(doTask(m)); } catch (e) { WT.parentPort.postMessage({id: m.id, err: e.stack}); } }); }
let POOL = null;
function makePool(n) { if (SERVE) n = JOBS;   // the warm server's pool is sized from the machine (lock.js jobs()), whatever its callers ask
  if (!SHM && !NOSHARE) { SHM = AISH.create(19, 256 << 20); SHT = AISH.attach(SHM); }   // one table per process (a new pool after an error attaches the same one)
  const SAB = new SharedArrayBuffer(4), STL = new Int32Array(SAB), ws = []; for (let k = 0; k < n; k++) { const w = new WT.Worker(__filename, {argv: process.argv.slice(2), workerData: {plan: PLAN, steal: SAB, aish: SHM}}); w.load = 0; w.has = new Set(); ws.push(w); }
  const P = {ws, q: [], cb: new Map(), nid: 0, home: new Map(), burst: 0};   // burst: a higher cap for a step's rep replays, handed out at once   // home: case id -> the worker that took its first task
  // a free worker takes the newest task, or among the 16 newest one of a case it already holds (its snapshot template, AI and odds caches)
  // ... first a follow-up of a task it ran itself (pref: the split halves and siblings of its own paths repeat its runs: run memo hits)
  const take = w => { const q = P.q; if (P.burst) return q.pop();   /* a step's reps: strictly newest first, the first kid's on the first worker */ for (let i = q.length - 1, k = 0; i >= 0 && k < 16; i--, k++) if (q[i].pref === w || (q[i].pref === null && P.home.get(q[i].msg.cid) === w)) return q.splice(i, 1)[0]; for (let i = q.length - 1, k = 0; i >= 0 && k < 16; i--, k++) if (w.has.has(q[i].msg.cid)) return q.splice(i, 1)[0]; return q.pop(); };
  // STEAL: set while a worker is idle and nothing is queued, so workers running follow-ups locally hand them back
  P.steal = () => { const v = !P.q.length && ws.some(w => w.load === 0) ? 1 : 0; if (Atomics.load(STL, 0) !== v) Atomics.store(STL, 0, v); };
  P.pump = h => { while (P.q.length) { let w = ws.reduce((a, b) => (b.load < a.load ? b : a)); if (h && h.load < 2 && h.load <= w.load) w = h; if (w.load >= (w.local ? 1 : P.burst || 2)) { P.steal(); return; } const m = take(w); w.load++; w.local = !!m.msg.local; if (!P.home.has(m.msg.cid)) P.home.set(m.msg.cid, w);
    const msg = Object.assign({}, m.msg); if (msg.once) msg.snap = m.snap; else if (!w.has.has(msg.cid)) { msg.snap = m.snap; w.has.add(msg.cid); } P.cb.set(msg.id, m.done); w.postMessage(msg); } P.steal(); };
  for (const w of ws) { w.on('message', r => { if (r.mem !== undefined) { if (w.memOk) w.memOk(r.mem); return; } if (!r.interim) { w.load--; if (!w.load) w.local = false; } if (r.ai) { for (const o of ws) if (o !== w) o.postMessage({ai: r.ai}); }   /* --tree's replays run on the workers too (replayMany), so the main thread keeps none of these answers */ if (r.interim) return; const f = P.cb.get(r.id); P.cb.delete(r.id); P.cur = w; try { f(r); } finally { P.cur = null; } P.pump(w); }); w.on('error', e => { console.error(e); process.exit(1); }); }
  P.plan = (plan, mode) => { P.q = []; P.home.clear(); if (SHT) { const st = SHT.stats(); if (st.full || st.bytes > st.cap / 2) SHT.reset(); }   /* between requests: no thread reads it now */ for (const w of ws) { w.has.clear(); w.postMessage({plan, mode}); } };
  P.planKeep = (plan, mode) => { for (const w of ws) w.postMessage({plan, mode, keep: 1}); };   // same CORE (tryAt's options): workers keep their snapshots
  P.mem = (trim = 0, cheap = 0) => { if (trim) for (const w of ws) w.has.clear(); return Promise.all(ws.map(w => new Promise(ok => { const t = setTimeout(() => ok(0), 5000); w.memOk = v => { clearTimeout(t); w.memOk = null; ok(v); }; w.postMessage({mem: 1, trim, cheap}); }))); };   // each worker's live heap
  P.task = (msg, snap, done, owner) => { msg.id = P.nid++; P.q.push({msg, snap, done, pref: P.cur || null, owner}); };   // owner: the runAll that queued it (a stop drops only its own)
  return P; }
function runAll(seedTasks, stop) {   // seedTasks: [{msg, snap, done(r) -> more tasks}]
  if (!POOL) { const st = seedTasks.slice(); while (st.length && !stop()) { const t = st.pop(); const r = doTask(Object.assign({}, t.msg, {snap: t.snap})); RUNS -= r.runs; st.push(...t.done(r)); } return Promise.resolve(); }
  // the pool it started on: after an abort, out() replaces POOL while results of the old one may still come back; acting on POOL then
  // queued the old request's follow-ups on the new request's pool, and a stop or an error there emptied that pool's queue under the
  // new request, which then waited forever with every thread idle (the editor's spinner, 2026-11-29)
  const pool = POOL; return new Promise((ok, no) => { let open = 0; const me = {}; const add = t => { open++; pool.task(t.msg, t.snap, r => { open--; if (pool.dead) return; if (r.err) { pool.q = pool.q.filter(x => x.owner !== me); return no(new Error(r.err)); } const more = t.done(r); if (stop()) pool.q = pool.q.filter(x => x.owner !== me || (open--, false)); else more.forEach(add); if (!open) ok(); }, me); };   /* a stop drops this runAll's queued tasks only: the pipelined path runs flow's and the redo's runAlls beside it */
    seedTasks.forEach(add); if (!open) ok(); else pool.pump(); });
}
// runAll for seed tasks that come in while it runs (a step's cases, each as soon as its snapshot is in): add(t) queues t at once, seal()
// after the last; done resolves once sealed with every task in. A stop drops this run's queued tasks and the ones added after it, as
// runAll's stop does, and nothing of another run
function runOpen(stop) { let open = 0, sealed = false, stopped = false, ok = null, no = null; const me = {}, done = new Promise((a, b) => { ok = a; no = b; }), fin = () => { if (sealed && !open) ok(); };
  const pool = POOL;   // bound to its pool, as runAll is: after an abort out() replaces POOL and a dead pool's late results must not act on the new one
  const add = t => { if (stopped) return; open++; pool.task(t.msg, t.snap, r => { open--; if (pool.dead) return; if (r.err) { pool.q = pool.q.filter(x => x.owner !== me); return no(new Error(r.err)); } const more = t.done(r); if (stop()) { stopped = true; pool.q = pool.q.filter(x => x.owner !== me || (open--, false)); } else more.forEach(add); fin(); }, me); };
  return {add: t => { if (!stopped && stop()) stopped = true; add(t); pool.pump(); }, seal: () => { sealed = true; fin(); }, done}; }

function decide(snap, hp) { RUNS += 0; BAT = FASTRS ? SN.restoreFast(snap) : SN.restore(snap); mons(BAT).forEach((p, i) => { if (hp[i] > 0 && p.hp !== hp[i]) p.sethp(hp[i]); }); HPR = false; planMove(S.makeCtx(BAT, {warnings: new Set(), notes: []})); if (RULE) USED.add(PLAN.rules.indexOf(RULE)); return {a: ACT, hpr: HPR}; }
// ---------- counterexample replay: walk a chain of contributing steps from the real start with random rolls ----------
const FIRST_FAIL = !process.argv.includes('--all');
function confirm(f, tries = 400) {
  for (let t = 0; t < tries; t++) {
    const chain = [f.tape]; let c = f.cs; while (c.contrib) { const [par, tape] = c.contrib[Math.floor(rnd() * c.contrib.length)]; chain.unshift(tape); c = par; }
    let snap = c.snap, hp = c.box.map(b => b[0]); const logs = []; let r = null, ok = true; RND = true;
    try { for (let i = 0; i < chain.length; i++) { r = run(snap, hp, chain[i], new Map(), true); logs.push(`${i + 1}. ${r.a.replace(/^move (\d+) mega$/, 'mega').replace(/^move /, '')} | ` + r.rec.map(x => (x.kind === 'roll' || /^AI coin/.test(x.label) ? '' : x.label.replace(/ \d+\.\d%$/, ''))).filter(Boolean).join(', ') + ' -> ' + r.hp.map((h, j) => (h !== hp[j] ? NAMES[j] + ' ' + h : '')).filter(Boolean).join(', ')); if (!r.feasible) { ok = false; break; } if (r.end !== 'turn' || r.dead.length) { ok = i === chain.length - 1; break; } snap = r.snap; hp = r.hp; } } catch (e) { if (!/out of range/.test(e.message)) throw e; ok = false; } finally { RND = false; }
    if (ok && r && (r.dead.length || r.end === 'LOSS')) return logs;
  }
  return null;
}

// ---------- proof cache: a finished case (exact battle state, HP box, our action, mode) -> its outcomes. Strict key: the whole snapshot except
// the log's timestamps, so nothing is reused unless the state is identical. Disk copy is tied to a manifest of every file the process read.
const THINM = new Map(), PID = new WeakMap(), partId = a => { let i = PID.get(a); if (!i) PID.set(a, i = ++PIDN); return i; }; let PIDN = 0;
// Memos of the main thread's per-case work that are pure functions of content (prove1: cutOf, flow's fk, absorb's order). A case's HP points are
// never changed once made, so an array's key is the array: a kid's thinned points are THINM's array (the same object across requests while THINM
// keeps it), a split's filtered points get their source's key + the piece's box (the filter is a function of both)
const PSK = new WeakMap(), partsKey = a => PSK.get(a) || '#' + partId(a);
// FKM: flow's fk (sha of ck, p and the JSON of the points) by (ck, p, points key). CUTM: cutOf's value by the case's cutBy object (a store
// entry's, the same object across requests) and points key; BXP: the cut boxes parsed by their JSON key. ABSO: absorb's post-flow order of a
// case's outs by fk (ck gives the outs, fk their p and parts): the outs' pre-sort positions in sorted order. overCap drops them first.
const FKM = new Map(), CUTM = new WeakMap(), BXP = new Map(), ABSO = new Map(), MEMOMAX = 50000, ABSOMAX = 20000, ABSOLEN = 8e6, trimMemos = () => { FKM.clear(); BXP.clear(); ABSO.clear(); ABSO.len = 0; }; ABSO.len = 0;   // (ABSOLEN: positions kept, 32 MB)
// flow()'s new HP points per path (FLOWM keeps the same objects) are packed: n points of L whole HP values 0..65535 (H) and their weights (W),
// in order. ~32 B a point instead of ~200 B as {h, w} objects (brawly2 makes ~6M a run, all kept to the end). ptsOf: as {h, w} objects
const packed = p => !!p && p.H !== undefined, ptsOf = p => { if (!packed(p)) return p; const {n, L, H, W} = p, out = new Array(n); for (let i = 0; i < n; i++) { const h = new Array(L); for (let j = 0; j < L; j++) h[j] = H[i * L + j]; out[i] = {h, w: W[i]}; } return out; };
// flow()'s AI-decision points: number vectors of length m in first-seen order, two vectors the same when their join() strings are (the same
// numbers, NaN the same as NaN), each with a weight added in order and the point, roll combo and path (src) it came from first
const vtNew = m => ({m, n: 0, K: new Float64Array(16 * m), W: new Float64Array(16), Q: new Int32Array(16), R: new Int32Array(16), S: new Int32Array(16), HS: new Int32Array(16), T: new Int32Array(64).fill(-1)});
function vtAdd(t, v, w, qi, k, src) {
  const m = t.m; let h = -2128831035; for (let j = 0; j < m; j++) { const x = v[j], i = x | 0; h = Math.imul(h ^ (i === x ? i : 1515870810), 16777619); } h ^= h >>> 16; h = Math.imul(h, -2048144789); h ^= h >>> 13; h = Math.imul(h, -1028477387); h ^= h >>> 16;
  const T = t.T, mask = T.length - 1; let s = h & mask, x;
  while ((x = T[s]) >= 0) { if (t.HS[x] === h) { const K = t.K, b = x * m; let j = 0; for (; j < m; j++) { const a = K[b + j], c = v[j]; if (a !== c && (a === a || c === c)) break; } if (j === m) { t.W[x] += w; return x; } } s = (s + 1) & mask; }
  if (t.n === t.W.length) { const c = 2 * t.n, K = new Float64Array(c * m); K.set(t.K); t.K = K; for (const f of ['W', 'Q', 'R', 'S', 'HS']) { const a = new t[f].constructor(c); a.set(t[f]); t[f] = a; } }
  x = t.n++; const K = t.K, b = x * m; for (let j = 0; j < m; j++) K[b + j] = v[j]; t.W[x] = w; t.Q[x] = qi; t.R[x] = k; t.S[x] = src; t.HS[x] = h; T[s] = x;
  if (2 * t.n > T.length) { const T2 = new Int32Array(2 * T.length).fill(-1), m2 = T2.length - 1; for (let y = 0; y < t.n; y++) { let s2 = t.HS[y] & m2; while (T2[s2] >= 0) s2 = (s2 + 1) & m2; T2[s2] = y; } t.T = T2; }
  return x; }
const FLOWM = new LogMap(), DM = new Map(), descMemo = s => { const k = snapId(s); if (!DM.has(k)) { let d = null; try { d = descOf(FASTRS ? SN.restoreFast(s) : SN.restore(s)); } catch (e) { d = null; } DM.set(k, d); } return DM.get(k); };
const STORE = new LogMap(), USE_CACHE = !process.argv.includes('--no-cache') && !EXACT; let HITS = 0, MISSES = 0;
// the proof cache keeps the most recently used entries: a hit moves its entry to the end, and past SMAX the oldest go. It used to be cleared
// whole past 4000 entries, and brawly2 needs ~3800 per version, so after one edit the next save re-proved everything (~90 s).
let SDIRTY = 0; const SMAX = +process.env.RNB_PROVE_SMAX || Math.max(4000, Math.min(16000, Math.round(MEMCAP / 5e5))),   /* RNB_PROVE_SMAX: tests (evictions) */ storeGet = k => { const v = STORE.get(k); if (v !== undefined) STORE.touch(k, v); return v; }, storeSet = (k, v) => { STORE.set(k, v); SDIRTY++; while (STORE.size > SMAX) STORE.delete(STORE.keys().next().value); };
const CRYPTO = require('crypto'), sha = (...x) => CRYPTO.createHash('sha1').update(x.join('\u0000')).digest('base64');
const snapId = (() => { const M = new Map(), raw = s => (s.charCodeAt(0) === 1 ? s.slice(2, 30) : sha(s.replace(/\|t:\|\d+/g, '|t:|'))),   /* a walk token (engine/js/checker_run.js) carries its id */ f = s => { let h = M.get(s); if (!h) { M.set(s, h = raw(s)); if (M.size > 5000) M.clear(); } return h; }; f.clear = () => M.clear(); f.raw = raw; f.put = (s, h) => { if (!M.has(s)) { if (M.size > 5000) M.clear(); M.set(s, h); } }; return f; })();   /* raw: not kept; put: the id a worker worked out for a snapshot it made (replayMany) */
// rnbprove* files in tmpdir (caches, sockets, lock files, the server registry rnbprove.pids) are runtime state, not inputs: with rnbprove.pids in the
// manifest, every server start restarted the other warm servers and voided their disk cache (0 reused on every run, 2026-11-27).
const READ = new Set(); { const f0 = fs.readFileSync; fs.readFileSync = function (f, ...a) { if (typeof f === 'string' && !path.basename(f).startsWith('rnbprove')) READ.add(path.resolve(f)); return f0.call(this, f, ...a); }; }
const stamp = f => { try { const t = fs.statSync(f); return t.mtimeMs + ':' + t.size; } catch (e) { return 'x'; } };
const MANI = new Map(); const manifest = () => { for (const f of [...Object.keys(require.cache), ...READ]) if (!MANI.has(f)) MANI.set(f, stamp(f)); return [...MANI]; };
const changed = list => list.find(([f, m]) => stamp(f) !== m);

// ---------- prove ----------
// from = {turn, cases}: start at that step with those cases (tryAt), not at step 1
let CUTP = 1, BUDGET = 0, CID = 0, ABORT = false;   // ABORT: the warm server's client hung up mid-request (prove1 stops as if over budget)   // case ids: unique for the life of the process (workers keep snapshots by id across tryAt's options)
// flow's helpers (module level: a worker's flow task runs them too). prove1 resets rs (its seed), RSG (the rollsOf memo) and HALT (the halton memo) where they were made
let rs = 987654321 + 7919 * +arg('rs', 0); const rng01 = () => { rs = (Math.imul(rs, 1664525) + 1013904223) >>> 0; return rs / 4294967296; };
const seedBy = (...x) => { rs = parseInt(require('crypto').createHash('md5').update(x.join('|') + arg('rs', 0)).digest('hex').slice(0, 8), 16) >>> 0; };
const inBox = (h, b) => b.every((x, i) => h[i] >= x[0] && h[i] <= x[1]);
// an HP vector as a short string key, one UTF-16 unit per mon: same merges as h.join() when every entry is a whole number in 0..65535 (HP
// points); thin() falls back to join() for anything else (flow's probe points carry arrays)
const hkey = h => { let k = ''; for (let i = 0; i < h.length; i++) k += String.fromCharCode(h[i]); return k; }, small = h => { for (const x of h) if (!(typeof x === 'number' && x >= 0 && x <= 65535 && x % 1 === 0)) return false; return true; };
function thin(ps, n) {   // keep at most n weighted points, total weight unchanged (systematic resampling)
  if (ps.length <= n) return ps; const M = new Map(), kf = ps.every(q => small(q.h)) ? hkey : h => h.join(); for (const q of ps) { const k = kf(q.h), x = M.get(k); if (x) x.w += q.w; else M.set(k, {h: q.h, w: q.w}); } if (M.size <= n) return [...M.values()];
  ps = [...M.values()]; if (ps[0].h[0] >= 0) { const va = ps[0].h.map((_, i) => { let lo = 1e9, hi = -1; for (const q of ps) { lo = Math.min(lo, q.h[i]); hi = Math.max(hi, q.h[i]); } return [(hi - lo) / MAXHP[i], i]; }).filter(x => x[0] > 0).sort((a, b) => b[0] - a[0]).map(x => x[1]); ps.sort((a, b) => { for (const i of va) if (a.h[i] !== b.h[i]) return a.h[i] - b.h[i]; return 0; }); } let t = 0; for (const q of ps) t += q.w; const st = t / n, out = []; let u = st * rng01(), a = 0; for (const q of ps) { let k = 0; a += q.w; while (u < a) { k++; u += st; } if (k) out.push({h: q.h, w: k * st}); } return out; }
// the damage rolls tried for one HP point: the same for sibling paths (so their odds add up), every value of the first roll when points are few
const halton = (i, b) => { let f = 1, r = 0; for (i++; i > 0; i = Math.floor(i / b)) { f /= b; r += f * (i % b); } return r; }, BASES = [2, 3, 5, 7, 11, 13], HALT = BASES.map(() => []), haltonOf = (i, j) => { const t = HALT[j]; let v = t[i]; if (v === undefined) v = t[i] = halton(i, BASES[j]); return v; };
// rollsOf for every point, once per point count and roll-range shape (rollsOf reads only the ranges, qi and c.parts.length): cases share them
const rgW = (o, n) => { const t = RGTAB(o, n), m = RGZ(o, n) - RGA(o, n) + 1; return t && t.length === 2 * m ? t.subarray ? t.subarray(m) : t.slice(m) : null; }, rgsW = o => RGAZ(o).map((e, n) => { const w = rgW(o, n); return w ? [e[0], e[1], w] : e; });
const RSG = new Map(), rollsMemo = (c, rg) => { let k = c.parts.length + ':'; for (const r of rg) { k += r[0] + '-' + r[1] + ','; if (r[2]) for (let i = 0; i < r[2].length; i++) k += r[2][i].toFixed(9) + '/'; } let e = RSG.get(k); if (!e) { if (RSG.size > 2000) RSG.clear(); RSG.set(k, e = []); } return qi => e[qi] || (e[qi] = rollsOf(c, qi, rg)); };
// flow()'s lookups for a pick the entry maps do not cover (entryMap null, or a point the path did not add): nearestNoD, bestAtDec, slowDec, slowNoD.
// nearestNoD: the nearest probe (with odds) to point qi with the rolls before the pick (rn: [n, position] pairs into rv); null when no probe has odds
function nearestNoD(g, qi, qh, rv, rn) {
  let P = g.np; if (!P) { const pk = []; g.pts.forEach((x, k) => { if (g.probs[k]) pk.push(k); }); P = g.np = {pk, hp: pk.map(k => g.pts[k].hp), tp: pk.map(k => g.pts[k].tape), pr: pk.map(k => g.probs[k]), ok: pk.every(k => g.pts[k].hp.length === qh.length)}; }
  if (!P.ok) return undefined;
  const n = P.pk.length, L = qh.length, R = rn.length; let best = null, bd = 1e9;
  for (let t = 0; t < n; t++) { const xh = P.hp[t]; let d = 0; for (let i = 0; i < L; i++) d += 4 * Math.abs(xh[i] - qh[i]); if (R) { const tp = P.tp[t]; for (let u = 0; u < R; u += 2) d += Math.abs(tp[rn[u + 1]] - rv[rn[u]]); } if (d < bd) { bd = d; best = P.pr[t]; } }
  return best; }
// bestAtDec: the AI's odds at a decision HP vector, the flow's d branch: hv = decVec(d, h, roll by position) without building it as an array and a
// string; slowDec's answer (exact probe, else the nearest one), which runs once per distinct vector and is kept by a hash
const HVB = []; function bestAtDec(g, d, h, rv, ri, o) { const slow = () => slowDec(g, d, h, rv, o);
  const L = d.hp.length; let hs = 2166136261;
  for (let j = 0; j < L; j++) HVB[j] = h[j] - d.lo[j];
  for (let k = 0; k < d.rolls.length; k++) { const r = d.rolls[k], t = r.tab[rv[ri[k]] - r.a]; if (t === undefined) return slow(); HVB[r.to] += r.tab[0] - t; }
  for (let j = 0; j < L; j++) { const x = d.hp[j], y = x === 0 ? 0 : Math.max(0, x + HVB[j]); HVB[j] = y; hs = Math.imul(hs ^ (y | 0), 16777619); if (y !== (y | 0)) return slow(); }
  const M = g.nA || (g.nA = new Map()); let l = M.get(hs);
  if (l) for (const e of l) { let same = true; for (let j = 0; j < L; j++) if (e.hv[j] !== HVB[j]) { same = false; break; } if (same) return e.best; }
  const hv = HVB.slice(0, L), best = slow(); (l || (M.set(hs, l = []), l)).push({hv, best}); return best; }
// (loops into exact-size arrays: a callback and a destructuring per combo made ~2/3 of the main thread's allocation in flow, and push grows
// an empty array to 17 slots)
function rollsOf(c, qi, rg) { if (!rg.length) return [[]]; const R = rg.length, n = rg[0][2] ? 1 : rg[0][1] - rg[0][0] + 1, kb = Math.ceil(ROLLS / c.parts.length), K = kb < 2 ? 1 : n * Math.ceil(kb / n), out = new Array(K);
  // a weighted roll (rg[j][2]: its odds in the range) by its inverse distribution, the first one at evenly spaced quantiles
  const inv = (w, u) => { let i = 0, s = w[0]; while (i < w.length - 1 && s <= u) s += w[++i]; return i; };
  for (let k = 0; k < K; k++) { const ix = qi * K + k, v = new Array(R); for (let j = 0; j < R; j++) { const a = rg[j][0], z = rg[j][1], w = rg[j][2]; v[j] = a + (w ? inv(w, j === 0 && K > 1 ? (k + 0.5) / K : haltonOf(ix + 20, j % 6)) : j === 0 && K > 1 ? k % n : Math.min(z - a, Math.floor(haltonOf(ix + 20, j % 6) * (z - a + 1)))); } out[k] = v; } return out; }
// the AI's odds at the decision vector of path o's pick d for point qh and roll combo rv: the probe at the same vector when it has odds, else the
// nearest probe with odds (sum of |differences|, the first of equals). mA: by vector
function slowDec(g, d, qh, rv, o) { let best = null, bd = 1e9; const hv = decVec(d, qh, p => rv[rgIx(o, p)]), hk = hv.join(), e = g.at.get(hk); if (e !== undefined) best = g.probs[e];
  if (!best) { const mm = g.mA || (g.mA = new Map()); if (mm.has(hk)) best = mm.get(hk); else { g.pts.forEach((x, k) => { if (!g.probs[k]) return; let z = 0; for (let i = 0; i < hv.length; i++) z += Math.abs(x.hv[i] - hv[i]); if (z < bd) { bd = z; best = g.probs[k]; } }); mm.set(hk, best); } } return best; }
// a pick without a decision vector: the nearest probe with odds to point qi (4 x sum |HP differences|) and the rolls before the pick
// (+ sum |roll differences|), the first of equals. nC: by a number key (qi, rolls by position: rn = [n, position] pairs), mC: by string
function slowNoD(g, qi, qh, rv, o, pos, rn) { let best = null, bd = 1e9, nk = -1;
  if (rn) { const sig = g.rnSig; let ok = true; if (sig === undefined) { g.rnSig = rn; } else if (sig !== rn) { if (sig.length !== rn.length) ok = false; else for (let t = 1; t < rn.length; t += 2) if (sig[t] !== rn[t]) { ok = false; break; } } if (ok) { nk = qi; for (let t = 0; t < rn.length; t += 2) nk = nk * 16 + rv[rn[t]]; } }
  const NC = g.nC || (g.nC = new Map()), hit = nk >= 0 && nk <= Number.MAX_SAFE_INTEGER ? NC.get(nk) : undefined; if (hit !== undefined) return hit.b;
  let qk = qi + '|'; for (let n = 0, N = RGN(o); n < N; n++) { const j = RGJ(o, n); if (j < pos) qk += j + ':' + rv[n] + ','; } const mm = g.mC || (g.mC = new Map());
  if (mm.has(qk)) best = mm.get(qk); else { const nb = rn ? nearestNoD(g, qi, qh, rv, rn) : undefined; if (nb !== undefined) best = nb; else g.pts.forEach((x, k) => { if (!g.probs[k]) return; let d = 0; for (let i = 0; i < qh.length; i++) d += 4 * Math.abs(x.hp[i] - qh[i]); for (let n = 0, N = RGN(o); n < N; n++) { const j = RGJ(o, n); if (j < pos) d += Math.abs(x.tape[j] - rv[n]); } if (d < bd) { bd = d; best = g.probs[k]; } }); mm.set(qk, best); }
  if (nk >= 0 && nk <= Number.MAX_SAFE_INTEGER) NC.set(nk, {b: best}); return best; }
// flow()'s per-out scratch for its picks (filled per out, read by flowLook / flowFac in the per-point loop; flow's second half runs out by out,
// synchronously): group, value, mid factor, position, decision, entry map, roll indexes (d), rolls before the pick (no d), kind; PKF: the kind-0
// factors per point; BXDIMS: the dims a path's box cuts
const PKG = [], PKV = [], PKMID = [], PKPOS = [], PKD = [], PKLK = [], PKRI = [], PKRN = []; let PKKD = new Int8Array(16), PKF = new Float64Array(16), BXDIMS = new Int32Array(16);
function flowLook(gi, qi, qh, k, rv, o) { const g = PKG[gi], pos = PKPOS[gi], d = PKD[gi], e = PKLK[gi]; let best = null;
  if (d && g.probs) { const x = e ? e.map[qi * e.K1 + (e.z ? 0 : k)] : -1; best = x >= 0 ? bestD(g, x) : PKRI[gi] ? bestAtDec(g, d, qh, rv, PKRI[gi], o) : slowDec(g, d, qh, rv, o); }
  else if (pos === 0 && g.near && g.near[qi] !== undefined) best = g.near[qi];
  else if (g.probs) { const x = e ? e.map[qi * e.K1 + (e.z ? 0 : k)] : -1; best = x >= 0 ? bestH(g, x) : slowNoD(g, qi, qh, rv, o, pos, PKRN[gi]); }
  if (pos === 0 && best) (g.near = g.near || [])[qi] = best; return best; }
function flowFac(gi, best) { if (!best) return PKMID[gi]; const v = PKV[gi]; if (!Array.isArray(v)) return best[v] || 0; let y = 0; for (let t = 0; t < v.length; t++) y += best[v[t]] || 0; return y; }
// flow()'s scratch: the per-point loop's kids (point, roll combo, weight), one decision vector
let KQ = new Int32Array(1 << 12), KK = new Int32Array(1 << 12), KW = new Float64Array(1 << 12), VSC = new Float64Array(64), INB = new Int32Array(1 << 10), DLO = new Float64Array(64), DHI = new Float64Array(64); const V1 = [[]];   // DLO / DHI: a path's box (from) on the dims it cuts   // INB: a path's points in its box
// a group's decision points (flow), from each path in g.src: each HP point (in the path's box) with each roll combo before the pick, keyed by
// the decision HP vector (a decision group, d) or by the point and the rolls (else); s.map: (point qi, combo k) -> entry. A group that mixes
// settled and other paths (or odd HP vectors) keeps the old Map with h.join() / hv.join() keys (g.m)
function addPoints(g) { const c = g.c, P = c.parts, NP = P.length, L = NP ? P[0].h.length : 0;
  if (L < 2 || (!g.d && g.src.length > 1) || g.src.some(s => !s.d !== !g.d || (s.d && s.d.hp.length !== L)) || P.some(q => q.h.length !== L)) {
    g.m = new Map(); for (const {o, pos, d} of g.src) { const pt = PT(o), fr = FROM(o), rp = pt.map((t, j) => (t < 0 && j < pos ? j : -1)).filter(j => j >= 0), rgs = rp.map(j => { const n = rgIx(o, j), w = n >= 0 ? rgW(o, n) : null; return w ? [rlo(pt[j]), rhi(pt[j]), w] : [rlo(pt[j]), rhi(pt[j])]; }); const RSg = pos === 0 ? null : rollsMemo(c, rgs);
      P.forEach((q, qi) => { if (pos === 0 || inBox(q.h, fr)) for (const rv of pos === 0 ? [[]] : RSg(qi)) { const hv = d ? decVec(d, q.h, p => rv[rp.indexOf(p)]) : null, k = d ? hv.join() : q.h.join() + '|' + rv.join(), x = g.m.get(k); if (x) x.w += q.w; else g.m.set(k, {h: [q.h, rv, hv, pt.slice(0, pos), rp], w: q.w}); } }); }
    return; }
  g.L = L; g.src.forEach((s, si) => { const {o, pos, d} = s, rp = [], rgs = [], pt = PT(o), fr = FROM(o); for (let j = 0; j < pos && j < pt.length; j++) { const x = pt[j]; if (x < 0) { rp.push(j); const n = rgIx(o, j), w = n >= 0 ? rgW(o, n) : null; rgs.push(w ? [rlo(x), rhi(x), w] : [rlo(x), rhi(x)]); } }
    const RSg = pos === 0 ? null : rollsMemo(c, rgs), K1 = pos === 0 || !NP ? 1 : RSg(0).length, map = new Int32Array(NP * K1).fill(-1), m = d ? L : L + rp.length; Object.assign(s, {rp, rgs, RSg, K1, map});
    const t = g.t || (g.t = vtNew(m)); if (VSC.length < m) VSC = new Float64Array(2 * m); const V = VSC, nr = d ? d.rolls.length : 0, ri = d ? d.rolls.map(r => rp.indexOf(r.pos)) : null, lo = d ? d.lo : null, hp = d ? d.hp : null;
    for (let qi = 0; qi < NP; qi++) { const q = P[qi]; if (!(pos === 0 || inBox(q.h, fr))) continue; const qh = q.h, RS = pos === 0 ? V1 : RSg(qi);
      for (let k = 0; k < RS.length; k++) { const rv = RS[k];
        if (d) { for (let j = 0; j < L; j++) V[j] = qh[j] - lo[j]; for (let u = 0; u < nr; u++) { const r = d.rolls[u]; V[r.to] += r.tab[0] - r.tab[rv[ri[u]] - r.a]; } for (let j = 0; j < L; j++) { const x = hp[j]; V[j] = x === 0 ? 0 : Math.max(0, x + V[j]); } }
        else { for (let j = 0; j < L; j++) V[j] = qh[j]; for (let u = 0; u < rv.length; u++) V[L + u] = rv[u]; }
        map[qi * K1 + k] = vtAdd(t, V, q.w, qi, k, si); } } }); }
// a group's probe points, thin() as before: sorted by the vector's first value (decision groups) or the first roll before the pick, then at
// most lim by systematic resampling. With one tape position and roll count in the group, the entries' h.join() keys all differ, so thin()'s
// merge does nothing; else thin() itself runs on the entries as {h: [hp, rv, hv, tp, rp], w} objects
function pickProbes(g, lim) { const t = g.t, n = t.n, m = t.m, K = t.K, W = t.W, L = g.L, P = g.c.parts, rvOf = x => { const s = g.src[t.S[x]]; return s.pos === 0 ? [] : s.RSg(t.Q[x])[t.R[x]]; };
  const ord = new Array(n); for (let x = 0; x < n; x++) ord[x] = x;
  if (g.d) ord.sort((x, y) => K[x * m] - K[y * m] || 0); else if (m > L) ord.sort((x, y) => K[x * m + L] - K[y * m + L]);   /* no rolls before the pick: the old sort compared NaN, i.e. kept the order */
  let sel = ord; if (n > lim) { const s0 = g.src[0];
    if (g.src.every(s => s.pos === s0.pos && s.rp.length === s0.rp.length)) { let tw = 0; for (const x of ord) tw += W[x]; const st = tw / lim; let u = st * rng01(), a = 0; sel = []; for (const x of ord) { let k = 0; a += W[x]; while (u < a) { k++; u += st; } if (k) sel.push(x); } }
    else { const hx = new Map(), objs = ord.map(x => { const s = g.src[t.S[x]], h = [P[t.Q[x]].h, rvOf(x), g.d ? Array.from(K.subarray(x * m, x * m + m)) : null, PT(s.o).slice(0, s.pos), s.rp]; hx.set(h, x); return {h, w: W[x]}; }); sel = thin(objs, lim).map(q => hx.get(q.h)); } }
  g.sel = sel; g.sp = new Int32Array(n).fill(-1); sel.forEach((x, e) => { g.sp[x] = e; }); g.eb = new Array(n); g.dh = [];
  g.pts = sel.map(x => { const s = g.src[t.S[x]], rv = rvOf(x); return {hp: P[t.Q[x]].h, hv: g.d ? Array.from(K.subarray(x * m, x * m + m)) : null, tape: PT(s.o).slice(0, s.pos).map((tt, j) => (tt < 0 ? rv[s.rp.indexOf(j)] : tt))}; }); }
// the probes with odds, in order (the nearest-probe searches)
const nearOf = g => g.nr || (g.nr = (() => { const at = [], pr = [], hp = [], tp = []; g.pts.forEach((x, k) => { if (g.probs[k]) { at.push(g.sel[k]); pr.push(g.probs[k]); hp.push(x.hp); tp.push(x.tape); } }); return {n: at.length, at, pr, hp, tp}; })());
// the AI's odds at entry x of a decision group: slowDec's answer, once per entry (partial sums stop at the best so far: the terms are >= 0)
function bestD(g, x) { let b = g.eb[x]; if (b !== undefined) return b; const e = g.sp[x]; b = e >= 0 ? g.probs[e] : null;
  if (!b) { const N = nearOf(g), K = g.t.K, m = g.t.m, q0 = x * m; let bd = 1e9; for (let u = 0; u < N.n; u++) { const p0 = N.at[u] * m; let z = 0; for (let i = 0; i < m && z < bd; i++) z += Math.abs(K[p0 + i] - K[q0 + i]); if (z < bd) { bd = z; b = N.pr[u]; } } }
  g.eb[x] = b; return b; }
// the AI's odds at entry x of a group without decision vectors: slowNoD's answer, once per entry. With one entry per point (no rolls before
// the pick, or one roll combo per point) the distance straight, stopping at the best so far; else the HP part once per point, then the rolls
function bestH(g, x) { let b = g.eb[x]; if (b !== undefined) return b; const N = nearOf(g), t = g.t, K = t.K, m = t.m, L = g.L, q0 = x * m, R = m - L; let bd = 1e9; b = null;
  if (!R) { for (let u = 0; u < N.n; u++) { const xh = N.hp[u]; let z = 0; for (let i = 0; i < L && z < bd; i++) z += 4 * Math.abs(xh[i] - K[q0 + i]); if (z < bd) { bd = z; b = N.pr[u]; } } }
  else if (g.src[0].K1 === 1) { const rp = g.src[0].rp; for (let u = 0; u < N.n; u++) { const xh = N.hp[u]; let z = 0; for (let i = 0; i < L && z < bd; i++) z += 4 * Math.abs(xh[i] - K[q0 + i]); if (!(z < bd)) continue; const tp = N.tp[u]; for (let r = 0; r < R && z < bd; r++) z += Math.abs(tp[rp[r]] - K[q0 + L + r]); if (z < bd) { bd = z; b = N.pr[u]; } } }
  else { const rp = g.src[0].rp, qi = t.Q[x]; let D = g.dh[qi];
    // the HP part per probe, and the probes that can be nearest: HP part within 15 per roll of the smallest (roll values are 0..15)
    if (!D) { const dh = new Float64Array(N.n), qh = g.c.parts[qi].h; let lo = Infinity; for (let u = 0; u < N.n; u++) { const xh = N.hp[u]; let z = 0; for (let i = 0; i < L; i++) z += 4 * Math.abs(xh[i] - qh[i]); dh[u] = z; if (z < lo) lo = z; }
      const cu = []; for (let u = 0; u < N.n; u++) if (dh[u] <= lo + 15 * R) cu.push(u); D = g.dh[qi] = {dh, cu}; }
    const dh = D.dh, cu = D.cu; for (let c = 0; c < cu.length; c++) { const u = cu[c]; let z = dh[u]; if (!(z < bd)) continue; const tp = N.tp[u]; for (let r = 0; r < R && z < bd; r++) z += Math.abs(tp[rp[r]] - K[q0 + L + r]); if (z < bd) { bd = z; b = N.pr[u]; } } }
  g.eb[x] = b; return b; }
// path o's pick in group g through the entry map of the path s that put the points there, when o's roll combos begin with s's (the same rolls
// before the pick, so combo k of o is combo k of s; k = 0 without rolls before the pick); null: look the odds up the old way
const entryMap = (g, s, o, d, K) => { if (!g || !g.t || !s || !s.map || !d !== !g.d) return null; const rp = s.rp; if (!rp.length) return {map: s.map, K1: s.K1, z: true}; if (s.K1 !== K) return null;
  for (let t = 0; t < rp.length; t++) { if (!(t < RGN(o)) || RGJ(o, t) !== rp[t] || RGA(o, t) !== s.rgs[t][0] || RGZ(o, t) !== s.rgs[t][1]) return null; } return {map: s.map, K1: s.K1, z: false}; };
// the kept kids' HP (flow): h[i] = base[i] + each HP slope term, then each roll term, in that order (as before: the same additions per mon),
// rounded into the box; a point's HP terms once for all its combos (they come together). Packed, else (a value not a whole 0..65535) objects.
// The kids are KQ/KK/KW[kb..kb+nk); packed: H and W are views of buf at bytes ho and wo (placePoints)
// newPoints' scratch, reused call to call (placePoints runs it out by out; a fallback call redoes it all): per dim, its HP and roll terms with a
// nonzero coefficient as offsets (NPAO / NPBO, L + 1) into term indices and coefficients; the dims with / without roll terms; the per-point
// and per-combo inputs. Float64 where the old arrays held numbers (a missing value read as undefined there is NaN here: both falsy in the
// skips and NaN in the sums), so every value and every sum comes out the same, in the same order
let NPAO = new Int32Array(32), NPBO = new Int32Array(32), NPAI = new Int32Array(256), NPBI = new Int32Array(256), NPAV = new Float64Array(256), NPBV = new Float64Array(256), NPRD = new Int32Array(32), NPND = new Int32Array(32),
  NPYH = new Float64Array(32), NPCV = new Float64Array(32), NPXH = new Float64Array(32), NPHD = new Float64Array(32), NPHL = new Float64Array(32), NPXR = new Float64Array(32), NPRA = new Float64Array(32); const NPRT = [];
function newPoints(o, P, RSof, nk, objs, kb, buf, wo, ho) { const BS = BASE(o), L = BS.length, NH = HGN(o), NR = RGN(o);
  if (NPAO.length < L + 1) { const m = 2 * (L + 1); NPAO = new Int32Array(m); NPBO = new Int32Array(m); NPRD = new Int32Array(m); NPND = new Int32Array(m); NPYH = new Float64Array(m); NPCV = new Float64Array(m); }
  if (NPAI.length < L * NH) { NPAI = new Int32Array(2 * L * NH); NPAV = new Float64Array(2 * L * NH); } if (NPBI.length < L * NR) { NPBI = new Int32Array(2 * L * NR); NPBV = new Float64Array(2 * L * NR); }
  if (NPXH.length < NH) { NPXH = new Float64Array(2 * NH); NPHD = new Float64Array(2 * NH); NPHL = new Float64Array(2 * NH); } if (NPXR.length < NR) { NPXR = new Float64Array(2 * NR); NPRA = new Float64Array(2 * NR); }
  let na = 0, nb = 0; for (let i = 0; i < L; i++) { NPAO[i] = na; for (let t = 0; t < NH; t++) { const v = HGV(o, t, i); if (v !== 0) { NPAI[na] = t; NPAV[na++] = v; } } NPBO[i] = nb; for (let n = 0; n < NR; n++) { const v = RGV(o, n, i); if (v !== 0) { NPBI[nb] = n; NPBV[nb++] = v; } } } NPAO[L] = na; NPBO[L] = nb;
  const lo = BOXLO(o), hi = BOXHI(o); let pk = !objs; if (pk) for (let i = 0; i < lo.length; i++) { const x = lo[i]; if (!(Number.isInteger(x) && x >= 0 && x <= 65535 && !Object.is(x, -0) && Number.isInteger(hi[i]))) { pk = false; break; } }
  const H = pk ? new Uint16Array(buf, ho, nk * L) : null, out = pk ? null : [];
  let nrd = 0, nnd = 0; for (let i = 0; i < L; i++) { if (NPBO[i + 1] > NPBO[i]) NPRD[nrd++] = i; else NPND[nnd++] = i; }
  for (let t = 0; t < NH; t++) { NPHD[t] = HGD(o, t); NPHL[t] = HGL(o, t); } for (let r = 0; r < NR; r++) { NPRT[r] = RGTAB(o, r); NPRA[r] = RGA(o, r); } let pq = -1, RS = null;
  for (let s = 0; s < nk; s++) { const qi = KQ[kb + s];
    if (qi !== pq) { pq = qi; RS = RSof(qi); const qh = P[qi].h; for (let t = 0; t < NH; t++) NPXH[t] = qh[NPHD[t]] - NPHL[t];
      for (let i = 0; i < L; i++) { let y = BS[i]; for (let u = NPAO[i], ue = NPAO[i + 1]; u < ue; u++) { const x = NPXH[NPAI[u]]; if (x) y += NPAV[u] * x; } NPYH[i] = y; if (NPBO[i + 1] === NPBO[i]) { const v = Math.max(lo[i], Math.min(hi[i], Math.round(y))); if (pk && !(v >= 0 && v <= 65535)) { NPRT.length = 0; return newPoints(o, P, RSof, nk, true, kb); } NPCV[i] = v; } } }
    const rv = RS[KK[kb + s]]; for (let r = 0; r < NR; r++) NPXR[r] = NPRT[r][rv[r] - NPRA[r]];
    if (pk) { const b0 = s * L; for (let t = 0; t < nnd; t++) { const i = NPND[t]; H[b0 + i] = NPCV[i]; }
      for (let t = 0; t < nrd; t++) { const i = NPRD[t]; let y = NPYH[i]; for (let u = NPBO[i], ue = NPBO[i + 1]; u < ue; u++) { const x = NPXR[NPBI[u]]; if (x) y += NPBV[u] * x; } const v = Math.max(lo[i], Math.min(hi[i], Math.round(y))); if (!(v >= 0 && v <= 65535)) { NPRT.length = 0; return newPoints(o, P, RSof, nk, true, kb); } H[b0 + i] = v; } }
    else { const h = new Array(L); for (let i = 0; i < L; i++) { const ub = NPBO[i], ue = NPBO[i + 1]; if (ub === ue) { h[i] = NPCV[i]; continue; } let y = NPYH[i]; for (let u = ub; u < ue; u++) { const x = NPXR[NPBI[u]]; if (x) y += NPBV[u] * x; } h[i] = Math.max(lo[i], Math.min(hi[i], Math.round(y))); } out.push({h, w: KW[kb + s]}); } }
  NPRT.length = 0; if (!pk) return out; const W = new Float64Array(buf, wo, nk); for (let s = 0; s < nk; s++) W[s] = KW[kb + s]; return {n: nk, L, H, W}; }
// a case's new points in one buffer: the outs' weights (Float64), then their HP values (Uint16), out by out in order, each out's parts views of
// its own stretch. Two typed arrays per out (51,744 for Roxanne's mid text report, ~220 MB) cost the main thread more than making the points:
// V8 counts an ArrayBuffer's bytes as external memory, starts a full mark of the whole heap (2.2 GB) each time that count is 64 MB past its
// value at the last full GC (4 in that report), and while it marks, each new buffer has the main thread do a step of it. V8 does not count a
// SharedArrayBuffer (FLOWSAB does, for the memory guard). The disk cache writes each view's own bytes and reads them back as ordinary typed
// arrays, as before; the buffer lives as long as the case's outs and FLOWM entry
function placePoints(P, todo, nkAll) { let nh = 0; for (let t = 0; t < todo.length; t += 4) nh += todo[t + 3] * BSN(todo[t]);
  const buf = new SharedArrayBuffer(8 * nkAll + 2 * nh); FLOWSAB += buf.byteLength; SABFR.register(buf, buf.byteLength); let wo = 0, ho = 8 * nkAll;
  for (let t = 0; t < todo.length; t += 4) { const o = todo[t], nk = todo[t + 3]; o.parts = newPoints(o, P, todo[t + 1], nk, false, todo[t + 2], buf, wo, ho); wo += 8 * nk; ho += 2 * nk * BSN(o); } }
// thin() on a list of parts, i.e. on [].concat(...list) as {h, w} points, without building them: with whole values 0..65535 thin()'s hkey
// merge is a merge on the numbers (the same vectors, first-seen order, weights added in order), here an open-addressing hash
let TPT = new Int32Array(1 << 12), TPU = new Uint16Array(1 << 12), TPW = new Float64Array(1 << 10), TPH = new Int32Array(1 << 10);
function thinParts(list, n) { let N = 0, L = -1, fast = true;
  for (const p of list) { if (packed(p)) { N += p.n; if (p.n) { if (L < 0) L = p.L; else if (p.L !== L) fast = false; } } else { N += p.length; for (const q of p) { const h = q.h; if (!Array.isArray(h) || !small(h)) fast = false; else if (L < 0) L = h.length; else if (h.length !== L) fast = false; } } }
  if (N <= n || !fast || L < 1) return thin([].concat(...list.map(ptsOf)), n);
  let ts = 64; while (ts < 2 * N) ts *= 2; if (TPT.length < ts) TPT = new Int32Array(ts); TPT.fill(-1, 0, ts); if (TPU.length < N * L) TPU = new Uint16Array(Math.max(2 * TPU.length, N * L)); if (TPW.length < N) { TPW = new Float64Array(Math.max(2 * TPW.length, N)); TPH = new Int32Array(TPW.length); }
  const T = TPT, mask = ts - 1, U = TPU, UW = TPW, HS = TPH; let cnt = 0;
  const add = (V, b, w) => { let h = -2128831035; for (let j = 0; j < L; j++) h = Math.imul(h ^ V[b + j], 16777619); h ^= h >>> 16; h = Math.imul(h, -2048144789); h ^= h >>> 13; h = Math.imul(h, -1028477387); h ^= h >>> 16; let s = h & mask, x;
    while ((x = T[s]) >= 0) { if (HS[x] === h) { const u0 = x * L; let j = 0; while (j < L && U[u0 + j] === V[b + j]) j++; if (j === L) { UW[x] += w; return; } } s = (s + 1) & mask; }
    x = cnt++; const u0 = x * L; for (let j = 0; j < L; j++) U[u0 + j] = V[b + j]; UW[x] = w; HS[x] = h; T[s] = x; };
  for (const p of list) { if (packed(p)) { const H = p.H, W = p.W; for (let i = 0; i < p.n; i++) add(H, i * L, W[i]); } else for (const q of p) add(q.h, 0, q.w); }
  const vec = x => { const h = new Array(L), u0 = x * L; for (let j = 0; j < L; j++) h[j] = U[u0 + j]; return h; };
  if (cnt <= n) { const out = new Array(cnt); for (let x = 0; x < cnt; x++) out[x] = {h: vec(x), w: UW[x]}; return out; }
  const va = [], HI = []; for (let i = 0; i < L; i++) { let lo = 1e9, hi = -1; for (let x = 0; x < cnt; x++) { const v = U[x * L + i]; lo = Math.min(lo, v); hi = Math.max(hi, v); } HI.push(hi); va.push([(hi - lo) / MAXHP[i], i]); }
  const vd = va.filter(x => x[0] > 0).sort((a, b) => b[0] - a[0]).map(x => x[1]);
  // thin()'s sort: by the vd dims in turn, first-seen order among equals, as stable counting sorts from the last dim to the first
  let ord = new Int32Array(cnt), o2 = new Int32Array(cnt); for (let x = 0; x < cnt; x++) ord[x] = x;
  for (let q = vd.length - 1; q >= 0; q--) { const i = vd[q], C = new Int32Array(HI[i] + 2); for (let y = 0; y < cnt; y++) C[U[ord[y] * L + i] + 1]++; for (let v = 1; v < C.length; v++) C[v] += C[v - 1]; for (let y = 0; y < cnt; y++) { const x = ord[y]; o2[C[U[x * L + i]]++] = x; } const sw = ord; ord = o2; o2 = sw; }
  let t = 0; for (const x of ord) t += UW[x]; const st = t / n, out = []; let u = st * rng01(), a = 0;
  for (const x of ord) { let k = 0; a += UW[x]; while (u < a) { k++; u += st; } if (k) out.push({h: vec(x), w: k * st}); }
  return out; }
// a case's pruned weight per HP box, summed in a fixed order once its paths are all in (boxes sorted, then weights): summed as results arrived,
// the last bits followed worker timing (summary cut and unaccounted, the tree's rare edges and lost)
async function prove1(print, from) { let T0 = now(); const LATE = () => ABORT || (BUDGET && now() - T0 > BUDGET); RUNS = 0; HITS = MISSES = 0; seed = 12345; const console = {log: print};
let startSnap = null, startHP = null; { FIRST = true; ATCALL = () => { if (LIVE) require('./live').field(BAT, LIVE); if (DBL) SN.keep2(BAT, {lastPartner: BAT.p2.active.map(p => p && p.getTypes().slice())}); startSnap = SN.snapshot(BAT); startHP = mons(BAT).map(p => p.hp); MAXHP = mons(BAT).map(p => p.maxhp); throw new Stop(); };
  TAPE = []; POS = 0; REC = []; if (from && from.startHP) startHP = from.startHP; else try { runStart(); } catch (e) { if (!(e instanceof Stop)) throw e; } ATCALL = null; }   /* its closure holds this run's whole case graph (fails, cases); run0 cleared it, and the main thread may run none now (--tree's replays are on the pool) */
USED.clear(); const chk = checkPlan(MAXHP); if (chk.bad.length) { print(JSONOUT ? JSON.stringify({verdict: 'PLAN ERROR', errors: chk.bad}) : chk.bad.map(x => 'PLAN ERROR ' + x).join('\n')); return; }
const LOCAL = !!POOL && MODE === 'model' && !process.argv.includes('--no-local'), PIPE = !!POOL && MODE === 'model' && !process.argv.includes('--no-pipe');   // --no-pipe: phase by phase   // local DFS (popLocal); off: --no-local
let cases = from ? from.cases.map(c => Object.assign({}, c, {cid: CID++})) : [{cid: CID++, snap: startSnap, box: startHP.map(h => [h, h]), p: 1, parts: [{h: startHP, w: 1}], me: DBL ? NAMES[0] + ' + ' + NAMES[1] : NAMES[0], foe: DBL ? NAMES[N1] + ' + ' + NAMES[N1 + 1] : NAMES[N1]}], wins = 0; const fails = []; let turn = from ? from.turn - 1 : 0, open = 0, pruned = 0;
const show = (box, i) => `${NAMES[i]} ${box[i][0] === box[i][1] ? box[i][0] : box[i][0] + '-' + box[i][1]}`;
const boosts = snap => { const b = SN.restore(snap); return mons(b).filter(p => p.isActive).flatMap(p => Object.entries(p.boosts).filter(x => x[1]).map(([k, v]) => `${p.species.name} ${k} ${v > 0 ? '+' : ''}${v}`)).join(', '); };
// outcomes in a total order: tape and HP box (JSON of [ptape, box]), then, among outcomes tied on both, every other field the later steps
// read. Those ties used to keep their arrival order, i.e. worker timing, which moved flow()'s seeded HP draws: the same plan gave other numbers
// run to run and per worker count (the Brawly line, a Togedemaru/Masquerain pivot loop vs Lopunny: 13.11-13.25% death, 2026-11-27).
// Each key is built once per sort, not twice per comparison.
const REVERSE = process.argv.includes('--reverse-arrivals'), cmpK = k => (x, y) => { const p = k.get(x), q = k.get(y); return p < q ? -1 : p > q ? 1 : 0; };
const tieKey = o => JSON.stringify([FROM(o), OUTW(o), o.p, CW(o), o.key, o.end, o.nd, o.why, o.me, o.foe, VARY(o), RG(o), HG(o), BASE(o), o.evt, REPHP(o), REPTAPE(o)]);
// tieKey(o) = tiePre(o) + tieP(o) + tiePost(o), compared piece by piece in that order, so only outs tied on [from, w] and p build the long rest
// (~1.5 KB: vary, rg, hg...). Each piece decides as the whole string does: two different pres differ inside both (a JSON array or number never
// ends where a different one goes on, and both end in ','), and a p string that is a prefix of the other's is followed by ',' in its key, below
// the other's next character (a digit, '.' or 'e'), as the shorter string is below the longer one
const tiePre = o => JSON.stringify([FROM(o), OUTW(o)]).slice(0, -1) + ',', tieP = o => JSON.stringify([o.p]).slice(1, -1), tiePost = o => ',' + JSON.stringify([CW(o), o.key, o.end, o.nd, o.why, o.me, o.foe, VARY(o), RG(o), HG(o), BASE(o), o.evt, REPHP(o), REPTAPE(o)]).slice(1);
const tieSort = g => { const A = new Map(), B = new Map(), C = new Map(); for (const o of g) if (!A.has(o)) { A.set(o, tiePre(o)); B.set(o, tieP(o)); }
  const post = o => { let s = C.get(o); if (s === undefined) C.set(o, s = tiePost(o)); return s; };
  g.sort((x, y) => { let p = A.get(x), q = A.get(y); if (p !== q) return p < q ? -1 : 1; p = B.get(x); q = B.get(y); if (p !== q) return p < q ? -1 : 1; p = post(x); q = post(y); return p < q ? -1 : p > q ? 1 : 0; }); };
// o.sk: the key [ptape, box] its worker built (pop); computed here for an out without one. RNB_PROVE_SORTKEY_VERIFY=1: every shipped key and every tie
// order checked against the whole-string keys (throws on a difference)
const sortByTape = a => { if (a.length < 2) return a; if (REVERSE) a.reverse(); const k = new Map(); for (const o of a) if (!k.has(o)) { const s = typeof o.sk === 'string' ? o.sk : JSON.stringify([PT(o), BOX(o)]); if (SKV && s !== JSON.stringify([PT(o), BOX(o)])) throw new Error('sort key: a shipped key differs'); k.set(o, s); } a.sort(cmpK(k));
  for (let i = 0, j; i < a.length; i = j) { for (j = i + 1; j < a.length && k.get(a[j]) === k.get(a[i]); j++); if (j - i < 2) continue;
    const g = a.slice(i, j), g0 = SKV ? g.slice() : null; tieSort(g); for (let m = 0; m < g.length; m++) a[i + m] = g[m];
    if (SKV) { const t = new Map(); for (const o of g0) if (!t.has(o)) t.set(o, tieKey(o)); g0.sort(cmpK(t)); if (g0.some((o, m) => o !== g[m])) throw new Error('sort key: a tie order differs'); } }
  return a; };
// a case's outs before flow: a store hit's are the stored ones' copies, which sortByTape put in this order when they were stored (p, which tieKey
// reads, is set by flow only), so sorting them again changes nothing (but --reverse-arrivals, which reverses before sorting). c.sortedOuts: the
// outs array known to be in that order
const sortOuts = c => { if (REVERSE || c.outs !== c.sortedOuts) sortByTape(c.outs); };
// a finished case's outs for the store sorted, and the case's copies (pushed beside them: equal element by element) put in the same order, since
// sortByTape gives equal arrays the same order: sortOuts then need not sort the copies again
const sortSame = (pure, c) => { const a = c.outs; if (REVERSE || a.length !== pure.length || pure.length < 2) { sortByTape(pure); return; } const pos = new Map(); pure.forEach((o, i) => pos.set(o, i)); sortByTape(pure);
  const pre = a.slice(); for (let j = 0; j < pure.length; j++) a[j] = pre[pos.get(pure[j])]; c.sortedOuts = a; };
const risk = []; let losses = 0; rs = 987654321 + 7919 * +arg('rs', 0); RSG.clear(); for (const t of HALT) t.length = 0;   // per check, as the closure made them: the random stream's seed, the rollsOf memo, the halton memo (flow's helpers: module level, before prove1)
const cutSum = l => { const m = new Map(); for (const [k, w] of l) { const a = m.get(k); if (a) a.push(w); else m.set(k, [w]); } const o = {}; for (const k of [...m.keys()].sort()) o[k] = m.get(k).sort((x, y) => x - y).reduce((t, w) => t + w, 0); return o; };
const boxOf = bk => { let b = BXP.get(bk); if (b === undefined) { if (BXP.size > MEMOMAX) BXP.clear(); BXP.set(bk, b = JSON.parse(bk)); } return b; };   // (read only)
const cutOf = c => { if (c.cutOuts) return c.cutOuts.reduce((a, o) => a + (o.p || 0), 0); const by = c.cutBy || {}, pk = c.parts ? partsKey(c.parts) : ''; let m = CUTM.get(by); if (m !== undefined && m.has(pk)) return m.get(pk);
  let t = 0; for (const [bk, w] of Object.entries(by)) { const bx = boxOf(bk); t += w * c.parts.reduce((a, q) => a + (inBox(q.h, bx) ? q.w : 0), 0); } if (m === undefined) CUTM.set(by, m = new Map()); m.set(pk, t); return t; };
// a kid's HP points thinned (seeded by its own key and p, so in any order the same; THINM: by the parts' ids, which kids share only in K order)
const thinAll = o => { const tk = o.parts.map(partId).join(); let t = THINM.get(tk); if (!t) { seedBy(o.key, o.p); t = thinParts(o.parts, PARTS); if (THINM.size > 6000) THINM.clear(); THINM.set(tk, t); } return t; };
const thinKid = c => { if (!c.th) return; c.parts = thinAll(c.th); c.th = null; if (c.l0) c.l0.parts = c.parts; };   // (a kid left to the next step's loop)
const steps = []; const LEVELS = [], LEVEL0 = []; while (cases.length && turn < (PLAN.stopAfter || HORIZON) && (PLAN.cases ? 0 : 1) * risk.reduce((a, f) => a + (f.dead[0] === 'LOSS' || f.dead.some(n => !isSack(n)) ? f.p : 0), 0) < STOPAT && !fails.some(f => f.confirmed)) {
  if (ABORT) throw new Error('OVER BUDGET');   // the warm server's client hung up
  LEVELS[turn + 1] = cases; LEVEL0[turn + 1] = cases.map(c => { const x = Object.assign({}, c, {rp: null, th: null, l0: null}); if (c.th) c.l0 = x; if (c.rp) c.rp.then(() => { x.snap = c.snap; }, () => {}); return x; });   // LEVEL0: each step's cases as they came in (copies: a step adds fields to some of them; a case whose rep replay is still running gets its snapshot when it comes)
  turn++; let next = new Map(); let n = 0; const before = RUNS;
  const step = []; steps.push(step);
  const MU = from && from.multi && turn === from.turn ? from.multi : null;   // tryAt1: every option of a goal in this one step
  TURN = turn; const tasks = [], EX = PIPE && !MU && cases.some(c => c.rp) ? runOpen(BUDGET ? () => LATE() : () => ABORT) : null;   // the last step's rep replays still running: a case starts as soon as its snapshot is in
  const goCase = c => {   // a case's decision, its line in the step summary, its store lookup and (a miss) its first path task
    LIN.skipTally(c.skips, c.p); let ds; if (PLAN.cases && !c.fact && c.cl && c.cl.acts.some(a => a.kind === 'steer')) for (const q of [...(c.via || []), c.cl]) { q.p = (q.p || 0) + c.p; q.used = 1; } if (PLAN.cases && !c.fact) { fails.push({dead: ['NO RULE'], why: [c.ferr || 'steer'], cs: c, node: turn, w: 1, tape: [], from: c.box}); c.outs = []; c.act = 'steer';
      if (c.blk) { const q = c.cl, z = c.fit; q.bp = (q.bp || 0) + c.p; (q.bwhy = q.bwhy || {})[c.ferr] = (q.bwhy[c.ferr] || 0) + c.p; if (z) { z.cp = (z.cp || 0) + c.p; (z.cby = z.cby || {})[q.line] = (z.cby[q.line] || 0) + c.p; } }   // the blocked case's tally by reason, and the case that fits it (tree.js: cases[].blocked, caughtBy)
      return; } FACT = c.fact || null; if (PLAN.cases) { ds = [{a: c.fact, hpr: false}]; if (!c.auto) for (const q of [...(c.via || []), c.cl]) { q.p = (q.p || 0) + c.p; q.used = 1; } } else try { const d0 = decide(c.snap, c.box.map(b => b[0])); ds = d0.hpr ? corners(c.box).map(h => decide(c.snap, h)) : [d0]; } catch (e) { if (!/plan has no rule|policy:/.test(e.message)) throw e; fails.push({dead: ['NO RULE'], why: [e.message], cs: c, node: turn, w: 1, tape: [], from: c.box}); c.outs = []; return; }
    const  act = [...new Set(ds.map(d => d.a))].join(' / '), akey = ds.some(d => d.hpr) ? JSON.stringify(PLAN.rules) : act;
    { const forced = c.d ? c.d.forced : /^switch/.test(act) && SN.restore(c.snap).p1.activeRequest.forceSwitch, mi = c.d ? c.d.me : NAMES.slice(0, N1).indexOf(c.me), fi = c.d ? c.d.foe : N1 + NAMES.slice(N1).indexOf(c.foe), k = [c.me, c.foe, act].join('|'); let g = step.find(x => x.k === k); if (!g) step.push(g = {k, me: c.me, foe: c.foe, act, p: 0, n: 0, hp: [1e9, -1], fhp: [1e9, -1]});
      const hull = (z, x) => [Math.min(z[0], x[0]), Math.max(z[1], x[1])]; g.p += c.p; g.n++; g.hp = hull(g.hp, c.box[mi]); g.fhp = hull(g.fhp, c.box[fi]); if (forced) g.forced = true; }
    c.act = akey; c.outs = []; const onFail = f => { f.cs = c; f.node = turn; fails.push(f); if (FIRST_FAIL && MODE === 'any' && !fails.some(x => x.confirmed)) { const cf = confirm(f); if (cf) f.confirmed = cf; } };
    const floor = MODE === 'model' && EPS > 0 ? EPS / Math.pow(10, Math.ceil(Math.log10(c.p) - 1e-9)) * (c.cl && c.cl.once ? 10 : 1) : 0; c.cutBy = {};
    c.go = () => {
    const ck = c.ck = sha(c.inner || 0, floor, snapId(c.snap), JSON.stringify(c.box), akey, MODE, AIKEY, ...ppSig(), HORIZON, USE_BOUNDS, ...(c.inner && c.hint ? [JSON.stringify(c.hint)] : [])), hit = USE_CACHE && storeGet(ck);
    if (hit) { HITS++; c.cutBy = hit.cutBy; c.cutOuts = c.inner ? OR.entryCuts(hit) : null; c.outs = c.sortedOuts = OR.entryOuts(hit); let conf = fails.some(x => x.confirmed); for (const f of hit.fails) { if (conf) break; const g = Object.assign({}, f); onFail(g); if (g.confirmed) conf = true; } c.explored = null; return; }   /* (one scan of the request's fails, not one per stored fail: only the pushed copy can become confirmed) */
    let res0 = null; c.explored = new Promise(ok => { res0 = ok; });   // resolved when the case's last path is in (pipelining)
    MISSES++; let left = 1; const fl = [], pure = [], pureCuts = [], cuts = []; c.cutOuts = c.inner ? [] : null;
    const mk = m0 => ({msg: {cid: c.cid, it: m0, act: c.fact, sid: snapId(c.snap), local: LOCAL, eps: EPS}, snap: c.snap, done: r => { RUNS += r.runs; left += r.push.length - 1; const RX = recvRec(r.rec); for (const x of r.sub || [Object.assign({box: m0.box}, r)]) { if (x.cut) cuts.push([JSON.stringify(x.box), x.cut]); if (x.fail) { fl.push(x.fail); onFail(Object.assign({}, x.fail)); } recvOuts(RX, x, REVERSE ? pure : null, c.outs, pureCuts, c.cutOuts); }
      if (!left) { c.cutBy = cutSum(cuts); if (USE_CACHE) { if (REVERSE) sortSame(pure, c); else { sortByTape(c.outs); c.sortedOuts = c.outs; } sortByTape(pureCuts); storeSet(ck, OR.packEntry(REVERSE ? pure : c.outs, pureCuts, {fails: fl, cutBy: c.cutBy})); } res0(); } return r.push.map(mk); }});
    tasks.push(mk({tape: [], box: c.box, from: 0, min: floor, inner: c.inner, hint: c.inner ? c.hint : undefined}));
    }; c.go();
  };
  // the incoming cases in order, each once its snapshot is in: a .line plan's pieces of it (the plan cases claiming parts of its box), and with EX
  // each new case's first path task at once; without EX every case's after this loop, as before
  if (PLAN.cases || EX || cases.some(c => c.th)) { const LV = []; for (const c of cases) { if (c.rp) await c.rp; thinKid(c); const n0 = LV.length, d = PLAN.cases ? descMemo(c.snap) : null; if (!d) LV.push(c); else { const pv = c.contrib && c.contrib[0][0].cl; let GS = [[null, pieces(d, c.box, c.scope, c.evt, pv)]];
      if (MU && GS[0][1].some(q => q.c === MU.C[MU.ok[0]])) { const P0 = PLAN; GS = MU.ok.map(j => { PLAN = MU.plans[j]; try { return [j, pieces(d, c.box, c.scope, c.evt, pv)]; } finally { PLAN = P0; } }); }
      for (const [grp, ps] of GS) for (const q of ps) { if (PLAN.only === turn && !(q.c && q.c.once)) continue; /* --try: the open spot alone */ const parts = ps.length === 1 ? c.parts : c.parts.filter(x => inBox(x.h, q.box)), p = ps.length === 1 ? c.p : parts.reduce((a, x) => a + x.w, 0); if (MODE === 'model' && !(p > 0)) continue; if (parts !== c.parts) PSK.set(parts, partsKey(c.parts) + '/' + JSON.stringify(q.box));
      LV.push(Object.assign({}, c, {cid: CID++, box: q.box, parts, p, d, cl: q.c, fact: q.act, ferr: q.err, src: c, via: q.via, blk: !!q.blocked, fit: q.fit || null, skips: q.skips, auto: !!q.auto}, MU ? {grp} : {})); } }
      if (EX) for (let j = n0; j < LV.length; j++) { const t0 = tasks.length; goCase(LV[j]); for (let i = t0; i < tasks.length; i++) EX.add(tasks[i]); } }
    if (PLAN.cases) { cases = LV; LEVELS[turn] = cases; } }
  if (!EX) for (const c of cases) goCase(c);
  const fkOf = c => { const k = c.ck + '|' + c.p + '|' + (c.parts ? partsKey(c.parts) : 'null'); let f = FKM.get(k); if (f === undefined) { f = sha(c.ck, c.p, JSON.stringify(c.parts)); if (FKM.size > MEMOMAX) FKM.clear(); FKM.set(k, f); } return f; };
  // move the case's HP points through every path of the case (model mode): exact odds, no simulation
  async function flow(list = cases) {
    const groups = new Map(), ptasks = [], outsOf = c => (c.cutOuts ? c.outs.concat(c.cutOuts) : c.outs);
    for (const c of list) { if (!c.ck) continue; if (c.done) continue; c.fk = fkOf(c); const h = FLOWM.get(c.fk); c.hint = null; if (h && h.length === outsOf(c).length) { c.done = true; c.hint = h.hint; outsOf(c).forEach((o, i) => { o.p = h[i].p; o.parts = h[i].parts; }); } }
    const gkOf = (c, o, pos, d) => c.cid + '|' + (pos === 0 ? 'first' : d ? d.k : JSON.stringify([PT(o).slice(0, pos), FROM(o)]));
    // the AI picks' groups: per decision (d.k) for settled paths, every such path adding its decision HP vectors; else per tape prefix and box,
    // the first path adding its HP points with the rolls before the pick. g.src: the paths (and picks) that add points; srcOf: per path, per pick
    const srcOf = new Map(), grpOf = new Map();   // grpOf: per path, per pick, its group
    for (const c of list) if (!c.done) for (const o of outsOf(c)) { const vy = VARY(o), ss = new Array(vy.length).fill(null), gg = new Array(vy.length); srcOf.set(o, ss); grpOf.set(o, gg);
      for (let vi = 0; vi < vy.length; vi++) { const ve = vy[vi], pos = ve[0], d = ve[3], gk = gkOf(c, o, pos, d); let g = groups.get(gk); gg[vi] = g; if (g && !d) continue; if (!g) groups.set(gk, gg[vi] = g = {c, d, pos, src: [], t: null, m: null, pts: [], probs: null}); g.src.push(ss[vi] = {o, pos, d}); } }
    for (const [, g] of groups) addPoints(g);
    for (const [, g] of groups) { const c = g.c; if (!(g.t ? g.t.n : g.m.size)) continue; seedBy(c.fk, g.pos, g.d ? g.d.k : ''); const lim = c.p > 0.03 ? 4 * PROBES : PROBES;
      if (g.t) pickProbes(g, lim); else { g.pts = thin([...g.m.values()].sort((x, y) => (g.d ? x.h[2][0] - y.h[2][0] || 0 : x.h[1][0] - y.h[1][0])), lim).map(({h: [hp, rv, hv, tp, rp]}) => ({hp, hv, tape: tp.map((t, j) => (t < 0 ? rv[rp.indexOf(j)] : t))})); g.m = null; }
      g.at = new Map(g.pts.map((x, i) => [x.hv ? x.hv.join() : i, i])); g.probs = g.pts.map(x => (x.hv && OD.get(odKey(g.d.k, x.hv))) || null);
      const need = g.pts.map((x, i) => i).filter(i => !g.probs[i]); if (!need.length) continue; const ask = need.map(i => ({hp: g.pts[i].hp, tape: g.pts[i].tape}));
      const pk = sha('probe', snapId(c.snap), c.act, JSON.stringify(ask), AIKEY), put = r => need.forEach((i, j) => { g.probs[i] = r[j]; if (g.d && r[j]) OD.set(odKey(g.d.k, g.pts[i].hv), r[j]); }), h = USE_CACHE && storeGet(pk); if (h) { put(h); continue; }
      // in chunks of 12 points: a group can have ~190, and one task per group left most workers idle at the end of a step
      const all = new Array(ask.length); let left = Math.ceil(ask.length / 12);
      for (let a = 0; a < ask.length; a += 12) ptasks.push({msg: {cid: c.cid, probe: ask.slice(a, a + 12), act: c.fact, sid: snapId(c.snap)}, snap: c.snap, done: r => { RUNS += r.runs; r.probs.forEach((x, j) => { all[a + j] = x; }); if (!--left) { put(all); if (USE_CACHE) storeSet(pk, all); } return []; }}); }
    await runAll(ptasks, () => false);
    // probe points where the AI gives odds to a pick that no path of the case follows there: the redo of a leaky case asks the AI at a few of them per pick (pop, it.hint)
    for (const [, g] of groups) { if (!g.probs) continue; const c = g.c, miss = new Map(), past = c.outs.filter(o => PTN(o) > g.pos), by = new Map();
      const takes = j => { let l = by.get(j); if (!l) by.set(j, l = past.filter(o => PTJ(o, g.pos) === j || VARY(o).some(([p, v]) => p === g.pos && Array.isArray(v) && v.includes(j)))); return l; };
      const fitsFrom = (o, h) => { for (let d = 0, n = FRN(o); d < n; d++) if (!(h[d] >= FRL(o, d) && h[d] <= FRH(o, d))) return false; return true; };   /* o.from.every((b, d) => h[d] >= b[0] && h[d] <= b[1]) */
      g.pts.forEach((pt, k) => { const pr = g.probs[k]; if (!pr) return; const fits = o => { if (!fitsFrom(o, pt.hp)) return false; const ot = PT(o); return pt.tape.every((v, j) => (ot[j] >= 0 ? ot[j] === v : v >= rlo(ot[j]) && v <= rhi(ot[j]))); };
        pr.forEach((x, j) => { if (x > 0 && !takes(j).some(fits)) { const l = miss.get(j); if (l) l.push(pt); else miss.set(j, [pt]); } }); });
      for (const ps of miss.values()) { const m = Math.min(6, ps.length); for (let i = 0; i < m; i++) { const pt = ps[m < 2 ? 0 : Math.round(i * (ps.length - 1) / (m - 1))]; (c.hint = c.hint || []).push({hp: pt.hp, tape: pt.tape}); } } }
    for (const c of list) if (c.hint) c.hint = [...new Map(c.hint.map(h => [JSON.stringify(h), h])).values()];
    // a case's kept kids stay in KQ/KK/KW (out after out from kb = 0) until its new points are made, all in one buffer (placePoints)
    for (const c of list) if (!c.done) { seedBy(c.fk); const P = c.parts, NP = P.length, cb = c.box, todo = []; let kb = 0; if (INB.length < NP) INB = new Int32Array(Math.max(2 * INB.length, NP));
      if (BXDIMS.length < cb.length) BXDIMS = new Int32Array(2 * cb.length);
      for (const o of outsOf(c)) { o.parts = []; o.p = 0; let nd = 0; for (let i = 0; i < cb.length; i++) if (FRL(o, i) > cb[i][0] || FRH(o, i) < cb[i][1]) BXDIMS[nd++] = i; if (DLO.length < nd) { DLO = new Float64Array(2 * nd); DHI = new Float64Array(2 * nd); } for (let t = 0; t < nd; t++) { DLO[t] = FRL(o, BXDIMS[t]); DHI[t] = FRH(o, BXDIMS[t]); }
      // the case's points in the path's box, in order (most paths have few or none: Roxanne's late text report, 17 of 288 on average, none for 63%).
      // None: p stays 0 and there are no kids, so all that is left is the one draw the thinning below makes (rng01 is drawn once per path)
      let ni = 0; for (let qi = 0; qi < NP; qi++) { const qh = P[qi].h; let t = 0; for (; t < nd; t++) { const i = BXDIMS[t]; if (qh[i] < DLO[t] || qh[i] > DHI[t]) break; } if (t === nd) INB[ni++] = qi; }
      if (!ni) { rng01(); continue; }
      const gg = grpOf.get(o), vy = VARY(o), ss = srcOf.get(o), RSof = rollsMemo(c, rgsW(o)), K = NP ? RSof(0).length : 1, NG = vy.length, turn = o.end === 'turn', cw = CW(o); if (PKKD.length < NG) { PKKD = new Int8Array(2 * NG); PKF = new Float64Array(2 * NG); }
      // per pick (module scratch PKG / PKV / PKMID / PKPOS / PKD: its group, value, mid factor, position, decision): the entry map PKLK (entryMap; its own
      // path's in a decision group, else the group's first path's), else the old lookups: PKRI = d's rolls by index into o.rg, PKRN = the rolls
      // before the pick ([n, position] pairs); PKKD: kd 0: odds the roll combo cannot change (the pick is first on the tape, the group has no
      // odds, or no roll comes before the pick): once per point; 1, 2: by entry (decision group, other); 3: as looked up before
      for (let gi = 0; gi < NG; gi++) { const ve = vy[gi], g = gg[gi], pos = ve[0], d = ve[3]; PKG[gi] = g; PKV[gi] = ve[1]; PKMID[gi] = ve[2]; PKPOS[gi] = pos; PKD[gi] = d; const e = PKLK[gi] = entryMap(g, d ? ss[gi] : g && g.src[0], o, d, K);
        if (d) { const R = d.rolls, ri = new Array(R.length); let ok = true; for (let j = 0; j < R.length; j++) { const y = ri[j] = rgIx(o, R[j].pos); if (!(y >= 0)) ok = false; } PKRI[gi] = ok ? ri : null; PKRN[gi] = undefined; }
        else { const rn = []; for (let n = 0, N = RGN(o); n < N; n++) { const j = RGJ(o, n); if (j < pos) rn.push(n, j); } PKRN[gi] = rn.length <= 20 ? rn : null; PKRI[gi] = undefined; }
        if (pos === 0 || !g.probs || (e && e.z)) PKKD[gi] = 0; else if (!e) PKKD[gi] = 3; else PKKD[gi] = d ? 1 : 2; }
      if (KQ.length < kb + ni * K) { const c2 = Math.max(2 * KQ.length, kb + ni * K), q2 = new Int32Array(c2), k2 = new Int32Array(c2), w2 = new Float64Array(c2); q2.set(KQ.subarray(0, kb)); k2.set(KK.subarray(0, kb)); w2.set(KW.subarray(0, kb)); KQ = q2; KK = k2; KW = w2; }
      // the factors multiply in the same order either way (flowLook / flowFac: the AI's odds for pick gi at point qi, roll combo k, and the weight factor they give)
      let nKid = 0; for (let x = 0; x < ni; x++) { const qi = INB[x], q = P[qi], qh = q.h, RS = RSof(qi), w0 = q.w * cw / RS.length;
        for (let gi = 0; gi < NG; gi++) if (PKKD[gi] === 0) PKF[gi] = flowFac(gi, flowLook(gi, qi, qh, 0, RS[0], o));
        for (let k = 0; k < RS.length; k++) { let w = w0;
          for (let gi = 0; gi < NG; gi++) { const kd = PKKD[gi]; if (kd === 0) { w *= PKF[gi]; continue; } const e = PKLK[gi], x = kd === 3 ? -1 : e.map[qi * e.K1 + k];
            w *= flowFac(gi, x < 0 ? flowLook(gi, qi, qh, k, RS[k], o) : kd === 1 ? bestD(PKG[gi], x) : bestH(PKG[gi], x)); }
          if (w <= 0) continue; o.p += w; if (!turn) continue; KQ[kb + nKid] = qi; KK[kb + nKid] = k; KW[kb + nKid] = w; nKid++; } }
      // the new HP points: rarer paths get fewer (total weight kept)
      const n = o.p > 0.02 * c.p ? 1e9 : Math.max(24, Math.ceil(10 * PARTS * o.p / c.p)), st = o.p / n; let u = st * rng01(), acc = 0, nk = 0;
      for (let i = 0; i < nKid; i++) { const w0 = KW[kb + i]; let w = w0; if (nKid > n) { acc += w0; let k = 0; while (u < acc) { k++; u += st; } if (!k) continue; w = k * st; } KQ[kb + nk] = KQ[kb + i]; KK[kb + nk] = KK[kb + i]; KW[kb + nk] = w; nk++; }
      if (nk) { todo.push(o, RSof, kb, nk); kb += nk; } }
      PKG.length = PKV.length = PKMID.length = PKPOS.length = PKD.length = PKLK.length = PKRI.length = PKRN.length = 0;   // (nothing of this case kept alive)
      if (todo.length) placePoints(P, todo, kb);
      if (c.fk) { if (FLOWM.size > 6000) FLOWM.clear(); FLOWM.set(c.fk, Object.assign(outsOf(c).map(o => ({p: o.p, parts: o.parts})), {hint: c.hint})); } }
  }
  // absorb's sortByTape after flow, or the order it gave the same outs before: before absorb a case's outs are in sortByTape's pre-flow order
  // (stored that way, or sorted by sortOuts / the redo), and outs that tie on both of its keys are equal in every field, so the positions map
  // (absD: the arrays in that order already: an option of tryAt's multi step absorbs a shared case again, and sortByTape again changes nothing)
  const absD = new WeakSet(), sortAbs = c => { const a = c.outs; if (REVERSE || MODE !== 'model' || !c.fk || a.length < 2) return sortByTape(a); if (absD.has(a)) return a; const m = ABSO.get(c.fk);
    if (m !== undefined && m.length === a.length) { const pre = a.slice(); for (let j = 0; j < m.length; j++) a[j] = pre[m[j]]; absD.add(a); return a; }
    const pos = new Map(); a.forEach((o, i) => pos.set(o, i)); sortByTape(a); const ord = new Int32Array(a.length); for (let j = 0; j < a.length; j++) ord[j] = pos.get(a[j]);
    if (ABSO.size > ABSOMAX || ABSO.len > ABSOLEN) { ABSO.clear(); ABSO.len = 0; } ABSO.set(c.fk, ord); ABSO.len += ord.length; absD.add(a); return a; };
  // a next-step entry made from its first out: what the merge, the kids and the rep replay read of it (a record out has no fields to copy)
  const entryOf = o => ({key: o.key, box: BOX(o), p: o.p, parts: o.parts ? [o.parts] : null, me: o.me, foe: o.foe, contrib: [[o.par, PT(o)]], scope: o.scope, evt: o.evt, rep: {tape: REPTAPE(o), hp: REPHP(o), cid: o.rc, snap: o.rs}, par: o.par});
  function absorb(c, r) {
    for (const o of (r.out === c.outs ? sortAbs(c) : sortByTape(r.out))) { if (MODE === 'any') o.p = 1; else if (!(o.p > 0) || o.end === 'LOSS') continue; o.par = c; o.scope = NSCOPE(c.scope, c.cl, c.via); REPSET(o, c.cid, c.snap); if (o.end === 'WIN') { if (MODE === 'any') wins = 1; continue; }
      const k0 = o.key + (o.scope.length ? '|then ' + o.scope.join() : '') + evKey(o) + (EXACT ? '|' + BOXLO(o).join() : ''); let k = k0, e;   // a branch with other then cases in reach stays apart
      // same structure but far-apart HP (a hit and a miss, a crit and a non-crit) stays a separate case: that is how a player thinks of it
      for (let q = 0; ; q++) { k = k0 + '#' + q; e = next.get(k); if (!e || EXACT || q >= 11 || e.box.every(([a, b], i) => (o.p < 1e-3 && e.p < 1e-2 ? 0.2 : 1) * Math.max(a, BXL(o, i)) - Math.min(b, BXH(o, i)) <= (i < N1 && NAMES[i] !== o.me ? 0.3 : GAP) * MAXHP[i] && (a > 0) === (BXL(o, i) > 0) && ((i < N1 && !o.me.split(' + ').includes(NAMES[i])) || (b === MAXHP[i]) === (BXH(o, i) === MAXHP[i])))) break; }
      if (e) { e.box = e.box.map(([a, b], i) => [Math.min(a, BXL(o, i)), Math.max(b, BXH(o, i))]); e.p += o.p; if (e.parts) e.parts.push(o.parts); e.contrib.push([o.par, PT(o)]); o.to = e; } else next.set(k, o.to = entryOf(o)); }   // o.to, .kid: the tree (tree.js)
  }
  // a case whose odds do not add up hides an AI pick that only happens inside its HP box: redo it with points inside the box
  // (also a small case that loses over 1% of itself: the tree flags those as a checker bug)
  const isLeaky = c => { const lk = c.ck && !c.inner ? c.p - c.outs.reduce((a, o) => a + o.p, 0) - cutOf(c) : 0; return lk > Math.max(EPS / 10, 1e-6) || (lk > 1e-5 && lk > 0.01 * c.p); };
  if (PIPE && !fails.some(f => f.confirmed)) {   // per case: paths -> flow -> leak check -> redo -> flow, cases side by side (same answers as the phase-by-phase order below)
    // a budget (the editor's text report) is checked as the phase-by-phase path checks it: the exploration stops once over it, and a step
    // whose exploration ended over it is OVER BUDGET (in model mode no fail is ever confirmed, so that is the only early stop)
    let late = false, gone = false, abortT = null; const explore = (EX ? (EX.seal(), EX.done) : runAll(tasks, BUDGET ? () => LATE() || gone : () => gone || ABORT)).then(() => { late = !!BUDGET && LATE(); });   /* no budget: never stopped (a half-explored case must not reach flow's cache) */
    // a client that hangs up stops the step now, not at the next turn (gone: this step was abandoned; ABORT itself is reset by the next request)
    const aborted = new Promise(ok => { abortT = setInterval(() => { if (ABORT) ok('ABORT'); }, 100); });
    const stepDone = Promise.all([explore, ...cases.map(async c => { if (c.explored) await Promise.race([c.explored, explore]); if (late || gone) return; sortOuts(c); await flow([c]); if (gone || !isLeaky(c)) return;
      for (let i = fails.length - 1; i >= 0; i--) if (fails[i].cs === c) fails.splice(i, 1); c.inner = 1; c.done = false; c.outs = []; c.cutBy = {}; const t0 = tasks.length; c.go(); STAT.inner = (STAT.inner || 0) + 1;
      await runAll(tasks.slice(t0), () => gone || ABORT); if (gone) return; sortByTape(c.outs); if (c.cutOuts) sortByTape(c.cutOuts); await flow([c]); })]);
    stepDone.catch(() => {});   /* after an abort its late rejection (the pool terminated under it) must not reach the process */ try { if (await Promise.race([stepDone, aborted]) === 'ABORT' || ABORT) { gone = true; throw new Error('OVER BUDGET'); } } catch (e) { gone = true; throw e; } finally { clearInterval(abortT); }   /* a step that fails (a task's error) stops its other cases' branches too: left running, they queued tasks into the next request's runs */
    if (late) throw new Error('OVER BUDGET');
    for (const c of cases) for (const o of c.outs) { if (o.nd && o.p > 0) risk.push({cs: c, node: turn, p: o.p, dead: o.nd, why: o.why, tape: PT(o)}); if (o.end === 'WIN') { wins += o.p; if (c.cl) c.cl.win = (c.cl.win || 0) + o.p; } if (o.end === 'LOSS') losses += o.p; }
  } else {
  if (!fails.some(f => f.confirmed)) await runAll(tasks, () => LATE() || fails.some(f => f.confirmed)); if (LATE()) throw new Error('OVER BUDGET');
  for (const c of cases) sortOuts(c);
  if (MODE === 'model' && !fails.some(f => f.confirmed)) { await flow();
    const leaky = cases.filter(isLeaky);
    if (leaky.length) { tasks.length = 0; for (const c of leaky) { for (let i = fails.length - 1; i >= 0; i--) if (fails[i].cs === c) fails.splice(i, 1); c.inner = 1; c.done = false; c.outs = []; c.cutBy = {}; c.go(); } STAT.inner = (STAT.inner || 0) + leaky.length; await runAll(tasks, () => false); for (const c of leaky) { sortByTape(c.outs); if (c.cutOuts) sortByTape(c.cutOuts); } for (const c of cases) if (!leaky.includes(c)) c.done = true; await flow(); }
    for (const c of cases) for (const o of c.outs) { if (o.nd && o.p > 0) risk.push({cs: c, node: turn, p: o.p, dead: o.nd, why: o.why, tape: PT(o)}); if (o.end === 'WIN') { wins += o.p; if (c.cl) c.cl.win = (c.cl.win || 0) + o.p; } if (o.end === 'LOSS') losses += o.p; } }
  }
  if (MODE === 'model') for (const c of cases) pruned += cutOf(c);
  const LVc = cases, KIDS = [], RTM = new Map(), RTA = [];
  for (const j of MU ? MU.ok : [null]) { if (MU) next = new Map();   // an option's own next step: the shared cases and its own, in case order
  for (const c of LVc) if (!MU || c.grp == null || c.grp === j) absorb(c, {out: c.outs});   // case order, then tape order: the representative never depends on worker timing
  for (const [k, e] of [...next]) if (MODE === 'model' && e.p < EPS) { next.delete(k); pruned += e.p; }
  const K = [...next.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(x => x[1]);
  // the kids, and their rep replays (a kid's snapshot: its representative out replayed) on the pool while the main thread thins the kids' HP
  // points. In PIPE mode (not a goal option's step) the step does not wait for its reps: a kid's rp resolves with its own, and the next step
  // starts each case once its snapshot is in (EX). A stop (budget, client gone) drops no rep (their runAll has no stop): the request ends OVER
  // BUDGET and the server replaces its pool, which ends the reps still running; nothing waits on them
  cases = K.map(o => (o.kid = {cid: CID++, key: o.key, box: o.box, p: o.p, parts: null, me: o.me, foe: o.foe, contrib: o.contrib, scope: o.scope, evt: o.evt})); let repP = null;
  if (!fails.some(f => f.confirmed)) { const rt = [], KC = cases; K.forEach((o, i) => { const rk = sha('rep', o.par.act, snapId(o.rep.snap), JSON.stringify([o.rep.hp, o.rep.tape]), MODE), h = USE_CACHE && storeGet(rk); if (h) { KC[i].snap = h; return; }
    if (MU) { const w = RTM.get(rk); if (w) { w.push(KC[i]); return; } RTM.set(rk, [KC[i]]); }   // the same snapshot for every option that has it: one replay
    rt.push({msg: {cid: o.rep.cid, act: o.par.fact, rep: {hp: o.rep.hp, tape: o.rep.tape}, sid: snapId(o.rep.snap)}, snap: o.rep.snap, done: r => { RUNS += r.runs; if (r.sid) { snapId.put(r.snap, r.sid); if (!DM.has(r.sid)) DM.set(r.sid, r.desc); } if (MU) { for (const kd of RTM.get(rk)) kd.snap = r.snap; } else KC[i].snap = r.snap; if (USE_CACHE) storeSet(rk, r.snap); if (KC[i].rpOk) KC[i].rpOk(); return []; }, kid: KC[i]}); });
    if (MU) RTA.push(...rt); else if (PIPE && rt.length) { POOL.burst = Math.ceil(rt.length / POOL.ws.length) + 1; const rp0 = runAll(rt.slice().reverse(), () => false); POOL.burst = 0;   /* all at once (the main thread is busy for a while now), the first kid's first */
      for (const t of rt) { const kd = t.kid; kd.rp = new Promise((ok, no) => { kd.rpOk = ok; rp0.catch(no); }); kd.rp.catch(() => {}); } } else repP = runAll(rt, () => false); }
  K.forEach(o => { if (o.parts) { if (PIPE && !MU) o.kid.th = o; else o.kid.parts = thinAll(o); } }); if (repP) await repP;   // (in K order, as before; in PIPE mode in the next step's loop, kid by kid)
  KIDS.push(...cases); }
  if (MU) { cases = KIDS; if (RTA.length) await runAll(RTA, () => false); }
  if (V) console.log(`  (${RUNS - before} runs)`);
}
for (const c of cases) { if (c.rp) await c.rp; thinKid(c); }   // the last step's reps and points (the cases left open read them)
open = cases.length;
const hurt = f => f.dead[0] === 'LOSS' || f.dead.some(n => !isSack(n)), pc = x => { const v = 100 * x; return (v === 0 ? '0' : v >= 99.95 && v < 100 ? v.toFixed(3) : v >= 1 ? v.toFixed(1) : v >= 0.00095 ? String(+v.toPrecision(2)) : '<0.001') + '%'; }, rg = (a, z) => (a === z ? '' + a : a + '-' + z), one = x => x.replace(/ \d+\.\d%$/, '');
const alive = c => c.box.slice(0, N1).every((x, i) => x[1] > 0 || isSack(NAMES[i]) || startHP[i] <= 0), norule = fails.filter(f => f.dead[0] === 'NO RULE'), anyDeath = risk.filter(hurt).filter(f => alive(f.cs)).reduce((a, f) => a + f.p, 0), stopped = MODE === 'model' && open > 0 && turn < HORIZON;
// a mon whose perish count is on its last turn faints whatever the dice do: the exact fights keep only dice labels, so the count is read off the
// position the turn starts from (its volatile has one turn left there)
const PERISHC = new Map(), perishOf = f => { if (!String(f.cs.snap || '').includes('perishsong')) return '';
  if (!PERISHC.has(f.cs)) { let r = {due: [], by: ''}; try { const all = mons(SN.restore(f.cs.snap)); r = {due: all.map((p, i) => (p.volatiles.perishsong && p.volatiles.perishsong.duration === 1 ? NAMES[i] : null)).filter(Boolean), by: LIN.perishCause(all)}; } catch (e) { /* the position was dropped: the label stays the AI's move */ } PERISHC.set(f.cs, r); }
  const r = PERISHC.get(f.cs); return f.dead.some(n => (n === 'LOSS' ? r.due.some(q => NAMES.indexOf(q) < N1) : r.due.includes(n))) ? r.by : ''; };   // (LOSS: our last mon)
const perMon = {}, causes = {}; for (const f of risk) { for (const n of f.dead) if (n !== 'LOSS') perMon[n] = (perMon[n] || 0) + f.p; if (!hurt(f)) continue; const ai = f.why.filter(x => /^AI (?!sends|coin)/.test(x)).map(x => one(x).slice(3))[0] || 'chip damage', crit = f.why.some(x => x === ai + ' crit'), tr = f.why.find(x => /^trust \S+: trusted death/.test(x)), k = tr ? `${f.dead.join(' + ')}: ${tr}, step ${f.node}` : `${f.dead.join(' + ')}: ${perishOf(f) || `${f.cs.foe} ${ai}${crit ? ' (crit)' : ''}`}, step ${f.node} (${f.cs.me} in)`; const c = causes[k] = causes[k] || {p: 0, top: f}; c.p += f.p; if (f.p > c.top.p) c.top = f; }
const top = Object.entries(causes).sort((a, b) => b[1].p - a[1].p), bad = fails.filter(f => f.dead[0] !== 'NO RULE'), nrp = norule.reduce((a, f) => a + f.cs.p, 0), nrSafe = norule.filter(f => alive(f.cs)).reduce((a, f) => a + f.cs.p, 0), mass = wins + losses + nrp + pruned + cases.reduce((a, c) => a + c.p, 0);
const verdict = MODE === 'any' ? (fails.length ? 'NOT SAFE' : open ? 'UNFINISHED' : 'PROVEN SAFE') : stopped ? 'STOPPED' : open ? 'UNFINISHED' : norule.length && nrSafe > 0 ? 'INCOMPLETE PLAN' : risk.some(hurt) ? 'RISK' : pruned > 0 ? 'SAFE' : 'PROVEN SAFE';
const story = MODE === 'any' ? (bad.find(f => f.confirmed) || {}).confirmed : !PLAN.cases && top.length && top[0][1].p > 1e-4 ? confirm(Object.assign({}, top[0][1].top), 80) : null;
// the STEER rows: uncovered situations grouped by matchup and state (a row at COVER or more is a coverage error: CLAUDE.md "no STOPs on cards")
const COVER = 0.001; function steerGroups() { const hull = (z, x) => [Math.min(z[0], x[0]), Math.max(z[1], x[1])];
  const G = new Map(); for (const f of norule) { const c = f.cs, d = c.d, st = d ? [d.forced ? 'send' : '', d.web ? 'web' : '', d.fweb ? 'foe web' : '', d.rocks ? 'rocks' : '', ...LIN.hzTags(d), ...(DBL ? [...d.mes, ...d.foes].filter(q => q >= 0).flatMap(q => [d.status[q] && d.status[q] !== 'fnt' && NAMES[q] + ' ' + d.status[q], ...Object.entries(d.boosts[q] || {}).filter(x => x[1]).map(([k, v]) => `${NAMES[q]} ${k} ${v > 0 ? '+' : ''}${v}`)]) : [d.status[d.me] && d.status[d.me] !== 'fnt' && 'me ' + d.status[d.me], d.status[d.foe] && 'foe ' + d.status[d.foe], ...['me', 'foe'].flatMap(w => Object.entries(d.boosts[w]).filter(x => x[1]).map(([k, v]) => `${w} ${k} ${v > 0 ? '+' : ''}${v}`))]), f.why[0] === 'steer' || c.blk || /^steer by line /.test(f.why[0]) ? '' : '!! ' + f.why[0]].filter(Boolean).join(', ') : '', bl = c.blk ? {line: c.cl.line, why: c.ferr, fits: c.fit ? c.fit.line : null} : null, pl = /^steer by line (\d+)$/.exec(f.why[0]), k = [c.me, c.foe, st, bl ? JSON.stringify(bl) : '', pl ? 'planned ' + pl[1] : ''].join('|'); let g = G.get(k);
    const bx = c.box.map((b, i) => { const v = (c.parts || []).map(q => q.h[i]); return v.length ? [Math.min(...v), Math.max(...v)] : b; }); if (!g) G.set(k, g = {c, st, p: 0, t: [99, 0], box: bx, fs: [], blocked: bl, planned: pl ? {line: +pl[1]} : null}); else g.box = g.box.map((b, i) => hull(b, bx[i])); g.p += c.p; g.t = hull(g.t, [f.node, f.node]); g.fs.push(f); } return G; }
// planned steers (a case says -> steer) apart from unplanned ones (no case matches, or the one that matches can't act): shares of fights, and per steer line
function steerSplit() { const by = new Map(); let planned = 0, unplanned = 0; for (const g of steerGroups().values()) { if (g.planned) { planned += g.p; by.set(g.planned.line, (by.get(g.planned.line) || 0) + g.p); } else unplanned += g.p; }
  return {planned, plannedBy: [...by].map(([line, p]) => ({line, p})).sort((a, b) => b.p - a.p), unplanned}; }
// doubles: the AI's exact odds at an open spot (no case acts there, so no turn was played): its battle is rebuilt and the doubles AI asked,
// slot 1's pick and then slot 2's for each pick of slot 1 (slot 2 reads its partner's move this turn), over EVERY HP point of the spot, weighted
// (the same state at the same HPs asked once). It used the 3 likeliest points until 2026-12-02, which hid picks made only at some HPs (sample.js steerAi).
// "Dedenne: Dazzling Gleam 68%, Electroweb > Parasect 32%; Clefairy: Follow Me 50%, Helping Hand 50%", or '' (singles: the tree has them)
function steerAi(g) { if (!DBL || MODE !== 'model' || process.env.RNB_NO_STEER_AI) return '';
  const pts = []; for (const f of g.fs) { const c = f.cs; if (!c || !c.snap) continue; const ps = c.parts && c.parts.length ? c.parts : [{h: c.box.map(b => b[0]), w: 1}], tw = ps.reduce((a, q) => a + q.w, 0) || 1; for (const q of ps) pts.push({snap: c.snap, h: q.h, w: c.p * q.w / tw}); }
  { const M = new Map(); for (const q of pts) { const k = q.snap + '|' + q.h.join(), e = M.get(k); if (e) e.w += q.w; else M.set(k, q); } pts.length = 0; pts.push(...M.values()); }
  pts.sort((a, b) => b.w - a.w); if (!pts.length) return '';
  const sv = {TAPE, POS, REC, ROLLV, PROBE, BAT, CKEY, GKEY, FIRST, ATCALL, EV, ACTED}, A = new Map(), WM = new Map();
  const add = (by, key, w) => { let e = A.get(by); if (!e) A.set(by, e = new Map()); e.set(key, (e.get(key) || 0) + w); WM.set(by, (WM.get(by) || 0) + w); };
  const keyOf = r => { const m = r.mv && r.mv.m && r.mv.m[r.v], i = m ? r.label.indexOf(' ' + m, 2) : -1; return (i >= 0 ? r.label.slice(i + 1) : r.label.replace(/^AI \S+ /, '')).replace(/ [\d.]+%$/, ''); };   // without the odds: one key per move and target over every point   // the label is 'AI <mon> <move>[ -> <target>] <odds>'; the mon's name can have spaces
  try { for (const pt of pts) {
      const one = tape => { let ps = PARSED.get(pt.snap); if (!ps) PARSED.set(pt.snap, ps = JSON.parse(pt.snap)); BAT = SN.restore(Object.assign({}, ps, {log: ps.log.slice()})); const mem = SN.mem2(BAT); SN.hook2(BAT, line);
        mons(BAT).forEach((p, i) => { if (pt.h[i] > 0 && p.hp !== pt.h[i]) p.sethp(pt.h[i]); }); const r2 = BAT.p2.activeRequest; if (!r2 || r2.wait || r2.forceSwitch) return null;
        TAPE = tape; POS = 0; REC = []; ROLLV = new Map(); PROBE = -1; CKEY = sidOf(pt.snap) + '|'; GKEY = SIDG.has(pt.snap); FIRST = false; ATCALL = null; EV = null; ACTED = new Set(); const rr = Math.random;
        try { SN.S2.aiMoveChoices(BAT, mem, line); } finally { Math.random = rr; } return REC.slice(); };
      const r0 = one([]); if (!r0) continue; const i0 = r0.findIndex(r => r.kind === 'ai' && r.w); if (i0 < 0) continue;
      const w0 = r0[i0].w, s0 = w0.reduce((a, b) => a + b, 0) || 1;
      w0.forEach((p0, v0) => { if (!(p0 > 0)) return; const r1 = one(r0.slice(0, i0).map(r => r.v).concat([v0])); if (!r1) return; const a0 = r1[i0]; add(a0.mv ? a0.mv.by : 0, keyOf(a0), pt.w * p0 / s0);
        const i1 = r1.findIndex((r, k) => k > i0 && r.kind === 'ai' && r.w); if (i1 < 0) return; const w1 = r1[i1].w, s1 = w1.reduce((a, b) => a + b, 0) || 1;
        w1.forEach((p1, v1) => { if (!(p1 > 0)) return; const r2 = one(r1.slice(0, i1).map(r => r.v).concat([v1])); if (r2 && r2[i1]) add(r2[i1].mv ? r2[i1].mv.by : 1, keyOf(r2[i1]), pt.w * p0 / s0 * p1 / s1); }); }); } }
  catch (e) { if (process.env.RNB_DEBUG) console.error('steerAi', e); return ''; }
  finally { ({TAPE, POS, REC, ROLLV, PROBE, BAT, CKEY, GKEY, FIRST, ATCALL, EV, ACTED} = sv); }
  return [...A].sort((a, b) => a[0] - b[0]).map(([by, e]) => `${NAMES[by] || '?'}: ` + [...e].map(([k, w]) => [k.replace(/ -> /g, ' > ').replace(/ [\d.]+%$/, ''), Math.round(100 * w / WM.get(by))]).filter(z => z[1] >= 1).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, v]) => `${k} ${v}%`).join(', ')).join('; '); }
function lineReport() { for (const w of chk.warn) print('WARNING ' + w); for (const w of LIN.warnText(PLAN)) print('WARNING ' + w); const R = n => (n[0] === n[1] ? '' + n[0] : n.join('-')), hull = (z, x) => [Math.min(z[0], x[0]), Math.max(z[1], x[1])];
  const dp = new Map(); for (const f of risk) if (hurt(f)) { const c = LIN.ownCase(PLAN, f.cs.cl); dp.set(c, (dp.get(c) || 0) + f.p); }
  for (const c of PLAN.cases) print(`${String(c.line).padStart(3)}  ${c.text.replace(/\s+/g, ' ').padEnd(62)} ${c.used ? (MODE === 'any' ? 'used' : c.p > 1.02 ? ('x' + c.p.toFixed(1)).padStart(7) : pc(Math.min(1, c.p)).padStart(7)) + (dp.get(c) ? '  death ' + pc(dp.get(c)) : '') : ' unused'}${LIN.caseNote(c, MODE === 'any' ? null : pc)}`);
  const G = steerGroups(), all = [...G.values()].sort((a, b) => b.p - a.p), nErr = all.filter(g => g.p >= COVER).length, nPl = all.filter(g => g.p >= COVER && g.planned).length;   // ids g1.. over both lists, as --tree numbers its goals
  const openP = open ? cases.reduce((a, c) => a + c.p, 0) : 0, plP = all.filter(g => g.planned).reduce((a, g) => a + g.p, 0), unP = all.filter(g => !g.planned).reduce((a, g) => a + g.p, 0), tot = plP + unP + openP; print(`  -  unplanned steer (no case acts)`.padEnd(67) + ' ' + pc(unP).padStart(7));
  const r = (x, k) => (x[1] === 0 ? 'fainted' : x[0] === MAXHP[k] ? 'full' : R(x)), pairs = g => [g.c.d.mes, g.c.d.foes].map(L => L.filter(q => q >= 0).map(q => NAMES[q] + ' ' + r(g.box[q], q)).join(' + ')).join(' vs ');
  const what = g => { const i = NAMES.indexOf(g.c.me), j = N1 + NAMES.slice(N1).indexOf(g.c.foe); return DBL ? pairs(g) : `${g.c.me} ${r(g.box[i], i)} vs ${g.c.foe} ${r(g.box[j], j)}`; };
  const sideName = (i, d) => (DBL ? NAMES[i] : i === d.me ? 'me' : i === d.foe ? 'foe' : NAMES[i]), tags = g => g.tags || (g.tags = [...(g.st || '').split(', ').filter(Boolean), ...LIN.fieldTags(g.fs.filter(f => f.cs.d).map(f => ({d: f.cs.d, w: f.cs.p})), sideName)]);
  const fxAll = g => (g.fs[0].cs.d ? g.fs[0].cs.d.fx : []).filter(f => !/^\d+:no item$/.test(f) && g.fs.every(q => q.cs.d && q.cs.d.fx.includes(f))).map(f => f.replace(/^(\d+):/, (_, i) => sideName(+i, g.fs[0].cs.d) + ' '));   // as a case's conditions, like the tree's stub
  const row = (g, label) => print(`${pc(g.p).padStart(8)}  ${('g' + (all.indexOf(g) + 1)).padEnd(4)}${label}${what(g)}${tags(g).length ? '  [' + tags(g).join(', ') + ']' : ''}   turn ${R(g.t)}`);
  const list = (L, head, each) => { if (!L.length) return; print(head); L.slice(0, V ? 999 : 8).forEach(each); if (L.length > 8 && !V) print(`          and ${L.length - 8} more (-v)`); };
  list(all.filter(g => g.planned), `\nPLANNED STEERS (${LIN.PLANNED_WHAT}; g1.. = the goals of --tree${nPl ? `; at ${pc(COVER)} of fights or more a card still needs a case there` : ''}):`, g => { const cs = [...(g.st || '').split(', ').filter(x => x && x !== 'send'), ...fxAll(g)];
    row(g, `planned, line ${g.planned.line}  `); print(`          paste: ${what(g)}${cs.length && !DBL ? ' if ' + cs.join(', ') : ''} -> ${g.c.d && g.c.d.forced ? 'send ' : ''}`); });
  list(all.filter(g => !g.planned), `\nUNPLANNED STEERS (${LIN.UNPLANNED_WHAT}; g1.. = the goals of --tree${nErr > nPl ? `; ERROR = ${pc(COVER)} of fights or more: each needs a case` : ''}):`, g => { row(g, g.p >= COVER ? 'ERROR ' : '');
    if (g.blocked) print('          ' + LIN.blockedText(PLAN, g.blocked)); { const ai = steerAi(g); if (ai) print('          AI: ' + ai); } if (g.p > 0.2 * tot || V) print('          party: ' + NAMES.slice(0, N1).map((n, k) => n + ' ' + r(g.box[k], k)).join(', ')); });
  if (open) print(`${open} case(s) still going after ${HORIZON} turns`);
  if (MODE === 'any') print(`\n${fails.some(f => f.dead[0] !== 'NO RULE') ? 'NOT SAFE: ' + (story || [bad[0].dead.join() + ' <- ' + bad[0].why.join('; ')]).join('\n  ') : G.size ? 'no death in what the cases cover; steer is open' : open ? 'UNFINISHED' : 'PROVEN SAFE: nobody faints except planned sacks, whatever the AI clicks and however the dice land'}`); else print(`\nunplanned death ${pc(anyDeath)} (in what the cases cover)   win ${pc(wins)}   planned steer ${pc(plP)}   unplanned steer ${pc(unP)}${openP ? `   still going ${pc(openP)}` : ''}   too rare to follow ${pc(pruned)}${nErr ? `   COVERAGE ERRORS ${nErr}${nPl ? ` (${nPl} planned)` : ''}` : ''}`); for (const [n, p] of Object.entries(perMon).sort((a, b) => b[1] - a[1])) print(`  ${n.padEnd(14)} ${pc(p)}${isSack(n) ? '  (planned)' : ''}`); top.slice(0, V ? 99 : 4).forEach(([k, v]) => print(`  ${pc(v.p).padStart(7)}  ${k}`));
  if (MODE !== 'any') for (const l of LIN.trustText(PLAN, pc)) print(l);
  print(`${RUNS} runs, ${HITS}/${HITS + MISSES} reused, ${((now() - T0) / 1000).toFixed(2)} s`); if (V) print('  bounds ' + JSON.stringify(STAT)); }
const ms = (now() - T0) / 1000, unused = PLAN.rules.map((r, i) => [r, i]).filter(([, i]) => !USED.has(i)).map(([r, i]) => i + 1), _c = (CUTP = Math.max(pruned, 1 - mass)), res = {verdict, ai: MODE, anyDeath, deaths: perMon, loss: losses, noRule: nrp, notFollowed: pruned, unaccounted: 1 - mass, steps: turn, runs: RUNS, seconds: ms};
if ((PLAN.cases && PLAN.quiet) || TREE) {} else if (PLAN.cases && !JSONOUT) lineReport(); else if (JSONOUT) print(JSON.stringify(Object.assign(res, {causes: top.map(([k, v]) => ({what: k, p: v.p})), warnings: [...chk.warn, ...LIN.warnJson(PLAN)], story, coverageErrors: PLAN.cases ? [...steerGroups().values()].filter(g => g.p >= COVER).length : 0, ...(PLAN.trusts ? {trusted: LIN.trustRows(PLAN).map(({from, ...r}) => Object.assign(r, {from}))} : {}), ...(PLAN.cases ? steerSplit() : {}), tree: steps.map(s => s.map(({k, ...g}) => g))})));
else { for (const w of chk.warn) print('WARNING ' + w); print(`${PLAN.trainer}  (${MODE === 'any' ? 'AI may click anything' : 'AI model'})`);
  steps.forEach((st, i) => st.sort((a, b) => b.p - a.p).forEach((g, j) => { const full = (n, r) => (r[0] === r[1] && r[0] === MAXHP[n] ? '' : ' ' + rg(...r)), mi = NAMES.slice(0, N1).indexOf(g.me), fi = N1 + NAMES.slice(N1).indexOf(g.foe);
    print(`${j ? '   ' : String(i + 1).padStart(2) + ' '} ${(g.me + full(mi, g.hp) + ' vs ' + g.foe + full(fi, g.fhp)).padEnd(46)} ${(g.forced ? 'send ' + g.act.slice(7) : g.act.replace(/^move /, '')).padEnd(24)} ${MODE === 'model' ? pc(g.p).padStart(7) : ''}${V ? `  [${g.n} case${g.n > 1 ? 's' : ''}]` : ''}`); }));
  print(''); if (MODE === 'any') print(verdict + (verdict === 'PROVEN SAFE' ? `: nobody faints${(PLAN.sacks || []).length ? ' except the planned sacks' : ''}, whatever the AI clicks and however the dice land` : ''));
  else { print(verdict + ': ' + (verdict === 'STOPPED' ? `death risk is already ${pc(anyDeath)} after step ${turn}; later steps not checked (--full for the rest)` : `P(any ${(PLAN.sacks || []).length ? 'unplanned ' : ''}death) ${pc(anyDeath)}${losses > 0 ? `, P(loss) ${pc(losses)}` : ''}`));
    for (const [n, p] of Object.entries(perMon).sort((a, b) => b[1] - a[1])) print(`  ${n.padEnd(14)} ${pc(p)}${isSack(n) ? '  (planned)' : ''}`); if (top.length) print('Causes:'); top.slice(0, V ? 99 : 6).forEach(([k, v]) => print(`  ${pc(v.p).padStart(7)}  ${k}`)); }
  const nr = {}; norule.forEach(f => { const k = f.why[0].replace('plan has no rule vs', 'no rule vs') + (alive(f.cs) ? '' : ' (after a death)'); nr[k] = (nr[k] || 0) + f.cs.p; }); Object.entries(nr).forEach(([k, p]) => print(`MISSING RULE  ${MODE === 'model' ? pc(p) + '  ' : ''}${k}`));
  if (bad.length && !story && MODE === 'any') print(`  ${bad.length} failing branches, none replayed (could be a false alarm): step ${bad[0].node}: ${bad[0].dead.join()} <- ${bad[0].why.join('; ')}`);
  if (story) { print('One fight where it happens (replayed on the real sim):'); story.forEach(l => print('  ' + l)); }
  if (open && !stopped && !fails.some(f => f.confirmed)) print(`${open} case(s) still open after ${HORIZON} steps`); if (unused.length && !stopped && !fails.length) print(`Rules never needed: ${unused.join(', ')}`);
  print(`${MODE === 'model' ? `Not followed (rare) ${pc(pruned)}; unaccounted ${pc(Math.abs(1 - mass))}; ` : ''}${turn} steps, ${RUNS} runs${HITS ? `, ${HITS}/${HITS + MISSES} cases reused` : ''}, ${ms.toFixed(1)} s`); if (V) print('  bounds ' + JSON.stringify(STAT)); }
// ---------- fuzz audit: uniform AI moves, crit-heavy dice; every reached state must lie inside a case of its turn ----------
const FUZZ = +arg('fuzz', 0);
if (FUZZ) { FACT = null; let out = 0, dead = 0, nokey = 0, win = 0, states = 0;
  for (let i = 0; i < FUZZ; i++) { let snap = startSnap, hp = startHP, hist = []; RND = true;
    for (let t = 1; t <= HORIZON; t++) { const r = run(snap, hp, [], new Map(), true); if (!r.feasible) break; if ((r.dead.length && MODE === 'any') || r.end === 'LOSS') { dead++; break; } if (r.end === 'WIN') { win++; break; }
      states++; hist.push(hp.join()); const L = (LEVELS[t + 1] || []).filter(c => c.key === r.key); if (!L.length) { nokey++; if (nokey <= 4) { console.log('  NOKEY T' + (t + 1), hp.join(), '->', r.hp.join(), 'pri', JSON.stringify(hist), r.rec.map(x => x.kind + ':' + (x.label || x.v)).join(', ')); console.log('   key', r.key); (LEVELS[t + 1] || []).forEach(c => console.log('   had', JSON.stringify(c.box), c.key)); } break; } if (!L.some(c => r.hp.every((h, j) => h >= c.box[j][0] && h <= c.box[j][1]))) { out++; if (out <= 2) console.log('  OUTSIDE', r.hp.join(), JSON.stringify(L.map(c => c.box))); break; }
      snap = r.snap; hp = r.hp; } RND = false; }
  console.log(`  FUZZ ${FUZZ} adversarial fights: ${win} wins, ${dead} deaths, ${states} states checked, ${out} outside the proven ranges, ${nokey} with an unproven structure`); }
return {norule, risk, MAXHP, cases, hurt, pc, LEVELS, LEVEL0, steps: turn, wins, losses, pruned, top, perMon, verdict, anyDeath, mass, seconds: ms, cutOf, startHP, warn: chk.warn, runs: RUNS, alive, steerGroups};
}
// --quick: a coarse pass first (eps x10: branches 10x likelier only), printed under a PARTIAL line (JSON: "partial": true on its line),
// then the exact pass, whose report is the last one (and whose JSON is the last line); the exact pass starts with the workers' caches
// warm. QUICK holds the server request's options, or true for this process's own --quick; --try never does two passes.
const TAG_SAMPLED = 'a tag battle is checked by sampled fights only (the partner\'s picks are not enumerated): leave out --prove and --ai any';
async function prove(print) { if (TAG) return print('PLAN ERROR ' + TAG_SAMPLED);

  const opts = QUICK === true ? OPTS(process.argv) : QUICK; QUICK = null;
  if (opts && !opts.try && !opts.tree && MODE === 'model' && EPS > 0) { const eps = EPS; setOpts(Object.assign({}, opts, {eps: eps * 10}));
    print(`PARTIAL quick pass: branches under eps ${eps * 10} not followed yet (rarer deaths not counted); the exact report follows`);
    try { await prove1(x => print(x[0] === '{' ? '{"partial":true,' + x.slice(1) : x)); } finally { setOpts(opts); for (const c of PLAN.cases || []) { delete c.p; delete c.used; delete c.win; delete c.bp; delete c.bwhy; delete c.cp; delete c.cby; } if (POOL) POOL.plan(PLAN, MODE); }   // the cases' tallies start again; case ids restart, so workers drop their snapshots by id
    print(`EXACT (eps ${eps})`); }
  return prove1(print); }
// --try: at one steer situation, every legal move and switch, one turn ahead
async function tryOptions(print, plan, opts) { if (TAG) return print('PLAN ERROR ' + TAG_SAMPLED);

  const T0 = now(); plan.quiet = true; let r0 = null, err = ''; r0 = await prove(x => { err += x + '\n'; }); if (!r0) { print(err.trim()); return; }
  const want = opts.try === 'top' ? null : /^(.+?)\s+vs\s+(.+)$/.exec(opts.try), L = r0.norule.filter(f => f.cs.d && (!want || (nameIs(want[1], f.cs.d.me) && nameIs(want[2], f.cs.d.foe)))); if (!L.length) { print('nothing uncovered there'); return; }
  const G = new Map(); for (const f of L) { const k = f.node + sitOf(f.cs.d); if (!G.has(k)) G.set(k, {t: f.node, d: f.cs.d, p: 0, fs: []}); const g = G.get(k); g.p += f.cs.p; g.fs.push(f); } const g = [...G.values()].sort((a, b) => b.p - a.p)[0], d = g.d, pc = r0.pc, rg = (x, i) => (x[1] === 0 ? 'fainted' : x[0] === x[1] ? (x[0] === MAXHP[i] ? 'full' : '' + x[0]) : x.join('-'));
  const hull = (fs, i) => { let lo = 1e9, hi = -1; for (const f of fs) for (const q of f.cs.parts) { lo = Math.min(lo, q.h[i]); hi = Math.max(hi, q.h[i]); } return [lo, hi]; };
  print(`${NAMES[d.me]} ${rg(hull(g.fs, d.me), d.me)} vs ${NAMES[d.foe]} ${rg(hull(g.fs, d.foe), d.foe)}, turn ${g.t}${d.forced ? ' (send in)' : ''}: ${pc(g.p)} of fights${G.size > 1 ? `   [most likely of ${G.size} versions]` : ''}`);
  const rows = await tryAt(plan, g, d, r0);
  rows.sort((x, y) => x.risk - y.risk || y.ko - x.ko); for (const o of rows) { const nm = o.a.kind === 'move' ? (line._p1[d.me].moves.find(m => LID(m) === o.a.move) || o.a.move) : o.a.kind + ' ' + o.a.to;
    print(`  ${nm.padEnd(20)} death ${(Object.entries(o.dead).map(([n, v]) => n + ' ' + pc(v)).join(', ') || '0').padEnd(22)} ${d.forced ? '' : 'foe KO ' + pc(o.ko).padStart(6)}`); for (const m of o.next.slice(0, 3)) { const i = NAMES.indexOf(m.k.me), j = N1 + NAMES.slice(N1).indexOf(m.k.foe); print(`        ${pc(m.p / g.p).padStart(6)} -> ${m.k.me} ${rg(hull(m.fs, i), i)} vs ${m.k.foe} ${rg(hull(m.fs, j), j)}${m.kd && m.kd.forced ? ' (send in)' : ''}`); } }
  print(`${((now() - T0) / 1000).toFixed(2)} s`); }
// every legal move and switch at the situation of g ({t: step, p, fs: [{cs: case}]}, d = its desc), one step ahead; leaves the modified plan in place
// --try's options at a spot: the same plan (PKEY: the request's plan JSON) and spot give the same rows, so asking again reuses them.
// The rows carry only what tree.js reads (action, risk, deaths, KO share; per next situation its matchup, odds, forced flag and HP points):
// a whole row would keep that option's case graph alive.
let PKEY = null; const TRYC = new LogMap();
const slimRows = rows => rows.map(o => ({a: o.a, dead: o.dead, risk: o.risk, ko: o.ko, next: o.next.map(m => ({k: {me: m.k.me, foe: m.k.foe}, kd: m.kd ? {forced: m.kd.forced} : m.kd, p: m.p, fs: m.fs.map(f => ({cs: {parts: f.cs.parts}}))}))}));
// base: the checked line's own result. Every option's plan differs from the line only at step g.t (its case is a 'once' case), and flow()
// reseeds per case, so the option's run starts at g.t from the cases the line had there (base.LEVEL0) instead of re-walking steps 1 to g.t
async function tryAt(plan, g, d, base) {
  const bench = NAMES.slice(0, N1).map((n, i) => i).filter(i => i !== d.me && g.fs.some(f => f.cs.box[i][1] > 0)), tk = PKEY && JSON.stringify([PKEY, MODE, EPS, STOPAT, g.t, g.p, sitOf(d), d.me, d.foe, d.moves, d.forced, d.trapped, bench]);
  if (tk && TRYC.has(tk)) return TRYC.get(tk); const rows = slimRows(await tryAt1(plan, g, d, bench, base)); if (tk) { if (TRYC.size > 40) TRYC.clear(); TRYC.set(tk, rows); } return rows; }
async function tryAt1(plan, g, d, bench, base) {
  const os = [...(d.forced ? [] : d.moves.map(m => ({kind: 'move', move: m}))), ...(d.trapped && !d.forced ? [] : bench.map(i => ({kind: d.forced ? 'send' : 'switch', to: NAMES[i]})))], rows = [];
  const spots = g.fs.map(f => ({k: spotKey(f.cs.d, f.cs.scope, f.cs.evt), box: f.cs.box}));
  const mkC = a => ({once: g.t, spots, sit: sitOf(d), line: 0, text: '', our: [], foes: [], acts: [a], me: NAMES[d.me], foe: NAMES[d.foe], conds: [], mons: [], act: a}), mkP = c => Object.assign({}, plan, {cases: [c, ...plan.cases.map(x => Object.assign({}, x, {p: 0, used: 0, bp: 0, bwhy: null, cp: 0, cby: null}))], stopAfter: g.t, only: g.t});
  const at0 = base && base.LEVEL0 && base.LEVEL0[g.t]; let R1 = null, C1 = null;
  if (at0 && os.length > 1 && process.env.L10X_TRY_SEQ !== '1') {   // every option in one step (prove1 from.multi); an option whose plan fails checkPlan has no row, as before
    C1 = os.map(mkC); const plans = C1.map(mkP), ok = []; plans.forEach((pl, j) => { setPlan(pl, MODE); USED.clear(); if (!checkPlan(MAXHP).bad.length) ok.push(j); });
    if (ok.length) { setPlan(plans[ok[0]], MODE); if (POOL) POOL.planKeep(PLAN, MODE); try { R1 = await prove1(() => {}, {turn: g.t, cases: at0, startHP: base.startHP, multi: {plans, C: C1, ok}}); } catch (e) { if (/OVER BUDGET/.test(e.message)) throw e; R1 = null; } if (R1) R1.okSet = new Set(ok); } else R1 = {okSet: new Set()}; }   // one option the sim refuses (a switch out while Arena Trap holds: "invalid choice") fails the shared step: each option on its own then, that one skipped
  for (let ai = 0; ai < os.length; ai++) { const a = os[ai]; let c, r;
    if (R1) { if (!R1.okSet.has(ai)) continue; c = C1[ai]; r = R1; }
    else { c = mkC(a); setPlan(mkP(c), MODE); if (POOL) POOL.planKeep(PLAN, MODE);
      const at = at0; try { r = await (at ? prove1(() => {}, {turn: g.t, cases: at, startHP: base.startHP}) : prove(() => {})); } catch (e) { if (/OVER BUDGET/.test(e.message)) throw e; r = null; } }
    if (!r) continue; const mine = r.risk.filter(f => f.cs.cl === c), dead = {}; for (const f of mine) for (const n of f.dead) dead[n] = (dead[n] || 0) + f.p / g.p;
    const kids = r.cases.filter(k => k.contrib && k.contrib.some(([par]) => par.cl === c)), tot = kids.reduce((x, k) => x + k.p, 0), M = new Map(); let ko = c.win || 0;
    for (const k of kids) { const kd = descMemo(k.snap), key = [k.me, k.foe, kd && kd.forced].join('|'); let m = M.get(key); if (!m) M.set(key, m = {k, kd, p: 0, fs: []}); m.p += k.p; m.fs.push({cs: k}); for (const q of k.parts) { if (q.h[d.foe] <= 0) ko += q.w; } }
    rows.push({a, dead, risk: Object.entries(dead).reduce((x, [n, v]) => x + (isSack(n) ? 0 : v), 0), ko: ko / g.p, next: [...M.values()].sort((x, y) => y.p - x.p)}); }
  return rows; }
// ---------- --tree (tool/checker/tree.js renders; docs/design/line_tree_schema.md): one step replayed with the dice of a path, with its battle log ----------
// the editor re-runs --tree on every save and most of its replays repeat: they are cached by what a run reads, like the proof cache (snapshot
// content, HP, tape, action, roll values; a .line plan's run with a given action never reads the rules). Least recently used go first, but
// never one the current tree has used: a tree bigger than the cache keeps what fits instead of cycling through it (brawly2 at 40
// turns: ~8000 replays per tree). The cache scales with the server's memory cap (~25 KB a replay). Callers only read the results (the same
// object comes back for the same replay).
const RPC = {m: new LogMap(), key: null, on: false, gen: 0}, RPMAX = Math.max(2000, Math.min(30000, Math.round(MEMCAP / 2.5e5)));
const rpKey = (snap, hp, tape, act, rollv, wantSnap) => (RPC.on && act && PLAN.cases ? [snapId(snap), hp.join(), tape.join(), act, rollv ? [...rollv].join(';') : '', wantSnap ? 1 : 0].join('|') : null);
const rpGet = k => { const e = RPC.m.get(k); if (e === undefined) return undefined; e.g = RPC.gen; RPC.m.touch(k, e); return e.r; };   // undefined: not cached (a replay that ran out of its tape is cached as null)
const rpPut = (k, r) => { if (RPC.m.size >= RPMAX) { const [k0, e0] = RPC.m.entries().next().value; if (e0.g === RPC.gen) return; RPC.m.delete(k0); } RPC.m.set(k, {r, g: RPC.gen}); SDIRTY++; };
function replay(snap, hp, tape, act, rollv, wantSnap) { const k = rpKey(snap, hp, tape, act, rollv, wantSnap); if (k !== null) { const r = rpGet(k); if (r !== undefined) return r; }
  if (wantSnap && !isTok(snap)) rootPut(snapId(snap), snap);
  const r = liftRep(replay1(snap, hp, tape, act, rollv, wantSnap, isTok(snap) ? WROOT.get(ENG.tokHead(snap).r) : null)); if (k !== null) rpPut(k, r); return r; }
// --tree's death traces are walks of snapshot replays; on the engine a step returns a walk token instead of a Showdown snapshot
// (engine/js/checker_run.js): its replay goes with the walk's root snapshot (WROOT, by content id): the walk's first step, or the step that
// ran on JS (a fallback) and so returned a snapshot. A walk asks its steps in order, so a token's root was asked before it in the same --tree
// request; WROOT keeps every root of the request (they are its replays' snapshots anyway) and is emptied with each request
const isTok = s => typeof s === 'string' && s.charCodeAt(0) === 1, WROOT = new Map(), rootPut = (sid, s) => { if (!WROOT.has(sid)) WROOT.set(sid, s); };
// a token's state as a Showdown snapshot, made on JS: its steps again from the root (a step the engine cannot take from a token; rare)
const TOKJS = new Map(); function tokSnapJS(tok, root) { const id = tok.slice(2, 30); let s = TOKJS.get(id); if (s !== undefined) return s; s = root;
  for (const [hp, tape, act, rv] of ENG.tokHead(tok).s) { const f0 = FACT; FACT = act; try { s = run0(s, hp, tape, new Map(rv), true).snap; } finally { FACT = f0; } if (!s) break; }
  if (TOKJS.size > 64) TOKJS.clear(); TOKJS.set(id, s); return s; }
// --tree's replays in batches (tree.js: every edge's ways at once, then the deaths none of them showed; the goals' AI odds; each step of a
// death trace). The cache answers what it has, as in replay(); the rest run on the worker pool (the same JS sim, so the same results; the
// main thread used to run them all, ~8000 on brawly2, while the workers sat idle), a task per snapshot and RPB replays at most,
// and go into the cache in request order as one replay() call each would put them (a key asked twice in a batch shares one result). A
// request is replay()'s arguments plus the id of the case the snapshot is from (cid: a worker keeps a case's snapshot by its id and has its
// template); none = an id for that snapshot. A snapshot a worker's replay made comes back with its content id (sid), so the main thread
// does not hash it again (--tree's traces), and a snapshot without a case id goes with each of its tasks (once): no worker keeps it (~150 KB
// each, ~4500 of them on brawly2's traces). The send-in odds a replay saw (od) go into the main thread's OD as when it ran the replay
// itself: flow() reads OD (tryAt's options). A replay that throws comes back as null and is not cached (tree.js reads it as no replay, as
// before). Results in request order.
let TREEBY = 0; const treeLate = () => !!TREEBY && Date.now() > TREEBY;   // --tree of the warm server has a time limit (out): past it OVER BUDGET
const RPB = 8, RCID = new Map();
async function replayMany(reqs) { if (!POOL) return reqs.map(q => { try { return replay(q[0], q[1], q[2], q[3], q[4], q[5]); } catch (e) { return null; } });
  const out = new Array(reqs.length), keys = [], sids = [], first = new Map(), dup = [], miss = [], G = new Map();
  reqs.forEach((q, i) => { let k; try { sids[i] = snapId(q[0]); k = keys[i] = rpKey(q[0], q[1], q[2], q[3], q[4], q[5]); } catch (e) { out[i] = null; return; }   /* no key (no snapshot): no replay, as when replay() threw */
    if (q[5] && !isTok(q[0])) rootPut(sids[i], q[0]);   /* a walk's first step: its root */
    if (k !== null) { const r = rpGet(k); if (r !== undefined) { out[i] = r; return; } if (first.has(k)) { dup.push([i, first.get(k)]); return; } first.set(k, i); } miss.push(i); });
  for (const i of miss) { const q = reqs[i]; let id = q[6], g = id != null ? G.get(id) : undefined;
    if (isTok(q[0])) { const r = ENG.tokHead(q[0]).r; id = RCID.get(r); if (id === undefined) { if (RCID.size > 5000) RCID.clear(); RCID.set(r, id = CID++); } g = G.get(id);   /* a walk token: in its root's group */
      if (!g) { const rs = WROOT.get(r); if (rs === undefined) { console.error('[--tree: a walk token without its root ' + r + ']'); throw new Error('--tree: a walk token without its root'); } G.set(id, g = {snap: rs, sid: r, once: false, is: []}); } g.is.push(i); continue; }
    if (id == null || (g && g.snap !== q[0])) { id = RCID.get(sids[i]); if (id === undefined) { if (RCID.size > 5000) RCID.clear(); RCID.set(sids[i], id = CID++); } g = G.get(id); }
    if (!g) G.set(id, g = {snap: q[0], sid: sids[i], once: q[6] == null, is: []}); g.is.push(i); }
  const res = new Array(reqs.length), tasks = []; for (const [cid, g] of G) for (let a = 0, z = Math.ceil(g.is.length / Math.ceil(g.is.length / RPB)); a < g.is.length; a += z) { const is = g.is.slice(a, a + z);   /* even chunks: 9 = 5 + 4, not 8 + 1 */
    tasks.push({msg: {cid, sid: g.sid, once: g.once ? 1 : 0, reps: is.map(i => { const q = reqs[i]; return isTok(q[0]) ? [q[1], q[2], q[3], q[4] || null, q[5] ? 1 : 0, q[0]] : [q[1], q[2], q[3], q[4] || null, q[5] ? 1 : 0]; })}, snap: g.snap, done: r => { RUNS += r.runs; r.reps.forEach((x, j) => { res[is[j]] = x; }); return []; }}); }
  await runAll(tasks, treeLate); if (treeLate()) throw new Error('OVER BUDGET');
  for (const i of miss) { const x = res[i]; if (x && x.err) { out[i] = null; continue; } if (x && x.sid) { snapId.put(x.snap, x.sid); if (!isTok(x.snap)) rootPut(x.sid, x.snap); } if (x) for (const [k, hv, w] of x.od) { if (OD.size > 50000) OD.clear(); OD.set(odKey(k, hv), w.slice()); } out[i] = liftRep(x); if (keys[i] !== null) rpPut(keys[i], out[i]); }
  for (const [i, j] of dup) out[i] = out[j]; return out; }
// --tree's node facts (tree.js: the turn, and the Speed, item and ability of the mons at ix, at a node's snapshot): the main thread restored every
// node's battle for them (a snapshot template each, ~2 s on brawly2); now a task per snapshot on the pool, and kept by content id
// (FACTS: a save that keeps a node asks nothing). factsOf is what tree.js read from the battle: Speed with its modifiers (stored Speed if that
// throws), the item and ability ids; null for a mon not there, or for the whole node if its battle does not restore.
const FACTS = new Map(), factsOf = (snap, ix) => { let b = null; try { b = SN.restoreFast(snap); } catch (e) { return null; } const all = mons(b);
  return {turn: b.turn, mons: ix.map(i => { const p = all[i]; if (!p) return null; let spe = null; try { spe = p.getStat('spe', false, false); } catch (e) { spe = p.storedStats.spe; } return {spe, item: p.item, ability: p.ability, dry: p.moveSlots.filter(m => m.pp <= 0).map(m => m.move || m.id)}; })}; };
async function factsMany(list) {   // list: [[snap, cid, ix]] -> [facts], in order
  const keys = list.map(([s, , ix]) => snapId(s) + '|' + ix.join()), out = keys.map(k => FACTS.get(k)), tasks = [];
  list.forEach(([s, cid, ix], i) => { if (out[i] !== undefined) return; if (!POOL) { out[i] = factsOf(s, ix); return; }
    tasks.push({msg: {cid, sid: snapId(s), facts: ix}, snap: s, done: r => { RUNS += r.runs; out[i] = r.facts; return []; }}); });
  if (tasks.length) await runAll(tasks, () => false);
  if (FACTS.size > 20000) FACTS.clear(); keys.forEach((k, i) => FACTS.set(k, out[i])); return out; }
// a replay as tree.js reads it: its log; the battle as names and sides only (readLog: x.mons(r.bat) -> p.side.id, p.name; the battle itself
// is 70-180 KB, too much to keep for each cached replay, and one stand-in per team is shared); the damage rolls (ev: roll, by, lo, hi); the
// AI's picks (rec: kind, mv, w); feasible, key, dead, hp and snap. replay1 (also a worker's) gives the mons' names; liftRep puts the stand-in there
// (and drops od, the send-in odds the run put in OD: replayMany puts a worker's in the main thread's OD).
const LITE = new Map(), liftRep = s => { if (!s) return s; const k = JSON.stringify(s.names); let l = LITE.get(k);
  if (!l) { const side = (id, ns) => { const sd = {id}, team = ns.map(() => ({})); return {id, team, pokemon: team.map((set, i) => ({set, name: ns[i], side: sd}))}; }; if (LITE.size > 20) LITE.clear(); LITE.set(k, l = {lite: true, p1: side('p1', s.names[0]), p2: side('p2', s.names[1])}); }
  return {log: s.log, bat: l, ev: s.ev, rec: s.rec, feasible: s.feasible, key: s.key, dead: s.dead, hp: s.hp, snap: s.snap}; };
// replay1 runs on the C++ engine when the fight is eligible (ENG.replay: the run with the whole log, every line tree.js readLog reads; the same
// eligibility as runE, and a snapshot replay, the traces', stays on JS); repOf makes the replay from the run and the battle it ended on
// root: a walk token's root snapshot (replayMany sends it with the token)
function replay1(snap, hp, tape, act, rollv, wantSnap, root) { if (!SIDG.has(snap)) { if (SIDG.size > 4000) SIDG.clear(); SIDG.set(snap, snapId(snap)); }   // AI cache keys on the content id, like the workers'
  const f0 = FACT; FACT = act || null; try { const rv = rollv || new Map(); return ENG ? ENG.replay(run0, snap, hp, tape, rv, wantSnap, setEng, repOf, isTok(snap) ? {root, sid: null} : {root: snap, sid: SIDG.get(snap)}) : repOf(run0(snap, hp, tape, rv, wantSnap)); }
  catch (e) { if (/out of range|plan has no rule/.test(e.message)) return null; throw e; } finally { FACT = f0; } }
const repOf = r => ({log: BAT.log.slice(LOGBASE),   /* after the snapshot's own log (or a facade's base) */
  names: [BAT.p1, BAT.p2].map(sd => sd.team.map(set => sd.pokemon.find(p => p.set === set).name)), ev: r.ev.filter(e => e.roll !== undefined).map(e => ({roll: e.roll, by: e.by, lo: e.lo, hi: e.hi})),
  rec: r.rec.map(c => ({kind: c.kind, mv: c.mv, w: c.w})), feasible: r.feasible, key: r.key, dead: r.dead, hp: r.hp, snap: r.snap, od: r.rec.filter(c => c.at).map(c => [c.at.k, c.at.hp, c.w])});
// the fight player (pop.js, engine/src/pop.cpp): a plan with too many branches to follow, played as weighted fights on the C++ engine
let LASTPOP = null, RUNNO = 0; const RUNOF = new Map();   // the last plan the player played: {key, r, plan, warn, ms}, for the --tree request that follows its report (poptree.js)
let POPX = null; const popApi = () => POPX || (POPX = (() => { const STG = new Set(['normal', 'any', 'adjacentFoe', 'randomNormal']); let sd = 1, FBM = null;
  const x = {LIB: true, S, SN, R, mons, line, LID, sname, HORIZON, ENG, E: ENG.E, descOf, pieces, sitOf, file: __filename, setBAT: b => { BAT = b; if (b && b.__isFacade) FBM = b; }, setTURN: t => { TURN = t; }, setMAXHP: m => { MAXHP = m; }, allMons: () => mons(FBM), horizon: () => Math.max(40, HORIZON),
    get PLAN() { return PLAN; }, get NAMES() { return NAMES; }, get N1() { return N1; }, get DBL() { return DBL; }, get TAG() { return TAG; }, npc: i => npc(i), isSack: n => (PLAN.sacks || []).some(q => toID(sname(q)) === toID(sname(n))), nameIs: (n, i) => nameIs(n, i), monIx: (d, n, foeOk) => monIx(d, n, foeOk),
    moveTarget: m => { const t = BAT.dex.moves.get(m).target; return STG.has(t) ? 'one' : t; }, fixT: (a, d) => { if (!a || !a.target) return a; const j = d.foes.findIndex(i => i >= 0 && NAMES[i] === a.target); return Object.assign({}, a, {target: j}); },
    ivs: () => { const v = new Int8Array(72).fill(31); BAT.sides.forEach((s, i) => s.team.forEach((set, t) => ['hp', 'atk', 'def', 'spa', 'spd', 'spe'].forEach((k, j) => { v[(i * 6 + t) * 6 + j] = set.ivs && set.ivs[k] !== undefined ? set.ivs[k] : 31; }))); return v; },
    checkPlan: m => { USED.clear(); return checkPlan(m); }, setPlan: p => setPlan(p, 'model'), planKeep, planBack, actOf: (act, b) => { BAT = b; const f0 = FACT; FACT = act; try { return planMove({}); } finally { FACT = f0; } }, pairKey: d => [(d.mes || [d.me]).slice().sort().join(), (d.foes || [d.foe]).slice().sort().join()].join('|'),
    get ONCE() { return (PLAN.cases || []).some(c => c.once); }, seed: s => { sd = s >>> 0; }, rng: () => { sd = (sd + 0x6D2B79F5) >>> 0; let t = Math.imul(sd ^ sd >>> 15, 1 | sd); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; },
    startState: fix => { let s = null, hp = null, mx = null, d = null; FIRST = true; ATCALL = () => { if (fix) fix(BAT); if (LIVE) require('./live').field(BAT, LIVE); if (DBL) SN.keep2(BAT, {lastPartner: BAT.p2.active.map(p => p && p.getTypes().slice())}); s = SN.snapshot(BAT); hp = mons(BAT).map(p => p.hp); mx = mons(BAT).map(p => p.maxhp); d = descOf(BAT); throw new Stop(); };
      TAPE = []; POS = 0; REC = []; try { runStart(); } catch (e) { if (!(e instanceof Stop)) throw e; } ATCALL = null; return {snap: s, id: snapId(s), hp, mx, d, ivs: x.ivs()}; }};
  ENG.E.aiLoad(path.join(ROOT, '..', 'engine', 'data', 'aidex.json'));
  x.report = require('./sample')(x); return Object.assign(require('./pop')(x), {x}); })());
async function popRun(w, plan, o, say) {   // -> '' answered (say: a line before the report), or why the player cannot play this plan here
  if (!ENG) return ENGERR || 'the engine is off'; if (!plan.cases) return 'not a .line plan'; const T0 = Date.now(), P = popApi(), x = P.x; x.seed(o.seed || 12345);
  if (o.tree && LASTPOP && LASTPOP.key === PKEY && LASTPOP.r.lin.seq === P.seq()) { popTree(w, x, P, o); return ''; }
  const gz = plan.fights && plan.fights.length > 1, chk = gz ? {bad: [], warn: []} : x.checkPlan(x.startState().mx);   const bad = L => (w(o.tree && o.json ? JSON.stringify({schema: 'line-tree/1', error: 'PLAN ERROR', errors: L}) + '\n' : L.map(y => 'PLAN ERROR ' + y).join('\n') + '\n'), ''); if (chk.bad.length) return bad(chk.bad);
  if (o.try) { if (gz) return 'a gauntlet'; let buf = ''; const t = await P.tryAll(y => { buf += y + '\n'; }, o); if (t.why) return t.why; if (!t.gone) w(buf); return ''; }
  const PF = process.env.RNB_PROVE_PROF; let ses; if (PF) { const I = process.getBuiltinModule('inspector'); ses = new I.Session(); ses.connect(); ses.post('Profiler.enable'); ses.post('Profiler.start'); } const r = await P.play(o); if (PF) ses.post('Profiler.stop', (e, q) => { fs.writeFileSync(PF, JSON.stringify(q.profile)); ses.disconnect(); }); if (r.why) return r.why; if (r.gone) return ''; if (r.bad) return bad(r.bad); if (r.lin) { RUNOF.delete(PKEY); RUNOF.set(PKEY, ++RUNNO); if (RUNOF.size > 64) RUNOF.delete(RUNOF.keys().next().value); LASTPOP = {key: PKEY, r, plan: r.plan || PLAN, warn: r.warn || chk.warn}; } if (o.tree) { popTree(w, x, P, o); return ''; } { const n = engineNotice(); if (n) w(n + '\n'); } if (say) w(say); x.report.report(y => w(y + '\n'), Object.assign({}, o, {n: 1000 * r.W0}), r, r.plan || plan, r.warn || chk.warn, T0); if (process.env.RNB_PROVE_POPSTAT) w('STAT ' + JSON.stringify({ms: r.ms, runs: r.runs, islands: r.islands, se: r.se, any: r.any, win: r.win, sits: r.sits, evs: r.evs}) + '\n'); return ''; }
const popTree = (w, x, P, o) => require('./poptree')(x, P, LASTPOP, y => w(y + '\n'), o);
const GAUNTLET_TREE = '--tree is for one trainer for now: a gauntlet (several trainer: lines) gets the sampled report';
async function treeRun(print, plan) { if (TAG) return require('./tree')({DBL: true}, print, TREE);   // as every double
  if (plan.fights && plan.fights.length > 1) return print(JSONOUT ? JSON.stringify({schema: 'line-tree/1', error: 'GAUNTLET', errors: [GAUNTLET_TREE]}) : GAUNTLET_TREE);
  if (!plan.cases || MODE !== 'model') { const m = !plan.cases ? '--tree needs a .line plan' : '--tree prices branches with the AI model: drop --ai any'; print(JSONOUT ? JSON.stringify({schema: 'line-tree/1', error: 'UNSUPPORTED', errors: [m]}) : m); return; } let err = ''; const r = await prove(x => { err += x + '\n'; });
  if (!r) { let errors = err.trim().split('\n').map(l => l.replace(/^PLAN ERROR /, '')); try { errors = JSON.parse(err.trim().split('\n').pop()).errors || errors; } catch (e) {} print(JSONOUT ? JSON.stringify({schema: 'line-tree/1', error: 'PLAN ERROR', errors}) : errors.map(l => 'PLAN ERROR ' + l).join('\n')); return; }
  const rk = [MODE, EPS].join('|'); if (RPC.key !== rk) { RPC.m.clear(); RPC.key = rk; } RPC.on = true; RPC.gen++; WROOT.clear();
  try { await require('./tree')(Object.assign(r, {NAMES, N1, PLAN: plan, MODE, EPS, DBL, SN, mons, line, LID, sname, nameIs, monIx, isSack, sitOf, descMemo, replay, replayMany, factsMany, PARSED, ptsOf, OUT: OR}), print, TREE); } finally { RPC.on = false; WROOT.clear(); } }
if (SERVE) {   // warm server: one JSON request per connection {plan, mode}; started by tool/checker/prove, exits after 30 idle minutes
  LOCK.nice(); LOCK.register(); POOL = null; let busy = Promise.resolve(), idle; if (SN.setTplMax) SN.setTplMax(Math.max(300, Math.min(2500, Math.round(MEMCAP / 3e6))));   /* the main thread keeps a template per --tree node (~150 KB each) */ const arm = () => { clearTimeout(idle); idle = setTimeout(() => process.exit(0), 18e5); }; arm();
  const RESP = new LogMap(), T00 = () => Date.now(), ENVTAG = Object.keys(process.env).filter(k => k.startsWith('RNB_')).sort().map(k => k + '=' + process.env[k]).join('\n'); let CURC = null, SENT;   // --tree answers by request (last 4)
  // the player's part (pop.js): which plans it could not play and why, by what the fight is, not the cases
  const BIGTREE = new Set(), NOPOP = new Map(), PLAYED = new Map(), popFam = p => sha(JSON.stringify([p.trainer, p.party, p.start, p.live, p.box, p.edits, (p.fights || []).map(f => f.trainer)]));
  const out = async (plan, opts, w) => { const pj = JSON.stringify(plan), plan0 = () => JSON.parse(pj);
    // a gauntlet (several trainer: lines) is checked by sampled fights (sample.js runPhases); the exact engine and its tree are one trainer's
    const GT = plan.fights && plan.fights.length > 1; if (GT && ((opts.tree && (opts.exact || opts.ai === 'any' || NOPOP.has(popFam(plan)))) || !ENG)) return w(opts.tree ? (opts.json ? JSON.stringify({schema: 'line-tree/1', error: 'GAUNTLET', errors: [GAUNTLET_TREE]}) : GAUNTLET_TREE) + '\n' : 'RESAMPLE\n');
    PKEY = sha(JSON.stringify(plan)); const rk = opts.tree && !opts.try ? JSON.stringify([plan, opts]) : null, t0 = T00(); setOpts(opts); const mode = MODE; try { setPlan(plan, mode); } catch (e) { return w('PLAN ERROR ' + e.message + '\n'); } if (TAG && mode === 'any' && !opts.tree) return w('PLAN ERROR ' + TAG_SAMPLED + '\n'); if (TAG && !opts.tree && !ENG && mode !== 'any') return w('RESAMPLE\n');
    // the fight player answers every plan it can play (popRun says why it cannot: that plan goes the old way, by branches). --prove and --ai any ask for the branches
    const fam = popFam(plan), many = DBL || (plan.fights || []).length > 1, auto = !!ENG && !NOPOP.has(fam) && mode === 'model' && !!plan.cases && !opts.tree && (opts.pop || !opts.prove);
    // (the same text asked again has the same answer: the last few are kept)
    // a tree goes with the run its report came from: one of an older run of the plan (RUNOF) is made again
    const player = async say => { ABORT = false; const ak = JSON.stringify([pj, opts]), a0 = PLAYED.get(ak); if (a0 && (!opts.tree || a0.run === RUNOF.get(PKEY))) { w(a0.buf); return true; } let buf = ''; const why = await popRun(z => { buf += z; }, PLAN, Object.assign({}, opts, {gone: () => ABORT, t0: SENT}, opts.tree ? {ms: opts.ms || 2000} : {}), say);
      if (!why) { if (!ABORT) { if (buf) w(buf); PLAYED.delete(ak); PLAYED.set(ak, {buf, run: RUNOF.get(PKEY)}); if (PLAYED.size > 12) PLAYED.delete(PLAYED.keys().next().value); } return true; } if (process.env.RNB_PROVE_POPSTAT || opts.pop === 'only') w('(the fight player: ' + why + ')\n'); NOPOP.set(fam, why); return false; };
    if (opts.tree && !opts.exact && ENG && mode === 'model' && plan.cases && !opts.try && !TREEBY && !NOPOP.has(fam)) { if (await player('')) return; return out(plan0(), opts, w); }   // (its report's own fights, or 2 s of new ones; what it cannot play: the exact check's tree)
    if (auto) { if (await player('')) return; if (opts.pop) return w(opts.pop === 'only' ? '' : 'RESAMPLE\n'); return out(plan0(), Object.assign({}, opts), w); }
    if (opts.pop) { if (opts.pop === 'only') w('(the fight player: ' + (NOPOP.get(fam) || ENGERR || 'not for this kind of plan') + ')\n'); return w('RESAMPLE\n'); }
    if (many && (!opts.prove || plan.fights) && !opts.tree && mode !== 'any') return w('RESAMPLE\n');
    if (rk && RESP.has(rk)) { const a = RESP.get(rk); RESP.touch(rk, a); return w(a.replace(/"seconds":[0-9.e+-]+/, '"seconds":' + (T00() - t0) / 1000)); }
    // the tree of a plan with many branches: at the asked cut for a while, then at 1% of the fights, then none (the report's routes stand in for it)
    if (opts.tree && !opts.treefull && mode === 'model' && !opts.try && !TREEBY) { const pk = popFam(plan), at = [[opts.eps, 6000], [1e-2, 5000]].filter(([e], i) => i ? e > opts.eps : !BIGTREE.has(pk));
      for (const [eps, ms] of at) { TREEBY = Date.now() + ms; let buf = ''; try { await out(plan0(), Object.assign({}, opts, {eps, budget: ms}), x => { buf += x; }); } finally { TREEBY = 0; } if (CURC && CURC.gone) return; if (!/^RESAMPLE$/m.test(buf)) return w(buf); if (eps === opts.eps) BIGTREE.add(pk); out.after = null; }
      const m = 'the plan has too many branches for a tree; the report shows the likeliest ways to each open spot and death'; return w((opts.json ? JSON.stringify({schema: 'line-tree/1', error: 'TOO MANY BRANCHES', errors: [m]}) : m) + '\n'); }
    if (rk) { let buf = ''; const w0 = w; w = x => { buf += x; return w0(x); }; const done = () => { const tb = buf.replace(/^\(engine: [^\n]*\n/, ''); if (/^\{"schema":"line-tree\/1","trainer"/.test(tb) && !/"error":/.test(tb.slice(0, 400))) { RESP.set(rk, buf); SDIRTY++; if (RESP.size > 4) RESP.delete(RESP.keys().next().value); } }; out.after = done; } else out.after = null; { const n = engineNotice(); if (n) w(n + '\n'); } POOL = !POOL || POOL.bad ? makePool(4) : POOL; POOL.plan(plan, mode); BUDGET = opts.budget || 0; ABORT = false; try { await (opts.try ? tryOptions(x => w(x + '\n'), plan, opts) : opts.tree ? treeRun(x => w(x + '\n'), plan) : prove(x => w(x + '\n'))); } catch (e) { POOL.dead = true; POOL.ws.forEach(x => x.terminate()); POOL = makePool(4); if (ABORT) { ABORT = false; return; } if (e.message === 'OVER BUDGET' || (!opts.prove && !opts.tree && /unmodelled die|several secondary chances/.test(e.message))) return w('RESAMPLE\n'); w('ERROR ' + e.stack + '\n'); } };
  const DISK = require('path').join(require('os').tmpdir(), require('path').basename(process.argv[3].replace(/\\/g, '/')) + '.cache');
  // other code versions' disk caches (their own socket names): removed once untouched for 6 hours, in the background
  (async () => { try { const dir = require('os').tmpdir(), own = require('path').basename(DISK), old = Date.now() - 6 * 3600e3;
    for (const f of await fs.promises.readdir(dir)) { if (!/^rnbprove-.+\.sock\.cache(\.d(\.new)?|\.\d+)?$/.test(f) || f.startsWith(own)) continue;
      const q = require('path').join(dir, f); try { if ((await fs.promises.stat(q)).mtimeMs < old) await fs.promises.unlink(q); } catch (e) {} } } catch (e) {} })();
  // the disk cache: a base file (a full save) and a delta file of the entries each later save added (length-prefixed v8 records, each with
  // the manifest it was written under); read in order, newest last, then cut to the in-memory sizes
  let BASEBYTES = 0, DBYTES = 0, DRECS = 0, CBYTES = 0, DQ = Promise.resolve(); const CFMT = 'outs-rec-1';   /* the disk records' format: a record of another format (older code: none) is not read, so a server never misreads one */   /* CBYTES: the delta file's size after the last compaction (or at start) */ const DELTA = DISK + '.d', LOGGED = [STORE, FLOWM, OD, TRYC, RPC.m, RESP], OKM = new Map(), valid = m => { const k = JSON.stringify(m); let v = OKM.get(k); if (v === undefined) OKM.set(k, v = !changed(m)); return v; };
  // a loaded FLOWM entry's points (parts.W / parts.H) are views of the whole delta file's buffer (node's deserializer), which they would keep
  // alive: copied into one SharedArrayBuffer per entry, as placePoints makes them (FLOWSAB counts it), so the file's buffer goes once read
  const flowLoad = v => { if (!Array.isArray(v)) return v; const ps = new Set(); let nw = 0, nh = 0;
    for (const x of v) { const q = x && x.parts; if (q && !ps.has(q) && q.W instanceof Float64Array && q.H instanceof Uint16Array && !(q.W.buffer instanceof SharedArrayBuffer)) { ps.add(q); nw += q.W.length; nh += q.H.length; } }
    if (!ps.size) return v; const buf = new SharedArrayBuffer(8 * nw + 2 * nh); FLOWSAB += buf.byteLength; SABFR.register(buf, buf.byteLength); let wo = 0, ho = 8 * nw;
    for (const q of ps) { const W = new Float64Array(buf, wo, q.W.length), H = new Uint16Array(buf, ho, q.H.length); W.set(q.W); H.set(q.H); wo += 8 * q.W.length; ho += 2 * q.H.length; q.W = W; q.H = H; } return v; };
  const loadRec = v => { v.R = v.R.map(r => { const s = new SharedArrayBuffer(r.byteLength), a = new Float64Array(s); a.set(r); recBytes(s); return a; }); v.ix = new Int32Array(v.ix); v.cx = new Int32Array(v.cx); v.S.forEach(OR.intern); return v; };   /* copies: a deserialized typed array is a view of the whole file's buffer */
  // a record the loader cannot read (or apply) ends the read of its file, and the entries after it are not loaded: say so (the server's stderr,
  // which prove_client.js discards, and <cache>.log beside the cache files)
  let DOFF = 0; const dropped = (f, at, e) => { const l = new Date().toISOString() + ' rnbprove: cache ' + f + ': stopped reading at byte ' + at + ', the rest not loaded: ' + (e && e.stack || e) + '\n'; try { process.stderr.write(l); fs.appendFileSync(DISK + '.log', l); } catch (x) {} };
  const loadInto = d => { for (const [k, v] of d.store || []) STORE.touch(k, v && v.rec ? loadRec(v) : v); for (const [k, v] of d.flowm || []) FLOWM.touch(k, flowLoad(v)); for (const [k, v] of d.od || []) OD.touch(k, v); for (const [k, v] of d.tryc || []) TRYC.touch(k, v);
    const rk = d.rpc ? d.rpc.key : d.rpcKey, rm = d.rpc ? d.rpc.m : d.rpcm; if (rm && rm.length) { if (RPC.key !== rk) { RPC.m.clear(); RPC.key = rk; } for (const [k, r] of rm) RPC.m.touch(k, {r, g: 0}); }
    if (d.resp && d.resp.env === ENVTAG) for (const [k, a] of d.resp.m) RESP.touch(k, a); d.mani.forEach(([f, m]) => MANI.set(f, m)); };
  try { const b = fs.readFileSync(DISK), d = b[0] === 0x7b ? JSON.parse(b.toString('utf8')) : require('v8').deserialize(b); BASEBYTES = b.length; if (d.fmt === CFMT && valid(d.mani)) loadInto(d); } catch (e) { if (e.code !== 'ENOENT') dropped(DISK, 0, e); }
  try { const b = fs.readFileSync(DELTA); let o = 0; while (o + 4 <= b.length) { DOFF = o; const n = b.readUInt32LE(o); if (o + 4 + n > b.length) break; const d = require('v8').deserialize(b.subarray(o + 4, o + 4 + n)); o += 4 + n; DRECS++; if (d.fmt === CFMT && valid(d.mani)) loadInto(d); } DBYTES = o; CBYTES = o; } catch (e) { if (e.code !== 'ENOENT') dropped(DELTA, DOFF, e); }
  { const cut = (m, n) => { while (m.size > n) m.delete(m.keys().next().value); }; cut(STORE, SMAX); cut(FLOWM, 6000); cut(OD, 50000); cut(RPC.m, RPMAX); cut(RESP, 4); for (const m of LOGGED) m.log = []; }
  // 3 s after a check: its new cache entries to the delta file, then the memory check; after 2 idle minutes a full save when the deltas have
  // grown. Beside the request queue: a check that comes in meanwhile starts at once, and the memory check stops before it trims anything
  let MAINT = null, MAINT2 = null, INREQ = 0, LIVE = null; const maintIdle = () => { clearTimeout(MAINT); clearTimeout(MAINT2);
    MAINT = setTimeout(async () => { if (INREQ) return; await saveDelta(); if (INREQ) return; if (DBYTES > Math.max(512e6, 2 * CBYTES)) await compact(); if (INREQ) return; const oc = await overCap(); if (MEMLOG && !INREQ) await memLog(oc ? 'retire' : 'idle'); if (oc && !INREQ) { DYING = 1; setTimeout(() => process.exit(0), 1500); } }, 3000);   /* MEMLOG (tests): a line after the idle check too */
    MAINT2 = setTimeout(() => { if (!INREQ && !SAVING && (BASEBYTES || DBYTES > 1.25 * CBYTES + 32e6)) compact(); }, 120000); };
  // the save in records of at most ~CH entries each, yielding between them: a check that comes in meanwhile waits for one record at most, and
  // the keys not written yet go back to the logs for the next save
  const CH5 = [100, 600, 5000, 2000, 400, 1], NAMES5 = ['store', 'flowm', 'od', 'tryc', 'rpcm', 'resp']; let SAVING = false;
  const saveDelta = async () => { if (SAVING) return; if (DBYTES > 3e9) { for (const m of LOGGED) m.log.length = 0; return; }   /* compaction kept losing to checks: stop growing the file (it stays a valid, older cache) */
    SAVING = true; SDIRTY = 0; try { const keys = LOGGED.map(m => { const k = [...new Set(m.log)].filter(x => m.has(x)); m.log.length = 0; return k; });
    for (let i = 0; i < LOGGED.length; i++) for (let a = 0; a < keys[i].length; a += CH5[i]) {
      if (INREQ) { for (let j = i; j < LOGGED.length; j++) LOGGED[j].log.push(...(j === i ? keys[j].slice(a) : keys[j])); return; }
      const m = LOGGED[i], ks = keys[i].slice(a, a + CH5[i]); let ent = ks.filter(k => m.has(k)).map(k => [k, m.get(k)]); if (i === 4) ent = ent.map(([k, e]) => [k, e.r]).filter(([, r]) => !(r && r.snap)); if (!ent.length) continue;
      const d = {fmt: CFMT, mani: manifest(), [NAMES5[i]]: i === 5 ? {env: ENVTAG, m: ent} : ent}; if (i === 4) d.rpcKey = RPC.key;
      const b = require('v8').serialize(d), h = Buffer.alloc(4); h.writeUInt32LE(b.length, 0); DBYTES += 4 + b.length; DRECS++; DQ = DQ.then(() => fs.promises.appendFile(DELTA, Buffer.concat([h, b]))).catch(() => {});
      await new Promise(r => setImmediate(r)); } } finally { SAVING = false; } };
  // compaction: the newest entries (the old base file's sizes: 4000 proof entries, 6000 flow results, 50,000 odds, the try cache, the
  // replays without snapshots, the last answers) rewritten as records into a new delta file, in the same yielding chunks; a check that comes
  // in stops it (the partial file goes) and it runs again on a later idle. The old single base file is read once and deleted after it.
  const compact = async () => { if (SAVING) return; SAVING = true; const tmp = DELTA + '.new'; let n = 0, nb = 0; try { await DQ; await fs.promises.unlink(tmp).catch(() => {});
    const lim = [4000, 6000, 50000, Infinity, RPMAX, Infinity], snapOf = [...LOGGED.map(m => [...m.keys()])].map((ks, i) => (lim[i] === Infinity ? ks : ks.slice(-lim[i])));
    for (let i = 0; i < LOGGED.length; i++) for (let a = 0; a < snapOf[i].length; a += CH5[i]) {
      if (INREQ) { await fs.promises.unlink(tmp).catch(() => {}); return; }
      const m = LOGGED[i]; let ent = snapOf[i].slice(a, a + CH5[i]).filter(k => m.has(k)).map(k => [k, m.get(k)]); if (i === 4) ent = ent.map(([k, e]) => [k, e.r]).filter(([, r]) => !(r && r.snap)); if (!ent.length) continue;
      const d = {fmt: CFMT, mani: manifest(), [NAMES5[i]]: i === 5 ? {env: ENVTAG, m: ent} : ent}; if (i === 4) d.rpcKey = RPC.key;
      const buf = require('v8').serialize(d), h = Buffer.alloc(4); h.writeUInt32LE(buf.length, 0); await fs.promises.appendFile(tmp, Buffer.concat([h, buf])); n++; nb += 4 + buf.length;
      await new Promise(r => setImmediate(r)); }
    if (INREQ) { await fs.promises.unlink(tmp).catch(() => {}); return; }
    for (const m of LOGGED) m.log.length = 0;   // all of it is in the new file (no check ran meanwhile, so nothing new was logged)
    await fs.promises.rename(tmp, DELTA); await fs.promises.unlink(DISK).catch(() => {}); BASEBYTES = 0; DBYTES = nb; DRECS = n; CBYTES = nb; } catch (e) {} finally { SAVING = false; } };
  // retire the server when its memory has grown past the cap. RSS counts garbage V8 has not collected yet (a big plan's --tree save left
  // ~4 GB RSS with 1.1 GB live, so the server restarted after every save); over the cap by RSS, it measures the live heaps after a GC
  const over = async () => { if (process.memoryUsage().rss <= MEMCAP) return false; const cheap = usedMem() + (POOL ? (await POOL.mem(0, 1)).reduce((a, b) => a + b, 0) : 0); if (cheap <= MEMCAP) return false;
    if (LIVE && Date.now() - LIVE.t < 120000 && LIVE.live < 0.85 * MEMCAP && cheap < 1.5 * MEMCAP) return false;   // measured live under 2 minutes ago, well under the cap: no full GCs now
    const tok = regSentinel(), live0 = liveMem() + (POOL ? (await POOL.mem()).reduce((a, b) => a + b, 0) : 0); await regSettle(tok); const live = live0 + FLOWSAB + RECSAB; LIVE = {t: Date.now(), live}; return live > MEMCAP; };
  // past the cap, first drop what a request rebuilds from STORE (flow results, thinned points, replays, snapshot templates), then restart only if still over
  const overCap = async () => { if (!(await over()) || INREQ) return false; trimMemos(); SN.TPL.clear(); snapId.clear(); SIDG.clear(); if (ENG && ENG.trim) ENG.trim(1); if (POOL) await POOL.mem(1); if (!(await over()) || INREQ) return false;   /* first what restores rebuild in ms (templates, content ids; the workers' too, and their turn repeats) */
    RPC.m.clear(); THINM.clear(); if (!(await over()) || INREQ) return false; FLOWM.clear(); if (!(await over()) || INREQ) return false;
    CACHE.clear(); AIMEMO.clear(); if (ENG && ENG.trim) ENG.trim(2); if (POOL) await POOL.mem(2); return over(); };   // then replays and thinned points, then the flow results, last the AI answers (a restart loses all of them)
  // a request that never ends holds the queue (busy) for every later one: the editor's checks then spun until its 10-minute timeout, and the
  // next ones queued behind it again (2026-11-29). A request is stuck when its client hung up 20 s ago and it has not stopped, or when for
  // 45 s nothing moved (no worker busy, nothing queued, no new runs): the server says so and exits, and the next check starts a fresh one
  const stuck = why => { process.stderr.write('warm server: a request is stuck (' + why + '); exiting\n'); try { if (CURC && !CURC.gone) CURC.write('ERROR the checker got stuck (' + why + '); its server restarts, check again\n'); } catch (e) {} DYING = true; setTimeout(() => process.exit(1), 50); };
  const watchdog = c => { let last = '', still = 0; return setInterval(() => { if (CURC !== c) return; const st = [RUNS, HITS, MISSES, POOL ? POOL.q.length + ',' + POOL.ws.map(w => w.load).join() : ''].join('|'), idle = !POOL || (!POOL.q.length && POOL.ws.every(w => !w.load));
      if (!idle || st !== last) { last = st; still = 0; return; } if (++still >= 9) stuck('no progress for 45 s'); }, 5000); };
  // RNB_PROVE_MEMLOG=<file> (tests): after each check a full GC, then one line of what the guard counts and the bytes of the record buffers STORE
  // holds itself (after the GC, RECSAB has no more than those: every other record buffer was the check's own and is gone)
  const MEMLOG = process.env.RNB_PROVE_MEMLOG, memLog = async tag => { const tok = regSentinel(); liveMem(); await regSettle(tok); let held = 0;   /* a GC, then its registries' callbacks (regSettle) */ const seen = new Set();
    for (const v of STORE.values()) if (v && v.rec) for (const r of v.R) if (!seen.has(r.buffer)) { seen.add(r.buffer); held += r.buffer.byteLength; }
    const m = process.memoryUsage(); fs.appendFileSync(MEMLOG, JSON.stringify({tag, t: Date.now(), rss: m.rss, heap: m.heapUsed, ab: m.arrayBuffers, FLOWSAB, RECSAB, held, bufs: seen.size, store: STORE.size, flowm: FLOWM.size, live: LIVE && LIVE.live, liveAge: LIVE && Date.now() - LIVE.t}) + '\n'); };
  manifest();
  require('net').createServer(c => { let d = ''; c.on('error', () => {}); c.on('data', x => { d += x; if (!d.endsWith('\n')) return; const q = JSON.parse(d); arm();
    if (DYING || changed(manifest())) { c.done = 1; c.end('RESTART\n'); setTimeout(() => process.exit(0), 20); return; }
    busy = busy.then(async () => { if (DYING) { c.done = 1; c.end('RESTART\n'); return; }   // queued behind the request that retired this server
      if (c.gone) return; CURC = c; INREQ = 1; clearTimeout(MAINT); clearTimeout(MAINT2);   // a client that hung up while queued: nothing to do
      SENT = q.t0; QUICK = q.opts && q.opts.quick ? q.opts : null; let ok = true; const dog = watchdog(c); try { await (process.env.RNB_TEST_HANG ? new Promise(() => {}) : out(q.plan, q.opts, x => c.write(x))).catch(e => { ok = false; c.write('ERROR ' + (e && e.stack || e) + '\n'); }); } finally { clearInterval(dog); } if (ok && out.after) out.after();
      CURC = null; INREQ = 0; c.done = 1; c.end('\u0004'); if (MEMLOG) await memLog('request'); maintIdle(); }); });
    // a client that hangs up (the editor stops a tree when a newer check arrives) used to end the server: the next check then started cold
    // (a4_roxanne's tree: 194 s cold, 3.7 s warm). Now its request is dropped and the server stays warm.
    c.on('close', () => { if (!c.done && d) { c.gone = 1; if (CURC === c) { ABORT = true; setTimeout(() => { if (CURC === c) stuck('its client hung up 20 s ago and it has not stopped'); }, 20000).unref(); } } }); }).listen(process.argv[3]);
}
if (!WORKER && !SERVE) { LOCK.take(); LOCK.nice(); const J = +arg('jobs', 0); if (J) POOL = makePool(J);
  const TI = process.argv.indexOf('--try'), TRY = TI < 0 ? null : !process.argv[TI + 1] || /^-/.test(process.argv[TI + 1]) ? 'top' : process.argv[TI + 1];   // --try ["A vs X"] on this file directly (the client sends it to the warm server)
  { const n = engineNotice(); if (n) process.stdout.write(n + '\n'); } (async () => { const n = +arg('repeat', 1), m = +arg('mode2', 0); for (let k = 0; k < n; k++) { if (k) { setPlan(PLAN, MODE); if (POOL) POOL.plan(PLAN, MODE); } if (TREE) await treeRun(x => process.stdout.write(x + '\n'), PLAN); else if (TRY && PLAN.cases && !(PLAN.fights && PLAN.fights.length > 1)) await tryOptions(x => process.stdout.write(x + '\n'), PLAN, {try: TRY}); else if (PLAN.fights && PLAN.fights.length > 1) process.stdout.write('PLAN ERROR a gauntlet (several trainer: lines) is checked by sampled fights: add --sample (tool/checker/prove does it by itself)\n'); else await prove(x => { if (k === n - 1 || /PROVEN/.test(x)) process.stdout.write(x + '\n'); }); } })().then(() => process.stdout.write('', () => process.exit(0)), e => { console.error(e); process.exit(1); }); }   // exit once stdout is flushed (a piped --tree --json is over 64 KB)
