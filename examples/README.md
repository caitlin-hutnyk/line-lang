# Examples

Run any of these from the repository root, for example:

```sh
tool/checker/prove examples/youtube/smallant-wattson/wattson.line
```

Or open the file in VS Code or Cursor with the extension installed.

## Lines from YouTube runs

Each line is rebuilt from a community run's video and checked against the same AI. Each folder has the box, the line, and a README covering the source, what had to be guessed, and what the checker found.

| Fight | Runner | Shows | Checker |
|---|---|---|---|
| [Leader Brawly](youtube/smallant-brawly/) | SmallAnt | a full six-mon line, pivots, send ladder | wins 81%, someone dies in 91% of fights |
| [Leader Roxanne](youtube/moxi-roxanne/) | Moxi | one answer per foe, `if foe par`, Payback timing | wins 88%, death 67% |
| [Leader Wattson](youtube/smallant-wattson/) | SmallAnt | a long stall, PP conditions, a Mega | wins 96%, death 9.5% |
| [Leader Flannery](youtube/pchal-flannery/) | pChal | **doubles**, Protect bait, `> target` | wins >99.9%, death 0.02% |

## Tutorial

[`tutorial/`](tutorial/) holds the steps of [docs/tutorial.md](../docs/tutorial.md): the header alone, then the first cases, then following the fight.

## Features

Short files, each showing one part of the language on a real fight:

| File | Shows |
|---|---|
| [blocks-and-phases.line](features/blocks-and-phases.line) | matchup blocks, `if` lines, last-turn events (`Combusken came in`), a `def` phase |
| [save-and-pp.line](features/save-and-pp.line) | `save:` to keep PP back, `Fake Out spare`, `Fake Out left`, `no Stomping Tantrum left` |
| [edit.line](features/edit.line) | `edit:` to plan for a level-up and a taught move (`Torterra lvl: 40`, `Torterra Earthquake > Mega Drain`) without touching the box |
| [trust.line](features/trust.line) | a `trust` block: skip a matchup by stating how it ends and its risk |
| [gauntlet.line](features/gauntlet.line) | two fights back to back with no healing in between (the Winstrates) |

The full syntax is in [docs/syntax.md](../docs/syntax.md).
