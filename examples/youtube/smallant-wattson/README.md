# SmallAnt vs Leader Wattson

**Video:** [SmallAnt's Run & Bun hardcore nuzlocke, Mauville Gym](https://www.youtube.com/watch?v=3Xonx776LP4) · singles · level cap 35

## The line

Torterra is immune to Electric, and it has to still be standing when Mega Ampharos comes last.

- **Magnezone:** Hitmonlee uses Fake Out to break Sturdy, then Low Kick.
- **Zeraora:** Torterra switches in on Plasma Fists (it's immune), then two Stomping Tantrums.
- **Lanturn:** Hitmonlee takes the Ice Beam, then Roserade uses Magical Leaf twice.
- **Rotom-Fan:** Togedemaru takes Will-O-Wisp (its Rawst Berry cures the burn), then Fake Out and Zing Zap. If Togedemaru is too low, Rapidash steps in instead, since a Fire type can't be burned.
- **Eelektross:** Meganium stalls it. It poisons Eelektross, Growls it down to -6 and uses Synthesis when needed, then Torterra comes in and waits for the poison to finish the job.
- **Mega Ampharos, the trick:** Torterra's last move into Eelektross is a Stomping Tantrum that *fails* on Levitate. That doubles the next Tantrum, which OHKOs Mega Ampharos.

## What the checker says

The line covers every spot. It wins about **96%** of fights, and something dies in about **9.5%** of them (`--final`). Most of that is Rotom's Air Slash on whoever is low late in the fight, plus Meganium in the long Eelektross stall. The file needs `turns: 80`, because the stall makes this a long fight.

This file shows matchup blocks (`Hitmonlee vs Magnezone:` with `first turn -> Fake Out`), a multi-turn stall, and `vs Ampharos-Mega`.

## What was guessed

| Mon | Guess | Why |
|---|---|---|
| Torterra | HP IV 12 | Tuned to his "42 + 40, we're at 36" |
| Togedemaru | Naughty | Tuned to his crit Hex number ("54%, 49 damage") |
| Meganium | Brave | Matches his damage remarks. Any nature without -Speed works |
| 6th mon | Rapidash Lv35, Flame Body | Not shown. It's in his box, and only a rare branch uses it |
