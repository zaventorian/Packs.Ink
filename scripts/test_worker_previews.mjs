// test_worker_previews.mjs - deck / tournament / calendar link previews and the
// unknown-path 404, offline. Runs worker/index.js's real fetch handler with a
// stub asset layer, a stub Supabase (global fetch) and a recording stand-in for
// the Workers-only HTMLRewriter, and checks the meta values it would write.

// Records what each selector's handler does to a fake element.
globalThis.HTMLRewriter = class {
  constructor() { this.h = []; }
  on(sel, handler) { this.h.push([sel, handler]); return this; }
  transform(res) {
    const out = {};
    for (const [sel, handler] of this.h) {
      const el = {
        setAttribute: (k, v) => { out[sel] = v; },
        setInnerContent: (v) => { out[sel] = v; },
        append: (v) => { out[sel] = v; },
        remove: () => { out[sel] = "<removed>"; },
      };
      handler.element && handler.element(el);
    }
    const headers = new Headers(res.headers);
    headers.set("x-meta", JSON.stringify(out));
    return new Response("shell", { status: res.status, headers });
  }
};

const mod = await import(new URL("../worker/index.js", import.meta.url).href);
const env = { ASSETS: { fetch: async (req) => new Response("shell", { status: new URL(req.url).pathname === "/" ? 200 : 404, headers: { "Content-Type": "text/html" } }) } };
const BOT = { "User-Agent": "Mozilla/5.0 (compatible; Discordbot/2.0)" };
const DECK = "618bb7a4-8b15-4c7e-a9b3-d7940e13306c", TDECK = "a75a17da-40df-4510-8733-6e09feaab43f";
const TOUR = "de834fa7-4361-4545-bfaa-4df3d16327bd", CAL = "e416a18c-ca6e-4c5b-a10c-d7089c74eaab";

