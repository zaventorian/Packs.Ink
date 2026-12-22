// test_average_lists.mjs — the average archetype lists on Decks > Tournaments.
//
//     node scripts/test_average_lists.mjs                 # offline, runs the page's own code
//     node scripts/test_average_lists.mjs --live [f.json] # + recount every real list (read-only)
//
// Offline: a list always totals 60, respects copy limits, skips cards that can't be played, and
// picks a regular Core printing. Migration 220 is shaped the way the page calls it.
// --live downloads the window's Core decks with the site's public key (~25 requests), labels them
// with the page's classifier and recounts everything migration 220 returns. It compares with
// f.json when given (a saved result), else with the RPC itself; then builds every list and checks
// it is 60 cards, Core legal and inside its ink pair.
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../Index.html", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const grab = (a, b) => {
  const i = src.indexOf(a), j = src.indexOf(b, i);
  if (i < 0 || j < 0) throw new Error("marker not found: " + a);
  return src.slice(i, j + b.length);
};
const parts = [
  grab("const GRADED_CHASE_RARITIES = ", ";\n"),
  grab("const SPECIAL_DECK_LIMITS = {", "\n};"), grab("const getDeckLimit = ", ";\n"),
  grab("const cardFamilyKey = ", "toLowerCase();"),
  grab("const MAINLINE_RELEASE_ORDER = [", "\n];"), grab("const PRERELEASE_SETS = ", "=> name));"),
  grab("const CORE_NEXT_SET = ", "|| null;"), grab("function computeCoreSets(", "\n}"),
  grab("const BANNED_CARDS = {", "\n};"), grab("const BANNED_BY_KEY = ", "]));"), grab("const isCardBanned = ", "\n};"),
  grab("const tourneyInkList = ", ".sort();"),
  grab("const TOURNEY_ARCHETYPES = {", "\n};"), grab("const classifyTourneyArchetypes = ", "\n};"),
  grab("const AVG_LIST_MIN_DECKS = ", ";\n"), grab("const avgListsWindow = ", "\n};"),
  grab("const averageDeck = ", "\n};"), grab("const avgListPrintings = ", "\n};"),
];
const M = new Function(parts.join("\n") + `
  return {cardFamilyKey, getDeckLimit, computeCoreSets, isCardBanned, BANNED_CARDS, tourneyInkList, TOURNEY_ARCHETYPES,
          classifyTourneyArchetypes, AVG_LIST_MIN_DECKS, avgListsWindow, averageDeck, avgListPrintings};`)();

let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.error("FAIL " + m); } };
const sum = l => l.reduce((n, e) => n + e.qty, 0);

