// Exact shortcut for Showdown's event dispatch (line checker speed, 2026-11-27).
// Battle.runEvent looks for handlers on every active mon, both sides, the field, the format and battle.onEvent registrations, building
// callback names like `onAlly${id}` for each. In checker runs ~99% of those lookups find nothing (Brawly fixture: 7.65M lookups, 1.4%
// with a handler; 'Type' alone 2.5M, from getTypes). Here each effect object gets the set of event ids it has any callback for, once;
// runEvent first asks every effect that findEventHandlers could visit (a superset: all actives + target + source, all side conditions,
// field, format, onEvent) whether it has a callback for this event. None: return exactly what runEvent returns with no handlers.
// Otherwise the unmodified runEvent runs. Results are identical; `--slow-events` (prove.js) leaves it out.
'use strict';
const PREF = ['onAlly', 'onAny', 'onFoe', 'onSource', 'on'];
function install(Battle, Pokemon) {
  const P = Battle.prototype;
  if (P.runEvent.__fastev) return;
  const re0 = P.runEvent, EV = new Map(), ON = new Map();
  // event ids an effect has a callback for (any prefix: a superset of what findEventHandlers asks it)
  function evs(eff) {
    let s = EV.get(eff); if (s !== undefined) return s; s = new Set();
    const seen = new Set();
    for (let o = eff; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) for (const k of Object.getOwnPropertyNames(o)) {
      if (seen.has(k) || k.length < 3 || k.charCodeAt(0) !== 111 || k.charCodeAt(1) !== 110) continue; seen.add(k);   // 'on...'
      if (eff[k] === undefined) continue;
      for (const p of PREF) if (k.startsWith(p) && k.length > p.length) s.add(k.slice(p.length)); }
    // getCallback: an ability or item (or an innate 'ability:' / 'item:' status) answers onSwitchIn with its onStart
    if (eff.onStart !== undefined && eff.onAnySwitchIn === undefined && (eff.effectType === 'Ability' || eff.effectType === 'Item' ||
      (eff.effectType === 'Status' && typeof eff.id === 'string' && /^(ability|item):/.test(eff.id)))) s.add('SwitchIn');
    EV.set(eff, s); return s; }
  // id -> event set, per dex and kind: the same lookups as getStatus / getAbility / getItem and findPokemonEventHandlers' getByID, cached by id
  const KC = new Map(), kc = dex => { let k = KC.get(dex); if (k === undefined) KC.set(dex, k = {c: new Map(), a: new Map(), i: new Map(), dex}); return k; };
  const cev = (k, id) => { let s = k.c.get(id); if (s === undefined) k.c.set(id, s = evs(k.dex.conditions.getByID(id))); return s; };
  const aev = (k, id) => { let s = k.a.get(id); if (s === undefined) k.a.set(id, s = evs(k.dex.abilities.getByID(id))); return s; };
  const iev = (k, id) => { let s = k.i.get(id); if (s === undefined) k.i.set(id, s = evs(k.dex.items.getByID(id))); return s; };
  const PP = Pokemon.prototype, plain = p => p.getStatus === gS && p.getAbility === gA && p.getItem === gI, gS = PP.getStatus, gA = PP.getAbility, gI = PP.getItem;
  const PLAIN = /dex\.conditions\.getByID\(this\.status\)/.test(gS) && /dex\.abilities\.getByID\(this\.ability\)/.test(gA) && /dex\.items\.getByID\(this\.item\)/.test(gI);
  function mon(k, p, E) {
    if (PLAIN && plain(p)) { if (cev(k, p.status).has(E) || aev(k, p.ability).has(E) || iev(k, p.item).has(E)) return true; }
    else if (evs(p.getStatus()).has(E) || evs(p.getAbility()).has(E) || evs(p.getItem()).has(E)) return true;
    for (const id in p.volatiles) if (cev(k, id).has(E)) return true;
    if (evs(p.baseSpecies).has(E)) return true;
    const sc = p.side && p.side.slotConditions && p.side.slotConditions[p.position];
    for (const id in sc) if (cev(k, id).has(E)) return true;
    return false; }
  let lastF = null, lastFS = null;
  function listens(b, target, E, source) {
    if (b.events) { let on = ON.get(E); if (on === undefined) ON.set(E, on = 'on' + E); if (b.events[on] !== undefined) return true; }
    if (b.format !== lastF) { lastF = b.format; lastFS = evs(lastF); } if (lastFS.has(E)) return true;
    const f = b.field;
    if (!f || !b.sides) return true;   // a battle still being built: no shortcut
    const k = kc(b.dex);
    for (const id in f.pseudoWeather) if (cev(k, id).has(E)) return true;
    if (cev(k, f.weather).has(E) || cev(k, f.terrain).has(E)) return true;   // field.getWeather / getTerrain = conditions.getByID(id)
    for (const s of b.sides) { if (!s) return true; for (const id in s.sideConditions) if (cev(k, id).has(E)) return true;
      for (const p of s.active) if (p && mon(k, p, E)) return true; }
    if (Array.isArray(target)) { for (const t of target) if (t instanceof Pokemon && !t.isActive && mon(k, t, E)) return true; }
    else if (target instanceof Pokemon && !target.isActive && mon(k, target, E)) return true;
    if (source && !source.isActive && mon(k, source, E)) return true;
    return false; }
  P.runEvent = function (eventid, target, source, sourceEffect, relayVar, onEffect, fastExit) {
    if (onEffect || this.eventDepth >= 8) return re0.call(this, eventid, target, source, sourceEffect, relayVar, onEffect, fastExit);
    const t = target || this;
    if (listens(this, t, eventid, source instanceof Pokemon ? source : null)) return re0.call(this, eventid, target, source, sourceEffect, relayVar, onEffect, fastExit);
    // runEvent with an empty handler list: relayVar (true if none), whole numbers through modify(x, 1), an array target gets per-target values
    if (relayVar === undefined || relayVar === null) relayVar = true;
    if (Array.isArray(t)) { if (Array.isArray(relayVar)) return relayVar; const out = []; for (let i = 0; i < t.length; i++) out[i] = true; return out; }
    if (typeof relayVar === 'number' && relayVar === Math.abs(Math.floor(relayVar))) return this.modify(relayVar, 1);
    return relayVar; };
  P.runEvent.__fastev = true;
}
module.exports = {install};
