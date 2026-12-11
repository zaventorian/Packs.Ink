// deckimage.js — the site's deck poster, drawn without a browser, for /decks.
//
// ⚠ ONE POSTER, TWO DRAWINGS (Zaven, 2026-12-06: "if we ever change one we
// change both"). The site draws this poster in DeckPosterModal (Index.html) and
// exports it with html2canvas at 2x; a Worker has no DOM, so this file repeats
// that layout pixel by pixel at the same 2x. What can be shared IS shared:
// every number, the card order, the labels and the colours come from the
// site's own functions (posterDeckCards, posterDeckCosts, posterInkSlices…,
// copied verbatim into site.generated.js, guarded). What can't — sizes,
// spacing, fonts — is mirrored here with the site's CSS value beside each one,
// and the guard fingerprints the site's poster render: change the site's
// layout and the guard fails until this file is changed to match and the
// fingerprint (POSTER_LAYOUT_FINGERPRINT) is refreshed. See
// docs/claude/discord-bot.md "2026-12-06: /decks".
//
//
// Everything below is in the poster's CSS pixels; px() turns them into image
// pixels. Card pictures are baked at build time (tools/bake_thumbs.mjs) at
// exactly the size a 7-column grid cell is at 2x, so drawing one is a copy.

import { POSTER_FONTS } from "./posterfont.generated.js";
import { encodePNGNative } from "./png.js";
import qrcode from "../../vendor/qrcode.js";
import * as S from "./site.generated.js";

// The site's poster layout this file draws: a fingerprint of Index.html between
// its DECK-POSTER-LAYOUT markers. scripts/test_discord_bot.mjs fails when the
// site's changes; redraw here to match, then paste the new one (Zaven,
// 2026-12-06: "if we ever change one we change both").
export const POSTER_LAYOUT_FINGERPRINT = "0cbe21dd667d1d7d";
export const SCALE = 2;          // html2canvas exports the poster at 2x
export const POSTER_W = 1000;    // .deck-poster{min-width:1000px}
export const COLS = 7;           // the poster's default column count
const PAD = 24, GAP = 10;        // padding:24, grid gap:10
// The width of one grid column, and so of every card picture: what the
// thumbnails are baked at (tools/bake_thumbs.mjs reads it from here).
export const CELL_W = (POSTER_W - 2 * PAD - (COLS - 1) * GAP) / COLS;
export const THUMB_W = Math.round(CELL_W * SCALE), THUMB_H = Math.round(CELL_W * 1.4 * SCALE);
// One card picture per printing, baked by tools/bake_thumbs.mjs into
// public/thumb/ and fetched from the Worker's static assets: one naming rule
// for both sides.
// The logo, baked by the same tool at exactly the size the header draws it
// (78px tall at 2x), so the Worker never resamples it.
export const LOGO_FILE = "packs-ink-logo.png";
export const LOGO_H = 78;
// Format Coconut's leader tile: the grid's first cell, 2 columns by 2 rows.
// Its pictures are baked at the size it is drawn (tools/bake_thumbs.mjs):
// with a bonus card the leader is 78% of the cell wide at the art's own
// height and the bonus 56% wide; without one the leader covers the cell.
export const leaderFile = (cn, withBonus) => `coconut-${String(cn).padStart(3, "0")}${withBonus ? "-b" : ""}.png`;
export const bonusFile = (slug) => `coconut-bonus-${String(slug).replace(/[^A-Za-z0-9-]/g, "_")}.png`;
export function leaderCell() { return { w: 2 * CELL_W + GAP, h: 2 * portraitH() + GAP }; }
export function leaderBakeSize(withBonus) {
  const { w, h } = leaderCell();
  return withBonus ? { w: px(0.78 * w), h: null } : { w: px(w), h: px(h) };
}
export function bonusBakeSize() { return { w: px(0.56 * leaderCell().w), h: null }; }
export const thumbFile = (id) =>
  String(id).toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") + ".png";
const px = (v) => Math.round(v * SCALE);

// ── colours ──────────────────────────────────────────────────────────────
const hex = (h) => {
  const s = String(h).replace("#", "");
  const f = s.length === 3 ? s.split("").map((c) => c + c).join("") : s;
  return [parseInt(f.slice(0, 2), 16), parseInt(f.slice(2, 4), 16), parseInt(f.slice(4, 6), 16)];
};
const WHITE = [255, 255, 255], BLACK = [0, 0, 0];
const TEXT = WHITE;                                  // textColor (dark/ink backgrounds)
const SUB = [WHITE, 0.72];                           // subColor rgba(255,255,255,0.72)
const PANEL_LINE = [WHITE, 0.16];                    // panelLine rgba(255,255,255,0.16)
const PANEL_BG = [BLACK, 0.2];                       // rgba(0,0,0,0.2)
const AMBER = [245, 158, 11];                        // #f59e0b, the banner's rgba(245,158,11,…)
const GOLD = [251, 191, 36];                         // #fbbf24, Coconut's "＋ BONUS" tag

