/*
 * Packs.Ink card scanner — PP-OCRv3 text reader (Web Worker).
 *
 * Replaces Tesseract.js. Runs PaddleOCR PP-OCRv3 (det + rec) entirely on-device
 * via onnxruntime-web, WASM single-thread + SIMD (NO WebGPU — WebGPU crashes iOS
 * Safari). Reading the card's printed NAME is the primary, domain-gap-immune
 * identity signal; the collector NUMBER is the version backbone.
 *
 * Pipeline (mirrors rapidocr_onnxruntime, validated in scripts/scanner/
 * ppocr_web_sim.py at 17/17 character + 58% number on real close photos):
 *   NAME   : det the upper 0.74 of the rectified card -> connected-component
 *            boxes (the card is rectified so text is axis-aligned -> no contours)
 *            -> the 3 tallest boxes that contain a letter -> rec each.
 *   NUMBER : crop the bottom-left ROI, upscale 5x, det -> rec L-to-R -> "147/204".
 *
 * Protocol (promise-by-id, mirrors scanner-worker.js):
 *   main -> {type:"ocr", id, buffer:<rectified RGBA ArrayBuffer>, w, h}
 *   worker -> {type:"result", id, lines:[name candidates, tallest first],
 *              cnNum:"147"|null, cnSet:"12"|null}
 *   worker -> {type:"ready"} once models are loaded; {type:"failed"} on load error.
 *
 * The OCR runs in its OWN worker (not the opencv detect/rectify worker) so a slow
 * ~1s number read never stalls the live ambient hover loop.
 */
"use strict";

// onnxruntime-web is VENDORED same-origin (vendor/ort/, v1.20.1) — the 2026-06-27
// audit moved every boot lib off CDNs after the unpkg outage blank-page crash;
// the OCR engine was the one CDN dependency left. A jsdelivr blip would have
// silently degraded the scanner to colour-only (~30% top-1) with no error
// surfaced. Same-origin also means the SW runtime cache + _headers apply.
// MUST be root-absolute ("/vendor/…"): ort loads its wasm glue via dynamic
// import(), and a bare "vendor/…" prefix is treated as an unresolvable module
// specifier (verified: "Failed to resolve module specifier"), not a relative path.
var ORT_BASE = "/vendor/ort/";

// PP-OCRv3 det preprocessing (rapidocr config.yaml, verbatim)
var DET_MEAN = [0.485, 0.456, 0.406];
var DET_STD = [0.229, 0.224, 0.225];
var DET_SIDE = 736; // limit_side_len, limit_type='min'
// Hard ceiling on det input pixels. limit_type='min' only ever UPSCALES (ratio
// is 1 whenever the short side already clears DET_SIDE), so a 1200x1680 rectify
// fed the name region at 1184x1248 and readNumber's 5-6x upscaled strips reached
// 3968x1248 = 4.95Mpx -> a 59MB Float32 tensor, copied into a WASM heap that can
// only GROW. That ratcheted the process floor every read until iOS WebKit killed
// the tab (field: an iPhone tester lost the page every ~6 snaps while an Android
// tester on the same build went 396 snaps clean). The clamp is sized to leave the
// name read and cn ROI-1 EXACTLY as they were (1.49 / 2.32Mpx, both under the
// cap), the subtitle band at 0.89x — the band's ×2.5 upscale is load-bearing
// (bench_band_scale_eval.py: natural scale, ~0.4x, loses 4/20 version corrects),
// so it must not be cut hard — and only the pathological cn ROI-2 clamped, 0.69x,
// where 72px digits were oversampled and 50px is PP-OCR's sweet spot.
var DET_MAX_PX = 2.4e6;
// The NAME read dets the upper 0.74 at max-side 544 (2026-09-26 audit, 150 field
// crops scored through the real identify()): 0.28 Mpx instead of ~1.0, 162ms vs
// 343ms on a desktop, and MORE accurate — char accuracy 92.7% vs 89.3%, and 93%
// of reads land "high" at 99.3% precision vs 86% at 98.4%. 'min' 736 only ever
// upscaled, handing the detector soft, oversized glyphs. The subtitle band and
// the cn ROIs keep DET_SIDE: their upscales are what make small text legible.
var NAME_DET_SIDE = 544;
var DET_THRESH = 0.3; // DBPostProcess.thresh
var DET_BOX_THRESH = 0.5; // DBPostProcess.box_thresh

var det = null, rec = null, DICT = null, ready = false;

