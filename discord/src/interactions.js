// interactions.js — one Discord interaction in, one response out.
//
// Discord gives an interaction 3 seconds. Anything that touches the database
// is therefore DEFERRED: answer "thinking…" (type 5, or 6 for a button) at
// once, do the work in waitUntil, then PATCH the original message. Only the
// things that are pure and local — autocomplete, /help — answer directly.
import * as E from "./embeds.js";
import * as D from "./data.js";
import { kayleeStats, kayleePack, isKayleeId } from "./kaylee.js";
import { setOverview, setMessage, openPacks, packMessage, parsePackId, newCards, newCardsMessage, freshRevealRows } from "./set.js";
import { CALENDAR_REGIONS, calRegionOf } from "./site.generated.js";
import { setNumber, setQuery, setScore } from "./resolver.js";
import { norm } from "./text.js";
import { chartResponse } from "./charts.js";
import * as DK from "./decks.js";
import { liveCommand, liveRefusal, liveAutocomplete, liveComponent, liveEphemeral, parseLiveId } from "./livecmd.js";
import { parsePanelId, panelAction } from "./livepanel.js";
import { sender, DISCORD_API, EPHEMERAL, QUIET } from "./send.js";

export const T = { PING: 1, COMMAND: 2, COMPONENT: 3, AUTOCOMPLETE: 4, MODAL_SUBMIT: 5 };
export const R_ = { PONG: 1, MESSAGE: 4, DEFERRED: 5, DEFERRED_UPDATE: 6, AUTOCOMPLETE: 8, MODAL: 9 };
import { applyLayout, layoutOfMessage } from "./layout.js";
const MANAGE_GUILD = 1n << 5n;
export { DISCORD_API };

const opt = (options, name) => (options || []).find((o) => o.name === name);
const optVal = (options, name, dflt) => { const o = opt(options, name); return o ? o.value : dflt; };

export async function handleInteraction(it, deps) {
  // The replies built here and now (/set, /open, the pack buttons) have no
  // deferred fallback: a throw used to be a 500 and "interaction failed".
  try {
    if (it.type === T.PING) return { type: R_.PONG };
    if (it.type === T.AUTOCOMPLETE) return autocomplete(it, deps);
    if (it.type === T.COMMAND) return command(it, deps);
    if (it.type === T.COMPONENT) return component(it, deps);
    if (it.type === T.MODAL_SUBMIT) return modalSubmit(it, deps);
  } catch (e) {
    deps.log && deps.log("interaction threw", e && e.stack || e);
    if (it.type === T.AUTOCOMPLETE) return { type: R_.AUTOCOMPLETE, data: { choices: [] } };
    return { type: R_.MESSAGE, data: { content: "Something went wrong answering that — try again in a moment.", flags: EPHEMERAL, allowed_mentions: QUIET } };
  }
  return { type: R_.MESSAGE, data: { content: "Unsupported interaction.", flags: EPHEMERAL } };
}

// ── autocomplete ─────────────────────────────────────────────────────────
function autocomplete(it, deps) {
  const { R } = deps;
  const focused = (it.data.options || []).find((o) => o.focused)
    || (it.data.options || []).flatMap((o) => o.options || []).find((o) => o.focused);
  const q = focused ? String(focused.value || "") : "";
  // /live: events by name, an event's roster, the server's teams.
  if (it.data.name === "live") {
    return liveAutocomplete(it, deps).then((choices) => ({ type: R_.AUTOCOMPLETE, data: { choices } }))
      .catch(() => ({ type: R_.AUTOCOMPLETE, data: { choices: [] } }));
  }
  // /decks tournament event: — the events on record, newest first.
  if (focused && focused.name === "event") {
    return DK.eventChoices(deps.db, q).then((choices) => ({ type: R_.AUTOCOMPLETE, data: { choices } }))
      .catch(() => ({ type: R_.AUTOCOMPLETE, data: { choices: [] } }));
  }
  // /decks tournament deck: — decks from every event, or from the one picked beside it.
  if (focused && focused.name === "deck") {
    const ev = (it.data.options || []).flatMap((o) => o.options || []).find((o) => o.name === "event");
    return DK.deckChoices(deps, ev && ev.value, q).then((choices) => ({ type: R_.AUTOCOMPLETE, data: { choices } }))
      .catch(() => ({ type: R_.AUTOCOMPLETE, data: { choices: [] } }));
  }
  if (focused && focused.name === "set") {
    const choices = R.suggestSets(q, 25).map((si) => ({ name: setChoiceLabel(R.sets[si]).slice(0, 100), value: R.sets[si].n.slice(0, 100) }));
    return { type: R_.AUTOCOMPLETE, data: { choices } };
  }
  // A grade typed ("elsa psa 10") rides on each card's value, or picking a
  // suggestion would answer with the raw price. A finish is in the key already.
  const g = q ? R.parse(q).A.dims.grade : null;
  const gTok = g ? "|" + g.grader + (g.grade || "") : "";
  // /decks card: — cards only (no sealed products, no grades).
  if (focused && focused.name === "card") {
    const choices = R.suggest(q, 25).filter((s) => s.kind === "card").map((s) => ({ name: s.label.slice(0, 100), value: s.value.slice(0, 100) }));
    return { type: R_.AUTOCOMPLETE, data: { choices } };
  }
  const choices = R.suggest(q, 25).map((s) => ({ name: s.label.slice(0, 100),
    value: s.kind === "card" && (s.value + gTok).length <= 100 ? s.value + gTok : s.value.slice(0, 100) }));
  return { type: R_.AUTOCOMPLETE, data: { choices } };
}

