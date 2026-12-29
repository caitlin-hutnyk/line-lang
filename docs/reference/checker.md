# Line checker

Checks a written battle line: the C++ engine plays the plan in tens of thousands of weighted fights against the trainer AI's exact odds (singles, doubles, tag battles and gauntlets) until every
number is known to about +-0.1% of fights, usually in one to three seconds. `--prove` and `--ai any` work through every AI choice and die by branches instead.

    tool/checker/prove <plan.json>                 AI model: odds of every death, and what causes them
    tool/checker/prove <plan.json> --ai any        strict: the AI may click any legal move; PROVEN SAFE or a replayed counterexample
    options: --final (a third of the usual error bar, up to 30 s)  --prove (by branches)  --set key=json (override a plan field)  --full (keep going past 5% death risk)  --eps 1e-6 (--prove: drop rarer branches)  --json  -v

The first call starts a warm server (exits after 30 idle minutes); results of unchanged situations are reused. It runs one worker thread per
core share (cores / lock slots, 2..8: 6 on a 12-core Mac with 2 slots; `RNB_PROVE_JOBS=n` overrides) and restarts itself only past ~0.6 GB + 0.3 GB
per worker of live memory (measured after a GC once RSS passes that cap: RSS alone counts garbage V8 has not collected yet, and a big `--tree`
save left ~4 GB RSS with 1.1 GB live, which restarted the server on every save). `--tree` keeps its replays (keyed like the proof cache:
snapshot, HP, dice, action; up to ~30000 in the editor's server, never evicting one the current tree uses), `--try`'s options per
unchanged plan, and a snapshot template per node, so an editor save re-runs only the branches an edit changed (a real brawly2 at 40 turns,
2026-11-28: unchanged re-save 21-36 s -> ~1-2.5 s). The proof cache drops its least recently used entries instead of clearing itself past
4000 (that cliff made the save after any edit of brawly2 re-prove everything, ~90 s). If the server dies before it answers (V8's heap
limit on a big line, a crash), the client starts a new one and asks once more; it used to wait 40 s and print "server did not start". `--quick` prints a coarse pass first (eps x10, under a `PARTIAL` line; its JSON line has `"partial": true`), then `EXACT` and the
normal report, which is always the last one. Speed shortcuts (2026-11-27), each giving the same answers, each with an off switch for
comparisons: `--slow-events` (sim/fastev.js: no handler search for an event nothing in the battle listens to), `--slow-restore` (snap.js restoreFast:
copy a per-snapshot template instead of deserializing; `tool/checker/snap_test2.js <snapshot files>` checks copy == restore object by object). The
AI's calc views are built only when its answer is not cached (sim.js), AI answers are shared between workers, odds probes go out in chunks.
Answers no longer depend on worker timing (2026-11-27): outcomes are sorted in a total order (dice, HP box, then every other field) and
pruned weight is summed in a fixed order, so any worker count gives byte-identical JSON (test.js: `--reverse-arrivals` must change nothing).
Before, outcomes tied on dice and HP box kept their arrival order, which moved flow()'s seeded draws (a real Brawly line: 13.11-13.25%
death run to run).

