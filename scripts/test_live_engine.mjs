// Guards for /live (live/engine.mjs + live/rph.mjs). Run: node scripts/test_live_engine.mjs
//
// 1. Our Swiss standings reproduce RPH's own tiebreakers exactly (two anonymised real events:
//    DLC Tampa's CCQ and DLC London's Main Event 2). The rules this pins were found the hard
//    way: RPH floors MW%/GW% at 0.33 (not 1/3), counts byes in an opponent's record, and
//    scores a one-player "no opponent" match as a played loss.
// 2. The archetype rules are the same list as Index.html's TOURNEY_ARCHETYPES.
// 3. The /live-api router only answers its own shapes (no open proxy to RPH).
// 4. Small invariants: match result mapping, cut odds once the Swiss is over, meta sums.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  buildModel, standings, cutLine, cutOdds, metaTable, matchupMatrix, bestOfPairs, bracket,
  recordBuckets, ARCHETYPES, classifyDeck,
  champion, cardStats, finalOrder, titleOdds, deckSummary, eloByRound, deckPlace,
} from "../live/engine.mjs";
import { route, slimMatch, inkPairKey, rphImage, isRunning, slimListedEvent, betweenPhases } from "../live/rph.mjs";
import { paperRoute, paperMeta, paperQueryFor } from "../live/paper.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let fails = 0;
const ok = (c, msg) => { if (!c) { fails++; console.error("FAIL", msg); } };

for (const f of ["ccq_1325866.json", "me2_1254365.json"]) {
  const data = JSON.parse(readFileSync(join(root, "live/test/fixtures", f), "utf8"));
  const m = buildModel(data);
  const last = m.swissRounds[m.swissRounds.length - 1].g;
  const st = standings(m, { through: last, provisional: false });
  const ours = new Map(st.map(s => [s.uid, s]));
  let bad = 0;
  for (const [uid, , pts, omw, gw, ogw] of data.official.rows) {
    const s = ours.get(uid);
    if (!s) { bad++; continue; }
    if (s.pts !== pts || Math.abs(s.omw - omw) > 1e-6 || Math.abs(s.gwp - gw) > 1e-6 || Math.abs(s.ogw - ogw) > 1e-6) {
      if (bad++ < 3) console.error(`  ${f} uid ${uid}: ours ${s.pts}/${s.omw}/${s.gwp}/${s.ogw} rph ${pts}/${omw}/${gw}/${ogw}`);
    }
  }
  ok(bad === 0, `${f}: ${bad} players whose points or tiebreakers differ from RPH`);
  const off = [...data.official.rows].sort((a, b) => a[1] - b[1]).slice(0, 32).map(r => r[0]).join();
  ok(st.slice(0, 32).map(s => s.uid).join() === off, `${f}: top 32 order differs from RPH`);

  // After the last Swiss round, cut odds are certainties that agree with the standings.
  const odds = cutOdds(m, { cut: 8, sims: 20 });
  const top8 = new Set(st.slice(0, 8).map(s => s.uid));
  let wrong = 0;
  for (const [uid, p] of odds.odds) if ((p === 1) !== top8.has(uid) || (p !== 0 && p !== 1)) wrong++;
  ok(wrong === 0, `${f}: cut odds after the Swiss should be exactly the top 8 (${wrong} wrong)`);

  const cl = cutLine(st, 8);
  ok(cl && cl.above + cl.spotsOnLine === 8, `${f}: cut line arithmetic`);
  const meta = metaTable(m);
  ok(meta.rows.reduce((a, r) => a + r.players, 0) === meta.known, `${f}: meta player counts sum to the known field`);
  const mx = matchupMatrix(m);
  for (const a in mx) for (const b in mx[a]) {
    const x = mx[a][b], y = (mx[b] || {})[a];
    ok(y && x.w === y.l && x.l === y.w && x.d === y.d, `${f}: matchup ${a} vs ${b} is not the mirror of ${b} vs ${a}`);
  }
  ok(recordBuckets(m).reduce((a, b) => a + b.n, 0) > 0, `${f}: record buckets empty`);
  ok(bestOfPairs(m).length === new Set([...m.players.values()].map(p => p.pair).filter(Boolean)).size, `${f}: best-of one per pair`);
  if (m.cutRounds.length) ok(bracket(m).at(-1).label === "Final", `${f}: last cut round is the Final`);
}

