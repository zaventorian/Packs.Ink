// test_discord_bot.mjs — guard for the Discord bot (discord/).
//
//   node scripts/test_discord_bot.mjs
//
// Offline and dependency-free, like every guard: it runs the bot's real
// modules against discord/test/fixture-index.json (a slice of the real card
// index) with a fake database and a fake Discord. What it pins, and why each
// failure would otherwise be silent:
//
//   1. The site code copied into discord/src/site.generated.js still matches
//      Index.html statement for statement — a stale copy would quietly price
//      or label a card differently from the site. And the site's deck poster
//      layout is the one discord/src/deckimage.js redraws (a fingerprint).
//   2. The resolver's plain-English contract: no subtitle -> the version that
//      is played; misspellings; rarity/finish/grade words; sealed; nothing
//      matching says so instead of guessing.
//   3. Every id Discord hands back fits Discord's 100-char limits and round-
//      trips to the same card.
//   4. The PNG encoder's output decodes to the exact pixels it was given.
//   5. Replies stay inside Discord's embed and component limits — a reply
//      that breaks one is REJECTED by Discord, and the user just sees
//      "thinking…" forever.
//   6. Signature verification refuses what it must refuse.
//   7. The stale-mover guard drops a row whose "today" is not today.
//   8. Every picture is one Discord shows (no AVIF, no data: URI, no relative
//      path — the last two get the whole reply rejected), and every TCGplayer
//      link is the affiliate link, with the disclosure beside it.
//   9. A picture the Worker makes itself (the tile, baked art, a chart) is
//      UPLOADED with the reply — Discord dropped it from the first edit of
//      a deferred reply when it was only linked — and a refused upload falls
//      back to the link.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import { webcrypto } from "node:crypto";

const ROOT = new URL("../", import.meta.url);
const mod = (p) => import(new URL(p, ROOT).href);
let fails = 0, passes = 0;
const ok = (cond, msg) => { if (cond) passes++; else { fails++; console.log("FAIL " + msg); } };
const eq = (a, b, msg) => ok(a === b, `${msg} — expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);

// ── 1. copied site code is still the site's code ─────────────────────────
{
  // Line endings are folded first: a Windows checkout has CRLF in both files,
  // CI has LF in both, and neither is a difference in the code.
  const lf = (s) => s.replace(/\r\n/g, "\n");
  const html = lf(readFileSync(new URL("Index.html", ROOT), "utf8"));
  const gen = lf(readFileSync(new URL("discord/src/site.generated.js", ROOT), "utf8"));
  const chunks = gen.split("// ---- site ----\n").slice(1).map((c) => c.replace(/\n+export \{[\s\S]*$/, "").trimEnd());
  ok(chunks.length >= 40, `site.generated.js holds the copied statements (${chunks.length})`);
  const stale = chunks.filter((c) => !html.includes(c));
  ok(!stale.length, `site.generated.js matches Index.html — ${stale.length} stale statement(s), first: ` +
    JSON.stringify((stale[0] || "").slice(0, 120)) + "\n     re-run: node discord/tools/extract_site.mjs");
}

// ── 1b. the deck poster's layout is the one the bot draws ────────────────
// /decks draws the site's deck poster without a browser (discord/src/
// deckimage.js). Its maths is copied (above); its LAYOUT — sizes, colours,
// spacing — is redrawn by hand, so a change to the site's poster markup
// (between the DECK-POSTER-LAYOUT markers in Index.html) fails here until the
// bot's drawing is updated to match and its fingerprint refreshed (Zaven,
// 2026-12-06: "if we ever change one we change both"). Comment-only lines are
// left out, so rewording a comment is not a layout change.
{
  const { createHash } = await import("node:crypto");
  const html = readFileSync(new URL("Index.html", ROOT), "utf8").replace(/\r\n/g, "\n");
  const regions = [...html.matchAll(/\/\/ ── DECK-POSTER-LAYOUT begin[^\n]*\n([\s\S]*?)\n[ \t]*\/\/ ── DECK-POSTER-LAYOUT end/g)].map((m) => m[1]);
  ok(regions.length === 2, `Index.html holds both DECK-POSTER-LAYOUT regions (${regions.length})`);
  const code = regions.join("\n").split("\n").map((l) => l.trimEnd()).filter((l) => l && !/^\s*\/\//.test(l)).join("\n");
  const fp = createHash("sha256").update(code).digest("hex").slice(0, 16);
  const { POSTER_LAYOUT_FINGERPRINT } = await mod("discord/src/deckimage.js");
  ok(fp === POSTER_LAYOUT_FINGERPRINT, `the site's deck poster layout changed (fingerprint ${fp}, the bot draws ${POSTER_LAYOUT_FINGERPRINT}).\n` +
    "     Update discord/src/deckimage.js to draw the same thing, check a side-by-side of both exports, then set\n" +
    `     POSTER_LAYOUT_FINGERPRINT = "${fp}" in discord/src/deckimage.js.`);
}

const { createResolver } = await mod("discord/src/resolver.js");
const index = JSON.parse(readFileSync(new URL("discord/test/fixture-index.json", ROOT), "utf8"));
// A fixture built before the play line went per-set (2026-10-04) carries no
// current-set counts: give it some, from its own recency-weighted ones.
if (!index.playSet) {
  index.playSet = { n: "Attack of the Vine!", since: "2026-07-17", decks: 200 };
  for (const c of index.cards) if (c.pl > 0) c.ps = Math.max(1, Math.round(c.pl * 4));
}
const R = createResolver(index);

// ── 2. the resolver ──────────────────────────────────────────────────────
const card = (q) => { const r = R.resolve(q); return r.kind === "card" ? r : null; };
const nameOf = (q) => { const r = R.resolve(q); return r.kind === "card" ? r.card.n : r.kind === "sealed" ? "[sealed] " + r.item.n : null; };
{
  const mowgli = index.cards.find((c) => c.c === "Mowgli");
  ok(!!mowgli, "fixture carries a Mowgli");
  if (mowgli) {
    // "mowgli" with no subtitle: the most-played Mowgli, every spelling.
    const played = index.cards.filter((c) => c.c === "Mowgli").sort((a, b) => (b.pl || 0) - (a.pl || 0))[0].n;
    for (const q of ["mowgli", "Mowgli", "mogli", "mowgi", "moglie", "how much is mowgli", "what's mowgli worth"]) {
      eq(nameOf(q), played, `"${q}"`);
    }
  }
  const ench = card("enchanted elsa");
  ok(ench && ench.printing.r === "Enchanted", `"enchanted elsa" is an Enchanted (${ench && ench.printing.r})`);
  const ench2 = card("elsa enchanted");
  ok(ench2 && ench2.printing.r === "Enchanted", `"elsa enchanted" is an Enchanted`);
  ok(card("elsa psa 10") && card("elsa psa 10").dims.grade && card("elsa psa 10").dims.grade.grader === "PSA",
    `"elsa psa 10" carries the grade`);
  const foil = card("elsa spirit of winter foil");
  ok(foil && foil.printing.f[foil.fi][0] !== "N", `"… foil" lands on a foil finish`);
  eq(nameOf("te ka"), "Te Kā - Heartless", `"te ka" folds the macron`);
  eq(nameOf("peter pan text error"), "Peter Pan - Pirate's Bane", `"peter pan text error"`);
  const te = card("peter pan text error");
  ok(te && /variant/.test(te.printing.id), `"peter pan text error" picks the Text Error printing (${te && te.printing.id})`);
  ok(/^\[sealed\] Azurite Sea Booster Box$/.test(nameOf("azurite sea box") || ""), `"azurite sea box" is the sealed box (${nameOf("azurite sea box")})`);
  ok(/^\[sealed\]/.test(nameOf("stitch gift set") || ""), `"stitch gift set" is sealed`);
  eq(R.resolve("asdfgh").kind, "none", `gibberish is "none", not a guess`);
  eq(R.resolve("the").kind, "none", `a lone stop word is "none"`);
  eq(R.resolve("enchanted").kind, "none", `a lone rarity word is "none"`);
  ok(R.resolve("enchanted").dimsOnly, `…and says it only narrowed things down`);

  // findInText: a sentence mentioning two cards finds both, and no English.
  const found = R.findInText("anyone know what mowgli goes for? trading my enchanted elsa", 3);
  ok(found.length >= 2, `findInText finds both cards in a sentence (${found.map((f) => f.card && f.card.n)})`);
  // Ordinary chat must not turn into a card: short words a letter away from a
  // card word ("good"/Food, "deck"/Duck), a rarity word, a card name's lone
  // middle word. Each of these produced a card before it was pinned here.
  for (const t of ["see you at the shop on friday", "whats a good deck for the championship this weekend guys",
    "gg that was a great game", "lol that deck is broken", "pulled 2 enchanteds today!", "need help building an amber steel deck"]) {
    eq(R.findInText(t, 3).length, 0, `findInText finds nothing in "${t}"`);
  }
  ok((R.findInText("moglie?", 3)[0] || {}).card && R.findInText("moglie?", 3)[0].card.c === "Mowgli", `a short typo'd message still finds its card ("moglie?")`);
}

// ── 3. keys and custom ids ───────────────────────────────────────────────
const E = await mod("discord/src/embeds.js");
{
  let checked = 0, bad = 0;
  for (const c of index.cards) for (const p of c.p) p.f.forEach((f, fi) => {
    const key = R.cardKey(p, fi);
    const back = R.resolve(key);
    if (!(back.kind === "card" && back.printing.id === p.id && back.printing.f[back.fi][0] === f[0])) bad++;
    const id = E.rangeId("all", "graded", key, { grader: "BGS", grade: "9.5" });
    if (id.length > 100 || !E.parseRangeId(id) || E.parseRangeId(id).key !== key) bad++;
    checked++;
  });
  ok(checked > 200 && bad === 0, `${checked} card keys round-trip and fit 100 chars (${bad} bad)`);
  for (const it of index.sealed) {
    const back = R.resolve(R.sealedKey(it));
    ok(back.kind === "sealed" && back.item.pid === it.pid, `sealed key round-trips: ${it.n}`);
  }
  const s = R.suggest("mog", 25);
  ok(s.length > 0 && s.length <= 25, "autocomplete returns 1..25 choices");
  ok(s.every((x) => x.label.length <= 100 && x.value.length <= 100), "autocomplete labels and values fit 100 chars");
  ok(R.suggest("", 25).length > 0, "autocomplete with nothing typed offers the most-played cards");
}

// ── 4. PNG ───────────────────────────────────────────────────────────────
const { encodePNG, crc32 } = await mod("discord/src/png.js");
{
  const w = 37, h = 11, rgb = new Uint8Array(w * h * 3);
  for (let i = 0; i < rgb.length; i++) rgb[i] = (i * 7 + (i >> 5) * 13) & 0xff;
  rgb.fill(40, 0, w * 3 * 4);     // flat rows, to exercise the long matches
  const png = encodePNG(rgb, w, h);
  eq([...png.slice(0, 8)].join(","), "137,80,78,71,13,10,26,10", "PNG signature");
  const dv = new DataView(png.buffer, png.byteOffset);
  let o = 8, idat = [], crcOk = true, ihdr = null;
  while (o < png.length) {
    const len = dv.getUint32(o), type = String.fromCharCode(...png.slice(o + 4, o + 8));
    if (crc32(png, o + 4, o + 8 + len) !== dv.getUint32(o + 8 + len)) crcOk = false;
    if (type === "IHDR") ihdr = { w: dv.getUint32(o + 8), h: dv.getUint32(o + 12), depth: png[o + 16], color: png[o + 17] };
    if (type === "IDAT") idat.push(png.slice(o + 8, o + 8 + len));
    o += 12 + len;
  }
  ok(crcOk, "every PNG chunk CRC checks");
  ok(ihdr && ihdr.w === w && ihdr.h === h && ihdr.depth === 8 && ihdr.color === 2, "IHDR says 8-bit RGB at the right size");
  const raw = inflateSync(Buffer.concat(idat));
  let same = raw.length === (w * 3 + 1) * h;
  for (let y = 0; same && y < h; y++) {
    if (raw[y * (w * 3 + 1)] !== 0) same = false;
    for (let x = 0; same && x < w * 3; x++) if (raw[y * (w * 3 + 1) + 1 + x] !== rgb[y * w * 3 + x]) same = false;
  }
  ok(same, "the PNG inflates (with zlib) to exactly the pixels it was given");
}

// ── chart ────────────────────────────────────────────────────────────────
const { renderChart, fmtAxisMoney, THEME } = await mod("discord/src/chart.js");
{
  const t0 = Date.UTC(2026, 0, 1), DAY = 86400000;
  const pts = Array.from({ length: 120 }, (_, i) => [t0 + i * DAY, 10 + Math.sin(i / 9) * 2]);
  const png = renderChart({ lines: [{ pts, color: THEME.gold, fill: true, endDot: true }], legend: [{ label: "NM Market", color: THEME.gold, value: "$10.00" }], corner: "3M" });
  ok(png.length > 2000 && png[1] === 80, "renderChart returns a PNG");
  const empty = renderChart({ lines: [], legend: [] });
  ok(empty.length > 500, "an empty chart still renders");
  const cases = [[7000, 1000, "$7k"], [12500, 2500, "$12.5k"], [10000, 5000, "$10k"], [1250, 250, "$1.25k"], [950, 50, "$950"], [2.5, 0.5, "$2.50"], [0.25, 0.05, "$0.25"]];
  for (const [v, s, want] of cases) eq(fmtAxisMoney(v, s), want, `axis label ${v}/${s}`);
}

// ── 5. replies stay inside Discord's limits ──────────────────────────────
const DISCORD_IMG = /^https:\/\/[^?#]+\.(?:jpe?g|png|webp|gif)(?:[?#].*)?$/i;
const TCG_AFFILIATE = "https://partner.tcgplayer.com/c/7285926/1780961/21018?u=";
function checkMessage(m, label) {
  const embeds = m.embeds || [];
  ok(embeds.length <= 10, `${label}: ≤10 embeds`);
  let total = 0;
  for (const e of embeds) {
    ok(!e.title || e.title.length <= 256, `${label}: title ≤256`);
    ok(!e.description || e.description.length <= 4096, `${label}: description ≤4096`);
    ok((e.fields || []).length <= 25, `${label}: ≤25 fields`);
    for (const f of e.fields || []) {
      ok(f.name.length <= 256 && f.value.length <= 1024 && f.value.length > 0, `${label}: field ${f.name} within limits`);
      total += f.name.length + f.value.length;
    }
    total += (e.title || "").length + (e.description || "").length + ((e.footer && e.footer.text) || "").length;
    // An uploaded picture is "attachment://<name>", and the name must be one
    // the message declares, or Discord shows nothing (section 9).
    const declared = new Set((m.attachments || []).map((a) => a.filename));
    const isAtt = (u) => /^attachment:\/\//.test(String(u));
    for (const u of [e.url, e.image && e.image.url, e.thumbnail && e.thumbnail.url]) if (u && !isAtt(u)) ok(/^https?:\/\//.test(u), `${label}: absolute URL ${u}`);
    // Discord shows no AVIF, and a data: URI or a relative path gets the whole
    // reply rejected — so a picture is an https JPEG / PNG / WebP / GIF or nothing.
    for (const u of [e.image && e.image.url, e.thumbnail && e.thumbnail.url]) {
      if (u && isAtt(u)) ok(/^attachment:\/\/[A-Za-z0-9_.-]+\.(?:png|webp|jpe?g|gif)$/.test(u) && declared.has(u.slice(13)), `${label}: uploaded picture ${u} is declared in attachments`);
      else if (u) ok(DISCORD_IMG.test(u), `${label}: picture is in a format Discord shows (${String(u).slice(0, 90)})`);
    }
  }
  ok(total <= 6000, `${label}: embeds total ≤6000 chars (${total})`);
  // A text clipped mid-way leaves a markdown link or a <t:…> timestamp open,
  // and Discord shows the raw syntax. Every link must close; every tag too.
  for (const e of embeds) {
    for (const t of [e.description, ...(e.fields || []).map((f) => f.value)].filter(Boolean)) {
      const s = String(t);
      let at = s.indexOf("](");
      let broken = null;
      while (at >= 0 && !broken) {
        if (!/^\]\(https?:\/\/[^\s)]+\)/.test(s.slice(at))) broken = s.slice(at, at + 60);
        at = s.indexOf("](", at + 2);
      }
      ok(!broken, `${label}: no markdown link is cut off (${broken})`);
      ok(!/<t:\d*(?::[a-zA-Z])?(?:[^>\d:a-zA-Z]|$)/.test(s), `${label}: no <t:…> timestamp is cut off`);
    }
  }
  // Every TCGplayer link earns through the affiliate program, and a message
  // carrying one says so (the FTC wants the disclosure near the links).
  const links = [];
  for (const e of embeds) {
    if (e.url) links.push(e.url);
    for (const t of [e.description, ...(e.fields || []).map((f) => f.value)]) {
      for (const mm of String(t || "").matchAll(/\]\((https?:\/\/[^)\s]+)\)/g)) links.push(mm[1]);
    }
  }
  for (const row of m.components || []) for (const c of row.components) if (c.type === 2 && c.url) links.push(c.url);
  const tcg = links.filter((u) => /tcgplayer\.com/.test(u) && !/^https:\/\/tcgplayer-cdn\./.test(u));
  for (const u of tcg) ok(u.startsWith(TCG_AFFILIATE), `${label}: TCGplayer link goes through the affiliate program (${u.slice(0, 80)})`);
  if (tcg.length) {
    ok(embeds.some((e) => e.footer && String(e.footer.text).includes(E.AFFILIATE_NOTE)), `${label}: carries the affiliate disclosure`);
  }
  const rows = m.components || [];
  ok(rows.length <= 5, `${label}: ≤5 component rows`);
  // Discord refuses a message in which two components share a custom_id —
  // and a refused reply is "thinking…" forever. The movers and events boards
  // highlight the CURRENT state on three controls at once, which is exactly
  // how two ids come out the same.
  const ids = rows.flatMap((row) => row.components).map((c) => c.custom_id).filter(Boolean);
  ok(new Set(ids).size === ids.length, `${label}: component custom_ids are unique (${ids.filter((x, i) => ids.indexOf(x) !== i).join(", ")})`);
  for (const row of rows) {
    ok(row.type === 1 && row.components.length >= 1 && row.components.length <= 5, `${label}: row holds 1..5 components`);
    const selects = row.components.filter((c) => c.type === 3);
    ok(!selects.length || row.components.length === 1, `${label}: a select menu sits alone in its row`);
    for (const c of row.components) {
      if (c.type === 2) {
        ok(!c.label || c.label.length <= 80, `${label}: button label ≤80`);
        ok(!c.url || c.url.length <= 512, `${label}: link button URL ≤512 characters (${c.url && c.url.length})`);
        ok(c.style === 5 ? /^https:\/\//.test(c.url) && !c.custom_id : c.custom_id && c.custom_id.length <= 100, `${label}: button ${c.label} is a link or has a custom_id ≤100`);
      }
      if (c.type === 3) {
        ok(c.custom_id.length <= 100 && c.options.length >= 1 && c.options.length <= 25, `${label}: select has 1..25 options`);
        ok(c.options.every((o) => o.label.length <= 100 && o.value.length <= 100 && (!o.description || o.description.length <= 100)), `${label}: select options fit 100 chars`);
        ok(c.options.filter((o) => o.default).length <= 1, `${label}: at most one default option`);
        ok(new Set(c.options.map((o) => o.value)).size === c.options.length, `${label}: select option values are unique`);
      }
    }
  }
}
const D = await mod("discord/src/data.js");
{
  const DAY = 86400000;
  const hist = Array.from({ length: 400 }, (_, i) => ({ date: new Date(Date.UTC(2025, 7, 1) + i * DAY).toISOString().slice(0, 10), low_price: 4 + i / 200, market_price: 5 + i / 150 }));
  const price = D.priceSummary(hist);
  ok(price.market != null && price.mktDelta["1w"] != null, "priceSummary gives a price and a 1W change");
  // Migration 172's rule, as the site's card page applies it: a printing whose
  // last price is 100 days older than the index's price date keeps showing that
  // price, but reports no move for a window that doesn't contain it, and gets no
  // "Cheapest in 12 months" for a price nobody can buy today.
  {
    const asOf = hist[hist.length - 1].date;
    const stale = D.priceSummary(hist.slice(0, 300), asOf);
    ok(stale.market != null, "a stale printing still shows its last price");
    ok(["1d", "1w", "1m", "3m"].every((k) => stale.mktDelta[k] == null && stale.lowDelta[k] == null),
      `a stale printing reports no 1D/1W/1M/3M move (${JSON.stringify(stale.mktDelta)})`);
    eq(stale.standing, null, "a stale printing gets no price-standing note");
    const fresh = D.priceSummary(hist, asOf);
    ok(fresh.mktDelta["1d"] != null && fresh.mktDelta["1w"] != null, "a printing priced today keeps its changes");
  }
  for (const q of ["mowgli", "enchanted elsa", "elsa psa 10", "peter pan text error", "stitch"]) {
    const res = R.resolve(q);
    if (res.kind !== "card") { ok(false, `"${q}" should be a card`); continue; }
    for (const view of ["chart", "card", "graded"]) {
      const m = E.cardMessage({ R, res, price, graded: [{ grader: "PSA", grade: "10", last_sold_price: 100, avg_last_5: 90, sale_count: 12, printing: "" }],
        raw: null, view, range: "3m", origin: "https://bot.example", query: q, grade: view === "graded" ? { grader: "PSA", grade: "10" } : null,
        gradedTarget: { cardId: res.printing.id, bucket: "" }, inkColors: index.inkColors });
      checkMessage(m, `card "${q}" ${view}`);
    }
  }
  // A raw-watchlist promo: eBay leads, TCGplayer follows plain, no change line
  // or standing (they judge TCGplayer's price), and the chart overlays sales.
  {
    const res = R.resolve("mowgli");
    const raw = { last_sold_price: 1950, last_sold_date: "2026-09-26", avg_last_5: 1204, last_5_count: 5, sale_count: 109, printing: "" };
    const m = E.cardMessage({ R, res, price: { ...price, standing: { tone: "low", label: "Cheapest in 12 months" } }, graded: [], raw,
      rawTarget: { cardId: "crd_x", bucket: "" }, view: "chart", range: "all", origin: "https://bot.example", inkColors: index.inkColors,
      gradedTarget: { cardId: "crd_x", bucket: "" } });
    const d = m.embeds[0].description;
    ok(/\*\*\$1,950\*\* last sold on eBay/.test(d) && d.indexOf("eBay") < d.indexOf("TCGplayer"), "raw card: eBay's last sale leads");
    ok(!/Cheapest in 12 months/.test(d) && !/1W /.test(d), "raw card: no TCGplayer change line or standing");
    ok(/[?&]r=crd_x&rb=&/.test(m.embeds[0].image.url), `raw card: chart overlays the eBay sales (${m.embeds[0].image.url})`);
    checkMessage(m, "raw card");
  }
  const sealed = R.resolve("azurite sea box");
  checkMessage(E.sealedMessage({ R, res: sealed, price, view: "chart", range: "1y", origin: "https://bot.example" }), "sealed");
  checkMessage(E.notFoundMessage(R, R.resolve("mogl elza"), "mogl elza"), "not found");
  checkMessage(E.helpMessage(), "help");
  checkMessage(E.helpMessage({ card: "1234567890123", price: "2234567890123", reports: "3234567890123" }), "help with command ids");
  {
    const h = JSON.stringify(E.helpMessage({ card: "1234567890123", reports: "3234567890123" }));
    ok(h.includes("</card:1234567890123>") && h.includes("</reports daily:3234567890123>"), "help: a registered command is a clickable mention (a subcommand too)");
    ok(h.includes("**/meta**"), "help: a command with no id is plain bold text, never a broken mention");
    ok(!/\/(?:trade|deck|movers)\b/.test(h) && !/Price check/.test(h), "help: no retired command is mentioned");
    ok(h.includes("reports send"), "help: tells server managers about /reports send");
    eq(E.cmdMention({ card: "not-an-id" }, "card"), "**/card**", "cmdMention refuses an id that isn't a snowflake");
    for (const w of ["card", "open", "set"]) eq(E.parseHelpTryId(E.helpTryId(w)), w, `help "try" id round-trips: ${w}`);
    eq(E.parseHelpTryId("h|trade"), null, "a retired help example id is refused");
  }
  const calEvents = [
    { id: "x", kind: "dlc", title: "DLC Test", subtitle: "Disney Lorcana Challenge", starts_on: "2026-11-20", location: "Somewhere", country: "US", url: "https://example.com/dlc" },
    { id: "y", kind: "set", title: "Hyperia City", subtitle: "LGS release", starts_on: "2026-10-16" },
    { id: "z", kind: "ccq", title: "CCQ Test", starts_on: "2026-12-05", location: "Paris", country: "FR" },
  ];
  checkMessage(E.calendarMessage({ events: calEvents, kind: "all", region: "all", regions: [{ key: "na", label: "North America" }, { key: "eu", label: "Europe" }] }), "calendar");
  checkMessage(E.calendarMessage({ events: [], kind: "ccq", region: "eu", regions: [{ key: "eu", label: "Europe" }] }), "calendar, nothing matches");
  // A crowded month: long titles, long registration links, venue + street
  // addresses — the shape that clipped a field mid-timestamp in testing.
  const crowd = Array.from({ length: 12 }, (_, k) => ({ id: "c" + k, kind: k % 2 ? "ccq" : "dlc", title: `A Very Long Challenge Championship Qualifier Name Number ${k}`,
    starts_on: `2026-10-${String(k + 1).padStart(2, "0")}`, url: "https://example.com/register/" + "x".repeat(200) + k,
    location: `Some Convention Center Hall ${k} · 1234 Long Street Name Boulevard, Springfield, IL 62701`, country: "US" }));
  checkMessage(E.calendarMessage({ events: crowd, kind: "all", region: "all", regions: [] }), "calendar, a crowded month");
  eq(E.shortPlace("Charlie's Collectible Show · 3801 Sumner Blvd, Raleigh, NC 27616"), "Raleigh, NC 27616", "shortPlace keeps the city and region");
  eq(E.shortPlace("Schloss Freyenthurn, Austria"), "Schloss Freyenthurn, Austria", "shortPlace leaves a short place alone");
  {
    for (const k of ["all", "release", "dlc", "ccq"]) for (const r of ["all", "eu", "latam"]) {
      const back = E.parseCalendarId(E.calendarId("k", { kind: k, region: r }));
      ok(back && back.kind === k && back.region === r, `calendar id round-trips: ${k}/${r}`);
    }
    // ⚠ A release comes out everywhere: a region filter narrows Challenges
    // and qualifiers, never drops a set release.
    const far = [...calEvents.map((e) => ({ ...e, starts_on: "2099-01-01" }))];
    const eu = D.upcomingFiltered(far, { kind: "all", region: "eu", n: 12 });
    ok(eu.some((e) => e.kind === "set") && eu.some((e) => e.kind === "ccq") && !eu.some((e) => e.kind === "dlc"),
      `calendar region filter keeps releases, keeps Europe's qualifier, drops the US Challenge (${eu.map((e) => e.kind)})`);
    eq(D.upcomingFiltered(far, { kind: "release", n: 12 }).map((e) => e.kind).join(), "set", "calendar Releases keeps only releases");
    eq(D.upcomingFiltered(far, { kind: "comp", n: 0 }).map((e) => e.kind).sort().join(), "ccq,dlc", "DLCs + CCQs keeps both and nothing else");
    for (const pg of [0, 1, 7]) {
      const back = E.parseCalendarId(E.calendarId("p", { kind: "comp", region: "eu", page: pg }));
      ok(back && back.kind === "comp" && back.region === "eu" && back.page === pg, `calendar page id round-trips: ${pg}`);
    }
    eq(JSON.stringify(E.parseCalendarId("cl|k|dlc|na")), JSON.stringify({ kind: "dlc", region: "na", page: 0 }), "an old calendar button (no page) still parses");
    // A busy month: every event is listed; the month carries on in a second field.
    const busy = Array.from({ length: 15 }, (_, k) => ({ ...crowd[k % 12], id: "b" + k, starts_on: "2026-10-0" + (1 + (k % 9)) }));
    const bm = E.calendarMessage({ events: busy, kind: "comp", region: "all", regions: [] });
    checkMessage(bm, "calendar, 15 events in one month");
    const bl = bm.embeds[0].fields.flatMap((f) => f.value.split("\n"));
    ok(bl.length === 15 && !bl.some((l) => /more\*$/.test(l)) && bm.embeds[0].fields.length > 1 && /\(cont\.\)$/.test(bm.embeds[0].fields[1].name),
      `a busy month lists all 15 and carries on (${bm.embeds[0].fields.map((f) => f.name)})`);
    // Pages: 40 events are 15 / 15 / 10, and the buttons stop at the ends.
    const forty = Array.from({ length: 40 }, (_, k) => ({ ...crowd[k % 12], id: "f" + k }));
    for (const [pg, want, n] of [[0, 1, 15], [1, 2, 15], [9, 3, 10]]) {
      const m = E.calendarMessage({ events: forty, kind: "all", region: "all", regions: [], page: pg });
      checkMessage(m, `calendar page ${pg}`);
      const [prev, next] = m.components[2].components;
      ok(m.embeds[0].description === `40 coming up · page ${want} of 3` && m.embeds[0].fields.flatMap((f) => f.value.split("\n")).length === n,
        `calendar page ${pg} shows page ${want} of 3 with ${n} events (${m.embeds[0].description})`);
      ok(prev.disabled === (want === 1) && next.disabled === (want === 3) && E.parseCalendarId(next.custom_id).page === want,
        `calendar page ${want}: Previous/Next stop at the ends`);
    }
    const one = E.calendarMessage({ events: calEvents, kind: "all", region: "all", regions: [] });
    ok(!one.embeds[0].description && one.components[2].components.length === 1, "a one-page calendar has no page line and no Previous/Next");
    // A region that hides some says how many and how to see them all
    // (2026-12-07: near: picked North America, 5 of 14 DLCs read as a cap).
    const dlcs = Array.from({ length: 14 }, (_, i) => ({ id: "d" + i, kind: "dlc", title: "DLC " + i, starts_on: `2027-0${1 + (i % 9)}-1${i % 10}`, country: i < 5 ? "US" : "JP" }));
    const regs = [{ key: "na", label: "North America" }];
    const na = E.calendarMessage({ events: dlcs.slice(0, 5), kind: "dlc", region: "na", regions: regs, everywhere: 14 });
    ok(/North America: \*\*5 of 14\*\* DLCs — pick \*\*Everywhere\*\*/.test(na.embeds[0].description || ""), `a region that hides DLCs says so (${na.embeds[0].description})`);
    checkMessage(na, "calendar narrowed to a region");
    const none = E.calendarMessage({ events: [], kind: "dlc", region: "na", regions: regs, everywhere: 14 });
    ok(/0 of 14/.test(none.embeds[0].description || ""), `an empty region still points at Everywhere (${none.embeds[0].description})`);
    ok(!E.calendarMessage({ events: dlcs, kind: "dlc", region: "all", regions: regs }).embeds[0].description, "Everywhere has no region line");
    ok(!E.calendarMessage({ events: dlcs.slice(0, 5), kind: "dlc", region: "na", regions: regs, everywhere: 5 }).embeds[0].description, "a region that hides nothing has no line");
  }
  const byKind = {
    sc: [{ next_start: "2026-11-04T17:00:00Z", store_name: "SC Shop", name: "Set Championship", kind: "sc", distance_mi: 12, dow: 6, local_time: "12:00", occurrence_count: 1, gameplay_format: "Core Constructed",
      occurrences: [{ url: "https://tcg.ravensburgerplay.com/events/9", start_datetime: "2026-11-04T17:00:00Z", registered_user_count: 32, capacity: 32, cost_cents: 2500, currency: "USD" }] }],
    prerelease: [
      { next_start: "2026-10-17T17:00:00Z", store_name: "Far Shop", kind: "prerelease", distance_mi: 40, gameplay_format: "Sealed", occurrences: [{ url: "https://tcg.ravensburgerplay.com/events/5", registered_user_count: 3, capacity: 16 }] },
      { next_start: "2026-10-18T17:00:00Z", store_name: "Near Shop", kind: "prerelease", distance_mi: 2, gameplay_format: "Sealed", occurrences: [{ url: "https://tcg.ravensburgerplay.com/events/6" }] }],
    other: [
      { next_start: "2026-10-04T17:00:00Z", store_id: 7, store_name: "A Shop", name: "Weekly", kind: "other", distance_mi: 3.2, dow: 6, local_time: "18:00", gameplay_format: "Core Constructed", occurrences: [{ url: "https://tcg.ravensburgerplay.com/events/1" }] },
      { next_start: "2026-10-04T17:00:00Z", store_id: 7, store_name: "A Shop", name: "Weekly Infinity", kind: "other", distance_mi: 3.2, dow: 6, local_time: "18:00", gameplay_format: "Infinity Constructed", occurrences: [{ url: "https://tcg.ravensburgerplay.com/events/2" }] },
      { next_start: "2026-10-01T17:00:00Z", store_id: 7, store_name: "A Shop", name: "Draft", kind: "other", distance_mi: 3.2, dow: 3, local_time: "19:00", gameplay_format: "Draft", occurrences: [{ url: "https://tcg.ravensburgerplay.com/events/3" }] }],
  };
  const place = { city: "Chicago", state: "IL", lat: 41.8781, lng: -87.6298 };
  for (const k of ["all", "sc", "prerelease", "other"]) {
    checkMessage(E.eventsMessage({ place, byKind, radius: 50, kind: k, query: "60614" }), `events ${k}`);
  }
  checkMessage(E.eventsMessage({ place, byKind: { sc: [], prerelease: [], other: [] }, radius: 10, kind: "all", query: "60614" }), "events, nothing near");
  checkMessage(E.eventsMessage({ place, byKind: { sc: null, prerelease: null, other: null }, radius: 10, kind: "all", query: "60614" }), "events, every query failed");
  {
    const m = E.eventsMessage({ place, byKind, radius: 50, kind: "all", query: "60614" });
    const f = Object.fromEntries(m.embeds[0].fields.map((x) => [x.name.split(" · ")[0], x.value]));
    ok(/\*\*full\*\*/.test(f["🏆 Set Championships"] || ""), "events: a Set Championship at capacity says full");
    ok((f["✨ Prereleases"] || "").indexOf("Near Shop") < (f["✨ Prereleases"] || "").indexOf("Far Shop"), "events: prereleases nearest first (they share a weekend)");
    const weekly = f["🗓️ Weekly play"] || "";
    ok(/Wed 7:00 PM Draft/.test(weekly) && /Sat 6:00 PM \(Core \+ Infinity\)/.test(weekly) && (weekly.match(/A Shop/g) || []).length === 1,
      `events: one line per store, a shared night lists both formats (${weekly})`);
    const st = { lat: 41.8781, lng: -87.6298, radius: 25, kind: "sc", label: "Chicago, IL" };
    const back = E.parseEventsId(E.eventsId("r", st));
    ok(back && back.lat === 41.878 && back.lng === -87.63 && back.radius === 25 && back.kind === "sc" && back.label === "Chicago, IL", `events id round-trips (${JSON.stringify(back)})`);
    ok(E.eventsId("k", { ...st, label: "x".repeat(200) }).length <= 100, "events id stays within 100 characters, whatever the place is called");
  }
}

