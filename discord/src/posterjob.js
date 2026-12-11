// posterjob.js — one /decks pick: draw a deck's poster and post it.
//
// Runs in the deck-poster Supabase Edge Function (supabase/functions/
// deck-poster), NOT in the Worker: a poster is 0.3-0.7 s of CPU and the
// Worker's free plan allows 10 ms a request; the function allows 2 s
// (measured 12/7: a 60-card Coconut deck draws in ~0.7 s there). The Worker
// asks for one deck per request (interactions.js, postDecks) and reports what
// came back.
//
// The deck is read again with the public key, so one made private since the
// list was shown is not posted. The poster goes out as a PUBLIC follow-up on
// the picker's interaction; what couldn't go out is returned for the Worker's
// note to the picker alone.
import { loadDeck, deckLink, deckPoster } from "./deckposter.js";
import { sender, DISCORD_API } from "./send.js";
import { escMd } from "./text.js";

export const deckTitle = (loaded) => {
  const t = loaded.tournamentContext;
  return loaded.deck.name || (t ? `${t.player_name || "A player"}'s deck` : "Untitled deck");
};

// What the function accepts from the Worker. The webhook URL is built here
// from the function's own application id, so a caller can only name a token.
export const isToken = (s) => typeof s === "string" && s.length > 20 && s.length < 600 && /^[A-Za-z0-9_.-]+$/.test(s);
export const isSnowflake = (s) => typeof s === "string" && /^\d{5,25}$/.test(s);

// deps: { db, index, assets, origin, fetch, appId, discordApi?, log?, sleep? }
// -> { posted: true } | { skipped: "why, for the picker" }
export async function drawAndPost(deps, { deckId, token, who }) {
  const loaded = await loadDeck(deps.db, deckId);
  if (!loaded || loaded.deck.visibility !== "public") return { skipped: "a deck that is no longer public" };
  const linkUrl = await deckLink(deps.db, loaded.deck);
  let creatorName = null;
  if (loaded.deck.user_id && !loaded.tournamentContext) {
    const p = await deps.db.get("profiles", { select: "display_name", user_id: "eq." + loaded.deck.user_id }).catch(() => null);
    creatorName = (p && p[0] && p[0].display_name) || null;
  }
  const out = await deckPoster(deps, loaded, { creatorName, linkUrl });
  const title = deckTitle(loaded);
  if (!out) return { skipped: title + " (none of its cards are in the catalog yet)" };
  const name = "packs-ink-deck.png";
  const content = `-# Shared by <@${who}> with /decks` + (linkUrl ? ` · [${escMd(title)} on packs.ink](<${linkUrl}>)` : "");
  const url = `${deps.discordApi || DISCORD_API}/webhooks/${deps.appId}/${token}`;
  const r = await sender(deps)("POST", url, { content, attachments: [{ id: 0, filename: name }] }, [{ name, type: "image/png", data: out.png }]);
  if (r.ok) return { posted: true };
  deps.log && deps.log("deck post failed", r.status, (await r.text().catch(() => "")).slice(0, 400));
  return { skipped: title };
}
