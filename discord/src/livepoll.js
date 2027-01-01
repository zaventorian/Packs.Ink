// livepoll.js — the cron poller behind /live follow and the round posts of /live setup.
//
// Pure core: every database and Discord call goes through the `store` and
// `send` it is handed, so scripts/test_live_discord.mjs runs it against a
// replayed event with an in-memory store and a recording sender. The Supabase
// and Discord adapters are in livestore.js.
//
//   store.follows()           [{channel_id, rph_event_id, player_uid, player_handle, created_at}]
//   store.feeds()             [{channel_id, rph_event_id, options}]
//   store.watches()           [{channel_id, guild_id, rph_event_id, team_id, options, created_by, name, members:[{player_uid, player_handle}]}] (optional)
//   store.attach(rows)        insert-if-absent follow rows (optional, with watches)
//   store.done(eventIds)      Set of event ids whose tracking is finished
//   store.posted(eventId, roundIds)  Set of that event's live_posts keys for those rounds + its finals
//   store.claim(rows)         insert-if-absent [{key, channel_id}] -> the keys THIS call inserted
//   store.release(keys)       delete keys (the post failed, try again next tick)
//   store.sent(keys, ch, id)  record the Discord message id on those keys
//   send(channelId, payload)  -> {ok, status, id}
//
// What it posts (all keyed in live_posts, so a re-run, a retry or two
// overlapping cron ticks never post twice):
//   pairings  once per round, per channel: the followed players' table, opponent
//             (ink pair, record) and own record. A bye is announced there and
//             needs no result post.
//   results   per channel and round: the followed players' results (W/L/D, games,
//             new record). BATCHED: held until every followed player of that
//             channel in that round has reported, the round is complete, or the
//             oldest waiting result is BATCH_MS old; whichever comes first.
//             Later results of the same round go in a later message.
//   summary   feed channels: when a round completes: standings top 8, top tables,
//             cut line, undefeated count, the followed players' ranks.
//   final     feed channels: the winner and top of the finish, once the event ends.
//   recap     channels that watch a saved team (/live team watch): when a round completes,
//             each member's result, who they lost to, record, rank and move. It replaces the
//             "Followed here" block of that channel's summary.
//   all       feed channels with all_results on: when a round completes, every table's result.
//   best      feed channels with best_pairs on: when a Swiss round completes, the ink pairs
//             whose best finisher changed. Nothing to say = the key is claimed, not posted.
//
// Team watches (store.watches()) are read every tick; a watched event's roster is read anyway,
// so a member who registers after the watch was set is followed as soon as they appear
// (store.attach). That is the only "auto-attach": the Play Hub has no per-player lookup of
// which events someone is in, and scanning every running event's roster each minute is not
// affordable.
//
// Cost control (Workers: ~50 subrequests/tick on the free plan, ~10 ms CPU):
// a tick first PROBES — the follows/feeds, the event, and only the current and
// previous round — and works out which keys are due. Only when something is due
// does it read the rest of the rounds (standings need every round; finished
// ones come from the cache in live.js) and build the model. At most
// MAX_MESSAGES posts per tick; the rest wait for the next minute.
import { flatRounds, focusRounds, started, loadModel, pairingMessage, resultsMessage, summaryMessage, finalMessage, recapMessage, bestPairsMessage, allResultsMessage, postButtons, teamFollowRows, FINISHED } from "./live.js";

export const BATCH_MS = 3 * 60 * 1000;
export const MAX_MESSAGES = 8;
export const MAX_EVENTS = 4;
// An event RPH never closes stays "in progress" for months: stop watching it.
export const STALE_MS = 5 * 24 * 3600 * 1000;
// Started, nothing being played, and no table touched for STALE_MS: abandoned.
const abandoned = (rs, payloads, now) => {
  if (rs.some((r) => r.status === "IN_PROGRESS")) return false;
  let newest = 0;
  for (const p of Object.values(payloads)) for (const m of p.matches || []) newest = Math.max(newest, Date.parse(m[11]) || 0);
  return newest > 0 && now - newest > STALE_MS;
};

