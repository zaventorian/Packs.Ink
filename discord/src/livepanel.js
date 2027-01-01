// livepanel.js — /live setup: one private panel for everything a channel gets from an event
// (which event, who is followed, which posts are on, stop), and the buttons under the live posts.
//
// custom_ids, all `lp|<action>|...`:
//   p            the event menu (its value is the event)      e   back to the event menu
//   g            opens the "search by name" form, and is the form's own id
//   v|<ev>       redraw the panel                             o|<ev>  the posts menu
//   u|<ev>       the "stop following" menu: a player uid, or t<team id>
//   x|<ev>       asks before stopping everything              y|<ev>  stops everything
//   a|<ev>|<n>   follow players: a menu when the roster (n) fits in menus, else the form
//   n|<ev>       the "follow players" form's id               s|<ev>  standings, as a private reply
// a and s also sit under PUBLIC posts, so they always answer with a new private message and never
// edit the one they were pressed on.
import { escMd } from "./text.js";
import { BRAND_COLOR } from "./embeds.js";
import { loadModel, playerStatus, liveUrl, FINISHED } from "./live.js";
import { T } from "./livestore.js";
import { say, userOf, canManage, apiFor, loadEvent, findEvents, liveRefusal, liveCommand, pickerPayload, notOn, MENU_PLAYERS, MAX_FEEDS_PER_CHANNEL } from "./livecmd.js";

const POSTS = [
  ["round_summary", "Round summary", "Standings when each round completes"],
  ["top_tables", "Top tables", "In the round summary"],
  ["cut_line", "Cut line", "In the round summary"],
  ["all_results", "All results", "Every table's result when a round completes"],
  ["final", "Final result", "The winner and the top of the finish"],
  ["best_pairs", "Best of each ink pair", "When an ink pair's best player changes"],
];
// A missing key means on, except these two (livepoll.js reads it the same way).
const OPT_IN = ["best_pairs", "all_results"];
const isOn = (feed, k) => !!feed && (OPT_IN.includes(k) ? (feed.options || {})[k] === true : (feed.options || {})[k] !== false);
const button = (style, label, custom_id) => ({ type: 2, style, label, custom_id });
const row = (...components) => ({ type: 1, components });

export const parsePanelId = (id) => {
  const m = String(id || "").match(/^lp\|([pegvouxyans])(?:\|(\d{1,9}))?(?:\|(\d{1,5}))?$/);
  return m && (m[2] || "peg".includes(m[1])) ? { act: m[1], eventId: m[2] || null, size: Number(m[3]) || 0 } : null;
};

const form = (custom_id, title, label, placeholder, min) => ({ custom_id, title, components: [row({
  type: 4, custom_id: "text", style: 1, label, placeholder, min_length: min, max_length: 200, required: true })] });
const typed = (it) => String(((((it.data.components || [])[0] || {}).components || [])[0] || {}).value || "").trim();

/**
 * A press, a pick or a form sent from the panel or from under a post. Says HOW to answer, for
 * interactions.js to carry out: {modal}, {refuse}, {fresh} (a new private message) or {update}.
 */
export function panelAction(it, deps) {
  const { act, eventId, size } = parsePanelId(it.data.custom_id);
  if (act === "s") return { fresh: () => liveCommand({ ...it, data: { options: [{ name: "event", options: [{ name: "event", value: eventId }] }] } }, deps) };
  const no = liveRefusal({ ...it, data: { options: [{ name: "setup" }] } }, deps);
  if (no) return { refuse: no };
  const sent = it.type === 5, values = (it.data.values || []).map(String);
  const safe = (build) => async () => { try { return await build(); } catch (e) { const off = notOn(e); if (off) return off; throw e; } };
  switch (act) {
    case "g": return sent ? { update: safe(() => openPanel(it, deps, typed(it))) } : { modal: form("lp|g", "Find an event", "Event or store name", "fpg, or Family Pro Gaming", 2) };
    case "a": return size > MENU_PLAYERS
      ? { modal: form(`lp|n|${eventId}`, "Follow players", "Names or a team tag, separated by commas", "FPG, or two names with a comma", 1) }
      : { fresh: safe(() => pickPlayers(it, deps, eventId, null)) };
    case "n": return { fresh: safe(() => pickPlayers(it, deps, eventId, typed(it))) };
    case "e": return { update: safe(() => eventMenu(it, deps)) };
    case "p": return { update: safe(() => panel(it, deps, values[0])) };
    case "o": return { update: safe(() => setPosts(it, deps, eventId, values)) };
    case "u": return { update: safe(() => stopSome(it, deps, eventId, values)) };
    case "y": return { update: safe(() => stopAll(it, deps, eventId)) };
    case "x": return { update: async () => ({ content: "Stop everything this channel gets from this event? That drops its followed players, its teams and its round posts.", embeds: [],
      components: [row(button(4, "Stop everything", `lp|y|${eventId}`), button(2, "Keep it", `lp|v|${eventId}`))] }) };
    default: return { update: safe(() => panel(it, deps, eventId)) };
  }
}

