// /live: live coverage of any Ravensburger Play Hub Lorcana event.
//
// Everything is computed here from four /live-api shapes (live/rph.mjs): the event + roster,
// each round's matches, decklists, and the event lists for the hub. Standings, tiebreakers,
// cut odds, meta and matchups come from live/engine.mjs, the same code the tests check
// against the Play Hub's own numbers.
//
// URL (all state is in the query, so every view is a link):
//   /live                         hub: live now, your players, coming up, recent, search
//   /live?e=<eventId>             an event   &t=overview|pairings|standings|meta|matchups|decks|top
//                                            &r=<round g> (pairings)  &p=<uid> (player card)
//   /live?player=<uid>            a player profile (when /live-api/player is switched on)
//   /live?v=season                the season hub: circuit leaderboard + events   &s=12m|<year>|all
//   /live?v=qualified             who has a championship invite this season   &rg=<region>
//   ...&follow=<uid>              share link: follows that player on open
import * as E from "./engine.mjs";
import { betweenPhases, isRunning } from "./rph.mjs";
import { paperQueryFor } from "./paper.mjs";
import { pickTournament, matchPlayers, pkDeckUrl } from "./pklists.mjs";
import * as PS from "./profile_stats.mjs";
import { REGIONS, RULES, regionName } from "./qualify.mjs";

// ---------------------------------------------------------------------------------------
// small helpers
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pct = (x, d = 0) => (x == null || isNaN(x) ? "–" : (x * 100).toFixed(d) + "%");
const pctOdds = x => (x == null ? "–" : x <= 0 ? "0%" : x >= 1 ? "100%" : x < 0.01 ? "<1%" : x > 0.99 ? ">99%" : Math.round(x * 100) + "%");
const fmtN = n => (n == null ? "–" : Number(n).toLocaleString("en-US"));
const API = "/live-api";
const INK_IMG = { amber: "AMBER", amethyst: "AMETHYST", emerald: "EMERALD", ruby: "RUBY", sapphire: "SAPPHIRE", steel: "STEEL" };
const INK_COLOR = { amber: "#f4b223", amethyst: "#8b4fb3", emerald: "#2e9a4e", ruby: "#d3263b", sapphire: "#1f8fd1", steel: "#8f9aa6" };
const initials = n => String(n || "?").replace(/[^\p{L}\p{N} ]/gu, " ").trim().split(/\s+/).slice(0, 2).map(w => w[0]).join("").toUpperCase() || "?";
const store = {
  get(k, d) { try { const v = localStorage.getItem("packsink:live:" + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("packsink:live:" + k, JSON.stringify(v)); } catch {} },
};
async function getJSON(path) {
  const r = await fetch(API + path, { cache: "no-store" });
  const body = await r.json().catch(() => null);
  if (!r.ok || !body || body.error) { const e = new Error(`HTTP ${r.status}`); e.status = r.status; e.body = body; throw e; }
  return body;
}
const ago = iso => {
  if (!iso) return "";
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`;
};
const fmtDate = (iso, tz) => {
  if (!iso) return "";
  // A bare date ("2025-10-04") is a calendar day, not midnight UTC: format it in UTC or it
  // shows as the day before anywhere west of Greenwich.
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(iso);
  const d = new Date(iso);
  const otherYear = d.getUTCFullYear() !== new Date().getUTCFullYear();
  try {
    return d.toLocaleDateString("en-US", { weekday: dateOnly ? undefined : "short", month: "short", day: "numeric",
      year: otherYear ? "numeric" : undefined, timeZone: dateOnly ? "UTC" : tz || undefined });
  } catch { return iso.slice(0, 10); }
};
const fmtTime = (iso, tz) => {
  if (!iso) return "";
  try { return new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: tz || undefined, timeZoneName: "short" }); }
  catch { return ""; }
};

// ink dots, names
function inks(pair, lg) {
  if (!pair) return "";
  return `<span class="lv-ink${lg ? " lg" : ""}" title="${esc(E.pairLabel(pair))}">${pair.split("-").map(i => INK_IMG[i]
    ? `<img src="/Logos/inks/${INK_IMG[i]}.png" alt="${esc(i)}" loading="lazy">` : "").join("")}</span>`;
}
const archKeyLabel = k => {
  if (!k) return "Not posted";
  const [pair, arch] = k.split("|");
  return arch === undefined ? E.pairLabel(pair) : arch ? `${E.pairLabel(pair)} ${arch}` : `${E.pairLabel(pair)} (other)`;
};
function pname(uid, name, pair, { tap = true } = {}) {
  const fol = isFollowed(uid) ? ` <span class="lv-star" title="You follow this player">★</span>` : "";
  return `<span class="lv-nm"${tap && uid != null ? ` data-player="${uid}"` : ""}>${inks(pair)}<b>${esc(name || "Unknown")}</b>${fol}</span>`;
}
// Initials avatar tinted by the player's two inks (no photos: person-level data stays out).
function av(name, pair, size = "") {
  const [a, b] = (pair || "").split("-");
  const ink = INK_COLOR[a] ? ` ink" style="--a:${INK_COLOR[a]};--b:${INK_COLOR[b] || INK_COLOR[a]}` : "";
  return `<span class="lv-av ${size}${ink}">${esc(initials(name))}</span>`;
}
// Avatar + name + a muted second line: the row shape used in standings and lists.
function who(uid, name, pair, sub = "", size = "sm") {
  return `<span class="lv-who">${av(name, pair, size)}<span>${pname(uid, name, pair, { tap: false })}${sub ? `<div class="lv-sub">${sub}</div>` : ""}</span></span>`;
}
const ICON = {
  overview: `<rect x="3.5" y="3.5" width="7" height="7" rx="2"/><rect x="13.5" y="3.5" width="7" height="7" rx="2"/><rect x="3.5" y="13.5" width="7" height="7" rx="2"/><rect x="13.5" y="13.5" width="7" height="7" rx="2"/>`,
  pairings: `<circle cx="7.5" cy="8" r="2.8"/><circle cx="16.5" cy="8" r="2.8"/><path d="M2.5 19.5c.4-3.2 2.4-5 5-5s4.6 1.8 5 5M11.5 19.5c.4-3.2 2.4-5 5-5s4.6 1.8 5 5"/>`,
  follow: `<path d="M12 3.2l2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.6l-5.2 2.7 1-5.8L3.5 9.4l5.9-.8z"/>`,
  standings: `<path d="M9 6.5h11M9 12h11M9 17.5h11"/><circle cx="4.6" cy="6.5" r="1.1"/><circle cx="4.6" cy="12" r="1.1"/><circle cx="4.6" cy="17.5" r="1.1"/>`,
  meta: `<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5V12l6 6"/>`,
  top: `<path d="M6.5 3.5h11v4.5a5.5 5.5 0 0 1-11 0z"/><path d="M6.5 5.5H3.5v1.5a3 3 0 0 0 3.2 3M17.5 5.5h3v1.5a3 3 0 0 1-3.2 3M12 13.5v4M8.5 20.5h7M9.5 17.5h5"/>`,
};
const svgIcon = k => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[k]}</svg>`;
// Inline glyphs beside text: the site's own line icons (Index.html UI_ICON_PATHS), never emoji
// (scripts/test_no_emoji.mjs covers this file). Sized in em so they take the text's size.
const GLYPH = {
  trophy: `<path d="M8 3.5h8V9a4 4 0 0 1-8 0z"/><path d="M8 5H5.2a.7.7 0 0 0-.7.7c0 2.4 1.6 4.3 3.9 4.6"/><path d="M16 5h2.8a.7.7 0 0 1 .7.7c0 2.4-1.6 4.3-3.9 4.6"/><path d="M12 13v3.4"/><path d="M8.6 20.5h6.8"/><path d="M10 16.9h4l.7 3.6H9.3z"/>`,
  link: `<path d="M10 13.5a4 4 0 0 0 5.7.3l2.6-2.6a4 4 0 0 0-5.7-5.7l-1.5 1.5"/><path d="M14 10.5a4 4 0 0 0-5.7-.3l-2.6 2.6a4 4 0 0 0 5.7 5.7l1.5-1.5"/>`,
  ext: `<path d="M5.5 18.5l13-13"/><path d="M8.5 5.5h10v10"/>`,
  check: `<path d="M4 12.5l5.5 5.5L20 7"/>`,
  pairings: ICON.pairings,
};
const glyph = (k, size = "1em", title = "") => `<svg class="lv-g" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${k === "ext" ? 2.2 : 1.9}" stroke-linecap="round" stroke-linejoin="round" ${title ? `role="img" aria-label="${title}"` : `aria-hidden="true"`} focusable="false">${title ? `<title>${title}</title>` : ""}${GLYPH[k]}</svg>`;
// What kind of event this is, for the hero's pill, and a title without the repeated prefix.
function eventTag(ev) {
  const n = ev.name || "";
  if (/\bccq\b|championship qualifier/i.test(n)) return /disney lorcana (tcg )?challenge|\bdlc\b/i.test(n) ? "DLC · Championship Qualifier" : "Championship Qualifier";
  if (/disney lorcana (tcg )?challenge|\bdlc\b/i.test(n)) return "Disney Lorcana Challenge";
  if (/world championship|\bworlds\b/i.test(n)) return "World Championship";
  if (/set championship/i.test(n)) return "Set Championship";
  return ev.format || "Lorcana event";
}
// The name minus what the pill already says ("Disney Lorcana Challenge - ", "Championship
// Qualifier (CCQ) - "), so a phone shows "Friday Main Event 1" instead of four lines.
function shortTitle(ev) {
  const t = String(ev.name || "")
    .replace(/^\s*(disney lorcana (tcg )?challenge|dlc)\b[\s:–—-]*/i, "")
    .replace(/^\s*(championship qualifier\s*(\(ccq\))?|ccq)[\s:–—-]*/i, "").trim();
  return t.length >= 4 ? t : ev.name || "Event";
}
function resClass(r) { return r === "W" || r === "B" ? "lv-w" : r === "L" ? "lv-l" : r === "D" ? "lv-d" : "lv-muted"; }
function resText(h) {
  if (!h) return "";
  if (h.res === "B") return "Bye";
  if (h.res === "P") return "Playing";
  const [a, b] = h.games;
  const g = a || b ? ` ${a}–${b}` : "";
  return h.res === "W" ? `Won${g}` : h.res === "L" ? `Lost${g}` : h.id ? "ID" : `Draw${g}`;
}

// rings / sparklines (SVG)
function ring(p, label, { size = 34, sub = "" } = {}) {
  const r = size / 2 - 3, c = 2 * Math.PI * r;
  const v = p == null ? 0 : Math.max(0, Math.min(1, p));
  const col = p == null ? "var(--border)" : v >= 0.5 ? "var(--green)" : v >= 0.1 ? "var(--accent)" : "var(--text-muted)";
  return `<span class="lv-ring"><svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true">
    <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="var(--border)" stroke-width="4"/>
    <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${col}" stroke-width="4" stroke-linecap="round"
      stroke-dasharray="${(v * c).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 ${size / 2} ${size / 2})"/>
    <text x="50%" y="54%" text-anchor="middle" dominant-baseline="middle" style="font-size:9px;font-weight:800;fill:var(--text)">${p == null ? "…" : esc(pctOdds(p))}</text>
  </svg><span>${esc(label)}${sub ? `<br><span class="lv-muted">${esc(sub)}</span>` : ""}</span></span>`;
}
function spark(points, { w = 120, h = 30, band = null } = {}) {
  if (!points.length) return "";
  const max = Math.max(3, ...points, band ? band[1] : 0);
  const x = i => (points.length === 1 ? w / 2 : (i / (points.length - 1)) * (w - 4) + 2);
  const y = v => h - 3 - (v / max) * (h - 6);
  const d = points.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
  return `<svg class="lv-svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true">
    <path d="${d}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round"/>
    <circle cx="${x(points.length - 1)}" cy="${y(points[points.length - 1])}" r="2.6" fill="var(--accent)"/></svg>`;
}

// ---------------------------------------------------------------------------------------
// follows (by RPH user id, so a renamed handle or two players with the same name never mix up)
let follows = store.get("follows", []);
const isFollowed = uid => follows.some(f => f.uid === uid);
// Groups: your team, your friends, or anyone you just want to watch (the default).
const GROUPS = { team: "Team", friends: "Friends", watch: "Watching" };
const groupOf = uid => (follows.find(f => f.uid === uid) || {}).g || "watch";
function follow(uid, name, g = "watch") {
  if (uid == null || isFollowed(uid)) return;
  follows = [...follows, { uid, name: name || `Player ${uid}`, added: Date.now(), g: GROUPS[g] ? g : "watch" }];
  store.set("follows", follows);
}
function setGroup(uid, g) {
  if (!GROUPS[g]) return;
  follows = follows.map(f => (f.uid === uid ? { ...f, g } : f));
  store.set("follows", follows);
}
function unfollow(uid) { follows = follows.filter(f => f.uid !== uid); store.set("follows", follows); }
function refreshFollowNames(model) {
  let changed = false;
  for (const f of follows) { const p = model.players.get(f.uid); if (p && p.name && p.name !== f.name) { f.name = p.name; changed = true; } }
  if (changed) store.set("follows", follows);
}

// recently opened events (hub shortcut)
function rememberEvent(ev) {
  const list = store.get("recent", []).filter(x => x.id !== ev.id);
  list.unshift({ id: ev.id, name: ev.name, start: ev.start, store: ev.store && ev.store.name });
  store.set("recent", list.slice(0, 10));
}

// ---------------------------------------------------------------------------------------
// toasts + browser notifications
function toast(html, { onClick = null, ms = 12000, action = null } = {}) {
  const box = $("#toasts");
  const el = document.createElement("div");
  el.className = "lv-toast";
  el.innerHTML = `<span class="grow">${html}</span>${action ? `<button class="lv-b">${esc(action.label)}</button>` : ""}`;
  el.addEventListener("click", e => {
    if (action && e.target.closest("button")) { action.run(); el.remove(); return; }
    if (onClick) onClick();
    el.remove();
  });
  box.appendChild(el);
  while (box.children.length > 3) box.firstChild.remove();
  setTimeout(() => el.remove(), ms);
}
const notifyOn = () => store.get("notify", false) && "Notification" in window && Notification.permission === "granted";
function syncNotifyBtn() {
  const b = $("#btnNotify");
  if (!("Notification" in window)) { b.classList.add("lv-hide"); return; }
  b.textContent = notifyOn() ? "Alerts on" : "Alerts off";
  b.classList.toggle("on", notifyOn());
}
$("#btnNotify").addEventListener("click", async () => {
  if (notifyOn()) { store.set("notify", false); syncNotifyBtn(); return; }
  const p = await Notification.requestPermission();
  store.set("notify", p === "granted");
  syncNotifyBtn();
  if (p === "granted") toast("Alerts on: you get a notification when a player you follow is paired or reports, while this page is open.");
});

// ---------------------------------------------------------------------------------------
// routing
const Q = () => new URLSearchParams(location.search);
function href(params) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v != null && v !== "") q.set(k, v);
  const s = q.toString();
  return "/live" + (s ? "?" + s : "");
}
function go(params, { replace = false, keepScroll = false } = {}) {
  const url = href(params);
  if (url !== location.pathname + location.search) history[replace ? "replaceState" : "pushState"](null, "", url);
  render();
  if (!keepScroll) window.scrollTo(0, 0);
}
const cur = () => Object.fromEntries(Q());
window.addEventListener("popstate", () => render());

document.addEventListener("click", e => {
  const a = e.target.closest("a[href^='/live']");
  if (a && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0 && !a.target) {
    e.preventDefault();
    history.pushState(null, "", a.getAttribute("href"));
    render();
    if (!a.hasAttribute("data-keep")) window.scrollTo(0, 0);
    return;
  }
  const p = e.target.closest("[data-player]");
  if (p && EV.model) { e.preventDefault(); openPlayer(Number(p.getAttribute("data-player"))); return; }
  const dk = e.target.closest("[data-deck]");
  if (dk && EV.model) { e.preventDefault(); openDeck(dk.getAttribute("data-deck"), dk.getAttribute("data-by") || "pair"); return; }
  const gp = e.target.closest("[data-group]");
  if (gp) {
    const uid = Number(gp.getAttribute("data-uid"));
    if (!isFollowed(uid)) follow(uid, gp.getAttribute("data-name"), gp.getAttribute("data-group"));
    else setGroup(uid, gp.getAttribute("data-group"));
    rerender();
    return;
  }
  const fa = e.target.closest("[data-follow-all]");
  if (fa) {
    const g = fa.getAttribute("data-follow-all");
    const list = JSON.parse(fa.getAttribute("data-list") || "[]");
    let n = 0;
    for (const [uid, name] of list) { if (!isFollowed(uid)) { follow(uid, name, g); n++; } else setGroup(uid, g); }
    toast(`Added ${list.length} player${list.length === 1 ? "" : "s"} to ${esc(GROUPS[g] || g)}${n < list.length ? ` (${list.length - n} already followed, moved)` : ""}.`);
    rerender();
    return;
  }
  const sg = e.target.closest("[data-share-group]");
  if (sg) {
    const g = sg.getAttribute("data-share-group");
    const uids = follows.filter(x => (x.g || "watch") === g).map(x => x.uid).slice(0, 50);
    const eid = Q().get("e");
    const url = `${location.origin}/live?${eid ? `e=${eid}&` : ""}follow=${uids.join(",")}&g=${g}`;
    navigator.clipboard.writeText(url).then(() => toast(`${glyph("link")} Link copied. Opening it follows your ${esc(GROUPS[g])} (${uids.length}) on another phone.`))
      .catch(() => prompt("Copy this link", url));
    return;
  }
  const f = e.target.closest("[data-follow]");
  if (f) {
    const uid = Number(f.getAttribute("data-follow"));
    if (isFollowed(uid)) unfollow(uid); else follow(uid, f.getAttribute("data-name"));
    rerender();
    return;
  }
});

// ---------------------------------------------------------------------------------------
// event state + polling
const EV = { id: null, data: null, done: new Set(), model: null, fetched: 0, loading: false, error: null,
  odds: new Map(), oddsBusy: false, decks: {}, deckState: "idle", deckDone: 0, deckTotal: 0, siblings: null, paper: null, pk: null, prevStandings: null };
let pollTimer = null;

async function openEvent(id) {
  if (EV.id === id && EV.data) return;
  Object.assign(EV, { id, data: null, done: new Set(), model: null, fetched: 0, error: null, odds: new Map(), oddsFailed: null, decks: {},
    deckState: "idle", deckDone: 0, deckTotal: 0, siblings: null, paper: null, pk: null, prevStandings: null });
  await refreshEvent(true);
}

async function refreshEvent(first = false) {
  // `loading` holds the id being loaded, not a flag: with a flag, opening event B while A's
  // load was in flight returned early, A's load then bailed on the id check, and B sat on
  // "Loading event…" for good (no poll either, since B had no data yet).
  if (!EV.id || EV.loading === EV.id) return;
  const id = EV.id;
  EV.loading = id;
  try {
    const d = await getJSON(`/event/${id}`);
    if (EV.id !== id) return;
    const data = EV.data || { event: null, regs: [], rounds: {} };
    data.event = d.event; data.regs = d.regs; data.fetched = d.fetched; data.replay = d.replay;
    // Rounds: fetch every paired round we do not hold as finished. A finished round is final
    // (the Worker caches it for an hour), so each poll only costs the event + the live round.
    const want = E.roundsToFetch(d.event).filter(rid => !EV.done.has(rid));
    const got = await Promise.all(want.map(rid => getJSON(`/round/${rid}`).catch(() => null)));
    if (EV.id !== id) return;
    const status = new Map();
    for (const ph of d.event.phases) for (const r of ph.rounds) status.set(r.id, r.status);
    want.forEach((rid, i) => {
      const r = got[i];
      if (!r) return;
      data.rounds[rid] = r;
      if (status.get(rid) === "COMPLETE" && r.total > 0 && r.reported === r.total) EV.done.add(rid);
    });
    EV.data = data;
    EV.error = null;
    rememberEvent(d.event);
    const before = EV.model;
    EV.model = E.buildModel({ event: data.event, regs: data.regs, rounds: data.rounds, decks: EV.decks });
    EV.fetched = Date.now();
    refreshFollowNames(EV.model);
    if (before) watchFollowed(before, EV.model);
    else primeSeen(EV.model);
    scheduleOdds();
    // New lists published since the last load (Day 2 opens them): pick them up too.
    if (EV.deckState === "done" && [...EV.model.players.values()].some(p => p.deck && !EV.decks[p.deck])) { EV.deckState = "idle"; loadDecks(); }
  } catch (e) {
    if (EV.id === id) EV.error = e.status === 404 ? "That event isn't on the Play Hub (or isn't public)." : "Couldn't reach the Play Hub just now. Retrying.";
  } finally {
    if (EV.loading === id) EV.loading = false;
  }
  if (EV.id === id) rerender();
}

function finished(ev) { return !!ev && (ev.lifecycle ? ev.lifecycle === "EVENT_FINISHED" : ev.display_status === "complete"); }
function startPolling() {
  clearInterval(pollTimer);
  pollTimer = setInterval(() => {
    // A hidden tab keeps polling only when alerts are on: that is what the notifications are
    // for (browsers slow hidden timers to about once a minute, which is fine for this).
    if ((document.visibilityState !== "visible" && !notifyOn()) || !EV.id || !EV.data || finished(EV.data.event)) return;
    refreshEvent();
  }, 30_000);
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && EV.id && EV.data && !finished(EV.data.event) && Date.now() - EV.fetched > 5000) refreshEvent();
});

// change toasts for followed players (pairing posted / result in)
function primeSeen(model) {
  const seen = store.get("seen", {});
  for (const f of follows) {
    const p = model.players.get(f.uid);
    if (!p) continue;
    const h = p.hist[p.hist.length - 1];
    if (h) seen[`${model.event.id}:${f.uid}`] = `${h.g}:${h.res}`;
  }
  const ld = lastDoneRound(model);
  if (ld) seen[`${model.event.id}:round`] = ld.g;
  store.set("seen", seen);
}
const lastDoneRound = m => [...m.rounds].reverse().find(r => r.matches && r.total > 0 && r.reported === r.total) || null;
// "Team 3-1-1 · Friends 1-1" for one round: each group's results, followed players only.
function groupLine(m, g) {
  const by = new Map();
  for (const f of follows) {
    const p = m.players.get(f.uid);
    const h = p && p.hist.find(x => x.g === g);
    if (!h || h.res === "P") continue;
    const k = f.g || "watch";
    const t = by.get(k) || { w: 0, l: 0, d: 0 };
    if (h.res === "W" || h.res === "B") t.w++; else if (h.res === "L") t.l++; else t.d++;
    by.set(k, t);
  }
  return Object.keys(GROUPS).filter(k => by.has(k)).map(k => { const t = by.get(k); return `${GROUPS[k]} ${t.w}-${t.l}${t.d ? "-" + t.d : ""}`; });
}
function watchFollowed(before, model) {
  const seen = store.get("seen", {});
  for (const f of follows) {
    const p = model.players.get(f.uid);
    if (!p) continue;
    const h = p.hist[p.hist.length - 1];
    if (!h) continue;
    const key = `${model.event.id}:${f.uid}`;
    const now = `${h.g}:${h.res}`;
    if (seen[key] === now) continue;
    const prev = seen[key];
    seen[key] = now;
    const rl = roundLabel(model, h.g);
    let msg;
    if (h.res === "P") msg = `${glyph("pairings")} ${rl}: <b>${esc(p.name)}</b> vs ${esc(h.oppName || "?")}${h.table != null ? ` · table ${h.table}` : ""}`;
    else if (prev && prev.startsWith(`${h.g}:`) || prev) msg = `${h.res === "W" || h.res === "B" ? "✓" : h.res === "L" ? "✗" : "•"} <b>${esc(p.name)}</b> ${esc(resText(h).toLowerCase())} ${esc(rl)}${h.oppName ? ` vs ${esc(h.oppName)}` : ""}`;
    if (!msg) continue;
    toast(msg, { onClick: () => openPlayer(p.uid) });
    if (notifyOn() && document.visibilityState !== "visible") {
      // Plain text: stripping tags alone left "&amp;" in names like "Tom & Jerry".
      try { new Notification("Packs.Ink live", { body: new DOMParser().parseFromString(msg, "text/html").body.textContent, icon: "/icon-192.png", tag: key }); } catch {}
    }
  }
  // A round just finished: one line per group ("Round 7 done · Team 3-1-1 · Friends 1-1").
  const ld = lastDoneRound(model), rk = `${model.event.id}:round`;
  if (ld && seen[rk] !== ld.g) {
    const had = seen[rk] != null;
    seen[rk] = ld.g;
    const parts = groupLine(model, ld.g);
    if (had && parts.length) {
      const msg = `${glyph("check")} ${esc(roundLabel(model, ld.g))} done · ${parts.map(esc).join(" · ")}`;
      toast(msg, { onClick: () => go({ e: model.event.id, t: "follow" }) });
      if (notifyOn() && document.visibilityState !== "visible") {
        try { new Notification("Packs.Ink live", { body: `${roundLabel(model, ld.g)} done · ${parts.join(" · ")}`, icon: "/icon-192.png", tag: rk }); } catch {}
      }
    }
  }
  store.set("seen", seen);
}

