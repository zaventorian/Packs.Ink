// test_coconut_legality.mjs — exercises checkDeckLegality against the real
// [Format Coconut] rules, plus regression guards that Core/Infinity are
// unchanged.
//
// Run: node scripts/test_coconut_legality.mjs
//
// There is no build step, so rather than importing we slice the module-scope
// declarations out of Index.html and eval them. That means renaming any of
// the sliced declarations breaks this test loudly (by design) — the slice
// markers are the contract.
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = fs.readFileSync(path.join(ROOT, "Index.html"), "utf8");

function slice(startRe, endRe, label){
  const s = SRC.search(startRe);
  if(s < 0) throw new Error(`start not found: ${label}`);
  const rest = SRC.slice(s);
  const e = rest.search(endRe);
  if(e < 0) throw new Error(`end not found: ${label}`);
  return rest.slice(0, e + rest.match(endRe)[0].length);
}

const parts = [
  `const SUPABASE_URL = "https://stub.invalid";`,
  // the page's translation layer, as it behaves in English
  `const _t = (s, v) => !v ? s : String(s).replace(/\\{(\\w+)\\}/g, (m, k) => (v[k] != null ? v[k] : m));`,
  `const _term = (kind, v) => v;`,
  slice(/^const SET_PARENT = \{/m, /^\};/m, "SET_PARENT"),
  slice(/^const MAINLINE_SETS = \[/m, /^\];/m, "MAINLINE_SETS"),
  // The "formats+coconut" span below runs as far as getFormat, and the reveal
  // reel's logic sits inside it (next to coconutFreshCards, which is the other
  // "what is new" rule). REVEAL_EXCLUDED_SETS reads this, so the slice needs it
  // — the eval is the whole span, not just the declarations this test asserts on.
  slice(/^const EXTRAS_SET_NAME = /m, /^const EXTRAS_SET_NAME = .*$/m, "EXTRAS_SET_NAME"),
  slice(/^const COCONUT_SET_NAME = /m, /^const COCONUT_SET_NAME = .*$/m, "COCONUT_SET_NAME"),
  slice(/^const QUEST_SETS = \[/m, /^const QUEST_RARITY = .*$/m, "QUEST_SETS"),
  slice(/^const SPECIAL_DECK_LIMITS = \{/m, /^const getFormat = .*$/m, "formats+coconut"),
  slice(/^function checkDeckLegality\(/m, /^\}/m, "checkDeckLegality"),
];

const mod = new Function(parts.join("\n\n") + `
  return {checkDeckLegality, COCONUT_CARDS, coconutDeckLimit, getCoconutCard,
          COCONUT_INK_LIMIT, computeCoreSets, getDeckLimit, cardFamilyKey,
          coconutFreshCards, coconutRowId, COCONUT_REVEAL_NEWS_DAYS,
          COCONUT_REVEAL_MAX_THUMBS, coconutInks, coconutInkLabel,
          isCardBanned, BANNED_CARDS};
`)();

const {checkDeckLegality, COCONUT_CARDS, coconutDeckLimit, getCoconutCard, cardFamilyKey,
       coconutFreshCards, coconutRowId, COCONUT_REVEAL_NEWS_DAYS,
       COCONUT_REVEAL_MAX_THUMBS, coconutInks, coconutInkLabel,
       isCardBanned, BANNED_CARDS} = mod;

// ── fixtures ──────────────────────────────────────────────────────────
// Minimal catalog rows keyed the way checkDeckLegality reads them.
const catalog = {};
const setsByProductName = {};
let idc = 0;
function card(productName, ink, set = "Wilds Unknown"){
  const id = `c${++idc}`;
  catalog[id] = [{"Product Name": productName, ink, inks: null, Set: set}];
  (setsByProductName[cardFamilyKey(productName)] ||= new Set()).add(set);
  return id;
}
// A distinct 1-of filler generator so decks reach 60 legally.
function filler(n, ink, set = "Wilds Unknown"){
  return Array.from({length: n}, (_, i) => ({card_id: card(`Filler ${ink} ${i} ${set}`, ink, set), quantity: 1}));
}

let pass = 0, fail = 0;
function check(label, got, want){
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? "  ok  " : "  FAIL"} ${label}`);
  if(!ok){ console.log(`        got  ${JSON.stringify(got)}`); console.log(`        want ${JSON.stringify(want)}`); fail++; }
  else pass++;
}

console.log("\n== data integrity ==");
// Cards land in waves during the beta, so the exact count is a tripwire: it
// fails on purpose when one is added, which is the prompt to check the rest of
// this block still describes the set. Beta 1 was 18, 3 per ink; Beta 2 opened
// with a 4th Steel leader, then a second wave (2026-09-17) added 6 more
// leaders — and EVERY ONE of the 6 is dual-ink (Zaven: "all new coconut
// leaders are dual ink"), the first dual-ink leaders Coconut has had. `ink`
// is the primary/first of the pair; `inks` carries both. Primary-ink counts:
// +2 Amber (Woody&Buzz, Madrigal), +2 Amethyst (Peter Pan&Tinker Bell,
// Aladdin&Genie), +1 Ruby (Belle&Beast), +1 Sapphire (Darkwing&Launchpad).
const COCONUT_INKS = ["Amber","Amethyst","Emerald","Ruby","Sapphire","Steel"];
check("31 Coconut cards", COCONUT_CARDS.length, 31);
// The durable half of the old "3 per ink" check. A typo'd ink ("Steal") would
// leave the card out of CoconutLeaderPicker entirely — it renders one group per
// canonical ink — and nothing else would notice.
check("every ink is canonical",
  [...new Set(COCONUT_CARDS.map(c=>c.ink))].sort(), [...COCONUT_INKS].sort());
// Same guard on the SECOND ink of a dual-ink leader — a typo there is invisible
// to every other check here (primary-ink checks never look at it).
check("every dual leader's second ink is canonical",
  COCONUT_CARDS.filter(c => Array.isArray(c.inks) && c.inks.length > 1)
    .every(c => c.inks.every(i => COCONUT_INKS.includes(i))), true);
check("every ink has a leader",
  COCONUT_INKS.every(i => COCONUT_CARDS.some(c => c.ink === i)), true);
check("per-ink counts (primary ink)", COCONUT_INKS.map(
  i => COCONUT_CARDS.filter(c=>c.ink===i).length), [6,6,4,5,6,4]);
check("slugs unique", new Set(COCONUT_CARDS.map(c=>c.slug)).size, 31);
check("collector numbers 1..31", COCONUT_CARDS.map(c=>c.cn).sort((a,b)=>a-b),
  Array.from({length:31},(_,i)=>i+1));
check("every associated name is '<name> - <version>' (or the bare name, for a card with no version)",
  COCONUT_CARDS.every(c => c.associated === (c.version ? `${c.name} - ${c.version}` : c.name)), true);

// ── dual-ink leaders (wave-2, 2026-09-17) ────────────────────────────────
console.log("\n== dual-ink leaders ==");
const DUAL_SLUGS = [
  "woody-buzz-lightyear-best-buddies", "the-madrigal-family-every-generation",
  "peter-pan-tinker-bell-fast-friends", "aladdin-genie-mischievous-pals",
  "belle-beast-certain-as-the-sun", "darkwing-duck-launchpad-st-canards-finest",
];
check("exactly 6 dual-ink leaders",
  COCONUT_CARDS.filter(c => Array.isArray(c.inks) && c.inks.length === 2).map(c=>c.slug).sort(),
  [...DUAL_SLUGS].sort());
check("no OTHER leader is dual-ink",
  COCONUT_CARDS.filter(c => !DUAL_SLUGS.includes(c.slug))
    .every(c => coconutInks(c).length === 1), true);
check("coconutInks falls back to [ink] for a single-ink leader",
  coconutInks(getCoconutCard("scar-finally-king")), ["Steel"]);
check("coconutInkLabel joins with '/'",
  coconutInkLabel(getCoconutCard("belle-beast-certain-as-the-sun")), "Ruby/Sapphire");

// The third-ink match now accepts EITHER of a dual leader's inks, not just
// the first — this is the actual rules effect, not just a display nicety.
{
  const coconut = "belle-beast-certain-as-the-sun"; // Ruby/Sapphire
  const deckSapphireOnly = { coconut_card: coconut, cards: filler(60, "Sapphire") };
  const r1 = checkDeckLegality(deckSapphireOnly, catalog, setsByProductName);
  check("Sapphire-only deck matches a Ruby/Sapphire leader via its SECOND ink",
    r1.issues.some(i => i.startsWith("No Ruby/Sapphire cards")), false);

  const deckNeither = {
    coconut_card: coconut,
    cards: filler(60, "Emerald"),
  };
  const r2 = checkDeckLegality(deckNeither, catalog, setsByProductName);
  check("a deck matching NEITHER of the leader's two inks is still flagged",
    r2.issues.some(i => i.startsWith("No Ruby/Sapphire cards")), true);
}

// ── home news tile ────────────────────────────────────────────────────
// A reveal is announced on the home news feed for COCONUT_REVEAL_NEWS_DAYS.
// Every way this breaks is SILENT — the tile just stops appearing, or starts
// announcing a card nobody has seen — so both directions are pinned.
console.log("\n== reveal news window ==");
const DAY = 864e5;
const dated = COCONUT_CARDS.filter(c => c.revealed);
check("at least one card carries a reveal date", dated.length > 0, true);
check("every reveal date is a real ISO day",
  dated.every(c => /^\d{4}-\d{2}-\d{2}$/.test(c.revealed)
                && Number.isFinite(Date.parse(c.revealed + "T00:00:00Z"))), true);

const vine = getCoconutCard("the-vine-towering-stalk");
const vineAt = (offsetDays) =>
  coconutFreshCards(Date.parse(vine.revealed + "T00:00:00Z") + offsetDays * DAY)
    .map(c => c.slug);
check("fresh on its reveal day", vineAt(0).includes("the-vine-towering-stalk"), true);
// Only the NEWEST reveal day is announced (2026-10-08): an older reveal inside the
// window yields to a newer one instead of stacking beside it.
check("an older reveal yields to a newer one inside its window",
  vineAt(COCONUT_REVEAL_NEWS_DAYS - 1).includes("the-vine-towering-stalk"), false);
const newestDay = dated.map(c => c.revealed).sort().pop();
const newestSlugs = dated.filter(c => c.revealed === newestDay).map(c => c.slug).sort();
const atNewest = (offsetDays) =>
  coconutFreshCards(Date.parse(newestDay + "T00:00:00Z") + offsetDays * DAY).map(c => c.slug).sort();
check("the newest reveal is announced alone, with its own day's cards",
  atNewest(0), newestSlugs);
check("the newest reveal is still announced just inside the window",
  atNewest(COCONUT_REVEAL_NEWS_DAYS - 1), newestSlugs);
check("the newest reveal goes stale once the window passes",
  atNewest(COCONUT_REVEAL_NEWS_DAYS + 1).length, 0);
check("stale once the window passes",
  vineAt(COCONUT_REVEAL_NEWS_DAYS + 1).includes("the-vine-towering-stalk"), false);
// The guard against a typo'd year announcing a card nobody has seen.
check("a reveal in the future is not announced", vineAt(-1).includes("the-vine-towering-stalk"), false);
// Beta 1 shipped as one PDF with no reveal day, so it must never fire this.
check("undated Beta 1 cards never announce",
  coconutFreshCards(Date.parse("2026-01-01T00:00:00Z")).length, 0);
check("newest first",
  coconutFreshCards(Date.now()).every((c, i, a) => i === 0 || a[i-1].revealed >= c.revealed), true);

// The home tile checks the row reached `raw` by this id, and transformSupabaseData
// mints it. A drifted prefix fails silently, so one accessor builds both.
check("coconutRowId matches the documented shape",
  coconutRowId("the-vine-towering-stalk"), "coconut::the-vine-towering-stalk");
check("the catalog transform mints the id through it",
  /"card_id":\s*coconutRowId\(cc\.slug\)/.test(SRC), true);
// Exactly one occurrence: the accessor's own body. A second is a call site
// that went around it, which is the drift this guards.
check("nothing else builds the prefix by hand",
  (SRC.match(/`coconut::\$\{/g) || []).length, 1);