// ── 8. card art Discord can show, and links that earn ────────────────────
{
  const O = "https://bot.example";
  const pr = (img, pid) => ({ id: "crd_x", img, f: [["N", pid || null, "Normal"]] });
  eq(E.cardImage(pr("/art/crd_x.webp?v=ab12cd34"), O), O + "/art/crd_x.webp?v=ab12cd34", "baked art is served from the Worker's own origin");
  eq(E.cardImage(pr("/art/crd_x.webp?v=ab12cd34"), null), null, "baked art needs the Worker's origin to be a URL");
  eq(E.cardImage(pr("https://cards.lorcast.io/card/digital/large/crd_x.avif")), null, "an AVIF is never sent — Discord doesn't show it");
  eq(E.cardImage(pr("data:image/jpeg;base64,AAAA")), null, "a data: URI is never sent — Discord rejects the whole reply");
  eq(E.cardImage(pr("Logos/cards/x.jpg")), null, "a relative path is never sent");
  eq(E.cardImage(pr("https://cards.lorcast.io/card/digital/large/crd_x.avif", 123)), "https://tcgplayer-cdn.tcgplayer.com/product/123_in_1000x1000.jpg",
    "a listed printing falls back to TCGplayer's photo");
  eq(E.cardImage(pr("https://packs.ink/Logos/cards/x.jpg", 123)), "https://packs.ink/Logos/cards/x.jpg", "a JPEG we host is used as it is");
  eq(E.cardImage(pr(null)), null, "nothing to show is nothing, not a broken picture");

  const dest = (u) => decodeURIComponent(u.slice(TCG_AFFILIATE.length));
  const prod = E.buyUrl("Mowgli - Man Cub", 659761, "Cold Foil");
  ok(prod.startsWith(TCG_AFFILIATE) && /\/product\/659761\//.test(dest(prod)) && /Printing=Cold%20Foil/.test(dest(prod)),
    `a listed printing links to its own TCGplayer page, through the affiliate program (${prod})`);
  const search = E.buyUrl("Mickey Mouse - Best in Town", null, "Normal");
  ok(search.startsWith(TCG_AFFILIATE) && /\/search\/lorcana\//.test(dest(search)) && dest(search).includes("q=Mickey%20Mouse%20-%20Best%20in%20Town"),
    `a card TCGplayer hasn't listed links to a TCGplayer search for it, through the affiliate program (${search})`);

  // The fixture is a slice of a real build: every printing in it has a picture
  // Discord can show. A null here means the build stopped baking art, or a new
  // image shape reached the index.
  const blind = [];
  for (const c of index.cards) for (const p of c.p) if (!E.cardImage(p, O)) blind.push(`${c.n} (${p.id})`);
  ok(!blind.length, `every fixture printing has a picture — ${blind.length} without, first: ${blind.slice(0, 3).join("; ")}\n     refresh the fixture with: node discord/tools/build_index.mjs --fixture`);
  ok(index.cards.some((c) => c.p.some((p) => String(p.img || "").startsWith("/art/"))), "the fixture carries baked art, so the replies above exercised it");
}

