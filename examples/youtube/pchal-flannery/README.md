# pChal vs Leader Flannery

**Video:** [pChal, "Only 113 People Have Beaten This Pokemon Game"](https://www.youtube.com/watch?v=JzD9Uc7bRK0) (the Flannery segment) · **doubles** in permanent sun · level cap 57

## The line

The whole line is built on Protect bait.

- The AI fills each empty slot by looking at *our* mon across from it. So the bait sits on the left and decides every send-in, while Arcanine-Hisui uses Rock Slide from the right.
- **Turn 1:** both leads go for an under-levelled Combusken, and Detect blocks them. Rock Slide kills Charizard and leaves Salazzle on its Focus Sash.
- **Carracosta** baits Entei's Solar Beam and Marowak into its Protect, while Arcanine double-kills twice.
- **Rhyperior** comes in once, to take an Incineroar hit.

## What the checker says

Doubles are sampled. With `--final`, it wins **>99.9%** of fights, with an unplanned death chance of about **0.02%**. This file also shows the doubles syntax: `A + B vs X + Y -> move | move`, `> target`, and `if Protect ready`.

`tool/checker/card flannery.line` turns it into a card you can play from.

## What was guessed

| Mon | Guess | Why |
|---|---|---|
| Combusken | Lv46, Naive | Tuned. Salazzle only goes for Combusken on turn 1 when it sees a sure kill |
| Arcanine-Hisui | Hard Stone | Tuned. Without it, the turn-4 double kill on Entei fails. It's available before Flannery |
| Carracosta | Swift Swim, Lonely | Tuned so Marowak always sees the Bonemerang kill and goes for it |
| Rhyperior | Whole set | Not stated |
| Other two party slots | Left out | Unknown. In this fight the AI only looks at the mons on the field |
