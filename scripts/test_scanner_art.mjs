// Guard: the picture-first identify (2026-12-26) finds the card under the aim point.
//
//   node scripts/test_scanner_art.mjs
//
// scanner-art-worker.js shortlists the whole catalog against scanner/art.bin,
// scanner-worker.js proves the winner with a card outline that must hold the aim
// point, and Index.html decides. This runs the REAL worker over the REAL index
// (a card's own features, shifted, scaled and thinned, must bring that card back
// first), checks the outline rule against a neighbour, and pins the wiring that
// keeps a wrong picture or a wrong re-read from replacing a right answer.
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { searchKernel, knnKernel, base64 } from "./scanner/art_kernel.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => fs.readFileSync(path.join(REPO, f), "utf8").replace(/\r\n/g, "\n");
const HTML = read("Index.html"), CVW = read("scanner-worker.js"), ARTW = read("scanner-art-worker.js");
let fails = 0;
const check = (cond, msg) => { console.log((cond ? "  ok    " : "  FAIL  ") + msg); if (!cond) fails++; };

// ---- the index --------------------------------------------------------------
const bin = fs.readFileSync(path.join(REPO, "scanner/art.bin"));
const hl = bin.readUInt32LE(4), H = JSON.parse(bin.subarray(8, 8 + hl).toString());
const at = (8 + hl + 3) & ~3, nf = H.n * H.f;
check(bin.subarray(0, 4).toString() === "ART1" && bin.length === at + nf * 19, `art.bin is whole: ${H.n} entries x ${H.f} features, ${(bin.length / 1e6).toFixed(1)} MB`);
check(H.ids.length === H.n && H.ws.length === H.n && H.hs.length === H.n, "every entry has an id and a size");
const cards = JSON.parse(read("scanner/index.json")).cards, have = new Set(H.ids);
const lost = cards.filter((c) => !have.has(c.id));
check(!lost.length, `every card in index.json is in art.bin (missing: ${lost.slice(0, 3).map((c) => c.name).join(", ") || "none"}) — rebuild both together`);

// ---- the real worker --------------------------------------------------------
const posted = [];
let wake = null;
const box = { WebAssembly, atob, fetch: async () => ({ ok: true, arrayBuffer: async () => bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.length) }),
  postMessage: (m) => { posted.push(m); if (wake) wake(); }, TextDecoder, console };
vm.createContext(box);
vm.runInContext(ARTW, box);
while (!posted.length) await new Promise((r) => { wake = r; });
check(posted[0].type === "ready" && posted[0].n === H.n, "the worker loads the index");

// a query made from entry c's own features: every other one, at the given scale and
// offset from the aim point, with a few descriptor bits flipped
const queryOf = (c, scale, dx, dy) => {
  const W = 360, HH = 504, n = H.f >> 1;
  const pts = new Float32Array(2 * n), ang = new Float32Array(n), desc = new Uint8Array(32 * n);
  for (let k = 0; k < n; k++) {
    const r = c * H.f + 2 * k, x = bin[at + nf * 16 + r], y = bin[at + nf * 17 + r];
    pts[2 * k] = W / 2 + dx + scale * (x / 255 - 0.5) * H.ws[c];
    pts[2 * k + 1] = HH / 2 + dy + scale * (y / 255 - 0.5) * H.hs[c];
    ang[k] = bin[at + nf * 18 + r] * 360 / 256;
    bin.copy(desc, 32 * k, at + 16 * r, at + 16 * r + 16);
    for (let b = 0; b < 12; b++) desc[32 * k + ((k * 7 + b * 5) % 16)] ^= 1 << ((k + b) % 8);
  }
  return { type: "search", n, pts, ang, desc, w: W, h: HH, cardW: 250, top: 10 };
};
const ask = (q) => { box.onmessage({ data: { ...q, id: 1 } }); return posted.pop(); };
{
  const pick = Array.from({ length: 12 }, (_, i) => Math.floor((i + 0.5) * H.n / 12));
  const ranks = pick.map((c) => ask(queryOf(c, 1.05, 12, -15)).hits.findIndex((h) => h.id === H.ids[c]));
  check(ranks.every((r) => r >= 0 && r < 3), `12 cards spread over the catalog each come back in the top 3 (${ranks.join(",")})`);
  const own = ask(queryOf(pick[5], 1.05, 0, 0)).hits[0].score, off = (ask(queryOf(pick[5], 1.05, 330, 0)).hits.find((h) => h.id === H.ids[pick[5]]) || { score: 0 }).score;
  check(off < own / 2, `the same card a full card-width away from the aim point scores far less (${off} vs ${own})`);
  const r = ask({ type: "search", n: 0, pts: new Float32Array(0), ang: new Float32Array(0), desc: new Uint8Array(0), w: 360, h: 504, cardW: 250 });
  check(Array.isArray(r.hits) && r.hits.length === 0, "a frame with no features answers with no hits");
}