// ---------------------------------------------------------------------------------------
// cut odds in a worker
let oddsWorker = null, oddsSeq = 0;
const oddsWaiters = new Map();
function worker() {
  if (oddsWorker) return oddsWorker;
  oddsWorker = new Worker("/live/odds_worker.mjs", { type: "module" });
  oddsWorker.onmessage = e => { const w = oddsWaiters.get(e.data.id); if (w) { oddsWaiters.delete(e.data.id); w(e.data); } };
  // The module failed to load or crashed: answer every waiter, or "Simulating…" never ends.
  oddsWorker.onerror = () => {
    for (const w of oddsWaiters.values()) w({ ok: false });
    oddsWaiters.clear(); oddsWorker.terminate(); oddsWorker = null;
  };
  return oddsWorker;
}
function runOdds(opts) {
  return new Promise(res => {
    const id = ++oddsSeq;
    oddsWaiters.set(id, res);
    worker().postMessage({ id, data: { event: EV.data.event, regs: EV.data.regs, rounds: EV.data.rounds, decks: {} }, opts });
  });
}
const progressKey = m => m.rounds.map(r => `${r.g}:${r.reported}/${r.total}:${r.status}`).join("|");
function cutTargets(m) {
  const field = m.standings.length;
  const d2 = E.day2Rule(m);
  const set = new Set([m.cutSize, 8, 16, 32, 64, 128].filter(x => x && x < field));
  const list = [...set].sort((a, b) => a - b);
  const def = d2 && m.cutSize === 8 && field > 64 ? 32 : m.cutSize && m.cutSize < field ? m.cutSize : list.includes(8) ? 8 : list[0];
  return { list, def };
}
const swissOver = m => m.swissRounds.length > 0 && m.swissRounds.every(r => r.status === "COMPLETE") && m.swissRounds.length >= m.swissPlanned;
function currentTarget() {
  const m = EV.model; if (!m) return null;
  const { list, def } = cutTargets(m);
  const t = Number(Q().get("cut"));
  return list.includes(t) ? t : def;
}
async function scheduleOdds() {
  const m = EV.model;
  if (!m || !m.standings.length || swissOver(m)) return;
  const cut = currentTarget();
  if (!cut) return;
  const key = `${progressKey(m)}#${cut}`;
  if (EV.odds.has(key) || EV.oddsBusy || EV.oddsFailed === key) return;
  EV.oddsBusy = true;
  const sims = m.players.size > 800 ? 250 : 500;
  const out = await runOdds({ cut, sims, seed: 7 });
  EV.oddsBusy = false;
  // A failed run is not retried for the same state (it would fail the same way, in a loop);
  // the next reported result is a new state and tries again.
  if (!out.ok) { EV.oddsFailed = key; rerender(); return; }
  if (EV.model !== m && progressKey(EV.model) !== progressKey(m)) { if (EV.model) scheduleOdds(); return; }
  EV.odds.set(key, { cut, odds: new Map(out.odds || []), day2: out.day2 ? new Map(out.day2) : null, line: out.line || [], sims: out.sims, drawRate: out.drawRate });
  rerender();
  scheduleOdds(); // a newer poll may have landed while this ran
}
function oddsNow() {
  const m = EV.model; if (!m) return null;
  return EV.odds.get(`${progressKey(m)}#${currentTarget()}`) || [...EV.odds.values()].reverse().find(o => o.cut === currentTarget()) || null;
}

// ---------------------------------------------------------------------------------------
// decks (public once the phase that shows lists starts, or when the event ends)
const hasLists = m => [...m.players.values()].some(p => p.deck);
async function loadDecks() {
  const m = EV.model;
  if (!m || EV.deckState === "loading") return;
  const ids = [...new Set([...m.players.values()].map(p => p.deck).filter(Boolean))].filter(id => !EV.decks[id]);
  if (!ids.length) { EV.deckState = "done"; rerender(); return; }
  EV.deckState = "loading"; EV.deckTotal = ids.length + Object.keys(EV.decks).length; EV.deckDone = Object.keys(EV.decks).length;
  rerender();
  const id0 = EV.id;
  const chunks = [];
  for (let i = 0; i < ids.length; i += 30) chunks.push(ids.slice(i, i + 30));
  let k = 0;
  async function lane() {
    while (k < chunks.length) {
      const c = chunks[k++];
      try {
        const d = await getJSON(`/decks/${c.join(",")}`);
        if (EV.id !== id0) return;
        Object.assign(EV.decks, d.decks || {});
      } catch {}
      EV.deckDone = Object.keys(EV.decks).length;
      rerenderSoon();
    }
  }
  await Promise.all([lane(), lane(), lane()]);
  if (EV.id !== id0) return;
  EV.deckState = "done";
  EV.model = E.buildModel({ event: EV.data.event, regs: EV.data.regs, rounds: EV.data.rounds, decks: EV.decks });
  rerender();
}

// ---------------------------------------------------------------------------------------
// render
let renderQueued = false;
function rerenderSoon() { if (!renderQueued) { renderQueued = true; setTimeout(() => { renderQueued = false; rerender(); }, 400); } }
function rerender() {
  // Keep the search box (value + focus) and the scroll position across a data refresh.
  const a = document.activeElement;
  const focusId = a && a.id && a.tagName === "INPUT" ? a.id : null;
  const sel = focusId ? [a.selectionStart, a.selectionEnd] : null;
  const y = window.scrollY;
  render(true);
  if (focusId) { const el = document.getElementById(focusId); if (el) { el.focus(); try { el.setSelectionRange(...sel); } catch {} } }
  window.scrollTo(0, y);
}

function render(soft = false) {
  const q = Q();
  const app = $("#app");
  if (q.get("follow")) handleFollowLink(q);
  const nav = $("#nav");
  const navOff = () => { nav.classList.add("lv-hide"); document.body.classList.remove("lv-has-nav"); };
  if (q.get("player")) { stopPolling(); navOff(); return renderProfile(app, Number(q.get("player"))); }
  const id = Number(q.get("e"));
  if (!id) { stopPolling(); EV.id = null; navOff(); return q.get("v") === "season" ? renderSeason(app, q) : q.get("v") === "qualified" ? renderQualified(app, q) : renderHub(app, soft); }
  if (EV.id !== id) { navOff(); app.innerHTML = `<div class="lv-load">Loading event ${id}…</div>`; openEvent(id).then(() => startPolling()); return; }
  if (!EV.data) { app.innerHTML = EV.error ? eventError() : `<div class="lv-load">Loading event ${id}…</div>`; return; }
  renderEvent(app, q);
  // Back from a profile (which stops polling) lands here with the event already loaded.
  if (!pollTimer && !finished(EV.data.event)) startPolling();
  const p = Number(q.get("p"));
  const k = q.get("k");
  const pop = $(".lv-pop");
  if (p && EV.model && EV.model.players.has(p)) showPlayer(p, pop);
  else if (k && EV.model) showDeck(k, q.get("kb") === "arch" ? "arch" : "pair", pop);
  else if (pop) { pop.remove(); document.body.style.overflow = ""; }
}
function stopPolling() { clearInterval(pollTimer); pollTimer = null; }
function eventError() {
  return `<div class="lv-card"><div class="lv-err">${esc(EV.error)}</div><a class="lv-b" href="/live">← All events</a></div>`;
}
function handleFollowLink(q) {
  const uids = [...new Set(String(q.get("follow")).split(",").map(Number).filter(n => Number.isSafeInteger(n) && n > 0))].slice(0, 50);
  const g = GROUPS[q.get("g")] ? q.get("g") : "watch";
  const n1 = q.get("n");
  for (const k of ["follow", "g", "n"]) q.delete(k);
  history.replaceState(null, "", "/live" + (q.toString() ? "?" + q : ""));
  const fresh = uids.filter(u => !isFollowed(u));
  if (!fresh.length) return;
  const nameOf = u => (EV.model && EV.model.players.get(u) || {}).name || (uids.length === 1 ? n1 : null) || null;
  for (const u of fresh) follow(u, nameOf(u), g);
  toast(fresh.length === 1 ? `Following <b>${esc(nameOf(fresh[0]) || "this player")}</b>${g !== "watch" ? ` in ${esc(GROUPS[g])}` : ""}. They get a tile on every event page they play.`
    : `Following ${fresh.length} players in ${esc(GROUPS[g])}. Names fill in as they show up in events.`,
    { action: { label: "Undo", run: () => { for (const u of fresh) unfollow(u); rerender(); } } });
}

// ---------- hub ----------
const HUB = { now: null, upcoming: null, recent: null, search: null, searchQ: "", players: null, playersQ: "", profilesOn: null };
function renderHub(app, soft) {
  if (!soft || !app.querySelector("#hubQ")) {
    app.innerHTML = `
    ${modeSwitch("live")}
    <header class="lv-hero">
      <span class="lv-tag">Live events</span>
      <h2 class="lv-ev-t">Track any Lorcana event</h2>
      <div class="lv-ev-s">A DLC, a CCQ, a Set Championship or your Friday night: pairings, standings with the Play Hub's exact tiebreakers, cut odds, the meta and matchups, worked out live from the round results.</div>
      <form class="lv-row" id="hubForm" autocomplete="off" style="margin-top:16px">
        <input class="lv-input" id="hubQ" placeholder="Paste a Play Hub event link or ID, or search by event or store name" value="${esc(HUB.searchQ)}" aria-label="Event link, ID or name">
        <button class="lv-b on" type="submit">Go</button>
      </form>
      <div id="hubSearch"></div>
    </header>
    <div class="lv-grid">
      <div class="lv-stack">
        <div class="lv-card" id="hubNow"><h2>Live now</h2><div class="lv-load">Loading…</div></div>
        <div class="lv-card" id="hubRecentViewed"></div>
      </div>
      <div class="lv-stack">
        <div class="lv-card" id="hubFollows"></div>
        <div class="lv-card" id="hubUp"><h2>Coming up</h2><div class="lv-load">Loading…</div></div>
        <div class="lv-card" id="hubRecent"><h2>Recent big events</h2><div class="lv-load">Loading…</div></div>
      </div>
    </div>`;
    $("#hubForm").addEventListener("submit", e => { e.preventDefault(); hubSubmit($("#hubQ").value); });
    if (!HUB.now) getJSON("/now").then(d => { HUB.now = d.events; fillHub(); }).catch(() => { HUB.now = []; fillHub(); });
    if (!HUB.upcoming) getJSON("/upcoming").then(d => { HUB.upcoming = d.events; fillHub(); }).catch(() => { HUB.upcoming = []; fillHub(); });
    if (!HUB.recent) getJSON("/recent").then(d => { HUB.recent = d.events; fillHub(); }).catch(() => { HUB.recent = []; fillHub(); });
    if (HUB.profilesOn == null) getJSON("/players?q=zz_probe").then(() => { HUB.profilesOn = true; fillHub(); }).catch(e => { HUB.profilesOn = e.status !== 404 && e.status !== 501; fillHub(); });
  }
  fillHub();
}
function evRow(e, { showStatus = false } = {}) {
  const when = e.start ? fmtDate(e.start) : "";
  const where = [e.store, e.city, e.country].filter(Boolean).join(" · ");
  const players = e.players > 1 ? `${fmtN(e.players)} players` : "";
  return `<li class="tap lv-evrow"><a href="${href({ e: e.id })}" style="display:flex;gap:10px;align-items:center;color:inherit;text-decoration:none;width:100%;min-width:0">
    <span class="grow"><b>${esc(e.name)}</b><span class="lv-sub">${esc([when, where].filter(Boolean).join(" · "))}</span></span>
    <span class="lv-sub" style="text-align:right;white-space:nowrap">${esc(players)}${showStatus && e.status ? `<br>${esc(e.status === "inProgress" ? "live" : e.status)}` : ""}</span></a></li>`;
}
function fillHub() {
  const now = $("#hubNow"); if (!now) return;
  now.innerHTML = `<h2>Live now</h2>${HUB.now == null ? `<div class="lv-load">Loading…</div>` : HUB.now.length
    ? `<ul class="lv-list">${HUB.now.slice(0, 25).map(e => evRow(e)).join("")}</ul>${HUB.now.length > 25 ? `<div class="lv-note">${HUB.now.length - 25} more running. Search above to find one.</div>` : ""}`
    : `<div class="lv-empty">Nothing big is running right now. Paste any event link above to follow it.</div>`}`;
  $("#hubUp").innerHTML = `<h2>Coming up</h2>${HUB.upcoming == null ? `<div class="lv-load">Loading…</div>` : HUB.upcoming.length
    ? `<ul class="lv-list">${HUB.upcoming.slice(0, 15).map(e => evRow(e)).join("")}</ul>` : `<div class="lv-empty">No big events in the next three weeks yet.</div>`}`;
  $("#hubRecent").innerHTML = `<h2>Recent big events</h2>${HUB.recent == null ? `<div class="lv-load">Loading…</div>` : HUB.recent.length
    ? `<ul class="lv-list">${HUB.recent.slice(0, 15).map(e => evRow(e)).join("")}</ul>` : `<div class="lv-empty">Nothing in the last two weeks.</div>`}`;
  const viewed = store.get("recent", []);
  $("#hubRecentViewed").innerHTML = viewed.length ? `<h2>You opened</h2><ul class="lv-list">${viewed.map(e => evRow({ ...e, store: e.store })).join("")}</ul>` : "";
  $("#hubRecentViewed").classList.toggle("lv-hide", !viewed.length);
  $("#hubFollows").innerHTML = `<h2>Players you follow</h2>${follows.length
    ? `<ul class="lv-list">${follows.map(f => `<li><span class="lv-av">${esc(initials(f.name))}</span><span class="grow"><b>${esc(f.name)}</b>
      ${HUB.profilesOn ? `<a class="lv-sub" href="${href({ player: f.uid })}" style="margin-left:6px">profile</a>` : ""}</span>
      <button class="lv-b" data-share="${f.uid}" data-name="${esc(f.name)}" title="Copy a link that follows this player">Share</button>
      <button class="lv-b" data-follow="${f.uid}" title="Stop following">✕</button></li>`).join("")}</ul>
      <div class="lv-note">Followed players get a tile and alerts on every event page they play, and stand out in pairings and standings. Saved on this device only.</div>`
    : `<div class="lv-empty">Open an event and tap ☆ on any player to follow them. Their table, result and cut chances then sit at the top of every event they play.</div>`}
    ${HUB.profilesOn ? `<form class="lv-row" id="plForm" style="margin-top:10px" autocomplete="off"><input class="lv-input" id="plQ" placeholder="Find a player (competitive events)" value="${esc(HUB.playersQ)}"><button class="lv-b">Find</button></form><div id="plRes">${playersResult()}</div>` : ""}`;
  const pf = $("#plForm");
  if (pf) pf.addEventListener("submit", async e => {
    e.preventDefault();
    const q = $("#plQ").value.trim(); HUB.playersQ = q;
    if (q.length < 2) return;
    HUB.players = "loading"; fillHub();
    let res; try { res = (await getJSON(`/players?q=${encodeURIComponent(q)}`)).players || []; } catch { res = []; }
    if (HUB.playersQ !== q) return; // a newer search was typed while this one was out
    HUB.players = res; fillHub();
  });
  $("#hubSearch").innerHTML = HUB.search == null ? "" : HUB.search === "loading" ? `<div class="lv-load">Searching…</div>`
    : HUB.search.length ? `<ul class="lv-list" style="margin-top:8px">${HUB.search.map(e => evRow(e, { showStatus: true })).join("")}</ul>`
    : `<div class="lv-empty">No events match. Try the store's name, or paste the event's link from the Play Hub.</div>`;
}
function playersResult() {
  if (HUB.players == null) return "";
  if (HUB.players === "loading") return `<div class="lv-load">Searching…</div>`;
  if (!HUB.players.length) return `<div class="lv-empty">Nobody by that name in competitive events.</div>`;
  return `<ul class="lv-list">${HUB.players.map(p => `<li class="tap"><a href="${href({ player: p.uid })}" style="display:flex;gap:8px;width:100%;color:inherit;text-decoration:none">
    <span class="grow"><b>${esc(p.handle)}</b></span><span class="lv-sub">${fmtN(p.events)} events · last ${esc(String(p.last_seen || "").slice(0, 10))}</span></a></li>`).join("")}</ul>`;
}
document.addEventListener("click", async e => {
  const b = e.target.closest("[data-share]");
  if (!b) return;
  const uid = b.getAttribute("data-share"), name = b.getAttribute("data-name") || "";
  const eid = Q().get("e");
  const url = `${location.origin}/live?${eid ? `e=${eid}&` : ""}follow=${uid}${name ? `&n=${encodeURIComponent(name)}` : ""}`;
  try {
    if (navigator.share && matchMedia("(pointer: coarse)").matches) await navigator.share({ title: `Follow ${name} live`, url });
    else { await navigator.clipboard.writeText(url); toast(`${glyph("link")} Link copied. Opening it follows ${esc(name)}.`); }
  } catch {}
});
async function hubSubmit(v) {
  v = v.trim(); HUB.searchQ = v;
  const m = v.match(/events\/(\d{4,9})/) || v.match(/^(\d{4,9})$/);
  if (m) return go({ e: m[1] });
  if (v.length < 3) { HUB.search = []; return fillHub(); }
  HUB.search = "loading"; fillHub();
  let res; try { res = (await getJSON(`/search?q=${encodeURIComponent(v)}`)).events; } catch { res = []; }
  if (HUB.searchQ !== v) return; // a slower, older search must not replace a newer one
  HUB.search = res; fillHub();
}

// ---------- event ----------
function roundLabel(m, g) {
  const r = m.rounds.find(x => x.g === g);
  if (!r) return `Round ${g}`;
  if (r.type === "cut") return E.bracket(m).find(b => b.g === g)?.label || `Top cut ${r.n}`;
  return `Round ${m.swissRounds.indexOf(r) + 1}`;
}
// A narrow column's label: "R7", "QF", "SF", "F", "Top 16".
const shortRound = l => l.replace(/^Round /, "R").replace(/^Quarterfinals$/, "QF").replace(/^Semifinals$/, "SF").replace(/^Final$/, "F");
const IDLE_MS = 4 * 36e5;
// The last sign of life is the later of the round clock and the event's own update stamp: a
// store can run the clock in round 1 and report five more rounds without it. Between phases
// (overnight before Day 2, the break before a cut) nothing is idle.
function idleSince(ev) {
  if (betweenPhases(ev.phases || [])) return null;
  const last = [ev.timer && ev.timer.end, ev.updated].filter(Boolean).sort().pop();
  return last && Date.now() - Date.parse(last) > IDLE_MS ? last : null;
}
function statusLine(m) {
  const ev = m.event;
  // "Finished", not "Final": a running bracket's last round is labelled "Final" too.
  if (finished(ev)) return { live: false, text: "Finished" };
  const r = m.current;
  if (!r) return { live: false, text: ev.start && Date.parse(ev.start) > Date.now() ? `Starts ${fmtDate(ev.start, ev.tz)} ${fmtTime(ev.start, ev.tz)}` : "Registration open" };
  const label = roundLabel(m, r.g);
  const swissN = m.swissRounds.indexOf(r) + 1;
  const of = r.type === "swiss" ? ` of ${m.swissPlanned}` : "";
  const d2 = E.day2Rule(m);
  const day = d2 && r.type === "swiss" ? (swissN <= d2.afterRound ? " · Day 1" : " · Day 2") : "";
  // Stores often never close an event: past 4 h since the round clock last ran, stop calling
  // it live (the green dot over a dead event was the silent failure here).
  const idle = idleSince(ev);
  if (idle) return { live: false, text: `${label}${of}${day}`, r, idle };
  const nextPh = betweenPhases(ev.phases || []) && (ev.phases || []).find(p => !/IN_PROGRESS|COMPLETE/.test(p.status || ""));
  if (nextPh) {
    const d2 = E.day2Rule(m) && nextPh.type === "swiss";
    return { live: false, text: d2 ? "Day 1 complete · Day 2 next" : nextPh.type === "cut" ? "Swiss complete · top cut next" : `${label}${of}${day} · next phase soon`, r };
  }
  return { live: true, text: `${label}${of}${day}`, r };
}
function clockHtml(ev) {
  const t = ev.timer || {};
  if (finished(ev) || !t.end) return "";
  return `<div style="text-align:right"><div class="lv-clock" data-clock="${esc(t.end)}" data-paused="${t.paused && !t.running ? 1 : 0}">–</div><div class="lv-sub">round clock</div></div>`;
}
setInterval(() => {
  for (const el of document.querySelectorAll("[data-clock]")) {
    if (el.getAttribute("data-paused") === "1") { el.textContent = "Paused"; continue; }
    const s = Math.round((Date.parse(el.getAttribute("data-clock")) - Date.now()) / 1000);
    el.textContent = s > 4 * 3600 ? "–" : s <= 0 ? "Time" : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  }
  for (const el of document.querySelectorAll("[data-ago]")) el.textContent = ago(el.getAttribute("data-ago"));
}, 1000);

function renderEvent(app, q) {
  const m = EV.model, ev = m.event;
  let t = q.get("t") || "overview";
  // Old links: Matchups and Decks were tabs of their own before they moved under Meta.
  const legacyView = { matchups: "mx", decks: "cards" }[t];
  if (legacyView) t = "meta";
  const tabs = navTabs(m);
  const tab = tabs.some(x => x[0] === t) || t === "weekend" ? t : "overview";
  const st = statusLine(m);
  const r = st.r;
  const prog = r && r.total ? r.reported / r.total : null;
  const where = [ev.store && ev.store.name, [ev.store && ev.store.city, ev.store && ev.store.state].filter(Boolean).join(", ")].filter(Boolean).join(" · ");
  const players = (EV.data.regs || []).length || ev.starting || m.standings.length;
  loadSiblings(m);
  loadPk(m);
  // Overview carries the full hero; every other tab gets a compact one so the pairings or
  // standings start near the top of a phone screen while the event is running.
  const compact = tab !== "overview" && tab !== "weekend";
  app.innerHTML = `
  <header class="lv-hero${compact ? " compact" : ""}">
    <div class="lv-hero-top">
      <span class="lv-live"><span class="lv-dot ${st.live ? "on" : finished(ev) ? "" : "ok"}"></span>${esc(st.text)}</span>
      ${r && r.total && !finished(ev) ? `<span>${fmtN(r.reported)} / ${fmtN(r.total)} reported</span>` : ""}
      <span class="lv-sp"></span>
      <span class="lv-sub">updated <span data-ago="${esc(EV.data.fetched)}">${esc(ago(EV.data.fetched))}</span>${EV.loading ? " · refreshing…" : ""}</span>
      ${EV.data.replay ? `<span class="lv-pill gold">replay</span>` : ""}
    </div>
    <div class="lv-hero-main">
      <div>
        <span class="lv-tag">${esc(eventTag(ev))}</span>
        <h2 class="lv-ev-t">${esc(shortTitle(ev))}</h2>
        <div class="lv-ev-s">${esc([fmtDate(ev.start, ev.tz), where, ev.format, players ? `${fmtN(players)} registered` : ""].filter(Boolean).join(" · "))}</div>
      </div>
      ${st.idle ? "" : clockHtml(ev)}
    </div>
    ${st.idle ? `<div class="lv-ev-s lv-muted" style="margin-top:8px">No round clock or Play Hub update since ${esc(fmtDate(st.idle, ev.tz))}, ${esc(fmtTime(st.idle, ev.tz))}. The store may have finished without closing the event.</div>` : ""}
    ${weekendChips(m, tab)}
    <div class="lv-hero-links"><a href="https://tcg.ravensburgerplay.com/events/${ev.id}" target="_blank" rel="noopener">Play Hub ${glyph("ext", "0.85em")}</a>
      <a href="#" id="btnCsv">Standings CSV</a><a href="#" id="btnLink">Copy link</a></div>
    ${EV.error ? `<div class="lv-err">${esc(EV.error)}</div>` : ""}
    ${prog != null && st.live ? `<div class="lv-prog" title="${r.reported} of ${r.total} tables reported"><i style="width:${(prog * 100).toFixed(1)}%"></i></div>` : ""}
  </header>
  <div id="tab">${TAB_RENDER[tab](m, q, legacyView)}</div>`;
  renderNav(m, tabs, tab);
  wireEvent(app, m, tab);
}

