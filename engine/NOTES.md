# Fast engine: working notes (workstream 4, branch line-fast-engine)

## Census (2026-11-27, scratch scripts census.js / census2.js)
- R&B trainers: 445 (77 doubles), 1854 trainer mons, 680 species; enemy side uses 516 moves, 224 abilities, 158 items.
- Long tail: top 300 moves + 150 abilities + 75 items fully cover only 151/445 trainers (enemy side); top 400/200/100 -> 293/445.
  => a full port is ~556 moves (union with 666 box files: 282 player moves, 40 not used by any trainer), 226 abilities, ~170 items.
  => the per-fight capability check + JS fallback is required, not optional.
- Most used: Earthquake 152 trainers, Knock Off 117, Close Combat 109, Psychic 109, Stone Edge 98 ... Intimidate 81, Levitate 61, Inner Focus 57 ... Lum 155, Focus Sash 134, Leftovers 117, Life Orb 108.
- Brawly (single, Boss): Kubfu 20 Inner Focus @Iapapa (Brick Break/Mega Punch/Zen Headbutt/Sucker Punch); Lopunny 19 Limber @Eject Button (Retaliate/Headbutt/Drain Punch);
  Combusken 20 Speed Boost @Lum (Double Kick/Incinerate/Thunder Punch/Work Up); Hitmontop 20 Technician @Protective Pads (Mach Punch/Rock Slide/Fake Out/Pursuit);
  Poliwhirl 19 Water Absorb @Expert Belt (Bubble Beam/Ice Beam/HP Grass/Superpower, IVs hp30 sa30); Scraggy 21 Shed Skin @Eviolite (Feint Attack/Power-Up Punch/Rock Tomb/Rest).
- Fixture party (brawly.line): Masquerain (Intimidate; Gust/Quick Attack/Scary Face/Bubble Beam), Paras (Effect Spore; Mega Drain/Stun Spore/Spore/Bug Bite),
  Togedemaru (Iron Barbs; Fake Out/Nuzzle/Metal Claw/Spark), Buizel (Water Veil; Aqua Jet/Water Pulse/Fake Out/Double Hit), Grotle (Shell Armor; Bite/Growl/Sand Tomb/Razor Leaf),
  Timburr (Sheer Force; Wake-Up Slap/Rock Throw/Low Kick/Bide), all @Oran Berry.

## Checker <-> sim coupling (prove.js, snap.js, sim.js)
- run(snap, hp, tape) = restore JSON snapshot (State.deserializeBattle), set HP vector, drive() to the NEXT p1 decision (policy throws Stop on its 2nd call).
- Dice: PRNG.random / randomChance are monkey-patched into choose(n, w, kind): kinds roll (16, inside Battle.randomizer), sec (random(100) for the ONE secondary chance of the active move;
  Effect Spore special-cased to 4 outcomes), chance (randomChance num/den), die (any other random(n)/random(a,b)), coin (AI Math.random), ai (AI pick from scoreMoves probs).
  A random(100) outside a move with secondaries throws "unmodelled die". => the engine must request dice with the SAME (kind, n, weights) sequence.
- Hooks the checker reads inside the turn: Pokemon.sethp/heal/damage (EV list: damage/heal amounts per mon), BattleActions.modifyDamage re-run at forced rolls (roll tables per hit),
  runMove (who acted, HP-reading effects), findPokemonEventHandlers (speed-up), getRandomTarget.
- After the run: skey(b) (structure key: species, status, statusState prims, boosts, volatiles prims, PP bucket, item, active, activeTurns>1, activeMoveActions>0, lastMove (model),
  lastItem, ateBerry, usedItemThisTurn, __rnbLMF, __rnbProtUses; side conditions; field; queue on switch requests), descOf(b) (request: moves usable, trapped, forced), fieldReads.
- AI: S.aiMoveChoice / aiSwitchChoice -> lib/ai.js scoreMoves/switchIn over calc Pokemon built by toCalc() from the sim mon (+ many ROM extras). Called at request boundaries only,
  never mid-move. The AI stays outside the turn engine; it only needs a state view.

