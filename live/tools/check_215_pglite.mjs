// Apply 213 + 215 on PGlite (Postgres in WASM), load EVERY circuit event with all its results from
// the local archive, and diff circuit_season(from, to) against live/profiles_local.mjs season()
// over four windows; then check anon can call it but not read the tables. Run before applying 215.
// 12/21: 112 events, 36,686 results, every leader and event row equal.
//   node live/tools/check_215_pglite.mjs <folder with node_modules/@electric-sql/pglite>
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL, fileURLToPath } from "node:url";

const WT = fileURLToPath(new URL("../..", import.meta.url)).replace(/[\\/]$/, "");
const { PGlite } = await import(pathToFileURL(process.argv[2] + "/node_modules/@electric-sql/pglite/dist/index.js").href);
const L = await import(pathToFileURL(WT + "/live/profiles_local.mjs").href);
const RULES = JSON.parse(readFileSync(WT + "/live/profile_tier.json", "utf8"));
const db = new PGlite({ parsers: { 1082: (v) => v } });
await db.exec(`create role anon; create role authenticated; create role service_role; create schema if not exists extensions;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  grant usage on schema public to anon, authenticated, service_role;`);
await db.exec(readFileSync(WT + "/supabase/213_rph_profiles.sql", "utf8"));
await db.exec(readFileSync(WT + "/supabase/215_rph_season.sql", "utf8"));
await db.exec(readFileSync(WT + "/supabase/215_rph_season.sql", "utf8"));
await db.exec(readFileSync(WT + "/supabase/216_rph_season_fast.sql", "utf8"));  // replaces circuit_season (faster, same output)
console.log("213 + 215 (twice) + 216 applied");

const CIRCUIT = new Set(["worlds", "championship", "dlc", "ccq"]);
const rph = new DatabaseSync(L.dbPath(), { readOnly: true });
const cir = new DatabaseSync(L.circuitPath(), { readOnly: true });
const tomorrow = new Date(Date.now() + 864e5).toISOString().slice(0, 10);
const evRows = rph.prepare(`select id,name,start,starting,n_regs,store,city,state,country from events where fetch_status='ok' and coalesce(is_test,0)=0
  and coalesce(store_id,-1) not in (${RULES.test_store_ids.join(",")}) and start is not null and start < ? order by id`).all(tomorrow);
const regs = rph.prepare("select user_id,handle,w,l,d,place from registrations where event_id=? and user_id is not null");
const pairQ = cir.prepare("select pair from pairs where event_id=? and user_id=? and pair<>''");
const eloQ = cir.prepare("select before, after from elo where event_id=? and user_id=?");
const evs = [], res = [];
for (const e of evRows) {
  if (RULES.test_names.includes(e.name)) continue;
  const players = e.starting || e.n_regs || 0;
  const tier = L.tierOf(e.name, players, e.id);
  if (!CIRCUIT.has(tier)) continue;
  const rs = regs.all(e.id);
  if (!rs.some((r) => (r.w || 0) + (r.l || 0) + (r.d || 0) > 0 || r.place)) continue;
  evs.push([e.id, e.name || "(unnamed event)", String(e.start).slice(0, 10), e.store, e.city, e.state, e.country, players, tier]);
  for (const r of rs) {
    const p = pairQ.get(e.id, r.user_id), el = eloQ.get(e.id, r.user_id);
    res.push([e.id, r.user_id, r.handle || null, r.w || 0, r.l || 0, r.d || 0, r.place || null, p ? p.pair : null, el ? el.before : null, el ? el.after : null]);
  }
}
const lit = (v) => (v == null ? "null" : typeof v === "number" ? String(v) : "'" + String(v).replace(/'/g, "''") + "'");
const ins = async (table, cols, rows) => {
  for (let i = 0; i < rows.length; i += 500)
    await db.exec(`insert into public.${table} (${cols}) values ${rows.slice(i, i + 500).map((r) => "(" + r.map(lit).join(",") + ")").join(",")}`);
};
await ins("rph_events", "id,name,start_date,store_name,city,state,country,players,tier", evs);
await ins("rph_results", "event_id,uid,handle,w,l,d,place,pair,elo_before,elo_after", res);
console.log(`loaded ${evs.length} circuit events, ${res.length} results`);

const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);
const norm = (o) => canon(JSON.parse(JSON.stringify(o)));
let fails = 0;
for (const [from, to] of [["2025-12-21", "2026-12-21"], ["2026-01-01", "2026-12-31"], ["2025-01-01", "2025-12-31"], ["2023-01-01", "2026-12-22"]]) {
  const want = norm(await L.season(from, to));
  const got = norm((await db.query("select public.circuit_season($1::date, $2::date) s", [from, to])).rows[0].s);
  for (const k of ["leaders", "events"]) {
    const a = got[k] || [], b = want[k] || [];
    let first = -1;
    for (let i = 0; i < Math.max(a.length, b.length); i++) if (JSON.stringify(a[i]) !== JSON.stringify(b[i])) { first = i; break; }
    if (first >= 0) { fails++; console.log(`DIFF ${from}..${to} ${k}[${first}] (sql ${a.length}, local ${b.length})\n  sql:   ${JSON.stringify(a[first]).slice(0, 300)}\n  local: ${JSON.stringify(b[first]).slice(0, 300)}`); }
    else console.log(`${from}..${to} ${k}: ${a.length} rows equal`);
  }
}
// anon may call it but not read the tables
await db.exec("set role anon");
let denied = false;
try { await db.query("select count(*) from public.rph_results"); } catch { denied = true; }
const anonCall = (await db.query("select public.circuit_season('2026-01-01'::date, '2026-12-31'::date) s")).rows[0].s;
await db.exec("reset role");
if (!denied) { fails++; console.log("DIFF anon can read rph_results"); }
if (!anonCall || !Array.isArray(anonCall.leaders)) { fails++; console.log("DIFF anon cannot call circuit_season"); }
else console.log(`anon: circuit_season answers; tables ${denied ? "denied" : "READABLE (213 still grants anon SELECT: needs the RPC-only 213 from live/data-pipeline)"}`);
console.log(fails ? `${fails} difference(s)` : "215 on PGlite matches the local season()");
process.exit(fails ? 1 : 0);
