// DOUBLES Monte Carlo battle runner: Showdown gen8 doubles (R&B-patched: rnbmod.js + rnbmod2.js doubles bugs) with the
// AI side driven by lib/ai.js scoreMovesDoubles (one sampled decision per AI mon per turn) and the doubles post-KO switch-in
// logic, and the player side driven by a line policy returning per-slot actions.
// Separate from sim.js on purpose: the singles path is untouched (sim.js is only required for trainerSets/playerSets/trace).
//
// Slot conventions (FAQ "Double Battles" + bug list): AI slot 1 = p2a = party lead #0 = the AI's RIGHT slot from your view;
// AI slot 2 = p2b. Your slot 1 = p1a (left), slot 2 = p1b. Post-KO switch-in: AI slot i looks at YOUR slot i
// (Post-KO_Switch-in_AI.tsv "Double Battles"). True double ("And"): shared party, leads #0/#1. Two-trainer double ("&"):
// leads #0 and #split, each slot only sends in its own trainer's mons.
// Decision order: AI slot 1 decides first (sees its partner's LAST move for the Helping Hand/Follow Me rule), AI slot 2 second
// (sees slot 1's choice THIS turn) -- pokeemerald-expansion GetAllyChosenMove (inferred).
'use strict';
const {Battle} = require('@pkmn/sim');
const S = require('./sim');            // applies rnbmod (singles R&B changes are global data patches shared by both)
const R2 = require('./rnbmod2');
const D = require('../lib/data');
const AI = require('../lib/ai');
const MONS = require('../lib/mons');
const {calc, gen, toID} = D;
// Showdown's move request can name a move 'Return 102' / 'Hidden Power Fire 60': match on the id with the trailing power stripped
const sameMove = (m, name) => { const a = toID(m.move), b = toID(name); return a === b || m.id === b || a.replace(/\d+$/, '') === b; };

const EV0 = {hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0};

// ---------- sim state -> calc Pokemon ----------
function toCalc(p, side) {
  const species = p.species.name === 'Greninja-Bond' ? 'Greninja' : p.species.name === 'Aegislash' ? 'Aegislash-Shield' : p.species.name;   // calc names Shield form 'Aegislash-Shield' (2026-10-12)   // calc has no Greninja-Bond
  const item = p.item ? p.getItem().name : '';
  const ability = p.getAbility().name;
  const moves = p.moveSlots.map(s => new calc.Move(gen, s.id === 'hiddenpower' ? 'Hidden Power ' + p.hpType : s.move, {ability, item, species}));
  const b = p.boosts;
  const q = new calc.Pokemon(gen, species, {
    level: p.level, ability, abilityOn: S.abilityLive(p), item, nature: p.set.nature, ivs: p.set.ivs, evs: EV0, gender: p.gender,
    boosts: {atk: b.atk, def: b.def, spa: b.spa, spd: b.spd, spe: b.spe},
    status: p.status || '', toxicCounter: p.statusState && p.statusState.stage || 0, moves,
    // e2e E-03: the battler's CURRENT types (Protean/Libero, Soak, Burn Up, Reflect Type, Forest's Curse...): gBattleMons types in the ROM
    ...(S.curTypesOverride(p)),
  });
  S.applyCurTypes(q, p);
  q.originalCurHP = p.hp;
  q.meta = {side, realBoosts: true, handle: p.set.handle || species, focusEnergy: !!(p.volatiles && p.volatiles.focusenergy), gender: p.gender || 'N'};   // gender: e2e E-01
  return q;
}
const alive = p => !!(p && !p.fainted && p.hp > 0);
function fieldOf(battle) {
  const sideF = s => {
    const c = s.sideConditions;
    return {sr: !!c.stealthrock, spikes: c.spikes ? c.spikes.layers : 0, toxicSpikes: c.toxicspikes ? c.toxicspikes.layers : 0, stickyWeb: !!c.stickyweb, reflect: !!c.reflect, lightScreen: !!c.lightscreen,
      auroraVeil: !!c.auroraveil, tailwind: !!c.tailwind};
  };
  const w = battle.field.weather, t = battle.field.terrain;
  const W = {raindance: 'Rain', sunnyday: 'Sun', sandstorm: 'Sand', hail: 'Hail', primordialsea: 'Heavy Rain', desolateland: 'Harsh Sunshine'};
  const T = {electricterrain: 'Electric', grassyterrain: 'Grassy', psychicterrain: 'Psychic', mistyterrain: 'Misty'};
  return {gameType: 'Doubles', weather: W[w], terrain: T[t], trickRoom: !!battle.field.pseudoWeather.trickroom,
    player: sideF(battle.p1), ai: sideF(battle.p2)};
}
function pick(probs) {
  global.__rnbPick = true; let r; try { r = Math.random(); } finally { global.__rnbPick = false; } let last = null;   // the line checker's dice tell this draw from the AI's coins by the flag
  for (const [k, v] of Object.entries(probs)) { last = k; r -= v; if (r <= 0) return k; }
  return last;
}

