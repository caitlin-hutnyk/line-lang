# Line

**A small language for writing Pokémon Run & Bun battle plans, and a checker that tells you exactly how safe they are.**

You write a fight as a list of situations and what you do in each one:

```
trainer: Leader Brawly
box: box.txt
party: Masquerain, Ponyta@Cheri Berry, Timburr, Qwilfish, Grotle@Oran Berry, Luxio

Masquerain vs Kubfu full -> Gust
Masquerain vs Kubfu if foe spe +0 -> Scary Face
Masquerain vs Kubfu -> Gust
Masquerain vs Lopunny full -> Quick Attack
```

The checker plays the fight on a Run & Bun simulator (R&B moves, abilities, items, trainer sets and the R&B AI) through **every AI choice
and every roll**, and reports:

```
  6  Masquerain vs Kubfu full -> Gust                                100.0%
  7  Masquerain vs Kubfu if foe spe +0 -> Scary Face                  93.8%  death 0.094%
  8  Masquerain vs Kubfu -> Gust                                      93.6%  death 0.18%

UNPLANNED STEERS (no case covers this, or the case that matches can't act):
   93.5%  g1  ERROR Masquerain 1-46 vs Lopunny full   turn 2-4
          party: Masquerain 1-46, Ponyta full, Timburr full, Qwilfish full, Grotle full, Luxio full
    6.1%  g2  ERROR Masquerain full vs Hitmontop full   turn 2
```

How often each case is reached, how often someone dies there and to what, what the AI clicks, and every spot your plan doesn't
cover yet, biggest first. Add a case, save, repeat. When nothing is left uncovered you have a complete line with an exact death risk.

It comes with a **VS Code / Cursor extension**: colours, completion for your box and the trainer's party, errors inline, the
checker's numbers above every case, and a side panel with the open spots, the likeliest deaths and a fight tree.

## Contents