## R&B hooks that touch the Brawly mechanics (from reading rnbmod.js; all must be mirrored)
- modifyDamage replaced (one UQ4.12 modifier for resist), crit den 24->16, ROM accuracy (stage table then int modifiers: Hustle 80...), status-move precheck (statused/sub target fails w/o roll),
  Water Absorb accuracy pre-roll (__rnbAccDone), drain = max(1, floor(dealt*n/d)) via __rnbLastDealt, R&B speed getStat (STAGE n/10 floors, par /4, no ModifySpe event),
  EOT: field first then battler-major by ROM_EOT case (ability 2, item 3, psn 6, tox 8, brn 10, partiallytrapped 16, others 30), battlers ranked by GetWhoStrikesFirst (this turn's move prio);
  faints deferred during Residual unless a CTL effect wipes a team; berry check right after own psn/tox/brn/trap tick; retaliate timer (2 at faint, -1 each residual, x2 when ==1);
  Pursuit KO of a switcher requeues the switch at -101 (gen2-4 branch); switch-in berries held until runSwitch ends (__rnbSwIn); Intimidate pending when no foe (fires on foe's runSwitch);
  runSwitch groups split by battler id after turn 0; instaswitch queue sorted by battler id; S83 inherit (Eject Button replacement uses the old mon's move slot if its item changed on entry);
  setStatus slp/frz from a move on a non-acting target deletes bide/lockedmove/... (S290); Sand Tomb duration random(4,6); Sheer Force ROM flag + 5324; __rnbLMF from the runMove log segment.
- Speed ties shuffle with dice in: queue sort, insertChoice (runSwitch), eachEvent(Update), runSwitch speedSort, runEvent handler sort, residual handler sort + R&B act sort.
- Bide: locked (request = [bide], trapped); release = tryMoveHit with fixed damage; confusion self-hit counts (source = itself).

## Prototype status (2026-11-27 ~13:20)
- engine/src: dex.cpp (loads data/dex.json), events.cpp (event core, dice, residual order), mons.cpp, moves.cpp, flow.cpp, effects.cpp (Brawly handlers + capability check), io.cpp, addon.cpp. ~2.6k lines C++.
- engine/js: fixture.js (Brawly battle like runOne), convert.js (JS battle -> engine state / compare view), diff.js (random-walk differential test with coverage).
- Differential bugs found and fixed so far: Bide release didn't set __rnbTgt (spreadMoveHit wrapper); checkWin overwrote the winner after the battle had ended (win() is a no-op once ended).
- 1000 walks x 80 steps (seed0 1000): 36,512 steps compared, 2 mismatches (both the tie-winner bug, now fixed). Coverage: all 44 fixture moves, Pursuit intercepts 169, Bide releases, Eject Button 414, Effect Spore 4 outcomes, speed-tie dice 357, crits 11.7k, misses 460, frz/slp/par/psn, confusion self-hits 1.7k, Water Absorb, Iron Barbs, Intimidate (+Inner Focus block), Shed Skin, Speed Boost, drains, berries eaten/bug-bitten/incinerated.

## Benchmark 1 (13:17, load avg 20.5 on 12 cores: 3 sibling sessions + the user's checker watcher running)
- engine/js/bench.js, 2000 steps (1578 full turns, 422 forced-switch requests) from 48 Brawly walks, identical states/choices/dice:
  JS sim (snap.js restore + choose): 2141 us/step (restore alone 680 us) | engine native loop: 8.6 us/step (249x) | engine via N-API per call (registered snapshot): 29.2 us (73x).
- State = 12,176 B (Battle struct copy). Event dispatch still allocates a std::vector per runEvent: easy next win.

## Results (13:45)
- diff.js 5000 walks x 100 steps (seed0 10000): 182,583 steps compared, 0 mismatches; 4 walks stopped at Struggle (all PP gone: engine refuses -> runtime fallback case).
- Event core: fast-skip table ANY[event][prefix] + uninitialized fixed handler arrays: native 12.2 -> 8.7 -> 3.27 us/step (305k steps/s) on the 2000-step workload; parity re-run 300 walks / 10,797 steps clean.
- capability.js: Brawly fixture party OK; the 16-mon box needs Thunder Wave/Echoed Voice/Brine/Rollout/Charm...; survey: 1/445 trainers pass today;
  greedy port order: 100 effects -> 39 trainers (9%), 200 -> 119 (27%), 300 -> 221 (50%), 400 -> 324 (73%), 587 -> all 445 (trainer side; pure-data moves already work).
  Top blockers: Focus Sash 134, Leftovers 117, Knock Off 117, Life Orb 108, doubles 77, Explosion 73, Stealth Rock 69, Protect 62, Assault Vest 60, Swift Swim 56 (rain).

## Phase 1 design (2026-11-27, after reading merged prove.js run())
- run() stays the single implementation. For an eligible run (Line plan, singles, fight passes capability, !wantSnap, no RNB_AI_MOVE/SEND/FORCE env),
  `BAT = ENG.open(snap, ps, sid)` returns a FACADE battle: a read-only JS object with Showdown's shape (p1/p2, pokemon/team/active, activeRequest,
  volatiles/statusState with effectOrder, moveSlots, getItem/getAbility/getTypes, field, queue, log-lite) over the native state.
  facade.choose(side, c) -> native step until the next request. SN.drive is routed to ENG.drive for facades (lazy ctx, no makeCtx).
- Native side does what Showdown prototype hooks do in prove.js: dice -> JS choose() callback (label data: active move name/critRatio, effect name,
  event id, num/den, secondary chance), EV trace (damage {i,d,hp}, CH heals, stops, roll entries with forced-roll tables), ACTED (runMove actor),
  FRD tokens (fieldReads with readsHP flags computed in JS at init), movedFirstLast state, Line v2 step events (f/c/a/i/k), romAiProbe.
- wantSnap runs (children) stay on JS: snapshot strings remain the identities; the engine converts a snapshot once (SID) and reuses it.
- Gate: shadow mode runs JS and engine per run with separate AI caches and compares every output field.
- prove.js hook (applied to a generated dev copy until line-checker-speed merges): ~10 lines (binding object + open() at the restore line).

## Phase 1 results (2026-11-27)
- effectOrder + movedFirstLast facts + sourceSlot added to the differential test: 800 + 400 walks (43,829 steps), 0 mismatches (one fix: rnbmod's
  Bide |move| line exists only with RNB_BIDE_MOVELINE_ON).
- Schema probe (`diff.js --schema`): statusState {effectOrder,id} (+startTime,time for slp); bide {duration,effectOrder,id,name,sourceSlot,totalDamage};
  confusion {effectOrder,id,name,sourceSlot,time}; flinch {duration,...,sourceSlot}; partiallytrapped {boundDivisor,duration,...}; pursuit is a VOLATILE.
- Shadow (every eligible run on both, outputs + AI inputs): brawly.line 9,241; v2 line 8,741; eps 1e-3 x4 workers ~24,000; --ai any 29,098;
  speed-branch prove.js 8,996 -> 0 mismatches. Sabotage (1 EV value +1) -> 4,879 flagged.
- Engine on/off byte-identical: report (planner + speed), --json, --tree; forced fallback every 7th step (2,514 reruns) identical.
- Timing at load 14-27 (sibling sessions + checker watcher + another session's 700% Brawly benchmark at times): planner 20.6 -> 5.0 s;
  speed 8.85/8.99/8.59 -> 3.07/3.53/3.83 s (CPU 13.7 -> 5.6 s); tree: 18.9 + 23.3 s -> 4.2 + 5.3 s.
- Pitfall: the speed-branch copy first gave a different report even with RNB_ENGINE=js: checker_run required capability.js -> fixture.js -> this
  worktree's tool/sim, a second rnbmod copy patching the shared @pkmn/sim. capcore.js has no tool/ requires; D comes from prove's ROOT.
- test.js (hooked copy, RNB_ENGINE=1): all 49 checks pass; the Brawly tree acceptance test runs on the engine.
- Final code: brawly.line 21.97 -> 5.41 s identical; 4 workers eps 1e-3: 30.56 -> 9.78 s (user 97.3 -> 34.9 s) identical; edward.line refused once
  per plan ("parties: a:simple onChangeBoost", no snapshot restores); stale dex.json guard turns the engine off (tested by editing the hash).
- After merging line-planner 5c0a44c2 (events always computed, frozen Brawly fixture in tool/checker/plans): hook still applies; plans/brawly.line
  8,634 shadow runs clean, report identical (21.40 -> 5.01 s); test.js 55/55 with RNB_ENGINE=1 (the new Brawly send-in tests run on the engine).

## Landed behind RNB_ENGINE (2026-11-27, line-planner 147bccc8 merged)
- Hook applied to tool/checker/prove.js (mkdev.js --apply, adapted to the merged run(): restoreFast form + ps.log.length -> facade psLike;
  replay1 -> run0; notice after the doubles RESAMPLE redirect). prove_client.js: socket 'rnbprove-e1-...' + hash of engine/js, addon, dex.json.
- brawly_loop.line needed Flame Body, Cheri Berry, Roost: Type event (getTypes), heal data (rnbmod floor), condition residualOrder 25 (export),
  ROM_EOT 35, rnbmod type restore. One fix: the full-HP heal fail line counts for __rnbLMF (logFailHeal). Diff on that party 2,600 walks 92,614 steps 0.
- Results (private servers, load 12-16, Caitlin's editor checker running): see docs/design/fast_engine.md section 5 table. test.js 58/58 off and on.
  Cold normal check: off 45.1 s = 30 s budget exceeded -> sampled; on 22.7 s exact. Cold --prove 36.7 -> 19.2 s identical.
- Notices verified: no build ("(engine: not built (engine/data/dex.json is missing); build it with: cd engine && make; this check runs on JS)"),
  Edward ("(engine: Psychic Edward needs 21 effects ...; this check runs on JS)"), direct and server, --json (notice line, then the JSON line).
- A relative TMPDIR (".") breaks two test.js server tests (box paths resolve from the repo root): use the real TMPDIR for test.js.
- brawly2.line (Sealeo: Oblivious / Brine / Rollout), from the line-10x session's note: ported. Schema: vol:rollout {contactHitCount,duration,
  effectOrder,hitCount,id,name,sourceSlot}. Rollout's volatile is added inside singleEvent('ModifyMove') -> its source is the move's target.
  Diff 2,300 walks / 84,533 steps 0; shadow 11,658 runs 0 on engine/build/brawly2_test.line (kept as engine/test/brawly2_party.line);
  direct eps 1e-6 152.3 -> 59.4 s identical; --tree --json identical (38.8 -> 30.9 s); load ~26.

## Leader Roxanne (Caitlin's roxanne.line; 2026-11-28)
- Party Breloom@Oran (Poison Heal), Hitmontop@Cheri (Intimidate), Huntail@Oran (Swift Swim), Togedemaru@Chesto (Iron Barbs), Octillery@Oran
  (Suction Cups), Linoone-Galar@Oran (Gluttony) vs Bisharp (Defiant @Focus Sash), Zygarde-10% (Aura Break @Soft Sand), Aurorus (Refrigerate @Lum),
  Carracosta (Solid Rock @Rindo), Lunatone / Solrock (Levitate @Weakness Policy / Lum). 40 callbacks were missing; all ported (list in fast_engine.md 5).
- Core pieces: Relay NOT_FAIL (a string in combineResults: Morning Sun's full-HP fail); the Effectiveness events in runEffectiveness (the move's own
  singleEvent, then runEvent with the type name as the source); TryImmunity singleEvent; setAbility (+ SetAbility event); addVolatile's Restart;
  Showdown's full isGrounded (Smack Down, Ingrain, Iron Ball, Levitate = null); ignoreImmunity objects (a per-type mask: Thousand Arrows Ground);
  useItem applies item.boosts (export: items[id].boosts); U-turn: moveData.selfSwitch + switchFlag = move id in runMoveEffects, rnbmod S120
  (pivot user fainting after its hit is replaced at once: faint + faintMessages wrappers); Knock Off: rnbmod's removal after the hit (spreadDamage
  hook -> pending list -> spreadMoveHit wrapper, attacker fainted or not) and __rnbKnockedOff (state + compare); abilityState.gluttony (Iapapa reads it).
- Unreachable, marked so: Swift Swim onModifySpe (rnbmod's speed formula; rain refused), Suction Cups onDragOut (forced switches refused),
  Helping Hand onTryHit + its volatile (singles: no ally, '-fail [notarget]' first). CORE list: defiant, focussash, poisonheal, gluttony dropped
  (their remaining core references are doubles-only, romAiProbe-only or Custap-only).
- Capability rule: "several secondaries" -> refused only when they have more than one chance in (0,100) (Ice Fang 10/10 is one 2-outcome die per
  roll, like prove.js); "volatile of another move" -> that move's condition must be ported; plain selfSwitch allowed (string selfSwitch refused).
- Found on the way (capability holes, now refused): move.damage data (Seismic Toss, Night Shade, Dragon Rage, Sonic Boom: getDamage never read it,
  the engine dealt no damage), and data getDamage / runMoveEffects do not model: overrideOffensiveStat / overrideDefensiveStat / overrideOffensivePokemon
  (Body Press, Psyshock, Psystrike, Secret Sword, Foul Play), ignoreDefensive (Chip Away, Sacred Sword, Darkest Lariat), selfBoost (Clanging Scales),
  slotCondition (Wish), single-target pseudoWeather (Plasma Fists), smartTarget, multiaccuracy. No native fight used them.
- Checked on engine/test/roxanne.line: the bench line uses newer Line syntax ("U-turn to X", no else line) than this branch's checker
  (147bccc8), so the copy has "else steer" last and "U-turn" + top send cases "Togedemaru 1+ vs <foe> [conds] -> send X" (same decisions).
- Diff (final build, 0 mismatches): line party 500 walks / 16,399 steps; 3,000 more / 96,756; cov box (Flygon Levitate Lv30, Fletchinder, Shuppet
  Insomnia, Linoone-Galar@Iapapa) 300 / 9,747 (TA on Flying 32, Smack Down grounded 20, restart 3, Insomnia sleep blocks 4); mirror
  (RNB_FIX_FOE box party: AI U-turn into Iron Barbs, player Defiant) 500 / 20,333 (S120 replacements 11); Brawly default 300 / 10,739.
  Sabotage check: Solid Rock 0.70 instead of 0.75 -> 26 of 100 walks flagged.
- Shadow, eps 1e-2, --jobs 4: 41,056 runs (report 82,112 run() calls: shadow runs each twice), >= 39,996 compared (workers dump stats every 1,000
  runs), 287,698 AI calls compared, 0 mismatches, 61 s. Engine on vs off: --json identical (2 interleaved pairs), --tree --json identical (698 KB).
- Time (checker seconds, load 13-43, other sessions benchmarking): --json JS 109.1 / 99.7 s, engine 77.9 / 63.9 s (CPU 106-112 -> 70-81 s);
  --tree --json wall 103.7 -> 75.9 s. ~1.5x only: the AI model (4 AI calls per engine step here) and prove.js dominate.
- Regressions: test.js 58/58 with the engine off (232 s); brawly.line native (8,634 runs on the engine, 0 fallbacks) and --json identical
  (7.3 -> 3.7 s); brawly_loop.line native (28,792 runs, 0 fallbacks) and identical (32.9 -> 26.7 s).

## --tree's replays on the engine (2026-11-29)
- `prove.js` `replay1` (the steps `--tree` replays to describe each edge and goal) used to call `run0` directly, so it always ran on JS. It now goes
  through `ENG.replay()`: the same eligibility as `run()` (plan, snapshot, fallback), with the full log on (ckStep flag 4, `RunHooks.fullLog`): the
  engine writes LOGX records for every line `tool/checker/tree.js` `readLog` reads (hooks.h `LogX`), and `js/logx.js` renders them as Showdown
  lines (shared with `diff.js`). Snapshot replays (the death traces' walks) stay on JS: the engine has no Showdown snapshot to give back.
- The lines and where they come from: `|move|` with its target (`Pokemon.toString()`: `p1: X` once inactive, `null` without one) and
  `[from] <sourceEffect.fullname>` (locked moves, Pursuit's switch hit); `[miss]` / `[still]` / `[notarget]` go on the last move line
  (`attrLastMove`; `[still]` blanks its target); `cant` slp / par / frz / flinch / nopp; `-miss`; `-damage` / `-heal` with `getHealth` taken
  when written and `spreadDamage` / `heal`'s `[from]` / `[of]` rules (`[partiallytrapped]`, `[from] confusion`, `[from] drain|[of]`, Rest
  `[silent]`); `switch` with `details` and HP (`[from] U-turn`); `-status` from the statuses' `onStart` (`[from] ability|[of]`, sleep
  `[from] move`); `-curestatus` (`[msg]`, frozen thawed by a defrost move `[from] move`); `-boost` / `-unboost` (including the 0 lines at +6 /
  -6, `[from] item: Weakness Policy`); `-enditem` of Knock Off, Incinerate, Bug Bite, gems and Rindo's `[weaken]` (eat / use were LOG records
  already); confusion's `-start`; every `-fail` and `-immune` site (the places that counted `logImmune` / `logFailHeal` for rnbmod's
  last-move-failed flag mark most of them).
- The battle events (2026-12-20, the editor's "Your Tailwind ends."): `LX_END` (the `-end` of confusion, Substitute, Encore, Disable, Bide
  in its onBeforeMove, a partial trap with `[partiallytrapped]`), `LX_START2` (`-start` of Encore, Disable, Bide, Curse, Flash Fire, Smack
  Down, Focus Energy but `[silent]` from Psych Up / Transform), `LX_ACTIVATE` (confusion, Protect / Spiky Shield, Endure, Focus Band, Quick
  Claw), `LX_ABILITY` (Sturdy's hold), `LX_SIDEEND` (screens and Tailwind from `removeSideCondition`, whatever removes them; hazards from
  Rapid Spin with `[from] move|[of]`, Toxic Spikes absorbed with `[of]`), `LX_WEATHER` (set, ability `[from]|[of]`, `[upkeep]` at the field
  residual, `none` on clear), `LX_MEGA`, and `cant` for Queenly Majesty. Belly Drum / Anger Point boosts render as `-setboost` (battle.js
  boost()). `diff.js --log`, 600 walks each: the Brawly fixture 22,031 steps, `RNB_FIX_RANDOM` 21,075 steps, with `RNB_FIX_MEGA` too:
  0 mismatches.
- In normal runs nothing changes: no LOGX records, and the move / switch LOG records stay as they were (they are skipped only in full mode).
- Checks: `RNB_ENGINE_LOGCHECK=1` (each engine replay also on JS, `readView` = the fields readLog reads, plus the rest of those lines' text):
  brawly2 3,829, roxanne 9,239, brawly_loop 650, brawly2_order 341, brawly 190 replays, 0 mismatches, 0 text differences. `diff.js --log`
  (state, dice and the readLog lines of every step): Brawly default 500 walks / 18,087 steps / 71,669 lines; brawly_loop party 17,825 / 70,888;
  brawly2 party 18,587 / 73,965; Roxanne 16,399 / 62,253; Roxanne coverage box 9,747 / 36,593; mirror 20,333 / 79,471: 0 mismatches.
  `--tree --json` engine on vs off: identical on the five plans; the editor flow (cold, same, edit late, edit mid, back): identical to cebbf599.

## --tree's death traces on the engine: walk tokens (2026-11-29)
- A trace (`tree.js` traceOf) is a walk of snapshot replays: each step replays from the snapshot the step before returned. From a step the tree
  reads `feasible`, `key`, `dead`, `hp`, the log (readLog) and whether there is a next snapshot; the snapshot itself is only the next step's input.
  These replays stayed on JS (the engine has no Showdown snapshot to return): ~4.5 ms each, ~2,400 on brawly2's late edit.
- Now a step the engine runs ends with `ENG.tokSave` instead of `SN.snapshot`: a token string `\x01W` + id (28) + JSON {r: the walk's root
  snapshot id, s: the steps from the root, each [hp, tape, action, roll values]} + `\n` + the engine state after the step (`ckSave`: the Battle's
  bytes, trivially copyable, ~15 KB, as latin1). The next step's `open()` loads it (`ckLoad`) with the root's static data (`prep` of the root
  snapshot), on whichever worker gets it. prove.js `replayMany` sends a token's replay in its root's group (the root snapshot goes to each worker
  once); the main thread keeps the roots of the request (`WROOT`): a walk's first step, and any step that ran on JS. The token's id (root id +
  steps) is its content id (`snapId`), so caches keyed by the start state (the replay cache, the AI's) work as for snapshots.
- A step the engine cannot take from a token (a fallback) runs on JS from the same steps made again on JS from the root (prove.js `tokSnapJS`);
  from there the walk goes on from that JS snapshot, which becomes a root.
- Equivalence: the engine state after a step must be the state the engine would make from the JS step's snapshot. The check
  (`RNB_ENGINE_LOGCHECK=1`) compares both, per walk step, besides the replay itself: `ckDump` of the token's state vs `ckDump` after `prep` of the
  JS step's snapshot (stateToJson), and it returns the engine's replay so that the walk goes on from tokens.
- Checked: brawly2 762, roxanne 43, brawly_loop 34, brawly2_order 556, brawly 162 walk steps, and the editor flow's two edited brawly2 lines
  3,138 + 474: 0 replay mismatches, 0 state mismatches. `RNB_ENGINE_TEST_FALLBACK=3` / `7` (forced fallbacks, up to 236 token steps on JS per run):
  the trees identical to the engine off. The first version kept the roots in an LRU of 32; forced fallbacks made enough roots to evict live
  ones (replays with no root -> errors -> other traces): the roots now live for the whole --tree request.
- Time (brawly2 editor flow, tree phase CPU): cold 8.9-9.3 -> 4.5-4.8 s, late edit 17.4-17.7 -> 4.0-4.1 s, mid edit 14.0-14.7 -> 10.8-12.5 s
  (its tryAt); a snapshot replay 4.1-4.6 ms -> 0.6-0.8 ms.

## The per-run glue of prove()'s search: native dice, a diffed view, shared states (2026-11-29)
- Where the glue went (brawly2 late edit, worker profile + macOS `sample` of the server, 113k runs, 42% AI-odds probes): the facade step
  (`FBattle.choose`) 7.2 CPU-s, of which native 5.1, and 46% of that native time was C++ exception unwinding: a probe stops at the die after
  the AI's pick, `choose()` throws a Stop inside the dice callback, and the JsAbort it becomes walks the engine's frames through libunwind,
  whose per-frame dyld lookups take a lock all ten workers contend for (~70-120 us per probe, 32.5k probes). Then `refresh` (2.0 s, the
  per-int compare of all 12 mons' view blocks), `prep` of new snapshots (978 x 1.9 ms: JSON.parse 0.4, Showdown restore 1.0, toState and
  stringify 0.2, ckReg 0.35; each snapshot is prepped by 3-4 workers), the dice callbacks themselves (~0.5 s) and run0's tail.
- Native dice: `open()` hands the run's tape, roll values and probe position to the engine (`ckTape`); `ckDie` resolves each die as
  `choose()` does (the tape entry, else roll -1 / 0 past it; a roll range takes its roll value or its low end) and writes an O_DIE record;
  `drain()` makes the REC entry `choose()` would have pushed (labels, weights). At a die `choose()` would throw at (the probe position, a value
  out of range) the engine copies the Battle (the state at that die), detaches the hooks and lets the step finish on an empty tape (dice 0,
  no output), then puts the copy back and returns status 4; JS asks `choose()` for that die, which throws the very Stop / Error and sets
  PAT / PROBED. No exception crosses C++ any more. RND runs (and a binding without the tape getters) keep the callback; `RNB_ENGINE_JSDICE=1`.
- View: `ckView` keeps the last view it wrote and marks per mon the field groups whose ints changed (species/max HP, HP, status, boosts,
  items/ability, flags, types, moves, volatiles); `refreshMon` rewrites only those (a facade mon seen first gets all). No more `delete` on
  facade objects (it turned them into dictionary-mode objects).
- States made once per process: `ckShare` / `ckShared` keep a snapshot's engine state and the facade's static data (plain JSON, checked to
  round-trip exactly) under the main thread's content id; and the worker whose JS run made a step's next snapshot (prove.js `repOut`) builds
  it right there from the fast-restore template it already has (`preload`), before the step's tasks reach the other workers.
- prove.js: probe runs skip the structure key, the step events, the end-of-run fieldReads and `eq` (their callers read rec, a, hpr, aic).
- Checked: shadow (every engine run also on JS, results and AI inputs compared) --tree brawly 20,905 / brawly_loop 41,292 / brawly2_order
  16,571 runs and --json brawly2 267,994 runs: 0 mismatches, with the replay and walk checks (190 / 650 / 341 replays, 157 / 30 / 687 walk steps)
  clean; --tree and --json identical engine on vs off on brawly2, roxanne, brawly_loop, brawly2_order, brawly (and engine off identical to
  before); forced fallbacks (`RNB_ENGINE_TEST_FALLBACK=3` / `7`, up to 149k) identical; test.js 84/84 off and on; this branch's own older
  prove.js (the callback path) identical on vs off, shadow 0 mismatches.
- Time (brawly2 editor flow, prove() process CPU, 3 alternating rounds on a loaded machine): cold 116.8/119.4/115.8 -> 106.5/106.4/104.3 s
  (-10%), late edit 41.7/42.8/41.4 -> 37.4/35.4/36.0 (-14%), mid edit 8.96/8.94/8.22 -> 8.11/7.27/7.88 (-11%); prove() wall late edit -17%.
  In the late edit's workers the facade step went 7.2 -> 2.0 CPU-s (native 5.1 -> 1.1) and `open` 3.0 -> 1.6 (prep 1.8 -> 0.3); what is
  left of the run is mostly the AI (~15 CPU-s), GC, the JS runs that make each step's next snapshot, and the engine's own roll tables.

## Phase 5: whole runs on the engine (2026-11-29)
- Where a run's JS went (57306911, brawly2 late edit, 110,926 runs): every run = the case's fixed act + one turn-start AI decision (a cache
  hit 74% of the time) + native steps (+ an AI send-in in 2% of the late edit's runs, 20% of cold, 41% of the mid edit's); 41% of the runs
  were probes (the AI's odds at another HP corner, flow()'s probe tasks). About 80 us of JS per engine run: the AI's cache-hit path (sim.js
  aiMoveChoice's state + scoreMovesLazy + model key + choose) ~14 us, the facade steps ~7, open ~5, run0's setup and tail ~12, the policy ~3,
  plus GC.
- Lean pick (`leanMove`): when the AI's turn-start answer is cached (prove.js model()'s key and lookup, through `modelPeek` / `peekKey`) and the
  hard-switch block's first gate shuts on the lowered scores alone (ai.js hardSwitchPossible with stand-ins that throw if it reads more), the
  facade makes aiMoveChoice's choose() call (its weights, label and mv) and returns its move (sim.js sameMove's index) itself; a miss, an open
  gate or a Perish Song count go through aiMoveChoice before any die. The p2 choice no longer refreshes the view before p1's.
  `RNB_ENGINE_NOLEAN=1` off; `RNB_ENGINE_LEANCHECK=1` makes every pick both ways and compares.
- The AI's turn-start odds without a run (`turnOdds`, `turnPick`): per snapshot and act, the turn facts (a plain turn start: both sides on
  move requests, no Perish Song, p1's choice from the act by sim.js toChoice, run0's start fieldReads); at an HP point the answer's key is
  open()'s HP and prove.js hpk(). aiOdds at the first pick (w, n, a, hpr, aic and the next die: both choices stepped on the engine from the
  start state with the tape [v] and the probe at 1) and flow()'s probe tasks with an empty tape (the pick's odds) are answered without a run,
  counted as the run would be. `RNB_ENGINE_ODDSCHECK=1` runs every answer too and compares.
