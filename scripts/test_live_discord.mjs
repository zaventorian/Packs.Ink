// test_live_discord.mjs — guard for the Discord side of /live (discord/src/live*.js).
//
//   node scripts/test_live_discord.mjs
//
// Offline. Starts live/tools/dev.mjs (the replay server) on a free port with two finished
// events replayed round by round — DLC London (11 Swiss rounds, byes, no-opponent rows,
// draws, a Day 2) and a CCQ (8 Swiss + a top-8 cut) — and runs the REAL poller against it
// with an in-memory store and a recording sender. What it pins:
//   * every followed player's pairing and result is posted exactly once per round, per
//     channel, over a whole event; a second tick changes nothing
//   * a bye is announced in the pairing and never gets a result post
//   * a gap (the cron missing a round) still posts the missed results, once
//   * a failed post (5xx) is retried and posts once; a refused one (403) is not retried
//   * the results batch holds back until every followed player reported (or the round ends)
//   * feed channels get one summary per round and one final, with the right winner
//   * a finished event is marked done and not read again
//   * /live follow, unfollow, following, feed, unfeed and the player autocomplete
//   * bulk follow: players: text -> a select menu of matches -> follows; the 25-per-channel cap
//   * saved teams: save (picker or from follows), list, delete, watch (attach members registered
//     in the event), unwatch (removes only what the team added); a late registrant is attached by the poller
//   * the end-of-round team recap (one post a round, results + who they lost to + record + rank move)
//   * events by name or store, the /live setup panel (rights rechecked on every press) and the buttons under posts
//   * best-of-pair alerts: opt-in, only when a pair's leader changed, never for round 1, no re-ask
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const url = (p) => new URL(p, "file:///" + ROOT.replace(/\\/g, "/") + "/").href;
const { makeLiveApi, parseEventRef } = await import(url("discord/src/live.js"));
const { pollLive, keyOf } = await import(url("discord/src/livepoll.js"));
const { liveCommand, liveRefusal, liveAutocomplete, findPlayer, liveComponent, liveEphemeral, matchPlayers, parseLiveId, MAX_FOLLOWS_PER_EVENT } = await import(url("discord/src/livecmd.js"));
const { discordSender, supabaseStore } = await import(url("discord/src/livestore.js"));
const { buildModel, bestOfPairs, standings } = await import(url("live/engine.mjs"));
const { bestPairsChanges, resultsMessage } = await import(url("discord/src/live.js"));
const { handleInteraction } = await import(url("discord/src/interactions.js"));

