// Player profiles from the local RPH database (Duels/meta/rph_db/rph.sqlite).
// Used by the local dev server for /live-api/player/<uid> and /live-api/players?q=.
// Same privacy filter as the loader and supabase/213 (live/profile_tier.json) and
// the same output shape as the player_profile / player_search RPCs.
// Person-level data: reads only, never writes, never returns account_name.
import { DatabaseSync } from "node:sqlite";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { CIRCUIT } from "./profile_stats.mjs";
import { categoryOf, seasonOf, finishScore, seasonElo } from "./circuit.mjs";
import { inviteQuery, buildQualified } from "./qualify.mjs";

const RULES = JSON.parse(readFileSync(new URL("./profile_tier.json", import.meta.url), "utf8"));
const EXCLUDE = new RegExp(RULES.exclude, "i");
const TIERS = RULES.tiers.map((t) => ({ tier: t.tier, re: new RegExp(t.pattern, "i"), min: t.min ?? RULES.min_players_named }));
const DEFAULT_DB = "C:/Users/zaven/Desktop/Duels/meta/rph_db/rph.sqlite";

/** Tier string, or null when the event is not competitive. */
export function tierOf(name, players, id = null) {
  if (id != null && RULES.ids && RULES.ids[String(id)]) return RULES.ids[String(id)];
  name = name || "";
  // The first tier whose pattern matches decides; below its floor the event is not named.
  if (!EXCLUDE.test(name))
    for (const t of TIERS) if (t.re.test(name)) { if ((players || 0) >= t.min) return t.tier; break; }
  return (players || 0) >= RULES.min_players ? RULES.fallback_tier : null;
}

export const dbPath = () => process.env.RPH_DB || DEFAULT_DB;
// Ink pairs per (event, player) from live/tools/crawl_circuit.mjs, beside the archive. Optional.
export const circuitPath = () => process.env.RPH_CIRCUIT_DB || dbPath().replace(/[^/\\]+$/, "rph_circuit.sqlite");
const PAIR_RE = /^[a-z]+-[a-z]+$/;
function loadPairs() {
  const m = new Map();
  if (!existsSync(circuitPath())) return m;
  const db = new DatabaseSync(circuitPath(), { readOnly: true });
  try { for (const r of db.prepare("select event_id, user_id, pair from pairs where pair <> ''").all()) if (PAIR_RE.test(r.pair)) m.set(r.event_id + ":" + r.user_id, r.pair); }
  finally { db.close(); }
  return m;
}
// eLorcana Elo before/after per (event, player) from scripts/link_elorcana_elo.py. Optional.
function loadElo() {
  const m = new Map();
  if (!existsSync(circuitPath())) return m;
  const db = new DatabaseSync(circuitPath(), { readOnly: true });
  try {
    if (db.prepare("select 1 from sqlite_master where name='elo'").get())
      for (const r of db.prepare("select event_id, user_id, before, after from elo").all()) m.set(r.event_id + ":" + r.user_id, [r.before, r.after]);
  } finally { db.close(); }
  return m;
}
// Set Championship id -> { cut, winner } from scripts/elo/read_cuts.py; truePlace mirrors true_place in load_rph_profiles.py.
function loadCuts() {
  const m = new Map();
  if (!existsSync(circuitPath())) return m;
  const db = new DatabaseSync(circuitPath(), { readOnly: true });
  try {
    if (db.prepare("select 1 from sqlite_master where name='cuts'").get())
      for (const r of db.prepare("select event_id, cut, winner from cuts").all()) m.set(r.event_id, r);
  } finally { db.close(); }
  return m;
}
function truePlace(uid, place, cut, winner, wonAt) {
  if (cut === 1) return null;
  if (!winner || wonAt === 1) return place;
  return uid === winner ? 1 : place && (!wonAt || place < wonAt) ? place + 1 : place;
}
// Final places of events whose top cut never reached the Play Hub (scripts/link_elorcana_elo.py).
function finals() {
  const p = join(dirname(dbPath()), "final_places.json");
  return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : {};
}
export function finalOf(id) {
  const f = finals()[id];
  return f ? { source: f.source, cut: f.cut, places: Object.entries(f.places).map(([u, r]) => [Number(u), ...r]).sort((a, b) => a[1] - b[1]) } : null;
}
export const dbAvailable = () => existsSync(dbPath());

