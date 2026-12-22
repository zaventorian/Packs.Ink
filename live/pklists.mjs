// Decklists Packs.Ink already holds for a Play Hub event (tournament_results_v: the Tournaments
// page's data, filled by the inkDecks import and manual uploads). When the Play Hub keeps an
// event's lists private, /live links each player to their list on Packs.Ink instead.
//
// Shared by the Worker (worker/live_api.mjs, edge-cached) and the dev server. The view is
// already public (the Tournaments page reads it with the publishable key); nothing new leaves.
// Packs.Ink tournaments carry no Play Hub id, so the event is matched by date, name and size,
// and players by handle.

const DAY = 864e5;
const COLS = "tournament_id,tournament_name,event_date,tournament_format,num_players,place,place_rank,player_name,deck_id,deck_name,deck_inks,deck_share_token,archetype";

/** /live-api/pklists?date=2026-12-19 -> {date} or null. */
export function pklistsRoute(pathname, params) {
  if (pathname !== "/live-api/pklists" || !params) return null;
  const date = String(params.get("date") || "");
  if (!/^20\d\d-\d\d-\d\d$/.test(date)) return null;
  const t = Date.parse(date + "T00:00:00Z");
  if (isNaN(t) || t < Date.parse("2024-06-01T00:00:00Z") || t > Date.now() + 7 * DAY) return null;
  return { date };
}

/** Every Packs.Ink tournament dated the day before to two days after, with its results: a
 *  three-day main event is often stored under its finals day (DLC London 2026). */
export async function loadPkLists({ date }, get) {
  const t = Date.parse(date + "T00:00:00Z");
  const from = new Date(t - DAY).toISOString().slice(0, 10), to = new Date(t + 2 * DAY).toISOString().slice(0, 10);
  const rows = [];
  for (let off = 0; off < 20000; off += 1000) {
    const page = await get(`tournament_results_v?select=${COLS}&event_date=gte.${from}&event_date=lte.${to}&order=result_id&limit=1000&offset=${off}`);
    if (!Array.isArray(page)) throw new Error("pklists: bad page");
    rows.push(...page);
    if (page.length < 1000) break;
  }
  const byT = new Map();
  for (const r of rows) {
    let t = byT.get(r.tournament_id);
    if (!t) byT.set(r.tournament_id, (t = { id: r.tournament_id, name: r.tournament_name, date: r.event_date, format: r.tournament_format, players: r.num_players || null, rows: [] }));
    if (!r.player_name) continue;
    t.rows.push({ name: r.player_name, place: r.place, rank: r.place_rank, deck: r.deck_id || null, token: r.deck_share_token || null,
                  inks: Array.isArray(r.deck_inks) ? r.deck_inks.filter(Boolean).map(s => String(s).toLowerCase()) : [], deckName: r.deck_name || null, archetype: r.archetype || null });
  }
  return { v: 1, date, tournaments: [...byT.values()] };
}

