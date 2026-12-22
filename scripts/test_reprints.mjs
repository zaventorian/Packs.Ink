// test_reprints.mjs — guards the card-detail "is this a reprint?" verdict.
//
//     node scripts/test_reprints.mjs
//
// Why this needs a guard: the verdict is a claim about facts ("this came out
// first"), it is stated in eight words on the busiest surface in the app, and
// every way it can be wrong is silent. The three rules doing the work all look
// like details you could tidy away:
//
//   1. Ordering comes from sets.released_at, NOT SET_ORDER (browse order, which
//      sorts Extras and every promo set above The First Chapter).
//   2. Promo sets are dated to the wave they opened, so Promo Set 1 TIES with
//      The First Chapter. Mainline wins that tie — the promo is a promo OF the
//      booster card. Drop the tiebreak and every set-1 promo reads as an equal
//      "alt printing" of the card it reprints.
//   3. A set's own prerelease promos (SET_PARENT) are the same release, so
//      AotV Promos must not make an Attack of the Vine! card "a reprint".
//   4. A REPRINT IS A SECOND BOOSTER PRINTING AND ONLY THAT. A promo is a
//      variant you may play in place of the original, not a new release of the
//      card — so it can never make a card "a reprint" or "the original", and it
//      does not put a rotated card back in Core. On the live catalog this was
//      the difference between 315 names and 177.
//
// Reads the real code out of Index.html rather than restating it, so it cannot
// drift from what ships. Run after touching setSetReleaseDates,
// cardPrintingsFor, reprintVerdict, MAINLINE_SETS, or SET_PARENT.
import { readFileSync } from "node:fs";

// CRLF-normalised: a Windows checkout (core.autocrlf=true) ends lines "\r\n",
// which the "\n"-based end markers below never match.
const src = readFileSync(new URL("../Index.html", import.meta.url), "utf8").replace(/\r\n/g, "\n");

function grab(startMarker, endMarker) {
  const a = src.indexOf(startMarker);
  if (a < 0) throw new Error("missing start marker: " + startMarker);
  const b = src.indexOf(endMarker, a);
  if (b < 0) throw new Error("missing end marker: " + endMarker);
  return src.slice(a, b + endMarker.length);
}

const mainline = grab("const MAINLINE_SETS = [", "\n];");
const parents  = grab("const SET_PARENT = {", "\n};");
// SET_PARENT is empty in the shipped file (its one entry, the made-up AotV promo
// set, was retired 2026-09-18). Section 4 still tests the MECHANISM, so it gets
// a fixture entry of its own.
const parentsFixture = 'SET_PARENT["Attack of the Vine! Promos"] = "Attack of the Vine!";';
const display  = grab("const SET_DISPLAY_NAMES = {", "\n};");
const maps     = grab("let _setReleaseById = new Map();", "_setMainlineById = main;\n};");
const famKey   = grab("const cardFamilyKey = (name) =>", ".toLowerCase();");
const fromRows = grab("const printingsFromRows = (rows) => {", "\n};");
const printFn  = grab("const cardPrintingsFor = (catalog, productName) => {", "\n};");
const spansFn  = grab("const spansTwoReleases = (printings) =>", ";");
const spansMain = grab("const spansTwoMainlineReleases = (printings) =>", ";");
const deckFn   = grab("const deckReprintNotes = (catalog, deckCards, cardById, ownedByCard) => {", "\n};");
const ownFn    = grab("const deckOwnedIndex = (collection, cardById) => {", "\n  return out;\n};");
const verdictFn = grab("const reprintVerdict = (printings, curSetId) => {", "\n};");

const { setSetReleaseDates, cardPrintingsFor, reprintVerdict, deckReprintNotes, deckOwnedIndex, deckOwnership } =
  await import("data:text/javascript," + encodeURIComponent(
    [mainline, parents, parentsFixture, display, maps, famKey, fromRows, printFn, spansFn, spansMain, deckFn, ownFn, verdictFn,
     "export {setSetReleaseDates, cardPrintingsFor, reprintVerdict, deckReprintNotes, deckOwnedIndex, deckOwnership};"].join("\n")));

// The real sets table, trimmed to the rows these cases exercise. Dates are the
// live released_at values — note the three deliberate ties.
setSetReleaseDates([
  {id: "s_tfc",     name: "The First Chapter",        released_at: "2023-08-18"},
  {id: "s_promo1",  name: "Promo Set 1",              released_at: "2023-08-18"},
  {id: "s_rotf",    name: "Rise of the Floodborn",    released_at: "2023-11-17"},
  {id: "s_c1",      name: "Challenge Promo",          released_at: "2024-05-17"},
  {id: "s_fabled",  name: "Fabled",                   released_at: "2025-08-29"},
  {id: "s_witw",    name: "Whispers in the Well",     released_at: "2025-11-07"},
  {id: "s_epcot",   name: "EPCOT Festival of the Arts", released_at: "2026-01-16"},
  {id: "s_c2",      name: "Lorcana Challenge Year 3", released_at: "2026-01-16"},
  {id: "s_aotv",    name: "Attack of the Vine!",      released_at: "2026-07-17"},
  {id: "s_aotvp",   name: "Attack of the Vine! Promos", released_at: "2026-07-17"},
]);

