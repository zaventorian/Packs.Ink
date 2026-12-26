// Guards for awards and prize cards (live/awards.mjs). Run: node scripts/test_live_awards.mjs
import { awardsOf, prizesOf, cutOf } from "../live/awards.mjs";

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
const a = awardsOf(life);
ok(names(a) === "Top 32, Champion x2, Top 4, Competitor", `order and counts: ${names(a)}`);
ok(a[1].where === "Set Championships" && a[1].e.id === 8, "a counted award links to its best finish");
ok(awardsOf([ev(508677, "dlc", "2026-06-19", 1, 1747), ...life])[0].label === "Champion", "a DLC win leads");
ok(awardsOf([ev(5, "ccq", "2026-06-19", 90, 120)]).length === 0, "no award for just playing a CCQ");

const prize = l => prizesOf(l).map(p => `${p.mat || p.set.match(/\((\w+)\)|Set \d/)[0] + " #" + p.num}@${p.at}`).join(" ");
ok(prize([ev(508677, "dlc", "2026-06-19", 5, 1747)]) === "(C2)#2@32".replace(")#", ") #"), `Season 2 DLC Top 8 shows the Top 32 card: ${prize([ev(508677, "dlc", "2026-06-19", 5, 1747)])}`);
ok(prize([ev(1323660, "dlc", "2026-12-18", 50, 1500)]) === "(C3) #16@64", "Season 3 DLC Top 64");
ok(prize([ev(924487, "championship", "2026-09-12", 30, 200)]) === "(C2) #13@32", "European Championship Top 32");
ok(prize([ev(903021, "championship", "2026-09-05", 3, 66)]) === "", "Asia's ladder isn't known: nothing");
ok(prize([ev(1294131, "worlds", "2026-12-04", 1, 38)]) === "", "Worlds prizes aren't known: nothing");
ok(prize([ev(3, "setchamp", "2026-09-12", 1, 24)]) === "705523@1 Set 4 #16@8", "a champion gets the playmat and the Top 8 foil");
ok(prize([ev(3, "setchamp", "2026-01-10", 6, 24)]) === "Set 3 #24@8", "Whispers in the Well Top 8");
ok(prize([ev(3, "setchamp", "2025-05-10", 1, 24)]) === "" && prize([ev(3, "setchamp", "2027-01-16", 1, 24)]) === "", "no prize outside the kits we know");
ok(prizesOf([ev(3, "setchamp", "2026-09-12", 2, 24), ev(4, "setchamp", "2026-09-13", 3, 24)])[0].n === 2, "the same prize twice is one card with a count");

if (fails) { console.error(`${fails} failure(s)`); process.exit(1); }
console.log("live awards: all checks passed");
