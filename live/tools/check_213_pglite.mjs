// Run supabase/213_rph_profiles.sql for real (PGlite: Postgres in WASM) on a slice of real rows
// and diff its RPCs against live/profiles_local.mjs, which the page uses in dev and the tests
// exercise. Run before applying 213. PGlite is not a repo dependency: install it anywhere
// (`npm install @electric-sql/pglite` in a scratch folder) and pass that folder.
//   node live/tools/check_213_pglite.mjs <folder with node_modules/@electric-sql/pglite>
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL, fileURLToPath } from "node:url";

const { PGlite } = await import(pathToFileURL(process.argv[2] + "/node_modules/@electric-sql/pglite/dist/index.js").href);
const WT = fileURLToPath(new URL("../..", import.meta.url)).replace(/[\\/]$/, "");
const L = await import(pathToFileURL(WT + "/live/profiles_local.mjs").href);
const sql213 = readFileSync(WT + "/supabase/213_rph_profiles.sql", "utf8");
const db = new PGlite({ parsers: { 1082: (v) => v } });
await db.exec(`create role anon; create role authenticated; create role service_role; create schema if not exists extensions;`);
await db.exec(sql213);
await db.exec(sql213); // re-runnable: applying twice must not fail
console.log("213 applied (twice)");

const rph = new DatabaseSync(L.dbPath(), { readOnly: true });
const cir = new DatabaseSync(L.circuitPath(), { readOnly: true });
const TARGETS = [24587, 7544, 35114, 8113];
const uids = new Set(TARGETS);
for (const u of TARGETS) for (const r of (await L.profile(u)).rivals) uids.add(r.uid);

const evs = new Map(), res = [];
const handleQ = rph.prepare("select handle from registrations where event_id=? and user_id=?");
const pairQ = cir.prepare("select pair from pairs where event_id=? and user_id=? and pair<>''");
const eloQ = cir.prepare("select before, after from elo where event_id=? and user_id=?");
for (const u of uids) {
  const p = await L.profile(u);
  for (const e of p.events) {
    evs.set(e.id, e);
    const h = handleQ.get(e.id, u);
    res.push([e.id, u, h ? h.handle : null, e.w, e.l, e.d, e.place, e.pair, e.elo_before, e.elo_after]);
  }
}
const lit = (v) => (v == null ? "null" : typeof v === "number" ? String(v) : "'" + String(v).replace(/'/g, "''") + "'");
const ins = async (table, cols, rows) => {
  for (let i = 0; i < rows.length; i += 500)
    await db.exec(`insert into public.${table} (${cols}) values ${rows.slice(i, i + 500).map((r) => "(" + r.map(lit).join(",") + ")").join(",")}`);
};
await ins("rph_events", "id,name,start_date,store_name,city,state,country,players,tier",
  [...evs.values()].map((e) => [e.id, e.name, e.date, e.store, e.city, e.state, e.country, e.players, e.tier]));
await ins("rph_results", "event_id,uid,handle,w,l,d,place,pair,elo_before,elo_after", res);
const ms = cir.prepare("select event_id, g, a, b, res from matches where a is not null and b is not null and a<>b and res in ('a','b','d','i','x')").all()
  .filter((m) => evs.has(m.event_id) && (uids.has(m.a) || uids.has(m.b)));
// a match counts for a target only when both its rows' events are loaded; keep all touching the slice
await ins("rph_matches", "event_id,round,a,b,res", ms.map((m) => [m.event_id, m.g, m.a, m.b, m.res]));
console.log(`slice: ${evs.size} events, ${res.length} results, ${ms.length} matches, ${uids.size} players`);

let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log("DIFF " + m); } };
// jsonb sorts keys: compare canonical (sorted-key) JSON.
const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);
const norm = (o) => canon(JSON.parse(JSON.stringify(o)));

for (const u of TARGETS) {
  const want = norm(await L.profile(u));
  const got = norm((await db.query("select public.player_profile($1) p", [u])).rows[0].p);
  for (const k of ["player", "summary", "events", "rivals"]) {
    const a = JSON.stringify(got[k]), b = JSON.stringify(want[k]);
    ok(a === b, `player_profile(${u}).${k}\n  sql:   ${a.slice(0, 400)}\n  local: ${b.slice(0, 400)}`);
  }
  for (const r of want.rivals) {
    const a = JSON.stringify(norm((await db.query("select public.player_h2h($1,$2) h", [u, r.uid])).rows[0].h));
    const b = JSON.stringify(norm(await L.h2h(u, r.uid)));
    ok(a === b, `player_h2h(${u},${r.uid})\n  sql:   ${a.slice(0, 300)}\n  local: ${b.slice(0, 300)}`);
  }
}
ok(JSON.stringify((await db.query("select public.player_h2h(7544,7544) h")).rows[0].h) === "[]", "h2h with oneself");
ok((await db.query("select public.player_profile(1) p")).rows[0].p === null, "unknown uid -> null");

// rph_event_tier over real names vs the JS rule (every competitive-looking name + a sample of the rest)
const names = rph.prepare("select id, name, coalesce(nullif(starting,0), n_regs, 0) p from events where fetch_status='ok' and (abs(random()) % 12 = 0 or lower(name) like '%champ%' or lower(name) like '%dlc%' or lower(name) like '%ccq%' or lower(name) like '%challenge%' or lower(name) like '%qualif%' or lower(name) like '%world%')").all();
let tierDiff = 0;
for (let i = 0; i < names.length; i += 2000) {
  const chunk = names.slice(i, i + 2000);
  const rows = (await db.query(`select v.i, public.rph_event_tier(v.n, v.p, v.id) t from (values ${chunk.map((r, j) => `(${j},${lit(r.name)},${r.p},${r.id}::bigint)`).join(",")}) v(i,n,p,id)`)).rows;
  for (const r of rows) {
    const e = chunk[r.i], want = L.tierOf(e.name, e.p, e.id);
    if ((r.t ?? null) !== want) { tierDiff++; if (tierDiff <= 5) console.log("DIFF tier", e.id, JSON.stringify(e.name), e.p, "sql", r.t, "js", want); }
  }
}
ok(tierDiff === 0, `rph_event_tier differs on ${tierDiff} of ${names.length} real names`);
console.log(`tier check: ${names.length} real event names`);

// RLS + grants: anon reads, cannot write
await db.exec("set role anon");
ok((await db.query("select count(*)::int n from public.rph_matches")).rows[0].n === ms.length, "anon reads rph_matches");
let denied = false;
try { await db.exec("insert into public.rph_matches values (1,1,1,2,'a')"); } catch { denied = true; }
ok(denied, "anon can insert into rph_matches");
ok((await db.query("select jsonb_array_length(public.player_h2h(7544,35114)) n")).rows[0].n === (await L.h2h(7544, 35114)).length, "anon h2h");
await db.exec("reset role");
await db.exec(sql213); // and again with data in it: nothing dropped
ok((await db.query("select count(*)::int n from public.rph_results")).rows[0].n === res.length, "re-applying 213 kept rph_results");
await db.close();
console.log(fails ? `${fails} difference(s)` : "213 on PGlite matches the local implementation");
process.exit(fails ? 1 : 0);