// ── commands ─────────────────────────────────────────────────────────────
function command(it, deps) {
  const d = it.data;
  const o = d.options || [];
  const priv = !!optVal(o, "private", false);
  switch (d.name) {
    // /card answers in the big layout (layout.js); /price stays an embed.
    case "card": return deferred(it, deps, priv, async () => ({ ...(await lookup(String(optVal(o, "name", "")), "card", D.DEFAULT_RANGE, deps)), _layout: "big" }));
    // No range option given: null, so range words in the name can choose one.
    case "price": return deferred(it, deps, priv, () => lookup(String(optVal(o, "name", "")), "chart", opt(o, "range") ? String(opt(o, "range").value) : null, deps));
    case "events": return deferred(it, deps, priv, () => events(o, deps));
    // /calendar is folded into /events; a client that still lists it for a
    // while after the commands are re-registered gets the same board.
    case "calendar": return deferred(it, deps, priv, () => calendar(deps));
    case "meta": return deferred(it, deps, priv, () => meta(deps));
    case "new": return deferred(it, deps, priv, () => newReply(deps));
    case "decks": {
      // The list answers the asker alone; what they pick is posted publicly.
      const sub = o[0] || {};
      const f = deckFilter(sub, deps);
      if (typeof f === "string") return instant({ content: f }, true);
      // A deck picked in the command is posted right away. The private reply is a whole one, not
      // "thinking…": the message after a private "thinking…" would come out private too.
      const deck = String(optVal(sub.options || [], "deck", ""));
      if (DK.isUuid(deck)) {
        deps.waitUntil(postDecks(it, deps, [deck]));
        return instant({ content: "Posting that deck here. It takes a few seconds.", components: f.event ? [{ type: 1, components: [
          { type: 2, style: 2, label: "More decks from this event", custom_id: DK.listId({ ...f, text: "" }, 0) }] }] : [] }, true);
      }
      return deferred(it, deps, true, () => DK.decksList(deps, f, 0));
    }
    // event/following answer the asker (or the channel, without private); follow, unfollow and
    // feed change what the bot posts here, so they answer in the channel. A refusal is known
    // before any read, so it goes to the asker alone.
    case "live": {
      const no = liveRefusal(it, deps);
      if (no) return instant(no, true);
      return deferred(it, deps, liveEphemeral(it), () => liveCommand(it, deps));
    }
    case "kaylee": return instant(kayleeStats(), priv);
    case "help": return { type: R_.MESSAGE, data: { ...E.helpMessage(deps.commandIds), flags: EPHEMERAL, allowed_mentions: QUIET } };
    // "send" posts the latest report HERE, publicly; the rest of /reports
    // answers the manager alone.
    // A refusal is known before any read, so it goes to the asker alone.
    case "reports": {
      if ((o[0] && o[0].name) !== "send") return deferred(it, deps, true, () => reports(it, deps));
      const no = reportSendRefusal(it, deps);
      return no ? instant(no, true) : deferred(it, deps, false, () => reportSend(it, deps));
    }
    // Both answer from the index alone, so at once.
    case "set": return instant(setReply(String(optVal(o, "set", "")), deps), priv);
    case "open": return instant(packReply(String(optVal(o, "set", "")), optVal(o, "box", false) ? 24 : 1, it, deps), priv);
    default: return { type: R_.MESSAGE, data: { content: "Unknown command.", flags: EPHEMERAL } };
  }
}

const instant = (payload, ephemeral) => ({ type: R_.MESSAGE, data: { ...payload, allowed_mentions: QUIET, ...(ephemeral ? { flags: EPHEMERAL } : {}) } });

// Answer "thinking…" now; build the real message after.
function deferred(it, deps, ephemeral, build) {
  deps.waitUntil((async () => {
    let payload;
    try { payload = await build(); }
    catch (e) {
      deps.log && deps.log("interaction failed", e && e.stack || e);
      payload = { content: "Something went wrong looking that up — try again in a moment.", embeds: [], components: [] };
    }
    await patchOriginal(it, deps, payload);
  })());
  return { type: R_.DEFERRED, data: ephemeral ? { flags: EPHEMERAL } : {} };
}

function deferredUpdate(it, deps, build) {
  deps.waitUntil((async () => {
    let payload;
    try { payload = await build(); }
    catch (e) {
      deps.log && deps.log("component failed", e && e.stack || e);
      return;   // leave the message as it was rather than replace it with an error
    }
    await patchOriginal(it, deps, payload, { update: true });
  })());
  return { type: R_.DEFERRED_UPDATE };
}

const webhookUrl = (it, deps) => `${deps.discordApi || DISCORD_API}/webhooks/${deps.appId || it.application_id}/${it.token}`;

