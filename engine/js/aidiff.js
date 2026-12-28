// Differential tests of the native AI against the JS AI, over a corpus of real AI computes (engine/js/aicorpus.js).
//   node engine/js/aidiff.js all <corpus> [--stamp] [--n N]      every differential below + engine/js/aifuzz.js; --stamp writes PORTED_FROM if all pass,
//       then checks a checker run (every native answer and fast-packed view against the JS) and writes FASTPACK_FROM
//   node engine/js/aidiff.js vdmg | score | switch <corpus> [--live]   viewDamage calls / 'M' records / 'S' records (--live: against the JS AI now)
//   node engine/js/aidiff.js calc <corpus> [--limit N] [--every K]
//       replays the corpus on the JS AI and hands every calc.calculate() call it makes (calc/dist) to the native calc as well: result.damage,
//       move.type and move.hits must be identical (bit for bit); prints counts, refusal reasons and the first mismatches
'use strict';
const path = require('path');
const ENG = path.join(__dirname, '..');
const C = require('./aicorpus'), P = require('./aipack');
const E = require(path.join(ENG, 'build', 'rnb_engine.node'));
E.aiLoad(path.join(ENG, 'data', 'aidex.json'));
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i >= 0 ? +process.argv[i + 1] : d; };
// --live: score / switch compare with the JS AI's answer computed now (the corpus inputs replayed), not the answer recorded at capture
// (use it after a change to the JS AI: a recorded answer is the old AI's)
const LIVE = process.argv.includes('--live'); let AIL0 = null; const AIL = () => AIL0 || (AIL0 = require(path.join(ENG, '..', 'tool/lib/ai')));
function calcDiff(file) {
  const D = require(path.join(ENG, '..', 'tool/lib/data')), AI = require(path.join(ENG, '..', 'tool/lib/ai')), J = P.idx() && require(path.join(ENG, 'data', 'aidex.json'));
  const calc = D.calc, c0 = calc.calculate, A = new Float64Array(P.MON_N), B = new Float64Array(P.MON_N), M = new Float64Array(P.MOVE_N), F = new Float64Array(P.FIELD_N), O = new Float64Array(24);
  const S = {calls: 0, native: 0, same: 0, bad: 0, refused: {}, packRefused: {}, ms: {js: 0, nat: 0}}; let shown = 0;
  calc.calculate = function (gen, att, def, move, field) {
    S.calls++; let packed = true;
    try { A.fill(0); B.fill(0); M.fill(0); F.fill(0); P.packMon(att, A); P.packMon(def, B); P.packMove(move, M); P.packField(field, F); }
    catch (e) { if (!(e instanceof P.Refuse)) throw e; packed = false; S.packRefused[e.message] = (S.packRefused[e.message] || 0) + 1; }
    let t = process.hrtime.bigint(); const r = c0.apply(this, arguments); S.ms.js += Number(process.hrtime.bigint() - t) / 1e6;
    if (!packed) return r;
    t = process.hrtime.bigint(); const rc = E.aiCalc(A, B, M, F, O); S.ms.nat += Number(process.hrtime.bigint() - t) / 1e6;
    if (rc !== 0) { const w = E.aiWhy(); S.refused[w] = (S.refused[w] || 0) + 1; return r; }
    S.native++;
    const want = r.damage; let ok;
    if (typeof want === 'number') ok = O[0] === 1 && Object.is(O[1], want);
    else if (Array.isArray(want) && want.length === 16 && typeof want[0] === 'number') { ok = O[0] === 2; for (let i = 0; ok && i < 16; i++) if (!Object.is(O[8 + i], want[i])) ok = false; }
    else ok = false;
    const ty = O[2] > 0 ? J.types[O[2] - 1].name : undefined;
    if (ty !== r.move.type) ok = false;
    if (O[3] !== r.move.hits) ok = false;
    if (ok) S.same++; else { S.bad++; if (shown++ < 5) console.log('MISMATCH', att.name, '->', def.name, move.name, JSON.stringify(want), r.move.type, r.move.hits, '| native', O[0], O[1], ty, O[3], JSON.stringify([...O.slice(8)])); }
    return r;
  };
  const lim = arg('limit', 0), every = arg('every', 1); let n = 0, k = 0;
  for (const rec of C.records(file)) { if (k++ % every) continue; if (lim && n >= lim) break; n++; const a = C.dec(rec.i, rec.dict); C.fixed(() => AI[C.KINDS[rec.t]](...a)); }
  calc.calculate = c0;
  const top = o => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, v]) => v + ' ' + k).join('; ');
  console.log(`records ${n}: calc calls ${S.calls}, packed ${S.calls - Object.values(S.packRefused).reduce((a, b) => a + b, 0)}, native ${S.native} (same ${S.same}, MISMATCH ${S.bad}); JS calc ${S.ms.js.toFixed(0)} ms, native ${S.ms.nat.toFixed(0)} ms`);
  console.log('  pack refused:', top(S.packRefused) || '-'); console.log('  native refused:', top(S.refused) || '-');
  return S.bad;
}
// ai.js with a hook around one of its internal functions (internal calls go through the module's own binding, so the source is wrapped)
function loadAIHooked(fnName) {
  const Module = require('module'), fs = require('fs'), file = require.resolve(path.join(ENG, '..', 'tool/lib/ai'));
  if (require.cache[file]) throw new Error('aidiff: ai.js already loaded');
  const ext0 = Module._extensions['.js'];
  Module._extensions['.js'] = function (mod, filename) {
    if (filename !== file) return ext0(mod, filename);
    let src = fs.readFileSync(filename, 'utf8'); const head = 'function ' + fnName + '(';
    if (src.split(head).length !== 2) throw new Error('aidiff: ' + fnName + ' not found once in ai.js');
    src = src.replace(head, 'function ' + fnName + '__0(') + `\nfunction ${fnName}(...a) { const h = global.__aiHook; const t = h && h.pre(a); const r = ${fnName}__0(...a); if (h) h.post(t, a, r); return r; }\n`;
    mod._compile(src, filename);
  };
  try { return require(file); } finally { Module._extensions['.js'] = ext0; }
}
// viewDamage differential: every viewDamage() call of the corpus replay (the AI's damage view: ai.js viewDamage + engine.js damage + the calc)
function vdmgDiff(file) {
  const AI = loadAIHooked('viewDamage'), J = require(path.join(ENG, 'data', 'aidex.json'));
  const A = new Float64Array(P.VIEW_N), B = new Float64Array(P.VIEW_N), F = new Float64Array(P.AFIELD_N), X = new Float64Array(24), O = new Float64Array(72);
  const S = {calls: 0, packRefused: {}, refused: {}, native: 0, same: 0, bad: 0, nulls: 0, byMode: {}}; let shown = 0;
  const MODES = {battle: 0, switch: 1, switch_player: 2};
  global.__aiHook = {
    pre(a) { S.calls++; const [att, def, moveName, f, mode, extra = {}] = a;
      try { const ex = extra || {};
        for (const k of Object.keys(ex)) if (!['semi', 'revealed', 'defVols', 'attVols', 'lmf', 'airborne', 'postKO', 'staleAbility'].includes(k)) throw new P.Refuse('extra key ' + k);
        if (!(mode in MODES)) throw new P.Refuse('mode ' + mode);
        const sa = ex.staleAbility === undefined || ex.staleAbility === '' ? 0 : P.idx().ab.get(ex.staleAbility); if (sa === undefined) throw new P.Refuse('stale ability ' + ex.staleAbility);
        A.fill(0); B.fill(0); F.fill(0); P.packView(att, A); P.packView(def, B); P.packAField(f || {}, F);
        X.fill(0); X[0] = MODES[mode]; X[1] = ex.lmf ? 1 : 0; X[2] = sa; X[3] = ex.postKO ? 1 : 0; X[4] = ex.airborne ? 1 : 0; X[5] = ex.semi ? P.AI_VOLN.indexOf(ex.semi) : -1; X[6] = ex.revealed === 'ghost' ? 1 : ex.revealed === 'dark' ? 2 : 0;
        X[7] = P.volMask(ex.defVols || []); X[8] = P.volMask(ex.attVols || []);
        return {mv: moveName, mode: MODES[mode]}; }
      catch (e) { if (!(e instanceof P.Refuse)) throw e; S.packRefused[e.message] = (S.packRefused[e.message] || 0) + 1; return null; } },
    post(t, a, r) {
      if (!t) return; const rc = E.aiViewDamage(A, B, t.mv, F, X, O); S.byMode[t.mode] = (S.byMode[t.mode] || 0) + 1;
      if (rc === 1) { const w = E.aiWhy(); S.refused[w] = (S.refused[w] || 0) + 1; return; }
      S.native++; let ok;
      if (rc === 2) { ok = r === null; S.nulls++; }
      else if (!r) ok = false;
      else { ok = O[0] === r.min && O[1] === r.max && O[2] === (r.crit ? 1 : 0) && O[3] === (r.hitRolls ? 1 : 0);
        for (let i = 0; ok && i < 16; i++) if (!Object.is(O[8 + i], r.rolls[i])) ok = false;
        const ty = O[4] > 0 ? J.types[O[4] - 1].name : undefined; if (!r.move || ty !== r.move.type) ok = false;
        if (r.hitRolls && !r.hitRolls.every((h, k) => h.every((x, i) => Object.is(x, O[24 + 16 * k + i])))) ok = false; }
      if (ok) S.same++; else { S.bad++; if (shown++ < 6) console.log('MISMATCH', a[0].name, '->', a[1].name, t.mv, 'mode', a[4], JSON.stringify(r && {min: r.min, max: r.max, crit: r.crit, rz: r.realZero, ty: r.move && r.move.type, hits: r.hits, rolls: r.rolls}),
        '| native', rc, JSON.stringify([...O])); }
    }};
  const lim = arg('limit', 0), every = arg('every', 1); let n = 0, k = 0;
  for (const rec of C.records(file)) { if (k++ % every) continue; if (lim && n >= lim) break; n++; const a = C.dec(rec.i, rec.dict); C.fixed(() => AI[C.KINDS[rec.t]](...a)); }
  global.__aiHook = null;
  const top = o => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, v]) => v + ' ' + k).join('; ');
  console.log(`records ${n}: viewDamage calls ${S.calls}, native ${S.native} (same ${S.same}, MISMATCH ${S.bad}, null ${S.nulls}); asked by mode (battle 0 / switch 1 / switch_player 2): ${JSON.stringify(S.byMode)}`);
  console.log('  pack refused:', top(S.packRefused) || '-'); console.log('  native refused:', top(S.refused) || '-');
  return S.bad;
}
// scoreMoves differential: every 'M' record's inputs to the native scoreMoves, its answer against the recorded JS answer (the fields the checker
// reads: probs, keys in order and values bit for bit; detail[i].move and detail[i].scoreRange)
function scoreDiff(file) {
  const A = new Float64Array(P.VIEW_N), B = new Float64Array(P.VIEW_N), St = new Float64Array(P.STATE_N), O = new Float64Array(16);
  const S = {records: 0, packRefused: {}, refused: {}, native: 0, same: 0, bad: 0, leaves: 0, ns: 0}; let shown = 0;
  const lim = arg('limit', 0), every = arg('every', 1); let k = 0;
  for (const rec of C.records(file)) {
    if (rec.t !== 'M') continue; if (k++ % every) continue; if (lim && S.records >= lim) break; S.records++;
    const [ai, pl, st] = C.dec(rec.i, rec.dict);
    try { A.fill(0); B.fill(0); St.fill(0); P.packView(ai, A); P.packView(pl, B); P.packState(st, St); }
    catch (e) { if (!(e instanceof P.Refuse)) throw e; S.packRefused[e.message] = (S.packRefused[e.message] || 0) + 1; continue; }
    const t = process.hrtime.bigint(); const rc = E.aiScoreMoves(A, B, St, O); S.ns += Number(process.hrtime.bigint() - t);
    if (rc !== 0) { const w = E.aiWhy(); S.refused[w] = (S.refused[w] || 0) + 1; continue; }
    S.native++; S.leaves += O[1];
    const want = LIVE ? C.fixed(() => AIL().scoreMoves(ai, pl, st)) : C.dec(rec.o, rec.dict), n = O[0], labels = ai.moves.map(m => m.name); let ok = n === labels.length;
    const pk = Object.keys(want.probs); if (pk.length !== n || pk.some((x, i) => x !== labels[i])) ok = false;
    for (let i = 0; ok && i < n; i++) { if (!Object.is(want.probs[labels[i]], O[2 + 3 * i])) ok = false;
      const d = want.detail[i]; if (!d || d.move !== labels[i] || !d.scoreRange || d.scoreRange[0] !== O[3 + 3 * i] || d.scoreRange[1] !== O[4 + 3 * i]) ok = false; }
    if (ok) S.same++; else { S.bad++; if (shown++ < 6) console.log('MISMATCH', ai.name, 'vs', pl.name, '| JS', JSON.stringify(want.probs), JSON.stringify(want.detail.map(d => d.scoreRange)),
      '| native', JSON.stringify(labels.map((l, i) => [l, O[2 + 3 * i], O[3 + 3 * i], O[4 + 3 * i]]))); }
  }
  const top = o => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k, v]) => v + ' ' + k).join('; ');
  console.log(`scoreMoves records ${S.records}: native ${S.native} (same ${S.same}, MISMATCH ${S.bad}), ${(S.ns / 1e6).toFixed(0)} ms native (${(S.ns / 1e3 / Math.max(1, S.native)).toFixed(1)} us each), ${(S.leaves / Math.max(1, S.native)).toFixed(1)} leaves each`);
  console.log('  pack refused:', top(S.packRefused) || '-'); console.log('  native refused:', top(S.refused) || '-');
  return S.bad;
}
// switchIn differential: every 'S' record's inputs to the native switch-in AI, its answer against the recorded JS answer (the fields the checker
// reads: probsByIndex bit for bit; probs, keys in order and values)
function switchDiff(file) {
  const C6 = new Float64Array(6 * P.VIEW_N), B = new Float64Array(P.VIEW_N), F = new Float64Array(P.AFIELD_N), SO = new Float64Array(P.SWOPT_N), O = new Float64Array(6);
  const S = {records: 0, packRefused: {}, refused: {}, native: 0, same: 0, bad: 0, ns: 0}; let shown = 0;
  const lim = arg('limit', 0), every = arg('every', 1); let k = 0;
  for (const rec of C.records(file)) {
    if (rec.t !== 'S') continue; if (k++ % every) continue; if (lim && S.records >= lim) break; S.records++;
    const [cands, pl, so] = C.dec(rec.i, rec.dict);
    try { if (!Array.isArray(cands) || cands.length < 1 || cands.length > 6) throw new P.Refuse('candidates'); C6.fill(0); B.fill(0); F.fill(0); SO.fill(0);
      cands.forEach((c, i) => P.packView(c, C6, i * P.VIEW_N)); P.packView(pl, B); P.packSwOpts(so, SO, F); }
    catch (e) { if (!(e instanceof P.Refuse)) throw e; S.packRefused[e.message] = (S.packRefused[e.message] || 0) + 1; continue; }
    const t = process.hrtime.bigint(); const rc = E.aiSwitchIn(C6, cands.length, B, F, SO, O); S.ns += Number(process.hrtime.bigint() - t);
    if (rc !== 0) { const w = E.aiWhy(); S.refused[w] = (S.refused[w] || 0) + 1; continue; }
    S.native++;
    const want = LIVE ? C.fixed(() => AIL().switchIn(cands, pl, so)) : C.dec(rec.o, rec.dict), tally = new Map(), byIdx = cands.map((c, i) => { if (O[i] > 0) tally.set(c.name, (tally.get(c.name) || 0) + O[i]); return O[i]; });
    let ok = Array.isArray(want.probsByIndex) && want.probsByIndex.length === byIdx.length && want.probsByIndex.every((v, i) => Object.is(v, byIdx[i]));
    const wk = Object.keys(want.probs || {}), nk = [...tally.keys()]; if (wk.length !== nk.length || wk.some((x, i) => x !== nk[i] || !Object.is(want.probs[x], tally.get(x)))) ok = false;
    if (ok) S.same++; else { S.bad++; if (shown++ < 6) console.log('MISMATCH', cands.map(c => c.name).join('/'), 'vs', pl.name, '| JS', JSON.stringify(want.probsByIndex), JSON.stringify(want.probs), '| native', JSON.stringify(byIdx)); }
  }
  const top = o => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k, v]) => v + ' ' + k).join('; ');
  console.log(`switchIn records ${S.records}: native ${S.native} (same ${S.same}, MISMATCH ${S.bad}), ${(S.ns / 1e6).toFixed(1)} ms native (${(S.ns / 1e3 / Math.max(1, S.native)).toFixed(1)} us each)`);
  console.log('  pack refused:', top(S.packRefused) || '-'); console.log('  native refused:', top(S.refused) || '-');
  return S.bad;
}
// box: the HP boxes (engine/src/ai/hptrack.h). Every 'M' / 'S' record's answer with its box (no store), then --points K HP vectors inside the box
// (its corners and random ones): the native answer at each must be the box's, bit for bit, and so must the JS AI's (--js; the views' HP set
// with mons.js withState, kept only when the repacked view differs from the original in its HP alone). Also: the store's reuse over the
// corpus in record order (aiScoreMovesBox / aiSwitchInBox with the store), the box widths.
function boxDiff(file) {
  const M = require(path.join(ENG, '..', 'tool/lib/mons')), JS = process.argv.includes('--js'), K = arg('points', 4), rnd = C.mulberry32(arg('seed', 7));
  const AIL = () => require(path.join(ENG, '..', 'tool/lib/ai'));
  const A = new Float64Array(P.VIEW_N), B = new Float64Array(P.VIEW_N), St = new Float64Array(P.STATE_N), O = new Float64Array(32), O2 = new Float64Array(32);
  const C6 = new Float64Array(6 * P.VIEW_N), F = new Float64Array(P.AFIELD_N), SO = new Float64Array(P.SWOPT_N), T6 = new Float64Array(6 * P.VIEW_N), TB = new Float64Array(P.VIEW_N);
  const S = {M: {rec: 0, native: 0, pts: 0, same: 0, bad: 0, js: 0, jsSame: 0, jsBad: 0, jsSkip: 0, point: 0, width: [0, 0]}, S: {rec: 0, native: 0, pts: 0, same: 0, bad: 0, js: 0, jsSame: 0, jsBad: 0, jsSkip: 0, point: 0, width: 0, srcs: 0}};
  let shown = 0; const lim = arg('limit', 0), every = arg('every', 1); let k = 0;
  const pickIn = (lo, hi, j) => (j === 0 ? lo : j === 1 ? hi : lo + Math.floor(rnd() * (hi - lo + 1)));
  const withHP = (v, h) => { if (v.curHP() === h) return v; const q = M.withState(v, {curHP: h}); q.meta = v.meta; return q; };
  const sameMasked = (a, b) => { for (let i = 0; i < a.length; i++) if (i % P.VIEW_N !== 30 && !Object.is(a[i], b[i])) return false; return true; };
  E.aiBoxClear();
  for (const rec of C.records(file)) {
    if (k++ % every) continue; if (lim && S.M.rec + S.S.rec >= lim) break;
    if (rec.t === 'M') { const X = S.M; X.rec++;
      const [ai, pl, st] = C.dec(rec.i, rec.dict);
      try { A.fill(0); B.fill(0); St.fill(0); P.packView(ai, A); P.packView(pl, B); P.packState(st, St); } catch (e) { if (!(e instanceof P.Refuse)) throw e; continue; }
      if (E.aiScoreMovesBox(A, B, St, O, 0) !== 0) continue; X.native++;
      const lo = [O[16], O[18]], hi = [O[17], O[19]]; if (lo[0] === hi[0] && lo[1] === hi[1]) X.point++; X.width[0] += hi[0] - lo[0] + 1; X.width[1] += hi[1] - lo[1] + 1;
      for (let j = 0; j < K; j++) { const ha = pickIn(lo[0], hi[0], j), hb = pickIn(lo[1], hi[1], j); const A2 = A.slice(), B2 = B.slice(); A2[30] = ha; B2[30] = hb; X.pts++;
        O2.fill(0); const rc = E.aiScoreMoves(A2, B2, St, O2); let ok = rc === 0; for (let i = 0; ok && i < 2 + 3 * O[0]; i++) if (!Object.is(O[i], O2[i])) ok = false;
        if (ok) X.same++; else { X.bad++; if (shown++ < 6) console.log('BOX MISMATCH (native)', ai.name, 'vs', pl.name, 'hp', ai.curHP(), pl.curHP(), 'box', lo, hi, 'at', ha, hb, '| box', JSON.stringify([...O.slice(0, 14)]), '| point', rc, JSON.stringify([...O2.slice(0, 14)])); }
        if (JS) { const a2 = withHP(ai, ha), p2 = withHP(pl, hb), A3 = new Float64Array(P.VIEW_N), B3 = new Float64Array(P.VIEW_N);
          try { P.packView(a2, A3); P.packView(p2, B3); } catch (e) { X.jsSkip++; continue; }
          if (!sameMasked(A3, A) || !sameMasked(B3, B) || A3[30] !== ha || B3[30] !== hb) { X.jsSkip++; continue; }
          X.js++; const js = C.fixed(() => AIL().scoreMoves(a2, p2, st)), labels = ai.moves.map(m => m.name);
          let jok = Object.keys(js.probs).length === O[0] && labels.every((l, i) => Object.is(js.probs[l], O[2 + 3 * i]) && js.detail[i] && js.detail[i].scoreRange[0] === O[3 + 3 * i] && js.detail[i].scoreRange[1] === O[4 + 3 * i]);
          if (jok) X.jsSame++; else { X.jsBad++; if (shown++ < 6) console.log('BOX MISMATCH (JS)', ai.name, 'vs', pl.name, 'box', lo, hi, 'at', ha, hb, '| box', JSON.stringify([...O.slice(0, 14)]), '| JS', JSON.stringify(js.probs), JSON.stringify(js.detail.map(d => d.scoreRange))); } } }
    } else if (rec.t === 'S') { const X = S.S; X.rec++;
      const [cands, pl, so] = C.dec(rec.i, rec.dict); const n = cands.length;
      try { C6.fill(0); B.fill(0); F.fill(0); SO.fill(0); cands.forEach((c, i) => P.packView(c, C6, i * P.VIEW_N)); P.packView(pl, B); P.packSwOpts(so, SO, F); } catch (e) { if (!(e instanceof P.Refuse)) throw e; continue; }
      if (E.aiSwitchInBox(C6, n, B, F, SO, O, 0) !== 0) continue; X.native++;
      const lo = [], hi = []; for (let s2 = 0; s2 <= n; s2++) { lo.push(O[8 + 2 * s2]); hi.push(O[9 + 2 * s2]); X.width += hi[s2] - lo[s2] + 1; X.srcs++; } if (lo.every((v, i) => v === hi[i])) X.point++;
      for (let j = 0; j < K; j++) { const h = lo.map((l, i) => pickIn(l, hi[i], j)); T6.set(C6); TB.set(B); for (let i = 0; i < n; i++) T6[i * P.VIEW_N + 30] = h[i]; TB[30] = h[n]; X.pts++;
        const rc = E.aiSwitchIn(T6, n, TB, F, SO, O2); let ok = rc === 0; for (let i = 0; ok && i < n; i++) if (!Object.is(O[i], O2[i])) ok = false;
        if (ok) X.same++; else { X.bad++; if (shown++ < 6) console.log('BOX MISMATCH (native switch)', cands.map(c => c.name).join('/'), 'vs', pl.name, 'box', lo, hi, 'at', h, '| box', JSON.stringify([...O.slice(0, n)]), '| point', rc, JSON.stringify([...O2.slice(0, n)])); }
        if (JS) { const c2 = cands.map((c, i) => withHP(c, h[i])), p2 = withHP(pl, h[n]); let skip = false;
          try { const T3 = new Float64Array(6 * P.VIEW_N), B3 = new Float64Array(P.VIEW_N); c2.forEach((c, i) => P.packView(c, T3, i * P.VIEW_N)); P.packView(p2, B3);
            if (!sameMasked(T3.subarray(0, n * P.VIEW_N), C6.subarray(0, n * P.VIEW_N)) || !sameMasked(B3, B)) skip = true; } catch (e) { skip = true; }
          if (skip) { X.jsSkip++; continue; }
          X.js++; const js = C.fixed(() => AIL().switchIn(c2, p2, so)); const jok = js.probsByIndex.length === n && js.probsByIndex.every((v, i) => Object.is(v, O[i]));
          if (jok) X.jsSame++; else { X.jsBad++; if (shown++ < 6) console.log('BOX MISMATCH (JS switch)', cands.map(c => c.name).join('/'), 'box', lo, hi, 'at', h, '| box', JSON.stringify([...O.slice(0, n)]), '| JS', JSON.stringify(js.probsByIndex)); } } } } }
  // the store's reuse over the corpus in record order
  E.aiBoxClear(); const R = {M: [0, 0], S: [0, 0]}; k = 0;
  for (const rec of C.records(file)) { if (k++ % every) continue;
    if (rec.t === 'M') { const [ai, pl, st] = C.dec(rec.i, rec.dict); try { A.fill(0); B.fill(0); St.fill(0); P.packView(ai, A); P.packView(pl, B); P.packState(st, St); } catch (e) { continue; } const rc = E.aiScoreMovesBox(A, B, St, O, 1); if (rc === 0 || rc === 3) { R.M[0]++; if (rc === 3) R.M[1]++; } }
    else if (rec.t === 'S') { const [cands, pl, so] = C.dec(rec.i, rec.dict); try { C6.fill(0); B.fill(0); F.fill(0); SO.fill(0); cands.forEach((c, i) => P.packView(c, C6, i * P.VIEW_N)); P.packView(pl, B); P.packSwOpts(so, SO, F); } catch (e) { continue; } const rc = E.aiSwitchInBox(C6, cands.length, B, F, SO, O, 1); if (rc === 0 || rc === 3) { R.S[0]++; if (rc === 3) R.S[1]++; } } }
  const m = S.M, w = S.S;
  console.log(`box M: ${m.native}/${m.rec} native, ${m.point} point boxes, mean width AI ${(m.width[0] / Math.max(1, m.native)).toFixed(1)} / player ${(m.width[1] / Math.max(1, m.native)).toFixed(1)} HP; ${m.pts} points in boxes: native same ${m.same}, MISMATCH ${m.bad}; JS same ${m.jsSame}, MISMATCH ${m.jsBad} (skipped ${m.jsSkip})`);
  console.log(`box S: ${w.native}/${w.rec} native, ${w.point} point boxes, mean width ${(w.width / Math.max(1, w.srcs)).toFixed(1)} HP; ${w.pts} points: native same ${w.same}, MISMATCH ${w.bad}; JS same ${w.jsSame}, MISMATCH ${w.jsBad} (skipped ${w.jsSkip})`);
  console.log(`store reuse in corpus order: M ${R.M[1]}/${R.M[0]} (${(100 * R.M[1] / Math.max(1, R.M[0])).toFixed(1)}%), S ${R.S[1]}/${R.S[0]} (${(100 * R.S[1] / Math.max(1, R.S[0])).toFixed(1)}%)`);
  return m.bad + m.jsBad + w.bad + w.jsBad;
}
// all: every differential of this file in its own process (calc, vdmg, score --live, switch --live) plus engine/js/aifuzz.js (calc, score,
// switch); with --stamp, engine/src/ai/PORTED_FROM is written when all of them pass (the native AI turns on again after a JS AI change)
function all(file) {
  const cp = require('child_process'), node = process.execPath, me = __filename, fz = path.join(__dirname, 'aifuzz.js'), ab = path.join(__dirname, 'aibattle.js'), n = String(arg('n', 5000));
  const steps = [[me, 'calc', file], [me, 'vdmg', file], [me, 'score', file, '--live'], [me, 'switch', file, '--live'], [me, 'box', file, '--points', '2', '--js', '--every', '3'],
    [fz, 'calc', '--n', String(4 * +n)], [fz, 'score', file, '--n', n, '--box', '2'], [fz, 'switch', file, '--n', n, '--box', '2'],
    [fz, 'dscore', file, '--n', String(Math.ceil(+n / 2)), '--box', '1'], [fz, 'dswitch', file, '--n', n, '--box', '1'],   // doubles; then the decisions from an engine battle
    [ab, '--seeds', '20', '--steps', '15'], [ab, '--seeds', '15', '--steps', '12', '--box', '1', {RNB_FIX_DOUBLES: '1'}], [ab, '--seeds', '15', '--steps', '12', '--box', '1', {RNB_FIX_DOUBLES: '1', RNB_FIX_SPLIT: '1', RNB_FIX_TAG: 'score'}],
    [ab, '--seeds', '15', '--steps', '16', '--box', '1', '--any', {RNB_FIX_DOUBLES: '1', RNB_FIX_SPLIT: '1', RNB_FIX_FOCUS: 'm:perishsong,m:hyperbeam,m:magnetrise'}]];   // (Perish Song's switch)
  let bad = 0;
  for (const st0 of steps) { const fx = typeof st0[st0.length - 1] === 'object' ? st0[st0.length - 1] : {}, st = st0.filter(x => typeof x === 'string'), env = st[0] === ab ? Object.assign({}, process.env, {RNB_FIX_RANDOM: '1', RNB_FIX_AIDEX: '1'}, fx) : process.env;
    const r = cp.spawnSync(node, st, {encoding: 'utf8', maxBuffer: 1e8, env}); const out = (r.stdout || '') + (r.stderr || '');
    console.log('== ' + path.basename(st[0]) + ' ' + st.slice(1).filter(x => x !== file).join(' ') + Object.entries(fx).map(([k, v]) => ` ${k}=${v}`).join('') + (r.status === 0 ? ': PASS' : ': FAIL')); console.log(out.trim().split('\n').slice(-4).join('\n'));
    if (r.status !== 0) bad++; }
  if (bad) { console.log(bad + ' differential(s) failed: PORTED_FROM not written'); return bad; }
  if (!process.argv.includes('--stamp')) return 0;
  // the stamps: PORTED_FROM, then a checker run with every native answer and every fast-packed view checked against the JS (the fast pack
  // forced on), then FASTPACK_FROM; a failing run puts the old PORTED_FROM back
  const stampF = path.join(ENG, 'src', 'ai', 'PORTED_FROM'), old = require('fs').existsSync(stampF) ? require('fs').readFileSync(stampF, 'utf8') : null;
  let r = cp.spawnSync(node, [path.join(__dirname, 'ainative.js'), '--stamp'], {encoding: 'utf8'}); console.log(r.stdout.trim());
  const os = require('os'), fs = require('fs'), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aiv-'));
  const env = Object.assign({}, process.env, {RNB_ENGINE: '1', RNB_ENGINE_AIVERIFY: '1', RNB_ENGINE_AIBOXVERIFY: '1', RNB_ENGINE_AIFAST: 'force', TMPDIR: tmp});
  r = cp.spawnSync(node, [path.join(ENG, '..', 'tool', 'checker', 'prove.js'), path.join(ENG, '..', 'tool', 'checker', 'plans', 'brawly.line'), '--json', '--eps', '1e-3', '--jobs', '4'], {encoding: 'utf8', env, maxBuffer: 1e8});
  fs.rmSync(tmp, {recursive: true, force: true});
  const ok = r.status === 0 && !/native AI/.test(r.stderr || '');
  console.log('== checker run (brawly.line, RNB_ENGINE_AIVERIFY=1 + AIBOXVERIFY=1, fast pack forced): ' + (ok ? 'PASS' : 'FAIL\n' + String(r.stderr || '').trim().split('\n').slice(-5).join('\n')));
  if (!ok) { if (old !== null) fs.writeFileSync(stampF, old); console.log('PORTED_FROM put back'); return 1; }
  r = cp.spawnSync(node, [path.join(__dirname, 'ainative.js'), '--stamp-fast'], {encoding: 'utf8'}); console.log(r.stdout.trim());
  return 0;
}
if (require.main === module) {
  const [cmd, file] = process.argv.slice(2);
  if (cmd === 'all') { process.exitCode = all(file) ? 1 : 0; return; }
  if (cmd === 'calc') process.exitCode = calcDiff(file) ? 1 : 0;
  else if (cmd === 'vdmg') process.exitCode = vdmgDiff(file) ? 1 : 0;
  else if (cmd === 'score') process.exitCode = scoreDiff(file) ? 1 : 0;
  else if (cmd === 'switch') process.exitCode = switchDiff(file) ? 1 : 0;
  else if (cmd === 'box') process.exitCode = boxDiff(file) ? 1 : 0;
  else { console.error('usage: aidiff.js calc|vdmg|score|switch <corpus> [--limit N] [--every K]'); process.exitCode = 2; }
}