// path+query of every Supabase call -> canned JSON (or a thrower / a hang)
let mode = "ok", calls = [];
const DB = [
  [/^decks\?.*id=eq\.618bb7a4.*visibility=eq\.public/, [{ name: "Amber/Emerald", inks: ["Amber", "Emerald"] }]],
  [/^decks\?.*id=eq\.a75a17da.*visibility=eq\.public/, [{ name: "e1:SECRETBLOB", inks: null }]],
  [/^tournament_results_v\?.*deck_id=eq\.a75a17da/, [{ player_name: "Ed <b>\"x\"", place: null, place_rank: 3, tournament_name: "Worlds 2026", deck_inks: ["Ruby", "Sapphire"] }]],
  [/^tournament_results_v\?.*place_rank=eq\.1/, [{ player_name: "TT_Cav0" }]],
  [/^tournaments\?.*id=eq\.de834fa7/, [{ name: "Disney Lorcana World Championship 2026", event_date: "2026-12-04", format: "infinity", num_players: 38 }]],
  [/^calendar_events\?.*id=eq\.e416a18c.*confirmed=eq\.true/, [{ title: "Disney Lorcana: CCQ Essen 2026", subtitle: "Challenge Championship Qualifier", starts_on: "2026-09-19", location: "White Rabbit · Essen, Germany", image_url: null }]],
  [/^lorcana_events\?.*event_id=eq\.1302930/, [{ name: "Marumen Weekly", store_name: "Marumen", city: "Fairfax", state: "VA", start_datetime: "2026-12-05T18:00:00+00:00", timezone: "America/New_York", gameplay_format: "Core Constructed" }]],
];
DB.push([/^lorcana_events\?.*event_id=eq\.1225619/, [{ name: "Desert Valley Showdown CCQ 2 Day Event", start_datetime: "2026-12-19T17:00:00+00:00", timezone: "America/Phoenix" }]]);
globalThis.fetch = async (u, init) => {
  const s = String(u).replace(/^https:\/\/[^/]+\/rest\/v1\//, "");
  calls.push(s);
  if (mode === "down") throw new Error("down");
  if (mode === "hang") return new Promise(() => {});
  if (s.startsWith("rpc/resolve_deck_short_code")) {
    const code = JSON.parse(init.body).p_code;
    return Response.json(code === "abcdef234567" ? [{ deck_id: DECK, share_token: null }] : []);
  }
  if (s.startsWith("rpc/player_profile")) return Response.json(JSON.parse(init.body).p_uid === 24587 ? { player: { uid: 24587, handle: "Jsho" } } : null);
  for (const [re, rows] of DB) if (re.test(s)) return Response.json(rows);
  return Response.json([]);
};

let fails = 0;
const get = async (url, ua = BOT) => {
  calls = [];
  const r = await mod.default.fetch(new Request(url, { headers: ua }), env, {});
  return { status: r.status, meta: JSON.parse(r.headers.get("x-meta") || "null"), cc: r.headers.get("Cache-Control") };
};
const check = (what, ok, extra) => { if (!ok) { fails++; console.log(`FAIL ${what}`, extra ?? ""); } else console.log(`ok  ${what}`); };
const T = 'meta[property="og:title"]', D = 'meta[property="og:description"]', U = 'meta[property="og:url"]';

mode = "ok";
let r = await get(`https://packs.ink/decks?deck=${DECK}`);
check("public deck: name, inks, url", r.status === 200 && r.meta[T] === "Amber/Emerald | Packs.Ink" && r.meta[U] === `https://packs.ink/decks?deck=${DECK}`, r.meta);
r = await get(`https://packs.ink/?d=abcdef234567`);
check("short code resolves through the RPC to the public deck", r.meta && r.meta[T] === "Amber/Emerald | Packs.Ink", r.meta);
r = await get(`https://packs.ink/?d=zzzzzz234567`);
check("unknown short code: plain shell, no rewrite", r.status === 200 && r.meta === null, r);
r = await get(`https://packs.ink/decks?deck=${TDECK}&token=x`);
check("encrypted deck name is never shown; event context is", r.meta[T] === "Ruby/Sapphire deck | Packs.Ink" && /3rd place at Worlds 2026/.test(r.meta[D]) && !/SECRET|e1:/.test(JSON.stringify(r.meta)), r.meta);
check("raw HTML in a player name goes through as text (escaping is HTMLRewriter's)", /Ed <b>"x"'s deck/.test(r.meta[D]));
r = await get(`https://packs.ink/decks?deck=11111111-1111-1111-1111-111111111111`);
check("private/unlisted/missing deck (no public row): plain shell", r.meta === null && r.status === 200, r);
check("deck query asks for visibility=public itself", calls.every((c) => !c.startsWith("decks?") || c.includes("visibility=eq.public")), calls);
r = await get(`https://packs.ink/decks?deck=not-a-uuid`);
check("malformed deck id never reaches the database", r.meta === null && calls.length === 0, calls);

r = await get(`https://packs.ink/decks?tourney=${TOUR}`);
check("tournament: name, format, date, players, winner", r.meta[T].startsWith("Disney Lorcana World Championship 2026") && /Infinity · Dec 4, 2026 · 38 players\. Winner: TT_Cav0\./.test(r.meta[D]), r.meta);
r = await get(`https://packs.ink/calendar?ce=${CAL}`);
check("calendar event (uuid): title, date, location", /CCQ Essen 2026/.test(r.meta[T]) && /Sep 19, 2026 · White Rabbit/.test(r.meta[D]), r.meta);
r = await get(`https://packs.ink/calendar?ce=ev:1302930`);
check("calendar event (ev:n): date in its own timezone, store, city", /Marumen Weekly/.test(r.meta[T]) && /Dec 5, 2026 · Marumen · Fairfax, VA/.test(r.meta[D]), r.meta);
r = await get(`https://packs.ink/calendar?ce=set:Fabled:release`);
check("computed set/product ids: plain shell", r.meta === null && r.status === 200);

for (const [what, url] of [["deck", `https://packs.ink/decks?deck=${DECK}`], ["tournament", `https://packs.ink/decks?tourney=${TOUR}`], ["calendar", `https://packs.ink/calendar?ce=${CAL}`]]) {
  r = await get(url, { "User-Agent": "Mozilla/5.0 Chrome" });
  check(`${what}: a person gets the plain shell, no database call`, r.meta === null && calls.length === 0, calls);
}

// Compete, at its address and the old one
for (const path of ["compete", "live"]) {
  const c = async q => (await get(`https://packs.ink/${path}${q}`)).meta;
  let m = await c("");
  check(`/${path}: the section's own title, linked at /compete`, m[T] === "Compete | Packs.Ink" && m[U] === "https://packs.ink/compete", m);
  m = await c("?e=1225619&t=standings");
  check(`/${path}: an event by name and date`, /^Desert Valley Showdown/.test(m[T]) && /Dec 19, 2026/.test(m[D]) && m[U] === "https://packs.ink/compete?e=1225619&t=standings", m);
  m = await c("?v=decks&l=1323660-24587");
  check(`/${path}: a finish names the player and the DLC, no database row needed`, m[T] === "Jsho at DLC Tampa · Main Event 1 | Packs.Ink", m);
  m = await c("?player=24587");
  check(`/${path}: a player`, m[T] === "Jsho | Packs.Ink", m);
  m = await c("?v=deck&k=amber-emerald");
  check(`/${path}: an ink pair`, m[T] === "Amber/Emerald | Packs.Ink", m);
  m = await c("?v=deck&k=evil-text");
  check(`/${path}: only real inks reach the title`, m[T] === "Lorcana deck | Packs.Ink", m);
  check(`/${path}: an unknown event or player is the plain shell`, (await c("?e=5")) === null && (await c("?player=5")) === null);
}
r = await get("https://packs.ink/compete?player=24587", { "User-Agent": "Mozilla/5.0 Chrome" });
check("compete: a person gets the shell, no database call", r.status === 200 && r.meta === null && calls.length === 0, r);

DB.push([/^rph_store_stats\?.*store_id=eq\.77&/, [{ store_name: "Pastimes", city: "Niles", state: "IL", country: "US", l4_events: 210, l4_fans: 1, l4_tickets: 2100 }]]);
r = await get("https://packs.ink/elo?sub=stores&sid=77");
check("store page: name, place, numbers, url", r.meta[T] === "Pastimes - Lorcana Store | Packs.Ink" && /^Niles, IL, US\. .*210 events, 1 fan, 2,100 tickets/.test(r.meta[D]) && r.meta[U] === "https://packs.ink/stores?sid=77", r.meta);
r = await get("https://packs.ink/stores?sid=77");
check("the same page at its home, /stores", r.meta[T] === "Pastimes - Lorcana Store | Packs.Ink", r.meta);
r = await get("https://packs.ink/stores");
check("Stores: its own title, no database call", r.meta[T] === "Lorcana Stores & Local Events | Packs.Ink" && calls.length === 0, r.meta);
r = await get("https://packs.ink/elo?sub=stores&sid=7;x");
check("malformed store id never reaches the database", r.meta === null && calls.length === 0, calls);
check("an unknown store, and the rest of /elo, are the plain shell", (await get("https://packs.ink/elo?sub=stores&sid=5")).meta === null && (await get("https://packs.ink/elo")).meta === null);

mode = "down";
for (const [what, url] of [["deck", `https://packs.ink/decks?deck=${DECK}`], ["tournament", `https://packs.ink/decks?tourney=${TOUR}`], ["calendar", `https://packs.ink/calendar?ce=${CAL}`], ["short code", "https://packs.ink/?d=abcdef234567"]]) {
  r = await get(url);
  check(`${what}: Supabase down -> plain shell 200`, r.status === 200 && r.meta === null, r);
}
mode = "hang";
const t0 = Date.now();
r = await get(`https://packs.ink/decks?tourney=${TOUR}`);
check("a hung Supabase times out (~1.5s) -> plain shell 200", r.status === 200 && r.meta === null && Date.now() - t0 < 3000, Date.now() - t0);
mode = "ok";

// Unknown paths
r = await get("https://packs.ink/definitely-not-a-page", { "User-Agent": "Mozilla/5.0" });
check("unknown single-segment path: shell with 404 + noindex", r.status === 404 && r.meta['head'] === '<meta name="robots" content="noindex">' && r.cc === "no-store", r);
for (const p of ["/", "/decks", "/Decks", "/price-graphing", "/how-it-works", "/help", "/scan", "/ticker", "/tierlist", "/analytics", "/news", "/elo", "/t/abc123abc123abc123abc", "/lab/x", "/decks/", "/player", "/22772", "/22772-924487"]) {
  const res = await mod.default.fetch(new Request("https://packs.ink" + p, { headers: { "User-Agent": "Mozilla/5.0" } }), env, {});
  check(`known/uncertain ${p} is not a 404`, res.status !== 404, res.status);
}
r = await get("https://packs.ink/Logos/nope.png");
check("a missing file is still the plain-text 404", r.status === 404 && r.meta === null);

// Compete's short addresses are the pages they stand for.
{
  const { competeUrl } = await import(new URL("../worker/previews.mjs", import.meta.url).href), to = (p) => { const u = competeUrl(new URL("https://packs.ink" + p)); return u && u.pathname + u.search; };
  check("/<player> is their page", to("/22772") === "/compete?player=22772", to("/22772"));
  check("/<player>-<event> is that player at that event", to("/22772-924487") === "/compete?e=924487&p=22772", to("/22772-924487"));
  check("/player is the card maker", to("/player") === "/compete?v=player", to("/player"));
  check("other paths are left alone", to("/decks") === null && to("/12a") === null && to("/1234567890") === null);
}

// Drift guard: every path the app routes (VIEW_PATHS, MARKET_SUB_PATHS and the
// PATH_TO_VIEW aliases in Index.html) must be in KNOWN_SPA_PATHS, or a new page
// would ship answering 404 with noindex.
{
  const { readFileSync } = await import("node:fs");
  const { KNOWN_SPA_PATHS } = await import(new URL("../worker/previews.mjs", import.meta.url).href);
  const src = readFileSync(new URL("../Index.html", import.meta.url), "utf8");
  const block = (name) => { const i = src.indexOf("const " + name + " = {"); return i < 0 ? "" : src.slice(i, src.indexOf("};", i)); };
  const routed = new Set();
  for (const b of [block("VIEW_PATHS"), block("MARKET_SUB_PATHS")]) for (const m of b.matchAll(/:\s*"(\/[^"]*)"/g)) routed.add(m[1].toLowerCase());
  for (const m of src.matchAll(/m\["(\/[^"]+)"\]\s*=/g)) routed.add(m[1].toLowerCase());
  check("found the app's routes in Index.html", routed.size >= 14, routed.size);
  const missing = [...routed].filter(r => !KNOWN_SPA_PATHS.has(r));
  check("every app route is a known worker path", missing.length === 0, missing.join(", "));
}

if (fails) { console.log(`\n${fails} failure(s)`); process.exit(1); }
console.log("\nworker previews: all passed");
