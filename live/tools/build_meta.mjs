// Build the meta feed for /live (Overview, Meta and the deck pages): one small JSON of totals per
// ink pair, from two sources that are never mixed:
//   events: decided matches and final places at circuit events, from the local Play Hub archive
//           (Duels/meta/rph_db; Core only, and only events whose ink pairs are known for 80%+ of the field)
//   ladder: ranked games on duels.ink, from the local copies of its public stats (Duels/meta/set14_ranked)
// Totals only: no player, handle or deck id leaves. Reads local files, calls nobody.
//
//   node live/tools/build_meta.mjs                 # writes Duels/meta/rph_db/live_meta.json + a report
//   node live/tools/build_meta.mjs --no-ladder     # events only
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as C from "../circuit.mjs";
import { ARCHETYPES } from "../engine.mjs";
import { CORE_SETS, deckKey, normPair, setOn } from "../meta.mjs";
import { circuitPath, dbPath, tierOf } from "../profiles_local.mjs";

const MIN_KNOWN = 0.8, MIN_FIELD = 32;
const WEEKS_SHOWN = 8, MU_WEEKS = 4;
const SWAP_GAMES = 500, SWAP_IN = [0.15, 0.9], SWAPS = 6; // a card people swap: in some lists but not nearly all, on enough games
const RULES = JSON.parse(readFileSync(fileURLToPath(new URL("../profile_tier.json", import.meta.url)), "utf8"));
export const metaPath = () => process.env.LIVE_META || join(dirname(dbPath()), "live_meta.json");
const ladderPath = (q, n) => join(dirname(dbPath()), "..", `set${n}_ranked`, q, `s${n}_ranked_${q}.db`);
const must = (ok, msg) => { if (!ok) throw new Error("build_meta: " + msg); };

/** The newest set with a qualifying event, and those events: {set, events}. */
export function buildSet() {
  for (const s of [...CORE_SETS].reverse()) { const set = setOn(s.since), events = buildEvents(set.since, set.until); if (events.length) return { set, events }; }
  throw new Error("build_meta: no events");
}
export function buildEvents(since, until = null) {
  const rph = new DatabaseSync(dbPath(), { readOnly: true }), cir = new DatabaseSync(circuitPath(), { readOnly: true });
  const out = [];
  for (const e of rph.prepare(`select id,name,start,starting,n_regs,store_id,fmt from events where fetch_status='ok' and coalesce(is_test,0)=0 and start>=? and start<? order by start`).all(since, until || "2100")) {
    if (!/core/i.test(e.fmt || "") || RULES.test_store_ids.includes(e.store_id) || RULES.test_names.includes(e.name)) continue;
    const players = e.starting || e.n_regs || 0, ev = { id: e.id, name: e.name, date: String(e.start).slice(0, 10), players, tier: tierOf(e.name, players, e.id) };
    if (C.categoryOf(ev) !== "circuit") continue;
    const pair = new Map(cir.prepare("select user_id,pair from pairs where event_id=? and pair<>''").all(e.id).map(r => [r.user_id, normPair(r.pair)]).filter(r => r[1]));
    const ms = cir.prepare("select g,a,b,res from matches where event_id=? order by g").all(e.id);
    // In the field = sat down for a match. A round-1 no-show who never came back is not (engine.mjs).
    const played = new Map(), rec = new Map();
    for (const m of ms) if (m.res !== "n" && m.res !== "p") for (const u of [m.a, m.b]) if (u != null) { (played.get(u) || played.set(u, []).get(u)).push(m); }
    const lost = (m, u) => m.res === "x" || (m.res === "a" && m.b === u) || (m.res === "b" && m.a === u);
    const noShow = new Set([...played].filter(([u, l]) => l.length === 1 && l[0].g === 1 && lost(l[0], u)).map(([u]) => u));
    const field = [...played.keys()].filter(u => !noShow.has(u)), known = field.filter(u => pair.has(u));
    if (field.length < MIN_FIELD || known.length < MIN_KNOWN * field.length) continue;
    const place = new Map(rph.prepare("select user_id,place from registrations where event_id=? and place>0").all(e.id).map(r => [r.user_id, r.place]));
    const P = k => rec.get(k) || rec.set(k, { n: 0, top8: 0, w: 0, l: 0, d: 0, best: null }).get(k);
    for (const u of known) { const r = P(pair.get(u)), p = place.get(u); r.n++; if (p && p <= 8) r.top8++; if (p && (!r.best || p < r.best)) r.best = p; }
    const mu = new Map();
    for (const m of ms) {
      if (m.b == null || !"abdix".includes(m.res) || noShow.has(m.a) || noShow.has(m.b)) continue;
      const a = pair.get(m.a), b = pair.get(m.b);
      if (!a || !b || a === b) continue;
      const [x, y] = a < b ? [a, b] : [b, a], c = mu.get(x + "|" + y) || mu.set(x + "|" + y, { w: 0, l: 0, d: 0, x: 0 }).get(x + "|" + y);
      if (m.res === "x") { P(a).l++; P(b).l++; c.x++; continue; }
      if (m.res === "d" || m.res === "i") { P(a).d++; P(b).d++; c.d++; continue; }
      const win = m.res === "a" ? a : b;
      P(win).w++; P(win === a ? b : a).l++;
      if (win === x) c.w++; else c.l++;
    }
    out.push({ ...ev, name: C.titleOf(ev).full, field: field.length, known: known.length,
      top8: [...place].filter(([u, p]) => p <= 8 && pair.has(u)).length, pairs: Object.fromEntries(rec), mu: Object.fromEntries([...mu].map(([k, c]) => [k, [c.w, c.l, c.d]])) });
  }
  return out;
}