self.onmessage = function (e) {
  var d = e.data;
  if (d.type === "ocr") { handleOcr(d); }
  else if (d.type === "rec") { handleRec(d); }
  else if (d.type === "slab") { handleSlab(d); }
};

function fail(err) {
  try { self.postMessage({ type: "failed", error: String(err && err.message || err) }); } catch (_e) {}
}

(function init() {
  try {
    importScripts(ORT_BASE + "ort.wasm.min.js");
  } catch (e) { fail(e); return; }
  var ort = self.ort;
  // WASM only, single-thread (no SharedArrayBuffer / COOP-COEP needed), SIMD on.
  ort.env.wasm.wasmPaths = ORT_BASE;
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.simd = true;
  ort.env.logLevel = "error";

  var opt = { executionProviders: ["wasm"], graphOptimizationLevel: "all" };
  Promise.all([
    fetch("scanner/ch_PP-OCRv3_det_infer.onnx").then(function (r) { return r.arrayBuffer(); }),
    fetch("scanner/ch_PP-OCRv3_rec_infer.onnx").then(function (r) { return r.arrayBuffer(); }),
    fetch("scanner/ppocr_keys_v1.txt").then(function (r) { return r.text(); }),
  ]).then(function (res) {
    var keys = res[2].replace(/\r/g, "").split("\n");
    while (keys.length && keys[keys.length - 1] === "") keys.pop();
    DICT = ["blank"].concat(keys, [" "]); // index 0 = CTC blank, last = space
    return Promise.all([
      ort.InferenceSession.create(res[0], opt),
      ort.InferenceSession.create(res[1], opt),
    ]);
  }).then(function (s) {
    det = s[0]; rec = s[1]; ready = true;
    self.postMessage({ type: "ready" });
  }).catch(fail);
})();

// ---- canvas helpers (OffscreenCanvas; iOS Safari 16.4+) --------------------
function scratch(w, h) {
  var c = new OffscreenCanvas(Math.max(1, w | 0), Math.max(1, h | 0));
  var ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
  return { c: c, ctx: ctx };
}
// Drop a scratch canvas's backing store NOW instead of waiting for GC. WebKit
// keeps the pixels alive as long as the canvas object is reachable, and GC does
// not run under allocation pressure from drawImage/getImageData — which is the
// exact window these run in.
function release(s) {
  try { if (s && s.c) { s.c.width = 1; s.c.height = 1; } } catch (_e) {}
}
var CC = Object.create(null);
function ccScratch(key, n) {
  var b = CC[key];
  if (!b || b.length < n) { b = new Uint8Array(n); CC[key] = b; }
  return b;
}
function ccStack(n) {
  var b = CC.stack;
  if (!b || b.length < n) { b = new Int32Array(n); CC.stack = b; }
  return b;
}

// det preprocessing: crop (sx,sy,sw,sh) of `srcCanvas`, resize to a /32 multiple
// (limit_side_len), normalize (x/255-mean)/std -> NCHW Float32. Returns the tensor
// input dims + the resize ratios (to map det-space boxes back to source space).
function preprocDet(srcCanvas, sx, sy, sw, sh, limitType, side) {
  var ratio;
  if (limitType === "max") ratio = Math.max(sw, sh) > side ? side / Math.max(sw, sh) : 1;
  else ratio = Math.min(sw, sh) < side ? side / Math.min(sw, sh) : 1;
  if (sw * sh * ratio * ratio > DET_MAX_PX) ratio = Math.sqrt(DET_MAX_PX / (sw * sh));
  var rw = Math.max(32, Math.round(sw * ratio / 32) * 32);
  var rh = Math.max(32, Math.round(sh * ratio / 32) * 32);
  var s = scratch(rw, rh);
  s.ctx.drawImage(srcCanvas, sx, sy, sw, sh, 0, 0, rw, rh);
  var data = s.ctx.getImageData(0, 0, rw, rh).data;
  release(s);
  var n = rw * rh, f = new Float32Array(3 * n), p;
  for (var i = 0; i < n; i++) {
    p = i * 4;
    f[i] = (data[p] / 255 - DET_MEAN[0]) / DET_STD[0];
    f[n + i] = (data[p + 1] / 255 - DET_MEAN[1]) / DET_STD[1];
    f[2 * n + i] = (data[p + 2] / 255 - DET_MEAN[2]) / DET_STD[2];
  }
  return { data: f, rw: rw, rh: rh };
}

