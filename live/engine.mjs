// The /live standings engine: one event's slim RPH data (live/rph.mjs) -> players, our own
// standings with real tiebreakers, cut line and cut odds, meta (ink pairs, archetypes,
// matchups), bracket. Pure functions, no I/O: the page, the dev server's tests and the
// Discord poller all call the same code.
//
// Why compute standings at all when RPH publishes them: RPH's standings rank lags a round
// (at Tampa it showed Round 14 records in Round 13 order), it publishes nothing for a round
// still being played, and it never says where the cut falls or who can still make it.
//
// Tiebreakers follow the usual Swiss rules, checked against RPH's own numbers on six finished
// events (scripts/test_live_engine.mjs):
//   match points   win 3, draw 1, loss 0, bye 3
//   MW%            points / (3 x rounds played), floored at 1/3          (byes count)
//   OMW            mean of each opponent's MW% (each floored), byes skipped
//   GW%            game points / (3 x games played), floored at 1/3      (bye = a 2-0 win)
//   OGW            mean of each opponent's GW% (floored), byes skipped
//   order          points, OMW, GW%, OGW
// Only Swiss rounds count; a top cut never moves the Swiss order.

import { INKS } from "./rph.mjs";
import { isLcq, POD_ROUNDS } from "./circuit.mjs";

export const FLOOR = 0.33; // RPH floors at 0.33, not 1/3 (checked on 7 events)

// ---------- archetypes (same rules as Index.html TOURNEY_ARCHETYPES; test_live_engine keeps them equal) ----------
export const ARCHETYPES = {
  format: "core", since: "2026-10-25", until: "2027-02-05",
  rules: [
    ["Amber/Emerald", "Songs", "circle of life"],
    ["Amber/Emerald", "Yelinor", "pocahontas - guiding the tribe"],
    ["Amber/Emerald", "Aggro Songs", "malicious, mean, and scary"],
    ["Amber/Amethyst", "Merida", "merida - wisp conjurer"],
    ["Amber/Amethyst", "Pocahontas", "pocahontas - following the wind"],
    ["Amber/Amethyst", "Midrange", "demona - scourge of the wyvern clan"],
    ["Amber/Sapphire", "Detectives", "judy hopps - lead detective"],
    ["Amber/Sapphire", "Princesses", "cinderella - dream come true"],
    ["Amethyst/Emerald", "Retro", "retro evolution device"],
    ["Amethyst/Ruby", "Midrange", "demona - scourge of the wyvern clan"],
    ["Amethyst/Steel", "Shere Khan", "luisa madrigal - pushing through"],
    ["Emerald/Ruby", "Actions", "improvise"],
    ["Emerald/Sapphire", "Mickey & Minnie", "mickey mouse & minnie mouse - adventuring duo"],
    ["Emerald/Steel", "Evasive", "vixey - forest friend"],
    ["Sapphire/Steel", "Princesses", "merida - formidable archer"],
  ],
};
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
/** "amber-emerald" -> "Amber/Emerald" */
export const pairLabel = key => (key ? key.split("-").map(cap).join("/") : "");
export const cardKey = (name, version) => (version ? `${name} - ${version}` : String(name || "")).toLowerCase().trim();

/** Do the archetype rules cover this event at all? */
export const rulesApply = (eventDate, format) => {
  const date = String(eventDate || "").slice(0, 10);
  return /core/i.test(format || "") && date >= ARCHETYPES.since && date < ARCHETYPES.until;
};
/** A slim deck (rph.mjs slimDeck) -> {pair, archetype|null}. */
export function classifyDeck(deck, eventDate, format) {
  const inks = new Set();
  const qty = new Map();
  for (const [name, version, q, cinks] of deck.cards || []) {
    for (const i of cinks || []) if (INKS.includes(i)) inks.add(i);
    const k = cardKey(name, version);
    qty.set(k, (qty.get(k) || 0) + (q || 0));
  }
  // More than two inks is a placeholder list (a few in every event), not a deck.
  const pair = inks.size > 2 ? "" : INKS.filter(i => inks.has(i)).join("-");
  let archetype = null;
  if (rulesApply(eventDate, format)) {
    const label = pairLabel(pair);
    const hit = ARCHETYPES.rules.find(([p, , k]) => p === label && (qty.get(k) || 0) >= 2);
    if (hit) archetype = hit[1];
  }
  return { pair, archetype };
}

const RARE = { Legendary: 4, "Super Rare": 2.5, Rare: 1 };
/** How well a card stands for its deck: rare, expensive characters played in numbers. c = [name, version, qty, inks, cost, type]. Pictures and link previews share it. */
export const faceScore = (c, rarity) => (/character/i.test(c[5]) ? 4 : /location/i.test(c[5]) ? -6 : 0) + c[2] * 1.2 + (c[4] || 0) * 0.45 + (RARE[rarity] || 0);

// ---------- model ----------
/**
 * data = {event, regs, rounds: {roundId: slimRound}, decks?: {deckId: slimDeck}}
 * Returns the model every view reads. Cheap enough to rebuild on every poll (1,500 players,
 * 18 rounds: a few ms).
 */
