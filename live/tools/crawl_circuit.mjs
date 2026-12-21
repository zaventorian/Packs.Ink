// Crawl the rounds of every circuit event on profiles (Worlds, championships, DLC mains, CCQs)
// into a LOCAL sqlite, so profiles can show the deck (ink pair) each player brought.
//
//   node live/tools/crawl_circuit.mjs [--db <rph.sqlite>] [--out <rph_circuit.sqlite>] [--only <id,id>] [--workers 4] [--setchamps]
//
// --setchamps: ALSO crawl Set Championships of 8+ (~17.5k events; matches only, no deck reads), for
// head-to-head. Opt-in: the loader publishes whatever this database holds, so crawling them means
// publishing their matches and pairs. Size and time: docs/claude/live-data-pipeline.md.
//
// Reads the event list from the RPH archive (Duels/meta/rph_db/rph.sqlite), fetches each event's
// roster and rounds from the Play Hub with the same loaders /live uses (live/rph.mjs), and writes:
//   pairs(event_id, user_id, pair, deck_id, seen, src)   pair = the ink pair most often shown to
//                                                   their opponents (src "match"); when the event hid
//                                                   pairs, the two inks of their submitted deck (src
//                                                   "deck"; only the inks are kept, never the list);
//                                                   "" when neither is available
//   matches(event_id, g, tbl, a, b, a_pair, b_pair, res)   kept local (person-level), for later
//   crawled(event_id, at, rounds, matches)          resumable: done events are skipped
// Person-level data: the output stays on this machine, like rph.sqlite.
import { DatabaseSync } from "node:sqlite";
import { loadEvent, loadRound, loadDeck } from "../rph.mjs";
import { tierOf } from "../profiles_local.mjs";

const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const DB = arg("--db", "C:/Users/zaven/Desktop/Duels/meta/rph_db/rph.sqlite");
const OUT = arg("--out", "C:/Users/zaven/Desktop/Duels/meta/rph_db/rph_circuit.sqlite");
const ONLY = arg("--only", "") ? new Set(arg("--only").split(",").map(Number)) : null;
const WORKERS = Number(arg("--workers", 4));
const SETCHAMPS = args.includes("--setchamps");
const CIRCUIT = new Set(["worlds", "championship", "dlc", "ccq", ...(SETCHAMPS ? ["setchamp"] : [])]);

async function fetchJson(url) {
  for (let a = 0; a < 5; a++) {
    try {
      const r = await fetch(url, { headers: { "User-Agent": "packs.ink circuit crawl", Accept: "application/json" } });
      if (r.status === 401 || r.status === 403 || r.status === 404) return { _error: r.status };
      if (r.status === 429) { await new Promise(res => setTimeout(res, 5000 * (a + 1))); continue; }
      if (!r.ok) throw new Error(String(r.status));
      return await r.json();
    } catch { await new Promise(res => setTimeout(res, 1000 * (a + 1))); }
  }
  return { _error: 502 };
}

const src = new DatabaseSync(DB, { readOnly: true });
// Only events that have started: a future one has no rounds yet and must not be marked done.
const cutoff = new Date().toISOString().slice(0, 10);
const tierById = new Map();
const events = src.prepare("select id,name,start,starting,n_regs from events where fetch_status='ok' and coalesce(is_test,0)=0 and start is not null and start < ? order by start")
  .all(cutoff).filter(e => { const t = tierOf(e.name, e.starting || e.n_regs || 0, e.id); tierById.set(e.id, t); return CIRCUIT.has(t) && (!ONLY || ONLY.has(e.id)); });
src.close();

const out = new DatabaseSync(OUT);
out.exec(`
  create table if not exists pairs(event_id integer, user_id integer, pair text, deck_id text, seen integer, src text, primary key(event_id, user_id));
  create table if not exists matches(event_id integer, g integer, tbl integer, a integer, b integer, a_pair text, b_pair text, res text);
  create index if not exists matches_event on matches(event_id);
  create table if not exists crawled(event_id integer primary key, at text, rounds integer, matches integer);
`);
const done = new Set(out.prepare("select event_id from crawled").all().map(r => r.event_id));
const todo = events.filter(e => !done.has(e.id));
console.log(`circuit events: ${events.length}, already crawled: ${events.length - todo.length}, to do: ${todo.length}`);