async function patchOriginal(it, deps, payload, { update = false } = {}) {
  const layout = (payload && payload._layout) || "embed";
  // The price history cardPayload already read, so the chart needn't read it again.
  const history = (payload && payload._history) || null;
  // A private reply (the /live picker) can hand the channel a public message of its own.
  const announce = (payload && payload._announce) || null;
  if (payload && ("_layout" in payload || "_history" in payload || "_announce" in payload)) { payload = { ...payload }; delete payload._layout; delete payload._history; delete payload._announce; }
  const send = sender(deps);
  if (announce) {
    const r0 = await send("POST", webhookUrl(it, deps), announce);
    if (!r0.ok) {
      deps.log && deps.log("announce failed", r0.status);
      payload = announce;   // never tell the clicker it was posted when it was not
    }
  }
  const orig = webhookUrl(it, deps) + "/messages/@original";
  // `attachments: []` on every plain edit: a card reply that switches from
  // its uploaded picture to the chart would otherwise keep the old file,
  // shown loose under the embed. A payload's own list wins.
  const plainBody = { attachments: [], ...payload };
  const up = await withUploads(payload, deps, history).catch((e) => { deps.log && deps.log("upload prep failed", e && e.message); return null; });
  let r = await send("PATCH", orig, applyLayout(up ? up.body : plainBody, layout), up && up.files);
  if (r.ok) return;
  if (deps.log) deps.log("patch failed", r.status, (await r.text().catch(() => "")).slice(0, 800));
  // The upload is the new risk, so if it was refused for any reason the reply
  // goes again exactly as it was before uploads existed: the picture as a link.
  // ⚠ A refused Components V2 reply gets the same embed retry whether or not
  // it uploaded anything — without one it used to skip straight to plain
  // text, and a /card with a linked picture lost its picture for good.
  if (up || (layout !== "embed" && r.status === 400)) {
    r = await send("PATCH", orig, plainBody);
    if (r.ok) return;
    if (deps.log) deps.log("patch without upload failed", r.status);
  }
  // ⚠ A 400 is Discord refusing the SHAPE of the reply (a limit, a field it
  // won't take). Left there, the person who asked sees "thinking…" forever —
  // the worst answer the bot can give. So the same content goes again as
  // plain text, which has one limit (2000 characters) and nothing to refuse.
  // A button's update that fails leaves the old message standing; the plain
  // version then goes to the clicker alone, as a private follow-up.
  if (r.status !== 400) return;
  const plain = plainFallback(payload);
  const r2 = update
    ? await send("POST", webhookUrl(it, deps), { ...plain, flags: EPHEMERAL })
    : await send("PATCH", orig, { attachments: [], ...plain });
  if (!r2.ok && deps.log) deps.log("fallback failed", r2.status);
}