// Words every big event shares: they say nothing about WHICH event it is.
const GENERIC = new Set("disney lorcana tcg challenge main event the and core constructed infinity format day tournament championship qualifier ccq dlc".split(" "));
const words = s => new Set(String(s || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter(w => w.length >= 2 && !GENERIC.has(w) && !/^20\d\d$/.test(w)));

/**
 * The Packs.Ink tournament that is this Play Hub event, or null. Pure.
 * ev: {name, start, players}. A match needs the same day (±1) and either a shared
 * distinctive word (a city, a store's event name) with a size within 25%, or, when the names
 * share nothing, the exact same size on the same day. Two days after the start (a main event
 * stored under its finals day) the word must come with the same size, within 2%: a convention
 * weekend runs several events under one city name.
 */
export function pickTournament(tournaments, ev) {
  const ew = words(ev.name), n = Number(ev.players) || 0;
  let best = null, bestScore = 0;
  for (const t of tournaments || []) {
    const tw = words(t.name);
    const shared = [...ew].filter(w => tw.has(w)).length;
    const size = n && t.players ? Math.abs(t.players - n) / Math.max(n, t.players) : null;
    const gap = ev.start ? (Date.parse(t.date) - Date.parse(String(ev.start).slice(0, 10))) / DAY : 0;
    const sameDay = ev.start && gap === 0;
    let score = 0;
    if (shared && (gap > 1 ? size != null && size <= 0.02 : size == null || size <= 0.25)) score = shared * 10 + (sameDay ? 3 : 0) + (size != null ? 5 * (1 - size) : 0);
    else if (!shared && sameDay && n && t.players === n) score = 4;
    // "Main Event 1" vs "Main Event 2": a number in both names that differs rules it out.
    const num = s => (String(s).match(/\b(?:main event|me)\s*(\d)\b/i) || [])[1];
    if (num(ev.name) && num(t.name) && num(ev.name) !== num(t.name)) score = 0;
    if (score > bestScore) { best = t; bestScore = score; }
  }
  return best;
}

/** A handle with team tags and punctuation stripped: "[OB] Chee-Hoo" -> "cheehoo". */
export const handleKey = s => String(s || "").toLowerCase().normalize("NFKD")
  .replace(/\[[^\]]*\]|\([^)]*\)/g, " ").replace(/[^a-z0-9]+/g, "");

// Some organisers' lists read "Real Name (Handle)": the handle alone is a key as well.
const rowKeys = name => new Set([handleKey(name), ...[...String(name || "").matchAll(/\(([^)]+)\)/g)].map(m => handleKey(m[1]))].filter(Boolean));

// The handle without its team prefix ("HLC_Naijul" -> "naijul"): players change teams, and some lists leave the tag off.
const bareKey = name => handleKey(String(name || "").replace(/^\s*[a-z0-9&]{2,5}_+(?=.)/i, ""));
// Does this player's finish agree with the row's? "Top 8" is a bracket, anything else an exact place.
export const placeFits = (p, r) => !!p.place && (p.place === r.rank || (/^top/i.test(r.place || "") && p.place <= r.rank));

/** Map of Play Hub uid -> Packs.Ink row, for players whose handle matches exactly one row. players: {uid, name, place}. Pure. */
export function matchPlayers(players, rows) {
  const byKey = new Map();
  for (const r of rows || []) {
    for (const k of rowKeys(r.name)) byKey.set(k, byKey.has(k) ? null : r); // two rows on one key: ambiguous, use neither
  }
  const of = new Map(); // row -> the players on its handle
  for (const p of players || []) {
    const r = byKey.get(handleKey(p.name));
    if (r) of.set(r, [...(of.get(r) || []), p]);
  }
  const out = new Map();
  for (const [r, ps] of of) {
    // Two entrants with one handle: the list is the one whose finish it names, or nobody's.
    const fit = ps.length < 2 ? ps : ps.filter(p => placeFits(p, r));
    if (fit.length === 1) out.set(fit[0].uid, r);
  }
  // Whoever is left, without team prefixes: one row, one player, and the finish must agree.
  const used = new Set(out.values()), left = new Map();
  const at = k => left.get(k) || left.set(k, { rows: [], ps: [] }).get(k);
  for (const r of rows || []) if (!used.has(r) && bareKey(r.name)) at(bareKey(r.name)).rows.push(r);
  for (const p of players || []) if (!out.has(p.uid) && bareKey(p.name)) at(bareKey(p.name)).ps.push(p);
  for (const { rows: rs, ps } of left.values()) {
    if (rs.length === 1 && ps.length === 1 && placeFits(ps[0], rs[0])) out.set(ps[0].uid, rs[0]);
  }
  return out;
}

/** The Packs.Ink deck page for a row. */
export const pkDeckUrl = r => r && r.deck ? `/decks?deck=${encodeURIComponent(r.deck)}${r.token ? `&token=${encodeURIComponent(r.token)}` : ""}` : null;