async function pickPlayers(it, deps, eventId, text) {
  const { data, no } = await loadEvent(deps, eventId);
  if (!data) return no;
  if (data.event.lifecycle === FINISHED) return say(`**${escMd(data.event.name)}** is already over.`);
  return pickerPayload({ kind: "f", ev: data.event, regs: data.regs || [], text });
}

/** /live setup [event]: the event asked for, else the one this channel already gets, else the menu. */
export async function openPanel(it, deps, text = "") {
  if (!text) {
    const mine = await channelEvents(it, deps);
    return mine.length === 1 ? panel(it, deps, mine[0].id) : eventMenu(it, deps, mine);
  }
  const { id, data, near, no } = await loadEvent(deps, text);
  if (data) return panel(it, deps, id);
  return near && near.length ? eventMenu(it, deps, [], near, `More than one event matches “${escMd(text.slice(0, 60))}”.`) : { ...no, components: [searchRow()] };
}

/** The events this channel already gets something from that are not over: [{id, name, store, players}]. */
export async function channelEvents(it, deps, timeout) {
  const q = { select: "rph_event_id", channel_id: "eq." + it.channel_id, order: "id.desc", limit: 200 };
  const sets = await Promise.all([T.follows, T.feeds, T.watches].map((t) => deps.db.getService(t, q)));
  // Rows outlive their event, so only the last few added are looked at. By row, never by event
  // number: an event can be listed months before one that is played first.
  const ids = [...new Set(sets.flatMap((rows) => [...new Set(rows.map((r) => Number(r.rph_event_id)))].slice(0, 5)))];
  const got = await Promise.all(ids.map((id) => apiFor(deps, timeout).event(id)));
  return got.filter((d) => d && d.event && d.event.lifecycle !== FINISHED && Date.parse(d.event.start) > Date.now() - 5 * 864e5)
    .map(({ event: e, regs }) => ({ id: e.id, name: e.name, store: (e.store || {}).name || "", players: (regs || []).length, here: true }));
}

const searchRow = () => row(button(1, "Search by name", "lp|g"));
async function eventMenu(it, deps, mine = null, found = null, note = "") {
  const [here, now] = await Promise.all([mine || channelEvents(it, deps), found || findEvents(deps, "")]);
  const list = [...here, ...now.filter((e) => !here.some((h) => h.id === e.id))].slice(0, 25);
  const options = list.map((e) => ({ label: String(e.store || e.name).slice(0, 100), value: String(e.id),
    description: `${e.here ? "Posting here · " : ""}${e.players} players · ${e.name}`.slice(0, 100) }));
  return {
    content: `${note ? note + " " : ""}${options.length ? "Pick an event" : "Nothing with 8 or more players is running right now. Search for an event by its name or its store"}.`, embeds: [],
    components: [...(options.length ? [row({ type: 3, custom_id: "lp|p", placeholder: found ? "Events that match" : "Running now, biggest first", options })] : []), searchRow()],
  };
}

async function readChannel(it, deps, id) {
  const at = { channel_id: "eq." + it.channel_id, rph_event_id: "eq." + id };
  const [follows, feeds, watches] = await Promise.all([
    deps.db.getService(T.follows, { select: "player_uid,player_handle,discord_user_id,team_id", ...at, order: "id.asc", limit: 100 }),
    deps.db.getService(T.feeds, { select: "options", ...at, limit: 1 }),
    deps.db.getService(T.watches, { select: "team_id,created_by", ...at, limit: 50 }),
  ]);
  const teams = watches.length ? await deps.db.getService(T.teams, { select: "id,name", id: `in.(${watches.map((w) => w.team_id).join(",")})`, limit: 50 }) : [];
  return { at, follows, feed: feeds[0] || null, watches: watches.map((w) => ({ ...w, name: (teams.find((t) => String(t.id) === String(w.team_id)) || {}).name || "Team" })) };
}
const mayDrop = (it, owner) => canManage(it) || String(owner) === String(userOf(it).id);

