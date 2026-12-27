/*
 * Packs.Ink scanner: whole-catalog ARTWORK search (2026-12-26).
 *
 * Which card is under the aim point, from its picture alone. The text path has to
 * read a name first, and it fails exactly where a scan is hard: glare on an
 * enchanted, a binder page where the biggest letters belong to the card next door,
 * a session whose OCR models never loaded. Here every card's ORB features (built at
 * the size a phone sees them, scripts/scanner/build_art_index.py) vote for where the
 * card's centre is and how big it is, and only votes that agree with the aim point
 * count. This is a SHORTLIST: scanner-worker.js then proves the winner with RANSAC
 * geometry (verifyIdentity in Index.html). No OpenCV here, so the search never
 * holds up the live loop's detector.
 *
 * Protocol (main -> worker):
 *   {type:'search', id, n, pts, ang, desc, w, h, cardW, top}
 *        pts Float32 [2n] px, ang Float32 [n] degrees, desc Uint8 [32n]; w,h = the
 *        query image; cardW = the width a card filling half the frame has in it
 *     -> {type:'search', id, hits:[{id, score}], ms}   best first
 * Emits {type:'ready', n} once the index is loaded, or {type:'failed', error}.
 *
 * scanner/art.bin: "ART1", u32 header length, JSON {n, f, w, ids, ws, hs}, then (4-byte
 * aligned) desc u32 [n*f*4] (the first 128 bits of each ORB descriptor), then
 * x u8, y u8, angle u8, each [n*f] (x, y as a share of the entry's ws x hs). Angle
 * 0-255 is a full turn. w = the portrait card width every entry was built at. A
 * Location has TWO entries under one id, portrait and turned upright (landscape),
 * because it is held either way. A card with fewer than f features pads with x = y = angle = 0 and a
 * zero descriptor, which no real feature comes near.
 */
"use strict";

const ART_URL = "scanner/art.bin?v=1";
const MAX_DIST = 32;          // of 128 bits
const ANGLE_TOL = 15;         // degrees: people hold a card roughly upright
const SCALES = [0.78, 0.93, 1.1, 1.32, 1.6];   // x cardW: how big the card may be
const GRID = 12;
const MAX_QUERY = 1000;       // features a query may carry
let IX = null;
// The one hot loop, as 269 bytes of WebAssembly SIMD: for each catalog feature, the
// nearest query feature by Hamming distance among those at a similar angle. Plain JS
// took 1-2 s a search on a laptop. Source and build: scripts/scanner/art_kernel.mjs.
// SIMD needs nothing newer than the text reader already does (iOS 16.4).
const KERNEL = "AGFzbQEAAAABDQFgCX9/f39/f39/fwACCAEBZQFtAgABAwIBAAcFAQFtAAAK3gEB2wEDBn8BfgJ7IAJFBEAPCwNAIAEtAABBAnQiDiAFaigCACEJIA4gBmooAgAhCiAIIQtBfyEMIAD9AAAAIRAgCSAKSQRAIAMgCUEEdGohCSADIApBBHRqIQoDQCAJ/QAAACAQ/VH9YiIR/R0AIBH9HQF8QoGChIiQoMCAAX5COIinIg0gC0kEQCANIQsgCSEMCyAJQRBqIgkgCkkNAAsLIAcgDEF/RgR/QX8FIAQgDCADa0EDdmouAQALOwEAIABBEGohACABQQFqIQEgB0ECaiEHIAJBAWsiAg0ACws=";

(async () => {
  try {
    const r = await fetch(ART_URL);
    if (!r.ok) throw new Error("art.bin HTTP " + r.status);
    const buf = await r.arrayBuffer(), dv = new DataView(buf);
    if (dv.getUint32(0, true) !== 0x31545241) throw new Error("art.bin: bad magic");
    const hl = dv.getUint32(4, true), H = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, hl)));
    const at = (8 + hl + 3) & ~3, nf = H.n * H.f;
    // one block of memory: desc | x | y | angle | matches | then each query's features
    const oM = nf * 19 + (nf & 1), oQ = (oM + 2 * nf + 15) & ~15, qMax = 3 * MAX_QUERY;
    const mem = new WebAssembly.Memory({ initial: Math.ceil((oQ + qMax * 18 + 2052) / 65536) });
    const { instance } = await WebAssembly.instantiate(Uint8Array.from(atob(KERNEL), (c) => c.charCodeAt(0)), { e: { m: mem } });
    const u8 = new Uint8Array(mem.buffer);
    u8.set(new Uint8Array(buf, at, nf * 19));
    IX = { n: H.n, f: H.f, w: H.w, ids: H.ids, ws: H.ws, hs: H.hs, mem: mem.buffer, run: instance.exports.m, oQ, qMax, oM,
      x: u8.subarray(nf * 16, nf * 17), y: u8.subarray(nf * 17, nf * 18), match: new Int16Array(mem.buffer, oM, nf) };
    postMessage({ type: "ready", n: H.n });
  } catch (e) { postMessage({ type: "failed", error: String((e && e.message) || e) }); }
})();

