// Guards for what /live calls things (live/circuit.mjs): categories, seasons, places, titles and
// the season score, plus the two player states that were wrong before v586 (undefeated, dropped).
// Run: node scripts/test_live_circuit.mjs
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as C from "../live/circuit.mjs";
import { bracket, buildModel, pods, undefeated, ARCHETYPES } from "../live/engine.mjs";
import { CORE_SETS, setOn } from "../live/meta.mjs";
import { calendarEventId } from "../live/qualify.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
let fails = 0;
const eq = (a, b, msg) => { if (JSON.stringify(a) !== JSON.stringify(b)) { fails++; console.error(`FAIL ${msg}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`); } };

// Circuit is what eLorcana rates; Set Championships are their own; the rest stays out of the way.
for (const [e, want] of [[{ id: 1, tier: "dlc" }, "circuit"], [{ id: 1, tier: "ccq" }, "circuit"], [{ id: 1, tier: "worlds" }, "circuit"], [{ id: 1, tier: "setchamp" }, "setchamp"],
  [{ id: 1, tier: "major" }, "else"], [{ id: 886050, tier: "championship" }, "else"], [{ id: 924485, tier: "major" }, "else"]]) eq(C.categoryOf(e), want, `category of ${JSON.stringify(e)}`);

// Seasons are the DLC seasons. Season 3's qualifiers start before Season 2's championships end.
for (const [e, want] of [[{ id: 1, tier: "ccq", date: "2026-08-20" }, 3], [{ id: 1, tier: "championship", date: "2026-09-05" }, 2], [{ id: 1, tier: "worlds", date: "2026-12-04" }, 2],
  [{ id: 1323660, tier: "dlc", date: "2026-12-18" }, 3], [{ id: 1, tier: "dlc", date: "2025-10-25" }, 2]]) eq(C.seasonOf(e), want, `season of ${JSON.stringify(e)}`);

// The organiser is in Illinois; the event was in Tampa.
const tampa = { id: 1323660, name: "Friday - Main Event 1", tier: "dlc", date: "2026-12-18", city: "Elk Grove Village", state: "IL", country: "US" };
eq(C.placeOf(tampa).text, "Tampa, FL", "Tampa's place"); eq(C.titleOf(tampa).full, "DLC Tampa · Main Event 1", "Tampa's title");

// Best finish: how many times it halved the field, invite-only events double.
const f = (place, players, x = {}) => C.finishScore({ id: 1, tier: "dlc", name: "x", place, players, ...x });
eq([f(1, 128), f(8, 8), f(null, 100), f(1, 128, { tier: "worlds" })], [7, 0, null, 14], "finish scores");
eq(f(7, 2000) > f(1, 128), true, "7th of 2,000 beats 1st of 128");
// Season Elo: 1500 to start, 32 points a match, nothing for an intentional draw or a double loss.
{
  const g = (...ms) => Object.fromEntries(C.seasonElo(ms.map(([a, b, res]) => ({ a, b, res }))));
  eq(g([1, 2, "a"]), { 1: 1516, 2: 1484 }, "season elo: even match");
  eq(g([1, 2, "d"], [3, 4, "i"], [5, 6, "x"]), { 1: 1500, 2: 1500, 3: 1500, 4: 1500, 5: 1500, 6: 1500 }, "season elo: draws between equals, IDs and double losses move nobody");
  const up = g([1, 2, "a"], [3, 1, "a"], [3, 4, "a"]);
  eq(g([1, 2, "a"], [3, 1, "a"])[3] > 1516, true, "season elo: beating someone on the way up is worth more");
  eq(Math.round(Object.values(up).reduce((x, y) => x + y, 0)), 6000, "season elo: points won are points lost");
}

// Undefeated = no losses AND there for every finished round; leaving after your last round is not a drop.
{
  const data = JSON.parse(readFileSync(root + "live/test/fixtures/ccq_1325866.json", "utf8"));
  const a = buildModel(data), rounds = a.swissRounds.length;
  eq(undefeated(a).every(s => s.played >= rounds), true, "undefeated played every Swiss round");
  const last = a.swissRounds[rounds - 1].g, st = a.standings, finisher = st[0].uid;
  const early = [...a.players.values()].find(p => p.hist.length && !p.hist.some(h => h.g === last)).uid;
  for (const r of data.regs) if (r[0] === finisher || r[0] === early) r[2] = "DROPPED";
  const b = buildModel(data);
  eq([b.players.get(finisher).dropped, b.players.get(early).dropped], [false, true], "dropped flags");
  const fake = { ...b, players: new Map([[1, {}], [2, {}]]) };
  eq(undefeated(fake, [{ uid: 1, l: 0, played: rounds }, { uid: 2, l: 0, played: 1 }]).map(s => s.uid), [1], "0-0-1 and gone is not undefeated");
}

