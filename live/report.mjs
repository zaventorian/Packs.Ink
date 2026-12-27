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
const LOGO = "/Logos/packs-ink-logo.png", inkSrc = i => `/Logos/inks/${i.toUpperCase()}.png`;

// ---------- the pen ----------
const canvasOf = (w, h) => { const c = document.createElement("canvas"); c.width = Math.round(w * S); c.height = Math.round(h * S); const x = c.getContext("2d"); x.scale(S, S); return [c, x]; };
const fonts = () => Promise.all(["700 40px Cinzel", "600 18px 'Nunito Sans'", "700 18px 'Nunito Sans'", "800 18px 'Nunito Sans'", "600 18px Cinzel"].map(f => document.fonts.load(f))).catch(() => {});
const toBlob = c => new Promise((ok, no) => c.toBlob(b => (b ? ok(b) : no(new Error("no picture"))), "image/png"));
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
  o.drawImage(c, 0, 0, c.width, out.height, 0, 0, W, H);
  o.strokeStyle = "rgba(232,195,90,.55)"; o.lineWidth = 2; rr(o, 13, 13, W - 26, H - 26, 20); o.stroke();
  return toBlob(out);
}
/** Art of one or two cards on the right, melting into the sheet. */
function heroArt(x, pics, h) {
  pics = pics.filter(Boolean);
  if (!pics.length) return;
  const w = pics.length > 1 ? 660 : 600, [c, k] = canvasOf(w, h);
  if (pics.length > 1) {
    const cut = [w * 0.6, w * 0.46]; // a slanted seam, the first card on the left
    k.save(); k.beginPath(); k.moveTo(cut[0], 0); k.lineTo(w, 0); k.lineTo(w, h); k.lineTo(cut[1], h); k.clip(); art(k, pics[1], w * 0.46, 0, w * 0.54, h); k.restore();
    k.save(); k.beginPath(); k.moveTo(0, 0); k.lineTo(cut[0], 0); k.lineTo(cut[1], h); k.lineTo(0, h); k.clip(); art(k, pics[0], w * 0.02, 0, w * 0.58, h); k.restore();
    k.strokeStyle = GOLD; k.lineWidth = 3; k.beginPath(); k.moveTo(cut[0], 0); k.lineTo(cut[1], h); k.stroke();
  } else art(k, pics[0], 0, 0, w, h);
  fade(k, 0, 0, w, h, 0, 0, w, 0, [[0, 0], [0.5, 0.85], [1, 1]]); fade(k, 0, 0, w, h, 0, 0, 0, h, [[0, 1], [0.55, 1], [1, 0]]);
  x.save(); rr(x, 14, 14, W - 28, h, [19, 19, 0, 0]); x.clip(); x.drawImage(c, 0, 0, c.width, c.height, W - w - 14, 14, w, h); x.restore();
}
function masthead(x, logo, over, under) {
  const lw = 74, lh = logo ? lw * logo.naturalHeight / logo.naturalWidth : 0; // the logo keeps its corner in every picture
  if (logo) x.drawImage(logo, PAD - 4, 38, lw, lh);
  const X = PAD + (logo ? lw + 14 : 0), z = fit(x, over, 590, 29, 20);
  x.save(); x.shadowColor = "rgba(15,8,24,.9)"; x.shadowBlur = 14;
  x.font = `700 ${z}px ${SERIF}`; const l = wrap(x, over, 640, 2), Y = l.length > 1 ? 60 : 74; // a store's own event name can be a sentence
  l.forEach((s, i) => text(x, s, X, Y + i * 25, { size: z, weight: 700, family: SERIF, max: 640 })); note(x, under, X, Y + l.length * 25 + 2, { size: 17, max: 640 }); x.restore();
}
function bigName(x, name, Y) { const z = fit(x, name, 640, 70, 38); x.save(); x.shadowColor = "rgba(15,8,24,.95)"; x.shadowBlur = 18; text(x, name, PAD, Y, { size: z, weight: 700, family: SERIF, max: 700 }); x.restore(); }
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
/** The QR opens this player; the words send whoever sees the picture to make theirs. */
function foot(x, res, d, Y) {
  const q = 132;
  x.fillStyle = LINE; x.fillRect(PAD, Y, IN, 1.5);
  qrTile(x, res.qr, W - PAD - q, Y + 26, q);
  text(x, "Create your own", PAD, Y + 68, { size: 27, weight: 700, family: SERIF }); text(x, d.make, PAD, Y + 104, { size: 27, weight: 800, color: GOLD });
  return Y + 26 + q + 40;
}
/** One line of prizes, its name on the left, each with what earned it: cards upright, playmats flat. */
function prizeRow(x, res, r, Y) {
  const mats = r.list[0].mat, g = 12, L = 148, kinds = r.list.some(p => p.kind),  cols = Math.max(mats ? 5 : 8, Math.min(r.list.length, 12)), w = (IN - L - g * (cols - 1)) / cols, h = mats ? w / 1.72 : w * 1.396;
  x.font = `700 17px ${SERIF}`; const l = wrap(x, r.title, L - 20, 3); l.forEach((s, i) => text(x, s, PAD, Y + h / 2 + 6 + (i - (l.length - 1) / 2) * 22, { size: 17, weight: 700, family: SERIF, max: L - 14 }));
  r.list.slice(0, cols).forEach((p, i) => { const X = PAD + L + i * (w + g); prizeFace(x, p, res.pic(p.img), X, Y, w, h); cap(x, p.at + (p.n > 1 ? ` ×${p.n}` : ""), X + w / 2, Y + h + 19, { size: 11.5, color: GOLD, align: "center", max: w + g - 2 }); if (p.kind) note(x, p.kind, X + w / 2, Y + h + 36, { size: 12.5, align: "center", max: w + g - 2 }); });
  return Y + h + (kinds ? 54 : 36);
}
/** A mat nobody photographed is its card's illustration; a gilded one-off is the card washed in gold. */
function prizeFace(x, p, im, X, Y, w, h, r = 7) {
  x.save(); rr(x, X, Y, w, h, r); x.clip();
  if (!im) { const g = x.createLinearGradient(X, Y, X + w, Y + h); g.addColorStop(0, "#f7dc8b"); g.addColorStop(0.5, "#b98324"); g.addColorStop(1, "#f0c75e"); x.fillStyle = p.gold ? g : "#2c1d40"; x.fillRect(X, Y, w, h); const z = w / 8.4; x.font = `700 ${z}px ${SERIF}`; wrap(x, p.name, w - z * 1.4, 5).forEach((l, i) => text(x, l, X + w / 2, Y + h * 0.36 + i * z * 1.3, { size: z, weight: 700, family: SERIF, color: p.gold ? "#2b1a05" : DIM, align: "center", max: w - z })); }
  else if (p.crop) art(x, im, X - w * 0.16, Y - h * 0.22, w * 1.22, h * 1.27); // past the card's cost
  else if (p.mat) { const k = Math.max(w / im.naturalWidth, h / im.naturalHeight), a = im.naturalWidth * k, b = im.naturalHeight * k; x.drawImage(im, X + (w - a) / 2, Y + (h - b) / 2, a, b); }
  else { x.drawImage(im, X, Y, w, h); if (p.gold) { x.globalCompositeOperation = "color"; x.fillStyle = "#d9a02c"; x.fillRect(X, Y, w, h); x.globalCompositeOperation = "source-over"; } }
  x.restore();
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
    const n = d.parts.reduce((a, p) => a + p.rounds.length, 0), days = d.parts.length > 1, two = days || n > 8, cw = two ? (IN - 32) / 2 : IN, rh = 45, half = Math.ceil(n / 2), ew = d.hasElo ? 72 : 0, bw = 90;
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
      const mid = Y + 30;
      if (i % 2 === 0) { x.fillStyle = "rgba(255,255,255,.04)"; rr(x, X, Y + 2, cw, rh - 4, 8); x.fill(); }
      note(x, r.r, X + 12, mid, { size: fit(x, r.r, 40, 16, 10, 600), color: MUTED });
      const nx = X + 56 + inkRow(x, res.inks, r.inks, X + 56, Y + 10, 25), rx = X + cw - 12 - ew - bw;
      const nw = text(x, r.name, nx, mid, { size: 19, weight: 700, color: r.dim ? MUTED : CREAM, max: two ? rx - nx - 10 : 330 });
      if (!two && r.deck) note(x, r.deck, Math.max(nx + nw + 18, X + 470), mid, { color: MUTED, max: rx - Math.max(nx + nw + 18, X + 470) - 12 });
      x.fillStyle = TONE[r.k] + "24"; rr(x, rx, Y + 8, bw, rh - 16, 8); x.fill();
      text(x, r.res, rx + bw / 2, mid - 1, { size: 16, weight: 800, color: TONE[r.k], align: "center", max: bw - 10 });
      if (d.hasElo) text(x, r.elo ? r.elo.t : "–", X + cw - 12, mid, { size: 17, weight: 700, color: TONE[r.elo ? r.elo.k : ""], align: "right" });
    }
    y = Math.max(...ends);
    if (d.list) {
      y = heading(x, "Decklist", `${d.count} cards`, y + 48);
      const h = IN * d.list.height / d.list.width; x.save(); rr(x, PAD, y, IN, h, 14); x.clip(); x.drawImage(d.list, PAD, y, IN, h); x.restore(); y += h;
    }
    return foot(x, res, d, y + 40);
  });
}

