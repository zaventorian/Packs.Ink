// Guards for awards and prize cards (live/awards.mjs). Run: node scripts/test_live_awards.mjs
import { circuitAwards, setAwards, setSeasons, feats, prizesOf, cutOf } from "../live/awards.mjs";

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
const best = l => { const f = feats(circuitAwards(l), setAwards(l), 7); return f.lead + ":" + f.rows.map(r => (r.a ? "a" : r.s ? "s" : "*")).join(""); };
ok(best([dlc(508677, 1), ...win(2, SETS[0])]) === "circuit:as", "a DLC title leads, the Set Championships follow: " + best([dlc(508677, 1), ...win(2, SETS[0])]));
ok(best([1, 2, 3, 4, 5, 6, 7].map(i => dlc(i, 5)).concat(win(1, SETS[0]), win(1, SETS[1]))) === "circuit:aaaaaa*", "no room for each set: all of them in one line");
ok(best([dlc(1, 60), ...SETS.flatMap(d => win(2, d))]) === "sets:ssssssa", "a store regular's sets lead, the circuit keeps a line");
ok(best([ev(1, "dlc", "2026-06-19", 900, 1747)]) === "new:", "neither");

const prize = l => prizesOf(l).map(p => `${p.mat ? "mat " : ""}${typeof p.mat === "number" ? p.mat : p.set ? p.set.replace(/^.*\((\w+)\)$/, "$1").replace("Promo Set ", "P") + "#" + p.num : p.name}${p.n > 1 ? " x" + p.n : ""}`).join(", ");
const is = (l, want, msg) => ok(prize(l) === want, `${msg}: ${prize(l)}`);
is([ev(508677, "dlc", "2026-06-19", 5, 1747)], "C1#5, mat C2#2, C2#2, C2#4, C2#3, C2#1", "a DLC pays everything below the finish too");
is([ev(508677, "dlc", "2026-06-19", 900, 1747, { w: 2 })], "C2#1", "two wins at a Season 2 DLC: the entry card");
is([ev(508677, "dlc", "2026-06-19", 900, 1747, { w: 3 })], "C2#3, C2#1", "three wins add Mulan (Zaven, 12/26)");
ok(prizesOf([ev(3, "setchamp", "2026-09-12", 2, 24), ev(4, "ccq", "2026-11-12", 5, 120), ev(508677, "dlc", "2026-06-19", 5, 1747), ev(924487, "championship", "2026-09-12", 30, 200)]).map(p => p.e.tier).join().replace(/(\w+)(,\1)+/g, "$1") === "championship,dlc,ccq,setchamp", "like events together, the hardest first");
ok(prizesOf([ev(508677, "dlc", "2026-06-19", 5, 1747), ev(1294131, "worlds", "2026-12-04", 3, 38, { w: 9 })]).find(p => p.set && p.num === "5" && p.n === 2).e.tier === "worlds", "the golden Mickey sits with the hardest event that paid it");
is([ev(1323660, "dlc", "2026-12-18", 50, 1500)], "C3#16, mat C3#15, C3#15, C3#14", "Season 3 DLC Top 64");
is([ev(924487, "championship", "2026-09-12", 30, 200)], "C2#13, mat 712029, C2#12, mat 712028, C2#11", "the European Championship has its own prizes, not a DLC's");
is([ev(924487, "championship", "2026-09-12", 190, 200, { w: 0 })], "C2#11", "Stand Out for everyone who played it");
is([ev(903021, "championship", "2026-09-05", 3, 66)], "", "Asia's prizes were never published: nothing");
is([ev(1294131, "worlds", "2026-12-04", 30, 38, { w: 4 })], "C2#19, mat C2#19", "everyone at Worlds got Minnie and her playmat");
ok(prizesOf([ev(1294131, "worlds", "2026-12-04", 14, 38, { w: 6 })]).filter(p => p.set.includes("(C2)") && !p.mat).length === 9, "6-5 at Worlds adds every Season 2 foil");
ok(prizesOf([ev(1294131, "worlds", "2026-12-04", 1, 38, { w: 10 })])[0].name.includes("1 of 1"), "the World Champion's 1 of 1 leads");
is([ev(3, "ccq", "2026-11-12", 60, 120)], "C3#1", "a CCQ entry card");
is([ev(3, "ccq", "2026-11-12", 20, 120)], "C3#13", "its foil takes the plain card's place");
is([ev(3, "setchamp", "2026-09-12", 1, 24)], "mat 705523, P4#16", "a store champion gets the playmat and the foil");
is([ev(3, "setchamp", "2026-01-10", 20, 24)], "", "the promo for playing a Set Championship is left out (Zaven, 12/26)");
is([ev(3, "setchamp", "2025-05-10", 1, 24)], "", "nothing before the kits we know");
is([ev(3, "setchamp", "2026-09-12", 2, 24), ev(4, "setchamp", "2026-09-13", 3, 24)], "P4#16 x2", "the same prize twice is one card with a count");

if (fails) { console.error(`${fails} failure(s)`); process.exit(1); }
console.log("live awards: all checks passed");
