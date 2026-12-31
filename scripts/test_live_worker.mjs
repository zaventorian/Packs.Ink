// worker/live_api.mjs under Node: the edge cache, refusals, the profiles switch.
// No network: fetch is stubbed. `--live` also runs one real Play Hub request through it.
//
//   node scripts/test_live_worker.mjs [--live]
import { liveApi } from "../worker/live_api.mjs";
import { lastPairs } from "../live/rph.mjs";

let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.error("FAIL " + m); } };

// caches.default stand-in (Workers Cache API subset).
const store = new Map();
const at = u => { const x = new URL(u); if (x.pathname.startsWith("/live-api/")) { if (x.searchParams.get("names") !== "2") throw new Error("unversioned key " + u); x.searchParams.delete("names"); } return x.toString(); };
globalThis.caches = { default: {
  async match(req) { const r = store.get(at(req.url)); return r ? r.clone() : undefined; },
  async put(req, res) { store.set(at(req.url), res); },
} };
const pending = [];
const ctx = { waitUntil: p => pending.push(p) };
const realFetch = globalThis.fetch;
let calls = [];
const stub = handler => { globalThis.fetch = async (u, init) => { calls.push(String(u)); return handler(String(u), init); }; };
const json = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const get = async (path, env = {}, sbRpc = async () => { throw new Error("no sb"); }) => {
  const res = await liveApi(new Request("https://packs.ink" + path), env, ctx, { sbRpc });
  await Promise.all(pending.splice(0));
  return res;
};

// Refusals never reach the network.
stub(() => { throw new Error("network touched"); });
for (const p of ["/live-api/", "/live-api/event/abc", "/live-api/rph/events", "/live-api/event/1/../../x", "/live-api/standings/123",
  "/live-api/search?q=a", "/live-api/decks/not-a-uuid"]) {
  const r = await get(p);
  ok(r.status === 404, `${p} -> 404, got ${r.status}`);
}
ok(calls.length === 0, "refusals made no fetch");

// Paper meta reads Supabase through sbGet (not the Play Hub), one canonical cache key per
// format + date, and refuses dates outside the window that can matter.
{
  const seen = [];
  const sbGet = async path => { seen.push(path); return [
    { tournament_id: "t", event_date: "2026-12-01", num_players: 100, place_rank: 1, deck_inks: ["Amber", "Emerald"] },
    { tournament_id: "t", event_date: "2026-12-01", num_players: 100, place_rank: 2, deck_inks: ["Ruby", "Steel"] }]; };
  stub(() => { throw new Error("network touched"); });
  const ask = q => liveApi(new Request("https://packs.ink/live-api/paper" + q), {}, ctx, { sbRpc: async () => { throw new Error("no rpc"); }, sbGet });
  const r1 = await ask("?f=core&before=2026-12-18&junk=1"); await Promise.all(pending.splice(0));
  const b1 = await r1.json();
  ok(r1.status === 200 && b1.top8 === 2 && b1.pairs[0].key === "amber-emerald", "paper route answers from sbGet");
  ok(seen.length === 1 && /tournament_format=eq\.core/.test(seen[0]) && /event_date=lt\.2026-12-18/.test(seen[0]), "paper query shape: " + seen[0]);
  const r2 = await ask("?before=2026-12-18&f=CORE&other=2"); await Promise.all(pending.splice(0));
  ok(r2.status === 200 && seen.length === 1, "paper: a junk query param or case is the same cache entry");
  for (const q of ["?f=core&before=2019-01-01", "?f=core&before=2099-01-01", "?f=sealed&before=2026-12-18"]) {
    const r = await ask(q); ok(r.status === 404, `paper refuses ${q}: ${r.status}`);
  }
  ok(calls.length === 0, "paper never touched the Play Hub");
}