// ---------- AI move decisions (both slots) ----------
function aiMoveChoices(battle, mem, line) {
  const p1 = battle.p1, p2 = battle.p2;
  const req = p2.activeRequest;
  const chosen = [null, null];
  const out = [];
  const psUsed = [];   // Perish Song switch targets taken this request
  for (const p of p2.active) if (alive(p)) require('./rnbmod').romAiProbe(battle, p);   // ROM AI scoring side effect (toxic counter, rnbmod C08)
  for (let i = 0; i < 2; i++) {
    const me = p2.active[i];
    if (!alive(me) || !req.active[i]) { out.push('pass'); continue; }
    const partnerP = p2.active[1 - i];
    const pAlive = alive(partnerP);
    const dbl = {stress: !!line.stress, pairwise: !!line.pairwise, aiSlot: i};   // aiSlot: ROM battler 1 (i=0) / 3 (i=1) for the spread-count formula
    if (pAlive) {
      if (i === 0) { dbl.partnerMove = partnerP.lastMove ? partnerP.lastMove.name : undefined; dbl.partnerMoveIsThisTurn = false; }
      else { dbl.partnerMove = chosen[0] || undefined; dbl.partnerMoveIsThisTurn = true; }
    } else if (mem.lastPartner[1 - i]) dbl.partnerDead = {types: mem.lastPartner[1 - i]};
    const targets = [0, 1].map(j => (alive(p1.active[j]) ? toCalc(p1.active[j], 'player') : null));
    const perTarget = [0, 1].map(j => { const t = p1.active[j]; return t ? Object.assign({playerVolatiles: Object.keys(t.volatiles), playerLastMove: t.lastMove ? t.lastMove.name : undefined, playerRevealed: t.moveSlots.filter(sl => sl.used).map(sl => sl.move)}, S.romAiPlayerState(t)) : {}; });   // + e2e E-01
    let aiC = toCalc(me, 'ai'); aiC.meta.retaliateBoost = require('./sim').retaliateTimer1(battle, p2);
    const fT = fieldOf(battle);
    // R&B: on its first turn a mega chooses its move as the BASE form, and Drought/Drizzle from the mega is not up yet when
    // the AI decides (the trainer set spawns the mega form already transformed, so undo that for the turn-1 decision)
    // (2026-10-08 pyre_archie: also a mega that ENTERS mid-battle (Archie's Sharpedo) chooses its first move as the base form;
    //  was battle.turn === 1 only, so a mid-battle mega saw its Strong Jaw / mega stats on its first turn)
    if (battle.turn === 1 && p2.active.some(p => alive(p) && p.species.isMega)) {
      // only blank weather the mega itself set (Drizzle/Drought); a permanent location weather (no source) stays (fixed 2026-10-06:
      // Rival Bridge: the AI's T1 view lost the route rain, so Ludicolo saw no Weather Ball kill and clicked Fake Out)
      const ws = battle.field.weatherState;
      if (ws && ws.source && ws.source.species && ws.source.species.isMega) fT.weather = undefined;
    }
    if (me.species.isMega && !(mem.megaSeen = mem.megaSeen || new Set()).has(me)) {   // the mega's FIRST decision only
      mem.megaSeen.add(me);
      const bf = MONS.baseFormOf(aiC);
      if (bf) { aiC = MONS.withState(aiC, {species: bf.species, ability: bf.docAbility || bf.abilities[0]}); aiC.meta = Object.assign({}, toCalc(me, 'ai').meta); }
    }
    { const mf = require('./rnbmod').movedFirstLast(battle); if (mf) aiC.meta = Object.assign({}, aiC.meta, {movedFirst: mf}); }   // Analytic/Payback bug
    const st = {f: fT, trials: 1, aiFirstTurn: me.activeTurns <= 1, aiLastMove: me.lastMove ? me.lastMove.name : undefined,
      aiAteBerry: !!me.ateBerry, aiAlive: p2.pokemon.filter(alive).length, playerAlive: p1.pokemon.filter(alive).length,
      aiVolatiles: Object.keys(me.volatiles), aiPerishCount: me.volatiles.perishsong ? me.volatiles.perishsong.duration - 1 : undefined, aiProtectCount: S.romProtectUses(me), perTarget, dbl};   // BUG-469   // aiProtectCount: e2e E-04
    Object.assign(st, S.romAiSelfState(me));   // e2e E-01
    // 2026-10-13 (r125 Kim): the ROM scores only USABLE moves (PP > 0, not disabled: Encore/Disable/Taunt) -- same rule as sim.js.
    // Scoring all four and then falling back to the first usable slot aimed an Encore-locked Moonblast at YOUR slot 1 every time.
    { const mr = req.active[i].moves; const usable = aiC.moves.filter(m => mr.some(r => sameMove(r, m.name) && !r.disabled));
      if (usable.length && usable.length < aiC.moves.length) aiC.moves = usable; }
    if (process.env.RNB_SIM_AFTER_EXPLOSION === '1' && require('./sim').lastMoveWasBoom(battle)) st.f.afterExplosion = true;   // BUG-441: the ROM zeroes gCurrentMove after EVERY action (docs/rom_re/fixes_log.md SETTLED), so no AI decision point is 'after an Explosion': never set afterExplosion from the log. RNB_SIM_AFTER_EXPLOSION=1 = the old behaviour
    const res = AI.scoreMovesDoubles(aiC, pAlive ? toCalc(partnerP, 'ai') : null, targets, st);
    if (process.env.RNB_AI_DEBUG) console.error('AIDBG T' + battle.turn + ' ' + me.species.name + ' ' + JSON.stringify(res.detail));
    let pk = res.pick;
    // scenario testing: line.aiForce({turn, slot, species, mem}) -> {move, target: 0|1|'ally'|null} forces this AI decision
    // (used to study a rare branch many times; never for real validation numbers)
    const forced = line.aiForce && line.aiForce({turn: battle.turn, slot: i, species: me.species.name, mem, battle});
    if (forced) {
      // BUG-307: a forced move the mon doesn't have used to play its first move marked FORCED; refuse loudly
      if (forced.move && !req.active[i].moves.some(r => sameMove(r, forced.move)))
        throw new Error(`--force: ${me.species.name} (turn ${battle.turn}) has no move "${forced.move}". Its moves: ${req.active[i].moves.map(r => r.move).join(', ')}`);
      pk = Object.assign({score: 'FORCED'}, forced); mem.forced = true;
    }
    const mreq = req.active[i].moves;
    // ROM Perish Song switch (2026-10-18, w1b): at perish count 0 (Showdown duration 1 at the decision) the AI switches 50% of the time,
    // also in doubles (the doubles hard 'all moves bad' switch never fires in the ROM). Picker FUN_0807b810 vs your battler pos^1 (= your
    // slot i), even when that slot is empty (0-HP view). RNB_NO_AI_HARDSWITCH=1 = old behaviour.
    if (!process.env.RNB_NO_AI_HARDSWITCH && !forced && me.volatiles.perishsong && me.volatiles.perishsong.duration === 1 && !req.active[i].trapped && !req.active[i].maybeTrapped) {
      let bench = p2.pokemon.filter(p => alive(p) && !p.isActive && !psUsed.includes(p));
      if (line._isT1) bench = bench.filter(p => line._isT1(line._p2[battle.p2.team.indexOf(p.set)]) === (i === 0));
      const ord = p => { const set = line._p2[battle.p2.team.indexOf(p.set)]; return line._p2order ? line._p2order.indexOf(set) : line._p2.indexOf(set); };
      bench.sort((a, b) => ord(a) - ord(b));
      const vsP = p1.active[i] || p1.active[1 - i];
      if (bench.length && vsP) {
        const bc = bench.map(p => toCalc(p, 'ai')), vs = toCalc(vsP, 'player'); if (!alive(vsP)) vs.originalCurHP = 0;
        const t = AI.perishSwitch ? AI.perishSwitch(aiC, bc, vs, fT, st) : {possible: true, target: AI.hardSwitchTarget(bc, vs, fT).idx};
        const tg = t && t.possible !== false && (t.pick || (t.target >= 0 && bench[t.target])) && Math.random() < 0.5 ? (t.pick ? t.pick() : t.target) : -1;   // pick(): the checker's exact target odds
        if (tg >= 0 && bench[tg]) {
          psUsed.push(bench[tg]);
          mem.decisions.push(`T${battle.turn} AI slot${i + 1} ${me.species.name}: Perish Song count 0 -> switch to ${bench[tg].species.name}`);
          chosen[i] = null; out.push(`switch ${p2.pokemon.indexOf(bench[tg]) + 1}`); continue;
        }
      }
    }
    // AI locked into a move (2nd turn of Bounce/Fly/Dig/Phantom Force, Outrage...): Showdown rejects a target, and the target was
    // fixed on the charge turn (mossdeep gym4 2026-10-10: Gyarados' Bounce landing errored "can't choose a target")
    if (mreq.length === 1 && mreq[0].pp === undefined) {
      chosen[i] = mreq[0].move; mem.decisions.push(`T${battle.turn} AI slot${i + 1} ${me.species.name}: ${mreq[0].move} (locked, target fixed earlier)`);
      out.push('move 1'); continue;
    }
    let idx = pk ? mreq.findIndex(m => sameMove(m, pk.move) && !m.disabled) : -1;
    const pkMatched = idx >= 0;   // compare by the request slot, not by name ('Hidden Power Ice' vs dex 'Hidden Power' sent the pick to your slot 1)
    if (idx < 0) { idx = mreq.findIndex(m => !m.disabled); mem.warnings.add(`AI wanted ${pk && pk.move} (unavailable); used ${mreq[idx] && mreq[idx].move}`); }
    const mv = battle.dex.moves.get(mreq[idx].id || mreq[idx].move);
    chosen[i] = mv.name;
    let tgt = '';
    if (mv.id === 'roleplay' && pAlive) tgt = ' -' + (2 - i);   // AI Role Play copies its PARTNER (AI doc: scored on the partner's ability; pChal's Tauros got Passimian's Huge Power). Fainted ally = fails (Showdown getTarget)
    else if (mv.target === 'normal' && pk && pkMatched && pk.target === 'ally' && pAlive) tgt = ' -' + (2 - i);   // ally-targeted pick (Fling -> partner; gym3 Virgil&Nate fix 2026-10-10: was sent at your slot 1)
    else if (['normal', 'any', 'adjacentFoe'].includes(mv.target)) {
      let j = pk && typeof pk.target === 'number' && pkMatched ? pk.target : [0, 1].find(k => alive(p1.active[k]));
      if (!alive(p1.active[j])) j = [0, 1].find(k => alive(p1.active[k]));
      tgt = ' ' + (j + 1);
    } else if (mv.target === 'adjacentAlly') tgt = ' -' + (2 - i);
    else if (mv.target === 'adjacentAllyOrSelf') tgt = ' -' + (pk && pk.target === 'ally' ? 2 - i : i + 1);
    const tname = tgt.trim() && !tgt.includes('-') ? p1.active[+tgt - 1].set.handle || p1.active[+tgt - 1].species.name : tgt.includes('-') ? 'ally' : '';
    mem.decisions.push(`T${battle.turn} AI slot${i + 1} ${me.species.name}: ${mv.name}${tname ? ' -> ' + tname : ''}` +
      ` [score ${pk ? pk.score : '?'}${dbl.partnerMove ? `; partner ${dbl.partnerMoveIsThisTurn ? 'uses' : 'last'} ${dbl.partnerMove}` : ''}]`);
    const canMega = req.active[i].canMegaEvo ? ' mega' : '';
    if (canMega) mem.decisions.push(`T${battle.turn} AI slot${i + 1} ${me.species.name}: mega evolves`);
    // 2026-10-12 space_tag: a mon that mega-evolves IN battle already had its base-form first decision; mark it so its next decision
    // (now as the mega) is not treated as the 'first mega decision' again (base-form view twice -> Garchomp never saw its HHP kills)
    if (canMega) (mem.megaSeen = mem.megaSeen || new Set()).add(me);
    out.push(`move ${idx + 1}${tgt}${canMega}`);
  }
  return out.join(', ');
}

