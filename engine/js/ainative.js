// The AI's exact scoring in C++ for the line checker (docs/design/fast_engine.md phase 3). tool/checker/prove.js asks it first on every
// exact AI compute (a miss of its AI caches); an answer it gives is the JS AI's answer field for field (the fields prove.js keeps: probs,
// detail[].move, detail[].scoreRange of scoreMoves; probs and probsByIndex of switchIn), anything it does not cover returns null and the
// JS AI runs as before.
//   on with RNB_ENGINE (=1 or shadow); RNB_ENGINE_AI=0 turns it off
//   RNB_ENGINE_AIVERIFY=1   every native answer is recomputed on the JS AI and compared (throws on the first difference)
//   RNB_ENGINE_STATS=1      per-thread counters (native / refused by reason) in engine/build/stats/ai_<pid>_<thread>.json
//   RNB_ENGINE_AIFAST=0     never pack the views from the battle's mons (aifast.js; =force: even if FASTPACK_FROM is stale)
// Refuses as a whole (one reason, counted) when engine/data/aidex.json or the JS the port mirrors has changed since it was checked
// (engine/src/ai/PORTED_FROM: the hash of those files when the corpus differentials last passed; `node engine/js/ainative.js --stamp`).
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const ENGDIR = path.join(__dirname, '..'), REPO = path.join(ENGDIR, '..');
// the JS the native AI is a port of (an edit to any of them turns the native AI off until the differentials pass again)
const MIRRORED = ['tool/lib/ai.js', 'tool/lib/aiexact.js', 'tool/lib/engine.js', 'tool/lib/data.js', 'tool/lib/mons.js', 'tool/lib/rom_moves.json', 'calc/dist/calc/calc.js',
  'calc/dist/calc/index.js', 'calc/dist/calc/pokemon.js', 'calc/dist/calc/move.js', 'calc/dist/calc/field.js', 'calc/dist/calc/stats.js', 'calc/dist/calc/items.js', 'calc/dist/calc/util.js',
  'calc/dist/calc/mechanics/gen789.js', 'calc/dist/calc/mechanics/util.js', 'engine/gen/export_ai.js', 'engine/js/aipack.js'];
const hashFiles = files => { const h = crypto.createHash('sha1'); for (const f of files) h.update(f + '\0').update(fs.readFileSync(path.join(REPO, f))); return h.digest('hex'); };
const STAMP = path.join(ENGDIR, 'src', 'ai', 'PORTED_FROM'), FSTAMP = path.join(ENGDIR, 'src', 'ai', 'FASTPACK_FROM');
// the code engine/js/aifast.js mirrors (sim.js's view builders and what they call) and aifast.js itself: a change turns the fast pack off
// (the views are built and packed, as without it) until checked again (RNB_ENGINE_AIVERIFY=1 runs, then `node engine/js/ainative.js --stamp-fast`)
const fastHash = () => { const S = require(path.join(REPO, 'tool', 'sim', 'sim')), R = require(path.join(REPO, 'tool', 'sim', 'rnbmod')), h = crypto.createHash('sha1');
  // (+ what aiMoveChoice runs before the AI reads its inputs, for the turn-start reuse: none of it may read an HP other than the actives')
  for (const f of [S.toCalc, S.abilityLive, S.calcName, S.curTypesOverride, S.applyCurTypes, S.retaliateTimer1, S.sameMove, S.aiMoveChoice, S.aiSwitchChoice, R.movedFirstLast,
    R.romAiProbe, S.romAiPlayerState, S.romAiSelfState, S.romProtectUses, S.fieldOf]) h.update(String(f)).update('\0');
  return h.update(fs.readFileSync(path.join(__dirname, 'aifast.js'))).digest('hex'); };