## Plan file
    trainer   name as `./dex find` prints it
    box       box export (default: the nearest box.txt or box/box.txt, from the plan's folder up)
    party     ["Mon@Item", ...], first = lead
    start     {"Mon": HP} or {"Mon": "HP:brn"}
    sacks     ["Mon", ...] planned deaths: shown, but not counted as risk
    rules     read top to bottom, first match wins: {"when": "<condition>", "do": "move X" | "move X mega" | "switch Y"}
Conditions use `foe`, `me`, `forced` (a replacement or pivot is being chosen), `hp('Mon')`, `full('Mon')`, `dead('Mon')`, `status('Mon')`, `foehp`, `foestatus`,
`first` (our active mon's first turn in: First Impression / Fake Out work), `web` (a Sticky Web on our side), `fweb` (our Sticky Web on the foe's side), `rocks` (Stealth Rock on our side)
with `== && || !`. A `switch` to a fainted or active mon is skipped. With no matching rule a replacement is the next living mon; a missing move rule is reported as MISSING RULE.

An unknown condition names the rewrites that parse: `unknown condition "Torterra def -1": did you mean "me def -1"?` (stages take `me`/`foe`, not a mon's name; stat and status words like `defense`, `speed`, `burned`, `badly poisoned`; typos of fixed words like `frist turn`). `line.js` `suggestCond`.

## Reading the result
- PROVEN SAFE: every branch was followed. `--ai any` = no AI click matters; AI model = nothing the model can do.
- SAFE: no death found, but branches rarer than `--eps` were dropped (their total is "Not followed").
- RISK: P(any unplanned death), per mon, causes. STOPPED: already over 5%. INCOMPLETE PLAN: a state has no rule.
- NOT SAFE (`--ai any`): comes with a fight replayed on the real sim.
- The steps list is grouped by matchup and click; HP = range over all branches. One step = one decision (a pivot or replacement is its own step).
- "unaccounted" must be about 0: it is the probability that the odds bookkeeping lost. Above ~1% do not trust the odds.

## How it works
Situations that differ only in HP are one case with an HP range. Each AI choice and die is run at the ends of the range (damage bounds skip the runs when nothing
the game reacts to lies inside); if the outcome differs, the range or the damage roll is split at the exact value. Odds: each case also carries up to 300
weighted HP points, moved through the proven branches with exact damage tables; AI odds that change with HP are asked at those points.
A case whose odds do not add up hides an AI pick made only inside its HP range (a send-in that changes with our HP: Brawly sends Combusken only at
Masquerain 32-42): it is redone, asking the AI at points inside the range and at the HP points and damage rolls where that pick showed up, and follows it.
Its branches too rare to follow are then priced at the case's HP points too, not at the low end of the range (where such a send-in is never made).

## The fight player (the default check)
`engine/src/pop.cpp` (fights) + `engine/src/popai.cpp` (the AI) + `tool/checker/pop.js` (the plan's side).
- A *pass* is a population of weighted fights played side by side, turn by turn, all on the engine. Fights in the same kind of situation (same mons, statuses, items, stages, volatiles and field; same case)
  form a group, and a group's fights are drawn again from it by weight each turn, so rare branches keep fights of their own instead of being dropped and the weights always add up to 100%.
- The plan's logic stays in JS but runs once per distinct situation, not per fight. Two situations that no condition of the plan can tell apart are one.
- About 12 passes are played. They are independent, so their spread is the error bar: `unplanned death 2.00% (+-0.05%)` is one standard error, and two of them hold the true number 19 times in 20. It stops once that
  is 0.05% (0.02% with `--final`), or after 8 seconds (30), counted from when you asked.
- After each pass it learns, from the end of the fights backwards, which situations decide deaths and wins, and spends the next pass's fights there. This only decides where fights go: the numbers are unbiased whatever it
  learnt. A check after an edit starts from what the last one learnt. The first dice of a group are drawn evenly spread (a Kronecker sequence), which cuts the noise again.
- The AI's answers are remembered by everything it reads (`fromBattle.h` lists it) with the HP ranges they hold for; `RNB_PROVE_AIVERIFY=1` works every remembered answer out again and compares.
- What it cannot play (a move, ability or item the engine lacks; the notes in `RNB_PROVE_POPSTAT=1` say which) is checked the old way: singles by branches, else by the JS sampler below.
- Until 2026-12-28 singles were checked by branches (`--prove`). That check keeps a few HP points per branch, and its odds were off by up to 0.4% of fights where a death hung on one late HP range (it printed no error bar for that).

## Limits
- `--prove` is for singles. It proves the line on our sim + AI model; a sim or AI bug is invisible to it.
- Safety across an HP range rests on testing its ends and every known HP threshold (audited by `--verify-bounds` and `--fuzz N`), not on a formal proof.
- `--prove`'s odds are estimates from weighted HP points (up to 0.4% of fights off), not exact numbers: use the plain check for odds.
- An AI pick made only inside an HP range is found because the odds stop adding up. If the AI makes the same pick at both ends of the range and at every point
  asked, a pick made only between them is not seen, and its share counts as that pick.

## The JS sampler (what the engine cannot play yet)
`sample.js` plays real fights on the unmodified JS simulator, turn by turn, as weighted battle snapshots. Rare situations keep a few
runs each instead of being dropped (no lost probability), AI crits are drawn 3x as often and weighted down, and a turn already played with the same battle, action and dice is reused.
- `RNB_PROVE_JSSAMPLE=1 ... --sample` forces it (an independent reference for the fight player). `--n 400` fights (draft), `--final` 4000.
- Draft: about +-0.5 points on a 2% risk. A risk under ~0.5% can be missed at 400: "none seen (under about X)" means exactly that. Price it with `--final` (+-0.15).
- `--try` tries every joint option of both slots (about 130 at a lead, a few seconds).
- Tag battles (Archie at Mt. Pyre, Maxie and Tabitha at the Space Center): `sim2.js` `TAG_PARTNER` / `tagHooks`. The NPC partner is slot 2 of our side; one action per
  case; not with `--prove` or `--ai any` (they say so). [Syntax](../syntax.md#tag-battles).
- Doubles cases: `A HP + B HP vs X HP + Y HP -> Move > Target | Move2`; see `line.js`, example `plans/dez.line`.
- Each open spot (planned and unplanned steers) says what the AI picks there: `AI: Emolga: Discharge 100%; Marowak: Flamethrower > Grotle 41%, ...`,
  the AI's exact odds per AI mon over every sampled battle that reached the spot, weighted. Doubles: `sim2.aiMoveOdds` (slot 1, then slot 2 for each of
  slot 1's picks, since slot 2 reads its partner's move this turn). Sampled singles, so gauntlets too: `sim.js` `aiMoveOdds`, which also counts the AI
  switching out (`AI: Bewear: switches to Mienshao 50%, Body Slam 13%, ...`). A send-in spot has none (the AI has no move to choose). `RNB_NO_STEER_AI=1` turns it off.
- `--ways`: under each open spot and each listed cause of death, its likeliest two ways in, turn by turn (the enumerating checker has no `--tree` for doubles, and in singles it can drop most of
  a spot: Moody). Singles tell a turn in the tree's words (`beats.js`), with the mons' status and stat stages: `T16  Salazzle 88 vs Glalie full (atk -1, spa +2)  [line 19] Flamethrower`. Each sampled fight carries the steps it took;
  ways are told apart by their plan lines and who fainted or came in, and each prints its heaviest fight:
  `way 70.5%:` / `T2  Grotle 73 + Hariyama full vs Simipour full + Sneasel full  [line 9] switch Togedemaru | Vital Throw > Sneasel` /
  `Togedemaru came in; Sneasel: Ice Punch > Hariyama; Hariyama ate Sitrus Berry; ...`. The editor always asks for it (an exact report ignores it) and shows it as "How you get here" / "How it happens".

## Tests
`tools/node/bin/node tool/checker/test.js [--audit]` (also the Line syntax, then blocks, next's then memory, the tree schema and the Brawly fixture's tree). Audit flags on `tools/node/bin/node tool/checker/prove.js <plan>`: `--mc N` (unmodified sim), `--fuzz N`, `--verify-bounds -v`, `--no-cache --jobs 4`.

## Case-statement lines (.line): the way to BUILD a line
Start from the header alone, add one explicit situation at a time, rerun. Only new situations are simulated. A spot no case covers is an
**unplanned steer**; `-> steer` on a case is a **planned steer** (you steer there on purpose). Line has no `else`: a line starting with `else` is a
PLAN ERROR (`line 50: else isn't part of Line any more: spots no case covers are unplanned steers; delete this line`).
Format and conditions: top of `line.js`; example: `plans/matt.line`.

    Araquanid 1-169 vs Mamoswine any if foe web -> Liquidation     # our mon + HP vs foe + HP -> action
    Kingdra fainted vs Kartana any          -> send Pyroar     # send = after a faint/pivot; switch = instead of a move
    Primarina vs Dragapult -> Moonblast                         # HP is optional: no HP = any HP (fainted too); any = above 0
    Togedemaru vs Combusken:                                    # matchup block: indented "[if] [conditions] -> action" lines
      first turn -> Fake Out
      -> Spark
    Masquerain vs Kubfu -> Gust                                 # the main line: flat, one case per step
      if me 1-21 -> switch Grotle                               # if: a divergence, once under the step it leaves from (only on branches out of it)
      if flinched -> Gust                                       #   last-turn events: flinched, me/foe crit, <mon> ate <item>, <mon> came in
      if Lopunny came in -> lopunny_phase                       #   -> name: a multi-turn branch goes to a def (a phase)
      then:                                                     # then = if; then: opens a block; a line with no "vs" continues the step's matchup
        Grotle vs Kubfu -> Razor Leaf
    any vs Kartana -> steer                                     # any = any mon; -> steer = a planned steer (still a coverage error at 0.1%+)
    def lopunny_phase:                                          # a phase: flat cases, at the left margin wherever a case can go; hands on with -> name
      Masquerain vs Lopunny -> switch Togedemaru
      Togedemaru vs Lopunny if first turn -> Fake Out

- `tool/checker/prove x.line`: each case's use and death share, then two lists: PLANNED STEERS (`-> steer` cases: line, share, a case line to paste)
  and UNPLANNED STEERS (no case covers the spot, or the case that matches can't act: situation, HP, turn, party), and the total risk with
  `planned steer X%   unplanned steer Y%`. Draft accuracy (eps 1e-3). JSON: `planned`, `plannedBy` `[{line, p}]`, `unplanned` (`--tree --json`: in `summary`).
- `--try` (biggest uncovered spot) or `--try "Kingdra vs Dragapult"`: every legal move/switch one turn ahead: deaths, KO odds, what comes next, the AI's moves there. `--try "A vs X #2"` picks the next likeliest version. Reports list the AI's moves per case.
- `--final` (eps 1e-5) before trusting the numbers; `--ai any` for a proof against any AI click.
- First matching case wins. "xN" = turns spent in the case per fight (automatic turns not counted). "too rare to follow" counts as unchecked, like steer.
- `if` / `then` cases: on a branch where their parent case acted, they are tried before the top-level list (latest parent first); elsewhere they never apply.
  An `if` line keeps its parent's matchup, except that a mon in a `came in` event takes its side's slot and the parent's foe named `fainted` frees the foe slot.
  When none matches, the parent repeats while it still matches.
- **Last-turn events** (`flinched`, `me crit` / `foe crit`, `<mon> ate [<item>]`, `<mon> came in`, negate with `not`): what happened on the step
  that led to this decision, exact per branch (each branch's own battle log). Branches that differ in an event some case in reach asks about stay
  separate situations (only those). At the table `next` needs them said: `--events "flinched, Kubfu ate Iapapa"`. The ROM harness refuses them for now.
- **`<move> ready`** (Protect-like moves: Protect, Detect, Endure, Spiky Shield, King's Shield, ...): that move is certain to work if clicked now: PP left,
  not disabled, and no streak (it did not just work last turn). A streak move that failed, or a turn of anything else, makes it ready again. Second in a
  row works 1 in 2, then 1 in 4, 1 in 8 (read from the ROM). In doubles it is the mon of the case that knows the move; name it if both do:
  `Carracosta Protect ready`. `Togedemaru vs Qwilfish if Spiky Shield ready -> Spiky Shield`. At the table `next` reads the game's counter, which other moves
  don't clear: if our mon did something else last turn, say `--events "Spiky Shield ready"`.
- **Fainted mons:** `<mon> fainted` and `<mon> alive` (negate: `not <mon> fainted`) ask whether a mon is down right now, at any later decision. There is no
  `dead`. A send-in is written `Octillery fainted vs Carracosta -> send Hitmonlee`; `Octillery vs Carracosta if Octillery fainted -> ...` is a PLAN ERROR that says so.
- **Helpers / phases:** `def name:` with cases under it (full cases or matchup blocks); `-> name` calls it: its cases decide at once and stay in reach on that branch,
  and what it leaves uncovered falls through to the cases below the caller.
- **if lines don't nest.** The main line is flat; a divergence is an `if` / `then` under its step (any ordinary case: a main-line case, a matchup-block
  line, a def's case); a multi-turn branch goes to a `def` (a phase, which can hand on to the next phase). An `if` / `then` directly under another
  `if` / `then` is a PLAN ERROR saying so.
  Branches with different then-parents behind them stay separate situations. `next` keeps the parents it named per fight (`next x.line --new` at the start of an attempt; `--after 12,15` by hand).
- **Joining conditions:** `if first turn, Fake Out left` and `if first turn and Fake Out left` mean the same.
- **Pivots:** `Togedemaru vs Solrock -> U-turn to Linoone-Galar` uses U-turn and, at the send prompt it causes, sends Linoone-Galar (ahead of
  any other send case, for that one decision only; if the move didn't switch, it lapses, and so it does when the pivoting mon fainted that
  turn: a Dark Pulse before the Flip Turn or a Destiny Bond leaves an unplanned steer `Floatzel fainted vs Houndoom [send]`). Only moves that switch you out take `to` (U-turn,
  Volt Switch, Flip Turn, Parting Shot, Teleport, Baton Pass). A plain `Togedemaru vs Solrock -> send X` still answers any other send prompt there.
- **Several foes of one species** (Phil's three Luvdisc): `foeNames` (line.js) gives each its own name, `Luvdisc Lv80` when the levels all differ,
  else `Dratini-2` by party order. `NAMES` and the battle's own log use it, so reports and events say which one. The plain name matches any of
  them; where one mon is meant (a condition on another foe, `save:`) it is a PLAN ERROR that lists the names. `Lv80`, `lvl80` and `-Lv80` are
  the same. A form works the same way: next to `Dugtrio-Alola`, `Dugtrio` is only the plain one.
- **Saving a move:** `save: Togedemaru Fake Out for Combusken, Poliwhirl` keeps one Fake Out back for each listed foe that is still alive
  (list a foe twice to keep two). `Fake Out spare` is true when Togedemaru has PP left beyond that (the foe that's in now releases its own),
  so `Togedemaru vs Lopunny if first turn and Fake Out spare -> Fake Out` never spends one that's saved; `Fake Out 2+ spare` takes a count.
  A Fake Out case against a foe that isn't saved for, with no `spare` or PP count on it, gets a warning that it can spend a saved one.
- **PP:** `Fake Out left` / `no Fake Out left` is true when our active mon can / can't still use the move (out of PP, or disabled), e.g.
  `Togedemaru vs Hitmontop if first turn, Fake Out left -> Fake Out`. With a count it's the PP left, in the HP number style: `Fake Out 2+ left`
  (save the last one for later), `Fake Out 1 left`, `Fake Out 1-2 left`. A steer that comes from a move out of PP suggests the `no <move> left` case.
- **The foe's PP:** `foe Bolt Beak left`, `no foe Bolt Beak left`, `foe Bolt Beak 1-2 left`; a foe the case names can stand for `foe` (`Dracozolt Bolt
  Beak 0 left`; in doubles `foe` is the first one written). It is the PP itself: a move that a Choice item or Disable blocks still has its PP. A move
  the foe doesn't know is a PLAN ERROR that lists the ones it does. In a plan with such a condition every foe move keeps its exact PP in the
  structure key (elsewhere a move with 3 PP or more counts as "plenty"): which move runs out first decides a stall. Not in a trust block's `ends:`.
- **Locked-in turns** (two-turn moves, Outrage / Rollout, recharging): the game has no menu there, so `pieces()` returns the automatic action
  (`autoAct` in prove.js) before any case is tried: never a steer, never blocked. The step keeps the case that started the move (a death there
  counts under it), is not counted in its "xN", and the tree calls it `Bounce (automatic)`. Struggle still needs a case. Same in sampled fights.
- **Turns per fight:** a `.line` file is followed for 40 turns (decisions), enough for a six-mon fight with pivots; a `turns: 60` header line
  changes it for that file, and `--horizon N` on the command line wins over both. Fights still going at the cap show as "still going" (verdict UNFINISHED).
- **Cases that never run:** a case that an earlier case in the same scope always beats (same mons or `any`, HP ranges that hold its ranges, a
  subset of its conditions, the same kind of decision) is flagged before any simulation: `WARNING line 20: never runs, line 17 matches first (put
  the narrower case above it)`, and in `--json` / `--tree --json` `warnings` as `{"kind": "shadowed", "line": 20, "by": 17}`. A narrower case above a
  wider one is right and never flagged; a case that could run but did not in this run just shows `unused`. A move or switch is only picked while
  your mon stands (after a faint you pick a send-in), so a move/switch case for a fainted mon says so instead: `WARNING line 39: never runs: after
  Flaaffy faints you pick a send-in, not a switch (write -> send Grotle)`, `{"kind": "never", "line": 39}` (no `by`).
- **A switch to the mon already in:** `WARNING line 17: when Paras is in, this switches Paras to itself; give Paras its own Combusken case above
  this line (line 19 is below it)` (`{"kind": "self-switch", "line": 17}`): an `any` case (or the mon's own) switching or sending to a mon that has
  no case of its own against that foe above it. Earlier cases for that mon vs that foe keep it quiet whatever their conditions.
- **A case that matches but can't act** (`Paras is already in`, `Paras has fainted`, `cannot use X here`, trapped): first match wins, so the spot
  is an unplanned steer. Its row says `line 17 matches but can't act: Paras is already in; line 19 fits this spot (put it above line 17)` (`fits` = the
  first case after it that matches and can act, or `no case after it fits this spot`); the case list adds `can't act 96.9%: <reasons>` on the line that
  matched and `fits 58.0% where line 17 matches first` on the line that fits. JSON: `goals[].blocked`, `nodes[].blocked`, `cases[].blocked`, `cases[].caughtBy` (docs/design/line_tree_schema.md).
- **`send` on a turn:** `send` answers the game's "who comes in?" (after a faint or a pivot); on a turn of your own it is `switch`. A named mon's
  `-> send X` that would fit an uncovered turn if it said switch is told so instead of `unused`: `line 17 matches but can't act: Conkeldurr is
  still in (write "switch Roserade")`. The spot stays an unplanned steer. Not for `any ... -> send X` or for a step under a pivot move.
- **Coverage errors:** a steer at 0.1% of fights or more is a coverage error, planned or not: an unplanned row says
  `ERROR`, a planned one says `planned, line N`, and the summary counts both (`COVERAGE ERRORS 3 (1 planned)`); `g1`, `g2`... = the goals of `--tree`.
- Odds are sampled: on a ~30%-risk fight one run is within about 1 point (5 seeds, 2026-11-24).

## Statements over several lines
A long case (doubles) can be broken over lines. Indent the rest deeper than its first line:
```
Medicham full + Golisopod full
    vs Perrserker full + Meowstic full
    -> Fake Out > Perrserker
     | First Impression > Meowstic

party: Medicham, Golisopod,
  Torterra
```
- A deeper line continues the statement above when that statement isn't finished yet (a case with no `->` so far, or one ending in `->` `|` `>` `+` `,` `vs` `if` `and`),
  or when the line itself starts with `->` `|` `>` `+` `,` `vs` `and`. Otherwise a deeper line is what it always was (the body of a block).
- Headers (`party:`, `start:`, `sacks:`, `ends:` ...) go on after a trailing comma or before a leading one; `live:` also before a leading `--`; `plan:` onto any deeper line.
  A block header ending in `:` never takes the next line.
- Comments (`#`) are allowed at the end of each piece. Every message names the statement's first line.
- Block comments: a run of exactly three `#` opens one and the next such run closes it (same line or later). The commented text is blanked
  before anything else, so line numbers never move. `#`, `##`, `####` are line comments; a `###` after a line comment's `#` is part of that
  comment; a `trainer:` line keeps `#2` in the name; a `live:` line never opens one. A block left open is a plan error naming its line.
- One-line files read exactly as before (all repo `.line` files checked: same parse). The editor reads statements the same way (completion, the party line, moving a case).

## Gauntlets: several fights in one file
One party through fights in a row with no healing or swaps between them: a `trainer:` line per fight, in order. The cases under a `trainer:`
line are that fight's; `def` blocks work in every fight. `party:`, `box:`, `start:` and the other headers go above the second `trainer:` line.
```
trainer: Winstrate Victor
party: Masquerain, Togedemaru, Arcanine-Hisui@Cheri berry, Torterra@Pecha berry, Carracosta, Floatzel
Masquerain vs Toucannon -> Air Slash
...
trainer: Winstrate Victoria
Arcanine-Hisui vs Abomasnow -> Flamethrower
...
```
- Every pass goes through all the fights. Singles only. `--tree`: one tree through all its fights.
- Each fight starts from every way the one before was won, weighted: our HP, status (sleep keeps up to 3 turns left), held items, PP. A consumed
  item (a berry eaten, a Focus Sash used) is gone; an item the foe took (Knock Off, Thief, Trick) comes back, as it does after a battle. Stat
  stages and volatiles end with each battle. EXP and level-ups are not modelled.
- A lead that fainted stays fainted: the first mon in party order that can fight leads the next fight.
- The report is one report for the whole gauntlet (a death counts once, where it happened; win = the last fight won) plus
  `gauntlet: Winstrate Victor 98.0% > Winstrate Victoria 91.2%`: the share of all runs that won each fight. JSON adds `fights` and each case's `fight`.
- `--try` works in any fight: it stands at the likeliest open spot of the whole gauntlet.
- Errors: a header below the second `trainer:` line; the same trainer twice; a doubles trainer.

## Trust blocks: "trust me, this works" (spec docs/design/line_trust.md)
For a matchup that clearly works but would take pages of cases (Torterra@Leppa Growl / Synthesis / Seed Bomb into Kingdra). The checker does
not play the inside; it takes your plan, your end state and your risk number as written, and checks everything after it.
```
Torterra vs Kingdra -> trust kingdra_grind

trust kingdra_grind:
  plan: Growl to -2, Synthesis under ~half, otherwise Seed Bomb;
    Leppa refills Synthesis                       # plan: can run over several lines
  ends: Kingdra fainted, Torterra 60+, Torterra no item
  risk: 0.1%
```
- At the call the step splits: **risk:** our mon dies there, a loss that ends the fight (labelled `trust kingdra_grind: trusted death`), not followed further;
  **the rest:** `ends:` is applied and the fight goes on (the AI's real send-in, then the plan's cases).
- `ends:` (the condition grammar): which foe faints (required), our mon's HP range (it becomes one of up to 4 points spread over the range, both ends
  included, equally likely), status (`Torterra brn`, `me healthy`), exact stages (`me def -1`), `<mon> no item`, PP (`Synthesis 0 left`), field effects
  that are gone (`no foe reflect`, `no psychic terrain`). **Anything not written stays as it was when the block started** (Def drops, PP, the level-up from the KO).
- No time passes: no residuals before the send-in; the turn counter moves by one, as after any KO.
- Report: the call's case row shows `death <your risk x entered>`; a `TRUSTED (not checked)` line under the summary gives the trusted share of the death total
  (it is inside that total) and each block's share of fights; JSON `trusted: [{name, line, risk, entered, death, from}]` (exact and sampled).
- `card` prints a "Trusted (not checked)" section and `RISK: ... (of which X% trusted ...)`; `next` answers `TRUSTED (not checked): play trust <name> by hand: <plan>`.
- A near-miss key (`end:`, `risks:`, `plans:`) is an error that names the right one (`did you mean "ends:"?`; the editor offers it as a quick fix). Before 2026-12-05 it was read as more plan text.
- The proof caches key on the block's contents, so a new `risk:` or `ends:` is a new proof. Singles only. Errors: missing plan / ends / risk,
  an ends: the block can't set (our mon fainting: put it in risk:), an unknown or unused block.

## Branch tree: `tool/checker/prove x.line --tree` (`--json`: docs/design/line_tree_schema.md, schema line-tree/1)
From the fight player's own fights when it can play the plan (the report's fights: no second run; singles, doubles, gauntlets), else, or with
`--prove`, enumerated (singles only). One node per decision point, by step: HP ranges, status and stages, who moves first and why (Speed, Trick Room,
priority), the case line that acts, the AI's odds there, damage per hit with hits to KO, and every outcome: its share of the node, what happened
(the likeliest way, replayed on the sim: order, damage ranges over the path's rolls, flinches, crits, berries, faints, send-ins), deaths with
what killed, the AI's picks that lead there, and the node it leads to (`GOAL gN` when no case covers it). Branches that reconverge share a node.
Each outcome also says which line decides the next step: `[if 7]`, `[line 5 again]` (the same case, or the parent repeating), `[helper name: 12 (called by 9)]`,
`[line 14]` or `[GOAL g3]` (`decidedBy` in the JSON); a node lists the last-turn events its cases ask about that held.
Then the goals, planned steers and unplanned steers apart (the report's two lists: state, party, the AI's odds there, and a case line
to paste), the likeliest concrete path to each top death (replayed with real dice, turn by turn, with the events that made it), and the cases.
A `!!` line on a node = probability the checker's bookkeeping lost there (a checker bug; `lost` in the JSON).
`tool/checker/tree_schema.js tree.json` checks a JSON tree against the schema and its invariants. The enumerated tree: singles `.line` plans
with the AI model only (it says so for doubles, rules plans and `--ai any`). Each death trace starts with one line on how it happened (hits taken and landed, turns lost).
