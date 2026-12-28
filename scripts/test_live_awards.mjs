// Guards for awards and golden cards (live/awards.mjs). Run: node scripts/test_live_awards.mjs
import { circuitAwards, setAwards, setSeasons, feats, eventWall, badgeText, goldenTop, goldenCards, cutOf } from "../live/awards.mjs";
import { STOPS } from "../live/circuit.mjs";

let fails = 0;
const ok = (c, msg) => { if (!c) { fails++; console.error("FAIL", msg); } };
const ev = (id, tier, date, place, players, more = {}) => ({ id, tier, date, place, players, name: "Event " + id, w: 5, l: 2, d: 0, ...more });
const names = l => l.map(a => `${a.label}${a.n > 1 ? " x" + a.n : ""}`).join(", ");

ok(cutOf(ev(1, "dlc", "2026-06-05", 33, 1500)) === 64, "33rd is a Top 64");
ok(cutOf(ev(1, "dlc", "2026-06-05", 40, 60)) === 0, "a cut most of the field made is no award");
ok(cutOf(ev(1, "setchamp", "2026-06-06", 8, 12)) === 0, "8th of 12 at a store is no award");
ok(cutOf(ev(1, "major", "2026-06-06", 1, 100)) === 0, "side events give no awards");
ok(cutOf(ev(1325863, "dlc", "2026-12-19", 1, 1200, { name: "Main Event 2" })) === 2, "1st at a Main Event 2 (Swiss only) is not a win");

const life = [ev(9, "setchamp", "2026-09-12", 1, 24), ev(8, "setchamp", "2026-06-13", 1, 30), ev(7, "setchamp", "2026-04-11", 3, 30), ev(508677, "dlc", "2026-06-19", 20, 1747), ev(924487, "championship", "2026-09-12", 120, 200)];
const a = circuitAwards(life);
ok(names(a) === "Top 32, Competitor", `circuit awards, no stores among them: ${names(a)}`);
ok(circuitAwards([ev(508677, "dlc", "2026-06-19", 1, 1747), ...life])[0].label === "Champion", "a DLC win leads");
ok(circuitAwards([ev(5, "ccq", "2026-06-19", 90, 120)]).length === 0, "no award for just playing a CCQ");
const sets = l => setAwards(l).map(s => `${s.set}: ${names(s.tops)}`).join(" | ");
ok(sets([...life, ev(10, "setchamp", "2026-09-19", 1, 20), ev(11, "setchamp", "2026-09-20", 4, 20)]) === "Attack of the Vine!: Champion x2, Top 4 | Wilds Unknown: Champion | Winterspell: Top 4", `a row per set, newest first, with counts: ${sets([...life, ev(10, "setchamp", "2026-09-19", 1, 20), ev(11, "setchamp", "2026-09-20", 4, 20)])}`);
ok(sets([ev(12, "setchamp", "2026-09-19", 1, 20, { name: "Late Winterspell Set Championship" })]) === "Winterspell: Champion", "a store that runs one late says which set");