- [Get started](#get-started): install, check your first line, install the editor extension
- [Examples](examples/): lines from YouTube runs (SmallAnt, Moxi, pChal), checked and priced
- [Tutorial](docs/tutorial.md): build a line from scratch, one step at a time
- [Syntax guide](docs/syntax.md): the whole language, with examples
- [Commands](docs/commands.md): `prove`, `--try`, `--final`, `--tree`, `card`, `dex`
- [Editor](docs/editor.md): what the extension does
- Reference: [checker](docs/reference/checker.md) and [editor](docs/reference/editor.md) in full detail, [design notes](docs/design/), the [fast engine](engine/README.md)

## Get started

You need **git** and **macOS** or **Windows**. Setup downloads everything else (its own Node, the packages) into this folder.

### 1. Clone and set up

macOS (Terminal):

```bash
git clone https://github.com/caitlin-hutnyk/line-lang.git
```

```bash
cd line-lang
```

```bash
./setup
```

Windows: clone the repo the same way, then double-click `setup.cmd` in the `line-lang` folder (or run `./setup` in Git Bash).

`./setup` is safe to re-run. It:

- puts Node 22 into `tools/node` (checksum-checked),
- installs the checker's packages,
- builds the optional **fast engine** (a C++ port of the simulator that makes checks several times faster; on macOS it needs the
  Xcode command line tools: `xcode-select --install`). If it can't build, the checker still works, just slower, with the same answers,
- builds the **editor extension** and installs it into Cursor, or VS Code if there is no Cursor (`./setup --editor code` picks VS Code),
- adds git hooks, so `git pull` rebuilds whatever a pull changed.

The first run downloads under 100 MB on macOS (about 250 MB on Windows, which also gets a compiler) and takes a few minutes.

### 2. Check a line

```bash
tool/checker/prove examples/youtube/smallant-wattson/wattson.line
```

The first check starts a background server (it stays warm for 30 minutes, so later checks of the same fight are fast).

### 3. Use the editor

Reload the editor window once (**Cmd/Ctrl+Shift+P**, "Developer: Reload Window"), then open the `line-lang` folder and any `.line`
file. Saving runs the checker. **Cmd/Ctrl+Shift+P**, "Line: Open Infoview" opens the side panel.

If setup couldn't find your editor, install the extension by hand: Extensions view, `...` menu, **Install from VSIX...**, and pick
`tool/line-vscode/line-vscode-<version>.vsix`. Or from a terminal:

```bash
code --install-extension tool/line-vscode/line-vscode-0.2.36.vsix
```

### 4. Write your own

1. Export your box from the game as a Showdown text file (one mon per block, as Showdown's importer writes it) and save it as
   `box.txt` in a folder of your own, e.g. `lines/box.txt`.
2. Find the trainer's name: `./dex find roxanne` lists matching trainers, `./dex trainer "Leader Roxanne"` shows the party.
3. Start a file `lines/roxanne.line` with the three header lines and save it. The checker shows the first spot to plan.

The [tutorial](docs/tutorial.md) walks through this. Lines can live anywhere inside this folder; a relative `box:` path is looked
up next to the line file first, then in the folders above it.

## Examples

Real community lines, rebuilt from the videos and checked against the same AI. Each folder has the box, the line and notes.

| Fight | Runner | Format | Video | Checker says |
|---|---|---|---|---|
| [Leader Brawly](examples/youtube/smallant-brawly/) | SmallAnt | singles | [video](https://www.youtube.com/watch?v=evzmxKBEFp0) | wins 81%, someone dies in 91% of fights: his "three coin flips" |
| [Leader Roxanne](examples/youtube/moxi-roxanne/) | Moxi | singles | [video](https://www.youtube.com/watch?v=Ywa7jOzVYCs) | wins 88%; the order he saw is rare under this AI |
| [Leader Wattson](examples/youtube/smallant-wattson/) | SmallAnt | singles | [video](https://www.youtube.com/watch?v=3Xonx776LP4) | wins 96%, death 9.5% |
| [Leader Flannery](examples/youtube/pchal-flannery/) | pChal | doubles | [video](https://www.youtube.com/watch?v=JzD9Uc7bRK0) | wins >99.9%, death 0.02% |

Plus a [step-by-step tutorial](examples/tutorial/) and short [feature examples](examples/features/).

## How it works, briefly

- **The simulator** is [`@pkmn/sim`](https://github.com/pkmn/ps) patched with Run & Bun's changes (`tool/sim/rnbmod.js`): move,
  ability and item changes, R&B mechanics, and many of the game's bugs.
- **The AI** (`tool/lib/ai.js`) is a model of Run & Bun's battle AI: how it scores each move, when it switches, which mon it sends in
  next. It was built from the R&B AI document and checked against the ROM.
- **Trainer sets and damage** come from [dekzeh's Run & Bun calc](https://dekzeh.github.io/calc/) (`calc/`).
- **The checker** (`tool/checker/`) walks the fight as a tree: at each decision your plan picks the first matching case, and every AI
  pick and roll branches with its exact probability. Very branchy fights and doubles are sampled instead, with an error bar.
  See [docs/reference/checker.md](docs/reference/checker.md).

The numbers are as good as the model. The AI model is very close but not perfect, and a few mechanics and bugs are approximations.
Treat a line the checker calls safe as very likely safe, not as a proof about the real game.

## Credits

- Pokémon Run & Bun is a fan-made ROM hack. This project is an unofficial fan tool; it contains no ROM or game code.
- Damage calc: [dekzeh/calc](https://github.com/dekzeh/calc), MIT (see `calc/LICENSE`). Simulator: [@pkmn/sim](https://github.com/pkmn/ps), MIT.
- The example lines come from runs by SmallAnt, Moxi and pChal on YouTube; the notes in each folder say what was guessed.

MIT licensed (see [LICENSE](LICENSE)).