export function buildModel(data) {
  const ev = data.event;
  const players = new Map();
  const P = (uid, name) => {
    let p = players.get(uid);
    if (!p) {
      p = { uid, name: name || `Player ${uid}`, status: "", place: null, deck: null, hist: [], pairs: new Map(),
        swiss: null, noShow: false, dropped: false, regW: 0, regL: 0, regD: 0 };
      players.set(uid, p);
    } else if (name && (!p.name || p.name.startsWith("Player "))) p.name = name;
    return p;
  };
  for (const r of data.regs || []) {
    const [uid, name, status, w, l, d, , place, deck] = r;
    if (uid == null) continue;
    const p = P(uid, name);
    p.name = name || p.name;
    p.status = status; p.place = place; p.deck = deck; p.regW = w; p.regL = l; p.regD = d;
  }

  // Rounds in play order with a global number g (1..), stage and phase.
  const rounds = [];
  let g = 0;
  for (const ph of ev.phases || []) {
    for (const r of ph.rounds || []) {
      g++;
      const slim = (data.rounds || {})[r.id] || null;
      rounds.push({ g, id: r.id, n: r.n, phase: ph.order, type: ph.type, status: r.status, final: r.final,
        matches: slim ? slim.matches : null, reported: slim ? slim.reported : 0, total: slim ? slim.total : 0 });
    }
  }
  const swissRounds = rounds.filter(r => r.type === "swiss");
  const cutRounds = rounds.filter(r => r.type === "cut");
  // A finished Swiss phase counts the rounds it really played (RPH listed 9 for Tampa's CCQ,
  // which played 8); a running one the larger of planned and listed.
  const swissPlanned = (ev.phases || []).filter(p => p.type === "swiss").reduce((s, p) => {
    const listed = (p.rounds || []).length;
    const later = (ev.phases || []).some(q => q.order > p.order && (q.rounds || []).some(r => r.status !== "UPCOMING"));
    return s + (p.status === "COMPLETE" || later ? listed : Math.max(p.rounds_planned || 0, listed));
  }, 0);
  const cutPhase = (ev.phases || []).find(p => p.type === "cut") || null;
  const cutSize = cutPhase ? cutPhase.cut : null;

  for (const r of rounds) {
    for (const m of r.matches || []) {
      const [table, a, aName, aPair, b, bName, bPair, res, gw, gl, gd, , flags] = m;
      if (a != null) {
        const pa = P(a, aName);
        if (aPair) pa.pairs.set(aPair, (pa.pairs.get(aPair) || 0) + 1);
        pa.hist.push(histRow(r, table, b, bName, bPair, res, "a", gw, gl, gd, flags));
      }
      if (b != null) {
        const pb = P(b, bName);
        if (bPair) pb.pairs.set(bPair, (pb.pairs.get(bPair) || 0) + 1);
        pb.hist.push(histRow(r, table, a, aName, aPair, res, "b", gw, gl, gd, flags));
      }
    }
  }
  // Deck lists, once published: the list's inks beat the descriptor; archetype from the rules.
  const decks = data.decks || {};
  for (const p of players.values()) {
    const best = [...p.pairs.entries()].sort((x, y) => y[1] - x[1])[0];
    p.pair = best ? best[0] : "";
    p.archetype = null;
    const dk = p.deck && decks[p.deck];
    if (dk) {
      const c = classifyDeck(dk, ev.start, ev.format);
      if (c.pair) p.pair = c.pair;
      p.archetype = c.archetype;
    }
    // The Play Hub marks people who leave after their last round as dropped too (the runner-up of
    // Tampa's Main Event 1 was). Someone who sat down for the last Swiss round didn't drop.
    const lastSwiss = swissRounds[swissRounds.length - 1];
    const sawItOut = lastSwiss && lastSwiss.status === "COMPLETE" && swissRounds.length >= swissPlanned && p.hist.some(h => h.g === lastSwiss.g);
    p.dropped = /DROP/i.test(p.status || "") && !sawItOut && !isLcq(ev); // knocked out isn't dropped
  }
  // Round-1 no-shows: lost round 1 and never paired again once round 2 exists (as refresh.py).
  // A PENDING later pairing counts as paired: filtering pending rows out flagged everyone who
  // lost round 1 as a no-show while round 2 was being played (170 of 345 on London ME2).
  // Swiss only: in a knockout everyone who loses round 1 is never paired again.
  if (rounds.length > 1 && rounds[0].type === "swiss" && rounds[1].matches && rounds[1].matches.length) {
    for (const p of players.values()) {
      const r1 = p.hist.find(h => h.g === 1);
      if (r1 && r1.res === "L" && !p.hist.some(h => h.g > 1)) p.noShow = true;
    }
  }
  const model = { event: ev, players, rounds, swissRounds, cutRounds, swissPlanned, cutSize, finalFrom: null, cutMissing: false, finalOpen: false };
  model.current = currentRound(model);
  model.lastCompleteSwiss = [...swissRounds].reverse().find(r => r.matches && r.total > 0 && r.reported === r.total) || null;
  model.standings = standings(model, { through: Infinity, provisional: true });
  settlePlaces(model, data.final);
  return model;
}

function histRow(r, table, opp, oppName, oppPair, res, side, gw, gl, gd, flags) {
  // res from this side's view: W L D B (bye) P (pending) N (no opponent) X (double loss)
  let me, games;
  if (res === "y") { me = "B"; games = [2, 0, 0]; }
  // A match with one player and no bye flag is a loss RPH gives a player it could not seat
  // (late, penalty): it counts as a played round, 0 points, in their record and in OMW.
  else if (res === "n") { me = "L"; games = [0, 0, 0]; }
  else if (res === "p") { me = "P"; games = [0, 0, 0]; }
  else if (res === "x") { me = "L"; games = [0, 0, 0]; }
  else if (res === "d" || res === "i") { me = "D"; games = side === "a" ? [gw, gl, gd] : [gl, gw, gd]; }
  else if (res === side) { me = "W"; games = [gw, gl, gd]; }
  else { me = "L"; games = [gl, gw, gd]; }
  return { g: r.g, n: r.n, type: r.type, phase: r.phase, table, opp, oppName, oppPair, res: me, id: res === "i",
    games, feature: flags === "f" };
}

