// What a player's finishes amount to: their awards, and the cards and playmats those places paid.
// Pure, from the event list /live-api/player/<uid> returns (newest first).
import { categoryOf, seasonOf, titleOf, isWin, finishScore, isInviteOnly, kindOf, madeDay2 } from "./circuit.mjs";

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
 * Playing in an invite-only event is an award by itself, and so is making Day 2.
 */
export function circuitAwards(events) {
  const out = [];
  for (const e of events) {
    const cut = cutOf(e);
    if (categoryOf(e) !== "circuit" || (!cut && !madeDay2(e) && !(isInviteOnly(e) && (e.w || 0) + (e.l || 0) + (e.d || 0)))) continue;
    out.push({ label: !cut && madeDay2(e) ? "Day 2" : labelOf(e, cut), cut, tone: toneOf(e, cut), where: titleOf(e).full, kind: kindOf(e), e, worth: finishScore(e) + (cut === "win" ? 3 : 0) + (e.tier === "worlds" ? 3.5 : 0) });
  }
  return out.sort((a, b) => b.worth - a.worth || newer(a.e.date, b.e.date));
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
/** The promo card of the set an event was for, {set, num}, or null: a picture for a player with no list and no prize. */
export const setCard = e => { const k = kitOf(e); return k && k.set ? { set: k.set, num: k.num } : null; };

const CIRCUIT_WORTH = { win: 20, 2: 14, 4: 12, 8: 9, 16: 6, 32: 4, 64: 3 }, SET_WORTH = { win: 3, 2: 1.5, 4: 0.7, 8: 0.3 };
/**
 * What a player is best known for, and the lines that say it when there is room for only `max`:
 * {lead: "circuit" | "sets" | "new", rows: [{a} one circuit award | {s} one set | {all: sets} every set in one line]}.
 * The stronger side leads; the other keeps its share of the lines, at least one.
 */
export function feats(awards, sets, max) {
  const cw = awards.reduce((n, a) => n + (a.cut ? CIRCUIT_WORTH[a.cut] * (a.e.tier === "ccq" ? 0.45 : 1) : a.label === "Day 2" ? 2 : 4), 0), sw = sets.reduce((n, s) => n + s.tops.reduce((m, t) => m + SET_WORTH[t.cut] * t.n, 0), 0);
  if (!awards.length && !sets.length) return { lead: "new", rows: [] };
  const lead = cw >= sw ? "circuit" : "sets", fits = awards.length + sets.length <= max, A = awards.map(a => ({ a })), B = sets.map(s => ({ s }));
  if (lead === "circuit") return { lead, rows: fits ? [...A, ...B] : [...A.slice(0, max - (sets.length ? 1 : 0)), ...(sets.length > 1 ? [{ all: sets }] : B)] };
  const n = fits ? A.length : Math.min(A.length, Math.max(1, max - B.length, Math.round((max * cw) / (cw + sw)))), keep = new Set([...sets].sort((x, y) => SET_WORTH[y.tops[0].cut] - SET_WORTH[x.tops[0].cut]).slice(0, max - n)); // its weakest seasons go first
  return { lead, rows: [...B.filter(r => keep.has(r.s)), ...A.slice(0, n)] };
}

// ---------- prizes ----------
// What each event paid, by place, wins or just playing. Always cumulative: a Top 8 also got the
// Top 32 card (Zaven, 2026-12-26). Sources: the publisher's 2026 Championships page; Lorcana Player's
// tables for the 2025-26 and 2026-27 DLCs, Worlds 2026 and the 2026-27 CCQs; the Set Championship kits.
// Unpublished, so absent: the Asia and Brazil championships, and CCQs before 2026-27.
//   {at: place | wins: n | neither = everyone who played, set, num}   a catalog card
//   {.., mat: TCG Player product, name}   a playmat;  {.., mat: true, name, set, num}   one with no photo
//   in the catalog, shown with the art it is printed with
//   up: the foil that makes this non-foil not worth showing; gold: a one-off gilded copy; day2: label
const C1 = "Lorcana Challenge Promo (C1)", C2 = "Lorcana Challenge Promo (C2)", C3 = "Lorcana Challenge Promo (C3)";
const TAILOR = { at: 8, set: C1, num: "5" }; // Golden Mickey - Brave Little Tailor, serialized
const DLC2 = [TAILOR, { at: 16, mat: true, name: "Elsa - Ice Maker playmat", set: C2, num: "2" }, { at: 32, set: C2, num: "2" }, { at: 64, set: C2, num: "4" }, { wins: 3, set: C2, num: "3" }, { set: C2, num: "1" }];
const DLC3 = [{ at: 8, name: "Golden Hades - Dark Usurper", gold: true }, { at: 16, mat: true, name: "Madam Mim - Resourceful Trickster playmat", set: C3, num: "17" }, { at: 32, set: C3, num: "17" }, { at: 64, set: C3, num: "16" },
  { at: 64, label: "Day 2", mat: true, name: "Be Prepared playmat", set: C3, num: "15" }, { wins: 3, set: C3, num: "15" }, { set: C3, num: "14" }];
const CHAMP26 = [TAILOR, { at: 16, set: C2, num: "14" }, { at: 32, set: C2, num: "13" }, { at: 32, mat: 712029, name: "The Headless Horseman - Cursed Rider playmat" }, { at: 64, set: C2, num: "12" }, { at: 64, mat: 712028, name: "Down in New Orleans playmat" }, { set: C2, num: "11" }];
const SEASON2 = ["1", "2", "3", "4", "11", "12", "13", "14", "19"]; // every foil promo of 2025-26
const WORLDS26 = [{ at: 1, set: "Promo Set 5", num: "1", gold: true, name: "Mickey Mouse - Brave Little Prince, 1 of 1" }, TAILOR, { set: C2, num: "19" }, { mat: true, name: "Minnie Mouse - Amethyst Champion playmat", set: C2, num: "19" },
  ...SEASON2.map(num => ({ wins: 6, set: C2, num, extra: 1 })), ...SEASON2.map(num => ({ at: 2, set: C2, num, extra: 4 })), { at: 1, set: C2, num: "19", extra: 1 }];
const CCQ3 = [{ at: 8, mat: 711521, name: "Mother Knows Best playmat" }, { at: 32, set: C3, num: "13" }, { set: C3, num: "1", up: "13" }];
// Set Championships: a foil promo for the Top 8, a playmat for the champion. The plain promo everyone who
// played got is left out (Zaven).
// `from` = the first day of that set's window; a store that runs one late usually says the set.
const KITS = [
  { name: "Reign of Jafar", from: "2025-07-01", set: "Promo Set 2", num: "33", mat: 680933, of: "Jafar - High Sultan of Lorcana" },
  { name: "Fabled", from: "2025-10-01", set: "Promo Set 3", num: "5", mat: 658430, of: "Maleficent - Monstrous Dragon" },
  { name: "Whispers in the Well", from: "2025-12-26", set: "Promo Set 3", num: "24", mat: 671747, of: "Daisy Duck - Paranormal Investigator" },
  { name: "Winterspell", from: "2026-03-28", set: "Promo Set 3", num: "34", mat: 677565, of: "Tinker Bell - Snowflake Collector" },
  { name: "Wilds Unknown", from: "2026-05-29", set: "Promo Set 3", num: "54", mat: 692582, of: "Woody - Jungle Guide" },
  { name: "Attack of the Vine!", from: "2026-08-28", set: "Promo Set 4", num: "16", mat: 705523, of: "If I Didn't Have You" },
  { name: "Hyperia City", from: "2026-12-26" }, // add its foil and playmat once they are in the catalog
];
function kitOf(e) {
  const n = String(e.name || "").toLowerCase();
  return KITS.find(k => n.includes(k.name.toLowerCase().replace("!", ""))) || KITS.findLast(k => String(e.date) >= k.from) || null;
}
const PAID_CHAMP = new Set([886104, 924487]); // North America and Europe 2026
function paidAt(e) {
  if (e.tier === "setchamp") {
    const k = kitOf(e);
    return k && k.set ? [{ at: 1, mat: k.mat, name: `${k.of} playmat` }, { at: 8, set: k.set, num: k.num }] : [];
  }
  if (categoryOf(e) !== "circuit") return [];
  if (e.tier === "worlds") return String(e.date).startsWith("2026") ? WORLDS26 : [];
  if (e.tier === "championship") return PAID_CHAMP.has(Number(e.id)) ? CHAMP26 : [];
  const s = seasonOf(e);
  return e.tier === "dlc" ? (s === 3 ? DLC3 : s === 2 ? DLC2 : []) : e.tier === "ccq" && s === 3 ? CCQ3 : [];
}
const earned = (r, e) => (r.at === 1 ? isWin(e) : r.at ? e.place > 0 && e.place <= r.at : (e.w || 0) >= (r.wins || 0));
const depth = r => r.at || (r.wins ? 500 : 1000);
const HARDEST = ["worlds", "championship", "dlc", "ccq", "setchamp"], hard = e => HARDEST.indexOf(e.tier);
/** Everything these finishes paid, like events together, the hardest to earn first: [{row: circuit|entry|sets, label, set, num, mat, name, gold, n, e}], one per prize with a count. */
export function prizesOf(events) {
  const got = new Map(), key = r => (r.mat === true ? "m" + r.name : r.mat ? "m" + r.mat : r.set ? r.set + "#" + r.num : r.name), rows = events.flatMap(e => paidAt(e).filter(r => earned(r, e)).map(r => [r, e])).sort((a, b) => hard(a[1]) - hard(b[1])); // a prize several events pay belongs to the hardest
  // The Worlds sets add copies to cards a player mostly has already: last, so a card keeps the place that earned it.
  for (const [r, e] of [...rows.filter(([r]) => !r.extra), ...rows.filter(([r]) => r.extra)]) {
    const x = got.get(key(r)), n = r.extra || 1;
    if (!x) got.set(key(r), { ...r, n, e, row: e.tier === "setchamp" ? "sets" : r.at || r.extra ? "circuit" : "entry", label: r.label || (r.at === 1 ? "Champion" : r.at ? `Top ${r.at}` : r.wins ? `${r.wins} wins` : "Entry") });
    else { x.n += n; }
  }
  return [...got.values()].filter(p => !(p.up && got.has(p.set + "#" + p.up))).sort((a, b) => hard(a.e) - hard(b.e) || depth(a) - depth(b) || newer(a.e.date, b.e.date));
}
