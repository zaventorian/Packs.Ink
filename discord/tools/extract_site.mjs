// extract_site.mjs — copy the site's own helpers into the Worker, verbatim.
//
//   node tools/extract_site.mjs          # writes src/site.generated.js
//
// The bot must say the same things the site says about a price: the same
// "1W" change, the same "Cheapest in 12 months", the same affiliate link, the
// same release calendar. Each of those shipped wrong at least once on the site
// before it was right, so the Worker gets a COPY of that code rather than a
// second implementation. The copy is committed (the Worker has no Index.html to
// read at runtime), and scripts/test_discord_bot.mjs fails the moment any
// copied statement no longer appears verbatim in Index.html — so a stale copy
// is a red guard, never a silent disagreement. Re-run this to refresh it.
import { writeFileSync } from "node:fs";
import { closureSource } from "./sitecode.mjs";

export const WANT = [
  // prices
  "computeSeriesDeltas", "CARD_DELTA_WINDOWS", "priceStanding", "seriesPricedOn",
  // a sealed Low under a fifth of Market is one bad listing: Market stands in
  "fixSealedLows", "SEALED_LOW_MIN_RATIO",
  // links
  "tcgUrl", "tcgSetSearchUrl", "TCG_AFFILIATE_BASE", "amazonForSealed",
  // release calendar
  "SET_RELEASE_DATES", "UPCOMING_SET_NAMES", "PRODUCT_RELEASE_DATES", "CALENDAR_KINDS",
  "calendarSetEntries", "calendarEstimatedSetEntries", "calendarSetEstimates",
  "calendarProductEntries", "calendarMergeEvents", "calendarUpcoming",
  "calEventTitle", "calEventSubtitle", "calEventFullLabel", "calEstimated", "calRegionOf",
  "calTodayYmd", "calAddDays",
  // "near me": postal codes and towns, the same walk the site's event finder does
  "SC_GEO_COUNTRIES", "scPostalCandidates", "scNormalizePostal", "scZippo", "scRankPlaces",
  "scLocalTime12",
  // graded + raw eBay sales: which rollup row belongs to which printing, and
  // the site's rule for when a card's graded sales are split by printing at
  // all (a card must actually carry two catalog printings — a foil-only
  // Challenge Promo is one market whatever a seller wrote) and which tier row
  // prices a printing. A named variant's base reads "Normal" (canonicalGradedSlot).
  "gradedSlotBucket", "rawSaleMatch",
  "gradedCatalogBuckets", "gradedSplitTiers", "buildGradedPriceIndex", "makeGradedPrintingLookup",
  "canonicalGradedSlot", "SPLIT_PRINTING_CARD_IDS",
  // /open: the site's pack slots and pull rates, so a simulated pack is the
  // same pack Analytics » Simulator opens
  "simPack", "getPull",
  // /new: the reveal reel, run when someone asks — over the daily index plus
  // any card that has landed since — and the catalog rules a card that landed
  // after the build still has to pass (display names, promo rarity,
  // suppressed rows, pid overrides, the cards that are not cards of their own)
  "revealRotation", "revealSetLabel", "REVEAL_WINDOW_HOURS", "REVEAL_MAX_CARDS",
  "SET_DISPLAY_NAMES", "SET_ORDER", "PROMO_RARITY_SETS", "normalizeRarity",
  "SUPPRESSED_CARD_IDS", "TCG_PID_OVERRIDES", "COLLECTOR_NUMBER_OVERRIDES", "EXTRAS_MAP", "CONNECTING_FOILS",
  // /decks: the deck poster's numbers, order and labels — the bot draws the
  // site's poster (src/deckimage.js), so it must count and sort exactly as
  // DeckPosterModal does. The price totals run at BUILD time (they need the
  // whole catalog); everything else runs per request.
  "posterDeckCards", "posterDeckInks", "posterVariantsByName", "posterDeckCosts",
  "posterCostBuckets", "posterOrderedSegments", "posterCurveMax", "posterDeckStats",
  "posterInkSlices", "posterTypeSlices", "posterInkwellSlices", "posterLegendShape",
  "posterTitleSize", "posterMetaLine", "posterInkLabel", "posterBgColors",
  "deckDisplayTitle", "isLandscapeCard", "groupLandscapeRuns", "landscapeRunSpan",
  "POSTER_LSCAPE_BADGE_ROOM", "INK_COLORS", "displayUrl",
  // /decks mine / favorites: a user's deck is stored encoded ("e1:", see the
  // site's deck codec), so the bot reads it the way the site does, and encodes
  // a card id the same way to filter on it.
  "decDeckMeta", "decDeckCards", "encDeckDet",
  // the poster's "Not tournament legal" banner: the site's one rulebook, which
  // knows a Super Sealed event's decks are not held to constructed rules
  "checkDeckLegality", "COCONUT_SET_NAME",
  // Format Coconut's leader tile: the leader (and its bonus card) by slug, and
  // the leader art the build bakes
  "getCoconutCard", "COCONUT_CARDS", "coconutArtUrl",
];
// Browser-derived constants the closure would otherwise drag in. SITE_ORIGIN
// reads window.Capacitor for the native app; the bot is always the web.
// _t / _term are the site's translation layer; the bot speaks English, which is
// exactly what they return when no dictionary is loaded.
const STUBS = {
  SITE_ORIGIN: '"https://packs.ink"',
  _t: "(s, v) => !v ? s : String(s).replace(/\\{(\\w+)\\}/g, (m, k) => (v[k] != null ? v[k] : m))",
  _term: "(kind, v) => v",
};

export function generate() {
  const { names, stmts } = closureSource(WANT, { stop: Object.keys(STUBS) });
  const head = [
    "// GENERATED by discord/tools/extract_site.mjs from Index.html — do not edit.",
    "// Each statement below is copied VERBATIM from the site; the guard test",
    "// (scripts/test_discord_bot.mjs) fails when one no longer matches. Re-run",
    "// `node discord/tools/extract_site.mjs` after changing any of them on the site.",
    "/* eslint-disable */",
    ...Object.entries(STUBS).map(([k, v]) => `const ${k} = ${v};`),
    "",
  ];
  const body = stmts.map((s) => "// ---- site ----\n" + s);
  const tail = ["", `export { ${names.sort().join(", ")} };`, ""];
  // LF throughout, whatever the checkout: the copy is compared (EOL-folded)
  // against Index.html, and a mixed-EOL file is noise in every diff.
  return (head.join("\n") + body.join("\n") + tail.join("\n")).replace(/\r\n/g, "\n");
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, "/").replace(/^\/?/, "/")}` || process.argv[1].endsWith("extract_site.mjs")) {
  const out = new URL("../src/site.generated.js", import.meta.url);
  const src = generate();
  writeFileSync(out, src);
  console.log(`wrote ${out.pathname} (${(src.length / 1024).toFixed(1)} KB)`);
}
