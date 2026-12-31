// What a player's finishes amount to: their awards, and the golden cards that came with them.
// Pure, from the event list /live-api/player/<uid> returns (newest first).
import { categoryOf, seasonOf, titleOf, isWin, finishScore, isInviteOnly, isSwissOnly, kindOf, madeDay2, isLcq, podCut, stopOf, placeOf, countryName } from "./circuit.mjs";

const CUTS = { circuit: [2, 4, 8, 16, 32, 64], ccq: [2, 4, 8, 16], setchamp: [2, 4, 8] };
/** Which cut a finish made: "win", 2, 4 … or 0. A cut counts only when most of the field missed it. */
export function cutOf(e) {
  const c = categoryOf(e);
  if (!(e.place > 0) || !(e.players >= 8) || (c !== "circuit" && c !== "setchamp")) return 0;
  if (isWin(e)) return "win";
  return CUTS[c === "setchamp" ? c : e.tier === "ccq" ? "ccq" : "circuit"].find(n => e.place <= n && n * 2 <= e.players) || 0;
}
const labelOf = (e, cut) => (cut === "win" ? "Champion" : cut === 2 && e.place === 2 ? "Runner-up" : cut === 2 ? "1st place" : cut ? `Top ${cut}` : "Competitor");
const newer = (a, b) => (a < b ? 1 : a > b ? -1 : 0);
const toneOf = (e, cut) => (cut === "win" || e.place === 1 ? "gold" : cut === 2 ? "silver" : cut && cut <= 8 ? "bronze" : "plain");

/**
 * Circuit finishes, best first: [{label, cut, tone: gold|silver|bronze|plain, where, kind, e}].
 * Playing in an invite-only event is an award by itself, and so is making Day 2. So is a deep run in a
 * Last Chance Qualifier (`pod`): winning a pod sits by a CCQ win, just under a DLC (Zaven, 2026-12-27).
 */
export function circuitAwards(events) {
  const out = [];
  for (const e of events) {
    const cut = cutOf(e), pod = podCut(e);
    if (pod === "win" || (pod && pod <= 8)) { // eight pods, so a pod's Top 4 is 32 players
      out.push({ label: pod === "win" ? "Pod winner" : pod === 2 ? "Pod runner-up" : `Pod Top ${pod}`, cut: pod, pod: true, tone: toneOf(e, pod), where: titleOf(e).full, kind: kindOf(e), e, worth: Math.log2(e.players / (8 * (pod === "win" ? 1 : pod))) + (pod === "win" ? 0.5 : 0) }); // under a Top 16 at a big DLC
      continue;
    }
    if (categoryOf(e) !== "circuit" || (!cut && !madeDay2(e) && !(isInviteOnly(e) && (e.w || 0) + (e.l || 0) + (e.d || 0)))) continue;
    out.push({ label: !cut && madeDay2(e) ? "Day 2" : labelOf(e, cut), cut, tone: toneOf(e, cut), where: titleOf(e).full, kind: kindOf(e), e, worth: finishScore(e) + (cut === "win" ? 3 : 0) + (e.tier === "worlds" ? 3.5 : 0) });
  }
  return out.sort((a, b) => b.worth - a.worth || newer(a.e.date, b.e.date));
}
const US = { CA: "California", FL: "Florida", HI: "Hawaii", IN: "Indiana", NV: "Nevada", VA: "Virginia", WI: "Wisconsin" };
/** What an event's badge says inside, the way the organisers' own do: {top: city, sub: state or country, year}. A championship says which one, a CCQ says CCQ, a Last Chance Qualifier LCQ. */
export function badgeText(e) {
  const s = stopOf(e), p = placeOf(e), year = String(e.date || "").slice(0, 4), [city, st] = p.city.split(", "), land = countryName(p.cc);
  const ch = s && /^(.*) Championship/.exec(s.name);
  if (ch) return { top: ch[1], sub: isLcq(e) ? "LCQ" : "Championship", year };
  if (e.tier === "ccq") return city ? { top: city, sub: "CCQ", year } : { top: "CCQ", sub: land, year };
  return { top: city || land, sub: US[st] || (land === city ? "" : land), year };
}
/** Every DLC, championship and Worlds they played, awards first (CCQs and Last Chance Qualifiers only with one), then the rest, newest first. The rest have label "". */
export function eventWall(events) {
  const won = circuitAwards(events), has = new Set(won.map(a => a.e.id));
  return [...won, ...events.filter(e => categoryOf(e) === "circuit" && e.tier !== "ccq" && !has.has(e.id)).sort((a, b) => newer(a.date, b.date)).map(e => ({ label: "", cut: 0, tone: "plain", e }))];
}
/**
 * Set Championships by the set they were for, newest first:
 * [{set, played, w, l, d, tone, tops: [{label, cut, n, e}] best first}]. A local regular plays a dozen a season.
 */