const STAT = {asked: 0, native: 0, refused: 0, reasons: {}, verified: 0, off: '', packNs: 0, nativeNs: 0, boxHit: 0, boxVerified: 0, turnAsked: 0, turnHit: 0, turnPut: 0, turnVerified: 0,
  dbl: {asked: 0, native: 0, refused: 0, reasons: {}, verified: 0, packNs: 0, nativeNs: 0, boxHit: 0, boxVerified: 0},
  sw: {asked: 0, native: 0, refused: 0, reasons: {}, verified: 0, packNs: 0, nativeNs: 0, boxHit: 0, boxVerified: 0}};
const why = k => { STAT.refused++; STAT.reasons[k] = (STAT.reasons[k] || 0) + 1; };
const whyS = k => { const s = STAT.sw; s.refused++; s.reasons[k] = (s.reasons[k] || 0) + 1; };
const ON = !!process.env.RNB_ENGINE && process.env.RNB_ENGINE !== '0' && process.env.RNB_ENGINE_AI !== '0';
const VERIFY = process.env.RNB_ENGINE_AIVERIFY === '1', STATS = !!process.env.RNB_ENGINE_STATS;
const NOW = () => (STATS ? process.hrtime.bigint() : 0n);
let E = null, P = null, OFF = null, AI = null, SM = null, SWI = null, FIXED = null, FA = null;
// RNB_ENGINE_AIFAST=0: always build the calc views (sim.js toCalc) and pack them, instead of packing from the battle's mons (aifast.js);
// =force: the fast pack even when the code it mirrors changed since FASTPACK_FROM (for the check runs before --stamp-fast)
const FAST = process.env.RNB_ENGINE_AIFAST !== '0', FORCEFAST = process.env.RNB_ENGINE_AIFAST === 'force';
let A, B, St, O, C6, F, SO, O6, OV, BN, DV, DS, DD, DO, DO2, SMD = null;
// the bench views are read only for a U-turn-like move (the escape rule), Heal Bell / Aromatherapy, Wish, Healing Wish: packed then (or when the
// native side asks for them); n = -1: not handed over
const BENCHM = new Set(['uturn', 'voltswitch', 'flipturn', 'healbell', 'aromatherapy', 'sparklyswirl', 'wish', 'healingwish', 'lunardance']);
function packBench(st) { const b = st.aiBench; if (!Array.isArray(b)) return -1; if (b.length > 5) throw new P.Refuse('bench size'); BN.fill(0); b.forEach((c, i) => P.packView(c, BN, i * P.VIEW_N)); return b.length; }
const NEEDB = 'bench views not handed over';
// HP boxes (engine/src/ai/hptrack.h): a native answer holds for every HP of the views in its box.
//   RNB_ENGINE_AIBOX=0       no reuse; =store: only the native store (inputs packed, the views' HP masked); default: also the turn-start
//                            reuse (TURN below: prove.js model() / the engine's turn answers, before any input is built)
//   RNB_ENGINE_AIBOXVERIFY=1 every reuse is recomputed (natively, and on the JS AI with RNB_ENGINE_AIVERIFY=1) and compared; a turn-start reuse
//                            also checks that the inputs (the views' HP masked) are the ones the answer was computed from; throws on a difference
let BOX = process.env.RNB_ENGINE_AIBOX !== '0', TURNBOX = BOX && process.env.RNB_ENGINE_AIBOX !== 'store';
const BOXVERIFY = process.env.RNB_ENGINE_AIBOXVERIFY === '1';
let LASTBOX = null, NOSTORE = false, LASTIN = null;
function init(o) {
  AI = o.AI; SM = o.scoreMoves; SWI = o.switchIn; FIXED = o.fixed; SMD = o.scoreMovesDoubles || o.AI.scoreMovesDoubles;
  if (!ON) { OFF = 'off'; return API; }
  try {
    const dexf = path.join(ENGDIR, 'data', 'aidex.json');
    const j = JSON.parse(fs.readFileSync(dexf, 'utf8'));
    const h = crypto.createHash('sha1'); for (const f of j.sourceFiles || []) h.update(fs.readFileSync(path.join(REPO, f)));   // (as engine/gen/export_ai.js hashes them)
    if (!j.sourceFiles || j.sources !== h.digest('hex')) OFF = 'engine/data/aidex.json is stale (cd engine && make)';
    else if (!fs.existsSync(STAMP) || fs.readFileSync(STAMP, 'utf8').trim() !== hashFiles(MIRRORED)) OFF = 'the JS AI changed since the native AI was checked (engine/src/ai/PORTED_FROM)';
    else if (process.env.RNB_AI_LAZY_ESCAPE === '0' || process.env.RNB_PUP_DAMAGE) OFF = 'an AI option is set';
    else { require('./build').ensureFresh(); E = require(path.join(ENGDIR, 'build', 'rnb_engine.node')); if (!E.aiLoad) OFF = 'the addon has no native AI (cd engine && make)'; else { E.aiLoad(dexf); P = require('./aipack');
      if (E.aiVolNames() !== P.AI_VOLN.join(' ')) OFF = 'aipack.js and aivol.h name other volatiles';
      if (FAST) { if (FORCEFAST || (fs.existsSync(FSTAMP) && fs.readFileSync(FSTAMP, 'utf8').trim() === fastHash())) FA = require('./aifast'); else STAT.fastOff = 'the code the fast pack mirrors changed (engine/src/ai/FASTPACK_FROM)'; } } }
  } catch (e) { OFF = 'not available (' + String(e.message).split('\n')[0].slice(0, 120) + ')'; }
  if (OFF) STAT.off = OFF;
  else if (!E.aiSwitchIn) { OFF = STAT.off = 'the addon has no native switch-in AI (cd engine && make)'; }
  else { A = new Float64Array(P.VIEW_N); B = new Float64Array(P.VIEW_N); St = new Float64Array(P.STATE_N); O = new Float64Array(32);
    C6 = new Float64Array(6 * P.VIEW_N); F = new Float64Array(P.AFIELD_N); SO = new Float64Array(P.SWOPT_N); O6 = new Float64Array(24); OV = new Float64Array(32); BN = new Float64Array(5 * P.VIEW_N);
    DV = new Float64Array(4 * P.VIEW_N); DS = new Float64Array(3 * P.STATE_N); DD = new Float64Array(P.DBL_N); DO = new Float64Array(64); DO2 = new Float64Array(64);
    if (!E.aiScoreMovesBox) { BOX = false; TURNBOX = false; } }
  API.TURNBOX = TURNBOX && !!FA;   // (the turn-start reuse relies on the code the fast pack's stamp covers)
  if (STATS) { setInterval(dump, 500).unref(); process.on('exit', dump); }   // workers are terminated: write the counters as they go
  return API;
}
// scoreMoves(ai, player, st): the answer of ai.js scoreMoves(ai, player, {...st, trials, exact: true}) as prove.js keeps it, or null.
// st is the state object sim.js hands over (its aiBench getter is read only when an effect needs the bench views).
function scoreMoves(ai, player, st) {
  STAT.asked++;
  if (OFF) { why(OFF); return null; }
  const t0 = NOW();
  try { A.fill(0); B.fill(0); St.fill(0); P.packView(ai, A); P.packView(player, B); P.packState(stateView(st), St); }
  catch (e) { if (!(e instanceof P.Refuse)) throw e; why('pack: ' + e.message); return null; }
  let nb = -1; const t1 = NOW(); let rc = E.aiScoreMoves(A, B, St, O);
  if (rc === 1 && E.aiWhy() === NEEDB) { try { nb = packBench(st); rc = E.aiScoreMoves(A, B, St, O, BN, nb); } catch (e) { if (!(e instanceof P.Refuse)) throw e; why('pack: ' + e.message); return null; } }
  if (STATS) { const t2 = NOW(); STAT.packNs += Number(t1 - t0); STAT.nativeNs += Number(t2 - t1); }
  if (rc !== 0) { why(E.aiWhy()); return null; }
  const n = O[0], probs = {}, detail = [];
  for (let i = 0; i < n; i++) { const m = ai.moves[i].name; probs[m] = O[2 + 3 * i]; detail.push({move: m, scoreRange: [O[3 + 3 * i], O[4 + 3 * i]]}); }
  STAT.native++;
  const r = {probs, detail};
  if (VERIFY && O[1] >= 0) verify(ai, player, st, r);
  return r;
}
// scoreMovesB(ga, gp, st, src): scoreMoves from the views' builders (sim.js aiMoveChoice aiCalc / foeCalcA). With src = {me, foe, battle, req}
// (the battle's mons the builders read) a view is packed from its mon (aifast.js) when it can be, else built and packed; null = the JS AI runs
function scoreMovesB(ga, gp, st, src) {
  STAT.asked++; LASTBOX = null;
  if (OFF) { why(OFF); return null; }
  const t0 = NOW(); let names = null;
  try {
    names = []; if (!(FA && src && FA.view(src.me, 'ai', FA.KIND_ACTIVE, src, A, 0, ga, names))) { names = null; A.fill(0); P.packView(ga(), A); }
    if (!(FA && src && FA.view(src.foe, 'player', FA.KIND_PLAYER, src, B, 0, gp, null))) { B.fill(0); P.packView(gp(), B); }
    St.fill(0); P.packState(stateView(st), St);
  } catch (e) { if (!(e instanceof P.Refuse)) throw e; why('pack: ' + e.message); return null; }
  LASTBOX = null; if (BOXVERIFY) LASTIN = maskedIn(A, B, St);
  const t1 = NOW(), fl = BOX && !NOSTORE ? 1 : 0; let nb = -1, rc;
  try { if (names ? names.some(n => BENCHM.has(P.toID(n))) : ga().moves.some(m => BENCHM.has(P.toID(m.name)))) nb = packBench(st);
    rc = E.aiScoreMovesBox(A, B, St, O, fl, BN, nb); if (rc === 1 && nb < 0 && E.aiWhy() === NEEDB) { nb = packBench(st); rc = E.aiScoreMovesBox(A, B, St, O, fl, BN, nb); } }
  catch (e) { if (!(e instanceof P.Refuse)) throw e; why('pack: ' + e.message); return null; }
  if (STATS) { const t2 = NOW(); STAT.packNs += Number(t1 - t0); STAT.nativeNs += Number(t2 - t1); }
  if (rc !== 0 && rc !== 3) { why(E.aiWhy()); return null; }
  if (rc === 3) { STAT.boxHit++; if (BOXVERIFY) { OV.fill(0); const r2 = E.aiScoreMoves(A, B, St, OV, BN, nb); for (let i = 0; i < 2 + 3 * O[0]; i++) if (r2 !== 0 || !Object.is(O[i], OV[i])) throw new Error('native AI: a stored answer differs from the one computed at this HP point'); STAT.boxVerified++; } }
  LASTBOX = nb > 0 ? null : [O[16], O[17], O[18], O[19]];   // (the turn-start key does not name the bench's HPs: an answer that read the bench is not kept there)
  if (!names) names = ga().moves.map(m => m.name);
  const n = O[0], probs = {}, detail = [];
  for (let i = 0; i < n; i++) { const m = names[i]; probs[m] = O[2 + 3 * i]; detail.push({move: m, scoreRange: [O[3 + 3 * i], O[4 + 3 * i]]}); }
  STAT.native++;
  const r = {probs, detail};
  if (VERIFY && O[1] >= 0) verify(ga(), gp(), st, r);   // (O[1] < 0: the JS throws, past its outcome limit)
  return r;
}
// switchInB(gc, gp, o, src): switchIn from the views' builders (sim.js aiSwitchChoice getCalcs / getFoe). src = {cands: [{p, i}] (the
// candidates' mons and party slots, in the candidates' order), foe (null: its view is not a plain toCalc view), battle}
function switchInB(gc, gp, o, src) {
  const S = STAT.sw; S.asked++;
  if (OFF) { whyS(OFF); return null; }
  const n = src ? src.cands.length : gc().length;
  if (n < 1 || n > 6) { whyS('candidates'); return null; }
  const t0 = NOW(), labels = new Array(n);
  try {
    for (let i = 0; i < n; i++) {
      const x = src && src.cands[i], cs = x && {battle: src.battle, slot: x.i};
      if (FA && x && FA.view(x.p, 'ai', FA.KIND_CAND, cs, C6, i * P.VIEW_N, () => gc()[i], null)) labels[i] = SIMS().calcName(x.p);
      else { const c = gc()[i]; C6.fill(0, i * P.VIEW_N, (i + 1) * P.VIEW_N); P.packView(c, C6, i * P.VIEW_N); labels[i] = c.name; }
    }
    if (!(FA && src && FA.view(src.foe, 'player', FA.KIND_PLAYER, src, B, 0, gp, null))) { const pl = gp(); if (!pl) { whyS('candidates'); return null; } B.fill(0); P.packView(pl, B); }
    F.fill(0); SO.fill(0); P.packSwOpts(Object.assign({}, o, {exact: true}), SO, F); if (o.partner) { DV.fill(0); P.packView(o.partner, DV); }
  } catch (e) { if (!(e instanceof P.Refuse)) throw e; whyS('pack: ' + e.message); return null; }
  const pv = o.partner ? DV : null, t1 = NOW(), rc = E.aiSwitchInBox(C6, n, B, F, SO, O6, BOX && !NOSTORE ? 1 : 0, pv); if (STATS) { const t2 = NOW(); S.packNs += Number(t1 - t0); S.nativeNs += Number(t2 - t1); }
  if (rc !== 0 && rc !== 3) { whyS(E.aiWhy()); return null; }
  if (rc === 3) { S.boxHit++; if (BOXVERIFY) { OV.fill(0); const r2 = E.aiSwitchInBox(C6, n, B, F, SO, OV, 0, pv); for (let i = 0; i < n; i++) if (r2 !== 0 || !Object.is(O6[i], OV[i])) throw new Error('native AI: a stored switch-in answer differs from the one computed at this HP point'); S.boxVerified++; } }
  const tally = new Map(), probsByIndex = [];
  for (let i = 0; i < n; i++) { const pr = O6[i]; probsByIndex.push(pr); if (pr > 0) tally.set(labels[i], (tally.get(labels[i]) || 0) + pr); }
  S.native++;
  const r = {probs: Object.fromEntries(tally), probsByIndex, detail: []};   // (detail: sim2.js writes it into its decision log)
  if (VERIFY) verifyS(gc(), gp(), o, r);
  return r;
}
// scoreDoubles(ai, partner, targets, st): the answer of ai.js scoreMovesDoubles(ai, partner, targets, {...st, trials, exact: true}) as prove.js
// keeps it ({probs by 'Move' / 'Move -> target name' / 'Move -> ally', in the JS's order}), or null = the JS AI runs. Boxes: the store only
function scoreDoubles(ai, partner, targets, st) {
  const S = STAT.dbl; S.asked++; const no = k => { S.refused++; S.reasons[k] = (S.reasons[k] || 0) + 1; return null; };
  if (OFF) return no(OFF); if (!E.aiScoreDoubles) return no('the addon has no native doubles AI (cd engine && make)');
  const names = targets.map(t => t && ((t.meta && t.meta.handle) || t.name)); if (names[0] && names[0] === names[1]) return no('two targets of one name');
  const t0 = NOW(); let mask; try { mask = P.packDoubles(ai, partner, targets, st, DV, DS, DD); } catch (e) { if (!(e instanceof P.Refuse)) throw e; return no('pack: ' + e.message); }
  const t1 = NOW(), rc = E.aiScoreDoubles(DV, mask, DS, DD, DO, BOX && !NOSTORE ? 1 : 0); if (STATS) { const t2 = NOW(); S.packNs += Number(t1 - t0); S.nativeNs += Number(t2 - t1); }
  if (rc !== 0 && rc !== 3) return no(E.aiWhy());
  if (rc === 3) { S.boxHit++; if (BOXVERIFY) { DO2.fill(0); const r2 = E.aiScoreDoubles(DV, mask, DS, DD, DO2, 0); for (let i = 0; i < 2 + 4 * DO[0]; i++) if (r2 !== 0 || !Object.is(DO[i], DO2[i])) throw new Error('native AI: a stored doubles answer differs from the one computed at this HP point'); S.boxVerified++; } }
  const J = P.idx() && P.moveName, probs = {}; for (let k = 0; k < DO[0]; k++) { const m = ai.moves.find(x => x.name === J(DO[2 + 4 * k])), t = DO[3 + 4 * k]; probs[(m ? m.name : J(DO[2 + 4 * k])) + (t === -1 ? '' : t === 2 ? ' -> ally' : ' -> ' + names[t])] = DO[4 + 4 * k]; }
  S.native++; const r = {probs, detail: []};
  if (VERIFY && DO[1] >= 0) { const js = FIXED(() => SMD.call(AI, ai, partner, targets, Object.assign({}, st, {trials: 2000, exact: true}))), a = Object.entries(js.probs), b = Object.entries(probs);
    if (a.length !== b.length || a.some(([k, v], i) => k !== b[i][0] || !Object.is(v, b[i][1]))) throw new Error('native AI: a doubles answer differs from the JS AI (' + ai.name + ' vs ' + names.join(' / ') + '): JS ' + JSON.stringify(js.probs) + ' native ' + JSON.stringify(probs)); S.verified++; }
  return r;
}
// ---------------------------------------------------------------- the turn-start reuse (prove.js model() and the engine's turn answers)
// At the AI's turn-start pick (the run's first choice: its state is the snapshot with the HPs set) the AI's inputs are the snapshot's but for
// the two active mons' HP (sim.js aiMoveChoice and what it calls read no other HP; sim.js romAiProbe's Endure test reads hp === 1: an AI HP of 1
// gets boxes of its own). So an answer is kept under prove.js's key without the HPs (the snapshot, which mons are active, alive or fainted)
// with its box, and serves any HP pair in the box: the answer that would be computed there, bit for bit (RNB_ENGINE_AIBOXVERIFY=1 checks it).
const TURN = new Map(); let TURNN = 0;
// turnGet(key, ha, hp): a kept answer whose box holds the AI's HP ha and the player's hp, or undefined
function turnGet(key, ha, hp) { STAT.turnAsked++; const L = TURN.get(key); if (L) for (const e of L) if (ha >= e.a0 && ha <= e.a1 && hp >= e.p0 && hp <= e.p1) { STAT.turnHit++; return e.v; } return undefined; }
// turnPut(key, box, ha, v): keep the answer v computed at AI HP ha with its box (takeBox())
function turnPut(key, box, ha, v) {
  if (!box || !v) return; let a0 = box[0], a1 = box[1]; if (ha === 1) a0 = a1 = 1; else if (a0 < 2) a0 = 2;   // (romAiProbe: hp === 1)
  if (++TURNN > 200000) { TURN.clear(); TURNN = 1; }
  let L = TURN.get(key); if (!L) TURN.set(key, L = []); L.push({a0, a1, p0: box[2], p1: box[3], v, inp: BOXVERIFY ? LASTIN : null}); STAT.turnPut++;
}
// js(kind, f): the JS AI's compute when the native AI said no (prove.js wraps it): with RNB_ENGINE_STATS counted and timed (STAT.jsN / jsNs,
// STAT.sw.jsN / jsNs for switch-ins), so the fallback's share of a check can be read off aistats.js
function js(kind, f) { if (!STATS) return f(); const S0 = kind === 'S' ? STAT.sw : kind === 'D' ? STAT.dbl : STAT, t = process.hrtime.bigint();
  try { return f(); } finally { S0.jsN = (S0.jsN || 0) + 1; S0.jsNs = (S0.jsNs || 0) + Number(process.hrtime.bigint() - t); } }
