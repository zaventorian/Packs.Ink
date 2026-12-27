// Routing for the Cloudflare deployment. Replaces Netlify's _redirects.
//
// Cloudflare's own _redirects file only does real redirects (301/302/…) — it
// supports neither the external proxy (`/img-proxy/* https://… 200`) nor the
// local rewrites (`/* /Index.html 200`) the site relies on, so all four rules
// live here as explicit code instead.
//
// Static assets that exist are served by the ASSETS binding before this worker
// is consulted, so /Logos/* and every hashed file need no rule. The pretty-URL
// handling of that layer also answers /privacy, /swiss and /ticker directly
// (it serves the matching .html), so the branches below for those paths are
// only reached if `run_worker_first` is ever enabled. What is left:
//   1. the two image proxies      (external origin — impossible in _redirects)
//   2. /lab/swiss → /swiss        (legacy path, redirect keeps the query)
//   3. SPA fallback → /Index.html (local rewrite, keeps the path in the URL)
//
// The old `404!` deny-list rules are gone on purpose: scripts/, supabase/ and
// the rest are no longer in the deployed bundle at all (scripts/build_dist.mjs
// is an include-list), so there is nothing to block. Route-shaped paths fall
// through to the SPA shell; file-shaped paths (a dot in the last segment) get
// a real 404 instead — see the fallback below for why.

// Prefix → upstream origin. The prefixes are load-bearing: the service worker
// caches image responses under these exact URLs and the Capacitor app rewrites
// them onto https://packs.ink, so renaming one invalidates every user's offline
// card art and breaks installed native builds. scripts/build_dist.mjs asserts
// Index.html still references both.
import { tierPreview } from "./tierlist.mjs";
import { langAliasTarget } from "./lang_alias.mjs";
import { deckPreview, newsPreview, tournamentPreview, calendarPreview, competePreview, competeUrl, storePreview, isUnknownSpaPath } from "./previews.mjs";
import { liveApi } from "./live_api.mjs";

// Content-addressed (the file name is the hash), so the 30-day immutable policy fits.
const RPH_IMG_PREFIX = "/rph-img/";
const RPH_IMG_ORIGIN = "https://storage.googleapis.com/spicerack_media/cards/disney-lorcana/";
const RPH_IMG_RE = /^\/rph-img\/[0-9a-f]{40}\.(?:webp|png|jpg)$/;

const PROXIES = [
  ["/img-proxy/", "https://cards.lorcast.io/"],
  ["/tcg-img-proxy/", "https://tcgplayer-cdn.tcgplayer.com/"],
];

// Lorcast content-addresses its art (a hash query param changes when a card is
// re-published), so a long immutable cache can't serve stale images.
const IMG_CACHE_SECONDS = 2592000; // 30 days
// ⚠ TCGplayer's product photo is NOT content-addressed: product/<pid>_in_1000x1000.jpg
// keeps its URL when a pre-order placeholder is swapped for the real photo, so a
// 30-day "immutable" kept the placeholder in browsers and at the edge for a month
// (review, 2026-10-06). A day, then revalidated in the background.
const TCG_IMG_CACHE_SECONDS = 86400;
const imgCachePolicy = (prefix) => prefix === "/tcg-img-proxy/"
  ? {ttl: TCG_IMG_CACHE_SECONDS, header: `public, max-age=${TCG_IMG_CACHE_SECONDS}, stale-while-revalidate=604800`}
  : {ttl: IMG_CACHE_SECONDS, header: `public, max-age=${IMG_CACHE_SECONDS}, immutable`};

