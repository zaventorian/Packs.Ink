// The pictures people share from /compete: a player's event ("event report"), a player's whole
// record ("player report") and the same as a card. Drawn on a canvas by hand, in packs.ink's own
// colours whatever theme the page is in, because they get posted elsewhere.
//
// Everything here is drawing: app.mjs passes plain, already worded data plus `io`
// ({image(url) -> img|null, qr(text) -> {n, dark(r,c)}|null}, the site's own helpers).
// A picture that fails to load leaves its place holder, never a broken export.
const S = 1.5, W = 1080, PAD = 48, IN = W - 2 * PAD;
const SERIF = "Cinzel, Georgia, serif", SANS = "'Nunito Sans', system-ui, sans-serif";
const GOLD = "#e8c35a", CREAM = "#f6efe0", DIM = "#c3b6d6", MUTED = "#95879f", LINE = "rgba(232,195,90,.2)";
const TONE = { w: "#6fd596", l: "#f08a7b", d: "#e8c35a", "": "#a79bb8" };
const INK = { amber: "#f4b223", amethyst: "#8b4fb3", emerald: "#2e9a4e", ruby: "#d3263b", sapphire: "#1f8fd1", steel: "#8f9aa6" };
const LOGO = "/Logos/packs-ink-logo-sm.png?v=5", BIG_LOGO = "/Logos/packs-ink-logo.png?v=5", // the small one is 19 KB and already on the page, the big one 870
      inkSrc = i => `/Logos/inks/${i.toUpperCase()}.png`;

// ---------- the pen ----------
const canvasOf = (w, h) => { const c = document.createElement("canvas"); c.width = Math.round(w * S); c.height = Math.round(h * S); const x = c.getContext("2d"); x.scale(S, S); return [c, x]; };
const fonts = () => Promise.all(["700 40px Cinzel", "600 18px 'Nunito Sans'", "700 18px 'Nunito Sans'", "800 18px 'Nunito Sans'", "600 18px Cinzel"].map(f => document.fonts.load(f))).catch(() => {});
/** Hands a canvas's memory back now: a phone's browser keeps up to 35 MB for each one until it gets round to it. */
const free = c => { c.width = c.height = 0; };
const toBlob = c => new Promise((ok, no) => c.toBlob(b => { free(c); b ? ok(b) : no(new Error("no picture")); }, "image/png"));
function rr(x, X, Y, w, h, r) { x.beginPath(); x.roundRect(X, Y, w, h, r); }
/** One line of text, cut with "…" at max. Returns the width it took. */
function text(x, s, X, Y, { size = 18, weight = 600, family = SANS, color = CREAM, max = 1e9, align = "left", italic = false, track = 0 } = {}) {
  s = String(s ?? "");
  x.font = `${italic ? "italic " : ""}${weight} ${size}px ${family}`; x.fillStyle = color; x.textAlign = "left"; x.textBaseline = "alphabetic";
  if ("letterSpacing" in x) x.letterSpacing = track + "px";
  if (x.measureText(s).width > max) { let c = [...s]; while (c.length > 1 && x.measureText(c.join("").trimEnd() + "…").width > max) c.pop(); s = c.join("").trimEnd() + "…"; }
  const w = x.measureText(s).width;
  x.fillText(s, align === "right" ? X - w : align === "center" ? X - w / 2 : X, Y);
  if ("letterSpacing" in x) x.letterSpacing = "0px";
  return w;
}
// The two voices small words have in our deck image: a label is tracked capitals, a note is Cinzel.
const cap = (x, s, X, Y, o = {}) => text(x, String(s).toUpperCase(), X, Y, { size: 12.5, weight: 800, track: 0.9, color: DIM, ...o });
const note = (x, s, X, Y, o = {}) => text(x, s, X, Y, { size: 16, weight: 600, family: SERIF, color: DIM, ...o });
/** The largest size from..to at which s fits; below `to` text() cuts it. */
function fit(x, s, max, from, to, weight = 700, family = SERIF) { for (let z = from; z > to; z--) { x.font = `${weight} ${z}px ${family}`; if (x.measureText(s).width <= max) return z; } return to; }
function wrap(x, s, max, lines) {
  const out = []; let cur = "";
  for (const w of String(s).split(/\s+/)) { const t = cur ? cur + " " + w : w; if (x.measureText(t).width <= max || !cur) cur = t; else { out.push(cur); cur = w; } }
  out.push(cur);
  return out.length > lines ? [...out.slice(0, lines - 1), out.slice(lines - 1).join(" ")] : out;
}
/** The illustration of a card, without its frame, filling a box. `at` 0..1 = which part when cropped. */
function art(x, img, X, Y, w, h, at = 0.5) {
  const iw = img.naturalWidth, ih = img.naturalHeight, ax = iw * 0.055, ay = ih * 0.05, aw = iw * 0.89, ah = ih * 0.475, k = Math.max(w / aw, h / ah), sw = w / k, sh = h / k;
  x.drawImage(img, ax + (aw - sw) * at, ay + (ah - sh) * 0.35, sw, sh, X, Y, w, h);
}
function fade(x, X, Y, w, h, x0, y0, x1, y1, stops) { const g = x.createLinearGradient(x0, y0, x1, y1); for (const [p, a] of stops) g.addColorStop(p, `rgba(0,0,0,${a})`); x.globalCompositeOperation = "destination-in"; x.fillStyle = g; x.fillRect(X, Y, w, h); x.globalCompositeOperation = "source-over"; }
function qrTile(x, qr, X, Y, size) {
  x.fillStyle = "#fff"; rr(x, X, Y, size, size, size * 0.07); x.fill();
  if (!qr) return;
  // Whole pixels per module on whole pixels: a shrunk copy in a chat still scans.
  const c = Math.floor((size * 0.88 * S) / qr.n) / S, at = v => Math.round((v + (size - c * qr.n) / 2) * S) / S, X0 = at(X), Y0 = at(Y); x.fillStyle = "#120a1c";
  for (let r = 0; r < qr.n; r++) for (let k = 0; k < qr.n; k++) if (qr.dark(r, k)) x.fillRect(X0 + k * c, Y0 + r * c, c, c);
}
const inksW = (list, z) => list.length * (z + 4) + (list.length ? 6 : 0);
function inkRow(x, pics, list, X, Y, z) { list.forEach((i, k) => { const p = pics.get(i); if (p) x.drawImage(p, X + k * (z + 4), Y, z, z * p.naturalHeight / p.naturalWidth); }); return inksW(list, z); }
/** Everything a picture needs, loaded together: {logo, qr, pics (by url), inks}. */
async function gather(io, url, urls) {
  const list = [...new Set(urls.filter(Boolean))], all = Object.keys(INK), [, logo, qr, ...got] = await Promise.all([fonts(), io.image(LOGO), io.qr(url), ...all.map(i => io.image(inkSrc(i))), ...list.map(io.image)]);
  return { logo, qr, inks: new Map(all.map((i, k) => [i, got[k]])), pic: u => (u ? got[all.length + list.indexOf(u)] : null) };
}