// ── raster ───────────────────────────────────────────────────────────────
// How much of the pixel centred at (cx, cy) a rounded box covers, 0..1:
// edges and corners anti-aliased over one pixel.
function boxCov(cx, cy, x, y, w, h, r) {
  if (w <= 0 || h <= 0) return 0;
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  let cov = Math.max(0, Math.min(1, cx + 0.5 - x)) * Math.max(0, Math.min(1, x + w - (cx - 0.5)))
    * Math.max(0, Math.min(1, cy + 0.5 - y)) * Math.max(0, Math.min(1, y + h - (cy - 0.5)));
  if (r > 0 && cov > 0) {
    const dx = cx < x + r ? x + r - cx : cx > x + w - r ? cx - (x + w - r) : 0;
    const dy = cy < y + r ? y + r - cy : cy > y + h - r ? cy - (y + h - r) : 0;
    if (dx > 0 && dy > 0) cov = Math.min(cov, Math.max(0, Math.min(1, r - Math.hypot(dx, dy) + 0.5)));
  }
  return cov;
}
class Raster {
  constructor(w, h) { this.w = w; this.h = h; this.px = new Uint8Array(w * h * 3); }
  blend(x, y, c, a) {
    if (a <= 0 || x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const i = (y * this.w + x) * 3, p = this.px;
    if (a >= 1) { p[i] = c[0]; p[i + 1] = c[1]; p[i + 2] = c[2]; return; }
    const k = (a * 256) | 0, j = 256 - k;
    p[i] = (c[0] * k + p[i] * j) >> 8; p[i + 1] = (c[1] * k + p[i + 1] * j) >> 8; p[i + 2] = (c[2] * k + p[i + 2] * j) >> 8;
  }
  // A rounded rectangle in image pixels, anti-aliased on its corners and edges.
  roundRect(x, y, w, h, r, c, a = 1) {
    if (w <= 0 || h <= 0 || a <= 0) return;
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    // Pixels clear of the corners' columns only need the row's vertical
    // coverage; boxCov runs on the edges and corners alone.
    const x0 = Math.floor(x), x1 = Math.ceil(x + w), mid0 = Math.ceil(x + r), mid1 = Math.floor(x + w - r);
    for (let py = Math.max(0, Math.floor(y)); py < Math.min(this.h, Math.ceil(y + h)); py++) {
      const cy = py + 0.5;
      const vy = Math.max(0, Math.min(1, cy + 0.5 - y)) * Math.max(0, Math.min(1, y + h - (cy - 0.5)));
      for (let qx = Math.max(0, x0); qx < Math.min(this.w, x1); qx++) {
        const cov = qx >= mid0 && qx + 1 <= mid1 ? vy : boxCov(qx + 0.5, cy, x, y, w, h, r);
        if (cov > 0) this.blend(qx, py, c, cov * a);
      }
    }
  }
  // A border: the box's coverage less the coverage of the box inset by t.
  ring(x, y, w, h, r, t, c, a = 1) {
    for (let py = Math.floor(y); py < Math.ceil(y + h); py++) for (let qx = Math.floor(x); qx < Math.ceil(x + w); qx++) {
      const cov = boxCov(qx + 0.5, py + 0.5, x, y, w, h, r) - boxCov(qx + 0.5, py + 0.5, x + t, y + t, w - 2 * t, h - 2 * t, Math.max(0, r - t));
      if (cov > 0) this.blend(qx, py, c, cov * a);
    }
  }
  // A box turned by `ang` (radians, clockwise) about (ox, oy), its top left
  // corner: fill(u, v) gives [rgb, alpha] at a point in the box's own frame
  // (image px), or null; [u0, v0]-[u1, v1] bounds what it can paint.
  rotated(ox, oy, ang, u0, v0, u1, v1, fill) {
    const c = Math.cos(ang), s = Math.sin(ang);
    const pts = [[u0, v0], [u1, v0], [u0, v1], [u1, v1]].map(([u, v]) => [ox + u * c - v * s, oy + u * s + v * c]);
    const X0 = Math.max(0, Math.floor(Math.min(...pts.map((p) => p[0])))), X1 = Math.min(this.w, Math.ceil(Math.max(...pts.map((p) => p[0]))));
    const Y0 = Math.max(0, Math.floor(Math.min(...pts.map((p) => p[1])))), Y1 = Math.min(this.h, Math.ceil(Math.max(...pts.map((p) => p[1]))));
    for (let Y = Y0; Y < Y1; Y++) for (let X = X0; X < X1; X++) {
      const dx = X + 0.5 - ox, dy = Y + 0.5 - oy;
      const f = fill(dx * c + dy * s, -dx * s + dy * c);
      if (f) this.blend(X, Y, f[0], f[1]);
    }
  }
  // RGB pixels (w x h) copied in at (x, y), clipped to a rounded rectangle.
  image(img, x, y, r) {
    const X = Math.round(x), Y = Math.round(y), { w, h } = img, p = this.px, W = this.w;
    for (let j = 0; j < h; j++) {
      const ty = Y + j;
      if (ty < 0 || ty >= this.h) continue;
      const dyc = j + 0.5 < r ? r - (j + 0.5) : j + 0.5 > h - r ? j + 0.5 - (h - r) : 0;
      for (let i = 0; i < w; i++) {
        const tx = X + i;
        if (tx < 0 || tx >= W) continue;
        const s = (j * w + i) * (img.alpha ? 4 : 3);
        let a = img.alpha ? img.data[s + 3] / 255 : 1;
        if (dyc > 0) {
          const dxc = i + 0.5 < r ? r - (i + 0.5) : i + 0.5 > w - r ? i + 0.5 - (w - r) : 0;
          if (dxc > 0) a *= Math.max(0, Math.min(1, r - Math.hypot(dxc, dyc) + 0.5));
        }
        if (a <= 0) continue;
        const d = (ty * W + tx) * 3;
        if (a >= 1) { p[d] = img.data[s]; p[d + 1] = img.data[s + 1]; p[d + 2] = img.data[s + 2]; }
        else this.blend(tx, ty, [img.data[s], img.data[s + 1], img.data[s + 2]], a);
      }
    }
  }
}

// ── type ─────────────────────────────────────────────────────────────────
const FACES = {};
function face(name) {
  if (FACES[name]) return FACES[name];
  const f = POSTER_FONTS[name];
  const bin = atob(f.data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return (FACES[name] = { ...f, bytes });
}
const glyph = (f, ch) => f.glyphs[ch.codePointAt(0)] || f.glyphs[63];
// font-variant-numeric: tabular-nums — every digit takes the widest digit's
// advance, the glyph centred in it (the font's own tnum figures are not baked).
const DIGITS = "0123456789";
const tnumAdv = (f) => (f.tnumAdv ??= Math.max(...[...DIGITS].map((d) => glyph(f, d)[4])));
const advOf = (f, ch, tnum) => (tnum && DIGITS.includes(ch) ? tnumAdv(f) : glyph(f, ch)[4]);
// Width in image pixels of `str` in face `name`, scaled by k, with letter
// spacing `ls` (CSS px) after every character, as CSS adds it.
export function textWidth(str, name, { k = 1, ls = 0, tnum = false } = {}) {
  const f = face(name);
  let w = 0;
  for (const ch of String(str)) w += advOf(f, ch, tnum) * k + ls * SCALE;
  return w;
}
// Draw `str` with its baseline at image-pixel y. Glyphs are 4-bit alpha,
// sampled bilinearly when scaled (the title steps down from its baked 34px).
function drawText(R, str, x, y, name, color, { a = 1, k = 1, ls = 0, tnum = false } = {}) {
  const f = face(name), b = f.bytes;
  const nib = (o) => (b[o >> 1] >> ((o & 1) ? 0 : 4)) & 15;
  let pen = x;
  for (const ch of String(str)) {
    const [gw, gh, ox, oy, own, off] = glyph(f, ch);
    const adv = advOf(f, ch, tnum), shift = (adv - own) / 2;
    if (gw && gh) {
      const W = Math.ceil(gw * k), H = Math.ceil(gh * k), X = Math.round(pen + (ox + shift) * k), Y = Math.round(y + oy * k);
      for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
        let v;
        if (k === 1) v = nib(off + j * gw + i);
        else {
          const sx = Math.min(gw - 1, (i + 0.5) / k - 0.5), sy = Math.min(gh - 1, (j + 0.5) / k - 0.5);
          const x0 = Math.max(0, Math.floor(sx)), y0 = Math.max(0, Math.floor(sy));
          const x1 = Math.min(gw - 1, x0 + 1), y1 = Math.min(gh - 1, y0 + 1), fx = Math.max(0, sx - x0), fy = Math.max(0, sy - y0);
          v = (nib(off + y0 * gw + x0) * (1 - fx) + nib(off + y0 * gw + x1) * fx) * (1 - fy)
            + (nib(off + y1 * gw + x0) * (1 - fx) + nib(off + y1 * gw + x1) * fx) * fy;
        }
        if (v) R.blend(X + i, Y + j, color, (v / 15) * a);
      }
    }
    pen += adv * k + ls * SCALE;
  }
  return pen - x;
}
// Cut to fit `max` image pixels with an ellipsis (text-overflow: ellipsis).
function fitText(str, name, max, opts) {
  str = String(str);
  if (textWidth(str, name, opts) <= max) return str;
  const chars = [...str];
  while (chars.length && textWidth(chars.join("") + "…", name, opts) > max) chars.pop();
  return chars.join("").trimEnd() + "…";
}
// Word-wrap into lines of at most `max` image pixels (a long title wraps on the site).
function wrapText(str, name, max, opts) {
  const words = String(str).split(/\s+/).filter(Boolean), lines = [];
  let line = "";
  for (const w of words) {
    const next = line ? line + " " + w : w;
    if (!line || textWidth(next, name, opts) <= max) line = next;
    else { lines.push(line); line = w; }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [""];
}
// CSS line box: a line of font-size F at line-height L puts its baseline at
// top + (L*F - (ascent+descent))/2 + ascent, measured in the face's own metrics.
function baselineIn(name, top, cssSize, lineHeight, k = 1) {
  const f = face(name);
  const asc = f.ascent * k, desc = f.descent * k, box = lineHeight * cssSize * SCALE;
  return top + (box - (asc + desc)) / 2 + asc;
}
// CSS "line-height: normal" for Nunito Sans ≈ 1.364 (its ascent + descent).
const NORMAL_LH = (name) => { const f = face(name); return (f.ascent + f.descent) / f.size; };
// A portrait card's <img> is inline, so its cell is a line box: the body's
// 14px Nunito Sans leaves its descent under the picture (~5px a row).
function portraitH() { return CELL_W * 1.4 + 14 * face("foot").descent / face("foot").size; }

// ── PNG in (thumbnails and the logo) ─────────────────────────────────────
// 8-bit RGB (2), palette (3, with tRNS) and RGBA (6), non-interlaced: what
// tools/bake_thumbs.mjs writes. Inflated by the platform (DecompressionStream);
// only the row filters run here.
export async function decodePNG(buf, inflate = inflateNative) {
  const b = new Uint8Array(buf), dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let p = 8, w = 0, h = 0, ct = 0, plte = null, trns = null;
  const idat = [];
  while (p + 8 <= b.length) {
    const len = dv.getUint32(p), type = String.fromCharCode(b[p + 4], b[p + 5], b[p + 6], b[p + 7]);
    const d = b.subarray(p + 8, p + 8 + len);
    if (type === "IHDR") { w = dv.getUint32(p + 8); h = dv.getUint32(p + 12); ct = b[p + 17]; if (b[p + 16] !== 8 || b[p + 20] !== 0) throw new Error("png: 8-bit non-interlaced only"); }
    else if (type === "PLTE") plte = d;
    else if (type === "tRNS") trns = d;
    else if (type === "IDAT") idat.push(d);
    else if (type === "IEND") break;
    p += 12 + len;
  }
  const z = new Uint8Array(idat.reduce((s, d) => s + d.length, 0));
  let o = 0;
  for (const d of idat) { z.set(d, o); o += d.length; }
  const raw = await inflate(z);
  const bpp = ct === 6 ? 4 : ct === 2 ? 3 : 1, stride = w * bpp;
  const out = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], s = y * (stride + 1) + 1, r = y * stride, u = r - stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[r + x - bpp] : 0, bb = y ? out[u + x] : 0, c = x >= bpp && y ? out[u + x - bpp] : 0;
      let v = raw[s + x];
      if (f === 1) v += a; else if (f === 2) v += bb; else if (f === 3) v += (a + bb) >> 1;
      else if (f === 4) { const q = a + bb - c, pa = Math.abs(q - a), pb = Math.abs(q - bb), pc = Math.abs(q - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? bb : c; }
      out[r + x] = v;
    }
  }
  if (ct !== 3) return { w, h, data: out, alpha: ct === 6 };
  const alpha = !!trns;
  const data = new Uint8Array(w * h * (alpha ? 4 : 3));
  for (let i = 0, n = w * h; i < n; i++) {
    const k = out[i], d = i * (alpha ? 4 : 3);
    data[d] = plte[k * 3]; data[d + 1] = plte[k * 3 + 1]; data[d + 2] = plte[k * 3 + 2];
    if (alpha) data[d + 3] = k < trns.length ? trns[k] : 255;
  }
  return { w, h, data, alpha };
}
async function inflateNative(z) {
  const s = new Blob([z]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

// ── the poster ───────────────────────────────────────────────────────────
// deck: {name, coconut_card}; tournamentContext: {tournament_name, place,
// num_players, player_name} or null; creatorName; deckCards: [{card_id,
// quantity}]; cardById: {card_id: [meta]} with the fields posterDeckCards and
// friends read; costs: posterDeckCosts' totals; thumbs: Map card_id -> decoded
// picture (portrait THUMB_W x THUMB_H, a landscape card already turned);
// logo: decoded RGBA; linkUrl: the QR's and footer's link, or null (a private
// deck has none on the site either); dateStr: "12/6/2026"; leaderArt /
// bonusArt: a Coconut deck's baked leader and bonus pictures, or null.
export async function drawDeckPoster({ deck, tournamentContext = null, creatorName = null, deckCards, cardById,
  costs, thumbs, logo, linkUrl = null, dateStr = "", leaderArt = null, bonusArt = null }) {
  const cards = S.posterDeckCards(deckCards, cardById, deck.coconut_card);
  const coconut = S.getCoconutCard(deck.coconut_card);
  const deckInks = S.posterDeckInks(cards);
  const stats = S.posterDeckStats(cards);
  const buckets = S.posterCostBuckets(cards);
  const curveMax = S.posterCurveMax(buckets);
  const totalCount = cards.reduce((s, c) => s + c.quantity, 0);
  const W = px(POSTER_W), inner = POSTER_W - 2 * PAD;

  // ── measure the header ──
  const title = S.deckDisplayTitle(deck, tournamentContext);
  const titleSize = S.posterTitleSize(title);           // 34 / 26 / 20 (CSS px)
  const tk = titleSize / 34;
  const meta = S.posterMetaLine(deck, tournamentContext, creatorName);
  const inkLabel = S.posterInkLabel(deckInks, coconut);
  const costRows = [["Non-foil", costs.nonFoil], ["Foil", costs.foil], ["Max rarity", costs.maxRarity]];
  const usd = (n) => "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  // Cost strip: padding 8px 4px, each cell padding 0 14px, 1px separators, 1px border.
  const cellW = costRows.map(([l, v]) => Math.max(textWidth(l.toUpperCase(), "label", { ls: 0.6 }), textWidth(usd(v), "value", { tnum: true })) / SCALE + 28);
  const stripW = costRows.length ? cellW.reduce((s, w) => s + w, 0) + (costRows.length - 1) + 8 + 2 : 0;
  const stripH = 8 * 2 + 9 * 1 + 4 + 17 * 1.2 + 2;
  const QR = 78;
  const logoW = logo ? (logo.w / logo.h) * LOGO_H : 0;
  const titleMaxW = inner - (logo ? logoW + 16 : 0) - (stripW ? stripW + 16 : 0) - (linkUrl ? QR + 16 : 0);
  const titleLines = wrapText(title, "title", px(titleMaxW), { k: tk, ls: -0.3 });
  const titleBlockH = titleLines.length * titleSize * 1.05 + 8 + Math.max(14 * NORMAL_LH("meta"), 12 * NORMAL_LH("pill") + 6);
  const headRowH = Math.max(logo ? LOGO_H : 0, titleBlockH, stripW ? stripH : 0, linkUrl ? QR : 0);

  // ── measure the stats panel ──
  const inkSlices = S.posterInkSlices(cards);
  const charts = [
    ["Inks", inkSlices, totalCount, ["CARDS"]],
    ["Inkwell", S.posterInkwellSlices(stats), stats.inkable, ["INKABLE"]],
    ["Types", S.posterTypeSlices(stats), cards.length, ["UNIQUE", "CARDS"]],
  ].map(([label, slices, center, sub]) => ({ label, slices, center, sub, shape: S.posterLegendShape(slices) }));
  const headH = 9 * NORMAL_LH("label") + 6;            // dashHead: 9px, marginBottom 6
  const legRowH = (shape) => (shape.cols === 2 ? 10 : 11) * 1.15;
  const chartH = (c) => headH + 74 + 8 + c.shape.rows * legRowH(c.shape) + Math.max(0, c.shape.rows - 1) * (c.shape.cols === 2 ? 2 : 3);
  const panelInnerH = Math.max(headH + 130, ...charts.map(chartH));
  const panelH = panelInnerH + 24 + 2;                  // padding 12px 16px + 1px border

  // ── lay out the grid (CSS Grid auto-placement, spans for landscape runs) ──
  // A Coconut leader takes the first 2x2 cells; auto-placement flows the
  // cards around it (sparse: the cursor only moves forward).
  const groups = S.groupLandscapeRuns(cards);
  const placed = [], taken = new Set();
  if (coconut) for (const r of [0, 1]) for (const c of [0, 1]) taken.add(r * COLS + c);
  let row = 0, col = 0;
  for (const g of groups) {
    const span = g.landscape ? S.landscapeRunSpan(g.items.length, COLS) : 1;
    for (;;) {
      if (col + span > COLS) { row++; col = 0; continue; }
      let free = true;
      for (let c = col; c < col + span; c++) if (taken.has(row * COLS + c)) free = false;
      if (free) break;
      col++;
    }
    placed.push({ g, row, col, span });
    for (let c = col; c < col + span; c++) taken.add(row * COLS + c);
    col += span;
    if (col >= COLS) { row++; col = 0; }
  }
  const rows = Math.max(placed.length ? placed[placed.length - 1].row + 1 : 0, coconut ? 2 : 0);
  const cardH = portraitH();
  const lscapeH = S.POSTER_LSCAPE_BADGE_ROOM + CELL_W;  // paddingTop + a 7/5 box 1.4W wide
  // A row the leader holds alone is a portrait row.
  const rowH = Array.from({ length: rows }, (_, r) =>
    Math.max(coconut && r < 2 ? cardH : 0, ...placed.filter((p) => p.row === r).map((p) => (p.g.landscape ? lscapeH : cardH))));
  const gridH = rowH.reduce((s, h) => s + h, 0) + Math.max(0, rows - 1) * GAP;
  const footH = 11 * NORMAL_LH("foot");
  // ── measure the "Not tournament legal" banner (between the panel and the grid) ──
  // The site prints checkDeckLegality's issues on the poster; its one rulebook
  // (copied verbatim) is what decides, the event's format included (a Super
  // Sealed deck has no banner). Box: padding 9px 12px + 1px border, radius 8,
  // marginBottom 12. Title line: 10px/800 uppercase, letter-spacing 0.6, after
  // a 14px warn icon; measured in Chromium, the line box is 15.4px tall with
  // the text's own box 1.8px down it. Issues: 11px/400, line-height 1.5.
  const issues = (() => {
    try { return S.checkDeckLegality({ ...deck, cards: deckCards }, cardById, null, tournamentContext?.tournament_format, tournamentContext?.event_date).issues || []; }
    catch { return []; }
  })();
  const issueLines = issues.length ? wrapText(issues.join(" · "), "leg", px(inner - 2 - 24)) : [];
  const bannerH = issues.length ? 2 + 18 + 15.4 + 3 + issueLines.length * 16.5 : 0;
  const bannerSpace = bannerH ? bannerH + 12 : 0;
  const H = PAD + headRowH + 14 + panelH + 16 + bannerSpace + gridH + 16 + footH + PAD;

  // ── background: the deck's two top inks corner to corner (bgStyle "ink") ──
  const R = new Raster(W, px(H));
  const colors = S.posterBgColors(deckInks).map(hex);
  const flat = colors.length ? colors[colors.length - 1] : hex("#0a0a0a");   // bgFlat
  {
    const c0 = colors.length === 2 ? colors[0] : colors.length === 1 ? colors[0] : hex("#2a2a2a");
    const c1 = colors.length === 2 ? colors[1] : colors.length === 1 ? hex("#0d0a1f") : hex("#0a0a0a");
    const diag = colors.length === 2;   // 135deg; otherwise 180deg (top to bottom)
    const w = R.w, h = R.h, len = diag ? (w + h) / Math.SQRT2 : h;
    const row = new Uint8Array(w * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        // 135deg: the gradient line runs top-left -> bottom-right, length (w+h)/√2.
        const t = diag ? ((x - w / 2) + (y - h / 2)) / Math.SQRT2 / len + 0.5 : (y + 0.5) / h;
        const u = Math.max(0, Math.min(1, t));
        row[x * 3] = c0[0] + (c1[0] - c0[0]) * u; row[x * 3 + 1] = c0[1] + (c1[1] - c0[1]) * u; row[x * 3 + 2] = c0[2] + (c1[2] - c0[2]) * u;
      }
      R.px.set(row, y * w * 3);
    }
    // borderRadius:10 — outside the corners is html2canvas's backgroundColor (bgFlat).
    const rr = px(10);
    for (let y = 0; y < rr; y++) for (let x = 0; x < rr; x++) {
      const d = Math.hypot(rr - (x + 0.5), rr - (y + 0.5)) - rr;
      const a = Math.max(0, Math.min(1, d + 0.5));
      if (a > 0) for (const [X, Y] of [[x, y], [w - 1 - x, y], [x, h - 1 - y], [w - 1 - x, h - 1 - y]]) R.blend(X, Y, flat, a);
    }
  }

  // ── header row (alignItems: center, gap 16) ──
  let x = PAD;
  const top = PAD, mid = top + headRowH / 2;
  if (logo) {
    // drop-shadow(0 2px 5px rgba(0,0,0,0.4)) under the logo's own shape is left
    // out: on the ink gradient it is a few percent of darkening at the edge.
    R.image(scaleImage(logo, px(logoW), px(LOGO_H)), px(x), px(mid - LOGO_H / 2), 0);
    x += logoW + 16;
  }
  {
    let ty = mid - titleBlockH / 2;
    for (const line of titleLines) {
      drawText(R, line, px(x), baselineIn("title", px(ty), titleSize, 1.05, tk), "title", TEXT, { k: tk, ls: -0.3 });
      ty += titleSize * 1.05;
    }
    ty += 8;
    // meta (Cinzel 500 14px, subColor, ellipsis) then the ink pill, gap 10.
    const pillTextW = textWidth(inkLabel, "pill") / SCALE, pillW = pillTextW + 20, pillH = 12 * NORMAL_LH("pill") + 6;
    const rowLineH = Math.max(14 * NORMAL_LH("meta"), pillH);
    let mx = x;
    if (meta) {
      const m = fitText(meta, "meta", px(titleMaxW - pillW - 10));
      drawText(R, m, px(mx), baselineIn("meta", px(ty + (rowLineH - 14 * NORMAL_LH("meta")) / 2), 14, NORMAL_LH("meta")), "meta", SUB[0], { a: SUB[1] });
      mx += textWidth(m, "meta") / SCALE + 10;
    }
    const py = ty + (rowLineH - pillH) / 2;
    R.roundRect(px(mx), px(py), px(pillW), px(pillH), px(12), WHITE, 0.18);
    drawText(R, inkLabel, px(mx + 10), baselineIn("pill", px(py + 3), 12, NORMAL_LH("pill")), "pill", TEXT);
  }
  let rx = PAD + inner;
  if (linkUrl) {
    rx -= QR;
    drawQr(R, linkUrl, rx, mid - QR / 2);
    rx -= 16;
  }
  if (stripW) {
    rx -= stripW;
    const sy = mid - stripH / 2;
    R.roundRect(px(rx), px(sy), px(stripW), px(stripH), px(10), PANEL_BG[0], PANEL_BG[1]);
    R.ring(px(rx), px(sy), px(stripW), px(stripH), px(10), px(1), PANEL_LINE[0], PANEL_LINE[1]);
    let cx = rx + 1 + 4;
    costRows.forEach(([l, v], i) => {
      if (i) { R.roundRect(px(cx), px(sy + 1 + 8), Math.max(1, px(1)), px(stripH - 2 - 16), 0, PANEL_LINE[0], PANEL_LINE[1]); cx += 1; }
      drawText(R, l.toUpperCase(), px(cx + 14), baselineIn("label", px(sy + 1 + 8), 9, 1), "label", SUB[0], { a: SUB[1], ls: 0.6 });
      drawText(R, usd(v), px(cx + 14), baselineIn("value", px(sy + 1 + 8 + 9 + 4), 17, 1.2), "value", TEXT, { tnum: true });
      cx += cellW[i];
    });
  }

  // ── the stats panel ──
  const panelTop = PAD + headRowH + 14;
  R.roundRect(px(PAD), px(panelTop), px(inner), px(panelH), px(12), PANEL_BG[0], PANEL_BG[1]);
  R.ring(px(PAD), px(panelTop), px(inner), px(panelH), px(12), px(1), PANEL_LINE[0], PANEL_LINE[1]);
  const pTop = panelTop + 1 + 12, pLeft = PAD + 1 + 16, pRight = PAD + inner - 1 - 16;
  const chartsW = charts.reduce((s, c) => s + c.shape.width + 33, 0);   // +16 pad, +16 margin, +1 border
  const curveW = pRight - pLeft - chartsW;
  dashHead(R, "Cost curve", pLeft, pTop);
  drawCurve(R, buckets, curveMax, pLeft, pTop + headH, curveW, panelInnerH - headH);
  let cx = pLeft + curveW;
  for (const c of charts) {
    cx += 16;
    R.roundRect(px(cx), px(pTop), Math.max(1, px(1)), px(panelInnerH), 0, PANEL_LINE[0], PANEL_LINE[1]);
    cx += 1 + 16;
    dashHead(R, c.label, cx, pTop);
    drawDonut(R, c.slices, c.center, c.sub, cx + (c.shape.width - 74) / 2, pTop + headH);
    drawLegend(R, c.slices, c.shape, cx, pTop + headH + 74 + 8);
    cx += c.shape.width;
  }

  // ── the banner ──
  if (bannerH) {
    const by = panelTop + panelH + 16;
    R.roundRect(px(PAD), px(by), px(inner), px(bannerH), px(8), AMBER, 0.16);
    R.ring(px(PAD), px(by), px(inner), px(bannerH), px(8), px(1), AMBER, 0.4);
    const tx = PAD + 1 + 12, ty = by + 1 + 9;
    drawWarnIcon(R, tx, ty, 14, AMBER);
    const label = (" Not tournament legal" + (coconut ? " — " + S.COCONUT_SET_NAME : "")).toUpperCase();
    drawText(R, label, px(tx + 14), baselineIn("warn", px(ty + 1.8), 10, NORMAL_LH("warn")), "warn", AMBER, { ls: 0.6 });
    let ly = ty + 15.4 + 3;
    for (const line of issueLines) {
      drawText(R, line, px(tx), baselineIn("leg", px(ly), 11, 1.5), "leg", TEXT);
      ly += 16.5;
    }
  }

  // ── the cards ──
  const gridTop = panelTop + panelH + 16 + bannerSpace;
  const rowTop = [];
  for (let r = 0, y = gridTop; r < rows; r++) { rowTop.push(y); y += rowH[r] + GAP; }
  if (coconut) drawLeader(R, coconut, PAD, gridTop, 2 * CELL_W + GAP, rowH[0] + GAP + rowH[1], leaderArt, bonusArt);
  for (const p of placed) {
    const cellX = PAD + p.col * (CELL_W + GAP), cellY = rowTop[p.row];
    if (!p.g.landscape) { drawCard(R, p.g.items[0], cellX, cellY, false, thumbs, !coconut || p.g.items[0].quantity > 1); continue; }
    // A run of Locations: each 1.4W wide, a 10px gap apart, flex-start, under
    // the badge room (see landscapeRunCardWidth / POSTER_LSCAPE_BADGE_ROOM).
    let lx = cellX;
    for (const c of p.g.items) {
      drawCard(R, c, lx, cellY + S.POSTER_LSCAPE_BADGE_ROOM, true, thumbs, !coconut || c.quantity > 1);
      lx += CELL_W * 1.4 + GAP;
    }
  }

  // ── footer: date left, link right (alignItems: flex-end) ──
  const footTop = gridTop + gridH + 16;
  drawText(R, `packs.ink · ${dateStr}`, px(PAD), baselineIn("foot", px(footTop), 11, NORMAL_LH("foot")), "foot", TEXT, { a: 0.85, ls: 0.3 });
  if (linkUrl) {
    const u = S.displayUrl(linkUrl);
    const w = textWidth(u, "url");
    drawText(R, u, px(PAD + inner) - w, baselineIn("url", px(footTop + footH - 10 * NORMAL_LH("url")), 10, NORMAL_LH("url")), "url", TEXT);
  }
  return { png: await encodePNGNative(R.px, R.w, R.h), w: R.w, h: R.h, cards };
}

function dashHead(R, label, x, y) {
  drawText(R, label.toUpperCase(), px(x), baselineIn("label", px(y), 9, NORMAL_LH("label")), "label", SUB[0], { a: SUB[1], ls: 0.6 });
}

// The curve: an SVG 600 wide, its height following the box (130..320), drawn
// "xMinYMax meet" — so scaled to fit, flush left and bottom.
function drawCurve(R, buckets, curveMax, x, y, w, h) {
  const VW = 600, padR = 16, padT = 18, padB = 26;
  const VH = w > 0 ? Math.max(130, Math.min(320, Math.round(VW * h / w))) : 130;
  const s = Math.min(w / VW, h / VH), ox = x, oy = y + h - VH * s;
  const X = (v) => ox + v * s, Y = (v) => oy + v * s;
  const innerW = VW - padR, innerH = VH - padT - padB, bw = (innerW / 9) * 0.78;
  const yScale = (v) => (v / curveMax) * innerH;
  // axis: stroke subColor, 0.6 wide, at H - padB + 0.5
  R.roundRect(px(X(0)), px(Y(VH - padB + 0.5)) - px(0.3 * s), px((innerW) * s), Math.max(1, px(0.6 * s)), 0, SUB[0], SUB[1]);
  for (let i = 0; i < 9; i++) {
    const bucket = buckets[i];
    const total = Object.values(bucket).reduce((a, v) => a + v, 0);
    const bx = (innerW / 9) * i;
    let yc = VH - padB;
    for (const key of S.posterOrderedSegments(bucket)) {
      const v = bucket[key] || 0;
      if (v <= 0) continue;
      const hh = yScale(v);
      const rect = [X(bx), Y(yc - hh), bw * s, hh * s];
      if (key.includes("/")) {
        // 135deg hard-stop gradient: first ink above the diagonal, second below.
        const [a, b] = key.split("/").map((k) => hex((S.INK_COLORS[k] && S.INK_COLORS[k].border) || "#888"));
        diagonalRect(R, rect, a, b, 2 * s);
      } else {
        R.roundRect(px(rect[0]), px(rect[1]), px(rect[2]), px(rect[3]), px(2 * s), hex((S.INK_COLORS[key] && S.INK_COLORS[key].border) || "#888"));
      }
      yc -= hh;
    }
    if (total > 0) {
      const t = String(Math.round(total)), tw = textWidth(t, "bar", { k: s });
      drawText(R, t, px(X(bx + bw / 2)) - tw / 2, px(Y(yc - 4)), "bar", TEXT, { k: s });
    }
    const l = i === 8 ? "9+" : String(i + 1), lw = textWidth(l, "axis", { k: s });
    drawText(R, l, px(X(bx + bw / 2)) - lw / 2, px(Y(VH - padB + 14)), "axis", SUB[0], { a: SUB[1], k: s });
  }
}
function diagonalRect(R, [x, y, w, h], a, b, r) {
  const X0 = px(x), Y0 = px(y), W = px(w), H = px(h);
  if (W <= 0 || H <= 0) return;
  // Draw the shape twice through a mask: first ink where the point is above
  // the box's 135deg midline, second below, edges anti-aliased by roundRect.
  const tmp = new Raster(W, H);
  tmp.px.fill(0);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const t = ((i - W / 2) + (j - H / 2)) / Math.SQRT2;
    const c = t < 0 ? a : b, d = (j * W + i) * 3;
    tmp.px[d] = c[0]; tmp.px[d + 1] = c[1]; tmp.px[d + 2] = c[2];
  }
  R.image({ w: W, h: H, data: tmp.px, alpha: false }, X0, Y0, px(r / SCALE));
}