// The doubles AI's exact odds for one move request, both slots: fresh() -> {battle, mem} gives a new copy of the battle each time
// (the AI's scoring has side effects on it). Slot 1 is scored with the exact odds; for each of its picks (forced through line.aiForce)
// slot 2 is scored again, since it reads its partner's move this turn. Returns [{slot, mon, picks: Map(key -> probability)}] with the
// per-slot marginals ('Icy Wind -> Grotle' keys), or null when the AI has no move to choose (waiting, or a send-in).
function aiMoveOdds(fresh, line) {
  const orig = AI.scoreMovesDoubles;
  const once = force0 => {
    const {battle, mem} = fresh(); const r2 = battle.p2.activeRequest; if (!r2 || r2.wait || r2.forceSwitch) return null;
    const calls = [];
    AI.scoreMovesDoubles = function (ai, partner, targets, st) { const r = orig.call(this, ai, partner, targets, Object.assign({}, st, {exact: true})); calls.push({slot: st && st.dbl ? st.dbl.aiSlot : 0, mon: ai.name || (ai.species && ai.species.name) || '', r}); return r; };
    const L = Object.create(line); L.aiForce = q => (force0 && q.slot === 0 ? force0 : line.aiForce ? line.aiForce(q) : null);
    try { aiMoveChoices(battle, mem, L); } finally { AI.scoreMovesDoubles = orig; }
    calls.forEach(c => { const p = battle.p2.active[c.slot]; if (p) c.mon = p.species.name; });
    return calls; };
  // a foe that loafs this turn (Truant): the AI still picks a move, but the turn is spent; say that instead of the pick
  const {battle: b0} = fresh(), loafs = slot => { const p = b0.p2.active[slot]; return !!p && !!p.volatiles['truant'] && p.hasAbility('truant'); };
  const first = once(null); if (!first || !first.length) return null;
  const out = new Map(); { const o = partnerOdds(fresh); if (o) out.set(o.slot, o); }   // a tag battle: the partner's picks too
  const add = (c, key, w) => { let e = out.get(c.slot); if (!e) out.set(c.slot, e = {slot: c.slot, mon: c.mon, picks: new Map()}); const k = loafs(c.slot) ? 'loafs (Truant)' : key; e.picks.set(k, (e.picks.get(k) || 0) + w); };
  const c0 = first[0];
  if (c0.slot !== 0 || first.length < 2) { for (const c of first) for (const [k, v] of Object.entries(c.r.probs)) if (v > 0) add(c, k, v); return [...out.values()]; }
  for (const [k, v] of Object.entries(c0.r.probs)) {
    if (!(v > 0)) continue; add(c0, k, v);
    const pick = c0.r.pickMap && c0.r.pickMap.get(k); const again = pick ? once(pick) : null; const c1 = again && again.find(c => c.slot === 1);
    if (!c1) continue; for (const [k1, v1] of Object.entries(c1.r.probs)) if (v1 > 0) add(c1, k1, v * v1); }
  return [...out.values()];
}

// a tag battle: the NPC partner's exact odds this turn, in aiMoveOdds' form (null: no partner in, or it is a send-in)
function partnerOdds(fresh) {
  const {battle} = fresh(), r1 = battle.p1.activeRequest, me = battle.p1.active[1];
  if (!battle.rnbTag || !alive(me) || !r1 || !r1.active || !r1.active[1]) return null;
  // a foe with an always-crit move (Archie's Urshifu: Surging Strikes) re-rolls its threat at every check of every move: far too many outcomes to
  // enumerate, so the odds there are 400 seeded trials
  const crits = battle.p2.active.some(p => alive(p) && p.moveSlots.some(m => battle.dex.moves.get(m.id).willCrit)), orig = AI.scoreMovesDoubles, rnd = Math.random; let r = null;
  AI.scoreMovesDoubles = function (ai, partner, targets, st) { return (r = orig.call(this, ai, partner, targets, Object.assign({}, st, crits ? {trials: 400} : {exact: true}))); };
  if (crits) Math.random = S.mulberry32(7);
  try { partnerMoveChoice(battle, battle.rnbMem, null); } finally { AI.scoreMovesDoubles = orig; Math.random = rnd; }
  return r && r.probs ? {slot: 2, mon: me.species.name, picks: new Map(Object.entries(r.probs).filter(e => e[1] > 0))} : null;
}

// ---------- AI post-KO / pivot switch-ins ----------
// pending: the player's replacement (by slot) chosen this same request (the game replaces battlers in order 0,1,2,3:
// your slot 1, AI slot 1, your slot 2, AI slot 2 -- so the AI sees your new mon).
function aiSwitchChoices(battle, mem, line, pendingP1) {
  const p1 = battle.p1, p2 = battle.p2;
  const fs = p2.activeRequest.forceSwitch;
  const used = new Set();
  const out = [];
  for (let i = 0; i < fs.length; i++) {
    if (!fs[i]) { out.push('pass'); continue; }
    let cands = p2.pokemon.map((p, k) => ({p, k})).filter(x => alive(x.p) && !x.p.isActive && !used.has(x.k));
    // fixed trainer-doc party order (tie-break) and, for two-trainer doubles, own-trainer membership
    const orig = x => { const set = line._p2[battle.p2.team.indexOf(x.p.set)]; return line._p2order ? line._p2order.indexOf(set) : line._p2.indexOf(set); };
    if (line._isT1) cands = cands.filter(x => line._isT1(line._p2[battle.p2.team.indexOf(x.p.set)]) === (i === 0));   // two-trainer: own mons only
    cands.sort((a, b) => orig(a) - orig(b));
    if (!cands.length) { out.push('pass'); continue; }
    let vs = pendingP1[i] || p1.active[i];
    if (!alive(vs)) { vs = pendingP1[1 - i] || p1.active[1 - i]; mem.warnings.add('switch AI: your slot ' + (i + 1) + ' is empty -- assumed the AI looks at your other slot (unverified)'); }
    if (!alive(vs)) { out.push(`switch ${cands[0].k + 1}`); used.add(cands[0].k); continue; }
    // w1b S2: ROM GetMoveTargetCount = alive(def) + alive(P(def)) with P(b) = battler 1 except P(2) = 0, so pass battler ids + alive map
    // (candidate battler 1 / 3; battler 1 counts as alive while a candidate is copied into it). S4 stale ability, S5 afterExplosion,
    // Retaliate timer == 1 (sim.js retaliateTimer1).
    const S1 = require('./sim');
    const calcs = cands.map(x => { const c = toCalc(x.p, 'ai'); c.meta.slot = x.k; c.meta.retaliateBoost = S1.retaliateTimer1(battle, p2); c.meta.battler = i === 0 ? 1 : 3; return c; });
    const vsC = toCalc(vs, 'player'); vsC.meta.battler = vs.position === 1 ? 2 : 0;
    const aliveMap = {0: alive(pendingP1[0] || p1.active[0]), 2: alive(pendingP1[1] || p1.active[1]), 1: i === 0 || alive(p2.active[0]) || used.size > 0, 3: true};
    const f = Object.assign(fieldOf(battle), {spread: {ai: 2, player: [0, 1].filter(j => alive(pendingP1[j] || p1.active[j])).length, alive: aliveMap}},
      process.env.RNB_SIM_AFTER_EXPLOSION === '1' && S1.lastMoveWasBoom(battle) ? {afterExplosion: true} : {});   // BUG-441
    const old = p2.active[i];
    const pAI = p2.active[1 - i];
    // BUG-802: RNB_AI_SEND forces a refill in doubles too ("Species" = n-th AI switch-in overall, "@Target[#k]=Species" = the k-th refill made against our mon Target; ties like Lanturn 10 = Marowak 10 are forceable)
    const fold = n => String(n).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
    let forcedSend = null, sendRaw = null;
    if (process.env.RNB_AI_SEND) {
      battle.__aiSendN = (battle.__aiSendN || 0) + 1; battle.__aiSendCnt = battle.__aiSendCnt || {};
      const ents = process.env.RNB_AI_SEND.split(',').map(x => x.trim()).filter(Boolean);
      const posEnts = ents.filter(x => !x.startsWith('@')); if (posEnts[battle.__aiSendN - 1]) { forcedSend = posEnts[battle.__aiSendN - 1]; sendRaw = forcedSend; }
      for (const x of ents) { if (!x.startsWith('@')) continue; const key = x.split('=')[0].trim(), [tg, kk] = key.slice(1).split('#');
        if (fold(tg) === fold(vs.species.baseSpecies || vs.species.name) || fold(tg) === fold(vs.species.name) || fold(tg) === fold(vs.set.handle || '')) { battle.__aiSendCnt[key] = (battle.__aiSendCnt[key] || 0) + 1; if (battle.__aiSendCnt[key] === (+kk || 1)) { forcedSend = x.slice(x.indexOf('=') + 1).trim(); sendRaw = x; } } }
    }
    let k = -1, res = null;
    if (forcedSend) {
      const fk = calcs.findIndex(c => fold(c.name) === fold(forcedSend));
      if (fk >= 0) { k = fk; (global.__rnbAiHandled = global.__rnbAiHandled || new Set()).add('RNB_AI_SEND:' + sendRaw); res = {detail: [], forced: true}; battle.add('-message', `[forced AI switch-in: ${calcs[fk].name} (RNB_AI_SEND, a play-test branch override: NOT the model's pick)]`); }
      else console.log(`[RNB_AI_SEND "${forcedSend}" matches no AI candidate for slot ${i + 1} (${calcs.map(c => c.name).join(', ') || 'none'}); model choice used]`);
    }
    if (k < 0) {
      res = AI.switchIn(calcs, vsC, Object.assign({f, trials: 1, movedFirst: require('./rnbmod').movedFirstLast(battle), faintedAbility: old ? old.getAbility().name : undefined,
        partner: alive(pAI) && !fs[1 - i] ? toCalc(pAI, 'ai') : undefined}, S1.pickerContext(old, vs)));   // + e2e E-02 (partner: Friend Guard)
      k = +pick(Object.fromEntries(res.probsByIndex.map((v, j) => [j, v])));   // by index: same-species candidates share a name
    }
    const name = calcs[k].name;
    used.add(cands[k].k);
    mem.decisions.push(`T${battle.turn} AI slot${i + 1} switch-in vs ${vs.set.handle || vs.species.name} (${vs.hp} HP): ${name} [` +
      (res.detail || []).map(d => `${d.mon} ${d.score}`).join(', ') + ']');
    out.push(`switch ${cands[k].k + 1}`);
  }
  return out.join(', ');
}