let cache = null; // { path, events: Map(id -> ev), byUid: Map(uid -> rows[]), handles: [[lower, uid]] }

function load() {
  const path = dbPath();
  if (cache && cache.path === path) return cache;
  const pairs = loadPairs(), elo = loadElo(), fixes = finals(), cuts = loadCuts();
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const ids = RULES.test_store_ids.map(Number).join(",");
    const evRows = db.prepare(
      "select id,name,start,starting,n_regs,store,city,state,country from events " +
      `where fetch_status='ok' and coalesce(is_test,0)=0 and coalesce(store_id,-1) not in (${ids}) and start is not null and start < ? order by id`)
      .all(new Date(Date.now() + 864e5).toISOString().slice(0, 10)); // started by today: no upcoming registrations (and RPH has a 2569)
    const regs = db.prepare("select user_id,handle,w,l,d,place from registrations where event_id=? and user_id is not null");
    const events = new Map(), byUid = new Map(), seen = new Set(), handles = [];
    for (const e of evRows) {
      if (RULES.test_names.includes(e.name)) continue;
      const players = e.starting || e.n_regs || 0;
      const tier = tierOf(e.name, players, e.id);
      if (!tier) continue;
      const rs = regs.all(e.id);
      // Nobody played (a deck-submission shell, a not-yet-run event): not a result.
      if (!rs.some(r => (r.w || 0) + (r.l || 0) + (r.d || 0) > 0 || r.place)) continue;
      const ev = { id: e.id, date: String(e.start).slice(0, 10), name: e.name || "(unnamed event)", store: e.store, city: e.city,
                   state: e.state, country: e.country, players, tier };
      events.set(e.id, ev);
      const fix = fixes[e.id] ? fixes[e.id].places : {};
      const c = (tier === "setchamp" && cuts.get(e.id)) || {}, wonAt = (rs.find(r => r.user_id === c.winner) || {}).place;
      for (const r of rs) {
        r.place = truePlace(r.user_id, r.place, c.cut, c.winner, wonAt);
        if (fix[r.user_id]) [r.place, r.w, r.l, r.d] = fix[r.user_id];
        const row = { ev, handle: r.handle || null, w: r.w || 0, l: r.l || 0, d: r.d || 0, place: r.place || null, pair: pairs.get(e.id + ":" + r.user_id) || null,
                      elo: elo.get(e.id + ":" + r.user_id) || null };
        let list = byUid.get(r.user_id);
        if (!list) byUid.set(r.user_id, (list = []));
        list.push(row);
        if (row.handle) {
          const k = r.user_id + "\u0000" + row.handle;
          if (!seen.has(k)) { seen.add(k); handles.push([row.handle.toLowerCase(), r.user_id, row.handle]); }
        }
      }
    }
    // Finished matches at profile events (crawl_circuit.mjs), indexed by both players.
    const meets = new Map(), played = new Map(); // played: event id -> its matches, for Season Elo
    if (existsSync(circuitPath())) {
      const cdb = new DatabaseSync(circuitPath(), { readOnly: true });
      try {
        for (const m of cdb.prepare("select event_id, g, a, b, res from matches where a is not null and b is not null and a <> b and res in ('a','b','d','i','x')").all()) {
          const ev = events.get(m.event_id);
          if (!ev) continue;
          // The Play Hub can list one pairing twice in a round: kept once, dropped when the copies disagree (as the loader does).
          const pk = m.g + ":" + m.a + ":" + m.b;
          let es = played.get(ev.id);
          if (!es) played.set(ev.id, (es = new Map()));
          es.set(pk, { g: m.g, a: m.a, b: m.b, res: es.has(pk) && es.get(pk).res !== m.res ? "x" : m.res });
          for (const me of [m.a, m.b]) {
            const opp = me === m.a ? m.b : m.a;
            const o = m.res === "d" || m.res === "i" ? "d" : m.res === "x" ? "x" : (m.res === "a") === (me === m.a) ? "w" : "l";
            let list = meets.get(me);
            if (!list) meets.set(me, (list = []));
            list.push({ ev, round: m.g, opp, o });
          }
        }
      } finally { cdb.close(); }
    }
    cache = { path, events, byUid, handles, meets, played };
  } finally { db.close(); }
  return cache;
}

