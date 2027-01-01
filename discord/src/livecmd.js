// livecmd.js — the /live slash command: event, follow, setup (livepanel.js) and team. unfollow, following,
// feed and unfeed moved into the setup panel; their handlers stay for clients that still list them.
// Replies are plain payloads ({content?, embeds, components}); interactions.js defers and PATCHes them.
// The posting itself is the cron poller's (livepoll.js); these only record WHAT to post WHERE.
import { escMd } from "./text.js";
import { BRAND_COLOR } from "./embeds.js";
import { parseEventRef, makeLiveApi, loadModel, eventMessage, playerStatus, liveUrl, teamFollowRows, MAX_FOLLOWS_PER_EVENT, FINISHED } from "./live.js";
import { T } from "./livestore.js";
import { openPanel, channelEvents } from "./livepanel.js";

const MANAGE_CHANNELS = 1n << 4n;
const MANAGE_GUILD = 1n << 5n;
export { MAX_FOLLOWS_PER_EVENT };
export const MAX_FEEDS_PER_CHANNEL = 3;
export const MAX_TEAMS_PER_GUILD = 10;
export const MAX_TEAM_MEMBERS = 25;          // one select menu holds 25 options
export const MAX_WATCHES_PER_CHANNEL = 6;
export const TEAM_NAME_RE = /^[\p{L}\p{N} ._'-]{1,24}$/u;

const opt = (options, name) => (options || []).find((o) => o.name === name);
const optVal = (options, name, dflt) => { const o = opt(options, name); return o ? o.value : dflt; };
export const say = (content) => ({ content, embeds: [], components: [] });
export const userOf = (it) => ((it.member && it.member.user) || it.user || {});
const perms = (it) => BigInt(it.member && it.member.permissions ? it.member.permissions : "0");
export const canManage = (it) => !!(perms(it) & (MANAGE_CHANNELS | MANAGE_GUILD));
export const apiFor = (deps, timeout) => makeLiveApi({ base: deps.liveApiBase, fetch: deps.fetch, timeout });
/** The answer when the error is a table that isn't there yet, else null. */
export const notOn = (e) => (e && (e.status === 404 || e.code === "PGRST205" || e.code === "42P01") ? say("Live tracking isn't switched on for this bot yet.") : null);

// /live <sub> and /live team <sub>: {name: "follow" | "team save", options}.
export function liveSub(it) {
  const top = (it.data.options || [])[0] || {};
  if (top.name === "team") { const s = (top.options || [])[0] || {}; return { name: `team ${s.name || ""}`.trim(), options: s.options || [] }; }
  return { name: top.name, options: top.options || [] };
}

// Does this reply go to the asker alone? (interactions.js decides before the work starts.)
export function liveEphemeral(it) {
  const { name, options } = liveSub(it);
  if (["event", "following"].includes(name)) return !!optVal(options, "private", false);
  if (name === "follow") return !!String(optVal(options, "players", "")).trim();
  return ["setup", "team save", "team list", "team delete"].includes(name);
}

// Known before any read: a refusal answers the asker alone.
export function liveRefusal(it, deps) {
  const sub = liveSub(it).name;
  if (!["setup", "follow", "unfollow", "feed", "unfeed"].includes(sub) && !String(sub).startsWith("team ")) return null;
  if (!it.guild_id) return say("Following, teams and feeds post into a server channel — run this in a server.");
  // Posting is the bot's own REST call: it has to be IN the server, not just user-installed.
  const owners = it.authorizing_integration_owners;
  if (owners && !("0" in owners)) return say("Add the bot to this server first (the install link is `/invite` on the bot's page) — user-installed commands can't post by themselves.");
  if ((sub === "feed" || sub === "unfeed") && !canManage(it)) return say("Only people who can manage channels here can set up a feed.");
  if (!deps.db.hasService) return say("Live tracking isn't switched on for this bot yet.");
  return null;
}

export async function liveCommand(it, deps) {
  const sub = liveSub(it);
  const o = sub.options;
  try {
    switch (sub.name) {
      case "event": return await eventCmd(String(optVal(o, "event", "")), deps);
      case "follow": return await followCmd(it, o, deps);
      case "setup": return await openPanel(it, deps, String(optVal(o, "event", "")).trim());
      case "unfollow": return await unfollowCmd(it, o, deps);
      case "following": return await followingCmd(it, deps);
      case "feed": return await feedCmd(it, o, deps);
      case "unfeed": return await unfeedCmd(it, o, deps);
      case "team save": return await teamSaveCmd(it, o, deps);
      case "team list": return await teamListCmd(it, deps);
      case "team delete": return await teamDeleteCmd(it, o, deps);
      case "team watch": return await teamWatchCmd(it, o, deps);
      case "team unwatch": return await teamUnwatchCmd(it, o, deps);
    }
  } catch (e) {
    const off = notOn(e);
    if (off) return off;
    throw e;
  }
  return say("Pick event, follow, setup or team.");
}

// ── finding an event ─────────────────────────────────────────────────────
const AC_TIMEOUT = 2000; // Discord drops suggestions after 3 seconds
const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const hasWords = (e, q) => { const t = [e.name, e.store, e.city].join(" ").toLowerCase(); return q.toLowerCase().split(/\s+/).every((w) => t.includes(w)); };
/**
 * Events by name or store: the ones running now first (biggest first), then what the Play Hub's
 * search has from yesterday to a week out. Nothing typed = just what is running. The search needs
 * 3 characters; a source that doesn't answer is left out.
 */
export async function findEvents(deps, q, timeout) {
  const s = String(q || "").trim(), api = apiFor(deps, timeout);
  const [now, hits] = await Promise.all([api.now(), s.length >= 3 ? api.search(s, day(-1), day(7)) : null]);
  const live = ((now && now.events) || []).filter((e) => !s || hasWords(e, s)).map((e) => ({ ...e, live: true }));
  const rest = ((hits && hits.events) || []).filter((e) => !live.some((x) => x.id === e.id) && !/complete|finish|cancel/i.test(e.status || ""));
  return [...live, ...rest];
}
// The store goes first: half of one night's events share a name, and a phone cuts the end off.
const eventLabel = (e) => {
  const tail = ` · ${e.players} players${e.live ? ", on now" : e.start ? ", " + new Date(e.start).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) : ""}`;
  return [e.store, e.name].filter(Boolean).join(" · ").slice(0, 100 - tail.length) + tail;
};
/** The event some text means: a link, a number, or a name that fits one event (one that is running wins). */
async function resolveEvent(deps, ref, timeout) {
  const id = parseEventRef(ref);
  if (id || String(ref || "").trim().length < 2) return { id };
  const near = await findEvents(deps, ref, timeout), live = near.filter((e) => e.live);
  const one = live.length === 1 ? live[0] : near.length === 1 ? near[0] : null;
  return one ? { id: String(one.id) } : { id: null, near };
}
/** {id, data} when the event could be read; otherwise `no` is what to answer and `near` what else it could be. */
export async function loadEvent(deps, ref) {
  const { id, near = [] } = await resolveEvent(deps, ref);
  if (!id) {
    const txt = escMd(String(ref).slice(0, 60));
    return { id: null, near, no: say(near.length
      ? `More than one event matches “${txt}”:\n${near.slice(0, 8).map((e) => `• ${escMd(eventLabel(e))}`).join("\n")}\nPick one from the list as you type.`
      : `I couldn't find an event called “${txt}”. Try the store's name, or paste the Ravensburger Play event link.`) };
  }
  const data = await apiFor(deps).event(id);
  return data && data.event ? { id, data } : { id, data: null, no: say(`I couldn't read event ${id} from Ravensburger Play just now — try again in a moment.`) };
}

// ── /live event ──────────────────────────────────────────────────────────
async function eventCmd(ref, deps) {
  const { data, no } = await loadEvent(deps, ref);
  if (!data) return no;
  const model = await loadModel(apiFor(deps), data.event, data.regs);
  if (!model) return say("Ravensburger Play didn't answer for that event's rounds — try again in a moment.");
  return eventMessage(model);
}

// ── roster lookup ────────────────────────────────────────────────────────
// A regs row is [uid, handle, status, w, l, d, pts, place, deck].
export function findPlayer(regs, q) {
  const s = String(q || "").trim();
  if (!s) return { none: true, near: [] };
  if (/^\d+$/.test(s)) { const hit = regs.find((r) => String(r[0]) === s); if (hit) return { hit }; }
  const lc = s.toLowerCase();
  const exact = regs.filter((r) => String(r[1]).toLowerCase() === lc);
  if (exact.length === 1) return { hit: exact[0] };
  const part = regs.filter((r) => String(r[1]).toLowerCase().includes(lc));
  if (part.length === 1) return { hit: part[0] };
  return { none: !part.length && !exact.length, near: (exact.length ? exact : part).slice(0, 5) };
}

async function followCmd(it, o, deps) {
  const { id, data, no } = await loadEvent(deps, optVal(o, "event", ""));
  if (!data) return no;
  const ev = data.event;
  if (ev.lifecycle === FINISHED) return say(`**${escMd(ev.name)}** is already over.`);
  const many = String(optVal(o, "players", "")).trim();
  if (many) return pickerPayload({ kind: "f", ev, regs: data.regs || [], text: many });
  const q = String(optVal(o, "player", ""));
  if (!q.trim()) return say("Give a `player` (type to search), or `players` — names or a team tag, separated by commas — to pick several at once.");
  const f = findPlayer(data.regs || [], q);
  if (!f.hit) {
    return say(f.near && f.near.length
      ? `More than one player matches “${escMd(q.slice(0, 40))}”: ${f.near.map((r) => escMd(String(r[1]))).join(", ")}. Pick one from the list as you type.`
      : `No player named “${escMd(q.slice(0, 40))}” is registered in **${escMd(ev.name)}** (names are the handles players show at the event).`);
  }
  const [uid, handle] = f.hit;
  const mine = await deps.db.getService(T.follows, { select: "player_uid", channel_id: "eq." + it.channel_id, rph_event_id: "eq." + id, limit: 100 });
  if (!mine.some((r) => String(r.player_uid) === String(uid)) && mine.length >= MAX_FOLLOWS_PER_EVENT) {
    return say(`This channel already follows ${MAX_FOLLOWS_PER_EVENT} players in that event — unfollow someone first.`);
  }
  await deps.db.upsert(T.follows, [{
    discord_user_id: String(userOf(it).id || ""), guild_id: String(it.guild_id), channel_id: String(it.channel_id),
    rph_event_id: Number(id), player_uid: Number(uid), player_handle: String(handle).slice(0, 80),
  }], "channel_id,rph_event_id,player_uid");
  return { content: "", embeds: [{
    title: `Following ${String(handle).slice(0, 60)}`, url: liveUrl(id), color: BRAND_COLOR,
    description: `<#${it.channel_id}> will get **${escMd(String(handle))}**'s table and opponent when each round of **${escMd(ev.name)}** is paired, then the result.`,
    footer: { text: "Stop with /live setup · names are the handles shown at the event · packs.ink/compete" },
  }], components: [] };
}

async function unfollowCmd(it, o, deps) {
  const q = String(optVal(o, "player", "")).trim();
  const rows = await deps.db.getService(T.follows, { select: "id,rph_event_id,player_uid,player_handle,discord_user_id", channel_id: "eq." + it.channel_id, order: "id.asc", limit: 200 });
  let hit = rows.find((r) => `${r.rph_event_id}:${r.player_uid}` === q);
  if (!hit) {
    const lc = q.toLowerCase();
    const m = rows.filter((r) => r.player_handle.toLowerCase() === lc);
    const part = m.length ? m : rows.filter((r) => r.player_handle.toLowerCase().includes(lc));
    if (part.length > 1) return say(`More than one followed player matches: ${part.map((r) => `${escMd(r.player_handle)} (event ${r.rph_event_id})`).join(", ")}. Pick one from the list as you type.`);
    hit = part[0];
  }
  if (!hit) return say(`This channel isn't following “${escMd(q.slice(0, 40))}”. \`/live setup\` shows who it follows.`);
  if (String(hit.discord_user_id) !== String(userOf(it).id) && !canManage(it)) return say("Only the person who followed them, or someone who can manage channels, can unfollow.");
  await deps.db.del(T.follows, { id: "eq." + hit.id });
  return say(`Stopped following **${escMd(hit.player_handle)}** here.`);
}

async function followingCmd(it, deps) {
  if (!it.guild_id) return say("Following works in server channels — run `/live follow` in a server.");
  if (!deps.db.hasService) return say("Live tracking isn't switched on for this bot yet.");
  const [follows, feeds] = await Promise.all([
    deps.db.getService(T.follows, { select: "rph_event_id,player_uid,player_handle", channel_id: "eq." + it.channel_id, order: "rph_event_id.asc,id.asc", limit: 200 }),
    deps.db.getService(T.feeds, { select: "rph_event_id", channel_id: "eq." + it.channel_id, limit: 20 }),
  ]);
  if (!follows.length && !feeds.length) return say("This channel follows no one yet. `/live follow` an event and a player to start.");
  const api = apiFor(deps);
  const eventIds = [...new Set(follows.map((f) => String(f.rph_event_id)))].slice(0, 3);
  const fields = [];
  for (const id of eventIds) {
    const data = await api.event(id);
    const mine = follows.filter((f) => String(f.rph_event_id) === id);
    const model = data && data.event ? await loadModel(api, data.event, data.regs) : null;
    const lines = mine.map((f) => `**${escMd(f.player_handle)}** — ${model ? playerStatus(model, f.player_uid) : "couldn't reach Ravensburger Play"}`);
    fields.push({ name: (model ? model.event.name : `Event ${id}`).slice(0, 250), value: lines.join("\n").slice(0, 1020), inline: false });
  }
  const more = new Set(follows.map((f) => String(f.rph_event_id))).size - eventIds.length;
  if (feeds.length) fields.push({ name: "Feeds", value: feeds.map((f) => `Round summaries for event ${f.rph_event_id}`).join("\n").slice(0, 1020), inline: false });
  return { content: "", embeds: [{
    title: "Followed in this channel", color: BRAND_COLOR, fields,
    footer: { text: (more > 0 ? `+${more} more event(s) not shown · ` : "") + "names are the handles shown at the event · packs.ink/compete" },
  }], components: [] };
}

async function feedCmd(it, o, deps) {
  const { id, data, no } = await loadEvent(deps, optVal(o, "event", ""));
  if (!data) return no;
  const ev = data.event;
  if (ev.lifecycle === FINISHED) return say(`**${escMd(ev.name)}** is already over.`);
  const rows = await deps.db.getService(T.feeds, { select: "rph_event_id", channel_id: "eq." + it.channel_id, limit: 20 });
  if (!rows.some((r) => String(r.rph_event_id) === id) && rows.length >= MAX_FEEDS_PER_CHANNEL) return say(`This channel already has ${MAX_FEEDS_PER_CHANNEL} feeds — \`/live unfeed\` one first.`);
  const options = {
    round_summary: !!optVal(o, "round_summary", true), top_tables: !!optVal(o, "top_tables", true),
    cut_line: !!optVal(o, "cut_line", true), final: !!optVal(o, "final", true),
    best_pairs: !!optVal(o, "best_pairs", false),
  };
  await deps.db.upsert(T.feeds, [{
    guild_id: String(it.guild_id), channel_id: String(it.channel_id), rph_event_id: Number(id), options,
    created_by: String(userOf(it).id || ""),
  }], "channel_id,rph_event_id");
  const on = Object.entries(options).filter(([, v]) => v).map(([k]) => k.replace("_", " "));
  return say(`Done — <#${it.channel_id}> gets **${escMd(ev.name)}** as it goes: ${on.join(", ") || "nothing (all options off)"}. ` +
    "The bot needs permission to send messages and embed links in this channel. Stop with `/live setup`.");
}

async function unfeedCmd(it, o, deps) {
  const { id, no } = await loadEvent(deps, optVal(o, "event", ""));
  if (!id) return no;
  const gone = await deps.db.del(T.feeds, { channel_id: "eq." + it.channel_id, rph_event_id: "eq." + id });
  return say(gone && gone.length ? `Stopped the feed of event ${id} in <#${it.channel_id}>.` : `There was no feed of event ${id} in this channel.`);
}

// ── autocomplete ─────────────────────────────────────────────────────────
// player: for follow, the event's roster (event: is the sibling option); for unfollow, who this channel follows.
// team: the server's saved teams. event: what is running or matches; for unfeed and team unwatch, this channel's own.
export async function liveAutocomplete(it, deps) {
  const sub = liveSub(it);
  const top = (it.data.options || [])[0] || {};
  const leaf = top.name === "team" ? ((top.options || [])[0] || {}) : top;
  const focused = (leaf.options || []).find((x) => x.focused);
  if (!focused || !["event", "player", "team"].includes(focused.name)) return [];
  const q = String(focused.value || "").trim().toLowerCase();
  const rank = (name) => (name.toLowerCase().startsWith(q) ? 0 : 1);
  if (focused.name === "event") {
    if (parseEventRef(q)) return []; // a link or a number: nothing to suggest, it works as typed
    const own = ["unfeed", "team unwatch"].includes(sub.name);
    if (own && (!it.guild_id || !deps.db.hasService)) return [];
    const list = own ? (await channelEvents(it, deps, AC_TIMEOUT)).filter((e) => !q || hasWords(e, q)) : await findEvents(deps, q, AC_TIMEOUT);
    return list.slice(0, 25).map((e) => ({ name: eventLabel(e), value: String(e.id) }));
  }
  if (focused.name === "team") {
    if (!it.guild_id || !deps.db.hasService) return [];
    const teams = await deps.db.getService(T.teams, { select: "id,name", guild_id: "eq." + it.guild_id, order: "id.asc", limit: 50 }).catch(() => []);
    return teams.filter((t) => !q || t.name.toLowerCase().includes(q)).sort((a, b) => rank(a.name) - rank(b.name))
      .slice(0, 25).map((t) => ({ name: t.name.slice(0, 100), value: t.name.slice(0, 100) }));
  }
  if (sub.name === "unfollow") {
    if (!it.guild_id || !deps.db.hasService) return [];
    const rows = await deps.db.getService(T.follows, { select: "rph_event_id,player_uid,player_handle", channel_id: "eq." + it.channel_id, order: "id.asc", limit: 100 });
    return rows.filter((r) => !q || r.player_handle.toLowerCase().includes(q))
      .sort((a, b) => rank(a.player_handle) - rank(b.player_handle)).slice(0, 25)
      .map((r) => ({ name: `${r.player_handle} · event ${r.rph_event_id}`.slice(0, 100), value: `${r.rph_event_id}:${r.player_uid}` }));
  }
  const { id } = await resolveEvent(deps, optVal(leaf.options, "event", ""), 1200);
  if (!id) return [];
  const data = await apiFor(deps, 1500).event(id);
  if (!data) return [];
  return (data.regs || []).filter((r) => r[0] != null && r[1] && (!q || String(r[1]).toLowerCase().includes(q)))
    .sort((a, b) => rank(String(a[1])) - rank(String(b[1])) || (b[6] || 0) - (a[6] || 0) || String(a[1]).localeCompare(String(b[1])))
    .slice(0, 25).map((r) => ({ name: String(r[1]).slice(0, 100), value: String(r[0]) }));
}

// ── bulk follow: search, then tick the names ─────────────────────────────
// Discord's select menu holds 25 options and cannot search, so the search is the command's
// `players:` text (names or a team tag, separated by commas) and the menu lists what matched.
const splitTerms = (text) => String(text || "").split(/[,;\n]+/).map((t) => t.trim()).filter(Boolean).slice(0, 40);

/** The roster rows matching `text`: per term the exact handle if there is one, else every handle containing it. */
export function matchPlayers(regs, text, max = MAX_TEAM_MEMBERS) {
  const rows = (regs || []).filter((r) => r[0] != null && r[1]);
  const picked = new Map(), unmatched = [];
  for (const term of splitTerms(text)) {
    const lc = term.toLowerCase();
    const exact = rows.filter((r) => String(r[1]).toLowerCase() === lc || (/^\d+$/.test(term) && String(r[0]) === term));
    const hits = exact.length ? exact : rows.filter((r) => String(r[1]).toLowerCase().includes(lc));
    if (!hits.length) unmatched.push(term);
    for (const r of hits) if (!picked.has(String(r[0]))) picked.set(String(r[0]), { r, exact: exact.length > 0 });
  }
  const all = [...picked.values()].sort((a, b) => (b.exact - a.exact) || ((b.r[6] || 0) - (a.r[6] || 0)) || String(a.r[1]).localeCompare(String(b.r[1]))).map((x) => x.r);
  return { rows: all.slice(0, max), unmatched, more: Math.max(0, all.length - max) };
}

const playerOption = (r) => ({
  label: String(r[1]).slice(0, 100), value: String(r[0]),
  description: `${r[3] || 0}-${r[4] || 0}${r[5] ? `-${r[5]}` : ""} · ${r[6] || 0} pts${r[2] && r[2] !== "COMPLETE" ? ` · ${String(r[2]).toLowerCase()}` : ""}`.slice(0, 100),
});

const PICK = "lv";
/** custom_id of the picker: lv|f|<event>[|<menu number>] (follow) or lv|s|<event>|<team name> (save a team). */
export const parseLiveId = (id) => {
  const m = String(id || "").match(/^lv\|([fs])\|(\d{1,9})(?:\|(.{1,24}))?$/u);
  return m ? { kind: m[1], eventId: m[2], team: m[1] === "s" ? m[3] || null : null, menu: m[1] === "f" && !!m[3] } : null;
};

/** A roster this size fits in the menus of one message, so nobody has to type a name. */
export const MENU_PLAYERS = 4 * MAX_TEAM_MEMBERS;
/** The menu(s) to tick players in: who matches `text`, or with no text the whole roster, A to Z. */
export function pickerPayload({ kind, ev, regs, text, team = null }) {
  if (text == null) {
    const all = regs.filter((r) => r[0] != null && r[1]).sort((a, b) => String(a[1]).localeCompare(String(b[1]), "en", { sensitivity: "base" })).slice(0, MENU_PLAYERS);
    if (!all.length) return say(`No one is registered in **${escMd(ev.name)}** yet.`);
    const menus = [];
    for (let i = 0; i < all.length; i += MAX_TEAM_MEMBERS) {
      const rows = all.slice(i, i + MAX_TEAM_MEMBERS), ends = [rows[0], rows[rows.length - 1]].map((r) => String(r[1]).slice(0, 30));
      menus.push({ type: 1, components: [{ type: 3, custom_id: `${PICK}|f|${ev.id}|${menus.length + 1}`, min_values: 1, max_values: rows.length,
        placeholder: all.length > MAX_TEAM_MEMBERS ? `${ends[0]} to ${ends[1]}` : "Players to follow", options: rows.map(playerOption) }] });
    }
    return { content: `Tick who to follow in **${escMd(ev.name)}** (a menu sends your choice when you close it).`, embeds: [], components: menus };
  }
  const { rows, unmatched, more } = matchPlayers(regs, text);
  if (!rows.length) {
    return say(`No one in **${escMd(ev.name)}** matches “${escMd(String(text).slice(0, 80))}”. Names are the handles players show at the event; try part of a name, or a team tag.`);
  }
  const notes = [
    more ? `${more} more matched than a menu holds — add more of each name to narrow it.` : "",
    unmatched.length ? `No match for: ${unmatched.slice(0, 8).map((t) => escMd(t.slice(0, 30))).join(", ")}.` : "",
  ].filter(Boolean);
  const options = rows.map(playerOption);
  const what = kind === "f" ? "Tick who to follow (the menu sends your choice when you close it)." : `Tick who is on **${escMd(team)}** (the menu sends your choice when you close it).`;
  return {
    content: `Found ${rows.length} player${rows.length === 1 ? "" : "s"} in **${escMd(ev.name)}**. ${what}${notes.length ? "\n" + notes.join(" ") : ""}`,
    embeds: [],
    components: [{ type: 1, components: [{
      type: 3, custom_id: `${PICK}|${kind}|${ev.id}${team ? "|" + team : ""}`, min_values: 1, max_values: options.length,
      placeholder: kind === "f" ? "Players to follow" : "Players on the team", options,
    }] }],
  };
}

/** A pick submitted from the menu (interactions.js routes `lv|…` ids here). */
export async function liveComponent(it, deps) {
  const pk = parseLiveId(it.data.custom_id);
  if (!pk) return say("That menu has expired.");
  const no = liveRefusal({ ...it, data: { options: [{ name: pk.kind === "f" ? "follow" : "team", options: pk.kind === "f" ? [] : [{ name: "save" }] }] } }, deps);
  if (no) return no;
  const picked = new Set((it.data.values || []).map(String));
  const data = await apiFor(deps).event(pk.eventId);
  if (!data || !data.event) return say(`I couldn't read event ${pk.eventId} from Ravensburger Play just now — pick again in a moment.`);
  const ev = data.event;
  const rows = (data.regs || []).filter((r) => picked.has(String(r[0])) && r[1]).slice(0, MAX_TEAM_MEMBERS);
  if (!rows.length) return say("None of those players are registered in that event any more.");
  try {
    if (pk.kind === "s") return await saveTeam(it, pk.team, ev, rows, deps);
    const done = await followMany(it, ev, rows, deps);
    // Picked from one of several menus: they stay, or the rest of the roster would be gone.
    return pk.menu && ev.lifecycle !== FINISHED ? { ...done, components: pickerPayload({ kind: "f", ev, regs: data.regs || [], text: null }).components } : done;
  } catch (e) {
    const off = notOn(e);
    if (off) return off;
    throw e;
  }
}

async function followMany(it, ev, rows, deps) {
  if (ev.lifecycle === FINISHED) return say(`**${escMd(ev.name)}** is already over.`);
  const mine = await deps.db.getService(T.follows, { select: "player_uid", channel_id: "eq." + it.channel_id, rph_event_id: "eq." + ev.id, limit: 100 });
  const have = new Set(mine.map((r) => String(r.player_uid)));
  const add = [], over = [];
  for (const r of rows) {
    if (have.has(String(r[0]))) continue;
    if (have.size + add.length >= MAX_FOLLOWS_PER_EVENT) over.push(String(r[1])); else add.push(r);
  }
  if (add.length) {
    await deps.db.upsert(T.follows, add.map((r) => ({
      discord_user_id: String(userOf(it).id || ""), guild_id: String(it.guild_id), channel_id: String(it.channel_id),
      rph_event_id: Number(ev.id), player_uid: Number(r[0]), player_handle: String(r[1]).slice(0, 80),
    })), "channel_id,rph_event_id,player_uid");
  }
  const names = (rs) => rs.map((r) => escMd(String(Array.isArray(r) ? r[1] : r))).slice(0, 25).join(", ");
  const confirm = { content: "", embeds: [{
    title: `Following ${add.length} player${add.length === 1 ? "" : "s"}`, url: liveUrl(ev.id), color: BRAND_COLOR,
    description: `<#${it.channel_id}> will get ${add.length ? names(add) : "no new players"} — table and opponent when each round of **${escMd(ev.name)}** is paired, then the result.`
      + (rows.length - add.length - over.length ? `\nAlready following: ${rows.length - add.length - over.length}.` : "")
      + (over.length ? `\nNot added (a channel follows at most ${MAX_FOLLOWS_PER_EVENT} per event): ${names(over)}.` : ""),
    footer: { text: "Stop with /live setup · names are the handles shown at the event · packs.ink/compete" },
  }], components: [] };
  // The picker is private, so the confirmation is posted to the channel as a follow-up
  // (interactions.js sends `_announce`), and the picker itself just says it is done.
  // When nothing was added there is nothing for the channel to hear.
  return add.length ? { content: "Done. Posted in the channel.", embeds: [], components: [], _announce: confirm } : confirm;
}

// ── saved teams (migration 214) ──────────────────────────────────────────
const teamsOf = (it, deps) => deps.db.getService(T.teams, { select: "id,name,name_key,created_by", guild_id: "eq." + it.guild_id, order: "id.asc", limit: 50 });
const findTeam = (teams, name) => teams.find((t) => t.name_key === String(name || "").trim().toLowerCase());

async function saveTeam(it, name, ev, rows, deps) {
  if (!name || !TEAM_NAME_RE.test(name)) return say("A team name is 1 to 24 letters, numbers, spaces or . _ ' -");
  const teams = await teamsOf(it, deps);
  const mine = findTeam(teams, name);
  if (!mine && teams.length >= MAX_TEAMS_PER_GUILD) return say(`This server already has ${MAX_TEAMS_PER_GUILD} teams — \`/live team delete\` one first.`);
  if (mine && String(mine.created_by) !== String(userOf(it).id) && !canManage(it)) return say(`**${escMd(mine.name)}** was saved by someone else; only they, or someone who can manage channels, can change it.`);
  const saved = await deps.db.upsert(T.teams, [{ guild_id: String(it.guild_id), name: mine ? mine.name : name, name_key: name.toLowerCase(), created_by: mine ? mine.created_by : String(userOf(it).id || "") }], "guild_id,name_key");
  const id = (saved && saved[0] && saved[0].id) || (mine && mine.id);
  await deps.db.del(T.members, { team_id: "eq." + id });
  await deps.db.upsert(T.members, rows.slice(0, MAX_TEAM_MEMBERS).map((r) => ({ team_id: id, player_uid: Number(r[0]), player_handle: String(r[1]).slice(0, 80) })), "team_id,player_uid");
  return { content: "", embeds: [{
    title: `${mine ? "Updated" : "Saved"} team ${name}`, color: BRAND_COLOR,
    description: `${rows.length} player${rows.length === 1 ? "" : "s"}: ${rows.map((r) => escMd(String(r[1]))).join(", ").slice(0, 1500)}\n\nPut it on an event with \`/live team watch\`: every member registered there is followed in that channel, and members who register later are added as they appear.`,
    footer: { text: "Teams belong to this server · /live team list · packs.ink/compete" },
  }], components: [] };
}

async function teamSaveCmd(it, o, deps) {
  const name = String(optVal(o, "name", "")).trim();
  if (!TEAM_NAME_RE.test(name)) return say("A team name is 1 to 24 letters, numbers, spaces or . _ ' -");
  const { id, data, no } = await loadEvent(deps, optVal(o, "event", ""));
  if (!data) return no;
  const ev = data.event;
  const text = String(optVal(o, "players", "")).trim();
  if (text) return pickerPayload({ kind: "s", ev, regs: data.regs || [], text, team: name });
  // No names: the team is who this channel follows in that event.
  const mine = await deps.db.getService(T.follows, { select: "player_uid,player_handle", channel_id: "eq." + it.channel_id, rph_event_id: "eq." + id, order: "id.asc", limit: 100 });
  if (!mine.length) return say("Say who is on the team with `players` (names or a team tag, separated by commas), or follow them in this channel first and save the team from that.");
  return saveTeam(it, name, ev, mine.slice(0, MAX_TEAM_MEMBERS).map((f) => [f.player_uid, f.player_handle]), deps);
}

async function teamListCmd(it, deps) {
  const teams = await teamsOf(it, deps);
  if (!teams.length) return say("No teams saved in this server yet. `/live team save` makes one.");
  const [members, watches] = await Promise.all([
    deps.db.getService(T.members, { select: "team_id,player_handle", team_id: `in.(${teams.map((t) => t.id).join(",")})`, limit: 1000 }),
    deps.db.getService(T.watches, { select: "team_id,rph_event_id", channel_id: "eq." + it.channel_id, limit: 50 }),
  ]);
  const fields = teams.slice(0, 10).map((t) => {
    const ms = members.filter((m) => String(m.team_id) === String(t.id)).map((m) => escMd(m.player_handle));
    const ws = watches.filter((w) => String(w.team_id) === String(t.id)).map((w) => w.rph_event_id);
    return { name: `${t.name} · ${ms.length}`.slice(0, 250), value: (ms.join(", ").slice(0, 900) || "no players") + (ws.length ? `\nWatching here: event ${ws.join(", ")}` : ""), inline: false };
  });
  return { content: "", embeds: [{ title: "Teams in this server", color: BRAND_COLOR, fields, footer: { text: "/live team watch puts one on an event · packs.ink/compete" } }], components: [] };
}

async function teamDeleteCmd(it, o, deps) {
  const teams = await teamsOf(it, deps);
  const t = findTeam(teams, optVal(o, "team", ""));
  if (!t) return say(`This server has no team called “${escMd(String(optVal(o, "team", "")).slice(0, 40))}”. \`/live team list\` shows them.`);
  if (String(t.created_by) !== String(userOf(it).id) && !canManage(it)) return say("Only the person who saved the team, or someone who can manage channels, can delete it.");
  await deps.db.del(T.watches, { team_id: "eq." + t.id });
  await deps.db.del(T.follows, { team_id: "eq." + t.id });
  await deps.db.del(T.teams, { id: "eq." + t.id });
  return say(`Deleted team **${escMd(t.name)}**, with the follows it added.`);
}

async function teamWatchCmd(it, o, deps) {
  const { id, data, no } = await loadEvent(deps, optVal(o, "event", ""));
  if (!data) return no;
  const ev = data.event;
  if (ev.lifecycle === FINISHED) return say(`**${escMd(ev.name)}** is already over.`);
  const t = findTeam(await teamsOf(it, deps), optVal(o, "team", ""));
  if (!t) return say(`This server has no team called “${escMd(String(optVal(o, "team", "")).slice(0, 40))}”. \`/live team list\` shows them.`);
  const mine = await deps.db.getService(T.watches, { select: "team_id,rph_event_id", channel_id: "eq." + it.channel_id, limit: 50 });
  if (!mine.some((w) => String(w.rph_event_id) === id && String(w.team_id) === String(t.id)) && mine.length >= MAX_WATCHES_PER_CHANNEL) {
    return say(`This channel already watches ${MAX_WATCHES_PER_CHANNEL} teams — \`/live team unwatch\` one first.`);
  }
  const recap = !!optVal(o, "recap", true);
  await deps.db.upsert(T.watches, [{
    team_id: t.id, guild_id: String(it.guild_id), channel_id: String(it.channel_id), rph_event_id: Number(id),
    options: { recap }, created_by: String(userOf(it).id || ""),
  }], "channel_id,rph_event_id,team_id");
  const [members, follows] = await Promise.all([
    deps.db.getService(T.members, { select: "player_uid,player_handle", team_id: "eq." + t.id, limit: 100 }),
    deps.db.getService(T.follows, { select: "player_uid", channel_id: "eq." + it.channel_id, rph_event_id: "eq." + id, limit: 100 }),
  ]);
  const a = teamFollowRows({
    regs: data.regs, members, have: new Set(follows.map((f) => String(f.player_uid))), eventId: id, channelId: it.channel_id,
    guildId: it.guild_id, userId: userOf(it).id, teamId: t.id,
  });
  if (a.rows.length) await deps.db.insertIgnore(T.follows, a.rows, "channel_id,rph_event_id,player_uid");
  const names = (xs) => xs.slice(0, 20).map((x) => escMd(String(x))).join(", ") + (xs.length > 20 ? ` and ${xs.length - 20} more` : "");
  return { content: "", embeds: [{
    title: `Watching team ${t.name}`, url: liveUrl(id), color: BRAND_COLOR,
    description: `<#${it.channel_id}> follows ${a.inEvent} of ${members.length} players of **${escMd(t.name)}** in **${escMd(ev.name)}**`
      + (a.rows.length ? ` (new: ${names(a.rows.map((r) => r.player_handle))})` : "") + "."
      + (a.missing.length ? `\nNot registered yet: ${names(a.missing)} — they are followed as soon as they appear.` : "")
      + (a.over.length ? `\nNot added (a channel follows at most ${MAX_FOLLOWS_PER_EVENT} per event): ${names(a.over)}.` : "")
      + `\n${recap ? "After each round the channel gets a recap: each player's result, who they lost to, record and rank." : "Round recaps are off."}`,
    footer: { text: "Stop with /live team unwatch · names are the handles shown at the event · packs.ink/compete" },
  }], components: [] };
}

async function teamUnwatchCmd(it, o, deps) {
  const { id, no } = await loadEvent(deps, optVal(o, "event", ""));
  if (!id) return no;
  const t = findTeam(await teamsOf(it, deps), optVal(o, "team", ""));
  if (!t) return say(`This server has no team called “${escMd(String(optVal(o, "team", "")).slice(0, 40))}”.`);
  const gone = await deps.db.del(T.watches, { channel_id: "eq." + it.channel_id, rph_event_id: "eq." + id, team_id: "eq." + t.id });
  if (!gone || !gone.length) return say(`**${escMd(t.name)}** wasn't being watched in event ${id} here.`);
  const unfollowed = await deps.db.del(T.follows, { channel_id: "eq." + it.channel_id, rph_event_id: "eq." + id, team_id: "eq." + t.id });
  return say(`Stopped watching **${escMd(t.name)}** in event ${id}; ${unfollowed.length} follow${unfollowed.length === 1 ? "" : "s"} it added removed (players someone followed by hand stay).`);
}