// DB postprocess WITHOUT contours/minAreaRect: the card is rectified so text is
// axis-aligned -> threshold + connected components + axis-aligned bbox is enough
// (validated at name-parity with rapidocr in ppocr_web_sim.py). Returns boxes in
// SOURCE-crop coords: [{x0,y0,x1,y1,h}].
function ccBoxes(prob, W, H, ratioW, ratioH, level) {
  // Scratch buffers are REUSED across dets (grow-only). ccBoxes is fully
  // synchronous and never re-entered, so sharing is safe — and it was allocating
  // 10 bytes/px of fresh typed arrays on every read (20MB at the det ceiling),
  // right next to the tensor allocation. `lab` only ever holds 0 or 1.
  var N = W * H;
  var on = ccScratch("on", N), dil = ccScratch("dil", N), lab = ccScratch("lab", N);
  var stack = ccStack(N);
  on.fill(0, 0, N); dil.fill(0, 0, N); lab.fill(0, 0, N);
  var x, y, idx;
  for (y = 0; y < H; y++) for (x = 0; x < W; x++) {
    idx = y * W + x;
    if (prob[idx] > DET_THRESH) on[idx] = 1;
  }
  for (y = 0; y < H; y++) for (x = 0; x < W; x++) {
    idx = y * W + x;
    if (on[idx] || (x + 1 < W && on[idx + 1]) || (y + 1 < H && on[idx + W]) ||
        (x + 1 < W && y + 1 < H && on[idx + W + 1])) dil[idx] = 1;
  }
  // 8-connected components via an explicit stack flood fill
  var boxes = [], blobs = [];
  var minSide = 3;
  for (var start = 0; start < W * H; start++) {
    if (!dil[start] || lab[start]) continue;
    var sp = 0; stack[sp++] = start; lab[start] = 1;
    var minx = W, miny = H, maxx = -1, maxy = -1, sum = 0, cnt = 0, px = level ? [] : null;
    while (sp > 0) {
      var cur = stack[--sp];
      var cx = cur % W, cy = (cur / W) | 0;
      if (cx < minx) minx = cx; if (cx > maxx) maxx = cx;
      if (cy < miny) miny = cy; if (cy > maxy) maxy = cy;
      sum += prob[cur]; cnt++;
      if (px) px.push(cx, cy);
      for (var dy = -1; dy <= 1; dy++) for (var dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        var nx = cx + dx, ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        var ni = ny * W + nx;
        if (dil[ni] && !lab[ni]) { lab[ni] = 1; stack[sp++] = ni; }
      }
    }
    var bw = maxx - minx + 1, bh = maxy - miny + 1;
    if (bw <= minSide || bh <= minSide) continue;
    if (sum / cnt < DET_BOX_THRESH) continue; // box_score_fast (mean prob in box)
    if (px) blobs.push(px);
    // unclip approx: small proportional pad (rapidocr unclip_ratio=1.6 ~ a few px)
    var pad = Math.max(1, (bh * 0.2) | 0);
    boxes.push([Math.max(0, minx - pad), Math.max(0, miny - pad),
                Math.min(W, maxx + 1 + pad), Math.min(H, maxy + 1 + pad)]);
  }
  if (level) {
    var tilt = blobTilt(blobs, ratioW, ratioH);
    if (Math.abs(tilt) > TILT_MIN && Math.abs(tilt) < TILT_MAX) return tiltedBoxes(blobs, tilt, W, H, ratioW, ratioH);
  }
  boxes = mergeLines(boxes);
  boxes = boxes.map(function (b) {
    return { x0: b[0] / ratioW, y0: b[1] / ratioH, x1: b[2] / ratioW, y1: b[3] / ratioH,
             h: (b[3] - b[1]) / ratioH };
  });
  boxes.tilt = tilt || 0;
  return boxes;
}