// The event's sections. Matchups and Decks live under Meta; Top cut only when there is one.
function navTabs(m) {
  return [["overview", "Event"], ["pairings", "Pairings"], ["follow", "Following"], ["standings", "Standings"], ["meta", "Meta"], ["top", "Top cut"]]
    .filter(([k]) => k !== "top" || m.cutRounds.length || (m.cutSize && swissOver(m)));
}
function renderNav(m, tabs, tab) {
  const nav = $("#nav");
  const ev = m.event;
  const liveRound = m.current && m.current.status !== "COMPLETE" && statusLine(m).live;
  const mine = follows.filter(f => m.players.has(f.uid)).length;
  nav.innerHTML = `<a class="lv-nav-brand" href="/live" title="All events"><img src="/Logos/packs-ink-logo-sm.png" alt="All events"></a>` + tabs.map(([k, l]) => {
    const h = href({ e: ev.id, t: k === "overview" ? null : k, cut: Q().get("cut") });
    if (k === "follow") return `<a href="${h}" class="orb ${k === tab ? "on" : ""}" data-keep aria-label="${l}"><span class="o">${svgIcon(k)}</span>${mine ? `<span class="c">${mine}</span>` : ""}${l}</a>`;
    return `<a href="${h}" class="${k === tab ? "on" : ""}" ${k === tab ? 'aria-current="page"' : ""}>${svgIcon(k)}${k === "pairings" && liveRound ? `<span class="nd"></span>` : ""}${l}</a>`;
  }).join("");
  nav.classList.remove("lv-hide");
  document.body.classList.add("lv-has-nav");
}

// The rest of the weekend at the same store (side events, CCQ, the other main event).
// Decklists Packs.Ink holds for this event (live/pklists.mjs: the inkDecks import and uploads),
// for players whose list the Play Hub keeps private. Loaded once per event open.
function loadPk(m) {
  if (EV.pk != null) return;
  const ev = m.event, date = String(ev.start || "").slice(0, 10);
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || Date.parse(ev.start) > Date.now()) { EV.pk = "none"; return; }
  EV.pk = "loading";
  const id = EV.id;
  getJSON(`/pklists?date=${date}`)
    .then(d => {
      if (EV.id !== id) return;
      const regs = EV.data.regs || [];
      const t = pickTournament(d && d.tournaments, { name: `${ev.name} ${(ev.store && ev.store.city) || ""}`, start: ev.start, players: ev.starting || regs.length });
      EV.pk = t ? { t, byUid: matchPlayers(regs.map(r => ({ uid: r[0], name: r[1] })), t.rows) } : "none";
      if (t && EV.pk.byUid.size) rerender();
    })
    .catch(() => { if (EV.id === id) EV.pk = "none"; });
}
const pkRow = uid => (EV.pk && EV.pk.byUid && EV.pk.byUid.get(uid)) || null;
// The pair from a Packs.Ink list, as the engine keys it ("amber-steel"), when the Play Hub hid it.
const pkPair = uid => { const r = pkRow(uid); return r && r.inks.length === 2 ? [...r.inks].sort().join("-") : null; };

