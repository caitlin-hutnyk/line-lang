# Line syntax guide

A `.line` file is a battle plan written as a **case statement**: a header that says which fight and which mons, then cases of the
form *situation -> action*. At every decision the checker picks the **first case that matches** and does what it says.

```
trainer: Leader Wattson
box: box.txt
party: Hitmonlee, Torterra, Roserade@Cheri Berry, Togedemaru@Rawst Berry, Meganium@Leppa Berry, Rapidash

Hitmonlee vs Magnezone:
  first turn -> Fake Out
  -> Low Kick
Hitmonlee vs Zeraora -> switch Torterra
Torterra vs Zeraora -> Stomping Tantrum
```

Line is **case-insensitive** (`VS`, `If`, `fake out` all work), `#` starts a comment, and blank lines don't matter.

`###` opens a **block comment** and the next `###` closes it, on the same line or any later one; everything in between is ignored.
`#`, `##` and `####` stay one-line comments, so `## Dragapult` still works as a header. In VS Code, Shift+Option+A (Shift+Alt+A)
puts a selection inside `###` … `###`.

```
Muk-Alola vs Drampa full -> Knock Off
###  the old Primarina idea
Muk-Alola vs Drampa -> switch Primarina
Primarina vs Drampa -> Moonblast
###
```

