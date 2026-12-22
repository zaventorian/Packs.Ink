// "Meta going in": what the paper results Packs.Ink already holds (tournament_results_v, the
// Tournaments page's data) say about each ink pair in the weeks BEFORE an event.
//
// Shared by the Worker (worker/live_api.mjs, edge-cached) and the dev server. Only aggregates
// leave here: no player names, no deck ids.
//
// Most of those events carry only their top cut (Top 8 to Top 32); a few carry the whole field
// (a DLC main, some big locals). So:
//   - share = a pair's share of Top 8 finishes (place_rank <= 8) across every event in the window;
//   - conversion = Top 8 share / field share, from the full-field events only, and only when
//     the pair had enough players there to mean something.
import { isSwissOnlyTab } from "./circuit.mjs";

export const PAPER_WEEKS = 6;
export const PAPER_FORMATS = { core: "core", infinity: "infinity" };
const DAY = 86400e3;
const MIN_FIELD_FOR_CONV = 20; // players on a pair across the full-field events
const FULL_FIELD = 0.5; // results held / players: at or above this an event counts as full-field

/** /live-api/paper?f=core&before=2026-12-18 -> {f, before} or null. */
export function paperRoute(pathname, params) {
  if (pathname !== "/live-api/paper" || !params) return null;
  const f = PAPER_FORMATS[String(params.get("f") || "").toLowerCase()];
  const before = String(params.get("before") || "");
  if (!f || !/^20\d\d-\d\d-\d\d$/.test(before) || isNaN(Date.parse(before + "T00:00:00Z"))) return null;
  // Each distinct date is its own cache key and a Supabase read: only dates that can matter.
  const t = Date.parse(before + "T00:00:00Z");
  if (t < Date.parse("2024-06-01T00:00:00Z") || t > Date.now() + 366 * 864e5) return null;
  return { f, before };
}

/** An RPH event -> the paper format and the day before it starts, or null (sealed, unknown). */
export function paperQueryFor(ev) {
  const fm = String((ev && ev.format) || "").toLowerCase();
  const f = /infinity/.test(fm) ? "infinity" : /core|constructed/.test(fm) ? "core" : null;
  const t = Date.parse(ev && ev.start);
  if (!f || isNaN(t)) return null;
  return { f, before: new Date(t).toISOString().slice(0, 10) };
}

const pairKey = inks => {
  if (!Array.isArray(inks) || inks.length !== 2) return null;
  const k = inks.map(x => String(x || "").trim().toLowerCase()).filter(Boolean).sort();
  return k.length === 2 && k[0] !== k[1] ? k.join("-") : null;
};

/**
 * Pure: rows of tournament_results_v (tournament_id, event_date, num_players, place_rank,
 * deck_inks) already limited to one format -> the summary the page shows.
 */
export function paperMeta(rows, { before, weeks = PAPER_WEEKS }) {
  const end = Date.parse(before + "T00:00:00Z");
  const start = end - weeks * 7 * DAY;
  const mid = end - Math.floor(weeks / 2) * 7 * DAY;
  const events = new Map(); // tournament_id -> {date, players, held, rows}
  for (const r of rows) {
    const t = Date.parse(r.event_date + "T00:00:00Z");
    if (!(t >= start && t < end)) continue;
    let e = events.get(r.tournament_id);
    if (!e) events.set(r.tournament_id, (e = { t, players: r.num_players || 0, rows: [] }));
    e.rows.push(r);
  }
  const pairs = new Map();
  const P = k => pairs.get(k) || (pairs.set(k, { key: k, top8: 0, early: 0, late: 0, wins: 0, field: 0, fieldTop8: 0 }), pairs.get(k));
  let top8 = 0, early = 0, late = 0, field = 0, fieldTop8 = 0, fullEvents = 0, wins = 0;
  for (const e of events.values()) {
    const full = e.players > 0 && e.rows.length / e.players >= FULL_FIELD;
    if (full) fullEvents++;
    for (const r of e.rows) {
      const k = pairKey(r.deck_inks);
      if (!k) continue;
      const inTop = r.place_rank != null && r.place_rank <= 8;
      if (inTop) {
        const p = P(k);
        p.top8++; top8++;
        if (e.t >= mid) { p.late++; late++; } else { p.early++; early++; }
        if (r.place_rank === 1 && !isSwissOnlyTab(r.tournament_name, r.event_date)) { p.wins++; wins++; }
      }
      if (full) {
        const p = P(k);
        p.field++; field++;
        if (inTop) { p.fieldTop8++; fieldTop8++; }
      }
    }
  }
  const out = [...pairs.values()].filter(p => p.top8 || p.field).map(p => ({
    key: p.key,
    top8: p.top8,
    share: top8 ? p.top8 / top8 : 0,
    wins: p.wins,
    // Share of Top 8s in the later half of the window minus the earlier half (null if either is empty).
    trend: early && late ? p.late / late - p.early / early : null,
    fieldShare: field ? p.field / field : null,
    conv: field && fieldTop8 && p.field >= MIN_FIELD_FOR_CONV ? (p.fieldTop8 / fieldTop8) / (p.field / field) : null,
  })).sort((a, b) => b.top8 - a.top8 || (b.fieldShare || 0) - (a.fieldShare || 0) || a.key.localeCompare(b.key));
  return {
    v: 1, before, weeks,
    from: new Date(start).toISOString().slice(0, 10),
    events: events.size, fullEvents, top8, wins, fieldPlayers: field,
    pairs: out,
  };
}

/** Fetch the window's rows through `get(path)` (PostgREST, already authorised) and summarise. */
export async function loadPaper({ f, before }, get, weeks = PAPER_WEEKS) {
  const from = new Date(Date.parse(before + "T00:00:00Z") - weeks * 7 * DAY).toISOString().slice(0, 10);
  const rows = [];
  for (let off = 0; off < 20000; off += 1000) {
    const page = await get(`tournament_results_v?select=tournament_id,tournament_name,event_date,num_players,place_rank,deck_inks`
      + `&tournament_format=eq.${f}&event_date=gte.${from}&event_date=lt.${before}&order=result_id&limit=1000&offset=${off}`);
    if (!Array.isArray(page)) throw new Error("paper: bad page");
    rows.push(...page);
    if (page.length < 1000) break;
  }
  return { ...paperMeta(rows, { before, weeks }), f };
}