function loadSiblings(m) {
  const ev = m.event;
  const storeName = ev.store && ev.store.name;
  if (EV.siblings != null || !storeName || storeName.length < 3) return;
  EV.siblings = "loading";
  const d = ev.start ? new Date(ev.start) : new Date();
  const from = new Date(d.getTime() - 2 * 864e5).toISOString().slice(0, 10);
  const to = new Date(d.getTime() + 3 * 864e5).toISOString().slice(0, 10);
  const qn = storeName.replace(/[^\p{L}\p{N} .,'&()\-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 60);
  getJSON(`/search?q=${encodeURIComponent(qn)}&from=${from}&to=${to}`)
    // Only if the page still shows this event: a late answer for A must not land on B.
    .then(d => { if (EV.id !== ev.id) return; EV.siblings = (d.events || []).filter(x => x.id !== ev.id && (!x.store_id || !ev.store.id || x.store_id === ev.store.id)); rerender(); })
    .catch(() => { if (EV.id === ev.id) EV.siblings = []; });
}
// Paper results from Packs.Ink's Tournaments data for the weeks before this event (live/paper.mjs).
function loadPaper(m) {
  if (EV.paper != null) return;
  const pq = paperQueryFor(m.event);
  if (!pq) { EV.paper = "none"; return; }
  EV.paper = "loading";
  const id = m.event.id;
  getJSON(`/paper?f=${pq.f}&before=${pq.before}`)
    .then(d => { if (EV.id !== id) return; EV.paper = d && d.pairs ? d : "none"; rerender(); })
    .catch(() => { if (EV.id === id) EV.paper = "none"; });
}
const trendArrow = x => x == null || Math.abs(x) < 0.02 ? `<span class="lv-muted">–</span>` : x > 0 ? `<span class="lv-w">▲ ${Math.round(x * 100)}</span>` : `<span class="lv-l">▼ ${Math.round(-x * 100)}</span>`;
function goingIn(m, t) {
  loadPaper(m);
  const d = EV.paper;
  if (d === "loading" || d == null) return `<div class="lv-card"><h2>Going in</h2><div class="lv-empty">Loading paper results…</div></div>`;
  if (d === "none" || !d.top8) return "";
  const here = new Map(), field = t.known || 1;
  for (const r of t.rows) { const k = r.key.split("|")[0]; here.set(k, (here.get(k) || 0) + r.players); }
  const rows = d.pairs.slice(0, 12);
  const max = Math.max(...rows.map(r => r.share));
  const fmtD = s => new Date(s + "T12:00:00Z").toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return `<div class="lv-card"><h2>Going in<span class="lv-hs">paper results ${fmtD(d.from)} – ${fmtD(d.before)}</span></h2>
    <div class="lv-tw"><table class="lv-t"><thead><tr><th>Ink pair</th><th style="min-width:80px">Top 8 share</th><th class="n" title="Change in Top 8 share, last 3 weeks vs the 3 before (points)">Trend</th><th class="n">Wins</th><th class="n lv-hide-s" title="Top 8 share ÷ field share, from the events that list their whole field">Conversion</th><th class="n">Here</th></tr></thead>
    <tbody>${rows.map(r => {
      const h = here.get(r.key) || 0;
      return `<tr${h ? ` class="tap" data-deck="${esc(r.key)}" data-by="pair"` : ""}><td><span class="lv-pair">${inks(r.key)} ${esc(E.pairLabel(r.key))}</span></td>
        <td><div class="lv-bar"><i style="width:${(r.share / max * 100).toFixed(1)}%;background:${INK_COLOR[r.key.split("-")[0]] || "var(--accent)"}"></i></div><span class="lv-sub">${pct(r.share, 1)} · ${r.top8}</span></td>
        <td class="n">${trendArrow(r.trend)}</td><td class="n">${r.wins || ""}</td>
        <td class="n lv-hide-s ${r.conv == null ? "lv-muted" : r.conv >= 1.15 ? "lv-w" : r.conv < 0.85 ? "lv-l" : ""}">${r.conv == null ? "–" : r.conv.toFixed(2) + "×"}</td>
        <td class="n">${h ? pct(h / field, 1) : "–"}</td></tr>`;
    }).join("")}</tbody></table></div>
    <div class="lv-note">${fmtN(d.top8)} Top 8 finishes from ${fmtN(d.events)} ${esc(d.f === "infinity" ? "Infinity" : "Core")} events on the Packs.Ink Tournaments page in the ${d.weeks} weeks before this event. Trend: Top 8 share in the last 3 weeks minus the 3 before, in points. Conversion: Top 8 share ÷ field share, from the ${d.fullEvents} event${d.fullEvents === 1 ? "" : "s"} listing the whole field (${fmtN(d.fieldPlayers)} players), shown when a pair had 20+ players there. Here: this event's field share.</div></div>`;
}
const isMainish = x => /main event|\bccq\b|championship qualifier/i.test(x.name || "");
function sibShort(x) {
  const n = String(x.name || "");
  const day = (n.match(/\b(fri|sat|sun|mon|thu)[a-z]*\b/i) || [])[1];
  const num = (n.match(/main event\s*(\d)/i) || [])[1];
  if (/\bccq\b|championship qualifier/i.test(n)) return "CCQ";
  if (/main event/i.test(n)) return `Main ${num || ""}`.trim() + (day && !num ? ` · ${day[0].toUpperCase()}${day.slice(1, 3).toLowerCase()}` : "");
  return shortTitle(x);
}
function weekendChips(m, tab) {
  const sib = Array.isArray(EV.siblings) ? EV.siblings : [];
  if (!sib.length) return "";
  const ev = m.event;
  const mains = [...sib.filter(isMainish), { id: ev.id, name: ev.name, start: ev.start, self: true }]
    .filter(x => x.self || isMainish(x)).sort((a, b) => String(a.start).localeCompare(String(b.start)));
  const sides = sib.filter(x => !isMainish(x));
  const live = x => x.status === "inProgress" && isRunning(x);
  return `<nav class="lv-wk" aria-label="This weekend">${mains.length > 1 || isMainish(ev) ? mains.map(x => `<a href="${href({ e: x.id })}" class="${x.self && tab !== "weekend" ? "on" : ""}">${!x.self && live(x) ? `<span class="lv-dot on"></span>` : ""}${esc(sibShort(x))}</a>`).join("") : ""}
    ${sides.length ? `<a href="${href({ e: ev.id, t: "weekend" })}" class="${tab === "weekend" ? "on" : ""}">${sides.some(live) ? `<span class="lv-dot on"></span>` : ""}Side events · ${sides.length}</a>` : ""}</nav>`;
}

function wireEvent(app, m, tab) {
  $("#btnCsv").addEventListener("click", e => { e.preventDefault(); downloadCsv(m); });
  $("#btnLink").addEventListener("click", async e => { e.preventDefault(); try { await navigator.clipboard.writeText(location.href); toast(`${glyph("link")} Link copied.`); } catch {} });
  for (const b of app.querySelectorAll("[data-cut]")) b.addEventListener("click", () => {
    const qq = cur(); qq.cut = b.getAttribute("data-cut"); go(qq, { replace: true, keepScroll: true }); scheduleOdds();
  });
  const s = $("#stQ"); if (s) s.addEventListener("input", () => { STATE.stQ = s.value; STATE.stShow = 100; rerenderSoonFast(); });
  const ps = $("#prQ"); if (ps) ps.addEventListener("input", () => { STATE.prQ = ps.value; STATE.prShow = 120; rerenderSoonFast(); });
  const cs = $("#cdQ"); if (cs) cs.addEventListener("input", () => { STATE.cdQ = cs.value; rerenderSoonFast(); });
  const fw = $("#fwQ"); if (fw) fw.addEventListener("input", () => { STATE.fwQ = fw.value; rerenderSoonFast(); });
  // Keep the selected round in view in the stepper.
  for (const stp of app.querySelectorAll(".lv-step")) { const on = stp.querySelector("a.on"); if (on) stp.scrollLeft = on.offsetLeft - stp.clientWidth / 2 + on.offsetWidth / 2; }
  for (const b of app.querySelectorAll("[data-set]")) b.addEventListener("click", () => {
    const [k, v] = b.getAttribute("data-set").split("=");
    STATE[k] = isNaN(Number(v)) ? v : Number(v);
    rerender();
  });
  for (const td of app.querySelectorAll("td[data-mu]")) td.addEventListener("click", () => {
    $("#muNote").innerHTML = td.getAttribute("data-mu");
  });
}
let fastQueued = false;
function rerenderSoonFast() { if (!fastQueued) { fastQueued = true; requestAnimationFrame(() => { fastQueued = false; rerender(); }); } }
const STATE = { aliveShow: 8, fwQ: "", fwG: "all", stQ: "", stShow: 100, prQ: "", prShow: 120, metaBy: "pair", mxBy: "pair", mxMin: 12, cdQ: "", cdSort: "decks", cdShow: 60 };

function downloadCsv(m) {
  const rows = [["rank", "player", "ink_pair", "archetype", "w", "l", "d", "points", "omw", "gw", "ogw", "dropped"]];
  for (const s of m.standings) {
    const p = m.players.get(s.uid);
    rows.push([s.rank, p.name, E.pairLabel(p.pair), p.archetype || "", s.w, s.l, s.d, s.pts, (s.omw * 100).toFixed(2), (s.gwp * 100).toFixed(2), (s.ogw * 100).toFixed(2), p.dropped ? "yes" : ""]);
  }
  const csv = rows.map(r => r.map(v => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v).join(",")).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  a.download = `standings_${m.event.id}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ---------- overview ----------
function playerStats(m, uid) { return m.standings.find(s => s.uid === uid) || null; }
function ptsByRound(p) {
  let pts = 0;
  const out = [];
  for (const h of p.hist) {
    if (h.type !== "swiss" || h.res === "P") continue;
    pts += h.res === "W" || h.res === "B" ? 3 : h.res === "D" ? 1 : 0;
    out.push(pts);
  }
  return out;
}
function day2State(m, p) {
  const d2 = E.day2Rule(m);
  if (!d2) return null;
  const s = playerStats(m, p.uid);
  if (p.hist.some(h => h.type === "swiss" && h.phase > 1)) return "in";
  const d1Done = m.swissRounds.slice(0, d2.afterRound).every(r => r.status === "COMPLETE") && m.swissRounds.length >= d2.afterRound;
  const lossesD1 = p.hist.filter(h => h.type === "swiss" && h.phase === 1 && (h.res === "L" || h.res === "D")).length;
  if (lossesD1 > d2.maxLosses) return "out";
  if (p.dropped) return "out";
  return d1Done ? "in" : s ? "alive" : null;
}
function tile(m, p, od) {
  const s = playerStats(m, p.uid);
  const last = p.hist[p.hist.length - 1];
  const now = last && last.res === "P";
  const rl = last ? roundLabel(m, last.g) : "";
  const d2s = day2State(m, p);
  const cutP = od && od.odds.get(p.uid);
  const d2P = od && od.day2 ? od.day2.get(p.uid) : null;
  const rings = [];
  if (d2s && !swissOver(m)) {
    if (d2s === "in") rings.push(`<span class="lv-pill green">Day 2 ✓</span>`);
    else if (d2s === "out") rings.push(`<span class="lv-pill">Out of Day 2</span>`);
    else rings.push(ring(d2P, "Day 2", { sub: "x-2 or better" }));
  }
  if (!swissOver(m) && od && !(d2s === "out")) rings.push(ring(cutP ?? 0, `Top ${od.cut}`));
  if (swissOver(m) && s) {
    const cut = m.cutSize || currentTarget();
    const run = m.cutRounds.some(r => r.matches && r.matches.length) ? cutState(m).get(p.uid) : null;
    rings.push(run ? `<span class="lv-pill ${run.cls || ""}">${esc(run.text)} · seed ${s.rank}</span>`
      : s.rank <= (cut || 0) ? `<span class="lv-pill gold">Top ${cut} · #${s.rank}</span>` : `<span class="lv-pill">#${s.rank} after Swiss</span>`);
  }
  const strip = p.hist.map(h => `<span class="${h.res}" title="${esc(roundLabel(m, h.g))}: ${esc(resText(h))}${h.oppName ? " vs " + esc(h.oppName) : ""}">${h.res === "P" ? "•" : h.res === "B" ? "B" : h.res}</span>`).join("");
  return `<div class="lv-tile ${now ? "now" : ""}" data-player="${p.uid}">
    <div class="lv-tile-h"><span class="lv-av">${esc(initials(p.name))}</span><span style="min-width:0;flex:1">${pname(p.uid, p.name, p.pair, { tap: false })}
      <div class="lv-sub">${esc([p.archetype ? archKeyLabel(`${p.pair}|${p.archetype}`) : E.pairLabel(p.pair), s ? `${E.recordStr(s)} · ${s.pts} pts · #${s.rank}` : "Registered"].filter(Boolean).join(" · "))}${p.dropped ? " · dropped" : ""}</div></span>
      ${spark(ptsByRound(p), { w: 64, h: 26 })}</div>
    <div class="lv-tile-m">${now ? `<span class="lv-pill gold">${last.table != null ? `Table ${last.table}` : "Paired"}</span> ${esc(rl)} vs <b>${esc(last.oppName || "?")}</b> ${inks(last.oppPair)}`
      : last ? `${esc(rl)}: <span class="${resClass(last.res)}">${esc(resText(last))}</span>${last.oppName ? ` vs ${esc(last.oppName)}` : ""}` : `<span class="lv-muted">Round 1 pairing shows here when it's posted.</span>`}</div>
    ${rings.length ? `<div class="lv-rings">${rings.join("")}</div>` : ""}
    ${p.hist.length ? `<div class="lv-strip">${strip}</div>` : ""}
  </div>`;
}

TAB_RENDER_init();
var TAB_RENDER;
function TAB_RENDER_init() {
  TAB_RENDER = { overview, pairings, follow: followTab, standings: standingsTab, meta: metaTab, top, weekend: weekendView };
}

function overview(m, q) {
  const od = oddsNow();
  const mine = follows.map(f => m.players.get(f.uid)).filter(Boolean);
  const st = m.standings;
  const field = st.filter(s => !m.players.get(s.uid).noShow).length;
  const und = E.undefeated(m);
  const drops = [...m.players.values()].filter(p => p.dropped).length;
  const { list, def } = cutTargets(m);
  const target = currentTarget();
  const line = E.cutLine(st, target);
  const d2 = E.day2Rule(m);
  const buckets = E.recordBuckets(m);
  const bmax = Math.max(1, ...buckets.map(b => b.n));
  const cur = m.current;
  const swissDone = swissOver(m);
  // cut-line card
  let cutCard = "";
  if (target && st.length > target) {
    const recAt = line ? st[target - 1] : null;
    const projected = od && od.line.length ? od.line.slice(0, 3).map(([pts, p]) => `<b>${pts}</b> pts <span class="lv-muted">${pctOdds(p)}</span>`).join(" · ") : "";
    const bubble = od ? st.map(s => ({ s, p: od.odds.get(s.uid) ?? 0 })).filter(x => x.p > 0.04 && x.p < 0.96).sort((a, b) => b.p - a.p).slice(0, 14) : [];
    cutCard = `<div class="lv-card"><h2>${swissDone ? `Top ${target} after the Swiss` : `Race for the Top ${target}`}<span class="lv-sp"></span>
      <span class="lv-chips">${list.map(c => `<button class="lv-b ${c === target ? "on" : ""}" data-cut="${c}">Top ${c}</button>`).join("")}</span></h2>
      ${line ? `<div>Line now: <b>${line.line} pts</b> (${esc(E.recordStr(recAt))}). ${line.above} above it, ${line.on} on ${line.line} for ${line.spotsOnLine} spot${line.spotsOnLine === 1 ? "" : "s"}.</div>` : ""}
      ${!swissDone ? (od ? `<div style="margin-top:6px">Projected final line: ${projected || "–"}</div>` : EV.oddsFailed ? `<div class="lv-note">The odds couldn't be worked out in this browser just now.</div>` : `<div class="lv-load" style="padding:8px 0">Simulating the rest of the Swiss…</div>`) : ""}
      ${bubble.length ? `<h2 class="lv-h2" style="margin-top:12px">On the bubble</h2><table class="lv-t"><tbody>${bubble.map(({ s, p }) => {
        const pl = m.players.get(s.uid);
        return `<tr class="tap ${isFollowed(s.uid) ? "me" : ""}" data-player="${s.uid}"><td class="n lv-muted">#${s.rank}</td><td class="lv-pl">${pname(s.uid, pl.name, pl.pair, { tap: false })}</td><td class="n">${esc(E.recordStr(s))}</td>
          <td style="width:35%"><div class="lv-bar"><i style="width:${(p * 100).toFixed(0)}%"></i></div></td><td class="n"><b>${pctOdds(p)}</b></td></tr>`;
      }).join("")}</tbody></table>` : ""}
      ${od ? `<div class="lv-note">${od.sims} simulated finishes of the rounds left: real pairings where posted, then players paired by points. Every match is a coin flip with draws at this event's rate (${pct(od.drawRate, 1)}); tiebreakers are worked out in every run${d2 ? "; Day 2 needs x-2 or better (draws count against)" : ""}.</div>` : ""}
    </div>`;
  }
  // prizes / invites: the usual DLC rules, labelled as such
  let invites = "";
  if (/\b(dlc|disney lorcana challenge)\b/i.test(m.event.name) && /main event/i.test(m.event.name) && d2) {
    const n = m.cutSize === 8 ? 32 : 8;
    const ties = m.cutSize === 8;
    const ln = E.cutLine(st, n);
    const count = ln ? (ties ? ln.above + ln.on : n) : null;
    invites = `<div class="lv-card"><h2>Championship invites</h2>
      <div>${ties ? `Top 32 plus everyone tied on points with 32nd` : `Top 8 after the Swiss (no ties)`}${swissDone && ln ? `: <b>${count}</b> invites (line ${ln.line} pts).` : `. The count fills in when the last Swiss round ends.`}</div>
      <div class="lv-note">The usual Disney Lorcana Challenge rule for this kind of main event. Check the official event page for the final word.</div></div>`;
  }
  const champ = E.champion(m);
  const cp = champ != null ? m.players.get(champ) : null;
  return `
  ${cp ? `<div class="lv-champ" data-player="${champ}"><span class="cup">${glyph("trophy", "1em")}</span>${av(cp.name, cp.pair, "lg")}<div style="min-width:0"><div class="k">Champion</div><div class="n">${esc(cp.name)}</div><div class="lv-ev-s">${inks(cp.pair || pkPair(cp.uid))} ${esc(deckOf(cp))}</div></div></div>` : ""}
  ${mine.length ? `<div class="lv-card"><h2>Your players<span class="lv-hs">${mine.length} followed · <a href="${href({ e: m.event.id, t: "follow" })}">manage</a></span></h2><div class="lv-tiles">${mine.map(p => tile(m, p, od)).join("")}</div></div>` : ""}
  <div class="lv-kpis" style="margin-bottom:13px">
    <div class="lv-kpi"><div class="lv-kpi-l">Played</div><div class="lv-kpi-v">${fmtN(field)}</div><div class="lv-kpi-n">${[st.length - field ? `${st.length - field} no-shows` : "", drops ? `${drops} dropped` : ""].filter(Boolean).join(" · ") || "&nbsp;"}</div></div>
    <div class="lv-kpi"><div class="lv-kpi-l">Round</div><div class="lv-kpi-v">${cur ? esc(roundLabel(m, cur.g).replace("Round ", "")) : "–"}</div><div class="lv-kpi-n">${m.swissPlanned ? `${m.swissPlanned} Swiss${m.cutSize ? ` + Top ${m.cutSize}` : ""}` : "&nbsp;"}</div></div>
    <div class="lv-kpi"><div class="lv-kpi-l">Undefeated</div><div class="lv-kpi-v">${fmtN(und.length)}</div><div class="lv-kpi-n">draws allowed</div></div>
    <div class="lv-kpi ${st[0] ? "tap" : ""}" ${st[0] ? `data-player="${st[0].uid}"` : ""}><div class="lv-kpi-l">${swissDone ? "Top seed" : "Leader"}</div><div class="lv-kpi-v" style="font-size:1.2rem">${st[0] ? esc(m.players.get(st[0].uid).name) : "–"}</div><div class="lv-kpi-n">${st[0] ? `${E.recordStr(st[0])} · ${st[0].pts} pts` : "&nbsp;"}</div></div>
  </div>
  <div class="lv-grid">
    <div class="lv-stack">
      ${cutCard}
      ${invites}
      ${d2 ? day2Card(m, d2, od) : ""}
    </div>
    <div class="lv-stack">
      <div class="lv-card"><h2>${m.cutRounds.some(r => r.matches && r.matches.length) ? "Final standings" : "Standings"}<a class="lv-hs" href="${href({ e: m.event.id, t: "standings" })}">All ${fmtN(st.length)} ›</a></h2>${miniStandings(m, 10)}</div>
      ${st.length ? `<div class="lv-card"><h2>Records ${cur && cur.status !== "COMPLETE" ? "now" : cur ? `after ${esc(roundLabel(m, cur.g).toLowerCase())}` : ""}</h2>
        <div class="lv-hist">${buckets.map(b => `<div><em>${fmtN(b.n)}</em><i style="height:${(b.n / bmax * 100).toFixed(1)}%;${b.losses >= 3 ? "opacity:.4" : b.losses === 2 ? "opacity:.65" : ""}"></i><span>${b.label}</span></div>`).join("")}</div>
        <div class="lv-note">By losses; draws are not losses here. Dropped players left out.</div></div>` : ""}
      ${und.length && und.length <= 24 ? `<div class="lv-card"><h2>Undefeated<span class="lv-hs">${und.length} · draws allowed</span></h2><ul class="lv-list">${und.map(s => { const p = m.players.get(s.uid); return `<li class="tap" data-player="${s.uid}">${who(s.uid, p.name, p.pair, esc(p.archetype || E.pairLabel(p.pair)))}<span class="grow"></span><b>${esc(E.recordStr(s))}</b></li>`; }).join("")}</ul></div>` : und.length ? undefeatedPairs(m, und) : ""}
    </div>
  </div>`;
}
function day2Card(m, d2, od) {
  const d1Rounds = m.swissRounds.slice(0, d2.afterRound);
  const d1Done = d1Rounds.length >= d2.afterRound && d1Rounds.every(r => r.status === "COMPLETE");
  const ps = [...m.players.values()].filter(p => !p.noShow && p.hist.length);
  const alive = ps.filter(p => day2State(m, p) === "alive" || day2State(m, p) === "in").length;
  const exp = od && od.day2 ? [...od.day2.values()].reduce((a, b) => a + b, 0) : null;
  return `<div class="lv-card"><h2>Day 2 · x-${d2.maxLosses} or better after round ${d2.afterRound}</h2>
    <div>${d1Done ? `<b>${fmtN(alive)}</b> made Day 2 (${pct(alive / Math.max(1, ps.length), 1)} of the field).`
      : `<b>${fmtN(alive)}</b> still alive.${exp != null ? ` About <b>${fmtN(Math.round(exp))}</b> expected to make it.` : ""}`}</div>
    <div class="lv-note">A draw counts against you: 5-2-1 is out, 6-2 is in.</div></div>`;
}
function undefeatedPairs(m, und) {
  const c = new Map();
  for (const s of und) { const p = m.players.get(s.uid); c.set(p.pair || "", (c.get(p.pair || "") || 0) + 1); }
  const rows = [...c].sort((a, b) => b[1] - a[1]);
  return `<div class="lv-card"><h2>Undefeated · ${und.length}</h2><ul class="lv-list">${rows.map(([k, n]) => `<li>${k ? `<span class="lv-pair">${inks(k)} ${esc(E.pairLabel(k))}</span>` : `<span class="lv-muted">Not posted</span>`}<span class="grow"></span><b>${n}</b></li>`).join("")}</ul></div>`;
}
function miniStandings(m, n) {
  if (!m.standings.length) return `<div class="lv-empty">Standings start after round 1 results come in.</div>`;
  const cutStarted = m.cutRounds.some(r => r.matches && r.matches.length);
  const stat = new Map(m.standings.map(s => [s.uid, s]));
  const runs = cutStarted ? cutState(m) : null;
  const rows = (cutStarted ? E.finalOrder(m).map(o => ({ s: stat.get(o.uid), place: o.place })) : m.standings.map(s => ({ s, place: s.rank }))).filter(x => x.s).slice(0, n);
  return `<table class="lv-t"><tbody>${rows.map(({ s, place }) => { const p = m.players.get(s.uid); const run = runs && runs.get(s.uid);
    return `<tr class="tap ${isFollowed(s.uid) ? "me" : ""}" data-player="${s.uid}"><td class="n rk">${place}</td><td class="lv-pl">${who(s.uid, p.name, p.pair, esc(run ? run.text : p.archetype || E.pairLabel(p.pair)))}</td><td class="n">${esc(E.recordStr(s))}</td><td class="n lv-muted">${s.pts}</td></tr>`; }).join("")}</tbody></table>`;
}
// The best-placed player on each ink pair, and whether that can still change.
function bestPairs(m) {
  const cutStarted = m.cutRounds.some(r => r.matches && r.matches.length);
  const stat = new Map(m.standings.map(s => [s.uid, s]));
  const swissDone = swissOver(m);
  const done = finished(m.event) || E.champion(m) != null;
  const inCut = new Set(cutStarted ? cutState(m).keys() : swissDone && m.cutSize ? m.standings.slice(0, m.cutSize).map(s => s.uid) : []);
  const pairCut = new Map();
  for (const u of inCut) { const p = m.players.get(u); if (p && p.pair) pairCut.set(p.pair, (pairCut.get(p.pair) || 0) + 1); }
  const seen = new Map();
  let unknown = 0;
  for (const o of E.finalOrder(m)) {
    const p = m.players.get(o.uid);
    if (!p || p.noShow) continue;
    if (!p.pair || !p.pair.includes("-")) { unknown++; continue; }
    if (seen.has(p.pair)) continue;
    const s = stat.get(o.uid);
    const state = !swissDone ? "Open" : !done && inCut.has(o.uid) && pairCut.get(p.pair) > 1 ? "Top cut decides" : "Locked";
    seen.set(p.pair, { pair: p.pair, uid: o.uid, name: p.name, place: o.place, record: s ? E.recordStr(s) : "", archetype: p.archetype, state });
  }
  return { rows: [...seen.values()], unknown, cutStarted, done: done || (swissDone && ![...seen.values()].some(b => b.state !== "Locked")) };
}

// The whole weekend at this store: every other Play Hub event there, by day, with its state.
function weekendView(m) {
  const ev = m.event;
  if (EV.siblings == null || EV.siblings === "loading") return `<div class="lv-load">Finding the rest of the weekend…</div>`;
  const all = [...EV.siblings, { id: ev.id, name: ev.name, start: ev.start, players: (EV.data.regs || []).length, status: finished(ev) ? "complete" : "inProgress", format: ev.format, self: true }]
    .sort((a, b) => String(a.start).localeCompare(String(b.start)));
  if (all.length < 2) return `<div class="lv-card"><div class="lv-empty">No other events at this store this weekend.</div></div>`;
  const state = x => x.self ? (finished(ev) ? ["Final", ""] : ["Live", "green"])
    : x.status === "complete" ? ["Final", ""] : x.status === "inProgress" ? (isRunning(x) ? ["Live", "green"] : ["Finished?", ""])
    : Date.parse(x.start) > Date.now() ? ["Later", "gold"] : ["Reg open", "gold"];
  const kind = x => /\bsealed\b/i.test(x.name) ? "Sealed" : /\bdraft\b/i.test(x.name) ? "Draft" : /infinity/i.test(x.name + " " + x.format) ? "Infinity"
    : /core/i.test(x.name + " " + x.format) ? "Core" : "Other";
  const byDay = new Map(), byKind = new Map();
  for (const x of all) {
    const d = fmtDate(x.start, ev.tz); if (!byDay.has(d)) byDay.set(d, []); byDay.get(d).push(x);
    byKind.set(kind(x), (byKind.get(kind(x)) || 0) + 1);
  }
  const liveN = all.filter(x => state(x)[0] === "Live").length;
  const kmax = Math.max(...byKind.values());
  return `<div class="lv-kpis">
      <div class="lv-kpi"><div class="lv-kpi-l">Events</div><div class="lv-kpi-v">${all.length}</div><div class="lv-kpi-n">${esc(ev.store.name)}</div></div>
      <div class="lv-kpi"><div class="lv-kpi-l">Live now</div><div class="lv-kpi-v">${liveN}</div><div class="lv-kpi-n">&nbsp;</div></div>
      <div class="lv-kpi"><div class="lv-kpi-l">Players</div><div class="lv-kpi-v">${fmtN(all.reduce((a, x) => a + (x.players > 1 ? x.players : 0), 0))}</div><div class="lv-kpi-n">entries across events</div></div>
    </div>
    <div class="lv-grid">
      <div>${[...byDay].map(([d, xs]) => `<div class="lv-card"><h2>${esc(d)}<span class="lv-hs">${xs.length} event${xs.length === 1 ? "" : "s"}</span></h2><ul class="lv-list">${xs.map(x => {
        const [s, c] = state(x);
        return `<li class="tap"><a href="${href({ e: x.id })}" style="display:flex;gap:12px;align-items:center;width:100%;color:inherit;text-decoration:none;min-width:0">
          <span class="lv-sub" style="width:62px;flex:none">${esc(fmtTime(x.start, ev.tz).replace(/\s[A-Z]{2,4}$/, ""))}</span>
          <span class="grow"><b style="display:block;overflow:hidden;text-overflow:ellipsis">${x.self ? "★ " : ""}${esc(x.name)}</b><span class="lv-sub">${esc([kind(x), x.players > 1 ? `${fmtN(x.players)} players` : ""].filter(Boolean).join(" · "))}</span></span>
          <span class="lv-pill ${c}">${s}</span><span class="chev">›</span></a></li>`;
      }).join("")}</ul></div>`).join("")}</div>
      <div><div class="lv-card"><h2>By format</h2>${[...byKind].sort((a, b) => b[1] - a[1]).map(([k, n]) => `<div class="lv-row" style="margin:9px 0"><span style="width:76px">${k}</span><div class="lv-bar" style="flex:1"><i style="width:${(n / kmax * 100).toFixed(0)}%"></i></div><b style="width:28px;text-align:right">${n}</b></div>`).join("")}
        <div class="lv-note">From the Play Hub's event list for ${esc(ev.store.name)}, two days either side. Tap any event for its live view. Formats are read from the event names.</div></div></div>
    </div>`;
}

// Meta, with its three views: the field, the matchup grid, and card-level stats from the lists.
function metaTab(m, q, legacy) {
  const v = legacy || q.get("v") || "field";
  const lists = hasLists(m) || (!finished(m.event) && m.event.phases.some(p => p.lists_shown));
  const views = [["field", "Field"], ["mx", "Matchups"], ...(lists ? [["cards", "Cards"]] : [])];
  const cv = views.some(x => x[0] === v) ? v : "field";
  return `<nav class="lv-seg" aria-label="Meta views">${views.map(([k, l]) => `<a href="${href({ e: m.event.id, t: "meta", v: k === "field" ? null : k, cut: Q().get("cut") })}" class="${k === cv ? "on" : ""}" data-keep>${l}</a>`).join("")}</nav>
    ${cv === "mx" ? matchups(m) : cv === "cards" ? decks(m) : meta(m)}`;
}

// ---------- round stepper ----------
// Rounds as a row of numbers: Swiss 1..N (a "Day 2" marker where it starts), then the cut.
const cutShort = l => ({ Quarterfinals: "QF", Semifinals: "SF", Final: "F" }[l] || l.replace(/^Top /, "T"));
function roundStepper(m, selG, tab, { swissOnly = false, final = false } = {}) {
  const d2 = E.day2Rule(m);
  const items = [];
  const planned = Math.max(m.swissPlanned || 0, m.swissRounds.length);
  const link = (r, text, title) => {
    const has = r && r.matches && r.matches.length;
    const cls = [r && r.status === "COMPLETE" ? "done" : has ? "live" : "", r && r.g === selG ? "on" : ""].join(" ").trim();
    return has ? `<a class="${cls}" href="${href({ e: m.event.id, t: tab, r: r.g, cut: Q().get("cut") })}" data-keep title="${esc(title)}">${esc(text)}</a>`
      : `<a class="${cls}" style="opacity:.35;pointer-events:none" aria-disabled="true" title="${esc(title)}: not paired yet">${esc(text)}</a>`;
  };
  for (let i = 0; i < planned; i++) {
    if (d2 && i === d2.afterRound) items.push(`<span class="day">Day 2</span>`);
    items.push(link(m.swissRounds[i], String(i + 1), `Round ${i + 1}`));
  }
  if (!swissOnly && m.cutRounds.length) {
    items.push(`<span class="day">Top ${m.cutSize || ""}</span>`);
    for (const r of m.cutRounds) items.push(link(r, cutShort(roundLabel(m, r.g)), roundLabel(m, r.g)));
  }
  if (final) items.push(`<a class="${selG == null ? "on" : "done"}" href="${href({ e: m.event.id, t: tab, cut: Q().get("cut") })}" data-keep>Final</a>`);
  return `<nav class="lv-step" aria-label="Rounds">${items.join("")}</nav>`;
}

// ---------- pairings ----------
function pairings(m, q) {
  const paired = m.rounds.filter(r => r.matches && r.matches.length);
  if (!paired.length) return `<div class="lv-card"><div class="lv-empty">Round 1 pairings aren't posted yet. They show here the moment the Play Hub has them.</div></div>`;
  const g = Number(q.get("r")) || (m.current && m.current.matches ? m.current.g : paired[paired.length - 1].g);
  const r = m.rounds.find(x => x.g === g && x.matches && x.matches.length) || paired[paired.length - 1];
  const before = E.standings(m, { through: r.g - 1 });
  const rec = new Map(before.map(s => [s.uid, s]));
  const qq = STATE.prQ.trim().toLowerCase();
  const pl = uid => m.players.get(uid);
  let rows = r.matches.map(mm => ({ mm, mine: isFollowed(mm[1]) || isFollowed(mm[4]) }));
  if (qq) rows = rows.filter(({ mm }) => String(mm[0]) === qq || (mm[2] || "").toLowerCase().includes(qq) || (mm[5] || "").toLowerCase().includes(qq));
  rows.sort((a, b) => (b.mine - a.mine) || ((b.mm[12] === "f") - (a.mm[12] === "f")) || ((a.mm[0] ?? 1e9) - (b.mm[0] ?? 1e9)));
  const shown = rows.slice(0, STATE.prShow);
  const recOf = uid => { const s = rec.get(uid); return s ? E.recordStr(s) : r.type === "swiss" && r.g === 1 ? "" : "0-0"; };
  const side = (uid, name, pair, won) => uid == null ? `<span class="lv-muted">—</span>` :
    `<span class="p ${won ? "win" : ""}" data-player="${uid}">${pname(uid, name, pl(uid) ? pl(uid).pair || pair : pair, { tap: false })}<div class="lv-sub">${esc(recOf(uid))}</div></span>`;
  const result = mm => {
    const [, , , , , , , res, gw, gl] = mm;
    if (res === "p") return `<span class="lv-muted">vs</span>`;
    if (res === "y") return `<span class="lv-w">Bye</span>`;
    if (res === "n") return `<span class="lv-l">No opp.</span>`;
    if (res === "x") return `<span class="lv-l">Double loss</span>`;
    if (res === "i") return `<span class="lv-d">ID</span>`;
    if (res === "d") return `<span class="lv-d">${gw}–${gl}<br>Draw</span>`;
    return res === "a" ? `${gw}–${gl}` : `${gl}–${gw}`;
  };
  return `${roundStepper(m, r.g, "pairings")}
  <div class="lv-card"><h2>${esc(roundLabel(m, r.g))}<span class="lv-hs">${r.status === "COMPLETE" ? "final" : `${pct(r.reported / Math.max(1, r.total))} reported`} · records are before this round</span></h2>
    <div class="lv-rep"><div><b>${fmtN(r.reported)}</b><span>Reported</span></div><div><b>${fmtN(r.total - r.reported)}</b><span>Left</span></div><div><b>${fmtN(r.total)}</b><span>Tables</span></div></div>
    <div class="lv-row" style="margin-bottom:8px"><input class="lv-input" id="prQ" placeholder="Search a player or table" value="${esc(STATE.prQ)}" aria-label="Search pairings"></div>
    ${rows.some(x => x.mm[12] === "f") ? `<div class="lv-sub" style="margin-bottom:4px">★ feature match</div>` : ""}
    ${shown.map(({ mm, mine }) => `<div class="lv-pr ${mine ? "me" : ""}"><span class="tb">${mm[12] === "f" ? "★" : ""}${mm[0] > 0 ? mm[0] : ""}</span>
      ${side(mm[1], mm[2], mm[3], mm[7] === "a" || mm[7] === "y")}<span class="rs">${result(mm)}</span><span class="b">${side(mm[4], mm[5], mm[6], mm[7] === "b")}</span></div>`).join("")}
    ${!rows.length ? `<div class="lv-empty">No tables match.</div>` : ""}
    ${rows.length > shown.length ? `<button class="lv-b" style="margin-top:12px" data-set="prShow=${STATE.prShow + 200}">Show more (${rows.length - shown.length} left)</button>` : ""}
  </div>`;
}

// ---------- standings ----------
function standingsTab(m, q) {
  if (!m.standings.length) return `<div class="lv-card"><div class="lv-empty">Standings start after round 1 results come in.</div></div>`;
  const swissG = m.swissRounds.filter(r => r.matches && r.matches.length).map(r => r.g);
  const latest = swissG[swissG.length - 1];
  const cutStarted = m.cutRounds.some(r => r.matches && r.matches.length);
  let selR = Number(q.get("r")) || null;
  if (selR && !swissG.includes(selR)) selR = null;
  const finalView = cutStarted && !selR;
  const past = !!selR && (selR !== latest || cutStarted);
  const st = past ? E.standings(m, { through: selR }) : m.standings;
  const stat = new Map(m.standings.map(s => [s.uid, s]));
  const od = past || finalView ? null : oddsNow();
  const target = currentTarget();
  const line = E.cutLine(st, target);
  const d2 = E.day2Rule(m);
  const qq = STATE.stQ.trim().toLowerCase();
  const cutN = m.cutSize || 0;
  const runs = finalView ? cutState(m) : null;
  let rows = finalView ? E.finalOrder(m).map(o => ({ s: stat.get(o.uid), place: o.place, seed: o.seed })).filter(x => x.s)
    : st.map(s => ({ s, place: s.rank, seed: null }));
  if (qq) rows = rows.filter(({ s }) => { const p = m.players.get(s.uid); return (p.name || "").toLowerCase().includes(qq) || E.pairLabel(p.pair).toLowerCase().includes(qq) || (p.archetype || "").toLowerCase().includes(qq); });
  const shown = rows.slice(0, STATE.stShow);
  const showOdds = od && !swissOver(m);
  const d1Open = !past && d2 && !m.swissRounds.slice(0, d2.afterRound).every(r => r.status === "COMPLETE");
  let lastD2 = null;
  if (d2 && !qq && !finalView) { const idx = st.findIndex(s => s.l + s.d > d2.maxLosses); if (idx > 0) lastD2 = st[idx - 1].uid; }
  const selRound = selR ? m.rounds.find(r => r.g === selR) : m.lastCompleteSwiss;
  const title = finalView ? "Final standings" : selR ? `After ${roundLabel(m, selR).toLowerCase()}` : m.current && m.current.status !== "COMPLETE" ? `Live · ${roundLabel(m, m.current.g).toLowerCase()} reporting` : `After ${roundLabel(m, (selRound || m.current || {}).g).toLowerCase()}`;
  const cols = 7 + (showOdds ? 1 : 0) + (d1Open && od && od.day2 ? 1 : 0);
  let body = "";
  shown.forEach(({ s, place, seed }, i) => {
    if (finalView && !qq && i === 0 && cutN) body += `<tr class="lv-sep"><td colspan="${cols}">Top ${cutN}</td></tr>`;
    if (finalView && !qq && cutN && place === cutN + 1) body += `<tr class="lv-sep"><td colspan="${cols}">After the Swiss</td></tr>`;
    const p = m.players.get(s.uid);
    const isLine = !qq && !finalView && target && s.rank === target;
    const cls = [isFollowed(s.uid) ? "me" : "", isLine ? "line" : s.uid === lastD2 && d1Open ? "line2" : "", "tap"].join(" ");
    const run = runs && runs.get(s.uid);
    const sub = [run ? run.text : "", finalView && seed ? `seed ${seed}` : "", p.archetype ? p.archetype : ""].filter(Boolean).join(" · ");
    body += `<tr class="${cls}" data-player="${s.uid}"><td class="n rk">${place}</td><td class="lv-pl">${who(s.uid, p.name, p.pair, esc(sub || E.pairLabel(p.pair)))}${p.dropped ? ` <span class="lv-pill">drop</span>` : ""}</td>
      <td class="n">${esc(E.recordStr(s))}</td><td class="n"><b>${s.pts}</b></td>
      <td class="n">${pct(s.omw, 1)}</td><td class="n lv-hide-s">${pct(s.gwp, 1)}</td><td class="n lv-hide-s">${pct(s.ogw, 1)}</td>
      ${showOdds ? `<td class="n">${pctOdds(od.odds.get(s.uid) ?? 0)}</td>` : ""}${d1Open && od && od.day2 ? `<td class="n">${pctOdds(od.day2.get(s.uid) ?? 0)}</td>` : ""}</tr>`;
  });
  return `${roundStepper(m, finalView ? null : selR || latest, "standings", { swissOnly: true, final: cutStarted })}
  <div class="lv-card"><h2>${esc(title)}<span class="lv-hs">${fmtN(rows.length)} players${finalView ? " · Swiss numbers shown" : ""}</span></h2>
    <div class="lv-row" style="margin-bottom:8px"><input class="lv-input" id="stQ" placeholder="Search a player, ink pair or deck" value="${esc(STATE.stQ)}" aria-label="Search standings">
      ${!finalView && !past && cutTargets(m).list.length ? `<span class="lv-chips lv-hide-s">${cutTargets(m).list.map(c => `<button class="lv-b ${c === target ? "on" : ""}" data-cut="${c}">Top ${c}</button>`).join("")}</span>` : ""}</div>
    <div class="lv-tw"><table class="lv-t">
      <thead><tr><th class="n">#</th><th>Player</th><th class="n">Record</th><th class="n">Pts</th><th class="n">OMW</th><th class="n lv-hide-s">GW</th><th class="n lv-hide-s">OGW</th>${showOdds ? `<th class="n">Top ${od.cut}</th>` : ""}${d1Open && od && od.day2 ? `<th class="n">Day 2</th>` : ""}</tr></thead>
      <tbody>${body}</tbody></table></div>
    ${rows.length > shown.length ? `<button class="lv-b" style="margin-top:12px" data-set="stShow=${STATE.stShow + 300}">Show more (${rows.length - shown.length} left)</button>` : ""}
    <div class="lv-note">${finalView ? `Final order: the top cut by how far each player got (ties broken by Swiss seed), then everyone else by Swiss standing. Record and tiebreakers are the Swiss numbers. Tap a round above for the standings after it.`
      : `Worked out from every reported result with the Play Hub's tiebreakers (match points, then OMW, game win %, OGW; percentages floored at 33%). The gold dashed line is the Top ${target || "cut"}${line ? ` (${line.line} pts now)` : ""}${lastD2 ? "; the dotted line is the last player inside Day 2 right now" : ""}.${past ? "" : " Rows update as tables report, so they can run ahead of the Play Hub's own standings page."}`}</div>
  </div>`;
}

// ---------- following ----------
// Standings ranks after round g (for "moved up 12"), cached per data version.
const RANKS = new Map();
function ranksAfter(m, g) {
  const k = `${progressKey(m)}#${g}`;
  if (!RANKS.has(k)) {
    RANKS.set(k, new Map(E.standings(m, { through: g }).map(s => [s.uid, s.rank])));
    if (RANKS.size > 6) RANKS.delete(RANKS.keys().next().value);
  }
  return RANKS.get(k);
}
// The latest round any of these players has a result in, and how each of them did.
function roundRecap(m, ps) {
  let g = 0;
  for (const p of ps) for (const h of p.hist) if (h.res !== "P" && h.g > g) g = h.g;
  if (!g) return "";
  const r = m.rounds.find(x => x.g === g);
  const swiss = r && r.type === "swiss";
  const after = swiss ? ranksAfter(m, g) : null, before = swiss && g > 1 ? ranksAfter(m, g - 1) : null;
  const parts = groupLine(m, g);
  const rows = ps.map(p => ({ p, h: p.hist.find(x => x.g === g) })).sort((a, b) => (after ? (after.get(a.p.uid) || 1e9) - (after.get(b.p.uid) || 1e9) : 0));
  return `<div class="lv-card"><h2>${esc(roundLabel(m, g))} recap<span class="lv-hs">${r && r.reported < r.total ? `${r.reported}/${r.total} reported · ` : ""}${parts.map(esc).join(" · ")}</span></h2><ul class="lv-list">
    ${rows.map(({ p, h }) => {
      const s = playerStats(m, p.uid);
      const a = after && after.get(p.uid), b = before && before.get(p.uid);
      const mv = a && b ? b - a : 0;
      return `<li class="tap" data-player="${p.uid}">${who(p.uid, p.name, p.pair, esc(`${GROUPS[groupOf(p.uid)]}${s ? ` · ${E.recordStr(s)}` : ""}`))}<span class="grow"></span>
        <span class="lv-sub lv-hide-s" style="max-width:34%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${h && h.oppName ? "vs " + esc(h.oppName) : ""}</span>
        <b class="${h ? resClass(h.res) : "lv-muted"}" style="min-width:70px;text-align:right">${h ? esc(resText(h)) : "–"}</b>
        <span class="lv-sub" style="min-width:64px;text-align:right">${a ? `#${a}` : ""}${mv ? ` <span class="${mv > 0 ? "lv-w" : "lv-l"}">${mv > 0 ? "▲" : "▼"}${Math.abs(mv)}</span>` : ""}</span></li>`;
    }).join("")}</ul></div>`;
}
function groupPicker(uid, name) {
  return `<div class="lv-seg lv-gp" role="group" aria-label="Group">${Object.entries(GROUPS).map(([k, l]) => `<button class="${isFollowed(uid) && groupOf(uid) === k ? "on" : ""}" data-group="${k}" data-uid="${uid}" data-name="${esc(name)}">${l}</button>`).join("")}</div>`;
}
function followTab(m) {
  const od = oddsNow();
  const fg = GROUPS[STATE.fwG] ? STATE.fwG : "all";
  const inGroup = f => fg === "all" || (f.g || "watch") === fg;
  const mine = follows.filter(inGroup).map(f => m.players.get(f.uid)).filter(Boolean);
  const qq = STATE.fwQ.trim().toLowerCase();
  const found = qq.length >= 2 ? [...m.players.values()].filter(p => (p.name || "").toLowerCase().includes(qq))
    .sort((a, b) => (playerStats(m, a.uid)?.rank || 1e9) - (playerStats(m, b.uid)?.rank || 1e9)) : [];
  const elsewhere = follows.filter(f => inGroup(f) && !m.players.has(f.uid));
  const counts = Object.fromEntries(Object.keys(GROUPS).map(k => [k, follows.filter(f => (f.g || "watch") === k).length]));
  const here = Object.fromEntries(Object.keys(GROUPS).map(k => [k, follows.filter(f => (f.g || "watch") === k && m.players.has(f.uid)).length]));
  return `<div class="lv-card"><h2>Your players<span class="lv-hs">saved on this device</span></h2>
    <div class="lv-seg" style="margin-bottom:12px"><button class="${fg === "all" ? "on" : ""}" data-set="fwG=all">All · ${follows.length}</button>${Object.entries(GROUPS).map(([k, l]) => `<button class="${fg === k ? "on" : ""}" data-set="fwG=${k}">${l} · ${counts[k]}</button>`).join("")}</div>
    <input class="lv-input" id="fwQ" placeholder="Search players or a team tag" value="${esc(STATE.fwQ)}" aria-label="Find players in this event">
    ${qq.length >= 2 ? (found.length ? `${found.length > 1 && found.length <= 40 ? `<div class="lv-row" style="margin:8px 0;flex-wrap:wrap"><span class="lv-sub">${found.length} match${found.length === 1 ? "" : "es"}: add all to</span>${Object.entries(GROUPS).map(([k, l]) => `<button class="lv-b" data-follow-all="${k}" data-list="${esc(JSON.stringify(found.map(p => [p.uid, p.name])))}">${l}</button>`).join("")}</div>` : ""}
      <ul class="lv-list" style="margin-top:6px">${found.slice(0, 15).map(p => {
      const s = playerStats(m, p.uid);
      return `<li>${who(p.uid, p.name, p.pair, esc(s ? `#${s.rank} · ${E.recordStr(s)} · ${s.pts} pts` : "Registered"))}<span class="grow"></span>${groupPicker(p.uid, p.name)}
        ${isFollowed(p.uid) ? `<button class="lv-b" data-follow="${p.uid}" title="Stop following">✕</button>` : ""}</li>`;
    }).join("")}</ul>${found.length > 15 ? `<div class="lv-note">Showing 15 of ${found.length}. Type more of the name to narrow it.</div>` : ""}` : `<div class="lv-empty">Nobody in this event by that name.</div>`) : ""}
    <div class="lv-note">Pick a group for anyone in this event: Team, Friends, or just Watching. Followed players get a live tile, a ★ in pairings and standings, a round recap here, and alerts when they're paired or report, plus a group summary when a round ends (switch Alerts on at the top).</div>
    ${Object.keys(GROUPS).some(k => counts[k]) ? `<div class="lv-row" style="margin-top:10px;flex-wrap:wrap"><span class="lv-sub">Share a group to another phone:</span>${Object.entries(GROUPS).filter(([k]) => counts[k]).map(([k, l]) => `<button class="lv-b" data-share-group="${k}">${glyph("link")} ${l}</button>`).join("")}</div>` : ""}</div>
  ${mine.length ? roundRecap(m, mine) : ""}
  ${mine.length ? `<div class="lv-card"><h2>${fg === "all" ? "Your players here" : GROUPS[fg] + " here"}<span class="lv-hs">${fg === "all" ? Object.entries(GROUPS).filter(([k]) => here[k]).map(([k, l]) => `${l} ${here[k]}`).join(" · ") : mine.length}</span></h2>
      <div class="lv-tiles">${mine.map(p => `<div>${tile(m, p, od)}<div style="margin-top:6px">${groupPicker(p.uid, p.name)}</div></div>`).join("")}</div></div>`
    : `<div class="lv-card"><div class="lv-empty">${fg === "all" ? "No one you follow is in this event." : `No one in ${GROUPS[fg]} is in this event.`} Search above, or open any player and tap ☆ Follow.</div></div>`}
  ${elsewhere.length ? `<div class="lv-card"><h2>Not in this event<span class="lv-hs">${elsewhere.length}</span></h2><ul class="lv-list">${elsewhere.map(f => `<li>${av(f.name, "", "sm")}<span class="grow"><b>${esc(f.name)}</b> <span class="lv-sub">${GROUPS[f.g || "watch"]}</span></span>
      <a class="lv-b" href="${href({ player: f.uid })}">Profile</a><button class="lv-b" data-follow="${f.uid}" title="Stop following">✕</button></li>`).join("")}</ul></div>` : ""}`;
}

// ---------- meta ----------
function meta(m) {
  const archAvail = [...m.players.values()].some(p => p.archetype);
  const by = archAvail ? STATE.metaBy : "pair";
  const t = E.metaTable(m, by === "arch" ? "arch" : "pair");
  if (!t.rows.length) return `<div class="lv-card"><div class="lv-empty">Ink pairs show once round 1 is paired. ${m.event.phases.some(p => p.pairs_shown) ? "" : "This event doesn't show ink pairs to opponents, so there may be none."}</div></div>${goingIn(m, t)}`;
  const inkShare = new Map();
  for (const r of t.rows) for (const i of r.key.split("|")[0].split("-")) if (i) inkShare.set(i, (inkShare.get(i) || 0) + r.players / 2);
  const totInk = [...inkShare.values()].reduce((a, b) => a + b, 0) || 1;
  const anyDay2 = t.rows.some(r => r.day2), anyCut = t.rows.some(r => r.cut);
  const bp = bestPairs(m);
  return `<div class="lv-card"><h2>Field by ${by === "arch" ? "deck" : "ink pair"}<span class="lv-sp"></span>
      ${archAvail ? `<span class="lv-chips"><button class="lv-b ${by === "pair" ? "on" : ""}" data-set="metaBy=pair">Ink pairs</button><button class="lv-b ${by === "arch" ? "on" : ""}" data-set="metaBy=arch">Decks</button></span>`
        : hasLists(m) ? `<a class="lv-b" href="${href({ e: m.event.id, t: "meta", v: "cards" })}" data-keep>Lists are public: load them to split by deck ›</a>` : ""}</h2>
    <div class="lv-tw"><table class="lv-t"><thead><tr><th>${by === "arch" ? "Deck" : "Ink pair"}</th><th class="n">Players</th><th style="min-width:80px">Share</th><th class="n">Win %</th><th class="lv-hide-s" title="95% range">Range</th><th class="n lv-hide-s">W-L-D</th>${anyDay2 ? `<th class="n">Day 2</th>` : ""}${anyCut ? `<th class="n">Top cut</th>` : ""}<th class="lv-hide-s">Best</th></tr></thead>
    <tbody>${t.rows.map(r => {
      const pair = r.key.split("|")[0];
      const wrCls = r.n >= 20 ? (r.wr >= 0.52 ? "lv-w" : r.wr < 0.48 ? "lv-l" : "") : "lv-muted";
      return `<tr class="tap" data-deck="${esc(r.key)}" data-by="${by}"><td><span class="lv-pair">${inks(pair)} ${esc(by === "arch" ? archKeyLabel(r.key) : E.pairLabel(pair))}</span></td><td class="n">${fmtN(r.players)}</td>
        <td><div class="lv-bar" title="${pct(r.share, 1)}"><i style="width:${Math.min(100, r.share * 100 / Math.max(...t.rows.map(x => x.share)) * 1).toFixed(1)}%;background:${INK_COLOR[pair.split("-")[0]] || "var(--accent)"}"></i></div><span class="lv-sub">${pct(r.share, 1)}</span></td>
        <td class="n ${wrCls}">${r.n ? pct(r.wr, 1) : "–"}</td>
        <td class="lv-hide-s">${r.n >= 10 ? ciBar(r) : ""}</td>
        <td class="n lv-hide-s lv-sub">${r.w}-${r.l}-${r.d}</td>
        ${anyDay2 ? `<td class="n">${r.day2} <span class="lv-sub">${pct(r.day2 / r.players)}</span></td>` : ""}${anyCut ? `<td class="n">${r.cut || ""}</td>` : ""}
        <td class="lv-hide-s">${r.best ? `<span data-player="${r.best.uid}" style="cursor:pointer">#${r.best.rank} ${esc(r.best.name)}</span>` : ""}</td></tr>`;
    }).join("")}</tbody></table></div>
    <div class="lv-note">${fmtN(t.known)} of ${fmtN(t.field)} players with a known ${by === "arch" ? "deck" : "ink pair"}. Win % leaves out mirror matches, byes and round-1 no-shows; draws count as half a win. The range bar is the 95% interval: wide bars are small samples, so read them loosely.${by === "arch" ? " Decks are named from the published lists by Packs.Ink's archetype rules (the same ones as the Tournaments tab)." : ""}</div>
  </div>
  ${by === "pair" ? goingIn(m, t) : ""}
  <div class="lv-grid">
    <div class="lv-card"><h2>Ink share<span class="lv-hs">half a player per ink</span></h2>${[...inkShare].sort((a, b) => b[1] - a[1]).map(([i, n]) => `<div class="lv-row" style="margin:5px 0">${inks(i + "-" + i).replace(/(<img[^>]*>)\1/, "$1")}<span style="width:70px">${esc(E.pairLabel(i))}</span><div class="lv-bar" style="flex:1"><i style="width:${(n / totInk * 100 / (Math.max(...inkShare.values()) / totInk)).toFixed(1)}%;background:${INK_COLOR[i]}"></i></div><span class="lv-sub" style="width:44px;text-align:right">${pct(n / totInk, 1)}</span></div>`).join("")}
      </div>
    <div class="lv-card"><h2>Best finish on each ink pair<span class="lv-hs">${bp.done ? "final" : "so far"}</span></h2><ul class="lv-list">${bp.rows.map(b => `<li class="tap" data-player="${b.uid}"><span class="lv-sub" style="width:40px;flex:none">#${b.place}</span><span class="lv-pair">${inks(b.pair)}</span>
      <span class="grow"><b>${esc(b.name)}</b> <span class="lv-sub">${esc(E.pairLabel(b.pair))}${b.archetype ? " · " + esc(b.archetype) : ""}</span></span><span class="lv-sub lv-hide-s">${esc(b.record)}</span><span class="lv-pill ${b.state === "Locked" ? "" : "gold"}">${b.state}</span></li>`).join("")}</ul>
      <div class="lv-note">The best-placed player on each two-ink pair${bp.cutStarted ? " (top cut finish first, then Swiss standing)" : ""}. Open: the Swiss isn't over. Top cut decides: two or more players on that pair made the cut. ${bp.unknown ? `${fmtN(bp.unknown)} players without a known pair aren't counted.` : ""}</div></div>
  </div>`;
}

// 95% range drawn on a 30%..70% scale (the centre line is 50%), where nearly every deck lives.
function ciBar(r) {
  const X = v => (Math.max(0, Math.min(1, (v - 0.3) / 0.4)) * 100).toFixed(1);
  return `<div class="lv-ci" title="95% range ${pct(r.lo)}–${pct(r.hi)}"><i style="left:${X(r.lo)}%;width:${(X(r.hi) - X(r.lo)).toFixed(1)}%"></i><b style="left:${X(r.wr)}%"></b></div>`;
}

// ---------- matchups ----------
function matchups(m) {
  const archAvail = [...m.players.values()].some(p => p.archetype);
  const by = archAvail ? STATE.mxBy : "pair";
  const cells = E.matchupMatrix(m, by === "arch" ? "arch" : "pair");
  const t = E.metaTable(m, by === "arch" ? "arch" : "pair");
  const keys = t.rows.filter(r => r.players >= 3).slice(0, by === "arch" ? 16 : 21).map(r => r.key);
  if (keys.length < 2) return `<div class="lv-card"><div class="lv-empty">Matchups show once enough rounds are reported with ink pairs.</div></div>`;
  const lab = k => by === "arch" ? archKeyLabel(k) : E.pairLabel(k);
  const short = k => { const [p, a] = k.split("|"); const s = p.split("-").map(x => x.slice(0, 3)).map(x => x[0].toUpperCase() + x.slice(1)).join("/"); return a ? `${s} ${a}` : s; };
  const bg = wr => { if (wr == null) return "transparent"; const x = wr * 100; return x >= 50 ? `rgba(46,154,78,${Math.min(0.85, Math.max(0.14, (x - 45) / 22)).toFixed(2)})` : `rgba(211,38,59,${Math.min(0.85, Math.max(0.14, (55 - x) / 22)).toFixed(2)})`; };
  return `<div class="lv-card"><h2>Matchups<span class="lv-sp"></span>
    ${archAvail ? `<span class="lv-chips"><button class="lv-b ${by === "pair" ? "on" : ""}" data-set="mxBy=pair">Ink pairs</button><button class="lv-b ${by === "arch" ? "on" : ""}" data-set="mxBy=arch">Decks</button></span>` : ""}
    <span class="lv-chips">${[6, 12, 25].map(n => `<button class="lv-b ${STATE.mxMin === n ? "on" : ""}" data-set="mxMin=${n}">${n}+ games</button>`).join("")}</span></h2>
    <div class="lv-tw"><table class="lv-mx"><thead><tr><th></th>${keys.map(k => `<th title="${esc(lab(k))}">${inks(k.split("|")[0])}${by === "arch" ? `<div class="lv-sub" style="max-width:52px;overflow:hidden;text-overflow:ellipsis">${esc(k.split("|")[1] || "other")}</div>` : ""}</th>`).join("")}</tr></thead>
    <tbody>${keys.map(a => `<tr><th class="r" title="${esc(lab(a))}">${esc(short(a))}</th>${keys.map(b => {
      if (a === b) return `<td class="mir"></td>`;
      const c = cells[a] && cells[a][b];
      if (!c || !c.n) return `<td class="thin">·</td>`;
      const note = `<b>${esc(lab(a))}</b> vs <b>${esc(lab(b))}</b>: ${pct(c.wr, 1)} over ${c.n} matches (${c.w}-${c.l}-${c.d}).`;
      return `<td class="${c.n < STATE.mxMin ? "thin" : ""}" style="background:${bg(c.wr)}" data-mu="${esc(note)}">${Math.round(c.wr * 100)}<small>${c.n}</small></td>`;
    }).join("")}</tr>`).join("")}</tbody></table></div>
    <div class="lv-note" id="muNote">Row deck's match win % against the column deck (draws count half; small number = matches). Faded cells have fewer than ${STATE.mxMin} matches. Tap a cell for the record.</div>
  </div>`;
}

// ---------- decks ----------
function decks(m) {
  if (!hasLists(m) && finished(m.event)) return `<div class="lv-card"><div class="lv-empty">The Play Hub didn't publish decklists for this event.</div></div>`;
  if (!hasLists(m)) return `<div class="lv-card"><div class="lv-empty">Decklists aren't public yet. The Play Hub opens them with the phase that shows lists${m.event.phases.some(p => p.lists_shown) ? ` (here: ${m.event.phases.filter(p => p.lists_shown).map(p => p.type === "cut" ? "the top cut" : `Swiss phase ${p.order}`).join(", ")})` : ""}, and for everyone when the event ends.</div></div>`;
  if (EV.deckState !== "done") {
    if (EV.deckState === "idle") setTimeout(loadDecks, 0); // opening the tab is the ask
    return `<div class="lv-card"><h2>Decklists</h2>
      <div>Loading lists… ${fmtN(EV.deckDone)} / ${fmtN(EV.deckTotal || [...m.players.values()].filter(p => p.deck).length)}</div><div class="lv-prog"><i style="width:${(EV.deckDone / Math.max(1, EV.deckTotal) * 100).toFixed(1)}%"></i></div>
      <div class="lv-note">Lists load once per visit. Then decks by name, card play rates and win rates with and without each card all fill in, here and on the Meta and Matchups tabs.</div></div>`;
  }
  const cs = E.cardStats(m, EV.decks);
  const qq = STATE.cdQ.trim().toLowerCase();
  let rows = cs.rows;
  if (qq) rows = rows.filter(r => r.key.includes(qq));
  const sorters = { decks: (a, b) => b.decks - a.decks, avg: (a, b) => b.avg - a.avg, wr: (a, b) => ((b.n >= 30 ? b.wr - b.wrWithout : -9) - (a.n >= 30 ? a.wr - a.wrWithout : -9)) };
  rows = rows.slice().sort(sorters[STATE.cdSort] || sorters.decks);
  const shown = rows.slice(0, STATE.cdShow);
  const imgOf = new Map();
  for (const d of Object.values(EV.decks)) for (const c of d.cards) { const k = E.cardKey(c[0], c[1]); if (c[8] && !imgOf.has(k)) imgOf.set(k, c[8]); }
  const archT = E.metaTable(m, "arch");
  const cutDecks = m.cutRounds.length ? [...m.players.values()].filter(p => p.hist.some(h => h.type === "cut") && p.deck && EV.decks[p.deck]) : [];
  return `
  ${cutDecks.length ? `<div class="lv-card"><h2>Top cut lists</h2><ul class="lv-list">${cutDecks.sort((a, b) => (playerStats(m, a.uid)?.rank || 999) - (playerStats(m, b.uid)?.rank || 999)).map(p => `<li class="tap" data-player="${p.uid}">${pname(p.uid, p.name, p.pair, { tap: false })}<span class="grow lv-sub">${esc(p.archetype ? archKeyLabel(`${p.pair}|${p.archetype}`) : E.pairLabel(p.pair))}</span><span class="lv-sub">seed ${playerStats(m, p.uid)?.rank || "–"}</span></li>`).join("")}</ul></div>` : ""}
  <div class="lv-card"><h2>Cards · ${fmtN(cs.lists)} lists<span class="lv-sp"></span>
    <span class="lv-chips"><button class="lv-b ${STATE.cdSort === "decks" ? "on" : ""}" data-set="cdSort=decks">Most played</button><button class="lv-b ${STATE.cdSort === "avg" ? "on" : ""}" data-set="cdSort=avg">Copies</button><button class="lv-b ${STATE.cdSort === "wr" ? "on" : ""}" data-set="cdSort=wr">Win % lift</button></span></h2>
    <div class="lv-row" style="margin-bottom:8px"><input class="lv-input" id="cdQ" placeholder="Search a card" value="${esc(STATE.cdQ)}"></div>
    <div class="lv-tw"><table class="lv-t"><thead><tr><th></th><th>Card</th><th class="n">In decks</th><th class="n">Avg</th><th class="n">Win % with</th><th class="n">without</th><th class="lv-hide-s">Main pairs</th></tr></thead>
    <tbody>${shown.map(r => {
      const lift = r.wr != null && r.wrWithout != null ? r.wr - r.wrWithout : null;
      const img = imgOf.get(r.key);
      return `<tr><td style="width:34px">${img ? `<img src="${esc(img)}" alt="" loading="lazy" style="width:30px;border-radius:3px;display:block">` : ""}</td>
        <td><b>${esc(r.name)}</b>${r.version ? `<div class="lv-sub">${esc(r.version)}</div>` : ""}</td><td class="n">${fmtN(r.decks)} <span class="lv-sub">${pct(r.play)}</span></td><td class="n">${r.avg.toFixed(1)}</td>
        <td class="n ${r.n >= 30 && lift != null ? (lift > 0.02 ? "lv-w" : lift < -0.02 ? "lv-l" : "") : "lv-muted"}">${pct(r.wr, 1)}</td><td class="n lv-muted">${pct(r.wrWithout, 1)}</td>
        <td class="lv-hide-s">${r.pairs.slice(0, 3).map(([k, n]) => `<span class="lv-pair" title="${n} decks">${inks(k)}</span>`).join(" ")}</td></tr>`;
    }).join("")}</tbody></table></div>
    ${rows.length > shown.length ? `<button class="lv-b" style="margin-top:10px" data-set="cdShow=${STATE.cdShow + 120}">Show more (${rows.length - shown.length} left)</button>` : ""}
    <div class="lv-note">Win % with = match win % of every list that plays the card (all rounds, draws half); without = everyone else. A lift is a hint, not proof: a card in a strong deck rides that deck's results.</div>
  </div>
  <div class="lv-card"><h2>Decks</h2><ul class="lv-list">${archT.rows.slice(0, 30).map(r => `<li><span class="lv-pair">${inks(r.key.split("|")[0])}</span><span class="grow">${esc(archKeyLabel(r.key))}</span><span class="lv-sub">${fmtN(r.players)} · ${pct(r.share, 1)}${r.n >= 20 ? ` · ${pct(r.wr, 1)} win` : ""}</span></li>`).join("")}</ul></div>`;
}

// Where a player stands in the top cut: a Swiss rank of #1 said nothing about being knocked out.
function cutNote(m, p) {
  const cut = p.hist.filter(h => h.type === "cut");
  if (!cut.length) return "";
  if (E.champion(m) === p.uid) return "Champion";
  const last = cut[cut.length - 1];
  const label = roundLabel(m, last.g);
  return last.res === "L" ? `Out in the ${label.toLowerCase().replace(/^top/, "Top")}` : last.res === "P" ? `Playing the ${label.toLowerCase().replace(/^top/, "Top")}` : `Through the ${label.toLowerCase().replace(/^top/, "Top")}`;
}

// Where each top-cut player stands: "In the Semis", "Out · Quarters", "Runner-up", "Champion".
function cutState(m) {
  const br = E.bracket(m);
  const total = Math.max(br.length, Math.ceil(Math.log2(m.cutSize || 8)));
  const champ = E.champion(m);
  const short = left => left <= 1 ? "Final" : left === 2 ? "Semis" : left === 3 ? "Quarters" : `Top ${2 ** left}`;
  const runs = new Map();
  for (const r of br) for (const mm of r.matches) for (const [u, me, them] of [[mm.a, "a", "b"], [mm.b, "b", "a"]]) {
    if (u == null) continue;
    const d = runs.get(u) || { wins: 0, losses: 0, lost: false };
    if (mm.res === me || (me === "a" && mm.res === "y")) d.wins++; else if (mm.res === them) { d.lost = true; d.losses++; }
    runs.set(u, d);
  }
  const out = new Map();
  for (const [u, d] of runs) {
    const left = total - d.wins;
    out.set(u, u === champ ? { text: "Champion", cls: "gold", out: false, ...d }
      : d.lost ? { text: left <= 1 ? "Runner-up" : `Out · ${short(left)}`, cls: "", out: true, ...d }
      : { text: `In the ${short(left)}`, cls: "green", out: false, ...d });
  }
  return out;
}
function deckOf(p) { return p.archetype ? archKeyLabel(`${p.pair}|${p.archetype}`) : E.pairLabel(p.pair || pkPair(p.uid)) || "Deck not posted"; }

// ---------- top cut ----------
function top(m) {
  const br = E.bracket(m);
  const st = m.standings;
  const cutN = m.cutSize || 8;
  if (!br.length && !(m.cutSize && swissOver(m))) return `<div class="lv-card"><div class="lv-empty">This event has no top cut.</div></div>`;
  const seed = new Map(st.map(s => [s.uid, s.rank]));
  const champ = E.champion(m);
  const runs = cutState(m);
  const swissDone = swissOver(m);
  const cutPaired = br.some(r => r.matches.length);
  const od = !swissDone ? oddsNow() : null;
  const order = cutPaired ? E.finalOrder(m).filter(o => runs.has(o.uid)) : st.slice(0, cutN).map(s => ({ uid: s.uid, seed: s.rank }));
  const cutPlayers = order.map(o => m.players.get(o.uid)).filter(Boolean);
  const byArch = cutPlayers.some(p => p.archetype);
  const keyOf = p => byArch ? (p.archetype ? `${p.pair}|${p.archetype}` : p.pair ? `${p.pair}|` : "") : p.pair || "";
  // champion banner
  const cp = champ != null ? m.players.get(champ) : null;
  const banner = cp ? `<div class="lv-champ" data-player="${champ}"><span class="cup">${glyph("trophy", "1em")}</span>${av(cp.name, cp.pair, "xl")}
    <div style="min-width:0"><div class="k">Champion</div><div class="n">${esc(cp.name)}</div>
    <div class="lv-ev-s">${inks(cp.pair || pkPair(cp.uid), true)} ${esc(deckOf(cp))} · ${esc(E.recordStr(playerStats(m, champ) || { w: 0, l: 0, d: 0 }))} in the Swiss, ${runs.get(champ)?.wins || 0}-0 in the cut</div></div></div>` : "";
  // title odds, decks left, matchups left
  let analysis = "";
  const to = champ == null && swissDone ? E.titleOdds(m) : null;
  if (to && to.size) {
    const alive = [...to].sort((a, b) => b[1] - a[1] || (seed.get(a[0]) || 99) - (seed.get(b[0]) || 99));
    const left = new Map();
    for (const [u] of alive) { const k = keyOf(m.players.get(u)); left.set(k, (left.get(k) || 0) + 1); }
    const last = [...br].reverse().find(r => r.matches.length); // the latest round paired, not the next one listed
    const cells = E.matchupMatrix(m, byArch ? "arch" : "pair");
    const pending = last ? last.matches.filter(mm => mm.res === "p" && mm.a != null && mm.b != null) : [];
    const lab = k => k ? (byArch ? archKeyLabel(k) : E.pairLabel(k)) : "Not posted";
    analysis = `<div class="lv-grid">
      <div class="lv-card"><h2>Title odds<span class="lv-hs">every match a coin flip</span></h2><ul class="lv-list">${alive.map(([u, p]) => {
        const pl = m.players.get(u);
        return `<li class="tap" data-player="${u}">${who(u, pl.name, pl.pair, esc(`seed ${seed.get(u) || "–"} · ${deckOf(pl)}`))}<span class="grow"></span><div class="lv-bar" style="width:90px"><i style="width:${(p * 100).toFixed(1)}%"></i></div><b style="width:46px;text-align:right">${pctOdds(p)}</b></li>`;
      }).join("")}</ul></div>
      <div>
        ${[...left.keys()].some(Boolean) ? `<div class="lv-card"><h2>Decks left<span class="lv-hs">${alive.length} players</span></h2><ul class="lv-list">${[...left].sort((a, b) => b[1] - a[1]).map(([k, n]) => `<li ${k ? `class="tap" data-deck="${esc(k)}" data-by="${byArch ? "arch" : "pair"}"` : ""}><span class="lv-pair">${inks(k.split("|")[0])} ${esc(lab(k))}</span><span class="grow"></span><b>${n}</b></li>`).join("")}</ul></div>` : ""}
        ${pending.length ? `<div class="lv-card"><h2>Matchups on the table<span class="lv-hs">this event's results</span></h2><ul class="lv-list">${pending.map(mm => {
          const a = m.players.get(mm.a), b = m.players.get(mm.b);
          const ka = keyOf(a), kb = keyOf(b);
          const c = ka && kb && ka !== kb && cells[ka] && cells[ka][kb];
          return `<li style="flex-wrap:wrap"><span class="grow" style="white-space:normal"><b>${esc(a.name)}</b> ${inks(a.pair)} vs ${inks(b.pair)} <b>${esc(b.name)}</b>
            <div class="lv-sub">${ka === kb && ka ? "Mirror match" : c && c.n ? `${esc(lab(ka))} won ${pct(c.wr)} of ${fmtN(c.n)} matches against ${esc(lab(kb))} here` : "No games between these decks here yet"}</div></span>${mm.table != null ? `<span class="lv-pill">Table ${mm.table}</span>` : ""}</li>`;
        }).join("")}</ul></div>` : ""}
      </div></div>`;
  }
  // bracket
  const side = (uid, name, won, lost, games) => uid == null ? `<div class="lv-br-p"><span class="lv-muted">—</span></div>`
    : `<div class="lv-br-p ${won ? "won" : ""} ${lost ? "lost" : ""}" data-player="${uid}"><span class="sd">${seed.get(uid) || ""}</span>${av(name, (m.players.get(uid) || {}).pair, "sm")}${pname(uid, name, (m.players.get(uid) || {}).pair, { tap: false })}<span class="g">${games ?? ""}</span></div>`;
  const cols = br.map(r => `<div><div class="lv-h2">${esc(r.label)}</div><div class="lv-br-c">${(r.matches.length ? r.matches : []).map(mm => {
    const aw = mm.res === "a" || mm.res === "y", bw = mm.res === "b";
    const ga = mm.res === "p" ? "" : aw ? mm.gw : bw ? mm.gl : mm.gw, gb = mm.res === "p" ? "" : bw ? mm.gw : aw ? mm.gl : mm.gl;
    return `<div class="lv-br-m ${mm.res === "p" ? "live" : ""}">${side(mm.a, mm.aName, aw, bw, ga)}${side(mm.b, mm.bName, bw, aw, gb)}${mm.res === "p" && mm.table != null ? `<div class="lv-sub" style="padding:3px 10px 5px">Playing · table ${mm.table}</div>` : ""}</div>`;
  }).join("") || `<div class="lv-empty">Not paired yet</div>`}</div></div>`).join("");
  // Top N cards
  const cards = order.map(o => {
    const p = m.players.get(o.uid), s = playerStats(m, o.uid), run = runs.get(o.uid);
    const status = run ? run.text : swissDone ? `Top ${cutN} · seed ${o.seed}` : od && od.cut === cutN ? `${pctOdds(od.odds.get(o.uid) ?? 0)} to make it` : `#${o.seed} right now`;
    return `<div class="lv-t8c ${o.uid === champ ? "champ" : ""} ${run && run.out ? "out" : ""}" data-player="${o.uid}"><span class="sd">${seed.get(o.uid) || ""}</span>
      ${av(p.name, p.pair, "lg")}<div class="nm">${esc(p.name)}</div>
      <div class="lv-sub">${s ? `${esc(E.recordStr(s))} · ${s.pts} pts` : ""}${run && (run.wins || run.losses) ? ` · cut ${run.wins}-${run.losses}` : ""}</div>
      <div class="lv-sub" style="margin-top:4px">${inks(p.pair)} ${esc(deckOf(p))}</div>
      <span class="lv-st ${run ? run.cls : "gold"}">${esc(status)}</span></div>`;
  }).join("");
  // footnotes: the ink on most of the cut, and who just missed it
  const inkN = new Map();
  for (const p of cutPlayers) for (const i of new Set((p.pair || "").split("-").filter(Boolean))) inkN.set(i, (inkN.get(i) || 0) + 1);
  const [topInk, topInkN] = [...inkN].sort((a, b) => b[1] - a[1])[0] || [];
  const notes = [
    topInk && topInkN > cutPlayers.length / 2 ? `${E.pairLabel(topInk)} is on ${topInkN} of the ${cutPlayers.length} decks.` : "",
    st[cutN] ? `${m.players.get(st[cutN].uid).name} ${swissDone ? "just missed" : "sits"} in ${cutN + 1}th on ${st[cutN].pts} points.` : "",
  ].filter(Boolean);
  return `${banner}${analysis}
  ${cutPaired ? `<div class="lv-card"><h2>Bracket<span class="lv-hs">${esc(br.map(r => r.label).join(" → "))}</span></h2><div class="lv-br">${cols}</div></div>` : ""}
  <div class="lv-card"><h2>${swissDone ? `The Top ${cutN}` : `Top ${cutN} if the Swiss ended now`}<span class="lv-hs">${swissDone ? "tap a player for their rounds and deck" : `${m.swissPlanned - m.swissRounds.filter(r => r.status === "COMPLETE").length} Swiss rounds to go`}</span></h2><div class="lv-t8">${cards}</div>
    ${notes.length ? `<div class="lv-note">${esc(notes.join(" "))}</div>` : ""}</div>`;
}

