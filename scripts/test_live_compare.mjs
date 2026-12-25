// Guards for the side-by-side decklists on /compete (live/compare.mjs). Run: node scripts/test_live_compare.mjs
// The fixture is the comparison players build by hand: nine Ruby/Emerald lists from December 2026,
// with the numbers that spreadsheet worked out for them.
import assert from "node:assert/strict";
import { compareDecks, compareGroups, compareTsv } from "../live/compare.mjs";

const SHEET = `Max Goof|Karaoke Star|444444444
Olaf|Snowman of Action|444444444
Prince Phillip|Vanquisher of Foes|333333333
The Leviathan|Guardian of Atlantis|344444443
Tod|Clever Fox|444444444
Retro Evolution Device||444444444
The Torn Corner||444444424
Improvise||444444444
Inner Strength||444444444
Another Tale to Spin||444444444
Malicious, Mean, and Scary||444444444
Strange Things||321222333
Strike a Good Match||444444444
Roller Bob|Sid's Toy|333333303
Rivera Family Photo||343322203
Lyle Tiberius Rourke|Adventurer for Hire|034132000
Aladdin|Doing His Part|011000100
White Rabbit|Late Again|400000044
Piercing Attack||000222000
To Wither a Flower||001002040
Sid Phillips|Toy Surgeon|100000001
Mother Knows Best||000100200
Stegmutt|Clumsy Dinosaur|000000100
Vincenzo Santorini|On the Run|000100000
Dangerous Plan||000000020
Freeze the Vine||000000100
Sabotage||000010000
Land of the Dead|Marigold Bridge|000000020`.split("\n").map(l => l.split("|"));
const decks = Array.from({ length: 9 }, (_, i) => ({ cards: SHEET.filter(r => +r[2][i]).map(([n, v, q]) => [n, v, +q[i], [], 1, ""]) }));
const cmp = compareDecks(decks);
const of = n => cmp.cards.find(c => c.name === n);

assert.deepEqual(cmp.sizes, Array(9).fill(60), "every list is 60 cards");
assert.deepEqual(cmp.core, { cards: 13, copies: 45 }, "13 cards in all nine, 45 copies shared");
assert.deepEqual(cmp.twins, [[0, 8]], "decks 1 and 9 are the same list");
assert.deepEqual(decks.map((_, i) => cmp.cards.filter(c => c.qty[i]).length), [17, 17, 18, 19, 18, 18, 19, 17, 17], "different cards per list");
assert.deepEqual([of("Roller Bob").decks, of("Roller Bob").min, of("Roller Bob").low, of("Roller Bob").max], [8, 0, 3, 3]);
assert.equal(of("The Torn Corner").usual, 4);

const groups = compareGroups(cmp);
assert.deepEqual(groups.map(g => [g.label, g.cards.length]), [["In every list", 13], ["In most lists", 3], ["In some lists", 6], ["In one list", 6]]);
assert.equal(groups.reduce((a, g) => a + g.cards.length, 0), cmp.cards.length, "no card falls between the groups");
assert.deepEqual(compareGroups(cmp, { diff: true })[0].cards.map(c => c.name).sort(), ["Strange Things", "The Leviathan", "The Torn Corner"], "only the shared cards whose counts differ");

// Two printings, and the two ways of typing an apostrophe, are one card.
const two = compareDecks([{ cards: [["Roller Bob", "Sid's Toy", 2], ["Roller Bob", "Sid\u2019s Toy", 1]] }, { cards: [["Roller Bob", "Sid\u2019s Toy", 3]] }]);
assert.equal(two.cards.length, 1);
assert.deepEqual(two.cards[0].qty, [3, 3]);
assert.equal(compareGroups(two, { diff: true }).length, 0, "the same list has no differences");
assert.deepEqual(compareGroups(compareDecks(decks.slice(0, 2))).map(g => g.label), ["In both lists", "In one of them"]);

// A pasted table is rectangular, and a handle can't become a formula.
const heads = decks.map((_, i) => ({ name: i ? `P${i}` : "=HYPERLINK(1)", finish: "1st", event: "a\tb" }));
const rows = compareTsv(cmp, heads).split("\n").map(r => r.split("\t"));
assert.ok(rows.every(r => r.length === 15), "every row has every column");
assert.equal(rows[0][2], "'=HYPERLINK(1)");
console.log("live compare: ok");
