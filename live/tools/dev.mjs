// Local server for /live: the repo's static files + /live-api/*, either LIVE (real RPH, cached
// in memory) or REPLAY (a finished event played back round by round from a slim fixture, so the
// page and the Discord poller can be tested without waiting for a real event).
//
//   node live/tools/dev.mjs                          # http://localhost:8790/compete  (deep links: /compete?e=<eventId>)
//   node live/tools/dev.mjs --port 8790 --replay <fixture.json> [--replay <another>] [--speed 2] [--no-profiles] [--no-board]
//
// Replay: the fixture's event is served under its real id. It starts at round 1 with nothing
// reported and reports one table every --speed seconds (default 0.5), in the order RPH really
// recorded them. Jump with  GET /live-api/_replay?event=<id>&g=<round>&frac=<0..1>  (frac = share
// of that round already reported), pause with &pause=1, resume with &pause=0.
// Fixtures: live/tools/fixture.mjs builds them from a Duels/meta pull; live/test/fixtures has two.
import { createServer } from "node:http";
import { readFileSync, existsSync, statSync } from "node:fs";
import { join, extname, normalize, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { route, serve } from "../rph.mjs";
import { paperRoute, loadPaper } from "../paper.mjs";
import { pklistsRoute, loadPkLists } from "../pklists.mjs";
import { seasonDates } from "../profile_stats.mjs";
import { boardWins, seasonByN } from "../circuit.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const PORT = Number(arg("--port", 8790));
const SPEED = Number(arg("--speed", 0.5));
const replayFiles = args.flatMap((a, i) => (a === "--replay" ? [args[i + 1]] : []));

// ---------- live RPH with an in-memory TTL cache ----------
const cache = new Map(); // url -> {t, body}
async function fetchJson(url) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.t < 10_000) return hit.body;
  for (let a = 0; a < 4; a++) {
    try {
      const r = await fetch(url, { headers: { "User-Agent": "packs.ink live (dev)", Accept: "application/json" } });
      if (r.status === 401 || r.status === 403 || r.status === 404) return { _error: r.status };
      if (!r.ok) throw new Error(String(r.status));
      const body = await r.json();
      cache.set(url, { t: Date.now(), body });
      return body;
    } catch (e) { await new Promise(res => setTimeout(res, 800 * (a + 1))); }
  }
  return { _error: 502 };
}
const answers = new Map(); // pathname -> {t, ttl, body}

// ---------- replay ----------
const replays = new Map(); // event id -> state
for (const f of replayFiles) {
  const data = JSON.parse(readFileSync(f, "utf8"));
  const order = [];
  for (const ph of data.event.phases) for (const r of ph.rounds) order.push(r.id);
  const rounds = order.map(id => {
    const ms = (data.rounds[id] || { matches: [] }).matches;
    // report order = RPH's own updated_at (ties: table)
    const idx = ms.map((m, i) => i).sort((a, b) => String(ms[a][11]).localeCompare(String(ms[b][11])) || (ms[a][0] - ms[b][0]));
    const rank = new Map(idx.map((i, k) => [i, k]));
    return { id, matches: ms, rank };
  });
  replays.set(String(data.event.id), { data, rounds, g: 1, reported: 0, paused: false, name: data.event.name });
  console.log(`replay: ${data.event.name} (${data.event.id}), ${rounds.length} rounds`);
}
if (replays.size) setInterval(() => {
  for (const s of replays.values()) {
    if (s.paused) continue;
    const r = s.rounds[s.g - 1];
    if (!r) continue;
    if (s.reported < r.matches.length) s.reported++;
    else if (s.g < s.rounds.length) { s.g++; s.reported = -6; } // a few ticks with pairings up, nothing reported
  }
}, SPEED * 1000);