// the box of the native answer computed last (scoreMovesB), once
function takeBox() { const b = LASTBOX; LASTBOX = null; return b; }
const maskedIn = (A, B, St) => { const a = Array.from(A), b = Array.from(B); a[30] = 0; b[30] = 0; return a.concat(b, Array.from(St)); };   // (the bench views: part of the snapshot the turn-start key names)
// BOXVERIFY: a turn-start reuse recomputed with no store (compute()), its inputs and answer compared with the kept entry's
function turnVerify(key, ha, hp, v, compute) {
  const L = TURN.get(key), e = L && L.find(x => x.v === v); NOSTORE = true; let w; try { w = compute(); } finally { NOSTORE = false; }
  const same = (x, y) => { const xk = Object.keys(x.probs), yk = Object.keys(y.probs); if (xk.length !== yk.length || xk.some((k, i) => k !== yk[i] || !Object.is(x.probs[k], y.probs[k]))) return false;
    const xd = x.detail || [], yd = y.detail || []; return xd.length === yd.length && xd.every((d, i) => d.move === yd[i].move && d.scoreRange[0] === yd[i].scoreRange[0] && d.scoreRange[1] === yd[i].scoreRange[1]); };
  if (!same(v, w)) throw new Error(`native AI: a turn-start reuse differs from the answer computed at HP ${ha} / ${hp} (${key}): kept ${JSON.stringify(v.probs)} computed ${JSON.stringify(w.probs)}`);
  if (e && e.inp && LASTIN && (e.inp.length !== LASTIN.length || e.inp.some((x, i) => !Object.is(x, LASTIN[i])))) throw new Error(`native AI: a turn-start reuse's inputs differ beyond the HPs (${key})`);
  STAT.turnVerified++;
}
let SIM0 = null; const SIMS = () => SIM0 || (SIM0 = require(path.join(REPO, 'tool', 'sim', 'sim')));
// the state as packState reads it, without calling the aiBench getter (sim.js defines it as a lazy accessor)
const BENCH_ARRAY = Object.freeze([]);
function stateView(st) {
  const d = Object.getOwnPropertyDescriptor(st, 'aiBench');
  if (!d || (!d.get && !Array.isArray(d.value))) return Object.assign({}, st, {exact: true});
  const o = {}; for (const k of Object.keys(st)) o[k] = k === 'aiBench' ? BENCH_ARRAY : st[k]; o.exact = true; return o;
}
function verify(ai, player, st, r) {
  const s2 = Object.assign({}, st, {trials: 2000, exact: true}), js = FIXED(() => SM.call(AI, ai, player, s2));
  const pk = Object.keys(js.probs), nk = Object.keys(r.probs); let ok = pk.length === nk.length && pk.every((k, i) => k === nk[i] && Object.is(js.probs[k], r.probs[k]));
  if (ok) ok = js.detail.length === r.detail.length && js.detail.every((d, i) => d.move === r.detail[i].move && d.scoreRange[0] === r.detail[i].scoreRange[0] && d.scoreRange[1] === r.detail[i].scoreRange[1]);
  if (!ok) throw new Error('native AI: an answer differs from the JS AI (' + ai.name + ' vs ' + player.name + '): JS ' + JSON.stringify(js.probs) + ' native ' + JSON.stringify(r.probs));
  STAT.verified++;
}
// switchIn(cands, player, o): the answer of ai.js switchIn(cands, player, {...o, trials, exact: true}) as prove.js keeps it ({probs, probsByIndex}),
// or null. o = the options sim.js hands over (f, movedFirst, faintedAbility, the picker context).
function switchIn(cands, player, o) {
  const S = STAT.sw; S.asked++;
  if (OFF) { whyS(OFF); return null; }
  if (!Array.isArray(cands) || cands.length < 1 || cands.length > 6 || !player) { whyS('candidates'); return null; }
  const t0 = NOW();
  try { C6.fill(0); B.fill(0); F.fill(0); SO.fill(0); for (let i = 0; i < cands.length; i++) P.packView(cands[i], C6, i * P.VIEW_N); P.packView(player, B); P.packSwOpts(Object.assign({}, o, {exact: true}), SO, F); if (o.partner) { DV.fill(0); P.packView(o.partner, DV); } }
  catch (e) { if (!(e instanceof P.Refuse)) throw e; whyS('pack: ' + e.message); return null; }
  const t1 = NOW(); const rc = E.aiSwitchInBox(C6, cands.length, B, F, SO, O6, 0, o.partner ? DV : null); if (STATS) { const t2 = NOW(); S.packNs += Number(t1 - t0); S.nativeNs += Number(t2 - t1); }
  if (rc !== 0) { whyS(E.aiWhy()); return null; }
  // ai.js: tally by the candidate's name in candidate order (same-species candidates add up), probsByIndex = the pick distribution
  const tally = new Map(), probsByIndex = [];
  for (let i = 0; i < cands.length; i++) { const pr = O6[i]; probsByIndex.push(pr); if (pr > 0) tally.set(cands[i].name, (tally.get(cands[i].name) || 0) + pr); }
  S.native++;
  const r = {probs: Object.fromEntries(tally), probsByIndex};
  if (VERIFY) verifyS(cands, player, o, r);
  return r;
}
function verifyS(cands, player, o, r) {
  const js = FIXED(() => SWI.call(AI, cands, player, Object.assign({}, o, {trials: 2000, exact: true})));
  const pk = Object.keys(js.probs), nk = Object.keys(r.probs);
  const ok = pk.length === nk.length && pk.every((k, i) => k === nk[i] && Object.is(js.probs[k], r.probs[k])) &&
    js.probsByIndex.length === r.probsByIndex.length && js.probsByIndex.every((v, i) => Object.is(v, r.probsByIndex[i]));
  if (!ok) throw new Error('native AI: a switch-in answer differs from the JS AI (' + cands.map(c => c.name).join('/') + ' vs ' + player.name + '): JS ' + JSON.stringify(js.probsByIndex) + ' native ' + JSON.stringify(r.probsByIndex));
  STAT.sw.verified++;
}
const WT = require('worker_threads');
function dump() { if (!STAT.asked && !STAT.sw.asked && !STAT.dbl.asked) return; if (FA) STAT.fast = FA.STAT; const d = path.join(ENGDIR, 'build', 'stats'); fs.mkdirSync(d, {recursive: true}); fs.writeFileSync(path.join(d, `ai_${process.pid}_${WT.threadId}.json`), JSON.stringify(STAT)); }
const API = {init, scoreMoves, scoreDoubles, switchIn, scoreMovesB, switchInB, turnGet, turnPut, takeBox, turnVerify, js, TURNBOX: false, BOXVERIFY, STAT, dump, stamp: () => hashFiles(MIRRORED)};
module.exports = API;
if (require.main === module && process.argv[2] === '--stamp') { fs.writeFileSync(STAMP, hashFiles(MIRRORED) + '\n'); console.log('engine/src/ai/PORTED_FROM =', fs.readFileSync(STAMP, 'utf8').trim()); }
if (require.main === module && process.argv[2] === '--stamp-fast') { fs.writeFileSync(FSTAMP, fastHash() + '\n'); console.log('engine/src/ai/FASTPACK_FROM =', fs.readFileSync(FSTAMP, 'utf8').trim()); }
