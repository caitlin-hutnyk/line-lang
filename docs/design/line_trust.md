# Line: trust blocks (built 2026-12-01; usage in docs/reference/checker.md "Trust blocks")

A **trust block** is a "trust me, this works" step in a `.line` file. You say how a matchup gets played and how it ends, and the checker takes your word for it:
it doesn't play the inside. It continues the proof from the end state you described and counts your risk number as the risk of that block.
Like Rust's `unsafe`: allowed, easy to find, and always shown on its own line in the report and on the card.

Decision (user, 2026-12-01): trust blocks, not checked lemmas. The checked-lemma idea is kept at the end as a possible later option.

## Syntax
```
any vs Kingdra -> switch Torterra
Torterra vs Kingdra -> trust kingdra_grind

trust kingdra_grind:
  plan: Growl to -2, Synthesis under ~half, otherwise Seed Bomb; Leppa refills Synthesis
  ends: Kingdra fainted, Torterra 60+, Torterra no item
  risk: 0.1%
```
- `trust <name>:` goes at the left margin, like `def`. A case calls it with `-> trust <name>` (the word `trust` stays visible at every call site).
- `plan:` free text for the card (required). It can run over several indented lines.
- `ends:` how it ends (required), in the normal condition grammar: the foe that faints, our mon's HP range, and anything else that changes
  (`no item`, `def -1`, `brn`, `Synthesis 0 left`...). **Whatever you don't mention is carried over from the moment the block started.**
- `risk:` the chance our mon dies inside the block (required; `0%` is allowed but shows as a warning).
- (`from:` was dropped when building: put the HP you want on the calling case instead.)
- Singles only (v1). Any number of trust blocks per file; they can be called from several cases.

## What the checker does
At a `-> trust` call:
1. Split the branch:
   - **risk:** our mon dies here. The branch ends and counts as that mon's death (`Torterra: trusted, kingdra_grind`). The fight is not followed past it.
   - **1 - risk:** build the end state from the start state plus `ends:`: the named foe fainted, our HP set to the `ends:` range, the named item/status/stages/PP
     applied. Then continue normally: the AI's real send-in, then the rest of the plan's cases. Our HP becomes one of up to 4 points spread over the
     `ends:` range (both ends included, equally likely), and the rest is checked from each, so a Torterra at 60 is covered as well as one at 125.
2. No time passes inside: no residuals before the send-in, and the turn counter moves by one as after any KO. If a timer matters, write the field state in `ends:` (`no foe reflect`).

What this does NOT check, and the report says so once per block: anything inside the block, the HP range in `ends:`, whatever wasn't mentioned (Def drops,
PP spent, the EXP level-up when the foe faints), and `risk:` itself.

## Report
Its own total in the summary, never folded into proven risk:
```
unplanned death 0.4% ...   (the summary as before; trusted deaths are inside it)
TRUSTED (not checked): 0.02% of fights die inside trust blocks, by your own risk numbers (already in the death total above)
  trust kingdra_grind (line 20): entered 18.2% of fights, your risk 0.1%; from line 3, line 4
```
- The trusted death is in the death list as `trust kingdra_grind: trusted death (risk 0.1%)`.
- `--tree`: the call is an ordinary step; its children are the trusted death and one branch per HP point.
- Editor: highlighting for `trust` blocks and calls; Fill puts new cases above trust blocks. (No badge yet.)

## Card
The block prints as one step:
```
TURN N  Torterra vs Kingdra (TRUSTED, not checked): Growl to -2, Synthesis under ~half, otherwise Seed Bomb; Leppa refills Synthesis.
        Ends: Kingdra fainted, Torterra 60+, Leppa eaten. Risk (yours): 0.1%.
```
The card's RISK line says how much is trusted: `RISK: Torterra 0.4% (of which 0.1% trusted: your own risk numbers, not checked)`.

## Where it goes in the code
| piece | file |
|---|---|
| parse `trust` blocks and `-> trust name` | `tool/checker/line.js` (next to `def`, ~line 88; the `-> name` pass ~line 128) |
| split at the call, build the end state, continue | `tool/checker/prove.js` (`pieces()` / `walk`, ~lines 73 and 83, where `kind === 'def'` is handled) |
| build the end state from `ends:` | reuse `tool/checker/live.js` + `tool/sim/startparse` / `startfoe` (they already set HP / status / stages / item / PP / fainted) |
| sampled mode | `tool/checker/sample.js` (same split, per sampled fight) |
| report, `--tree` node | `prove.js`, `tree.js`, a note in `docs/design/line_tree_schema.md` |
| card step + RISK line | `tool/checker/card.js` |
| badge | `tool/line-vscode` |
| docs | `docs/reference/checker.md` + the header comment of `line.js` |

## Tests (tool/checker/test.js, "trust:")
1. Parse errors: risk not a percent, no fainted foe, our mon fainting in ends:, an unknown block, an unused block, a stage that isn't ours/exact.
2. Edward: `risk: 2%` -> 2% trusted death; step 2 is Obstagoon 50-100, Def -1, still burned (nothing unstated moved, no burn tick) vs the AI's Swoobat.
3. The same file with `risk: 30%` -> 30% (the cache keys on the block).
4. Sampled mode reports the block. 5. `next` names the block and its plan.

## Also wanted (from the same experiment)
- Stage comparisons for normal cases too: `foe atk -2-` (-2 or lower), `me def -1+` (-1 or higher). Today "-2 or lower" takes five cases.
- `--tree` labels `{Scale Shot crit}` on Torterra hits despite Shell Armor (no crit damage shown): check whether it's only a label bug.

## Later, if wanted: checking a trust block
A trust block whose inside is written as Line cases instead of `plan:` text could be checked on request (`prove --check-trust kingdra_grind`):
the checker plays the inside from the states where it was entered and prints the real death % next to your `risk:`.
For reference, `play/crr_kingdra_lemma.line` is that check done by hand for the Kingdra block. It came out at 3.6-8.7% Torterra death depending on Synthesis timing
(Liquidation's Def drops stack, Dragon Dance cancels out Growl, Synthesis has 5 PP). That's the case for keeping this option around, not for requiring it.