// SLAB LABEL ONLY (level). A label held a few degrees off gives tall, overlapping
// boxes and unreadable crops: 6 degrees read 0 of 8 slabs. The text blobs show the
// tilt, so their boxes are measured along it and the caller turns the picture to
// match. One det does both. Radians; past TILT_MAX the label is on its side.
var TILT_MIN = 0.01, TILT_MAX = 0.5;
function blobTilt(blobs, ratioW, ratioH) {
  var list = [], all = 0;
  blobs.forEach(function (p) {
    var n = p.length / 2, mx = 0, my = 0, xx = 0, yy = 0, xy = 0, i, x, y;
    for (i = 0; i < p.length; i += 2) {
      x = p[i] / ratioW; y = p[i + 1] / ratioH;
      mx += x; my += y; xx += x * x; yy += y * y; xy += x * y;
    }
    xx = xx / n - mx * mx / n / n; yy = yy / n - my * my / n / n; xy = xy / n - mx * my / n / n;
    var d = Math.sqrt((xx - yy) * (xx - yy) + 4 * xy * xy);
    // only lines of text (4+ times as long as tall) show an angle
    if (xx + yy + d > 16 * Math.max(0.1, xx + yy - d)) { list.push([0.5 * Math.atan2(2 * xy, xx - yy), n]); all += n; }
  });
  list.sort(function (a, b) { return a[0] - b[0]; });
  for (var i = 0, sum = 0; i < list.length; i++) { sum += list[i][1]; if (sum >= all / 2) return list[i][0]; }
  return 0;
}
// Boxes on the picture turned level: `w` x `h` is the size that holds all of it.
function tiltedBoxes(blobs, tilt, W, H, ratioW, ratioH) {
  var cos = Math.cos(tilt), sin = Math.sin(tilt), sw = W / ratioW, sh = H / ratioH;
  var w = Math.ceil(sw * cos + sh * Math.abs(sin)), h = Math.ceil(sh * cos + sw * Math.abs(sin));
  var boxes = mergeLines(blobs.map(function (p) {
    var x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    for (var i = 0; i < p.length; i += 2) {
      var x = (p[i] + 0.5) / ratioW - sw / 2, y = (p[i + 1] + 0.5) / ratioH - sh / 2;
      var u = x * cos + y * sin + w / 2, v = y * cos - x * sin + h / 2;
      if (u < x0) x0 = u; if (u > x1) x1 = u; if (v < y0) y0 = v; if (v > y1) y1 = v;
    }
    var pad = 0.2 * (y1 - y0);
    return [Math.max(0, x0 - pad), Math.max(0, y0 - pad), Math.min(w, x1 + pad), Math.min(h, y1 + pad)];
  })).map(function (b) { return { x0: b[0], y0: b[1], x1: b[2], y1: b[3], h: b[3] - b[1] }; });
  boxes.tilt = tilt; boxes.w = w; boxes.h = h;
  return boxes;
}

// merge boxes on the same text line (vertical overlap + small horizontal gap) so
// a word split into char-blobs reads as one line.
function mergeLines(boxes) {
  boxes.sort(function (a, b) { return a[1] - b[1] || a[0] - b[0]; });
  var merged = [];
  for (var i = 0; i < boxes.length; i++) {
    var b = boxes[i], hit = null;
    for (var j = 0; j < merged.length; j++) {
      var m = merged[j];
      var ov = Math.min(b[3], m[3]) - Math.max(b[1], m[1]);
      var minh = Math.min(b[3] - b[1], m[3] - m[1]) || 1;
      if (ov / minh > 0.5) {
        var gap = Math.max(b[0], m[0]) - Math.min(b[2], m[2]);
        if (gap < 0.6 * minh) { hit = m; break; }
      }
    }
    if (hit) {
      hit[0] = Math.min(hit[0], b[0]); hit[1] = Math.min(hit[1], b[1]);
      hit[2] = Math.max(hit[2], b[2]); hit[3] = Math.max(hit[3], b[3]);
    } else merged.push(b.slice());
  }
  return merged;
}

// rec one text box: crop (x0,y0,x1,y1) of srcCanvas, resize to H=48, normalize
// (x/255-0.5)/0.5 -> NCHW, run rec, CTC greedy decode.
function recOne(srcCanvas, x0, y0, x1, y1, squeeze) {
  var w = (x1 - x0) | 0, h = (y1 - y0) | 0;
  if (w < 2 || h < 2) return Promise.resolve("");
  var tw = Math.max(8, Math.round(48 * w / h * (squeeze || 1)));
  var s = scratch(tw, 48);
  s.ctx.drawImage(srcCanvas, x0, y0, w, h, 0, 0, tw, 48);
  var data = s.ctx.getImageData(0, 0, tw, 48).data;
  var n = tw * 48, f = new Float32Array(3 * n), p;
  for (var i = 0; i < n; i++) {
    p = i * 4;
    f[i] = (data[p] / 255 - 0.5) / 0.5;
    f[n + i] = (data[p + 1] / 255 - 0.5) / 0.5;
    f[2 * n + i] = (data[p + 2] / 255 - 0.5) / 0.5;
  }
  var ort = self.ort;
  var t = new ort.Tensor("float32", f, [1, 3, 48, tw]);
  var feed = {}; feed[rec.inputNames[0]] = t;
  return rec.run(feed).then(function (o) {
    var out = o[rec.outputNames[0]];
    return ctcDecode(out.data, out.dims[1], out.dims[2]);
  });
}