// newest first: date desc, event id desc
const newest = (a, b) => (a.ev.date < b.ev.date ? 1 : a.ev.date > b.ev.date ? -1 : b.ev.id - a.ev.id);

/** Profile for one RPH user id, or null when they have no competitive results. */
export async function profile(uid) {
  uid = Number(uid);
  if (!Number.isSafeInteger(uid)) return null;
  const rows = load().byUid.get(uid);
  if (!rows || !rows.length) return null;
  const sorted = [...rows].sort(newest);

  const hs = new Map(); // handle -> {last_seen, mx}
  for (const r of sorted) {
    if (!r.handle) continue;
    const h = hs.get(r.handle);
    if (!h) hs.set(r.handle, { last_seen: r.ev.date, mx: r.ev.id });
    else if (r.ev.id > h.mx) h.mx = r.ev.id; // SQL: max(id) over all of the handle's rows
  }
  const handles = [...hs].map(([handle, v]) => ({ handle, ...v }))
    .sort((a, b) => (a.last_seen < b.last_seen ? 1 : a.last_seen > b.last_seen ? -1 : b.mx - a.mx))
    .map(({ handle, last_seen }) => ({ handle, last_seen }));

  let w = 0, l = 0, d = 0, top8 = 0, top32 = 0, best = null;
  const cc = new Map();
  for (const r of sorted) {
    w += r.w; l += r.l; d += r.d;
    if (r.place >= 1 && r.place <= 8) top8++;
    if (r.place >= 1 && r.place <= 32) top32++;
    if (r.place > 0) {
      // best finish = smallest place / players; ties: bigger field, then newest (sorted is newest first)
      const p = Math.max(r.ev.players, 1);
      if (!best) best = r;
      else {
        const bp = Math.max(best.ev.players, 1);
        const lhs = r.place * bp, rhs = best.place * p;
        if (lhs < rhs || (lhs === rhs && r.ev.players > best.ev.players)) best = r;
      }
    }
    if (r.ev.country) cc.set(r.ev.country, (cc.get(r.ev.country) || 0) + 1);
  }
  const g = w + l + d;
  const dates = sorted.map((r) => r.ev.date);
  return {
    player: { uid, handle: handles[0] ? handles[0].handle : null, handles },
    summary: {
      events: sorted.length, w, l, d,
      win_pct: g > 0 ? Math.floor((2000 * w + g) / (2 * g)) / 10 : null, // half-up to 1 dp, integer math
      top8, top32,
      best: best ? { event_id: best.ev.id, name: best.ev.name, date: best.ev.date, place: best.place, players: best.ev.players } : null,
      first_seen: dates[dates.length - 1], last_seen: dates[0],
      countries: [...cc].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([c]) => c),
    },
    events: sorted.map((r) => ({
      id: r.ev.id, date: r.ev.date, name: r.ev.name, store: r.ev.store, city: r.ev.city, state: r.ev.state,
      country: r.ev.country, players: r.ev.players, tier: r.ev.tier, w: r.w, l: r.l, d: r.d, place: r.place, pair: r.pair,
      elo_before: r.elo ? r.elo[0] : null, elo_after: r.elo ? r.elo[1] : null,
    })),
    rivals: rivalsOf(uid),
  };
}

const latestHandle = (uid) => {
  const rows = load().byUid.get(uid) || [];
  const r = [...rows].sort(newest).find((x) => x.handle);
  return r ? r.handle : null;
};

/** Most-played opponents: met at least twice, top 8 (most meetings, then latest, then uid). x counts as a loss. */
function rivalsOf(uid) {
  const by = new Map();
  for (const m of load().meets.get(uid) || []) {
    const k = by.get(m.opp) || { uid: m.opp, n: 0, w: 0, l: 0, d: 0, last_met: m.ev.date };
    k.n++; if (m.o === "w") k.w++; else if (m.o === "d") k.d++; else k.l++;
    if (m.ev.date > k.last_met) k.last_met = m.ev.date;
    by.set(m.opp, k);
  }
  return [...by.values()].filter((k) => k.n >= 2)
    .sort((a, b) => b.n - a.n || (a.last_met < b.last_met ? 1 : a.last_met > b.last_met ? -1 : a.uid - b.uid))
    .slice(0, 8)
    .map((k) => ({ uid: k.uid, handle: latestHandle(k.uid), n: k.n, w: k.w, l: k.l, d: k.d, last_met: k.last_met }));
}

