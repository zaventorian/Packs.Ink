// packs.ink - service worker
// Bump CACHE_VERSION whenever Index.html or core assets change to force clients to update.
const CACHE_VERSION = 'packsink-v618';
// Card art + other images live in their own cache that is NOT wiped on
// deploys. Before this existed, every CACHE_VERSION bump threw away every
// runtime-cached card image, so devices never accumulated art for offline
// use. Image bytes at a given URL are immutable (Lorcast/TCGplayer art URLs
// never change content), so keeping them across app versions is safe. The
// in-app "offline images" downloader writes into this same cache.
const IMG_CACHE = 'packsink-img-v1';
// The card scanner's heavy assets: the PP-OCR models (13 MB), onnxruntime's wasm
// (11 MB), the vendored OpenCV (10 MB) and the card indexes (3.3 MB). They used
// to land in the per-deploy cache, so every deploy made every returning scanner
// user fetch ~37 MB again. They live here instead and survive deploys.
// ⚠ It is keyed by EXACT URL and served cache-first, so what makes it safe is that
// no file here ever changes content under a URL it is already cached at:
//   - the indexes carry ?v= (scanner.js IDXV / TXTV); caching a new ?v= evicts the
//     old entry for the same path.
//   - everything else (models, ort, opencv) is versioned by THIS NAME. Bump it when
//     any of them changes; activate then deletes the old cache.
// node scripts/test_scanner_asset_cache.mjs fails when a file's bytes change and
// its version did not — the one mistake a persistent cache turns permanent.
const SCAN_CACHE = 'packsink-scan-v1';
const SCAN_ASSET_RE = /^\/(scanner\/|vendor\/ort\/|vendor\/opencv\/)/;
const CORE_ASSETS = [
  // '/' only. '/Index.html' used to be listed too, and on Cloudflare that is a
  // second URL answering with the same 1 MB shell, so every install (every
  // CACHE_VERSION bump) downloaded it twice. The navigation handler below still
  // writes and reads the '/Index.html' key, and falls back to '/'.
  '/',
  // Vendored core libs (formerly unpkg). Precached so the app boots offline and
  // can never be left half-loaded by a CDN outage. ?v= busts on a re-vendor.
  '/vendor/react.production.min.js?v=254',
  '/vendor/react-dom.production.min.js?v=254',
  '/vendor/htm.js?v=254',
  '/vendor/supabase.js?v=254',
  '/styles.css?v=618',
  '/logo.js?v=348',
  // scanner*.js intentionally NOT precached: the scanner is a modal most
  // visits never open — it runtime-caches on first use instead of costing
  // every visitor ~58KB at SW install.
  '/manifest.json',
  '/icon-192.png?v=5',
  '/icon-512.png?v=5',
  '/apple-touch-icon.png?v=5',
  // the 240px wordmark the nav/footer/boot card use; the 1200px original is
  // only fetched (and runtime-cached) when a poster or tile export needs it
  '/Logos/packs-ink-logo-sm.png?v=5'
];

// What the app cannot boot offline without. These are cached all-or-nothing:
// if one fails (a flaky connection mid-update) the INSTALL fails, so the
// working worker and its cache stay in charge and the browser retries the
// update later. Swallowing every failure let a new worker activate without the
// shell, delete the old cache on activate, and then the controllerchange
// reload landed on nothing offline (review, 2026-10-06). The rest (icons,
// manifest, wordmark) stays best-effort.
const coreRequired = (a) => a === '/' || a.startsWith('/vendor/') || a.startsWith('/styles.css');

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION).then((cache) => Promise.all([
      cache.addAll(CORE_ASSETS.filter(coreRequired)),
      ...CORE_ASSETS.filter((a) => !coreRequired(a)).map((a) => cache.add(a).catch(() => null)),
    ]))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_VERSION && k !== IMG_CACHE && k !== SCAN_CACHE).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// Cache a response if it's usable. Cross-origin <img> loads are no-cors →
// the response is "opaque" (status 0, res.ok === false) but still perfectly
// renderable and cacheable. The old `if (res.ok)` guard silently rejected
// every opaque response, which meant NO card art was ever cached — the image
// branch below was dead code. Network errors still reject the fetch promise,
// so a true failure is never cached; the residual risk is caching an opaque
// 404, which the next online revalidation overwrites.
const cacheable = (res) => res && (res.ok || res.type === 'opaque');