{
  // 10 decks: A always 4, B 4 or 2, 13 fillers of 4, C (rotated) always 4, D a 1-of in one deck.
  const cards = { a: { 4: 10 }, b: { 4: 6, 2: 4 }, c: { 4: 10 }, d: { 1: 1 } };
  for (let i = 0; i < 14; i++) cards["f" + i] = { 4: 9, 3: 1 };
  const r = M.averageDeck(cards, k => (k === "c" ? null : { "Product Name": k }));
  const by = Object.fromEntries(r.list.map(e => [e.key, e]));
  ok(sum(r.list) === 60, "totals 60: " + sum(r.list));
  ok(by.a.qty === 4 && by.b.qty === 2 && !by.c, "4 of the staple, 2 of the split card, no unplayable card");
  ok(Math.abs(by.b.avg - 3.2) < 1e-9 && by.b.decks === 10, "average copies and deck count");
  ok(r.rest.length === 1 && r.rest[0].key === "d", "the rest is what the list leaves out");
  ok(Object.values(by).every(e => e.qty <= 4), "no card past 4");
  const p = M.averageDeck({ "dalmatian puppy - tail wagger": { 20: 5 }, x: { 9: 5 } }, k => ({ "Product Name": k === "x" ? "X" : "Dalmatian Puppy - Tail Wagger" }));
  ok(p.list.find(e => e.key !== "x").qty === 20 && p.list.find(e => e.key === "x").qty === 4, "copy limits: Dalmatian Puppy past 4, others not");
}
{
  const core = M.computeCoreSets(), newest = core[core.length - 1], older = core[core.length - 2];
  const c = (id, name, Set, Rarity) => ({ card_id: id, "Product Name": name, Set, Rarity });
  const pr = M.avgListPrintings([c("1", "Kida - X", older, "Rare"), c("2", "Kida - X", newest, "Enchanted"), c("3", "Kida - X", newest, "Rare"),
    c("4", "Old - Y", "The First Chapter", "Rare"), c("5", "Only - Z", newest, "Epic"), c("6", Object.keys(M.BANNED_CARDS.core)[0], newest, "Rare")]);
  ok(pr.get("kida - x").card_id === "3", "newest regular printing");
  ok(!pr.has("old - y") && pr.get("only - z").card_id === "5", "rotated out; a chase card with no regular printing stays");
  ok(pr.size === 2, "a banned card has no printing");
  const w = M.avgListsWindow();
  ok(Object.values(M.BANNED_CARDS.core).every(d => w.from >= d || d > new Date().toISOString().slice(0, 10)), "window opens on the newest ban: " + w.from);
}
{
  const sql = readFileSync(new URL("../supabase/220_archetype_card_counts.sql", import.meta.url), "utf8");
  ok(/function public\.archetype_card_counts\(p_rules jsonb, p_from date, p_to date\)/.test(sql) && /security definer/.test(sql)
    && /set search_path = public, pg_temp/.test(sql) && /dk\.visibility = 'public'/.test(sql)
    && /revoke all on function public\.archetype_card_counts\(jsonb, date, date\) from public/.test(sql)
    && /grant execute on function public\.archetype_card_counts\(jsonb, date, date\) to anon, authenticated/.test(sql), "219: definer, search_path, public decks only, grants");
  ok(/rpc\("archetype_card_counts", \{p_rules: TOURNEY_ARCHETYPES\.rules, p_from: from, p_to: to\}\)/.test(src), "the page calls 220 with its own rules");
}

