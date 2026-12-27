// live/pklists.mjs: matching a Play Hub event to the Packs.Ink tournament that holds its lists.
//   node scripts/test_live_pklists.mjs
// Cases come from the real 12/18-12/20 weekend (Tampa ME1/ME2/CCQ, Conflux), checked on 12/21:
// ME1 matched 1,372 of 1,388 imported lists, ME2 21/21, Conflux 119/120, the CCQ (not imported) none.
import { pklistsRoute, loadPkLists, pickTournament, matchPlayers, handleKey, pkDeckUrl, nameTerms, listsByEvent } from "../live/pklists.mjs";

let passed = 0, failed = 0;
const check = (ok, msg) => { if (ok) passed++; else { failed++; console.log("FAIL  " + msg); } };
const P = s => new URLSearchParams(s);

// Route
check(pklistsRoute("/live-api/pklists", P("date=2026-12-19"))?.date === "2026-12-19", "route: a date");
check(pklistsRoute("/live-api/pklists", P("date=2026-12-19&junk=1"))?.date === "2026-12-19", "route: junk ignored");
check(pklistsRoute("/live-api/pklists", P("date=2026-13-45")) === null, "route: bad date refused");
check(pklistsRoute("/live-api/pklists", P("date=2019-01-01")) === null, "route: too old refused");
check(pklistsRoute("/live-api/pklists", P("date=2099-01-01")) === null, "route: far future refused");
check(pklistsRoute("/live-api/paper", P("date=2026-12-19")) === null, "route: other path");

// Event matching (names and sizes as they were)
const T = [
  { id: "me1", name: "DLC Tampa 2026 - Main Event 1", date: "2026-12-18", players: 1516, rows: [] },
  { id: "me2", name: "DLC Tampa 2026 - Main Event 2", date: "2026-12-19", players: 428, rows: [] },
  { id: "bj", name: "CCQ Beijing Kadu 2026", date: "2026-12-19", players: 65, rows: [] },
  { id: "cf", name: "Conflux Ink Clash - Hyperia City", date: "2026-12-20", players: 120, rows: [] },
];
const pick = (name, start, players) => (pickTournament(T, { name, start, players }) || {}).id || null;
check(pick("Disney Lorcana Challenge - Friday Main Event 1 Tampa", "2026-12-18T13:00:00Z", 1516) === "me1", "Tampa ME1");
check(pick("Disney Lorcana Challenge - Saturday - Main Event 2 Tampa", "2026-12-19T13:00:00Z", 428) === "me2", "Tampa ME2");
check(pick("Disney Lorcana Challenge Championship Qualifier (CCQ) - Infinity Constructed Tampa", "2026-12-19T13:00:00Z", 216) === null, "Tampa CCQ: not imported, no match");
check(pick("Conflux Ink Clash - Hyperia City Gent", "2026-12-20T09:00:00Z", 120) === "cf", "Conflux by name");
check(pick("Main Event 2 Tampa", "2026-12-19T13:00:00Z", 1516) !== "me1", "Main Event 2 never takes Main Event 1 for its size");
check(pick("Saturday Weekly", "2026-12-19T13:00:00Z", 64) === null, "a 64-player weekly is not the 65-player Beijing CCQ (no shared word, size not exact)");
check(pick("Whatever", "2026-12-20T09:00:00Z", 120) === "cf", "no shared word: exact size on the day still matches");
check(pickTournament([], { name: "x", start: "2026-12-19", players: 10 }) === null, "no candidates");

// DLC London 2026: Main Event 1 started on the Friday and is stored under Sunday, its finals day.
const L = [
  { id: "l1", name: "DLC London 2026 - Main Event 1", date: "2026-11-15", players: 1633, rows: [] },
  { id: "ursula", name: "DLC London 2026 - Villain Challenge: Ursula", date: "2026-11-15", players: 348, rows: [] },
  { id: "nosize", name: "DLC London 2026 - Side Event", date: "2026-11-15", players: null, rows: [] },
];
const pickL = (name, players, T2 = L) => (pickTournament(T2, { name, start: "2026-11-13T09:00:00+00:00", players }) || {}).id || null;
check(pickL("DLC London: Main Event 1", 1633) === "l1", "London ME1 is found under its finals day");
check(pickL("DLC London: Friday Side Event", 330) === null, "two days out, a shared city and a similar size are not enough");
check(pickL("Weekly 2026", 128, [{ id: "y", name: "Store Open 2026", date: "2026-11-14", players: 128, rows: [] }]) === null, "a shared year is not a shared word");
let asked = "";
await loadPkLists({ date: "2026-11-13" }, async q => { asked = q; return []; });
check(/event_date=gte\.2026-11-12&event_date=lte\.2026-11-15/.test(asked), "the lists of the day before to two days after are read");