// A ring 74 across, 13 thick, slices from 12 o'clock clockwise, white
// separators; the centre number and its caption under it.
function drawDonut(R, slices, center, sub, x, y) {
  const size = 74, r = size / 2, t = 13;
  const live = slices.filter((s) => s.value > 0);
  const total = slices.reduce((s, v) => s + v.value, 0) || 1;
  const cx = px(x + r), cy = px(y + r), ro = px(r - 0.5), ri = px(r - t);
  const ends = [];
  let a0 = -Math.PI / 2;
  for (const s of live) { const a1 = a0 + (s.value / total) * Math.PI * 2; ends.push([a0, a1, s]); a0 = a1; }
  const sep = px(1.2) / 2, stroked = live.length > 1;
  const band = (d) => Math.max(0, Math.min(1, sep + 0.5 - d));   // AA'd stroke coverage
  for (let j = Math.floor(cy - ro - 2); j <= Math.ceil(cy + ro + 2); j++) {
    for (let i = Math.floor(cx - ro - 2); i <= Math.ceil(cx + ro + 2); i++) {
      const dx = i + 0.5 - cx, dy = j + 0.5 - cy, d = Math.hypot(dx, dy);
      const cov = Math.max(0, Math.min(1, ro - d + 0.5)) * Math.max(0, Math.min(1, d - ri + 0.5));
      let ang = Math.atan2(dy, dx);
      if (ang < -Math.PI / 2) ang += Math.PI * 2;
      const seg = ends.find(([s0, s1]) => ang >= s0 && ang < s1) || ends[ends.length - 1];
      if (seg && cov > 0) R.blend(i, j, hex(seg[2].color), cov);
      if (!stroked) continue;
      // the stroke straddles each slice's outline: both arcs, and the rays
      // between slices (within the ring's radial span)
      let st = Math.max(band(Math.abs(d - ro)), band(Math.abs(d - ri)));
      if (d > ri - sep - 0.5 && d < ro + sep + 0.5) {
        for (const [s0] of ends) {
          const ahead = dx * Math.cos(s0) + dy * Math.sin(s0) > 0;
          if (ahead) st = Math.max(st, band(Math.abs(dx * Math.sin(s0) - dy * Math.cos(s0))));
        }
      }
      if (st > 0) R.blend(i, j, WHITE, 0.5 * st);
    }
  }
  const lines = [].concat(sub);
  const y0 = r + (lines.length > 1 ? -3 : 1);
  const c = String(center), cw = textWidth(c, "center");
  drawText(R, c, px(x + r) - cw / 2, px(y + y0), "center", TEXT);
  lines.forEach((ln, i) => {
    const w = textWidth(ln, "sub", { ls: 0.5 });
    drawText(R, ln, px(x + r) - w / 2, px(y + y0 + 12 + i * 8.5), "sub", SUB[0], { a: SUB[1], ls: 0.5 });
  });
}