// "Dated things first": the reveal is news with an end date, the format notice
// is the standing one. Ordering is just push order, so nothing else catches a
// swap.
check("the reveal tile is pushed above the standing Format tile",
  SRC.indexOf('key="coconut-new"') < SRC.indexOf('key="coconut"')
  && SRC.indexOf('key="coconut-new"') > 0, true);

console.log("\n== copy limits ==");
const nick = getCoconutCard("nick-wilde-wily-fox");
const moana = getCoconutCard("moana-curious-explorer");
check("leader card gets 4", coconutDeckLimit(moana, "Moana - Curious Explorer"), 4);
check("anything else gets 1", coconutDeckLimit(moana, "Pawpsicle"), 1);
check("Nick Wilde grants Pawpsicle 4", coconutDeckLimit(nick, "Pawpsicle"), 4);
check("Nick Wilde still 1-of others", coconutDeckLimit(nick, "Moana - Curious Explorer"), 1);
check("no leader falls back to normal 4", coconutDeckLimit(null, "Whatever - Thing"), 4);
check("no leader honours SPECIAL_DECK_LIMITS", coconutDeckLimit(null, "Microbots"), Infinity);
// Ruling: a card whose OWN text bypasses the 4-copy cap also beats Coconut's
// 1-of default. Card text > format default.
check("Microbots stays unlimited under Coconut", coconutDeckLimit(moana, "Microbots"), Infinity);
check("Dalmatian Puppy stays 99 under Coconut",
  coconutDeckLimit(moana, "Dalmatian Puppy - Tail Wagger"), 99);
