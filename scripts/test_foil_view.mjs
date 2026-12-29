// The enlarged card's Foil button: data shape, and the traps that fail silently.
//
//     node scripts/test_foil_view.mjs
//
// Notes: docs/claude/cards-tile-magnify-button-enlarged-card.md
import { existsSync, readFileSync, readdirSync } from "node:fs";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8").replace(/\r\n/g, "\n");
let bad = 0;
const ok = (cond, msg) => { if (!cond) { bad++; console.error("FAIL " + msg); } };

const html = read("Index.html"), css = read("styles.css");
const js = html.slice(html.indexOf("const FOIL_INDEX_VER"), html.indexOf("const ImageSaverOverlay"));
const code = js.replace(/^\s*\/\/.*$/gm, "");
ok(js.length > 2000, "the foil block is still in Index.html");

// 1. Every entry is [type, mask, top?, colour?, top2?, colour2?, ink?] with keys that make a URL.
const KEY = /^lorcana_en_[A-Za-z0-9_]+$/, COLOUR = /^#[0-9A-Fa-f]{6}$/;
let cards = 0;
const types = new Set(), inks = new Set();
for (const f of readdirSync(new URL("foil/", root))) {
  if (f === "tex") continue;
  ok(/^set_[\w-]+\.json$/.test(f), `foil/${f} is named after a set id`);
  for (const [id, e] of Object.entries(JSON.parse(read("foil/" + f)))) {
    cards++; types.add(e[0]); if (e[2]) inks.add(e[6]);
    ok((e.length === 2 || (e.length === 7 && e[2] && e[6])) && e[0] && e[0] !== "None" && KEY.test(e[1])
      && [2, 4].every((i) => e[i] == null || KEY.test(e[i]))
      && [3, 5].every((i) => e[i] == null || COLOUR.test(e[i])), `${id}: ${JSON.stringify(e)}`);
  }
}
ok(cards > 3000, `foil/ covers the catalog (${cards} cards)`);

// 2. The mask host refuses CORS from us, so a mask must stay a plain <img>.
ok(!/crossOrigin|mask-?image|getImageData|toBlob/i.test(code), "foil masks are never loaded with CORS (403 from the host)");
const foilCss = css.slice(css.indexOf("Foil view: the enlarged"), css.indexOf("end foil view")).replace(/\/\*[\s\S]*?\*\//g, "");
ok(foilCss.length > 1000 && !/mask-image/.test(foilCss), "no CSS mask-image in the foil styles");
// The second mask is only ever read through one of these (raw, it washes the card yellow), and
// every filter the styles name is drawn: a missing one makes the browser drop the picture.
const used = new Set([...foilCss.matchAll(/url\(#(foil-[a-z]+)\)/g)].map((m) => m[1]));
ok([...used].sort().join() === "foil-blue,foil-far,foil-near,foil-unblue,foil-unsolid", `mask filters in use: ${[...used]}`);
for (const f of used) ok(code.includes(`["${f}", `), `Index.html draws the ${f} filter`);
ok(/\.foil-ink:not\(:has\(\+ \.foil-hot\.is-ready\)\)\{visibility:hidden;\}/.test(foilCss), "the ink is not blacked out before its metal is in");

ok(/\.foil-shine,\.foil-hot\{background:#000;\}/.test(foilCss), "black behind the pattern (else a fainter pattern shows the white mask and gets brighter)");

// 3. Every look the code can pick has a style.
const looks = [...code.slice(code.indexOf("const FOIL_LOOK"), code.indexOf("const INK_LOOK")).matchAll(/:"([a-z]+)"/g)].map((m) => m[1]).concat("rainbow");
for (const l of new Set(looks)) ok(foilCss.includes(`.foil-shine--${l} .foil-fill{`), `styles.css draws "${l}"`);

// Every pattern a look asks for is a real picture (a missing one just looks plain).
for (const [, t] of foilCss.matchAll(/url\((foil\/tex\/[\w-]+\.webp)\?v=\d+\)/g)) ok(existsSync(new URL(t, root)), `${t} exists`);
// Every foil name in the data has a look of its own.
for (const t of types) ok(code.includes(`${t}:"`), `FOIL_LOOK knows "${t}"`);
// So does every ink, and each ink look is drawn (gloss and metal are the base rules).
const inkLooks = code.slice(code.indexOf("const INK_LOOK"), code.indexOf("const _foilSets"));
for (const k of inks) ok(inkLooks.includes(`${k}:"`), `INK_LOOK knows "${k}"`);
for (const [, l] of inkLooks.matchAll(/:"([a-z]+)"/g)) ok(l === "gloss" || l === "metal" || foilCss.includes(`.foil-hot--${l} .foil-fill{`), `styles.css draws ${l} ink`);

// 4. The files reach production.
ok(read("scripts/build_dist.mjs").includes('["foil", {}]'), "build_dist.mjs ships foil/");
ok(read("native/sync.mjs").includes('["foil", {}]'), "native/sync.mjs ships foil/");

if (bad) { console.error(`\n${bad} foil view check(s) failed`); process.exit(1); }
console.log(`foil view OK: ${cards} cards`);
