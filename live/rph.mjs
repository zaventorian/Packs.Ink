// Ravensburger Play Hub (RPH) -> the compact shapes the /live pages read.
//
// RPH's public API sends no Access-Control-Allow-Origin, so a browser cannot call it from
// packs.ink. The site Worker (worker/live_api.mjs) and the local dev server
// (live/tools/dev.mjs) both fetch it server-side through THIS module, slim each response
// (a 1,500-player round is ~1.2 MB raw, almost all of it image URLs and nested profile
// objects) and cache it. The browser never sees raw RPH JSON.
//
// Privacy: only the handle a player shows at the event (best_identifier on the event
// registration) leaves this module. The account's own name (user.best_identifier, often a
// real first name + initial) is dropped on purpose.
//
// No dependencies: runs in Workers, Node 18+ and the browser.

// A few players typed their email address as that handle: noEmail() takes it out of every answer
// (worker/live_api.mjs) and link preview.
export const noEmail = s => String(s ?? "").replace(/[^\s@"<>(),;:]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/gi, "Player");

export const API = "https://api.ravensburgerplay.com/api/v2";
export const INKS = ["amber", "amethyst", "emerald", "ruby", "sapphire", "steel"];
const PAGE = 100;
const MAX_PAGES = 40; // 4,000 rows: far above the biggest Lorcana event so far (Ghent, ~1,800)

/** A deck_descriptor_label -> "amber-emerald" (ink order), "" when hidden or unknown. */
export function inkPairKey(label) {
  if (!label) return "";
  const inks = new Set();
  for (const p of label.parts || []) {
    for (const x of String(p.value || "").split(",")) {
      const v = x.trim().toLowerCase();
      if (v) inks.add(v);
    }
  }
  if (!inks.size) return "";
  const known = INKS.filter(i => inks.has(i));
  return known.length === inks.size ? known.join("-") : "";
}

const num = v => (v == null || v === "" ? null : Number(v));
const iso = v => (v ? String(v) : null);

/** /events/<id>/ -> the event header and its phase/round skeleton. */
export function slimEvent(e) {
  const s = e.settings || {};
  const st = e.store || {};
  const gf = e.gameplay_format;
  const phases = [...(e.tournament_phases || [])]
    .sort((a, b) => a.order_in_phases - b.order_in_phases)
    .map(p => ({
      id: p.id,
      order: p.order_in_phases,
      type: p.round_type === "SWISS" ? "swiss" : "cut",
      rounds_planned: num(p.number_of_rounds),
      status: p.status,
      cut: num(p.rank_required_to_enter_phase),
      pairs_shown: !!p.effective_show_deck_descriptor_to_opponents,
      lists_shown: !!p.effective_show_decklists_to_opponents,
      rounds: [...(p.rounds || [])]
        .sort((a, b) => a.round_number - b.round_number)
        .map(r => ({ id: r.id, n: r.round_number, status: r.status, final: !!r.final_round_in_event })),
    }));
  return {
    id: e.id,
    name: e.name || "",
    start: iso(e.start_datetime),
    end: iso(e.end_datetime),
    tz: e.timezone || null,
    address: e.full_address || e.event_address_override || "",
    lat: num(e.latitude),
    lng: num(e.longitude),
    online: !!e.event_is_online,
    store: typeof st === "object" && st ? {
      id: st.id ?? e.game_store_id ?? null, name: st.name || "", city: st.city || "",
      state: st.state || "", country: st.country || "",
    } : { id: e.game_store_id ?? null, name: "", city: "", state: "", country: "" },
    format: (gf && typeof gf === "object" ? gf.name : gf) || "",
    lifecycle: s.event_lifecycle_status || "",
    display_status: e.display_status || "",
    decklists: s.decklist_status || "",
    starting: num(e.starting_player_count),
    registered: num(e.registered_user_count),
    capacity: num(e.capacity),
    cost_cents: num(e.cost_in_cents),
    currency: e.currency || "",
    round_minutes: num(s.round_duration_in_minutes),
    timer: { end: iso(e.timer_end_datetime), paused: iso(e.timer_paused_at_datetime), running: !!e.timer_is_running },
    phases,
    updated: iso(e.updated_at),
  };
}

/**
 * /events/<id>/registrations/ rows -> [uid, handle, status, w, l, d, pts, place, deck_id].
 * `status` is RPH's registration_status (COMPLETE, ELIMINATED, DROPPED, ...).
 */
export function slimRegistration(r) {
  const u = r.user || {};
  return [
    u.id ?? null,
    r.best_identifier || u.best_identifier || "",
    r.registration_status || "",
    num(r.matches_won) ?? 0, num(r.matches_lost) ?? 0, num(r.matches_drawn) ?? 0,
    num(r.total_match_points) ?? 0,
    num(r.final_place_in_standings),
    r.deck_id || null,
  ];
}
export const REG_FIELDS = ["uid", "name", "status", "w", "l", "d", "pts", "place", "deck"];

/**
 * One match -> [table, a_uid, a_name, a_pair, b_uid, b_name, b_pair, res, gw, gl, gd, updated, flags]
 * res: "a" | "b" (that side won), "d" draw, "i" intentional draw, "y" bye (side a),
 *      "p" pending (not reported), "n" no opponent, "x" double loss.
 * gw/gl are the winner's/loser's game wins as RPH reports them (draws: gw = a's, gl = b's).
 * flags: "f" feature match.
 */
export function slimMatch(m) {
  const rel = [...(m.player_match_relationships || [])].sort((x, y) => (x.player_order || 0) - (y.player_order || 0));
  const side = x => {
    if (!x) return [null, "", ""];
    const ues = x.user_event_status || {};
    const uid = (x.player || {}).id ?? (ues.user || {}).id ?? null;
    return [uid, ues.best_identifier || "", inkPairKey(ues.deck_descriptor_label)];
  };
  const a = side(rel[0]), b = side(rel[1]);
  let res;
  if (m.match_is_bye) res = "y";
  else if (rel.length < 2) res = "n";
  else if (m.status !== "COMPLETE") res = "p";
  else if (m.match_is_intentional_draw) res = "i";
  else if (m.match_is_unintentional_draw) res = "d";
  else if (m.match_is_loss && m.winning_player == null) res = "x";
  else if (m.winning_player == null) res = "d";
  else res = m.winning_player === a[0] ? "a" : m.winning_player === b[0] ? "b" : "d";
  return [
    num(m.table_number),
    a[0], a[1], a[2], b[0], b[1], b[2],
    res,
    num(m.games_won_by_winner) ?? 0, num(m.games_won_by_loser) ?? 0, num(m.games_drawn) ?? 0,
    iso(m.updated_at),
    m.is_feature_match ? "f" : "",
  ];
}
export const MATCH_FIELDS = ["table", "a", "a_name", "a_pair", "b", "b_name", "b_pair", "res", "gw", "gl", "gd", "updated", "flags"];

/** A standings row -> [uid, rank, pts, omw, gw, ogw] (RPH's own numbers, for checking ours). */
export function slimStanding(s) {
  return [
    (s.player || {}).id ?? s.id ?? null,
    num(s.rank), num(s.match_points ?? s.points),
    num(s.opponent_match_win_percentage), num(s.game_win_percentage), num(s.opponent_game_win_percentage),
  ];
}

/**
 * The Play Hub's card art lives at storage.googleapis.com/spicerack_media/cards/disney-lorcana/
 * <sha1>.webp. packs.ink serves it through /rph-img/<sha1>.webp (worker/index.js, exact shape
 * only), so the site's CSP never has to allow a whole cloud storage host. Anything else: none.
 */
export function rphImage(u) {
  const m = typeof u === "string" && u.match(/^https:\/\/storage\.googleapis\.com\/spicerack_media\/cards\/disney-lorcana\/([0-9a-f]{40}\.(?:webp|png|jpg))$/);
  return m ? `/rph-img/${m[1]}` : "";
}

/** /deckbuilder/decks/<uuid>/ -> {id, name, format, cards:[[name, version, qty, inks, cost, type, set, num, img]]}. */
export function slimDeck(d) {
  const cards = [];
  for (const sec of d.sections || []) {
    if (sec.section_type && sec.section_type !== "main") continue;
    for (const row of sec.cards || []) {
      const c = row.card || {};
      const av = c.attribute_values || {};
      const opt = v => (Array.isArray(v) ? v.map(x => x && x.option).filter(Boolean) : v && v.option ? [v.option] : []);
      const sets = opt(av["Card Set"]);
      cards.push([
        av.Name || c.name || "",
        av.Version || "",
        num(row.quantity) ?? 0,
        opt(av.Ink).map(String).map(s => s.toLowerCase()),
        num(av["Ink Cost"]),
        c.type || (opt(av.Type)[0] || ""),
        sets[sets.length - 1] || "",
        av["Collector Number"] != null ? String(av["Collector Number"]) : "",
        rphImage(av["Card Image"]),
      ]);
    }
  }
  return { id: d.id, name: d.name || "", format: d.format || "", cards };
}
export const CARD_FIELDS = ["name", "version", "qty", "inks", "cost", "type", "set", "num", "img"];

/** An events-search row -> the "live now" list entry. */
export function slimListedEvent(e) {
  const st = e.store || {};
  const gf = e.gameplay_format;
  return {
    id: e.id, name: e.name || "", start: iso(e.start_datetime), end: iso(e.end_datetime),
    status: e.display_status || "",
    // Last sign of life: the round clock (set each round) or the event's own update stamp.
    active: [e.timer_end_datetime, e.updated_at].map(iso).filter(Boolean).sort().pop() || "",
    between: betweenPhases([...(e.tournament_phases || [])].sort((a, b) => a.order_in_phases - b.order_in_phases)),
    players: num(e.starting_player_count) || num(e.registered_user_count) || 0,
    format: (gf && typeof gf === "object" ? gf.name : gf) || "",
    store: (typeof st === "object" && st && st.name) || "",
    store_id: (typeof st === "object" && st && st.id) || e.game_store_id || null,
    city: (typeof st === "object" && st && st.city) || "", country: (typeof st === "object" && st && st.country) || "",
  };
}

/**
 * RPH's event LIST reports 1 player for some multi-phase events (both Tampa main events showed
 * starting 1 / registered 1 while 1,516 played), so a size filter alone would hide exactly the
 * events people want. Names that mark a big event pass whatever the count says.
 */
export const BIG_EVENT_NAME = /\b(dlc|ccq|main event|disney lorcana (tcg )?challenge|championship qualifier|world championship|worlds)\b/i;
const bigEnough = (e, min) => e.players >= min
  || (BIG_EVENT_NAME.test(e.name) && !/celebration/i.test(e.name) && (e.players <= 1 || e.players >= 32));

// ---------------------------------------------------------------------------------------
// Fetching. `fetchJson(url)` is injected so the Worker can add its edge cache and the dev
// server its disk cache; it must resolve to parsed JSON, or to {_error: status} on 4xx.

export async function pagesOf(fetchJson, path, { pageSize = PAGE, maxPages = MAX_PAGES, concurrency = 4 } = {}) {
  const sep = path.includes("?") ? "&" : "?";
  const first = await fetchJson(`${API}/${path}${sep}page_size=${pageSize}&page=1`);
  if (!first || first._error) return { rows: [], error: first && first._error };
  const rows = [...(first.results || [])];
  const total = Number(first.count) || rows.length;
  const pages = Math.min(maxPages, Math.ceil(total / pageSize));
  const todo = [];
  for (let p = 2; p <= pages; p++) todo.push(p);
  const got = new Map();
  let i = 0, partial = total > maxPages * pageSize;
  async function worker() {
    while (i < todo.length) {
      const p = todo[i++];
      const d = await fetchJson(`${API}/${path}${sep}page_size=${pageSize}&page=${p}`);
      if (!d || d._error) partial = true;
      got.set(p, d && !d._error ? d.results || [] : []);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, todo.length) }, worker));
  for (const p of todo) rows.push(...(got.get(p) || []));
  // `partial`: a later page failed (or the cap cut it). Rounds and rosters must not be served,
  // or cached, with tables missing: a "complete" round minus a page looked whole and was
  // pinned for an hour. Lists (search, live now) can live with it.
  return { rows, error: null, partial };
}

