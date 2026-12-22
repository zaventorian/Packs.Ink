// Derived numbers for a player profile, from the event list /live-api/player/<uid> returns
// (newest first: {id, date, name, city, state, country, players, tier, w, l, d, place}).
// Pure, so the page, the dev server and the tests share one definition.
//
// Circuit = the events eLorcana rates (categoryOf in live/circuit.mjs); Other = everything else on
// profiles (see live/profile_tier.json for which events those are).
import { categoryOf } from "./circuit.mjs";
export const CIRCUIT = new Set(["worlds", "championship", "dlc", "ccq"]);
export const TIER_LABEL = { worlds: "Worlds", championship: "Championship", dlc: "DLC", ccq: "CCQ", setchamp: "Set Championship", major: "Big event" };
const TIER_ORDER = ["worlds", "championship", "dlc", "ccq", "setchamp", "major"];

/** Share of the field at or above this place: 1st of 100 = 0.01, 50th of 100 = 0.5. Null without a place. */
export const finishShare = e => (e.place > 0 && e.players > 0 ? Math.min(1, e.place / e.players) : null);

const better = (a, b) => {
  // smaller place / players wins; ties: bigger field, then newer
  const x = a.place * Math.max(b.players, 1), y = b.place * Math.max(a.players, 1);
  return x !== y ? x < y : a.players !== b.players ? a.players > b.players : a.date > b.date;
};

export function sectionStats(events) {
  let w = 0, l = 0, d = 0, top8 = 0, top32 = 0, wins = 0, shareSum = 0, placed = 0, best = null;
  const tiers = new Map(), decks = new Map();
  for (const e of events) {
    if (e.pair) {
      const k = decks.get(e.pair) || { pair: e.pair, events: 0, w: 0, l: 0, d: 0, top8: 0, wins: 0, best: null, last: e.date };
      k.events++; k.w += e.w || 0; k.l += e.l || 0; k.d += e.d || 0;
      if (e.place > 0) { if (e.place <= 8) k.top8++; if (e.place === 1) k.wins++; if (!k.best || better(e, k.best)) k.best = e; }
      decks.set(e.pair, k);
    }
    w += e.w || 0; l += e.l || 0; d += e.d || 0;
    const t = tiers.get(e.tier) || { tier: e.tier, events: 0, w: 0, l: 0, d: 0, top8: 0, wins: 0, best: null };
    t.events++; t.w += e.w || 0; t.l += e.l || 0; t.d += e.d || 0;
    if (e.place > 0) {
      placed++; shareSum += finishShare(e);
      if (e.place <= 8) { top8++; t.top8++; }
      if (e.place <= 32) top32++;
      if (e.place === 1) { wins++; t.wins++; }
      if (!best || better(e, best)) best = e;
      if (!t.best || better(e, t.best)) t.best = e;
    }
    tiers.set(e.tier, t);
  }
  const g = w + l + d;
  return {
    events: events.length, w, l, d, top8, top32, wins,
    winPct: g ? w / g : null,
    top8Rate: placed ? top8 / placed : null,
    avgFinish: placed ? shareSum / placed : null, // mean share of the field at or above them
    best,
    tiers: [...tiers.values()].sort((a, b) => TIER_ORDER.indexOf(a.tier) - TIER_ORDER.indexOf(b.tier)),
    // Ink pairs brought (known for circuit events the crawl covered), most played first.
    decks: [...decks.values()].sort((a, b) => b.events - a.events || (b.w - b.l) - (a.w - a.l) || (a.pair < b.pair ? -1 : 1)),
    decksKnown: events.filter(e => e.pair).length,
    first: events.length ? events[events.length - 1].date : null,
    last: events.length ? events[0].date : null,
  };
}

// Every month from the first event to the last, empty ones included (a gap is a gap).
function fillMonths(months) {
  const keys = [...months.keys()].sort();
  if (!keys.length) return [];
  const out = [];
  let [y, m] = keys[0].split("-").map(Number);
  const [ly, lm] = keys[keys.length - 1].split("-").map(Number);
  while (y < ly || (y === ly && m <= lm)) {
    const ym = `${y}-${String(m).padStart(2, "0")}`;
    out.push(months.get(ym) || { ym, events: 0, w: 0, l: 0, d: 0, circuit: 0 });
    if (++m > 12) { m = 1; y++; }
  }
  return out;
}