// ---- the matching loop --------------------------------------------------------
check(ARTW.includes(`const KERNEL = "${base64(searchKernel)}";`) && CVW.includes(`const KNN_KERNEL = "${base64(knnKernel)}";`),
  "both workers carry the loops scripts/scanner/art_kernel.mjs builds (node scripts/scanner/art_kernel.mjs --write)");
const bits = (x) => { let n = 0; while (x) { n += x & 1; x >>= 1; } return n; };
{
  const mem = new WebAssembly.Memory({ initial: 4 }), u8 = new Uint8Array(mem.buffer), N = 400, Q = 90;
  const { instance } = await WebAssembly.instantiate(searchKernel, { e: { m: mem } });
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const D = 0, A = N * 16, QD = 16 * 1024, QI = QD + Q * 16, LO = QI + 2 * Q + (2 * Q) % 4, HI = LO + 1024, OUT = HI + 1024;
  for (let i = 0; i < Q * 16; i++) u8[QD + i] = rnd() * 256;
  for (let i = 0; i < N; i++) { const q = Math.floor(rnd() * Q); for (let b = 0; b < 16; b++) u8[D + 16 * i + b] = u8[QD + 16 * q + b] ^ (rnd() < 0.3 ? rnd() * 256 : 0); u8[A + i] = rnd() * 256; }
  const qi = new Int16Array(mem.buffer, QI, Q).map((_, i) => 1000 + i);
  new Int16Array(mem.buffer, QI, Q).set(qi);
  const lo = new Int32Array(mem.buffer, LO, 256), hi = new Int32Array(mem.buffer, HI, 256);
  for (let a = 0; a < 256; a++) { lo[a] = Math.floor(rnd() * Q); hi[a] = Math.min(Q, lo[a] + Math.floor(rnd() * Q)); }
  instance.exports.m(D, A, N, QD, QI, LO, HI, OUT, 32);
  let bad = 0, hit = 0;
  const out = new Int16Array(mem.buffer, OUT, N);
  for (let i = 0; i < N; i++) {
    let best = 32, b = -1;
    for (let k = lo[u8[A + i]]; k < hi[u8[A + i]]; k++) { let d = 0; for (let j = 0; j < 16; j++) d += bits(u8[D + 16 * i + j] ^ u8[QD + 16 * k + j]); if (d < best) { best = d; b = k; } }
    if (out[i] !== (b < 0 ? -1 : 1000 + b)) bad++;
    if (b >= 0) hit++;
  }
  check(bad === 0 && hit > 50, `the search loop agrees with plain JS on ${N} features (${hit} matched, ${bad} different)`);
}

