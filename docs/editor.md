# The editor extension (VS Code and Cursor)

The extension is the main way to write Line. It runs the checker as you type, so the numbers and open spots stay next to your line. It's modelled on Lean 4's infoview.

![A line in VS Code with the infoview beside it](images/editor-open-spots.webp)

## Install

`./setup` builds it and installs it into Cursor if you have it, otherwise VS Code (`./setup --editor code` picks VS Code). Then reload the editor window: **Cmd/Ctrl+Shift+P → "Developer: Reload Window"**.

To build and install it by hand:

```sh
cd tool/line-vscode
npm install
npm run install-editor            # Cursor
npm run install-editor -- code    # VS Code
```

To install a ready-made build instead (from the repository root; `npm run package` makes it, or take it from a release):

```sh
code --install-extension tool/line-vscode/line-vscode-0.2.43.vsix      # or: cursor --install-extension ...
```

## What you get

- **Syntax colours** for headers, cases, conditions, `if` / `then`, `def` and comments, `###` … `###` block comments included (Shift+Option+A).
- **Errors as you type.** A misspelled mon, move, foe or condition gets a red squiggle. Some come with a quick fix: Cmd/Ctrl+. offers "did you mean `me def -1`?".
- **Numbers above every case.** These show how often fights get there, how often something dies there, the AI's picks, and what comes next (`next: 45% → unplanned steer · 36% → Gust`).
- **Warnings.** A case that can never run, or one that switches a mon to itself, gets a yellow squiggle and a link to the case that gets there first.
- **The infoview**, a panel beside the editor, with:
  - the report's totals (death, win, planned and unplanned steer)
  - an overview of the plan in the order the fight goes: what you normally do against each enemy, and the branches and deaths that matter
  - every open spot, biggest first, each with **How you get here**: the likeliest route into it, turn by turn
  - deaths by mon, each cause with a one-line story of how it happens (the rolls, the hits taken)
  - a clickable fight tree from turn 1
  - a table of all cases. Click a row to jump to that line.
- **How you get here.** Under each open spot, the likeliest route into it, turn by turn, with the AI's picks and the rolls that matter.
  The tree is drawn from the fights the report was made of, for single, double and tag battles and gauntlets. Spots too rare to draw are one
  "cut" edge per node; they stay in every sum. Where the tree does not reach a spot, you see one of the checker's fights that did, the most common
  way in, marked **One sampled fight**. Each death cause has one too, under **How it happens**.
  Each turn also says what the game says on screen besides the hits: Tailwind, screens, weather and terrain ending, confusion (and the
  self-hit), Encore, Taunt and Substitute starting and ending, Protect, Sturdy and Focus Band, a mega evolution, an item knocked off.
  When one turn's outcome has several ways (a plain hit and its crit) and only one of them leads into the next turn (the death needs the
  lower HP the crit leaves), the turn shows that way, the next turn starts from its HP, and the path's share counts it.

  ![How you get here](images/editor-how-you-get-here.webp)
- **Completion** for your box mons and their moves, the trainer's foes, trainer names, items and condition words.
- **Auto-party.** Typing a box mon on your side of a case adds it to the `party:` line, while the party has fewer than six. Typing `mega` after a move gives that mon its mega stone on the same line.

## How it finds the checker

The extension walks up from the open `.line` file until it finds `tool/checker/prove`. So you can keep your lines anywhere inside this repository (an `examples/`-style folder of your own is fine) and it just works. To use a checkout somewhere else, set `line.checkerRoot`.

## Settings

| Setting | Default | |
|---|---|---|
| `line.check.onType` | `true` | Check while typing, after a pause |
| `line.check.debounceMs` | `600` | Length of that pause, in ms |
| `line.check.onSave` | `true` | Check on save |
| `line.check.args` | `[]` | Extra `prove` arguments, e.g. `["--final"]` (up to 30 s for finer odds). While you type a check gets two seconds; a save gets the time the numbers need, 10 s at most |
| `line.check.tree` | `auto` | Build the branch tree after the report; `off` for the report only |
| `line.coverage.severity` | `warning` | How open spots are marked in the editor |
| `line.checkerRoot` | empty | Use this checkout instead of the file's |
| `line.infoview.autoOpen` | `true` | Open the infoview with a `.line` file |
| `line.codeLens.enabled` | `true` | Numbers above each case |
| `line.party.autoAdd` | `true` | Auto-party, as above |

Commands (Cmd/Ctrl+Shift+P, then "Line: ..."):
- Open Infoview
- Check Now
- Check Now (--final)
- Show Checker Log

## Development

```sh
cd tool/line-vscode
npm ci
npm run test:unit                             # parsers, grammar, scheduler, service, tree reader (a few seconds, no editor)
npm run package && npm run check-package      # builds the .vsix and loads it against a stand-in vscode module
```

Bump `version` in `package.json` with every change you ship, and the `.vsix` name in this file with it. The extension's internals (how the report and the branch tree are read, the scheduler, the infoview's model) are covered in [reference/editor.md](reference/editor.md).