// What leads /live and the homepage panel.
{
  const ev = (id, tier, date, x = {}) => ({ id, tier, date, name: "x", players: 100, country: "US", top: [{ uid: 1, handle: "a", place: 1 }], ...x });
  const me1 = ev(1323660, "dlc", "2026-12-18"), me2 = ev(1325863, "dlc", "2026-12-20", { players: 400 }), q = ev(1325866, "ccq", "2026-12-19"), worlds = ev(1294131, "worlds", "2026-12-04"), london = ev(1254364, "dlc", "2026-11-13");
  const m = C.lastMajor([q, me2, me1, worlds, london]);
  eq([m.name, m.where, m.mains.map(e => e.id)], ["DLC Tampa", "Tampa, FL", [1323660, 1325863]], "last major = both main events, no CCQ");
  eq(C.lastMajor([worlds, london, q]).name, "World Championship 2026", "Worlds counts as a major");
  eq([C.lastMajor([q]), C.lastMajor([])], [null, null], "no major yet");
  eq([C.awaited([worlds], "2026-12-20")?.name, C.awaited([worlds, me1], "2026-12-20"), C.awaited([worlds], "2027-01-10")], ["DLC Tampa", null, null], "a stop awaits its results for a week");
  eq([C.needsLastSeason(3, [london]), C.needsLastSeason(3, [me1]), C.needsLastSeason(2, [])], [true, false, false], "the last season is read while it can still hold the newest major");
  const top = [{ place: 1, handle: "A" }];
  eq([1325863, 1254365, 427780, 1323660].map(id => !!C.winnerOf(ev(id, "dlc", "2026-12-19", { top }))), [false, false, true, true], "no winner where the Swiss decides it");
  eq(C.lastMajor([ev(1325863, "dlc", "2026-12-19", { top })]).mains.length, 1, "a Swiss-only main event is still a result");
  // Nobody won those, so their 1sts aren't wins either: not on the season board, not on a profile.
  const lead = (uid, wins, top8 = 1) => ({ uid, score: 12.6, wins, top8 }), board = C.boardWins({ season: 3, leaders: [lead(1, 1), lead(2, 1), lead(3, 2), lead(4, 0, 2)],
    events: [ev(1325863, "dlc", "2026-12-19", { top: [{ uid: 1, place: 1 }, { uid: 2, place: 2 }] }), ev(1323660, "dlc", "2026-12-18", { top: [{ uid: 2, place: 1 }] }), ev(1250386, "ccq", "2026-11-13", { top: [{ uid: 3, place: 1 }] })] });
  eq(board.leaders.map(r => [r.uid, r.wins]), [[2, 1], [3, 1], [4, 0], [1, 0]], "season board: wins without a final don't count, ties re-ranked");
  eq([1325863, 1254365, 1250386, 427780, 1323660].map(id => C.isWin({ id, place: 1 })), [false, false, false, true, true], "isWin");
  eq([["DLC London 2026 - Main Event 2", "2026-11-14"], ["DLC Tampa 2026 - Main Event 1", "2026-12-18"], ["DLC Ghent - Main Event 2", "2026-03-07"]].map(a => C.isSwissOnlyTab(...a)), [true, false, false], "the Tournaments tab's own Main Event 2s");
  const name = (n, x = {}) => C.ccqName(ev(1, "ccq", "2026-10-01", { name: n, ...x }));
  eq([name("Sat - 1pm - Challenege Championship Qualifier"), name("Once Upon a CCQ at Last Stand"), name("The Collector Store - $5000 Challenge Championship Qualifier"), name("x", { city: "Utrecht", country: "NL" }), C.ccqName(q)],
    ["USA", "Once Upon a CCQ at Last Stand", "The Collector Store", "Utrecht, Netherlands", "DLC Tampa"], "short CCQ names");
}

// A calendar row finds its event page: by its own id, else by date and place; never a last chance qualifier.
{
  const id = (kind, title, starts_on, x) => calendarEventId({ kind, title, starts_on, ...x });
  eq(id("dlc", "DLC Tampa", "2026-12-18"), 1323660, "calendar: DLC Tampa");
  eq(id("dlc", "World Championship 2026", "2026-12-04"), 1294131, "calendar: Worlds, not its LCQ");
  eq(id("ccq", "Anything", "2027-01-09", { event_id: "42" }), 42, "calendar: the row's own id wins");
  eq(id("dlc", "DLC Kobe", "2026-09-06"), null, "calendar: no Play Hub event, no link");
  eq(id("dlc", "DLC Tampa", "2027-12-18"), null, "calendar: same place, another year");
  eq(id("set", "DLC Tampa", "2026-12-18"), null, "calendar: a set release is not an event");
}