Contents: [Header](#header) · [Cases](#cases) · [HP](#hp) · [Actions](#actions) · [Conditions](#conditions) ·
[Order matters](#order-matters-first-match-wins) · [Blocks](#matchup-blocks) · [If lines](#if-lines-divergences) ·
[Phases (def)](#phases-def) · [Steer](#steer-on-purpose) · [Trust blocks](#trust-blocks) · [Doubles](#doubles) ·
[Gauntlets](#gauntlets) · [Long lines](#long-lines) · [Cheat sheet](#cheat-sheet)

## Header

```
trainer: Leader Roxanne                 # the trainer, as ./dex find / ./dex trainer names it
box: box.txt                            # your box: a Showdown export (leave it out to use box.txt)
party: Breloom, Hariyama@Chesto Berry, Eldegoss, Monferno, Mightyena, Crawdaunt
```

`party:` is your six in order (the first one leads), with held items after `@`. Mons come from the box by species; the box sets level,
nature, IVs, ability and moves. Items written in the box are ignored: only the `party:` line gives items.

Optional header lines:

| Header | Example | Meaning |
|---|---|---|
| `start:` | `start: Primarina 214, Krookodile 150:brn` | HP (and status) at the start, for pre-damage. Unlisted mons start full |
| `sacks:` | `sacks: Kingdra, Pyroar` | mons you plan to lose: their deaths are reported as *planned* |
| `save:` | `save: Togedemaru Fake Out for Combusken, Poliwhirl` | keep one PP of a move back for each listed foe (see `spare` below) |
| `turns:` | `turns: 60` | how many decisions to follow per fight (default 40) |
| `edit:` | `edit: Torterra lvl: 40, Torterra Earthquake > Bulldoze` | change party mons for this fight without touching the box (see below) |

### Editing the box: `edit:`

Plan a fight for the box you will have, not the one you have now: a level-up, a move tutor or TM, an evolution. `edit:` changes party
mons for this line only; the box file stays as it is. Write one change per line, indented under `edit:`:

```
edit:
  Torterra lvl: 40
  Torterra Earthquake > Bulldoze                # Earthquake takes Bulldoze's slot
  Togedemaru Iron Head                          # fewer than 4 moves: added at the end
  Hitmonlee Fake Out / Low Kick / Brick Break / Knock Off      # the whole moveset
  Roserade nature: Modest
  Togedemaru ivs: 31/31/31/31/31/31             # HP/Atk/Def/SpA/SpD/Spe; ivs: 31 sets all six
  Hitmonlee spe iv: 31                          # one stat: hp atk def spa spd spe (a Heart Scale)
  Krokorok > Krookodile                         # evolves
  Krookodile ability: Intimidate
```

Short ones fit on one line with commas: `edit: Torterra lvl: 40, Torterra Earthquake > Bulldoze`. The colon after `lvl`, `ability`,
`nature`, `ivs` and `iv` is optional. IVs are whole numbers from 0 to 31; later changes win, so `ivs: 0` then `spe iv: 31` leaves only Speed at 31. After `Krokorok > Krookodile` either name works, in later changes and in cases.

The checker plays the edited mons, completion offers their new moves, and the card lists the team as edited, with an `EDIT:` note
on each changed mon. A move the mon doesn't know (`Earthquake > Surf`) or a move that doesn't exist is a plan error on the `edit:` line.
The same changes also work as mods on the party line: `Torterra{lvl=40,learn=Earthquake>Bulldoze}`, `Togedemaru{ivs=31/0/31/31/31/31,iv.spe=31}`.

Finding names: `./dex find brawly` lists trainers whose name, place or party matches; `./dex trainer "Leader Brawly"` prints the party
with levels, items, abilities, stats and moves. Forms are written like Showdown: `Zygarde-10%`, `Ampharos-Mega`, `Arcanine-Hisui`.

**Several of the same species.** When a trainer has more than one of a species, add the level to say which one: Fisherman Phil's are
`Luvdisc Lv70`, `Luvdisc Lv80` and `Luvdisc Lv90`. If their levels don't all differ, they are numbered in the order `./dex trainer` lists them:
`Dratini-1`, `Dratini-2`. The plain name (`vs Luvdisc`) still matches any of them, so put it below the specific cases:

```
Primarina vs Luvdisc Lv90 -> Flip Turn to Togedemaru
Primarina vs Luvdisc -> Moonblast
```

Reports use the full names. In conditions, in `save:` and in doubles you need the full name too (`if Luvdisc Lv70 fainted`), unless it's the
one you're facing.

**Box paths** are relative to the line file: `box: box.txt` means the file next to it. If it isn't there, each folder above is tried.
Without a `box:` line the checker uses `box.txt`, found the same way, so you only need the line for a box with another name or place. (In each
folder `box/box.txt` is tried after `box.txt`.)

## Cases

```
<our mon> [HP] vs <their mon> [HP] [if <conditions>] -> <action>
```

```
Masquerain vs Kubfu -> Gust                               # any HP, both sides
Masquerain full vs Kubfu full -> Gust                     # both at full HP
Masquerain 1-20 vs Kubfu -> switch Grotle                 # our Masquerain at 1-20 HP
Masquerain vs Kubfu if foe spe +0 -> Scary Face           # a condition
any vs Kartana -> switch Kingdra                          # any = whichever of our mons is in
Kingdra fainted vs Kartana -> send Pyroar                 # after Kingdra faints
```

`any` stands for any mon on that side. `me` and `foe` in conditions mean the two mons named in the case.

## HP

| Written | Means |
|---|---|
| *(nothing)* | any HP, fainted included |
| `full` | exactly full |
| `any` | any HP above 0 |
| `40` | exactly 40 |
| `20-45` | 20 to 45 |
| `30+` | 30 or more |
| `fainted` | fainted (our side: you are picking a send-in) |

HP is in **hit points**, not percent, on both sides. `./dex trainer` shows the foe's max HP.

## Actions

| Action | Example | When |
|---|---|---|
| a move | `-> Gust` | |
| a move + mega | `-> Flamethrower mega` | mega evolve this turn; the mon has to hold its stone (`Ampharos@Ampharosite`), which the editor adds for you. With a target, `mega` goes on either side of it: `Thunderbolt > Gyarados mega` or `Thunderbolt mega > Gyarados`; with a pivot, before `to`: `U-turn mega > Meowstic to Roserade` |
| `switch` | `-> switch Torterra` | instead of a move |
| `send` | `-> send Torterra` | after your mon faints (or after a pivot move) |
| pivot | `-> U-turn to Linoone-Galar` | U-turn / Volt Switch / Flip Turn / Parting Shot / Teleport / Baton Pass, and who comes in. With a target (doubles): `Flip Turn > Wyrdeer to Drapion` |
| `steer` | `-> steer` | you'll play this spot by hand (see [Steer](#steer-on-purpose)) |
| a phase | `-> lopunny_phase` | hand over to a `def` block (see [Phases](#phases-def)) |
| trust | `-> trust kingdra_grind` | a trusted block (see [Trust blocks](#trust-blocks)) |

**Turns you don't choose** need no case. After Bounce, Dig, Fly or Solar Beam goes up or charges, while Outrage or Rollout runs on, and when
your mon has to recharge, the game shows no menu, so the checker plays that turn itself. Reports show it as `Bounce (automatic)` under the
line that started the move. Your cases apply again as soon as you have a menu. In doubles, write the other mon's action as usual; whatever
the case says for the locked mon is ignored that turn.

## Conditions

Write them after `if`, joined with `,` or `and`. All of them must hold. There is no `or`: write two cases instead.
Most can be negated with `not` or `no` (`not first turn`, `Heracross not brn`, `no web`).

**Turn and events** (what happened on the turn that led here):

```
first turn / not first turn        # our mon's first turn out (Fake Out!)
flinched                           # our mon flinched last turn
Kubfu flinched                     # that mon flinched
me crit / foe crit                 # that side landed a crit last turn
Grotle ate Oran Berry              # ate or used up its item last turn (Grotle ate = any item)
Grotle came in                     # sent or switched in last turn
```

**Mons** (any mon, ours or theirs, in or on the bench):

```
Kingdra fainted / Kingdra alive
Kingdra 60+                        # HP, same forms as above
Kingdra brn | par | psn | tox | slp | frz | healthy
Kingdra confused | encore | substitute | destiny bond | no item     # encore: locked in by Encore right now
foe loafing / not foe loafing      # Truant: it loafs on the turn you're choosing for / it moves
```

**Stat stages** (exact; `!` means anything but):

```
foe atk -2         me spe +1         foe def !0         me spa !-1
Hawlucha atk +1                      # or name the mon (in doubles: whichever slot it's in)
```

Stats: `atk def spa spd spe accuracy evasion`.

**Field:**

```
sun | rain | sand | hail
electric terrain | grassy terrain | misty terrain | psychic terrain
trick room
our tailwind | foe reflect | our light screen | foe aurora veil | our safeguard
web / no web       rocks / no rocks
foe web / no foe web
spikes / no spikes / spikes 2 / spikes 3       # layers on our side; "spikes 2" = at least 2
toxic spikes / no toxic spikes / toxic spikes 2 # "no spikes 2" = fewer than 2
```

**PP and moves:**

```
Fake Out left / no Fake Out left   # the mon in can still use it
Fake Out 2+ left                   # PP left, like an HP range
Fake Out spare                     # PP left beyond what save: keeps back
Protect ready                      # Protect-like move certain to work now (no streak)
foe Bolt Beak left                 # the foe's PP: it can still use the move
no foe Bolt Beak left              # ... it has run out
Dracozolt Bolt Beak 1-2 left       # name the foe (in doubles: which one), counts as above
```

**PP stalls.** A stall is two cases that hand over to each other, with the way out above them:

```
Primarina vs Dracozolt if no foe Bolt Beak left -> Draining Kiss
Primarina vs Dracozolt -> switch Torterra
Torterra vs Dracozolt -> switch Primarina
```

The editor shows the whole stall as one row (`Primarina ⇄ Torterra ×10`) with its rounds and the ways out of it. A fight is followed for 40
turns: a longer stall needs a `turns: 90` line in the header.

Examples:

```
Togedemaru vs Hitmontop if first turn and Fake Out 2+ left -> Fake Out
Meganium vs Eelektross if me 1-39 and foe atk !+1 and Synthesis left -> Synthesis
Monferno vs Aurorus if me par and Hariyama 59+ -> switch Hariyama
Grotle vs Hitmontop if Grotle came in -> Sand Tomb
Carracosta + Arcanine-Hisui vs Entei + Marowak-Alola if Protect ready -> Protect | Rock Slide
```

## Order matters: first match wins

Put narrow cases above wide ones:

```
Ponyta vs Combusken 1-16 -> Stomp       # Combusken low: Stomp finishes it
Ponyta vs Combusken -> Bounce           # otherwise Bounce
```

Reversed, `Stomp` would never run, and the checker says so: `WARNING line 2: never runs, line 1 matches first (put the narrower case above it)`.

A common shape is **specific cases first, catch-alls last**:

```
Grotle vs Hitmontop:
  if Grotle came in -> Sand Tomb
  -> Razor Leaf
any vs Hitmontop if Grotle alive -> switch Grotle       # anyone else: bring Grotle in

# at the bottom of the file
any fainted vs any if Luxio alive -> send Luxio
any fainted vs any if Grotle alive -> send Grotle
Luxio vs any -> Spark
```

If `any vs Hitmontop -> switch Grotle` were above Grotle's own block, it would match with Grotle already in and the checker would
warn: `when Grotle is in, this switches Grotle to itself`.

## Matchup blocks

When one matchup has several cases, write the matchup once and indent the rest:

```
Hariyama vs Lunatone:
  first turn -> Fake Out
  if Hariyama 1-48 and Crawdaunt alive -> switch Crawdaunt
  if foe par -> Force Palm
  if foe 1-68 -> Payback
  -> Force Palm
```

Each indented line is `[if] [conditions] -> action` for that matchup, tried top to bottom.

## If lines (divergences)

An `if` line indented under a case applies only on the branch that came out of that case, and it is tried before everything else:

```
Masquerain vs Kubfu -> Gust
  if me 1-21 -> switch Grotle            # right after Gust left Masquerain low
  if flinched -> Gust
  if Lopunny came in -> lopunny_phase
  then Grotle vs Kubfu -> Razor Leaf     # then = if; with a matchup it can change the mons
```

`then:` opens a block of several. If lines don't nest: a multi-turn branch goes to a phase, or to steps.

### Steps: one action per turn

Stack two or more `then ->` lines to play them one per turn:

```
Slowbro 227+ vs Granbull 3 -> Future Sight
  if me 1-90 -> switch Ursaluna          # the next turn, if a crit left us low
  then -> Slack Off                      # the next turn otherwise
  then -> Seismic Toss                   # the turn after that
```

- An `if` line belongs to the turn of the `then ->` below it. One written after the last `then ->` is for the turn after the last step.
- A step keeps the matchup of the step before it, and follows a `switch`: after `then -> switch Conkeldurr`, the next step is Conkeldurr's.
- The steps end as soon as anything else decides: an `if` line fires, or another mon is in on either side. The normal cases take over.
- A step that can't act (no PP left) ends the steps too. Its row in the report says how often: `can't act 1.9%: ...`.
- A step can hand over to a phase (`then -> name`) only as the last one.

A single `then ->` is an ordinary if line with no condition: it stays in reach on that branch, turn after turn, until another case takes over.

## Phases (def)

A `def` is a named group of cases. `-> name` hands over to it: its cases decide from there on (on that branch), and anything they
don't cover falls through to the main cases.

```
Ponyta vs Combusken -> Bounce
  if me 1-16 -> combusken_low

def combusken_low:
  Ponyta vs Combusken -> Stomp
  Ponyta fainted vs Combusken -> send Timburr
```

## Steer (on purpose)

A spot that no case covers is an **unplanned steer**: the checker lists it with how often fights reach it. `-> steer` marks a spot
you will play by hand on purpose (a **planned steer**):

```
Timburr vs Scraggy if no Wake-Up Slap left -> steer
```

Both count as **coverage errors** when 0.1% of fights or more reach them. A finished line has none.

## Trust blocks

For a long grind that clearly works but would take pages of cases, tell the checker the result and how risky it is. The checker does
not play the inside; it checks everything after it.

```
Torterra vs Kingdra -> trust kingdra_grind

trust kingdra_grind:
  plan: Growl to -2, Synthesis under about half, otherwise Seed Bomb
  ends: Kingdra fainted, Torterra 60+, Torterra no item
  risk: 0.1%
```

`ends:` must say which foe faints; anything you don't write stays as it was. (Doubles: see [below](#doubles).)

## Doubles

Name both of our mons and both of theirs (`+` between them), and give one action per mon in the order written, separated by `|`.
Targets go after `>`:

```
Combusken + Arcanine-Hisui vs Charizard-Mega-Y + Salazzle -> Detect | Rock Slide
Combusken + Arcanine-Hisui vs Incineroar + none -> switch Rhyperior | Close Combat > Incineroar
```

`none` is an empty slot; `-` is "nothing to choose" in that slot. A move at one foe needs its target: without one it hits the foe on the
left, and the checker warns about it.

- **The whole turn.** `-> steer`, `-> <phase>` and `-> trust <name>` stand alone, without `|`. So does a send-in when one mon is down:
  `Floatzel fainted + Togedemaru vs any + any -> send Drapion`.
- **Pivots.** `Flip Turn > Wyrdeer to Drapion | Spiky Shield`. Both mons can pivot in one turn.
- **Which mon?** Name it: `Togedemaru first turn`, `Hawlucha atk +1`, `Togedemaru Spiky Shield left`. `me` and `foe` are the first mon written on
  each side. `Fake Out left` without a name is the first mon written that knows the move.
- **After a faint.** In an indented `if` line, `Hawlucha fainted` frees its slot for whoever replaced it, and `Gliscor came in` puts Gliscor there.
- **Trust blocks** name every mon: `ends: Hawlucha fainted, Floatzel 60-90, Togedemaru 30+, Floatzel atk +1`. One foe or both can faint.

### Tag battles

In the two tag battles an NPC has your second slot: Chelle at Mt. Pyre (`trainer: Aqua Leader Archie Mt Pyre`), Steven at the Space Center
(`trainer: Magma Leader Maxie Space Center`, which has Tabitha's mons too). You bring at most three mons, and the partner picks their own moves
and send-ins, so write **one action**, for your mon:

```
party: Muk-Alola, Skuntank, Torterra

Muk-Alola + Delcatty vs Urshifu-Rapid-Strike + Hydreigon -> Explosion    # with this partner mon out
Skuntank vs Rotom-Frost + Dragalge -> Explosion                          # whatever the partner has out
Torterra + Rhyperior 1-100 vs Sharpedo + any -> Wood Hammer > Sharpedo
any fainted + any vs any + any if Skuntank alive -> send Skuntank
```

- The partner's mons can be used in conditions (`if Rhyperior fainted`, `if Dialga 100+`). If you brought the same species, the partner's is
  `Chelle-Rhyperior`.
- The death chance counts your mons only. The fight is a loss once all of yours are down, even if the partner still has mons.
- At an open spot the report gives the partner's odds after the foes'.
- The partner is taken to pick moves the way enemy trainers do. That, and the order Chelle sends her mons in (her party order), are
  assumptions, not measured in the game.

Not in doubles yet: gauntlets, and the branch tree (the editor shows the likeliest ways into each open spot instead).

Doubles (and very branchy singles) are checked by sampling many
fights, so their numbers have an error bar.

## Gauntlets

Several fights in a row with no healing between them: one `trainer:` line per fight. Headers go above the second `trainer:`.

```
trainer: Winstrate Victor
box: box.txt
party: Masquerain, Togedemaru, Arcanine-Hisui@Cheri Berry, Torterra@Pecha Berry, Carracosta, Floatzel

Masquerain vs Toucannon -> Air Slash
...

trainer: Winstrate Victoria
Arcanine-Hisui vs Abomasnow -> Flamethrower
...
```

Each fight starts from every way the previous one was won: HP, status, items and PP carry over.

## Long lines

Indent the rest of a statement deeper than its first line:

```
Medicham full + Golisopod full
    vs Perrserker full + Meowstic full
    -> Fake Out > Perrserker
     | First Impression > Meowstic
```

## Cheat sheet

```
trainer: <name>              box: <file> (default box.txt)          party: A@Item, B, ...
start: A 120, B 60:brn       sacks: B             save: A Fake Out for X, Y        turns: 60
edit: A lvl: 40, A New > Old, A New, B W / X / Y / Z, C > Evolved, C ability: X, C nature: Y, C ivs: 31/0/31/31/31/31, C spe iv: 31

A [HP] vs X [HP] [if c1, c2] -> Move | Move mega | switch B | send B | U-turn to B | steer | phase | trust name
HP:    full | any | 40 | 20-45 | 30+ | fainted
Turn:  first turn, A first turn, flinched, X flinched, me crit, foe crit, A ate [Item], A came in
Mons:  A fainted|alive, A 60+, A brn|par|psn|tox|slp|frz|healthy, A confused|encore|substitute|destiny bond|loafing|no item
Stats: me|foe|A atk|def|spa|spd|spe +1  (exact; !0 = anything else)
Field: sun rain sand hail, <kind> terrain, trick room, our|foe tailwind|reflect|light screen|aurora veil|safeguard, web, rocks, spikes [2|3], toxic spikes [2]
PP:    Move left, no Move left, Move 2+ left, Move spare, Protect ready, foe Move left, no foe Move left, foe Move 1-2 left
Negate: not / no.  Join: , or and.  No "or": write two cases.

X vs Y:                      matchup block (indented "[if] cond -> action")
  if ... -> ...              under a case: only on its branch, tried first
def name:                    a phase; "-> name" goes there
trust name:  plan: / ends: / risk:
A + B vs X + Y -> Move > X | Move > Y          doubles
```

The full reference, with every edge case, is [docs/reference/checker.md](reference/checker.md) and the comment at the top of
[tool/checker/line.js](../tool/checker/line.js).