/** Everyone a player has met, most often first: [[uid, handle, [[event_id, round, res, their pair]] newest first]] (SQL: player_opponents). */
export function opponents(uid) {
  const by = new Map(), { byUid, meets } = load(), at = (u, id) => (byUid.get(u) || []).find((x) => x.ev.id === id) || {};
  for (const m of meets.get(Number(uid)) || []) by.set(m.opp, [...(by.get(m.opp) || []), m]);
  const cmp = (a, b) => (a.ev.date < b.ev.date ? 1 : a.ev.date > b.ev.date ? -1 : b.ev.id - a.ev.id || b.round - a.round);
  return [...by].map(([u, l]) => [u, l.sort(cmp)]).sort((a, b) => b[1].length - a[1].length || (a[1][0].ev.date < b[1][0].ev.date ? 1 : a[1][0].ev.date > b[1][0].ev.date ? -1 : a[0] - b[0]))
    .map(([u, l]) => [u, (l.map((m) => at(u, m.ev.id)).find((r) => r.handle) || {}).handle || null, l.map((m) => [m.ev.id, m.round, m.o, at(u, m.ev.id).pair || null])]);
}

/** Every meeting of a and b, newest first, from a's side (SQL: player_h2h). */
export async function h2h(a, b) {
  a = Number(a); b = Number(b);
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a === b) return [];
  const pairAt = (uid, evId) => { const r = (load().byUid.get(uid) || []).find((x) => x.ev.id === evId); return r ? r.pair : null; };
  return (load().meets.get(a) || []).filter((m) => m.opp === b)
    .sort((x, y) => (x.ev.date < y.ev.date ? 1 : x.ev.date > y.ev.date ? -1 : y.ev.id - x.ev.id || y.round - x.round))
    .map((m) => ({ event_id: m.ev.id, date: m.ev.date, name: m.ev.name, tier: m.ev.tier, round: m.round, res: m.o,
                   a_pair: pairAt(a, m.ev.id), b_pair: pairAt(b, m.ev.id) }));
}

/** Handle-prefix search (>= 2 chars, <= 50). Result: [{uid, handle, events, last_seen}]. */
export async function search(q, limit = 20) {
  const s = String(q ?? "").trim().toLowerCase();
  if ([...s].length < 2) return [];
  limit = Math.min(Math.max(Number.isFinite(+limit) ? Math.trunc(+limit) : 20, 1), 50);
  const { handles, byUid } = load();
  const uids = new Set();
  for (const [h, uid] of handles) if (h.startsWith(s)) uids.add(uid);
  const out = [];
  for (const uid of uids) {
    const rows = [...byUid.get(uid)].sort(newest);
    const h = rows.find((r) => r.handle);
    out.push({ uid, handle: h ? h.handle : null, events: rows.length, last_seen: rows[0].ev.date });
  }
  out.sort((a, b) => b.events - a.events || (a.last_seen < b.last_seen ? 1 : a.last_seen > b.last_seen ? -1 : a.uid - b.uid));
  return out.slice(0, limit);
}

/** This season's championship invites (SQL: circuit_invites, supabase/221). */
export async function qualified() {
  const { events, byUid } = load();
  const want = new Map(inviteQuery().map(([id, cut, ties]) => [id, { cut, ties, all: [] }]));
  for (const [uid, rows] of byUid) for (const r of rows) {
    const w = want.get(r.ev.id);
    if (w && r.place > 0 && CIRCUIT.has(r.ev.tier)) w.all.push({ uid, handle: r.handle, place: r.place, pts: 3 * r.w + r.d });
  }
  const out = [];
  for (const [id, w] of want) {
    if (!w.all.length) continue;
    const at = w.all.filter((r) => r.place === w.cut).map((r) => r.pts);
    const line = w.ties && at.length ? Math.min(...at) : Infinity;
    const ev = events.get(id);
    out.push({ id, date: ev.date, players: ev.players, rows: w.all.filter((r) => r.place <= w.cut || r.pts >= line)
      .sort((a, b) => a.place - b.place || a.uid - b.uid).map(({ uid, handle, place }) => ({ uid, handle, place })) });
  }
  return buildQualified(out);
}