// ---------- the pieces the two reports share ----------
/** Draws on a tall sheet, then cuts it where the content ended and puts the ground behind it. */
async function sheet(inks, draw) {
  const [c, x] = canvasOf(W, 3600), H = Math.ceil(draw(x)), [out, o] = canvasOf(W, H);
  const g = o.createLinearGradient(0, 0, W * 0.3, H); g.addColorStop(0, "#26143c"); g.addColorStop(0.45, "#180d28"); g.addColorStop(1, "#0f0818"); o.fillStyle = g; o.fillRect(0, 0, W, H);
  [[0, 120, 620, inks[0]], [W, H - 260, 640, inks[1] || inks[0]]].forEach(([X, Y, r, i]) => { if (!i) return; const k = o.createRadialGradient(X, Y, 10, X, Y, r); k.addColorStop(0, INK[i] + "55"); k.addColorStop(1, INK[i] + "00"); o.fillStyle = k; o.fillRect(0, 0, W, H); });
  o.drawImage(c, 0, 0, c.width, out.height, 0, 0, W, H); free(c);
  o.strokeStyle = "rgba(232,195,90,.55)"; o.lineWidth = 2; rr(o, 13, 13, W - 26, H - 26, 20); o.stroke();
  return toBlob(out);
}
/** Where across a card's picture its subject is (0 left, 1 right), from how much changes in each column: a
    character has more edges than the sky behind it. */
export function subject(img) {
  const n = 60, m = 40, c = document.createElement("canvas"), k = c.getContext("2d", { willReadFrequently: true }), iw = img.naturalWidth, ih = img.naturalHeight; c.width = n; c.height = m;
  k.drawImage(img, iw * 0.055, ih * 0.05, iw * 0.89, ih * 0.475, 0, 0, n, m);
  const p = k.getImageData(0, 0, n, m).data, at = (i, j) => { const o = (j * n + i) * 4; return [p[o], p[o + 1], p[o + 2]]; }, far = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
  const col = Array.from({ length: n - 1 }, (_, i) => { let s = 0; for (let j = 2; j < m - 6; j++) s += far(at(i, j), at(i + 1, j)) + far(at(i, j), at(i, j + 1)); return s; }), all = col.reduce((a, b) => a + b, 0) || 1;
  return col.reduce((a, v, i) => a + v * (i + 0.5), 0) / all / (n - 1);
}
/** The part of a card's picture worth showing when only `share` of its width fits: where its left edge goes (0..1).
    A subject is what looks unlike the edges of the picture and has detail in it; averaging edges alone (`subject`)
    lands between somebody standing to the side and the scenery. Never over the printed cost if it can be helped. */
function focus(img, share) {
  const n = 60, m = 40, c = document.createElement("canvas"), k = c.getContext("2d", { willReadFrequently: true }), iw = img.naturalWidth, ih = img.naturalHeight; c.width = n; c.height = m;
  k.drawImage(img, iw * 0.055, ih * 0.05, iw * 0.89, ih * 0.475, 0, 0, n, m);
  const p = k.getImageData(0, 0, n, m).data, at = (i, j) => { const o = (j * n + i) * 4; return [p[o], p[o + 1], p[o + 2]]; }, far = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]), rim = [];
  for (let i = 0; i < n; i += 4) rim.push(at(i, 0), at(i, m - 1));
  for (let j = 0; j < m; j += 4) rim.push(at(0, j), at(n - 1, j));
  const col = Array.from({ length: n }, (_, i) => { let s = 0; if (i && i < n - 1) for (let j = i < 10 ? 9 : 2; j < m - 4; j++) { const q = at(i, j), odd = rim.map(r => far(q, r)).sort((a, b) => a - b).slice(0, 6).reduce((a, b) => a + b, 0) / 6; s += (odd * Math.sqrt(4 + far(at(i - 1, j), at(i + 1, j)) + far(at(i, j - 1), at(i, j + 1)))) ** 1.3; } return s; });
  const w = Math.min(n, Math.round(n * share)), from = Math.min(8, n - w); let best = -1, left = from;
  for (let i = from; i + w <= n; i++) { let t = 0; for (let j = 0; j < w; j++) t += col[i + j] * (1 - Math.abs((j + 0.5) / w - 0.5)); if (t > best) { best = t; left = i; } }
  return left / n;
}
/** The top of a report: one or two cards on the right, each framed on its subject, and the first one's colours, out of
    focus, behind the words, so the left is never bare (Zaven, 2026-12-27). */
