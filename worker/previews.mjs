// Link previews for decks, tournaments and calendar events, plus the table of
// SPA paths. Same rules as the card preview in index.js: bots only, one
// timeout, and EVERY failure (bad id, private deck, Supabase down) returns
// null so the plain shell is served. Values go into HTML attributes only
// through HTMLRewriter's setAttribute, which escapes them; the clamp below
// just keeps a pasted novel out of a preview.
//
// ⚠ Only PUBLIC decks are ever named. An unlisted deck's link is a secret and a
// private deck's name must not leave the database; the query asks for
// visibility=public explicitly rather than trusting RLS alone. User decks
// store their name as an "e1:" blob (decrypted client-side), so those preview
// by their inks or event context, never by name. profiles is not readable by
// the anon key, so there is no owner name.

import { titleOf } from "../live/circuit.mjs";
import { profile as playerProfile } from "./live_profiles.mjs";
import { faceScore } from "../live/engine.mjs";
import { listsByEvent, nameTerms, pickTournament } from "../live/pklists.mjs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHORT_CODE_RE = /^[A-Za-z0-9]{6,24}$/;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const clean = (s, max = 160) => String(s ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

function ymd(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ""));
  return m && MONTHS[+m[2] - 1] ? `${MONTHS[+m[2] - 1]} ${+m[3]}, ${m[1]}` : null;
}
function zoned(iso, tz) {
  const d = new Date(iso);
  if (isNaN(d)) return null;
  try { return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: tz || "UTC" }).format(d); }
  catch { return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" }).format(d); }
}
const ordinal = (n) => { const v = n % 100; return n + (["th", "st", "nd", "rd"][(v - 20) % 10] || ["th", "st", "nd", "rd"][v] || "th"); };
const FORMAT_NAMES = { core: "Core", infinity: "Infinity" };
const fmtName = (f) => FORMAT_NAMES[String(f || "").toLowerCase()] || clean(f, 30);

// ── Pictures ────────────────────────────────────────────────────────────────
// A link shows the card its page is about: a deck's best-known card, for a tournament or an
// event the winner's, for a player their latest list's. A picture is never worth the title:
// whatever has not arrived PICTURE_MS after the preview began is left out.
const PICTURE_MS = 1100;
const cardPicture = (c) => (c ? (c.tcgplayer_product_id ? `https://tcgplayer-cdn.tcgplayer.com/product/${c.tcgplayer_product_id}_in_1000x1000.jpg` : c.image_large || null) : null);
const inTime = (picture, began) => Promise.race([picture.catch(() => null), new Promise((ok) => setTimeout(() => ok(null), Math.max(0, began + PICTURE_MS - Date.now())))]);
const FACE_COLS = "id,name,version,cost,card_type,rarity,image_large,tcgplayer_product_id";
/** The picture of a deck's best-known card. Row security only returns the cards of public decks. */
async function deckPicture(id, sbGet) {
  const rows = await sbGet(`deck_cards?select=card_id,quantity&deck_id=eq.${encodeURIComponent(id)}&limit=120`), qty = new Map();
  for (const r of rows || []) { const c = String(r.card_id).split("::")[0]; if (/^crd_[0-9a-f]{32}$/.test(c)) qty.set(c, (qty.get(c) || 0) + r.quantity); }
  if (!qty.size) return null; // an encrypted list, or an empty one
  const cards = await sbGet(`cards?select=${FACE_COLS}&id=in.(${[...qty.keys()].join(",")})`);
  const score = (c) => faceScore([c.name, c.version, qty.get(c.id) || 0, [], c.cost, c.card_type], c.rarity);
  return cardPicture((cards || []).sort((a, b) => score(b) - score(a))[0]);
}
const RES_COLS = "tournament_id,tournament_name,event_date,tournament_format,num_players,place,place_rank,player_name,deck_id";
/** One player's list at an event, or their latest list. */
async function playerPicture(profile, eventId, sbGet) {
  const p = profile.player, names = [p.handle, ...(p.handles || []).map((h) => h.handle)].filter(Boolean), ask = nameTerms(names);
  const evs = (profile.events || []).filter((e) => !eventId || e.id === eventId);
  if (!ask.length || !evs.length) return null;
  const rows = await sbGet(`tournament_results_v?select=${RES_COLS}&deck_visibility=eq.public&or=(${ask.map((t) => `player_name.ilike.*${encodeURIComponent(t)}*`).join(",")})&order=event_date.desc&limit=1000`);
  const held = listsByEvent(evs, names, rows), last = evs.filter((e) => held.has(e.id)).sort((a, b) => (a.date < b.date ? 1 : -1))[0];
  return last ? deckPicture(held.get(last.id)[0].deck_id, sbGet) : null;
}
/** The winner's list at an event. */
async function eventPicture(name, start, sbGet) {
  const day = (n) => new Date(Date.parse(start) + n * 864e5).toISOString().slice(0, 10);
  const rows = await sbGet(`tournament_results_v?select=${RES_COLS}&deck_visibility=eq.public&place_rank=eq.1&event_date=gte.${day(-1)}&event_date=lte.${day(2)}&limit=200`);
  const t = pickTournament((rows || []).filter((r) => r.deck_id).map((r) => ({ name: r.tournament_name, date: r.event_date, players: r.num_players, deck: r.deck_id })), { name, start });
  return t ? deckPicture(t.deck, sbGet) : null;
}