// Head-to-head rides the profiles switch and the player_h2h RPC.
{
  stub(() => { throw new Error("network touched"); });
  ok((await get("/live-api/h2h/1/2")).status === 501, "h2h off by default");
  const seen = [];
  const rpc = async (fn, args) => { seen.push([fn, args]); return [{ event_id: 9, res: "w" }]; };
  const r = await get("/live-api/h2h/11/22?x=1", { LIVE_PROFILES: "1" }, rpc);
  const b = await r.json();
  ok(r.status === 200 && b.a === 11 && b.b === 22 && b.meetings.length === 1, "h2h answers: " + JSON.stringify(b));
  ok(seen.length === 1 && seen[0][0] === "player_h2h" && seen[0][1].p_a === 11 && seen[0][1].p_b === 22, "h2h RPC args");
  ok((await get("/live-api/h2h/5/5", { LIVE_PROFILES: "1" }, rpc)).status === 404, "h2h with oneself is 404");
  ok((await get("/live-api/h2h/5/x", { LIVE_PROFILES: "1" }, rpc)).status === 404, "h2h junk id is 404");
  ok(calls.length === 0, "h2h never touched the Play Hub");
  const o = await get("/live-api/opponents/11", { LIVE_PROFILES: "1" }, async (fn, a) => (fn === "player_opponents" && a.p_uid === 11 ? [[22, "Ann", [[9, 3, "w", null]]]] : null));
  ok(o.status === 200 && (await o.json()).opponents[0][1] === "Ann", "opponents answer");
  ok((await get("/live-api/opponents/12")).status === 501 && (await get("/live-api/opponents/11x", { LIVE_PROFILES: "1" }, rpc)).status === 404, "opponents: off by default, junk id is 404");
  const f = await get("/live-api/final/267998", { LIVE_PROFILES: "1" }, async (fn, a) => (fn === "event_final" && a.p_event_id === 267998 ? { source: "eLorcana", cut: 64, places: [[1, 1, 11, 2, 0]] } : null));
  ok(f.status === 200 && (await f.json()).final.cut === 64, "final places answer");
  const none = await get("/live-api/final/5", { LIVE_PROFILES: "1" }, async () => null);
  ok(none.status === 200 && (await none.json()).final === null, "an event with none answers null, not an error");
}

// Profiles are off unless LIVE_PROFILES=1.
ok((await get("/live-api/player/123")).status === 501, "profiles off by default");
ok((await get("/live-api/players?q=ab")).status === 501, "player search off by default");
{
  const sb = async (fn, args) => fn === "player_profile" ? (args.p_uid === 7 ? { player: { uid: 7, handle: "x" }, summary: {}, events: [] } : null) : [{ uid: 7, handle: "x", events: 3, last_seen: "2026-12-01" }];
  const r = await get("/live-api/player/7", { LIVE_PROFILES: "1" }, sb);
  ok(r.status === 200 && (await r.json()).player.uid === 7, "profile on");
  ok((await get("/live-api/player/8", { LIVE_PROFILES: "1" }, sb)).status === 404, "unknown profile 404");
  const home = answer => async (fn, a) => fn === "player_home" ? answer() : { player: { uid: a.p_uid, handle: "x" }, events: [] };
  const withHome = await (await get("/live-api/player/17", { LIVE_PROFILES: "1" }, home(() => ({ id: 5, name: "Shop" })))).json();
  ok(withHome.home.id === 5 && withHome.home.name === "Shop", "profile carries the home store");
  const noHome = await get("/live-api/player/18", { LIVE_PROFILES: "1" }, home(() => { throw new Error("no such function"); }));
  ok(noHome.status === 200 && (await noHome.json()).home === null, "no home store answer: the page still loads");
  const signed = answer => async (fn, a) => fn === "player_upcoming" ? answer() : { player: { uid: a.p_uid, handle: "x" }, events: [] };
  const withUp = await (await get("/live-api/player/19", { LIVE_PROFILES: "1" }, signed(() => [{ id: 7, name: "Weekly" }]))).json();
  ok(withUp.upcoming.length === 1 && withUp.upcoming[0].id === 7, "profile carries the events they are signed up for");
  const noUp = await get("/live-api/player/20", { LIVE_PROFILES: "1" }, signed(() => { throw new Error("no such function"); }));
  ok(noUp.status === 200 && (await noUp.json()).upcoming.length === 0, "no sign-ups answer: the page still loads");
  const s = await get("/live-api/players?q=xy", { LIVE_PROFILES: "1" }, sb);
  ok(s.status === 200 && (await s.json()).players.length === 1, "player search on");
}

