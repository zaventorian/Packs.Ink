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
const fonts = () => Promise.all(["700 40px Cinzel", "600 18px 'Nunito Sans'", "700 18px 'Nunito Sans'", "800 18px 'Nunito Sans'", "italic 600 18px 'Nunito Sans'"].map(f => document.fonts.load(f))).catch(() => {});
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
/** A whole card; a location lies on its side in the file and stands up here. */
function cardFace(x, c, X, Y, w, h, r = 6) {
  x.save(); rr(x, X, Y, w, h, r); x.clip();
  if (!c.pic) { x.fillStyle = "#2c1d40"; x.fillRect(X, Y, w, h); x.font = `700 12px ${SANS}`; wrap(x, c.name, w - 14, 5).forEach((l, i) => text(x, l, X + 7, Y + 20 + i * 15, { size: 12, weight: 700, color: DIM, max: w - 14 })); }
  else if (c.pic.naturalWidth > c.pic.naturalHeight) { x.translate(X + w / 2, Y + h / 2); x.rotate(-Math.PI / 2); x.drawImage(c.pic, -h / 2, -w / 2, h, w); }
  else x.drawImage(c.pic, X, Y, w, h);
  x.restore();
}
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
  l.forEach((s, i) => text(x, s, X, Y + i * 25, { size: z, weight: 700, family: SERIF, max: 640 })); text(x, under, X, Y + l.length * 25 + 3, { size: 18, color: DIM, max: 640 }); x.restore();
}
function bigName(x, name, Y) { const z = fit(x, name, 640, 70, 38); x.save(); x.shadowColor = "rgba(15,8,24,.95)"; x.shadowBlur = 18; text(x, name, PAD, Y, { size: z, weight: 700, family: SERIF, max: 700 }); x.restore(); }
/** [{l, v, of, mv, n}] in one framed strip. */
function strip(x, cells, Y) {
  x.font = `600 15px ${SANS}`; const h = cells.some(c => wrap(x, c.n || "", IN / cells.length - 34, 2).length > 1) ? 138 : 122;
  x.fillStyle = "rgba(255,255,255,.055)"; rr(x, PAD, Y, IN, h, 14); x.fill(); x.strokeStyle = LINE; x.lineWidth = 1.5; x.stroke();
  const w = IN / cells.length;
  cells.forEach((c, i) => {
    const X = PAD + i * w + 20, max = w - 34;
    if (i) { x.fillStyle = LINE; x.fillRect(PAD + i * w, Y + 18, 1.5, h - 36); }
    text(x, c.l, X, Y + 33, { size: 16, color: DIM, max });
    const side = [c.of, c.mv && c.mv.t].filter(Boolean).join(" "); x.font = `700 17px ${SANS}`; const sw = side ? x.measureText(side).width + 8 : 0, z = fit(x, c.v, max - sw, 34, 20);
    let X2 = X + text(x, c.v, X, Y + 71, { size: z, weight: 700, family: SERIF, max }) + 8;
    if (c.of) X2 += text(x, c.of, X2, Y + 71, { size: 17, color: DIM, max: X + max - X2 }) + 8;
    if (c.mv) text(x, c.mv.t, X2, Y + 71, { size: 17, weight: 800, color: TONE[c.mv.k] });
    x.font = `600 15px ${SANS}`; wrap(x, c.n || "", max, 2).forEach((l, k) => text(x, l, X, Y + 98 + k * 19, { size: 15, color: MUTED, max }));
  });
  return Y + h;
}
function heading(x, s, side, Y) {
  const w = text(x, s, PAD, Y, { size: 24, weight: 700, family: SERIF, color: GOLD }), sw = side ? text(x, side, W - PAD, Y, { size: 15, color: MUTED, align: "right" }) + 16 : 0;
  x.fillStyle = LINE; x.fillRect(PAD + w + 18, Y - 8, IN - w - 18 - sw, 1.5);
  return Y + 20;
}
function foot(x, res, d, Y) {
  const q = 160;
  x.fillStyle = LINE; x.fillRect(PAD, Y, IN, 1.5);
  qrTile(x, res.qr, W - PAD - q, Y + 26, q);
  text(x, d.cta, PAD, Y + 64, { size: 21, color: CREAM, max: IN - q - 40 }); text(x, d.shown, PAD, Y + 98, { size: 27, weight: 800, color: GOLD, max: IN - q - 40 }); text(x, d.credit, PAD, Y + 134, { size: 15, color: MUTED, max: IN - q - 40 });
  return Y + 26 + q + 40;
}