/** Everything the event page needs that is not per-round: header + roster. */
export async function loadEvent(fetchJson, id) {
  // Side by side, and five pages at once (a Worker may hold six connections): a DLC's roster is ~18 pages of a second each.
  const [e, regs] = await Promise.all([fetchJson(`${API}/events/${id}/`), pagesOf(fetchJson, `events/${id}/registrations/`, { concurrency: 5 })]);
  if (!e || e._error) return { error: (e && e._error) || 502 };
  const ev = slimEvent(e);
  if (regs.error || regs.partial) return { error: 502 };
  return { v: 1, event: ev, regs: regs.rows.map(slimRegistration), fetched: new Date().toISOString() };
}

/**
 * Who is signed up, from what loadEvent gives: roster rows, or null once a round exists (from then on
 * it is a field, not a sign-up list). Before that a withdrawn sign-up stays in the list under
 * another status. Same rule as scripts/elo/sync_signups.py.
 */
export const signedUp = d => (d.event.phases.some(p => p.rounds.length) ? null : d.regs.filter(r => r[2] === "COMPLETE"));

/** uid -> name, from sign-up lists shown: a player with no record has no other place to get one. */
export const NAMES = new Map();

/** /live-api/pairs as uid -> the ink pair that player was last seen on. */
export const lastPairs = d => new Map(Object.entries(d.pairs).flatMap(([pair, uids]) => uids.map(u => [u, pair])));