function heroArt(x, pics, h, one = 640) {
  pics = pics.filter(Boolean);
  if (!pics.length) return;
  const BW = W - 28, two = pics.length > 1, w = two ? 690 : one, X0 = BW - w, [c, k] = canvasOf(BW, h);
  // a strip `pw` wide of a picture at X: its whole height while that is wide enough, else what fits from the top down
  const show = (img, X, pw) => { const aw = img.naturalWidth * 0.89, ah = img.naturalHeight * 0.475, share = Math.min(two ? 1 : 0.87, (pw * ah) / (h * aw)), sw = share * aw, sh = (sw * h) / pw; k.drawImage(img, img.naturalWidth * 0.055 + focus(img, share) * aw, img.naturalHeight * 0.05 + (ah - sh) * 0.1, sw, sh, X, 0, pw, h); };
  if (two) {
    const cut = [w * 0.62, w * 0.48]; // a slanted seam, the first card on the left
    k.save(); k.translate(X0, 0); k.beginPath(); k.moveTo(cut[0], 0); k.lineTo(w, 0); k.lineTo(w, h); k.lineTo(cut[1], h); k.clip(); show(pics[1], cut[1], w - cut[1]); k.restore();
    k.save(); k.translate(X0, 0); k.beginPath(); k.moveTo(0, 0); k.lineTo(cut[0], 0); k.lineTo(cut[1], h); k.lineTo(0, h); k.clip(); show(pics[0], 0, cut[0]); k.restore();
    k.strokeStyle = GOLD; k.lineWidth = 3; k.beginPath(); k.moveTo(X0 + cut[0], 0); k.lineTo(X0 + cut[1], h); k.stroke();
  } else show(pics[0], X0, w);
  fade(k, 0, 0, BW, h, X0, 0, BW, 0, two ? [[0, 0], [0.22, 0.85], [0.32, 1], [1, 1]] : [[0, 0], [0.1, 0.7], [0.2, 1], [1, 1]]);
  // the colours behind the words: the same picture drawn tiny, then large (canvas blur is missing in Safari)
  const [t, q] = canvasOf(BW, h), tiny = document.createElement("canvas"), g = tiny.getContext("2d"), im = pics[0]; tiny.width = 14; tiny.height = 6;
  g.drawImage(im, im.naturalWidth * 0.17, im.naturalHeight * 0.05, im.naturalWidth * 0.77, im.naturalHeight * 0.44, 0, 0, 14, 6);
  q.imageSmoothingQuality = "high"; q.drawImage(tiny, 0.5, 0.5, 13, 5, 0, 0, BW, h);
  q.drawImage(c, 0, 0, c.width, c.height, 0, 0, BW, h); free(c);
  const shade = q.createLinearGradient(0, 0, BW, 0); for (const [at, a] of [[0, 0.62], [0.42, 0.56], [0.56, 0.3], [0.68, 0]]) shade.addColorStop(at, `rgba(20,10,34,${a})`); q.fillStyle = shade; q.fillRect(0, 0, BW, h); // the words' ground
  fade(q, 0, 0, BW, h, 0, 0, 0, h, [[0, 1], [0.55, 1], [1, 0]]);
  x.save(); rr(x, 14, 14, BW, h, [19, 19, 0, 0]); x.clip(); x.drawImage(t, 0, 0, t.width, t.height, 14, 14, BW, h); x.restore(); free(t);
}
function masthead(x, logo, over, under) {
  const lw = 74, lh = logo ? lw * logo.naturalHeight / logo.naturalWidth : 0; // the logo keeps its corner in every picture
  if (logo) x.drawImage(logo, PAD - 4, 38, lw, lh);
  const X = PAD + (logo ? lw + 14 : 0), z = fit(x, over, 590, 29, 20);
  x.save(); x.shadowColor = "rgba(15,8,24,.9)"; x.shadowBlur = 14;
  x.font = `700 ${z}px ${SERIF}`; const l = wrap(x, over, 640, 2), Y = l.length > 1 ? 60 : 74; // a store's own event name can be a sentence
  l.forEach((s, i) => text(x, s, X, Y + i * 25, { size: z, weight: 700, family: SERIF, max: 640 })); note(x, under, X, Y + l.length * 25 + 2, { size: 17, max: 640 }); x.restore();
}
function bigName(x, name, Y) { const z = fit(x, name, 640, 70, 22); x.save(); x.shadowColor = "rgba(15,8,24,.95)"; x.shadowBlur = 18; text(x, name, PAD, Y, { size: z, weight: 700, family: SERIF, max: 700 }); x.restore(); }
/** [{l, v, of, mv, n}] in one framed strip. */
function strip(x, cells, Y) {
  const w = IN / cells.length, max = w - 34; x.font = `600 14.5px ${SERIF}`; const h = cells.some(c => wrap(x, c.n || "", max, 2).length > 1) ? 136 : cells.some(c => c.n) ? 118 : 94;
  x.fillStyle = "rgba(255,255,255,.055)"; rr(x, PAD, Y, IN, h, 14); x.fill(); x.strokeStyle = LINE; x.lineWidth = 1.5; x.stroke();
  cells.forEach((c, i) => {
    const X = PAD + i * w + 20;
    if (i) { x.fillStyle = LINE; x.fillRect(PAD + i * w, Y + 18, 1.5, h - 36); }
    cap(x, c.l, X, Y + 31, { size: fit(x, c.l.toUpperCase(), max - 8, 12, 9, 800, SANS), track: 0.4, max });
    const side = [c.of, c.mv && c.mv.t].filter(Boolean).join(" "); x.font = `700 17px ${SERIF}`; const sw = side ? x.measureText(side).width + 8 : 0, z = fit(x, c.v, max - sw, 34, 20);
    let X2 = X + text(x, c.v, X, Y + 70, { size: z, weight: 700, family: SERIF, max }) + 8;
    if (c.of) X2 += note(x, c.of, X2, Y + 70, { max: X + max - X2 }) + 8;
    if (c.mv) text(x, c.mv.t, X2, Y + 70, { size: 18, weight: 700, family: SERIF, color: TONE[c.mv.k] });
    x.font = `600 14.5px ${SERIF}`; wrap(x, c.n || "", max, 2).forEach((l, k) => note(x, l, X, Y + 97 + k * 19, { size: 14.5, max }));
  });
  return Y + h;
}
function heading(x, s, side, Y) {
  const w = text(x, s, PAD, Y, { size: 24, weight: 700, family: SERIF, color: GOLD }), sw = side ? note(x, side, W - PAD, Y, { align: "right" }) + 16 : 0;
  x.fillStyle = LINE; x.fillRect(PAD + w + 18, Y - 8, IN - w - 18 - sw, 1.5);
  return Y + 20;
}
/** This player's own address, then where to make one, then the QR (which opens the first). */
function foot(x, res, d, Y) {
  const q = 132;
  x.fillStyle = LINE; x.fillRect(PAD, Y, IN, 1.5);
  qrTile(x, res.qr, W - PAD - q, Y + 26, q);
  const cw = (IN - q - 40) / 2, link = (l, v, X) => { text(x, l, X, Y + 68, { size: fit(x, l, cw - 20, 25, 11), weight: 700, family: SERIF, max: cw - 20 }); text(x, v, X, Y + 104, { size: fit(x, v, cw - 20, 25, 15, 800, SANS), weight: 800, color: GOLD }); };
  link(d.name, d.shown, PAD); link("Create your own", d.make, PAD + cw);
  return Y + 26 + q + 40;
}
/** Golden cards and Worlds extras, three to a line: the card, its name and count, where it was won. */
function trophyRow(x, res, l, Y) {
  const cw = (IN - 32) / 3, rh = 122, w = 72, h = 100;
  l.forEach((t, i) => {
    const X = PAD + (i % 3) * (cw + 16), T = Y + Math.floor(i / 3) * (rh + 10), im = res.pic(t.img);
    x.fillStyle = METAL.gold + "17"; rr(x, X, T, cw, rh, 12); x.fill(); x.strokeStyle = METAL.gold + "55"; x.lineWidth = 1.2; x.stroke();
    x.save(); rr(x, X + 12, T + 11, w, h, 5); x.clip();
    if (im) x.drawImage(im, X + 12, T + 11, w, h);
    if (t.gold) { x.globalCompositeOperation = im ? "color" : "source-over"; const g = x.createLinearGradient(X, T, X + w, T + h); g.addColorStop(0, "#f7dc8b"); g.addColorStop(0.5, "#c08a26"); g.addColorStop(1, "#f0c75e"); x.fillStyle = g; x.fillRect(X + 12, T + 11, w, h); }
    x.restore();
    x.font = `600 13.5px ${SERIF}`; const where = wrap(x, t.where, cw - w - 44, 3), L = X + w + 28, top = T + rh / 2 - where.length * 9;
    text(x, t.name + (t.n > 1 ? ` ×${t.n}` : ""), L, top + 2, { size: 18, weight: 700, family: SERIF, color: METAL.gold, max: cw - w - 40 });
    where.forEach((s, k) => note(x, s, L, top + 25 + k * 18, { size: 13.5, max: cw - w - 40 }));
  });
  return Y + Math.ceil(l.length / 3) * (rh + 10) - 10;
}

