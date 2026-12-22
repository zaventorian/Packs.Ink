// Guards for what /live calls things (live/circuit.mjs): categories, seasons, places, titles and
// the season score, plus the two player states that were wrong before v586 (undefeated, dropped).
// Run: node scripts/test_live_circuit.mjs
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as C from "../live/circuit.mjs";
import { buildModel, undefeated } from "../live/engine.mjs";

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

if (fails) { console.error(`${fails} failure(s)`); process.exit(1); }
console.log("live circuit: all checks passed");