{
  const mem = new WebAssembly.Memory({ initial: 1 }), u8 = new Uint8Array(mem.buffer), N = 60, R = 70;
  const run = new WebAssembly.Instance(new WebAssembly.Module(knnKernel), { e: { m: mem } }).exports.m;
  let seed = 11;
  for (let i = 0; i < (N + R) * 32; i++) u8[i] = (seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 8;
  for (let b = 0; b < 32; b++) { u8[(N + 3) * 32 + b] = u8[b]; u8[(N + 9) * 32 + b] = 255 - u8[32 + b]; }   // an exact match, and an exact opposite
  run(0, N, N * 32, R, (N + R) * 32);
  const out = new Int32Array(mem.buffer, (N + R) * 32, 3 * N);
  let bad = 0;
  for (let i = 0; i < N; i++) {
    const d = Array.from({ length: R }, (_, j) => { let n = 0; for (let b = 0; b < 32; b++) n += bits(u8[32 * i + b] ^ u8[32 * (N + j) + b]); return n; });
    const s2 = d.slice().sort((x, y) => x - y);
    if (d[out[3 * i]] !== s2[0] || out[3 * i + 1] !== s2[0] || out[3 * i + 2] !== s2[1]) bad++;
  }
  check(bad === 0 && out[0] === 3 && out[1] === 0, `the two-nearest loop agrees with plain JS on ${N} descriptors (${bad} different)`);
}

// ---- the outline rule ---------------------------------------------------------
{
  const cut = (a, b) => CVW.slice(CVW.indexOf(a), CVW.indexOf(b));
  const outlineHoldsAim = new Function("dist", cut("function outlineHoldsAim", "function handleArtQuery") + "return outlineHoldsAim;")((a, b) => Math.hypot(a.x - b.x, a.y - b.y));
  const ref = { w: 488, h: 681 }, w = 454, h = 635;
  // query -> ref for a card of width cw whose top-left corner sits at (x, y)
  const H2 = (cw, x, y) => { const k = ref.w / cw; return [k, 0, -x * k, 0, k, -y * k, 0, 0, 1]; };
  check(outlineHoldsAim(H2(300, 77, 108), ref, w, h), "a card in the middle of the frame is accepted");
  check(outlineHoldsAim(H2(300, 40, 60), ref, w, h), "…and one a little off centre");
  check(!outlineHoldsAim(H2(300, 300, 108), ref, w, h), "the card NEXT to the aim point is refused, however well it matches");
  check(!outlineHoldsAim(H2(40, 207, 290), ref, w, h), "a speck is not a card");
  const k = ref.w / 300;
  check(!outlineHoldsAim([-k, 0, 377 * k, 0, k, -108 * k, 0, 0, 1], ref, w, h), "a mirrored outline is refused");
const q = ref.w / 250;
  check(outlineHoldsAim([0, q, -192 * q, -q, 0, ref.h + 52 * q, 0, 0, 1], ref, w, h), "a sideways card (a Location read upright) is accepted");
}

// ---- the page's rules -----------------------------------------------------------
{
  const s = HTML.indexOf("const SCAN_ORB = {"), e = HTML.indexOf("// what rec makes of a digit it half-sees");
  const { SCAN_ART, scanArtShort, scanArtVerdict, scanArtAgrees } = new Function(HTML.slice(s, e) + "return { SCAN_ART, scanArtShort, scanArtVerdict, scanArtAgrees };")();
  const hits = [{ id: "a", score: 20 }, { id: "b", score: 20 * SCAN_ART.NEAR }, { id: "c", score: 20 * SCAN_ART.NEAR - 0.1 }];
  check(scanArtShort(hits).join() === "a,b", "only cards near the best score are fetched and compared");
  check(scanArtShort(Array.from({ length: 12 }, (_, i) => ({ id: "x" + i, score: 9 }))).length === SCAN_ART.MAX_CANDS, "…and never more than MAX_CANDS");
  check(scanArtShort([]).length === 0 && scanArtShort(null).length === 0, "no hits, no shortlist");
  // field numbers: scan 2258 with its card, then the same frame with its card taken away
  const family = (a, b) => a[0] === b[0];   // "m1"/"m2" are two printings of one card
  const v = (scores, art, ncc) => scanArtVerdict(scores, art, ncc || {}, family);
  const st = (x) => (x.sure ? "sure" : x.likely ? "likely" : "no");
  check(st(v({ a: 199, b: 18 }, { a: 105, b: 0 })) === "sure", "a card whose picture lines up is proven");
  check(st(v({ a: 120, b: 40 }, { a: 3, b: 0 })) === "likely", "120 matches on the frame and text box alone prove nothing: the name must agree");
  check(st(v({ a: 123, b: 90 }, { a: 10, b: 0 })) === "sure", "…and a neighbour of the same ink matching on its frame does not cast doubt on a proven picture");
  check(st(v({ a: SCAN_ART.MIN_INLIERS - 1, b: 0 }, { a: 19, b: 0 })) === "no", `under ${SCAN_ART.MIN_INLIERS} matches nothing is claimed`);
  check(st(v({ a: 90, b: 80 }, { a: 40, b: 35 })) === "no", "two different cards that both line up settle nothing");
  const tie = v({ m1: 243, m2: 217, b: 11 }, { m1: 90, m2: 80, b: 0 }, { m2: 0.803 });
  check(tie.sure && tie.twins.join() === "m2", "a base card and its Epic that match about equally are a tie for the collector number");
  check(v({ m1: 129, m2: 20 }, { m1: 60, m2: 0 }).twins.length === 0, "…but a printing with different art that barely matches is not");
  check(st(v({ m1: 146, m2: 74 }, { m1: 46, m2: 32 })) === "sure", "a card's own promo sharing its art casts no doubt on which CARD it is (scan 960)");
  const art = { likely: true, top: { name: "Blue Fairy" } }, says = (...n) => ({ nameConf: "high", names: n.map((name) => ({ name })) });
  check(scanArtAgrees(art, says("Blue Fairy")) && !scanArtAgrees(art, says("They Never Come Back")) && !scanArtAgrees(art, {}) && !scanArtAgrees({ top: art.top }, says("Blue Fairy")),
    "a likely picture counts only with the same name read off the card");
}

// ---- the wiring -----------------------------------------------------------------
check(/const artP = job\.capBlobP\.then\(b => artIdentify\(b, lock\)\)/.test(HTML), "a snap is identified from its picture, with the live lock among the cards compared");
check(/window\.__scanBench = async[\s\S]*?artIdentify\(await canvasToBlob/.test(HTML), "…and so is __scanBench, so the bench measures what ships");
check(/if\(\(!art \|\| \(art\.likely && art\.top\.name !== lock\.name\)\) && job\.lockVerify/.test(HTML), "a text re-read may overturn a live lock only when the picture could not be judged or leans to another character");
check(/if\(art && art\.card\)\{\s*dropCanvas\(rect\); rect = art\.card;/.test(HTML) && /if\(o0\.rect \|\| artCard\)/.test(HTML), "the name is read off the card the picture matched, not the detector's crop (the card next to it, in a binder)");
check(/const unread = foreign \|\|/.test(HTML) && /const foreign = !lock &&/.test(HTML), "a non-English card is still turned away after the picture matched");
check(/focus: !!focus, cardW/.test(HTML) && /orbVerify\(frameBlob, cands, true\)/.test(HTML) && /msg\.focus && !\(m\.H && outlineHoldsAim/.test(CVW), "the picture is judged at the aim point");
check(/img: lorcastToProxy\(SCAN_THUMB_SMALL\(id\)/.test(HTML), "before the site's catalog loads, the picture to compare comes through the proxy (Lorcast sends no CORS header)");
check(/trc\("ocr-fail"/.test(HTML) && /if\(!retry\) setTimeout/.test(HTML), "a failed text-reader load is traced and tried once more");

console.log(fails ? `\n${fails} failed` : "\nall passed");
process.exit(fails ? 1 : 0);
