# Fast battle engine (prototype). `make` builds the Node addon build/rnb_engine.node.
# Uses the repo's Node headers (tools/node/include/node); Apple clang 17 / any C++17 compiler.
NODE_INC := ../tools/node/include/node
CXX ?= clang++
# across-file inlining (macOS clang): 5-15% less CPU in the fight player, the same numbers bit for bit
LTO := $(if $(filter Darwin,$(shell uname 2>/dev/null)),-flto=thin)
CXXFLAGS ?= -std=c++17 -O3 -g -Wall -Wno-unused-function -Wno-sign-compare
SRC := src/dex.cpp src/events.cpp src/mons.cpp src/moves.cpp src/flow.cpp src/effects.cpp src/eff_abil.cpp src/eff_items.cpp src/eff_moves.cpp src/io.cpp src/hooks.cpp
POP := src/pop.cpp src/popai.cpp
HDR := src/pop.h src/poptree.inc src/metronome_pool.inc src/battle.h src/core.h src/json.h src/ids.h src/hooks.h
NODE := ../tools/node/bin/node
# the native AI (docs/design/fast_engine.md phase 3): its own sources and data; -ffp-contract=off keeps the doubles bit-identical to JS
AI_SRC := src/ai/aidex.cpp src/ai/calc.cpp src/ai/pack.cpp src/ai/aiview.cpp src/ai/aidmg.cpp src/ai/aicbm.cpp src/ai/aistatic.cpp src/ai/aiscore.cpp src/ai/aiswitch.cpp src/ai/fromBattle.cpp src/ai/ai_addon.cpp
AI_HDR := src/ai/aidex.h src/ai/calc.h src/ai/pack.h src/ai/aiview.h src/ai/aidmg.h src/ai/aiscore.h src/ai/aictx.h src/ai/hptrack.h src/ai/aivol.h src/ai/fromBattle.h
AI_FLAGS := -ffp-contract=off

all: build/rnb_engine.node build/bench data/aidex.json

# generated from the R&B-patched dex (never edited by hand): re-export when the sim layer or the calc data change
src/ids.h data/dex.json: gen/export.js gen/inert_items.js js/sources.js ../tool/sim/rnbmod.js ../tool/lib/data.js
	$(NODE) gen/export.js


# one object per source (build/o), with the headers it read (-MMD): an edit compiles its own file only
OBJ := $(patsubst src/%.cpp,build/o/%.o,$(SRC) src/addon.cpp src/checker.cpp $(POP) $(AI_SRC))
build/o/%.o: src/%.cpp | src/ids.h
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) $(LTO) $(AI_FLAGS) -fPIC -MMD -MP -DNODE_GYP_MODULE_NAME=rnb_engine -I$(NODE_INC) -c $< -o $@
-include $(OBJ:.o=.d)
build/rnb_engine.node: $(OBJ) data/dex.json
	$(CXX) -O3 $(LTO) -shared -undefined dynamic_lookup $(OBJ) -o $@.tmp && mv -f $@.tmp $@   # rename: never rewrite a binary a running process has mapped (macOS kills it)

# the native AI's data, exported from the JS modules the JS AI reads
data/aidex.json: gen/export_ai.js gen/inert_items.js ../tool/lib/data.js ../tool/lib/mons.js ../tool/lib/rom_moves.json
	$(NODE) gen/export_ai.js

build/bench: $(SRC) src/bench.cpp $(HDR)
	@mkdir -p build
	$(CXX) $(CXXFLAGS) $(SRC) src/bench.cpp -o $@.tmp && mv -f $@.tmp $@

clean:
	rm -rf build
.PHONY: clean all