// An email address someone registered as their name never leaves the site.
{
  const mail = "pat.doe@example.com", P = { LIVE_PROFILES: "1" };
  const rpc = async (fn, a) => fn === "player_profile" ? { player: a.p_uid === 71 ? { uid: 71, handle: mail, handles: [{ handle: mail }, { handle: "Pat" }] } : { uid: 81, handle: mail + " D", handles: [{ handle: mail + " D" }] }, events: [] }
    : fn === "rph_find" ? { players: [{ uid: 7, handle: "Pat", aka: mail }, { uid: 9, handle: "Bo@home" }], events: [] }
    : fn === "player_opponents" ? [[7, mail + " D", []]] : null;
  const p7 = (await (await get("/live-api/player/71", P, rpc)).json()).player, p8 = (await (await get("/live-api/player/81", P, rpc)).json()).player;
  ok(p7.handle === "Pat" && p7.handles.length === 1 && p8.handle === "Player 81" && !p8.handles.length, "profile: another name, else the number");
  const f = await (await get("/live-api/find?q=pat", P, rpc)).json(), g = await (await get("/live-api/find?q=pat.doe%40ex", P, rpc)).json();
  ok(f.players.length === 2 && !f.players[0].aka && f.players[1].handle === "Bo@home" && !g.players.some(x => x.uid === 7), "search: never named or found by it");
  ok((await (await get("/live-api/opponents/5", P, rpc)).json()).opponents[0][1] === "Player D", "every other answer: the address is replaced");
}

// The Season hub: same switch, validated dates, one canonical cache key per window.
{
  stub(() => { throw new Error("network touched"); });
  const a = new Date().toISOString().slice(0, 10), q = `?from=2025-12-21&to=${a}`;
  ok((await get("/live-api/season" + q)).status === 501, "season off by default");
  const seen = [];
  const rpc = async (fn, args) => { seen.push([fn, args]); return { from: args.p_from, to: args.p_to, leaders: [{ uid: 1, handle: "x" }], events: [] }; };
  for (const bad of ["", "?from=2025-12-21", "?from=x&to=" + a, "?from=2026-02-31&to=" + a, `?from=${a}&to=2025-01-01`, "?from=2020-01-01&to=" + a, "?from=2025-12-21&to=2099-01-01"])
    ok((await get("/live-api/season" + bad, { LIVE_PROFILES: "1" }, rpc)).status === 400, "season bad dates 400: " + bad);
  ok(seen.length === 0, "bad dates never reached Supabase");
  const r = await get("/live-api/season" + q, { LIVE_PROFILES: "1" }, rpc);
  const b = await r.json();
  ok(r.status === 200 && b.leaders.length === 1 && seen.length === 1 && seen[0][0] === "circuit_season" && seen[0][1].p_from === "2025-12-21" && seen[0][1].p_to === a, "season RPC args: " + JSON.stringify(seen));
  ok(r.headers.get("Cache-Control") === "no-cache", "season: browsers revalidate");
  ok(/^public, max-age=3600$/.test(store.get(`https://packs.ink/live-api/season?from=2025-12-21&to=${a}`).headers.get("Cache-Control")), "season kept an hour at the edge, canonical key");
  await get(`/live-api/season?junk=1&to=${a}&from=2025-12-21&x=2`, { LIVE_PROFILES: "1" }, rpc);
  ok(seen.length === 1, "junk params share the cache key");
  ok(calls.length === 0, "season never touched the Play Hub");
}

