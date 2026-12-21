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
//   ...&follow=<uid>              share link: follows that player on open
import * as E from "./engine.mjs";
import { betweenPhases } from "./rph.mjs";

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
function follow(uid, name) {
  if (uid == null || isFollowed(uid)) return;
  follows = [...follows, { uid, name: name || `Player ${uid}`, added: Date.now() }];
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
  odds: new Map(), oddsBusy: false, decks: {}, deckState: "idle", deckDone: 0, deckTotal: 0, siblings: null, prevStandings: null };
let pollTimer = null;

async function openEvent(id) {
  if (EV.id === id && EV.data) return;
  Object.assign(EV, { id, data: null, done: new Set(), model: null, fetched: 0, error: null, odds: new Map(), oddsFailed: null, decks: {},
    deckState: "idle", deckDone: 0, deckTotal: 0, siblings: null, prevStandings: null });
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
  store.set("seen", seen);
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
    if (h.res === "P") msg = `🆕 ${rl}: <b>${esc(p.name)}</b> vs ${esc(h.oppName || "?")}${h.table != null ? ` · table ${h.table}` : ""}`;
    else if (prev && prev.startsWith(`${h.g}:`) || prev) msg = `${h.res === "W" || h.res === "B" ? "✓" : h.res === "L" ? "✗" : "•"} <b>${esc(p.name)}</b> ${esc(resText(h).toLowerCase())} ${esc(rl)}${h.oppName ? ` vs ${esc(h.oppName)}` : ""}`;
    if (!msg) continue;
    toast(msg, { onClick: () => openPlayer(p.uid) });
    if (notifyOn() && document.visibilityState !== "visible") {
      // Plain text: stripping tags alone left "&amp;" in names like "Tom & Jerry".
      try { new Notification("Packs.Ink live", { body: new DOMParser().parseFromString(msg, "text/html").body.textContent, icon: "/icon-192.png", tag: key }); } catch {}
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
  if (q.get("player")) { stopPolling(); return renderProfile(app, Number(q.get("player"))); }
  const id = Number(q.get("e"));
  if (!id) { stopPolling(); EV.id = null; return renderHub(app, soft); }
  if (EV.id !== id) { app.innerHTML = `<div class="lv-load">Loading event ${id}…</div>`; openEvent(id).then(() => startPolling()); return; }
  if (!EV.data) { app.innerHTML = EV.error ? eventError() : `<div class="lv-load">Loading event ${id}…</div>`; return; }
  renderEvent(app, q);
  // Back from a profile (which stops polling) lands here with the event already loaded.
  if (!pollTimer && !finished(EV.data.event)) startPolling();
  const p = Number(q.get("p"));
  const pop = $(".lv-pop");
  if (p && EV.model && EV.model.players.has(p)) showPlayer(p, pop);
  else if (pop) { pop.remove(); document.body.style.overflow = ""; }
}
function stopPolling() { clearInterval(pollTimer); pollTimer = null; }
function eventError() {
  return `<div class="lv-card"><div class="lv-err">${esc(EV.error)}</div><a class="lv-b" href="/live">← All events</a></div>`;
}
function handleFollowLink(q) {
  const uid = Number(q.get("follow"));
  q.delete("follow");
  history.replaceState(null, "", "/live" + (q.toString() ? "?" + q : ""));
  if (!uid || isFollowed(uid)) return;
  const name = (EV.model && EV.model.players.get(uid) || {}).name || q.get("n") || null;
  follow(uid, name);
  toast(`Following <b>${esc(name || "this player")}</b>. They get a tile on every event page they play.`,
    { action: { label: "Undo", run: () => { unfollow(uid); rerender(); } } });
}

// ---------- hub ----------
const HUB = { now: null, upcoming: null, recent: null, search: null, searchQ: "", players: null, playersQ: "", profilesOn: null };
function renderHub(app, soft) {
  if (!soft || !app.querySelector("#hubQ")) {
    app.innerHTML = `
    <div class="lv-card">
      <h2>Track any event</h2>
      <form class="lv-row" id="hubForm" autocomplete="off">
        <input class="lv-input" id="hubQ" placeholder="Paste a Play Hub event link or ID, or search by event or store name" value="${esc(HUB.searchQ)}" aria-label="Event link, ID or name">
        <button class="lv-b" type="submit">Go</button>
      </form>
      <div id="hubSearch"></div>
      <div class="lv-note">Works for any Lorcana event on the Play Hub: a DLC, a CCQ, a Set Championship, your Friday night. Standings, cut odds, meta and matchups are worked out live from the round results.</div>
    </div>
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
    else { await navigator.clipboard.writeText(url); toast(`🔗 Link copied. Opening it follows ${esc(name)}.`); }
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
const TABS = [["overview", "Overview"], ["pairings", "Pairings"], ["standings", "Standings"], ["meta", "Meta"], ["matchups", "Matchups"], ["decks", "Decks"], ["top", "Top cut"]];
function roundLabel(m, g) {
  const r = m.rounds.find(x => x.g === g);
  if (!r) return `Round ${g}`;
  if (r.type === "cut") return E.bracket(m).find(b => b.g === g)?.label || `Top cut ${r.n}`;
  return `Round ${m.swissRounds.indexOf(r) + 1}`;
}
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
  const tab = TABS.some(t => t[0] === q.get("t")) ? q.get("t") : "overview";
  const st = statusLine(m);
  const r = st.r;
  const prog = r && r.total ? r.reported / r.total : null;
  const where = [ev.store && ev.store.name, [ev.store && ev.store.city, ev.store && ev.store.state].filter(Boolean).join(", "), ev.store && ev.store.country].filter(Boolean).join(" · ");
  const players = (EV.data.regs || []).length || ev.starting || m.standings.length;
  // Decks: when lists are out, or still could be (a running event whose phases show lists).
  const tabs = TABS.filter(([k]) => k !== "top" || m.cutRounds.length)
    .filter(([k]) => k !== "decks" || hasLists(m) || (!finished(ev) && ev.phases.some(p => p.lists_shown)));
  app.innerHTML = `
  <div class="lv-card">
    <div class="lv-ev-h">
      <div style="flex:1;min-width:0">
        <div class="lv-live"><span class="lv-dot ${st.live ? "on" : ""}"></span>${esc(st.text)}${r && r.total ? ` <span class="lv-muted" style="font-weight:600;text-transform:none;letter-spacing:0">· ${r.reported}/${r.total} reported</span>` : ""}</div>
        <h2 class="lv-ev-t" style="margin-top:6px">${esc(ev.name)}</h2>
        <div class="lv-ev-s">${esc([fmtDate(ev.start, ev.tz), where, ev.format, players ? `${fmtN(players)} registered` : ""].filter(Boolean).join(" · "))}</div>
        <div class="lv-ev-s"><a href="https://tcg.ravensburgerplay.com/events/${ev.id}" target="_blank" rel="noopener">Play Hub ↗</a>
          · updated <span data-ago="${esc(EV.data.fetched)}">${esc(ago(EV.data.fetched))}</span>${EV.loading ? " · refreshing…" : ""}
          · <a href="#" id="btnCsv">Standings CSV</a> · <a href="#" id="btnLink">Copy link</a>${EV.data.replay ? ` · <span class="lv-pill gold">replay</span>` : ""}</div>
        ${st.idle ? `<div class="lv-ev-s lv-muted">No round clock or Play Hub update since ${esc(fmtDate(st.idle, ev.tz))}, ${esc(fmtTime(st.idle, ev.tz))}. The store may have finished without closing the event.</div>` : ""}
        ${prog != null && st.live ? `<div class="lv-prog" title="${r.reported} of ${r.total} tables reported"><i style="width:${(prog * 100).toFixed(1)}%"></i></div>` : ""}
      </div>
      ${st.idle ? "" : clockHtml(ev)}
    </div>
    ${EV.error ? `<div class="lv-err">${esc(EV.error)}</div>` : ""}
  </div>
  <nav class="lv-tabs" aria-label="Event sections">${tabs.map(([k, l]) => `<a href="${href({ e: ev.id, t: k === "overview" ? null : k, cut: q.get("cut") })}" class="${k === tab ? "on" : ""}" data-keep>${l}</a>`).join("")}</nav>
  <div id="tab">${TAB_RENDER[tab](m, q)}</div>`;
  wireEvent(app, m, tab);
}

function wireEvent(app, m, tab) {
  $("#btnCsv").addEventListener("click", e => { e.preventDefault(); downloadCsv(m); });
  $("#btnLink").addEventListener("click", async e => { e.preventDefault(); try { await navigator.clipboard.writeText(location.href); toast("🔗 Link copied."); } catch {} });
  for (const b of app.querySelectorAll("[data-cut]")) b.addEventListener("click", () => {
    const qq = cur(); qq.cut = b.getAttribute("data-cut"); go(qq, { replace: true, keepScroll: true }); scheduleOdds();
  });
  const s = $("#stQ"); if (s) s.addEventListener("input", () => { STATE.stQ = s.value; STATE.stShow = 100; rerenderSoonFast(); });
  const ps = $("#prQ"); if (ps) ps.addEventListener("input", () => { STATE.prQ = ps.value; STATE.prShow = 120; rerenderSoonFast(); });
  const cs = $("#cdQ"); if (cs) cs.addEventListener("input", () => { STATE.cdQ = cs.value; rerenderSoonFast(); });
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
const STATE = { stQ: "", stShow: 100, prQ: "", prShow: 120, metaBy: "pair", mxBy: "pair", mxMin: 12, cdQ: "", cdSort: "decks", cdShow: 60 };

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
    rings.push(s.rank <= (cut || 0) ? `<span class="lv-pill gold">Top ${cut} · #${s.rank}</span>` : `<span class="lv-pill">#${s.rank} after Swiss</span>`);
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
  TAB_RENDER = { overview, pairings, standingsTab, meta, matchups, decks, top };
  TAB_RENDER.standings = standingsTab;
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
  const sib = siblingsCard(m);
  const champ = E.champion(m);
  return `
  ${mine.length ? `<div class="lv-card"><h2>Players you follow · ${mine.length}</h2><div class="lv-tiles">${mine.map(p => tile(m, p, od)).join("")}</div></div>` : ""}
  <div class="lv-kpis" style="margin-bottom:13px">
    <div class="lv-kpi"><div class="lv-kpi-l">Played</div><div class="lv-kpi-v">${fmtN(field)}</div><div class="lv-kpi-n">${[st.length - field ? `${st.length - field} no-shows` : "", drops ? `${drops} dropped` : ""].filter(Boolean).join(" · ") || "&nbsp;"}</div></div>
    <div class="lv-kpi"><div class="lv-kpi-l">Round</div><div class="lv-kpi-v">${cur ? esc(roundLabel(m, cur.g).replace("Round ", "")) : "–"}</div><div class="lv-kpi-n">${m.swissPlanned ? `${m.swissPlanned} Swiss${m.cutSize ? ` + Top ${m.cutSize}` : ""}` : "&nbsp;"}</div></div>
    <div class="lv-kpi"><div class="lv-kpi-l">Undefeated</div><div class="lv-kpi-v">${fmtN(und.length)}</div><div class="lv-kpi-n">draws allowed</div></div>
    ${champ != null ? `<div class="lv-kpi tap" data-player="${champ}"><div class="lv-kpi-l">Winner</div><div class="lv-kpi-v" style="font-size:1rem">🏆 ${esc(m.players.get(champ).name)}</div><div class="lv-kpi-n">${esc(E.pairLabel(m.players.get(champ).pair))}</div></div>`
      : `<div class="lv-kpi"><div class="lv-kpi-l">${swissDone ? "Top seed" : "Leader"}</div><div class="lv-kpi-v" style="font-size:1rem">${st[0] ? esc(m.players.get(st[0].uid).name) : "–"}</div><div class="lv-kpi-n">${st[0] ? `${E.recordStr(st[0])} · ${st[0].pts} pts` : "&nbsp;"}</div></div>`}
  </div>
  <div class="lv-grid">
    <div class="lv-stack">
      ${cutCard}
      ${invites}
      ${d2 ? day2Card(m, d2, od) : ""}
    </div>
    <div class="lv-stack">
      <div class="lv-card"><h2>Standings<span class="lv-sp"></span><a class="lv-sub" href="${href({ e: m.event.id, t: "standings" })}" data-keep>All ›</a></h2>${miniStandings(m, 8)}</div>
      ${st.length ? `<div class="lv-card"><h2>Records ${cur && cur.status !== "COMPLETE" ? "now" : cur ? `after ${esc(roundLabel(m, cur.g).toLowerCase())}` : ""}</h2>
        <div class="lv-hist">${buckets.map(b => `<div><em>${fmtN(b.n)}</em><i style="height:${(b.n / bmax * 100).toFixed(1)}%;${b.losses >= 3 ? "opacity:.4" : b.losses === 2 ? "opacity:.65" : ""}"></i><span>${b.label}</span></div>`).join("")}</div>
        <div class="lv-note">By losses; draws are not losses here. Dropped players left out.</div></div>` : ""}
      ${und.length && und.length <= 24 ? `<div class="lv-card"><h2>Undefeated · ${und.length}</h2><ul class="lv-list">${und.map(s => { const p = m.players.get(s.uid); return `<li class="tap" data-player="${s.uid}">${pname(s.uid, p.name, p.pair, { tap: false })}<span class="grow"></span><span class="lv-sub">${esc(E.recordStr(s))}</span></li>`; }).join("")}</ul></div>` : und.length ? undefeatedPairs(m, und) : ""}
      ${sib}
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
  const st = m.standings.slice(0, n);
  if (!st.length) return `<div class="lv-empty">Standings start after round 1 results come in.</div>`;
  return `<table class="lv-t"><tbody>${st.map(s => { const p = m.players.get(s.uid); return `<tr class="tap ${isFollowed(s.uid) ? "me" : ""}" data-player="${s.uid}"><td class="n lv-muted">${s.rank}</td><td class="lv-pl">${pname(s.uid, p.name, p.pair, { tap: false })}</td><td class="n">${esc(E.recordStr(s))}</td><td class="n lv-muted">${s.pts}</td></tr>`; }).join("")}</tbody></table>`;
}
// Same store, same weekend: the rest of a DLC (side events, CCQ, the other main event).
function siblingsCard(m) {
  const ev = m.event;
  const storeName = ev.store && ev.store.name;
  if (!storeName || storeName.length < 3) return "";
  if (EV.siblings == null) {
    EV.siblings = "loading";
    const d = ev.start ? new Date(ev.start) : new Date();
    const from = new Date(d.getTime() - 2 * 864e5).toISOString().slice(0, 10);
    const to = new Date(d.getTime() + 3 * 864e5).toISOString().slice(0, 10);
    const qn = storeName.replace(/[^\p{L}\p{N} .,'&()\-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 60);
    getJSON(`/search?q=${encodeURIComponent(qn)}&from=${from}&to=${to}`)
      // Only if the page still shows this event: a late answer for A must not land on B.
      .then(d => { if (EV.id !== ev.id) return; EV.siblings = (d.events || []).filter(x => x.id !== ev.id && (!x.store_id || !ev.store.id || x.store_id === ev.store.id)); rerender(); })
      .catch(() => { if (EV.id === ev.id) EV.siblings = []; });
    return "";
  }
  if (EV.siblings === "loading" || !EV.siblings.length) return "";
  const byDay = new Map();
  for (const x of EV.siblings.slice().sort((a, b) => String(a.start).localeCompare(String(b.start)))) {
    const k = fmtDate(x.start, ev.tz); if (!byDay.has(k)) byDay.set(k, []); byDay.get(k).push(x);
  }
  return `<div class="lv-card"><h2>Same weekend at ${esc(storeName)} · ${EV.siblings.length}</h2>
    ${[...byDay].map(([day, xs]) => `<div class="lv-sub" style="margin-top:6px">${esc(day)}</div><ul class="lv-list">${xs.map(x => `<li class="tap"><a href="${href({ e: x.id })}" style="display:flex;gap:8px;width:100%;color:inherit;text-decoration:none;min-width:0">
      <span class="grow">${esc(x.name)}</span><span class="lv-sub">${x.players > 1 ? fmtN(x.players) : ""}${x.status === "inProgress" ? " · live" : ""}</span></a></li>`).join("")}</ul>`).join("")}</div>`;
}

// ---------- pairings ----------
function pairings(m, q) {
  const paired = m.rounds.filter(r => r.matches && r.matches.length);
  if (!paired.length) return `<div class="lv-card"><div class="lv-empty">Round 1 pairings aren't posted yet.</div></div>`;
  const g = Number(q.get("r")) || (m.current && m.current.matches ? m.current.g : paired[paired.length - 1].g);
  const r = m.rounds.find(x => x.g === g) || paired[paired.length - 1];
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
  return `<div class="lv-card">
    <div class="lv-chips" style="margin-bottom:10px">${paired.map(x => `<a class="lv-b ${x.g === r.g ? "on" : ""}" href="${href({ e: m.event.id, t: "pairings", r: x.g })}" data-keep>${esc(x.type === "cut" ? roundLabel(m, x.g) : "R" + (m.swissRounds.indexOf(x) + 1))}</a>`).join("")}</div>
    <div class="lv-row" style="margin-bottom:6px"><input class="lv-input" id="prQ" placeholder="Search a player or table" value="${esc(STATE.prQ)}" aria-label="Search pairings"></div>
    <div class="lv-sub" style="margin-bottom:6px">${esc(roundLabel(m, r.g))} · ${r.reported}/${r.total} reported${r.status === "COMPLETE" ? " · final" : ""} · records shown are before this round${rows.some(x => x.mm[12] === "f") ? " · ★ feature match" : ""}</div>
    ${shown.map(({ mm, mine }) => `<div class="lv-pr ${mine ? "me" : ""}"><span class="tb">${mm[12] === "f" ? "★" : ""}${mm[0] ?? ""}</span>
      ${side(mm[1], mm[2], mm[3], mm[7] === "a" || mm[7] === "y")}<span class="rs">${result(mm)}</span><span class="b">${side(mm[4], mm[5], mm[6], mm[7] === "b")}</span></div>`).join("")}
    ${!rows.length ? `<div class="lv-empty">No tables match.</div>` : ""}
    ${rows.length > shown.length ? `<button class="lv-b" style="margin-top:10px" data-set="prShow=${STATE.prShow + 200}">Show more (${rows.length - shown.length} left)</button>` : ""}
  </div>`;
}

// ---------- standings ----------
function standingsTab(m, q) {
  const st = m.standings;
  if (!st.length) return `<div class="lv-card"><div class="lv-empty">Standings start after round 1 results come in.</div></div>`;
  const od = oddsNow();
  const target = currentTarget();
  const line = E.cutLine(st, target);
  const d2 = E.day2Rule(m);
  const qq = STATE.stQ.trim().toLowerCase();
  let rows = st;
  if (qq) rows = rows.filter(s => (m.players.get(s.uid).name || "").toLowerCase().includes(qq) || E.pairLabel(m.players.get(s.uid).pair).toLowerCase().includes(qq) || (m.players.get(s.uid).archetype || "").toLowerCase().includes(qq));
  const shown = rows.slice(0, STATE.stShow);
  const showOdds = od && !swissOver(m);
  const d1Open = d2 && !m.swissRounds.slice(0, d2.afterRound).every(r => r.status === "COMPLETE");
  let lastD2 = null;
  if (d2 && !qq) { const idx = st.findIndex(s => s.l + s.d > d2.maxLosses); if (idx > 0) lastD2 = st[idx - 1].uid; }
  return `<div class="lv-card">
    <div class="lv-row" style="margin-bottom:8px"><input class="lv-input" id="stQ" placeholder="Search a player, ink pair or deck" value="${esc(STATE.stQ)}" aria-label="Search standings">
      ${cutTargets(m).list.length ? `<span class="lv-chips lv-hide-s">${cutTargets(m).list.map(c => `<button class="lv-b ${c === target ? "on" : ""}" data-cut="${c}">Top ${c}</button>`).join("")}</span>` : ""}</div>
    <div class="lv-tw"><table class="lv-t">
      <thead><tr><th class="n">#</th><th>Player</th><th class="lv-hide-s">Deck</th><th class="n">Record</th><th class="n">Pts</th><th class="n">OMW</th><th class="n lv-hide-s">GW</th><th class="n lv-hide-s">OGW</th>${showOdds ? `<th class="n">Top ${od.cut}</th>` : ""}${d1Open && od && od.day2 ? `<th class="n">Day 2</th>` : ""}</tr></thead>
      <tbody>${shown.map(s => {
        const p = m.players.get(s.uid);
        const isLine = !qq && target && s.rank === target;
        const cls = [isFollowed(s.uid) ? "me" : "", isLine ? "line" : s.uid === lastD2 && d1Open ? "line2" : "", "tap"].join(" ");
        return `<tr class="${cls}" data-player="${s.uid}"><td class="n lv-muted">${s.rank}</td><td class="lv-pl">${pname(s.uid, p.name, p.pair, { tap: false })}${p.dropped ? ` <span class="lv-pill">drop</span>` : ""}</td>
          <td class="lv-hide-s lv-sub">${esc(p.archetype ? p.archetype : E.pairLabel(p.pair))}</td><td class="n">${esc(E.recordStr(s))}</td><td class="n"><b>${s.pts}</b></td>
          <td class="n">${pct(s.omw, 1)}</td><td class="n lv-hide-s">${pct(s.gwp, 1)}</td><td class="n lv-hide-s">${pct(s.ogw, 1)}</td>
          ${showOdds ? `<td class="n">${pctOdds(od.odds.get(s.uid) ?? 0)}</td>` : ""}${d1Open && od && od.day2 ? `<td class="n">${pctOdds(od.day2.get(s.uid) ?? 0)}</td>` : ""}</tr>`;
      }).join("")}</tbody></table></div>
    ${rows.length > shown.length ? `<button class="lv-b" style="margin-top:10px" data-set="stShow=${STATE.stShow + 300}">Show more (${rows.length - shown.length} left)</button>` : ""}
    <div class="lv-note">Worked out from every reported result with the Play Hub's tiebreakers (match points, then OMW, game win %, OGW; percentages floored at 33%). The gold dashed line is the Top ${target || "cut"}${line ? ` (${line.line} pts now)` : ""}${lastD2 ? "; the dotted line is the last player inside Day 2 right now" : ""}. Rows update as tables report, so they can run ahead of the Play Hub's own standings page.</div>
  </div>`;
}

// ---------- meta ----------
function meta(m) {
  const archAvail = [...m.players.values()].some(p => p.archetype);
  const by = archAvail ? STATE.metaBy : "pair";
  const t = E.metaTable(m, by === "arch" ? "arch" : "pair");
  if (!t.rows.length) return `<div class="lv-card"><div class="lv-empty">Ink pairs show once round 1 is paired. ${m.event.phases.some(p => p.pairs_shown) ? "" : "This event doesn't show ink pairs to opponents, so there may be none."}</div></div>`;
  const inkShare = new Map();
  for (const r of t.rows) for (const i of r.key.split("|")[0].split("-")) if (i) inkShare.set(i, (inkShare.get(i) || 0) + r.players / 2);
  const totInk = [...inkShare.values()].reduce((a, b) => a + b, 0) || 1;
  const anyDay2 = t.rows.some(r => r.day2), anyCut = t.rows.some(r => r.cut);
  const best = E.bestOfPairs(m);
  return `<div class="lv-card"><h2>Field by ${by === "arch" ? "deck" : "ink pair"}<span class="lv-sp"></span>
      ${archAvail ? `<span class="lv-chips"><button class="lv-b ${by === "pair" ? "on" : ""}" data-set="metaBy=pair">Ink pairs</button><button class="lv-b ${by === "arch" ? "on" : ""}" data-set="metaBy=arch">Decks</button></span>`
        : hasLists(m) ? `<a class="lv-b" href="${href({ e: m.event.id, t: "decks" })}" data-keep>Lists are public: load them to split by deck ›</a>` : ""}</h2>
    <div class="lv-tw"><table class="lv-t"><thead><tr><th>${by === "arch" ? "Deck" : "Ink pair"}</th><th class="n">Players</th><th style="min-width:80px">Share</th><th class="n">Win %</th><th class="lv-hide-s" title="95% range">Range</th><th class="n lv-hide-s">W-L-D</th>${anyDay2 ? `<th class="n">Day 2</th>` : ""}${anyCut ? `<th class="n">Top cut</th>` : ""}<th class="lv-hide-s">Best</th></tr></thead>
    <tbody>${t.rows.map(r => {
      const pair = r.key.split("|")[0];
      const wrCls = r.n >= 20 ? (r.wr >= 0.52 ? "lv-w" : r.wr < 0.48 ? "lv-l" : "") : "lv-muted";
      return `<tr><td><span class="lv-pair">${inks(pair)} ${esc(by === "arch" ? archKeyLabel(r.key) : E.pairLabel(pair))}</span></td><td class="n">${fmtN(r.players)}</td>
        <td><div class="lv-bar" title="${pct(r.share, 1)}"><i style="width:${Math.min(100, r.share * 100 / Math.max(...t.rows.map(x => x.share)) * 1).toFixed(1)}%;background:${INK_COLOR[pair.split("-")[0]] || "var(--accent)"}"></i></div><span class="lv-sub">${pct(r.share, 1)}</span></td>
        <td class="n ${wrCls}">${r.n ? pct(r.wr, 1) : "–"}</td>
        <td class="lv-hide-s">${r.n >= 10 ? ciBar(r) : ""}</td>
        <td class="n lv-hide-s lv-sub">${r.w}-${r.l}-${r.d}</td>
        ${anyDay2 ? `<td class="n">${r.day2} <span class="lv-sub">${pct(r.day2 / r.players)}</span></td>` : ""}${anyCut ? `<td class="n">${r.cut || ""}</td>` : ""}
        <td class="lv-hide-s">${r.best ? `<span data-player="${r.best.uid}" style="cursor:pointer">#${r.best.rank} ${esc(r.best.name)}</span>` : ""}</td></tr>`;
    }).join("")}</tbody></table></div>
    <div class="lv-note">${fmtN(t.known)} of ${fmtN(t.field)} players with a known ${by === "arch" ? "deck" : "ink pair"}. Win % leaves out mirror matches, byes and round-1 no-shows; draws count as half a win. The range bar is the 95% interval: wide bars are small samples, so read them loosely.${by === "arch" ? " Decks are named from the published lists by Packs.Ink's archetype rules (the same ones as the Tournaments tab)." : ""}</div>
  </div>
  <div class="lv-grid">
    <div class="lv-card"><h2>Ink share</h2>${[...inkShare].sort((a, b) => b[1] - a[1]).map(([i, n]) => `<div class="lv-row" style="margin:5px 0">${inks(i + "-" + i).replace(/(<img[^>]*>)\1/, "$1")}<span style="width:70px">${esc(E.pairLabel(i))}</span><div class="lv-bar" style="flex:1"><i style="width:${(n / totInk * 100 / (Math.max(...inkShare.values()) / totInk)).toFixed(1)}%;background:${INK_COLOR[i]}"></i></div><span class="lv-sub" style="width:44px;text-align:right">${pct(n / totInk, 1)}</span></div>`).join("")}
      <div class="lv-note">Each player counts half to each of their two inks.</div></div>
    <div class="lv-card"><h2>Best finish by ink pair</h2><ul class="lv-list">${best.map(b => `<li class="tap" data-player="${b.uid}"><span class="lv-pair">${inks(b.pair)}</span><span class="grow"><b>${esc(b.name)}</b> <span class="lv-sub">${esc(b.archetype || E.pairLabel(b.pair))}</span></span><span class="lv-sub">#${b.rank} · ${esc(b.record)}</span></li>`).join("")}</ul>
      <div class="lv-note">The best-ranked player on each two-ink pair in the current standings.</div></div>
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

// ---------- top cut ----------
function top(m) {
  const br = E.bracket(m);
  if (!br.length) return `<div class="lv-card"><div class="lv-empty">This event has no top cut.</div></div>`;
  const st = m.standings;
  const seed = new Map(st.map(s => [s.uid, s.rank]));
  const champ = E.champion(m);
  const cutN = m.cutSize || 8;
  const seeds = st.slice(0, cutN);
  const order = [];
  // Seeding view before the bracket is paired: 1v8, 4v5, 2v7, 3v6 style from the cut size.
  const side = (uid, name, won, games) => uid == null ? `<div class="lv-br-p"><span class="lv-muted">—</span></div>`
    : `<div class="lv-br-p ${won ? "won" : ""}" data-player="${uid}"><span class="sd">${seed.get(uid) || ""}</span>${pname(uid, name, (m.players.get(uid) || {}).pair, { tap: false })}<span class="g">${games ?? ""}</span></div>`;
  const cols = br.map(r => `<div><div class="lv-h2" style="text-align:center">${esc(r.label)}</div><div class="lv-br-c">${(r.matches.length ? r.matches : []).map(mm => {
    const aw = mm.res === "a", bw = mm.res === "b";
    const ga = mm.res === "p" ? "" : aw ? mm.gw : bw ? mm.gl : mm.gw, gb = mm.res === "p" ? "" : bw ? mm.gw : aw ? mm.gl : mm.gl;
    return `<div class="lv-br-m">${side(mm.a, mm.aName, aw, ga)}${side(mm.b, mm.bName, bw, gb)}${mm.res === "p" && mm.table != null ? `<div class="lv-sub" style="padding:2px 8px">table ${mm.table}</div>` : ""}</div>`;
  }).join("") || `<div class="lv-empty">Not paired yet</div>`}</div></div>`).join("");
  const cp = champ ? m.players.get(champ) : null;
  return `${cp ? `<div class="lv-card" style="text-align:center"><div style="font-size:2rem">🏆</div><div class="lv-ev-t">${esc(cp.name)}</div>
      <div class="lv-ev-s">${inks(cp.pair, true)} ${esc(cp.archetype ? archKeyLabel(`${cp.pair}|${cp.archetype}`) : E.pairLabel(cp.pair))} · ${esc(E.recordStr(playerStats(m, champ) || { w: 0, l: 0, d: 0 }))} in the Swiss</div></div>` : ""}
  <div class="lv-card"><h2>Bracket</h2><div class="lv-br">${cols}</div></div>
  <div class="lv-card"><h2>Top ${cutN} seeds</h2><ul class="lv-list">${seeds.map(s => { const p = m.players.get(s.uid); const out = br.some(r => r.matches.some(mm => (mm.a === s.uid && mm.res === "b") || (mm.b === s.uid && mm.res === "a")));
    return `<li class="tap" data-player="${s.uid}" style="${out ? "opacity:.6" : ""}"><span class="lv-muted" style="width:20px">${s.rank}</span>${pname(s.uid, p.name, p.pair, { tap: false })}<span class="grow lv-sub">${esc(p.archetype ? archKeyLabel(`${p.pair}|${p.archetype}`) : E.pairLabel(p.pair))}</span><span class="lv-sub">${esc(E.recordStr(s))}</span>${s.uid === champ ? `<span class="lv-pill gold">Champion</span>` : out ? `<span class="lv-pill">out</span>` : ""}</li>`; }).join("")}</ul>
    ${st[cutN] ? `<div class="lv-note">${esc(m.players.get(st[cutN].uid).name)} just missed in ${cutN + 1}th on ${st[cutN].pts} points.</div>` : ""}</div>`;
}

// ---------------------------------------------------------------------------------------
// player card
function openPlayer(uid) {
  const q = cur(); q.p = uid; go(q, { keepScroll: true });
}
function closePlayer() { const q = cur(); delete q.p; go(q, { keepScroll: true }); }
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
        <div class="lv-ev-s">${inks(p.pair, true)} ${esc(p.archetype ? archKeyLabel(`${p.pair}|${p.archetype}`) : E.pairLabel(p.pair) || "Ink pair not posted")}${deck ? " · list posted" : ""}${p.dropped ? " · dropped" : ""}</div></div>
    </div>
    <div class="lv-row" style="margin:10px 0;flex-wrap:wrap">
      <button class="lv-b ${isFollowed(uid) ? "on" : ""}" data-follow="${uid}" data-name="${esc(p.name)}">${isFollowed(uid) ? "★ Following" : "☆ Follow"}</button>
      <button class="lv-b" data-share="${uid}" data-name="${esc(p.name)}">Share</button>
      <a class="lv-b" href="${href({ player: uid })}" id="lnkProfile">All events ›</a>
    </div>
    <div class="lv-kpis">
      <div class="lv-kpi"><div class="lv-kpi-l">${p.place ? "Place" : swissOver(m) ? "Seed" : "Standing"}</div><div class="lv-kpi-v">${p.place ? "#" + p.place : s ? "#" + s.rank : "–"}</div><div class="lv-kpi-n">${esc(cutNote(m, p) || `of ${fmtN(m.standings.length)} in standings`)}</div></div>
      <div class="lv-kpi"><div class="lv-kpi-l">Record</div><div class="lv-kpi-v">${s ? esc(E.recordStr(s)) : "–"}</div><div class="lv-kpi-n">${s ? `${s.pts} pts` : "&nbsp;"}</div></div>
      <div class="lv-kpi"><div class="lv-kpi-l">OMW · GW</div><div class="lv-kpi-v" style="font-size:1rem">${s ? `${pct(s.omw, 1)} · ${pct(s.gwp, 1)}` : "–"}</div><div class="lv-kpi-n">${s ? `OGW ${pct(s.ogw, 1)}` : "&nbsp;"}</div></div>
      ${od && !swissOver(m) ? `<div class="lv-kpi"><div class="lv-kpi-l">Top ${od.cut} chance</div><div class="lv-kpi-v">${pctOdds(od.odds.get(uid) ?? 0)}</div><div class="lv-kpi-n">${od.day2 && od.day2.has(uid) ? `Day 2: ${pctOdds(od.day2.get(uid))}` : "&nbsp;"}</div></div>` : ""}
    </div>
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
          return `<tr><td class="lv-muted" style="white-space:nowrap">${esc(roundLabel(m, h.g).replace("Round ", "R"))}</td><td class="lv-sub">${h.table != null ? "T" + h.table : ""}</td>
            <td class="lv-pl">${h.opp != null ? `<span data-player="${h.opp}" style="cursor:pointer">${pname(h.opp, h.oppName, (o && o.pair) || h.oppPair, { tap: false })}</span>` : `<span class="lv-muted">${h.res === "B" ? "Bye" : "No opponent"}</span>`}</td>
            <td class="n ${resClass(h.res)}">${esc(resText(h))}</td></tr>`;
        }).join("")}</tbody></table>` : `<div class="lv-empty">No rounds yet.</div>`}</div>
        ${deck ? `<div class="lv-card"><h2>Decklist<span class="lv-sp"></span><span class="lv-sub">${deck.cards.reduce((a, c) => a + c[2], 0)} cards</span></h2>${deckView(deck)}</div>`
          : p.deck && EV.deckState !== "done" ? `<div class="lv-card"><h2>Decklist</h2><button class="lv-b" id="btnOneDeck">Show list</button></div>`
          : `<div class="lv-card"><h2>Decklist</h2><div class="lv-empty">Not public yet.</div></div>`}
      </div>
    </div>
  </div>`;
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
const PROFILES = new Map();
function renderProfile(app, uid) {
  const got = PROFILES.get(uid);
  if (!got) {
    app.innerHTML = `<div class="lv-load">Loading player…</div>`;
    PROFILES.set(uid, "loading");
    getJSON(`/player/${uid}`).then(d => { PROFILES.set(uid, d); render(); })
      .catch(e => { PROFILES.set(uid, { error: e.status === 404 ? "notfound" : e.status === 501 ? "off" : "err" }); render(); });
    return;
  }
  if (got === "loading") return;
  if (got.error) {
    const f = follows.find(x => x.uid === uid);
    app.innerHTML = `<div class="lv-card"><h2>${esc(f ? f.name : "Player")}</h2><div class="lv-empty">${got.error === "off" ? "Player histories aren't switched on yet."
      : got.error === "notfound" ? "No competitive events on record for this player yet. Profiles list DLCs, CCQs, championships and other big events only." : "Couldn't load this player just now."}</div>
      <a class="lv-b" href="/live">← All events</a></div>`;
    return;
  }
  const { player, summary: s, events } = got;
  app.innerHTML = `<div class="lv-card">
    <div class="lv-row" style="gap:12px;align-items:center"><span class="lv-av lg">${esc(initials(player.handle))}</span>
      <div style="flex:1;min-width:0"><div class="lv-ev-t">${esc(player.handle)}</div>
      <div class="lv-ev-s">${esc([`${fmtN(s.events)} competitive events`, s.first_seen && `since ${fmtDate(s.first_seen)}`, (s.countries || []).join(", ")].filter(Boolean).join(" · "))}</div>
      ${player.handles && player.handles.length > 1 ? `<div class="lv-sub">Also played as ${player.handles.slice(1, 6).map(h => esc(h.handle)).join(", ")}</div>` : ""}</div>
      <button class="lv-b ${isFollowed(uid) ? "on" : ""}" data-follow="${uid}" data-name="${esc(player.handle)}">${isFollowed(uid) ? "★ Following" : "☆ Follow"}</button></div>
    <div class="lv-kpis" style="margin-top:12px">
      <div class="lv-kpi"><div class="lv-kpi-l">Record</div><div class="lv-kpi-v">${s.w}-${s.l}${s.d ? "-" + s.d : ""}</div><div class="lv-kpi-n">${s.win_pct != null ? s.win_pct + "%" : "–"} match wins</div></div>
      <div class="lv-kpi"><div class="lv-kpi-l">Top 8s</div><div class="lv-kpi-v">${fmtN(s.top8)}</div><div class="lv-kpi-n">Top 32: ${fmtN(s.top32)}</div></div>
      <div class="lv-kpi"><div class="lv-kpi-l">Best finish</div><div class="lv-kpi-v">${s.best ? "#" + s.best.place : "–"}</div><div class="lv-kpi-n">${s.best ? esc(`${s.best.name} (${fmtN(s.best.players)})`) : "&nbsp;"}</div></div>
      <div class="lv-kpi"><div class="lv-kpi-l">Last seen</div><div class="lv-kpi-v" style="font-size:1rem">${esc(fmtDate(s.last_seen))}</div><div class="lv-kpi-n">&nbsp;</div></div>
    </div></div>
  <div class="lv-card"><h2>Events</h2><div class="lv-tw"><table class="lv-t"><thead><tr><th>Date</th><th>Event</th><th class="lv-hide-s">Where</th><th class="n">Players</th><th class="n">Record</th><th class="n">Place</th></tr></thead>
    <tbody>${events.map(e => `<tr class="tap"><td class="lv-sub" style="white-space:nowrap">${esc(e.date)}</td><td><a href="${href({ e: e.id, p: uid })}">${esc(e.name)}</a> <span class="lv-pill">${esc(e.tier)}</span></td>
      <td class="lv-hide-s lv-sub">${esc([e.city, e.state, e.country].filter(Boolean).join(", "))}</td><td class="n">${fmtN(e.players)}</td><td class="n">${e.w}-${e.l}${e.d ? "-" + e.d : ""}</td>
      <td class="n">${e.place ? `<b class="${e.place <= 8 ? "lv-star" : ""}">#${e.place}</b>` : "–"}</td></tr>`).join("")}</tbody></table></div>
    <div class="lv-note">Competitive events only (Disney Lorcana Challenges, CCQs, championships and events of 64+ players), from the Play Hub's public results. Local and store events are left out.</div></div>`;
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
