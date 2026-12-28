// What an event IS: its category, season, place and readable title. Pure, shared by the page,
// the dev server and the tests.
//
// Why a table: the Play Hub gives an event's ORGANISER, not its venue. Fanfinity's events all say
// Belgium (London, Bologna and Worlds in Hawaii included) and Pastimes' all say Elk Grove
// Village, IL (Tampa, Indianapolis). Names have the same problem ("Saturday - Main Event 2").

/** Circuit = the events eLorcana rates. Set Championships are their own thing. The rest is "else". */
export const CIRCUIT_TIERS = new Set(["worlds", "championship", "dlc", "ccq"]);
// Last Chance Qualifiers run the day before a championship. eLorcana rates none of them, so none
// is circuit, whatever tier the name rules gave it (Europe's came out "championship", North
// America's "major"). Mirrored in supabase/219.
export const LCQ_IDS = new Set([886050, 886069, 924485, 924486]);
export const isLcq = e => LCQ_IDS.has(Number(e.id));
/** How far a Last Chance Qualifier went for someone: "win", 2, 4, 8 … (their pod's cut), 0 for a first-round loss.
    Each is eight knockout pods of up to 64, six rounds, and every pod winner is in the championship. The Play Hub
    numbers all eight winners 1 to 8 in one list, so the place says nothing and the record says it all. */
export const podCut = e => (!isLcq(e) ? 0 : !e.l && e.w >= 6 ? "win" : e.l === 1 && e.w > 0 && e.w < 6 ? 2 ** (6 - e.w) : 0);
/** The same as a finish to print: {v: "1st", of: "in pod"}; null for a first-round loss. */
export const podFinish = e => { const k = podCut(e); return k ? { v: k === "win" ? "1st" : k === 2 ? "2nd" : `Top ${k}`, of: "in pod" } : null; };
/** What a pod's knockout rounds are called; the whole field's "Top 512" is eight brackets side by side. */
export const POD_ROUNDS = ["Round 1", "Round 2", "Round 3", "Pod quarterfinals", "Pod semifinals", "Pod final"];
export const categoryOf = e => (LCQ_IDS.has(Number(e.id)) ? "else" : CIRCUIT_TIERS.has(e.tier) ? "circuit" : e.tier === "setchamp" ? "setchamp" : "else");
// Invite-only: everyone in the room had already qualified. 943122 is Brazil's championship,
// whose name reads like a DLC.
const isQualifier = e => /qualifier/i.test(String(e.name || ""));
export const isInviteOnly = e => Number(e.id) === 943122 || (/^(worlds|championship)$/.test(e.tier || "") && !isQualifier(e));
/** The short label for what kind of event it is. */
export const kindOf = e => LCQ_IDS.has(Number(e.id)) ? "LCQ" : Number(e.id) === 943122 ? "Championship"
  : e.tier === "championship" && isQualifier(e) ? "Qualifier"
  : { worlds: "Worlds", championship: "Championship", dlc: "DLC", ccq: "CCQ", setchamp: "Set Champ" }[e.tier] || "Other";
export const CATEGORY_LABEL = { circuit: "Circuit", setchamp: "Set Championships", else: "Everything else" };

// Seasons are set per event, not by date: Season 3's qualifiers began on Aug 15, 2026, before
// Season 2's championships were played (Aug 28 to Sep 19) and before Worlds (Dec 4), which
// closes Season 2. ASSUMPTION, from the publisher's 2026-27 schedule: Worlds 2026 is Season 2's.
// from/to are the window that holds every event of the season; seasonOf decides inside it.
export const SEASONS = [
  { n: 3, label: "Season 3", years: "2026–27", from: "2026-08-15", to: "2027-08-14" },
  { n: 2, label: "Season 2", years: "2025–26", from: "2025-09-01", to: "2026-12-06" },
];
export const seasonByN = n => SEASONS.find(s => s.n === Number(n)) || null;
/** The DLC season an event counts for: 1, 2 or 3. */
export function seasonOf(e) {
  const d = String(e.date || e.start || "").slice(0, 10);
  if (d < "2025-09-01") return 1;
  if (e.tier === "worlds" || e.tier === "championship" || STOP_OF_ID.get(e.id)?.s === 2) return d < "2027-01-01" ? 2 : 3;
  if (e.tier === "ccq") return d >= "2026-08-15" ? 3 : 2;
  return d >= "2026-09-06" ? 3 : 2;
}