export const keyOf = (ev, kind, ch, rid, uid) => `live:${ev}:${kind}:${ch}${rid != null ? ":" + rid : ""}${uid != null ? ":" + uid : ""}`;
export const doneKey = (ev) => `live:${ev}:done`;
const on = (o, k) => !o || o[k] !== false;

const byUid = (payload) => {
  const m = new Map();
  for (const t of (payload && payload.matches) || []) {
    if (t[1] != null) m.set(t[1], t);
    if (t[4] != null) m.set(t[4], t);
  }
  return m;
};
const isBye = (t) => t[7] === "y" || t[7] === "n";

/**
 * What is due for one event, from its follows/feeds, the keys already posted and
 * the raw tables of the current and previous round. Pure.
 */
export function planEvent({ ev, follows, feeds, posted, payloads, watches = [], roster = null, now = Date.now(), batchMs = BATCH_MS }) {
  const rs = flatRounds(ev);
  const { cur, prev } = focusRounds(rs);
  const items = [];
  const finishedFlag = ev.lifecycle === FINISHED;
  if (!cur) return { items, finished: finishedFlag, rs, cur, prev };
  const last = rs[rs.length - 1];
  const lastPayload = payloads[last.id];
  const finished = finishedFlag || (last.type === "cut" && last.status === "COMPLETE" && lastPayload && lastPayload.total === 1);

  const chans = [...new Set([...follows.map((f) => f.channel_id), ...feeds.map((f) => f.channel_id), ...watches.map((w) => w.channel_id)])];
  for (const ch of chans) {
    const mine = follows.filter((f) => f.channel_id === ch).map((f) => f.player_uid);
    const feed = feeds.find((f) => f.channel_id === ch);
    const plannedPair = new Set();

    // 1. pairings of the round being played
    if (mine.length && cur.status === "IN_PROGRESS" && payloads[cur.id] && payloads[cur.id].total > 0) {
      const t = byUid(payloads[cur.id]);
      const uids = [], keys = [];
      for (const u of mine) {
        const m = t.get(u);
        if (!m) continue;
        const pk = keyOf(ev.id, "pair", ch, cur.id, u);
        if (posted.has(pk)) continue;
        uids.push(u); keys.push(pk); plannedPair.add(u);
        // A bye (or an unseated loss) has no result to wait for: the pairing post says it.
        if (isBye(m)) keys.push(keyOf(ev.id, "res", ch, cur.id, u));
      }
      if (uids.length) items.push({ kind: "pair", ch, round: cur, uids, keys });
    }

    // 2. results of the current and the previous round (a fast round can complete and the
    //    next be paired inside one minute, or the cron can miss a minute)
    for (const r of [prev, cur]) {
      if (!r || !mine.length || !payloads[r.id]) continue;
      const t = byUid(payloads[r.id]);
      // Only players we announced (or are announcing now) for this round.
      const cands = mine.filter((u) => t.has(u) && !isBye(t.get(u))
        && (plannedPair.has(u) && r === cur || posted.has(keyOf(ev.id, "pair", ch, r.id, u))));
      const waiting = cands.filter((u) => !posted.has(keyOf(ev.id, "res", ch, r.id, u)));
      const ready = waiting.filter((u) => t.get(u)[7] !== "p");
      if (!ready.length) continue;
      const allIn = cands.every((u) => t.get(u)[7] !== "p");
      const oldest = Math.max(...ready.map((u) => now - (Date.parse(t.get(u)[11]) || now)));
      if (!(r.status === "COMPLETE" || finished || allIn || oldest >= batchMs)) continue;
      items.push({ kind: "res", ch, round: r, uids: ready, keys: ready.map((u) => keyOf(ev.id, "res", ch, r.id, u)) });
    }

    // 3. team recap: the round that just completed, for the teams this channel watches
    const done = cur.status === "COMPLETE" ? cur : prev;
    let recapPlanned = false;
    if (done && done.status === "COMPLETE" && payloads[done.id]) {
      const teams = watches.filter((w) => w.channel_id === ch && (w.options || {}).recap !== false)
        .map((w) => ({ name: w.name, uids: (w.members || []).map((m) => m.player_uid).filter((u) => !roster || roster.has(String(u))) }))
        .filter((t) => t.uids.length);
      if (teams.length) {
        recapPlanned = true;
        const k = keyOf(ev.id, "recap", ch, done.id);
        if (!posted.has(k)) items.push({ kind: "recap", ch, round: done, key: k, keys: [k], teams, quiet: true });
      }
    }

    // 4. feed: round summary, best of each ink pair, then the final
    if (feed) {
      const o = feed.options || {};
      if (on(o, "round_summary") && done && done.status === "COMPLETE" && payloads[done.id]
        && !(finished && on(o, "final") && done.g === last.g)) {
        const k = keyOf(ev.id, "sum", ch, done.id);
        if (!posted.has(k)) items.push({ kind: "sum", ch, round: done, key: k, keys: [k], o, followed: recapPlanned ? [] : mine });
      }
      // Opt-in, this and the next: an older feed row has no key, which must NOT read as on.
      if (o.all_results === true && done && done.status === "COMPLETE" && payloads[done.id]) {
        const k = keyOf(ev.id, "all", ch, done.id);
        if (!posted.has(k)) items.push({ kind: "all", ch, round: done, key: k, keys: [k], quiet: true });
      }
      if (o.best_pairs === true && done && done.status === "COMPLETE" && done.type === "swiss" && payloads[done.id]) {
        const k = keyOf(ev.id, "best", ch, done.id);
        if (!posted.has(k)) items.push({ kind: "best", ch, round: done, key: k, keys: [k], quiet: true });
      }
      if (on(o, "final") && finished) {
        const k = keyOf(ev.id, "final", ch);
        if (!posted.has(k)) items.push({ kind: "final", ch, key: k, keys: [k], o, followed: mine });
      }
    }
  }
  return { items, finished, rs, cur, prev };
}