const insPair = out.prepare("insert or replace into pairs values (?,?,?,?,?,?)");
const insMatch = out.prepare("insert into matches values (?,?,?,?,?,?,?,?)");
const delMatches = out.prepare("delete from matches where event_id=?");
const mark = out.prepare("insert or replace into crawled values (?,?,?,?)");

async function crawl(e) {
  const ev = await loadEvent(fetchJson, e.id);
  if (ev.error) return { id: e.id, error: ev.error };
  // Only finished events are marked done: one caught mid-weekend is retried next run.
  if (ev.event.display_status !== "complete") return { id: e.id, error: `not finished (${ev.event.display_status}); retried next run` };
  const rounds = [];
  let g = 0;
  for (const ph of ev.event.phases || []) for (const r of ph.rounds || []) rounds.push({ id: r.id, g: ++g });
  const seen = new Map(); // uid -> Map(pair -> n)
  const rows = [];
  for (const r of rounds) {
    const d = await loadRound(fetchJson, r.id);
    if (d.error) return { id: e.id, error: `round ${r.id}: ${d.error}` };
    for (const m of d.matches) {
      rows.push([e.id, r.g, m[0], m[1], m[4], m[3] || "", m[6] || "", m[7]]);
      for (const [uid, pair] of [[m[1], m[3]], [m[4], m[6]]]) {
        if (uid == null || !pair) continue;
        const c = seen.get(uid) || new Map();
        c.set(pair, (c.get(pair) || 0) + 1);
        seen.set(uid, c);
      }
    }
  }
  // Pairs the matches didn't show: the two inks of the player's deck (finished events only).
  const fromDeck = new Map();
  // (Set Championships skip this: one request per player for a pair is not worth it at ~17k events.)
  const need = tierById.get(e.id) === "setchamp" ? [] : ev.regs.filter(reg => reg[0] != null && reg[8] && !seen.has(reg[0]));
  for (let k = 0; k < need.length; k += 8) {
    await Promise.all(need.slice(k, k + 8).map(async reg => {
      const d = await loadDeck(fetchJson, reg[8]);
      if (d.error || !d.deck) return;
      const inks = new Set();
      for (const c of d.deck.cards) for (const i of String(c[3] || "").toLowerCase().split(",")) if (i.trim()) inks.add(i.trim());
      if (inks.size === 2) fromDeck.set(reg[0], [...inks].sort().join("-"));
      else if (inks.size === 1) fromDeck.set(reg[0], `${[...inks][0]}-${[...inks][0]}`);
    }));
  }
  if (!rows.length) return { id: e.id, error: "no matches yet (not marked done; retried next run)" };
  out.exec("begin");
  try {
    delMatches.run(e.id);
    for (const row of rows) insMatch.run(...row);
    for (const reg of ev.regs) {
      const uid = reg[0];
      if (uid == null) continue;
      const c = seen.get(uid);
      const best = c ? [...c].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0] : null;
      insPair.run(e.id, uid, best ? best[0] : fromDeck.get(uid) || "", reg[8] || null, best ? best[1] : 0, best ? "match" : fromDeck.has(uid) ? "deck" : "");
    }
    mark.run(e.id, new Date().toISOString(), rounds.length, rows.length);
    out.exec("commit");
  } catch (err) { out.exec("rollback"); throw err; }
  return { id: e.id, rounds: rounds.length, matches: rows.length, players: ev.regs.length, withPair: seen.size + fromDeck.size };
}

let i = 0, ok = 0, bad = 0;
const t0 = Date.now();
async function worker() {
  while (i < todo.length) {
    const e = todo[i++];
    try {
      const r = await crawl(e);
      if (r.error) { bad++; console.log(`  ! ${e.id} ${e.name}: ${r.error}`); }
      else { ok++; console.log(`  ${ok + bad}/${todo.length} ${e.start.slice(0, 10)} ${e.name.slice(0, 60)}: ${r.players} players, ${r.withPair} with a pair, ${r.rounds} rounds`); }
    } catch (err) { bad++; console.log(`  ! ${e.id}: ${err.message}`); }
  }
}
await Promise.all(Array.from({ length: Math.max(1, WORKERS) }, worker));
console.log(`done: ${ok} crawled, ${bad} failed, ${((Date.now() - t0) / 60000).toFixed(1)} min`);
out.close();