// ---------- TAG BATTLE: NPC partner on YOUR side (added 2026-10-08, pyre_archie agent) ----------
// Mt Pyre Archie: you bring 3 (your slot 1 = p1a) + NPC Chelle (your slot 2 = p1b, AI-controlled with the same scoring model,
// targeting the AI's mons). Field sides are swapped for her view (Archie's Tailwind = the "player" side in her calcs).
// Her refills: party order (both streamers saw Delcatty -> Rhyperior -> Venusaur; her switch-AI view also picks Rhyperior). UNVERIFIED model.
const TAG_PARTNER = {'Aqua Leader Archie Mt Pyre': 'Trainer Chelle Mt Pyre', 'Magma Leader Maxie Space Center': 'Trainer Steven Space Center'};
// Tag battles whose ENEMY side is two trainers (2026-10-12 space_tag agent): Maxie = AI slot 1 (p2a, your RIGHT), Tabitha = AI slot 2 (p2b);
// each slot refills only from its own trainer (same rule as two-trainer doubles).
const TAG_ENEMY2 = {'Magma Leader Maxie Space Center': 'Magma Admin Tabitha Space Center'};
// NPC partner refill (2026-10-12): 'order' = party order (pyre_archie default, UNVERIFIED); 'score' = ROM RNB_SwitchInScore with the partner as the
// AI, scored vs the OPPOSITE battler (battler 2 -> battler 3 = AI slot 2; empty -> AI slot 1). SmallAnt's Space Center tag: Steven sent Steelix
// (not party-order Metagross) after Dialga fell with only Heatran left under Trick Room, which the score model reproduces (Steelix HHP OHKO +4).
const TAG_PARTNER_SEND = {'Magma Leader Maxie Space Center': 'score'};
const TAG_LEAD = Object.fromEntries(Object.entries(TAG_ENEMY2).map(([a, b]) => [b, a]));   // the second enemy trainer's name -> the fight's
const isNpc = p => !!(p && p.set && p.set.npcPartner);
function swapField(f) { return Object.assign({}, f, {player: f.ai, ai: f.player}); }
function partnerMoveChoice(battle, mem, line) {
  const p1 = battle.p1, p2 = battle.p2;
  const req = p1.activeRequest;
  const me = p1.active[1];
  if (!alive(me) || !req.active || !req.active[1]) return 'pass';
  const ally = p1.active[0];
  const allyAlive = alive(ally);
  const dbl = {battlers: {me: 2, partner: 0, targets: [1, 3]}};   // NPC partner = your right slot (ROM battler 2)
  if (allyAlive) { dbl.partnerMove = ally.lastMove ? ally.lastMove.name : undefined; dbl.partnerMoveIsThisTurn = false; }
  const targets = [0, 1].map(j => (alive(p2.active[j]) ? toCalc(p2.active[j], 'player') : null));
  const perTarget = [0, 1].map(j => { const t = p2.active[j]; return t ? Object.assign({playerVolatiles: Object.keys(t.volatiles), playerLastMove: t.lastMove ? t.lastMove.name : undefined, playerRevealed: t.moveSlots.filter(sl => sl.used).map(sl => sl.move)}, S.romAiPlayerState(t)) : {}; });
  const aiC = toCalc(me, 'ai');
  // only usable moves are scored (PP left, not disabled), as for the enemy's AI (aiMoveChoices)
  { const mr = req.active[1].moves, usable = aiC.moves.filter(m => mr.some(r => sameMove(r, m.name) && !r.disabled)); if (usable.length && usable.length < aiC.moves.length) aiC.moves = usable; }
  const fT = swapField(fieldOf(battle));
  const st = {f: fT, trials: 1, aiFirstTurn: me.activeTurns <= 1, aiLastMove: me.lastMove ? me.lastMove.name : undefined,
    aiAteBerry: !!me.ateBerry, aiAlive: p1.pokemon.filter(p => alive(p) && isNpc(p)).length, playerAlive: p2.pokemon.filter(alive).length,
    aiVolatiles: Object.keys(me.volatiles), aiProtectCount: S.romProtectUses(me), perTarget, dbl,
    aiUsedMoves: me.moveSlots.filter(sl => sl.used).map(sl => sl.move)};   // Last Resort: Chelle's Delcatty can use it once Fake Out is spent
  Object.assign(st, S.romAiSelfState(me));
  const res = AI.scoreMovesDoubles(aiC, allyAlive ? toCalc(ally, 'ai') : null, targets, st);
  const pk = res.pick;
  const mreq = req.active[1].moves;
  let idx = pk ? mreq.findIndex(m => sameMove(m, pk.move) && !m.disabled) : -1;
  const ok = idx >= 0;
  if (idx < 0) { idx = mreq.findIndex(m => !m.disabled); mem.warnings.add(`partner wanted ${pk && pk.move} (unavailable); used ${mreq[idx] && mreq[idx].move}`); }
  const mv = battle.dex.moves.get(mreq[idx].id || mreq[idx].move);
  let tgt = '';
  if (['normal', 'any', 'adjacentFoe'].includes(mv.target)) {
    let j = pk && typeof pk.target === 'number' && ok ? pk.target : [0, 1].find(k => alive(p2.active[k]));
    if (!alive(p2.active[j])) j = [0, 1].find(k => alive(p2.active[k]));
    tgt = ' ' + (j + 1);
  } else if (mv.target === 'adjacentAlly') tgt = ' -1';
  else if (mv.target === 'adjacentAllyOrSelf') tgt = ' -2';
  const tname = tgt.trim() && !tgt.includes('-') ? p2.active[+tgt - 1].species.name : '';
  mem.decisions.push(`T${battle.turn} PARTNER ${me.species.name}: ${mv.name}${tname ? ' -> ' + tname : ''} [score ${pk ? pk.score : '?'}]`);
  // 2026-10-12 space_tag: the NPC partner megas on its first turn out like every R&B trainer (Steven's Steelix); was never mega'd
  const pMega = req.active[1].canMegaEvo ? ' mega' : '';
  if (pMega) mem.decisions.push(`T${battle.turn} PARTNER ${me.species.name}: mega evolves`);
  return `move ${idx + 1}${tgt}${pMega}`;
}
function partnerSwitchChoice(battle, mem, used) {
  const side = battle.p1;
  const mode = battle.rnbPartnerSend || 'order';
  if (mode === 'score') {
    const cands = side.pokemon.map((p, k) => ({p, k})).filter(x => isNpc(x.p) && alive(x.p) && !x.p.isActive && !used.has(x.k));
    if (!cands.length) return null;
    let vs = battle.p2.active[1];
    if (!alive(vs)) { vs = battle.p2.active[0]; mem.warnings.add('partner switch AI: AI slot 2 empty -- assumed the partner looks at AI slot 1 (unverified)'); }
    if (alive(vs) && cands.length > 1) {
      const calcs = cands.map(x => { const c = toCalc(x.p, 'ai'); c.meta.slot = x.k; return c; });
      const f = Object.assign(swapField(fieldOf(battle)), {spread: {ai: 2, player: battle.p2.active.filter(alive).length}});
      const res = AI.switchIn(calcs, toCalc(vs, 'player'), {f, trials: 1});
      const j = +pick(Object.fromEntries(res.probsByIndex.map((v, q) => [q, v])));
      used.add(cands[j].k);
      mem.decisions.push(`T${battle.turn} PARTNER switch-in vs ${vs.species.name}: ${cands[j].p.species.name} [` + (res.detail || []).map(d => `${d.mon} ${d.score}`).join(', ') + ']');
      return cands[j].k;
    }
    used.add(cands[0].k);
    mem.decisions.push(`T${battle.turn} PARTNER switch-in: ${cands[0].p.species.name} (only option)`);
    return cands[0].k;
  }
  const k = side.pokemon.findIndex((p, x) => isNpc(p) && alive(p) && !p.isActive && !used.has(x));
  if (k < 0) return null;
  used.add(k);
  mem.decisions.push(`T${battle.turn} PARTNER switch-in: ${side.pokemon[k].species.name} (party order)`);
  return k;
}