// A storage image answered with one of these is asked again (see the image
// branch). Retry-After is honoured up to 15s; otherwise ~2s, then ~6s, with
// jitter so a grid's worth of retries doesn't arrive as one second burst.
const SW_RETRY_STATUS = new Set([429, 500, 502, 503, 504]);
const swRetryDelayMs = (res, attempt) => {
  const ra = Number(res.headers && res.headers.get('retry-after'));
  if (Number.isFinite(ra) && ra > 0) return Math.min(ra, 15) * 1000;
  return (attempt === 0 ? 2000 : 6000) + Math.floor(Math.random() * 1500);
};

// Standalone documents served at a dot-free path. A navigation to one must
// never replace the offline app shell (/Index.html): /picks and /box were
// missing from this list, so opening either one made it the page every route
// showed offline (review, 2026-10-06). scripts/test_sw_shell_pages.mjs fails
// when build_dist ships a standalone .html page that is not listed here.
const NON_SHELL_PAGES = ['/privacy', '/swiss', '/ticker', '/lab/swiss', '/picks', '/box'];

// The cross-origin hosts the site loads images from. A fetch() from a service
// worker is checked against connect-src, not img-src, so every one of these
// must be in connect-src in _headers — scripts/test_csp_headers.mjs holds this
// list and _headers to each other. An image on any OTHER host is not ours (a
// browser extension's, typically) and is left to the browser: re-fetched from
// here it hits connect-src, breaks, and files a CSP report. That is what an
// extension's product-images.tcgplayer.com images did on 2026-09-28.
// api.qrserver.com is in img-src too, but skipped outright below.
const SW_IMAGE_HOSTS = [
  'umwqowkiatjjltologrd.supabase.co',
  'cards.lorcast.io',
  'tcgplayer-cdn.tcgplayer.com',
  'ravensburger.cloud',
  '*.ebayimg.com',
  'lh3.googleusercontent.com',
  'tile.openstreetmap.org',
];
const swImageHost = (host) => SW_IMAGE_HOSTS.some((h) => (h.startsWith('*.') ? host.endsWith(h.slice(1)) : host === h));

// Every other cross-origin request the SW may re-fetch: exactly the page's
// connect-src hosts (scripts/test_csp_headers.mjs holds this list and _headers
// to each other). A request to any other host is not ours - Chrome's own
// Translate stylesheets on www.gstatic.com, an extension's assets - and is left
// to the browser. Re-fetched from here it hits connect-src and fails, which
// broke page translation and filed JAVASCRIPT-1N (2026-10-02).
const SW_CONNECT_HOSTS = [
  'static.cloudflareinsights.com',
  'api.zippopotam.us',
  'tcg.ravensburgerplay.com',
  'api.ravensburgerplay.com',
  'cdn.jsdelivr.net',
  'js.sentry-cdn.com',
  'browser.sentry-cdn.com',
  '*.ingest.sentry.io',
  '*.sentry.io',
  'fonts.googleapis.com',
  'fonts.gstatic.com',
];
const swConnectHost = (host) => SW_CONNECT_HOSTS.some((h) => (h.startsWith('*.') ? host.endsWith(h.slice(1)) : host === h));

