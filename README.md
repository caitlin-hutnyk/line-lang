# Line

**A small language for writing Pokémon Run & Bun battle plans, and a checker that tells you exactly how safe they are.**

You write a fight as a list of situations and what you do in each one. As you type, the checker plays the fight on a Run & Bun
simulator (R&B moves, abilities, items, trainer sets and the R&B AI) through **every AI choice and every roll**. It shows next to
each line how often fights get there and how often someone dies, and lists every spot your plan doesn't cover yet, biggest first.

**Line is meant to be written in VS Code or Cursor**, with the extension that ships in this repository:

![A singles line in VS Code: numbers above every case, and the infoview with the open situations and the options for each](docs/images/editor-open-spots.webp)

On the left, each case has its numbers above it: how many fights reach it, the death chance, and what comes next. On the right, the
**infoview** shows the totals and every open situation, with what each possible click there leads to. You can also run the checker
from a terminal ([below](#from-a-terminal)), but the editor is where the language is pleasant to use.

## Contents

- [Get started](#get-started): install, open an example, write your own line
- [Examples](examples/): lines from YouTube runs (SmallAnt, Moxi, pChal), checked and priced
- [Tutorial](docs/tutorial.md): build a line from scratch, one step at a time
- [Syntax guide](docs/syntax.md): the whole language, with examples
- [Editor](docs/editor.md): everything the extension shows, its settings and commands
- [Commands](docs/commands.md): the same checker from a terminal (`prove`, `--try`, `--final`, `card`, `dex`)
- Reference: [checker](docs/reference/checker.md) and [editor](docs/reference/editor.md) in full detail, [design notes](docs/design/), the [fast engine](engine/README.md)

## Get started

You need **git**, **macOS or Windows**, and **[VS Code](https://code.visualstudio.com/) or [Cursor](https://cursor.com/)**. Setup downloads
everything else (its own Node, the packages) into the repository folder.

### 1. Install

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

Windows: clone the repository the same way, then double-click `setup.cmd` in the `line-lang` folder, or run `./setup` in Git Bash.

`./setup` takes a few minutes the first time (it downloads under 100 MB on macOS, and about 250 MB on Windows, which also gets a compiler). It's safe to re-run. It:

- builds the **editor extension** and installs it into Cursor, or into VS Code if there is no Cursor (`./setup --editor code` picks VS Code),
- puts Node 22 into `tools/node` (checksum-checked) and installs the checker's packages,
- builds the optional **fast engine**, a C++ port of the simulator that makes checks several times faster. On macOS it needs the Xcode
  command line tools (`xcode-select --install`). If it can't build, the checker still works with the same answers, just slower,
- adds git hooks, so a `git pull` rebuilds whatever it changed.

If setup couldn't find your editor, install the extension by hand: download `line-vscode-<version>.vsix` from the
[latest release](https://github.com/caitlin-hutnyk/line-lang/releases/latest) (setup also builds it into `tool/line-vscode/`), then in
the editor open the Extensions view, the `...` menu, **Install from VSIX...**. Or from a terminal:

```bash
code --install-extension tool/line-vscode/line-vscode-0.2.36.vsix
```

### 2. Open an example

1. Reload the editor window once: **Cmd/Ctrl+Shift+P**, then "Developer: Reload Window".
2. Open the `line-lang` folder (**File → Open Folder...**). The extension finds the checker by looking for this folder, so keep your
   lines anywhere inside it.
3. Open `examples/youtube/smallant-wattson/wattson.line`. The infoview opens beside it, and the first check starts. It takes about a
   minute the first time (the checker's server warms up), then a second or two after each edit.

### 3. Read what it tells you

- **Above every case:** how many fights reach it, how often something dies there, what the AI clicks, and what comes next
  (`next: 49.4% → switch Drapion · 49.4% → Hammer Arm`). A case that can never run, or that matches somewhere it can't act, gets a
  squiggle saying which case to move.
- **The totals:** unplanned death, win, unplanned steer (spots no case covers) and too rare to follow. The status bar shows the same
  numbers.
- **Open situations**, biggest first. Each one shows the board (HP, status, stat stages), the AI's picks there and every legal click
  with its death odds and where it leads. **Fill** writes the one you pick into the file as a new case.
- **How you get here** replays the likeliest route into a spot, turn by turn, with the rolls that matter:

![How you get here: the route into an open situation, turn by turn, with the AI's picks and the damage rolls](docs/images/editor-how-you-get-here.webp)

- **Deaths** come with how they happen: the hits taken, the crit, the turn. There's also a clickable fight tree and a table of every case.
- **Double battles** work the same way. Their numbers come from thousands of sampled fights instead of the exact tree:

![A doubles line: each case with the AI's joint picks above it, and the cases table](docs/images/editor-doubles.webp)

**Check** reruns the checker. **Final** reruns it with tighter odds: use it before you trust a final number.

### 4. Write your own line

1. **Your box.** Export it from the game as Showdown text (one mon per block, the way Showdown's importer writes it) and save it as
   `box.txt` in a folder of your own inside `line-lang`, e.g. `lines/box.txt`.
2. **A new file**, `lines/roxanne.line`, with the header:
   ```
   trainer: Leader Roxanne
   box: box.txt
   party: Breloom, Hariyama, Eldegoss, Monferno, Mightyena, Crawdaunt
   ```
   Completion offers trainer names, your box mons and their moves, the trainer's foes, items and conditions as you type. `./dex find roxanne`
   lists trainers in a terminal if you'd rather search there.
3. **Save.** The infoview shows the first open situation: your lead against theirs on turn 1. Pick a click with **Fill**, or write the case
   yourself:
   ```
   Breloom vs Bisharp -> Mach Punch
   ```
4. **Repeat** until unplanned steer is 0, then press **Final**.

The [tutorial](docs/tutorial.md) walks through a whole fight like this, and the [syntax guide](docs/syntax.md) has every kind of case:
matchup blocks, conditions on HP, status, stages and PP, `if` lines, phases, doubles, gauntlets.

### From a terminal

Everything the editor shows comes from one command, which you can also run yourself:

```bash
tool/checker/prove examples/youtube/smallant-wattson/wattson.line
```

```bash
tool/checker/prove examples/youtube/smallant-wattson/wattson.line --try
```

`--try` lists every legal click at the biggest open spot, with what each leads to (the editor's Fill). See [commands](docs/commands.md)
for the rest, including `card`, which turns a finished line into a card to play from.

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
