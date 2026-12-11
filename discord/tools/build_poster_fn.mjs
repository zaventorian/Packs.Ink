// build_poster_fn.mjs — fill supabase/functions/deck-poster/lib with the bot's
// own poster code, for the deck-poster Edge Function to deploy.
//
// Copies every bot module the function's index.ts imports from ./lib and
// everything those import (followed statically, so the function carries the
// poster and nothing else of the bot), plus the
// day's card index as a JS module. Run after build_index.mjs and
// extract_site.mjs, so the function draws from the same catalog and site code
// the Worker just deployed. lib/ is never committed.
//
// Two changes on the way, both because Deno is not the Worker's bundler:
//   - vendor/qrcode.js is a UMD script (the site loads it as a classic
//     script, so it can't gain an `export` line there); the copy does.
//   - src/card-index.json is imported by wrangler as text; Deno gets a module
//     that parses it.
//
//   node tools/build_poster_fn.mjs            (from discord/)
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const OUT = join(REPO, "supabase/functions/deck-poster/lib");
const FN = join(REPO, "supabase/functions/deck-poster/index.ts");
const QR = join(REPO, "vendor/qrcode.js");

// Every relative `import … from "./x.js"` / `export … from` in a module.
const IMPORT = /(?:^|\n)\s*(?:import|export)\s[^;]*?\sfrom\s+["'](\.{1,2}\/[^"']+)["']/g;
export function moduleGraph(...entries) {
  const seen = new Set(), todo = [...entries];
  while (todo.length) {
    const f = todo.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    const src = readFileSync(f, "utf8");
    // Code only: the JSON the Worker imports (card-index, command-ids) is
    // written at deploy time and isn't in a fresh checkout.
    for (const m of src.matchAll(IMPORT)) if (/\.m?js$/.test(m[1])) todo.push(resolve(dirname(f), m[1]));
  }
  return [...seen];
}

// index.ts's "./lib/<repo path>" imports, as repo files (the card index is
// written below, not copied).
export function functionEntries() {
  const src = readFileSync(FN, "utf8");
  return [...src.matchAll(/from\s+["']\.\/lib\/([^"']+)["']/g)].map((m) => m[1])
    .filter((f) => f !== "card-index.js").map((f) => join(REPO, f));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const index = join(REPO, "discord/src/card-index.json");
  if (!existsSync(index)) { console.error("No src/card-index.json — run tools/build_index.mjs first."); process.exit(1); }
  rmSync(OUT, { recursive: true, force: true });
  let bytes = 0;
  const files = moduleGraph(...functionEntries());
  for (const f of files) {
    const to = join(OUT, relative(REPO, f));
    mkdirSync(dirname(to), { recursive: true });
    if (f === QR) writeFileSync(to, readFileSync(f, "utf8") + "\nexport default qrcode;\n");
    else copyFileSync(f, to);
    bytes += readFileSync(to).length;
  }
  const js = "export default JSON.parse(" + JSON.stringify(readFileSync(index, "utf8")) + ");\n";
  writeFileSync(join(OUT, "card-index.js"), js);
  bytes += Buffer.byteLength(js);
  console.log(`deck-poster lib: ${files.length} modules + card index, ${(bytes / 1e6).toFixed(2)} MB`);
  for (const f of files) console.log("  " + relative(REPO, f).replace(/\\/g, "/"));
}