// /?d=<code> or ?deck=<uuid>[&token=…] -> preview or null.
// sbGet: GET helper; sbRpc: POST helper (short codes resolve through an RPC).
export async function deckPreview(url, sbGet, sbRpc) {
  const began = Date.now();
  let id = url.searchParams.get("deck");
  const code = url.searchParams.get("d");
  if (!id && code && SHORT_CODE_RE.test(code)) {
    const rows = await sbRpc("resolve_deck_short_code", { p_code: code });
    id = rows && rows[0] && rows[0].deck_id;
  }
  if (!id || !UUID_RE.test(id)) return null;
  const q = encodeURIComponent(id);
  const [decks, ctx] = await Promise.all([
    sbGet(`decks?select=name,inks&id=eq.${q}&visibility=eq.public&limit=1`),
    sbGet(`tournament_results_v?select=player_name,place,place_rank,tournament_name,deck_inks&deck_id=eq.${q}&deck_visibility=eq.public&limit=1`).catch(() => []),
  ]);
  const d = decks && decks[0];
  if (!d) return null;
  const image = await inTime(deckPicture(id, sbGet), began);
  const t = ctx && ctx[0];
  const inks = (Array.isArray(d.inks) && d.inks.length ? d.inks : t && t.deck_inks) || [];
  const named = typeof d.name === "string" && d.name && !d.name.startsWith("e1:") ? clean(d.name, 80) : "";
  const label = named || (inks.length ? inks.slice(0, 2).map((x) => clean(x, 20)).join("/") + " deck" : "Lorcana deck");
  const bits = [];
  if (t && t.tournament_name) {
    const place = t.place_rank ? ordinal(t.place_rank) + " place" : clean(t.place, 20);
    bits.push([t.player_name ? clean(t.player_name, 40) + "'s deck" : "Tournament deck", place && "- " + place, "at " + clean(t.tournament_name, 90)].filter(Boolean).join(" "));
  } else {
    bits.push("A public Lorcana deck.");
  }
  bits[0] = bits[0].replace(/\.?$/, ".");
  bits.push("See the full list, card prices and a printable poster on Packs.Ink.");
  return {
    title: label + " | Packs.Ink",
    desc: bits.join(" "),
    image,
    url: "https://packs.ink/decks?deck=" + id,
  };
}

// /decks?tourney=<uuid> -> event name, date, size, winner.
export async function tournamentPreview(url, sbGet) {
  const id = url.searchParams.get("tourney"), began = Date.now();
  if (!id || !UUID_RE.test(id)) return null;
  const q = encodeURIComponent(id);
  const [ts, win] = await Promise.all([
    sbGet(`tournaments?select=name,event_date,format,num_players&id=eq.${q}&limit=1`),
    sbGet(`tournament_results_v?select=player_name,deck_id,deck_visibility&tournament_id=eq.${q}&place_rank=eq.1&limit=1`).catch(() => []),
  ]);
  const t = ts && ts[0];
  if (!t || !t.name) return null;
  const facts = [fmtName(t.format), ymd(t.event_date), t.num_players ? plural(t.num_players, "player") : null].filter(Boolean).join(" · ");
  const winner = win && win[0] && win[0].player_name ? `Winner: ${clean(win[0].player_name, 40)}.` : "";
  const best = win && win[0], image = best && best.deck_id && best.deck_visibility === "public" ? await inTime(deckPicture(best.deck_id, sbGet), began) : null;
  return {
    title: clean(t.name, 100) + " | Packs.Ink",
    desc: [facts && facts + ".", winner, "Top decks and full results on Packs.Ink."].filter(Boolean).join(" "),
    image,
    url: "https://packs.ink/decks?tourney=" + id,
  };
}