/**
 * d = {event, when, name, inks: [], deck, finish: {v, of, n}, stats: [strip cells],
 *      parts: [{l, rec, rounds}] one, or the days and the cut; rounds: [{r, inks, name, deck, res, k: w|l|d|"", elo: {t, k}|null}], hasElo,
 *      list: a canvas of our deck image without its title row, or null, count, hero: url, url, make}
 */
export async function eventReport(d, io) {
  const res = await gather(io, d.url, [d.hero]);
  return sheet(d.inks, x => {
    heroArt(x, [res.pic(d.hero)], 470);
    masthead(x, res.logo, d.event, d.when);
    bigName(x, d.name, 208);
    const iw = inkRow(x, res.inks, d.inks, PAD, 226, 34);
    if (d.deck) text(x, d.deck, PAD + iw, 251, { size: 23, weight: 700, color: CREAM, max: 560 });
    const fw = text(x, d.finish.v, PAD - 3, 384, { size: 112, weight: 700, family: SERIF, color: GOLD });
    text(x, d.finish.of, PAD + fw + 14, 384, { size: 30, weight: 700, family: SERIF }); note(x, d.finish.n, PAD + fw + 15, 344, { size: 21, max: 420 });
    let y = strip(x, d.stats, 420);
    // One wide column while the rounds fit. Two when a long event would make the picture a scroll: Day 1 beside
    // what came after it, or simply halves.
    const n = d.parts.reduce((a, p) => a + p.rounds.length, 0), days = d.parts.length > 1, two = days || n > 8, cw = two ? (IN - 32) / 2 : IN, arch = two && d.parts.some(p => p.rounds.some(r => r.arch)), rh = arch ? 52 : 45, half = Math.ceil(n / 2), ew = d.hasElo ? 72 : 0, bw = 90;
    y = heading(x, "Rounds", d.hasElo ? "Career Elo" : "", y + 52);
    const cols = !days ? (two ? [[{ rounds: d.parts[0].rounds.slice(0, half) }], [{ rounds: d.parts[0].rounds.slice(half) }]] : [d.parts]) : [[d.parts[0]], d.parts.slice(1)];
    const ends = cols.map((parts, c) => {
      const X = PAD + c * (cw + 32); let Y = y;
      for (const p of parts) {
        if (days) { cap(x, p.l, X + 12, Y + 25, { size: 13.5, color: GOLD }); text(x, p.rec, X + cw - 12 - ew - bw / 2, Y + 26, { size: 18, weight: 700, family: SERIF, align: "center" }); Y += 36; }
        p.rounds.forEach((r, i) => { round(r, i, X, Y); Y += rh; });
        if (days) Y += 12;
      }
      return Y;
    });
    function round(r, i, X, Y) {
      const mid = Y + rh / 2 + 7;
      if (i % 2 === 0) { x.fillStyle = "rgba(255,255,255,.04)"; rr(x, X, Y + 2, cw, rh - 4, 8); x.fill(); }
      note(x, r.r, X + 12, mid, { size: fit(x, r.r, 40, 16, 10, 600), color: MUTED });
      const nx = X + 56 + inkRow(x, res.inks, r.inks, X + 56, Y + rh / 2 - 12.5, 25), rx = X + cw - 12 - ew - bw;
      const nw = text(x, r.name, nx, arch && r.arch ? mid - 9 : mid, { size: 19, weight: 700, color: r.dim ? MUTED : CREAM, max: two ? rx - nx - 10 : 330 });
      if (arch && r.arch) text(x, r.arch, nx, mid + 10, { size: 13.5, weight: 700, color: DIM, max: rx - nx - 10 });
      if (!two && r.deck) note(x, r.deck, Math.max(nx + nw + 18, X + 470), mid, { color: MUTED, max: rx - Math.max(nx + nw + 18, X + 470) - 12 });
      x.fillStyle = TONE[r.k] + "24"; rr(x, rx, Y + rh / 2 - 14.5, bw, 29, 8); x.fill();
      text(x, r.res, rx + bw / 2, mid - 1, { size: 16, weight: 800, color: TONE[r.k], align: "center", max: bw - 10 });
      if (d.hasElo) text(x, r.elo ? r.elo.t : "–", X + cw - 12, mid, { size: 17, weight: 700, color: TONE[r.elo ? r.elo.k : ""], align: "right" });
    }
    y = Math.max(...ends);
    if (d.list) {
      y = heading(x, "Decklist", `${d.count} cards`, y + 48);
      const h = IN * d.list.height / d.list.width; x.save(); rr(x, PAD, y, IN, h, 14); x.clip(); x.drawImage(d.list, PAD, y, IN, h); x.restore(); d.list.close(); y += h;
    }
    return foot(x, res, d, y + 40);
  });
}