// ---------- player context ----------
function monView(p) {
  return {species: p.species.name, name: p.set.handle || p.species.name, hp: p.hp, maxhp: p.maxhp, pct: 100 * p.hp / p.maxhp,
    status: p.status || '', slpLeft: p.status === 'slp' && p.statusState ? p.statusState.time : 0, boosts: Object.assign({}, p.boosts), item: p.item ? p.getItem().name : '', fainted: !alive(p),
    volatiles: Object.keys(p.volatiles), types: p.getTypes(), moves: p.moveSlots.map(m => m.move), active: p.isActive,
    lastMove: p.lastMove ? p.lastMove.name : null, activeTurns: p.activeTurns, position: p.isActive ? p.position : -1,
    spe: p.getStat('spe')};
}
function lastTurnEvents(battle) {
  // |move|p2a: Togedemaru|Zing Zap|p1b: Masquerain  (from the previous turn only)
  const log = battle.log; let k = log.length - 1;
  while (k >= 0 && !log[k].startsWith('|turn|')) k--;
  let j = k - 1; while (j >= 0 && !log[j].startsWith('|turn|')) j--;
  const seg = log.slice(j + 1, k);
  return seg.filter(l => l.startsWith('|move|')).map(l => { const x = l.split('|'); return {user: x[2], move: x[3], target: x[4] || ''}; });
}
function makeCtx(battle, mem) {
  const req = battle.p1.activeRequest;
  const byName = n => battle.p1.pokemon.find(p => toID(p.set.handle) === toID(n) || toID(p.species.name) === toID(n));
  return {
    turn: battle.turn, forceSwitch: req.forceSwitch || null, me: battle.p1.active.map(monView), foe: battle.p2.active.map(p => (p ? monView(p) : null)),
    team: battle.p1.pokemon.map(monView), foeTeam: battle.p2.pokemon.map(monView), mem, last: lastTurnEvents(battle),
    weather: battle.field.weather || '', weatherTurnsLeft: battle.field.weather ? (battle.field.weatherState.duration || 0) : 0,
    terrain: battle.field.terrain || '', trickRoom: !!battle.field.pseudoWeather.trickroom,
    // 2026-10-15 soot_tiffany: Tailwind display for play-tests (turns left incl. the coming turn; 0 = none)
    tailwind: {ai: battle.p2.sideConditions.tailwind ? (battle.p2.sideConditions.tailwind.duration || 0) : 0, you: battle.p1.sideConditions.tailwind ? (battle.p1.sideConditions.tailwind.duration || 0) : 0},
    magmaStorm: !!battle.rnbMagmaStorm, trapped: battle.p1.active.map((p, i) => !!(req.active && req.active[i] && req.active[i].trapped)),
    has: n => { const p = byName(n); return !!(p && alive(p)); }, hpOf: n => { const p = byName(n); return p ? p.hp : 0; },
    mon: n => { const p = byName(n); return p ? monView(p) : null; },
    // damage helper for policies: dmg(mySlot, move, foeSlot) -> {min, max} on the CURRENT state (doubles field, spread-aware)
    dmg: (i, move, j) => {
      const a = battle.p1.active[i], d = battle.p2.active[j];
      if (!alive(a) || !alive(d)) return {min: 0, max: 0};
      const f = Object.assign(fieldOf(battle), {spread: {ai: battle.p2.active.filter(alive).length, player: battle.p1.active.filter(alive).length}});
      const r = AI.viewDamage(toCalc(a, 'player'), toCalc(d, 'ai'), move, f, 'battle');
      return r ? {min: r.min, max: r.max} : {min: 0, max: 0};
    },
  };
}
// policy returns [a0, a1]: each {move, target} | {switch} | 'pass' | null (target: foe species/handle, 0/1 (foe slot), 'ally')
function toChoice(battle, acts, pendingOut) {
  const side = battle.p1, req = side.activeRequest;
  const parts = [];
  const switched = new Set();
  const tag = !!battle.rnbTag;
  // BUG-203: a lone "sw X" for the one fainted slot arrived in slot 0 (not forced) and was dropped; the slot that needs it then took the first benched mon
  if (req.forceSwitch) { const sw = acts.filter(x => x && x.switch); acts = req.forceSwitch.map(n => (n ? sw.shift() : null)); }
  for (let i = 0; i < side.active.length; i++) {
    const a = acts[i];
    const need = req.forceSwitch ? req.forceSwitch[i] : req.active && req.active[i] && alive(side.active[i]);
    if (tag && i === 1 && pendingOut && pendingOut.oursOnly) continue;   // (the fight player's engine draws the partner's own pick, or passes)
    if (!need) { parts.push('pass'); continue; }
    if (tag && i === 1) {   // NPC partner slot: never the player's choice
      if (req.forceSwitch) { const k = partnerSwitchChoice(battle, battle.rnbMem, switched); if (k === null) { parts.push('pass'); continue; } pendingOut[1] = side.pokemon[k]; parts.push(`switch ${k + 1}`); }
      else parts.push(partnerMoveChoice(battle, battle.rnbMem, null));
      continue;
    }
    if (req.forceSwitch || (a && a.switch)) {
      if (!a || !a.switch) {
        // forced switch with no instruction: first healthy benched mon
        const k = side.pokemon.findIndex((p, x) => alive(p) && !p.isActive && !switched.has(x) && !(tag && isNpc(p)));
        if (k < 0) { parts.push('pass'); continue; }
        switched.add(k); pendingOut[i] = side.pokemon[k]; parts.push(`switch ${k + 1}`); continue;
      }
      if (!req.forceSwitch && req.active && req.active[i] && req.active[i].trapped) throw new Error(`policy: can't switch slot ${i + 1} to ${a.switch} (turn ${battle.turn}): ${side.active[i].set.handle || side.active[i].species.name} is ${require('./lockwhy')(side.active[i])} (only a Ghost type, a Shed Shell holder, a pivot move U-turn/Volt Switch/Flip Turn/Parting Shot/Teleport/Baton Pass, Emergency Exit or a faint gets out) -- pick a move`);
      const k = side.pokemon.findIndex(p => !(tag && isNpc(p)) && (toID(p.set.handle) === toID(a.switch) || toID(p.species.name) === toID(a.switch)));
      if (k < 0 || !alive(side.pokemon[k]) || side.pokemon[k].isActive || switched.has(k)) throw new Error(`policy: can't switch to ${a.switch} (turn ${battle.turn})`);
      switched.add(k); pendingOut[i] = side.pokemon[k]; parts.push(`switch ${k + 1}`); continue;
    }
    if (!a || a === 'pass') throw new Error(`policy: no action for slot ${i + 1} (turn ${battle.turn})${a === 'pass' ? ': pass is only for an empty/fainted slot; an active mon must use a move or switch (the game has no skip)' : ''}`);
    const mreq = req.active[i].moves;
    let mi = mreq.findIndex(m => sameMove(m, a.move));
    if (mi < 0) throw new Error(`policy: ${side.active[i].species.name} has no move ${a.move} (its moves: ${mreq.map(m => m.move).join(' / ')})`);   // BUG-D52
    // BUG-127 (s28 Amy & Liv playtest): a 0-PP / disabled player move was silently swapped for the first usable one (Octazooka -> Bubble
    // Beam). Steppers are hand-played: refuse like step1's strict mode, naming the reason and the usable moves.
    if (mreq[mi].disabled) throw new Error(`policy: ${side.active[i].species.name} can't use ${mreq[mi].move} now (${mreq[mi].pp === 0 ? '0 PP' : 'disabled: Disable/Encore/Taunt/Cursed Body/Imprison'}; usable: ${mreq.filter(m => !m.disabled).map(m => m.move).join(' / ') || 'none (Struggle)'}) (turn ${battle.turn})`);
    const mv = battle.dex.moves.get(mreq[mi].id || mreq[mi].move);
    let tgt = '';
    const lockedReq = mreq.length === 1 && mreq[0].pp === undefined;   // locked move (2nd turn of Phantom Force/Fly/Dig, Outrage...): Showdown rejects a target (gym3 fix 2026-10-10)
    if (lockedReq) { parts.push(`move ${mi + 1}`); continue; }
    if (['normal', 'any', 'adjacentFoe'].includes(mv.target)) {
      let j;
      if (typeof a.target === 'number') j = a.target;
      else if (a.target === 'ally') tgt = ' -' + (2 - i);
      // 2026-10-15 (soot_andrea_bridget): our partner's name as target = ally (was "no foe called X")
      // BUG-849: a name that also matches a foe party member is the FOE (mirror species); an ally target is then spelled "ally"
      else if (a.target && side.active[1 - i] && [side.active[1 - i].species.name, side.active[1 - i].set.handle || ''].some(n => n && toID(n) === toID(a.target)) && !battle.p2.pokemon.some(p => p && (toID(p.species.name) === toID(a.target) || toID(p.set.handle || '') === toID(a.target)))) tgt = ' -' + (2 - i);
      else if (a.target) {
        const hit = p => p && (toID(p.species.name) === toID(a.target) || toID(p.set.handle || '') === toID(a.target));
        // prefix match ("Rapidash" -> Rapidash-Galar, "Meowstic" -> Meowstic-F); a name that matches NO foe party member is an
        // error (it used to fall back silently to the first foe: mossdeep gym4 2026-10-10, Iron Head>Rapidash hit Meowstic)
        const pre = p => p && toID(p.species.name).startsWith(toID(a.target));
        j = battle.p2.active.findIndex(hit);
        if (j < 0) j = battle.p2.active.findIndex(pre);
        if (j < 0 && !battle.p2.pokemon.some(p => hit(p) || pre(p))) throw new Error(`policy: no foe called ${a.target} (turn ${battle.turn})`);
      }
      if (!tgt) {
        if (j === undefined || j < 0 || !alive(battle.p2.active[j])) j = [0, 1].find(x => alive(battle.p2.active[x]));
        tgt = ' ' + (j + 1);
      }
    } else if (mv.target === 'adjacentAlly') tgt = ' -' + (2 - i);
    else if (mv.target === 'adjacentAllyOrSelf') tgt = ' -' + (a.target === 'ally' ? 2 - i : i + 1);
    parts.push(`move ${mi + 1}${tgt}${a.mega && req.active[i].canMegaEvo ? ' mega' : ''}`);   // a.mega: player mega (step2.js)
  }
  return parts.join(', ');
}