function ctcDecode(data, T, C) {
  var out = "", prev = 0;
  for (var t = 0; t < T; t++) {
    var base = t * C, best = 0, bv = data[base];
    for (var c = 1; c < C; c++) { var v = data[base + c]; if (v > bv) { bv = v; best = c; } }
    if (best !== 0 && best !== prev && best < DICT.length) out += DICT[best];
    prev = best;
  }
  return out;
}

// det a region of srcCanvas -> text boxes in the region's own coords.
function detBoxes(srcCanvas, sx, sy, sw, sh, limitType, side, level) {
  var pre = preprocDet(srcCanvas, sx, sy, sw, sh, limitType, side);
  var ort = self.ort;
  var t = new ort.Tensor("float32", pre.data, [1, 3, pre.rh, pre.rw]);
  var feed = {}; feed[det.inputNames[0]] = t;
  return det.run(feed).then(function (o) {
    var out = o[det.outputNames[0]]; // [1,1,oh,ow]
    var oh = out.dims[2], ow = out.dims[3];
    return ccBoxes(out.data, ow, oh, ow / sw, oh / sh, level);
  });
}

// det a region of srcCanvas, rec every box -> [{text, x0, h}] (source coords).
function ocrRegion(srcCanvas, sx, sy, sw, sh, limitType, side) {
  return detBoxes(srcCanvas, sx, sy, sw, sh, limitType, side).then(function (boxes) {
    // chain the rec calls (one at a time keeps memory flat)
    var res = [];
    return boxes.reduce(function (chain, b) {
      return chain.then(function () {
        return recOne(srcCanvas, sx + b.x0, sy + b.y0, sx + b.x1, sy + b.y1).then(function (txt) {
          if (txt && txt.trim().length >= 1) res.push({ text: txt, x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1, h: b.h });
        });
      });
    }, Promise.resolve()).then(function () { return res; });
  });
}

