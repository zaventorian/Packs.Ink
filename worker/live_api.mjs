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
// [vars]); off, they answer 501 and the page hides everything profile-related.
import { route, serve } from "../live/rph.mjs";
import { profile, search } from "./live_profiles.mjs";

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

function reply(body, status, ttl) {
  // Browsers always revalidate (the page polls on its own clock); the edge keeps it for ttl.
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...JSON_HEADERS, "Cache-Control": `public, max-age=0, s-maxage=${ttl}` },
  });
}

export async function liveApi(request, env, ctx, { sbRpc }) {
  const url = new URL(request.url);
  const cache = caches.default;
  // The cache key is the URL alone (no cookies, no headers), normalised to GET.
  const key = new Request(url.toString(), { method: "GET" });
  const hit = await cache.match(key);
  if (hit) return hit;

  let res;
  const pm = url.pathname.match(/^\/live-api\/player\/(\d{1,9})$/);
  if (pm || url.pathname === "/live-api/players") {
    if (env.LIVE_PROFILES !== "1") return reply({ error: 501 }, 501, 300);
    try {
      if (pm) {
        const p = await profile(Number(pm[1]), sbRpc);
        res = p ? reply(p, 200, 3600) : reply({ error: 404 }, 404, 600);
      } else {
        const q = (url.searchParams.get("q") || "").trim();
        if (q.length < 2 || q.length > 40) return reply({ error: 400 }, 400, 300);
        res = reply({ v: 1, q, players: await search(q, 20, sbRpc) }, 200, 600);
      }
    } catch {
      return reply({ error: 502 }, 502, 0);
    }
  } else {
    const r = route(url.pathname, url.searchParams);
    if (!r || r.kind === "standings") return reply({ error: 404 }, 404, 3600);
    let out;
    try {
      out = await serve(r, rphFetchJson);
    } catch {
      return reply({ error: 502 }, 502, 0);
    }
    const status = out.body && out.body.error ? (out.body.error === 404 ? 404 : 502) : 200;
    res = reply(out.body, status, out.ttl);
  }
  if (res.status === 200 || res.status === 404) ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}