/**
 * A player's record on one sheet. d = {name, since, counts: [], decks: [{label, inks, name, note}],
 *   arts: [url] one or two card pictures, stats, awards: [{label, tone, where, note}], sets: [{set, tone, label, rest}], prizes: [{title, list: [{name, img, mat, crop, gold, n, at}]}], local: known for Set Championships,
 *   elo: {now, peak, pts, start, from, to}|null, seasons: [{set, played, record, best, tone}], setNote, pairs, recent, url, make}
 */
const METAL = { gold: "#f0c75e", silver: "#c4cfdd", bronze: "#dc9f6b", plain: "#a79bb8" };
function medal(x, X, Y, r, a) {
  const c = METAL[a.tone];
  if (a.tone !== "plain") { x.fillStyle = c + "cc"; for (const s of [-1, 1]) { x.beginPath(); x.moveTo(X + s * r * 0.1, Y + r * 0.4); x.lineTo(X + s * r * 0.78, Y + r * 1.72); x.lineTo(X + s * r * 0.3, Y + r * 1.5); x.lineTo(X - s * r * 0.08, Y + r * 1.72); x.closePath(); x.fill(); } }
  const g = x.createLinearGradient(X - r, Y - r, X + r, Y + r); g.addColorStop(0, "#fff"); g.addColorStop(0.3, c); g.addColorStop(1, c + "99");
  x.fillStyle = a.tone === "plain" ? "#3a2b52" : g; x.beginPath(); x.arc(X, Y, r, 0, 7); x.fill();
  x.strokeStyle = a.tone === "plain" ? c : "rgba(20,10,30,.55)"; x.lineWidth = 1.6; x.beginPath(); x.arc(X, Y, r - 4, 0, 7); x.stroke();
  const t = /^(Champion|1st)/.test(a.label) ? "1" : a.label === "Runner-up" ? "2" : a.label === "Day 2" ? "D2" : (a.label.match(/\d+/) || ["★"])[0];
  text(x, t, X, Y + r * 0.34, { size: r * (t.length > 1 ? 0.82 : 1), weight: 800, family: SANS, color: a.tone === "plain" ? CREAM : "#241238", align: "center" });
}
function lineChart(x, e, X, Y, w, h) {
  const v = [e.start, ...e.pts], lo = Math.min(...v), hi = Math.max(...v), px = i => X + (i * w) / Math.max(1, v.length - 1), py = q => Y + h - ((q - lo) / Math.max(1, hi - lo)) * h;
  const path = () => { x.beginPath(); v.forEach((q, i) => (i ? x.lineTo(px(i), py(q)) : x.moveTo(px(i), py(q)))); };
  path(); x.lineTo(X + w, Y + h + 10); x.lineTo(X, Y + h + 10); x.closePath(); const g = x.createLinearGradient(0, Y, 0, Y + h + 10); g.addColorStop(0, "rgba(232,195,90,.28)"); g.addColorStop(1, "rgba(232,195,90,0)"); x.fillStyle = g; x.fill();
  path(); x.strokeStyle = GOLD; x.lineWidth = 3; x.lineJoin = "round"; x.stroke();
  const k = v.indexOf(hi); for (const i of new Set([k, v.length - 1])) { x.fillStyle = CREAM; x.beginPath(); x.arc(px(i), py(v[i]), 5, 0, 7); x.fill(); }
}
export async function playerReport(d, io) {
  const res = await gather(io, d.url, [...d.arts, ...d.prizes.flatMap(p => p.list.map(q => q.img))]);
  return sheet(d.decks[0] ? d.decks[0].inks : ["amethyst"], x => {
    const top0 = 264 + 66 * d.decks.length; // where the names of their decks end
    heroArt(x, d.arts.map(res.pic), top0 + 34);
    masthead(x, res.logo, "Player report", [...d.counts, d.since && `since ${d.since}`].filter(Boolean).join(" · "));
    bigName(x, d.name, 212);
    d.decks.forEach((k, i) => {
      const Y = 246 + i * 66;
      cap(x, k.label, PAD, Y + 8, { color: GOLD }); const w = inkRow(x, res.inks, k.inks, PAD, Y + 17, 30);
      x.save(); x.shadowColor = "rgba(15,8,24,.95)"; x.shadowBlur = 12; const nw = text(x, k.name, PAD + w, Y + 40, { size: 22, weight: 700, max: 340 }); note(x, k.note, PAD + w + nw + 12, Y + 39, { max: 640 - w - nw }); x.restore();
    });
    let y = d.stats.length ? strip(x, d.stats, top0) : top0;
    const circuit = () => {
      if (!d.awards.length) return;
      const l = d.awards.slice(0, 8), more = d.awards.length - l.length, cw = (IN - 16) / 2, rh = 82;
      y = heading(x, "Circuit awards", more > 0 ? `and ${more} more` : "", y + 52);
      l.forEach((a, i) => {
        const X = PAD + (i % 2) * (cw + 16), Y = y + Math.floor(i / 2) * rh;
        x.fillStyle = METAL[a.tone] + "1c"; rr(x, X, Y, cw, rh - 10, 12); x.fill(); x.strokeStyle = METAL[a.tone] + "55"; x.lineWidth = 1.2; x.stroke();
        medal(x, X + 36, Y + (a.tone === "plain" ? 36 : 28), 21, a);
        const lw = text(x, a.label, X + 72, Y + 31, { size: 21, weight: 700, family: SERIF, color: a.tone === "plain" ? CREAM : METAL[a.tone] });
        note(x, a.note, X + cw - 14, Y + 30, { size: 13.5, align: "right", max: cw - lw - 100 }); text(x, a.where, X + 72, Y + 55, { size: 16, weight: 700, color: CREAM, max: cw - 86 });
      });
      y += Math.ceil(l.length / 2) * rh - 10;
    }, stores = () => {
      if (!d.sets.length) return;
      const l = d.sets.slice(0, 6), cw = (IN - 32) / 3, rh = l.some(a => a.rest) ? 102 : 82;
      y = heading(x, "Set Championships", d.setNote, y + 52);
      l.forEach((a, i) => {
        const X = PAD + (i % 3) * (cw + 16), Y = y + Math.floor(i / 3) * rh;
        x.fillStyle = METAL[a.tone] + "1c"; rr(x, X, Y, cw, rh - 10, 12); x.fill(); x.strokeStyle = METAL[a.tone] + "55"; x.lineWidth = 1.2; x.stroke();
        medal(x, X + 32, Y + 28, 19, a);
        text(x, a.label, X + 62, Y + 31, { size: 19, weight: 700, family: SERIF, color: METAL[a.tone] }); note(x, a.rest, X + 62, Y + 77, { size: 13, max: cw - 72 });
        text(x, a.set, X + 62, Y + 55, { size: 16, weight: 700, max: cw - 74 });
      });
      y += Math.ceil(l.length / 3) * rh - 10;
    };
    for (const f of d.local ? [stores, circuit] : [circuit, stores]) f(); // what they are known for comes first
    if (d.prizes.length) { y = heading(x, "Prizes", "", y + 52) + 4; for (const row of d.prizes) y = prizeRow(x, res, row, y); y -= 12; }
    const elo = d.elo && d.elo.pts.length > 1 ? d.elo : null, left = elo || d.seasons.length;
    if (left || d.pairs.length) {
      const both = left && d.pairs.length, cw = both ? (IN - 40) / 2 : IN, top = y + 52, title = (s, X) => text(x, s, X, top, { size: 24, weight: 700, family: SERIF, color: GOLD }); let a = top, b = top;
      if (elo) { title("Career Elo", PAD); note(x, `now ${elo.now} · peak ${elo.peak}`, PAD + cw, top, { align: "right" }); lineChart(x, elo, PAD + 6, top + 30, cw - 12, 130); note(x, elo.from, PAD, top + 196, { size: 14 }); note(x, elo.to, PAD + cw, top + 196, { size: 14, align: "right" }); a = top + 200; }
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
      y = heading(x, d.local ? "Latest Set Championships" : "Latest circuit events", "", y + 52);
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
 * The same player as a card, 5 by 7: art of what they play, a name plate, and their best side as its text.
 * The caller picks the words by what the player is known for and leaves out any number that isn't
 * flattering; fewer lines leave more room for the art, so no card looks half empty.
 *   inks, hex: {v, l}, side: [{v, l}], facts: [{v, l}], rows: [{label, tone, where}], since, shown
 */
export async function playerCard(d, io) {
  const CW = 1000, CH = 1400, M = 30, w = CW - 2 * M, res = await gather(io, d.url, d.arts), [c, x] = canvasOf(CW, CH), inks = d.inks.length ? d.inks : ["amethyst", "sapphire"], A = INK[inks[0]], B = INK[inks[1]] || A, DARK = "#241238";
  const NH = 116, FH = 54, Y1 = CH - M - FH, FACTS = d.facts.length ? 104 : 22, rows = d.rows.slice(0, 7), rh = rows.length > 5 ? 50 : 56, need = Math.max(FACTS + rows.length * rh + 30, 210), AH = Math.min(900, Y1 - NH - need - M + 40);
  const pics = d.arts.map(res.pic).filter(Boolean), across = (a, b) => { const g = x.createLinearGradient(M, 0, CW - M, 0); g.addColorStop(0, a); g.addColorStop(1, b); return g; };
  x.fillStyle = "#0b0612"; rr(x, 0, 0, CW, CH, 46); x.fill(); x.save(); rr(x, M, M, w, CH - 2 * M, 26); x.clip();
  x.fillStyle = across(A, B); x.fillRect(M, M, w, CH);
  if (pics.length > 1) {
    [[[0, 0], [w * 0.62, 0], [w * 0.4, AH], [0, AH]], [[w * 0.62, 0], [w, 0], [w, AH], [w * 0.4, AH]]].forEach((pts, i) => { x.save(); x.beginPath(); pts.forEach(([a, b], k) => (k ? x.lineTo(M + a, M + b) : x.moveTo(M + a, M + b))); x.clip(); art(x, pics[i], M + i * w * 0.38 - 45, M - 50, w * 0.62 + 55, AH + 55); x.restore(); });
    x.strokeStyle = GOLD; x.lineWidth = 5; x.beginPath(); x.moveTo(M + w * 0.62, M); x.lineTo(M + w * 0.4, M + AH); x.stroke();
  } else if (pics[0]) art(x, pics[0], M - 60, M - 50, w + 70, AH + 55); // the card's own cost stays out of the corner
  else if (res.logo) x.drawImage(res.logo, CW / 2 - 190, M + 170, 380, 380 * res.logo.naturalHeight / res.logo.naturalWidth);
  // name plate
  const T = M + AH - 40; x.fillStyle = across(A, B); x.fillRect(M, T, w, NH); x.fillStyle = "rgba(11,6,18,.5)"; x.fillRect(M, T, w, NH); x.fillStyle = GOLD; x.fillRect(M, T, w, 3); x.fillRect(M, T + NH - 3, w, 3);
  const sideW = d.side.length * 158, room = w - sideW - 56, z = fit(x, d.name, room, 46, 24);
  text(x, d.name, M + 28, T + (d.sub ? 54 : NH / 2 + z * 0.34), { size: z, weight: 700, family: SERIF, max: room });
  if (d.sub) { const iw = inkRow(x, res.inks, inks, M + 28, T + 69, 26); note(x, d.sub, M + 28 + iw, T + 89, { size: 18, color: "#efe6fa", max: room - iw }); }
  d.side.forEach((f, i) => { const X = CW - M - sideW + i * 158 + 66; x.fillStyle = "rgba(232,195,90,.45)"; x.fillRect(X - 79, T + 24, 1.5, NH - 48); text(x, f.v, X, T + 61, { size: fit(x, f.v, 140, 31, 18), weight: 700, family: SERIF, align: "center" }); cap(x, f.l, X, T + 86, { size: 11, color: "#efe6fa", align: "center" }); });
  // the text box
  const Y0 = T + NH, L = M + 28, q = 154, full = w - 56 - q - 24; x.fillStyle = "#f4ecdc"; x.fillRect(M, Y0, w, Y1 - Y0); x.fillStyle = across(A + "26", B + "26"); x.fillRect(M, Y0, w, Y1 - Y0);
  qrTile(x, res.qr, CW - M - 28 - q, Y0 + 26, q);
  if (d.facts.length) {
    const fw = full / d.facts.length;
    d.facts.forEach((f, i) => { const X = L + i * fw, pad = i ? 16 : 0; if (i) { x.fillStyle = DARK + "33"; x.fillRect(X - 1, Y0 + 26, 1.5, 50); } text(x, f.v, X + pad, Y0 + 55, { size: fit(x, f.v, fw - 22, 30, 15), weight: 700, family: SERIF, color: DARK, max: fw - 18 }); cap(x, f.l, X + pad, Y0 + 77, { size: 10.5, track: 0.5, color: "#5b4a78", max: fw - pad - 4 }); });
    x.fillStyle = DARK + "33"; x.fillRect(L, Y0 + 98, full, 1.5);
  }
  x.font = `700 20px ${SERIF}`; const lw = Math.max(...rows.map(a => x.measureText(a.label).width), 0); let y = Y0 + FACTS + (Y1 - Y0 - FACTS - rows.length * rh) / 2;
  for (const a of rows) {
    const b = y + rh / 2 + 7, below = y > Y0 + 26 + q ? q + 24 : 0;
    if (a.tone) medal(x, L + 16, y + rh / 2 - 3, 14.5, a); else { x.fillStyle = GOLD; x.save(); x.translate(L + 14, y + rh / 2); x.rotate(Math.PI / 4); x.fillRect(-6, -6, 12, 12); x.restore(); }
    text(x, a.label, L + 44, b, { size: 20, weight: 700, family: SERIF, color: DARK }); text(x, a.where, L + 62 + lw, b, { size: 17.5, weight: 700, color: "#4a3766", max: full + below - 62 - lw });
    y += rh;
  }
  x.fillStyle = "#0b0612"; x.fillRect(M, Y1, w, FH); text(x, d.shown, L, Y1 + 35, { size: 22, weight: 800, color: GOLD }); note(x, `Playing since ${d.since}`, CW - M - 28, Y1 + 34, { size: 15, align: "right" });
  x.restore();
  // the corner where a card has its cost
  const hx = M + 84, hy = M + 88, hex = k => { x.beginPath(); for (let i = 0; i < 6; i++) { const a = Math.PI / 6 + (i * Math.PI) / 3; x[i ? "lineTo" : "moveTo"](hx + k * Math.cos(a), hy + k * Math.sin(a)); } x.closePath(); };
  hex(74); x.fillStyle = "#170c26"; x.fill(); x.strokeStyle = GOLD; x.lineWidth = 5; x.stroke(); hex(64); x.lineWidth = 1.2; x.stroke();
  text(x, d.hex.v, hx, hy + 10, { size: d.hex.v.length > 3 ? 38 : 46, weight: 700, family: SERIF, align: "center" }); cap(x, d.hex.l, hx, hy + 33, { size: 11, color: GOLD, align: "center" });
  if (res.logo && pics.length) { const lw = 104; x.save(); x.shadowColor = "rgba(11,6,18,.8)"; x.shadowBlur = 16; x.drawImage(res.logo, CW - M - lw - 18, M + 16, lw, lw * res.logo.naturalHeight / res.logo.naturalWidth); x.restore(); }
  x.strokeStyle = GOLD; x.lineWidth = 3; rr(x, M, M, w, CH - 2 * M, 26); x.stroke();
  return toBlob(c);
}
