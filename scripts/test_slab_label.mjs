// Guard: reading a PSA slab's front label (parseSlabLabel / parseSlabRight /
// matchSlabLabel in Index.html), and what adding slabs saves (planSlabSave). Run: node scripts/test_slab_label.mjs
// The label text below is what the site's own text reader returned for real slabs.
import fs from "node:fs";
const src = fs.readFileSync(new URL("../Index.html", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const grab = (a, b) => { const i = src.indexOf(a); if (i < 0) throw new Error("missing: " + a); const j = src.indexOf(b, i); return src.slice(i, j + b.length); };
const M = await import("data:text/javascript," + encodeURIComponent([
  grab('const searchNorm = (s) => (s||"")', ";"),
  grab("const popNumKey = ", "\n"), grab("const POP_FOIL_VARIETY = ", "\n"), grab("const POP_NONFOIL_VARIETY = ", "\n"),
  grab("const EXTRAS_SET_NAME = ", "\n"), grab("const scanLev = ", "\n};"),
  grab("const SPLIT_PRINTING_CARD_IDS = ", "]);"), grab("const SPLIT_BY_PRINTING_SETS_GLOBAL = ", "]);"),
  "const _t = (s) => s;", grab("const PRINTING_VARIANT_LABEL = ", "};"), grab("const VARIANT_BADGE_HIDE = ", "\n"),
  grab("const variantBadge = ", "\n  return s;\n};"), grab("const gradedVariantLabel = ", "\n};"),
  grab("const SPLIT_CARD_PRINTING_OPTIONS = ", "\n};"), grab("const canonicalGradedSlot = ", "\n};"),
  "let _setCodeById = new Map();",
  grab("const SLAB_CODE_SET_ID = ", "assumed: options.length > 1 && !!pick && !v.length};\n};"),
  grab("const planSlabSave = ", "\n};"),
  "export {parseSlabLabel, parseSlabRight, matchSlabLabel, slabNameOk, planSlabSave, sameCert};",
].join("\n")));

const codeById = new Map([["s1", "1"], ["s2", "2"], ["s9", "9"], ["s10", "10"], ["s13", "13"], ["p1", "P1"], ["p3", "P3"], ["d23", "D23"], ["dis", "DIS"], ["set_e0eb34fc0fbb446886f84c34381d4dce", "CP"]]);
const codes = new Set([...codeById.values(), "C1", "C3", "P5"]);
const row = (set_id, Number, name, tcg_printing = "Holofoil", card_id = set_id + Number) => ({set_id, Set: set_id, Number, "Product Name": name, tcg_printing, card_id});
const GENIE = "crd_ae7e91462bfc4861bbf97e99ed53a1c1";
const RAW = [
  row("s13", "229", "Sulley & Boo - Scare Buddies"), row("s10", "238", "Goliath - Clan Leader"), row("p3", "5", "Maleficent - Monstrous Dragon"),
  row("s1", "155", "Mufasa - King of the Pride Lands", "Normal"), row("s1", "155", "Mufasa - King of the Pride Lands", "Cold Foil"),
  row("p1", "5", "Maleficent - Monstrous Dragon"), row("d23", "5", "Vanellope Von Schweetz - Sugar Rush Princess"), row("d23", "6", "Oswald - The Lucky Rabbit"),
  row("s13", "234", "Winnie the Pooh & Piglet - Hunny Mages"), row("s13", "232", "Aladdin & Genie - Best Friends"),
  row("s13", "228", "Woody & Buzz Lightyear - Best Buddies"), row("dis", "7", "Elsa - The Fifth Spirit"),
  row("set_e0eb34fc0fbb446886f84c34381d4dce", "3", "Cinderella - Stouthearted", "Normal"), row("set_e0eb34fc0fbb446886f84c34381d4dce", "3", "Cinderella - Stouthearted", "Holofoil"),
  {...row("s13", "224", "Elsa - Ice Maker", "Cold Foil"), Set: "Extras & Oddities", originSet: "Illumineer's Quest – Palace Heist"},
  {...row("s13", "111", "Mulan - Considerate Diplomat", "Cold Foil"), Set: "Extras & Oddities", originSet: "Fabled"},
  row("s13", "240", "I2I"), row("s13", "241", "RC - Remote-Controlled Car"), row("s13", "242", "B.E.N. - Eccentric Robot"), row("s13", "4a", "Dalmatian Puppy - Tail Wagger", "Normal"),
  row("s1", "209", "Genie - On the Job", "Holofoil", GENIE + "::variant::two"), row("s1", "209", "Genie - On the Job", "Holofoil", GENIE),
];
// A label 1000 px wide: left column texts, then right column texts, top to bottom.
const label = (left, right) => [...left.map((text, i) => ({text, x0: 100, x1: 480, y0: 100 + 45 * i, y1: 138 + 45 * i})),
  ...right.map((text, i) => ({text, x0: 720, x1: 890, y0: 100 + 45 * i, y1: 138 + 45 * i}))];
let pass = 0, fail = 0;
const eq = (a, b, m) => { if (JSON.stringify(a) === JSON.stringify(b)) pass++; else { fail++; console.log(`  FAIL ${m}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`); } };
const run = (left, right) => { const p = M.parseSlabLabel(label(left, right), 1000, codes); return {p, h: M.matchSlabLabel(p, RAW, codeById)}; };
const card = (r) => r.h.card ? r.h.card.card_id : r.h.why;

let r = run(["2O26DISNEYLORCANAEN13", "SULFY & BOO", "ENCHANTED"], ["#229", "GEMMT", "10", "178463021"]);
eq([card(r), r.p.grade, r.p.cert, r.h.options.length, r.h.printing, r.h.assumed], ["s13229", 10, "178463021", 1, "Holofoil", false], "misread name still lands on its number");
eq(card(run(["2O25DISNEYLORCANAEN1C", "GOLIATH", "ENCHANTED"], ["#238", "MINT", "9", "164071293"])), "s10238", "1C is 10");
eq(card(run(["2025 DISNEY 1ORCANA ENP3", "MALFFICENT", "FABLED SET CHAMPIONSHIP PRIZE"], ["#5", "GEMMT", "10", "169717101"])), "p35", "promo code");
eq(card(run(["2O22 DISNEYLORCANA", "MALEFICENT", "D23 EXPO COLLECTOR'S SET"], ["#5", "MINT", "9", "164468844"])), "p15", "2022 D23 Expo labels are P1, not the D23 set");
eq(card(run(["2024 DISNEY LORCANA EN D23", "OSWALD", "D23 COLLECTION"], ["#06", "GEM MT", "10", "128677812"])), "d236", "PSA's zero-padded number");
eq(card(run(["2026DISNEYLORCANAEN13", "POOH&PIGLET", "ENCHANTED"], ["#234", "GEMMT", "10", "174944858"])), "s13234", "PSA shortens a name");
eq(card(run(["2026 DISNEY LORCANA FN 13", "ALADDIN & GENIE", "ENCHANTED"], ["#232", "GEMMT", "10", "177779130"])), "s13232", "FN is EN");
eq(card(run(["2O26DISNEYTORCANAEN13", "ALADDIN & GENIE", "ENCHANTED"], ["#232", "GEMMT", "10", "177779130"])), "s13232", "TORCANA is LORCANA");
eq(card(run(["2026DISNEYLORCANAEN1", "MUFASA"], ["#155", "GEMMT", "10", "181979696"])), "set", "EN 11 cut to EN 1 never lands on set 1");
// finish
eq(run(["2O23DISNEYLORCANAEN1", "MUFASA", "FOl"], ["#155", "GEMMT", "10", "99934207"]).h.printing, "Cold Foil", "FOIL line, misread");
eq(run(["2O23DISNEYLORCANAEN1", "MUFASA"], ["#155", "GEMMT", "10", "99934207"]).h.printing, "Normal", "no variety line is the non-foil");
eq(run(["2024DISNEYLORCANAENC1", "CINDERELLA", "TOP PRIZE"], ["#3", "GEMMT", "10", "99934207"]).h.printing, "Holofoil", "C1 top prize");
eq(run(["2024DISNEYLORCANAENC1", "CINDERELLA", "PRIZE WALL EXCLUSIVE"], ["#3", "GEMMT", "10", "99934207"]).h.printing, "Normal", "C1 prize wall");
eq(run(["2024DISNEYLORCANAENC1", "CINDERELLA", "WORLD CHAMPIONSHIP"], ["#3", "GEMMT", "10", "99934207"]).h.printing, null, "unknown variety never guesses a finish");
r = run(["2O23DISNEYLORCANAEN1", "MUFASA"], ["#155", "GEMMT", "10", "99934207"]).h;
eq([r.assumed, r.options.map(o => o.label)], [true, ["Non-Foil", "Foil"]], "no variety line is flagged to check");
eq(run(["2O23DISNEYLORCANAEN1", "MUFASA", "FOIL"], ["#155", "GEMMT", "10", "99934207"]).h.assumed, false, "a FOIL line is not an assumption");
r = run(["2023DISNEYLORCANAEN1", "GENIE", "ENCHANTED"], ["#209", "GEMMT", "10", "99934207"]).h;
eq([r.card.card_id, r.printing, r.options.map(o => o.printing)], [GENIE, null, ["Normal", "Two Swords"]], "a named variant never guesses, and is stored on the base card");
// filed oddly, or a name with almost no letters: all of these used to be refused
eq(card(run(["2025 DISNEY LORCANA EN 13", "ELSA", "ILLUMINEER'S QUEST"], ["#224", "GEMMT", "10", "128677812"])), "s13224", "a Quest reward is filed under Extras & Oddities");
eq(card(run(["2026DISNEYLORCANAEN13", "MULAN"], ["#111", "GEMMT", "10", "128677812"])), "card", "the other extras stay out");
eq(["I2I", "RC", "B.E.N."].map((n, i) => card(run(["2026DISNEYLORCANAEN13", n, "ENCHANTED"], ["#" + (240 + i), "GEMMT", "10", "128677812"]))), ["s13240", "s13241", "s13242"], "very short names");
eq(card(run(["2026DISNEYLORCANAEN13", "ED"], ["#241", "GEMMT", "10", "128677812"])), "name", "a two-letter name must match exactly");
eq(card(run(["2026DISNEYLORCANAEN13", "DALMATIAN PUPPY"], ["#4A", "GEMMT", "10", "128677812"])), "s134a", "a number with a letter");
// refusals
eq(card(run(["2O26DISNEYLORCANAJA13", "WOODY&BUZZ", "ENCHANTED"], ["#228", "GEMMT", "10", "178716108"])), "lang", "a Japanese slab is not its English card");
eq(card(run(["2O23DISNEYLORCANAEN2", "MINNIEMOUSEPUZZLE", "BOTTOMRIGHT"], ["NM-MT", "8", "87332389"])), "number", "puzzle insert has no number");
eq(card(run(["2026DISNEYLORCANAEN13", "TIANA"], ["#229", "GEMMT", "10", "178463021"])), "name", "another card's name refuses");
eq(card(run(["2023 POKEMON SVP EN", "PIKACHU"], ["#085", "GEM MT", "10", "99934207"])), "label", "not a Lorcana label");
// grades
const g = (...right) => M.parseSlabRight(label([], ["#1", ...right, "99934207"]), 1000).grade;
eq([g("NM-MT+", "8.5"), g("NM-MT", "8"), g("MINT"), g("9"), g("EX-MT", "6"), g("NM", "7")], [8.5, 8, 9, 9, 6, 7], "grades");
eq([g("NM-MT+", "8"), g("GEM MT", "9"), g("MINT(OC)", "9"), g("AUTHENTIC")], [null, null, null, null], "word and number must agree; qualifiers are not filed");
eq(M.parseSlabRight(label([], ["#2", "GEMMT", "10", "158882071", "4"]), 1000).grade, 10, "a number on the card below is not the grade");
eq([["121295355", "21295355"], ["175956797", "175956798"], ["21295355", "21295356"], [null, "21295355"]].map(c => M.sameCert(...c)), [true, false, false, false], "a lost first digit is the same slab, a neighbouring cert is not");
eq([["GEMMT", "10"], ["GEMMT"], ["10"], ["MINT", "8"]].map(L => run(["2023DISNEYLORCANAEN1", "MUFASA"], ["#155", ...L, "99934207"]).p.sure), [true, false, false, false], "a grade is sure only when its word and number both read and agree");
// saving
const slab = (cert, card_id, printing, grade) => ({cert, card_id, printing, grade});
let q = M.planSlabSave([slab("1", "a", "Holofoil", 10), slab("2", "a", "Holofoil", 10), slab("3", "a", "Holofoil", 9)],
  [{card_id: "a", printing: "Holofoil", grader: "psa", grade: "10", quantity: 2}, {card_id: "a", printing: "Holofoil", grader: "cgc", grade: "9", quantity: 5}], []);
eq(q.items.map(i => [i.grader, i.grade, i.quantity]), [["psa", "10", 4], ["psa", "9", 1]], "adds to what is owned, per grade, PSA only");
eq(M.planSlabSave([slab("1", "a", "Normal", 8.5)], [{card_id: "a", printing: "Cold Foil", grader: "psa", grade: "8.5", quantity: 3}], []).items[0], {card_id: "a", printing: "Normal", grader: "psa", grade: "8.5", quantity: 1}, "another finish is another slot");
eq(M.planSlabSave([slab("1", "a", "Normal", 10)], [{card_id: "a", printing: "Normal", grader: "psa", grade: "10", quantity: 99}], []).items[0].quantity, 99, "the table's cap");
const subs = [{id: "todo", card_id: "a", printing: "Normal", status: "to_submit", quantity: 1}, {id: "sent", card_id: "a", printing: "Normal", status: "at_grader", intended_grader: "psa", quantity: 2},
  {id: "cgc", card_id: "b", printing: "Normal", status: "at_grader", intended_grader: "cgc", quantity: 1}];
q = M.planSlabSave([slab("1", "a", "Normal", 10)], [], subs);
eq([q.subs, [...q.queued]], [[{id: "sent", quantity: 1}], ["1"]], "one slab takes one off the queue, cards at the grader first");
eq(M.planSlabSave([slab("1", "a", "Normal", 10), slab("2", "a", "Normal", 9), slab("3", "a", "Normal", 9), slab("4", "a", "Normal", 9)], [], subs).subs, [{id: "sent", quantity: 0}, {id: "todo", quantity: 0}], "the queue empties and stops");
eq(M.planSlabSave([slab("1", "b", "Normal", 10), slab("2", "a", "Cold Foil", 10)], [], subs).subs, [], "a CGC submission or another finish stays queued");
eq(subs[1].quantity, 2, "planning changes nothing it was given");
eq(M.planSlabSave([slab("1", GENIE + "::variant::two", "Holofoil", 10)], [], []).items[0].printing, "Two Swords", "a clone row is stored as its variant");
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