export function setSeasons(events) {
  const sets = new Map(), rank = c => (c === "win" ? 1 : c);
  for (const e of events) {
    if (e.tier !== "setchamp") continue;
    const cut = cutOf(e), k = kitOf(e), set = k ? k.name : "Earlier sets", s = sets.get(set) || { set, from: k ? k.from : "", played: 0, w: 0, l: 0, d: 0, tops: [] }, t = s.tops.find(x => x.label === labelOf(e, cut));
    sets.set(set, s); s.played++; s.w += e.w || 0; s.l += e.l || 0; s.d += e.d || 0;
    if (!cut) continue;
    if (t) { t.n++; if (finishScore(e) > finishScore(t.e)) t.e = e; } else s.tops.push({ label: labelOf(e, cut), cut, tone: toneOf(e, cut), n: 1, e });
  }
  for (const s of sets.values()) { s.tops.sort((a, b) => rank(a.cut) - rank(b.cut) || a.e.place - b.e.place); s.tone = s.tops[0] ? s.tops[0].tone : "plain"; }
  return [...sets.values()].sort((a, b) => newer(a.from, b.from));
}
export const setAwards = events => setSeasons(events).filter(s => s.tops.length);
/** The set an event was for, "" before the ones we know. */
export const setOf = e => (kitOf(e) || { name: "" }).name;
/** The promo card of the set an event was for, {set, num}, or null: a picture for a player with no list. */
export const setCard = e => { const k = kitOf(e); return k && k.set ? { set: k.set, num: k.num } : null; };

const CIRCUIT_WORTH = { win: 20, 2: 14, 4: 12, 8: 9, 16: 6, 32: 4, 64: 3 }, SET_WORTH = { win: 3, 2: 1.5, 4: 0.7, 8: 0.3 };
/**
 * What a player is best known for, and the lines that say it when there is room for only `max`:
 * {lead: "circuit" | "sets" | "new", rows: [{a} one circuit award | {s} one set | {all: sets} every set in one line]}.
 * The stronger side leads; the other keeps its share of the lines, at least one. Every top cut at
 * a DLC or bigger, and every pod won, gets its line before a set's store wins do (Zaven, 2026-12-27).
 */
export function feats(awards, sets, max) {
  const cw = awards.reduce((n, a) => n + (a.cut ? CIRCUIT_WORTH[a.cut] * (a.e.tier === "ccq" || a.pod ? 0.45 : 1) : a.label === "Day 2" ? 2 : 4), 0), sw = sets.reduce((n, s) => n + s.tops.reduce((m, t) => m + SET_WORTH[t.cut] * t.n, 0), 0);
  if (!awards.length && !sets.length) return { lead: "new", rows: [] };
  const lead = cw >= sw ? "circuit" : "sets", fits = awards.length + sets.length <= max, A = awards.map(a => ({ a })), B = sets.map(s => ({ s }));
  const mostly = l => [...l.slice(0, max - (sets.length ? 1 : 0)), ...(sets.length > 1 ? [{ all: sets }] : B)], big = r => (r.a.pod ? r.a.cut === "win" : r.a.cut && r.a.e.tier !== "ccq");
  if (lead === "circuit") return { lead, rows: fits ? [...A, ...B] : mostly(A) };
  const n = fits ? A.length : Math.max(1, max - B.length, Math.round((max * cw) / (cw + sw))), shown = A.filter((r, i) => i < n || big(r));
  if (!fits && shown.length >= max - 1) return { lead, rows: mostly(shown) };
  const keep = new Set([...sets].sort((x, y) => SET_WORTH[y.tops[0].cut] - SET_WORTH[x.tops[0].cut]).slice(0, max - shown.length)); // its weakest seasons go first
  return { lead, rows: [...shown.filter(big), ...B.filter(r => keep.has(r.s)), ...shown.filter(r => !big(r))] };
}