// The set the meta pages are about. The feed moves to a new set by itself, so the page's list has to
// know it, on the same day the deck names and the site's release dates use.
{
  const site = readFileSync(root + "Index.html", "utf8"), block = site.slice(site.indexOf("const SET_RELEASE_DATES = {"));
  const dates = new Map([...block.slice(0, block.indexOf("\n};")).matchAll(/^\s*"([^"]+)":\s*\{lgs:"([\d-]+)"/gm)].map(x => [x[1], x[2]]));
  const last = CORE_SETS[CORE_SETS.length - 1];
  eq(CORE_SETS.find(s => s.n === 14).since, ARCHETYPES.since, "Hyperia City starts where its deck names do");
  eq(setOn(ARCHETYPES.since).until, ARCHETYPES.until, "and ends where they end");
  eq([...dates].filter(([, d]) => d > last.since).map(x => x[0]), [], "a dated set is missing from CORE_SETS (live/meta.mjs)");
  for (const s of CORE_SETS.slice(1)) if (dates.has(s.name)) eq(s.since, dates.get(s.name), `${s.name} starts on its store date`);
  eq([setOn("2026-10-24").n, setOn("2027-02-04").n, setOn("2027-02-05").n], [14, 14, 15], "set on a day");
}
{
  const t = (id, name, o = {}) => { const a = C.ccqTitle({ id, name, tier: "ccq", ...o }); return [a.name, a.town]; };
  eq(t(1298039, "32 Manga Barcelona Challenge Championship Qualifier"), ["Barcelona CCQ", "Barcelona, Spain"], "ccq by town");
  eq(t(980288, "The Collector Store - $5000 Challenge Championship Qualifier", { country: "US" }), ["The Collector Store CCQ", "USA"], "ccq by name");
  eq(t(1225619, "Desert Valley Showdown CCQ 2 Day Event", { country: "US" })[0], "Desert Valley Showdown CCQ 2 Day Event", "ccq said once");
}
// "Coming up" names the event, not only its town. Real listings.
{
  const n = (title, location, country, subtitle) => { const a = C.aheadOf({ kind: "ccq", title, location, country, subtitle }); return [a.name, a.town, a.venue]; };
  eq(n("Disney Lorcana TCG - CCQ - Berlin", "Gemeinde Frankfurter Allee, Frankfurter Allee 94 · Berlin, BE, DE", "DE"), ["Berlin CCQ", "Berlin, Germany", "Gemeinde Frankfurter Allee, Frankfurter Allee 94"], "ahead: town in the title");
  eq(n("Coliseum Card Company CCQ", "Coliseum Card Company · Metairie, LA, US", "US"), ["Coliseum Card Company CCQ", "Metairie, LA", ""], "ahead: a shop isn't said twice");
  eq(n("CCQ Wakefield", "The Shed, Wakefield Exchange · Wakefield, England, GB", "GB"), ["Wakefield CCQ", "Wakefield, UK", "The Shed, Wakefield Exchange"], "ahead: CCQ first");
  eq(n("Tokyo CCQ", "Trade Center · Tokyo, Japan", "JP"), ["Tokyo CCQ", "Tokyo, Japan", "Trade Center"], "ahead: country already spelled");
  eq(n("Disney Lorcana: Season of Villainy - Challenge Championship Qualifier CCQ - Core", "DuBischDra - Board Game Café · ZH, CH", "CH", "DuBischDra - Board Game Café"), ["DuBischDra - Board Game Café CCQ", "ZH, Switzerland", ""], "ahead: nothing left, the shop");
  eq(n("Glimmer Showdown - Season of Villainy - CCQ", "Bruis, Markt 6 · Bladel, NB, NL", "NL")[0], "Glimmer Showdown CCQ", "ahead: own name");
  eq(n("InkFest | 1st Edition - CCQ", "Lodelinsart (Charleroi), Région wallonne, BE", "BE"), ["InkFest | 1st Edition CCQ", "Lodelinsart (Charleroi), Belgium", ""], "ahead: no venue");
  eq(n("Legendz League Championship Qualifier", "Spielewelt Amberg · Amberg, BY, DE", "DE")[0], "Legendz League Championship Qualifier", "ahead: another league's qualifier is not a CCQ");
  eq(["Legendz League Championship Qualifier", "Coliseum Card Company CCQ", "Disney Lorcana TCG - Challenge Championship Qualifier"].map(title => C.otherLeague({ title })), [true, false, false], "ahead: another league's qualifier stays off the CCQ list");
  const d = C.aheadOf({ kind: "dlc", title: "DLC Milwaukee", location: "Milwaukee, WI", country: "US" });
  eq([d.name, d.town, d.venue], ["DLC Milwaukee", "Milwaukee, WI", ""], "ahead: a DLC");
}
// Everyone's place: one score, one place; the short board rows say what the 300 say.
{
  const L = [{ uid: 1, score: 5, elo: 1500 }, { uid: 2, score: 9, elo: 1400 }, { uid: 3, score: 5, elo: 1600 }, { uid: 4, score: 1, elo: null }];
  eq(C.ranked(L).map(r => [r.uid, r.rank]), [[2, 1], [3, 2], [1, 2], [4, 4]], "ties share a place");
  eq(C.boardRows({ fields: { 7: 128 }, rows: [[9, "a", 7, 1, 8, 0, 1, 1, 7, 1700], [8, "b", 0, 1, 0, 3, 0, null, null, null]] }),
    [{ uid: 9, handle: "a", score: 7, events: 1, w: 8, l: 0, d: 1, elo: 1700, best: { place: 1, event_id: 7, players: 128 } }, { uid: 8, handle: "b", score: 0, events: 1, w: 0, l: 3, d: 0, elo: null, best: null }], "board rows");
}

// A Last Chance Qualifier is eight pods: a finish is how far someone went in theirs, and the rounds are the pod's.
{
  const f = (w, l) => C.podFinish({ id: 886050, w, l, place: 2 });
  eq([f(6, 0), f(5, 1), f(4, 1), f(3, 1)].map(x => `${x.v} ${x.of}`), ["1st in pod", "2nd in pod", "Top 4 in pod", "Top 8 in pod"], "LCQ finishes");
  eq([f(0, 1), C.podFinish({ id: 7, w: 6, l: 0, place: 1 })], [null, null], "none for a first-round loss or another event");
  const model = id => ({ event: { id, phases: [{ type: "cut", rounds_planned: 6 }] }, cutRounds: [256, 128, 64, 32, 16, 8].map((n, i) => ({ g: i + 1, n: i + 1, status: "COMPLETE", matches: Array.from({ length: n }, (_, k) => [k, k * 2 + 1, "a", null, k * 2 + 2, "b", null, "a", 2, 0]) })) });
  eq(bracket(model(886050)).map(r => r.label), C.POD_ROUNDS, "LCQ rounds are the pod's");
  eq(bracket(model(7)).map(r => r.label)[0], "Top 512", "another event's are the whole field's");
  // Two pods of four at tables that say nothing about who shares one, and a player nobody was seated with.
  const row = (t, a, b, res) => [t, a, "p" + a, null, b, b && "p" + b, null, res, res === "n" ? 0 : 2, 0];
  const R = [[row(1, 1, 5, "a"), row(2, 2, 6, "b"), row(3, 3, 7, "a"), row(4, 8, 4, "b"), row(null, 9, null, "n")], [row(1, 1, 4, "b"), row(2, 3, 6, "a")]];
  const ev = id => ({ id, lifecycle: "EVENT_FINISHED", phases: [{ order: 1, type: "cut", rounds_planned: 2, rounds: R.map((_, i) => ({ id: i + 1, number: i + 1, status: "COMPLETE" })) }] });
  const lcq = buildModel({ event: ev(886050), regs: [], decks: {}, rounds: Object.fromEntries(R.map((ms, i) => [i + 1, { matches: ms, total: ms.length, reported: ms.length }])) });
  eq(pods(lcq).map(p => [p.winner, p.loser, [...p.uids].sort()]), [[4, 1, [1, 4, 5, 8]], [3, 6, [2, 3, 6, 7]]], "pods follow the matches, not the tables");
  eq(pods(lcq)[0].rounds.map(r => r.matches.map(m => [m.a, m.b])), [[[1, 5], [8, 4]], [[1, 4]]], "a pod's rounds are in bracket order");
  eq([lcq.finalOpen, lcq.cutMissing, [...lcq.players.values()].some(p => p.noShow)], [false, false, false], "no missing final, and losing round 1 isn't a no-show");
  eq(pods({ event: { id: 7 } }), [], "no pods anywhere else");
}

if (fails) { console.error(`${fails} failure(s)`); process.exit(1); }
console.log("live circuit: all checks passed");
