// The /live meta feed: live/meta.mjs (rows, matchups, edges) and the Worker's /live-api/meta.
import * as M from "../live/meta.mjs";
import { liveApi } from "../worker/live_api.mjs";
import { loadLiveNow } from "../live/rph.mjs";
import { buildModel } from "../live/engine.mjs";
import { readFileSync } from "node:fs";
let n = 0;
const ok = (c, m) => { if (!c) { console.error("FAIL " + m); process.exit(1); } n++; };
const near = (a, b) => Math.abs(a - b) < 1e-9;

ok(M.normPair("steel-amber") === "amber-steel" && M.normPair("Amber-Steel") === "amber-steel", "a pair has one spelling");
ok(["steel-steel", "", null, "amber", "amber-ruby-steel", "amber-<b>"].every(x => M.normPair(x) === null), "anything but two inks is no pair");

const P = (n, top8, w, l, d) => ({ n, top8, w, l, d, best: 1 });
const d = {
  events: [
    { id: 1, known: 100, top8: 8, pairs: { "amber-emerald": P(60, 6, 50, 30, 4), "ruby-steel": P(40, 2, 30, 50, 4) }, mu: { "amber-emerald|ruby-steel": [50, 30, 4] } },
    { id: 2, known: 50, top8: 8, pairs: { "amber-emerald": P(20, 2, 10, 20, 0), "ruby-steel": P(30, 6, 20, 10, 0) }, mu: { "amber-emerald|ruby-steel": [10, 20, 0] } },
  ],
  ladder: { "bo3-all": { pairs: [{ k: "amber-emerald", g: 1000, w: 600, share: 0.6, hist: [0.5, 0.6] }, { k: "ruby-steel", g: 500, w: 200, share: 0.4, hist: [0.5, 0.4] }, { k: "amber-ruby", g: 0, w: 0, share: 0, hist: [0.1, 0] }],
    mu: { "amber-emerald|ruby-steel": [400, 260] } } },
};
const rows = M.metaRows(d, "bo3-all"), ae = rows[0], rs = rows[1];
ok(rows.length === 2 && ae.k === "amber-emerald", "most played at events first; a pair nobody played this week is no row");
ok(near(ae.ev.share, 80 / 150) && ae.ev.top8 === 8 && near(ae.ev.top8Share, 0.5), "field and Top 8 share add up over events");
ok(ae.ev.n === 114 && near(ae.ev.wr, 62 / 114) && ae.ev.lo < ae.ev.wr && ae.ev.hi > ae.ev.wr, "a draw is half a win");
ok(near(ae.ld.wr, 0.6) && near(ae.ld.delta, 0.1) && near(rs.ld.delta, -0.1), "ladder win rate and week change");
const a = M.eventVs(d.events, "amber-emerald", "ruby-steel"), b = M.eventVs(d.events, "ruby-steel", "amber-emerald");
ok(a.w === 60 && b.w === 50 && near(a.wr + b.wr, 1), "a matchup reads the same from both sides");
const la = M.ladderVs(d.ladder["bo3-all"], "amber-emerald", "ruby-steel"), lb = M.ladderVs(d.ladder["bo3-all"], "ruby-steel", "amber-emerald");
ok(near(la.wr, 0.65) && near(la.wr + lb.wr, 1) && M.ladderVs(null, "a", "b").n === 0, "so does the ladder's");
const e = M.edges(d, "bo3-all", rows.map(r => r.k));
ok(e.length === 1 && e[0].a === "amber-emerald", "a lopsided matchup is listed once, favourite first");
ok(M.edges({ ...d, ladder: null }, null, rows.map(r => r.k)).length === 1 && M.metaRows({ ...d, ladder: null }, null).every(r => !r.ld), "works without the ladder");
ok(M.matchupsOf(d, "ruby-steel", "bo3-all", rows.map(r => r.k)).length === 1, "no mirror among the matchups");