let pass = 0, fail = 0;
const ok = (name, got, want) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + "\n        got  " + g + "\n        want " + w); }
};

// row(set_id, setLabel, card_id, extra) — the shape transformSupabaseData emits.
const row = (set_id, set, card_id, extra = {}) => ({
  set_id, Set: set, card_id, "Product Name": "Card", Rarity: "Common",
  Number: "1", "Low Price": 1, ...extra,
});
const verdictFor = (rows, setId) => {
  const v = reprintVerdict(cardPrintingsFor(rows, "Card"), setId);
  return v && [v.kind, v.text];
};

// ── 1. The plain case, both directions ───────────────────────────────
{
  const rows = [row("s_rotf", "Rise of the Floodborn", "a"), row("s_fabled", "Fabled", "b")];
  ok("the later printing is the reprint", verdictFor(rows, "s_fabled"),
     ["reprint", "First printed in Rise of the Floodborn"]);
  ok("the earlier printing is the original", verdictFor(rows, "s_rotf"),
     ["original", "Reprinted in Fabled"]);
}

// ── 2. Release date decides, not catalog/SET_ORDER position ──────────
{
  // Fabled first in the array, and above every promo set in SET_ORDER.
  const rows = [row("s_fabled", "Fabled", "b"), row("s_tfc", "The First Chapter", "a")];
  ok("order comes from the release date, not the row order", verdictFor(rows, "s_fabled"),
     ["reprint", "First printed in The First Chapter"]);
  ok("...and the list is sorted oldest-first",
     cardPrintingsFor(rows, "Card").map(e => e.set),
     ["The First Chapter", "Fabled"]);
}

// ── 3. A promo of a booster card is a PROMO, not a reprint ───────────
{
  const rows = [row("s_tfc", "The First Chapter", "a"), row("s_promo1", "Promo Set 1", "b")];
  ok("a promo is a promo, never a reprint", verdictFor(rows, "s_promo1"),
     ["promo", "Promo of the The First Chapter card"]);
  ok("...and the booster card is not 'the original' because of it", verdictFor(rows, "s_tfc"),
     ["promo", "Also printed as a promo in Promo Set 1"]);
}

// ── 4. A set's own prerelease promos are not a reprint of it ─────────
{
  const rows = [row("s_aotv", "Attack of the Vine!", "a"),
                row("s_aotvp", "Attack of the Vine! Promos", "b")];
  ok("SET_PARENT folds the promo onto its parent set", verdictFor(rows, "s_aotv"), null);
  ok("...from the promo's side too", verdictFor(rows, "s_aotvp"), null);
}

// ── 5. Two printings in ONE set is not a reprint ─────────────────────
{
  const rows = [row("s_witw", "Whispers in the Well", "a"),
                row("s_witw", "Whispers in the Well", "b", {Rarity: "Enchanted", Number: "220"})];
  ok("base + Enchanted in one set: no verdict", verdictFor(rows, "s_witw"), null);
  ok("...but both still list, so the Enchanted is reachable",
     cardPrintingsFor(rows, "Card").map(e => e.rarity), ["Common", "Enchanted"]);
}

// ── 6. A genuine tie stays a tie ─────────────────────────────────────
{
  // EPCOT and C2 both released 2026-01-16 and neither is mainline.
  const rows = [row("s_epcot", "EPCOT Festival of the Arts", "a"),
                row("s_c2", "Lorcana Challenge Promo (C2)", "b")];
  ok("neither promo set is claimed as the original", verdictFor(rows, "s_epcot"),
     ["promo", "Also printed in Lorcana Challenge Promo (C2)"]);
}

// ── 7. Reprinted more than once ──────────────────────────────────────
{
  const rows = [row("s_tfc", "The First Chapter", "a"),
                row("s_c1", "Lorcana Challenge Promo (C1)", "b"),
                row("s_witw", "Whispers in the Well", "c"),
                row("s_c2", "Lorcana Challenge Promo (C2)", "d")];
  ok("the original names later BOOSTER sets only — promos are not reprints",
     verdictFor(rows, "s_tfc"), ["original", "Reprinted in Whispers in the Well"]);
  ok("the booster reprint names the first booster print, skipping the promo between",
     verdictFor(rows, "s_witw"), ["reprint", "First printed in The First Chapter"]);
  ok("standing on a promo of a reprinted card still reads as a promo",
     verdictFor(rows, "s_c2"), ["promo", "Promo of the The First Chapter card"]);
}

