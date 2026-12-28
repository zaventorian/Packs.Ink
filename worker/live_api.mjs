// /live-api/*: the Play Hub, slimmed and edge-cached, for packs.ink/live and the Discord bot.
//
// RPH's API sends no CORS header, so the page cannot call it directly. Every route and every
// response shape lives in live/rph.mjs (shared with the local dev server); this file only adds
// the Cloudflare edge cache. One cached answer per URL per colo, for the TTL rph.mjs gives it
// (15 s for a running round, an hour for a finished one, a week for a decklist), so a thousand
// people watching the same event cost RPH one fetch per TTL per colo, not a thousand.
//
// Player profiles (/live-api/player/<uid>, /live-api/players?q=) read Supabase through
// worker/live_profiles.mjs and are OFF unless the LIVE_PROFILES var is "1" (wrangler.toml
// [vars]); off, they answer 501 and the page hides everything profile-related. The same switch
// gates /live-api/standings?season=N (one DLC season) and /live-api/find?q= (players + events).
// /live-api/board?season=N is that season's standings for every player (supabase/225).
// /live-api/meta is the meta feed (table live_meta, one JSON row built by live/tools/build_meta.mjs).
// /live-api/qualified is this season's championship invites (live/qualify.mjs + supabase/221).
// /live-api/pairs is the ink pair each player was last seen on (supabase/233).
// /live-api/season?from=&to= is the older date-window board; pages opened before v586 still ask.
import { route, serve, noEmail } from "../live/rph.mjs";
import { profile, search, h2h, season, standings, board, find, qualified, eventElo, opponents, lastPairs } from "./live_profiles.mjs";
import { seasonByN } from "../live/circuit.mjs";
import { seasonDates } from "../live/profile_stats.mjs";
import { paperRoute, loadPaper } from "../live/paper.mjs";
import { pklistsRoute, loadPkLists } from "../live/pklists.mjs";

const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8", "X-Content-Type-Options": "nosniff" };

async function rphFetchJson(url) {
  // Only ever the RPH API: rph.mjs builds every URL from its own constant.
  if (!url.startsWith("https://api.ravensburgerplay.com/api/v2/")) return { _error: 400 };
  for (let attempt = 0; attempt < 3; attempt++) {
    let res;
    try {
      res = await fetch(url, { headers: { Accept: "application/json", "User-Agent": "packs.ink live" } });
    } catch {
      res = null;
    }
    if (res && res.ok) return res.json();
    if (res && (res.status === 401 || res.status === 403 || res.status === 404)) return { _error: res.status };
    if (attempt < 2) await new Promise(r => setTimeout(r, 400 * (attempt + 1)));
  }
  return { _error: 502 };
}

function reply(body, status, ttl, keep = ttl) {
  // This Cache-Control is for caches.default only: the edge keeps the answer for `keep` and
  // calls it fresh for `ttl` (see STALE_OK). Cloudflare's docs don't say how cache.put reads
  // "max-age=0, s-maxage=N" (and say a put that Cache-Control forbids fails), so the stored
  // copy carries a plain max-age, and toClient() gives browsers no-cache on the way out.
  // Every answer passes here, so no email address someone registered as their name gets out.
  let text = JSON.stringify(body);
  if (text.includes("@") && noEmail(text) !== text) text = JSON.stringify(body, (k, v) => (typeof v === "string" ? noEmail(v) : v));
  return new Response(text, {
    status,
    headers: { ...JSON_HEADERS, "Cache-Control": `public, max-age=${keep}`,
      "X-Live-Fresh-Until": String(Date.now() + ttl * 1000), ...(keep > ttl ? { "X-Live-Swr": "1" } : {}) },
  });
}

// Browsers always revalidate: the page polls on its own clock.
function toClient(res) {
  const out = new Response(res.body, res);
  out.headers.set("Cache-Control", "no-cache");
  out.headers.set("X-Live-Fresh-Until", "");
  out.headers.delete("X-Live-Swr");
  return out;
}

// The hub's lists walk many Play Hub pages (6-10 s cold on 12/20). Past their TTL the edge
// keeps answering with the last copy, for up to `keep`, while one background fetch replaces it,
// so nobody waits on the walk once a colo has a copy. Event and round data are not in here: a
// page polls those every 30 s and must not be handed a stale round twice. The exception is what
// rph.mjs calls finished (an hour's TTL): that is kept a week, or an old DLC took 2-4 s to open
// for the first visitor of every hour.
const DONE_KEEP = 7 * 86400;
const STALE_OK = { now: 3600, upcoming: 86400, recent: 86400, search: 3600, paper: 86400, pklists: 86400 };