// Tour stops. `org` = how the organiser's address reads on events of that weekend, so side
// events get the stop's place too. `ev` = id -> title. Newest first.
export const STOPS = [
  { k: "tampa-26", name: "DLC Tampa", s: 3, from: "2026-12-18", to: "2026-12-20", city: "Tampa, FL", cc: "US", org: /elk grove|pastimes/i,
    ev: { 1323660: "Main Event 1", 1325863: "Main Event 2", 1325866: "Championship Qualifier" } },
  { k: "worlds-26", name: "World Championship 2026", s: 2, from: "2026-12-04", to: "2026-12-06", city: "Ko Olina, HI", cc: "US", org: /fanfinity|nazareth/i,
    ev: { 1294131: "" } },
  { k: "london-26", name: "DLC London", s: 3, from: "2026-11-13", to: "2026-11-15", city: "London", cc: "GB", org: /fanfinity|nazareth/i,
    ev: { 1254364: "Main Event 1", 1254365: "Main Event 2", 1256351: "Championship Qualifier" } },
  { k: "bangkok-26", name: "DLC Bangkok", s: 3, from: "2026-10-31", to: "2026-11-01", city: "Bangkok", cc: "TH", ev: { 1233041: "Main Event" } },
  { k: "brazil-ch-26", name: "Brazil Championship", s: 2, from: "2026-09-19", to: "2026-09-20", city: "São Paulo", cc: "BR", ev: { 943122: "" } },
  { k: "europe-ch-26", name: "European Championship", s: 2, from: "2026-09-11", to: "2026-09-13", city: "Disneyland Paris", cc: "FR", org: /fanfinity|nazareth/i,
    ev: { 924487: "", 924485: "Last Chance Qualifier 1", 924486: "Last Chance Qualifier 2" } },
  { k: "asia-ch-26", name: "Asia Championship", s: 2, from: "2026-09-05", to: "2026-09-05", city: "Hong Kong", cc: "HK", ev: { 903021: "" } },
  { k: "na-ch-26", name: "North American Championship", s: 2, from: "2026-08-28", to: "2026-08-30", city: "Anaheim, CA", cc: "US", org: /fanfinity|nazareth/i,
    ev: { 886104: "", 886050: "Last Chance Qualifier 1", 886069: "Last Chance Qualifier 2" } },
  { k: "manila-26", name: "DLC Manila", s: 2, from: "2026-07-10", to: "2026-07-12", city: "Manila", cc: "PH", ev: { 749761: "" } },
  { k: "saopaulo2-26", name: "DLC São Paulo 2", s: 2, from: "2026-07-04", to: "2026-07-05", city: "São Paulo", cc: "BR", ev: { 711737: "" } },
  { k: "indy-26", name: "DLC Indianapolis", s: 2, from: "2026-06-19", to: "2026-06-21", city: "Indianapolis, IN", cc: "US", org: /elk grove|pastimes/i, ev: { 508677: "Main Event" } },
  { k: "dortmund-26", name: "DLC Dortmund", s: 2, from: "2026-06-05", to: "2026-06-07", city: "Dortmund", cc: "DE", org: /fanfinity|nazareth/i,
    ev: { 648791: "Main Event 1", 648792: "Main Event 2" } },
  { k: "saopaulo-26", name: "DLC São Paulo", s: 2, from: "2026-04-25", to: "2026-04-26", city: "São Paulo", cc: "BR", ev: { 512106: "" } },
  { k: "taipei-26", name: "DLC Taipei", s: 2, from: "2026-03-14", to: "2026-03-15", city: "Taipei", cc: "TW", ev: { 448653: "" } },
  { k: "ghent-26", name: "DLC Ghent", s: 2, from: "2026-03-06", to: "2026-03-08", city: "Ghent", cc: "BE", org: /fanfinity|nazareth/i,
    ev: { 427779: "Main Event 1", 427780: "Main Event 2" } },
  { k: "melbourne-26", name: "DLC Melbourne", s: 2, from: "2026-02-20", to: "2026-02-22", city: "Melbourne", cc: "AU", ev: { 402587: "" } },
  { k: "hongkong-26", name: "DLC Hong Kong", s: 2, from: "2026-01-31", to: "2026-02-01", city: "Hong Kong", cc: "HK", ev: { 343964: "" } },
  { k: "richmond-26", name: "DLC Richmond", s: 2, from: "2026-01-09", to: "2026-01-11", city: "Richmond, VA", cc: "US", org: /elk grove|pastimes/i, ev: { 329352: "Main Event" } },
  { k: "singapore-25", name: "DLC Singapore", s: 2, from: "2025-11-29", to: "2025-11-30", city: "Singapore", cc: "SG", ev: { 267998: "" } },
  { k: "milwaukee-25", name: "DLC Milwaukee", s: 2, from: "2025-10-24", to: "2025-10-26", city: "Milwaukee, WI", cc: "US", org: /elk grove|pastimes/i, ev: { 237107: "Main Event" } },
  { k: "bologna-25", name: "DLC Bologna", s: 2, from: "2025-10-03", to: "2025-10-05", city: "Bologna", cc: "IT", org: /fanfinity|nazareth/i, ev: { 208627: "" } },
];
const STOP_OF_ID = new Map(STOPS.flatMap(s => Object.keys(s.ev).map(id => [Number(id), s])));

