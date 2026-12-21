// worker/live_api.mjs under Node: the edge cache, refusals, the profiles switch.
// No network: fetch is stubbed. `--live` also runs one real Play Hub request through it.
//
//   node scripts/test_live_worker.mjs [--live]
import { liveApi } from "../worker/live_api.mjs";

let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.error("FAIL " + m); } };

// caches.default stand-in (Workers Cache API subset).
const store = new Map();
globalThis.caches = { default: {
  async match(req) { const r = store.get(req.url); return r ? r.clone() : undefined; },
  async put(req, res) { store.set(req.url, res); },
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

// Profiles are off unless LIVE_PROFILES=1.
ok((await get("/live-api/player/123")).status === 501, "profiles off by default");
ok((await get("/live-api/players?q=ab")).status === 501, "player search off by default");
{
  const sb = async (fn, args) => fn === "player_profile" ? (args.p_uid === 7 ? { player: { uid: 7, handle: "x" }, summary: {}, events: [] } : null) : [{ uid: 7, handle: "x", events: 3, last_seen: "2026-12-01" }];
  const r = await get("/live-api/player/7", { LIVE_PROFILES: "1" }, sb);
  ok(r.status === 200 && (await r.json()).player.uid === 7, "profile on");
  ok((await get("/live-api/player/8", { LIVE_PROFILES: "1" }, sb)).status === 404, "unknown profile 404");
  const s = await get("/live-api/players?q=xy", { LIVE_PROFILES: "1" }, sb);
  ok(s.status === 200 && (await s.json()).players.length === 1, "player search on");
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
ok(/s-maxage=30/.test(a.headers.get("Cache-Control")), "running event cached 30 s at the edge");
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