const d2 = (id, w, l, more) => circuitAwards([ev(id, "dlc", "2026-06-19", 200, 1747, { w, l, ...more })]).map(a => a.label).join();
ok(d2(508677, 6, 3) === "Day 2" && d2(508677, 5, 3) === "", "more matches than Day 1 had = made Day 2");
ok(d2(749761, 6, 2) === "Day 2" && d2(1233041, 6, 3) === "", "Manila's Day 1 was 7 rounds; Bangkok had no Day 2 Swiss");
ok(setSeasons([...life, ev(12, "setchamp", "2026-09-20", 20, 24)])[0].played === 2 && setAwards([ev(12, "setchamp", "2026-09-20", 20, 24)]).length === 0, "a season without a top finish counts as played, not as an award");
const win = (n, d) => Array.from({ length: n }, (_, i) => ev(100 + i, "setchamp", d, 1, 24)), SETS = ["2026-09-12", "2026-06-13", "2026-04-11", "2026-01-10", "2025-10-11", "2025-07-12"], dlc = (id, place) => ev(id, "dlc", "2026-06-19", place, 1747);
{ // a cut at a DLC leads the lines even for someone known for Set Championships; one at a CCQ doesn't
  const shops = Array.from({ length: 12 }, (_, i) => ev(100 + i, "setchamp", "2026-06-20", 1, 20));
  const first = t => { const f = feats(circuitAwards([...shops, ev(1, t, "2026-06-19", 16, 1747)]), setAwards(shops), 5); return f.lead + (f.rows[0].a ? "a" : "s"); };
  ok(first("dlc") === "setsa" && first("ccq") === "setss", `the DLC cut leads: ${first("dlc")} ${first("ccq")}`);
}
const best = l => { const f = feats(circuitAwards(l), setAwards(l), 7); return f.lead + ":" + f.rows.map(r => (r.a ? "a" : r.s ? "s" : "*")).join(""); };
ok(best([dlc(508677, 1), ...win(2, SETS[0])]) === "circuit:as", "a DLC title leads, the Set Championships follow: " + best([dlc(508677, 1), ...win(2, SETS[0])]));
ok(best([1, 2, 3, 4, 5, 6, 7].map(i => dlc(i, 5)).concat(win(1, SETS[0]), win(1, SETS[1]))) === "circuit:aaaaaa*", "no room for each set: all of them in one line");
ok(best([dlc(1, 60), ...SETS.flatMap(d => win(2, d))]) === "sets:assssss", "a store regular: one top cut at a DLC, then the sets");
ok(best([dlc(1, 60), dlc(2, 60), dlc(3, 60), ...SETS.flatMap(d => win(3, d))]) === "sets:aaassss", "every DLC top cut has its line before the sets: " + best([dlc(1, 60), dlc(2, 60), dlc(3, 60), ...SETS.flatMap(d => win(3, d))]));
{ // a real card, 12/27: a Top 4 and three store lines, with two Top 16s left out
  const l = [dlc(1, 4), ev(2, "ccq", "2025-12-06", 2, 333), dlc(3, 14), ev(886104, "championship", "2026-08-29", 15, 136), dlc(4, 48), ...SETS.slice(0, 5).flatMap(d => win(3, d))], f = feats(circuitAwards(l), setAwards(l), 5);
  ok(f.lead === "sets" && f.rows.map(r => (r.a ? r.a.label : "*")).join() === "Top 4,Runner-up,Top 16,Top 16,*", `circuit finishes fill the card, the sets share a line: ${f.lead} ${f.rows.map(r => (r.a ? r.a.label : "*")).join()}`);
}
ok(best([ev(1, "dlc", "2026-06-19", 900, 1747)]) === "new:", "neither");

const wall = eventWall([...life, ev(5, "ccq", "2026-06-19", 90, 120), ev(6, "ccq", "2026-06-20", 3, 120), ev(508677 + 1e6, "dlc", "2026-08-19", 1200, 1747)]);
ok(wall.map(x => x.label || "-").join() === "Top 32,Top 4,Competitor,-", "every DLC is on the wall, a CCQ only with an award, no stores, no bold word for a finish that has none: " + wall.map(x => x.label || "-").join());

// Last Chance Qualifiers: eight knockout pods each, so eight players go 6-0 and the Play Hub numbers them 1 to 8.
const lcq = (w, l, place, more) => ev(886050, "major", "2026-08-28", place, 495, { w, l, ...more }), eu = (w, l, place) => ev(924485, "championship", "2026-09-11", place, 506, { w, l });
ok(names(circuitAwards([lcq(6, 0, 8)])) === "Pod winner" && names(circuitAwards([eu(6, 0, 1)])) === "Pod winner", "all eight who went 6-0 won their pod, in America and Europe");
ok([[5, 9], [4, 17], [3, 33], [2, 65], [0, 300]].map(([w, p]) => names(circuitAwards([lcq(w, 1, p)]))).join("|") === "Pod runner-up|Pod Top 4|Pod Top 8||", "the record says how far in the pod: " + [[5, 9], [4, 17], [3, 33], [2, 65], [0, 300]].map(([w, p]) => names(circuitAwards([lcq(w, 1, p)]))).join("|"));
ok(names(circuitAwards([lcq(6, 0, 2), ev(1233041, "dlc", "2026-10-31", 5, 778), dlc(508677, 30), ev(5, "ccq", "2026-06-19", 1, 128), ev(6, "ccq", "2026-06-20", 3, 120)])) === "Champion, Top 8, Pod winner, Top 32, Top 4", "a pod won sits under a DLC's Top 8 and a CCQ win, over the rest: " + names(circuitAwards([lcq(6, 0, 2), ev(1233041, "dlc", "2026-10-31", 5, 778), dlc(508677, 30), ev(5, "ccq", "2026-06-19", 1, 128), ev(6, "ccq", "2026-06-20", 3, 120)])));
ok(eventWall([lcq(0, 1, 268)]).length === 0 && eventWall([lcq(6, 0, 3)]).length === 1, "on the wall with a deep run only");
{ const l = [lcq(6, 0, 3), ...SETS.flatMap(d => win(3, d))], f = feats(circuitAwards(l), setAwards(l), 5); ok(f.lead === "sets" && f.rows[0].a && f.rows[0].a.label === "Pod winner", "a pod won has its line before a set's store wins"); }