// Qualifiers run away from the organiser's own address, read off the event's name. "" = the name
// doesn't say where, so only the country shows (better than the wrong town).
const PLACE_OF_ID = {
  188622: ["Denver, CO", "US"], 169420: ["Stockholm", "SE"], 198044: ["Prague", "CZ"], 239359: ["Tacoma, WA", "US"], 254351: ["Barcelona", "ES"],
  275747: ["Las Vegas, NV", "US"], 480491: ["Calgary, AB", "CA"], 480507: ["Calgary, AB", "CA"], 494688: ["Valencia", "ES"], 493342: ["Leipzig", "DE"],
  482832: ["Bordeaux", "FR"], 492131: ["Bordeaux", "FR"], 492133: ["Bordeaux", "FR"], 499171: ["Stockholm", "SE"], 677900: ["Angers", "FR"],
  612452: ["Birmingham", "GB"], 612922: ["Indianapolis, IN", "US"], 845499: ["Anaheim, CA", "US"], 727629: ["Dallas, TX", "US"], 711394: ["Neumünster", "DE"],
  905420: ["Sevilla", "ES"], 1250386: ["Brisbane", "AU"], 1253902: ["Ravensburg", "DE"], 1196920: ["Bern", "CH"], 1016703: ["Fenton, MI", "US"],
  1298039: ["Barcelona", "ES"], 636740: ["Oakville, ON", "CA"], 520475: ["", "US"], 1302702: ["Philadelphia, PA", "US"], 349881: ["", "GB"], 266796: ["", "DE"],
};

const dayOf = e => String(e.date || e.start || "").slice(0, 10);
/** The tour stop an event belongs to (its main events, qualifier and side events), or null. */
export function stopOf(e) {
  const byId = STOP_OF_ID.get(Number(e.id));
  if (byId) return byId;
  const d = dayOf(e), who = [typeof e.store === "string" ? e.store : e.store && e.store.name, e.store_name, e.city].filter(Boolean).join(" ");
  if (!d || !who) return null;
  return STOPS.find(s => s.org && d >= s.from && d <= s.to && s.org.test(who)) || null;
}

const regionNames = (() => { try { return new Intl.DisplayNames(["en"], { type: "region" }); } catch { return null; } })();
export const countryName = cc => { if (cc === "GB") return "UK"; if (cc === "US") return "USA"; if (cc === "HK") return "Hong Kong"; if (!cc) return ""; try { return (/^[A-Z]{2}$/.test(cc) && regionNames && regionNames.of(cc)) || cc; } catch { return cc; } };

/** Where it was really played: {city, cc, text}. The organiser's address only when it is the venue. */
export function placeOf(e) {
  const s = stopOf(e), p = PLACE_OF_ID[e.id];
  const st = e.store && typeof e.store === "object" ? e.store : e;
  const city = s ? s.city : p ? p[0] : [st.city, /^[A-Z]{2}$/.test(String(st.state || "").trim()) && st.country === "US" ? st.state : ""].filter(Boolean).join(", ");
  const cc = s ? s.cc : p ? p[1] : st.country || "";
  // "Tampa, FL" already says where; "Bangkok" gets its country; city-states don't repeat.
  const c = countryName(cc);
  return { city, cc, text: !city ? c : cc === "US" || !c || c === city ? city : `${city}, ${c}` };
}