// One DLC season and the search box: same switch, only known seasons, one cache key per query.
{
  stub(() => { throw new Error("network touched"); });
  const on = { LIVE_PROFILES: "1" }, seen = [];
  const rpc = async (fn, args) => { seen.push([fn, args]); return fn === "rph_find" ? { players: [{ uid: 1, handle: "x" }], events: [] } : { season: args.p_season, players: 1, leaders: [], events: [] }; };
  ok((await get("/live-api/standings?season=3")).status === 501 && (await get("/live-api/find?q=ab")).status === 501, "standings and find off by default");
  for (const bad of ["", "?season=0", "?season=99", "?season=x"]) ok((await get("/live-api/standings" + bad, on, rpc)).status === 400, "unknown season 400: " + bad);
  ok((await get("/live-api/find?q=a", on, rpc)).status === 400, "one letter is no search");
  ok(seen.length === 0, "bad asks never reached Supabase");
  const r = await get("/live-api/standings?season=3&junk=1", on, rpc);
  ok(r.status === 200 && (await r.json()).season === 3 && JSON.stringify(seen) === '[["season_standings",{"p_season":3}]]', "standings RPC: " + JSON.stringify(seen));
  await get("/live-api/standings?season=3", on, rpc);
  ok(seen.length === 1, "standings cached under one key");
  const brpc = async (fn, args) => { bseen.push([fn, args]); return { season: 3, fields: {}, rows: [[1, "a", 2, 1, 1, 0, 0, null, null, null]] }; }, bseen = [];
  const b = await get("/live-api/board?season=3&junk=1", on, brpc);
  ok(b.status === 200 && (await b.json()).rows.length === 1 && JSON.stringify(bseen) === '[["season_board",{"p_season":3}]]', "board RPC: " + JSON.stringify(bseen));
  await get("/live-api/board?season=3", on, brpc);
  ok(bseen.length === 1 && (await get("/live-api/board?season=99", on, brpc)).status === 400, "board cached under one key, unknown season 400");
  ok((await get("/live-api/board?season=2", on, async () => { throw new Error("no function"); })).status === 502, "no season_board yet: 502, the page keeps the 300");
  const pseen = [], prpc = async (fn, args) => { pseen.push([fn, args]); return { "amber-steel": [7, 9] }; };
  const lp = await (await get("/live-api/pairs?junk=1", on, prpc)).json();
  await get("/live-api/pairs", on, prpc);
  ok(JSON.stringify(pseen) === '[["player_last_pairs",{}]]' && [...lastPairs(lp)].join() === "7,amber-steel,9,amber-steel", "last pairs: one RPC, one cache key, uid -> pair");
  const fd = await (await get("/live-api/find?q=%20Just%20", on, rpc)).json();
  await get("/live-api/find?q=just", on, rpc);
  ok(fd.players.length === 1 && seen.length === 2 && seen[1][0] === "rph_find" && seen[1][1].p_q === "just", "find RPC, trimmed and lowercased: " + JSON.stringify(seen[1]));
  ok((await get("/live-api/find?q=zz", on, async () => null)).status >= 500, "no answer is an error, not an empty list");
  ok(calls.length === 0, "neither touched the Play Hub");
}
// Qualified players: same switch, no parameters, one cache key; a failed RPC is not cached.
{
  stub(() => { throw new Error("network touched"); });
  ok((await get("/live-api/qualified")).status === 501, "qualified off by default");
  const seen = [];
  ok((await get("/live-api/qualified", { LIVE_PROFILES: "1" }, async () => null)).status === 502, "qualified: RPC missing -> 502");
  const rpc = async (fn, args) => { seen.push([fn, args]); return [
    { id: 1254364, date: "2026-11-13", players: 1633, rows: [{ uid: 5, handle: "A", place: 1 }, { uid: 6, handle: "B", place: 33 }] },
    { id: 1323660, date: "2026-12-18", players: 1516, rows: [{ uid: 9, handle: "C", place: 1 }, { uid: 5, handle: "A", place: 25 }] }]; };
  const r = await get("/live-api/qualified?junk=1", { LIVE_PROFILES: "1" }, rpc), b = await r.json();
  ok(r.status === 200 && seen[0][0] === "circuit_invites" && seen[0][1].p_events.some(e => e[0] === 1254364 && e[1] === 32 && e[2] === true), "qualified RPC args");
  const A = b.players.find(p => p.uid === 5);
  ok(A.invites.map(i => i.region).sort().join() === "eu,na,worlds", "a DLC winner is in for Worlds and the region; a second region adds: " + JSON.stringify(A));
  ok(b.players.some(p => p.uid === null && p.handle === "Douham") && b.events.find(e => e.name === "DLC Nanjing").partial, "tracker-only winners stay name-only, marked partial");
  ok(b.events.find(e => e.id === 943174).invites === 0, "an event with no results and no tracker winner shows none");
  ok(seen[0][1].p_events.find(e => e[0] === 921312)[1] === 2 && seen[0][1].p_events.find(e => e[0] === 1007231)[1] === 2, "both finalists where the CCQ invited both");
  await get("/live-api/qualified?junk=2", { LIVE_PROFILES: "1" }, rpc);
  ok(seen.length === 1 && calls.length === 0, "junk params share the cache key, Play Hub untouched");
}