function currentRound(model) {
  const rs = model.rounds;
  const live = rs.find(r => r.status === "IN_PROGRESS");
  if (live) return live;
  const done = [...rs].reverse().find(r => r.status === "COMPLETE");
  return done || null;
}

// ---------- standings ----------
/**
 * Swiss standings through global round `through`. provisional: count reported matches of a
 * round still in play (pending ones count as nothing yet).
 */
export function standings(model, { through = Infinity, provisional = true } = {}) {
  const rows = new Map();
  const R = uid => {
    let s = rows.get(uid);
    if (!s) { s = { uid, w: 0, l: 0, d: 0, byes: 0, pts: 0, played: 0, gp: 0, gplayed: 0, opps: [], pending: false }; rows.set(uid, s); }
    return s;
  };
  for (const p of model.players.values()) {
    for (const h of p.hist) {
      if (h.type !== "swiss" || h.g > through) continue;
      const s = R(p.uid);
      if (h.res === "P") { s.pending = true; if (!provisional) continue; else continue; }
      if (h.res === "N") continue;
      s.played++;
      if (h.res === "W" || h.res === "B") { s.w++; s.pts += 3; if (h.res === "B") s.byes++; }
      else if (h.res === "D") { s.d++; s.pts += 1; }
      else s.l++;
      const [gw, gl, gd] = h.games;
      s.gp += 3 * gw + gd;
      s.gplayed += gw + gl + gd;
      if (h.res !== "B" && h.opp != null) s.opps.push(h.opp);
    }
  }
  const mwp = s => (s.played ? Math.max(FLOOR, s.pts / (3 * s.played)) : FLOOR);
  const gwp = s => (s.gplayed ? Math.max(FLOOR, s.gp / (3 * s.gplayed)) : FLOOR);
  // As an OPPONENT, a player's byes do not count: RPH takes the bye round out of both the
  // points and the rounds (and its 2-0 out of the games). Checked on 7 events.
  const mwpOpp = s => { const n = s.played - s.byes; return n > 0 ? Math.max(FLOOR, (s.pts - 3 * s.byes) / (3 * n)) : FLOOR; };
  const gwpOpp = s => { const n = s.gplayed - 2 * s.byes; return n > 0 ? Math.max(FLOOR, (s.gp - 6 * s.byes) / (3 * n)) : FLOOR; };
  for (const s of rows.values()) { s.mwp = mwp(s); s.gwp = gwp(s); s.mwpO = mwpOpp(s); s.gwpO = gwpOpp(s); }
  for (const s of rows.values()) {
    const os = s.opps.map(o => rows.get(o)).filter(Boolean);
    s.omw = os.length ? os.reduce((a, o) => a + o.mwp, 0) / os.length : FLOOR;
    s.ogw = os.length ? os.reduce((a, o) => a + o.gwp, 0) / os.length : FLOOR;
  }
  const out = [...rows.values()].sort(cmpStanding);
  out.forEach((s, i) => { s.rank = i + 1; });
  return out;
}
const EPS = 1e-9;
export function cmpStanding(a, b) {
  return (b.pts - a.pts) || (b.omw - a.omw > EPS ? 1 : a.omw - b.omw > EPS ? -1 : 0)
    || (b.gwp - a.gwp > EPS ? 1 : a.gwp - b.gwp > EPS ? -1 : 0)
    || (b.ogw - a.ogw > EPS ? 1 : a.ogw - b.ogw > EPS ? -1 : 0) || (a.uid - b.uid);
}
export const recordStr = s => `${s.w}-${s.l}${s.d ? "-" + s.d : ""}`;

// ---------- cut line ----------
/** Points at place `cut` in the given standings, plus who is above / on / below it. */
export function cutLine(st, cut) {
  if (!cut || st.length < cut) return null;
  const line = st[cut - 1].pts;
  const above = st.filter(s => s.pts > line).length;
  const on = st.filter(s => s.pts === line).length;
  return { cut, line, above, on, spotsOnLine: cut - above };
}

// ---------- cut odds: Monte Carlo over the Swiss rounds still to play ----------
/**
 * For each player, the chance to finish inside `cut` after `totalSwiss` Swiss rounds.
 * Real pairings for a round already paired (pending tables play out), then simulated Swiss
 * pairings (by points, shuffled within a points group). Every match: a draw at the event's
 * observed draw rate, otherwise a coin flip. Tiebreakers are recomputed in every run, so a
 * player on the cut line gets the real chance of their OMW holding up. Dropped players and
 * round-1 no-shows are not paired. With a Day 2 rule, players outside it after Day 1 stop
 * playing and cannot make the cut.
 * force = {g: {uid: "W"|"L"|"D"}} pins results (the "what if I win / draw / lose" view).
 * Returns {odds: Map(uid -> p), day2: Map(uid -> p) | null (only while Day 1 is still being
 * played), line: Map(points at the last cut spot -> share of runs), ...}.
 */
