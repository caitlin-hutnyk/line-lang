// Trust blocks (docs/design/line_trust.md; user, 2026-12-01): "-> trust <name>" on a case means "trust me, this works". The checker does not play
// the inside. At the call it rolls the author's risk: our mon dies there and the fight ends (a trusted death, not followed past it); otherwise
// the block's ends: line is applied to the battle (the foe faints, our mon's HP / status / stages / item / PP / field as written) and the fight
// goes on from there: the AI's real send-in, then the plan's cases. Our HP after the block is one of up to 4 points spread over the ends: range
// (both ends included), each equally likely. No time passes (timers, the turn count and EXP are not moved). Used by snap.js drive() in both the
// exact checker (prove.js) and sampled mode (sample.js); dice = {chance(p, label) -> bool, die(n, label) -> 0..n-1}, the caller's dice.
'use strict';
const {id, nameKey} = require('./line');
const FX = {'electric terrain': 'electricterrain', 'grassy terrain': 'grassyterrain', 'misty terrain': 'mistyterrain', 'psychic terrain': 'psychicterrain'};
const WX = {sun: 1, rain: 1, sand: 1, hail: 1};
// our HP after the block: [lo, hi] clipped to the mon's max -> up to 4 points, both ends kept
function points(r, max) { if (r[0] === 'full') return [max]; const lo = Math.max(1, Math.min(r[0], max)), hi = Math.min(r[1], max); if (hi <= lo) return [lo];
  return [...new Set([0, 1, 2, 3].map(k => Math.round(lo + (hi - lo) * k / 3)))]; }
function apply(b, T, dice) {
  const me = b.p1.active[0], foe = b.p2.active[0]; if (!me || !foe) throw new Error(`trust ${T.name}: needs our mon and the foe on the field`);
  const E = T.ends, label = T.name;
  if (E.fainted !== 'foe' && id(E.fainted) !== id(foe.species.name) && id(E.fainted) !== id(foe.set.species) && nameKey(E.fainted) !== nameKey(foe.name) && id(E.fainted) !== id(String(foe.species.name).replace(/-.*/, '')))
    throw new Error(`trust ${T.name}: ends says ${E.fainted} faints, but ${foe.name} is in`);
  if (E.mon && E.mon !== 'me' && id(E.mon) !== id(me.species.name) && id(E.mon) !== id(me.set.species) && id(E.mon) !== id(String(me.species.name).replace(/-.*/, '')))
    throw new Error(`trust ${T.name}: ends sets ${E.mon}'s HP, but ${me.species.name} is in`);
  // the author's risk: our mon dies inside the block; the fight is not followed past it (the battle ends, a loss with that mon fainted)
  if (T.risk > 0 && dice.chance(T.risk, `trust ${label}: trusted death (risk ${+(T.risk * 100).toFixed(4)}%)`)) {
    b.add('-message', `trust ${label}: ${me.species.name} dies inside the trusted block`); me.faint(); b.faintMessages(false, false, false); if (!b.ended) b.win('p2'); return; }
  // the block ends as written
  b.add('-message', `trust ${label}: ${T.ends.fainted} fainted (trusted)`);
  if (E.hp) { const P = points(E.hp, me.maxhp), k = P.length > 1 ? dice.die(P.length, v => `trust ${label}: ${me.species.name} ${P[v]} HP`) : 0; me.hp = P[k]; }
  if (E.status !== undefined) { if (!E.status) me.cureStatus(true); else me.setStatus(E.status, null, null, true); }
  for (const [s, v] of Object.entries(E.boosts)) me.boosts[s] = v;
  if (E.noItem) me.setItem('');
  for (const [mv, n] of Object.entries(E.pp)) { const sl = me.moveSlots.find(x => x.id === mv); if (!sl) throw new Error(`trust ${T.name}: ${me.species.name} has no ${mv}`); sl.pp = Math.min(n, sl.maxpp); }
  for (const f of E.clear) { const y = /^(our|foe) (.+)$/.exec(f);
    if (y) (y[1] === 'our' ? b.p1 : b.p2).removeSideCondition(id(y[2]));
    else if (FX[f]) b.field.clearTerrain(); else if (WX[f]) b.field.clearWeather(); else if (f === 'trick room') b.field.removePseudoWeather('trickroom'); }
  foe.faint(); b.faintMessages(); if (b.ended) return;
  b.midTurn = true;   // the send-in happens inside this turn: no new turn's residuals (burn, Leftovers, weather) before it (PS turnLoop adds them when !midTurn)
  b.checkFainted(); b.makeRequest('switch'); }
module.exports = {apply, points};