const isMeta = p => p === "/live-api/meta";
const isDb = p => /^\/live-api\/(season|standings|board|pairs|players|find|qualified|(?:final|opponents)\/\d{1,9})$/.test(p);

const ELO_RE = /^\/live-api\/elo\/(\d{1,9})$/;

export async function liveApi(request, env, ctx, { sbRpc, sbGet }) {
  const url = new URL(request.url);
  const cache = caches.default;
  const pm = url.pathname.match(/^\/live-api\/player\/(\d{1,9})$/);
  const hm = url.pathname.match(/^\/live-api\/h2h\/(\d{1,9})\/(\d{1,9})$/), em = url.pathname.match(ELO_RE);
  // Paper meta (live/paper.mjs): Packs.Ink's own tournament results, not the Play Hub.
  const pp = paperRoute(url.pathname, url.searchParams);
  // Decklists Packs.Ink holds for the event's days (live/pklists.mjs), for events whose lists
  // the Play Hub keeps private.
  const kp = pklistsRoute(url.pathname, url.searchParams);
  const sm = url.pathname === "/live-api/season" ? seasonDates(url.searchParams.get("from"), url.searchParams.get("to")) : null;
  if (url.pathname === "/live-api/season" && !sm) return toClient(reply({ error: 400 }, 400, 300));
  const bySeason = /^\/live-api\/(standings|board)$/.test(url.pathname), sn = bySeason ? seasonByN(url.searchParams.get("season")) : null;
  if (bySeason && !sn) return toClient(reply({ error: 400 }, 400, 300));
  const r = pp ? { kind: "paper", ...pp } : kp ? { kind: "pklists", ...kp } : pm || hm || em || isMeta(url.pathname) || isDb(url.pathname) ? null : route(url.pathname, url.searchParams);
  // The cache key is CANONICAL: built from what the route reads, never the raw URL. With the
  // raw URL, /live-api/event/1?junk=<random> would miss every time and turn packs.ink into a
  // way to hammer the Play Hub (17+ upstream fetches per hit) from Cloudflare's IPs.
  const canon = new URL(url.pathname, url.origin);
  canon.searchParams.set("names", "2"); // copies kept from before v605 could carry an email address as a name
  if (r && r.kind === "search") { canon.searchParams.set("q", r.q); if (r.from) canon.searchParams.set("from", r.from); if (r.to) canon.searchParams.set("to", r.to); }
  if (pp) { canon.searchParams.set("f", pp.f); canon.searchParams.set("before", pp.before); }
  if (kp) canon.searchParams.set("date", kp.date);
  if (sm) { canon.searchParams.set("from", sm.from); canon.searchParams.set("to", sm.to); }
  if (sn) { canon.searchParams.set("season", String(sn.n)); canon.searchParams.set("by", "elo"); } // `by`: copies kept from the old score are never served as Season Elo
  if (url.pathname === "/live-api/players" || url.pathname === "/live-api/find") canon.searchParams.set("q", (url.searchParams.get("q") || "").trim().toLowerCase());
  const key = new Request(canon.toString(), { method: "GET" });
  const hit = await cache.match(key);
  if (hit) {
    // No stamp (if the edge ever dropped the header) counts as fresh: the safe way to fail is
    // plain TTL expiry, not a background refresh on every request.
    const fresh = Number(hit.headers.get("X-Live-Fresh-Until")) || Infinity;
    if (!hit.headers.get("X-Live-Swr") || Date.now() < fresh) return toClient(hit);
    // Stale but allowed: answer now, refresh behind it. The stale copy is re-stamped fresh for
    // a minute first, so a burst of visitors starts one refresh, not one each.
    const bump = new Response(hit.clone().body, hit);
    bump.headers.set("X-Live-Fresh-Until", String(Date.now() + 60_000));
    ctx.waitUntil(cache.put(key, bump).then(() => produce(r, env, sbRpc, pm, canon, url, sbGet)).then(res =>
      res.status === 200 ? cache.put(key, res) : undefined).catch(() => {}));
    return toClient(hit);
  }

  const res = await produce(r, env, sbRpc, pm, canon, url, sbGet);
  if (res.status === 200 || res.status === 404) ctx.waitUntil(cache.put(key, res.clone()));
  return toClient(res);
}

