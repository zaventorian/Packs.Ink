// live.js — what the /live commands and the cron poller both read: the site's
// /live-api (live/rph.mjs), the standings engine (live/engine.mjs) and the
// Discord messages built from them. No database and no Discord calls in here:
// livecmd.js (commands) and livepoll.js (the poller) wrap it.
//
// Names shown are the RPH event handles only (what a player shows at the
// event), never an account name — live/rph.mjs already drops those.
import { buildModel, standings, cutLine, recordStr, pairLabel, bracket, bestOfPairs, undefeated } from "../../live/engine.mjs";
import { escMd } from "./text.js";
import { BRAND_COLOR, SITE, fitLines } from "./embeds.js";

export const DEFAULT_LIVE_BASE = "https://packs.ink";
// The page reads its state from the query (/compete?e=<id>; /live, the old address, forwards).
export const liveUrl = (eventId) => `${SITE}/compete?e=${eventId}`;
export const FINISHED = "EVENT_FINISHED";
// Followed players per channel per event: one message has to fit them all (a Discord embed is 4,096 characters).
export const MAX_FOLLOWS_PER_EVENT = 25;

// "1254365", "https://packs.ink/compete?e=1254365" (or the old /live), an RPH link ".../events/1254365/"
export function parseEventRef(s) {
  const t = String(s == null ? "" : s).trim();
  if (/^\d{1,9}$/.test(t)) return t;
  const m = t.match(/\/(?:events?|live|compete)\/(\d{1,9})(?:[/?#]|$)/i) || t.match(/\/(?:live|compete)\/?\?(?:[^#]*&)?e=(\d{1,9})(?:[&#]|$)/i);
  return m ? m[1] : null;
}

// ── the site's /live-api ─────────────────────────────────────────────────
// A round everyone has reported is cached for a few minutes (a judge can still
// correct one for a short while): the poller and /live event re-read the whole
// event every minute, and the rounds before the current one never change, so
// without this a 15-round event would cost 17 subrequests every tick.
const ROUND_CACHE_MS = 10 * 60 * 1000;
const DEFAULT_CACHE = new Map();

export function makeLiveApi({ base = DEFAULT_LIVE_BASE, fetch: f, cache = DEFAULT_CACHE, now = Date.now, timeout = 6000 } = {}) {
  const root = String(base || DEFAULT_LIVE_BASE).replace(/\/+$/, "");
  const get = async (path) => {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeout);
    try {
      const r = await f(root + path, { headers: { Accept: "application/json" }, signal: ctl.signal });
      if (!r.ok) return null;
      const j = await r.json();
      return j && !j.error ? j : null;
    } catch { return null; } finally { clearTimeout(t); }
  };
  return {
    event: (id) => get(`/live-api/event/${id}`),
    now: () => get("/live-api/now"),
    search: (q, from, to) => get(`/live-api/search?q=${encodeURIComponent(q)}&from=${from}&to=${to}`),
    // `round` is the {id,status} entry of the event's phases: only a COMPLETE round with every table reported is cached.
    async round(round) {
      const hit = cache.get(String(round.id));
      if (hit && now() - hit.t < ROUND_CACHE_MS) return hit.body;
      const body = await get(`/live-api/round/${round.id}`);
      if (body && round.status === "COMPLETE" && body.total > 0 && body.reported === body.total) cache.set(String(round.id), { t: now(), body });
      return body;
    },
  };
}

// The event's rounds in play order, with a global number g (the engine's).
export function flatRounds(ev) {
  const out = [];
  let g = 0;
  for (const ph of ev.phases || []) {
    for (const r of ph.rounds || []) out.push({ g: ++g, id: r.id, n: r.n, type: ph.type, status: r.status, phase: ph.order });
  }
  return out;
}
// The round being played (else the last finished one) and the one before it.
export function focusRounds(rs) {
  const cur = rs.find((r) => r.status === "IN_PROGRESS") || [...rs].reverse().find((r) => r.status === "COMPLETE") || null;
  const prev = cur && rs[cur.g - 2] && rs[cur.g - 2].status === "COMPLETE" ? rs[cur.g - 2] : null;
  return { cur, prev };
}
export const started = (rs) => rs.some((r) => r.status === "IN_PROGRESS" || r.status === "COMPLETE");

/** Every started round's tables + the roster, as the standings engine wants them. null when RPH is unreachable. */
export async function loadModel(api, ev, regs, have = {}) {
  const rounds = { ...have };
  const need = flatRounds(ev).filter((r) => (r.status === "COMPLETE" || r.status === "IN_PROGRESS") && !rounds[r.id]);
  const got = await Promise.all(need.map((r) => api.round(r)));
  for (let i = 0; i < need.length; i++) {
    if (!got[i]) return null;
    rounds[need[i].id] = got[i];
  }
  return buildModel({ event: ev, regs: regs || [], rounds });
}

// ── small formatting helpers ─────────────────────────────────────────────
const esc = (s) => escMd(String(s || "").slice(0, 40));
const bold = (s) => `**${esc(s)}**`;
const shownName = (s) => (s && String(s).trim()) || "?";
const dash = "–";
const gameScore = (g) => (g ? `${g[0]}${dash}${g[1]}${g[2] ? dash + g[2] : ""}` : "");
const footer = (id, note) => ({ text: `${note ? note + " · " : ""}packs.ink/compete?e=${id} · Ravensburger Play data` });

// A cut round is named by how many players are seated in it, not by its place in the phase:
// RPH only lists a cut round once it is paired, so the last one listed can be a quarterfinal.
export const seated = (r) => ((r && r.matches) || []).filter((m) => m[4] != null).length;
export function roundLabel(model, r) {
  if (r.type !== "cut") return `Round ${r.g}`;
  const n = seated(model.rounds.find((x) => x.g === r.g) || r);
  return n === 1 ? "Final" : n === 2 ? "Semifinals" : n === 4 ? "Quarterfinals" : n ? `Top ${2 * n}` : `Top cut round ${r.n}`;
}
function roundState(model) {
  const c = model.current;
  if (!c) return "Not started yet";
  const lbl = roundLabel(model, c);
  const of = c.type === "swiss" && model.swissPlanned ? ` of ${model.swissPlanned}` : "";
  return c.status === "COMPLETE" ? `${lbl}${of} complete` : `${lbl}${of} — ${c.reported}/${c.total} tables reported`;
}
// Standings through global round g (memoised on the model: the poller asks a few times).
function standAt(model, g) {
  const memo = model._standAt || (model._standAt = new Map());
  if (!memo.has(g)) {
    const rows = standings(model, { through: g, provisional: true });
    memo.set(g, { rows, by: new Map(rows.map((s) => [s.uid, s])) });
  }
  return memo.get(g);
}
const nameOf = (model, uid) => { const p = model.players.get(uid); return shownName(p && p.name); };
const recAt = (model, g, uid) => { const s = standAt(model, g).by.get(uid); return s ? recordStr(s) : "0-0"; };

// One player's line for /live following: record now + this round's table and opponent.
export function playerStatus(model, uid) {
  const p = model.players.get(uid);
  if (!p) return "not on the roster";
  const fin = model.event.lifecycle === FINISHED;
  const swissThrough = model.swissRounds.length ? model.swissRounds[model.swissRounds.length - 1].g : 0;
  const s = standAt(model, swissThrough).by.get(uid);
  const rec = s ? recordStr(s) : "0-0";
  const place = fin && p.place ? ` · finished #${p.place}` : "";
  const c = model.current;
  const h = c && p.hist.find((x) => x.g === c.g);
  let now = "";
  if (!fin && h) {
    if (h.res === "B") now = " · bye this round";
    else if (h.res === "P") now = ` · ${roundLabel(model, c)}: table ${h.table} vs ${esc(h.oppName)}${h.oppPair ? ` (${pairLabel(h.oppPair)})` : ""}`;
    else now = ` · ${roundLabel(model, c)}: ${h.res === "W" ? "won" : h.res === "D" ? "drew" : "lost"} ${gameScore(h.games)} vs ${esc(h.oppName)}`;
  }
  if (!fin && p.dropped) now = " · dropped";
  return `${rec}${place}${now}`;
}

// ── /live event ──────────────────────────────────────────────────────────
export function eventMessage(model) {
  const ev = model.event;
  const fields = [];
  const st = model.standings;
  fields.push({ name: "Round", value: roundState(model), inline: false });
  if (st.length) {
    const lines = st.slice(0, 8).map((s) => `${s.rank}. ${bold(nameOf(model, s.uid))} — ${recordStr(s)} · ${s.pts} pts`);
    fields.push({ name: "Standings", value: fitLines(lines, 1000), inline: false });
    const cl = model.cutSize ? cutLine(st, model.cutSize) : null;
    if (cl) fields.push({ name: `Top ${cl.cut} cut line`, value: cutLineText(cl), inline: false });
    fields.push({ name: "Undefeated", value: String(undefeated(model, st).length), inline: true });
  }
  fields.push({ name: "Players", value: `${model.players.size}`, inline: true });
  return {
    embeds: [{
      title: String(ev.name || "Event").slice(0, 250), url: liveUrl(ev.id), color: BRAND_COLOR,
      description: [ev.format, ev.store && ev.store.name ? [ev.store.name, ev.store.city].filter(Boolean).join(", ") : ""].filter(Boolean).join(" · ") || undefined,
      fields,
      footer: footer(ev.id, ev.lifecycle === FINISHED ? "Event finished" : ""),
    }], components: [],
  };
}
const cutLineText = (cl) => `${cl.line} points at place ${cl.cut} — ${cl.above} players above it, ${cl.on} on it (${cl.spotsOnLine} of them make the cut)`;
/** The buttons under a live post (livepanel.js answers them). Nobody follows into a finished event. */
export const postButtons = (model, over = false) => [{ type: 1, components: [
  ...(over ? [] : [{ type: 2, style: 2, label: "Follow players", custom_id: `lp|a|${model.event.id}|${model.players.size}` }]),
  { type: 2, style: 2, label: "Standings", custom_id: `lp|s|${model.event.id}` },
  { type: 2, style: 5, label: "Open event", url: liveUrl(model.event.id) },
] }];
// ── poller messages ──────────────────────────────────────────────────────
/** Pairings of round r for followed players `uids` (those paired this round). */
export function pairingMessage(model, r, uids) {
  const lines = [];
  for (const uid of uids) {
    const p = model.players.get(uid);
    const h = p && p.hist.find((x) => x.g === r.g);
    if (!h) continue;
    const rec = r.type === "swiss" ? ` (${recAt(model, r.g - 1, uid)})` : "";
    if (h.res === "B" || h.opp == null) { lines.push(`${bold(p.name)}${rec} — **bye**`); continue; }
    const oppRec = r.type === "swiss" ? `, ${recAt(model, r.g - 1, h.opp)}` : "";
    const pair = h.oppPair ? `${pairLabel(h.oppPair)}${oppRec}` : oppRec.slice(2);
    lines.push(`${bold(p.name)}${rec} — table **${h.table}** vs ${bold(h.oppName || nameOf(model, h.opp))}${pair ? ` (${pair})` : ""}`);
  }
  if (!lines.length) return null;
  const ev = model.event;
  return { embeds: [{
    title: `${roundLabel(model, r)} pairings`, url: liveUrl(ev.id), color: BRAND_COLOR,
    description: fitLines(lines, 3800),
    footer: footer(ev.id, ev.name),
  }] };
}

/** Results of round r for the followed players `uids` that have reported. */
export function resultsMessage(model, r, uids) {
  const lines = [];
  const isFinal = r.type === "cut" && seated(model.rounds.find((x) => x.g === r.g) || r) === 1;
  for (const uid of uids) {
    const p = model.players.get(uid);
    const h = p && p.hist.find((x) => x.g === r.g);
    if (!h || h.res === "P") continue;
    // The opponent's ink pair (when the event shows them) and the record they came in with.
    const oppRec = r.type === "swiss" && h.opp != null ? recAt(model, r.g - 1, h.opp) : "";
    const oppTag = h.opp != null && (h.oppPair || oppRec) ? ` (${[h.oppPair ? pairLabel(h.oppPair) : "", oppRec].filter(Boolean).join(", ")})` : "";
    const opp = h.opp != null ? `vs ${bold(h.oppName || nameOf(model, h.opp))}${oppTag}` : "";
    const sc = gameScore(h.games);
    let icon, verb, tail = "";
    if (h.res === "W") { icon = "✅"; verb = "won"; } else if (h.res === "D") { icon = "🤝"; verb = h.id ? "drew (intentional draw)" : "drew"; } else { icon = "❌"; verb = "lost"; }
    if (r.type === "swiss") tail = ` — now **${recAt(model, r.g, uid)}**`;
    else if (h.res === "W") tail = isFinal ? " — **wins the event** 🏆" : " — advances";
    else if (h.res === "L") tail = isFinal ? " — finalist" : " — out";
    lines.push(`${icon} ${bold(p.name)} ${verb}${sc ? ` ${sc}` : ""} ${opp}${tail}`.replace(/\s+/g, " "));
  }
  if (!lines.length) return null;
  const ev = model.event;
  return { embeds: [{
    title: `${roundLabel(model, r)} results`, url: liveUrl(ev.id), color: BRAND_COLOR,
    description: fitLines(lines, 3800),
    footer: footer(ev.id, ev.name),
  }] };
}

const tableLine = (m) => {
  const [table, , aName, , , bName, , res, gw, gl, gd] = m;
  if (res === "a") return `T${table} ${bold(aName)} def. ${esc(bName)} ${gw}${dash}${gl}`;
  if (res === "b") return `T${table} ${bold(bName)} def. ${esc(aName)} ${gw}${dash}${gl}`;
  if (res === "d" || res === "i") return `T${table} ${esc(aName)} and ${esc(bName)} drew${res === "i" ? " (ID)" : ""}`;
  return `T${table} ${esc(aName)} vs ${esc(bName)}`;
};

/**
 * Round-complete summary for a feed channel. `o` is the feed's options
 * (round_summary / top_tables / cut_line / final; a missing key means on),
 * `followed` the uids that channel follows in this event.
 */
export function summaryMessage(model, r, o = {}, followed = []) {
  const ev = model.event;
  const fields = [];
  const round = model.rounds.find((x) => x.g === r.g) || r;
  const description = `${round.total} tables, all reported.`;
  if (r.type === "swiss") {
    const { rows: st, by } = standAt(model, r.g);
    fields.push({ name: "Standings", value: fitLines(st.slice(0, 8).map((s) => `${s.rank}. ${bold(nameOf(model, s.uid))} — ${recordStr(s)} · ${s.pts} pts`), 1000), inline: false });
    if (o.top_tables !== false) {
      const tables = (round.matches || []).filter((m) => m[0] != null && m[0] > 0 && m[4] != null).sort((a, b) => a[0] - b[0]).slice(0, 4);
      if (tables.length) fields.push({ name: "Top tables", value: fitLines(tables.map(tableLine), 1000), inline: false });
    }
    if (o.cut_line !== false && model.cutSize) {
      const cl = cutLine(st, model.cutSize);
      if (cl) fields.push({ name: `Top ${cl.cut} cut line`, value: cutLineText(cl), inline: false });
    }
    fields.push({ name: "Undefeated", value: String(undefeated(model, st).length), inline: true });
    const mine = followed.map((u) => by.get(u)).filter(Boolean).sort((a, b) => a.rank - b.rank).slice(0, 10);
    if (mine.length) fields.push({ name: "Followed here", value: fitLines(mine.map((s) => `${bold(nameOf(model, s.uid))} — #${s.rank} · ${recordStr(s)}`), 1000), inline: false });
  } else {
    const ms = (round.matches || []).filter((m) => m[4] != null).sort((a, b) => a[0] - b[0]);
    fields.push({ name: roundLabel(model, r), value: fitLines(ms.map(tableLine), 1000), inline: false });
  }
  return { embeds: [{
    title: `${roundLabel(model, r)} complete`, url: liveUrl(ev.id), color: BRAND_COLOR, description, fields,
    footer: footer(ev.id, ev.name),
  }] };
}

/**
 * Every table of a finished round. One message: about 80 tables fit, the rest are a link away.
 */
export function allResultsMessage(model, r) {
  const round = model.rounds.find((x) => x.g === r.g) || r, all = round.matches || [];
  const tables = all.filter((m) => m[4] != null).sort((a, b) => (a[0] || 1e9) - (b[0] || 1e9));
  if (!tables.length) return null;
  const byes = all.filter((m) => m[4] == null && m[7] === "y").map((m) => esc(m[2]));
  const ev = model.event, url = `${liveUrl(ev.id)}&t=pairings&r=${r.g}`;
  return { embeds: [{
    title: `${roundLabel(model, r)}: all results`, url, color: BRAND_COLOR,
    description: fitLines([...tables.map(tableLine), ...(byes.length ? [`Bye: ${byes.slice(0, 5).join(", ")}${byes.length > 5 ? ` and ${byes.length - 5} more` : ""}`] : [])], 3900, (n) => `[${n} more on packs.ink](${url})`),
    footer: footer(ev.id, ev.name),
  }] };
}

/** The winner and the top of the finish, from the top cut, else the final places, else the Swiss standings. */
export function finalists(model) {
  const cut = bracket(model).filter((b) => b.matches.length);
  const lastRound = cut[cut.length - 1];
  // Only a round with ONE seated match is the final (a quarterfinal can be the last round RPH has listed so far).
  const seatedLast = lastRound ? lastRound.matches.filter((m) => m.b != null) : [];
  const fm = seatedLast.length === 1 ? seatedLast[0] : null;
  if (fm && (fm.res === "a" || fm.res === "b")) {
    const win = fm.res === "a" ? { uid: fm.a, name: fm.aName } : { uid: fm.b, name: fm.bName };
    const lose = fm.res === "a" ? { uid: fm.b, name: fm.bName } : { uid: fm.a, name: fm.aName };
    const semi = cut.length > 1 ? cut[cut.length - 2].matches.filter((m) => m.b != null && (m.res === "a" || m.res === "b"))
      .map((m) => (m.res === "a" ? { uid: m.b, name: m.bName } : { uid: m.a, name: m.aName })) : [];
    return { winner: win, rest: [{ ...lose, place: "Finalist" }, ...semi.map((s) => ({ ...s, place: "Semifinalist" }))], source: "cut" };
  }
  const placed = [...model.players.values()].filter((p) => p.place && p.place <= 4).sort((a, b) => a.place - b.place);
  if (placed.length && placed[0].place === 1) {
    return { winner: { uid: placed[0].uid, name: placed[0].name }, rest: placed.slice(1).map((p) => ({ uid: p.uid, name: p.name, place: `#${p.place}` })), source: "place" };
  }
  const top = model.standings.slice(0, 4);
  if (!top.length) return null;
  return { winner: { uid: top[0].uid, name: nameOf(model, top[0].uid) }, rest: top.slice(1).map((s) => ({ uid: s.uid, name: nameOf(model, s.uid), place: `#${s.rank}` })), source: "swiss" };
}

export function finalMessage(model, followed = []) {
  const ev = model.event;
  const f = finalists(model);
  if (!f) return null;
  // No winner without a final (Zaven, 12/21): a DLC's Main Event 2 ends on Swiss standings.
  const lines = [f.source === "cut" || model.cutRounds.length ? `🏆 ${bold(f.winner.name)}` : `#1: ${bold(f.winner.name)}`, ...f.rest.map((x) => `${x.place}: ${bold(x.name)}`)];
  const fields = [];
  const mine = followed.map((u) => model.players.get(u)).filter(Boolean).slice(0, 10).map((p) => {
    const s = standAt(model, model.swissRounds.length ? model.swissRounds[model.swissRounds.length - 1].g : 0).by.get(p.uid);
    return `${bold(p.name)} — ${p.place ? `finished #${p.place}` : s ? `Swiss #${s.rank}` : "played"}${s ? ` · ${recordStr(s)} in Swiss` : ""}`;
  });
  const best = bestOfPairs(model);
  if (best.length > 1) fields.push({ name: "Best of each ink pair", value: fitLines(best.map((b) => `#${b.rank} ${pairLabel(b.pair)} — ${bold(b.name)}`), 1000), inline: false });
  if (mine.length) fields.push({ name: "Followed here", value: fitLines(mine, 1000), inline: false });
  return { embeds: [{
    title: `${String(ev.name || "Event").slice(0, 200)} — final`, url: liveUrl(ev.id), color: BRAND_COLOR,
    description: lines.join("\n"), fields,
    footer: footer(ev.id, f.source === "swiss" ? "By Swiss standings" : ""),
  }] };
}

// ── teams ────────────────────────────────────────────────────────────────
/**
 * The follow rows that put a saved team's members into a channel for one event: the ones
 * registered in the roster (`regs`), not followed there yet, up to `cap` followed in all.
 * Pure. `have` is the set of uids (as strings) the channel already follows in this event.
 */
export function teamFollowRows({ regs, members, have, cap = MAX_FOLLOWS_PER_EVENT, eventId, channelId, guildId, userId, teamId = null }) {
  const roster = new Map((regs || []).filter((r) => r[0] != null).map((r) => [String(r[0]), r]));
  const rows = [], missing = [], over = [];
  let count = have.size, inEvent = 0;
  for (const m of members || []) {
    const r = roster.get(String(m.player_uid));
    if (!r) { missing.push(m.player_handle); continue; }
    inEvent++;
    if (have.has(String(m.player_uid))) continue;
    if (count >= cap) { over.push(String(r[1] || m.player_handle)); continue; }
    count++;
    rows.push({
      discord_user_id: String(userId || ""), guild_id: String(guildId || ""), channel_id: String(channelId),
      rph_event_id: Number(eventId), player_uid: Number(m.player_uid), player_handle: String(r[1] || m.player_handle).slice(0, 80),
      ...(teamId != null ? { team_id: Number(teamId) } : {}),
    });
  }
  return { rows, missing, over, inEvent };
}

// A player's round in a few words: who beat them, who they beat, their pair and the score.
function roundPhrase(model, r, h) {
  if (h.res === "B") return "bye";
  if (h.res === "P") return "not reported yet";
  const opp = h.opp != null ? bold(h.oppName || nameOf(model, h.opp)) : "no opponent";
  const pair = h.oppPair ? ` (${pairLabel(h.oppPair)})` : "";
  const sc = gameScore(h.games);
  const verb = h.res === "W" ? `Won ${sc} vs` : h.res === "D" ? `Drew ${sc} with` : `Lost ${sc} to`;
  return `${verb.replace(/\s+/g, " ")} ${opp}${pair}`;
}

/** One team member's line for the end-of-round recap, or null when they had no table this round. */
function recapLine(model, r, uid) {
  const p = model.players.get(uid);
  const h = p && p.hist.find((x) => x.g === r.g);
  if (!h) return null;
  let tail;
  if (r.type === "swiss") {
    const now = standAt(model, r.g).by.get(uid);
    const was = r.g > 1 ? standAt(model, r.g - 1).by.get(uid) : null;
    const move = now && was ? (was.rank > now.rank ? ` (up ${was.rank - now.rank})` : was.rank < now.rank ? ` (down ${now.rank - was.rank})` : " (no change)") : "";
    tail = ` · ${now ? recordStr(now) : "0-0"}${now ? ` · #${now.rank}${move}` : ""}${p.dropped ? " · dropped" : ""}`;
  } else {
    const isFinal = seated(model.rounds.find((x) => x.g === r.g) || r) === 1;
    tail = h.res === "W" ? (isFinal ? " — wins the event" : " — advances") : h.res === "L" ? (isFinal ? " — finalist" : " — out") : "";
  }
  return `${bold(p.name)} — ${roundPhrase(model, r, h)}${tail}`;
}

/**
 * End-of-round recap for the saved teams a channel watches: per team its round tally, then each
 * member's result, who they lost to (with that player's ink pair when shown), record, rank and move.
 * `teams` is [{name, uids}] of the members registered in this event.
 */
export function recapMessage(model, r, teams) {
  const blocks = [];
  for (const t of teams || []) {
    const lines = [], idle = [];
    let w = 0, l = 0, d = 0;
    for (const uid of t.uids) {
      const line = recapLine(model, r, uid);
      const h = (model.players.get(uid) || { hist: [] }).hist.find((x) => x.g === r.g);
      if (!line) { idle.push(nameOf(model, uid)); continue; }
      if (h.res === "W") w++; else if (h.res === "L") l++; else if (h.res === "D") d++;
      lines.push(line);
    }
    if (!lines.length) continue;
    const tally = [`${w} won`, `${l} lost`, d ? `${d} drew` : ""].filter(Boolean).join(", ");
    blocks.push([`**${esc(t.name)}** — this round ${tally}`, ...lines, idle.length ? `*Not in this round: ${idle.slice(0, 8).map(esc).join(", ")}${idle.length > 8 ? ` and ${idle.length - 8} more` : ""}*` : ""].filter(Boolean).join("\n"));
  }
  if (!blocks.length) return null;
  const ev = model.event;
  return { embeds: [{
    title: `${roundLabel(model, r)} team recap`, url: liveUrl(ev.id), color: BRAND_COLOR,
    description: fitLines(blocks.join("\n\n").split("\n"), 3800),
    footer: footer(ev.id, ev.name),
  }] };
}

// ── best of each ink pair ────────────────────────────────────────────────
/**
 * Who leads each ink pair after Swiss round r, against the round before: the pairs whose best
 * finisher changed. Reads the engine's bestOfPairs on the standings through each round.
 * Null for the first Swiss round (it only sets the baseline), for a cut round, and when nothing
 * changed or the event does not show ink pairs.
 */
export function bestPairsChanges(model, r) {
  if (r.type !== "swiss" || !model.swissRounds.length || model.swissRounds[0].g === r.g) return null;
  const at = (g) => bestOfPairs(model, standAt(model, g).rows);
  const prev = new Map(at(r.g - 1).map((b) => [b.pair, b]));
  const out = at(r.g).filter((b) => { const was = prev.get(b.pair); return was && was.uid !== b.uid; })
    .map((b) => ({ ...b, was: prev.get(b.pair) }));
  return out.length ? out : null;
}

export function bestPairsMessage(model, r) {
  const ch = bestPairsChanges(model, r);
  if (!ch) return null;
  const by = standAt(model, r.g).by;
  const lines = ch.map((b) => {
    const old = by.get(b.was.uid);
    return `${pairLabel(b.pair)} — ${bold(b.name)} (${b.record}, #${b.rank}) takes the lead from ${bold(b.was.name)}${old ? ` (${recordStr(old)}, #${old.rank})` : ""}`;
  });
  const ev = model.event;
  return { embeds: [{
    title: `${roundLabel(model, r)} best of each ink pair`, url: liveUrl(ev.id), color: BRAND_COLOR,
    description: `The best finisher of ${ch.length === 1 ? "an ink pair has" : `${ch.length} ink pairs have`} changed.\n` + fitLines(lines, 3600),
    footer: footer(ev.id, ev.name),
  }] };
}