/**
 * d = {event, when, name, inks: [], deck, finish: {v, of, n}, stats: [strip cells],
 *      rounds: [{r, inks, name, deck, res, k: w|l|d|"", elo: {t, k}|null}], hasElo,
 *      cards: [{name, qty, img}], count, hero: url, url, shown, cta, credit}
 */
export async function eventReport(d, io) {
  const res = await gather(io, d.url, [d.hero, ...d.cards.map(c => c.img)]);
  return sheet(d.inks, x => {
    heroArt(x, [res.pic(d.hero)], 470);
    masthead(x, res.logo, d.event, d.when);
    bigName(x, d.name, 208);
    const iw = inkRow(x, res.inks, d.inks, PAD, 226, 34);
    if (d.deck) text(x, d.deck, PAD + iw, 251, { size: 23, weight: 700, color: CREAM, max: 560 });
    const fw = text(x, d.finish.v, PAD - 3, 384, { size: 112, weight: 700, family: SERIF, color: GOLD });
    text(x, d.finish.of, PAD + fw + 14, 384, { size: 30, weight: 700, color: CREAM }); text(x, d.finish.n, PAD + fw + 15, 346, { size: 21, weight: 700, color: DIM, max: 420 });
    let y = strip(x, d.stats, 420);
    // rounds: one wide column while they fit, two when a long event would make the picture a scroll
    y = heading(x, "Rounds", d.hasElo ? "Career Elo change per round" : "", y + 52);
    const two = d.rounds.length > 8, per = two ? Math.ceil(d.rounds.length / 2) : d.rounds.length, cw = two ? (IN - 32) / 2 : IN, rh = 45;
    d.rounds.forEach((r, i) => {
      const X = PAD + Math.floor(i / per) * (cw + 32), Y = y + (i % per) * rh, mid = Y + 30, ew = d.hasElo ? 72 : 0, bw = 90;
      if (i % per % 2 === 0) { x.fillStyle = "rgba(255,255,255,.04)"; rr(x, X, Y + 2, cw, rh - 4, 8); x.fill(); }
      text(x, r.r, X + 12, mid, { size: 16, weight: 700, color: MUTED });
      const nx = X + 56 + inkRow(x, res.inks, r.inks, X + 56, Y + 10, 25), rx = X + cw - 12 - ew - bw;
      const nw = text(x, r.name, nx, mid, { size: 19, weight: 700, color: r.dim ? MUTED : CREAM, max: two ? rx - nx - 10 : 330 });
      if (!two && r.deck) text(x, r.deck, Math.max(nx + nw + 18, X + 470), mid, { size: 16, color: MUTED, max: rx - Math.max(nx + nw + 18, X + 470) - 12 });
      x.fillStyle = TONE[r.k] + "24"; rr(x, rx, Y + 8, bw, rh - 16, 8); x.fill();
      text(x, r.res, rx + bw / 2, mid - 1, { size: 16, weight: 800, color: TONE[r.k], align: "center", max: bw - 10 });
      if (d.hasElo) text(x, r.elo ? r.elo.t : "–", X + cw - 12, mid, { size: 17, weight: 700, color: TONE[r.elo ? r.elo.k : ""], align: "right" });
    });
    y += per * rh;
    if (d.cards.length) {
      y = heading(x, "Decklist", `${d.count} cards`, y + 48);
      const n = d.cards.length, cols = n <= 20 ? Math.max(8, Math.ceil(n / 2)) : 10, g = 9, w = (IN - g * (cols - 1)) / cols, h = w * 1.396;
      d.cards.forEach((c, i) => {
        const X = PAD + (i % cols) * (w + g), Y = y + Math.floor(i / cols) * (h + g);
        cardFace(x, { ...c, pic: res.pic(c.img) }, X, Y, w, h);
        const t = `${c.qty}×`; x.font = `800 17px ${SANS}`; const tw = x.measureText(t).width + 14;
        x.fillStyle = "rgba(15,8,24,.92)"; rr(x, X + w - tw - 3, Y + h - 29, tw, 26, 7); x.fill(); text(x, t, X + w - 3 - tw / 2, Y + h - 10, { size: 17, weight: 800, color: GOLD, align: "center" });
      });
      y += Math.ceil(n / cols) * (h + g) - g;
    }
    return foot(x, res, d, y + 40);
  });
}