function search(m) {
  const { n: NC, f: F, w: RW, ws, hs, match, mem, oQ, qMax, oM } = IX, nq = Math.min(m.n, MAX_QUERY), NF = NC * F;
  // query features sorted by angle and laid out three turns long, so "within 15
  // degrees" is one contiguous run for every catalog feature
  const order = Array.from({ length: nq }, (_, i) => i).sort((a, b) => m.ang[a] - m.ang[b]);
  const qd = new Uint8Array(mem, oQ, qMax * 16), qi = new Int16Array(mem, oQ + qMax * 16, qMax), qa = new Float32Array(nq * 3);
  for (let t = 0; t < 3; t++) for (let k = 0; k < nq; k++) {
    const j = t * nq + k, i = order[k];
    qa[j] = m.ang[i] + (t - 1) * 360; qi[j] = i;
    qd.set(m.desc.subarray(32 * i, 32 * i + 16), 16 * j);
  }
  const oLo = (oQ + qMax * 18 + 3) & ~3, lo = new Int32Array(mem, oLo, 256), hi = new Int32Array(mem, oLo + 1024, 256);
  for (let a = 0, p = 0, e = 0; a < 256; a++) {
    const g = a * 360 / 256;
    while (p < qa.length && qa[p] < g - ANGLE_TOL) p++;
    while (e < qa.length && qa[e] <= g + ANGLE_TOL) e++;
    lo[a] = p; hi[a] = e;
  }
  // best query feature for every catalog feature (-1 = none under MAX_DIST)
  IX.run(0, NF * 18, NF, oQ, oQ + qMax * 16, oLo, oLo + 1024, oM, MAX_DIST);
  const df = new Int32Array(nq);
  for (let r = 0; r < NF; r++) if (match[r] >= 0) df[match[r]]++;
  // a feature the whole catalog has (the frame, the ink well) is worth little
  const w = new Float32Array(nq);
  for (let i = 0; i < nq; i++) w[i] = 1 / (1 + df[i] / 32);
  // each match votes for the card centre it implies; keep the best 2x2 block of
  // cells over a small grid around the aim point (the image centre), per scale
  const ax = m.w / 2, ay = m.h / 2, h = new Float32Array(GRID * GRID), score = new Float32Array(NC);
  for (let c = 0; c < NC; c++) {
    const W = ws[c], H = hs[c], r0 = c * F;
    let best = 0;
    for (const S of SCALES) {
      const s = S * m.cardW / RW, cell = 0.07 * s * Math.max(W, H);
      h.fill(0);
      for (let r = r0; r < r0 + F; r++) {
        const i = match[r];
        if (i < 0) continue;
        const gx = (m.pts[2 * i] - s * (IX.x[r] / 255 - 0.5) * W - ax) / cell + GRID / 2;
        const gy = (m.pts[2 * i + 1] - s * (IX.y[r] / 255 - 0.5) * H - ay) / cell + GRID / 2;
        if (gx < 0 || gy < 0 || gx >= GRID || gy >= GRID) continue;
        h[(gy | 0) * GRID + (gx | 0)] += w[i];
      }
      for (let y = 0; y < GRID - 1; y++) for (let x = 0; x < GRID - 1; x++) {
        const k = y * GRID + x, v = h[k] + h[k + 1] + h[k + GRID] + h[k + GRID + 1];
        if (v > best) best = v;
      }
    }
    score[c] = best;
  }
  const hits = [], seen = new Set();
  for (const c of Array.from(score.keys()).sort((a, b) => score[b] - score[a])) {
    if (hits.length >= (m.top || 10)) break;
    if (seen.has(IX.ids[c])) continue;
    seen.add(IX.ids[c]);
    hits.push({ id: IX.ids[c], score: Math.round(score[c] * 100) / 100 });
  }
  return hits;
}

onmessage = (e) => {
  const m = e.data;
  if (m.type !== "search") return;
  const t0 = Date.now();
  let hits = [];
  try { if (IX && m.n >= 8) hits = search(m); } catch (err) { postMessage({ type: "search", id: m.id, hits: [], error: String((err && err.message) || err) }); return; }
  postMessage({ type: "search", id: m.id, hits, ms: Date.now() - t0 });
};