async function proxyImage(request, prefix, origin) {
  const url = new URL(request.url);
  const splat = url.pathname.slice(prefix.length);

  // `new URL("//evil.com/x", origin)` resolves to evil.com — a protocol-relative
  // splat would turn this into an open proxy. Resolve, then verify we are still
  // on the intended host before fetching anything.
  const upstream = new URL(splat + url.search, origin);
  if (upstream.origin !== new URL(origin).origin) {
    return new Response("Bad request", { status: 400 });
  }

  // Deliberately NOT forwarding the client's headers. These are third-party
  // CDNs; passing cookies or auth along would leak them, and varying on Accept
  // would fragment the edge cache for no benefit on static art.
  // A network-level fetch failure (CDN outage, DNS) rejects — without the
  // catch it propagates out of the worker as a Cloudflare 1101 exception
  // page instead of a clean upstream error.
  let res;
  try {
    res = await fetch(upstream, {
      method: request.method,
      cf: { cacheEverything: true, cacheTtl: imgCachePolicy(prefix).ttl },
    });
  } catch {
    return new Response("Upstream unreachable", { status: 502 });
  }

  if (!res.ok) return new Response("Upstream error", { status: res.status });

  // fetch() follows redirects. One that LEFT the intended host would serve
  // somebody else's bytes under packs.ink (review, 2026-10-06).
  if (res.url && new URL(res.url).origin !== new URL(origin).origin) {
    return new Response("Upstream error", { status: 502 });
  }

  // This is an IMAGE proxy. Whatever the upstream path resolves to is served
  // under the packs.ink origin, so anything that is not a RASTER image must
  // never come back through here: text/html would render as first-party
  // content, and image/svg+xml carries script that runs on packs.ink (where
  // the sign-in session lives) when opened directly. So the type is required
  // and must be one of the formats the card art actually uses (a few CDNs say
  // octet-stream for AVIF, which is why that one is tolerated).
  const type = res.headers.get("Content-Type") || "";
  if (!/^(image\/(jpeg|jpg|png|webp|avif|gif)|application\/octet-stream)\b/i.test(type)) {
    return new Response("Upstream error", { status: 502 });
  }

  // Build a clean response rather than passing upstream headers through, so a
  // Set-Cookie or a restrictive CORS header from the CDN can't reach the page.
  // ACAO:* is what keeps canvas exports untainted (deck/card posters, mover
  // tiles) and is required by the native builds, which load these cross-origin
  // from https://localhost with crossOrigin="anonymous".
  const headers = new Headers({
    "Cache-Control": imgCachePolicy(prefix).header,
    "Access-Control-Allow-Origin": "*",
    "X-Content-Type-Options": "nosniff",
    // An image needs none of this; a document opened from here gets nothing.
    "Content-Security-Policy": "default-src 'none'; sandbox",
  });
  if (type) headers.set("Content-Type", type);

  return new Response(res.body, { status: res.status, headers });
}


// ── Link previews for a shared card (2026-09-25) ────────────────────────────
// Discord, iMessage, X and friends read the <meta> tags of the HTML they are
// handed and never run the app, so every /cards?card=… link previewed as the
// generic site card. For that one route the SPA shell's og:/twitter: tags are
// rewritten with the card's own name, set, price and art before it is served.
//
// ⚠ Lorcast serves art as AVIF ONLY (.jpg/.png/.webp 404), and most preview
// bots do not render AVIF. TCGplayer's product JPG is used whenever the card
// has a TCGplayer id (~95% of the catalog); a brand-new card with none falls
// back to the AVIF, which Discord's proxy handles and some apps will not.
// ⚠ Every failure — bad id, timeout, Supabase down — serves the plain shell.
// A preview is a nicety; it must never cost a real visitor the page.
const SB_URL = "https://umwqowkiatjjltologrd.supabase.co";
const SB_KEY = "sb_publishable_B2qq0Dsfij-7X2CZSxl2uQ_7PWc6Ob0"; // public, same key Index.html ships
const CARD_ID_RE = /^crd_[0-9a-f]{32}$/;
const PREVIEW_TIMEOUT_MS = 1500;

async function sbGet(path) {
  const res = await fetch(SB_URL + "/rest/v1/" + path, {
    headers: { apikey: SB_KEY, Accept: "application/json" },
    cf: { cacheEverything: true, cacheTtl: 3600 },
  });
  if (!res.ok) throw new Error("sb " + res.status);
  return res.json();
}