// /calendar?ce=<uuid | ev:<n>> -> title, date, place. (Set and product release
// ids - "set:…", "product:…" - are computed in the page, not stored: plain shell.)
export async function calendarPreview(url, sbGet) {
  const ce = url.searchParams.get("ce") || "";
  let title, when, where, image = null, link;
  if (UUID_RE.test(ce)) {
    const rows = await sbGet(`calendar_events?select=title,subtitle,starts_on,starts_at,timezone,location,image_url&id=eq.${encodeURIComponent(ce)}&confirmed=eq.true&limit=1`);
    const e = rows && rows[0];
    if (!e || !e.title) return null;
    title = clean(e.title, 100);
    when = ymd(e.starts_on) || zoned(e.starts_at, e.timezone);
    where = clean(e.location, 120);
    if (e.subtitle) title += " - " + clean(e.subtitle, 60);
    if (typeof e.image_url === "string" && /^https:\/\//.test(e.image_url)) image = e.image_url;
    link = ce;
  } else {
    const m = /^ev:(\d{1,12})$/.exec(ce);
    if (!m) return null;
    const rows = await sbGet(`lorcana_events?select=name,store_name,city,state,country,start_datetime,timezone,gameplay_format&event_id=eq.${m[1]}&limit=1`);
    const e = rows && rows[0];
    if (!e || !e.name) return null;
    title = clean(e.name, 100);
    when = zoned(e.start_datetime, e.timezone);
    where = [e.store_name, [e.city, e.state].filter(Boolean).join(", ")].filter(Boolean).map((x) => clean(x, 60)).join(" · ");
    if (e.gameplay_format) title += " - " + clean(e.gameplay_format, 40);
    link = ce;
  }
  return {
    title: title + " | Packs.Ink",
    desc: [[when, where].filter(Boolean).join(" · "), "Add it to your Lorcana calendar on Packs.Ink."].filter(Boolean).join(". ").replace(/\.?$/, "."),
    image,
    url: "https://packs.ink/calendar?ce=" + encodeURIComponent(link),
  };
}

// /news?na=<slug> -> the story's title, its line and its first picture.
export async function newsPreview(url, sbGet) {
  const slug = url.searchParams.get("na") || "";
  if (!/^[a-z0-9][a-z0-9-]{2,119}$/.test(slug)) return null;
  const a = ((await sbGet(`news_articles?select=title,dek,body&slug=eq.${slug}&status=eq.published&limit=1`)) || [])[0];
  if (!a || !a.title) return null;
  const pic = (Array.isArray(a.body) ? a.body : []).find((b) => b && b.type === "img" && typeof b.src === "string");
  let image = null;
  if (pic) { try { const u = new URL(pic.src, "https://packs.ink/"); if (u.protocol === "https:") image = u.href; } catch { /* no picture */ } }
  return { title: clean(a.title, 120) + " | Packs.Ink", desc: clean(a.dek, 200) || "Lorcana news on Packs.Ink.", image, url: "https://packs.ink/news?na=" + slug };
}

// /compete: the page's name, and for an event, a player or one finish, who and where. The address
// was /live until v596. Names are the handles shown at the event, never account names.
const COMPETE_PAGES = {
  "": ["Compete", "Lorcana events, results, decks and player standings."],
  now: ["Live Lorcana events", "Pairings, standings and cut odds for what is being played right now."],
  meta: ["The Lorcana meta", "Win rates, popularity and matchups for every ink pair, from the season's big events."],
  decks: ["Lorcana decks", "Every named deck with its standard list and its Top 8 lists."],
  deck: ["Lorcana deck", "The standard list, the best finishes and every matchup."],
  events: ["DLCs, CCQs and championships", "The season's calendar, winners and results."],
  season: ["Player standings", "Every player's place this season, ranked by Season Elo."],
  player: ["Make a player card", "Find your Play Hub name, then copy your player card or your full report."],
  qualified: ["Who is qualified", "Every player who has earned a championship or Worlds invite, and where."],
};
/** Compete's short addresses as the page they open: /<uid>, /<uid>-<eventId>, /player. Null for any other path. */
export function competeUrl(url) {
  const m = /^\/(?:(\d{1,9})(?:-(\d{1,9}))?|player)\/?$/.exec(url.pathname);
  if (!m) return url.pathname === "/compete" || url.pathname === "/live" ? url : null;
  const to = new URL("/compete" + url.search, url.origin);
  if (m[2]) to.searchParams.set("e", m[2]);
  if (m[1]) to.searchParams.set(m[2] ? "p" : "player", m[1]); else to.searchParams.set("v", "player");
  return to;
}
export async function competePreview(at, sbGet, sbRpc) {
  const url = competeUrl(at), q = url.searchParams, id = (k) => (/^\d{1,9}$/.test(q.get(k) || "") ? Number(q.get(k)) : null);
  const l = /^(\d{1,9})-(\d{1,9})$/.exec(q.get("l") || "");
  const e = l ? Number(l[1]) : id("e"), uid = l ? Number(l[2]) : id("player") || (e ? id("p") : null);
  const began = Date.now();
  let event = null, who = null, profile = null, image = null, [title, desc] = COMPETE_PAGES[q.get("v") || ""] || COMPETE_PAGES[""];
  await Promise.all([
    e && (async () => {
      const row = ((await sbGet(`lorcana_events?select=name,start_datetime,timezone&event_id=eq.${e}&limit=1`).catch(() => [])) || [])[0];
      const t = titleOf({ id: e, name: row ? row.name : "" });
      if (row || t.stop) event = { name: clean(t.full, 100), when: row ? zoned(row.start_datetime, row.timezone) : null, start: row && row.start_datetime };
    })(),
    uid && (async () => {
      const p = await playerProfile(uid, sbRpc).catch(() => null);
      if (p && p.player && p.player.handle) { who = clean(p.player.handle, 60); profile = p; }
    })(),
  ]);
  if ((e && !event) || (uid && !who && !event)) return null; // unknown: the plain shell
  if (profile) image = await inTime(playerPicture(profile, e, sbGet), began);
  else if (event && event.start) image = await inTime(eventPicture(event.name, event.start, sbGet), began);
  if (event) { title = who ? `${who} at ${event.name}` : event.name; desc = [event.when, who ? "Finish, record and decklist" : "Standings, decks and matchups"].filter(Boolean).join(" · ") + "."; }
  else if (who) { title = who; desc = "Results, rating, ink pairs and season standing."; }
  else if (q.get("v") === "deck") {
    const k = /^([a-z]+)-([a-z]+)$/.exec(q.get("k") || ""), up = (s) => s[0].toUpperCase() + s.slice(1), INKS = ["amber", "amethyst", "emerald", "ruby", "sapphire", "steel"];
    if (k && INKS.includes(k[1]) && INKS.includes(k[2])) title = `${up(k[1])}/${up(k[2])}`;
  }
  return { title: title + " | Packs.Ink", desc, image, url: "https://packs.ink" + (at.pathname === "/live" ? "/compete" : at.pathname) + at.search };
}

// ── Unknown paths ───────────────────────────────────────────────────────────
// Mirrors VIEW_PATHS + MARKET_SUB_PATHS + the aliases in Index.html's
// PATH_TO_VIEW, plus the standalone pages. Matching is case-insensitive on
// purpose (conservative: a case variant the app may or may not read stays 200).
// Only a SINGLE-segment path can be called unknown: /t/<token> and any other
// deeper path the app may read stays 200.
export const KNOWN_SPA_PATHS = new Set([
  "/", "/screener", "/price-graphing", "/analytics", "/cards", "/collection", "/decks",
  "/how-it-works", "/gear", "/news", "/calendar", "/compete", "/live", "/player", "/stores", "/elo", "/ticker", "/tierlist",
  "/help", "/faq", "/scan", "/privacy", "/swiss", "/box", "/picks", "/index.html",
]);
export function isUnknownSpaPath(pathname) {
  const p = (pathname.replace(/\/+$/, "") || "/").toLowerCase();
  if (KNOWN_SPA_PATHS.has(p) || /^\/\d{1,9}(-\d{1,9})?$/.test(p)) return false; // digits: a player on Compete
  return p.split("/").length === 2; // "/x" only
}

// /stores (and Store Status's first address, /elo?sub=stores) -> the page, or one store with ?sid=<store id>.
export async function storePreview(url, sbGet) {
  const page = { title: "Lorcana Stores & Local Events | Packs.Ink", image: null, url: "https://packs.ink/stores",
    desc: "Where to play Lorcana near you: league nights, prereleases and Set Championships, and how every store measures up to Legendary." };
  const sid = url.searchParams.get("sid");
  if (sid === null) return page;
  if (!/^\d{1,9}$/.test(sid)) return null;
  const rows = await sbGet(`rph_store_stats?select=store_name,city,state,country,l4_events,l4_fans,l4_tickets&store_id=eq.${sid}&limit=1`);
  const s = rows && rows[0];
  if (!s || !s.store_name) return null;
  const n = (v, w) => `${(v || 0).toLocaleString("en-US")} ${w}${v === 1 ? "" : "s"}`;
  return {
    ...page,
    title: clean(s.store_name, 100) + " - Lorcana Store | Packs.Ink",
    desc: [[s.city, s.state, s.country].filter(Boolean).map((x) => clean(x, 40)).join(", "),
      `Last four finished sets: ${n(s.l4_events, "event")}, ${n(s.l4_fans, "fan")}, ${n(s.l4_tickets, "ticket")}`,
      "Upcoming events, Set Championship winners and past events on Packs.Ink."].filter(Boolean).join(". "),
    url: page.url + "?sid=" + sid,
  };
}