// Golden cards: Top 8 in North America and Europe, Top 4 elsewhere, none at a Season 3 Main Event 2 (Zaven, 12/26).
const gold = (id, tier, date, more) => goldenTop(ev(id, tier, date, 1, 1000, more));
for (const [id, want, what] of [[508677, 8, "a Season 2 DLC"], [1323660, 8, "Tampa Main Event 1"], [1325863, 0, "Tampa Main Event 2"], [1254365, 0, "London Main Event 2"]]) ok(gold(id, "dlc", "2026-06-19") === want, `${what} pays the Top ${want}: ${gold(id, "dlc", "2026-06-19")}`);
ok(STOPS.filter(s => ["SG", "HK", "TW", "PH", "TH", "AU", "BR"].includes(s.cc)).flatMap(s => Object.keys(s.ev).map(id => gold(Number(id), "dlc", s.from))).every(n => n === 4 || n === 0), "Asia, Australia and Brazil: the Top 4");
ok(gold(886104, "championship", "2026-09-05") === 8 && gold(924487, "championship", "2026-09-12") === 8, "the North American and European Championships: the Top 8");
ok(gold(903021, "championship", "2026-09-05") === 0 && gold(943122, "championship", "2026-09-05") === 0, "the Asia and Brazil championships never said who got one: nothing");
ok(gold(3, "ccq", "2026-11-12") === 0 && gold(3, "setchamp", "2026-09-12") === 0, "never a CCQ or a Set Championship");
const got = l => goldenCards(l).map(t => `${t.k}${t.n > 1 ? " x" + t.n : ""}`).join(), wc = (place, w) => ev(1294131, "worlds", "2026-12-04", place, 38, { w });
ok(got([ev(508677, "dlc", "2026-06-19", 8, 1747), ev(924487, "championship", "2026-09-12", 7, 200)]) === "mickey x2", "two golden Mickeys");
ok(got([ev(508677, "dlc", "2026-06-19", 9, 1747)]) === "", "9th is outside it");
ok(got([ev(1323660, "dlc", "2026-12-18", 8, 1500)]) === "hades", "Season 3 gives the golden Hades");
ok(got([wc(3, 9)]) === "mickey" && got([wc(30, 6)]) === "", "Worlds: the golden Mickey for the Top 8 and nothing else on show (Zaven)");

const says = (id, tier, date, more) => { const b = badgeText(ev(id, tier, date, 1, 100, more)); return `${b.top}/${b.sub}/${b.year}`; };
ok(says(237107, "dlc", "2025-10-24") === "Milwaukee/Wisconsin/2025" && says(329352, "dlc", "2026-01-09") === "Richmond/Virginia/2026", "a badge reads like the organiser's own");
ok(says(208627, "dlc", "2025-10-03") === "Bologna/Italy/2025" && says(267998, "dlc", "2025-11-29") === "Singapore//2025" && says(343964, "dlc", "2026-01-31") === "Hong Kong//2026", "city and country, a city-state once");
ok(says(1294131, "worlds", "2026-12-04") === "World/Championship/2026" && says(886104, "championship", "2026-08-28") === "North American/Championship/2026", "a championship says which one");
ok(says(275747, "ccq", "2026-02-01") === "Las Vegas/CCQ/2026" && says(520475, "ccq", "2026-02-01") === "CCQ/USA/2026", "a CCQ says CCQ");
ok(says(886050, "major", "2026-08-28") === "North American/LCQ/2026" && says(924486, "championship", "2026-09-11") === "European/LCQ/2026", "a Last Chance Qualifier says LCQ");
ok(STOPS.filter(s => s.cc === "US" && !/Championship/.test(s.name)).every(s => badgeText(ev(Object.keys(s.ev)[0], "dlc", s.from, 1, 100)).sub.length > 3), "every US stop has its state's name (US in awards.mjs)");

if (fails) { console.error(`${fails} failure(s)`); process.exit(1); }
console.log("live awards: all checks passed");