function handleOcr(d) {
  if (!ready) { self.postMessage({ type: "result", id: d.id, lines: [], cnNum: null, cnSet: null }); return; }
  var W = d.w, H = d.h;
  var s = scratch(W, H);
  s.ctx.putImageData(new ImageData(new Uint8ClampedArray(d.buffer), W, H), 0, 0);
  var card = s.c;
  // The number read is the slowest op, so the caller can GATE it: a name-only first
  // pass, then a number-only pass ONLY when the name wasn't decisive. doName/doNumber
  // default true (a single combined call, the old behaviour) when the flags are absent.
  var doName = d.doName !== false, doNumber = d.doNumber !== false;
  // doBand gates the subtitle-band second det. FIELD LESSON (batch 6, v10):
  // running the band on EVERY read made nameMs 1.8s→7.3s median on-phone —
  // the serial queue backlogged, ambient starved (1 live lock in 102 snaps),
  // rowMs p90 hit 260s. The caller now requests the band only off the hot
  // path (queue-idle snaps, deferred looks); ambient reads never band.
  var doBand = d.doBand !== false;

  // NAME: det the upper 0.74, keep the 6 tallest boxes that contain a letter
  // (excludes the tall cost/lore digits). identify()'s rankNames scores each card
  // against its BEST-matching line (max over lines), so extra lines are harmless —
  // they only ever HELP by giving the real title another chance to be present. 6
  // not 4 because on text-heavy cards (e.g. Incrediboy — bold "NERDING OUT" /
  // "SPOILER ALERT" keyword labels) the rules-text boxes can out-rank the title by
  // pixel height and crowd it out of the top-4, leaving identify() with only rules
  // text (it then mis-fused to a wrong card). 6 keeps the title in the candidate set
  // while still carrying the smaller VERSION subtitle for same-named disambiguation.
  var t0 = Date.now(), tName = 0;
  var namePromise = doName
    ? ocrRegion(card, 0, 0, W, Math.round(H * 0.74), "max", NAME_DET_SIDE).then(function (lines) {
        var cand = lines.filter(function (l) {
          return l.text.trim().length >= 2 && /[A-Za-z]/.test(l.text);
        }).sort(function (a, b) { return b.h - a.h; });
        var texts = cand.slice(0, 6).map(function (l) { return l.text; });
        if (!cand.length || !doBand) return texts;
        // SUBTITLE BAND (2026-07-18): the region-scale det misses the small
        // VERSION subtitle on loose crops (~9-12px there), which is exactly why
        // a character's versions tied and the pick fell to colour. det+rec a
        // ×2.5 upscaled strip anchored directly under the NAME box — same trick
        // readNumber uses for the collector line. Validated offline on the 192-
        // frame field corpus: version-correct 15→20 of 41 truth rows, zero
        // character regressions, ~1/8 of the name det's pixel cost.
        var name = cand[0];
        var nh = Math.max(4, name.y1 - name.y0);
        var by0 = Math.max(0, Math.round(name.y1 - 0.15 * nh));
        var by1 = Math.min(Math.round(H * 0.74), Math.round(name.y1 + 3.4 * nh));
        var bx0 = Math.max(0, Math.round(name.x0 - 2.0 * nh));
        var bw = W - bx0, bh = by1 - by0;
        if (bh < 6 || bw < 20) return texts;
        var us = scratch(Math.round(bw * 2.5), Math.round(bh * 2.5));
        us.ctx.drawImage(card, bx0, by0, bw, bh, 0, 0, us.c.width, us.c.height);
        return ocrRegion(us.c, 0, 0, us.c.width, us.c.height, "min", DET_SIDE).then(function (bl) {
          release(us);
          bl.sort(function (a, b) { return a.y0 - b.y0 || a.x0 - b.x0; });
          for (var i = 0; i < bl.length && texts.length < 10; i++) {
            var t = bl[i].text;
            if (t.trim().length >= 2 && texts.indexOf(t) < 0) texts.push(t);
          }
          return texts;
        });
      })
    : Promise.resolve([]);

  namePromise.then(function (namelines) {
    tName = Date.now() - t0;
    var t1 = Date.now();
    var numPromise = doNumber ? readNumber(card, W, H) : Promise.resolve({ cnNum: null, cnSet: null });
    return numPromise.then(function (num) {
      // nameMs/cnMs: on-device per-region latency for the QA telemetry — the
      // field-latency profile can't be reproduced offline (WASM speed varies
      // 10-30x between phones and the headless preview).
      release(s);
      self.postMessage({ type: "result", id: d.id, lines: namelines, cnNum: num.cnNum, cnSet: num.cnSet,
        nameMs: doName ? tName : 0, cnMs: doNumber ? (Date.now() - t1) : 0 });
    });
  }).catch(function (err) {
    release(s);
    self.postMessage({ type: "result", id: d.id, lines: [], cnNum: null, cnSet: null, error: String(err && err.message || err) });
  });
}

// REC-ONLY: recognise the text in each given box of an image, with NO detector.
// The registered collector-number read (2026-09-26) warps the card onto its
// reference frame first, so the number line sits at a known spot and a det pass
// (the slow half, and the half that loses the tiny digits) buys nothing: direct
// rec of that strip read the number right 51% of the time vs 10% for the det
// path, in 21ms vs 1.4s on a desktop. Boxes run one at a time (memory flat), and
// the caller sends a few vertically offset windows because a registration error
// of a couple of pixels is the difference between a clean line and half of one.
function handleRec(d) {
  if (!ready) { self.postMessage({ type: "rec", id: d.id, texts: [], ms: 0 }); return; }
  var t0 = Date.now();
  var s = scratch(d.w, d.h);
  s.ctx.putImageData(new ImageData(new Uint8ClampedArray(d.buffer), d.w, d.h), 0, 0);
  var boxes = d.boxes && d.boxes.length ? d.boxes : [[0, 0, d.w, d.h]];
  var texts = [];
  boxes.reduce(function (chain, b) {
    return chain.then(function () {
      return recOne(s.c, b[0], b[1], b[2], b[3]).then(function (txt) { texts.push(txt || ""); });
    });
  }, Promise.resolve()).then(function () {
    release(s);
    self.postMessage({ type: "rec", id: d.id, texts: texts, ms: Date.now() - t0 });
  }).catch(function (err) {
    release(s);
    self.postMessage({ type: "rec", id: d.id, texts: texts, ms: Date.now() - t0, error: String(err && err.message || err) });
  });
}