// POST to an RPC (short deck codes resolve through one). Not edge-cached.
async function sbRpc(fn, args) {
  const res = await fetch(SB_URL + "/rest/v1/rpc/" + fn, {
    method: "POST",
    headers: { apikey: SB_KEY, Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  if (!res.ok) throw new Error("sb " + res.status);
  return res.json();
}

const usd = (n) => n == null ? null : "$" + Number(n).toFixed(2);

// The fetchers that read a page for its Open Graph tags and never run the app.
// A crawler missing from this list gets the site-wide preview, not an error.
const PREVIEW_BOT_RE = /discordbot|twitterbot|facebookexternalhit|facebot|slackbot|slack-imgproxy|telegrambot|whatsapp|linkedinbot|redditbot|embedly|pinterest|skypeuripreview|iframely|mastodon|bluesky|cardyb|googlebot|bingbot|applebot|duckduckbot|imessage/i;

async function cardPreview(rawId) {
  // Catalog ids for custom variants carry a "::variant::slug" suffix; the base
  // card is the one with a row.
  const id = String(rawId || "").split("::")[0];
  if (!CARD_ID_RE.test(id)) return null;
  const q = encodeURIComponent(id);
  const [cards, prices] = await Promise.all([
    sbGet(`cards?select=name,version,rarity,image_large,tcgplayer_product_id,sets(name)&id=eq.${q}&limit=1`),
    sbGet(`card_prices_latest?select=printing,low_price,market_price&card_id=eq.${q}`).catch(() => []),
  ]);
  const c = cards && cards[0];
  if (!c) return null;
  const name = c.name + (c.version ? " - " + c.version : "");
  const setName = c.sets && c.sets.name;
  const bits = [];
  const byPr = new Map((prices || []).map((p) => [p.printing, p]));
  const pick = (p) => p ? usd(p.low_price ?? p.market_price) : null;
  const nf = pick(byPr.get("Normal"));
  const foil = pick(byPr.get("Cold Foil") || byPr.get("Holofoil") || byPr.get("Foil"));
  if (nf && foil) bits.push(`${nf} non-foil · ${foil} foil`);
  else if (nf || foil) bits.push(`${nf || foil} on TCGplayer`);
  const desc = [[c.rarity, setName].filter(Boolean).join(" · "), bits.join("")].filter(Boolean).join(" — ")
    + ". Price history and collection tracking on Packs.Ink.";
  const pid = c.tcgplayer_product_id;
  const image = pid ? `https://tcgplayer-cdn.tcgplayer.com/product/${pid}_in_1000x1000.jpg` : c.image_large;
  return {
    title: name + " | Packs.Ink",
    desc,
    image,
    w: pid ? 1000 : 734,
    h: pid ? 1000 : 1024,
    url: "https://packs.ink/cards?card=" + id,
  };
}

function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(null), ms))]);
}

function rewritePreview(res, p) {
  const set = (v) => ({ element(el) { el.setAttribute("content", v); } });
  // A BARE preview (tier lists) is a title and a line with no picture at all:
  // the image tags are removed, not just left at the site default, or the
  // apps draw the big site banner instead. twitter:card goes to "summary".
  const drop = { element(el) { el.remove(); } };
  if (p.bare) {
    return new HTMLRewriter()
      .on("title", { element(el) { el.setInnerContent(p.title); } })
      .on('meta[name="description"]', set(p.desc))
      .on('meta[property="og:title"]', set(p.title))
      .on('meta[property="og:description"]', set(p.desc))
      .on('meta[property="og:url"]', set(p.url))
      .on('meta[property^="og:image"]', drop)
      .on('meta[name="twitter:image"]', drop)
      .on('meta[name="twitter:card"]', set("summary"))
      .on('meta[name="twitter:title"]', set(p.title))
      .on('meta[name="twitter:description"]', set(p.desc))
      .transform(new Response(res.body, { status: 200, headers: previewHeaders(res) }));
  }
  return new HTMLRewriter()
    .on("title", { element(el) { el.setInnerContent(p.title); } })
    .on('meta[name="description"]', set(p.desc))
    .on('meta[property="og:type"]', set("article"))
    .on('meta[property="og:title"]', set(p.title))
    .on('meta[property="og:description"]', set(p.desc))
    .on('meta[property="og:url"]', set(p.url))
    // A preview with no picture of its own keeps the site's default image.
    .on('meta[property="og:image"]', p.image ? set(p.image) : {})
    // An image of unknown size (a calendar event's own picture) drops the
    // site banner's 1200x630 rather than lying about it.
    .on('meta[property="og:image:width"]', p.image ? (p.w ? set(String(p.w)) : drop) : {})
    .on('meta[property="og:image:height"]', p.image ? (p.h ? set(String(p.h)) : drop) : {})
    .on('meta[name="twitter:title"]', set(p.title))
    .on('meta[name="twitter:description"]', set(p.desc))
    .on('meta[name="twitter:image"]', p.image ? set(p.image) : {})
    .transform(new Response(res.body, { status: 200, headers: previewHeaders(res) }));
}

