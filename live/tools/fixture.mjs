// Build a slim fixture from a saved Duels/meta pull (london_dlc/out_<id>/raw) so the engine can be
// replayed and checked offline. Fetches RPH's official standings for the last Swiss round (cached).
//
//   node live/tools/fixture.mjs <raw dir> <out.json> [--anon]
//
// --anon replaces handles with "P<uid>" (the committed test fixture carries no names).
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { slimEvent, slimRegistration, slimMatch, slimStanding, pagesOf, API } from "../rph.mjs";

const [raw, out] = process.argv.slice(2);
const anon = process.argv.includes("--anon");
const J = f => JSON.parse(readFileSync(join(raw, f), "utf8"));
const e = J("event.json");
const ev = slimEvent(e);
const regs = J("registrations.json").map(slimRegistration);
const mbr = J("matches_by_round.json");
// matches_by_round is keyed by global round number in play order.
const ids = [];
for (const ph of ev.phases) for (const r of ph.rounds) ids.push(r.id);
const rounds = {};
for (const [g, ms] of Object.entries(mbr)) {
  const rows = ms.map(slimMatch).sort((x, y) => (x[0] ?? 1e9) - (y[0] ?? 1e9));
  rounds[ids[Number(g) - 1]] = { round: ids[Number(g) - 1], matches: rows, reported: rows.filter(r => r[7] !== "p").length, total: rows.length };
}
const swissIds = ev.phases.filter(p => p.type === "swiss").flatMap(p => p.rounds.map(r => r.id));
const lastSwiss = swissIds[swissIds.length - 1];
const cacheDir = join(dirname(out), ".cache");
mkdirSync(cacheDir, { recursive: true });
const cf = join(cacheDir, `standings_${lastSwiss}.json`);
let official;
if (existsSync(cf)) official = JSON.parse(readFileSync(cf, "utf8"));
else {
  const fetchJson = async u => { const r = await fetch(u, { headers: { "User-Agent": "packs.ink live fixture" } }); return r.ok ? r.json() : { _error: r.status }; };
  const { rows } = await pagesOf(fetchJson, `tournament-rounds/${lastSwiss}/standings/paginated/`);
  official = rows.map(slimStanding);
  writeFileSync(cf, JSON.stringify(official));
}
let data = { event: ev, regs, rounds, official: { round: lastSwiss, rows: official } };
if (anon) {
  const nm = uid => `P${uid}`;
  data.regs = data.regs.map(r => [r[0], nm(r[0]), ...r.slice(2)]);
  for (const r of Object.values(data.rounds)) r.matches = r.matches.map(m => { m = m.slice(); m[2] = m[1] == null ? "" : nm(m[1]); m[5] = m[4] == null ? "" : nm(m[4]); return m; });
  data.event = { ...ev, address: "", store: { id: null, name: "", city: "", state: "", country: "" } };
}
writeFileSync(out, JSON.stringify(data));
console.log(out, Object.keys(rounds).length, "rounds,", regs.length, "regs,", official.length, "official standings (round", lastSwiss + ")");
