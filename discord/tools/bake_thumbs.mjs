// bake_thumbs.mjs — the card pictures on the deck poster /decks draws.
//
// The Worker draws a deck's poster (src/deckimage.js) from live data when it
// is asked, but it cannot decode AVIF or JPEG, and fetching ~25 full-size
// pictures per deck would be slow anyway. So every printing's picture is baked
// here, once a deploy, at exactly the size the poster draws a card (THUMB_W x
// THUMB_H, the site's 2x export), as a 256-colour PNG the Worker inflates with
// the platform's DecompressionStream. A Location is turned a quarter clockwise
// here, as the site's CSS turns it, so the Worker only copies pixels.
//
// The pictures come from the same art the card tiles use (bake_tiles.mjs's
// cache, so a daily deploy downloads only new cards): the site's own picture
// for the printing. The baked picture is kept in that cache too, keyed by its
// source and size, because the 256-colour quantising is the slow part (~14 min
// for every printing on a laptop): a deploy re-bakes only new art.
// ⚠ A picture that cannot be baked is SKIPPED, never fatal:
// the poster draws that card as an empty rounded box.
import sharp from "sharp";
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ART_CACHE, artBytes, tileArtSource } from "./bake_tiles.mjs";
import { THUMB_W, THUMB_H, thumbFile, LOGO_FILE, LOGO_H, SCALE, leaderFile, bonusFile, leaderBakeSize, bonusBakeSize } from "../src/deckimage.js";
import * as S from "../src/site.generated.js";

export const THUMB_DIR = fileURLToPath(new URL("../public/thumb/", import.meta.url));
const LOGO_SRC = fileURLToPath(new URL("../../Logos/packs-ink-logo.png", import.meta.url));

// The header's logo: the site's own file at the height the poster draws it,
// keeping its transparency (the poster's background shows through).
export async function bakeLogo(dir = THUMB_DIR) {
  const png = await sharp(LOGO_SRC).resize({ height: LOGO_H * SCALE }).png({ compressionLevel: 9 }).toBuffer();
  writeFileSync(join(dir, LOGO_FILE), png);
  return png;
}

// Where a baked picture is kept between runs: changes with its source, its
// turn and its size, so a resized poster re-bakes everything.
const sizeKey = (size) => (size ? `${size.w}x${size.h ?? "auto"}` : `${THUMB_W}x${THUMB_H}`);
const cachedThumb = (src, landscape, size) => join(ART_CACHE, "thumb-" + createHash("sha1")
  .update(`${src}|${landscape ? "L" : "P"}|${sizeKey(size)}`).digest("hex").slice(0, 20) + ".png");

// A card at the grid cell's size, or (size) a Coconut picture: {w, h} covers
// the box, {w, h: null} keeps the art's own shape at that width.
async function bakeOne(src, artDir, landscape, size = null) {
  let img = sharp(await artBytes(src, artDir));
  if (landscape) img = sharp(await img.rotate(90).toBuffer());
  const [w, h] = size ? [size.w, size.h ?? undefined] : landscape ? [THUMB_H, THUMB_W] : [THUMB_W, THUMB_H];
  return img.resize(w, h, { fit: "cover" }).flatten({ background: "#000000" }).removeAlpha()
    .png({ palette: true, colours: 256, quality: 95, dither: 0.6, compressionLevel: 9 }).toBuffer();
}

// Format Coconut's leader tile: each leader's art (the site's own file in our
// storage), and the bonus card one leader hands out, found by name as the site
// finds it (coconutBonusMeta: a printing that is not a variant first).
export function coconutJobs(identities) {
  const jobs = [];
  for (const c of S.COCONUT_CARDS || []) {
    const withBonus = !!c.bonus;
    jobs.push({ src: S.coconutArtUrl(c.cn), landscape: false, size: leaderBakeSize(withBonus),
      file: leaderFile(c.cn, withBonus), label: `Coconut leader ${c.slug}` });
    if (!withBonus) continue;
    const card = identities.find((x) => x.n === c.bonus);
    const p = card && (card.p.find((q) => !q.var) || card.p[0]);
    const src = p && tileArtSource(p);
    if (src) jobs.push({ src, landscape: false, size: bonusBakeSize(), file: bonusFile(c.slug), label: `Coconut bonus ${c.bonus}` });
  }
  return jobs;
}

export async function bakeThumbs(identities, { artDir, log = console.log, concurrency = 8 }) {
  rmSync(THUMB_DIR, { recursive: true, force: true });
  mkdirSync(THUMB_DIR, { recursive: true });
  await bakeLogo();
  const jobs = [];
  for (const c of identities) {
    const landscape = /Location/.test(c.t || "");
    for (const p of c.p) {
      const src = tileArtSource(p);
      if (src) jobs.push({ src, landscape, file: thumbFile(p.id), label: `${c.n} [${p.id}]` });
    }
  }
  jobs.push(...coconutJobs(identities));
  const t0 = Date.now(), failed = [];
  let next = 0, baked = 0, fresh = 0;
  const work = async () => {
    while (next < jobs.length) {
      const j = jobs[next++];
      try {
        const cached = cachedThumb(j.src, j.landscape, j.size);
        if (!existsSync(cached)) {
          const png = await bakeOne(j.src, artDir, j.landscape, j.size);
          mkdirSync(ART_CACHE, { recursive: true });
          // Written aside and renamed in, so a half-written file is never read back.
          const tmp = `${cached}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
          writeFileSync(tmp, png);
          renameSync(tmp, cached);
          fresh++;
        }
        copyFileSync(cached, join(THUMB_DIR, j.file));
        baked++;
      } catch (e) {
        failed.push(`${j.label}: ${String(e.message || e).slice(0, 120)}`);
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, work));
  log(`thumbs: ${baked} of ${jobs.length} printings (${fresh} newly baked) in ${((Date.now() - t0) / 1000).toFixed(0)}s`
    + (failed.length ? `, ${failed.length} failed` : ""));
  return { baked, total: jobs.length, failed };
}
