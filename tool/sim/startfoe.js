'use strict';
// --start-foe / --foe-active for step1/step2 (v2 shakedown 2026-11-08: steer and emergency lines could not be play-tested from a live board, Cindy T23).
// Resumes the AI side mid-fight, applied right after the battle starts (before turn 1's choices):
//   --start-foe "Species=HP[:status][:atk-1/spe+2][@Item|@none][#Move:used/Move:used], ..."
//       HP 0 = fainted (bench only); status par/brn/psn/tox/slp/frz; boosts as stat+n joined by '/';
//       @none = held item gone (eaten berry, knocked off), @Item = holds that instead; #Move:n = n PP used of that move.
//   --foe-active "Species[,Species]"  the AI mon(s) on the field now (singles: one; doubles: slot 1, slot 2). They are swapped into place
//       WITHOUT a switch-in (no Intimidate / weather / hazards), counted as in for a turn already (Fake Out fails, and the AI knows it is not its first turn).
// Caveat: the battle's real lead had its switch-in effects at battle start (Intimidate on our lead, Drizzle...). After a swap the
// boosts of every active mon are reset to 0 (set ours with --start "Mon=hp::atk=-1" and theirs here); weather/terrain from the old lead stay:
// say so in the run notes if it matters.
// BUG-498/500: "!flag" suffixes after the PP list: "!destinybond" (a live volatile, any PS volatile id) and "!last=Move" (the mon's last move used).
//   e.g. Wobbuffet=162:brn:spe-2@none#Destiny Bond:1!destinybond!last=Destiny Bond
function parseFlags(str) {
  const out = { volatiles: [], last: null };
  for (const f of String(str).split('!').map(x => x.trim()).filter(Boolean)) { const m = /^lasts*=s*(.+)$/i.exec(f); if (m) out.last = m[1].trim(); else out.volatiles.push(f); }
  return out;
}
// BUG-500/498: set a mon's last move used and live volatiles (shared with the our-side --start parser)
const SRC_VOLATILES = new Set(['attract', 'leechseed', 'partiallytrapped', 'infestation', 'bind', 'wrap', 'firespin', 'whirlpool', 'sandtomb', 'clamp', 'magmastorm', 'snaptrap', 'thundercage', 'octolock', 'telekinesis', 'taunt', 'encore', 'torment', 'yawn', 'curse', 'nightmare', 'mustrecharge', 'disable']);
function applyFlags(battle, pk, flags, log, who) {
  if (!flags) return;
  if (flags.last) { const mv = battle.dex.moves.get(flags.last); if (!mv.exists) throw new Error(`${who}: unknown last move ${flags.last}`); pk.lastMove = mv; pk.lastMoveUsed = mv; }
  for (const v of flags.volatiles) { const id = norm(v); if (!battle.dex.conditions.get(id).exists) throw new Error(`${who}: unknown volatile ${v}`);
    // BUG-785: attract / leech seed / partial trap etc. need a source: the opposing active mon (R&B Attract ignores gender)
    const foe = (pk.side && pk.side.foe && pk.side.foe.active || []).find(a => a && !a.fainted && a !== pk) || null;
    pk.addVolatile(id, SRC_VOLATILES.has(id) ? foe : null); if (!pk.volatiles[id]) log.push(`WARNING ${who}: volatile ${v} not applied`); }
}
function parse(str) {
  const out = [];
  for (const raw of String(str || '').split(',').map(s => s.trim()).filter(Boolean)) {
    const m = /^([^=]+)=(\d+)(?::([a-z0-9]*))?(?::([a-z]{3}[+-]\d(?:\/[a-z]{3}[+-]\d)*))?(?:@([^#!]+))?(?:#([^!]+))?((?:!.+)?)$/i.exec(raw);
    if (!m) throw new Error(`bad --start-foe entry "${raw}" (Species=HP[:status][:atk-1/spe+2][@Item|@none][#Move:used/...])`);
    out.push({ name: m[1].trim(), hp: +m[2], status: m[3] || '', boosts: (m[4] || '').split('/').filter(Boolean).map(b => [b.slice(0, 3).toLowerCase(), +b.slice(3)]),
      item: m[5] != null ? m[5].trim() : null, pp: (m[6] || '').split('/').filter(Boolean).map(x => { const k = x.lastIndexOf(':'); if (k < 0) throw new Error(`bad PP "${x}" (Move:used)`); return [x.slice(0, k).trim(), +x.slice(k + 1)]; }), flags: parseFlags(m[7] || '') });
  }
  return out;
}
const norm = s => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
function apply(battle, entries, active, isT1) {   // isT1(pk): two-trainer doubles, true for AI slot 1's trainer
  const side = battle.p2, log = [];
  const baseName = n => String(n).replace(/-(Mega(-[XY])?|Primal|Gmax|Ultra|Eternamax)$/i, '');   // BUG-501: a battle form's name maps to the party species
  // the species name first: Showdown names Weezing-Galar "Weezing" too, and with both in one party "Weezing" means the plain one
  const find0 = n => side.pokemon.find(x => norm(x.species.name) === norm(n)) || side.pokemon.find(x => norm(x.set.species) === norm(n)) || side.pokemon.find(x => norm(x.name) === norm(n));
  const find = n => find0(n) || find0(baseName(n));
  // 1) put the named mons on the field (no switch-in events)
  const want = String(active || '').split(',').map(s => s.trim()).filter(Boolean);
  if (want.length) {
    if (want.length > side.active.length) throw new Error(`--foe-active names ${want.length} mons, the field has ${side.active.length} AI slot(s)`);
    want.forEach((n, pos) => {
      const pk = find(n); if (!pk) throw new Error(`--foe-active: no ${n} in the AI party (${side.pokemon.map(p => p.species.name).join(', ')})`);
      if (isT1) pos = isT1(pk) ? 0 : 1;   // two-trainer double: a mon can only stand in its own trainer's slot
      const old = side.active[pos]; if (old === pk) return;
      const oldPos = pk.position;
      side.pokemon[pos] = pk; side.pokemon[oldPos] = old; pk.position = pos; old.position = oldPos;
      side.active[pos] = pk; pk.isActive = true; pk.isStarted = true; old.isActive = false; old.isStarted = false; old.clearVolatile();
      // BUG-548: the swap skips the switch-in events, so Unnerve's onStart never set effectState.unnerved and the foe's Unnerve did not stop our berries
      { const st = pk.abilityState || pk.abilityData; if (st && /^(unnerve|asoneglastrier|asonespectrier)$/.test(pk.ability)) st.unnerved = true; }
      log.push(`foe on field: ${pk.species.name} (in place of ${old.species.name}, no switch-in effects)`);
    });
    for (const s of battle.sides) for (const a of s.active) if (a) for (const b in a.boosts) a.boosts[b] = 0;   // the old lead's Intimidate etc. undone
    for (const a of side.active) if (a) { a.activeTurns = 2; a.activeMoveActions = 1; }   // 2: the AI model reads activeTurns <= 1 as its first turn (Fake Out)
  }
  // a trainer with no live mon left (two-trainer double) leaves its slot EMPTY: its fainted mon stays in the slot, nobody refills it
  const deadSet = new Set(entries.filter(x => x.hp === 0).map(x => find(x.name)).filter(Boolean));
  const liveOwn = pk => side.pokemon.some(o => o !== pk && !deadSet.has(o) && !o.fainted && isT1(o) === isT1(pk));
  // 2) per-mon state
  for (const e of entries) {
    const pk = find(e.name); if (!pk) throw new Error(`--start-foe: no ${e.name} in the AI party (${side.pokemon.map(p => p.species.name).join(', ')})`);
    if (e.hp === 0) {
      if (pk.isActive && !(isT1 && !liveOwn(pk))) throw new Error(`--start-foe: ${e.name} is on the field; a fainted mon can only be on the bench unless its trainer has no live mon left (name the live one with --foe-active)`);
      if (!pk.fainted) { pk.hp = 0; pk.fainted = true; pk.status = ''; side.pokemonLeft--; } log.push(`foe ${pk.species.name}: fainted`); continue;
    }
    pk.sethp(Math.min(e.hp, pk.maxhp));
    for (const [b0, v] of e.boosts) { const b = { acc: 'accuracy', eva: 'evasion' }[b0] || b0; if (!(b in pk.boosts)) throw new Error(`--start-foe: bad stat ${b0}`); pk.boosts[b] = v; }   // BUG-419: acc+1 / eva-1
    if (e.item != null) { const id = norm(e.item) === 'none' ? '' : norm(e.item);   // direct: PS setItem() refuses bench mons
      if (id && !battle.dex.items.get(id).exists) throw new Error(`--start-foe: unknown item ${e.item}`);
      pk.item = id; pk.itemState = battle.initEffectState({ id, target: pk }); }
    if (e.status) { const sn = /^slp([1-3])$/i.exec(e.status); pk.setStatus(sn ? 'slp' : e.status); if (sn && pk.status === 'slp' && pk.statusState) pk.statusState.time = pk.statusState.startTime = pk.statusState.__fixedCounter = +sn[1]; }   // BUG-889: slpN = status1&7 counter, N-1 missed actions   // after the item: a held Lum would cure it at once
    for (const [mv, used] of e.pp) { const sl = pk.moveSlots.find(s => norm(s.move) === norm(mv) || norm(s.id) === norm(mv));
      if (!sl) throw new Error(`--start-foe: ${pk.species.name} has no ${mv} (${pk.moveSlots.map(s => s.move).join(', ')})`); sl.pp = Math.max(0, sl.maxpp - used); }
    applyFlags(battle, pk, e.flags, log, `--start-foe ${pk.species.name}`);
    log.push(`foe ${pk.species.name}: ${pk.hp}/${pk.maxhp}${pk.status ? ' ' + pk.status + (pk.status === 'slp' && pk.statusState && pk.statusState.__fixedCounter ? pk.statusState.time : '') : ''}${e.boosts.length ? ' ' + e.boosts.map(([b, v]) => require('./statnames').board(b) + (v > 0 ? '+' : '') + v).join(' ') : ''}${e.item != null ? ' @' + (pk.item || 'none') : ''}${e.flags && e.flags.last ? ' last=' + e.flags.last : ''}${e.flags && e.flags.volatiles.length ? ' !' + e.flags.volatiles.join('!') : ''}${e.pp.length ? ' PP ' + pk.moveSlots.map(s => `${s.move} ${s.pp}/${s.maxpp}`).join(', ') : ''}`);
  }
  if (want.length || isT1) battle.makeRequest('move');   // the turn-1 request was built for the old lead
  return log;
}
// step1/step2: read the two flags into line.startFoe
function fromArgs(arg, line) {
  const e = parse(arg('start-foe', '')), a = arg('foe-active', '');
  if (e.length || a) line.startFoe = { entries: e, active: a };
}
module.exports = { parse, apply, fromArgs, applyFlags, parseFlags, norm };
