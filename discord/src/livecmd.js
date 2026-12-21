// livecmd.js — the /live slash command: event, follow, unfollow, following, feed, unfeed.
// Replies are plain payloads ({content?, embeds, components}); interactions.js defers and PATCHes them.
// The posting itself is the cron poller's (livepoll.js); these only record WHAT to post WHERE.
import { escMd } from "./text.js";
import { BRAND_COLOR } from "./embeds.js";
import { parseEventRef, makeLiveApi, loadModel, eventMessage, playerStatus, liveUrl, FINISHED } from "./live.js";
import { T } from "./livestore.js";

const MANAGE_CHANNELS = 1n << 4n;
const MANAGE_GUILD = 1n << 5n;
export const MAX_FOLLOWS_PER_EVENT = 25;   // per channel
export const MAX_FEEDS_PER_CHANNEL = 3;

const opt = (options, name) => (options || []).find((o) => o.name === name);
const optVal = (options, name, dflt) => { const o = opt(options, name); return o ? o.value : dflt; };
const say = (content) => ({ content, embeds: [], components: [] });
const userOf = (it) => ((it.member && it.member.user) || it.user || {});
const perms = (it) => BigInt(it.member && it.member.permissions ? it.member.permissions : "0");
const canManage = (it) => !!(perms(it) & (MANAGE_CHANNELS | MANAGE_GUILD));
const apiFor = (deps) => makeLiveApi({ base: deps.liveApiBase, fetch: deps.fetch });

// Known before any read: a refusal answers the asker alone.
export function liveRefusal(it, deps) {
  const sub = ((it.data.options || [])[0] || {}).name;
  if (!["follow", "unfollow", "feed", "unfeed"].includes(sub)) return null;
  if (!it.guild_id) return say("Following and feeds post into a server channel — run this in a server.");
  // Posting is the bot's own REST call: it has to be IN the server, not just user-installed.
  const owners = it.authorizing_integration_owners;
  if (owners && !("0" in owners)) return say("Add the bot to this server first (the install link is `/invite` on the bot's page) — user-installed commands can't post by themselves.");
  if ((sub === "feed" || sub === "unfeed") && !canManage(it)) return say("Only people who can manage channels here can set up a feed.");
  if (!deps.db.hasService) return say("Live tracking isn't switched on for this bot yet.");
  return null;
}

export async function liveCommand(it, deps) {
  const sub = (it.data.options || [])[0] || {};
  const o = sub.options || [];
  try {
    switch (sub.name) {
      case "event": return await eventCmd(String(optVal(o, "event", "")), deps);
      case "follow": return await followCmd(it, o, deps);
      case "unfollow": return await unfollowCmd(it, o, deps);
      case "following": return await followingCmd(it, deps);
      case "feed": return await feedCmd(it, o, deps);
      case "unfeed": return await unfeedCmd(it, o, deps);
    }
  } catch (e) {
    if (e && (e.status === 404 || e.code === "PGRST205" || e.code === "42P01")) return say("Live tracking isn't switched on for this bot yet.");
    throw e;
  }
  return say("Pick event, follow, unfollow, following or feed.");
}

const noEvent = (txt) => say(`I couldn't find an event from “${escMd(String(txt).slice(0, 60))}”. Paste the Ravensburger Play event link or its number (the digits at the end of the link).`);
async function loadEvent(deps, ref) {
  const id = parseEventRef(ref);
  if (!id) return { id: null };
  const data = await apiFor(deps).event(id);
  return { id, data: data && data.event ? data : null };
}

// ── /live event ──────────────────────────────────────────────────────────
async function eventCmd(ref, deps) {
  const { id, data } = await loadEvent(deps, ref);
  if (!data) return id ? say(`I couldn't read event ${id} from Ravensburger Play just now — try again in a moment.`) : noEvent(ref);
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
  const { id, data } = await loadEvent(deps, optVal(o, "event", ""));
  if (!data) return id ? say(`I couldn't read event ${id} from Ravensburger Play just now — try again in a moment.`) : noEvent(optVal(o, "event", ""));
  const ev = data.event;
  if (ev.lifecycle === FINISHED) return say(`**${escMd(ev.name)}** is already over.`);
  const q = String(optVal(o, "player", ""));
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
    footer: { text: "Stop with /live unfollow · names are the handles shown at the event · packs.ink/live" },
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
  if (!hit) return say(`This channel isn't following “${escMd(q.slice(0, 40))}”. \`/live following\` lists who it follows.`);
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
    footer: { text: (more > 0 ? `+${more} more event(s) not shown · ` : "") + "names are the handles shown at the event · packs.ink/live" },
  }], components: [] };
}