// ---------- R&B rules missing from Showdown (added 2026-10-02 for Flannery) ----------
// - weather from abilities (Drought, Drizzle, Sand Stream, Snow Warning) is permanent
// - Gale Wings: Flying moves always get +1 priority (not only at full HP)
// - Corrosion: the user's DAMAGING moves never poison (observed in-game; docs/community/run_and_bugs.txt)
function rnbRules(battle) {
  const field = battle.field;
  const origSet = field.setWeather.bind(field);
  field.setWeather = function (status, source, sourceEffect) {
    const r = origSet(status, source, sourceEffect);
    const eff = sourceEffect || battle.effect;
    if (r && eff && eff.effectType === 'Ability') field.weatherState.duration = 0;
    return r;
  };
  const gw = battle.dex.abilities.get('galewings');
  if (!gw.rnbPatched) {
    gw.onModifyPriority = function (priority, pokemon, target, move) { if (move && move.type === 'Flying') return priority + 1; };
    gw.rnbPatched = true;
  }
  const co = battle.dex.abilities.get('corrosion');
  // 2026-10-18 ROM differential (fix/scen/galecorr.json corrosion_sludgebomb): a Corrosion user's damaging move DOES poison a normal target;
  // vanilla Corrosion is right. The old filter is kept behind RNB_CORROSION_NOPOISON=1.
  if (!co.rnbPatched && process.env.RNB_CORROSION_NOPOISON) {
    co.onModifyMove = function (move) {
      if (move.category === 'Status' || !move.secondaries) return;
      move.secondaries = move.secondaries.filter(sec => !['psn', 'tox'].includes(sec.status));
    };
    co.rnbPatched = true;
  }
}