export function cutOdds(model, { cut = model.cutSize, totalSwiss = model.swissPlanned, sims = 400, seed = 1, force = null, day2 = day2Rule(model) } = {}) {
  if (!cut || !totalSwiss) return null;
  const rnd = mulberry32(seed);
  const paired = model.swissRounds.filter(r => r.matches && r.matches.length);
  const base = new Map();
  let draws = 0, games = 0;
  for (const p of model.players.values()) {
    const s = { uid: p.uid, pts: 0, played: 0, gp: 0, gplayed: 0, opps: [], losses: 0, active: !p.dropped && !p.noShow, dropped: p.dropped };
    for (const h of p.hist) {
      if (h.type !== "swiss" || h.res === "P") continue;
      s.played++;
      if (h.res === "W" || h.res === "B") s.pts += 3; else if (h.res === "D") s.pts += 1;
      if (h.res === "L" || h.res === "D") s.losses++;
      const [gw, gl, gd] = h.games; s.gp += 3 * gw + gd; s.gplayed += gw + gl + gd;
      if (h.res !== "B" && h.opp != null) s.opps.push(h.opp);
      if (h.res !== "B") { games++; if (h.res === "D") draws++; }
    }
    base.set(p.uid, s);
  }
  const drawRate = games ? Math.min(0.15, draws / games) : 0.03;
  const pending = [];
  for (const r of paired) for (const m of r.matches) if (m[7] === "p" && m[1] != null && m[4] != null) pending.push([m[1], m[4], r.g]);
  const lastG = paired.length ? paired[paired.length - 1].g : 0;
  const future = Math.max(0, totalSwiss - paired.length);
  const d1 = day2 ? day2.afterRound : 0;
  // Day 2 already paired: whoever has no seat in its first round is out (RPH marks them
  // ELIMINATED, not dropped). Left in, they kept cut odds and were paired against live players.
  if (d1 && paired.length > d1) {
    const seated = new Set();
    for (const m of paired[d1].matches) { if (m[1] != null) seated.add(m[1]); if (m[4] != null) seated.add(m[4]); }
    for (const s of base.values()) if (!seated.has(s.uid)) s.active = false;
  }
  const made = new Map([...base.keys()].map(u => [u, 0]));
  // Day 2 is decided inside the simulation only when Day 1 is not over yet.
  const d2Sim = d1 && totalSwiss > d1 && paired.length <= d1 && future > 0;
  const madeD2 = d2Sim ? new Map([...base.keys()].map(u => [u, 0])) : null;
  const lineHist = new Map();
  const pick = (g, a, b) => {
    const f = force && force[g];
    if (!f) return null;
    if (f[a]) return f[a];
    if (f[b]) return flip(f[b]);
    return null;
  };
  for (let k = 0; k < sims; k++) {
    const S = new Map();
    for (const [u, s] of base) S.set(u, { ...s, opps: s.opps.slice() });
    const play = (a, b, forced) => {
      const A = S.get(a), B = S.get(b);
      if (!A || !B) return;
      const r = forced || (rnd() < drawRate ? "D" : rnd() < 0.5 ? "W" : "L");
      A.played++; B.played++; A.opps.push(b); B.opps.push(a); A.gplayed += 3; B.gplayed += 3;
      if (r === "D") { A.pts++; B.pts++; A.gp += 4; B.gp += 4; A.losses++; B.losses++; }
      else {
        const [W, L] = r === "W" ? [A, B] : [B, A];
        W.pts += 3; W.gp += 6; if (rnd() < 0.5) L.gp += 3; L.losses++;
      }
    };
    for (const [a, b, g] of pending) play(a, b, pick(g, a, b));
    for (let f = 0; f < future; f++) {
      const round = paired.length + f + 1;  // Swiss round number about to be played
      const g = lastG + f + 1;
      if (d1 && round === d1 + 1) {
        for (const s of S.values()) {
          if (s.losses > day2.maxLosses) s.active = false;
          else if (madeD2 && s.active) madeD2.set(s.uid, madeD2.get(s.uid) + 1);
        }
      }
      const act = [...S.values()].filter(s => s.active).map(s => [s, rnd()]);
      act.sort((x, y) => (y[0].pts - x[0].pts) || (x[1] - y[1]));
      for (let i = 0; i + 1 < act.length; i += 2) play(act[i][0].uid, act[i + 1][0].uid, pick(g, act[i][0].uid, act[i + 1][0].uid));
      if (act.length % 2) { const s = act[act.length - 1][0]; s.pts += 3; s.played++; s.gp += 6; s.gplayed += 2; }
    }
    const arr = [...S.values()];
    for (const s of arr) {
      s.mwp = s.played ? Math.max(FLOOR, s.pts / (3 * s.played)) : FLOOR;
      s.gw = s.gplayed ? Math.max(FLOOR, s.gp / (3 * s.gplayed)) : FLOOR;
    }
    for (const s of arr) { let t = 0, n = 0; for (const o of s.opps) { const O = S.get(o); if (O) { t += O.mwp; n++; } } s.omw = n ? t / n : FLOOR; }
    const day2Out = s => d1 && totalSwiss > d1 && s.losses > day2.maxLosses && !s.active;
    arr.sort((x, y) => (y.pts - x.pts) || (y.omw - x.omw) || (y.gw - x.gw) || (x.uid - y.uid));
    let placed = 0;
    for (const s of arr) {
      if (placed >= cut) break;
      if (day2Out(s) || (s.dropped && future + pending.length > 0)) continue; // a drop cannot take a cut spot
      made.set(s.uid, made.get(s.uid) + 1);
      placed++;
      if (placed === cut) lineHist.set(s.pts, (lineHist.get(s.pts) || 0) + 1);
    }
  }
  const odds = new Map();
  for (const [u, n] of made) odds.set(u, n / sims);
  const day2Odds = madeD2 ? new Map([...madeD2].map(([u, n]) => [u, n / sims])) : null;
  const line = new Map([...lineHist].sort((a, b) => b[1] - a[1]).map(([pts, n]) => [pts, n / sims]));
  return { odds, day2: day2Odds, line, sims, drawRate, future, pending: pending.length };
}
const flip = r => (r === "W" ? "L" : r === "L" ? "W" : r);
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- Career Elo by round ----------
/**
 * What each match moved eLorcana's rating by. It publishes a rating before and after each event
 * for everyone; its own rule fills in the rounds: 36 points at stake, a scale of 1135.77, a draw
 * is half a win, byes and intentional draws move nobody (1,341 of its matches, 12/26: no misses).
 *
 * rows = [[uid, before, after]]. Returns Map uid -> {before, after, by: Map round g -> points, or
 * null where the opponent has no rating on record}. One such round is what the total leaves over.
 * `by` is null when the rounds don't add up to the published total: then only the total is shown.
 */