/**
 * One cron tick. `api` is makeLiveApi(); `spare()` says how many subrequests the invocation may still make
 * (livestore.js counts them; Workers allow 50 on the free plan). Returns {messages, failed, events, held} for the logs.
 */
export async function pollLive({ store, send, api, now = Date.now, batchMs = BATCH_MS, maxMessages = MAX_MESSAGES, maxEvents = MAX_EVENTS,
  spare = () => Infinity, log = () => {} }) {
  const out = { messages: 0, failed: 0, events: 0, held: 0 };
  const [follows, feeds, watches] = await Promise.all([store.follows(), store.feeds(), store.watches ? store.watches() : []]);
  const ids = [...new Set([...follows.map((f) => String(f.rph_event_id)), ...feeds.map((f) => String(f.rph_event_id)), ...watches.map((w) => String(w.rph_event_id))])];
  if (!ids.length) return out;
  const finishedIds = await store.done(ids);
  let budget = maxMessages;

  // Rotate by the minute so events that have not started cannot hold the slots of a running one.
  const live = ids.filter((i) => !finishedIds.has(i));
  const off = live.length ? Math.floor(now() / 60000) % live.length : 0;
  for (const id of [...live.slice(off), ...live.slice(0, off)].slice(0, maxEvents)) {
    if (budget <= 0 || spare() < 8) { out.held++; continue; }
    const data = await api.event(id);
    if (!data || !data.event) continue;
    out.events++;
    const ev = data.event;
    const eFollows = follows.filter((f) => String(f.rph_event_id) === id);
    const eFeeds = feeds.filter((f) => String(f.rph_event_id) === id);
    const eWatches = watches.filter((w) => String(w.rph_event_id) === id);
    // A watched team's members who have registered since the last look: follow them now (before
    // the event starts too, so round 1's pairing reaches them).
    if (eWatches.length && ev.lifecycle !== FINISHED && store.attach) {
      for (const w of eWatches) {
        const have = new Set(eFollows.filter((f) => f.channel_id === w.channel_id).map((f) => String(f.player_uid)));
        const a = teamFollowRows({ regs: data.regs, members: w.members, have, eventId: id, channelId: w.channel_id, guildId: w.guild_id, userId: w.created_by, teamId: w.team_id });
        if (!a.rows.length || spare() < 6) continue;
        try { await store.attach(a.rows); eFollows.push(...a.rows); } catch (e) { log("live: could not attach team members", e && e.message); }
      }
    }
    const roster = new Set((data.regs || []).map((r) => String(r[0])));
    const rs = flatRounds(ev);
    if (!started(rs)) {
      // Not started: nothing to say yet, but give up on one that never will.
      if (ev.start && now() - Date.parse(ev.start) > STALE_MS) await store.claim([{ key: doneKey(id), channel_id: null }]);
      continue;
    }

    // Probe: the current and previous round only.
    const { cur, prev } = focusRounds(rs);
    const posted = await store.posted(id, [cur, prev].filter(Boolean).map((r) => r.id));
    const payloads = {};
    for (const r of [prev, cur]) if (r) payloads[r.id] = await api.round(r);
    // The last round too, for the final-round test of a cut with no lifecycle flag yet.
    const lastR = rs[rs.length - 1];
    if (!payloads[lastR.id] && lastR.status === "COMPLETE" && lastR.type === "cut") payloads[lastR.id] = await api.round(lastR);
    if (Object.values(payloads).some((p) => !p)) continue; // RPH hiccup: try again next minute

    const plan = planEvent({ ev, follows: eFollows, feeds: eFeeds, posted, payloads, watches: eWatches, roster, now: now(), batchMs });
    if (!plan.items.length) {
      // Everything is posted. A finished event never needs another look; a stale one neither.
      if (plan.finished || abandoned(rs, payloads, now())) await store.claim([{ key: doneKey(id), channel_id: null }]);
      continue;
    }

    // Something is due: now the whole event (standings need every round). Held when the
    // invocation could not also afford a post (claim + send + record).
    const uncached = rs.filter((r) => (r.status === "COMPLETE" || r.status === "IN_PROGRESS") && !payloads[r.id]).length;
    if (spare() < uncached + 4) { out.held++; continue; }
    const model = await loadModel(api, ev, data.regs, payloads);
    if (!model) continue;
    let allSent = true;
    for (const item of plan.items) {
      if (budget <= 0 || spare() < 4) { out.held++; allSent = false; continue; }
      const build = (uids) => (item.kind === "pair" ? pairingMessage(model, item.round, uids)
        : item.kind === "res" ? resultsMessage(model, item.round, uids)
          : item.kind === "sum" ? summaryMessage(model, item.round, item.o, item.followed)
            : item.kind === "recap" ? recapMessage(model, item.round, item.teams)
              : item.kind === "all" ? allResultsMessage(model, item.round) : item.kind === "best" ? bestPairsMessage(model, item.round) : finalMessage(model, item.followed));
      // Build BEFORE claiming: a crash while drawing must not leave a claim with no post.
      let payload = build(item.uids);
      if (!payload) {
        // Nothing to say (no pair changed, nobody had a table): claim it so the next tick doesn't ask again.
        if (item.quiet) await store.claim(item.keys.map((key) => ({ key, channel_id: item.ch })));
        else out.failed++;
        continue;
      }
      const claimed = new Set(await store.claim(item.keys.map((key) => ({ key, channel_id: item.ch }))));
      if (!claimed.size) continue; // another tick got there first
      if (item.uids && item.uids.some((u) => !claimed.has(keyOf(id, item.kind, item.ch, item.round.id, u)))) {
        // A concurrent tick took some of the players: post only the ones this call owns.
        payload = build(item.uids.filter((u) => claimed.has(keyOf(id, item.kind, item.ch, item.round.id, u))));
      }
      const claimedKeys = [...claimed];
      if (!payload) continue;
      const r = await send(item.ch, { ...payload, components: postButtons(model, plan.finished) });
      budget--;
      if (r.ok) { out.messages++; await store.sent(claimedKeys, item.ch, r.id).catch((e) => log("live: could not record message id", e && e.message)); }
      else if (r.status === 0 || r.status === 429 || r.status >= 500) {
        out.failed++; allSent = false;
        await store.release(claimedKeys).catch((e) => log("live: could not release claim", e && e.message));
      } else { out.failed++; log(`live: channel ${item.ch} refused (${r.status}); not retrying ${claimedKeys.length} post(s)`); }
    }
    if (allSent && plan.finished) await store.claim([{ key: doneKey(id), channel_id: null }]);
  }
  return out;
}