/**
 * A player's record on one sheet. d = {name, since, counts: [], decks: [{label, inks, name, note}],
 *   arts: [url] one or two card pictures, stats, badge: url, wall: [{tone, badge: {top, sub, year}, head, note, when}], played, sets: [{set, tone, label, rest}], trophies: [{name, img, gold, n, where}], local: known for Set Championships,
 *   elo: {now, peak, pts, start, from, to}|null, seasons: [{set, played, record, best, tone}], setNote, pairs, recent, url, make}
 */
const METAL = { gold: "#f0c75e", silver: "#c4cfdd", bronze: "#dc9f6b", plain: "#a79bb8" };
function lineChart(x, e, X, Y, w, h) {
  const v = [e.start, ...e.pts], lo = Math.min(...v), hi = Math.max(...v), px = i => X + (i * w) / Math.max(1, v.length - 1), py = q => Y + h - ((q - lo) / Math.max(1, hi - lo)) * h;
  const path = () => { x.beginPath(); v.forEach((q, i) => (i ? x.lineTo(px(i), py(q)) : x.moveTo(px(i), py(q)))); };
  path(); x.lineTo(X + w, Y + h + 10); x.lineTo(X, Y + h + 10); x.closePath(); const g = x.createLinearGradient(0, Y, 0, Y + h + 10); g.addColorStop(0, "rgba(232,195,90,.28)"); g.addColorStop(1, "rgba(232,195,90,0)"); x.fillStyle = g; x.fill();
  path(); x.strokeStyle = GOLD; x.lineWidth = 3; x.lineJoin = "round"; x.stroke();
  const k = v.indexOf(hi); for (const i of new Set([k, v.length - 1])) { x.fillStyle = CREAM; x.beginPath(); x.arc(px(i), py(v[i]), 5, 0, 7); x.fill(); }
}
export async function playerReport(d, io) {
  const res = await gather(io, d.url, [...d.arts, d.badge, ...d.trophies.map(t => t.img)]);
  return sheet(d.decks[0] ? d.decks[0].inks : ["amethyst"], x => {
    const top0 = 264 + 66 * d.decks.length; // where the names of their decks end
    heroArt(x, d.arts.map(res.pic), Math.max(top0 + 34, 380), d.decks.length ? 640 : 520); // no deck to name: a shorter top, so the picture reaches in under the numbers
    masthead(x, res.logo, "Player report", [...d.counts, d.since && `since ${d.since}`].filter(Boolean).join(" · "));
    bigName(x, d.name, 212);
    d.decks.forEach((k, i) => {
      const Y = 246 + i * 66;
      cap(x, k.label, PAD, Y + 8, { color: GOLD }); const w = inkRow(x, res.inks, k.inks, PAD, Y + 17, 30);
      x.save(); x.shadowColor = "rgba(15,8,24,.95)"; x.shadowBlur = 12; const nw = text(x, k.name, PAD + w, Y + 40, { size: 22, weight: 700, max: 340 }); note(x, k.note, PAD + w + nw + 12, Y + 39, { max: 640 - w - nw }); x.restore();
    });
    let y = d.stats.length ? strip(x, d.stats, top0) : top0;
    const circuit = () => {
      if (!d.wall.length) return;
      const n = 6, g = 12, cw = (IN - (n - 1) * g) / n, im = res.pic(d.badge), k = 140 / 603, bh = 722 * k;
      y = heading(x, "Circuit", d.played > d.wall.length ? `and ${d.played - d.wall.length} more` : "", y + 52) + 4;
      d.wall.forEach((a, i) => {
        const L = PAD + (i % n) * (cw + g) + (cw - 140) / 2, M = L + 306 * k, c = a.tone === "plain" ? CREAM : METAL[a.tone], b = a.badge;
        if (i && i % n === 0) y += bh + 82;
        if (im) x.drawImage(im, L, y, 140, bh);
        // the event, inside its badge (603 x 722 units, as on the page)
        const say = (s, X, Y, z, color = "#fff", max = 405) => { const t = String(s).toUpperCase(), q = fit(x, t, max * k, z * k, 5, 800, SANS); text(x, t, L + X * k, y + Y * k, { size: q, weight: 800, align: "center", color }); };
        say(b.top, 306, b.sub ? 418 : 436, 58); if (b.sub) say(b.sub, 306, 464, 37);
        say(b.year.slice(0, 2), 209, 528, 40, "#e3c88f"); say(b.year.slice(2), 402, 528, 40, "#e3c88f");
        text(x, a.head, M, y + bh + 24, { size: fit(x, a.head, cw - 4, 22, 13), weight: 700, family: SERIF, color: c, align: "center" });
        note(x, a.note, M, y + bh + 43, { size: 14, align: "center", max: cw - 2 });
        note(x, a.when, M, y + bh + 60, { size: fit(x, a.when, cw - 2, 12.5, 9.5, 600), align: "center", max: cw });
      });
      y += bh + 68;
    }, stores = () => {
      if (!d.sets.length) return;
      const l = d.sets.slice(0, 6), cw = (IN - 32) / 3, rh = l.some(a => a.rest) ? 102 : 82;
      y = heading(x, "Set Championships", d.setNote, y + 52);
      l.forEach((a, i) => {
        const X = PAD + (i % 3) * (cw + 16), Y = y + Math.floor(i / 3) * rh;
        x.fillStyle = METAL[a.tone] + "1c"; rr(x, X, Y, cw, rh - 10, 12); x.fill(); x.strokeStyle = METAL[a.tone] + "55"; x.lineWidth = 1.2; x.stroke();
        text(x, a.label, X + 18, Y + 31, { size: 19, weight: 700, family: SERIF, color: METAL[a.tone] }); note(x, a.rest, X + 18, Y + 77, { size: 13, max: cw - 30 });
        text(x, a.set, X + 18, Y + 55, { size: 16, weight: 700, max: cw - 30 });
      });
      y += Math.ceil(l.length / 3) * rh - 10;
    };
    for (const f of d.local ? [stores, circuit] : [circuit, stores]) f(); // what they are known for comes first
    if (d.trophies.length) y = trophyRow(x, res, d.trophies, heading(x, "Golden cards", "", y + 52));
    const elo = d.elo && d.elo.pts.length > 1 ? d.elo : null, left = elo || d.seasons.length, now = elo && (elo.now === elo.peak ? `${elo.now}, a career high` : `now ${elo.now} · peak ${elo.peak}`);
    const curve = (top, cw) => { lineChart(x, elo, PAD + 6, top, cw - 12, 130); note(x, elo.from, PAD, top + 166, { size: 14 }); note(x, elo.to, PAD + cw, top + 166, { size: 14, align: "right" }); return top + 170; };
    if (elo && d.seasons.length) y = curve(heading(x, "Career Elo", now, y + 52) + 10, IN); // their sets take the column it has otherwise
    if (left || d.pairs.length) {
      const both = left && d.pairs.length, cw = both ? (IN - 40) / 2 : IN, top = y + 52, title = (s, X) => text(x, s, X, top, { size: 24, weight: 700, family: SERIF, color: GOLD }); let a = top, b = top;
      if (elo && !d.seasons.length) { title("Career Elo", PAD); note(x, now, PAD + cw, top, { align: "right" }); a = curve(top + 30, cw); }
      else if (d.seasons.length) {
        title("Set by set", PAD); const R = PAD + cw;
        d.seasons.forEach((s, i) => { const Y = top + 45 + i * 38, bw = s.best ? text(x, s.best, R, Y, { size: 16, weight: 700, family: SERIF, color: METAL[s.tone], align: "right" }) : 0; text(x, s.record, R - 146, Y, { size: 16, align: "right" }); text(x, `${s.played}×`, R - 226, Y, { size: 16, color: DIM, align: "right" }); text(x, s.set, PAD, Y, { size: 17, weight: 700, max: cw - 272 }); });
        a = top + 20 + d.seasons.length * 38;
      }
      if (d.pairs.length) {
        const X = both ? PAD + cw + 40 : PAD; title("Ink pairs", X);
        d.pairs.forEach((p, i) => { const Y = top + 20 + i * 38, w = inkRow(x, res.inks, p.inks, X, Y + 5, 25); text(x, p.name, X + w, Y + 25, { size: 17, weight: 700, max: cw - w - 220 }); text(x, `${p.events}×`, X + cw - 150, Y + 25, { size: 16, color: DIM, align: "right" }); text(x, p.record, X + cw - 62, Y + 25, { size: 16, color: CREAM, align: "right" }); text(x, p.pct == null ? "" : Math.round(p.pct * 100) + "%", X + cw, Y + 25, { size: 16, weight: 800, color: p.pct > 0.5 ? TONE.w : DIM, align: "right" }); });
        b = top + 20 + d.pairs.length * 38;
      }
      y = Math.max(a, b);
    }
    if (d.recent.length) {
      y = heading(x, d.latest, "", y + 52);
      d.recent.forEach((r, i) => {
        const Y = y + i * 42, mid = Y + 28;
        if (i % 2 === 0) { x.fillStyle = "rgba(255,255,255,.04)"; rr(x, PAD, Y + 1, IN, 40, 8); x.fill(); }
        const E = d.recent.some(q => q.elo) ? 0 : 78, R = PAD + IN - 14 + E, N = PAD + (d.recent.some(q => q.inks.length) ? 178 : 124); if (r.elo) text(x, r.elo.t, R, mid, { size: 16, weight: 700, color: TONE[r.elo.k], align: "right" });
        text(x, r.record, R - 92, mid, { size: 17, weight: 700, align: "right" }); note(x, r.of, R - 246, mid, { size: 15 }); text(x, r.place, R - 254, mid, { size: 18, weight: 700, family: SERIF, color: r.top ? GOLD : CREAM, align: "right" });
        note(x, r.date, PAD + 14, mid, { size: 15 }); inkRow(x, res.inks, r.inks, PAD + 112, Y + 9, 24); text(x, r.name, N, mid, { size: 17, weight: 700, max: R - 330 - N });
      });
      y += d.recent.length * 42;
    }
    return foot(x, res, d, y + 40);
  });
}

