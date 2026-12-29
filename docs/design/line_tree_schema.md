# Line tree JSON: `tool/checker/prove x.line --tree --json`

Schema id: **`line-tree/1`** (the `schema` field). Contract for tools that read the checker's branch tree (the editor extension, card tools).

Compatibility rule: inside `line-tree/1` fields are only ever **added**. A field is never renamed, removed or given a new meaning; that would be
`line-tree/2`. Readers must ignore fields they do not know. Fields documented as "or null" can be `null`; every other field is always present.

## Command
    tool/checker/prove x.line --tree --json      one line of JSON on stdout (the last line; earlier lines can be notes such as "(waiting: ...)")
    tool/checker/prove x.line --tree             the same tree as text
    options: --eps / --final as usual

Two checkers make this tree. On the warm server, `--tree` for a plan the fight player can play (`--pop`) is read off the
player's own fights: a request right after the plan's report uses that report's fights (no second run), so its sums are the report's. The enumerating
checker makes it for what the player refuses, with `--prove --tree`, with `--ai any`, and when prove.js is run directly. See "The player's tree" below.
On a plan error, or a double battle or gauntlet the enumerating checker is asked about, the line is `{"schema": "line-tree/1", "error": "PLAN ERROR", "errors": ["line 4: ..."]}` and nothing else.

## Conventions
- **Probabilities** (`p`) are fractions of all fights (0..1), counted from the start of the fight. `share` = fraction of the parent node's fights.
- **HP ranges** are `[lo, hi]`, inclusive, in HP points; `[0, 0]` = fainted. They are the HP the checker actually reaches (its weighted HP points),
  so they can be narrower than a case's HP range.
- **Mons** are referred to by index into `names`: our party first (`ours` of them, in party order), then the trainer's party in its order.
- **Steps**: one step = one decision of ours (a move, a switch, or a send-in after a faint or pivot, which is its own step). `step` counts from 1.
  `turn` is the battle's own turn counter at that decision.
- **Ids** (`n12`, `e40`, `g3`) are unique inside one output and mean nothing across runs. A node's `key` is a best-effort identity that stays the
  same across reruns while the path to the node is unchanged (use it to keep a node open in a UI).
- **Line numbers** are 1-based lines of the `.line` file; a case inside a matchup block or a `then` block has the number of its own line.

## Top level
```json
{
  "schema": "line-tree/1",
  "trainer": "Leader Brawly",
  "file": "v2/evals/planner/runs/brawly_pair/brawly.line",   // as given on the command line, or null
  "ai": "model",                    // "model" (the AI model's odds) or "any" (--ai any)
  "eps": 0.001,                     // branches rarer than this were not followed
  "bar": 0.001,                     // coverage bar: an uncovered branch at or above it is an error (the "no STOPs on cards" rule)
  "names": ["Masquerain", "Paras", "...", "Kubfu", "Lopunny", "..."],
  "ours": 6,                        // names[0 .. ours-1] are ours
  "maxhp": [66, 48, "..."],
  "summary": { },
  "warnings": [ ],                  // [{"kind": "shadowed", "line": 20, "by": 17, "text": "line 20: never runs, line 17 matches first (put the narrower case above it)"},
                                    //  {"kind": "never", "line": 39, "text": "line 39: never runs: after Flaaffy faints you pick a send-in, not a switch (write -> send Grotle)"},
                                    //  {"kind": "self-switch", "line": 17, "text": "line 17: when Paras is in, this switches Paras to itself; give Paras its own Combusken case above this line (line 19 is below it)"},
                                    //  {"kind": "check", "text": "..."}]: shadowed = a case an earlier one always beats (static); never = a case that can't run by itself (static, no by);
                                    //  self-switch = a switch / send to the mon that is already in: an any (or that mon's own) case with no earlier case for that mon vs that foe (static);
                                    //  check = other checker warnings
  "cases":  [ ],                    // one per case of the file, in file order
  "helpers": [ ],                   // the file's def blocks: [{"name": "lopunny_entry", "line": 11, "cases": [12, 14, 15]}]
  "nodes":  [ ],                    // decision points; nodes[0] is the start
  "edges":  [ ],                    // outcome groups: node -> node, or an end
  "goals":  [ ],                    // spots no case acts on yet (no case matches, or the one that matches can't act or steers), likeliest first
  "traces": [ ]                     // the likeliest concrete path to each top death cause
}
```