// An event: fetched once, then served from the edge cache.
calls = [];
stub(u => {
  if (u.endsWith("/events/4242/")) return json({ id: 4242, name: "Test", tournament_phases: [], settings: {} });
  if (u.includes("/events/4242/registrations/")) return json({ count: 1, results: [{ user: { id: 1, best_identifier: "acct" }, best_identifier: "Handle", registration_status: "COMPLETE" }] });
  return json({}, 404);
});
const a = await get("/live-api/event/4242");
const body = await a.json();
ok(a.status === 200 && body.event.name === "Test" && body.regs[0][1] === "Handle", "event served");
ok(!JSON.stringify(body).includes("acct"), "account name never leaves");
ok(a.headers.get("Cache-Control") === "no-cache", "browsers always revalidate");
ok(/^public, max-age=30$/.test(store.get("https://packs.ink/live-api/event/4242").headers.get("Cache-Control")), "running event kept 30 s at the edge (plain max-age)");
const n = calls.length;
const b = await get("/live-api/event/4242");
ok(b.status === 200 && calls.length === n, "second request is an edge-cache hit");

// Junk query strings share the canonical entry: no way to bust the cache from outside.
for (const junk of ["?x=1", "?x=2&y=3", "?r=" + Math.random()]) {
  const before = calls.length;
  const r = await get("/live-api/event/4242" + junk);
  ok(r.status === 200 && calls.length === before, `cache-busting query ${junk} is still a hit`);
}
{
  stub(u => json({ count: 0, results: [] }));
  const c0 = calls.length;
  await get("/live-api/search?q=Pastimes&junk=1");
  const c1 = calls.length;
  await get("/live-api/search?junk=2&q=Pastimes");
  ok(c1 > c0 && calls.length === c1, "search: same q, different junk -> one upstream fetch");
}