// ── 8. Extras rows carry their origin set, so they can't fake one ────
{
  const rows = [row("s_witw", "Whispers in the Well", "a"),
                row("s_witw", "Extras & Oddities", "extras:9", {variant_label: "Deep Trouble"})];
  ok("an Extras entry is not a second set", verdictFor(rows, "s_witw"), null);
  ok("...but it still lists, under its own label",
     cardPrintingsFor(rows, "Card").map(e => e.set),
     ["Whispers in the Well", "Extras & Oddities"]);
}

// ── 9. Degenerate inputs must not throw or invent a verdict ──────────
{
  ok("no catalog", cardPrintingsFor(null, "Card"), []);
  ok("no name", cardPrintingsFor([row("s_tfc", "The First Chapter", "a")], ""), []);
  ok("single printing", verdictFor([row("s_tfc", "The First Chapter", "a")], "s_tfc"), null);
  ok("a set we have no date for still lists",
     cardPrintingsFor([row("s_tfc", "The First Chapter", "a"),
                       row("s_unknown", "Some New Set", "b")], "Card").length, 2);
  // Coconut leaders are synthetic rows that must never enter the list.
  ok("coconut rows are skipped",
     cardPrintingsFor([row("s_tfc", "The First Chapter", "a"),
                       row("s_c2", "Format Coconut", "b", {isCoconut: true})], "Card").length, 1);
}

// ── 10. The cheapest printing is what a row quotes ───────────────────
{
  const rows = [row("s_tfc", "The First Chapter", "a", {"Low Price": 12, tcg_printing: "Normal"}),
                row("s_tfc", "The First Chapter", "a", {"Low Price": 3, tcg_printing: "Cold Foil"})];
  ok("normal + foil collapse to one entry at the lower price",
     cardPrintingsFor(rows, "Card").map(e => [e.card_id, e.price]), [["a", 3]]);
}

// ── 11. The deck footnote: which cards here exist in more than one set ──
//
// Same three rules as the verdict, applied per deck card. What makes this
// worth guarding separately: it takes its names from `cardById` (deck rows
// carry card_ids, not names), and both failure modes are silent — a deck that
// lists nothing looks like a deck with no reprints, and one that lists a card
// printed once sends the player hunting through a binder for a set that
// doesn't exist.
{
  const named = (set_id, set, card_id, name, extra = {}) =>
    ({...row(set_id, set, card_id, extra), "Product Name": name});
  const catalog = [
    named("s_tfc",    "The First Chapter",     "elsa_tfc",   "Elsa"),
    named("s_fabled", "Fabled",                "elsa_fab",   "Elsa"),
    named("s_witw",   "Whispers in the Well",  "belle_witw", "Belle"),
    named("s_witw",   "Whispers in the Well",  "belle_ench", "Belle", {Rarity: "Enchanted", Number: "220"}),
    named("s_aotv",   "Attack of the Vine!",   "stitch_a",   "Stitch"),
    named("s_aotvp",  "Attack of the Vine! Promos", "stitch_p", "Stitch"),
    named("s_tfc",    "The First Chapter",     "ariel_tfc",  "Ariel"),
    named("s_promo1", "Promo Set 1",           "ariel_promo","Ariel"),
  ];
  const cardById = {};
  for (const r of catalog) (cardById[r.card_id] ||= []).push(r);
  const notes = (cards) => deckReprintNotes(catalog, cards, cardById)
    .map(n => [n.name, n.printings.map(p => p.set + (p.inDeck ? "*" : ""))]);

  ok("a reprinted card lists every set, marking the one the deck uses",
     notes([{card_id: "elsa_fab", quantity: 4}]),
     [["Elsa", ["The First Chapter", "Fabled*"]]]);
  ok("...and from the original's side the mark moves, not the list",
     notes([{card_id: "elsa_tfc", quantity: 4}]),
     [["Elsa", ["The First Chapter*", "Fabled"]]]);
  ok("base + Enchanted in one set is not a reprint, so Belle stays out",
     notes([{card_id: "belle_witw", quantity: 4}]), []);
  ok("a set's own prerelease promo is not a reprint either",
     notes([{card_id: "stitch_a", quantity: 4}]), []);
  ok("a deck holding BOTH printings marks both",
     notes([{card_id: "elsa_tfc", quantity: 2}, {card_id: "elsa_fab", quantity: 2}]),
     [["Elsa", ["The First Chapter*", "Fabled*"]]]);
  ok("cards are listed alphabetically, reprinted ones only",
     deckReprintNotes(catalog,
       [{card_id: "elsa_fab", quantity: 4}, {card_id: "belle_witw", quantity: 4},
        {card_id: "stitch_a", quantity: 4}], cardById).map(n => n.name),
     ["Elsa"]);
  ok("a card with a PROMO second printing is not a reprint — the live case that "
     + "put 138 extra cards in this list (Ariel - Spectacular Singer, TFC + "
     + "Curator's Collection)",
     notes([{card_id: "ariel_tfc", quantity: 4}]), []);
  ok("...not from the promo's side either",
     notes([{card_id: "ariel_promo", quantity: 4}]), []);
  ok("an unknown card_id is skipped, not thrown on",
     notes([{card_id: "nope", quantity: 4}]), []);
  const owning = (cards, own) => deckReprintNotes(catalog, cards, cardById, new Map(Object.entries(own)))
    .map(n => [n.name, n.printings.map(p => p.card_id + "=" + p.owned)]);
  ok("signed in, each printing carries how many you own",
     owning([{card_id: "elsa_fab", quantity: 4}], {elsa_tfc: 5}),
     [["Elsa", ["elsa_tfc=5", "elsa_fab=0"]]]);
  ok("a promo you OWN is listed: it can fill a slot, so its * needs a row",
     owning([{card_id: "ariel_tfc", quantity: 4}], {ariel_promo: 1}),
     [["Ariel", ["ariel_tfc=0", "ariel_promo=1"]]]);
  ok("...but owning only the printing the deck uses adds nothing",
     owning([{card_id: "ariel_tfc", quantity: 4}], {ariel_tfc: 4}), []);
  ok("a deck running base AND Enchanted lists them: one can fill the other's slot",
     owning([{card_id: "belle_witw", quantity: 2}, {card_id: "belle_ench", quantity: 2}], {belle_witw: 3}),
     [["Belle", ["belle_witw=3", "belle_ench=0"]]]);
  ok("empty deck", deckReprintNotes(catalog, [], cardById), []);
  ok("no catalog", deckReprintNotes(null, [{card_id: "elsa_fab", quantity: 4}], cardById), []);
}