export async function loadRound(fetchJson, roundId) {
  const ms = await pagesOf(fetchJson, `tournament-rounds/${roundId}/matches/paginated/`);
  if (ms.error) return { error: ms.error };
  if (ms.partial) return { error: 502 };
  const rows = ms.rows.map(slimMatch).sort((x, y) => (x[0] ?? 1e9) - (y[0] ?? 1e9));
  const done = rows.filter(r => r[7] !== "p").length;
  return { v: 1, round: roundId, matches: rows, reported: done, total: rows.length, fetched: new Date().toISOString() };
}

export async function loadStandings(fetchJson, roundId) {
  const st = await pagesOf(fetchJson, `tournament-rounds/${roundId}/standings/paginated/`);
  if (st.error) return { error: st.error };
  return { v: 1, round: roundId, rows: st.rows.map(slimStanding), fetched: new Date().toISOString() };
}

export async function loadDeck(fetchJson, deckId) {
  const d = await fetchJson(`${API}/deckbuilder/decks/${deckId}/`);
  if (!d || d._error) return { error: (d && d._error) || 502 };
  return { v: 1, deck: slimDeck(d) };
}

/** Several decks in one call (the Decks tab of a 1,500-player event needs ~1,400). */
export async function loadDecks(fetchJson, ids) {
  const out = {};
  let i = 0;
  async function worker() {
    while (i < ids.length) {
      const id = ids[i++];
      const d = await loadDeck(fetchJson, id);
      if (d.deck) out[id] = d.deck;
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, ids.length) }, worker));
  return { v: 1, decks: out, missing: ids.filter(id => !out[id]) };
}