if (process.argv.includes("--live")) {
  const URL_ = src.match(/const SUPABASE_URL = "([^"]+)"/)[1], KEY = src.match(/const SUPABASE_KEY = "([^"]+)"/)[1];
  const H = { apikey: KEY, "Content-Type": "application/json" };
  const get = async path => { const r = await fetch(`${URL_}/rest/v1/${path}`, { headers: H }); if (!r.ok) throw new Error(r.status + " " + path.slice(0, 80)); return r.json(); };
  const all = async path => { const out = []; for (let o = 0; ; o += 1000) { const b = await get(`${path}&limit=1000&offset=${o}`); out.push(...b); if (b.length < 1000) return out; } };
  const { from, to } = M.avgListsWindow();
  const [cards, sets, tours] = await Promise.all([all("cards?select=id,name,version,rarity,ink,inks,set_id&order=id"), all("sets?select=id,name&order=id"),
    all(`tournaments?select=id,num_players&format=eq.core&event_date=gte.${from}&event_date=lt.${to}&order=id`)]);
  const setName = new Map(sets.map(s => [s.id, s.name]));
  const raw = cards.map(c => ({ card_id: c.id, "Product Name": c.name + (c.version ? " - " + c.version : ""), Set: setName.get(c.set_id), Rarity: c.rarity, inks: c.inks && c.inks.length ? c.inks : [c.ink] }));
  const results = await all(`tournament_decks?select=deck_id,archetype,place_rank,tournament_id,decks(inks)&tournament_id=in.(${tours.map(t => t.id)})&order=id`);
  const ids = results.map(r => r.deck_id), rows = [];
  for (let i = 0; i < ids.length; i += 400) rows.push(...(await Promise.all([0, 40, 80, 120, 160, 200, 240, 280, 320, 360].map(k => ids.slice(i + k, i + k + 40)).filter(c => c.length)
    .map(c => get(`deck_cards?select=deck_id,card_id,quantity&deck_id=in.(${c})&limit=1000`).then(b => { if (b.length === 1000) throw new Error("page full"); return b; })))).flat());
  const have = new Set(rows.map(r => r.deck_id));
  const pair = new Map(results.map(r => [r.deck_id, M.tourneyInkList(r.decks.inks).join("/")]));
  const rule = M.classifyTourneyArchetypes(rows, raw, pair);
  const key = new Map(raw.map(c => [c.card_id, M.cardFamilyKey(c["Product Name"])]));
  const perDeck = new Map();
  for (const r of rows) { const k = key.get(r.card_id); if (!k) continue; let m = perDeck.get(r.deck_id); if (!m) perDeck.set(r.deck_id, m = new Map()); m.set(k, (m.get(k) || 0) + r.quantity); }
  const players = new Map(tours.map(t => [t.id, t.num_players])), held = new Map();
  for (const r of results) held.set(r.tournament_id, (held.get(r.tournament_id) || 0) + 1);
  const A = new Map(), fld = { decks: 0, events: new Set() };
  for (const r of results) {
    if (!have.has(r.deck_id)) continue;
    const whole = held.get(r.tournament_id) >= 0.75 * players.get(r.tournament_id);
    if (whole) { fld.decks++; fld.events.add(r.tournament_id); }
    const label = r.archetype || rule.get(r.deck_id);
    if (!label) continue;
    const id = pair.get(r.deck_id) + "|" + label;
    let a = A.get(id);
    if (!a) A.set(id, a = { decks: 0, top8: 0, wins: 0, field: 0, ev: new Set(), cards: {} });
    a.decks++; a.ev.add(r.tournament_id); if (whole) a.field++;
    if (r.place_rank >= 1 && r.place_rank <= 8) a.top8++;
    if (r.place_rank === 1) a.wins++;
    for (const [k, q] of perDeck.get(r.deck_id)) { const m = a.cards[k] || (a.cards[k] = {}); m[q] = (m[q] || 0) + 1; }
  }
  const file = process.argv[process.argv.indexOf("--live") + 1];
  let got;
  if (file) got = JSON.parse(readFileSync(file, "utf8"));
  else {
    const t0 = Date.now(), r = await fetch(`${URL_}/rest/v1/rpc/archetype_card_counts`, { method: "POST", headers: H, body: JSON.stringify({ p_rules: M.TOURNEY_ARCHETYPES.rules, p_from: from, p_to: to }) });
    if (!r.ok) throw new Error("RPC " + r.status + " " + (await r.text()).slice(0, 200));
    got = await r.json(); console.log(`RPC answered in ${Date.now() - t0} ms`);
  }
  const canon = v => (v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon(v[k])])) : v);
  const eq = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
  ok(got.decks === have.size && got.field.decks === fld.decks && got.field.events === fld.events.size, `deck totals: ${got.decks}/${have.size}, field ${got.field.decks}/${fld.decks}`);
  ok(got.archetypes.length === A.size, `archetypes ${got.archetypes.length}/${A.size}`);
  const printings = M.avgListPrintings(raw), core = new Set(M.computeCoreSets());
  for (const g of got.archetypes) {
    const id = g.pair + "|" + g.label, a = A.get(id);
    ok(a && a.decks === g.decks && a.top8 === g.top8 && a.wins === g.wins && a.field === g.field && a.ev.size === g.events, "counts " + id);
    ok(a && eq(a.cards, g.cards), "card counts " + id);
    const r = M.averageDeck(g.cards, k => printings.get(k)), inks = g.pair.split("/");
    ok(sum(r.list) === 60 && r.list.every(e => e.qty <= M.getDeckLimit(e.meta["Product Name"])), `${id}: ${sum(r.list)} cards`);
    ok(r.list.every(e => core.has(e.meta.Set) && !M.isCardBanned("core", e.meta["Product Name"])), id + ": Core legal");
    const off = r.list.filter(e => !e.meta.inks.every(i => inks.includes(i)));
    ok(!off.length, `${id}: outside the pair: ${off.map(e => e.key)}`);
    const lost = Object.entries(g.cards).filter(([k]) => !printings.has(k));
    if (lost.length) console.log(`  ${id}: no Core printing for ${lost.map(([k, m]) => `${k} (${Object.values(m).reduce((x, y) => x + y, 0)} decks)`).join(", ")}`);
    if (process.argv.includes("--print")) console.log(`\n${id} (${g.decks})\n` + r.list.sort((x, y) => y.decks - x.decks).map(e => `${e.qty} ${e.meta["Product Name"]} ${Math.round(100 * e.decks / g.decks)}% ${e.avg.toFixed(1)} [${e.meta.Set}, ${e.meta.Rarity}]`).join("\n"));
  }
  console.log(`live: ${have.size} lists, ${A.size} archetypes recounted`);
}
console.log(fails ? `${fails} FAILED` : "average lists OK");
process.exit(fails ? 1 : 0);