// Grid of rows, filled column by column: 8px swatch | label (ellipsis) | count.
// (The swatch's 1px white box-shadow ring does not survive html2canvas, so
// the exported poster has none and neither does this.)
function drawLegend(R, slices, shape, x, y) {
  const live = slices.filter((s) => s.value > 0);
  const two = shape.cols === 2, fs = two ? 10 : 11, colGap = two ? 10 : 14, rowGap = two ? 2 : 3, inGap = two ? 5 : 6;
  const colW = (shape.width - colGap * (shape.cols - 1)) / shape.cols, lineH = fs * 1.15;
  const fl = two ? "leg2" : "leg", fb = two ? "leg2b" : "legb";
  live.forEach((s, n) => {
    const c = Math.floor(n / shape.rows), r = n % shape.rows;
    const lx = x + c * (colW + colGap), ly = y + r * (lineH + rowGap);
    const sw = ly + (lineH - 8) / 2;
    if (s.pair) diagonalRect(R, [lx, sw, 8, 8], hex((S.INK_COLORS[s.pair[0]] || {}).border || "#888"), hex((S.INK_COLORS[s.pair[1]] || {}).border || "#888"), 2);
    else R.roundRect(px(lx), px(sw), px(8), px(8), px(2), hex(s.color));
    const count = String(s.value), cw = textWidth(count, fb, { tnum: true });
    const base = baselineIn(fl, px(ly), fs, 1.15);
    drawText(R, count, px(lx + colW) - cw, base, fb, TEXT, { tnum: true });
    const labelMax = px(colW - 8 - inGap * 2) - cw;
    drawText(R, fitText(two && s.short ? s.short : s.label, fl, labelMax), px(lx + 8 + inGap), base, fl, SUB[0], { a: SUB[1] });
  });
}