/**
 * Lorcana events whose name OR store name contains q (RPH's own `name` filter matches both),
 * inside a date window (default: 60 days back to 60 days ahead). Biggest first.
 */
export async function loadSearch(fetchJson, { q, from, to, now = Date.now() }) {
  const a = from || new Date(now - 60 * 864e5).toISOString().slice(0, 10);
  const b = to || new Date(now + 60 * 864e5).toISOString().slice(0, 10);
  const { rows } = await pagesOf(fetchJson,
    `events/?game_slug=disney-lorcana&name=${encodeURIComponent(q)}&start_date_after=${a}&start_date_before=${b}`,
    { pageSize: 250, maxPages: 4 });
  const out = rows.map(slimListedEvent).sort((x, y) => (y.players - x.players) || String(y.start).localeCompare(String(x.start))).slice(0, 80);
  return { v: 1, q, from: a, to: b, events: out, total: rows.length };
}

/**
 * "inProgress" is not "running": stores leave events open for days (on 12/20 two thirds of the
 * in-progress list had not touched its round clock in 30-90 hours). Running = started (or about
 * to) and some activity in the last 4 hours, or started within the last 4 hours.
 */
export const LIVE_IDLE_MS = 4 * 36e5;
export function isRunning(e, now = Date.now()) {
  const start = Date.parse(e.start), act = Date.parse(e.active);
  // Started at most 4 days ago: a weekly league touches its one never-closed event every week.
  if (!(start <= now + 2 * 36e5) || now - start > 4 * 864e5) return false;
  if (now - start <= LIVE_IDLE_MS || act >= now - LIVE_IDLE_MS) return true;
  // Overnight between Day 1 and Day 2 (one phase done, the next not started): the clock is
  // hours old but the event is not over. RPH carries no Day 2 date (day_2_start_datetime is
  // null and number_of_days 1 even for DLC main events), so this is read from the phases.
  return !!e.between && now - start <= 2 * 864e5;
}

