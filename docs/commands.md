# Commands

Run everything from the repository folder. `./setup` puts a private copy of Node in `tools/node`, and the launchers use it. You don't need Node on your PATH.

| Command | What it does |
|---|---|
| `tool/checker/prove x.line` | Checks a line and prints the report |
| `tool/checker/prove x.line --try` | Shows every legal click at the biggest open spot, one turn ahead |
| `tool/checker/prove x.line --final` | Same report with tighter odds (slower) |
| `tool/checker/prove x.line --tree` | Prints the branch tree: how each spot is reached |
| `tool/checker/card x.line` | Writes a printable card (`card.md`) from a finished line |
| `./dex trainer <name>` | Shows a trainer's party, sets, speed and AI notes |
| `./dex find <text>` | Finds trainers by name or location |
| `./dex move <name>` | Shows a move's Run & Bun data and how it differs from vanilla |

On Windows, run these from Git Bash (installed with Git for Windows).

## prove

```sh
tool/checker/prove examples/youtube/smallant-wattson/wattson.line
```

The first run starts a checker server in the background. It stays warm for 30 minutes and keeps a cache, so later runs only simulate what your edit changed. Saving a line with one new case usually takes a second or two.

The report has three parts.

1. **The cases.** Each line shows its line number, the case, how many fights reach it, and the share of fights where something dies there. Next to that are the moves the AI picks there:
   ```
    11  Masquerain vs Lopunny full -> Quick Attack                       92.5%
    14  Ponyta vs Combusken 1-16 -> Stomp                                49.7%  death 37.9%   AI: doublekick 71%, ...
    15  Ponyta vs Combusken -> Bounce                                     x1.3  death 29.9%
   ```
   `x1.3` means fights use that case 1.3 times on average. A turn the game plays by itself (Bounce coming down) isn't counted.
2. **The open spots.** **Unplanned steers** are situations no case covers. **Planned steers** are cases you ended with `-> steer` on purpose. Any spot reached in 0.1% of fights or more is marked `ERROR`, because it needs a case. Each row prints a case line you can paste in:
   ```
    93.5%  g1  ERROR Masquerain 1-46 vs Lopunny full   turn 2-4
           party: Masquerain 1-46, Ponyta full, Timburr full, Qwilfish full, Grotle full, Luxio full
   ```
3. **The totals.** These are the unplanned death chance, win chance, steer shares and coverage errors, with each death's likeliest causes listed under them. A cause is the last move used, or what really did it: a perish count (`perish count (Perish Body)`) and, in sampled fights, poison, recoil, Destiny Bond and the like:
   ```
   unplanned death 8.7% (+-1.5%)   win 94.9%   planned steer 0%   unplanned steer 0%   loss 5%
     Meganium       5.7%
     Torterra       4.8%
        1.9%  Torterra: Rotom Air Slash, turn 18  [line 83]
   ```
   "Unplanned" means a mon that isn't listed in `sacks:`.

**Exact or sampled.** Singles are worked out exactly: every AI pick, every damage roll and every crit, with HP grouped into ranges. If that takes more than 30 seconds, or the fight is a double battle, the checker plays thousands of weighted sample fights instead. The report says `(too many branches to enumerate: sampled fights instead)`, and the death figure gets a `±`.

### Options

| Option | Use it for |
|---|---|
| `--try` | Lists every move and switch at the biggest open spot, with death odds, KO odds and where each one leads. This is the main way to decide what to write next. |
| `--try "Masquerain vs Lopunny"` | Same, at a spot you name. Add `#2` to get the next-likeliest version of it. |
| `--final` | Tighter odds (exact mode drops fewer rare branches, and sampled mode plays 4000 fights instead of 400). Use it before you trust a final number. |
| `--tree` | Prints one node per decision (HP ranges, who moves first, the AI's odds) and the likeliest route into each open spot. Singles only. |
| `--tree --json` | The same tree as JSON (schema in [design/line_tree_schema.md](design/line_tree_schema.md)). |
| `--json` | The report as JSON. |
| `--ai any` | A strict proof: the AI may click any legal move, not just what the AI model would pick. It answers PROVEN SAFE, or replays a counterexample. |
| `--sample` / `--prove` | Forces sampled or exact mode. |
| `--horizon N` | Turns to follow per fight. Overrides the file's `turns:` header (default 40). |
| `--ways` | Sampled fights (doubles, and very branchy singles): prints the two likeliest ways into each open spot and to each death, turn by turn. |
| `--quick` | Prints a rough pass first, then the exact report. |
| `-v` | Prints every step, grouped by matchup. |

## card

```sh
tool/checker/card examples/youtube/pchal-flannery/flannery.line --out flannery_card.md
```

This runs `prove --final` and writes a Markdown card to keep open while you play. The card has these parts:
- the team with items, levels and moves
- the crux
- every case with how often it's reached, in the order the checker reads them
- the remaining open spots

It also writes `risk.txt` next to the card. `--quick` skips `--final`, and `--short` allows a party smaller than the box (for fights that limit your team).

## dex

```sh
./dex find wattson
./dex trainer "Leader Wattson"
./dex move "rock slide"
```

These read the same Run & Bun data the checker uses. `trainer` prints each foe's level, item, ability, nature, moves, stats and speed. It also prints the trainer's AI notes from the official doc: lead, send order, Mega, weather. Use the exact trainer name it prints in your `trainer:` header. `move` prints the hack's power, accuracy, PP and type, and every change from vanilla, so you never have to rely on memory of the original games.

## next (live play, needs a game bridge)

`tool/checker/next x.line` reads the board from a running game, through the mGBA bridge in the RunAndBun project, and tells you which case applies. It isn't usable from this repository alone. Everything else here works on its own.

## Tests

```sh
tools/node/bin/node tool/checker/test.js     # checker: syntax, proofs, odds, the tree (about two minutes)
cd tool/line-vscode && npm run test:unit       # editor extension (a few seconds)
```