check("leader still outranks nothing it collides with",
  coconutDeckLimit(moana, "Moana - Curious Explorer"), 4);

console.log("\n== coconut deck validation ==");
// Legal: 4x Moana leader + 56 distinct Sapphire 1-ofs = 60.
const moanaId = card("Moana - Curious Explorer", "Sapphire");
const legal = {coconut_card:"moana-curious-explorer",
  cards:[{card_id:moanaId, quantity:4}, ...filler(56, "Sapphire")]};
let r = checkDeckLegality(legal, catalog, setsByProductName);
check("legal coconut deck -> format coconut", r.format, "coconut");
check("legal coconut deck -> no issues", r.issues, []);
check("result exposes the leader", r.coconut?.slug, "moana-curious-explorer");

check("legal coconut deck -> legal flag", r.legal, true);

// WARN-ONLY is deliberate (see checkDeckLegality): a rule-breaking Coconut deck
// keeps format "coconut" and reports issues, rather than collapsing to
// "invalid". People build lists with placeholders for cards that aren't in the
// catalog yet, and those decks must keep the leader showcase + poster.
console.log("\n== warn-only, not blocked ==");
const dupId = card("Some Rare - Thing", "Sapphire");
r = checkDeckLegality({coconut_card:"moana-curious-explorer",
  cards:[{card_id:moanaId, quantity:4}, {card_id:dupId, quantity:2}, ...filler(54,"Sapphire")]},
  catalog, setsByProductName);
