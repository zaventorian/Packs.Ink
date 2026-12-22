// node scripts/test_live_profiles.mjs
// (a) the privacy filter agrees across live/profile_tier.json, JS, Python and SQL;
// (b) when the local RPH sqlite exists: profile()/search() sanity on its busiest player.
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tierOf, profile, search, h2h, season, dbAvailable, dbPath, circuitPath } from "../live/profiles_local.mjs";
import { existsSync } from "node:fs";
import * as PS2 from "../live/profile_stats.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const RULES = JSON.parse(readFileSync(root + "live/profile_tier.json", "utf8"));
let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.error("FAIL " + m); } };

// ---- (a) filter agreement -------------------------------------------------------------------
const CASES = [
  ["Disney Lorcana Challenge - Chicago", 40, "dlc"], ["DLC Tampa Saturday", 200, "major"], ["DLC Tampa 2026 - Main Event 1", 1516, "dlc"],
  ["兔妞DLC挑戰賽", 40, null], ["DLC Singapore 2025", 409, "dlc"], ["DLC London: Main Event 2", 345, "dlc"], ["DLC London: Challenge Championship Qualifier", 170, "ccq"], ["Disney Lorcana Challenge Championship Qualifier (CCQ) - Infinity Constructed", 216, "ccq"],
  ["DLC Indy - Sun 10am - Promo Quest - Core Constructed", 707, "major"], ["DLC - FRI 7PM - Ink Sprint - Core Constructed", 237, "major"], ["DLC London: Youth Division (Ages 8-12)", 52, null], ["Castle Black TCG x COSWARP - Mini DLC Main Event", 57, null], ["兔妞DLC挑戰賽", 20, null], ["Pre-DLC Qualifier", 31, null], ["Handlcraft Night", 10, null],
  ["CCQ Chicago", 32, "ccq"], ["CCQ Chicago", 31, null], ["Championship Qualifier #3", 50, "ccq"], ["Accqua Cup", 20, null],
  ["Set Championship - Fabled", 30, "setchamp"], ["Set Championship - Fabled", 8, "setchamp"], ["Set Championship - Fabled", 7, null], ["Set Championship - Fabled", 64, "setchamp"], ["Disney Lorcana Set Championship", 32, "setchamp"],
  ["Set Championship Weekly", 20, null], ["CCQ Set Championship", 20, null],
  ["Disney Lorcana TCG Challenge Manila 2026", 360, "dlc"], ["LDXP Tacoma 2025 Lorcana Championship Challenge Qualifier", 102, "ccq"],
  ["Regional Championship Milan", 40, "championship"], ["European Championship", 90, "championship"],
  ["North American Championship", 300, "championship"], ["National Championship", 100, "championship"],
  ["Continental Series", 50, "championship"], ["Latin American Championship", 50, "championship"],
  ["World Championship Celebration: Infinity", 40, null], ["World Championship Celebration: Infinity", 70, "major"], ["Disney Lorcana World Championship", 40, "worlds"],
  ["Worlds Side Event", 80, "major"], ["Worlds Side Event", 40, null], ["Road to DLC Bangkok", 90, "major"], ["DLC Locals Season 3", 70, "major"],
  ["Infinity Worlds Clash", 50, "worlds"], ["Disney Lorcana World Championship Qualifier", 50, "worlds"],
  ["Networlds Meetup", 8, null], ["Friday Locals", 20, null], ["Friday Locals", 80, "major"], ["Friday Lorcana Night", 80, "major"],
  ["Weekly Play Night", 100, "major"], ["Weekly Play Night", 63, null], ["DLC - Weekly Play Di/Do", 30, null],
  ["CCQ Practice Session!", 30, null], ["Worlds Watch Party", 70, "major"],
  ["Super Sealed Open", 63, null], ["Super Sealed Open", 64, "major"], ["", 0, null], [null, 70, "major"],
  ["WORLD CHAMPIONSHIP FINALS", 50, "worlds"],
];
// eLorcana ids win over the name rules (opens run as CCQs); an unknown id changes nothing.
ok(tierOf("Czech Open Prague 2025", 124, 198044) === "ccq" && tierOf("Czech Open Prague 2025", 124, 5) === "major", "id override");
for (const [name, n, want] of CASES) ok(tierOf(name, n) === want, `JS tierOf(${JSON.stringify(name)}, ${n}) = ${tierOf(name, n)}, want ${want}`);