/**
 * True when a phase has finished and the next one has not started: a DLC between its days, or
 * the break before a top cut. Works on RPH's raw phases and on slimEvent's (both carry status),
 * in phase order.
 */
export function betweenPhases(phases) {
  let last = -1;
  phases.forEach((p, i) => { if (p.status === "COMPLETE") last = i; });
  return last >= 0 && last < phases.length - 1 && !/IN_PROGRESS|COMPLETE/.test(phases[last + 1].status || "");
}

export async function loadLiveNow(fetchJson, { now = Date.now(), minPlayers = 8 } = {}) {
  const { rows } = await pagesOf(fetchJson, "events/?game_slug=disney-lorcana&display_statuses=inProgress",
    { pageSize: 250, maxPages: 8 });
  const out = rows.map(slimListedEvent).filter(e => bigEnough(e, minPlayers) && isRunning(e, now))
    .sort((a, b) => b.players - a.players);
  // Whether players see each other's ink pairs is only on an event's own page: ask for the biggest
  // ones (a DLC can list as 1 player, so by name first). No answer just means no mark.
  const ask = [...out].sort((a, b) => BIG_EVENT_NAME.test(b.name) - BIG_EVENT_NAME.test(a.name)).slice(0, PAIRS_ASKED);
  await Promise.all(ask.map(async e => {
    const d = await Promise.resolve(fetchJson(`${API}/events/${e.id}/`)).catch(() => null);
    if (((d && d.tournament_phases) || []).some(p => p.effective_show_deck_descriptor_to_opponents)) e.pairs = true;
  }));
  return { v: 1, events: out, fetched: new Date(now).toISOString() };
}
const PAIRS_ASKED = 20;

/** Upcoming big events (for "coming up"): next 21 days, 32+ registered, biggest first. */
export async function loadUpcoming(fetchJson, { now = Date.now(), minPlayers = 32 } = {}) {
  const a = new Date(now).toISOString().slice(0, 10);
  const b = new Date(now + 21 * 864e5).toISOString().slice(0, 10);
  const { rows } = await pagesOf(fetchJson,
    `events/?game_slug=disney-lorcana&display_statuses=upcoming&start_date_after=${a}&start_date_before=${b}`,
    { pageSize: 250, maxPages: 12 });
  const out = rows.map(slimListedEvent).filter(e => bigEnough(e, minPlayers)).sort((x, y) => y.players - x.players).slice(0, 60);
  return { v: 1, events: out, fetched: new Date(now).toISOString() };
}