/** Everything the profile page shows, from one player's event list (newest first). */
export function profileStats(events) {
  const circuitEv = events.filter(e => categoryOf(e) === "circuit");
  const otherEv = events.filter(e => categoryOf(e) !== "circuit");
  const months = new Map();
  for (const e of events) {
    const ym = String(e.date).slice(0, 7);
    const m = months.get(ym) || { ym, events: 0, w: 0, l: 0, d: 0, circuit: 0 };
    m.events++; m.w += e.w || 0; m.l += e.l || 0; m.d += e.d || 0; if (categoryOf(e) === "circuit") m.circuit++;
    months.set(ym, m);
  }
  const count = key => {
    const c = new Map();
    for (const e of events) { const k = key(e); if (k) c.set(k, (c.get(k) || 0) + 1); }
    return [...c].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  };
  // Trophy case: every Top 8 at a circuit event, and every win anywhere on the profile.
  const trophies = events.filter(e => e.place > 0 && (e.place === 1 || (categoryOf(e) === "circuit" && e.place <= 8)))
    .sort((a, b) => a.place - b.place || (a.date < b.date ? 1 : -1));
  // Longest run of consecutive circuit events finishing in the top quarter of the field.
  let run = 0, bestRun = 0;
  for (const e of [...circuitEv].reverse()) { const s = finishShare(e); run = s != null && s <= 0.25 ? run + 1 : 0; bestRun = Math.max(bestRun, run); }
  return {
    all: sectionStats(events),
    circuit: sectionStats(circuitEv),
    other: sectionStats(otherEv),
    months: fillMonths(months),
    countries: count(e => e.country),
    places: count(e => [e.city, e.state || e.country].filter(Boolean).join(", ")),
    trophies,
    form: circuitEv.slice(0, 12).reverse().map(e => ({ id: e.id, date: e.date, name: e.name, tier: e.tier, place: e.place, players: e.players, share: finishShare(e) })),
    topQuarterRun: bestRun,
    elo: eloStats(events),
  };
}

/** eLorcana Elo across rated events (oldest first): latest, its last move, peak, series. null when unrated. */
export function eloStats(events) {
  const rated = events.filter(e => e.elo_after != null && e.elo_before != null)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id));
  if (!rated.length) return null;
  const last = rated[rated.length - 1];
  const peak = rated.reduce((p, e) => (e.elo_after > p.elo_after ? e : p), rated[0]);
  return {
    current: last.elo_after, change: Math.round((last.elo_after - last.elo_before) * 10) / 10, asOf: last,
    peak: peak.elo_after, peakAt: peak, start: rated[0].elo_before, rated: rated.length,
    series: rated.map(e => ({ id: e.id, date: e.date, name: e.name, tier: e.tier, place: e.place, players: e.players, before: e.elo_before, after: e.elo_after })),
  };
}

/** Events two players both played, newest first, and who finished ahead at how many. */
export function sharedEvents(a, b) {
  const bs = new Map(b.map(e => [e.id, e]));
  const rows = a.filter(e => bs.has(e.id)).map(e => ({ id: e.id, date: e.date, name: e.name, tier: e.tier, players: e.players, a: e, b: bs.get(e.id) }));
  let aAhead = 0, bAhead = 0;
  for (const r of rows) {
    if (!(r.a.place > 0 && r.b.place > 0)) continue;
    if (r.a.place < r.b.place) aAhead++; else if (r.b.place < r.a.place) bAhead++;
  }
  return { rows, aAhead, bAhead };
}

// ---- Season hub (/live?v=season) -------------------------------------------------------
/** ?s=12m|<year>|all -> {s, from, to} (ISO dates, `today` = UTC date). Anything else is 12m. */
export function seasonWindow(s, today) {
  const y = Number(today.slice(0, 4));
  if (s === "all") return { s, from: "2023-01-01", to: today };
  if (/^20\d\d$/.test(s) && +s >= 2023 && +s <= y) return { s, from: s + "-01-01", to: +s < y ? s + "-12-31" : today };
  const d = new Date(today + "T00:00:00Z");
  d.setUTCFullYear(d.getUTCFullYear() - 1);
  return { s: "12m", from: d.toISOString().slice(0, 10), to: today };
}
/** Validated /live-api/season dates -> {from, to}, or null. Each pair is a cache key and an RPC: only windows the page can ask for. */
export function seasonDates(from, to, now = Date.now()) {
  const day = (d) => { const t = /^20\d\d-\d\d-\d\d$/.test(d) ? Date.parse(d + "T00:00:00Z") : NaN; return isNaN(t) || new Date(t).toISOString().slice(0, 10) !== d ? NaN : t; };
  const a = day(from), b = day(to);
  if (isNaN(a) || isNaN(b) || a > b || from < "2023-01-01" || b > now + 864e5 || b - a > 1830 * 864e5) return null;
  return { from, to };
}
