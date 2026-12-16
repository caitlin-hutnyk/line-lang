# Tutorial: building a line for Leader Brawly

This walks through building a line one case at a time. The fight is SmallAnt's Leader Brawly from his Run & Bun hardcore nuzlocke ([video](https://www.youtube.com/watch?v=evzmxKBEFp0)). The files are in [`examples/tutorial/`](../examples/tutorial), and the finished line is [`examples/youtube/smallant-brawly/brawly.line`](../examples/youtube/smallant-brawly/brawly.line).

You build a line in a loop:

1. Run the checker.
2. Look at the biggest open spot.
3. Ask `--try` what each click there leads to.
4. Write a case.
5. Repeat.

Only the new situations get simulated each time, so every round takes a few seconds.

The easiest way to follow along is in VS Code or Cursor with the extension (see [Get started](../README.md#get-started)). Open each step's file and the infoview shows the same report as the terminal output below. `--try` is the **Fill** button on an open situation, and saving the file reruns the check. The terminal commands are shown here so you can see the exact output.

## Step 1: the header

Start with a header and no cases at all:

```
trainer: Leader Brawly
box: ../youtube/smallant-brawly/box.txt
party: Masquerain, Ponyta@Cheri Berry, Timburr, Qwilfish, Grotle@Oran Berry, Luxio
```

- `trainer:` is the name exactly as `./dex find brawly` prints it.
- `box:` is your box as a Showdown export. The path is relative to the line file. If your box is `box.txt` next to the line file (or in a folder
  above it), you can leave `box:` out.
- `party:` is the six you bring, lead first, with `@Item` for held items.

```sh
cd examples/tutorial
../../tool/checker/prove 1-header.line
```
```
UNPLANNED STEERS (no case covers this, or the case that matches can't act; ...):
  100.0%  g1  ERROR Masquerain full vs Kubfu full   turn 1
          party: Masquerain full, Ponyta full, Timburr full, Qwilfish full, Grotle full, Luxio full

unplanned death 0% (in what the cases cover)   win 0%   planned steer 0%   unplanned steer 100.0%   ...   COVERAGE ERRORS 1
```

Every fight stops at turn 1, because nothing tells Masquerain what to do. That spot is an **unplanned steer**: the line has nothing for it, so you would have to improvise ("steer") at the table. Your goal is to get these down to zero, or to under 0.1% of fights, where the checker stops calling them errors.

## Step 2: the first cases

A case is `situation -> action`. The checker reads cases from the top, and the first one that matches wins.

```
Masquerain vs Kubfu full -> Gust
Masquerain vs Kubfu if foe spe +0 -> Scary Face
Masquerain vs Kubfu -> Gust
```

These three lines say:
- Gust while Kubfu is at full HP.
- Then Scary Face while Kubfu's Speed is unlowered. That's the turn the AI goes for Sucker Punch, which fails against a status move.
- Then Gust again.

`full`, `foe spe +0` and the bare `Kubfu` (any HP) are all conditions. See [syntax.md](syntax.md) for the full list.

```
  6  Masquerain vs Kubfu full -> Gust                                100.0%
  7  Masquerain vs Kubfu if foe spe +0 -> Scary Face                  93.8%  death 0.094%
  8  Masquerain vs Kubfu -> Gust                                      93.6%  death 0.18%

UNPLANNED STEERS (...):
   93.5%  g1  ERROR Masquerain 1-46 vs Lopunny full   turn 2-4
    6.1%  g2  ERROR Masquerain full vs Hitmontop full   turn 2
   0.11%  g3  ERROR Masquerain fainted vs Kubfu 16-18  [send, foe spe -2]   turn 4

unplanned death 0.28% (in what the cases cover)   ...
    0.17%  Masquerain: Kubfu Sucker Punch (crit), step 3 (Masquerain in)
```

Now you can see the fight's shape:
- 93.5% of fights reach Lopunny next. Kubfu's Eject Button pulls it in.
- 6.1% reach Hitmontop.
- Masquerain dies 0.28% of the time, mostly to a Sucker Punch crit.

## Asking `--try`

You don't have to guess what beats Lopunny. Ask:

```sh
../../tool/checker/prove 2-first-cases.line --try
```
```
Masquerain 3-45 vs Lopunny full, turn 4: 92.6% of fights
  AI: headbutt 45%, retaliate 44%
  Quick Attack                                         death 0                    KO -
        100.0% -> Masquerain 15-22 vs Combusken full
  switch Timburr                                       death 0                    KO -
        100.0% -> Timburr 3-50 vs Lopunny full
  ...
  Gust                                                 death Masquerain 100.0%    KO -
```

Every legal click is played one turn ahead, against every AI pick and roll:
- **Quick Attack** is safe and moves the fight on to Combusken: it pops Lopunny's Eject Button before Retaliate gets boosted.
- **Gust** gets Masquerain killed every time.

## Step 3: follow the fight

Add the Lopunny case, then a plan for Combusken: Ponyta switches in, and Bounce dodges Combusken's moves while Ponyta is in the air.

```
Masquerain vs Lopunny full -> Quick Attack

Masquerain vs Combusken if Ponyta alive -> switch Ponyta
Ponyta vs Combusken 1-16 -> Stomp
Ponyta vs Combusken -> Bounce
```

Bounce takes two turns, but you write it once: the game gives you no menu on the second turn, so the checker plays it for you.

Order matters here. `Ponyta vs Combusken 1-16` (Combusken at 1 to 16 HP) has to sit above the plain `Ponyta vs Combusken`, or it would never run. The checker warns you when a case can never be reached.

```
 14  Ponyta vs Combusken 1-16 -> Stomp                                48.3%  death 40.2%   AI: doublekick 65%, thunderpunch 25%, ...
 15  Ponyta vs Combusken -> Bounce                                     x1.3  death 29.9%   AI: workup 56%, doublekick 36%, ...

UNPLANNED STEERS (...):
   70.1%  ERROR Ponyta fainted vs Combusken 12-60  (after a death)  [send, Combusken spe +2 or 5 other versions]   turn 7-11
   21.0%  ERROR Ponyta 1-39 vs Lopunny 47-52   turn 8-12
   ...
    32.6%  Ponyta: Combusken Double Kick, turn 8  [line 15]
```

This is the checker doing its real job. Ponyta dies in about 70% of fights, most of it on turn 8 to Double Kick or Thunder Punch. The video agrees: *"We won like three coin flips in a row."* From here you could:
- Keep going and write the rest of the fight (send Timburr, then Qwilfish's Revenge, and so on), as the finished line does.
- Look for a safer plan: run `--try "Masquerain vs Combusken"` and compare the clicks.
- Accept the risk on purpose with a `sacks: Ponyta` header, if Ponyta is a planned sacrifice.

## Step 4: the finished line

Open [`examples/youtube/smallant-brawly/brawly.line`](../examples/youtube/smallant-brawly/brawly.line). It uses the rest of the language:

- **Matchup blocks**, one matchup with several indented cases:
  ```
  Grotle vs Hitmontop:
    if Grotle came in -> Sand Tomb
    -> Razor Leaf
  ```
- **`any`**, and conditions about the rest of the party:
  ```
  any vs Lopunny if Masquerain 38+ -> switch Masquerain
  ```
- **A send ladder at the end**, which catches every spot the line above doesn't name:
  ```
  any fainted vs any if Luxio alive -> send Luxio
  ```
- **`turns: 60`**, because a six-mon fight with lots of switching runs past the default 40 decisions.

```sh
cd ../youtube/smallant-brawly
../../../tool/checker/prove brawly.line --final
```

Its open spots are all gone (`unplanned steer 0%`), but the report shows this was a very risky line. That's what you'd expect from a run the streamer said came down to coin flips.

## Writing your own

1. Export your box from the game as Showdown text (one mon per block, separated by blank lines) into `box.txt`.
2. Find the trainer with `./dex find <name>`, and read their team with `./dex trainer "<exact name>"`.
3. Write the header and run `prove`. Then repeat: take the biggest open spot, run `--try`, and add a case.
4. When nothing is left open, run `--final` for tighter numbers and `tool/checker/card` for a card to play from.

The editor extension makes the loop faster. The numbers appear above each case as you type, and **Fill** inserts a `--try` option as a case. See [editor.md](editor.md).
