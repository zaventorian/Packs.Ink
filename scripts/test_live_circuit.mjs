// Guards for what /live calls things (live/circuit.mjs): categories, seasons, places, titles and
// the season score, plus the two player states that were wrong before v586 (undefeated, dropped).
// Run: node scripts/test_live_circuit.mjs
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as C from "../live/circuit.mjs";
import { buildModel, undefeated } from "../live/engine.mjs";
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

// Score: how many times a finish halved the field, best five, invite-only events double.
const f = (place, players, x = {}) => C.finishScore({ id: 1, tier: "dlc", name: "x", place, players, ...x });
eq([f(1, 128), f(8, 8), f(null, 100), f(1, 128, { tier: "worlds" })], [7, 0, null, 14], "finish scores");
eq(f(7, 2000) > f(1, 128), true, "7th of 2,000 beats 1st of 128");
eq(C.seasonScore(Array.from({ length: 7 }, () => ({ id: 1, tier: "dlc", name: "x", place: 1, players: 16 }))), 20, "only the best five count");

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

if (fails) { console.error(`${fails} failure(s)`); process.exit(1); }
console.log("live circuit: all checks passed");