check("2-of a non-leader still reads coconut", r.format, "coconut");
check("...but is flagged not-legal", r.legal, false);
check("...and says limit is 1", r.issues.some(s=>/limit is 1$/.test(s)), true);

// 5 of the leader exceeds its own allowance.
r = checkDeckLegality({coconut_card:"moana-curious-explorer",
  cards:[{card_id:moanaId, quantity:5}, ...filler(55,"Sapphire")]}, catalog, setsByProductName);
check("5-of the leader warns", r.issues.some(s=>/limit is 4$/.test(s)), true);
check("...and keeps the format", r.format, "coconut");

// 3 inks legal when one matches the leader.
r = checkDeckLegality({coconut_card:"moana-curious-explorer",
  cards:[{card_id:moanaId, quantity:4}, ...filler(20,"Sapphire"), ...filler(18,"Amber"), ...filler(18,"Steel")]},
  catalog, setsByProductName);
check("3 inks incl. leader ink is legal", r.format, "coconut");

// 4 inks illegal.
r = checkDeckLegality({coconut_card:"moana-curious-explorer",
  cards:[{card_id:moanaId, quantity:4}, ...filler(14,"Sapphire"), ...filler(14,"Amber"),
         ...filler(14,"Steel"), ...filler(14,"Ruby")]}, catalog, setsByProductName);
