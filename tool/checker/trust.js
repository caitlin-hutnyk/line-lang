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
const isMon = (n, p) => id(n) === id(p.species.name) || id(n) === id(p.set.species) || nameKey(n) === nameKey(p.name) || id(n) === id(String(p.species.name).replace(/-.*/, ''));
function apply(b, T, dice) {
  const up = s => s.active.filter(p => p && p.hp > 0 && !p.fainted), mes = up(b.p1), foes = up(b.p2); if (!mes.length || !foes.length) throw new Error(`trust ${T.name}: needs our mon and the foe on the field`);
  const E = T.ends, label = T.name, in_ = L => L.map(p => p.species.name).join(' + ');
  const gone = E.faints.map(n => { const p = n === 'foe' ? foes[0] : foes.find(q => isMon(n, q)); if (!p) throw new Error(`trust ${T.name}: ends says ${n} faints, but ${foes.map(q => q.name).join(' + ')} ${foes.length > 1 ? 'are' : 'is'} in`); return p; });
  const sets = E.mons.map(m => { const pm = Object.keys(m.pp), p = m.n === 'me' ? mes[0] : m.n ? mes.find(q => isMon(m.n, q)) : mes.find(q => pm.every(k => q.moveSlots.some(x => x.id === k))) || mes[0]; if (!p) throw new Error(`trust ${T.name}: ends sets ${m.n}'s HP, but ${in_(mes)} ${mes.length > 1 ? 'are' : 'is'} in`); return [m, p]; });
  // the author's risk: our mon dies inside the block; the fight is not followed past it (the battle ends, a loss with that mon fainted). Doubles: the first mon ends: names
  if (T.risk > 0 && dice.chance(T.risk, `trust ${label}: trusted death (risk ${+(T.risk * 100).toFixed(4)}%)`)) { const me = sets.length ? sets[0][1] : mes[0];
    b.add('-message', `trust ${label}: ${me.species.name} dies inside the trusted block`); me.faint(); b.faintMessages(false, false, false); if (!b.ended) b.win('p2'); return; }
  // the block ends as written
  b.add('-message', `trust ${label}: ${E.faints.join(' and ')} fainted (trusted)`);
  for (const [m, me] of sets) {
    if (m.hp) { const P = points(m.hp, me.maxhp), k = P.length > 1 ? dice.die(P.length, v => `trust ${label}: ${me.species.name} ${P[v]} HP`) : 0; me.hp = P[k]; }
    if (m.status !== undefined) { if (!m.status) me.cureStatus(true); else me.setStatus(m.status, null, null, true); }
    for (const [s, v] of Object.entries(m.boosts)) me.boosts[s] = v;
    if (m.noItem) me.setItem('');
    for (const [mv, n] of Object.entries(m.pp)) { const sl = me.moveSlots.find(x => x.id === mv); if (!sl) throw new Error(`trust ${T.name}: ${me.species.name} has no ${mv}`); sl.pp = Math.min(n, sl.maxpp); } }
  for (const f of E.clear) { const y = /^(our|foe) (.+)$/.exec(f);
    if (y) (y[1] === 'our' ? b.p1 : b.p2).removeSideCondition(id(y[2]));
    else if (FX[f]) b.field.clearTerrain(); else if (WX[f]) b.field.clearWeather(); else if (f === 'trick room') b.field.removePseudoWeather('trickroom'); }
  for (const p of gone) p.faint(); b.faintMessages(); if (b.ended) return;
  b.midTurn = true;   // the send-in happens inside this turn: no new turn's residuals (burn, Leftovers, weather) before it (PS turnLoop adds them when !midTurn)
  b.checkFainted(); for (const s of b.sides) if (!b.canSwitch(s)) for (const p of s.active) if (p) p.switchFlag = false;   // a slot nobody is left for stays empty (doubles)
  if (b.sides.some(s => s.active.some(p => p && p.switchFlag))) { b.makeRequest('switch'); return; }
  b.endTurn(); b.midTurn = false; b.queue.clear(); }
module.exports = {apply, points, isMon};