- Whole runs (`native`): at a plain turn start with the answer cached, run0 asks the engine for the whole run: ckOpen at the HP point, the
  case's act taken as the policy's first call takes it (prove.js `takeFact`: lazyCtx + planMove's bookkeeping), the AI's pick as the lean
  pick, both choices stepped at once, one facade refresh at the end; a send-in before our next choice goes on through drive(). prove.js's
  run0 tail (`runTail`) is shared by the native, facade and JS paths; the run's battle (`BAT`) is the facade from the start (labels, the
  send-in odds keys and the AI's send-in code read it). Off for snapshot runs, --tree's replays and walks, a probe of the first pick, doubles,
  --merge-picks, shadow mode. `RNB_ENGINE_NONATIVE=1` off; `RNB_ENGINE_NATIVECHECK=1` runs every native run on the facade path too and
  compares the results (the facade's are used).
- A turn-start answer that is not cached is computed first (prove.js `aiTurn`: the facade at the HP point, sim.js aiMoveChoice up to its
  pick, with the probe at position 0 so choose() throws its Stop there, every prove.js global it touches saved and restored); the run, the
  odds or the probe pick then go on natively. `RNB_ENGINE_NOAITURN=1` off; STAT aiTurnMiss counts a retry that still misses (0 so far).
- Cheaper on the way: the turn facts keyed by the snapshot string, then the act (the old key, act + snapshot, re-hashed 50-100 KB per call:
  0.7 CPU-s per late edit); per cached answer (a WeakMap: answers never change once cached) its sorted labels, weights, label texts and the
  gate's verdict; the turn's move choices cached; corners() without intermediate arrays (the late edit's biggest allocation site); mons() of
  the facade is its monsByIdx (team order by construction); repOut describes the next snapshot from its fast-restore template (descOf only
  reads; restoreFast copied it).
- Checked at each increment on brawly2, roxanne, brawly_loop, brawly2_order and brawly: --tree --json and --json identical engine on vs off
  and vs line-10x-engine 57306911; LEANCHECK + ODDSCHECK + NATIVECHECK --tree 0 mismatches (brawly2: 251,709 picks, 43,262 answers, 247,789
  native runs compared); shadow 0 mismatches (brawly, brawly_loop, brawly2_order --tree, brawly2 --json 265k runs); forced fallbacks 3 / 7
  identical; test.js 84/84 off and on; both editor flows identical request by request; this branch's own older prove.js identical on vs off
  (its binding has none of the new hooks: the paths stay off).
- Share (--tree): 98% of brawly2's runs and 99% of roxanne's are whole native runs; 24k turn-start answers per brawly2 --tree computed
  through aiTurn, every retry a hit.
- Time (editor flows, line-fast-ai 478e8b71 vs phase 5, alternating rounds, identical outputs): prove() CPU brawly2 cold 68.2 -> 54.2 s
  (-21%), late edit 21.7 -> 17.4 (-20%), mid edit 3.46 -> 3.14 (-9%); roxanne cold 160.1 -> 118.9 (-26%), late 26.4 -> 21.8 (-17%), mid
  69.4 -> 53.3 (-23%). Request wall: brawly2 cold 10.3 -> 8.7 s, late 3.44 -> 3.22, mid 1.50 -> 1.49 (its wall is the tree phase's option
  steps); roxanne cold 21.3 -> 17.4, late 6.8 -> 6.6 (tree phase 1.8 s, serial steps), mid 9.0 -> 7.9.
- Left (brawly2 late edit, ~15 worker CPU-s): the JS runs that make each step's next Showdown snapshot (repOut, ~2.4 s, and serial between
  steps), the AI's computes at new HP corners (~20k per late edit, ~2.3 s + its native part), GC (~2.2 s), the native run itself (~1.9 s,
  engine C++ ~1.1 of it), pop's own JS (~1.2 s), runTail (~0.8 s), --tree's replays (~0.8 s). A send-in in the middle of a native run still
  goes through sim.js aiSwitchChoice on the facade (the mid edit's ~1 s).

## a4_roxanne: Poison Point, Clear Smog, multi-hit ranges (2026-11-29)
- The planner's Roxanne plan (`v2/evals/planner/runs/a4_roxanne`; ours Hitmonlee, Linoone-Galar, Seadra, Octillery, Huntail, Breloom) ran on JS:
  `a:poisonpoint onDamagingHit`, `m:pinmissile variable multihit`, `m:clearsmog onHit`. All three on our side (Seadra: Poison Point + Clear Smog;
  Linoone-Galar: Pin Missile).
- Poison Point = Flame Body with psn (abilities.js: contact, `randomChance(3, 10)`: a 'chance' die the checker labels "<move> 3/10", then the
  attacker's `trySetStatus('psn', target)`). Clear Smog's `onHit` clears the target's 7 boosts (`clearBoosts`; the `-clearboost` line is not
  one tree.js readLog reads; rnbmod puts clearsmog in its scripting-battler model, which only Kee / Maranga read: refused fights).
- Multi-hit ranges (battle-actions.js hitStepMoveHitLoop): [2, 5] in gen 5+ is `battle.sample([2x7, 3x7, 4x3, 5x3])` = `prng.random(20)`: one
  'die' of 20 ('die v/20'), drawn at the start of the loop as the JS draws it; other ranges `random(lo, hi + 1)`; Loaded Dice's extra dice as the
  JS (its holders, and Skill Link's, are refused by capcore.js CORE anyway). The capability check no longer refuses a range.
- Checked: capability OK; diff.js with that party 600 walks / 18,037 steps (Clear Smog 345, Pin Missile 328, Poison Point onDamagingHit 1,146)
  and 400 walks / 12,039 steps with `--log` (46,099 readLog lines), 0 mismatches; shadow --json 746,994 runs 0 mismatches; NATIVECHECK +
  LOGCHECK --json 687,905 native runs, --tree --json 694,673 native runs + 3,921 replays, 0 mismatches; --json and --tree --json identical to
  line-planner 16c6e0f8's JS; the other plans (edward, matt, brawly_loop, brawly2_order, brawly, brawly2 json + tree, roxanne tree) identical.
- Time (eps 1e-3, 6 workers; JS = line-planner, loaded machine): --json 167 s wall / 931 CPU-s -> 16.7 s / 72; --tree --json 453 s / 1,220 ->
  16.3 s / 75.
- The plan file is being edited in the main checkout: compare against references made from the same copy (the first gate run here used a
  newer copy and every output differed from the references, while engine, shadow and the rechecks agreed with each other).

## Engine coverage for the planner's eval fights (2026-11-29)
- Survey (`~/Documents/claude-docs/line-10x/survey/`: `survey2.js` = checker_run.js partyProblems on line._p1 / _p2, `greedy2.py` the port order)
  over the 101 `.line` plans in `v2/evals/planner/runs` (77 at `runs/<run>/`, 24 drafts in `old/` and `scratch/`; no JSON rule plans: the
  `112-charlotte_*`, `116-claude_*`, `117-bernie_*`, `eval-edward-wg_*` runs are step1.js chain scripts). At depth 2: 9 run on the engine, 31 are
  doubles (Rhett & Marcos, Brandi & Aisha, Gina & Mia), 37 singles are refused: Lass Tiana 23, Cool Trainer George 7, Leader Roxanne 2 (f, f2:
  Strong Jaw only), Collector Edwin 2, Cool Trainer Mary 1, Psychic Edward 1, Fisherman Claude 1.
- 99 of the 101 files no longer parse (`else steer`: "else isn't part of Line any more"); only a4_roxanne and rhett_u do. They are fights and
  parties, not checkable plans: the gates use copies without the `else steer` line (the same meaning now) and with a relative `box:`.
- Lass Tiana is not an enumeration fight: both foes use Metronome, a 658-way die per call, so plain prove's enumeration overruns its 30 s budget
  and the report is sampled fights on the plain JS sim (sample.js); every Tiana output in the run says so. The engine refuses 290 of the 658
  Metronome moves anyway.
- Strong Jaw (abilities.js: a bite move x1.5 base power): Leader Roxanne's f and f2 (Drednaw: Bite, Ice Fang) run on the engine. diff.js with
  that party 600 walks / 17,727 steps (Strong Jaw 1,311 calls, 630 boosts) and 200 with `--log`, 0 mismatches. Times (eps 1e-3, 6 workers,
  loaded machine): f --json 480 s wall / 2,915 CPU-s -> 38.3 s / 184, --tree --json 428 s / 2,811 -> 57.5 s / 213; f2 --json 520 s / 3,526 ->
  50 s / 242. Outputs identical engine on vs off; NATIVECHECK + LOGCHECK 3.46M (f json), 3.47M + 6,139 replays (f tree), 4.23M (f2 json) native
  runs, shadow 3.61M (f) and 4.43M (f2) runs: 0 mismatches.
- f2 is at V8's default heap limit: the JS --json dies with "heap out of memory" after 535 s (main thread 4 GB; 9 GB finishes), and --tree
  --json dies on both paths (JS and engine; 9 GB finishes). prove_client starts the server with the default old space, so the editor and the
  planner cannot check f2's tree today; the engine's --json does finish at the default heap.
- Batch 2, Collector Edwin (edwin_line1 a4style, edwin; scratch/x too). Ported: Vital Spirit (Insomnia's handlers under its own name), Keen
  Eye (onTryBoost removes another mon's accuracy drop, with `-fail|X|unboost|accuracy|[from] ability: Keen Eye` unless the effect has
  secondaries: a new LX_FAIL mode; onModifyMove sets ignoreEvasion, which rnbmod's ROM accuracy reads), Sturdy (onTryHit: an OHKO move is
  `-immune`; onDamage: a move's hit from full HP leaves 1 HP; it leaves capcore.js CORE: its by-id uses are rnbmod's doubles spread-KO check and
  ai.js), Blaze, Thick Fat (onSource ModifyAtk / SpA), Charcoal / Mystic Water / Miracle Seed (4915/4096), Sitrus Berry (Oran's code with
  baseMaxhp / 4), Eruption / Water Spout (bp = max(1, floor(bp x hp / maxhp)); rnbmod's HP cut is a doubles spread rule), Super Fang (getDamage
  returns max(1, floor(hp / 2)) after the immunity check; Weakness Policy skips damageCallback moves).
- Recoil (battle-actions.js hitStepMoveHitLoop, after faintMessages): rnbmod calcRecoilDamage = the ROM's max(1, floor(dealt x n / d)), [33, 100]
  = 1/3, Chloro Blast keeps round(maxhp / 2); then EmergencyExit as the JS. With it the R&B berry hold (rnbmod S160 / S181 / S295): a recoil
  move's action holds every active mon's berries (and calcRecoilDamage again; Rock Head: no hold); eatItem refuses a held mon except a resist /
  damaging-hit / after-move item and a hit target's HP berry; the next action's prologue clears the holds and a residual action runs Update
  first when berries were held; Iron Barbs / Rocky Helmet / Rough Skin hurting the attacker during its own recoil move ends its hold and checks
  its berry. clearVolatile no longer clears the hold (the JS never does). Flare Blitz stays refused: rnbmod S135 thaws a frozen target before
  its burn roll, not ported.
- The used-moves rule (checker_run.js partyProblems): our side only ever uses the moves the plan's actions name (prove.js caseAct: a named
  move that is not usable is an error, never another move), so our other moves no longer block a fight, unless a used move of ours calls
  others (Sleep Talk, Assist, Metronome, Copycat, Mirror Move, Me First, Nature Power) or a foe has Transform / Imposter. tryAt (the tree's goal
  options) forces every usable move of ours, and in one step runs every option under one option's plan (prove1 from.multi), so eligible()
  also checks each run's forced action (P.FACT 'move X'): a move the engine lacks runs on JS. Edwin's parties carry Whirlwind and Payback
  (Pidgeot, Conkeldurr) that no plan uses. diff.js takes RNB_FIX_USED (the plan's moves) for the player's walk choices.
- Checked (out/cov2): edwin a4style, edwin, scratch/x and edwin_goal (edwin without Pidgeot's two Air Slash catch-alls, so the tree's goal is a
  Pidgeot spot and its options try Whirlwind): diff walks with each plan's moves 600 + 200 `--log`, 0 mismatches; --json and --tree --json
  identical engine on vs off; NATIVECHECK + LOGCHECK and shadow clean. edwin_goal's tree with the forced-action pre-check: 16 runs go to JS up
  front; with RNB_ENGINE_NOFACT=1: 13 runs fall back from the choose guard; both identical to JS. Synthetic walks (recoil users with Sitrus /
  Oran on both sides, Sturdy, Vital Spirit vs Spore, Keen Eye vs Octazooka and vs Sand Attack): 0 mismatches. Existing plans identical, test.js
  84/84 off and on. These fights are small: edwin --json 6.5 s on JS, 3.9 s on the engine.
- Batch 3, Cool Trainer Mary (mary_line2/mary; its foes all have No Guard). Ported: No Guard (onAnyInvulnerability -> 0, onAnyAccuracy ->
  true for a move by or at the holder, else the accuracy back; it leaves capcore.js CORE: rnbmod's by-id use is Memento's semi-invulnerable rule),
  Leftovers (1/16 at its ROM end-of-turn slot, already in the residual order; rnbmod's Pickpocket repeat needs Pickpocket, refused), Persim
  (confusion) and Rawst (burn) berries, `ignoreDefensive` (Sacred Sword: the defender's boosts count 0). Head Smash is recoil (batch 2).
  Checked (out/cov3, on the merge of line-10x-engine b5ef1e26): mary's diff walks 600 + 200 `--log`, 0 mismatches; --json and --tree --json
  identical engine on vs off; NATIVECHECK + LOGCHECK and shadow clean; a wider Mary walk (every move of ours but Whirlwind and Payback) 500 walks
  / 11,701 steps, 0 mismatches (No Guard 8,336, Leftovers 1,001 heals, Persim 165, Rawst 18, Head Smash 404, Sacred Sword 411); edwin identical
  again; existing plans identical; test.js 84/84 off and on.
- Batch 4, Psychic Edward (edward_line1/edward). Ported: Guts (x1.5 Atk with a status; its burn exception was already in modifyDamage),
  Simple (ChangeBoost doubles every boost), Assault Vest (x1.5 SpD; DisableMove disables its holder's status moves but Me First, at the turn
  start as Showdown's nextTurn does), Black Glasses / Never-Melt Ice (4915/4096), `overrideOffensivePokemon: 'target'` (Foul Play: the target's
  Atk and boosts, statUser = the user; the ModifyAtk event stays on the user, as getDamage does) and `overrideDefensiveStat` def / spd (Psyshock).
  `overrideOffensiveStat` (Body Press), `selfBoost`, `slotCondition`, `pseudoWeather`, `smartTarget`, `multiaccuracy` stay refused.
  Checked (out/cov4): edward's diff walks 600 + 200 `--log` (its plan names only Night Slash and Ice Shard), 0 mismatches; --json and --tree
  --json identical engine on vs off; NATIVECHECK + LOGCHECK and shadow clean; a wider Edward walk (every move of ours but Dig, Whirlwind and
  Jaw Lock) 500 walks / 6,811 steps, 0 mismatches (Guts 94 boosts, Simple 409 ChangeBoost calls with Calm Mind 319, Assault Vest SpD 39 and
  DisableMove 1,148, Black Glasses 429, Never-Melt Ice 82, Foul Play 247, Psyshock 257, Take Down 507, Double-Edge 49); edwin and mary identical
  again; existing plans identical; test.js 84/84 off and on.
- Coverage now (the snapshot's 77 depth-2 plans, the used-moves rule): 15 on the engine (Brawly, a4_roxanne, Roxanne x9, Edwin x2, Mary, Edward),
  31 doubles, 31 singles refused: Lass Tiana 23 (Metronome, Unburden, Own Tempo, Natural Cure, Berry Juice; sampled fights anyway), Cool
  Trainer George 7 (Protect on the AI side with rnbmod's romAiProbe, Grassy Surge's terrain, Magic Guard and Black Sludge (core-coded),
  Regenerator, Natural Cure, Punk Rock, Steadfast, Flare Blitz's thaw, Jaw Lock, Payback, Muscle Band, Wise Glasses, Poison Barb), Fisherman
  Claude 1 (Toxic Spikes (side), Baton Pass, Substitute, Protect / Detect + romAiProbe, Sleep Talk, Explosion, Liquid Ooze (core-coded), Static,
  Mega Launcher, Reckless, Muscle Band, Wise Glasses). Of the 24 drafts, 11 run on the engine (Mary's old/ x10, Edwin's scratch/x).
- Static (abilities.js onDamagingHit: a contact move gives its attacker a 3/10 paralysis; Flame Body's and Poison Point's code; rnbmod leaves it
  alone): Caitlin's brawly (her live file, bench/brawly_live.line: Flaaffy) was refused for it alone and ran on JS. Checked (out/cov5s, on
  line-10x-engine 53ddfb2c): AI-side Static (Pikachu, Electabuzz, Mareep) vs a contact-heavy party 600 walks / 18,595 steps (Static 4,853 calls,
  535 paralyses) + 200 `--log`; brawly_live's walks with its plan's moves 600 / 19,478 steps (Static 1,366 calls, 289 paralyses) + 200 `--log`;
  0 mismatches. brawly_live (a copy without its `else steer` line) --json and --tree --json identical engine on vs off; NATIVECHECK + LOGCHECK
  354k (json) and 380k + 3,346 replays (tree) native runs, shadow 401k runs: 0 mismatches. Times (eps 1e-3, 6 workers, loaded machine): --json
  79.9 s wall / 434 CPU-s on JS -> 7.9 s / 45 on the engine; --tree --json 59.7 s / 427 -> 8.6 s / 50. Existing plans identical; test.js 84/84
  off and on.
- Capability holes (2026-11-29; this replaces capcore.js's temporary GUARD from c43f4a11): the check passed some fights with mechanics the
  engine lacks, so its answers there were silently wrong or crashed (brawly2 with Masquerain's Gust as Thrash: "tape index out of range").
  (1) A move's self volatile was not checked: Outrage, Thrash, Petal Dance and Raging Fury passed although c:lockedmove is not ported (no lock,
  no 2-3 turn die, no fatigue confusion). (2) JSON.stringify dropped the functions inside secondaries and self: Tri Attack, Anchor Shot, Spirit
  Shackle, Eerie Spell, Alluring Voice, Burning Jealousy, Dire Claw (secondary.onHit) and Sparkly Swirl (self.onHit) passed with them unported;
  export.js now lists them (subCallbacks) and the check refuses them; Baddy Bad / Glitzy Glow's self.sideCondition is unmodelled data. (3) Toxic
  from a Poison type never misses in gen 8 (hitStepAccuracy, any way the user is Poison: Protean, Reflect Type...); the engine rolled it.
  The audit of export.js against the patched dex found more: callbacks named like a callback's Priority were dropped as meta, so Gale Wings,
  Triage, Grassy Glide (onModifyPriority), Quick Draw, Stall, Lagging Tail and Full Incense (onFractionalPriority) passed unported (an Order /
  SubOrder key stays meta even with no callback: onResidualOrder orders a duration's end; a Priority key is meta only beside its callback, so
  onSwitchInPriority with no onSwitchIn is now a refusal: the engine's SwitchIn order ignores it); any other function an effect carries is a
  callback now (rnbmod's Kee / Maranga __rnbFire); an ability's / item's own condition is refused (Flash Fire, Unburden, Zen Mode,
  Protosynthesis, Quark Drive, Micle Berry, Metronome: the engine has no volatile of that kind); Gigaton Hammer / Blood Moon (cantusetwice:
  runMove's hint, endTurn's disable) and Spectral Thief (stealsBoosts) are refused. Not a hole: species callbacks (Zacian / Zamazenta
  onBattleStart: the checker's states start after the battle start). Counts over the 445 trainers: Outrage family 15, Tri Attack 10, Anchor
  Shot 3, Burning Jealousy 3, Spirit Shackle 2, Triage 2, Quick Draw 2, Gale Wings 1, Lagging Tail 1, Grassy Glide 9 (none of the 9 trainers
  that pass, none of the covered plans).
  Checked (out/cov5h, out/cov5h2): before the fix the engine answered three synthetic plans differently from JS (Bagon's Outrage, Porygon's Tri
  Attack, Zubat's Toxic vs Tuber Lola: loss 0.9805 JS vs 0.9987 engine, 0.9712 vs 0.9729, 0.9992 vs 0.9989); a diff walk with Gale Wings,
  Triage, Quick Draw, Stall and Lagging Tail mismatched 60 walks of 60. After it: Outrage and Tri Attack are refused and fall back (json and
  tree identical to JS), Toxic runs on the engine identical to JS (json and tree), Poison-type Toxic walks 600 / 7,365 steps 0 mismatches;
  the Thrash brawly2 copy is refused up front (json and tree identical to JS, no crash); Caitlin's a4, roxanne, brawly and brawly2 still on
  the engine and identical; existing plans identical; test.js 84/84 off and on.
- Toxic vs semi-invulnerability (gen 8; the Poison-type Toxic fix above covered accuracy only): hitStepInvulnerabilityEvent gives a Poison
  type's Toxic a hit without running the Invulnerability event (rnbmod keeps that step), so it hits a mon mid-Fly / Dig / Dive / Bounce /
  Phantom Force; the engine ran the event. stepInvulnerability now skips it the same way (the user's types now, as in accuracyOne). No accepted
  fight changes: the engine implements no semi-invulnerable condition (those moves are refused; its one Invulnerability handler, No Guard's, is
  a hit), so the event never made Toxic miss there. A snapshot can't hand it such a mon either: a JS state mid-Fly was never run wrong
  (Battle::choose refused the locked move, "engine unsupported: a move the engine lacks", so the run fell back), and now the snapshot check
  refuses up front any state with a volatile whose condition the engine lacks (convert.js problems with the addon -> capabilityVolatiles ->
  volatileProblems: fly, dig, twoturnmove, mustrecharge, lockedmove, choicelock...). The id resolves as Showdown's conditions.getByID does (a
  condition, else a move's condition, an ability's, an item's), so the Metronome item's volatile is not taken for the Metronome move's (which
  has none: it passed). Live starts carry no volatile but confusion. The volatiles that pass: confusion, flinch, trapper, partiallytrapped,
  roost, bide, helpinghand, pursuit, revivalblessing, rollout, smackdown (and the statuses' ids).
  Checked (out/cov5t, out/cov5t2): diff.js --js-first 1 (new: the first steps run on JS only, not compared) from mid-Fly (Pidgeotto) and
  mid-Dig (Diglett) against our Zubat's Toxic: 300 + 300 walks, every one stopped at the locked move before (a refusal, never a silent
  difference) and every one refused at the state after; Poison-type Toxic walks 600 / 7,365 steps, Brawly fixture 300 / 10,737, mary and
  edward 1,000 / 18,512 (+ 300 `--log`): 0 mismatches; the Toxic plan's json and tree identical engine on vs off; Caitlin's four plans still
  entirely on the engine (no snapshot refused: snapIneligible 0) and identical; brawly_live bench identical (7.8 s json, 8.7 s tree);
  existing plans identical; test.js 84/84 off and on.
- rnbmod S203 after a snapshot restore (found through the Protect batch's synthetic tree; older than it): S203 (an all-instaswitch queue runs
  in battler order) is one of rnbmod's per-battle hooks (installActionHooks), which go in at a battle's first runAction; snap.js restore drops
  them (delete __rnbHooks), and the checker's JS restores a snapshot for every run. So a double replacement chosen right at a snapshot (both
  actives fainted at one end of turn: a send-in decision point) goes in speed order on JS, as commitChoices sorts before go() runs an action;
  later in a run, battler order. The engine always used battler order: the switch-in lines came the other way round (the tree's "X comes in;
  Y comes in") and the mons' ability / item effectOrder differed (a tie-break for same-speed handlers, so answers could differ too). The state
  now carries rnb.hooks (JS's __rnbHooks, convert.js toState); runAction sets it, ckLoad clears it (a walk step's JS side restores the step
  before's snapshot), and queueSort applies S203 only with it. None of rnbmod's other per-battle hooks acts between a restore and the first
  runAction (getActionSpeed's Custap re-check needs a move action mid-turn; speedSort's, runEvent's, eachEvent's and canSwitch's are residual,
  crit, weather and doubles drag only). diff.js --restore restores the JS battle before every compared step, as the checker's runs start.
  Checked (out/cov5r): --restore --log walks before the fix: Brawly 20 / 300, Mary 7 / 300, Edward 4 / 300, Toxic 3 / 300 walks with a
  mismatch, every one a double replacement's order (switch lines, abilityOrder / itemOrder); after: 0 of 1,200, and 0 of 1,200 without
  --restore (a JS battle that keeps its hooks: S203 applies). A synthetic plan with Toxic on both sides (synth_s203, Tuber Lola = synth set B:
  double replacements in its tree): before, --tree on the engine DIFF from JS ("Alakazam comes in; Crobat comes in") and LOGCHECK 2 replays
  bad; after, json and tree identical engine on vs off, NATIVECHECK + LOGCHECK 0 (64.8k native runs, 1,469 replays), shadow 0.
  Caitlin's four plans with NATIVECHECK + LOGCHECK: brawly_live json + tree, brawly2 json + tree, roxanne tree, a4_roxanne json + tree all
  identical, 3.5M native runs and 20,335 replays checked, 0 bad, no snapshot refused; existing plans identical; test.js 84/84 off and on.
- Protect / Detect / Endure and rnbmod romAiProbe (2026-11-29; the AI side's Protect family was refused because the engine skipped the probe):
  the stall counter (conditions.js stall: counter 3, x3 to 729, duration 2; onStallMove randomChance(1, counter), the checker's 'chance' die
  "Protect 1/3"; a failure deletes the volatile), moves.js protect / detect / endure (onPrepareHit: queue.willAct() && the StallMove event;
  onHit: the stall volatile; Defend Order shares them, its own condition is unreachable), the protect volatile's onTryHit (priority 3: a move
  with the protect flag is blocked, '-activate|X|move: Protect', NOT_FAIL; an Outrage lock in its first turn is reset), the endure volatile's
  onDamage (priority -10: a move's or confusion's KO leaves 1 HP), hitStepBreakProtect (Feint, Hyperspace Hole remove the protection
  volatiles, '-activate', and the stall counter). The R&B layer: sim.js e2e E-04 protectUses (the ROM's gDisableStructs.protectUses: moveUsed
  starts a use, addVolatile counts it when the volatile lands, clearVolatile resets), and at every AI move decision what sim.js aiMoveChoice
  does to the state before the AI reads it: rnbmod romAiProbe (ROM-DIFF C08: the AI's scoring bumps real toxic counters, ENDURE (AI above
  1 HP) and PROTECT (not Wide / Quick Guard, Crafty Shield; the foe not incapacitated) its own, ATTRACT the foe's; capped at 15; never with
  Magic Guard / Poison Heal) and romProtectUses' reset (a use whose volatile never landed). The engine makes those (ckAiProbe, romAiDecision)
  in drive, native, turnOdds and turnAnswer; partyProblems no longer refuses the AI's PROTECT / ENDURE / ATTRACT moves. Also Payback (x2
  unless the target came in this turn or still has its move queued), Muscle Band / Wise Glasses (x4505/4096 by category), Poison Barb.
  Not done (George's easy ones that are not easy): Magic Guard and Black Sludge (core-coded, with rnbmod patches), Regenerator (the
  Pokemon.heal hook), Jaw Lock (trapping). Still refused: King's Shield, Spiky Shield, Baneful Bunker, Obstruct, Silk Trap (their own
  conditions), Wide / Quick Guard, Crafty Shield, Mat Block (side conditions), the Attract move.
  Coverage (capability.js --survey, survey3.js): 80 trainers carry the Protect family; none is blocked by it now, none passes either (each
  lacks 1-17 other effects; Youngster Demetrius only Reckless, Team Aqua Grunt Museum #1 Black Sludge + Night Shade); still 9 of 445
  trainers pass; no planner plan newly covered (George: Grassy Surge, Magic Guard...; Claude: Toxic Spikes, Baton Pass, Substitute...).
  Checked (out/cov6, on ddad9164): walks with the Protect family on both sides (box_prot: Gliscor, Machamp@Leftovers, Ambipom@Sitrus Berry,
  Heracross@Focus Sash vs Alakazam@Persim Berry, Crobat@Black Glasses, Swampert@Lum Berry, Blissey, and swapped) and against the synthetic
  trainer (Tuber Lola = synth set A of /tmp/l10xD/synth_trainer.js: Crobat, Heracross, Alakazam with Protect / Detect / Endure and Toxic; ours
  Machamp@Muscle Band, Crobat@Poison Barb, Ambipom@Wise Glasses, Alakazam): 1,800 walks / 48,225 steps (Protect 9,008 uses, 5,699 hits
  blocked; Detect 4,305; Endure 3,617 uses, 494 saves; Feint / Hyperspace Hole 2,948 uses, 448 breaks; Payback 1,313) + 600 `--log` + 900
  `--restore --log`: 0 mismatches. synth_prot (that trainer, AI Protect / Endure + Toxic into them: romAiProbe): json and tree identical
  engine on vs off, NATIVECHECK + LOGCHECK 0 (89k native runs, 2,869 replays), shadow 51k 0; with the engine's probe skipped (a scratch
  toggle) json and tree differ from JS. Times (6 workers, load 12-17): --json 12.7 s wall / 77 CPU-s on JS -> 5.3 s / 27 on the engine,
  --tree --json 13.5 / 82 -> 5.9 / 29. The newly covered draft mary_line2/old/mary_g (Infernape@Wise Glasses): walks with its party 600 +
  200 `--log` 0; --json 30.4 s / 181 -> 8.9 s / 43, --tree --json 33.9 / 187 -> 7.9 / 43, identical; NATIVECHECK + LOGCHECK 0 (311k
  native runs, 2,443 replays), shadow 184k 0. brawly_live, Edwin's, Mary's and Edward's plans identical and still on the engine (stats
  every run: no fallback, nothing ineligible); synth_s203 identical, LOGCHECK 0; the goal-option guard as before; existing plans identical;
  test.js 84/84 off and on.
- Coverage batch 1 (2026-11-29; the one-effect trainer unlocks): Torrent, Swarm and Overgrow (Blaze's rule for Water / Bug / Grass), Reckless
  (a recoil or crash-damage move x4915/4096 base power; MoveData.hasCrashDamage now read), Mega Launcher (pulse moves x1.5), Fur Coat (Def x2)
  and Marvel Scale (Def x1.5 with a status; both breakable, and nothing here suppresses them: Mold Breaker is refused), Rough Skin (Iron Barbs'
  handler), Quick Feet (rnbmod's getStat('spe') replacement: x1.5 with any status before the stage, 'fnt' included, so a fainted Quick Feet
  mon's switch action is faster too; the ModifySpe callback itself is never called), Psych Up (the user takes the target's 7 stages; the crit
  volatiles it would also move cannot be on a mon here, and the run falls back if one is; rnbmod S263: Psych Up, Mirror Move and Poltergeist
  skip the Invulnerability event, latent until a semi-invulnerable condition is ported). rnbmod patches none of the others.
  Checked (out/cov7): walks against the 10 trainers they unlock (200 each) and both-sides walks with the box_g1 mons (600 each way): on the
  4c75ad10 binary every set mismatched (25-187 of 200 per trainer, 593 and 590 of 600), on this build 0 of 3,200, also with `--log` and
  `--restore --log`; the both-sides counters (calls / acted) include Fur Coat 515 / 515, Marvel Scale 744 / 221, Mega Launcher 1,206 /
  1,206, Overgrow 1,089 / 222, Reckless 896 / 432, Rough Skin 1,185 / 555, Swarm 1,033 / 219, Torrent 1,666 / 286, Psych Up 145; Quick Feet
  alone (Youngster Joey vs Machamp, Breloom): 38 of 300 walks mismatched before (speed 94 vs 63), 0 after. synth_g1 (Tuber Lola = synth set
  C: Rough Skin, Marvel Scale, Psych Up, Reckless vs our Swarm, Mega Launcher, Quick Feet, Torrent): json and tree identical engine on vs
  off, NATIVECHECK + LOGCHECK 0 (96.9k native runs, 1,041 replays), shadow 62k 0; --json 16.6 s on JS -> 5.9 s, --tree 14.2 -> 7.7.
  Caitlin's four plans and the covered plans still entirely on the engine (no fallback, nothing ineligible or refused); existing plans
  identical; test.js 84/84 off and on. Capability survey: 19 of 445 trainers pass (9 before).
- Coverage batch 2 (2026-11-29): move.damage (Night Shade and Seismic Toss: the user's level; Dragon Rage 40, Sonic Boom 20): getDamage returns
  it after the damageCallback check, as Showdown does (no roll, no crit, no modifiers). Black Sludge with rnbmod's C09 / S206 loop: the item's
  onResidual heals a Poison type 1/16 and hurts anything else 1/8 (ROM case 3, ITEMS1); fieldEvent now wraps the Residual event as rnbmod's
  does: every active non-Poison holder (raw item, HP > 0) gets the rnbic5..rnbic17 volatiles first (addVolatile: effectOrder advances as on
  JS) and loses them after (no End), and each hurts 1/8 again at its ROM case (5, 7, ..., 17: interleaved with the holder's poison 6, toxic 8,
  burn 10, wrap 16 ticks; romEot), skipping a fainted holder, a lost item, a Poison type or an ignored item: up to 8 ticks an end of turn. The
  7 volatiles tie in Showdown's residual sort (order 28), so JS shuffles them (dice: 'die' 7, 6, ...) before rnbmod's ROM re-sort puts them
  back in case order; the engine makes the same dice. capcore.js no longer lists blacksludge as core-coded: its other id checks in rnbmod are
  Disguise's (refused), Kee / Maranga's battler tracking (refused) and rnbsludge2 (only with RNB_ITEMCHK_OFF).
  Checked (out/cov8): walks against Team Aqua Grunt Museum #1 (400) and both-sides walks with Black Sludge on Poison and non-Poison holders,
  Covet / Thief / Knock Off moving it, Toxic and Will-O-Wisp, Night Shade / Seismic Toss / Dragon Rage / Sonic Boom users (600 each way): on
  the batch 1 binary 351 / 400 and 600 / 600 mismatched (the first JS-only die is the rnbic shuffle), now 0 of 1,600, also with `--log` and
  `--restore --log`; the both-sides counters: Black Sludge damage 23,072 and heal 10,512 log lines (each tick has a split twin), ends of turn
  with all 8 ticks 901 and with 2-7 ticks 846, Night Shade 2,553, Seismic Toss 1,193, Dragon Rage 842, Sonic Boom 492, Covet 905, Thief 514 uses. synth_g2 (Tuber Lola =
  synth set D: Night Shade, Seismic Toss, Black Sludge on Snorlax and Skrelp, Thief): json and tree identical engine on vs off, NATIVECHECK +
  LOGCHECK 0 (87.8k native runs, 128 replays), shadow 42k 0; --json 11.7 s on JS -> 3.1 s, --tree 12.8 -> 3.3. synth_g1 still identical.
  Caitlin's four plans and the covered plans still entirely on the engine; existing plans identical; test.js 84/84 off and on. Capability
  survey: 20 of 445 trainers pass (Team Aqua Grunt Museum #1 added).
- Coverage batch 3a (2026-11-29): Life Orb with rnbmod's recoil rules. x5324/4096 damage (the ModifyDamage chain); after the move
  (AfterMoveSecondarySelf, which Sheer Force skips, as useMove does) 1/10 of the user's base max HP when the move was not a status move, hit
  someone else and the user is not being forced out, and rnbmod's wrapper finds a damagedMons bit: not an intercepting Pursuit (pursuit's
  onBeforeSwitchOut sets the battle's rnbPursuitIntercept around the hit, as rnbmod's __rnbPursuitIntercept), not Super Fang (S73: no
  adjustdamage; Nature's Madness, Ruination and the OHKO moves are refused anyway), and some damage dealt (S237: a 0-damage hit, Endure or
  False Swipe at 1 HP, gives none; the Substitute and Disguise hits that would count are refused, as are the S132 / S193 / S184 cases:
  Symbiosis, Wandering Spirit, Ice Face).
  Checked (out/cov9, cov9b): both-sides walks with Life Orb on Super Fang, Pursuit, Reckless, Sheer Force, Night Shade and multi-hit users,
  Endure at 1 HP and switches into Pursuit (600 each way): on the batch 2 binary 600 / 598 mismatched; scratch builds that drop one rnbmod
  rule each mismatch too (the Pursuit rule 81 / 91, Super Fang 184 / 159, zero damage 9 / 9); this build 0 of 1,200, also with `--log` and
  `--restore --log`; the both-sides counters: Life Orb damage boosts 11,705, after-move calls 12,108 (9,055 hurt), Pursuit intercepts 306,
  Endure activations 334, Super Fang 835 uses. synth_lo (Tuber Lola = synth set E: Life Orb Raticate (Super Fang), Scizor (Pursuit),
  Staraptor (Reckless), Nidoking (Sheer Force) vs our Life Orb Gengar (Night Shade) and Machamp): json and tree identical engine on vs off,
  NATIVECHECK + LOGCHECK 0 (51.0k native runs json, 53.4k tree, 707 replays), shadow 53k 0; on 2289a8ea's prove.js --json 10.6 s on JS ->
  3.1 s, --tree 10.4 -> 3.2. Caitlin's four plans and the covered plans still entirely on the engine; existing plans identical; test.js 84/84
  off and on. Capability survey: still 20 of 445 trainers (Life Orb is never a trainer's only missing effect).
- The environment rule (2026-11-29): planOK's ENVOK keeps the engine off for a plan whenever an RNB_* variable other than RNB_ENGINE*,
  RNB_PROVE* and RNB_BOX is set (rnbmod's rule switches, the forced branches). It now also passes the fixtures' RNB_FIX_* (engine/js/fixture.js
  and diff.js, which are not on prove.js's load path: an a4_roxanne --tree run with the engine on compiles 189-190 files per thread, none of
  them those two or anything else that reads RNB_FIX_*) and v2's session variables, which only its hooks read: RNB_FIGHT_DIR, RNB_HANDOFF and
  RNB_HANDOFF_TOKENS (plan_launch.sh exports them into every planner session, so a planner's checks ran on JS), RNB_FIXER and RNB_RUN.
  Checked (out/cov10): with the planner env and RNB_ENGINE=1, a4_roxanne json went to JS before ("RNB_FIGHT_DIR is set", 0 of 745,100 runs on
  the engine); now a4_roxanne json and tree, brawly2 tree and synth_lo json and tree (with RNB_FIX_* set too) run entirely on the engine and
  are identical to engine off, also through tool/checker/prove's server; RNB_SLUDGE8=1 (alone or with the planner env) and RNB_TOXPROBE_OFF=1
  still send the check to JS with the notice, identical to engine off; the editor's environment (RNB_PROVE_INTERACTIVE only) still runs on the
  engine (text and tree requests; the tree identical to engine off); existing plans identical; test.js 84/84 off and on.
- Coverage batch 3b (2026-11-29): Explosion and Self-Destruct. move.selfdestruct is read from the dex (1 'always', 2 'ifHit'; ifHit data is
  refused: Final Gambit, Healing Wish and Lunar Dance were refused anyway); an 'always' move faints its user in useMoveInner after TryMove,
  before the target check (gen 5+). rnbmod's rules: the onTryMove it gives both moves (inline, INLINE list) fails the move with no target
  before the user faints ([notarget], -fail, null; Showdown faints it first); C15: getDamage halves the target's RAW Def and SpD before the
  stages (storedStats >> 1 during getDamage: Iron Defense stages apply to the halved stat, Fur Coat / Marvel Scale after); the Pokemon.faint
  wrapper leaves an exploding user's side Retaliate timer pending (retalPending, the old `&& false`), and the next action's start makes it
  retal2 and 2 (the runAction prologue; the Residual's own case was already in). Its other Explosion rules touch only refused effects: Ice Face
  (S145 / S217), Damp, Emergency Exit / Wimp Out, S227's gBattleScripting.battler (Kee / Maranga), S210's absorbing abilities, a semi-invulnerable
  target, the doubles spread count. Misty Explosion and Memento stay refused (onBasePower, onTryMove). diff.js counts no-target uses.
  Checked (out/cov11): both-sides walks with Explosion / Self-Destruct users (Electrode, Sturdy Golem with Iron Defense, Weezing, Cloyster,
  Snorlax) into Fur Coat, Marvel Scale, Sturdy and Endure, Retaliate users after a faint (600 each way): the Life Orb binary refuses the move
  in all 1,200; scratch builds that drop one rule each mismatch (no-target 46 / 50, C15 514 / 513, Retaliate pending 242 / 230); this build 0 of
  1,200, also with `--log` and `--restore --log`; the both-sides counters: Explosion 2,357 uses (55 without a target), Self-Destruct 2,046 (45),
  Retaliate 2,755, Fur Coat 3,699, Marvel Scale 2,174 calls (636 boosted), Sturdy 3,789 (100 survived), Iron Defense 1,073. synth_boom
  (Tuber Lola = synth set F: Electrode, Sturdy Golem and Snorlax with Explosion / Self-Destruct and Retaliate vs our Fur Coat Furfrou, Marvel
  Scale Milotic and an exploding Cloyster): json and tree identical engine on vs off, NATIVECHECK + LOGCHECK 0 (38.9k / 40.6k native runs,
  1,514 replays), shadow 53k 0; --json 10.7 s on JS -> 4.5 s, --tree 18.0 -> 5.2 (load ~30). Caitlin's four plans and the covered plans
  still entirely on the engine; existing plans identical; test.js 84/84 off and on. Capability survey: still 20 of 445 (Explosion and
  Self-Destruct are never a trainer's only missing effect).
- Coverage batch 3c (2026-11-29): Body Press. move.overrideOffensiveStat is read from the dex ('atk' / 'def' / 'spa' / 'spd' / 'spe'; any
  other value stays unmodelled data): getDamage takes that stat and its stages from the attacker (crits still drop a negative stage), and the
  Modify event stays the category's (ModifyAtk), as Showdown reassigns attackStat before it: Eviolite's ModifyDef on the user does not raise
  the attack, Muscle Band does, and Fur Coat / Eviolite on the target apply to its defence as usual. No rnbmod rule touches it.
  Checked (out/cov12): both-sides walks with Body Press users (Sturdy Aggron, Bastiodon, Avalugg with Muscle Band, Eviolite Lairon) using
  Iron Defense, Cotton Guard, Screech and Leer, into Fur Coat, Marvel Scale, Shell Armor, Intimidate (600 each way): the Explosion build
  refuses the move in 1,198 of 1,200; this build 0 of 1,200, also with `--log` and `--restore --log`; the both-sides counters: Body Press
  7,843 uses, Iron Defense 6,930, Cotton Guard 2,127, Screech 2,062, Leer 2,525, Eviolite 2,772, Muscle Band 1,993, Fur Coat 4,759, crits
  14,671. synth_bp (Tuber Lola = synth set G: Body Press Aggron, Eviolite Lairon, Bastiodon vs our Fur Coat Furfrou with Screech, Intimidate
  Gyarados, Marvel Scale Milotic): json and tree identical engine on vs off, NATIVECHECK + LOGCHECK 0, shadow 0 (a small plan: 2-6k runs,
  JS and engine both ~5 s). Caitlin's four plans and the covered plans still entirely on the engine; existing plans identical; test.js
  84/84 off and on. Capability survey: still 20 of 445 (Body Press is never a trainer's only missing effect).
- Coverage batch 3d (2026-11-29): Thunder, Hurricane, Blizzard and Weather Ball run as their no-weather case. Their own onModifyMove /
  onModifyType read only the weather (Thunder and Hurricane never miss in rain and have 50% in sun, Blizzard never misses in hail or snow,
  Weather Ball takes the weather's type and 100 BP), and no weather ever starts on the engine: every weather move, ability and item is
  refused, and a snapshot with weather is refused (convert.js problems). So they are registered unreached, in one list.
  Weather readers: ported with the weather itself on 2026-12-16 (see "Turn by turn" below; effects.cpp "weather and side conditions"). Still
  refused: Chlorophyll-style abilities not registered there, Solar Power, Hydration, Leaf Guard, Sand Veil, Snow Cloak, Sand Force, Dry Skin, Ice
  Body, Forecast, Flower Gift, Overcoat, Safety Goggles, Utility Umbrella, Shore Up, Solar Beam / Blade, Growth, primal weather, snow.
  Checked (out/cov13): both-sides walks with Thunder (Quick Feet Jolteon), Sheer Force Hurricane (Braviary, Gyarados), Blizzard (Walrein,
  Aurorus) and Weather Ball users (Walrein; Levitate Mismagius, whose Normal Weather Ball cannot touch a Ghost; Refrigerate Aurorus, whose
  Weather Ball stays Normal while Hyper Voice turns Ice) (600 each way): the Body Press build refuses the moves in all 1,200; this build 0 of
  1,200, also with `--log` and `--restore --log`; the both-sides counters: Weather Ball 5,643 uses, Blizzard 3,441, Hurricane 2,734, Thunder
  2,367, misses 4,838, immune 2,159, confusion 312, freeze 334, paralysis 400. synth_wx (Tuber Lola = synth set H: Thunder Jolteon, Sheer
  Force Hurricane Braviary, Blizzard / Weather Ball Walrein vs our Swampert, Gyarados (Hurricane), Milotic): json and tree identical engine
  on vs off, NATIVECHECK + LOGCHECK 0 (176k native runs, 3,578 replays), shadow 245k 0 (a long fight: 1-2% of the runs reach Struggle, which
  the engine refuses, and rerun on JS); --json 32.6 s on JS -> 18.2 s, --tree 29.2 -> 10.9. Caitlin's four plans and the covered plans still
  entirely on the engine; existing plans identical; test.js 84/84 off and on. Capability survey: still 20 of 445 (none of the four is a
  trainer's only missing effect).
- Coverage batch 3e (2026-11-29): Acrobatics. Its basePowerCallback (inline, INLINE list): x2 without a held item, read as Showdown's
  pokemon.item (the raw item: a berry eaten, an item knocked off or stolen doubles it; Klutz / Embargo would not). No rnbmod rule touches it.
  Checked (out/cov14): both-sides walks with Acrobatics users holding Oran / Sitrus Berries (eaten mid-fight), Black Glasses and nothing,
  against Knock Off and Thief users (600 each way): the weather build refuses the move in 1,198 of 1,200; this build 0 of 1,200, also with
  `--log` and `--restore --log`; the both-sides counters: Acrobatics 6,812 uses, Oran Berries eaten 2,206, Sitrus 1,950, items knocked off
  952, Knock Off 2,565, Thief 2,460. synth_acro (Tuber Lola = synth set I: Oran Berry Crobat, itemless Swellow, Black Glasses Weavile with
  Knock Off vs our Gyarados (Knock Off first), Swampert, Milotic): json and tree identical engine on vs off, NATIVECHECK + LOGCHECK 0, shadow
  0; --json 6.8 s on JS -> 3.1 s, --tree 5.0 -> 3.3. Caitlin's four plans and the covered plans still entirely on the engine; existing
  plans identical; test.js 84/84 off and on. Capability survey: still 20 of 445 (Acrobatics is never a trainer's only missing effect).

## Turn by turn: one missing effect no longer sends a whole fight to JS (2026-12-16)
Bug Catcher Greg (rain, Sticky Web, Unnerve, Ice Scales, Substitute, Bounce) took 36 s + 13 s of tree in the editor. Three causes:
- **The capability check was per fight.** One effect the engine lacked, anywhere in either party, put every turn on JS (129 of 133 of Caitlin's
  singles plans). Now checker_run.js stateOf() asks per snapshot: an ACTIVE mon with an ability or item that is not ported -> that snapshot runs on JS;
  a benched one is marked (`unported` in the state, battle.h Mon.unported) and a run in which it comes in is refused in switchIn (flow.cpp) and
  falls back to JS; a move that is not ported is refused when chosen, as before. CkStep must report status 2 (not 4, a pending die) once
  b.errors / b.unsupported is set, and takeDie asks for no more dice after that. The notice says which effects still run on JS.
- **The native AI was off.** engine/src/ai/PORTED_FROM had not matched since the move to this repo, so every AI question was answered by JS
  (~1 ms each), silently. `engine/js/aistats.js` shows it ("the JS AI changed since the native AI was checked"). After ANY edit to a mirrored file
  (aipack.js included): `node engine/js/aidiff.js all <corpus> --stamp`.
- **The native AI refused weather, Weather Ball, Substitute and a target in the air**, i.e. every question in Greg's fight. Ported: rain / sun / sand /
  hail (primal weather and snow stay refused), dynMoveType for Weather Ball, CheckBadMove + viability of Substitute, both sides' Substitute, Fly /
  Bounce on our side, the plain damaging effects without a CheckBadMove case; volatiles ai.js never reads are ignored (aipack.js INERT_VOLS).
  aifuzz.js now draws the weather and volatiles at random. Then still refused: terrain, rooms, pivot moves (escapeBlocked), most status moves' viability; all ported
  since, with the doubles AI and the decisions from an engine battle (docs/design/fast_engine.md 5b).
New in the simulator core: the four weathers and their setters / speed abilities, hazards, screens, Tailwind, Substitute, the two-turn moves, Unnerve, Ice
Scales, Sniper, Focus Energy, Disable, Psych Up, gems, the type items, the resist berries, Skill Link, Serene Grace, Huge Power, Facade, Hex, Thunder
Wave, Motor Drive, Battle Armor, Pecha and Aspear. Mega evolution is not ported: turns with a mega stone holder out run on JS.

## Next coverage

Paused after 3d6524a6 (coordinator, 2026-11-30). Capability survey there: 20 of 445 trainers pass on their own side. Since group 2 no ported
effect was ever a trainer's only blocker: the high-count blockers share their trainers with Stealth Rock or Substitute (the stop list:
terrain, side conditions, Baton Pass, Substitute, Sleep Talk). Computed with engine/js/capability.js check() per trainer (trainer side, effect
keys merged per effect):
- One effect away (14 singles trainers): Natural Cure (Swimmer♂ Nolen, Swimmer♀ Kyla, Swimmer♂ Leonardo), Iron Ball (Triathlete Mikey),
  Flash Fire (Bug Catcher Rick), Refresh (Swimmer♂ Matthew), Sticky Hold (Swimmer♂ Barry), Dazzling (Swimmer♀ Imani), Skull Bash (Swimmer♀
  Alice; a charge move), Defog (Sailor Duncan; it touches side conditions and screens), Throat Chop (Cool Trainer Jonathan), Laser Focus
  (Fisherman Jonah), Hyper Cutter (Fisherman Wayne), Dragon Tail (Triathlete Camron; a forced switch). Each still needs its rnbmod check.
- Two effects away: 21 more singles trainers (by missing-effect count: 1: 14, 2: 21, 3: 37, 4: 38, 5: 33, ...).
- Most needed among the 214 singles trainers blocked only by effects outside the stop list: mega 16, Flare Blitz 16 (recoil + rnbmod's thaw
  before the burn roll), Bright Powder 16, Curse 15, Cursed Body 14, Bounce 14, Thunder Wave 13, Counter 12, Heavy Slam 12, White Herb 12,
  Future Sight 12, Hex 12, Choice Band 11, Venoshock 10.
- Overall top blockers (trainer side, all 445): doubles 77, Stealth Rock 69, Substitute 47, Flare Blitz 33, Flying Gem 30, Bright Powder 30,
  Heavy Slam 30.

## Parity pass (2026-12-17)
Ported, each with focused singles + doubles random walks at 0 mismatches (diff.js; FOCUS = the effect + its partners) and shadow runs on the
plans that use it: Spiky Shield, Encore, Leppa, Corrosion, Flare Blitz, Flash Fire, mega evolution, Adaptability, Aftermath, Heavy/Light
Metal, Float Stone, Heavy Slam, Heat Crash, Water Bubble, Cheek Pouch, Venoshock, Freeze-Dry, Psychic Fangs (+ C10 screens through an
immunity), Iron Ball, Shed Shell, Download (out of the core-coded list), Quick Draw, Tri Attack, Shell Side Arm, Triple Kick/Axel (per-hit
accuracy, S205 2-PP rule), Compound Eyes on later hits, Berserk (S105), Focus Band (confusion hits count), Dry Skin, Hydration, Assurance,
Bolt Beak, Fishious Rend, Curse (both forms; EOT order 14, CTL and EOT-berry lists), Prankster (out of the core-coded list; Dark immunity),
Me First (useMoveNested: the called move stays battle.activeMove after it, as in Showdown; S298 doubles random target).
Fixes found on the way: getDamage / screens read the active move's category; a doubles spread's __rnbHpAfterHit is read after the per-target
berry steps; Triple Kick's targetsCopy is reset before its per-hit accuracy roll.
Plan survey (244 plans in play/): 21 fully ported (was 4); wi2, wi3, wi4, wi-1, koko, greg run whole on the engine.
Still missing, by plan count: Relic Song 30, White Herb 10, Custap 9 (core-coded), Mold Breaker 8, Hyper Cutter 7, Toxic/Flame Orb 6, Choice
Scarf 6, Endeavor, Trick Room, Counter (needs beforeTurnMove for it + the volatile's slot/damage in io), Overcoat, Final Gambit, Solar Beam,
Gyro Ball, Cursed Body, Sticky Hold, Protean, Water Shuriken, Infiltrator 5 each; Taunt and Leech Seed are not ported either.

## Parity pass, round 2 (2026-12-17)
Ported, each with focused singles (300 walks) + doubles (200 walks) random walks at 0 mismatches, plus shadow runs where a plan uses it:
- White Herb (R&B: S84 a status move's multi-stat drop is applied stat by stat with the herb after each; S85 after each Intimidate drop;
  S240 at once on a spread hit; after the holder's own Shell Smash only Def comes back), Hyper Cutter.
- Counter / Mirror Coat (beforeTurnMove, the volatile's slot + damage in io / the checker state; S101: in doubles a player's Counter into a
  Protect-family foe fails). kent: 16,199 shadow runs, 0 bad.
- Mold Breaker / Teravolt / Turboblaze (breakable abilities suppressed in runEvent / singleEvent, Levitate in isGrounded). phil: 55,149 shadow
  runs, 0 bad.
- Spirit Shackle / Anchor Shot (linked trapped / trapper volatiles; S175 the trap lands through type immunity and the Protect family).
- Custap Berry (S67 turn-start eating, the mid-turn re-sort without eating, S234 end-of-turn order; needs an AI mon active, else unsupported).
- Super Luck, Telepathy, Toxic Boost, Iron Fist, Tinted Lens, Pixilate, Regenerator, Queenly Majesty (its cant line keeps __rnbLMF), Light
  Ball, Toxic / Flame Orb, Belly Drum, Endeavor, Flail, Reversal, Grav Apple (no Gravity: plain).
- Choice Band / Scarf / Specs + choicelock (S296: a powder move stopped by Grass / Overcoat / Safety Goggles does not lock), Storm Drain, Air
  Balloon (out of the core-coded list; S150 no pop on a Substitute hit), High Jump Kick / Jump Kick crash (useMove's MoveFail event).
- Throat Chop (ROM_EOT 38; its volatile's sourceEffect is the secondary object: none), Punk Rock (R&B: x2 Def / SpD against sound instead of
  the damage halving; the BasePower chain uses 5324, not 5325, rnbmod line ~1929), Overcoat, Strength Sap (R&B: Hyper Cutter fails it).
Fixes found on the way (pre-existing): RedirectTarget handlers took the SwitchIn speed-order fraction (two Lightning Rod / Storm Drain holders
at equal speed picked the wrong one; JS sorts them by effectOrder only).
Plan survey (40 most recent plans): 19 of 30 listed run whole on the engine (was 12 of 40 at the start of the round).
Still missing in recent plans: Ripen / Liechi / Petaya (pinch-berry rules S197, C18, S116), Whirlwind / Roar / Dragon Tail (forced switch),
Metal Burst (S239), Trick Room, Destiny Bond (three rnbmod rules), Lash Out (needs __rnbLoweredTurn), Adrenaline Orb, Power Herb / Meteor
Beam, Final Gambit (selfdestruct ifHit), Acupressure, Own Tempo, Hunger Switch / Aura Wheel, Poltergeist, Pollen Puff, Fissure, Grassy
Surge / Glide, Switcheroo, Last Resort.

## Magma Hideout #3 (user's mho3.line: first check 54 s, branch tree 284 s; 2026-12-26)
- Ported Own Tempo, Truant (out of the core-coded list; `cant` reason LC_TRUANT; INERT_VOLS in aipack.js: ai.js never reads the volatile) and Illusion.
  A confusing move into Own Tempo, or Own Tempo gained while confused, is refused (that run goes to JS). Illusion only changes the name in the log: the
  checker (prove.js) drops its onBeforeSwitchIn, so nobody is disguised on either path (causes used to name the mon Zoroark posed as). Play-tests keep it.
- The ports were the smaller part. 84% of the runs were one send-in: Rock Blast into a Sitrus Floatzel, five separate rolls, because deferOK took the
  berry for a reaction between the hits. Aerodactyl's Unnerve keeps it from being eaten: deferOK (prove.js, moves.cpp) now skips the target's HP berry
  (HALF / QUART) under the attacker's Unnerve. The odds are the exact convolution (test.js); hit by hit was up to 0.7 points off at one HP.
- After: first check 10 s (exact, it used to give up and sample), tree 2 s, an edit 1.5-3 s + 1 s for the tree.
- Checks: diff.js on this fight and random singles / doubles with the three abilities, about 17,900 steps, 0 mismatches but the Own Tempo refusals;
  aidiff.js all --stamp on 22,125 records of this fight and brawly2. diff.js now sets what prove.js changes in the simulator (no Illusion; with --log also
  the late Focus Band and no crit die against Shell Armor and the like), which it had not since those landed.
- Left: Eruption / Water Spout after a hit that does not kill (their power reads the user's HP, so every HP pair is run on its own): about 270k runs a step.

## The move handlers (eff_moves.cpp; 2026-12-28)
- eff_moves.cpp holds the ports of the moves trainers and boxes use: pseudo-weather, terrain moves, charge moves, Future Sight / Wish / Healing Wish
  (slot conditions), Baton Pass, Dragon Darts, the pledges, side guards, Fling, Natural Gift, Nature Power, Sleep Talk, Mirror Move, Focus Punch, Perish
  Song, Beat Up, the one-hit KO moves and so on. The code in the shared files is only the hooks they need (moves.cpp, mons.cpp, flow.cpp).
- What a move changes on itself (Showdown's ActiveMove fields) is in ActiveMove: multiOver (-1 none, 0 a called multi-hit move hits once, S261),
  smartTarget / smartOff, forceSTAB, sideCondOver, selfSideCond, flingItem / flingSec, volDeleted, selfSwitchOff, the Beat Up list.
- Focus Punch's charge is a queue action (CH_PRIORITYCHARGE, order 107); it draws a random target in resolveAction, as in Showdown.
- The structure key (prove.js xtra) reads what the older key had no part for: slot conditions, attackedBy, a stat lowered / raised this turn, stats and a
  weight that are not the mon's own, Mirror Move's record. The view's XM block (18 ints a mon) carries it to the facade.
- Struggle: "move 1" when no slot is usable (chooseOne); the random target slot is drawn as in JS; recoil = a quarter of max HP. js/diff.js --low-pp starts
  the walks with little PP, so that they reach it.
- Metronome draws from src/metronome_pool.inc (the order of tool/sim/metronome_pool.json, 658 moves; DieRec.n is 16 bits for it). A drawn move the engine
  has no handlers for refuses that run.
- A step stopped at a die inside a Future Sight hit puts the user's own HP back (restoreFutureUser), as the JS finally does.
- Refused: Mirror Move / Metronome calling Surging Strikes or Double Iron Bash (the ROM freezes), Secret Power in a terrain, Baton Pass of Power Trick,
  Copycat (needs battle.lastMove).

## The fight player (pop.cpp, popai.cpp, poptree.inc, tool/checker/pop.js; 2026-12-28)
The check of every plan it can play: singles, doubles, tag battles, gauntlets, `--try`, and the branch tree. The branch search (`--prove`) is only
for `--ai any`, rules (JSON) plans and what the player refuses.
- **What it does.** Whole fights are played, weighted, in independent passes. Fights in the same situation (a native group hash: statuses, items,
  boosts, case) are one stratum: a rare branch keeps a few fights of small weight, so its odds are measured, not cut. Dice inside a stratum are a
  Kronecker sequence, not random numbers. Fights per stratum follow what the passes before learnt (weight x spread of the outcome).
- **Error bar.** The +- is one standard error over the passes. It stops at 0.05% of fights or at `--ms` (8 s; `--final`: 0.02%, 30 s), counted from when the client asked, a new server's start included.
- **A check after an edit** starts from the last one's allocation (same trainer and party); the same check asked again answers from memory.
- **Why not the branch search.** That one carried each path's HP as a few resampled points, so rare paths had few, and the error was not in its
  report: jared 0.06% (at the editor's cut) for a true 0.43%, mho13 0.6% for 2.0% (JS simulator, 12,000 fights: 2.0% +-0.06).
- **JS decides only new situations** (which case fires, texts); every per-fight loop is C++. A plan's conditions tell the engine which facts to read
  (popSee masks), so a decision is looked up by those facts alone.
- **The AI's answers are remembered** (popai.cpp `answer`): the key is everything the AI reads except HP, the value a list of HP boxes with the
  answer. A new state field the AI reads must go into `keyOf`; `RNB_PROVE_AIVERIFY=1` computes every remembered answer again and reports a mismatch.
- **Hooks for tests:** `RNB_PROVE_POPSTAT=1` (a STAT line: ms, turns, passes, errors), `RNB_PROVE_NOLEARN=1`, `RNB_PROVE_UNIFORM_AI=1`,
  `RNB_PROVE_JSSAMPLE=1` with `RNB_ENGINE=0` (the JS simulator plays the fights: the independent reference). A server keeps the environment it started
  with: another one needs its own (short) TMPDIR, a Unix socket's path has at most 104 characters.