check("4 inks illegal", r.issues.some(s=>/limit is 3$/.test(s)), true);

// 3 inks but none is the leader's ink.
r = checkDeckLegality({coconut_card:"moana-curious-explorer",
  cards:[...filler(20,"Amber"), ...filler(20,"Steel"), ...filler(20,"Ruby")]},
  catalog, setsByProductName);
check("missing leader ink flagged", r.issues.some(s=>/No Sapphire cards/.test(s)), true);

// Empty deck should NOT nag about the leader ink.
r = checkDeckLegality({coconut_card:"moana-curious-explorer", cards:[]}, catalog, setsByProductName);
check("empty deck: only the 60-card issue", r.issues, ["0 / 60 cards — need 60 more"]);

// Nick Wilde's Pawpsicle exception end-to-end.
const nickId = card("Nick Wilde - Wily Fox", "Sapphire");
const pawpId = card("Pawpsicle", "Sapphire");
r = checkDeckLegality({coconut_card:"nick-wilde-wily-fox",
  cards:[{card_id:nickId, quantity:4}, {card_id:pawpId, quantity:4}, ...filler(52,"Sapphire")]},
  catalog, setsByProductName);
check("Nick Wilde + 4x Pawpsicle is legal", r.format, "coconut");
// Same 4x Pawpsicle under a different leader must warn.
r = checkDeckLegality({coconut_card:"moana-curious-explorer",
  cards:[{card_id:moanaId, quantity:4}, {card_id:pawpId, quantity:4}, ...filler(52,"Sapphire")]},
  catalog, setsByProductName);
check("4x Pawpsicle under Moana is flagged", r.legal, false);
check("...limit reported as 1", r.issues.some(s=>/4× Pawpsicle .* limit is 1$/.test(s)), true);

// Unknown slug must not silently become Infinity and re-permit 4-ofs.
r = checkDeckLegality({coconut_card:"not-a-real-leader",
  cards:[...filler(60,"Sapphire")]}, catalog, setsByProductName);
check("unknown slug stays coconut", r.format, "coconut");
check("unknown slug -> not legal", r.legal, false);
check("unknown slug -> named issue", r.issues.some(s=>/Unknown Coconut card/.test(s)), true);

console.log("\n== non-coconut decks unchanged ==");
const oldCard = card("Old Thing - Ancient", "Amber", "The First Chapter");
r = checkDeckLegality({cards:[{card_id:oldCard, quantity:4}, ...filler(56,"Amber","The First Chapter")]},
  catalog, setsByProductName);
check("4-of still legal without a leader", r.format, "infinity");
const newCard = card("New Thing - Fresh", "Amber", "Wilds Unknown");
r = checkDeckLegality({cards:[{card_id:newCard, quantity:4}, ...filler(56,"Amber","Wilds Unknown")]},
  catalog, setsByProductName);
check("modern deck still derives core", r.format, "core");
r = checkDeckLegality({cards:[...filler(20,"Amber"), ...filler(20,"Steel"), ...filler(20,"Ruby")]},
  catalog, setsByProductName);
check("3 inks still illegal without a leader", r.issues.some(s=>/limit is 2$/.test(s)), true);
check("no leader -> coconut is null", r.coconut, null);
// Core/Infinity keep collapsing to "invalid" — warn-only is scoped to the
// declared format, where the leader gives the deck an identity to preserve.
check("no leader -> broken deck still 'invalid'", r.format, "invalid");