/** Finished big events (the archive row on the hub): last 14 days, 64+ players, newest first. */
export async function loadRecent(fetchJson, { now = Date.now(), minPlayers = 64 } = {}) {
  const a = new Date(now - 14 * 864e5).toISOString().slice(0, 10);
  const b = new Date(now + 864e5).toISOString().slice(0, 10);
  const { rows } = await pagesOf(fetchJson,
    `events/?game_slug=disney-lorcana&display_statuses=complete&start_date_after=${a}&start_date_before=${b}`,
    { pageSize: 250, maxPages: 40, concurrency: 6 });
  const out = rows.map(slimListedEvent).filter(e => bigEnough(e, minPlayers) && !/^(DLC|CCQ) .*(side|draft|sealed|youth|pin pursuit|2v2|team)/i.test(e.name))
    .sort((x, y) => String(y.start).localeCompare(String(x.start)) || (y.players - x.players)).slice(0, 60);
  return { v: 1, events: out, fetched: new Date(now).toISOString() };
}

// ---------------------------------------------------------------------------------------
// Routing shared by the Worker and the dev server: /live-api/<kind>/<id> -> loader + TTL.
// TTLs are by state: a finished round never changes again, a running one is polled.

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const MAX_DECKS_PER_CALL = 30;

export function route(pathname, params = null) {
  let m;
  if ((m = pathname.match(new RegExp(`^/live-api/decks/(${UUID}(?:,${UUID}){0,${MAX_DECKS_PER_CALL - 1}})$`)))) return { kind: "decks", ids: m[1].split(",") };
  if (pathname === "/live-api/search") {
    const q = params && (params.get("q") || "").trim();
    // Letters (any script), digits, spaces and a little punctuation: it goes into RPH's query string.
    if (!q || q.length < 3 || q.length > 60 || !/^[\p{L}\p{N} .,'&()\-]+$/u.test(q)) return null;
    const from = params.get("from"), to = params.get("to");
    if ((from && !DATE.test(from)) || (to && !DATE.test(to))) return null;
    return { kind: "search", q, from: from || null, to: to || null };
  }
  if ((m = pathname.match(/^\/live-api\/event\/(\d{1,9})$/))) return { kind: "event", id: m[1] };
  if ((m = pathname.match(/^\/live-api\/round\/(\d{1,10})$/))) return { kind: "round", id: m[1] };
  if ((m = pathname.match(/^\/live-api\/standings\/(\d{1,10})$/))) return { kind: "standings", id: m[1] };
  if ((m = pathname.match(/^\/live-api\/deck\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/))) return { kind: "deck", id: m[1] };
  if (pathname === "/live-api/now") return { kind: "now" };
  if (pathname === "/live-api/upcoming") return { kind: "upcoming" };
  if (pathname === "/live-api/recent") return { kind: "recent" };
  return null;
}

export async function serve(r, fetchJson) {
  switch (r.kind) {
    case "event": {
      const d = await loadEvent(fetchJson, r.id);
      const done = d.event && d.event.lifecycle === "EVENT_FINISHED";
      return { body: d, ttl: d.error ? 30 : done ? 3600 : 30 };
    }
    case "round": {
      const d = await loadRound(fetchJson, r.id);
      const complete = d.total > 0 && d.reported === d.total;
      // A complete round can still be corrected by a judge for a short while: an hour, not forever.
      return { body: d, ttl: d.error ? 30 : complete ? 3600 : 15 };
    }
    case "standings": { const d = await loadStandings(fetchJson, r.id); return { body: d, ttl: d.error ? 30 : 120 }; }
    case "deck": { const d = await loadDeck(fetchJson, r.id); return { body: d, ttl: d.error ? 60 : 7 * 86400 }; }
    case "decks": { const d = await loadDecks(fetchJson, r.ids); return { body: d, ttl: d.missing.length ? 300 : 7 * 86400 }; }
    case "search": return { body: await loadSearch(fetchJson, r), ttl: 600 };
    case "now": return { body: await loadLiveNow(fetchJson), ttl: 120 };
    case "upcoming": return { body: await loadUpcoming(fetchJson), ttl: 3600 };
    case "recent": return { body: await loadRecent(fetchJson), ttl: 3600 };
  }
  return { body: { error: 404 }, ttl: 60 };
}
