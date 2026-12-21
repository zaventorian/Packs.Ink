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
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const url = (p) => new URL(p, "file:///" + ROOT.replace(/\\/g, "/") + "/").href;
const { makeLiveApi, parseEventRef } = await import(url("discord/src/live.js"));
const { pollLive, keyOf } = await import(url("discord/src/livepoll.js"));
const { liveCommand, liveRefusal, liveAutocomplete, findPlayer } = await import(url("discord/src/livecmd.js"));
const { discordSender, supabaseStore } = await import(url("discord/src/livestore.js"));
const { buildModel } = await import(url("live/engine.mjs"));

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
function fakeStore(follows = [], feeds = []) {
  const posts = new Map();
  const calls = { claim: 0, posted: 0 };
  return {
    follows: async () => follows.map((f) => ({ created_at: "2026-01-01", player_handle: "x", ...f })),
    feeds: async () => feeds.map((f) => ({ options: {}, ...f })),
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
  ok(placed1 && finals[0].e.description.startsWith(`🏆 **${placed1[1]}**`), `A: the final names the real winner (${placed1 && placed1[1]})`);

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
  ok(/London/.test(ee.title) && ee.url === `https://packs.ink/live?e=${E1}`, "F: /live event: title and link");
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
  eq(db.tables.live_feeds[0].options, { round_summary: true, top_tables: false, cut_line: true, final: true }, "F: feed options saved");
  await liveCommand(it("feed", opts({ event: E1 }), manager), deps);
  eq(db.tables.live_feeds.length, 1, "F: a feed set twice stays one row");
  await liveCommand(it("unfeed", opts({ event: E1 }), manager), deps);
  eq(db.tables.live_feeds.length, 0, "F: unfeed removes it");

  eq(findPlayer([[1, "Alice"], [2, "Alicia"]], "alic").near.length, 2, "F: findPlayer ambiguous");
  eq(findPlayer([[1, "Alice"], [2, "Alicia"]], "alice").hit[0], 1, "F: findPlayer exact");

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
    ok(dbCalls[0][1].or === "(key.like.live:77:*:5*,key.like.live:77:final:*)" && dbCalls[1][1].key === 'in.("live:1:done","live:2:done")', "adapter: live_posts reads are keyed by event");
  }
  void keyOf;
}

// A tiny stand-in for makeDb's service calls: eq. filters, upsert on a conflict key, delete.
function fakeDb() {
  const tables = { live_follows: [], live_feeds: [], live_posts: [] };
  let id = 0;
  const match = (row, params) => Object.entries(params).every(([k, v]) => !/^eq\./.test(String(v)) || String(row[k]) === String(v).slice(3));
  return {
    hasService: true, tables,
    getService: async (t, params) => tables[t].filter((r) => match(r, params)).map((r) => ({ ...r })),
    upsert: async (t, rows, onConflict) => {
      const cols = onConflict.split(",");
      for (const r of rows) {
        const hit = tables[t].find((x) => cols.every((c) => String(x[c]) === String(r[c])));
        if (hit) Object.assign(hit, r); else tables[t].push({ id: ++id, ...r });
      }
      return rows;
    },
    del: async (t, params) => { const gone = tables[t].filter((r) => match(r, params)); tables[t] = tables[t].filter((r) => !gone.includes(r)); return gone; },
  };
}