// ── the ban list (2026-12-11) ─────────────────────────────────────────────
// disneylorcana.com's list as of Nov 3, 2026. The names are the tripwire: a
// change here is the prompt to re-read the official page.
console.log("\n== ban list ==");
check("the official list, with the day each ban took effect", BANNED_CARDS, {
  core:     {"My Adventure Book": "2026-11-03"},
  infinity: {"Hiram Flaversham - Toymaker": "2026-03-26"},
  coconut:  {"Bend to My Will": "2026-11-03"},
});
check("matched like every other 'same card' question (case, spacing)", isCardBanned("core", "my  adventure book"), true);
check("a ban is per format", isCardBanned("infinity", "My Adventure Book"), false);
check("the other Hiram is not the banned one", isCardBanned("infinity", "Hiram Flaversham - Intrigued Inventor"), false);
check("a format with no list bans nothing", isCardBanned("japan", "My Adventure Book"), false);
{
  const book = card("My Adventure Book", "Amber", "Attack of the Vine!");
  const deck = {cards:[{card_id:book, quantity:4}, ...filler(56,"Amber","Wilds Unknown")]};
  let b = checkDeckLegality(deck, catalog, setsByProductName);
  check("a Core-banned card moves the deck to Infinity", b.format, "infinity");
  check("...which is still a legal deck", [b.legal, b.issues], [true, []]);
  check("...and the result says which card did it", b.coreBanned, ["My Adventure Book"]);
  // The 41 tournament lists that ran it between its release and the ban.
  b = checkDeckLegality(deck, catalog, setsByProductName, "core", "2026-10-31");
  check("an event before the ban still reads Core", [b.format, b.coreBanned], ["core", []]);
  check("the day before the ban is Core", checkDeckLegality(deck, catalog, setsByProductName, "core", "2026-11-02").format, "core");
  check("the day of the ban is not", checkDeckLegality(deck, catalog, setsByProductName, "core", "2026-11-03").format, "infinity");
  check("a Super Sealed event is still not held to constructed rules",
    checkDeckLegality(deck, catalog, setsByProductName, "sealed", "2026-12-01").format, "sealed");

  const hiram = card("Hiram Flaversham - Toymaker", "Sapphire", "Rise of the Floodborn");
  const hdeck = {cards:[{card_id:hiram, quantity:4}, ...filler(56,"Sapphire","Wilds Unknown")]};
  b = checkDeckLegality(hdeck, catalog, setsByProductName);
  check("an Infinity-banned card leaves no legal format", b.format, "invalid");
  check("...and names the card", b.issues, ["Hiram Flaversham - Toymaker is banned in Infinity"]);
  check("before his ban he was Infinity-legal",
    checkDeckLegality(hdeck, catalog, setsByProductName, "infinity", "2026-03-25").format, "infinity");

  const bend = card("Bend to My Will", "Sapphire", "Azurite Sea");
  const cdeck = {coconut_card:"moana-curious-explorer",
    cards:[{card_id:moanaId, quantity:4}, {card_id:bend, quantity:1}, ...filler(55, "Sapphire")]};
  b = checkDeckLegality(cdeck, catalog, setsByProductName);
  check("a Coconut ban warns, and the deck stays Coconut", [b.format, b.legal], ["coconut", false]);
  check("...naming the card and the format", b.issues, ["Bend to My Will is banned in Format Coconut"]);
  b = checkDeckLegality({cards:[{card_id:bend, quantity:4}, ...filler(56,"Sapphire","Wilds Unknown")]}, catalog, setsByProductName);
  check("the Coconut ban does not reach a constructed deck", [b.format, b.issues], ["infinity", []]);
  b = checkDeckLegality({coconut_card:"moana-curious-explorer",
    cards:[{card_id:moanaId, quantity:4}, {card_id:book, quantity:1}, ...filler(55, "Sapphire")]}, catalog, setsByProductName);
  check("nor a Core ban a Coconut deck", b.issues.filter(s => /banned/.test(s)), []);
}
// The card filters read the same list.
check("the typed legality filter drops banned cards",
  /isCardBanned\(parsed\.filters\.legality === "corenext" \? "core" : parsed\.filters\.legality, row\["Product Name"\]\)/.test(SRC), true);
check("the chip legality filter drops banned cards",
  /isCardBanned\(f\.legality === "corenext" \? "core" : f\.legality, row\["Product Name"\]\)/.test(SRC), true);