// ---------------------------------------------------------------------------------------
// deck card: one ink pair or archetype at this event
function showDeck(key, by, existing) {
  const m = EV.model;
  const d = E.deckSummary(m, key, by);
  const lab = k => k ? (by === "arch" ? archKeyLabel(k) : E.pairLabel(k)) : "Not posted";
  const r = d.row;
  if (!r) return popFrame(existing, `<div class="lv-pop-b" role="dialog" aria-modal="true"><button class="lv-b lv-x" data-close aria-label="Close">✕</button><div class="lv-empty">No players on ${esc(lab(key))} here.</div></div>`);
  const place = new Map(E.finalOrder(m).map(o => [o.uid, o.place]));
  const best = d.players.slice().sort((a, b) => (place.get(a.uid) || 1e9) - (place.get(b.uid) || 1e9));
  const alive = !finished(m.event) && !swissOver(m) ? best.filter(s => !m.players.get(s.uid).dropped && s.l + s.d <= 3) : [];
  const mrow = x => `<li class="tap" data-deck="${esc(x.key)}" data-by="${by}"><span class="lv-pair grow">${inks(x.key.split("|")[0])} ${esc(lab(x.key))}</span>
    <div class="lv-bar" style="width:80px"><i style="width:${(x.wr * 100).toFixed(0)}%;background:${x.wr >= 0.5 ? "var(--green)" : "var(--red)"}"></i></div>
    <b style="width:40px;text-align:right">${pct(x.wr)}</b><span class="lv-sub" style="width:58px;text-align:right">${x.w}-${x.l}${x.d ? "-" + x.d : ""}</span></li>`;
  const prow = s => { const p = m.players.get(s.uid); return `<li class="tap" data-player="${s.uid}"><span class="lv-sub" style="width:34px">#${place.get(s.uid) || s.rank}</span>${who(s.uid, p.name, p.pair, esc(p.archetype && by === "pair" ? p.archetype : ""))}<span class="grow"></span><b>${esc(E.recordStr(s))}</b></li>`; };
  const html = `<div class="lv-pop-b" role="dialog" aria-modal="true" aria-label="${esc(lab(key))}">
    <button class="lv-b lv-x" data-close aria-label="Close">✕</button>
    <div class="lv-pop-h">${inks(key.split("|")[0], true)}<div style="min-width:0"><div class="lv-ev-t">${esc(lab(key))}</div>
      <div class="lv-ev-s">${by === "arch" ? "Deck" : "Ink pair"} · ${esc(shortTitle(m.event))}</div></div></div>
    <div class="lv-kpis">
      <div class="lv-kpi"><div class="lv-kpi-l">Players</div><div class="lv-kpi-v">${fmtN(r.players)}</div><div class="lv-kpi-n">${pct(r.share, 1)} of the field</div></div>
      <div class="lv-kpi"><div class="lv-kpi-l">Match win</div><div class="lv-kpi-v">${r.n ? pct(r.wr, 1) : "–"}</div><div class="lv-kpi-n">${r.w}-${r.l}-${r.d} outside the mirror</div></div>
      ${r.day2 ? `<div class="lv-kpi"><div class="lv-kpi-l">Day 2</div><div class="lv-kpi-v">${fmtN(r.day2)}</div><div class="lv-kpi-n">${pct(r.day2 / r.players)} made it</div></div>` : ""}
      ${r.cut ? `<div class="lv-kpi"><div class="lv-kpi-l">Top cut</div><div class="lv-kpi-v">${fmtN(r.cut)}</div><div class="lv-kpi-n">${pct(r.cut / r.players, 1)} converted</div></div>` : ""}
    </div>
    <div class="lv-two">
      <div>
        <div class="lv-card"><h2>Best against<span class="lv-hs">${d.minN}+ matches</span></h2>${d.beats.length ? `<ul class="lv-list">${d.beats.map(mrow).join("")}</ul>` : `<div class="lv-empty">No winning matchup with enough games yet.</div>`}</div>
        <div class="lv-card"><h2>Struggles against<span class="lv-hs">${d.minN}+ matches</span></h2>${d.losesTo.length ? `<ul class="lv-list">${d.losesTo.map(mrow).join("")}</ul>` : `<div class="lv-empty">No losing matchup with enough games yet.</div>`}</div>
        ${by === "pair" && d.inside.length ? `<div class="lv-card"><h2>Decks on this pair</h2><ul class="lv-list">${d.inside.map(([k, n]) => `<li class="tap" data-deck="${esc(k)}" data-by="arch"><span class="grow">${esc(archKeyLabel(k))}</span><b>${n}</b></li>`).join("")}</ul></div>` : ""}
      </div>
      <div>
        <div class="lv-card"><h2>Best finishes</h2><ul class="lv-list">${best.slice(0, 12).map(prow).join("")}</ul></div>
        ${alive.length ? `<div class="lv-card"><h2>Still in it<span class="lv-hs">X-3 or better · ${alive.length}</span></h2><ul class="lv-list">${alive.slice(0, STATE.aliveShow).map(prow).join("")}</ul>
          ${alive.length > STATE.aliveShow ? `<button class="lv-b" style="margin-top:8px" data-alive-more>Show all ${alive.length}</button>` : ""}</div>` : ""}
      </div>
    </div>
    <div class="lv-note">Match win % leaves out mirrors, byes and round-1 no-shows; draws count half. Matchups need ${d.minN}+ matches to be listed.</div>
  </div>`;
  const pop = popFrame(existing, html);
  const more = $("[data-alive-more]", pop);
  if (more) more.addEventListener("click", () => { STATE.aliveShow = 1e6; showDeck(key, by, pop); });
  return pop;
}

