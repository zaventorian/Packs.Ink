// deck-poster — Supabase Edge Function (Deno): draws one deck's poster for the
// Discord bot's /decks and posts it to the picker's interaction.
//
// Why here and not in the bot's Worker: a poster is 0.3-0.7 s of CPU, the
// Worker's free plan allows 10 ms, and this runtime allows 2 s a request
// (measured 12/7 with a test copy: a 60-card Coconut deck drew in ~0.7 s).
// The Worker sends one deck a request; see postDecks in
// discord/src/interactions.js.
//
// The drawing code is the bot's own (discord/src/posterjob.js and what it
// imports), copied into ./lib by discord/tools/build_poster_fn.mjs at deploy
// time together with the day's card index — never edited here. The Discord
// bot workflow builds and deploys it after the Worker, so both always carry
// the same poster ("change one, change both", deckimage.js).
//
// Secrets (synced by .github/workflows/discord_bot.yml):
//   DECK_POSTER_SECRET       shared with the Worker; anything else is refused
//   DISCORD_APPLICATION_ID   the webhook URL is built from it here, so a
//                            caller can name an interaction token, never a URL
// Card pictures come from the bot Worker's static files (/thumb/…), which
// cost nothing to serve.
import INDEX from "./lib/card-index.js";
import { makeDb } from "./lib/discord/src/db.js";
import { drawAndPost, isToken, isSnowflake } from "./lib/discord/src/posterjob.js";

const SECRET = Deno.env.get("DECK_POSTER_SECRET") || "";
const APP_ID = Deno.env.get("DISCORD_APPLICATION_ID") || "";
const BOT_ORIGIN = "https://packs-ink-discord.packs-ink-app.workers.dev";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Constant-time, so the secret can't be guessed a character at a time.
function same(a: string, b: string) {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return d === 0;
}

const db = makeDb({});
const deps = {
  db, index: INDEX, origin: BOT_ORIGIN, appId: APP_ID,
  assets: { fetch: (r: Request) => fetch(r) },
  fetch: (...a: Parameters<typeof fetch>) => fetch(...a),
  // Never the token: only what went wrong.
  log: (...a: unknown[]) => console.log(...a),
};

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("method not allowed", { status: 405 });
  if (!SECRET || !APP_ID) return new Response("not configured", { status: 503 });
  if (!same(req.headers.get("x-poster-secret") || "", SECRET)) return new Response("forbidden", { status: 403 });
  let body: { deck_id?: unknown; token?: unknown; user_id?: unknown };
  try { body = await req.json(); } catch { return new Response("bad json", { status: 400 }); }
  const { deck_id, token, user_id } = body;
  if (typeof deck_id !== "string" || !UUID.test(deck_id) || !isToken(token) || !isSnowflake(user_id)) {
    return new Response("bad request", { status: 400 });
  }
  try {
    return Response.json(await drawAndPost(deps, { deckId: deck_id, token: token as string, who: user_id as string }));
  } catch (e) {
    console.log("deck poster failed", String((e as Error)?.stack || e).slice(0, 800));
    return Response.json({ skipped: "one deck (something went wrong drawing it)" });
  }
});