// ⚠ NO box-shadows anywhere: the site's CSS gives the cards, the badges and the
// Coconut tile shadows, but its html2canvas export draws none of them (checked
// in the exported PNGs, 2026-12-06), and the export is what this matches.

// One card: its picture (radius 8) and the
// "4x" badge — top 6 / right 6 inside a portrait card, ABOVE a landscape one
// (right-aligned over its cost, in the badge room).
function drawCard(R, c, x, y, landscape, thumbs, showQty) {
  const w = landscape ? CELL_W * 1.4 : CELL_W, h = landscape ? CELL_W : CELL_W * 1.4;
  const img = thumbs.get(c.card_id);
  if (img) R.image(img.w === px(w) && img.h === px(h) ? img : scaleImage(img, px(w), px(h)), px(x), px(y), px(8));
  else R.roundRect(px(x), px(y), px(w), px(h), px(8), WHITE, 0.05);
  if (!showQty) return;
  const t = `${c.quantity}x`, tw = textWidth(t, "badge", { ls: -0.3, tnum: true }) / SCALE;
  const bw = tw + 16, bh = 14 * NORMAL_LH("badge") + 6;
  const bx = x + w - (landscape ? 0 : 6) - bw, by = landscape ? y - S.POSTER_LSCAPE_BADGE_ROOM + 6 : y + 6;
  R.roundRect(px(bx), px(by), px(bw), px(bh), px(6), BLACK, 0.82);
  drawText(R, t, px(bx + 8), baselineIn("badge", px(by + 3), 14, NORMAL_LH("badge")), "badge", WHITE, { ls: -0.3, tnum: true });
}