// Archetype rules match Index.html.
{
  const src = readFileSync(join(root, "Index.html"), "utf8");
  const block = src.slice(src.indexOf("const TOURNEY_ARCHETYPES = {"), src.indexOf("const tourneyArchetypesApply"));
  const rules = [...block.matchAll(/\["([^"]+)", "([^"]+)", "([^"]+)"\]/g)].map(x => x.slice(1, 4).join("|"));
  ok(rules.length > 5 && rules.join("\n") === ARCHETYPES.rules.map(r => r.join("|")).join("\n"),
    "live/engine.mjs ARCHETYPES.rules differ from Index.html TOURNEY_ARCHETYPES (update both)");
  for (const k of ["format", "since", "until"]) {
    const v = (block.match(new RegExp(`${k}: "([^"]+)"`)) || [])[1];
    ok(v === ARCHETYPES[k], `ARCHETYPES.${k} differs from Index.html (${v} vs ${ARCHETYPES[k]})`);
  }
  const deck = { cards: [["Circle of Life", "", 2, ["amber"]], ["Tinker Bell", "Giant Fairy", 4, ["emerald"]]] };
  ok(classifyDeck(deck, "2026-12-18", "Core Constructed").archetype === "Songs", "classifyDeck Songs (Circle of Life)");
  ok(classifyDeck({ cards: [["A", "", 4, ["amber"]], ["B", "", 4, ["steel"]], ["C", "", 4, ["ruby"]]] }, "2026-12-18", "Core Constructed").pair === "", "a list of three inks has no pair");
  ok(classifyDeck(deck, "2026-10-01", "Core Constructed").archetype === null, "classifyDeck outside the rule window");
}

// Router: only its own shapes.
ok(route("/live-api/event/1323660")?.kind === "event", "route event");
ok(route("/live-api/round/1643098")?.kind === "round", "route round");
ok(route("/live-api/deck/7aaca258-7aa3-4b10-bfb5-3d6dd1d52907")?.kind === "deck", "route deck");
for (const bad of ["/live-api/event/../users", "/live-api/rph/anything", "/live-api/deck/not-a-uuid",
  "/live-api/event/12345678901", "/live-api/", "/live-api/events/1"]) ok(route(bad) === null, `route should refuse ${bad}`);

// Search / batch decks: strict input, nothing else gets through to RPH's query string.
{
  const sp = q => new URLSearchParams(q);
  ok(route("/live-api/search", sp("q=Pastimes"))?.kind === "search", "route search");
  ok(route("/live-api/search", sp("q=Pastimes&from=2026-12-17&to=2026-12-21"))?.from === "2026-12-17", "route search dates");
  for (const bad of ["q=ab", "q=a%26b%3Dc&x", "q=Pastimes&from=yesterday", "q=" + "x".repeat(61), "q=x%3Fpage%3D2", "q=%23hash"])
    ok(route("/live-api/search", sp(bad)) === null, `search should refuse ${bad}`);
  const u = "7aaca258-7aa3-4b10-bfb5-3d6dd1d52907";
  ok(route(`/live-api/decks/${u},${u}`)?.ids.length === 2, "route decks batch");
  ok(route(`/live-api/decks/${Array(31).fill(u).join(",")}`) === null, "decks batch capped at 30");
  ok(route("/live-api/recent")?.kind === "recent", "route recent");
}

// Cut rounds are named by players seated, because RPH lists a cut round only once it is paired.
{
  const fx = JSON.parse(readFileSync(join(root, "live/test/fixtures", "ccq_1325866.json"), "utf8"));
  const ev = structuredClone(fx.event);
  const cut = ev.phases.find(p => p.type === "cut");
  const first = cut.rounds[0];
  cut.rounds = [first]; // only the quarterfinals listed so far
  const m = buildModel({ event: ev, regs: fx.regs, rounds: { [first.id]: fx.rounds[first.id] } });
  ok(bracket(m)[0].label === "Quarterfinals", `lazily listed first cut round reads Quarterfinals, got ${bracket(m)[0].label}`);
  ok(champion(m) === null, "no champion while only the quarterfinals are listed");
  const full = buildModel(fx);
  const fin = bracket(full).at(-1).matches[0];
  ok(champion(full) != null && champion(full) === (fin.res === "a" ? fin.a : fin.b), "champion = winner of the final");
}

// Mid-round states, built from the London ME2 fixture (found by an independent review, 12/20).
{
  const data = JSON.parse(readFileSync(join(root, "live/test/fixtures", "me2_1254365.json"), "utf8"));
  const real = buildModel(data);
  const realNs = [...real.players.values()].filter(p => p.noShow).length;
  // Round 2 paired, nothing reported: losing round 1 does not make you a no-show.
  const r2 = structuredClone(data);
  const ph = r2.event.phases[0];
  for (const k of Object.keys(r2.rounds)) if (k !== String(ph.rounds[0].id) && k !== String(ph.rounds[1].id)) delete r2.rounds[k];
  r2.rounds[ph.rounds[1].id].matches = r2.rounds[ph.rounds[1].id].matches.map(x => { x = [...x]; if (x[7] !== "y" && x[7] !== "n") x[7] = "p"; return x; });
  const mid = buildModel(r2);
  const ns = [...mid.players.values()].filter(p => p.noShow).length;
  ok(ns <= realNs, `no-shows while round 2 is pending: ${ns} (whole event: ${realNs})`);
  // Day 2 round 1 paired, pending: Day 1 eliminations get no cut odds.
  const d2 = structuredClone(data);
  const ph2 = d2.event.phases[1];
  const [g9, g10, g11] = ph2.rounds.map(r => r.id);
  delete d2.rounds[g10]; delete d2.rounds[g11];
  d2.rounds[g9].matches = d2.rounds[g9].matches.map(x => { x = [...x]; if (x[7] !== "y" && x[7] !== "n") x[7] = "p"; return x; });
  ph2.rounds[0].status = "IN_PROGRESS"; ph2.rounds[1].status = "UPCOMING"; ph2.rounds[2].status = "UPCOMING";
  const dm = buildModel(d2);
  const od = cutOdds(dm, { cut: 32, sims: 60 });
  const outs = [...dm.players.values()].filter(p => !p.hist.some(h => h.g === dm.swissRounds[8].g));
  const leak = outs.filter(p => (od.odds.get(p.uid) || 0) > 0).length;
  ok(outs.length > 200 && leak === 0, `Day 1 eliminations with cut odds once Day 2 is paired: ${leak} of ${outs.length}`);
}

// Card stats: a reprint (same card, two set rows in one list) is one card in one deck.
{
  const fx = JSON.parse(readFileSync(join(root, "live/test/fixtures", "ccq_1325866.json"), "utf8"));
  const m0 = buildModel(fx);
  const ps = [...m0.players.values()].filter(p => !p.noShow && p.hist.some(h => h.res !== "P")).slice(0, 4);
  const decks = {};
  ps.forEach((p, i) => { p.deck = "d" + i; decks["d" + i] = { cards: [["Tipo", "Growing Son", 2, "", 2, "Character", "5", "1"], ["Tipo", "Growing Son", 2, "", 2, "Character", "9", "1"]] }; });
  const cs = cardStats(m0, decks);
  const rows = cs.rows || cs;
  const tipo = (Array.isArray(rows) ? rows : [...rows.values()]).find(c => c.name === "Tipo");
  ok(tipo && tipo.decks === 4 && tipo.copies === 16, `reprint rows merge per deck: decks ${tipo && tipo.decks}, copies ${tipo && tipo.copies}`);
}

// "Live now" means running, not RPH's inProgress flag (stores leave events open for days, and
// the hub silently filled with them: 65 "live" on 12/20, most idle 30-90 h).
{
  const now = Date.parse("2026-12-20T20:00:00Z");
  const ev = (start, timer, upd) => slimListedEvent({ id: 1, name: "x", start_datetime: start, timer_end_datetime: timer, updated_at: upd });
  ok(isRunning(ev("2026-12-20T15:00:00Z", "2026-12-20T19:10:00Z", "2026-12-20T18:00:00Z"), now), "running: round clock 50 min ago");
  ok(!isRunning(ev("2026-12-17T15:00:00Z", "2026-12-17T20:00:00Z", "2026-12-17T21:00:00Z"), now), "idle: last clock 3 days ago");
  ok(isRunning(ev("2026-12-20T18:30:00Z", null, "2026-12-01T00:00:00Z"), now), "running: started 90 min ago, no clock yet");
  ok(!isRunning(ev("2029-01-01T00:00:00Z", null, "2026-12-20T19:59:00Z"), now), "not running: dated years ahead");
  ok(!isRunning(ev("2026-12-19T15:00:00Z", "2026-12-19T23:00:00Z", "2026-12-19T23:30:00Z"), now), "idle overnight, one-phase event");
  ok(!isRunning(ev("2026-12-06T15:00:00Z", "2026-12-20T19:30:00Z", "2026-12-20T19:30:00Z"), now), "weekly league's 2-week-old event touched today: not live");
  // A DLC main event overnight: Day 1 phase complete, Day 2 phase not started, clock 9 h old.
  const dlc = slimListedEvent({ id: 2, name: "DLC Tampa Main Event 1", start_datetime: "2026-12-19T15:00:00Z", timer_end_datetime: "2026-12-20T03:00:00Z",
    updated_at: "2026-12-20T03:10:00Z", tournament_phases: [{ order_in_phases: 1, status: "COMPLETE" }, { order_in_phases: 2, status: "UPCOMING" }, { order_in_phases: 3, status: "UPCOMING" }] });
  ok(dlc.between && isRunning(dlc, Date.parse("2026-12-20T12:00:00Z")), "DLC between Day 1 and Day 2 stays in Live now");
  ok(!isRunning(dlc, Date.parse("2026-12-22T12:00:00Z")), "...but not for days");
  ok(!betweenPhases([{ status: "COMPLETE" }, { status: "IN_PROGRESS" }]), "cut running: not between");
  ok(!betweenPhases([{ status: "COMPLETE" }]), "single phase done: not between");
}

// Final placings, title odds and the deck card (the /live Top cut and Meta views).
{
  const fx = JSON.parse(readFileSync(join(root, "live/test/fixtures", "ccq_1325866.json"), "utf8"));
  const full = buildModel(fx);
  const champ = champion(full);
  // Computed order (as mid-event, without the Play Hub's own places) vs the Play Hub's places.
  const noPlaces = buildModel({ ...fx, event: { ...fx.event, lifecycle: "" } });
  const fo = finalOrder(noPlaces);
  ok(fo[0].uid === champ, "final order: champion first");
  const br = bracket(full), fin = br[br.length - 1].matches.find(m => m.a != null && m.b != null);
  ok(fo[1].uid === (fin.res === "a" ? fin.b : fin.a), "final order: runner-up second");
  const rph = [...full.players.values()].filter(p => p.place && p.place <= 8).sort((a, b) => a.place - b.place).map(p => p.uid);
  if (rph.length === 8) ok(JSON.stringify(fo.slice(0, 8).map(o => o.uid)) === JSON.stringify(rph), `final order top 8 = the Play Hub's places (${fo.slice(0, 8).map(o => o.uid)} vs ${rph})`);
  const cutSet = new Set(fo.slice(0, full.cutSize).map(o => o.uid));
  ok(fo.slice(full.cutSize).every((o, i, a) => !cutSet.has(o.uid) && (i === 0 || (o.seed || 0) > (a[i - 1].seed || 0))), "final order: the rest in Swiss order");
  // The Play Hub's places against its own bracket: when they contradict it, the bracket decides.
  const runnerUp = fo[1].uid, far = full.players.size;
  const bent = buildModel({ ...fx, regs: fx.regs.map(r => (r[0] === runnerUp ? Object.assign([...r], { 7: far }) : r)) });
  ok(finalOrder(bent)[1].uid === runnerUp && bent.players.get(runnerUp).place === 2, "a finalist the Play Hub places last is still 2nd");
  // A finished cut without one match: nobody is called the winner, until real places arrive.
  const noCut = { ...fx, rounds: Object.fromEntries(Object.entries(fx.rounds).filter(([id]) => !fx.event.phases.some(ph => ph.type === "cut" && ph.rounds.some(r => String(r.id) === id)))) };
  const gap = buildModel(noCut);
  ok(gap.cutMissing && champion(gap) == null && ![...gap.players.values()].some(p => p.place), "empty cut: no champion, no final places");
  const real = buildModel({ ...noCut, final: { source: "eLorcana", cut: 8, places: fo.map((o, i) => [o.uid, i + 1, 0, 0, 0]) } });
  ok(!real.cutMissing && real.finalFrom === "eLorcana" && real.cutSize === 8 && champion(real) === champ, "empty cut with places from elsewhere: champion known");
  ok(JSON.stringify(finalOrder(real).map(o => o.uid)) === JSON.stringify(fo.map(o => o.uid)), "...and the final order is theirs");
  // About 200 Set Championships list the final's loser 1st and its winner 2nd.
  const swapped = buildModel({ ...fx, regs: fx.regs.map(r => (r[0] === champ || r[0] === runnerUp ? Object.assign([...r], { 7: r[0] === champ ? 2 : 1 }) : r)) });
  ok(champion(swapped) === champ && finalOrder(swapped)[0].uid === champ && swapped.players.get(runnerUp).place === 2, "the final's winner is 1st in the standings too");
  // A final with no winner (GenCon 2026): no champion of our own, until places arrive from elsewhere.
  const lastCut = String(fx.event.phases.filter(ph => ph.type === "cut").flatMap(ph => ph.rounds).at(-1).id), fr = fx.rounds[lastCut];
  const withLast = matches => ({ ...fx, rounds: { ...fx.rounds, [lastCut]: { ...fr, matches } } });
  const tie = withLast(fr.matches.map(m => Object.assign([...m], { 7: "d" })));
  ok(buildModel(tie).finalOpen && champion(buildModel(tie)) == null, "a final without a winner names no champion");
  const told = buildModel({ ...tie, final: { source: "eLorcana", cut: 8, places: [runnerUp, champ, ...fo.slice(2).map(o => o.uid)].map((u, i) => [u, i + 1, 0, 0, 0]) } });
  ok(champion(told) === runnerUp && !told.finalOpen && told.finalFrom === "eLorcana", "...and theirs when they have one");
  const byeToo = withLast([...fr.matches, Object.assign([...fr.matches[0]], { 1: 999999, 4: null, 7: "y" })]);
  ok(champion(buildModel(byeToo)) == null, "one match beside a bye is a semifinal, not the final");
  const again = withLast(fr.matches.map(m => Object.assign([...m], m[1] === champ ? { 1: fo[2].uid } : { 4: fo[2].uid })));
  ok(champion(buildModel(again)) == null, "a last match won by someone already out of the cut is not the final");
  ok(!buildModel({ ...tie, event: { ...tie.event, lifecycle: "EVENT_IN_PROGRESS" } }).finalOpen, "an event still running is never called unsettled");
  // Title odds: a champion takes it all; mid-semis, a semi winner has 1/2 and two players still
  // playing their semi have 1/4 each (coin flips, one win vs two still needed).
  const to = titleOdds(full);
  ok(to.size === 1 && to.get(champ) === 1, "title odds: champion = 100%");
  const cutIds = fx.event.phases.filter(ph => ph.type === "cut").flatMap(ph => ph.rounds.map(r => r.id));
  if (cutIds.length === 3) {
    const rounds = { ...fx.rounds, [cutIds[2]]: null, [cutIds[1]]: { ...fx.rounds[cutIds[1]], matches: fx.rounds[cutIds[1]].matches.map((m, i) => (i === 1 ? Object.assign([...m], { 7: "p" }) : m)) } };
    const ev = { ...fx.event, lifecycle: "", phases: fx.event.phases.map(ph => ({ ...ph, rounds: ph.rounds.map(r => (r.id === cutIds[2] ? { ...r, status: "UPCOMING" } : r)) })) };
    const mid = buildModel({ ...fx, event: ev, rounds });
    const t = titleOdds(mid);
    const vals = [...t.values()].sort((a, b) => b - a);
    ok(t.size === 3 && Math.abs(vals[0] - 0.5) < 1e-9 && Math.abs(vals[1] - 0.25) < 1e-9 && Math.abs(vals[2] - 0.25) < 1e-9, `title odds mid-semis: ${vals}`);
    ok(champion(mid) === null, "no champion mid-semis");
  }
}
{
  const fx = JSON.parse(readFileSync(join(root, "live/test/fixtures", "me2_1254365.json"), "utf8"));
  const m = buildModel(fx);
  const row = metaTable(m, "pair").rows[0];
  const d = deckSummary(m, row.key, "pair");
  ok(d.row && d.row.players === row.players, "deck card: meta row");
  ok(d.players.length === [...m.players.values()].filter(p => p.pair === row.key && m.standings.some(s => s.uid === p.uid)).length, "deck card: every player on the pair, from standings");
  ok(d.beats.every(x => x.wr > 0.5 && x.n >= d.minN) && d.losesTo.every(x => x.wr < 0.5 && x.n >= d.minN), "deck card: beats / struggles honour the sample floor");
  ok(d.players.every((s, i, a) => i === 0 || a[i - 1].rank < s.rank), "deck card: players best first");
  ok(titleOdds(m) === null, "no cut: no title odds");
}

// Paper meta ("Going in"): the window, Top 8 share, trend, conversion, and the route's shape.
{
  const R = (tid, date, players, rank, inks) => ({ tournament_id: tid, event_date: date, num_players: players, place_rank: rank, deck_inks: inks });
  const AE = ["Amber", "Emerald"], SS = ["Sapphire", "Steel"];
  const rows = [
    // early half (weeks 4-6 before), top 8 only: 6 AE, 2 SS
    ...[1, 2, 3, 4, 5, 6].map(r => R("a", "2026-11-10", 100, r, AE)), R("a", "2026-11-10", 100, 7, SS), R("a", "2026-11-10", 100, 8, SS),
    // late half, a full field of 40: 20 AE (2 in top 8), 20 SS (6 in top 8, incl. the win)
    ...Array.from({ length: 40 }, (_, i) => R("b", "2026-12-10", 40, i + 1, i < 6 || (i >= 8 && i < 22) ? SS : AE)),
    R("c", "2026-12-18", 50, 1, AE), // the event day itself: out of the window
    R("d", "2026-10-01", 50, 1, AE), // too old
    R("a", "2026-11-10", 100, 9, ["Amber", "Amber"]), // not a pair
  ];
  const d = paperMeta(rows, { before: "2026-12-18", weeks: 6 });
  const ae = d.pairs.find(p => p.key === "amber-emerald"), ss = d.pairs.find(p => p.key === "sapphire-steel");
  ok(d.events === 2 && d.top8 === 16 && d.fullEvents === 1 && d.fieldPlayers === 40, `paper window: ${JSON.stringify({ e: d.events, t: d.top8, f: d.fullEvents, p: d.fieldPlayers })}`);
  ok(ae.top8 === 8 && Math.abs(ae.share - 0.5) < 1e-9 && ss.wins === 1 && ae.wins === 1, "paper Top 8 share and wins");
  ok(Math.abs(ae.trend - (2 / 8 - 6 / 8)) < 1e-9, `paper trend: ${ae.trend}`);
  ok(Math.abs(ss.conv - (6 / 8) / (20 / 40)) < 1e-9 && Math.abs(ae.conv - (2 / 8) / (20 / 40)) < 1e-9, "paper conversion from the full field only");
  const nw = paperMeta([{ ...R("e", "2026-11-14", 345, 1, AE), tournament_name: "DLC London 2026 - Main Event 2" }], { before: "2026-12-18", weeks: 6 });
  ok(nw.top8 === 1 && nw.wins === 0 && nw.pairs[0].wins === 0, "paper: 1st in a Swiss-only main event is a Top 8, not a win");
  ok(paperRoute("/live-api/paper", new URLSearchParams("f=core&before=2026-12-18")).f === "core", "paper route");
  for (const q of ["f=sealed&before=2026-12-18", "f=core&before=2026-13-45", "f=core&before=x", "f=core"]) ok(paperRoute("/live-api/paper", new URLSearchParams(q)) === null, `paper route refuses ${q}`);
  ok(paperQueryFor({ format: "Core Constructed", start: "2026-12-18T15:00:00Z" }).before === "2026-12-18" && paperQueryFor({ format: "Sealed", start: "2026-12-18" }) === null, "paper query from the event");
}

// Card art goes through /rph-img/ in exactly one shape; anything else is dropped.
{
  const h = "7a794400c5430b77a9bd93dc9c73e7ae38d73f5e";
  ok(rphImage(`https://storage.googleapis.com/spicerack_media/cards/disney-lorcana/${h}.webp`) === `/rph-img/${h}.webp`, "rphImage maps the bucket");
  for (const bad of [`https://storage.googleapis.com/spicerack_media/cards/disney-lorcana/../x/${h}.webp`, `https://storage.googleapis.com/other/${h}.webp`,
    `https://storage.googleapis.com/spicerack_media/cards/disney-lorcana/${h}.webp?X-Goog-Signature=1`, `https://evil.example/${h}.webp`, null, 5])
    ok(rphImage(bad) === "", `rphImage refuses ${bad}`);
  const idx = readFileSync(join(root, "worker/index.js"), "utf8");
  const re = new RegExp(idx.match(/const RPH_IMG_RE = \/(.+)\/;/)[1]);
  ok(re.test(`/rph-img/${h}.webp`) && !re.test(`/rph-img/../${h}.webp`) && !re.test(`/rph-img/${h}.webp/x`), "worker RPH_IMG_RE is exact");
}

// Match mapping.
{
  const rel = (id, order) => ({ player_order: order, player: { id }, user_event_status: { best_identifier: "x" + id,
    deck_descriptor_label: { parts: [{ value: "Emerald, Amber" }] } } });
  const base = { status: "COMPLETE", player_match_relationships: [rel(1, 1), rel(2, 2)], games_won_by_winner: 2, games_won_by_loser: 1 };
  ok(slimMatch({ ...base, winning_player: 2 })[7] === "b", "winner b");
  ok(slimMatch({ ...base, winning_player: null, match_is_intentional_draw: true })[7] === "i", "intentional draw");
  ok(slimMatch({ ...base, status: "IN_PROGRESS" })[7] === "p", "pending");
  ok(slimMatch({ ...base, match_is_bye: true, player_match_relationships: [rel(1, 1)] })[7] === "y", "bye");
  ok(slimMatch({ ...base, player_match_relationships: [rel(1, 1)] })[7] === "n", "no opponent");
  ok(inkPairKey({ parts: [{ value: "Steel, amber" }] }) === "amber-steel", "ink pair key order");
}

// 5. Career Elo by round: played forward by eLorcana's rule from made-up ratings, then recovered
//    from the before and after alone. One unrated opponent is what is left over; two are unknown.
{
  const data = JSON.parse(readFileSync(join(root, "live/test/fixtures/ccq_1325866.json"), "utf8")), m = buildModel(data), S = { a: 1, b: 0, d: 0.5 };
  const start = new Map([...m.players.keys()].map((u, i) => [u, 1300 + (i * 37) % 700])), now = new Map(start), moved = new Map([...start.keys()].map(u => [u, new Map()]));
  for (const r of m.rounds) for (const x of r.matches || []) {
    if (S[x[7]] == null || x[1] == null || x[4] == null) continue;
    const v = 36 * (S[x[7]] - 1 / (1 + 10 ** ((now.get(x[4]) - now.get(x[1])) / 1135.77)));
    now.set(x[1], now.get(x[1]) + v); now.set(x[4], now.get(x[4]) - v); moved.get(x[1]).set(r.g, v); moved.get(x[4]).set(r.g, -v);
  }
  const rows = [...start].map(([u, b]) => [u, Math.round(b * 10) / 10, Math.round(now.get(u) * 10) / 10]);
  const worst = (got, uids) => Math.max(...uids.flatMap(u => [...moved.get(u)].map(([g, v]) => Math.abs((got.get(u).by ? got.get(u).by.get(g) ?? 1e3 : 1e3) - v))));
  const all = eloByRound(m, rows);
  ok(worst(all, [...start.keys()]) < 0.1, `Elo by round recovers every match (worst ${worst(all, [...start.keys()])})`);
  const champ = champion(m), foes = m.players.get(champ).hist.filter(h => moved.get(champ).has(h.g)), one = foes[2].opp;
  const got = eloByRound(m, rows.filter(r => r[0] !== one)), met = foes.filter(h => h.opp === one).length;
  ok(!got.has(one) && (met > 1 || worst(got, [champ]) < 0.4), "the round against one unrated player is what the total leaves over");
  const two = eloByRound(m, rows.filter(r => r[0] !== foes[0].opp && r[0] !== foes[1].opp)).get(champ);
  ok(two.by && two.by.get(foes[0].g) === null && two.by.get(foes[1].g) === null, "two unrated opponents: those rounds stay unknown");
  ok(eloByRound(m, rows.map(r => (r[0] === champ ? [r[0], r[1], r[2] + 40] : r))).get(champ).by === null, "a total the rounds don't explain shows no rounds");

  for (const [i, p] of [...m.players.values()].entries()) { p.pair = i % 2 ? "amber-steel" : "ruby-steel"; p.archetype = null; }
  const d = deckPlace(m, champ), field = finalOrder(m).length;
  ok(d.pair.place === 1 && d.pair.of > field * 0.4 && d.pair.of < field * 0.6 && d.deck === null, `the winner leads their ink pair (${JSON.stringify(d)})`);
  for (const [i, p] of [...m.players.values()].entries()) if (i % 3 && p.uid !== champ) p.pair = "";
  ok(deckPlace(m, champ) === null, "no rank among an ink pair when most of the field's decks are unknown");
}

// Every module the browser loads for /live ships in dist: a module app.mjs imports but
// build_dist.mjs leaves out 404s in production and blanks the whole page (the dev server
// serves any file, so only this catches it). Walks the static imports from both entry points.
{
  const fs = await import("node:fs");
  const ROOT = new URL("../", import.meta.url);
  const build = fs.readFileSync(new URL("scripts/build_dist.mjs", ROOT), "utf8");
  const shipped = new Set([...build.matchAll(/"(live\/[^"]+)"/g)].map(m => m[1]));
  const seen = new Set(), todo = ["live/app.mjs", "live/odds_worker.mjs"];
  while (todo.length) {
    const f = todo.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    ok(shipped.has(f), `${f} is loaded by the /live page but not in build_dist.mjs FILES`);
    const src = fs.readFileSync(new URL(f, ROOT), "utf8");
    for (const m of src.matchAll(/^\s*import\s[^;]*?from\s+"(\.\/[^"]+)"/gm)) todo.push("live/" + m[1].slice(2));
    for (const m of src.matchAll(/new Worker\(new URL\("(\.\/[^"]+)"/g)) todo.push("live/" + m[1].slice(2));
  }
  ok(seen.size >= 7, `walked ${seen.size} /live modules (expected 7+)`);
}

if (fails) { console.error(`${fails} failure(s)`); process.exit(1); }
console.log("live engine: all checks passed");
