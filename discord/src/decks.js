// decks.js — /decks: find decks, then post them as packs.ink deck posters.
//
//   /decks tournament   decks from tournaments: one event (autocomplete), or
//                       every event at once, newest first
//   /decks public       decks people made public on packs.ink (not tournament
//                       imports), newest first
//
// Both take `search`, read the way people type it: "core red green" is the
// Core format, decks with Ruby AND Emerald; whatever words are left match a
// player's name (tournaments) or a deck's name or maker (public). `card` keeps
// decks that play a card, any printing of it.
//
// The list is shown to the asker alone (25 a page). Picking up to 4 posts
// each deck's poster HERE, publicly, one message per poster: a poster is
// 2–5 MB, and four in one message would come close to what Discord takes.
// Every deck is re-read with the public key when it is posted, so a deck made
// private after the list was shown is not posted.
//
// Only public data, read with the site's publishable key (RLS: public decks
// only). /decks mine and favorites wait for Discord linking (migration 207).
import * as S from "./site.generated.js";
import { escMd } from "./embeds.js";

export const PAGE = 25, MAX_PICK = 4;
const BRAND_COLOR = 0x7c3aed;

// ── reading the search box ───────────────────────────────────────────────
const INK_WORDS = {
  Amber: ["amber", "yellow", "orange", "gold"], Amethyst: ["amethyst", "purple", "violet"],
  Emerald: ["emerald", "green"], Ruby: ["ruby", "red"], Sapphire: ["sapphire", "blue"],
  Steel: ["steel", "grey", "gray", "silver"],
};
const INK_OF = new Map(Object.entries(INK_WORDS).flatMap(([ink, ws]) => ws.map((w) => [w, ink])));
const FORMAT_OF = new Map([["core", "core"], ["infinity", "infinity"], ["inf", "infinity"], ["sealed", "sealed"], ["coconut", "coconut"]]);
// Words that say what is being looked for rather than narrowing it.
const FILLER = new Set(["tourney", "tourneys", "tournament", "tournaments", "deck", "decks", "and", "with", "constructed", "super", "format", "&", "+", "/"]);

