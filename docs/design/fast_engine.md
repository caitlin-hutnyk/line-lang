# The fast engine

The checker plays fights on `engine/`: a C++ port of the JS simulator (`@pkmn/sim` with Run & Bun's changes, `tool/sim/rnbmod.js`) and of the AI
model (`tool/lib/ai.js`). The JS versions stay the reference: the engine copies them, quirks included, and is tested against them die by die.
Without a build of the engine the checker still works, on the JS simulator, but slower and less precisely.

## The fight player

`engine/src/pop.cpp` (fights), `engine/src/popai.cpp` (the AI) and `tool/checker/pop.js` (the plan's side) answer every normal check.

- A pass is a population of weighted fights, played side by side one turn at a time on all threads. A fight at rest is stored as its difference
  to the start state, about 1 KB.
- Fights in the same situation under the same case form a group, drawn again by weight each turn. Rare branches keep fights of their own and the
  weights always add up to 100%.
- The plan is asked in JS, once per distinct situation; the AI's answers are remembered by everything it reads.
- Passes are independent, so their spread is the error bar. After each pass the player learns which situations decide deaths and wins and sends
  the next pass's fights there; that changes the noise, never the expected numbers.
- The branch tree (`poptree.inc`, `tool/checker/poptree.js`) is drawn from the same fights as the report.

How the time limits and error bars work is in [the checker reference](../reference/checker.md). Two older checks remain for what the player does not
do: a branch search (`--prove`, `--ai any`, JSON rule plans) and a JS sampler (what the engine refuses, below).

## Architecture (`engine/src`)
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
- `effects.cpp`, `eff_abil.cpp`, `eff_items.cpp`, `eff_moves.cpp`: one C++ function per Showdown callback for the ported effects, the registry, and `capabilityProblems`.
- `io.cpp`: state JSON in / out (the format `engine/js/convert.js` produces from a live battle).
- `addon.cpp`: `load`, `run` (diff harness), `capability`, `bench`, `reg` / `runReg` (integration-shaped calls). `bench.cpp`: native benchmark.
- `pop.cpp`, `popai.cpp`, `poptree.inc`: the fight player (above). `hooks.cpp`, `checker.cpp`: what the older branch check reads from a step.
- `ai/`: the AI and the damage calc in C++ (`tool/lib/ai.js` and `calc/`, ported). It reads `data/aidex.json`, exported by `gen/export_ai.js`.

## Parity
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

## Adding an effect
1. `capability.js <trainer>` names the missing callbacks. Read the effect's code as the simulator runs it (dump `fn.toString()` from the patched dex,
   as `engine/gen/export.js` does) and every `rnbmod.js` hook that names it (`grep -n <id> tool/sim/rnbmod.js tool/sim/sim.js`).
2. Port each callback into the `eff_*.cpp` file it belongs to (or the core path it lives in) and `reg(...)` it; order / priority / subOrder come from dex.json.
3. Add the core-coded ids it relies on to the capability list if they are not handled.
4. Build a fixture for a fight that uses it (`engine/js/fixture.js` takes a party and a trainer), run `diff.js --seeds 500 --steps 80 --cov`, and check
   the coverage line shows the effect firing (the callback counts say whether it acted, not only ran). Zero mismatches or it is not done. A branch
   the fight never reaches gets its own walk: a coverage box in `engine/test/` (another mon, another level) and, if needed, `RNB_FIX_FOE`.
   Then check the effect's data too: a pure-data field `getDamage` / `runMoveEffects` do not read must be refused (`unmodelledData`).
5. Never hand-adjust data; re-run `engine/gen/export.js` (the Makefile does) when `tool/sim/rnbmod.js` changes.

## What the engine refuses
Every ability, item and move of every trainer mon is modelled, in singles, doubles and tag battles. What is refused is named in the report ("the fight player: ... the engine lacks (x)"), and that plan runs on the old path:
- **A few of our own mons' choices**: 72 abilities, 132 items and 146 moves that no trainer has (Rivalry, Damp, Stakeout, Cloud Nine, Transistor,
  Pickpocket, Copycat, Assist, Lock-On ...). `capability.js` lists them for a fight.
- **Cases inside ported moves**: Secret Power in a terrain or with Parental Bond, Transform into a mon under Roost or Dragon Cheer, Baton Pass of
  Power Trick / Power Shift, Metronome drawing one of the pool's moves above (Lass Tiana), Mirror Move or Metronome calling Surging Strikes or
  Double Iron Bash (the game freezes), Mirror Move against a last Mirror Move (endless in the JS AI too).
- **Plans**: `--ai any`, JSON rule plans, `--prove`.
- **Known differences of the JS simulator from the game, copied as they are** (the engine mirrors the simulator): Tri Attack's freeze does not
  cancel Bide or Outrage; a failed, choice-locked Triple Kick loses 1 PP; an Eject Pack on turn 0 can swallow a later Intimidate.
