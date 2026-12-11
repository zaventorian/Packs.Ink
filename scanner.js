/*
 * Packs.Ink card scanner — on-device visual matcher.
 *
 * Loads the shipped descriptor index (scanner/index.json + color.bin + dhash.bin)
 * and matches a camera frame (canvas) against ~2,950 Lorcana cards entirely in the
 * browser. No backend, no per-scan cost. Mirrors scripts/scanner/descriptors.py:
 *   - colorSig: 12x12 RGB grid, global mean-centred + L2-normalised (432-dim)
 *   - dhash64 : 9x8 grayscale horizontal-gradient hash (light tiebreaker)
 *
 * Ranking is cosine (dot product, since refs are unit-norm) on the colour sig;
 * the top-K are re-ranked with a small dHash-hamming penalty to separate cards
 * that share a colour palette but differ in layout.
 *
 * Exposes window.CardScanner. Classic script (no build step), like logo.js.
 */
(function () {
  "use strict";

  var GRID = 12;
  var DIMS = GRID * GRID * 3; // 432
  var BASE = "scanner/";
  var IDXV = "?v=11"; // bump when color.bin/index.json content changes (v11 = 3642 cards rebuilt from the 2026-12-11 catalog: 32 retired prestage ids out, Hyperia City under Lorcast's ids, the C3/DIS/P4 promos in; v10 = 3503 cards: official-gallery / duels.ink art for 17 more Hyperia City stand-ins + #216, 2026-10-02; v9 = Hyperia City: official-gallery art for 38 stand-ins + 5 new cards, 2026-10-01; v7 = 3456 cards: duels.ink art for 46 stand-ins + 5 promos, art_key keeps its card-art folder, 2026-09-30; v6 = 3396 cards incl. Hyperia City + CC2, the 4 image_large-only C1 promos, no Coconut/suppressed rows, 2026-09-26; v5 = Locations rotated upright + 3210 cards, 2026-07-29; v4 = Set 13 REAL Lorcast art)
  var TXTV = "?v=11"; // bump when text.json content/shape changes (v11 = the same cards as index.json v11, 2026-12-11; v10 = the same cards as index.json v10, 2026-10-02; v9 = the same cards as index.json v9, 2026-10-01; v7 = the same 3456 cards as index.json v7, 2026-09-30; v6 = 3396 cards incl. Hyperia City + `d` release dates, the same card set as index.json, 2026-09-26; v5 = +rarity code `r` for base-before-chase ordering, 2026-07-23)

  var state = {
    loaded: false,
    loading: null,
    count: 0,
    dims: DIMS,
    scale: 1,
    color: null, // Int8Array(count*DIMS)
    dhashLo: null, // Uint32Array(count)
    dhashHi: null, // Uint32Array(count)
    cards: null, // [{id,name,version,set_id,rarity,art_key}]
    // Cards the shipped index predates, fed in by the page (addCards). Kept OUT of
    // `cards`, whose rows line up with color.bin: these have no colour vector.
    extra: [],
  };

  // --- reusable offscreen canvases (avoid per-frame allocation) ---
  var tmp = document.createElement("canvas");
  var tmpCtx = tmp.getContext("2d", { willReadFrequently: true });
  var small = document.createElement("canvas");
  small.width = GRID; small.height = GRID;
  var smallCtx = small.getContext("2d", { willReadFrequently: true });
  var gcv = document.createElement("canvas");
  gcv.width = 9; gcv.height = 8;
  var gctx = gcv.getContext("2d", { willReadFrequently: true });

  function popcount(x) {
    x = x - ((x >>> 1) & 0x55555555);
    x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
    x = (x + (x >>> 4)) & 0x0f0f0f0f;
    return (x * 0x01010101) >>> 24;
  }

  // Two-step high-quality downscale of a source (canvas/video/image region) to
  // GRIDxGRID, then the colour sig. `sx,sy,sw,sh` = crop rect in the source.
  function colorSig(src, sx, sy, sw, sh) {
    var mid = 48;
    tmp.width = mid; tmp.height = mid;
    tmpCtx.imageSmoothingEnabled = true;
    tmpCtx.imageSmoothingQuality = "high";
    tmpCtx.drawImage(src, sx, sy, sw, sh, 0, 0, mid, mid);
    smallCtx.imageSmoothingEnabled = true;
    smallCtx.imageSmoothingQuality = "high";
    smallCtx.drawImage(tmp, 0, 0, mid, mid, 0, 0, GRID, GRID);
    var data = smallCtx.getImageData(0, 0, GRID, GRID).data; // RGBA, row-major
    var v = new Float32Array(DIMS);
    var npx = GRID * GRID, p, i;
    // gray-world white balance: scale each channel to a common mean so a warm/cool
    // colour cast (indoor light / phone auto-WB) doesn't make every card match the
    // yellow/amber reference art. MUST match descriptors.py color_sig — the
    // reference index is built the same way. (Real scans: 2% -> 30% top-1.)
    var mR = 0, mG = 0, mB = 0;
    for (p = 0; p < npx; p++) { mR += data[p * 4]; mG += data[p * 4 + 1]; mB += data[p * 4 + 2]; }
    mR /= npx; mG /= npx; mB /= npx;
    var gray = (mR + mG + mB) / 3;
    var sR = gray / (mR || 1e-3), sG = gray / (mG || 1e-3), sB = gray / (mB || 1e-3);
    var mean = 0, r, g, b;
    for (p = 0; p < npx; p++) {
      r = data[p * 4] * sR; g = data[p * 4 + 1] * sG; b = data[p * 4 + 2] * sB;
      v[p * 3] = r; v[p * 3 + 1] = g; v[p * 3 + 2] = b;
      mean += r + g + b;
    }
    mean /= DIMS;
    var norm = 0;
    for (i = 0; i < DIMS; i++) { v[i] -= mean; norm += v[i] * v[i]; }
    norm = Math.sqrt(norm) || 1;
    for (i = 0; i < DIMS; i++) v[i] /= norm;
    return v;
  }

  // dHash: 9x8 grayscale (ITU-R 601, matching PIL "L"), horizontal gradient.
  function dhash64(src, sx, sy, sw, sh) {
    gctx.imageSmoothingEnabled = true;
    gctx.imageSmoothingQuality = "high";
    gctx.drawImage(src, sx, sy, sw, sh, 0, 0, 9, 8);
    var d = gctx.getImageData(0, 0, 9, 8).data;
    var g = new Float32Array(72), k;
    for (k = 0; k < 72; k++) {
      g[k] = 0.299 * d[k * 4] + 0.587 * d[k * 4 + 1] + 0.114 * d[k * 4 + 2];
    }
    var lo = 0, hi = 0, bit = 0, y, x, idx, pos;
    for (y = 0; y < 8; y++) {
      for (x = 0; x < 8; x++) {
        idx = y * 9 + x;
        var on = g[idx + 1] > g[idx] ? 1 : 0;
        // descriptors.py packs MSB-first (`out = (out << 1) | b`) and dhash.bin
        // is written from THAT, so the first bit is uint64 bit 63 — not bit 0.
        // Packing LSB-first here reverses the whole 64-bit run, which made every
        // hamming distance land at ~32/64 (i.e. random) instead of 3-14, so the
        // dHash tiebreaker contributed noise rather than signal. Verified in
        // Chromium against the shipped index: bit-reversing the query hash took
        // correct matches from 30-47 down to 3-14.
        pos = 63 - bit;
        if (pos >= 32) hi = (hi | (on << (pos - 32))) >>> 0;
        else lo = (lo | (on << pos)) >>> 0;
        bit++;
      }
    }
    return { lo: lo >>> 0, hi: hi >>> 0 };
  }

  // A 404 / 500 body is not an index; say so instead of parsing an error page.
  function okOrThrow(r) { if (r && r.ok === false) throw new Error("HTTP " + r.status + " for " + r.url); }

  function load() {
    if (state.loaded) return Promise.resolve(state);
    if (state.loading) return state.loading;
    state.loading = Promise.all([
      fetch(BASE + "index.json" + IDXV).then(function (r) { okOrThrow(r); return r.json(); }),
      fetch(BASE + "color.bin" + IDXV).then(function (r) { okOrThrow(r); return r.arrayBuffer(); }),
      fetch(BASE + "dhash.bin" + IDXV).then(function (r) { okOrThrow(r); return r.arrayBuffer(); }),
    ]).then(function (res) {
      var man = res[0];
      state.count = man.count;
      state.dims = man.dims;
      state.scale = man.scale || 1;
      state.cards = man.cards;
      state.color = new Int8Array(res[1]);
      var dv = new DataView(res[2]);
      state.dhashLo = new Uint32Array(man.count);
      state.dhashHi = new Uint32Array(man.count);
      for (var i = 0; i < man.count; i++) {
        state.dhashLo[i] = dv.getUint32(i * 8, true);
        state.dhashHi[i] = dv.getUint32(i * 8 + 4, true);
      }
      state.loaded = true;
      return state;
    }, function (e) {
      // Forget a failed load. Kept, the rejected promise answered every later
      // open with the same error until a full reload: one network blip in a
      // card shop broke the scanner (and the deck-image import) for the session.
      state.loading = null;
      throw e;
    });
    return state.loading;
  }

  // Search a prepared crop. Returns top-k [{row, card, color, dist}].
  // `lambda` blends dHash hamming into the top-N re-rank (0 = colour only).
  function searchCrop(src, sx, sy, sw, sh, k, lambda) {
    if (!state.loaded) throw new Error("CardScanner not loaded");
    k = k || 5;
    lambda = lambda == null ? 0.12 : lambda;
    var qv = colorSig(src, sx, sy, sw, sh);
    var qd = dhash64(src, sx, sy, sw, sh);
    var color = state.color, dims = state.dims, n = state.count;
    // colour dot products (refs are unit-norm * scale; scale is constant so it
    // doesn't affect ranking)
    var scores = new Float32Array(n);
    var base = 0, i, d, acc;
    for (i = 0; i < n; i++) {
      acc = 0; base = i * dims;
      for (d = 0; d < dims; d++) acc += qv[d] * color[base + d];
      scores[i] = acc;
    }
    // take top-K2 by colour, then re-rank with dHash penalty
    var K2 = Math.max(k, 25);
    var idxs = topK(scores, K2);
    var colMax = scores[idxs[0]] || 1;
    var reranked = idxs.map(function (ri) {
      var ham = popcount((state.dhashLo[ri] ^ qd.lo) >>> 0) +
                popcount((state.dhashHi[ri] ^ qd.hi) >>> 0);
      // normalise colour to ~[0,1] vs the round's best, subtract dHash penalty
      var blended = (scores[ri] / colMax) - lambda * (ham / 64);
      return { row: ri, score: scores[ri], blended: blended, ham: ham };
    });
    reranked.sort(function (a, b) { return b.blended - a.blended; });
    return reranked.slice(0, k).map(function (r) {
      return {
        row: r.row,
        card: state.cards[r.row],
        color: r.score,
        ham: r.ham,
        blended: r.blended,
      };
    });
  }

  function topK(scores, k) {
    // simple partial selection; n is small (~3k) so this is fine per frame
    var n = scores.length;
    var idx = new Array(n);
    for (var i = 0; i < n; i++) idx[i] = i;
    idx.sort(function (a, b) { return scores[b] - scores[a]; });
    return idx.slice(0, k);
  }

  // ---- text matcher (OCR'd card text → fuzzy match vs the card DB) ----------
  // Validated to fix the cases colour confuses (Helga, Joshua Sweet): even
  // garbled OCR matches because distinctive name/ability tokens carry weight
  // (IDF — rare tokens score high, generic "during your turn" tokens don't).
  var text = { loaded: false, loading: null, cards: null, toks: null, idf: null, asOf: null, extra: [] };

  function tnorm(s) { return (s || "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim(); }
  function ttoks(s) { return tnorm(s).split(" ").filter(function (w) { return w.length >= 3; }); }

  // Today as the browser sees it, local calendar date (a set released on the 16th
  // is out on the 16th wherever you are). opts.asOf pins it — the replay harness
  // passes the date its reads were frozen, since a read recorded in September was
  // made before an October set existed.
  function localYmd() {
    var d = new Date(), p = function (n) { return (n < 10 ? "0" : "") + n; };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
  }
  function loadText(opts) {
    if (text.loaded) return Promise.resolve(text);
    if (text.loading) return text.loading;
    text.asOf = (opts && opts.asOf) || localYmd();
    text.loading = fetch(BASE + "text.json" + TXTV).then(function (r) { okOrThrow(r); return r.json(); }).then(function (cards) {
      ingestText(text.extra.length ? cards.concat(text.extra) : cards);
      return text;
    }, function (e) { text.loading = null; throw e; });
    return text.loading;
  }
  // Sort + tokenize the text index. Runs once when text.json lands, and again
  // whenever addCards brings in a card the shipped file predates.
  function ingestText(cards) {
    var asOf = text.asOf;
    // a shipped row always wins over a page-supplied copy of the same card
    var seenId = Object.create(null);
    cards = cards.filter(function (c) { if (!c || !c.id || seenId[c.id]) return false; seenId[c.id] = 1; return true; });
    // CANONICAL ORDER — base printing before chase reprints (v16, 2026-07-23).
    // Same-(name,version) groups (base + Enchanted/Iconic/Epic/Promo reprints
    // + custom variants) arrived in DB fetch order (no ORDER BY = arbitrary),
    // and every downstream tie inherited it: rankNames' topK is a stable sort,
    // rankVersions*' per-version id lists push in this order, orderByColour is
    // stable for colour-unranked ids. Net effect: ~half the reprint pairs
    // defaulted to the CHASE card on a text-identical read (v15 field: Scar -
    // Finally King → Enchanted ×4, Merida → Iconic ×5, Hades → Iconic ×3,
    // Show Me More! → Enchanted…). One stable sort here fixes every consumer:
    // within a group the base printing leads; chase/custom reprints win only
    // on positive evidence (colour rank, exact collector number). Groups keep
    // their first-occurrence position; members become adjacent. `r` is the
    // rarity code from text.json v5 (missing on a stale cache → no reorder,
    // which is just the old behavior).
    var CHASE_R = { E: 1, I: 1, X: 1, P: 1 };  // Enchanted / Iconic / Epic / Promo
    // A card whose set is not out yet (`d` = its release date, text.json v6)
    // goes behind every card that exists: a group with no released member sorts
    // after all the others, and inside a group it trails the released printings.
    // Without it a new set's same-named character wins a name-only read
    // ("LEXINGTON" answered as Hyperia City's Fearless Flier a month before the
    // set is in anyone's hand). Demoted, never removed — an early copy still
    // matches on positive evidence (number, version, body text).
    var firstAt = Object.create(null), relAt = Object.create(null), ci, NC = cards.length;
    for (ci = 0; ci < NC; ci++) {
      var cc = cards[ci], gk = (cc.n || "") + "|" + (cc.v || "");
      cc._unrel = !!(cc.d && cc.d > asOf);
      if (firstAt[gk] == null) firstAt[gk] = ci;
      if (!cc._unrel && relAt[gk] == null) relAt[gk] = ci;
      cc._gk = gk; cc._i = ci;
      cc._demote = (CHASE_R[cc.r] ? 2 : 0) + (String(cc.id).lastIndexOf("crd_custom_", 0) === 0 ? 1 : 0) + (cc._unrel ? 4 : 0);
    }
    for (var gkey in firstAt) firstAt[gkey] = relAt[gkey] != null ? relAt[gkey] : NC + firstAt[gkey];
    cards.sort(function (a, b) {
      if (firstAt[a._gk] !== firstAt[b._gk]) return firstAt[a._gk] - firstAt[b._gk];
      if (a._demote !== b._demote) return a._demote - b._demote;
      return a._i - b._i;
    });
    text.cards = cards;
    var N = cards.length, df = Object.create(null);
    text.toks = new Array(N);
    for (var i = 0; i < N; i++) {
      var set = Object.create(null), ts = ttoks(cards[i].b);
      for (var j = 0; j < ts.length; j++) set[ts[j]] = 1;
      text.toks[i] = set;
      for (var t in set) df[t] = (df[t] || 0) + 1;
    }
    var idf = Object.create(null);
    for (var k in df) idf[k] = Math.log(N / (df[k] + 1));
    text.idf = idf; text.loaded = true;
    // everything built lazily FROM text.cards has to come from the new list
    nameDB = null; charCanonSet = null; quotersCache = Object.create(null);
  }

  // Cards the shipped index predates, handed in by the page from its own catalog
  // (a set Lorcast indexed after the last index build, a promo staged since). They
  // join the NAME matcher and the review screen's id lookup, so a new set is
  // scannable the day it lands in the catalog instead of the day someone rebuilds
  // and redeploys the index. They carry no colour vector or dHash: searchCrop never
  // returns one, and refColourCos reads them as unknown, which baseGuard already
  // treats as "cannot separate" — absence of evidence never favours the new card.
  //
  // rows: [{id, n, v, b, s, cn, r, d?, set_id?, rarity?, art_key?}] — the text.json
  // row shape plus the three meta fields. A row whose id the shipped files already
  // hold is dropped (per side: an id can be in text.json without a colour row), so
  // a stale catalog can never shadow the shipped record. Returns how many rows
  // reached either side.
  function addCards(rows) {
    if (!rows || !rows.length) return 0;
    var i, r, metaHas = Object.create(null), textHas = Object.create(null);
    if (state.cards) for (i = 0; i < state.cards.length; i++) metaHas[state.cards[i].id] = 1;
    for (i = 0; i < state.extra.length; i++) metaHas[state.extra[i].id] = 1;
    if (text.cards) for (i = 0; i < text.cards.length; i++) textHas[text.cards[i].id] = 1;
    for (i = 0; i < text.extra.length; i++) textHas[text.extra[i].id] = 1;
    var freshText = [], added = 0;
    for (i = 0; i < rows.length; i++) {
      r = rows[i];
      if (!r || !r.id || !r.n) continue;
      var took = false;
      if (!metaHas[r.id]) {
        metaHas[r.id] = 1; took = true;
        state.extra.push({ id: r.id, name: r.n, version: r.v || null, set_id: r.set_id || null,
          rarity: r.rarity || null, art_key: r.art_key || ("x:" + r.id), extra: true });
      }
      if (!textHas[r.id]) {
        textHas[r.id] = 1; took = true;
        var t = { id: r.id, n: r.n, v: r.v || null, b: r.b || "", s: r.s || null, cn: r.cn != null ? String(r.cn) : "", r: r.r || "" };
        if (r.d) t.d = r.d;
        text.extra.push(t); freshText.push(t);
      }
      if (took) added++;
    }
    if (added) { metaIdx = null; metaVersion++; }
    // text.json already in: fold the new rows in now. Still loading: loadText
    // concatenates text.extra when it lands, so nothing is lost either way.
    if (freshText.length && text.loaded) ingestText(text.cards.concat(freshText));
    return added;
  }
  // Every card the review screen can resolve: the colour index's rows, then the
  // page-supplied ones. `metaVersion` moves whenever the list grows, so a caller
  // that memoises a lookup can tell its copy is stale.
  var metaVersion = 0, metaIdx = null;
  function allMeta() {
    if (!state.cards) return state.extra.slice();
    return state.extra.length ? state.cards.concat(state.extra) : state.cards;
  }
  function metaById(id) {
    if (!metaIdx) {
      metaIdx = Object.create(null);
      var list = allMeta();
      for (var i = 0; i < list.length; i++) if (!metaIdx[list[i].id]) metaIdx[list[i].id] = list[i];
    }
    return metaIdx[id] || null;
  }

  // ocrText = raw OCR string; returns top-k [{id,name,version,score}]
  function textMatch(ocrText, k) {
    if (!text.loaded) return [];
    k = k || 8;
    var qset = Object.create(null), qt = ttoks(ocrText), i;
    for (i = 0; i < qt.length; i++) qset[qt[i]] = 1;
    // collector-number hint: any 1-3 digit group followed by /  (e.g. 175/204)
    var cnHints = (ocrText.match(/\b(\d{1,3})\s*\/\s*\d{2,3}\b/g) || [])
      .map(function (m) { return m.replace(/\s*\/.*$/, ""); });
    var cards = text.cards, toks = text.toks, idf = text.idf, N = cards.length;
    var scores = new Float32Array(N);
    for (i = 0; i < N; i++) {
      var s = 0, set = toks[i];
      for (var w in qset) if (set[w]) s += idf[w];
      if (cnHints.length && cards[i].cn && cnHints.indexOf(String(cards[i].cn)) >= 0) s += 6; // boost
      scores[i] = s;
    }
    var order = topK(scores, Math.max(k, 12));
    return order.slice(0, k).map(function (ri) {
      return { id: cards[ri].id, name: cards[ri].n, version: cards[ri].v, score: scores[ri] };
    });
  }

  // ---- NAME matcher (OCR'd name → card): the PRIMARY identity signal ---------
  // Printed text reads the same in a real photo as in the DB — no digital-art
  // domain gap — so a card's NAME is far more reliable than its colours. Colour
  // is demoted to a printing/variant tie-breaker. Mirrors
  // scripts/scanner/ocr_match_validate.py. Built lazily from text.cards.
  var nameDB = null;
  function nmNorm(s){
    s = (s || "").toLowerCase();
    try { s = s.normalize("NFKD").replace(/[̀-ͯ]/g, ""); } catch(e){}
    return s.replace(/['’`._]/g, "").replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
  }
  function nmCanon(s){ return nmNorm(s).replace(/rn/g, "m").replace(/vv/g, "w"); }
  function nmTok(s){ var a = nmNorm(s).split(" "), o = Object.create(null), i; for(i=0;i<a.length;i++) if(a[i].length>=2) o[a[i]]=1; return o; }
  function nmTri(s){ s = "  " + s.replace(/ /g, "") + "  "; var o = Object.create(null), i; for(i=0;i<=s.length-3;i++) o[s.substr(i,3)]=1; return o; }
  function setSize(o){ var n=0,k; for(k in o) n++; return n; }
  function levDist(a, b){
    if(a===b) return 0; if(!a) return b.length; if(!b) return a.length;
    var prev = [], i, j; for(j=0;j<=b.length;j++) prev[j]=j;
    for(i=0;i<a.length;i++){ var cur=[i+1]; for(j=0;j<b.length;j++){ cur[j+1]=Math.min(prev[j+1]+1, cur[j]+1, prev[j]+(a.charAt(i)===b.charAt(j)?0:1)); } prev=cur; }
    return prev[b.length];
  }
  function levSim(a, b){ if(!a.length || !b.length) return 0; if(Math.abs(a.length-b.length) > a.length*0.6) return 0; var L=Math.max(a.length,b.length); return 1 - levDist(a,b)/L; }
  function diceSet(A, B){ var i=0,k,na=setSize(A),nb=setSize(B); if(!na||!nb) return 0; for(k in A) if(B[k]) i++; return 2*i/(na+nb); }
  function tokOverlap(A, B){ var inter=0,k,na=setSize(A),nb=setSize(B); for(k in A) if(B[k]) inter++; var uni=na+nb-inter||1; return 0.5*(inter/uni) + 0.5*(inter/(Math.min(na,nb)||1)); }
  function dedupeIds(arr){ var seen=Object.create(null), out=[], i; for(i=0;i<arr.length;i++){ if(arr[i] && !seen[arr[i]]){ seen[arr[i]]=1; out.push(arr[i]); } } return out; }
  function rrf(lists, weights, k){
    k = k || 60; var score = Object.create(null), i, j;
    for(i=0;i<lists.length;i++){ var w = weights[i]||1, L=lists[i]||[]; for(j=0;j<L.length;j++){ score[L[j]] = (score[L[j]]||0) + w/(k+j+1); } }
    var ids = Object.keys(score); ids.sort(function(a,b){ return score[b]-score[a]; });
    return ids;
  }

  function buildNameDB(){
    if(nameDB || !text.cards) return;
    var cards = text.cards, N = cards.length, i;
    // cnLoose: collector-number → [ids] (across all sets). cnBySet: "SETCODE|number"
    // → [ids] (near-unique: 1-2 cards, the printings). `s` in text.json v3 is the
    // PRINTED set code ("1".."13", "P1", …) — the same token the OCR worker reads
    // off the card's bottom line, so the two sides key identically. byId: id → meta.
    nameDB = { meta: new Array(N), cnLoose: Object.create(null), cnBySet: Object.create(null), byId: Object.create(null) };
    for(i=0;i<N;i++){
      var c = cards[i], nm = c.n || "", ver = c.v || "", full = (nm + " " + ver).replace(/\s+/g," ").trim();
      var tok = nmTok(nm), tv = nmTok(ver), kk; for(kk in tv) tok[kk]=1;
      var cn = nmCanon(nm), cf = nmCanon(full);
      var cv = nmCanon(ver);
      var m = { id: c.id, name: nm, version: ver, set: c.s, r: c.r, u: !!c._unrel, nName: cn, nFull: cf, nSq: cn.replace(/ /g,""), nFullSq: cf.replace(/ /g,""), nVer: cv, nVerSq: cv.replace(/ /g,""), tok: tok, tri: nmTri(cf) };
      nameDB.meta[i] = m; nameDB.byId[c.id] = m;
      if(c.cn != null){ var num = String(c.cn).replace(/\D/g,""); if(num){
        (nameDB.cnLoose[num] = nameDB.cnLoose[num] || []).push(c.id);
        if(c.s){ var k = String(c.s).toUpperCase() + "|" + num; (nameDB.cnBySet[k] = nameDB.cnBySet[k] || []).push(c.id); }
      }}
    }
  }
  // order a small candidate set by name-OCR agreement, then colour rank (the
  // parallel vote: the number narrowed the field, name + colour pick within it).
  function rankCnCandidates(cands, nameTop, colour){
    var namePos = Object.create(null), colPos = Object.create(null), i;
    for(i=0;i<nameTop.length;i++) if(namePos[nameTop[i].id] == null) namePos[nameTop[i].id] = i;
    for(i=0;i<colour.length;i++) if(colPos[colour[i]] == null) colPos[colour[i]] = i;
    return cands.slice().sort(function(a, b){
      var na = namePos[a]==null?99:namePos[a], nb = namePos[b]==null?99:namePos[b];
      if(na !== nb) return na - nb;
      var ca = colPos[a]==null?9999:colPos[a], cb = colPos[b]==null?9999:colPos[b];
      return ca - cb;
    });
  }
  function textScore(qn, qnSq, qtok, qtri, m){
    // compare both spaced and space-stripped forms — OCR often merges or splits
    // words ("LIKEA BIRDIN THESKY"), which the squashed compare is immune to.
    var L = Math.max(levSim(qn, m.nName), levSim(qn, m.nFull), levSim(qnSq, m.nSq), levSim(qnSq, m.nFullSq));
    return 0.42*L + 0.33*tokOverlap(qtok, m.tok) + 0.25*diceSet(qtri, m.tri);
  }
  // Half-scores for the JOINT name+version pass (v18). textScore takes the max
  // over lines, so a card whose NAME read on one line and whose VERSION subtitle
  // read on another never combines the two — the card is judged on its single
  // best line. That let three distinct field errors through at conf high:
  //   "PETERPAN" + "Created by the Vine"  -> Hera - Created by the Vine
  //   "JUMBO"    + "NinthWonderof theUnrverso" -> Jumbo Pop
  //   "GENE"     + "OftheLomp"            -> Gene - Niceland Resident
  // In all three the true card had BOTH halves present on separate lines while
  // the winner had one half and a shorter string (levSim/tokOverlap both favour
  // short names against a version-only line — "Hera" beats "Peter Pan" on the
  // shared subtitle of a whole set-13 cycle).
  //
  // levSim early-returns 0 once the length difference exceeds 60%, so a half only
  // scores against a line of comparable length — a long rules-text line cannot
  // manufacture a version match. That length gate is what makes this safe.
  // A half only counts when the line and the field are COMPARABLE IN LENGTH — a
  // 40-char rules line is not a garbled read of a 19-char name. levSim's own guard
  // normalises by the QUERY length, which is the wrong way round here: a long line
  // against a short field passes it (|40-19| < 40*0.6) and returns a junk ~0.2.
  // That is unfixable with a score floor, because a real garbled short read scores
  // about the same (Bullseye read as "let sride" = 0.222 vs a rules line matching
  // Jebidiah Farnsworth = 0.175) — the length ratio separates them cleanly where
  // the score cannot. Not applied to levSim globally: textScore's conf thresholds
  // are calibrated against its current behaviour.
  function lenOk(a, b){
    var la = a.length, lb = b.length;
    if(!la || !lb) return false;
    return (la < lb ? la / lb : lb / la) >= HALF_LEN_RATIO;
  }
  function nameHalf(qn, qnSq, m){
    return Math.max(lenOk(qn, m.nName) ? levSim(qn, m.nName) : 0,
                    lenOk(qnSq, m.nSq) ? levSim(qnSq, m.nSq) : 0);
  }
  function verHalf(qn, qnSq, m){
    if(!m.nVer) return 0;
    return Math.max(lenOk(qn, m.nVer) ? levSim(qn, m.nVer) : 0,
                    lenOk(qnSq, m.nVerSq) ? levSim(qnSq, m.nVerSq) : 0);
  }
  var JOINT_NAME_W = 0.55;    // name half carries slightly more than the version half
  var VER_HALF_FLOOR = 0.62;  // a version half below this is noise, not a subtitle read
  // ...and the name half needs a floor too, or a card whose VERSION happens to
  // equal a stray line rides in on that alone: a frame full of rules text
  // containing "Cookie" scored Jebidiah Farnsworth - Cookie over a legitimate
  // "TNKERBEL" read of Tinker Bell - Giant Fairy. Kept permissive because the
  // real work there is done by the length gate in lenOk() — genuine reads of a
  // short name garble hard ("BULLSEYE" -> "let sride" = 0.222) and a floor high
  // enough to block the rules-text case would take them with it.
  var NAME_HALF_FLOOR = 0.20;
  var HALF_LEN_RATIO = 0.6;   // min(len)/max(len) for a half to be considered
  var ATTRIB_PENALTY = 0.55;  // weight for a "—Character" flavour-attribution line
  // A card whose set is not out yet loses this much of its single-line score. The
  // order demotion in loadText only settles EXACT ties, and textScore is biased
  // toward short versions, so a name-only read of a released card could still land
  // on a new set's namesake: "LEXINGTON" scored Fearless Flier 0.769 against the
  // card in hand's 0.751. Measured over the 66 unreleased names with a released
  // sibling (2026-09-26): name-only gaps max out at 0.067 (P.J. Pete), while a
  // genuine read of the new card's version beats every released sibling by at
  // least 0.19 on one line. The two-line joint pass below is NOT penalised — a
  // version subtitle read on its own line is exactly the evidence an early copy
  // should still win on — so that path keeps its full margin (min 0.108).
  var UNRELEASED_PENALTY = 0.10;
  // rank cards by (possibly garbled) OCR name candidates. `lines` = array of OCR
  // text strings (e.g. the tallest text lines from the name band). Scores each
  // card against the best line. Returns {top:[{id,name,version,score}], conf,
  // margin, marginChar}.
  function rankNames(lines, k){
    buildNameDB(); if(!nameDB) return { top: [], conf: "low", score: 0, margin: 0, marginChar: 0 };
    k = k || 5;
    var queries = [], li;
    for(li=0; li<lines.length; li++){
      var qn = nmCanon(lines[li]); if(qn.length < 3) continue;
      // A line that STARTS with a dash is a flavour ATTRIBUTION ("—Huey"), never a
      // card name. It reads as a near-exact match for a short character name while
      // the real title, longer and garbled, scores lower — length-normalised
      // similarity means a 4-char exact beats a 24-char 92% match. Field cost: a
      // Junior Woodchuck Guidebook playset answered "Huey - Savvy Nephew" ×4 at
      // conf high, with "IUNIORWOODCHUCKGUDEBOOK" sitting right there in line 0.
      // Penalised rather than dropped: if the attribution is the ONLY thing that
      // read, the card can still be found — just not confidently.
      queries.push({ qn: qn, qnSq: qn.replace(/ /g,""), qtok: nmTok(lines[li]), qtri: nmTri(qn),
                     w: /^\s*[-—–]\s*\S/.test(lines[li]) ? ATTRIB_PENALTY : 1 });
    }
    if(!queries.length) return { top: [], conf: "low", score: 0, margin: 0, marginChar: 0 };
    var meta = nameDB.meta, best = new Float32Array(meta.length), i, qi;
    for(i=0;i<meta.length;i++){ var s=0; for(qi=0;qi<queries.length;qi++){ var q=queries[qi]; var sc=textScore(q.qn, q.qnSq, q.qtok, q.qtri, meta[i]) * q.w; if(sc>s) s=sc; } best[i]=meta[i].u ? Math.max(0, s - UNRELEASED_PENALTY) : s; }
    // JOINT re-score, TOP-N ONLY. Computing the two halves for all ~3.2k cards
    // cost +61% on identify() (159→255ms in node, so ~0.5→0.8s on a phone) — and
    // a nameMs blowup is what starved the OCR queue in the batch-6 field flow
    // (rowMs p90 260s). The joint pass only ever RESCUES a card the base pass
    // already scored respectably, so N=80 is far more than enough: a card ranked
    // below 80 on text has no name evidence to combine. Safe to reorder within
    // this window only — boosts can never raise a card from outside it into the
    // final top-24, since every final score is >= its own base score.
    var cand = topK(best, Math.min(meta.length, 80));
    var hn = new Float32Array(queries.length), hv = new Float32Array(queries.length);
    for(var ci=0; ci<cand.length; ci++){
      var mi = cand[ci], m2 = meta[mi];
      if(!m2.nVer || m2.nVerSq.length < 5) continue;   // no version, or too short to match on
      for(qi=0;qi<queries.length;qi++){
        var q2 = queries[qi];
        hn[qi] = nameHalf(q2.qn, q2.qnSq, m2) * q2.w;
        hv[qi] = verHalf(q2.qn, q2.qnSq, m2) * q2.w;
      }
      // The two halves MUST come from DIFFERENT lines. That is the entire premise
      // ("the name read on one line, the subtitle on another"), and without it one
      // garbled line double-counts against both fields and invents a score: a lone
      // "DRSULA" scored Ursula - Deal Maker 0.558 over the correct Vanessa's 0.437,
      // and 8 of the 8 replay regressions were this same self-pairing. The version
      // half also has to be a CONVINCING read — a partial ~0.3 overlap with some
      // other card's subtitle is noise, not evidence.
      var bj = 0;
      for(qi=0;qi<queries.length;qi++){
        if(hn[qi] < NAME_HALF_FLOOR) continue;
        for(var qj=0;qj<queries.length;qj++){
          if(qj === qi || hv[qj] < VER_HALF_FLOOR) continue;
          var j = JOINT_NAME_W * hn[qi] + (1 - JOINT_NAME_W) * hv[qj];
          if(j > bj) bj = j;
        }
      }
      // Both halves are <=1 so the joint stays on textScore's [0,1] scale and the
      // calibrated conf thresholds below keep their meaning.
      if(bj > best[mi]) best[mi] = bj;
    }
    // look deep enough past k that a card with many printings (6+ Minnies) still
    // reaches the first DIFFERENT character for the margin computation.
    var order = cand.slice().sort(function(a, b){ return best[b] - best[a]; }).slice(0, Math.max(k, 24));
    var top = order.map(function(ri){ return { id: meta[ri].id, name: meta[ri].name, version: meta[ri].version, score: best[ri] }; });
    var s0 = top[0] ? top[0].score : 0, s1 = top[1] ? top[1].score : 0, margin = s0 - s1;
    // marginChar = gap to the best card of a DIFFERENT character name. The real
    // separator on field reads: a correct read of a distinctive name beats every
    // other character by a wide gap even when its absolute score is mid (garbled
    // OCR), while rules-text bleed matches many characters weakly (tiny gap).
    var n0 = top[0] ? nameDB.byId[top[0].id].nName : "", marginChar = s0;
    for(i=1;i<order.length;i++){
      if(nameDB.meta[order[i]].nName !== n0){ marginChar = s0 - best[order[i]]; break; }
    }
    // conf is CHARACTER-confidence: margin-aware, calibrated on 63 labeled real
    // phone reads (scripts/scanner/conf_calibration.py, 2026-07-10): decisive
    // coverage 6/63 -> 54/63 at 100% precision. Wrong top-1s max out at
    // s0=0.321 / marginChar=0.069 — every branch keeps a buffer above that.
    // (The old absolute-only rule high>=0.80 starved identify(): correct field
    // reads live at 0.37-0.50 and were labeled low -> dead-weight cn reads +
    // no ambient text lock.)
    var conf = (s0 >= 0.72 || (s0 >= 0.42 && marginChar >= 0.10) || (s0 >= 0.36 && marginChar >= 0.15)) ? "high"
             : (s0 >= 0.34 && marginChar >= 0.05) ? "medium" : "low";
    return { top: top.slice(0, k), conf: conf, score: s0, margin: margin, marginChar: marginChar };
  }
  function lookupCN(num){ buildNameDB(); if(!nameDB || num == null) return []; return nameDB.cnLoose[String(num)] || []; }

  // ---- VERSION tiebreak by BODY text (rules/flavor/subtitle) -----------------
  // A confident NAME identifies the CHARACTER, but the version subtitle rarely
  // OCRs (small font, crowded out of the tallest-boxes cut by rules text) — the
  // character's versions then tie on name score and the pick fell to COLOUR
  // (~30%). The fix uses text the reads ALREADY contain: rules + flavor lines
  // are a per-version fingerprint (e.g. "Bodyguard (This character may enter
  // play exerted…" = Rajah - Devoted Protector). Score = trigram containment of
  // the concatenated OCR lines against each version's text.json body, both
  // space-stripped (PP-OCR glues words — "chooseonewithBodyguard").
  // Calibrated on the 2026-07-17 phone batch: 7/7 verified wrong versions fixed
  // (Mickey ×2, Mulan, Rajah, Dale, Basil, Lady), 0 regressions; every
  // weak-signal case abstains. Floor s1>=0.22, margin >=0.12 vs the best
  // DIFFERENT version (same-version reprints share one body → grouped).
  var bodyTriCache = Object.create(null);
  // unpadded trigrams — nmTri's boundary-space padding inflates the query set
  // (the containment DENOMINATOR) and shaved a real decide margin (0.1205)
  // under the 0.12 threshold; the offline calibration used unpadded sets.
  function bodyTriSet(s){ var o = Object.create(null), i; for(i=0;i<=s.length-3;i++) o[s.substr(i,3)]=1; return o; }
  function bodyTri(id, b){
    var t = bodyTriCache[id];
    if(!t){ t = bodyTriSet(nmCanon(b || "").replace(/ /g, "")); bodyTriCache[id] = t; }
    return t;
  }
  var charCanonSet = null;   // canon'd character names (≥5 chars) for scene-mix filtering
  function buildCharCanonSet(){
    if(charCanonSet || !text.loaded) return charCanonSet;
    var s = Object.create(null), i;
    for(i=0;i<text.cards.length;i++){
      var cn = nmCanon(text.cards[i].n || "").replace(/ /g, "");
      if(cn.length >= 5) s[cn] = 1;
    }
    charCanonSet = Object.keys(s);
    return charCanonSet;
  }
  function rankVersionsByBody(charName, lines){
    if(!text.loaded || !lines || !lines.length) return null;
    var nName = nmNorm(charName);
    var cs = text.cards, group = [], i;
    for(i=0;i<cs.length;i++) if(nmNorm(cs[i].n || "") === nName) group.push(cs[i]);
    if(group.length < 2) return null;
    // SCENE-MIX filter (7/18 batch 4, id 225): a frame holding TWO cards mixes
    // both cards' text into the query — the foreign card's trigrams dilute the
    // containment ratio below the decide margin (Rapunzel stayed "Sunshine"
    // because the Mulan lines in frame drowned the GLEAM AND GLOW signal).
    // Drop lines that contain ANOTHER character's name; if that empties the
    // set, keep the originals (a card whose own rules mention another name —
    // "…named Pascal…" — degrades to an abstain, never to a wrong pick).
    var ownCn = nmCanon(charName).replace(/ /g, "");
    var names = buildCharCanonSet() || [];
    var use = [], j;
    for(i=0;i<lines.length;i++){
      var lc = nmCanon(lines[i]).replace(/ /g, ""), foreign = false;
      for(j=0;j<names.length;j++){
        var nm2 = names[j];
        if(nm2 === ownCn || (ownCn && (ownCn.indexOf(nm2) >= 0 || nm2.indexOf(ownCn) >= 0))) continue;
        if(lc.indexOf(nm2) >= 0){ foreign = true; break; }
      }
      if(!foreign) use.push(lines[i]);
    }
    if(!use.length) use = lines;
    var q = nmCanon(use.join(" ")).replace(/ /g, "");
    var cn = nmCanon(charName).replace(/ /g, "");
    if(cn) q = q.replace(cn, "");   // the shared name substring can't separate versions
    var Q = bodyTriSet(q), nQ = setSize(Q);
    if(nQ < 12) return null;        // only the name read → no body signal, abstain
    var byVer = Object.create(null), order = [], k;
    for(i=0;i<group.length;i++){
      var v = group[i].v || "";
      var T = bodyTri(group[i].id, group[i].b), inter = 0;
      for(k in Q) if(T[k]) inter++;
      var sc = inter / nQ;
      if(byVer[v] == null){ byVer[v] = { v: v, score: sc, ids: [group[i].id] }; order.push(byVer[v]); }
      else { byVer[v].ids.push(group[i].id); if(sc > byVer[v].score) byVer[v].score = sc; }
    }
    if(order.length < 2) return null;
    order.sort(function(a, b){ return b.score - a.score; });
    var s1 = order[0].score, s2 = order[1].score;
    if(!(s1 >= 0.22 && (s1 - s2) >= 0.12)) return null;
    return { ids: order[0].ids, version: order[0].v, score: s1, margin: s1 - s2 };
  }

  // ---- VERSION tiebreak by SUBTITLE -----------------------------------------
  // The body tiebreak needs the rules/flavor text; but the version SUBTITLE
  // itself often reads (the ×2.5 band, or a lucky tall read) — "Elegant
  // Spaniel", "Amber Champion", "Charging Ahead". rankNames doesn't lean on it
  // because the tall NAME line matches every version of the character equally
  // (both Lady prints match "LADY"), so a decided character with a tied name
  // falls to colour's shortest-name bias (v11: Lady→Family Dog with "Elegant
  // Spanie" RIGHT THERE, Mickey→Giant Mouse, Mulan→Reflecting). Score each
  // version's subtitle against the best OCR line (squashed lev + trigram Dice);
  // fire only when one subtitle clearly wins (>=0.60, margin >=0.15) so a
  // garbled/absent subtitle abstains rather than guessing.
  function rankVersionsBySubtitle(charName, lines){
    if(!text.loaded || !lines || !lines.length) return null;
    var nName = nmNorm(charName), group = [], i;
    for(i=0;i<text.cards.length;i++) if(nmNorm(text.cards[i].n || "") === nName) group.push(text.cards[i]);
    if(group.length < 2) return null;
    var lineSq = [], lineTri = [], lineSqShort = [], j;
    for(j=0;j<lines.length;j++){
      var lc = nmCanon(lines[j]); var sq = lc.replace(/ /g, "");
      if(sq.length >= 4){ lineSq.push(sq); lineTri.push(nmTri(lc)); }
      else if(sq.length >= 2) lineSqShort.push(sq);   // micro-lines ("v10") for exact digit-subtitle matches
    }
    if(!lineSq.length && !lineSqShort.length) return null;
    var byVer = Object.create(null), order = [];
    for(i=0;i<group.length;i++){
      var v = group[i].v || ""; if(!v) continue;
      var vc = nmCanon(v), vsq = vc.replace(/ /g, ""), best = 0;
      if(vsq.length < 4){
        // "V.8"/"V.10"-class micro-subtitles (canon "v8"/"v10") are too short
        // for fuzzy scoring — and the ≥4-char line filter dropped their reads
        // too, so they could NEVER win a subtitle rank (v15 field: OCR read
        // "V.10" verbatim, the ranker skipped it, name-score noise picked V.8
        // ×3). Digit-bearing micro-subtitles now match by EXACT squashed-line
        // equality only; no exact read → abstain (fuzzy 2-3 char compares
        // would false-fire constantly).
        if(!/\d/.test(vsq)) continue;
        for(j=0;j<lineSqShort.length && !best;j++) if(lineSqShort[j] === vsq) best = 1;
        if(!best) continue;
      } else {
        var vtri = nmTri(vc);
        for(j=0;j<lineSq.length;j++){ var s = 0.65 * levSim(lineSq[j], vsq) + 0.35 * diceSet(lineTri[j], vtri); if(s > best) best = s; }
      }
      if(byVer[v] == null){ byVer[v] = { v: v, score: best, ids: [group[i].id] }; order.push(byVer[v]); }
      else { byVer[v].ids.push(group[i].id); if(best > byVer[v].score) byVer[v].score = best; }
    }
    if(order.length < 2) return null;
    order.sort(function(a, b){ return b.score - a.score; });
    var s1 = order[0].score, s2 = order[1].score;
    if(!(s1 >= 0.60 && (s1 - s2) >= 0.15)) return null;
    return { ids: order[0].ids, version: order[0].v, score: s1, margin: s1 - s2 };
  }
  // combined version tiebreak: subtitle first (direct evidence), then body.
  function rankVersion(charName, lines){
    var vs = null;
    try { vs = rankVersionsBySubtitle(charName, lines); } catch(e){}
    if(vs){ vs.by = "subtitle"; return vs; }
    var vb = null;
    try { vb = rankVersionsByBody(charName, lines); } catch(e){}
    if(vb){ vb.by = "body"; return vb; }
    return null;
  }

  // ---- FLAVOR-ATTRIBUTION HIJACK RESCUE --------------------------------------
  // A card QUOTING character X in its flavor text ("—Monterey Jack") hijacks
  // the name match when the real card's NAME doesn't OCR but its rules/flavor
  // lines DO — X wins the name score while every other line belongs to the
  // quoting card. Detector: trigram containment of the full OCR text against
  // (a) X's own card bodies vs (b) the bodies of cards that MENTION X. Fire
  // only when the quoter DOMINATES — margin rule calibrated on the full
  // 315-row field corpus (2026-07-19): best>=0.35, own<=0.45, margin>=0.30,
  // >=25 query trigrams → fires on exactly the 2 image-verified hijacks
  // (Merlin->Develop Your Brain, Monterey Jack->Dale - Ready for His Shot)
  // and on ZERO verified-correct rows. A real scan OF the quoted character is
  // own-dominant (0.76 on a true Monterey Jack) and never fires. Quoters are
  // found per-character on demand (one pass over text.cards, cached) — a full
  // char->quoters index would cost seconds at load for no benefit.
  var quotersCache = Object.create(null);
  function quotersFor(charName){
    var key = nmNorm(charName);
    var hit = quotersCache[key];
    if(hit) return hit;
    var cn = nmCanon(charName).replace(/ /g, "");
    var out = [];
    if(text.loaded && cn.length >= 5){
      for(var i=0;i<text.cards.length;i++){
        var c = text.cards[i];
        if(nmNorm(c.n || "") === key) continue;
        var bc = nmCanon(c.b || "").replace(/ /g, "");
        if(bc.indexOf(cn) >= 0) out.push(c);
      }
    }
    quotersCache[key] = out;
    return out;
  }
  function rescueByQuote(charName, lines){
    if(!text.loaded || !charName || !lines || !lines.length) return null;
    var quoters = quotersFor(charName);
    if(!quoters.length) return null;
    var q = nmCanon(lines.join(" ")).replace(/ /g, "");
    var Q = bodyTriSet(q), nQ = setSize(Q);
    if(nQ < 25) return null;
    var contain = function(card){
      var T = bodyTri(card.id, card.b), inter = 0, k;
      for(k in Q) if(T[k]) inter++;
      return inter / nQ;
    };
    var key = nmNorm(charName), own = 0, i;
    for(i=0;i<text.cards.length;i++){
      var oc = text.cards[i];
      if(nmNorm(oc.n || "") !== key) continue;
      var so = contain(oc);
      if(so > own) own = so;
    }
    var best = 0, bc = null;
    for(i=0;i<quoters.length;i++){
      var sc = contain(quoters[i]);
      if(sc > best){ best = sc; bc = quoters[i]; }
    }
    if(!(bc && best >= 0.35 && own <= 0.45 && (best - own) >= 0.30)) return null;
    var ids = [], bn = nmNorm(bc.n || ""), bv = bc.v || "";
    for(i=0;i<text.cards.length;i++){
      var c2 = text.cards[i];
      if(nmNorm(c2.n || "") === bn && (c2.v || "") === bv) ids.push(c2.id);
    }
    return { ids: ids.length ? ids : [bc.id], name: bc.n || "", version: bv,
             score: Math.round(best * 1000) / 1000, margin: Math.round((best - own) * 1000) / 1000 };
  }

  // Same-(name,version) reprint HEAD GUARD (v16, reworked v18). Text is IDENTICAL
  // between a base printing and its Enchanted/Iconic/Epic/Promo reprints, so a
  // chase card at the head of the candidate list can only be there via colour rank
  // or list order — never via text evidence. Base printings outnumber chase pulls
  // heavily in real scans, so a chase head must EARN the slot: an exact collector
  // number (branch 1 returns before this) or a colour win over its OWN base sibling.
  //
  // v16 asked the wrong question. It granted the slot on a TOP-5 GLOBAL colour
  // rank, on the theory that "a real Enchanted's full-art is visually distinctive".
  // Measured over all 491 base<->chase pairs in the shipped index, that theory
  // holds for Enchanted (median cosine to its own base 0.31) and Iconic (0.16) —
  // and fails completely for Epic (0.850) and Promo (0.855), which are the SAME
  // artwork re-framed. Random card pairs sit at 0.537 median / 0.822 at p99, so an
  // Epic is closer to its base than 99% of random pairs: whichever wins is decided
  // by noise, and the free pass then rubber-stamps it. 70% of Epic and 55% of Promo
  // pairs are blind this way. Field cost (Aaron's 405-snap v16 batch): 9 of the 13
  // confirmed silent-confident errors were a base card answered as its chase twin.
  //
  // So: measure the pair. If the two reference vectors are near-twins, colour
  // cannot possibly be the evidence and the base wins outright. If they really are
  // separable, colour keeps its say (a genuine Enchanted scan still resolves).
  var CHASE_RARITY = { E: 1, I: 1, X: 1, P: 1 };  // Enchanted / Iconic / Epic / Promo
  var COLOUR_TWIN_COS = 0.80;  // above this, colour cannot separate the pair
  function reprintDemote(m){
    if(!m) return 0;
    return (CHASE_RARITY[m.r] ? 2 : 0) + (String(m.id).lastIndexOf("crd_custom_", 0) === 0 ? 1 : 0) + (m.u ? 4 : 0);
  }
  // cosine between two REFERENCE colour vectors (both unit-norm * a constant
  // scale, so a plain dot product / scale^2 is the cosine). Index-only, no query
  // involved — this is a property of the two printings' art, computed lazily and
  // memoised. Returns null when either id is missing from the colour index.
  var twinCosCache = Object.create(null);
  function refColourCos(idA, idB){
    if(!state.loaded || !state.color) return null;
    var key = idA < idB ? idA + "|" + idB : idB + "|" + idA;
    var hit = twinCosCache[key];
    if(hit !== undefined) return hit;
    if(!state.rowById){
      state.rowById = Object.create(null);
      for(var i=0;i<state.cards.length;i++) state.rowById[state.cards[i].id] = i;
    }
    var ra = state.rowById[idA], rb = state.rowById[idB], out = null;
    if(ra != null && rb != null){
      var dims = state.dims, col = state.color, ba = ra * dims, bb = rb * dims;
      var dot = 0, na = 0, nb = 0, d, va, vb;
      for(d=0;d<dims;d++){ va = col[ba+d]; vb = col[bb+d]; dot += va*vb; na += va*va; nb += vb*vb; }
      out = (na && nb) ? dot / Math.sqrt(na * nb) : null;
    }
    twinCosCache[key] = out;
    return out;
  }
  // Is `chaseId` distinguishable from `baseId` by colour at all?  Unknown (no
  // vectors) counts as NOT separable: absence of evidence must not read as
  // evidence for the rarer card.
  function colourCanSeparate(chaseId, baseId){
    var c = refColourCos(chaseId, baseId);
    return c != null && c < COLOUR_TWIN_COS;
  }
  function baseGuard(ids, colour){
    if(!nameDB || !ids || ids.length < 2) return ids;
    var head = nameDB.byId[ids[0]];
    if(!head || !reprintDemote(head)) return ids;
    // find the head's best base sibling (same name+version, less demoted)
    var j, sibAt = -1;
    for(j=1;j<ids.length;j++){
      var m = nameDB.byId[ids[j]];
      if(m && m.nName === head.nName && (m.version || "") === (head.version || "") && reprintDemote(m) < reprintDemote(head)){ sibAt = j; break; }
    }
    if(sibAt < 0) return ids;   // nothing better to fall back to
    // colour may only keep the chase at the head when it can actually TELL THE
    // TWO APART, and then only on a top-5 rank.
    if(colourCanSeparate(ids[0], ids[sibAt])){
      for(j=0;j<(colour||[]).length && j<5;j++) if(colour[j] === ids[0]) return ids;
    }
    var out = ids.slice(); out.splice(sibAt, 1); out.unshift(ids[sibAt]);
    return out;
  }
  // Are the top two candidates same-(name,version) printings?  Then the pick was
  // NOT made on text — the text is byte-identical between a base printing and its
  // reprint — so it rests on colour or list order, and the row must say so (amber
  // ≈ + the sibling one tap away in the alternates) instead of showing a confident
  // ✓. Unconditional on purpose: the v16 field batch had 185 labelled rows with
  // ZERO Enchanted/Iconic/Epic truths and 9 confirmed base-answered-as-its-chase
  // errors, i.e. the colour-promotion path produced no confirmed right answers and
  // several confident wrong ones. It is kept alive (a real Enchanted scan has no
  // other signal — its text is its base's text) but it no longer gets to look
  // certain. The collector number is the only true discriminator here (base #6 vs
  // Epic #206), and the idle cn finisher upgrades the row once it reads — which it
  // now does more often, the cn det having gotten 2.1x cheaper.
  function reprintUnsure(ids){
    if(!nameDB || !ids || ids.length < 2) return false;
    var a = nameDB.byId[ids[0]], b = nameDB.byId[ids[1]];
    if(!a || !b) return false;
    return a.nName === b.nName && (a.version || "") === (b.version || "");
  }

  // Reorder a candidate id list so the BODY-decided version of the top card's
  // character comes first. The body-text version tiebreak used to run ONLY in
  // the name-high branch; when a slightly mis-OCR'd name ("AJAH"/"RAJAM") fell
  // to fusion/cn, colour picked the version and its shortest-name bias won —
  // Rajah "Ghostly Tiger" over "Devoted Protector", Rapunzel "Sunshine" over
  // "Gifted with Healing" (v11 field: 5 such misses). Safe by construction: it
  // only reorders when the TOP card's OWN character has a body-matching version,
  // so a wrong-character fusion pick (garbled name → "Merlin") abstains and is
  // left untouched — never made worse.
  function bodyVersionReorder(ids, lines){
    if(!ids || !ids.length || !nameDB) return { ids: ids, vb: null };
    var m0 = nameDB.byId[ids[0]];
    if(!m0) return { ids: ids, vb: null };
    var vb = rankVersion(m0.name, lines || []);
    if(!vb || !vb.ids || !vb.ids.length) return { ids: ids, vb: null };
    return { ids: dedupeIds(vb.ids.concat(ids)), vb: vb };
  }

  // IDENTITY — PARALLEL fusion (vote, don't gate). The collector NUMBER is the
  // backbone: set+number → ~1 card (near-unique primary key). Name-OCR + colour
  // are independent voters that order the narrowed field. Falls back to
  // name-primary, then colour, when the number doesn't read.
  // opts = { lines:[ocr strings], cnNum:"116"|null, cnSet:"12"|null, colourRanked:[ids] }.
  //
  // Wrapper: flags `printUnsure` when the answer is an unresolvable same-(name,
  // version) reprint coin flip, so the row shows ≈ instead of a confident ✓.
  // Single point on purpose — every branch returns through here, so a new branch
  // can't silently ship a confident coin flip. Skipped for "cn+name": an exact
  // collector number DID resolve the printing, which is the whole point of it.
  function identify(opts){
    var r = identifyCore(opts);
    if(r && r.source !== "cn+name" && r.top3 && r.top3.length > 1 &&
       reprintUnsure(r.top3)) r.printUnsure = true;
    return r;
  }
  function identifyCore(opts){
    buildNameDB();
    var nm = rankNames(opts.lines || [], 6);
    var colour = opts.colourRanked || [];
    var nameIds = nm.top.map(function(x){ return x.id; });

    // collector-number candidates (a SET-MEMBERSHIP signal — the number narrows
    // 2950 → ~the cards numbered N, but it must NEVER exclude a confident name).
    var numIds = [];
    if(opts.cnNum != null && nameDB){
      var num = String(opts.cnNum).replace(/\D/g, "");
      if(num){
        var setKey = opts.cnSet != null ? String(opts.cnSet).toUpperCase() + "|" + num : null;
        if(setKey && nameDB.cnBySet[setKey]) numIds = nameDB.cnBySet[setKey];
        else numIds = nameDB.cnLoose[num] || [];
      }
    }
    var numSet = Object.create(null), i; for(i=0;i<numIds.length;i++) numSet[numIds[i]] = 1;
    var orderByColour = function(ids){
      var cp = Object.create(null), j; for(j=0;j<colour.length;j++) if(cp[colour[j]]==null) cp[colour[j]]=j;
      return ids.slice().sort(function(a, b){ return (cp[a]==null?1e9:cp[a]) - (cp[b]==null?1e9:cp[b]); });
    };

    // 1. NUMBER + NAME AGREE → lock. The name's best card that is ALSO numbered N
    //    is the strongest, domain-gap-immune identification we can make.
    if(numIds.length){
      for(i=0;i<nameIds.length;i++) if(numSet[nameIds[i]]){
        return { top3: dedupeIds([nameIds[i]].concat(orderByColour(numIds), nameIds, colour)).slice(0, 3), conf: "high", source: "cn+name", nameConf: nm.conf, nameMargin: nm.marginChar, names: nm.top };
      }
    }
    // 2. confident NAME alone → name wins (number absent or misread). But
    //    FIRST check the flavor-attribution hijack: if the body evidence
    //    overwhelmingly belongs to a card that merely QUOTES this character,
    //    the "confident" name is the quote line, not the card — return the
    //    quoter at medium conf (amber ≈, alternates kept) so the UI stays
    //    honest about the override. Never reached when the collector number
    //    corroborated the name (branch 1 returns first).
    if(nm.conf === "high" && nameIds.length){
      var rz = null;
      try { rz = rescueByQuote(nm.top[0].name, opts.lines || []); } catch(e){}
      if(rz && rz.ids.length){
        return { top3: dedupeIds(orderByColour(rz.ids).concat(orderByColour(nameIds), colour)).slice(0, 3),
                 conf: "medium", source: "rescue", verBy: null,
                 rescue: { from: nm.top[0].name, score: rz.score, margin: rz.margin },
                 nameConf: nm.conf, nameMargin: nm.marginChar, names: nm.top };
      }
      var vb = rankVersion(nm.top[0].name, opts.lines || []);
      if(vb && vb.ids.length){
        return { top3: baseGuard(dedupeIds(orderByColour(vb.ids).concat(orderByColour(nameIds), colour)), colour).slice(0, 3),
                 conf: "high", source: "name", verBy: vb.by || "body", verMargin: Math.round(vb.margin * 1000) / 1000,
                 nameConf: nm.conf, nameMargin: nm.marginChar, names: nm.top };
      }
      // colour is a PRINTING tie-breaker, not a character vote: with a
      // high-conf name, only the top character's own printings may be
      // colour-reordered. A visually-similar DIFFERENT card must not outrank
      // the read name (v15 #566: "EHURLEHISTHUNDERROL" ranked He Hurled His
      // Thunderbolt 0.477/high, but colour promoted The Thunderquack — a
      // mid-list 0.25 name candidate with lookalike lightning art).
      var n0m = nameDB.byId[nameIds[0]], sameChar = [], restIds = [], ci;
      for(ci = 0; ci < nameIds.length; ci++){
        var mc = nameDB.byId[nameIds[ci]];
        if(n0m && mc && mc.nName === n0m.nName) sameChar.push(nameIds[ci]); else restIds.push(nameIds[ci]);
      }
      return { top3: baseGuard(dedupeIds(orderByColour(sameChar).concat(restIds, colour)), colour).slice(0, 3), conf: "high", source: "name", nameConf: nm.conf, nameMargin: nm.marginChar, names: nm.top };
    }
    // 3. number read but name weak → the numbered cards, ordered by name then colour (needs a tap)
    if(numIds.length){
      var ranked = rankCnCandidates(numIds, nm.top, colour);
      var frc = bodyVersionReorder(ranked, opts.lines);
      return { top3: baseGuard(dedupeIds(frc.ids.concat(nameIds, colour)), colour).slice(0, 3), conf: numIds.length <= 2 ? "medium" : "low", source: "cn", verBy: frc.vb ? "body" : undefined, verMargin: frc.vb ? Math.round(frc.vb.margin * 1000) / 1000 : undefined, nameConf: nm.conf, nameMargin: nm.marginChar, names: nm.top };
    }
    // 4. fallback: name + colour vote. Same hijack check — the field case
    //    that motivated the rescue (Monterey Jack over Dale) landed HERE
    //    (medium fusion), not in branch 2.
    if(nm.top.length){
      var rz2 = null;
      try { rz2 = rescueByQuote(nm.top[0].name, opts.lines || []); } catch(e){}
      if(rz2 && rz2.ids.length){
        return { top3: dedupeIds(orderByColour(rz2.ids).concat(nameIds, colour)).slice(0, 3),
                 conf: "medium", source: "rescue",
                 rescue: { from: nm.top[0].name, score: rz2.score, margin: rz2.margin },
                 nameConf: nm.conf, nameMargin: nm.marginChar, names: nm.top };
      }
    }
    var fused = rrf([nameIds, colour], [3, 1]);
    var frf = bodyVersionReorder(fused, opts.lines);
    return { top3: baseGuard(dedupeIds(frf.ids), colour).slice(0, 3), conf: nm.conf === "medium" ? "medium" : "low", source: "fusion", verBy: frf.vb ? "body" : undefined, verMargin: frf.vb ? Math.round(frf.vb.margin * 1000) / 1000 : undefined, nameConf: nm.conf, nameMargin: nm.marginChar, names: nm.top };
  }

  // ---- deck-image scan (a poster/screenshot of a decklist -> cards) --------
  // A deck poster is a REGULAR LATTICE of full card faces, and the shipped index
  // is built from those same full faces (build_index.py descriptors the whole
  // Lorcast image, not an art crop) -- so a poster cell is the easiest possible
  // query, not a hard scan. The work is finding the lattice, not the matching.
  //
  // The pitch is recovered by autocorrelating a detail profile, and candidate
  // lattices are scored by ESTIMATED CARD YIELD (soft count of confident cells
  // x cell count). Scoring by mean/median cosine instead is wrong and was the
  // bug that made it prefer a 1-row lattice of 8 real cards over the 3-row one
  // holding all 17 -- empty cells drag a median down, so finding MORE cards
  // looked worse.

  var DECK_CONF = 0.78;      // cosine below this is background, not a card
  var DECK_TARGET = 1200;    // longest side the detail map works at
  var CARD_AR = 488 / 681;   // 0.7166 -- every Lorcana face

  var dcv = document.createElement("canvas");
  var dctx = dcv.getContext("2d", { willReadFrequently: true });

  // Binary "is this pixel busy" map. Card faces are dense; poster background,
  // gutters and padding are flat, which is what makes the lattice visible.
  function detailMap(src, target) {
    var W = src.naturalWidth || src.width, H = src.naturalHeight || src.height;
    var sc = Math.min((target || DECK_TARGET) / Math.max(W, H), 1);
    var w = Math.max(1, Math.round(W * sc)), h = Math.max(1, Math.round(H * sc));
    dcv.width = w; dcv.height = h;
    dctx.imageSmoothingEnabled = true; dctx.imageSmoothingQuality = "high";
    dctx.drawImage(src, 0, 0, W, H, 0, 0, w, h);
    var d = dctx.getImageData(0, 0, w, h).data;
    var g = new Float32Array(w * h), i, x, y;
    for (i = 0; i < w * h; i++) g[i] = 0.299 * d[i*4] + 0.587 * d[i*4+1] + 0.114 * d[i*4+2];
    var e = new Float32Array(w * h);
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++) {
        i = y * w + x;
        e[i] = Math.abs(g[i] - g[y*w + (x ? x-1 : x)]) + Math.abs(g[i] - g[(y ? y-1 : y)*w + x]);
      }
    }
    // 3x3 box blur, then threshold (mirrors scipy uniform_filter(size=3) > 3.0)
    var m = new Float32Array(w * h), a, b, c2, n;
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++) {
        a = 0; n = 0;
        for (b = -1; b <= 1; b++) for (c2 = -1; c2 <= 1; c2++) {
          var yy = y + b, xx = x + c2;
          if (yy < 0 || yy >= h || xx < 0 || xx >= w) continue;
          a += e[yy*w + xx]; n++;
        }
        m[y*w + x] = (a / n) > 3 ? 1 : 0;
      }
    }
    return { m: m, w: w, h: h, sc: sc };
  }

  function colProfile(M) {
    var p = new Float32Array(M.w), x, y;
    for (y = 0; y < M.h; y++) for (x = 0; x < M.w; x++) p[x] += M.m[y*M.w + x];
    for (x = 0; x < M.w; x++) p[x] /= M.h;
    return p;
  }
  function rowProfile(M) {
    var p = new Float32Array(M.h), x, y, s;
    for (y = 0; y < M.h; y++) { s = 0; for (x = 0; x < M.w; x++) s += M.m[y*M.w + x]; p[y] = s / M.w; }
    return p;
  }

  function detrend(p) {
    var n = p.length, k = Math.max(3, Math.round(n * 0.35)), out = new Float32Array(n), i, j, s, c;
    for (i = 0; i < n; i++) {
      s = 0; c = 0;
      for (j = i - (k >> 1); j <= i + (k >> 1); j++) { if (j < 0 || j >= n) continue; s += p[j]; c++; }
      out[i] = p[i] - s / c;
    }
    var mean = 0;
    for (i = 0; i < n; i++) mean += out[i];
    mean /= n;
    for (i = 0; i < n; i++) out[i] -= mean;
    return out;
  }

  // Autocorrelation over a lag window -> {lag: score}
  function acf(p, lo, hi) {
    var x = detrend(p), n = x.length, out = {}, lag, i, s;
    hi = Math.min(hi, n - 4);
    for (lag = lo; lag < Math.max(lo + 1, hi); lag++) {
      s = 0;
      for (i = 0; i + lag < n; i++) s += x[i] * x[i + lag];
      out[lag] = s / (n - lag);
    }
    return out;
  }

  // Candidate periods: local maxima, PLUS integer sub-multiples of the best.
  // Autocorrelation peaks just as hard at 2x and 3x the true pitch, so without
  // the sub-multiples a 7-wide poster reads as 3 columns of double-width cells.
  function periodCands(ac) {
    var lags = Object.keys(ac).map(Number).sort(function (a, b) { return a - b; });
    if (!lags.length) return [];
    var mx = -Infinity, i, l;
    for (i = 0; i < lags.length; i++) mx = Math.max(mx, ac[lags[i]]);
    var loc = [];
    for (i = 0; i < lags.length; i++) {
      l = lags[i];
      if (ac[l] < 0.35 * mx) continue;
      if (ac[l] < Math.max(ac[l-2] != null ? ac[l-2] : -Infinity, ac[l-1] != null ? ac[l-1] : -Infinity,
                           ac[l+1] != null ? ac[l+1] : -Infinity, ac[l+2] != null ? ac[l+2] : -Infinity)) continue;
      loc.push(l);
    }
    loc.sort(function (a, b) { return ac[b] - ac[a]; });
    var best = loc.length ? loc[0] : lags[0], pool = loc.slice(0, 8), d;
    for (d = 2; d <= 6; d++) { var q = Math.floor(best / d); if (q >= lags[0]) pool.push(q); }
    pool.sort(function (a, b) { return a - b; });
    var seen = [], out = [];
    for (i = 0; i < pool.length; i++) {
      var ok = true, j;
      for (j = 0; j < seen.length; j++) if (Math.abs(pool[i] - seen[j]) <= 2) { ok = false; break; }
      if (!ok) continue;
      seen.push(pool[i]); out.push(pool[i]);
    }
    return out;
  }

  // Autocorrelation proposes harmonics of the STRONGEST periodicity, and that is
  // not always the card pitch: one 1023px poster's top peak was 2.58x the true
  // pitch, so no integer sub-multiple could ever land on it and the whole poster
  // read as "no grid". Sweeping pitches directly is the fallback.
  function sweepPitches(rw, maxCols, minCols) {
    var lo = Math.max(8, Math.floor(rw / maxCols)), hi = Math.max(12, Math.floor(rw / minCols));
    var out = [], p = lo, last = -1;
    while (p <= hi) {
      var v = Math.round(p);
      if (v !== last) { out.push(v); last = v; }
      p *= 1.035;                        // finer than one card's alignment tolerance
    }
    return out;
  }

  // Lattice phase: the offset whose grid lines land on profile minima (gutters).
  function gridPhase(p, pitch) {
    var n = p.length, best = Infinity, bo = 0, off, i, s, c;
    for (off = 0; off < pitch; off++) {
      s = 0; c = 0;
      for (i = off; i < n; i += pitch) { s += p[i]; c++; }
      if (c < 2) continue;
      if (s / c < best) { best = s / c; bo = off; }
    }
    return bo;
  }

  function halfSpan(v) {
    var mn = Infinity, mx = -Infinity, i;
    for (i = 0; i < v.length; i++) { mn = Math.min(mn, v[i]); mx = Math.max(mx, v[i]); }
    var t = (mn + mx) / 2, a = -1, b = -1;
    for (i = 0; i < v.length; i++) if (v[i] > t) { if (a < 0) a = i; b = i; }
    return a < 0 ? [0, v.length] : [a, b + 1];
  }

  // Top-1 colour+dHash score for a crop. Own selection loop (no full sort) so a
  // few hundred probe calls stay cheap; descriptors stay the canonical ones.
  function deckTop(src, sx, sy, sw, sh, lambda) {
    lambda = lambda == null ? 0.12 : lambda;
    var qv = colorSig(src, sx, sy, sw, sh), qd = dhash64(src, sx, sy, sw, sh);
    var color = state.color, dims = state.dims, n = state.count;
    var bi = -1, bs = -Infinity, i, d, acc, base = 0;
    var K = 25, ks = new Float32Array(K), ki = new Int32Array(K), kn = 0, worst = Infinity, wpos = 0, j;
    for (i = 0; i < n; i++) {
      acc = 0; base = i * dims;
      for (d = 0; d < dims; d++) acc += qv[d] * color[base + d];
      if (kn < K) {
        ks[kn] = acc; ki[kn] = i; kn++;
        if (kn === K) { worst = Infinity; for (j = 0; j < K; j++) if (ks[j] < worst) { worst = ks[j]; wpos = j; } }
      } else if (acc > worst) {
        ks[wpos] = acc; ki[wpos] = i;
        worst = Infinity; for (j = 0; j < K; j++) if (ks[j] < worst) { worst = ks[j]; wpos = j; }
      }
    }
    var cmax = -Infinity;
    for (j = 0; j < kn; j++) cmax = Math.max(cmax, ks[j]);
    if (!(cmax > 0)) cmax = 1;
    var out = [];
    for (j = 0; j < kn; j++) {
      var ri = ki[j];
      var ham = popcount((state.dhashLo[ri] ^ qd.lo) >>> 0) + popcount((state.dhashHi[ri] ^ qd.hi) >>> 0);
      out.push({ row: ri, cos: ks[j] / state.scale, ham: ham, blended: ks[j] / cmax - lambda * (ham / 64) });
    }
    out.sort(function (a, b) { return b.blended - a.blended; });
    bi = out[0];
    return { row: bi.row, card: state.cards[bi.row], cos: bi.cos, ham: bi.ham,
             margin: bi.cos - (out[1] ? out[1].cos : 0) };
  }

  // A slightly-off crop is the whole error mode: every miss in testing (3 of 83)
  // was misalignment, and a small offset/scale search recovered the right card
  // every time (dHash hamming 11-18 -> 4-6). Only run on cells that need it.
  function refineCell(src, r, lambda) {
    var best = deckTop(src, r.x, r.y, r.w, r.h, lambda), bestR = r;
    var S = [0, -0.03, 0.03, -0.06, 0.06], D = [0, -0.025, 0.025], i, j, k;
    for (i = 0; i < S.length; i++) for (j = 0; j < D.length; j++) for (k = 0; k < D.length; k++) {
      if (!S[i] && !D[j] && !D[k]) continue;
      var w = r.w * (1 + S[i]), h = r.h * (1 + S[i]);
      var x = r.x + r.w * D[j], y = r.y + r.h * D[k];
      if (x < 0 || y < 0 || w < 8 || h < 8) continue;
      var t = deckTop(src, x, y, w, h, lambda);
      if (t.cos > best.cos) { best = t; bestR = { x: x, y: y, w: w, h: h }; }
    }
    best.rect = bestR;
    return best;
  }

  function yieldFrame() {
    return new Promise(function (res) { setTimeout(res, 0); });
  }

  // ---- quantity badges ------------------------------------------------------
  // The chip is located ONCE, from the MEAN of every cell's top-right corner.
  // Card art differs per cell and averages away; the count chip sits in the same
  // place on every card, so it survives. The card's own dark border survives too
  // — which is why hunting for the dark CHIP fails, and why an earlier attempt
  // at this was thrown away. What is distinctive is the DIGIT: a small bright
  // feature on a dark ground, which a grey top-hat on the mean isolates cleanly.
  var QRW = 128, QRH = 78;      // working size of the badge ROI
  // The glyph box must be wide enough that a real aspect never clamps to full
  // width — at 14x22 both a "4" (0.83) and a "1" (0.45) filled it, and width is
  // exactly what tells those two apart.
  var QTW = 20, QTH = 22;
  var qcv = document.createElement("canvas");
  var qctx = qcv.getContext("2d", { willReadFrequently: true });
  var qtpl = null;

  function qtyRoi(src, r) {
    var IW = src.naturalWidth || src.width, IH = src.naturalHeight || src.height;
    return { x: Math.max(0, r.x + 0.40 * r.w), y: Math.max(0, r.y - 0.10 * r.h),
             x1: Math.min(IW, r.x + 1.10 * r.w), y1: Math.min(IH, r.y + 0.34 * r.h) };
  }

  function qtyGray(src, box, w, h) {
    qcv.width = w; qcv.height = h;
    qctx.imageSmoothingEnabled = true; qctx.imageSmoothingQuality = "high";
    qctx.drawImage(src, box.x, box.y, box.x1 - box.x, box.y1 - box.y, 0, 0, w, h);
    var d = qctx.getImageData(0, 0, w, h).data, g = new Float32Array(w * h), i;
    for (i = 0; i < w * h; i++) g[i] = 0.299 * d[i*4] + 0.587 * d[i*4+1] + 0.114 * d[i*4+2];
    return g;
  }

  // separable grey erosion then dilation == grey opening
  function greyOpen(g, w, h, k) {
    var r = k >> 1, tmp = new Float32Array(w * h), out = new Float32Array(w * h), x, y, i, v;
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      v = Infinity;
      for (i = -r; i <= r; i++) { var xx = x + i; if (xx < 0 || xx >= w) continue; v = Math.min(v, g[y*w+xx]); }
      tmp[y*w+x] = v;
    }
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      v = Infinity;
      for (i = -r; i <= r; i++) { var yy = y + i; if (yy < 0 || yy >= h) continue; v = Math.min(v, tmp[yy*w+x]); }
      out[y*w+x] = v;
    }
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      v = -Infinity;
      for (i = -r; i <= r; i++) { var xb = x + i; if (xb < 0 || xb >= w) continue; v = Math.max(v, out[y*w+xb]); }
      tmp[y*w+x] = v;
    }
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      v = -Infinity;
      for (i = -r; i <= r; i++) { var yb = y + i; if (yb < 0 || yb >= h) continue; v = Math.max(v, tmp[yb*w+x]); }
      out[y*w+x] = v;
    }
    return out;
  }

  // 4-connected labelling -> [{id,x0,y0,x1,y1,px,lab}]
  function components(mask, w, h) {
    var lab = new Int32Array(w * h).fill(-1), out = [], stack = [], i, x, y;
    for (i = 0; i < w * h; i++) {
      if (!mask[i] || lab[i] >= 0) continue;
      var id = out.length, bx0 = w, by0 = h, bx1 = -1, by1 = -1, px = 0;
      stack.push(i); lab[i] = id;
      while (stack.length) {
        var p = stack.pop(); px++;
        x = p % w; y = (p - x) / w;
        if (x < bx0) bx0 = x; if (x > bx1) bx1 = x;
        if (y < by0) by0 = y; if (y > by1) by1 = y;
        if (x > 0   && mask[p-1] && lab[p-1] < 0) { lab[p-1] = id; stack.push(p-1); }
        if (x < w-1 && mask[p+1] && lab[p+1] < 0) { lab[p+1] = id; stack.push(p+1); }
        if (y > 0   && mask[p-w] && lab[p-w] < 0) { lab[p-w] = id; stack.push(p-w); }
        if (y < h-1 && mask[p+w] && lab[p+w] < 0) { lab[p+w] = id; stack.push(p+w); }
      }
      out.push({ id: id, x0: bx0, y0: by0, x1: bx1, y1: by1, px: px, lab: lab });
    }
    return out;
  }

  // Scale to the box HEIGHT and centre horizontally, preserving aspect.
  function fitBox(g, w, h) {
    var nw = Math.max(1, Math.min(QTW, Math.round(w * (QTH / h))));
    var out = new Float32Array(QTW * QTH), ox = (QTW - nw) >> 1, x, y;
    for (y = 0; y < QTH; y++) for (x = 0; x < nw; x++)
      out[y*QTW + ox + x] = g[Math.min(h-1, Math.floor(y * h / QTH)) * w + Math.min(w-1, Math.floor(x * w / nw))];
    return out;
  }

  function normVec(g, w, h) {
    var a = fitBox(g, w, h), n = a.length, m = 0, s = 0, i;
    for (i = 0; i < n; i++) m += a[i];
    m /= n;
    for (i = 0; i < n; i++) { a[i] -= m; s += a[i] * a[i]; }
    s = Math.sqrt(s) || 1;
    for (i = 0; i < n; i++) a[i] /= s;
    return a;
  }

  // Digit templates are BAKED, not rendered at runtime. Canvas font rendering
  // depends on what the viewer has installed — on a headless Linux box "Arial",
  // "Verdana" and "Helvetica" all collapse to one fallback face, which silently
  // strips the shape diversity the classifier needs (notably the two different
  // "1" shapes: with and without a foot serif). These are 20x22 1-bit bitmaps of
  // 0-9 and x across five faces, ~3KB, identical on every device.
  var QTPL_B64 = "MAH4AH/gB/8A//AfD4HweB4HgeB8HgfB4HweB8HgfB4HweB8HgfB4HgfB4Dw+A//AH/wA/4AH4AxAfAAPwAH8AH/AB7wAY8AEPAADwAA8AAPAADwAA8AAPAADwAA8AAPAADwAA8AAPgB//gf/4H/+DIB/AB/4A//Af/4Hw+B4HgGB4AAeAAPgAHwAD8AB+AA/AAfgAPgAHwAD4AB8AAf/8P//D//w//8MwH8AH/gD/8B//gfD4HgeAQHgAD4AB8AD+AA/AAP8AAfgAB4AAfAQHw+B8PwfB//gP/4B/8AH8A0AD8AA/AAfwAP8AD/AB/wA98AOfAHnwDx8A4fAeHwPB8DwfB//8f//D//wAHwAB8AAfAAHwAB8DUf/wH/8B//A+AAPgAD4AA+AAPHAD/+A//wP/8D4fgAD4AAeAAHgAB4fA+D4Pg//wH/8A/8AD+ANgD8AD/gB/8A//gPD4HwcB4AAeAAHnwB//A//4P5+D8HweB8HgfB4HweB8DwfA//gH/wA/4AH8A3P/+D//g//4P/+AAPAAHgAB4AA8AAPAAHgAD4AA8AAfAAHgAD4AA+AAPAADwAB8AAfAAHwAB8ADgB/AB/8A//gfj4HweB4HweB4HweA+PAH/gA/4A//AfD4HgfD4Hw+A8PgfB4HwfD4D/+Af/AB/AOQH4AH/gD/8B//AfD4HgeD4Hw+B8PgfB8Hwfn8D//Af/wD58AAfAAHgOB4Hw+B//AP/gB/wAH4B4fAPj4H4+B8Hw+B+PgPnwB/8Af+AD/AAfwAH4AB/AA/wAP+AH/gD58A+PgfD4PwfD4H58A+fAPzAB+AA/4AePAOBwDAOBwDgcAYHAHBgBwYAcGAHBgBwYAcHAHBwBwcAYHAOA4DgOBwB58AP+AB+AMQDgAD4AB+AA7gAc4AEOAADgAA4AAOAADgAA4AAOAADgAA4AAOAADgAA4AAOAADgAA4AP/+D//gyA/gAf8APHgHA8BwHA4BwAAcAAHAABgAA4AAcAAOAAHAAHgADwAB4AA8AAOAAHAADwAA//4P/+DMB+AB/4A+fAOB4HAOBwDgAA4AAOAAHAAPgAPwAD+AADwAAOAADwAAcHAHBwDgeA4D48Af+AB/ANAAcAAPAADwAB8AA/AAcwAGMADjABwwAYMAODAHAwBgMA4DAcB4H//h//4AAwAAMAADAAAwAAMA1H/4B/+AcAAHAABwAAcAAGAABgAAZ8AH/wB8+AcDwAAcAADgAA4AAOAADg4BwPA8B8eAP/AA/ADYB+AA/wAeeAOBwHAYBwAAYAAOAADj4A7/APx4DwHA8BwOAODgDgYA4HAOBwHAOBwDx4Af8AB+ANz//g//4AAcAAHAADgAAwAAcAAGAADgAAwAAcAAGAADgAA4AAcAAHAABwAAYAAOAADgAA4AAOAA4A/AA/8AeHgHAcBgHA4BwGAcBwHAcDgD7wAf4AP/gHA8DgHA4A4OAODgDg4BwPAcB4PAP/gA/gDkD8AB/wA8+AcDgPAcDgHA4BwOAMDgHA4B4HAeBwPgP/4B/MAHDAABwAAcBgOAcDgHzwA/4AD8AeHgB48A8HAOB4HgODwDw4AeeADnAA/gAH4AA8AAfgAH4AD/AB54AcOAPDwHgeBwHg8A8eAHngB4wAfgAf+AP/wH/+D8fg+D8PgfH4Hx+B+fgfn4H5+B+fgfn4H5+B8PgfD4Pw/H4H/+A//AH/gAfgDEH+AP/gD/4A/+APfgAH4AB+AAfgAH4AB+AAfgAH4AB+AAfgAH4AB+AAfgAH4A//8P//D//w//8Mgf4Af/gP/8D//g8P4AA/AAPwAD8AA+AAfgAHwAH4AD+AB+AA/AAfgAPwAH4AD//w//8P//D//wzB/wB//Af/4H/+BgfgAD8AA+AAPgAPwA/4AP+AD/wA/+AAPwAD8AAfAAPw4H8P/+D//g//gD/gDQAfgAP4AH+AB/gA/4Af+AHvgDz4B4+A+PgPD4Hg+DwPg8D8P//7//+///v//4APwAD4AA+AAPgNT//A//wP/8D//A+AAPgAD4AA/+AP/4D//A//4OD+AAfwAD8AA/AAPxgH4eD+H//h//wf/4A/wA2AP4AP/gH/4D/+B/BgfAAPgAD44A//gP/+D//h/n8PwfD8Hw+B8PwfD8Hwfj8H/+A//gH/gAfwDc//8P//D//w//8AA/AAPgAH4AB8AA/AAPgAH4AB8AAfAAPgAD4AB+AAfAAPwAD4AB+AAfAAHwAOAP8AP/wH/+D//g/H4Pg+D4Pg/H4H/8Af+AP/gH/8D8Pg+D8fgfH4Hw+D8Pw/D//gf/4D/8AP8A5A/AA/8Af/gP/8D8fh+D4fA+HwPx+D8fg/D8/w//8H//A//wBz4AA+AAfgYPwH/8B/+Af/AB+AHj8B+fgfj8Pw/H4H5+B+/AP/wB/4Af8AD/AA/gAP8AH/AB/4A/+AP/wH5+D8fg/D8fg/H4H78B/MAHwAH/AD/4A//AfHwHg8B4PA+D4Pg+DwHg8B4PAeDwHg+B4Pg+B4PAeDwHx8A//AP/gB/wAHwAxAA4AAeAAPgAH4Af+AH/gB/4AA+AAPgAD4AA+AAPgAD4AA+AAPgAD4AA+AAPgAD4AA+AAPgAD4DIB+AB/wA/+Af/wHx8B4PgeD4HAeAAPgADwAB8AA+AAfAAfgAPgAHwAD4AB8AAf/4H/+D//g//4MwPwAP/AD/4B//AeHwPg8BwPAADwAB4AD8AA/AAP4AAfAAD4AA+DwHg+D4Hx8B//AP/gB/wAP4A0AD8AB/AAfwAP8AD/AB3wA98AOfAHHwDx8A4fAcHwHB8D//w//8P//D//w//8AB8AAfAAHwAB8DUH/wD/8A//AP/wDgAA4AAecAH/wB/+Af/wHz8AAPgAD4AAeAAHgAD4Pg+D4fAf/wH/4A/8AD8ANgH4AH/gB/4A//AfDwHgAB4AAecAP/wD/+A//wPw+D4Pg+B4PAeB4HgeD4Hx8A//AP/gB/wAH4A3P//D//w//8P/+AAPgADwAB4AAeAAPAAHgAB4AA8AAPAAHwAB4AAeAAPgADwAA8AAPAADwAB8ADgB8AB/wA/+Af/wHx8B4PAcBwHg8A8eAH/AD/4B8fA+D4PAeDwHg8B4Pg+D8fgf/wD/4Af8AD+AOQHwAH/AD/4B/+AfHwPg8DwPA8D4PA+D4Pg+H4H/+B//gP/4B+8AAPAADwHh8B/+Af/AD/gAPwB4/gfn4Px/D8Px+B+fgfvwD/4A/+AH/AA/wAP4AD+AA/wAf8AP/gD/8B+/AfH4Px+H4Px+D+/AfjAB8AA/wAf+APDgDgcAwHAcBwHAMBwDAcA4HAOBwDgcA4HAMBwDAcBwDAcA4HAPDgB/4AP8AB8AMQAYAAGAADgAB4AD+AB/gAA4AAGAABgAAYAAGAABgAAYAAGAABgAAYAAGAABgAAYAAGAABgAAYAyAfgAf+AP/wDweB4DgcA8HAHAABwAA4AAOAAPAAHgAHwAHwADwABwAA4AAcAAHAAB//g//8P//DMD8AB/wA/+AeDgHAcBwHAYBwAAcAAeAA/AAPwAD+AABwAAcAADA4AwOAMBwHAeDwD/4Af8AD8ANAAOAAHgAB4AA+AAfgAP4ADOABzgA44AcOAGDgDg4BwOA4DgP//D//w//8AA4AAOAADgAA4AAOA1B/8A//AP/gDgAA4AAMAADAAA34Af/AH/4BwPAABwAAOAADgAA4AAOBADAcBwHg8A/+AH/AA/ADYA+AA/wAf+AHDwDgcAwCAcAAHAAB38Af/gH58B4HAcAwHAOBwDgcA4HAOA4HAPDwB/4AP8AB+ANz//g//4P/+AADAABgAA4AAMAAGAADgAAwAAcAAGAADgAAwAAcAAHAADgAA4AAOAADAABwAAcAA4AfAAf8AP/gDg8BwHAcBwHAcA4OAH/gB/wAf+AODwHAcBgDg4A4OAOBgDgcBwHg8A/+AH/AAfADkB8AB/wA/+AeDgHAcBgHAYAwOAMBgDgcB4HA+A8fgP/4A/MAADAABwCAcBwOAeHgD/wAf4AD8AeHgB48A8HgPB4HgPDwBw4AeeAD/AAfgAH4AA8AAPgAH4AD/AA7wAeeAPDwDg8B4Hg8A8eAPngB4=";

  function glyphTemplates() {
    if (qtpl) return qtpl;
    var raw = atob(QTPL_B64), out = [], n = QTW * QTH, i;
    for (i = 0; i + 56 <= raw.length; i += 56) {
      var v = new Float32Array(n), m = 0, k;
      for (k = 0; k < n; k++) {
        v[k] = (raw.charCodeAt(i + 1 + (k >> 3)) >> (7 - (k & 7))) & 1;
        m += v[k];
      }
      m /= n;
      var s = 0;
      for (k = 0; k < n; k++) { v[k] -= m; s += v[k] * v[k]; }
      s = Math.sqrt(s) || 1;
      for (k = 0; k < n; k++) v[k] /= s;
      out.push({ ch: raw[i], v: v });
    }
    qtpl = out;
    return out;
  }

  // Where the digit sits, as ROI-relative fractions. Computed once per poster.
  function qtyLocate(src, cells) {
    if (!cells.length) return null;
    var mean = new Float32Array(QRW * QRH), i, j;
    for (i = 0; i < cells.length; i++) {
      var g = qtyGray(src, qtyRoi(src, cells[i].rect), QRW, QRH);
      for (j = 0; j < mean.length; j++) mean[j] += g[j];
    }
    for (j = 0; j < mean.length; j++) mean[j] /= cells.length;
    var op = greyOpen(mean, QRW, QRH, 11), mx = 0;
    var th = new Float32Array(QRW * QRH);
    for (j = 0; j < th.length; j++) { th[j] = mean[j] - op[j]; if (th[j] > mx) mx = th[j]; }
    if (mx < 25) return null;
    var mask = new Uint8Array(QRW * QRH);
    for (j = 0; j < mask.length; j++) mask[j] = th[j] > mx * 0.45 ? 1 : 0;
    var blobs = components(mask, QRW, QRH).filter(function (c) {
      var w = c.x1-c.x0+1, h = c.y1-c.y0+1;
      if (w < 3 || h < 5 || w > 0.55*QRW || h > 0.75*QRH) return false;
      return !(c.x0 <= 1 || c.x1 >= QRW-2 || c.y0 <= 1 || c.y1 >= QRH-2);
    });
    if (!blobs.length) return null;
    blobs.sort(function (a, b) { return (b.x1-b.x0)*(b.y1-b.y0) - (a.x1-a.x0)*(a.y1-a.y0); });
    var a0 = blobs[0], x0 = a0.x0, y0 = a0.y0, x1 = a0.x1, y1 = a0.y1, aw = a0.x1-a0.x0+1;
    for (i = 1; i < blobs.length; i++) {
      var b = blobs[i];
      var ov = Math.min(a0.y1, b.y1) - Math.max(a0.y0, b.y0);
      if (ov <= 0.5 * Math.min(a0.y1-a0.y0, b.y1-b.y0)) continue;      // not the same text line
      var gap = b.x0 > a0.x1 ? b.x0 - a0.x1 : a0.x0 - b.x1;
      if (gap > 1.2 * aw) continue;                                     // too far to be one badge
      x0 = Math.min(x0, b.x0); y0 = Math.min(y0, b.y0);
      x1 = Math.max(x1, b.x1); y1 = Math.max(y1, b.y1);
    }
    var px = 0.20 * (x1-x0+1), py = 0.20 * (y1-y0+1);
    return { x0: Math.max(0, x0-px)/QRW, y0: Math.max(0, y0-py)/QRH,
             x1: Math.min(QRW, x1+1+px)/QRW, y1: Math.min(QRH, y1+1+py)/QRH };
  }

  // Two glyphs whose strokes touch arrive as ONE wide blob — "2x" merges at low
  // resolution and then fails the aspect test, taking the whole cell with it.
  // Cut it at the emptiest column near the middle and re-tighten each half.
  function splitWide(c, gw) {
    var w = c.x1-c.x0+1, h = c.y1-c.y0+1, col = new Int32Array(w), x, y;
    for (y = 0; y < h; y++) for (x = 0; x < w; x++)
      if (c.lab[(c.y0+y)*gw + (c.x0+x)] === c.id) col[x]++;
    var lo = Math.floor(w*0.35), hi = Math.ceil(w*0.65), cut = lo, bestv = Infinity;
    for (x = lo; x <= hi && x < w; x++) if (col[x] < bestv) { bestv = col[x]; cut = x; }
    function tighten(x0, x1) {
      var ny0 = -1, ny1 = -1, nx0 = -1, nx1 = -1;
      for (y = 0; y < h; y++) for (x = x0; x <= x1; x++)
        if (c.lab[(c.y0+y)*gw + (c.x0+x)] === c.id) {
          if (ny0 < 0) ny0 = y;
          ny1 = y;
          if (nx0 < 0 || x < nx0) nx0 = x;
          if (x > nx1) nx1 = x;
        }
      if (ny0 < 0) return null;
      return { id: c.id, lab: c.lab, x0: c.x0+nx0, x1: c.x0+nx1, y0: c.y0+ny0, y1: c.y0+ny1 };
    }
    var a = tighten(0, cut), b = tighten(cut+1, w-1);
    return (a && b) ? [a, b] : null;
  }

  function qtyRead(src, rect, zone) {
    if (!zone) return null;
    var roi = qtyRoi(src, rect), w = roi.x1 - roi.x, h = roi.y1 - roi.y;
    var box = { x: roi.x + zone.x0*w, y: roi.y + zone.y0*h,
                x1: roi.x + zone.x1*w, y1: roi.y + zone.y1*h };
    if (box.x1 - box.x < 3 || box.y1 - box.y < 4) return null;
    var UP = 5, gw = Math.max(8, Math.round((box.x1-box.x)*UP)), gh = Math.max(8, Math.round((box.y1-box.y)*UP));
    var g = qtyGray(src, box, gw, gh), i, mean = 0, mx = -Infinity;
    for (i = 0; i < g.length; i++) { mean += g[i]; if (g[i] > mx) mx = g[i]; }
    mean /= g.length;
    var thr = mean + 0.25 * (mx - mean), ink = new Uint8Array(g.length);
    for (i = 0; i < g.length; i++) ink[i] = g[i] > thr ? 1 : 0;
    var raw = components(ink, gw, gh).filter(function (c) {
      return (c.y1-c.y0+1) >= 0.40*gh && (c.x1-c.x0+1) >= 0.03*gw;
    });
    var comps = [];
    raw.forEach(function (c) {
      var cw = c.x1-c.x0+1, ch = c.y1-c.y0+1;
      if (cw/ch <= 1.20) { comps.push(c); return; }
      if (cw/ch > 2.6) return;                       // too wide to be two glyphs
      var pair = splitWide(c, gw);
      if (pair) pair.forEach(function (q) {
        if ((q.x1-q.x0+1)/(q.y1-q.y0+1) <= 1.20) comps.push(q);
      });
    });
    if (!comps.length || comps.length > 6) return null;
    // The digits are the TALLEST things in the zone; card art bleeding into the
    // crop shows up shorter. Filter on height BEFORE counting — bailing on a raw
    // component count instead threw away a good "2" because the art behind the
    // chip contributed a fourth blob.
    var hmax = 0;
    comps.forEach(function (c) { hmax = Math.max(hmax, c.y1-c.y0+1); });
    comps = comps.filter(function (c) { return (c.y1-c.y0+1) >= 0.72 * hmax; });
    if (!comps.length || comps.length > 2) return null;
    comps.sort(function (a, b) { return a.x0 - b.x0; });
    var tpl = glyphTemplates(), digits = "", scores = [];
    for (i = 0; i < comps.length; i++) {
      var c = comps[i], cw = c.x1-c.x0+1, ch = c.y1-c.y0+1;
      var box2 = new Float32Array(cw*ch), x, y;
      for (y = 0; y < ch; y++) for (x = 0; x < cw; x++)
        box2[y*cw+x] = c.lab[(c.y0+y)*gw + (c.x0+x)] === c.id ? 255 : 0;
      var q = normVec(box2, cw, ch), bg = null, bs = -9;
      for (var t = 0; t < tpl.length; t++) {
        var dot = 0, v = tpl[t].v;
        for (var k = 0; k < q.length; k++) dot += q[k] * v[k];
        if (dot > bs) { bs = dot; bg = tpl[t].ch; }
      }
      if (bg == null || bg === "x") continue;
      digits += bg; scores.push(bs);
    }
    if (!digits.length || digits.length > 2) return null;
    var n = parseInt(digits, 10);
    if (!(n >= 1 && n <= 99)) return null;
    return n;
  }

  // Main entry. Returns {cells:[{rect,card,cos,ham,margin,qty}], cols, rows, score}
  // or null when nothing card-shaped tiles the image.
  function scanDeckImage(src, opts) {
    opts = opts || {};
    var onProgress = opts.onProgress || function () {};
    // opts.trace collects every candidate lattice and why it was rejected. The
    // failure mode here is "found a grid, but the wrong one", which is invisible
    // from the result alone — this is how you tell a bad pitch from a bad gate.
    var trace = opts.trace || null;
    if (!state.loaded) throw new Error("CardScanner not loaded");
    var maxCols = opts.maxCols || 16, minCols = opts.minCols || 2;
    var best = null, tried = 0;
    var M, inv, C, R;
    function setTarget(t) {
      M = detailMap(src, t);
      inv = 1 / M.sc; C = colProfile(M); R = rowProfile(M);
    }
    function runPitches(list) {
      return list.reduce(function (pr, pw) {
        return pr.then(function () {
        var lo = Math.floor(pw * 1.10), hi = Math.floor(pw * 2.10);
        var phs = (M.h > lo + 6) ? periodCands(acf(R, lo, hi)) : [];
        phs = phs.concat([Math.round(pw / CARD_AR), Math.round(pw / CARD_AR * 1.06)]);
        phs = phs.filter(function (v, i2) { return phs.indexOf(v) === i2 && v >= 12 && v <= M.h; });
        phs.forEach(function (ph) {
          var ox = gridPhase(C, pw) % pw, oy = gridPhase(R, ph) % ph;
          var xs = [], ys = [], v;
          for (v = ox; v <= M.w - pw; v += pw) xs.push(v);
          for (v = oy; v <= M.h - ph; v += ph) ys.push(v);
          if (!xs.length || !ys.length) return;
          // mean cell: where does the card sit inside the pitch box?
          var acc = new Float32Array(pw * ph), a, b, iy, ix;
          for (a = 0; a < ys.length; a++) for (b = 0; b < xs.length; b++)
            for (iy = 0; iy < ph; iy++) for (ix = 0; ix < pw; ix++)
              acc[iy*pw + ix] += M.m[(ys[a]+iy)*M.w + (xs[b]+ix)];
          var cx = new Float32Array(pw), cy = new Float32Array(ph);
          for (iy = 0; iy < ph; iy++) for (ix = 0; ix < pw; ix++) { cx[ix] += acc[iy*pw+ix]; cy[iy] += acc[iy*pw+ix]; }
          var sx2 = halfSpan(cx), sy2 = halfSpan(cy);
          var cw = sx2[1] - sx2[0], chh = sy2[1] - sy2[0];
          if (cw < 8 || chh < 10) {
            if (trace) trace.push({ pw: pw, ph: ph, why: "cell too small", cw: cw, ch: chh });
            return;
          }
          var ar = cw / chh;
          if (ar < 0.60 || ar > 0.86) {
            if (trace) trace.push({ pw: pw, ph: ph, cols: xs.length, rows: ys.length, ar: +ar.toFixed(3), why: "aspect" });
            return;
          }
          var rects = [];
          for (a = 0; a < ys.length; a++) for (b = 0; b < xs.length; b++)
            rects.push({ x: (xs[b] + sx2[0]) * inv, y: (ys[a] + sy2[0]) * inv, w: cw * inv, h: chh * inv });
          var step = Math.max(1, Math.floor(rects.length / 10)), samp = [], i2;
          for (i2 = 0; i2 < rects.length && samp.length < 10; i2 += step) samp.push(rects[i2]);
          var soft = 0, hits = 0, hitSum = 0;
          samp.forEach(function (r2) {
            var t = deckTop(src, r2.x, r2.y, r2.w, r2.h);
            soft += Math.max(0, t.cos - 0.75);
            if (t.cos > DECK_CONF) { hits++; hitSum += t.cos; }
          });
          tried++;
          onProgress({ phase: "detect", tried: tried });
          if (trace) trace.push({ pw: pw, ph: ph, cols: xs.length, rows: ys.length, ar: +ar.toFixed(3),
                                  frac: +(hits / samp.length).toFixed(2), n: rects.length,
                                  score: +((soft / samp.length) * rects.length).toFixed(2),
                                  why: hits / samp.length < 0.5 ? "low yield" : "kept" });
          // The probe is deliberately UNREFINED (refining every candidate would
          // cost ~10x), so on small cards a correct lattice can sit just under
          // the confidence line on half its cells and still be the right answer
          // — teacup's real 8x3 grid probed at 0.4 and was thrown away by a 0.5
          // gate while scoring 3x better than everything else. Keep the gate
          // loose and let the yield score arbitrate; the per-cell pass below
          // refines and then drops whatever is still not a card.
          if (hits < 2 || hits / samp.length < 0.3) return;
          var score = (soft / samp.length) * rects.length;
          var hit = hits ? hitSum / hits : 0;
          if (!best || score > best.score || (score === best.score && hit > best.hit))
            best = { score: score, hit: hit, rects: rects, cols: xs.length, rows: ys.length };
        });
          return yieldFrame();
        });
      }, Promise.resolve());
    }
    setTarget(opts.target || DECK_TARGET);
    var pws = periodCands(acf(C, Math.max(8, Math.floor(M.w / maxCols)),
                              Math.max(12, Math.floor(M.w / minCols))));
    return runPitches(pws).then(function () {
      return best ? null : runPitches(sweepPitches(M.w, maxCols, minCols));
    }).then(function () {
      if (!best) return null;
      var cells = [];
      return best.rects.reduce(function (p, r) {
        return p.then(function () {
          var t = deckTop(src, r.x, r.y, r.w, r.h);
          if (t.cos < 0.96) {
            var rf = refineCell(src, r);
            if (rf.cos > t.cos) { t = rf; r = rf.rect; }
          }
          if (t.cos > DECK_CONF) { t.rect = r; cells.push(t); }
          onProgress({ phase: "match", done: cells.length, total: best.rects.length });
          return cells.length % 6 === 0 ? yieldFrame() : null;
        });
      }, Promise.resolve()).then(function () {
        var zone = null;
        try { zone = qtyLocate(src, cells); } catch (e) { zone = null; }
        cells.forEach(function (c) {
          try { c.qty = qtyRead(src, c.rect, zone); } catch (e) { c.qty = null; }
        });
        return { cells: cells, cols: best.cols, rows: best.rows, score: best.score, hit: best.hit };
      });
    });
  }

  window.CardScanner = {
    load: load,
    searchCrop: searchCrop,
    colorSig: colorSig,
    dhash64: dhash64,
    rankNames: rankNames,
    rankVersionsByBody: rankVersionsByBody,
    rankVersionsBySubtitle: rankVersionsBySubtitle,
    rescueByQuote: rescueByQuote,
    lookupCN: lookupCN,
    identify: identify,
    scanDeckImage: scanDeckImage,
    qtyLocate: qtyLocate,
    qtyRead: qtyRead,
    deckTop: deckTop,
    loadText: loadText,
    textMatch: textMatch,
    addCards: addCards,
    allMeta: allMeta,
    metaById: metaById,
    get metaVersion() { return metaVersion; },
    get state() { return state; },
    get textState() { return text; },
  };
})();