/** One duels.ink queue at one rank cut: pair shares and win rates by week, decks and matchups. */
export function buildLadder(q, scope, n) {
  const db = new DatabaseSync(ladderPath(q, n), { readOnly: true });
  const { updated } = db.prepare("select max(updated_at) updated from scope_summary where scope=? and period='alltime'").get(scope);
  // A week's file stops on its last day, so only weeks that ended before the newest pull are whole.
  const weeks = db.prepare("select start_date s, end_date e from weeks where end_date<? order by s").all(updated.slice(0, 10)).slice(-WEEKS_SHOWN);
  must(weeks.length >= 2, `${q}: fewer than two whole weeks`);
  const now = weeks[weeks.length - 1];
  const key = p => normPair(p.toLowerCase().replace("/", "-"));
  const pairs = new Map();
  weeks.forEach((w, i) => {
    const rows = db.prepare("select pair,games,wins from color_pairs where scope=? and period=?").all(scope, w.s);
    const tot = rows.reduce((a, r) => a + r.games, 0);
    for (const r of rows) {
      const k = key(r.pair);
      if (!k) continue; // one ink: a handful of games
      const p = pairs.get(k) || pairs.set(k, { k, g: 0, w: 0, share: 0, hist: weeks.map(() => 0) }).get(k);
      p.hist[i] = +(r.games / tot).toFixed(4);
      if (w === now) Object.assign(p, { g: r.games, w: r.wins, share: +(r.games / tot).toFixed(4) });
    }
  });
  const mu = {}, muW = weeks.slice(-MU_WEEKS);
  for (const w of muW) for (const r of db.prepare("select pair_a a,pair_b b,games g,wins_a w from color_matchups where scope=? and period=?").all(scope, w.s)) {
    const a = key(r.a), b = key(r.b);
    if (!a || !b || a >= b) continue; // each matchup is listed from both sides: keep one
    const c = mu[a + "|" + b] ||= [0, 0]; c[0] += r.g; c[1] += r.w;
  }
  // duels.ink re-issues deck ids, and an old id can still answer for the same week: the current
  // ones are those its own profile list uses. Names are the site's where its card rules match.
  const card = db.prepare("select lower(c.full_name) n from arch_centroid_cards x join cards c using(card_id) where scope=? and period=? and archetype_id=? and x.copies>=2");
  const current = db.prepare("select a.archetype_id id,a.name,a.pair from archetypes a where a.archetype_id in (select archetype_id from profiles where scope=? and period=?)");
  /** The decks of one week: id -> {k, arch, name}. The id and duels.ink's own name can change from week to week. */
  const namesIn = period => new Map(current.all(scope, period).map(r => {
    const has = new Set(card.all(scope, period, r.id).map(x => x.n)), hit = ARCHETYPES.rules.find(([p, , c]) => p === r.pair && has.has(c));
    const own = /^(midrange|control|aggro|tempo)$/i.test(r.name) || r.name === r.pair ? null : r.name;
    return [r.id, { k: key(r.pair), arch: hit ? hit[1] : null, name: hit ? null : own }];
  }));
  const nowNames = namesIn(now.s), ids = new Map(); // deck -> its ids this week
  const decks = db.prepare("select archetype_id id,games g,wins w from arch_summary where scope=? and period=? order by g desc").all(scope, now.s).filter(r => nowNames.has(r.id)).reduce((out, r) => {
    const x = { ...nowNames.get(r.id), g: r.g, w: r.w };
    const same = out.find(o => o.k === x.k && o.arch === x.arch && o.name === x.name); // two groups, one name
    if (same) { same.g += x.g; same.w += x.w; } else out.push(x);
    (ids.get(same || x) || ids.set(same || x, []).get(same || x)).push(r.id);
    return out;
  }, []).sort((a, b) => b.g - a.g);
  const byPair = new Map();
  for (const x of decks) byPair.set(x.k, (byPair.get(x.k) || 0) + x.g);
  for (const [k, g] of byPair) must(g <= (pairs.get(k) || { g: 0 }).g * 1.01, `${q}/${scope}: decks on ${k} add up to ${g} of ${(pairs.get(k) || {}).g} (an id counted twice?)`);
  // Deck against deck, and going first or second (games, mirrors left out): the same weeks as the
  // pair matchups, joined by name. dm = {"i|j": [games, won by i]}, i < j = places in `decks`.
  const at = new Map(decks.map((x, i) => [deckKey(x), i])), dm = {}, back = {};
  for (const x of decks) Object.assign(x, { fp: [0, 0], sp: [0, 0] });
  for (const w of muW) {
    const names = namesIn(w.s), idx = id => (names.has(id) ? at.get(deckKey(names.get(id))) : undefined);
    for (const r of db.prepare("select archetype_id a,opp_archetype_id b,mirror m,games g,wins w,fp_games fg,fp_wins fw from arch_matchups where scope=? and period=?").all(scope, w.s)) {
      const i = idx(r.a), j = idx(r.b);
      if (i === undefined || !names.has(r.b) || r.m || i === j) continue;
      const x = decks[i]; x.fp[0] += r.fg; x.fp[1] += r.fw; x.sp[0] += r.g - r.fg; x.sp[1] += r.w - r.fw;
      if (j === undefined) continue;
      const [to, k] = i < j ? [dm, i + "|" + j] : [back, j + "|" + i], c = to[k] ||= [0, 0];
      c[0] += r.g; c[1] += r.w;
    }
  }
  for (const k of new Set([...Object.keys(dm), ...Object.keys(back)])) must(dm[k] && back[k] && dm[k][0] === back[k][0] && dm[k][1] + back[k][1] === dm[k][0], `${q}/${scope}: matchup ${k} reads ${dm[k]} one way and ${back[k]} the other`);
  // The cards people swap: win rate with the card less the deck's own, in points. duels.ink works it out over every rank only.
  const swap = db.prepare("select c.full_name n,l.lift x,l.presence p,l.games_with g from arch_card_lift l join cards c using(card_id) where scope=? and period=? and archetype_id=?");
  if (scope === "all") for (const x of decks) {
    const best = new Map();
    for (const id of ids.get(x)) for (const r of swap.all(scope, now.s, id)) if (!best.has(r.n) || r.g > best.get(r.n).g) best.set(r.n, r);
    x.swaps = [...best.values()].filter(r => r.g >= SWAP_GAMES && r.p >= SWAP_IN[0] && r.p <= SWAP_IN[1]).sort((a, b) => b.x - a.x).slice(0, SWAPS).map(r => [r.n, +r.x.toFixed(1), +r.p.toFixed(2)]);
  }
  const share = [...pairs.values()].reduce((a, p) => a + p.share, 0);
  must(share > 0.97 && share < 1.001, `${q}/${scope}: shares add up to ${share}`);
  return { updated, week: { from: now.s, to: now.e }, weeks: weeks.map(w => w.s), muFrom: muW[0].s, unit: q === "bo3" ? "match" : "game",
    n: Math.round([...pairs.values()].reduce((a, p) => a + p.g, 0) / 2), pairs: [...pairs.values()].sort((a, b) => b.g - a.g), decks, dm, mu };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { set, events } = buildSet();
  const d = { v: 1, built: new Date().toISOString(), since: set.since, events, ladder: null };
  console.log(`${set.name} (set ${set.n}), since ${set.since}`);
  // Last set's ladder must not stand beside a new set's events: none until the new pull exists.
  if (process.argv.includes("--no-ladder")) {}
  else if (set.n > CORE_SETS[0].n && !existsSync(ladderPath("bo3", set.n))) console.log(`NO LADDER: ${ladderPath("bo3", set.n)} is missing`);
  else d.ladder = Object.fromEntries(["bo3", "bo1"].flatMap(q => ["all", "lplus"].map(s => [`${q}-${s}`, buildLadder(q, s, set.n)])));
  const txt = JSON.stringify(d);
  must(!/handle|account|user_id/i.test(txt), "a player field got in");
  writeFileSync(metaPath(), txt);
  for (const e of events) console.log(`${e.date} ${e.name}: ${e.known} of ${e.field} decks known, ${Object.values(e.mu).reduce((a, c) => a + c[0] + c[1] + c[2], 0)} matches outside mirrors`);
  for (const [k, l] of Object.entries(d.ladder || {})) console.log(`${k}: ${l.n} ${l.unit}es/games in the week of ${l.week.from}, ${l.decks.length} decks, stats of ${l.updated}`);
  console.log(`${(txt.length / 1024).toFixed(0)} KB -> ${metaPath()}`);
}