/** A title that stands on its own: {stop, title, full}. */
export function titleOf(e) {
  const s = stopOf(e);
  const raw = String(e.name || "").trim();
  if (s) {
    const own = s.ev[e.id];
    const title = own != null ? own : cleanName(raw);
    return { stop: s, title: title || s.name, full: title ? `${s.name} · ${title}` : s.name };
  }
  const t = cleanName(raw) || raw || "Event";
  return { stop: null, title: t, full: t };
}
// "DLC - Sat 9am - Villain Challenge: Gaston - Core Constructed" -> "Villain Challenge: Gaston"
function cleanName(n) {
  const t = n.replace(/^\s*\[(mon|tue|wed|thu|fri|sat|sun)[^\]]*\]\s*/i, "").replace(/^\s*(disney lorcana (tcg )?challenge|disney lorcana tcg|disney lorcana|dlc( \w+)?)\s*[:–—-]\s*/i, "")
    .replace(/^\s*(mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?\s*(\d{1,2}([:.]\d\d)?\s*(am|pm)?)?\s*[:–—-]\s*/i, "")
    .replace(/\s*[-–—]\s*(core|infinity) constructed\s*$/i, "").replace(/\s*\(ccq\)/i, "").trim();
  return t.length >= 4 ? t : n;
}

// Swiss rounds on Day 1, for the events whose second day was for those who made it (the Play Hub runs
// it as a second Swiss phase). A player's record counts every round, so more matches than this = Day 2.
// Worlds' three Swiss phases aren't days, and events that went straight to a cut have no Day 2 here.
const DAY1 = new Map([[749761, 7], ...[1323660, 1325863, 1254364, 1254365, 711737, 508677, 648791, 648792, 512106, 427779, 427780, 329352, 237107, 208627].map(id => [id, 8])]);
export const madeDay2 = e => (e.w || 0) + (e.l || 0) + (e.d || 0) > (DAY1.get(Number(e.id)) || Infinity);

// Events that end with the Swiss: whoever is 1st topped the standings, nobody won a final, so no
// page calls them a winner. This season's DLC Main Event 2 is always one; the ids are qualifiers
// whose Play Hub phases hold no cut (checked 12/21; add new ones).
const SWISS_ONLY = new Set([395902, 482832, 492133, 722684, 945682, 1250386]);
export const isSwissOnly = e => { const s = STOP_OF_ID.get(Number(e.id)); return SWISS_ONLY.has(Number(e.id)) || (!!s && s.s >= 3 && s.ev[e.id] === "Main Event 2"); };
const hasResults = e => (e.top || []).some(t => t.place === 1);
/** Our Tournaments tab holds the same Main Event 2s under its own ids, so those go by name. */
export const isSwissOnlyTab = (name, date) => /main event 2\s*$/i.test(name || "") && String(date) >= "2026-09-06";
/** 1st place, at an event somebody could win. */
export const isWin = e => e.place === 1 && !isSwissOnly(e);
/** The season board as SQL counts it (every 1st is a win), minus the 1sts of events nobody won. */
export function boardWins(d) {
  const off = new Map();
  for (const e of d.events) if (isSwissOnly(e)) for (const t of e.top) if (t.place === 1) off.set(t.uid, (off.get(t.uid) || 0) + 1);
  const leaders = d.leaders.map(r => (off.has(r.uid) ? { ...r, wins: r.wins - off.get(r.uid) } : r))
    .sort((a, b) => b.score - a.score || b.wins - a.wins || b.top8 - a.top8 || a.uid - b.uid);
  return { ...d, leaders };
}
/** The board, best score first. Players on one score share its place (their rating orders them). */
export function ranked(leaders) {
  let at = 0;
  return [...leaders].sort((a, b) => b.score - a.score || (b.elo ?? 0) - (a.elo ?? 0) || a.uid - b.uid).map((r, i, l) => ({ ...r, rank: (at = i && l[i - 1].score === r.score ? at : i + 1) }));
}
/** /live-api/board's short rows (supabase/225) as the leaders /standings gives. */
export const boardRows = d => d.rows.map(([uid, handle, score, events, w, l, dr, place, ev, elo]) => ({ uid, handle, score, events, w, l, d: dr, elo, best: place ? { place, event_id: ev, players: d.fields[ev] } : null }));
export const winnerOf = e => (isSwissOnly(e) ? null : (e.top || []).find(t => t.place === 1) || null);
/** Big enough to lead a page: a tour stop, or 64 players. Store events never are. */
export const isBig = e => e.players >= 64 || !!stopOf(e);
/** "Barcelona, Spain" says more in a list of qualifiers than "32 Manga ... Challenge Championship Qualifier". */
export function ccqName(e) {
  const s = stopOf(e), p = placeOf(e);
  if (s) return s.name;
  if (p.city) return p.text;
  const left = cleanName(String(e.name || "")).replace(/disney lorcana( tcg)?|20\d\d\s*-\s*20\d\d|season of villainy|(challen\w+ )?championship qualifiers?|\(CCQ\)|^\s*CCQ\b|\bCCQ\s*$|\$\d+|\b\d{1,2}\s*[ap]m\b/gi, " ")
    .replace(/\s+/g, " ").replace(/^[\s:–—-]+|[\s:–—-]+$/g, "");
  return left.length >= 4 && !/^(mon|tue|wed|thu|fri|sat|sun)\b/i.test(left) ? left : p.text || "CCQ";
}
/** The same, saying it is a CCQ wherever nothing around it does: {name: "Barcelona CCQ", town: "Barcelona, Spain"}. */
export function ccqTitle(e) {
  const n = ccqName(e), p = placeOf(e), byTown = !stopOf(e) && n === p.text;
  const own = byTown ? n.split(",")[0] : n;
  return { name: /\bccq\b|qualifier/i.test(own) ? own : `${own} CCQ`, town: byTown ? (n.includes(",") ? n : "") : p.text === n ? "" : p.text };
}
/** A calendar row for some other league's championship (Legendz League): on the calendar, not a CCQ. Same words as NOT_OFFICIAL in scan_ccq_candidates.py. */
export const otherLeague = x => /german championship|national championship|league championship|legendz/i.test(String(x.title || ""));
/**
 * A calendar row still to come: {name, town, venue}. The name always says what it is ("Berlin CCQ",
 * "DLC Milwaukee"); listings bury it ("Disney Lorcana TCG - CCQ - Berlin"). A qualifier for
 * something else (a national league) keeps its own words.
 */