// Lorcast spells some cards differently across printings — "HeiHei" / "Heihei",
// a curly apostrophe on one and a straight one on the next (12 cards live,
// 2026-09-26). They are one card: the 4-of cap is shared, and a rotated
// printing is Core-legal through a reprint however the reprint is spelled.
console.log("\n== one card, two spellings ==");
check("family key folds case", cardFamilyKey("HeiHei - Bumbling Rooster"), cardFamilyKey("Heihei - Bumbling Rooster"));
check("family key folds curly apostrophes", cardFamilyKey("Ursula\u2019s Lair - Eye of the Storm"),
  cardFamilyKey("Ursula's Lair - Eye of the Storm"));
check("family key keeps different cards apart", cardFamilyKey("HeiHei - Boat Snack") === cardFamilyKey("HeiHei - Bumbling Rooster"), false);
const heiOld = card("HeiHei - Bumbling Rooster", "Amber", "The First Chapter");
const heiNew = card("Heihei - Bumbling Rooster", "Amber", "Wilds Unknown");
r = checkDeckLegality({cards:[{card_id:heiOld, quantity:4}, {card_id:heiNew, quantity:1}, ...filler(55,"Amber","Wilds Unknown")]},
  catalog, setsByProductName);
check("4 + 1 across two spellings is 5 copies", r.issues.some(s=>/^5× HeiHei - Bumbling Rooster — limit is 4$/.test(s)), true);
r = checkDeckLegality({cards:[{card_id:heiOld, quantity:4}, ...filler(56,"Amber","Wilds Unknown")]},
  catalog, setsByProductName);
check("rotated printing is Core through a differently-spelled reprint", r.format, "core");