// ---------- the few cards worth showing ----------
// Not a prize list: what a place paid varies (tied records, half the cards at some Asian events), so
// finishes speak for themselves (Zaven, 2026-12-26). Kept: the golden cards, where who got one is
// certain, and what Worlds 2026 gave.
//   Golden Mickey (Season 2) and golden Hades (Season 3): the Top 8 of a DLC main event in North America
//   and Europe, the Top 4 everywhere else (publisher's recaps of Melbourne and São Paulo, organisers' pages
//   for São Paulo 2, Hong Kong and Bangkok). Season 3's Main Event 2 gives none. The North American and
//   European Championships and Worlds: Top 8.
//   Never published, so absent: the Asia and Brazil championships.
const TOP4 = new Set(["SG", "HK", "TW", "PH", "TH", "AU", "BR"]);
const GOLD_CHAMPS = new Set([886104, 924487]); // North America and Europe 2026
/** The last place that got a golden card at this event, 0 for none. */
export function goldenTop(e) {
  const s = stopOf(e);
  if (e.tier === "worlds") return String(e.date).startsWith("2026") ? 8 : 0;
  if (isInviteOnly(e)) return GOLD_CHAMPS.has(Number(e.id)) ? 8 : 0;
  if (e.tier !== "dlc" || !s || s.ev[e.id] == null || isSwissOnly(e)) return 0;
  return TOP4.has(s.cc) ? 4 : 8;
}
const CARDS = {
  mickey: { name: "Golden Mickey", set: "Lorcana Challenge Promo (C1)", num: "5" },
  hades: { name: "Golden Hades", gold: true }, // not in the catalog
};
/** The golden cards these finishes earned: [{k, name, set, num, gold, n, at: [events]}]. */
export function goldenCards(events) {
  const got = new Map();
  for (const e of events) {
    if (!(e.place > 0 && e.place <= goldenTop(e))) continue;
    const k = seasonOf(e) === 3 ? "hades" : "mickey", x = got.get(k) || { k, ...CARDS[k], n: 0, at: [] };
    x.n++; x.at.push(e); got.set(k, x);
  }
  return Object.keys(CARDS).map(k => got.get(k)).filter(Boolean);
}

// ---------- sets ----------
// `from` = the first day of that set's Set Championship window; a store that runs one late usually says
// the set. set + num = its promo, a picture for a player with no list on record.
const KITS = [
  { name: "Reign of Jafar", from: "2025-07-01", set: "Promo Set 2", num: "33" },
  { name: "Fabled", from: "2025-10-01", set: "Promo Set 3", num: "5" },
  { name: "Whispers in the Well", from: "2025-12-26", set: "Promo Set 3", num: "24" },
  { name: "Winterspell", from: "2026-03-28", set: "Promo Set 3", num: "34" },
  { name: "Wilds Unknown", from: "2026-05-29", set: "Promo Set 3", num: "54" },
  { name: "Attack of the Vine!", from: "2026-08-28", set: "Promo Set 4", num: "16" },
  { name: "Hyperia City", from: "2026-12-26" }, // add its promo once it is in the catalog
  { name: "Into the Inkdark", from: "2027-03-19" }, // to April 11, from the official season schedule
];
function kitOf(e) {
  const n = String(e.name || "").toLowerCase();
  return KITS.find(k => n.includes(k.name.toLowerCase().replace("!", ""))) || KITS.findLast(k => String(e.date) >= k.from) || null;
}