export function aheadOf(x) {
  const loc = String(x.location || "").split("·").map(t => t.trim()).filter(Boolean), raw = String(x.title || "").trim();
  const bits = (loc.pop() || "").split(",").map(t => t.trim()).filter(Boolean), cc = x.country || "";
  if (bits.length > 1 && bits[bits.length - 1] === cc) { bits.pop(); if (cc !== "US") bits.splice(1, 9, countryName(cc)); }
  const town = bits.join(", "), spot = loc.join(" · ");
  if (x.kind !== "ccq") return { name: raw, town, venue: spot };
  const left = raw.replace(/disney lorcana( tcg)?|season of villainy|challenge championship qualifiers?|\bCCQ\b|[-–—]\s*core( constructed)?\s*$/gi, " ")
    .replace(/\s+/g, " ").replace(/([-–—:|]\s*)+(?=[-–—:|])/g, "").replace(/^[\s:|–—-]+|[\s:|–—-]+$/g, "");
  const own = left || String(x.subtitle || "").replace(/^challenge championship qualifier$/i, "") || spot || bits[0] || "";
  return { name: /qualifier/i.test(own) ? own : `${own} CCQ`.trim(), town, venue: spot === own ? "" : spot };
}
/**
 * The newest DLC, championship or Worlds with results, its main events together:
 * {name, from, to, where, mains}. Null while there is none.
 */
export function lastMajor(events) {
  const big = (events || []).filter(e => e.tier !== "ccq" && categoryOf(e) === "circuit" && hasResults(e)).sort((a, b) => (dayOf(a) < dayOf(b) ? 1 : dayOf(a) > dayOf(b) ? -1 : b.players - a.players));
  if (!big.length) return null;
  const s = stopOf(big[0]), mains = (s ? big.filter(e => stopOf(e) === s) : big.slice(0, 1)).sort((a, b) => a.id - b.id);
  return { name: s ? s.name : titleOf(big[0]).full, from: s ? s.from : dayOf(big[0]), to: s ? s.to : dayOf(big[0]), where: placeOf(big[0]).text, mains };
}
/** A stop that has begun and has no results yet: they are published on the Monday and Friday after. */
export const awaited = (events, day) => STOPS.find(s => s.from <= day && s.to >= new Date(Date.parse(day) - 7 * 864e5).toISOString().slice(0, 10)
  && !(events || []).some(e => e.tier !== "ccq" && stopOf(e) === s && hasResults(e))) || null;