// "core red green Bob" -> {format: "core", inks: ["Emerald", "Ruby"], text: "bob"}
export function parseSearch(raw) {
  const out = { format: null, inks: [], text: "" };
  const rest = [];
  for (const w of String(raw || "").toLowerCase().split(/[\s,;/+&]+/).filter(Boolean)) {
    if (INK_OF.has(w)) { const ink = INK_OF.get(w); if (!out.inks.includes(ink)) out.inks.push(ink); continue; }
    if (FORMAT_OF.has(w)) { out.format = FORMAT_OF.get(w); continue; }
    if (FILLER.has(w)) continue;
    rest.push(w);
  }
  out.inks.sort((a, b) => S.INKS.indexOf(a) - S.INKS.indexOf(b));
  out.text = rest.join(" ").replace(/[^\p{L}\p{N} '._-]/gu, "").trim().slice(0, 40);
  return out;
}

// ── the filter, carried in a button's custom_id (100 characters) ─────────
// dk|<t|p>|<page>|<format>|<ink mask>|<event>|<card>|<text>
// A uuid packs into 22 base64url characters; a card is one printing id
// (crd_<hex> packed the same way, anything else kept as written).
const b64 = (hex) => btoa(String.fromCharCode(...hex.match(/../g).map((h) => parseInt(h, 16)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64 = (s) => [...atob(s.replace(/-/g, "+").replace(/_/g, "/"))].map((c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const uuidOf = (hex) => `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
const packCard = (id) => (/^crd_[0-9a-f]{32}$/.test(id) ? "h" + b64(id.slice(4)) : "r" + String(id).replace(/^crd_/, ""));
const unpackCard = (s) => (s[0] === "h" ? "crd_" + unb64(s.slice(1)) : "crd_" + s.slice(1));
const FMT_CODE = { core: "c", infinity: "i", sealed: "s", coconut: "k" };
const FMT_OF_CODE = Object.fromEntries(Object.entries(FMT_CODE).map(([k, v]) => [v, k]));

export function listId(f, page) {
  const mask = f.inks.reduce((m, ink) => m | (1 << S.INKS.indexOf(ink)), 0);
  const head = ["dk", f.sub, page.toString(36), FMT_CODE[f.format] || "", mask.toString(36),
    f.event ? b64(f.event.replace(/-/g, "")) : "", f.card ? packCard(f.card) : ""].join("|") + "|";
  return head + f.text.replace(/\|/g, "").slice(0, Math.max(0, 100 - head.length));
}
export function parseListId(id) {
  const m = /^dk\|([tp])\|([0-9a-z]+)\|([a-z]?)\|([0-9a-z]+)\|([A-Za-z0-9_-]*)\|([A-Za-z0-9_-]*)\|(.*)$/.exec(String(id));
  if (!m) return null;
  const mask = parseInt(m[4], 36);
  return {
    sub: m[1], page: parseInt(m[2], 36), format: FMT_OF_CODE[m[3]] || null,
    inks: S.INKS.filter((_, i) => mask & (1 << i)),
    event: m[5] ? uuidOf(unb64(m[5])) : null, card: m[6] ? unpackCard(m[6]) : null, text: m[7] || "",
  };
}
export const pickId = (sub) => `dp|${sub}`;
export const parsePickId = (id) => { const m = /^dp\|([tp])$/.exec(String(id)); return m ? { sub: m[1] } : null; };

// ── the card filter: every printing of the card, as the decks store it ───
// Tournament decks store plain printing ids; a user's deck stores each one
// encrypted (encDeckDet, deterministic), so a public deck is matched on both.
function printingIdsOf(index, cardId) {
  const c = index.cards.find((x) => x.p.some((p) => p.id === cardId));
  return c ? { name: c.n, ids: c.p.map((p) => p.id) } : null;
}
// The card option: a suggestion's key, or whatever was typed.
export function cardFilterFrom(R, typed) {
  const q = String(typed || "").trim();
  if (!q) return null;
  // A typo still finds its card ("stich" scores 0.8); gibberish fuzzy-matching
  // some card ("zzzz not a card" -> 0.58) does not. The list names the card
  // it used either way ("plays …").
  const res = R.resolve(q);
  return res && res.kind === "card" && (res.exact || res.score >= 0.75) ? res.card.p[0].id : undefined;   // undefined: not found
}

// ── reads ────────────────────────────────────────────────────────────────
const ilike = (t) => `*${t.replace(/[*,()]/g, " ").trim()}*`;
// Quoted: a user deck's stored ids are "e1:…" and ":" is reserved in in.(…).
const inList = (ids) => `in.(${ids.map((x) => `"${x}"`).join(",")})`;
const inksParam = (inks) => (inks.length ? `cs.{${inks.join(",")}}` : undefined);

async function tournamentRows(deps, f, page) {
  const card = f.card ? printingIdsOf(deps.index, f.card) : null;
  const params = {
    select: "deck_id,tournament_name,event_date,tournament_format,num_players,place,player_name,deck_inks" + (card ? ",deck_cards!inner(card_id)" : ""),
    tournament_id: f.event ? "eq." + f.event : undefined,
    tournament_format: f.format && f.format !== "coconut" ? "eq." + f.format : undefined,
    deck_inks: inksParam(f.inks),
    player_name: f.text ? "ilike." + ilike(f.text) : undefined,
    "deck_cards.card_id": card ? inList(card.ids) : undefined,
    // A whole-field event with no placings (Worlds Swiss: every rank is the
    // field size, place empty) reads best by ink pair, then player.
    order: "event_date.desc,tournament_name.asc,place_rank.asc.nullslast,deck_inks.asc,player_name.asc,deck_id.asc",
    limit: PAGE + 1, offset: page * PAGE,
  };
  return { rows: await deps.db.get("tournament_results_v", params), card };
}

async function publicRows(deps, f, page) {
  const card = f.card ? printingIdsOf(deps.index, f.card) : null;
  let ids = card ? card.ids : null;
  if (ids) ids = [...ids, ...(await Promise.all(ids.map((id) => S.encDeckDet(id))))];
  // Few enough (tens) to read whole: names are encrypted, so the name search
  // runs here, after decoding.
  const rows = await deps.db.all("decks", {
    select: "id,name,inks,coconut_card,updated_at,user_id,tournament_decks(id)" + (ids ? ",deck_cards!inner(card_id)" : ""),
    visibility: "eq.public", tournament_decks: "is.null",
    inks: inksParam(f.inks),
    coconut_card: f.format === "coconut" ? "not.is.null" : undefined,
    "deck_cards.card_id": ids ? inList(ids) : undefined,
    order: "updated_at.desc,id.asc",
  }, { maxRows: 2000 });
  await Promise.all(rows.map((r) => S.decDeckMeta(r)));
  const owners = [...new Set(rows.map((r) => r.user_id).filter(Boolean))];
  const names = new Map();
  if (owners.length) {
    const ps = await deps.db.get("profiles", { select: "user_id,display_name", user_id: `in.(${owners.join(",")})` }).catch(() => []);
    for (const p of ps || []) names.set(p.user_id, p.display_name);
  }
  for (const r of rows) r.creator = names.get(r.user_id) || null;
  const t = f.text.toLowerCase();
  const hit = t ? rows.filter((r) => [r.name, r.creator, r.coconut_card && S.coconutDisplayName(S.getCoconutCard(r.coconut_card))]
    .some((s) => s && String(s).toLowerCase().includes(t))) : rows;
  return { rows: hit.slice(page * PAGE, page * PAGE + PAGE + 1), card };
}

// ── the list message ─────────────────────────────────────────────────────
const inkText = (inks) => (inks && inks.length ? inks.join("/") : "—");
const shortDate = (ymd) => {
  const d = new Date(String(ymd) + "T12:00:00Z");
  return isNaN(d) ? "" : d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
};
const fmtLabel = (f) => ({ core: "Core", infinity: "Infinity", sealed: "Super Sealed", coconut: "Coconut" }[f] || f);
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

function summary(f, card, eventName) {
  const bits = [];
  if (eventName) bits.push(eventName);
  if (f.format) bits.push(fmtLabel(f.format));
  if (f.inks.length) bits.push(f.inks.join(" + "));
  if (card) bits.push("plays " + card.name);
  if (f.text) bits.push(`“${f.text}”`);
  return bits.join(" · ");
}

export async function decksList(deps, f, page = 0) {
  const tourney = f.sub === "t";
  const [{ rows, card }, ev] = await Promise.all([
    tourney ? tournamentRows(deps, f, page) : publicRows(deps, f, page),
    tourney && f.event ? deps.db.get("tournaments", { select: "name", id: "eq." + f.event }).then((r) => r && r[0]).catch(() => null) : null,
  ]);
  const more = rows.length > PAGE;
  const shown = rows.slice(0, PAGE);
  const what = summary(f, card, ev && ev.name);
  const title = tourney ? "Tournament decks" : "Public decks";
  if (!shown.length) {
    return { content: page ? "No more decks." : `No ${tourney ? "tournament" : "public"} decks match${what ? " " + what : ""}.` +
      (f.card && !card ? " (That card isn't in the catalog.)" : "") +
      (!tourney && (f.format === "core" || f.format === "infinity" || f.format === "sealed") ? " Public decks can't be filtered by format yet." : ""),
      embeds: [], components: [] };
  }
  const lines = shown.map((r, i) => {
    const n = page * PAGE + i + 1;
    if (tourney) {
      const place = r.place ? `**${escMd(r.place)}** · ` : "";
      return `${n}. ${place}${inkText(r.deck_inks)} · ${escMd(r.player_name || "?")} — ${escMd(clip(r.tournament_name || "", 60))}` +
        (f.event ? "" : ` · ${shortDate(r.event_date)}`);
    }
    const lead = r.coconut_card ? S.coconutDisplayName(S.getCoconutCard(r.coconut_card)) : null;
    return `${n}. **${escMd(clip(r.name || "Untitled deck", 60))}** · ${inkText(r.inks)}` +
      (lead ? ` · Coconut: ${escMd(lead)}` : "") + (r.creator ? ` · by ${escMd(r.creator)}` : "");
  });
  const options = shown.map((r) => tourney ? {
    label: clip(`${r.place ? r.place + " · " : ""}${r.player_name || "Unknown player"}`, 100),
    description: clip(`${inkText(r.deck_inks)} · ${r.tournament_name || ""}`, 100), value: r.deck_id,
  } : {
    label: clip(r.name || "Untitled deck", 100),
    description: clip(`${inkText(r.inks)}${r.creator ? " · by " + r.creator : ""}`, 100), value: r.id,
  });
  const components = [{ type: 1, components: [{
    type: 3, custom_id: pickId(f.sub), placeholder: `Pick up to ${MAX_PICK} to post here`,
    min_values: 1, max_values: Math.min(MAX_PICK, options.length), options,
  }] }];
  if (page > 0 || more) components.push({ type: 1, components: [
    { type: 2, style: 2, label: "◀ Newer", custom_id: listId(f, Math.max(0, page - 1)), disabled: page === 0 },
    { type: 2, style: 2, label: "Older ▶", custom_id: listId(f, page + 1), disabled: !more },
  ] });
  return {
    embeds: [{
      title, color: BRAND_COLOR, description: (what ? `-# ${what}\n` : "") + lines.join("\n"),
      footer: { text: `${page ? `Page ${page + 1} · ` : ""}Only you see this list · what you pick is posted for everyone` },
    }],
    components,
  };
}

// ── autocomplete: the event box ──────────────────────────────────────────
export async function eventChoices(db, q) {
  const params = { select: "id,name,event_date,format,num_players", order: "event_date.desc,name.asc", limit: 25 };
  // Every word, anywhere in the name; a plural matches its singular ("worlds"
  // finds "World Championship").
  const words = String(q || "").toLowerCase().replace(/[*,().:]/g, " ").split(/\s+/).filter(Boolean).slice(0, 5)
    .map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w));
  if (words.length) params.and = `(${words.map((w) => `name.ilike.*${w}*`).join(",")})`;
  const rows = await db.get("tournaments", params);
  return (rows || []).map((r) => ({
    name: clip(`${r.name} · ${shortDate(r.event_date)}${r.num_players ? ` · ${r.num_players} players` : ""}`, 100), value: r.id,
  }));
}
export const isUuid = (s) => UUID.test(String(s || ""));
