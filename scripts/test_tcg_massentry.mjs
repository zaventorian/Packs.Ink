// test_tcg_massentry.mjs — guards the TCGplayer mass-entry link splitter.
//
//     node scripts/test_tcg_massentry.mjs
//
// A mass-entry cart carries the whole list in its URL, and TCGplayer refuses
// anything past ~8 KB (measured 2026-09-25: 7,843 chars loads, 8,291 is a 414).
// A full-set "Buy bulk" of Reign of Jafar (202 lines, 623 copies) crashed with a
// raw server-error page. Nothing on our side errors when this regresses — the
// link just stops working on TCGplayer's end — so the splitter is pinned here.
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../Index.html", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const a = src.indexOf("const TCG_AFFILIATE_BASE");
const b = src.indexOf("\n};\n", src.indexOf("const tcgMassEntryParts")) + 4;
const { tcgMassEntryParts, TCG_MASSENTRY_MAX } = await import("data:text/javascript," +
  encodeURIComponent(src.slice(a, b) + "\nexport {tcgMassEntryParts, TCG_MASSENTRY_MAX};"));

let failed = 0;
const check = (name, ok) => { if (!ok) failed++; console.log((ok ? "PASS  " : "FAIL  ") + name); };
const destOf = (url) => decodeURIComponent(new URL(url).searchParams.get("u"));
const linesOf = (url) => new URL(destOf(url)).searchParams.get("c").split("||");

const names = ["Louie - One Cool Duck", "Ludwig Von Drake - All-Around Expert",
  "Charlotte La Bouff - Mardi Gras Princess", "Antonio's Jaguar - Faithful Companion"];
const big = Array.from({ length: 230 }, (_, i) => `${1 + (i % 5)} ${names[i % names.length]} ${i}`);
const parts = tcgMassEntryParts(big);
check("a 230-card list splits into several carts", parts.length > 1);
check("every cart's destination is under the cap", parts.every((p) => destOf(p.url).length <= TCG_MASSENTRY_MAX));
check("the cap sits well under TCGplayer's ~8 KB limit", TCG_MASSENTRY_MAX <= 7000);
check("no line is lost or reordered", JSON.stringify(parts.flatMap((p) => linesOf(p.url))) === JSON.stringify(big));
check("copies are counted per part", parts.reduce((n, p) => n + p.copies, 0) === big.reduce((n, l) => n + parseInt(l, 10), 0));
check("a small list is one cart", tcgMassEntryParts(big.slice(0, 20)).length === 1);
check("an empty list is no carts", tcgMassEntryParts([]).length === 0);
check("links go through the affiliate wrapper", parts.every((p) => p.url.startsWith("https://partner.tcgplayer.com/")));
// Decks are not capped at 60: imported lists reach 240 copies, and the deck
// builder once kept only parts[0], silently dropping the rest of the cart.
check("the deck builder keeps every cart part",
  !/tcgMassEntryParts\([^\n]*\)\s*;\s*\n\s*return parts\[0\]/.test(src) && /massEntry\.map\(\(p, i\)/.test(src));
check("no call site builds a mass-entry URL of its own",
  (src.match(/tcgplayer\.com\/massentry/g) || []).length === 1);

// Reprints share a name, so a name line lets TCGplayer pick the printing. The
// Collection and Screener carts must send the product id; decks send names.
const lineSrc = src.match(/const tcgMassLine = [^\n]*/)[0];
const tcgMassLine = new Function(lineSrc + " return tcgMassLine;")();
check("an exact printing is sent as qty-productId", tcgMassLine(2, 649952, "Stitch - Rock Star") === "2-649952");
check("a card with no product id falls back to its name", tcgMassLine(1, null, "Stitch - Rock Star") === "1 Stitch - Rock Star");
const mixed = tcgMassEntryParts(["2-649952", "3-492708", "1 Alice - Growing Girl"]);
check("copies are counted from id lines, not the id", mixed.length === 1 && mixed[0].copies === 6);
check("Collection and Screener both send exact printings", (src.match(/tcgMassLine\(/g) || []).length === 2);
check("only the deck cart goes by name", (src.match(/= useTcgNames\(\)/g) || []).length === 1);

console.log(failed ? "\n" + failed + " FAILED" : "\nall passed");
process.exit(failed ? 1 : 0);
