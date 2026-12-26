// What a player's finishes amount to: their awards, and the prize cards those places paid.
// Pure, from the event list /live-api/player/<uid> returns (newest first).
import { categoryOf, seasonOf, titleOf, isWin, finishScore, isInviteOnly, kindOf } from "./circuit.mjs";

const CUTS = { circuit: [2, 4, 8, 16, 32, 64], ccq: [2, 4, 8, 16], setchamp: [2, 4, 8] };
/** Which cut a finish made: "win", 2, 4 … or 0. A cut counts only when most of the field missed it. */
export function cutOf(e) {
  const c = categoryOf(e);
  if (!(e.place > 0) || !(e.players >= 8) || (c !== "circuit" && c !== "setchamp")) return 0;
  if (isWin(e)) return "win";
  return CUTS[c === "setchamp" ? c : e.tier === "ccq" ? "ccq" : "circuit"].find(n => e.place <= n && n * 2 <= e.players) || 0;
}
const labelOf = (e, cut) => (cut === "win" ? "Champion" : cut === 2 && e.place === 2 ? "Runner-up" : cut === 2 ? "1st place" : cut ? `Top ${cut}` : "Competitor");
// How far through the field it went (invite-only rooms count double), a circuit title above any
// cut. At a store the place itself leads: a win there beats any number of Top 4s.
const AT_STORE = { win: 3, 2: 2, 4: 1.2, 8: 0.5 };
const worth = (e, cut) => (categoryOf(e) === "circuit" ? finishScore(e) + (cut === "win" ? 3 : 0) + (e.tier === "worlds" ? 3.5 : 0) : finishScore(e) * 0.3 + AT_STORE[cut]);

/**
 * Best first: [{label, cut, tone: gold|silver|bronze|plain, where, kind, n, e, all}]. Circuit finishes
 * stand alone; Set Championships of the same finish are one award with a count (locals: a regular
 * would fill the shelf with them). Playing in an invite-only event is an award by itself.
 */
export function awardsOf(events) {
  const out = [], sets = new Map();
  for (const e of events) {
    const cut = cutOf(e), circuit = categoryOf(e) === "circuit";
    if (!cut && !(circuit && isInviteOnly(e) && (e.w || 0) + (e.l || 0) + (e.d || 0))) continue;
    const a = { label: labelOf(e, cut), cut, tone: cut === "win" || e.place === 1 ? "gold" : cut === 2 ? "silver" : cut && cut <= 8 ? "bronze" : "plain", where: titleOf(e).full, kind: kindOf(e), n: 1, e, all: [e], worth: worth(e, cut) };
    if (circuit) { out.push(a); continue; }
    const g = sets.get(a.label);
    if (g) { g.n++; g.all.push(e); if (worth(e, cut) > worth(g.e, cut)) g.e = e; } else { sets.set(a.label, a); out.push(a); }
  }
  for (const g of sets.values()) { g.where = g.n > 1 ? "Set Championships" : "Set Championship"; g.worth = worth(g.e, g.cut) + Math.min(g.n, 4) * 0.2; }
  return out.sort((a, b) => b.worth - a.worth || (a.e.date < b.e.date ? 1 : -1));
}

// ---------- prize cards ----------
// Only what is confirmed: the publisher's prize pages and kits, or the placement printed on graded
// slabs. A ladder with a gap (2025-26 Top 16, Worlds, golden serials) has no line for it, and the
// next prize down shows instead. {at: the place it is for, set, num} is a catalog card;
// {at, mat: TCG Player product, name} a playmat.
const DLC2 = [{ at: 32, set: "Lorcana Challenge Promo (C2)", num: "2" }, { at: 64, set: "Lorcana Challenge Promo (C2)", num: "4" }];
const DLC3 = [{ at: 32, set: "Lorcana Challenge Promo (C3)", num: "17" }, { at: 64, set: "Lorcana Challenge Promo (C3)", num: "16" }];
const CHAMP26 = [{ at: 16, set: "Lorcana Challenge Promo (C2)", num: "14" }, { at: 32, set: "Lorcana Challenge Promo (C2)", num: "13" }, { at: 64, set: "Lorcana Challenge Promo (C2)", num: "12" }];
const CCQ3 = [{ at: 8, mat: 711521, name: "Mother Knows Best playmat" }, { at: 32, set: "Lorcana Challenge Promo (C3)", num: "13" }];
// Set Championships: a foil for the Top 8, a playmat for the champion. `from` = the first day of
// that set's window; stores run them late, so a window lasts until the next one opens.
const KITS = [
  { from: "2025-07-01", set: "Promo Set 2", num: "33", mat: 680933, name: "Jafar - High Sultan of Lorcana playmat" },
  { from: "2025-10-01", set: "Promo Set 3", num: "5", mat: 658430, name: "Maleficent - Monstrous Dragon playmat" },
  { from: "2025-12-26", set: "Promo Set 3", num: "24", mat: 671747, name: "Daisy Duck - Paranormal Investigator playmat" },
  { from: "2026-03-28", set: "Promo Set 3", num: "34", mat: 677565, name: "Tinker Bell - Snowflake Collector playmat" },
  { from: "2026-05-29", set: "Promo Set 3", num: "54", mat: 692582, name: "Woody - Jungle Guide playmat" },
  { from: "2026-08-28", set: "Promo Set 4", num: "16", mat: 705523, name: "If I Didn't Have You playmat" },
  { from: "2026-12-26" }, // Hyperia City: add its foil and playmat once they are in the catalog
];
const NA_EU = new Set([886104, 924487]); // Asia's and Brazil's ladders were never published
function ladderOf(e) {
  if (e.tier === "setchamp") {
    const k = [...KITS].reverse().find(x => String(e.date) >= x.from);
    return k && k.set ? { all: true, rows: [{ at: 1, mat: k.mat, name: k.name }, { at: 8, set: k.set, num: k.num }] } : null;
  }
  if (categoryOf(e) !== "circuit") return null;
  if (NA_EU.has(Number(e.id))) return { rows: CHAMP26 };
  const s = seasonOf(e);
  return e.tier === "dlc" ? { rows: s === 3 ? DLC3 : s === 2 ? DLC2 : [] } : e.tier === "ccq" && s === 3 ? { rows: CCQ3 } : null;
}
/** Prize cards for these finishes, best award first: [{at, set, num, mat, name, n, e}], one per prize. */
export function prizesOf(events) {
  const got = new Map();
  for (const a of awardsOf(events)) for (const e of a.all) {
    const l = ladderOf(e);
    if (!l || !(e.place > 0)) continue;
    const won = l.rows.filter(r => e.place <= r.at && (r.at !== 1 || isWin(e)));
    for (const r of l.all ? won : won.slice(0, 1)) {
      const k = r.mat ? "m" + r.mat : r.set + r.num, x = got.get(k);
      if (x) x.n++; else got.set(k, { ...r, n: 1, e });
    }
  }
  return [...got.values()];
}