// Format Coconut's leader cell (x, y, w, h in CSS px), as the site lays it
// out: display flex, alignItems flex-end. With a bonus card, the bonus sits
// BEHIND the leader — 56% wide, right 0, bottom 7%, turned 8deg about its top
// left corner — the leader is 78% wide at its art's own height, and a
// "＋ BONUS" tag sits 6px in from the top right. Without one the leader
// covers the cell (objectFit cover).
function drawLeader(R, coconut, x, y, w, h, art, bonus) {
  const hasBonus = !!(coconut.bonus && bonus);
  if (hasBonus) {
    const bw = 0.56 * w, bh = bonus.h / SCALE, bx = x + w - bw, by = y + h - 0.07 * h - bh;
    const ang = 8 * Math.PI / 180, W = px(bw), H = px(bh), r = px(8);
    R.rotated(px(bx), px(by), ang, 0, 0, W, H, (u, v) => {
      const cov = boxCov(u, v, 0, 0, W, H, r);
      return cov > 0 ? [sampleImage(bonus, u - 0.5, v - 0.5), cov] : null;
    });
  }
  const lw = hasBonus ? 0.78 * w : w;
  const lh = hasBonus ? (art ? art.h / SCALE : lw * 1.4) : h;
  const ly = y + h - lh;
  if (art) R.image(art.w === px(lw) && art.h === px(lh) ? art : scaleImage(art, px(lw), px(lh)), px(x), px(ly), px(10));
  else R.roundRect(px(x), px(ly), px(lw), px(lh), px(10), WHITE, 0.05);
  if (!hasBonus) return;
  // The tag: 11px/800, letter-spacing 0.4, padding 3px 8px, radius 6. Its "＋"
  // is a full-width glyph Nunito Sans lacks, so the browser takes it (and a
  // taller line, 16.8px) from a fallback font: measured, it is an 11.4px
  // advance holding a 5.5px plus 1.1px thick, the Nunito text 1.6px down the line.
  const label = " BONUS", plusAdv = 11.4;
  const tw = plusAdv + textWidth(label, "bonus", { ls: 0.4 }) / SCALE, tagW = tw + 16, tagH = 22.8;
  const tx = x + w - 6 - tagW, ty = y + 6;
  R.roundRect(px(tx), px(ty), px(tagW), px(tagH), px(6), BLACK, 0.82);
  const pcx = tx + 8 + 5.7, pcy = ty + 13.2;
  R.roundRect(px(pcx - 2.75), px(pcy - 0.55), px(5.5), px(1.1), 0, GOLD);
  R.roundRect(px(pcx - 0.55), px(pcy - 2.75), px(1.1), px(5.5), 0, GOLD);
  drawText(R, label, px(tx + 8 + plusAdv), baselineIn("bonus", px(ty + 3 + 1.6), 11, NORMAL_LH("bonus")), "bonus", GOLD, { ls: 0.4 });
}