// Fetch strategy:
//   - Navigation requests (HTML): network-first, fall back to cached Index.html offline.
//   - Images (card art on lorcast.io / tcgplayer-cdn / etc + same-origin art):
//     stale-while-revalidate into the deploy-surviving IMG_CACHE.
//   - Same-origin static assets: cache-first.
//   - Supabase API + TCGCSV + Lorcast API + QR service: always network (no caching of dynamic data).
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  // Never cache: SIGNED private-storage URLs (scanner review photos —
  // createSignedUrl(…, 600) — must expire with their signature, not live on
  // in the image cache) and the old third-party QR service (a deck's share
  // URL, token included, was the cache key). Both were destination:"image",
  // so they slipped past the data-API skip below. The QR is drawn locally
  // since v373; the host stays here for any document cached from before.
  if (url.pathname.includes('/storage/v1/object/sign/') || url.hostname.endsWith('qrserver.com')) return;
  // Foil masks (the enlarged card's Foil button): the browser's own cache keeps them a
  // week. Stored here they would be opaque, which counts as megabytes of quota each.
  if (url.hostname === 'ravensburger.cloud' && /^\/ci\/.+\/(mask|foil)$/.test(url.pathname)) return;

  // Images — card art (same-origin /img-proxy/ + /tcg-img-proxy/, Logos,
  // ink/rarity icons, direct tcgplayer-cdn art, Supabase-storage prestaged
  // art, lorcast.io). Stale-while-revalidate into IMG_CACHE so art
  // accumulates on the device and survives deploys. This branch runs BEFORE
  // the data-API skip on purpose: prestaged card art is served from Supabase
  // storage, and PostgREST/data responses are never destination:"image" so
  // they still fall through to the skip below.
  // Someone else's image: see SW_IMAGE_HOSTS.
  if (req.destination === 'image' && url.origin !== self.location.origin && !swImageHost(url.hostname)) return;
  // ⚠ Our own image proxies are images whatever the request says. The offline
  // image downloader fetch()es them (destination ''), which used to fall into
  // the generic same-origin branch below: each one was stored in the
  // per-deploy cache AND, by the downloader, in IMG_CACHE — "All cards" held
  // ~270 MB twice until the next deploy (review, 2026-10-06).
  const proxied = url.origin === self.location.origin && /^\/(tcg-)?img-proxy\//.test(url.pathname);
  // Lorcast art is content-addressed (a re-render gets a new ?<stamp>), so a
  // cached copy of a versioned /img-proxy/ URL is final: no background
  // re-fetch, which was a Worker invocation per view. TCGplayer photos are
  // NOT (a placeholder is swapped at the same URL), so they keep revalidating.
  const storageArt = url.hostname.endsWith('supabase.co') && url.pathname.includes('/storage/v1/object/public/');
  // Supabase-storage art that carries ?v= is versioned the same way (the
  // localized card art's v is a hash of its source; Coconut's is a rev that
  // is bumped on every re-render), so a cached copy is final too. Without
  // this every view of a Japanese grid re-asked storage for every card on
  // screen, and that repeat traffic is what tripped its rate limit.
  const immutableHit = (proxied && url.pathname.startsWith('/img-proxy/') && url.search.length > 1)
    || (storageArt && url.searchParams.has('v'));
  if (req.destination === 'image' || proxied || url.hostname.endsWith('lorcast.io')) {
    // ⚠ The cache is keyed by URL, not by request mode. Supabase-storage art
    // (prestaged cards, Coconut, collectibles) is the one card art NOT routed
    // through a same-origin proxy, so a plain <img> caches an OPAQUE response
    // for it — and a later crossOrigin="anonymous" load of the same URL (the
    // deck poster, any canvas export) was handed that opaque response, which
    // the browser rejects for a CORS request. The poster's fallback then
    // reloaded it without CORS: visible on screen, blank in the export. Every
    // Set 14 card vanished from exported posters this way. Storage sends
    // ACAO:*, so fetch it in CORS mode always — a CORS response satisfies a
    // plain <img> too — and never serve an opaque hit to a CORS request.
    const corsable = storageArt;
    const netReq = corsable && req.mode !== 'cors'
      ? new Request(req.url, { mode: 'cors', credentials: 'omit' })
      : req;
    // ⚠ Storage rate-limits a burst: scrolling a Japanese card grid asks it
    // for a few hundred images in a minute, and past ~180 it answered 429.
    // Handed straight to an <img>, a 429 is a broken tile until the page is
    // reloaded (2026-10-07: four Attack of the Vine! tiles). So a refused or
    // failed storage response is asked again, twice, after a pause; the page
    // only sees the error if all three attempts fail.
    const fetchArt = (attempt) => fetch(netReq)
      .catch((err) => (netReq === req ? Promise.reject(err) : fetch(req)))
      .then((res) => {
        if (!corsable || attempt >= 2 || !res || !SW_RETRY_STATUS.has(res.status)) return res;
        return new Promise((ok) => setTimeout(ok, swRetryDelayMs(res, attempt))).then(() => fetchArt(attempt + 1));
      });
    event.respondWith(
      caches.open(IMG_CACHE).then((cache) =>
        // Global match (not cache.match) so precached entries in the
        // versioned cache (icons, wordmark) also satisfy image requests.
        caches.match(req).then((hit) => {
          const cached = hit && hit.type === 'opaque' && (req.mode === 'cors' || corsable) ? null : hit;
          if (cached && immutableHit) return cached;
          const fetchPromise = fetchArt(0)
            .then((res) => {
              if (cacheable(res)) cache.put(req, res.clone());
              return res;
            })
            // Offline, an opaque hit still serves a plain <img>; only a CORS
            // request must never be handed one.
            .catch(() => (req.mode === 'cors' ? cached : hit));
          return cached || fetchPromise;
        })
      )
    );
    return;
  }

  // Skip data APIs entirely — they should always hit the network. /live-api is
  // same-origin, so without this line the cache-first branch below would pin the
  // first standings anyone saw until the next deploy.
  if (url.origin === self.location.origin && url.pathname.startsWith('/live-api/')) return;
  if (
    url.hostname.endsWith('supabase.co') ||
    url.hostname.endsWith('tcgcsv.com') ||
    url.hostname.endsWith('lorcast.com')
  ) return;

  // Navigation / HTML requests: network-first.
  if (req.mode === 'navigate' || (req.headers.get('accept') || '').includes('text/html')) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          // Only overwrite the offline app shell with a successful response for
          // the SPA itself — NOT a real non-SPA document and NOT a 404/5xx
          // error page. Otherwise visiting a standalone page (or hitting a
          // mid-deploy hiccup) would make it the permanent offline shell — the
          // Analytics » Swiss Odds tab iframes /swiss?embed=1, so that
          // navigation happens on every visit, not just typed URLs. The
          // dot-check covers every file-ish path (privacy.html, swiss.html,
          // ticker.html, robots.txt, sitemap.xml, manifest.json, …); SPA
          // routes are dot-free.
          if (res.ok && !url.pathname.includes('.') && !NON_SHELL_PAGES.includes(url.pathname)) {
            const copy = res.clone();
            caches.open(CACHE_VERSION).then((c) => c.put('/Index.html', copy));
          }
          return res;
        })
        // Fall back to '/' when the '/Index.html' key is absent. On Cloudflare
        // /Index.html is an asset MISS (dist/ ships index.html lowercase) that
        // the worker answers with the SPA shell, so the precache normally
        // succeeds — but '/' is precached either way, so this closes the
        // window between SW install and the first intercepted navigation,
        // where an offline visitor would otherwise get nothing.
        .catch(() => caches.match('/Index.html').then((r) => r || caches.match('/')))
    );
    return;
  }

  // Scanner models / wasm / indexes: cache-first in the deploy-surviving
  // SCAN_CACHE (see its declaration for why exact-URL keys are safe here).
  if (url.origin === self.location.origin && SCAN_ASSET_RE.test(url.pathname)) {
    event.respondWith(
      caches.open(SCAN_CACHE).then((cache) =>
        cache.match(req).then((hit) => hit || fetch(req).then((res) => {
          // An HTML body under an asset URL is the SPA fallback answering a
          // MISSING file. Never keep it: it would be served as that model forever.
          if (res.ok && !(res.headers.get('content-type') || '').includes('text/html')) {
            const copy = res.clone();
            cache.put(req, copy)
              .then(() => cache.keys())
              .then((keys) => Promise.all(keys
                .filter((k) => { const u = new URL(k.url); return u.pathname === url.pathname && u.search !== url.search; })
                .map((k) => cache.delete(k))))
              .catch(() => {});
          }
          return res;
        }))
      )
    );
    return;
  }

  // App-shell styles/scripts (styles.css, logo.js, the i18n dictionaries):
  // network-first, same as the
  // HTML — so a freshly-served (network-first) Index.html is NEVER paired with
  // a STALE cache-first stylesheet. That skew is what rendered the home page's
  // mover tiles at giant natural-image size after a deploy until the visitor
  // hard-refreshed. Falls back to cache only when the network is unreachable.
  if (url.origin === self.location.origin && /\/(styles\.css|logo\.js|scanner\.js|scanner-worker\.js|scanner-ocr-worker\.js|scanner-art-worker\.js|i18n\/[a-z]{2}\.js)$/.test(url.pathname)) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) { const copy = res.clone(); caches.open(CACHE_VERSION).then((c) => c.put(req, copy)); }
          return res;
        })
        // ignoreSearch so a fresh Index.html asking for styles.css?v=156 can
        // still fall back to a cached ?v=155 when offline mid-version-bump.
        .catch(() => caches.match(req, { ignoreSearch: true }))
    );
    return;
  }

  // Same-origin assets: cache-first. An HTML document is never stored under a
  // non-document URL: a request for a missing file could otherwise pin the SPA
  // shell under that asset's key until the next CACHE_VERSION bump.
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.match(req).then((cached) => {
        return (
          cached ||
          fetch(req).then((res) => {
            if (res.ok && !(res.headers.get('content-type') || '').includes('text/html')) {
              const copy = res.clone();
              caches.open(CACHE_VERSION).then((c) => c.put(req, copy));
            }
            return res;
          })
        );
      })
    );
    return;
  }

  // Cross-origin non-image (Google Fonts CSS, etc.): stale-while-revalidate.
  // Someone else's request: see SW_CONNECT_HOSTS.
  if (!swConnectHost(url.hostname)) return;
  event.respondWith(
    caches.match(req).then((cached) => {
      const fetchPromise = fetch(req)
        .then((res) => {
          if (cacheable(res)) {
            const copy = res.clone();
            caches.open(CACHE_VERSION).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(() => cached);
      return cached || fetchPromise;
    })
  );
});