// ---------------------------------------------------------------------------------------
// player card
function openPlayer(uid) {
  const q = cur(); q.p = uid; delete q.k; delete q.kb; go(q, { keepScroll: true });
}
function openDeck(key, by) {
  const q = cur(); q.k = key; q.kb = by === "arch" ? "arch" : null; delete q.p; go(q, { keepScroll: true });
}
function closePlayer() { const q = cur(); delete q.p; delete q.k; delete q.kb; go(q, { keepScroll: true }); }
// The pop-up frame shared by the player and deck cards: built once, re-filled on refresh.
function popFrame(existing, html) {
  let pop = existing;
  if (!pop) {
    pop = document.createElement("div");
    pop.className = "lv-pop";
    pop.addEventListener("click", e => { if (e.target === pop || e.target.closest("[data-close]")) closePlayer(); });
    document.body.appendChild(pop);
    document.body.style.overflow = "hidden";
  }
  const sc = pop.scrollTop;
  pop.innerHTML = html;
  pop.scrollTop = sc;
  return pop;
}
const WHATIF = new Map(); // key -> result
function showPlayer(uid, existing) {
  const m = EV.model;
  const p = m.players.get(uid);
  const s = playerStats(m, uid);
  const od = oddsNow();
  const pts = ptsByRound(p);
  // Pace from the last COMPLETE round, so the line and the round count agree mid-round.
  const line = currentTarget() && m.lastCompleteSwiss ? E.cutLine(E.standings(m, { through: m.lastCompleteSwiss.g }), currentTarget()) : null;
  const vs = new Map();
  for (const h of p.hist) {
    if (!h.oppPair && !h.opp) continue;
    if (h.res === "P" || h.res === "B") continue;
    const o = m.players.get(h.opp);
    const k = (o && o.pair) || h.oppPair || "";
    const r = vs.get(k) || { w: 0, l: 0, d: 0 };
    if (h.res === "W") r.w++; else if (h.res === "L") r.l++; else if (h.res === "D") r.d++;
    vs.set(k, r);
  }
  const deck = p.deck && EV.decks[p.deck];
  const last = p.hist[p.hist.length - 1];
  // The round this player plays next: the one they are paired in, else the Swiss round after
  // the last one paired (the simulation numbers future rounds the same way).
  const pairedSwiss = m.swissRounds.filter(r => r.matches && r.matches.length);
  const nextG = last && last.res === "P" ? last.g
    : pairedSwiss.length < m.swissPlanned && pairedSwiss.length ? pairedSwiss[pairedSwiss.length - 1].g + 1 : null;
  const wkey = `${progressKey(m)}#${currentTarget()}#${uid}`;
  const wi = WHATIF.get(wkey);
  const outOfIt = p.dropped || day2State(m, p) === "out";
  const canWhatIf = !swissOver(m) && od && nextG && s && !outOfIt && m.rounds.find(r => r.g === nextG)?.type !== "cut";
  if (canWhatIf && !wi) {
    WHATIF.set(wkey, "busy");
    runOdds({ cut: currentTarget(), sims: m.players.size > 800 ? 160 : 300, seed: 11, whatIf: { uid, g: nextG } }).then(out => {
      WHATIF.set(wkey, out.ok ? out.whatIf : "failed"); // never null: null re-ran it on every render
      if (Number(Q().get("p")) === uid) rerender();
    });
  }
  const html = `<div class="lv-pop-b" role="dialog" aria-modal="true" aria-label="${esc(p.name)}">
    <button class="lv-b lv-x" data-close aria-label="Close">✕</button>
    <div class="lv-row" style="gap:12px;align-items:center;padding-right:40px">
      <span class="lv-av lg">${esc(initials(p.name))}</span>
      <div style="min-width:0;flex:1"><div class="lv-ev-t">${esc(p.name)}</div>
        <div class="lv-ev-s">${inks(p.pair || pkPair(uid), true)} ${esc(p.archetype ? archKeyLabel(`${p.pair}|${p.archetype}`) : E.pairLabel(p.pair || pkPair(uid)) || "Ink pair not posted")}${deck ? " · list posted" : ""}${!deck && pkDeckUrl(pkRow(uid)) ? ` · <a href="${esc(pkDeckUrl(pkRow(uid)))}">list on Packs.Ink</a>` : ""}${p.dropped ? " · dropped" : ""}</div></div>
    </div>
    <div class="lv-row" style="margin:10px 0;flex-wrap:wrap">
      <button class="lv-b ${isFollowed(uid) ? "on" : ""}" data-follow="${uid}" data-name="${esc(p.name)}">${isFollowed(uid) ? "★ Following" : "☆ Follow"}</button>
      <button class="lv-b" data-share="${uid}" data-name="${esc(p.name)}">Share</button>
      ${(PROFILES.get(uid) || {}).error === "off" ? "" : `<a class="lv-b" href="${href({ player: uid })}" id="lnkProfile">Profile ›</a>`}
    </div>
    <div class="lv-kpis">
      <div class="lv-kpi"><div class="lv-kpi-l">${p.place ? "Place" : swissOver(m) ? "Seed" : "Standing"}</div><div class="lv-kpi-v">${p.place ? "#" + p.place : s ? "#" + s.rank : "–"}</div><div class="lv-kpi-n">${esc(cutNote(m, p) || `of ${fmtN(m.standings.length)} in standings`)}</div></div>
      <div class="lv-kpi"><div class="lv-kpi-l">Record</div><div class="lv-kpi-v">${s ? esc(E.recordStr(s)) : "–"}</div><div class="lv-kpi-n">${s ? `${s.pts} pts` : "&nbsp;"}</div></div>
      <div class="lv-kpi"><div class="lv-kpi-l">OMW · GW</div><div class="lv-kpi-v" style="font-size:1rem">${s ? `${pct(s.omw, 1)} · ${pct(s.gwp, 1)}` : "–"}</div><div class="lv-kpi-n">${s ? `OGW ${pct(s.ogw, 1)}` : "&nbsp;"}</div></div>
      ${od && !swissOver(m) ? `<div class="lv-kpi"><div class="lv-kpi-l">Top ${od.cut} chance</div><div class="lv-kpi-v">${pctOdds(od.odds.get(uid) ?? 0)}</div><div class="lv-kpi-n">${od.day2 && od.day2.has(uid) ? `Day 2: ${pctOdds(od.day2.get(uid))}` : "&nbsp;"}</div></div>` : ""}
    </div>
    ${careerStrip(uid)}
    ${canWhatIf ? `<div class="lv-card" style="margin-top:12px"><h2>What the next result does · Top ${currentTarget()}</h2>${wi === "failed" ? `<div class="lv-note">Couldn't run this one just now.</div>` : wi && wi !== "busy"
      ? `<div class="lv-kpis">${["W", "D", "L"].map(r => `<div class="lv-kpi"><div class="lv-kpi-l">${r === "W" ? "Win" : r === "D" ? "Draw" : "Loss"}</div><div class="lv-kpi-v">${pctOdds(wi[r].cut)}</div>${wi[r].day2 != null ? `<div class="lv-kpi-n">Day 2 ${pctOdds(wi[r].day2)}</div>` : ""}</div>`).join("")}</div>
        <div class="lv-note">The same simulation with ${esc(roundLabel(m, nextG).toLowerCase())} pinned to each result. Handy when a draw is on the table.</div>`
      : `<div class="lv-load" style="padding:6px 0">Simulating win / draw / loss…</div>`}</div>` : ""}
    <div class="lv-two" style="margin-top:12px">
      <div class="lv-stack">
        ${pts.length ? `<div class="lv-card"><h2>Points by round</h2>${pointsChart(m, pts, line)}</div>` : ""}
        ${vs.size ? `<div class="lv-card"><h2>Record vs ink pairs</h2><ul class="lv-list">${[...vs].sort((a, b) => (b[1].w + b[1].l + b[1].d) - (a[1].w + a[1].l + a[1].d)).map(([k, r]) => `<li>${k ? `<span class="lv-pair">${inks(k)} ${esc(E.pairLabel(k))}</span>` : `<span class="lv-muted">Not posted</span>`}<span class="grow"></span><b>${r.w}-${r.l}${r.d ? "-" + r.d : ""}</b></li>`).join("")}</ul></div>` : ""}
      </div>
      <div class="lv-stack">
        <div class="lv-card"><h2>Rounds</h2>${p.hist.length ? `<table class="lv-t lv-fit"><tbody>${p.hist.map(h => {
          const o = h.opp != null ? m.players.get(h.opp) : null;
          return `<tr><td class="lv-muted" style="white-space:nowrap">${esc(shortRound(roundLabel(m, h.g)))}</td><td class="lv-sub">${h.table > 0 ? "T" + h.table : ""}</td>
            <td class="lv-pl">${h.opp != null ? `<span data-player="${h.opp}" style="cursor:pointer">${pname(h.opp, h.oppName, (o && o.pair) || h.oppPair, { tap: false })}</span>` : `<span class="lv-muted">${h.res === "B" ? "Bye" : "No opponent"}</span>`}</td>
            <td class="n ${resClass(h.res)}">${esc(resText(h))}</td></tr>`;
        }).join("")}</tbody></table>` : `<div class="lv-empty">No rounds yet.</div>`}</div>
        ${deck ? `<div class="lv-card"><h2>Decklist<span class="lv-sp"></span><span class="lv-sub">${deck.cards.reduce((a, c) => a + c[2], 0)} cards</span></h2>${deckView(deck)}</div>`
          : p.deck && EV.deckState !== "done" ? `<div class="lv-card"><h2>Decklist</h2><button class="lv-b" id="btnOneDeck">Show list</button></div>`
          : `<div class="lv-card"><h2>Decklist</h2><div class="lv-empty">Not public yet.</div></div>`}
      </div>
    </div>
  </div>`;
  const pop = popFrame(existing, html);
  const b1 = $("#btnOneDeck", pop);
  if (b1) b1.addEventListener("click", async () => {
    b1.textContent = "Loading…";
    try { const d = await getJSON(`/deck/${p.deck}`); EV.decks[p.deck] = d.deck; EV.model = E.buildModel({ event: EV.data.event, regs: EV.data.regs, rounds: EV.data.rounds, decks: EV.decks }); rerender(); }
    catch { b1.textContent = "Couldn't load the list"; }
  });
}
document.addEventListener("keydown", e => { if (e.key === "Escape" && $(".lv-pop")) closePlayer(); });

function pointsChart(m, pts, line) {
  const W = 300, H = 110, n = Math.max(m.swissPlanned || pts.length, pts.length);
  const max = Math.max(3 * n, 3);
  const x = i => 22 + (i / Math.max(1, n - 1)) * (W - 30);
  const y = v => H - 16 - (v / max) * (H - 26);
  // Pace band: points a player needs per round to sit on today's cut line by the end.
  let pace = "";
  if (line && m.standings.length) {
    const done = m.lastCompleteSwiss ? m.swissRounds.indexOf(m.lastCompleteSwiss) + 1 : pts.length;
    const perRound = line.line / Math.max(1, done);
    pace = `<path d="M${x(0)},${y(perRound)} L${x(n - 1)},${y(perRound * n)}" stroke="var(--accent)" stroke-dasharray="4 4" fill="none" opacity=".6"/>
      <text x="${x(n - 1) - 2}" y="${y(perRound * n) - 4}" text-anchor="end">Top ${line.cut} pace</text>`;
  }
  const d = pts.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
  const ticks = [0, Math.round(max / 2), max].map(v => `<text x="2" y="${y(v) + 3}">${v}</text>`).join("");
  return `<svg class="lv-svg" viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Points by round">
    ${ticks}${pace}<path d="${d}" fill="none" stroke="var(--green)" stroke-width="2.5" stroke-linejoin="round"/>
    ${pts.map((v, i) => `<circle cx="${x(i)}" cy="${y(v)}" r="2.6" fill="var(--green)"/>`).join("")}
    <text x="${x(0)}" y="${H - 3}">R1</text><text x="${x(n - 1)}" y="${H - 3}" text-anchor="end">R${n}</text></svg>
    <div class="lv-note">${line ? `Dashed: the pace of today's Top ${line.cut} line (${line.line} pts after ${m.lastCompleteSwiss ? m.swissRounds.indexOf(m.lastCompleteSwiss) + 1 : pts.length} rounds).` : ""}</div>`;
}
function deckView(deck) {
  const cards = deck.cards.slice().sort((a, b) => (a[4] ?? 99) - (b[4] ?? 99) || String(a[0]).localeCompare(b[0]));
  const curve = new Array(8).fill(0);
  for (const c of cards) curve[Math.min(7, c[4] ?? 0)] += c[2];
  const cmax = Math.max(1, ...curve);
  const types = new Map();
  for (const c of cards) types.set(c[5] || "Other", (types.get(c[5] || "Other") || 0) + c[2]);
  return `<div class="lv-hist" style="height:70px;margin-bottom:6px">${curve.slice(1).map((n, i) => `<div><em>${n || ""}</em><i style="height:${(n / cmax * 100).toFixed(0)}%"></i><span>${i + 1 === 7 ? "7+" : i + 1}</span></div>`).join("")}</div>
    <div class="lv-sub" style="margin-bottom:8px">${[...types].map(([t, n]) => `${n} ${esc(t.toLowerCase())}`).join(" · ")}${curve[0] ? ` · ${curve[0]} with no cost` : ""}</div>
    <div class="lv-cards">${cards.map(c => `<figure>${c[8] ? `<img src="${esc(c[8])}" alt="${esc(c[0])}${c[1] ? " - " + esc(c[1]) : ""}" loading="lazy">` : `<div class="lv-empty" style="aspect-ratio:734/1024;border:1px solid var(--border);border-radius:5px;padding:4px;font-size:10px">${esc(c[0])}</div>`}<figcaption>${c[2]}</figcaption><div class="nm">${esc(c[0])}</div></figure>`).join("")}</div>`;
}