export function eloByRound(model, rows) {
  const K = 36, SCALE = 1135.77, SCORE = { a: 1, b: 0, d: 0.5 }, base = new Map(rows.map(r => [r[0], r]));
  const all = model.rounds.flatMap(r => (r.matches || []).map(m => ({ g: r.g, a: m[1], b: m[4], s: SCORE[m[7]] })))
    .filter(m => m.s != null && m.a != null && m.b != null && (base.has(m.a) || base.has(m.b)));
  const gap = new Map(); // uid -> {g, s, n, x}: the round against someone without a rating
  for (const m of all) if (!base.has(m.a) || !base.has(m.b)) {
    const u = base.has(m.a) ? m.a : m.b, o = gap.get(u);
    if (o) o.n++; else gap.set(u, { g: m.g, s: u === m.a ? m.s : 1 - m.s, n: 1, x: 0 });
  }
  let cur, by;
  // A filled gap changes the rating its later opponents met, so go round until that settles.
  for (let pass = 0; pass < 5; pass++) {
    cur = new Map(rows.map(r => [r[0], r[1]])); by = new Map(rows.map(r => [r[0], new Map()]));
    const move = (u, g, x) => { cur.set(u, cur.get(u) + x); by.get(u).set(g, x); };
    for (const m of all) {
      if (base.has(m.a) && base.has(m.b)) {
        const x = K * (m.s - 1 / (1 + 10 ** ((cur.get(m.b) - cur.get(m.a)) / SCALE)));
        move(m.a, m.g, x); move(m.b, m.g, -x);
      } else { const u = base.has(m.a) ? m.a : m.b, o = gap.get(u); if (o.n === 1) move(u, m.g, o.x); else by.get(u).set(m.g, null); }
    }
    for (const [u, o] of gap) if (o.n === 1) o.x += base.get(u)[2] - cur.get(u);
  }
  return new Map(rows.map(([u, before, after]) => {
    const o = gap.get(u), sane = !o || o.n > 1 || (o.s === 0.5 ? Math.abs(o.x) <= K / 2 : o.s ? o.x > 0 && o.x < K : o.x < 0 && o.x > -K);
    return [u, { before, after, by: sane && ((o && o.n > 1) || Math.abs(cur.get(u) - after) <= 1.5) ? by.get(u) : null }];
  }));
}

/** Where a player finished among everyone on the same ink pair, and on the same named deck. */
export function deckPlace(model, uid) {
  const me = model.players.get(uid), field = finalOrder(model).map(o => model.players.get(o.uid)).filter(p => p && showed(p));
  if (!me || !me.pair || field.filter(p => p.pair).length < field.length * 0.8) return null; // too few decks known to rank among
  const at = same => { const l = field.filter(same), i = l.indexOf(me); return i < 0 ? null : { place: i + 1, of: l.length }; };
  const pair = at(p => p.pair === me.pair);
  // The deck's own rank only where the event's lists are public; from a handful it means nothing.
  const mates = field.filter(p => p.pair === me.pair), named = mates.filter(p => p.archetype).length >= mates.length * 0.8;
  return pair && { pair, deck: me.archetype && named ? at(p => p.pair === me.pair && p.archetype === me.archetype) : null };
}

// ---------- meta ----------
const showed = p => !p.noShow && p.hist.some(h => h.res !== "P" && h.res !== "N");

/** Field share, win rate (non-mirror, draws = half, R1 no-shows left out) per ink pair or archetype. */
export function metaTable(model, by = "pair") {
  const keyOf = p => (by === "arch" ? (p.archetype ? `${p.pair}|${p.archetype}` : p.pair ? `${p.pair}|` : "") : p.pair);
  const T = new Map();
  const row = k => { let r = T.get(k); if (!r) T.set(k, r = { key: k, players: 0, w: 0, l: 0, d: 0, day2: 0, cut: 0, best: null, swissW: 0 }); return r; };
  const field = [...model.players.values()].filter(showed);
  const st = model.standings;
  const rankOf = new Map(finalOrder(model).map(o => [o.uid, o.place])); // "best" is the final place, not the seed
  let known = 0;
  for (const p of field) {
    const k = keyOf(p);
    if (!k) continue;
    known++;
    const r = row(k);
    r.players++;
    const rk = rankOf.get(p.uid);
    if (rk && (!r.best || rk < r.best.rank)) r.best = { uid: p.uid, name: p.name, rank: rk };
    if (p.hist.some(h => h.type === "cut")) r.cut++;
    if (p.hist.some(h => h.type === "swiss" && h.phase > 1)) r.day2++;
  }
  const noShow = new Set([...model.players.values()].filter(p => p.noShow).map(p => p.uid));
  for (const p of field) {
    const k = keyOf(p);
    if (!k) continue;
    const r = T.get(k);
    for (const h of p.hist) {
      if (h.opp == null || h.res === "P" || h.res === "B" || h.res === "N" || noShow.has(h.opp)) continue;
      const o = model.players.get(h.opp);
      const ok = o ? keyOf(o) : "";
      if (!ok || ok === k) continue; // mirrors and unknown opponents say nothing about the deck
      if (h.res === "W") r.w++; else if (h.res === "L") r.l++; else if (h.res === "D") r.d++;
    }
  }
  const rows = [...T.values()].map(r => {
    const n = r.w + r.l + r.d;
    const wr = n ? (r.w + r.d / 2) / n : null;
    const [lo, hi] = wilson(r.w + r.d / 2, n);
    return { ...r, n, wr, lo, hi, share: known ? r.players / known : 0 };
  }).sort((a, b) => b.players - a.players);
  return { rows, known, field: field.length };
}