### summary
| field | type | meaning |
|---|---|---|
| `verdict` | string | as in `--json`: `PROVEN SAFE`, `SAFE`, `RISK`, `INCOMPLETE PLAN`, `UNFINISHED`, ... |
| `anyDeath` | number | P(an unplanned death) in what the cases cover |
| `win` | number | P(win) |
| `loss` | number | P(loss) |
| `steer` | number | P(reaching a steer, planned or not) = sum of `goals[].p` = `planned` + `unplanned` (kept for old readers) |
| `planned` | number | P(reaching a planned steer: a case says `-> steer`) |
| `plannedBy` | `{line, p}[]` | `planned` per `-> steer` line, likeliest first |
| `unplanned` | number | P(reaching an unplanned steer: no case matches, or the case that matches can't act (`goals[].blocked`)) |
| `cut` | number | P(branches too rare to follow) |
| `open` | number | P(still going at the checker's horizon) |
| `unaccounted` | number | 1 minus everything above; about 0 |
| `deaths` | object | mon name -> P(it faints), planned sacks included |
| `sacks` | string[] | planned deaths (not counted in `anyDeath`) |
| `causes` | `{what, p}[]` | death causes, likeliest first (same text as the report) |
| `errors` | number | goals at or above `bar` (coverage errors) |
| `seconds` | number | checker time |

### cases[]
| field | type | meaning |
|---|---|---|
| `line` | number | line of the case |
| `text` | string | the case written out in full (`Togedemaru vs Combusken if first turn -> Fake Out` for a line inside a matchup block) |
| `then` | number or null | line of the case this one hangs from (an `if` / `then` line); `null` at top level and for a helper's own cases |
| `helper` | string or null | the def this case belongs to (a helper's own case), else `null` |
| `kw` | string or null | `"if"` or `"then"`: the keyword it was written with under its parent case, else `null` |
| `uses` | number | expected times the case acts per fight (`x2.3` in the report) |
| `death` | number | P(an unplanned death on a step this case acted on) |
| `nodes` | string[] | the nodes where it acted |
| `blocked` | object or null | `{"p": 0.969, "why": [{"why": "Paras is already in", "p": 0.58}, {"why": "Paras has fainted", "p": 0.389}]}`: how often this case matched a spot but couldn't act there, by reason, likeliest first (its goals carry `blocked`); `null` when never |
| `caughtBy` | object or null | `{"line": 17, "p": 0.58}`: this case fits spots where another case matched first but couldn't act: that line (the biggest, if several) and how often; `null` when none |

### nodes[]
```json
{
  "id": "n1", "key": "3f9c0a1b2d", "step": 1, "turn": 1, "p": 1,
  "case": 13,                        // line of the case that acts here; null = no case acts (see goal)
  "action": "Gust",                  // "Gust" | "Gust mega" | "switch Togedemaru" | "send Buizel"; null when no case acts
  "forced": false,                   // true = a send-in decision (after a faint or a pivot)
  "goal": null,                      // goal id when no case acts here, else null
  "blocked": null,                   // on a goal node where a case matched but can't act: {"line", "why", "fits"} as in goals[].blocked; else null
  "scope": [],                       // lines of the then-parents active on this path, oldest first
  "me":  {"mon": 0, "name": "Masquerain", "hp": [66, 66], "max": 66, "status": "", "boosts": {}, "spe": 42, "item": "Oran Berry", "ability": "Intimidate"},
  "foe": {"mon": 6, "name": "Kubfu", "hp": [60, 60], "max": 60, "status": "", "boosts": {}, "spe": 44, "item": "Iapapa Berry", "ability": "Inner Focus"},
  "mons": [{"mon": 0, "name": "Masquerain", "hp": [66, 66], "status": ""}, "..."],   // every mon, index = mon; hp [0,0] = fainted
  "field": ["our reflect"],          // weather, terrain, "trick room", "<our|foe> <screen>", "web" (a Sticky Web on our side), "foe web" (ours on their side), "rocks" (on ours), "<mon> confused|encore|substitute|loafing|no item"
  "first": {"who": "foe", "why": "Kubfu 44 > Masquerain 42; Sucker Punch +1"},
  "ai": [{"move": "Zen Headbutt", "p": 0.49}, {"move": "Mega Punch", "p": 0.46}, {"move": "Sucker Punch", "p": 0.05}],
  "dmg": [{"by": 6, "target": 0, "move": "Zen Headbutt", "dmg": [17, 21]}, {"by": 0, "target": 6, "move": "Gust", "dmg": [32, 38]}],
  "decided": {"kind": "case", "line": 13, "helper": null, "via": null, "goal": null, "repeat": false},   // which line decides here (see edges[].decidedBy)
  "helper": null,                    // the def whose case acts here, else null
  "via": null,                       // the line whose `-> name` called that helper on this step, else null
  "events": null,                    // last-turn events some case here asks about that held (["flinched", "Kubfu ate iapapa"]); null if the file asks about none
  "out": ["e1", "e2", "e3"],         // outgoing edges, likeliest first
  "in": [],                          // incoming edges
  "lost": 0                          // p minus the outgoing edges' p: probability the checker's bookkeeping lost here, about 0 (always 0 on a goal node)
}
```
- `me.spe` / `foe.spe`: effective Speed (boosts, paralysis, Tailwind). `item`: `null` once it is gone. `status`: `""`, `brn`, `par`, `psn`, `tox`, `slp`, `frz`; `boosts`: non-zero stages only.
- `me.dry` / `foe.dry`: the names of that mon's moves that are out of PP (`[]` when none; added 2026-12-23, absent from older checkers).
- `first.who`: who acts first this step when the AI uses an ordinary-priority move: `"me"`, `"foe"`, `"tie"` (equal Speed, 50/50), or `null` on a send-in step.
  A switch of ours counts as `"me"`. `first.why` gives the Speeds and Trick Room, and names the priority moves that change the order.
- `ai`: the AI's picks at this node as shares of the node (its odds can move with HP inside the node; these are the averages). `[]` when it picks nothing.
- `dmg`: damage seen on this step's outcomes, per attacker, move and target, without crits (the range over every roll the checker followed).

### edges[]
```json
{
  "id": "e2", "from": "n1", "to": "n3",
  "end": "turn",                     // "turn" (the fight goes on at node `to`) | "win" | "loss" | "cut" (too rare to follow) | "open" (still going at the horizon)
  "p": 0.098, "share": 0.098,
  "text": "Kubfu Zen Headbutt 17-21; Masquerain flinches",        // in the order it happened; damage ranges over the path's rolls
  "first": "foe",                    // who moved first on this edge: "me" | "foe" | null (only one side moved)
  "hits": [{"by": 6, "target": 0, "move": "Zen Headbutt", "dmg": [17, 21], "crit": false, "ko": false}],
  "events": ["Kubfu Zen Headbutt", "Zen Headbutt flinch (20%)"],
  "paths": [{"p": 0.05, "events": ["Kubfu Zen Headbutt", "Zen Headbutt flinch (20%)"]}],
  "after": {"me": {"mon": 0, "name": "Masquerain", "hp": [45, 49]}, "foe": {"mon": 6, "name": "Kubfu", "hp": [60, 60]}},
  "deaths": [],                      // [{"mon": 0, "name": "Masquerain", "by": "Kubfu Mega Punch", "crit": false, "sack": false}]
  "sends": [],                       // the trainer's replacements this step: [{"mon": 7, "name": "Lopunny", "p": 0.7}] (p = share of this edge)
  "decidedBy": {"kind": "if", "line": 7, "helper": null, "via": null, "goal": null, "repeat": false}
}
```
- `to` is `null` unless `end` is `"turn"`. A `"cut"` edge with an empty `paths` stands for the node's sibling branches too rare to follow.
- `hits`: damage done this step, for the likeliest way it happens; `dmg` covers the rolls that lead to this edge (not always the move's full range).
- `events`: what decided this outcome besides plain hits (the AI's pick, crits, misses, secondary effects, other chance events, the trainer's send-in),
  for the likeliest way; `paths` lists every way, likeliest first.
- `after`: the active mons right after this step (a fainted mon still shows, with `[0, 0]`).
- `decidedBy` (`null` unless `end` is `"turn"`): which line decides the next step, at node `to`. `kind`: `"if"` (an `if` / `then` line), `"helper"`
  (a helper's case: `helper` = its def, `line` = the case, `via` = the line whose `-> name` called it this step, `null` when the helper was already in reach),
  `"repeat"` (the same case as this step, or the parent case acting again because none of its `if` lines matched), `"case"` (another top-level case),
  `"goal"` (no case: `goal` = the goal id; `line` = the `-> steer` line when the steer is deliberate, else `null`). `repeat` is true when the deciding case is the one that acted on this step, or the parent case repeating.

### goals[]
A goal is a steer (a row of the report's PLANNED STEERS or UNPLANNED STEERS): planned = a case says `-> steer` there; unplanned = no case
matches, or the one that matches can't act there. Either kind at `bar` or more is a coverage error (`error`).
Nodes in the same situation (same matchup and conditions, any HP; for a blocked spot also the same `blocked`) share one goal.
```json
{
  "id": "g1", "p": 0.937, "error": true,             // error = p >= bar
  "nodes": ["n7", "n9"], "steps": [3, 5],
  "me": {"mon": 0, "name": "Masquerain", "hp": [1, 42], "status": ""},
  "foe": {"mon": 7, "name": "Lopunny", "hp": [57, 57], "status": ""},
  "mons": [{"mon": 0, "name": "Masquerain", "hp": [1, 42], "status": ""}, "..."],
  "forced": false, "afterDeath": false,
  "conds": [],                       // what else holds there, in case syntax ("foe spe +4", "me par", "web", "our reflect")
  "tags": [],                        // the same for reading: field effects with the turns left ("trick room 2 turns left"), and those only some fights there have ("sand 1-3 turns left (60% of these)")
  "reason": null,                    // null = no case matches; "steer by line 12" = a deliberate -> steer; else why the matching case cannot act ("Masquerain cannot use Gust here")
  "blocked": null,                   // a case matched but can't act: {"line": 17, "why": "Paras is already in", "fits": 19}, else null (no case, or a planned steer)
  "planned": null,                   // a planned steer: {"line": 12} (the -> steer case; reason is "steer by line 12"), else null
  "parentCase": 13,                  // the case that acted on the step before (where a `then` case would hang), or null
  "ai": [{"move": "Retaliate", "p": 0.8}],          // the AI's picks there; [] when it picks nothing; null if not worked out
  "stub": "Masquerain 1-42 vs Lopunny -> "           // a case line to paste (add the action)
}
```
`blocked`: `line` = the case that matched, `why` = why it can't act (the same text as `reason`), `fits` = the first case after it, in the order the
checker tries cases there, that matches the spot and can act, else `null`. The report says it in words: `line 17 matches but can't act: Paras is
already in; line 19 fits this spot (put it above line 17)` (the advice only when both are in the same list; a fit through a helper call names the
calling line). A helper calling itself stays a plain `reason`.

### traces[]
```json
{
  "cause": "Masquerain: Kubfu Mega Punch, step 4 (Masquerain in)", "p": 0.0076, "mon": "Masquerain",
  "summary": "Masquerain took 4 hits (Mega Punch 19, Zen Headbutt 19, Zen Headbutt 19, Mega Punch 19; healed 10) and landed 1 (Gust 36); lost 2 turns (flinched at step 2, flinched at step 3)",
  "events": ["step 2 Masquerain flinched", "step 3 Masquerain flinched"],   // what made it happen: flinches, crits, misses, statuses on the path
  "concrete": true,                  // false: no replay with concrete dice reproduced it; steps then describe the tree path
  "steps": [
    {"node": "n1", "edge": "e2", "step": 1, "turn": 1, "case": 13,
     "text": "Masquerain 66 vs Kubfu 60, Gust: Kubfu Zen Headbutt 19 (Masquerain 47); Masquerain flinches"}
  ]
}
```
One trace per top cause, likeliest cause first: the most likely path to that death through the tree, replayed on the simulator with concrete dice
(`text` has exact numbers). `node` / `edge` point into the tree; `case` is null on a step no case covers.

## The player's tree (poptree.js, 2026-12-28)
Same fields, same meaning, read off sampled fights. What is different, and the fields it adds:
- `summary.se`: the standard error of `anyDeath` (absent in the enumerated tree: that is how to tell them apart); `runs`: turns played;
  `afterDeath`: the part of `steer` that comes after an unplanned death (the report counts it apart); `undrawn`: the `p` of all `cut` edges together.
- Nothing is lost: `cut` is 0 and `unaccounted` about 0. `eps` only decides what is **drawn**: a node = a step, a spot (who is in, statuses, stages, field,
  who is down) and the case that acts there, at `eps` of the fights or more. Rarer ones are drawn when a goal's or a trace's likeliest way runs through them. The
  fights that go on to a spot that is not drawn are their node's one `"cut"` edge (empty `paths`); they are still in every sum.
- `nodes[].p` = the share of the fights that stood there (exact for that run); its out edges add up to it. `ai` = what the AI did there: a foe that
  fell or flinched before its move shows none. `turn`, Speeds, items and abilities are those of the node's heaviest fight.
- `goals[]`: every open spot counts in `p`, also in fights too rare to draw (`nodes`: the drawn ones). `versions` (only when more than 1): very rare spots with
  other statuses or stages counted in this one; its `conds` are the likeliest one's. `ai`: the AI's exact odds, from up to 1200 of the fights
  that ended there; `[]` at a send-in, `null` when the player kept none of them.
- `edges[].paths[].text`: that way told like `text` (when a fight of it was told again). Damage ranges are the sixteen rolls' range, no wider than what
  the fights of that way lost.
- **Doubles**: `me` / `foe` are the first mon of a side that still stands; nodes add `mes` / `foes` (one object like `me` per active mon), goals `mes` / `foes`
  (mon indices), `edges[].after` `mes` / `foes` (`{mon, name, hp}`). `ai[]` entries have `mon` (whose pick; its picks add up to 1). `action` is a part per slot:
  `"U-turn mega > Meowstic | Detect"`. `first.who` is `null`.
- **Gauntlets** (several `trainer:` lines): one tree. Top level `fights`: `[{trainer, p, step}]` (`p` = the fights that get there, `step` = its first step);
  `nodes[].fight` = index into it. `names` = the party, then every fight's mons in turn. Steps count on from fight to fight (`turn` starts again); the edge that
  wins a fight that is not the last has `end: "turn"` and leads to the next fight's first node. A trace runs through all the fights before its death.

## Line syntax the tree refers to (for editors)
Everything the old syntax allowed still parses the same way. Additions:
```
Masquerain vs Kubfu -> Gust                  # HP is optional: no HP = any HP (fainted too); "any" still means any HP above 0
Togedemaru vs Combusken:                     # matchup block: header ends with ':' (HP and "if <conds>" allowed on it)
  first turn -> Fake Out                     #   each indented line is "[if] [conditions] -> action" for that matchup
  -> Spark                                   #   no conditions
Masquerain vs Kubfu -> Gust                  # the main line: flat, one case per step
  if me 1-21 -> switch Grotle                # if <conditions> -> action: a divergence, once under its step; only on branches out of it
  if flinched -> Gust                        #   last-turn events: flinched, <mon> flinched, me crit / foe crit, <mon> ate [<item>], <mon> came in
  if Lopunny came in -> lopunny_phase        #   -> name hands a multi-turn branch to a def (a phase): its cases decide now and stay in reach
  then:                                      # then = if; then: opens a block of several
    Grotle vs Kubfu -> Razor Leaf            #   a full case
    me 21+ -> Gust                           #   a line with no "vs" inherits the matchup of the case it hangs from
any vs Kartana -> steer                      # any = any mon in that slot; -> steer = a planned steer (a goal, still an error at 0.1%+)
def lopunny_phase:                           # a phase (a helper): flat cases or matchup blocks, at the left margin wherever a case can go
  Masquerain vs Lopunny -> switch Togedemaru
  Togedemaru vs Lopunny:
    first turn -> Fake Out
```
- Indentation is spaces (a tab counts as 4). A block's lines are indented deeper than its header; `then` lines deeper than the case they hang from.
- Order: on a branch where a then-parent has acted, its `then` cases are tried first (the most recently acted parent first), then the
  top-level cases from the top; first match wins as before. Matchup blocks are plain cases in file order.
- `if` is optional on a block line; conditions are the usual ones, including `me <HP>` / `foe <HP>`.
- An `if` line keeps its parent's matchup, except that a mon in a `came in` event takes its side's slot and the parent's foe named `fainted` frees the foe slot.
- Events are exact per branch and last one step: branches that differ in an event some case in reach asks about stay apart (only those).
- A helper that matches nothing falls through to the cases below its caller.
- if lines don't nest: an `if` / `then` may sit under any ordinary case (a main-line case, a matchup-block line, a def's case), but one directly
  under another `if` / `then` is a PLAN ERROR ("if lines can't nest; hand this branch to a def (phase) with -> name").

## Invariants (checked in tool/checker/test.js)
- Every edge's `from` and every non-null `to` are node ids; each node's `out` / `in` list exactly the edges with that `from` / `to`.
- Every node with a case: `p` = sum of its `out` edges' `p` + `lost`, and `|lost|` is small (a large `lost` is a checker bug: the text tree flags it with `!!`).
  A goal node has no `out` edges and `lost` 0: its `p` is part of `summary.steer`.
- `summary.steer` = sum of `goals[].p` = `summary.planned` + `summary.unplanned`; `summary.planned` = sum of `plannedBy[].p` = sum of the planned goals' `p`.
- A node has `goal` set exactly when its `case` is `null`, and then it has no outgoing edges.