// ── 12. Owned copies: any printing fills a slot, and no copy counts twice ──
{
  const cardById = {};
  for (const [id, name] of [["ink", "Strike a Good Match"], ["win", "Strike A Good Match"],
    ["elsa_a", "Elsa"], ["elsa_b", "Elsa"], ["belle", "Belle"]])
    cardById[id] = [{card_id: id, "Product Name": name}];
  const own = (cards, collection) => Object.fromEntries(Object.entries(
    deckOwnership(cards, cardById, deckOwnedIndex(collection, cardById)))
    .map(([k, r]) => [k, `${r.have}/${r.have + r.short}` + (r.other ? "*" + r.other : "")]));
  const c = (card_id, quantity, printing = "Normal") => ({card_id, printing, quantity});

  ok("the reported deck: 1 of this printing + 5 of another (spelled differently) is a playset",
     own([c("win", 4)], {"win:Normal": 1, "ink:Normal": 4, "ink:Cold Foil": 1}), {"win:Normal": "4/4*3"});
  ok("a full set of the deck's own printing gets no *",
     own([c("win", 4)], {"win:Normal": 4, "ink:Normal": 4}), {"win:Normal": "4/4"});
  ok("foils of the deck's own printing are not 'another printing'",
     own([c("ink", 4)], {"ink:Normal": 2, "ink:Cold Foil": 2}), {"ink:Normal": "4/4"});
  ok("still short after every printing",
     own([c("win", 4)], {"win:Normal": 1, "ink:Normal": 1}), {"win:Normal": "2/4*1"});
  ok("two printings in one deck share the pool instead of each claiming it",
     own([c("elsa_a", 2), c("elsa_b", 2)], {"elsa_a:Normal": 3}), {"elsa_a:Normal": "2/2", "elsa_b:Normal": "1/2*1"});
  ok("...and a later row's own copies are not borrowed by an earlier one",
     own([c("elsa_a", 2), c("elsa_b", 2)], {"elsa_b:Normal": 2}), {"elsa_a:Normal": "0/2", "elsa_b:Normal": "2/2"});
  ok("one card under two finishes does not count its copies twice",
     own([c("belle", 2), c("belle", 2, "Cold Foil")], {"belle:Normal": 2}), {"belle:Normal": "2/2", "belle:Cold Foil": "0/2"});
  ok("cards the catalog can't name never cover each other",
     own([c("x1", 1), c("x2", 1)], {"x1:Normal": 4}), {"x1:Normal": "1/1", "x2:Normal": "0/1"});
  ok("empty collection", own([c("belle", 4)], {}), {"belle:Normal": "0/4"});
}

console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