// Player matching
check(handleKey("[OB] Chee-Hoo") === "cheehoo", "team tag and punctuation stripped");
check(handleKey("Kyle S (Villain)") === "kyles", "bracketed suffix stripped");
const rows = [{ name: "[OB] Chee-Hoo", deck: "d1" }, { name: "Twin", deck: "d2" }, { name: "twin", deck: "d3" }, { name: "Solo", deck: null }];
// "Real Name (Handle)" lists (Indianapolis), and two entrants on one handle (Ghent's two "Scar"s).
const paren = matchPlayers([{ uid: 1, name: "Zetnus" }, { uid: 2, name: "Scar", place: 1837 }, { uid: 3, name: "Scar", place: 79 }, { uid: 4, name: "Kim", place: 5 }, { uid: 5, name: "kim", place: 90 }],
  [{ name: "Cesar Acuna (Zetnus)", rank: 16, place: "Top 16", deck: "a" }, { name: "Scar", rank: 79, place: "79th", deck: "b" }, { name: "Kim", rank: 8, place: "Top 8", deck: "c" }]);
if (JSON.stringify([...paren].map(([u, r]) => [u, r.deck])) !== '[[1,"a"],[3,"b"],[4,"c"]]') { console.error("FAIL: handles in brackets / shared handles", [...paren]); process.exit(1); }
const m = matchPlayers([{ uid: 1, name: "Chee-Hoo" }, { uid: 2, name: "Twin" }, { uid: 3, name: "SOLO" }, { uid: 4, name: "Nobody" }], rows);
check(m.get(1)?.deck === "d1", "tagged handle matches the untagged Play Hub name");
check(!m.has(2), "two rows on one handle: ambiguous, neither used");
check(m.has(3) && m.get(3).deck === null, "a row without a deck still matches (inks only)");
check(!m.has(4), "unknown player unmatched");
// A changed or missing team prefix (London ME2's runner-up): only when the finish agrees.
const tag = (rows2, ps) => JSON.stringify([...matchPlayers(ps, rows2)].map(([u, r]) => [u, r.deck]));
const NAIJUL = [{ name: "HLC_Naijul", rank: 2, place: "2nd", deck: "n" }];
check(tag(NAIJUL, [{ uid: 1, name: "IKO_Naijul", place: 2 }]) === '[[1,"n"]]', "a player who changed teams keeps their list");
check(tag(NAIJUL, [{ uid: 1, name: "IKO_Naijul", place: 40 }]) === "[]", "same handle, another finish: not them");
check(tag(NAIJUL, [{ uid: 1, name: "IKO_Naijul", place: 2 }, { uid: 2, name: "Naijul", place: 90 }]) === "[]", "two players on one bare handle: neither");
check(pkDeckUrl({ deck: "abc", token: "t 1" }) === "/decks?deck=abc&token=t%201", "deck url with token");
check(pkDeckUrl({ deck: null }) === null, "no deck, no url");

// One player's lists across their events
check(nameTerms(["IHT_Alex Dane", "Alex Dane", "X"]).join() === "alex", "asks for the longest word of a handle: " + nameTerms(["IHT_Alex Dane", "Alex Dane", "X"]));
const row = (t, name, rank, n, fmt = "core", date = "2026-12-04") => ({ tournament_id: t, event_date: date, tournament_format: fmt, num_players: n, place: String(rank), place_rank: rank, player_name: name, deck_id: `${t}-${name}` });
const mine = (rows) => (listsByEvent([{ id: 1, date: "2026-12-04", place: 3, players: 38 }], ["IHT_Ada"], rows).get(1) || []).map(r => r.deck_id).join();
check(mine([row("c", "Ada", 3, 38)]) === "c-Ada", "the team prefix may be missing");
check(mine([row("i", "Ada", 3, 38, "infinity"), row("s", "Ada", 3, 38, "sealed"), row("c", "Ada", 3, 38)]) === "c-Ada,i-Ada,s-Ada", "one list per format, Core first (Worlds)");
check(mine([row("c", "Ada", 9, 38)]) === "" && mine([row("c", "Ada", 3, 60)]) === "" && mine([row("c", "Ada", 3, 38, "core", "2026-11-20")]) === "" && mine([row("c", "Bea", 3, 38)]) === "", "another finish, size, date or name: not theirs");

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
