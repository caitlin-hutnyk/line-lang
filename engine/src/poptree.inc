// The fight player's branch tree, read off the passes' lineage (Run.lin; tool/checker/poptree.js, docs/design/line_tree_schema.md). Included by
// pop.cpp inside its namespace; nothing here runs in an ordinary check (popGo only leaves its per-fight arrays in LinT instead of dropping them).
//   popTreeRows(cls: Int32Array per piece, threads) -> Float64Array n x 31: the spots the fights stood at: [turn, situation class, cls, hurt, weight,
//                                             pass, fight (its heaviest: run r of turn - 1), lo x 12, hi x 12]
//   popTreeEdges(node: Int32Array per row (-1 not drawn), threads) -> Float64Array n x 84: what happened there: [node, course, where to (node; -1 won, -2 lost,
//                                             -3 still going, -4 a spot not drawn), weight, fights, pass, turn, run (the heaviest one), pass, turn, run (another), 0,
//                                             HP lost lo x 12, hi x 12, HP after lo x 12, hi x 12, HP before lo x 12, hi x 12]
//                                             next (a gauntlet's fight, 3rd argument): per pass an Int32Array, the next fight's node each won fight starts in (in popWon's order; -1 none):
//                                             a won fight's 'to' is then 2^24 + that node
//   popTreeStarts(pass) -> Int32Array: the rows the pass's fights started in; (-1): [the longest pass's turns]
//   popWonRuns(pass) -> Int32Array [turns played, run] of its won fights, in popWon's order;   popOrigin(fights: Int32Array n x 3) -> Int32Array: which start each came from
//   popRetell(fights: Int32Array n x 3 [pass, turns played, run], threads, starts | null) -> {sit: Int32Array n (the situation after it, SM_FULL; -1 over),
//                                             off: Int32Array n + 1, rec: Int32Array (the records of its last turn), rolls: Int32Array m x 5 [fight, target, attacker, lowest, highest roll of the hit], hp: Int16Array n x 12 (before its last turn), bad: fights that came out differently}
//   popTreePaths(fights: Int32Array n x 3) -> Int32Array: the rows each fight stood at, turn by turn
//   popFacts(sits: Int32Array) -> Int32Array n x 5 [turn, the Speeds of our active mon, the foe's, our second one, the foe's second (-1 none)]
struct TRow { double w = 0, top = -1; int32_t t = 0, cls = 0, hurt = 0, isl = 0, r = 0; uint64_t gh = 0; int16_t lo[12], hi[12]; };
struct TEdge { double w = 0, top = -1, top2 = -1; int32_t from = 0, ev = 0, to = 0, n = 0, at[3] = {0, 0, 0}, at2[3] = {-1, 0, 0}; int16_t dlo[12], dhi[12], lo[12], hi[12], blo[12], bhi[12]; };
struct TreeS { std::vector<TRow> rows; std::vector<std::vector<std::vector<int32_t>>> rowOf; } TS;   // rowOf[pass][turn - 1][fight before it]
inline void widen(int16_t* lo, int16_t* hi, const int16_t* a, const int16_t* b, int n) { for (int i = 0; i < n; i++) { lo[i] = std::min(lo[i], a[i]); hi[i] = std::max(hi[i], b[i]); } }
template <class F> void perPass(int nt, F f) { std::atomic<int> at{0}; const int K = (int)Q.lin.size(); nt = std::max(1, std::min(nt, K)); const std::function<void(int)> job = [&](int th) { for (;;) { const int k = at.fetch_add(1); if (k >= K) break; f(th, k); } }; if (nt == 1) job(0); else crew(nt, job); }

