// test_no_photo_credits.mjs — the site never credits where a photo came from.
//
//     node scripts/test_no_photo_credits.mjs
//
// Zaven, 2026-09-13: "PLEASE remove this from any mention on the site" (a pin
// photo source in the Help credits). The Great Hunny Rescue article (2026-10-05)
// still captioned its graphic with an Instagram account and the X user who
// shared it; removed 2026-10-06 on his say-so. privacy.html's takedown route is
// what covers sourcing. A card's ILLUSTRATOR is not a photo source and stays.
//
// News stories live in public.news_articles (migration 217), staged from
// drafts/news/*.md by scripts/news_draft.py. The loader FLAGS a credit in a
// story's public text (its Sources section is exempt: reviewers only), and
// news_review() refuses to approve a flagged story. This guard holds those two
// in step, checks the story translations that ship beside the drafts, and
// checks every English UI string.
import { readFileSync, readdirSync } from "node:fs";

const ui = JSON.parse(readFileSync(new URL("../i18n/src/ui.json", import.meta.url), "utf8"));
const loader = readFileSync(new URL("./news_draft.py", import.meta.url), "utf8");
const mig = readFileSync(new URL("../supabase/217_news_articles.sql", import.meta.url), "utf8");
let failed = 0;
const check = (name, ok, detail) => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}`); if (!ok && detail) console.log("        " + detail); };

// Phrasings a photo credit takes. Narrow on purpose: "on X" alone would match
// ordinary prose, so the platform words are required beside a sharing verb.
// The same pattern as CREDIT_RE in scripts/news_draft.py (checked below).
const CREDIT_SRC = String.raw`\b(on instagram|on x\b|on twitter|shared by|courtesy of|photo by|(?<!product )photo:|(?<!product )image:|via @|lorcana ?player\b)`;
const CREDIT = new RegExp(CREDIT_SRC, "i");

check("news_draft.py flags the same phrasings", loader.includes('CREDIT_RE = re.compile(r"' + CREDIT_SRC + '", re.I)'));
check("...and news_review() refuses to approve a flagged story",
  /p_action = 'approve' and exists[\s\S]{0,160}cardinality\(flags\) > 0[\s\S]{0,80}raise exception/.test(mig));

const dir = new URL("../drafts/news/i18n/", import.meta.url);
const files = readdirSync(dir).filter(f => f.endsWith(".json"));
const SKIP = new Set(["src", "en_hash", "slugs", "type"]);
const strings = (v) => typeof v === "string" ? [v] : Array.isArray(v) ? v.flatMap(strings)
  : v && typeof v === "object" ? Object.entries(v).filter(([k]) => !SKIP.has(k)).flatMap(([, x]) => strings(x)) : [];
const tr = files.flatMap(f => strings(JSON.parse(readFileSync(new URL(f, dir), "utf8"))).map(t => f + ": " + t));
check("the story translations are found", files.length >= 5 && tr.length > 50);
const badTr = tr.filter(t => CREDIT.test(t));
check("no story translation credits a photo source", badTr.length === 0, badTr.slice(0, 5).join(" | "));

const badUi = Object.keys(ui).filter(k => CREDIT.test(k));
check("no UI string credits a photo source", badUi.length === 0, badUi.slice(0, 5).join(" | "));

check("the pattern does catch the caption that was removed",
  CREDIT.test("Announcement graphic from illumineertales on Instagram, shared by @OhHeyItsBrando on X."));
check("...and the LorcanaPlayer credit, with or without the space",
  CREDIT.test("Photo from Lorcana Player") && CREDIT.test("Seen on lorcanaplayer"));
check("...but not ordinary prose about Lorcana players", !CREDIT.test("Good news for Lorcana players in Chicago."));
check("...or a draft reading a printed number off a product photo", !CREDIT.test("Read off each product photo:") && CREDIT.test("Photo: someone"));
check("...and leaves an illustrator credit alone", !CREDIT.test("Minnie Mouse - Amethyst Champion, LCP C2 #20, art by Max"));

console.log(failed ? `\n${failed} FAILED` : "\nall passed");
process.exit(failed ? 1 : 0);