// Decks on the ladder: one stored side, read from both.
const cut = { decks: [], dm: { "0|2": [300, 100] } };
ok(M.deckVs(cut, 0, 2).w === 100 && M.deckVs(cut, 2, 0).w === 200 && near(M.deckVs(cut, 0, 2).wr + M.deckVs(cut, 2, 0).wr, 1), "a deck matchup reads the same from both sides");
ok(M.deckVs(cut, 0, 1).n === 0 && M.deckVs({ decks: [] }, 0, 1).n === 0 && M.deckVs(null, 0, 1).n === 0, "no games, or a feed from before deck matchups: nothing, not a crash");
ok(M.deckKey({ k: "amber-ruby", arch: null, name: "X" }) === "amber-ruby|X" && M.deckKey({ k: "amber-ruby", arch: "A", name: null }) === "amber-ruby|A" && M.deckKey({ k: "amber-ruby", arch: null, name: null }) === "amber-ruby|", "a deck's one name");

// An event still being played: shares of the field and of the leaders, each adding up to one.
const fx = JSON.parse(readFileSync(new URL("../live/test/fixtures/me2_1254365.json", import.meta.url), "utf8")), run = M.runningRows(buildModel({ event: fx.event, regs: fx.regs, rounds: fx.rounds, decks: {} }));
ok(run.top === 32 && run.rows.length > 5 && near(run.rows.reduce((x, r) => x + r.share, 0), 1) && near(run.rows.reduce((x, r) => x + r.topShare, 0), 1), "running event: both shares add up");

// Which running events show ink pairs: only their own page says, and a DLC can be listed as 1 player.
const at = new Date("2026-12-19T18:00:00Z"), row = (id, name, players) => ({ id, name, start_datetime: "2026-12-19T15:00:00Z", timer_end_datetime: "2026-12-19T18:30:00Z", updated_at: "2026-12-19T17:59:00Z", display_status: "inProgress", starting_player_count: players, tournament_phases: [] });
const list = [...Array.from({ length: 30 }, (_, i) => row(100 + i, "Weekly " + i, 40 - i)), row(1, "DLC Tampa Main Event 1", 1)], asked = [];
const now = await loadLiveNow(async u => { if (u.includes("/events/?")) return { count: list.length, results: list }; const id = Number(u.match(/events\/(\d+)\//)[1]); asked.push(id); if (id === 101) throw new Error("down"); if (id === 102) return { _error: 502 };
  return { id, tournament_phases: [{ effective_show_deck_descriptor_to_opponents: id === 1 || id === 100 }] }; }, { now: +at });
ok(now.events.filter(e => e.pairs).map(e => e.id).sort().join() === "1,100", "pairs marked on the two that show them: " + now.events.filter(e => e.pairs).map(e => e.id));
ok(asked.length === 20 && asked.includes(1) && now.events.length === 31, "twenty pages asked at most, the DLC among them, and an event that didn't answer stays listed");

// The Worker: one cache key, the feed passed through, a missing row is a 404 the page hides.
const store = new Map(), pending = [];
globalThis.caches = { default: { match: async r => { const h = store.get(r.url); return h && h.clone(); }, put: async (r, res) => { store.set(r.url, res); } } };
globalThis.fetch = () => { throw new Error("network touched"); };
let asks = [], answer = [];
const get = q => liveApi(new Request("https://packs.ink/live-api/meta" + q), {}, { waitUntil: p => pending.push(p) }, { sbRpc: async () => { throw new Error("no rpc"); }, sbGet: async p => { asks.push(p); if (!answer) throw new Error("sb 404"); return answer; } });
ok((await get("")).status === 404, "nothing published yet: 404"); await Promise.all(pending.splice(0)); store.clear(); asks = [];
answer = null; ok((await get("")).status === 502, "table missing: an error, not a crash"); await Promise.all(pending.splice(0));
ok(store.size === 0, "an error is not cached"); asks = [];
answer = [{ data: { v: 1, events: [{ id: 5 }], ladder: null } }];
const r = await get("?junk=1"); await Promise.all(pending.splice(0));
ok(r.status === 200 && (await r.json()).events[0].id === 5 && asks[0] === "live_meta?select=data&id=eq.1", "the feed: " + asks[0]);
await get("?junk=2");
ok(asks.length === 1 && store.size === 1, "junk params share the cache key");
console.log(`live meta: ${n} passed`);