function replayEvent(s) {
  const ev = structuredClone(s.data.event);
  let k = 0;
  for (const ph of ev.phases) {
    for (const r of ph.rounds) {
      k++;
      r.status = k < s.g ? "COMPLETE" : k === s.g ? (s.reported >= s.rounds[k - 1].matches.length ? "COMPLETE" : "IN_PROGRESS") : "UPCOMING";
    }
    const st = ph.rounds.map(r => r.status);
    ph.status = st.every(x => x === "COMPLETE") ? "COMPLETE" : st.some(x => x !== "UPCOMING") ? "IN_PROGRESS" : "UPCOMING";
  }
  const done = s.g >= s.rounds.length && s.reported >= s.rounds[s.rounds.length - 1].matches.length;
  ev.lifecycle = done ? "EVENT_FINISHED" : "EVENT_IN_PROGRESS";
  ev.display_status = done ? "complete" : "inProgress";
  ev.timer = { end: new Date(Date.now() + 40 * 60e3).toISOString(), paused: null, running: !done };
  // Records on the roster are as of now: rebuild from the rounds served so far.
  // The fixture's roster holds FINAL records and places: blank them so nothing leaks ahead of the clock.
  // Deck lists: RPH opens them with the phase that shows them (Day 2 at a DLC), so the replay
  // hands out deck ids once it reaches the second phase (or the end).
  const phase1 = s.data.event.phases[0].rounds.length;
  const listsOpen = done || (s.g > phase1 && s.data.event.phases.slice(1).some(p => p.lists_shown));
  const regs = s.data.regs.map(r => [r[0], r[1], done ? r[2] : "COMPLETE", 0, 0, 0, 0, done ? r[7] : null, listsOpen ? r[8] : null]);
  return { v: 1, event: ev, regs, fetched: new Date().toISOString(), replay: { g: s.g, reported: Math.max(0, s.reported) } };
}
function replayRound(s, rid) {
  const i = s.rounds.findIndex(r => String(r.id) === String(rid));
  if (i < 0 || i + 1 > s.g) return { error: 404 };
  const r = s.rounds[i];
  const shown = i + 1 < s.g ? Infinity : Math.max(0, s.reported);
  const matches = r.matches.map((m, j) => (r.rank.get(j) < shown ? m : [m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7] === "y" || m[7] === "n" ? m[7] : "p", 0, 0, 0, null, m[12]]));
  return { v: 1, round: r.id, matches, reported: matches.filter(m => m[7] !== "p").length, total: matches.length, fetched: new Date().toISOString() };
}
const replayOf = (kind, id) => {
  if (kind === "event") return replays.get(String(id));
  if (kind === "round" || kind === "standings") for (const s of replays.values()) if (s.rounds.some(r => String(r.id) === String(id))) return s;
  return null;
};

// ---------- static ----------
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".png": "image/png", ".webp": "image/webp", ".svg": "image/svg+xml", ".jpg": "image/jpeg", ".ico": "image/x-icon", ".woff2": "font/woff2" };
function serveStatic(pathname, res) {
  // App routes (/compete, /decks, ...) get the shell, as the Worker's SPA fallback does.
  if (!pathname.split("/").pop().includes(".")) pathname = "/Index.html";
  const p = decodeURIComponent(pathname);
  if (p.split("/").some(seg => seg.startsWith(".")) || /^\/(scripts|supabase|node_modules)\//.test(p)) { res.writeHead(404); return res.end(); }
  const file = normalize(join(ROOT, p));
  if (!file.startsWith(ROOT) || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404); return res.end("not found"); }
  res.writeHead(200, { "Content-Type": TYPES[extname(file).toLowerCase()] || "application/octet-stream", "Cache-Control": "no-cache" });
  res.end(readFileSync(file));
}

createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  // Card art, as the site Worker proxies it (exact shape only).
  const img = url.pathname.match(/^\/rph-img\/([0-9a-f]{40}\.(?:webp|png|jpg))$/);
  if (img) {
    try {
      const r = await fetch("https://storage.googleapis.com/spicerack_media/cards/disney-lorcana/" + img[1]);
      res.writeHead(r.status, { "Content-Type": r.headers.get("content-type") || "image/webp", "Cache-Control": "public, max-age=86400" });
      return res.end(Buffer.from(await r.arrayBuffer()));
    } catch { res.writeHead(502); return res.end(); }
  }
  // Catalog card images come through the Worker on the site; borrow the live ones here.
  if (url.pathname.startsWith("/img-proxy/")) { res.writeHead(302, { location: "https://packs.ink" + url.pathname }); return res.end(); }
  if (url.pathname === "/live-api/_replay") {
    const s = replays.get(url.searchParams.get("event") || [...replays.keys()][0]);
    if (!s) { res.writeHead(404); return res.end("no replay"); }
    if (url.searchParams.has("g")) {
      s.g = Math.max(1, Math.min(s.rounds.length, Number(url.searchParams.get("g"))));
      s.reported = Math.round(Number(url.searchParams.get("frac") || 0) * s.rounds[s.g - 1].matches.length);
    }
    if (url.searchParams.has("pause")) s.paused = url.searchParams.get("pause") === "1";
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ event: s.data.event.id, g: s.g, reported: s.reported, paused: s.paused }));
  }
  // Player profiles from the local RPH SQLite (live/profiles_local.mjs). --no-profiles answers
  // 501 the way production does while the LIVE_PROFILES switch is off.
  const pm = url.pathname.match(/^\/live-api\/player\/(\d{1,9})$/);
  const hm = url.pathname.match(/^\/live-api\/h2h\/(\d{1,9})\/(\d{1,9})$/);
  const em = url.pathname.match(/^\/live-api\/elo\/(\d{1,9})$/);
  if (pm || hm || em || /^\/live-api\/(season|standings|board|pairs|players|find|qualified|(?:final|opponents)\/\d{1,9})$/.test(url.pathname)) {
    const send = (code, body) => { res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(body)); };
    if (args.includes("--no-profiles")) return send(501, { error: 501 });
    const P = await import("../profiles_local.mjs");
    if (!P.dbAvailable()) return send(501, { error: 501, why: "no local RPH database" });
    if (em) return args.includes("--no-elo") ? send(502, { error: 502 }) : send(200, { v: 1, rows: P.eventElo(Number(em[1])) });
    if (url.pathname.startsWith("/live-api/opponents/")) return send(200, { v: 1, opponents: P.opponents(url.pathname.split("/").pop()) });
    if (url.pathname.startsWith("/live-api/final/")) return send(200, { v: 1, final: P.finalOf(url.pathname.split("/").pop()) });
    if (url.pathname === "/live-api/pairs") return send(200, { v: 1, pairs: P.lastPairs() });
    if (url.pathname === "/live-api/qualified") return send(200, await P.qualified());
    if (url.pathname === "/live-api/season") {
      const sd = seasonDates(url.searchParams.get("from"), url.searchParams.get("to"));
      return sd ? send(200, await P.season(sd.from, sd.to)) : send(400, { error: 400 });
    }
    if (url.pathname === "/live-api/standings") return seasonByN(url.searchParams.get("season")) ? send(200, boardWins(await P.standings(url.searchParams.get("season")))) : send(400, { error: 400 });
    if (url.pathname === "/live-api/board") return args.includes("--no-board") ? send(502, { error: 502 }) : seasonByN(url.searchParams.get("season")) ? send(200, await P.board(url.searchParams.get("season"))) : send(400, { error: 400 });
    if (hm) return hm[1] === hm[2] ? send(404, { error: 404 }) : send(200, { v: 1, a: Number(hm[1]), b: Number(hm[2]), meetings: await P.h2h(Number(hm[1]), Number(hm[2])) });
    if (pm) { const d = await P.profile(Number(pm[1])); return d ? send(200, d) : send(404, { error: 404 }); }
    const q = (url.searchParams.get("q") || "").trim();
    if (q.length < 2 || q.length > 40) return send(400, { error: 400 });
    if (url.pathname === "/live-api/find") return send(200, { v: 1, q, ...(await P.find(q)) });
    return send(200, { v: 1, q, players: await P.search(q, 20) });
  }
  // The meta feed as build_meta.mjs last wrote it (production reads it from Supabase).
  if (url.pathname === "/live-api/meta") {
    const { metaPath } = await import("./build_meta.mjs"), have = existsSync(metaPath()) && !args.includes("--no-meta");
    res.writeHead(have ? 200 : 404, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    return res.end(have ? readFileSync(metaPath()) : '{"error":404}');
  }
  // Paper meta: Packs.Ink's own tournament results, read with the site's public key.
  const pp = paperRoute(url.pathname, url.searchParams);
  const kp = pklistsRoute(url.pathname, url.searchParams);
  if (pp || kp) {
    const key = pp ? `paper:${pp.f}:${pp.before}` : `pklists:${kp.date}`;
    let hit = answers.get(key);
    if (!hit || Date.now() - hit.t > 600e3) {
      try {
        const body = await (pp ? loadPaper : loadPkLists)(pp || kp, async path => {
          const r = await fetch("https://umwqowkiatjjltologrd.supabase.co/rest/v1/" + path, { headers: { apikey: "sb_publishable_B2qq0Dsfij-7X2CZSxl2uQ_7PWc6Ob0", Accept: "application/json" } });
          if (!r.ok) throw new Error("sb " + r.status);
          return r.json();
        });
        hit = { t: Date.now(), body: { ...body, fetched: new Date().toISOString() } };
        answers.set(key, hit);
      } catch { res.writeHead(502, { "Content-Type": "application/json" }); return res.end('{"error":502}'); }
    }
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    return res.end(JSON.stringify(hit.body));
  }
  const r = route(url.pathname, url.searchParams);
  if (r) {
    const rp = replayOf(r.kind, r.id);
    let body;
    if (rp) body = r.kind === "event" ? replayEvent(rp) : r.kind === "round" ? replayRound(rp, r.id) : { error: 404 };
    else if (r.kind === "now" && replays.size) {
      body = { v: 1, events: [...replays.values()].map(s => ({ id: s.data.event.id, name: s.name, start: s.data.event.start, status: "inProgress",
        players: s.data.regs.length, pairs: s.data.event.phases.some(p => p.pairs_shown), format: s.data.event.format, store: "Replay", city: "", country: "" })), fetched: new Date().toISOString() };
    } else {
      const key = url.pathname + url.search;
      const hit = answers.get(key);
      if (hit && Date.now() - hit.t < hit.ttl * 1000) body = hit.body;
      else { const out = await serve(r, fetchJson); answers.set(key, { t: Date.now(), ttl: Math.min(out.ttl, 60), body: out.body }); body = out.body; }
    }
    res.writeHead(body && body.error ? 502 : 200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    return res.end(JSON.stringify(body));
  }
  serveStatic(url.pathname, res);
}).listen(PORT, () => console.log(`live dev server: http://localhost:${PORT}/compete`));