// Bilinear sample of a decoded picture at (sx, sy) in its own pixels.
function sampleImage(img, sx, sy) {
  const ch = img.alpha ? 4 : 3, d = img.data;
  const x0 = Math.max(0, Math.min(img.w - 1, Math.floor(sx))), y0 = Math.max(0, Math.min(img.h - 1, Math.floor(sy)));
  const x1 = Math.min(img.w - 1, x0 + 1), y1 = Math.min(img.h - 1, y0 + 1);
  const fx = Math.max(0, Math.min(1, sx - x0)), fy = Math.max(0, Math.min(1, sy - y0));
  const out = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    const a = d[(y0 * img.w + x0) * ch + k], b = d[(y0 * img.w + x1) * ch + k];
    const c = d[(y1 * img.w + x0) * ch + k], e = d[(y1 * img.w + x1) * ch + k];
    out[k] = (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + e * fx) * fy;
  }
  return out;
}

// uiIcon("warn") at `size` CSS px: the site's 24-unit SVG (stroke 1.9, round
// caps and joins), stroked as polylines with the arcs sampled.
const WARN_PATHS = [
  ["M", 10.3, 4.3, "L", 2.8, 17.2, "A", 2, 0, 0, 4.5, 20.2, "L", 19.5, 20.2, "A", 2, 0, 0, 21.2, 17.2,
    "L", 13.7, 4.3, "A", 2, 0, 0, 10.3, 4.3],
  ["M", 12, 9.5, "L", 12, 13.5],
  ["M", 12, 17, "L", 12.01, 17],
];
function svgArc(x1, y1, r, fa, fs, x2, y2, steps = 8) {
  const hx = (x1 - x2) / 2, hy = (y1 - y2) / 2, d2 = hx * hx + hy * hy;
  const rr = Math.max(r, Math.sqrt(d2));
  const coef = (fa === fs ? -1 : 1) * Math.sqrt(Math.max(0, (rr * rr - d2) / d2));
  const cxp = coef * hy, cyp = -coef * hx, cx = cxp + (x1 + x2) / 2, cy = cyp + (y1 + y2) / 2;
  const t1 = Math.atan2((hy - cyp) / rr, (hx - cxp) / rr);
  let dt = Math.atan2((-hy - cyp) / rr, (-hx - cxp) / rr) - t1;
  if (!fs && dt > 0) dt -= 2 * Math.PI;
  if (fs && dt < 0) dt += 2 * Math.PI;
  return Array.from({ length: steps }, (_, i) => [cx + rr * Math.cos(t1 + dt * (i + 1) / steps), cy + rr * Math.sin(t1 + dt * (i + 1) / steps)]);
}
function drawWarnIcon(R, x, y, size, color) {
  const k = size / 24, segs = [];
  for (const p of WARN_PATHS) {
    let i = 0, cur = null;
    while (i < p.length) {
      const op = p[i];
      if (op === "M") { cur = [p[i + 1], p[i + 2]]; i += 3; }
      else if (op === "L") { const nx = [p[i + 1], p[i + 2]]; segs.push([cur, nx]); cur = nx; i += 3; }
      else { // A r fa fs x y
        let prev = cur;
        for (const pt of svgArc(cur[0], cur[1], p[i + 1], p[i + 2], p[i + 3], p[i + 4], p[i + 5])) { segs.push([prev, pt]); prev = pt; }
        cur = [p[i + 4], p[i + 5]]; i += 6;
      }
    }
  }
  const S2 = segs.map(([a, b]) => [px(x + a[0] * k), px(y + a[1] * k), px(x + b[0] * k), px(y + b[1] * k)]);
  const hw = 1.9 * k * SCALE / 2, X0 = Math.floor(px(x)), Y0 = Math.floor(px(y)), N = Math.ceil(px(size)) + 1;
  for (let j = Y0; j < Y0 + N; j++) for (let i = X0; i < X0 + N; i++) {
    const qx = i + 0.5, qy = j + 0.5;
    let d = Infinity;
    for (const [ax, ay, bx, by] of S2) {
      const vx = bx - ax, vy = by - ay, L = vx * vx + vy * vy;
      const t = L ? Math.max(0, Math.min(1, ((qx - ax) * vx + (qy - ay) * vy) / L)) : 0;
      d = Math.min(d, Math.hypot(qx - ax - t * vx, qy - ay - t * vy));
    }
    const a = Math.max(0, Math.min(1, hw + 0.5 - d));
    if (a > 0) R.blend(i, j, color, a);
  }
}

