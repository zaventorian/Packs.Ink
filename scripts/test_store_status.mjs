// test_store_status.mjs - the Store Status tab's verdicts and what it reads.
//
//     node scripts/test_store_status.mjs
//
// The totals are built and tested in Python (scripts/elo/test_build_store_stats.py).
// This pins what the browser adds: which bar a store is read against, what it is
// told it is missing, and that every column it asks for exists in migration 227.
import { readFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8").replace(/\r\n/g, "\n");
const src = read("Index.html"), sql = read("supabase/227_rph_store_stats.sql");
const a = src.indexOf("const RPH_TIERS = ["), b = src.indexOf("function EloStores(");
if (a < 0 || b < a) throw new Error("store status block not found in Index.html");
const { storeStanding, storeNums, STORE_VIEWS } = new Function(src.slice(a, b) + "\nreturn {storeStanding, storeNums, STORE_VIEWS};")();

let fails = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fails++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${ok ? "" : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
};
const st = (view, events, fans, tickets, pre) => storeStanding({ events, fans, tickets, reg: 0, pre }, view);

eq("offer: exactly on every bar with the prerelease qualifies", [st("pro", 8, 8, 80, true).label, st("pro", 8, 8, 80, true).gaps], ["Qualifies", []]);
eq("offer: bars met without the prerelease is its own status, never Qualifies", [st("pro", 8, 8, 80, false).label, st("pro", 8, 8, 80, false).rank, st("pro", 8, 8, 80, false).gaps], ["Bars met", 1, ["a Hyperia City prerelease"]]);
eq("offer: short of a bar is Missed even with the prerelease", st("pro", 7, 8, 80, true).label, "Missed");
eq("tiers carry an asterisk under four prereleases", [st("l4", 50, 50, 500, 4).label, st("l4", 50, 50, 500, 3).label, st("c4", 25, 25, 250, 0).label], ["Legendary", "Legendary*", "Standard*"]);
eq("offer: every gap is named, singular where it is one", st("pro", 7, 6, 79, false).gaps, ["1 more event", "2 more fans", "1 more ticket", "a Hyperia City prerelease"]);
eq("Legendary at exactly 50/50/500", st("l4", 50, 50, 500, 4).key, "legendary");
eq("one fan short is Standard, read against Legendary", [st("l4", 50, 49, 500, 4).key, st("l4", 50, 49, 500, 4).bar.events, st("l4", 50, 49, 500, 4).gaps], ["standard", 50, ["1 more fan"]]);
eq("Standard at exactly 25/25/250", st("c4", 25, 25, 250, 0).key, "standard");
eq("below Standard is read against Standard", [st("c4", 60, 24, 900, 0).rank, st("c4", 60, 24, 900, 0).bar.fans, st("c4", 60, 24, 900, 0).gaps], [0, 25, ["1 more fan"]]);

const cols = new Set([...sql.matchAll(/^ {2}(\w+) +(?:integer|text|double|boolean|jsonb|timestamptz)/gm)].map(m => m[1]));
const asked = [...STORE_VIEWS.flatMap(v => ["events", "fans", "tickets", "reg", "pre"].map(k => v.key + "_" + k)),
  "store_id", "store_name", "city", "state", "country", "updated_at", "seasons"];
eq("every column the tab reads is in 227", asked.filter(c => !cols.has(c)), []);
eq("storeNums reads the view's own columns", storeNums({ l4_events: 1, l4_fans: 2, l4_tickets: 3, l4_reg: 4, l4_pre: 5 }, "l4"), { events: 1, fans: 2, tickets: 3, reg: 4, pre: 5 });
eq("227 lets the public read and only the service role write",
  [/for select using \(true\)/.test(sql), /revoke all on public\.rph_store_stats from anon, authenticated;/.test(sql), /grant select on public\.rph_store_stats to anon, authenticated;/.test(sql), /for (all|insert|update|delete)/.test(sql)],
  [true, true, true, false]);

// The store's own page (228)
const pages = read("supabase/228_rph_store_pages.sql"), ui = src.slice(src.indexOf("function EloStores("), src.indexOf("function EloView({eloPinned"));
const url = new Function("window", src.slice(src.indexOf("const ELO_URL_PARAMS"), src.indexOf("function EloLink(")) + "\nreturn eloUrlFor;")({ location: { href: "https://packs.ink/elo?p=9&sid=4" } });
eq("a store's link carries its id, and the list's drops it", [url({ tab: "stores", sid: 77 }), url({ tab: "stores" })].map(u => new URL(u, "https://packs.ink").search), ["?sub=stores&sid=77", "?sub=stores"]);
eq("winners are reached only through the one-store function", [/rph_store_champs/.test(src), /revoke all on public\.rph_store_champs from public, anon, authenticated;/.test(pages), /grant [a-z, ]+ on public\.rph_store_champs to [^;]*anon/.test(pages), /where c\.store_id = p_store_id/.test(pages)], [false, true, false, true]);
eq("the page's website link goes through safeHttpUrl", [/safeHttpUrl\(\(d\.next/.test(ui), /href=\$\{e\.(url|store_website)\}/.test(ui)], [true, false]);

console.log(fails ? `\n${fails} FAILED` : "\nall passed");
process.exit(fails ? 1 : 0);
