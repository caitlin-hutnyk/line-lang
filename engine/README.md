# Fast battle engine (prototype)

C++ port of the simulator the Line checker uses (`@pkmn/sim` 0.10.11 + `tool/sim/rnbmod.js`), singles, the mechanics of Leader Brawly and Leader
Roxanne and the parties a real lines bring (`capability.js` says which fights it can run).
Design, results and the plan: `docs/design/fast_engine.md`. Measurements as they happened: `NOTES.md`.

    cd engine && make                                            # exports data/dex.json + src/ids.h from the patched dex, builds build/rnb_engine.node and build/bench
    ../tools/node/bin/node js/diff.js --seeds 500 --steps 80 --cov   # differential test vs the JS simulator (0 mismatches = pass)
    ../tools/node/bin/node js/diff.js --case build/diff_cases/<file>.json   # replay a mismatch: JS log vs engine trace
    ../tools/node/bin/node js/bench.js --steps 2000 --dump       # identical-work benchmark JS vs engine (+ writes build/workload.json)
    build/bench data/dex.json build/workload.json 50              # native benchmark (profile with `sample`)
    ../tools/node/bin/node js/capability.js brawly --party "Masquerain@Oran Berry,..."   # can the engine run this fight?
    ../tools/node/bin/node js/capability.js --survey --curve     # all trainers: what blocks them, port order

## Using it from the checker (phase 1)
Off by default. `RNB_ENGINE=1 tool/checker/prove plan.line ...` (or `RNB_ENGINE=1` for `prove.js` directly) runs every run the engine can
take on the C++ engine; the reports are byte-identical to the JS simulator's. The warm server is keyed by the switch, so engine-on and
engine-off checks never share a server. A fight the engine cannot run yet, a doubles plan, a JSON rule plan, an `RNB_*` simulator toggle in the
environment, a stale `engine/data/dex.json` or a missing build all run on JS, with one line at the top of the report:
`(engine: <why>; this check runs on JS)`. `RNB_ENGINE=shadow` runs both and compares every run (slow; for testing).
`--tree`'s replays (the steps it replays to describe each edge and goal) run on the engine too, with the whole battle log the tree reads
(LOGX records, `js/logx.js`), and so do its death traces: a trace is a walk of replays, and a step the engine takes returns a walk token (the
engine state after it, `ckSave` bytes) instead of a Showdown snapshot; the next step loads it on any worker (`RNB_ENGINE_NOWALK=1`: the traces on
JS). `RNB_ENGINE_LOGCHECK=1` (with `RNB_ENGINE=1`) runs each replay and walk step on both and compares what the tree reads, and the engine state
after a walk step (`RNB_ENGINE_LOGCHECK_SAMPLE=N` also writes the first N pairs per thread to `build/shadow/`).
The engine resolves the dice itself from the run's tape (`prove.js` `choose()`'s rules; `RNB_ENGINE_JSDICE=1`: every die through the JS
callback, as before), and a snapshot's engine state is made once per process, not once per worker (`RNB_ENGINE_NOSHAREPREP=1`: per worker).

## Building (this Mac: nothing to install)
Needs Apple clang 17 from the Xcode Command Line Tools (`clang++ --version`), `make`, and the repo's own Node (`tools/node/bin/node` 22.20 and
its headers in `tools/node/include/node`). `cd engine && make` takes about 25 s: it exports `data/dex.json` and `src/ids.h` from the
R&B-patched dex, then builds `build/rnb_engine.node` (the Node-API addon the checker loads) and `build/bench`. Run `make` again after changing
`tool/sim/rnbmod.js`, `tool/lib/data.js` or anything in `engine/src`: the checker turns the engine off for a `dex.json` that no longer matches
`rnbmod.js` / `data.js`, and says so. Node-API is ABI-stable, so the addon also loads in other Node 22 installs (the user's nvm Node).

## Development
Checker integration: `prove.js` runs eligible runs on the engine through a facade battle (`js/checker_run.js`); the hook in `prove.js` is what
`node js/mkdev.js --apply` writes (it also makes hooked copies of other checkouts' `prove.js`: `--ck dir --out file`).

    cd .. && RNB_ENGINE=shadow RNB_ENGINE_STATS=1 tools/node/bin/node tool/checker/prove.js <plan.line> --eps 1e-3 --jobs 4   # both, compared
    RNB_BOX=tool/checker/plans/brawly_loop_box.txt RNB_FIX_PARTY="Masquerain@Oran Berry,Fletchinder@Cheri Berry,..." tools/node/bin/node engine/js/diff.js   # walk another party
    RNB_BOX=$PWD/engine/test/roxanne_box.txt RNB_FIX_TRAINER="Leader Roxanne" RNB_FIX_PARTY="Breloom@Oran Berry,..." tools/node/bin/node engine/js/diff.js --cov   # another trainer
    RNB_FIX_FOE="Togedemaru@Chesto Berry,..." ...                # the AI side from the same box instead of the trainer (effects no trainer has yet)
    tools/node/bin/node engine/js/stats.js                       # per-thread counters of the last RNB_ENGINE_STATS run
    tools/node/bin/node engine/js/diff.js --log                  # also the full log (as a --tree replay writes it) vs the JS log, line by line
    # also: RNB_ENGINE=js (wrapper only), RNB_ENGINE_TRACE=file, RNB_ENGINE_TEST_FALLBACK=N, RNB_ENGINE_SABOTAGE=1 (docs/design/fast_engine.md section 5)