async function panel(it, deps, id, note = "") {
  const [{ data, no }, c] = await Promise.all([loadEvent(deps, id), readChannel(it, deps, id)]);
  if (!data) return { ...no, components: [row(button(2, "Try again", `lp|v|${id}`), button(2, "Other event", "lp|e"))] };
  const ev = data.event, over = ev.lifecycle === FINISHED, boss = canManage(it);
  const model = c.follows.length ? await loadModel(apiFor(deps), ev, data.regs).catch(() => null) : null;
  const lines = c.follows.map((f) => `**${escMd(f.player_handle)}**${model ? ` ${playerStatus(model, f.player_uid)}` : ""}`);
  let who = "";
  for (const l of lines) { if (who.length + l.length > 980) { who += "\n…"; break; } who += (who ? "\n" : "") + l; }
  const on = POSTS.filter(([k]) => isOn(c.feed, k)).map(([, label]) => label);
  const embed = { title: String(ev.name || "Event").slice(0, 250), url: liveUrl(ev.id), color: BRAND_COLOR,
    description: [(ev.store || {}).name, `${(data.regs || []).length} players`, over ? "over" : ""].filter(Boolean).map(escMd).join(" · "),
    fields: [
      { name: `Players followed in this channel: ${c.follows.length}`, value: who || "No one yet. Their table and result get posted here every round.", inline: false },
      ...(c.watches.length ? [{ name: "Teams", value: c.watches.map((w) => escMd(w.name)).join(", ").slice(0, 1000), inline: false }] : []),
      { name: "Round posts", value: (on.join(", ") || "Off") + (boss ? "" : "\nOnly people who can manage channels can change these."), inline: false },
    ] };
  const drop = [
    ...c.watches.filter((w) => mayDrop(it, w.created_by)).map((w) => ({ label: `Team ${w.name}`.slice(0, 100), value: `t${w.team_id}`, description: "The team and the follows it added" })),
    // A watched team's players come back a minute later if dropped one by one: the team goes as one.
    ...c.follows.filter((f) => mayDrop(it, f.discord_user_id) && !c.watches.some((w) => String(w.team_id) === String(f.team_id)))
      .map((f) => ({ label: String(f.player_handle).slice(0, 100), value: String(f.player_uid) })),
  ].slice(0, 25);
  const any = c.follows.length || c.feed || c.watches.length;
  return { content: note, embeds: [embed], components: [
    ...(boss && !over ? [row({ type: 3, custom_id: `lp|o|${id}`, placeholder: "Round posts: all off", min_values: 0, max_values: POSTS.length,
      options: POSTS.map(([value, label, description]) => ({ value, label, description, default: isOn(c.feed, value) })) })] : []),
    ...(drop.length ? [row({ type: 3, custom_id: `lp|u|${id}`, placeholder: "Stop following…", min_values: 1, max_values: drop.length, options: drop })] : []),
    row(...(over ? [] : [button(1, "Follow players", `lp|a|${id}|${(data.regs || []).length}`)]), button(2, "Refresh", `lp|v|${id}`), button(2, "Other event", "lp|e"),
      ...(boss && any ? [button(4, "Stop everything", `lp|x|${id}`)] : []), { type: 2, style: 5, label: "Open event", url: liveUrl(id) }),
  ] };
}

const MANAGERS = "Only people who can manage channels here can change that.";
async function setPosts(it, deps, id, values) {
  if (!canManage(it)) return panel(it, deps, id, MANAGERS);
  const key = { channel_id: "eq." + it.channel_id, rph_event_id: "eq." + id };
  const feeds = await deps.db.getService(T.feeds, { select: "rph_event_id,options", channel_id: "eq." + it.channel_id, limit: 20 });
  const mine = feeds.find((f) => String(f.rph_event_id) === String(id));
  // Top tables and the cut line live inside the summary: unticking it takes them along, ticking one brings it.
  const want = new Set(values), inside = ["top_tables", "cut_line"];
  if (!want.has("round_summary") && inside.some((k) => want.has(k))) {
    if (isOn(mine, "round_summary")) inside.forEach((k) => want.delete(k)); else want.add("round_summary");
  }
  if (!want.size) { await deps.db.del(T.feeds, key); return panel(it, deps, id, "Round posts are off."); }
  if (!mine && feeds.length >= MAX_FEEDS_PER_CHANNEL) {
    // Rows of events that are over don't count: nothing ever removes them.
    const open = new Set((await channelEvents(it, deps)).map((e) => String(e.id)));
    if (feeds.filter((f) => open.has(String(f.rph_event_id))).length >= MAX_FEEDS_PER_CHANNEL) return panel(it, deps, id, `This channel already gets round posts from ${MAX_FEEDS_PER_CHANNEL} events. Turn one off first.`);
  }
  await deps.db.upsert(T.feeds, [{ guild_id: String(it.guild_id), channel_id: String(it.channel_id), rph_event_id: Number(id), created_by: String(userOf(it).id || ""),
    options: Object.fromEntries(POSTS.map(([k]) => [k, want.has(k)])) }], "channel_id,rph_event_id");
  return panel(it, deps, id, "Saved. The bot needs permission to send messages and embed links in this channel.");
}

// A watch always goes before its follows: the poller puts a watched team's players back.
async function stopSome(it, deps, id, values) {
  const c = await readChannel(it, deps, id);
  for (const w of c.watches.filter((x) => values.includes(`t${x.team_id}`) && mayDrop(it, x.created_by))) {
    await deps.db.del(T.watches, { ...c.at, team_id: "eq." + w.team_id });
    await deps.db.del(T.follows, { ...c.at, team_id: "eq." + w.team_id });
  }
  const uids = c.follows.filter((f) => values.includes(String(f.player_uid)) && mayDrop(it, f.discord_user_id)).map((f) => f.player_uid);
  if (uids.length) await deps.db.del(T.follows, { ...c.at, player_uid: `in.(${uids.join(",")})` });
  return panel(it, deps, id, "Stopped.");
}
async function stopAll(it, deps, id) {
  if (!canManage(it)) return panel(it, deps, id, MANAGERS);
  const key = { channel_id: "eq." + it.channel_id, rph_event_id: "eq." + id };
  for (const t of [T.watches, T.follows, T.feeds]) await deps.db.del(t, key);
  return panel(it, deps, id, "Stopped. This channel gets nothing more from this event.");
}