/**
 * A player's record on one sheet. d = {name, since, counts: [], decks: [{label, inks, name, note}],
 *   arts: [url] one or two card pictures, stats, awards: [{label, tone, win, n, where, note}], prizes: [{name, img, mat, n, at}],
 *   elo: {now, peak, pts, start, from, to}|null, pairs, recent, url, shown, cta, credit}
 */
const METAL = { gold: "#f0c75e", silver: "#c4cfdd", bronze: "#dc9f6b", plain: "#a79bb8" };
function medal(x, X, Y, r, a) {
  const c = METAL[a.tone];
  if (a.tone !== "plain") { x.fillStyle = c + "cc"; for (const s of [-1, 1]) { x.beginPath(); x.moveTo(X + s * r * 0.1, Y + r * 0.4); x.lineTo(X + s * r * 0.78, Y + r * 1.72); x.lineTo(X + s * r * 0.3, Y + r * 1.5); x.lineTo(X - s * r * 0.08, Y + r * 1.72); x.closePath(); x.fill(); } }
  const g = x.createLinearGradient(X - r, Y - r, X + r, Y + r); g.addColorStop(0, "#fff"); g.addColorStop(0.3, c); g.addColorStop(1, c + "99");
  x.fillStyle = a.tone === "plain" ? "#3a2b52" : g; x.beginPath(); x.arc(X, Y, r, 0, 7); x.fill();
  x.strokeStyle = a.tone === "plain" ? c : "rgba(20,10,30,.55)"; x.lineWidth = 1.6; x.beginPath(); x.arc(X, Y, r - 4, 0, 7); x.stroke();
  const t = a.win ? "1" : a.label === "Runner-up" ? "2" : (a.label.match(/\d+/) || ["★"])[0];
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
  const prizes = d.prizes.slice(0, 9), res = await gather(io, d.url, [...d.arts, ...prizes.map(p => p.img)]);
  return sheet(d.decks[0] ? d.decks[0].inks : ["amethyst"], x => {
    const top0 = 264 + 66 * Math.max(1, d.decks.length); // where the names of their decks end
    heroArt(x, d.arts.map(res.pic), top0 + 34);
    masthead(x, res.logo, "Player report", [...d.counts, d.since && `since ${d.since}`].filter(Boolean).join(" · "));
    bigName(x, d.name, 212);
    d.decks.forEach((k, i) => {
      const Y = 246 + i * 66;
      text(x, k.label, PAD, Y + 8, { size: 15, weight: 700, color: GOLD }); const w = inkRow(x, res.inks, k.inks, PAD, Y + 17, 30);
      x.save(); x.shadowColor = "rgba(15,8,24,.95)"; x.shadowBlur = 12; const nw = text(x, k.name, PAD + w, Y + 40, { size: 22, weight: 700, max: 340 }); text(x, k.note, PAD + w + nw + 12, Y + 39, { size: 16, color: DIM, max: 640 - w - nw }); x.restore();
    });
    let y = d.stats.length ? strip(x, d.stats, top0) : top0;
    if (d.awards.length) {
      const l = d.awards.slice(0, 8), more = d.awards.length - l.length, cw = (IN - 16) / 2, rh = 82;
      y = heading(x, "Awards", more > 0 ? `and ${more} more` : "", y + 52);
      l.forEach((a, i) => {
        const X = PAD + (i % 2) * (cw + 16), Y = y + Math.floor(i / 2) * rh;
        x.fillStyle = METAL[a.tone] + "1c"; rr(x, X, Y, cw, rh - 10, 12); x.fill(); x.strokeStyle = METAL[a.tone] + "55"; x.lineWidth = 1.2; x.stroke();
        medal(x, X + 36, Y + (a.tone === "plain" ? 36 : 28), 21, a);
        const lw = text(x, a.label + (a.n > 1 ? ` ×${a.n}` : ""), X + 72, Y + 31, { size: 21, weight: 700, family: SERIF, color: a.tone === "plain" ? CREAM : METAL[a.tone] });
        text(x, a.note, X + cw - 14, Y + 30, { size: 14, color: MUTED, align: "right", max: cw - lw - 100 }); text(x, a.where, X + 72, Y + 55, { size: 16, weight: 700, color: CREAM, max: cw - 86 });
      });
      y += Math.ceil(l.length / 2) * rh - 10;
    }
    if (prizes.length) {
      y = heading(x, "Prize cards", "what those finishes paid, where confirmed", y + 52);
      const h = 176, g = 14, wide = p => (p.mat ? h * 1.3 : h / 1.396), row = []; let W2 = 0;
      for (const p of prizes) { const w = wide(p); if (W2 + w > IN) continue; row.push([p, w]); W2 += w + g; }
      let X = PAD;
      for (const [p, w] of row) {
        const im = res.pic(p.img);
        if (p.mat && im) { const k = Math.min(w / im.naturalWidth, h / im.naturalHeight), mw = im.naturalWidth * k, mh = im.naturalHeight * k; x.save(); rr(x, X, y + (h - mh) / 2, mw, mh, 8); x.clip(); x.drawImage(im, X, y + (h - mh) / 2, mw, mh); x.restore(); } else cardFace(x, { ...p, pic: im }, X, y, w, h);
        text(x, p.at + (p.n > 1 ? ` ×${p.n}` : ""), X + w / 2, y + h + 22, { size: 15, weight: 700, color: GOLD, align: "center", max: w });
        X += w + g;
      }
      y += h + 26;
    }
    if (d.elo && d.elo.pts.length > 1 || d.pairs.length) {
      const both = d.elo && d.elo.pts.length > 1 && d.pairs.length, cw = both ? (IN - 40) / 2 : IN, top = y + 52; let a = top, b = top;
      if (d.elo && d.elo.pts.length > 1) { text(x, "Career Elo", PAD, top, { size: 24, weight: 700, family: SERIF, color: GOLD }); text(x, `now ${d.elo.now} · peak ${d.elo.peak}`, PAD + cw, top, { size: 16, weight: 700, color: CREAM, align: "right" }); lineChart(x, d.elo, PAD + 6, top + 30, cw - 12, 130); text(x, d.elo.from, PAD, top + 196, { size: 14, color: MUTED }); text(x, d.elo.to, PAD + cw, top + 196, { size: 14, color: MUTED, align: "right" }); a = top + 200; }
      if (d.pairs.length) {
        const X = both ? PAD + cw + 40 : PAD; text(x, "Ink pairs", X, top, { size: 24, weight: 700, family: SERIF, color: GOLD }); text(x, "circuit events", X + cw, top, { size: 15, color: MUTED, align: "right" });
        d.pairs.forEach((p, i) => { const Y = top + 20 + i * 38, w = inkRow(x, res.inks, p.inks, X, Y + 5, 25); text(x, p.name, X + w, Y + 25, { size: 17, weight: 700, max: cw - w - 220 }); text(x, `${p.events}×`, X + cw - 150, Y + 25, { size: 16, color: DIM, align: "right" }); text(x, p.record, X + cw - 62, Y + 25, { size: 16, color: CREAM, align: "right" }); text(x, p.pct == null ? "–" : Math.round(p.pct * 100) + "%", X + cw, Y + 25, { size: 16, weight: 800, color: p.pct > 0.5 ? TONE.w : DIM, align: "right" }); });
        b = top + 20 + d.pairs.length * 38;
      }
      y = Math.max(a, b);
    }
    if (d.recent.length) {
      y = heading(x, "Latest circuit events", "", y + 52);
      d.recent.forEach((r, i) => {
        const Y = y + i * 42, mid = Y + 28;
        if (i % 2 === 0) { x.fillStyle = "rgba(255,255,255,.04)"; rr(x, PAD, Y + 1, IN, 40, 8); x.fill(); }
        const R = PAD + IN - 14; if (r.elo) text(x, r.elo.t, R, mid, { size: 16, weight: 700, color: TONE[r.elo.k], align: "right" });
        text(x, r.record, R - 92, mid, { size: 17, weight: 700, align: "right" }); text(x, r.of, R - 246, mid, { size: 15, color: MUTED }); text(x, r.place, R - 254, mid, { size: 18, weight: 800, color: r.top ? GOLD : CREAM, align: "right" });
        text(x, r.date, PAD + 14, mid, { size: 15, color: MUTED }); inkRow(x, res.inks, r.inks, PAD + 112, Y + 9, 24); text(x, r.name, PAD + 178, mid, { size: 17, weight: 700, max: R - 330 - PAD - 178 });
      });
      y += d.recent.length * 42;
    }
    return foot(x, res, d, y + 40);
  });
}

