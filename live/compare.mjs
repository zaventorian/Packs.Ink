// Many decklists side by side: a row per card, a column per list (Zaven, 12/25: what Ayyad builds
// by hand in a spreadsheet). Pure: the page passes the lists in column order and draws the result.
// A deck is the shape live/rph.mjs slimDeck gives, {cards: [[name, version, qty, inks, cost, type], ...]}.
import { cardKey } from "./engine.mjs";

// The Play Hub and our catalog don't type an apostrophe the same way.
const keyOf = (name, version) => cardKey(name, version).replace(/[\u2018\u2019\u02bc`]/g, "'").replace(/\s+/g, " ");

export function compareDecks(decks) {
  const n = decks.length, by = new Map();
  decks.forEach((d, i) => {
    for (const [name, version, q, , , type] of d.cards) {
      if (!(q > 0)) continue;
      const k = keyOf(name, version);
      if (!by.has(k)) by.set(k, { key: k, name, version: version || "", type: type || "", qty: Array(n).fill(0) });
      by.get(k).qty[i] += q; // two printings of one card are one card
    }
  });
  const cards = [...by.values()].map(c => {
    const played = c.qty.filter(Boolean), count = new Map();
    for (const q of c.qty) count.set(q, (count.get(q) || 0) + 1);
    return { ...c, decks: played.length, low: Math.min(...played), min: Math.min(...c.qty), max: Math.max(...c.qty), total: played.reduce((a, b) => a + b, 0),
      usual: [...count].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0] };
  }).sort((a, b) => b.decks - a.decks || b.total - a.total || a.key.localeCompare(b.key));
  const core = cards.filter(c => c.decks === n);
  // Lists that are the same 60, as column numbers.
  const same = new Map();
  for (let i = 0; i < n; i++) { const s = cards.map(c => c.qty[i]).join(); same.set(s, [...(same.get(s) || []), i]); }
  return { n, cards, core: { cards: core.length, copies: core.reduce((a, c) => a + c.min, 0) },
    sizes: decks.map((_, i) => cards.reduce((a, c) => a + c.qty[i], 0)), twins: [...same.values()].filter(l => l.length > 1) };
}

/** The rows in reading order: what every list plays, then most, then some, then one list alone. */
export function compareGroups({ n, cards }, { diff = false } = {}) {
  const at = c => (c.decks === n ? 0 : c.decks > n / 2 ? 1 : c.decks > 1 ? 2 : 3);
  return [n === 2 ? "In both lists" : "In every list", "In most lists", "In some lists", n === 2 ? "In one of them" : "In one list"]
    .map((label, i) => ({ label, cards: cards.filter(c => at(c) === i && !(diff && c.min === c.max)) })).filter(g => g.cards.length);
}

/** Tab-separated, to paste into a spreadsheet. A name that starts like a formula is kept as text. */
export function compareTsv(cmp, heads) {
  const cell = v => { const s = String(v ?? "").replace(/[\t\r\n]+/g, " "); return /^[=+\-@]/.test(s) ? "'" + s : s; };
  const row = l => l.map(cell).join("\t");
  return [row(["Card", "Type", ...heads.map(h => h.name), "Lists playing it", "Fewest (where played)", "Most", "In every list"]),
    row(["Finish", "", ...heads.map(h => h.finish), "", "", "", ""]), row(["Event", "", ...heads.map(h => h.event), "", "", "", ""]),
    ...cmp.cards.map(c => row([c.version ? `${c.name} - ${c.version}` : c.name, c.type, ...c.qty, c.decks, c.low, c.max, c.decks === cmp.n ? "Yes" : "No"])),
    row(["Cards", "", ...cmp.sizes, "", "", "", ""])].join("\n");
}