// per-battle hooks that are closures over the battle (also re-installed by tool/checker after restoring a snapshot)
function ownerHooks(battle, line) {
  if (line._tag || line._isT1) {
    const owner = p => {
      if (p.side === battle.p1) return isNpc(p) ? 'npc' : 'me';
      const set = line._p2[battle.p2.team.indexOf(p.set)];
      return line._isT1 ? (line._isT1(set) ? 't1' : 't2') : 't1';
    };
    const origMega = battle.actions.runMegaEvo.bind(battle.actions);
    battle.actions.runMegaEvo = function (pokemon) {
      const keep = pokemon.side.pokemon.filter(a => a !== pokemon && a.canMegaEvo && owner(a) !== owner(pokemon)).map(a => [a, a.canMegaEvo]);
      const r = origMega(pokemon);
      for (const [a, v] of keep) a.canMegaEvo = v;
      return r;
    };
  }
}
// tag battle: the partner's slot (p1b) refills only from the partner's bench, ours (p1a) only from ours
function tagHooks(battle, line, mem) {
  if (!line._tag) return;
  battle.rnbTag = true; battle.rnbMem = mem || {warnings: new Set(), notes: [], decisions: []}; battle.rnbPartnerSend = line.partnerSend || TAG_PARTNER_SEND[line.trainer] || 'order';
  const p1 = battle.p1, benchOf = npc => p1.pokemon.filter(p => alive(p) && !p.fainted && !p.isActive && isNpc(p) === npc), slots = f => p1.active.map((p, i) => (p && f(p) ? i : -1)).filter(i => i >= 0);
  const origCS1 = battle.canSwitch.bind(battle);
  battle.canSwitch = side => {
    if (side !== p1) return origCS1(side);
    const need = slots(p => p.switchFlag || p.fainted);
    // nobody has to leave yet (can this U-turn / Emergency Exit switch?): only that mon's own trainer's bench counts
    if (!need.length) { const by = battle.__eeTarget && battle.__eeTarget.side === p1 ? battle.__eeTarget : battle.activePokemon; return by && by.side === p1 ? benchOf(isNpc(by)).length : origCS1(side); }
    return need.filter(i => benchOf(i === 1).length).length;
  };
  // the choice check counts forced switches from the whole bench: with both slots down and only one trainer's mons left it refused "switch N, pass"
  const origClear = p1.clearChoice.bind(p1);
  p1.clearChoice = function () {
    origClear(); if (battle.requestState !== 'switch') return;
    const need = slots(p => p.switchFlag), fs = need.filter(i => benchOf(i === 1).length).length;
    p1.choice.forcedSwitchesLeft = fs; p1.choice.forcedPassesLeft = need.length - fs;
  };
}
// does this request ask us for something? In a tag battle not when only the partner has to act, or when we have nobody left to send
function asksUs(battle, line) {
  const r = battle.p1.activeRequest; if (!r || r.wait) return false; if (!line._tag) return true;
  return r.forceSwitch ? !!r.forceSwitch[0] && battle.p1.pokemon.some(p => alive(p) && !p.isActive && !isNpc(p)) : !!(r.active && r.active[0] && alive(battle.p1.active[0]));
}
const oursLeft = battle => battle.p1.pokemon.some(p => alive(p) && !isNpc(p));
function refillHooks(battle, line) {
  // Two-trainer double: a fainted AI slot can only be refilled from ITS OWN trainer's bench. Showdown counts the whole side, so when
  // one trainer is out of mons while the other still has a benched mon it demands a switch that the game (and our AI) can't make
  // (was: crash "invalid AI choice pass, pass"). Per-battle override: count only slots whose own trainer still has a benched mon.
  // (With no slot flagged -- e.g. a U-turn eligibility check -- Showdown's own count is used; minor for AI pivots.)
  if (line._isT1) {
    const origCS = battle.canSwitch.bind(battle);
    const isT1 = p => line._isT1(line._p2[battle.p2.team.indexOf(p.set)]);   // trainer 1 = AI slot 1 (p2a)
    battle.__rnbSlotOwnerIsT1 = isT1;   // BUG-850: rnbmod rnbIntimDefer keys on the slot's own trainer's bench
    battle.canSwitch = side => {
      if (side !== battle.p2) return origCS(side);
      if (battle.__eeTarget && battle.__eeTarget.side === side) {   // Emergency Exit check (2026-10-16 vr_julie_dianne): only the holder's own trainer's bench counts
        const i = battle.__eeTarget.position;
        return side.pokemon.some(p => !p.fainted && p.hp > 0 && !p.isActive && isT1(p) === (i === 0)) ? 1 : 0;
      }
      const need = side.active.map((p, i) => (p && (p.switchFlag || p.fainted) ? i : -1)).filter(i => i >= 0);
      if (!need.length) return origCS(side);
      const bench = side.pokemon.filter(p => !p.fainted && p.hp > 0 && !p.isActive);
      return need.filter(i => bench.some(p => isT1(p) === (i === 0))).length;
    };
    // Same rule for the choice validation (2026-10-09, g78 agent): Showdown's Side.clearChoice counts forced switches from the
    // whole bench, so when both AI slots faint and only one trainer has mons left it rejected "switch N, pass".
    const origClear = battle.p2.clearChoice.bind(battle.p2);
    battle.p2.clearChoice = function () {
      origClear();
      if (battle.requestState !== 'switch') return;
      const need = this.active.map((p, i) => (p && p.switchFlag ? i : -1)).filter(i => i >= 0);
      const bench = this.pokemon.filter(p => !p.fainted && p.hp > 0 && !p.isActive);
      const fs = need.filter(i => bench.some(p => isT1(p) === (i === 0))).length;
      this.choice.forcedSwitchesLeft = fs; this.choice.forcedPassesLeft = need.length - fs;
    };
  }
}

// ---------- one battle ----------
function runOne(line, seed) {
  const battle = new Battle({formatid: 'gen8doublescustomgame', seed: S.battleSeed(seed)});
  const aiRng = S.mulberry32(S.aiSeed(seed, line.trainer));
  const oldRandom = Math.random; Math.random = aiRng;
  const mem = {warnings: new Set(), notes: [], decisions: [], bugs: new Set(), lastPartner: [null, null]};
  R2.patchBattle(battle, mem.bugs);
  rnbRules(battle);
  try {
    global.__rnbBattle = battle;   // BUG-802: forcesummary.js asks whether the battle is over / which turn it is at
    battle.setPlayer('p1', {name: 'Player', team: line._p1});
    battle.setPlayer('p2', {name: 'AI', team: line._p2});
    tagHooks(battle, line, mem);
    // 2026-10-12 space_tag: R&B limits mega evolution PER TRAINER, not per side. Showdown's runMegaEvo clears canMegaEvo for the whole side,
    // so in the Space Center tag Tabitha's Mega Tyranitar (T1) stopped Maxie's Garchomp from ever mega-evolving (and our mega would block
    // Steven's Steelix). For tag battles and two-trainer doubles, restore the flag for side-mates that belong to another trainer.
    ownerHooks(battle, line);
    require('./rnbmod').fixPP(battle, line.trainer);
    require('./rnbmod').locationField(battle, line.trainer);
    refillHooks(battle, line);
    if (battle.p1.activeRequest && battle.p1.activeRequest.teamPreview) { battle.choose('p1', 'default'); battle.choose('p2', 'default'); }
    if (line.startFoe) for (const l of require('./startfoe').apply(battle, line.startFoe.entries, line.startFoe.active, line._isT1 ? (pk => line._isT1(line._p2[battle.p2.team.indexOf(pk.set)])) : undefined)) console.log('start: ' + l);   // --start-foe / --foe-active (startfoe.js)
    if (line.startSides) for (const l of require('./sidestart').apply(battle, line.startSides)) console.log(l);   // BUG-411
    // (--start #PP / !last / !volatile suffixes are applied after the HP loop below: BUG-496/500)
    let _fainted1 = false;
    if (line.startState) for (const side of ['p1', 'p2']) for (const [n, h] of Object.entries(line.startState[side] || {})) {
      const pk = battle[side].pokemon.find(x => (x.set.handle || x.species.name) === n || x.species.name === n);
      if (pk) { const [hh, stt, bst] = String(h).split(':'); if (side === 'p1' && +hh === 0) { console.log(require('./startparse').faintOurs(battle, pk, n)); _fainted1 = true; continue; } pk.sethp(+hh); if (stt) { const sn = /^slp([1-3])$/.exec(stt), st0 = sn ? 'slp' : stt; pk.setStatus(st0, null, null, true); if (sn && pk.status === 'slp' && pk.statusState) pk.statusState.time = pk.statusState.startTime = pk.statusState.__fixedCounter = +sn[1]; if (pk.status !== st0) console.log(`WARNING start: ${n} status ${stt} not applied`); }   // Center pre-status ignores type immunity (2026-11-15)   // 'hp' / 'hp:psn' / 'hp::spe=1,atk=-1' (startparse.js)
        if (bst) { for (const kv of bst.split(',')) { const [k, v] = kv.split('='); pk.boosts[k] = +v; } pk.activeTurns = 1; } }
      else console.log(`WARNING start: no ${n} on side ${side} (${battle[side].pokemon.map(x => x.set.handle || x.species.name).join(', ')})`);
    }
    if (_fainted1) require('./startparse').refreshRequest(battle);
    if (line.startOurs) for (const l of require('./startparse').applyOurs(battle, line.startOurs)) console.log(l);   // BUG-496/500
    let guard = 0;
    while (!battle.ended && guard++ < 400) {
      // remember each AI slot's current occupant typing (dead-partner EQ bug)
      for (let i = 0; i < 2; i++) { const p = battle.p2.active[i]; if (alive(p)) mem.lastPartner[i] = p.getTypes().slice(); }
      const r1 = battle.p1.activeRequest, r2 = battle.p2.activeRequest;
      const pending = [null, null];
      let c1 = null, c2 = null;
      if (r1 && !r1.wait) {
        // tag battle: only ask the player when YOUR slot needs an action (partner-only requests are answered by the partner AI)
        const ours = asksUs(battle, line);
        c1 = toChoice(battle, ours ? (line.policy(makeCtx(battle, mem)) || []) : [], pending);
      }
      if (r2 && !r2.wait) c2 = r2.forceSwitch ? aiSwitchChoices(battle, mem, line, pending) : aiMoveChoices(battle, mem, line);
      if (c1 === null && c2 === null) break;
      if (c2 !== null && !battle.choose('p2', c2)) throw new Error(`invalid AI choice "${c2}" turn ${battle.turn}` + (battle.p2.choice && battle.p2.choice.error ? ` (${battle.p2.choice.error})` : ""));
      if (c1 !== null && !battle.choose('p1', c1)) throw new Error(`invalid player choice "${c1}" turn ${battle.turn}`);
    }
  } catch (e) { e.battleLog = battle.log; e.decisions = mem.decisions; throw e; } finally { Math.random = oldRandom; }
  const fainted = battle.p1.pokemon.filter(p => !alive(p) && !isNpc(p)).map(p => p.set.handle || p.species.name);
  const partnerFainted = battle.p1.pokemon.filter(p => !alive(p) && isNpc(p)).map(p => p.set.handle);
  const pmem = {}; for (const [k, v] of Object.entries(mem)) if (!['warnings', 'notes', 'decisions', 'bugs', 'lastPartner'].includes(k)) pmem[k] = v;
  return {win: battle.winner === 'Player', fainted, partnerFainted, turns: battle.turn, log: battle.log, decisions: mem.decisions, mem: pmem,
    warnings: [...mem.warnings], bugs: [...mem.bugs], notes: mem.notes,
    p1State: battle.p1.pokemon.map(p => ({handle: p.set.handle || p.species.name, hp: p.hp, status: p.status, item: p.item ? p.getItem().name : ''}))};
}