let fails = 0, passes = 0;
const ok = (c, m) => { if (c) passes++; else { fails++; console.log("FAIL " + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m}: got ${JSON.stringify(a)} want ${JSON.stringify(b)}`);

// ── fixtures: the same files the dev server replays ──────────────────────
const fx = (f) => JSON.parse(readFileSync(join(ROOT, "live/test/fixtures", f), "utf8"));
const ME2 = fx("me2_1254365.json"), CCQ = fx("ccq_1325866.json");
// The replayed events are weeks old: the poller's clock is told it is an hour after the last table was touched.
const lastTouch = (d) => Math.max(...Object.values(d.rounds).flatMap((r) => r.matches.map((m) => Date.parse(m[11]) || 0))) + 3600e3;
let CLOCK = lastTouch(ME2);
const poll = (o) => pollLive({ now: () => CLOCK, ...o });
const roundIds = (d) => d.event.phases.flatMap((p) => p.rounds.map((r) => r.id));

// ── the replay server ────────────────────────────────────────────────────
const port = await new Promise((res) => { const s = createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => res(p)); }); });
const child = spawn(process.execPath, [join(ROOT, "live/tools/dev.mjs"), "--port", String(port), "--speed", "3600",
  "--replay", join(ROOT, "live/test/fixtures/me2_1254365.json"), "--replay", join(ROOT, "live/test/fixtures/ccq_1325866.json")],
{ stdio: ["ignore", "pipe", "pipe"] });
let childErr = "";
child.stderr.on("data", (d) => { childErr += d; });
await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error("dev server did not start: " + childErr)), 15000);
  child.stdout.on("data", (d) => { if (String(d).includes("live dev server")) { clearTimeout(t); res(); } });
  child.on("exit", (c) => rej(new Error("dev server exited " + c + " " + childErr)));
});
const BASE = `http://127.0.0.1:${port}`;
const jump = async (event, g, frac = 0) => (await fetch(`${BASE}/live-api/_replay?event=${event}&g=${g}&frac=${frac}&pause=1`)).json();

try {
  await main();
} finally {
  child.kill();
}
console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);

// ── fakes ────────────────────────────────────────────────────────────────
function fakeStore(follows = [], feeds = [], watches = []) {
  const posts = new Map();
  const calls = { claim: 0, posted: 0, watches: 0, attach: 0 };
  return {
    follows: async () => follows.map((f) => ({ created_at: "2026-01-01", player_handle: "x", ...f })),
    feeds: async () => feeds.map((f) => ({ options: {}, ...f })),
    watches: async () => { calls.watches++; return watches.map((w) => ({ options: {}, ...w })); },
    attach: async (rows) => { calls.attach++; for (const r of rows) if (!follows.some((f) => f.channel_id === r.channel_id && String(f.rph_event_id) === String(r.rph_event_id) && f.player_uid === r.player_uid)) follows.push(r); },
    done: async (ids) => new Set(ids.filter((i) => posts.has(`live:${i}:done`))),
    // Like the Supabase adapter: only this event's keys of the asked rounds (+ finals), and a 1,000-row page.
    posted: async (id, roundIds = []) => {
      calls.posted++;
      const keys = [...posts.keys()].filter((k) => k.startsWith(`live:${id}:`) && !k.endsWith(":done")
        && (k.startsWith(`live:${id}:final:`) || roundIds.some((r) => k.includes(`:${r}`))));
      return new Set(keys.slice(0, 1000));
    },
    claim: async (rows) => { calls.claim++; const got = []; for (const r of rows) if (!posts.has(r.key)) { posts.set(r.key, { ch: r.channel_id, message_id: null }); got.push(r.key); } return got; },
    release: async (keys) => { for (const k of keys) posts.delete(k); },
    sent: async (keys, ch, id) => { for (const k of keys) posts.get(k).message_id = id; },
    posts, calls,
  };
}
// Records every message; `fail` is a queue of statuses to answer with before succeeding.
function fakeSender(fail = []) {
  const sent = [];
  const attempts = [];
  let n = 0;
  const send = async (ch, payload) => {
    attempts.push(ch);
    const st = fail.shift();
    if (st) return { ok: false, status: st, id: null };
    sent.push({ ch, payload });
    return { ok: true, status: 200, id: String(++n) };
  };
  return { send, sent, attempts };
}
// What each message was about: [{ch, title, subjects:[handles that start a line]}]
function subjectsOf(m) {
  const e = m.payload.embeds[0];
  const lines = String(e.description || "").split("\n");
  const subj = lines.map((l) => (l.match(/^(?:(?:✅|❌|🤝) )?\*\*(P\d+)\*\*/) || [])[1]).filter(Boolean);
  return { ch: m.ch, title: e.title, subjects: subj, e };
}
// Count (channel, kind, round title, handle) over all sent messages.
function tally(sent) {
  const t = new Map();
  for (const m of sent) {
    const s = subjectsOf(m);
    const kind = / pairings$/.test(s.title) ? "pair" : / results$/.test(s.title) ? "res" : / complete$/.test(s.title) ? "sum" : "final";
    for (const h of s.subjects) { const k = `${s.ch}|${kind}|${s.title}|${h}`; t.set(k, (t.get(k) || 0) + 1); }
    if (kind === "sum" || kind === "final") { const k = `${s.ch}|${kind}|${s.title}`; t.set(k, (t.get(k) || 0) + 1); }
  }
  return t;
}

async function main() {
  // ── refs ───────────────────────────────────────────────────────────────
  eq(parseEventRef("1254365"), "1254365", "ref: bare id");
  eq(parseEventRef(" https://tcg.ravensburgerplay.com/events/1254365/ "), "1254365", "ref: RPH link");
  eq(parseEventRef("https://packs.ink/live/1254365?x=1"), "1254365", "ref: packs.ink path link");
  eq(parseEventRef("https://packs.ink/live?e=1254365&t=standings"), "1254365", "ref: packs.ink page link");
  eq(parseEventRef("https://packs.ink/live?t=top&e=1254365"), "1254365", "ref: packs.ink page link, e later");
  eq(parseEventRef("https://packs.ink/compete?t=top&e=1254365"), "1254365", "ref: the page's new address");
  eq(parseEventRef("https://example.com/foo"), null, "ref: junk");
  eq(parseEventRef("12345678901"), null, "ref: too long");

  // ── scenario A: a whole 11-round event, three channels ─────────────────
  const E1 = String(ME2.event.id);
  const rids = roundIds(ME2);
  const roundMatches = rids.map((id) => ME2.rounds[id].matches);
  const playedIn = (g, u) => roundMatches[g - 1].find((m) => m[1] === u || m[4] === u);
  const isByeRow = (m) => m[7] === "y" || m[7] === "n";
  // a player who dropped early (fewest rounds) must not block or empty a post
  const roundsPlayed = (u) => rids.filter((_, i) => playedIn(i + 1, u)).length;
  const dropper = ME2.regs.map((r) => r[0]).filter((u) => roundsPlayed(u) >= 2).sort((a, b) => roundsPlayed(a) - roundsPlayed(b))[0];
  ok(roundsPlayed(dropper) < 11, `fixture has a player who left early (${dropper}, ${roundsPlayed(dropper)} rounds)`);
  const A = [38620, 55248, 9227, 38565, 31617, 9523, 24749, dropper];
  const follows = [
    ...A.map((u) => ({ channel_id: "chA", rph_event_id: E1, player_uid: u })),
    ...[9227, 24749].map((u) => ({ channel_id: "chB", rph_event_id: E1, player_uid: u })),
    { channel_id: "chF", rph_event_id: E1, player_uid: 9227 },
  ];
  const feeds = [{ channel_id: "chF", rph_event_id: E1, options: {} }];
  const store = fakeStore(follows, feeds);
  const { send, sent } = fakeSender();
  const fetches = [];
  const api = makeLiveApi({ base: BASE, fetch: (u, i) => { fetches.push(u); return fetch(u, i); }, cache: new Map() });
  const tick = (extra = {}) => poll({ store, send, api, ...extra });

  await jump(E1, 1, 0);
  let slowest = 0;
  for (let g = 1; g <= rids.length; g++) {
    for (const frac of [0, 0.5, 1]) {
      await jump(E1, g, frac);
      const t0 = performance.now();
      await tick();
      slowest = Math.max(slowest, performance.now() - t0);
    }
    const before = sent.length;
    await tick();
    await tick();
    eq(sent.length, before, `round ${g}: two more ticks post nothing`);
  }
  console.log(`  (slowest tick over ${rids.length} rounds, 345 players, incl. local HTTP: ${slowest.toFixed(0)} ms)`);
  const t = tally(sent);
  let wantPair = 0, wantRes = 0, bad = 0;
  const follow = (ch) => follows.filter((f) => f.channel_id === ch).map((f) => f.player_uid);
  for (const ch of ["chA", "chB", "chF"]) {
    for (let g = 1; g <= rids.length; g++) {
      for (const u of follow(ch)) {
        const m = playedIn(g, u);
        if (!m) continue;
        const pk = `${ch}|pair|Round ${g} pairings|P${u}`;
        wantPair++;
        if (t.get(pk) !== 1) { bad++; console.log("  pairing count", pk, t.get(pk)); }
        const rk = `${ch}|res|Round ${g} results|P${u}`;
        if (isByeRow(m)) { if (t.has(rk)) { bad++; console.log("  bye got a result post", rk); } } else {
          wantRes++;
          if (t.get(rk) !== 1) { bad++; console.log("  result count", rk, t.get(rk)); }
        }
      }
    }
  }
  ok(bad === 0, "A: every followed player's pairing and result posted exactly once per round and channel");
  const totalPlayerLines = [...t.entries()].filter(([k]) => /\|(pair|res)\|/.test(k)).length;
  eq(totalPlayerLines, wantPair + wantRes, "A: nothing extra was posted for anyone else");
  ok([...t.entries()].every(([, n]) => n === 1), "A: no line anywhere posted twice");
  // the dropper: followed all event, posts stop when they stop playing, and nothing was empty
  ok(sent.every((m) => (m.payload.embeds[0].description || m.payload.embeds[0].fields) && m.payload.embeds.length === 1), "A: no empty message");
  ok(sent.every((m) => JSON.stringify(m.payload).length < 5500), "A: every message fits Discord's embed limit");

  // a bye in round 1: announced as a bye, with a record, no result post
  const byeMsg = sent.map(subjectsOf).find((s) => s.ch === "chA" && s.title === "Round 1 pairings");
  ok(byeMsg && /\*\*P38620\*\* \(0-0\) — \*\*bye\*\*/.test(byeMsg.e.description), "A: the round-1 bye is announced as a bye");
  const pairEx = sent.map(subjectsOf).find((s) => s.ch === "chA" && s.title === "Round 4 pairings");
  ok(pairEx && /\*\* \(\d+-\d+(-\d+)?\) — table \*\*\d+\*\* vs \*\*P\d+\*\* \(\w+\/\w+, \d+-\d+/.test(pairEx.e.description), "A: a pairing names the table, the opponent and the record");
  // the new record in a result is the engine's: recompute it from the full model
  const full = buildModel({ event: { ...ME2.event }, regs: ME2.regs, rounds: ME2.rounds });
  const res5 = sent.map(subjectsOf).filter((s) => s.ch === "chA" && s.title === "Round 5 results");
  const line5 = res5.flatMap((s) => s.e.description.split("\n")).find((l) => l.includes("**P9227**"));
  const st5 = (await import(url("live/engine.mjs"))).standings(full, { through: 5 }).find((s) => s.uid === 9227);
  ok(line5 && line5.includes(`now **${st5.w}-${st5.l}${st5.d ? "-" + st5.d : ""}**`), `A: the new record in a result is the engine's (${line5})`);

  // feed: one summary per round, one final, never a pairing/result line for non-followed players
  const feedSums = sent.map(subjectsOf).filter((s) => s.ch === "chF" && / complete$/.test(s.title));
  eq(feedSums.map((s) => s.title), rids.slice(0, -1).map((_, i) => `Round ${i + 1} complete`), "A: one summary per round, the last round's covered by the final");
  const finals = sent.map(subjectsOf).filter((s) => s.ch === "chF" && / — final$/.test(s.title));
  eq(finals.length, 1, "A: the final posts once");
  const sum3 = feedSums[2].e;
  eq(sum3.fields.map((f) => f.name), ["Standings", "Top tables", "Undefeated", "Followed here"], "A: a summary: standings, top tables, undefeated, followed");
  ok(!sent.some((m) => m.ch === "chB" && / complete$| — final$/.test(m.payload.embeds[0].title)), "A: a follow-only channel gets no summaries");
  const placed1 = ME2.regs.find((r) => r[7] === 1);
  ok(placed1 && finals[0].e.description.startsWith(`#1: **${placed1[1]}**`) && !finals[0].e.description.includes("🏆"), `A: Main Event 2 has no top cut, so #1 and no winner (${placed1 && placed1[1]})`);
  const bestF = finals[0].e.fields.find((f) => f.name === "Best of each ink pair");
  ok(bestF && bestF.value.includes(`**${placed1[1]}**`) && bestF.value.split("\n").length > 3, "A: the final lists the Best Ofs, by final placement");

  if (process.env.LIVE_DUMP) for (const ti of ["Round 4 pairings", "Round 5 results", "Round 5 complete", " — final"]) console.log(JSON.stringify(sent.find((m) => m.payload.embeds[0].title.includes(ti)).payload.embeds[0], null, 1));

  // finished event: marked done, and not read again
  ok(store.posts.has(`live:${E1}:done`), "A: finished event is marked done");
  const nBefore = fetches.length;
  await tick(); await tick();
  eq(fetches.length, nBefore, "A: a done event costs no more fetches");

  // ── B: the cron misses a round entirely ────────────────────────────────
  {
    const st = fakeStore([...[9227, 24749, 31617].map((u) => ({ channel_id: "chG", rph_event_id: E1, player_uid: u }))],
      [{ channel_id: "chG", rph_event_id: E1, options: {} }]);
    const s = fakeSender();
    const a = makeLiveApi({ base: BASE, fetch, cache: new Map() });
    const run = () => poll({ store: st, send: s.send, api: a });
    await jump(E1, 5, 0); await run();
    await jump(E1, 5, 0.5); // no tick: the cron missed this half round
    await jump(E1, 6, 0); await run(); await run();
    const tt = tally(s.sent);
    const want = [9227, 24749, 31617].filter((u) => playedIn(5, u) && !isByeRow(playedIn(5, u)));
    ok(want.every((u) => tt.get(`chG|res|Round 5 results|P${u}`) === 1), "B: round-5 results the cron missed are posted once, after round 6 is paired");
    ok(tt.get("chG|sum|Round 5 complete") === 1, "B: the missed round summary posts once");
    ok([9227, 24749, 31617].every((u) => !playedIn(6, u) || tt.get(`chG|pair|Round 6 pairings|P${u}`) === 1), "B: round 6 pairings posted");
  }

  // ── C: failed posts ────────────────────────────────────────────────────
  {
    const mk = (fail) => { const st = fakeStore([{ channel_id: "chH", rph_event_id: E1, player_uid: 9227 }]); const s = fakeSender(fail); return { st, s, run: () => poll({ store: st, send: s.send, api: makeLiveApi({ base: BASE, fetch, cache: new Map() }) }) }; };
    await jump(E1, 2, 0);
    let x = mk([500]);
    await x.run();
    eq(x.s.sent.length, 0, "C: a 500 posts nothing");
    ok(![...x.st.posts.keys()].some((k) => k.includes(":pair:")), "C: a failed post gives its claim back");
    await x.run(); await x.run();
    eq(x.s.sent.length, 1, "C: the retry posts once, a later tick adds nothing");
    x = mk([403]);
    await x.run(); await x.run(); await x.run();
    eq(x.s.attempts.length, 1, "C: a refused post (403) is not retried every minute");
    // a concurrent tick: both try, only one claims
    const st2 = fakeStore([{ channel_id: "chH", rph_event_id: E1, player_uid: 9227 }]);
    const s2 = fakeSender();
    const mkRun = () => poll({ store: st2, send: s2.send, api: makeLiveApi({ base: BASE, fetch, cache: new Map() }) });
    await Promise.all([mkRun(), mkRun()]);
    eq(s2.sent.length, 1, "C: two overlapping ticks post once");
  }

  // ── D: batching ────────────────────────────────────────────────────────
  {
    const g = 3;
    const ms = roundMatches[g - 1].filter((m) => !isByeRow(m));
    const order = ms.map((m, i) => i).sort((a, b) => String(ms[a][11]).localeCompare(String(ms[b][11])) || (ms[a][0] - ms[b][0]));
    const early = ms[order[0]][1], late = ms[order[order.length - 1]][1];
    const st = fakeStore([early, late].map((u) => ({ channel_id: "chI", rph_event_id: E1, player_uid: u })));
    const s = fakeSender();
    const a = makeLiveApi({ base: BASE, fetch, cache: new Map() });
    const run = (o) => poll({ store: st, send: s.send, api: a, batchMs: Infinity, ...o });
    await jump(E1, g, 0); await run();
    eq(s.sent.length, 1, "D: pairings: one message for both followed players");
    await jump(E1, g, 0.5); await run();
    eq(s.sent.length, 1, "D: one reported, one still playing: the result is held");
    await jump(E1, g, 1); await run(); await run();
    eq(s.sent.length, 2, "D: round complete: both results in ONE message");
    eq(subjectsOf(s.sent[1]).subjects.sort(), [`P${early}`, `P${late}`].sort(), "D: the batch has both players");
  }

  // ── E: a cut: results say advances/out, the final names the champion ───
  {
    const E2 = String(CCQ.event.id);
    CLOCK = lastTouch(CCQ);
    const crids = roundIds(CCQ);
    const lastM = CCQ.rounds[crids[crids.length - 1]].matches[0];
    const champ = lastM[7] === "a" ? lastM[1] : lastM[4];
    const champName = lastM[7] === "a" ? lastM[2] : lastM[5];
    const cutPlayers = [...new Set(CCQ.rounds[crids[8]].matches.flatMap((m) => [m[1], m[4]]))].filter(Boolean).slice(0, 6);
    const st = fakeStore(cutPlayers.map((u) => ({ channel_id: "chJ", rph_event_id: E2, player_uid: u })), [{ channel_id: "chJ", rph_event_id: E2, options: {} }]);
    const s = fakeSender();
    const a = makeLiveApi({ base: BASE, fetch, cache: new Map() });
    for (let g = 1; g <= crids.length; g++) for (const frac of [0, 1]) { await jump(E2, g, frac); await poll({ store: st, send: s.send, api: a }); }
    await poll({ store: st, send: s.send, api: a });
    const tt = tally(s.sent);
    ok([...tt.values()].every((n) => n === 1), "E: nothing posted twice over a whole cut event");
    const txt = s.sent.map((m) => m.payload.embeds[0].description || "").join("\n");
    ok(/advances/.test(txt) && /— out/.test(txt), "E: cut results say advances / out");
    ok(/wins the event/.test(txt), "E: the champion's result says so");
    const titles = s.sent.map((m) => m.payload.embeds[0].title);
    ok(titles.includes("Round 9 pairings") === false && titles.some((x) => /Quarterfinals pairings/.test(x)), `E: cut rounds are named (${titles.filter((x) => /pairings/.test(x)).slice(-3).join(", ")})`);
    const fin = s.sent.find((m) => / — final$/.test(m.payload.embeds[0].title));
    ok(fin && fin.payload.embeds[0].description.startsWith(`🏆 **${champName}**`), `E: the final names the champion (${champName} ${champ})`);
    ok(/Finalist/.test(fin.payload.embeds[0].description) && /Semifinalist/.test(fin.payload.embeds[0].description), "E: the final lists finalist and semifinalists");
    ok(st.posts.has(`live:${E2}:done`), "E: marked done");
  }

  // ── G: an abandoned event (started weeks ago, nothing played since) is dropped ──
  {
    CLOCK = Date.now();
    await jump(E1, 4, 1);
    const st = fakeStore([{ channel_id: "chK", rph_event_id: E1, player_uid: 9227 }]);
    const s = fakeSender();
    const a = makeLiveApi({ base: BASE, fetch: (u, i) => { fetches.push(u); return fetch(u, i); }, cache: new Map() });
    await poll({ store: st, send: s.send, api: a });
    await poll({ store: st, send: s.send, api: a });
    const n0 = fetches.length;
    await poll({ store: st, send: s.send, api: a });
    eq(fetches.length, n0, "G: an abandoned event is marked done and not read again");
    CLOCK = lastTouch(ME2);
  }

  // ── H: RPH lists a cut round only once it is paired: the last listed round can be a quarterfinal ──
  {
    const { resultsMessage, roundLabel, finalMessage } = await import(url("discord/src/live.js"));
    const E2 = CCQ.event.id;
    const crids = roundIds(CCQ);
    const trimmed = structuredClone(CCQ.event);
    trimmed.phases[1].rounds = trimmed.phases[1].rounds.slice(0, 1); // only the quarterfinals exist so far
    const m = buildModel({ event: trimmed, regs: CCQ.regs, rounds: Object.fromEntries(crids.slice(0, 9).map((id) => [id, CCQ.rounds[id]])) });
    const qf = m.rounds[m.rounds.length - 1];
    eq(roundLabel(m, qf), "Quarterfinals", "H: a lone listed cut round of eight is the quarterfinals, not the final");
    const winners = qf.matches.map((x) => (x[7] === "a" ? x[1] : x[4]));
    const msg = resultsMessage(m, qf, winners);
    ok(msg && !/wins the event|finalist/.test(msg.embeds[0].description) && /advances/.test(msg.embeds[0].description), "H: quarterfinal results never say 'wins the event'");
    const fin = finalMessage(m, []);
    ok(!fin || !fin.embeds[0].description.startsWith("🏆 **" + (qf.matches[0][7] === "a" ? qf.matches[0][2] : qf.matches[0][5])), "H: a quarterfinal winner is not announced as the champion");
    void E2;
  }

  // ── I: subrequest budget: a tick that cannot afford a post holds, claims nothing ──
  {
    const st = fakeStore([{ channel_id: "chL", rph_event_id: E1, player_uid: 9227 }]);
    const s = fakeSender();
    await jump(E1, 7, 0);
    const a = makeLiveApi({ base: BASE, fetch, cache: new Map() });
    const o = await poll({ store: st, send: s.send, api: a, spare: () => 3 });
    ok(o.messages === 0 && st.posts.size === 0 && o.held >= 1, "I: with no subrequests to spare, nothing is claimed or posted");
    const o2 = await poll({ store: st, send: s.send, api: a, spare: () => 40 });
    ok(o2.messages === 1, "I: with budget it posts");
  }

  // ── F: the commands, against the replay server ─────────────────────────
  await jump(E1, 6, 0.5);
  const db = fakeDb();
  const deps = { db, fetch, liveApiBase: BASE };
  const it = (sub, options, extra = {}) => ({ data: { name: "live", options: [{ name: sub, type: 1, options }] }, guild_id: "G1", channel_id: "C1",
    member: { user: { id: "U1" }, permissions: "0" }, authorizing_integration_owners: { 0: "G1" }, ...extra });
  const opts = (o) => Object.entries(o).map(([name, value]) => ({ name, value, type: typeof value === "boolean" ? 5 : 3 }));

  let r = await liveCommand(it("event", opts({ event: `https://tcg.ravensburgerplay.com/events/${E1}/` })), deps);
  const ee = r.embeds[0];
  if (process.env.LIVE_DUMP) console.log(JSON.stringify(ee, null, 1));
  ok(/London/.test(ee.title) && ee.url === `https://packs.ink/compete?e=${E1}`, "F: /live event: title and link");
  eq(ee.fields.map((f) => f.name).slice(0, 3), ["Round", "Standings", "Undefeated"], "F: /live event fields");
  ok(/Round 6 of 11 — \d+\/\d+ tables reported/.test(ee.fields[0].value) || /Round 6 — \d+\/\d+/.test(ee.fields[0].value), `F: current round and reported x/y (${ee.fields[0].value})`);
  eq(ee.fields[1].value.split("\n").length, 8, "F: top 8 standings");
  ok(/\*\*P\d+\*\* — \d+-\d+(-\d+)? · \d+ pts/.test(ee.fields[1].value), "F: standings carry records");
  ok((await liveCommand(it("event", opts({ event: "nonsense" })), deps)).content.includes("couldn't find an event"), "F: /live event: a bad ref says so");
  ok((await liveCommand(it("event", opts({ event: "999999999" })), deps)).content.includes("couldn't read"), "F: /live event: an unknown event says so");

  const ev9227 = await liveCommand(it("follow", opts({ event: E1, player: "9227" })), deps);
  ok(ev9227.embeds && /Following P9227/.test(ev9227.embeds[0].title), "F: follow by autocomplete value");
  await liveCommand(it("follow", opts({ event: E1, player: "p24749" })), deps);
  eq(db.tables.live_follows.length, 2, "F: two follows saved");
  await liveCommand(it("follow", opts({ event: E1, player: "9227" })), deps);
  eq(db.tables.live_follows.length, 2, "F: following twice keeps one row");
  const row = db.tables.live_follows[0];
  eq([row.channel_id, row.guild_id, row.discord_user_id, row.player_handle, typeof row.rph_event_id], ["C1", "G1", "U1", "P9227", "number"], "F: follow row");
  ok((await liveCommand(it("follow", opts({ event: E1, player: "zzzz-nobody" })), deps)).content.includes("No player named"), "F: unknown player");
  ok((await liveCommand(it("follow", opts({ event: E1, player: "P4" })), deps)).content.includes("More than one"), "F: ambiguous player asks to pick");
  const fl = await liveCommand(it("following", []), deps);
  ok(/P9227/.test(fl.embeds[0].fields[0].value) && /\d+-\d+/.test(fl.embeds[0].fields[0].value) && /table \d+ vs|bye this round|won|lost|drew/.test(fl.embeds[0].fields[0].value), `F: /live following shows record and table (${fl.embeds[0].fields[0].value.split("\n")[0]})`);

  const ac = await liveAutocomplete(it("follow", [{ name: "event", value: E1, type: 3 }, { name: "player", value: "p922", type: 3, focused: true }]), deps);
  ok(ac.length >= 1 && ac.some((c) => c.name === "P9227" && c.value === "9227") && ac.length <= 25, "F: player autocomplete reads the event's roster");
  const ac2 = await liveAutocomplete(it("unfollow", [{ name: "player", value: "24", type: 3, focused: true }]), deps);
  ok(ac2.length === 1 && ac2[0].value === `${E1}:24749`, "F: unfollow autocomplete lists this channel's follows");
  eq(await liveAutocomplete(it("follow", [{ name: "event", value: "junk", type: 3 }, { name: "player", value: "p", type: 3, focused: true }]), deps), [], "F: no event, no suggestions");

  const refused = await liveCommand(it("unfollow", opts({ player: `${E1}:9227` }), { member: { user: { id: "U2" }, permissions: "0" } }), deps);
  ok(/Only the person who followed/.test(refused.content) && db.tables.live_follows.length === 2, "F: someone else cannot unfollow");
  await liveCommand(it("unfollow", opts({ player: `${E1}:9227` })), deps);
  eq(db.tables.live_follows.length, 1, "F: unfollow removes the row");
  await liveCommand(it("unfollow", opts({ player: "p24749" }), { member: { user: { id: "U2" }, permissions: String(1n << 4n) } }), deps);
  eq(db.tables.live_follows.length, 0, "F: a channel manager can unfollow anyone");

  ok(liveRefusal(it("feed", opts({ event: E1 })), deps).content.includes("manage channels"), "F: feed needs Manage Channels");
  ok(liveRefusal(it("follow", opts({ event: E1, player: "x" }), { guild_id: undefined }), deps).content.includes("in a server"), "F: follow refuses outside a server");
  ok(liveRefusal(it("follow", opts({ event: E1, player: "x" }), { authorizing_integration_owners: { 1: "U1" } }), deps).content.includes("Add the bot"), "F: follow refuses when only user-installed");
  ok(liveRefusal(it("event", opts({ event: E1 }), { guild_id: undefined }), deps) === null, "F: /live event works anywhere");
  ok(liveRefusal(it("follow", opts({ event: E1, player: "x" })), { db: { hasService: false } }).content.includes("isn't switched on"), "F: no service key: not switched on");
  const manager = { member: { user: { id: "U1" }, permissions: String(1n << 4n) } };
  ok(liveRefusal(it("feed", opts({ event: E1 }), manager), deps) === null, "F: a channel manager can set up a feed");
  const fr = await liveCommand(it("feed", opts({ event: E1, top_tables: false }), manager), deps);
  ok(/Done/.test(fr.content), "F: feed set up");
  eq(db.tables.live_feeds[0].options, { round_summary: true, top_tables: false, cut_line: true, final: true, best_pairs: false }, "F: feed options saved");
  await liveCommand(it("feed", opts({ event: E1 }), manager), deps);
  eq(db.tables.live_feeds.length, 1, "F: a feed set twice stays one row");
  await liveCommand(it("unfeed", opts({ event: E1 }), manager), deps);
  eq(db.tables.live_feeds.length, 0, "F: unfeed removes it");

  eq(findPlayer([[1, "Alice"], [2, "Alicia"]], "alic").near.length, 2, "F: findPlayer ambiguous");
  eq(findPlayer([[1, "Alice"], [2, "Alicia"]], "alice").hit[0], 1, "F: findPlayer exact");

  // ── J: bulk follow — search, then tick the names ───────────────────────
  {
    await jump(E1, 6, 0.5);
    const regs = ME2.regs;
    const m1 = matchPlayers(regs, "P92");
    ok(m1.rows.length >= 2 && m1.rows.every((r) => /P92/.test(r[1])), "J: a tag matches every handle containing it");
    const m2 = matchPlayers(regs, "P9227, p24749, nobody-here");
    eq(m2.rows.map((r) => String(r[1])).sort(), ["P24749", "P9227"], "J: a comma list matches each name");
    eq(m2.unmatched, ["nobody-here"], "J: a name that matches no one is reported");
    const m3 = matchPlayers([[1, "Al"], [2, "Alex"], [3, "Alexa"]], "Al, alex");
    eq(m3.rows.map((r) => r[0]).sort(), [1, 2], "J: an exact handle wins over longer ones containing it");
    const big = matchPlayers(regs, "P");
    ok(big.rows.length === 25 && big.more === regs.length - 25, "J: a menu holds 25 and says how many more matched");
    ok(matchPlayers(regs, "").rows.length === 0, "J: empty search matches nothing");
    eq(parseLiveId("lv|f|1254365"), { kind: "f", eventId: "1254365", team: null, menu: false }, "J: picker id (follow)");
    eq(parseLiveId("lv|s|1254365|Team Zaven"), { kind: "s", eventId: "1254365", team: "Team Zaven", menu: false }, "J: picker id (save)");
    ok(parseLiveId("cl|r|x") === null && parseLiveId("lv|x|1") === null, "J: other ids are not ours");

    const db2 = fakeDb();
    const deps2 = { db: db2, fetch, liveApiBase: BASE };
    const it2 = (sub, options, extra = {}) => ({ data: { name: "live", options: [{ name: sub, type: 1, options }] }, guild_id: "G1", channel_id: "C1",
      member: { user: { id: "U1" }, permissions: "0" }, authorizing_integration_owners: { 0: "G1" }, ...extra });
    const itTeam = (sub, options, extra = {}) => ({ data: { name: "live", options: [{ name: "team", type: 2, options: [{ name: sub, type: 1, options }] }] }, guild_id: "G1", channel_id: "C1",
      member: { user: { id: "U1" }, permissions: "0" }, authorizing_integration_owners: { 0: "G1" }, ...extra });
    const pick = (id, values, extra = {}) => ({ type: 3, data: { custom_id: id, values: values.map(String) }, guild_id: "G1", channel_id: "C1",
      member: { user: { id: "U1" }, permissions: "0" }, authorizing_integration_owners: { 0: "G1" }, ...extra });

    ok(liveEphemeral(it2("follow", opts({ event: E1, players: "P92" }))) && !liveEphemeral(it2("follow", opts({ event: E1, player: "9227" }))), "J: the picker is private to the asker, one follow still answers the channel");
    ok(liveEphemeral(itTeam("save", opts({ name: "X", event: E1 }))) && liveEphemeral(itTeam("list", [])) && !liveEphemeral(itTeam("watch", opts({ team: "X", event: E1 }))), "J: team save/list/delete are private, watch answers the channel");

    const menu = await liveCommand(it2("follow", opts({ event: E1, players: "P9227, P24749, P38620" })), deps2);
    const sel = menu.components[0].components[0];
    ok(sel.type === 3 && sel.options.length === 3 && sel.max_values === 3 && sel.min_values === 1 && sel.options.every((o) => !o.default), "J: players: answers with a multi-select of the matches, none pre-ticked (Discord only sends a changed selection)");
    ok(sel.custom_id === `lv|f|${E1}` && sel.custom_id.length <= 100 && sel.options.every((o) => o.label.length <= 100 && o.description.length <= 100), "J: ids and labels fit Discord's limits");
    eq(db2.tables.live_follows.length, 0, "J: nothing is followed until the menu is submitted");
    const bigMenu = await liveCommand(it2("follow", opts({ event: E1, players: "P" })), deps2);
    ok(bigMenu.components[0].components[0].options.length === 25 && /more matched/.test(bigMenu.content), "J: a broad search lists 25 and asks to narrow");
    ok((await liveCommand(it2("follow", opts({ event: E1, players: "zzzz-nobody" })), deps2)).content.includes("matches"), "J: a search with no hits says so");
    ok((await liveCommand(it2("follow", opts({ event: E1 })), deps2)).content.includes("`players`"), "J: follow with neither player nor players explains");
    eq((await liveCommand(it2("follow", opts({ event: E1, player: "9227" })), deps2)).embeds[0].title, "Following P9227", "J: the single-player path still works");

    const done = await liveComponent(pick(sel.custom_id, [9227, 24749, 38620]), deps2);
    eq(db2.tables.live_follows.length, 3, "J: submitting the menu follows the ticked players (9227 was already followed)");
    const said = done._announce;
    ok(said && /Following 2 players/.test(said.embeds[0].title) && /Already following: 1/.test(said.embeds[0].description), `J: the confirmation counts new and already-followed (${said && said.embeds[0].title})`);
    ok(/Posted in the channel/.test(done.content) && !done.embeds.length && !done.components.length, "J: the private picker is replaced by a short line, the confirmation goes to the channel");
    ok(db2.tables.live_follows.every((f) => f.channel_id === "C1" && f.guild_id === "G1" && f.discord_user_id === "U1"), "J: follow rows carry the channel, server and who asked");
    // the Worker side: a follow-up POST (public: no ephemeral flag) THEN the picker is edited
    {
      const calls = [], jobs = [];
      const hdeps = { ...deps2, appId: "APP", waitUntil: (p) => jobs.push(p), fetch: async (u, init) => { if (!/webhooks/.test(u)) return fetch(u, init); calls.push({ u, method: init.method, body: JSON.parse(init.body) }); return { ok: true, status: 200, json: async () => ({}), text: async () => "", clone() { return this; } }; } };
      const db3 = fakeDb(); hdeps.db = db3;
      const res = await handleInteraction({ ...pick(sel.custom_id, [9227, 24749]), type: 3, token: "TOK", application_id: "APP", id: "I1" }, hdeps);
      await Promise.all(jobs);
      ok(res.type === 6, "J: a pick is acknowledged as a deferred update");
      ok(calls.length === 2 && calls[0].method === "POST" && /webhooks\/APP\/TOK$/.test(calls[0].u) && !((calls[0].body.flags || 0) & 64) && /Following 2 players/.test(calls[0].body.embeds[0].title), "J: the confirmation is a public follow-up (no ephemeral flag)");
      ok(calls[1].method === "PATCH" && /@original$/.test(calls[1].u) && /Posted in the channel/.test(calls[1].body.content) && !("_announce" in calls[1].body), "J: the picker is then edited to a short line, with no internal fields sent");
      const failing = [], fj = [];
      const fdeps = { ...hdeps, db: fakeDb(), waitUntil: (p) => fj.push(p), fetch: async (u, init) => { if (!/webhooks/.test(u)) return fetch(u, init); failing.push({ method: init.method, body: JSON.parse(init.body) }); const okk = init.method !== "POST"; return { ok: okk, status: okk ? 200 : 403, json: async () => ({}), text: async () => "", clone() { return this; } }; }, sleep: async () => {} };
      await handleInteraction({ ...pick(sel.custom_id, [9227, 24749]), type: 3, token: "TOK", application_id: "APP", id: "I2" }, fdeps);
      await Promise.all(fj);
      ok(failing.at(-1).method === "PATCH" && /Following 2 players/.test(failing.at(-1).body.embeds[0].title), "J: if the channel post is refused the picker shows the confirmation instead, never a false 'posted'");
    }
    const fwd = await liveComponent(pick(sel.custom_id, [9227], { guild_id: undefined }), deps2);
    ok(/in a server/.test(fwd.content), "J: a menu submitted outside a server is refused");

    // the cap: 25 per channel per event
    const manyUids = ME2.regs.map((r) => r[0]).filter((u) => ![9227, 24749, 38620].includes(u)).slice(0, 24);
    await liveComponent(pick(sel.custom_id, manyUids.slice(0, 22)), deps2);
    eq(db2.tables.live_follows.length, 25, "J: the channel is at 25 followed");
    const capped = await liveComponent(pick(sel.custom_id, manyUids.slice(22, 24)), deps2);
    ok(db2.tables.live_follows.length === 25 && /Not added/.test(capped.embeds[0].description), "J: past the cap nothing is added and the answer says who was left out");

    // ── K: saved teams ───────────────────────────────────────────────────
    const tdb = fakeDb();
    const tdeps = { db: tdb, fetch, liveApiBase: BASE };
    const tmenu = await liveCommand(itTeam("save", opts({ name: "Crew", event: E1, players: "P9227, P24749, P38620" })), tdeps);
    const tsel = tmenu.components[0].components[0];
    eq(tsel.custom_id, `lv|s|${E1}|Crew`, "K: save asks through the same picker, with the team name in the id");
    ok(/Tick who is on/.test(tmenu.content), "K: the picker says it saves a team");
    eq(tdb.tables.live_teams.length, 0, "K: nothing is saved until the menu is submitted");
    const saved = await liveComponent(pick(tsel.custom_id, [9227, 24749, 38620]), tdeps);
    ok(/Saved team Crew/.test(saved.embeds[0].title) && tdb.tables.live_teams.length === 1 && tdb.tables.live_team_members.length === 3, "K: submitting saves the team and its three players");
    eq([tdb.tables.live_teams[0].guild_id, tdb.tables.live_teams[0].name_key, tdb.tables.live_teams[0].created_by], ["G1", "crew", "U1"], "K: team row is per server, keyed lower-case, by its creator");
    await liveComponent(pick(tsel.custom_id, [9227, 24749]), tdeps);
    ok(tdb.tables.live_teams.length === 1 && tdb.tables.live_team_members.length === 2, "K: saving the same name again replaces the members (it stays one team)");
    ok((await liveComponent(pick(tsel.custom_id.replace("Crew", "crew"), [9227, 24749]), tdeps)).embeds[0].title.startsWith("Updated"), "K: names are case-insensitive");
    const stranger = { member: { user: { id: "U2" }, permissions: "0" } };
    ok(/saved by someone else/.test((await liveComponent(pick(tsel.custom_id, [9227], stranger), tdeps)).content), "K: someone else cannot overwrite a team");
    ok(/1 to 24/.test((await liveCommand(itTeam("save", opts({ name: "bad|name", event: E1, players: "P9" })), tdeps)).content), "K: a team name with a bar is refused");
    await liveCommand(itTeam("save", opts({ name: "Two", event: E1 })), tdeps).then((r) => ok(/follow them in this channel first/.test(r.content), "K: save with no players and no follows explains"));
    // from this channel's follows
    await liveCommand(it2("follow", opts({ event: E1, player: "9523" })), tdeps);
    await liveCommand(it2("follow", opts({ event: E1, player: "31617" })), tdeps);
    const fromFollows = await liveCommand(itTeam("save", opts({ name: "Two", event: E1 })), tdeps);
    ok(/Saved team Two/.test(fromFollows.embeds[0].title) && tdb.tables.live_team_members.filter((m) => m.team_id === tdb.tables.live_teams[1].id).length === 2, "K: with no players the team is who the channel follows in that event");
    const list = await liveCommand(itTeam("list", []), tdeps);
    ok(list.embeds[0].fields.length === 2 && /Crew · 2/.test(list.embeds[0].fields[0].name), "K: list shows each team and its size");
    const tac = await liveAutocomplete(itTeam("watch", [{ name: "team", value: "cr", type: 3, focused: true }]), tdeps);
    eq(tac, [{ name: "Crew", value: "Crew" }], "K: team autocomplete lists the server's teams");
    const pac = await liveAutocomplete(itTeam("save", [{ name: "event", value: E1, type: 3 }, { name: "players", value: "p", type: 3, focused: true }]), tdeps);
    eq(pac, [], "K: players: has no autocomplete");
    ok(liveRefusal(itTeam("watch", opts({ team: "Crew", event: E1 }), { guild_id: undefined }), tdeps).content.includes("in a server"), "K: team commands refuse outside a server");
    ok(liveRefusal(itTeam("watch", opts({ team: "Crew", event: E1 })), tdeps) === null && liveRefusal(itTeam("list", []), { db: { hasService: false } }).content.includes("isn't switched on"), "K: team commands are open to everyone, but need the service key");

    // watch: attach the members registered in the event
    await liveCommand(itTeam("watch", opts({ team: "Crew", event: E1 }), { channel_id: "C9" }), tdeps).then((w) => {
      const fl = tdb.tables.live_follows.filter((f) => f.channel_id === "C9");
      ok(fl.length === 2 && fl.every((f) => f.team_id === tdb.tables.live_teams[0].id && f.rph_event_id === Number(E1)), "K: watch follows the team's members registered in the event");
      ok(/follows 2 of 2/.test(w.embeds[0].description) && /recap/.test(w.embeds[0].description), `K: watch says who was attached and that a recap follows (${w.embeds[0].description.split("\n")[0]})`);
    });
    eq(tdb.tables.live_team_watches.length, 1, "K: the watch is recorded for the poller");
    await liveCommand(itTeam("watch", opts({ team: "Crew", event: E1 }), { channel_id: "C9" }), tdeps);
    ok(tdb.tables.live_team_watches.length === 1 && tdb.tables.live_follows.filter((f) => f.channel_id === "C9").length === 2, "K: watching twice changes nothing");
    await liveCommand(it2("follow", opts({ event: E1, player: "9523" })), { ...tdeps }).then(() => 0);
    // a team member also followed by hand survives an unwatch
    await liveCommand(itTeam("save", opts({ name: "Solo", event: E1, players: "P38620" })), tdeps).then(async (m) => { await liveComponent(pick(m.components[0].components[0].custom_id, [38620]), tdeps); });
    await liveCommand(it2("follow", opts({ event: E1, player: "38620" }), { channel_id: "C9" }), tdeps);
    await liveCommand(itTeam("watch", opts({ team: "Solo", event: E1, recap: false }), { channel_id: "C9" }), tdeps);
    eq(tdb.tables.live_team_watches.find((w) => w.options.recap === false).options, { recap: false }, "K: recap:false is kept on the watch");
    ok(tdb.tables.live_follows.find((f) => f.channel_id === "C9" && f.player_uid === 38620).team_id === undefined, "K: a player already followed by hand is not claimed by the team");
    const un = await liveCommand(itTeam("unwatch", opts({ team: "Crew", event: E1 }), { channel_id: "C9" }), tdeps);
    ok(/2 follows/.test(un.content) && tdb.tables.live_follows.filter((f) => f.channel_id === "C9").length === 1, "K: unwatch drops the follows the team added, not the hand-added one");
    ok(/wasn't being watched/.test((await liveCommand(itTeam("unwatch", opts({ team: "Crew", event: E1 }), { channel_id: "C9" }), tdeps)).content), "K: unwatching what isn't watched says so");
    ok(/no team called/.test((await liveCommand(itTeam("watch", opts({ team: "Nope", event: E1 })), tdeps)).content), "K: an unknown team says so");
    // delete
    ok(/Only the person/.test((await liveCommand(itTeam("delete", opts({ team: "Crew" }), stranger), tdeps)).content), "K: someone else cannot delete a team");
    await liveCommand(itTeam("delete", opts({ team: "Crew" })), tdeps);
    ok(tdb.tables.live_teams.length === 2 && !tdb.tables.live_team_watches.some((w) => w.team_id === 1), "K: delete removes the team and its watches");
    // teams cap
    const cdb = fakeDb();
    for (let i = 0; i < 10; i++) cdb.tables.live_teams.push({ id: 100 + i, guild_id: "G1", name: "T" + i, name_key: "t" + i, created_by: "U1" });
    ok(/already has 10 teams/.test((await liveComponent(pick(tsel.custom_id, [9227]), { ...tdeps, db: cdb })).content), "K: a server holds at most 10 teams");
  }

  // ── L: the poller with teams, recap and best-of-pair ───────────────────
  {
    const E = E1;
    const full = buildModel({ event: ME2.event, regs: ME2.regs, rounds: ME2.rounds });
    const teamUids = [9227, 24749, 38620, 55248, dropper];
    const members = teamUids.map((u) => ({ player_uid: u, player_handle: "P" + u }));
    const watch = (ch, extra = {}) => ({ channel_id: ch, guild_id: "G1", rph_event_id: E, team_id: 7, options: {}, created_by: "U1", name: "Crew", members, ...extra });
    // chR: team watch only (recap); chS: watch + a feed (summary without "Followed here"); chQ: recap off; chP: feed with best_pairs; chN: feed without it
    const follows = [];
    const feeds = [
      { channel_id: "chS", rph_event_id: E, options: {} },
      { channel_id: "chP", rph_event_id: E, options: { best_pairs: true, round_summary: false, final: false } },
      { channel_id: "chN", rph_event_id: E, options: { round_summary: false, final: false } },
      { channel_id: "chO", rph_event_id: E, options: { round_summary: false, final: false, best_pairs: false } },
    ];
    const st = fakeStore(follows, feeds, [watch("chR"), watch("chS"), watch("chQ", { options: { recap: false } })]);
    const { send, sent } = fakeSender();
    let apiCalls = 0;
    const api = makeLiveApi({ base: BASE, fetch: (u, i) => { apiCalls++; return fetch(u, i); }, cache: new Map() });
    await jump(E, 1, 0);
    const perTick = [];
    for (let g = 1; g <= rids.length; g++) {
      for (const frac of [0, 0.5, 1]) { await jump(E, g, frac); apiCalls = 0; await poll({ store: st, send, api }); perTick.push(apiCalls); }
      const before = sent.length;
      await poll({ store: st, send, api }); await poll({ store: st, send, api });
      eq(sent.length, before, `L: round ${g}: two more ticks post nothing`);
    }
    const titles = (ch) => sent.filter((m) => m.ch === ch).map((m) => m.payload.embeds[0].title);
    const recaps = (ch) => titles(ch).filter((t) => / team recap$/.test(t));
    eq(recaps("chR"), rids.map((_, i) => `Round ${i + 1} team recap`), "L: a watching channel gets exactly one recap per round");
    ok(recaps("chQ").length === 0, "L: recap:false posts no recap");
    ok(recaps("chS").length === rids.length, "L: a channel with a feed gets the recap too");
    const sums = sent.filter((m) => m.ch === "chS" && / complete$/.test(m.payload.embeds[0].title));
    ok(sums.length === rids.length - 1 && sums.every((m) => !m.payload.embeds[0].fields.some((f) => f.name === "Followed here")), "L: the summary (the last round's is the final) drops its 'Followed here' block when the recap carries it");
    // the pairing/result posts of the attached members: attach happened (chR had no follows at all)
    ok(follows.some((f) => f.channel_id === "chR" && f.team_id === 7) && st.calls.attach >= 1, "L: the poller attached the team's members to the channel");
    const memberFollows = follows.filter((f) => f.channel_id === "chR").map((f) => f.player_uid).sort((a, b) => a - b);
    eq(memberFollows, [...teamUids].sort((a, b) => a - b), "L: every registered member was followed, once");
    // recap content against the full model
    const recapAt = (g) => sent.find((m) => m.ch === "chR" && m.payload.embeds[0].title === `Round ${g} team recap`).payload.embeds[0];
    const r5 = recapAt(5), d5 = r5.description;
    ok(/\*\*Crew\*\* — this round \d+ won, \d+ lost/.test(d5), "L: recap opens with the team's round tally");
    let linesChecked = 0;
    for (const u of teamUids) {
      const h = full.players.get(u).hist.find((x) => x.g === 5);
      if (!h || h.res === "B") continue;
      const line = d5.split("\n").find((l) => l.startsWith(`**P${u}**`));
      ok(!!line, `L: recap lists P${u}`);
      if (!line) continue;
      linesChecked++;
      if (h.res === "L") ok(/ — Lost \d–\d to \*\*/.test(line) && line.includes(h.oppName), `L: a loss names who they lost to (${line})`);
      if (h.res === "W") ok(/ — Won \d–\d vs \*\*/.test(line), "L: a win says who was beaten");
      if (h.oppPair) ok(line.includes(`(${h.oppPair.split("-").map((x) => x[0].toUpperCase() + x.slice(1)).join("/")})`), `L: the opponent's ink pair is shown (${line})`);
      ok(/ · \d+-\d+(-\d+)? · #\d+ \((up \d+|down \d+|no change)\)/.test(line), `L: record, rank and move (${line})`);
    }
    ok(linesChecked >= 3, "L: several members checked");
    ok(!/\(up|\(down|\(no change/.test(recapAt(1).description), "L: round 1 has no rank move to show");
    const droppedRound = rids.findIndex((_, i) => !full.players.get(dropper).hist.find((x) => x.g === i + 1)) + 1;
    ok(droppedRound > 0 && new RegExp(`Not in this round: .*P${dropper}`).test(recapAt(droppedRound).description), "L: a member with no table that round is listed as not in it");
    ok(sent.every((m) => JSON.stringify(m.payload).length < 5500), "L: recaps fit Discord's embed limit");

    // best of each ink pair
    const bestSent = (ch) => sent.filter((m) => m.ch === ch && / best of each ink pair$/.test(m.payload.embeds[0].title));
    ok(bestSent("chN").length === 0 && bestSent("chO").length === 0 && bestSent("chR").length === 0, "L: pair alerts are opt-in: off, or absent on an old feed row, posts none");
    const swissG = full.swissRounds.map((r) => r.g);
    const expected = swissG.map((g) => ({ g, ch: bestPairsChanges(full, { g, type: "swiss" }) }));
    const wantMsgs = expected.filter((x) => x.ch).length;
    ok(wantMsgs >= 1, `L: the replay has pair leaders that change (${wantMsgs} rounds)`);
    eq(bestSent("chP").map((m) => m.payload.embeds[0].title), expected.filter((x) => x.ch).map((x) => `Round ${x.g} best of each ink pair`), "L: a message exactly in the rounds where a pair's leader changed");
    ok(!bestSent("chP").some((m) => m.payload.embeds[0].title.startsWith("Round 1 ")), "L: round 1 is the baseline, not fifteen changes");
    for (const x of expected.filter((y) => y.ch)) {
      const d = bestSent("chP").find((m) => m.payload.embeds[0].title === `Round ${x.g} best of each ink pair`).payload.embeds[0].description;
      ok(x.ch.every((c) => d.includes(c.name) && d.includes(c.was.name)), `L: round ${x.g} names the new leader and the old one of every changed pair`);
    }
    const bestKeys = [...st.posts.keys()].filter((k) => k.startsWith(`live:${E}:best:chP:`));
    eq(bestKeys.length, swissG.length, "L: every Swiss round is claimed once, changed or not (no re-asking)");
    // the engine's own answer for the final standings agrees with the last message's leaders
    const finalBest = bestOfPairs(full);
    ok(finalBest.length >= 8, "L: engine best-of-pairs sees the event's ink pairs");
    console.log(`  (API fetches per tick over the event: max ${Math.max(...perTick)}, median ${perTick.sort((a, b) => a - b)[perTick.length >> 1]}; watch reads ${st.calls.watches}, attaches ${st.calls.attach})`);

    // a late registrant: not in the roster on the first look, followed (and paired) once they appear
    await jump(E, 6, 0.5);
    const lf = [];
    const lst = fakeStore(lf, [], [watch("chL", { team_id: 8, members: [{ player_uid: 9227, player_handle: "P9227" }, { player_uid: 24749, player_handle: "P24749" }] })]);
    const ls = fakeSender();
    let hide = true;
    const lapi = { event: async (id) => { const d = await api.event(id); return hide ? { ...d, regs: d.regs.filter((r) => r[0] !== 9227) } : d; }, round: (r) => api.round(r) };
    await poll({ store: lst, send: ls.send, api: lapi });
    eq(lf.map((f) => f.player_uid), [24749], "L: only the registered member is followed at first");
    hide = false;
    await poll({ store: lst, send: ls.send, api: lapi });
    eq(lf.map((f) => f.player_uid).sort((a, b) => a - b), [9227, 24749], "L: the member who registers later is followed on the next tick");
    ok(lf.every((f) => f.team_id === 8 && f.guild_id === "G1"), "L: attached rows carry the team and server");
    const pr = ls.sent.map(subjectsOf).filter((s) => / pairings$/.test(s.title));
    ok(pr.some((s) => s.subjects.includes("P9227")), "L: and gets their pairing in that same tick");
    const attachCalls = lst.calls.attach;
    await poll({ store: lst, send: ls.send, api: lapi });
    eq(lst.calls.attach, attachCalls, "L: nothing new to attach: no write");
    // an event already over is not attached to
    const fin = fakeStore([], [], [watch("chZ", { rph_event_id: CCQ.event.id })]);
    const fapi = makeLiveApi({ base: BASE, fetch, cache: new Map() });
    await jump(String(CCQ.event.id), 1, 0);
    await poll({ store: fin, send: fakeSender().send, api: fapi });
    ok(fin.calls.watches === 1, "L: a tick reads the watches once");

    // a pair alert in an event that doesn't show ink pairs: quiet, claimed, no message
    await jump(String(CCQ.event.id), 3, 1);
    const nf = fakeStore([], [{ channel_id: "chC", rph_event_id: CCQ.event.id, options: { best_pairs: true, round_summary: false, final: false } }], []);
    const ns = fakeSender();
    CLOCK = lastTouch(CCQ);
    await poll({ store: nf, send: ns.send, api: fapi });
    ok(ns.sent.length === 0 && [...nf.posts.keys()].some((k) => k.includes(":best:chC:")), "L: no ink pairs shown: nothing posted, the round is claimed so it isn't asked again");
    const c1 = nf.calls.claim;
    await poll({ store: nf, send: ns.send, api: fapi });
    eq(nf.calls.claim, c1, "L: and the next tick does not plan it again");
    CLOCK = lastTouch(ME2);
  }

  // ── M: per-match insight in the results post ──────────────────────────
  {
    const model = buildModel({ event: ME2.event, regs: ME2.regs, rounds: ME2.rounds });
    const r = model.rounds.find((x) => x.g === 4);
    const lost = [...model.players.values()].find((p) => { const h = p.hist.find((x) => x.g === 4); return h && h.res === "L" && h.oppPair; });
    const msg = resultsMessage(model, r, [lost.uid]);
    const line = msg.embeds[0].description;
    const h = lost.hist.find((x) => x.g === 4);
    ok(line.includes(`(${h.oppPair.split("-").map((x) => x[0].toUpperCase() + x.slice(1)).join("/")}, `) && /\(\w+\/\w+, \d+-\d+/.test(line), `M: a result names the opponent's ink pair and the record they came in with (${line})`);
  }

  // ── the adapters ───────────────────────────────────────────────────────
  {
    const calls = [];
    const f = async (u, init) => { calls.push({ u: String(u), init }); return { ok: true, status: 200, clone() { return this; }, json: async () => ({ id: "m1" }), text: async () => "[]" }; };
    const send = discordSender({ token: "TKN", fetch: f, api: "https://discord.test/api/v10" });
    const out = await send("123", { embeds: [{ title: "x" }] });
    ok(out.ok && out.id === "m1" && calls[0].u === "https://discord.test/api/v10/channels/123/messages", "adapter: POST /channels/{id}/messages");
    ok(calls[0].init.headers.Authorization === "Bot TKN" && JSON.parse(calls[0].init.body).allowed_mentions.parse.length === 0, "adapter: bot token header, nobody is pinged");
    const dbCalls = [];
    const sb = supabaseStore({ getService: async (t, p) => { dbCalls.push([t, p]); return []; }, insertIgnore: async (t, rows) => { dbCalls.push([t, rows]); return rows; } });
    await sb.posted("77", [5]); await sb.done(["1", "2"]); await sb.claim([{ key: "k", channel_id: "c" }]);
    // migration 214: the watches come with their team's members in one read; without the table: none
    const wCalls = [];
    const sw = supabaseStore({ getService: async (t, p) => { wCalls.push([t, p]); return [{ channel_id: "c", guild_id: "g", rph_event_id: 5, team_id: 1, options: {}, created_by: "u", team: { name: "Crew", members: [{ player_uid: 1, player_handle: "A" }] } }, { team_id: 2, team: null }]; },
      insertIgnore: async (t, rows, c) => { wCalls.push([t, rows, c]); return rows; } });
    const ws = await sw.watches();
    ok(ws.length === 1 && ws[0].name === "Crew" && ws[0].members.length === 1 && /live_team_members/.test(wCalls[0][1].select), "adapter: watches read the team and its members in one request");
    await sw.attach([{ channel_id: "c", rph_event_id: 5, player_uid: 1 }]);
    ok(wCalls[1][0] === "live_follows" && wCalls[1][2] === "channel_id,rph_event_id,player_uid", "adapter: attach inserts only follows that are not there");
    const swMissing = await supabaseStore({ getService: async () => { const e = new Error("x"); e.code = "PGRST205"; throw e; } }).watches();
    eq(swMissing, [], "adapter: without migration 214 there are no watches (the poller keeps following)");
    ok(dbCalls[0][1].or === "(key.like.live:77:*:5*,key.like.live:77:final:*)" && dbCalls[1][1].key === 'in.("live:1:done","live:2:done")', "adapter: live_posts reads are keyed by event");
  }
  await setupPanel();
  void keyOf;
}

// ── /live: events by name, the setup panel, the buttons under the posts ──
async function setupPanel() {
  const E1 = "1254365", E2 = "1325866";
  await jump(E1, 6, 0.5);
  const ev = (id, name, store, players) => ({ id, name, store, city: "Livonia", players, start: "2027-01-01T19:00:00Z", status: "inProgress" });
  const NOW = [ev(Number(E1), "FPG-Local Qualifier", "Family Pro Gaming", 345), ev(Number(E2), "Friday Hyperia", "Deck Factory", 25), ev(3, "Friday Hyperia", "Game City", 14)];
  const LATER = [{ ...ev(9, "FPG Weekly", "Family Pro Gaming", 8), status: "upcoming" }, { ...ev(10, "FPG Done", "Family Pro Gaming", 8), status: "complete" }];
  let searches = [], down = false;
  // The replay server for events and rounds; /now and /search answered here, so nothing leaves this computer.
  const f = async (u, init) => {
    const p = new URL(u);
    if (p.pathname === "/live-api/now") return new Response(JSON.stringify({ events: NOW }));
    if (p.pathname === "/live-api/search") { searches.push(p.searchParams.get("q")); if (down) throw new Error("down"); return new Response(JSON.stringify({ events: [...NOW, ...LATER].filter((e) => (e.name + e.store).toLowerCase().includes(p.searchParams.get("q").toLowerCase())) })); }
    // The replayed event is weeks old; a channel's own events are only the recent ones.
    if (p.pathname === `/live-api/event/${E1}`) { const d = await (await fetch(u, init)).json(); d.event.start = new Date().toISOString(); return new Response(JSON.stringify(d)); }
    return fetch(u, init);
  };
  const db = fakeDb(), deps = { db, fetch: f, liveApiBase: BASE, log() {} };
  const boss = { user: { id: "U1" }, permissions: String(1n << 4n) }, guest = { user: { id: "U2" }, permissions: "0" };
  const base = { guild_id: "G1", channel_id: "C1", member: boss, authorizing_integration_owners: { 0: "G1" }, token: "tok", application_id: "A" };
  const cmd = (sub, event, extra = {}) => ({ ...base, type: 2, data: { name: "live", options: [{ name: sub, type: 1, options: event == null ? [] : [{ name: "event", value: event, focused: true }] }] }, ...extra });
  // A press through the real router: {type, flags, sent:[{method, url, body}]}.
  const press = async (custom_id, { values, text, member = boss } = {}) => {
    const sent = [], work = [];
    const d = { ...deps, appId: "A", discordApi: "https://discord.test", waitUntil: (p) => work.push(p),
      fetch: async (u, init) => (String(u).startsWith("https://discord.test") ? (sent.push({ method: init.method, url: String(u), body: JSON.parse(init.body) }), new Response("{}")) : f(u, init)) };
    const r = await handleInteraction({ ...base, member, type: text == null ? 3 : 5, data: { custom_id, values, components: text == null ? undefined : [{ type: 1, components: [{ type: 4, custom_id: "text", value: text }] }] } }, d);
    await Promise.all(work);
    return { ...r, sent, body: sent.length ? sent[sent.length - 1].body : null };
  };
  const ids = (p) => p.components.flatMap((r) => r.components).map((c) => c.custom_id || c.url);
  const fits = (p) => p.components.length <= 5 && p.components.every((r) => r.components.length <= 5 && r.components.every((c) => (c.custom_id || "").length <= 100 && (c.options || []).length <= 25 && (c.options || []).every((o) => o.label && o.label.length <= 100 && (o.description || "").length <= 100)))
    && new Set(ids(p)).size === ids(p).length;

  // search
  const ac = (q, sub = "event") => liveAutocomplete(cmd(sub, q), deps);
  eq((await ac("")).map((c) => c.value), [E1, E2, "3"], "K: nothing typed lists what is running");
  eq(searches, [], "K: nothing typed does not search the Play Hub");
  eq((await ac("fpg")).map((c) => c.value), [E1, "9"], "K: a name lists running first, then upcoming, never one that is over");
  ok((await ac("fpg"))[0].name.startsWith("Family Pro Gaming") && (await ac("fpg")).every((c) => c.name.length <= 100), "K: the store leads the label");
  eq((await ac("family pro")).length, 2, "K: a store name finds its events");
  eq(await ac(`https://packs.ink/compete?e=${E1}`), [], "K: a pasted link gets no suggestions");
  down = true;
  eq((await ac("fpg")).map((c) => c.value), [E1], "K: the search being down still lists what is running");
  down = false;
  ok(/FPG|Ravensburger|DLC|Main/.test(JSON.stringify((await liveCommand(cmd("event", "fpg"), deps)).embeds)), "K: a name typed and sent without picking opens the one running match");
  ok(/More than one event/.test((await liveCommand(cmd("event", "friday"), deps)).content), "K: a name with several matches asks");
  ok(/couldn't find/.test((await liveCommand(cmd("event", "zzzz"), deps)).content), "K: a name nothing matches says so");
  const roster = await liveAutocomplete({ ...base, data: { name: "live", options: [{ name: "follow", type: 1, options: [{ name: "event", value: "fpg" }, { name: "player", value: "p922", focused: true }] }] } }, deps);
  ok(roster.some((c) => c.value === "9227"), "K: players are suggested for an event that was typed, not picked");

  // the panel
  ok(liveEphemeral(cmd("setup")), "K: the panel is private");
  ok(liveRefusal(cmd("setup", null, { guild_id: undefined }), deps), "K: the panel needs a server");
  const menu = await liveCommand(cmd("setup"), deps);
  ok(fits(menu) && menu.components[0].components[0].options.length === 3 && ids(menu).includes("lp|g"), "K: no event: a menu of what is running, and search");
  const p1 = (await press("lp|p", { values: [E1] })).body;
  ok(fits(p1) && ids(p1).includes(`lp|o|${E1}`) && !ids(p1).includes(`lp|x|${E1}`), "K: picking an event opens its panel; nothing to stop yet");
  const pg = (await press(`lp|v|${E1}`, { member: guest })).body;
  ok(!ids(pg).includes(`lp|o|${E1}`) && ids(pg).some((i) => i.startsWith("lp|a|")), "K: a member without rights can follow but not change posts");
  await press(`lp|o|${E1}`, { values: ["final"], member: guest });
  eq(db.tables.live_feeds.length, 0, "K: a forged press from a member without rights changes nothing");
  await press(`lp|o|${E1}`, { values: ["round_summary", "top_tables", "final"] });
  eq(db.tables.live_feeds[0].options, { round_summary: true, top_tables: true, cut_line: false, all_results: false, final: true, best_pairs: false }, "K: every option is written, off ones too");
  await press(`lp|o|${E1}`, { values: ["top_tables", "final"] });
  eq([db.tables.live_feeds[0].options.round_summary, db.tables.live_feeds[0].options.top_tables], [false, false], "K: unticking the summary takes the top tables with it");
  await press(`lp|o|${E1}`, { values: [] });
  eq(db.tables.live_feeds.length, 0, "K: nothing ticked removes the feed");

  // forms and pickers
  const form = await press("lp|g");
  ok(form.type === 9 && form.data.custom_id === "lp|g" && form.data.title.length <= 45 && form.data.components[0].components[0].label.length <= 45 && !form.sent.length, "K: search opens a form at once");
  ok((await press("lp|g", { text: "fpg" })).body.embeds.length === 1, "K: the form with one match opens its panel");
  eq((await press("lp|g", { text: "friday" })).body.components[0].components[0].options.length, 2, "K: the form with several matches lists them");
  ok((await press(`lp|a|${E1}|345`)).type === 9, "K: a big roster asks for names");
  const pick = await press(`lp|n|${E1}`, { text: "P9227" });
  ok(pick.type === 5 && pick.data.flags === 64 && pick.body.components[0].components[0].custom_id === `lv|f|${E1}`, "K: the names answer with the usual picker, in a new private message");
  const small = await press(`lp|a|${E1}|36`);
  ok(small.type === 5 && small.data.flags === 64 && fits(small.body) && small.body.components.length === 4 && parseLiveId(small.body.components[1].components[0].custom_id).kind === "f", "K: a small roster is all in menus, each with its own id");

  const menuId = (n) => small.body.components[n].components[0].custom_id, pickOne = (n) => small.body.components[n].components[0].options[0].value;
  const first = await press(menuId(0), { values: [pickOne(0)] });
  eq(first.body.components.length, 4, "K: picking from one menu leaves the others");
  ok(first.sent.length === 2 && /Following 1 player/.test(JSON.stringify(first.sent[0].body)) && !(first.sent[0].body.components || []).length, "K: the channel hears who was followed, without the menus");
  await press(menuId(1), { values: [pickOne(1)] });
  eq(db.tables.live_follows.length, 2, "K: then picking from the next one follows them too");
  await db.del("live_follows", { channel_id: "eq.C1" });

  // rows of old events with HIGHER numbers must not hide the one being played
  for (const id of [2000001, 2000002, 2000003, 2000004, 2000005, 2000006]) await db.upsert("live_follows", [{ channel_id: "C1", guild_id: "G1", rph_event_id: id, player_uid: 1, player_handle: "Old", discord_user_id: "U1", team_id: null }], "channel_id,rph_event_id,player_uid");
  await db.upsert("live_follows", [{ channel_id: "C1", guild_id: "G1", rph_event_id: Number(E1), player_uid: 9227, player_handle: "P9227", discord_user_id: "U1", team_id: null }], "channel_id,rph_event_id,player_uid");
  ok(ids(await liveCommand(cmd("setup"), deps)).includes(`lp|v|${E1}`), "K: the panel opens on the event being played, not on higher-numbered old ones");
  await db.del("live_follows", { channel_id: "eq.C1" });

  // stop: a watched team must not come back
  const team = (await db.upsert("live_teams", [{ guild_id: "G1", name: "Ink", name_key: "ink", created_by: "U1" }], "guild_id,name_key"))[0];
  await db.upsert("live_team_members", [{ team_id: team.id, player_uid: 9227, player_handle: "P9227" }], "team_id,player_uid");
  const follow = (uid, by, team_id = null) => ({ channel_id: "C1", guild_id: "G1", rph_event_id: Number(E1), player_uid: uid, player_handle: "P" + uid, discord_user_id: by, team_id });
  const fill = async () => {
    await db.upsert("live_team_watches", [{ team_id: team.id, guild_id: "G1", channel_id: "C1", rph_event_id: Number(E1), created_by: "U1", options: {} }], "channel_id,rph_event_id,team_id");
    await db.upsert("live_follows", [follow(9227, "U1", team.id), follow(24749, "U2"), { ...follow(24749, "U1"), channel_id: "C2" }], "channel_id,rph_event_id,player_uid");
  };
  await fill();
  const p2 = await liveCommand(cmd("setup"), deps);
  ok(p2.embeds.length === 1 && fits(p2), "K: a channel with one event opens straight on it");
  const dropOf = (p) => (p.components.flatMap((r) => r.components).find((c) => c.custom_id === `lp|u|${E1}`) || { options: [] }).options.map((o) => o.value);
  eq(dropOf(p2), [`t${team.id}`, "24749"], "K: a watched team is stopped as one, not player by player");
  eq(dropOf((await press(`lp|v|${E1}`, { member: guest })).body), ["24749"], "K: a member can stop only who they followed");
  await press(`lp|u|${E1}`, { values: [`t${team.id}`], member: guest });
  eq(db.tables.live_team_watches.length, 1, "K: a forged stop of someone else's team changes nothing");
  await press(`lp|x|${E1}`);
  eq(db.tables.live_follows.length, 3, "K: Stop everything asks first");
  await press(`lp|y|${E1}`, { member: guest });
  eq(db.tables.live_follows.length, 3, "K: only a manager can stop everything");
  await press(`lp|y|${E1}`);
  eq(db.tables.live_follows.map((r) => r.channel_id), ["C2"], "K: Stop everything clears this channel and no other");
  CLOCK = lastTouch(ME2);
  const store = fakeStore(db.tables.live_follows.filter((r) => r.channel_id === "C1"), db.tables.live_feeds, db.tables.live_team_watches), out = fakeSender();
  await poll({ store, send: out.send, api: makeLiveApi({ base: BASE, fetch, cache: new Map() }) });
  eq([out.sent.length, store.calls.attach], [0, 0], "K: the next tick posts nothing and puts nobody back");

  // all results: opt-in, every table once a round, cut rounds too
  {
    const cap = (id, d, o) => { const st = fakeStore([], [{ channel_id: "CA", rph_event_id: id, options: o }]), se = fakeSender(); return { se, tick: () => poll({ store: st, send: se.send, api: makeLiveApi({ base: BASE, fetch, cache: new Map() }) }) }; };
    const only = { round_summary: false, final: false, all_results: true };
    CLOCK = lastTouch(CCQ);
    await jump(E2, 3, 1);
    const a = cap(E2, CCQ, only), b = cap(E2, CCQ, { round_summary: false, final: false });
    await a.tick(); await a.tick(); await b.tick();
    eq([a.se.sent.length, b.se.sent.length], [1, 0], "L: one all-results post a round, and none for a feed that never asked");
    const e = a.se.sent[0].payload.embeds[0], ms = CCQ.rounds[roundIds(CCQ)[2]].matches.filter((m) => m[4] != null);
    const shown = e.description.split("\n").filter((l) => /^T\d+ /.test(l)).length, more = Number((e.description.match(/\[(\d+) more/) || [])[1] || 0);
    ok(/all results/.test(e.title) && shown > 0 && e.description.length <= 4096 && (more ? shown + more >= ms.length : shown === ms.length), `L: every table is listed or counted (${shown} + ${more} of ${ms.length})`);
    await jump(E2, 9, 1); await a.tick();
    eq(a.se.sent[1].payload.embeds[0].description.split("\n").length, 4, "L: a quarterfinal lists its four tables");
    CLOCK = lastTouch(ME2);
    await jump(E1, 3, 1);
    const big = cap(E1, ME2, only); await big.tick();
    const bd = big.se.sent[0].payload.embeds[0].description;
    ok(bd.length <= 4096 && /more on packs\.ink\]\(https:\/\/packs\.ink\/compete\?e=1254365&t=pairings&r=3\)/.test(bd), "L: a 345-player round fits one message and links to the rest");
    await jump(E1, 6, 0.5);
  }

  // the buttons under a post
  const s2 = fakeStore([{ channel_id: "C1", rph_event_id: E1, player_uid: 9227 }]), o2 = fakeSender();
  await poll({ store: s2, send: o2.send, api: makeLiveApi({ base: BASE, fetch, cache: new Map() }) });
  const post = o2.sent[0].payload;
  eq(ids(post), [`lp|a|${E1}|${ME2.regs.length}`, `lp|s|${E1}`, `https://packs.ink/compete?e=${E1}`], "K: a live post carries follow, standings and open");
  const st = await press(`lp|s|${E1}`, { member: guest });
  ok(st.type === 5 && st.data.flags === 64 && /Standings/.test(JSON.stringify(st.body.embeds)), "K: Standings answers in a new private message, so the public post stays");
  ok((await press("lp|zz")).type !== 9, "K: an id that isn't ours is not a form");
}

// A tiny stand-in for makeDb's service calls: eq./in. filters, upsert on a conflict key, insert-if-absent, delete.
function fakeDb() {
  const tables = { live_follows: [], live_feeds: [], live_posts: [], live_teams: [], live_team_members: [], live_team_watches: [] };
  let id = 0;
  const match = (row, params) => Object.entries(params).every(([k, v]) => {
    const t = String(v);
    if (/^eq\./.test(t)) return String(row[k]) === t.slice(3);
    const m = t.match(/^in\.\((.*)\)$/);
    return m ? m[1].split(",").includes(String(row[k])) : true;
  });
  const put = (t, rows, onConflict, merge) => {
    const cols = onConflict.split(","), out = [];
    for (const r of rows) {
      const hit = tables[t].find((x) => cols.every((c) => String(x[c]) === String(r[c])));
      if (hit) { if (merge) { Object.assign(hit, r); out.push(hit); } } else { const row = { id: ++id, ...r }; tables[t].push(row); out.push(row); }
    }
    return out.map((r) => ({ ...r }));
  };
  return {
    hasService: true, tables,
    getService: async (t, params) => tables[t].filter((r) => match(r, params)).map((r) => ({ ...r })).sort((a, b) => (params.order === "id.desc" ? b.id - a.id : 0)),
    upsert: async (t, rows, onConflict) => put(t, rows, onConflict, true),
    insertIgnore: async (t, rows, onConflict) => put(t, rows, onConflict, false),
    del: async (t, params) => {
      const gone = tables[t].filter((r) => match(r, params));
      tables[t] = tables[t].filter((r) => !gone.includes(r));
      if (t === "live_teams") for (const x of ["live_team_members", "live_team_watches"]) tables[x] = tables[x].filter((r) => !gone.some((g) => g.id === r.team_id));
      return gone;
    },
  };
}