// ---------------------------------------------------------------------------------------
// player profile (cross-event history from the RPH archive; /live-api/player/<uid>)
// Circuit (Worlds, championships, DLCs, CCQs: what eLorcana tracks) and Other (Set
// Championships, other big events) side by side; ?pv=circuit|other picks the section,
// ?vs=<uid> compares two players.
const PROFILES = new Map();
function profileOf(uid, onReady = render) {
  const got = PROFILES.get(uid);
  if (got) return got;
  PROFILES.set(uid, "loading");
  getJSON(`/player/${uid}`).then(d => { PROFILES.set(uid, d); onReady(); })
    .catch(e => { PROFILES.set(uid, { error: e.status === 404 ? "notfound" : e.status === 501 ? "off" : "err" }); onReady(); });
  return "loading";
}
const recW = s => `${s.w}-${s.l}${s.d ? "-" + s.d : ""}`;
const topPct = x => (x == null ? "–" : x <= 0.005 ? "top 1%" : `top ${Math.max(1, Math.round(x * 100))}%`);
const TIER_PILL = t => `<span class="lv-pill ${PS.CIRCUIT.has(t) ? "gold" : ""}">${esc(PS.TIER_LABEL[t] || t)}</span>`;
function placeCell(e) { return e.place ? `<b class="${e.place <= 8 ? "lv-star" : ""}">#${e.place}</b> <span class="lv-sub">${esc(topPct(PS.finishShare(e)))}</span>` : "–"; }