async function produce(r, env, sbRpc, pm, canon, url, sbGet) {
  let res;
  const hm = url.pathname.match(/^\/live-api\/h2h\/(\d{1,9})\/(\d{1,9})$/), em = url.pathname.match(ELO_RE);
  if (r && r.kind === "paper") {
    try {
      return reply(await loadPaper(r, sbGet), 200, 6 * 3600, STALE_OK.paper);
    } catch {
      return reply({ error: 502 }, 502, 0);
    }
  }
  if (r && r.kind === "pklists") {
    try {
      return reply(await loadPkLists(r, sbGet), 200, 3600, STALE_OK.pklists);
    } catch {
      return reply({ error: 502 }, 502, 0);
    }
  }
  if (isMeta(url.pathname)) {
    try {
      const rows = await sbGet("live_meta?select=data&id=eq.1");
      return rows.length ? reply(rows[0].data, 200, 3600, 86400) : reply({ error: 404 }, 404, 600);
    } catch {
      return reply({ error: 502 }, 502, 0);
    }
  }
  if (pm || hm || em || isDb(url.pathname)) {
    if (env.LIVE_PROFILES !== "1") return reply({ error: 501 }, 501, 300);
    try {
      if (url.pathname === "/live-api/season") {
        res = reply(await season(canon.searchParams.get("from"), canon.searchParams.get("to"), sbRpc), 200, 3600);
      } else if (url.pathname === "/live-api/standings") {
        res = reply(await standings(Number(canon.searchParams.get("season")), sbRpc), 200, 3600, 86400);
      } else if (url.pathname === "/live-api/board") {
        res = reply(await board(Number(canon.searchParams.get("season")), sbRpc), 200, 3600, 86400);
      } else if (url.pathname === "/live-api/pairs") {
        res = reply({ v: 1, pairs: await lastPairs(sbRpc) }, 200, 3600, 86400);
      } else if (url.pathname === "/live-api/qualified") {
        res = reply(await qualified(sbRpc), 200, 3600);
      } else if (em) {
        res = reply({ v: 1, rows: await eventElo(Number(em[1]), sbRpc) }, 200, 3600);
      } else if (url.pathname.startsWith("/live-api/opponents/")) {
        res = reply({ v: 1, opponents: await opponents(url.pathname.split("/").pop(), sbRpc) }, 200, 3600);
      } else if (url.pathname.startsWith("/live-api/final/")) {
        // Places of an event whose top cut never reached the Play Hub (supabase/229), else null.
        res = reply({ v: 1, final: (await sbRpc("event_final", { p_event_id: Number(url.pathname.split("/").pop()) })) || null }, 200, 3600);
      } else if (hm) {
        if (hm[1] === hm[2]) return reply({ error: 404 }, 404, 3600);
        res = reply({ v: 1, a: Number(hm[1]), b: Number(hm[2]), meetings: await h2h(Number(hm[1]), Number(hm[2]), sbRpc) }, 200, 3600);
      } else if (pm) {
        const p = await profile(Number(pm[1]), sbRpc);
        res = p ? reply(p, 200, 3600) : reply({ error: 404 }, 404, 600);
      } else {
        const q = canon.searchParams.get("q");
        if (q.length < 2 || q.length > 40) return reply({ error: 400 }, 400, 300);
        res = url.pathname === "/live-api/find" ? reply({ v: 1, q, ...(await find(q, sbRpc)) }, 200, 3600)
          : reply({ v: 1, q, players: await search(q, 20, sbRpc) }, 200, 600);
      }
    } catch {
      return reply({ error: 502 }, 502, 0);
    }
  } else {
    if (!r || r.kind === "standings") return reply({ error: 404 }, 404, 3600);
    let out;
    try {
      out = await serve(r, rphFetchJson);
    } catch {
      return reply({ error: 502 }, 502, 0);
    }
    const status = out.body && out.body.error ? (out.body.error === 404 ? 404 : 502) : 200;
    res = reply(out.body, status, out.ttl, status !== 200 ? out.ttl : STALE_OK[r.kind] || ((r.kind === "event" || r.kind === "round") && out.ttl >= 3600 ? DONE_KEEP : out.ttl));
  }
  return res;
}
