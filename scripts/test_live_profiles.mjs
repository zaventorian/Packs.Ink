// node scripts/test_live_profiles.mjs
// (a) the privacy filter agrees across live/profile_tier.json, JS, Python and SQL;
// (b) when the local RPH sqlite exists: profile()/search() sanity on its busiest player.
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tierOf, profile, search, dbAvailable, dbPath } from "../live/profiles_local.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const RULES = JSON.parse(readFileSync(root + "live/profile_tier.json", "utf8"));
let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.error("FAIL " + m); } };

// ---- (a) filter agreement -------------------------------------------------------------------
const CASES = [
  ["Disney Lorcana Challenge - Chicago", 40, "dlc"], ["DLC Tampa Saturday", 200, "dlc"],
  ["兔妞DLC挑戰賽", 40, "dlc"], ["兔妞DLC挑戰賽", 20, null], ["Pre-DLC Qualifier", 31, null], ["Handlcraft Night", 10, null],
  ["CCQ Chicago", 32, "ccq"], ["CCQ Chicago", 31, null], ["Championship Qualifier #3", 50, "ccq"], ["Accqua Cup", 20, null],
  ["Set Championship - Fabled", 30, null], ["Set Championship - Fabled", 64, "major"],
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
const lit = [...body.matchAll(/p_name ~\* '([^']*)'( or [^\n]*)? then (null|'(\w+)')/g)].map((m) => [m[1], m[4] ?? null]);
const wantLit = [[RULES.exclude, null], ...RULES.tiers.map((t) => [t.pattern, t.tier])];
ok(JSON.stringify(lit) === JSON.stringify(wantLit), "SQL rph_event_tier() patterns/order differ from live/profile_tier.json:\n" + JSON.stringify(lit));
ok(body.includes(`< ${RULES.min_players_named} then null`), "SQL min_players_named differs from JSON");
ok(new RegExp(`>= ${RULES.min_players} then '${RULES.fallback_tier}'`).test(body), "SQL min_players / fallback tier differ from JSON");
ok(!/\\b|\(\?[=!<]/.test(JSON.stringify(RULES.tiers) + RULES.exclude), "patterns must not use \\b or lookarounds (not portable)");
console.log("filter agreement: " + CASES.length + " cases, JS" + (pyRun.status === 0 ? " + Python" : "") + " + SQL literals");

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
    const evs = db.prepare("select id,name,starting,n_regs from events where fetch_status='ok' and coalesce(is_test,0)=0 and store_id is not 2 and start is not null").all()
      .filter((e) => !RULES.test_names.includes(e.name) && tierOf(e.name, e.starting || e.n_regs || 0));
    const q = db.prepare("select user_id from registrations where event_id=? and user_id is not null");
    for (const e of evs) for (const r of q.all(e.id)) counts.set(r.user_id, (counts.get(r.user_id) || 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
  })();
  const [uid, n] = top;
  const p = await profile(uid);
  ok(p && p.player.uid === uid, "profile(uid) missing");
  const keys = (o) => Object.keys(o).join(",");
  ok(keys(p) === "player,summary,events", "top-level keys: " + keys(p));
  ok(keys(p.player) === "uid,handle,handles", "player keys: " + keys(p.player));
  ok(keys(p.summary) === "events,w,l,d,win_pct,top8,top32,best,first_seen,last_seen,countries", "summary keys: " + keys(p.summary));
  ok(keys(p.events[0]) === "id,date,name,store,city,state,country,players,tier,w,l,d,place", "event keys: " + keys(p.events[0]));
  ok(p.summary.events === n && p.events.length === n, `events count ${p.summary.events}/${p.events.length} != ${n}`);
  const sum = (k) => p.events.reduce((a, e) => a + e[k], 0);
  ok(sum("w") === p.summary.w && sum("l") === p.summary.l && sum("d") === p.summary.d, "w/l/d sums do not match events");
  ok(p.events.every((e, i) => i === 0 || p.events[i - 1].date >= e.date), "events not newest first");
  ok(p.events.every((e) => ["worlds", "championship", "dlc", "ccq", "major"].includes(e.tier)), "bad tier");
  ok(!p.events.some((e) => e.id === bad.id), "non-competitive event leaked into a profile");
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
}

if (fails) { console.error(`${fails} failure(s)`); process.exit(1); }
console.log("ok");