/** Row key's match win % against each column key. cells[a][b] = {w,l,d,n,wr}. */
export function matchupMatrix(model, by = "pair") {
  const keyOf = p => (by === "arch" ? (p.archetype ? `${p.pair}|${p.archetype}` : p.pair ? `${p.pair}|` : "") : p.pair);
  const noShow = new Set([...model.players.values()].filter(p => p.noShow).map(p => p.uid));
  const cells = {};
  for (const p of model.players.values()) {
    const a = keyOf(p);
    if (!a || noShow.has(p.uid)) continue;
    for (const h of p.hist) {
      if (h.opp == null || h.res === "P" || h.res === "B" || h.res === "N" || noShow.has(h.opp)) continue;
      const o = model.players.get(h.opp);
      const b = o ? keyOf(o) : "";
      if (!b) continue;
      const c = ((cells[a] ||= {})[b] ||= { w: 0, l: 0, d: 0 });
      if (h.res === "W") c.w++; else if (h.res === "L") c.l++; else c.d++;
    }
  }
  for (const a in cells) for (const b in cells[a]) {
    const c = cells[a][b]; c.n = c.w + c.l + c.d; c.wr = c.n ? (c.w + c.d / 2) / c.n : null;
  }
  return cells;
}

/** Players by losses after the latest round (X-0, X-1, ... ; draws do not count as losses). */
export function recordBuckets(model) {
  const b = new Map(), d2 = day2Rule(model);
  // Someone who left after a round-1 draw is not a player with no losses. Day 1 is all anyone can be
  // asked to finish: missing Day 2 isn't leaving. (The Play Hub only marks some who left as dropped.)
  const done = model.lastCompleteSwiss ? model.swissRounds.indexOf(model.lastCompleteSwiss) + 1 : 0;
  const need = Math.min(done, d2 ? d2.afterRound : done, model.standings.reduce((n, s) => Math.max(n, s.played), 0));
  for (const s of model.standings) {
    const p = model.players.get(s.uid);
    if (!p || p.noShow || p.dropped || s.played < need) continue;
    const k = Math.min(s.l, 4);
    b.set(k, (b.get(k) || 0) + 1);
  }
  return [0, 1, 2, 3, 4].map(k => ({ losses: k, label: k === 4 ? "X-4+" : `X-${k}`, n: b.get(k) || 0 }));
}

/** Players with no losses (draws allowed) who played every finished Swiss round, in standings order. */
export function undefeated(model, standings = model.standings) {
  // `standings` can be an earlier round's, so never ask for more rounds than anyone in it has.
  const done = model.lastCompleteSwiss ? model.swissRounds.indexOf(model.lastCompleteSwiss) + 1 : 0;
  const rounds = Math.min(done, standings.reduce((n, s) => Math.max(n, s.played), 0));
  // Without the round count, someone who drew round 1 and left stayed "undefeated" at 0-0-1.
  return standings.filter(s => s.l === 0 && s.played > 0 && s.played >= rounds && !(model.players.get(s.uid) || {}).dropped);
}

/**
 * Best Ofs: the top finisher on each ink pair, by FINAL placement (Zaven, 12/21), so the top cut
 * counts. Pass one round's standings to ask who led after that round; the cut must not leak into it.
 */
export function bestOfPairs(model, asOf = null) {
  const seen = new Map(), stat = new Map(model.standings.map(s => [s.uid, s]));
  const order = asOf ? asOf.map(s => ({ s, rank: s.rank })) : finalOrder(model).map(o => ({ s: stat.get(o.uid), rank: o.place }));
  for (const { s, rank } of order) {
    const p = s && model.players.get(s.uid);
    if (!p || !p.pair || seen.has(p.pair)) continue;
    seen.set(p.pair, { pair: p.pair, uid: p.uid, name: p.name, rank, record: recordStr(s), archetype: p.archetype });
  }
  return [...seen.values()].sort((a, b) => a.rank - b.rank);
}

/** Top-cut bracket: rounds of single elimination with each match's two players and result. */
export function bracket(model) {
  const ph = (model.event.phases || []).find(p => p.type === "cut");
  const planned = Math.max(model.cutRounds.length, (ph && ph.rounds_planned) || 0);
  return model.cutRounds.map(r => ({
    g: r.g, n: r.n, status: r.status,
    label: (isLcq(model.event) && POD_ROUNDS[model.cutRounds.indexOf(r)]) || cutRoundLabel(r, planned, model.cutRounds.indexOf(r)),
    matches: (r.matches || []).map(m => ({ table: m[0], a: m[1], aName: m[2], b: m[4], bName: m[5], res: m[7], gw: m[8], gl: m[9] })),
  }));
}
/**
 * The event's winner, or null. Only a cut round with ONE seated match is the final: RPH lists
 * cut rounds as they are paired, so the last round listed can be a quarterfinal, and taking its
 * table 1 crowned a quarterfinal winner (caught on 12/20). One match beside a bye is a semifinal.
 */
function finalMatch(model) {
  const br = bracket(model), f = br[br.length - 1], ms = f ? f.matches.filter(m => m.a != null || m.b != null) : [];
  return ms.length === 1 && ms[0].a != null && ms[0].b != null ? ms[0] : null;
}
export function champion(model) {
  if (model.finalFrom) return (([...model.players.values()].find(p => p.place === 1)) || { uid: null }).uid;
  const mm = finalMatch(model);
  const won = !mm ? null : mm.res === "a" ? mm.a : mm.res === "b" ? mm.b : null;
  // Someone already beaten in the cut can't have won it: that was a third-place match, or a stand-in.
  return won != null && bracket(model).slice(0, -1).some(r => r.matches.some(m => (m.a === won && m.res === "b") || (m.b === won && m.res === "a"))) ? null : won;
}