async function feedCmd(it, o, deps) {
  const { id, data } = await loadEvent(deps, optVal(o, "event", ""));
  if (!data) return id ? say(`I couldn't read event ${id} from Ravensburger Play just now — try again in a moment.`) : noEvent(optVal(o, "event", ""));
  const ev = data.event;
  if (ev.lifecycle === FINISHED) return say(`**${escMd(ev.name)}** is already over.`);
  const rows = await deps.db.getService(T.feeds, { select: "rph_event_id", channel_id: "eq." + it.channel_id, limit: 20 });
  if (!rows.some((r) => String(r.rph_event_id) === id) && rows.length >= MAX_FEEDS_PER_CHANNEL) return say(`This channel already has ${MAX_FEEDS_PER_CHANNEL} feeds — \`/live unfeed\` one first.`);
  const options = {
    round_summary: !!optVal(o, "round_summary", true), top_tables: !!optVal(o, "top_tables", true),
    cut_line: !!optVal(o, "cut_line", true), final: !!optVal(o, "final", true),
  };
  await deps.db.upsert(T.feeds, [{
    guild_id: String(it.guild_id), channel_id: String(it.channel_id), rph_event_id: Number(id), options,
    created_by: String(userOf(it).id || ""),
  }], "channel_id,rph_event_id");
  const on = Object.entries(options).filter(([, v]) => v).map(([k]) => k.replace("_", " "));
  return say(`Done — <#${it.channel_id}> gets **${escMd(ev.name)}** as it goes: ${on.join(", ") || "nothing (all options off)"}. ` +
    "The bot needs permission to send messages and embed links in this channel. Stop with `/live unfeed`.");
}

async function unfeedCmd(it, o, deps) {
  const id = parseEventRef(optVal(o, "event", ""));
  if (!id) return noEvent(optVal(o, "event", ""));
  const gone = await deps.db.del(T.feeds, { channel_id: "eq." + it.channel_id, rph_event_id: "eq." + id });
  return say(gone && gone.length ? `Stopped the feed of event ${id} in <#${it.channel_id}>.` : `There was no feed of event ${id} in this channel.`);
}

// ── autocomplete ─────────────────────────────────────────────────────────
// player: for follow, the event's roster (event: is the sibling option); for unfollow, who this channel follows.
export async function liveAutocomplete(it, deps) {
  const sub = (it.data.options || [])[0] || {};
  const focused = (sub.options || []).find((x) => x.focused);
  if (!focused || focused.name !== "player") return [];
  const q = String(focused.value || "").trim().toLowerCase();
  const rank = (name) => (name.toLowerCase().startsWith(q) ? 0 : 1);
  if (sub.name === "unfollow") {
    if (!it.guild_id || !deps.db.hasService) return [];
    const rows = await deps.db.getService(T.follows, { select: "rph_event_id,player_uid,player_handle", channel_id: "eq." + it.channel_id, order: "id.asc", limit: 100 });
    return rows.filter((r) => !q || r.player_handle.toLowerCase().includes(q))
      .sort((a, b) => rank(a.player_handle) - rank(b.player_handle)).slice(0, 25)
      .map((r) => ({ name: `${r.player_handle} · event ${r.rph_event_id}`.slice(0, 100), value: `${r.rph_event_id}:${r.player_uid}` }));
  }
  const id = parseEventRef(optVal(sub.options, "event", ""));
  if (!id) return [];
  const data = await apiFor(deps).event(id);
  if (!data) return [];
  return (data.regs || []).filter((r) => r[0] != null && r[1] && (!q || String(r[1]).toLowerCase().includes(q)))
    .sort((a, b) => rank(String(a[1])) - rank(String(b[1])) || (b[6] || 0) - (a[6] || 0) || String(a[1]).localeCompare(String(b[1])))
    .slice(0, 25).map((r) => ({ name: String(r[1]).slice(0, 100), value: String(r[0]) }));
}