// The site's QR: qrcode-generator, type 0 (auto), level M, drawn by
// createDataURL(4, 4) — 4px modules inside a 4px (one-module) margin — and
// shown on a white 78px tile with 3px padding and radius 6.
function drawQr(R, url, x, y) {
  const qr = qrcode(0, "M");
  qr.addData(url);
  qr.make();
  const n = qr.getModuleCount(), q = n + 2;
  R.roundRect(px(x), px(y), px(78), px(78), px(6), WHITE);
  const box = 72, cell = box / q;
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (!qr.isDark(r, c)) continue;
    const X0 = px(x + 3 + (c + 1) * cell), Y0 = px(y + 3 + (r + 1) * cell);
    const X1 = px(x + 3 + (c + 2) * cell), Y1 = px(y + 3 + (r + 2) * cell);
    for (let j = Y0; j < Y1; j++) for (let i = X0; i < X1; i++) R.blend(i, j, BLACK, 1);
  }
}

// Box-filter resize (the logo, and any picture not baked at the cell's size).
function scaleImage(img, W, H) {
  if (img.w === W && img.h === H) return img;
  const ch = img.alpha ? 4 : 3, out = new Uint8Array(W * H * ch);
  const sx = img.w / W, sy = img.h / H;
  for (let j = 0; j < H; j++) {
    const y0 = j * sy, y1 = Math.min(img.h, (j + 1) * sy);
    for (let i = 0; i < W; i++) {
      const x0 = i * sx, x1 = Math.min(img.w, (i + 1) * sx);
      const acc = [0, 0, 0, 0];
      let wsum = 0;
      for (let yy = Math.floor(y0); yy < Math.ceil(y1); yy++) {
        const wy = Math.min(yy + 1, y1) - Math.max(yy, y0);
        for (let xx = Math.floor(x0); xx < Math.ceil(x1); xx++) {
          const wx = Math.min(xx + 1, x1) - Math.max(xx, x0), wgt = wx * wy, s = (yy * img.w + xx) * ch;
          for (let k = 0; k < ch; k++) acc[k] += img.data[s + k] * wgt;
          wsum += wgt;
        }
      }
      const d = (j * W + i) * ch;
      for (let k = 0; k < ch; k++) out[d + k] = wsum ? acc[k] / wsum : 0;
    }
  }
  return { w: W, h: H, data: out, alpha: img.alpha };
}