// Hub lists: past their TTL the stale copy answers at once and ONE background fetch replaces it.
{
  let gen = 0;
  const nowIso = new Date().toISOString();
  stub(u => u.includes("/events/?") ? json({ count: 1, next: null, results: [{ id: 77, name: "Gen " + (++gen), start_datetime: nowIso,
    timer_end_datetime: nowIso, updated_at: nowIso, display_status: "inProgress", starting_player_count: 40, store: { id: 1, name: "S" } }] }) : json({}, 404));
  const first = await (await get("/live-api/now")).json();
  ok(first.events[0].name === "Gen 1", "now: first fetch");
  const k = "https://packs.ink/live-api/now";
  // age it past its TTL
  const old = store.get(k); const aged = new Response(old.clone().body, old); aged.headers.set("X-Live-Fresh-Until", "1"); store.set(k, aged);
  const c0 = calls.length;
  const res = await liveApi(new Request("https://packs.ink/live-api/now"), {}, ctx, { sbRpc: null });
  ok((await res.json()).events[0].name === "Gen 1", "stale list answered from the edge");
  const burst = await liveApi(new Request("https://packs.ink/live-api/now"), {}, ctx, { sbRpc: null });
  ok((await burst.json()).events[0].name === "Gen 1", "a second visitor during the refresh gets the copy too");
  await Promise.all(pending.splice(0));
  const refresh = calls.slice(c0).map(String);
  ok(refresh.filter(u => u.includes("/events/?")).length === 1 && refresh.filter(u => u.endsWith("/events/77/")).length === 1 && refresh.length === 2, `one background refresh for the burst (the list, then its one event), got ${refresh.join(" ")}`);
  ok((await (await get("/live-api/now")).json()).events[0].name === "Gen 2", "the refresh replaced the copy");
  ok(/max-age=3600/.test(store.get(k).headers.get("Cache-Control")), "list kept an hour for stale serving");
  // event data never served stale
  stub(u => u.endsWith("/events/4243/") ? json({ id: 4243, name: "E" + (++gen), tournament_phases: [], settings: {} }) : json({ count: 0, results: [] }));
  await get("/live-api/event/4243");
  const ek = "https://packs.ink/live-api/event/4243";
  const eo = store.get(ek); const ea = new Response(eo.clone().body, eo); ea.headers.set("X-Live-Fresh-Until", "1"); store.set(ek, ea);
  // (a real expired entry is gone from caches.default; the fresh stamp is not what expires it)
  ok(!/max-age=3600/.test(eo.headers.get("Cache-Control")), "event data is not kept for stale serving");
}

// A round whose second page fails is an error, never a short "complete" round cached for an hour.
{
  stub(u => {
    if (u.includes("/tournament-rounds/555/matches/paginated/")) {
      if (u.includes("page=2")) return json({}, 500);
      return json({ count: 150, results: Array.from({ length: 100 }, (_, k) => ({ id: k, table_number: k + 1, match_is_bye: false, players: [], winning_player: 1 })) });
    }
    return json({}, 404);
  });
  const r = await get("/live-api/round/555");
  ok(r.status === 502, `partial round -> 502, got ${r.status}`);
  ok(!store.has("https://packs.ink/live-api/round/555"), "partial round not cached");
}

// Career Elo around an event: ours, behind the profiles switch, one canonical key.
{
  const calls = [], rpc = async (fn, a) => { calls.push([fn, a]); return [[7, 1500, 1517.4]]; };
  const ask = (path, on, f = rpc) => liveApi(new Request("https://packs.ink" + path), { LIVE_PROFILES: on }, { waitUntil() {} }, { sbRpc: f, sbGet: async () => [] });
  const a = await ask("/live-api/elo/4242?junk=1", "1"), b = await a.json();
  ok(a.status === 200 && b.rows[0][2] === 1517.4 && calls[0][0] === "event_elo" && calls[0][1].p_event === 4242, `elo route: ${a.status} ${JSON.stringify(b)}`);
  ok((await ask("/live-api/elo/4243", "0")).status === 501, "elo route is off with the profiles switch");
  ok((await ask("/live-api/elo/4244", "1", async () => { throw new Error("no such function"); })).status === 502, "elo route before migration 230: 502");
  ok((await ask("/live-api/elo/abc", "1")).status !== 200, "elo route takes an event id only");
}

// RPH down: 502, not cached.
stub(() => json({}, 500));
const c = await get("/live-api/round/999");
ok(c.status === 502, `RPH 5xx -> 502, got ${c.status}`);
ok(!store.has("https://packs.ink/live-api/round/999"), "an error is not cached");

if (process.argv.includes("--live")) {
  globalThis.fetch = realFetch;
  const r = await get("/live-api/event/1325866");
  const d = await r.json();
  ok(r.status === 200 && d.regs.length > 100, `live: CCQ event (${d.regs && d.regs.length} regs)`);
  console.log(`live: ${d.event && d.event.name}, ${d.regs && d.regs.length} players, cache ${r.headers.get("Cache-Control")}`);
}

if (fails) { console.error(`${fails} failure(s)`); process.exit(1); }
console.log("live worker: all checks passed");