// SLAB LABEL: the text lines of a PSA label with their positions. The label is a few
// large, straight, high-contrast lines, so the small det size reads it whole; what
// the lines mean is parseSlabLabel's job (Index.html). `right` reads only the right
// column (number, grade, cert): enough to confirm a read, at a third of the cost.
// Reading a line costs its WIDTH, and PSA's type is wide, so lines are squeezed. 0.45 starts losing lines.
// The text boxes end a touch early, which cost the last character ("EN 11" read as
// "EN 1", a cert's final 2 as 7), so each is widened by a share of its height.
// Most frames while someone is aiming hold no whole label: those stop after det. A
// frame that has one says so at once ("slab-seen"), before the slow part.
// Positions are in the picture turned level, `w` wide.
var SLAB_SQUEEZE = 0.55, SLAB_TAIL = 0.3, SLAB_HEAD_CUT = 0.4;
function handleSlab(d) {
  var t0 = Date.now(), s = null, tDet = 0, width = 0, W = d.w, tilt = 0, lines = [];
  function read(b, x0) {
    width += Math.round(48 * (b.x1 - x0) / (b.y1 - b.y0) * SLAB_SQUEEZE);
    return recOne(s.c, x0, b.y0, b.x1, b.y1, SLAB_SQUEEZE);
  }
  function keep(b, text) { lines.push({ text: text, x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1, h: b.h }); }
  Promise.resolve().then(function () {
    s = scratch(d.w, d.h);
    s.ctx.putImageData(new ImageData(new Uint8ClampedArray(d.buffer), d.w, d.h), 0, 0);
    return detBoxes(s.c, 0, 0, d.w, d.h, "max", 640, true);
  }).then(function (boxes) {
    tilt = boxes.tilt;
    if (boxes.w) {
      var r = scratch(boxes.w, boxes.h);
      r.ctx.translate(boxes.w / 2, boxes.h / 2); r.ctx.rotate(-tilt);
      r.ctx.drawImage(s.c, -d.w / 2, -d.h / 2); r.ctx.setTransform(1, 0, 0, 1, 0, 0);
      release(s); s = r; W = boxes.w;
    }
    tDet = Date.now() - t0;
    boxes.forEach(function (b) { b.x1 = Math.min(W, b.x1 + SLAB_TAIL * (b.y1 - b.y0)); });
    var rest = boxes.filter(function (b) { return (b.x0 + b.x1) / 2 > W * 0.5; });
    var chain = Promise.resolve();
    if (!d.right) {
      // The top line ("2026 DISNEY LORCANA EN 12") is the label's widest, and right of
      // it and below sits the number / grade / cert column.
      var head = boxes.filter(function (b) { return b.x0 < W * 0.5 && b.x1 - b.x0 > W * 0.2 && b.x1 - b.x0 > 7 * (b.y1 - b.y0); })
        .sort(function (a, b) { return a.y0 - b.y0; })[0];
      if (!head || rest.length < 2) return;
      self.postMessage({ type: "slab-seen", id: d.id });
      var hh = head.y1 - head.y0;
      rest = boxes.filter(function (b) { return b !== head && b.y0 >= head.y0 - 2 * hh && b.y0 <= head.y0 + 7 * hh; });
      // A third of the cost is this one line, and only its end is needed: the year
      // matters just for set 1 and the labels with no set code (matchSlabLabel).
      chain = read(head, head.x0 + (head.x1 - head.x0) * SLAB_HEAD_CUT).then(function (t) {
        var m = /OR.ANA[EF]N([A-Z0-9]{1,3})$/.exec(t.toUpperCase().replace(/\s+/g, ""));
        return m && !/^[1IL]$/.test(m[1]) ? t : read(head, head.x0);
      }).then(function (t) {
        keep(head, t);
        if (!/OR.ANA/.test(t.toUpperCase().replace(/\s+/g, ""))) rest = [];
      });
    }
    return chain.then(function () {
      return rest.reduce(function (c, b) {
        return c.then(function () { return read(b, b.x0).then(function (t) { if (t.trim()) keep(b, t); }); });
      }, Promise.resolve());
    });
  }).then(function () {
    release(s);
    self.postMessage({ type: "slab", id: d.id, lines: lines, w: W, tilt: tilt, ms: Date.now() - t0, det: tDet, width: width });
  }).catch(function (err) {
    release(s);
    self.postMessage({ type: "slab", id: d.id, lines: [], w: W, tilt: tilt, ms: Date.now() - t0, det: tDet, width: width, error: String(err && err.message || err) });
  });
}

