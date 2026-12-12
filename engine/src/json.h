// Minimal JSON value, parser and writer (no dependencies). Used for dex.json and the state format; never on the hot path.
#pragma once
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <map>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>

namespace json {
struct Value;
using Object = std::vector<std::pair<std::string, Value>>;   // insertion order kept (JS object key order matters for volatiles)
using Array = std::vector<Value>;
struct Value {
  enum Kind : uint8_t { Null, Bool, Num, Str, Arr, Obj, Undef } kind = Undef;
  bool b = false;
  double n = 0;
  std::string s;
  std::shared_ptr<Array> a;
  std::shared_ptr<Object> o;
  Value() = default;
  static Value null() { Value v; v.kind = Null; return v; }
  static Value boolean(bool x) { Value v; v.kind = Bool; v.b = x; return v; }
  static Value num(double x) { Value v; v.kind = Num; v.n = x; return v; }
  static Value str(const std::string& x) { Value v; v.kind = Str; v.s = x; return v; }
  static Value arr() { Value v; v.kind = Arr; v.a = std::make_shared<Array>(); return v; }
  static Value obj() { Value v; v.kind = Obj; v.o = std::make_shared<Object>(); return v; }
  bool isNull() const { return kind == Null || kind == Undef; }
  bool has(const std::string& k) const { if (kind != Obj) return false; for (auto& p : *o) if (p.first == k) return true; return false; }
  const Value& operator[](const std::string& k) const { static Value undef; if (kind != Obj) return undef; for (auto& p : *o) if (p.first == k) return p.second; return undef; }
  const Value& operator[](size_t i) const { static Value undef; if (kind != Arr || i >= a->size()) return undef; return (*a)[i]; }
  size_t size() const { return kind == Arr ? a->size() : kind == Obj ? o->size() : 0; }
  double num_or(double d) const { return kind == Num ? n : kind == Bool ? (b ? 1 : 0) : d; }
  int int_or(int d) const { return kind == Num ? (int)n : kind == Bool ? (b ? 1 : 0) : d; }
  bool truthy() const { switch (kind) { case Bool: return b; case Num: return n != 0 && n == n; case Str: return !s.empty(); case Arr: case Obj: return true; default: return false; } }
  std::string str_or(const std::string& d) const { return kind == Str ? s : d; }
  void set(const std::string& k, Value v) { for (auto& p : *o) if (p.first == k) { p.second = std::move(v); return; } o->emplace_back(k, std::move(v)); }
  void push(Value v) { a->push_back(std::move(v)); }
};

struct Parser {
  const char* p; const char* end;
  explicit Parser(const std::string& s) : p(s.data()), end(s.data() + s.size()) {}
  void ws() { while (p < end && (*p == ' ' || *p == '\n' || *p == '\r' || *p == '\t')) p++; }
  [[noreturn]] void fail(const char* m) { throw std::runtime_error(std::string("json: ") + m); }
  Value parse() { ws(); Value v = val(); ws(); return v; }
  Value val() {
    ws(); if (p >= end) fail("eof");
    char c = *p;
    if (c == '{') { p++; Value v = Value::obj(); ws(); if (*p == '}') { p++; return v; }
      for (;;) { ws(); std::string k = strv(); ws(); if (*p != ':') fail(":"); p++; Value x = val(); v.o->emplace_back(std::move(k), std::move(x)); ws(); if (*p == ',') { p++; continue; } if (*p == '}') { p++; return v; } fail("obj"); } }
    if (c == '[') { p++; Value v = Value::arr(); ws(); if (*p == ']') { p++; return v; }
      for (;;) { v.a->push_back(val()); ws(); if (*p == ',') { p++; continue; } if (*p == ']') { p++; return v; } fail("arr"); } }
    if (c == '"') return Value::str(strv());
    if (!strncmp(p, "true", 4)) { p += 4; return Value::boolean(true); }
    if (!strncmp(p, "false", 5)) { p += 5; return Value::boolean(false); }
    if (!strncmp(p, "null", 4)) { p += 4; return Value::null(); }
    char* e; double d = strtod(p, &e); if (e == p) fail("value"); p = e; return Value::num(d);
  }
  std::string strv() {
    if (*p != '"') fail("str"); p++; std::string out;
    while (p < end && *p != '"') { if (*p == '\\') { p++; char c = *p++; switch (c) { case 'n': out += '\n'; break; case 't': out += '\t'; break; case 'r': out += '\r'; break; case 'b': out += '\b'; break; case 'f': out += '\f'; break;
          case 'u': { unsigned cp = strtoul(std::string(p, 4).c_str(), nullptr, 16); p += 4; if (cp < 0x80) out += (char)cp; else if (cp < 0x800) { out += (char)(0xC0 | (cp >> 6)); out += (char)(0x80 | (cp & 0x3F)); } else { out += (char)(0xE0 | (cp >> 12)); out += (char)(0x80 | ((cp >> 6) & 0x3F)); out += (char)(0x80 | (cp & 0x3F)); } break; }
          default: out += c; } } else out += *p++; }
    if (p >= end) fail("unterminated"); p++; return out;
  }
};
inline Value parse(const std::string& s) { Parser ps(s); return ps.parse(); }

inline void write(const Value& v, std::string& out) {
  char buf[64];
  switch (v.kind) {
    case Value::Null: case Value::Undef: out += "null"; break;
    case Value::Bool: out += v.b ? "true" : "false"; break;
    case Value::Num: if (v.n == (double)(long long)v.n && v.n < 1e15 && v.n > -1e15) snprintf(buf, sizeof buf, "%lld", (long long)v.n); else snprintf(buf, sizeof buf, "%.17g", v.n); out += buf; break;
    case Value::Str: out += '"'; for (char c : v.s) { if (c == '"' || c == '\\') { out += '\\'; out += c; } else if (c == '\n') out += "\\n"; else out += c; } out += '"'; break;
    case Value::Arr: { out += '['; bool f = true; for (auto& x : *v.a) { if (!f) out += ','; f = false; write(x, out); } out += ']'; break; }
    case Value::Obj: { out += '{'; bool f = true; for (auto& kv : *v.o) { if (kv.second.kind == Value::Undef) continue; if (!f) out += ','; f = false; out += '"'; out += kv.first; out += "\":"; write(kv.second, out); } out += '}'; break; }
  }
}
inline std::string dump(const Value& v) { std::string s; write(v, s); return s; }
}  // namespace json