export const recentCcqs = events => (events || []).filter(e => e.tier === "ccq" && hasResults(e)).sort((a, b) => (dayOf(a) < dayOf(b) ? 1 : dayOf(a) > dayOf(b) ? -1 : b.players - a.players));
export const seasonNow = day => (SEASONS.find(s => day >= s.from && day <= s.to) || SEASONS[0]).n;
/** The first weeks of a season still lead with the last one's championships and Worlds. */
export const needsLastSeason = (n, events) => { const p = seasonByN(n - 1), m = lastMajor(events); return !!p && (!m || m.from <= p.to); };

/** Test events organisers left on the Play Hub ("largeTest", "Unstructured Test"). */
export const isTestEvent = e => /(^|[^a-z])test([^a-z]|$)|largeTest|^test[A-Z]/.test(String(e.name || "")) || /totally legit card shack/i.test(String(e.store || e.store_name || ""));

/**
 * Finish score, for picking someone's best finish: how many times a finish cut the field in half, log2(players / place).
 * 1st of 128 = 7.0, 7th of 2,000 = 8.2, 1st of 2,000 = 11.0. It compares finishes across field
 * sizes, which a Top 8 count cannot. Counts double where the whole field had to qualify (Worlds
 * and the championships): 1st of 38 there is not a small-event win. Null without a place.
 */
export const finishScore = e => (e.place > 0 && e.players > 0 ? Math.max(0, Math.log2(Math.max(e.players, e.place) / e.place)) * (isInviteOnly(e) ? 2 : 1) : null);
/**
 * Season Elo, what the standings rank by: everyone starts the season at 1500 and each match moves
 * both players, 32 points at stake. A draw is half a win; intentional draws, double losses and byes
 * don't count. `matches`: [{a, b, res}] in the order played. Map of uid -> rating, one decimal.
 * The same rule in SQL: rph_season_elo (supabase/225).
 */
export function seasonElo(matches) {
  const r = new Map(), S = { a: 1, b: 0, d: 0.5 };
  for (const m of matches) {
    const ra = r.get(m.a) ?? 1500, rb = r.get(m.b) ?? 1500;
    const x = S[m.res] == null ? 0 : 32 * (S[m.res] - 1 / (1 + 10 ** ((rb - ra) / 400)));
    r.set(m.a, ra + x); r.set(m.b, rb - x);
  }
  return new Map([...r].map(([k, v]) => [k, Math.round(v * 10) / 10]));
}
export const played = e => (e.w || 0) + (e.l || 0) + (e.d || 0) > 0;

/**
 * The season's stops in order, from the site's calendar ([{title, starts_on, ends_on, location,
 * country}]) joined to results. Every stop: {name, from, to, where, cc, events: [...], state}.
 */
export function seasonStops(n, calendar, events, today) {
  const out = new Map();
  for (const c of calendar || []) {
    const from = c.starts_on, to = c.ends_on || c.starts_on;
    if (/world championship|(american|european|asia|brazil).*championship/i.test(c.title) ? n !== (from < "2027-01-01" ? 2 : 3) : seasonOf({ date: from, tier: "dlc" }) !== n) continue;
    const loc = String(c.location || "").split("·").pop().trim();
    out.set(from + "|" + c.title.toLowerCase().replace(/\s+20\d\d$/, ""), { name: c.title.replace(/\s+20\d\d$/, ""), from, to, where: loc, cc: c.country || "", events: [] });
  }
  const list = [...out.values()];
  for (const s of STOPS) {
    if (s.s !== n) continue;
    const hit = list.find(x => x.name.replace(/north american/i, "north american").toLowerCase() === s.name.replace(/\s+20\d\d$/, "").toLowerCase());
    const place = placeOf({ id: Number(Object.keys(s.ev)[0]) }).text;
    if (hit) { hit.from = s.from < hit.from ? s.from : hit.from; hit.k = s.k; hit.where = place || hit.where; hit.cc = s.cc || hit.cc; }
    else list.push({ k: s.k, name: s.name, from: s.from, to: s.to, where: place, cc: s.cc, events: [] });
  }
  for (const e of events || []) {
    const s = stopOf(e);
    const hit = s && list.find(x => x.k === s.k);
    if (hit) hit.events.push(e);
  }
  for (const x of list) {
    x.events.sort((a, b) => b.players - a.players || a.id - b.id);
    x.state = x.to < today ? "done" : x.from <= today ? "now" : "next";
  }
  return list.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : a.name < b.name ? -1 : 1));
}