/**
 * A Last Chance Qualifier's pods, each a knockout of its own: [{winner, loser, final, uids, rounds: [{g, label, matches}]}],
 * in the order of the finals' tables. The Play Hub never says who shares a pod, so each one is followed back from its
 * final. Every round is in bracket order: a match sits level with the two it came from.
 */
export function pods(model) {
  if (!isLcq(model.event)) return [];
  const br = bracket(model), last = br[br.length - 1];
  return ((last && last.matches) || []).filter(f => f.res === "a" || f.res === "b").sort((x, y) => x.table - y.table).map(final => {
    const rounds = [{ ...last, matches: [final] }];
    for (let i = br.length - 2; i >= 0; i--) {
      const from = rounds[0].matches.flatMap(m => [m.a, m.b]).filter(u => u != null);
      rounds.unshift({ ...br[i], matches: from.map(u => br[i].matches.find(m => m.a === u || m.b === u)).filter(Boolean) });
    }
    const [winner, loser] = final.res === "a" ? [final.a, final.b] : [final.b, final.a];
    return { winner, loser, final, rounds, uids: new Set(rounds.flatMap(r => r.matches.flatMap(m => [m.a, m.b])).filter(u => u != null)) };
  });
}

/** How far each player got in the top cut: wins, and whether (and in which listed round) they lost. */
function cutRuns(model) {
  const runs = new Map();
  bracket(model).forEach((r, i) => {
    for (const m of r.matches) for (const [u, me, them] of [[m.a, "a", "b"], [m.b, "b", "a"]]) {
      if (u == null) continue;
      const d = runs.get(u) || { wins: 0, lostAt: null, playing: false };
      if (m.res === me || (me === "a" && m.res === "y")) d.wins++;
      else if (m.res === them) d.lostAt = i;
      else if (m.res === "p") d.playing = true;
      runs.set(u, d);
    }
  });
  return runs;
}

/**
 * The Play Hub's own places leave the top cut out of some finished events.
 * - No cut matches at all (DLC Singapore 2025): its places are the Swiss order. `final` (from
 *   /live-api/final) carries the real ones; without it `cutMissing` says nobody knows them.
 * - The cut was played but the final has no winner (the GenCon 2026 CCQ: opened and closed in the same
 *   second). The Play Hub then ranks the two finalists itself. `final` decides; without it `finalOpen`.
 * - The bracket is there but the places contradict it (Stockholm Open 3: an empty last phase put the
 *   finalist 21st; ~200 Set Championships list the final's loser 1st): the bracket decides.
 */
function settlePlaces(model, final) {
  if (isLcq(model.event)) return; // eight finals, eight winners: nobody is the champion and no place is missing
  if (model.event.lifecycle !== "EVENT_FINISHED" || !model.event.phases || !model.event.phases.some(p => p.type === "cut")) return;
  const runs = cutRuns(model), ps = [...model.players.values()];
  const open = runs.size > 0 && champion(model) == null;
  if (open && !final) model.finalOpen = true;
  if (!runs.size || (open && final)) {
    for (const p of ps) p.place = null;
    if (final) {
      for (const [uid, place] of final.places) if (model.players.has(uid)) model.players.get(uid).place = place;
      model.finalFrom = final.source;
      model.cutSize = final.cut;
    } else model.cutMissing = true;
  } else if ([...runs.keys()].some(u => model.players.get(u).place > runs.size)
      || (champion(model) != null && model.players.get(champion(model)).place !== 1)) {
    for (const p of ps) p.place = null;
    for (const o of finalOrder(model)) model.players.get(o.uid).place = o.place;
  }
}

/**
 * Final placings. With a top cut under way: everyone in the cut by how far they got (more cut
 * wins first, still-alive before knocked-out, then Swiss seed), then the rest in Swiss order.
 * A finished event whose roster carries the Play Hub's own places uses those.
 */
export function finalOrder(model) {
  const st = model.standings;
  const seed = new Map(st.map(s => [s.uid, s.rank]));
  const withPlace = st.filter(s => model.players.get(s.uid).place);
  if (st.length && withPlace.length >= st.length * 0.9 && model.event.lifecycle === "EVENT_FINISHED") {
    return st.slice().sort((a, b) => (model.players.get(a.uid).place || 1e9) - (model.players.get(b.uid).place || 1e9) || a.rank - b.rank)
      .map((s, i) => ({ uid: s.uid, place: i + 1, seed: s.rank }));
  }
  const runs = cutRuns(model);
  if (!runs.size) return st.map((s, i) => ({ uid: s.uid, place: i + 1, seed: s.rank }));
  const won = champion(model);                           // first whatever the counts say: early cut rounds can be missing
  const inCut = [...runs.keys()].sort((a, b) => {
    const x = runs.get(a), y = runs.get(b);
    return ((b === won) - (a === won)) || (y.wins - x.wins) || ((x.lostAt != null) - (y.lostAt != null)) || ((seed.get(a) || 1e9) - (seed.get(b) || 1e9));
  });
  const rest = st.filter(s => !runs.has(s.uid)).map(s => s.uid);
  return [...inCut, ...rest].map((uid, i) => ({ uid, place: i + 1, seed: seed.get(uid) || null }));
}

/**
 * Chance to win the event for everyone still in the bracket, every match a coin flip. Under
 * coin flips that is 1/2 for each win still needed, so the shape of the bracket never matters.
 * Before the cut is paired, the top `cutSize` after the Swiss share it evenly.
 */