/** Circuit season from..to (ISO dates, inclusive; SQL: circuit_season). Leaders: 2+ circuit events, top 8s then titles then win %. */
export async function season(from, to) {
  const { events, byUid } = load();
  const inWin = (ev) => CIRCUIT.has(ev.tier) && ev.date >= from && ev.date <= to;
  const winner = new Map(); // event id -> {uid, handle}, lowest uid on a tie
  const leaders = [];
  for (const [uid, rows] of byUid) {
    const rs = rows.filter((r) => inWin(r.ev)).sort(newest);
    for (const r of rs) if (r.place === 1) { const w = winner.get(r.ev.id); if (!w || uid < w.uid) winner.set(r.ev.id, { uid, handle: r.handle }); }
    if (rs.length < 2) continue;
    let w = 0, l = 0, d = 0, top8 = 0, wins = 0, best = null;
    for (const r of rs) {
      w += r.w; l += r.l; d += r.d;
      if (r.place >= 1 && r.place <= 8) top8++;
      if (r.place === 1) wins++;
      if (r.place > 0 && (!best || r.place * Math.max(best.ev.players, 1) < best.place * Math.max(r.ev.players, 1)
        || (r.place * Math.max(best.ev.players, 1) === best.place * Math.max(r.ev.players, 1) && r.ev.players > best.ev.players))) best = r;
    }
    const g = w + l + d, h = rs.find((r) => r.handle), e = rs.find((r) => r.elo);
    leaders.push({ uid, handle: h ? h.handle : null, events: rs.length, w, l, d,
      win_pct: g > 0 ? Math.floor((2000 * w + g) / (2 * g)) / 10 : null, top8, wins,
      best: best ? { place: best.place, players: best.ev.players, event_id: best.ev.id } : null, elo: e ? e.elo[1] : null });
  }
  leaders.sort((a, b) => b.top8 - a.top8 || b.wins - a.wins || (b.win_pct ?? -1) - (a.win_pct ?? -1) || a.uid - b.uid);
  const evs = [...events.values()].filter(inWin).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.id - a.id)).slice(0, 100)
    .map((e) => ({ id: e.id, date: e.date, name: e.name, tier: e.tier, players: e.players, winner: winner.get(e.id) || null }));
  return { from, to, leaders: leaders.slice(0, 200), events: evs };
}

/** The pair each player was last seen on, {pair: [uid, ...]} (SQL: player_last_pairs, supabase/233). */
export function lastPairs() {
  const from = new Date(Date.now() - 180 * 864e5).toISOString().slice(0, 10), out = {};
  for (const [uid, rows] of load().byUid) {
    const r = rows.filter((x) => x.pair && x.w + x.l + x.d > 0 && x.ev.date >= from).sort(newest)[0];
    if (r) (out[r.pair] = out[r.pair] || []).push(uid);
  }
  return out;
}
/** One DLC season (SQL: season_standings, supabase/225): top 300 by Season Elo, and its events. */
export async function standings(n) { const s = await seasonBoard(n); return { ...s, leaders: s.leaders.slice(0, 300) }; }
/** The same season for every player, as short rows (SQL: season_board, supabase/225). */
export async function board(n) {
  const { season, leaders } = await seasonBoard(n), fields = {};
  for (const r of leaders) if (r.best) fields[r.best.event_id] = r.best.players;
  return { season, fields, rows: leaders.map((r) => [r.uid, r.handle, r.score, r.events, r.w, r.l, r.d, r.best && r.best.place, r.best && r.best.event_id, r.elo]).sort((a, b) => b[2] - a[2] || a[0] - b[0]) };
}
async function seasonBoard(n) {
  n = Number(n);
  const { events, byUid, played } = load();
  const inSeason = new Set([...events.values()].filter((e) => categoryOf(e) === "circuit" && seasonOf(e) === n).map((e) => e.id));
  const top = new Map(), leaders = [];
  const selo = seasonElo([...inSeason].map((id) => events.get(id)).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id))
    .flatMap((e) => [...(played.get(e.id) || new Map()).values()].sort((x, y) => x.g - y.g || x.a - y.a || x.b - y.b)));
  for (const [uid, rows] of byUid) {
    const rs = rows.filter((r) => inSeason.has(r.ev.id) && r.w + r.l + r.d > 0).sort(newest);
    if (!rs.length) continue;
    let w = 0, l = 0, d = 0, top8 = 0, wins = 0;
    const fin = [];
    for (const r of rs) {
      w += r.w; l += r.l; d += r.d;
      if (r.place >= 1 && r.place <= 8) top8++;
      if (r.place === 1) wins++;
      if (r.place >= 1 && r.place <= (r.ev.tier === "ccq" ? 1 : 8)) { if (!top.has(r.ev.id)) top.set(r.ev.id, []); top.get(r.ev.id).push({ uid, handle: r.handle, place: r.place, pair: r.pair }); }
      const s = finishScore({ ...r.ev, place: r.place });
      if (s != null) fin.push({ s, r });
    }
    fin.sort((a, b) => b.s - a.s || b.r.ev.players - a.r.ev.players || newest(a.r, b.r));
    const h = rs.find((r) => r.handle), e = rs.find((r) => r.elo), best = fin[0];
    leaders.push({ uid, handle: h ? h.handle : null, score: selo.get(uid) ?? 1500,
      events: rs.length, w, l, d, top8, wins,
      best: best ? { place: best.r.place, players: best.r.ev.players, event_id: best.r.ev.id } : null, elo: e ? e.elo[1] : null });
  }
  leaders.sort((a, b) => b.score - a.score || b.wins - a.wins || b.top8 - a.top8 || a.uid - b.uid);
  const evs = [...events.values()].filter((e) => inSeason.has(e.id))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.players - a.players || b.id - a.id))
    .map((e) => ({ id: e.id, date: e.date, name: e.name, tier: e.tier, players: e.players, city: e.city, state: e.state, country: e.country,
      top: (top.get(e.id) || []).sort((a, b) => a.place - b.place || a.uid - b.uid) }));
  return { season: n, players: leaders.length, leaders, events: evs };
}