// Python: the loader's own tier_of.
const py = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("loader", sys.argv[1]); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
print(json.dumps([m.tier_of(n, p) for n, p in json.load(sys.stdin)]))`;
const pyRun = spawnSync("python", ["-I", "-c", py, root + "scripts/load_rph_profiles.py"],
  { input: JSON.stringify(CASES.map((c) => [c[0], c[1]])), encoding: "utf8" });
if (pyRun.status !== 0) console.log("NOTE: python unavailable or failed; skipping Python check\n" + (pyRun.stderr || "").slice(0, 300));
else {
  const got = JSON.parse(pyRun.stdout.trim().split("\n").pop());
  CASES.forEach(([name, n, want], i) => ok(got[i] === want, `Python tier_of(${JSON.stringify(name)}, ${n}) = ${got[i]}, want ${want}`));
}

// SQL: the rph_event_tier() body must carry the JSON's patterns, threshold and order verbatim.
const sql = readFileSync(root + "supabase/213_rph_profiles.sql", "utf8");
const body = sql.slice(sql.indexOf("function public.rph_event_tier"), sql.indexOf("function public.player_profile"));
const lit = [...body.matchAll(/p_name ~\* '([^']*)' then (?:null|case when coalesce\(p_players, 0\) >= (\d+) then '(\w+)' end)/g)]
  .map((m) => [m[1], m[3] ?? null, m[2] ? Number(m[2]) : null]);
const wantLit = [[RULES.exclude, null, null], ...RULES.tiers.map((t) => [t.pattern, t.tier, t.min ?? RULES.min_players_named])];
ok(JSON.stringify(lit) === JSON.stringify(wantLit), "SQL rph_event_tier() patterns/order differ from live/profile_tier.json:\n" + JSON.stringify(lit));
for (const [id, tier] of Object.entries(RULES.ids)) ok(body.includes(`when ${id} then '${tier}'`), `SQL rph_event_tier() lacks id ${id}`);
ok(sql.includes("'" + [...new Set([...RULES.tiers.map(t => t.tier), RULES.fallback_tier])].sort().join("','") + "'") || RULES.tiers.every(t => new RegExp(`check \\(tier in \\([^)]*'${t.tier}'`).test(sql)), "rph_events CHECK lacks a tier");
ok(new RegExp(`>= ${RULES.min_players} then '${RULES.fallback_tier}'`).test(body), "SQL min_players / fallback tier differ from JSON");
ok(!/\\b|\(\?[=!<]/.test(JSON.stringify(RULES.tiers) + RULES.exclude), "patterns must not use \\b or lookarounds (not portable)");
console.log("filter agreement: " + CASES.length + " cases, JS" + (pyRun.status === 0 ? " + Python" : "") + " + SQL literals");

// SQL shapes the page reads: rph_matches, player_h2h, rivals in player_profile.
ok(/create table if not exists public\.rph_matches/.test(sql), "rph_matches table");
// Privacy: the person-level tables are NEVER readable by anon/authenticated (PostgREST would serve every
// uid<->handle<->result row); reads go through SECURITY DEFINER functions with a pinned search_path.
for (const t of ["rph_events", "rph_results", "rph_matches"]) {
  ok(new RegExp(`alter table public\\.${t}\\s+enable row level security`).test(sql), `${t} RLS`);
  ok(!new RegExp(`create policy \\w+ on public\\.${t}\\s+for select to (anon|authenticated)`).test(sql), `${t} has a public read policy`);
}
ok(!/grant\s+(select|all)[^;]*public\.rph_(events|results|matches)[^;]*\bto\b[^;]*\b(anon|authenticated)\b/i.test(sql), "213 grants table access to anon/authenticated");
ok(/revoke all on public\.rph_events, public\.rph_results, public\.rph_matches from public, anon, authenticated/.test(sql), "213 does not revoke table access");
for (const f of ["player_profile", "player_search", "player_h2h"]) {
  const m = sql.match(new RegExp(`function public\\.${f}\\([^)]*\\)[\\s\\S]*?\\$\\$;`));
  ok(m && /security definer/.test(m[0]) && !/security invoker/.test(m[0]) && /set search_path = public, pg_temp/.test(m[0]), `${f} must be security definer with a pinned search_path`);
}
ok(/function public\.player_h2h\(p_a bigint, p_b bigint\)/.test(sql) && /grant execute on function public\.player_h2h\(bigint, bigint\) to anon, authenticated/.test(sql), "player_h2h function / grant");
ok(/grant execute on function public\.player_search\(text, int\)\s+to anon, authenticated/.test(sql) && /grant execute on function public\.player_profile\(bigint\)\s+to anon, authenticated/.test(sql), "player_search / player_profile grants");
ok(/'rivals', coalesce/.test(sql) && /having count\(\*\) >= 2/.test(sql) && /limit 8/.test(sql), "player_profile rivals");

// ---- profile stats (live/profile_stats.mjs) ----------------------------------------------------
{
  const PS = await import("../live/profile_stats.mjs");
  const E = (id, date, tier, players, place, w, l, d = 0) => ({ id, date, name: "E" + id, city: "C" + (id % 2), state: "IL", country: id === 6 ? "CA" : "US", players, tier, w, l, d, place });
  const evs = [ // newest first
    E(6, "2026-12-01", "setchamp", 40, 1, 5, 0),
    E(5, "2026-11-01", "dlc", 1000, 8, 10, 2, 1),
    E(4, "2026-10-01", "ccq", 100, 20, 5, 2),
    E(3, "2026-07-01", "ccq", 100, 50, 3, 3),
    E(2, "2026-06-01", "dlc", 1000, null, 1, 3),
    E(1, "2026-05-01", "major", 64, 64, 0, 5),
  ];
  evs[1].pair = "amber-emerald"; evs[2].pair = "amber-emerald"; evs[3].pair = "ruby-sapphire";
  const S = PS.profileStats(evs);
  ok(S.circuit.events === 4 && S.other.events === 2, "circuit/other split");
  const ae = S.circuit.decks[0];
  ok(S.circuit.decksKnown === 3 && S.circuit.decks.length === 2 && ae.pair === "amber-emerald" && ae.events === 2 && ae.w === 15 && ae.l === 4 && ae.d === 1 && ae.top8 === 1 && ae.best.id === 5 && ae.last === "2026-11-01",
    "decks played: " + JSON.stringify(S.circuit.decks.map(k => [k.pair, k.events, k.w, k.l, k.d, k.top8])));
  ok(S.elo === null, "no elo -> null");
  const R = PS.eloStats([{ id: 2, date: "2026-02-01", elo_before: 1550, elo_after: 1520 }, { id: 1, date: "2026-01-01", elo_before: 1500, elo_after: 1550 }, { id: 3, date: "2026-03-01" }]);
  ok(R && R.current === 1520 && R.change === -30 && R.peak === 1550 && R.peakAt.id === 1 && R.start === 1500 && R.rated === 2 && R.series[0].id === 1, "eloStats: " + JSON.stringify(R && { c: R.current, ch: R.change, p: R.peak }));
  ok(S.circuit.w === 19 && S.circuit.l === 10 && S.circuit.d === 1 && Math.abs(S.circuit.winPct - 19 / 30) < 1e-9, "circuit record");
  ok(S.circuit.top8 === 1 && S.circuit.top8Rate === 1 / 3 && S.circuit.wins === 0, "top 8s count placed events only");
  ok(Math.abs(S.circuit.avgFinish - (0.008 + 0.2 + 0.5) / 3) < 1e-9, "average finish share: " + S.circuit.avgFinish);
  ok(S.circuit.best.id === 5 && S.other.best.id === 6, "best = smallest place / players");
  ok(S.circuit.tiers.map(t => t.tier).join() === "dlc,ccq", "tiers in order");
  ok(S.trophies.map(e => e.id).join() === "6,5", "trophy case: wins anywhere + circuit top 8s");
  const nf = PS.profileStats([{ ...E(1325863, "2026-12-19", "dlc", 428, 1, 8, 0), pair: "amber-emerald" }, E(1323660, "2026-12-18", "dlc", 1516, 1, 15, 1)]).circuit;
  ok(nf.wins === 1 && nf.tiers[0].wins === 1 && nf.decks[0].wins === 0 && nf.top8 === 2, "1st without a final is a Top 8, not a win");
  ok(S.topQuarterRun === 2, "top-quarter run counts consecutive circuit events: " + S.topQuarterRun);
  ok(S.months.length === 8 && S.months[0].ym === "2026-05" && S.months[7].ym === "2026-12", "months run first to last");
  ok(S.months.map(m => m.events).join() === "1,1,1,0,0,1,1,1", "month counts with gaps: " + S.months.map(m => m.events).join());
  ok(S.form.map(f => f.id).join() === "2,3,4,5", "form oldest to newest, circuit only");
  ok(S.countries[0][0] === "US" && S.countries[0][1] === 5, "countries");
  const other = [E(5, "2026-11-01", "dlc", 1000, 3, 11, 1), E(3, "2026-07-01", "ccq", 100, 60, 2, 4), E(9, "2026-01-01", "dlc", 500, 1, 9, 0)];
  const sh = PS.sharedEvents(evs, other);
  ok(sh.rows.length === 2 && sh.aAhead === 1 && sh.bAhead === 1, "shared events and who finished ahead");
  ok(PS.finishShare({ place: 1, players: 100 }) === 0.01 && PS.finishShare({ place: null, players: 9 }) === null, "finish share");
}

// ---- Season hub: windows, dates, the 215 SQL shape ------------------------------------------
{
  const PS = await import("../live/profile_stats.mjs");
  ok(JSON.stringify(PS.seasonWindow("12m", "2026-12-21")) === '{"s":"12m","from":"2025-12-21","to":"2026-12-21"}', "12m window");
  ok(PS.seasonWindow("junk", "2026-12-21").s === "12m" && PS.seasonWindow(undefined, "2026-12-21").s === "12m", "bad s -> 12m");
  ok(JSON.stringify(PS.seasonWindow("2025", "2026-12-21")) === '{"s":"2025","from":"2025-01-01","to":"2025-12-31"}', "past year window");
  ok(PS.seasonWindow("2026", "2026-12-21").to === "2026-12-21" && PS.seasonWindow("2027", "2026-12-21").s === "12m" && PS.seasonWindow("2022", "2026-12-21").s === "12m", "this year ends today; out-of-range years -> 12m");
  ok(PS.seasonWindow("all", "2026-12-21").from === "2023-01-01", "all window");
  const now = Date.parse("2026-12-21T12:00:00Z");
  ok(PS.seasonDates("2025-12-21", "2026-12-21", now) !== null && PS.seasonDates("2023-01-01", "2026-12-22", now) !== null, "valid season dates");
  for (const [a, b] of [["2025-12-21", null], ["x", "2026-12-21"], ["2026-02-31", "2026-12-21"], ["2026-12-21", "2025-12-21"], ["2022-12-31", "2026-01-01"], ["2026-01-01", "2026-12-23"], ["2023-01-01", "2029-01-01"], ["2025-1-1", "2026-12-21"]])
    ok(PS.seasonDates(a, b, now) === null, `season dates ${a}..${b} must be refused`);
  const s215 = readFileSync(root + "supabase/215_rph_season.sql", "utf8");
  ok(/function public\.circuit_season\(p_from date, p_to date\)/.test(s215) && /security definer/.test(s215) && /set search_path = public, pg_temp/.test(s215)
    && /revoke all on function public\.circuit_season\(date, date\) from public/.test(s215)
    && /grant execute on function public\.circuit_season\(date, date\) to anon, authenticated/.test(s215), "215 function / definer / search_path / grants");
  ok(s215.includes("e.tier in ('worlds', 'championship', 'dlc', 'ccq')") && /having count\(\*\) >= 2/.test(s215) && /limit 200/.test(s215) && /limit 100/.test(s215), "215 circuit tiers / >= 2 events / caps");
}

// ---- (b) real data --------------------------------------------------------------------------
if (!dbAvailable()) {
  console.log("NOTE: RPH sqlite not found at " + dbPath() + "; skipping the real-data checks (b)");
} else {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(dbPath(), { readOnly: true });
  // a non-competitive event id: any fetched event the filter rejects, with registrations
  const bad = db.prepare("select id,name,starting from events where fetch_status='ok' and name like '%Weekly%' and starting>0 limit 1").get()
    || db.prepare("select id,name,starting from events where fetch_status='ok' and starting between 1 and 10 limit 1").get();
  ok(bad && tierOf(bad.name, bad.starting) === null, "picked a non-competitive event the filter accepts");
  // busiest player = most competitive events; find via a broad scan of the rule's own events
  const t0 = Date.now();
  const top = await (async () => {
    const counts = new Map();
    const cutoff = new Date(Date.now() + 864e5).toISOString().slice(0, 10); // same bound as profiles_local
    const evs = db.prepare("select id,name,starting,n_regs from events where fetch_status='ok' and coalesce(is_test,0)=0 and store_id is not 2 and start is not null and start < ?").all(cutoff)
      .filter((e) => !RULES.test_names.includes(e.name) && tierOf(e.name, e.starting || e.n_regs || 0, e.id));
    const q = db.prepare("select user_id,w,l,d,place from registrations where event_id=? and user_id is not null");
    for (const e of evs) {
      const rs = q.all(e.id);
      if (!rs.some((r) => (r.w || 0) + (r.l || 0) + (r.d || 0) > 0 || r.place)) continue; // nobody played: not on profiles
      for (const r of rs) counts.set(r.user_id, (counts.get(r.user_id) || 0) + 1);
    }
    return [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
  })();
  const [uid, n] = top;
  const p = await profile(uid);
  ok(p && p.player.uid === uid, "profile(uid) missing");
  const keys = (o) => Object.keys(o).join(",");
  ok(keys(p) === "player,summary,events,rivals", "top-level keys: " + keys(p));
  // Rivals and head-to-head (when the circuit crawl exists): mirror-consistent, records add up.
  // A circuit regular too (the busiest player can be all Set Championships, with no matches).
  const reg = await profile(7544);
  const circuitCrawl = existsSync(circuitPath());
  ok(!circuitCrawl || (reg && reg.rivals.length > 0), "circuit regular 7544 has no rivals");
  // eLorcana Elo (when linked): before/after both or neither; the stats' latest is the newest rated event.
  ok(reg.events.every((e) => (e.elo_before == null) === (e.elo_after == null)), "elo before/after half set");
  const el = PS2.eloStats(reg.events);
  const newestRated = reg.events.find((e) => e.elo_after != null);
  ok(!newestRated || (el && el.current === newestRated.elo_after && el.series.length === reg.events.filter((e) => e.elo_after != null).length), "eloStats latest / series");
  for (const [pp, me] of [[p, uid], ...(reg ? [[reg, 7544]] : [])]) for (const r of pp.rivals) {
    const uid = me;
    ok(keys(r) === "uid,handle,n,w,l,d,last_met" && r.n >= 2 && r.w + r.l + r.d === r.n && r.uid !== uid, "rival row: " + JSON.stringify(r));
    const ab = await h2h(uid, r.uid), ba = await h2h(r.uid, uid);
    ok(ab.length === r.n && ba.length === r.n, `h2h count ${ab.length}/${ba.length} != rival n ${r.n}`);
    const flip = { w: "l", l: "w", d: "d", x: "x" };
    ok(ab.every((m, i) => flip[m.res] === ba[i].res && m.a_pair === ba[i].b_pair && m.event_id === ba[i].event_id), "h2h is not mirror-consistent");
    ok(ab.every((m, i) => i === 0 || ab[i - 1].date >= m.date), "h2h not newest first");
  }
  ok(p.rivals.every((r, i) => i === 0 || p.rivals[i - 1].n >= r.n), "rivals not by meetings");
  ok((await h2h(uid, uid)).length === 0, "h2h with oneself");
  ok(keys(p.player) === "uid,handle,handles", "player keys: " + keys(p.player));
  ok(keys(p.summary) === "events,w,l,d,win_pct,top8,top32,best,first_seen,last_seen,countries", "summary keys: " + keys(p.summary));
  ok(keys(p.events[0]) === "id,date,name,store,city,state,country,players,tier,w,l,d,place,pair,elo_before,elo_after", "event keys: " + keys(p.events[0]));
  ok(p.events.every((e) => e.pair === null || /^[a-z]+-[a-z]+$/.test(e.pair)), "pair shape");
  ok(p.summary.events === n && p.events.length === n, `events count ${p.summary.events}/${p.events.length} != ${n}`);
  const sum = (k) => p.events.reduce((a, e) => a + e[k], 0);
  ok(sum("w") === p.summary.w && sum("l") === p.summary.l && sum("d") === p.summary.d, "w/l/d sums do not match events");
  ok(p.events.every((e, i) => i === 0 || p.events[i - 1].date >= e.date), "events not newest first");
  ok(p.events.every((e) => ["worlds", "championship", "dlc", "ccq", "setchamp", "major"].includes(e.tier)), "bad tier");
  ok(!p.events.some((e) => e.id === bad.id), "non-competitive event leaked into a profile");
  // Shells nobody played (Worlds' deck-submission event) and upcoming events stay off profiles.
  const shell = await profile(6809);
  ok(shell && !shell.events.some((e) => e.id === 1294133) && shell.events.some((e) => e.id === 1294131), "Worlds deck-submission shell on a profile");
  ok(shell.events.every((e) => e.date <= new Date().toISOString().slice(0, 10)), "an upcoming event on a profile");
  // a registrant of the non-competitive event (likely with a profile of their own) must not see that event
  for (const r of db.prepare("select user_id from registrations where event_id=? and user_id is not null limit 5").all(bad.id)) {
    const q = await profile(r.user_id);
    ok(!q || !q.events.some((e) => e.id === bad.id), "non-competitive event id " + bad.id + " appears in a registrant's profile");
  }
  ok(p.player.handle === p.player.handles[0].handle, "handle != most recent handle");
  ok(p.summary.top8 <= p.summary.top32 && p.summary.top32 <= p.summary.events, "top8/top32 inconsistent");
  ok(!JSON.stringify(p).includes("account_name"), "account_name leaked");
  ok(await profile(-5) === null && await profile("abc") === null, "bad uid should be null");
  const prefix = p.player.handle.slice(0, Math.min(3, [...p.player.handle].length));
  if ([...prefix].length >= 2) {
    const r = await search(prefix, 50);
    ok(r.some((x) => x.uid === uid), "search(prefix) did not return the uid");
    ok(r.every((x, i) => i === 0 || r[i - 1].events >= x.events), "search not ordered by events desc");
    ok(keys(r[0]) === "uid,handle,events,last_seen", "search keys: " + keys(r[0]));
  }
  ok((await search("a")).length === 0 && (await search("")).length === 0, "search must need >= 2 chars");
  ok((await search("ab", 9999)).length <= 50, "search limit not capped at 50");
  console.log(`real data OK: busiest player has ${n} competitive events (${Date.now() - t0} ms incl. scan)`);
  // Season hub: circuit only, window-filtered, ordered, capped (SQL twin: circuit_season in 215).
  {
    const from = "2025-12-21", to = new Date().toISOString().slice(0, 10), CIRC = ["worlds", "championship", "dlc", "ccq"];
    const s = await season(from, to);
    ok(keys(s) === "from,to,leaders,events" && s.from === from && s.to === to, "season keys: " + keys(s));
    ok(s.leaders.length > 0 && s.leaders.length <= 200 && s.events.length > 0 && s.events.length <= 100, `season counts ${s.leaders.length}/${s.events.length}`);
    ok(keys(s.leaders[0]) === "uid,handle,events,w,l,d,win_pct,top8,wins,best,elo" && keys(s.events[0]) === "id,date,name,tier,players,winner", "season row keys");
    ok(s.leaders[0].best === null || keys(s.leaders[0].best) === "place,players,event_id", "best keys");
    ok(s.events.every((e, i) => CIRC.includes(e.tier) && e.date >= from && e.date <= to && (i === 0 || s.events[i - 1].date >= e.date)), "season events: circuit only, in window, newest first");
    ok(s.leaders.every((r, i) => r.events >= 2 && r.top8 <= r.events && r.wins <= r.top8 && (i === 0 || s.leaders[i - 1].top8 > r.top8
      || (s.leaders[i - 1].top8 === r.top8 && (s.leaders[i - 1].wins > r.wins || (s.leaders[i - 1].wins === r.wins && (s.leaders[i - 1].win_pct ?? -1) >= (r.win_pct ?? -1)))))), "leaders: 2+ events, ordered top8, wins, win %");
    // Recount the top leader from their profile: same window, circuit only.
    const L = s.leaders[0], pr = await profile(L.uid);
    const mine = pr.events.filter((e) => CIRC.includes(e.tier) && e.date >= from && e.date <= to);
    ok(mine.length === L.events && mine.reduce((a, e) => a + e.w, 0) === L.w && mine.filter((e) => e.place >= 1 && e.place <= 8).length === L.top8
      && mine.filter((e) => e.place === 1).length === L.wins, "top leader recount vs profile()");
    const rated = mine.find((e) => e.elo_after != null);
    ok(L.elo === (rated ? rated.elo_after : null), "leader elo = latest elo_after in window");
    ok(s.events.every((e) => !e.winner || typeof e.winner.uid === "number"), "winner shape");
    const w = s.events.find((e) => e.winner), wp = w && await profile(w.winner.uid);
    ok(!w || wp.events.some((e) => e.id === w.id && e.place === 1), "winner really placed 1st");
    const narrow = await season("2026-12-01", "2026-12-01");
    ok(narrow.events.every((e) => e.date === "2026-12-01") && narrow.leaders.every((r) => r.events >= 2), "one-day window");
    const none = await season("2023-01-01", "2023-01-02");
    ok(none.leaders.length === 0 && none.events.length === 0, "empty window");
    ok(!JSON.stringify(s).includes("account_name"), "account_name in season");
    console.log(`season OK: ${s.leaders.length} leaders, ${s.events.length} events (${from}..${to})`);
  }
}

if (fails) { console.error(`${fails} failure(s)`); process.exit(1); }
console.log("ok");
