// The native AI's input views packed straight from the battle's mons (Showdown or the engine's facade), without building the calc objects
// (tool/sim/sim.js toCalc: a calc Pokemon and its Moves per view) and packing them (engine/js/aipack.js packView).
// A view = toCalc(p, side) + what the builder adds (sim.js aiMoveChoice aiCalc: the retaliate flag, the usable moves, moved-first; aiSwitchChoice
// getCalcs: the party slot and the retaliate flag). toCalc reads two kinds of fields of the mon:
//   static (they decide every packed field but the ones below): species, item, ability (and whether it is running: abilityLive), level, gender, nature, IVs, move slots (+ Hidden
//     Power type), current and species types; the template of a static state = the real toCalc view, packed once (aipack.packView);
//   dynamic (copied into the template): boosts, HP, status, toxic counter, Focus Energy, and the builder's meta (retaliate, moved-first, slot) and
//     usable moves.
// A template's dynamic slots are NaN until written, and the first fast pack of each template and view kind is compared with the real view
// packed (all VIEW_N values, bit for bit): a template that does not match is never used (the real view is). RNB_ENGINE_AIVERIFY=1 compares
// every one (and throws on a difference).
// Any exception or unexpected value: not fast (the caller builds and packs the real view).
'use strict';
const path = require('path');
const P = require('./aipack');
const SIM = path.join(__dirname, '..', '..', 'tool', 'sim');
let S = null, R = null;
const mods = () => { if (!S) { S = require(path.join(SIM, 'sim')); R = require(path.join(SIM, 'rnbmod')); } };
const VERIFY = process.env.RNB_ENGINE_AIVERIFY === '1';
const N = P.VIEW_N, BOOSTS = ['atk', 'def', 'spa', 'spd', 'spe'];
// the packed fields toCalc + the builders change from state to state (aipack.js packMon / packView offsets)
const DYN = [23, 24, 25, 26, 27, 30, 31, 32, 82, 86, 87, 88, 70, 71, 72, 73, 74, 75, 76, 77, 78];
const KIND_ACTIVE = 1, KIND_PLAYER = 2, KIND_CAND = 3;   // aiCalc (the AI's active mon), toCalc(foe, 'player'), getCalcs (a switch-in candidate)
const MF = {you: 1, ai: 2, none: 3};
const STAT = {fast: 0, real: 0, tplNew: 0, tplNone: 0, tplBad: 0, checked: 0};
const TPL = new Map();
const tmp = new Float64Array(N);
function viewKey(p, side) {
  const set = p.set || {}, iv = set.ivs, ty = p.getTypes(true), st = p.species.types;
  let k = side + '\u0001' + p.species.name + '\u0001' + (p.item ? p.getItem().name : '') + '\u0001' + p.getAbility().name + (S.abilityLive(p) ? '+' : '') + '\u0001' + p.level + '\u0001' + p.gender + '\u0001' + set.nature + '\u0001' +
    (iv ? iv.hp + ',' + iv.atk + ',' + iv.def + ',' + iv.spa + ',' + iv.spd + ',' + iv.spe : 'u') + '\u0001' + ty.join('/') + '|' + st.join('/');
  for (const s of p.moveSlots) k += '\u0001' + s.id + '/' + s.move + (s.id === 'hiddenpower' ? '/' + p.hpType : '');
  return k;
}
// the template of a static state: toCalc's view packed, the dynamic slots NaN; its moves (name, id, category) in toCalc's order
function makeTpl(p, side) {
  const q = S.toCalc(p, side);
  if (/-Mega|-Primal/.test(q.name)) return null;   // aiCalc's first-turn base-form view (withState): not a template state
  const arr = new Float64Array(N); P.packView(q, arr);
  const n = arr[70], moves = []; for (let i = 0; i < n; i++) moves.push({name: q.moves[i].name, id: arr[71 + 2 * i], cat: arr[72 + 2 * i]});
  for (const i of DYN) arr[i] = NaN;
  return {arr, moves, checked: 0};   // checked: a bit per view kind (each kind's patch is checked on its first use)
}
const num = v => typeof v === 'number' && Number.isFinite(v);
// the template + this state's dynamic fields into out[o..o+N); false = an unexpected value (not fast)
function patch(t, p, kind, src, out, o, names) {
  out.set(t.arr, o);
  const b = p.boosts; for (let i = 0; i < 5; i++) { const v = b[BOOSTS[i]]; if (v === undefined) out[o + 23 + i] = 0; else if (num(v)) out[o + 23 + i] = v; else return false; }
  if (!num(p.hp)) return false; out[o + 30] = p.hp;
  const s = P.STATUS[p.status || '']; if (s === undefined) return false; out[o + 31] = s;
  const tx = (p.statusState && p.statusState.stage) || 0; if (!num(tx)) return false; out[o + 32] = tx;
  out[o + 82] = p.volatiles && p.volatiles.focusenergy ? 1 : 0;
  // the builder's meta: retaliate flag (aiCalc, getCalcs; -1 = unset), moved-first (aiCalc, only when truthy), party slot (getCalcs; -1 = unset)
  out[o + 86] = kind === KIND_PLAYER ? -1 : S.retaliateTimer1(src.battle, src.battle.p2) ? 1 : 0;
  if (kind === KIND_ACTIVE) { const mf = R.movedFirstLast(src.battle); if (!mf) out[o + 87] = 0; else if (MF[mf]) out[o + 87] = MF[mf]; else return false; } else out[o + 87] = 0;
  if (kind === KIND_CAND) { if (!num(src.slot)) return false; out[o + 88] = src.slot; } else out[o + 88] = -1;
  // aiCalc scores the usable moves only (PP left, not disabled) when some but not all are
  let list = t.moves;
  if (kind === KIND_ACTIVE) { const rm = src.req.moves, u = t.moves.filter(m => rm.some(r => S.sameMove(r, m.name) && !r.disabled)); if (u.length && u.length < t.moves.length) list = u; }
  out[o + 70] = list.length;
  for (let i = 0; i < 4; i++) { const m = list[i]; out[o + 71 + 2 * i] = m ? m.id : 0; out[o + 72 + 2 * i] = m ? m.cat : 0; }
  if (names) for (let i = 0; i < list.length; i++) names.push(list[i].name);
  return true;
}
// view(p, side, kind, src, out, o, real, names): pack mon p's view into out at o; true = packed from the mon (names = its move names),
// false = not fast (the caller packs real()). real: the builder of the same view (the checks).
function view(p, side, kind, src, out, o, real, names) {
  if (!p) return false;
  mods();
  let t;
  try {
    const k = viewKey(p, side); t = TPL.get(k);
    if (t === undefined) {
      if (TPL.size > 20000) TPL.clear();
      try { t = makeTpl(p, side); } catch (e) { if (!(e instanceof P.Refuse)) throw e; t = null; }
      TPL.set(k, t); if (t) STAT.tplNew++; else STAT.tplNone++;
    }
    if (!t) { STAT.real++; return false; }
    const n0 = names ? names.length : 0;
    if (!patch(t, p, kind, src, out, o, names)) { if (names) names.length = n0; STAT.real++; return false; }
    if (!(t.checked & (1 << kind)) || VERIFY) {
      tmp.fill(0); P.packView(real(), tmp); STAT.checked++;
      for (let i = 0; i < N; i++) if (!Object.is(tmp[i], out[o + i])) {
        if (VERIFY) throw new Error(`native AI fast pack: ${p.species.name} (${side}) differs from its view at [${i}]: ${out[o + i]} vs ${tmp[i]}`);
        TPL.set(k, null); STAT.tplBad++; if (names) names.length = n0; STAT.real++; return false;
      }
      t.checked |= 1 << kind;
    }
  } catch (e) { if (VERIFY && !(e instanceof P.Refuse)) throw e; STAT.real++; return false; }
  STAT.fast++;
  return true;
}
module.exports = {view, STAT, KIND_ACTIVE, KIND_PLAYER, KIND_CAND, viewKey, _tpl: TPL};