/** Career Elo before and after one event, everyone (SQL: event_elo, supabase/230). */
export function eventElo(id) {
  const out = [], one = (v) => Math.round(v * 10) / 10; // numeric(6,1) in Postgres
  for (const [k, [b, a]] of loadElo()) if (k.startsWith(id + ":") && b != null && a != null) out.push([Number(k.split(":")[1]), one(b), one(a)]);
  return out;
}

/** Players and events for the search box (SQL: rph_find, supabase/219). */
export async function find(q) {
  const s = [...String(q ?? "")].slice(0, 40).join("").trim().toLowerCase(), n = [...s].length;
  const { events, byUid, handles } = load();
  const hit = new Map();
  if (n >= 2) for (const [h, uid, raw] of handles) {
    if (n === 2 ? !h.startsWith(s) : !h.includes(s)) continue;
    const fit = h === s ? 1 : 0, got = hit.get(uid) || { fit: 0, hit: null };
    got.fit = Math.max(got.fit, fit);
    if (got.hit == null || raw < got.hit) got.hit = raw;
    hit.set(uid, got);
  }
  const players = [...hit].map(([uid, m]) => {
    const rows = [...byUid.get(uid)].sort(newest), h = rows.find((r) => r.handle);
    return { uid, handle: h ? h.handle : null, events: rows.length, circuit: rows.filter((r) => categoryOf(r.ev) === "circuit" && (r.w || 0) + (r.l || 0) + (r.d || 0) > 0).length, last_seen: rows[0].ev.date, ...m };
  }).sort((a, b) => b.fit - a.fit || b.circuit - a.circuit || b.events - a.events || (a.last_seen < b.last_seen ? 1 : a.last_seen > b.last_seen ? -1 : a.uid - b.uid)).slice(0, 12)
    .map(({ fit, hit: aka, ...p }) => ({ ...p, aka: String(p.handle || "").toLowerCase().includes(s) ? null : aka }));
  const words = n >= 3 ? s.split(/\s+/).filter(Boolean) : [];
  const evs = !words.length ? [] : [...events.values()].filter((e) => {
    const text = [e.name, e.city, e.store, e.state, e.country, e.date].filter((x) => x != null).join(" ").toLowerCase();
    return words.every((w) => text.includes(w));
  }).sort((a, b) => (categoryOf(b) === "circuit") - (categoryOf(a) === "circuit") || (a.date < b.date ? 1 : a.date > b.date ? -1 : b.players - a.players || b.id - a.id)).slice(0, 12)
    .map((e) => ({ id: e.id, date: e.date, name: e.name, tier: e.tier, players: e.players, store: e.store, city: e.city, state: e.state, country: e.country }));
  return { players, events: evs };
}
