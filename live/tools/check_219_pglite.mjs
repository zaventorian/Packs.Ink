// Apply 213 + 219 + 225 on PGlite (Postgres in WASM), load EVERY profile event, result and match from the local
// archive, and diff against the page's own rules and live/profiles_local.mjs: rph_season and
// rph_finish_score on every row, season_standings and season_board (Season Elo, every player) for both seasons, rph_find on a spread of
// searches; then check anon can call them but not read the tables. Run before applying either.
//   node live/tools/check_219_pglite.mjs <folder with node_modules/@electric-sql/pglite>
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL, fileURLToPath } from "node:url";

const WT = fileURLToPath(new URL("../..", import.meta.url)).replace(/[\\/]$/, "");
const dist = process.argv[2] + "/node_modules/@electric-sql/pglite/dist";
const { PGlite } = await import(pathToFileURL(dist + "/index.js").href);
const { pg_trgm } = await import(pathToFileURL(dist + "/contrib/pg_trgm.js").href);
const L = await import(pathToFileURL(WT + "/live/profiles_local.mjs").href);
const C = await import(pathToFileURL(WT + "/live/circuit.mjs").href);
const RULES = JSON.parse(readFileSync(WT + "/live/profile_tier.json", "utf8"));
const t0 = Date.now(), log = (s) => console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s ${s}`);
const db = new PGlite({ parsers: { 1082: (v) => v }, extensions: { pg_trgm } });
await db.exec(`create role anon; create role authenticated; create role service_role; create schema if not exists extensions;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  grant usage on schema public, extensions to anon, authenticated, service_role;`);
await db.exec(readFileSync(WT + "/supabase/213_rph_profiles.sql", "utf8"));

const rph = new DatabaseSync(L.dbPath(), { readOnly: true }), cir = new DatabaseSync(L.circuitPath(), { readOnly: true });
const tomorrow = new Date(Date.now() + 864e5).toISOString().slice(0, 10);
const evRows = rph.prepare(`select id,name,start,starting,n_regs,store,city,state,country from events where fetch_status='ok' and coalesce(is_test,0)=0
  and coalesce(store_id,-1) not in (${RULES.test_store_ids.join(",")}) and start is not null and start < ? order by id`).all(tomorrow);
const regs = rph.prepare("select user_id,handle,w,l,d,place from registrations where event_id=? and user_id is not null");
const pairs = new Map(cir.prepare("select event_id,user_id,pair from pairs where pair<>''").all().map((r) => [r.event_id + ":" + r.user_id, r.pair]));
const elo = new Map(cir.prepare("select event_id,user_id,before,after from elo").all().map((r) => [r.event_id + ":" + r.user_id, r]));
const evs = [], res = [];
for (const e of evRows) {
  if (RULES.test_names.includes(e.name)) continue;
  const players = e.starting || e.n_regs || 0, tier = L.tierOf(e.name, players, e.id);
  if (!tier) continue;
  const rs = regs.all(e.id);
  if (!rs.some((r) => (r.w || 0) + (r.l || 0) + (r.d || 0) > 0 || r.place)) continue;
  evs.push([e.id, e.name || "(unnamed event)", String(e.start).slice(0, 10), e.store, e.city, e.state, e.country, players, tier]);
  for (const r of rs) {
    const k = e.id + ":" + r.user_id, el = elo.get(k);
    res.push([e.id, r.user_id, r.handle || null, r.w || 0, r.l || 0, r.d || 0, r.place || null, pairs.get(k) || null, el ? el.before : null, el ? el.after : null]);
  }
}
const cell = (v) => (v == null ? "\\N" : String(v).replace(/\\/g, "\\\\").replace(/\t/g, "\\t").replace(/\r/g, "\\r").replace(/\n/g, "\\n"));
const copy = (table, cols, rows) => db.query(`copy public.${table} (${cols}) from '/dev/blob'`, [], { blob: new Blob([rows.map((r) => r.map(cell).join("\t")).join("\n") + "\n"]) });
await copy("rph_events", "id,name,start_date,store_name,city,state,country,players,tier", evs);
await copy("rph_results", "event_id,uid,handle,w,l,d,place,pair,elo_before,elo_after", res);
// Matches as load_rph_profiles.py publishes them: one copy of a pairing, none when the copies disagree.
const known = new Set(evs.map((e) => e[0])), ms = new Map();
for (const m of cir.prepare("select event_id, g, a, b, res from matches where a is not null and b is not null and a <> b and res in ('a','b','d','i','x')").all()) {
  if (!known.has(m.event_id)) continue;
  const k = `${m.event_id}:${m.g}:${m.a}:${m.b}`, had = ms.get(k);
  ms.set(k, had === undefined ? [m.event_id, m.g, m.a, m.b, m.res] : had && had[4] === m.res ? had : null);
}
await copy("rph_matches", "event_id,round,a,b,res", [...ms.values()].filter(Boolean));
const sql = readFileSync(WT + "/supabase/219_rph_standings_and_find.sql", "utf8");
const sql2 = readFileSync(WT + "/supabase/225_season_elo.sql", "utf8");
await db.exec(sql); await db.exec(sql); await db.exec(sql2); await db.exec(sql2);
await db.query("select public.refresh_season_elo()");
await db.exec("analyze");
log(`loaded ${evs.length} events, ${res.length} results; 219 and 225 applied twice`);

const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);
const J = (o) => JSON.stringify(canon(JSON.parse(JSON.stringify(o))));
let fails = 0;
const diffRows = (label, a, b) => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) if (J(a[i] ?? null) !== J(b[i] ?? null)) {
    fails++; return console.log(`DIFF ${label}[${i}] (sql ${a.length}, local ${b.length})\n  sql:   ${J(a[i] ?? null).slice(0, 400)}\n  local: ${J(b[i] ?? null).slice(0, 400)}`);
  }
  log(`${label}: ${a.length} rows equal`);
};
const rules = (await db.query(`select id, name, tier, start_date date, players, public.rph_season(id, tier, start_date) s, public.rph_is_circuit(id, tier) c,
  public.rph_finish_score(id, tier, name, players, 7) f from public.rph_events`)).rows;
const bad = rules.filter((e) => { const x = { ...e, id: Number(e.id), place: 7 }; const cat = C.categoryOf(x) === "circuit";
  return cat !== e.c || (cat && C.seasonOf(x) !== e.s) || Math.abs(C.finishScore(x) - e.f) > 1e-9; });
if (bad.length) { fails++; console.log(`DIFF event rules on ${bad.length} events, first: ${J(bad[0])}`); } else log(`event rules: ${rules.length} events equal`);
const board = async (n) => (await db.query("select public.season_standings($1) s", [n])).rows[0].s;
for (const n of [3, 2]) {
  const want = await L.standings(n), t = Date.now(), got = await board(n), ms = Date.now() - t;
  diffRows(`season ${n} leaders (${ms} ms)`, got.leaders, want.leaders); diffRows(`season ${n} events`, got.events, want.events);
  const wb = await L.board(n), t2 = Date.now(), gb = (await db.query("select public.season_board($1) s", [n])).rows[0].s;
  diffRows(`season ${n} board (${Date.now() - t2} ms)`, gb.rows, wb.rows); if (J(gb.fields) !== J(wb.fields)) { fails++; console.log("DIFF board fields"); }
  if (gb.rows.length !== want.players) { fails++; console.log("DIFF board length", gb.rows.length, want.players); }
  if (got.players !== want.players) { fails++; console.log("DIFF players", got.players, want.players); }
}
for (const q of ["justice", "ju", "RHS_", "50%", "o'b", "🦈", "tampa", "london main", "disney lorcana challenge", "2026-12", "zz_nobody", " kurt ", "a", "\\"]) {
  const want = await L.find(q), t = Date.now(), got = (await db.query("select public.rph_find($1) s", [q])).rows[0].s, ms = Date.now() - t;
  diffRows(`find "${q}" players (${ms} ms)`, got.players, want.players); diffRows(`find "${q}" events`, got.events, want.events);
}
await db.exec("set role anon");
let denied = false;
try { await db.query("select count(*) from public.rph_results"); } catch { denied = true; }
const a3 = (await db.query("select public.season_board(3) s")).rows[0].s, a1 = await board(3), a2 = (await db.query("select public.rph_find('kurt') s")).rows[0].s;
await db.exec("reset role");
if (!denied) { fails++; console.log("DIFF anon can read rph_results"); }
if ((await db.query("select has_function_privilege('anon', 'public.rph_season_elo(int)', 'execute') or has_function_privilege('anon', 'public.refresh_season_elo()', 'execute') or has_table_privilege('anon', 'public.rph_season_ratings', 'select') x")).rows[0].x) { fails++; console.log("DIFF anon can reach the ratings behind the board"); }
if (!a3.rows.length || !a1.leaders.length || !a2.players.length) { fails++; console.log("DIFF anon got nothing"); } else log("anon: the functions answer, tables denied");
console.log(fails ? `${fails} difference(s)` : "219 and 225 on PGlite match the local code");
process.exit(fails ? 1 : 0);