function previewHeaders(res) {
  const headers = new Headers(res.headers);
  // The shell's validators describe the GENERIC document; answering a later
  // If-None-Match with 304 would hand a browser the wrong page's cached copy.
  headers.delete("ETag");
  headers.delete("Last-Modified");
  headers.delete("Content-Length");
  return headers;
}

// The bare OBS bar (/ticker?bar=1) may be framed by any site; Zaven's smart
// mirror embeds it (2026-10-17). It is a non-interactive strip of public
// prices with nothing to click, so framing can't be used to trick a click.
// Everything else keeps _headers' policy, including /ticker without bar=1,
// which is the full SPA tab, and ?embed=1, which only packs.ink frames.
function isTickerBar(url) {
  return url.pathname === "/ticker" && url.searchParams.get("bar") === "1";
}

function frameableBar(res) {
  const headers = new Headers(res.headers);
  headers.delete("X-Frame-Options");
  const csp = headers.get("Content-Security-Policy");
  if (csp) headers.set("Content-Security-Policy", csp.replace(/frame-ancestors\s+[^;]*/, "frame-ancestors *"));
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // www → apex. The www record still points at Netlify's load balancer,
    // grey-clouded, which is what has been serving this 301 since the
    // cutover. wrangler.toml routes www.packs.ink/* here as well, so the
    // moment that record is orange-clouded this answers first and Netlify is
    // never reached — the last step before the Netlify site can be deleted.
    if (url.hostname === "www.packs.ink") {
      return Response.redirect("https://packs.ink" + url.pathname + url.search, 301);
    }

    // A static site has nothing to POST to. Answering early also keeps the
    // request body untouched: the fallback below re-uses `request` as the init
    // for a second fetch, and a body that was already consumed by the first
    // ASSETS.fetch throws ("ReadableStream is disturbed") — a 500 for every
    // scanner POST or cross-origin preflight that lands on a route path.
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed", {
        status: 405,
        headers: { Allow: "GET, HEAD" },
      });
    }

    // Decklist card art on Compete comes from the Play Hub's image bucket. Proxied (CSP stays
    // as it is, and the edge caches it) but ONLY the exact shape of a card file: a bucket path
    // with ../ would otherwise reach any Google Cloud Storage bucket through us.
    if (url.pathname.startsWith(RPH_IMG_PREFIX)) {
      if (!RPH_IMG_RE.test(url.pathname) || url.search) return new Response("Bad request", { status: 400 });
      return proxyImage(request, RPH_IMG_PREFIX, RPH_IMG_ORIGIN);
    }
    for (const [prefix, origin] of PROXIES) {
      if (url.pathname.startsWith(prefix)) return proxyImage(request, prefix, origin);
    }

    // Live event data for Compete and the Discord bot: the Play Hub, slimmed and
    // edge-cached (worker/live_api.mjs, routes and shapes in live/rph.mjs).
    if (url.pathname.startsWith("/live-api/")) return liveApi(request, env, ctx, { sbRpc, sbGet });

    // packs.ink/ja/decks?deck=... -> /decks?deck=...&hl=ja (and /de/ /fr/ /it/ /en/,
    // /jp/ for Japanese). Only reached on an asset miss, and nothing the site
    // ships lives under a two-letter top-level folder. See worker/lang_alias.mjs.
    const langTarget = langAliasTarget(url);
    if (langTarget) return Response.redirect(langTarget, 302);

    // Pretty URL for the standalone policy. Google's OAuth verification crawler
    // reads this without running JavaScript, so it must serve the real static
    // file rather than the SPA shell. Fetch the PRETTY path, never
    // "/privacy.html": the asset layer 307s an explicit .html filename back to
    // the pretty URL, and returning that here would loop.
    if (url.pathname === "/privacy") {
      return env.ASSETS.fetch(new Request(new URL("/privacy", url.origin), request));
    }

    // Legacy path for the Swiss simulator (now /swiss, an asset the layer
    // serves directly). A redirect that keeps the query is what the old
    // "fetch /swiss.html" rewrite could not do: the asset layer 307'd it to
    // /swiss and the worker had already dropped ?embed=1 in building the URL.
    if (url.pathname === "/lab/swiss") {
      return Response.redirect(new URL("/swiss" + url.search, url.origin).toString(), 301);
    }

    // The stream ticker lives at /ticker with NO explicit route: Workers
    // Assets' pretty-URL handling serves ticker.html for it via the asset
    // fall-through below, with the query intact. Do not add a route that
    // fetches "/ticker.html" — the assets layer 307s that to /ticker, and the
    // redirect DROPS the query, which is both the OBS overlay's whole config
    // (?bar=1&...) and the Analytics tab's ?embed=1. Same 307 that moved the
    // Swiss sim off /lab/swiss.

    // /ticker is TWO pages behind one path. With ?bar= or ?embed= it is the
    // raw overlay page (ticker.html, which the assets layer's pretty-URL
    // handling serves, query intact); without them it is the SPA's
    // Analytics >> Stream Ticker tab, because /ticker is the URL we advertise
    // to streamers and it has to read as part of the site rather than as a
    // detached page.
    // WARNING: every OBS browser source already in the wild points at
    // /ticker?bar=1&..., so they keep getting byte-identical behaviour. Never
    // make the SPA the answer for ?bar= — that breaks live overlays silently,
    // and we would hear about it from viewers, not from an error.
    const tickerIsSpa = url.pathname === "/ticker" &&
      !url.searchParams.has("bar") && !url.searchParams.has("embed");

    // Decks, tournaments and calendar events (worker/previews.mjs). Same rule
    // as the card preview: any failure serves the plain shell.
    // Runs BEFORE the asset lookup: a short deck link is /?d=<code>, and "/"
    // is an asset that would otherwise answer first.
    const isBot = PREVIEW_BOT_RE.test(request.headers.get("User-Agent") || "");
    const sp = url.searchParams;
    const otherPreview = !isBot ? null
      : (url.pathname === "/" || url.pathname === "/decks") && (sp.has("deck") || sp.has("d")) ? () => deckPreview(url, sbGet, sbRpc)
      : url.pathname === "/decks" && sp.has("tourney") ? () => tournamentPreview(url, sbGet)
      : url.pathname === "/calendar" && sp.has("ce") ? () => calendarPreview(url, sbGet)
      : url.pathname === "/stores" || (url.pathname === "/elo" && sp.get("sub") === "stores") ? () => storePreview(url, sbGet)
      : url.pathname === "/news" && sp.has("na") ? () => newsPreview(url, sbGet)
      : competeUrl(url) ? () => competePreview(url, sbGet, sbRpc)
      : null;
    if (otherPreview) {
      const plain = await env.ASSETS.fetch(new Request(new URL("/", url.origin)));
      if (plain.ok) {
        let preview = null;
        try { preview = await withTimeout(otherPreview(), PREVIEW_TIMEOUT_MS); } catch { preview = null; }
        if (preview) return rewritePreview(plain, preview);
        return new Response(plain.body, { status: 200, headers: plain.headers });
      }
    }
    const asset = tickerIsSpa ? null : await env.ASSETS.fetch(request);
    if (asset && asset.status !== 404) return isTickerBar(url) ? frameableBar(asset) : asset;

    // A missing FILE gets a real 404. Serving the SPA shell for
    // /Logos/typo.png or /scanner/old.onnx returns 200 text/html under an
    // asset URL: the service worker's image branch would store that HTML in
    // the deploy-surviving image cache, a JSON fetch would throw on it, and
    // crawlers would index a duplicate page. SPA routes never carry a dot in
    // the path (deck/set/collection ids travel in the query), so "last
    // segment contains a dot" separates the two cleanly. /Index.html is kept
    // as a route on purpose: sw.js precaches that key as the offline shell.
    const last = url.pathname.slice(url.pathname.lastIndexOf("/") + 1);
    if (last.includes(".") && url.pathname !== "/Index.html") {
      return new Response("Not found", {
        status: 404,
        headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
      });
    }

    // A route with a trailing slash (/decks/, /calendar/) would get the shell
    // AT that path, and every relative URL in it (styles.css?v=, Logos/...,
    // scanner.js) then resolves under /decks/ and 404s by the dot rule above:
    // an unstyled page with broken images. Send it to the canonical path.
    if (url.pathname.length > 1 && url.pathname.endsWith("/")) {
      return Response.redirect(url.origin + (url.pathname.replace(/\/+$/, "") || "/") + url.search, 301);
    }

    // A single-segment path that is not a page of the app (/definitely-not-a-page)
    // still gets the shell, because the app tells the visitor the link is
    // gone and sends them home, but with a real 404 so crawlers drop it, and
    // noindex for the ones that ignore the status. Never conditional (no 304).
    if (isUnknownSpaPath(url.pathname)) {
      const plain = await env.ASSETS.fetch(new Request(new URL("/", url.origin)));
      if (plain.ok) {
        const headers = previewHeaders(plain);
        headers.set("Cache-Control", "no-store");
        return new HTMLRewriter()
          .on("head", { element(el) { el.append('<meta name="robots" content="noindex">', { html: true }); } })
          .transform(new Response(plain.body, { status: 404, headers }));
      }
    }

    // SPA fallback. 200, not a redirect, so the original path survives in
    // window.location.pathname for the client router to parse (/decks,
    // /screener, ?deck=…&token=… and friends).
    //
    // Fetches "/" rather than "/index.html": the asset layer canonicalises an
    // explicit index filename by 307-redirecting it to the directory, and a
    // redirect's (empty) body served as a 200 is a blank page.
    //
    // `request` is passed as the init so the client's conditional headers
    // (If-None-Match) travel with it. When the asset layer answers 304 the
    // 304 must be returned AS IS: re-wrapping it as a 200 hands the browser an
    // empty body for a reloaded /decks or /screener — a blank page — and the
    // service worker would then cache that empty document as the offline
    // shell. Anything else that is not a 200 (a 5xx from the asset layer) is
    // passed through too, rather than dressed up as success.
    // Only for a link-preview fetcher. The rewrite costs two database reads
    // and returns the shell with no ETag, so a PERSON on a card link waited on
    // both and re-downloaded the whole shell every time, for meta tags only a
    // bot reads. People get the ordinary shell (and its 304) below.
    // A tier list link carries its set and title in the query, so the
    // preview can name them (worker/tierlist.mjs). Bare: no picture.
    if (isBot && url.pathname === "/tierlist"
        && ["ts", "tc", "tid"].some((k) => url.searchParams.has(k))) {
      const plain = await env.ASSETS.fetch(new Request(new URL("/", url.origin)));
      if (plain.ok) {
        let preview = null;
        try { preview = await withTimeout(tierPreview(url.search, sbGet), PREVIEW_TIMEOUT_MS); } catch { preview = null; }
        if (preview) return rewritePreview(plain, preview);
        return new Response(plain.body, { status: 200, headers: plain.headers });
      }
    }
    const cardParam = url.pathname === "/cards" && isBot
      ? url.searchParams.get("card") : null;
    if (cardParam) {
      // No conditional headers: the rewritten page must be a full 200.
      const plain = await env.ASSETS.fetch(new Request(new URL("/", url.origin)));
      if (plain.ok) {
        let preview = null;
        try { preview = await withTimeout(cardPreview(cardParam), PREVIEW_TIMEOUT_MS); } catch { preview = null; }
        if (preview) return rewritePreview(plain, preview);
        return new Response(plain.body, { status: 200, headers: plain.headers });
      }
    }

    const shell = await env.ASSETS.fetch(new Request(new URL("/", url.origin), request));
    if (shell.status === 304 || !shell.ok) return shell;
    return new Response(shell.body, { status: 200, headers: shell.headers });
  },
};
