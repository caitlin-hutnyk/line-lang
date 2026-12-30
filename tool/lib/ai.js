// Run & Bun AI model (AI Document 1.07 by Croven + Tantei7 FAQ + bug list).
// Monte-Carlo simulation of the AI's move scoring (singles & doubles) and the post-KO switch-in scoring, or, with state.exact /
// opts.exact, the exact odds: every outcome of the AI's random draws enumerated with its probability (tool/lib/aiexact.js).
// Everything the model is unsure about is pushed into `notes` so the output is honest about it.
'use strict';
const D = require('./data');
const E = require('./engine');
const M = require('./mons');
const {calc, gen, toID} = D;
// The AI's random draws (the ROM's Random() inside its scoring). Sampled from Math.random (the checker runs it on a fixed stream), or,
// while RNG.x is set, answered by an explorer that enumerates every outcome with its probability (exact odds: tool/lib/aiexact.js).
// rBelow(p) = Math.random() < p; rIndex(n) = (Math.random() * n) | 0; rPick(a, n) = a[rIndex(n)] (the explorer branches on its distinct values)
const RNG = {x: null};
const rBelow = p => (RNG.x ? RNG.x.below(p) : Math.random() < p);
const rIndex = n => (RNG.x ? RNG.x.index(n) : (Math.random() * n) | 0);
const rPick = (a, n) => (RNG.x ? RNG.x.pick(a, n) : a[(Math.random() * n) | 0]);
const EX = require('./aiexact');
// Exact mode with whole distributions (RNG.x.dist, aiexact.js): a roll that only matters through a maximum or a threshold test is drawn as
// that maximum / test with its exact probability, so outcomes that act alike are one branch (rolls of different moves, views and targets
// are independent draws). aiexact's naive explorer offers no dist: every roll is drawn and enumerated (brute force, the same numbers).
const exactDraws = () => !!(RNG.x && RNG.x.dist);
const rDist = os => RNG.x.dist(os);   // os = [{v, w}]
const valDist = (a, n) => { const m = new Map(); for (let k = 0; k < n; k++) m.set(a[k], (m.get(a[k]) || 0) + 1 / n); return m; };   // rPick(a, n)'s values
const pOf = (m, f) => { let p = 0; for (const [v, w] of m) if (f(v)) p += w; return p; };
const rPickTest = (a, n, f) => (exactDraws() ? rBelow(pOf(valDist(a, n), f)) : f(rPick(a, n)));   // = f(rPick(a, n))
const rollGE = (roll, i, T) => (roll.ge ? roll.ge(i, T) : roll[i] >= T);   // roll[i] >= T on pipelineTrial's roll vector (exact mode: a lazy roll)

// ---------------- ROM move table (gBattleMoves 0x3b0c5c, exported to rom_moves.json: effect, power, chance, target...) ----------------
const ROM_MOVES = (() => { const o = {}; for (const [n, r] of Object.entries(require('./rom_moves.json'))) if (!n.includes('#')) o[toID(n)] = r; return o; })();
function romMove(name) { const id = toID(name || ''); return ROM_MOVES[id] || (/^hiddenpower/.test(id) ? ROM_MOVES.hiddenpower : null); }
function romEffect(name) { const r = romMove(name); return r ? r.effect : null; }
function hasEffect(p, eff) { return p.moves.some(x => romEffect(x.name) === eff); }

// ---------------- move classification ----------------
const set = a => new Set(a.map(toID));
// (the old NOT_ROLLED / NO_KILL_CHECK lists are replaced by the ROM tables: ROM_IGNORED (GetMoveDamageResult) and NO_FAINT (TryToFaint))
const TRAPPING = set(['Whirlpool', 'Fire Spin', 'Sand Tomb', 'Magma Storm', 'Infestation', 'Bind', 'Wrap', 'Clamp', 'Snap Trap', 'Thunder Cage']);
const BOOM = set(['Explosion', 'Self-Destruct', 'Misty Explosion']);
const MOXIE_LIKE = ['Moxie', 'Beast Boost', 'Chilling Neigh', 'Grim Neigh', 'As One (Glastrier)', 'As One (Spectrier)'];
const PROTECTS = set(['Protect', 'Detect', "King's Shield", 'Spiky Shield', 'Baneful Bunker', 'Obstruct', 'Defend Order']);
const GENERAL_SETUP = set(['Power-Up Punch', 'Swords Dance', 'Howl', 'Stuff Cheeks', 'Barrier', 'Acid Armor', 'Iron Defense', 'Withdraw', 'Amnesia',
  'Cotton Guard', 'Charge Beam', 'Tail Glow', 'Nasty Plot', 'Cosmic Power', 'Bulk Up', 'Calm Mind', 'Dragon Dance', 'Coil',
  'Hone Claws', 'Quiver Dance', 'Shift Gear', 'Shell Smash', 'Growth', 'Work Up', 'Curse', 'No Retreat',
  'Harden', 'Stockpile', 'Sharpen', 'Meditate', 'Defend Order']);
// ROM: Nasty Plot/Tail Glow/Work Up/Growth use RNB_OffensiveSetupScore like Swords Dance (the doc's '+1 no 3HKO / +1 faster' is a
// pointer bug = no-op, cmp_viability_3 #1). Curse (non-Ghost) = Bulk Up logic. Withdraw/Amnesia/Stuff Cheeks = DefensiveSetupScore.
const OFFENSIVE_SETUP = set(['Dragon Dance', 'Shift Gear', 'Swords Dance', 'Howl', 'Sharpen', 'Meditate', 'Hone Claws', 'Growth', 'Tail Glow', 'Nasty Plot', 'Work Up']);
const DEFENSIVE_SETUP = set(['Acid Armor', 'Barrier', 'Cotton Guard', 'Harden', 'Iron Defense', 'Stockpile', 'Cosmic Power', 'Defend Order', 'Withdraw', 'Amnesia', 'Stuff Cheeks']);
const SPECIAL_SETUP = set([]);
const HYBRID_SETUP = set(['Coil', 'Bulk Up', 'Calm Mind', 'Quiver Dance', 'No Retreat', 'Curse']);
const SPEED_SETUP = set(['Agility', 'Rock Polish', 'Autotomize']);
const RECOVERY = set(['Recover', 'Slack Off', 'Heal Order', 'Soft-Boiled', 'Roost', 'Strength Sap', 'Milk Drink', 'Shore Up']);
const SUN_RECOVERY = set(['Morning Sun', 'Synthesis', 'Moonlight']);
const PARA_MOVES = set(['Thunder Wave', 'Stun Spore', 'Glare', 'Nuzzle', 'Zap Cannon']);
const SLEEP_MOVES = set(['Yawn', 'Dark Void', 'Sing', 'Grass Whistle', 'Hypnosis', 'Sleep Powder', 'Spore', 'Lovely Kiss', 'Sweet Kiss_x']);
const POISON_MOVES = set(['Toxic', 'Poison Powder', 'Poison Gas', 'Toxic Thread']);
const HAZARDS = set(['Stealth Rock', 'Spikes', 'Toxic Spikes']);
// Field-dependent priority the move table can't hold: Grassy Glide is +1 for a grounded user in Grassy Terrain
// (found in the R118 Dalton play-test, 2026-10-04: the sim gave it priority, ./rnb ai did not).
// ROM GetMovePriority 0x0803d454 (used by the TryToFaint kill bonus, the +11 rule and AI_WhoStrikesFirst): Gale Wings +1 for
// Flying moves with NO HP check, Prankster +1 for status moves, Triage +3 for healing moves, Grassy Glide +1 (grounded, Grassy).
function fieldInfo(info, user, f) {
  if (!info) return info;
  let pr = info.priority || 0;
  if (info.id === 'grassyglide' && f && f.terrain === 'Grassy' && isGrounded(user, f)) pr += 1;
  if (user && user.hasAbility('Gale Wings') && info.type === 'Flying') pr += 1;
  if (user && user.hasAbility('Prankster') && info.category === 'Status') pr += 1;
  if (user && user.hasAbility('Triage') && info.flags && info.flags.heal) pr += 3;
  return pr === (info.priority || 0) ? info : Object.assign({}, info, {priority: pr});
}
const TERRAIN_MOVES = {electricterrain: 'Electric', psychicterrain: 'Psychic', grassyterrain: 'Grassy', mistyterrain: 'Misty'};
const SOUND_BYPASS = 'sound';

// Natural Gift with a non-berry item / no item: CalcMoveBasePower 0x0804fe54 reads gNaturalGiftTable (0x083ae550, 4-byte entries
// [type, power]) at index item - 0x201 with no bounds check -> whatever ROM bytes lie there (extracted from the ROM per item id; most
// items read 16:Normal; no item = [Normal, 0] -> 0 BP -> simulatedDmg 1). Keys 'power:type'; '' = no item. Items whose garbage type byte is not a
// type (24 items) keep their power with type Normal (the ROM's type-chart read is out of bounds too); calc-unknown / duplicate item names
// are left out (-> the default entry).
const NG_DEFAULT = '16:Normal';
const NG_OOB = {
  '32:Normal': ["Absolite", "Adamant Orb", "Blastoisinite", "Blazikenite", "Bug Memory", "Cameruptite", "Charizardite X", "Chill Drive", "Choice Scarf", "Choice Specs", "Deep Sea Tooth", "Electric Memory", "Fightinium Z", "Fire Gem", "Fire Stone", "Flame Plate", "Flying Gem", "Grass Gem", "Ice Gem", "Icium Z", "Latiasite", "Light Ball", "Luminous Moss", "Lustrous Orb", "Lycanium Z", "Manectite", "Mewtwonite X", "Never-Melt Ice", "Normalium Z", "Old Amber", "Poison Barb", "Power Lens", "Power Weight", "Psychic Seed", "Quick Powder", "Rare Bone", "Sachet", "Sail Fossil", "Sceptilite", "Sea Incense", "Shiny Stone", "Snowball", "Soul Dew", "Spell Tag", "Steel Memory", "Sweet Apple", "Tapunium Z", "Tyranitarite", "Whipped Dream", "Zap Plate"],
  '0:Normal': ["", "Adrenaline Orb", "Assault Vest", "Beast Ball", "Berry Juice", "Dive Ball", "Dragon Scale", "Dream Ball", "Dusk Ball", "Fast Ball", "Friend Ball", "Great Ball", "Heal Ball", "Heavy Ball", "King's Rock", "Love Ball", "Lure Ball", "Luxury Ball", "Master Ball", "Moon Ball", "Nest Ball", "Net Ball", "Park Ball", "Poke Ball", "Protective Pads", "Repeat Ball", "Root Fossil", "Safari Ball", "Safety Goggles", "Scope Lens", "Star Sweet", "Terrain Extender", "Timer Ball", "Ultra Ball", "Wide Lens"],
  '8:Normal': ["Aerodactylite", "Aloraichium Z", "Altarianite", "Ampharosite", "Audinite", "Banettite", "Charizardite Y", "Choice Band", "Damp Rock", "Deep Sea Scale", "Fighting Gem", "Gengarite", "Ghost Gem", "Grass Memory", "Incinium Z", "Leaf Stone", "Magmarizer", "Mimikium Z", "Moon Stone", "Poison Gem", "Primarium Z", "Psychium Z", "Reaper Cloth", "Shell Bell", "Slowbronite", "Water Memory", "Water Stone"],
  '0:Flying': ["Destiny Knot", "Eviolite", "Grip Claw", "Iron Ball", "Light Clay", "Power Herb", "Red Card", "Shed Shell", "Wise Glasses", "Zoom Lens"],
  '4:Normal': ["Big Root", "Black Sludge", "Focus Band", "Focus Sash", "Lagging Tail", "Life Orb", "Metronome", "Sticky Barb"],
  '0:Fighting': ["Level Ball", "Mental Herb", "Rocky Helmet", "Sport Ball"],
  '1:Fighting': ["Cherish Ball", "Premier Ball", "Quick Ball"],
  '3:Normal': ["Air Balloon", "Float Stone", "Razor Fang"],
  '2:Normal': ["Muscle Band", "Ring Target"],
  '0:Steel': ["Leftovers"],
  '3:Bug': ["Expert Belt"],
  '0:Ground': ["Razor Claw"],
  '150:Ground': ["Binding Band"],
  '80:Dragon': ["Eject Button"],
  '20:Normal': ["Weakness Policy"],
  '255:Normal': ["Throat Spray"],
  '120:Normal': ["Eject Pack"],
  '200:Normal': ["Blunder Policy"],
  '40:Normal': ["Room Service"],
};
function naturalGiftOOB(item) { for (const [k, v] of Object.entries(NG_OOB)) if (v.includes(item || '')) return k.split(':'); return NG_DEFAULT.split(':'); }

// ---------------- helpers ----------------
// R3-01: high crit ratio = the ROM move flag (gBattleMoves flags 0x40, CalcCritChanceStage), not the Showdown critRatio
// (R&B Sky Attack has no high-crit flag: harness R8202.653 Focus Energy Hypno Sky Attack simdmg 74-88 = no crit)
function highCrit(mv) { const r = romMove(mv.name); return r ? !!(r.flags & 0x40) : (mv.critRatio || 1) >= 2; }
function critStage(att, mv) {
  let s = highCrit(mv) ? 1 : 0;
  if (att.hasAbility('Super Luck')) s += 1;
  if (att.hasItem('Scope Lens', 'Razor Claw')) s += 1;
  if (att.hasItem('Leek', 'Stick') && /Farfetch|Sirfetch/.test(att.name)) s += 2;
  if (att.hasItem('Lucky Punch') && att.named('Chansey')) s += 2;
  if (att.meta && att.meta.focusEnergy) s += 2;
  return s;
}
// a guaranteed crit (guaranteedCrit) needs one of these on the attacker, the move or the field state handed in: anything a pivot-less
// scoreMoves may skip (escapeBlocked) has none of them, so it would not have drawn a random number. Conservative: any sign = do the work.
const CRIT_ITEMS = ['Scope Lens', 'Razor Claw', 'Leek', 'Stick', 'Lucky Punch'], LAZY_ESCAPE = {on: process.env.RNB_AI_LAZY_ESCAPE !== '0'};
function critSign(mons, vols) {
  if (vols && (vols.includes('focusenergy') || vols.includes('laserfocus'))) return true;
  for (const p of mons) {
    if (!p) continue;
    if (p.meta && (p.meta.focusEnergy || p.meta.laserFocus)) return true;
    if (p.hasAbility('Super Luck', 'Merciless') || CRIT_ITEMS.some(i => p.hasItem(i))) return true;
    for (const m of p.moves || []) { const i = D.moveInfo(m.name); if (i && i.willCrit) return true; }
  }
  return false;
}
function guaranteedCrit(att, def, moveName) {
  const mv = D.moveInfo(moveName);
  if (!mv || mv.category === 'Status') return false;
  if (def.hasAbility('Battle Armor', 'Shell Armor', 'Magma Armor')) return false;
  if (mv.willCrit || (att.meta && att.meta.laserFocus)) return true;
  if (att.hasAbility('Merciless') && def.hasStatus('psn', 'tox')) return true;
  return critStage(att, mv) >= 3;
}
function effectiveness(mv, def, f) {
  let e = 1;
  for (const t of def.types) {
    let x = (gen.types.get(toID(mv.type)).effectiveness || {})[t]; if (x === undefined) x = 1;
    if (x > 1 && t === 'Flying' && f && f.weather === 'Strong Winds' && !f.airLock) x = 1;   // R3-41 Delta Stream: SE into Flying -> neutral (X32.effz.5472 high-crit SE +1 not given)
    e *= x;
  }
  return e;
}
function isGrounded(p, f) {
  return E.util.isGrounded(p, E.makeField(f));
}

// DOUBLES ONLY (f.spread set by scoreMovesDoubles / the doubles sim; singles never sets it, so singles is untouched):
// the game's spread modifier (0.75) depends on how many targets the move has ALIVE (GetMoveTargetCount). With < 2 live
// targets the damage is full, so compute that case with a Singles field. f.spread = {ai: n AI actives, player: n player actives}.
// R&B move targets (ROM table; w3 cluster 4): Avalanche / Ominous Wind hit both foes, Photon Geyser foes + ally, Core Enforcer one target --
// the ROM target decides spread, not the dex
function romSpreadTarget(mv) { const t = ((D.ROM_MOVES[mv.id] || {}).target); return t === undefined ? null : t & 0x20 ? 'allAdjacent' : t & 0x08 ? 'allAdjacentFoes' : 'single'; }
function spreadField(f, mv, att, def) {
  const rt = romSpreadTarget(mv);
  const spread = rt ? rt !== 'single' : mv.isSpread;
  if (!f || f.gameType !== 'Doubles' || !f.spread || !spread) return f;
  if (rt && rt !== 'single' && rt !== mv.target) mv = Object.assign({}, mv, {target: rt});
  // ROM GetMoveTargetCount 0x0804f378 (cmp_doubles 1d), used for the AI's damage view: BOTH = alive(def) + alive(P(def));
  // FOES_AND_ALLY adds alive(P(atk)); P(b) = battler 1 for every b except P(2) = 0 (Follow Me edge ignored). Battlers: your left 0,
  // your right 2, AI slot 0 = 1, AI slot 1 = 3. Needs meta.battler on both mons (scoreMovesDoubles sets it) + f.spread.alive.
  const A = f.spread.alive, ab = att && att.meta && att.meta.battler, db = def && def.meta && def.meta.battler;
  if (A && ab !== undefined && db !== undefined) {
    const P = b => (b !== 2 ? 1 : 0);
    const n = (A[db] ? 1 : 0) + (A[P(db)] ? 1 : 0) + (mv.target === 'allAdjacent' ? (A[P(ab)] ? 1 : 0) : 0);
    return n < 2 ? Object.assign({}, f, {noSpread: true}) : f;
  }
  const mine = att.meta && att.meta.side === 'ai' ? 'ai' : 'player', other = mine === 'ai' ? 'player' : 'ai';
  const n = f.spread[other] + (mv.target === 'allAdjacent' ? Math.max(0, f.spread[mine] - 1) : 0);
  // R2-D4: one target -> no x0.75, but the battle is still a double: screens stay at the doubles 0xA8F (CalcFinalDmg 0x08051d88 tests
  // gBattleTypeFlags & DOUBLE, not the number of mons). Was gameType 'Singles' (screens x0.5; w1b D678 Blizzard 163 vs ROM 215).
  return n < 2 ? Object.assign({}, f, {noSpread: true}) : f;
}

// Damage as the AI sees it. mode: 'battle' (in-battle move choice, Skill Link respected) or 'switch'
// (post-KO switch AI: 2-5 hit moves always 3 hits, Rollout 480 BP, crit only if guaranteed).
// R2-M1: abilities GetBattlerAbility ignores under a live Mold Breaker bypass (ROM table sAbilitiesAffectedByMoldBreaker 0x083adbe5)
const MB_BREAKABLE = new Set(['Battle Armor', 'Sturdy', 'Damp', 'Limber', 'Sand Veil', 'Volt Absorb', 'Water Absorb', 'Oblivious', 'Insomnia', 'Immunity',
  'Flash Fire', 'Shield Dust', 'Own Tempo', 'Suction Cups', 'Wonder Guard', 'Levitate', 'Clear Body', 'Lightning Rod', 'Inner Focus', 'Magma Armor',
  'Water Veil', 'Soundproof', 'Thick Fat', 'Keen Eye', 'Hyper Cutter', 'Sticky Hold', 'Marvel Scale', 'Vital Spirit', 'White Smoke', 'Shell Armor',
  'Tangled Feet', 'Motor Drive', 'Snow Cloak', 'Heatproof', 'Simple', 'Dry Skin', 'Leaf Guard', 'Unaware', 'Filter', 'Storm Drain', 'Solid Rock',
  'Flower Gift', 'Contrary', 'Friend Guard', 'Heavy Metal', 'Light Metal', 'Multiscale', 'Telepathy', 'Overcoat', 'Big Pecks', 'Wonder Skin',
  'Magic Bounce', 'Sap Sipper', 'Aroma Veil', 'Flower Veil', 'Fur Coat', 'Bulletproof', 'Sweet Veil', 'Water Bubble', 'Disguise', 'Queenly Majesty',
  'Fluffy', 'Dazzling', 'Mirror Armor', 'Punk Rock', 'Ice Scales', 'Ice Face', 'Pastel Veil', 'Hunger Switch']);
const MB_TYPE = ['Mold Breaker', 'Teravolt', 'Turboblaze'];
const NG_BANNED = new Set(['Multitype', 'Zen Mode', 'Stance Change', 'Power Construct', 'Schooling', 'RKS System', 'Shields Down', 'Comatose', 'Disguise', 'Gulp Missile', 'Ice Face', 'As One (Glastrier)', 'As One (Spectrier)']);
// R3-20: ROM fling power per item (gItems flingPower, docs/rom_re/tables/rom_items.tsv col 7) -- the calc's item table lacks many
const ROM_FLING = (() => { const o = {}; try { for (const l of require('fs').readFileSync(require('path').join(__dirname, '../../data/rom/rom_items.tsv'), 'utf8').trim().split('\n').slice(1)) {
  const c = l.split('\t'); o[toID(c[2])] = +c[6]; } } catch (e) {} o.utilityumbrella = o.utilumbrella; o.heavydutyboots = o.hdutyboots; o.terrainextender = o.terextender; return o; })();
// R2-V52: items with fling power 0 in the ROM (0x08053370 over every item id)
const FLING_ZERO = new Set(["Poke Ball", "Great Ball", "Ultra Ball", "Master Ball", "Premier Ball", "Heal Ball", "Net Ball", "Nest Ball", "Dive Ball", "Dusk Ball", "Timer Ball", "Quick Ball", "Repeat Ball", "Luxury Ball", "Level Ball", "Lure Ball", "Moon Ball", "Friend Ball", "Love Ball", "Fast Ball", "Heavy Ball", "Dream Ball", "Safari Ball", "Sport Ball", "Park Ball", "Beast Ball", "Cherish Ball", "Rusted Sword", "Rusted Shield", "Red Orb", "Blue Orb", "Normal Gem", "Fire Gem", "Water Gem", "Electric Gem", "Grass Gem", "Ice Gem", "Fighting Gem", "Poison Gem", "Ground Gem", "Flying Gem", "Psychic Gem", "Bug Gem", "Rock Gem", "Ghost Gem", "Dragon Gem", "Dark Gem", "Steel Gem", "Fairy Gem", "Normalium Z", "Firium Z", "Waterium Z", "Electrium Z", "Grassium Z", "Icium Z", "Fightinium Z", "Poisonium Z", "Groundium Z", "Flyinium Z", "Psychium Z", "Buginium Z", "Rockium Z", "Ghostium Z", "Dragonium Z", "Darkinium Z", "Steelium Z", "Fairium Z", "Pikanium Z", "Eevium Z", "Snorlium Z", "Mewnium Z", "Decidium Z", "Incinium Z", "Primarium Z", "Lycanium Z", "Mimikium Z", "Kommonium Z", "Tapunium Z", "Solganium Z", "Lunalium Z", "Marshadium Z", "Aloraichium Z", "Pikashunium Z"]);
const formItem = p => (/Plate$/.test(p.item || '') && /^Arceus/.test(p.name)) || (/Memory$/.test(p.item || '') && /^Silvally/.test(p.name)) || (/Drive$/.test(p.item || '') && /^Genesect/.test(p.name)) || (p.item === 'Griseous Orb' && /^Giratina/.test(p.name));
// R2-D8: ROM base friendship of every species that is not 70 (gSpeciesInfo byte +20)
const BASE_FRIENDSHIP = {"clefairy":140,"clefable":140,"chansey":140,"articuno":35,"zapdos":35,"moltres":35,"dratini":35,"dragonair":35,"dragonite":35,"mewtwo":0,"mew":100,"cleffa":140,"umbreon":35,"murkrow":35,"misdreavus":35,"sneasel":35,"houndour":35,"houndoom":35,"blissey":140,"raikou":35,"entei":35,"suicune":35,"larvitar":35,"pupitar":35,"tyranitar":35,"lugia":0,"hooh":0,"celebi":100,"ralts":35,"kirlia":35,"gardevoir":35,"sableye":35,"aron":35,"lairon":35,"aggron":35,"carvanha":35,"sharpedo":35,"cacnea":35,"cacturne":35,"shuppet":35,"banette":35,"duskull":35,"dusclops":35,"absol":35,"bagon":35,"shelgon":35,"salamence":35,"beldum":35,"metang":35,"metagross":35,"regirock":35,"regice":35,"registeel":35,"latias":90,"latios":90,"kyogre":0,"groudon":0,"rayquaza":0,"jirachi":100,"deoxys":0,"luxio":100,"pachirisu":100,"ambipom":100,"buneary":0,"lopunny":140,"mismagius":35,"honchkrow":35,"happiny":140,"chatot":35,"croagunk":100,"weavile":35,"leafeon":35,"glaceon":35,"gallade":35,"dusknoir":35,"uxie":140,"mesprit":140,"azelf":140,"dialga":0,"palkia":0,"heatran":100,"regigigas":0,"giratina":0,"cresselia":100,"darkrai":0,"shaymin":100,"arceus":0,"victini":100,"scraggy":35,"axew":35,"fraxure":35,"haxorus":35,"pawniard":35,"bisharp":35,"vullaby":35,"mandibuzz":35,"deino":35,"zweilous":35,"hydreigon":35,"cobalion":35,"terrakion":35,"virizion":35,"tornadus":90,"thundurus":90,"reshiram":0,"zekrom":0,"landorus":90,"kyurem":0,"keldeo":35,"meloetta":100,"genesect":0,"goomy":35,"sliggoo":35,"goodra":35,"xerneas":0,"yveltal":0,"zygarde":0,"hoopa":100,"volcanion":100,"typenull":0,"silvally":0,"cosmog":0,"cosmoem":0,"solgaleo":0,"lunala":0,"nihilego":0,"buzzwole":0,"pheromosa":0,"xurkitree":0,"celesteela":0,"kartana":0,"guzzlord":0,"necrozma":0,"magearna":0,"marshadow":0,"poipole":0,"naganadel":0,"stakataka":0,"blacephalon":0,"zeraora":0,"meltan":0,"melmetal":0,"indeedee":140,"zacian":0,"zamazenta":0,"eternatus":0,"zarude":0,"regieleki":35,"regidrago":35,"glastrier":35,"spectrier":35,"calyrex":100,"sneasler":35,"enamorus":90,"mewtwomegax":0,"mewtwomegay":0,"houndoommega":35,"tyranitarmega":35,"gardevoirmega":35,"sableyemega":35,"aggronmega":35,"sharpedomega":35,"banettemega":35,"absolmega":35,"salamencemega":35,"metagrossmega":35,"latiasmega":90,"latiosmega":90,"lopunnymega":140,"gallademega":35,"rayquazamega":0,"kyogreprimal":0,"groudonprimal":0,"articunogalar":35,"zapdosgalar":35,"moltresgalar":35,"sneaselhisui":35,"sliggoohisui":35,"goodrahisui":35,"deoxysattack":0,"deoxysdefense":0,"deoxysspeed":0,"dialgaorigin":0,"palkiaorigin":0,"giratinaorigin":0,"shayminsky":100,"arceusfighting":0,"arceusflying":0,"arceuspoison":0,"arceusground":0,"arceusrock":0,"arceusbug":0,"arceusghost":0,"arceussteel":0,"arceusfire":0,"arceuswater":0,"arceusgrass":0,"arceuselectric":0,"arceuspsychic":0,"arceusice":0,"arceusdragon":0,"arceusdark":0,"arceusfairy":0,"tornadustherian":90,"thundurustherian":90,"landorustherian":90,"enamorustherian":90,"kyuremwhite":0,"kyuremblack":0,"keldeoresolute":35,"meloettapirouette":100,"genesectdouse":0,"genesectshock":0,"genesectburn":0,"genesectchill":0,"zygarde10":0,"zygardecomplete":0,"hoopaunbound":100,"silvallyfighting":0,"silvallyflying":0,"silvallypoison":0,"silvallyground":0,"silvallyrock":0,"silvallybug":0,"silvallyghost":0,"silvallysteel":0,"silvallyfire":0,"silvallywater":0,"silvallygrass":0,"silvallyelectric":0,"silvallypsychic":0,"silvallyice":0,"silvallydragon":0,"silvallydark":0,"silvallyfairy":0,"necrozmaduskmane":0,"necrozmadawnwings":0,"necrozmaultra":0,"indeedeef":140,"zaciancrowned":0,"zamazentacrowned":0,"eternatuseternamax":0,"zarudedada":0,"calyrexice":100,"calyrexshadow":100};
function friendshipOf(p) { const f = p.meta && p.meta.friendship; if (f !== undefined && f !== null) return f; const b = BASE_FRIENDSHIP[toID(p.name)]; return b !== undefined ? b : 70; }
// R2-D1 helper: engine-resolved type / base power of the type-changing moves the calc resolves internally (calc gen789.js:66-120 rules).
function dynMoveType(att, mv, f) {
  f = f || {};
  const w = f.weather || '', t = f.terrain || '', umb = att.hasItem('Utility Umbrella');
  if (mv.id === 'weatherball') {
    const ty = /Sun/.test(w) && !umb ? 'Fire' : /Rain/.test(w) && !umb ? 'Water' : /Sand/.test(w) ? 'Rock' : /Hail|Snow/.test(w) ? 'Ice' : 'Normal';
    const dbl = w && !/Strong Winds/.test(w) && !(/Sun|Rain/.test(w) && umb);
    return {type: ty, bp: mv.bp * (dbl ? 2 : 1)};
  }
  if (mv.id === 'terrainpulse') {
    // R3-05: the ROM doubles the BP whenever a terrain is up, even for an UNGROUNDED user, while the type change still needs a grounded
    // user (harness R21.2362 Levitate Rotom-Frost in Electric Terrain: simulatedDmg 67-78 = 2 x the no-terrain 34-40, still Normal)
    const g = t && isGrounded(att, f);
    return {type: !g ? 'Normal' : {Electric: 'Electric', Grassy: 'Grass', Misty: 'Fairy', Psychic: 'Psychic'}[t] || 'Normal', bp: mv.bp * (t ? 2 : 1)};
  }
  // (Judgment / Multi-Attack / Techno Blast / Aura Wheel / Raging Bull: their users cannot have Protean / Libero -> not needed here)
  return null;
}

// R3-35 stand-in move for the calc: same category / contact AND spread-ness (ROM target BOTH / FOES_AND_ALLY = 0x28 -> x0.75 in doubles):
// Power Gem / Pound / Rock Throw single target; Swift / Rock Slide spread (X32 Splishy Splash: spread LGPE move lost its x0.75 with R3-18)
function standInName(mv) {
  const spread = (((romMove(mv.name) || {}).target || 0) & 0x28) !== 0;
  if (mv.category === 'Special') return spread ? 'Swift' : 'Power Gem';
  return spread ? 'Rock Slide' : (mv.flags && mv.flags.contact) ? 'Pound' : 'Rock Throw';
}
function viewDamage(att, def, moveName, f, mode, extra = {}) {
  const mv = D.moveInfo(moveName);
  if (!mv) return null;
  f = spreadField(f, mv, att, def);
  // R2-W2: a 0-HP battler (double faint: your fainted mon still in its slot while the AI picks; w1b corpse) keeps hp 0 in gBattleMons, so
  // Overgrow/Blaze/Torrent/Swarm (hp <= max/3) are live and full-HP effects (Multiscale) are off. The calc's Pokemon constructor/clone turns
  // curHP 0 into max HP (pokemon.js:81 'options.curHP || ...'), so every withState copy would revive it -> calced at 1 HP (same pinch /
  // Flail / Brine / Multiscale state as 0; w1b S61.T3.4.0 Overgrow Energy Ball 332 = ROM).
  if (att.originalCurHP === 0) { const m0 = att.meta; att = M.withState(att, {curHP: 1}); att.meta = m0; }
  if (def.originalCurHP === 0) { const m0 = def.meta; def = M.withState(def, {curHP: 1}); def.meta = m0; }
  // ROM AI_CalcDamage view (2026-10-10, diff_switch.md): no Explosion Def-halving (gCurrentMove) unless f.afterExplosion; no
  // Psychic Terrain / Dazzling / Queenly Majesty / Soundproof / Bulletproof blocks; Wonder Guard = 1 per hit; Levitate immune even
  // under Gravity; fixed-damage moves ignore type immunity; Psywave = level; no +1 SpA for Power Herb Meteor Beam.
  const opts = {aiView: true, noMBBoost: true, afterExplosion: !!(f && f.afterExplosion)};
  // fail states the AI does not check (Sky Drop into Flying, Synchronoise, Dream Eater awake, Steel Roller w/o terrain, Poltergeist
  // itemless): AI_CalcDamage computes the hit anyway (w3 grid: Poltergeist 168, Steel Roller 51 where the move would fail)
  opts.aiFails = true;
  { const rt = romSpreadTarget(mv); if (f && f.gameType === 'Doubles' && rt) { const want = rt === 'single' || f.noSpread ? 'normal' : rt; if (want !== mv.target) opts.overrides = Object.assign({}, opts.overrides, {target: want}); } }
  if (f && f.noSpread && !romSpreadTarget(mv) && mv.target !== 'normal') opts.overrides = Object.assign({}, opts.overrides, {target: 'normal'});
  // Mold Breaker / Teravolt / Turboblaze are OFF in the AI's damage view (both directions): the ability bypass needs the attacker to be
  // the current acting battler and gCurrentTurnActionNumber is stale at move selection (w3 cluster A: Mega Gyarados EQ into Latios = 1).
  // (Exception not modelled: turn 1 of a doubles battle right after a singles battle.)
  // R2-D3: RNB_IsAbilityImmuneToMoveType 0x0815eddc (end of AI_CalcDamage) reads the RAW gBattleMons abilities: an attacker with Mold Breaker
  // / Teravolt / Turboblaze is never stopped by Flash Fire / Water Absorb / Dry Skin / Storm Drain / Sap Sipper / Volt Absorb / Motor Drive /
  // Lightning Rod (those are only in this check, not in the effectiveness), while Levitate stays immune (CalcTypeEffectivenessMultiplier uses
  // GetBattlerAbility, whose Mold Breaker bypass is off at selection). Conversely a target whose ability Neutralizing Gas suppresses is
  // still absorb-immune here (raw ability) (w1b D847.0.1: Teravolt Zekrom Bolt Strike into Volt Absorb Lanturn 409, was 1).
  const ABSORB = {Fire: ['Flash Fire'], Water: ['Water Absorb', 'Dry Skin', 'Storm Drain'], Grass: ['Sap Sipper'], Electric: ['Volt Absorb', 'Motor Drive', 'Lightning Rod']};
  const rawMB = att.hasAbility('Mold Breaker', 'Teravolt', 'Turboblaze'), rawDefAb = def.ability;
  const absType = att.hasAbility('Normalize') ? 'Normal' : (((dynMoveType(att, mv, f) || {}).type) || mv.type);   // R3-42 Normalize
  const absorbRaw = (ABSORB[absType] || []).includes(rawDefAb);
  if (rawMB && absorbRaw) { const m0 = def.meta; def = M.withState(def, {ability: 'Illuminate'}); def.meta = m0; }
  // R3-64 (held-out v5r R9502.2690 + ROM probe r366): Thousand Arrows skips the grounding test (FLAG_DMG_UNGROUNDED...), so vs a Levitate target only
  // RNB_IsAbilityImmuneToMoveType stops it -- and a raw Mold Breaker / Teravolt / Turboblaze attacker skips that: it HITS (Earthquake does not)
  if (rawMB && mv.id === 'thousandarrows' && rawDefAb === 'Levitate') { const m0 = def.meta; def = M.withState(def, {ability: 'Illuminate'}); def.meta = m0; }
  // R2-M1: GetBattlerAbility 0x0804b430 Mold Breaker bypass. Live only when the GLOBAL gBattlerAttacker's raw ability is Mold Breaker /
  // Teravolt / Turboblaze (not Gastro-Acided) or the stale gCurrentMove has the ignore-ability flag (gBattleMoves.flags bit 20: Sunsteel
  // Strike / Moongeist Beam / Photon Geyser), AND gBattlerByTurnOrder[gCurrentTurnActionNumber] == gBattlerAttacker, AND
  // gActionsByTurnOrder[gBattlerByTurnOrder[gBattlerAttacker]] == USE_MOVE, AND gCurrentTurnActionNumber < gBattlersCount. Then EVERY
  // breakable ability (ROM table 0x083adbe5, MB_BREAKABLE) reads as none in every calc -- the calc's attacker and target alike, whoever
  // they are. At move selection gCurrentTurnActionNumber == gBattlersCount (end of last turn) -> off (D17); live in mid-turn pickers:
  // the AI's own U-turn / Volt Switch / Flip Turn send-in (acting = the AI slot = the candidate written there) or an Emergency Exit /
  // Eject Button send-in after YOUR hit (acting = your battler). f.mbBypass = true makes it live for this calc (set by the pickers from
  // opts.moldBreaker; callers may set it on the field for other contexts). Crit immunity (Battle/Shell/Magma Armor) stays: raw ability.
  let gcPre = null;
  if (f && f.mbBypass) {
    gcPre = guaranteedCrit(att, def, moveName);
    const brk = p => { if (!MB_BREAKABLE.has(p.ability)) return p; const m0 = p.meta; const q = M.withState(p, {ability: 'Illuminate'}); q.meta = m0; return q; };
    att = brk(att); def = brk(def);
  }
  // R2-D5: Eviolite uses the ROM's CanEvolve 0x080516f8 (CalcDefenseStat 0x08051744); it differs from the calc's nfe flag only for Basculin:
  // R&B Basculin (Red) and Blue-Striped CAN evolve, White-Striped cannot (all 1399 species queried). The calc looks the flag up by the
  // defender's NAME -> swap to a same-stat form name with the ROM's answer (weight / types / stats are carried by the instance)
  // (generator M71.T71.0.0: Eviolite Basculin-Blue took 69 vs calc 111).
  if (def.hasItem('Eviolite') && /^Basculin/.test(def.name)) {
    const romEvo = def.name !== 'Basculin-White-Striped';
    const want = romEvo ? 'Basculin-White-Striped' : 'Basculin';
    if (def.name !== want) { const m0 = def.meta; def = def.clone(); def.name = want; def.meta = m0; }
  }
  const pbReal = att.hasAbility('Parental Bond');
  if (att.hasAbility('Mold Breaker', 'Teravolt', 'Turboblaze') || pbReal) { const m0 = att.meta; att = M.withState(att, {ability: 'Illuminate'}); att.meta = m0; }
  // (Parental Bond: AI_CalcDamage counts ONE hit; its fixed-damage moves are doubled below -- w3 cluster D)
  // Neutralizing Gas on either side: GetBattlerAbility returns ABILITY_NONE for every non-banned ability (1.3 IsNeutralizingGasOnField /
  // IsNeutralizingGasBannedAbility). Done here because engine.js's own NG rule blanks the ability to '' and the calc then falls back to
  // the species' first ability (w1b R744: Neutralizing Gas Weezing still took Water Bubble Liquidation 121 vs ROM 61).
  if (att.hasAbility('Neutralizing Gas') || def.hasAbility('Neutralizing Gas') || (f && f.neutralizingGas)) {   // R3-44: f.neutralizingGas = a third battler's NG (doubles)
    const sup = p => { if (NG_BANNED.has(p.ability)) return p; const m0 = p.meta; const q = M.withState(p, {ability: 'Illuminate'}); q.meta = m0; return q; };
    // R3-47: the AI view's Protean / Libero type change reads the RAW ability -> kept under Neutralizing Gas (e2e rnd_120286; fix/runs_r3/lb.jsonl:
    // Libero Cinderace into NGas Weezing-Galar: Gunk Shot 82-97 = STAB)
    if (!att.hasAbility('Protean', 'Libero')) att = sup(att); def = sup(def);
  }
  // target in Dig/Dive/Fly (extra.semi = your volatile): EQ/Magnitude x2 vs Dig, Surf/Whirlpool x2 vs Dive, Gust/Twister x2 vs Fly/Bounce
  // (harness: Snorlax EQ into a digging Conk = 122-144 in simulatedDmg vs 61-72 normally)
  const dbl = {dig: ['earthquake', 'magnitude'], dive: ['surf', 'whirlpool'], fly: ['gust', 'twister'], bounce: ['gust', 'twister'], skydrop: ['gust', 'twister']};
  // R3-56: the x2 is a FINAL modifier in the ROM (CalcFinalDmg), not BP (calc flag rnbFinalX2; exact for small damage: R9302.2324 Magnitude 1-2)
  if (extra.semi && (dbl[extra.semi] || []).includes(mv.id)) opts.overrides = {rnbFinalX2: 1};
  // R3-17: Lucky Chant on the target's side stops the guaranteed crit in the AI view too (X31.field.628 Frost Breath into a Lucky-Chant side:
  // ROM 134-158 = no crit; the calc's Side has no Lucky Chant flag)
  const lcSide = (def.meta && def.meta.side === 'ai') ? 'ai' : 'player';
  // R3-39: CalcCritChanceStage indexes gSideStatuses by the BATTLER id, so Lucky Chant only protects battlers 0 and 1; a doubles battler 2/3
  // reads past the array (fix/runs_r3/lcv.jsonl: Lucky Chant side, battler 0 72-79 non-crit, battler 2 258-288 crit, swapped mons too)
  const lcOn = f && f[lcSide] && f[lcSide].luckyChant && !(def.meta && def.meta.battler >= 2);
  if ((gcPre !== null ? gcPre : guaranteedCrit(att, def, moveName)) && !lcOn) opts.crit = true;
  // Water Bubble target vs a Fire move: the 0.5 is a base-power modifier (CalcMoveBasePowerAfterModifiers). calc/dist gen789.js has done it
  // that way since C1 (2026-10-18), so the old pre-halved stand-in here (D685 / R3-63 / R5555.661) double-handled the rounding: removed W10
  // (dmg_real KD homefield:11454, variants:71904/78832/78848: ROM AI view = real damage max; full dmg_view 11054 + dmg_real 124 Fire-into-WB rows pass).
  // Magnet Rise / Telekinesis (gStatuses3) on the target: Ground moves (not Thousand Arrows) are immune; Smack Down / Ingrain on a Flying
  // or Levitate target: grounded (Ground moves hit). extra.defVols / extra.attVols carry the volatiles (the calc knows neither).
  // Plus / Minus (abilityOn = a live Plus/Minus partner): 1.3 CalcAttackStat 0x0805114c has NO special-only gate (B_PLUS_MINUS_INTERACTION
  // gen5 block, static_damage.md) -> physical moves get the x1.5 too; the calc only boosts special (harness D488: Minun Spark 22-27 vs 16-19)
  // (calced as Hustle: the calc's own physical 6144 attack modifier, same chain position as the ROM's)
  if (att.abilityOn && att.hasAbility('Plus', 'Minus') && mv.category === 'Physical') { const m0 = att.meta; att = M.withState(att, {ability: 'Hustle'}); att.meta = m0; }
  const dv = extra.defVols || [], avv = extra.attVols || [];
  const terrain0 = f && f.terrain;   // R3-55: the terrain before the airborne/semi drops below (Terrain Pulse needs it)
  // Embargo (STATUS3_EMBARGO): GetBattlerHoldEffect returns 0 for that battler (harness R4444.1615: Seed Flare into an embargoed Assault Vest)
  // Magic Room: GetBattlerHoldEffect = 0 for everyone (harness SR4444.887: Air Balloon gone, Earthquake hits)
  // (moves that test item PRESENCE, not its hold effect, keep it: Knock Off / Poltergeist on the target, Acrobatics / Natural Gift / Fling
  // on the attacker)
  const keepDef = ['knockoff', 'poltergeist'].includes(mv.id), keepAtt = ['acrobatics', 'naturalgift', 'fling'].includes(mv.id);
  if (((f && f.magicRoom) || dv.includes('embargo')) && def.item && !keepDef) { const m0 = def.meta; def = M.withState(def, {item: ''}); def.meta = m0; }
  if (((f && f.magicRoom) || avv.includes('embargo')) && att.item && !keepAtt) { const m0 = att.meta; att = M.withState(att, {item: ''}); att.meta = m0; }
  // R2-D10: ... but the kept item has no hold effect: Acrobatics under Embargo / Magic Room holding a Flying Gem = neither the gem boost nor
  // the itemless x2 (ROM 140 vs 410 normally; generator M21.T583.1.0 slot Embargo inherited by Crobat) -> an inert stand-in item
  if (((f && f.magicRoom) || avv.includes('embargo')) && att.item && mv.id === 'acrobatics') { const m0 = att.meta; att = M.withState(att, {item: 'Leftovers'}); att.meta = m0; }
  // (items are handled above; the calc's own Magic Room rule would also drop Knock Off's item boost, which the ROM keeps: SR4444.887)
  if (f && f.magicRoom) f = Object.assign({}, f, {magicRoom: false});
  // R3-60: the AI view ignores the target's Ring Target (r359 ringtarget simulatedDmg 1 = immune; r360 airt): an inert item (still 'an item' for Knock Off)
  if (def.hasItem && def.hasItem('Ring Target')) { const m0 = def.meta; def = M.withState(def, {item: 'Leftovers'}); def.meta = m0; }
  if (f && f.airLock && f.weather) f = Object.assign({}, f, {weather: undefined});   // R3-19: a third battler's Cloud Nine / Air Lock (WEATHER_HAS_EFFECT)
  // R3-40: Misty Terrain halves Dragon moves only into a GROUNDED target (Magnet Rise / Telekinesis lift it; X32.effz.4536 Roar of Time 39-46)
  if (f && f.terrain === 'Misty' && mv.type === 'Dragon' && !engineGrounded(def, f, extra.defVols || [])) f = Object.assign({}, f, {terrain: undefined});
  // ... and the reverse: a Flying / Levitate target grounded by Smack Down / Ingrain IS affected (the calc thinks it is airborne): halve the BP
  // (X32.effz.4640 Dragon Rush into a Smacked-Down Hoothoot 32-38)
  else if (f && f.terrain === 'Misty' && mv.type === 'Dragon' && engineGrounded(def, f, extra.defVols || []) && !isGrounded(def, f) && mv.bp > 1)
    opts.overrides = Object.assign({}, opts.overrides, {basePower: Math.max(1, (((opts.overrides && opts.overrides.basePower) || mv.bp) * 2048 + 2048) >> 12)});
  // R3-40: Power Trick swaps the user's raw Atk and Def (X32.effz.4640 Komala Dragon Rush 32-38 = its Def as Atk)
  // (the calc recomputes stats on every clone from species base stats + IVs/EVs: swap those so the swap survives; exact unless the nature
  // touches Atk or Def)
  const ptSwap = p => { const q = p.clone(); const bs = q.species.baseStats; q.species = Object.assign({}, q.species, {baseStats: Object.assign({}, bs, {atk: bs.def, def: bs.atk})});
    q.ivs = Object.assign({}, q.ivs, {atk: p.ivs.def, def: p.ivs.atk}); q.evs = Object.assign({}, q.evs, {atk: p.evs.def, def: p.evs.atk});
    { const sw = x => (x === 'atk' ? 'def' : x === 'def' ? 'atk' : x), n = gen.natures.get(toID(p.nature || 'Serious'));
      if (n && n.plus !== n.minus && (['atk', 'def'].includes(n.plus) || ['atk', 'def'].includes(n.minus))) {
        const t = [...gen.natures].find(x => x.plus === sw(n.plus) && x.minus === sw(n.minus)); if (t) q.nature = t.name; } }
    const r = q.clone(); r.meta = p.meta; return r; };
  if ((extra.attVols || []).includes('powertrick')) att = ptSwap(att);
  if ((extra.defVols || []).includes('powertrick')) def = ptSwap(def);
  // R3-37: Solar Beam / Solar Blade from a Utility Umbrella holder are not halved by rain (the umbrella blocks rain/sun for its holder; X32.abil.128 13-16)
  if (f && /Rain/.test(f.weather || '') && ['solarbeam', 'solarblade'].includes(mv.id) && att.hasItem('Utility Umbrella')) f = Object.assign({}, f, {weather: undefined});
  // R3-37: Gastro Acid suppresses the battler's own ability in the damage calc (GetBattlerAbility); aiData keeps the raw one for CheckBadMove
  // (X32.effz.5910 Scrappy under Gastro Acid: Head Charge / Vacuum Wave into Ghost Golurk = 1)
  if ((extra.attVols || []).includes('gastroacid') && att.ability && !GASTRO_BAN.has(att.ability)) { const m0 = att.meta; att = M.withState(att, {ability: 'Illuminate'}); att.meta = m0; }
  if ((extra.defVols || []).includes('gastroacid') && def.ability && !GASTRO_BAN.has(def.ability)) { const m0 = def.meta; def = M.withState(def, {ability: 'Illuminate'}); def.meta = m0; }
  // R3-09: primal weather does not zero the AI's simulated damage: a Fire move in Heavy Rain is rain-halved, a Water move in Harsh Sunshine
  // sun-halved (the move only fails at execution); the calc returns 0 (gen_cov_r3 X31.field.22/382/748: Flare Blitz 50-59, Sacred Fire kills)
  if (f && ((f.weather === 'Heavy Rain' && absType === 'Fire') || (f.weather === 'Harsh Sunshine' && absType === 'Water'))) f = Object.assign({}, f, {weather: f.weather === 'Heavy Rain' ? 'Rain' : 'Sun'});
  // R2 (W7, BUG-41 resolved, rom_findings_W6.md c): Thousand Arrows into a target grounded by Smack Down / Ingrain (incl. TA's own grounding)
  // uses the NORMAL chart in the ROM (real hit and AI view): Flying neutral by grounding, the other type applies (grounded Masquerain 0.5x:
  // ROM 57/52/58 ungrounded -> 30/31/31 grounded). The calc's 'TA into Flying = 1x' (gen789 l.227) is right only while airborne.
  // Levitate is left alone for TA (AI-view Levitate immunity to TA, harness; not re-measured under Smack Down).
  if (mv.id === 'thousandarrows' && !att.hasAbility('Normalize') && (dv.includes('smackdown') || dv.includes('ingrain')) && def.hasType('Flying')) {
    const m0 = def.meta, ty = def.types.map(t => (t === 'Flying' ? 'Dragon' : t)); def = def.clone(); def.types = ty; if (def.species) def.species = Object.assign({}, def.species, {types: ty}); def.meta = m0;
  }
  if ((att.hasAbility('Normalize') ? 'Normal' : mv.type) === 'Ground' && mv.id !== 'thousandarrows') {   // R3-42: Normalize makes it Normal (X32.effz.2635)
    // (IsBattlerGrounded checks Gravity / Ingrain / Smack Down / Iron Ball first: harness R4444.1167 Precipice Blades into Magnet Rise under Gravity)
    if ((dv.includes('magnetrise') || dv.includes('telekinesis')) && !engineGrounded(def, f, dv)) { const d0 = E.damage(att, def, moveName, f, opts); d0.rolls = Array(16).fill(1); d0.min = d0.max = 1; d0.crit = !!opts.crit; d0.mv = mv; return d0; }
    if ((dv.includes('smackdown') || dv.includes('ingrain')) && (def.hasType('Flying') || def.hasAbility('Levitate'))) {
      const m0 = def.meta; def = M.withState(def, {ability: def.hasAbility('Levitate') ? 'Illuminate' : def.ability}); def.meta = m0;
      if (def.hasType('Flying')) { const ty = def.types.map(t => (t === 'Flying' ? 'Dragon' : t)); def = def.clone(); def.types = ty; if (def.species) def.species = Object.assign({}, def.species, {types: ty}); def.meta = m0; }
    }
  }
  // R2-D2: type swaps keep BOTH slots (no de-dup): calc Pokemon.clone() rebuilds species via a deep extend in which an array override
  // [Dragon] merged over [Dragon, Flying] gives [Dragon, Flying] again, so the de-duplicated one-type list silently restored Flying
  // (w1b D534: Smack Down / Ingrain grounding of Dragon/Flying Salamence lost -> EQ 1 vs ROM 82). Duplicates are harmless (the swapped-in
  // type is neutral to the move in each case).
  // the attacker under Magnet Rise / Telekinesis is ungrounded: no terrain boost (same handling as a semi-invulnerable attacker)
  if ((avv.includes('magnetrise') || avv.includes('telekinesis')) && !engineGrounded(att, f, avv)) extra = Object.assign({}, extra, {airborne: true});
  // ... and a Flying / Levitate attacker under Ingrain / Smack Down is grounded (terrain boosts apply; harness R222.2827): calc it with
  // the Flying type swapped for one that is not the move's type (no STAB change) and Levitate removed
  // R3-58 (director, held-out v4s SR9404.2035: Ingrained Air Balloon Buneary, Hyperspace Hole in Psychic Terrain ROM 14-17 = boosted): Air Balloon too
  // (swapped for an inert held item: no Acrobatics change)
  else if ((avv.includes('ingrain') || avv.includes('smackdown')) && f && f.terrain && (att.hasType('Flying') || att.hasAbility('Levitate') || att.hasItem('Air Balloon')) && mv.type !== 'Flying') {
    const m0 = att.meta; att = M.withState(att, Object.assign({}, att.hasAbility('Levitate') ? {ability: 'Illuminate'} : {}, att.hasItem('Air Balloon') ? {item: 'Leftovers'} : {})); att.meta = m0;
    if (att.hasType('Flying')) { const rep = mv.type === 'Normal' ? 'Bug' : 'Normal'; const ty = att.types.map(t => (t === 'Flying' ? rep : t)); att = att.clone(); att.types = ty; if (att.species) att.species = Object.assign({}, att.species, {types: ty}); att.meta = m0; }
  }
  // IsBattlerTerrainAffected (1.3): a semi-invulnerable battler (Fly / Bounce / Dig / Dive / Phantom Force / Sky Drop) is not terrain-
  // affected. Attacker semi-invulnerable (extra.airborne) -> no terrain boost for its move; target semi-invulnerable (extra.semi) -> no
  // Grassy EQ / Misty Dragon halving. The calc ties both to f.terrain, so drop the terrain when the remaining part has no effect.
  if (f && f.terrain && (extra.airborne || extra.semi)) {
    const defSide = (f.terrain === 'Grassy' && ['earthquake', 'bulldoze', 'magnitude'].includes(mv.id)) || (f.terrain === 'Misty' && mv.type === 'Dragon');
    if ((extra.airborne && (extra.semi || !defSide)) || (extra.semi && defSide)) f = Object.assign({}, f, {terrain: undefined});
  }
  // Foresight / Odor Sleuth (Normal & Fighting hit Ghosts) and Miracle Eye (Psychic hits Darks) on the target (extra.revealed = 'ghost' |
  // 'dark'): the calc has no defender-side flag here -> the revealed type is replaced by a type neutral to those moves (Dragon)
  const tyRv = att.hasAbility('Normalize') ? 'Normal' : mv.type;   // R3-40: Normalize's Normal type also hits a Foresighted Ghost (X32.effz.2635)
  if (extra.revealed && ((extra.revealed === 'ghost' && def.hasType('Ghost') && ['Normal', 'Fighting'].includes(tyRv)) ||
      (extra.revealed === 'dark' && def.hasType('Dark') && mv.type === 'Psychic'))) {
    const drop = extra.revealed === 'ghost' ? 'Ghost' : 'Dark', m0 = def.meta;
    const ty = def.types.map(t => (t === drop ? 'Dragon' : t));
    def = def.clone(); def.types = ty; if (def.species) def.species = Object.assign({}, def.species, {types: ty}); def.meta = m0;
  }
  // Download / Intrepid Sword / Dauntless Shield: the calc auto-applies their +1 on every calc; the ROM sees real stages only, and a
  // post-KO / hard-switch candidate (mode 'switch' attacker, 'switch_player' defender) has none (Porygon2 harness cases)
  // sim mons carry their REAL stages (meta.realBoosts): the calc must not re-apply Download per target on top (agent 5 Glacia D, 2026-10-17:
  // P2 entered vs Prim+Golly = +1 Atk, but the calc gave +1 SpA vs Urshifu -> fake Psychic kill-sight on a full Urshifu)
  if ((mode === 'switch' || (att.meta && att.meta.realBoosts)) && att.hasAbility('Download', 'Intrepid Sword')) { const m0 = att.meta; att = M.withState(att, {ability: 'Illuminate'}); att.meta = m0; }
  if ((mode === 'switch_player' || (def.meta && def.meta.realBoosts)) && def.hasAbility('Dauntless Shield')) { const m0 = def.meta; def = M.withState(def, {ability: 'Illuminate'}); def.meta = m0; }
  if (Array.isArray(mv.multihit) && mode === 'switch') opts.hits = extra.staleAbility === 'Skill Link' ? 5 : 3;
  // ^ stale AI_DATA (ROM AI_CalcDamage reads aiData->abilities[atk] for MULTI_HIT/SCALE_SHOT and Parental Bond fixed damage): in the
  // post-KO scorer that slot still holds the FAINTED mon's ability -> its Skill Link makes every candidate's 2-5-hit move 5 hits.
  // Rollout / Ice Ball: AI_CalcDamage reads the stale per-battle rollout counter -> 480 BP in every AI view (w3 harness, battle and switch)
  if (mv.id === 'rollout' || mv.id === 'iceball') opts.overrides = {basePower: 480};
  // FAQ: the AI understands Retaliate's doubled power on the turn after one of its mons fainted (move choice AND post-KO switch-in)
  if (mv.id === 'retaliate' && att.meta && att.meta.retaliateBoost) opts.overrides = {basePower: 140};
  // BUG-755: the ROM AI doubles Stomping Tantrum after the user's last move failed (immune / failed; Roxanne Solrock T3 after Psycho Cut vs Linoone-Galar)
  if (mv.id === 'stompingtantrum' && extra.lmf) opts.overrides = Object.assign({}, opts.overrides, {basePower: mv.bp * 2});
  // bug_list: the post-KO switch AI counts Poltergeist damage even when the target holds no item (in-game confirmed, Flannery 2026-10-02)
  if (mode === 'switch' && mv.id === 'poltergeist' && !def.item) def = M.withState(def, {item: 'Oran Berry'});
  const aiSide = !!(att.meta && att.meta.side === 'ai');
  const rm0 = D.ROM_MOVES[mv.id];
  let calcName = moveName, blind = null;
  // moves the calc engine does not know (the LGPE set: Sparkly Swirl, Freezy Frost, Floaty Fall, Zippy Zap...): the calc returns 0 for
  // them; the ROM computes them as ordinary hits -> stand-in move of the same category/contact with the dex BP and type
  // Stored Power / Power Trip (EFFECT_STORED_POWER) count accuracy/evasion stages too (the calc counts only the five stats):
  // with a raised accuracy/evasion stage, score a stand-in with the ROM base power
  const accEva = p => Math.max(0, p.boosts.accuracy || p.boosts.acc || 0) + Math.max(0, p.boosts.evasion || p.boosts.eva || 0);
  if ((mv.id === 'storedpower' || mv.id === 'powertrip') && accEva(att)) {
    const pos = ['atk', 'def', 'spa', 'spd', 'spe'].reduce((a, k) => a + Math.max(0, att.boosts[k] || 0), 0) + accEva(att);
    calcName = mv.category === 'Physical' ? 'Pound' : 'Power Gem';
    opts.overrides = Object.assign({}, opts.overrides, {basePower: 20 + 20 * pos, type: mv.type, category: mv.category});
  }
  // (calc bug: Spectral Thief copies the target's accuracy/evasion keys into the attacker's stat boosts and crashes; they do not
  // matter for its damage)
  if (mv.id === 'spectralthief' && ['acc', 'eva', 'accuracy', 'evasion'].some(k => def.boosts[k])) { const m0 = def.meta; def = def.clone(); def.boosts = Object.assign({}, def.boosts, {acc: 0, eva: 0, accuracy: 0, evasion: 0}); def.meta = m0; }
  // R3-04: Punishment does NOT count accuracy/evasion (1.3 CalcMoveBasePower: CountBattlerStatIncreases(battlerDef, FALSE); harness R8202.1440
  // evasion +6 target: ROM simulatedDmg 39-46 = BP 60) -- the calc's countBoosts (five stats) is already right; D5's Punishment branch removed
  // R2-D8: friendship default = the species' ROM base friendship (gSpeciesInfo 0x083b7ce0 + 36*species, byte +20: SPECIES_FRIENDSHIP), not 70,
  // and an explicit meta.friendship of 0 is kept (Arceus / Genesect base friendship 0: val v1r R7102.567 / v1s SR7104.1743 Pika Papow BP 0 -> 1 damage)
  // Pika Papow / Veevee Volley (EFFECT_RETURN, R&B power 1): BP = 10 * friendship / 25; trainer mons keep the species base friendship unless their record sets it (CreateNPCTrainerParty 0x08038538: bits 0xc of +0x27: 4 -> 255, 8 -> 0); default 70 -> 28
  // R3-17 ... and the calc crits always-crit moves by itself (Move.willCrit): stand-in without the flag
  if (lcOn && mv.willCrit && calcName === moveName) {
    calcName = standInName(mv);
    opts.overrides = Object.assign({}, opts.overrides, {basePower: mv.bp, type: mv.type, category: mv.category}, mv.multihit ? {multihit: mv.multihit} : {});
  }
  // R3-05: Terrain Pulse from an UNGROUNDED user with a terrain up = Normal BP 100 in the ROM (calc: 50); stand-in Power Gem (single-target special, no secondary/flags)
  // R3-55 (director, v3r R9302.2845 + ROM probe fix/runs_r3/r356): the BP x2 is IsBattlerGrounded(gBattlerAttacker) -- the STALE global attacker
  // (exp130 battle_util.c:8525; after a turn = the last battler of the end-of-turn order), the type change is the real user's grounding
  // (battle_main.c:5461, volatiles included). f.gAttackerGrounded (sim: the stale attacker's grounding) defaults to true = R3-05 (harness
  // gBattlerAttacker 3 is a grounded stale slot). terrain0: the terrain survives the Magnet Rise 'airborne' drop above.
  if (mv.id === 'terrainpulse' && terrain0 && !att.hasAbility('Protean', 'Libero')) {
    const own = engineGrounded(att, Object.assign({}, f, {terrain: terrain0}), avv);
    const ty = own ? ({Electric: 'Electric', Grassy: 'Grass', Misty: 'Fairy', Psychic: 'Psychic'}[terrain0] || 'Normal') : 'Normal';
    const x2 = f.gAttackerGrounded === undefined ? true : !!f.gAttackerGrounded;
    // W10 (dmg_real KD variants:56448): Mega Launcher boosts Terrain Pulse (a pulse move) in the AI view too (ROM 156 = real; Power Gem 105) -> pulse stand-in
    calcName = att.hasAbility('Mega Launcher') ? 'Dragon Pulse' : 'Power Gem'; opts.overrides = Object.assign({}, opts.overrides, {basePower: (x2 ? 2 : 1) * mv.bp, type: ty, category: mv.category});
    if (own && !f.terrain) f = Object.assign({}, f, {terrain: terrain0});
  }
  // W10 (ROM probes w10_sw_*, twin W9 f3 T3 Starmie over Alakazam): in the POST-KO switch-in view (switchIn, extra.postKO) a candidate's Expanding Force
  // in Psychic Terrain gets NEITHER its own x1.5 nor the both-foes x0.75 (= a plain 80 BP Psychic move; the R&B terrain type x1.5 still applies:
  // Alakazam Psychic credited, EF not). Renamed copy so the calc's EF branch (gen789.js) is skipped. The battle view keeps both (89 dmg_real cases).
  if (extra.postKO && mv.id === 'expandingforce' && f && f.terrain === 'Psychic' && calcName === moveName)
    opts.overrides = Object.assign({}, opts.overrides, {name: 'Expanding Force (switch-in view)'});
  if (mv.id === 'pikapapow' || mv.id === 'veeveevolley') {
    calcName = mv.category === 'Physical' ? 'Pound' : 'Power Gem';
    opts.overrides = Object.assign({}, opts.overrides, {basePower: Math.max(1, Math.floor(10 * friendshipOf(att) / 25)), type: mv.type, category: mv.category});   // R3-06: BP 0 -> formula base 2 (= BP 1 here)
  }
  // R&B power-1 moves with no dynamic base power in the engine (Counter, Mirror Coat, Metal Burst, OHKO moves, Bide, Natural Gift / Fling
  // without a usable item, Spit Up): AI_CalcDamage runs the ordinary formula with BP 1 (w3 grid: Counter 2-8, Fissure 3)
  const P1 = ['COUNTER', 'MIRROR_COAT', 'METAL_BURST', 'OHKO', 'BIDE', 'SPIT_UP'];
  if (mv.id === 'naturalgift' && !/Berry$/.test(att.item || '')) {
    const [bp, ty] = naturalGiftOOB(att.item);
    // power 0 (no item: table bytes [0,0]): the ROM formula still gives base 2 (+modifiers; w3 random 2-3); BP 1 reproduces that unless
    // floor(floor(2L/5+2)*A/D/50) >= 1
    calcName = 'Rock Throw'; opts.overrides = Object.assign({}, opts.overrides, {basePower: Math.max(1, +bp), type: ty, category: 'Physical'});
  } else if (mv.id === 'fling' && att.item && ROM_FLING[toID(att.item)] > 0) {
    // R3-20: Fling = the ROM fling power of the held item (X31.abil.360 Big Root 10: 13-16, the calc gave 1)
    calcName = 'Rock Throw'; opts.overrides = Object.assign({}, opts.overrides, {basePower: ROM_FLING[toID(att.item)], type: mv.type, category: 'Physical'});
  } else if (mv.id === 'round' && att.meta && att.meta.partnerRound) {
    calcName = standInName(mv); opts.overrides = Object.assign({}, opts.overrides, {basePower: 2 * mv.bp, type: mv.type, category: mv.category});   // R3-45
  } else if (mv.id === 'spitup' && att.meta && att.meta.stockpile > 0) {
    // R3-30 Spit Up = 100 x stockpile counter (CalcMoveBasePower; cov_B1 B1.spitup.2/3: Spit Up is BEST)
    calcName = 'Power Gem'; opts.overrides = Object.assign({}, opts.overrides, {basePower: 100 * att.meta.stockpile, type: mv.type, category: 'Special'});
  } else if (rm0 && rm0.power === 1 && (P1.includes(rm0.effect) || (mv.id === 'fling' && !att.item))) {
    calcName = mv.category === 'Special' ? 'Power Gem' : 'Rock Throw';
    opts.overrides = Object.assign({}, opts.overrides, {basePower: 1, type: mv.type, category: mv.category === 'Status' ? 'Physical' : mv.category});
  }
  // Echoed Voice: CalcMoveBasePower 0x080500cc multiplies by (1 + gBattleStruct->sameMoveTurns[attacker]) (+0x38b), cap 200 -- the
  // consecutive-use counter (att.meta.sameMoveTurns; the Metronome item reads the same counter: not modelled)
  if (mv.id === 'echoedvoice' && att.meta && att.meta.sameMoveTurns) opts.overrides = Object.assign({}, opts.overrides, {basePower: Math.min(200, mv.bp * (1 + att.meta.sameMoveTurns))});
  // Beat Up (R&B power 1; CalcBeatUpPower with the stale beatUpSlot 0): one hit of (base Atk of the side's party slot 0)/10 + 5 BP
  if (mv.id === 'beatup') {
    // R2-D6: CalcBeatUpPower reads GetBattlerParty(gBattlerAttacker) -- the GLOBAL attacker (at move selection: whoever moved last last
    // turn; in a picker: the acting battler) -- slot gBattleStruct->beatUpSlot (stale, 0) -> f.beatUpLead = that party mon's species when
    // known (generator M71.R171: your Flabebe lead -> BP 8, damage 5 vs the AI-lead view 6)
    const lead = gen.species.get(toID((f && f.beatUpLead) || (att.meta && att.meta.partyLeadSpecies) || att.name)) || att.species;
    calcName = 'Rock Throw'; opts.overrides = Object.assign({}, opts.overrides, {basePower: Math.floor(((lead.baseStats || {}).atk || 0) / 10) + 5, type: 'Dark', category: 'Physical'});
  }
  if (new calc.Move(gen, moveName).bp === undefined && mv.category !== 'Status' && mv.bp) {
    calcName = standInName(mv);
    // R3-37: Sheer Force still boosts the real move (ROM flag 0x200) although the stand-in has no secondary (X32.field.1809 Zippy Zap 220-259)
    const sfBP = att.hasAbility('Sheer Force') && (((romMove(mv.name) || {}).flags || 0) & 0x200) ? (mv.bp * 5325 + 2048) >> 12 : mv.bp;
    opts.overrides = Object.assign({}, opts.overrides, {basePower: sfBP, type: mv.type, category: mv.category});
  }
  // ROM AI_CalcDamage has no sleep check: Dream Eater into an awake target still has its full simulated damage (harness 100-118) -> opts.aiFails
  // Shell Side Arm / Photon Geyser: the AI view keeps the move table's category (special); the calc picks the better one
  // R2-D7: Spectral Thief: AI_CalcDamage has no boost stealing (the engine steals in the move script, before the damage step); the calc adds
  // the target's positive stages to the attacker -> plain 90 BP Ghost contact stand-in (val v1r R7102.425: into +6 Atk Torterra ROM 39-47)
  if (mv.id === 'spectralthief') { calcName = 'Shadow Claw'; opts.overrides = Object.assign({}, opts.overrides, {basePower: mv.bp}); }
  if (mv.id === 'shellsidearm') { calcName = 'Sludge Bomb'; opts.overrides = Object.assign({}, opts.overrides, {basePower: mv.bp}); }
  if (mv.id === 'photongeyser') { calcName = 'Psychic'; opts.overrides = Object.assign({}, opts.overrides, {basePower: mv.bp}); }
  // Protean / Libero (CalculateMoveDamageAndEffectiveness 0x080521d4): effectiveness from the real move type, but the damage calc runs
  // with moveType = the attacker's CURRENT type1 (always STAB; weather / type items / terrain / resist berries keyed on type1).
  // Pass {types=...} on the mon for its current typing (Kecleon after Protean = the type of its last move).
  // Always-crit moves take the CalculateMoveDamage(isCrit=1) path instead: no type1 quirk and no Protean STAB either (the type change
  // only happens when the move is used) -> plain calc with the ability removed (harness: Cinderace Wicked Blow 197 vs calc 298).
  // R2-D9: any GUARANTEED crit (Laser Focus, crit stage >= 3, Merciless), not only always-crit moves, takes that path (val v1s SR7104.915:
  // Laser Focus Protean Kecleon Power-Up Punch 42-50 = no type1 quirk / Protean STAB)
  if (att.hasAbility('Protean', 'Libero') && opts.crit) { const m0 = att.meta; att = att.clone(); att.ability = ''; att.meta = m0; }
  else if (att.hasAbility('Protean', 'Libero')) {
    // (a stand-in move -- LGPE set, Natural Gift, Beat Up... -- carries the real type in its override, not in the stand-in's name; R5555.2578)
    let realType = (calcName !== moveName && opts.overrides && opts.overrides.type) || new calc.Move(gen, calcName).type;
    // R2-D1: moves whose type the engine resolves at use time (SetTypeBeforeUsingMove: Weather Ball by weather, Terrain Pulse by terrain,
    // ...): the effectiveness uses the RESOLVED type, the damage
    // still type1. The calc re-derives these types internally and would ignore the type1 override -> calced as a plain stand-in with the
    // resolved base power (w1b R47: Protean Greninja Weather Ball in hail = Ice effectiveness x1 into Ferrothorn, 56 = ROM; calc 27).
    const dyn = calcName === moveName ? dynMoveType(att, mv, f) : null;
    if (dyn) realType = dyn.type;
    if (dyn && realType !== att.types[0]) {
      calcName = mv.category === 'Special' ? 'Power Gem' : mv.flags && mv.flags.contact ? 'Pound' : 'Rock Throw';
      opts.overrides = Object.assign({}, opts.overrides, {basePower: dyn.bp, type: mv.type, category: mv.category});
    }
    if (realType !== att.types[0]) {
      opts.effType = realType; opts.overrides = Object.assign({}, opts.overrides, {type: att.types[0]});
      // gems stay keyed on the REAL move type (harness: Cinderace Libero@Fire Gem Gunk Shot = no boost, @Grass Gem Bullet Seed = boost):
      // the calc checks `type1 Gem`, so hand it the equivalent item
      const m0 = att.meta;
      if (att.item === realType + ' Gem') { att = M.withState(att, {item: att.types[0] + ' Gem'}); att.meta = m0; }
      else if (att.item === att.types[0] + ' Gem') { att = M.withState(att, {item: 'Leftovers'}); att.meta = m0; }
    }
  }
  // moves with power 0 in the ROM move table (Wring Out, Trump Card): AI_CalcDamage returns 0 (the real engine computes them)
  const rm = D.ROM_MOVES[mv.id];
  if (rm && rm.power === 0 && mv.category !== 'Status') { opts.overrides = Object.assign({}, opts.overrides, {basePower: 0}); }
  // Magnitude: the AI view reads the stale per-battle magnitude power (0 until a Magnitude is used): ~BP 1 (harness ROM 1-3)
  // R3-56 (director, v3r R9302.2324: ROM simulatedDmg 1-2 into a digging target): CalcMoveBasePower = stale gBattleStruct->magnitudeBasePower
  // (f.magnitudeBasePower: the battle's last Magnitude roll; 0 at battle start) with 0 -> 1; the x2 vs Dig is the final modifier above
  if (mv.id === 'magnitude') opts.overrides = Object.assign({}, opts.overrides, {basePower: (f && f.magnitudeBasePower) || 1});
  // bug_list (Analytic bug): the AI boosts Analytic and Payback iff YOU moved first on the previous turn, regardless of the
  // coming turn's speed (also in the post-KO switch AI). Bolt Beak / Fishious Rend are listed under the same bug; their
  // condition is inverted (user moves first) -> doubled iff the AI moved first last turn (INFERRED from expansion code, unverified).
  // att.meta.movedFirst = 'you' | 'ai' selects this view; unset = the calc's rule (this turn's final speeds).
  // ROM-verified 2026-10-10 (Grunt #15 emulation): the rule is symmetric -- Payback is x2 in the AI's view iff the ATTACKER's
  // battler moved after the target's battler LAST turn (stale gBattlerByTurnOrder; also off if the target's slot has
  // isFirstTurn==2). So YOUR Payback in the post-KO switch calc is x2 only if the AI moved first last turn.
  const mf = att.meta && att.meta.movedFirst;
  // R3-46: YOUR Analytic counts too (the rule is symmetric: boosted iff the attacker moved after the target last turn; e2e rnd_120081
  // Watchog, fix/runs_r3/an.jsonl AN.ai.60: Sucker Punch +11 / Swords Dance KO rule)
  if (mf && !aiSide && !['payback', 'boltbeak', 'fishiousrend'].includes(mv.id) && !att.hasAbility('Analytic')) { /* player side: only these moves */ }
  else if (mf) {
    let you = aiSide ? mf === 'you' : mf === 'ai';   // "the TARGET's side moved first last turn"
    // R3-50 doubles per-pair order: f.turnOrder = last turn's gBattlerByTurnOrder (battler ids, first..last): the target moved first iff it
    // precedes the attacker (e2e dbl_120135 / dbl_120155; fix/runs_r3/to.jsonl)
    const TO = f && Array.isArray(f.turnOrder) && att.meta && def.meta && att.meta.battler !== undefined && def.meta.battler !== undefined ? f.turnOrder : null;
    if (TO && TO.includes(att.meta.battler) && TO.includes(def.meta.battler)) you = TO.indexOf(def.meta.battler) < TO.indexOf(att.meta.battler);
    const none = mf === 'none';   // turn 1 (no previous turn): the AI sees no boost at all (pChal in-game, Fishious Rend at Mt Pyre; bug_list 'If not, it does not calculate the boost')
    if (att.hasAbility('Analytic') && mv.id !== 'pursuit') {
      // doubles: the ROM boost needs the attacker to have moved LAST of all battlers last turn (w3 cluster 5): order [0,2,1,3] when you
      // moved first (only AI slot 2 = battler 3 qualifies), [1,3,0,2] when the AI did (none)
      const lastOK = TO ? TO[TO.length - 1] === att.meta.battler : (!(f && f.gameType === 'Doubles' && att.meta && att.meta.battler !== undefined) || att.meta.battler === (mf === 'you' ? 3 : 2));
      const ds = aiSide ? 'player' : 'ai';   // the TARGET's side flag
      if (you && !none && lastOK) f = Object.assign({}, f, {[ds]: Object.assign({}, f[ds] || {}, {switching: true})});   // calc: Analytic on when the target is switching
      else att = M.withState(att, {ability: 'Illuminate'});   // Analytic off (it has no other effect)
    }
    if (['payback', 'boltbeak', 'fishiousrend'].includes(mv.id)) {
      const want = !none && (mv.id === 'payback') === you ? 2 * mv.bp : mv.bp;
      // the calc doubles these itself from this turn's final speeds (Payback when the user is not strictly faster,
      // Bolt Beak/Fishious Rend when it is) -- pre-halve so the result is exactly `want`
      const attFaster = speedOf(att, f) > speedOf(def, f);
      const calcDoubles = mv.id === 'payback' ? !attFaster : attFaster;
      opts.overrides = Object.assign({}, opts.overrides, {basePower: calcDoubles ? want / 2 : want});
    }
  }
  // (R3-36: moved after the Payback / Bolt Beak turn-order override, which used to overwrite this x2; fix/runs_r3/bb.jsonl)
  // Charge (STATUS3_CHARGED_UP on the attacker): x2 base-power modifier for Electric moves (1.3 CalcMoveBasePowerAfterModifiers); the calc
  // has no Charge (harness SR5555.1059 Discharge 34-40)
  { const tyC = opts.effType || (opts.overrides && opts.overrides.type) || mv.type, bpC = (opts.overrides && opts.overrides.basePower) || mv.bp;
    if ((extra.attVols || []).includes('charge') && tyC === 'Electric' && bpC > 1) opts.overrides = Object.assign({}, opts.overrides, {basePower: bpC * 2});
    // R2-D11: dynamic-BP Electric moves (Electro Ball...: table power 0/1, the calc derives the BP): x2 on the calc's own BP via a stand-in
    // with that power (generator M21.T538.3.0: Charge inherited from the slot, Electro Ball 165 vs 84)
    else if ((extra.attVols || []).includes('charge') && tyC === 'Electric' && bpC <= 1 && mv.category !== 'Status') {
      const probe = E.damage(att, def, calcName, f, opts); const dbp = probe && probe.result && probe.result.rawDesc && probe.result.rawDesc.moveBP;
      if (dbp > 1) { calcName = mv.category === 'Physical' ? (mv.flags && mv.flags.contact ? 'Spark' : 'Fusion Bolt') : 'Thunderbolt'; opts.overrides = Object.assign({}, opts.overrides, {basePower: dbp * 2}); }
    } }
  // ROM isFirstTurn==2 (target switched in THIS turn; only reachable in the post-KO switch-in scorer when your mon entered this turn):
  // Bolt Beak / Fishious Rend x2, Payback x1 against it (1.3 battle_util.c:8471/8478). def.meta.switchedInThisTurn / CLI --you-switched-in.
  if (def.meta && def.meta.switchedInThisTurn && ['payback', 'boltbeak', 'fishiousrend'].includes(mv.id)) {
    const want = mv.id === 'payback' ? mv.bp : 2 * mv.bp;
    const attFaster = speedOf(att, f) > speedOf(def, f);
    const calcDoubles = mv.id === 'payback' ? !attFaster : attFaster;
    opts.overrides = Object.assign({}, opts.overrides, {basePower: calcDoubles ? want / 2 : want});
  }
  // Expanding Force / Terrain Pulse: the ROM AI view is BOOSTED by the ATTACKER's grounding like the real hit (w3 AI-view cluster B;
  // w1 harness R111.1470: EF into a Flying target is BEST). The old bug-list 'unboosted vs an ungrounded target' rule is not in AI_CalcDamage.
  // Thousand Arrows into a Flying type: the ROM AI view is the plain neutral Ground hit (w1 harness T264: Thousand Arrows is BEST +6/+8
  // into Honchkrow; w3 AI view cluster H). The old in-game note (Roxanne 2026-09-28, 'AI sees 0') is not reproduced by AI_CalcDamage.
  // fixed-damage moves (Super Fang/Nature's Madness/Endeavor/Psywave) are handled in engine.damage
  const d = (rm && rm.power === 0 && mv.category !== 'Status')
    ? Object.assign(E.damage(att, def, calcName, f, Object.assign({}, opts, {overrides: undefined})), {rolls: Array(16).fill(0), min: 0, max: 0, minPct: 0, maxPct: 0, killsCur: 0, aiBlind: `${mv.name}: power 0 in the ROM move table -> the AI sees no damage`})
    : (() => {
      // R3-21: moves with the ROM minimize flag (0x2000: Stomp, Body Slam, Dragon Rush, Heavy Slam, Heat Crash, Steamroller, Flying Press)
      // do double base power into a Minimized target (1.3 CalcMoveBasePowerAfterModifiers); the calc ignores it (X31.effz.1001 Heat Crash)
      const d0 = E.damage(att, def, calcName, f, opts);
      if (!(dv.includes('minimize') && ((romMove(mv.name) || {}).flags & 0x2000) && d0.max > 0)) return d0;
      // R3-56: final-modifier x2 (CalcFinalDmg FLAG_DMG_MINIMIZE), was a BP x2 stand-in
      return E.damage(att, def, calcName, f, Object.assign({}, opts, {overrides: Object.assign({}, opts.overrides, {rnbFinalX2: ((opts.overrides && opts.overrides.rnbFinalX2) || 0) + 1})}));
    })();
  // Triple Kick / Triple Axel (EFFECT_TRIPLE_KICK): AI_CalcDamage loops the hits, each with its OWN random roll -> keep the per-hit roll
  // arrays (d.hitRolls) so the simulated total is a sum of independent rolls (the engine's summed array uses one roll index for all hits)
  const ESC = {triplekick: [10, 20, 30], tripleaxel: [20, 40, 60]}[toID(calcName)];
  if (ESC && d.max > 1) d.hitRolls = ESC.map(bp => E.damage(att, def, calcName, f, Object.assign({}, opts, {hits: undefined, _hit: true,
    overrides: Object.assign({}, opts.overrides, {name: calcName + ' (one hit)', multihit: 0, basePower: bp})})).rolls);
  // always-crit moves go through CalculateMoveDamage(isCrit=1): no immunity zeroing there, min 1 (harness: 1 into immune types / Dry Skin)
  if (mv.willCrit && d.max === 0) { d.rolls = Array(16).fill(1); d.min = d.max = 1; }   // also into absorb abilities (Surging Strikes -> Dry Skin = 1)
  if (blind) d.aiBlind = blind;
  // BUG-41 RESOLVED (W7, ROM probe bug41/ta_dmg, rom_findings_W6.md c): the ROM AI does NOT see TA as 0 into Flying; the Roxanne Dragon
  // Claws were the grounded-TA pricing bug fixed above (grounded Masquerain 0.5x). The RNB_TA_FLYING0 view is gone.
  if (pbReal || (mode === 'switch' && extra.staleAbility === 'Parental Bond')) {   // Parental Bond (also stale, of a fainted mega): level damage x2, Super Fang 3/4
    const hp = def.curHP(); let v = null;
    if (['seismictoss', 'nightshade'].includes(mv.id)) v = 2 * d.max;
    if (['superfang', 'naturesmadness', 'ruination'].includes(mv.id)) v = Math.max(2, (hp * 3) >> 2);   // AI_CalcDamage: hp*3/4, min 2
    if (mv.id === 'dragonrage') v = 80;
    if (mv.id === 'sonicboom') v = 40;
    if (v !== null) { d.rolls = Array(16).fill(v); d.min = d.max = v; d.aiBlind = `${mv.name}: stale Parental Bond of the fainted mon -> two hits in the AI's view`; }
  }
  if (mv.id === 'finalgambit') { const v = att.curHP(); d.rolls = Array(16).fill(v); d.min = d.max = v; }
  // Levitate holding an Iron Ball: still immune to Ground in the AI view (w3 F); Wonder Guard vs a non-SE hit: 0 per hit -> total 1
  // (Triple Axel = 1, not 1 per hit; w3 F)
  if (((def.hasAbility('Levitate') && def.hasItem('Iron Ball') && mv.type === 'Ground' && mv.id !== 'thousandarrows') ||
      (def.hasAbility('Wonder Guard') && !(effectiveness(mv, def) > 1))) && d.max > 0 && !(rm && rm.power === 0)) { d.rolls = Array(16).fill(0); d.min = d.max = 0; }
  // Metronome item: final modifier 4096 + 819 * sameMoveTurns (cap 2x; static_damage.md), same counter as Echoed Voice. Applied after the
  // calc (ApplyModifier rounding); in the ROM it is chained with the other final modifiers, so +-1 is possible.
  const smt = att.meta && att.meta.sameMoveTurns;
  if (smt && att.hasItem('Metronome') && d.max > 0) { const md = Math.min(8192, 4096 + 819 * smt); d.rolls = d.rolls.map(v => (v * md + 0x7ff) >> 12); d.min = d.rolls[0]; d.max = d.rolls[15]; }
  if (absorbRaw && !rawMB && !def.hasAbility(rawDefAb) && mv.category !== 'Status' && d.max > 0) { d.rolls = Array(16).fill(1); d.min = d.max = 1; }   // R2-D3 (NG-suppressed absorber)
  // R3-03: the same raw check makes a Ground move into a RAW Levitate battler 1 whatever grounds it (Smack Down / Ingrain / Gravity / Iron
  // Ball; Thousand Arrows too): RNB_IsAbilityImmuneToMoveType 0x0815eddc has no grounding test (harness R8202.1326 Thousand Waves / Mud
  // Shot into a Smacked-Down Levitate Latios: ROM simulatedDmg 1/1)
  if (absType === 'Ground' && rawDefAb === 'Levitate' && !rawMB && mv.category !== 'Status' && d.max > 0) { d.rolls = Array(16).fill(1); d.min = d.max = 1; }
  // AI_CalcDamage 0x0815ea38: a move with ROM power > 0 never returns 0 (immune / absorbed = 1); power-0 moves stay 0
  if (rm && rm.power > 0 && d.max === 0) { d.rolls = Array(16).fill(1); d.min = d.max = 1; d.minPct = d.maxPct = 100 / def.maxHP(); d.realZero = true; }   // BUG-956: the AI model sees 1, the real hit is 0 (./rnb ai prints 0-0)
  d.crit = !!opts.crit;
  d.mv = mv;
  return d;
}

// ROM Viability EXPLOSION/MEMENTO 0x815b326 (asm fall-through): hp% (floored) <= 9 -> +10; else each failed roll drops to the next:
// hp <= 32 && 178/255 -> +8; hp <= 65 && 128/255 -> +7; 13/255 -> +7; else 0.
function boomRoll(ai) {
  const hp = Math.floor(100 * ai.curHP() / ai.maxHP());
  return () => {
    if (hp <= 9) return 10;
    if (hp <= 32 && rBelow(178 / 255)) return 8;
    if (hp <= 65 && rBelow(128 / 255)) return 7;
    if (rBelow(13 / 255)) return 7;
    return 0;
  };
}
function sashOrSturdy(def) {
  return def.curHP() === def.maxHP() && (def.hasAbility('Sturdy') || (def.hasItem('Focus Sash') && holdOn(def)));   // R3-60
}
// does damage value `v` (from move d) KO def from current HP, respecting Sturdy/Sash at full HP for single hits
// AI's own kill check on YOUR mon: per Ca$h (Discord, 2026-01-05) the AI does NOT see your Sturdy -- it thinks it has the kill.
// Focus Sash assumed the same (unverified). So player Sturdy/Sash is ignored here.
function kills(v, d, def) {
  return v >= def.curHP();
}

function isIncapacitated(p, state) {
  if (p.hasStatus('slp')) return true;
  if (p.hasStatus('frz')) {
    const thaw = p.moves.some(m => ['flareblitz', 'flamewheel', 'sacredfire', 'fusionflare', 'scald', 'steameruption', 'burnup', 'pyroball', 'scorchingsands'].includes(toID(m.name)));
    return !thaw;
  }
  return !!(state && (state.playerRecharging || state.playerTruantLoafing));
}

// ROM IsBattlerTrapped(battler, checkSwitch=TRUE) 0x0815e6d0 as the AI sees YOU: Ghost -> no; your Shed Shell is not seen
// (holdEffects[player] = 0); status2 WRAPPED|ESCAPE_PREVENTION (Bind/Whirlpool.../Mean Look/Block), Ingrain/Sky Drop, Fairy Lock,
// or the AI's Shadow Tag / Arena Trap (you grounded) / Magnet Pull (you Steel). state.playerTrapped forces it (CLI --player-trapped).
// The hell-room Magma Storm is NOT counted (how the ROM implements it is unknown; fixes_log.md open item).
function playerTrapped(player, ai, f, state = {}) {
  if (player.hasType('Ghost')) return false;
  if (state.playerTrapped) return true;
  const v = state.playerVolatiles || [];
  if (v.some(x => ['partiallytrapped', 'wrapped', 'trapped', 'ingrain', 'skydrop'].includes(x))) return true;   // R3-26: 'wrapped' = status2 WRAPPED too
  if (f && f.fairyLock) return true;
  // R2-V54: IsBattlerTrapped -> IsAbilityPreventingEscape -> IsAbilityOnOpposingSide: the AI's live PARTNER's trap ability counts too
  // (dev1 VC11.anger.210: partner Nosepass Magnet Pull traps Steel Sandshrew-Alola -> Magma Storm -20)
  for (const t of [ai, state.partner && state.partner.curHP() > 0 ? state.partner : null]) {
    if (!t) continue;
    if (t.hasAbility('Shadow Tag') && !player.hasAbility('Shadow Tag')) return true;
    if (t.hasAbility('Arena Trap') && isGrounded(player, f)) return true;
    if (t.hasAbility('Magnet Pull') && player.hasType('Steel')) return true;
  }
  return false;
}

// the calc's Move objects of moves it does not know (the LGPE set: Bouncy Bubble, Sparkly Swirl...) carry no category -> every
// 'is it a damaging / physical move' test would treat them as status moves; give them the dex category (harness R222.2101)
function fixMoveCats(p) {
  if (!p || !p.moves) return p;
  for (const m of p.moves) { const i = D.moveInfo(m.name); if (i && i.category && m.category !== i.category) { try { m.category = i.category; } catch (e) { /* frozen */ } } }
  return p;
}
function damagingMoves(p) { return p.moves.filter(m => m.category !== 'Status' || toID(m.name) === 'naturepower'); }

// Max-roll view of every player move vs the AI mon: used for "can the player KO / 2HKO / 3HKO the AI"
// views: [{v: max-roll value, crit: guaranteed crit, rolls, name}]. AI_CalcDamage roll mode 0 (the 'max' used by CanTargetFaintAi)
// returns a RANDOM rolled crit for a guaranteed crit (always-crit move or crit stage >= 3; w3 cluster E), so a threat built on such a
// move is random: threat.random = true and threat.sample() draws one value per crit move (scoreMoves re-scores each trial with it).
function threatFrom(views, ai, sample) {
  if (sample && exactDraws() && views.some(x => x.crit)) return Object.assign({}, rDist(threatDist(views, ai)));
  let best = 0, bestMove = null;
  for (const x of views) {
    const v = sample && x.crit ? rPick(x.rolls, 16) : x.v;
    if (v > best) { best = v; bestMove = x.name; }
  }
  const hp = ai.curHP();
  const koNow = best >= hp && !(sashOrSturdy(ai)); // AI DOES account for its own Sturdy/Sash (AI doc setup rule)
  return {best, bestMove, ko: koNow, twoHKO: best * 2 >= hp, threeHKO: best * 3 >= hp};
}
// exact mode: threatFrom(views, ai, true)'s outcomes with their probabilities. {best, bestMove} is the first strict maximum above 0
// (views in order, crit views drawn): view k at value v wins with P(k = v) * prod_{j<k} P(j < v) * prod_{j>k} P(j <= v)
const TDIST = new WeakMap();
function threatDist(views, ai) {
  const hp = ai.curHP(), c0 = TDIST.get(views); if (c0 && c0.hp === hp && c0.ai === ai) return c0.d;
  const ds = views.map(x => (x.crit ? valDist(x.rolls, 16) : new Map([[x.v, 1]]))), out = new Map();
  const add = (best, bestMove, w) => { const k = best + '|' + bestMove, o = out.get(k); if (o) o.w += w; else out.set(k, {v: {best, bestMove, ko: best >= hp && !(sashOrSturdy(ai)), twoHKO: best * 2 >= hp, threeHKO: best * 3 >= hp}, w}); };
  let p0 = 1; for (const d of ds) p0 *= pOf(d, v => !(v > 0)); if (p0 > 0) add(0, null, p0);
  ds.forEach((d, k) => { for (const [v, w] of d) { if (!(v > 0)) continue; let p = w; ds.forEach((e, j) => { if (j !== k) p *= pOf(e, x => (j < k ? x < v : x <= v)); }); if (p > 0) add(v, views[k].name, p); } });
  const d = [...out.values()]; TDIST.set(views, {hp, ai, d}); return d;
}
function playerThreat(player, ai, f, state = {}) {
  fixMoveCats(player); fixMoveCats(ai);
  let best = 0, bestMove = null, bestPri = 0;
  const views = [];
  const hpN = x => (/^hiddenpower/.test(x) ? 'hiddenpower' : x);   // R3-57: ROM move ids (one Hidden Power)
  const moves = state.playerLockedMove ? player.moves.filter(m => hpN(toID(m.name)) === hpN(toID(state.playerLockedMove))) : player.moves;
  for (const m of moves) {
    if (m.category === 'Status' && toID(m.name) !== 'naturepower') continue;
    // CanTargetFaintAi 0x0815f410 / ShouldRecover 0x08162288 / the other threat helpers skip your moves CheckMoveLimitations(you) blocks:
    // Belch before a berry, 0 PP, Disable, Encore (every other move), Torment (last move), Gravity, Throat Chop (harness SR4444.2983/912)
    if (toID(m.name) === 'belch' && !state.playerAteBerry) continue;
    { const pv0 = state.playerVolatiles || [], slot = player.moves.indexOf(m), id0 = hpN(toID(m.name)), fl = (D.moveInfo(m.name) || {}).flags || {};
      if (state.playerMovePP && slot >= 0 && state.playerMovePP[slot] === 0) continue;
      if (state.playerDisabledMove && hpN(toID(state.playerDisabledMove)) === id0) continue;
      if (state.playerEncoredMove && hpN(toID(state.playerEncoredMove)) !== id0) continue;
      if (pv0.includes('torment') && state.playerLastMove && hpN(toID(state.playerLastMove)) === id0) continue;
      if ((f && f.gravity && fl.gravity) || (pv0.includes('throatchop') && fl.sound)) continue;
      // R3-15: the AI's Imprison (it knows the move) and placeholder moves block your slot too (same CheckMoveLimitations)
      if ((state.aiVolatiles || []).includes('imprison') && ai.moves.some(mm => toID(mm.name) === id0)) continue;
      if (((romMove(m.name) || {}).effect) === 'PLACEHOLDER') continue; }
    const pv = state.playerVolatiles || [], av = state.aiVolatiles || [];
    const name = toID(m.name) === 'naturepower' ? naturePowerMove(f) : m.name;   // AI_CalcDamage resolves Nature Power
    const d = viewDamage(player, ai, name, f, 'battle', {revealed: av.includes('foresight') ? 'ghost' : av.includes('miracleeye') ? 'dark' : null, defVols: av, attVols: pv, airborne: pv.some(v => ['fly', 'bounce', 'skydrop', 'dig', 'dive', 'phantomforce', 'shadowforce'].includes(v)),
      semi: av.find(v => ['fly', 'bounce', 'skydrop', 'dig', 'dive', 'phantomforce', 'shadowforce'].includes(v))});
    if (!d) continue;
    // Ca$h bug doc / ROM gCurrentMove: the AI counts your Explosion WITHOUT the Def halving -- viewDamage now gives exactly that
    if (d.max === 0 && ((romMove(name) || {}).power || 0) > 0) d.max = 1;   // AI_CalcDamage never returns 0 for a move with power (immune = 1)
    views.push({v: d.max, crit: !!d.crit, rolls: d.rolls.slice(), name: m.name + (BOOM.has(toID(m.name)) && !(f && f.afterExplosion) ? ' (no Def-halving: AI view)' : '')});
  }
  const t = threatFrom(views, ai, false);
  t.random = views.some(x => x.crit && x.rolls[0] !== x.rolls[15]);
  t.sample = () => threatFrom(views, ai, true);
  return t;
}

// speed comparison the way the AI sees it in most rules = ROM RNB_IsTargetFasterRaw 0x08163834 (kill bonus, +11 priority, Moxie,
// speed moves, Final Gambit, Tailwind/TR in singles, Encore, Destiny Bond...): total speed only (GetBattlerTotalSpeedStat 0x0803d1e8
// has NO Lagging Tail), tie = AI faster, Trick Room inverts (tie still AI). Deterministic.
function aiIsFaster(ai, player, f, notes) {
  const sa = speedOf(ai, f), sp = speedOf(player, f);
  if (f.trickRoom) { if (notes) notes.add('Trick Room: assumed AI "faster" means it moves first (inverted speed).'); return sa <= sp; }
  return sa >= sp;
}
// ROM GetWhoStrikesFirst(ai, player, ignoreChosenMoves=1, aiCheck=1) 0x0803d5a0, used by RNB_Offensive/DefensiveSetupScore
// (-5 when it returns 1), Shell Smash's KO check and ShouldRecover (via AI_WhoStrikesFirst: FASTER iff 0). It sees the REAL
// hold effects: Lagging Tail / Full Incense holder last, Stall last; exact speed tie re-rolled per call: 50% 2 (tie) / 50% 0
// (TR: 50% 2 / 50% 1). Returns probabilities {p0: AI first, p1: AI second, p2: tie-code}. Quick Claw never assumed (aiCheck);
// Custap/Quick Draw protect-struct flags NOT modelled (open, fixes_log.md).
function aiStrikesFirst(ai, player, f, notes) {
  // GetWhoStrikesFirst 0x0803d5a0 (aiCheck=1, util_notes.md:25), same priority bracket: Custap Berry (HasEnoughHpToEatBerry(b, 4): hp <=
  // maxHP/4, or <= maxHP/2 with Gluttony; no Unnerve/As One on the other side; GetBattlerHoldEffect(TRUE): Klutz = none) moves first,
  // then Lagging Tail / Full Incense last, then Stall last, then speed. Quick Claw / Quick Draw are never assumed with aiCheck.
  const custap = (p, o) => p.hasItem('Custap Berry') && !p.hasAbility('Klutz') && !o.hasAbility('Unnerve', 'As One (Glastrier)', 'As One (Spectrier)', 'As One') &&
    p.curHP() > 0 && (p.curHP() <= Math.floor(p.maxHP() / 4) || (p.hasAbility('Gluttony') && p.curHP() <= Math.floor(p.maxHP() / 2)));
  const ca = custap(ai, player), cp = custap(player, ai);
  if (ca && !cp) { if (notes) notes.add('AI Custap Berry in range: setup/recovery rules treat the AI as moving first (GetWhoStrikesFirst).'); return {p0: 1, p1: 0, p2: 0}; }
  if (cp && !ca) return {p0: 0, p1: 1, p2: 0};
  const lag = p => p.hasItem('Lagging Tail', 'Full Incense');
  if (lag(player) && !lag(ai)) { if (notes) notes.add('You hold Lagging Tail: setup/recovery/Shell Smash rules treat the AI as moving first (GetWhoStrikesFirst); kill bonus/+11/speed rules do NOT see it (ROM RNB_IsTargetFasterRaw).'); return {p0: 1, p1: 0, p2: 0}; }
  if (lag(ai) && !lag(player)) return {p0: 0, p1: 1, p2: 0};
  const stall = p => p.hasAbility('Stall');
  if (stall(player) && !stall(ai)) return {p0: 1, p1: 0, p2: 0};
  if (stall(ai) && !stall(player)) return {p0: 0, p1: 1, p2: 0};
  const sa = speedOf(ai, f), sp = speedOf(player, f), tr = !!f.trickRoom;
  if (sa === sp) return tr ? {p0: 0, p1: 0.5, p2: 0.5} : {p0: 0.5, p1: 0, p2: 0.5};
  const aiFirst = tr ? sa < sp : sa > sp;
  return aiFirst ? {p0: 1, p1: 0, p2: 0} : {p0: 0, p1: 1, p2: 0};
}
const chance = p => p >= 1 ? true : p <= 0 ? false : rBelow(p);

// Damage the AI 'sees' for a move it cannot click (bug list): Poltergeist into an itemless target, Steel Roller with no
// terrain, Last Resort on its first turn out. Returns null when the move is clickable.
function phantomView(ai, player, name, id, f, state) {
  // (viewDamage itself now computes these as AI_CalcDamage does: opts.aiFails)
  // (Last Resort: NO phantom -- ROM GetMoveDamageResult 0x0815ee7c zeroes an unusable Last Resort before ranking)
  return null;
}
// (the phantom views are the ROM's simulatedDmg: they compete for BEST like any other roll; GetMoveDamageResult in pipelineTrial)


// ================= ROM flag pipeline (shared by singles and doubles) =================
// BattleAI_DoAIProcessing 0x08154d30, one trial = one GetAiLogicData 0x0815462c (one random roll per move): every usable move starts at
// 100; CheckBadMove -> TryToFaint -> CheckViability -> PreferStrongestMove (-> DoubleBattle in doubles) each add to the running score; a
// score < 1 is set to 0 before the next flag and stays 0; unusable moves (CheckMoveLimitations) start at 0. Tool score = ROM score - 100.
// GetMoveDamageResult 0x0815ee7c ('BEST'): ROM-ignored effects and power-0 moves are never BEST; every move's roll (0 for those, for Fake
// Out after the first turn, an unusable Last Resort, the U-turn rule, unusable moves) is clamped to your HP; a move is BEST iff its value
// equals the maximum (so all-immune movesets tie at 1 = all BEST).
const NO_FAINT = new Set(['EXPLOSION', 'FINAL_GAMBIT', 'ROLLOUT']);   // AI_TryToFaint 0x0815a05c kill-bonus exclusions
function pipelinePrep(mvs, st, ctx, escapeBlocked) {
  st.forEach((s, i) => { if (s.unusable && mvs[i].sim) mvs[i].sim = mvs[i].sim.map(() => 0); });
  const gmdrOk = mvs.map(m => !!m.sim && !ROM_IGNORED.has(m.rm.effect) && !(m.rm.power === 0 && m.id !== 'naturepower'));
  const gmdrZero = mvs.map((m, i) => !gmdrOk[i] || (m.rm.effect === 'FAKE_OUT' && !ctx.state.aiFirstTurn) || (m.rm.effect === 'LAST_RESORT' && lastResortUnusable(m, ctx)));
  return {gmdrOk, gmdrZero, escapeBlocked: !!escapeBlocked};
}
function pipelineTrial(mvs, st, ctx, pre) {
  if (exactDraws()) return pipelineTrialX(mvs, st, ctx, pre);
  const {player} = ctx;
  const roll = mvs.map(m => (!m.sim ? 0 : m.hitRolls && m.sim[15] > 0 ? Math.max(1, m.hitRolls.reduce((a, r) => a + rPick(r, 16), 0)) : rPick(m.sim, 16)));
  const hp = player.curHP();
  const killing = roll.map(v => v > 0 && v >= hp);   // CanIndexMoveFaintTarget 0x081607a0 (same roll)
  const dv = mvs.map((m, i) => (pre.gmdrZero[i] || (pre.escapeBlocked && m.rm.effect === 'HIT_ESCAPE' && roll[i] < hp) ? 0 : Math.min(roll[i], hp)));
  const dmax = Math.max(...dv);
  const best = mvs.map((m, i) => pre.gmdrOk[i] && dv[i] === dmax);
  return pipelineScore(mvs, st, ctx, pre, roll, killing, best);
}
// the scores once the rolls are known: killing / best per move, roll for threshold tests (rollGE; exact mode passes a lazy roll)
function pipelineScore(mvs, st, ctx, pre, roll, killing, best) {
  const {ai, player, aiFaster} = ctx;   // eslint-disable-line no-unused-vars
  const strong = i => (best[i] ? (rBelow(0.8) ? 6 : 8) : 0);   // PreferStrongestMove 0x0815dbf0: AI_RandLessThan(204) ? +6 : +8
  const scores = mvs.map((m, i) => {
    const s = st[i];
    if (s.unusable) return -100;
    let sc = 100 + s.bad.d + (s.bad.rand ? s.bad.rand(roll, killing[i]) : 0);   // CheckBadMove
    if (s.bad.zero || sc < 1) return -100;
    // CheckViability preamble 0x0815aa90: Moxie / Beast Boost / Chilling+Grim Neigh / As One +1 when the AI is not slower and this roll
    // kills (any effect, Explosion and Rollout included)
    const moxie = killing[i] && aiFaster && ai.hasAbility(...MOXIE_LIKE) ? 1 : 0;
    if (s.fixed !== undefined) {   // TryToFaint (+6 for power-0) + CheckViability folded into one value
      // (a fixed-scored move with ROM power > 0 -- Counter / Mirror Coat / Metal Burst... -- still gets TryToFaint's kill bonus when its
      // simulated roll kills: harness R5555.98 Mirror Coat 2..6 into 6 HP)
      const tf = m.rm.power > 0 && killing[i] && !NO_FAINT.has(m.rm.effect) && m.rm.effect !== 'OHKO' ? ((aiFaster || (m.info.priority > 0)) ? 6 : 3) : 0;
      sc += s.fixed + (s.rand ? s.rand(roll) : 0) + moxie + tf;
      if (sc < 1) return -100;
      sc += strong(i);
    } else if (killing[i] && s.killTotal) sc += s.killTotal();
    else {
      // TryToFaint
      if (m.rm.power === 0 && m.id !== 'naturepower') sc += 6;
      else if (m.rm.effect === 'OHKO') sc += 6;
      else if (killing[i] && !NO_FAINT.has(m.rm.effect)) sc += (aiFaster || (m.info.priority > 0)) ? 6 : 3;
      sc += moxie;
      if (!best[i] && s.nonHighest !== undefined) sc += s.nonHighest;
      if (s.extra) sc += s.extra(best[i], killing[i]);
      if (sc < 1) return -100;
      sc += strong(i);
    }
    if (s.dbl) { if (sc < 1) return -100; sc += s.dbl; }   // AI_DoubleBattle 0x0815a124 (flag 7, after PreferStrongest)
    return sc - 100;
  });
  return {scores, roll, killing, best};
}
// exact mode: the rolls reach the scores only through which moves deal the most damage (dv: clamped to your HP, 0 for the GMDR / U-turn
// rules), which rolls kill, and threshold tests (rollGE). The moves' rolls are independent, so the class (top value d, the moves S that
// reach it) has weight prod_{i in S} P(dv_i = d) prod_{i not in S} P(dv_i < d); given the class the rolls are independent again, and a
// lazy roll answers each question with its conditional probability. aiexact naive runs pipelineTrial's own draws instead (brute force).
const RDIST = new WeakMap(), PCLS = new WeakMap();
function rollDist(m) {   // pipelineTrial's roll for one move: value -> probability
  let d = RDIST.get(m); if (d) return d;
  if (!m.sim) d = new Map([[0, 1]]);
  else if (m.hitRolls && m.sim[15] > 0) {
    let acc = new Map([[0, 1]]);
    for (const r of m.hitRolls) { const h = valDist(r, 16), nx = new Map(); for (const [a, p] of acc) for (const [b, q] of h) nx.set(a + b, (nx.get(a + b) || 0) + p * q); acc = nx; }
    d = new Map(); for (const [v, p] of acc) { const x = Math.max(1, v); d.set(x, (d.get(x) || 0) + p); }
  } else d = valDist(m.sim, 16);
  RDIST.set(m, d); return d;
}
function pipelineClasses(mvs, pre, hp) {
  const c0 = PCLS.get(pre); if (c0 && c0.hp === hp && c0.mvs === mvs) return c0.cls;
  const n = mvs.length, R = mvs.map(rollDist);
  const dvOf = (i, v) => (pre.gmdrZero[i] || (pre.escapeBlocked && mvs[i].rm.effect === 'HIT_ESCAPE' && v < hp) ? 0 : Math.min(v, hp));
  const DV = R.map((r, i) => { const d = new Map(); for (const [v, w] of r) { const x = dvOf(i, v); d.set(x, (d.get(x) || 0) + w); } return d; });
  const tops = [...new Set(DV.flatMap(d => [...d.keys()]))].sort((a, b) => a - b), cls = [];
  for (const d of tops) {
    const eq = DV.map(m => m.get(d) || 0), lt = DV.map(m => pOf(m, x => x < d)), can = [];
    eq.forEach((e, i) => { if (e > 0) can.push(i); });
    for (let mask = 1; mask < (1 << can.length); mask++) {
      const inS = new Array(n).fill(false); can.forEach((i, b) => { if (mask & (1 << b)) inS[i] = true; });
      let w = 1; for (let i = 0; i < n && w > 0; i++) w *= inS[i] ? eq[i] : lt[i];
      if (w > 0) cls.push({v: {inS, cand: R.map((r, i) => [...r].filter(([v]) => (inS[i] ? dvOf(i, v) === d : dvOf(i, v) < d)))}, w});
    }
  }
  PCLS.set(pre, {hp, mvs, cls}); return cls;
}
// cand[i] = [[value, weight], ...]: what move i's roll can still be. ask(i, f): f(roll_i) with its conditional probability; roll[i] (and
// roll.ge(i, T)) the same through the vector the scoring reads
function lazyRolls(cand) {
  const c = cand.slice();
  const ask = (i, f) => { let t = 0, y = 0; for (const [v, w] of c[i]) { t += w; if (f(v)) y += w; } if (y <= 0) return false; if (y >= t) return true; const a = rBelow(y / t); c[i] = c[i].filter(([v]) => !!f(v) === a); return a; };
  const val = i => { if (c[i].length === 1) return c[i][0][0]; let t = 0; for (const [, w] of c[i]) t += w; const v = rDist(c[i].map(([x, w]) => ({v: x, w: w / t}))); c[i] = [[v, 1]]; return v; };
  const idx = k => typeof k === 'string' && /^\d+$/.test(k);
  const roll = new Proxy([], {get: (o, k) => (k === 'ge' ? (i, T) => ask(i, v => v >= T) : k === 'length' ? c.length : idx(k) ? val(+k) : o[k]), has: (o, k) => (idx(k) ? +k < c.length : k in o)});
  return {ask, roll};
}
function pipelineTrialX(mvs, st, ctx, pre) {
  if (!mvs.length) return pipelineScore(mvs, st, ctx, pre, [], [], []);
  const hp = ctx.player.curHP(), {inS, cand} = rDist(pipelineClasses(mvs, pre, hp)), L = lazyRolls(cand);
  const killing = mvs.map((m, i) => L.ask(i, v => v > 0 && v >= hp));   // CanIndexMoveFaintTarget (same roll)
  const best = mvs.map((m, i) => pre.gmdrOk[i] && inS[i]);
  return pipelineScore(mvs, st, ctx, pre, L.roll, killing, best);
}

// One AI move as the ROM's AI sees it: damage view, simulatedDmg (GetAiLogicData 0x0815462c -> AI_CalcDamage 0x0815ea38: ROM power 0 -> 0,
// otherwise at least 1, so an immune hit is 1; the bug-list phantom views of itemless Poltergeist / terrain-less Steel Roller ARE the
// ROM's simulatedDmg). Nature Power is scored as the move it calls (AI_CalcDamage, CheckBadMove and CheckViability all resolve it with
// GetNaturePowerMove 0x0806b834); `label` keeps the slot's own name for the output.
function naturePowerMove(f) {
  const t = {Misty: 'Moonblast', Electric: 'Thunderbolt', Grassy: 'Energy Ball', Psychic: 'Psychic'}[f && f.terrain];
  return t || (f && f.naturePowerMove) || 'Tri Attack';   // sNaturePowerMoves[gBattleTerrain] (0x083af73e): buildings = Tri Attack
}
function aiMoveEntry(ai, player, label, f, state, notes) {
  const name = toID(label) === 'naturepower' ? naturePowerMove(f) : label;
  const info = fieldInfo(D.moveInfo(name), ai, f);
  const id = toID(name);
  const pv = state.playerVolatiles || [];
  const semi = ['dig', 'dive', 'fly', 'bounce', 'skydrop', 'phantomforce', 'shadowforce'].find(k => pv.includes(k));
  const revealed = pv.includes('foresight') ? 'ghost' : pv.includes('miracleeye') ? 'dark' : null;
  // BUG-755: last move failed = explicit state flag (sim: u.__rnbLMF) or, for a hand-given --last-move, a damaging move that does 0 to the player (immune)
  let lmf = !!state.aiLastMoveFailed;
  if (id === 'stompingtantrum' && state.aiLastMoveFailed === undefined && state.aiLastMove) { const lid = toID(state.aiLastMove); lmf = romEffZero({id: lid, info: fieldInfo(D.moveInfo(state.aiLastMove), ai, f)}, {ai, player, f, state}); }
  const dmg = info && info.category !== 'Status' ? viewDamage(ai, player, name, f, 'battle', {semi, revealed, defVols: pv, attVols: state.aiVolatiles || [], lmf}) : null;
  const phantom = phantomView(ai, player, name, id, f, state);
  if (dmg && dmg.aiBlind && notes) notes.add(dmg.aiBlind);
  if (name !== label && notes) notes.add(`Nature Power: scored as ${name} (the move it calls here)`);
  const rm = romMove(name) || {};
  const src = phantom || dmg;
  const sim = info && info.category !== 'Status' && src ? (rm.power === 0 ? Array(16).fill(0) : src.rolls.map(v => Math.max(1, v))) : null;
  const hitRolls = src && src.hitRolls && src.max > 1 ? src.hitRolls : null;
  // R2-V49: the effectiveness byte comes from the move's DYNAMIC type (SetTypeBeforeUsingMove: Normalize, -ate abilities, Liquid Voice,
  // Weather Ball...; Protean keeps the real type), as the calc resolved it (val v1r R7102.1168: Normalize Blaze Kick is not SE -> no high-crit +1)
  const effTy = info ? aiMoveType({id, name, info, dmg}, ai) : null;
  return {name, label, id, info, dmg, phantom, rm, sim, hitRolls, eff: info ? effectiveness(effTy && effTy !== info.type ? Object.assign({}, info, {type: effTy}) : info, player, f) : 1};
}

// ---------------- AI move scoring (singles) ----------------
// state: {f (field obj), aiFirstTurn, aiLastMove, aiProtectCount, playerLastMove, playerLockedMove,
//         aiAlive (number of AI mons alive incl. active), playerAlive, partner (doubles), trials}
// Focus Energy / Laser Focus volatiles (state.aiVolatiles / playerVolatiles) feed the crit-stage view (meta.focusEnergy / meta.laserFocus)
function withCritVolatiles(p, vols) {
  if (!vols || !(vols.includes('focusenergy') || vols.includes('laserfocus'))) return p;
  const q = M.withState(p); q.meta = Object.assign({}, p.meta, {focusEnergy: (p.meta && p.meta.focusEnergy) || vols.includes('focusenergy'), laserFocus: vols.includes('laserfocus')});
  return q;
}
// GetBattlerTotalSpeedStat uses GetBattlerHoldEffect: Embargo / Magic Room switch Choice Scarf / Iron Ball / Quick Powder off (harness
// R5555.55: embargoed Choice Scarf). meta.itemOff marks such a mon (set by scoreMoves / scoreMovesDoubles).
function speedOf(p, f) { if (p && p.meta && p.meta.itemOff && p.item) { const m0 = p.meta; p = M.withState(p, {item: ''}); p.meta = m0; } return E.speed(p, f); }
// R3-59: the hold effect the ROM AI reads (GetBattlerHoldEffect: 0 under Embargo / Magic Room / Klutz) -- v3s SR9304.601 Power Herb Razor Wind in Magic Room
function holdOn(p) { return !!p && !(p.meta && p.meta.itemOff) && !p.hasAbility('Klutz'); }
function markItemOff(p, vols, f) { if (!p || !(((vols || []).includes('embargo')) || (f && f.magicRoom))) return p; const q = M.withState(p); q.meta = Object.assign({}, p.meta, {itemOff: true}); return q; }
// R3-02: Forecast form on the field. A real battle turns an active Castform into Castform-Sunny/Rainy/Snowy (Fire/Water/Ice) on entry in
// effective weather (no Cloud Nine / Air Lock out); the calc changes the type only inside its damage call, so the AI's own type checks
// (CheckBadMove immunity, STAB...) saw Normal (harness R8202.971 Castform in rain: Night Shade not immune, ROM species 1052).
// Switch-in candidates are NOT changed (the picker builds them from the party mon: base form).
function withForecast(p, f, others) {
  if (!p || !p.hasAbility || !p.hasAbility('Forecast') || !p.named('Castform')) return p;
  const t = {Sun: 'Fire', 'Harsh Sunshine': 'Fire', Rain: 'Water', 'Heavy Rain': 'Water', Hail: 'Ice', Snow: 'Ice'}[(f || {}).weather];
  if (!t || [p, ...(others || [])].some(o => o && o.hasAbility && o.hasAbility('Cloud Nine', 'Air Lock'))) return p;
  const q = M.withState(p); q.meta = p.meta; q.types = [t]; return q;
}
// ROM aiFlags of the trainer that owns this AI mon (D.TRAINER_ROM, parity W4): 0 only for Wally #656; undefined = assume 0x27
function aiFlagsOf(p) {
  const tr = D.TRAINER_ROM && p && p.meta && p.meta.trainer && D.TRAINER_ROM[p.meta.trainer];
  if (!tr || !Array.isArray(tr.aiFlags) || !tr.aiFlags.length) return undefined;
  return tr.aiFlags.every(x => x === 0) ? 0 : tr.aiFlags.find(x => x !== 0);
}
function scoreMoves(ai, player, state = {}) {
  // state.exact: exact odds instead of trials. The draws made while the decision is set up (before the trials) are enumerated around the
  // whole scoring (one pass per outcome, weighted); each pass then enumerates one trial's draws (below). Sampling draws the setup once
  // and reuses it for every trial; the ROM draws everything afresh each turn, which is what the two layers together give.
  if (state.exact && !state.exactPass) return mergeExact(() => scoreMoves(ai, player, Object.assign({}, state, {exactPass: true})));
  fixMoveCats(ai); fixMoveCats(player); (state.aiBench || []).forEach(fixMoveCats);
  ai = withCritVolatiles(ai, state.aiVolatiles); player = withCritVolatiles(player, state.playerVolatiles);
  if (state.aiStockpile) { const m0 = ai.meta; ai = M.withState(ai); ai.meta = Object.assign({}, m0, {stockpile: state.aiStockpile}); }   // R3-30
  const f = state.f || {};
  { const a0 = ai; ai = withForecast(ai, f, [player]); player = withForecast(player, f, [a0]); }
  ai = markItemOff(ai, state.aiVolatiles, f); player = markItemOff(player, state.playerVolatiles, f);
  const notes = new Set();
  const trials = state.trials || 20000;
  const aiFaster = aiIsFaster(ai, player, f, notes);
  const wsf = aiStrikesFirst(ai, player, f, notes);
  const threat = playerThreat(player, ai, f, state);
  const aiHPpct = 100 * ai.curHP() / ai.maxHP();
  const pHPpct = 100 * player.curHP() / player.maxHP();
  const incap = isIncapacitated(player, state);

  // precompute AI damage views
  const mvs = ai.moves.map(m => aiMoveEntry(ai, player, m.name, f, state, notes));
  const hasPhys = player.moves.some(m => m.category === 'Physical');
  const hasSpec = player.moves.some(m => m.category === 'Special');

  // ROM GetMoveDamageResult 0x0815ee7c: U-turn/Volt Switch/Flip Turn (EFFECT_HIT_ESCAPE) count as 0 damage for 'highest' when
  // your RAW Speed stat <= the AI's (gBattleMons[].speed: no stages/paralysis/items), the AI has no hard-switch target
  // (FUN_0807b810 == 6: every bench mon is OHKO'd or 2HKO'd-while-slower, or no bench) and the roll does not kill.
  // Bench known only via state.aiBench (sim / CLI --bench); otherwise only when state.aiAlive <= 1.
  // escapeBlocked only matters to a U-turn / Volt Switch / Flip Turn (pipelineTrial, the note below). Without one in the moveset the bench scan
  // behind it (hardSwitchTarget: every bench mon's damage both ways) is skipped, but only when the scan could not have drawn a random number:
  // it draws one per guaranteed-crit view it reaches (scoreH), and no view can be a guaranteed crit without a sign critSign() finds, so the
  // trials below get the same random stream either way (line checker speed, 2026-11-28: half of each scoring was this scan).
  const pivot = mvs.some(m => (m.rm && m.rm.effect === 'HIT_ESCAPE') || ['uturn', 'voltswitch', 'flipturn'].includes(m.id));
  const escapeBlocked = LAZY_ESCAPE.on && !pivot && Array.isArray(state.aiBench) && (state.exact || !critSign([player, ...state.aiBench], state.playerVolatiles)) ? false : (() => {   // exact mode: no stream to keep in step
    let none;
    if (Array.isArray(state.aiBench)) none = noSwitchIn(hardSwitchTarget(state.aiBench, player, f, {movedFirst: ai.meta && ai.meta.movedFirst, playerVolatiles: state.playerVolatiles, sameMoveTurns: ai.meta ? ai.meta.sameMoveTurns : undefined, exact: !!state.exact}), state.exact);
    else if ((state.aiAlive || 2) <= 1) none = true;
    else return false;
    const raw = p => (p.rawStats && p.rawStats.spe) || p.stats.spe;
    return none && raw(player) <= raw(ai);
  })();
  if (escapeBlocked && mvs.some(m => ['uturn', 'voltswitch', 'flipturn'].includes(m.id))) notes.add('Pivot move: AI has no switch-in and is not slower (raw Speed): U-turn/Volt Switch/Flip Turn cannot be its highest-damage move unless it kills (ROM GetMoveDamageResult).');
  const ctx = {ai, player, f, state, aiFaster, wsf, threat, aiHPpct, pHPpct, incap, hasPhys, hasSpec, notes, mvs};
  slotEffects(mvs, ctx, mvs.map(m => !!moveUnusable(m, ctx)));
  const static_ = mvs.map(m => staticScore(m, ctx));

  // ROM flag pipeline per trial (BattleAI_DoAIProcessing 0x08154d30; one GetAiLogicData = one random roll per move): every usable move
  // starts at 100; CheckBadMove -> TryToFaint -> CheckViability -> PreferStrongestMove each add to the running score; a score < 1 is set
  // to 0 before the next flag and stays 0; unusable moves (CheckMoveLimitations) start at 0. Tool score = ROM score - 100.
  // GetMoveDamageResult 0x0815ee7c ('BEST'): ROM-ignored effects and power-0 moves are never BEST; every move's roll (0 for those, for Fake
  // Out after the first turn, an unusable Last Resort, the U-turn rule; 0 for unusable moves) is clamped to your HP and a move is BEST
  // iff its value equals the maximum (so all-immune movesets tie at 1 = all BEST).
  const pre = pipelinePrep(mvs, static_, ctx, escapeBlocked);
  // guaranteed crits make every max-roll KO check random (w3 cluster E): then each trial re-scores with one sampled threat / KO view
  const critRandom = threat.random || mvs.some(m => m.dmg && m.dmg.crit && m.dmg.rolls[0] !== m.dmg.rolls[15]);
  if (critRandom) notes.add('A guaranteed crit is involved: the AI\'s max-roll KO checks use a random crit roll each turn (ROM AI_CalcDamage roll mode 0).');
  const counts = {}; mvs.forEach(m => counts[m.label] = 0);
  const scoreSamples = mvs.map(() => []);
  if (state.exact) {   // every outcome of one trial, weighted: counts become the exact pick probabilities, score ranges the exact support
    const lo = mvs.map(() => Infinity), hi = mvs.map(() => -Infinity);
    EX.explore(RNG, () => {
      let st = static_, pr = pre, cx = ctx;
      if (critRandom) {
        cx = Object.assign({}, ctx, {threat: threat.sample(), threat0: threat, sampleCrit: true, _aiCanKO: undefined});
        st = mvs.map(m => staticScore(m, cx)); pr = pipelinePrep(mvs, st, cx, escapeBlocked);
      }
      const {scores} = pipelineTrial(mvs, st, cx, pr);
      const mx = Math.max(...scores), top = scores.map((v, i) => i).filter(i => scores[i] === mx);
      return {scores, pick: top[rIndex(top.length)]};
    }, (r, w) => { counts[mvs[r.pick].label] += w; r.scores.forEach((v, i) => { if (v < lo[i]) lo[i] = v; if (v > hi[i]) hi[i] = v; }); });
    mvs.forEach((m, i) => scoreSamples[i].push(lo[i], hi[i]));
  } else for (let t = 0; t < trials; t++) {
    let st = static_, pr = pre, cx = ctx;
    if (critRandom) {
      cx = Object.assign({}, ctx, {threat: threat.sample(), threat0: threat, sampleCrit: true, _aiCanKO: undefined});
      st = mvs.map(m => staticScore(m, cx)); pr = pipelinePrep(mvs, st, cx, escapeBlocked);
    }
    const {scores, roll} = pipelineTrial(mvs, st, cx, pr);
    scores.forEach((v, i) => { if (t < 2000) scoreSamples[i].push(v); });
    const mx = Math.max(...scores);
    const top = scores.map((v, i) => i).filter(i => scores[i] === mx);
    counts[mvs[top[rIndex(top.length)]].label] += 1;
  }
  const probs = Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, state.exact ? v : v / trials]));
  const detail = mvs.map((m, i) => ({
    move: m.label, prob: probs[m.label],
    dmg: m.dmg ? {min: m.dmg.min, max: m.dmg.max, minPct: +m.dmg.minPct.toFixed(1), maxPct: +m.dmg.maxPct.toFixed(1),
      killRollFrac: m.dmg.max ? m.dmg.rolls.filter(v => kills(v, m.dmg, player)).length / 16 : 0, crit: m.dmg.crit, realZero: !!m.dmg.realZero} : null,
    scoreRange: [Math.min(...scoreSamples[i]), Math.max(...scoreSamples[i])],
    why: static_[i].why || '',
  }));
  static_.forEach(s => s.note && notes.add(s.note));
  // BUG-73 / parity W4 R2: a trainer with aiFlags 0 (ROM gTrainers: only #656 Wally, Mauville; D.TRAINER_ROM) runs no AI flag: every usable
  // move keeps the starting score 100 (unusable ones start at 0, CheckMoveLimitations) and the pick is uniform among the tied best =
  // uniform over usable moves. Inferred from the ROM flag pipeline (BattleAI_DoAIProcessing, w1 notes), UNVERIFIED by a ROM case; "usable"
  // = ai.js moveUnusable (the same filter the 0x27 model uses).
  if (aiFlagsOf(ai) === 0) {
    const us = mvs.map(m => !moveUnusable(m, ctx)), any = us.some(Boolean), nU = any ? us.filter(Boolean).length : mvs.length;
    for (const k of Object.keys(probs)) probs[k] = 0;
    mvs.forEach((m, i) => { if (us[i] || !any) probs[m.label] += 1 / nU; });
    detail.forEach((d, i) => { d.prob = probs[mvs[i].label]; d.why = (us[i] || !any) ? 'aiFlags 0 (no AI): uniform over usable moves' : 'aiFlags 0: unusable'; });
    notes.add(`aiFlags 0 (${ai.meta.trainer}): this trainer has NO move-scoring AI: each usable move 1/${nU} (UNVERIFIED usable-move filter); the score rows above do not apply.`);
  }
  return {probs, detail, aiFaster, aiSpeed: speedOf(ai, f), playerSpeed: speedOf(player, f),
    playerThreat: threat, notes: [...notes]};
}

// exact odds, outer layer (singles and doubles): pass() = one exact scoring whose setup draws the explorer answers; the passes merge by
// weight: probs and detail[i].prob add up, score ranges widen, notes unite. Other fields come from the first pass (they do not depend
// on the draws, except detail text such as 'why'); doubles: pick = the most likely key's pick.
function mergeExact(pass) {
  let out = null; const picks = new Map();
  EX.explore(RNG, pass, (r, w) => {
    if (!out) out = Object.assign({}, r, {probs: {}, notes: [...(r.notes || [])], detail: (r.detail || []).map(d => (d.prob === undefined ? d : Object.assign({}, d, {prob: 0, scoreRange: d.scoreRange ? d.scoreRange.slice() : d.scoreRange})))});
    for (const [k, v] of Object.entries(r.probs)) out.probs[k] = (out.probs[k] || 0) + w * v;
    (r.detail || []).forEach((d, i) => { const o = out.detail[i]; if (!o || o.prob === undefined) return; o.prob += w * (d.prob || 0); if (d.scoreRange && o.scoreRange) { o.scoreRange[0] = Math.min(o.scoreRange[0], d.scoreRange[0]); o.scoreRange[1] = Math.max(o.scoreRange[1], d.scoreRange[1]); } });
    for (const n of r.notes || []) if (!out.notes.includes(n)) out.notes.push(n);
    if (r.picks) for (const [k, q] of r.picks) if (!picks.has(k)) picks.set(k, q);
  });
  if (picks.size) Object.defineProperty(out, 'pickMap', {value: picks});   // key -> pick, for callers that replay each pick (sim2.aiMoveOdds); not enumerable: results stay the same JSON
  if (out.picks) { delete out.picks; out.probs = Object.fromEntries(Object.entries(out.probs).sort((a, b) => b[1] - a[1])); let best = null; for (const [k, v] of Object.entries(out.probs)) if (best === null || v > out.probs[best]) best = k; out.pick = best === null ? null : picks.get(best); }
  return out;
}
// the U-turn rule's 'no switch-in' (FUN_0807b810 == 6): sampled = this call's pick; exact = drawn once with its exact probability
const noSwitchIn = (t, exact) => (exact ? rBelow(t.distNone) : t.idx < 0);

// ================= ROM AI_CheckBadMove 0x08154e1c (decomp ai_named.c:2748-5805) =================
// The flag pipeline (BattleAI_DoAIProcessing 0x08154d30): CheckBadMove -> TryToFaint -> CheckViability -> PreferStrongestMove (doubles:
// + DoubleBattle), each ADDING to the running score that starts at 100; CheckBadMove's penalties are not terminal (later flags still add).
// checkBadMove returns {d: static delta, zero: the ROM returns 0 (dead move, no later flag runs), rand(roll, kill): per-trial delta, why}.
// Generic part (everything up to the effect switch) returns at its first penalty; all generic deltas are -20 (Shield Dust / Inner Focus
// vs Fake Out -40). The effect switch (jump table 0x08155b24) is read from the disassembly (fix/re/cbm_chunk*.md); its exit 0x0815a03c
// clamps a negative score to 0.
const STAT_LOWERING = new Set(['ATTACK_DOWN', 'DEFENSE_DOWN', 'SPEED_DOWN', 'SPECIAL_ATTACK_DOWN', 'SPECIAL_DEFENSE_DOWN', 'ACCURACY_DOWN', 'EVASION_DOWN',
  'ATTACK_DOWN_2', 'DEFENSE_DOWN_2', 'SPEED_DOWN_2', 'SPECIAL_ATTACK_DOWN_2', 'SPECIAL_DEFENSE_DOWN_2', 'ACCURACY_DOWN_2', 'EVASION_DOWN_2']);   // IsStatLoweringMoveEffect 0x0815fc60
const NONVOL_STATUS = new Set(['SLEEP', 'TOXIC', 'POISON', 'PARALYZE', 'WILL_O_WISP', 'YAWN']);   // IsNonVolatileStatusMoveEffect 0x0815fc0c (no Dark Void)
const CONFUSION_EFF = new Set(['CONFUSE', 'SWAGGER', 'FLATTER', 'TEETER_DANCE']);   // IsConfusionMoveEffect 0x0815fc38
const AROMA_VEIL_MOVES = set(['Encore', 'Disable', 'Attract', 'Taunt', 'Torment', 'Heal Block']);   // IsAromaVeilProtectedMove 0x0815fbc4
const IGNORE_ABILITY_MOVES = set(['Moongeist Beam', 'Sunsteel Strike', 'Photon Geyser']);   // DoesBattlerIgnoreAbilityChecks 0x0815faec list (+3 Z-moves)
const SLEEP_EFF = new Set(['SLEEP', 'YAWN', 'DARK_VOID']);
const MF = {contact: 1, magicCoat: 4, highCrit: 0x40, underground: 0x4000, underwater: 0x8000, sound: 0x10000, ballistic: 0x20000, powder: 0x80000, inAir: 0x800000, thaw: 0x2000000};
const ROM_IGNORED = new Set(['EXPLOSION', 'FINAL_GAMBIT', 'RELIC_SONG', 'ROLLOUT', 'COUNTER', 'MIRROR_COAT', 'METAL_BURST', 'TWO_TURNS_ATTACK', 'METEOR_BEAM', 'TRAP', 'FUTURE_SIGHT']);   // GetMoveDamageResult list 0x086b10f8
// IsHealBlockPreventingMove 0x08041784: effect list (R&B: Soft-Boiled / Milk Drink and Shore Up are NOT in it)
const HEAL_BLOCKED = new Set(['ABSORB', 'DREAM_EATER', 'RESTORE_HP', 'REST', 'HEALING_WISH', 'MORNING_SUN', 'SYNTHESIS', 'MOONLIGHT', 'WISH', 'ROOST', 'HEAL_PULSE', 'STRENGTH_SAP', 'JUNGLE_HEALING']);
const moldBreaker = p => p.hasAbility('Mold Breaker', 'Teravolt', 'Turboblaze');
// the AI's move type (SetTypeBeforeUsingMove: Weather Ball, Hidden Power, -ate abilities...): the calc's resolved type when there is one
// (Protean / Libero: the effectiveness is computed from the REAL move type even though the damage uses type1, so prefer m.info's type)
function aiMoveType(m, att) {
  if (att && att.hasAbility('Protean', 'Libero')) return /^hiddenpower/.test(m.id) ? new calc.Move(gen, m.name).type : m.info && m.info.type;
  return (m.dmg && m.dmg.move && m.dmg.move.type) || (m.info && m.info.type);
}
// engine IsBattlerGrounded (gStatuses3 Magnet Rise / Telekinesis / Ingrain / Smack Down, real items, Gravity)
function engineGrounded(p, f, vols) {
  if ((f && f.gravity) || vols.includes('ingrain') || vols.includes('smackdown') || p.hasItem('Iron Ball')) return true;
  if (vols.includes('telekinesis') || vols.includes('magnetrise') || p.hasItem('Air Balloon') || (p.hasAbility('Levitate') && !vols.includes('gastroacid')) || p.hasType('Flying')) return false;   // R3-42: engine IsBattlerGrounded reads GetBattlerAbility (Gastro Acid)
  return true;
}
// AI_IsTerrainAffected 0x0815fa04: terrain up && AI_IsBattlerGrounded (aiData view: your Air Balloon / Iron Ball are invisible)
function aiGrounded(p, f, vols, side) {
  if ((f && f.gravity) || vols.includes('ingrain') || vols.includes('smackdown') || (side === 'ai' && p.hasItem('Iron Ball'))) return true;
  if (vols.includes('telekinesis') || vols.includes('magnetrise') || (side === 'ai' && p.hasItem('Air Balloon')) || p.hasAbility('Levitate') || p.hasType('Flying')) return false;
  return true;
}
function terrainAffects(p, f, vols, terrain) {
  if (!f || f.terrain !== terrain) return false;
  if (vols.some(v => ['fly', 'bounce', 'dig', 'dive', 'phantomforce', 'shadowforce'].includes(v))) return false;   // gStatuses3 semi-invulnerable
  return aiGrounded(p, f, vols, 'player');
}
// ROM effectiveness enum == x0 for a damaging move (AI_CalcDamage 0x0815ea38: CalculateMoveDamageAndEffectiveness multiplier, then
// RNB_IsAbilityImmuneToMoveType 0x0815eddc: Levitate / Flash Fire / Water Absorb / Dry Skin / Storm Drain / Sap Sipper / Volt Absorb /
// Motor Drive / Lightning Rod unless Mold Breaker / Teravolt / Turboblaze)
function romEffZero(m, c) { return !!m.info && m.info.category !== 'Status' && (abilityImmune(m, c) || typeImmune(m, c)); }
function abilityImmune(m, c) {
  if (moldBreaker(c.ai)) return false;
  const imm = {Ground: ['Levitate'], Fire: ['Flash Fire'], Water: ['Water Absorb', 'Dry Skin', 'Storm Drain'], Grass: ['Sap Sipper'], Electric: ['Volt Absorb', 'Motor Drive', 'Lightning Rod']}[aiMoveType(m, c.ai)];
  return !!imm && c.player.hasAbility(...imm);
}
// the type multiplier itself == 0 (CalcTypeEffectivenessMultiplier: chart + Scrappy / Foresight / Miracle Eye / grounding / Ring Target)
function typeImmune(m, c) {
  const {ai, player, f, state} = c;
  if (!m.info) return false;
  const type = aiMoveType(m, ai);
  const pv = state.playerVolatiles || [];
  const tt = gen.types.get(toID(type));
  if (!tt) return false;
  let e = 1;
  for (const t of player.types) {
    let x = tt.effectiveness[t];
    if (x === 0 && t === 'Ghost' && (type === 'Normal' || type === 'Fighting') && ((ai.hasAbility('Scrappy', "Mind's Eye") && !(state.aiVolatiles || []).includes('gastroacid')) || pv.includes('foresight'))) x = 1;   // R3-37 gastro
    if (x === 0 && t === 'Dark' && type === 'Psychic' && pv.includes('miracleeye')) x = 1;
    if (x === 0 && t === 'Flying' && type === 'Ground' && (m.id === 'thousandarrows' || f.gravity || pv.includes('ingrain') || pv.includes('smackdown') || (player.hasItem('Iron Ball') && holdOn(player)))) x = 1;   // R3-60: Iron Ball off under Magic Room / Embargo (r359 pball)
    // R3-60: the ROM AI view ignores Ring Target on either side (r359 ringtarget: EQ into a Ring-Target Flying = immune -20, damage 1; r360 airt)
    if (x === 0 && t === 'Ghost' && m.id === 'glare') x = 1;
    e *= x;
  }
  if (m.id === 'sheercold' && player.hasType('Ice')) e = 0;
  // Wonder Guard zeroes the multiplier of a non-super-effective move with power (engine CalcTypeEffectivenessMultiplier), so the
  // generic x0 -20 fires before CheckBadMove's Wonder Guard 'return 0' (that one is only reached by power-0 slots; harness R21.1978)
  if (e > 0 && e <= 1 && player.hasAbility('Wonder Guard') && !pv.includes('gastroacid') && ((m.rm || romMove(m.name) || {}).power || 0) > 0) e = 0;   // R3-40: a Gastro-Acided Wonder Guard is off (X32.effz.5230 / X32.abil.2098)
  if (e && type === 'Ground' && m.id !== 'thousandarrows' && !engineGrounded(player, f, pv)) e = 0;
  return e === 0;
}
// aiData->effectiveness of a slot (GetAiLogicData 0x0815462c): power > 0 -> the real multiplier; ROM power 0 (status moves, Wring Out,
// Trump Card...) -> AI_CalcDamage skips the calc and writes AI_GetEffectiveness(an uninitialised local) = the multiplier left on the stack
// by the previous AI_CalcDamage call: the nearest earlier power > 0 slot's result, x0 when there is none (harness: rnd1 Wring Out /
// Trump Card 11/11). scoreMoves stores it as m.slotEff0.
function aiEffZero(m, c) { return m.slotEff0 !== undefined ? m.slotEff0 : romEffZero(m, c); }
function slotEffects(mvs, c, unusable, init) {
  // R3-38: init = the stale multiplier left by the previous AI_CalcDamage call of GetAiLogicData (doubles: the earlier target / the
  // other AI battler's loop); singles and the first call = x0
  let residue = init ? init.residue : true, residueVal = init ? init.residueVal : 0;   // x0 before any damaging calc
  mvs.forEach((m, i) => {
    const pw = (m.rm || {}).power || 0;
    if (unusable && unusable[i]) { m.slotEff0 = true; return; }   // not calculated: the out byte stays 0
    if (pw > 0 || m.id === 'naturepower') { residue = typeImmune(m, c); residueVal = residue ? 0 : m.eff; m.slotEff0 = residue || abilityImmune(m, c); }   // the ability rule zeroes only the out byte
    else {
      m.slotEff0 = residue;
      // R2-V43: the whole stale byte, not only 'x0': CheckBadMove's Wonder Guard 'effectiveness < x2 -> return 0' (and every other m.eff
      // test) reads aiData->effectiveness of THIS slot = the previous damaging slot's multiplier (gen_cov_r2 C1.defog: Defog into Shedinja
      // = 0 in the ROM, the tool used Defog's own Flying x2)
      m.eff = residueVal;
    }
  });
  return {residue, residueVal};
}
// R3-38 GetAiLogicData 0x0815462c loops atk = every live AI battler (0..3 order), def = every other battler (0..3 order), move slots 0..3;
// the multiplier of the LAST power > 0 calc of a battler pair carries into the next pair's power-0 slots. lastSlotEff: that value for
// att's moveset into def (type chart only; usable slots only).
function lastSlotEff(att, def, f, vols) {
  let r = null;
  for (const mm of att.moves || []) {
    const rm = romMove(mm.name) || {}; if (!((rm.power || 0) > 0)) continue;
    const info = D.moveInfo(mm.name); if (!info) continue;
    let e = effectiveness(info, def);
    if (e && info.type === 'Ground' && toID(mm.name) !== 'thousandarrows' && !engineGrounded(def, f, vols || [])) e = 0;
    r = {residue: e === 0, residueVal: e};
  }
  return r;
}
// a type multiplier of 0 also comes from: Sheer Cold vs an Ice type (gen7+ rule, so CheckBadMove's own 'Sheer Cold into Ice -> 0' case
// is unreachable: the generic x0 -20 returns first; harness T801), Glare hits Ghosts (B_GLARE_GHOST)
// IsSemiInvulnerable 0x0815fd40 (gStatuses3 + the move's ROM flags)
function romSemiInvulnerable(pv, rm) {
  const fl = rm.flags || 0;
  if (pv.includes('phantomforce') || pv.includes('shadowforce')) return true;
  if ((pv.includes('fly') || pv.includes('bounce') || pv.includes('skydrop')) && !(fl & MF.inAir)) return true;
  if (pv.includes('dive') && !(fl & MF.underwater)) return true;
  if (pv.includes('dig') && !(fl & MF.underground)) return true;
  return false;
}
function checkBadMove(m, c) {
  const {ai, player, f, state, aiFaster, threat} = c;
  const rm = m.rmOverride || romMove(m.name) || {}, eff = rm.effect || '', fl = rm.flags || 0, tgt = rm.target || 0;
  const status = rm.split === 2, type = aiMoveType(m, ai), id = m.id;
  const pv = state.playerVolatiles || [];
  let prio = (m.info && m.info.priority) || 0;   // GetMovePriority (fieldInfo: Prankster / Gale Wings / Triage / Grassy Glide)
  // R3-10: for Nature Power the generic part reads the SLOT's priority / split (GetMovePriority(atk, Nature Power): status -> Prankster +1),
  // while the effect switch scores the called move (gen_cov_r3 X31.field.175/421/892/1120: Prankster Nature Power into a Dark type -20)
  const slotNP = !!(m.label && toID(m.label) === 'naturepower' && m.id !== 'naturepower');
  if (slotNP) prio = ai.hasAbility('Prankster') ? 1 : 0;
  const R = (d, why) => ({d, why: `${why}: ${d} (CheckBadMove)`});
  const Z = why => ({d: 0, zero: true, why: `${why}: score 0 (CheckBadMove)`});
  if (!(tgt & 0x10)) {   // not MOVE_TARGET_USER / ALL_BATTLERS
    // IsAffectedByPowder(def, aiData ability, holdEffect = 0 for you: Safety Goggles invisible)
    if ((fl & MF.powder) && (player.hasType('Grass') || player.hasAbility('Overcoat'))) return R(-20, 'powder move into Grass/Overcoat');
    // Ground move, you not grounded (engine IsBattlerGrounded) && ((Levitate && the AI IGNORES abilities: 1.3 inverted-logic bug) ||
    // Air Balloon via holdEffects (invisible for you) || Magnet Rise / Telekinesis) && not Thousand Arrows
    if (type === 'Ground' && !engineGrounded(player, f, pv) && ((player.hasAbility('Levitate') && (moldBreaker(ai) || IGNORE_ABILITY_MOVES.has(id))) ||
        pv.includes('magnetrise') || pv.includes('telekinesis')) && id !== 'thousandarrows') return R(-20, 'Ground move into an ungrounded target');
    if (romSemiInvulnerable(pv, rm) && eff !== 'SEMI_INVULNERABLE' && aiFaster) return R(-20, 'you are semi-invulnerable and the AI is not slower');
    if (!status && aiEffZero(m, c)) return R(-20, 'immune (effectiveness x0)');
    if (!(moldBreaker(ai) || IGNORE_ABILITY_MOVES.has(id))) {   // defender ability, jump table 0x0815507c
      const ab = player.ability || '';
      const pen = (() => {
        switch (ab) {
          case 'Magic Guard': return ['LEECH_SEED', 'TOXIC', 'POISON', 'WILL_O_WISP'].includes(eff) || (eff === 'CURSE' && ai.hasType('Ghost'));
          case 'Volt Absorb': case 'Lightning Rod': case 'Motor Drive': return type === 'Electric';
          case 'Water Absorb': case 'Dry Skin': case 'Storm Drain': return type === 'Water';
          case 'Flash Fire': return type === 'Fire';
          case 'Wonder Guard': return 'zero';   // effectiveness < x2 (status moves included) -> return 0
          case 'Sap Sipper': return type === 'Grass';
          case 'Soundproof': return !!(fl & MF.sound);
          case 'Bulletproof': return !!(fl & MF.ballistic);
          case 'Queenly Majesty': case 'Dazzling': return prio > 0 && !(tgt & 0x50);
          case 'Aroma Veil': return AROMA_VEIL_MOVES.has(id);
          case 'Sweet Veil': return SLEEP_EFF.has(eff);
          case 'Flower Veil': return player.hasType('Grass') && (NONVOL_STATUS.has(eff) || STAT_LOWERING.has(eff));
          case 'Magic Bounce': return !!(fl & MF.magicCoat);
          case 'Contrary': return STAT_LOWERING.has(eff);
          case 'Clear Body': case 'White Smoke': case 'Full Metal Body': return STAT_LOWERING.has(eff) || eff === 'PARTING_SHOT';
          case 'Hyper Cutter': return (eff === 'ATTACK_DOWN' || eff === 'ATTACK_DOWN_2') && !['playnice', 'nobleroar', 'tearfullook', 'venomdrench'].includes(id);
          case 'Keen Eye': return eff === 'ACCURACY_DOWN' || eff === 'ACCURACY_DOWN_2';
          case 'Big Pecks': return eff === 'DEFENSE_DOWN' || eff === 'DEFENSE_DOWN_2';
          case 'Defiant': case 'Competitive': return STAT_LOWERING.has(eff);
          case 'Comatose': return NONVOL_STATUS.has(eff);
          case 'Shields Down': return NONVOL_STATUS.has(eff) && ai.hasAbility('Shields Down') && /^Minior-Meteor$/.test(ai.name) && !avOf(c).includes('gastroacid');   // R3-28: 0x081556d4 tests IsShieldsDownProtected(ATTACKER) (bug): an AI Meteor Minior gets -20 (worker A: A3.shields)
          case 'Leaf Guard': return NONVOL_STATUS.has(eff) && (f.weather || '').includes('Sun') && !(f.airLock || ai.hasAbility('Cloud Nine', 'Air Lock') || player.hasAbility('Cloud Nine', 'Air Lock'));
          case 'Shield Dust': return ((eff === 'FAKE_OUT' && id !== 'firstimpression') || id === 'nuzzle') ? 40 : false;
          case 'Inner Focus': return (eff === 'FAKE_OUT' && id !== 'firstimpression') ? 40 : false;
        }
        return false;
      })();
      if (pen === 'zero') { if (!(m.eff > 1)) return Z('Wonder Guard (not super effective)'); }
      else if (pen) return R(pen === 40 ? -40 : -20, ab);
      // doubles: the target's partner (c.targetPartner, set by scoreMovesDoubles)
      const tp = c.targetPartner;
      if (tp && f.gameType === 'Doubles') {
        const redirectOk = !(['skydrop', 'snipeshot'].includes(id) || ai.hasAbility('Stalwart', 'Propeller Tail'));   // IsMoveRedirectionPrevented 0x0815fca8
        if (tp.hasAbility('Aroma Veil') && AROMA_VEIL_MOVES.has(id)) return R(-20, "partner's Aroma Veil");
        if (tp.hasAbility('Storm Drain') && type === 'Water' && redirectOk && !(tgt & 0x138)) return R(-20, "partner's Storm Drain");
        if (tp.hasAbility('Lightning Rod') && type === 'Electric' && redirectOk && !(tgt & 0x138)) return R(-20, "partner's Lightning Rod");
        if (tp.hasAbility('Magic Bounce') && (fl & MF.magicCoat) && (tgt & 0x48)) return R(-20, "partner's Magic Bounce");
        if (tp.hasAbility('Sweet Veil') && SLEEP_EFF.has(eff)) return R(-20, "partner's Sweet Veil");
        if (tp.hasAbility('Flower Veil') && player.hasType('Grass') && (NONVOL_STATUS.has(eff) || STAT_LOWERING.has(eff))) return R(-20, "partner's Flower Veil");
        if (tp.hasAbility('Queenly Majesty', 'Dazzling') && prio > 0 && !(tgt & 0x50)) return R(-20, "partner's Dazzling/Queenly Majesty");
      }
    }
    if (ai.hasAbility('Prankster') && player.hasType('Dark') && (status || slotNP) && !(tgt & 0x50)) return R(-20, 'Prankster status move into a Dark type');
    if (terrainAffects(player, f, pv, 'Electric') && SLEEP_EFF.has(eff)) return R(-20, 'Electric Terrain blocks sleep');
    if (terrainAffects(player, f, pv, 'Misty') && (NONVOL_STATUS.has(eff) || CONFUSION_EFF.has(eff))) return R(-20, 'Misty Terrain blocks status');
    if (terrainAffects(player, f, pv, 'Psychic') && prio > 0 && !(tgt & 0x50)) return R(-20, 'Psychic Terrain blocks priority');
  }
  const av = state.aiVolatiles || [];
  if (av.includes('throatchop') && (fl & MF.sound)) return Z('Throat Chop: sound move');
  if (av.includes('healblock') && HEAL_BLOCKED.has(eff)) return Z('Heal Block');
  if (!(f.airLock || ai.hasAbility('Cloud Nine', 'Air Lock') || player.hasAbility('Cloud Nine', 'Air Lock'))) {
    if (['Heavy Rain', 'Harsh Sunshine', 'Strong Winds'].includes(f.weather) && ['raindance', 'sunnyday', 'sandstorm', 'hail'].includes(id)) return R(-20, 'primal weather');
    if (!status && f.weather === 'Harsh Sunshine' && type === 'Water') return R(-20, 'Water move in harsh sunshine');
    if (!status && f.weather === 'Heavy Rain' && type === 'Fire') return R(-20, 'Fire move in heavy rain');
  }
  const fn = CBM_EFFECT[eff];
  const r = fn ? fn(m, c, rm) : null;
  return r || {d: 0, why: ''};
}
// ---- CheckBadMove helpers (battle_ai_util; "same as 1.3" per docs/rom_re/fnmap_util.tsv unless noted) ----
const pvOf = c => c.state.playerVolatiles || [];
const avOf = c => c.state.aiVolatiles || [];
const sideP = c => c.f.player || {}, sideA = c => c.f.ai || {};
// IsAbilityStatusProtected (Flower Veil on a Grass type, Leaf Guard in sun, Shields Down)
function statusProtected(p, f, ally, vols) {   // ally: the battler's partner (IsFlowerVeilProtected also counts an ally's Flower Veil)
  // R3-14: the three tests read GetBattlerAbility (0x08061bd4/0x08061c14/0x08061c44), so a Gastro-Acided battler's own ability is off (X31.abil.465)
  const own = !(vols || []).includes('gastroacid');
  return (((own && p.hasAbility('Flower Veil')) || (ally && ally.curHP() > 0 && ally.hasAbility('Flower Veil'))) && p.hasType('Grass')) || (own && p.hasAbility('Leaf Guard') && (f.weather || '').includes('Sun') && !f.airLock) ||   /* R3-45 Air Lock anywhere (X32.abil.1203) */
    (own && p.hasAbility('Shields Down') && /^Minior-Meteor$/.test(p.name));   // IsShieldsDownProtected: Minior in its Meteor form (harness R222.2819); R3-11: the calc's 'Minior' is the Core form (ROM 1199-1205: not protected, X31.abil.702)
}
// DoesSubstituteBlockMove 0x0806cec4: target behind a Substitute, move not sound, attacker not Infiltrator
function subBlocks(c, m) {
  return pvOf(c).includes('substitute') && !(((romMove(m.name) || {}).flags || 0) & MF.sound) && !c.ai.hasAbility('Infiltrator');
}
// AI_GetMoveEffectiveness == x0 for a status move (type chart of the move's type; Thunder Wave vs Ground etc.)
// AI_GetMoveEffectiveness 0x0815f2b4 for a status move: the full type multiplier of its type (harness: Swagger vs a Ghost, Confuse Ray vs a
// Normal type, Acid... are x0 -> the AI_Can* helpers fail)
function statusEffZero(m, c) { return typeImmune(m, c); }
function aiCanSleepP(p, f, side, ally, vols) {   // AI_CanSleep 0x081617bc (any Electric/Misty terrain on the field, no grounding check)
  // (no Comatose test in R&B's AI_CanSleep / AI_CanBeParalyzed 0x08161a28 / AI_CanBeBurned: only AI_CanBePoisoned has it; harness R4444.377)
  return !(p.hasAbility('Insomnia', 'Vital Spirit') || p.status || side.safeguard || f.terrain === 'Electric' || f.terrain === 'Misty' || statusProtected(p, f, ally, vols));
}
function aiCanPoison(m, c) {   // AI_CanPoison 0x081619dc
  const {ai, player, f} = c;
  const psnType = player.hasType('Poison') || player.hasType('Steel');
  if ((psnType && !ai.hasAbility('Corrosion')) || sideP(c).safeguard || player.status || player.hasAbility('Immunity', 'Comatose', 'Pastel Veil') ||
      statusProtected(player, f, c.targetPartner, pvOf(c)) || terrainAffects(player, f, pvOf(c), 'Misty')) return false;
  // R3-52: R&B 0x081619dc = AI_CanBePoisoned && !DoesSubstituteBlockMove && !PartnerMoveEffectIsStatusSameTarget (disasm): no
  // effectiveness test and no exp-1.3 target-Corrosion test (v3t T351.2.1: Corrosion Salazzle Toxic vs Beedrill ROM 106, not -20)
  if (subBlocks(c, m) || pStatusT(c)) return false;
  return true;
}
function aiCanParalyze(m, c) {   // AI_CanParalyze 0x08161a84
  const {player, f} = c;
  if (player.hasAbility('Limber') || player.hasType('Electric') || player.status || statusProtected(player, f, c.targetPartner, pvOf(c))) return false;
  return !(statusEffZero(m, c) || sideP(c).safeguard || subBlocks(c, m) || pStatusT(c));
}
function aiCanConfuse(m, c) {   // AI_CanConfuse 0x08161b4c
  const {player, f} = c;
  if (pvOf(c).includes('confusion') || player.hasAbility('Own Tempo') || (f.terrain === 'Misty' && engineGrounded(player, f, pvOf(c)))) return false;
  return !(statusEffZero(m, c) || sideP(c).safeguard || subBlocks(c, m) || pEffT(c, m));
}
function aiCanBurn(m, c) {   // AI_CanBurn 0x08161cbc
  const {player, f} = c;
  if (player.hasAbility('Water Veil', 'Water Bubble') || player.hasType('Fire') || player.status || statusProtected(player, f, c.targetPartner, pvOf(c)) || sideP(c).safeguard) return false;
  return !(statusEffZero(m, c) || subBlocks(c, m) || pStatusT(c));
}
// gender as the ROM computes it (GetGenderFromSpeciesAndPersonality): meta.gender when known (harness / sim), 'N' for genderless
// species, otherwise unknown (null: treated as 'opposite genders')
function genderOf(p) { return (p.meta && p.meta.gender) || (p.species && p.species.gender === 'N' ? 'N' : null); }
function gendersBlock(a, b) { const g1 = genderOf(a), g2 = genderOf(b); return g1 === 'N' || g2 === 'N' || (g1 && g2 && g1 === g2); }
function aiCanInfatuate(m, c) {   // AI_CanBeInfatuated 0x08161d28 (R&B 3-arg form: NO gender test at all; Captivate checks genders itself)
  const {player} = c;
  return !(pvOf(c).includes('attract') || player.hasAbility('Oblivious', 'Aroma Veil') || statusEffZero(m, c));
}
const SASH_STURDY_FULL = p => ((p.hasItem('Focus Sash') && holdOn(p)) || p.hasAbility('Sturdy')) && p.curHP() === p.maxHP();   // R3-60: Sash off under Magic Room / Embargo (r361)
// CountUsablePartyMons 0x08162aa4: live party mons that are not on the field (doubles: both battler slots excluded)
const usableParty = c => (c.state.aiBenchAlive !== undefined ? c.state.aiBenchAlive : (c.state.aiAlive || 2) - 1);
const usableFoes = c => (c.state.playerBenchAlive !== undefined ? c.state.playerBenchAlive : (c.state.playerAlive || 2) - 1);
// AI ability ratings (sAiAbilityRatings, ROM 0x086b0e58): only the < 0 and >= 10 entries are ever tested (IsAbilityOfRating)
const RATING_NEG = new Set(['Truant', 'Normalize', 'Stall', 'Klutz', 'Slow Start', 'Defeatist', 'Heavy Metal', 'Zen Mode', 'Perish Body']);
const RATING_TOP = new Set(['Shadow Tag', 'Wonder Guard', 'Huge Power', 'Pure Power', 'Moody', 'Stance Change', 'Parental Bond', 'Primordial Sea', 'Desolate Land', 'Delta Stream', 'Power Construct']);
// ShouldTryOHKO 0x0815ff10 (R&B deterministic): your Focus Sash at full is INVISIBLE (holdEffects[player] = 0), Sturdy unless ignored, AI level >= yours
function shouldTryOHKO(m, c) { const {ai, player} = c; return !(player.hasAbility('Sturdy') && !(moldBreaker(ai) || IGNORE_ABILITY_MOVES.has(m.id))) && ai.level >= player.level; }
// ---- CheckBadMove effect cases (jump table 0x08155b24; decoded case by case in fix/re/cbm_chunk1-4.md, addresses there) ----
const STK = {atk: 'atk', def: 'def', spe: 'spe', spa: 'spa', spd: 'spd', acc: 'accuracy', eva: 'evasion'};
const stage = (p, s) => p.boosts[STK[s]] || p.boosts[s] || 0;   // accuracy/evasion: 'accuracy'/'evasion' (sim) or 'acc'/'eva' (CLI spec)
const canRise = (p, s) => (p.hasAbility('Contrary') ? stage(p, s) > -6 : stage(p, s) < 6);   // BattlerStatCanRise 0x0816037c
const belowPlus2 = (p, s) => (p.hasAbility('Contrary') ? stage(p, s) > -2 : stage(p, s) < 2);   // RNB_StatStageBelowLimit(.., 8) 0x081603bc
const anyRaised = p => ['atk', 'def', 'spe', 'spa', 'spd', 'acc', 'eva'].some(s => stage(p, s) > 0);
// the R&B KO guard of every setup case: CanTargetFaintAi 0x0815f410 (your max roll, real moveset) unless the AI has Sash/Sturdy at 100%
const koGuard = c => c.threat.best >= c.ai.curHP() && !SASH_STURDY_FULL(c.ai);
const STATDOWN_BLOCK = ['Clear Body', 'White Smoke', 'Full Metal Body', 'Defiant', 'Competitive', 'Contrary'];   // 0x08156fb2 (your real ability)
function acc(list) {   // accumulate [cond, delta, why] rows; a row with stop=true returns after it applies
  let d = 0; const why = [];
  for (const [cond, v, w, stop] of list) { if (cond) { d += v; why.push(`${w} ${v}`); if (stop) break; } }
  return d ? {d, why: why.join(', ') + ' (CheckBadMove)'} : null;
}
const one = (cond, v, w) => (cond ? {d: v, why: `${w}: ${v} (CheckBadMove)`} : null);
function setupCase(c, stats, opt = {}) {   // stat-up template: can't rise -20 each, KO guard -20, Unaware -20
  const {ai, player} = c;
  const rows = stats.map(s => [!canRise(ai, s), -20, `${s} can't rise`]);
  if (opt.pre) rows.unshift(...opt.pre);
  if (koGuard(c)) rows.push([true, -20, 'you KO it (max roll)']);
  else if (c.threat.best >= ai.curHP()) return acc(rows);   // Sash/Sturdy exemption returns at once (skips the Unaware row)
  if (!opt.noUnaware) rows.push([player.hasAbility('Unaware'), -20, 'Unaware']);
  if (opt.post) rows.push(...opt.post);
  return acc(rows);
}
function statDown(c, s, extra = []) {
  const {player} = c;
  if (stage(player, s) <= -6) return one(true, -20, `your ${s} at -6`);
  for (const [cond, w] of extra) if (cond) return one(true, -20, w);
  return one(player.hasAbility(...STATDOWN_BLOCK), -20, player.ability);
}
// partner-duplicate checks (battle_ai_util 1.3): all need IsDoubleBattle && gChosenMoveByBattler[partner] != 0 (state.dbl.partnerChosen;
// default: the partner's move is THIS turn's choice, i.e. we are AI slot 2); the *Target variants also need gBattleStruct->moveTarget[partner]
// == this target (state.dbl.partnerTarget = battler id)
const pChosen = c => { const d = c.state.dbl || {}; return c.f.gameType === 'Doubles' && !!d.partnerMove && (d.partnerChosen !== undefined ? !!d.partnerChosen : !!d.partnerMoveIsThisTurn); };
const pTgt = c => { const d = c.state.dbl || {}; return d.partnerTarget !== undefined && c.player.meta && d.partnerTarget === c.player.meta.battler; };
const pEffNT = (c, m) => pChosen(c) && romEffect(c.state.dbl.partnerMove) === romEffect(m.name);   // PartnerHasSameMoveEffectWithoutTarget 0x081625bc
const pEffT = (c, m) => pEffNT(c, m) && pTgt(c);   // DoesPartnerHaveSameMoveEffect 0x08162554
const pMoveNT = (c, m) => pChosen(c) && toID(c.state.dbl.partnerMove) === m.id;   // PartnerMoveIsSameNoTarget 0x081627a0
const pMoveT = (c, m) => pMoveNT(c, m) && pTgt(c);   // PartnerMoveIsSameAsAttacker 0x08162750
const pWeather = c => pChosen(c) && ['SUNNY_DAY', 'RAIN_DANCE', 'SANDSTORM', 'HAIL'].includes(romEffect(c.state.dbl.partnerMove));   // PartnerMoveEffectIsWeather 0x08162680
const pTerrain = c => pChosen(c) && ['GRASSY_TERRAIN', 'ELECTRIC_TERRAIN', 'PSYCHIC_TERRAIN', 'MISTY_TERRAIN'].includes(romEffect(c.state.dbl.partnerMove));   // PartnerMoveEffectIsTerrain 0x081626d8
// PartnerMoveIs 0x0816272c: IsDoubleBattle && partnerMove == move -- NO gChosenMoveByBattler gate (GetAllyChosenMove: a later partner = its
// gLastMoves entry; harness D847.1.3.1: battler 1, partner 3 last used Tailwind -> -20)
const pMoveIs = (c, id) => { const d = c.state.dbl || {}; return c.f.gameType === 'Doubles' && !!d.partnerMove && !(c.partner && c.partner.curHP() <= 0) && toID(d.partnerMove) === id; };
const pStatusT = c => pChosen(c) && pTgt(c) && ['SLEEP', 'POISON', 'TOXIC', 'PARALYZE', 'WILL_O_WISP', 'YAWN'].includes(romEffect(c.state.dbl.partnerMove));   // PartnerMoveEffectIsStatusSameTarget
const partnerSame = (c, m) => pEffNT(c, m);
const CBM_EFFECT = {
  PLACEHOLDER: () => ({d: 0, zero: true, why: 'placeholder effect: score 0 (CheckBadMove)'}),
  YAWN: (m, c) => acc([[pvOf(c).includes('yawn'), -20, 'you are already drowsy'], [!(aiCanSleepP(c.player, c.f, sideP(c), c.targetPartner, pvOf(c)) && !subBlocks(c, m) && !pStatusT(c)), -20, "can't put you to sleep"]]),
  SLEEP: (m, c) => one(!(aiCanSleepP(c.player, c.f, sideP(c), c.targetPartner, pvOf(c)) && !subBlocks(c, m) && !pStatusT(c)), -20, "can't put you to sleep"),
  DARK_VOID: (m, c) => CBM_EFFECT.SLEEP(m, c),
  REMOVE_TERRAIN: (m, c) => one(!c.f.terrain, -20, 'Steel Roller without terrain'),
  EXPLOSION: (m, c) => {
    if (romEffZero(m, c)) return one(true, -20, 'immune');
    // R3-49 IsAbilityOnField(Damp): any live battler (partner / your other mon too; e2e dbl_120186)
    const dampAny = [c.player, c.ai, c.state.partner, c.targetPartner, ...(c.foes || []).map(x => x.p)].some(p => p && p.curHP() > 0 && p.hasAbility('Damp'));
    if (dampAny && !moldBreaker(c.ai)) return one(true, -20, 'Damp on the field');
    if (usableParty(c) > 0) return null;
    return usableFoes(c) > 0 ? one(true, -20, 'last mon, you have more') : one(true, -1, 'both last mons');
  },
  DREAM_EATER: (m, c) => one(!c.player.hasStatus('slp') || c.player.hasAbility('Comatose'), -20, 'you are not asleep'),
  ATTACK_UP_HIT: (m, c, rm) => (rm.chance === 100 ? CBM_EFFECT.ATTACK_UP(m, c) : null),
  ATTACK_UP: (m, c) => {
    const {ai} = c;
    const rows = [[!canRise(ai, 'atk') || !ai.moves.some(x => x.category === 'Physical'), -20, "Atk can't rise / no physical move"]];
    if (!rows[0][0]) rows.push([!belowPlus2(ai, 'atk'), -5, 'Atk already +2']);
    if (koGuard(c)) rows.push([true, -20, 'you KO it (max roll)']);
    return acc(rows);
  },
  ATTACK_UP_2: (m, c) => CBM_EFFECT.ATTACK_UP(m, c), HOWL_RNB: (m, c) => CBM_EFFECT.ATTACK_UP(m, c),
  SPEED_UP: (m, c) => acc([[c.aiFaster, -20, 'already faster'], [!canRise(c.ai, 'spe'), -20, "Spe can't rise"]]),
  SPEED_UP_2: (m, c) => CBM_EFFECT.SPEED_UP(m, c), AUTOTOMIZE: (m, c) => CBM_EFFECT.SPEED_UP(m, c),
  STUFF_CHEEKS: (m, c) => (/Berry$/.test(c.ai.item || '') ? CBM_EFFECT.DEFENSE_UP(m, c) : {d: 0, zero: true, why: 'Stuff Cheeks without a berry: score 0 (CheckBadMove)'}),
  DEFENSE_UP: (m, c) => setupCase(c, ['def']), DEFENSE_UP_2: (m, c) => setupCase(c, ['def']), DEFENSE_CURL: (m, c) => setupCase(c, ['def']), DEFENSE_UP_3: (m, c) => setupCase(c, ['def']),
  SP_ATTACK_UP_HIT: (m, c, rm) => (rm.chance === 100 ? setupCase(c, ['spa']) : null),
  SPECIAL_ATTACK_UP: (m, c) => setupCase(c, ['spa']), SPECIAL_ATTACK_UP_2: (m, c) => setupCase(c, ['spa']), SPECIAL_ATTACK_UP_3: (m, c) => setupCase(c, ['spa']),
  SPECIAL_DEFENSE_UP: (m, c) => setupCase(c, ['spd']), SPECIAL_DEFENSE_UP_2: (m, c) => setupCase(c, ['spd']),
  EVASION_UP: (m, c) => one(!canRise(c.ai, 'eva'), -20, "evasion can't rise"), EVASION_UP_2: (m, c) => CBM_EFFECT.EVASION_UP(m, c), MINIMIZE: (m, c) => CBM_EFFECT.EVASION_UP(m, c),
  COSMIC_POWER: (m, c) => setupCase(c, ['def', 'spd']),
  BULK_UP: (m, c) => setupCase(c, ['atk']), CALM_MIND: (m, c) => setupCase(c, ['spa']),
  DRAGON_DANCE: (m, c) => setupCase(c, ['atk']), ATTACK_ACCURACY_UP: (m, c) => setupCase(c, ['atk']), COIL: (m, c) => setupCase(c, ['atk']),
  CHARGE: (m, c) => setupCase(c, [], {noUnaware: true, pre: [[avOf(c).includes('charge') || !canRise(c.ai, 'spd'), -20, avOf(c).includes('charge') ? 'already charged' : "SpD can't rise"]]}),
  QUIVER_DANCE: (m, c) => setupCase(c, ['spa']),
  GEOMANCY: (m, c) => setupCase(c, [], {pre: [[true, -20, 'Geomancy (R&B bug: hold effect compared with the Power Herb item id)']]}),
  SHIFT_GEAR: (m, c) => setupCase(c, ['atk']),
  SHELL_SMASH: (m, c) => setupCase(c, c.ai.hasAbility('Contrary') ? ['def', 'spd'] : ['atk', 'spa'], {post: [[stage(c.ai, 'atk') > 0, -20, 'Atk already raised']]}),
  ATTACK_SPATK_UP: (m, c) => setupCase(c, ['atk', 'spa']), GROWTH: (m, c) => setupCase(c, ['atk', 'spa']),
  // R3-27 ROTOTILLER 0x08156ac0: doubles also OK when the partner is a grounded Grass type (not Contrary) that can raise Atk/SpA (worker A: A1.roto)
  ROTOTILLER: (m, c) => { const p = c.state.partner, ok = q => q && q.hasType('Grass') && aiGrounded(q, c.f, q === c.ai ? avOf(c) : [], 'ai') && (canRise(q, 'atk') || canRise(q, 'spa'));
    return one(!(ok(c.ai) || (c.f.gameType === 'Doubles' && p && !p.hasAbility('Contrary') && ok(p))), -10, 'Rototiller does nothing for the AI side'); },
  GEAR_UP: (m, c) => {
    const {ai} = c;
    if (ai.hasAbility('Plus', 'Minus')) return !canRise(ai, 'atk') ? one(true, -10, "Atk can't rise") : !canRise(ai, 'spa') ? one(true, -10, "SpA can't rise") : one(!belowPlus2(ai, 'spa'), -5, 'SpA already +2');
    const rows = [[c.f.gameType === 'Doubles' && !(c.partner && c.partner.hasAbility('Plus', 'Minus') && (canRise(c.partner, 'atk') || canRise(c.partner, 'spa'))), -20, 'no Plus/Minus partner']];
    rows.push([koGuard(c), -20, 'you KO it']);
    return acc(rows);
  },
  // R3-34 ACUPRESSURE 0x08156d60: Substitute blocks, or AreBattlersStatsMaxed(def) 0x08160408 (all seven stages at +6) -> -20 (cov_D5 D4.acu.0)
  ACUPRESSURE: (m, c) => one(subBlocks(c, m) || ['atk', 'def', 'spe', 'spa', 'spd', 'acc', 'eva'].every(k => stage(c.player, k) >= 6), -20, 'Substitute / all stats maxed'),
  // R3-27 MAGNETIC_FLUX 0x08156d7c (decoded, worker A: A1.gear): self Plus/Minus -10 if Def can't rise else -10 if SpD can't; singles non-PM -10;
  // doubles: partner Plus/Minus -> -10 (Def) else -8 (SpD); partner not PM and AI not PM -> -10
  MAGNETIC_FLUX: (m, c) => { const a = c.ai, p = c.state.partner, pm = q => q && q.hasAbility('Plus', 'Minus'), dbl = c.f.gameType === 'Doubles';
    let d = 0;
    if (pm(a)) d += !canRise(a, 'def') ? -10 : !canRise(a, 'spd') ? -10 : 0; else if (!dbl) d += -10;
    if (dbl) { if (pm(p)) d += !canRise(p, 'def') ? -10 : !canRise(p, 'spd') ? -8 : 0; else if (!pm(a)) d += -10; }
    return d ? {d, why: `Magnetic Flux ${d} (CheckBadMove)`} : null; },
  ATTACK_DOWN: (m, c) => statDown(c, 'atk', [[c.player.hasAbility('Hyper Cutter'), 'Hyper Cutter']]), ATTACK_DOWN_2: (m, c) => CBM_EFFECT.ATTACK_DOWN(m, c),
  DEFENSE_DOWN: (m, c) => statDown(c, 'def'), DEFENSE_DOWN_2: (m, c) => statDown(c, 'def'),
  SPEED_DOWN: (m, c) => statDown(c, 'spe'), SPEED_DOWN_2: (m, c) => statDown(c, 'spe'),
  SPECIAL_ATTACK_DOWN: (m, c) => statDown(c, 'spa'), SPECIAL_ATTACK_DOWN_2: (m, c) => statDown(c, 'spa'),
  SPECIAL_DEFENSE_DOWN: (m, c) => statDown(c, 'spd'), SPECIAL_DEFENSE_DOWN_2: (m, c) => statDown(c, 'spd'),
  ACCURACY_DOWN: (m, c) => statDown(c, 'acc', [[c.player.hasAbility('Keen Eye'), 'Keen Eye']]), ACCURACY_DOWN_2: (m, c) => CBM_EFFECT.ACCURACY_DOWN(m, c),
  EVASION_DOWN: (m, c) => statDown(c, 'eva'), EVASION_DOWN_2: (m, c) => statDown(c, 'eva'),
  TICKLE: (m, c) => statDown(c, 'atk', [[c.player.hasAbility('Hyper Cutter'), 'Hyper Cutter']]),
  VENOM_DRENCH: (m, c) => {
    const p = c.player, rows = [[stage(p, 'atk') <= -6, -20, 'your Atk at -6']];
    if (!p.hasStatus('psn', 'tox')) rows.push([true, -20, 'you are not poisoned', true]);
    else rows.push([p.hasAbility('Hyper Cutter', ...STATDOWN_BLOCK), -20, p.ability]);
    return acc(rows);
  },
  NOBLE_ROAR: (m, c) => statDown(c, 'atk', [[c.player.hasAbility('Hyper Cutter'), 'Hyper Cutter']]),
  CAPTIVATE: (m, c) => one(gendersBlock(c.ai, c.player), -10, 'same/no gender'),
  HAZE: (m, c) => {   // partner slots read even in singles: stale battlers 2/3 (stages 0 = +0 normally, so no effect)
    if (pEffNT(c, m)) return one(true, -20, 'partner Hazes');
    const ss = ['atk', 'def', 'spe', 'spa', 'spd', 'acc', 'eva'];
    const ap = c.partner, tp = c.targetPartner;
    const n = ss.filter(s => stage(c.ai, s) > 0 || (ap && stage(ap, s) > 0)).length + ss.filter(s => stage(c.player, s) < 0 || (tp && stage(tp, s) < 0)).length;
    return one(n > 0, -10 * n, `${n} stat(s) Haze would undo in your favour`);
  },
  LEVEL_DAMAGE: (m, c) => one(c.player.hasAbility('Wonder Guard') && !(m.eff > 1), -20, 'Wonder Guard'),
  COUNTER: (m, c) => counterBad(m, c, 'Special'), MIRROR_COAT: (m, c) => counterBad(m, c, 'Physical'),
  METAL_BURST: (m, c) => acc([[isIncapacitated(c.player, c.state) || pvOf(c).includes('confusion') || pvOf(c).includes('attract'), -20, 'you are incapacitated/confused/infatuated'],
    // 0x0815733c: you KO it but the AI has Sash/Sturdy at full HP -> return before the speed check (harness T627.0.1)
    [koGuard(c), -20, 'you KO it'], [c.aiFaster && !(c.threat.best >= c.ai.curHP() && SASH_STURDY_FULL(c.ai)), -20, 'AI not slower']]),
  ROAR: (m, c) => (usableFoes(c) === 0 ? one(true, -20, 'you have no mon in the back') : one(c.player.hasAbility('Suction Cups'), -20, 'Suction Cups')),
  // R3-29 ShouldLowerStat 0x08160330: Clear Body / White Smoke / Full Metal Body -> false; Contrary -> stage < +6; else stage > -6 (cov_D3 D.tthread)
  TOXIC_THREAD: (m, c) => { const p = c.player, sp = stage(p, 'spe'); const ok = !p.hasAbility('Clear Body', 'White Smoke', 'Full Metal Body') && (p.hasAbility('Contrary') ? sp < 6 : sp > -6);
    return acc([[!ok, -1, 'ShouldLowerStat(Spe) false'], [!aiCanPoison(m, c), -20, "can't poison"]]); },
  TOXIC: (m, c) => one(!aiCanPoison(m, c), -20, "can't poison you"), POISON: (m, c) => CBM_EFFECT.TOXIC(m, c),
  LIGHT_SCREEN: (m, c) => one(sideA(c).lightScreen || pEffNT(c, m), -20, 'Light Screen up'),
  REFLECT: (m, c) => one(sideA(c).reflect || pEffNT(c, m), -20, 'Reflect up'),
  AURORA_VEIL: (m, c) => one(sideA(c).auroraVeil || pEffNT(c, m) || !(c.f.weather || '').includes('Hail'), -20, 'Aurora Veil up / no hail'),
  OHKO: (m, c) => (m.id === 'sheercold' && c.player.hasType('Ice') ? {d: 0, zero: true, why: 'Sheer Cold into an Ice type: score 0 (CheckBadMove)'} : one(!shouldTryOHKO(m, c), -20, 'ShouldTryOHKO false (your level higher / Sturdy)')),
  MIST: (m, c) => one(sideA(c).mist || pEffNT(c, m), -20, 'Mist up'),
  LASER_FOCUS: (m, c) => focusBad(c, avOf(c).includes('laserfocus')),
  FOCUS_ENERGY: (m, c) => focusBad(c, false),
  CONFUSE: (m, c) => one(!aiCanConfuse(m, c), -20, "can't confuse you"), SWAGGER: (m, c) => CBM_EFFECT.CONFUSE(m, c), FLATTER: (m, c) => CBM_EFFECT.CONFUSE(m, c),
  PARALYZE: (m, c) => one(!aiCanParalyze(m, c), -20, "can't paralyse you"),
  SUBSTITUTE: (m, c) => {
    if (avOf(c).includes('substitute') || c.player.hasAbility('Infiltrator')) return one(true, -20, 'Substitute up / Infiltrator');
    if (Math.floor(100 * c.ai.curHP() / c.ai.maxHP()) <= 50) return one(true, -20, 'AI at <= 50% HP');
    return one(c.player.moves.some(x => ((romMove(x.name) || {}).flags || 0) & MF.sound), -8, 'you have a sound move');
  },
  LEECH_SEED: (m, c) => (pvOf(c).includes('leechseed') || c.player.hasType('Grass') || pEffT(c, m) ? one(true, -20, 'already seeded / Grass') : one(c.player.hasAbility('Liquid Ooze'), -5, 'Liquid Ooze')),
  DISABLE: (m, c) => (pvOf(c).includes('disable') || pEffNT(c, m) ? one(true, -10, 'already disabled') : one(c.aiFaster ? !c.state.playerLastMove : !c.state.playerLastMove, -10, 'nothing to Disable')),
  ENCORE: (m, c) => (pvOf(c).includes('encore') || pEffT(c, m) ? one(true, -10, 'already encored') : one(!c.state.playerLastMove, -10, 'nothing to Encore')),
  SNORE: (m, c) => one(!c.ai.hasStatus('slp') || c.state.aiWakeTurn, -20, 'AI not asleep / waking'), SLEEP_TALK: (m, c) => CBM_EFFECT.SNORE(m, c),
  TRAP: (m, c) => one(playerTrapped(c.player, c.ai, c.f, c.state) || pEffT(c, m), -20, 'you are already trapped'), MEAN_LOOK: (m, c) => CBM_EFFECT.TRAP(m, c),
  NIGHTMARE: (m, c) => one(pvOf(c).includes('nightmare') || !c.player.hasStatus('slp') || c.player.hasAbility('Comatose') || pEffT(c, m), -20, 'no Nightmare target'),
  CURSE: (m, c) => (c.ai.hasType('Ghost') ? one(pvOf(c).includes('curse') || pEffT(c, m) || Math.floor(100 * c.ai.curHP() / c.ai.maxHP()) <= 50, -20, 'cursed already / AI <= 50%') : setupCase(c, ['atk'])),
  SPIKES: (m, c) => one((sideP(c).spikes || 0) >= 3 || (pMoveNT(c, m) && (sideP(c).spikes || 0) === 2), -20, 'Spikes maxed'),
  STEALTH_ROCK: (m, c) => one(!!sideP(c).sr || pMoveNT(c, m), -20, 'Stealth Rock up'),
  TOXIC_SPIKES: (m, c) => one((sideP(c).toxicSpikes || 0) >= 2 || (pMoveNT(c, m) && (sideP(c).toxicSpikes || 0) === 1), -20, 'Toxic Spikes maxed'),
  STICKY_WEB: (m, c) => one(!!sideP(c).stickyWeb, -20, 'Sticky Web up'),
  FORESIGHT: (m, c) => one(pvOf(c).includes('foresight') || stage(c.player, 'eva') <= -2 || !c.player.hasType('Ghost') || pEffT(c, m), -20, 'Foresight useless'),
  // R3-13 doubles (0x08157c58, IsValidDoubleBattle): no AI bench & neither AI battler Soundproof & you have a bench -> -20; else BOTH of your
  // battlers dead / Soundproof / already counting -> -20; else partner same effect -> -20 (X31.abil.681: one Soundproof foe = no penalty)
  PERISH_SONG: (m, c) => c.foes ? one((usableParty(c) === 0 && !c.ai.hasAbility('Soundproof') && !(c.state.partner && c.state.partner.hasAbility('Soundproof')) && usableFoes(c) > 0) ||
      c.foes.every(x => !x.live || x.p.curHP() <= 0 || x.p.hasAbility('Soundproof') || x.vols.includes('perishsong')) || pEffT(c, m), -20, 'Perish Song useless (doubles)') :
    acc([[usableParty(c) === 0 && !c.ai.hasAbility('Soundproof') && usableFoes(c) > 0, -20, 'AI has no bench, you do'],
    [pvOf(c).includes('perishsong') || c.player.hasAbility('Soundproof'), -20, 'you already have a count / Soundproof', true]]),
  SANDSTORM: (m, c) => one(['Sand', 'Heavy Rain', 'Harsh Sunshine', 'Strong Winds'].includes(c.f.weather) || pWeather(c), -20, 'sand up'),
  SUNNY_DAY: (m, c) => one(['Sun', 'Harsh Sunshine', 'Heavy Rain', 'Strong Winds'].includes(c.f.weather) || pWeather(c), -20, 'sun up'),
  RAIN_DANCE: (m, c) => one(['Rain', 'Heavy Rain', 'Harsh Sunshine', 'Strong Winds'].includes(c.f.weather) || pWeather(c), -20, 'rain up'),
  HAIL: (m, c) => one(['Hail', 'Snow', 'Heavy Rain', 'Harsh Sunshine', 'Strong Winds'].includes(c.f.weather) || pWeather(c), -20, 'hail up'),
  ATTRACT: (m, c) => one(!aiCanInfatuate(m, c), -20, "can't infatuate you"),
  SAFEGUARD: (m, c) => one(sideA(c).safeguard || pEffNT(c, m), -20, 'Safeguard up'),
  MAGNITUDE: (m, c) => one(c.player.hasAbility('Levitate'), -20, 'Levitate'),
  PARTING_SHOT: (m, c) => one(usableParty(c) === 0, -20, 'no switch-in'),
  BATON_PASS: (m, c) => acc([[usableParty(c) === 0, -20, 'no switch-in'],
    [!(avOf(c).includes('substitute') || avOf(c).some(v => ['ingrain', 'magnetrise', 'aquaring', 'powertrick'].includes(v)) || anyRaised(c.ai)), -5, 'nothing to pass']]),
  BELLY_DRUM: (m, c) => one(c.ai.hasAbility('Contrary') || Math.floor(100 * c.ai.curHP() / c.ai.maxHP()) <= 50 || stage(c.ai, 'atk') > 0, -20, 'Contrary / <= 50% / Atk raised'),
  FUTURE_SIGHT: (m, c) => one(!!(sideP(c).futureSight || sideA(c).futureSight), -20, 'future attack pending'),
  TELEPORT: (m, c) => one(usableParty(c) === 0, -20, 'no switch-in'),
  FAKE_OUT: (m, c) => one(!c.state.aiFirstTurn, -50, 'not its first turn out'),
  STOCKPILE: (m, c) => one((c.state.aiStockpile || 0) >= 3, -20, 'Stockpile maxed'),
  SPIT_UP: (m, c) => one((c.state.aiStockpile || 0) <= 1, -20, 'Stockpile <= 1'),
  SWALLOW: (m, c) => ((c.state.aiStockpile || 0) === 0 ? one(true, -20, 'nothing stockpiled') : c.ai.curHP() === c.ai.maxHP() ? one(true, -10, 'full HP') : one(Math.floor(100 * c.ai.curHP() / c.ai.maxHP()) >= 80, -5, '>= 80% HP')),
  TORMENT: (m, c) => one(pvOf(c).includes('torment') || pEffT(c, m), -10, 'already tormented'),
  WILL_O_WISP: (m, c) => one(!aiCanBurn(m, c), -20, "can't burn you"),
  MEMENTO: (m, c) => one(usableParty(c) === 0 || pEffT(c, m) || (stage(c.player, 'atk') <= -6 && stage(c.player, 'spa') <= -6), -20, 'no switch-in / stats at -6'),
  FOLLOW_ME: (m, c) => helperBad(m, c), HELPING_HAND: (m, c) => helperBad(m, c),
  COACHING: (m, c) => one(c.f.gameType !== 'Doubles' || !c.partner || c.partner.hasAbility('Contrary') || isIncapacitated(c.partner, {}), -20, 'no live partner to coach'),
  TRICK: (m, c) => one(c.player.hasAbility('Sticky Hold'), -20, 'Sticky Hold'),
  POLTERGEIST: (m, c) => one(!c.player.item, -20, 'Poltergeist: you hold no item'),
  INGRAIN: (m, c) => one(avOf(c).includes('ingrain'), -20, 'already rooted'),
  AQUA_RING: (m, c) => one(avOf(c).includes('aquaring'), -20, 'Aqua Ring up'),
  RECYCLE: (m, c) => one(!c.state.aiUsedItem || !!c.ai.item, -20, 'nothing to recycle'),
  IMPRISON: (m, c) => acc([[avOf(c).includes('imprison'), -20, 'Imprison up'], [!sharesMove(c.ai, c.player), -20, 'no shared move']]),
  REFRESH: (m, c) => acc([[c.threat.best >= c.ai.curHP(), -20, 'you KO it'], [!c.player.hasStatus('psn', 'brn', 'par', 'tox'), -20, 'nothing to cure (ROM tests YOUR status)']]),
  PSYCHO_SHIFT: () => one(true, -20, 'Psycho Shift (ROM chain: always penalised)'),
  MUD_SPORT: (m, c) => one(!!c.f.mudSport || pEffNT(c, m), -20, 'Mud Sport up'),
  WATER_SPORT: (m, c) => one(!!c.f.waterSport || pEffNT(c, m), -20, 'Water Sport up'),
  FLOWER_SHIELD: (m, c) => one(!c.ai.hasType('Grass') && !(c.f.gameType === 'Doubles' && c.partner && c.partner.hasType('Grass')), -20, 'no Grass type to boost'),
  AROMATIC_MIST: (m, c) => one(c.f.gameType !== 'Doubles' || !c.partner || !canRise(c.partner, 'spd'), -20, 'no partner'),
  BIDE: (m, c) => one(!c.player.moves.some(x => x.category !== 'Status') || Math.floor(100 * c.ai.curHP() / c.ai.maxHP()) <= 29 || c.player.hasStatus('slp', 'frz'), -20, 'Bide useless'),
  HIT_SWITCH_TARGET: (m, c) => acc([[pvOf(c).includes('perishsong'), -20, 'you are under Perish Song'], [koGuard(c), -20, 'you KO it']]),
  CONVERSION: (m, c) => { const t = c.ai.moves[0] && (D.moveInfo(c.ai.moves[0].name) || {}).type; return one(!!t && c.ai.hasType(t), -20, 'already that type'); },
  REST: (m, c) => acc([[!aiCanSleepP(c.ai, c.f, sideA(c), c.partner, avOf(c)), -20, "AI can't sleep"], ...healRows(c)]),
  RESTORE_HP: (m, c) => acc(healRows(c)), MORNING_SUN: (m, c) => acc(healRows(c)), SYNTHESIS: (m, c) => acc(healRows(c)), MOONLIGHT: (m, c) => acc(healRows(c)),
  SOFTBOILED: (m, c) => acc(healRows(c)), ROOST: (m, c) => acc(healRows(c)), STRENGTH_SAP: (m, c) => acc(healRows(c)), SHORE_UP: (m, c) => acc(healRows(c)),
  PURIFY: (m, c) => (!c.player.status ? one(true, -20, 'you have no status') : acc(healRows(c, 90, -5))),
  TEETER_DANCE: (m, c) => {   // + the 1.3 block: both targets blocked (in singles the stale slot 2 counts as not blocked)
    // blocked(X) 0x08158828 block: X confused || Own Tempo (no Mold Breaker) || grounded in Misty Terrain || Substitute blocks -- NOT the
    // type / Safeguard parts of AI_CanConfuse (harness D786.2.0.10: Teeter Dance into a Ghost next to an Own Tempo partner = -20 only)
    const tp = c.targetPartner, mist = (p, v) => c.f.terrain === 'Misty' && engineGrounded(p, c.f, v || []);
    const blk = (p, v) => p.hasAbility('Own Tempo') && !moldBreaker(c.ai) || mist(p, v);
    const blkDef = blk(c.player, pvOf(c)) || pvOf(c).includes('confusion') || subBlocks(c, m);
    // R3-31: the partner target's own confusion / Substitute count too (cov_B2 B2.teeter.bothconf: both confused -> -40)
    const tpv = c.foes ? ((c.foes.find(x => x.p === tp) || {}).vols || []) : [];
    const blkTp = !!tp && (blk(tp, tpv) || tpv.includes('confusion') || (tpv.includes('substitute') && !c.ai.hasAbility('Infiltrator')));
    return acc([[!aiCanConfuse(m, c), -20, "can't confuse you"], [!!tp && blkDef && blkTp, -20, 'no target to confuse']]);
  },
  TRANSFORM: (m, c) => one(avOf(c).includes('transform') || pvOf(c).includes('transform') || pvOf(c).includes('substitute'), -20, 'Transform blocked'),
  TWO_TURNS_ATTACK: (m, c) => one(!(c.ai.hasItem('Power Herb') && holdOn(c.ai)), -20, 'no Power Herb'), METEOR_BEAM: (m, c) => CBM_EFFECT.TWO_TURNS_ATTACK(m, c),
  RECHARGE: (m, c) => (c.player.hasAbility('Wonder Guard') && !(m.eff > 1) ? one(true, -20, 'Wonder Guard') : c.ai.hasAbility('Truant') ? null : {d: 0, rand: (roll, kill) => (kill ? 0 : -1), why: 'recharge move: -1 unless the roll kills (CheckBadMove)'}),
  MIMIC: (m, c) => one(!c.state.playerLastMove, -20, 'nothing to copy'), SPITE: (m, c) => CBM_EFFECT.MIMIC(m, c),
  PAIN_SPLIT: (m, c) => one(c.ai.curHP() >= c.player.curHP(), -20, 'AI HP >= yours'), ENDEAVOR: (m, c) => CBM_EFFECT.PAIN_SPLIT(m, c),
  LOCK_ON: (m, c) => one(pvOf(c).includes('lockon') || c.ai.hasAbility('No Guard') || c.player.hasAbility('No Guard') || pEffT(c, m), -20, 'Lock-On useless'),
  SKETCH: (m, c) => one(!c.state.playerLastMove, -20, 'nothing to Sketch'),
  DESTINY_BOND: (m, c) => acc([[pvOf(c).includes('destinybond'), -20, 'already bonded'], [SASH_STURDY_FULL(c.ai), -20, 'AI at full HP with Sash/Sturdy']]),
  HEAL_BELL: (m, c) => {   // AnyPartyMemberStatused(atk, sound move: Soundproof members skipped) over the whole party
    const snd = !!(((romMove(m.name) || {}).flags || 0) & MF.sound);
    const party = [c.ai, ...(c.state.aiBench || []), ...(c.state.partner ? [c.state.partner] : [])];   // R3-32: the doubles partner is a party slot too (X32.effz.1072/1147)
    return one(!party.some(p => p.status && !(snd && p.hasAbility('Soundproof'))) || pEffNT(c, m), -20, 'nobody to cure');
  },
  ENDURE: (m, c) => one(c.ai.curHP() === 1 || secondaryDamage(c.ai, c) > 0, -20, 'AI at 1 HP / residual damage'),
  PROTECT: (m, c) => protectBad(m, c), MAT_BLOCK: (m, c) => protectBad(m, c),
  MIRACLE_EYE: (m, c) => acc([[pvOf(c).includes('miracleeye'), -20, 'already Miracle Eyed'], [stage(c.player, 'eva') <= -2 || !c.player.hasType('Dark') || pEffT(c, m), -20, 'Miracle Eye useless']]),
  BURN_UP: (m, c) => one(!c.ai.hasType('Fire'), -20, 'AI not Fire type'),
  DEFOG: (m, c) => defogBad(m, c),
  PSYCH_UP: (m, c) => {
    const ss = ['atk', 'def', 'spe', 'spa', 'spd', 'acc', 'eva'];
    const tp = c.targetPartner;   // singles: the stale slot 2 has neutral stages -> 'not raised' always holds
    return acc([[ss.some(s => stage(c.ai, s) > 0 || (c.partner && stage(c.partner, s) > 0)), -20, 'AI side already boosted'],
      [c.f.gameType !== 'Doubles' || ss.some(s => stage(c.player, s) <= 0 || !tp || stage(tp, s) <= 0), -20, 'a target stat not raised']]);
  },
  SEMI_INVULNERABLE: (m, c) => acc([[!!c.state.playerLastMove && !c.aiFaster && romEffect(c.state.playerLastMove) === 'SEMI_INVULNERABLE', -20, 'you use a semi-invulnerable move first'],
    [willFaintFromWeather(c.ai, c) && (m.id === 'fly' || m.id === 'bounce'), -20, 'AI dies to weather in the air']]),
  HEALING_WISH: (m, c) => one(usableParty(c) === 0 || pEffT(c, m) || !(c.state.aiBench || []).concat(c.partner ? [c.partner] : []).some(p => p.curHP() > 0 && p.curHP() < p.maxHP()), -20, 'no hurt bench mon'),   // IsPartyFullyHealedExceptBattler 0x08162b6c: every party slot but the AI's own, so a hurt doubles PARTNER counts (R3-12, X31.effz.395/626)
  TAUNT: (m, c) => one(pvOf(c).includes('taunt') || pEffT(c, m), -20, 'already taunted'),
  // holdEffects[atk] (AI_GetHoldEffect: 0 under Embargo / Klutz / Magic Room; harness SR4444.318)
  BESTOW: (m, c) => one(!c.ai.item || avOf(c).includes('embargo') || c.ai.hasAbility('Klutz') || c.f.magicRoom, -20, 'nothing to give'),
  ROLE_PLAY: (m, c) => acc([[c.ai.ability === c.player.ability || !c.player.ability || ROLEPLAY_BAN.has(c.player.ability) || ROLEPLAY_BAN_ATK.has(c.ai.ability), -20, 'Role Play pointless/banned'], [true, -2, 'Role Play']]),
  WISH: (m, c) => one(!!c.state.aiWish, -20, 'Wish pending'),
  ASSIST: (m, c) => one(!c.player.moves.some(x => ((romMove(x.name) || {}).flags || 0) & MF.magicCoat), -20, 'you have no Magic Coat-able move'), MAGIC_COAT: (m, c) => CBM_EFFECT.ASSIST(m, c),
  // R3-33 BELCH 0x0815913c: -20 unless the AI's USED held item (GetUsedHeldItem) is a berry; CheckMoveLimitations separately needs the ate-berry flag (state.aiAteBerry)
  BELCH: (m, c) => one(!/Berry$/.test(c.state.aiUsedItem || ''), -20, 'Belch: used item is not a berry'),
  SKILL_SWAP: (m, c) => one(!c.ai.ability || !c.player.ability || SKILLSWAP_BAN.has(c.ai.ability) || SKILLSWAP_BAN.has(c.player.ability), -20, 'Skill Swap banned'),
  WORRY_SEED: (m, c) => one(c.player.hasAbility('Insomnia') || WORRYSEED_BAN.has(c.player.ability), -20, 'Worry Seed useless'),
  GASTRO_ACID: (m, c) => one(pvOf(c).includes('gastroacid') || GASTRO_BAN.has(c.player.ability), -20, 'Gastro Acid useless'),
  ENTRAINMENT: (m, c) => one(!c.ai.ability || ENTRAIN_BAN_ATK.has(c.ai.ability) || SIMPLEBEAM_BAN.has(c.player.ability), -20, 'Entrainment banned'),
  SIMPLE_BEAM: (m, c) => one(c.player.hasAbility('Simple') || SIMPLEBEAM_BAN.has(c.player.ability), -20, 'Simple Beam useless'),
  SNATCH: (m, c) => one(!c.player.moves.some(x => ((romMove(x.name) || {}).flags || 0) & 8) || pEffNT(c, m), -20, 'nothing to Snatch'),
  POWER_TRICK: (m, c) => one(c.ai.rawStats.def >= c.ai.rawStats.atk && !c.ai.moves.some(x => x.category === 'Physical'), -20, 'Power Trick useless'),
  POWER_SWAP: (m, c) => one(stage(c.ai, 'atk') >= stage(c.player, 'atk') && stage(c.ai, 'spa') >= stage(c.player, 'spa'), -20, 'nothing to gain'),
  GUARD_SWAP: (m, c) => one(stage(c.ai, 'def') >= stage(c.player, 'def') && stage(c.ai, 'spd') >= stage(c.player, 'spd'), -20, 'nothing to gain'),
  SPEED_SWAP: (m, c) => one(c.f.trickRoom || c.ai.rawStats.spe >= c.player.rawStats.spe, -10, 'Speed Swap useless'),
  HEART_SWAP: (m, c) => {
    const ss = ['atk', 'def', 'spe', 'spa', 'spd', 'acc', 'eva'], pos = p => ss.filter(s => stage(p, s) > 0).length, neg = p => ss.filter(s => stage(p, s) < 0).length;
    return one(pos(c.ai) >= pos(c.player) && neg(c.ai) <= neg(c.player), -20, 'nothing to gain');
  },
  POWER_SPLIT: (m, c) => one(((c.ai.rawStats.atk & 0xff) + (c.ai.rawStats.spa & 0xff)) >= ((c.player.rawStats.atk & 0xff) + (c.player.rawStats.spa & 0xff)), -20, 'nothing to gain (u8 stats)'),
  GUARD_SPLIT: (m, c) => one(((c.ai.rawStats.def & 0xff) + (c.ai.rawStats.spd & 0xff)) >= ((c.player.rawStats.def & 0xff) + (c.player.rawStats.spd & 0xff)), -20, 'nothing to gain (u8 stats)'),
  ME_FIRST: (m, c) => (!c.state.playerLastMove || !c.aiFaster ? one(true, -20, 'nothing to copy / AI slower') : cbmRecurse(m, c, c.state.playerLastMove)),
  MIRROR_MOVE: (m, c) => cbmRecurse(m, c, c.state.playerLastMove), COPYCAT: (m, c) => cbmRecurse(m, c, c.state.playerLastMove),
  NATURAL_GIFT: (m, c) => one(c.ai.hasAbility('Klutz') || c.f.magicRoom || !/Berry$/.test(c.ai.item || ''), -20, 'no berry'),
  GRASSY_TERRAIN: (m, c) => one(c.f.terrain === 'Grassy' || pTerrain(c), -20, 'terrain up'),
  ELECTRIC_TERRAIN: (m, c) => one(c.f.terrain === 'Electric' || pTerrain(c), -20, 'terrain up'),
  PSYCHIC_TERRAIN: (m, c) => one(c.f.terrain === 'Psychic' || pTerrain(c), -20, 'terrain up'),
  MISTY_TERRAIN: (m, c) => one(c.f.terrain === 'Misty' || pTerrain(c), -20, 'terrain up'),
  TRICK_ROOM: (m, c) => one(pMoveIs(c, 'trickroom') || c.f.trickRoom, -20, 'Trick Room up / partner uses it'),
  MAGIC_ROOM: (m, c) => one(c.f.magicRoom || pMoveNT(c, m), -20, 'Magic Room up'),
  WONDER_ROOM: (m, c) => one(c.f.wonderRoom || pMoveNT(c, m), -20, 'Wonder Room up'),
  GRAVITY: (m, c) => one(c.f.gravity || pMoveNT(c, m), -20, 'Gravity up'),
  ION_DELUGE: (m, c) => one(c.f.ionDeluge || pMoveNT(c, m), -20, 'Ion Deluge up'),
  // R2-V52: CanFling 0x080533b8 also needs fling power != 0 (0x08053370: balls, gems, Z-crystals, Red/Blue Orb, Rusted Sword/Shield...) and
  // CanBattlerGetOrLoseItem 0x08052ea0 (a form-changing item of its own species) (val v1r R7102.2989: Normal Gem -> -20)
  FLING: (m, c) => one(!c.ai.item || c.ai.hasAbility('Klutz') || c.f.magicRoom || avOf(c).includes('embargo') || FLING_ZERO.has(c.ai.item) || formItem(c.ai), -20, "can't Fling"),
  EMBARGO: (m, c) => one(c.player.hasAbility('Klutz') || c.f.magicRoom || pvOf(c).includes('embargo') || pMoveT(c, m), -20, 'Embargo useless'),
  POWDER: (m, c) => one(!c.player.moves.some(x => (D.moveInfo(x.name) || {}).type === 'Fire') || pMoveT(c, m), -20, 'you have no Fire move'),
  TELEKINESIS: (m, c) => one(pvOf(c).some(v => ['ingrain', 'smackdown', 'telekinesis'].includes(v)) || c.f.gravity || /Diglett|Dugtrio|Sandygast|Palossand|Gengar-Mega/.test(c.player.name) || pMoveT(c, m), -20, 'Telekinesis useless'),
  HEAL_BLOCK: (m, c) => one(pvOf(c).includes('healblock') || pMoveT(c, m), -20, 'already Heal Blocked'),
  SOAK: (m, c) => one(pMoveT(c, m) || (c.player.types.length === 1 && c.player.types[0] === 'Water'), -20, 'already pure Water'),
  THIRD_TYPE: (m, c) => one(pMoveT(c, m) || (m.id === 'trickortreat' && c.player.hasType('Ghost')) || (m.id === 'forestscurse' && c.player.hasType('Grass')), -20, 'already that type'),
  HIT_ENEMY_HEAL_ALLY: () => null,   // vs an enemy: no penalty (the ally target is scored in scoreMovesDoubles)
  HEAL_PULSE: () => one(true, -20, 'heals an enemy'),
  ELECTRIFY: (m, c) => one(c.aiFaster || pMoveT(c, m), -10, 'AI not slower'),
  TOPSY_TURVY: (m, c) => {
    const ss = ['atk', 'def', 'spe', 'spa', 'spd', 'acc', 'eva'], pos = ss.filter(s => stage(c.player, s) > 0).length, neg = ss.filter(s => stage(c.player, s) < 0).length;
    return pos === 0 || pMoveT(c, m) ? one(true, -20, 'nothing to invert') : one(neg < pos, -5, 'mostly raised');
  },
  FAIRY_LOCK: (m, c) => one(c.f.fairyLock || pMoveNT(c, m), -20, 'Fairy Lock up'),
  DO_NOTHING: () => one(true, -25, 'does nothing'),
  INSTRUCT: (m, c) => {   // 0x08159bc8: instructed = your last move (predictedMoves == gLastMoves); banned / recharge / calls-other -> -20
    const im = c.state.playerLastMove, ie = im ? romEffect(im) : null, ir = im ? romMove(im) || {} : {};
    if (!im || ['instruct', 'bide', 'focuspunch', 'beakblast', 'shelltrap', 'sketch', 'transform', 'mimic', 'kingsshield', 'struggle', 'bounce', 'dig', 'dive', 'fly', 'freezeshock', 'geomancy', 'iceburn', 'phantomforce', 'razorwind', 'shadowforce', 'skullbash', 'skyattack', 'skydrop', 'solarbeam', 'solarblade'].includes(toID(im))   /* R3-43: full IsInstructBannedMove table 0x086b111c (25 ids) */ ||
        ie === 'RECHARGE' || ['MIRROR_MOVE', 'COPYCAT', 'METRONOME', 'ASSIST', 'SLEEP_TALK', 'ME_FIRST', 'NATURE_POWER'].includes(ie) || pMoveT(c, m) ||
        pvOf(c).includes('lockedmove') || pvOf(c).includes('multipleturns')) return one(true, -20, 'nothing to Instruct');   // R3-33: gLockedMoves[def] / STATUS2_MULTIPLETURNS
    if (c.f.gameType === 'Doubles') return one(true, -20, 'Instruct aimed at a foe');
    const aimed = (ir.target || 0) & 0x6d;   // DEPENDS / RANDOM / BOTH / FOES_AND_ALLY / OPPONENTS_FIELD (SELECTED = 0 has no bit)
    if (toID(im) === 'mindblown') return null;
    return aimed && toID(im) !== 'steelbeam' ? one(true, -20, 'Instruct would make you attack') : one(true, -5, 'Instruct');   // target SELECTED = 0 has no bits
  },
  QUASH: (m, c) => one(c.f.gameType !== 'Doubles' || !c.aiFaster || pMoveT(c, m), -20, 'Quash useless'),
  AFTER_YOU: () => one(true, -20, 'After You aimed at a foe'),
  SUCKER_PUNCH: (m, c) => (c.state.aiLastMove && toID(c.state.aiLastMove) === 'suckerpunch' ? {d: 0, rand: () => (rBelow(128 / 255) ? -20 : 0), why: 'Sucker Punch used last turn: -20 at 50% (CheckBadMove)'} : null),
  TAILWIND: (m, c) => one(sideA(c).tailwind || pMoveIs(c, 'tailwind') || (c.f.trickRoom && (c.f.trickRoomTurns || 5) > 1), -20, 'Tailwind up / Trick Room'),
  LUCKY_CHANT: (m, c) => one(sideA(c).luckyChant || pMoveNT(c, m), -20, 'Lucky Chant up'),
  // R3-08: the last test is the engine IsBattlerGrounded 0x0804f22c, so Telekinesis (and the other volatiles) count (val v2s SR8204.2328)
  MAGNET_RISE: (m, c) => one(c.f.gravity || avOf(c).some(v => ['magnetrise', 'ingrain', 'smackdown'].includes(v)) || (c.ai.hasItem('Iron Ball') && holdOn(c.ai)) || !engineGrounded(c.ai, c.f, avOf(c)), -20, 'Magnet Rise useless'),
  // CanCamouflage 0x0806d0ac: sTerrainToType[gBattleTerrain] (0x083af7ad; the building terrain = Normal), field terrain not considered
  CAMOUFLAGE: (m, c) => one(c.ai.hasType(c.f.camouflageType || 'Normal'), -20, 'already the Camouflage type'),
  LAST_RESORT: (m, c) => (lastResortUnusable(m, c) ? one(true, -60, 'Last Resort unusable') : null),
  SYNCHRONOISE: (m, c) => one(!c.ai.types.some(t => c.player.hasType(t)), -20, 'no shared type'),
  SKY_DROP: (m, c) => acc([[c.player.hasType('Flying'), -10, 'Flying target'], [willFaintFromWeather(c.ai, c) || subBlocks(c, m) || (c.player.weightkg || 0) >= 200, -10, 'weather / Substitute / heavy target']]),
  NO_RETREAT: (m, c) => acc([[koGuard(c), -20, 'you KO it'], [c.player.hasAbility('Unaware') || stage(c.ai, 'spa') > 0, -20, 'Unaware / SpA raised (ROM reads SpA)', true]]),
  // R3-31 PLEDGE 0x08159638: doubles, live partner whose move is a DIFFERENT Pledge while it is asleep/frozen -> -10 (cov_B3 B3.pledge.pmslp)
  PLEDGE: (m, c) => { const d = c.state.dbl || {}, p = c.state.partner; return one(c.f.gameType === 'Doubles' && p && p.curHP() > 0 && !!d.partnerMove && romEffect(d.partnerMove) === 'PLEDGE' &&
    toID(d.partnerMove) !== m.id && (p.hasStatus('slp') || p.hasStatus('frz')), -10, "partner's Pledge with a sleeping/frozen partner"); },
};
// MIRROR_MOVE / COPYCAT 0x08158598, ME_FIRST 0x081594d8: AI_CheckBadMove(predictedMoves[def] = your last move) -- recursive, with THIS
// slot's effectiveness byte; no MOVE_NONE guard (MOVE_NONE = a 0-power physical Normal HIT: -20 exactly when the slot byte is x0)
function cbmRecurse(m, c, pm) {
  const mm = pm ? {name: pm, id: toID(pm), info: fieldInfo(D.moveInfo(pm), c.ai, c.f), eff: m.eff, slotEff0: m.slotEff0}
    : {name: '(none)', id: '', info: {category: 'Physical', type: 'Normal', priority: 0, flags: {}}, eff: m.eff, slotEff0: m.slotEff0,
      rmOverride: {effect: 'HIT', power: 0, split: 0, target: 0, flags: 0}};
  const r = checkBadMove(mm, c);
  return r && r.d ? Object.assign({}, r, {why: `${m.name} -> ${pm || 'MOVE_NONE'}: ${r.why}`}) : r;
}
// ability ban lists (battle_util 1.3 tables; Simple Beam's 11-entry table verified in the ROM at 0x083ad8e0)
const SIMPLEBEAM_BAN = new Set(['Truant', 'Multitype', 'Stance Change', 'Schooling', 'Comatose', 'Shields Down', 'Disguise', 'RKS System', 'Battle Bond', 'Ice Face', 'Gulp Missile']);
const SKILLSWAP_BAN = new Set(['Wonder Guard', 'Multitype', 'Illusion', 'Stance Change', 'Schooling', 'Comatose', 'Shields Down', 'Disguise', 'RKS System', 'Battle Bond', 'Power Construct', 'Neutralizing Gas', 'Ice Face', 'Hunger Switch', 'Gulp Missile']);
const ROLEPLAY_BAN = new Set(['Trace', 'Wonder Guard', 'Forecast', 'Flower Gift', 'Multitype', 'Illusion', 'Zen Mode', 'Imposter', 'Stance Change', 'Power of Alchemy', 'Receiver', 'Schooling', 'Comatose', 'Shields Down', 'Disguise', 'RKS System', 'Battle Bond', 'Power Construct', 'Ice Face', 'Hunger Switch', 'Gulp Missile']);
const ROLEPLAY_BAN_ATK = new Set(['Multitype', 'Zen Mode', 'Stance Change', 'Schooling', 'Comatose', 'Shields Down', 'Disguise', 'RKS System', 'Battle Bond', 'Power Construct', 'Ice Face', 'Gulp Missile']);
const WORRYSEED_BAN = new Set(['Multitype', 'Stance Change', 'Schooling', 'Comatose', 'Shields Down', 'Disguise', 'RKS System', 'Battle Bond', 'Power Construct', 'Truant', 'Ice Face', 'Gulp Missile']);
const GASTRO_BAN = new Set(['As One (Glastrier)', 'As One (Spectrier)', 'Battle Bond', 'Comatose', 'Disguise', 'Gulp Missile', 'Ice Face', 'Multitype', 'Power Construct', 'RKS System', 'Schooling', 'Shields Down', 'Stance Change', 'Zen Mode']);
const ENTRAIN_BAN_ATK = new Set(['Trace', 'Forecast', 'Flower Gift', 'Zen Mode', 'Illusion', 'Imposter', 'Power of Alchemy', 'Receiver', 'Disguise', 'Power Construct', 'Neutralizing Gas', 'Ice Face', 'Hunger Switch', 'Gulp Missile']);
// RNB_BattlersShareAMove 0x0816210c: any equal move slot pair; empty slots (MOVE_NONE) match each other too
function sharesMove(a, b) { const x = a.moves.map(m => toID(m.name)), y = b.moves.map(m => toID(m.name)); if (x.length < 4 && y.length < 4) return true; return x.some(n => y.includes(n)); }
// GetBattlerSecondaryDamage (1.3): Leech Seed 1/8, Nightmare 1/4, Curse 1/4, bound 1/8, poison 1/8 / toxic (counter+1)/16, sand/hail 1/16
function secondaryDamage(p, c, vols = avOf(c)) {
  if (p.hasAbility('Magic Guard')) return 0;
  const mx = p.maxHP(), q = n => Math.max(1, Math.floor(mx / n));
  let d = 0;
  if (vols.includes('leechseed')) d += q(8);
  if (vols.includes('nightmare') && p.hasStatus('slp')) d += q(4);
  if (vols.includes('curse')) d += q(4);
  if (vols.includes('partiallytrapped') || vols.includes('wrapped')) d += q(8);   // R3-29: 'wrapped' (status2 WRAPPED) too (cov_D3 D.bband.1)
  if (!p.hasAbility('Poison Heal')) { if (p.hasStatus('psn')) d += q(8); else if (p.hasStatus('tox')) d += q(16) * 2; }
  const wx = c.f.weather || '';
  if (!(c.f.airLock || c.ai.hasAbility('Cloud Nine', 'Air Lock') || c.player.hasAbility('Cloud Nine', 'Air Lock')) && !vols.some(v => ['dig', 'dive'].includes(v))) {
    if (wx === 'Sand' && !(p.hasType('Rock') || p.hasType('Ground') || p.hasType('Steel') || p.hasAbility('Sand Veil', 'Sand Rush', 'Sand Force', 'Overcoat', 'Magic Guard') || p.hasItem('Safety Goggles'))) d += q(16);
    if (wx === 'Hail' && !p.hasAbility('Ice Body') && !(p.hasType('Ice') || p.hasAbility('Snow Cloak', 'Overcoat', 'Magic Guard') || p.hasItem('Safety Goggles'))) d += q(16);
  }
  return d;
}
// BattlerWillFaintFromWeather (1.3): BattlerAffectedBySandstorm || BattlerAffectedByHail -- these test only types/abilities, NOT whether
// that weather is up (harness R222.2092: Sky Drop -10 at 2/54 HP with no weather) -- && hp <= maxHP/16
function willFaintFromWeather(p, c) {
  const sand = !(p.hasType('Rock') || p.hasType('Ground') || p.hasType('Steel') || p.hasAbility('Sand Veil', 'Sand Rush', 'Sand Force', 'Overcoat'));
  const hail = !(p.hasType('Ice') || p.hasAbility('Snow Cloak', 'Ice Body', 'Overcoat'));
  return (sand || hail) && p.curHP() <= Math.floor(p.maxHP() / 16);
}
// CanUseLastResort (battle_script_commands 1.3): >= 2 known moves and every other one used since entry (gDisableStructs usedMoves)
function lastResortUnusable(m, c) {
  const used = c.state.aiUsedMoves ? c.state.aiUsedMoves.map(toID) : [];
  const others = c.ai.moves.filter(x => toID(x.name) !== 'lastresort');
  return !(c.ai.moves.length >= 2 && others.every(x => used.includes(toID(x.name))));
}
function healRows(c, pct = 85, pen = -6) {   // RESTORE_HP block 0x081587a4 (Purify: 90%, -5)
  const full = c.ai.curHP() === c.ai.maxHP();
  return [[full, -20, 'full HP', true], [!full && Math.floor(100 * c.ai.curHP() / c.ai.maxHP()) >= pct, pen, `>= ${pct}% HP`]];
}
function counterBad(m, c, other) {   // COUNTER 0x081571dc / MIRROR_COAT 0x0815722c
  const pv = pvOf(c);
  return acc([[isIncapacitated(c.player, c.state) || pv.includes('confusion') || pv.includes('attract'), -20, 'you are incapacitated/confused/infatuated'],
    [onlyMovesWithSplit(c.player, other), -20, `you have only ${other.toLowerCase()} moves`], [koGuard(c), -20, 'you KO it']]);
}
function focusBad(c, laser) {   // LASER_FOCUS 0x08157598 falls into FOCUS_ENERGY 0x081575b0
  const rows = [[laser, -20, 'Laser Focus up'], [!!(c.ai.meta && c.ai.meta.focusEnergy) || avOf(c).includes('focusenergy'), -20, 'Focus Energy up']];
  if (c.threat.best >= c.ai.curHP()) { if (SASH_STURDY_FULL(c.ai)) return acc(rows); rows.push([true, -20, 'you KO it']); }
  rows.push([c.player.hasAbility('Shell Armor', 'Battle Armor', 'Magma Armor'), -20, 'crit-immune ability']);
  return acc(rows);
}
function helperBad(m, c) {   // FOLLOW_ME / HELPING_HAND 0x08158208
  const d = c.state.dbl || {};
  if (c.f.gameType !== 'Doubles' || !c.partner) return one(true, -20, 'no live partner');
  if (pEffNT(c, m)) return one(true, -20, 'partner uses the same effect');
  if (d.partnerSwitching) return one(true, -20, 'partner is switching out');   // R3-33 0x08158270 monToSwitchIntoId[partner] != 6
  return one(!!d.partnerMove && (romMove(d.partnerMove) || {}).split === 2, -20, `partner's move ${d.partnerMove} is a status move`);
}
function protectBad(m, c) {   // PROTECT / MAT_BLOCK 0x08158bb4
  const n = c.state.aiProtectCount || 0;
  if (['quickguard', 'wideguard', 'matblock', 'craftyshield'].includes(m.id)) {
    const rows = [[c.f.gameType !== 'Doubles', -20, 'doubles-only guard'], [m.id === 'matblock' && !c.state.aiFirstTurn, -20, 'Mat Block after the first turn']];
    const r = acc(rows); if (r) return r;
  }
  if (isIncapacitated(c.player, c.state)) return one(true, -20, 'you are incapacitated');
  if (['quickguard', 'wideguard', 'craftyshield'].includes(m.id)) return null;
  if (secondaryDamage(c.ai, c) >= c.ai.curHP() && !c.player.hasAbility('Moxie', 'Beast Boost')) return one(true, -10, 'AI dies to residual damage');
  if (n === 1) return {d: 0, rand: () => (rBelow(0.5) ? -20 : 0), why: 'Protect used last turn: -20 at 50% (CheckBadMove)'};
  return one(n >= 2, -20, 'protected 2 turns in a row');
}
function defogBad(m, c) {   // DEFOG 0x08158db0 (re/cbm_chunk3.md)
  const p = sideP(c), a = sideA(c);
  const haz = s => !!(s.sr || s.spikes || s.toxicSpikes || s.stickyWeb);
  // R2-V44: (screens / Safeguard / Mist / Aurora Veil on your side || hazards on the AI side) && PartnerHasSameMoveEffectWithoutTarget -> -20
  if ((p.reflect || p.lightScreen || p.safeguard || p.mist || p.auroraVeil || haz(a)) && pEffNT(c, m)) return one(true, -20, 'partner Defogs too');
  if (haz(p)) return one(true, -20, 'would clear your hazards');
  // R2-V44: IsValidDoubleBattle && IsHazardMoveEffect(partnerMove) (0x0815fc80: Spikes / Toxic Spikes / Stealth Rock / Sticky Web; aiData
  // partnerMove, no chosen gate) && !RNB_IsTargetFasterRaw(partner, AI) -> -20 (gen_cov_r2 C1.defog: Eiscue target 86 = -20 +6)
  const d = c.state.dbl || {};
  if (c.f.gameType === 'Doubles' && c.partner && c.partner.curHP() > 0 && d.partnerMove &&
      ['SPIKES', 'TOXIC_SPIKES', 'STEALTH_ROCK', 'STICKY_WEB'].includes(romEffect(d.partnerMove)) && aiIsFaster(c.partner, c.ai, c.f)) return one(true, -20, 'partner sets hazards first');
  return one(stage(c.player, 'eva') <= -6 || (c.player.hasAbility('Contrary')), -20, 'evasion at -6 / Contrary');
}
// in-battle move limitations (CheckMoveLimitations 0x0804209c, 1.3 list): an unusable move scores 0 from the start
function moveUnusable(m, c) {
  const {ai, state, f} = c, av = avOf(c), id = m.id;
  if (id === 'belch' && !state.aiAteBerry) return 'Belch: no berry eaten yet';
  if (id === 'stuffcheeks' && !/Berry$/.test(ai.item || '')) return 'Stuff Cheeks without a berry';
  // GetBattlerHoldEffect: Embargo / Klutz / Magic Room suppress the item (harness SR4444.1131: Haze usable under Embargo + Assault Vest)
  const itemOn = !(av.includes('embargo') || ai.hasAbility('Klutz') || f.magicRoom);
  // R3-07: Taunt / Assault Vest test the SLOT's move (Nature Power is a status move even though it is scored as the move it calls; harness
  // val v2s SR8204.391 taunted Nature Power = 0, fix/runs_r3/np.jsonl: also under Assault Vest; Wring Out / Trump Card (power 0) stay usable)
  const slotInfo = m.label && toID(m.label) !== m.id ? D.moveInfo(m.label) : m.info;
  if (itemOn && ai.hasItem('Assault Vest') && slotInfo && slotInfo.category === 'Status' && id !== 'mefirst') return 'Assault Vest';
  if (av.includes('taunt') && slotInfo && slotInfo.category === 'Status') return 'taunted';
  if (av.includes('healblock') && HEAL_BLOCKED.has(romEffect(m.name))) return 'Heal Block';
  if (av.includes('throatchop') && m.info && m.info.flags && m.info.flags.sound) return 'Throat Chop';
  if (f.gravity && m.info && m.info.flags && m.info.flags.gravity) return 'Gravity';
  const slot = ai.moves.findIndex(x => x.name === (m.label || m.name));
  if (state.aiMovePP && slot >= 0 && state.aiMovePP[slot] === 0) return 'no PP left';
  if (state.aiNoPP && state.aiNoPP.includes(toID(m.label || m.name))) return 'no PP left';   // BUG-784: --no-pp Recover,Foul-Play by move name (postfight_diff passes the foe's 0-PP moves)   // DoAIProcessing: a 0-PP slot is MOVE_NONE -> score 0
  // R3-57 (director, held-out v4s SR9404.1337 / v3s SR9304.396 / 2684): ROM move ids -- every Hidden Power type is ONE move (MOVE_HIDDEN_POWER),
  // so Disable / Encore / Torment / Imprison on 'Hidden Power' match the tool's typed 'Hidden Power Bug' etc.
  const romId = x => (/^hiddenpower/.test(x) ? 'hiddenpower' : x);
  const slotId = romId(toID(m.label || m.name));   // the move in the slot (Nature Power, not the move it calls: harness SR5555.1704)
  if (state.aiDisabledMove && romId(toID(state.aiDisabledMove)) === slotId) return 'Disabled';
  // R3-15 (1.3 CheckMoveLimitations): Torment = the slot move is the AI's last move; Imprison = any of YOUR battlers with the Imprison
  // status knows it (GetImprisonedMovesCount: no alive test); EFFECT_PLACEHOLDER moves (X31.effz.725 Flower Shield after Flower Shield
  // under Torment; X31.abil.858 / .effz.872 your Imprison)
  if (av.includes('torment') && state.aiLastMove && romId(toID(state.aiLastMove)) === slotId) return 'Tormented (last move)';
  {
    const foes = c.foes ? c.foes.map(x => ({p: x.p, vols: x.vols})) : [{p: c.player, vols: state.playerVolatiles || []}];
    if (foes.some(x => x.p && x.vols.includes('imprison') && x.p.moves.some(mm => romId(toID(mm.name)) === slotId))) return 'Imprisoned';
  }
  if (((romMove(m.label || m.name) || {}).effect) === 'PLACEHOLDER') return 'placeholder move';
  if (state.aiEncoredMove && romId(toID(state.aiEncoredMove)) !== slotId) return 'Encored into another move';
  // R2-U3: CheckMoveLimitations choice lock = HOLD_EFFECT_CHOICE(GetBattlerHoldEffect) && choicedMove != 0 && != the slot's move, and NOT
  // when the choiced move is no longer in the moveset (GetBattleMonMoveSlot == 4); ROM move ids (all Hidden Power types are one move)
  // (gen_cov_r2 C1.choice.58/71/227 Leftovers: no lock; C1.choice.162 Hidden Power)
  if (state.aiChoiceLocked && ((itemOn && ai.hasItem('Choice Band', 'Choice Scarf', 'Choice Specs')) || ai.hasAbility('Gorilla Tactics'))) {   // R3-15: Gorilla Tactics locks too
    const norm = x => (/^hiddenpower/.test(x) ? 'hiddenpower' : x);
    const lk = norm(toID(state.aiChoiceLocked));
    if (ai.moves.some(x => norm(toID(x.name)) === lk) && lk !== norm(slotId)) return 'choice-locked';
  }
  return null;
}

// staticScoreInner = TryToFaint's static part (+6 for power-0 moves, folded into `fixed`) + CheckViability; checkBadMove = CheckBadMove;
// moveUnusable = CheckMoveLimitations (score 0 from the start). scoreMoves adds them per trial in ROM flag order.
function staticScore(m, c) {
  // R2-V48: with a guaranteed crit in your threat, EVERY CanTargetFaintAi / max-roll helper call is its own AI_CalcDamage call with its own
  // random crit roll (CalcFinalDmg Random @0x08051c68): CheckBadMove's and CheckViability's KO checks, and each move's, are independent
  // (val v1t T39.5.0 / T476.1.0 Counter: viability '+2 if you show no KO' at 23% / 52%, not conditioned on CheckBadMove's KO roll)
  const cV = c.sampleCrit && c.threat0 ? Object.assign({}, c, {threat: c.threat0.sample(), _aiCanKO: undefined}) : c;
  const cB = c.sampleCrit && c.threat0 ? Object.assign({}, c, {threat: c.threat0.sample(), _aiCanKO: undefined}) : c;
  const out = staticScoreInner(m, cV);
  out.unusable = moveUnusable(m, c);
  out.bad = out.unusable ? {d: 0} : checkBadMove(m, cB);
  if (out.unusable) out.why = `unusable (${out.unusable}): score 0; ` + (out.why || '');
  else if (out.bad.why) out.why = out.bad.why + '; ' + (out.why || '');
  return out;
}
function staticScoreInner(m, c) {
  const {ai, player, f, state, aiFaster, threat, aiHPpct, pHPpct, incap, hasPhys, hasSpec, notes} = c;
  const id = m.id, info = m.info;
  const rnd = (p, a, b = 0) => () => (rBelow(p) ? a : b);
  if (!info) return {fixed: 0, why: 'unknown move', note: `Unknown move ${m.name}`};

  // ---- damaging moves ----
  if (info.category !== 'Status' || id === 'naturepower') {
    const out = {why: ''};
    const extras = [];
    // priority when AI is dead & slower
    // ROM Viability preamble: AI frozen && move has the thaw flag (Flame Wheel, Sacred Fire, Flare Blitz, Scald, Fusion Flare,
    // Steam Eruption, Burn Up, Sizzly Slide, Pyro Ball, Scorching Sands) -> +12
    if (ai.hasStatus('frz') && ((romMove(m.name) || {}).flags & 0x2000000)) extras.push(() => 12), out.why += 'frozen AI: thaw move +12; ';
    if (romEffect(m.name) === 'OHKO' && (state.aiVolatiles || []).includes('lockon')) extras.push(() => 15), out.why += 'OHKO under Lock-On +15; ';   // R3-26 Viability 0x815bbb4 (AI status3 & 0x18)
    // R2-V46: Viability SNORE / SLEEP_TALK 0x0815bff4 also covers damaging Snore: AI asleep && !IsWakeupTurn -> +15 (gen_cov_r2 C1.sleeptalk 115)
    if (romEffect(m.name) === 'SNORE' && ai.hasStatus('slp') && !state.aiWakeTurn) extras.push(() => 15), out.why += 'Snore while asleep +15; ';
    // ROM Viability preamble: +11 needs !IsBattlerIncapacitated(you) (asleep / frozen w/o thaw move / recharging / Truant loafing)
    if (info.priority > 0 && threat.ko && !aiFaster && !incap) extras.push(() => 11), out.why += 'prio +11 (AI slower & dead); ';
    // high crit & SE
    // preamble: FLAG_HIGH_CRIT in the ROM move table (not the dex crit ratio: Sky Attack has none) && SE -> 128/255 +1
    if ((((romMove(m.name) || {}).flags || 0) & MF.highCrit) && m.eff > 1 && !aiEffZero(m, c)) extras.push(rnd(128 / 255, 1)), out.why += 'high-crit SE +1(50%); ';
    // ---- secondary-effect rules keyed on the ROM move effect (rom_moves.json); 'chance 100' = ROM secondaryEffectChance == 100 ----
    const rm = romMove(m.name) || {};
    const eff = rm.effect, full = rm.chance === 100, spreadBoth = f.gameType === 'Doubles' && rm.target === 8;
    const pAb = a => player.hasAbility(...a);
    // ShouldLower* (0x081604d8...): !(AI shows a max-roll KO) && ability ok (&& stage > -2 && split checks)
    const lowerAtk = () => !aiCanKO(c) && player.boosts.atk > -2 && hasPhys && !pAb(['Contrary', 'Clear Body', 'White Smoke', 'Full Metal Body', 'Hyper Cutter']);
    const lowerSpa = () => !aiCanKO(c) && player.boosts.spa > -2 && hasSpec && !pAb(['Contrary', 'Clear Body', 'White Smoke', 'Full Metal Body']);
    const lowerSpe = () => !aiCanKO(c) && !pAb(['Contrary', 'Clear Body', 'White Smoke', 'Full Metal Body']);
    if (eff === 'SPEED_DOWN_HIT' && full) {   // 0x815bc7e: not BEST: (ShouldLowerSpeed && you strictly faster) ? 6 : 5; doubles BOTH-target +1
      out.nonHighest = (lowerSpe() && !aiFaster ? 6 : 5) + (spreadBoth ? 1 : 0);
      out.why += `speed-drop hit (non-highest ${out.nonHighest}); `;
    }
    if ((eff === 'ATTACK_DOWN_HIT' || eff === 'SPECIAL_ATTACK_DOWN_HIT') && full) {   // 0x815b4ec / 0x815b682
      out.nonHighest = ((eff === 'ATTACK_DOWN_HIT' ? lowerAtk() : lowerSpa()) ? 6 : 5) + (spreadBoth ? 1 : 0);
      out.why += `atk/spa-drop hit (non-highest ${out.nonHighest}); `;
    }
    if (eff === 'SPEED_UP_HIT') {   // 0x815c02c (Flame Charge): additive: you strictly faster -> +6 (+1 at 204/255), else -1
      extras.push(() => (!aiFaster ? 6 + (rBelow(204 / 255) ? 1 : 0) : -1));
      out.why += `self speed-up hit (${!aiFaster ? '+6/+7' : '-1'} additive); `;
    }
    if (eff === 'SPECIAL_DEFENSE_DOWN_HIT_2' && full) {   // 0x815b762 (Acid Spray): +6 even if BEST, then SpD < 0 -> -2 else 51/255 +1
      extras.push(() => 6 + (player.boosts.spd < 0 ? -2 : (rBelow(51 / 255) ? 1 : 0)));
      out.why += 'Acid Spray +6 (SpD-stage tail); ';
    }
    if (eff === 'PARALYZE_HIT' && full) {   // 0x815bc44 (Nuzzle, Zap Cannon, Buzzy Buzz): +6 always, + IncreaseParalyzeScore, 128/255 -1
      const ps = paraScore(c, id, m);
      const h = ps.ok ? ps.help : 0;
      extras.push(() => 6 + h + (rBelow(128 / 255) ? -1 : 0));
      out.why += `paralysis hit +6 +${h} (helper) -1(50%) additive; `;
    }
    if (eff === 'DREAM_EATER' && player.hasStatus('slp')) extras.push(() => 1), out.why += 'Dream Eater vs sleeping target +1; ';
    if (eff === 'CLEAR_SMOG') {   // 0x815b972: + your raised stats (max 4; doubles: both foes, max 7)
      const pos = p => ['atk', 'def', 'spe', 'spa', 'spd', 'acc', 'eva'].filter(k => stage(p, k) > 0).length;
      const n = f.gameType === 'Doubles' ? Math.min(7, pos(player) + (c.targetPartner ? pos(c.targetPartner) : 0)) : Math.min(4, pos(player));
      if (n) extras.push(() => n), out.why += `Clear Smog +${n}; `;
    }
    if (eff === 'SMACK_DOWN' && !engineGrounded(player, f, state.playerVolatiles || [])) extras.push(() => 6), out.why += 'Smack Down vs ungrounded +6; ';
    if ((eff === 'SUPERPOWER' || eff === 'OVERHEAT') && ai.hasAbility('Contrary')) {   // 0x815cc14 / 0x815cc50: not BEST -> +6 + setup helper
      // Superpower -> Bulk Up logic (you physical-only -> DefensiveSetupScore(Def) else Offensive); Overheat group -> OffensiveSetupScore
      const defensive = eff === 'SUPERPOWER' && hasPhys && !hasSpec;
      const slowP = threat.twoHKO ? c.wsf.p1 : 0;
      out.nonHighest = 6 + (defensive ? 0 : (incap ? 3 : 0));
      extras.push((hi) => hi ? 0 : (chance(slowP) ? -5 : 0) + (defensive && !rBelow(13 / 255) && incap ? 2 : 0));
      out.why += `Contrary ${m.name}: setup when not highest (${defensive ? 'defensive' : 'offensive'}); `;
    }
    // Viability TRAP 0x815d418: +6/+8 (the effect is ignored by GetMoveDamageResult, so this replaces the strongest-move bonus)
    if (TRAPPING.has(id)) out.nonHighest = undefined, extras.push(rnd(0.8, 6, 8)), out.why += 'trapping +6/+8; ';
    // 0x815d4e6: your RAW max-roll KO (0x0815f410: no Sash/Sturdy exemption) && AI not slower -> +8, else +6
    if (id === 'futuresight' || id === 'doomdesire') extras.push(() => (aiFaster && threat.best >= ai.curHP() ? 8 : 6)), out.why += 'Future Sight; ';
    if (id === 'relicsong') {   // Viability RELIC_SONG 0x815d112: Meloetta (Aria, species 648) +10, Pirouette -20, anyone else 0
      const v = /Pirouette/.test(ai.name) ? -20 : /^Meloetta/.test(ai.name) ? 10 : 0;
      if (v) extras.push(() => v); out.why += `Relic Song ${v}; `;
    }
    if (id === 'suckerpunch') notes.add('Sucker Punch fails if you use a status move / Struggle (bug: fails vs Struggle).');
    if (id === 'pursuit') {
      out.extra = (hi, k) => {
        let s = 0;
        if (k) s += 10;
        else if (pHPpct < 20) s += 10;
        else if (pHPpct < 40) s += rBelow(0.5) ? 8 : 0;
        if (aiFaster) s += 3;
        return s + extras.reduce((a, g) => a + g(), 0);
      };
      out.why += 'Pursuit special AI; ';
      return out;
    }
    if (id === 'fellstinger' && ai.boosts.atk < 6 && !ai.hasAbility('Contrary')) {
      // doc: on a kill the TOTAL score is 21/23 (faster) or 15/17 (slower), replacing the usual highest/kill bonuses
      out.killTotal = () => (aiFaster ? (rBelow(0.8) ? 21 : 23) : (rBelow(0.8) ? 15 : 17));
      out.why += 'Fell Stinger kill = total 21/23 fast, 15/17 slow; ';
    }
    if (id === 'rollout' || id === 'iceball') return {fixed: 7, why: 'Rollout/Ice Ball always +7 (EFFECT_ROLLOUT)'};
    // Viability TWO_TURNS_ATTACK / METEOR_BEAM 0x815be0c: +9 with Power Herb (CheckBadMove -20 without; ignored for BEST)
    if (eff === 'TWO_TURNS_ATTACK' || eff === 'METEOR_BEAM') { const ph = ai.hasItem('Power Herb') && holdOn(ai); if (ph) extras.push(() => 9); out.why += `${m.name}${ph ? ' + Power Herb +9' : ''}; `; }
    // Viability FAKE_OUT 0x815ca28: +9 for Fake Out itself (move 0xfc; not First Impression), on any turn (CheckBadMove -50 after the first)
    if (id === 'fakeout') extras.push(() => 9), out.why += 'Fake Out +9; ';
    if (BOOM.has(id)) {
      // CheckBadMove EXPLOSION 0x081561a8 (immune / Damp / last mon) is in checkBadMove; Viability 0x815b326 = the HP ladder
      // ROM Viability preamble: Moxie/Beast Boost +1 also applies to Explosion when the AI is not slower and its per-turn roll
      // kills (AI_CalcDamage does NOT halve Def for Explosion: harness Tabitha Blacephalon 258-304 vs the calc's 515-606 into Kecleon)
      // (the Moxie-like +1 on a killing roll is added by pipelineTrial for every move)
      const fn = boomRoll(ai);
      return {fixed: 0, rand: () => fn(), why: `Explosion by HP (${aiHPpct.toFixed(0)}%); range shown = AI view (no Def halving), real hit ~2x: ./rnb calc`};
    }
    if (id === 'finalgambit') {
      const higher = ai.curHP() > player.curHP();
      // ROM 0x815b38a (asm): you strictly faster -> +6; else AI hp > yours +8; else you KO it +7; else 0 (power 1: no TryToFaint +6)
      return {fixed: !aiFaster ? 6 : higher ? 8 : threat.ko ? 7 : 0, why: 'Final Gambit'};
    }
    if (id === 'counter' || id === 'mirrorcoat') return counterScore(m, c);
    if (id === 'metalburst') return metalBurstScore(m, c);
    // OHKO moves: TryToFaint 0x0815a05c gives EFFECT_OHKO a flat +6 (scoreMoves); CheckBadMove 0x081574dc (checkBadMove);
    // Viability 0x815bbb4: +15 only under Lock-On (gStatuses3 always-hits: no trainer has it). Ranked for BEST by its simulated damage.
    if (GENERAL_SETUP.has(id)) { // Power-Up Punch, Charge Beam (CheckBadMove ATTACK_UP_HIT / SP_ATTACK_UP_HIT at 100%: checkBadMove)
      // When it isn't the highest-damage move it is scored as offensive setup (+6, +3 vs incapacitated, -5 if AI slower & 2HKO'd).
      // Evidence: C Plan's Brawly (DcjyKr5nL3g ~51:20, Scraggy PuP'd into Staravia with Rock Tomb highest), Moxi's AI explainer. RNB_PUP_DAMAGE=1 = old model.
      if (!process.env.RNB_PUP_DAMAGE) {
        // RNB_OffensiveSetupScore 0x081635d0: -5 iff GetWhoStrikesFirst == 1 (AI strictly second; sees Lagging Tail) && 2HKO'd
        out.nonHighest = 6 + (incap ? 3 : 0) + (threat.twoHKO && c.wsf.p1 >= 1 ? -5 : 0);
        if (threat.twoHKO && c.wsf.p1 > 0 && c.wsf.p1 < 1) { out.nonHighest = 6 + (incap ? 3 : 0); extras.push(() => (chance(c.wsf.p1) ? -5 : 0)); }
        out.why += `setup score when not highest (${out.nonHighest}); `;
        notes.add(`${m.name}: scored as setup (+6) when not the highest-damage move (community-observed; RNB_PUP_DAMAGE=1 for damage-only).`);
      } else notes.add(`${m.name}: damaging setup move -- modelled as a normal damaging move when not setup-locked (RNB_PUP_DAMAGE=1).`);
    }
    if (extras.length) out.extra = (hi, k) => extras.reduce((a, g) => a + g(hi, k), 0);
    return out;
  }

  // ---- status moves ----
  return statusScore(m, c);
}

// ROM HasOnlyMovesWithSplit(b, split, onlyOffensive=TRUE) 0x0816082c: status moves skipped; vacuously TRUE with no damaging move
function onlyMovesWithSplit(p, split) { return p.moves.filter(x => x.category !== 'Status').every(x => x.category === split); }
// Counter / Mirror Coat. CheckBadMove 0x081571dc: you incapacitated or confused/infatuated -> -20; you have only moves of the
// OTHER split (onlyOffensive) -> -20; you show a max-roll KO (AI Sash/Sturdy at full exempt) -> -20.
// Viability 0x815d240/0x815d2f4: +6; no raw KO: only-this-split && 204/255 -> +2; raw KO && AI Sash/Sturdy && only-split && 100% -> +2;
// AI not slower && 64/255 -> -1; you have a status move && 64/255 -> -1. Not damage-ranked (ignored effect).
function counterScore(m, c) {
  const {ai, player, aiFaster, threat, incap, state} = c;
  const split = m.id === 'counter' ? 'Physical' : 'Special', other = split === 'Physical' ? 'Special' : 'Physical';
  const pv = (state && state.playerVolatiles) || [];
  const onlySplit = onlyMovesWithSplit(player, split);
  let base = 6;
  const sturdyFull = ai.curHP() === ai.maxHP() && (ai.hasAbility('Sturdy') || (ai.hasItem('Focus Sash') && holdOn(ai)));   // R3-60: Sash off under Magic Room (r361 sash.mroom 81 = no item)
  const fns = [];
  const rawKO = threat.best >= ai.curHP();
  if (rawKO && sturdyFull && onlySplit) base += 2;
  if (!rawKO && onlySplit) fns.push(() => (rBelow(204 / 255) ? 2 : 0));
  if (aiFaster) fns.push(() => (rBelow(64 / 255) ? -1 : 0));
  if (player.moves.some(x => x.category === 'Status')) fns.push(() => (rBelow(64 / 255) ? -1 : 0));
  return {fixed: base, rand: () => fns.reduce((a, g) => a + g(), 0), why: `${m.name} logic`};
}
// Metal Burst (ROM power 1, ignored for damage ranking). CheckBadMove 0x081572d0: you incapacitated/confused/infatuated -> -20; you show a
// max-roll KO (Sash/Sturdy at full exempt) -> -20; AI not slower (RNB_IsTargetFasterRaw == 0) -> -20.
// Viability 0x815d3a8: +6 (+8 with Sash/Sturdy at full HP); 64/255 +1; you have a status move && 128/255 -> -1.
function metalBurstScore(m, c) {
  const {ai, player, aiFaster, threat, incap, state} = c;
  const pv = (state && state.playerVolatiles) || [];
  const base = sashOrSturdy(ai) ? 8 : 6;
  const st = player.moves.some(x => x.category === 'Status');
  return {fixed: base, rand: () => (rBelow(64 / 255) ? 1 : 0) + (st && rBelow(128 / 255) ? -1 : 0),
    why: 'Metal Burst'};
}

function statusScore(m, c) {
  const {ai, player, f, state, aiFaster, threat, aiHPpct, incap, hasPhys, hasSpec, notes} = c;
  const id = m.id;
  const rnd = (p, a, b = 0) => () => (rBelow(p) ? a : b);
  const pStatus = !!player.status;
  const unaware = player.hasAbility('Unaware');
  const aiSide = f.ai || {}, pSide = f.player || {};
  // RNB_Offensive/DefensiveSetupScore: -5 iff GetWhoStrikesFirst(ai, you) == 1 (sees Lagging Tail; tie never, except TR tie 50%)
  const slowP = threat.twoHKO ? c.wsf.p1 : 0;
  const twoHKOslower = slowP >= 1;
  const slowRand = slowP > 0 && slowP < 1 ? () => (chance(slowP) ? -5 : 0) : null;

  // (every 'useless move' / can't-apply penalty is CheckBadMove: checkBadMove; below = CheckViability only, +6 TryToFaint folded in)
  if (romEffect(m.name) === 'PROTECT') {   // Viability PROTECT 0x815c42c (Protect, Detect, Defend Order, Wide/Quick Guard... by ROM effect)
    let s = 6;
    const bad = ['psn', 'tox', 'brn'];
    if (bad.includes(ai.status) || (state.aiVolatiles || []).some(v => ['curse', 'attract', 'perishsong', 'leechseed', 'yawn'].includes(v))) s -= 2;
    // ROM 0x815c42c: your psn/brn/tox, Curse (status2 0x10000000 only: NOT infatuation), Leech Seed/Perish Song/Yawn -> +2
    if (bad.includes(player.status) || (state.playerVolatiles || []).some(v => ['curse', 'perishsong', 'leechseed', 'yawn'].includes(v))) s += 2;
    if (state.aiFirstTurn && f.gameType !== 'Doubles') s -= 1;
    notes.add('Protect: AI will not Protect if it would die to residual damage afterwards (not modelled).');
    return {fixed: s, why: 'Protect'};
  }
  // Viability SPEED_UP 0x815b440: +1 when you are strictly faster (CheckBadMove -20 when the AI is not slower)
  if (SPEED_SETUP.has(id)) return {fixed: aiFaster ? 6 : 7, why: aiFaster ? 'speed setup (AI not slower)' : 'slower: speed setup +1'};
  if (id === 'shellsmash') {
    // ROM 0x0815f64c (Shell Smash KO check): no KO if the AI is at full HP with Sash/Sturdy; else your max roll on its CURRENT
    // defences, x1.5 (int) iff GetWhoStrikesFirst(AI, you) == 0 (AI first; tie 50%, TR tie never) and the AI does NOT hold White Herb.
    // KO -> 6-2, else 6+2; +3 vs incapacitated. (Old model: -1 Def/SpD boosts, White Herb restoring only Def.)
    // (0x0815f64c masks YOUR move slot i with the AI's own moveLimitations bit i -- an empty / unusable AI slot hides your move there;
    // same slot bug as RNB_CanTargetDropAiBelowHalf; harness R222.1022)
    // R3-61 (v3s SR9304.1218): your Nature Power counts as the move it calls (AI_CalcDamage resolves it; encored Persian Tri Attack -> KO view)
    const dms = player.moves.map((x, i) => (i < ai.moves.length && (x.category !== 'Status' || toID(x.name) === 'naturepower') &&
      !moveUnusable({name: ai.moves[i].name, id: toID(ai.moves[i].name), info: D.moveInfo(ai.moves[i].name)}, c) ? (viewDamage(player, ai, toID(x.name) === 'naturepower' ? naturePowerMove(f) : x.name, f, 'battle') || {max: 0}) : null));
    // R3-65 (held-out v5t T716.0.0: Surging Strikes into Torkoal, ROM KO 9%): a guaranteed-crit move takes a fresh random roll in this AI_CalcDamage
    // call (CalculateMoveDamage randomFactor 1); other moves the max roll
    const crit = dms.some(d => d && d.crit);
    const bestOf = () => Math.max(0, ...dms.map(d => (d ? Math.max(1, (d.crit && d.rolls ? rPick(d.rolls, 16) : d.max) || 0) : 0)));
    const best = crit && exactDraws() ? null : bestOf();   // exact mode: unused with a crit (the rand below draws its own)
    // R3-60: this KO check reads the RAW item (r362 sash_ssmash.mroom: viability +2 with the Sash under Magic Room, CheckBadMove -20 not)
    const rawSash = ai.curHP() === ai.maxHP() && (ai.hasAbility('Sturdy') || ai.hasItem('Focus Sash'));
    const ko = (mult, b = best) => !rawSash && Math.floor(b * mult) >= ai.curHP();
    const pFirst = ai.hasItem('White Herb') ? 0 : c.wsf.p0;
    const base = 6 + (incap ? 3 : 0);
    // exact mode: P(KO) = 1 - prod over the views of P(floor(roll x mult) < HP) (independent rolls; floor and max are monotone)
    const pKO = mult => (rawSash ? 0 : 1 - dms.reduce((a, d) => a * (d ? pOf(d.crit && d.rolls ? valDist(d.rolls, 16) : new Map([[d.max, 1]]), v => !(Math.floor(Math.max(1, v || 0) * mult) >= ai.curHP())) : 1), 1));
    if (crit) return {fixed: base, rand: () => { const mult = pFirst > 0 && chance(pFirst) ? 1.5 : 1; return (exactDraws() ? rBelow(pKO(mult)) : ko(mult, bestOf())) ? -2 : 2; }, why: 'Shell Smash (KO check, crit roll sampled)'};
    if (pFirst > 0 && pFirst < 1 && ko(1.5) !== ko(1)) return {fixed: base, rand: () => (ko(chance(pFirst) ? 1.5 : 1) ? -2 : 2), why: 'Shell Smash (speed tie: x1.5 50%)'};
    return {fixed: base + (ko(pFirst >= 1 ? 1.5 : 1) ? -2 : 2), why: `Shell Smash (KO check${pFirst >= 1 ? ' x1.5' : ''})`};
  }
  if (id === 'bellydrum') {
    // Viability BELLY_DRUM 0x815c9a4: you incapacitated +3; else RNB_CanTargetDropAiBelowHalf 0x0815f558 -2, otherwise +2. That helper:
    // thr = (hp [+ maxHP*0.25 with Sitrus]) - maxHP/2 as u16 (wraps when already below half = never); any of your real moves' max roll >= thr
    if (incap) return {fixed: 9, why: 'Belly Drum vs incapacitated'};
    // (the helper skips YOUR move slot i whenever the AI's own slot i is empty/unusable: it reads moveLimitations[battlerAi])
    const thr = ((ai.curHP() + (ai.hasItem('Sitrus Berry') ? Math.floor(ai.maxHP() * 0.25) : 0)) - (ai.maxHP() >> 1)) & 0xffff;
    // R3-22: your Focus Energy / Laser Focus count (crit stage) and a guaranteed crit is ONE random crit roll per AI_CalcDamage call, not
    // the max (X31.effz.1031: Laser-Focused Starmie, ROM -2 / +2 at 50%)
    const pc = withCritVolatiles(player, pvOf(c));
    const ds = player.moves.map((x, i) => (i < ai.moves.length && !moveUnusable({name: ai.moves[i].name, id: toID(ai.moves[i].name), info: D.moveInfo(ai.moves[i].name)}, c))
      ? (x.category === 'Status' ? {max: 0, rolls: [0]} : (viewDamage(pc, ai, x.name, f, 'battle') || {max: 0, rolls: [0]})) : null);   // R2-V50: status moves are calced too (AI_CalcDamage power 0 -> 0), so at exactly half HP (thr 0) any move counts (val v1r R7102.1674 Spikes)
    if (ds.some(d => d && d.crit && d.rolls[0] !== d.rolls[15]))
      return {fixed: 8, rand: () => (ds.some(d => d && (d.crit ? rPickTest(d.rolls, 16, v => v >= thr) : d.max >= thr)) ? -4 : 0), why: 'Belly Drum (guaranteed crit: random roll)'};
    const drop = ds.some(d => d && (d.max || 0) >= thr);
    return drop ? {fixed: 4, why: 'Belly Drum (you can drop it below half)'} : {fixed: 8, why: 'Belly Drum (safe)'};
  }
  if (id === 'curse' && ai.hasType('Ghost')) return {fixed: 6, why: 'Ghost Curse: no Viability bonus (ROM 0x815cf70)'};
  let kind = null;
  if (OFFENSIVE_SETUP.has(id)) kind = 'off';
  if (DEFENSIVE_SETUP.has(id)) kind = 'def';
  if (SPECIAL_SETUP.has(id)) kind = 'spc';
  if (HYBRID_SETUP.has(id)) {
    const physBoost = ['coil', 'bulkup', 'noretreat', 'curse'].includes(id);
    if (physBoost) kind = (hasPhys && !hasSpec) ? 'def' : 'off';
    else kind = (hasSpec && !hasPhys) ? 'def' : 'off';
  }
  if (kind === 'off') {
    let s = 6 + (incap ? 3 : 0) + (twoHKOslower ? -5 : 0);
    return {fixed: s, rand: slowRand, why: `offensive setup (${twoHKOslower ? 'slower & 2HKOd -5' : 'not 2HKOd-while-slower'})`};
  }
  if (kind === 'def') {
    // RNB_DefensiveSetupScore 0x08163668: -5 (strictly second & 2HKO'd); unless 13/255: +2 vs incapacitated, and for Stockpile/Cosmic
    // Power (stat 0) +2 if Def <= +0 OR SpD <= +0. Stuff Cheeks: +2 first if holding a berry (0x815b410).
    let s = 6 + (twoHKOslower ? -5 : 0) + (id === 'stuffcheeks' && /Berry$/.test(ai.item || '') ? 2 : 0);
    const both = ['cosmicpower', 'defendorder', 'stockpile'].includes(id);
    return {fixed: s, rand: () => (slowRand ? slowRand() : 0) + (!rBelow(13 / 255) ? (incap ? 2 : 0) + (both && (ai.boosts.def <= 0 || ai.boosts.spd <= 0) ? 2 : 0) : 0), why: 'defensive setup'};
  }
  if (id === 'focusenergy' || id === 'laserfocus') {
    const hi = ai.hasAbility('Super Luck', 'Sniper') || (ai.hasItem('Scope Lens') && holdOn(ai)) || ai.moves.some(x => D.moveInfo(x.name) && highCrit(D.moveInfo(x.name)));
    return {fixed: hi ? 7 : 6, why: 'Focus Energy'};
  }
  if (RECOVERY.has(id) || SUN_RECOVERY.has(id) || id === 'rest') {
    // ROM 0x815ba3c / 0x815b9e0: Morning Sun/Synthesis/Moonlight in sun and Shore Up in sand (weather effective: no Cloud Nine/
    // Air Lock on the field) first try ShouldRecover(67), then fall into the 50% check
    const wxOn = !(f.airLock || ai.hasAbility('Cloud Nine', 'Air Lock') || player.hasAbility('Cloud Nine', 'Air Lock'));
    const pct = id === 'rest' ? 1 : wxOn && ((SUN_RECOVERY.has(id) && (f.weather || '').includes('Sun')) || (id === 'shoreup' && (f.weather || '') === 'Sand')) ? 0.67 : 0.5;
    const yes = roll => shouldRecover(ai, player, f, state, pct, c, m.name, roll);
    if (id === 'rest') {
      // ROM Viability REST 0x815baf8: !AI_CanSleep (0x081617bc: Insomnia/Vital Spirit, any status1, Safeguard, Electric/Misty
      // terrain up (no grounding check), Comatose/Leaf Guard-in-sun/Flower Veil) -> no change (6)
      const cantSleep = !aiCanSleepP(ai, f, aiSide, c.partner, avOf(c));
      if (cantSleep) return {fixed: 6, why: 'Rest: AI cannot fall asleep (AI_CanSleep false): no bonus'};
      // cure check 0x815bb20: hold effect CURE_SLP/CURE_STATUS, Shed Skin/Early Bird, Hydration in rain without Utility Umbrella.
      // R&B passes HasMoveEffect(0x815bb36/0x815bb42) its arguments swapped (effect SLEEP_TALK/SNORE as the battler), so
      // Sleep Talk/Snore never count as a cure.
      const cures = (ai.hasItem('Lum Berry', 'Chesto Berry') && holdOn(ai)) ||   // R3-60 (r359 lum)
        ai.hasAbility('Shed Skin', 'Early Bird') || (ai.hasAbility('Hydration') && (f.weather || '').includes('Rain') && !(ai.hasItem('Utility Umbrella') && holdOn(ai)));
      return {fixed: 0, rand: roll => (yes(roll) ? (cures ? 8 : 7) : 5), why: 'Rest (should-recover logic)'};
    }
    if (pct === 0.67) {   // doc: Sun up -> 67% check; if that says no, recheck as a 50% recovery
      const yes50 = roll => shouldRecover(ai, player, f, state, 0.5, c, m.name, roll);
      return {fixed: 0, rand: roll => (yes(roll) || yes50(roll) ? 7 : 5), why: 'sun recovery (67% check, then 50% recheck)'};
    }
    return {fixed: 0, rand: roll => (yes(roll) ? 7 : 5), why: 'recovery (should-recover logic)'};
  }
  if (HAZARDS.has(id)) {
    // ROM 0x815c5d4/0x815c65a/0x815c714: no bonus at all if you have no usable mon in the back or Magic Bounce; first turn +2;
    // Spikes/Toxic Spikes with a layer up: -1 INSTEAD of the 192/255 +1 (SR: always the random +1)
    if (usableFoes(c) === 0 || player.hasAbility('Magic Bounce')) return {fixed: 6, why: 'hazard: you have no mon in the back / Magic Bounce: no bonus'};
    const already = id === 'spikes' ? (pSide.spikes || 0) > 0 : id === 'toxicspikes' ? (pSide.toxicSpikes || 0) > 0 : false;
    const first = state.aiFirstTurn ? 2 : 0;
    if (already) return {fixed: 6 + first - 1, why: 'hazard (layer already up)'};
    return {fixed: 6 + first, rand: rnd(192 / 255, 1), why: 'hazard'};
  }
  if (id === 'stickyweb') {
    if (usableFoes(c) === 0 || player.hasAbility('Magic Bounce')) return {fixed: 6, why: 'Sticky Web: you have no mon in the back / Magic Bounce: no bonus'};
    return {fixed: 0, rand: state.aiFirstTurn ? rnd(0.25, 9, 12) : rnd(0.25, 6, 9), why: 'Sticky Web'};
  }
  if (PARA_MOVES.has(id)) {
    const ps = paraScore(c, id, m);   // Viability PARALYZE 0x815bc1e: IncreaseParalyzeScore (gated by AI_CanParalyze), then 128/255 -1
    if (!ps.ok) return {fixed: 6, rand: rnd(128 / 255, -1), why: `paralysis move (${ps.why}: no helper bonus)`};
    return {fixed: ps.base, rand: rnd(128 / 255, -1), why: `paralysis move (helper +${ps.help}${ps.help === 0 ? ': AI shows a KO' : ''})`};
  }
  if (id === 'willowisp') {
    // Viability WILL_O_WISP 0x815cbe4: 96/255 -> IncreaseBurnScore 0x08163168 (!CanAIFaintTarget && AI_CanBurn: +1 you have a physical
    // move, +1 AI or partner has Hex)
    const h = burnHelp(m, c);
    return {fixed: 6, rand: () => (rBelow(96 / 255) ? h : 0), why: `Will-O-Wisp (+${h} at 37.6%)`};
  }
  if (SLEEP_MOVES.has(id)) {
    // Viability SLEEP/YAWN/DARK_VOID 0x815b314: 64/255 -> IncreaseSleepScore 0x081632e8 (!CanAIFaintTarget && AI_CanPutToSleep: +1,
    // +1 AI has Dream Eater/Nightmare and you have no Snore/Sleep Talk, +1 AI or partner has Hex)
    const h = sleepHelp(m, c);
    return {fixed: 6, rand: () => (rBelow(64 / 255) ? h : 0), why: `sleep move (+${h} at 25.1%)`};
  }
  if (POISON_MOVES.has(id)) {
    // Viability TOXIC/POISON 0x815ba9c: 96/255 -> IncreasePoisonScore 0x0816308c (!CanAIFaintTarget && AI_CanPoison && your HP > 20%;
    // you have no damaging move -> pointer bug, nothing; else +2 if the AI has Venoshock/Hex/Venom Drench or Merciless)
    const h = poisonHelp(m, c);
    return {fixed: 6, rand: h ? () => (rBelow(96 / 255) ? h : 0) : null, why: `poison move (+${h} at 37.6%)`};
  }
  if (id === 'tailwind') {
    if (f.gameType === 'Doubles' && state.dbl) return {fixed: state.dbl.anySlower ? 9 : 5, why: 'Tailwind (doubles: AI or partner slower than any of yours)'};
    return {fixed: speedOf(player, f) > speedOf(ai, f) ? 9 : 5, why: 'Tailwind (RNB_IsAnyFoeFaster: raw speeds, no Trick Room inversion)'};
  }
  if (id === 'trickroom') {
    // (CheckBadMove TRICK_ROOM 0x081596b8: partner uses Trick Room / TR up -> -20, in checkBadMove)
    if (f.gameType === 'Doubles' && state.dbl) return {fixed: state.dbl.anySlower ? 10 : 5, why: 'Trick Room (doubles: AI or partner slower than any of yours)'};
    return {fixed: speedOf(player, f) > speedOf(ai, f) ? 10 : 5, why: 'Trick Room (RNB_IsAnyFoeFaster)'};
  }
  if (TERRAIN_MOVES[id]) {
    return {fixed: ai.hasItem('Terrain Extender') && holdOn(ai) ? 9 : 8, why: 'terrain'};
  }
  if (id === 'reflect' || id === 'lightscreen') {
    // R2-V51: ShouldSetScreen 0x08162404 also needs that screen NOT already up on the AI side (val v1r R7102.2695: Light Screen up -> no +1)
    const rel = id === 'reflect' ? hasPhys && !aiSide.reflect : hasSpec && !aiSide.lightScreen;
    return {fixed: 6 + (rel && ai.hasItem('Light Clay') && holdOn(ai) ? 1 : 0), rand: rel ? rnd(128 / 255, 1) : null, why: 'screen'};
  }
  if (id === 'auroraveil') {
    // ROM 0x815baae: ShouldSetScreen(Aurora Veil) = hail && no Reflect/Light Screen/Veil on its side -> 128/255 +1, Light Clay +1
    const ok = (f.weather || '').includes('Hail') && !aiSide.reflect && !aiSide.lightScreen && !aiSide.auroraVeil;
    return {fixed: 6 + (ok && ai.hasItem('Light Clay') && holdOn(ai) ? 1 : 0), rand: ok ? rnd(128 / 255, 1) : null, why: 'Aurora Veil (screen logic)'};
  }
  if (id === 'substitute') {
    // Viability SUBSTITUTE 0x815bd0c (the -20 / sound -8 penalties are CheckBadMove)
    const s = 6 + (player.hasStatus('slp') ? 2 : 0) + ((state.playerVolatiles || []).includes('leechseed') && aiFaster ? 2 : 0);
    return {fixed: s, rand: rnd(0.5, -1), why: 'Substitute'};
  }
  if (id === 'memento') {
    return {fixed: 6, rand: boomRoll(ai), why: 'Memento (Explosion HP ladder)'};
  }
  if (id === 'trick' || id === 'switcheroo') {
    if (ai.hasItem('Toxic Orb', 'Flame Orb', 'Black Sludge') && holdOn(ai)) return {fixed: 6, rand: rnd(0.5, 1), why: 'Trick orb'};
    if (ai.hasItem('Iron Ball', 'Lagging Tail', 'Sticky Barb') && holdOn(ai)) return {fixed: 7, why: 'Trick bad item'};
    return {fixed: 5, why: 'Trick'};
  }
  if (id === 'taunt') {
    if (player.moves.some(x => toID(x.name) === 'trickroom') && !f.trickRoom) return {fixed: 9, why: 'Taunt vs TR'};
    if (player.moves.some(x => toID(x.name) === 'defog') && aiSide.auroraVeil && aiFaster) return {fixed: 9, why: 'Taunt vs Defog'};
    return {fixed: 5, why: 'Taunt'};
  }
  if (id === 'encore') {
    // R3-43 IsEncoreEncouragedEffect 0x08160e90: the ROM effect list at 0x086b0f64 (202 effects; X32.effz.1116 Helping Hand is NOT in it)
    const encourage = !!state.playerLastMove && ENCORE_ENC.has(romEffect(state.playerLastMove));
    if (aiFaster && !(state.playerVolatiles || []).includes('encore')) return {fixed: encourage ? 7 : 6, why: 'Encore (faster)'};
    return {fixed: 0, rand: rnd(0.5, 6, 5), why: 'Encore (slower)'};
  }
  if (id === 'destinybond') {
    // Viability DESTINY_BOND 0x815c06c: AI not slower && CanTargetFaintAi (raw max roll) -> 208/255 +1; AI slower -> 128/255 -1
    if (aiFaster && threat.best >= ai.curHP()) return {fixed: 0, rand: rnd(208 / 255, 7, 6), why: 'DBond faster & dead'};
    if (!aiFaster) return {fixed: 0, rand: rnd(0.5, 5, 6), why: 'DBond slower'};
    return {fixed: 6, why: 'DBond'};
  }
  if (id === 'batonpass') {
    // ROM Viability 0x815be30: Substitute, Ingrain/Magnet Rise/Aqua Ring/Power Trick, or any raised stat -> +8, else -1
    const boosted = Object.values(ai.boosts).some(v => v > 0) || (state.aiVolatiles || []).some(v => ['substitute', 'ingrain', 'magnetrise', 'aquaring', 'powertrick'].includes(v));
    return {fixed: boosted ? 14 : 5, why: 'Baton Pass'};
  }
  // Viability IMPRISON 0x815ce2c: +3 if RNB_BattlersShareAMove (CheckBadMove: Imprison up / no shared move -20)
  // R3-23 Viability QUASH 0x0815d19c: doubles && you strictly faster than the AI's PARTNER (RNB_IsTargetFasterRaw(partner, you)) && 128/255 -> +1
  if (id === 'quash') { const ok = f.gameType === 'Doubles' && c.partner && !aiIsFaster(c.partner, player, f); return {fixed: 6, rand: () => (ok && rBelow(128 / 255) ? 1 : 0), why: 'Quash' + (ok ? ' (+1 50%)' : '')}; }
  if (id === 'imprison') return {fixed: 6 + (sharesMove(ai, player) ? 3 : 0), why: 'Imprison'};
  // R2-V45: Viability RECYCLE 0x0815cd3a: +1 if the used item (GetUsedHeldItem 0x08053b80) is in sRecycleEncouragedItems (0x08162da4 table);
  // Ripen (0xf7): +1 (and stop) for a stat berry (IsStatBoostingBerry 0x08162d14: Liechi..Apicot, Starf, Micle) at hp% > 60, else +1 if
  // ShouldRestoreHpBerry (0x08162d50: Oran with maxHP <= 50, Sitrus/Figy/Wiki/Mago/Aguav/Iapapa) && !CanAIFaintTarget && ((AI not slower &&
  // CanTargetFaintAiWithMod(0)) || !CanTargetFaintAiWithMod(toHeal)); toHeal = param 10 ? 10 : maxHP / holdEffectParam (Sitrus 25, Figy
  // family 2) (gen_cov_r2 C1.recycle 107 vs 106)
  if (id === 'recycle') {
    const used = state.aiUsedItem || '';
    const ENC = ['Chesto Berry', 'Lum Berry', 'Starf Berry', 'Sitrus Berry', 'Salac Berry', 'Liechi Berry', 'Petaya Berry', 'Figy Berry', 'Wiki Berry', 'Mago Berry', 'Aguav Berry', 'Iapapa Berry', 'Custap Berry', 'Mental Herb', 'Focus Sash'];
    let s = 6 + (ENC.includes(used) ? 1 : 0);
    if (!ai.hasAbility('Ripen')) return {fixed: s, why: 'Recycle'};
    const STATB = ['Liechi Berry', 'Ganlon Berry', 'Salac Berry', 'Petaya Berry', 'Apicot Berry', 'Starf Berry', 'Micle Berry'];
    if (STATB.includes(used) && Math.floor(100 * ai.curHP() / ai.maxHP()) > 60) return {fixed: s + 1, why: 'Recycle (Ripen stat berry)'};
    const HPB = {'Sitrus Berry': 25, 'Figy Berry': 2, 'Wiki Berry': 2, 'Mago Berry': 2, 'Aguav Berry': 2, 'Iapapa Berry': 2};
    const restore = (used === 'Oran Berry' && ai.maxHP() <= 50) || HPB[used] !== undefined;
    if (!restore || aiCanKO(c)) return {fixed: s, why: 'Recycle (Ripen)'};
    const toHeal = used === 'Oran Berry' ? 10 : Math.floor(ai.maxHP() / HPB[used]);
    const k = Math.min(4, (state.playerRevealed || (state.playerLastMove ? [state.playerLastMove] : [])).length);
    const withMod = (roll, mod) => { const hpc = Math.min(ai.maxHP(), ai.curHP() + mod); return (c.mvs || []).slice(0, k).some((mm, i) => mm.dmg && (roll ? rollGE(roll, i, hpc) : mm.dmg.max >= hpc)); };
    return {fixed: s, rand: roll => (((aiFaster && withMod(roll, 0)) || !withMod(roll, toHeal)) ? 1 : 0), why: 'Recycle (Ripen HP berry)'};
  }
  // Role Play, Helping Hand, Follow Me / Rage Powder / Spotlight: no Viability case (CheckBadMove only)
  if (id === 'coaching') {   // Viability COACHING 0x815cfc4: singles / Contrary partner -20; else +(1 - stage) for Atk and Def below +2, 204/255 +1
    const p = state.partner;
    if (f.gameType !== 'Doubles' || !p || p.hasAbility('Contrary')) return {fixed: -14, why: 'Coaching: no partner (Viability -20)'};
    let s = 6 + (p.boosts.atk < 2 ? 1 - p.boosts.atk : 0) + (p.boosts.def < 2 ? 1 - p.boosts.def : 0);
    return {fixed: s, rand: rnd(0.8, 1), why: 'Coaching'};
  }
  if (id === 'fling') {
    notes.add('Fling: special doubles AI (+9/+12 when flinging a speed berry to partner); AI keeps Flinging after the berry is gone (bug).');
    return {fixed: 6, why: 'Fling default'};
  }
  // Psych Up / Mean Look / Block / Spider Web: no Viability case (CheckBadMove only; the ally Psych Up is scored in scoreMovesDoubles)
  const extra = romStatusScore(m, c);
  if (extra) return extra;
  notes.add(`${m.name}: no documented special AI -- assumed default +6 (status move).`);
  return {fixed: 6, why: 'default status +6'};
}

// ROM IncreaseConfusionScore 0x081633b0: 0 if the AI shows a max-roll KO or can't confuse you; +2 if you are paralysed / infatuated
// or (AI Serene Grace && it has a FLINCH_HIT move), else +1. (Your Persim/Lum is invisible: holdEffects[player] = 0.)
function confusionHelp(c, m) {
  const {ai, player, f, state} = c;
  const pv = state.playerVolatiles || [];
  if (aiCanKO(c) || !aiCanConfuse(m, c)) return 0;
  return (player.hasStatus('par') || pv.includes('attract') || (ai.hasAbility('Serene Grace') && hasEffect(ai, 'FLINCH_HIT'))) ? 2 : 1;
}
// Status-move CheckViability cases the AI doc does not list (ROM AI_CheckViability 0x0815aa90, cmp_viability_1/2/3.md). Base 6
// (TryToFaint +6 for power-0 moves). Returns null when the move's ROM effect has no rule here.
const ENCORE_ENC = new Set(["ACCURACY_DOWN", "ACUPRESSURE", "AFTER_YOU", "ALLY_SWITCH", "AQUA_RING", "AROMATIC_MIST", "ATTACK_ACCURACY_UP", "ATTACK_DOWN", "ATTACK_DOWN_2", "ATTACK_SPATK_UP", "ATTACK_UP", "ATTACK_UP_2", "ATTRACT", "AURORA_VEIL", "AUTOTOMIZE", "BELLY_DRUM", "BESTOW", "BULK_UP", "BURN_UP", "CALM_MIND", "CAMOUFLAGE", "CAPTIVATE", "CHARGE", "COACHING", "COIL", "CONFUSE", "CONVERSION", "CONVERSION_2", "COPYCAT", "COSMIC_POWER", "COUNTER", "COURT_CHANGE", "CURSE", "DARK_VOID", "DECORATE", "DEFENSE_CURL", "DEFENSE_DOWN", "DEFENSE_DOWN_2", "DEFENSE_UP", "DEFENSE_UP_2", "DEFENSE_UP_3", "DEFOG", "DISABLE", "DO_NOTHING", "DRAGON_DANCE", "DREAM_EATER", "EERIE_SPELL", "ELECTRIC_TERRAIN", "ELECTRIFY", "EMBARGO", "ENCORE", "ENDEAVOR", "ENDURE", "ENTRAINMENT", "EVASION_DOWN_2", "EVASION_UP", "EXPLOSION", "FAIRY_LOCK", "FAKE_OUT", "FLATTER", "FLING", "FLOWER_SHIELD", "FOCUS_ENERGY", "FORESIGHT", "FUTURE_SIGHT", "GASTRO_ACID", "GEAR_UP", "GEOMANCY", "GRASSY_TERRAIN", "GRAVITY", "GROWTH", "GRUDGE", "GUARD_SPLIT", "GUARD_SWAP", "HAIL", "HAZE", "HEAL_BELL", "HEAL_BLOCK", "HEAL_PULSE", "HEART_SWAP", "HOWL_RNB", "IMPRISON", "INGRAIN", "INSTRUCT", "ION_DELUGE", "JUNGLE_HEALING", "LASER_FOCUS", "LEECH_SEED", "LIGHT_SCREEN", "LOCK_ON", "LUCKY_CHANT", "MAGIC_ROOM", "MAGNETIC_FLUX", "MAGNET_RISE", "MAT_BLOCK", "MEAN_LOOK", "METAL_BURST", "MINIMIZE", "MIRACLE_EYE", "MIRROR_COAT", "MIRROR_MOVE", "MIST", "MISTY_TERRAIN", "MOONLIGHT", "MORNING_SUN", "MUD_SPORT", "NATURAL_GIFT", "NIGHTMARE", "NOBLE_ROAR", "NO_RETREAT", "PAIN_SPLIT", "PARALYZE", "PERISH_SONG", "POISON", "POWDER", "POWER_SPLIT", "POWER_SWAP", "POWER_TRICK", "PROTECT", "PSYCHIC_TERRAIN", "PSYCHO_SHIFT", "PSYCH_UP", "PURIFY", "QUASH", "QUIVER_DANCE", "RAGE", "RAIN_DANCE", "RECYCLE", "REFLECT", "REFLECT_TYPE", "REFRESH", "REST", "RESTORE_HP", "ROAR", "ROLE_PLAY", "ROOST", "ROTOTILLER", "SAFEGUARD", "SANDSTORM", "SHELL_SMASH", "SHIFT_GEAR", "SHORE_UP", "SIMPLE_BEAM", "SKILL_SWAP", "SLEEP", "SLEEP_TALK", "SNATCH", "SNORE", "SOAK", "SOFTBOILED", "SPECIAL_ATTACK_DOWN", "SPECIAL_ATTACK_DOWN_2", "SPECIAL_ATTACK_UP_2", "SPECIAL_ATTACK_UP_3", "SPECIAL_DEFENSE_DOWN_2", "SPECIAL_DEFENSE_UP_2", "SPEED_DOWN_2", "SPEED_SWAP", "SPEED_UP_2", "SPIKES", "SPITE", "SPIT_UP", "STEALTH_ROCK", "STICKY_WEB", "STOCKPILE", "STRENGTH_SAP", "STUFF_CHEEKS", "SUBSTITUTE", "SUNNY_DAY", "SWAGGER", "SWALLOW", "SYNTHESIS", "TAILWIND", "TAR_SHOT", "TEETER_DANCE", "TELEKINESIS", "TELEPORT", "TICKLE", "TOPSY_TURVY", "TORMENT", "TOXIC", "TOXIC_SPIKES", "TOXIC_THREAD", "TRAP", "TRICK", "TRICK_ROOM", "VENOM_DRENCH", "WATER_SPORT", "WILL_O_WISP", "WISH", "WONDER_ROOM", "WORRY_SEED", "YAWN"]);
function romStatusScore(m, c) {
  const {ai, player, f, state, aiFaster, threat, incap, hasPhys, hasSpec} = c;
  const eff = romEffect(m.name);
  const R = x => rBelow(x / 255);
  const hp = Math.floor(100 * ai.curHP() / ai.maxHP());
  const pAb = a => player.hasAbility(...a);
  const blockers = ['Contrary', 'Clear Body', 'White Smoke', 'Full Metal Body'];
  const stageTail = st => () => (st < 0 ? -2 : (R(51) ? 1 : 0));   // target stage < 0 -> -2, else 51/255 +1
  const pv = state.playerVolatiles || [];
  switch (eff) {
    case 'HAZE': {   // R3-26 Viability 0x815b882: AnyStatIsRaised(partner) || PartnerHasSameMoveEffectWithoutTarget -> -3 (cov_C6 C.b8aa)
      const pr = c.partner && ['atk', 'def', 'spe', 'spa', 'spd', 'acc', 'eva'].some(k => stage(c.partner, k) > 0);
      return {fixed: 6 + (pr || pEffNT(c, m) ? -3 : 0), why: 'Haze' + (pr ? ' (partner raised -3)' : '')};
    }
    case 'ATTACK_DOWN': case 'ATTACK_DOWN_2': {   // 0x815b568 (Growl, Charm, Feather Dance, Baby-Doll Eyes, Play Nice)
      const ok = !aiCanKO(c) && player.boosts.atk > -2 && hasPhys && !pAb([...blockers, 'Hyper Cutter']);
      return {fixed: 6 + (ok ? 0 : -2), rand: stageTail(player.boosts.atk), why: `Atk-drop status (ShouldLowerAttack ${ok})`};
    }
    case 'DEFENSE_DOWN': case 'DEFENSE_DOWN_2': {   // 0x815b5ca (Tail Whip, Leer, Screech): needs the AI to have a physical move
      const ok = !aiCanKO(c) && player.boosts.def > -2 && ai.moves.some(x => x.category === 'Physical') && !pAb([...blockers, 'Big Pecks']);
      return {fixed: 6 + (ok ? 0 : -2), rand: stageTail(player.boosts.def), why: `Def-drop status (ShouldLowerDefense ${ok})`};
    }
    case 'SPECIAL_ATTACK_DOWN': case 'SPECIAL_ATTACK_DOWN_2': {   // 0x815b700 (Confide, Eerie Impulse)
      const ok = !aiCanKO(c) && player.boosts.spa > -2 && hasSpec && !pAb(blockers);
      return {fixed: 6 + (ok ? 0 : -2), rand: stageTail(player.boosts.spa), why: `SpA-drop status (ShouldLowerSpAtk ${ok})`};
    }
    case 'SPECIAL_DEFENSE_DOWN': case 'SPECIAL_DEFENSE_DOWN_2':   // 0x815b776 (Fake Tears, Metal Sound): no ShouldLower call
      return {fixed: 6, rand: stageTail(player.boosts.spd), why: 'SpD-drop status'};
    case 'SPEED_DOWN': case 'SPEED_DOWN_2':   // 0x815b62a (String Shot, Cotton Spore, Scary Face): ROM tests the AI's OWN paralysis
      return {fixed: 6 + (ai.hasStatus('par') ? 0 : -2) + (aiFaster ? -2 : 0), rand: aiFaster ? null : () => (R(128) ? 1 : 0), why: 'Speed-drop status (ROM quirk: -2 unless the AI itself is paralysed)'};
    case 'EVASION_UP': case 'EVASION_UP_2': {   // 0x815b48a (Double Team)
      // ROM AI_CheckBadMove cases 0x10/0x37/0x6a (EVASION_UP/_2/MINIMIZE): !BattlerStatCanRise(atk, ability, STAT_EVASION=7) -> score
      // penalty (decomp ai_named.c ~3280; expansion value -10). Added 2026-10-10 (aqua_g6: Noivern at +6 stops Double Teaming and attacks).
      const capped = Math.max(ai.boosts.evasion || 0, ai.boosts.eva || 0) >= 6;   // sim state uses "evasion", CLI spec "eva+6"
      // R2-V53: no '+6 -> -10' in CheckViability (EVASION_UP 0x815b48a); the only cap penalty is CheckBadMove's -20 (dev1 VSR12.184 Double Team 86/87)
      return {fixed: 6 + (incap ? 2 : 0), rand: () => (hp >= 91 && R(204) ? 2 : (hp > 60 && R(204) ? 1 : 0)), why: 'evasion up'};
    }
    case 'ACCURACY_DOWN': case 'ACCURACY_DOWN_2': {   // 0x815b7b2 (Sand Attack, Smokescreen, Flash, Kinesis)
      const ok = !aiCanKO(c) && !pAb([...blockers, 'Keen Eye']);
      return {fixed: 6 + (ok ? 0 : -3), rand: () => (stage(player, 'acc') <= -3 && R(204) ? -2 : 0) +
        (hp >= 91 && R(204) ? 2 : (hp >= 61 && R(204) ? 1 : (hp < 60 ? -1 : 0))), why: `accuracy drop (ShouldLowerAccuracy ${ok})`};
    }
    case 'CONFUSE': case 'TEETER_DANCE': {   // 0x815bc18: 96/255 -> IncreaseConfusionScore
      const h = confusionHelp(c, m);
      return {fixed: 6, rand: () => (R(96) ? h : 0), why: `confusion move (+${h} at 37.6%)`};
    }
    case 'SWAGGER': case 'FLATTER': {   // 0x815ca4a / 0x815ca7c
      let s = 6;
      if (eff === 'SWAGGER' && (hasEffect(ai, 'FOUL_PLAY') || hasEffect(ai, 'PSYCH_UP') || hasEffect(ai, 'SPECTRAL_THIEF'))) s += 1;
      if (eff === 'FLATTER' && (hasEffect(ai, 'PSYCH_UP') || hasEffect(ai, 'SPECTRAL_THIEF'))) s += 2;
      if (player.hasAbility('Contrary')) s += 2;
      const h = confusionHelp(c, m);
      return {fixed: s, rand: () => (R(128) ? h : 0), why: `${m.name} (confusion +${h} at 50%)`};
    }
    case 'ATTRACT': {   // 0x815cadc
      // R3-26: singles && you die to residual damage && you are strictly faster -> no change (cov_C6 C.caf6)
      if (f.gameType !== 'Doubles' && secondaryDamage(player, c, pv) >= player.curHP() && !aiIsFaster(ai, player, f)) return {fixed: 6, why: 'Attract (you die to residual first: +0)'};
      if (player.hasStatus('par') || pv.includes('confusion') || playerTrapped(player, ai, f, state)) return {fixed: 7, why: 'Attract (+1: you are paralysed/confused/trapped)'};
      return {fixed: 6, rand: () => (R(128) ? 1 : -1), why: 'Attract'};
    }
    case 'LEECH_SEED': {   // 0x815bd74
      const ok = !player.hasType('Grass') && !pv.includes('leechseed') && !hasEffect(player, 'RAPID_SPIN') && !pAb(['Liquid Ooze', 'Magic Guard']);
      return {fixed: 6, rand: ok ? () => (R(128) ? 1 : 0) : null, why: `Leech Seed${ok ? ' (+1 at 50%)' : ''}`};
    }
    case 'ROAR': {   // 0x815b8bc (Roar, Whirlwind): your-side Spikes/SR bonuses, -1, then + min(#your raised stats, 4)
      const sp = (f.player || {}).spikes || 0, sr = !!(f.player || {}).sr;
      // falls into CLEAR_SMOG 0x815b972: + your raised stats (max 4; doubles: both foes, max 7)
      const pos = p => ['atk', 'def', 'spe', 'spa', 'spd', 'acc', 'eva'].filter(k => stage(p, k) > 0).length;
      const raised = f.gameType === 'Doubles' ? Math.min(7, pos(player) + (c.targetPartner ? pos(c.targetPartner) : 0)) : Math.min(4, pos(player));
      return {fixed: 6 - 1 + raised + (sp > 2 ? 1 : 0), rand: () => (sp > 1 && R(192) ? 1 : 0) + (sp >= 1 && R(128) ? 1 : 0) + (sr && R(128) ? 2 : 0),
        why: `Roar/Whirlwind (-1, +${raised} for your raised stats)`};
    }
    case 'SNORE': case 'SLEEP_TALK':   // 0x815bff4: AI asleep and not its Rest wake-up turn -> +15
      return {fixed: 6 + (ai.hasStatus('slp') && !state.aiWakeTurn ? 15 : 0), why: 'Sleep Talk (+15 while asleep)'};
    case 'RAIN_DANCE': case 'SUNNY_DAY': case 'SANDSTORM': case 'HAIL': {   // 0x815c898/8ec/7b6/808: ShouldSetX +1 (+1 rock), 128/255 -2
      const set = shouldSetWeather(eff, ai, player, f);
      const rock = {RAIN_DANCE: 'Damp Rock', SUNNY_DAY: 'Heat Rock', SANDSTORM: 'Smooth Rock', HAIL: 'Icy Rock'}[eff];
      return {fixed: 6 + (set ? 1 + (ai.hasItem(rock) ? 1 : 0) : 0), rand: () => (R(128) ? -2 : 0), why: `weather move (ShouldSet ${set}; -2 at 50%)`};
    }
    case 'PAIN_SPLIT': {   // 0x815bf9a: (hp + maxHP*3/10) < (hp + yourHP)/2 && ShouldRecover(30) -> +2 else -1
      const gain = ((ai.curHP() + Math.floor(ai.maxHP() * 3 / 10)) & 0xffff) < ((ai.curHP() + player.curHP()) >> 1);
      return {fixed: 0, rand: roll => (gain && shouldRecover(ai, player, f, state, 0.3, c, m.name, roll) ? 8 : 5), why: 'Pain Split'};
    }
    case 'DISABLE': {   // 0x815be84: you not disabled; AI not slower: +1 if your last move max-roll KOs it; AI slower: -2
      if (pv.includes('disable')) return {fixed: 4, why: 'Disable: already disabled (-2)'};
      if (!aiFaster) return {fixed: 4, why: 'Disable: AI slower (-2)'};
      const lm = state.playerLastMove, d = lm ? viewDamage(player, ai, lm, f, 'battle') : null;
      // R3-66 (held-out v5s SR9504.989 + ROM probes fix/runs_r3/r370): CanMoveFaintBattler 0x0815f758 tests moveLimitations[you] bit [r6] -- r6 is the
      // CALLER's register = the AI battler id (1 singles; 1 or 3 doubles): your move SLOT <that id> must exist and be usable, whatever move you used
      const bs = state.dbl ? (state.dbl.aiSlot ? 3 : 1) : 1, sm = player.moves[bs];
      const slotOk = !!sm && !(state.playerMovePP && state.playerMovePP[bs] === 0) && !(state.playerDisabledMove && toID(state.playerDisabledMove) === toID(sm.name)) &&
        !(state.playerEncoredMove && toID(state.playerEncoredMove) !== toID(sm.name));
      return {fixed: slotOk && d && d.max >= ai.curHP() ? 7 : 6, why: 'Disable (AI not slower)'};
    }
    case 'ENDURE': {   // 0x815c4f4
      const n = state.aiProtectCount || 0;
      const rawKO = threat.best >= ai.curHP();
      let s = 6 + (n >= 2 ? -10 : 0);
      if (!rawKO) s -= 1;
      else if (ai.curHP() > (ai.maxHP() >> 2) && ai.hasItem('Salac Berry', 'Petaya Berry', 'Liechi Berry', 'Ganlon Berry', 'Apicot Berry', 'Lansat Berry', 'Starf Berry', 'Micle Berry', 'Custap Berry')) s += 2;
      else if (ai.curHP() < 2) s -= 1;
      else if (hasEffect(ai, 'FLAIL') || hasEffect(ai, 'ENDEAVOR')) s += 2;
      return {fixed: s, rand: n === 1 ? () => (rBelow(0.5) ? -10 : 0) : null, why: 'Endure'};
    }
    case 'MAGNET_RISE': {   // 0x815d1f2
      const groundHit = player.moves.some(x => x.category !== 'Status' && D.moveInfo(x.name) && D.moveInfo(x.name).type === 'Ground');
      // IsBattlerGrounded 0x0804f22c(AI): engine grounding incl. its own Magnet Rise / Telekinesis / Ingrain / Smack Down (harness R4444.1332)
      if (!engineGrounded(ai, f, state.aiVolatiles || []) || !groundHit || !aiFaster) return {fixed: 5, why: 'Magnet Rise (-1)'};
      return {fixed: 6, rand: () => (R(230) ? 2 : 0), why: 'Magnet Rise (+2 at 90%)'};
    }
    case 'DEFENSE_CURL':   // 0x815c9ec
      return {fixed: 6 + ((hasEffect(ai, 'ROLLOUT') && !(state.aiVolatiles || []).includes('defensecurl')) ? 1 : 0), why: 'Defense Curl'};
    case 'PERISH_SONG':   // 0x815c79a
      return {fixed: 6 + (playerTrapped(player, ai, f, state) ? 2 : 0), why: 'Perish Song'};
    case 'PSYCHO_SHIFT': {   // 0x815ce68: by the AI's own status: psn/tox -> IncreasePoisonScore, brn -> Burn, par -> Paralyze, slp -> Sleep
      const h = ai.hasStatus('psn', 'tox') ? poisonHelp(m, c) : ai.hasStatus('brn') ? burnHelp(m, c) : ai.hasStatus('par') ? paraScore(c, m.id, m).help : ai.hasStatus('slp') ? sleepHelp(m, c) : 0;
      return {fixed: 6 + h, why: `Psycho Shift (+${h})`};
    }
    case 'GRAVITY':   // 0x815d192: +1
      return {fixed: 7, why: 'Gravity +1'};
    case 'REFRESH':   // 0x815ce46: the AI's own (u8) status1 set -> +1 (CheckBadMove tests YOUR status)
      return {fixed: 6 + (ai.status ? 1 : 0), why: 'Refresh'};
    case 'SPEED_SWAP':   // 0x815d04e: AI raw speed < yours -> +3
      return {fixed: 6 + (ai.rawStats.spe < player.rawStats.spe ? 3 : 0), why: 'Speed Swap'};
    case 'POWER_SPLIT': case 'GUARD_SPLIT': {   // 0x815d0bc / 0x815d074: one stat below the average and the other not above it -> +1
      const [x, y] = eff === 'POWER_SPLIT' ? ['atk', 'spa'] : ['def', 'spd'];
      const a1 = ai.rawStats[x], a2 = ai.rawStats[y], m1 = (a1 + player.rawStats[x]) >> 1, m2 = (a2 + player.rawStats[y]) >> 1;
      return {fixed: 6 + ((a1 < m1 && a2 <= m2) || (a2 < m2 && a1 <= m1) ? 1 : 0), why: m.name};
    }
    case 'TICKLE': {   // 0x815ced4: !ShouldLowerAttack -2, your Atk < 0 -2, !ShouldLowerDefense -2, your Def < 0 -2 else 51/255 +1
      const sl = (st, extra) => !aiCanKO(c) && player.boosts[st] > -2 && !pAb(['Contrary', 'Clear Body', 'White Smoke', 'Full Metal Body', extra]);
      const s0 = 6 + (sl('atk', 'Hyper Cutter') && hasPhys ? 0 : -2) + (player.boosts.atk < 0 ? -2 : 0) +
        (sl('def', 'Big Pecks') && ai.moves.some(x => x.category === 'Physical') ? 0 : -2);
      return player.boosts.def < 0 ? {fixed: s0 - 2, why: 'Tickle'} : {fixed: s0, rand: () => (R(51) ? 1 : 0), why: 'Tickle'};
    }
    case 'HEAL_BELL': case 'WISH': {   // 0x815c0be: ShouldUseWishAromatherapy 0x08162860 -> +1
      const gate = (state.aiAlive || 2) > 1 || !(threat.best >= ai.curHP() || secondaryDamage(ai, c) >= ai.curHP());
      const party = [ai, ...(state.aiBench || []), ...(state.partner ? [state.partner] : [])].filter(p => p.curHP() > 0);   // R3-32 partner
      const snd = !!(((romMove(m.name) || {}).flags || 0) & MF.sound);
      // doubles Wish = ShouldRecover(50): its 128/255 / 192/255 rolls are drawn every decision (harness D54.0.1.0: +1 at 48%)
      if (gate && eff === 'WISH' && f.gameType === 'Doubles') return {fixed: 6, rand: roll => (shouldRecover(ai, player, f, state, 0.5, c, m.name, roll) ? 1 : 0), why: m.name + ' (doubles: ShouldRecover 50%)'};
      const ok = gate && (eff === 'HEAL_BELL' ? party.some(p => p.status && !(m.id === 'healbell' && p.hasAbility('Soundproof'))) :
        party.some(p => Math.floor(100 * p.curHP() / p.maxHP()) < 65));
      return {fixed: 6 + (ok ? 1 : 0), why: m.name};
    }
    case 'NIGHTMARE': {   // 0x815c3b4
      const ok = !player.hasAbility('Magic Guard') && !pv.includes('nightmare') && (player.hasStatus('slp') || player.hasAbility('Comatose'));
      return {fixed: 6 + (ok ? 1 + (playerTrapped(player, ai, f, state) ? 1 : 0) : 0), why: 'Nightmare'};
    }
  }
  return null;
}
// ROM ShouldSetRain/Sun/Hail/Sandstorm 0x081600f0/0x0816016c/0x0816004c/0x0815ffa8 (the AI's own benefit; AI_WeatherHasEffect = no
// Cloud Nine / Air Lock; Utility Umbrella blocks rain/sun). Sandstorm keeps the R&B bug: the AI's hold effect is passed as its
// ability, so sand abilities don't count (only Rock/Steel/Ground type, Safety Goggles, Shore Up, Weather Ball).
function shouldSetWeather(eff, ai, player, f) {
  if ((f && f.airLock) || ai.hasAbility('Cloud Nine', 'Air Lock') || player.hasAbility('Cloud Nine', 'Air Lock')) return false;
  // ShouldSetRain/Sun/Sandstorm/Hail 0x081600f0..: false while that weather is already up (gBattleWeather & 0xf / 0x1c0 / 0x30 / 0x600;
  // harness R5555.828 Rain Dance in rain)
  const w = (f && f.weather) || '';
  if ((eff === 'RAIN_DANCE' && /Rain/.test(w)) || (eff === 'SUNNY_DAY' && /Sun/.test(w)) || (eff === 'SANDSTORM' && w === 'Sand') || (eff === 'HAIL' && w === 'Hail')) return false;
  // HasMoveWithType counts STATUS moves too: Rain Dance (Water) and Sunny Day (Fire) satisfy their own check (harness-verified)
  const types = t => ai.moves.some(x => D.moveInfo(x.name) && D.moveInfo(x.name).type === t);
  if (eff === 'RAIN_DANCE') return !(ai.hasItem('Utility Umbrella') && holdOn(ai)) && (ai.hasAbility('Swift Swim', 'Forecast', 'Hydration', 'Rain Dish', 'Dry Skin') ||
    hasEffect(ai, 'THUNDER') || hasEffect(ai, 'HURRICANE') || hasEffect(ai, 'WEATHER_BALL') || types('Water'));
  if (eff === 'SUNNY_DAY') return !(ai.hasItem('Utility Umbrella') && holdOn(ai)) && (ai.hasAbility('Chlorophyll', 'Flower Gift', 'Forecast', 'Leaf Guard', 'Solar Power', 'Harvest') ||
    ['SOLAR_BEAM', 'MORNING_SUN', 'SYNTHESIS', 'MOONLIGHT', 'WEATHER_BALL', 'GROWTH'].some(e => hasEffect(ai, e)) || types('Fire'));
  if (eff === 'HAIL') return ai.hasAbility('Ice Body', 'Snow Cloak', 'Forecast', 'Slush Rush', 'Magic Guard', 'Overcoat') || (ai.hasItem('Safety Goggles') && holdOn(ai)) ||
    ai.hasType('Ice') || ai.moves.some(x => toID(x.name) === 'blizzard') || hasEffect(ai, 'AURORA_VEIL') || hasEffect(ai, 'WEATHER_BALL');
  if (eff === 'SANDSTORM') return (ai.hasItem('Safety Goggles') && holdOn(ai)) || ai.hasType('Rock') || ai.hasType('Steel') || ai.hasType('Ground') ||
    hasEffect(ai, 'SHORE_UP') || hasEffect(ai, 'WEATHER_BALL');
  return false;
}
// ROM IncreaseParalyzeScore 0x08163210 (+ AI_CanParalyze gate). ok:false = target can't be paralysed (status moves: -20 elsewhere).
// helper(): 0 if the AI shows a max-roll KO on you (CanAIFaintTarget); else +2 if ((u8)yourSpeed >= (u8)aiSpeed && ((u8)yourSpeed>>2) <
// (u8)aiSpeed) [GetBattlerTotalSpeedStat, u8-TRUNCATED, tie = you 'faster'] || AI has a Hex / FLINCH_HIT move || you are confused /
// infatuated; else +1. Caller adds the 50% (128/255) -1.
function paraScore(c, id, m) {
  const {ai, player, f, state} = c;
  m = m || {name: id, id, info: D.moveInfo(id)};
  if (!aiCanParalyze(m, c)) return {ok: false, why: "AI_CanParalyze false", help: 0, base: 6};
  const a = speedOf(ai, f) & 0xff, d = speedOf(player, f) & 0xff;
  const pv = state.playerVolatiles || [];
  const two = (d >= a && (d >> 2) < a) || hasEffect(ai, 'HEX') || hasEffect(ai, 'FLINCH_HIT') || pv.includes('confusion') || pv.includes('attract');
  const help = aiCanKO(c) ? 0 : two ? 2 : 1;
  return {ok: true, help, base: 6 + help};
}
// IncreaseSleepScore 0x081632e8 / IncreasePoisonScore 0x0816308c / IncreaseBurnScore 0x08163168 helper values (gated by !CanAIFaintTarget)
function sleepHelp(m, c) {
  const {ai, player, f, state} = c;
  if (aiCanKO(c) || !aiCanSleepP(player, f, f.player || {}, c.targetPartner, pvOf(c)) || subBlocks(c, m) || pStatusT(c)) return 0;
  return 1 + (ai.moves.some(x => ['DREAM_EATER', 'NIGHTMARE'].includes(romEffect(x.name))) && !player.moves.some(x => ['SNORE', 'SLEEP_TALK'].includes(romEffect(x.name))) ? 1 : 0) +
    ((ai.moves.some(x => toID(x.name) === 'hex') || (f.gameType === 'Doubles' && state.dbl && state.dbl.partnerHex)) ? 1 : 0);
}
function poisonHelp(m, c) {
  const {ai, player} = c;
  const ok = !aiCanKO(c) && aiCanPoison(m, c) && Math.floor(100 * player.curHP() / player.maxHP()) > 20 && player.moves.some(x => x.category !== 'Status');
  return ok && (ai.moves.some(x => ['VENOSHOCK', 'HEX', 'VENOM_DRENCH'].includes(romEffect(x.name))) || ai.hasAbility('Merciless')) ? 2 : 0;
}
function burnHelp(m, c) {
  const {ai, f, state, hasPhys} = c;
  const hexW = ai.moves.some(x => toID(x.name) === 'hex') || !!(f.gameType === 'Doubles' && state.dbl && state.dbl.partnerHex);
  return !aiCanKO(c) && aiCanBurn(m, c) ? (hasPhys ? 1 : 0) + (hexW ? 1 : 0) : 0;
}
// ROM CanAIFaintTarget(ai, you, 0) 0x0815f4ac: any AI damaging move's MAX roll >= your current HP (used by ShouldLower*, Increase*Score)
function aiCanKO(c) {
  // CanAIFaintTarget 0x0815f4ac: the AI's usable moves (CheckMoveLimitations), AI_CalcDamage max roll (phantom views included; min 1)
  // (c.sampleCrit: a guaranteed-crit view gives a random crit roll instead of the max, w3 cluster E)
  if (c._aiCanKO === undefined) c._aiCanKO = (c.mvs || []).some(m => { const d = m.phantom || m.dmg; return d && (m.rm || {}).power !== 0 && !moveUnusable(m, c) && (c.sampleCrit && d.crit ? rPickTest(d.rolls, 16, v => Math.max(1, v) >= c.player.curHP()) : Math.max(1, d.max) >= c.player.curHP()); });
  return c._aiCanKO;
}

// ROM AI_WhoStrikesFirst 0x0815f35c (ai, you, aiMove) -> probability it returns AI_IS_FASTER. It compares the AI move's priority
// with the priorities of your REVEALED moves (battleHistory usedMoves: state.playerRevealed, else your last move) and only falls
// back to GetWhoStrikesFirst (c.wsf) when the counts tie.
function aiWhoStrikesFirstP(ai, player, aiMoveName, c) {
  const pr = (mon, n) => ((fieldInfo(D.moveInfo(n), mon, c.f) || {}).priority || 0);
  const aPr = pr(ai, aiMoveName);
  const st = c.state || {};
  const revealed = (st.playerRevealed || (st.playerLastMove ? [st.playerLastMove] : [])).slice(0, 4);
  let fc = 0, sc = 0, last = 0;
  for (const n of revealed) { const p = pr(player, n); last = p; if (p < aPr) fc++; else if (p > aPr) sc++; }
  if (sc < fc) return 1;
  if (sc <= fc && last < aPr) return 1;
  if (sc <= fc) return c.wsf.p0;
  return 0;
}
// ROM ShouldRecover 0x08162288 (R&B rewrite):
//   toxic -> no; net = healPct*maxHP/100 - (your max roll, real moveset); Heal Block -> net 0; net <= 0 -> no;
//   AI_WhoStrikesFirst(ai, you, Scratch) == FASTER && ( (you KO it [0x0815f410: raw max roll, no Sash/Sturdy exemption] &&
//        !CanTargetFaintAiWithMod) || (no KO && ((hp% < 66 && 128/255) || hp% < 40)) )
//   || AI_WhoStrikesFirst(ai, you, move) == SLOWER && ((hp% < 70 && 192/255) || hp% < 50)
// CanTargetFaintAiWithMod 0x0815f7d0 keeps the 1.3 index bug: for each of YOUR revealed-move slots i (usedMoves), it tests the
// AI's OWN random-roll damage of ITS move slot i against ITS hp+net (capped at max): true -> no recovery (same roll as 'highest').
function shouldRecover(ai, player, f, state, pct, c, moveName, roll) {
  const {threat} = c;
  if (ai.hasStatus('tox')) return false;
  const heal = Math.floor(Math.round(pct * 100) * ai.maxHP() / 100);
  let net = heal - threat.best;
  if ((state.aiVolatiles || []).includes('healblock')) net = 0;
  if (net <= 0) return false;
  const hpPct = Math.floor(100 * ai.curHP() / ai.maxHP());
  // R3-51: ShouldRecover 0x08162288 calls CanTargetFaintAi TWICE: (KO1 && !WithMod) || (!KO2 && hp rule); with a guaranteed crit in your
  // moves each call draws its own crit roll (X32.effz.3836: ROM probe of CanTargetFaintAi 0x0815f410 = KO in ~10% of calls; Strength Sap
  // -1 when KO1 fails and KO2 succeeds, ROM 9/200)
  const smp = () => (c.sampleCrit && c.threat0 ? c.threat0.sample() : threat).best >= ai.curHP();
  const ko1 = smp();
  if (chance(aiWhoStrikesFirstP(ai, player, 'Scratch', c))) {
    let first = false;
    if (ko1) {
      const hpCheck = Math.min(ai.maxHP(), ai.curHP() + net);
      const k = Math.min(4, (state.playerRevealed || (state.playerLastMove ? [state.playerLastMove] : [])).length);
      const withMod = (c.mvs || []).slice(0, k).some((m, i) => m.dmg && (roll ? rollGE(roll, i, hpCheck) : rPickTest(m.dmg.rolls, 16, v => v >= hpCheck)));   // same per-turn roll as 'highest'
      first = !withMod;
    }
    if (first) return true;
    const ko2 = c.sampleCrit && c.threat0 ? smp() : ko1;
    if (!ko2 && ((hpPct < 66 && rBelow(128 / 255)) || hpPct < 40)) return true;
  }
  if (chance(1 - aiWhoStrikesFirstP(ai, player, moveName, c)) && ((hpPct < 70 && rBelow(192 / 255)) || hpPct < 50)) return true;
  return false;
}

// ---------------- AI move scoring (doubles) ----------------
// ai: acting AI mon; partner: its ally (or null); targets: [yourSlot1, yourSlot2] (null if empty).
// Rules (see docs/doubles_sim.md for sources):
//  - every move is scored against every live target with the singles rules vs THAT target (AI doc intro);
//  - selection is TWO-STAGE like pokeemerald(-expansion) ChooseMoveOrAction_Doubles: for each target the best move
//    (ties random), then a random target among those whose best score is highest. RNB_DOUBLES_PAIRWISE=1 = old model
//    (uniform over all tied (move,target) pairs);
//  - doubles modifiers: EQ/Magnitude partner rule (+2 / -10 / -3; a dead partner's TYPING still counts, items/abilities don't),
//    Icy Wind/Electroweb +1, spread Atk/SpA-drop +1, no first-turn Protect -1, Helping Hand/Follow Me never if the partner uses
//    the same or a status move, Tailwind/Trick Room vs any of your mons, Hex on the partner (WoW/sleep), Fling speed berry to
//    partner +9/+12, Shadow Sneak/Aqua Jet/Ice Shard into a Weakness-Policy partner +12;
//  - spread damage 0.75x only while the move has >= 2 live targets; Friend Guard of either side's partner is seen.
// state.dbl (optional; the doubles sim fills it): {partnerMove, partnerMoveIsThisTurn, partnerDead: {types}, stress}
// Returns {probs, detail, notes, pick: {move, target: 0|1|'ally'|null, key}} (pick = the last trial's sample; use trials=1 to sample).
const SELF_TARGETS = ['self', 'allySide', 'all', 'adjacentAlly', 'adjacentAllyOrSelf', 'allies', 'foeSide', 'allyTeam'];
function scoreMovesDoubles(ai, partner, targets, state = {}) {
  if (state.exact && !state.exactPass) return mergeExact(() => scoreMovesDoubles(ai, partner, targets, Object.assign({}, state, {exactPass: true})));   // see scoreMoves
  fixMoveCats(ai); fixMoveCats(partner); (targets || []).forEach(fixMoveCats); (state.aiBench || []).forEach(fixMoveCats);
  ai = withCritVolatiles(ai, state.aiVolatiles);
  if (state.aiStockpile) { const m0 = ai.meta; ai = M.withState(ai); ai.meta = Object.assign({}, m0, {stockpile: state.aiStockpile}); }   // R3-30
  { const fM = state.f || {}, all = [ai, partner, ...(targets || [])]; ai = withForecast(ai, fM, all); partner = withForecast(partner, fM, all); targets = (targets || []).map(t => withForecast(t, fM, all)); }
  { const fM = state.f || {}; ai = markItemOff(ai, state.aiVolatiles, fM); partner = markItemOff(partner, null, fM);
    targets = (targets || []).map((t, i) => markItemOff(t, ((state.perTarget || [])[i] || {}).playerVolatiles || state.playerVolatiles, fM)); }
  const notes = new Set();
  const trials = state.trials || 20000;
  const dIn = state.dbl || {};
  const partnerAlive = !!(partner && partner.curHP() > 0);
  const live = targets.map(t => !!(t && t.curHP() > 0));
  const nPlayer = live.filter(Boolean).length;
  // battler ids for the ROM spread-count formula: AI slot 0 = 1, AI slot 1 = 3 (dIn.aiSlot; default 1 when the partner's move is
  // this turn's choice, i.e. we decide second, else 0); your slots 0/1 = battlers 0/2
  const aiSlot = dIn.aiSlot !== undefined ? dIn.aiSlot : (dIn.partnerMoveIsThisTurn ? 1 : 0);
  // dIn.battlers = {me, partner, targets: [b, b]} overrides (the tag-battle NPC partner on YOUR side: me 2, partner 0, targets 1/3)
  const bt = dIn.battlers || {me: aiSlot ? 3 : 1, partner: aiSlot ? 1 : 3, targets: [0, 2]};
  const alive = {[bt.me]: true, [bt.partner]: partnerAlive, [bt.targets[0]]: live[0], [bt.targets[1]]: live[1]};
  ai = M.withState(ai); ai.meta = Object.assign({}, ai.meta, {battler: bt.me});
  targets = targets.map((t, i) => { if (!t) return t; const q = M.withState(t); q.meta = Object.assign({}, t.meta, {battler: bt.targets[i]}); return q; });
  // Plus / Minus with a Plus / Minus partner: x1.5 SpA in the AI view (the calc's abilityOn toggle; w3 doubles cluster)
  if (partnerAlive && ai.hasAbility('Plus', 'Minus') && partner.hasAbility('Plus', 'Minus')) { const m0 = ai.meta; ai = M.withState(ai); ai.meta = m0; ai.abilityOn = true; }
  // R3-45 Round: x2 BP when the partner's chosen move this turn is Round (CalcMoveBasePower EFFECT_ROUND; X32.abil.808)
  if (partnerAlive && dIn.partnerMove && toID(dIn.partnerMove) === 'round' && (dIn.partnerChosen !== undefined ? dIn.partnerChosen : dIn.partnerMoveIsThisTurn)) { ai = M.withState(ai); ai.meta = Object.assign({}, ai.meta, {partnerRound: true}); }
  const f0 = Object.assign({}, state.f || {}, {gameType: 'Doubles', spread: {ai: 1 + (partnerAlive ? 1 : 0), player: nPlayer, alive}});
  // a partner's Battery / Power Spot boost the AI's moves (attacker-side field flags of the calc)
  if (partnerAlive && partner.hasAbility('Battery', 'Power Spot')) f0.ai = Object.assign({}, f0.ai || {}, partner.hasAbility('Battery') ? {battery: true} : {powerSpot: true});
  // R3-19: Cloud Nine / Air Lock anywhere on the field (IsAbilityOnField: any live battler, e.g. your OTHER mon) cancels the weather rules
  // (X31.effz.119: Lickitung's Cloud Nine, Fishious Rend into Kyogre in harsh sunshine not penalised)
  f0.airLock = [ai, partnerAlive ? partner : null, ...targets.filter((t, i) => live[i])].some(p => p && p.curHP() > 0 && p.hasAbility('Cloud Nine', 'Air Lock'));
  // R3-44: Neutralizing Gas on ANY live battler suppresses every non-banned ability in the damage calcs (X32.effz.280: your Weezing NG kills the AI's Minus x1.5)
  f0.neutralizingGas = [ai, partnerAlive ? partner : null, ...targets.filter((t, i) => live[i])].some(p => p && p.curHP() > 0 && p.hasAbility('Neutralizing Gas'));
  f0.anyTargetUngrounded = targets.some((t, i) => live[i] && !isGrounded(t, f0));   // Expanding Force/Terrain Pulse AI-view bug
  const aiSpe = speedOf(ai, f0);
  const anySlower = [ai, partnerAlive ? partner : null].filter(Boolean).some(a => targets.some((t, i) => live[i] && speedOf(a, f0) < speedOf(t, f0)));
  const dbl = Object.assign({}, dIn, {partnerAlive, anySlower,
    partnerHex: partnerAlive && partner.moves.some(x => toID(x.name) === 'hex')});
  const stress = !!(dIn.stress || process.env.RNB_DOUBLES_STRESS);
  const pairwise = !!(dIn.pairwise || process.env.RNB_DOUBLES_PAIRWISE);
  const carry0 = {residue: true, residueVal: 0}; let carry = carry0;   // R3-38
  const perTarget = targets.map((tgt, ti) => {
    if (!live[ti]) return null;
    const other = targets.find((t, j) => j !== ti && live[j]) || null;
    const f = Object.assign({}, f0, {
      // R3-62 (v3c C9306.defog.169: your Cherrim's Flower Gift raises its partner Urshifu's SpD in sun, ROM Dragon Breath 28-34): partner Flower Gift
      player: Object.assign({}, f0.player || {}, {friendGuard: !!(other && other.hasAbility('Friend Guard')), flowerGift: !!(other && other.hasAbility('Flower Gift'))}),
      ai: Object.assign({}, f0.ai || {}, {friendGuard: partnerAlive && partner.hasAbility('Friend Guard'), flowerGift: !!(partnerAlive && partner.hasAbility('Flower Gift'))})});
    const aiFaster = aiIsFaster(ai, tgt, f, notes);
    const wsf = aiStrikesFirst(ai, tgt, f, notes);
    const stT = Object.assign({}, state, (state.perTarget || [])[ti] || {}, {partner, dbl,
      playerBenchAlive: state.playerBenchAlive !== undefined ? state.playerBenchAlive : Math.max(0, (state.playerAlive || nPlayer) - nPlayer),
      aiBenchAlive: state.aiBenchAlive !== undefined ? state.aiBenchAlive : Math.max(0, (state.aiAlive || 1 + (partnerAlive ? 1 : 0)) - 1 - (partnerAlive ? 1 : 0))});   // per-target: playerVolatiles, playerLastMove, playerLockedMove
    // your Plus / Minus with a live Plus / Minus partner: same CalcAttackStat x1.5 in your damage to the AI
    // R3-16: your Focus Energy / Laser Focus (per target) feed your crit stage in the doubles threat too (X31.effz.1127 / .368: a Laser-Focused
    // target's guaranteed crit KOs the AI -> Focus Energy / Work Up KO rule -20 on that target only)
    const tgtV = withCritVolatiles(tgt, stT.playerVolatiles);
    const tgtAtk = other && tgtV.hasAbility('Plus', 'Minus') && other.hasAbility('Plus', 'Minus') ? (() => { const m0 = tgtV.meta; const q = M.withState(tgtV); q.meta = m0; q.abilityOn = true; return q; })() : tgtV;
    const threat = playerThreat(tgtAtk, ai, f, stT);
    const mvs = ai.moves.map(m => aiMoveEntry(ai, tgt, m.name, f, stT, notes));
    const ctx = {ai, player: tgt, f, state: stT, aiFaster, wsf, threat,
      aiHPpct: 100 * ai.curHP() / ai.maxHP(), pHPpct: 100 * tgt.curHP() / tgt.maxHP(), incap: isIncapacitated(tgt, stT),
      hasPhys: tgt.moves.some(m => m.category === 'Physical'), hasSpec: tgt.moves.some(m => m.category === 'Special'), notes, mvs,
      partner: partnerAlive ? partner : null, targetPartner: targets.find((t, j) => j !== ti && live[j]) || null,
      foes: targets.map((t, j) => ({p: t, live: !!live[j], vols: (((state.perTarget || [])[j] || {}).playerVolatiles) || state.playerVolatiles || []}))};   // R3-13: both of your battlers (PERISH_SONG doubles)
    // R3-38 carry: AI slot 1 (battler 1): defs 0, 2, 3 -> target 0 starts x0, target 2 starts from target 0's last slot; AI slot 3: the partner
    // (battler 1) ran first (its last calc was into battler 3 = this AI), then defs 0, 1 (ally), 2 (X32.effz.5540/390/4731 Wring Out)
    let init = null;
    if (aiSlot === 1) {
      if (ti === 0) init = partnerAlive ? lastSlotEff(partner, ai, f, state.aiVolatiles || []) : null;
      else init = (partnerAlive ? lastSlotEff(ai, partner, f, []) : null) || carry;
    } else if (ti === 1) init = carry;
    carry = slotEffects(mvs, ctx, mvs.map(m => !!moveUnusable(m, ctx)), init || carry0);
    const st = mvs.map(m => staticScore(m, ctx));
    // partner-related Earthquake/Magnitude modifier (AI doc "Magnitude, Earthquake")
    mvs.forEach((m, i) => {
      if (m.id !== 'earthquake' && m.id !== 'magnitude') return;
      let mod = 0, why = '';
      if (partnerAlive) {
        // R3-48: engine grounding with the partner's volatiles (state.aiPartnerVolatiles: Magnet Rise / Telekinesis unground, Smack Down /
        // Ingrain ground; e2e dbl_120067)
        const hitsPartner = engineGrounded(partner, f, state.aiPartnerVolatiles || []) && !partner.hasItem('Air Balloon');
        if (!hitsPartner) mod = 2;
        else mod = ['Fire', 'Poison', 'Electric', 'Rock'].some(t => partner.hasType(t)) ? -10 : -3;
        why = `EQ partner mod ${mod}`;
      } else if (dIn.partnerDead && dIn.partnerDead.types) {
        // bug list: the AI does not notice its partner fainted; it sees the last partner's TYPING only (no items/abilities):
        // Flying -> no effect (immune, check skipped); otherwise grounded: -10 Fire/Poison/Electric/Rock, else -3.
        const ty = dIn.partnerDead.types;
        mod = ty.includes('Flying') ? 0 : ty.some(t => ['Fire', 'Poison', 'Electric', 'Rock'].includes(t)) ? -10 : -3;
        why = `EQ DEAD-partner bug mod ${mod} (${ty.join('/')})`;
        notes.add('Bug: AI does not notice its partner fainted -- EQ is still scored against the dead partner\'s typing.');
      }
      // ROM AI_DoubleBattle 0x0815a124 C: +2 also when the partner is grounded but strictly faster and its move ungrounds it (Magnet Rise)
      if (partnerAlive && mod !== 2 && dbl.partnerMove && romEffect(dbl.partnerMove) === 'MAGNET_RISE' && speedOf(partner, f) > speedOf(ai, f)) { mod = 2; why = 'EQ: partner Magnet Rises first +2'; }
      if (!why) return;
      st[i].dbl = (st[i].dbl || 0) + mod;
      st[i].why = (st[i].why || '') + why + '; ';
    });
    // other ROM AI_DoubleBattle modifiers (cmp_doubles M4/M5/M7-M10), applied against every target
    mvs.forEach((m, i) => {
      const e = romEffect(m.name), pmE = dbl.partnerMove ? romEffect(dbl.partnerMove) : null;
      let mod = 0, why = '';
      if (pmE === 'HELPING_HAND' && m.info && m.info.category === 'Status') { mod -= 6; why += 'partner Helping Hand: status move -6; '; }
      if (e === 'HELPING_HAND' && partnerAlive && dbl.partnerMove && !partner.moves.some(x => x.category !== 'Status')) { mod -= 20; why += 'Helping Hand: partner has no damaging move -20; '; }
      // R2-V47: AI_DoubleBattle 0x0815a124: partner's move always-crit (EFFECT_ALWAYS_CRIT: Storm Throw / Frost Breath / Wicked Blow /
      // Surging Strikes) && the AI has Anger Point && the partner strictly faster (RNB_IsTargetFasterRaw(AI, partner) == 1): an Attack-boost
      // move (IsAttackBoostMoveEffect 0x08160c94: Attack up 1/2, Growth, Belly Drum, Bulk Up, Dragon Dance, Hone Claws, Coil, Work Up) -3;
      // a damaging move with target BOTH / FOES_AND_ALLY (0x28) +3
      if (pmE === 'ALWAYS_CRIT' && ai.hasAbility('Anger Point') && partner && !aiIsFaster(ai, partner, f)) {
        if (['ATTACK_UP', 'ATTACK_UP_2', 'GROWTH', 'BELLY_DRUM', 'BULK_UP', 'DRAGON_DANCE', 'ATTACK_ACCURACY_UP', 'COIL', 'ATTACK_SPATK_UP'].includes(e)) { mod -= 3; why += 'Anger Point: partner crits us first, Atk boost -3; '; }
        if (m.info && m.info.category !== 'Status' && ((romMove(m.name) || {}).target & 0x28)) { mod += 3; why += 'Anger Point: spread move +3; '; }
      }
      if (e === 'PSYCH_UP' && partnerAlive) {
        const pb = partner.boosts, mb = ai.boosts;
        if (pb.atk > mb.atk && pb.atk > 0) { mod += 8; why += 'Psych Up partner Atk +8; '; }
        else if (pb.spa > mb.spa && pb.spa > 0) { mod += 8; why += 'Psych Up partner SpA +8; '; }
        else if (pb.spe > mb.spe && pb.spa > 0) { mod += 6; why += 'Psych Up partner Spe (+SpA bug) +6; '; }
      }
      if (e === 'PROTECT' && partnerAlive && partner.hasAbility('Huge Power') && ai.hasAbility('Receiver')) { mod += 8; why += 'Receiver + Huge Power partner +8; '; }
      // R3-25 AI_DoubleBattle 0x0815a260 / 0x0815a37e / 0x0815a390 (worker C, cov_C6): IsTrappingMoveEffect 0x08160bb4 = MEAN_LOOK, TRAP,
      // HIT_PREVENT_ESCAPE, FAIRY_LOCK
      const TRAPE = ['MEAN_LOOK', 'TRAP', 'HIT_PREVENT_ESCAPE', 'FAIRY_LOCK'];
      const tv = stT.playerVolatiles || [];
      if (pmE === 'PERISH_SONG' && !tv.some(v => ['trapped', 'partiallytrapped', 'wrapped'].includes(v)) && TRAPE.includes(e)) { mod += 1; why += 'partner Perish Song: trap the target +1; '; }
      if (e === 'PERISH_SONG' && dbl.partnerMove && partner && partner.moves.some(x => TRAPE.includes(romEffect(x.name)))) { mod += 1; why += 'Perish Song: partner can trap +1; '; }
      if (e === 'MAGNET_RISE' && partner && engineGrounded(ai, f, state.aiVolatiles || []) && partner.moves.some(x => ['earthquake', 'magnitude'].includes(toID(x.name))) &&
          effectiveness(D.moveInfo('Earthquake'), ai) !== 0) { mod += 2; why += 'Magnet Rise: partner has EQ/Magnitude +2; '; }
      if (e === 'MAT_BLOCK') { const all = targets.filter((t, j) => live[j]).every(t => speedOf(ai, f) > speedOf(t, f)); mod += all ? 2 : -2; why += `Mat Block ${all ? '+2' : '-2'}; `; }
      if (partnerAlive && ['RAIN_DANCE', 'SUNNY_DAY', 'SANDSTORM'].includes(e) && shouldSetWeather(e, partner, tgt, f)) { mod += 1; why += 'weather helps partner +1; '; }
      if (partnerAlive && e === 'HAIL' && shouldSetWeather(e, partner, tgt, f)) { mod += 2; why += 'hail helps partner +2; '; }
      // 0x0815a124 C: Skill Swap into a foe: our Truant +5; else our ability rating >= 0 or theirs >= 10 -> +2
      if (e === 'SKILL_SWAP') { const v = ai.hasAbility('Truant') ? 5 : (!RATING_NEG.has(ai.ability) || RATING_TOP.has(tgt.ability)) ? 2 : 0; if (v) { mod += v; why += `Skill Swap +${v}; `; } }
      if (!why) return;
      st[i].dbl = (st[i].dbl || 0) + mod;
      st[i].why = (st[i].why || '') + why;
    });
    const critRandom = threat.random || mvs.some(m => m.dmg && m.dmg.crit && m.dmg.rolls[0] !== m.dmg.rolls[15]);
    // GetMoveDamageResult U-turn rule in doubles: this target's raw Speed <= the AI's and the switch picker (opponent = the pos^1 foe, no
    // fallback) finds no switch-in; needs the bench (state.aiBench)
    const raw = p => (p.rawStats && p.rawStats.spe) || p.stats.spe;
    const opp1 = targets[aiSlot === 1 ? 1 : 0];
    const pivotT = mvs.some(m => (m.rm && m.rm.effect === 'HIT_ESCAPE') || ['uturn', 'voltswitch', 'flipturn'].includes(m.id));   // exact mode: the scan only matters to these
    const escapeBlocked = !(state.exact && !pivotT) && Array.isArray(state.aiBench) && raw(tgt) <= raw(ai) &&
      noSwitchIn(hardSwitchTarget(state.aiBench, opp1 && opp1.curHP() > 0 ? opp1 : null, f, {movedFirst: ai.meta && ai.meta.movedFirst, sameMoveTurns: ai.meta ? ai.meta.sameMoveTurns : undefined,
        playerVolatiles: ((state.perTarget || [])[aiSlot === 1 ? 1 : 0] || {}).playerVolatiles || state.playerVolatiles || [], exact: !!state.exact}), state.exact);   // R3-24: the picker's opponent's volatiles
    return {tgt, ti, mvs, st, aiFaster, f, ctx, pre: pipelinePrep(mvs, st, ctx, escapeBlocked), critRandom, escapeBlocked};
  });
  // partner-targeted special AI (AI doc: Fling speed berry +9/+12; Shadow Sneak/Aqua Jet/Ice Shard into a WP partner +12)
  const allyCands = [];
  // ROM: a partner whose move (dbl.partnerMove) is a Protect-effect move gets the -30 ally penalty for everything (cmp_doubles M11)
  const partnerProtecting = !!(dbl.partnerMove && romEffect(dbl.partnerMove) === 'PROTECT');
  if (partnerAlive && !partnerProtecting) {
    const fA = Object.assign({}, f0);
    ai.moves.forEach(m => {
      const id = toID(m.name);
      if (id === 'fling') {
        // ROM AI_DoubleBattle D (cmp_doubles M3): Fling at a live, non-protecting ally is ALWAYS +9 (any item or none);
        // +12 if the AI holds a Speed-up berry (Salac) && (partner Weakness Policy || Fling is super effective on it)
        const salac = /Salac/.test(ai.item || '');
        const se = effectiveness(D.moveInfo('Fling'), partner) > 1;
        allyCands.push({name: m.name, sc: salac && (partner.hasItem('Weakness Policy') || se) ? 12 : 9, why: salac ? 'Fling speed berry -> partner' : 'Fling -> partner (+9 whatever the item: ROM)'});
        if (!ai.item) notes.add('Fling: the AI keeps Flinging at its partner with no item (ROM +9 for any Fling at a live ally; it fails).');
      }
      if (['shadowsneak', 'aquajet', 'iceshard'].includes(id) && partner.hasItem('Weakness Policy') && effectiveness(D.moveInfo(m.name), partner) > 1)
        allyCands.push({name: m.name, sc: 12, why: 'priority SE hit into Weakness-Policy partner'});
      // ROM cmp_doubles M12: +9 at a partner with one of these abilities when the AI has none of them; -20 (never) otherwise
      if (id === 'roleplay') { const copy = ['Huge Power', 'Pure Power', 'Protean', 'Tough Claws'];
        if (partner.hasAbility(...copy) && !ai.hasAbility(...copy)) allyCands.push({name: m.name, sc: 9, why: `Role Play -> partner's ${partner.ability}`}); }
      if (id === 'psychup') {
        // ROM cmp_doubles M7 + l.26: the ally target gets only AI_DoubleBattle (no BadMove/Viability): 100 + 8 (partner Atk or SpA stage
        // above ours and > 0) or + 6 (Spe branch, SpA-read bug). Foe targets get the same +8 on top of their -14 (see scoreMove) = 94.
        const pb = partner.boosts, mb = ai.boosts;
        const sc = (pb.atk > mb.atk && pb.atk > 0) || (pb.spa > mb.spa && pb.spa > 0) ? 8 : (pb.spe > mb.spe && pb.spa > 0) ? 6 : null;
        if (sc !== null) allyCands.push({name: m.name, sc, why: 'Psych Up -> boosted partner (copies its stages)'});
      }
    });
  }
  const counts = {};
  let pick = null;
  const dmgFrac = (pt, i, roll) => (pt.mvs[i].dmg ? roll[i] / Math.max(1, pt.tgt.curHP()) : 0);
  // one ROM decision: {key, pick}, or null when nothing can be picked (no live target and no ally move)
  // one target's part of a decision: its pipeline and its best move -> its pool entries (frac: damage % for the STRESS tie-break only)
  const targetPart = pt => {
    const {mvs} = pt;
    let st = pt.st, cx = pt.ctx, pr = pt.pre;
    if (pt.critRandom) {   // guaranteed crits: random max-roll KO checks (see scoreMoves); the AI_DoubleBattle mods are kept
      cx = Object.assign({}, pt.ctx, {threat: pt.ctx.threat.sample(), threat0: pt.ctx.threat, sampleCrit: true, _aiCanKO: undefined});
      st = mvs.map((m, i) => Object.assign(staticScore(m, cx), pt.st[i].dbl ? {dbl: pt.st[i].dbl} : {}));
      pr = pipelinePrep(mvs, st, cx, pt.escapeBlocked);
    }
    const {scores: scs, roll} = pipelineTrial(mvs, st, cx, pr);
    const mx = Math.max(...scs);
    let tied = scs.map((v, i) => i).filter(i => scs[i] === mx);
    if (stress) { const bd = Math.max(...tied.map(i => dmgFrac(pt, i, roll))); tied = tied.filter(i => dmgFrac(pt, i, roll) === bd); }
    const bi = tied[rIndex(tied.length)];
    return {pb: {ti: pt.ti, i: bi, sc: mx, frac: stress ? dmgFrac(pt, bi, roll) : 0, pt}, al: scs.map((v, i) => ({ti: pt.ti, i, sc: v, frac: stress ? dmgFrac(pt, i, roll) : 0, pt}))};
  };
  // exact mode: a target's outcomes with their probabilities (its own explorer, once per scoring); the decision draws one per target
  const TPD = new WeakMap(), targetDist = pt => {
    let d = TPD.get(pt); if (d) return d; const m = new Map();
    EX.explore(RNG, () => targetPart(pt), (r, w) => { const k = r.pb.i + '|' + r.al.map(x => x.sc + (stress ? '/' + x.frac : '')).join(); const o = m.get(k); if (o) o.w += w; else m.set(k, {v: r, w}); });
    d = [...m.values()]; TPD.set(pt, d); return d;
  };
  const trial = () => {
    const perBest = [];   // two-stage: best move per target
    const all = [];
    for (const pt of perTarget) {
      if (!pt) continue;
      const o = exactDraws() ? rDist(targetDist(pt)) : targetPart(pt);
      perBest.push(o.pb); for (const x of o.al) all.push(x);
    }
    // ally target: only if its best score beats the foes' (and >= 0: expansion drops ally targets under the default score)
    for (const a of allyCands) { perBest.push({ti: 'ally', name: a.name, sc: a.sc, frac: 0}); all.push({ti: 'ally', name: a.name, sc: a.sc, frac: 0}); }
    const pool = pairwise ? all : perBest;
    if (!pool.length) return null;
    const mx = Math.max(...pool.map(c => c.sc));
    let best = pool.filter(c => c.sc === mx);
    if (stress) { const bd = Math.max(...best.map(c => c.frac)); best = best.filter(c => c.frac === bd); }
    const c = best[rIndex(best.length)];
    const mname = c.ti === 'ally' ? c.name : c.pt.mvs[c.i].label;
    const info = D.moveInfo(mname);
    const untargeted = c.ti !== 'ally' && info && (SELF_TARGETS.includes(info.target) || info.isSpread);
    const tname = c.ti === 'ally' ? 'ally' : (c.pt.tgt.meta && c.pt.tgt.meta.handle) || c.pt.tgt.name;
    const key = untargeted ? mname : `${mname} -> ${tname}`;
    return {key, pick: {move: mname, target: untargeted ? null : c.ti, key, score: mx}};
  };
  const picks = state.exact ? new Map() : null;
  if (state.exact) EX.explore(RNG, trial, (r, w) => { if (!r) return; counts[r.key] = (counts[r.key] || 0) + w; if (!picks.has(r.key)) picks.set(r.key, r.pick); });
  else for (let t = 0; t < trials; t++) {
    const r = trial();
    if (!r) break;
    counts[r.key] = (counts[r.key] || 0) + 1;
    pick = r.pick;
  }
  perTarget.forEach(pt => pt && pt.st.forEach(s => s.note && notes.add(s.note)));
  notes.add(`Doubles selection: ${pairwise ? 'PAIRWISE (uniform over tied move+target pairs)' : 'two-stage (best move per target, then random among the best targets)'}${stress ? ' + STRESS tie-break (most damaging % of current HP)' : ''}. A kill it sees beats everything else; both AI mons double into a target they both see a kill on.`);
  const probs = Object.fromEntries(Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, state.exact ? v : v / trials]));
  const detail = perTarget.filter(Boolean).map(pt => ({target: pt.tgt.meta.handle || pt.tgt.name, aiFaster: pt.aiFaster, speed: aiSpe,
    moves: pt.mvs.map((m, i) => ({move: m.label, dmg: m.dmg ? `${m.dmg.minPct.toFixed(1)}-${m.dmg.maxPct.toFixed(1)}% (${m.dmg.min}-${m.dmg.max})` : '-',
      kill: m.dmg ? m.dmg.rolls.filter(v => kills(v, m.dmg, pt.tgt)).length + '/16' : '-', why: pt.st[i].why || ''}))}));
  if (allyCands.length) detail.push({target: 'ally ' + partner.name, aiFaster: null, moves: allyCands.map(a => ({move: a.name, dmg: '-', kill: '-', why: `${a.why} (${a.sc})`}))});
  return Object.assign({probs, detail, notes: [...notes], pick}, picks ? {picks} : {});
}

// ---------------- Post-KO switch-in AI ----------------
// candidates: array of AI Pokemon (current HP/status as they are in the back), in PARTY ORDER.
// opts: {f, movedFirst: 'you'|'ai' (who moved first on the KO turn; Analytic/Payback/Bolt Beak bug), trials}
// Neutralizing Gas in the switch pickers: the candidate is calced in the AI battler's slot, so GetBattlerAbility's IsNeutralizingGasOnField
// sees a candidate's Neutralizing Gas (your ability suppressed: w1b R744 Water Bubble Liquidation 61 vs 121) and yours (its ability)
function ngSuppress(p) { const m0 = p.meta; const q = M.withState(p, {ability: 'No Ability'}); q.meta = m0; return q; }
function ngPair(c, pl) {
  if (c.hasAbility('Neutralizing Gas') && !pl.hasAbility('Neutralizing Gas')) return [c, ngSuppress(pl)];
  if (pl.hasAbility('Neutralizing Gas') && !c.hasAbility('Neutralizing Gas')) return [ngSuppress(c), pl];
  return [c, pl];
}
// R2-W1: guaranteed-crit rolls in the switch pickers. AI_CalcDamage 0x0815ea38 always calls CalculateMoveDamage(isCrit=1, randomFactor=1)
// and uses it for a guaranteed crit; CalcFinalDmg 0x08051b5c draws ONE Random() per call (LR 0x08051c68): dmg = dmg * (100 - (R & 0xf)) / 100,
// independent per (candidate, direction, move) call. Default: uniform roll; opts.critRoll(candidate, 'dealt'|'taken', moveName) -> R & 0xf
// (0 = 100%) makes the pick deterministic (harness: the same value is forced into the ROM's Random at that LR); opts.exact enumerates them.

// R2-W1b helpers: exact distributions over guaranteed-crit rolls. enumRollDist(fn): fn(rollOf) -> score, rollOf(dir, move) -> R & 0xf;
// every (dir, move) key fn asks for is enumerated over 16 equiprobable values (keys discovered lazily, so early stops are respected).
function enumRollDist(fn) {
  const dist = new Map();
  const rec = (assign, p) => {
    let miss = null;
    const v = fn((dir, mv) => { const k = dir + ':' + mv; if (assign.has(k)) return assign.get(k); if (miss === null) miss = k; return 0; });
    if (miss === null) { dist.set(v, (dist.get(v) || 0) + p); return; }
    for (let r = 0; r < 16; r++) { const a2 = new Map(assign); a2.set(miss, r); rec(a2, p / 16); }
  };
  rec(new Map(), 1);
  return dist;
}
// P(candidate i is the pick) for independent score distributions: the first strict maximum above `floor` wins (ROM loops: best starts at
// floor, `s > best`). dists[i] = Map score -> p, or null (not a candidate). Returns an array of probabilities (sum <= 1; rest = no pick).
function pickDistribution(dists, floor) {
  const lt = (d, v) => { let a = 0; for (const [x, q] of d) if (x < v) a += q; return a; };
  const le = (d, v) => { let a = 0; for (const [x, q] of d) if (x <= v) a += q; return a; };
  return dists.map((d, i) => {
    if (!d) return 0;
    let tot = 0;
    for (const [v, q] of d) {
      if (!(v > floor)) continue;
      let pr = q;
      dists.forEach((e, j) => { if (j === i || !e) return; pr *= j < i ? lt(e, v) : le(e, v); });
      tot += pr;
    }
    return tot;
  });
}

function switchIn(candidates, player, opts = {}) {
  candidates.forEach(fixMoveCats); fixMoveCats(player);
  const f = opts.f || {};
  const notes = new Set();
  const trials = opts.trials || 4000;
  const pSpe = speedOf(player, f);
  // R2-W7: your semi-invulnerable state (opts.playerVolatiles, like hardSwitchTarget): EQ/Magnitude x2 vs Dig, Surf/Whirlpool vs Dive,
  // Gust/Twister vs Fly/Bounce on the candidate's hits; your own moves lose the terrain boost while you are airborne/underground
  // (IsBattlerTerrainAffected) (w1b D797.2.1: Lunatone EQ into a digging Lanturn 212 = 142 x2 x0.75)
  const pvS = opts.playerVolatiles || [];
  // R2-W9: your Focus Energy (status2) / Laser Focus (status3) feed CalcCritChanceStage in the picker views too
  player = withCritVolatiles(player, pvS);
  player = withForecast(player, f, []);   // R3-02 (your active mon only)
  const semiS = ['dig', 'dive', 'fly', 'bounce', 'skydrop', 'phantomforce', 'shadowforce'].find(v => pvS.includes(v));
  const per = candidates.map(c0 => {
    let c = c0, view = null;
    const bf = M.baseFormOf(c0);
    if (bf) {
      const ab = opts.megaBaseAbility || bf.abilities[0];
      c = M.withState(c0, {species: bf.species, ability: ab});
      view = `${bf.species} (${ab})`;
      notes.add(`${c0.name}: AI calcs its switch-in as base ${bf.species} with ${ab}${bf.docAbility ? ' (base ability from trainer doc)' : ' (ASSUMED ability; possible: ' + bf.abilities.join('/') + ')'}.`);
    }
    // FAQ: the AI sees neither the seed's stat boost nor the post-consumption Acrobatics/Unburden boost -> it calcs as if
    // the seed were a plain held item (NOT itemless: an itemless view would wrongly double Acrobatics)
    if (opts.movedFirst) { c = M.withState(c); c.meta = Object.assign({}, c.meta, {movedFirst: opts.movedFirst}); }
    if (/^(Electric|Grassy|Misty|Psychic) Seed$/.test(c.item || '')) { c = M.withState(c, {item: 'Leftovers'}); notes.add(`${c0.name}: AI does not see its ${c0.item} activating before it enters (calced as an inert held item: no Def/SpD boost, Acrobatics NOT doubled).`); }
    let sv; ({c, sv} = slotInherit(c, opts.slotVolatiles, f));
    // R2-W8: like hardSwitchTarget (W10), the candidate's Echoed Voice / Metronome item read gBattleStruct->sameMoveTurns[AI slot]
    // (stale counter of the mon that left; w1b T605.2.1 Echoed Voice 86 vs 38, R1148) -> NEW optional opts.sameMoveTurns
    if (opts.sameMoveTurns !== undefined) { const m1 = c.meta; c = M.withState(c); c.meta = Object.assign({}, m1, {sameMoveTurns: opts.sameMoveTurns}); }
    let plN = player; [c, plN] = ngPair(c, player);
    let fC = f; [c, plN, fC] = pickerSpread(c, plN, f, opts.battlers);
    fC = withMB(fC, pickerMB(opts.moldBreaker, c0, player, opts.slotVolatiles, opts.playerVolatiles));
    const cSpe = speedOf(c, f);
    // ROM RNB_SwitchInScore 0x0807d168: tie = faster; under Trick Room the comparison is inverted (cand <= player).
    const faster = f.trickRoom ? cSpe <= pSpe : cSpe >= pSpe;
    // AI -> player (max roll; guaranteed crits: random roll each trial)
    const aiMoves = c.moves.filter(m => m.category !== 'Status' && !BOOM.has(toID(m.name)) && toID(m.name) !== 'finalgambit').map(m => {
      const d = viewDamage(c, plN, m.name, fC, 'switch', {staleAbility: opts.faintedAbility, attVols: sv, semi: semiS, postKO: true});
      if (toID(m.name) === 'poltergeist' || toID(m.name) === 'lastresort' || toID(m.name) === 'burnup') notes.add(`${m.name} damage is counted by switch AI even if it can't be clicked (bug).`);
      if (d && d.aiBlind) notes.add(`${c0.name}: ${d.aiBlind}`);
      if ((c.hasAbility('Analytic') || ['payback', 'boltbeak', 'fishiousrend'].includes(toID(m.name))) && !opts.movedFirst)
        notes.add(`${c0.name} ${c.hasAbility('Analytic') ? 'Analytic' : m.name}: the AI's boost depends on who moved first LAST turn (bug), not this turn's speed -- pass --moved-first you|ai (default here: calc speed rule).`);
      return {m, d};
    });
    const pv = opts.movedFirst ? Object.assign(M.withState(plN), {meta: Object.assign({}, plN.meta, {movedFirst: opts.movedFirst})}) : plN;
    // opts.partner (doubles refill): the AI partner's Friend Guard cuts your damage to the candidate (w1b S3)
    const fFG0 = opts.partner && opts.partner.curHP() > 0 && opts.partner.hasAbility('Friend Guard') && !fC.mbBypass ? Object.assign({}, fC, {ai: Object.assign({}, fC.ai || {}, {friendGuard: true})}) : fC;
    const fFG = opts.partner && opts.partner.curHP() > 0 && opts.partner.hasAbility('Flower Gift') ? Object.assign({}, fFG0, {ai: Object.assign({}, fFG0.ai || {}, {flowerGift: true})}) : fFG0;   // R3-62
    const plMoves = player.moves.filter(m => m.category !== 'Status' && !BOOM.has(toID(m.name)) && toID(m.name) !== 'finalgambit').map(m => ({m, d: viewDamage(pv, c, m.name, fFG, 'switch_player', {defVols: sv, airborne: !!semiS, attVols: pvS})}));
    return {c0, c, view, cSpe, faster, aiMoves, plMoves};
  });
  // player side: Skill Link -> 5 hits, else 3; calc default handles that (constructed with ability). Max roll only.
  const tally = new Map();
  const tallyIdx = new Array(per.length).fill(0);   // 2026-10-05 (Phil, 3x Luvdisc): same-species candidates collided in the name-keyed tally
  const detailOnce = [];
  // one candidate's RNB_SwitchInScore given a roll source rollOf(dir, moveName) -> R & 0xf (guaranteed crits only)
  const scoreSI = (p, rollOf) => {
    let aiMax = 0;
    for (const {m, d} of p.aiMoves) {
      if (!d) continue;
      aiMax = Math.max(aiMax, d.crit ? d.rolls[15 - rollOf('dealt', m.name)] : d.max);
    }
    let plMax = 0;
    for (const {m, d} of p.plMoves) if (d) plMax = Math.max(plMax, d.crit ? d.rolls[15 - rollOf('taken', m.name)] : d.max);
    // RNB_SwitchInScore 0x0807d168: the +4 test 'yourHP <= dealt' sits INSIDE the per-move loop (moves with power != 0, not Explosion /
    // Final Gambit), so a candidate with no damaging move never gets it -- matters only vs a 0-HP target (w1b corpse T165: Pyukumuku 6)
    const aiOHKO = p.aiMoves.some(x => x.d) && aiMax >= player.curHP();
    // ROM: a full-HP Focus Sash or Sturdy candidate is never treated as OHKO'd (item 481 / ability 5 checks).
    // (R2-W10: read from the PARTY record -- GetMonData item / species ability slot -- so Gastro Acid / Embargo on the slot do not hide it;
    // generator M21.T717.4.0: Sturdy candidate under the slot's Gastro Acid still 'survives')
    // BUG-301: a Mega candidate sits in the party as its BASE species (the mega happens in battle), so the party-record ability is the
    // base form's (Aggron-Mega = Sturdy, not Filter): read it from the base-form view p.c, as the sim's refill (party mon Aggron) does.
    const survives = p.c0.curHP() === p.c0.maxHP() && ((p.view ? p.c : p.c0).hasAbility('Sturdy') || p.c0.hasItem('Focus Sash'));
    const plOHKO = plMax >= p.c.curHP() && !survives;
    const aiPct = Math.floor(100 * aiMax / player.curHP());
    const plPct = Math.floor(100 * plMax / p.c.curHP());
    // Exact ROM scorer (RNB_SwitchInScore 0x0807d168, verified by emulation 2026-10-10): start 6, +1 faster;
    // Ditto +2 STOP; slower & OHKO'd -3 STOP; Wobbuffet/Wynaut +2 STOP; AI OHKO +4 STOP; else +2 if AI% > your%.
    // Highest score wins, ties -> earliest party slot (strict >).
    let s = p.faster ? 7 : 6;
    if (p.c.named('Ditto')) s += 2;
    else if (!p.faster && plOHKO) s -= 3;
    else if (p.c.named('Wynaut', 'Wobbuffet')) s += 2;
    else if (aiOHKO) s += 4;
    else if (aiPct > plPct) s += 2;
    return {s, aiMax, aiPct, plMax, plPct, aiOHKO, plOHKO};
  };
  const rollSrc = c0 => (dir, name) => { const r = opts.critRoll ? opts.critRoll(c0, dir, name) : null; return r !== undefined && r !== null ? (r & 15) : opts.exact ? 0 : rIndex(16); };   // exact: no draw (the pick below is enumerated; the detail rows show the max crit roll)
  const first = per.map(p => (p.c0.curHP() <= 0 ? null : scoreSI(p, rollSrc(p.c0))));
  per.forEach((p, i) => {
    if (p.c0.curHP() <= 0) return;
    const x = first[i];
    detailOnce.push({mon: p.c0.name, view: p.view, hp: `${p.c0.curHP()}/${p.c0.maxHP()}`, speed: p.cSpe, faster: p.faster,
      aiMax: x.aiMax, aiPct: x.aiPct, plMax: x.plMax, plPct: x.plPct, aiOHKO: x.aiOHKO, plOHKO: x.plOHKO, score: x.s, crit: p.aiMoves.some(y => y.d && y.d.crit) || p.plMoves.some(y => y.d && y.d.crit)});
  });
  // R2-W1b: opts.exact -> exact pick distribution: each candidate's score distribution enumerated over its guaranteed-crit rolls
  // (16 equiprobable R & 0xf values per (direction, move) call, independent), then P(first strict argmax) combined across candidates
  if (opts.exact) {
    const dists = per.map(p => (p.c0.curHP() <= 0 ? null : enumRollDist(rollOf => scoreSI(p, rollOf).s)));
    const pr = pickDistribution(dists, -Infinity);
    per.forEach((p, i) => { if (pr[i] > 0) tally.set(p.c0.name, (tally.get(p.c0.name) || 0) + pr[i]); tallyIdx[i] = pr[i]; });
    const probsE = Object.fromEntries([...tally.entries()]);
    return {probs: probsE, probsByIndex: tallyIdx.slice(), scoreDists: dists.map(d => d && Object.fromEntries([...d.entries()].sort((x, y) => x[0] - y[0]))),
      exact: true, detail: detailOnce, playerSpeed: pSpe, notes: [...notes]};
  }
  const critAny = per.some(p => p.aiMoves.some(y => y.d && y.d.crit) || p.plMoves.some(y => y.d && y.d.crit));
  const nT = critAny ? trials : 1;   // no guaranteed crit: deterministic, one pass
  for (let t = 0; t < nT; t++) {
    let best = -Infinity, bestIdx = -1;
    per.forEach((p, i) => {
      if (p.c0.curHP() <= 0) return;
      const s = t === 0 ? first[i].s : scoreSI(p, rollSrc(p.c0)).s;
      if (s > best) { best = s; bestIdx = i; }
    });
    if (bestIdx >= 0) { tally.set(per[bestIdx].c0.name, (tally.get(per[bestIdx].c0.name) || 0) + 1); tallyIdx[bestIdx]++; }
  }
  const probs = Object.fromEntries([...tally.entries()].map(([k, v]) => [k, v / nT]));
  notes.add('Switch AI: max rolls both ways, % of CURRENT HP (truncated), speed ties = AI faster, ignores priority, Intimidate, item/seed activation, choice lock and megas.');
  notes.add(`Multi-hit 2-5 moves counted as ${opts.faintedAbility === 'Skill Link' ? '5 hits (stale Skill Link of the fainted mon in AI_DATA)' : '3 hits (even with Skill Link on the AI side; 5 if the FAINTED mon had Skill Link: --fainted-ability)'}.`);
  const probsByIndex = tallyIdx.map(v => v / nT);
  return {probs, probsByIndex, detail: detailOnce, playerSpeed: pSpe, notes: [...notes]};
}

// ---------------- ROM hard-switch / U-turn target picker FUN_0807b810 (switch_spec.md 2c) ----------------
// bench: AI party mons that could come in (alive, not active), in PARTY ORDER. Returns {idx (-1 = none, ROM 6), scores}.
// s = 50 (+1 if your speed <= its speed; the 'faster' flag is STICKY across later candidates = Tuesday bug; no Trick Room);
// your damaging moves (max roll, Explosion counted): taken >= its HP, or taken >= HP>>1 while not 'faster' -> s -= 20 (stop);
// its moves: dealt >= your HP -> +4 (stop); maxTaken*100/HP < maxDealt*100/yourHP -> +2. Best s (strict >) wins; best < 50 -> none.
// opts (all optional, w1b clusters H3-H6): movedFirst ('you'|'ai': last turn's order -> Analytic / Payback / Bolt Beak / Fishious Rend),
// playerVolatiles (your Dig/Dive/Fly...: EQ x2 vs Dig, no terrain boost while airborne), partner (doubles: an AI partner's Friend Guard).
// Guaranteed crits use one RANDOM rolled crit per call (AI_CalcDamage roll mode 0), not the max. player = null (doubles: the pos^1 slot
// is empty; the ROM reads a 0-HP struct, no fallback to the other foe): every candidate scores 55 (+1 'faster' +4 'OHKO'), first wins.
function hardSwitchTarget(bench, player, f = {}, opts = {}) {
  (bench || []).forEach(fixMoveCats); fixMoveCats(player);
  let best = 49, pick = -1, faster = false;
  const scores = [];
  if (!player) {
    bench.forEach((c, i) => { if (!c || c.curHP() <= 0) { scores.push(null); return; } scores.push(55); if (55 > best) { best = 55; pick = i; } });
    return {idx: pick, scores};
  }
  const pv = opts.playerVolatiles || [];
  player = withCritVolatiles(player, pv);   // R2-W9
  player = withForecast(player, f, []);   // R3-02
  const semi = ['dig', 'dive', 'fly', 'bounce', 'skydrop', 'phantomforce', 'shadowforce'].find(v => pv.includes(v));
  const withMF = p => { if (!opts.movedFirst) return p; const q = M.withState(p); q.meta = Object.assign({}, p.meta, {movedFirst: opts.movedFirst}); return q; };
  const pl = withMF(player);
  // the candidate is calced in the AI battler's slot: Echoed Voice / Metronome read gBattleStruct->sameMoveTurns[that slot] (stale from the
  // mon that left / fainted; w1b T605 Echoed Voice 18 vs 9) -> opts.sameMoveTurns
  const withSMT = p => { if (opts.sameMoveTurns === undefined) return p; const q = M.withState(p); q.meta = Object.assign({}, p.meta, {sameMoveTurns: opts.sameMoveTurns}); return q; };
  const fFG0 = opts.partner && opts.partner.curHP() > 0 && opts.partner.hasAbility('Friend Guard') ? Object.assign({}, f, {ai: Object.assign({}, f.ai || {}, {friendGuard: true})}) : f;
  const fFG = opts.partner && opts.partner.curHP() > 0 && opts.partner.hasAbility('Flower Gift') ? Object.assign({}, fFG0, {ai: Object.assign({}, fFG0.ai || {}, {flowerGift: true})}) : fFG0;   // R3-62
  const pSpe = speedOf(player, f);
  const per = [];
  bench.forEach((c, i) => {
    if (!c || c.curHP() <= 0) { scores.push(null); return; }
    // seeds: like switchIn, the AI does not see a bench seed holder's terrain boost (calc's checkSeedBoost would add +1 Def/SpD)
    if (/^(Electric|Grassy|Misty|Psychic) Seed$/.test(c.item || '')) { const m0 = c.meta; c = M.withState(c, {item: 'Leftovers'}); c.meta = m0; }
    c = withSMT(withMF(c));
    let sv; ({c, sv} = slotInherit(c, opts.slotVolatiles, f));
    let pl0 = pl; [c, pl0] = ngPair(c, pl);
    let fC = f; [c, pl0, fC] = pickerSpread(c, pl0, f, opts.battlers);
    fC = withMB(fC, pickerMB(opts.moldBreaker, bench[i], player, opts.slotVolatiles, opts.playerVolatiles));
    const fFGc = fFG === f || fC.mbBypass ? fC : Object.assign({}, fC, {ai: Object.assign({}, fC.ai || {}, {friendGuard: true})});
    const own = pSpe <= speedOf(c, f);   // +1 for this candidate only
    if (own) faster = true;   // the 'faster' flag used by the 2HKO test is sticky across later candidates (speed only: roll-independent)
    const x = {i, c, own, faster, playerHP: player.curHP(),
      taken: player.moves.filter(m => m.category !== 'Status').map(m => ({name: m.name, d: viewDamage(pl0, c, m.name, fFGc, 'switch_player', {airborne: !!semi, defVols: sv, attVols: pv})   /* R3-24: your Magnet Rise / Telekinesis (no terrain boost) */})),
      dealt: c.moves.filter(m => m.category !== 'Status').map(m => ({name: m.name, d: viewDamage(c, pl0, m.name, fC, 'switch', {semi, attVols: sv})}))};
    per.push(x);
    const sc = scoreH(x, (dir, mv) => { const r = opts.critRoll ? opts.critRoll(c, dir, mv) : null; return r !== undefined && r !== null ? (r & 15) : opts.exact ? 0 : rIndex(16); });   // exact: no draw (idx / scores = the max crit roll; dist is the answer)
    scores.push(sc);
    if (sc > best) { best = sc; pick = i; }
  });
  // R2-W1b: opts.exact -> per-candidate score distributions over the guaranteed-crit rolls and the exact pick distribution
  // (dist[i] = P(bench i is picked), distNone = P(no eligible switch-in = ROM 6))
  if (opts.exact) {
    const dists = bench.map(() => null);
    per.forEach(x => { dists[x.i] = enumRollDist(rollOf => scoreH(x, rollOf)); });
    const dist = pickDistribution(dists, 49);
    // P(no candidate beats 49) = the product of each one's P(score <= 49) (independent rolls): exact 0 when one always beats it
    const distNone = dists.reduce((a, d) => { if (!d) return a; let q = 0; for (const [v, w] of d) if (!(v > 49)) q += w; return a * q; }, 1);
    return {idx: pick, scores, exact: true, dist, distNone,
      scoreDists: dists.map(d => d && Object.fromEntries([...d.entries()].sort((a, b) => a[0] - b[0])))};
  }
  return {idx: pick, scores};
}
// one candidate's FUN_0807b810 score given its precomputed views and a roll source (guaranteed crits only)
function scoreH(x, rollOf) {
  const c = x.c, val = (d, dir, name) => (!d ? 0 : d.crit ? d.rolls[15 - rollOf(dir, name)] : d.max);
  let s = x.own ? 51 : 50, maxTaken = 0, maxDealt = 0;
  for (const {name, d} of x.taken) {
    const taken = val(d, 'taken', name); maxTaken = Math.max(maxTaken, taken);
    if (taken >= c.curHP() || (taken >= (c.curHP() >> 1) && !x.faster)) { s -= 20; break; }
  }
  for (const {name, d} of x.dealt) {
    const dealt = val(d, 'dealt', name); maxDealt = Math.max(maxDealt, dealt);
    if (x.playerHP <= dealt) { s += 4; break; }
  }
  if (Math.floor(maxTaken * 100 / c.curHP()) < Math.floor(maxDealt * 100 / x.playerHP)) s += 2;
  return s;
}

// R2-W6: doubles spread modifier in the pickers. The candidate sits in gBattleMons[AI slot] (hp > 0 -> alive), and GetMoveTargetCount
// 0x0804f378 counts alive(def) + alive(P(def)) [+ alive(P(atk)) for FOES_AND_ALLY], P(b) = battler 1 except P(2) = 0 (cmp_doubles 1d):
// e.g. a candidate in battler 1 using Icy Wind into your lone slot-0 mon gets x0.75 (alive(0)+alive(1)) (w1b S2: D286 Icy Wind 17, D773
// Rock Slide 92, D847 Thousand Waves 300). opts.battlers = {ai: AI slot battler, player: your battler, alive: [b0..b3]} (optional;
// without it the old f.spread count is used). Returns [cand, player, field] with meta.battler set and f.spread.alive filled.
function pickerSpread(c, pl, f, bt) {
  if (!bt || !f || f.gameType !== 'Doubles') return [c, pl, f];
  const alive = (bt.alive || [false, false, false, false]).slice(); alive[bt.ai] = true;
  const mc = c.meta; c = M.withState(c); c.meta = Object.assign({}, mc, {battler: bt.ai});
  const mp = pl.meta; pl = M.withState(pl); pl.meta = Object.assign({}, mp, {battler: bt.player});
  return [c, pl, Object.assign({}, f, {spread: Object.assign({}, f.spread || {}, {alive})})];
}

// R2-M1 (pickers): opts.moldBreaker = who the ROM thinks is acting when the picker runs -- 'candidate' (the AI's own U-turn / Volt Switch /
// Flip Turn send-in: gBattlerAttacker = the AI slot, which holds the candidate during its calcs), 'player' (Emergency Exit / Eject Button /
// Eject Pack after your hit: your battler), 'move' (the stale gCurrentMove ignores abilities: your Sunsteel Strike / Moongeist Beam /
// Photon Geyser triggered it), undefined (end-of-turn post-KO, hard switch, Perish: off). Gastro Acid on the acting slot turns it off.
function pickerMB(mode, cand, player, slotVols, playerVols) {
  if (mode === true || mode === 'move') return true;
  if (mode === 'candidate') return cand.hasAbility(...MB_TYPE) && !(slotVols || []).includes('gastroacid');
  if (mode === 'player') return !!player && player.hasAbility(...MB_TYPE) && !(playerVols || []).includes('gastroacid');
  return false;
}
const withMB = (f, on) => (on ? Object.assign({}, f, {mbBypass: true}) : f);

// R2-W5: the pickers calc a candidate IN the AI battler's slot (PokemonToBattleMon 0x08087294 into gBattleMons[slot]: stats, stages and
// status2 are rebuilt, but gStatuses3[slot] stays): the slot's Ingrain / Smack Down / Magnet Rise / Telekinesis (grounding), Embargo (item
// off, incl. Scarf speed), Charge, Laser Focus, Gastro Acid (ability NONE) apply to every candidate (w1b D534: Heliolisk's Ingrain grounds
// candidate Salamence -> Torterra EQ 82 -> 35). opts.slotVolatiles = that battler's volatiles. Not after a faint: FaintClearSetData clears
// gStatuses3, so the real post-KO pick sees none (the w1b postko harness only zeroes HP).
const SLOT_STATUS3 = new Set(['leechseed', 'minimize', 'charge', 'ingrain', 'yawn', 'imprison', 'gastroacid', 'embargo', 'smackdown', 'telekinesis',
  'magnetrise', 'healblock', 'aquaring', 'laserfocus', 'powertrick']);
function slotInherit(c, vols, f) {
  const sv = (vols || []).filter(v => SLOT_STATUS3.has(v));
  if (!sv.length) return {c, sv};
  const m0 = c.meta;
  if (sv.includes('gastroacid') && c.ability) { c = M.withState(c, {ability: 'Illuminate'}); c.meta = m0; }
  c = withCritVolatiles(c, sv);
  c = markItemOff(c, sv, f);
  return {c, sv};
}

// IsAbilityPreventingEscape (1.3; w1b H1/H2): an AI Ghost always escapes; your Shadow Tag (unless the AI has it too), Arena Trap (AI
// grounded), Magnet Pull (AI Steel) trap it -- Shed Shell does NOT help here, and an AI Neutralizing Gas suppresses your ability.
// R2-W4: IsAbilityPreventingEscape uses IsAbilityOnOpposingSide = EVERY live foe battler (doubles: your other mon's Shadow Tag / Arena Trap /
// Magnet Pull traps it too; w1b D272/D522/D528/D847/D778/D782 Perish rows). foes (optional) = your battlers on the field; default [player].
function abilityTrapsAI(ai, player, f, foes) {
  if (ai.hasType('Ghost') || ai.hasAbility('Neutralizing Gas')) return false;
  const list = (foes && foes.length ? foes : [player]).filter(p => p && p.curHP() > 0);
  return list.some(p => (p.hasAbility('Shadow Tag') && !ai.hasAbility('Shadow Tag')) || (p.hasAbility('Arena Trap') && isGrounded(ai, f)) ||
    (p.hasAbility('Magnet Pull') && ai.hasType('Steel')));
}

// ---------------- in-battle hard switch check (singles) ----------------
// ROM ChooseMoveOrAction_Singles 0x081547a4 switch block (driver_spec / switch_spec 2a): all 4 slots <= 95 (relative <= -5), BST >= 310,
// HP >= max/2, AI not wrapped / Mean-Looked / rooted, you not semi-invulnerable, then a 50% coin, then a valid FUN_0807b810 target.
// Unused by the CLI/sim today (informational). state: {aiVolatiles, playerVolatiles}.
function hardSwitchPossible(aiScores, ai, bench, player, f = {}, state = {}) {
  const allBad = Object.values(aiScores).every(s => s <= -5);
  if (!allBad) return {possible: false, why: 'AI has a usable move (score > -5)'};
  if (ai.curHP() < Math.floor(ai.maxHP() / 2)) return {possible: false, why: 'AI below 50% HP'};
  const bst = Object.values((ai.species && ai.species.baseStats) || {}).reduce((a, b) => a + b, 0);
  if (bst && bst <= 309) return {possible: false, why: `base stat total ${bst} <= 309`};
  if ((state.aiVolatiles || []).some(v => ['partiallytrapped', 'trapped', 'ingrain'].includes(v))) return {possible: false, why: 'AI trapped / rooted'};
  if (abilityTrapsAI(ai, player, f, state.foes)) return {possible: false, why: 'your trapping ability traps it'};
  if ((state.playerVolatiles || []).some(v => ['fly', 'bounce', 'dig', 'dive', 'phantomforce', 'shadowforce', 'skydrop'].includes(v))) return {possible: false, why: 'you are semi-invulnerable'};
  const t = Array.isArray(bench) ? hardSwitchTarget(bench, player, f, {movedFirst: state.movedFirst || (ai.meta && ai.meta.movedFirst), playerVolatiles: state.playerVolatiles, sameMoveTurns: state.sameMoveTurns !== undefined ? state.sameMoveTurns : ai.meta ? ai.meta.sameMoveTurns : undefined, critRoll: state.critRoll, slotVolatiles: state.aiVolatiles, exact: !!state.exact}) : null;
  // state.exact: possible when some roll gives an eligible switch-in; dist / distNone = the exact target odds (the caller picks)
  if (t && (state.exact ? t.distNone >= 1 : t.idx < 0)) return {possible: false, why: 'no eligible switch-in (FUN_0807b810: every bench mon OHKOd or 2HKOd-while-slower)'};
  return Object.assign({possible: true, target: t ? t.idx : undefined, why: '50% chance to switch; target = FUN_0807b810 (sticky "faster" Tuesday bug)'}, state.exact && t ? {dist: t.dist, distNone: t.distNone} : {});
}

// ---------------- Perish Song switch (ShouldSwitch 0x0807caa4 -> ShouldSwitchIfGameStatePrompt 0x0807c028; w1b: ROM 647/1271 at count 0, never at 1) ----------------
// Before choosing a move: the AI not wrapped / Mean-Looked / rooted / ability-trapped, at least one usable bench mon, a 50% coin (Random()&1),
// then (gStatuses3 PERISH_SONG && perishSongTimer == 0 && GetMostSuitableMonToSwitchInto != 6) -> switch to that mon. Singles and doubles
// (doubles: player = the pos^1 foe, null if that slot is empty). state: {aiPerishCount (0 = the last turn), aiVolatiles}. Returns
// {possible, p (0.5 when possible), target (bench index), why}; the caller rolls p and switches before move selection.
function perishSwitch(ai, bench, player, f = {}, state = {}) {
  const av = state.aiVolatiles || [];
  if (!(av.includes('perishsong') || state.aiPerishCount !== undefined) || state.aiPerishCount !== 0) return {possible: false, p: 0, why: 'no perish count at 0'};
  if (av.some(v => ['partiallytrapped', 'trapped', 'ingrain'].includes(v))) return {possible: false, p: 0, why: 'AI trapped / rooted'};
  if (abilityTrapsAI(ai, player, f, state.foes)) return {possible: false, p: 0, why: 'your trapping ability traps it'};
  const alive = (bench || []).filter(c => c && c.curHP() > 0);
  if (!alive.length) return {possible: false, p: 0, why: 'no bench'};
  const t = hardSwitchTarget(bench, player, f, {movedFirst: state.movedFirst || (ai.meta && ai.meta.movedFirst), playerVolatiles: state.playerVolatiles, partner: state.partner, sameMoveTurns: state.sameMoveTurns !== undefined ? state.sameMoveTurns : ai.meta ? ai.meta.sameMoveTurns : undefined, critRoll: state.critRoll, slotVolatiles: state.aiVolatiles, exact: !!state.exact});
  if (state.exact ? t.distNone >= 1 : t.idx < 0) return {possible: false, p: 0, why: 'no eligible switch-in (FUN_0807b810)'};   // exact: see hardSwitchPossible
  return Object.assign({possible: true, p: 0.5, target: t.idx, scores: t.scores, why: 'perish count 0: 50% switch to the FUN_0807b810 pick'}, state.exact ? {dist: t.dist, distNone: t.distNone} : {});
}

module.exports = {RNG, scoreMovesDoubles, scoreMoves, switchIn, hardSwitchTarget, perishSwitch, aiStrikesFirst, romMove, viewDamage, playerThreat, guaranteedCrit, critStage, aiIsFaster, hardSwitchPossible, shouldRecover, kills, LAZY_ESCAPE};
