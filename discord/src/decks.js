// decks.js — /decks: find decks, then post them as packs.ink deck posters.
//
//   /decks tournament   one search box, `deck`, over every event: colors, a
//                       player, an event, a finish. It is required so Discord
//                       opens its suggestions by itself (Zaven, 12/21: "it wont
//                       even show you the lists"); `event` only narrows it
//                       (12/22). A deck picked is posted at once; the first
//                       suggestion (or typed words) opens the list, to post up to 4.
//   /decks search       tournament decks across every event, newest first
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

// Clicking back into a box sends the chosen suggestion's own line as the
// search: the "pick up to 4" line is read as the search it carries.
const LIST_LINE = `Pick up to ${MAX_PICK} from a list: `, NEWEST = "the newest decks", WHOLE_EVENT = "every deck from this event";
const typedIn = (q) => {
  const t = String(q || "").trim();
  if (!t.startsWith(LIST_LINE)) return t;
  const s = t.slice(LIST_LINE.length).replace(/…$/, "");
  return s === NEWEST || s === WHOLE_EVENT ? "" : s;
};
// "core red green Bob" -> {format: "core", inks: ["Emerald", "Ruby"], text: "bob"}
export function parseSearch(raw) {
  const out = { format: null, inks: [], text: "" };
  const rest = [];
  for (const w of typedIn(raw).toLowerCase().split(/[\s,;/+&]+/).filter(Boolean)) {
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
// The list's ink menu: the same filter under its own prefix; what is ticked replaces its inks.
export const inkMenuId = (f) => "di" + listId(f, 0).slice(2);
export const parseInkMenu = (id, values) => {
  const f = /^di\|/.test(String(id)) ? parseListId("dk" + String(id).slice(2)) : null;
  return f && { ...f, page: 0, inks: S.INKS.filter((i) => (values || []).includes(i)) };
};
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

// Every word, anywhere in the name; a plural matches its singular ("worlds"
// finds "World Championship").
const nameWords = (q) => String(q || "").toLowerCase().replace(/[*,().:"\\]/g, " ").split(/\s+/).filter(Boolean).slice(0, 5)
  .map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w));

// Words left over: a finish ("5th", "top 8"; a bare number only on its own,
// so "tampa 2026" stays a name; never a year), then a player. Across events each word may
// name the player or the event: "tampa bob".
function whoParams(text, event) {
  const m = [...text.matchAll(/(?<!\S)(top ?)?(\d{1,4})(st|nd|rd|th)?(?!\S)/gi)].find((x) => x[1] || x[3] || (x[0] === text && +x[2] < 2000));
  const rest = (m ? text.replace(m[0], " ") : text).trim();
  const words = event ? [] : nameWords(rest);
  return {
    place_rank: m ? `${m[1] ? "lte" : "eq"}.${m[2]}` : undefined,
    player_name: event && rest ? "ilike." + ilike(rest) : undefined,
    and: words.length ? `(${words.map((w) => `or(player_name.ilike."*${w}*",tournament_name.ilike."*${w}*")`).join(",")})` : undefined,
  };
}

async function tournamentRows(deps, f, page) {
  const card = f.card ? printingIdsOf(deps.index, f.card) : null;
  const params = {
    select: "deck_id,tournament_name,event_date,tournament_format,num_players,place,player_name,deck_inks" + (card ? ",deck_cards!inner(card_id)" : ""),
    tournament_id: f.event ? "eq." + f.event : undefined,
    tournament_format: f.format && f.format !== "coconut" ? "eq." + f.format : undefined,
    deck_inks: inksParam(f.inks),
    ...whoParams(f.text, f.event),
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
  // One event: its name is the title, not a line on every deck.
  const what = summary(f, card, shown.length ? null : ev && ev.name);
  const title = ev ? clip(ev.name, 250) : tourney ? "Tournament decks" : "Public decks";
  const inkMenu = { type: 1, components: [{
    type: 3, custom_id: inkMenuId(f), placeholder: "Filter by ink", min_values: 0, max_values: 2,
    options: S.INKS.map((i) => ({ label: i, value: i, default: f.inks.slice(0, 2).includes(i) })),
  }] };
  if (!shown.length) {
    return { content: page ? "No more decks." : `No ${tourney ? "tournament" : "public"} decks match${what ? " " + what : ""}.` +
      (f.card && !card ? " (That card isn't in the catalog.)" : "") +
      (!tourney && (f.format === "core" || f.format === "infinity" || f.format === "sealed") ? " Public decks can't be filtered by format yet." : ""),
      embeds: [], components: f.event || f.inks.length ? [inkMenu] : [] };
  }
  const lines = shown.map((r, i) => {
    const n = page * PAGE + i + 1;
    if (tourney) {
      const place = r.place ? `**${escMd(r.place)}** · ` : "";
      return `${n}. ${place}${inkText(r.deck_inks)} · ${escMd(r.player_name || "?")}` +
        (f.event ? "" : ` — ${escMd(clip(r.tournament_name || "", 60))} · ${shortDate(r.event_date)}`);
    }
    const lead = r.coconut_card ? S.coconutDisplayName(S.getCoconutCard(r.coconut_card)) : null;
    return `${n}. **${escMd(clip(r.name || "Untitled deck", 60))}** · ${inkText(r.inks)}` +
      (lead ? ` · Coconut: ${escMd(lead)}` : "") + (r.creator ? ` · by ${escMd(r.creator)}` : "");
  });
  const options = shown.map((r) => tourney ? {
    label: clip(`${r.place ? r.place + " · " : ""}${r.player_name || "Unknown player"}`, 100),
    description: clip(inkText(r.deck_inks) + (f.event ? "" : ` · ${r.tournament_name || ""}`), 100), value: r.deck_id,
  } : {
    label: clip(r.name || "Untitled deck", 100),
    description: clip(`${inkText(r.inks)}${r.creator ? " · by " + r.creator : ""}`, 100), value: r.id,
  });
  const components = [{ type: 1, components: [{
    type: 3, custom_id: pickId(f.sub), placeholder: `Pick up to ${MAX_PICK} to post here`,
    min_values: 1, max_values: Math.min(MAX_PICK, options.length), options,
  }] }, inkMenu];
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
  const words = nameWords(String(q || "").split(" · ")[0]);   // a chosen line sent back: its name only
  if (words.length) params.and = `(${words.map((w) => `name.ilike.*${w}*`).join(",")})`;
  const rows = await db.get("tournaments", params);
  return (rows || []).map((r) => ({
    name: clip(`${r.name} · ${shortDate(r.event_date)}${r.num_players ? ` · ${r.num_players} players` : ""}`, 100), value: r.id,
  }));
}
// ── autocomplete: the deck box, across events or in the one picked beside it ───
// Nothing typed: the newest event's top finishers. The first choice opens the
// list, where up to 4 can be posted; its value is what was typed, so the list
// is the same search.
export const ALL_DECKS = "all";
export async function deckChoices(deps, event, q) {
  if (event && !isUuid(event)) return [{ name: "Pick the event from its own suggestions, or clear that box", value: ALL_DECKS }];
  const f = parseSearch(q), typed = typedIn(q);
  const { rows } = await tournamentRows(deps, { ...f, format: event ? null : f.format, event: event || null }, 0);
  const list = rows.length ? { name: clip(LIST_LINE + (typed || (event ? WHOLE_EVENT : NEWEST)), 100), value: typed || ALL_DECKS }
    : event ? { name: "No deck matches that. See every deck from this event", value: ALL_DECKS }
    : { name: "No deck matches that. Try colors, a player, an event or a finish", value: typed || ALL_DECKS };
  return [list, ...rows.slice(0, 24).map((r) => ({
    name: clip(`${r.place ? r.place + " · " : ""}${r.player_name || "Unknown player"} · ${inkText(r.deck_inks)}${event ? "" : " · " + r.tournament_name}`, 100), value: r.deck_id,
  }))];
}
export const isUuid = (s) => UUID.test(String(s || ""));