// compact trace with the AI's decisions interleaved after each |turn| line
function trace(log, decisions = []) {
  log = require('./logtags')(log);   // BUG-853/854
  const keep = /^\|(move|switch|drag|-damage|-heal|faint|-crit|-miss|cant|-status|-curestatus|-boost|-unboost|-enditem|-activate|-start|-end|-supereffective|-resisted|-immune|turn|win|-message|-ability|-fail)\|/;
  const out = [];
  const byTurn = {};
  for (const d of decisions) { const t = +/^T(\d+)/.exec(d)[1]; (byTurn[t] = byTurn[t] || []).push(d); }
  let lastTurn = 0;
  const flushSwitches = t => (byTurn[t] || []).filter(d => /switch-in/.test(d)).forEach(d => out.push('   ai: ' + d));
  log.forEach((l, i) => {
    if (!keep.test(l) || l === log[i - 1]) return;
    const m = /^\|turn\|(\d+)/.exec(l);
    if (m) {
      flushSwitches(lastTurn);    // post-KO switch decisions made at the end of the previous turn
      lastTurn = +m[1];
      out.push(l.replace(/^\|/, '').replace(/\|/g, ' '));
      (byTurn[lastTurn] || []).filter(d => !/switch-in/.test(d)).forEach(d => out.push('   ai: ' + d));
      return;
    }
    out.push(require('./statnames').annotate(l.replace(/\|\[from\]/g, ' from ').replace(/^\|/, '').replace(/\|/g, ' ')));
  });
  flushSwitches(lastTurn);
  return out.join('\n');
}

function deathPhases(log) {
  const out = {}; const foe = {a: '?', b: '?'};
  for (const l of log) {
    const m = /^\|(switch|drag|replace)\|p2([ab]): [^|]*\|([^,|]+)/.exec(l);
    if (m) foe[m[2]] = m[3];
    const f = /^\|faint\|p1[ab]: (.+)$/.exec(l);
    if (f) { const k = `${foe.a}+${foe.b} > ${f[1]}`; out[k] = (out[k] || 0) + 1; }
  }
  return out;
}

function prepare(line) {
  line._p1 = S.playerSets(line.party, line.realBox || process.env.RNB_REALBOX);
  const sets = S.trainerSets(line.trainer);
  const bt = D.battleType(line.trainer);
  line._kind = bt.kind;
  if (bt.kind === 'tag') {
    const pn = TAG_PARTNER[line.trainer];
    if (!pn) throw new Error('tag battle without a known NPC partner: ' + line.trainer);
    const pnick = (/^Trainer (\S+)/.exec(pn) || [null, 'NPC'])[1];
    const ps = S.trainerSets(pn).map(x => Object.assign(x, {npcPartner: true, handle: pnick + '-' + x.species, gender: 'M'}));
    const ours = line._p1;
    if (ours.length > 3) throw new Error('tag battle: bring at most 3');
    // Showdown leads with party slots 0/1: [your lead, partner lead, your 2nd, your 3rd, partner 2nd, partner 3rd]
    line._p1 = [ours[0], ps[0], ...ours.slice(1), ...ps.slice(1)];
    line._tag = true;
    if (TAG_ENEMY2[line.trainer]) {   // two-trainer enemy side: [t1 lead, t2 lead, t1 rest, t2 rest]; per-trainer refills
      const t1 = sets, t2 = S.trainerSets(TAG_ENEMY2[line.trainer]);
      line._p2 = [t1[0], t2[0], ...t1.slice(1), ...t2.slice(1)];
      const t1set = new Set(t1);
      line._p2order = [...t1, ...t2];
      line._isT1 = s => t1set.has(s);
    } else { line._p2 = sets; line._p2order = null; line._isT1 = null; }
    return line;
  }
  if (bt.kind === 'two-trainer double') {
    const doc = D.docEntryFor(line.trainer);
    const split = line.split || (doc && doc.split);
    if (!split) throw new Error('two-trainer double: unknown split (set line.split)');
    // Showdown leads with party slots 0/1: order = [t1 lead, t2 lead, t1 rest, t2 rest]; _split keeps trainer membership
    let t1 = sets.slice(0, split), t2 = sets.slice(split);
    // 'Left guy' bug (bug_list.md): the two trainers' battle positions come out swapped; --left-guy in step2 (2026-10-13 r129_chase agent)
    if (line.leftGuy) [t1, t2] = [t2, t1];
    line._p2 = [t1[0], t2[0], ...t1.slice(1), ...t2.slice(1)];
    const t1set = new Set(t1);
    // membership by index in the fixed order array: map each set to trainer via t1set
    line._p2order = [...t1, ...t2];
    line._isT1 = s => t1set.has(s);
  } else { line._p2 = sets; line._p2order = null; line._isT1 = null; }
  return line;
}

function run(line, n = 100, opts = {}) {
  prepare(line);
  const R = require('./rnbmod');
  const unsup = R.unsupportedIn([...line._p1, ...line._p2]);
  const stats = {n, wins: 0, anyDeath: 0, coreDeath: 0, trueCore: 0, deaths: {}, phase: {}, turns: 0, warnings: new Map(), bugs: new Map(), fails: [], branches: {}, branchDeaths: {}};
  const CORE = line.core || S.DEFAULT_CORE;
  const start = opts.start || 0;
  for (let i = start; i < start + n; i++) {
    const seed = [i + 1, 7, 13, 101 + (opts.seedOffset || 0)];
    let r;
    try { r = runOne(line, seed); } catch (e) { r = {error: e.message, win: false, fainted: ['<error>'], log: e.battleLog || [], decisions: e.decisions || [], warnings: [], bugs: []}; }
    if (r.win) stats.wins++;
    if (r.fainted.some(f => !(line.expendable || []).includes(f))) stats.coreDeath++;
    if (r.fainted.length) { stats.anyDeath++; r.fainted.forEach(f => stats.deaths[f] = (stats.deaths[f] || 0) + 1); }
    if (r.fainted.some(f => CORE.includes(f))) stats.trueCore++;
    for (const [k, v] of Object.entries(deathPhases(r.log || []))) stats.phase[k] = (stats.phase[k] || 0) + v;
    stats.turns += r.turns || 0;
    const br = (r.mem && r.mem.branch) || '-'; stats.branches[br] = (stats.branches[br] || 0) + 1;
    for (const f of r.fainted) { const k = br + ': ' + f; stats.branchDeaths[k] = (stats.branchDeaths[k] || 0) + 1; }
    r.warnings.forEach(w => stats.warnings.set(w, (stats.warnings.get(w) || 0) + 1));
    (r.bugs || []).forEach(w => { const k = w.replace(/\(.*\)/, '').trim(); stats.bugs.set(k, (stats.bugs.get(k) || 0) + 1); });
    if ((r.fainted.length || !r.win) && stats.fails.length < (opts.keepFails || 20)) stats.fails.push({seed, error: r.error, fainted: r.fainted, branch: r.mem && r.mem.branch, trace: trace(r.log, r.decisions)});
    if (opts.onBattle) opts.onBattle(r, seed);
  }
  return {stats, unsupported: unsup};
}

module.exports = {run, runOne, prepare, trace, deathPhases, toCalc, fieldOf, aiMoveChoices, aiMoveOdds, aiSwitchChoices, makeCtx, toChoice, rnbRules, ownerHooks, refillHooks, tagHooks, asksUs, oursLeft, TAG_PARTNER, TAG_PARTNER_SEND, TAG_ENEMY2, TAG_LEAD, alive};
