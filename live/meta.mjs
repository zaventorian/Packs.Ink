// The meta hub's numbers: what live/tools/build_meta.mjs wrote ({events, ladder}) turned into the
// rows the Overview, Meta and deck pages show. Pure, shared by the page, the builder and the tests.
//
// Two sources, side by side, never added together: `ev` = decided matches at circuit events
// (Play Hub), `ld` = ranked play on duels.ink. Win rates leave mirrors out at events and count a
// draw as half; duels.ink's own pair totals hold mirrors, which sit at 50%.
import { INKS } from "./rph.mjs";
import { metaTable, wilson } from "./engine.mjs";

// Each set's Core window. The feed covers the newest set that has a qualifying event, so a new set
// takes over by itself: until its first big event is in, the page still shows the last one, by name.
// `since` = the first weekend counted (set 14: the weekend of its retail release; after that the
// store release). Add the next set when its date is known: test_live_circuit fails while one is
// missing or differs from Index.html. The deck NAMES (engine.mjs ARCHETYPES) are fitted by hand per set.
export const CORE_SETS = [
  { n: 14, name: "Hyperia City", since: "2026-10-25" },
  { n: 15, name: "Into the Inkdark", since: "2027-02-05" },
];
/** The set in Core on a day: {n, name, since, until}; until = the next set's first day, or null. */
export function setOn(day) {
  const i = Math.max(0, CORE_SETS.findLastIndex(s => s.since <= String(day)));
  return { ...CORE_SETS[i], until: (CORE_SETS[i + 1] || {}).since || null };
}

/** "steel-amber" -> "amber-steel"; null unless it is two different inks. */
export function normPair(p) {
  const x = String(p || "").toLowerCase().split("-").filter(i => INKS.includes(i)).sort();
  return x.length === 2 && x[0] !== x[1] ? x.join("-") : null;
}
export const CUTS = { "bo3-all": "Bo3", "bo3-lplus": "Bo3 Legendary+", "bo1-all": "Bo1", "bo1-lplus": "Bo1 Legendary+" };

const rate = (w, l, d = 0) => { const n = w + l + d, [lo, hi] = wilson(w + d / 2, n); return { w, l, d, n, wr: n ? (w + d / 2) / n : null, lo, hi }; };

/** Every ink pair over the given events: field share, Top 8 share, match win rate. */
export function eventRows(events) {
  const T = new Map();
  let known = 0, top8 = 0;
  for (const e of events) {
    known += e.known; top8 += e.top8;
    for (const [k, r] of Object.entries(e.pairs)) {
      const t = T.get(k) || T.set(k, { k, players: 0, top8: 0, w: 0, l: 0, d: 0 }).get(k);
      t.players += r.n; t.top8 += r.top8; t.w += r.w; t.l += r.l; t.d += r.d;
    }
  }
  return new Map([...T].map(([k, t]) => [k, { ...t, ...rate(t.w, t.l, t.d), share: t.players / known, top8Share: top8 ? t.top8 / top8 : 0 }]));
}
/** One ladder cut by ink pair. delta = share of the last whole week minus the week before. */
export function ladderRows(cut) {
  return new Map((cut ? cut.pairs : []).filter(p => p.g).map(p => {
    const h = p.hist;
    return [p.k, { ...p, ...rate(p.w, p.g - p.w), delta: h.length > 1 ? h[h.length - 1] - h[h.length - 2] : null }];
  }));
}
/** The meta table: [{k, ev, ld}], most played at events first. */
export function metaRows(d, cutKey) {
  const ev = eventRows(d.events), ld = ladderRows(d.ladder && d.ladder[cutKey]);
  return [...new Set([...ev.keys(), ...ld.keys()])].map(k => ({ k, ev: ev.get(k) || null, ld: ld.get(k) || null }))
    .sort((a, b) => (b.ev ? b.ev.share : 0) - (a.ev ? a.ev.share : 0) || (b.ld ? b.ld.share : 0) - (a.ld ? a.ld.share : 0));
}

/** a against b at events, from a's side. */
export function eventVs(events, a, b) {
  const [x, y] = a < b ? [a, b] : [b, a];
  let w = 0, l = 0, d = 0;
  for (const e of events) { const c = e.mu[x + "|" + y]; if (c) { w += c[0]; l += c[1]; d += c[2]; } }
  return a === x ? rate(w, l, d) : rate(l, w, d);
}
/** a against b on the ladder, from a's side. */
export function ladderVs(cut, a, b) {
  const [x, y] = a < b ? [a, b] : [b, a], c = cut && cut.mu[x + "|" + y];
  if (!c) return rate(0, 0);
  return a === x ? rate(c[1], c[0] - c[1]) : rate(c[0] - c[1], c[1]);
}
/** One name for a duels.ink deck: its ink pair and what it is called there or here. */
export const deckKey = x => `${x.k}|${x.arch || x.name || ""}`;
/** Deck i against deck j of a ladder cut (places in cut.decks), from i's side. Games, not matches. */
export function deckVs(cut, i, j) {
  const c = cut && cut.dm && cut.dm[i < j ? `${i}|${j}` : `${j}|${i}`];
  if (!c) return rate(0, 0);
  return i < j ? rate(c[1], c[0] - c[1]) : rate(c[0] - c[1], c[1]);
}
/** An event still being played: each ink pair's share of the field beside its share of the leaders. */
export function runningRows(model) {
  const t = metaTable(model, "pair"), top = t.field >= 128 ? 32 : t.field >= 64 ? 16 : 8;
  const lead = model.standings.slice(0, top).map(s => (model.players.get(s.uid) || {}).pair).filter(Boolean);
  return { top, known: t.known, field: t.field, rows: t.rows.map(r => ({ ...r, k: r.key, topShare: lead.length ? lead.filter(p => p === r.key).length / lead.length : 0 })) };
}
/** Every opponent of one deck, most met at events first. */
export function matchupsOf(d, k, cutKey, keys) {
  const cut = d.ladder && d.ladder[cutKey];
  return keys.filter(o => o !== k).map(o => ({ k: o, ev: eventVs(d.events, k, o), ld: ladderVs(cut, k, o) })).filter(r => r.ev.n || r.ld.n);
}
/** Matchups both sources call the same way, with the most lopsided first: [{a, b, ev, ld}], a favoured. */
export function edges(d, cutKey, keys, { minEv = 40, minLd = 200 } = {}) {
  const cut = d.ladder && d.ladder[cutKey], out = [];
  for (const a of keys) for (const b of keys) {
    if (a === b) continue;
    const ev = eventVs(d.events, a, b), ld = ladderVs(cut, a, b);
    if (ev.n >= minEv && ev.wr > 0.52 && (!cut || (ld.n >= minLd && ld.wr > 0.52))) out.push({ a, b, ev, ld, by: cut ? Math.min(ev.wr, ld.wr) : ev.lo });
  }
  return out.sort((x, y) => y.by - x.by);
}
