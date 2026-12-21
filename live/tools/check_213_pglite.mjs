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
// Supabase's default privileges: every new table / function in public is granted to the API roles. 213's
// revoke has to beat these (it runs after the create), so the check models them.
await db.exec(`alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  grant usage on schema public to anon, authenticated, service_role;`);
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

// player_search vs the local implementation. Restricted to the slice's players (the local search sees
// all 56k); a result set that hit the limit cannot be compared that way, so every prefix stays < 50.
const sliceHandles = new Map(); // uid -> every handle it used in the slice
for (const r of res) if (r[2]) (sliceHandles.get(r[1]) ?? sliceHandles.set(r[1], new Set()).get(r[1])).add(r[2]);
const prefixes = new Set();
for (const hs of sliceHandles.values()) for (const h of hs) {
  const cp = [...h];
  for (const n of [2, 3, cp.length]) if (n >= 2 && n <= cp.length) prefixes.add(cp.slice(0, n).join(""));
  const u = h.indexOf("_"); if (u >= 1) prefixes.add(h.slice(0, u + 1)); // LIKE metacharacters must stay literal
}
prefixes.add("ZZ-no-such-handle"); prefixes.add("%%"); prefixes.add("__"); prefixes.add("a"); prefixes.add("  ");
for (const t of TARGETS) prefixes.add([...(sliceHandles.get(t) ?? [""])][0].toUpperCase()); // case-insensitive
let searched = 0, searchCompared = 0;
const searchRows = async (q) => (await db.query("select * from public.player_search($1, 50)", [q])).rows
  .map((r) => ({ uid: Number(r.uid), handle: r.handle, events: r.events, last_seen: r.last_seen }));
for (const q of prefixes) {
  const want = await L.search(q, 50);
  const got = await searchRows(q);
  searched++;
  if (want.length >= 50) continue; // truncated by the limit: not comparable on a slice
  const wantSlice = want.filter((r) => uids.has(r.uid));
  searchCompared++;
  ok(JSON.stringify(norm(got)) === JSON.stringify(norm(wantSlice)),
    `player_search(${JSON.stringify(q)})\n  sql:   ${JSON.stringify(got).slice(0, 300)}\n  local: ${JSON.stringify(wantSlice).slice(0, 300)}`);
}
ok(searchCompared > 10, `player_search compared on only ${searchCompared} prefixes`);
ok((await db.query("select count(*)::int n from public.player_search('x', 5)")).rows[0].n === 0, "search < 2 chars");
ok((await db.query("select count(*)::int n from public.player_search('%%', 50)")).rows[0].n === 0, "search '%%' is literal, not a wildcard");
ok((await db.query("select count(*)::int n from public.player_search(null, 50)")).rows[0].n === 0, "search null");
ok((await db.query("select count(*)::int n from public.player_search('ab', 9999)")).rows[0].n <= 50, "search limit capped at 50");
console.log(`search check: ${searchCompared} of ${searched} prefixes compared with the local search`);

// RLS + grants: anon and authenticated reach the data ONLY through the RPCs
const denies = async (q) => { try { await db.query(q); return false; } catch (e) { return /permission denied|row-level security/i.test(e.message); } };
for (const role of ["anon", "authenticated"]) {
  await db.exec(`set role ${role}`);
  for (const t of ["rph_events", "rph_results", "rph_matches"]) {
    ok(await denies(`select * from public.${t} limit 1`), `${role} can select ${t}`);
    ok(await denies(`select count(*) from public.${t}`), `${role} can count ${t}`);
  }
  ok(await denies("insert into public.rph_matches values (1,1,1,2,'a')"), `${role} can insert into rph_matches`);
  ok(await denies("delete from public.rph_results"), `${role} can delete from rph_results`);
  ok(await denies("update public.rph_events set name = 'x'"), `${role} can update rph_events`);
  ok((await db.query("select jsonb_array_length(public.player_h2h(7544,35114)) n")).rows[0].n === (await L.h2h(7544, 35114)).length, `${role} h2h`);
  ok(norm((await db.query("select public.player_profile(7544) p")).rows[0].p).summary.events === (await L.profile(7544)).summary.events, `${role} profile`);
  ok((await db.query("select count(*)::int n from public.player_search($1, 5)", [[...sliceHandles.get(7544)][0].slice(0, 3)])).rows[0].n >= 1, `${role} search`);
  await db.exec("reset role");
}
// the functions run as their owner and pin search_path; PUBLIC has no EXECUTE on them
const fn = (await db.query(`select p.proname, p.prosecdef, p.proconfig, has_function_privilege('anon', p.oid, 'execute') anon_x
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in ('player_profile','player_search','player_h2h')`)).rows;
ok(fn.length === 3 && fn.every((f) => f.prosecdef && f.anon_x && (f.proconfig || []).some((c) => /^search_path=.*pg_temp/.test(c))),
  "player_* must be SECURITY DEFINER, executable by anon, search_path pinned: " + JSON.stringify(fn));
// service_role writes (the loader) still work under RLS
await db.exec("set role service_role");
await db.exec("insert into public.rph_events (id,name,start_date,players,tier) values (-1,'t','2026-01-01',1,'major')");
await db.exec("delete from public.rph_events where id = -1");
await db.exec("reset role");
console.log("anon / authenticated: tables denied, RPCs answer; service_role writes");
await db.exec(sql213); // and again with data in it: nothing dropped
ok((await db.query("select count(*)::int n from public.rph_results")).rows[0].n === res.length, "re-applying 213 kept rph_results");
await db.close();
console.log(fails ? `${fails} difference(s)` : "213 on PGlite matches the local implementation");
process.exit(fails ? 1 : 0);