// ── pictures this Worker hosts go WITH the reply ─────────────────────────
// ⚠ Discord dropped the site tile from the FIRST edit of a "thinking…" reply
// and kept it on every later edit of the same message: the Broken Pod /card of
// 2026-09-29 was stored with no image at all, while pressing any button (an
// ordinary edit carrying the same URL) brought it back. Pictures from
// TCGplayer's and Supabase's CDNs in the same spot were fine (Rivera Family
// Photo, 9/28). So a picture that is one of our OWN files — the tile, or baked
// art — is read from the asset store and uploaded with the edit, and the embed
// points at the attachment. Discord then has the bytes before the message
// exists and never has to fetch anything.
//
// ⚠ CHARTS TOO (2026-09-29): linked, the price chart went missing the same way
// after the Price chart button, until a few more clicks brought it back. The
// chart is drawn here, by the very route Discord would have fetched
// (chartResponse, ~5 ms), and uploaded. It also stops Discord downloading
// every chart three times, each one a fresh database read and redraw.
export const OWN_FILE = /^\/(?:tile|art)\/[a-z0-9_.-]+\.(webp|png|jpe?g|gif)$/i;
const CHART_PATH = /^\/chart\/[pgr]\/[^?#]+\.png$/;
// A stored report's pictures (/reports send): the report job's public bucket.
export const REPORT_PICTURE = /^https:\/\/[a-z0-9]+\.supabase\.co\/storage\/v1\/object\/public\/discord-reports\/[A-Za-z0-9/_.-]+\.png$/;
const MIME = { webp: "image/webp", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif" };
const ourPath = (url, origin) => (url && origin && String(url).startsWith(origin + "/") ? String(url).slice(origin.length) : null);
export function ownFilePath(url, origin) {
  const p = ourPath(url, origin);
  if (!p) return null;
  const path = p.split(/[?#]/)[0];
  return OWN_FILE.test(path) && !path.includes("..") ? path : null;
}
// The chart's full URL (its query carries the date and any eBay overlay), or null.
export function ownChartUrl(url, origin) {
  const p = ourPath(url, origin);
  return p && CHART_PATH.test(p.split(/[?#]/)[0]) ? new URL(String(url)) : null;
}

// {body, files} for a multipart edit, or null when there is nothing to upload.
// Anything that can't be produced here (a file the asset store lacks, a chart
// whose database read fails) keeps its link, which is how it worked before.
export async function withUploads(payload, deps, history = null) {
  if (!deps.origin || !payload || !Array.isArray(payload.embeds)) return null;
  const refs = [];
  payload.embeds.forEach((e, ei) => {
    for (const slot of ["image", "thumbnail"]) {
      const url = e && e[slot] && e[slot].url;
      if (refs.length >= 10) break;
      const path = deps.assets ? ownFilePath(url, deps.origin) : null;
      if (path) { refs.push({ ei, slot, path }); continue; }
      const chart = deps.db ? ownChartUrl(url, deps.origin) : null;
      if (chart) { refs.push({ ei, slot, chart }); continue; }
      if (deps.fetch && REPORT_PICTURE.test(String(url || ""))) refs.push({ ei, slot, remote: String(url) });
    }
  });
  if (!refs.length) return null;
  const got = await Promise.all(refs.map(async (ref) => {
    if (ref.chart) {
      const r = await chartResponse(ref.chart, deps.db, { history }).catch((e) => { deps.log && deps.log("chart upload failed", e && e.message); return null; });
      if (!r || !r.ok) return null;
      return { ...ref, data: await r.arrayBuffer(), type: "image/png", ext: "png" };
    }
    if (ref.remote) {
      const r = await deps.fetch(ref.remote).catch(() => null);
      if (!r || !r.ok) return null;
      return { ...ref, data: await r.arrayBuffer(), type: "image/png", ext: "png" };
    }
    const r = await deps.assets.fetch(new Request(deps.origin + ref.path)).catch(() => null);
    if (!r || !r.ok) return null;
    const ext = ref.path.split(".").pop().toLowerCase();
    return { ...ref, data: await r.arrayBuffer(), type: MIME[ext] || "application/octet-stream", ext };
  }));
  const files = [];
  const embeds = payload.embeds.map((e) => ({ ...e }));
  for (const g of got) {
    if (!g) continue;
    const name = `packs-ink-${files.length}.${g.ext}`;
    files.push({ name, type: g.type, data: g.data });
    embeds[g.ei][g.slot] = { url: "attachment://" + name };
  }
  if (!files.length) return null;
  return { body: { ...payload, embeds, attachments: files.map((f, i) => ({ id: i, filename: f.name })) }, files };
}

// A reply reduced to text: every embed's title, lines and fields, no
// components. Markdown links survive (message content takes them too).
export function plainFallback(payload) {
  const out = [];
  if (payload && payload.content) out.push(String(payload.content));
  for (const e of (payload && payload.embeds) || []) {
    if (e.title) out.push("**" + e.title + "**" + (e.url && /^https:\/\//.test(e.url) ? ` — <${e.url}>` : ""));
    if (e.description) out.push(e.description);
    for (const f of e.fields || []) out.push(`**${f.name}** ${String(f.value).replace(/\n/g, " · ")}`);
    if (e.footer && e.footer.text) out.push("-# " + e.footer.text);
  }
  let text = out.join("\n").trim() || "Here's what I found, but Discord wouldn't show it — try again in a moment.";
  if (text.length > 2000) text = text.slice(0, 1990).replace(/\n[^\n]*$/, "") + "\n…";
  return { content: text, embeds: [], components: [] };
}

// ── /card and /price ─────────────────────────────────────────────────────
export async function lookup(query, view, range, deps) {
  // A blank name used to answer with random "Did you mean" cards.
  if (!String(query || "").trim()) return { content: "Type a card name — e.g. `mowgli`, `elsa enchanted`, `azurite box`.", embeds: [], components: [] };
  const res = deps.R.resolve(query);
  if (res.kind === "none") return E.notFoundMessage(deps.R, res, query, deps.commandIds);
  // Range words ("last year", "1 month") when no range was asked for. 6M has
  // no button, so it shows 1Y, the window that covers it.
  if (range == null && res.dims && res.dims.range) range = res.dims.range === "6m" ? "1y" : res.dims.range;
  if (!D.RANGES[range]) range = D.DEFAULT_RANGE;
  return res.kind === "sealed"
    ? sealedPayload(res, { view, range }, deps)
    : cardPayload(res, { view, range, query }, deps);
}

export async function cardPayload(res, { view, range, query }, deps) {
  const { R, db } = deps;
  const c = res.card, p = res.printing, f = p.f[res.fi] || p.f[0];
  const pid = f && f[1];
  const printingStr = (f && f[2]) || D.FIN_PRINTING[f && f[0]] || "Normal";
  const gt = D.gradedTarget(p, f && f[0]);
  const wantGrade = res.dims && res.dims.grade ? res.dims.grade : null;
  const settle = (pr) => pr.then((v) => v, (e) => { deps.log && deps.log("fetch failed", e && e.message); return null; });
  let history = null;
  const [price, gradedAll, rawRows] = await Promise.all([
    pid && !(f && f[6]) ? settle(D.priceHistory(db, pid, printingStr).then((rows) => {
      history = { pid: Number(pid), printing: printingStr, days: D.HISTORY_DAYS, rows };
      return D.priceSummary(rows, deps.index.priceDate);
    })) : null,
    (c.gs > 0 || p.g > 0 || wantGrade) ? settle(D.gradedRollup(db, gt.cardId)) : null,
    p.raw ? settle(D.rawRollup(db, gt.cardId)) : null,
  ]);
  const rawSingle = (rawRows || []).some((r) => !r.printing);
  const catalog = D.catalogBucketsFor(c, gt.cardId);
  const forPrinting = D.gradedRowsFor(gradedAll || [], gt, catalog);
  let graded = D.topGradedTiers(forPrinting, 6);
  let grade = null;
  if (wantGrade) {
    const g = wantGrade.grader;
    const ofGrader = forPrinting.filter((r) => r.grader === g);
    // No grade named (or one that doesn't exist): the grader's best-selling tier.
    const hit = wantGrade.grade != null
      ? ofGrader.find((r) => String(r.grade) === String(wantGrade.grade))
      : ofGrader.slice().sort((a, b) => (b.sale_count || 0) - (a.sale_count || 0) || Number(b.grade) - Number(a.grade))[0];
    const notes = [];
    if (wantGrade.bad) notes.push(`There's no ${g} ${wantGrade.bad} — ${g} grades top out at 10.`);
    if (hit) {
      grade = { grader: hit.grader, grade: String(hit.grade) };
      graded = [hit, ...graded.filter((r) => r !== hit)].slice(0, 6);
    } else {
      notes.push(`No ${g}${wantGrade.grade != null ? " " + wantGrade.grade : ""} sales on record for this printing.`);
    }
    res.notes = [...(res.notes || []), ...notes];
  }
  const msg = E.cardMessage({
    R, res, price, graded, view: grade && view === "chart" ? "graded" : view, range, query,
    raw: D.rawRowFor(rawRows || [], printingStr),
    rawTarget: { cardId: gt.cardId, bucket: rawSingle ? "" : gt.bucket },
    grade, gradedTarget: { cardId: gt.cardId, bucket: D.gradedChartBucket(gradedAll || [], gt, catalog, grade) },
    origin: deps.origin, inkColors: deps.index.inkColors, playSet: deps.index.playSet,
    priceDate: deps.index.priceDate,
  });
  return history ? { ...msg, _history: history } : msg;
}

async function sealedPayload(res, { view, range }, deps) {
  const price = await D.sealedHistory(deps.db, res.item.pid, "Normal").then((rows) => D.priceSummary(rows, deps.index.priceDate), () => null);
  return E.sealedMessage({ R: deps.R, res, price, view, range, origin: deps.origin, today: deps.today });
}

// No command opens a form any more (/deck and /trade are gone); a form left
// open from before answers plainly instead of doing nothing.
// /live setup and the buttons under the live posts: livepanel.js says how each one is answered.
function livePanel(it, deps) {
  const a = panelAction(it, deps);
  if (a.modal) return { type: R_.MODAL, data: a.modal };
  if (a.refuse) return instant(a.refuse, true);
  return a.fresh ? deferred(it, deps, true, a.fresh) : deferredUpdate(it, deps, a.update);
}

function modalSubmit(it, deps) {
  if (parsePanelId(it.data && it.data.custom_id)) return livePanel(it, deps);
  return { type: R_.MESSAGE, data: { content: "That form has expired.", flags: EPHEMERAL } };
}

// ── buttons + menus ──────────────────────────────────────────────────────
function component(it, deps) {
  const id = it.data.custom_id;
  // /help's "Try it" buttons: the real reply, shown only to whoever asked.
  const tryWhat = E.parseHelpTryId(id);
  if (tryWhat) return helpTry(tryWhat, it, deps);
  // "Open another pack" / "Open a box": a NEW message each time, so every
  // opening stands — private when the one it came from was.
  if (isKayleeId(id)) return instant(kayleePack(deps.R, deps.index, deps.origin, ((it.member && it.member.user) || it.user || {}).global_name || ((it.member && it.member.user) || it.user || {}).username), it.message && (Number(it.message.flags) & EPHEMERAL));
  const pk2 = parsePackId(id);
  if (pk2) {
    const eph = it.message && (Number(it.message.flags) & EPHEMERAL);
    const set = deps.R.sets[pk2.si];
    if (!set) return { type: R_.MESSAGE, data: { content: "That set is gone from the catalog.", flags: EPHEMERAL } };
    return instant(packReply(set.n, pk2.n, it, deps), eph);
  }
  // "Set at a glance" from a sealed reply: the /set overview, as a new message.
  const st = E.parseSetId(id);
  if (st) {
    const eph = it.message && (Number(it.message.flags) & EPHEMERAL);
    if (!deps.R.sets[st.si]) return { type: R_.MESSAGE, data: { content: "That set is gone from the catalog.", flags: EPHEMERAL } };
    return instant(setReplyAt(st.si, deps), eph);
  }
  // /live follow players: / team save: — the players ticked in the menu. It edits the private menu
  // message into the answer; the menu is refused here before any read if the asker can't act.
  if (parsePanelId(id)) return livePanel(it, deps);
  if (parseLiveId(id)) return deferredUpdate(it, deps, () => liveComponent(it, deps));
  // /decks: a page of the list, or the decks picked from it.
  const dl = DK.parseListId(id);
  if (dl) return deferredUpdate(it, deps, () => DK.decksList(deps, dl, dl.page));
  const di = DK.parseInkMenu(id, it.data.values);
  if (di) return deferredUpdate(it, deps, () => DK.decksList(deps, di, 0));
  const dp = DK.parsePickId(id);
  if (dp) {
    const ids = (it.data.values || []).filter(DK.isUuid).slice(0, DK.MAX_PICK);
    if (!ids.length) return { type: R_.DEFERRED_UPDATE };
    deps.waitUntil(postDecks(it, deps, ids));
    return { type: R_.DEFERRED_UPDATE };
  }
  const cal = E.parseCalendarId(id);
  if (cal) {
    if (id.startsWith("cl|r|")) {
      const r = (it.data.values || [])[0];
      if (!(r === "all" || CALENDAR_REGIONS.some((x) => x.key === r))) return { type: R_.DEFERRED_UPDATE };
      cal.region = r;
    }
    return deferredUpdate(it, deps, () => calendar(deps, cal.kind, cal.region, cal.page));
  }
  const ev = E.parseEventsId(id);
  if (ev) {
    const place = { lat: ev.lat, lng: ev.lng, city: ev.label };
    return deferredUpdate(it, deps, () => eventsBoard({ place, radius: ev.radius, kind: ev.kind, query: ev.label, page: ev.page }, deps));
  }
  // A card reply keeps the layout it was sent in (layout.js).
  const keep = async (p) => ({ ...(await p), _layout: layoutOfMessage(it.message) });
  // A key on an old message whose card has left the index: tell the clicker,
  // and leave the message as it is for everyone else.
  const gone = (key) => !deps.R.resolve(key).exact;
  const goneReply = { type: R_.MESSAGE, data: { content: "That card is no longer listed on packs.ink.", flags: EPHEMERAL } };
  const rg = E.parseRangeId(id);
  if (rg) {
    if (gone(rg.key)) return goneReply;
    return deferredUpdate(it, deps, () => keep(byKey(rg.key, rg.view, rg.range, deps, rg.grade)));
  }
  const pk = E.parsePickId(id);
  if (pk) {
    const key = (it.data.values || [])[0];
    if (!key) return { type: R_.DEFERRED_UPDATE };
    if (gone(key)) return goneReply;
    return deferredUpdate(it, deps, () => keep(byKey(key, pk.view === "graded" ? "chart" : pk.view, pk.range, deps)));
  }
  // "Look at a card" from a set, /new or /meta list: a NEW reply that
  // only the person who asked sees, so the list stays put for everyone else.
  const op = E.parseOpenId(id);
  if (op) {
    const key = (it.data.values || [])[0];
    if (!key) return { type: R_.DEFERRED_UPDATE };
    return deferred(it, deps, true, async () => ({ ...(await byKey(key, op.view, D.DEFAULT_RANGE, deps)), _layout: op.view === "card" ? "big" : "embed" }));
  }
  return { type: R_.MESSAGE, data: { content: "That button has expired.", flags: EPHEMERAL } };
}

async function byKey(key, view, range, deps, grade) {
  const res = deps.R.resolve(key);
  if (res.kind === "none") return E.notFoundMessage(deps.R, res, key);
  if (res.kind === "sealed") return sealedPayload(res, { view: view === "graded" ? "chart" : view, range }, deps);
  // A graded reply's buttons carry the grade in their custom_id; put it back
  // where cardPayload looks for a grade the user asked for.
  if (grade) res.dims = { ...(res.dims || {}), grade };
  return cardPayload(res, { view: view === "graded" ? "chart" : view, range }, deps);
}

// ── /decks ───────────────────────────────────────────────────────────────
// The subcommand's options -> the list's filter, or a sentence saying why not.
function deckFilter(sub, deps) {
  const so = sub.options || [];
  // Words typed in the deck box without picking a suggestion filter the list instead.
  const deck = String(optVal(so, "deck", "")), typed = deck === DK.ALL_DECKS || DK.isUuid(deck) ? "" : deck;
  const f = { sub: sub.name === "public" ? "p" : "t", event: null, card: null, ...DK.parseSearch(optVal(so, "search", "") || typed) };
  const ev = String(optVal(so, "event", "")).trim();
  if (ev) {
    if (!DK.isUuid(ev)) return "Pick the event from the list that appears as you type.";
    f.event = ev;
  }
  const card = DK.cardFilterFrom(deps.R, optVal(so, "card", ""));
  if (card === undefined) return `Couldn't find the card “${E.escMd(String(optVal(so, "card", "")).slice(0, 60))}”. Pick it from the list as you type.`;
  f.card = card;
  return f;
}

// Each picked deck goes out as its own public message, drawn and posted by the
// deck-poster Supabase function (posterjob.js): the Worker's free plan has no
// CPU for a poster. One deck a request, one after another, so they post in
// the order picked and no function worker draws two at once.
//
// Retried once, and only when Supabase answers that the worker ran out of
// room (546) or was unavailable (503): almost always before anything was
// posted (a function worker's 2 s is shared by the requests it serves, so a
// busy one can rarely be stopped after posting — a rare duplicate). Never after our
// own timeout — the poster may already be posted, and a duplicate would also
// spend one of the five follow-ups a user-installed app gets, crowding out
// the note below. The whole run stops at POSTER_BUDGET_MS, inside the 30 s
// waitUntil allows; what didn't make it is told to the picker alone.
export const POSTER_BUDGET_MS = 25000;
const POSTER_TRY_MS = 15000;
async function postDecks(it, deps, ids) {
  const send = sender(deps);
  const url = webhookUrl(it, deps);
  const who = String(((it.member && it.member.user) || it.user || {}).id || "");
  const sleep = deps.sleep || ((ms) => new Promise((res) => setTimeout(res, ms)));
  const now = deps.now || (() => Date.now());
  const end = now() + POSTER_BUDGET_MS;
  const skipped = [];
  let posted = 0;
  if (!deps.poster || !deps.poster.url || !deps.poster.secret) {
    await send("POST", url, { content: "Deck posters aren't switched on yet — try again later.", flags: EPHEMERAL });
    return;
  }
  const ask = async (id) => {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), Math.max(1000, Math.min(POSTER_TRY_MS, end - now())));
    try {
      return await deps.fetch(deps.poster.url, {
        method: "POST", signal: ctl.signal,
        headers: { "Content-Type": "application/json", apikey: deps.poster.key, Authorization: "Bearer " + deps.poster.key, "x-poster-secret": deps.poster.secret },
        body: JSON.stringify({ deck_id: id, token: it.token, user_id: who }),
      });
    } catch (e) {
      return { ok: false, status: 0, aborted: ctl.signal.aborted, text: async () => String(e && e.message) };
    } finally { clearTimeout(t); }
  };
  for (const id of ids) {
    if (now() > end - 2000) { skipped.push("one deck (ran out of time)"); continue; }
    let r = await ask(id);
    if ((r.status === 546 || r.status === 503) && now() < end - 3000) {
      deps.log && deps.log("poster retry after", r.status);
      await sleep(700);
      r = await ask(id);
    }
    if (r.ok) {
      const j = await r.json().catch(() => ({}));
      if (j && j.posted) posted++;
      else skipped.push(String((j && j.skipped) || "one deck"));
    } else {
      deps.log && deps.log("poster failed", r.status, (await r.text().catch(() => "")).slice(0, 300));
      skipped.push(r.aborted ? "one deck (it took too long — it may still appear)" : "one deck (something went wrong drawing it)");
    }
  }
  if (skipped.length) {
    await send("POST", url, { content: `${posted ? "Posted " + posted + ". " : ""}Couldn't post ${skipped.map((s) => E.escMd(s)).join(", ")}.`, flags: EPHEMERAL });
  }
}

// ── /events ──────────────────────────────────────────────────────────────
// One command, two boards. DLCs, CCQs and releases are the calendar, by
// region; Set Championships, prereleases and weekly play are store events,
// by place. "Everything" is the calendar with no place and the store board
// with one. A place given for the calendar picks its region.
const CAL_KINDS = ["release", "dlc", "ccq", "comp"];
async function events(o, deps) {
  const near = String(optVal(o, "near", "")).trim();
  const radius = Math.min(250, Math.max(5, Number(optVal(o, "radius", 50)) || 50));
  const asked = String(optVal(o, "kind", "all"));
  const r = String(optVal(o, "region", "all"));
  let region = CALENDAR_REGIONS.some((x) => x.key === r) ? r : "all";
  if (CAL_KINDS.includes(asked) || (asked === "all" && !near)) {
    if (near && region === "all") {
      const at = await D.resolvePlace(deps.db, near).catch(() => null);
      if (at && at.country) region = calRegionOf(at.country);
    }
    return calendar(deps, asked, region);
  }
  const kind = D.EVENT_KINDS.includes(asked) || asked === "lq" ? asked : "all";
  if (!near) return { content: "Set Championships, prereleases and weekly play are found by place — add `near:` with a postal code or town.", embeds: [], components: [] };
  // A lookup that failed twice is not "no such place".
  const place = await D.resolvePlace(deps.db, near).catch((e) => { deps.log && deps.log("place lookup failed", e && e.message); return "failed"; });
  if (place === "failed") return { content: `Couldn't look up “${E.escMd(near.slice(0, 60))}” just now — try again in a moment.`, embeds: [], components: [] };
  if (!place) return { content: `Couldn't place “${E.escMd(near.slice(0, 60))}”. Try a postal code, or a town name.`, embeds: [], components: [] };
  return eventsBoard({ place, radius, kind, query: near }, deps);
}
async function eventsBoard({ place, radius, kind, query, page = 0 }, deps) {
  const byKind = await D.nearbyByKind(deps.db, place, { radius, kind });
  return E.eventsMessage({ place, byKind, radius, kind, query, page });
}

// ── /new ─────────────────────────────────────────────────────────────────
// The reel from the index plus whatever reached the catalog since it was
// built. If that read fails the reply comes from the index alone — a day
// behind at worst, never nothing.
async function newReply(deps) {
  const now = Date.now();
  const fresh = await freshRevealRows(deps.db, deps.R, deps.index, now)
    .catch((e) => { deps.log && deps.log("new: fresh reveals failed", e && e.message); return []; });
  return newCardsMessage(deps.R, deps.index, newCards(deps.R, deps.index, now, fresh), { origin: deps.origin, now });
}

// ── /meta ────────────────────────────────────────────────────────────────
async function meta(deps) {
  const m = await D.fetchMeta(deps.db, deps.index.sets, { log: deps.log });
  return E.metaMessage({ R: deps.R, index: deps.index, meta: m });
}

// ── the calendar (/events with no place) ─────────────────────────────────
async function calendar(deps, kind = "all", region = "all", page = 0) {
  const all = await D.calendarEvents(deps.db);
  const everywhere = region === "all" ? null : D.upcomingFiltered(all, { kind, region: "all", n: 0 }).length;
  return E.calendarMessage({ events: D.upcomingFiltered(all, { kind, region, n: 0 }), kind, region, regions: CALENDAR_REGIONS, page, everywhere });
}

// ── /reports (server managers) ───────────────────────────────────────────
// The reports are scripts/discord_reports.py's: the daily lists only price
// moves that held (two of the last three days, Market agreeing) and new
// cards, and posts NOTHING on a day with neither (2026-11-25).
// The Worker only records WHERE to post it; scripts/discord_reports.py posts.
const CADENCE = {
  daily: "once the day's prices are in (about 4:20 PM US Central) on any day with a price move that held or new cards — quiet days post nothing",
  weekly: "every Monday morning at 9 AM US Central",
};
async function reports(it, deps) {
  if (!it.guild_id) return { content: "Reports post into a server channel — run this in a server.", embeds: [], components: [] };
  const perms = BigInt(it.member && it.member.permissions ? it.member.permissions : "0");
  if (!(perms & MANAGE_GUILD)) return { content: "Only people who can manage this server can set up reports.", embeds: [], components: [] };
  if (!deps.db.hasService) return { content: "Reports aren't switched on for this bot yet.", embeds: [], components: [] };
  const sub = (it.data.options || [])[0] || {};
  const channel = String(optVal(sub.options, "channel", it.channel_id));
  const table = "discord_report_subscriptions";
  if (sub.name === "status") {
    const rows = await deps.db.getService(table, { select: "channel_id,cadence,last_posted_on,last_error", guild_id: "eq." + it.guild_id, order: "channel_id.asc,cadence.asc" });
    return { content: rows.length
      ? rows.map((r) => `<#${r.channel_id}> — ${r.cadence}` +
          (r.last_posted_on ? `, last posted ${E.shortDate(r.last_posted_on)}` : ", nothing posted yet") +
          (r.last_error ? ` — ⚠ ${String(r.last_error).slice(0, 120)}` : "")).join("\n")
      : "No reports set up in this server.", embeds: [], components: [] };
  }
  if (sub.name === "off") {
    const gone = await deps.db.del(table, { guild_id: "eq." + it.guild_id, channel_id: "eq." + channel });
    return { content: gone && gone.length ? `Stopped the reports in <#${channel}>.` : `There were no reports in <#${channel}>.`, embeds: [], components: [] };
  }
  if (!CADENCE[sub.name]) return { content: "Pick daily, weekly, off or status.", embeds: [], components: [] };
  await deps.db.upsert(table, [{
    guild_id: String(it.guild_id), channel_id: channel, cadence: sub.name,
    created_by: String((it.member && it.member.user && it.member.user.id) || ""),
    updated_at: new Date().toISOString(), last_error: null,
  }], "guild_id,channel_id,cadence");
  return { content: `Done — a ${sub.name} movers report will post in <#${channel}> ${CADENCE[sub.name]}. ` +
    "The bot needs to be in this server with permission to send messages and embed links in that channel.", embeds: [], components: [] };
}

// /reports send: the newest report of that kind, posted here now. The
// report job keeps one of each (migration 175) with its pictures in a public
// bucket, so this is one small read; the pictures go up with the reply like
// every other picture (withUploads). The reply is the post — anyone in the
// channel sees it, which is the point.
export const REPORT_LATEST = "discord_report_latest";
const tableMissing = (e) => e && (e.status === 404 || e.code === "PGRST205" || e.code === "42P01");
export function reportSendRefusal(it, deps) {
  if (!it.guild_id) return { content: "Reports post into a server channel — run this in a server.", embeds: [], components: [] };
  const perms = BigInt(it.member && it.member.permissions ? it.member.permissions : "0");
  if (!(perms & MANAGE_GUILD)) return { content: "Only people who can manage this server can post a report.", embeds: [], components: [] };
  if (!deps.db.hasService) return { content: "Reports aren't switched on for this bot yet.", embeds: [], components: [] };
  return null;
}
async function reportSend(it, deps) {
  const sub = (it.data.options || [])[0] || {};
  const cadence = optVal(sub.options, "report", "daily") === "weekly" ? "weekly" : "daily";
  let rows;
  try {
    rows = await deps.db.getService(REPORT_LATEST, { select: "cadence,price_date,embeds", cadence: "eq." + cadence, limit: 1 });
  } catch (e) {
    if (tableMissing(e)) return { content: "Sending a report on request isn't switched on for this bot yet.", embeds: [], components: [] };
    throw e;
  }
  const row = rows && rows[0];
  if (!row || !Array.isArray(row.embeds) || !row.embeds.length) {
    return { content: cadence === "weekly"
      ? "There's no weekly report yet — one goes out each Monday at 9 AM US Central."
      : "There's no daily report yet — one is built each day once the day's prices are in (about 4:20 PM US Central).", embeds: [], components: [] };
  }
  return { embeds: row.embeds, components: [] };
}

// ── /set and /open ───────────────────────────────────────────────────────
const setChoiceLabel = (s) => [s.n, s.main ? `Set ${s.main}` : null, s.rel && s.rel.lgs ? E.shortDate(s.rel.lgs) : null].filter(Boolean).join(" · ");
// No name: the newest booster set — for /open the newest one that is OUT, since
// a pack from a set with no prices yet is worth "$0.00" and says nothing.
// Returns {si} for an indexed set, {up} for one the site has dated but the
// catalog holds no cards of yet (Into the Inkdark), or {si: -1, num}.
function pickSet(R, index, name, { released = false } = {}) {
  if (name) return findSet(R, name);
  const today = new Date().toISOString().slice(0, 10);
  const mains = R.sets.map((s, i) => i).filter((i) => R.sets[i].main).sort((a, b) => R.sets[b].main - R.sets[a].main);
  return { si: (released ? mains.find((i) => !(R.sets[i].rel && R.sets[i].rel.lgs > today)) : mains[0]) ?? -1 };
}
function findSet(R, name) {
  const hit = R.resolveSetScored(name);
  const num = setNumber(name);
  const ups = D.upcomingSets(R);
  let up = null, upScore = 0;
  if (num != null) up = hit.si < 0 ? ups.find((u) => u.num === num) || null : null;
  else for (const u of ups) { const s = setScore(setQuery(name), norm(u.n)); if (s > upScore) { upScore = s; up = u; } }
  if (up && (num != null || upScore > hit.score)) return { up };
  return { si: hit.si, num };
}
const noSet = (name, num) => ({ content: num != null
  ? `There's no set ${num} on packs.ink. Try a name or a number — \`hyperia city\`, \`azurite\`, \`set 5\`.`
  : `No set called “${E.escMd(String(name).slice(0, 60))}”. Try a name or a number — \`hyperia city\`, \`azurite\`, \`set 5\`.`, embeds: [], components: [] });
const notOutYet = (s, more = "") => ({ content: E.notOutYetText(s) + more, embeds: [], components: [] });

export function setReply(name, deps) {
  const f = pickSet(deps.R, deps.index, name);
  if (f.up) return notOutYet(f.up, " No cards of it are on packs.ink yet — `/events` has what's coming.");
  if (f.si < 0) return noSet(name, f.num);
  return setReplyAt(f.si, deps);
}
export function setReplyAt(si, deps) {
  return setMessage(setOverview(deps.R, deps.index, si), { origin: deps.origin });
}

export function packReply(name, n, it, deps) {
  const f = pickSet(deps.R, deps.index, name, { released: true });
  if (f.up) return notOutYet(f.up, " Nothing to open until then.");
  const si = f.si;
  if (si < 0) return noSet(name, f.num);
  const set = deps.R.sets[si];
  if (!set.main) return { content: `${set.n} isn't sold in booster packs — try a main set, like \`${deps.index.newestMain}\`.`, embeds: [], components: [] };
  // A named set still being revealed: pre-sale prices, and an empty pool.
  if (set.rel && set.rel.lgs && set.rel.lgs > new Date().toISOString().slice(0, 10)) {
    return notOutYet({ n: set.n, num: set.main, lgs: set.rel.lgs }, ` \`/set ${set.n}\` shows what's been revealed so far.`);
  }
  const u = (it && ((it.member && it.member.user) || it.user)) || {};
  const who = E.escMd(String(u.global_name || u.username || "").slice(0, 32));
  return packMessage(deps.R, deps.index, si, openPacks(deps.R, si, n), { origin: deps.origin, who });
}

// ── /help's examples ─────────────────────────────────────────────────────
function helpTry(what, it, deps) {
  const note = (text, m) => ({ ...m, content: text });
  if (what === "card") return deferred(it, deps, true, async () => ({ ...note("Example: `/card mowgli`", await lookup("mowgli", "card", D.DEFAULT_RANGE, deps)), _layout: "big" }));
  if (what === "open") return instant(note("Example: `/open` — add `box: True` for a whole box", packReply("", 1, it, deps)), true);
  return instant(note("Example: `/set`", setReply("", deps)), true);
}