/** The same player as a card, 5 by 7: art of what they play, a name bar, and their record as its text. */
export async function playerCard(d, io) {
  const CW = 1000, CH = 1400, res = await gather(io, d.url, d.arts), [c, x] = canvasOf(CW, CH), M = 34, inkA = INK[(d.decks[0] ? d.decks[0].inks : ["amethyst"])[0]], inkB = INK[(d.decks[0] ? d.decks[0].inks : ["", "sapphire"])[1]] || inkA;
  const pics = d.arts.map(res.pic).filter(Boolean), AH = 770, bar = 762;
  x.fillStyle = "#0b0612"; rr(x, 0, 0, CW, CH, 46); x.fill(); x.save(); rr(x, M, M, CW - 2 * M, CH - 2 * M, 26); x.clip();
  const g = x.createLinearGradient(0, 0, CW, CH); g.addColorStop(0, inkA); g.addColorStop(1, inkB); x.fillStyle = g; x.fillRect(0, 0, CW, CH);
  const w = CW - 2 * M;
  if (pics.length > 1) {
    for (const [i, pts, X, at] of [[0, [[0, 0], [w * 0.62, 0], [w * 0.4, AH], [0, AH]], 0, 0.5], [1, [[w * 0.62, 0], [w, 0], [w, AH], [w * 0.4, AH]], w * 0.38, 0.5]]) { x.save(); x.beginPath(); pts.forEach(([a, b], k) => (k ? x.lineTo(M + a, M + b) : x.moveTo(M + a, M + b))); x.clip(); art(x, pics[i], M + X, M, w * 0.62, AH, at); x.restore(); }
    x.strokeStyle = GOLD; x.lineWidth = 5; x.beginPath(); x.moveTo(M + w * 0.62, M); x.lineTo(M + w * 0.4, M + AH); x.stroke();
  } else if (pics[0]) art(x, pics[0], M, M, w, AH);
  else if (res.logo) x.drawImage(res.logo, CW / 2 - 190, M + 200, 380, 380 * res.logo.naturalHeight / res.logo.naturalWidth);
  const sh = x.createLinearGradient(0, M, 0, M + 190); sh.addColorStop(0, "rgba(11,6,18,.72)"); sh.addColorStop(1, "rgba(11,6,18,0)"); x.fillStyle = sh; x.fillRect(M, M, w, 190);
  // name bar
  const nb = x.createLinearGradient(M, 0, CW - M, 0); nb.addColorStop(0, inkA); nb.addColorStop(1, inkB); x.fillStyle = nb; x.fillRect(M, bar, w, 142); x.fillStyle = "rgba(11,6,18,.42)"; x.fillRect(M, bar, w, 142); x.fillStyle = GOLD; x.fillRect(M, bar, w, 4); x.fillRect(M, bar + 138, w, 4);
  const rw = 250, main = d.decks[0], z = fit(x, d.name, w - rw - 60, 62, 34);
  text(x, d.name, M + 30, bar + 70, { size: z, weight: 700, family: SERIF, max: w - rw - 60 });
  const sub = main ? main.name + (d.decks[1] ? ` and ${d.decks[1].name}` : "") : "Lorcana player", iw = main ? inkRow(x, res.inks, main.inks, M + 30, bar + 86, 32) : 0;
  text(x, sub, M + 30 + iw, bar + 112, { size: 22, weight: 700, color: "#fff", max: w - rw - 60 - iw });
  x.fillStyle = "rgba(11,6,18,.55)"; rr(x, CW - M - rw - 14, bar + 20, rw, 102, 16); x.fill(); x.strokeStyle = GOLD + "88"; x.lineWidth = 2; x.stroke();
  const rx = CW - M - rw / 2 - 14; text(x, d.record, rx, bar + 70, { size: fit(x, d.record, rw - 30, 40, 24), weight: 700, family: SERIF, align: "center" }); text(x, `${d.winPct} of matches`, rx, bar + 103, { size: 18, weight: 700, color: "#e9dff5", align: "center" });
  // text box
  const ty = bar + 142; x.fillStyle = "#f3ead8"; x.fillRect(M, ty, w, CH - M - ty - 74); const tint = x.createLinearGradient(M, 0, CW - M, 0); tint.addColorStop(0, inkA + "2e"); tint.addColorStop(1, inkB + "2e"); x.fillStyle = tint; x.fillRect(M, ty, w, CH - M - ty - 74);
  const kinds = [d.circuit && "Circuit", d.setchamp && "Set Championships", d.since && `Since ${d.since}`].filter(Boolean).join(" · ");
  x.fillStyle = "rgba(36,18,56,.88)"; x.fillRect(M, ty, w, 38); text(x, kinds, CW / 2, ty + 26, { size: 18, weight: 700, color: "#f3ead8", align: "center" });
  const q = 176, bx = M + 30, bw = w - q - 90; let y = ty + 82; const DARK = "#241238", lines = d.awards.slice(0, 5);
  for (const a of lines) {
    const t = a.label + (a.n > 1 ? ` ×${a.n}` : ""); x.font = `800 21px ${SANS}`; const tw = x.measureText(t).width + 24;
    x.fillStyle = DARK; rr(x, bx, y - 25, tw, 34, 7); x.fill(); text(x, t, bx + 12, y - 1, { size: 21, weight: 800, color: a.tone === "plain" ? "#f3ead8" : METAL[a.tone] }); text(x, a.where, bx + tw + 13, y - 1, { size: 21, weight: 700, color: DARK, max: bw - tw - 13 }); y += 47;
  }
  if (!lines.length) { text(x, d.counts.join(" and "), bx, y, { size: 24, weight: 700, color: DARK, max: bw }); y += 44; }
  const facts = [d.rank && `${d.rank.place} of ${Number(d.rank.of).toLocaleString("en-US")} in the ${d.season} standings`, [d.top8 && `${d.top8} Top 8${d.top8 === 1 ? "" : "s"}`, d.titles && `${d.titles} title${d.titles === 1 ? "" : "s"}`, ...d.counts].filter(Boolean).join(", ")].filter(Boolean);
  x.fillStyle = DARK + "44"; x.fillRect(bx, y - 18, bw, 1.5); y += 14;
  for (const f of facts) { text(x, f, bx, y, { size: 19, italic: true, color: "#4a3766", max: bw }); y += 28; }
  qrTile(x, res.qr, CW - M - q - 26, ty + 70, q); text(x, "Scan for the full record", CW - M - q / 2 - 26, ty + 70 + q + 26, { size: 15, weight: 700, color: DARK, align: "center" });
  x.fillStyle = "#0b0612"; x.fillRect(M, CH - M - 74, w, 74); text(x, d.shown, M + 26, CH - M - 27, { size: 24, weight: 800, color: GOLD }); text(x, `${d.asOf}${d.elo ? " · Elo by eLorcana" : ""}`, CW - M - 26, CH - M - 28, { size: 16, color: MUTED, align: "right" });
  x.restore();
  // the corner where a card has its cost: the rating, or the events played
  const hx = M + 92, hy = M + 96, r = 84, hex = k => { x.beginPath(); for (let i = 0; i < 6; i++) { const a = Math.PI / 6 + (i * Math.PI) / 3; x[i ? "lineTo" : "moveTo"](hx + k * Math.cos(a), hy + k * Math.sin(a)); } x.closePath(); };
  hex(r); x.fillStyle = "#170c26"; x.fill(); x.strokeStyle = GOLD; x.lineWidth = 6; x.stroke(); hex(r - 13); x.lineWidth = 1.5; x.stroke();
  text(x, d.elo ? d.elo.now : d.circuit + d.setchamp, hx, hy + 14, { size: d.elo ? 46 : 54, weight: 700, family: SERIF, align: "center" }); text(x, d.elo ? "Career Elo" : "events", hx, hy + 38, { size: 16, weight: 700, color: GOLD, align: "center" });
  if (res.logo && pics.length) { const lw = 116; x.drawImage(res.logo, CW - M - lw - 20, M + 18, lw, lw * res.logo.naturalHeight / res.logo.naturalWidth); }
  x.strokeStyle = GOLD; x.lineWidth = 3; rr(x, M, M, CW - 2 * M, CH - 2 * M, 26); x.stroke();
  return toBlob(c);
}