export function titleOdds(model) {
  if (!model.cutSize) return null;
  const champ = champion(model);
  if (champ != null) return new Map([[champ, 1]]);
  const runs = cutRuns(model);
  const roundsTotal = Math.max(1, Math.ceil(Math.log2(model.cutSize)));
  const alive = runs.size ? [...runs].filter(([, d]) => d.lostAt == null) : model.standings.slice(0, model.cutSize).map(s => [s.uid, { wins: 0 }]);
  const raw = alive.map(([uid, d]) => [uid, 0.5 ** Math.max(0, roundsTotal - d.wins)]);
  const tot = raw.reduce((a, [, p]) => a + p, 0) || 1;
  return new Map(raw.map(([u, p]) => [u, p / tot]));
}

/**
 * One deck (an ink pair, or "pair|archetype") at this event: its meta row, who it beats and
 * who beats it (12+ matches, 6+ when nothing has 12), its players best first, and what is
 * inside it (archetypes of a pair, or the pairs an archetype was played in).
 */
export function deckSummary(model, key, by = "pair") {
  const keyOf = p => (by === "arch" ? (p.archetype ? `${p.pair}|${p.archetype}` : p.pair ? `${p.pair}|` : "") : p.pair);
  const row = metaTable(model, by).rows.find(r => r.key === key) || null;
  const vs = Object.entries(matchupMatrix(model, by)[key] || {}).filter(([k]) => k !== key).map(([k, c]) => ({ key: k, ...c }));
  const minN = vs.some(x => x.n >= 12) ? 12 : 6;
  const enough = vs.filter(x => x.n >= minN);
  const beats = enough.filter(x => x.wr > 0.5).sort((a, b) => b.wr - a.wr).slice(0, 4);
  const losesTo = enough.filter(x => x.wr < 0.5).sort((a, b) => a.wr - b.wr).slice(0, 4);
  const players = model.standings.filter(s => keyOf(model.players.get(s.uid)) === key);
  const inside = new Map();
  for (const s of players) {
    const p = model.players.get(s.uid);
    const k = by === "arch" ? p.pair : p.archetype ? `${p.pair}|${p.archetype}` : null;
    if (k) inside.set(k, (inside.get(k) || 0) + 1);
  }
  return { row, beats, losesTo, minN, players, inside: [...inside].sort((a, b) => b[1] - a[1]) };
}

// RPH lists a cut round only once it is paired, so its position in the list says nothing about
// how deep it is. Name it by the players seated in it; fall back to the planned round count.
function cutRoundLabel(r, planned, i) {
  const seated = (r.matches || []).filter(m => m[1] != null && m[4] != null).length;
  const left = seated ? Math.round(Math.log2(seated)) + 1 : planned - i; // rounds left including this one
  return left <= 1 ? "Final" : left === 2 ? "Semifinals" : left === 3 ? "Quarterfinals" : `Top ${2 ** left}`;
}

/** Card-level stats once lists are public: play rate, average copies, win rate with/without. */
export function cardStats(model, decks) {
  const byCard = new Map();
  const field = [...model.players.values()].filter(p => showed(p) && p.deck && decks[p.deck]);
  const mw = p => { let w = 0, n = 0; for (const h of p.hist) { if (h.res === "W") { w++; n++; } else if (h.res === "L") n++; else if (h.res === "D") { w += 0.5; n++; } } return [w, n]; };
  let totW = 0, totN = 0;
  for (const p of field) {
    const [w, n] = mw(p); totW += w; totN += n;
    // One entry per card per deck: a list can carry the same card from two sets (a reprint),
    // and counting rows put play rates over 100% and weighted that deck's record twice.
    const inDeck = new Map();
    for (const [name, version, q] of decks[p.deck].cards) {
      const k = cardKey(name, version);
      const e = inDeck.get(k);
      if (e) e.q += q; else inDeck.set(k, { name, version, q });
    }
    for (const [k, { name, version, q }] of inDeck) {
      let c = byCard.get(k);
      if (!c) byCard.set(k, c = { key: k, name, version, decks: 0, copies: 0, w: 0, n: 0, pairs: new Map() });
      c.decks++; c.copies += q; c.w += w; c.n += n;
      c.pairs.set(p.pair, (c.pairs.get(p.pair) || 0) + 1);
    }
  }
  const rows = [...byCard.values()].map(c => ({
    ...c, play: field.length ? c.decks / field.length : 0, avg: c.decks ? c.copies / c.decks : 0,
    wr: c.n ? c.w / c.n : null, wrWithout: totN - c.n ? (totW - c.w) / (totN - c.n) : null,
    pairs: [...c.pairs.entries()].sort((a, b) => b[1] - a[1]),
  })).sort((a, b) => b.decks - a.decks);
  return { rows, lists: field.length };
}

/** Day-2 rule when the event has two Swiss phases: x-2 or better after Day 1, draws count against. */
export function day2Rule(model) {
  const swissPhases = (model.event.phases || []).filter(p => p.type === "swiss");
  if (swissPhases.length < 2) return null;
  const d1 = swissPhases[0].rounds_planned || swissPhases[0].rounds.length;
  return { afterRound: d1, maxLosses: 2 };
}

export function wilson(k, n, z = 1.96) {
  if (!n) return [null, null];
  const p = k / n, d = 1 + z * z / n;
  const c = (p + z * z / (2 * n)) / d, h = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d;
  return [c - h, c + h];
}

/** Ids of every round the page must fetch: everything paired so far. */
export function roundsToFetch(event) {
  const ids = [];
  for (const ph of event.phases || []) for (const r of ph.rounds || []) if (r.status === "COMPLETE" || r.status === "IN_PROGRESS") ids.push(r.id);
  return ids;
}
