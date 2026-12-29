# Fast engine

A C++ port of the simulator and AI the Line checker uses, loaded by Node as an addon. `./setup` builds it, and the checker rebuilds it when its
sources change. How it works, how it is kept equal to the JS simulator, and what it does not cover: [docs/design/fast_engine.md](../docs/design/fast_engine.md).

## Building by hand

macOS needs the Xcode command line tools (`xcode-select --install`); Windows uses a compiler that `setup` downloads.

```sh
tools/node/bin/node engine/js/build.js          # from the repository root: build if anything changed
cd engine && make                                # macOS: the addon, its data files and the native benchmark
```

The build exports `data/dex.json`, `data/aidex.json` and `src/ids.h` from the patched dex, then compiles `build/rnb_engine.node`. None of these are committed.

## Testing against the JS simulator

From `engine/`:

```sh
../tools/node/bin/node js/diff.js --seeds 500 --steps 80 --cov                 # random walks on both, compared field by field; 0 mismatches = pass
../tools/node/bin/node js/diff.js --case build/diff_cases/<file>.json          # replay a mismatch
../tools/node/bin/node js/capability.js brawly --party "Masquerain@Oran Berry" # can the engine play this fight?
../tools/node/bin/node js/capability.js --survey                               # every trainer
../tools/node/bin/node js/aifuzz.js view                                     # the native AI's damage view against tool/lib/ai.js (also: calc)
```

`RNB_BOX`, `RNB_FIX_PARTY`, `RNB_FIX_TRAINER` and `RNB_FIX_FOE` choose the fight `diff.js` walks (`js/fixture.js`).

## Switches

| Variable | Effect |
|---|---|
| `RNB_ENGINE=0` | run a check on the JS simulator |
| `RNB_ENGINE=shadow` | run the branch check's steps on both and compare (slow) |
| `RNB_PROVE_AIVERIFY=1` | the fight player works out every remembered AI answer again and compares |
| `RNB_PROVE_POPSTAT=1` | the fight player's own statistics, and why a plan was refused |
