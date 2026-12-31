// Player profiles through Supabase RPCs (supabase/213_rph_profiles.sql).
// `sbRpc(fn, args)` is worker/index.js's helper (POST /rest/v1/rpc/<fn> with the
// publishable key); it is passed in so this module has no keys or fetch of its own.
// Same output shapes as live/profiles_local.mjs.
import { boardWins } from "../live/circuit.mjs";
import { inviteQuery, buildQualified } from "../live/qualify.mjs";
import { noEmail } from "../live/rph.mjs";

const isEmail = s => noEmail(s) !== String(s ?? "");

/** Profile for one RPH user id, or null when they have no competitive results. */
export async function profile(uid, sbRpc) {
  uid = Number(uid);
  if (!Number.isSafeInteger(uid) || uid <= 0) return null;
  // The home store (supabase/234) and sign-ups (supabase/235) are extras: without them the page still answers.
  const extra = fn => sbRpc(fn, { p_uid: uid }).catch(() => null);
  const [p, home, upcoming] = await Promise.all([sbRpc("player_profile", { p_uid: uid }), extra("player_home"), extra("player_upcoming")]);
  if (!p || !p.player) return null;
  p.home = home && home.id && home.name ? home : null;
  p.upcoming = Array.isArray(upcoming) ? upcoming : [];
  const who = p.player; // an email address is never one of their names
  if (who.handles) who.handles = who.handles.filter(h => !isEmail(h.handle));
  if (isEmail(who.handle)) who.handle = who.handles && who.handles[0] ? who.handles[0].handle : `Player ${uid}`;
  return p;
}

/** Every meeting of a and b, newest first, from a's side. */
export async function h2h(a, b, sbRpc) {
  a = Number(a); b = Number(b);
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a <= 0 || b <= 0 || a === b) return [];
  const rows = await sbRpc("player_h2h", { p_a: a, p_b: b });
  return Array.isArray(rows) ? rows : [];
}

/** Everyone a player has met, [[uid, handle, [[event_id, round, res, pair]]]]: supabase/231. */
export async function opponents(uid, sbRpc) {
  const rows = await sbRpc("player_opponents", { p_uid: Number(uid) });
  if (!Array.isArray(rows)) throw new Error("player_opponents: no answer");
  return rows;
}

/** Everyone's Career Elo before and after an event, [[uid, before, after]]; [] when unrated: supabase/230. */
export async function eventElo(id, sbRpc) {
  const rows = await sbRpc("event_elo", { p_event: id });
  if (!Array.isArray(rows)) throw new Error("event_elo: no answer");
  return rows;
}

/** Handle-prefix search (>= 2 chars, <= 50). Result: [{uid, handle, events, last_seen}]. */
export async function search(q, limit = 20, sbRpc) {
  const s = String(q ?? "").trim();
  if ([...s].length < 2) return [];
  limit = Math.min(Math.max(Number.isFinite(+limit) ? Math.trunc(+limit) : 20, 1), 50);
  const rows = await sbRpc("player_search", { p_q: s, p_limit: limit });
  return Array.isArray(rows)
    ? rows.map((r) => ({ uid: r.uid, handle: r.handle, events: r.events, last_seen: r.last_seen }))
    : [];
}

/** One DLC season: board and events, ranked by Season Elo: supabase/225_season_elo.sql. */
export async function standings(n, sbRpc) {
  const d = await sbRpc("season_standings", { p_season: n });
  if (!d || !Array.isArray(d.leaders)) throw new Error("season_standings: no answer");
  return boardWins(d);
}

/** The season's standings for every player, short rows: supabase/225. */
export async function board(n, sbRpc) {
  const d = await sbRpc("season_board", { p_season: n });
  if (!d || !Array.isArray(d.rows)) throw new Error("season_board: no answer");
  return d;
}

/** The pair each player was last seen on, {pair: [uid, ...]}: supabase/233. */
export async function lastPairs(sbRpc) {
  const d = await sbRpc("player_last_pairs", {});
  if (!d || typeof d !== "object") throw new Error("player_last_pairs: no answer");
  return d;
}

/** Players and events for the search box: {players: [...], events: [...]}. */
export async function find(q, sbRpc) {
  const d = await sbRpc("rph_find", { p_q: q });
  if (!d || !Array.isArray(d.players)) throw new Error("rph_find: no answer");
  // Nobody is found by an email address, and one that matched is not named as their other name.
  return { ...d, players: d.players.filter(p => !(isEmail(p.aka) && q.includes("@"))).map(p => (isEmail(p.aka) ? { ...p, aka: undefined } : p)) };
}

/** Who earned a championship invite this season: rules + event list in live/qualify.mjs, finishers from supabase/221. */
export async function qualified(sbRpc) {
  const rows = await sbRpc("circuit_invites", { p_events: inviteQuery() });
  if (!Array.isArray(rows)) throw new Error("circuit_invites");
  return buildQualified(rows);
}

/** Circuit season from..to (ISO dates): leaders + events, see supabase/215_rph_season.sql. */
export async function season(from, to, sbRpc) {
  const d = await sbRpc("circuit_season", { p_from: from, p_to: to });
  return d && Array.isArray(d.leaders) ? d : { from, to, leaders: [], events: [] };
}