function sectionKpis(s, label) {
  if (!s.events) return `<div class="lv-empty">No ${label} events on record.</div>`;
  return `<div class="lv-kpis">
    <div class="lv-kpi"><div class="lv-kpi-l">Events</div><div class="lv-kpi-v">${fmtN(s.events)}</div><div class="lv-kpi-n">${esc(fmtDate(s.first))} – ${esc(fmtDate(s.last))}</div></div>
    <div class="lv-kpi"><div class="lv-kpi-l">Record</div><div class="lv-kpi-v">${recW(s)}</div><div class="lv-kpi-n">${s.winPct != null ? pct(s.winPct, 1) : "–"} match wins</div></div>
    <div class="lv-kpi"><div class="lv-kpi-l">Top 8s</div><div class="lv-kpi-v">${fmtN(s.top8)}${s.wins ? ` <span class="lv-sub">· ${s.wins} ${s.wins === 1 ? "title" : "titles"}</span>` : ""}</div><div class="lv-kpi-n">${s.top8Rate != null ? pct(s.top8Rate) + " of events" : "&nbsp;"} · Top 32: ${fmtN(s.top32)}</div></div>
    <div class="lv-kpi"><div class="lv-kpi-l">Average finish</div><div class="lv-kpi-v">${esc(topPct(s.avgFinish))}</div><div class="lv-kpi-n">${s.best ? `best #${s.best.place} of ${fmtN(s.best.players)}` : "&nbsp;"}</div></div>
  </div>`;
}
function tierTable(s) {
  if (s.tiers.length < 2) return "";
  return `<div class="lv-tw"><table class="lv-t"><thead><tr><th>Type</th><th class="n">Events</th><th class="n">Record</th><th class="n">Win %</th><th class="n">Top 8s</th><th class="n">Wins</th><th class="lv-hide-s">Best</th></tr></thead><tbody>
    ${s.tiers.map(t => { const g = t.w + t.l + t.d; return `<tr><td>${TIER_PILL(t.tier)}</td><td class="n">${t.events}</td><td class="n">${recW(t)}</td><td class="n">${g ? pct(t.w / g, 1) : "–"}</td><td class="n">${t.top8 || ""}</td><td class="n">${t.wins || ""}</td>
      <td class="lv-hide-s lv-sub">${t.best ? `#${t.best.place} · ${esc(shortTitle(t.best))}` : ""}</td></tr>`; }).join("")}</tbody></table></div>`;
}
// Finish share per circuit event, oldest to newest: taller = better.
function formChart(form) {
  if (form.length < 2) return "";
  const n = form.length, W = Math.max(240, n * 52 + 20), H = 120, bw = Math.min(36, (W - 20) / n - 8);
  const bars = form.map((f, i) => {
    const x = 10 + i * ((W - 20) / n) + ((W - 20) / n - bw) / 2;
    const h = f.share == null ? 4 : Math.max(4, (1 - f.share) * (H - 26));
    const col = f.place && f.place <= 8 ? "var(--accent)" : f.share != null && f.share <= 0.25 ? "var(--green)" : "var(--text-muted)";
    return `<g><title>${esc(`${f.date} · ${f.name} · ${f.place ? "#" + f.place + " of " + f.players : "no place"}`)}</title><rect x="${x.toFixed(1)}" y="${(H - 16 - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="3" fill="${col}" opacity=".9"/>
      <text x="${(x + bw / 2).toFixed(1)}" y="${H - 3}" text-anchor="middle" style="font-size:9px;fill:var(--text-dim)">${esc(PS.TIER_LABEL[f.tier] === "Championship" ? "Ch" : PS.TIER_LABEL[f.tier] || "")}</text>
      ${f.place ? `<text x="${(x + bw / 2).toFixed(1)}" y="${(H - 19 - h).toFixed(1)}" text-anchor="middle" style="font-size:9px;font-weight:700;fill:var(--text)">${f.place}</text>` : ""}</g>`;
  }).join("");
  return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;max-width:${W}px;height:auto;display:block" role="img" aria-label="Finishes at the last ${n} circuit events">
    <line x1="8" x2="${W - 8}" y1="${H - 16 - 0.75 * (H - 26)}" y2="${H - 16 - 0.75 * (H - 26)}" stroke="var(--border)" stroke-dasharray="3 4"/>${bars}</svg>
    <div class="lv-note">Each bar is one event, oldest on the left; taller = a better share of the field. Gold = Top 8, green = top quarter (above the dashed line). Hover a bar for the event.</div>`;
}
// eLorcana Elo line: one point per rated event, after the event.
function eloCard(el) {
  if (!el) return "";
  const pts = el.series, n = pts.length;
  const vals = [el.start, ...pts.map(p => p.after)];
  const lo = Math.floor((Math.min(...vals) - 20) / 50) * 50, hi = Math.ceil((Math.max(...vals) + 20) / 50) * 50;
  const W = Math.max(260, Math.min(720, n * 46 + 60)), H = 150, L = 38, R = 10, T = 10, B = 20;
  const x = i => L + (n === 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (n - 1)), y = v => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const ticks = []; for (let v = lo; v <= hi; v += (hi - lo) / 50 > 6 ? 100 : 50) ticks.push(v);
  const line = pts.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.after).toFixed(1)}`).join("");
  const chart = n > 1 ? `<svg viewBox="0 0 ${W} ${H}" style="width:100%;max-width:${W}px;height:auto;display:block;margin-top:10px" role="img" aria-label="eLorcana Elo after each rated event">
    ${ticks.map(v => `<line x1="${L}" x2="${W - R}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" stroke="var(--border)" stroke-dasharray="2 4"/><text x="${L - 5}" y="${(y(v) + 3).toFixed(1)}" text-anchor="end" style="font-size:9px;fill:var(--text-dim)">${v}</text>`).join("")}
    <path d="${line}" fill="none" stroke="var(--accent)" stroke-width="2"/>
    ${pts.map((p, i) => `<g><title>${esc(`${p.date} · ${p.name} · ${p.place ? "#" + p.place + " · " : ""}${p.before.toFixed(0)} → ${p.after.toFixed(0)}`)}</title><circle cx="${x(i).toFixed(1)}" cy="${y(p.after).toFixed(1)}" r="4" fill="${p.after >= p.before ? "var(--green)" : "var(--red)"}" stroke="var(--bg-solid)" stroke-width="1.5"/></g>`).join("")}
    <text x="${L}" y="${H - 4}" style="font-size:9px;fill:var(--text-dim)">${esc(pts[0].date.slice(0, 7))}</text><text x="${W - R}" y="${H - 4}" text-anchor="end" style="font-size:9px;fill:var(--text-dim)">${esc(pts[n - 1].date.slice(0, 7))}</text></svg>` : "";
  const sign = v => (v > 0 ? "+" : v < 0 ? "−" : "±") + Math.abs(v).toFixed(0);
  return `<section class="lv-card"><h2>eLorcana Elo<span class="lv-hs">${el.rated} rated event${el.rated === 1 ? "" : "s"}</span></h2><div class="lv-kpis">
    <div class="lv-kpi"><div class="lv-kpi-l">Latest</div><div class="lv-kpi-v">${el.current.toFixed(0)}</div><div class="lv-kpi-n"><span class="${el.change > 0 ? "lv-w" : el.change < 0 ? "lv-l" : ""}">${sign(el.change)}</span> at ${esc(shortTitle(el.asOf))}</div></div>
    <div class="lv-kpi"><div class="lv-kpi-l">Peak</div><div class="lv-kpi-v">${el.peak.toFixed(0)}</div><div class="lv-kpi-n">after ${esc(shortTitle(el.peakAt))}</div></div>
    <div class="lv-kpi"><div class="lv-kpi-l">Since first rated</div><div class="lv-kpi-v">${sign(el.current - el.start)}</div><div class="lv-kpi-n">from ${el.start.toFixed(0)}</div></div></div>
    ${chart}<div class="lv-note">Elo by <a href="https://elorcana.com" target="_blank" rel="noopener">eLorcana</a>, an independent rating of the circuit (1500 = no history), matched to Play Hub players by name and record. Hover a point for the event.</div></section>`;
}
function monthsChart(months) {
  if (months.length < 2) return "";
  const max = Math.max(...months.map(m => m.events));
  return `<div class="lv-hist" style="height:90px">${months.slice(-18).map((m, i) => { const g = m.w + m.l + m.d; return `<div title="${esc(`${m.ym}: ${m.events} events, ${m.w}-${m.l}-${m.d}${g ? ", " + pct(m.w / g) + " wins" : ""}`)}"><em>${m.events}</em><i style="height:${(m.events / max * 100).toFixed(0)}%;${m.circuit ? "" : "opacity:.55"}"></i><span>${esc(new Date(m.ym + "-15T12:00:00Z").toLocaleDateString(undefined, { month: "short" }))}${i === 0 || m.ym.endsWith("-01") ? ` ’${m.ym.slice(2, 4)}` : ""}</span></div>`; }).join("")}</div>`;
}
function decksCard(s) {
  if (!s.decks.length) return "";
  return `<section class="lv-card"><h2>Decks played<span class="lv-hs">${s.decksKnown} of ${s.events} events known</span></h2><div class="lv-tw"><table class="lv-t"><thead><tr><th>Ink pair</th><th class="n">Events</th><th class="n">Record</th><th class="n">Win %</th><th class="n">Top 8s</th><th class="lv-hide-s">Best</th><th class="n lv-hide-s">Last</th></tr></thead><tbody>
    ${s.decks.map(k => { const g = k.w + k.l + k.d; return `<tr><td><span class="lv-pair">${inks(k.pair)} ${esc(E.pairLabel(k.pair))}</span></td><td class="n">${k.events}</td><td class="n">${recW(k)}</td>
      <td class="n ${g >= 10 ? (k.w / g >= 0.55 ? "lv-w" : k.w / g < 0.45 ? "lv-l" : "") : "lv-muted"}">${g ? pct(k.w / g, 1) : "–"}</td><td class="n">${k.top8 || ""}${k.wins ? ` ${glyph("trophy", "0.95em", k.wins === 1 ? "1 event won" : k.wins + " events won")}` : ""}</td>
      <td class="lv-hide-s lv-sub">${k.best ? `#${k.best.place} of ${fmtN(k.best.players)} · ${esc(shortTitle(k.best))}` : ""}</td><td class="n lv-hide-s lv-sub">${esc(k.last)}</td></tr>`; }).join("")}</tbody></table></div>
    <div class="lv-note">The ink pair the player's opponents saw, or the two inks of their submitted deck where the event hid pairs. Only the inks are kept, never the list.</div></section>`;
}
function eventsTable(events, uid) {
  return `<div class="lv-tw"><table class="lv-t"><thead><tr><th>Date</th><th>Event</th><th class="lv-hide-s">Where</th><th class="n">Players</th><th class="n">Record</th><th class="n">Finish</th><th class="n lv-hide-s">Elo</th></tr></thead>
    <tbody>${events.map(e => `<tr><td class="lv-sub" style="white-space:nowrap">${esc(e.date)}</td><td>${e.pair ? `<span title="${esc(E.pairLabel(e.pair))}">${inks(e.pair)}</span> ` : ""}<a href="${href({ e: e.id, p: uid })}">${esc(e.name)}</a> ${TIER_PILL(e.tier)}</td>
      <td class="lv-hide-s lv-sub">${esc([e.city, e.state, e.country].filter(Boolean).join(", "))}</td><td class="n">${fmtN(e.players)}</td><td class="n">${recW(e)}</td>
      <td class="n" style="white-space:nowrap">${placeCell(e)}</td>
      <td class="n lv-hide-s" style="white-space:nowrap">${e.elo_after != null ? `${e.elo_after.toFixed(0)} <span class="lv-sub ${e.elo_after > e.elo_before ? "lv-w" : e.elo_after < e.elo_before ? "lv-l" : ""}">${e.elo_after >= e.elo_before ? "+" : "−"}${Math.abs(e.elo_after - e.elo_before).toFixed(0)}</span>` : ""}</td></tr>`).join("")}</tbody></table></div>`;
}
// Every meeting of two players (circuit events: the crawl keeps their matches).
const H2H = new Map();
function h2hOf(a, b) {
  const k = a + ":" + b, got = H2H.get(k);
  if (got) return got;
  H2H.set(k, "loading");
  getJSON(`/h2h/${a}/${b}`).then(d => { H2H.set(k, d.meetings || []); render(); })
    .catch(() => { H2H.set(k, { error: true }); render(); });
  return "loading";
}
const RES_TXT = { w: ["Won", "lv-w"], l: ["Lost", "lv-l"], d: ["Draw", ""], x: ["Double loss", "lv-l"] };
function h2hBlock(a, b) {
  const ms = h2hOf(a.player.uid, b.player.uid);
  if (ms === "loading") return `<h2 style="margin-top:18px">Head to head</h2><div class="lv-sub">Loading…</div>`;
  if (ms.error) return "";
  const c = { w: 0, l: 0, d: 0 };
  for (const m of ms) c[m.res === "x" ? "l" : m.res]++;
  const pairCell = p => (p ? `<span title="${esc(E.pairLabel(p))}">${inks(p)}</span>` : `<span class="lv-muted">–</span>`);
  return `<h2 style="margin-top:18px">Head to head<span class="lv-hs">${ms.length ? `${esc(a.player.handle)} ${recW(c)} in ${ms.length} match${ms.length === 1 ? "" : "es"}` : "never paired"}</span></h2>
    ${ms.length ? `<div class="lv-tw"><table class="lv-t"><thead><tr><th>Date</th><th>Event</th><th class="n">Round</th><th>${esc(a.player.handle)}</th><th class="n">Decks</th></tr></thead><tbody>
      ${ms.map(m => `<tr><td class="lv-sub" style="white-space:nowrap">${esc(m.date)}</td><td><a href="${href({ e: m.event_id, p: a.player.uid })}">${esc(shortTitle(m))}</a> ${TIER_PILL(m.tier)}</td><td class="n">${m.round}</td>
        <td class="${RES_TXT[m.res][1]}"><b>${RES_TXT[m.res][0]}</b></td><td class="n">${pairCell(m.a_pair)} <span class="lv-sub">vs</span> ${pairCell(m.b_pair)}</td></tr>`).join("")}</tbody></table></div>` : ""}
    <div class="lv-note">Matches at circuit events (Worlds, championships, DLCs, CCQs). Set Championships and other events keep only final places.</div>`;
}
function rivalsCard(p) {
  const rs = p.rivals || [];
  if (!rs.length) return "";
  return `<section class="lv-card"><h2>Most played opponents<span class="lv-hs">circuit matches</span></h2><div class="lv-tw"><table class="lv-t"><thead><tr><th>Opponent</th><th class="n">Matches</th><th class="n">Record</th><th class="n lv-hide-s">Last met</th><th></th></tr></thead><tbody>
    ${rs.map(r => `<tr><td><a href="${href({ player: r.uid })}">${esc(r.handle || "Player " + r.uid)}</a></td><td class="n">${r.n}</td>
      <td class="n ${r.w > r.l ? "lv-w" : r.l > r.w ? "lv-l" : ""}">${recW(r)}</td><td class="n lv-hide-s lv-sub">${esc(r.last_met)}</td>
      <td class="n"><a class="lv-sub" href="${href({ player: p.player.uid, vs: r.uid })}">Compare ›</a></td></tr>`).join("")}</tbody></table></div></section>`;
}
function compareCard(a, b, q) {
  const A = PS.profileStats(a.events), B = PS.profileStats(b.events);
  const sh = PS.sharedEvents(a.events, b.events);
  const row = (label, f) => `<tr><td class="lv-sub">${label}</td><td class="n"><b>${f(A)}</b></td><td class="n"><b>${f(B)}</b></td></tr>`;
  return `<div class="lv-card"><h2>${esc(a.player.handle)} vs ${esc(b.player.handle)}<a class="lv-hs" href="${href({ player: a.player.uid, pv: q.get("pv") })}">close ✕</a></h2>
    <div class="lv-tw"><table class="lv-t"><thead><tr><th></th><th class="n">${esc(a.player.handle)}</th><th class="n"><a href="${href({ player: b.player.uid })}">${esc(b.player.handle)}</a></th></tr></thead><tbody>
      ${row("Circuit events", s => fmtN(s.circuit.events))}${row("Circuit record", s => recW(s.circuit) + (s.circuit.winPct != null ? ` · ${pct(s.circuit.winPct, 1)}` : ""))}
      ${row("Circuit Top 8s", s => `${s.circuit.top8}${s.circuit.top8Rate != null ? ` · ${pct(s.circuit.top8Rate)}` : ""}`)}${row("Circuit average finish", s => topPct(s.circuit.avgFinish))}
      ${A.elo || B.elo ? row("eLorcana Elo (latest)", s => (s.elo ? `${s.elo.current.toFixed(0)} <span class="lv-sub">peak ${s.elo.peak.toFixed(0)}</span>` : "–")) : ""}
      ${row("Wins (all events)", s => s.all.wins)}${row("Other events", s => `${s.other.events} · ${recW(s.other)}`)}${row("Best finish", s => s.all.best ? `#${s.all.best.place} of ${fmtN(s.all.best.players)}` : "–")}
    </tbody></table></div>
    ${h2hBlock(a, b)}
    <h2 style="margin-top:18px">Same events<span class="lv-hs">${sh.rows.length ? `${esc(a.player.handle)} ahead ${sh.aAhead} · ${esc(b.player.handle)} ahead ${sh.bAhead}` : "none yet"}</span></h2>
    ${sh.rows.length ? `<div class="lv-tw"><table class="lv-t"><thead><tr><th>Date</th><th>Event</th><th class="n">${esc(a.player.handle)}</th><th class="n">${esc(b.player.handle)}</th></tr></thead><tbody>
      ${sh.rows.map(r => `<tr><td class="lv-sub">${esc(r.date)}</td><td><a href="${href({ e: r.id })}">${esc(shortTitle(r))}</a> ${TIER_PILL(r.tier)}</td>
        <td class="n ${r.a.place && r.b.place && r.a.place < r.b.place ? "lv-w" : ""}">${r.a.place ? "#" + r.a.place : "–"} <span class="lv-sub">${recW(r.a)}</span></td>
        <td class="n ${r.a.place && r.b.place && r.b.place < r.a.place ? "lv-w" : ""}">${r.b.place ? "#" + r.b.place : "–"} <span class="lv-sub">${recW(r.b)}</span></td></tr>`).join("")}</tbody></table></div>
      <div class="lv-note">Final places at events both played: who finished higher, whether or not they met.</div>` : ""}</div>`;
}
// The player card's career line: Circuit and Other before this event, from the profile.
function careerStrip(uid) {
  const got = profileOf(uid, () => { if (Number(Q().get("p")) === uid) rerender(); });
  if (got === "loading") return `<div class="lv-sub" style="margin-top:12px">Loading their history…</div>`;
  if (!got || got.error) return got && got.error === "notfound" ? `<div class="lv-sub" style="margin-top:12px">No earlier circuit or big events on record.</div>` : "";
  // Only what came before this event (opening an older event must not count later ones).
  const day = EV.model && EV.model.event.start ? String(EV.model.event.start).slice(0, 10) : null;
  const S = PS.profileStats(got.events.filter(e => !EV.model || (e.id !== EV.model.event.id && (!day || e.date < day))));
  const line = (label, s) => s.events ? `<div class="lv-kpi"><div class="lv-kpi-l">${label}</div><div class="lv-kpi-v" style="font-size:1.05rem">${s.events} events · ${recW(s)}</div>
    <div class="lv-kpi-n">${s.winPct != null ? pct(s.winPct, 1) + " wins · " : ""}${s.top8} Top 8${s.top8 === 1 ? "" : "s"}${s.wins ? ` · ${s.wins} ${s.wins === 1 ? "title" : "titles"}` : ""}${s.best ? ` · best #${s.best.place} of ${fmtN(s.best.players)}` : ""}</div></div>` : "";
  const c = line("Circuit before this", S.circuit), o = line("Other events", S.other);
  if (!c && !o) return "";
  return `<div class="lv-card" style="margin-top:12px"><h2>Career<a class="lv-hs" href="${href({ player: uid })}">full history ›</a></h2><div class="lv-kpis" style="grid-template-columns:repeat(auto-fit,minmax(220px,1fr))">${c}${o}</div>
    ${S.form.length > 1 ? `<div class="lv-sub" style="margin-top:6px">Last circuit finishes: ${S.form.slice(-6).reverse().map(f => f.place ? `<b class="${f.place <= 8 ? "lv-star" : ""}">#${f.place}</b>/${fmtN(f.players)}` : "–").join(" · ")}</div>` : ""}</div>`;
}
const CMP = { q: "", res: null };
function renderProfile(app, uid) {
  const got = profileOf(uid);
  if (got === "loading") { app.innerHTML = `<div class="lv-load">Loading player…</div>`; return; }
  if (got.error) {
    const f = follows.find(x => x.uid === uid);
    app.innerHTML = `<div class="lv-card"><h2>${esc(f ? f.name : "Player")}</h2><div class="lv-empty">${got.error === "off" ? "Player histories aren't switched on yet."
      : got.error === "notfound" ? "No events on record for this player yet. Profiles list DLCs, CCQs, championships, Set Championships of 8+ players and other events of 64+." : "Couldn't load this player just now."}</div>
      <a class="lv-b" href="/live">← All events</a></div>`;
    return;
  }
  const q = Q();
  const { player, events } = got;
  const S = PS.profileStats(events);
  const pv = q.get("pv") === "other" || (!S.circuit.events && q.get("pv") !== "circuit") ? "other" : "circuit";
  const sec = S[pv], secEv = events.filter(e => PS.CIRCUIT.has(e.tier) === (pv === "circuit"));
  const vsUid = Number(q.get("vs")) || null;
  const vs = vsUid && vsUid !== uid ? profileOf(vsUid) : null;
  const travel = S.countries.length > 1 ? S.countries.map(([c, n]) => `${esc(c)} ×${n}`).join(" · ") : S.places.slice(0, 6).map(([c, n]) => `${esc(c)} ×${n}`).join(" · ");
  app.innerHTML = `
  <header class="lv-hero">
    <div class="lv-hero-top"><a class="lv-tag" href="/live" style="text-decoration:none">← Live events</a><span class="lv-sp"></span>
      <button class="lv-b ${isFollowed(uid) ? "on" : ""}" data-follow="${uid}" data-name="${esc(player.handle)}">${isFollowed(uid) ? "★ Following" : "☆ Follow"}</button></div>
    <div class="lv-row" style="gap:16px;align-items:center;margin-top:10px">${av(player.handle, null, "xl")}
      <div style="min-width:0;flex:1"><h2 class="lv-ev-t">${esc(player.handle)}</h2>
        <div class="lv-ev-s">${esc([`${fmtN(events.length)} events on record`, S.all.first && `since ${fmtDate(S.all.first)}`, S.countries.slice(0, 4).map(c => c[0]).join(", ")].filter(Boolean).join(" · "))}</div>
        ${invitePills(uid)}
        ${player.handles && player.handles.length > 1 ? `<div class="lv-sub">Also played as ${player.handles.slice(1, 6).map(h => esc(h.handle)).join(", ")}</div>` : ""}</div></div>
    <div class="lv-wk" style="margin-top:14px">
      <a class="${pv === "circuit" ? "on" : ""}" href="${href({ player: uid, pv: "circuit", vs: vsUid })}">Circuit · ${S.circuit.events}</a>
      <a class="${pv === "other" ? "on" : ""}" href="${href({ player: uid, pv: "other", vs: vsUid })}">Other events · ${S.other.events}</a></div>
  </header>
  ${vs && vs !== "loading" && !vs.error ? compareCard(got, vs, q) : vs === "loading" ? `<div class="lv-card"><div class="lv-load">Loading the other player…</div></div>` : ""}
  <section class="lv-card"><h2>${pv === "circuit" ? "Circuit" : "Other events"}<span class="lv-hs">${pv === "circuit" ? "Worlds · championships · DLCs · CCQs" : "Set Championships · other big events"}</span></h2>
    ${sectionKpis(sec, pv === "circuit" ? "circuit" : "other")}${tierTable(sec)}</section>
  ${pv === "circuit" ? eloCard(S.elo) : ""}
  ${decksCard(sec)}
  ${pv === "circuit" ? rivalsCard(got) : ""}
  ${pv === "circuit" && S.form.length > 1 ? `<section class="lv-card"><h2>Form<span class="lv-hs">last ${S.form.length} circuit events</span></h2>${formChart(S.form)}
    ${S.topQuarterRun > 1 ? `<div class="lv-sub">Longest run in the top quarter of the field: <b>${S.topQuarterRun}</b> events in a row.</div>` : ""}</section>` : ""}
  ${S.trophies.length ? `<section class="lv-card"><h2>Trophy case<span class="lv-hs">wins anywhere · circuit Top 8s</span></h2><div class="lv-t8">${S.trophies.slice(0, 16).map(e => `<a class="lv-t8c ${e.place === 1 ? "champ" : ""}" href="${href({ e: e.id, p: uid })}" style="text-decoration:none;color:inherit">
      <div class="lv-ev-t" style="font-size:1.6rem">${e.place === 1 ? glyph("trophy", "1em", "Won") : "#" + e.place}</div><div><b>${esc(shortTitle(e))}</b></div><div class="lv-sub">${esc(e.date)} · ${fmtN(e.players)} players</div><div>${TIER_PILL(e.tier)}</div></a>`).join("")}</div></section>` : ""}
  <div class="lv-grid">
    <section class="lv-card"><h2>Activity<span class="lv-hs">events a month · faded = no circuit event</span></h2>${monthsChart(S.months) || `<div class="lv-empty">One month of events so far.</div>`}</section>
    <section class="lv-card"><h2>Compare<span class="lv-hs">two players side by side</span></h2>
      <form class="lv-row" id="cmpForm" autocomplete="off"><input class="lv-input" id="cmpQ" placeholder="Another player's name" value="${esc(CMP.q)}"><button class="lv-b">Find</button></form>
      <div id="cmpRes">${CMP.res === "loading" ? `<div class="lv-load">Searching…</div>` : Array.isArray(CMP.res) ? (CMP.res.filter(p => p.uid !== uid).length ? `<ul class="lv-list">${CMP.res.filter(p => p.uid !== uid).map(p => `<li class="tap"><a href="${href({ player: uid, pv, vs: p.uid })}" style="display:flex;gap:8px;width:100%;color:inherit;text-decoration:none"><span class="grow"><b>${esc(p.handle)}</b></span><span class="lv-sub">${fmtN(p.events)} events</span></a></li>`).join("")}</ul>` : `<div class="lv-empty">Nobody by that name.</div>`) : ""}</div>
      ${travel ? `<div class="lv-sub" style="margin-top:12px">Played in: ${travel}</div>` : ""}</section>
  </div>
  <section class="lv-card"><h2>${pv === "circuit" ? "Circuit events" : "Other events"}<span class="lv-hs">${fmtN(secEv.length)} · newest first</span></h2>${secEv.length ? eventsTable(secEv, uid) : `<div class="lv-empty">None on record.</div>`}
    <div class="lv-note">From the Play Hub's public results. On profiles: Worlds, championships, Disney Lorcana Challenges and CCQs (the events eLorcana tracks), Set Championships of 8+ players and other events of 64+. Weeklies, leagues and other small store events are left out.</div></section>`;
  const cf = $("#cmpForm");
  if (cf) cf.addEventListener("submit", async e => {
    e.preventDefault();
    const s = $("#cmpQ").value.trim(); CMP.q = s;
    if (s.length < 2) return;
    CMP.res = "loading"; render();
    let res; try { res = (await getJSON(`/players?q=${encodeURIComponent(s)}`)).players || []; } catch { res = []; }
    if (CMP.q !== s) return;
    CMP.res = res; render();
  });
}

// ---------------------------------------------------------------------------------------
// season hub (/live?v=season): the "go back and analyse" view. Circuit events only (Worlds,
// championships, DLCs, CCQs); /live-api/season for the window, /live-api/paper for the meta.
const modeSwitch = on => `<nav class="lv-seg" aria-label="Live, season or qualified players"><a href="${href({})}" class="${on === "live" ? "on" : ""}">Live</a><a href="${href({ v: "season" })}" class="${on === "season" ? "on" : ""}">Season</a><a href="${href({ v: "qualified" })}" class="${on === "qualified" ? "on" : ""}">Qualified</a></nav>`;
const SEASON = { data: new Map(), paper: null, sort: "rank", dir: 1, q: "", show: 50, evShow: 20 };
// Top 8s and titles (what the board ranks by) sit beside the name, so a phone sees them unscrolled.
const SEASON_COLS = [["rank", "#", 1], ["handle", "Player", 1], ["top8", "Top 8s", -1], ["wins", "Titles", -1], ["events", "Events", -1], ["w", "Record", -1], ["win_pct", "Win %", -1], ["best", "Best", 1], ["elo", "Elo", -1]];
const seasonVal = (r, k) => k === "best" ? (r.best ? r.best.place / Math.max(r.best.players, 1) : null) : k === "handle" ? String(r.handle || "").toLowerCase() : r[k];
function seasonLoad(win) {
  const key = win.from + "|" + win.to, got = SEASON.data.get(key);
  if (got) return got;
  SEASON.data.set(key, "loading");
  const done = v => { SEASON.data.set(key, v); const q = Q(); if (q.get("v") === "season" && !q.get("e") && !q.get("player")) rerender(); };
  getJSON(`/season?from=${win.from}&to=${win.to}`).then(done).catch(e => done({ error: e.status === 501 ? "off" : "err" }));
  return "loading";
}
function seasonPaper(today) {
  if (SEASON.paper) return SEASON.paper;
  SEASON.paper = "loading";
  const done = v => { SEASON.paper = v; const q = Q(); if (q.get("v") === "season" && !q.get("e") && !q.get("player")) rerender(); };
  getJSON(`/paper?f=core&before=${today}`).then(d => done(d && d.pairs && d.top8 ? d : "none")).catch(() => done("none"));
  return "loading";
}
function seasonTable(d) {
  const sq = SEASON.q.trim().toLowerCase();
  const rows = d.leaders.map((r, i) => ({ ...r, rank: i + 1 }));
  rows.sort((a, b) => {
    const x = seasonVal(a, SEASON.sort), y = seasonVal(b, SEASON.sort);
    if (x == null || y == null) return x == null && y == null ? a.rank - b.rank : x == null ? 1 : -1; // empty cells last either way
    return (x < y ? -1 : x > y ? 1 : 0) * SEASON.dir || a.rank - b.rank;
  });
  const shown = rows.filter(r => !sq || String(r.handle || "").toLowerCase().includes(sq));
  const vis = shown.slice(0, SEASON.show);
  const th = ([k, label, dir]) => `<th class="s ${k === "rank" || k === "handle" ? "" : "n"} ${SEASON.sort === k ? "on" : ""}" data-sort="${k}" data-dir="${dir}" title="Sort by ${label}">${label}${SEASON.sort === k ? ` ${SEASON.dir > 0 ? "▲" : "▼"}` : ""}</th>`;
  return `<div class="lv-row" style="margin-bottom:8px"><input class="lv-input" id="slQ" placeholder="Search this table" value="${esc(SEASON.q)}" aria-label="Search the leaderboard"></div>
    <div class="lv-tw"><table class="lv-t"><thead><tr>${SEASON_COLS.map(th).join("")}</tr></thead>
    <tbody>${vis.map(r => {
      const g = r.w + r.l + r.d;
      return `<tr><td class="n rk">${r.rank}</td><td class="lv-pl"><a href="${href({ player: r.uid })}"><b>${esc(r.handle || "Player " + r.uid)}</b></a></td>
        <td class="n"><b class="${r.top8 ? "lv-star" : ""}">${r.top8 || "–"}</b></td><td class="n">${r.wins ? `${glyph("trophy")} ${r.wins}` : "–"}</td>
        <td class="n">${r.events}</td><td class="n">${r.w}-${r.l}${r.d ? "-" + r.d : ""}</td><td class="n">${r.win_pct == null ? "–" : r.win_pct.toFixed(1) + "%"}</td>
        <td class="n">${r.best ? `<a href="${href({ e: r.best.event_id, p: r.uid })}">#${r.best.place}</a> <span class="lv-sub">of ${fmtN(r.best.players)}</span>` : "–"}</td>
        <td class="n">${r.elo == null ? "–" : Math.round(r.elo)}</td></tr>`;
    }).join("") || `<tr><td colspan="${SEASON_COLS.length}" class="lv-empty">Nobody by that name in this table.</td></tr>`}</tbody></table></div>
    ${shown.length > vis.length ? `<button class="lv-b" style="margin-top:12px" data-sshow="${shown.length}">Show all ${fmtN(shown.length)}</button>` : ""}`;
}
function seasonMeta(today) {
  const d = seasonPaper(today);
  const links = `<div class="lv-chips" style="margin-top:12px"><a class="lv-b" href="/decks?s=tournaments">Tournament results ›</a><a class="lv-b" href="/analytics">Analytics ›</a></div>`;
  if (d === "loading") return `<div class="lv-load">Loading paper results…</div>${links}`;
  if (d === "none") return `<div class="lv-empty">No paper results to show for core right now.</div>${links}`;
  const rows = d.pairs.slice(0, 10), max = Math.max(...rows.map(r => r.share));
  const fmtD = s => new Date(s + "T12:00:00Z").toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return `<div class="lv-tw"><table class="lv-t"><thead><tr><th>Ink pair</th><th style="min-width:80px">Top 8 share</th><th class="n" title="Change in Top 8 share, last 3 weeks vs the 3 before (points)">Trend</th><th class="n">Wins</th></tr></thead>
    <tbody>${rows.map(r => `<tr><td><span class="lv-pair">${inks(r.key)} ${esc(E.pairLabel(r.key))}</span></td>
      <td><div class="lv-bar"><i style="width:${(r.share / max * 100).toFixed(1)}%;background:${INK_COLOR[r.key.split("-")[0]] || "var(--accent)"}"></i></div><span class="lv-sub">${pct(r.share, 1)} · ${r.top8}</span></td>
      <td class="n">${trendArrow(r.trend)}</td><td class="n">${r.wins || ""}</td></tr>`).join("")}</tbody></table></div>
    <div class="lv-note">Core format, ${fmtN(d.top8)} Top 8 finishes from ${fmtN(d.events)} events on the Packs.Ink Tournaments page, ${fmtD(d.from)} to ${fmtD(d.before)} (the ${d.weeks} weeks up to today). Trend: Top 8 share in the last 3 weeks minus the 3 before, in points.</div>${links}`;
}
function renderSeason(app, q) {
  const today = new Date().toISOString().slice(0, 10), y = Number(today.slice(0, 4));
  const win = PS.seasonWindow(q.get("s"), today);
  const d = seasonLoad(win);
  const chips = [["12m", "Last 12 months"], [String(y), String(y)], [String(y - 1), String(y - 1)], ["all", "All time"]];
  const leader = d === "loading" ? `<div class="lv-load">Loading the season…</div>`
    : d.error === "off" ? `<div class="lv-empty">Player histories aren't switched on yet, so there's no leaderboard. The meta below still works.</div>`
    : d.error ? `<div class="lv-empty">Couldn't load the season just now.</div>`
    : d.leaders.length ? seasonTable(d) : `<div class="lv-empty">No players with 2 or more circuit events in this window.</div>`;
  const evs = d && d.events ? d.events : [];
  app.innerHTML = `${modeSwitch("season")}
  <header class="lv-hero">
    <span class="lv-tag">Season</span>
    <h2 class="lv-ev-t">The circuit, analyzed</h2>
    <div class="lv-ev-s">Worlds, championships, Disney Lorcana Challenges and CCQs: who kept finishing near the top, the events themselves, and the paper meta going in. Pick a window.</div>
    <div class="lv-chips" style="margin-top:14px">${chips.map(([k, l]) => `<a class="lv-b ${win.s === k ? "on" : ""}" href="${href({ v: "season", s: k === "12m" ? null : k })}" data-keep>${l}</a>`).join("")}</div>
    <div class="lv-sub" style="margin-top:8px">${esc(fmtDate(win.from))} to ${esc(fmtDate(win.to))}</div>
  </header>
  <section class="lv-card"><h2>Leaderboard<span class="lv-hs">${d && d.leaders ? `${fmtN(d.leaders.length)} players · 2+ circuit events` : ""}</span></h2>${leader}
    <div class="lv-note">Circuit events in the window, sorted by Top 8s, then titles, then win %. Best = highest finish as a share of the field. Top 200 players. Elo: eLorcana (elorcana.com), the latest rating in the window for players it tracks.</div></section>
  ${evs.length ? `<section class="lv-card"><h2>Circuit events<span class="lv-hs">${fmtN(evs.length)} · newest first</span></h2>
    <ul class="lv-list">${evs.slice(0, SEASON.evShow).map(e => `<li class="tap lv-evrow"><a href="${href({ e: e.id })}" style="display:flex;gap:10px;align-items:center;color:inherit;text-decoration:none;width:100%;min-width:0">
      <span class="grow"><b>${esc(shortTitle(e))}</b><span class="lv-sub">${esc(fmtDate(e.date))} · ${TIER_PILL(e.tier)} · ${fmtN(e.players)} players</span></span>
      <span class="lv-sub" style="text-align:right">${e.winner && e.winner.handle ? `${glyph("trophy")} ${esc(e.winner.handle)}` : ""}</span></a></li>`).join("")}</ul>
    ${evs.length > SEASON.evShow ? `<button class="lv-b" style="margin-top:12px" data-evshow="1">Show all ${evs.length}</button>` : ""}</section>` : ""}
  <section class="lv-card"><h2>Meta going in<span class="lv-hs">core · as of today</span></h2>${seasonMeta(today)}</section>`;
  for (const h of app.querySelectorAll("th[data-sort]")) h.addEventListener("click", () => {
    const k = h.getAttribute("data-sort");
    if (SEASON.sort === k) SEASON.dir = -SEASON.dir; else { SEASON.sort = k; SEASON.dir = Number(h.getAttribute("data-dir")); }
    rerender();
  });
  const sq = $("#slQ"); if (sq) sq.addEventListener("input", () => { SEASON.q = sq.value; SEASON.show = 50; rerenderSoonFast(); });
  const sa = app.querySelector("[data-sshow]"); if (sa) sa.addEventListener("click", () => { SEASON.show = 1e6; rerender(); });
  const ea = app.querySelector("[data-evshow]"); if (ea) ea.addEventListener("click", () => { SEASON.evShow = 1e6; rerender(); });
}

// ---------------------------------------------------------------------------------------
// qualified players (/live?v=qualified): who earned a championship invite this season. The event
// list and the rules are live/qualify.mjs; /live-api/qualified adds the finishers.
const QUAL = { data: null, q: "", show: 100, evShow: 15 };
function qualLoad() {
  if (QUAL.data) return QUAL.data;
  QUAL.data = "loading";
  const done = v => { QUAL.data = v; const q = Q(); if (q.get("player") || (q.get("v") === "qualified" && !q.get("e"))) rerender(); };
  getJSON("/qualified").then(done).catch(e => done({ error: e.status === 501 ? "off" : "err" }));
  return "loading";
}
// On a profile: one gold pill per region the player has an invite for, or nothing.
function invitePills(uid) {
  const d = qualLoad(), p = d.players && d.players.find(x => x.uid === uid);
  if (!p) return "";
  const by = new Map();
  for (const i of p.invites) if (!by.has(i.region)) by.set(i.region, i);
  return `<div class="lv-chips" style="margin-top:6px">${REGIONS.filter(([k]) => by.has(k)).map(([k, l]) =>
    `<a class="lv-pill gold" style="text-decoration:none" href="${href({ v: "qualified", rg: k })}" title="Invite earned at ${esc(by.get(k).name)}">Qualified: ${esc(l)}</a>`).join("")}</div>`;
}
const ruleText = r => { const R = RULES[r]; return (R.cut === 1 ? "Winner" : `Top ${R.cut}${R.ties ? " plus ties on points" : ""}`) + (R.worlds ? " · winner to Worlds" : ""); };
function renderQualified(app, q) {
  const d = qualLoad();
  const rg = REGIONS.some(([k]) => k === q.get("rg")) ? q.get("rg") : null;
  const head = `${modeSwitch("qualified")}
  <header class="lv-hero"><span class="lv-tag">2026-27 season</span>
    <h2 class="lv-ev-t">Qualified players</h2>
    <div class="lv-ev-s">Who has earned an invite to a regional championship or to Worlds, and where. Worked out from final standings, not an official list.</div>
    ${d.players ? `<div class="lv-chips" style="margin-top:14px">${[[null, "All", d.players.length], ...REGIONS.map(([k, l]) => [k, l, d.counts[k]])].filter(c => c[2]).map(([k, l, n]) =>
      `<a class="lv-b ${rg === k ? "on" : ""}" href="${href({ v: "qualified", rg: k })}" data-keep>${esc(l)} · ${fmtN(n)}</a>`).join("")}</div>` : ""}
  </header>`;
  if (!d.players) {
    app.innerHTML = `${head}<section class="lv-card">${d === "loading" ? `<div class="lv-load">Loading the invites…</div>`
      : `<div class="lv-empty">${d.error === "off" ? "Player histories aren't switched on yet, so there's no list." : "Couldn't load the list just now."}</div>`}</section>`;
    return;
  }
  const sq = QUAL.q.trim().toLowerCase();
  const rows = d.players.map(p => ({ ...p, inv: p.invites.filter(i => !rg || i.region === rg) })).filter(p => p.inv.length);
  // Newest invite first (they come newest first), then by finish.
  rows.sort((a, b) => (a.inv[0].date < b.inv[0].date ? 1 : a.inv[0].date > b.inv[0].date ? -1 : 0)
    || a.inv[0].name.localeCompare(b.inv[0].name) || a.inv[0].place - b.inv[0].place);
  const shown = rows.filter(p => !sq || String(p.handle || "").toLowerCase().includes(sq));
  const vis = shown.slice(0, QUAL.show);
  const invLine = (p, i) => `<div>${rg ? "" : `<span class="lv-pill ${i.region === "worlds" ? "gold" : ""}">${esc(regionName(i.region))}</span> `}${i.event_id
    ? `<a href="${href({ e: i.event_id, p: p.uid })}">${esc(i.name)}</a>` : esc(i.name)} <span class="lv-sub">${i.place === 1 ? "won" : "#" + i.place} · ${esc(fmtDate(i.date))}</span></div>`;
  const evs = d.events.filter(e => !rg || (rg === "worlds" ? RULES[e.rule].worlds : e.region === rg));
  app.innerHTML = `${head}
  <section class="lv-card"><h2>${esc(rg ? regionName(rg) : "All invites")}<span class="lv-hs">${fmtN(rows.length)} players · newest first</span></h2>
    <div class="lv-row" style="margin-bottom:8px"><input class="lv-input" id="qlQ" placeholder="Search a player" value="${esc(QUAL.q)}" aria-label="Search qualified players"></div>
    <div class="lv-tw"><table class="lv-t"><thead><tr><th>Player</th><th>Invite earned at</th></tr></thead><tbody>${vis.map(p =>
      `<tr><td class="lv-pl">${p.uid ? `<a href="${href({ player: p.uid })}"><b>${esc(p.handle || "Player " + p.uid)}</b></a>` : `<b>${esc(p.handle)}</b>`}</td><td style="white-space:normal">${p.inv.map(i => invLine(p, i)).join("")}</td></tr>`).join("")
      || `<tr><td colspan="2" class="lv-empty">Nobody by that name on this list.</td></tr>`}</tbody></table></div>
    ${shown.length > vis.length ? `<button class="lv-b" style="margin-top:12px" data-qshow="1">Show all ${fmtN(shown.length)}</button>` : ""}
    <div class="lv-note">Unofficial. Invites earned, not seats: when someone earns a second invite it can pass down to another player, and that isn't tracked here. Rules and the winners without a profile link: <a href="${esc(d.source)}" target="_blank" rel="noopener">Lorcana Player's season tracker</a>. Events through ${esc(fmtDate(d.updated))}.</div></section>
  <section class="lv-card"><h2>Events<span class="lv-hs">${fmtN(evs.length)} · newest first</span></h2>
    <ul class="lv-list">${evs.slice(0, QUAL.evShow).map(e => { const body = `<span class="grow"><b>${esc(e.name)}</b><span class="lv-sub">${esc(fmtDate(e.date))} · ${esc(regionName(e.region))} · ${esc(ruleText(e.rule))}${e.players ? ` · ${fmtN(e.players)} players` : ""}</span></span>
      <span class="lv-sub" style="text-align:right">${e.partial ? "winner only" : e.invites ? `${e.invites} ${e.invites === 1 ? "invite" : "invites"}` : "results pending"}</span>`;
      return e.players ? `<li class="tap lv-evrow"><a href="${href({ e: e.id })}" style="display:flex;gap:10px;align-items:center;color:inherit;text-decoration:none;width:100%;min-width:0">${body}</a></li>` : `<li class="lv-evrow">${body}</li>`; }).join("")}</ul>
    ${evs.length > QUAL.evShow ? `<button class="lv-b" style="margin-top:12px" data-qevshow="1">Show all ${evs.length}</button>` : ""}</section>`;
  const inp = $("#qlQ"); inp.addEventListener("input", () => { QUAL.q = inp.value; QUAL.show = 100; rerenderSoonFast(); });
  const a = app.querySelector("[data-qshow]"); if (a) a.addEventListener("click", () => { QUAL.show = 1e6; rerender(); });
  const b = app.querySelector("[data-qevshow]"); if (b) b.addEventListener("click", () => { QUAL.evShow = 1e6; rerender(); });
}

// ---------------------------------------------------------------------------------------
// theme toggle (same behaviour as swiss.html)
$("#btnTheme").addEventListener("click", () => {
  const el = document.documentElement;
  const next = el.getAttribute("data-mode") === "dark" ? "light" : "dark";
  let storedMode = null;
  try { storedMode = localStorage.getItem("packsink:themeMode"); } catch {}
  if (storedMode !== "system") { try { localStorage.setItem("packsink:themeMode", next); } catch {} }
  const LIGHT = ["parchment", "sunrise", "watercolor", "daydream"], DARK = ["velvet", "aurora", "black"];
  let name;
  try {
    name = next === "light"
      ? (LIGHT.indexOf(localStorage.getItem("packsink:lightTheme")) >= 0 ? localStorage.getItem("packsink:lightTheme") : "parchment")
      : (DARK.indexOf(localStorage.getItem("packsink:darkTheme")) >= 0 ? localStorage.getItem("packsink:darkTheme") : "aurora");
  } catch { name = next === "light" ? "parchment" : "aurora"; }
  el.setAttribute("data-theme", name);
  el.setAttribute("data-mode", next);
  $("#btnTheme").innerHTML = next === "dark" ? "&#9790;" : "&#9788;";
});
$("#btnTheme").innerHTML = document.documentElement.getAttribute("data-mode") === "dark" ? "&#9790;" : "&#9788;";
syncNotifyBtn();
render();