napi_value PopTreeRows(napi_env env, napi_callback_info info) {
  ARGS(2); int32_t* cls; size_t nc; if (!typed(env, a[0], &cls, &nc) || nc < Q.pc.size()) return fail(env, "popTreeRows: a class per piece"); const int nt = argI(env, a[1]), K = (int)Q.lin.size(), NM = Q.NM;
  std::vector<std::vector<TRow>> part(K); TS.rowOf.assign(K, {});
  perPass(nt, [&](int, int isl) { std::unordered_map<uint64_t, int> ix; auto& R = part[isl]; auto& O = TS.rowOf[isl]; O.resize(Q.lin[isl].size());
    for (size_t t = 0; t < Q.lin[isl].size(); t++) { const LinT& L = Q.lin[isl][t]; const int n = (int)L.pid0.size(); O[t].assign(n, -1); uint64_t k1 = 0; int i1 = -1; ix.clear();
      for (int r = 0; r < n; r++) { const int p = L.pid0[r]; if (p < 0) continue; const uint64_t k = hcomb(L.gh0[r], ((uint64_t)(uint32_t)cls[p] << 1) | L.hurt0[r]); int i;
        if (k == k1) i = i1; else { auto e = ix.find(k); if (e != ix.end()) i = e->second; else { i = (int)R.size(); ix.emplace(k, i); R.emplace_back(); TRow& q = R.back(); q.t = (int)t + 1; q.cls = cls[p]; q.hurt = L.hurt0[r]; q.gh = L.gh0[r]; std::memcpy(q.lo, &L.hp0[12 * r], 24); std::memcpy(q.hi, &L.hp0[12 * r], 24); } k1 = k; i1 = i; }
        TRow& q = R[i]; q.w += L.w0[r]; if (L.w0[r] > q.top) { q.top = L.w0[r]; q.isl = isl; q.r = r; } widen(q.lo, q.hi, &L.hp0[12 * r], &L.hp0[12 * r], NM); O[t][r] = i; } } });
  TS.rows.clear(); std::unordered_map<uint64_t, int> ix; std::vector<std::vector<int32_t>> to(K);   // the passes' rows put together
  for (int k = 0; k < K; k++) { to[k].resize(part[k].size()); for (size_t i = 0; i < part[k].size(); i++) { const TRow& q = part[k][i]; const uint64_t h = hcomb(hcomb(q.gh, ((uint64_t)(uint32_t)q.cls << 1) | (uint32_t)q.hurt), (uint64_t)q.t); auto e = ix.find(h);
      if (e == ix.end()) { to[k][i] = (int)TS.rows.size(); ix.emplace(h, to[k][i]); TS.rows.push_back(q); } else { TRow& z = TS.rows[to[k][i] = e->second]; z.w += q.w; if (q.top > z.top) { z.top = q.top; z.isl = q.isl; z.r = q.r; } widen(z.lo, z.hi, q.lo, q.hi, NM); } } }
  perPass(nt, [&](int, int isl) { for (auto& v : TS.rowOf[isl]) for (int32_t& i : v) if (i >= 0) i = to[isl][i]; });
  std::unordered_map<uint64_t, int> gx; std::vector<double> o; o.reserve(31 * TS.rows.size()); for (const TRow& q : TS.rows) { const int g = gx.emplace(q.gh, (int)gx.size()).first->second; o.insert(o.end(), {(double)q.t, (double)g, (double)q.cls, (double)q.hurt, q.w, (double)q.isl, (double)q.r}); for (int i = 0; i < 12; i++) o.push_back(q.lo[i]); for (int i = 0; i < 12; i++) o.push_back(q.hi[i]); }
  return arr(env, napi_float64_array, o.data(), o.size());
}
napi_value PopTreeStarts(napi_env env, napi_callback_info info) { ARGS(1); const int k = argI(env, a[0]); std::vector<int32_t> o; if (k < 0) { size_t m = 0; for (auto& v : Q.lin) m = std::max(m, v.size()); o.push_back((int32_t)m); } else if (k < (int)TS.rowOf.size() && !TS.rowOf[k].empty()) o = TS.rowOf[k][0]; return i32(env, o); }
napi_value PopWonRuns(napi_env env, napi_callback_info info) { ARGS(1); const int k = argI(env, a[0]); std::vector<int32_t> o; if (k >= 0 && k < (int)Q.lin.size()) for (size_t t = 0; t < Q.lin[k].size(); t++) { const LinT& L = Q.lin[k][t]; for (size_t r = 0; r < L.end.size(); r++) if (L.end[r] == 1) { o.push_back((int32_t)t + 1); o.push_back((int32_t)r); } } return i32(env, o); }
napi_value PopOrigin(napi_env env, napi_callback_info info) { ARGS(1); int32_t* q; size_t n; if (!typed(env, a[0], &q, &n) || n % 3) return fail(env, "popOrigin"); std::vector<int32_t> o; for (size_t i = 0; i < n; i += 3) { int r = q[i + 2]; for (int t = q[i + 1]; t > 0; t--) r = Q.lin[q[i]][t - 1].from[r]; o.push_back(r); } return i32(env, o); }
napi_value PopTreeEdges(napi_env env, napi_callback_info info) {
  ARGS(3); int32_t* nd; size_t nn; if (!typed(env, a[0], &nd, &nn) || nn != TS.rows.size() || TS.rowOf.size() != Q.lin.size()) return fail(env, "popTreeEdges: a node per row"); const int nt = argI(env, a[1]), K = (int)Q.lin.size(), NM = Q.NM;
  std::vector<std::pair<int32_t*, size_t>> nx(K, {nullptr, 0}); { napi_valuetype vt = napi_undefined; if (argc > 2) napi_typeof(env, a[2], &vt); if (vt == napi_object) for (int k = 0; k < K; k++) { napi_value e; napi_get_element(env, a[2], k, &e); if (!typed(env, e, &nx[k].first, &nx[k].second)) nx[k] = {nullptr, 0}; } }
  std::vector<std::vector<TEdge>> part(K);
  auto put = [&](TEdge& z, const TEdge& q) { z.w += q.w; z.n += q.n; if (q.top > z.top) { if (z.top > z.top2 && z.at[0] != q.at[0]) { z.top2 = z.top; std::memcpy(z.at2, z.at, 12); } z.top = q.top; std::memcpy(z.at, q.at, 12); } else if (q.top > z.top2) { z.top2 = q.top; std::memcpy(z.at2, q.at, 12); } widen(z.dlo, z.dhi, q.dlo, q.dhi, NM); widen(z.lo, z.hi, q.lo, q.hi, NM); widen(z.blo, z.bhi, q.blo, q.bhi, NM); };
  perPass(nt, [&](int, int isl) { std::unordered_map<uint64_t, int> ix; auto& E = part[isl]; const auto& Ls = Q.lin[isl]; const LinT& fin = Q.fin[isl]; size_t won = 0; const bool gz = nx[isl].first != nullptr;
    for (size_t t = 0; t < Ls.size(); t++) { const LinT& L = Ls[t]; const bool last = t + 1 == Ls.size(); const LinT& X = last ? fin : Ls[t + 1]; const int R = (int)L.from.size(); ix.clear();
      for (int r = 0; r < R; r++) { const size_t wi = won; if (L.end[r] == 1) won++; const int f = L.from[r], w0 = TS.rowOf[isl][t][f]; const int from = w0 < 0 ? -1 : nd[w0]; if (from < 0) continue; int to = -3; if (L.end[r]) { to = L.end[r] == 1 ? -1 : -2; if (to == -1 && gz) to = wi < nx[isl].second && nx[isl].first[wi] >= 0 ? (1 << 24) + nx[isl].first[wi] : -4; } else if (!last) { const int w1 = TS.rowOf[isl][t + 1][r]; to = w1 < 0 || nd[w1] < 0 ? -4 : nd[w1]; }
        const uint64_t k = hcomb(((uint64_t)(uint32_t)from << 32) | (uint32_t)L.ev[r], (uint32_t)to); TEdge q; q.from = from; q.ev = L.ev[r]; q.to = to; q.w = X.w0[r]; q.n = 1; q.top = q.w; q.at[0] = isl; q.at[1] = (int)t + 1; q.at[2] = r; const int16_t *h0 = &L.hp0[12 * f], *h1 = &X.hp0[12 * r];
        for (int i = 0; i < 12; i++) { q.dlo[i] = q.dhi[i] = i < NM ? (int16_t)(h0[i] - h1[i]) : 0; q.lo[i] = q.hi[i] = i < NM ? h1[i] : 0; q.blo[i] = q.bhi[i] = i < NM ? h0[i] : 0; }
        auto e = ix.find(k); if (e == ix.end()) { ix.emplace(k, (int)E.size()); E.push_back(q); } else put(E[e->second], q); } } });
  std::unordered_map<uint64_t, int> ix; std::vector<TEdge> A; for (auto& E : part) for (TEdge& q : E) { const uint64_t k = hcomb(((uint64_t)(uint32_t)q.from << 32) | (uint32_t)q.ev, (uint32_t)q.to); auto e = ix.find(k); if (e == ix.end()) { ix.emplace(k, (int)A.size()); A.push_back(q); } else put(A[e->second], q); }
  std::vector<double> o; o.reserve(84 * A.size()); for (const TEdge& q : A) { o.insert(o.end(), {(double)q.from, (double)q.ev, (double)q.to, q.w, (double)q.n, (double)q.at[0], (double)q.at[1], (double)q.at[2], (double)q.at2[0], (double)q.at2[1], (double)q.at2[2], 0.0}); for (const int16_t* v : {q.dlo, q.dhi, q.lo, q.hi, q.blo, q.bhi}) for (int i = 0; i < 12; i++) o.push_back(v[i]); }
  return arr(env, napi_float64_array, o.data(), o.size());
}
// the same dice, but every damage roll is told with the range of the sixteen (hooks.cpp hkModifyDamage's O_ROLL records)
int retellDie(RunHooks* h, Battle& b, int kind, int n, int a, int bb) { const int v = popDie(h, b, kind, n, a, bb); if (kind == DK_ROLL) h->lastT = a == -3 ? -299 - n : -1; return v; }
napi_value PopRetell(napi_env env, napi_callback_info info) {
  ARGS(3); int32_t* q; size_t n; if (!P.on || !typed(env, a[0], &q, &n) || n % 3) return fail(env, "popRetell: fights"); n /= 3; const int nt = argI(env, a[1]), K = (int)Q.lin.size();
  struct St { int32_t* reg = nullptr; int16_t* hp = nullptr; int8_t* pp = nullptr; }; std::vector<St> S0(K); napi_valuetype vt; napi_typeof(env, a[2], &vt);
  if (vt == napi_object) for (int k = 0; k < K; k++) { napi_value e; napi_get_element(env, a[2], k, &e); size_t m; if (!typed(env, prop(env, e, "reg"), &S0[k].reg, &m) || !typed(env, prop(env, e, "hp"), &S0[k].hp, &m) || !typed(env, prop(env, e, "pp"), &S0[k].pp, &m)) return fail(env, "popRetell: starts"); }
  std::vector<std::vector<int>> by(K); for (size_t i = 0; i < n; i++) { const int k = q[3 * i], t = q[3 * i + 1], r = q[3 * i + 2]; if (k < 0 || k >= K || t < 0 || t > (int)Q.lin[k].size() || r < 0 || (t && r >= (int)Q.lin[k][t - 1].from.size())) return fail(env, "popRetell: no such fight"); by[k].push_back((int)i); }
  std::map<int, const Battle*> regs;
  std::vector<int32_t> sit(n, -1); std::vector<int16_t> hpb(12 * n, 0); for (size_t i = 0; i < n; i++) if (const int t = q[3 * i + 1]) { const LinT& L = Q.lin[q[3 * i]][t - 1]; std::memcpy(&hpb[12 * i], &L.hp0[12 * L.from[q[3 * i + 2]]], 24); }
  std::vector<std::vector<int32_t>> rec(n), roll(n); std::atomic<int> off{0}; std::vector<std::unique_ptr<Ctx>> cx(std::max(1, nt)); for (auto& c : cx) { c.reset(new Ctx()); initCtx(*c, env); c->hk.evOn = true; c->hk.die = retellDie; }
  if (vt == napi_object) for (int k = 0; k < K; k++) for (int i : by[k]) { int r = q[3 * i + 2]; for (int t = q[3 * i + 1]; t > 0; t--) r = Q.lin[k][t - 1].from[r]; const int id = S0[k].reg[r]; if (!regs.count(id)) { const Battle* b = popReg(env, id); if (!b) return fail(env, "popRetell: bad state id"); regs[id] = b; } }
  perPass(std::max(1, nt), [&](int th, int k) { if (by[k].empty()) return; Ctx& c = *cx[th]; Slab sl; auto f = std::make_unique<Full>(); int T = 0; for (int i : by[k]) T = std::max(T, q[3 * i + 1]);
    std::vector<std::vector<int32_t>> need(T + 1); std::vector<std::vector<int>> out(T + 1); for (int i : by[k]) { need[q[3 * i + 1]].push_back(q[3 * i + 2]); out[q[3 * i + 1]].push_back(i); }
    for (int t = T; t >= 0; t--) { auto& v = need[t]; std::sort(v.begin(), v.end()); v.erase(std::unique(v.begin(), v.end()), v.end()); if (t) for (int r : v) need[t - 1].push_back(Q.lin[k][t - 1].from[r]); std::sort(out[t].begin(), out[t].end(), [&](int x, int y) { return q[3 * x + 2] < q[3 * y + 2]; }); }
    std::vector<const uint64_t*> prev, cur; auto give = [&](int t, size_t& at, int r, int over) { int id = -1; bool have = false; for (; at < out[t].size() && q[3 * out[t][at] + 2] == r; at++) { const int i = out[t][at]; if (!have && !over) { std::lock_guard<std::mutex> g(P.mu); id = sitNo(sitHash(f->b, P.flags, SM_FULL), *f); } have = true; sit[i] = id;
        if (t) { const int32_t* o = c.hk.out; for (int j = 0; j < c.hk.len;) { const int tag = o[j], l = tag == O_LOG ? 4 : tag == O_LOGX ? 2 + LX_N : tag == O_DIEW ? 3 + 2 * o[j + 1] : tag == O_DMG || tag == O_HEAL ? 4 : tag == O_STOP ? 2 : tag == O_ACT || tag == O_FRD ? 3 : tag == O_ROLL ? 10 + std::max(0, o[j + 9]) : 0; if (!l) break;
            if (tag == O_LOG || tag == O_LOGX) rec[i].insert(rec[i].end(), o + j, o + j + l); else if (tag == O_ROLL) roll[i].insert(roll[i].end(), {(int32_t)i, o[j + 1], o[j + 2], o[j + 7], o[j + 8]}); j += l; } } } };
    { size_t at = 0; for (int r : need[0]) { if (S0[k].reg) { *f = Full(); f->b = *regs[S0[k].reg[r]]; setStart(f->b, S0[k].hp + 6 * r, S0[k].pp + 24 * r); } else std::memcpy((void*)f.get(), P.base.data(), sizeof(Full)); give(0, at, r, 0); prev.push_back(pack(sl, P.base.data(), *f)); } }
    for (int t = 1; t <= T; t++) { const LinT& L = Q.lin[k][t - 1]; const auto& X = t < (int)Q.lin[k].size() ? Q.lin[k][t] : Q.fin[k]; cur.clear(); size_t at = 0;
      for (int r : need[t]) { const int fr = L.from[r]; const size_t p = std::lower_bound(need[t - 1].begin(), need[t - 1].end(), fr) - need[t - 1].begin(); unpack(P.base.data(), prev[p], *f); seedRun(c, L.seed, r, L.k[r], L.n[r], r - L.k[r]); c.bad = nullptr; const int e = step(*f, Q.cho[L.cho[r]], c);
        bool same = e == L.end[r]; for (int s = 0, i = 0; s < 2; s++) for (int j = 0; j < f->b.side[s].n; j++, i++) same &= f->b.side[s].team[j].hp == X.hp0[12 * r + i]; if (!same) off++;
        give(t, at, r, e); cur.push_back(t < T ? pack(sl, P.base.data(), *f) : nullptr); }
      prev.swap(cur); } });
  std::vector<int32_t> of(n + 1, 0), all, rl; for (size_t i = 0; i < n; i++) { all.insert(all.end(), rec[i].begin(), rec[i].end()); of[i + 1] = (int32_t)all.size(); rl.insert(rl.end(), roll[i].begin(), roll[i].end()); }
  napi_value o; napi_create_object(env, &o); napi_set_named_property(env, o, "sit", i32(env, sit)); napi_set_named_property(env, o, "off", i32(env, of)); napi_set_named_property(env, o, "rec", i32(env, all)); napi_set_named_property(env, o, "rolls", i32(env, rl)); napi_set_named_property(env, o, "hp", arr(env, napi_int16_array, hpb.data(), hpb.size())); napi_value v; napi_create_int32(env, off.load(), &v); napi_set_named_property(env, o, "bad", v); return o;
}
napi_value PopFacts(napi_env env, napi_callback_info info) {
  ARGS(1); int32_t* q; size_t n; if (!typed(env, a[0], &q, &n)) return fail(env, "popFacts"); std::vector<int32_t> o; auto f = std::make_unique<Full>(); RunHooks h = popHooks(env);
  for (size_t i = 0; i < n; i++) { if (q[i] < 0 || q[i] >= (int)P.sits.size()) return fail(env, "popFacts: bad id"); unpack(P.base.data(), P.sits[q[i]].st, *f); Battle& b = f->b; b.hooks = &h; o.push_back(b.turn); for (int k = 0; k < 4; k++) { const int r = k < 2 || b.dbl() ? b.activeRef(k & 1, k >> 1) : -1; o.push_back(r >= 0 && b.M(r).hp > 0 ? getStatSpe(b, r) : -1); } }
  return i32(env, o);
}
// the rows a fight stood at, turn by turn (popTreeRows first): per fight [pass, turns played, run] its turns played + 1 rows (-1: it was over)
napi_value PopTreePaths(napi_env env, napi_callback_info info) {
  ARGS(1); int32_t* q; size_t n; if (!typed(env, a[0], &q, &n) || n % 3) return fail(env, "popTreePaths"); std::vector<int32_t> o; n /= 3;
  for (size_t i = 0; i < n; i++) { const int k = q[3 * i], T = q[3 * i + 1]; int r = q[3 * i + 2]; if (k < 0 || k >= (int)TS.rowOf.size() || T < 0 || T > (int)Q.lin[k].size() || (T && (r < 0 || r >= (int)Q.lin[k][T - 1].from.size()))) return fail(env, "popTreePaths: no such fight"); const size_t at = o.size(); o.resize(at + T + 1, -1);
    for (int t = T; t >= 0; t--) { if (t < (int)TS.rowOf[k].size() && r < (int)TS.rowOf[k][t].size()) o[at + t] = TS.rowOf[k][t][r]; if (t) r = Q.lin[k][t - 1].from[r]; } }
  return i32(env, o);
}
