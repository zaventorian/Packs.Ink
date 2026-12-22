// Championship invites, 2026-27 season: the events that hand them out, and who earned one.
//
// UNOFFICIAL. No official page lists who is qualified; the rules and the winners we can't look up
// come from Lorcana Player's season tracker (SOURCE below, read 2026-12-21). Pass-downs (an
// invite that moves on because its winner already had one) are not tracked, so the counts are
// invites EARNED, not seats.
//
// The list is explicit, not "every CCQ in the window": store events borrow the CCQ name
// ("Saturday Afternoon CCQ", 28 players; Sevilla's parallel side event, 35), and the Play Hub's
// country is the organiser's, not the venue's (DLC London reads as Belgium).
// Adding an event: [Play Hub event id, region, rule, date, short name]. When the Play Hub has no
// results for it, add the tracker's winners as a 6th entry; they show without a profile link.
import { STOPS, LCQ_IDS } from "./circuit.mjs";

export const SOURCE = "https://lorcanaplayer.com/disney-lorcana-challenge-26-27-tracker/";
export const UPDATED = "2026-12-21";
export const REGIONS = [["worlds", "Worlds"], ["na", "North America"], ["eu", "Europe"], ["asia", "Asia"],
  ["oce", "Oceania"], ["jp", "Japan"], ["cn", "China"]];
export const regionName = k => (REGIONS.find(r => r[0] === k) || [k, k])[1];

// cut = places that earn the regional invite; ties = plus everyone level on points with the last
// of them; worlds = the winner also goes to Worlds.
export const RULES = {
  me1: { cut: 32, ties: true, worlds: true },
  me2: { cut: 8 },
  asia: { cut: 16, worlds: true },
  top8: { cut: 8 },
  ccq: { cut: 1 },
  // Both finalists: the tracker lists these runners-up as "also invited".
  final2: { cut: 2 },
};
export const EVENTS = [
  [845499, "na", "ccq", "2026-08-15", "D23 CCQ"],
  [447021, "na", "ccq", "2026-08-22", "Woodzshack CCQ"],
  [null, "jp", "asia", "2026-09-06", "DLC Kobe", ["Midori (みどり)"]],
  [943174, "eu", "ccq", "2026-09-19", "Essen CCQ"],
  [943395, "eu", "ccq", "2026-09-19", "Senigallia CCQ"],
  [853992, "na", "ccq", "2026-09-19", "Brainwash Cards CCQ"],
  [951374, "eu", "ccq", "2026-09-26", "Malmö CCQ"],
  [838766, "na", "ccq", "2026-09-26", "CCS Raleigh CCQ"],
  [1007231, "eu", "final2", "2026-10-03", "Iconic Tour CCQ"],
  [1016280, "na", "ccq", "2026-10-03", "Game Grid Open CCQ"],
  [905420, "eu", "ccq", "2026-10-10", "Sevilla CCQ"],
  [770995, "na", "ccq", "2026-10-10", "Cauldron Cup CCQ"],
  [921312, "eu", "final2", "2026-10-24", "Lorca-Breizh CCQ"],
  [1222099, "na", "ccq", "2026-10-24", "Through the Decades CCQ"],
  [1233041, "asia", "asia", "2026-10-31", "DLC Bangkok"],
  [null, "jp", "ccq", "2026-10-31", "Osaka CCQ, wave 1", ["未熟者", "うさぎ"]],
  [null, "jp", "ccq", "2026-11-01", "Osaka CCQ, wave 2", ["ぴよぴよ", "じぇにー"]],
  [906360, "na", "ccq", "2026-11-07", "Leaf Peeper CCQ"],
  [946273, "na", "ccq", "2026-11-07", "Comic Con Chattanooga CCQ"],
  [1241549, "eu", "ccq", "2026-11-07", "CardCon Utrecht CCQ"],
  [1125179, "asia", "ccq", "2026-11-07", "Singapore CCQ"],
  [1254364, "eu", "me1", "2026-11-13", "DLC London, Main Event 1"],
  [1250386, "oce", "top8", "2026-11-14", "Brisbane CCQ"],
  [1254365, "eu", "me2", "2026-11-14", "DLC London, Main Event 2"],
  [1256351, "eu", "ccq", "2026-11-14", "DLC London, Infinity CCQ"],
  [980505, "na", "ccq", "2026-11-21", "Last Stand CCQ"],
  [1253902, "eu", "ccq", "2026-11-21", "Ravensburg CCQ"],
  [null, "cn", "asia", "2026-11-21", "DLC Nanjing", ["Douham"]],
  [1196920, "eu", "ccq", "2026-11-22", "Bern CCQ"],
  [1016703, "na", "ccq", "2026-11-28", "Tri County CCQ"],
  [null, "na", "ccq", "2026-11-28", "Reino de Magos CCQ, Mexico City", ["Zakmas"]],
  [1302702, "na", "ccq", "2026-12-05", "PAX Unplugged CCQ"],
  [1298039, "eu", "ccq", "2026-12-05", "Manga Barcelona CCQ"],
  [1116461, "eu", "ccq", "2026-12-05", "RNG Games Paisley CCQ", ["Luke Smythe"]],
  [1126165, "asia", "ccq", "2026-12-05", "Hong Kong CCQ"],
  [null, "cn", "ccq", "2026-12-06", "Shanghai CCQ", ["Quest.E12rØR"]],
  [980288, "na", "ccq", "2026-12-12", "Collector Store CCQ"],
  [1323660, "na", "me1", "2026-12-18", "DLC Tampa, Main Event 1"],
  [1325863, "na", "me2", "2026-12-19", "DLC Tampa, Main Event 2"],
  [1325866, "na", "ccq", "2026-12-19", "DLC Tampa, Infinity CCQ"],
  [1225619, "na", "ccq", "2026-12-19", "Desert Valley Showdown CCQ", ["Gooons"]],
  [1259658, "asia", "ccq", "2026-12-19", "Taipei CCQ", ["許皓翔"]],
];