/**
 * The same player as a card, 5 by 7: art of their latest deck, a name plate, and their best side as its text.
 * The caller picks the words by what the player is known for and leaves out any number that isn't
 * flattering; fewer lines leave more room for the art, so no card looks half empty.
 *   arts: [url], full: it is a full-art printing, inks, deck: {l, v}, hex: {v, l} ("|" in l breaks the line), side: {v, l}|null,
 *   bands: [{l, n, stats: [{v, l}]}] one per kind of event, so every number says what it counts,
 *   rows: [{label, tone, where}], since, shown
 */
export async function playerCard(d, io) {
  const CW = 1000, CH = 1400, M = 30, w = CW - 2 * M, L = M + 30, R = CW - M - 30, res = await gather(io, d.url, d.arts), [c, x] = canvasOf(CW, CH), inks = d.inks.length ? d.inks : ["amethyst", "sapphire"], A = INK[inks[0]], B = INK[inks[1]] || A;
  const NIGHT = "#150b23", PALE = "#ecd9a6", SOFT = "#cdbfe0", NH = 118, FH = 78, BH = 84, q = 148, Y1 = CH - M - FH, rows = d.rows, rh = 46, list = Math.max(rows.length * rh, q + 8);
  const AH = Math.min(860, Y1 - M - NH - d.bands.length * BH - list - 34), pic = d.arts.map(res.pic).find(Boolean), big = pic ? null : await io.image(BIG_LOGO), across = (a, b) => { const g = x.createLinearGradient(M, 0, CW - M, 0); g.addColorStop(0, a); g.addColorStop(1, b); return g; };
  x.fillStyle = "#0b0612"; rr(x, 0, 0, CW, CH, 46); x.fill(); x.save(); rr(x, M, M, w, CH - 2 * M, 26); x.clip();
  x.fillStyle = NIGHT; x.fillRect(M, M, w, CH); x.fillStyle = across(A + "26", B + "26"); x.fillRect(M, M, w, CH);
  if (pic && d.full) { const iw = pic.naturalWidth, ih = pic.naturalHeight, sw = Math.min(iw * 0.93, (ih * 0.53 * w) / AH); x.drawImage(pic, iw * 0.035 + (iw * 0.93 - sw) / 2, ih * 0.026, sw, (sw * AH) / w, M, M, w, AH); } // full art: as printed, our corner over its cost, never down to its name
  else if (pic) art(x, pic, M - 60, M - 50, w + 70, AH + 55); // the card's own cost stays out of the corner
  else if (big) x.drawImage(big, CW / 2 - 190, M + (AH - 380) / 2, 380, 380 * big.naturalHeight / big.naturalWidth);
  // a dark corner, so the cost printed there never shows round ours
  if (pic) { const g = x.createRadialGradient(M + 50, M + 52, 0, M + 50, M + 52, 200); g.addColorStop(0, "#0b0612"); g.addColorStop(0.5, "#0b0612"); g.addColorStop(1, "rgba(11,6,18,0)"); x.fillStyle = g; x.fillRect(M, M, 260, 260); }
  // name plate
  const T = M + AH, room = R - L - (d.side ? 190 : 0), z = fit(x, d.name, room, 48, 24); x.fillStyle = across(A + "4d", B + "4d"); x.fillRect(M, T, w, NH); x.fillStyle = GOLD; x.fillRect(M, T, w, 3); x.fillRect(M, T + NH - 2, w, 2);
  text(x, d.name, L, T + (d.deck ? 58 : NH / 2 + z * 0.34), { size: z, weight: 700, family: SERIF, color: GOLD, max: room });
  if (d.deck) { let X = L + cap(x, d.deck.l, L, T + 92, { size: 12.5, color: SOFT }) + 14; X += inkRow(x, res.inks, inks, X, T + 73, 26); text(x, d.deck.v, X, T + 93, { size: 19, weight: 700, color: PALE, max: L + room - X }); }
  if (d.side) { text(x, d.side.v, R, T + 58, { size: 34, weight: 700, family: SERIF, color: PALE, align: "right" }); cap(x, d.side.l, R, T + 92, { size: 12.5, color: SOFT, align: "right" }); }
  // the text box: a line of numbers for each kind of event, then the finishes
  let y = T + NH; const first = 214, col = (R - L - first) / Math.max(3, ...d.bands.map(b => b.stats.length));
  for (const b of d.bands) {
    text(x, b.l, L, y + 43, { size: fit(x, b.l, first - 20, 22, 14), weight: 700, family: SERIF, color: GOLD }); text(x, b.n, L, y + 65, { size: 14.5, weight: 700, color: SOFT });
    b.stats.forEach((f, i) => { const X = L + first + i * col; text(x, f.v, X, y + 43, { size: fit(x, f.v, col - 14, 29, 16), weight: 700, family: SERIF, color: PALE }); cap(x, f.l, X, y + 65, { size: 11.5, track: 0.5, color: SOFT, max: col - 8 }); });
    y += BH; x.fillStyle = LINE; x.fillRect(L, y - 1, R - L, 1.5);
  }
  const QY = Y1 - 18 - q; qrTile(x, res.qr, R - q, QY, q);
  x.font = `700 20px ${SERIF}`; const lw = Math.max(...rows.map(a => x.measureText(a.label).width), 0); y += (Y1 - y - rows.length * rh) / 2;
  for (const a of rows) {
    const b = y + rh / 2 + 7, end = y + rh > QY - 6 ? R - q - 24 : R;
    text(x, a.label, L, b, { size: 20, weight: 700, family: SERIF, color: a.tone && a.tone !== "plain" ? METAL[a.tone] : PALE }); text(x, a.where, L + 24 + lw, b, { size: 17.5, weight: 700, color: "#e4daf0", max: end - L - 24 - lw });
    y += rh;
  }
  x.fillStyle = "#0b0612"; x.fillRect(M, Y1, w, FH); text(x, d.shown, L, Y1 + 48, { size: 25, weight: 800, color: GOLD });
  const LH = 66, LW = res.logo ? LH * res.logo.naturalWidth / res.logo.naturalHeight : 0; if (res.logo) x.drawImage(res.logo, R - LW, Y1 + 4, LW, LH);
  note(x, `Playing since ${d.since}`, R - LW - 16, Y1 + 47, { size: 16, align: "right" });
  x.restore();
  // the corner where a card has its cost
  const hx = M + 84, hy = M + 88, hex = k => { x.beginPath(); for (let i = 0; i < 6; i++) { const a = Math.PI / 6 + (i * Math.PI) / 3; x[i ? "lineTo" : "moveTo"](hx + k * Math.cos(a), hy + k * Math.sin(a)); } x.closePath(); }, words = d.hex.l.split("|");
  hex(74); x.fillStyle = "#170c26"; x.fill(); x.strokeStyle = GOLD; x.lineWidth = 5; x.stroke(); hex(64); x.lineWidth = 1.2; x.stroke();
  text(x, d.hex.v, hx, hy + (words.length > 1 ? 3 : 10), { size: d.hex.v.length > 3 ? 37 : 44, weight: 700, family: SERIF, color: PALE, align: "center" }); words.forEach((s, i) => cap(x, s, hx, hy + (words.length > 1 ? 22 : 33) + i * 14, { size: 11, color: GOLD, align: "center" }));
  x.strokeStyle = GOLD; x.lineWidth = 3; rr(x, M, M, w, CH - 2 * M, 26); x.stroke();
  return toBlob(c);
}
