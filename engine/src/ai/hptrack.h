// The HP box of a native AI answer. Every read of a calc mon's HP (CMon::hp_) in the native AI goes through these functions. An input view's
// HP is a source (0..7, CMon::hpSrc; copies keep it, an HP set from a constant has none); a computation with a tracker (HPT) narrows each
// source's interval [lo, hi] so that every HP read in it gives the same result for any HP in the interval:
//   comparisons (hpLE / hpLT / hpGE / hpGT / hpEQ): the half-line or the point where the outcome is the same;
//   hpMono(m, f): f a monotone function of the HP (a base power from the HP ratio, a percentage): the interval where f has the same value;
//   hpRaw(m): any other use (arithmetic that reaches the answer): the point.
// With every read the same, the computation follows the same path with the same values, so the answer is the same for every HP vector in
// the box (the product of the sources' intervals). Without a tracker (HPT null) these are plain reads.
#pragma once
#include <climits>
#include <cmath>
#include "calc.h"

namespace ai {
constexpr int HP_SOURCES = 8;
struct HPTrack { int lo[HP_SOURCES], hi[HP_SOURCES]; };
extern thread_local HPTrack* HPT;
inline int hpClampInt(double x) { return x >= (double)INT_MAX ? INT_MAX : x <= (double)INT_MIN ? INT_MIN : (int)x; }
inline void hpNarrow(int s, int lo, int hi) { if (!HPT || s < 0 || s >= HP_SOURCES) return; if (lo > HPT->lo[s]) HPT->lo[s] = lo; if (hi < HPT->hi[s]) HPT->hi[s] = hi; }
inline int hpRaw(const CMon& m) { hpNarrow(m.hpSrc, m.hp_, m.hp_); return m.hp_; }
// hp <= x (integer hp: hp <= floor(x))
inline bool hpLE(const CMon& m, double x) {
  const bool r = m.hp_ <= x;
  if (HPT && m.hpSrc >= 0) { if (std::isnan(x)) hpNarrow(m.hpSrc, m.hp_, m.hp_); else { const int f = hpClampInt(std::floor(x)); if (r) hpNarrow(m.hpSrc, INT_MIN, f); else hpNarrow(m.hpSrc, f == INT_MAX ? INT_MAX : f + 1, INT_MAX); } }
  return r;
}
// hp < x (integer hp: hp <= ceil(x) - 1)
inline bool hpLT(const CMon& m, double x) {
  const bool r = m.hp_ < x;
  if (HPT && m.hpSrc >= 0) { if (std::isnan(x)) hpNarrow(m.hpSrc, m.hp_, m.hp_); else { const int c = hpClampInt(std::ceil(x)); if (r) hpNarrow(m.hpSrc, INT_MIN, c == INT_MIN ? INT_MIN : c - 1); else hpNarrow(m.hpSrc, c, INT_MAX); } }
  return r;
}
inline bool hpGE(const CMon& m, double x) { return !hpLT(m, x); }
inline bool hpGT(const CMon& m, double x) { return !hpLE(m, x); }
inline bool hpEQ(const CMon& m, int k) {
  const bool r = m.hp_ == k;
  if (r) hpNarrow(m.hpSrc, k, k); else if (m.hp_ < k) hpNarrow(m.hpSrc, INT_MIN, k - 1); else hpNarrow(m.hpSrc, k + 1, INT_MAX);
  return r;
}
// f(hp) for f monotone in hp (non-decreasing or non-increasing; a pure function of hp alone): the interval of the current one where f has
// the same value (binary search with f itself, so the comparison is exact)
template <class F> auto hpMono(const CMon& m, F f) -> decltype(f(0)) {
  const auto v = f(m.hp_);
  if (!HPT || m.hpSrc < 0 || m.hpSrc >= HP_SOURCES) return v;
  const int s = m.hpSrc; int a = m.hp_, b = HPT->hi[s];
  while (a < b) { const int mid = a + (b - a + 1) / 2; if (f(mid) == v) a = mid; else b = mid - 1; }
  int c = HPT->lo[s], d = m.hp_;
  while (c < d) { const int mid = c + (d - c) / 2; if (f(mid) == v) d = mid; else c = mid + 1; }
  hpNarrow(s, d, a);
  return v;
}
// a copy's HP: the source's (the same tracked value) or a constant
inline void hpCopy(CMon& dst, const CMon& src) { dst.hp_ = src.hp_; dst.hpSrc = src.hpSrc; }
inline void hpConst(CMon& dst, int v) { dst.hp_ = v; dst.hpSrc = -1; }
}  // namespace ai
