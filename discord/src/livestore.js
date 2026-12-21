// livestore.js — the Supabase and Discord adapters under livepoll.js, and the
// cron entry point. See livepoll.js for what the poller does.
import { makeDb } from "./db.js";
import { sender, DISCORD_API } from "./send.js";
import { makeLiveApi, DEFAULT_LIVE_BASE } from "./live.js";
import { pollLive } from "./livepoll.js";

export const T = { follows: "live_follows", feeds: "live_feeds", posts: "live_posts", teams: "live_teams", members: "live_team_members", watches: "live_team_watches" };
const tableMissing = (e) => e && (e.status === 404 || e.code === "PGRST205" || e.code === "42P01");
const quoted = (keys) => `in.(${keys.map((k) => `"${String(k).replace(/"/g, "")}"`).join(",")})`;

/** live_follows / live_feeds / live_posts over PostgREST with the service key. */
export function supabaseStore(db) {
  return {
    follows: () => db.getService(T.follows, { select: "channel_id,rph_event_id,player_uid,player_handle,created_at", order: "id.asc", limit: 1000 }),
    feeds: () => db.getService(T.feeds, { select: "channel_id,rph_event_id,options", order: "id.asc", limit: 1000 }),
    // Saved-team watches with their team's members (migration 214). Without that migration: none,
    // so a bot on 212 alone keeps following and feeding.
    async watches() {
      try {
        const rows = await db.getService(T.watches, {
          select: "channel_id,guild_id,rph_event_id,team_id,options,created_by,team:live_teams(name,members:live_team_members(player_uid,player_handle))",
          order: "id.asc", limit: 1000,
        });
        return (rows || []).filter((w) => w.team).map((w) => ({ ...w, name: w.team.name, members: w.team.members || [] }));
      } catch (e) {
        if (tableMissing(e)) return [];
        throw e;
      }
    },
    // Follows that don't exist yet; one a person already added by hand keeps its row.
    async attach(rows) { if (rows.length) await db.insertIgnore(T.follows, rows, "channel_id,rph_event_id,player_uid"); },
    async done(ids) {
      const rows = await db.getService(T.posts, { select: "key", key: quoted(ids.map((i) => `live:${i}:done`)), limit: 1000 });
      return new Set((rows || []).map((r) => r.key.split(":")[1]));
    },
    // Only the keys the planner looks at: this event's current and previous round, and its finals.
    // (Every key of a big event is past PostgREST's 1,000-row page.)
    async posted(id, roundIds = []) {
      const or = [...roundIds.map((r) => `key.like.live:${id}:*:${r}*`), `key.like.live:${id}:final:*`];
      const rows = await db.getService(T.posts, { select: "key", or: `(${or.join(",")})`, limit: 1000 });
      return new Set((rows || []).map((r) => r.key));
    },
    // Insert-if-absent: PostgREST returns only the rows it really inserted.
    async claim(rows) {
      const got = await db.insertIgnore(T.posts, rows, "key");
      return (got || []).map((r) => r.key);
    },
    async release(keys) { if (keys.length) await db.del(T.posts, { key: quoted(keys) }); },
    async sent(keys, channelId, messageId) {
      if (!messageId || !keys.length) return;
      await db.upsert(T.posts, keys.map((key) => ({ key, channel_id: channelId, message_id: String(messageId) })), "key");
    },
  };
}

/** POST /channels/{id}/messages as the bot. Rate limits and 5xx get send.js's one retry. */
export function discordSender({ token, fetch: f, api = DISCORD_API, log, sleep }) {
  const send = sender({
    fetch: (url, init) => f(url, { ...init, headers: { ...(init && init.headers), Authorization: `Bot ${token}` } }),
    log, sleep,
  });
  return async (channelId, payload) => {
    const r = await send("POST", `${api}/channels/${channelId}/messages`, payload);
    let id = null;
    if (r.ok) { try { id = (await r.json()).id; } catch { /* no id: still posted */ } }
    return { ok: !!r.ok, status: r.status, id };
  };
}

/**
 * The Worker's scheduled() body. Quietly does nothing until the bot token, the
 * service key and migration 212 are all in place — the daily deploy switches the
 * cron on before any of them may be.
 */
export async function liveTick(env, { fetch: f = (...a) => fetch(...a), log = (...a) => console.log(...a) } = {}) {
  if (!env.DISCORD_BOT_TOKEN || !env.SUPABASE_SERVICE_KEY) return null;
  // Count every subrequest (Supabase, the site, Discord): a Worker may make 50 on the free plan,
  // and past the limit every fetch throws. LIVE_SUBREQUESTS raises it on the paid plan.
  const cap = Number(env.LIVE_SUBREQUESTS) || 45;
  let spent = 0;
  const counted = (...a) => { spent++; return f(...a); };
  const db = makeDb(env, counted);
  try {
    const res = await pollLive({
      store: supabaseStore(db),
      send: discordSender({ token: env.DISCORD_BOT_TOKEN, fetch: counted, api: env.DISCORD_API_BASE || DISCORD_API, log }),
      api: makeLiveApi({ base: env.LIVE_API_BASE || DEFAULT_LIVE_BASE, fetch: counted }),
      spare: () => cap - spent,
      log,
    });
    if (res.messages || res.failed) log("live tick", JSON.stringify(res));
    return res;
  } catch (e) {
    if (tableMissing(e)) return null;
    throw e;
  }
}
