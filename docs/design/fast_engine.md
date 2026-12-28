# Fast battle engine for the Line checker

Workstream 4 of the 2026-11-27 checker-speed push. Branch `line-fast-engine`. Code in `engine/`, working notes in `engine/NOTES.md`.

## For humans / North star

**The point.** `tool/checker/prove` is too slow to use while planning: one Brawly case took 65 s single-threaded for 26,177 simulated turns
(2.5 ms per turn), and about 80% of that time is spent inside the Showdown simulator (`@pkmn/sim` plus our R&B layer). This workstream
replaces that simulator with a C++ port of the *same* rules, so the checker keeps its proven ROM parity and gets much faster.

**Where it stands (measured today, Leader Brawly, both sides of the fixture):**

| | JS simulator (today's checker path) | C++ engine prototype |
|---|---|---|
| one simulated step (restore a snapshot, both choices, run to the next decision) | 2.1 to 3.3 ms | 3.3 to 6.2 µs (native), 3.8 µs through the Node addon |
| speed-up on identical work (same states, choices, dice) | 1x | **about 550x to 850x** |
| parity: randomized steps compared field by field, every die checked | | **237,000 steps, 0 open mismatches** (2 engine bugs found and fixed) |
| `prove` on the Brawly line (eps 1e-2, the checker's own time; phase 1) | 20.6 s; 8.9 s with the speed branch | **5.0 s; 3.5 s with the speed branch**, report byte-identical |
| Caitlin's `brawly_loop.line` through the warm server (6 workers): cold exact / one edit / `--final` | 36.7 s / 5.5 s / 70.6 s | **19.2 s / 3.4 s / 40.4 s**, identical |
| parity inside the checker: every run on both, every output field and the AI's inputs compared | | **about 89,000 runs, 0 mismatches** |

(Timing was taken on this Mac while sibling sessions and the checker watcher were running: load average 20 to 40 on 12 cores for the engine
benchmark, 14 to 27 for the checker runs; both sides slow down together, so the ratio is the number to trust.)

**Phase 1 gate today**: the hook is in `tool/checker/prove.js` behind `RNB_ENGINE=1` (off by default; with it off nothing changes:
`test.js` passes and `--tree --json` on `brawly_loop.line` is byte-identical to line-planner). With it on, every Brawly plan in the repo runs on
the engine (Caitlin's frozen `brawly_loop.line` needed Flame Body, Cheri Berry and Roost, now ported) and gives byte-identical output; fights
the engine cannot run yet fall back to JS with a one-line notice. Phase 2 has started: Caitlin's Leader Roxanne line runs on the engine too (40 more
effects, U-turn's pivot among them; identical reports, 0 shadow mismatches over 41,000 runs). The other singles lines (Edward, Mary, Tiana...) still
need 18 to 36 effects each.

**How we get there.** Each phase starts the moment the previous phase's gate passes; no dates.

| phase | what | gate to move on |
|---|---|---|
| 0. Prototype (done) | singles engine for the Brawly mechanics, differential harness, benchmark, capability check | Brawly: 0 mismatches over 100k+ random steps; speed-up measured |
| 1. Checker integration, singles (landed behind `RNB_ENGINE=1`, off by default) | `prove` calls the engine for every run of a fight the capability check accepts; anything else runs on the JS simulator exactly as today | `prove` reports are byte-identical with the engine on and off on 10 singles lines (Brawly, Edward, Edwin, Claude, Mary...), `test.js` passes, end-to-end time measured |
| 2. Grow fight by fight | port mechanics in "unlocks the most fights" order (curve below); each new effect lands with a differential run on a fight that uses it | per fight: 0 mismatches over 20k random steps; the fight flips from fallback to native in `capability.js` |
| 3. AI model native (started: every exact AI compute of the Brawly and Roxanne lines runs native, section 5b) | port `tool/lib/ai.js` and the damage calc it reads, with its own AI-vs-AI differential test | AI picks and weights identical on 100k random states; `prove` reports still identical |
| 4. Doubles | the doubles turn flow plus `rnbmod2.js` | same gates as 1 and 2, on the doubles trials (Dez & Luke, Gina & Mia...) |
| 5. Enumeration native or batched (started: whole runs native, section 5c) | move `prove.js`'s path loop into C++, or batch many runs per call | `prove` identical; Brawly-size case under 1 s |

**How parity is kept.**
1. *Same data*: the engine loads `engine/data/dex.json`, exported from the R&B-patched dex the JS simulator uses (`engine/gen/export.js`). Nobody types a base power, accuracy or priority by hand.
2. *Same control flow*: the engine is a line-by-line port of Showdown's turn loop, move pipeline and event system, including the order handlers run and the dice that speed ties consume, plus every R&B hook that touches a ported mechanic. A die is asked for at the same moment, with the same kind and range, as the checker's patched PRNG sees it.
3. *A differential test per fight*: random walks through the fight (random legal choices, random HP / status / boosts / confusion / used items, every binary die 50/50 so crits, misses and secondaries come up all the time). After every decision the engine replays the same state, choices and dice; the test fails on the first differing die request or state field.
4. *A capability check per fight* (`engine/js/capability.js`): a fight runs on the engine only if every ability, item, move and condition on both sides is fully ported (every callback the dex defines for it, plus a list of effects Showdown special-cases in its core). Anything else, and any run that hits an unsupported situation at runtime (Struggle, say), runs on the JS simulator unchanged.
5. *The ROM proof does not move*: the JS simulator stays the reference and the fallback; `rom/cmp.sh` keeps checking the checker against the real game.

**How we'll know it worked.** (a) Zero mismatches in the differential test of every fight marked native; (b) `prove` output identical with the engine on and off; (c) end-to-end `prove` time on the Brawly case: today 65 s single-threaded, about 21 s on the 4-worker server; targets: phase 1 about 5x faster, phase 3 about 20x, phase 5 under 1 s; (d) share of fights that run native, tracked with `capability.js --survey`.

**What a full port would take.** The prototype is about 2,900 lines of C++ plus 550 lines of JS tooling and covers 44 moves, 12 abilities, 7 items and
9 conditions. The R&B roster needs about 590 effects with code (moves, abilities, items and their conditions; 555 of the dex's 867 moves are pure data
and already work). Ported in the order that unlocks the most fights: **about 100 effects run 9% of trainers natively, 200 run 27%, 300 run half, 400 run
three quarters, 587 run all 445** (trainer side; the player's box adds a few dozen more, mostly also used by trainers). Rough size for full singles parity:
15k to 25k more lines of C++; doubles another 5k; the AI and calc (3k + about 8k lines of JS mechanics) another 8k to 12k. With the harness in place an agent
session can port and verify on the order of 20 to 40 simple effects or 3 to 6 complex ones (Substitute, Protect, Knock Off, weather, hazards, two-turn
moves), so phases 1 to 3 for singles are roughly 25 to 40 agent sessions of work, most of it parallel-safe (one fight or one effect family each).

**Decisions for Caitlin (none block phase 1 on this Mac):**
1. *Windows.* A Node addon (fastest, used here) needs a build for each platform. Options: build on the Windows PC (needs MSVC or MinGW there), commit
   prebuilt binaries, or compile to WebAssembly once (one file for both machines, maybe 1.5 to 2x slower than native, still hundreds of times faster than
   today). WebAssembly needs the WASI SDK or Emscripten installed on this Mac (Apple's clang has no wasm target).
2. *Rust or Zig* are not needed: C++17 with the installed Apple clang 17 did the job, nothing was installed.
3. *When the hook lands*: opt-in first (`RNB_ENGINE=1` for the editor's server and agents' runs), then on by default once it has run quietly
   for a while (with a switch to turn it off). The engine only takes fights it can run, and a run it refuses goes back to JS.

## For agents

### 1. Survey

#### 1.1 What the fights use
From `D.TRAINERS` and every box export in the repo (`engine/gen/census.js`):
- 445 trainers (77 doubles), 1,854 trainer mons, 680 species. The enemy side uses 516 moves, 224 abilities and 158 items; 666 box exports add 282
  player moves (40 that no trainer uses), 74 abilities, 28 items. Union about 556 moves.
- The dex the simulator uses has 867 moves; **555 have no callbacks** (pure data: base power, accuracy, type, secondaries with a status / volatile /
  boost, self boosts, drain, fixed multi-hit, priority). The engine's generic pipeline already runs those.
- Long tail: the top 300 moves + 150 abilities + 75 items fully cover only 151 of 445 trainers. A per-fight fallback is required, not optional.
- Greedy unlock curve (`capability.js --survey --curve`, trainer side, effects with code or a flagged feature):

  | effects ported | trainers fully native |
  |---|---|
  | 100 | 39 (9%) |
  | 200 | 119 (27%) |
  | 300 | 221 (50%) |
  | 400 | 324 (73%) |
  | 587 | 445 (100%) |

  The greedy order starts: Torrent, Swift Swim, Mystic Water, Psych Up, Focus Sash, Leftovers, Knock Off, Life Orb, doubles, Explosion, Stealth Rock,
  megas, Protect, Assault Vest, Grass Knot, Hurricane, Substitute, Roost, Sitrus Berry, Acrobatics, Recover... Most-blocking effects: Focus Sash (134
  trainers), Leftovers (117), Knock Off (117), Life Orb (108), doubles (77), Explosion (73), Stealth Rock (69), Protect (62), Assault Vest (60),
  Swift Swim and rain (56).
- The Brawly fixture (`v2/evals/planner/runs/brawly_pair/brawly.line` party vs Leader Brawly): Masquerain (Intimidate; Gust, Quick Attack, Scary Face,
  Bubble Beam), Paras (Effect Spore; Mega Drain, Stun Spore, Spore, Bug Bite), Togedemaru (Iron Barbs; Fake Out, Nuzzle, Metal Claw, Spark), Buizel
  (Water Veil; Aqua Jet, Water Pulse, Fake Out, Double Hit), Grotle (Shell Armor; Bite, Growl, Sand Tomb, Razor Leaf), Timburr (Sheer Force; Wake-Up Slap,
  Rock Throw, Low Kick, Bide), all with Oran Berry, against Kubfu (Inner Focus, Iapapa), Lopunny (Limber, Eject Button), Combusken (Speed Boost, Lum),
  Hitmontop (Technician, Protective Pads), Poliwhirl (Water Absorb, Expert Belt), Scraggy (Shed Skin, Eviolite). Conditions reached: sleep, paralysis,
  freeze, poison, confusion, flinch, Sand Tomb trapping, Bide, Pursuit.

#### 1.2 What the checker needs from an engine
Read from `tool/checker/prove.js`, `snap.js`, `sample.js` and `tool/sim/sim.js`:
- **Snapshot / restore**: today `State.serializeBattle` + JSON + `deserializeBattle` (680 to 1,400 µs per restore, plus re-installing about 40 R&B
  per-battle hooks on the first action). Engine: the whole battle is one plain struct (12 KB), restore is a copy.
- **Dice with the checker's semantics** (`PRNG.prototype.random` / `randomChance` patch): every die becomes `choose(n, weights, kind)` with kinds
  `roll` (16, inside `randomizer`), `sec` (the move's single secondary chance in (0,100) collapsed to 2 outcomes; 4 outcomes for Effect Spore; a 100%
  chance asks for nothing), `chance` (`randomChance`, crit den 24 -> 16), `die` (any other `random`, including every speed-tie shuffle and
  `sample([x])` with n = 1), plus `ai` / `coin` from the AI. The engine implements exactly this classification (`Battle::random` /
  `randomChance` in `events.cpp`) and records `(kind, n, w0, v)` per die.
- **Probes**: `PROBE` stops a run at a given tape position to read the AI's weights there. Engine: stop when `tape.pos == probe` (not built yet).
- **The event trace** (`EV`): every damage / heal with the HP before, and for each damage roll the full 16-value table (prove.js re-runs
  `modifyDamage` at forced rolls), plus `stop` markers for anything the HP-bounds argument cannot cover (drain, recoil, set-HP, HP-reading effects).
  Engine: emit from `monDamage` / `battleHeal`; the table is the same `modifyDamage` with `forceRoll = 0..15` (pure, no side effects). Not built yet.
- **Structure key and decision view**: `skey()` (species, status + state, boosts, volatiles with primitive fields, PP bucket, item, active, activeTurns,
  lastMove, lastItem, ateBerry, usedItemThisTurn, `__rnbLMF`, `__rnbProtUses`, side conditions, field, queue on switch requests) and `descOf()`
  (request moves, trapped, forced). The engine has all of these fields; the key only needs the same equivalence classes, not the same string.
- **The AI view**: `aiMoveChoice` / `aiSwitchChoice` build calc Pokemon from the battle (`toCalc`) plus ROM extras (`romAiPlayerState`,
  `romAiSelfState`, `pickerContext`, retaliate timer, moved-first flags) and call `lib/ai.js`. The AI runs only at request boundaries, never inside a
  move, so the engine can stop there and hand control back. Note `R.romAiProbe` mutates state (the R&B toxic-counter bug): it is an engine call
  (`ckAiProbe`, with `sim.js` romProtectUses) at every AI move decision, before the AI reads the state.
- **R&B hidden state** the checker or AI reads: `__rnbLMF` (last move failed), `__rnbProtUses`, `__rnbRetalTimer`, `__rnbTgt`, end-of-turn order
  fields, intimidate pending, inherit-on-replacement (S83), switch-in berry hold (S223). All modelled in `battle.h`.

#### 1.3 Integration options
| option | per-call cost (measured / estimated) | build | notes |
|---|---|---|---|
| **Node-API addon** (used here) | 3.8 µs per step incl. the engine, registered snapshot, choices + an `Int16Array` tape | `make` with the repo's Node headers + clang | fastest; per-platform binary; must use per-instance data to run in the checker's worker threads |
| WebAssembly | about 1.5 to 2x the native engine time, small call overhead | WASI SDK or Emscripten (not installed) | one artifact for Mac and Windows |
| subprocess over a pipe | 20 to 50 µs per round trip (estimate) | a plain executable | needs batching (many runs per message); simplest to debug |

Recommendation: the addon for development and this Mac; decide WebAssembly vs prebuilt binaries for the Windows PC (decision 1 above).

### 2. Architecture (engine/src)
- `battle.h`: data tables (`MoveData`, `SpeciesData`...), effect references (`EffRef`, `Vid`: a condition id or a move's own condition), the dice
  `Tape`, and the state (`Mon`, `Side`, `Action`, `ActiveMove`, `Battle`), all plain data. Mons are referenced as `side * 6 + team index`.
- `events.cpp`: the event core. `runEvent` / `runEventArr` / `singleEvent` / `fieldEvent` / `eachEvent` mirror Showdown, including handler
  collection (`on`, `onAlly`, `onFoe`, `onAny`, `onSource`), `resolvePriority` (order / priority / subOrder from dex.json; effect-type sub-orders;
  SwitchIn speed adjustments and effectOrder), `speedSort` with dice for ties, relay semantics, `chainModify` / `modify` with Showdown's integer
  maths, the onSwitchIn -> onStart mapping, detached-state semantics for volatiles removed mid-event, the duration-only Residual handlers, and the
  R&B residual re-sort (field first, then battler-major by `ROM_EOT` case, battlers ranked with this turn's move priority). A fast-skip table
  (`ANY[event][prefix]`) and fixed-size handler arrays keep it allocation-free.
- `mons.cpp`: Pokemon methods (status, volatiles, items, boosts, immunities, the R&B speed formula, damage / heal with the R&B wrappers: drain
  floor, end-of-turn berry check, `win` after the end, switch-in berry hold, sleep/freeze cancelling Bide).
- `moves.cpp`: `runMove` / `useMove` / `trySpreadMoveHit` and the eight hit steps with the R&B chain (absorb accuracy pre-roll, powder before
  TryHit, ROM accuracy, status precheck), `hitStepMoveHitLoop`, `spreadMoveHit`, `runMoveEffects`, `selfDrops`, the R&B `secondaries`, `getDamage`,
  the R&B `modifyDamage`, `__rnbLMF`, Bide's release.
- `flow.cpp`: choices, the queue (`resolveAction`, `insertChoice` with its tie die, sort, the R&B instaswitch order), `turnLoop` / `runAction`
  / `endTurn` / `makeRequest` / `faintMessages` (R&B end-of-turn deferral) / `checkWin`, `switchIn` (Pursuit intercept, R&B requeue, inherit),
  `runSwitch` (the four R&B wrappers: group split by battler id, berry hold, pending Intimidate, LMF reset).
- `effects.cpp`: one C++ function per Showdown callback for the ported effects, the registry, and `capabilityProblems`.
- `io.cpp`: state JSON in / out (the format `engine/js/convert.js` produces from a live battle).
- `addon.cpp`: `load`, `run` (diff harness), `capability`, `bench`, `reg` / `runReg` (integration-shaped calls). `bench.cpp`: native benchmark.

### 3. Parity method
`engine/js/diff.js`:
- builds the fixture battle exactly like `runOne` (`engine/js/fixture.js`), hooks the PRNG with prove.js's semantics but draws values at random
  (binary dice 50/50, rolls and dies uniform), and walks: random legal choices for both sides (20% switches), random perturbations before half the
  turns (HP of any mon, sleep / paralysis / poison / freeze with sleep counters, boosts, confusion with a timer, consumed items, PP).
- after every committed choice: `convert.toState(before)` + the choices + the recorded dice go to the engine; it must request the same dice (kind,
  n, weight) in the same order and end with `convert.toCompare(after)` field for field (HP, status + counters, boosts, volatiles with durations /
  counters / sources, items / lastItem / ateBerry / usedItemThisTurn, PP, active / positions / order, request state, queue, turn, winner, speed
  cache, activeTurns / activeMoveActions, lastMove, move results, `__rnbLMF`, retaliate timer, end-of-turn order fields, `__rnbTgt`).
- writes each failure to `engine/build/diff_cases/*.json`; `--case file` replays it with the JS log and the engine trace side by side; `--cov`
  prints coverage: log events, and every dex callback of the fixture's effects that ran (calls / acted: returned a value, changed the event's
  modifier or the move's type, or logged). Note `-damage` / `-heal` / `|switch|` lines come twice in the log (`|split|`), callbacks once.
- the fixture: `RNB_FIX_TRAINER` (default Leader Brawly), `RNB_FIX_PARTY` with `RNB_BOX`, and `RNB_FIX_FOE` (test walks only: the AI side is a
  party from the same box, for effects no trainer brings yet, e.g. an AI-side pivot into Iron Barbs or a player-side Defiant).

Results: 200 + 1,000 + 5,000 + 300 walks, about 237,000 steps compared. Two engine bugs found and fixed (Bide's release did not update `__rnbTgt`;
`checkWin` overwrote the winner after the battle had ended). Coverage in the 1,000-walk run: all 44 fixture moves; 169 Pursuit intercepts, 422 Bide
charging turns and their releases, 414 Eject Buttons, all four Effect Spore outcomes, 357 speed-tie dice, 11,721 crits, 460 misses, 1,700 confusion
self-hits, sleeps / freezes / paralysis / poison from moves and abilities, Water Absorb, Iron Barbs, Intimidate blocked by Inner Focus, Shed Skin, Speed
Boost, drains, berries eaten, Bug-Bitten and incinerated, 8,413 forced switches. The 5,000-walk run (182,583 steps) had 0 mismatches; 4 walks stopped at
Struggle (all PP gone), which the engine refuses: the runtime fallback case.

Since phase 1 also compared: `effectOrder` (battle counter, status, volatiles, ability and item states), the `movedFirstLast` log facts, `sourceSlot`.
Not compared (and why): `attackedBy`, `hurtThisTurn`, `lastDamage` (no ported effect reads them), the battle log text (the engine keeps a short trace only).

### 4. Benchmarks
`engine/js/bench.js` collects 2,000 steps (1,578 full turns and 422 forced-switch requests) from 48 random walks and times identical work:
- JS: `snap.js` restore of a serialized battle (what `prove.js` `run()` does) + both choices, dice replayed from the recorded tape: 2,141 µs per
  step at load 20 (restore alone 680 µs), 2,552 µs and 3,333 µs in later runs at load 20 to 40.
- Engine, native loop (`engine/build/bench`, struct-copy restore): 12.2 µs per step first build; 8.7 µs without per-event allocation; **3.27 µs**
  with the fast-skip table and uninitialized handler arrays (305,000 steps per second); 5.7 µs at load 40.
- Engine through the addon with registered snapshots (`runReg`): 3.8 µs per step at load 40.
- What else was running: three sibling sessions (tree, speed, editor workstreams) and the user's checker watcher; `uptime` load average 20.5 for the
  first run and 39.9 for the last. A quiet machine would make both sides faster.

End-to-end estimate for `prove` (from the profile in `v2/evals/planner/runs/brawly_pair/notes.md`: about 70% simulator turns and event dispatch,
10% restore, 6% GC, 10% AI + calc, the rest checker bookkeeping):
- phase 1 (engine for restore + turns, AI and bookkeeping in JS): about 0.5 ms per run left in JS -> about **5x** (Brawly case 65 s -> about 13 s
  single-threaded);
- phase 3 (AI native too): about 0.1 to 0.15 ms per run -> about **20x**;
- phase 5 (path loop native or batched): the engine's 5 to 10 µs per run dominates -> **100x or more** (under 1 s).

### 5. Phase 1: checker integration (singles), built
**How it works.** `prove.js` keeps its own `run()`; nothing about the search changes.
- The hook (`engine/js/mkdev.js` `hookSource`, three edits to `prove.js`): a binding object that hands `engine/js/checker_run.js` the internals it
  needs (`choose`, `chanceLabel`, `readsHP`, getters for `POS`/`REC`/`EV`/`ACTED`/`FRD`/`PLAN`/`MODE`...); `run()` renamed `run0()` behind a
  wrapper; the restore line asks `ENG.open(snap, hp)` first; `replay1()` (the `--tree` describer, which reads the full battle log) calls
  `ENG.replay()`: the same eligibility, with the full log (LOGX records); a snapshot replay (a trace walk's step) returns a walk token.
- For an eligible run `open()` returns a **facade**: a read-only object with the shape of a Showdown Battle (sides, `pokemon` in position order,
  the snapshot's team sets, requests built like `getMoveRequestData`, `statusState` and `volatiles` with exactly Showdown's primitive fields and
  `effectOrder`, `moveSlots`, field, queue, `getItem`/`getAbility`/`getTypes`/`hasAbility`...) over the engine's state, refreshed after every
  engine step (only the mons and field groups whose view ints changed: `ckView` marks them). Everything that reads the battle runs unchanged on it: the Line policy, the AI glue in `sim.js` (`aiMoveChoice`, `aiSwitchChoice`,
  `toCalc`), `skey`, `descOf`, `fieldReads`, Line v2 step events (the facade renders the log lines `stepEvents` reads). `SN.drive`,
  `R.movedFirstLast` and `R.romAiProbe` are routed for facades (the engine makes the probe's changes: `checker_run.js` aiProbe).
- The engine does what `prove.js`'s Showdown prototype hooks do (`engine/src/hooks.cpp`): dice are resolved in the engine exactly as `prove.js`
  `choose()` does, from the run's tape, roll values and probe position handed over at `open()` (`ckTape`); each die is an O_DIE record that
  `drain()` turns into the REC entry `choose()` would have pushed (same labels). A die `choose()` would throw at (a probe's stop, a value out of
  range) stops the step: the engine freezes the state at that die, lets the step finish silently and restores it, and `choose()` is then asked
  for that die in JS so the very same Stop or Error comes from `prove.js` (a C++ exception through the engine per probe cost ~70-120 us, the
  unwinder contended across workers). RND runs keep the per-die JS callback; EV entries (damage, fixed heals, stops, roll
  entries with the forced-roll table); ACTED; FRD tokens (`readsHP` flags computed in JS at init); the `movedFirstLast` log facts (now part of
  the state and of the differential test); LOG records (move, cant flinch, crit, enditem, switch, faint, turn).
- Per-instance addon data (`engine/src/checker.cpp`): each worker thread has its own states; the dex loads once per process; a snapshot's base
  state and its facade static data are made by the first thread that needs them (or by the worker that made the snapshot) and copied by the
  others (`ckShare` / `ckShared`, keyed by the main thread's content id).
- Eligible: a `.line` plan, singles, both parties pass the capability rule (`engine/js/capcore.js`; decided once per plan from the parties, and per
  snapshot for a live start), the snapshot passes `convert.problems` (no weather, terrain, side or slot condition; every volatile's condition
  implemented: `capabilityVolatiles`), no `RNB_*` variable in the environment except `RNB_ENGINE*`,
  `RNB_PROVE*`, `RNB_BOX`, the fixtures' `RNB_FIX_*` and v2's session variables, which only its hooks read (`RNB_FIGHT_DIR`,
  `RNB_HANDOFF`, `RNB_HANDOFF_TOKENS`, `RNB_FIXER`, `RNB_RUN`: planner and fixer sessions carry them; rnbmod's rule switches and the forced
  branches keep a plan on JS), `engine/data/dex.json` exported from the current `rnbmod.js` / `data.js` (a hash recorded at export: a stale
  export turns the engine off until `make`), and not a child-snapshot run (`wantSnap`: snapshots stay Showdown strings, made on JS; the engine converts each
  once). Anything the engine refuses mid-run (Struggle, a refused choice, an engine error) throws `Fallback` and that run reruns on JS.
- Modes: `RNB_ENGINE=1`; `RNB_ENGINE=shadow` (each eligible run on both, every output field and every AI call's inputs compared, the JS result
  used, mismatches dumped to `engine/build/shadow/`); `RNB_ENGINE=js` (the wrapper, everything on JS); `RNB_ENGINE_TRACE=file` (one line per
  run, to find the first run where two modes part); `RNB_ENGINE_STATS=1` (`engine/js/stats.js` sums the per-thread counters);
  `RNB_ENGINE_TEST_FALLBACK=N` (a forced fallback every N engine steps); `RNB_ENGINE_SABOTAGE=1` (a wrong EV value: the shadow check must fail).

**Verification** (Brawly fixture party, `brawly.line` and the Line v2 events/helpers line; load 14 to 27 with sibling sessions and the
checker watcher running):
- Shadow: `brawly.line` 9,241 runs (21,204 engine steps, 37,918 dice, 52,248 AI calls); the v2 line 8,741; eps 1e-3 with 4 worker threads
  about 24,000; `--ai any` 29,098; the line-checker-speed `prove.js` 8,996: **0 mismatches**. The sabotage check (one wrong EV value) flagged
  4,879 runs.
- Engine on vs off, byte-identical: the report on line-planner and on line-checker-speed, `--json`, `--tree`; with a forced fallback every 7th
  engine step (2,514 reruns) still identical; with 4 worker threads at eps 1e-3 identical; `tool/checker/plans/brawly.line` (after merging
  line-planner 5c0a44c2) identical, 8,634 shadow runs clean. `tool/checker/test.js` passes (55 checks) with `RNB_ENGINE=1` on the hooked copy:
  its Brawly tests (the tree acceptance test with if lines, helper and events; the send-in tests with probes at inner HP points) run on the
  engine, the rest fall back (JSON rule plans, fights outside the ported set), which shows the hook changes nothing for them.
- Found on the way: rnbmod's extra Bide `|move|` line is off by default (`RNB_BIDE_MOVELINE_ON`); the engine module must not load `tool/`
  modules by its own path (a second copy of rnbmod patched the shared `@pkmn/sim` prototypes and changed results), hence `capcore.js`; on
  plain `prove.js`, `brawly.line --ai any` stops with `policy: can't switch to Togedemaru` (a checker issue, not the engine's).

**Timing** (the checker's own time, eps 1e-2, interleaved runs): line-planner 20.6 s → 5.0 s (4.1x); line-checker-speed 8.9 s → 3.5 s
(2.5x), CPU 13.7 s → 5.6 s; 4 workers at eps 1e-3 (line-planner): 30.6 s → 9.8 s, CPU 97 s → 35 s; `--tree` on the v2 line: checker
18.9 s + tree 23.3 s → 4.2 s + 5.3 s. The engine itself is under 0.1 s of that.
Profile of an engine run on the speed branch (7.9 s sampled, 1.4 s of it waiting for the shared checker lock): `prove.js` bookkeeping
(flow, structure key) 1.7 s, the AI model and the calc 1.4 s, module loading and setup about 1 s, GC 0.7 s, the facade 0.65 s (refreshMon
0.23 s), the AI glue in `sim.js` 0.24 s. Next wins: refresh the facade lazily, the structure key in C++, then phase 3 (AI native).

**The hook** (in `tool/checker/prove.js` since the line-planner 147bccc8 merge; `engine/js/mkdev.js` writes the same edits into other copies):
the binding and `run()` wrapper (only when `RNB_ENGINE` is set and not `0`), the facade at the restore line, `replay1()` on `run0()`, and the
one-line notice at the top of a check (server: after the doubles resample redirect; direct runs: before the first report). `prove_client.js`
keys the warm server by the switch (an engine-off server never answers an engine-on client) and restarts it when `engine/js`, the addon or
`dex.json` change.

**Ported for `brawly_loop.line`** (Fletchinder@Cheri Berry in the party): Flame Body, Cheri Berry and Roost. Roost needed Showdown's Type event
(`getTypes()` drops Flying while the volatile lasts; every type check goes through it), move `heal` data (battle.heal with the move as the
effect, which rnbmod floors: ROM `tryhealhalfhealth`), its condition's residual order (25, exported now even without an `onResidual`) and R&B
end-of-turn slot (35), and rnbmod's type restore at its end. Differential test on that party: 2,600 walks, 92,614 steps, 0 mismatches (280
Roosts, 252 Flame Body burns, 42 Cheri Berries per 600 walks).

**`brawly_loop.line` (line-planner 147bccc8 merged; through `tool/checker/prove`, i.e. the warm server with 6 worker threads; private
servers; load 12 to 16 with Caitlin's editor checker and other sessions running):**

| step | engine off | engine on | output |
|---|---|---|---|
| cold, the normal check (30 s budget for the exact pass) | 45.1 s: over budget, so a sampled estimate | 22.7 s: the exact report | (different kinds of report) |
| cold, exact (`--prove`, no budget) | 36.7 s | 19.2 s | identical |
| warm re-save (same text) | 1.9 s (5 pieces left from the cut-off cold pass) | 0.25 s (all cached) | identical |
| one edit (one case's move changed) | 5.5 s | 3.4 s | identical |
| `--final` (eps 1e-5) on the warm server | 70.6 s | 40.4 s | identical |
| `--tree --json`, cold | 41.4 s (line-planner 40.3 s) | 19.1 s | identical; engine off = line-planner |
| `--final --tree --json`, cold | 100.3 s | 64.0 s | identical |

`test.js`: 58/58 with the engine off and 58/58 with it on. The speed-up here (about 1.7x to 2x) is smaller than on the single-process runs
(4x): with the runs on the engine, what is left is JS (the AI model on cache misses, the checker's bookkeeping and tree code, worker start-up
and messages); phase 3 (AI native) is the next large step.

**Ported for Caitlin's `brawly2.line`** (Sealeo in the party; the file is only in her checkout, so it was checked on
`engine/test/brawly2_party.line`, same party, using Rollout and Brine): Oblivious (Intimidate block, Attract / Captivate / Taunt immunity; its
Attract / Taunt cure hands the run to JS because rnbmod then runs bookkeeping the engine lacks, and neither can occur in a fight the engine
takes), Brine, and Rollout (the lock, its `hitCount` / `contactHitCount` in the facade and the structure key, the move's own ModifyMove and
AfterMove events, rnbmod's release of the lock by a move's sleep / freeze). Differential test on that party: 2,300 walks, 84,533 steps, 0
mismatches (218 Rollouts, 124 Brines, 82 blocked Intimidates per 300 walks); shadow on the test line 11,658 runs clean; engine on vs off:
direct report at the default eps identical (152.3 s to 59.4 s), `--tree --json` identical.

**Ported for Caitlin's `roxanne.line`** (Leader Roxanne; the line from `claude-docs/line-10x/bench` uses Line syntax newer than this branch's
checker, "U-turn to X" and no else line, so it was checked on `engine/test/roxanne.line`: the same cases with those two written the older way, the
box copied next to it): the 40 missing callbacks. Abilities: Defiant (rnbmod: a player-side Defiant never triggers), Aura Break, Refrigerate,
Solid Rock, Poison Heal, Gluttony (`abilityState.gluttony`, which Iapapa now reads), and Insomnia (what Worry Seed gives); Swift Swim's onModifySpe
and Suction Cups' onDragOut are marked unreachable (section 7). Items: Focus Sash, Soft Sand, Rindo Berry (eaten inside the damage calc), Weakness Policy (useItem now applies
`item.boosts`), Chesto Berry. Moves: Knock Off (1.5x, rnbmod's removal after the hit's DamagingHit effects even when the attacker fainted, and the
`__rnbKnockedOff` flag), Grass Knot, Thousand Arrows (the Effectiveness events, `ignoreImmunity: {Ground: true}`, Smack Down's volatile and
Showdown's full `isGrounded`), Stored Power, Stomping Tantrum (rnbmod: the ROM's last-move-failed flag), Morning Sun (rnbmod's heal floor, NOT_FAIL at
full HP), Worry Seed (TryImmunity, `setAbility`), Ice Fang (two 10% secondaries: one die per roll, as prove.js asks), U-turn (the pivot:
`switchFlag` = the move, the switch request mid-turn, rnbmod's immediate replacement of a pivot user that faints after its hit), Helping Hand (fails
with no target in singles). Differential tests, 0 mismatches: Roxanne vs the line's party 500 walks / 16,399 steps (with `--cov`, which now also
counts every dex callback a walk runs: 281 Defiant boosts, 93 Focus Sashes, 104 Weakness Policies, 38 Rindo Berries, 217 boosted and 217 item-removing
Knock Offs, 255 Refrigerate type changes, 256 Solid Rock cuts, 262 Poison Heal heals, 363 Worry Seeds, 388 Morning Suns (60 at full HP), 350 U-turns,
97 Smack Down starts that failed) plus 3,000 walks / 96,756 steps; a Flying / Levitate / Insomnia / Iapapa party (`engine/test/roxanne_cov_box.txt`)
300 walks / 9,747 steps (32 Thousand Arrows on Flying, 20 Smack Downs that grounded a Levitate mon, 3 restarts, 4 sleeps blocked by Insomnia, 178
Levitate immunities); a mirror walk with a box party on the AI side (`RNB_FIX_FOE`: an AI U-turn into Iron Barbs, a player-side Defiant) 500 walks /
20,333 steps (11 pivot users replaced at once); Brawly's default party 300 walks / 10,739 steps. Shadow on the test line (eps 1e-2, 4 worker
threads): 41,056 runs, every eligible one on both (at least 39,996 counted; workers dump their counters every 1,000 runs), 287,698 AI calls compared,
0 mismatches. Engine on vs off: `--json` identical (two interleaved pairs), `--tree --json` identical (698 KB). Time at eps 1e-2 (the checker's own
seconds, load 13 to 43 with other sessions' benchmarks running): `--json` 109.1 / 99.7 s on JS, 77.9 / 63.9 s on the engine (CPU 106 to 112 s ->
70 to 81 s); `--tree --json` 103.7 -> 75.9 s wall. Only about 1.5x (Brawly: 4x): on this line the time left is JS outside the simulator, the
AI model above all (287,698 AI calls for 70,875 engine steps in the shadow run; this branch's checker still samples the AI's odds) and prove.js's
bookkeeping: phase 3.

**Ported for the planner's `a4_roxanne`** (`v2/evals/planner/runs/a4_roxanne`: Leader Roxanne against Hitmonlee, Linoone-Galar, Seadra,
Octillery, Huntail and Breloom): Poison Point (as Flame Body: contact, `randomChance(3, 10)`, the attacker `trySetStatus` psn), Clear Smog
(`onHit`: the target's boosts cleared; its `-clearboost` line is not one `readLog` reads) and a multi-hit range's hit count
(`hitStepMoveHitLoop`: [2, 5] is `battle.sample` of the gen-5+ 35/35/15/15 list, i.e. one `random(20)`, a 'die v/20' as `choose()` draws it;
other ranges `random(lo, hi + 1)`; Loaded Dice's dice as the JS, Skill Link and Loaded Dice holders refused as before). Differential test
with that party: 600 walks / 18,037 steps and 400 walks / 12,039 steps with `--log`, 0 mismatches (345 Clear Smogs, 328 Pin Missiles,
1,146 Poison Point checks). Shadow `--json`: 746,994 runs, 0 mismatches; NATIVECHECK + LOGCHECK `--json` / `--tree --json`: 687,905 /
694,673 native runs and 3,921 replays, 0 mismatches; `--json` and `--tree --json` identical to line-planner's JS. Time (eps 1e-3, 6 workers):
`--json` 167 s wall / 931 CPU-s on JS -> 16.7 s / 72 CPU-s on the engine, `--tree --json` 453 s / 1,220 -> 16.3 s / 75.

**Coverage today**: the Brawly parties and Caitlin's Roxanne party pass the capability check (4 trainers pass on their own side: Brawly, Roxanne,
Tuber Lola, Swimmer Jerome). The other `.line` plans in the repo need 18 to 36 more effects each after the Roxanne port (Edward 18 to 24, Mary 21,
Edwin 20 to 23, Claude 30 to 34, George 36; Dez, Gina and Matt are doubles or mega): phase 2.

### 5b. Phase 3: the AI's exact scoring native (built for the Brawly and Roxanne fights; branch line-fast-ai)
The checker's exact AI computes run in C++ inside the existing caches: `prove.js` asks `engine/js/ainative.js` first on every
`model('M')` miss (`ai.js scoreMoves` with `state.exact`) and every `sendIn` miss (`ai.js switchIn` with `opts.exact`, 2+ candidates);
the answer is the JS AI's, field for field (probs, detail[].move, detail[].scoreRange; probs, probsByIndex), or null and the JS AI runs.
- Data: `engine/gen/export_ai.js` writes `engine/data/aidex.json` (the calc dex `D.gen` with the items.js tables, `D.moveInfo`, both ROM move
  tables; generated by `make`, never by hand). Code: `engine/src/ai/` (`calc.cpp` = calc/dist gen789 `calculateSMSSSV` line by line with the
  Pokemon / Move / Field constructors; `aidmg.cpp` = engine.js `damage` + ai.js `viewDamage`; `aiscore.cpp` = `scoreMoves` exact with the
  aiexact.js enumeration order, and `switchIn` exact; `pack.cpp` + `engine/js/aipack.js` = the closed-world marshalling of the AI's calc
  views; `ai_addon.cpp` = the N-API entries). Compiled with `-ffp-contract=off`; sums and products in the JS order, so odds are bit-identical.
- Refusals: per call, anything not ported refuses. Since eng-dai (2026-12) nothing a legal R&B fight reaches does: what is left is Dynamax,
  tera, Z and Max moves, the `stress` / `pairwise` doubles options, two doubles targets of the same name (the JS keys its odds by name) and,
  in the raw calc only, Parental Bond. `RNB_ENGINE_STATS=1` + `node engine/js/aistats.js` list any reasons. Where the JS enumeration passes
  its limit of 2e6 outcomes (a foe with a guaranteed-crit move) the native answer comes from a lazy threat draw: the same odds up to rounding. The whole native AI turns itself off when `engine/data/aidex.json` is stale or when any JS file it
  mirrors changed (`engine/src/ai/PORTED_FROM`, the hash of `ai.js`, `aiexact.js`, `engine.js`, `data.js`, `mons.js`, the calc files,
  `export_ai.js`, `aipack.js`). After such a change: port it, then `node engine/js/aidiff.js all <corpus> --stamp` (every differential below
  against the JS AI as it is now; it writes the stamp only if all pass).
- Checks: a corpus of real computes (`engine/js/aicorpus.js`: `AICAP_DIR=<dir> node -r engine/js/aicorpus.js tool/checker/prove.js ...`,
  then `merge`); `engine/js/aidiff.js calc | vdmg | score | switch` (every calc call, every viewDamage call, every scoring and switch-in of
  the corpus, bit for bit); `engine/js/aifuzz.js` (random battles and randomly changed records, the JS AI as the oracle);
  `RNB_ENGINE_AIVERIFY=1` recomputes every native answer on JS during a real run and throws on a difference.
- Results (corpus of brawly2, roxanne, brawly, brawly_loop, brawly2_order: 52,007 scorings + 1,257 switch-ins; 357,955 calc and viewDamage
  calls): 0 mismatches; fuzz 99,815 calc battles, 15,456 scorings, 19,147 switch-ins identical. In situ every compute of the Brawly and
  Roxanne lines is native (edward 0%: status-move viability not ported; matt 8-18%). `--json` / `--tree --json` SAME engine on, off and
  vs line-10x-engine ceeac150 on all fixtures. brawly2 editor flow: cold 15.4 -> 12.3 s, late edit 7.1 -> 4.9 s, mid edit 2.7 -> 2.0 s;
  a model() compute 0.51 -> 0.10 ms (late edit), a switch-in compute 0.28-0.30 -> 0.12-0.14 ms.
- The views are packed straight from the battle's mons (`engine/js/aifast.js`; sim.js hands `scoreMovesLazy` / `switchInLazy` the mons the
  builders read): a template per static state of a mon (species, item, ability, level, nature, IVs, moves, types: the real `toCalc` view,
  packed once) plus the fields that change from state to state (boosts, HP, status, toxic counter, Focus Energy, the builders' retaliate /
  moved-first / slot / usable moves). Every template's first use per view kind is checked against the real view, bit for bit, and
  `RNB_ENGINE_AIVERIFY=1` checks every one. `engine/src/ai/FASTPACK_FROM` hashes the sim.js code it mirrors (`toCalc`, the two builders and
  what they call) and aifast.js: a change turns only the fast pack off (the views are built, as before) until `aidiff.js all --stamp`
  (which ends with a checker run that checks every view and answer) writes it again. `RNB_ENGINE_AIFAST=0` turns it off.
- HP boxes (`engine/src/ai/hptrack.h`): every read of a view's HP in the native AI is tracked, so an answer comes with the box of HP vectors
  over which every HP-dependent read comes out the same (comparisons such as kill checks against roll values and HP% thresholds narrow a
  half-line; HP-scaled base power and percentages narrow to the interval where their value is the same, found by binary search with the
  function itself; HP in any other arithmetic pins the point; the move pipeline fixes the player's HP's rank among the roll values). For any
  HP vector in the box the answer is the same, bit for bit. Two reuses: (1) a process-wide store keyed by the packed inputs with the views'
  HP masked (compared bit for bit) serves every native compute whose HPs fall in a stored box (scorings and switch-ins); (2) at the AI's
  turn-start pick (the run's first choice: the inputs are the snapshot's but for the actives' HP) an answer is kept under prove.js's key
  without the HPs and serves `model()`, the engine's lean picks (`modelPeek`) and its turn answers (`turnAnswer`, before the facade is
  opened), skipping the views, the packing and the compute. JS answers are not boxed. `RNB_ENGINE_AIBOX=0` (off) / `=store` (store only);
  `RNB_ENGINE_AIBOXVERIFY=1` recomputes every reuse and compares (answers, and the turn-start reuse's inputs), throwing on a difference.
  `aidiff.js box` checks HP points inside every corpus box against the native point compute and the JS AI; `aifuzz.js --box K` does the same
  on random inputs.
- Doubles: `scoreMovesDoubles` (aiscore.cpp `scoreMovesDoublesExact`), its send-in (field spread, partner) and the Perish Song switch, with HP
  boxes (sources: the mon, its partner, the two targets); prove.js asks it on a `model('D')` miss.
- `engine/src/ai/fromBattle.{h,cpp}`: every AI decision straight from an engine battle, no JS: singles `aiMoveDecision` / `aiSendDecision`;
  doubles `aiSlotDecision` per slot in the order the game asks, `aiSlotSend`; the tag partner `aiPartnerDecision` / `aiPartnerSend`,
  `oursLeft`. Each gives the whole distribution over final choices (coins and switch targets multiplied in) and its HP box; the header lists
  every battle field read. AI memory a battle does not hold: `AiExtra` (IVs, a pending Wish) and `AiMem` (doubles). Checked by
  `engine/js/aibattle.js` (views and state field by field, distributions against sim.js / sim2.js) on random walks.
- prove.js's cache hits (every `model()` call) derive the lowest-score view, the sorted labels, the weights and the one-pick answers once per
  cached answer (a WeakMap), instead of on every call; the answers handed back are shared (the callers only read them).
- Left: the native side's copies (AMon with strings, one calc per viewDamage).

### 5c. Phase 5 (started): whole runs on the engine
prove.js's search (pop, its corners and probes) stays in JS; what moved is the run under it. A run of a `.line` case is the case's fixed act,
the AI's turn-start move pick and native steps; at a plain turn start (both sides on move requests) the engine now runs it whole:
- `run0` asks `native()` first: the turn facts per snapshot and act (p1's choice from the act, the start fieldReads, the AI's request), the
  AI's answer at this HP point from prove.js's own cache (model()'s key: the snapshot id, 'M', hpk()), the hard-switch block's first gate
  on the answer's lowered scores alone (ai.js hardSwitchPossible with stand-ins that throw if it reads more), then ckOpen, the act taken as
  the policy's first call takes it (`takeFact`), the AI's pick (aiMoveChoice's choose() call: weights, label, mv; sim.js sameMove's index),
  both choices stepped at once and one facade refresh at the end. A send-in before our next choice goes on through the facade's drive().
  The run's tail (`runTail`: structure key, step events, fieldReads, eq) is shared with the facade and JS paths.
- An answer that is not cached is computed first: prove.js `aiTurn` runs sim.js aiMoveChoice on the facade at the HP point up to its
  pick (the probe at position 0), so the answer lands in the caches exactly as the run's first pick would put it there.
- aiOdds at the first pick and flow()'s probe tasks with an empty tape are answered without a run (`turnOdds`, `turnPick`): the answer's
  weights, the choice, and the next die from stepping both choices on the engine from the start state.
- Not native: snapshot runs (repOut: the next step needs a Showdown snapshot), --tree's replays and walks, a probe of the first pick,
  doubles, `--merge-picks`, shadow mode. Facade runs still take the cached pick without sim.js (`leanMove`).
- Switches: `RNB_ENGINE_NONATIVE=1`, `RNB_ENGINE_NOLEAN=1`, `RNB_ENGINE_NOAITURN=1`; checks `RNB_ENGINE_NATIVECHECK=1` (every native run
  also on the facade path, results compared), `RNB_ENGINE_LEANCHECK=1` (every cached pick also through aiMoveChoice), `RNB_ENGINE_ODDSCHECK=1`
  (every answer without a run also run).
- Checked on brawly2, roxanne, brawly_loop, brawly2_order and brawly: `--json` and `--tree --json` identical engine on vs off and vs
  line-10x-engine 57306911, the three checks 0 mismatches, shadow 0 mismatches, forced fallbacks identical, test.js both ways, both editor
  flows identical request by request. 98-99% of the runs are whole native runs. prove() CPU in the editor flows (vs line-fast-ai 478e8b71):
  brawly2 cold -21%, late edit -20%, mid edit -9%; roxanne cold -26%, late -17%, mid -23%. Details and what is left: `engine/NOTES.md`.

### 6. Porting playbook (one effect)
1. `capability.js <trainer>` names the missing callbacks. Read the effect's code as the simulator runs it (dump `fn.toString()` from the patched dex,
   as `engine/gen/export.js` does) and every `rnbmod.js` hook that names it (`grep -n <id> tool/sim/rnbmod.js tool/sim/sim.js`).
2. Port each callback into `effects.cpp` (or the core path it lives in) and `reg(...)` it; order / priority / subOrder come from dex.json.
3. Add the core-coded ids it relies on to the capability list if they are not handled.
4. Build a fixture for a fight that uses it (`engine/js/fixture.js` takes a party and a trainer), run `diff.js --seeds 500 --steps 80 --cov`, and check
   the coverage line shows the effect firing (the callback counts say whether it acted, not only ran). Zero mismatches or it is not done. A branch
   the fight never reaches gets its own walk: a coverage box in `engine/test/` (another mon, another level) and, if needed, `RNB_FIX_FOE`.
   Then check the effect's data too: a pure-data field `getDamage` / `runMoveEffects` do not read must be refused (`unmodelledData`).
5. Never hand-adjust data; re-run `engine/gen/export.js` (the Makefile does) when `tool/sim/rnbmod.js` changes.

### 7. Known gaps
- Phase 2 needs a move-level list in the capability rule: `rnbmod.js` special-cases 23 moves by id (`move.id === '...'`: Burn Up, Flare
  Blitz, Fling, Mirror Move, Psych Up, Shell Smash, Spit Up, Struggle, Thunder Wave...), and a pure-data move it special-cases would pass the
  callback check. The Brawly moves are covered by their own differential runs.
- Not built: Struggle, side conditions / weather / terrain (refused), charge / recharge moves, doubles, megas,
  Transform / Illusion, `attackedBy` (Revenge, Avalanche, Counter, Metal Burst, Assurance).
- The facade renders the log lines the checker reads (`stepEvents`, `movedFirstLast`); for `--tree`'s replays it renders every line
  `tree.js` `readLog` reads, from LOGX records (`hooks.h` LogX, `js/logx.js`; `RNB_ENGINE_LOGCHECK=1` and `diff.js --log` compare them with the
  JS log). The death traces' walks of snapshot replays run on the engine with walk tokens (the engine state after a step instead of a
  Showdown snapshot; `engine/NOTES.md`); the `RNB_SIM_AFTER_EXPLOSION` and forcing env options run on JS.
- `Iapapa` and the other confusion berries: the R&B path that confuses the move's target when the holder's nature lowers the berry's stat is not
  ported; the capability rule refuses that combination (Kubfu is Jolly, so Brawly is fine).
- Marked unreachable instead of ported (the capability rule accepts them): Swift Swim's onModifySpe (rnbmod's speed formula replaces the event and
  its x2 needs rain, which is refused), Suction Cups' onDragOut (only forced switches run DragOut: Roar, Dragon Tail, Red Card are refused),
  Helping Hand's onTryHit and volatile (an adjacent-ally move: in singles it ends with `-fail [notarget]` before any hit step). Porting
  forced switches or doubles must port these first. Knock Off's onAfterSubDamage is ported but only Substitute (not built) fires it.
- Refused by the capability rule since the Roxanne port (they passed it before and the engine got them wrong; no native fight used them):
  `move.damage` data (Seismic Toss, Night Shade, Dragon Rage, Sonic Boom: no damage at all), `overrideOffensiveStat` (Body Press), `selfBoost`
  (Clanging Scales), `slotCondition` (Wish), a single-target `pseudoWeather` (Plasma Fists), `smartTarget` (Dragon Darts), `multiaccuracy`
  (Population Bomb). Since modelled in getDamage (2026-11-29, the planner's Mary and Edward fights): `ignoreDefensive` (Sacred Sword, Chip Away,
  Darkest Lariat), `overrideDefensiveStat` def / spd (Psyshock, Psystrike, Secret Sword), `overrideOffensivePokemon` 'target' (Foul Play).

- Our side's moves count only when the plan names them (checker_run.js partyProblems, the used-moves rule; engine/NOTES.md "Engine coverage"):
  a move the engine lacks is refused when a run chooses it (Battle::choose, a per-move table from capabilityProblems), and that run falls back
  to JS; tryAt's goal options are sent to JS before they start. Flare Blitz stays refused (rnbmod thaws a frozen target before its burn roll).

### 8. Files
- `engine/gen/export.js` -> `engine/data/dex.json`, `engine/src/ids.h` (generated, not committed; `make` regenerates them). `engine/gen/census.js`: the usage census.
- `engine/src/*.cpp|h`, `engine/Makefile` (`make` builds `build/rnb_engine.node` and `build/bench`).
- `engine/js/fixture.js`, `convert.js`, `diff.js` (differential test), `bench.js` (benchmark, `--dump` for the native bench), `capability.js`
  (per-fight check, `--survey --curve`).
- `engine/src/hooks.h|cpp` (checker instrumentation), `engine/src/checker.cpp` (the checker binding: per-instance states, dice callback,
  output stream, facade view), `engine/js/checker_run.js` (facade, run wrapper, shadow / trace / stats), `engine/js/capcore.js` (capability
  rule without `tool/` requires), `engine/js/mkdev.js` (the hook; hooked dev copies; `--apply`), `engine/js/stats.js`.
- `engine/test/`: test lines and boxes: `brawly2_party.line`, `roxanne.line` (+ `roxanne_box.txt`), `roxanne_cov_box.txt` (the Roxanne box plus a
  Levitate Flygon, an Insomnia Shuppet and a Defiant Pawniard, for the coverage walks).
- `engine/NOTES.md`: working notes with every measurement.
- Phase 3 (the AI): `engine/gen/export_ai.js` -> `engine/data/aidex.json` (generated); `engine/src/ai/*` (+ `PORTED_FROM`, `FASTPACK_FROM`);
  `engine/js/ainative.js` (the checker's entry), `aifast.js`, `aipack.js`, `aicorpus.js`, `aidiff.js`, `aifuzz.js`, `aibattle.js`, `aistats.js` (section 5b).