// NUMBER: crop the bottom-left ROI, upscale (so rec sees the tiny digits), det +
// rec, read "159/204" -> "159". Two things were losing this in production (cn read
// 0/10 on real snaps even when the number was plainly legible):
//   1. the ROI was a 4.5%-tall sliver pinned to the very bottom — any rectification
//      that left a hair of border/jitter pushed the number out of frame. Now the
//      ROI is taller (bottom ~10-15%) so the line is always inside it.
//   2. the slash regex was strict. rec on a 5x-upscaled tiny strip routinely reads
//      "/" as 1/l/I or drops it, and "0" as "O". parseCN normalises those and
//      accepts slash | 1/l/I | bare-space between the number and the set total.
function parseCN(txt) {
  var t = txt.replace(/[Oo]/g, "0").replace(/[•·∙°]/g, " ");
  var m = t.match(/(\d{1,3})\s*\/\s*(\d{2,3})/)        // a real slash (clean read)
       || t.match(/(\d{1,3})\s*[1lI|]\s*(\d{2,3})/)     // slash misread as 1/l/I/|
       || t.match(/(\d{1,3})\s+(\d{2,3})(?!\d)/);        // slash dropped -> a space
  if (m) {
    // SET code: the bottom line prints it right after the language token —
    // "147/204 · EN · 3". Only trust a set read anchored on a clean language
    // token (EN/FR/DE/IT) AFTER the number match; a bare trailing digit could be
    // artist-credit noise. (set,number) keys cnBySet in scanner.js — near-unique
    // → the version/set disambiguator (kills the Mirabel-142→Mulan-142 class).
    var rest = t.slice(m.index + m[0].length);
    // (?:^|[^A-Za-z]) instead of \b: rec sometimes glues the whole line
    // ("147/204EN3") and \b can't split a digit from a letter.
    var sm = rest.match(/(?:^|[^A-Za-z])(?:EN|FR|DE|IT)(?![A-Za-z])[^0-9A-Za-z]{0,4}(\d{1,2})(?!\d)/);
    var cnSet = null;
    if (sm) { var sv = sm[1].replace(/^0+(?=\d)/, ""); if (+sv >= 1 && +sv <= 30) cnSet = sv; }
    return { cnNum: m[1].replace(/^0+(?=\d)/, ""), cnTot: m[2], cnSet: cnSet };
  }
  // promo form: the "total" IS the set code ("4/P1 · EN") — accept P/Q/C/D codes
  m = t.match(/(\d{1,3})\s*[\/1lI|]\s*([PQCD]\d{1,2}|D23)\b/i);
  if (m) return { cnNum: m[1].replace(/^0+(?=\d)/, ""), cnTot: null, cnSet: m[2].toUpperCase() };
  return null;
}
// Two bottom-left ROIs, upscaled so rec sees the tiny digits, det+rec, parseCN.
// NOTE: this is the heaviest single op in the pipeline (a big upscaled-strip det +
// a rec per box), and the NO-read case runs BOTH ROIs fully — so the caller GATES
// it: the collector number is only read when the NAME wasn't already a confident
// match (cn just confirms a confident name, never overrides it). On the close/far
// validation sets a wider band-sweep lifted the read-RATE but provided no net
// identify() gain and could even manufacture a false cn that hijacked a correct
// answer (the (set,number) disambiguation index is the real cn lever, not more
// ROIs) — so we keep the two simple ROIs and spend the latency budget on gating.
function readNumber(card, W, H) {
  var ROIS = [[0.0, 0.90, 0.60, 1.0, 5], [0.0, 0.85, 0.66, 1.0, 6]];
  var idx = 0;
  function tryNext() {
    if (idx >= ROIS.length) return Promise.resolve({ cnNum: null, cnSet: null });
    var r = ROIS[idx++];
    var rx = Math.round(W * r[0]), ry = Math.round(H * r[1]);
    var rw = Math.round(W * r[2]) - rx, rh = Math.round(H * r[3]) - ry, up = r[4];
    if (rw < 4 || rh < 2) return tryNext();
    var us = scratch(rw * up, rh * up);
    us.ctx.drawImage(card, rx, ry, rw, rh, 0, 0, rw * up, rh * up);
    return ocrRegion(us.c, 0, 0, rw * up, rh * up, "min", DET_SIDE).then(function (lines) {
      release(us);
      lines.sort(function (a, b) { return a.x0 - b.x0; }); // left-to-right
      var txt = lines.map(function (l) { return l.text; }).join(" ");
      var cn = parseCN(txt);
      if (cn) return { cnNum: cn.cnNum, cnSet: cn.cnSet || null };
      return tryNext();
    });
  }
  return tryNext();
}