// ── 8b. the card tile /card shows ────────────────────────────────────────
// The site's own card tile, drawn per finish at deploy time (bake_tiles.mjs)
// and served from the Worker's origin. The reply may only point at a tile the
// build says it drew, never on a graded reply or where eBay sales lead.
{
  const { tileFile, tileUrl } = await mod("discord/src/tile.js");
  const { tileJobs, needsLonger, tileMeta, tileDate } = await mod("discord/tools/tile_rules.mjs");
  const O = "https://bot.example";
  eq(tileFile("crd_ABC123", "C"), "crd_abc123-c.webp", "a tile file is the card id and the finish, lower case");
  eq(tileFile("extras:647652", "N"), "extras-647652-n.webp", "a colon in a card id never reaches a path");
  eq(tileFile("crd_x::variant::text-error", "H"), "crd_x-variant-text-error-h.webp", "a variant clone gets its own tile file");
  eq(tileUrl({ id: "crd_x", tl: "NC" }, "C", O, "2026-09-28"), O + "/tile/crd_x-c.webp?d=2026-09-28", "a drawn tile is a URL on the Worker, dated so Discord re-fetches it");
  eq(tileUrl({ id: "crd_x", tl: "N" }, "C", O, "2026-09-28"), null, "no tile for a finish the build didn't draw");
  eq(tileUrl({ id: "crd_x" }, "N", O, "2026-09-28"), null, "no tile at all when the build drew none");
  eq(tileUrl({ id: "crd_x", tl: "N" }, "N", null, "2026-09-28"), null, "a tile needs the Worker's origin to be a URL");
  eq(tileMeta("Super Rare", null), "Super Rare", "tile meta: rarity alone when there's no finish to name");
  eq(tileMeta("Promo", "Top Prize"), "Promo · Top Prize", "tile meta: the site's badge after the rarity");
  eq(tileDate("2026-09-28"), "Sep 28, 2026", "tile date is the site's en-US date");

  // Which finishes get a tile.
  const ids = [{ n: "A", c: "A", p: [
    { id: "p1", f: [["N", 1, "Normal", null, 1, 2, 0], ["C", 2, "Cold Foil", "Foil", null, null, 0]] },
    { id: "p2", raw: 1, f: [["N", 3, "Normal", null, 5, 6, 0]] },
    { id: "p3", f: [["H", 4, "Holofoil", null, 7, 8, 1]] },
    { id: "p4", f: [["N", null, "Normal", null, 1, 1, 0]] },
    { id: "p5", tl: "N", f: [["N", 5, "Normal", null, 1, null, 0]] },
  ] }];
  const jobs = tileJobs(ids);
  eq(jobs.map((j) => `${j.p.id}${j.code}`).join(","), "p1N,p5N",
    "tiles: priced listed finishes only — no unpriced foil, no raw-eBay promo, no named variant without a SKU, no pid-less row");
  ok(!("tl" in ids[0].p[4]), "a rebuild clears the old tile marks before drawing");

  // Enough history for the 1M change: a daily month is enough, a hole is not.
  const days = (from, n) => Array.from({ length: n }, (_, i) => new Date(Date.parse(from + "T00:00:00Z") + i * 86400000).toISOString().slice(0, 10));
  const daily = days("2026-08-14", 46).map((d) => ({ date: d, low_price: 1, market_price: 2 }));
  eq(needsLonger(daily, "2026-09-28", [1, 2]), false, "a daily series over 45 days answers 1M without more history");
  eq(needsLonger(daily.slice(20), "2026-09-28", [1, 2]), true, "a series starting inside the month needs a longer fetch");
  const lowGap = daily.map((r, i) => (i < 40 ? { ...r, low_price: null } : r));
  eq(needsLonger(lowGap, "2026-09-28", [1, 2]), true, "a Low that was blank for weeks needs its older reference");
  eq(needsLonger(lowGap, "2026-09-28", [null, 2]), false, "a side with no catalog price asks for nothing");
  eq(needsLonger([], "2026-09-28", [null, 2]), true, "no history at all for a priced card fetches more");

  // The reply: card view shows the tile; graded, raw-led and chart views don't.
  const withTile = index.cards.flatMap((c) => c.p.filter((p) => p.tl && !p.raw).map((p) => ({ c, p })));
  ok(withTile.length > 20, `the fixture carries drawn tiles (${withTile.length} printings) — refresh it with: node discord/tools/build_index.mjs --fixture`);
  const pick = withTile.find(({ p }) => p.f.some((f) => f[0] === p.tl[0] && f[1]));
  if (pick) {
    const fi = pick.p.f.findIndex((f) => f[0] === pick.p.tl[0]);
    const res = { kind: "card", card: pick.c, index: index.cards.indexOf(pick.c), printing: pick.p, fi, dims: {}, notes: [], score: 1, exact: true, alts: [] };
    const base = { R, res, price: null, graded: [], raw: null, range: "3m", origin: O, inkColors: index.inkColors,
      gradedTarget: { cardId: pick.p.id, bucket: "" }, priceDate: "2026-09-28" };
    const want = O + "/tile/" + tileFile(pick.p.id, pick.p.tl[0]) + "?d=2026-09-28";
    const card = E.cardMessage({ ...base, view: "card" });
    eq(card.embeds[0].image && card.embeds[0].image.url, want, `/card shows the site's tile (${pick.c.n})`);
    checkMessage(card, "card with tile");
    const g = E.cardMessage({ ...base, view: "card", grade: { grader: "PSA", grade: "10" } });
    ok(!/\/tile\//.test(JSON.stringify(g.embeds[0])), "a graded reply never shows the raw-price tile");
    const rawLed = E.cardMessage({ ...base, view: "card", raw: { last_sold_price: 100, last_sold_date: "2026-09-20", avg_last_5: 90, last_5_count: 5, sale_count: 9, printing: "" },
      rawTarget: { cardId: pick.p.id, bucket: "" } });
    ok(!/\/tile\//.test(JSON.stringify(rawLed.embeds[0])), "where eBay sales lead, the TCGplayer tile is not shown");
    const chart = E.cardMessage({ ...base, view: "chart" });
    ok(!/\/tile\//.test(JSON.stringify(chart.embeds[0])), "the chart view keeps the plain thumbnail");
  }
}

// ── 10. sets and packs ───────────────────────────────────────────────────
{
  const S = await mod("discord/src/set.js");
  const name = (si) => (si >= 0 ? R.sets[si].n : null);
  const azurite = R.sets.findIndex((s) => s.n === "Azurite Sea");
  for (const [q, want] of [["azurite", "Azurite Sea"], ["Azurite Sea", "Azurite Sea"], ["set 6", "Azurite Sea"], ["azurit", "Azurite Sea"],
    ["the first chapter", "The First Chapter"], ["set hyperia", "Hyperia City"], ["xyzzy", null]]) {
    eq(name(R.resolveSet(q)), want, `resolveSet("${q}")`);
  }
  ok(R.suggestSets("", 25).length > 0 && R.sets[R.suggestSets("", 25)[0]].main === Math.max(...R.sets.map((s) => s.main || 0)),
    "set autocomplete with nothing typed starts at the newest booster set");
  for (const si of [azurite, R.resolveSet("hyperia city"), R.resolveSet("promo set 1"), R.resolveSet("the first chapter")].filter((x) => x >= 0)) {
    const o = S.setOverview(R, index, si);
    checkMessage(S.setMessage(o, { origin: "https://bot.example" }), `set ${R.sets[si].n}`);
  }
  {
    const o = S.setOverview(R, index, azurite);
    const m = S.setMessage(o, { origin: "https://bot.example" });
    const f = Object.fromEntries(m.embeds[0].fields.map((x) => [x.name, x.value]));
    ok(R.sets[azurite].ev && f["Box EV"] && f["Box EV"].includes("$" + R.sets[azurite].ev.mkt.toFixed(2)), `set: Box EV is the build's number (${f["Box EV"]})`);
    ok(/worth about \*\*\d+%\*\*/.test(f["Open or hold?"] || ""), "set: the open-or-hold verdict is a percentage of the box");
    ok(o.chase.every((x, k) => k === 0 || o.chase[k - 1].v >= x.v), "set: chase cards most expensive first");
    const desc = (m.embeds[1] || {}).description || "";
    ok(desc.split("\n").every((l) => (l.match(/\[/g) || []).length === (l.match(/\]\(/g) || []).length), "set: no chase link is clipped mid-way");
  }
  const up = S.setOverview(R, index, R.resolveSet("hyperia city"), { now: Date.parse("2026-09-28T00:00:00Z") });
  ok(up.upcoming, "a set whose LGS date is ahead is upcoming");
  ok(!JSON.stringify(S.setMessage(up, {})).includes("Box EV"), "an upcoming set shows no box EV (pre-sale prices)");
  // Packs: the site's simPack over pools built from the index, repeatable
  // with a seeded random.
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const a1 = S.openPacks(R, azurite, 1, rnd);
  seed = 7;
  const a2 = S.openPacks(R, azurite, 1, rnd);
  ok(a1.pulls.length > 0 && JSON.stringify(a1.pulls.map((e) => e.p.id)) === JSON.stringify(a2.pulls.map((e) => e.p.id)), "a seeded pack is repeatable");
  ok(Math.abs(a1.total - a1.pulls.reduce((s, e) => s + (e.price || 0), 0)) < 1e-9, "a pack's total is the sum of its pulls");
  const pools = S.packPools(R, azurite);
  ok(pools.byInk && pools.enc && pools.rar, "pack pools have the site's shape");
  ok(Object.values(pools).flatMap((v) => (Array.isArray(v) ? v : Object.values(v).flat())).every((e) => R.cards[e.i].p.includes(e.p) && e.p.s === azurite),
    "every pack pull comes from the set being opened");
  const box = S.openPacks(R, azurite, 24, rnd);
  ok(box.n === 24 && new Set(box.pulls.map((e) => e.pack)).size === 24, "a box is 24 packs");
  checkMessage(S.packMessage(R, index, azurite, a1, { origin: "https://bot.example", who: "Test" }), "open a pack");
  checkMessage(S.packMessage(R, index, azurite, box, { origin: "https://bot.example" }), "open a box");
  const pm = S.packMessage(R, index, azurite, a1, { origin: "https://bot.example" });
  ok(pm.embeds.length <= 4 && pm.embeds.slice(1).every((e) => e.url === pm.embeds[0].url && e.image), "pack pictures share one url — Discord's image gallery");
  for (const n of [1, 24]) { const b = S.parsePackId(S.packId(azurite, n)); ok(b && b.si === azurite && b.n === n, `pack id round-trips (${n})`); }
  eq(S.parsePackId("k|3|7"), null, "a pack id only opens 1 or 24");
}

// ── 10c. /new — the site's reveal reel, worked out when asked ────────────
// The build stores the reel's INPUTS and the Worker runs the site's own
// revealRotation over them, plus any card added since. Pinned: the stored
// inputs give the site's reel at the build moment AND later (cards and names
// ageing out on the site's schedule); a card added after the build shows up,
// judged by the site's catalog rules; a reprint never does, and if that cannot
// be checked nothing fresh is shown; the reply's shape.
{
  const S = await mod("discord/src/set.js");
  const G = await mod("discord/src/site.generated.js");
  const now = Date.parse("2026-09-28T12:00:00Z");
  const H = 3600 * 1000;
  const iso = (ms) => new Date(ms).toISOString();
  eq(S.REVEAL_WINDOW_MS, G.REVEAL_WINDOW_HOURS * H, "/new's window is the site's REVEAL_WINDOW_HOURS");

  // (a) An index built before first-seen times were stored ({id, t} alone)
  // still works: the window is kept; an aged-out, a future and an unknown card
  // are dropped.
  const ids = index.cards.slice(0, 45).map((c) => c.p[0].id);
  const batch = [1, 20, 40];
  const legacy = [
    ...ids.slice(0, 36).map((id, k) => ({ id, t: now - batch[Math.floor(k / 12)] * H })),
    { id: ids[36], t: now - 97 * H },
    { id: ids[37], t: now + 5 * H },
    { id: "crd_not_in_this_index", t: now - H },
  ];
  const got = S.newCards(R, { ...index, reveals: legacy }, now);
  eq(got.length, 36, "/new keeps the 96-hour window and drops an aged-out, a future and an unknown card");
  ok(got.every((c, k) => k === 0 || got[k - 1].t >= c.t), "/new lists the newest first");
  eq(S.newCards(R, { ...index, reveals: undefined }, now).length, 0, "/new on an index with no reveals shows nothing, not an error");

  // (b) Storing inputs instead of the answer is only safe if they give the
  // site's reel at every later moment too. Random catalogs: names shared across
  // cards, printings, Extras rows, missing art, missing and future stamps.
  {
    let seed = 11;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const noR = { byCardId: new Map(), cards: [], sets: [] };
    let bad = 0, checks = 0, full = 0;
    for (let trial = 0; trial < 80; trial++) {
      const rows = [];
      const names = 5 + Math.floor(rnd() * 25);
      for (let c = 0; c < 45; c++) {
        const name = "Card " + Math.floor(rnd() * names);
        const at = rnd() < 0.05 ? null : iso(now - rnd() * 9 * 24 * H + (rnd() < 0.06 ? 30 * H : 0));
        const set = rnd() < 0.08 ? G.EXTRAS_SET_NAME : (rnd() < 0.5 ? "Hyperia City" : "Promo Set 3");
        const no = String(1 + Math.floor(rnd() * 200));
        const n = rnd() < 0.3 ? 2 : 1;
        for (let k = 0; k < n; k++) {
          rows.push({ card_id: "c" + c, "Product Name": name, Set: k && rnd() < 0.3 ? G.EXTRAS_SET_NAME : set,
            added_at: at, img_normal: rnd() < 0.12 ? null : "art.jpg", Number: no });
        }
      }
      const inputs = S.revealInputs(rows, { now });
      for (const h of [0, 1, 7, 23, 49, 95, 97, 150]) {
        const want = G.revealRotation(rows, now + h * H).map((c) => c.card_id).join();
        const have = G.revealRotation(S.indexRevealRows(noR, { reveals: inputs }), now + h * H).map((c) => c.card_id).join();
        checks++;
        if (want) full++;
        if (want !== have) bad++;
      }
    }
    eq(bad, 0, `the stored reveal inputs give the site's reel now and later (${checks} checks, ${full} non-empty)`);
  }

  // (c) Cards added after the build: read from the database, put through the
  // site's catalog rules, reprints left out.
  const known = index.cards[0].p[0];
  const extrasOnly = Object.keys(G.EXTRAS_MAP).find((pid) => G.EXTRAS_MAP[pid].excludeFromBaseSet);
  const row = (id, extra) => ({ id, name: "Brand New", version: id, set_id: "set_x", rarity: "Common", ink: "Ruby", inks: null,
    collector_number: "7", image_small: null, image_normal: "https://img.example/" + id + ".jpg", image_large: null,
    tcgplayer_product_id: null, inserted_at: iso(now - 2 * H), sets: { name: "Hyperia City" }, ...extra });
  const freshRows = [
    row("first-look", { rarity: "Super_rare", inks: ["Ruby", "Amber"] }),
    row("avif-only", { rarity: "Enchanted", image_normal: "https://cards.lorcast.io/card/x.avif", inserted_at: iso(now - 3 * H) }),
    row("listed", { name: "Listed Promo", version: "Fresh", rarity: "Rare", tcgplayer_product_id: 999001,
      image_normal: "https://cards.lorcast.io/card/p.avif", sets: { name: "Promo Set 3" }, inserted_at: iso(now - 4 * H) }),
    row("renamed-set", { name: "Renamed", sets: { name: "Challenge Promo" } }),
    row("unheard-set", { name: "Far Future", sets: { name: "A Set Nobody Has Seen" } }),
    row("quoted", { name: 'Wake Up, "Alice"', version: "Back\\Slash", inserted_at: iso(now - 5 * H) }),
    row("reprint", { name: "Old Friend", version: "Again" }),
    row(known.id, { name: "Known" }),
    row([...G.SUPPRESSED_CARD_IDS][0], { name: "Suppressed" }),
    row("no-set", { name: "Nowhere", sets: null }),
    row("no-art", { name: "Blank", image_normal: null }),
    row("future", { name: "Tomorrow", inserted_at: iso(now + 5 * H) }),
    row("companion", { name: "Companion", tcgplayer_product_id: Object.values(G.CONNECTING_FOILS)[0] }),
    ...(extrasOnly ? [row("extras-only", { name: "Extras Only", tcgplayer_product_id: Number(extrasOnly) })] : []),
  ];
  const calls = [];
  const stub = {
    async get(table, params) {
      calls.push({ table, params });
      if (params.inserted_at) return freshRows;
      return [{ id: "crd_old_friend", name: "Old Friend", version: "Again" }];
    },
  };
  const ix = { ...index, reveals: legacy.slice(24, 29), catalogAt: iso(now - 10 * H) };
  const fresh = await S.freshRevealRows(stub, R, ix, now);
  eq(calls[0] && calls[0].params.inserted_at, "gt." + iso(now - 12 * H), "/new asks for cards added since the index read the catalog (with 2h of overlap)");
  ok(calls[0] && /sets\(name\)/.test(calls[0].params.select), "the fresh read brings each card's set name with it");
  const inList = calls[1] && calls[1].params.name;
  ok(inList && inList.includes('"Wake Up, \\"Alice\\""') && inList.includes('"Brand New"'), `names in the reprint check are quoted for PostgREST (${inList})`);
  ok(calls[1] && calls[1].params.or === `(inserted_at.lt."${iso(now - S.REVEAL_WINDOW_MS)}",inserted_at.is.null)`, "the reprint check asks for rows older than the window, or never stamped");
  const cards = S.newCards(R, ix, now, fresh);
  const fr = cards.filter((c) => c.fresh);
  eq(fr.map((c) => c.name).sort().join(" | "), ["Brand New - first-look", "Brand New - avif-only", "Listed Promo - Fresh",
    "Renamed - renamed-set", "Far Future - unheard-set", 'Wake Up, "Alice" - Back\\Slash'].sort().join(" | "),
    "/new shows a just-added card, and not a reprint, a known, suppressed, setless, artless, future or companion card, nor one that lives only in Extras");
  ok(cards[0].fresh && cards[0].name === "Brand New - first-look", "the newest just-added card heads the list");
  const rarity = Object.fromEntries(fr.map((c) => [c.name, c.fresh.rarity]));
  eq(rarity["Brand New - first-look"], "Super Rare", "a just-added card's rarity is normalised the site's way");
  eq(rarity["Listed Promo - Fresh"], "Promo", "a just-added promo-set card reads Promo, as on the site");
  eq(rarity["Far Future - unheard-set"], "Promo", "a card of a set the site doesn't order yet reads Promo, as on the site");
  eq(fr.find((c) => c.name === "Renamed - renamed-set").set, "Lorcana Challenge Promo (C1)", "a just-added card's set gets the site's display name");
  const nm = S.newCardsMessage(R, ix, cards, { origin: "https://bot.example", now });
  checkMessage(nm, "new cards, with just-added ones");
  const nd = nm.embeds[0].description;
  const lineOf = (name) => nd.split("\n").find((l) => l.includes(name));
  ok(lineOf("Brand New - first-look") && !lineOf("Brand New - first-look").includes("](") && lineOf("Brand New - first-look").startsWith("🟥🟨"),
    `a just-added card with no listing is unlinked and shows its inks (${lineOf("Brand New - first-look")})`);
  ok(lineOf("Listed Promo") && lineOf("Listed Promo").includes("](https://partner.tcgplayer.com/"), "a just-added card with a listing links to it through the affiliate");
  const fm = S.newCardsMessage(R, ix, fr, { origin: "https://bot.example", now });
  checkMessage(fm, "new cards, only just-added ones");
  const pics = fm.embeds.map((e) => e.image && e.image.url).filter(Boolean);
  ok(pics.includes("https://img.example/first-look.jpg") && pics.includes("https://tcgplayer-cdn.tcgplayer.com/product/999001_in_1000x1000.jpg")
    && !pics.some((u) => /\.avif/.test(u)), `just-added art is used only where Discord can show it (${pics.join(", ")})`);
  ok(!fm.components.some((r) => r.components[0].type === 3), "a reel of only just-added cards has no menu");
  const opts = nm.components.filter((r) => r.components[0].type === 3).flatMap((r) => r.components[0].options);
  ok(opts.length > 0 && opts.every((o) => { const h = R.resolve(o.value); return h && h.kind === "card"; }), "every /new menu entry opens a card the bot knows");
  ok(!opts.some((o) => fr.some((c) => c.name === o.label)), "just-added cards stay out of the menus");
  ok(/open from the menu after the daily update/.test(nm.embeds[0].footer.text), "the footer says when just-added cards join the menus");
  // Failures. The fresh read failing leaves the index; the reprint check
  // failing shows nothing fresh rather than risk calling an old card new.
  const downReprint = { async get(t, p) { if (p.inserted_at) return freshRows; throw new Error("down"); } };
  let threw = false;
  try { await S.freshRevealRows(downReprint, R, ix, now); } catch { threw = true; }
  ok(threw, "if the reprint check cannot be asked, no just-added card is shown");
  const late = [];
  await S.freshRevealRows({ async get(t, p) { late.push(p); return []; } }, R, { ...ix, catalogAt: iso(now - 200 * H) }, now);
  eq(late[0] && late[0].inserted_at, "gt." + iso(now - S.REVEAL_WINDOW_MS), "a stale index asks for the whole window, never further back");
  eq(late.length, 1, "no fresh cards, no reprint check");

  // (d) The reply. Headings are days back from the moment of asking; the set
  // named is the one that dominates the reel; 36 cards read as the newest 36.
  const reveals = [
    ...ids.slice(0, 20).map((id, k) => ({ id, t: now - (k < 10 ? 1 : 20) * H, n: "Card " + k, s: "Hyperia City", no: String(k) })),
    ...ids.slice(20, 30).map((id, k) => ({ id, t: now - 40 * H, n: "Card " + (20 + k), s: "Promo Set 3", no: String(k) })),
    ...ids.slice(30, 36).map((id, k) => ({ id, t: now - 80 * H, n: "Card " + (30 + k), s: "Hyperia City", no: String(k) })),
  ];
  const ixd = { ...index, reveals };
  const cd = S.newCards(R, ixd, now);
  eq(cd.length, 36, "/new holds the site's 36");
  const m = S.newCardsMessage(R, ixd, cd, { origin: "https://bot.example", now });
  checkMessage(m, "new cards");
  const d = m.embeds[0].description;
  eq(m.embeds[0].title, "Just revealed: Hyperia City", "/new names the set that dominates the reel");
  ok(/^The \*\*36\*\* newest cards/.test(d), "/new at the reel's cap says these are the newest, not all of them");
  const heads = (d.match(/^\*\*Added [^*]+\*\*$/gm) || []).join(" | ");
  eq(heads, "**Added in the last 24 hours** | **Added 1–2 days ago** | **Added 3–4 days ago**", "/new heads each day once, newest first");
  const shown = d.split("\n").filter((l) => l && !l.startsWith("**") && !l.startsWith("The ") && !l.startsWith("*…")).length;
  const more = Number((/\*…and (\d+) more\*/.exec(d) || [0, 0])[1]);
  eq(shown + more, 36, `/new accounts for every card, shown or counted (${shown} + ${more})`);
  ok(m.embeds.length <= 4 && m.embeds.slice(1).every((e) => e.url === m.embeds[0].url && e.image), "/new pictures are one gallery");
  const menus = m.components.filter((r) => r.components[0].type === 3).map((r) => r.components[0]);
  eq(menus.map((x) => x.options.length).join("+"), "25+11", "/new puts all 36 cards in two menus");
  ok(menus.every((x) => E.parseOpenId(x.custom_id) && E.parseOpenId(x.custom_id).view === "card"), "both /new menus open a card");
  ok(!/open from the menu after/.test(m.embeds[0].footer.text), "no just-added note when nothing was just added");
  // No set dominating: no set in the title. A card of another set says which;
  // a card with no listing is not linked.
  const unlisted = index.cards.flatMap((c) => c.p).find((p) => (p.f[0] || [])[6]);
  const two = S.newCards(R, { ...index, reveals: [{ id: ids[0], t: now - H }, { id: ids[1], t: now - H }, { id: unlisted.id, t: now - H }] }, now);
  const tm = S.newCardsMessage(R, index, two, { origin: "https://bot.example", now });
  checkMessage(tm, "new cards, mixed");
  const sets3 = new Set(two.map((c) => c.set));
  if (sets3.size === 3) eq(tm.embeds[0].title, "Just revealed", "with no set over half the reel, the title names none");
  const tl = tm.embeds[0].description.split("\n");
  ok(two.every((c) => c.set === revealLabel(two) || tl.some((l) => l.endsWith(" · " + c.set))), "/new names the set of a card from another set");
  const ul = tl.find((l) => l.includes(R.cards[R.byCardId.get(unlisted.id).i].n));
  ok(ul && !ul.includes("]("), `/new leaves a card with no listing unlinked (${ul})`);
  const none = S.newCardsMessage(R, index, [], { now });
  checkMessage(none, "new cards, none");
  ok(/Nothing new/.test(none.embeds[0].title) && none.components.flatMap((r) => r.components).every((c) => c.style === 5),
    "/new says so when nothing was revealed, with only a link to the calendar");
  function revealLabel(cs) { return G.revealSetLabel(cs); }
}

// ── 10b. the meta, a card's play line, a card's rules text ──────────────
{
  const today = "2026-09-29";
  const sets = [{ n: "Old Set", main: 12, date: "2026-05-08" }, { n: "Newest Out", main: 13, date: "2026-07-17" }, { n: "Not Out Yet", main: 14, date: "2026-10-16" }];
  eq(D.metaSet(sets, today).n, "Newest Out", "meta: the window opens at the newest set already on shelves, not an announced one");
  eq(D.metaSince(sets, today), "2026-07-17", "meta: one read reaches back to the set's release");
  eq(D.metaSince([{ n: "Fresh", main: 14, date: "2026-09-25" }], today), "2026-08-15", "meta: a set out for days still reads the last 45 days");
  let n = 0;
  const row = (t, date, rank, inks, extra = {}) => ({ tournament_id: t, tournament_name: "Event " + t, event_date: date, tournament_format: "core",
    num_players: 64, place: rank === 1 ? "1st" : "Top " + (rank <= 4 ? 4 : 8), place_rank: rank, player_name: "P" + (++n), deck_id: "d" + n,
    deck_name: null, deck_inks: inks, deck_visibility: "public", deck_share_token: null, ...extra });
  const rows = [];
  const event = (t, date, pairs, extra = {}) => pairs.forEach((inks, k) => rows.push(row(t, date, k + 1, inks, extra)));
  const AE = ["Emerald", "Amber"], AA = ["Amber", "Amethyst"], ES = ["Emerald", "Steel"];
  event("e1", "2026-09-26", [AE, AA, ES, AE, AA, AE, ES, AA], { num_players: 128 });
  event("e2", "2026-09-20", [AA, AE, AE, ES], { num_players: 300 });
  event("e3", "2026-09-12", [AE, ES, AA, AA, AE, AE, AE, ES], { num_players: 64 });
  event("e4", "2026-09-10", [ES], { num_players: 900 });                                   // winner only: a stub
  event("e5", "2026-09-05", [AA, AA, AE, ES], { num_players: 500, tournament_format: "infinity" });
  event("e6", "2026-06-01", [ES, ES, ES, ES], { num_players: 1000 });                       // before the set
  event("e7", "2026-09-15", [AA, AA, AA, AA], { num_players: 32, tournament_format: "infinity" }); // recent, but the smallest
  const m = D.buildMeta(rows, { sets, today });
  eq(m.sinceSet, "Newest Out", "meta: counted since the set");
  eq(m.events, 4, "meta: Core events since the set only (Infinity and older events are left out)");
  eq(m.decks, 21, "meta: every top-8 deck of those events");
  eq(m.breakdown[0].key, "Amber/Emerald", "meta: an ink pair is named in ink order, whatever order the deck listed it");
  eq(m.breakdown[0].n, 9, "meta: the most-played pair leads");
  ok(m.breakdown.every((p, k) => k === 0 || m.breakdown[k - 1].n >= p.n), "meta: pairs by top-8 count, most first");
  eq(m.breakdown.find((p) => p.key === "Amber/Amethyst").wins, 1, "meta: a win counts once");
  eq(m.breakdown.find((p) => p.key === "Emerald/Steel").t4, 4, "meta: top 4s counted (a winner-only event's winner too)");
  eq(m.recent.map((e) => e.id).join(), "e1,e2,e3", "meta: the three biggest events of the last three weeks with a real top cut, newest first (the smallest and a winner-only stub are skipped)");
  eq(D.buildMeta(rows.filter((r) => r.tournament_id !== "e1" && r.tournament_id !== "e2"), { sets, today }).recent.map((e) => e.id).join(), "e7,e3,e5",
    "meta: under three in three weeks, it reaches back further for the biggest");
  const thin = D.buildMeta(rows.filter((r) => r.tournament_id === "e1" || r.tournament_id === "e6"), { sets, today });
  ok(!thin.sinceSet && thin.from === "2026-08-15", "meta: under three events since the set, it widens to the last 45 days and says so");

  const mm = E.metaMessage({ R, index, meta: m });
  checkMessage(mm, "meta");
  const d0 = mm.embeds[0].description;
  ok(/21 top-8 decks from 4 Core events since Newest Out/.test(d0), `meta: the breakdown says what it counted (${d0.split("\n")[0]})`);
  ok(/🟨🟩 `█{10} 43%` \*\*Amber\/Emerald\*\* · 9 decks/.test(d0), `meta: a pair's line carries its marks, a bar and its share (${d0.split("\n")[2]})`);
  ok(/🟨🟪 `█{7}░{3} 29%` \*\*Amber\/Amethyst\*\*/.test(d0), `meta: bars are scaled to the leading pair (${d0.split("\n")[3]})`);
  eq(mm.embeds.map((e) => e.title).join(" | "), "What's winning: ink pairs in top 8s | Most played in Attack of the Vine! | Latest big events", "meta: breakdown first, then the cards, then the events");
  const withNames = { ...m, recent: [{ id: "t1", name: "Big Event", date: "2026-09-12", players: 200, format: "infinity", top: [
    { place: "1st", place_rank: 1, player_name: "[OSA] Moluk_x", deck_id: "d1", deck_name: null, deck_inks: ["Amber", "Emerald"], deck_visibility: "public", deck_share_token: "tok" },
    { place: "Top 4", place_rank: 4, player_name: "Some*one", deck_id: "d2", deck_name: "Rush", deck_inks: ["Ruby"], deck_visibility: "unlisted", deck_share_token: "abc" }] }] };
  const mt = JSON.stringify(E.metaMessage({ R, index, meta: withNames }));
  ok(mt.includes("\\\\[OSA\\\\] Moluk\\\\_x") && mt.includes("Some\\\\*one"), "meta: player names are escaped, not read as markdown");
  ok(mt.includes("decks?deck=d1)") && mt.includes("deck=d2&token=abc"), "meta: a public deck links without its token, an unlisted one with it");
  ok(mt.includes("200 players · Infinity"), "meta: an Infinity event says so");
  checkMessage(E.metaMessage({ R, index, meta: D.buildMeta([], { sets, today }) }), "meta, nothing on record");
  checkMessage(E.metaMessage({ R, index, meta: null }), "meta, read failed");
  const played = index.cards.map((c, i) => ({ c, i })).filter((x) => x.c.ps > 0).sort((a, b) => b.c.ps - a.c.ps || a.i - b.i)[0];
  if (played) {
    eq(E.playRankOf(R, played.i), 1, "the most-played card ranks #1");
    const pline = E.playLine(R, played.i, index.playSet) || "";
    ok(/#1 most played/.test(pline), "its play line says so");
    ok(pline.includes(`of ${index.playSet.n} top-cut decks`), `the play line names the current set (${pline})`);
    eq(E.playLine(R, played.i, { ...index.playSet, decks: E.PLAY_SET_MIN_DECKS - 1 }), null, "too few decks in the current set: no play line");
    eq(E.playLine(R, played.i, null), null, "no current set on record: no play line");
  }
  const cold = index.cards.findIndex((c) => !c.ps);
  if (cold >= 0) eq(E.playLine(R, cold, index.playSet), null, "a card not played in the current set gets no play line");
  const mmPlay = JSON.stringify(E.metaMessage({ R, index, meta: null }));
  ok(mmPlay.includes(`Most played in ${index.playSet.n}`), "/meta's card list is the current set's");
  const g = E.gameplayLine({ i: ["Amber", "Steel"], cost: 3, t: "Character", k: ["Storyborn", "Hero"] });
  ok(g.includes("🟨⬜ Amber/Steel") && g.includes("3 cost") && g.includes("Character — Storyborn, Hero"), `gameplay line (${g})`);

  // A card's rules text, as printed: ability names bold, keywords bold,
  // reminder text italic, the symbols in words.
  const rt = E.rulesText({ x: "Shift 5 {I} (You may pay 5 {I} to play this on top of one of your characters named Elsa.)\nEvasive\nDEEP FREEZE When you play this character, exert chosen opposing character.", w: ["Shift", "Evasive"] });
  ok(rt.startsWith("> **Shift 5 ink**"), `rules: a keyword and its cost are bold (${rt.split("\n")[0]})`);
  ok(/\*\(You may pay 5 ink to play this/.test(rt), "rules: reminder text is italic, its symbols spelled out");
  ok(/> \*\*Evasive\*\*/.test(rt) && /> \*\*DEEP FREEZE\*\* When you play/.test(rt), `rules: a bare keyword and an ability name are bold (${rt})`);
  ok(rt.split("\n").every((l) => l.startsWith("> ")), "rules: every line is quoted, so the text reads as the card's");
  eq(E.rulesText({ x: "" }), "", "rules: a card with no text gets no rules block");
  eq(E.rulesText({ x: "Deal 2 damage to chosen character_with *stars*." }), "> Deal 2 damage to chosen character\\_with \\*stars\\*.", "rules: markdown in card text is escaped");
  const sl = E.statsLine({ st: [3, 5, 2, null] });
  ok(/\*\*3\*\* strength/.test(sl) && /\*\*5\*\* willpower/.test(sl) && /\*\*2\*\* lore/.test(sl) && !/move/.test(sl), `stats line (${sl})`);
  eq(E.statsLine({ st: [null, null, null, null] }), "", "an action has no stats line");
  ok(/uninkable/.test(E.gameplayLine({ i: ["Amber"], cost: 2, t: "Action", ik: 0 })), "an uninkable card says so");
  // The fixture's cards carry their text, and a /card reply shows it.
  const withText = index.cards.find((c) => c.x && c.w && c.w.length);
  ok(withText, "the fixture carries card text");
  if (withText) {
    const res = R.resolve(withText.n);
    const cm = E.cardMessage({ R, res, price: D.priceSummary([]), graded: [], raw: null, view: "card", range: "3m", origin: "https://bot.example", inkColors: index.inkColors });
    ok(!/\n> /.test(cm.embeds[0].description), `a /card reply leaves the rules text to the card picture (${withText.n})`);
    checkMessage(cm, "card with rules text");
  }
  // Every card's text fits: the longest one still leaves the reply inside Discord's limits.
  const longest = index.cards.filter((c) => c.x).sort((a, b) => b.x.length - a.x.length)[0];
  if (longest) {
    const cm = E.cardMessage({ R, res: R.resolve(longest.n), price: D.priceSummary([]), graded: [], raw: null, view: "card", range: "3m", origin: "https://bot.example", inkColors: index.inkColors });
    checkMessage(cm, `card with the longest text (${longest.n})`);
  }
  // The stats a picker shows (Zaven: "amethyst 6c inkable 5/6 2lore and any
  // keywords"): words on a menu's sub-line, the same on a suggestion's line.
  {
    const S = await mod("discord/src/stats.js");
    const demona = { n: "Demona - Scourge of the Wyvern Clan", i: ["Amethyst"], cost: 6, t: "Character", w: [], st: [5, 6, 2, null], ik: 1, x: "AD SAXUM COMMUTATE When you play…" };
    eq(S.statsLineFor(demona), "Amethyst · 6c · inkable · 5/6 · 2⟡", "stats: a character in words");
    const elsa = { i: ["Amethyst"], cost: 8, t: "Character", w: ["Shift", "Evasive"], st: [4, 6, 3, null], ik: 0,
      x: "Evasive (Only characters with Evasive can challenge this character.)\nShift 6 {I} (You may pay 6 {I} to play this…)" };
    eq(S.keywordTags(elsa).join(", "), "Evasive, Shift 6", "stats: keywords in printed order, with their numbers");
    eq(S.statsLineFor(elsa), "Amethyst · 8c · uninkable · 4/6 · 3⟡ · Evasive · Shift 6", "stats: uninkable and keywords");
    eq(S.statsLineFor({ i: ["Ruby"], cost: 3, t: "Location", st: [null, 5, 2, 1], ik: 1 }), "Ruby · 3c · inkable · Location · move 1 · 5 willpower · 2⟡", "stats: a location's move and willpower");
    eq(S.statsLineFor({ i: ["Ruby"], cost: 7, t: "Action - Song", st: [null, null, null, null], ik: 0 }), "Ruby · 7c · uninkable · Song", "stats: a song says so");
    eq(S.keywordTags({ w: ["Resist", "Singer"], x: "Resist +1 (Damage dealt…)\nSinger 5 (This character counts as cost 5 to sing songs.)" }).join(", "), "Resist +1, Singer 5", "stats: Resist +1, Singer 5");
    eq(S.keywordTags({ w: ["Shift"], x: "Universal Shift 4" }).join(), "Shift", "stats: a keyword's number is read only from its own line");
    const long = S.statsLineFor(elsa, ["Legendary", "#1 most played", "$123,456.00", "x".repeat(40)]);
    ok(long.length <= 100 && long.startsWith("Amethyst · 8c"), `stats: a sub-line never passes 100 characters, and keeps the stats first (${long})`);
    // Every suggestion line over the fixture: ≤100, the stats in it, and the
    // price left out (the reply has the numbers).
    let seen = 0, priced = 0;
    R.cards.forEach((c) => c.p.forEach((p) => p.f.forEach((f, fi) => {
      const l = R.suggestLabel(c, p, fi);
      seen++;
      ok(l.length <= 100, `suggestion ≤100 characters (${l})`);
      ok(l.startsWith(c.n + " — "), `suggestion starts with the card's name (${l})`);
      const px = f[5] ?? f[4];
      if (px != null) { priced++; ok(!/\$\d/.test(l.slice(c.n.length)), `suggestion leaves the price out (${l})`); }
      ok(!/Non-foil/.test(l) && (f[3] || !/Foil/.test(l)), `suggestion doesn't name a plain finish (${l})`);
      ok(!/ \dc\b/.test(l.slice(c.n.length)), `suggestion leaves the cost out (${l})`);
      ok(!/\blore\b/.test(l.slice(c.n.length)), `suggestion writes lore as the symbol (${l})`);
      const set = R.sets[p.s] || {};
      if (set.main && !/…/.test(l)) ok(l.includes(`S${set.main}`), `suggestion names the set's number (${l})`);
    })));
    for (const q of ["elsa", "ursula", "mickey", "stitch"]) {
      const lines = R.suggest(q, 25).filter((x) => x.kind === "card").map((x) => x.label);
      ok(new Set(lines).size === lines.length, `suggestions for "${q}" have no repeated lines`);
    }
    ok(seen > 200 && priced > 100, `every fixture printing checked (${seen}, ${priced} priced)`);
    const sug = R.suggest("elsa spirit", 5).find((s) => s.kind === "card");
    ok(sug && /🟪/.test(sug.label) && /S\d+\)?$/.test(sug.label) && / \| /.test(sug.label), `a /card suggestion carries the stats on its line (${sug && sug.label})`);
    const nf = E.notFoundMessage(R, { kind: "none", query: "elsa?", suggestions: R.suggest("elsa", 5) }, "elsa?");
    const opts = (nf.components[0] || { components: [{ options: [] }] }).components[0].options;
    ok(opts.length && opts.every((o) => !/ \| /.test(o.label)) && opts.filter((o) => o.description).every((o) => /\d+c/.test(o.description)),
      `"did you mean": the label names the printing, the sub-line gives the stats (${opts[0] && opts[0].description})`);
    const st = R.resolve("stitch");
    const vo = E.versionOptions(R, st);
    const own = vo.filter((o) => o.label.includes(" · ")), alt = vo.filter((o) => /^Stitch - /.test(o.label));
    ok(alt.length && alt.every((o) => /^\w+(?:\/\w+)? · \d+c · /.test(o.description || "")), `versions menu: another version's sub-line leads with its stats (${alt[0] && alt[0].description})`);
    ok(own.every((o) => !/\dc · /.test(o.description || "")), "versions menu: the card's own printings don't repeat the stats shown above");
    ok(vo.every((o) => !o.description || o.description.length <= 100), "versions menu: every sub-line within 100");
  }
  // An event links to ITS page on packs.ink, which links on to the organiser.
  eq(E.eventPageUrl("ev:123"), "https://packs.ink/calendar?ce=ev%3A123", "an RPH event links to its page on the calendar");
  eq(E.eventPageUrl(null), null, "no id, no page");
}

// ── 11. the resolver's shortcut is exact ─────────────────────────────────
// expand() skips a candidate whose letters differ by more than two per edit
// allowed — only sound if one edit can never change more than two. Checked on
// real vocabulary pairs: whenever dl() says ≤ k, the letter test must pass.
{
  const { letterMask, popcount } = await mod("discord/src/resolver.js");
  const { dl, tokens } = await mod("discord/src/text.js");
  const vocab = [...new Set(index.cards.flatMap((c) => tokens(c.n)))].filter((t) => t.length >= 4);
  let pairs = 0, bad = 0, s = 11;
  const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const mut = (w) => {   // one to two random edits, so near misses are common
    let x = w;
    for (let k = 0; k < 1 + Math.floor(rnd() * 2); k++) {
      const i = Math.floor(rnd() * x.length), op = Math.floor(rnd() * 4), ch = String.fromCharCode(97 + Math.floor(rnd() * 26));
      x = op === 0 ? x.slice(0, i) + ch + x.slice(i) : op === 1 ? x.slice(0, i) + x.slice(i + 1) : op === 2 ? x.slice(0, i) + ch + x.slice(i + 1)
        : i + 1 < x.length ? x.slice(0, i) + x[i + 1] + x[i] + x.slice(i + 2) : x;
    }
    return x;
  };
  for (const w of vocab) {
    const v = mut(w);
    for (const k of [1, 2]) {
      const d = dl(w, v, k);
      if (d > k) continue;
      pairs++;
      const [a1, b1] = letterMask(w), [a2, b2] = letterMask(v);
      if (popcount(a1 ^ a2) + popcount(b1 ^ b2) > 2 * k) bad++;
    }
  }
  ok(pairs > 200 && bad === 0, `the letter test never rejects a pair within the edit distance (${pairs} pairs, ${bad} wrongly rejected)`);
  eq(popcount(0), 0, "popcount(0)");
  eq(popcount(0xffffffff | 0), 32, "popcount of all bits");
}

// ── 12. a reply Discord refuses still reaches the person ────────────────
{
  const { plainFallback } = await mod("discord/src/interactions.js");
  const big = { embeds: [{ title: "T", url: "https://x.example/", description: "line\n".repeat(900), fields: [{ name: "F", value: "a\nb" }], footer: { text: "foot" } }], components: [{ type: 1, components: [] }] };
  const pf = plainFallback(big);
  ok(pf.content.length <= 2000 && pf.embeds.length === 0 && pf.components.length === 0, "the plain fallback is text only, within 2,000 characters");
  ok(pf.content.startsWith("**T**"), "the plain fallback keeps the title");
}

// ── 13. what a reply LEADS with (2026-09-30) ─────────────────────────────
// /price is asked about a number and /card about the card; a grade asked for
// is the headline; the other finish is on the reply; a played card prices
// its playset; a booster box says whether it is worth opening.
{
  const price = D.priceSummary(Array.from({ length: 60 }, (_, i) => ({ date: new Date(Date.UTC(2026, 6, 1) + i * 86400000).toISOString().slice(0, 10), low_price: 2, market_price: 3 })), "2026-08-29");
  const res = R.resolve("mowgli");
  const base = { R, res, price, graded: [], raw: null, range: "3m", origin: "https://bot.example", inkColors: index.inkColors, playSet: index.playSet, gradedTarget: { cardId: res.printing.id, bucket: "" } };
  const chart = E.cardMessage({ ...base, view: "chart" }).embeds[0].description;
  const card = E.cardMessage({ ...base, view: "card" }).embeds[0].description;
  ok(!/^> /m.test(card) && !/strength|willpower/.test(card), "/card leaves the stats and the rules text to the card picture");
  {
    const t = [{ grader: "PSA", grade: "10", last_sold_price: 3, avg_last_5: 12.75, sale_count: 2, last_sold_date: "2026-02-27", printing: "" }];
    const plainCard = E.cardMessage({ ...base, view: "card", graded: t });
    ok(!plainCard.embeds[0].fields.length && !/eBay/.test(plainCard.embeds[0].footer.text), `/card on a base-rarity card shows no PSA tiers (${res.printing.r})`);
    ok(E.cardMessage({ ...base, view: "chart", graded: t }).embeds[0].fields.length === 1, "/price still shows them");
    const ch = R.resolve("enchanted elsa");
    ok(E.cardMessage({ ...base, res: ch, view: "card", graded: t, gradedTarget: { cardId: ch.printing.id, bucket: "" } }).embeds[0].fields.length === 1, "/card on a chase card shows them");
  }
  ok(!/Character —|\d cost/.test(card), "/card leaves the ink / cost / type line to the card picture");
  ok(!/^> /m.test(chart) && !/strength/.test(chart), "/price leaves the rules text and stats to /card");
  ok(/Amber/.test(chart) && /\*\*\$2\.00\*\* Low · \$3\.00 NM Market/.test(chart), "/price keeps the card's ink line and its price, Low first");
  // Mowgli's fixture printing has two priced finishes; the other one is quoted at its Low.
  const mf = res.printing.f.find((f, i) => i !== res.fi);
  ok(new RegExp(`\\bFoil \\*\\*\\$${(mf[4] ?? mf[5]).toFixed(2).replace(".", "\\.")}\\*\\*`).test(chart), `the other finish's Low is on the reply (${chart.split("\n").pop()})`);
  // /card shows the site's tile, which carries the prices: they are not repeated in text.
  const withTile = E.cardMessage({ ...base, view: "card", priceDate: "2026-08-29" });
  if (withTile.embeds[0].image && /\/tile\//.test(withTile.embeds[0].image.url)) {
    const td = withTile.embeds[0].description;
    ok(!/NM Market|\bLow\b|1D |playset|Foil \*\*/.test(td), `/card with a tile leaves the prices to the tile (${td.split("\n").slice(-2).join(" | ")})`);
  } else ok(false, "the fixture's Mowgli has a drawn tile");
  const foilRes = { ...res, fi: res.printing.f.findIndex((f) => f[0] !== "N") };
  const foil = E.cardMessage({ ...base, res: foilRes, view: "chart" }).embeds[0].description;
  const nfFin = res.printing.f[res.fi];
  ok(new RegExp(`Non-foil \\*\\*\\$${(nfFin[4] ?? nfFin[5]).toFixed(2).replace(".", "\\.")}\\*\\*`).test(foil), "…and the non-foil's on the foil's reply");
  ok(/playset \$8\.00/.test(chart), `a played base-rarity card prices its playset at Low (${chart.split("\n").find((l) => /NM Market/.test(l))})`);
  const chase = R.resolve("enchanted elsa");
  const chaseTxt = E.cardMessage({ ...base, res: chase, view: "chart", gradedTarget: { cardId: chase.printing.id, bucket: "" } }).embeds[0].description;
  ok(!/playset/.test(chaseTxt), "a chase card gets no playset price");

  // A grade asked for leads, with its date; raw follows plain; the tier is not
  // repeated as a field; the change line (a judgement on the raw price) is off.
  const tiers = [
    { grader: "PSA", grade: "10", last_sold_price: 3000, avg_last_5: 3095, sale_count: 1056, last_sold_date: "2026-09-12", printing: "" },
    { grader: "PSA", grade: "9", last_sold_price: 799, avg_last_5: 905, sale_count: 330, last_sold_date: "2026-09-01", printing: "" },
  ];
  const g = E.cardMessage({ ...base, res: chase, view: "graded", grade: { grader: "PSA", grade: "10" }, graded: tiers, gradedTarget: { cardId: chase.printing.id, bucket: "" } });
  const gd = g.embeds[0].description;
  const soldYr = new Date().getUTCFullYear() === 2026 ? "" : ", 2026";  // a past year's sale carries its year
  ok(gd.includes(`**$3,000** last PSA 10 sale (Sep 12${soldYr}) · avg of last 5 $3,095`), `a graded ask leads with that grade's last sale (${gd.split("\n").find((l) => /last PSA/.test(l))})`);
  ok(gd.indexOf("last PSA 10 sale") < gd.indexOf("NM Market") && /^Raw: \$2\.00 Low · \$3\.00 NM Market/m.test(gd), "the raw price follows, plain");
  ok(/1,056 PSA 10 sales on record/.test(gd), "sale counts carry a thousands separator");
  ok(!/1D /.test(gd), "no raw change line under a graded headline");
  ok(g.embeds[0].fields.length === 1 && g.embeds[0].fields[0].name === "PSA 9", "the headline tier is not repeated as a field");
  ok(g.embeds[0].fields[0].value.split("\n")[0].endsWith(`Sep 1${soldYr}`), `a graded tier says when it last sold (${g.embeds[0].fields[0].value.split("\n")[0]})`);
  // The same tiers with no grade asked: all fields, raw leads as before.
  const plain = E.cardMessage({ ...base, res: chase, view: "chart", graded: tiers, gradedTarget: { cardId: chase.printing.id, bucket: "" } });
  ok(plain.embeds[0].fields.length === 2 && /^\*\*\$2\.00\*\* Low/m.test(plain.embeds[0].description), "with no grade asked, the raw price leads and every tier is a field");
  checkMessage(g, "graded-led card");

  // A booster box: box EV, and the way to open one or see its set.
  const box = R.resolve("azurite sea box");
  const sm = E.sealedMessage({ R, res: box, price, view: "chart", range: "3m", origin: "https://bot.example", today: "2026-09-30" });
  const sd = sm.embeds[0].description;
  ok(/Box EV \*\*\$[\d,.]+\*\* at Low — the cards inside are worth about \*\*\d+%\*\* of the box/.test(sd), `a box reply carries the set's box EV (${sd.split("\n").pop()})`);
  const labels = sm.components.flatMap((r) => r.components).map((c) => c.label);
  ok(labels.includes("Open a box") && labels.includes("Set at a glance"), `a box reply offers Open a box + Set at a glance (${labels.join(", ")})`);
  const stBtn = sm.components.flatMap((r) => r.components).find((c) => c.label === "Set at a glance");
  eq(E.parseSetId(stBtn.custom_id) && E.parseSetId(stBtn.custom_id).si, box.item.s, "Set at a glance round-trips to the box's set");
  eq(E.parsePackId(sm.components.flatMap((r) => r.components).find((c) => c.label === "Open a box").custom_id).n, 24, "Open a box opens 24 packs of that set");
  checkMessage(sm, "box with EV");
  // A set not out yet can't be opened; a non-box product carries no EV.
  const hcBox = index.sealed.find((s) => s.ty === "Booster Boxes" && index.sets[s.s] && index.sets[s.s].rel && index.sets[s.s].rel.lgs > "2026-09-30");
  if (hcBox) {
    const um = E.sealedMessage({ R, res: { kind: "sealed", item: hcBox, alts: [] }, price: null, view: "chart", range: "3m", origin: "https://bot.example", today: "2026-09-30" });
    const ul = um.components.flatMap((r) => r.components).map((c) => c.label);
    ok(!ul.includes("Open a box") && ul.includes("Set at a glance"), `an unreleased set's box can't be opened yet (${ul.join(", ")})`);
    ok(!/Box EV/.test(um.embeds[0].description), "an unreleased set's box shows no EV (its prices are pre-sale)");
  }
  const trove = index.sealed.find((s) => s.ty !== "Booster Boxes" && s.ty !== "Booster Packs" && s.s === box.item.s);
  if (trove) {
    const tm = E.sealedMessage({ R, res: { kind: "sealed", item: trove, alts: [] }, price: null, view: "chart", range: "3m", origin: "https://bot.example", today: "2026-09-30" });
    ok(!/Box EV/.test(tm.embeds[0].description) && !tm.components.flatMap((r) => r.components).some((c) => /^Open a/.test(c.label)), `a ${trove.ty} reply carries no box EV and no opener`);
  }
  // No match, nothing to suggest: the reply says how to ask.
  const nf = E.notFoundMessage(R, R.resolve("asdfgh"), "asdfgh", { help: "5234567890123" });
  ok(/<\/help:5234567890123>/.test(nf.embeds[0].description), "a dead-end no-match points at /help");
  const helpTxt = JSON.stringify(E.helpMessage());
  ok(/the card, big: its picture/.test(helpTxt) && /price chart, recent changes/.test(helpTxt), "help tells /card and /price apart");
}

// ── commands ─────────────────────────────────────────────────────────────
{
  const { COMMANDS } = await mod("discord/tools/commands.js");
  for (const c of COMMANDS) {
    if (c.type === 1) ok(/^[a-z0-9_-]{1,32}$/.test(c.name) && c.description.length >= 1 && c.description.length <= 100, `command /${c.name} name + description valid`);
    else ok(c.name.length <= 32 && !c.description, `context command ${c.name} valid`);
    const walk = (opts, where) => {
      ok((opts || []).length <= 25, `${where}: ≤25 options`);
      let optional = false;
      for (const o of opts || []) {
        ok(/^[a-z0-9_-]{1,32}$/.test(o.name) && o.description && o.description.length <= 100, `${where} option ${o.name} valid`);
        if (o.type !== 1) { if (o.required && optional) ok(false, `${where}: required option ${o.name} after an optional one`); if (!o.required) optional = true; }
        ok(!o.choices || (o.choices.length <= 25 && o.choices.every((ch) => ch.name.length <= 100)), `${where} option ${o.name} choices valid`);
        ok(!(o.choices && o.autocomplete), `${where} option ${o.name}: choices and autocomplete are exclusive`);
        if (o.options) walk(o.options, `${where} ${o.name}`);
      }
    };
    walk(c.options, c.name);
  }
}

// ── Kaylee (joke command): every pack she opens holds an Enchanted ───────
{
  const K = await mod("discord/src/kaylee.js");
  const st = K.kayleeStats();
  ok(/101\*\* packs opened/.test(st.embeds[0].description) && /13\*\* Enchanteds/.test(st.embeds[0].description), "kaylee stats: 101 packs, 13 enchanteds");
  ok(st.components[0].components[0].custom_id === K.KAYLEE_ID && K.isKayleeId(K.KAYLEE_ID), "kaylee button id round-trips");
  let bad = 0, empty = 0;
  for (let i = 0; i < 200; i++) {
    const m = K.kayleePack(R, index, "https://example.test");
    if (!m.embeds || !m.embeds.length) { empty++; continue; }
    if (!/Enchanted!/.test(m.embeds[0].description)) bad++;
    if (!/Kaylee opened/.test(m.embeds[0].title)) bad++;
    const ids = m.components.flatMap((r) => r.components).filter((c) => c.type === 2 && c.custom_id).map((c) => c.custom_id);
    if (ids.some((id) => id !== K.KAYLEE_ID)) bad++;
  }
  const named = K.kayleePack(R, index, "https://example.test", "Zaven *x*");
  ok(named.content === "Zaven \\*x\\* opened Kaylee's pack:", "kaylee pack names (and escapes) whoever pressed the button");
  ok(empty === 0 && bad === 0, `200 kaylee packs: all Enchanted, all hers (${empty} empty, ${bad} bad)`);
}

// ── 6. signatures ────────────────────────────────────────────────────────
{
  const { verifyDiscordRequest } = await mod("discord/src/verify.js");
  const kp = await webcrypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const pubHex = Buffer.from(await webcrypto.subtle.exportKey("raw", kp.publicKey)).toString("hex");
  const now = Date.now();
  const make = async (body, ts, tamper) => {
    const sig = Buffer.from(await webcrypto.subtle.sign("Ed25519", kp.privateKey, new TextEncoder().encode(ts + body))).toString("hex");
    return new Request("https://bot.example/interactions", { method: "POST", body: tamper ? body + " " : body,
      headers: { "x-signature-ed25519": sig, "x-signature-timestamp": ts } });
  };
  const ts = String(Math.floor(now / 1000));
  eq((await verifyDiscordRequest(await make('{"type":1}', ts), pubHex, now)).ok, true, "a correctly signed request verifies");
  eq((await verifyDiscordRequest(await make('{"type":1}', ts, true), pubHex, now)).ok, false, "a tampered body is refused");
  eq((await verifyDiscordRequest(await make('{"type":1}', String(Math.floor(now / 1000) - 3600)), pubHex, now)).ok, false, "an hour-old timestamp is refused");
  eq((await verifyDiscordRequest(new Request("https://x/", { method: "POST", body: "{}" }), pubHex, now)).ok, false, "an unsigned request is refused");
}

// ── interactions, end to end with a fake Discord + database ─────────────
{
  const { handleInteraction } = await mod("discord/src/interactions.js");
  const patches = [];
  const pending = [];
  const dbCalls = [];
  // A reply that uploads a picture is multipart; its JSON is payload_json.
  const bodyOf = (init) => (init.body instanceof FormData ? JSON.parse(init.body.get("payload_json")) : JSON.parse(init.body));
  const fakeDb = {
    hasService: false,
    async get(table, params) {
      if (table === "card_prices_latest") return [{ price_date: "2026-09-27" }];
      if (table === "graded_sales_rollup") return [];
      if (table === "raw_sales_rollup") return [];
      return [];
    },
    async all(table, params) {
      dbCalls.push({ table, params });
      if (table === "tournament_results_v") return [
        { tournament_id: "t1", tournament_name: "Live Event", event_date: "2026-09-26", tournament_format: "core", num_players: 64, place: "1st", place_rank: 1, player_name: "A", deck_id: "d1", deck_inks: ["Amber", "Emerald"], deck_visibility: "public" },
        { tournament_id: "t1", tournament_name: "Live Event", event_date: "2026-09-26", tournament_format: "core", num_players: 64, place: "2nd", place_rank: 2, player_name: "B", deck_id: "d2", deck_inks: ["Amber", "Amethyst"], deck_visibility: "public" },
      ];
      if (table === "prices_daily") return Array.from({ length: 60 }, (_, i) => ({ date: new Date(Date.UTC(2026, 6, 1) + i * 86400000).toISOString().slice(0, 10), low_price: 2, market_price: 3 + i / 100 }));
      return [];
    },
    async rpc() { return []; },
  };
  const deps = {
    R, index, db: fakeDb, origin: "https://bot.example", appId: "123",
    fetch: async (url, init) => { patches.push({ url, body: bodyOf(init), multipart: init.body instanceof FormData }); return new Response("{}"); },
    waitUntil: (p) => pending.push(p), log: () => {},
  };
  eq((await handleInteraction({ type: 1 }, deps)).type, 1, "PING -> PONG");
  const ac = await handleInteraction({ type: 4, data: { name: "price", options: [{ type: 3, name: "name", value: "mogli", focused: true }] } }, deps);
  ok(ac.type === 8 && ac.data.choices.length > 0 && ac.data.choices.length <= 25, "autocomplete answers with 1..25 choices");
  const r = await handleInteraction({ type: 2, token: "tok", application_id: "123", data: { type: 1, name: "price", options: [{ type: 3, name: "name", value: "mowgli" }] } }, deps);
  eq(r.type, 5, "/price defers");
  await Promise.all(pending.splice(0));
  ok(patches.length === 1 && /\/webhooks\/123\/tok\/messages\/@original$/.test(patches[0].url), "/price edits the deferred reply");
  const body = patches[0] && patches[0].body;
  ok(body && body.embeds && body.embeds[0] && /\*\*\$2\.00\*\* Low · \$3\.59 NM Market/.test(body.embeds[0].description), `/price shows the live price (${body && body.embeds[0] && body.embeds[0].description.split("\n").join(" | ")})`);
  ok(body && body.allowed_mentions && Array.isArray(body.allowed_mentions.parse) && !body.allowed_mentions.parse.length, "replies never ping anyone");
  checkMessage(body, "live /price");

  // a range button edits the same message with the new range
  patches.length = 0;
  dbCalls.length = 0;
  const key = R.cardKey(R.resolve("mowgli").printing, 0);
  const b = await handleInteraction({ type: 3, token: "t3", application_id: "123", data: { custom_id: E.rangeId("1y", "chart", key), component_type: 2 } }, deps);
  eq(b.type, 6, "a button defers an UPDATE, not a new message");
  await Promise.all(pending.splice(0));
  // The chart is drawn here and uploaded, so the range shows up as the window
  // of the history read that drew it, not in a URL.
  const yearAgo = Date.now() - 365 * 86400000;
  ok(patches[0] && patches[0].multipart && /^attachment:\/\/.+\.png$/.test(patches[0].body.embeds[0].image.url), "the 1Y button uploads the redrawn chart");
  // (Since 2026-11-18 the chart is drawn from the reply's own history read,
  // which reaches back past a year, rather than from a second read of exactly one.)
  ok(dbCalls.some((c) => c.table === "prices_daily" && /^gte\./.test(String(c.params.date)) && Date.parse(c.params.date.slice(4) + "T00:00:00Z") <= yearAgo + 2 * 86400000),
    "the 1Y button redraws the chart over one year of history");

  // "Look at a card" opens a NEW private reply, leaving the list where it is
  const look = await handleInteraction({ type: 3, token: "t13", application_id: "123", data: { custom_id: E.openId("card"), component_type: 3, values: [key] } }, deps);
  ok(look.type === 5 && look.data && look.data.flags === 64, "a card picked from a list opens as a new private reply");
  await Promise.all(pending.splice(0));
  // /set, /open and the pack buttons answer from the index, at once
  const sr = await handleInteraction({ type: 2, token: "t15", application_id: "123", data: { type: 1, name: "set", options: [{ type: 3, name: "set", value: "azurite" }] } }, deps);
  ok(sr.type === 4 && /Azurite Sea/.test(sr.data.embeds[0].title), "/set azurite answers at once");
  const op = await handleInteraction({ type: 2, token: "t16", application_id: "123", member: { user: { username: "sim" } }, data: { type: 1, name: "open", options: [{ type: 3, name: "set", value: "azurite" }] } }, deps);
  ok(op.type === 4 && /opened an Azurite Sea booster pack/.test(op.data.embeds[0].title), `/open answers at once (${op.data.embeds[0].title})`);
  const again = op.data.components[1].components.find((c) => c.label === "Open another pack");
  const op2 = await handleInteraction({ type: 3, token: "t17", application_id: "123", message: { flags: 64 }, data: { custom_id: again.custom_id, component_type: 2 } }, deps);
  ok(op2.type === 4 && op2.data.flags === 64, "Open another pack posts a new message, private when the first one was");
  // A booster box's price reply: "Set at a glance" answers from the index at
  // once, as a new message; "Open a box" opens 24 packs of THAT set.
  patches.length = 0;
  const bx = await handleInteraction({ type: 2, token: "t18", application_id: "123", data: { type: 1, name: "price", options: [{ type: 3, name: "name", value: "azurite sea box" }] } }, deps);
  eq(bx.type, 5, "/price of a box defers");
  await Promise.all(pending.splice(0));
  const boxRow = patches[0] && patches[0].body.components.flatMap((r) => r.components);
  const stBtn = boxRow && boxRow.find((c) => c.label === "Set at a glance");
  const obBtn = boxRow && boxRow.find((c) => c.label === "Open a box");
  ok(stBtn && obBtn, "a box reply carries Set at a glance + Open a box");
  const st = stBtn && await handleInteraction({ type: 3, token: "t19", application_id: "123", message: { flags: 0 }, data: { custom_id: stBtn.custom_id, component_type: 2 } }, deps);
  ok(st && st.type === 4 && /Azurite Sea/.test(st.data.embeds[0].title) && !st.data.flags, `Set at a glance answers at once with the set (${st && st.data.embeds[0].title})`);
  const ob = obBtn && await handleInteraction({ type: 3, token: "t19b", application_id: "123", message: { flags: 0 }, data: { custom_id: obBtn.custom_id, component_type: 2 } }, deps);
  ok(ob && ob.type === 4 && /opened an Azurite Sea booster box/i.test(ob.data.embeds[0].title), `Open a box opens a box of that set (${ob && ob.data.embeds[0].title})`);
  // /new asks the database for cards added since the index was built, so it
  // defers; if that read fails the reply still comes, from the index alone.
  patches.length = 0;
  const nw = await handleInteraction({ type: 2, token: "t20", application_id: "123", data: { type: 1, name: "new", options: [{ type: 5, name: "private", value: true }] } }, deps);
  ok(nw.type === 5 && nw.data.flags === 64, "/new defers, privately when asked");
  await Promise.all(pending.splice(0));
  ok(patches[0] && patches[0].body.embeds && patches[0].body.embeds[0].title, `/new edits in the reel (${patches[0] && patches[0].body.embeds && patches[0].body.embeds[0].title})`);
  patches.length = 0;
  {
    // /events is one command, two boards: the calendar (DLCs, CCQs, releases;
    // by region) with no place, the store board with one.
    const rows = [
      ...Array.from({ length: 20 }, (_, k) => ({ id: "d" + k, kind: "dlc", title: "DLC " + k, starts_on: `2099-0${1 + (k % 9)}-1${k % 10}`, location: "Hall · Springfield, IL 62701", country: k % 2 ? "US" : "FR" })),
      ...Array.from({ length: 25 }, (_, k) => ({ id: "q" + k, kind: "ccq", title: "CCQ " + k, starts_on: `2099-0${1 + (k % 9)}-2${k % 8}`, location: "Store · Paris", country: k % 2 ? "FR" : "US" })),
    ];
    const calDb = { ...fakeDb, async get(table, params) {
      if (table === "calendar_events") return rows;
      if (table === "lorcana_events") return [{ city: "Paris", state: null, country: "FR", latitude: 48.85, longitude: 2.35 }];
      return fakeDb.get(table, params);
    } };
    const cd = { ...deps, db: calDb };
    const last = async () => { await Promise.all(pending); return patches[patches.length - 1].body; };
    const ev = async (options, tok) => { await handleInteraction({ type: 2, token: tok, application_id: "123", data: { type: 1, name: "events", options } }, cd); return last(); };
    const click = async (custom_id, tok, values) => { await handleInteraction({ type: 3, token: tok, application_id: "123", message: { flags: 0 }, data: { custom_id, component_type: values ? 3 : 2, ...(values ? { values } : {}) } }, cd); return last(); };
    const names = (b) => b.embeds[0].fields.flatMap((f) => f.value.match(/(?:DLC|CCQ) \d+/g) || []);
    const s = (v) => ({ type: 3, name: "kind", value: v });
    let b = await ev([s("comp")], "ev1");
    eq(b.embeds[0].title, "Upcoming DLCs and CCQs", "/events kind:DLCs + CCQs, no place: the calendar");
    eq(b.embeds[0].description, "45 coming up · page 1 of 3", "/events DLCs + CCQs counts every one and pages them");
    const seen = [...names(b)];
    for (let p = 1; p < 3; p++) {
      const next = b.components[2].components.find((c) => /Next/.test(c.label));
      b = await click(next.custom_id, "ev-p" + p);
      seen.push(...names(b));
    }
    ok(seen.length === 45 && new Set(seen).size === 45, `Next walks through all 45 DLCs and CCQs once each (${seen.length}, ${new Set(seen).size} unique)`);
    b = await ev([s("comp"), { type: 3, name: "region", value: "eu" }], "ev2");
    ok(/Europe$/.test(b.embeds[0].title) && b.embeds[0].description === "Showing Europe: **22 of 45** DLCs and CCQs — pick **Everywhere** in Region for all.\n22 coming up · page 1 of 2", `/events region:Europe keeps Europe's 22 (${b.embeds[0].title} · ${b.embeds[0].description})`);
    b = await ev([s("dlc"), { type: 3, name: "near", value: "Paris FR" }], "ev3");
    ok(b.embeds[0].title === "Upcoming DLCs · Europe" && names(b).length === 10 && names(b).every((x) => /^DLC/.test(x)), `/events DLCs near Paris: Europe's DLCs (${b.embeds[0].title}, ${names(b).length})`);
    b = await ev([], "ev4");
    eq(b.embeds[0].title, "Coming up in Lorcana", "/events with nothing: everything coming up");
    b = await click(E.calendarId("r", { kind: "ccq", region: "all" }), "ev5", ["eu"]);
    ok(b.embeds[0].title === "Upcoming CCQs · Europe" && names(b).every((x) => /^CCQ/.test(x)), "the region menu narrows the CCQs");
    b = await ev([s("sc")], "ev6");
    ok(/add `near:`/.test(b.content) && !b.embeds.length, "/events Set Championships with no place asks for one");
  }
  const dbDown = { ...deps, db: { ...fakeDb, async get() { throw new Error("database down"); } } };
  await handleInteraction({ type: 2, token: "t21", application_id: "123", data: { type: 1, name: "new", options: [] } }, dbDown);
  await Promise.all(pending.splice(0));
  ok(patches[0] && patches[0].body.embeds && patches[0].body.embeds[0].title && !patches[0].body.content,
    "/new with the database down still answers, from the index");
  const ac2 = await handleInteraction({ type: 4, data: { name: "set", options: [{ type: 3, name: "set", value: "azur", focused: true }] } }, deps);
  ok(ac2.type === 8 && ac2.data.choices[0] && ac2.data.choices[0].value === "Azurite Sea", "a set option autocompletes set names");
  // /help's examples are private
  const ht = await handleInteraction({ type: 3, token: "t18", application_id: "123", data: { custom_id: E.helpTryId("set"), component_type: 2 } }, deps);
  ok(ht.type === 4 && ht.data.flags === 64 && /Example/.test(ht.data.content), "help's A set at a glance answers privately, saying it's an example");
  // Discord refusing a reply's shape (400) gets the same thing as plain text
  {
    const sent = [];
    // Discord refuses every shape that carries embeds (the upload, then the
    // same reply with the chart as a link); the plain text still arrives.
    const d400 = { ...deps, fetch: async (url, init) => { const bd = bodyOf(init); sent.push(bd); return new Response("{}", { status: bd.embeds && bd.embeds.length ? 400 : 200 }); } };
    await handleInteraction({ type: 2, token: "t19", application_id: "123", data: { type: 1, name: "price", options: [{ type: 3, name: "name", value: "mowgli" }] } }, d400);
    await Promise.all(pending.splice(0));
    const last = sent[sent.length - 1];
    ok(sent.length === 3 && last.content && !last.embeds.length && /Mowgli/.test(last.content), "a reply Discord refuses is re-sent as plain text");
  }
  // A rate limit, an outage or a dropped connection gets ONE more try; without
  // it the asker is left on "thinking…". Discord's own verdicts are not retried.
  {
    const runWith = async (token, fetchImpl) => {
      const waits = [];
      const d = { ...deps, fetch: fetchImpl, sleep: async (ms) => { waits.push(ms); } };
      await handleInteraction({ type: 2, token, application_id: "123", data: { type: 1, name: "set", options: [] } }, d);
      await handleInteraction({ type: 2, token, application_id: "123", data: { type: 1, name: "meta", options: [] } }, d);
      await Promise.all(pending.splice(0));
      return waits;
    };
    let n = 0;
    let waits = await runWith("t30", async () => (++n === 1
      ? new Response(JSON.stringify({ retry_after: 0.4 }), { status: 429 })
      : new Response("{}", { status: 200 })));
    ok(n === 2 && waits.length === 1 && waits[0] === 400, `a 429 is retried once, after Discord's retry_after (${n} sends, waited ${waits})`);
    n = 0;
    waits = await runWith("t31", async () => (++n === 1
      ? new Response(JSON.stringify({ retry_after: 600 }), { status: 429 })
      : new Response("{}", { status: 200 })));
    ok(waits[0] <= 2500, `a long retry_after is capped so the Worker is not held open (${waits[0]})`);
    n = 0;
    await runWith("t32", async () => { if (++n === 1) throw new Error("socket closed"); return new Response("{}", { status: 200 }); });
    ok(n === 2, `a thrown fetch is caught and retried, not left unhandled (${n})`);
    n = 0;
    waits = await runWith("t33", async () => { n++; return new Response("{}", { status: 403 }); });
    ok(waits.length === 0, "a 403 is Discord's answer and is not retried");
    n = 0;
    await runWith("t34", async () => { n++; return new Response("{}", { status: 503 }); });
    ok(n <= 4, `an outage that outlasts the retry stops instead of looping (${n} sends)`);
  }

  // /meta reads the top cuts once and leads with the ink pairs
  patches.length = 0;
  dbCalls.length = 0;
  const mr = await handleInteraction({ type: 2, token: "t22", application_id: "123", data: { type: 1, name: "meta", options: [] } }, deps);
  eq(mr.type, 5, "/meta defers");
  await Promise.all(pending.splice(0));
  const mread = dbCalls.find((c) => c.table === "tournament_results_v");
  ok(mread && mread.params.place_rank === "lte.8" && /^gte\.\d{4}-\d\d-\d\d$/.test(mread.params.event_date), "/meta reads every top-8 deck in its window, in one read");
  ok(patches[0] && patches[0].body.embeds && /ink pairs/.test(patches[0].body.embeds[0].title), "/meta leads with the ink-pair breakdown");
  checkMessage(patches[0].body, "live /meta");

  // /reports send: the stored report, posted where it was asked for
  {
    const stored = { cadence: "weekly", price_date: "2026-09-28", embeds: [
      { title: "Weekly movers", description: "x", image: { url: "https://umwqowkiatjjltologrd.supabase.co/storage/v1/object/public/discord-reports/weekly/2026-09-28/market.png" } },
      { author: { name: "CHASE" }, description: "y", thumbnail: { url: "https://tcgplayer-cdn.tcgplayer.com/product/1_in_1000x1000.jpg" }, footer: { text: "packs.ink · " + E.AFFILIATE_NOTE } }] };
    const asked = [];
    const svcDb = { ...fakeDb, hasService: true, async getService(table, params) { asked.push({ table, params }); return table === "discord_report_latest" && params.cadence === "eq.weekly" ? [stored] : []; } };
    const sendDeps = { ...deps, db: svcDb, fetch: async (url, init) => {
      if (/supabase\.co\/storage/.test(String(url))) return new Response(new Uint8Array([137, 80, 78, 71]), { status: 200 });
      patches.push({ url, body: bodyOf(init), multipart: init.body instanceof FormData, form: init.body instanceof FormData ? init.body : null });
      return new Response("{}");
    } };
    const manager = { guild_id: "1", channel_id: "2", member: { permissions: String(1 << 5), user: { id: "9" } } };
    patches.length = 0;
    const sr1 = await handleInteraction({ type: 2, token: "t23", application_id: "123", ...manager,
      data: { type: 1, name: "reports", options: [{ type: 1, name: "send", options: [{ type: 3, name: "report", value: "weekly" }] }] } }, sendDeps);
    ok(sr1.type === 5 && !(sr1.data && sr1.data.flags), "/reports send defers a PUBLIC reply — the report is the post");
    await Promise.all(pending.splice(0));
    ok(asked[0] && asked[0].table === "discord_report_latest" && asked[0].params.cadence === "eq.weekly", "/reports send reads the stored weekly report");
    const sp = patches[0];
    ok(sp && sp.multipart && sp.body.embeds[0].image.url === "attachment://packs-ink-0.png", "/reports send uploads the stored picture with the reply");
    ok(sp && sp.body.embeds[1].thumbnail.url.startsWith("https://tcgplayer-cdn"), "a TCGplayer thumbnail stays a link");
    checkMessage(sp.body, "live /reports send");
    patches.length = 0;
    await handleInteraction({ type: 2, token: "t24", application_id: "123", ...manager,
      data: { type: 1, name: "reports", options: [{ type: 1, name: "send", options: [] }] } }, sendDeps);
    await Promise.all(pending.splice(0));
    ok(patches[0] && /no daily report yet/.test(patches[0].body.content), "/reports send with nothing stored says when one will be");
    const missing = { ...sendDeps, db: { ...svcDb, async getService() { const e = new Error("gone"); e.status = 404; e.code = "PGRST205"; throw e; } } };
    patches.length = 0;
    await handleInteraction({ type: 2, token: "t25", application_id: "123", ...manager,
      data: { type: 1, name: "reports", options: [{ type: 1, name: "send", options: [] }] } }, missing);
    await Promise.all(pending.splice(0));
    ok(patches[0] && /isn't switched on/.test(patches[0].body.content), "/reports send before migration 175 says it isn't switched on");
    const nope = await handleInteraction({ type: 2, token: "t26", application_id: "123", guild_id: "1", channel_id: "2", member: { permissions: "0", user: { id: "9" } },
      data: { type: 1, name: "reports", options: [{ type: 1, name: "send", options: [] }] } }, sendDeps);
    ok(nope.type === 4 && nope.data.flags === 64 && /manage this server/.test(nope.data.content), "/reports send refuses a non-manager privately, at once");
    const retired = await handleInteraction({ type: 2, token: "t27", application_id: "123", data: { type: 1, name: "trade", options: [] } }, deps);
    ok(retired.type === 4 && /Unknown command/.test(retired.data.content), "a retired command answers, rather than hanging");
  }

  // reports refuses someone who can't manage the server
  patches.length = 0;
  await handleInteraction({ type: 2, token: "t4", application_id: "123", guild_id: "1", channel_id: "2", member: { permissions: "0", user: { id: "9" } },
    data: { type: 1, name: "reports", options: [{ type: 1, name: "daily", options: [] }] } }, deps);
  await Promise.all(pending.splice(0));
  ok(patches[0] && /manage this server/.test(patches[0].body.content), "/reports refuses a member without Manage Server");
}

// ── 9. our own pictures go WITH the reply, uploaded — not linked ─────────
// Discord dropped the site tile from the FIRST edit of a deferred /card reply
// (2026-09-29, Broken Pod) and showed it on every later edit. A picture that is
// one of the Worker's own files is therefore read from the asset store and
// uploaded with the edit. Silent both ways: a link that should have been an
// upload is a card with no picture, and an upload that is refused must still
// leave the person a reply.
{
  const I = await mod("discord/src/interactions.js");
  const E = await mod("discord/src/embeds.js");
  const { tileFile } = await mod("discord/src/tile.js");
  const O = "https://bot.example";

  eq(I.ownFilePath(O + "/tile/crd_abc-n.webp?d=2026-09-29", O), "/tile/crd_abc-n.webp", "a tile URL is one of our files");
  eq(I.ownFilePath(O + "/art/crd_abc.webp?v=1a2b3c4d", O), "/art/crd_abc.webp", "baked art is one of our files");
  eq(I.ownFilePath(O + "/chart/p/1/N/3m.png?d=2026-09-29", O), null, "a chart stays a link (drawn on request)");
  eq(I.ownFilePath("https://tcgplayer-cdn.tcgplayer.com/product/1_in_1000x1000.jpg", O), null, "TCGplayer's photo stays a link");
  eq(I.ownFilePath("https://evil.example/tile/x.webp", O), null, "another host's /tile/ is not ours");
  eq(I.ownFilePath(O + "/tile/../x.webp", O), null, "a dot-segment is refused");
  eq(I.ownFilePath(O + "/tile/a/b.webp", O), null, "a nested path is refused");
  eq(String(I.ownChartUrl(O + "/chart/p/1/N/3m.png?d=2026-09-29&r=x", O)), O + "/chart/p/1/N/3m.png?d=2026-09-29&r=x", "a chart URL is ours to draw, query and all");
  eq(I.ownChartUrl(O + "/tile/crd_abc-n.webp", O), null, "a tile is not a chart");
  eq(I.ownChartUrl("https://evil.example/chart/p/1/N/3m.png", O), null, "another host's /chart/ is not ours");

  const withTile = index.cards.flatMap((c) => c.p.filter((p) => p.tl && !p.raw).map((p) => ({ c, p })));
  const pick = withTile.find(({ p }) => p.f.some((f) => f[0] === p.tl[0] && f[1] && !f[6]));
  ok(!!pick, "the fixture has a priced printing with a drawn tile");
  if (pick) {
    const fi = pick.p.f.findIndex((f) => f[0] === pick.p.tl[0]);
    const key = R.cardKey(pick.p, fi);
    const tilePath = "/tile/" + tileFile(pick.p.id, pick.p.tl[0]);
    const nullDb = { hasService: false, async get() { return []; }, async all() { return []; }, async rpc() { return []; } };
    const decode = async (init) => {
      if (init.body instanceof FormData) {
        const files = [];
        for (const [k, v] of init.body.entries()) if (k.startsWith("files[")) files.push({ field: k, name: v.name, type: v.type, size: v.size });
        return { multipart: true, body: JSON.parse(init.body.get("payload_json")), files, ctype: init.headers && init.headers["Content-Type"] };
      }
      return { multipart: false, body: JSON.parse(init.body), files: [] };
    };
    const run = async (it, { status = () => 200, assets } = {}) => {
      const sent = [], pending = [], asked = [];
      const deps = {
        R, index, db: nullDb, origin: O, appId: "123",
        assets: assets === undefined ? { fetch: async (req) => { asked.push(new URL(req.url).pathname); return new Response(new Uint8Array([82, 73, 70, 70]), { headers: { "content-type": "image/webp" } }); } } : assets,
        fetch: async (url, init) => { const d = await decode(init); sent.push({ url, method: init.method, ...d }); return new Response("{}", { status: status(sent.length, d) }); },
        waitUntil: (p) => pending.push(p), log: () => {},
      };
      const r = await I.handleInteraction(it, deps);
      await Promise.all(pending.splice(0));
      return { r, sent, asked };
    };
    const cardCmd = { type: 2, token: "tk", application_id: "123", data: { type: 1, name: "card", options: [{ type: 3, name: "name", value: key }] } };

    // The first reply to /card: the tile goes up with the edit.
    const a = await run(cardCmd);
    eq(a.r.type, 5, "/card defers");
    const s0 = a.sent[0] || {};
    ok(a.sent.length === 1 && s0.multipart && s0.method === "PATCH" && /\/messages\/@original$/.test(s0.url), "/card's first reply is ONE multipart edit of the deferred message");
    ok(!s0.ctype, "a multipart edit leaves Content-Type to the runtime (it carries the boundary)");
    eq(a.asked[0], tilePath, "the Worker reads the tile from its own asset store");
    // /card answers in Components V2 (layout.js): the tile is a media gallery item.
    const c0 = s0.body && s0.body.components && s0.body.components.find((c) => c.type === 17);
    const g0 = c0 && c0.components.find((c) => c.type === 12);
    ok(s0.body && s0.body.flags === 32768 && !s0.body.embeds && !s0.body.content && c0, "/card is a Components V2 message: one container, no embed");
    eq(g0 && g0.items[0].media.url, "attachment://packs-ink-0.webp", "the card picture points at the uploaded file, not a URL Discord would have to fetch");
    ok(c0 && c0.components[0].type === 10 && /^### \[/.test(c0.components[0].content) && c0.components.some((c) => c.type === 1),
      "the title, text and the reply's buttons are inside the container");
    ok(s0.files && s0.files.length === 1 && s0.files[0].name === "packs-ink-0.webp" && s0.files[0].type === "image/webp" && s0.files[0].size === 4 && s0.files[0].field === "files[0]",
      "the file rides along as files[0], named as the embed references it");
    eq(JSON.stringify(s0.body && s0.body.attachments), JSON.stringify([{ id: 0, filename: "packs-ink-0.webp" }]), "attachments declares exactly the uploaded file");
    ok(s0.body && s0.body.allowed_mentions && !s0.body.allowed_mentions.parse.length, "an upload still never pings anyone");
    ok(c0 && c0.components.filter((c) => c.type === 1).length > 0, "an upload keeps the reply's buttons");

    // layout.js: /price stays an embed; a button keeps its message's layout.
    const pr = await run({ ...cardCmd, data: { ...cardCmd.data, name: "price" } });
    ok(pr.sent[0] && pr.sent[0].body.embeds && pr.sent[0].body.embeds[0] && !pr.sent[0].body.flags, "/price stays an embed");
    const L = await mod("discord/src/layout.js");
    eq(L.layoutOfMessage({ flags: 64 | 32768 }), "big", "a V2 message's buttons keep it V2");
    eq(L.layoutOfMessage({ flags: 64, embeds: [{ title: "x" }] }), "embed", "an embed reply's buttons keep it an embed");
    eq(L.applyLayout({ content: "x", embeds: [] }, "big").content, "x", "a reply with no embed is left alone");
    const noted = L.toComponentsV2({ content: "Example: `/card mowgli`", embeds: [{ title: "T", description: "d" }], components: [] });
    ok(noted.components[0].type === 10 && /Example/.test(noted.components[0].content) && noted.components[1].type === 17, "a note above the reply becomes its own text block");
    const bigBtn = await run({ type: 3, token: "tk9", application_id: "123", message: { flags: 32768 }, data: { custom_id: E.rangeId("3m", "chart", key), component_type: 2 } });
    ok(bigBtn.sent[0] && bigBtn.sent[0].body.flags === 32768, "Price chart on a /card reply answers in V2");

    // Switching to the chart uploads the CHART, drawn here by the chart route,
    // and its attachments list names only it, so the tile is dropped.
    const b = await run({ type: 3, token: "tk2", application_id: "123", data: { custom_id: E.rangeId("3m", "chart", key), component_type: 2 } });
    const s1 = b.sent[0] || {};
    ok(b.sent.length === 1 && s1.multipart, "the chart view is one multipart edit");
    eq(s1.body && s1.body.embeds[0].image && s1.body.embeds[0].image.url, "attachment://packs-ink-0.png", "the chart is uploaded, not linked");
    ok(s1.files && s1.files.length === 1 && s1.files[0].type === "image/png" && s1.files[0].size > 1000, "the uploaded chart is a real PNG");
    eq(JSON.stringify(s1.body && s1.body.attachments), JSON.stringify([{ id: 0, filename: "packs-ink-0.png" }]), "the chart edit's attachments name only the chart, which drops the tile");
    ok(!b.asked.length, "the chart is drawn, not read from the asset store");

    // The chart's database read fails: the chart keeps its link, the reply still goes.
    const failDb = { hasService: false, async get() { return []; }, async all() { throw new Error("57014 statement timeout"); }, async rpc() { return []; } };
    const cf = await (async () => {
      const sent = [], pending = [];
      const deps = { R, index, db: failDb, origin: O, appId: "123", assets: null,
        fetch: async (url, init) => { sent.push(await decode(init)); return new Response("{}"); },
        waitUntil: (p) => pending.push(p), log: () => {} };
      await I.handleInteraction({ type: 3, token: "tk4", application_id: "123", data: { custom_id: E.rangeId("3m", "chart", key), component_type: 2 } }, deps);
      await Promise.all(pending.splice(0));
      return sent;
    })();
    ok(cf.length === 1 && !cf[0].multipart && /\/chart\/p\//.test(cf[0].body.embeds[0].image.url), "a chart that can't be drawn here keeps its link, and the reply still goes");

    // Back to the card image: uploaded again.
    const c = await run({ type: 3, token: "tk3", application_id: "123", data: { custom_id: E.rangeId("3m", "card", key), component_type: 2 } });
    ok(c.sent[0] && c.sent[0].multipart && c.sent[0].body.embeds[0].image.url === "attachment://packs-ink-0.webp", "the Card image button uploads the tile again");

    // Discord refuses the upload: the reply goes again as it used to, with the link.
    const d = await run(cardCmd, { status: (n, dd) => (dd.multipart ? 400 : 200) });
    ok(d.sent.length === 2 && d.sent[0].multipart && !d.sent[1].multipart, "a refused upload is retried once without it");
    ok(d.sent[1] && d.sent[1].body.embeds[0].image.url.startsWith(O + tilePath + "?"), "the retry carries the tile as a link, as before uploads existed");
    ok(d.sent[1] && d.sent[1].body.embeds.length === 1 && !d.sent[1].body.content, "the retry is the full card, not the plain-text fallback");

    // Even a non-400 refusal of the upload gets the linked retry.
    const d5 = await run(cardCmd, { status: (n, dd) => (dd.multipart ? 413 : 200) });
    ok(d5.sent.length === 2 && !d5.sent[1].multipart, "an upload refused as too large is retried as a link");

    // Upload refused AND the linked reply refused: the plain-text fallback still comes.
    const f = await run(cardCmd, { status: (n) => (n < 3 ? 400 : 200) });
    ok(f.sent.length === 3 && f.sent[2].body.content && !f.sent[2].body.embeds.length, "when both are refused, the plain-text fallback still answers");

    // The asset store can't produce the file: nothing to upload, the link stands.
    // (A /card reply is V2: its picture is the media gallery's.)
    const picUrl = (b) => (b.embeds && b.embeds[0] && b.embeds[0].image ? b.embeds[0].image.url
      : ((((b.components || []).find((c) => c.type === 17) || {}).components || []).find((c) => c.type === 12) || { items: [{ media: {} }] }).items[0].media.url) || "";
    const g = await run(cardCmd, { assets: { fetch: async () => new Response("nope", { status: 404 }) } });
    ok(g.sent.length === 1 && !g.sent[0].multipart && picUrl(g.sent[0].body).startsWith(O + tilePath), "a tile missing from the asset store falls back to the link");
    const g2 = await run(cardCmd, { assets: { fetch: async () => { throw new Error("boom"); } } });
    ok(g2.sent.length === 1 && !g2.sent[0].multipart, "an asset store that throws falls back to the link");

    // No binding at all (an older deploy config): exactly the old behaviour.
    const h = await run(cardCmd, { assets: null });
    ok(h.sent.length === 1 && !h.sent[0].multipart && picUrl(h.sent[0].body).startsWith(O + tilePath), "without an asset binding the tile is linked, as before");
  }

  // withUploads directly: thumbnails too, several embeds, a cap of ten files.
  const assets = { fetch: async () => new Response(new Uint8Array([1]), { headers: { "content-type": "image/webp" } }) };
  const many = { embeds: Array.from({ length: 12 }, (_, i) => ({ title: "x" + i, image: { url: `${O}/art/c${i}.webp?v=1` } })) };
  const up = await I.withUploads(many, { assets, origin: O });
  eq(up && up.files.length, 10, "at most ten files ride along (Discord's limit)");
  ok(up && up.body.embeds[10].image.url.startsWith(O + "/art/"), "a picture past the tenth stays a link");
  const mixed = await I.withUploads({ embeds: [{ thumbnail: { url: O + "/art/a.webp?v=1" }, image: { url: O + "/chart/p/1/N/3m.png?d=x" } }] }, { assets, origin: O });
  ok(mixed && mixed.body.embeds[0].thumbnail.url === "attachment://packs-ink-0.webp" && /\/chart\//.test(mixed.body.embeds[0].image.url), "without a database, a chart beside an uploaded thumbnail stays a link");
  const rowsDb = { async all() { return Array.from({ length: 30 }, (_, i) => ({ date: new Date(Date.UTC(2026, 7, 1) + i * 864e5).toISOString().slice(0, 10), low_price: 1, market_price: 2 + i / 50 })); }, async get() { return []; } };
  const both = await I.withUploads({ embeds: [{ thumbnail: { url: O + "/art/a.webp?v=1" }, image: { url: O + "/chart/p/1/N/3m.png?d=x" } }] }, { assets, db: rowsDb, origin: O });
  ok(both && both.files.length === 2 && both.body.embeds[0].image.url === "attachment://packs-ink-0.png" && both.files[0].type === "image/png" && both.body.embeds[0].thumbnail.url === "attachment://packs-ink-1.webp", "with a database, the chart is drawn and uploaded beside the thumbnail");
  eq(await I.withUploads({ embeds: [{ image: { url: "https://tcgplayer-cdn.tcgplayer.com/product/1_in_1000x1000.jpg" } }] }, { assets, origin: O }), null, "nothing of ours in the reply → no upload");
  eq(await I.withUploads({ content: "hi" }, { assets, origin: O }), null, "a reply with no embeds uploads nothing");
  ok(many.embeds[0].image.url.startsWith(O), "withUploads never mutates the payload it was handed");
}

// ── 10. review fixes (2026-10-06) ───────────────────────────────────────
// Each block names the reply it kept from going out wrong.
{
  // A Challenge Promo (C1) card that exists only as the Top Prize foil carries
  // a pid-less, unpriced non-foil placeholder FIRST (the index sorts non-foil
  // first). "/card let it go c1" opened on it: "Prize Wall · No TCGplayer price
  // yet", and two mislabelled non-foil PSA 10 sales ($75) for a ~$5,000 slab.
  const lig = card("let it go c1");
  const ligF = lig && lig.printing.f[lig.fi];
  ok(lig && /\(C1\)/.test(R.sets[lig.printing.s].n) && ligF && ligF[1] != null && ligF[0] !== "N",
    `"let it go c1" opens on the listed Top Prize foil, not the placeholder (${JSON.stringify(ligF)})`);
  if (lig) {
    const bare = R.resolve("c|" + lig.printing.id);
    eq(bare.kind === "card" && bare.fi, lig.fi, "a key with no finish opens on the same listed finish");
    const sg = R.suggest("let it go c1", 10).find((s) => s.kind === "card" && s.p.id === lig.printing.id);
    ok(sg && sg.value.endsWith("|" + ligF[0]), `the C1 suggestion hands back the listed finish (${sg && sg.value})`);
  }
  // Everywhere: when ANY finish of a printing is listed or priced, the default
  // one is; and a card whose non-foil is real still opens on its non-foil.
  let checked = 0;
  const bad = [];
  for (const c of index.cards) for (const p of c.p) {
    const real = (f) => f[1] != null || f[4] != null || f[5] != null;
    if (!p.f.some(real)) continue;
    const r = R.resolve("c|" + p.id);
    checked++;
    if (r.kind !== "card" || !real(r.printing.f[r.fi]) || (real(p.f[0]) && r.fi !== 0)) bad.push(p.id);
  }
  ok(checked > 100 && !bad.length, `every listed printing opens on a listed finish, non-foil first when it is real (${checked} checked, bad: ${bad.slice(0, 3)})`);

  // "Top Prize" / "Prize Wall" name a Challenge Promo VERSION, not just a
  // finish: as plain foil words "let it go top prize" landed on The First
  // Chapter's cold foil.
  const finOf = (q) => { const r = card(q); return r ? { set: R.sets[r.printing.s].n, label: r.printing.f[r.fi][3], notes: r.notes } : {}; };
  for (const [q, label] of [["let it go top prize", "Top Prize"], ["cinderella stouthearted top prize", "Top Prize"], ["cinderella prize wall", "Prize Wall"]]) {
    const got = finOf(q);
    ok(/\(C1\)/.test(got.set || "") && got.label === label, `"${q}" is the Challenge Promo's ${label} (${got.set} · ${got.label})`);
  }
  const plain = finOf("mowgli top prize");
  ok(plain.label !== "Top Prize" && (plain.notes || []).some((n) => /No Top Prize printing/.test(n)), "a card with no Top Prize says so instead of pretending");
  const sgTop = R.suggest("cinderella top prize", 10).filter((s) => s.kind === "card");
  ok(sgTop.length && sgTop.every((s) => s.p.f[s.fi][3] === "Top Prize"), "suggestions for a named finish offer only that version");
  eq(finOf("elsa spirit of winter foil").label === "Top Prize", false, "a plain foil word is still just a finish");
}
{
  // ⚠ /events in a busy metro: each list stopped at 1,000 characters and THEN
  // added "…and N more stores within 100 mi", up to ~1,037 — over Discord's
  // 1,024 for a field, which gets the whole reply refused. Swept over line
  // lengths so some length lands right at the old edge.
  const place = { city: "Chicago", state: "IL", lat: 41.8781, lng: -87.6298 };
  let worst = 0;
  for (let nameLen = 8; nameLen <= 48; nameLen++) {
    const nm = (i) => (`Store ${i} ` + "x".repeat(60)).slice(0, nameLen);
    const other = Array.from({ length: 150 }, (_, i) => ({ next_start: "2026-10-04T17:00:00Z", store_id: i, store_name: nm(i), name: "Weekly", kind: "other",
      distance_mi: i, dow: (i % 7), local_time: "18:00", gameplay_format: "Core Constructed", occurrences: [{ event_id: 1000000 + i }] }));
    const sc = Array.from({ length: 150 }, (_, i) => ({ next_start: `2026-11-${String(1 + (i % 28)).padStart(2, "0")}T17:00:00Z`, store_name: nm(i), kind: "sc",
      distance_mi: i, gameplay_format: "Core Constructed", occurrences: [{ event_id: 2000000 + i, start_datetime: "2026-11-04T17:00:00Z", registered_user_count: 12, capacity: 32, cost_cents: 2500, currency: "USD" }] }));
    for (const k of ["all", "sc", "other"]) {
      const m = E.eventsMessage({ place, byKind: { sc, prerelease: [], other }, radius: 100, kind: k, query: "60614" });
      for (const f of m.embeds[0].fields) worst = Math.max(worst, f.value.length);
    }
  }
  ok(worst <= 1024, `/events never builds a field over Discord's 1,024 (longest ${worst})`);

  // ⚠ /meta's three embeds together: long event names, deck links and the ten
  // most-played cards' affiliate links passed Discord's 6,000-character cap,
  // and the whole reply was refused. Player and deck names full of markdown
  // characters double in length when escaped ("[OSA] Moluk_x").
  const longRow = (k) => ({ place: "Top 8", place_rank: k, player_name: "[_]".repeat(14) + k, deck_id: "d" + k,
    deck_name: "[*]".repeat(20), deck_inks: ["Amber", "Amethyst"], deck_visibility: "unlisted", deck_share_token: "t".repeat(22) });
  const busy = { decks: 64, events: 8, sinceSet: "Attack of the Vine!", from: "2026-07-17",
    breakdown: Array.from({ length: 8 }, (_, k) => ({ key: "Amber/Amethyst" + k, inks: ["Amber", "Amethyst"], n: 20 - k, t4: 4, wins: 2 })),
    recent: Array.from({ length: 3 }, (_, k) => ({ id: "t" + k, name: "Disney Lorcana Challenge ".repeat(12) + k, date: "2026-09-12", players: 900, format: "core",
      top: [1, 2, 3, 4].map(longRow) })) };
  const mm = E.metaMessage({ R, index, meta: busy });
  const tot = mm.embeds.reduce((n, e) => n + (e.title || "").length + (e.description || "").length + ((e.footer && e.footer.text) || "").length +
    (e.fields || []).reduce((k, f) => k + f.name.length + f.value.length, 0), 0);
  ok(tot <= 6000, `/meta stays under Discord's 6,000 characters with long names (${tot})`);
  ok(mm.embeds[2].fields && mm.embeds[2].fields.length >= 1 && /\[[^\]]+\]\(https?:/.test(mm.embeds[1].description), "/meta still carries its events and its card list");
  checkMessage(mm, "meta, long names");
}
{
  // ⚠ A /card (Components V2) that Discord refuses gets the embed retry even
  // when nothing was uploaded; it used to drop straight to plain text and lose
  // the picture.
  const { handleInteraction } = await mod("discord/src/interactions.js");
  const sent = [], pending = [];
  const nullDb = { hasService: false, async get() { return []; }, async all() { return []; }, async rpc() { return []; } };
  await handleInteraction({ type: 2, token: "v2", application_id: "123", data: { type: 1, name: "card", options: [{ type: 3, name: "name", value: "mowgli" }] } },
    { R, index, db: nullDb, origin: "https://bot.example", appId: "123", assets: null, log: () => {},
      fetch: async (u, init) => { const b = init.body instanceof FormData ? JSON.parse(init.body.get("payload_json")) : JSON.parse(init.body); sent.push({ b, multipart: init.body instanceof FormData });
        return new Response("{}", { status: b.flags === 32768 ? 400 : 200 }); },
      waitUntil: (p) => pending.push(p) });
  await Promise.all(pending.splice(0));
  ok(sent.length === 2 && !sent[0].multipart && sent[0].b.flags === 32768 && sent[1].b.embeds && sent[1].b.embeds[0] && !sent[1].b.flags && !sent[1].b.content,
    `a refused V2 /card with nothing uploaded is retried as the embed, not plain text (${sent.map((s) => (s.b.flags ? "V2" : s.b.embeds && s.b.embeds.length ? "embed" : "text")).join(" -> ")})`);
}
{
  // ⚠ What somebody typed is echoed in PUBLIC replies. Unescaped, "[free
  // packs](https://…)" became a link the bot posted, and **…** bold text.
  const { handleInteraction } = await mod("discord/src/interactions.js");
  const evil = "[free](https://evil.example) **x** `y";
  // Markdown that would render: outside code spans (escaped backticks aside),
  // an unescaped link or bold.
  const live = (s) => { const t = String(s).replace(/\\`/g, "").replace(/`[^`]*`/g, ""); return /(^|[^\\])\[free\]\(https:\/\/e/.test(t) || /(^|[^\\])\*\*x/.test(t); };
  const nf = E.notFoundMessage(R, R.resolve(evil), evil, {});
  ok(!live(nf.embeds[0].description) && nf.embeds[0].description.includes("\\[free\\]"), `"No card matched" escapes the query (${nf.embeds[0].description.split("\n")[0]})`);
  const dn = E.notFoundMessage(R, { kind: "none", dimsOnly: true, suggestions: [] }, "ench **x** [free](https://e.x)", {});
  ok(!live(dn.embeds[0].description), `the "narrows it down" line escapes the query (${dn.embeds[0].description.split("\n")[0]})`);
  // Inside the example's code span a backtick would close it early.
  const dt1 = E.notFoundMessage(R, { kind: "none", dimsOnly: true, suggestions: [] }, "e`", {});
  ok(dt1.embeds[0].description.includes("`elsa e'`"), `a backtick never closes the example's code span (${dt1.embeds[0].description.split("\n")[0]})`);
  const res = R.resolve("mogli");
  const cm = E.cardMessage({ R, res, price: null, graded: [], raw: null, range: "3m", origin: "https://bot.example", inkColors: index.inkColors,
    playSet: index.playSet, gradedTarget: { cardId: res.printing.id, bucket: "" }, query: "mogli " + evil });
  ok(res.corrected && /Closest match/.test(cm.embeds[0].description) && !live(cm.embeds[0].description), "\"Closest match for …\" escapes the query");
  const ns = await handleInteraction({ type: 2, token: "ns", application_id: "123", data: { type: 1, name: "set", options: [{ type: 3, name: "set", value: evil }] } },
    { R, index, db: { async get() { return []; }, async all() { return []; } }, origin: "https://bot.example", appId: "123", log: () => {}, fetch: async () => new Response("{}"), waitUntil: () => {} });
  ok(ns.type === 4 && /No set called/.test(ns.data.content) && !live(ns.data.content), `"No set called …" escapes the name (${ns.data && ns.data.content})`);
}
{
  // Graded tiers follow the SITE's split rule (gradedSplitTiers): a card's
  // sales split by printing only when the catalog carries two printings. The
  // shapes below are the live rollup's (2026-10-06).
  const D = await mod("discord/src/data.js");
  const byId = (id) => { for (const c of index.cards) for (const p of c.p) if (p.id === id) return { c, p }; return null; };
  const roll = (id, rows) => rows.map(([printing, grade, sale_count, last_sold_price]) =>
    ({ card_id: id, printing, grader: "PSA", grade: String(grade), sale_count, last_sold_price, avg_last_5: last_sold_price, last_sold_date: "2026-09-01" }));
  const tierOf = (rows, g) => rows.find((r) => String(r.grade) === String(g));
  const cat = (c, id) => (typeof D.catalogBucketsFor === "function" ? D.catalogBucketsFor(c, id) : undefined);
  const chartB = (...a) => (typeof D.gradedChartBucket === "function" ? D.gradedChartBucket(...a) : "missing");

  // ⚠ A foil-only Challenge Promo is ONE market. Invited to the Ball's only
  // PSA 9 sales are three mislabelled "Non-Foil": reading the curated split
  // flag alone dropped the tier from the card altogether.
  const lig = card("let it go c1");
  if (lig) {
    const { c, p } = byId(lig.printing.id);
    const gt = D.gradedTarget(p, p.f[lig.fi][0]);
    const catalog = cat(c, gt.cardId);
    eq(catalog && catalog.get(gt.cardId) && catalog.get(gt.cardId).size, 1, "the pid-less placeholder does not make a foil-only C1 card two-sided");
    const itb = roll(gt.cardId, [["Foil", 10, 1, 6006.86], ["Non-Foil", 10, 10, 3000], ["Unknown", 10, 2, 5999], ["Non-Foil", 9, 3, 1547]]);
    const got = D.gradedRowsFor(itb, gt, catalog);
    eq(tierOf(got, 10) && tierOf(got, 10).last_sold_price, 6006.86, "foil-only C1: PSA 10 is the card's own Foil row");
    eq(tierOf(got, 9) && tierOf(got, 9).last_sold_price, 1547, "foil-only C1: a tier with only mislabelled Non-Foil sales still shows");
    eq(chartB(itb, gt, catalog, { grader: "PSA", grade: "10" }), "", "foil-only C1: the graded chart draws every sale of the tier");
  }
  // A genuinely two-sided C1 card keeps the split, in both directions.
  const cin = index.cards.flatMap((c) => c.p.map((p) => ({ c, p }))).find(({ c, p }) => c.n === "Cinderella - Stouthearted" && /\(C1\)/.test(R.sets[p.s].n));
  ok(!!cin, "the fixture carries Cinderella - Stouthearted (C1)");
  if (cin) {
    const rows = roll(cin.p.id, [["Foil", 10, 86, 5500], ["Non-Foil", 10, 127, 550], ["Unknown", 10, 14, 600], ["Non-Foil", 9, 24, 107.4]]);
    const catalog = cat(cin.c, cin.p.id);
    const foil = D.gradedRowsFor(rows, D.gradedTarget(cin.p, "H"), catalog);
    const nf = D.gradedRowsFor(rows, D.gradedTarget(cin.p, "N"), catalog);
    ok(tierOf(foil, 10) && tierOf(foil, 10).last_sold_price === 5500 && !tierOf(foil, 9), "two-sided C1: the Top Prize never borrows the Prize Wall's PSA 9");
    ok(tierOf(nf, 10) && tierOf(nf, 10).last_sold_price === 550 && tierOf(nf, 9) && tierOf(nf, 9).last_sold_price === 107.4, "two-sided C1: the Prize Wall reads its own tiers");
    ok(![...foil, ...nf].some((r) => r.printing === "Unknown"), "two-sided C1: an unlabelled sale is never either printing");
    eq(chartB(rows, D.gradedTarget(cin.p, "H"), catalog, { grader: "PSA", grade: "10" }), "Foil", "two-sided C1: the graded chart keeps only the foil's sales");
  }
  // ⚠ The BASE of a named-variant card reads "Normal" (the site's
  // canonicalGradedSlot): base Genie - On the Job is an Enchanted holofoil, and
  // reading it as "Foil" found 2 stray sales instead of 370.
  const genie = byId("crd_ae7e91462bfc4861bbf97e99ed53a1c1");
  const swords = byId("crd_ae7e91462bfc4861bbf97e99ed53a1c1::variant::two-swords-variant");
  ok(genie && swords, "the fixture carries Genie - On the Job #209 and its Two Swords clone");
  if (genie && swords) {
    const rows = roll(genie.p.id, [["Foil", 10, 2, 1125], ["Normal", 10, 370, 1150], ["Two Swords", 10, 28, 2295], ["Normal", 8, 20, 105.5]]);
    const gt = D.gradedTarget(genie.p, "H");
    eq(gt.bucket, "Non-Foil", "base Genie #209 reads the Normal bucket");
    const base = D.gradedRowsFor(rows, gt, cat(genie.c, gt.cardId));
    eq(tierOf(base, 10) && tierOf(base, 10).sale_count, 370, "base Genie PSA 10 is the 370-sale Normal tier");
    eq(tierOf(base, 8) && tierOf(base, 8).last_sold_price, 105.5, "base Genie PSA 8 (Normal only) shows");
    const sg = D.gradedTarget(swords.p, "H");
    eq(sg.cardId, genie.p.id, "the Two Swords clone reads its base card");
    const sw = D.gradedRowsFor(rows, sg, cat(swords.c, sg.cardId));
    ok(sw.length === 1 && sw[0].printing === "Two Swords", "Two Swords keeps only its own sales (never the base's PSA 8 by a fallback)");
  }
  // End to end: "/price let it go c1 psa 9" leads with the PSA 9 sale.
  if (lig) {
    const { handleInteraction } = await mod("discord/src/interactions.js");
    const sent = [], pending = [];
    const rows = roll(lig.printing.id, [["Foil", 10, 132, 6500], ["Non-Foil", 10, 2, 75.39], ["Unknown", 10, 8, 622], ["Non-Foil", 9, 3, 1547]]);
    const db = { hasService: false, async get(t) { return t === "graded_sales_rollup" ? rows : []; }, async all() { return []; }, async rpc() { return []; } };
    await handleInteraction({ type: 2, token: "g9", application_id: "123", data: { type: 1, name: "price", options: [{ type: 3, name: "name", value: "let it go c1 psa 9" }] } },
      { R, index, db, origin: "https://bot.example", appId: "123", assets: null, log: () => {},
        fetch: async (u, init) => { sent.push(init.body instanceof FormData ? JSON.parse(init.body.get("payload_json")) : JSON.parse(init.body)); return new Response("{}"); },
        waitUntil: (pr) => pending.push(pr) });
    await Promise.all(pending.splice(0));
    const d = sent[0] && sent[0].embeds && sent[0].embeds[0] ? sent[0].embeds[0].description : "";
    ok(/\*\*\$1,547\*\* last PSA 9 sale/.test(d) && !/No PSA 9 sales/.test(d), `"/price let it go c1 psa 9" leads with that sale (${d.split("\n").slice(0, 3).join(" | ")})`);
  }
}

// ── 14. audit fixes (2026-11-18) ─────────────────────────────────────────
// Each block names the reply it kept from going out wrong.
{
  const I = await mod("discord/src/interactions.js");
  const K = await mod("discord/src/kaylee.js");
  // A display name is free text: "[x](https://…)" in message content is a
  // clickable link the bot posted. Both places a presser's name lands escape it.
  const evil = "[x](https://evil.example)";
  const kp = K.kayleePack(R, index, "https://example.test", evil);
  ok(!/\[x\]\(/.test(kp.content || ""), `a display name can't post a link in Kaylee's pack (${kp.content})`);
  const op = I.packReply("azurite", 1, { user: { global_name: evil } }, { R, index, origin: "https://example.test" });
  ok(!/\[x\]\(/.test(op.embeds[0].title), `a display name can't post a link in /open (${op.embeds[0].title})`);

  // A sealed suggestion quotes Low, as the reply it opens does.
  const box = index.sealed.find((s) => s.low != null && s.mkt != null && E.money(s.low) !== E.money(s.mkt));
  if (box) {
    const lbl = R.sealedLabel(box);
    ok(lbl.includes(E.money(box.low)) && !lbl.includes(E.money(box.mkt)), `a sealed suggestion leads with Low (${lbl})`);
  }

  // A button or menu on an old message whose card has since left the index
  // answers the clicker privately and leaves the message alone — it used to
  // replace the card, for everyone, with "No card matched 'c|crd_…|N'".
  {
    const pending = [];
    const deps = { R, index, db: {}, origin: "https://bot.example", appId: "123", fetch: async () => new Response("{}"), waitUntil: (p) => pending.push(p), log: () => {} };
    const gone = "c|crd_00000000000000000000000000000000|N";
    for (const [label, data] of [
      ["range button", { custom_id: E.rangeId("1y", "chart", gone), component_type: 2 }],
      ["versions menu", { custom_id: E.pickId("chart", "3m"), component_type: 3, values: [gone] }],
      ["sealed range button", { custom_id: E.rangeId("1y", "chart", "s|999999999"), component_type: 2 }],
    ]) {
      const r = await I.handleInteraction({ type: 3, token: "st", application_id: "123", data }, deps);
      ok(r.type === 4 && r.data.flags === 64 && /no longer listed/.test(r.data.content) && !pending.length,
        `a stale ${label} answers privately and leaves the message (${JSON.stringify(r).slice(0, 120)})`);
      pending.length = 0;
    }
  }

  // /card is the picture (2026-10-04): its rules text, stats and ink line are
  // printed on the card, so nothing that describes /card may promise them.
  {
    const { COMMANDS } = await mod("discord/tools/commands.js");
    const helpCard = E.helpMessage({}).embeds[0].fields[0].value.split("\n").find((l) => l.includes("/card"));
    const cmdCard = COMMANDS.find((c) => c.name === "card").description;
    const readme = readFileSync(new URL("discord/README.md", ROOT), "utf8").split(/\r?\n/).find((l) => l.startsWith("| `/card"));
    for (const [where, t] of [["/help", helpCard], ["the /card command", cmdCard], ["README", readme]]) {
      ok(t && !/\btext\b|\bstats\b|ink \/ cost/i.test(t), `${where} doesn't promise /card shows rules text or stats (${t})`);
    }
  }

  // A grader without a grade ("elsa psa") printed "No PSA null sales on record"
  // even with PSA sales in hand. Now: that grader's best-selling tier leads;
  // "gem mint" makes it a 10; an impossible grade says so, then the best tier.
  {
    const elsa = card("elsa enchanted");
    const id = elsa.printing.id;
    const rows = [[10, 12, 500], [9, 30, 200]].map(([grade, sale_count, last_sold_price]) =>
      ({ card_id: id, printing: null, grader: "PSA", grade: String(grade), sale_count, last_sold_price, avg_last_5: last_sold_price, last_sold_date: "2026-11-01" }));
    const db = { async get(t) { return t === "graded_sales_rollup" ? rows : []; }, async all() { return []; }, async rpc() { return []; } };
    const lead = async (q) => (await I.lookup(q, "chart", "3m", { R, index, db, origin: "https://bot.example", commandIds: {} })).embeds[0];
    for (const [q, want, note] of [
      ["elsa enchanted psa", /\*\*\$200\.00\*\* last PSA 9 sale/, null],
      ["elsa enchanted psa gem mint", /\*\*\$500\.00\*\* last PSA 10 sale/, null],
      ["elsa enchanted psa 11", /\*\*\$200\.00\*\* last PSA 9 sale/, /PSA grades top out at 10/],
    ]) {
      const e = await lead(q);
      const d = e.description;
      ok(want.test(d) && !/null/.test(d + e.title) && (!note || note.test(d)), `"${q}" answers with a real tier (${d.split("\n").slice(0, 3).join(" | ")})`);
    }
    const none = await lead("elsa enchanted cgc");
    ok(/No CGC sales on record/.test(none.description) && !/null/.test(none.description), `a grader with no sales says so plainly (${none.description.split("\n")[0]})`);

    // Picking an autocomplete suggestion for "elsa psa 10" used to drop the
    // grade: the value was the bare card key, so the reply was the raw price.
    const ac = await I.handleInteraction({ type: 4, data: { name: "price", options: [{ type: 3, name: "name", value: "elsa enchanted psa 10", focused: true }] } }, { R });
    const v = ac.data.choices[0] && ac.data.choices[0].value;
    ok(v && v.endsWith("|PSA10") && v.length <= 100, `a graded suggestion keeps its grade (${v})`);
    if (v) ok(/\*\*\$500\.00\*\* last PSA 10 sale/.test((await lead(v)).description), "picking it answers with the PSA 10 view");
    const bare = await I.handleInteraction({ type: 4, data: { name: "price", options: [{ type: 3, name: "name", value: "elsa enchanted psa", focused: true }] } }, { R });
    ok(bare.data.choices[0] && bare.data.choices[0].value.endsWith("|PSA"), `a bare grader survives the pick too (${bare.data.choices[0] && bare.data.choices[0].value})`);
    // Old keys, from buttons and menus already in channels, still open exactly.
    for (const k of ["c|" + id, "c|" + id + "|" + elsa.printing.f[0][0], "c|" + id + "|" + elsa.printing.f[0][0] + "|BGS9.5"]) {
      const r = R.resolve(k);
      ok(r.kind === "card" && r.exact && r.printing.id === id, `key ${k.slice(-20)} still opens exactly`);
    }
    // The longest key in the fixture still fits Discord's 100 with the longest grade.
    const longest = Math.max(...index.cards.flatMap((c) => c.p.map((p) => R.cardKey(p, 0).length)));
    ok(longest + "|BGS9.5".length <= 100, `a graded key fits 100 characters (${longest + 7})`);
  }

  // "mowgli last year" was parsed to a range and the range thrown away; the
  // chart drew 3M. Range words drive the chart unless the range option was
  // given; 6M has no button, so it shows 1Y (the window that covers it).
  {
    const sent = [], pending = [];
    const db = { async get() { return []; }, async all() { return []; }, async rpc() { return []; } };
    const deps = { R, index, db, origin: "https://bot.example", appId: "123", log: () => {},
      fetch: async (u, init) => { sent.push(init.body instanceof FormData ? JSON.parse(init.body.get("payload_json")) : JSON.parse(init.body)); return new Response("{}"); },
      waitUntil: (p) => pending.push(p) };
    const shown = async (name, range) => {
      sent.length = 0;
      const options = [{ type: 3, name: "name", value: name }, ...(range ? [{ type: 3, name: "range", value: range }] : [])];
      await I.handleInteraction({ type: 2, token: "rg", application_id: "123", data: { type: 1, name: "price", options } }, deps);
      await Promise.all(pending.splice(0));
      const b = (sent[0] && sent[0].components || []).flatMap((r) => r.components).find((c) => c.type === 2 && c.style === 1 && c.disabled);
      return b && b.label;
    };
    eq(await shown("mowgli last year"), "1Y", "/price mowgli last year charts a year");
    eq(await shown("mowgli 1 month"), "1M", "/price mowgli 1 month charts a month");
    eq(await shown("mowgli 6 months"), "1Y", "/price mowgli 6 months charts the year that covers it");
    eq(await shown("mowgli last year", "1m"), "1M", "the range option, when given, wins over range words");
    eq(await shown("mowgli"), "3M", "no range words: the default 3M");
  }

  // The change line reads Low whenever there is one (Zaven: lead with Low);
  // the standing chip judges MARKET on purpose (a phantom Low must never read
  // "Cheapest in 12 months"). Ursula - Deceiver showed "1Y ▼80%" beside an
  // unqualified "Near its 12-month high", so beside a Low line it names Market.
  {
    const E2 = await mod("discord/src/embeds.js");
    const st = { tone: "high", label: "Near its 12-month high" };
    eq(E2.standingLine({ low: 0.01, standing: st }), "↗ Near its 12-month high (Market)", "beside a Low change line the standing says it is Market's");
    eq(E2.standingLine({ low: null, standing: st }), "↗ Near its 12-month high", "with no Low the line is Market's already, no tag");
    eq(E2.standingLine({ low: 2, standing: null }), null, "no standing, no line");
    eq(E2.standingLine({ low: 0.01, lowDelta: { "1y": -80 }, standing: st }), null, "a Market high is left off under a Low line that fell over the year");
    eq(E2.standingLine({ low: 3, lowDelta: { "1m": 12 }, standing: { tone: "low", label: "Cheapest in 12 months" } }), null, "a Market low is left off under a Low line that rose");
    eq(E2.standingLine({ low: 3, lowDelta: { "1y": 40 }, standing: st }), "↗ Near its 12-month high (Market)", "a chip that agrees with the Low line stays, tagged");
  }

  // A sealed Low under a fifth of Market is one bad listing (the site's
  // fixSealedLows): Hyperia City's box read $1.00 Low against ~$125 Market for
  // five days, and /price said "1W 120x". The bot cleans sealed history before
  // its changes and its chart, as the site cleans its sealed rows.
  {
    const G = await mod("discord/src/site.generated.js");
    const { chartResponse } = await mod("discord/src/charts.js");
    ok(typeof G.fixSealedLows === "function", "fixSealedLows is copied from the site");
    const day = (i) => new Date(Date.UTC(2026, 9, 1) + i * 86400000).toISOString().slice(0, 10);
    const hist = Array.from({ length: 40 }, (_, i) => ({ date: day(i), low_price: i >= 30 && i < 36 ? 1 : 120, market_price: 125 }));
    const box = index.sealed.find((s) => s.ty === "Booster Boxes");
    const sent = [], pending = [];
    const db = { async get() { return []; }, async all(t) { return t === "prices_daily" ? hist : []; }, async rpc() { return []; } };
    await I.handleInteraction({ type: 2, token: "sl", application_id: "123", data: { type: 1, name: "price", options: [{ type: 3, name: "name", value: "s|" + box.pid }] } },
      { R, index: { ...index, priceDate: day(39) }, db, origin: "https://bot.example", appId: "123", log: () => {},
        fetch: async (u, init) => { sent.push(init.body instanceof FormData ? JSON.parse(init.body.get("payload_json")) : JSON.parse(init.body)); return new Response("{}"); },
        waitUntil: (p) => pending.push(p) });
    await Promise.all(pending.splice(0));
    const d = sent[0] && sent[0].embeds[0].description || "";
    ok(/\*\*\$120\.00\*\* Low/.test(d) && !/\d+x\b|▲\d{3,}/.test(d), `a sealed reply ignores a one-listing Low (${d.split("\n").slice(1, 4).join(" | ")})`);
    const png = async (rows) => new Uint8Array(await (await chartResponse(new URL(`https://bot.example/chart/p/${box.pid}/N/1m.png?s=1&d=x`), { async all() { return rows; } })).arrayBuffer());
    const [dirty, clean] = [await png(hist), await png(G.fixSealedLows(hist))];
    ok(dirty.length === clean.length && dirty.every((b, i) => b === clean[i]), "a sealed chart draws the cleaned Low");
    // The index's sealed snapshot (/set's box price, /open's cost, the
    // autocomplete label) is cleaned too, as the site cleans its snapshot.
    // No offline index can show it, so the build's source is checked.
    const build = readFileSync(new URL("discord/tools/build_index.mjs", ROOT), "utf8");
    ok(/for \(const p of site\.fixSealedLows\(sealed\)\)/.test(build), "the build cleans the sealed snapshot with fixSealedLows");
  }

  // Sets that don't exist yet. "/set set 15" and "/open set 15" showed The
  // First Chapter (one edit from "set 1"); "/price set 15 box" found the card
  // Weight Set; "/set inkdark" said there was no such set. A set number never
  // falls back to another set, and a set the site has dated but the catalog
  // holds no cards of yet says it isn't out (SET_RELEASE_DATES, copied).
  {
    // Once Into the Inkdark has cards, a rebuilt fixture indexes it: this block
    // keeps it un-indexed (renamed, unnumbered) so it always has a dated set
    // the catalog holds nothing of.
    const R = createResolver({ ...index, sets: index.sets.map((s) => (s.n === "Into the Inkdark" ? { ...s, n: "zz guard placeholder", main: 0, alias: [] } : s)) });
    const G = await mod("discord/src/site.generated.js");
    const S = await mod("discord/src/set.js");
    // Numbering is SET_RELEASE_DATES in date order — pinned against the mainline list.
    const byDate = Object.entries(G.SET_RELEASE_DATES).sort((a, b) => String(a[1].lgs).localeCompare(String(b[1].lgs))).map((e) => e[0]);
    eq(byDate.slice(0, G.MAINLINE_SETS.length).join("|"), G.MAINLINE_SETS.join("|"), "SET_RELEASE_DATES in date order starts with the mainline sets, so its position is the set number");
    const tfc = R.sets.findIndex((s) => s.main === 1);
    eq(R.resolveSet("set 1"), tfc, "set 1 is The First Chapter");
    for (const q of ["set 15", "s15", "set 99", "15"]) eq(R.resolveSet(q), -1, `"${q}" matches no indexed set`);
    const deps = { R, index, origin: "https://bot.example" };
    const up = D.upcomingSets(R).find((u) => u.n === "Into the Inkdark");
    ok(up && up.num === 15 && up.lgs === "2027-02-05", `Into the Inkdark is upcoming set 15 (${JSON.stringify(up)})`);
    for (const [label, m] of [["/set set 15", I.setReply("set 15", deps)], ["/set inkdark", I.setReply("inkdark", deps)],
      ["/open set 15", I.packReply("set 15", 1, null, deps)], ["/open into the inkdark", I.packReply("into the inkdark", 1, null, deps)]]) {
      const t = JSON.stringify(m);
      ok(/Into the Inkdark/.test(t) && /isn't out yet/.test(t) && /Feb 5, 2027/.test(t) && !/First Chapter/.test(t), `${label} says it isn't out yet (${(m.content || "").slice(0, 120)})`);
    }
    const none = I.setReply("set 99", deps);
    ok(/no set 99/i.test(none.content) && !/First Chapter/.test(JSON.stringify(none)), `/set set 99 says there is none (${none.content})`);
    const pr = await I.lookup("set 15 box", "chart", null, { ...deps, db: {}, commandIds: {} });
    ok(/No match/.test(pr.embeds[0].title) && /Into the Inkdark/.test(pr.embeds[0].description) && !(pr.components || []).length,
      `/price set 15 box names the set, not a card (${pr.embeds[0].description.split("\n")[0]})`);
    // /open honours "released" for a NAMED set too: a dated set still in reveals opens nothing.
    const hc = R.sets.find((s) => s.main && s.rel && s.rel.lgs);
    const Rf = createResolver({ ...index, sets: index.sets.map((s) => (s.n === hc.n ? { ...s, rel: { ...s.rel, lgs: "2099-01-08" } } : s)) });
    const fut = I.packReply(hc.n, 1, null, { R: Rf, index, origin: "https://bot.example" });
    ok(/isn't out yet/.test(fut.content || "") && !(fut.embeds || []).length, `/open ${hc.n} before release opens nothing (${fut.content})`);
    // A pack with nothing in it sends no empty menu (Discord refuses 0 options).
    checkMessage(S.packMessage(R, index, tfc, { pulls: [], total: 0, n: 1 }, {}), "an empty pack");
    // A reply that throws while answering at once is an apology, not "interaction failed".
    const boom = await I.handleInteraction({ type: 2, token: "b", application_id: "123", data: { type: 1, name: "set", options: [{ type: 3, name: "set", value: "azurite" }] } },
      { ...deps, R: { ...R, resolveSet: () => { throw new Error("boom"); }, resolveSetScored: () => { throw new Error("boom"); } }, log: () => {} });
    ok(boom.type === 4 && boom.data.flags === 64 && /went wrong/.test(boom.data.content), `an instant reply that throws apologises privately (${JSON.stringify(boom).slice(0, 100)})`);
  }

  // /events.
  {
    const town = (city, state, lat, lng) => ({ city, state, country: "US", latitude: lat, longitude: lng });
    const elgins = [town("Elgin", "TX", 30.35, -97.37), town("Elgin", "IL", 42.04, -88.28)];
    // A failed town lookup was "Couldn't place 'Elgin'", as if no such town:
    // it is retried once, and a second failure says to try again.
    let calls = 0;
    const flaky = { async get() { if (++calls === 1) throw new Error("503"); return elgins; } };
    const p = await D.resolvePlace(flaky, "Elgin");
    ok(p && calls === 2 && p.city === "Elgin", `a failed town lookup is retried once (${calls} calls)`);
    const sent = [], pending = [];
    const down = { async get() { throw new Error("503"); }, async rpc() { return []; }, async all() { return []; } };
    await I.handleInteraction({ type: 2, token: "ev", application_id: "123", data: { type: 1, name: "events", options: [{ type: 3, name: "near", value: "Elgin" }] } },
      { R, index, db: down, origin: "https://bot.example", appId: "123", log: () => {},
        fetch: async (u, init) => { sent.push(JSON.parse(init.body)); return new Response("{}"); }, waitUntil: (x) => pending.push(x) });
    await Promise.all(pending.splice(0));
    ok(sent[0] && /try again/i.test(sent[0].content) && !/Couldn't place/.test(sent[0].content), `a lookup that keeps failing says to try again (${sent[0] && sent[0].content})`);
    // A bare town with several matches says how to pick another.
    const amb = await D.resolvePlace({ async get() { return elgins; } }, "Elgin");
    const m = E.eventsMessage({ place: amb, byKind: { sc: [], prerelease: [], other: [] }, radius: 50, kind: "all", query: "Elgin" });
    const other = amb.state === "TX" ? "IL" : "TX";
    ok(new RegExp(`Elgin, ${other}`).test(JSON.stringify(m.embeds[0])), `an ambiguous town offers the other one (${m.embeds[0].description})`);
    const one = await D.resolvePlace({ async get() { return elgins; } }, "Elgin IL");
    ok(one.state === "IL" && !E.eventsMessage({ place: one, byKind: { sc: [], prerelease: [], other: [] }, radius: 50, kind: "all", query: "Elgin IL" }).embeds[0].description,
      "a town with its state gets no hint");
    // A count at the RPC's cap reads "N+", not N.
    const place = { lat: 41.9, lng: -87.6, city: "Chicago", state: "IL" };
    const sc = (n) => Array.from({ length: n }, (_, i) => ({ kind: "sc", store_name: "Store " + i, distance_mi: i, next_start: "2026-12-0" + (1 + (i % 9)) + "T18:00:00Z", occurrences: [{ event_id: 100 + i }] }));
    const capped = E.eventsMessage({ place, byKind: { sc: sc(D.EVENT_MAX_SERIES.sc), prerelease: [], other: [] }, radius: 50, kind: "sc", query: "Chicago" });
    ok(new RegExp(`· ${D.EVENT_MAX_SERIES.sc}\\+$`).test(capped.embeds[0].fields[0].name), `a capped count reads N+ (${capped.embeds[0].fields[0].name})`);
    checkMessage(capped, "events, a capped list");
    const few = E.eventsMessage({ place, byKind: { sc: sc(3), prerelease: [], other: [] }, radius: 50, kind: "sc", query: "Chicago" });
    ok(/· 3$/.test(few.embeds[0].fields[0].name), `an uncapped count is exact (${few.embeds[0].fields[0].name})`);
    ok(!few.embeds[0].description && !few.components[2].components.some((b) => b.custom_id), "a one-page list has no page line and no Previous/Next");
    // 2026-12-07: "it says and X more but you can't click and see more".
    // One kind alone is the WHOLE list, a page at a time: walk Next from the
    // first page and every event shows up exactly once, in order.
    const weekly = (name, mi, key) => ({ series_key: key, kind: "other", store_id: key, store_name: name, distance_mi: mi, dow: 2, local_time: "18:00", next_start: "2026-12-01T18:00:00Z", occurrences: [{ event_id: key }] });
    for (const [k, byKind, count, re] of [
      ["sc", { sc: sc(39), prerelease: [], other: [] }, 39, /\[Store (\d+)\]/g],
      ["prerelease", { sc: [], prerelease: sc(56).map((e) => ({ ...e, kind: "prerelease" })), other: [] }, 56, /\[Store (\d+)\]/g],
      ["other", { sc: [], prerelease: [], other: Array.from({ length: 117 }, (_, i) => weekly("Shop " + i, i, 500 + i)) }, 117, /\[Shop (\d+)\]/g],
    ]) {
      const seen = [];
      let msg = E.eventsMessage({ place, byKind, radius: 100, kind: k, query: "60614" });
      for (let hops = 0; hops < 50; hops++) {
        checkMessage(msg, `events ${k} page ${hops + 1}`);
        const txt = msg.embeds[0].fields.map((f) => f.value).join("\n");
        for (const m of txt.matchAll(re)) seen.push(Number(m[1]));
        ok(!/more within|more stores/.test(txt), `a paged ${k} list has no dead-end "…and N more" (page ${hops + 1})`);
        const next = msg.components[2].components.find((b) => b.label === "Next ▶");
        if (!next || next.disabled) break;
        const st = E.parseEventsId(next.custom_id);
        ok(st && st.kind === k && st.radius === 100 && st.label === "Chicago, IL", `Next keeps the board (${next.custom_id})`);
        msg = E.eventsMessage({ place, byKind, radius: st.radius, kind: st.kind, query: st.label, page: st.page });
      }
      const order = k === "sc" ? sc(39).slice().sort((a, b) => String(a.next_start).localeCompare(String(b.next_start))).map((e) => Number(e.store_name.split(" ")[1])) : [...Array(count).keys()];
      ok(seen.length === count && seen.every((v, i) => v === order[i]), `every ${k} event is reachable through the pages, once each (${seen.length}/${count})`);
      ok(new RegExp(`Page 1 of ${Math.ceil(count / E.EVENT_PAGE)}`).test(E.eventsMessage({ place, byKind, radius: 100, kind: k, query: "x" }).embeds[0].description || ""), `${k}: the page line counts the pages`);
    }
    // Everything is the summary: its "…and N more" names the button that has the rest.
    const sum = E.eventsMessage({ place, byKind: { sc: sc(39), prerelease: [], other: [] }, radius: 100, kind: "all", query: "60614" });
    ok(/34 more within 100 mi — tap \*\*Set Champs\*\*/.test(sum.embeds[0].fields[0].value) && !sum.components[2].components.some((b) => b.custom_id),
      `Everything says which button holds the rest, and has no pages (${sum.embeds[0].fields[0].value.split("\n").pop()})`);
    // A page past the end (the list shrank since) shows the last page.
    const late = E.eventsMessage({ place, byKind: { sc: sc(12), prerelease: [], other: [] }, radius: 50, kind: "sc", query: "x", page: 9 });
    ok(/Page 2 of 2/.test(late.embeds[0].description || ""), `a page past the end shows the last one (${late.embeds[0].description})`);
    // Page ids: the place label is free text and often digits ("60614").
    const pst = { lat: 41.8781, lng: -87.6298, radius: 100, kind: "other", label: "60614", page: 7 };
    const pb = E.parseEventsId(E.eventsId("p", pst));
    ok(pb && pb.page === 7 && pb.label === "60614" && pb.kind === "other", `a page id round-trips with a postal-code label (${JSON.stringify(pb)})`);
    const old = E.parseEventsId("e|k|41.878|-87.630|50|sc|12|34 Main");
    ok(old && old.page === 0 && old.label === "12|34 Main", "a kind/radius id never reads a page out of its label");
    ok(E.eventsId("p", { ...pst, page: 999, kind: "prerelease", lat: -41.8781, lng: -187.6298, label: "x".repeat(200) }).length <= 100, "a page id stays within 100 characters");
    // Weekly play: ONE query per kind at the chosen radius, for every series,
    // so the store 2 mi away is never pushed out by sooner, farther nights.
    const asked = [];
    const oneDb = { async rpc(fn, b) {
      asked.push(b);
      return b.p_kind !== "other" ? [] : [...Array.from({ length: 40 }, (_, i) => weekly("Far " + i, 30 + i, 100 + i)), weekly("Corner Store", 2, 1)];
    } };
    const bk = await D.nearbyByKind(oneDb, place, { radius: 50, kind: "other" });
    const wk = E.eventsMessage({ place, byKind: bk, radius: 50, kind: "other", query: "Chicago" });
    ok(asked.length === 1 && asked[0].p_radius_mi === 50 && asked[0].p_max_series === D.EVENT_MAX_SERIES.other && /Corner Store/.test(wk.embeds[0].fields[0].value.split("\n")[0]),
      `one query for every weekly series; the nearest store leads (${asked.map((b) => b.p_radius_mi + "/" + b.p_max_series).join(",")})`);
    ok(/· 41 stores$/.test(wk.embeds[0].fields[0].name), `an uncapped weekly count is exact (${wk.embeds[0].fields[0].name})`);
    const failDb = { async rpc() { throw new Error("down"); } };
    ok((await D.nearbyByKind(failDb, place, { radius: 50, kind: "sc" })).sc === null, "a failed query is \"couldn't load\", not an empty list");
    // A "]" in a store name no longer closes the link early.
    const br = E.eventsMessage({ place, byKind: { sc: [{ ...sc(1)[0], store_name: "Cards ] Games" }], prerelease: [], other: [weekly("Dice [&] Co", 3, 7)] }, radius: 50, kind: "all", query: "Chicago" });
    const txt = br.embeds[0].fields.map((f) => f.value).join("\n");
    ok(/\[Cards \\\] Games\]\(/.test(txt) && /\[Dice \\\[&\\\] Co\]\(/.test(txt), `brackets in a store name are escaped (${txt.slice(0, 160)})`);
    checkMessage(br, "events with brackets in store names");
  }

  // A change that rounds to nothing carries no arrow ("▲0.0%" said it moved).
  for (const v of [0.04, -0.04, 0]) eq(E.pct(v), "0.0%", `pct(${v}) has no arrow`);
  eq(E.pct(0.05), "▲0.1%", "a change that shows keeps its arrow");

  // /new looks back four days; its empty title said "this week".
  {
    const S = await mod("discord/src/set.js");
    const empty = S.newCardsMessage(R, index, [], {});
    ok(!/week/i.test(empty.embeds[0].title) && /four days/.test(empty.embeds[0].title + empty.embeds[0].description), `/new's empty title agrees with its four days (${empty.embeds[0].title})`);
  }

  // A box's best pulls listed the same card twice in a row; now "×2".
  {
    const S = await mod("discord/src/set.js");
    const si = R.sets.findIndex((s) => s.n === "Azurite Sea");
    const pools = S.packPools(R, si);
    const [a, b] = [...pools.leg, ...pools.sr].filter((e) => e.price != null);
    const m = S.packMessage(R, index, si, { pulls: [{ ...a, pack: 0 }, { ...a, pack: 3 }, { ...b, pack: 5 }], total: 2 * a.price + b.price, n: 24 }, {});
    const best = m.embeds[0].description.split("**Best pulls**")[1].trim().split("\n");
    ok(best.length === 2 && /×2$/.test(best.find((l) => l.startsWith(R.cards[a.i].n)) || ""), `duplicate best pulls collapse to ×2 (${best.join(" | ")})`);
  }

  // A blank name ("   ") answered with five random "Did you mean" cards.
  for (const q of ["", "   "]) {
    const m = await I.lookup(q, "card", null, { R, index, db: {}, origin: "https://bot.example", commandIds: {} });
    ok(/type a card name/i.test(m.content || "") && !(m.components || []).length && !(m.embeds || []).length, `a blank /card query asks for a name (${JSON.stringify(m).slice(0, 90)})`);
  }

  // A bare number after a name is a collector number, like "#42".
  for (const [bare, hash] of [["elsa 42", "elsa #42"], ["elsa 207", "elsa #207"]]) {
    const a = card(bare), b = card(hash);
    ok(a && b && a.printing.id === b.printing.id && a.fi === b.fi, `"${bare}" opens the same printing as "${hash}" (${a && a.printing.no} vs ${b && b.printing.no})`);
  }
  eq(R.parse("42").A.dims.number, null, "a number on its own is not a collector number");

  // /price read a card's history twice — once for its numbers, once more to
  // draw the chart. The chart now reuses the first read when it covers the
  // window ("All" still reads its own), and draws the identical picture.
  {
    const { chartResponse } = await mod("discord/src/charts.js");
    const DAYMS = 86400000, now = Date.now();
    const hist = Array.from({ length: 420 }, (_, i) => ({ date: new Date(now - (420 - i) * DAYMS).toISOString().slice(0, 10), low_price: 2 + (i % 7) / 10, market_price: 3 + (i % 5) / 10 }));
    const reads = [];
    const db = { async get() { return []; }, async rpc() { return []; },
      async all(t, p) { if (t !== "prices_daily") return []; reads.push(p.date || "all"); return p.date ? hist.filter((r) => r.date >= p.date.slice(4)) : hist; } };
    const pending = [];
    const deps = { R, index, db, origin: "https://bot.example", appId: "123", log: () => {}, fetch: async () => new Response("{}"), waitUntil: (p) => pending.push(p) };
    for (const [range, want] of [["3m", 1], ["1y", 1], ["all", 2]]) {
      reads.length = 0;
      await I.handleInteraction({ type: 2, token: "h", application_id: "123", data: { type: 1, name: "price", options: [{ type: 3, name: "name", value: "mowgli" }, { type: 3, name: "range", value: range }] } }, deps);
      await Promise.all(pending.splice(0));
      eq(reads.length, want, `/price ${range} reads the history ${want === 1 ? "once" : "twice (All needs more)"}`);
    }
    const p = R.resolve("mowgli"), f = p.printing.f[p.fi];
    const url = new URL(`https://bot.example/chart/p/${f[1]}/${f[0]}/3m.png?d=x`);
    const printing = D.FIN_PRINTING[f[0]];
    const fresh = new Uint8Array(await (await chartResponse(url, db)).arrayBuffer());
    const reused = new Uint8Array(await (await chartResponse(url, db, { history: { pid: Number(f[1]), printing, days: D.HISTORY_DAYS, rows: hist.filter((r) => r.date >= new Date(now - D.HISTORY_DAYS * DAYMS).toISOString().slice(0, 10)) } })).arrayBuffer());
    ok(fresh.length === reused.length && fresh.every((b, i) => b === reused[i]), "a chart drawn from the reused rows is the chart a fresh read draws");
  }
}

// ── 15. /decks: the deck poster, drawn from live data (2026-12-06) ──────
// The Worker's own path over a fake database: a user's encoded deck decodes,
// the price totals are the site's per-copy prices x quantity, the link is the
// site's short link (the long one when it can't be minted, none for a private
// deck), and a deck with a Location draws (the landscape run).
{
  const S = await mod("discord/src/site.generated.js");
  const P = await mod("discord/src/deckposter.js");
  const { POSTER_W, SCALE } = await mod("discord/src/deckimage.js");
  // The fixture slice holds no Location, so the deck brings its own.
  const place = { n: "Test Harbor - Quiet Docks", c: "Test Harbor", v: "Quiet Docks", t: "Location", cost: 2,
    i: ["Amber"], ik: 1, k: [], w: [], p: [{ id: "crd_00000000000000000000000000000001", s: 0, no: "1", r: "Rare", f: [] }] };
  const idx = { ...index, cards: [...index.cards, place] };
  const pick = (re) => idx.cards.find((c) => re.test(c.t || "") && c.p.length);
  const chosen = [pick(/^Character$/), pick(/Song/), pick(/Location/)].filter(Boolean);
  ok(chosen.length === 3, `fixture has a character, a song and a location (${chosen.length})`);
  chosen.forEach((c, i) => { c.p[0].dp = [1.25 * (i + 1), 2.5 * (i + 1), i === 2 ? null : 10]; });
  const ids = chosen.map((c) => c.p[0].id);
  const qty = [4, 2, 1];
  const enc = await Promise.all(ids.map((id) => S.encDeckDet(id)));
  const calls = [];
  const db = {
    async all(table) {
      calls.push(table);
      if (table === "decks") return [{ id: "d1", name: "My deck", coconut_card: null, visibility: "unlisted", share_token: "tok", user_id: "u1" }];
      if (table === "deck_cards") return enc.map((card_id, i) => ({ card_id, quantity: qty[i] }));
      return [];
    },
    async rpc(fn, body) { calls.push(fn + ":" + body.p_token); if (this.noCode) throw new Error("no"); return "abcdefghjkmn"; },
  };
  const loaded = await P.loadDeck(db, "d1");
  eq(loaded.cards.map((c) => c.card_id).join(","), ids.join(","), "an encoded deck's card ids decode");
  eq(await P.deckLink(db, loaded.deck), "https://packs.ink/?d=abcdefghjkmn", "the link is the site's short link");
  ok(calls.includes("deck_short_code:tok"), "an unlisted deck's short link is minted with its share token");
  db.noCode = true;
  eq(await P.deckLink(db, loaded.deck), "https://packs.ink/?deck=d1&token=tok", "no short code -> the long link");
  eq(await P.deckLink(db, { ...loaded.deck, visibility: "private" }), null, "a private deck prints no link");
  const k = P.posterCosts(idx, loaded.cards);
  eq(Math.round(k.nonFoil * 100), Math.round((1.25 * 4 + 2.5 * 2 + 3.75 * 1) * 100), "non-foil total = per-copy x quantity");
  eq(Math.round(k.maxRarity * 100), Math.round((10 * 4 + 10 * 2) * 100), "a card with no max-rarity price adds nothing");
  const out = await P.deckPoster({ index: idx, assets: null, origin: "https://bot.example" }, loaded, { linkUrl: "https://packs.ink/?d=abcdefghjkmn" });
  ok(out && out.w === POSTER_W * SCALE && out.h > 1000, `the poster draws at the site's 2x width (${out && out.w} x ${out && out.h})`);
  const sig = out && out.png.slice(0, 4);
  ok(sig && sig[0] === 0x89 && sig[1] === 0x50 && sig[2] === 0x4e && sig[3] === 0x47, "the poster is a PNG");
  const none = await P.deckPoster({ index: idx, assets: null, origin: "x" }, { ...loaded, cards: [{ card_id: "crd_unknown", quantity: 4 }] });
  eq(none, null, "a deck with no card the index knows draws nothing");

  // The "Not tournament legal" banner: the site's checkDeckLegality decides,
  // the event's format included. This 7-card deck is short of 60, so it gets
  // one (a 1-line banner, 12px under it: 66.9 CSS px); played in a Super Sealed
  // event it gets none.
  const tdb = { ...db, async all(table) {
    if (table === "tournament_decks") return [{ place: null, place_rank: 38, player_name: "P", tournaments: { name: "Worlds Sealed", num_players: 38, format: "sealed" } }];
    return db.all(table);
  } };
  const sealedLoaded = await P.loadDeck(tdb, "d1");
  eq(sealedLoaded.tournamentContext && sealedLoaded.tournamentContext.tournament_format, "sealed", "loadDeck carries the event's format");
  const sealedOut = await P.deckPoster({ index: idx, assets: null, origin: "x" }, sealedLoaded, { linkUrl: "https://packs.ink/?d=abcdefghjkmn" });
  const coreOut = await P.deckPoster({ index: idx, assets: null, origin: "x" },
    { ...sealedLoaded, tournamentContext: { ...sealedLoaded.tournamentContext, tournament_format: "core" } }, { linkUrl: "https://packs.ink/?d=abcdefghjkmn" });
  const extra = coreOut.h - sealedOut.h;
  ok(Math.abs(extra - 66.9 * SCALE) <= 2, `a short constructed deck draws the banner, a Sealed one doesn't (+${extra}px)`);

  // The Coconut leader tile: it takes the first 2x2 cells and the cards flow
  // around it, so the grid is at least 2 rows. These 3 cards fit one row on
  // their own; with Robin Hood (who brings a bonus card) a second, portrait
  // row appears: one card height + one gap taller. Sealed, so no banner.
  const D = await mod("discord/src/deckimage.js");
  eq(D.leaderFile(14, true), "coconut-014-b.png", "a leader with a bonus bakes its own file");
  eq(D.leaderFile(7, false), "coconut-007.png", "a leader without one bakes the full-cell file");
  const robin = S.getCoconutCard("robin-hood-sneaky-sleuth");
  ok(robin && robin.bonus, "Robin Hood - Sneaky Sleuth carries a bonus card");
  const coco = await P.deckPoster({ index: idx, assets: null, origin: "x" },
    { ...sealedLoaded, deck: { ...sealedLoaded.deck, coconut_card: "robin-hood-sneaky-sleuth" } }, { linkUrl: "https://packs.ink/?d=abcdefghjkmn" });
  const gap = D.leaderCell().w - 2 * D.CELL_W, cardH = (D.leaderCell().h - gap) / 2;
  const grow = coco && coco.h - sealedOut.h;
  ok(coco && Math.abs(grow - (cardH + gap) * SCALE) <= 2, `a Coconut deck draws its leader in a 2-row grid (+${grow}px, want ${((cardH + gap) * SCALE).toFixed(1)})`);
}

// ── 16. /decks: the lists and the posting (2026-12-06) ──────────────────
// The search box reads "core red green" as a format and two inks; the filter
// survives a page button (100-character custom_id); the database is asked for
// exactly those filters; picking decks posts one PUBLIC message per poster and
// tells the picker alone about a deck that is no longer public.
{
  const DK = await mod("discord/src/decks.js");
  const { handleInteraction } = await mod("discord/src/interactions.js");
  const q = DK.parseSearch("Tourney, core, red green Bob");
  eq(JSON.stringify(q), JSON.stringify({ format: "core", inks: ["Emerald", "Ruby"], text: "bob" }), "“tourney, core, red green Bob” = Core, Emerald + Ruby, player bob");
  eq(DK.parseSearch("infinity amber/steel").inks.join(","), "Amber,Steel", "ink names and slashes read too");
  const f = { sub: "t", format: "infinity", inks: ["Ruby", "Steel"], event: "f2240a3f-d0ac-4514-8af4-bc5b5f6b1c2a",
    card: "crd_030ea6413a8847c49ec5035dda032698", text: "a long player name, forty characters max" };
  const cid = DK.listId(f, 3);
  ok(cid.length <= 100, `a page button's custom_id fits (${cid.length})`);
  eq(JSON.stringify(DK.parseListId(cid)), JSON.stringify({ sub: "t", page: 3, format: "infinity", inks: ["Ruby", "Steel"],
    event: f.event, card: f.card, text: f.text }), "the filter survives the round trip");
  eq(DK.parseListId(DK.listId({ ...f, card: "crd_quest_q2_15", event: null, text: "" }, 0)).card, "crd_quest_q2_15", "a card id that isn't hex survives too");

  // The list over a fake database: what it asked for, what it shows.
  const card = index.cards.find((c) => c.p.length > 1) || index.cards[0];
  const asked = [];
  const rows = Array.from({ length: 26 }, (_, i) => ({ deck_id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    tournament_name: "Worlds", event_date: "2026-12-04", tournament_format: "core", num_players: 38,
    place: i === 0 ? "1st" : null, player_name: i === 1 ? "A_b*c" : "P" + i, deck_inks: ["Emerald", "Ruby"] }));
  const db = { async get(table, params) { asked.push({ table, params }); return table === "tournament_results_v" ? rows : []; } };
  const lf = { sub: "t", format: "core", inks: ["Emerald", "Ruby"], event: null, card: card.p[0].id, text: "bob" };
  const list = await DK.decksList({ db, index }, lf, 0);
  const p0 = asked.find((a) => a.table === "tournament_results_v").params;
  eq(p0.tournament_format, "eq.core", "format -> tournament_format");
  eq(p0.deck_inks, "cs.{Emerald,Ruby}", "inks -> decks holding both");
  eq(p0.and, '(or(player_name.ilike."*bob*",tournament_name.ilike."*bob*"))', "the rest -> the player or the event");
  eq(p0["deck_cards.card_id"], `in.(${card.p.map((p) => `"${p.id}"`).join(",")})`, "a card -> every printing of it");
  ok(/deck_cards!inner/.test(p0.select), "the card filter is an inner join");
  eq(p0.limit, 26, "one row past the page tells whether there is a next one");
  const desc = list.embeds[0].description;
  ok(/^1\. \*\*1st\*\* · Emerald\/Ruby · P0 — Worlds/m.test(desc), "a placing is printed when the event has one");
  ok(/^2\. Emerald\/Ruby · A\\_b\\\*c — Worlds/m.test(desc), "no placing, no rank; a player's name is escaped");
  const menu = list.components[0].components[0];
  eq(menu.max_values, 4, "up to four can be picked");
  eq(menu.options.length, 25, "25 a page");
  const older = list.components[2].components[1];
  ok(older.custom_id === DK.listId(lf, 1) && !older.disabled, "Older goes to page 2");

  // One event: its name is the title, the lines don't repeat it, and the ink menu refilters it.
  const evId = "f2240a3f-d0ac-4514-8af4-bc5b5f6b1c2a";
  const evDb = { async get(table, params) { asked.push({ table, params }); return table === "tournaments" ? [{ name: "Worlds" }] : table === "tournament_results_v" ? rows : []; } };
  const el = await DK.decksList({ db: evDb, index }, { ...lf, inks: ["Emerald", "Ruby"], event: evId, card: null, text: "" }, 0);
  ok(el.embeds[0].title === "Worlds" && !/Worlds/.test(el.embeds[0].description), "one event: its name is the title only");
  const im = el.components[1].components[0];
  eq(im.options.filter((o) => o.default).map((o) => o.value).join(","), "Emerald,Ruby", "the ink menu shows the inks in force");
  const refilter = DK.parseInkMenu(im.custom_id, ["Steel"]);
  ok(im.custom_id.length <= 100 && refilter.event === evId && refilter.inks.join() === "Steel" && refilter.page === 0, "ticking an ink keeps the event");
  eq(DK.parseListId(im.custom_id), null, "the ink menu isn't a page button");

  // The deck box: the chosen event's decks with nothing typed, a finish, a player, inks.
  const dc = async (v) => { asked.length = 0; const c = await DK.deckChoices({ db: evDb, index }, evId, v); return { c, p: asked[0] && asked[0].params }; };
  const none = await dc("");
  ok(none.c.length === 25 && none.c[0].value === DK.ALL_DECKS && /^Pick up to 4/.test(none.c[0].name) && none.c[1].name === "1st · P0 · Emerald/Ruby" && none.c[1].value === rows[0].deck_id, "deck box, nothing typed: “pick up to 4”, then 24 decks");
  eq(none.p.tournament_id, "eq." + evId, "…of the event picked beside it");
  eq((await dc("5th")).p.place_rank, "eq.5", "“5th” is a finish");
  eq((await dc("top 8")).p.place_rank, "lte.8", "“top 8” is a cut");
  const pi = (await dc("amber steel bob")).p;
  ok(pi.deck_inks === "cs.{Amber,Steel}" && pi.player_name === "ilike.*bob*", "inks and a player");
  asked.length = 0;
  ok((await DK.deckChoices({ db: evDb, index }, "wor", ""))[0].value === DK.ALL_DECKS && !asked.length, "an event typed but not picked: says so, reads nothing");

  // No event: the same box searches every event (Zaven, 12/22).
  const any = async (v) => { asked.length = 0; const c = await DK.deckChoices({ db: evDb, index }, undefined, v); return { c, p: asked[0].params }; };
  const all = await any("");
  ok(all.p.tournament_id === undefined && all.p.and === undefined && all.c[1].name === "1st · P0 · Emerald/Ruby · Worlds" && all.c.length === 25, "no event, nothing typed: the newest decks, each with its event");
  const mix = await any("core red green Tampa top 8 bob");
  ok(mix.p.tournament_format === "eq.core" && mix.p.deck_inks === "cs.{Emerald,Ruby}" && mix.p.place_rank === "lte.8"
    && mix.p.and === '(or(player_name.ilike."*tampa*",tournament_name.ilike."*tampa*"),or(player_name.ilike."*bob*",tournament_name.ilike."*bob*"))', "colors, a format, a finish, an event and a player together");
  eq(mix.c[0].value, "core red green Tampa top 8 bob", "“pick up to 4” carries what was typed");
  const yr = (await any("tampa 2026")).p;
  ok(yr.place_rank === undefined && /2026/.test(yr.and), "a year beside a name is not a finish");
  const yr2 = (await any("red green 2026")).p;
  ok(yr2.place_rank === undefined && /2026/.test(yr2.and) && (await any("red green 5")).p.place_rank === "eq.5", "a year beside colors is not a finish either; “5” is");
  ok(mix.c.every((x) => x.name.length <= 100 && x.value.length <= 100) && (await any("x".repeat(100))).c.every((x) => x.name.length <= 100 && x.value.length <= 100), "labels and values fit 100");

  // Clicking back into a box sends the chosen line's own words: same search, same list.
  for (const q of ["", "red green tampa", "x".repeat(100)]) {
    const a = await any(q), b = await any(a.c[0].name);
    ok(b.p.deck_inks === a.p.deck_inks && !/pick|list|newest/.test(b.p.and || "") && !b.c[0].name.includes("list: Pick"), `the “pick up to 4” line sent back searches ${JSON.stringify(q.slice(0, 20))} again`);
  }
  const wholeBack = await dc(none.c[0].name);
  ok(wholeBack.p.player_name === undefined && wholeBack.c[0].value === DK.ALL_DECKS, "…and with an event, every deck from it");
  asked.length = 0;
  await DK.eventChoices(evDb, "CCQ Kadu 2026 · Dec 19, 2026 · 65 players");
  eq(asked[0].params.and, "(name.ilike.*ccq*,name.ilike.*kadu*,name.ilike.*2026*)", "a chosen event's line sent back searches its name only");

  // The command itself: autocomplete reads the event beside the deck box; a picked deck is posted
  // publicly behind a private note; "all" and typed words open the list.
  const run = async (type, options) => {
    const pend = [], sent = [], drew = [];
    const res = await handleInteraction({ type, token: "a".repeat(40), member: { user: { id: "42" } }, data: { name: "decks", options: [{ type: 1, name: "tournament", options }] } }, {
      R, index, db: evDb, origin: "x", assets: null, appId: "app", poster: { url: "https://fn.example/p", key: "k", secret: "s" }, log: () => {}, waitUntil: (p) => pend.push(p),
      fetch: async (url, init) => { (url === "https://fn.example/p" ? drew : sent).push(JSON.parse(init.body)); return new Response('{"posted":true}', { status: 200 }); },
    });
    await Promise.all(pend);
    return { res, sent, drew };
  };
  const evOpt = { type: 3, name: "event", value: evId };
  eq((await run(4, [evOpt, { type: 3, name: "deck", value: "", focused: true }])).res.data.choices.length, 25, "autocomplete: the deck box lists the event's decks");
  const one = await run(2, [evOpt, { type: 3, name: "deck", value: rows[3].deck_id }]);
  ok(one.res.type === 4 && one.res.data.flags === 64 && one.drew.length === 1 && one.drew[0].deck_id === rows[3].deck_id && !one.sent.length, "a picked deck: a private note, one poster, no list");
  eq(DK.parseListId(one.res.data.components[0].components[0].custom_id).event, evId, "…and a button to the rest of the event");
  const every = await run(2, [evOpt, { type: 3, name: "deck", value: "all" }]);
  ok(every.res.type === 5 && !every.drew.length && every.sent[0].embeds[0].title === "Worlds", "“see every deck” opens the event's list");
  asked.length = 0;
  await run(2, [evOpt, { type: 3, name: "deck", value: "bob" }]);
  eq(asked.find((a) => a.table === "tournament_results_v").params.player_name, "ilike.*bob*", "words typed without picking filter the list");

  asked.length = 0;
  const wide = await run(2, [{ type: 3, name: "deck", value: "red green" }]);
  ok(asked[0].params.deck_inks === "cs.{Emerald,Ruby}" && asked[0].params.tournament_id === undefined && wide.sent[0].components[0].components[0].max_values === 4, "“red green” with no event: the list, up to 4 picks");
  const lone = await run(2, [{ type: 3, name: "deck", value: rows[3].deck_id }]);
  ok(lone.drew.length === 1 && lone.res.data.components.length === 0, "a deck picked with no event is posted");

  // Picking, part 1 — the deck-poster function's job (posterjob.js): each deck
  // is read again, drawn, posted on its own, publicly; a deck the public key
  // can't read comes back as a reason for the picker's note.
  const PJ = await mod("discord/src/posterjob.js");
  const okId = "00000000-0000-4000-8000-000000000001", goneId = "00000000-0000-4000-8000-000000000002";
  const ch = index.cards.find((c) => c.t === "Character" && c.p.length);
  const posts = [];
  const pdb = {
    async all(table, params) {
      const id = String(params.id || params.deck_id || "").replace("eq.", "");
      if (table === "decks") return id === okId ? [{ id: okId, name: "Hello", coconut_card: null, visibility: "public", share_token: null, user_id: null }] : [];
      if (table === "deck_cards") return [{ card_id: ch.p[0].id, quantity: 4 }];
      return [];
    },
    async rpc() { return "abcdefghjkmn"; },
    async get() { return []; },
  };
  const jobDeps = {
    db: pdb, index, origin: "https://bot.example", assets: null, appId: "app", log: () => {},
    fetch: async (url, init) => {
      const form = init.body instanceof FormData;
      posts.push({ url, json: JSON.parse(form ? init.body.get("payload_json") : init.body), files: form ? [...init.body.keys()].filter((k) => k.startsWith("files")).length : 0 });
      return new Response("{}", { status: 200 });
    },
  };
  const tok = "a".repeat(40);
  eq(JSON.stringify(await PJ.drawAndPost(jobDeps, { deckId: okId, token: tok, who: "42" })), '{"posted":true}', "a public deck is drawn and posted");
  ok(posts.length === 1 && posts[0].files === 1 && !posts[0].json.flags && /Shared by <@42>/.test(posts[0].json.content) && /packs\.ink\/\?d=abcdefghjkmn/.test(posts[0].json.content),
    "the poster is posted publicly, with who shared it and the deck's link");
  eq(posts[0].url, `https://discord.com/api/v10/webhooks/app/${tok}`, "the webhook is the function's own app id + the token, nothing else from the caller");
  ok(posts[0].json.allowed_mentions && posts[0].json.allowed_mentions.parse.length === 0, "nobody is pinged");
  eq((await PJ.drawAndPost(jobDeps, { deckId: goneId, token: tok, who: "42" })).skipped, "a deck that is no longer public", "a deck that isn't public is not posted");
  eq(posts.length, 1, "...and nothing went out for it");
  ok(PJ.isToken(tok) && !PJ.isToken("a/../b" + tok) && !PJ.isToken("") && PJ.isSnowflake("123456789012345678") && !PJ.isSnowflake("42<@&1>"),
    "the function takes a plain token and a numeric user id only");

  // Picking, part 2 — the Worker (postDecks): one function call per deck, in
  // order; a 546/503 is retried once, a timeout never (it may have posted);
  // the run stops at the budget; the picker alone hears what didn't go out.
  const { POSTER_BUDGET_MS } = await mod("discord/src/interactions.js");
  const ids4 = [1, 2, 3, 4].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
  let clock = 0;
  const calls = [], notes = [];
  const reply = (status, body) => new Response(JSON.stringify(body), { status });
  const answers = {
    [ids4[0]]: [reply(546, { code: "WORKER_RESOURCE_LIMIT" }), reply(200, { posted: true })],
    [ids4[1]]: [reply(200, { skipped: "a deck that is no longer public" })],
  };
  const pending2 = [];
  const t0 = Date.now();
  const res2 = await handleInteraction({ type: 3, token: tok, member: { user: { id: "42" } }, data: { custom_id: DK.pickId("t"), values: [...ids4, "not-a-uuid"] }, message: {} }, {
    R, index, db: pdb, origin: "https://bot.example", assets: null, appId: "app",
    poster: { url: "https://fn.example/deck-poster", key: "anon", secret: "s3cret" },
    now: () => clock, sleep: async () => {},
    fetch: async (url, init) => {
      if (url !== "https://fn.example/deck-poster") { notes.push(JSON.parse(init.body)); return new Response("{}", { status: 200 }); }
      const b = JSON.parse(init.body);
      calls.push({ ...b, secret: init.headers["x-poster-secret"] });
      if (b.deck_id === ids4[1]) clock = POSTER_BUDGET_MS - 2600;   // so the third deck's wait is ~2.6 s, not 15
      const queue = answers[b.deck_id];
      if (queue && queue.length) return queue.shift();
      // The third deck hangs until the Worker gives up on it; then the clock
      // has nearly run out, so the fourth is never asked for.
      return new Promise((_, rej) => init.signal.addEventListener("abort", () => { clock = POSTER_BUDGET_MS - 1000; rej(new Error("aborted")); }));
    },
    waitUntil: (p) => pending2.push(p), log: () => {},
  });
  await Promise.all(pending2);
  eq(res2.type, 6, "picking acknowledges the list without changing it");
  eq(calls.map((c) => c.deck_id.slice(-1)).join(","), "1,1,2,3", "deck 1 retried after a 546, deck 3 asked once (timed out), deck 4 never asked");
  ok(calls.every((c) => c.secret === "s3cret" && c.token === tok && c.user_id === "42"), "each call carries the shared secret, the token and the picker");
  ok(Date.now() - t0 < 10000, "a hung call is given up on inside the budget");
  eq(notes.length, 1, "one note to the picker");
  ok(notes[0].flags === 64 && /^Posted 1\. Couldn't post a deck that is no longer public, one deck \\\(it took too long/.test(notes[0].content) && /ran out of time/.test(notes[0].content),
    "the note says what went out and what didn't: " + (notes[0] && notes[0].content));

  // No secret synced yet: the picker is told, nothing is called.
  const notes3 = [], pending3 = [];
  await handleInteraction({ type: 3, token: tok, member: { user: { id: "42" } }, data: { custom_id: DK.pickId("t"), values: [okId] }, message: {} }, {
    R, index, db: pdb, origin: "x", assets: null, appId: "app", poster: { url: "https://fn.example/deck-poster", key: "anon", secret: null },
    fetch: async (url, init) => { notes3.push({ url, body: JSON.parse(init.body) }); return new Response("{}", { status: 200 }); },
    waitUntil: (p) => pending3.push(p), log: () => {},
  });
  await Promise.all(pending3);
  ok(notes3.length === 1 && notes3[0].body.flags === 64 && /aren't switched on/.test(notes3[0].body.content), "posters not set up: the picker is told, the function isn't called");

  // The Worker no longer draws: its bundle must not carry the poster (the
  // font alone is ~780 KB); the function's lib carries exactly the poster.
  const { moduleGraph, functionEntries } = await mod("discord/tools/build_poster_fn.mjs");
  const worker = moduleGraph(fileURLToPath(new URL("discord/src/index.js", ROOT))).map((f) => f.replace(/\\/g, "/"));
  ok(!worker.some((f) => /deckimage|deckposter|posterfont|posterjob/.test(f)), "the Worker's bundle has no poster code");
  // The lib follows index.ts's own imports: a module index.ts reaches for
  // directly (db.js) once went missing and the deploy failed to bundle.
  const entries = functionEntries().map((f) => f.replace(/\\/g, "/"));
  ok(entries.some((f) => f.endsWith("discord/src/posterjob.js")) && entries.some((f) => f.endsWith("discord/src/db.js")),
    "the function's lib is built from index.ts's own imports");
  const fn = moduleGraph(...functionEntries()).map((f) => f.replace(/\\/g, "/"));
  ok(fn.some((f) => f.endsWith("discord/src/deckimage.js")) && !fn.some((f) => /interactions|embeds|resolver/.test(f)), "the function's lib is the poster and no more");
}

console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