/** p_events for the circuit_invites RPC (supabase/221). */
export const inviteQuery = () => EVENTS.filter(e => e[0]).map(e => [e[0], RULES[e[2]].cut, !!RULES[e[2]].ties]);

/**
 * circuit_invites rows -> {players, events, counts}. One entry per player (uid; a name-only
 * winner is their own entry, never matched to a profile by name), with every invite they earned.
 */
export function buildQualified(rows) {
  const got = new Map((rows || []).map(r => [Number(r.id), r]));
  const players = new Map(), events = [];
  const add = (id, handle, inv) => {
    let p = players.get(id);
    if (!p) players.set(id, p = { uid: typeof id === "number" ? id : null, handle, invites: [] });
    if (!p.handle && handle) p.handle = handle;
    p.invites.push(inv);
  };
  for (const [id, region, rule, date, name, manual] of [...EVENTS].sort((a, b) => (a[3] < b[3] ? 1 : a[3] > b[3] ? -1 : 0))) {
    const R = RULES[rule], res = got.get(id);
    const list = res ? res.rows : (manual || []).map(handle => ({ uid: null, handle, place: 1 }));
    // Only the winners are known where the cut goes deeper and the Play Hub has no results.
    events.push({ id, region, rule, date, name, players: res ? res.players : null, invites: list.length, partial: !res && R.cut > 1 });
    for (const r of list) {
      const key = r.uid == null ? "name:" + r.handle : Number(r.uid);
      const inv = { event_id: res ? id : null, name, date, place: r.place };
      if (R.worlds && r.place === 1) add(key, r.handle, { ...inv, region: "worlds" });
      add(key, r.handle, { ...inv, region });
    }
  }
  const out = [...players.values()];
  const counts = Object.fromEntries(REGIONS.map(([k]) => [k, out.filter(p => p.invites.some(i => i.region === k)).length]));
  return { v: 1, updated: UPDATED, source: SOURCE, players: out, events, counts };
}

const words = t => String(t || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").match(/[a-z0-9]{3,}/g) || [];
const COMMON = new Set(["ccq", "dlc", "tcg", "the", "usa", "disney", "lorcana", "challenge", "championship", "qualifier", "qualifiers", "season", "villainy", "2026", "2027", "wave", "cards", "games", "city", "store"]);
/**
 * The event page a DLC or CCQ on the site's calendar belongs to: its Play Hub id, or null. Rows
 * typed in by hand carry no id, so a tour stop goes by its dates and name (first main event) and
 * a qualifier by date plus a distinctive word shared with EVENTS.
 */
export function calendarEventId(ev) {
  if (!ev || (ev.kind !== "dlc" && ev.kind !== "ccq")) return null;
  if (ev.event_id) return Number(ev.event_id);
  const day = String(ev.starts_on || "").slice(0, 10), w = words(ev.title + " " + (ev.location || "")).filter(x => !COMMON.has(x));
  if (ev.kind === "dlc") {
    const s = STOPS.find(s => day >= s.from && day <= s.to && (words(s.name + " " + s.city).some(x => !COMMON.has(x) && w.includes(x)) || /world championship/i.test(ev.title) && /world/i.test(s.name)));
    return s ? Object.keys(s.ev).map(Number).find(id => !LCQ_IDS.has(id)) : null;
  }
  const near = d => Math.abs(Date.parse(d) - Date.parse(day)) <= 864e5;
  const e = EVENTS.find(e => e[0] && (e[2] === "ccq" || e[2] === "final2" || e[2] === "top8") && near(e[3]) && words(e[4]).some(x => !COMMON.has(x) && w.includes(x)));
  return e ? e[0] : null;
}