// ── the reveal tile's card art ────────────────────────────────────────
// The tile pictures the card it announces. Every failure here is SILENT —
// a broken-image icon in the feed, or art that loads on screen and then
// comes back blank on a canvas — so each one is pinned.
console.log("\n== reveal tile art ==");
const CSS = fs.readFileSync(path.join(ROOT, "styles.css"), "utf8");
const tile = SRC.slice(SRC.indexOf('key="coconut-new"'), SRC.indexOf('key="coconut"'));
check("the reveal tile pictures the card", /class="home-news-cards"/.test(tile), true);
// ⚠ The FULL card, not the 52px character crop it used to show (2026-09-15) —
// a reveal is about what the card looks like. The crop still exists and is
// still right for chips; it is just not what this tile is for.
check("it uses the full card render", /src=\$\{coconutArtUrl\(/.test(tile), true);
check("it caps how many it pictures",
  /slice\(0,\s*COCONUT_REVEAL_MAX_THUMBS\)/.test(tile), true);
// ⚠ Still a CEILING, just a higher one (3 -> 8, 2026-09-20). A weekly Beta
// cadence has put seven reveals inside one 14-day window, and "have all 7
// smaller but visible" on desktop is the ask — but this must stay bounded, or
// a freak run of announcements turns the rail into a wall of thumbnails.
check("the cap is bounded", COCONUT_REVEAL_MAX_THUMBS >= 1 && COCONUT_REVEAL_MAX_THUMBS <= 10, true);
// ⚠ And it is DESKTOP-only: the row is display:none below 1100px, which is
// the half of the change that keeps a phone's tile short. Losing this rule
// puts seven cards back on the surface they were removed from.
check("the cards row is hidden on mobile",
  /@media \(max-width:1100px\)\{\s*\.home-news-cards\{display:none;?\}\s*\}/.test(CSS), true);
// ⚠ The documented Chrome trap: a no-cors response for this URL is cached
// separately, and a later canvas-bound request for the SAME url reuses it and
// fails with naturalWidth 0. Every <img> on coconut art carries this, even the
// ones that never touch a canvas.
check("the art is requested with CORS", /crossOrigin="anonymous"/.test(tile), true);
// ⚠ A Beta 1.1 re-render rewrites the card's RULES TEXT at the same bucket
// path, and packsink-img-v1 survives deploys — so without the rev an existing
// visitor keeps the pre-rebalance wording forever. It was on the thumb (the
// crop least likely to change) and missing from the full card (the only one
// that shows the text), which is exactly backwards.
check("the full art carries the cache-bust rev",
  /const coconutArtUrl[\s\S]{0,240}?COCONUT_ART_REV\[cn\]/.test(SRC), true);
// Art is uploaded separately from the card entry, so "no photo yet" is a real
// steady state that recurs with every weekly Beta card. ⚠ It is the BUTTON that
// hides, not the <img>: hiding the image alone leaves an empty bordered box
// that is still a click target.
check("a missing render hides its whole button",
  /closest\("button"\)[\s\S]{0,40}hidden\s*=\s*true/.test(tile), true);
check("[hidden] beats the card's own display:block",
  /\.home-news-card\[hidden\]\{display:none;?\}/.test(CSS), true);
check("the row collapses when every render failed",
  /\.home-news-cards:not\(:has\(\.home-news-card:not\(\[hidden\]\)\)\)\{display:none;?\}/.test(CSS), true);
// ⚠ There is STILL a floor, it is just no longer 96px. The old number came
// from "below ~96px a grayscale beta render stops reading as a card", which
// was written when at most three showed; seven at 96px is 700px inside a 240px
// rail, so the rail's cards are now frankly thumbnails and the floor only has
// to stop them collapsing to nothing. The phone, which is where a too-small
// card would actually mislead, shows none at all.
// The floor now lives in the GRID TRACK rather than on the card. They stopped
// being flex items on 2026-09-21: with flex-grow a last row holding fewer cards
// split the same width between fewer of them, so seven rendered as five small
// over two big ("make these cards all same size", Zaven). Equal tracks cannot.
check("the card still has a min-width floor",
  /\.home-news-cards\{[^}]*minmax\((\d+)px/.test(CSS)
    && Number(/\.home-news-cards\{[^}]*minmax\((\d+)px/.exec(CSS)[1]) >= 40, true);
// ⚠ The flex version needed `flex-wrap:wrap` or every card squeezed onto one
// line. A grid cannot squeeze — it has N columns and the rest wrap by
// construction — so what has to be guarded instead is that N stays BOUNDED:
// an unbounded count is the same failure in a new shape (eight cards on one
// line at 25px each). The tile halves the count, capped at 4.
check("the row cannot squeeze onto one line",
  /grid-template-columns:repeat\(var\(--news-cols,\s*\d+\)/.test(CSS), true);
check("and the column count is capped",
  /--news-cols"?:[\s\S]{0,40}?Math\.min\(4,/.test(SRC), true);

// Two click targets, and BOTH land on the Coconut-filtered Cards page with the
// card open (Zaven, 2026-09-15). The art used to call openCardsWithSearch, which
// opens the card against the UNFILTERED catalog - so a click from a tile headed
// "New Coconut card" dropped you on the whole 5,900-row browse with one card
// open and the format you came for nowhere in sight. Pinned in both directions:
// the art must reach the filtered page, and it must not go back to the
// unfiltered one, which is the half that fails silently.
check("the art opens that card on the Coconut page",
  /openCardsFilteredBySet\(COCONUT_SET_NAME,\s*coconutRowId\(c\.slug\)\)/.test(tile), true);
check("the art does not open the unfiltered catalog",
  /openCardsWithSearch\(/.test(tile), false);
check("the title opens the set with the card already open",
  /openCardsFilteredBySet\(COCONUT_SET_NAME,\s*coconutRowId\(/.test(tile), true);
// ⚠ A nested button's stopPropagation does NOT cancel the anchor's own default
// navigation — without navCapture, clicking the art ALSO navigates the tile.
check("the tile guards its nested button", /onClickCapture=\$\{navCapture\}/.test(tile), true);
// ⚠ And the Cards view has to be able to open a card with no pid, or both of
// the above land on the tab with nothing open. Every Coconut row has none.
// ?card= resolves by card_id (2026-10-06), which needs no pid at all; a pid
// lookup is exactly what could not find these rows.
check("a pid-less card can be grouped for the modal",
  /const groupFromCardParam[\s\S]{0,1200}groupCards\(rawData\.filter\(r => r\.card_id === id\)\)/.test(SRC), true);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
