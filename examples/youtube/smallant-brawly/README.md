# SmallAnt vs Leader Brawly

**Video:** [SmallAnt's Run & Bun hardcore nuzlocke, Dewford Gym](https://www.youtube.com/watch?v=evzmxKBEFp0) · singles · level cap 21

## The line

- **Masquerain** leads into Kubfu. It Gusts, uses Scary Face on the turn Kubfu goes for Sucker Punch (the punch fails into a status move), then Gusts again.
- **Lopunny** gets a Quick Attack. That pops its Eject Button before Retaliate is boosted.
- **Ponyta** takes Combusken. Bounce dodges its moves.
- **Qwilfish** Revenges Lopunny when it returns.
- **Grotle** Sand Tombs Hitmontop.
- **Luxio** handles Poliwhirl.
- **Timburr** uses Wake-Up Slap on Scraggy once Scraggy has Rested.

## What the checker says

```
tool/checker/prove examples/youtube/smallant-brawly/brawly.line --final
```

The line covers the whole fight (no open spots). It wins about **81%** of fights, but something dies in about **91%** of them. Most of that is Ponyta, which dies to Combusken's Double Kick on turn 8 in about two fights out of three. In the video, SmallAnt says they won "like three coin flips in a row". The checker agrees, and the [tutorial](../../../docs/tutorial.md) uses this fight to show how you'd find that.

## What was guessed

The box is rebuilt from the video. IVs are 31 and EVs 0 unless noted.

| Mon | Guess | Why |
|---|---|---|
| Masquerain | Mild, 20 HP / 0 Def IVs | Tuned so it ends up at 39 HP after Kubfu, as on stream, which is what makes Brawly send Lopunny next |
| Ponyta | Hardy, holds the Cheri Berry | The stream shows a Speed tie with +1 Combusken. A Cheri was on "para-exposed mons" |
| Grotle | Shell Armor | His later Torterra is a Shell Armor tank |
| Fourth moves | Natural level-up moves | Never used |

## Try

- Run `--try "Masquerain vs Combusken"`: is there a safer answer than sending Ponyta into Combusken?
- Add `sacks: Ponyta` to see the risk to everyone else.
