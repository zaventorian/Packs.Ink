// deckposter.js — one deck's poster, drawn from live data when it is asked for.
//
// Reads the deck as it is NOW (a deck saved a minute ago shares like any
// other), then hands deckimage.js the same inputs DeckPosterModal gets on the
// site: the deck, its tournament line, its cards, the catalog rows for them,
// the price totals, the card pictures and the short link. See deckimage.js for
// the "change one, change both" rule.
//
// Inputs that are not live: the catalog (the daily index — a card's name,
// type, cost, inks and its one-copy poster prices `dp`) and the card pictures
// (baked per printing at deploy time). A card newer than the index is left
// off, as the site leaves off a card its catalog doesn't know.
import * as S from "./site.generated.js";
import { drawDeckPoster, decodePNG, thumbFile, LOGO_FILE, leaderFile, bonusFile } from "./deckimage.js";

// printing id -> {c: identity, p: printing}, built once per isolate.
let _byPrinting = null, _byPrintingIndex = null;
function printingsOf(index) {
  if (_byPrintingIndex !== index) {
    _byPrinting = new Map();
    for (const c of index.cards) for (const p of c.p) _byPrinting.set(p.id, { c, p });
    _byPrintingIndex = index;
  }
  return _byPrinting;
}

// The catalog rows the poster reads, shaped like the site's: one row per
// printing carrying the fields posterDeckCards and friends look at.
export function cardByIdFor(index, ids) {
  const byP = printingsOf(index), out = {};
  for (const id of ids) {
    const hit = byP.get(id);
    if (!hit) continue;
    const { c } = hit;
    out[id] = [{
      card_id: id, "Product Name": c.n, card_type: c.t || null, cost: c.cost ?? null,
      inks: c.i || [], inkable: c.ik !== 0,
      // checkDeckLegality (the poster's banner): Christopher Robin - Hunny
      // Sage's ink exemption reads the grantor's text and the others' classifications.
      text: c.x || null, classifications: c.k || [],
    }];
  }
  return out;
}

// posterDeckCosts prices each card on its own and multiplies by its quantity,
// so the build stores each printing's one-copy prices (dp) and this sums them.
export function posterCosts(index, cards) {
  const byP = printingsOf(index), k = { nonFoil: 0, foil: 0, maxRarity: 0 };
  for (const c of cards) {
    const dp = (byP.get(c.card_id) || {}).p?.dp;
    if (!dp) continue;
    if (dp[0] != null) k.nonFoil += dp[0] * c.quantity;
    if (dp[1] != null) k.foil += dp[1] * c.quantity;
    if (dp[2] != null) k.maxRarity += dp[2] * c.quantity;
  }
  return k;
}

async function asset(deps, path) {
  if (!deps.assets) return null;
  const r = await deps.assets.fetch(new Request(deps.origin + path)).catch(() => null);
  if (!r || !r.ok) return null;
  try { return await decodePNG(new Uint8Array(await r.arrayBuffer())); } catch { return null; }
}

// The deck and everything the poster prints about it. null when the deck is
// gone or unreadable with this key (a private deck read without the owner's
// rights is simply not returned).
export async function loadDeck(db, deckId, { key } = {}) {
  const opts = key ? { key } : {};
  const [deck] = await db.all("decks", {
    select: "id,name,coconut_card,visibility,share_token,user_id", id: "eq." + deckId, order: "id.asc",
  }, { ...opts, maxRows: 1 });
  if (!deck) return null;
  const [cards, placed] = await Promise.all([
    db.all("deck_cards", { select: "card_id,quantity", deck_id: "eq." + deckId, order: "card_id.asc" }, opts),
    db.all("tournament_decks", {
      select: "place,place_rank,player_name,tournaments(name,num_players,format,event_date)", deck_id: "eq." + deckId, order: "id.asc",
    }, { ...opts, maxRows: 1 }),
  ]);
  await S.decDeckMeta(deck);
  const t = placed[0];
  return {
    deck,
    cards: await S.decDeckCards(cards),
    // The site's tournamentByDeckId entry for this deck.
    tournamentContext: t && t.tournaments ? {
      tournament_name: t.tournaments.name, num_players: t.tournaments.num_players,
      tournament_format: t.tournaments.format, event_date: t.tournaments.event_date,
      place: t.place, place_rank: t.place_rank, player_name: t.player_name,
    } : null,
  };
}

// The QR's and footer's link: the site's short link for a deck it would share
// (buildShareUrlFor, then deckShortUrl), the long link if the short one can't
// be minted, none for a private deck.
export async function deckLink(db, deck) {
  if (!deck || deck.visibility === "private") return null;
  const token = deck.visibility !== "public" && deck.share_token ? deck.share_token : null;
  try {
    const code = await db.rpc("deck_short_code", { p_deck_id: deck.id, p_token: token });
    if (typeof code === "string" && code) return `https://packs.ink/?d=${code}`;
  } catch { /* fall back to the long link */ }
  return `https://packs.ink/?deck=${deck.id}` + (token ? `&token=${encodeURIComponent(token)}` : "");
}

// Draw it. Returns {png, w, h, cards} or null when the deck has no card the
// index knows.
export async function deckPoster(deps, loaded, { creatorName = null, linkUrl = null, now = new Date() } = {}) {
  const { deck, cards: deckCards, tournamentContext } = loaded;
  const cardById = cardByIdFor(deps.index, deckCards.map((c) => c.card_id));
  const cards = S.posterDeckCards(deckCards, cardById, deck.coconut_card);
  if (!cards.length) return null;
  // Format Coconut: the leader's picture, and its bonus card's (Robin's Bow)
  // tucked behind it — baked by name, as the site finds the bonus by name.
  const coconut = S.getCoconutCard(deck.coconut_card);
  const withBonus = !!(coconut && coconut.bonus);
  const [logo, leaderArt, bonusArt, ...pics] = await Promise.all([
    asset(deps, "/thumb/" + LOGO_FILE),
    coconut ? asset(deps, "/thumb/" + leaderFile(coconut.cn, withBonus)) : null,
    withBonus ? asset(deps, "/thumb/" + bonusFile(coconut.slug)) : null,
    ...cards.map((c) => asset(deps, "/thumb/" + thumbFile(c.card_id))),
  ]);
  const thumbs = new Map();
  cards.forEach((c, i) => { if (pics[i]) thumbs.set(c.card_id, pics[i]); });
  return await drawDeckPoster({
    deck, tournamentContext, creatorName, deckCards, cardById,
    costs: posterCosts(deps.index, cards), thumbs, logo, linkUrl, leaderArt, bonusArt,
    // The site prints new Date().toLocaleDateString() in the viewer's locale;
    // the bot's readers are mostly US, so M/D/YYYY.
    dateStr: now.toLocaleDateString("en-US"),
  });
}
