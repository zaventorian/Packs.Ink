// /compete: Lorcana events, players and seasons, inside the Packs.Ink app (LiveView in Index.html
// lazy-loads this file the first time the page opens).
//
// Everything about one event is computed here from four /live-api shapes (live/rph.mjs): the
// event + roster, each round's matches, decklists, and the event lists. Standings, tiebreakers,
// cut odds, meta and matchups come from live/engine.mjs, the same code the tests check against
// the Play Hub's own numbers. What an event IS (title, place, season, circuit or not) comes from
// live/circuit.mjs: never print an event's raw name or its store's town.
//
// URL (all state is in the query, so every view is a link):
//   /compete                         home: what is on, the last big event, the meta, CCQs, leaders
//   /compete?v=meta                  the event on now, the decks, every matchup, at events and on duels.ink   &ev=tampa-26 or an event id: that one's breakdown
//   /compete?...&l=<eventId>-<uid>   one finish and its list, in a window over any page here (or &l=<deck id>)
//   /compete?v=decks                 the same page with every named deck out (the Decks tab until 12/28)
//   /compete?v=deck&k=amber-emerald  one ink pair across everything   &a=<deck name> one version of it
//   /compete?v=compare&cmp=<deck id>,...   those lists side by side, a row per card
//   /compete?v=qualified&s=3         who holds a championship invite   &rg=<region>
//   /compete?v=events&s=3            one DLC season: the tour and its circuit events
//   /compete?v=season&s=3            one DLC season: player standings
//   /compete?v=now                   the Live tab: what is running on the Play Hub, locals included
//   /<uid>                           a player's page   /compete?player=<uid>&vs=<uid> compares two
//   /<uid>-<eventId>                 that player at that event (opens as /compete?e=&p=): what a picture's QR holds
//   /player                          find a player and make their card or report
//   /compete?e=<eventId>             an event   &t=overview|pairings|standings|lists|meta|top|follow|weekend
//                                            &t=lists&dk=<deck>  its lists in finish order   &cmp=<uid>,...  those side by side
//                                            &r=<round g>  &p=<uid> (player card)  &k=<deck>
//   any page but an event's: &l=<eventId>-<uid> or &l=<deck id>   one finish and its list, in a window
//   ...&follow=<uid>              share link: follows that player on open
//
// Contract with LiveView: mount(el, {sb, user}), unmount(), setUser(user), home(). Every listener,
// timer and worker is created in mount and gone after unmount; popups live inside `el`.
import * as E from "./engine.mjs";
import { betweenPhases, isRunning, lastPairs, NAMES, signedUp } from "./rph.mjs";
import { paperQueryFor } from "./paper.mjs";
import { pickTournament, matchPlayers, handleKey, placeFits, pkDeckUrl, nameTerms, listsByEvent } from "./pklists.mjs";
import * as PS from "./profile_stats.mjs";
import * as C from "./circuit.mjs";
import { REGIONS, RULES, regionName, calendarEventId } from "./qualify.mjs";
import * as M from "./meta.mjs";
import { compareDecks, compareGroups, compareTsv } from "./compare.mjs";
import { circuitAwards, eventWall, badgeText, setAwards, setSeasons, setOf, setCard, feats, goldenCards } from "./awards.mjs";
import { eventReport, playerReport, playerCard, subject } from "./report.mjs";

// ---------------------------------------------------------------------------------------
// small helpers
let ROOT = null, SB = null;
const $ = (s, el = ROOT) => (el ? el.querySelector(s) : null);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pct = (x, d = 0) => (x == null || isNaN(x) ? "–" : (x * 100).toFixed(d) + "%");
const pctOdds = x => (x == null ? "–" : x <= 0 ? "0%" : x >= 1 ? "100%" : x < 0.01 ? "<1%" : x > 0.99 ? ">99%" : Math.round(x * 100) + "%");
const fmtN = n => (n == null ? "–" : Number(n).toLocaleString("en-US"));
const plural = (n, one, many = one + "s") => `${fmtN(n)} ${n === 1 ? one : many}`;
const API = "/live-api";
const INK_IMG = { amber: "AMBER", amethyst: "AMETHYST", emerald: "EMERALD", ruby: "RUBY", sapphire: "SAPPHIRE", steel: "STEEL" };
const INK_COLOR = { amber: "#f4b223", amethyst: "#8b4fb3", emerald: "#2e9a4e", ruby: "#d3263b", sapphire: "#1f8fd1", steel: "#8f9aa6" };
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
// Today where the reader is (not UTC: an evening in Chicago is already tomorrow there).
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const fmtDate = (iso, tz) => {
  if (!iso) return "";
  // A bare date ("2025-10-04") is a calendar day, not midnight UTC: format it in UTC or it
  // shows as the day before anywhere west of Greenwich.
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(iso);
  const d = new Date(iso);
  const otherYear = String(iso).slice(0, 4) !== today().slice(0, 4);
  try {
    return d.toLocaleDateString("en-US", { weekday: dateOnly ? undefined : "short", month: "short", day: "numeric",
      year: otherYear ? "numeric" : undefined, timeZone: dateOnly ? "UTC" : tz || undefined });
  } catch { return iso.slice(0, 10); }
};
// "Dec 18–20", "Oct 31 – Nov 1", with the year when it isn't this one.
const fmtRange = (a, b) => {
  if (!b || a === b) return fmtDate(a);
  const md = d => new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const y = a.slice(0, 4) !== today().slice(0, 4) ? `, ${b.slice(0, 4)}` : "";
  return (a.slice(0, 7) === b.slice(0, 7) ? `${md(a)}–${Number(b.slice(8))}` : `${md(a)} – ${md(b)}`) + y;
};
const dayBefore = d => new Date(Date.parse(d) - 864e5).toISOString().slice(0, 10); // a window's "before" day is not in it
const fmtTime = (iso, tz) => {
  if (!iso) return "";
  try { return new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: tz || undefined, timeZoneName: "short" }); }
  catch { return ""; }
};
const inDays = d => { const n = Math.round((Date.parse(d) - Date.parse(today())) / 864e5); return n <= 0 ? "now" : n === 1 ? "tomorrow" : n < 14 ? `in ${n} days` : n < 60 ? `in ${Math.round(n / 7)} weeks` : `in ${Math.round(n / 30.4)} months`; };

// ink pairs, names
// Drawn by live.css, not <img>: a live page is redrawn on every update, and new images blinked out each time.
function inks(pair, lg) {
  if (!pair) return "";
  return `<span class="lv-ink${lg ? " lg" : ""}" role="img" aria-label="${esc(E.pairLabel(pair))}" title="${esc(E.pairLabel(pair))}">${pair.split("-").map(i => INK_IMG[i] ? `<i class="${i}"></i>` : "").join("")}</span>`;
}
let ANY_DECK = false; // whether any deck is known at this event (build)
const archKeyLabel = k => {
  if (!k) return "Not posted";
  const [pair, arch] = k.split("|");
  return E.pairLabel(pair) + (arch ? ` ${arch}` : ""); // no named deck: the ink pair is the name (Zaven, 12/21)
};
// On an event that isn't over: uid -> the pair a player was last seen on, shown faded where this
// event's own isn't posted (empty once it's over). Null on every other page. They are gray with a
// clock: at 60% strength alone they read as this event's (Zaven, 1/1).
let LAST = null;
const lastOf = uid => (LAST && LAST.get(uid)) || "";
const fadedInks = uid => { const k = lastOf(uid); return k ? inks(k).replace('class="lv-ink"', 'class="lv-ink last"').replace('title="', 'title="Last seen on ').replace('aria-label="', 'aria-label="Last seen on ').replace(/<\/span>$/, `<em>${glyph("clock", "100%")}</em></span>`) : ""; };
/** What the gray inks are, above the list that has them. */
const fadedNote = ps => (ps.some(p => !p.pair && !pkPair(p.uid) && lastOf(p.uid)) ? `<p class="lv-note lv-aged">${glyph("clock", "14px")}<span>${ANY_DECK ? "Gray inks with a clock are from a player's last event, not this one." : "No decks posted yet. Gray inks are from each player's last event."}</span></p>` : "");
const inksOf = (uid, pair) => inks(pair || (LAST && pkPair(uid))) || fadedInks(uid);
function pname(uid, name, pair, { tap = true, ink = true } = {}) {
  const mark = isMe(uid) ? ` <span class="lv-pill gold">you</span>` : isFollowed(uid) ? ` <span class="lv-star" title="You follow this player">★</span>` : "";
  return `<span class="lv-nm"${tap && uid != null ? ` data-player="${uid}"` : ""}>${ink ? inksOf(uid, pair) : ""}<b>${esc(name || "Unknown")}</b>${mark}</span>`;
}
// The row shape used in standings, tables and lists: the inks in a column of their own (it takes no room in a
// list where nobody's are known), then the name with a muted second line.
function who(uid, name, pair, sub = "") {
  return `<span class="grow lv-who"><span class="lv-ic">${inksOf(uid, pair)}</span><span class="lv-who-n">${pname(uid, name, pair, { tap: false, ink: false })}${sub ? `<div class="lv-sub">${sub}</div>` : ""}</span></span>`;
}
// Inline glyphs beside text: the site's own line icons (Index.html UI_ICON_PATHS), never emoji
// (scripts/test_no_emoji.mjs covers this file). Sized in em so they take the text's size.
const GLYPH = {
  trophy: `<path d="M8 3.5h8V9a4 4 0 0 1-8 0z"/><path d="M8 5H5.2a.7.7 0 0 0-.7.7c0 2.4 1.6 4.3 3.9 4.6"/><path d="M16 5h2.8a.7.7 0 0 1 .7.7c0 2.4-1.6 4.3-3.9 4.6"/><path d="M12 13v3.4"/><path d="M8.6 20.5h6.8"/><path d="M10 16.9h4l.7 3.6H9.3z"/>`,
  pin: `<path d="M14.5 2.8l6.7 6.7-2.4 1a3 3 0 0 0-1.6 1.5l-1.7 3.7-7.2-7.2 3.7-1.7a3 3 0 0 0 1.5-1.6z"/><path d="M8.3 15.7L3 21"/>`,
  clock: `<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5.2l3.4 2"/>`,
  link: `<path d="M10 13.5a4 4 0 0 0 5.7.3l2.6-2.6a4 4 0 0 0-5.7-5.7l-1.5 1.5"/><path d="M14 10.5a4 4 0 0 0-5.7-.3l-2.6 2.6a4 4 0 0 0 5.7 5.7l1.5-1.5"/>`,
  ext: `<path d="M5.5 18.5l13-13"/><path d="M8.5 5.5h10v10"/>`,
  check: `<path d="M4 12.5l5.5 5.5L20 7"/>`,
  cards: `<rect x="4" y="6" width="10.5" height="14.5" rx="1.5"/><path d="M8.5 3.5h9a1.5 1.5 0 0 1 1.5 1.5v12"/>`,
  medal: `<circle cx="12" cy="14.5" r="5.5"/><path d="M8.2 9.6L5.5 3.5h5"/><path d="M15.8 9.6l2.7-6.1h-5"/>`,
  chart: `<path d="M3.5 20.5h17"/><path d="M6.5 20.5V12"/><path d="M11.5 20.5V5.5"/><path d="M16.5 20.5v-6"/>`,
  calendar: `<rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 9.8h17"/><path d="M8 3.5v3"/><path d="M16 3.5v3"/>`,
  image: `<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><circle cx="8.6" cy="9.4" r="1.6"/><path d="M4 17l5-4.6 3.4 3 3.4-3.8 4.4 4.4"/>`,
  pairings: `<circle cx="7.5" cy="8" r="2.8"/><circle cx="16.5" cy="8" r="2.8"/><path d="M2.5 19.5c.4-3.2 2.4-5 5-5s4.6 1.8 5 5M11.5 19.5c.4-3.2 2.4-5 5-5s4.6 1.8 5 5"/>`,
};
const glyph = (k, size = "1em", title = "") => `<svg class="lv-g" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${k === "ext" ? 2.2 : 1.9}" stroke-linecap="round" stroke-linejoin="round" ${title ? `role="img" aria-label="${title}"` : `aria-hidden="true"`} focusable="false">${title ? `<title>${title}</title>` : ""}${GLYPH[k]}</svg>`;
const kindPill = e => { const k = C.kindOf(e); return `<span class="lv-pill ${C.categoryOf(e) === "circuit" ? "gold" : ""}">${k}</span>`; };
// "7th of 2,052 · top 1%": a place never stands without its field.
const ord = n => { const t = n % 100, u = n % 10; return fmtN(n) + (t > 10 && t < 14 ? "th" : u === 1 ? "st" : u === 2 ? "nd" : u === 3 ? "rd" : "th"); };
const topPct = x => (x == null ? "" : `top ${x < 0.01 ? "1" : Math.max(1, Math.round(x * 100))}%`);
const placeOfField = e => (C.isLcq(e) ? (f => (f ? `<b class="${f.v === "1st" ? "lv-star" : ""}">${f.v}</b> <span class="lv-muted">${f.of}</span>` : `<span class="lv-muted">Out in round 1</span>`))(C.podFinish(e)) : e.place > 0 ? `<b class="${e.place <= 8 ? "lv-star" : ""}">${ord(e.place)}</b> <span class="lv-muted">of ${fmtN(e.players)}</span>` : `<span class="lv-muted">No place</span>`);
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
    <text x="50%" y="54%" text-anchor="middle" dominant-baseline="middle" style="font-size:9px;font-weight:700;fill:var(--text)">${p == null ? "…" : esc(pctOdds(p))}</text>
  </svg><span>${esc(label)}${sub ? `<br><span class="lv-muted">${esc(sub)}</span>` : ""}</span></span>`;
}

// ---------------------------------------------------------------------------------------
// you: the player whose page this is. Picked in the site's settings menu (CompetePlayer in
// Index.html, which calls setMe), kept on the device, and on the account when signed in.
let ME = null;
const isMe = uid => !!ME && ME.uid === uid;
export function setMe(p, sb = SB) {
  ME = p ? { uid: p.uid, name: p.name } : null;
  store.set("me", ME);
  // Cleared is saved as uid 0: the account drops a null key, and another device would then share its old pick again.
  const saved = sb ? sb.auth.getSession().then(({ data }) => { if (data && data.session) return sb.auth.updateUser({ data: { live_me: ME || { uid: 0 } } }); }).catch(() => {}) : Promise.resolve();
  renderBar();
  rerender();
  return saved; // the account knows by then, and my_signups() reads the account
}
// The account's answer wins (uid 0 = cleared on another device); a device that knew first shares it.
async function syncMe() {
  try {
    // getSession, not the `user` the app passes in: the app keeps the same user object after a
    // metadata write, so its copy can be older than ours.
    const { data } = await SB.auth.getSession();
    const u = data && data.session && data.session.user;
    if (!u || !ROOT) return;
    const m = (u.user_metadata || {}).live_me;
    if (m === undefined) { if (ME) await SB.auth.updateUser({ data: { live_me: ME } }); return; }
    const next = m && Number.isSafeInteger(m.uid) && m.uid > 0 ? { uid: m.uid, name: String(m.name || "").slice(0, 60) } : null;
    if ((next && next.uid) === (ME && ME.uid)) return;
    ME = next; store.set("me", ME); renderBar(); rerender();
  } catch {}
}

// follows (by RPH user id, so a renamed handle or two players with the same name never mix up)
let follows = [];
const isFollowed = uid => follows.some(f => f.uid === uid);
const isMine = uid => isMe(uid) || isFollowed(uid);
// You first, then the players you follow.
const mineList = () => (ME ? [{ uid: ME.uid, name: ME.name, g: groupOf(ME.uid) }, ...follows.filter(f => f.uid !== ME.uid)] : follows);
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

// recently opened events (home page shortcut)
function rememberEvent(ev) {
  const list = store.get("recent", []).filter(x => x.id !== ev.id);
  list.unshift({ id: ev.id, name: C.titleOf(ev).full, start: ev.start, store: ev.store && ev.store.name });
  store.set("recent", list.slice(0, 10));
}

// ---------------------------------------------------------------------------------------
// toasts + browser notifications
function toast(html, { onClick = null, ms = 12000, action = null } = {}) {
  const box = $(".lv-toasts");
  if (!box) return;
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
async function toggleNotify() {
  if (notifyOn()) store.set("notify", false);
  else {
    const p = await Notification.requestPermission();
    store.set("notify", p === "granted");
    if (p === "granted") toast("Alerts on: you get a notification when you or a player you follow is paired or reports, while this page is open.");
    else toast("Your browser is blocking notifications for this site.");
  }
  rerender();
}

// ---------------------------------------------------------------------------------------
// routing
// The short addresses: /<uid>, /<uid>-<eventId> and /player. Index.html (COMPETE_SHORT) and the Worker
// (worker/previews.mjs competeUrl) read the same three.
const SHORT = /^\/(?:(\d{1,9})(?:-(\d{1,9}))?|player)\/?$/;
function Q() {
  const q = new URLSearchParams(location.search), m = SHORT.exec(location.pathname);
  if (m && m[2]) { q.set("e", m[2]); q.set("p", m[1]); } else if (m && m[1]) q.set("player", m[1]); else if (m) q.set("v", "player");
  return q;
}
function href(params) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v != null && v !== "") q.set(k, v);
  const s = q.toString().replace(/%2C/g, ",");
  if (/^player=\d+$/.test(s)) return "/" + q.get("player");
  if (s === "v=player") return "/player";
  return "/compete" + (s ? "?" + s : "");
}
function go(params, { replace = false, keepScroll = false, state = null } = {}) {
  const url = href(params);
  if (url !== location.pathname + location.search) history[replace ? "replaceState" : "pushState"](replace ? history.state : state, "", url);
  render();
  if (!keepScroll) window.scrollTo(0, 0);
}
const cur = () => Object.fromEntries(Q());
const onPage = () => !!ROOT && (/^\/(compete|live)\/?$/.test(location.pathname) || SHORT.test(location.pathname)); // /live: Back to an entry from before the move
const copyText = (text, msg, ask = "Copy this link") => navigator.clipboard.writeText(text).then(() => toast(`${glyph("link")} ${msg}`)).catch(() => prompt(ask, text));

async function onClick(e) {
  const t = e.target;
  if (t.closest("[data-tip]") && !matchMedia("(hover: hover)").matches) { showTip(t.closest("[data-tip]")); return; }
  hideTip();
  const link = t.closest("a[href]"), a = link && /^\/(compete\b|\d+$|player$)/.test(link.getAttribute("href")) ? link : null;
  if (a && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0 && !a.target) {
    e.preventDefault();
    if (a.closest(".lv-drop")) $("#lvQ").value = SQ.q = ""; // picked: the box is free for the next search
    closeSearch();
    const l = a.dataset.l; // a finish's window: ‹ › steps through the list it was opened from
    if (l) SEQ = [...new Set([...(a.closest("ul,table") || a).querySelectorAll("[data-l]")].map(x => x.dataset.l))];
    history.pushState(l ? { lvPop: true } : null, "", a.getAttribute("href"));
    render();
    if (!a.hasAttribute("data-keep")) window.scrollTo(0, 0);
    return;
  }
  const dk = SITE && t.closest("a[href^='/decks?deck=']");
  if (dk && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) { // inside the app, without a reload
    e.preventDefault();
    const q = new URLSearchParams(dk.getAttribute("href").split("?")[1]);
    return SITE.openDeck(q.get("deck"), q.get("token"));
  }
  const shop = SITE && t.closest("a[href^='/stores']");
  if (shop && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) { e.preventDefault(); return SITE.openPage(shop.getAttribute("href")); } // the Stores tab, without a reload
  if (a || t.closest("a[href]:not([href='#'])")) return;
  const at = (sel, attr) => { const el = t.closest(sel); return el ? el.getAttribute(attr) : null; };
  if (t.classList.contains("lv-pic")) return $(".lv-load", t) ? null : closePicture(); // the second click of a double click lands here while it draws
  if (t.closest("[data-close]") || t.classList.contains("lv-pop")) return closePlayer();
  const el = t.closest("[data-act]");
  if (el) { e.preventDefault(); return act(el.getAttribute("data-act"), el); }
  let v;
  if ((v = at("[data-group]", "data-group"))) {
    const b = t.closest("[data-group]"), uid = Number(b.getAttribute("data-uid"));
    if (!isFollowed(uid)) follow(uid, b.getAttribute("data-name"), v); else setGroup(uid, v);
    return rerender();
  }
  if ((v = at("[data-follow-all]", "data-follow-all"))) {
    const list = JSON.parse(at("[data-follow-all]", "data-list") || "[]");
    let n = 0;
    for (const [uid, name] of list) { if (!isFollowed(uid)) { follow(uid, name, v); n++; } else setGroup(uid, v); }
    toast(`Added ${plural(list.length, "player")} to ${esc(GROUPS[v] || v)}${n < list.length ? ` (${list.length - n} already followed, moved)` : ""}.`);
    return rerender();
  }
  if ((v = at("[data-share-group]", "data-share-group"))) {
    const uids = follows.filter(x => (x.g || "watch") === v).map(x => x.uid).slice(0, 50);
    const eid = Q().get("e");
    return copyText(`${location.origin}/compete?${eid ? `e=${eid}&` : ""}follow=${uids.join(",")}&g=${v}`, `Link copied. Opening it follows your ${esc(GROUPS[v])} (${uids.length}) on another phone.`);
  }
  if ((v = at("[data-follow]", "data-follow"))) {
    const uid = Number(v);
    if (isFollowed(uid)) unfollow(uid); else follow(uid, at("[data-follow]", "data-name"));
    return rerender();
  }
  if (SITE && (v = at("[data-card]", "data-card"))) return SITE.openCard(v);
  if ((v = at("[data-set]", "data-set"))) {
    const i = v.indexOf("="), k = v.slice(0, i), x = v.slice(i + 1);
    if (k === "by") store.set("by", x);
    STATE[k] = x === "" || isNaN(Number(x)) ? x : Number(x);
    rerender();
    const p = k === "mDeck" && $("#mPanel"); // on a phone it opens below the tiles, off the screen
    if (p && p.getBoundingClientRect().top > innerHeight - 160) p.scrollIntoView();
    return;
  }
  if ((v = at("[data-sort]", "data-sort"))) {
    if (STATE.seasonSort === v) STATE.seasonDir = -STATE.seasonDir; else { STATE.seasonSort = v; STATE.seasonDir = Number(at("[data-sort]", "data-dir")); }
    return rerender();
  }
  if ((v = at("[data-cut]", "data-cut"))) { go({ ...cur(), cut: v }, { replace: true, keepScroll: true }); return scheduleOdds(); }
  if ((v = at("[data-mu]", "data-mu"))) { $("#muNote").innerHTML = v; return; }
  if ((v = at("[data-step]", "data-step"))) return step(Number(v));
  if (EV.model && (v = at("[data-player]", "data-player"))) {
    if (!t.closest(".lv-pop")) { const list = t.closest("ul,tbody,.lv-tiles,section"); SEQ = list ? [...new Set([...list.querySelectorAll("[data-player]")].map(x => Number(x.dataset.player)))] : []; }
    return openPlayer(Number(v));
  }
  if (EV.model && (v = at("[data-deck]", "data-deck"))) return openDeck(v, at("[data-deck]", "data-by") || "pair");
}
function act(name, el) {
  const uid = Number(el.getAttribute("data-uid")), pn = el.getAttribute("data-name") || "";
  if (name === "me") return SITE.settings();
  if (name === "near") return nearMe();
  if (name === "notify") return toggleNotify();
  if (name === "who") return goWho(el);
  if (name === "pick") { const id = el.getAttribute("data-id"), s = PICK.set; if (!s.delete(id)) s.add(id); return rerender(); }
  if (name === "unpick") { PICK.set.clear(); return rerender(); }
  if (name === "cmptsv") return copyText(compareTsv(CMP_NOW.cmp, CMP_NOW.heads), "Table copied. Paste it into a spreadsheet.", "Copy this table");
  if (name === "lsave") return saveDeck(el, listTitle(LIST), listText(LIST.deck), id => LIST_SAVED.set(LIST.id || LIST.l, id));
  if (name === "lcopy") return copyText(listText(LIST.deck), "Decklist copied.");
  if (name === "missing") { SITE.setMissing(!SITE.missing()); return rerender(); }
  if (name === "limage") return SITE.fullPoster(listPoster());
  if (name === "report") return showPicture("event-report", "Event report", "Event report copied. Paste it anywhere.", () => eventPicture(uid));
  if (name === "preport") return showPicture("player-report", "Player report", "Player report copied. Paste it anywhere.", () => playerPicture(uid, playerReport));
  if (name === "pcard") return showPicture("player-card", "Player card", "Player card copied. Paste it anywhere.", () => playerPicture(uid, playerCard));
  if (name === "boxprint") return printOnBox(el, uid);
  if (name === "opp") { if (!OPP.open.delete(uid)) OPP.open.add(uid); return rerender(); }
  if (name === "oppmore") { OPP.show += 50; return rerender(); }
  if (name === "piccopy") return copyPicture();
  if (name === "picx") return closePicture();
  if (name === "csv") return downloadCsv(EV.model);
  if (name === "copy") return copyText(location.href, "Link copied.");
  if (name === "pin") return togglePin();
  if (name === "phsearch") return searchPlayHub();
  if (name === "lists") return loadDecks();
  if (name === "onedeck") { EV.noList.delete(el.getAttribute("data-id")); return loadOneDeck(el.getAttribute("data-id")); }
  const key = el.getAttribute("data-key");
  if (name === "avgsave") return saveAvg(key, el);
  if (name === "avgcopy") return copyText(avgText(avgDeck(key)), "Decklist copied.");
  if (name === "avgimage") return SITE.fullPoster(avgPoster(key));
  if (name === "savelist") return saveList(uid, el);
  if (name === "deckimage") return SITE.fullPoster(posterDeck(uid));
  if (name === "copylist") return copyText(listText(EV.decks[EV.model.players.get(uid).deck]), "Decklist copied.");
  if (name === "share") {
    const eid = Q().get("e");
    const url = `${location.origin}/compete?${eid ? `e=${eid}&` : ""}follow=${uid}${pn ? `&n=${encodeURIComponent(pn)}` : ""}`;
    if (navigator.share && matchMedia("(pointer: coarse)").matches) return navigator.share({ title: `Follow ${pn} live`, url }).catch(() => {});
    return copyText(url, `Link copied. Opening it follows ${esc(pn)}.`);
  }
}

// ---------------------------------------------------------------------------------------
// tooltips: data-tip="First line\nmore". Hover with a mouse, tap on a phone.
function showTip(el) {
  let tip = $(".lv-tip");
  if (!tip) { tip = document.createElement("div"); tip.className = "lv-tip"; tip.setAttribute("role", "tooltip"); ROOT.appendChild(tip); }
  hideTip(tip);
  const [first, ...rest] = el.getAttribute("data-tip").split("\n");
  tip.innerHTML = `<b>${esc(first)}</b>${rest.map(esc).join("<br>")}`;
  tip.hidden = false;
  el.classList.add("tipped");
  const r = (el.querySelector(".pt") || el).getBoundingClientRect(), b = tip.getBoundingClientRect();
  tip.style.left = Math.max(6, Math.min(window.innerWidth - b.width - 6, r.left + r.width / 2 - b.width / 2)) + "px";
  tip.style.top = (r.top - b.height - 8 > 4 ? r.top - b.height - 8 : r.bottom + 8) + "px";
}
function hideTip() {
  const tip = $(".lv-tip");
  if (tip) tip.hidden = true;
  if (ROOT) for (const x of ROOT.querySelectorAll(".tipped")) x.classList.remove("tipped");
}

// ---------------------------------------------------------------------------------------
// the bar on every page: sections, and one search box for players and events
const SQ = { q: "", res: null, busy: false, open: false, sel: -1, hub: null, seq: 0 };
const FOUND = new Map(); // query -> answer, for this visit
function renderBar() {
  const nav = $("#lvMain");
  if (!nav) return;
  const q = Q(), uid = Number(q.get("player"));
  // An event page belongs to Events, a player's page to Players, a deck's page to Meta.
  const v = q.get("v"), at = q.get("e") ? "events" : uid ? (isMe(uid) ? "me" : "season") : { now: "now", events: "events", season: "season", qualified: "season", player: "season", meta: "meta", deck: "meta", decks: "meta", compare: "meta" }[v] || "home";
  const front = !q.get("e") && !(uid && !isMe(uid)) && v !== "deck" && v !== "compare" && v !== "qualified" && v !== "player";
  const tab = (k, label, p) => `<a href="${href(p)}" ${k === at ? `class="on" aria-current="${front ? "page" : "true"}"` : ""}>${label}</a>`;
  const on = (nowEvents() || []).some(C.isBig) ? `<span class="lv-dot"></span>` : "";
  nav.innerHTML = tab("home", "Home", {}) + tab("now", `${on}Live`, { v: "now" }) + tab("meta", "Meta", { v: "meta" }) + tab("events", "Events", { v: "events" }) + tab("season", "Players", { v: "season" }) + (ME ? tab("me", `<span class="lv-hide-s">My page</span><span class="lv-only-s">Me</span>`, { player: ME.uid }) : "");
  const sel = $(".on", nav); if (sel && nav.scrollWidth > nav.clientWidth) nav.scrollLeft = sel.offsetLeft - (nav.clientWidth - sel.offsetWidth) / 2; // the tabs scroll on a small phone
  $("#lvQ").placeholder = q.get("e") ? "Find any player, deck or event" : "Find a player, deck or event";
}
function focusSearch() { const i = $("#lvQ"); if (i) { i.focus(); i.scrollIntoView({ block: "center" }); } }
function closeSearch() { if (!SQ.open) return; SQ.open = false; SQ.sel = -1; renderDrop(); }
const eventIdIn = v => (v.match(/events\/(\d{4,9})/) || v.match(/^\s*(\d{4,9})\s*$/) || [])[1];
let searchTimer = null;
function onSearchInput() {
  SQ.q = $("#lvQ").value; SQ.open = true; SQ.sel = -1; SQ.hub = null;
  clearTimeout(searchTimer);
  const s = SQ.q.trim().toLowerCase();
  if (s.length < 2 || eventIdIn(s)) { SQ.res = null; SQ.busy = false; return renderDrop(); }
  if (FOUND.has(s)) { SQ.res = FOUND.get(s); SQ.busy = false; return renderDrop(); }
  SQ.busy = true;
  renderDrop();
  searchTimer = setTimeout(async () => {
    const seq = ++SQ.seq;
    let res;
    try { res = await getJSON(`/find?q=${encodeURIComponent(s.slice(0, 40))}`); FOUND.set(s, res); } catch { res = { players: [], events: [], failed: true }; }
    if (seq !== SQ.seq || SQ.q.trim().toLowerCase() !== s) return; // a newer search is out
    SQ.res = res; SQ.busy = false; renderDrop();
  }, 160);
}
async function searchPlayHub() {
  const s = SQ.q.trim();
  SQ.hub = "busy"; renderDrop();
  let evs; try { evs = (await getJSON(`/search?q=${encodeURIComponent(s)}`)).events; } catch { evs = "failed"; }
  if (SQ.q.trim() !== s) return;
  SQ.hub = evs; renderDrop();
}
const evLine = e => [fmtDate(String(e.date || e.start || "").slice(0, 10)), C.placeOf(e).text, e.players > 1 ? `${fmtN(e.players)} players` : ""].filter(Boolean).join(" · ");
// Tour stops by their real names: the Play Hub files Tampa's events under an Illinois address, so
// the server can't match "tampa main event". Needs no request either.
function stopEvents(low) {
  const words = low.split(/\s+/).filter(Boolean);
  return C.STOPS.flatMap(x => Object.keys(x.ev).map(id => ({ x, e: { id: Number(id), date: x.from } })))
    .filter(({ x, e }) => { const t = `${C.titleOf(e).full} ${C.placeOf(e).text} ${x.from.slice(0, 4)} ${/^worlds/.test(x.k) ? "worlds" : ""} ${/qualif/i.test(C.titleOf(e).full) ? "ccq" : ""}`.toLowerCase(); const each = t.split(/[^a-z0-9]+/); return words.every(w => /^\d+$/.test(w) ? each.includes(w) : t.includes(w)); }).slice(0, 6);
}
const INK_SAID = { amber: "yellow", amethyst: "purple", emerald: "green", ruby: "red", sapphire: "blue", steel: "gray grey silver" };
// Two letters say a pair the way players write it: BY, RG, GS (blue is B, purple P, yellow Y).
const INK_LETTER = { y: "amber", p: "amethyst", g: "emerald", r: "ruby", b: "sapphire", s: "steel" };
const shortPair = w => (w.length === 2 && w[0] !== w[1] && INK_LETTER[w[0]] && INK_LETTER[w[1]] ? M.normPair(`${INK_LETTER[w[0]]}-${INK_LETTER[w[1]]}`) : null);
/** Do these words name this deck? "blue steel", "ruby/emerald", "rg retro", "detectives". */
function saysDeck(low, pair, names) {
  const words = low.split(/[\s/-]+/).filter(Boolean), of = (pair || "").split("-").filter(i => INK_SAID[i]);
  const t = [...of, ...of.flatMap(i => INK_SAID[i].split(" ")), ...names.filter(Boolean).join(" ").toLowerCase().split(" ")];
  return words.length > 0 && words.every(w => t.some(x => x.startsWith(w)) || (pair && shortPair(w) === pair));
}
// The same words find an ink pair's page.
function decksNamed(low) {
  const inkList = Object.keys(INK_COLOR), out = [];
  for (const a of inkList) for (const b of inkList) if (a < b) {
    const k = `${a}-${b}`, names = E.ARCHETYPES.rules.filter(([p]) => p === E.pairLabel(k)).map(r => r[1]);
    if (saysDeck(low, k, names)) out.push({ k, names });
  }
  return out.slice(0, 5);
}
function renderDrop() {
  const box = $("#lvDrop"), inp = $("#lvQ");
  if (!box) return;
  const s = SQ.q.trim(), low = s.toLowerCase(), id = eventIdIn(s);
  box.hidden = !SQ.open || (s.length < 2);
  inp.setAttribute("aria-expanded", String(!box.hidden));
  if (box.hidden) { box.innerHTML = ""; return; }
  let h = "";
  const eid = Q().get("e");
  const pl = (p, sub, url) => `<a href="${url}" role="option"><span class="grow"><b>${esc(p.name)}</b><span class="lv-sub">${esc(sub)}</span></span></a>`;
  if (id) h += `<a href="${href({ e: id })}" role="option"><b>Open Play Hub event ${id}</b></a>`;
  if (eid && EV.model && !id) {
    const here = [...EV.model.players.values()].filter(p => String(p.name || "").toLowerCase().includes(low))
      .map(p => ({ p, s: playerStats(EV.model, p.uid) })).sort((a, b) => (a.s ? a.s.rank : 1e9) - (b.s ? b.s.rank : 1e9)).slice(0, 6);
    if (here.length) h += `<h3>In this event</h3>${here.map(({ p, s: x }) => pl(p, x ? `#${x.rank} · ${E.recordStr(x)}${p.pair ? " · " + E.pairLabel(p.pair) : ""}` : EV.partial ? "" : "Registered", href({ ...cur(), p: p.uid, k: null, kb: null })).replace("<a ", "<a data-keep ")).join("")}`;
  }
  if (!id) {
    const r = SQ.res, stops = s.length >= 3 ? stopEvents(low) : [], evs = r ? r.events.filter(e => !stops.some(x => x.e.id === e.id)) : [];
    const dks = s.length >= 3 || shortPair(low) ? decksNamed(low) : [];
    const has = low.split(/\s+/), live = (nowEvents() || []).filter(e => { const t = [C.titleOf(e).full, e.name, e.store, e.city].join(" ").toLowerCase(); return has.every(w => t.includes(w)); }).slice(0, 6);
    if (live.length) h += `<h3>On now</h3>${live.map(e => pl({ name: C.titleOf(e).full }, [e.store, C.placeOf(e).text, plural(e.players, "player")].filter(Boolean).join(" · "), href({ e: e.id }))).join("")}`;
    if (dks.length) h += `<h3>Decks</h3>${dks.map(x => `<a href="${deckHref(x.k)}" role="option">${inks(x.k)}<span class="grow"><b>${esc(E.pairLabel(x.k))}</b>${x.names.length ? `<span class="lv-sub">${esc(x.names.join(", "))}</span>` : ""}</span></a>`).join("")}`;
    if (stops.length) h += `<h3>DLCs and championships</h3>${stops.map(({ x, e }) => pl({ name: C.titleOf(e).full }, [fmtRange(x.from, x.to), C.placeOf(e).text].filter(Boolean).join(" · "), href({ e: e.id }))).join("")}`;
    if (SQ.busy) h += `<div class="lv-load" style="padding:10px 8px">Searching…</div>`;
    else if (r) {
      if (r.players.length) h += `<h3>Players</h3>${r.players.slice(0, 8).map(p => pl({ name: p.handle }, [p.aka ? `also ${p.aka}` : "", p.circuit ? plural(p.circuit, "circuit event") : plural(p.events, "event"), `last ${fmtDate(p.last_seen)}`].filter(Boolean).join(" · "), href({ player: p.uid }))).join("")}`;
      if (evs.length) h += `<h3>Events</h3>${evs.slice(0, 8).map(e => `<a href="${href({ e: e.id })}" role="option"><span class="grow"><b>${esc(C.titleOf(e).full)}</b><span class="lv-sub">${esc(evLine(e))}</span></span>${kindPill(e)}</a>`).join("")}`;
      if (r.failed) h += `<div class="lv-err" style="padding:8px">Search didn't answer just now. Try again in a moment.</div>`;
      else if (!r.players.length && !evs.length && !stops.length && !h) h += `<div class="lv-empty" style="padding:8px">No player or bigger event matches “${esc(s)}”.</div>`;
    }
    if (s.length >= 3 && !SQ.busy) h += SQ.hub === "busy" ? `<div class="lv-load" style="padding:10px 8px">Searching the Play Hub…</div>`
      : SQ.hub === "failed" ? `<div class="lv-err" style="padding:8px">The Play Hub didn't answer just now. Try again in a moment.</div>`
      : Array.isArray(SQ.hub) ? `<h3>Every Play Hub event</h3>${SQ.hub.slice(0, 20).map(e => `<a href="${href({ e: e.id })}" role="option"><span class="grow"><b>${esc(e.name)}</b><span class="lv-sub">${esc([fmtDate(e.start), e.store, e.city].filter(Boolean).join(" · "))}</span></span></a>`).join("") || `<div class="lv-empty" style="padding:8px">None there either. You can also paste an event's link.</div>`}`
      : `<button data-act="phsearch" role="option"><span class="lv-sub">Search every Play Hub event for “${esc(s)}”, locals included</span></button>`;
  }
  box.innerHTML = h;
  const opts = [...box.querySelectorAll("[role=option]")];
  opts.forEach((o, i) => { o.id = "lvOpt" + i; o.classList.toggle("sel", i === SQ.sel); o.setAttribute("aria-selected", String(i === SQ.sel)); });
  if (SQ.sel >= 0 && opts[SQ.sel]) { inp.setAttribute("aria-activedescendant", "lvOpt" + SQ.sel); opts[SQ.sel].scrollIntoView({ block: "nearest" }); } else inp.removeAttribute("aria-activedescendant");
}
function onSearchKey(e) {
  const opts = [...$("#lvDrop").querySelectorAll("[role=option]")];
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    if (!SQ.open) { SQ.open = true; return renderDrop(); }
    if (opts.length) { SQ.sel = (SQ.sel + (e.key === "ArrowDown" ? 1 : -1) + opts.length) % opts.length; renderDrop(); }
  } else if (e.key === "Enter") { e.preventDefault(); const o = opts[Math.max(0, SQ.sel)]; if (o) o.click(); }
  else if (e.key === "Escape" && SQ.open) { e.stopPropagation(); closeSearch(); }
}

// ---------------------------------------------------------------------------------------
// start and stop
const HOME_TITLE = "Lorcana Events, Players & Seasons — Packs.Ink";
let AC = null, tickTimer = null;
function loadCss() {
  if (document.getElementById("lvCss")) return null;
  return new Promise((ok, no) => {
    const l = document.createElement("link");
    l.id = "lvCss"; l.rel = "stylesheet"; l.href = "/live/live.css";
    l.onload = ok; l.onerror = () => { l.remove(); no(new Error("live.css")); };
    document.head.appendChild(l);
  });
}
// What the rest of Packs.Ink does for this page (LiveView in Index.html): the card catalog, the
// card window, My Decks, and lists our Tournaments page holds.
let SITE = null;
export async function mount(el, { sb = null, site = null, tab = false } = {}) {
  unmount();
  const ac = AC = new AbortController(), on = (target, ev, fn, opts) => target.addEventListener(ev, fn, { signal: ac.signal, ...opts });
  await loadCss();
  if (ac.signal.aborted) return; // left the page while the styles loaded
  ROOT = el; SB = sb; SITE = site;
  ME = store.get("me", null); follows = store.get("follows", []);
  el.innerHTML = `<div class="lv-bar-top"><nav class="lv-parts" id="lvMain" aria-label="Compete"></nav>
      <div class="lv-search"><input class="lv-input" id="lvQ" type="search" autocomplete="off" autocapitalize="off" spellcheck="false" role="combobox" aria-expanded="false" aria-controls="lvDrop" aria-label="Find a player, deck or event">
        <div class="lv-drop" id="lvDrop" role="listbox" hidden></div></div></div>
    <div id="lvPin"></div><div id="lvPage"></div><div class="lv-toasts" role="status"></div>`;
  on(el, "click", onClick);
  on($("#lvQ"), "input", onSearchInput);
  on($("#lvQ"), "focus", () => { SQ.open = true; renderDrop(); });
  on($("#lvQ"), "keydown", onSearchKey);
  on($(".lv-search"), "focusout", e => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) closeSearch(); });
  on($("#lvDrop"), "keydown", e => { if (e.key === "Escape") { e.stopPropagation(); $("#lvQ").focus(); closeSearch(); } });
  on(document, "pointerdown", e => { if (!e.target.closest || !e.target.closest(".lv-search")) closeSearch(); if (!e.target.closest || !e.target.closest("[data-tip]")) hideTip(); });
  on(el, "pointerover", e => { if (e.pointerType !== "mouse") return; const x = e.target.closest("[data-tip]"); if (x) showTip(x); else hideTip(); });
  on(el, "pointerleave", e => { if (e.pointerType === "mouse") hideTip(); });
  on(window, "scroll", hideTip, { passive: true, capture: true });
  on(window, "popstate", () => { if (dropPicture()) return; if (onPage()) { closeSearch(); render(); } });
  on(window, "resize", () => { if ($(".lv-poster")) placePoster(); }); // a turned phone changes the image's layout
  on(document, "keydown", e => { const pic = $(".lv-pic"), top = pic || $(".lv-pop"); if (!top || (SITE && SITE.cardOpen())) return;
    if (e.key === "Escape") return pic ? closePicture() : closePlayer();
    if (e.key === "Tab") { // stays inside the window
      const f = [...top.querySelectorAll("a[href],button:not([disabled]),input,select,[tabindex='0']")].filter(x => x.offsetParent), i = f.indexOf(document.activeElement);
      if (f.length && (i < 0 || i === (e.shiftKey ? 0 : f.length - 1))) { e.preventDefault(); f[e.shiftKey ? f.length - 1 : 0].focus(); }
    }
    if (!pic && (Q().get("p") || Q().get("l")) && !/INPUT|TEXTAREA|SELECT/.test(e.target.tagName) && (e.key === "ArrowLeft" || e.key === "ArrowRight")) step(e.key === "ArrowLeft" ? -1 : 1); });
  on(document, "visibilitychange", () => {
    if (document.visibilityState === "visible" && EV.id && EV.data && !finished(EV.data.event) && Date.now() - EV.fetched > 5000) refreshEvent();
  });
  tickTimer = setInterval(tick, 1000);
  // Arrived by the Compete tab: a pinned event is the front page (Zaven, 1/1). Replaced, so Back leaves Compete.
  if (tab && pinToOpen() && !location.search) history.replaceState(history.state, "", href({ e: pinToOpen() }));
  render();
  refreshPin();
  if (SB) syncMe();
}
export function unmount() {
  if (AC) AC.abort();
  AC = null;
  clearInterval(tickTimer); clearTimeout(searchTimer);
  stopPolling();
  if (oddsWorker) { oddsWorker.terminate(); oddsWorker = null; for (const w of oddsWaiters.values()) w({ ok: false }); oddsWaiters.clear(); }
  dropPicture(); dropPop(); dropPoster(); placeTimeline(true);
  if (ROOT) ROOT.innerHTML = "";
  ROOT = null;
  Object.assign(SQ, { q: "", res: null, busy: false, open: false, sel: -1, hub: null });
}
export function setUser() { if (ROOT && $(".lv-poster")) rerender(); if (ROOT && SB) syncMe(); } // Highlight missing comes and goes with the account
/** The card catalog arrived after the page did: cards in an open list become clickable. */
export function catalogReady() { for (const ok of CATALOG_WAIT.splice(0)) ok(); if (ROOT && !(Q().get("e") && !EV.model)) rerender(); }
const CATALOG_WAIT = [];
// Packs.Ink's own lists hold card ids, so they need the catalog; a warm event can beat it here.
const catalog = () => SITE.ready() ? Promise.resolve() : new Promise((ok, no) => { CATALOG_WAIT.push(ok); setTimeout(() => no(new Error("catalog")), 30000); });
/** The Compete tab pressed while already here: the pinned event, or the front page from there. */
export function home() { if (ROOT) { const id = pinToOpen(); closeSearch(); go(id && EV.id !== id ? { e: id } : {}); } }
// A pin nobody has looked at in days is likely over; the bar's own check takes it off.
const pinToOpen = () => { const p = store.get("pin", null); return p && !(Date.parse(p.start) < Date.now() - 4 * 864e5) ? p.id : null; };
// A paused clock stands at what was left when it stopped.
function clockText(end, paused) {
  const s = Math.round((Date.parse(end) - (Date.parse(paused) || Date.now())) / 1000);
  return s > 4 * 3600 ? "–" : s <= 0 ? "Time's up" : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
function tick() {
  if (!ROOT) return;
  for (const el of ROOT.querySelectorAll("[data-clock]")) el.textContent = clockText(el.getAttribute("data-clock"), el.getAttribute("data-paused"));
  for (const el of ROOT.querySelectorAll("[data-ago]")) el.textContent = ago(el.getAttribute("data-ago"));
  if (Date.now() - PIN.at > 60_000) refreshPin();
  // The home page and the live list stay open all weekend: ask again once their answer is a minute old.
  if (LOADED.has("/now") && !EV.id && document.visibilityState === "visible" && (!location.search || Q().get("v") === "now" || (Q().get("v") === "meta" && pairsOn().length && document.activeElement !== $("#mEv")))) load("/now", 1);
}

// ---------------------------------------------------------------------------------------
// event state + polling
const EV = { id: null, data: null, done: new Set(), model: null, fetched: 0, loading: false, error: null,
  odds: new Map(), oddsBusy: false, decks: {}, deckState: "idle", deckDone: 0, deckTotal: 0, siblings: null, paper: null, pk: null, prevStandings: null, noList: new Set(), saved: new Map() };
let pollTimer = null;

async function openEvent(id) {
  if (EV.id === id && EV.data) return;
  Object.assign(STATE, { liQ: "", liRec: "", liShow: 50, ovQ: "", suQ: "", suShow: 40, stQ: "", stShow: 100, prQ: "", prShow: 120, cdQ: "" });
  Object.assign(EV, { id, data: null, done: new Set(), model: null, fetched: 0, error: null, gone: false, partial: false, odds: new Map(), oddsFailed: null, decks: {},
    deckState: "idle", deckDone: 0, deckTotal: 0, siblings: null, paper: null, pk: null, prevStandings: null, noList: new Set(), saved: new Map() });
  await refreshEvent(true);
}
// Every model of the open event comes from here. A list the Play Hub keeps private but Packs.Ink
// holds counts as the player's list, under "pk:<deck id>".
function build() {
  const d = EV.data;
  const regs = d.regs.map(r => { const k = r[8] ? null : pkRow(r[0]); return k && k.deck ? [...r.slice(0, 8), "pk:" + k.deck] : r; });
  const m = E.buildModel({ event: d.event, regs, rounds: d.rounds, decks: EV.decks, final: d.final });
  ANY_DECK = [...m.players.values()].some(p => p.pair || pkPair(p.uid));
  return m;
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
    // The header and the final places are in the first answer: show them while the rounds load.
    if (!EV.data) { EV.data = data; EV.partial = true; EV.model = build(); rerender(); }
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
    // A round that didn't answer leaves holes in every record: say so and ask again.
    // (A live round that misses one poll still has its last answer: that isn't a hole.)
    const lost = want.filter((rid, i) => !got[i] && !data.rounds[rid]).length;
    EV.error = lost ? `${plural(lost, "round")} didn't load, so records and standings are incomplete. Trying again.` : null;
    rememberEvent(d.event);
    if (isPinned(id) && eventOver(d.event)) store.set("pin", null);
    const before = EV.partial ? null : EV.model;
    let model = build();
    // A finished event whose cut never reached the Play Hub: Packs.Ink may hold its places.
    if ((model.cutMissing || model.finalOpen) && !lost && data.final === undefined) {
      data.final = (await getJSON(`/final/${id}`).catch(() => ({}))).final;
      if (EV.id !== id) return;
      if (data.final) model = build();
    }
    if (lost) model.cutMissing = model.finalOpen = false;                  // the cut may be in a round that didn't load
    EV.partial = false;
    EV.model = model;
    EV.fetched = Date.now();
    refreshFollowNames(EV.model);
    if (before) watchFollowed(before, EV.model);
    else primeSeen(EV.model);
    scheduleOdds();
    // New lists published since the last load (Day 2 opens them): pick them up too.
    if (EV.deckState === "done" && [...EV.model.players.values()].some(p => p.deck && !EV.decks[p.deck])) { EV.deckState = "idle"; loadDecks(); }
  } catch (e) {
    if (EV.id === id) EV.gone = e.status === 404;
    if (EV.id === id) EV.error = e.status === 404 ? "That event isn't on the Play Hub (or isn't public)." : "Couldn't reach the Play Hub just now. Retrying.";
  } finally {
    if (EV.loading === id) EV.loading = false;
  }
  if (EV.id !== id) return;
  // Polling covers live events we hold; a failed first load or a finished event needs its own second try.
  if (EV.error && !EV.gone && (!EV.data || finished(EV.data.event))) setTimeout(() => { if (EV.id === id && onPage()) refreshEvent(); }, 6000);
  rerender();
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

// change toasts for followed players (pairing posted / result in)
function primeSeen(model) {
  const seen = store.get("seen", {});
  for (const f of mineList()) {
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
  for (const f of mineList()) {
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
    else if (prev && prev.startsWith(`${h.g}:`) || prev) msg = `<b>${esc(p.name)}</b> ${esc(resText(h).toLowerCase())} ${esc(rl)}${h.oppName ? ` vs ${esc(h.oppName)}` : ""}`;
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
// The top cut has results: played on the Play Hub, or its places came from elsewhere (m.finalFrom).
const cutOn = m => !!m.finalFrom || cutPlayed(m);
const cutPlayed = m => m.cutRounds.some(r => r.matches && r.matches.length);
const cutSource = m => m.finalFrom ? `The Play Hub has no result for ${cutPlayed(m) ? "the final" : "this top cut"}. These places are from <a href="https://elorcana.com" target="_blank" rel="noopener">${esc(m.finalFrom)}</a>.`
  : m.cutMissing ? "The Play Hub has no results for this top cut, so these are the standings after the Swiss."
  : m.finalOpen ? "The Play Hub's bracket doesn't show who won the final, so 1st place here isn't certain." : "";
const swissOver = m => m.swissRounds.length > 0 && m.swissRounds.every(r => r.status === "COMPLETE") && m.swissRounds.length >= m.swissPlanned;
function currentTarget() {
  const m = EV.model; if (!m) return null;
  const { list, def } = cutTargets(m);
  const t = Number(Q().get("cut"));
  return list.includes(t) ? t : def;
}
async function scheduleOdds() {
  const m = EV.model;
  if (!m || EV.partial || !m.standings.length || swissOver(m)) return;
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
  if (!out.ok) { if (ROOT) EV.oddsFailed = key; rerender(); return; } // closed page: not a failure
  if (!EV.model) return; // left the event while this ran
  if (EV.model !== m && progressKey(EV.model) !== progressKey(m)) return scheduleOdds();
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
/** Lists we hold for the event under names its roster doesn't have (real names, usually). Shown as
 *  published, never tied to a player by place. */
function loosePk(m) {
  if (!EV.pk || !EV.pk.t || [...m.players.values()].some(p => p.deck && !p.deck.startsWith("pk:"))) return [];
  const rows = EV.pk.t.rows.filter(r => r.deck), known = new Set([...EV.pk.byUid.values()].map(r => r.deck)), left = rows.filter(r => !known.has(r.deck));
  return left.length > rows.length / 2 ? rows : left; // mostly strangers: keep the event's lists together
}
const listsPending = () => EV.partial || EV.pk == null || EV.pk === "loading";
/** {id: deck} for a few lists, from the Play Hub or from Packs.Ink's own tournament decks. */
async function fetchLists(ids) {
  const hub = ids.filter(id => !id.startsWith("pk:")), own = ids.filter(id => id.startsWith("pk:"));
  const [a, b] = await Promise.all([hub.length ? getJSON(`/decks/${hub.join(",")}`).then(d => d.decks || {}) : {}, own.length && SITE ? catalog().then(() => SITE.lists(own)).catch(e => { if (!hub.length) throw e; return {}; }) : {}]);
  return { ...a, ...b };
}
// quiet: started by the page, not by a tap. It fills in once at the end instead of redrawing
// the page under the reader for every batch (the Cards view still shows its progress).
async function loadDecks({ quiet = false } = {}) {
  const m = EV.model;
  if (!m || EV.deckState === "loading") return;
  const ids = [...new Set([...m.players.values()].map(p => p.deck).filter(Boolean))].filter(id => !EV.decks[id]);
  if (!ids.length) { EV.deckState = "done"; rerender(); return; }
  EV.deckState = "loading"; EV.deckTotal = ids.length + Object.keys(EV.decks).length; EV.deckDone = Object.keys(EV.decks).length;
  if (!quiet) rerender();
  const id0 = EV.id;
  const chunks = [];
  for (let i = 0; i < ids.length; i += 30) chunks.push(ids.slice(i, i + 30));
  let k = 0;
  async function lane() {
    while (k < chunks.length) {
      const c = chunks[k++];
      const got = await fetchLists(c).catch(() => fetchLists(c)).catch(() => ({})); // one more try, then on
      if (EV.id !== id0) return;
      Object.assign(EV.decks, got);
      EV.deckDone = Object.keys(EV.decks).length;
      if (!quiet || Q().get("v") === "cards") rerenderSoon();
    }
  }
  await Promise.all([lane(), lane(), lane(), lane()]);
  if (EV.id !== id0) return;
  EV.deckState = "done";
  EV.model = build();
  rerender();
}

// Opening a player's card is the ask: their list loads by itself.
async function loadOneDeck(id) {
  if (EV.oneDeck === id) return;
  EV.oneDeck = id;
  const id0 = EV.id, got = await fetchLists([id]).catch(() => ({}));
  EV.oneDeck = null;
  if (EV.id !== id0) return;
  if (got[id]) { EV.decks[id] = got[id]; EV.model = build(); } else EV.noList.add(id);
  rerender();
}

// By archetype or by ink pair. Archetypes come from the lists, so the whole table waits for them:
// with one list opened, one player was named and everyone else read "other".
function deckCover(m) {
  let field = 0, has = 0, got = 0, pairs = 0;
  for (const p of m.players.values()) {
    if (p.noShow || !p.hist.length) continue;
    field++;
    if (p.pair) pairs++;
    if (p.deck) { has++; if (EV.decks[p.deck]) got++; }
  }
  const most = has > 0 && has >= field / 2, can = most && E.rulesApply(m.event.start, m.event.format);
  // `read`: worth loading unasked, for archetypes, for the pairs where nobody revealed them, or because
  // there are only a few (Tampa ME2's 21), so every row that has a list names its deck.
  return { can, most, read: can || (most && pairs < field / 2) || (has > 0 && has <= 60), ready: has > 0 && got >= has * 0.95, has, field };
}
const byOf = m => { const c = deckCover(m); return c.can && c.ready && STATE.by === "arch" ? "arch" : "pair"; };
function byToggle(m) {
  const c = deckCover(m), b = byOf(m);
  if (!c.can) return "";
  if (!c.ready) return EV.deckState === "loading" ? `<span class="lv-hs">Reading the lists for archetypes…</span>` : `<button class="lv-b" data-act="lists">Split by archetype</button>`;
  return `<span class="lv-chips"><button class="lv-b ${b === "arch" ? "on" : ""}" aria-pressed="${b === "arch"}" data-set="by=arch">Archetypes</button><button class="lv-b ${b === "pair" ? "on" : ""}" aria-pressed="${b === "pair"}" data-set="by=pair">Ink pairs</button></span>`;
}
const keyLabel = (k, by) => (k ? (by === "arch" ? archKeyLabel(k) : E.pairLabel(k)) : "Not posted");

// ---------------------------------------------------------------------------------------
// render
let renderQueued = false;
function rerenderSoon() { if (!renderQueued) { renderQueued = true; setTimeout(() => { renderQueued = false; rerender(); }, 400); } }
let fastQueued = false;
function rerenderSoonFast() { if (!fastQueued) { fastQueued = true; requestAnimationFrame(() => { fastQueued = false; rerender(); }); } }
function rerender() {
  if (!onPage()) return;
  // Keep the search box (value + focus) and the scroll position across a data refresh.
  const a = document.activeElement;
  const focusId = a && a.id && a.tagName === "INPUT" && a.closest("#lvPage") ? a.id : null;
  const sel = focusId ? [a.selectionStart, a.selectionEnd] : null;
  const y = window.scrollY;
  render();
  if (focusId) { const el = document.getElementById(focusId); if (el) { el.focus({ preventScroll: true }); try { el.setSelectionRange(...sel); } catch {} } }
  window.scrollTo(0, y);
}
// Boxes that filter what is on the page: id -> [state key, what else a new search resets].
const FILTERS = { ovQ: {}, suQ: { suShow: 40 }, stQ: { stShow: 100 }, prQ: { prShow: 120 }, cdQ: {}, fwQ: {}, seasonQ: { seasonShow: 25 }, qlQ: { qlShow: 50 }, liQ: { liShow: 50 }, dkQ: { dkFin: 10 } };

// A redraw replaces every element, so a keyboard user would start again at the top of the page:
// put focus back on the same control, or on the row a closed window was opened from.
const FOCUS_BY = ["data-set", "data-sort", "data-act", "data-player", "data-deck", "data-l", "data-cut", "data-step", "data-close", "href"];
let popFrom = null;
function focusMark() {
  const a = document.activeElement, k = a && a.closest("#lvPage,.lv-pop") && !a.id && FOCUS_BY.find(x => a.hasAttribute(x));
  if (!k) return null;
  const v = a.getAttribute(k), id = a.getAttribute("data-id"), at = `[${k}="${CSS.escape(v)}"]${id ? `[data-id="${CSS.escape(id)}"]` : ""}`;
  return k === "data-set" ? [at, `[data-set^="${CSS.escape(v.split("=")[0] + "=")}"]`] : [at]; // "Show more" carries a new number each time
}
function render() {
  if (!onPage()) return;
  const was = !!$(".lv-pop"), mark = focusMark();
  renderPage();
  const pop = $(".lv-pop"), a = document.activeElement;
  if (pop && !was) popFrom = mark;
  if (a && a !== document.body && a.isConnected) return;
  const el = ((was && !pop ? popFrom : mark) || []).map(s => $(s, pop || $("#lvPage"))).find(Boolean);
  if (el) el.focus({ preventScroll: true });
}
function renderPage() {
  LAST = null;
  const q = Q(), app = $("#lvPage"), sc = TL.el && TL.el.querySelector(".cal-tl-scroll");
  if (sc && sc.isConnected) TL.x = sc.scrollLeft; // taking it off the page forgets how far it was scrolled
  if (q.get("follow")) handleFollowLink(q);
  renderBar();
  renderPin();
  const id = Number(q.get("e")), player = Number(q.get("player")), l = id ? null : q.get("l"), was = $("#lvPage .lv-poster");
  if (was && was.offsetHeight > 200) POSTER.h = was.offsetHeight; // kept while a window borrows the image, so the page under it doesn't move
  // Nothing but a loaded event or a finish (?l=) keeps a window open. It used to stay up (and the
  // page stayed locked) after its Profile link, because the other views returned before this was checked.
  // An event still on its way keeps the early window (earlyPlayer), or any redraw would take it off.
  if (!l && (player || !id || EV.id !== id || (!EV.data && (EV.error || !q.get("p"))))) dropPop();
  if (player) { stopPolling(); renderProfile(app, player); }
  else if (!id && q.get("name")) { stopPolling(); renderNamed(app, q.get("name")); }
  else if (!id) {
    stopPolling(); EV.id = null; EV.data = null; EV.model = null;
    const v = q.get("v");
    document.title = { season: "Lorcana Player Stats & Season Standings — Packs.Ink", meta: "Lorcana Meta: Decks, Win Rates & Matchups — Packs.Ink", events: "Lorcana DLCs, CCQs & Championships — Packs.Ink",
      decks: "Lorcana Decklists by Deck — Packs.Ink", compare: "Compare Lorcana Decklists — Packs.Ink", qualified: "Who Is Qualified: Lorcana Championship Invites — Packs.Ink", now: "Live Lorcana Events — Packs.Ink", player: "Make a Player Card — Packs.Ink" }[v] || HOME_TITLE;
    ({ season: renderSeason, meta: renderMeta, deck: renderDeck, events: renderEvents, now: renderNow, decks: renderMeta, compare: renderCompare, qualified: renderQualified, player: renderMaker }[v] || renderHub)(app, q);
  } else if (EV.id !== id) { app.innerHTML = `<div class="lv-load">Loading event…</div>`; earlyPlayer(id, Number(q.get("p"))); openEvent(id).then(() => { if (EV.id === id) startPolling(); }); }
  else if (!EV.data) { app.innerHTML = EV.error ? `<div class="lv-card"><div class="lv-err">${esc(EV.error)}</div><a class="lv-b" href="${href({ v: "events" })}">Back to Events</a></div>` : `<div class="lv-load">Loading event…</div>`; if (!EV.error) earlyPlayer(id, Number(q.get("p"))); }
  else renderEvent(app, q);
  for (const [k, reset] of Object.entries(FILTERS)) { const el = $("#" + k); if (el) el.addEventListener("input", () => { Object.assign(STATE, reset, { [k]: el.value }); rerenderSoonFast(); }); }
  placeTimeline();
  // On a phone the strips scroll sideways: start with the chosen one in view, and fade the edge while there is more.
  for (const s of app.querySelectorAll(".lv-head .lv-tabs,.lv-head > .lv-chips")) {
    const on = $(".on", s), cue = () => s.classList.toggle("lv-more", s.scrollWidth - s.clientWidth - s.scrollLeft > 8);
    if (on && s.scrollWidth > s.clientWidth) s.scrollLeft = on.offsetLeft - s.offsetLeft - (s.clientWidth - on.offsetWidth) / 2;
    cue(); s.addEventListener("scroll", cue, { passive: true });
  }
  if (l) showList(l);
  if (!$(".lv-pop")) placePoster();
}
function stopPolling() { clearInterval(pollTimer); pollTimer = null; }
function handleFollowLink(q) {
  const uids = [...new Set(String(q.get("follow")).split(",").map(Number).filter(n => Number.isSafeInteger(n) && n > 0))].slice(0, 50);
  const g = GROUPS[q.get("g")] ? q.get("g") : "watch";
  const n1 = q.get("n");
  for (const k of ["follow", "g", "n"]) q.delete(k);
  history.replaceState(null, "", "/compete" + (q.toString() ? "?" + q : ""));
  const fresh = uids.filter(u => !isFollowed(u));
  if (!fresh.length) return;
  const nameOf = u => (EV.model && EV.model.players.get(u) || {}).name || (uids.length === 1 ? n1 : null) || null;
  for (const u of fresh) follow(u, nameOf(u), g);
  toast(fresh.length === 1 ? `Following <b>${esc(nameOf(fresh[0]) || "this player")}</b>${g !== "watch" ? ` in ${esc(GROUPS[g])}` : ""}. They get a tile on every event page they play.`
    : `Following ${fresh.length} players in ${esc(GROUPS[g])}. Names fill in as they show up in events.`,
    { action: { label: "Undo", run: () => { for (const u of fresh) unfollow(u); rerender(); } } });
}

// ---------------------------------------------------------------------------------------
// The pinned event: one, kept on this device, on a bar over every Compete page but its own (and a
// link on the site's home page, HomePinnedEvent in Index.html). It comes off by itself when the
// event is over. Its own small poll: event pages stop theirs the moment you leave them.
const PIN = { at: 0, m: null, busy: false };
const isPinned = id => (store.get("pin", null) || {}).id === id;
/** Done, or as good as: a store that never closes its event leaves it "in progress" for months. */
const eventOver = ev => finished(ev) || (!!ev.start && Date.parse(ev.start) < Date.now() - 864e5 && (!(ev.phases || []).some(p => (p.rounds || []).length) || !!idleSince(ev)));
function togglePin() {
  const ev = EV.data.event, on = !isPinned(ev.id);
  store.set("pin", on ? { id: ev.id, name: C.titleOf(ev).full, start: ev.start } : null);
  Object.assign(PIN, { at: 0, m: null });
  toast(on ? "Pinned. Compete opens here until the event ends." : "Unpinned.", { ms: 5000 });
  rerender();
}
async function refreshPin() {
  const p = store.get("pin", null);
  if (!p || PIN.busy || EV.id === p.id || document.visibilityState !== "visible") return;
  PIN.busy = true; PIN.at = Date.now();
  try {
    const d = await getJSON(`/event/${p.id}`);
    if (!isPinned(p.id)) return;
    if (eventOver(d.event)) store.set("pin", null);
    else {
      const last = E.roundsToFetch(d.event).pop(), r = last && await getJSON(`/round/${last}`).catch(() => null);
      if (!isPinned(p.id)) return;
      PIN.m = E.buildModel({ event: d.event, regs: d.regs, rounds: r ? { [last]: r } : {} });
    }
  } catch (e) { if (e.status === 404 && isPinned(p.id)) store.set("pin", null); } finally { PIN.busy = false; }
  renderPin();
}
function renderPin() {
  const box = $("#lvPin"), p = store.get("pin", null);
  if (!box) return;
  if (!p || Number(Q().get("e")) === p.id) { box.innerHTML = ""; return; }
  const m = PIN.m && PIN.m.event.id === p.id ? PIN.m : null, st = m && statusLine(m), t = m && m.event.timer || {};
  // The table of the first of "you, then who you follow" still playing this round.
  const at = st && st.live && mineList().map(f => ({ f, h: ((m.players.get(f.uid) || {}).hist || []).find(h => h.g === st.r.g) })).find(x => x.h && x.h.res === "P");
  box.innerHTML = `<a class="lv-pinned" href="${href({ e: p.id })}">${glyph("pin", "18px")}<span class="grow"><b>${esc(p.name)}</b>
    <span class="lv-sub">${st ? esc(st.text) : "Pinned"}${at ? ` · ${isMe(at.f.uid) ? "you" : esc(at.f.name)}: table ${at.h.table} vs ${esc(at.h.oppName || "?")}` : ""}</span></span>${st && st.live && t.end ? `<span class="lv-clock">${clockSpan(t)}</span>` : ""}<span class="lv-sub">›</span></a>`;
}

// ---------------------------------------------------------------------------------------
// season data, shared by the home page, the season page and profiles
const LOADED = new Map(); // key -> {d: "loading" | data | {error}, until, busy}
/** Keep an answer for `mins`, then fetch it again behind the one on screen: people leave the site
    open for a whole DLC weekend. A failure is retried after 20 s, and never replaces good data. */
function keep(key, mins, get, done = rerender) {
  let x = LOADED.get(key);
  if (!x) LOADED.set(key, x = { d: "loading", until: 0, busy: false });
  if (!x.busy && Date.now() > x.until) {
    x.busy = true;
    get().then(d => { x.d = d; x.until = Date.now() + mins * 60_000; }, e => {
      if (!ready(x.d)) x.d = { error: e.status || true };
      x.until = Date.now() + 20_000;
      if (e.status !== 404 && e.status !== 501) setTimeout(done, 20_500); // nothing else would ask again
    }).then(() => { x.busy = false; done(); });
  }
  return x.d;
}
const load = (path, mins = 30, get = () => getJSON(path)) => keep(path, mins, get);
const ready = d => d && d !== "loading" && !d.error;
const NOW_SEASON = () => C.seasonNow(today());
const standingsOf = n => load(`/standings?season=${n}`);
// The tour's dates come from the site's own calendar; results come from the archive.
const calendar = () => (SB ? load("calendar", 60, async () => {
  const { data, error } = await SB.from("calendar_events").select("kind,title,starts_on,ends_on,location,country,event_id,latitude,longitude").eq("confirmed", true).in("kind", ["dlc", "ccq"]).gte("starts_on", "2025-09-01").order("starts_on").limit(1000);
  if (error) throw error;
  return data || [];
}) : []);
const stopsOf = n => { const s = standingsOf(n), c = calendar(); return C.seasonStops(n, Array.isArray(c) ? c.filter(x => x.kind === "dlc") : [], ready(s) ? s.events : [], today()); };
/** Qualifiers still to be played, soonest first. */
const ccqsAhead = () => { const c = calendar(); return Array.isArray(c) ? c.filter(x => x.kind === "ccq" && !C.otherLeague(x) && x.starts_on >= today()) : []; };
const milesTo = x => (STATE.near && x.latitude != null && x.longitude != null ? SITE.miles(STATE.near.lat, STATE.near.lng, Number(x.latitude), Number(x.longitude)) : null);
async function nearMe() {
  if (STATE.near || STATE.nearBusy) { STATE.near = null; return rerender(); }
  STATE.nearBusy = true; rerender();
  try { STATE.near = await SITE.locate(); } catch (e) { toast(esc(e && e.message || "Couldn't get your location.")); }
  STATE.nearBusy = false; rerender();
}
const aheadLi = x => { const a = C.aheadOf(x), id = x.event_id, mi = milesTo(x);
  const body = `<span class="lv-day"><b>${esc(fmtDay(x.starts_on)[1])}</b>${esc(fmtDay(x.starts_on)[0])}</span><span class="grow"><b>${esc(a.name)}</b><span class="lv-sub">${esc([a.town, a.venue].filter(Boolean).join(" · "))}</span></span><span class="lv-sub r">${mi == null ? "" : `<b>${fmtN(Math.round(mi))} mi</b><br>`}${esc(inDays(x.starts_on))}</span>`;
  return `<li>${id ? `<a class="lv-li" href="${href({ e: id })}">${body}</a>` : `<span class="lv-li">${body}</span>`}</li>`; };
const fmtDay = d => [new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", timeZone: "UTC" }), String(Number(d.slice(8, 10)))];
// China and Japan don't report to the Play Hub. The Tournaments tab has some of those stops.
const paperStops = () => (SB ? load("paperStops", 60, async () => {
  const { data, error } = await SB.from("tournaments").select("id,name,event_date,num_players").ilike("name", "%DLC%").gte("event_date", "2025-09-01").order("num_players", { ascending: false }).limit(200);
  if (error) throw error;
  return data || [];
}) : []);
const paperOf = x => { const t = paperStops(), city = x.name.replace(/^DLC /, "").toLowerCase(); return Array.isArray(t) ? t.find(p => p.event_date >= x.from && p.event_date <= x.to && p.name.toLowerCase().includes(city)) : null; };
const winnerOf = C.winnerOf;
const noCut = `<span class="r lv-sub">No top cut</span>`;
const playerLink = t => `<a class="lv-pn" href="${href({ player: t.uid })}">${esc(t.handle || "Player " + t.uid)}</a>`;
// A row that opens one thing while the names in it open others: the row's own link lies under
// them (.lv-st). A link inside a link is not HTML, and the parser pulls the row apart.
const cover = (url, label, l = "") => `<a class="lv-cv" href="${url}" aria-label="${esc(label)}"${l ? ` data-l="${esc(l)}" data-keep` : ""}></a>`;
const listHref = l => href({ ...cur(), l });

function stopCard(x, next) {
  const main = x.events.filter(e => e.tier !== "ccq"), lost = x.state === "done" && !x.k && !x.events.length, tab = lost ? paperOf(x) : null; // x.k: a stop the Play Hub does have
  const cls = x.state === "done" ? "" : x === next ? "next" : "later";
  const body = `<b>${esc(x.name.replace(/^DLC /, ""))}</b><span class="lv-sub">${esc(fmtRange(x.from, x.to))}</span>
    ${main.map(winnerOf).filter(Boolean).map(w => `<span class="win"><span class="lv-star">${glyph("trophy")}</span><span>${playerLink(w)}</span></span>`).join("")
      || (x.state === "now" ? `<span class="win"><span class="lv-dot"></span><span>On now</span></span>` : x === next ? `<span class="win"><span class="lv-star">Next, ${esc(inDays(x.from))}</span></span>` : tab ? `<span class="win lv-sub"><span>${plural(tab.num_players, "player")}, see results</span></span>` : lost ? `<span class="win lv-sub"><span>No results here</span></span>` : "")}`;
  const e = main[0] || x.events[0], id = e ? e.id : x.k && x.state !== "next" ? Number(Object.keys(C.STOPS.find(s => s.k === x.k).ev)[0]) : null;
  if (tab) return `<a class="lv-stop ${cls}" href="/decks?tourney=${encodeURIComponent(tab.id)}">${body}</a>`;
  return id ? `<div class="lv-stop lv-st ${cls}">${cover(href({ e: id }), x.name)}${body}</div>` : `<div class="lv-stop ${cls}">${body}</div>`;
}
const nextStop = stops => stops.find(s => s.state === "next") || null;

const SEASON_COLS = [["rank", "#", 1, "n"], ["handle", "Player", 1, ""], ["score", `<span class="lv-hide-s">Season </span>Elo`, -1, "n"], ["best", "Best finish", -1, ""], ["events", "Events", -1, "n lv-hide-s"], ["w", "Record", -1, "n lv-hide-s"], ["elo", "Career Elo", -1, "n lv-hide-s"]];
const seasonVal = (r, k) => (k === "best" ? (r.best ? Math.log2(Math.max(r.best.players, 1) / r.best.place) : null) : k === "handle" ? String(r.handle || "").toLowerCase() : r[k]);
const SCORE_NOTE = `<b>Season Elo</b> starts everyone at 1500, and every match at a circuit event moves both players. Beating someone rated above you is worth more, and a loss costs you. Byes and intentional draws don't count.`;
function boardRow(r) {
  return `<tr class="hov ${isMine(r.uid) ? "me" : ""}"><td class="n rk">${r.rank}</td><td class="lv-pl"><span class="lv-nm"><b>${playerLink(r)}</b>${isMe(r.uid) ? ` <span class="lv-pill gold">you</span>` : ""}</span></td>
    <td class="n"><b>${Math.round(r.score)}</b></td><td style="white-space:nowrap">${r.best ? `<a href="${href({ e: r.best.event_id, p: r.uid })}">${placeOfField(r.best)}</a>` : "–"}<div class="lv-sub lv-only-s">${plural(r.events, "event")}</div></td>
    <td class="n lv-hide-s">${r.events}</td><td class="n lv-hide-s">${recW(r)}</td><td class="n lv-hide-s">${r.elo == null ? "–" : Math.round(r.elo)}</td></tr>`;
}
const ranked = d => C.ranked(d.leaders);
// Everyone's place, not just the 300 the other pages start from. Asked for only by the standings
// and by a page that needs somebody outside them; the 300 stand in until it is here.
const boardOf = n => load(`/board?season=${n}`, 60, async () => ({ rows: C.ranked(C.boardRows(await getJSON(`/board?season=${n}`))) }));
/** A player's row on the season board: "loading", or null when they have none (or the full board didn't load). */
function placeIn(n, uid) {
  const s = standingsOf(n);
  if (!ready(s)) return s === "loading" ? s : null;
  const hit = ranked(s).find(r => r.uid === uid);
  if (hit || s.players <= s.leaders.length) return hit || null;
  const b = boardOf(n);
  return ready(b) ? b.rows.find(r => r.uid === uid) || null : b === "loading" ? b : null;
}

// ---------- home ----------
function youCard() {
  if (!ME) return `<section class="lv-card"><div class="lv-head-r"><div><h2 class="lv-h2" style="margin:0">Which player are you?</h2>
      <p class="lv-lede">Pick your Play Hub name once, in settings. Your season, rating and results then lead this page.</p></div>
      <button class="lv-b on" data-act="me">Pick my name</button></div></section>`;
  const p = profileOf(ME.uid), n = NOW_SEASON(), s = standingsOf(n);
  if (p === "loading") return `<section class="lv-card"><h2>${esc(ME.name)}</h2><div class="lv-load">Loading your results…</div></section>`;
  if (p.error) return `<section class="lv-card"><h2>${esc(ME.name)}<span class="lv-hs"><a href="${href({ player: ME.uid })}">Your page ›</a></span></h2><div class="lv-empty">${p.error === 404 ? "No circuit events or Set Championships on record for you yet. They show here once you've played one." : "Your results didn't load just now."}</div></section>`;
  const evs = playedEvents(p.events);
  return `<section class="lv-card"><h2><a href="${href({ player: ME.uid })}" style="text-decoration:none">${esc(ME.name)}</a><span class="lv-hs"><a href="${href({ player: ME.uid })}">Your page ›</a></span></h2>
    ${sumBar(headline(ME.uid, evs))}
    <h3 class="lv-h3">Your last events</h3><ul class="lv-list">${evs.slice(0, 4).map(resultLi(ME.uid)).join("")}</ul></section>`;
}
const resultLi = uid => e => `<li><a class="lv-li" href="${href({ e: e.id, p: uid })}">${inks(e.pair)}<span class="grow"><b>${esc(C.titleOf(e).full)}</b><span class="lv-sub">${esc([fmtDate(e.date), C.placeOf(e).text].filter(Boolean).join(" · "))}</span></span>
  <span class="r">${placeOfField(e)}<div class="lv-sub">${recW(e)}</div></span></a></li>`;

// The newest circuit events, reaching back a season while this one has no major of its own.
function newestEvents() {
  const n = NOW_SEASON(), s = standingsOf(n);
  if (!ready(s)) return s;
  if (!C.needsLastSeason(n, s.events)) return s.events;
  const p = standingsOf(n - 1);
  return p === "loading" ? p : ready(p) ? [...s.events, ...p.events] : s.events;
}
function lastMajorCard(events) {
  const x = C.lastMajor(events), on = nowEvents() || [], stop = C.awaited(events, today());
  const due = stop && !on.some(e => C.stopOf(e) === stop) ? stop : null; // the Live strip already has it
  const wait = due ? `<section class="lv-card lv-lead"><p class="lv-kick">${due.to < today() ? "Just played" : "On this weekend"} · ${esc(fmtRange(due.from, due.to))}</p><h2>${esc(due.name)}</h2>
    <div class="lv-chips">${Object.entries(due.ev).map(([id, t]) => `<a class="lv-b" href="${href({ e: id })}">${esc(t || due.name)} ›</a>`).join("")}</div></section>` : "";
  if (!x) return wait;
  const lead = x.mains.find(winnerOf) || x.mains[0], w = winnerOf(lead), won = w && listOf(lead, w.uid), ver = won && won.deck ? versionOf(won.deck, lead.date) : "";
  const img = w && w.pair && artOf(sigOf(w.pair, ver) || (archsOf().find(a => a.k === w.pair) || {}).sig);
  const li = (e, p) => { const l = `${e.id}-${p.uid}`, has = listOf(e, p.uid);
    return `<li class="lv-st ${isMine(p.uid) ? "me" : ""}">${cover(listHref(l), `${p.handle}, ${ord(p.place)}`, l)}<span class="pl">${p.place}</span><span class="grow"><b>${playerLink(p)}</b></span>${has && has.deck ? `<span class="lv-sub lv-lt">List</span>` : ""}${inks(p.pair)}</li>`; };
  return `${wait}<section class="lv-card lv-lead lv-hero">
    <div class="lv-hero-t">${img ? `<img class="lv-hero-i" src="${esc(img)}" alt="">` : ""}
      <p class="lv-kick">${esc([x.name, fmtRange(x.from, x.to)].join(" · "))}</p>
      ${w ? `<h2><span class="lv-star">${glyph("trophy", "1em", "Winner")}</span> ${playerLink(w)}</h2>
        <p class="lv-hero-d">${inks(w.pair, true)} ${esc([w.pair ? E.pairLabel(w.pair) : "", ver].filter(Boolean).join(" "))}</p>` : `<h2><a href="${href({ e: lead.id })}">${esc(x.name)}</a></h2>`}
      <div class="lv-acts">${won && won.deck ? `<a class="lv-b on" href="${listHref(`${lead.id}-${w.uid}`)}" data-l="${lead.id}-${w.uid}" data-keep>Winning list</a>` : ""}${stopMeta(x) ? `<a class="lv-b" href="${href({ v: "meta", ev: stopMeta(x) })}">Breakdown</a>` : ""}<a class="lv-b ${won && won.deck ? "" : "on"}" href="${href({ e: lead.id })}">Full results</a></div></div>
    <div class="lv-big">${x.mains.map(e => { const ew = winnerOf(e), list = e.top.filter(p => !(ew && e === lead && p.place === 1)).slice(0, 6);
      return `<div><h3><a href="${href({ e: e.id })}">${esc(C.titleOf(e).title)}</a> <span class="lv-sub">${plural(e.players, "player")}${ew ? "" : ", Swiss only"}</span></h3><ul class="lv-list">${list.map(p => li(e, p)).join("")}</ul></div>`; }).join("")}</div></section>`;
}
const nowEvents = () => { const d = load("/now", 1); return ready(d) ? d.events : null; };
// First thing on Home, always: what is on right now, and the way into the Live tab.
function liveStrip(next) {
  const now = nowEvents(), big = (now || []).filter(C.isBig), n = (now || []).length;
  return `<a class="lv-live ${big.length ? "on" : ""}" href="${href(big.length === 1 ? { e: big[0].id } : { v: "now" })}"><span class="lv-dot ${n ? "" : "off"}"></span>
    <span class="grow"><b>${big.length ? esc(big.length === 1 ? C.titleOf(big[0]).full : `${big.length} big events on now`) : now ? (n ? `${plural(n, "event")} running now` : "Nothing running right now") : "Checking what's on…"}</b>
      ${big.length ? `<span class="lv-sub">Pairings, standings and cut odds as they happen</span>` : next ? `<span class="lv-sub">Next big one: ${esc(next.name)}, ${esc(fmtRange(next.from, next.to))}</span>` : ""}</span><span class="lv-b on">${big.length === 1 ? "Watch" : "Open Live"} ›</span></a>`;
}
const liveLi = (e, meta) => `<li><a class="lv-li" href="${meta === true ? metaTabOf(e.id) : href({ e: e.id })}"><span class="grow"><b>${esc(C.titleOf(e).full)}</b><span class="lv-sub">${esc([C.stopOf(e) ? "" : e.store, C.placeOf(e).text].filter(Boolean).join(" · "))}</span></span><span class="lv-sub r">${plural(e.players, "player")}</span></a>${e.pairs && meta !== true ? `<a class="lv-b" href="${metaTabOf(e.id)}">Meta ›</a>` : ""}</li>`;

const wonBy = w => `<span class="r"><span class="lv-star">${glyph("trophy")}</span> ${playerLink(w)} ${inks(w.pair)}</span>`;
function eventLi(e) {
  const w = winnerOf(e), ccq = e.tier === "ccq";
  return `<li class="lv-st">${cover(href({ e: e.id }), evShort(e))}<span class="grow"><b>${esc(evShort(e))}</b><span class="lv-sub">${esc(ccq ? [C.ccqTitle(e).town, fmtDate(e.date), plural(e.players, "player")].filter(Boolean).join(" · ") : evLine(e))}</span></span>${w ? wonBy(w) : C.isSwissOnly(e) ? noCut : ""}</li>`;
}
const ccqLi = e => { const w = winnerOf(e), t = C.ccqTitle(e); return `<li class="lv-st">${cover(href({ e: e.id }), t.name)}<span class="grow"><b>${esc(t.name)}</b><span class="lv-sub">${esc([t.town, fmtDate(e.date), plural(e.players, "player")].filter(Boolean).join(" · "))}</span></span>${w ? wonBy(w) : noCut}</li>`; };
// ---------- the meta: circuit events beside duels.ink's ranked games (live/meta.mjs) ----------
const metaOf = () => load("/meta", 60);
// The set the meta feed covers (it moves to a new set by itself, live/meta.mjs CORE_SETS): every list on a deck page keeps to it.
const setNow = () => { const d = metaOf(); return M.setOn(ready(d) ? d.since : E.ARCHETYPES.since); };
const deckHref = (k, a) => href({ v: "deck", k, a });
const deckLink = k => `<a class="lv-pair" href="${deckHref(k)}">${inks(k)} <span>${esc(E.pairLabel(k)).replace("/", "/<wbr>")}</span></a>`;
const cutOf = d => (d.ladder ? (d.ladder[STATE.mCut] ? STATE.mCut : Object.keys(d.ladder)[0]) : null);
// Green or red only when the 95% range clears 50%; faded when there is too little to go on.
const wrText = (r, thin, dp = 1) => (!r || !r.n ? `<span class="lv-muted">–</span>`
  : `<span class="${r.lo > 0.5 ? "lv-w" : r.hi < 0.5 ? "lv-l" : ""}${r.n < thin ? " lv-thin" : ""}" data-tip="${esc(`${fmtN(r.n)} played: ${fmtN(r.w)} won, ${fmtN(r.l)} lost${r.d ? `, ${fmtN(r.d)} drawn` : ""}\nLikely range ${pct(r.lo)} to ${pct(r.hi)}`)}">${pct(r.wr, dp)}</span>`);
const EV_THIN = 100, LD_THIN = 200, MU_THIN = 20;
const DUELS = `<a href="https://duels.ink" target="_blank" rel="noopener">duels.ink</a>`;
// Our own tournament names, said the way the rest of Compete says them.
const paperName = n => String(n || "").replace(/^CCQ (.+?) 20\d\d$/, "$1 CCQ").replace(/^(DLC .+?) 20\d\d - /, "$1 · ");
const evShort = e => (e.tier === "ccq" ? C.ccqTitle(e).name : C.titleOf(e).full);
const evSpan = d => `${plural(d.events.length, "circuit event")} with decks known, ${esc(fmtRange(d.events[0].date, d.events[d.events.length - 1].date))}`;
const ldNote = c => `${fmtN(c.n)} ranked ${c.unit === "match" ? "matches" : "games"} on ${DUELS}, ${esc(fmtRange(c.week.from, c.week.to))}`;

// Popularity against win rate, one mark per ink pair. The mark is the pair's own ink icons, so
// nothing here is told apart by colour alone.
function metaChart(d) {
  const rows = M.metaRows(d).filter(r => r.ev && r.ev.share >= 0.015 && r.ev.n >= EV_THIN);
  if (rows.length < 3) return "";
  const xs = rows.map(r => Math.log(r.ev.share)), x0 = Math.min(...xs), x1 = Math.max(...xs), dev = Math.max(0.03, ...rows.map(r => Math.abs(r.ev.wr - 0.5))) * 1.12;
  const X = s => 6 + 88 * (Math.log(s) - x0) / (x1 - x0 || 1), Y = w => 50 + 50 * (w - 0.5) / dev;
  const step = dev > 0.06 ? 0.05 : 0.02, yt = [-2, -1, 0, 1, 2].map(i => 0.5 + i * step).filter(w => Math.abs(w - 0.5) < dev), xt = [0.02, 0.03, 0.05, 0.08, 0.12, 0.2].filter(v => Math.log(v) >= x0 && Math.log(v) <= x1);
  // Marks that would sit on each other step apart up or down; a dot keeps the true spot.
  const [cw, ch] = matchMedia("(max-width:640px)").matches ? [13, 10.5] : [10.5, 9], put = [];
  for (const r of rows) {
    const x = X(r.ev.share), y0 = Y(r.ev.wr);
    const free = y => y > 3 && y < 97 && !put.some(p => Math.abs(p.x - x) < cw && Math.abs(p.y - y) < ch);
    let y = y0;
    for (let k = 0; !free(y) && k < 40; k++) y = y0 + (k % 2 ? 1 : -1) * Math.ceil((k + 1) / 2) * 1.5;
    put.push({ r, x, y, y0 });
  }
  return `<div class="lv-map" role="group" aria-label="Decks by popularity and win rate"><div class="lv-map-p">
      ${yt.map(w => `<i class="gy ${w === 0.5 ? "mid" : ""}" style="bottom:${Y(w).toFixed(1)}%"><span>${pct(w)}</span></i>`).join("")}
      ${xt.map(v => `<i class="gx" style="left:${X(v).toFixed(1)}%"><span>${pct(v)}</span></i>`).join("")}
      ${put.filter(p => p.y !== p.y0).map(p => `<i class="to" style="left:${p.x.toFixed(1)}%;bottom:${Math.min(p.y, p.y0).toFixed(1)}%;height:${Math.abs(p.y - p.y0).toFixed(1)}%"></i><i class="pt" style="left:${p.x.toFixed(1)}%;bottom:${p.y0.toFixed(1)}%"></i>`).join("")}
      ${put.map(({ r, x, y }) => `<a href="${deckHref(r.k)}" style="left:${x.toFixed(1)}%;bottom:${y.toFixed(1)}%" aria-label="${esc(`${E.pairLabel(r.k)}: ${pct(r.ev.share, 1)} of the field, wins ${pct(r.ev.wr, 1)}`)}" data-tip="${esc(`${E.pairLabel(r.k)}\n${pct(r.ev.share, 1)} of the field\nWins ${pct(r.ev.wr, 1)} of ${fmtN(r.ev.n)} matches`)}">${inks(r.k, true)}</a>`).join("")}
    </div><p class="lv-map-x"><span>↑ Win rate</span><span>More played →</span></p></div>`;
}
// What the page is about: every circuit event of the set, one DLC with all its main events, or one event.
const stopEvs = (all, k) => { const s = C.STOPS.find(x => x.k === k); return s ? all.events.filter(e => e.tier !== "ccq" && C.stopOf(e) === s) : []; };
function metaPick(all, key) {
  const st = stopEvs(all, key), one = all.events.find(e => String(e.id) === key), events = st.length ? st : one ? [one] : all.events;
  return { d: { ...all, events }, events, key: st.length || one ? key : "", decks: events.reduce((a, e) => a + e.known, 0),
    label: st.length ? C.stopOf(st[0]).name : one ? evShort(one) : `All ${all.events.length} circuit events` };
}
/** The DLC or championship's key on the Meta tab, when its decks are known. */
const stopMeta = x => { const d = metaOf(), s = ready(d) && x.mains && C.stopOf(x.mains[0]); return s && stopEvs(d, s.k).length ? s.k : null; };
const decksIn = p => `${p.label}, ${fmtN(p.decks)} decks`;
function metaNowCard() {
  const all = metaOf(), set = setNow(), head = side => `<h2>${esc(set.name)} meta<span class="lv-hs">${side}<a href="${href({ v: "meta" })}">Full meta ›</a></span></h2>`;
  if (all === "loading") return `<section class="lv-card">${head("")}<div class="lv-load">Loading…</div></section>`;
  if (all.error) return `<section class="lv-card">${head("")}${seasonMeta()}</section>`;
  const last = [...all.events].reverse().find(e => e.tier !== "ccq" && C.stopOf(e)), k = last && C.stopOf(last).k, p = metaPick(all, STATE.hubEv ? k : "");
  const chip = (v, l) => `<button class="lv-b ${STATE.hubEv === v ? "on" : ""}" aria-pressed="${STATE.hubEv === v}" data-set="hubEv=${v}">${esc(l)}</button>`;
  return `<section class="lv-card">${head("")}
    <div class="lv-row lv-src">${k ? `<span class="lv-chips">${chip(0, `All ${all.events.length} circuit events`)}${chip(1, C.stopOf(last).name)}</span>` : ""}<span class="lv-sub">${fmtN(p.decks)} decks, ${esc(fmtRange(p.events[0].date, p.events[p.events.length - 1].date))}</span></div>
    ${metaChart(p.d)}<p class="lv-note">Paper events only, not duels.ink. Mirrors left out.${p.key ? ` <a href="${href({ v: "meta", ev: p.key })}">${esc(p.label)} breakdown ›</a>` : ""}</p></section>`;
}
function raceCard() {
  const n = NOW_SEASON(), d = standingsOf(n);
  if (!ready(d)) return "";
  const rows = ranked(d), top = rows.slice(0, 5), my = ME && !top.some(r => isMe(r.uid)) ? placeIn(n, ME.uid) : null, mine = my !== "loading" && my;
  const li = r => `<li class="${isMine(r.uid) ? "me" : ""}"><a class="lv-li" href="${href({ player: r.uid })}"><span class="lv-sub" style="width:26px;text-align:center">${r.rank}</span><span class="grow"><b>${esc(r.handle)}</b>${r.best ? `<span class="lv-sub">Best: ${ord(r.best.place)} of ${fmtN(r.best.players)}</span>` : ""}</span><b class="r">${Math.round(r.score)}</b></a></li>`;
  return `<section class="lv-card"><h2>${esc(C.seasonByN(n).label)} leaders<span class="lv-hs"><a href="${href({ v: "season" })}">Full standings ›</a></span></h2><ul class="lv-list">${top.map(li).join("")}${mine ? li(mine) : ""}</ul><p class="lv-note">Ranked by Season Elo.</p>
    ${ME ? "" : `<button class="lv-b" style="margin-top:10px" data-act="me">Pick my name</button>`}</section>`;
}
const goTile = (icon, big, label, p) => `<a class="lv-go" href="${href(p)}">${glyph(icon, "22px")}<span><b>${big}</b> ${label}</span></a>`;
// Home: what is on, what just happened, what is being played, and the ways into each.
function renderHub(app) {
  const evs = newestEvents(), n = NOW_SEASON(), s = standingsOf(n), stops = stopsOf(n), next = nextStop(stops), ql = load("/qualified", 60), decks = archsOf(), ahead = ccqsAhead();
  const viewed = store.get("recent", []), ccqs = Array.isArray(evs) ? C.recentCcqs(evs) : [];
  app.innerHTML = `${liveStrip(next)}
    <nav class="lv-gos" aria-label="Sections">
      ${goTile("medal", ready(ql) ? fmtN(ql.players.length) : "Qualified", ready(ql) ? "qualified players" : "players", { v: "qualified" })}
      ${goTile("chart", ready(s) ? fmtN(s.players) : "Player", ready(s) ? "players ranked" : "standings", { v: "season" })}
      ${goTile("calendar", next ? esc(next.name.replace(/^DLC /, "")) : "Season", next ? `next DLC, ${esc(inDays(next.from))}` : "timeline", { v: "events" })}</nav>
    <div class="lv-grid lv-even"><div>${evs === "loading" ? `<section class="lv-card"><div class="lv-load">Loading results…</div></section>` : evs.error ? `<section class="lv-card"><div class="lv-err">The latest results didn't load. They'll be back on the next try.</div></section>` : lastMajorCard(evs)}</div>${metaNowCard()}</div>
    ${decks.length ? `<section class="lv-card"><h2>Decklists<span class="lv-hs"><a href="${href({ v: "decks" })}">All ${decks.length} decks ›</a></span></h2><div class="lv-dks">${decks.slice(0, 6).map(deckTile).join("")}</div></section>` : ""}
    <div class="lv-grid lv-three">
      <section class="lv-card"><h2>CCQ winners<span class="lv-hs"><a href="${href({ v: "events" })}">All ›</a></span></h2>
        ${ccqs.length ? `<ul class="lv-list">${ccqs.slice(0, 6).map(ccqLi).join("")}</ul>` : `<div class="${evs === "loading" ? "lv-load" : "lv-empty"}">${evs === "loading" ? "Loading…" : "None yet this season."}</div>`}</section>
      ${raceCard()}
      <section class="lv-card"><h2>Coming up<span class="lv-hs"><a href="${href({ v: "events" })}">Timeline ›</a></span></h2>
        ${ahead.length || next ? `<ul class="lv-list">${[...ahead.slice(0, 6), ...(next ? [{ kind: "dlc", title: next.name, starts_on: next.from, location: next.where, country: next.cc }] : [])].sort((a, b) => (a.starts_on < b.starts_on ? -1 : 1)).slice(0, 6).map(aheadLi).join("")}</ul>` : `<div class="lv-empty">Nothing on the calendar yet.</div>`}</section></div>
    ${follows.length || viewed.length ? `<div class="lv-grid">${follows.length ? `<section class="lv-card"><h2>Players you follow</h2><ul class="lv-list">${follows.map(f => `<li><span class="grow"><b><a href="${href({ player: f.uid })}" style="text-decoration:none">${esc(f.name)}</a></b></span>
        <button class="lv-b" data-act="share" data-uid="${f.uid}" data-name="${esc(f.name)}">Share</button><button class="lv-b" data-follow="${f.uid}" aria-label="Stop following ${esc(f.name)}">✕</button></li>`).join("")}</ul></section>` : ""}
      ${viewed.length ? `<section class="lv-card"><h2>You opened</h2><ul class="lv-list">${viewed.slice(0, 5).map(e => `<li><a class="lv-li" href="${href({ e: e.id })}"><span class="grow"><b>${esc(e.name)}</b><span class="lv-sub">${esc(fmtDate(String(e.start || "").slice(0, 10)))}</span></span></a></li>`).join("")}</ul></section>` : ""}</div>` : ""}`;
}

// ---------- meta tab ----------
const M_SORT = { ev: r => (r.ev ? r.ev.share : -1), top8: r => (r.ev ? r.ev.top8Share : -1), evWr: r => (r.ev && r.ev.n ? r.ev.wr : -1), ld: r => (r.ld ? r.ld.share : -1), ldWr: r => (r.ld ? r.ld.wr : -1) };
const cutChips = d => (d.ladder ? `<span class="lv-chips">${Object.keys(d.ladder).map(k => `<button class="lv-b ${k === cutOf(d) ? "on" : ""}" aria-pressed="${k === cutOf(d)}" data-set="mCut=${k}">${esc(M.CUTS[k])}</button>`).join("")}</span>` : "");
function spark(h) {
  const max = Math.max(...h, 0.001), W = 84, H = 22;
  return `<svg class="lv-spark" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-hidden="true"><polyline points="${h.map((v, i) => `${(2 + i * (W - 4) / (h.length - 1)).toFixed(1)},${(H - 3 - v / max * (H - 6)).toFixed(1)}`).join(" ")}"/></svg>`;
}
// One grid for the Meta tab and an event's own Matchups: every heading is the pair's inks with
// its name under them, and the first column is the deck's win rate against the whole field.
const heat = wr => { const x = wr * 100; return x >= 50 ? `rgba(46,154,78,${Math.min(0.85, Math.max(0.14, (x - 45) / 22)).toFixed(2)})` : `rgba(211,38,59,${Math.min(0.85, Math.max(0.14, (55 - x) / 22)).toFixed(2)})`; };
function grid({ keys, vs, all, min, name = k => E.pairLabel(k), link = null }) {
  const cap = k => { const [p, a] = k.split("|"); return `${inks(p, true)}<span>${a ? esc(a) : p.split("-").map(i => esc(E.pairLabel(i))).join("<br>")}</span>`; };
  const h = (k, cls, scope) => `<th class="${cls}" scope="${scope}" title="${esc(name(k))}">${link ? `<a href="${link(k)}">${cap(k)}</a>` : `<div>${cap(k)}</div>`}</th>`;
  const num = n => (n > 9999 ? Math.round(n / 1000) + "k" : fmtN(n)), rec = x => `${pct(x.wr, 1)} over ${fmtN(x.n)} (${fmtN(x.w)}-${fmtN(x.l)}${x.d ? "-" + fmtN(x.d) : ""})`;
  const cell = (x, who, cls, m) => (!x || !x.n ? `<td class="thin ${cls}">·</td>` : `<td class="${x.n < m ? "thin" : ""} ${cls}" style="background:${heat(x.wr)}" data-mu="${esc(`${who}: ${rec(x)}.`)}">${Math.round(x.wr * 100)}<small>${num(x.n)}</small></td>`);
  return `<div class="lv-tw"><table class="lv-mx"><thead><tr><th></th><th class="ov" scope="col"><div><span>Overall</span></div></th>${keys.map(k => h(k, "", "col")).join("")}</tr></thead>
    <tbody>${keys.map(a => `<tr>${h(a, "r", "row")}${cell(all(a), `<b>${esc(name(a))}</b> against the field`, "ov", min)}${keys.map(b => (a === b ? `<td class="mir"></td>` : cell(vs(a, b), `<b>${esc(name(a))}</b> against <b>${esc(name(b))}</b>`, "", min))).join("")}</tr>`).join("")}</tbody></table></div>`;
}
// The best finisher on every ink pair at one main event, with the list where we hold it.
// Who finished where, off the event's own public roster: the season archive names a CCQ's winner only.
const rosterOf = e => load(`/event/${e.id}`, 60);
function bestOfsCard(e) {
  const r = circuitEvent(e.id), top = (ready(r) && r.top) || [], rows = rowsAt(e, 400), list = Array.isArray(rows) ? rows : [];
  const li = ([k, p]) => {
    const t = top.find(x => x.place === p.best && x.pair === k), c = t ? [] : list.filter(x => pairOf(x.inks) === k && placeFits({ place: p.best }, x)), x = t ? listOf(r, t.uid) : c.length === 1 ? c[0] : null, reg = !t && !x && ready(rows) && rosterOf(e), at = ready(reg) ? reg.regs.filter(g => g[7] === p.best) : [], who = at.length === 1 ? { uid: at[0][0], handle: at[0][1] } : null, l = t ? `${e.id}-${t.uid}` : x && x.deck;
    const name = t ? playerLink(t) : x ? nameBtn({ player_name: x.name, event_date: x.date, num_players: e.players, place: x.place, place_rank: x.rank }) : who ? playerLink(who) : `<span class="lv-muted">${rows === "loading" ? "…" : esc(E.pairLabel(k))}</span>`;
    return `<li class="${l ? "lv-st" : ""}">${l ? cover(listHref(l), `Best ${E.pairLabel(k)}`, l) : ""}<span class="pl">#${p.best}</span>${inks(k, true)}<span class="grow"><b>${name}</b><span class="lv-sub">${t || x || who ? `${esc(E.pairLabel(k))} · ` : ""}best of ${fmtN(p.n)}</span></span>${x && x.deck ? `<span class="lv-sub lv-lt">List</span>` : ""}</li>`;
  };
  const ps = Object.entries(e.pairs).filter(([, p]) => p.best).sort((a, b) => a[1].best - b[1].best), n = STATE.boAll ? 99 : 8;
  return `<section class="lv-card"><h2>Best Ofs<span class="lv-hs">${e.tier === "ccq" ? "" : `${esc(C.titleOf(e).title)}, `}${plural(e.players, "player")}</span></h2><ul class="lv-list lv-best">${ps.slice(0, n).map(li).join("")}</ul>${ps.length > n ? `<button class="lv-b" style="margin-top:10px" data-set="boAll=1">Show all ${ps.length} ink pairs</button>` : ""}</section>`;
}
// The event being played right now, when its ink pairs show: every pair's share of the field beside its share of the leaders.
const RUN_ROUNDS = new Map(); // finished rounds don't change
const pairsOn = () => { const big = e => (C.isBig(e) ? 1 : 0); return (nowEvents() || []).filter(e => e.pairs).sort((a, b) => big(b) - big(a) || b.players - a.players); };
const running = id => load("running:" + id, 1, async () => {
  const d = await getJSON(`/event/${id}`), rounds = {};
  await Promise.all(E.roundsToFetch(d.event).map(async rid => {
    const r = RUN_ROUNDS.get(rid) || await getJSON(`/round/${rid}`).catch(() => null);
    if (!r) return;
    rounds[rid] = r;
    if (r.total > 0 && r.reported === r.total) RUN_ROUNDS.set(rid, r);
  }));
  const m = E.buildModel({ event: d.event, regs: d.regs, rounds, decks: {} });
  return { ...M.runningRows(m), over: finished(d.event), round: m.current ? { label: roundLabel(m, m.current.g), of: m.current.type === "swiss" ? m.swissPlanned : 0, reported: m.current.reported, total: m.current.total } : null };
});
const metaTabOf = id => href({ e: id, t: "meta" });
function runningCard() {
  const on = pairsOn(), e = on.find(x => C.isBig(x) || x.players >= 32), d = e && running(e.id), rest = on.filter(x => x !== e || !ready(d) || !d.rows.length || d.over);
  const others = rest.length ? `<ul class="lv-list">${rest.slice(0, 6).map(x => liveLi(x, true)).join("")}</ul>` : "";
  if (!ready(d) || !d.rows.length || d.over) return others ? `<section class="lv-card"><h2><span class="lv-dot"></span> Being played now<span class="lv-hs">ink pairs, live</span></h2>${others}</section>` : "";
  const rows = d.rows.slice(0, 8), max = Math.max(...rows.map(r => Math.max(r.share, r.topShare))) * 1.05, r = d.round;
  return `<section class="lv-card lv-run"><h2><span class="lv-dot"></span> <a href="${metaTabOf(e.id)}">${esc(C.titleOf(e).full)}</a><span class="lv-hs">${r ? `${esc(r.label)}${r.of ? ` of ${r.of}` : ""}${r.total ? `, ${fmtN(r.reported)} of ${fmtN(r.total)} tables in` : ""}` : ""}</span></h2>
    ${dumbKey("Share of the field", `Share of the top ${d.top} right now`)}
    <div class="lv-rr">${rows.map(x => `<div><span class="nm">${inks(x.k)} ${esc(E.pairLabel(x.k))}</span>${dumb(x.share, x.topShare, max)}<span>${pct(x.share, 1)} → <b>${pct(x.topShare, 1)}</b></span><span class="lv-sub">${x.n ? `won ${pct(x.wr)}` : ""}</span></div>`).join("")}</div>
    <div class="lv-acts" style="margin-top:12px"><a class="lv-b on" href="${metaTabOf(e.id)}">All of its meta ›</a><a class="lv-b" href="${href({ e: e.id })}">Watch the event ›</a></div>${others}</section>`;
}
// Two shares on one line: hollow = the field, solid = those who did well. Green when it grew.
const dumb = (f, t, max) => { const X = v => (4 + v / max * 92).toFixed(1); return `<span class="lv-db" aria-hidden="true"><u class="${t >= f ? "up" : ""}" style="left:${X(Math.min(f, t))}%;width:${(Math.abs(t - f) / max * 92).toFixed(1)}%"></u><i class="f" style="left:${X(f)}%"></i><i style="left:${X(t)}%"></i></span>`; };
const dumbKey = (a, b) => `<p class="lv-key"><span><i class="f"></i>${a}</span><span><i></i>${b}</span></p>`;

// The named decks as tiles; the one picked opens under them with its matchups and swaps.
const ladderAt = (c, a) => (c ? c.decks.findIndex(x => x.k === a.k && x.arch === a.label) : -1);
const deckBtn = (a, on, c) => { const x = c && c.decks[ladderAt(c, a)];
  return `<button class="lv-dk ${on ? "on" : ""}" aria-pressed="${on}" data-set="mDeck=${esc(a.k + "|" + a.label)}">${deckFace(a)}<span class="kv"><span>Lists</span><b>${pct(a.share, 1)}</b></span><span class="kv"><span>Top 8s</span><b>${a.top8 || 0}</b></span><span class="kv"><span>duels.ink</span><b>${x ? pct(x.w / x.g, 1) : "–"}</b></span></button>`; };
function metaDecks(all, cut, c, full) {
  const d = avgOf(), rows = archsOf(), named = new Set(rows.map(a => a.k)), rest = M.metaRows(all).filter(r => r.ev && !named.has(r.k));
  if (!rows.length) return `<section class="lv-card" id="mDecks"><h2>Decks to beat</h2>${d === "loading" ? `<div class="lv-load">Loading the decks…</div>` : `<div class="lv-err">The deck lists didn't load just now. Every ink pair is still below.</div>`}</section>`;
  const on = rows.find(a => a.k + "|" + a.label === STATE.mDeck) || rows[0], vis = full ? rows : rows.slice(0, 8);
  return `<section class="lv-card" id="mDecks"><h2>Decks to beat<span class="lv-hs">by share of ${fmtN(d.decks)} tournament lists since ${esc(fmtDate(SITE.averagesFrom()))}</span></h2>
    <div class="lv-dks m">${(vis.includes(on) ? vis : [...vis, on]).map(a => deckBtn(a, a === on, c)).join("")}</div>
    ${rows.length > 8 && !full ? `<button class="lv-b" style="margin-top:10px" data-set="mAll=1">Show all ${rows.length} decks</button>` : ""}
    ${full && rest.length ? `<h3 class="lv-h3">Other ink pairs</h3><div class="lv-chips">${rest.map(r => `<a class="lv-b" href="${deckHref(r.k)}">${inks(r.k)} ${esc(E.pairLabel(r.k))}</a>`).join("")}</div>` : ""}
    ${deckPanel(all, cut, c, on)}</section>`;
}
function deckPanel(all, cut, c, a) {
  const i = ladderAt(c, a), x = i >= 0 ? c.decks[i] : null, pair = E.pairLabel(a.k);
  let mus = x && c.dm ? c.decks.map((o, j) => ({ k: o.k, name: o.arch || o.name || E.pairLabel(o.k), to: deckHref(o.k, o.arch), ...(j === i ? { n: 0 } : M.deckVs(c, i, j)) })).filter(r => r.n >= LD_THIN) : [], src;
  if (mus.length) src = `Games won on ${DUELS} (${esc(M.CUTS[cut])}) since ${esc(fmtDate(c.muFrom))}, ${fmtN(Math.min(...mus.map(r => r.n)))} to ${fmtN(Math.max(...mus.map(r => r.n)))} games each.`;
  else {
    mus = M.metaRows(all).filter(r => r.ev && r.k !== a.k).map(r => ({ k: r.k, name: E.pairLabel(r.k), to: deckHref(r.k), ...M.eventVs(all.events, a.k, r.k) })).filter(r => r.n >= MU_THIN);
    src = `Every ${esc(pair)} deck at ${plural(all.events.length, "circuit event")}, ${MU_THIN} matches or more.${c ? ` ${x ? `${DUELS} has too few ${esc(a.label)} games in ${esc(M.CUTS[cut])} to show.` : `No deck on ${DUELS} (${esc(M.CUTS[cut])}) matches ${esc(a.label)} this week.`}` : ""}`;
  }
  mus.sort((p, q) => q.wr - p.wr);
  const bar = r => { const p = (r.wr - 0.5) * 100; return `<div class="lv-mu" title="${esc(`${fmtN(r.w)} of ${fmtN(r.n)} won`)}"><a class="nm" href="${r.to}">${inks(r.k)} ${esc(r.name)}</a><span class="bar"><i class="${p >= 0 ? "up" : ""}" style="width:${Math.min(50, Math.abs(p) * 2.5).toFixed(1)}%"></i></span><b>${pct(r.wr)}</b></div>`; };
  const fp = x && x.fp && x.fp[0] >= LD_THIN ? x : null, swaps = x && ((all.ladder[cut.replace("lplus", "all")] || {}).decks || []).find(o => o.k === x.k && o.arch === x.arch);
  return `<div class="lv-dp" id="mPanel"><div><h3 class="lv-h3">${inks(a.k)} ${esc(pair)} ${esc(a.label)} ${mus.length ? "against the rest" : ""}</h3>${mus.length ? `${mus.map(bar).join("")}<p class="lv-note">${src}</p>` : ""}</div>
    <div>${fp ? `<h3 class="lv-h3">Going first</h3><div class="lv-kpis">${kpi("Won going first", pct(fp.fp[1] / fp.fp[0], 1))}${kpi("Won going second", pct(fp.sp[1] / fp.sp[0], 1))}</div>` : ""}
      ${swaps && swaps.swaps && swaps.swaps.length ? `<h3 class="lv-h3">Cards people swap</h3><table class="lv-t"><thead><tr><th>Card</th><th class="n">In lists</th><th class="n">Win % vs the deck</th></tr></thead><tbody>${swaps.swaps.map(([n, up, p]) => `<tr><td>${esc(n)}</td><td class="n">${pct(p)}</td><td class="n">${up > 0 ? "+" : ""}${up.toFixed(1)}</td></tr>`).join("")}</tbody></table><p class="lv-note">Points won with the card, next to the deck's own rate on ${DUELS}, every rank.</p>` : ""}
      <a class="lv-b on" style="margin-top:12px" href="${deckHref(a.k, a.label)}">Its list, Top 8s and players ›</a></div></div>`;
}
// One bar per event: what the field played, the biggest pair first.
function eventBars(all, key) {
  const evs = newestEvents(), at = id => Array.isArray(evs) && evs.find(x => x.id === id);
  const row = e => { const ps = Object.entries(e.pairs).sort((a, b) => b[1].n - a[1].n), on = String(e.id) === key, r = at(e.id), swiss = C.isSwissOnly(e), first = (ps.find(p => p[1].best === 1) || [])[0];
    const won = r ? (winnerOf(r) || {}).pair : e.tier === "worlds" ? first : null; // Worlds isn't in the season's list; it ends in a final
    return `<li><a class="lv-ev ${on ? "on" : ""}" ${on ? 'aria-current="true"' : ""} href="${href({ v: "meta", ev: on ? null : e.id })}"><span class="nm"><b>${esc(evShort(e))}</b><span class="lv-sub">${esc(fmtDate(e.date))}, ${plural(e.players, "player")}</span></span>
      <span class="lv-seg" role="img" aria-label="${esc(ps.slice(0, 5).map(([k, p]) => `${E.pairLabel(k)} ${pct(p.n / e.known)}`).join(", "))}">${ps.map(([k, p]) => { const s = p.n / e.known, [x, y] = k.split("-"); return `<span title="${esc(`${E.pairLabel(k)} ${pct(s, 1)}`)}" style="flex:${p.n} 1 0;background:linear-gradient(100deg,${INK_COLOR[x]} 50%,${INK_COLOR[y]} 50%)">${s >= 0.07 ? `<b>${Math.round(s * 100)}</b>` : ""}</span>`; }).join("")}</span>
      <span class="lv-sub r">${won ? `${inks(won)} won it` : swiss && first ? `${inks(first)} led the Swiss` : ""}</span></a></li>`; };
  return `<section class="lv-card"><h2>Event by event<span class="lv-hs">% of the field on each ink pair</span></h2><ul class="lv-list lv-evs">${[...all.events].reverse().map(row).join("")}</ul><p class="lv-note">Tap one to count only that event${key ? ", or again to count them all" : ""}.</p></section>`;
}
function renderMeta(app, q) {
  const all = metaOf(), set = setNow(), full = q.get("v") === "decks" || !!STATE.mAll;
  if (all === "loading") { app.innerHTML = `<section class="lv-card"><div class="lv-load">Loading the meta…</div></section>`; return; }
  if (all.error) { app.innerHTML = `${runningCard()}<section class="lv-card"><h2>What's winning now</h2>${seasonMeta()}</section>${metaDecks({ events: [], ladder: null }, null, null, full)}`; return; }
  const pick = metaPick(all, q.get("ev") || ""), { d, events } = pick, cut = cutOf(d), c = cut && d.ladder[cut];
  const by = M_SORT[STATE.mSort] || M_SORT.ev, base = M.metaRows(d, cut), rows = [...base].sort((a, b) => by(b) - by(a)), of = new Map(base.map(r => [r.k, r]));
  const th = (k, label, cls = "") => `<th class="n ${cls} ${STATE.mSort === k ? "on" : ""}" ${STATE.mSort === k ? 'aria-sort="descending"' : ""}><button data-set="mSort=${k}">${label}${STATE.mSort === k ? `<span class="lv-hide-s"> ▼</span>` : ""}</button></th>`;
  const scope = esc(decksIn(pick)), max = Math.max(...base.filter(r => r.ev).map(r => Math.max(r.ev.share, r.ev.top8Share))) * 1.04;
  const stops = [...new Set(all.events.filter(e => e.tier !== "ccq").map(C.stopOf))].filter(Boolean).reverse(), opt = (v, l) => `<option value="${v}" ${v === pick.key ? "selected" : ""}>${esc(l)}</option>`;
  const multi = stops.filter(s => stopEvs(all, s.k).length > 1), winner = pick.key && events.map(e => circuitEvent(e.id)).filter(ready).map(e => ({ e, w: winnerOf(e) })).filter(x => x.w);
  const most = base.filter(r => r.ev)[0], hot = base.filter(r => r.ev && r.ev.n >= EV_THIN).sort((a, b) => b.ev.wr - a.ev.wr)[0];

  // The grid: named decks on duels.ink, or ink pairs from either source. An event picked shows its own.
  const srcs = [...(c && c.dm ? [["dk", "Decks, duels.ink"]] : []), ["ev", "Ink pairs, events"], ...(c ? [["ld", "Ink pairs, duels.ink"]] : [])];
  const src = (srcs.find(s => s[0] === STATE.mSrc) || srcs[pick.key ? srcs.findIndex(s => s[0] === "ev") : 0])[0], top = c ? c.decks.slice(0, 12) : [], min = src === "ev" ? MU_THIN : LD_THIN;
  const dks = new Map(top.map((x, i) => [M.deckKey(x), i])), rateOf = x => M.ladderRows({ pairs: [{ ...x, hist: [] }] }).get(x.k);
  const g = src === "dk" ? { keys: [...dks.keys()], vs: (a, b) => M.deckVs(c, dks.get(a), dks.get(b)), all: k => rateOf(top[dks.get(k)]), link: k => { const x = top[dks.get(k)]; return deckHref(x.k, x.arch); }, name: k => k.split("|")[1] ? `${E.pairLabel(k.split("|")[0])} ${k.split("|")[1]}` : E.pairLabel(k.split("|")[0]) }
    : { keys: base.filter(r => r[src] && r[src].n).map(r => r.k), vs: src === "ld" ? (a, b) => M.ladderVs(c, a, b) : (a, b) => M.eventVs(events, a, b), all: k => (of.get(k) || {})[src], link: deckHref };

  const pairsCard = `<section class="lv-card"><h2>Who brings it, who makes Top 8<span class="lv-hs">${scope}</span></h2>${dumbKey("Share of the field", "Share of Top 8s")}
      <div class="lv-tw"><table class="lv-t lv-meta"><thead><tr><th>Ink pair</th><th class="db"><span class="lv-hide-s">Field to Top 8s</span></th>${th("ev", "Field")}${th("top8", "Top 8s")}${th("evWr", "Won")}<th class="n lv-hide-s">Matches</th>${c ? `${th("ld", "duels.ink share", "sep lv-hide-s")}${th("ldWr", "Won there", "lv-hide-s")}<th class="n lv-hide-s">${c.weeks.length} weeks</th>` : ""}</tr></thead>
      <tbody>${rows.map(r => `<tr class="hov"><td><a class="lv-pair" href="${deckHref(r.k)}" aria-label="${esc(E.pairLabel(r.k))}">${inks(r.k)} <span class="lv-hide-s">${esc(E.pairLabel(r.k))}</span></a></td><td class="db">${r.ev ? dumb(r.ev.share, r.ev.top8Share, max) : ""}</td><td class="n">${r.ev ? pct(r.ev.share, 1) : "–"}</td><td class="n">${r.ev && r.ev.top8 ? pct(r.ev.top8Share, 1) : "–"}</td><td class="n">${wrText(r.ev, EV_THIN)}</td><td class="n lv-hide-s lv-muted">${r.ev ? fmtN(r.ev.n) : "–"}</td>
        ${c ? `<td class="n sep lv-hide-s">${r.ld ? pct(r.ld.share, 1) : "–"}</td><td class="n lv-hide-s">${wrText(r.ld, LD_THIN)}</td><td class="n lv-hide-s">${r.ld ? spark(r.ld.hist) : ""}</td>` : ""}</tr>`).join("")}</tbody></table></div>
      <p class="lv-note">Events: decided matches from the Play Hub, mirrors left out, a draw counts half.${c ? ` ${DUELS}: ${esc(M.CUTS[cut])}, ${esc(fmtRange(c.week.from, c.week.to))}, mirrors counted.` : ""} Green or red means the result is unlikely to be luck.</p></section>`;
  const gridCard = `<section class="lv-card"><h2>Matchups<span class="lv-sp"></span>${srcs.length > 1 ? `<span class="lv-chips">${srcs.map(([k, l]) => `<button class="lv-b ${src === k ? "on" : ""}" aria-pressed="${src === k}" data-set="mSrc=${k}">${esc(l)}</button>`).join("")}</span>` : ""}</h2>
      ${grid({ min, ...g })}
      <p class="lv-note" id="muNote">${src === "ev" ? `From ${scope}.` : `From ${DUELS} (${esc(M.CUTS[cut])}) since ${esc(fmtDate(c.muFrom))}: the events counted above don't change it.`} Each number is the row's win %, with the ${src === "ev" || (src === "ld" && c.unit === "match") ? "matches" : "games"} behind it underneath. Overall ${src === "ev" ? "leaves mirrors out" : "is the last week and includes mirrors"}. Faded: under ${min}. Tap a cell for the record.</p></section>`;
  const decksPart = metaDecks(all, cut, c, full), slid = [...app.querySelectorAll(".lv-tw")].map(x => x.scrollLeft); // a redraw keeps a table where it was scrolled to
  app.innerHTML = `${runningCard()}<header class="lv-head"><h1>${pick.key ? `${esc(pick.label)} breakdown` : `${esc(set.name)} meta`}</h1><p class="lv-lede">${pick.key ? `${esc(set.name)} Core, ${esc(fmtRange(events[0].date, events[events.length - 1].date))}: ${fmtN(pick.decks)} decks known of ${fmtN(events.reduce((a, e) => a + e.field, 0))} that played${events.length > 1 ? `, across ${events.map(e => C.titleOf(e).title).join(" and ")}` : ""}.`
      : `${evSpan(all)}: ${fmtN(pick.decks)} decks.${c ? ` ${ldNote(c)}.` : ""}`}</p>
      <div class="lv-ctl"><label>Events counted <select class="lv-select" id="mEv">${opt("", `All ${all.events.length} circuit events`)}${multi.length ? `<optgroup label="A whole DLC">${multi.map(s => opt(s.k, `${s.name}, both main events`)).join("")}</optgroup>` : ""}<optgroup label="One event">${[...all.events].reverse().map(e => opt(String(e.id), `${evShort(e)} (${fmtN(e.players)})`)).join("")}</optgroup></select></label>${c ? `<div><span class="lv-sub">duels.ink queue</span>${cutChips(all)}</div>` : ""}</div>
      ${pick.key ? `<div class="lv-kpis" style="margin-top:14px">${winner && winner.length ? kpi("Winner", `${inks(winner[0].w.pair)} ${playerLink(winner[0].w)}`, esc(E.pairLabel(winner[0].w.pair))) : ""}${most ? kpi("Most played", `${inks(most.k)} ${pct(most.ev.share, 1)}`, esc(E.pairLabel(most.k))) : ""}${hot ? kpi("Best win rate", `${inks(hot.k)} ${pct(hot.ev.wr, 1)}`, `${esc(E.pairLabel(hot.k))}, ${fmtN(hot.ev.n)} matches`) : ""}</div>
      <div class="lv-acts" style="margin-top:12px">${events.map(e => `<a class="lv-b" href="${href({ e: e.id })}">${e.tier === "ccq" ? "Full" : esc(C.titleOf(e).title)} results ›</a>`).join("")}<a class="lv-b" href="${href({ v: "meta" })}">All events ›</a></div>` : ""}</header>
    ${pick.key ? `<div class="${events.length > 1 ? "lv-grid" : ""}">${events.map(bestOfsCard).join("")}</div>${pairsCard}${gridCard}${eventBars(all, pick.key)}${decksPart}` : `${decksPart}${pairsCard}${gridCard}${eventBars(all, "")}`}
    <p class="lv-note"><a href="/decks?s=tournaments">Every tournament and its lists ›</a> &nbsp; <a href="/analytics">Analytics ›</a></p>`;
  app.querySelectorAll(".lv-tw").forEach((x, i) => { if (slid[i]) x.scrollLeft = slid[i]; });
  $("#mEv").addEventListener("change", ev => go({ ...cur(), ev: ev.target.value || null, l: null }, { keepScroll: true }));
}

// ---------- one deck, across everything ----------
// Its Top 8 finishes on the Tournaments tab, and deeper runs at the big events (`deep`), where a
// pair's best finisher can sit well below 8th. The list is there when the row has a deck.
const FIN_COLS = "tournament_id,tournament_name,event_date,tournament_format,num_players,place,place_rank,player_name,deck_id,deck_share_token,deck_inks";
const finishesOf = k => (!SB ? [] : metaOf() === "loading" ? "loading" : load("finishes:" + k, 60, async () => {
  const set = setNow(), on = () => SB.from("tournament_results_v").select(FIN_COLS).eq("tournament_format", "core").gte("event_date", set.since).lt("event_date", set.until || "2100-01-01").contains("deck_inks", E.pairLabel(k).split("/"));
  const [top, deep] = await Promise.all([on().lte("place_rank", 8).order("event_date", { ascending: false }).order("place_rank").limit(120), on().gt("place_rank", 8).gte("num_players", 250).order("place_rank").limit(60)]);
  if (top.error || deep.error) throw top.error || deep.error;
  return [...(top.data || []), ...(deep.data || []).map(r => ({ ...r, deep: true }))].filter(r => r.deck_inks.length === 2);
}));
// A Tournaments row and a Play Hub event are one event when the size agrees and the row is dated
// between the event's first day and its finals.
const sameEvent = (e, r) => { const gap = (Date.parse(r.event_date) - Date.parse(e.date)) / 864e5; return gap >= -1 && gap <= 2 && r.num_players > 0 && Math.abs(r.num_players - e.players) <= 0.02 * e.players; };
const rowPlace = r => ({ rank: r.place_rank, place: r.place });
/** Who a row is on the Play Hub, from the circuit Top 8s on hand: {uid, place, e} or null. */
function seenAs(r) {
  const evs = newestEvents(), key = handleKey(r.player_name);
  if (!key || !Array.isArray(evs)) return null;
  for (const e of evs) if (sameEvent(e, r)) for (const t of e.top || []) if (placeFits(t, rowPlace(r)) && handleKey(t.handle) === key) return { uid: t.uid, place: t.place, e };
  return null;
}
// The same, for everyone else: a name alone never settles it ("David" is many people), the
// player's own page has to show that finish too.
async function whoIs(r) {
  const key = handleKey(r.player_name), q = String(r.player_name || "").replace(/\[[^\]]*\]|\([^)]*\)/g, " ").trim().toLowerCase().slice(0, 40);
  if (key.length < 2 || q.length < 2) return {};
  const same = (await getJSON(`/find?q=${encodeURIComponent(q)}`)).players.filter(p => [p.handle, p.aka].some(h => handleKey(h) === key)).slice(0, 4);
  const got = await Promise.all(same.map(p => getJSON(`/player/${p.uid}`).catch(() => null)));
  const hits = got.flatMap(p => (p ? p.events.filter(e => sameEvent(e, r) && placeFits(e, rowPlace(r))).map(e => ({ uid: p.player.uid, eid: e.id, rec: C.played(e) ? recW(e) : "" })) : []));
  return hits.length === 1 ? hits[0] : {};
}
const nameBtn = r => { const s = seenAs(r); return s ? playerLink({ uid: s.uid, handle: r.player_name })
  : `<button class="lv-pn" data-act="who" data-r="${esc(JSON.stringify({ player_name: r.player_name, event_date: r.event_date, num_players: r.num_players, place: r.place, place_rank: r.place_rank }))}">${esc(r.player_name || "Unknown")}</button>`; };
async function goWho(el) {
  const r = JSON.parse(el.dataset.r);
  el.disabled = true;
  let w = {}; try { w = await whoIs(r); } catch {}
  el.disabled = false;
  if (!onPage()) return;
  if (w.uid) return go({ player: w.uid });
  if (Q().get("l")) go({ ...cur(), l: null }, { replace: true, keepScroll: true });
  $("#lvQ").value = r.player_name; focusSearch(); onSearchInput(); // no certain match: everyone by that name
}
// The best finisher on this pair at each DLC and championship, among the rows we hold a list for.
function bestOfs(k, rows) {
  const d = metaOf(), out = new Set();
  if (ready(d)) for (const e of d.events) {
    const best = e.tier !== "ccq" && e.pairs[k] && e.pairs[k].best;
    if (!best) continue;
    let c = rows.filter(r => sameEvent(e, r) && placeFits({ place: best }, rowPlace(r)));
    if (c.length > 1) c = c.filter(r => { const s = seenAs(r); return s && s.place === best; }); // two in one "Top 4"
    if (c.length === 1) out.add(c[0].deck_id);
  }
  return out;
}
const listRows = k => { const f = finishesOf(k); if (!Array.isArray(f)) return f; const best = bestOfs(k, f); return f.filter(r => !r.deep || best.has(r.deck_id)).map(r => (best.has(r.deck_id) ? { ...r, best: true } : r)); };
// deck id -> the named version it is, for the lists behind those finishes.
const versionsOf = k => { const f = listRows(k);
  if (!Array.isArray(f) || !f.length || !SITE || !SITE.ready()) return null;
  return load("versions:" + k, 60, async () => {
    const l = await SITE.lists(f.filter(r => r.deck_id).map(r => "pk:" + r.deck_id));
    return Object.fromEntries(f.filter(r => l["pk:" + r.deck_id]).map(r => [r.deck_id, E.classifyDeck(l["pk:" + r.deck_id], r.event_date, "core").archetype || ""]));
  }); };
const D_SORT = { best: ["Best finish", r => C.finishScore({ place: r.place_rank, players: r.num_players || 0 }) || 0], who: ["Top players", r => -r.rk], new: ["Newest", r => Date.parse(r.event_date)] };
function finishesCard(k, a) {
  const all = listRows(k), ver = versionsOf(k), only = a && ready(ver) && !STATE.dkAll, n = STATE.dkFin;
  const board = standingsOf(NOW_SEASON()), rank = new Map(ready(board) ? ranked(board).map(r => [r.uid, r.rank]) : []), by = D_SORT[STATE.dkSort] || D_SORT.best;
  const qq = STATE.dkQ.trim().toLowerCase(), said = r => [r.player_name, r.tournament_name, r.at ? evShort(r.at) : paperName(r.tournament_name), ready(ver) ? ver[r.deck_id] : ""].join("|").toLowerCase().includes(qq);
  const f = Array.isArray(all) ? (only ? all.filter(r => ver[r.deck_id] === a) : all).map(r => { const s = seenAs(r); return { ...r, at: s && s.e, rk: (s && rank.get(s.uid)) || 1e6 }; }).sort((x, y) => by[1](y) - by[1](x) || D_SORT.best[1](y) - D_SORT.best[1](x)).filter(r => !qq || said(r)) : all;
  const pk = picks("deck:" + k);
  const row = r => { const v = ready(ver) && !only ? ver[r.deck_id] : "";
    return `<li class="lv-st">${r.deck_id ? cover(listHref(r.deck_id), `${r.player_name}'s list`, r.deck_id) : ""}<span class="lv-fp"><b>${esc(String(r.place || ord(r.place_rank)).replace(/^Top /, "T"))}</b><span class="lv-sub">${r.num_players ? `of ${fmtN(r.num_players)}` : ""}</span></span><span class="grow"><b>${nameBtn(r)}${r.best ? ` <span class="lv-pill gold" title="The best finish on ${esc(E.pairLabel(k))} there">Best Of</span>` : ""}${v ? ` <span class="lv-pill">${esc(v)}</span>` : ""}</b><span class="lv-sub"><a class="lv-pn" href="${r.at ? href({ e: r.at.id }) : `/decks?tourney=${encodeURIComponent(r.tournament_id)}`}">${esc(r.at ? evShort(r.at) : paperName(r.tournament_name))}</a> · ${esc(fmtDate(r.event_date))}${r.rk < 1e6 ? ` · ${ord(r.rk)} in the standings` : ""}</span></span>${r.deck_id ? pickBtn(pk, r.deck_id, r.player_name) : ""}</li>`; };
  const chip = (on, set, l) => `<button class="lv-b ${on ? "on" : ""}" aria-pressed="${!!on}" data-set="${set}">${l}</button>`;
  return `<section class="lv-card"><h2>Best lists<span class="lv-sp"></span><span class="lv-chips">${Object.entries(D_SORT).map(([s, [l]]) => chip(by === D_SORT[s], "dkSort=" + s, l)).join("")}</span></h2>
    ${a && ready(ver) ? `<div class="lv-chips" style="margin:-2px 0 6px">${chip(only, "dkAll=0", esc(a))}${chip(!only, "dkAll=1", `All ${esc(E.pairLabel(k))}`)}</div>` : ""}
    ${Array.isArray(all) && all.length > 1 ? `<div class="lv-row lv-find"><input class="lv-input" id="dkQ" type="search" placeholder="Find a player or event" aria-label="Find a list by player or event" value="${esc(STATE.dkQ)}">${compareBtn(pk, Array.isArray(f) ? f.map(r => r.deck_id) : [], ids => href({ v: "compare", cmp: ids.join(",") }))}</div>` : ""}${f === "loading" ? `<div class="lv-load">Loading the lists…</div>` : !Array.isArray(f) ? `<div class="lv-err">The lists didn't load just now.</div>` : !f.length && qq ? `<div class="lv-empty">No list here matches “${esc(STATE.dkQ.trim())}”.</div>` : !f.length ? `<div class="lv-empty">No Top 8 with ${only ? "this version" : "this pair"} since ${esc(fmtDate(setNow().since))}.</div>`
    : `<ul class="lv-list">${f.slice(0, n).map(row).join("")}</ul>${f.length > n ? `<button class="lv-b" style="margin-top:10px" data-set="dkFin=200">Show all ${f.length}</button>` : ""}`}</section>`;
}
// Who does well on it: Top 8s at this season's circuit events.
function pilotsCard(k) {
  const evs = newestEvents();
  if (!Array.isArray(evs)) return "";
  const P = new Map();
  for (const e of evs) for (const t of e.top || []) if (t.pair === k && t.place <= 8) { const p = P.get(t.uid) || P.set(t.uid, { ...t, n: 0, best: null }).get(t.uid); p.n++; if (!p.best || e.players / t.place > p.best.players / p.best.place) p.best = { ...e, place: t.place }; }
  const rows = [...P.values()].sort((a, b) => b.best.players / b.best.place - a.best.players / a.best.place).slice(0, 10);
  return rows.length ? `<section class="lv-card"><h2>Players on it<span class="lv-hs">circuit Top 8s</span></h2><ul class="lv-list">${rows.map(p => { const l = `${p.best.id}-${p.uid}`; return `<li class="lv-st ${isMine(p.uid) ? "me" : ""}">${cover(listHref(l), `${p.handle} at ${evShort(p.best)}`, l)}<span class="grow"><b>${playerLink(p)}</b><span class="lv-sub">${esc(evShort(p.best))}</span></span><span class="r">${placeOfField(p.best)}${p.n > 1 ? `<div class="lv-sub">${plural(p.n, "Top 8")}</div>` : ""}</span></li>`; }).join("")}</ul></section>` : "";
}

// ---------- one finish and its list, in a window over the page (?l=) ----------
// The rows we hold for a circuit event (its Top 16, or deeper), and the one that is this player's.
const listsAt = e => rowsAt(e, 16);
const rowsAt = (e, max) => (SB ? load(`at:${max}:${e.id}`, 60, async () => {
  const { data, error } = await SB.from("tournament_results_v").select(FIN_COLS).gte("event_date", addDays(e.date, -1)).lte("event_date", addDays(e.date, 2)).lte("place_rank", max).gte("num_players", Math.floor(e.players * 0.98)).lte("num_players", Math.ceil(e.players * 1.02)).order("place_rank").limit(1000);
  if (error) throw error;
  const T = new Map();
  for (const r of data || []) { const t = T.get(r.tournament_id) || T.set(r.tournament_id, { name: r.tournament_name, date: r.event_date, players: r.num_players, rows: [] }).get(r.tournament_id); t.rows.push({ date: r.event_date, name: r.player_name, place: r.place, rank: r.place_rank, deck: r.deck_id, token: r.deck_share_token, inks: r.deck_inks || [], format: r.tournament_format }); }
  const t = pickTournament([...T.values()], { name: `${e.name} ${C.placeOf(e).city}`, start: e.date, players: e.players });
  return t ? t.rows : [];
}) : []);
const addDays = (d, n) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);
const listOf = (e, uid) => { const rows = listsAt(e); return Array.isArray(rows) ? matchPlayers((e.top || []).map(t => ({ uid: t.uid, name: t.handle, place: t.place })), rows).get(uid) || null : null; };
const cardsOf = id => load("cards:" + id, 1440, async () => { await catalog(); return (await SITE.lists(["pk:" + id]))["pk:" + id] || { cards: [] }; });
const versionOf = (id, date) => { const d = SITE ? cardsOf(id) : null; return ready(d) && d.cards.length ? E.classifyDeck(d, date, "core").archetype || "" : ""; };
const pairOf = l => (l && l.length === 2 ? M.normPair(l.join("-")) : null);
function circuitEvent(id) {
  for (const { n } of C.SEASONS) { const s = standingsOf(n); if (s === "loading") return s; const e = ready(s) && s.events.find(x => x.id === id); if (e) return e; }
  return null;
}
/** ?l= -> {name, uid, eid, event, date, place, players, pair, rec, id, token, format}, "loading" or null. */
function finishAt(l) {
  const m = /^(\d{4,9})-(\d{1,9})$/.exec(l);
  if (m) {
    const uid = Number(m[2]), p = profileOf(uid), mine = ready(p) ? p.events.find(x => x.id === Number(m[1])) : null, e = circuitEvent(Number(m[1])) || (p === "loading" ? p : mine);
    if (!e || e === "loading") return e;
    const t = (e.top || []).find(x => x.uid === uid), r = listOf(e, uid);
    if (!t && !mine) return p === "loading" ? p : null;
    const hub = !r && mine && mine.pair && listsAt(e) !== "loading" ? deckAt(mine, uid) : null; // nobody's Top 16: the Play Hub's own copy
    return { uid, eid: e.id, name: t ? t.handle : p.player.handle, event: C.stopOf(e) ? C.titleOf(e).full : `${C.ccqName(e)} CCQ`, date: e.date, place: ord((t || mine).place), players: e.players, pair: (t && t.pair) || (mine && mine.pair) || pairOf(r && r.inks),
      rec: mine && C.played(mine) ? recW(mine) : "", hub, id: r && r.deck, token: r && r.token, format: r ? r.format : "core", wait: listsAt(e) === "loading" };
  }
  if (!SB || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(l)) return null;
  const got = load("row:" + l, 1440, async () => { const { data, error } = await SB.from("tournament_results_v").select(FIN_COLS).eq("deck_id", l).limit(1); if (error) throw error; return data || []; });
  if (got === "loading") return got;
  const r = Array.isArray(got) && got[0];
  if (!r) return null;
  const s = seenAs(r), w = s ? { uid: s.uid, eid: s.e.id } : load("who:" + l, 1440, () => whoIs(r));
  return { ...(ready(w) ? w : {}), name: r.player_name, event: r.tournament_name, date: r.event_date, place: r.place || ord(r.place_rank), players: r.num_players, pair: pairOf(r.deck_inks), id: l, token: r.deck_share_token, format: r.tournament_format, row: r, tid: r.tournament_id };
}
let LIST = null; // the finish on screen, for its buttons
const LIST_SAVED = new Map();
const listTitle = f => [f.name, f.event, f.place].filter(Boolean).join(" - ");
const listPoster = () => ({ id: LIST.id ? "pk:" + LIST.id : LIST.hub.id, page: LIST.id ? { id: LIST.id, token: LIST.token } : null, cards: SITE.find(LIST.deck.cards).map((h, i) => h && { card_id: h.id, quantity: LIST.deck.cards[i][2] }).filter(Boolean),
  ctx: { tournament_name: LIST.event, place: LIST.place, num_players: LIST.players || null, player_name: LIST.name, tournament_format: LIST.format, event_date: LIST.date } });
function showList(l) {
  const f = LIST = finishAt(l), wrap = (t, sub, acts, body) => popFrame(t, `${popHead(t, sub, acts, stepper(l))}${body}`);
  if (f === "loading") return wrap("Decklist", "", "", `<div class="lv-load">Loading…</div>`);
  if (!f) return wrap("Decklist", "", "", `<div class="lv-empty">This list isn't public, or the link is incomplete.</div>`);
  const d = f.hub ? (ready(f.hub) ? f.hub.deck : f.hub) : f.id && SITE ? cardsOf(f.id) : null, has = ready(d) && d.cards.length, hits = has && SITE.find(d.cards), saved = LIST_SAVED.get(f.id || l);
  f.deck = has ? d : null; f.l = l;
  const v = has ? E.classifyDeck(d, f.date, f.format).archetype : "";
  wrap(f.name, `${inks(f.pair)} ${esc([E.pairLabel(f.pair), v].filter(Boolean).join(" "))}<div><b class="lv-star">${esc(f.place)}</b>${f.players ? ` of ${fmtN(f.players)}` : ""} · ${esc(f.event)} · ${esc(fmtDate(f.date))}${f.rec ? ` · ${f.rec}` : ""}</div>`,
    `<div class="lv-acts" style="margin-top:8px">${f.uid ? `<a class="lv-b on" href="${href({ player: f.uid })}">Player page ›</a>` : ""}${f.eid ? `<a class="lv-b" href="${href({ e: f.eid })}">Event ›</a>` : f.tid ? `<a class="lv-b" href="/decks?tourney=${encodeURIComponent(f.tid)}">Event ›</a>` : ""}${f.pair && Q().get("v") !== "deck" ? `<a class="lv-b" href="${deckHref(f.pair, v)}">This deck ›</a>` : ""}</div>`,
    has ? `<div class="lv-acts" style="margin-bottom:12px">${saved ? `<a class="lv-b on" href="/decks?deck=${esc(saved)}">Open in My Decks ›</a>` : `<button class="lv-b" data-act="lsave" title="Save to my decks">Save</button>`}<button class="lv-b" data-act="lcopy">Copy list</button>${hits ? `<button class="lv-b" data-act="limage">Image</button>${missBtn()}` : ""}${f.id ? `<a class="lv-b" href="${esc(pkDeckUrl({ deck: f.id, token: f.token }))}">Deck page ›</a>` : ""}</div>
      ${hits ? `<div class="lv-poster" data-list="1"></div>` : `<div class="lv-load">Loading the cards…</div>`}`
      : d === "loading" || f.wait ? `<div class="lv-load">Loading the list…</div>` : d && d.error ? `<div class="lv-err">The list didn't load just now.</div>`
      : `<div class="lv-empty">No public list for this one.</div>`);
}
// ---------- lists side by side ----------
// Tick lists, or take the best ones on screen; either way the address names them, so it can be sent.
const CMP_MAX = 40, CMP_TOP = 16;
const PICK = { at: "", set: new Set() };
const picks = at => { if (PICK.at !== at) { PICK.at = at; PICK.set.clear(); } return PICK.set; };
const pickBtn = (set, id, name) => { const on = set.has(String(id)); return `<button class="lv-pk ${on ? "on" : ""}" data-act="pick" data-id="${esc(id)}" aria-pressed="${on}" aria-label="Pick ${esc(name || "this list")} to compare" title="Pick to compare">${on ? glyph("check", "14px") : ""}</button>`; };
/** ids: every list on show, best first. */
function compareBtn(set, ids, url) {
  const all = ids.filter(Boolean), top = all.slice(0, CMP_TOP), n = set.size;
  if (n) return `${n > 1 ? `<a class="lv-b on" href="${esc(url([...set].slice(0, CMP_MAX)))}">Compare ${n} picked</a>` : `<span class="lv-sub">Pick another</span>`}<button class="lv-b" data-act="unpick">Clear</button>`;
  return top.length > 1 ? `<a class="lv-b on" href="${esc(url(top))}">Compare ${all.length > CMP_TOP ? `top ${CMP_TOP}` : top.length === 2 ? "both" : `all ${top.length}`}</a>` : "";
}
let CMP_NOW = null; // the table on screen, for its Copy button
/** items: {id, name, finish, event, cards, open} in column order. `without(id)` is the page minus one list. */
function sideBySide(items, without, what = "") {
  const cmp = compareDecks(items), diff = !!STATE.cmpDiff, groups = compareGroups(cmp, { diff });
  CMP_NOW = { cmp, heads: items.map(x => ({ name: x.name, finish: x.finish, event: x.ev })) };
  const shown = groups.flatMap(g => g.cards), hits = SITE && SITE.find(shown.map(c => [c.name, c.version])), hit = new Map(shown.map((c, i) => [c.key, hits && hits[i]]));
  const row = c => { const h = hit.get(c.key); return `<tr><th scope="row"${h ? ` class="tap" data-card="${esc(h.id)}"` : ""}><span class="lv-cc">${h && h.img ? `<img class="lv-th" src="${esc(h.img)}" alt="" loading="lazy">` : ""}<span>${esc(c.name)}${c.version ? `<small>${esc(c.version)}</small>` : ""}</span></span></th>
      <td class="in">${c.decks}</td><td class="rg">${c.low === c.max ? c.max : `${c.low}–${c.max}`}</td>${c.qty.map(q => `<td class="${q ? "" : "no"}${q !== c.usual ? " odd" : ""}">${q || "·"}</td>`).join("")}</tr>`; };
  const twins = cmp.twins.map(l => l.map(i => items[i].name).join(" and "));
  return `<section class="lv-card"><h2>${what ? `${esc(what)}: ` : ""}${items.length} lists side by side</h2>
    <div class="lv-kpis" style="margin-bottom:12px">${kpi("In every list", plural(cmp.core.cards, "card"), `${cmp.core.copies} of ${Math.min(...cmp.sizes)} copies shared`)}${kpi("Different cards", fmtN(cmp.cards.length), "across all of them")}${twins.length ? kpi("Same list", esc(twins[0]), twins.length > 1 ? `and ${plural(twins.length - 1, "more group")}` : "card for card") : ""}</div>
    <div class="lv-chips" style="margin-bottom:10px"><button class="lv-b ${diff ? "" : "on"}" aria-pressed="${!diff}" data-set="cmpDiff=0">Every card</button><button class="lv-b ${diff ? "on" : ""}" aria-pressed="${diff}" data-set="cmpDiff=1">Only differences</button><span class="lv-sp"></span><button class="lv-b" data-act="copy">Copy link</button><button class="lv-b" data-act="cmptsv">Copy for a spreadsheet</button></div>
    <div class="lv-tw lv-cw" tabindex="0" role="region" aria-label="Comparison, scrolls sideways"><table class="lv-cmp"><thead><tr><th>Card</th><th><span data-tip="How many of these lists play it">Lists</span></th><th><span data-tip="Copies, where it is played">Copies</span></th>${items.map(x => `<th class="dk"><b>${esc(x.finish)}</b>${x.open}${x.event ? `<small>${esc(x.event)}</small>` : ""}${items.length > 2 ? `<a class="lv-rm" href="${esc(without(x.id))}" data-keep aria-label="Take ${esc(x.name)} out" title="Take out">✕</a>` : ""}</th>`).join("")}</tr></thead>
      ${groups.map(g => `<tbody><tr class="lv-gr"><th scope="rowgroup" colspan="3">${g.label} <span class="lv-sub">${g.cards.length}</span></th><td colspan="${items.length}"></td></tr>${g.cards.map(row).join("")}</tbody>`).join("") || `<tbody><tr><td colspan="${items.length + 3}">These lists are the same, card for card.</td></tr></tbody>`}</table></div>
    <p class="lv-note">Best finish first. Highlighted: a different number of copies than most of these lists. Tap a name for the full list, or a card to see it.</p></section>`;
}
const DECK_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const HELD = new Map(); // deck id -> {row, deck}, or null when it isn't public
/** ?v=compare&cmp=<deck ids>: lists from any events, as the Tournaments page holds them. */
function renderCompare(app, q) {
  const ids = [...new Set((q.get("cmp") || "").split(",").filter(x => DECK_ID.test(x)))].slice(0, CMP_MAX), want = ids.filter(id => !HELD.has(id));
  const got = !want.length ? {} : !SB || !SITE ? { error: true } : load("cmp:" + want.join(), 60, async () => {
    await catalog();
    const [{ data, error }, lists] = await Promise.all([SB.from("tournament_results_v").select(FIN_COLS).in("deck_id", want), SITE.lists(want.map(id => "pk:" + id))]);
    if (error) throw error;
    for (const id of want) { const row = (data || []).find(r => r.deck_id === id), deck = lists["pk:" + id]; HELD.set(id, row && deck && deck.cards.length ? { row, deck } : null); }
    return { ok: true };
  });
  const have = ids.map(id => HELD.get(id)).filter(Boolean).map(x => ({ ...x, k: pairOf(x.row.deck_inks), at: (seenAs(x.row) || {}).e, arch: E.classifyDeck(x.deck, x.row.event_date, x.row.tournament_format).archetype || "" }))
    .sort((a, b) => D_SORT.best[1](b.row) - D_SORT.best[1](a.row) || Date.parse(b.row.event_date) - Date.parse(a.row.event_date));
  const one = new Set(have.map(x => x.k)), arch = new Set(have.map(x => x.arch)), k = one.size === 1 ? have[0].k : null, a = k && arch.size === 1 ? have[0].arch : "";
  const events = new Set(have.map(x => x.row.tournament_id)), name = x => (x.at ? evShort(x.at) : paperName(x.row.tournament_name));
  const head = `${k ? `<a class="lv-back" href="${deckHref(k, a)}">‹ ${esc([E.pairLabel(k), a].filter(Boolean).join(" "))}</a>` : `<a class="lv-back" href="${href({ v: "decks" })}">‹ Every deck</a>`}
    <header class="lv-head"><h1>${k ? `${inks(k, true)} ${esc([E.pairLabel(k), a].filter(Boolean).join(" "))}` : "Compare decklists"}</h1>${have.length ? `<p class="lv-lede">${events.size === 1 ? `${esc(name(have[0]))} · ${esc(fmtDate(have[0].row.event_date))}` : `${plural(events.size, "event")}, ${esc(fmtRange(have.map(x => x.row.event_date).sort()[0], have.map(x => x.row.event_date).sort().pop()))}`}</p>` : ""}</header>`;
  app.innerHTML = head + (want.length && !got.error ? `<div class="lv-load">Loading the lists…</div>` : got.error ? `<div class="lv-card"><div class="lv-err">The lists didn't load just now.</div></div>`
    : have.length < 2 ? `<div class="lv-card"><div class="lv-empty">Pick two or more public lists to compare. Every deck's page has them, best finish first.</div><a class="lv-b" href="${href({ v: "decks" })}">Pick a deck</a></div>`
    : sideBySide(have.map(({ row: r, deck, ...x }) => ({ id: r.deck_id, name: r.player_name || "Unknown", finish: String(r.place || ord(r.place_rank)).replace(/^Top /, "T"), ev: name({ row: r, ...x }), event: events.size === 1 ? "" : name({ row: r, ...x }), cards: deck.cards,
        open: `<a class="nm" href="${listHref(r.deck_id)}" data-l="${esc(r.deck_id)}" data-keep>${esc(r.player_name || "Unknown")}</a>` })), id => href({ v: "compare", cmp: ids.filter(x => x !== id).join(",") })));
}

// ---------- an event's decklists, best finish first ----------
const LIST_TEXT = new WeakMap(); // a list's card names as one string, for the search box
const listWords = d => { let t = LIST_TEXT.get(d); if (!t) LIST_TEXT.set(d, (t = d.cards.map(c => E.cardKey(c[0], c[1])).join("|").replace(/’/g, "'"))); return t; };
function listsTab(m, q) {
  const loose = loosePk(m), asPublished = loose.length && loose.length === EV.pk.t.rows.filter(r => r.deck).length;
  if (!hasLists(m) || asPublished) return looseLists(m, loose) || `<div class="lv-load">Looking for lists…</div>`; // renderEvent only asks while they may still come
  if (EV.deckState === "idle") setTimeout(() => loadDecks({ quiet: true }), 0); // names the decks, and lets the box search cards
  const stat = new Map(m.standings.map(s => [s.uid, s])), runs = cutOn(m) ? cutState(m) : new Map();
  const all = E.finalOrder(m).map(o => ({ ...o, p: m.players.get(o.uid), s: stat.get(o.uid) })).filter(x => x.p && x.p.deck && x.s).map(x => ({ ...x, k: x.p.pair || pkPair(x.uid) || "" }));
  const ids = (q.get("cmp") || "").split(",").map(Number).filter(Boolean);
  if (ids.length > 1) return compareEvent(m, all.filter(x => ids.includes(x.uid)).slice(0, CMP_MAX));
  const dk = q.get("dk") || "", by = byOf(m) === "arch", qq = STATE.liQ.trim().toLowerCase().replace(/’/g, "'"), rec = STATE.liRec, reading = qq.length > 2 && EV.deckState !== "done";
  const isDk = (x, key) => { const [k, a] = key.split("|"); return x.k === k && (a == null || (x.p.archetype || "") === a); };
  // By finish, not by losses: over two days "X-3 or better" keeps a 5-3 who missed Day 2 and drops the 11-3-1 in 18th.
  const d2 = E.day2Rule(m), sat2 = x => x.p.hist.some(h => h.g > d2.afterRound && h.res !== "N"), field = m.standings.length;
  const fits = x => rec === "" || (rec === "cut" ? runs.has(x.uid) : rec === "d2" ? !!d2 && sat2(x) : x.place <= Number(rec));
  const says = x => !qq || (x.p.name || "").toLowerCase().includes(qq) || saysDeck(qq, x.k, [x.p.archetype]) || (qq.length > 2 && EV.decks[x.p.deck] && listWords(EV.decks[x.p.deck]).includes(qq));
  const found = all.filter(x => fits(x) && says(x)), rows = found.filter(x => !dk || isDk(x, dk));
  // Every deck with how many lists the other filters leave it: with "Top 64" on, that's the meta up there.
  const count = new Map();
  for (const x of all) { const n = fits(x) && says(x) ? 1 : 0; if (!x.k) continue; for (const key of by && x.p.archetype ? [x.k, `${x.k}|${x.p.archetype}`] : [x.k]) count.set(key, (count.get(key) || 0) + n); }
  const pairs = [...count.keys()].filter(k => !k.includes("|")).sort((a, b) => count.get(b) - count.get(a));
  const opt = (key, label) => `<option value="${esc(key)}" ${key === dk ? "selected" : ""}>${label} (${count.get(key) || 0})</option>`;
  const opts = pairs.map(k => { const vs = [...count.keys()].filter(v => v.startsWith(k + "|")).sort((a, b) => count.get(b) - count.get(a)); return opt(k, esc(E.pairLabel(k))) + vs.map(v => opt(v, `– ${esc(E.pairLabel(k))} ${esc(v.split("|")[1])}`)).join(""); }).join("");
  const cutN = m.cutSize || runs.size, recs = [["", "Any finish"], ...(runs.size ? [["cut", `Top cut (${cutN})`]] : []), ...[8, 16, 32, 64, 128, 256].filter(t => t <= field / 2 && !(runs.size && t === cutN)).map(t => [String(t), `Top ${t}`]), ...(d2 && all.some(sat2) ? [["d2", "Made Day 2"]] : [])];
  const pk = picks("event:" + m.event.id), cover = deckCover(m);
  const row = x => { const run = runs.get(x.uid); return `<li class="tap ${isMine(x.uid) ? "me" : ""}" data-player="${x.uid}"><span class="lv-fp"><b>${ord(x.place)}</b></span>${who(x.uid, x.p.name, x.k, esc([deckOf(x.p), run ? run.text : ""].filter(Boolean).join(" · ")))}<span class="r"><b>${esc(E.recordStr(x.s))}</b></span>${pickBtn(pk, x.uid, x.p.name)}</li>`; };
  return `<section class="lv-card"><h2>${dk ? `${esc(archKeyLabel(dk))} lists` : "Decklists"}<span class="lv-hs">${rows.length === all.length ? `${plural(all.length, "list")}, best finish first` : `${fmtN(rows.length)} of ${plural(all.length, "list")}`}</span></h2>
    <div class="lv-find lv-find3"><input class="lv-input" id="liQ" type="search" placeholder="Player, deck or card" aria-label="Search the lists by player, deck or card" value="${esc(STATE.liQ)}">
      <select class="lv-select" id="liDeck" aria-label="Deck"><option value="">Every deck (${found.length})</option>${dk && !count.has(dk) ? opt(dk, esc(archKeyLabel(dk))) : ""}${opts}</select>
      <select class="lv-select" id="liRec" aria-label="Finish">${recs.map(([v, l]) => `<option value="${v}" ${v === rec ? "selected" : ""}>${l}</option>`).join("")}</select></div>
    <div class="lv-row lv-find"><span class="lv-sub grow">${reading ? "Reading the lists to search their cards…" : "Tick lists to compare just those."}</span>${compareBtn(pk, rows.map(x => x.uid), l => href({ e: m.event.id, t: "lists", dk, cmp: l.join(",") }))}</div>
    ${rows.length ? `<ul class="lv-list">${rows.slice(0, STATE.liShow).map(row).join("")}</ul>${rows.length > STATE.liShow ? `<button class="lv-b" style="margin-top:12px" data-set="liShow=${STATE.liShow + 200}">Show more (${fmtN(rows.length - STATE.liShow)} left)</button>` : ""}`
      : `<div class="${reading ? "lv-load" : "lv-empty"}">${reading ? "Looking…" : "No list matches."}</div>`}
    ${cover.has < cover.field * 0.95 ? `<p class="lv-note">${fmtN(cover.has)} of ${plural(cover.field, "player")} have a public list.</p>` : ""}</section>${loose.length ? looseLists(m, loose, true) : ""}`;
}
function looseLists(m, loose, more = false) {
  const rows = loose.sort((a, b) => (a.rank || 1e9) - (b.rank || 1e9)), pk = picks("loose:" + m.event.id);
  if (!rows.length) return "";
  return `<section class="lv-card"><h2>${more ? "More lists from this event" : "Decklists"}<span class="lv-hs">${plural(rows.length, "list")}, best finish first</span></h2>
    <div class="lv-row lv-find"><span class="lv-sub grow">Tick lists to compare just those.</span>${compareBtn(pk, rows.map(r => r.deck), l => href({ v: "compare", cmp: l.join(",") }))}</div>
    <ul class="lv-list">${rows.map(r => { const k = [...(r.inks || [])].sort().join("-"); return `<li class="lv-st">${cover(esc(pkDeckUrl(r)), `${r.name || "Unknown"}'s list`)}<span class="lv-fp"><b>${esc(String(r.place || ord(r.rank)).replace(/^Top /, "T"))}</b></span>${inks(k)}<span class="grow"><b>${esc(r.name || "Unknown")}</b><span class="lv-sub">${esc(r.archetype || E.pairLabel(k) || "")}</span></span>${pickBtn(pk, r.deck, r.name)}</li>`; }).join("")}</ul>
    <p class="lv-note">Names as the lists were published. They don't match the Play Hub's names for this event, so they aren't linked to its players here.</p></section>`;
}
function compareEvent(m, rows) {
  const q = cur(), missing = rows.map(x => x.p.deck).filter(d => !EV.decks[d] && !EV.noList.has(d)), back = `<a class="lv-back" href="${href({ ...q, cmp: null })}">‹ Back to the lists</a>`;
  if (missing.length) { if (EV.deckState !== "loading") setTimeout(() => loadThese(missing), 0); return `${back}<div class="lv-load">Loading the lists…</div>`; }
  const have = rows.filter(x => EV.decks[x.p.deck]);
  if (have.length < 2) return `${back}<div class="lv-card"><div class="lv-err">Those lists didn't load just now.</div></div>`;
  const many = new Set(have.map(x => deckOf(x.p))).size > 1;
  return back + sideBySide(have.map(x => ({ id: x.uid, name: x.p.name || "Unknown", finish: ord(x.place), ev: C.titleOf(m.event).full, event: many ? deckOf(x.p) : "", cards: EV.decks[x.p.deck].cards, open: `<button class="nm" data-player="${x.uid}">${esc(x.p.name || "Unknown")}</button>` })),
    id => href({ ...q, cmp: rows.map(x => x.uid).filter(u => u !== id).join(",") }), many ? "" : deckOf(have[0].p));
}
// Just the lists a shared comparison names, without waiting for the whole event's.
async function loadThese(ids) {
  const key = ids.join();
  if (EV.these === key) return;
  EV.these = key;
  const id0 = EV.id, got = await fetchLists(ids).catch(() => ({}));
  if (EV.id !== id0) return;
  EV.these = null;
  Object.assign(EV.decks, got);
  for (const d of ids) if (!got[d]) EV.noList.add(d);
  EV.model = build();
  rerender();
}

// ---------- named decks: the standard list of each, built from every tournament list we hold ----------
// The counts and the 60 come from the site (Decks > Tournaments > Average lists uses the same).
const avgOf = () => (SITE && SITE.averages ? load("averages", 60, () => SITE.averages()) : { error: true });
const sigOf = (k, label) => (E.ARCHETYPES.rules.find(([p, l]) => p === E.pairLabel(k) && l === label) || [])[2];
const archsOf = () => { const d = avgOf();
  return ready(d) ? d.archetypes.filter(a => a.decks >= 20).map(a => { const k = M.normPair(a.pair.replace("/", "-")); return { ...a, k, sig: sigOf(k, a.label), share: d.field.decks ? a.field / d.field.decks : 0 }; }).sort((a, b) => b.share - a.share) : []; };
/** A card's picture by "name - version", once the catalog is in. */
function artOf(card) { if (!card || !SITE) return null; const [name, ...v] = card.split(" - "), h = SITE.find([[name, v.join(" - ")]]); return h && h[0] ? h[0].art : null; }
const deckFace = a => { const img = artOf(a.sig);
  return `<span class="lv-dk-i" style="background:linear-gradient(120deg,${a.k.split("-").map(i => INK_COLOR[i] + "88").join(",")})">${img ? `<img src="${esc(img)}" alt="" loading="lazy">` : ""}</span><span class="lv-dk-b"><b>${esc(a.label)}</b>${inks(a.k)}</span>`; };
const deckTile = a => `<a class="lv-dk" href="${deckHref(a.k, a.label)}">${deckFace(a)}<span class="lv-sub">${pct(a.share, 1)} of the field${a.top8 ? ` · ${plural(a.top8, "Top 8")}` : ""}</span></a>`;
const AVG = new Map(); // deck key -> its 60 cards; the catalog and the counts don't change under it
function avgDeck(key) {
  const a = archsOf().find(x => x.k + "|" + x.label === key);
  if (!a || !SITE.ready()) return null;
  if (!AVG.has(key)) AVG.set(key, { a, ...SITE.average(a.cards) });
  return AVG.get(key);
}
const avgPoster = key => { const x = avgDeck(key); return x && { id: "avg-" + key, name: `${E.pairLabel(x.a.k)} ${x.a.label}, standard list`, page: null, ctx: null, cards: x.list.map(c => ({ card_id: c.id, quantity: c.qty })) }; };
const avgText = x => x.list.map(c => `${c.qty} ${c.name}`).join("\n");
function standardCard(a, under) {
  const key = a.k + "|" + a.label, x = avgDeck(key), saved = AVG_SAVED.get(key);
  if (!x) return `<section class="lv-card"><h2>Standard list</h2><div class="lv-load">Loading the cards…</div></section>`;
  const row = c => `<li class="tap" data-card="${esc(c.id)}"><span class="lv-q">${c.qty || ""}</span>${c.img ? `<img class="lv-th" src="${esc(c.img)}" alt="" loading="lazy">` : ""}<span class="grow"><b>${esc(c.name)}</b></span><span class="lv-sub r">${pct(c.decks / a.decks)}<span class="lv-hide-s"> · ${c.avg.toFixed(1)} each</span></span></li>`;
  const by = (p, q) => q.decks - p.decks || q.avg - p.avg, core = x.list.filter(c => c.decks >= 0.9 * a.decks).sort(by), flex = x.list.filter(c => c.decks < 0.9 * a.decks).sort(by), also = x.rest.filter(c => c.decks >= 0.1 * a.decks).slice(0, 12);
  const part = (h, l, note) => (l.length ? `<h3 class="lv-h3">${h} <span class="lv-sub">${note}</span></h3><ul class="lv-list lv-cl">${l.map(row).join("")}</ul>` : "");
  return `<div class="lv-grid wide-l"><div><section class="lv-card"><h2>${esc(a.label)}: the standard list<span class="lv-hs">from ${plural(a.decks, "list")} at ${plural(a.events, "event")}</span></h2>
      <div class="lv-acts" style="margin-bottom:12px">${saved ? `<a class="lv-b on" href="/decks?deck=${esc(saved)}">Open in My Decks ›</a>` : `<button class="lv-b on" data-act="avgsave" data-key="${esc(key)}">Save to my decks</button>`}<button class="lv-b" data-act="avgcopy" data-key="${esc(key)}">Copy list</button><button class="lv-b" data-act="avgimage" data-key="${esc(key)}">Full image</button>${missBtn()}</div>
      <div class="lv-poster" data-avg="${esc(key)}"></div><p class="lv-note">The 60 cards these lists play most, counted copy by copy. Nobody played exactly this.</p></section>${under}</div>
    <section class="lv-card"><h2>Card by card<span class="lv-hs">share of lists</span></h2>${part("Core", core, "in 9 of 10 lists or more")}${part("Flex", flex, "in the list, but people swap them")}${part("Also played", also, "didn't make the 60")}</section></div>`;
}
const AVG_SAVED = new Map();
const saveAvg = (key, el) => saveDeck(el, avgPoster(key).name, avgText(avgDeck(key)), id => AVG_SAVED.set(key, id));

function renderDeck(app, q) {
  const k = M.normPair(q.get("k")), d = metaOf();
  if (!k) { app.innerHTML = `<section class="lv-card"><div class="lv-empty">That isn't an ink pair.</div><a class="lv-b" href="${href({ v: "meta" })}">See every deck</a></section>`; return; }
  const name = E.pairLabel(k), vers = archsOf().filter(a => a.k === k), ver = vers.find(a => a.label === q.get("a")) || vers[0], a = ver && ver.label;
  document.title = `${name}: matchups, finishes and lists — Packs.Ink`;
  const back = `<a class="lv-back" href="${href({ v: "decks" })}">‹ Every deck</a>`, title = `<h1>${inks(k, true)} ${esc(name)}</h1>`, art = ver && artOf(ver.sig);
  const pick = vers.length > 1 ? `<nav class="lv-tabs" aria-label="Versions of this deck">${vers.map(v => `<a class="${v === ver ? "on" : ""}" href="${deckHref(k, v.label)}" ${v === ver ? 'aria-current="page"' : ""} data-keep>${esc(v.label)} <span class="ct">${fmtN(v.decks)} lists</span></a>`).join("")}</nav>` : "";
  // What people came for leads: the best lists on it and who plays it, then the standard 60.
  const lists = finishesCard(k, a), pilots = pilotsCard(k), standard = under => `${pilots ? `<div class="lv-grid wide-l">${lists}${pilots}</div>` : lists}${ver ? standardCard(ver, under) : avgOf() === "loading" ? `<section class="lv-card"><h2>Standard list</h2><div class="lv-load">Loading…</div></section>` : ""}`;
  if (!ready(d)) { app.innerHTML = `${back}<header class="lv-head">${title}${d === "loading" ? `<div class="lv-load">Loading its numbers…</div>` : ""}${pick}</header>${standard("")}`; return; }
  const cut = cutOf(d), c = cut && d.ladder[cut], rows = M.metaRows(d, cut), me = rows.find(r => r.k === k) || {}, ev = me.ev, ld = me.ld, pos = [...rows].sort((a, b) => M_SORT.ev(b) - M_SORT.ev(a)).findIndex(r => r.k === k) + 1;
  const score = r => (r.ev.n >= MU_THIN && r.ld.n >= LD_THIN ? (r.ev.wr + r.ld.wr) / 2 : r.ld.n >= LD_THIN ? r.ld.wr : r.ev.n >= MU_THIN ? r.ev.wr : -1);
  const mus = M.matchupsOf(d, k, cut, rows.map(r => r.k)).sort((a, b) => score(b) - score(a)), decks = c ? c.decks.filter(x => x.k === k) : [];
  const kpi = (l, v, n) => `<div class="lv-kpi"><div class="lv-kpi-l">${l}</div><div class="lv-kpi-v">${v}</div><div class="lv-kpi-n">${n}</div></div>`;
  const max = ld ? Math.max(...ld.hist, 0.001) : 1;
  const under = `${decks.length ? `<section class="lv-card"><h2>Versions on duels.ink</h2><table class="lv-t"><tbody>${decks.map(x => `<tr><td>${esc(x.arch || x.name || "Other lists")}</td><td class="n">${pct(x.g / ld.g)}<span class="lv-sub"> of it</span></td><td class="n">${pct(x.w / x.g, 1)}<span class="lv-sub"> won</span></td></tr>`).join("")}</tbody></table><p class="lv-note">Lists it groups together, ${esc(fmtRange(c.week.from, c.week.to))}. The rest are one-offs.</p></section>` : ""}
        ${ld ? `<section class="lv-card"><h2>Share by week<span class="lv-hs">duels.ink</span></h2><div class="lv-hist">${ld.hist.map((v, i) => `<div data-tip="${esc(`Week of ${fmtDate(c.weeks[i])}\n${pct(v, 1)} of decks`)}"><em>${(v * 100).toFixed(1)}</em><i style="--h:${(v / max).toFixed(3)};background:${INK_COLOR[k.split("-")[0]]}"></i><span>${esc(new Date(c.weeks[i] + "T12:00:00Z").toLocaleDateString("en-US", { month: "numeric", day: "numeric", timeZone: "UTC" }))}</span></div>`).join("")}</div></section>` : ""}`;
  app.innerHTML = `${back}<header class="lv-head ${art ? "lv-arted" : ""}">${art ? `<img class="lv-hero-i" src="${esc(art)}" alt="">` : ""}${title}${ver && !pick ? `<p class="lv-lede">${esc(a)}</p>` : pick ? `<p class="lv-lede">These numbers cover every ${esc(name)} deck at ${plural(d.events.length, "circuit event")}. Pick a version for its lists.</p>` : ""}
      <div class="lv-kpis" style="margin-top:12px">${ev ? kpi("Field at events", pct(ev.share, 1), `${pos > 1 ? ord(pos) + " most played" : "Most played"}, ${plural(ev.players, "player")}`) + kpi("Win rate at events", wrText(ev, EV_THIN), recW(ev)) + kpi("Share of event Top 8s", pct(ev.top8Share, 1), `${plural(ev.top8, "Top 8")}, from ${pct(ev.share)} of the field`) : kpi("At events", "–", "Nobody brought it")}
        ${ld ? kpi("Played on duels.ink", pct(ld.share, 1), ld.delta == null ? "" : `${ld.delta >= 0 ? "up" : "down"} ${Math.abs(ld.delta * 100).toFixed(1)} points in a week`) + kpi("Win rate on duels.ink", wrText(ld, LD_THIN), `${fmtN(ld.n)} played`) : ""}</div>
      ${c ? `<div class="lv-ctl"><div><span class="lv-sub">duels.ink queue</span>${cutChips(d)}</div></div>` : ""}
      ${pick}</header>
    ${standard(under)}
    <div class="lv-grid wide-l">
      <div><section class="lv-card"><h2>Matchups<span class="lv-hs">all ${esc(name)}, best first</span></h2><table class="lv-t lv-meta"><thead><tr><th>Against</th><th class="n">Events</th><th class="n lv-hide-s">Record</th>${c ? `<th class="n sep">duels.ink</th><th class="n lv-hide-s">Played</th>` : ""}</tr></thead>
        <tbody>${mus.map(r => `<tr class="hov"><td>${deckLink(r.k)}</td><td class="n">${wrText(r.ev, MU_THIN, 0)}</td><td class="n lv-hide-s lv-muted">${r.ev.n ? recW(r.ev) : "–"}</td>${c ? `<td class="n sep">${wrText(r.ld, LD_THIN, 0)}</td><td class="n lv-hide-s lv-muted">${r.ld.n ? fmtN(r.ld.n) : "–"}</td>` : ""}</tr>`).join("")}</tbody></table>
        <p class="lv-note">${evSpan(d)}.${c ? ` Ladder: ${esc(M.CUTS[cut])} on ${DUELS} since ${esc(fmtDate(c.muFrom))}.` : ""} Faded numbers rest on few matches.</p></section>
</div>
      <div><section class="lv-card"><h2>Event by event</h2><ul class="lv-list">${[...d.events].reverse().filter(e => e.pairs[k]).map(e => { const r = e.pairs[k]; return `<li><a class="lv-li" href="${href({ e: e.id, t: "meta", k })}"><span class="grow"><b>${esc(evShort(e))}</b><span class="lv-sub">${esc(fmtDate(e.date))} · ${plural(r.n, "player")}, ${pct(r.n / e.known)} of the field</span></span><span class="r">${r.best ? `Best ${ord(r.best)}` : ""}<div class="lv-sub">${recW(r)}</div></span></a></li>`; }).join("")}</ul></section>${ver ? "" : under}
</div></div>`;
}
// The Live tab: the big events first, then everything else running, store events included.
function renderNow(app) {
  const d = load("/now", 1), all = ready(d) ? d.events : [], big = all.filter(C.isBig), small = all.filter(e => !C.isBig(e)), next = nextStop(stopsOf(NOW_SEASON())), evs = newestEvents(), last = Array.isArray(evs) && C.lastMajor(evs);
  const step = (n, h, t) => `<div class="lv-how"><span>${n}</span><p><b>${h}</b>${t}</p></div>`;
  app.innerHTML = `<header class="lv-head"><h1>Live</h1><p class="lv-lede">Follow any event on the Play Hub, round by round.</p>
      <div class="lv-hows">${step(1, "Open an event", "Pick one below, or paste its Play Hub link into the search box.")}${step(2, "Star your players", "Their table, record and result stay on top.")}${step(3, "Watch it move", "Pairings, standings, cut odds and the meta refresh by themselves.")}</div></header>
    ${big.length ? `<section class="lv-card lv-lead"><h2><span class="lv-dot"></span> Big events on now</h2><ul class="lv-list">${big.map(liveLi).join("")}</ul></section>` : ""}
    <div class="lv-grid wide-l"><section class="lv-card"><h2>${big.length ? "Also running" : "Running now"}<span class="lv-hs">8 or more players</span></h2>
      ${d === "loading" ? `<div class="lv-load">Asking the Play Hub…</div>` : d.error ? `<div class="lv-err">The Play Hub didn't answer just now.</div>` : small.length ? `<ul class="lv-list">${small.map(liveLi).join("")}</ul>` : `<div class="lv-empty">Nothing ${big.length ? "else " : ""}is running right now.</div>`}</section>
      <div>${next ? `<section class="lv-card"><h2>Next big event</h2><p class="lv-next"><b>${esc(next.name)}</b>${esc(fmtRange(next.from, next.to))} · ${esc(inDays(next.from))}</p></section>` : ""}
      ${last ? `<section class="lv-card"><h2>See a finished one</h2><ul class="lv-list">${last.mains.map(e => `<li><a class="lv-li" href="${href({ e: e.id })}"><span class="grow"><b>${esc(C.titleOf(e).full)}</b><span class="lv-sub">${plural(e.players, "player")}</span></span></a></li>`).join("")}</ul></section>` : ""}</div></div>`;
}

// ---------- season ----------
function seasonTable(d, n) {
  const sq = STATE.seasonQ.trim().toLowerCase(), k = STATE.seasonSort, dir = STATE.seasonDir;
  const b = boardOf(n), all = ready(b) ? b.rows : ranked(d);
  const rows = [...all].sort((a, b) => {
    const x = seasonVal(a, k), y = seasonVal(b, k);
    if (x == null || y == null) return x == null && y == null ? a.rank - b.rank : x == null ? 1 : -1; // empty cells last either way
    return (x < y ? -1 : x > y ? 1 : 0) * dir || a.rank - b.rank;
  });
  const hit = rows.filter(r => !sq || String(r.handle || "").toLowerCase().includes(sq)), vis = hit.slice(0, STATE.seasonShow);
  const more = Math.min(hit.length, STATE.seasonShow < 100 ? 100 : STATE.seasonShow + 200);
  const mine = !sq && ME && !vis.some(r => isMe(r.uid)) ? rows.find(r => isMe(r.uid)) : null;
  return `<div class="lv-row" style="margin-bottom:8px"><input class="lv-input" id="seasonQ" type="search" placeholder="Find someone in the standings" value="${esc(STATE.seasonQ)}" aria-label="Find someone in the standings"></div>
    <div class="lv-tw"><table class="lv-t"><thead><tr>${SEASON_COLS.map(([c, label, dd, cls]) => `<th class="${cls} ${k === c ? "on" : ""}" ${k === c ? `aria-sort="${dir > 0 ? "ascending" : "descending"}"` : ""}><button data-sort="${c}" data-dir="${dd}">${label}${k === c ? (dir > 0 ? " ▲" : " ▼") : ""}</button></th>`).join("")}</tr></thead>
    <tbody>${mine ? boardRow(mine) : ""}${vis.map(boardRow).join("") || `<tr><td colspan="${SEASON_COLS.length}" class="lv-empty">${b === "loading" ? "Loading everyone…" : `Nobody by that name ${ready(b) ? "this season" : `in the top ${d.leaders.length}`}. The search box up top finds every player.`}</td></tr>`}</tbody></table></div>
    <div class="lv-row" style="margin-top:12px">${hit.length > vis.length ? `<button class="lv-b" data-set="seasonShow=${more}">Show ${fmtN(more - vis.length)} more</button>` : ""}<span class="lv-sub">${sq ? plural(hit.length, "match", "matches") : `1–${fmtN(vis.length)} of ${fmtN(ready(b) ? all.length : d.players)} players`}</span></div>`;
}
function seasonMeta() {
  const d = load(`/paper?f=core&before=${today()}`);
  const links = `<div class="lv-chips" style="margin-top:12px"><a class="lv-b" href="/decks?s=tournaments">Tournament results ›</a><a class="lv-b" href="/analytics">Analytics ›</a></div>`;
  if (d === "loading") return `<div class="lv-load">Loading results…</div>`;
  if (d.error || !d.pairs || !d.top8) return `<div class="lv-empty">No Core results to show right now.</div>${links}`;
  const rows = d.pairs.slice(0, 10), max = Math.max(...rows.map(r => r.share));
  return `<div class="lv-tw"><table class="lv-t"><thead><tr><th>Ink pair</th><th style="min-width:80px">Top 8 share</th><th class="n">Trend</th><th class="n">Wins</th></tr></thead>
    <tbody>${rows.map(r => `<tr><td>${deckLink(r.key)}</td>
      <td><div class="lv-bar"><i style="width:${(r.share / max * 100).toFixed(1)}%;background:${INK_COLOR[r.key.split("-")[0]] || "var(--accent)"}"></i></div><span class="lv-sub">${pct(r.share, 1)} · ${r.top8}</span></td>
      <td class="n">${trendArrow(r.trend)}</td><td class="n">${r.wins || ""}</td></tr>`).join("")}</tbody></table></div>
    <p class="lv-note">Core, ${plural(d.top8, "Top 8 finish", "Top 8 finishes")} at ${plural(d.events, "event")} on the Tournaments tab, ${esc(fmtRange(d.from, dayBefore(d.before)))}. Trend: the last 3 weeks against the 3 before, in points.</p>${links}`;
}
const playerViews = on => `<nav class="lv-chips lv-sw" aria-label="Players">${[["season", "Standings"], ["qualified", "Qualified players"], ["player", "Player cards"]].map(([v, l]) => `<a class="lv-b ${v === on ? "on" : ""}" href="${href({ v, s: Q().get("s") })}" ${v === on ? 'aria-current="page"' : ""}>${l}</a>`).join("")}</nav>`;
const seasonChips = (v, n) => `<nav class="lv-tabs" aria-label="Seasons">${C.SEASONS.map(x => `<a class="${x.n === n ? "on" : ""}" href="${href({ v, s: x.n === NOW_SEASON() ? null : x.n })}" ${x.n === n ? 'aria-current="page"' : ""} data-keep>${esc(x.label)} <span class="ct">${esc(x.years)}</span></a>`).join("")}</nav>`;
function seasonHead(v, n, title) {
  const d = standingsOf(n), stops = stopsOf(n), next = nextStop(stops), played = stops.filter(x => x.state === "done").length;
  return `<header class="lv-head"><h1>${title}</h1>
      <p class="lv-lede">${esc([`${played} of ${stops.length} stops played`, ready(d) ? `${plural(d.events.length, "circuit event")} and ${plural(d.players, "player")} so far` : "", next ? `next: ${next.name.replace(/^DLC /, "")}, ${fmtRange(next.from, next.to)}` : ""].filter(Boolean).join(" · "))}</p>
      ${seasonChips(v, n)}</header>`;
}
function renderSeason(app, q) {
  const n = (C.seasonByN(q.get("s")) || C.seasonByN(NOW_SEASON())).n, d = standingsOf(n);
  app.innerHTML = `${playerViews("season")}${youCard()}${seasonHead("season", n, "Player standings")}
    <section class="lv-card"><h2>Standings<span class="lv-hs">Worlds, championships, DLCs and CCQs</span></h2>
      ${d === "loading" ? `<div class="lv-load">Loading the standings…</div>` : d.error ? `<div class="lv-err">The standings didn't load just now.</div>` : seasonTable(d, n)}
      <p class="lv-note">${SCORE_NOTE} <b>Career Elo</b> is <a href="https://elorcana.com" target="_blank" rel="noopener">eLorcana</a>'s, after the player's last rated event of the season.</p></section>`;
}
// ---------- qualified players ----------
// This season: every invite earned so far (live/qualify.mjs has the events and rules). Last
// season: who actually played its championships, from their own results.
const CHAMPS = [["worlds", "Worlds", 1294131], ["na", "North America", 886104], ["eu", "Europe", 924487], ["asia", "Asia", 903021], ["br", "Brazil", 943122]];
// On a profile: one gold pill per region the player holds an invite for.
function invitePills(uid) {
  const d = load("/qualified", 60), p = ready(d) && d.players.find(x => x.uid === uid);
  return p ? `<div class="lv-chips" style="margin-top:8px">${REGIONS.map(([k, l]) => { const i = p.invites.find(x => x.region === k); return i ? `<a class="lv-pill gold" style="text-decoration:none" href="${href({ v: "qualified", rg: k })}" title="Invite earned at ${esc(i.name)}">Qualified: ${esc(l)}</a>` : ""; }).join("")}</div>` : "";
}
const ruleText = r => { const R = RULES[r]; return (R.cut === 1 ? "Winner" : `Top ${R.cut}${R.ties ? " and ties" : ""}`) + (R.worlds ? ", winner to Worlds" : ""); };
const qlBox = hint => `<div class="lv-row" style="margin-bottom:8px"><input class="lv-input" id="qlQ" type="search" placeholder="${hint}" aria-label="Search qualified players" value="`;
const regionChips = (rows, on, s) => `<nav class="lv-chips" style="margin-top:12px" aria-label="Regions">${rows.map(([k, l, n]) => `<a class="lv-b ${k === on ? "on" : ""}" href="${href({ v: "qualified", s, rg: k })}" ${k === on ? 'aria-current="page"' : ""} data-keep>${esc(l)}${n == null ? "" : ` <span class="lv-ct">${fmtN(n)}</span>`}</a>`).join("")}</nav>`;
function renderQualified(app, q) {
  const n = (C.seasonByN(q.get("s")) || C.seasonByN(NOW_SEASON())).n, sq = STATE.qlQ.trim().toLowerCase();
  const head = (lede, chips = "") => `${playerViews("qualified")}<header class="lv-head"><h1>Qualified players</h1><p class="lv-lede">${lede}</p>${chips}${seasonChips("qualified", n)}</header>`;
  const more = (len) => (len > STATE.qlShow ? `<button class="lv-b" style="margin-top:12px" data-set="qlShow=5000">Show all ${fmtN(len)}</button>` : "");
  if (n !== NOW_SEASON()) {
    const c = CHAMPS.find(x => x[0] === q.get("rg")) || CHAMPS[0], d = load(`/event/${c[2]}`, 60);
    const rows = ready(d) ? d.regs.map(([uid, handle, , w, l, t, , place]) => ({ uid, handle, w, l, d: t, place })).filter(C.played).sort((a, b) => (a.place || 1e9) - (b.place || 1e9)) : [], hit = rows.filter(p => !sq || String(p.handle || "").toLowerCase().includes(sq));
    app.innerHTML = `${head("Everyone who played a Season 2 championship, and how they did.", regionChips(CHAMPS.map(([k, l]) => [k, l]), c[0], n))}
      <section class="lv-card"><h2>${esc(C.titleOf({ id: c[2] }).full)}<span class="lv-hs"><a href="${href({ e: c[2] })}">Open the event ›</a></span></h2>
      ${d === "loading" ? `<div class="lv-load">Loading the players…</div>` : d.error ? `<div class="lv-err">The list didn't load just now.</div>` : `${qlBox("Find a player")}${esc(STATE.qlQ)}"></div>
        <table class="lv-t"><thead><tr><th class="n">#</th><th>Player</th><th class="n">Record</th></tr></thead><tbody>${hit.slice(0, STATE.qlShow).map(p => `<tr class="hov ${isMine(p.uid) ? "me" : ""}"><td class="n rk">${p.place || "–"}</td><td class="lv-pl"><b>${playerLink(p)}</b></td><td class="n">${recW(p)}</td></tr>`).join("") || `<tr><td colspan="3" class="lv-empty">Nobody by that name played it.</td></tr>`}</tbody></table>${more(hit.length)}`}</section>`;
    return;
  }
  const d = load("/qualified", 60), rg = REGIONS.some(([k]) => k === q.get("rg")) ? q.get("rg") : null;
  if (!ready(d)) { app.innerHTML = `${head("Everyone who has earned a championship or Worlds invite so far.")}<section class="lv-card">${d === "loading" ? `<div class="lv-load">Loading the invites…</div>` : `<div class="lv-err">The list didn't load just now.</div>`}</section>`; return; }
  const rows = d.players.map(p => ({ ...p, inv: p.invites.filter(i => !rg || i.region === rg) })).filter(p => p.inv.length)
    .sort((a, b) => (a.inv[0].date < b.inv[0].date ? 1 : a.inv[0].date > b.inv[0].date ? -1 : 0) || a.inv[0].name.localeCompare(b.inv[0].name) || a.inv[0].place - b.inv[0].place);
  const hit = rows.filter(p => !sq || String(p.handle || "").toLowerCase().includes(sq)), evs = d.events.filter(e => !rg || (rg === "worlds" ? RULES[e.rule].worlds : e.region === rg));
  const inv = (p, i) => `<div>${rg ? "" : `<span class="lv-pill ${i.region === "worlds" ? "gold" : ""}">${esc(regionName(i.region))}</span> `}${i.event_id ? `<a href="${href({ e: i.event_id, p: p.uid })}">${esc(i.name)}</a>` : esc(i.name)} <span class="lv-sub">${i.place === 1 && !C.isSwissOnly({ id: i.event_id }) ? "won" : ord(i.place)}, ${esc(fmtDate(i.date))}</span></div>`;
  app.innerHTML = `${head("Everyone who has earned a championship or Worlds invite so far.", regionChips([[null, "All", d.players.length], ...REGIONS.map(([k, l]) => [k, l, d.counts[k]])].filter(c => c[2]), rg, null))}
    <div class="lv-grid wide-l"><section class="lv-card"><h2>${esc(rg ? regionName(rg) : "All invites")}<span class="lv-hs">newest first</span></h2>${qlBox("Is someone qualified? Type a name")}${esc(STATE.qlQ)}"></div>
      <table class="lv-t"><thead><tr><th>Player</th><th>Earned at</th></tr></thead><tbody>${hit.slice(0, STATE.qlShow).map(p => `<tr class="hov ${isMine(p.uid) ? "me" : ""}"><td class="lv-pl"><b>${p.uid ? playerLink(p) : esc(p.handle)}</b></td><td>${p.inv.map(i => inv(p, i)).join("")}</td></tr>`).join("") || `<tr><td colspan="2" class="lv-empty">Nobody by that name on this list.</td></tr>`}</tbody></table>${more(hit.length)}
      <p class="lv-note">Unofficial, worked out from final standings. An invite that passes down to another player isn't tracked. Rules, and winners the Play Hub doesn't have: <a href="${esc(d.source)}" target="_blank" rel="noopener">Lorcana Player's tracker</a>. Events through ${esc(fmtDate(d.updated))}.</p></section>
    <section class="lv-card"><h2>Where invites came from</h2><ul class="lv-list">${evs.slice(0, STATE.qlEv).map(e => { const body = `<span class="grow"><b>${esc(e.name)}</b><span class="lv-sub">${esc(fmtDate(e.date))} · ${esc(ruleText(e.rule))}</span></span><span class="lv-sub r">${e.partial ? "winner only" : e.invites ? plural(e.invites, "invite") : "not in yet"}</span>`;
      return `<li>${e.players ? `<a class="lv-li" href="${href({ e: e.id })}">${body}</a>` : body}</li>`; }).join("")}</ul>${evs.length > STATE.qlEv ? `<button class="lv-b" style="margin-top:12px" data-set="qlEv=1000">Show all ${evs.length}</button>` : ""}</section></div>`;
}
// The calendar page's own timeline, on the Events tab. It is drawn by the app into one element
// that outlives refills of the page.
const TL = { el: null, x: 0 };
function placeTimeline(off) {
  const slot = !off && $("#lvTimeline");
  if (!slot) { if (TL.el) { SITE.timeline(null); TL.el = null; } return; }
  if (!TL.el) {
    TL.el = document.createElement("div");
    SITE.timeline(TL.el, ev => { const id = calendarEventId(ev); if (id) go({ e: id }); return !!id; });
  }
  slot.append(TL.el);
  const sc = TL.el.querySelector(".cal-tl-scroll");
  if (sc) sc.scrollLeft = TL.x;
}
function renderEvents(app, q) {
  const n = (C.seasonByN(q.get("s")) || C.seasonByN(NOW_SEASON())).n, d = standingsOf(n), stops = stopsOf(n), next = nextStop(stops);
  const kinds = { all: ["All", () => true], big: ["DLCs and championships", e => e.tier !== "ccq"], ccq: ["CCQs", e => e.tier === "ccq"] };
  const kf = kinds[STATE.seasonKind] || kinds.all, evs = ready(d) ? d.events.filter(kf[1]) : [];
  const here = n === NOW_SEASON(), ahead = here ? ccqsAhead() : [];
  if (STATE.near) ahead.sort((a, b) => (milesTo(a) ?? 1e9) - (milesTo(b) ?? 1e9));
  app.innerHTML = `${seasonHead("events", n, "Events")}
    ${here && SITE && SITE.timeline ? `<section class="lv-card"><h2>Timeline<span class="lv-hs">tap an event to open it</span></h2><div id="lvTimeline"></div></section>` : ""}
    <section class="lv-card"><h2>DLCs and championships</h2><div class="lv-stops">${stops.filter(x => !(here && SITE && SITE.timeline) || x.state !== "next" || x === next).map(x => stopCard(x, next)).join("") || `<div class="lv-load">Loading…</div>`}</div></section>
    ${ahead.length ? `<section class="lv-card"><h2>CCQs coming up<span class="lv-hs"><a href="/calendar">Full calendar ›</a></span>${SITE && SITE.locate ? `<span class="lv-sp"></span><button class="lv-b ${STATE.near ? "on" : ""}" aria-pressed="${!!STATE.near}" data-act="near">${STATE.nearBusy ? "Finding you…" : STATE.near ? `Nearest ${esc(STATE.near.q)}` : "Nearest to me"}</button>` : ""}</h2><ul class="lv-list lv-cols">${ahead.slice(0, STATE.evAhead).map(aheadLi).join("")}</ul>${ahead.length > STATE.evAhead ? `<button class="lv-b" style="margin-top:10px" data-set="evAhead=200">Show all ${ahead.length}</button>` : ""}</section>` : ""}
    <section class="lv-card"><h2>Results<span class="lv-hs"><a href="/stores">Browse by store ›</a></span><span class="lv-sp"></span><span class="lv-chips">${Object.entries(kinds).map(([k, [l]]) => `<button class="lv-b ${STATE.seasonKind === k ? "on" : ""}" data-set="seasonKind=${k}">${l}</button>`).join("")}</span></h2>
      ${evs.length ? `<ul class="lv-list">${evs.slice(0, STATE.seasonEv).map(eventLi).join("")}</ul>${evs.length > STATE.seasonEv ? `<button class="lv-b" style="margin-top:12px" data-set="seasonEv=1000">Show all ${evs.length}</button>` : ""}` : `<div class="${d === "loading" ? "lv-load" : "lv-empty"}">${d === "loading" ? "Loading…" : "None yet."}</div>`}</section>`;
}

// ---------- event ----------
function roundLabel(m, g) {
  const r = m.rounds.find(x => x.g === g);
  if (!r) return `Round ${g}`;
  if (r.type === "cut") return E.bracket(m).find(b => b.g === g)?.label || `Top cut ${r.n}`;
  return `Round ${m.swissRounds.indexOf(r) + 1}`;
}
// A narrow column's label: "R7", "QF", "SF", "F", "Top 16".
const podRound = l => l.replace(/^Pod (.)/, (_, c) => c.toUpperCase());
const shortRound = l => podRound(l).replace(/^Round /, "R").replace(/^Quarterfinals$/, "QF").replace(/^Semifinals$/, "SF").replace(/^Final$/, "F");
const IDLE_MS = 4 * 36e5;
// The last sign of life is the later of the round clock and the event's own update stamp: a
// store can run the clock in round 1 and report five more rounds without it. Between phases
// (overnight before Day 2, the break before a cut) nothing is idle.
function idleSince(ev) {
  if (betweenPhases(ev.phases || [])) return null;
  const last = [ev.timer && ev.timer.end, ev.updated].filter(Boolean).sort().pop();
  return last && Date.now() - Date.parse(last) > IDLE_MS ? last : null;
}
// A store can run an event on paper and never pair a round: a day on, it is not about to start.
const dayPast = ev => finished(ev) || Date.parse(ev.start) < Date.now() - 864e5;
function statusLine(m) {
  const ev = m.event;
  // "Finished", not "Final": a running bracket's last round is labelled "Final" too.
  if (finished(ev)) return { live: false, text: "Finished" };
  const r = m.current;
  if (!r) return { live: false, text: ev.start && Date.parse(ev.start) > Date.now() ? `Starts ${fmtDate(ev.start, ev.tz)} ${fmtTime(ev.start, ev.tz)}` : ev.start && dayPast(ev) ? "No rounds were reported" : ev.start ? "Waiting for round 1 pairings" : "Registration open" };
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
  return `<div style="text-align:right"><div class="lv-clock">${clockSpan(t)}</div><div class="lv-sub">round clock${clockPaused(t) ? ", paused" : ""}</div></div>`;
}
const clockPaused = t => !!t.paused && !t.running;
const clockSpan = t => `<span data-clock="${esc(t.end)}" data-paused="${clockPaused(t) ? esc(t.paused) : ""}">${clockText(t.end, clockPaused(t) ? t.paused : "")}</span>`;
// The event's place and state in one line under its title.
function renderEvent(app, q) {
  const m = EV.model, ev = m.event, T = C.titleOf(ev), fin = finished(ev);
  const lp = fin ? null : load("/pairs", 60, async () => lastPairs(await getJSON("/pairs")));
  LAST = ready(lp) ? lp : new Map();
  if (!EV.partial) {
    loadSiblings(m); loadPk(m); scheduleOdds();
    if (fin && EV.deckState === "idle" && deckCover(m).read) loadDecks({ quiet: true });
  }
  if (!pollTimer && !fin) startPolling(); // back from a page that stopped it
  let t = q.get("t") || "overview";
  // Old links: Matchups and Decks were tabs of their own before they moved under Meta.
  const legacyView = { matchups: "mx", decks: "cards" }[t];
  if (legacyView) t = "meta";
  // A link straight to Decklists waits there while Packs.Ink's own lists are looked up.
  const tabs = navTabs(m), tab = tabs.some(x => x[0] === t) || t === "weekend" || (t === "lists" && listsPending()) ? t : "overview";
  const st = statusLine(m), r = st.r;
  const early = signedUp(EV.data), players = early ? early.length : (EV.data.regs || []).length || ev.starting || m.standings.length;
  const mine = mineList().filter(f => m.players.has(f.uid)).length;
  document.title = `${T.full} — Packs.Ink`;
  app.innerHTML = `<header class="lv-head"><div class="lv-head-r"><div><h1>${esc(T.full)}</h1>
      <p class="lv-lede">${[esc(fmtDate(String(ev.start || "").slice(0, 10))), esc(C.placeOf(ev).text), T.stop || !ev.store ? "" : ev.store.id && ev.store.name ? `<a href="/stores?sid=${ev.store.id}">${esc(ev.store.name)}</a>` : esc(ev.store.name), esc(ev.format || ""), early ? `${fmtN(players)} signed up` : players ? plural(players, "player") : ""].filter(Boolean).join(" · ")}</p>
      <p class="lv-lede${fin ? " lv-hide-s" : ""}">${st.live ? `<span class="lv-dot"></span> ` : ""}<b>${esc(st.text)}</b>${r && r.total && !fin ? ` · ${fmtN(r.reported)} of ${fmtN(r.total)} tables reported` : ""}${fin ? "" : ` · <span class="lv-muted">updated <span data-ago="${esc(EV.data.fetched)}">${esc(ago(EV.data.fetched))}</span></span>`}${EV.data.replay ? ` <span class="lv-pill gold">replay</span>` : ""}</p>
      ${st.idle ? `<p class="lv-note">Nothing has been reported since ${esc(fmtDate(st.idle, ev.tz))}, ${esc(fmtTime(st.idle, ev.tz))}. The store may have finished without closing the event.</p>` : ""}
      ${EV.error ? `<div class="lv-err">${esc(EV.error)}</div>` : ""}</div>
      ${st.idle || (tab === "overview" && st.live && !EV.partial) ? "" : clockHtml(ev)}
      <div class="lv-acts">${eventOver(ev) ? "" : `<button class="lv-b ${isPinned(ev.id) ? "on" : ""}" data-act="pin" aria-pressed="${isPinned(ev.id)}">${glyph("pin")} ${isPinned(ev.id) ? "Pinned" : "Pin"}</button>`}<button class="lv-b" data-act="copy">Copy link</button>${early ? "" : `<button class="lv-b lv-hide-s" data-act="csv">Download standings</button>`}<a class="lv-b" href="https://tcg.ravensburgerplay.com/events/${ev.id}" target="_blank" rel="noopener">Play Hub ${glyph("ext", "0.85em")}</a></div></div>
    ${r && r.total && st.live ? `<div class="lv-prog"><i style="width:${(r.reported / r.total * 100).toFixed(1)}%"></i></div>` : ""}
    ${weekendLinks(m, tab)}
    <nav class="lv-tabs" aria-label="Event sections">${tabs.map(([k, l]) => `<a href="${href({ e: ev.id, t: k === "overview" ? null : k, cut: q.get("cut") })}" class="${k === tab ? "on" : ""}" ${k === tab ? 'aria-current="page"' : ""} data-keep>${l}${k === "follow" && mine ? ` <span class="ct">${mine}</span>` : ""}</a>`).join("")}</nav></header>
  <div id="tab">${EV.partial ? firstLook(tab === "overview" || tab === "standings" ? 16 : 0) : TAB_RENDER[tab](m, q, legacyView)}</div>`;
  for (const [sel, set] of [["#liDeck", v => go({ ...cur(), dk: v || null }, { replace: true, keepScroll: true })], ["#liRec", v => { STATE.liRec = v; STATE.liShow = 50; rerender(); }]]) { const el = $(sel); if (el) el.addEventListener("change", () => set(el.value)); }
  for (const stp of app.querySelectorAll(".lv-mx")) if (stp.scrollWidth > stp.parentNode.clientWidth) stp.parentNode.tabIndex = 0;
  const p = Number(q.get("p")), k = q.get("k");
  if (p && m.players.has(p)) showPlayer(p);
  else if (k && !EV.partial) showDeck(k, q.get("kb") === "arch" ? "arch" : "pair");
  else dropPop();
}
const TAB_RENDER = { lists: (m, q) => listsTab(m, q), overview: (m, q) => overview(m, q), pairings: (m, q) => pairings(m, q), follow: m => followTab(m), standings: (m, q) => standingsTab(m, q), meta: (m, q, l) => metaTab(m, q, l), top: m => top(m), weekend: m => weekendView(m) };
// Matchups and Decks live under Meta; Top cut only when there is one. Before round 1 there is
// nothing to pair, rank or count.
function navTabs(m) {
  const early = signedUp(EV.data);
  return [["overview", "Overview"], ["pairings", "Pairings"], ["standings", "Standings"], ["lists", "Decklists"], ["meta", "Meta"], ["top", C.isLcq(m.event) ? "Brackets" : "Top cut"], ["follow", "My players"]]
    .filter(([k]) => !(early && /^(pairings|standings|meta)$/.test(k)) && (k === "lists" ? hasLists(m) || loosePk(m).length : k !== "top" || m.cutRounds.length || (m.cutSize && swissOver(m))));
}
// While the rounds load (a big event has 15+), the roster already carries the final places.
function firstLook(n) {
  const rows = (C.isLcq(EV.data.event) ? [] : EV.data.regs || []).filter(r => r[7] > 0).sort((a, b) => a[7] - b[7]).slice(0, n);
  return `${rows.length ? `<section class="lv-card"><h2>${EV.data.event.phases.some(p => p.type === "cut") ? "Standings" : "Final standings"}</h2><table class="lv-t"><tbody>${rows.map(r => `<tr class="tap ${isMine(r[0]) ? "me" : ""}" data-player="${r[0]}"><td class="n rk">${r[7]}</td><td class="lv-pl"><span class="lv-nm"><b>${esc(r[1])}</b></span></td><td class="n">${r[3]}-${r[4]}${r[5] ? "-" + r[5] : ""}</td></tr>`).join("")}</tbody></table></section>` : ""}
    <div class="lv-load">Loading every round…</div>`;
}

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
      EV.pk = t ? { t, byUid: matchPlayers(regs.map(r => ({ uid: r[0], name: r[1], place: r[7] })), t.rows) } : "none";
      if (t && EV.pk.byUid.size) {
        EV.model = build();
        if (EV.deckState === "done") EV.deckState = "idle"; // ours may add lists the first pass didn't know
      }
      rerender();
    })
    .catch(() => { if (EV.id === id) { EV.pk = "none"; rerender(); } });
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
  if (d === "loading" || d == null) return `<div class="lv-card"><h2>What was winning before this event</h2><div class="lv-load">Loading…</div></div>`;
  if (d === "none" || !d.top8) return "";
  const here = new Map(), field = t.known || 1;
  for (const r of t.rows) { const k = r.key.split("|")[0]; here.set(k, (here.get(k) || 0) + r.players); }
  const rows = d.pairs.slice(0, 12);
  const max = Math.max(...rows.map(r => r.share));
  return `<div class="lv-card"><h2>What was winning before this event<span class="lv-hs">results from ${esc(fmtRange(d.from, dayBefore(d.before)))}</span></h2>
    <div class="lv-tw"><table class="lv-t"><thead><tr><th>Ink pair</th><th style="min-width:60px">Top 8 share</th><th class="n" title="Change in Top 8 share, last 3 weeks vs the 3 before (points)">Trend</th><th class="n lv-hide-s">Wins</th><th class="n lv-hide-s" title="Top 8 share ÷ field share, from the events that list their whole field">Conversion</th><th class="n">Here</th></tr></thead>
    <tbody>${rows.map(r => {
      const h = here.get(r.key) || 0;
      return `<tr${h ? ` class="tap" data-deck="${esc(r.key)}" data-by="pair"` : ""}><td><span class="lv-pair">${inks(r.key)} ${esc(E.pairLabel(r.key))}</span></td>
        <td><div class="lv-bar"><i style="width:${(r.share / max * 100).toFixed(1)}%;background:${INK_COLOR[r.key.split("-")[0]] || "var(--accent)"}"></i></div><span class="lv-sub">${pct(r.share, 1)} · ${r.top8}</span></td>
        <td class="n">${trendArrow(r.trend)}</td><td class="n lv-hide-s">${r.wins || ""}</td>
        <td class="n lv-hide-s ${r.conv == null ? "lv-muted" : r.conv >= 1.15 ? "lv-w" : r.conv < 0.85 ? "lv-l" : ""}">${r.conv == null ? "–" : r.conv.toFixed(2) + "×"}</td>
        <td class="n">${h ? pct(h / field, 1) : "–"}</td></tr>`;
    }).join("")}</tbody></table></div>
    <div class="lv-note">${fmtN(d.top8)} Top 8 finishes from ${fmtN(d.events)} ${esc(d.f === "infinity" ? "Infinity" : "Core")} events on the Packs.Ink Tournaments page in the ${d.weeks} weeks before this event. Trend: Top 8 share in the last 3 weeks minus the 3 before, in points.<span class="lv-hide-s"> Conversion: Top 8 share ÷ field share, from the ${d.fullEvents} event${d.fullEvents === 1 ? "" : "s"} listing the whole field (${fmtN(d.fieldPlayers)} players), shown when a pair had 20+ players there.</span> Here: this event's field share.</div></div>`;
}
// The rest of the weekend. A tour stop's main events come from live/circuit.mjs at once; its
// side events (and a store's other events) from the Play Hub, a second or two later.
const isMainish = x => /main event|\bccq\b|championship qualifier/i.test(x.name || "");
function weekendLinks(m, tab) {
  const ev = m.event, stop = C.stopOf(ev), sib = Array.isArray(EV.siblings) ? EV.siblings : [];
  const live = x => x.status === "inProgress" && isRunning(x);
  const mains = stop ? Object.keys(stop.ev).map(id => ({ id: Number(id), title: C.titleOf({ id: Number(id), start: stop.from }).title }))
    : [...sib.filter(isMainish), ev].filter(x => x === ev ? isMainish(ev) : true).map(x => ({ id: x.id, title: C.titleOf(x).title }));
  const ids = new Set(mains.map(x => x.id)), sides = sib.filter(x => !ids.has(x.id));
  if (mains.length + sides.length < 2 && !sides.length) return "";
  return `<div class="lv-chips" style="margin-top:12px">${mains.length > 1 || (mains.length && sides.length) || (mains.length && !ids.has(ev.id)) ? mains.map(x => `<a class="lv-b ${x.id === ev.id && tab !== "weekend" ? "on" : ""}" href="${href({ e: x.id })}">${sib.some(s => s.id === x.id && live(s)) ? `<span class="lv-dot"></span>` : ""}${esc(x.title)}</a>`).join("") : ""}
    ${sides.length ? `<a class="lv-b ${tab === "weekend" ? "on" : ""}" href="${href({ e: ev.id, t: "weekend" })}">${sides.some(live) ? `<span class="lv-dot"></span>` : ""}${stop ? "Side events" : "Same store"} (${sides.length})</a>` : ""}</div>`;
}

const STATE = { ovQ: "", aliveShow: 8, fwQ: "", fwG: "all", stQ: "", stShow: 100, prQ: "", prShow: 120, by: store.get("by", "arch"), mxMin: 12, cdQ: "", cdSort: "decks", cdShow: 60,
  seasonQ: "", seasonShow: 25, seasonSort: "rank", seasonDir: 1, seasonKind: "all", seasonEv: 12, plSeason: 0, plAw: innerWidth <= 640 ? 9 : 16, plLi: 5, plCir: 15, plSc: 5, plUp: 6, plOther: false,
  mCut: "bo3-all", mSort: "ev", mSrc: "", mDeck: "", mAll: 0, dkFin: 10, dkAll: 0, evAhead: 8, near: null, nearBusy: false, qlQ: "", qlShow: 50, qlEv: 10, dkSort: "best", hubEv: 0, boAll: 0,
  liQ: "", liRec: "", liShow: 50, dkQ: "", cmpDiff: 0, suQ: "", suShow: 40 };
function downloadCsv(m) {
  const rows = C.isLcq(m.event) ? [["player", "finish", "w", "l"], ...podOrder(m).map(x => [x.p.name, x.text, x.w, x.l])] : [["rank", "player", "ink_pair", "archetype", "w", "l", "d", "points", "omw", "gw", "ogw", "dropped"]];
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
function day2State(m, p) {
  const d2 = E.day2Rule(m);
  if (!d2) return null;
  const s = playerStats(m, p.uid);
  if (p.hist.some(h => h.type === "swiss" && h.phase > 1)) return "in";
  const first = m.swissRounds[d2.afterRound]; // Day 2 is paired: no seat in it is out, whatever the record
  if (first && first.matches && first.matches.length) return "out";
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
    if (d2s === "in") rings.push(`<span class="lv-pill green">In Day 2</span>`);
    else if (d2s === "out") rings.push(`<span class="lv-pill">Missed Day 2</span>`);
    else rings.push(ring(d2P, "Day 2", { sub: "two losses at most" }));
  }
  if (!swissOver(m) && od && !(d2s === "out")) rings.push(ring(cutP ?? 0, `Top ${od.cut}`));
  if (swissOver(m) && s) {
    const cut = m.cutSize || currentTarget();
    const run = cutOn(m) ? cutState(m).get(p.uid) : null;
    rings.push(run ? `<span class="lv-pill ${run.cls || ""}">${esc(run.text)} · seed ${s.rank}</span>`
      : s.rank <= (cut || 0) ? `<span class="lv-pill gold">Top ${cut} · #${s.rank}</span>` : `<span class="lv-pill">#${s.rank} after Swiss</span>`);
  }
  const strip = p.hist.map(h => `<span class="${h.res}" data-tip="${esc(`${roundLabel(m, h.g)}: ${resText(h)}${h.oppName ? "\nv " + h.oppName : ""}`)}">${h.res === "P" ? "•" : h.res === "B" ? "B" : h.res}</span>`).join("");
  return `<div class="lv-tile ${now ? "now" : ""}" data-player="${p.uid}">
    <div class="lv-tile-h"><span style="min-width:0;flex:1">${pname(p.uid, p.name, p.pair, { tap: false })}
      <div class="lv-sub">${esc([p.archetype ? archKeyLabel(`${p.pair}|${p.archetype}`) : E.pairLabel(p.pair), s ? `${E.recordStr(s)} · ${s.pts} pts · #${s.rank}` : podLine(m, p) || "Registered"].filter(Boolean).join(" · "))}${p.dropped ? " · dropped" : ""}</div></span></div>
    <div class="lv-tile-m">${now ? `<span class="lv-pill gold">${last.table != null ? `Table ${last.table}` : "Paired"}</span> ${esc(rl)} vs <b>${esc(last.oppName || "?")}</b> ${inks(last.oppPair)}`
      : last ? `${esc(rl)}: <span class="${resClass(last.res)}">${esc(resText(last))}</span>${last.oppName ? ` vs ${esc(last.oppName)}` : ""}` : `<span class="lv-muted">Round 1 pairing shows here when it's posted.</span>`}</div>
    ${rings.length ? `<div class="lv-rings">${rings.join("")}</div>` : ""}
    ${p.hist.length ? `<div class="lv-strip">${strip}</div>` : ""}
  </div>`;
}

function championLine(m) {
  const champ = E.champion(m), cp = champ != null ? m.players.get(champ) : null;
  if (!cp) return "";
  const s = playerStats(m, champ), run = cutState(m).get(champ);
  return `<section class="lv-card lv-champ" data-player="${champ}"><span class="cup">${glyph("trophy", "1em", "Winner")}</span><div class="grow"><div class="n">${esc(cp.name)}</div>
    <div class="lv-sub">${cp.pair || pkPair(champ) ? `Won it with ${inks(cp.pair || pkPair(champ))} ${esc(deckOf(cp))}` : "Won it"}${s ? ` · ${esc(E.recordStr(s))} in the Swiss` : ""}${run ? `, ${run.wins}-0 in the cut` : ""}</div></div></section>`;
}
/** What the store wrote about an event, from the site's own copy of the listing. */
const aboutOf = id => (SB ? load(`about:${id}`, 60, async () => {
  const { data, error } = await SB.from("lorcana_events").select("description").eq("event_id", id).maybeSingle();
  if (error) throw error;
  return { text: (data && data.description) || "" };
}) : null);
/** Before round 1 there is nothing to rank: who is coming, and what you need to get there. */
function beforeStart(m, on) {
  for (const r of on) NAMES.set(r[0], r[1]);
  const ev = m.event, b = boardOf(NOW_SEASON()), elo = new Map(ready(b) ? b.rows.map(r => [r.uid, r.score]) : []), about = aboutOf(ev.id);
  const qq = STATE.suQ.trim().toLowerCase(), mine = mineList().map(f => m.players.get(f.uid)).filter(Boolean);
  const rows = on.map(r => ({ uid: r[0], name: r[1] || "Player", elo: elo.get(r[0]) })).filter(r => !qq || r.name.toLowerCase().includes(qq))
    .sort((a, z) => isMine(z.uid) - isMine(a.uid) || (z.elo || 0) - (a.elo || 0) || a.name.localeCompare(z.name));
  const where = ev.address.replace(/\s*\n\s*/g, ", "), cost = ev.cost_cents == null ? "" : ev.cost_cents === 0 ? "Free" : new Intl.NumberFormat("en-US", { style: "currency", currency: ev.currency || "USD" }).format(ev.cost_cents / 100);
  const over = dayPast(ev), left = ev.capacity && !over ? ev.capacity - on.length : null;
  const aside = `${ready(about) && about.text ? `<section class="lv-card"><h2>From the store</h2><p style="white-space:pre-line;overflow-wrap:anywhere;margin:0">${esc(about.text)}</p></section>` : ""}
      ${mine.length ? `<section class="lv-card"><h2>Your players here<span class="lv-hs"><a href="${href({ e: ev.id, t: "follow" })}">Manage ›</a></span></h2><ul class="lv-list">${mine.map(p => `<li class="tap" data-player="${p.uid}">${who(p.uid, p.name, "")}</li>`).join("")}</ul></section>` : ""}`.trim();
  return `<section class="lv-card"><div class="lv-kpis">
      ${kpi("Signed up", fmtN(on.length), ev.capacity ? `${fmtN(ev.capacity)} spots${left == null ? "" : left > 0 ? `, ${fmtN(left)} left` : ", full"}` : "")}
      ${kpi(over ? "Date" : Date.parse(ev.start) < Date.now() ? "Started" : "Starts", esc(fmtTime(ev.start, ev.tz)), esc(fmtDate(ev.start, ev.tz)))}
      ${cost ? kpi("Entry", esc(cost)) : ""}</div>
    ${where ? `<p class="lv-note">${esc(where)} · <a href="https://www.google.com/maps/dir/?api=1&destination=${ev.lat != null ? `${ev.lat},${ev.lng}` : encodeURIComponent(where)}" target="_blank" rel="noopener">Directions</a></p>` : ""}</section>
  <div${aside ? ' class="lv-grid wide-l"' : ""}><div><section class="lv-card"><h2>${over ? "Who signed up" : "Who's signed up"}<span class="lv-hs">${fmtN(on.length)}</span></h2>
      ${on.length > 12 ? `<input class="lv-input lv-su-q" id="suQ" type="search" autocomplete="off" placeholder="Find a player" value="${esc(STATE.suQ)}" aria-label="Find a player on the sign-up list">` : ""}
      ${fadedNote(rows)}${rows.length ? `<ul class="lv-list lv-su">${rows.slice(0, STATE.suShow).map(r => `<li class="${isMine(r.uid) ? "me" : ""}">${r.uid ? `<a class="lv-li" href="${href({ player: r.uid })}">${who(r.uid, r.name, "")}</a>` : who(null, r.name, "")}${r.elo ? `<b>${Math.round(r.elo)}</b>` : ""}</li>`).join("")}</ul>${rows.length > STATE.suShow ? `<button class="lv-b" style="margin-top:12px" data-set="suShow=5000">Show all ${fmtN(rows.length)}</button>` : ""}`
        : `<div class="lv-empty">${on.length ? "Nobody by that name is signed up." : over ? "Nobody signed up." : "Nobody has signed up yet."}</div>`}
      <p class="lv-note">From the Play Hub${over ? "" : ", checked again while this page is open"}. Walk-ins aren't on it.${rows.some(r => r.elo) ? " The number is Season Elo, for players with a match at a circuit event this season." : ""}</p></section></div>
    ${aside && `<div>${aside}</div>`}</div>`;
}
function overview(m) {
  const early = signedUp(EV.data);
  if (early) return beforeStart(m, early);
  const od = oddsNow(), st = m.standings, fin = finished(m.event) || E.champion(m) != null;
  const mine = mineList().map(f => m.players.get(f.uid)).filter(Boolean);
  const field = st.filter(s => !m.players.get(s.uid).noShow).length, noShows = st.length - field;
  const und = E.undefeated(m), { list } = cutTargets(m), target = currentTarget(), line = E.cutLine(st, target);
  const d2 = E.day2Rule(m), buckets = E.recordBuckets(m), bmax = Math.max(1, ...buckets.map(b => b.n)), now = m.current, swissDone = swissOver(m);
  const known = E.metaTable(m, "pair"), thin = known.known < known.field / 2; // "100%" of one known deck says nothing
  const by = byOf(m), pairs = thin ? [] : E.metaTable(m, by).rows.filter(r => r.key).slice(0, by === "arch" ? 12 : 8), pmax = Math.max(0.001, ...pairs.map(r => r.share));
  const day2 = d2 ? [...m.players.values()].filter(p => !p.noShow && p.hist.length && day2State(m, p) === "in").length : 0;
  // The race for the cut: only while there is one.
  let race = "";
  if (!swissDone && target && st.length > target) {
    const recAt = line ? st[target - 1] : null;
    const projected = od && od.line.length ? od.line.slice(0, 3).map(([pts, p]) => `<b>${pts}</b> points <span class="lv-muted">(${pctOdds(p)})</span>`).join(" · ") : "";
    const bubble = od ? st.map(s => ({ s, p: od.odds.get(s.uid) ?? 0 })).filter(x => x.p > 0.04 && x.p < 0.96).sort((a, b) => b.p - a.p).slice(0, 12) : [];
    race = `<section class="lv-card"><h2>Race for the Top ${target}<span class="lv-sp"></span>
      <span class="lv-chips">${list.map(c => `<button class="lv-b ${c === target ? "on" : ""}" data-cut="${c}">Top ${c}</button>`).join("")}</span></h2>
      ${line && line.line > 0 ? `<div>The line is at <b>${line.line} points</b> (${esc(E.recordStr(recAt))}): ${line.above} above it, ${line.on} on it for ${plural(line.spotsOnLine, "spot")}.</div>` : ""}
      ${od ? `<div style="margin-top:6px">Likely final line: ${projected || "–"}</div>` : EV.oddsFailed ? `<p class="lv-note">The odds couldn't be worked out in this browser just now.</p>` : `<div class="lv-load">Simulating the rest of the Swiss…</div>`}
      ${bubble.length ? `<h3 class="lv-h3">On the bubble</h3><table class="lv-t"><tbody>${bubble.map(({ s, p }) => {
        const pl = m.players.get(s.uid);
        return `<tr class="tap ${isMine(s.uid) ? "me" : ""}" data-player="${s.uid}"><td class="n rk">${s.rank}</td><td class="lv-pl">${who(s.uid, pl.name, pl.pair)}</td><td class="n">${esc(E.recordStr(s))}</td><td class="n"><b>${pctOdds(p)}</b></td></tr>`;
      }).join("")}</tbody></table>` : ""}
      ${od ? `<p class="lv-note">From ${od.sims} simulated finishes: real pairings where posted, then players paired by points, every match a coin flip with draws at this event's rate (${pct(od.drawRate, 1)}).${d2 ? " Day 2 needs two losses or draws at most." : ""}</p>` : ""}</section>`;
  }
  // Invites: the usual DLC rules, labelled as such.
  let invites = "";
  if (C.kindOf(m.event) === "DLC" && d2) {
    const ties = m.cutSize === 8, n = ties ? 32 : 8, ln = E.cutLine(st, n), count = ln ? (ties ? ln.above + ln.on : n) : null;
    invites = `<section class="lv-card"><h2>Championship invites</h2><div>${ties ? "The Top 32 after the Swiss, plus everyone tied on points with 32nd" : "The Top 8 after the Swiss, no ties"}${swissDone && ln ? `: <b>${count} players</b>, down to ${ln.line} points.` : ". The count fills in when the last Swiss round ends."}</div>
      <p class="lv-note">The usual rule for this kind of main event; the official event page has the final word.</p></section>`;
  }
  const running = !fin && now && now.matches && now.matches.length ? now : null; // the round on the tables
  const undKnown = und.some(s => m.players.get(s.uid).pair), undCard = !fin && und.length && (und.length <= 24 || undKnown);
  const top = !thin && known.rows.find(r => r.key); // always the pair: named decks trickle in and would flip it
  const yours = mine.length ? `<section class="lv-card"><h2>${mine.length === 1 && isMe(mine[0].uid) ? "You" : "Your players"}<span class="lv-hs"><a href="${href({ e: m.event.id, t: "follow" })}">Manage ›</a></span></h2><div class="lv-tiles">${mine.map(p => tile(m, p, od)).join("")}</div></section>` : "";
  if (C.isLcq(m.event)) return yours + podWinners(m);
  const pairsCard = `${pairs.length ? `<section class="lv-card"><h2>${by === "arch" ? "Archetypes" : "Ink pairs"}<span class="lv-sp"></span>${byToggle(m)}</h2><table class="lv-t"><thead><tr><th>${by === "arch" ? "Archetype" : "Ink pair"}</th><th>Share</th><th class="n">Win %</th></tr></thead><tbody>${pairs.map(r => `<tr class="tap" data-deck="${esc(r.key)}" data-by="${by}"><td><span class="lv-pair">${inks(r.key.split("|")[0])} <span>${esc(keyLabel(r.key, by)).replace("/", "/<wbr>")}</span></span></td>
        <td style="width:30%"><div class="lv-bar"><i style="width:${(r.share / pmax * 100).toFixed(1)}%;background:${INK_COLOR[r.key.split(/[-|]/)[0]] || "var(--accent)"}"></i></div><span class="lv-sub">${pct(r.share, 1)} · ${fmtN(r.players)}</span></td><td class="n">${r.n ? pct(r.wr, 1) : "–"}</td></tr>`).join("")}</tbody></table>
        <a class="lv-b" style="margin-top:12px" href="${href({ e: m.event.id, t: "meta" })}">All of them, with matchups ›</a></section>` : ""}`, records = `${st.length ? `<section class="lv-card"><h2>Records${fin || !now ? "" : " so far"}</h2><div class="lv-hist">${buckets.map(b => `<div><em>${fmtN(b.n)}</em><i style="--h:${(b.n / bmax).toFixed(3)}"></i><span>${b.losses === 4 ? "4+ losses" : plural(b.losses, "loss", "losses")}</span></div>`).join("")}</div>
        <p class="lv-note">Draws don't count as losses here. Players who left early are left out${d2 ? "; those who missed Day 2 are counted" : ""}.</p></section>` : ""}`;
  return `${championLine(m)}
  ${yours}
  <section class="lv-card"><div class="lv-kpis">
    ${running ? roundKpis(m, running) : ""}
    ${kpi("Played", fmtN(field), noShows ? plural(noShows, "no-show") : "")}
    ${running ? "" : fin ? kpi("Rounds", `${m.swissRounds.length} <small>Swiss</small>`, m.cutSize ? `then a Top ${m.cutSize}` : "no top cut") : kpi("Round", now ? esc(roundLabel(m, now.g).replace("Round ", "")) : "–", m.swissPlanned ? `${m.swissPlanned} Swiss${m.cutSize ? `, then a Top ${m.cutSize}` : ""}` : "")}
    ${d2 && fin ? kpi("Played Day 2", fmtN(day2), `${pct(day2 / Math.max(1, field), 1)} of the field`) : ""}
    ${fin || undCard ? "" : kpi("Undefeated", fmtN(und.length), swissDone ? "in Swiss, draws allowed" : "draws allowed")}
    ${top && (fin || m.lastCompleteSwiss) ? kpi("Most played", `<span class="lv-pair">${inks(top.key.split("|")[0], true)} ${pct(top.share)}</span>`, esc(E.pairLabel(top.key))) : ""}</div></section>
  ${running ? roundCard(m, running) : ""}
  <div class="lv-grid">
    <div><section class="lv-card"><h2>${m.cutMissing ? "Standings after the Swiss" : fin ? "Final standings" : "Standings now"}<span class="lv-hs"><a href="${href({ e: m.event.id, t: "standings" })}">All ${fmtN(st.length)} ›</a></span></h2>${st.length ? `<input class="lv-input" id="ovQ" type="search" autocomplete="off" placeholder="Find a player in these standings" value="${esc(STATE.ovQ)}" aria-label="Find a player in these standings">${fadedNote(st.slice(0, fin ? 16 : 10).map(s => m.players.get(s.uid)))}` : ""}${miniStandings(m, fin ? 16 : 10)}${cutSource(m) ? `<p class="lv-note">${cutSource(m)}</p>` : ""}</section>
      ${race ? records + pairsCard : ""}</div>
    <div>${fin || m.lastCompleteSwiss ? bestCard(m) : ""}
      ${race}
      ${invites}
      ${!fin && d2 ? day2Card(m, d2, od) : ""}
      ${undCard ? (und.length <= 24 ? `<section class="lv-card"><h2>Undefeated${swissDone ? " in Swiss" : ""}<span class="lv-hs">${und.length}, draws allowed</span></h2><ul class="lv-list">${und.map(s => { const p = m.players.get(s.uid); return `<li class="tap" data-player="${s.uid}">${who(s.uid, p.name, p.pair)}<b>${esc(E.recordStr(s))}</b></li>`; }).join("")}</ul></section>` : undefeatedPairs(m, und)) : ""}
      ${race ? "" : pairsCard + records}</div>
  </div>`;
}
/** The round being played: how far along it is, and the clock while tables are still out. */
function roundKpis(m, r) {
  const ev = m.event, t = ev.timer || {}, idle = idleSince(ev), out = r.total - r.reported, name = roundLabel(m, r.g);
  return `${out > 0 && t.end && !idle ? kpi("Time left", `<span class="lv-clock">${clockSpan(t)}</span>`, clockPaused(t) ? "clock paused" : "on the round clock") : ""}
    ${kpi("Round", `${esc(name.replace("Round ", ""))}${r.type === "swiss" && m.swissPlanned ? ` <small>of ${m.swissPlanned}</small>` : ""}`, m.cutSize && r.type === "swiss" ? `then a Top ${m.cutSize}` : "")}
    ${kpi("Results in", `${fmtN(r.reported)} <small>of ${fmtN(r.total)}</small>`, out > 0 ? `${plural(out, "table")} ${idle ? "not reported" : "still playing"}` : "round over")}`;
}
function roundCard(m, r) {
  const rows = tablesOf(r), n = rows.length > 16 ? 12 : rows.length;
  return `<section class="lv-card"><h2>${esc(roundLabel(m, r.g))}${r.type === "cut" ? "" : r.reported >= r.total ? " results" : " tables"}<span class="lv-hs"><a href="${href({ e: m.event.id, t: "pairings" })}">${n < rows.length ? `All ${fmtN(rows.length)}` : "Every round"} ›</a></span></h2>
    ${fadedNote(playersAt(m, rows.slice(0, n)))}<div class="lv-prs lv-prs2${n < rows.length ? " lv-prs-top" : ""}">${tableRows(m, r, rows.slice(0, n))}</div></section>`;
}
function day2Card(m, d2, od) {
  const d1Rounds = m.swissRounds.slice(0, d2.afterRound);
  const d1Done = d1Rounds.length >= d2.afterRound && d1Rounds.every(r => r.status === "COMPLETE");
  const ps = [...m.players.values()].filter(p => !p.noShow && p.hist.length);
  const alive = ps.filter(p => day2State(m, p) === "alive" || day2State(m, p) === "in").length;
  const exp = od && od.day2 ? [...od.day2.values()].reduce((a, b) => a + b, 0) : null;
  return `<div class="lv-card"><h2>Day 2</h2>
    <div>${d1Done ? `<b>${fmtN(alive)}</b> made Day 2 (${pct(alive / Math.max(1, ps.length), 1)} of the field).`
      : `<b>${fmtN(alive)}</b> still alive.${exp != null ? ` About <b>${fmtN(Math.round(exp))}</b> expected to make it.` : ""}`}</div>
    <div class="lv-note">Needs at most ${d2.maxLosses} losses or draws after round ${d2.afterRound}. A draw counts against you: 5-2-1 is out, 6-2 is in.</div></div>`;
}
function undefeatedPairs(m, und) {
  const c = new Map();
  for (const s of und) { const p = m.players.get(s.uid); c.set(p.pair || "", (c.get(p.pair || "") || 0) + 1); }
  const rows = [...c].sort((a, b) => b[1] - a[1]);
  return `<div class="lv-card"><h2>Undefeated<span class="lv-hs">${und.length}, draws allowed</span></h2><ul class="lv-list">${rows.map(([k, n]) => `<li>${k ? `<span class="lv-pair">${inks(k)} ${esc(E.pairLabel(k))}</span>` : `<span class="lv-muted">Not posted</span>`}<span class="grow"></span><b>${n}</b></li>`).join("")}</ul></div>`;
}
/** The overview's standings; a name typed above them (#ovQ) searches the whole field. */
function miniStandings(m, n) {
  if (!m.standings.length) return `<div class="lv-empty">Standings start after round 1 results come in.</div>`;
  const cutStarted = cutOn(m), qq = STATE.ovQ.trim().toLowerCase();
  const stat = new Map(m.standings.map(s => [s.uid, s]));
  const runs = cutStarted ? cutState(m) : null;
  const rows = (cutStarted ? E.finalOrder(m).map(o => ({ s: stat.get(o.uid), place: o.place })) : m.standings.map(s => ({ s, place: s.rank }))).filter(x => x.s && (!qq || (m.players.get(x.s.uid).name || "").toLowerCase().includes(qq))).slice(0, n);
  if (!rows.length) return `<p class="lv-note">Nobody by that name played here.</p>`;
  return `<table class="lv-t lv-mini"><tbody>${rows.map(({ s, place }) => { const p = m.players.get(s.uid); const run = runs && runs.get(s.uid);
    return `<tr class="tap ${isMine(s.uid) ? "me" : ""}" data-player="${s.uid}"><td class="n rk">${place}</td><td class="lv-pl">${who(s.uid, p.name, p.pair, esc(run ? run.text : p.archetype || ""))}</td><td class="n">${esc(E.recordStr(s))}</td><td class="n lv-muted">${s.pts} pts</td></tr>`; }).join("")}</tbody></table>`;
}
// The best-placed player on each ink pair, and whether that can still change.
function bestPairs(m) {
  const cutStarted = cutOn(m);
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

// Best Ofs: the top finisher on each ink pair, by final placement (Zaven, 12/21).
function bestCard(m) {
  const st = C.stopOf(m.event), own = st && st.ev[m.event.id], main = own !== undefined && own !== null && st && !/qualif/i.test(own);
  const bp = bestPairs(m);
  if (bp.rows.length < 2) return "";
  return `<section class="lv-card"><h2>${main ? "Best Ofs" : "Best of each ink pair"}<span class="lv-hs">${bp.done ? "final" : "so far"}</span></h2><ul class="lv-list lv-best">${bp.rows.map(b => `<li class="tap ${isMine(b.uid) ? "me" : ""}" data-player="${b.uid}"><span class="pl">#${b.place}</span>${inks(b.pair)}
      <span class="grow"><b>${esc(b.name)}</b><span class="lv-sub">${esc(b.archetype ? archKeyLabel(`${b.pair}|${b.archetype}`) : E.pairLabel(b.pair))}${b.record ? ` · <span class="nb">${esc(b.record)}</span>` : ""}</span></span>${bp.done ? "" : `<span class="lv-pill ${b.state === "Locked" ? "" : "gold"}">${b.state}</span>`}${m.players.get(b.uid).deck ? `<span class="lv-b">Decklist ›</span>` : ""}</li>`).join("")}</ul>
    ${bp.done ? "" : `<p class="lv-note">Open: the Swiss isn't over.${m.cutSize ? " Top cut decides: two or more players on that pair made the cut." : ""}${bp.unknown ? ` ${fmtN(bp.unknown)} players without a known pair aren't counted.` : ""}</p>`}</section>`;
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
  const kmax = Math.max(...byKind.values()), over = all.every(x => state(x)[0] === "Final");
  return `<div class="lv-card"><div class="lv-kpis">
      <div class="lv-kpi"><div class="lv-kpi-l">Events</div><div class="lv-kpi-v">${all.length}</div><div class="lv-kpi-n">${esc(C.stopOf(ev) ? C.stopOf(ev).name : ev.store.name)}</div></div>
      ${over ? "" : `<div class="lv-kpi"><div class="lv-kpi-l">Live now</div><div class="lv-kpi-v">${liveN}</div><div class="lv-kpi-n">&nbsp;</div></div>`}
      <div class="lv-kpi"><div class="lv-kpi-l">Players</div><div class="lv-kpi-v">${fmtN(all.reduce((a, x) => a + (x.players > 1 ? x.players : 0), 0))}</div><div class="lv-kpi-n">entries across events</div></div>
    </div></div>
    <div class="lv-grid">
      <div>${[...byDay].map(([d, xs]) => `<div class="lv-card"><h2>${esc(d)}<span class="lv-hs">${plural(xs.length, "event")}</span></h2><ul class="lv-list">${xs.map(x => {
        const [s, c] = state(x);
        return `<li class="${x.self ? "me" : ""}"><a class="lv-li" href="${href({ e: x.id })}">
          <span class="lv-sub" style="width:62px;flex:none">${esc(fmtTime(x.start, ev.tz).replace(/\s[A-Z]{2,4}$/, ""))}</span>
          <span class="grow"><b>${esc(C.titleOf(x).title)}</b><span class="lv-sub">${esc([kind(x), x.players > 1 ? `${fmtN(x.players)} players` : ""].filter(Boolean).join(" · "))}</span></span>
          ${over ? "" : `<span class="lv-pill ${c}">${s}</span>`}</a></li>`;
      }).join("")}</ul></div>`).join("")}</div>
      <div><div class="lv-card"><h2>By format</h2>${[...byKind].sort((a, b) => b[1] - a[1]).map(([k, n]) => `<div class="lv-row" style="margin:9px 0"><span style="width:76px">${k}</span><div class="lv-bar" style="flex:1"><i style="width:${(n / kmax * 100).toFixed(0)}%"></i></div><b style="width:28px;text-align:right">${n}</b></div>`).join("")}
        <div class="lv-note">From the Play Hub's event list for ${esc(ev.store.name)}, two days either side.</div></div></div>
    </div>`;
}

// Meta, with its three views: the field, the matchup grid, and card-level stats from the lists.
function metaTab(m, q, legacy) {
  const v = legacy || q.get("v") || "field";
  const lists = hasLists(m) || (!finished(m.event) && m.event.phases.some(p => p.lists_shown));
  const views = [["field", "Field"], ["mx", "Matchups"], ...(lists ? [["cards", "Cards"]] : [])];
  const cv = views.some(x => x[0] === v) ? v : "field";
  return `<nav class="lv-chips" style="margin:0 0 12px" aria-label="Meta views">${views.map(([k, l]) => `<a href="${href({ e: m.event.id, t: "meta", v: k === "field" ? null : k, cut: Q().get("cut") })}" class="lv-b ${k === cv ? "on" : ""}" data-keep>${l}</a>`).join("")}</nav>
    ${cv === "mx" ? matchups(m) : cv === "cards" ? decks(m) : meta(m)}`;
}

// ---------- round stepper ----------
// Rounds as a row of numbers: Swiss 1..N (a "Day 2" marker where it starts), then the cut.
const cutShort = l => shortRound(l).replace(/^Top /, "T");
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
    if (!C.isLcq(m.event)) items.push(`<span class="day">Top ${m.cutSize || ""}</span>`);
    for (const r of m.cutRounds) items.push(link(r, cutShort(roundLabel(m, r.g)), roundLabel(m, r.g)));
  }
  if (final) items.push(`<a class="${selG == null ? "on" : "done"}" href="${href({ e: m.event.id, t: tab, cut: Q().get("cut") })}" data-keep>${finished(m.event) || E.champion(m) != null ? "Final" : "Top cut"}</a>`);
  return `<nav class="lv-step" aria-label="Rounds">${items.join("")}</nav>`;
}

// ---------- pairings ----------
/** A round's tables: yours first, then feature matches, then by table number (byes have none: last). */
function tablesOf(r) {
  return r.matches.map(mm => ({ mm, mine: isMine(mm[1]) || isMine(mm[4]) }))
    .sort((a, b) => (b.mine - a.mine) || ((b.mm[12] === "f") - (a.mm[12] === "f")) || ((a.mm[0] > 0 ? a.mm[0] : 1e9) - (b.mm[0] > 0 ? b.mm[0] : 1e9)));
}
const playersAt = (m, rows) => rows.flatMap(({ mm }) => [m.players.get(mm[1]), m.players.get(mm[4])]).filter(Boolean);
function tableRows(m, r, rows) {
  const before = E.standings(m, { through: r.g - 1 });
  const rec = new Map(before.map(s => [s.uid, s]));
  const pl = uid => m.players.get(uid);
  const recOf = uid => { if (C.isLcq(m.event)) { const h = (pl(uid) ? pl(uid).hist : []).filter(x => x.g < r.g); return h.length ? `${h.filter(x => x.res !== "L").length}-${h.filter(x => x.res === "L").length}` : ""; }
    const s = rec.get(uid); return s ? E.recordStr(s) : r.type === "swiss" && r.g === 1 ? "" : "0-0"; };
  const side = (uid, name, pair, won, cls) => uid == null ? `<span class="${cls} lv-muted">–</span>` :
    `<span class="p ${cls} ${won ? "win" : ""}" data-player="${uid}">${who(uid, name, pl(uid) ? pl(uid).pair || pair : pair, esc(recOf(uid)))}</span>`;
  const result = mm => {
    const [, , , , , , , res, gw, gl] = mm;
    if (res === "p") return `<span class="lv-muted">vs</span>`;
    if (res === "y") return `<span class="lv-w">Bye</span>`;
    if (res === "n") return `<span class="lv-l">No opp.</span>`;
    if (res === "x") return `<span class="lv-l">Double loss</span>`;
    if (res === "i") return `<span class="lv-d">ID</span>`;
    if (res === "d") return `<span class="lv-d">${gw}–${gl}</span>`;
    return res === "a" ? `${gw}–${gl}` : `${gl}–${gw}`; // written from the left player's side
  };
  return rows.map(({ mm, mine }) => `<div class="lv-pr ${mine ? "me" : ""}"><span class="tb">${mm[12] === "f" ? "★" : ""}${mm[0] > 0 ? mm[0] : ""}</span>
      ${side(mm[1], mm[2], mm[3], mm[7] === "a" || mm[7] === "y", "a")}<span class="rs">${result(mm)}</span>${side(mm[4], mm[5], mm[6], mm[7] === "b", "b")}</div>`).join("");
}
function pairings(m, q) {
  const paired = m.rounds.filter(r => r.matches && r.matches.length);
  if (!paired.length) return `<div class="lv-card"><div class="lv-empty">Round 1 pairings aren't posted yet. They show here the moment the Play Hub has them.</div></div>`;
  const g = Number(q.get("r")) || (m.current && m.current.matches ? m.current.g : paired[paired.length - 1].g);
  const r = m.rounds.find(x => x.g === g && x.matches && x.matches.length) || paired[paired.length - 1];
  const qq = STATE.prQ.trim().toLowerCase();
  let rows = tablesOf(r);
  if (qq) rows = rows.filter(({ mm }) => String(mm[0]) === qq || (mm[2] || "").toLowerCase().includes(qq) || (mm[5] || "").toLowerCase().includes(qq));
  const shown = rows.slice(0, STATE.prShow);
  return `${roundStepper(m, r.g, "pairings")}
  <div class="lv-card"><h2>${esc(roundLabel(m, r.g))}<span class="lv-hs">${r.status === "COMPLETE" ? plural(r.total, "table") : `${fmtN(r.reported)} of ${fmtN(r.total)} tables reported`} · ${r.type === "cut" && !C.isLcq(m.event) ? "Swiss records" : "records going into the round"}</span></h2>
    <div class="lv-row" style="margin-bottom:8px"><input class="lv-input" id="prQ" type="search" placeholder="Find a player or table number" value="${esc(STATE.prQ)}" aria-label="Search pairings"></div>
    ${rows.some(x => x.mm[12] === "f") ? `<div class="lv-sub" style="margin-bottom:4px">★ feature match</div>` : ""}
    ${fadedNote(playersAt(m, shown))}<div class="lv-prs">${tableRows(m, r, shown)}</div>
    ${!rows.length ? `<div class="lv-empty">No tables match.</div>` : ""}
    ${rows.length > shown.length ? `<button class="lv-b" style="margin-top:12px" data-set="prShow=${STATE.prShow + 200}">Show more (${rows.length - shown.length} left)</button>` : ""}
  </div>`;
}

// ---------- standings ----------
function standingsTab(m, q) {
  if (C.isLcq(m.event)) return podStandings(m);
  if (!m.standings.length) return `<div class="lv-card"><div class="lv-empty">Standings start after round 1 results come in.</div></div>`;
  const swissG = m.swissRounds.filter(r => r.matches && r.matches.length).map(r => r.g);
  const latest = swissG[swissG.length - 1];
  const cutStarted = cutOn(m);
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
  if (qq) rows = rows.filter(({ s }) => { const p = m.players.get(s.uid); return (p.name || "").toLowerCase().includes(qq) || saysDeck(qq, p.pair, [p.archetype]); });
  const shown = rows.slice(0, STATE.stShow);
  const showOdds = od && !swissOver(m);
  const d1Open = !past && d2 && !m.swissRounds.slice(0, d2.afterRound).every(r => r.status === "COMPLETE");
  let lastD2 = null;
  if (d2 && !qq && !finalView) { const idx = st.findIndex(s => s.l + s.d > d2.maxLosses); if (idx > 0) lastD2 = st[idx - 1].uid; }
  const selRound = selR ? m.rounds.find(r => r.g === selR) : m.lastCompleteSwiss;
  const title = !selR && m.cutMissing ? "Standings after the Swiss" : !selR && !cutStarted && finished(m.event) ? "Final standings" : finalView ? (finished(m.event) || E.champion(m) != null ? "Final standings" : "Standings so far, top cut still playing") : selR ? `After ${roundLabel(m, selR).toLowerCase()}` : m.current && m.current.status !== "COMPLETE" ? `Standings now, ${roundLabel(m, m.current.g).toLowerCase()} reporting` : `After ${roundLabel(m, (selRound || m.current || {}).g).toLowerCase()}`;
  const cols = 7 + (showOdds ? 1 : 0) + (d1Open && od && od.day2 ? 1 : 0);
  let body = "";
  shown.forEach(({ s, place, seed }, i) => {
    if (finalView && !qq && i === 0 && cutN) body += `<tr class="lv-sep"><td colspan="${cols}">Top ${cutN}</td></tr>`;
    if (finalView && !qq && cutN && place === cutN + 1) body += `<tr class="lv-sep"><td colspan="${cols}">After the Swiss</td></tr>`;
    const p = m.players.get(s.uid);
    const isLine = !qq && !finalView && target && s.rank === target;
    const cls = [isMine(s.uid) ? "me" : "", isLine ? "line" : s.uid === lastD2 && d1Open ? "line2" : "", "tap"].join(" ");
    const run = runs && runs.get(s.uid);
    const sub = [run ? run.text : "", run && seed && seed !== place ? `seed ${seed}` : "", p.archetype ? p.archetype : ""].filter(Boolean).join(" · ");
    body += `<tr class="${cls}" data-player="${s.uid}"><td class="n rk">${place}</td><td class="lv-pl">${who(s.uid, p.name, p.pair, esc([sub, p.dropped && !finished(m.event) ? "dropped" : ""].filter(Boolean).join(" · ")))}</td>
      <td class="n">${esc(E.recordStr(s))}</td><td class="n ${showOdds ? "lv-hide-s" : ""}"><b>${s.pts}</b></td>
      <td class="n lv-hide-s">${pct(s.omw, 1)}</td><td class="n lv-hide-s">${pct(s.gwp, 1)}</td><td class="n lv-hide-s">${pct(s.ogw, 1)}</td>
      ${showOdds ? `<td class="n">${pctOdds(od.odds.get(s.uid) ?? 0)}</td>` : ""}${d1Open && od && od.day2 ? `<td class="n">${pctOdds(od.day2.get(s.uid) ?? 0)}</td>` : ""}</tr>`;
  });
  return `${roundStepper(m, finalView ? null : selR || latest, "standings", { swissOnly: true, final: cutStarted })}
  <div class="lv-card"><h2>${esc(title)}<span class="lv-hs">${fmtN(rows.length)} players${finalView ? " · Swiss numbers shown" : ""}</span></h2>
    <div class="lv-row" style="margin-bottom:8px"><input class="lv-input" id="stQ" type="search" placeholder="Find a player, ink pair or deck" value="${esc(STATE.stQ)}" aria-label="Search standings">
      ${!finalView && !past && cutTargets(m).list.length ? `<span class="lv-chips lv-hide-s">${cutTargets(m).list.map(c => `<button class="lv-b ${c === target ? "on" : ""}" data-cut="${c}">Top ${c}</button>`).join("")}</span>` : ""}</div>
    ${fadedNote(shown.map(({ s }) => m.players.get(s.uid)))}<div class="lv-tw"><table class="lv-t">
      <thead><tr><th class="n">#</th><th>Player</th><th class="n">Record</th><th class="n ${showOdds ? "lv-hide-s" : ""}">Pts</th><th class="n lv-hide-s"><span data-tip="Opponents' match win %">OMW</span></th><th class="n lv-hide-s"><span data-tip="Game win %">GW</span></th><th class="n lv-hide-s"><span data-tip="Opponents' game win %">OGW</span></th>${showOdds ? `<th class="n">Top ${od.cut}</th>` : ""}${d1Open && od && od.day2 ? `<th class="n">Day 2</th>` : ""}</tr></thead>
      <tbody>${body || `<tr><td colspan="${cols}" class="lv-empty">Nobody here matches “${esc(STATE.stQ.trim())}”.</td></tr>`}</tbody></table></div>
    ${rows.length > shown.length ? `<button class="lv-b" style="margin-top:12px" data-set="stShow=${STATE.stShow + 300}">Show more (${rows.length - shown.length} left)</button>` : ""}
    <div class="lv-note">${!selR && cutSource(m) ? cutSource(m) + " " : ""}${finalView ? `Final order: the top cut by how far each player got (ties broken by Swiss seed), then everyone else by Swiss standing. Record and tiebreakers are the Swiss numbers. Tap a round above for the standings after it.`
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
      return `<li class="tap" data-player="${p.uid}">${who(p.uid, p.name, p.pair, esc(`${isMe(p.uid) ? "" : GROUPS[groupOf(p.uid)] + " · "}${s ? E.recordStr(s) : ""}`))}
        <span class="lv-sub lv-hide-s" style="max-width:34%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${h && h.oppName ? "vs " + esc(h.oppName) : ""}</span>
        <b class="${h ? resClass(h.res) : "lv-muted"}" style="min-width:70px;text-align:right">${h ? esc(resText(h)) : "–"}</b>
        <span class="lv-sub" style="min-width:64px;text-align:right">${a ? `#${a}` : ""}${mv ? ` <span class="${mv > 0 ? "lv-w" : "lv-l"}">${mv > 0 ? "▲" : "▼"}${Math.abs(mv)}</span>` : ""}</span></li>`;
    }).join("")}</ul></div>`;
}
function groupPicker(uid, name) {
  return `<div class="lv-chips" role="group" aria-label="Group">${Object.entries(GROUPS).map(([k, l]) => `<button class="lv-b ${isFollowed(uid) && groupOf(uid) === k ? "on" : ""}" data-group="${k}" data-uid="${uid}" data-name="${esc(name)}">${l}</button>`).join("")}</div>`;
}
function followTab(m) {
  const od = oddsNow();
  const fg = GROUPS[STATE.fwG] ? STATE.fwG : "all";
  const inGroup = f => fg === "all" || (f.g || "watch") === fg;
  const mine = mineList().filter(f => inGroup(f)).map(f => m.players.get(f.uid)).filter(Boolean);
  const qq = STATE.fwQ.trim().toLowerCase();
  const found = qq.length >= 2 ? [...m.players.values()].filter(p => (p.name || "").toLowerCase().includes(qq))
    .sort((a, b) => (playerStats(m, a.uid)?.rank || 1e9) - (playerStats(m, b.uid)?.rank || 1e9)) : [];
  const elsewhere = follows.filter(f => inGroup(f) && !m.players.has(f.uid));
  const counts = Object.fromEntries(Object.keys(GROUPS).map(k => [k, follows.filter(f => (f.g || "watch") === k).length]));
  const here = Object.fromEntries(Object.keys(GROUPS).map(k => [k, follows.filter(f => (f.g || "watch") === k && m.players.has(f.uid)).length]));
  return `<div class="lv-card"><h2>Your players<span class="lv-hs">saved on this device</span>${"Notification" in window && !finished(m.event) ? `<button class="lv-b ${notifyOn() ? "on" : ""}" data-act="notify">${notifyOn() ? "Alerts on" : "Turn on alerts"}</button>` : ""}</h2>
    <div class="lv-chips" style="margin-bottom:12px"><button class="lv-b ${fg === "all" ? "on" : ""}" data-set="fwG=all">All · ${follows.length}</button>${Object.entries(GROUPS).map(([k, l]) => `<button class="lv-b ${fg === k ? "on" : ""}" data-set="fwG=${k}">${l} · ${counts[k]}</button>`).join("")}</div>
    <input class="lv-input" id="fwQ" type="search" placeholder="Add someone: a name or a team tag" value="${esc(STATE.fwQ)}" aria-label="Find players in this event">
    ${qq.length >= 2 ? (found.length ? `${found.length > 1 && found.length <= 40 ? `<div class="lv-row" style="margin:8px 0;flex-wrap:wrap"><span class="lv-sub">${found.length} match${found.length === 1 ? "" : "es"}: add all to</span>${Object.entries(GROUPS).map(([k, l]) => `<button class="lv-b" data-follow-all="${k}" data-list="${esc(JSON.stringify(found.map(p => [p.uid, p.name])))}">${l}</button>`).join("")}</div>` : ""}
      <ul class="lv-list" style="margin-top:6px">${found.slice(0, 15).map(p => {
      const s = playerStats(m, p.uid);
      return `<li>${who(p.uid, p.name, p.pair, esc(s ? `#${s.rank} · ${E.recordStr(s)} · ${s.pts} pts` : podLine(m, p) || "Registered"))}<span class="grow"></span>${groupPicker(p.uid, p.name)}
        ${isFollowed(p.uid) ? `<button class="lv-b" data-follow="${p.uid}" title="Stop following">✕</button>` : ""}</li>`;
    }).join("")}</ul>${found.length > 15 ? `<div class="lv-note">Showing 15 of ${found.length}. Type more of the name to narrow it.</div>` : ""}` : `<div class="lv-empty">Nobody in this event by that name.</div>`) : ""}
    <div class="lv-note">Players you add get a tile here and on the overview, stand out in pairings and standings, and send you an alert when they're paired or report (with alerts on and this page open).</div>
    ${Object.keys(GROUPS).some(k => counts[k]) ? `<div class="lv-row" style="margin-top:10px;flex-wrap:wrap"><span class="lv-sub">Share a group to another phone:</span>${Object.entries(GROUPS).filter(([k]) => counts[k]).map(([k, l]) => `<button class="lv-b" data-share-group="${k}">${glyph("link")} ${l}</button>`).join("")}</div>` : ""}</div>
  ${mine.length ? roundRecap(m, mine) : ""}
  ${mine.length ? `<div class="lv-card"><h2>${fg === "all" ? "Your players here" : GROUPS[fg] + " here"}<span class="lv-hs">${fg === "all" ? Object.entries(GROUPS).filter(([k]) => here[k]).map(([k, l]) => `${l} ${here[k]}`).join(" · ") : mine.length}</span></h2>
      <div class="lv-tiles">${mine.map(p => `<div>${tile(m, p, od)}<div style="margin-top:6px">${groupPicker(p.uid, p.name)}</div></div>`).join("")}</div></div>`
    : `<div class="lv-card"><div class="lv-empty">${fg === "all" ? "No one you follow is in this event." : `No one in ${GROUPS[fg]} is in this event.`} Search above, or open any player and press Follow.</div></div>`}
  ${elsewhere.length ? `<div class="lv-card"><h2>Not in this event<span class="lv-hs">${elsewhere.length}</span></h2><ul class="lv-list">${elsewhere.map(f => `<li><span class="grow"><b><a href="${href({ player: f.uid })}">${esc(f.name)}</a></b><span class="lv-sub">${GROUPS[f.g || "watch"]}</span></span>
      <a class="lv-b" href="${href({ player: f.uid })}">Profile</a><button class="lv-b" data-follow="${f.uid}" title="Stop following">✕</button></li>`).join("")}</ul></div>` : ""}`;
}

// ---------- meta ----------
function meta(m) {
  const by = byOf(m), t = E.metaTable(m, by), cover = deckCover(m);
  if (!t.rows.length) return EV.deckState === "loading" ? `<div class="lv-card"><div class="lv-load">Reading the decklists… ${fmtN(EV.deckDone)} / ${fmtN(EV.deckTotal)}</div></div>` : `<div class="lv-card"><div class="lv-empty">${m.event.phases.some(p => p.pairs_shown) ? "Ink pairs show once round 1 is paired." : "This event doesn't show ink pairs to opponents, so there may be none."}</div></div>${goingIn(m, t)}`;
  const inkShare = new Map();
  for (const r of t.rows) for (const i of r.key.split("|")[0].split("-")) if (i) inkShare.set(i, (inkShare.get(i) || 0) + r.players / 2);
  const totInk = [...inkShare.values()].reduce((a, b) => a + b, 0) || 1;
  const anyDay2 = t.rows.some(r => r.day2), anyCut = t.rows.some(r => r.cut);
  return `<div class="lv-card"><h2>Field by ${by === "arch" ? "archetype" : "ink pair"}<span class="lv-sp"></span>
      ${byToggle(m)}</h2>
    <div class="lv-tw"><table class="lv-t"><thead><tr><th>${by === "arch" ? "Archetype" : "Ink pair"}</th><th class="n lv-hide-s">Players</th><th style="min-width:64px">Share</th><th class="n">Win %</th><th class="lv-hide-s" title="95% range">Range</th><th class="n lv-hide-s">W-L-D</th>${anyDay2 ? `<th class="n lv-hide-s">Day 2</th>` : ""}${anyCut ? `<th class="n lv-hide-s">Top cut</th>` : ""}<th class="lv-hide-s">Best</th></tr></thead>
    <tbody>${t.rows.map(r => {
      const pair = r.key.split("|")[0];
      const wrCls = r.n >= 20 ? (r.wr >= 0.52 ? "lv-w" : r.wr < 0.48 ? "lv-l" : "") : "lv-muted";
      return `<tr class="tap" data-deck="${esc(r.key)}" data-by="${by}"><td><span class="lv-pair">${inks(pair)} ${esc(by === "arch" ? archKeyLabel(r.key) : E.pairLabel(pair) || "Not posted")}</span></td><td class="n lv-hide-s">${fmtN(r.players)}</td>
        <td><div class="lv-bar" title="${pct(r.share, 1)}"><i style="width:${Math.min(100, r.share * 100 / Math.max(...t.rows.map(x => x.share)) * 1).toFixed(1)}%;background:${INK_COLOR[pair.split("-")[0]] || "var(--accent)"}"></i></div><span class="lv-sub">${pct(r.share, 1)}<span class="lv-only-s"> · ${fmtN(r.players)}</span></span></td>
        <td class="n ${wrCls}">${r.n ? pct(r.wr, 1) : "–"}</td>
        <td class="lv-hide-s">${r.n >= 10 ? ciBar(r) : ""}</td>
        <td class="n lv-hide-s lv-sub">${r.w}-${r.l}-${r.d}</td>
        ${anyDay2 ? `<td class="n lv-hide-s">${r.day2} <span class="lv-sub">${pct(r.day2 / r.players)}</span></td>` : ""}${anyCut ? `<td class="n lv-hide-s">${r.cut || ""}</td>` : ""}
        <td class="lv-hide-s">${r.best ? `<span data-player="${r.best.uid}" style="cursor:pointer">#${r.best.rank} ${esc(r.best.name)}</span>` : ""}</td></tr>`;
    }).join("")}</tbody></table></div>
    <div class="lv-note">${fmtN(t.known)} of ${fmtN(t.field)} players with a known ${by === "arch" ? "deck" : "ink pair"}.${!cover.can && cover.has ? ` Only ${plural(cover.has, "list")} from this event ${cover.has === 1 ? "is" : "are"} public, too few to split the field by archetype.` : ""} Win % leaves out mirror matches, byes and round-1 no-shows; draws count as half a win. The range bar is the 95% interval: wide bars are small samples, so read them loosely.${by === "arch" ? " Decks are named from the published lists by Packs.Ink's archetype rules (the same ones as the Tournaments tab)." : ""}</div>
  </div>
  ${by === "pair" ? goingIn(m, t) : ""}
  <div class="lv-card"><h2>Ink share<span class="lv-hs">half a player per ink</span></h2>${[...inkShare].sort((a, b) => b[1] - a[1]).map(([i, n]) => `<div class="lv-row" style="margin:5px 0">${inks(i + "-" + i).replace(/(<img[^>]*>)\1/, "$1")}<span style="width:70px">${esc(E.pairLabel(i))}</span><div class="lv-bar" style="flex:1"><i style="width:${(n / totInk * 100 / (Math.max(...inkShare.values()) / totInk)).toFixed(1)}%;background:${INK_COLOR[i]}"></i></div><span class="lv-sub" style="width:44px;text-align:right">${pct(n / totInk, 1)}</span></div>`).join("")}
      </div>`;
}

// 95% range drawn on a 30%..70% scale (the centre line is 50%), where nearly every deck lives.
function ciBar(r) {
  const X = v => (Math.max(0, Math.min(1, (v - 0.3) / 0.4)) * 100).toFixed(1);
  return `<div class="lv-ci" data-tip="${esc(`${pct(r.lo)} to ${pct(r.hi)}`)}"><i style="left:${X(r.lo)}%;width:${(X(r.hi) - X(r.lo)).toFixed(1)}%"></i><b style="left:${X(r.wr)}%"></b></div>`;
}

// ---------- matchups ----------
function matchups(m) {
  const by = byOf(m);
  const cells = E.matchupMatrix(m, by === "arch" ? "arch" : "pair");
  const t = E.metaTable(m, by === "arch" ? "arch" : "pair"), of = new Map(t.rows.map(r => [r.key, r]));
  const keys = t.rows.filter(r => r.players >= 3).slice(0, by === "arch" ? 16 : 21).map(r => r.key);
  if (keys.length < 2) return `<div class="lv-card"><div class="lv-empty">${finished(m.event) ? "The Play Hub has no ink pairs for this event, so there are no matchups to show." : "Matchups show once enough rounds are reported with ink pairs."}</div></div>`;
  return `<div class="lv-card"><h2>Matchups<span class="lv-sp"></span>
    ${byToggle(m)}
    <span class="lv-chips">${[6, 12, 25].map(n => `<button class="lv-b ${STATE.mxMin === n ? "on" : ""}" data-set="mxMin=${n}">${n}+ games</button>`).join("")}</span></h2>
    ${grid({ keys, min: STATE.mxMin, all: k => of.get(k), vs: (a, b) => cells[a] && cells[a][b], name: k => (by === "arch" ? archKeyLabel(k) : E.pairLabel(k)) })}
    <div class="lv-note" id="muNote">Each number is the row deck's win % at this event, with the matches behind it underneath. Draws count half, mirrors are left out. Faded: fewer than ${STATE.mxMin} matches. Tap a cell for the record.</div>
  </div>`;
}

// ---------- decks ----------
function decks(m) {
  if (!hasLists(m) && finished(m.event)) return `<div class="lv-card"><div class="lv-empty">The Play Hub didn't publish decklists for this event.</div></div>`;
  if (!hasLists(m)) return `<div class="lv-card"><div class="lv-empty">Decklists aren't public yet. The Play Hub opens them with the phase that shows lists${m.event.phases.some(p => p.lists_shown) ? ` (here: ${m.event.phases.filter(p => p.lists_shown).map(p => p.type === "cut" ? "the top cut" : `Swiss phase ${p.order}`).join(", ")})` : ""}, and for everyone when the event ends.</div></div>`;
  if (EV.deckState !== "done") {
    if (EV.deckState === "idle") setTimeout(() => loadDecks(), 0); // opening the tab is the ask
    return `<div class="lv-card"><h2>Decklists</h2>
      <div>Loading lists… ${fmtN(EV.deckDone)} / ${fmtN(EV.deckTotal || [...m.players.values()].filter(p => p.deck).length)}</div><div class="lv-prog"><i style="width:${(EV.deckDone / Math.max(1, EV.deckTotal) * 100).toFixed(1)}%"></i></div>
      <div class="lv-note">Lists load once per visit. Then decks by name, card play rates and win rates with and without each card all fill in, here and in the field and matchup tables.</div></div>`;
  }
  const cs = E.cardStats(m, EV.decks), cover = deckCover(m), few = !cover.most; // a handful of lists says nothing about win rates
  const sortBy = few && STATE.cdSort === "wr" ? "decks" : STATE.cdSort;
  const qq = STATE.cdQ.trim().toLowerCase();
  let rows = cs.rows;
  if (qq) rows = rows.filter(r => r.key.includes(qq));
  const sorters = { decks: (a, b) => b.decks - a.decks, avg: (a, b) => b.avg - a.avg, wr: (a, b) => ((b.n >= 30 ? b.wr - b.wrWithout : -9) - (a.n >= 30 ? a.wr - a.wrWithout : -9)) };
  rows = rows.slice().sort(sorters[sortBy] || sorters.decks);
  const shown = rows.slice(0, STATE.cdShow);
  const site = SITE && SITE.find(shown.map(r => [r.name, r.version]));
  const imgOf = new Map();
  for (const d of Object.values(EV.decks)) for (const c of d.cards) { const k = E.cardKey(c[0], c[1]); if (c[8] && !imgOf.has(k)) imgOf.set(k, c[8]); }
  const archT = byOf(m) === "arch" ? E.metaTable(m, "arch") : null;
  return `
  <div class="lv-card"><h2>Cards · ${fmtN(cs.lists)} ${few ? `of ${fmtN(cover.field)} ` : ""}lists<span class="lv-sp"></span>
    <span class="lv-chips"><button class="lv-b ${sortBy === "decks" ? "on" : ""}" data-set="cdSort=decks">Most played</button><button class="lv-b ${sortBy === "avg" ? "on" : ""}" data-set="cdSort=avg">Copies</button>${few ? "" : `<button class="lv-b ${sortBy === "wr" ? "on" : ""}" data-set="cdSort=wr">Win % lift</button>`}</span></h2>
    <div class="lv-row" style="margin-bottom:8px"><input class="lv-input" id="cdQ" type="search" placeholder="Find a card" aria-label="Find a card" value="${esc(STATE.cdQ)}"></div>
    <div class="lv-tw"><table class="lv-t"><thead><tr><th></th><th>Card</th><th class="n">In decks</th><th class="n lv-hide-s">Avg</th>${few ? "" : `<th class="n"><span class="lv-hide-s">Win % with</span><span class="lv-only-s">With</span></th><th class="n">without</th>`}<th class="lv-hide-s">Main pairs</th></tr></thead>
    <tbody>${shown.map((r, i) => {
      const lift = r.wr != null && r.wrWithout != null ? r.wr - r.wrWithout : null;
      const hit = site && site[i], img = imgOf.get(r.key) || (hit && hit.img);
      return `<tr${hit ? ` class="tap" data-card="${esc(hit.id)}"` : ""}><td style="width:34px">${img ? `<img src="${esc(img)}" alt="" loading="lazy" style="width:30px;border-radius:3px;display:block">` : ""}</td>
        <td><b>${esc(r.name)}</b>${r.version ? `<div class="lv-sub">${esc(r.version)}</div>` : ""}</td><td class="n">${fmtN(r.decks)} <span class="lv-sub">${pct(r.play)}</span></td><td class="n lv-hide-s">${r.avg.toFixed(1)}</td>
        ${few ? "" : `<td class="n ${r.n >= 30 && lift != null ? (lift > 0.02 ? "lv-w" : lift < -0.02 ? "lv-l" : "") : "lv-muted"}">${pct(r.wr, 1)}</td><td class="n lv-muted">${pct(r.wrWithout, 1)}</td>`}
        <td class="lv-hide-s">${r.pairs.slice(0, 3).map(([k, n]) => `<span class="lv-pair" title="${n} decks">${inks(k)}</span>`).join(" ")}</td></tr>`;
    }).join("")}</tbody></table></div>
    ${rows.length > shown.length ? `<button class="lv-b" style="margin-top:10px" data-set="cdShow=${STATE.cdShow + 120}">Show more (${rows.length - shown.length} left)</button>` : ""}
    <div class="lv-note">${few ? `Only ${fmtN(cs.lists)} of the ${fmtN(cover.field)} lists are public, and not a random few, so this isn't the field.` : `Win % with = match win % of every list that plays the card (all rounds, draws half); without = everyone else. A lift is a hint, not proof: a card in a strong deck rides that deck's results.`}</div>
  </div>
  ${archT ? `<div class="lv-card"><h2>Archetypes</h2><ul class="lv-list">${archT.rows.slice(0, 30).map(r => `<li class="tap" data-deck="${esc(r.key)}" data-by="arch"><span class="lv-pair">${inks(r.key.split("|")[0])}</span><span class="grow">${esc(archKeyLabel(r.key))}</span><span class="lv-sub">${fmtN(r.players)} · ${pct(r.share, 1)}${r.n >= 20 ? ` · ${pct(r.wr, 1)} win` : ""}</span></li>`).join("")}</ul></div>` : ""}`;
}

// Where a player stands in the top cut: a Swiss rank of #1 said nothing about being knocked out.
function cutNote(m, p) {
  const cut = p.hist.filter(h => h.type === "cut");
  if (!cut.length) return "";
  if (E.champion(m) === p.uid) return "Champion";
  const last = cut[cut.length - 1];
  const label = roundLabel(m, last.g);
  // The round someone lost in is their finish, and that is how players say it: "Top 8".
  if (last.res === "L") return /^final/i.test(label) ? "Runner-up" : /semi/i.test(label) ? "Top 4" : /quarter/i.test(label) ? "Top 8" : label;
  return `${last.res === "P" ? "Playing" : "Through"} the ${label.toLowerCase().replace(/^top/, "Top")}`;
}

// Where each top-cut player stands: "In the Semis", "Out · Quarters", "Runner-up", "Champion".
// Once the event is over nobody is "out" of it: the round they lost in is their finish, "Top 8".
function cutState(m) {
  const br = E.bracket(m);
  const total = Math.max(br.length, Math.ceil(Math.log2(m.cutSize || 8)));
  const champ = E.champion(m), over = champ != null || finished(m.event);
  const short = left => left <= 1 ? "Final" : left === 2 ? "Semis" : left === 3 ? "Quarters" : `Top ${2 ** left}`;
  if (m.finalFrom && !cutPlayed(m)) return new Map(E.finalOrder(m).filter(o => o.place <= m.cutSize).map(o => {
    const lost = o.place > 1, wins = Math.log2(m.cutSize) - Math.ceil(Math.log2(o.place));
    return [o.uid, { text: !lost ? "Champion" : o.place === 2 ? "Runner-up" : `Top ${2 ** Math.ceil(Math.log2(o.place))}`, cls: lost ? "" : "gold", out: lost, wins, losses: Number(lost), lost }];
  }));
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
      : m.finalFrom && left <= 1 ? { text: "Runner-up", cls: "", out: true, ...d }
      : d.lost ? { text: left <= 1 ? "Runner-up" : over ? `Top ${2 ** left}` : `Out · ${short(left)}`, cls: "", out: true, ...d }
      : over ? { text: left <= 1 ? "Finalist" : `Top ${2 ** left}`, cls: "", out: true, ...d }
      : { text: `In the ${short(left)}`, cls: "green", out: false, ...d });
  }
  return out;
}
function deckOf(p) { return p.archetype ? archKeyLabel(`${p.pair}|${p.archetype}`) : E.pairLabel(p.pair || pkPair(p.uid)) || (ANY_DECK ? "Deck not posted" : ""); }

// ---------- a Last Chance Qualifier: eight pods, each its own knockout ----------
const podLine = (m, p) => { if (!C.isLcq(m.event)) return ""; const x = podRun(m, p); return `${x.text} · ${x.w}-${x.l}`; };
const podOrder = m => [...m.players.values()].map(p => ({ p, ...podRun(m, p) })).sort((a, b) => (b.w - a.w) || (a.l - b.l) || String(a.p.name).localeCompare(String(b.p.name)));
function podWinners(m) {
  const pods = E.pods(m);
  return `<section class="lv-card"><h2>Pod winners<span class="lv-hs"><a href="${href({ e: m.event.id, t: "standings" })}">Everyone ›</a></span></h2>
    <p class="lv-note">${plural(m.players.size, "player")} in ${pods.length} separate knockouts, so there are ${pods.length} winners and no overall place.</p>
    <ul class="lv-list">${pods.map(x => { const w = m.players.get(x.winner), l = m.players.get(x.loser), f = x.final;
      return `<li class="tap" data-player="${x.winner}"><span class="lv-star">${glyph("trophy", "1.1em", "Winner")}</span>${who(x.winner, w.name, w.pair, `beat ${esc(l.name)} ${f.gw}–${f.gl} in the final`)}<a class="lv-b" href="${href({ e: m.event.id, t: "top", pod: x.winner })}">Bracket ›</a></li>`; }).join("")}</ul></section>`;
}
function podBrackets(m, q) {
  const pods = E.pods(m), x = pods.find(y => y.winner === Number(q.get("pod"))) || pods.find(y => [...y.uids].some(isMine)) || pods[0], all = q.get("all") === "1";
  if (!x) return `<div class="lv-card"><div class="lv-empty">The brackets aren't in yet.</div></div>`;
  const name = u => esc(m.players.get(u).name), to = (pod, a) => href({ e: m.event.id, t: "top", pod, all: a ? 1 : null });
  return `<nav class="lv-chips" style="margin:0 0 12px" aria-label="Pods, by winner">${pods.map(y => `<a class="lv-b ${y === x ? "on" : ""}" href="${to(y.winner, all)}" data-keep>${name(y.winner)}</a>`).join("")}</nav>
  <div class="lv-card"><h2>${name(x.winner)}'s pod<span class="lv-hs">${plural(x.uids.size, "player")}</span><span class="lv-sp"></span><a class="lv-b" href="${to(x.winner, !all)}" data-keep>${all ? "From the quarterfinals" : "Show every round"}</a></h2>
    <div class="lv-br">${bracketCols(m, x.rounds.slice(all ? 0 : -3).map(r => ({ ...r, label: podRound(r.label) })))}</div></div>`;
}
function podStandings(m) {
  const qq = STATE.stQ.trim().toLowerCase(), all = podOrder(m), count = new Map();
  for (const x of all) count.set(x.text, (count.get(x.text) || 0) + 1);
  const rows = all.filter(x => !qq || (x.p.name || "").toLowerCase().includes(qq)), shown = rows.slice(0, STATE.stShow);
  return `<div class="lv-card"><h2>Final standings<span class="lv-hs">${plural(rows.length, "player")}</span></h2>
    <div class="lv-row" style="margin-bottom:8px"><input class="lv-input" id="stQ" type="search" placeholder="Find a player" value="${esc(STATE.stQ)}" aria-label="Search standings"></div>
    <table class="lv-t"><thead><tr><th>Player</th><th class="n">Record</th></tr></thead><tbody>${shown.map((x, i) => `${!i || shown[i - 1].text !== x.text ? `<tr class="lv-sep"><td colspan="2">${x.text} · ${count.get(x.text)}</td></tr>` : ""}<tr class="tap ${isMine(x.p.uid) ? "me" : ""}" data-player="${x.p.uid}"><td class="lv-pl">${who(x.p.uid, x.p.name, x.p.pair)}</td><td class="n">${x.w}-${x.l}</td></tr>`).join("") || `<tr><td colspan="2" class="lv-empty">Nobody here matches “${esc(STATE.stQ.trim())}”.</td></tr>`}</tbody></table>
    ${rows.length > shown.length ? `<button class="lv-b" style="margin-top:12px" data-set="stShow=${STATE.stShow + 300}">Show more (${rows.length - shown.length} left)</button>` : ""}
    <p class="lv-note">By how far each player got in their own pod, then by name.</p></div>`;
}

// ---------- top cut ----------
function bracketCols(m, br, seed = new Map()) {
  const side = (uid, name, won, lost, games) => uid == null ? `<div class="lv-br-p"><span class="lv-muted">—</span></div>`
    : `<div class="lv-br-p ${won ? "won" : ""} ${lost ? "lost" : ""}" data-player="${uid}"><span class="sd">${seed.get(uid) || ""}</span>${pname(uid, name, (m.players.get(uid) || {}).pair, { tap: false })}<span class="g">${games ?? ""}</span></div>`;
  return br.map(r => `<div><div class="lv-h2">${esc(r.label)}</div><div class="lv-br-c">${(r.matches.length ? r.matches : []).map(mm => {
    const aw = mm.res === "a" || mm.res === "y", bw = mm.res === "b";
    const ga = mm.res === "p" ? "" : aw ? mm.gw : bw ? mm.gl : mm.gw, gb = mm.res === "p" ? "" : bw ? mm.gw : aw ? mm.gl : mm.gl;
    return `<div class="lv-br-m ${mm.res === "p" ? "live" : ""}">${side(mm.a, mm.aName, aw, bw, ga)}${side(mm.b, mm.bName, bw, aw, gb)}${mm.res === "p" && mm.table != null ? `<div class="lv-sub" style="padding:3px 10px 5px">Playing · table ${mm.table}</div>` : ""}</div>`;
  }).join("") || `<div class="lv-empty">Not paired yet</div>`}</div></div>`).join("");
}
function top(m) {
  if (C.isLcq(m.event)) return podBrackets(m, Q());
  const br = E.bracket(m);
  const st = m.standings;
  const cutN = m.cutSize || 8;
  if (!br.length && !(m.cutSize && swissOver(m))) return `<div class="lv-card"><div class="lv-empty">This event has no top cut.</div></div>`;
  const seed = new Map(st.map(s => [s.uid, s.rank]));
  const champ = E.champion(m);
  const runs = cutState(m);
  const swissDone = swissOver(m);
  const cutPaired = br.some(r => r.matches.length), cutKnown = cutOn(m);
  const od = !swissDone ? oddsNow() : null;
  const order = cutKnown ? E.finalOrder(m).filter(o => runs.has(o.uid)) : st.slice(0, cutN).map(s => ({ uid: s.uid, seed: s.rank }));
  const cutPlayers = order.map(o => m.players.get(o.uid)).filter(Boolean);
  const byArch = byOf(m) === "arch";
  const keyOf = p => byArch ? (p.archetype ? `${p.pair}|${p.archetype}` : p.pair ? `${p.pair}|` : "") : p.pair || "";
  // title odds, decks left, matchups left
  let analysis = "";
  const to = champ == null && swissDone && !m.cutMissing ? E.titleOdds(m) : null;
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
        return `<li class="tap" data-player="${u}">${who(u, pl.name, pl.pair, esc([`seed ${seed.get(u) || "–"}`, deckOf(pl)].filter(Boolean).join(" · ")))}<span class="grow"></span><div class="lv-bar" style="width:90px"><i style="width:${(p * 100).toFixed(1)}%"></i></div><b style="width:46px;text-align:right">${pctOdds(p)}</b></li>`;
      }).join("")}</ul></div>
      <div>
        ${[...left.keys()].some(Boolean) ? `<div class="lv-card"><h2>Decks left<span class="lv-hs">${alive.length} players</span></h2><ul class="lv-list">${[...left].sort((a, b) => b[1] - a[1]).map(([k, n]) => `<li ${k ? `class="tap" data-deck="${esc(k)}" data-by="${byArch ? "arch" : "pair"}"` : ""}><span class="lv-pair">${inks(k.split("|")[0])} ${esc(lab(k))}</span><span class="grow"></span><b>${n}</b></li>`).join("")}</ul></div>` : ""}
        ${pending.length ? `<div class="lv-card"><h2>Matchups on the table<span class="lv-hs">this event's results</span></h2><ul class="lv-list">${pending.map(mm => {
          const a = m.players.get(mm.a), b = m.players.get(mm.b);
          const ka = keyOf(a), kb = keyOf(b);
          const c = ka && kb && ka !== kb && cells[ka] && cells[ka][kb];
          return `<li style="flex-wrap:wrap"><span class="grow" style="white-space:normal"><b class="tap" data-player="${mm.a}">${esc(a.name)}</b> ${inks(a.pair)} vs ${inks(b.pair)} <b class="tap" data-player="${mm.b}">${esc(b.name)}</b>
            <div class="lv-sub">${ka === kb && ka ? "Mirror match" : c && c.n ? `${esc(lab(ka))} won ${pct(c.wr)} of ${fmtN(c.n)} matches against ${esc(lab(kb))} here` : ka && kb ? "No games between these decks here yet" : "Decks not posted"}</div></span>${mm.table != null ? `<span class="lv-pill">Table ${mm.table}</span>` : ""}</li>`;
        }).join("")}</ul></div>` : ""}
      </div></div>`;
  }
  const cols = bracketCols(m, br, seed);
  // Everyone in the cut, best first
  const rows = order.map((o, i) => {
    const p = m.players.get(o.uid), s = playerStats(m, o.uid), run = runs.get(o.uid);
    const status = run ? run.text : m.cutMissing ? "" : swissDone ? "Through to the cut" : od && od.cut === cutN ? `${pctOdds(od.odds.get(o.uid) ?? 0)} to make it` : "In right now";
    return `<tr class="tap ${isMine(o.uid) ? "me" : ""}" data-player="${o.uid}"><td class="n rk">${i + 1}</td><td class="lv-pl">${who(o.uid, p.name, p.pair, esc(deckOf(p)))}</td><td>${esc(status)}${seed.get(o.uid) && seed.get(o.uid) !== i + 1 ? `<div class="lv-sub">seed ${seed.get(o.uid)}</div>` : ""}</td><td class="n">${s ? esc(E.recordStr(s)) : ""}<div class="lv-sub">${run && (run.wins || run.losses) ? `cut ${run.wins}-${run.losses}` : s ? `${s.pts} pts` : ""}</div></td></tr>`;
  }).join("");
  // footnotes: the ink on most of the cut, and who just missed it
  const inkN = new Map();
  for (const p of cutPlayers) for (const i of new Set((p.pair || "").split("-").filter(Boolean))) inkN.set(i, (inkN.get(i) || 0) + 1);
  const [topInk, topInkN] = [...inkN].sort((a, b) => b[1] - a[1])[0] || [];
  const notes = [
    topInk && topInkN > cutPlayers.length / 2 ? `${E.pairLabel(topInk)} is on ${topInkN} of the ${cutPlayers.length} decks.` : "",
    st[cutN] ? `${m.players.get(st[cutN].uid).name} ${swissDone ? "just missed" : "sits"} in ${cutN + 1}th on ${st[cutN].pts} points.` : "",
  ].filter(Boolean);
  return `${championLine(m)}${analysis}
  ${cutPaired ? `<div class="lv-card"><h2>Bracket</h2><div class="lv-br">${cols}</div></div>` : ""}
  <div class="lv-card"><h2>${swissDone ? `The Top ${cutN}` : `Top ${cutN} if the Swiss ended now`}<span class="lv-hs">${swissDone ? "" : `${m.swissPlanned - m.swissRounds.filter(r => r.status === "COMPLETE").length} Swiss rounds to go`}</span></h2><table class="lv-t"><tbody>${rows}</tbody></table>
    ${notes.length || cutSource(m) ? `<div class="lv-note">${[cutSource(m), esc(notes.join(" "))].filter(Boolean).join(" ")}</div>` : ""}</div>`;
}

// ---------------------------------------------------------------------------------------
// deck card: one ink pair or archetype at this event
function showDeck(key, by) {
  const m = EV.model;
  const d = E.deckSummary(m, key, by);
  const lab = k => k ? (by === "arch" ? archKeyLabel(k) : E.pairLabel(k)) : "Not posted";
  const r = d.row;
  if (!r) return popFrame(lab(key), `${popHead(lab(key), "")}<div class="lv-empty">Nobody played ${esc(lab(key))} here.</div>`);
  const place = new Map(E.finalOrder(m).map(o => [o.uid, o.place]));
  const best = d.players.slice().sort((a, b) => (place.get(a.uid) || 1e9) - (place.get(b.uid) || 1e9));
  const listed = best.filter(s => m.players.get(s.uid).deck).length;
  const alive = !finished(m.event) && !swissOver(m) ? best.filter(s => !m.players.get(s.uid).dropped && s.l + s.d <= 3) : [];
  const mrow = x => `<li class="tap" data-deck="${esc(x.key)}" data-by="${by}"><span class="lv-pair grow">${inks(x.key.split("|")[0])} ${esc(lab(x.key))}</span>
    <div class="lv-bar" style="width:80px"><i style="width:${(x.wr * 100).toFixed(0)}%;background:${x.wr >= 0.5 ? "var(--green)" : "var(--red)"}"></i></div>
    <b style="width:40px;text-align:right">${pct(x.wr)}</b><span class="lv-sub" style="width:58px;text-align:right">${x.w}-${x.l}${x.d ? "-" + x.d : ""}</span></li>`;
  const prow = s => { const p = m.players.get(s.uid); return `<li class="tap" data-player="${s.uid}"><span class="lv-sub" style="width:34px">#${place.get(s.uid) || s.rank}</span>${who(s.uid, p.name, p.pair, esc(p.archetype && by === "pair" ? p.archetype : ""))}<span class="grow"></span><b>${esc(E.recordStr(s))}</b></li>`; };
  popFrame(lab(key), `${popHead(lab(key), `${inks(key.split("|")[0])} at ${esc(C.titleOf(m.event).full)} · <a class="lv-a" href="${deckHref(key.split("|")[0])}">${esc(E.pairLabel(key.split("|")[0]))} everywhere ›</a>`)}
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
        <div class="lv-card"><h2>Best finishes${listed ? `<span class="lv-hs"><a href="${href({ e: m.event.id, t: "lists", dk: key })}">${listed === 1 ? "Its list" : `All ${fmtN(listed)} lists`} ›</a></span>` : ""}</h2><ul class="lv-list">${best.slice(0, 12).map(prow).join("")}</ul></div>
        ${alive.length ? `<div class="lv-card"><h2>Still in it<span class="lv-hs">X-3 or better · ${alive.length}</span></h2><ul class="lv-list">${alive.slice(0, STATE.aliveShow).map(prow).join("")}</ul>
          ${alive.length > STATE.aliveShow ? `<button class="lv-b" style="margin-top:8px" data-set="aliveShow=1000">Show all ${alive.length}</button>` : ""}</div>` : ""}
      </div>
    </div>
    <div class="lv-note">Match win % leaves out mirrors, byes and round-1 no-shows; draws count half. Matchups need ${d.minN}+ matches to be listed.</div>`);
}

// ---------------------------------------------------------------------------------------
// player card
// How many entries deep the open window is, so closing it steps back over all of them. Without that,
// Back after closing brought the card up again.
const popState = () => ({ lvPop: ($(".lv-pop") && history.state ? Number(history.state.lvPop) || 0 : 0) + 1 });
function openPlayer(uid) {
  const q = cur(); q.p = uid; delete q.k; delete q.kb; go(q, { keepScroll: true, state: popState() });
}
function openDeck(key, by) {
  const q = cur(); q.k = key; q.kb = by === "arch" ? "arch" : null; delete q.p; go(q, { keepScroll: true, state: popState() });
}
function closePlayer() {
  if (Q().get("l") && !Q().get("e")) { // a finish's window: Back takes its history entry along
    if (history.state && history.state.lvPop) return history.back();
    return go({ ...cur(), l: null }, { replace: true, keepScroll: true });
  }
  const deep = history.state && Number(history.state.lvPop);
  if (deep) return history.go(-deep);
  const q = cur(); delete q.p; delete q.k; delete q.kb; go(q, { replace: true, keepScroll: true }); }
// The frame shared by the player and deck cards: built once, re-filled on refresh. It lives inside
// the page's own element, so leaving the page takes it (and the scroll lock) along.
function popFrame(title, html) {
  let pop = $(".lv-pop");
  const fresh = !pop;
  if (fresh) {
    pop = document.createElement("div");
    pop.className = "lv-pop";
    ROOT.appendChild(pop);
    document.body.style.overflow = "hidden";
  }
  const same = pop.dataset.t === title, sc = pop.scrollTop;
  pop.dataset.t = title;
  pop.innerHTML = `<div class="lv-pop-b" role="dialog" aria-modal="true" aria-label="${esc(title)}">${html}</div>`;
  placePoster();
  pop.scrollTop = same ? sc : 0;
  if (fresh || !same) $("[data-close]", pop).focus({ preventScroll: true });
}
function dropPop() {
  const pop = $(".lv-pop");
  if (!pop) return;
  dropPoster();
  pop.remove();
  document.body.style.overflow = "";
}
const popHead = (title, sub, acts = "", nav = "") => `<div class="lv-pop-h"><div class="grow"><div class="lv-pop-t">${esc(title)}</div><div class="lv-sub">${sub}</div>${acts}</div>${nav}<button class="lv-b lv-x" data-close aria-label="Close">✕</button></div>`;
const WHATIF = new Map(); // key -> result
const sumBar = cells => `<dl class="lv-sum">${cells.map(c => `<div class="${c.k}"><dt>${esc(c.l)}</dt><dd><b>${esc(c.v)}</b>${c.of ? ` <span>${esc(c.of)}</span>` : ""}${c.mv != null ? ` <i class="${moveCls(c.mv)}">${signed1(c.mv)}</i>` : ""}</dd>${c.n ? `<dd class="n">${c.href ? `<a href="${c.href}">${esc(c.n)}</a>` : esc(c.n)}</dd>` : ""}</div>`).join("")}</dl>`;
/** A finished or running event's two days, when it had them and this player made the second:
    [{l: "Day 1", rec, from, to}, …, {l: "Top cut", …}] over p.hist; null otherwise. Worlds' three Swiss phases aren't days. */
function daysOf(m, p) {
  const sw = m.event.phases.filter(x => x.type === "swiss");
  if (sw.length !== 2 || !p.hist.some(h => h.type === "swiss" && h.phase === sw[1].order)) return null;
  const part = (l, of) => { const hs = p.hist.filter(of), n = k => hs.filter(h => k.includes(h.res)).length; return { l, hs, rec: E.recordStr({ w: n("WB"), l: n("L"), d: n("D") }) }; };
  return [part("Day 1", h => h.type === "swiss" && h.phase === sw[0].order), part("Day 2", h => h.type === "swiss" && h.phase === sw[1].order), part("Top cut", h => h.type === "cut")].filter(x => x.hs.length);
}
const signed1 = v => (v > 0 ? "+" : v < 0 ? "−" : "±") + Math.abs(v).toFixed(1);
const eloCell = x => `<td class="n ${x == null ? "lv-muted" : moveCls(x)}">${x == null ? "–" : signed1(x)}</td>`;
/** Everyone's Career Elo around a finished event, by round; null while unknown or unrated. */
function eloOf(m) {
  if (!finished(m.event) || EV.partial) return null;
  const d = load(`/elo/${m.event.id}`, 60);
  if (!ready(d) || !d.rows.length) return null;
  if (!EV.elo || EV.elo.m !== m) EV.elo = { m, by: E.eloByRound(m, d.rows) };
  return EV.elo.by;
}
/** The numbers a player's event leads with, for the window and for the picture:
    [{k: class, l: label, v: value, of: beside it, mv: change, n: under it}]. */
const fieldOf = m => m.standings.length || (EV.data.regs || []).length; // a straight knockout has no Swiss standings
// A Last Chance Qualifier: someone's own record there, and in words how far it took them in their pod.
function podRun(m, p) {
  const n = (...r) => p.hist.filter(h => r.includes(h.res)).length, reg = p.hist.length ? null : (EV.data.regs || []).find(x => x[0] === p.uid);
  const e = { id: m.event.id, w: reg ? reg[3] : n("W", "B"), l: reg ? reg[4] : n("L") }, k = C.podCut(e);
  return { ...e, k, text: k === "win" ? "Pod winner" : k === 2 ? "Pod runner-up" : k ? `Pod Top ${k}` : e.l ? "Out in round 1" : "No matches" };
}
function summaryOf(uid) {
  const m = EV.model, p = m.players.get(uid), s = playerStats(m, uid), od = oddsNow(), field = fieldOf(m), out = [];
  // Until the rounds load, the roster has the place and the record.
  const reg = !s && (EV.data.regs || []).find(x => x[0] === uid), rec = s ? E.recordStr(s) : reg && reg[3] + reg[4] + reg[5] ? E.recordStr({ w: reg[3], l: reg[4], d: reg[5] }) : "";
  const at = p.place || (s && s.rank), share = at && field ? at / field : 1, cut = cutNote(m, p);
  if (C.isLcq(m.event)) { // eight pods numbered as one field: how far they went in theirs, never the place
    const e = podRun(m, p), f = C.podFinish(e), k = e.k;
    out.push({ k: "main", l: "Finish", v: f ? f.v : e.l ? "Round 1" : "–", of: k === "win" ? "Pod winner" : k === 2 ? "Pod runner-up" : f ? f.of : "", n: "" });
  } else out.push({ k: "main", l: p.place ? "Finish" : swissOver(m) ? "Seed" : "Standing", v: at ? ord(at) : "–", of: at && field ? `of ${fmtN(field)}` : "", n: cut || (share <= 0.5 && field >= 16 ? topPct(share).replace("t", "T") : "") });
  // Standings count the Swiss rounds, so a top cut's matches are named beside them.
  const cw = p.hist.filter(h => h.type === "cut" && h.res === "W").length, cl = p.hist.filter(h => h.type === "cut" && h.res === "L").length;
  const days = daysOf(m, p);
  if (days) for (const x of days) out.push({ k: "", l: x.l === "Top cut" ? x.l : `${x.l} Swiss`, v: x.rec, n: x.l === "Day 2" ? `${rec} over both days` : "" });
  else out.push({ k: "", l: s && cw + cl ? "Swiss record" : "Record", v: rec || "–", n: s && cw + cl ? `${cw}-${cl} in the top cut` : s ? `${s.pts} points` : "" });
  if (od && !swissOver(m)) out.push({ k: "", l: `Top ${od.cut} chance`, v: pctOdds(od.odds.get(uid) ?? 0), n: od.day2 && od.day2.has(uid) ? `Day 2: ${pctOdds(od.day2.get(uid))}` : "" });
  const dp = !EV.partial && E.deckPlace(m, uid);
  if (dp) out.push({ k: "", l: `Among ${E.pairLabel(p.pair)}`, v: `#${dp.pair.place}`, of: `of ${fmtN(dp.pair.of)}`, n: dp.deck && dp.deck.of < dp.pair.of ? `#${dp.deck.place} of ${fmtN(dp.deck.of)} on ${p.archetype}` : "" });
  const elo = (eloOf(m) || new Map()).get(uid);
  if (elo) out.push({ k: "", l: "Career Elo", v: elo.after.toFixed(0), mv: elo.after - elo.before, n: `was ${elo.before.toFixed(0)}` });
  if (s) out.push({ k: "", l: "Opponents' win %", v: pct(s.omw, 1), n: `${pct(s.gwp)} of own games` });
  return out;
}
/** ", at <event>, Dec 19": where the pair in LAST comes from. Empty until their page's answer is in. */
function seenAt(uid) {
  const d = load(`/player/${uid}`), e = ready(d) && (d.events || []).filter(x => x.pair && x.w + x.l + x.d > 0).sort((a, b) => String(b.date).localeCompare(String(a.date)) || b.id - a.id)[0];
  return e && e.pair === lastOf(uid) ? `, ${C.titleOf(e).full}, ${fmtDate(e.date)}` : "";
}
function showPlayer(uid) {
  const m = EV.model;
  const p = m.players.get(uid);
  const s = playerStats(m, uid);
  const od = oddsNow();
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
  if (p.deck && !deck && !EV.noList.has(p.deck)) setTimeout(() => loadOneDeck(p.deck), 0);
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
  const days = daysOf(m, p), elo = (eloOf(m) || new Map()).get(uid), box = (t, body, side = "") => `<section class="lv-card"><h2>${t}${side ? `<span class="lv-hs">${side}</span>` : ""}</h2>${body}</section>`;
  popFrame(p.name, `${popHead(p.name, `${inks(p.pair || pkPair(uid))} ${esc(p.archetype ? archKeyLabel(`${p.pair}|${p.archetype}`) : E.pairLabel(p.pair || pkPair(uid)) || (lastOf(uid) ? `Ink pair not posted, last seen on ${E.pairLabel(lastOf(uid))}${seenAt(uid)}` : "Ink pair not posted"))}${p.dropped && !finished(m.event) ? " · dropped" : ""}`, `<div class="lv-acts" style="margin-top:8px"><a class="lv-b on" href="${href({ player: uid })}">Player page ›</a>
      <button class="lv-b ${isFollowed(uid) ? "on" : ""}" data-follow="${uid}" data-name="${esc(p.name)}">${isFollowed(uid) ? "★ Following" : "☆ Follow"}</button>
      <button class="lv-b" data-act="share" data-uid="${uid}" data-name="${esc(p.name)}">Share</button>
      ${SITE && !EV.partial && p.hist.length ? `<button class="lv-b" data-act="report" data-uid="${uid}" title="A picture of this event, to post">${glyph("image")} Event report</button>` : ""}</div>`, stepper(uid))}
    ${sumBar(summaryOf(uid))}
    ${canWhatIf ? box("What the next result does", wi === "failed" ? `<div class="lv-note">Couldn't run this one just now.</div>` : wi && wi !== "busy"
      ? `<div class="lv-kpis">${["W", "D", "L"].map(r => `<div class="lv-kpi"><div class="lv-kpi-l">${r === "W" ? "Win" : r === "D" ? "Draw" : "Loss"}</div><div class="lv-kpi-v">${pctOdds(wi[r].cut)}</div>${wi[r].day2 != null ? `<div class="lv-kpi-n">Day 2 ${pctOdds(wi[r].day2)}</div>` : ""}</div>`).join("")}</div>
        <div class="lv-note">The same simulation with ${esc(roundLabel(m, nextG).toLowerCase())} pinned to each result. Handy when a draw is on the table.</div>`
      : `<div class="lv-load" style="padding:6px 0">Simulating win / draw / loss…</div>`, `chance of the Top ${currentTarget()}`) : ""}
    <div class="lv-pw">
      <div>${deck ? deckCard(uid, deck) : box("Decklist", !p.deck && !EV.partial && EV.pk != null && EV.pk !== "loading" ? `<div class="lv-empty">${finished(m.event) ? "No public list found for this player." : "No public list yet."}</div>`
        : p.deck && EV.noList.has(p.deck) ? `<div class="lv-empty">This list didn't load. <button class="lv-b" data-act="onedeck" data-id="${esc(p.deck)}">Try again</button></div>` : `<div class="lv-load">Loading the list…</div>`)}</div>
      <div>
        ${box("Rounds", p.hist.length ? `<table class="lv-t lv-rds"><thead><tr><th></th><th>Opponent</th><th class="n">Result</th>${elo && elo.by ? `<th class="n">Elo</th>` : ""}</tr></thead><tbody>${p.hist.map(h => {
          const day = days && days.find(x => x.hs[0] === h);
          const o = h.opp != null ? m.players.get(h.opp) : null;
          return `${day ? `<tr class="lv-day"><td colspan="2">${day.l}</td><td class="n">${day.rec}</td>${elo && elo.by ? "<td></td>" : ""}</tr>` : ""}<tr class="${h.opp != null ? "tap " : ""}${isMine(h.opp) ? "me" : ""}"${h.opp != null ? ` data-player="${h.opp}"` : ""}><td class="lv-muted">${esc(shortRound(roundLabel(m, h.g)))}</td>
            <td class="lv-pl">${h.opp != null ? who(h.opp, h.oppName, (o && o.pair) || h.oppPair, esc((o && o.archetype) || "")) : `<span class="lv-muted">${h.res === "B" ? "Bye" : "No opponent"}</span>`}</td>
            <td class="n ${resClass(h.res)}">${esc(resText(h))}</td>${elo && elo.by ? eloCell(elo.by.get(h.g)) : ""}</tr>`;
        }).join("")}</tbody></table>${elo && elo.by ? `<p class="lv-note">Career Elo is <a href="https://elorcana.com" target="_blank" rel="noopener">eLorcana</a>'s. A dash: a bye, an intentional draw, or an opponent it hasn't rated.</p>` : ""}` : `<div class="${EV.partial ? "lv-load" : "lv-empty"}">${EV.partial ? "Loading every round…" : "No rounds yet."}</div>`)}
        ${[...vs.keys()].some(Boolean) ? box("Record by ink pair faced", `<ul class="lv-list">${[...vs].sort((a, b) => (b[1].w + b[1].l + b[1].d) - (a[1].w + a[1].l + a[1].d)).map(([k, r]) => `<li>${k ? `<span class="lv-pair">${inks(k)} ${esc(E.pairLabel(k))}</span>` : `<span class="lv-muted">Not posted</span>`}<span class="grow"></span><b>${r.w}-${r.l}${r.d ? "-" + r.d : ""}</b></li>`).join("")}</ul>`) : ""}
        ${careerStrip(uid)}
      </div>
    </div>`);
}

/** The same window before the Play Hub has answered (seconds, for an event nobody opened lately): from a player's
    page we already hold their finish, and the archive has their rounds. showPlayer fills it in. */
function earlyPlayer(id, uid) {
  const got = uid && LOADED.has(`/player/${uid}`) && profileOf(uid), e = ready(got) && got.events.find(x => x.id === id);
  if (!e) return;
  const opp = LOADED.has(`/opponents/${uid}`) ? opponentsOf(uid, got) : null, ms = Array.isArray(opp) ? opp.flatMap(o => o.m.filter(x => x.e.id === id).map(x => ({ ...x, o }))).sort((a, b) => a.round - b.round) : [], pair = eventsOf(uid, got).find(x => x.id === id)?.pair || e.pair;
  popFrame(got.player.handle, `${popHead(got.player.handle, `${pair ? `${inks(pair)} ${esc(E.pairLabel(pair))} · ` : ""}${esc(C.titleOf(e).full)}`)}
    ${sumBar([...(C.isLcq(e) ? [{ k: "main", l: "Finish", ...(C.podFinish(e) || { v: "Round 1" }), n: "" }] : e.place > 0 ? [{ k: "main", l: "Finish", v: ord(e.place), of: `of ${fmtN(e.players)}`, n: shareText(e) }] : []), ...(C.played(e) ? [{ k: "", l: "Record", v: recW(e), n: "" }] : []), ...(e.elo_after != null ? [{ k: "", l: "Career Elo", v: e.elo_after.toFixed(0), mv: e.elo_after - e.elo_before, n: `was ${e.elo_before.toFixed(0)}` }] : [])])}
    <div class="lv-pw"><div><section class="lv-card"><h2>Decklist</h2><div class="lv-load">Loading the list…</div></section></div><div><section class="lv-card"><h2>Rounds</h2>${ms.length ? `<table class="lv-t lv-rds"><thead><tr><th></th><th>Opponent</th><th class="n">Result</th></tr></thead><tbody>${ms.map(x => `<tr><td class="lv-muted">${x.round}</td><td class="lv-pl">${x.pair ? inks(x.pair) : ""} <b>${esc(x.o.handle)}</b></td><td class="n ${RES_TXT[x.res][1]}">${RES_TXT[x.res][0]}</td></tr>`).join("")}</tbody></table>` : `<div class="lv-load">Loading every round…</div>`}</section></div></div>`);
}

// ---------- pictures to share (live/report.mjs draws them; the words are put together here) ----------
const PIC = { image: u => SITE.image(u), qr: t => SITE.qr(t) };
const HERE = "packs.ink", MAKE = `${HERE}/player`; // what a posted picture points at, wherever it was made
// ---------- a picture on screen ----------
// The button draws it and shows it; Copy hands it over. It lies over whatever is open and has its own
// history entry, so Back closes just the picture.
let PICT = null; // {name, copied, blob, src}
async function showPicture(name, title, copied, make) {
  if ($(".lv-pic")) return;
  const from = document.activeElement, box = document.createElement("div"), me = PICT = { name, copied, from };
  box.className = "lv-pic"; box.innerHTML = `<div class="lv-pic-b" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="lv-pic-h"><b class="grow">${esc(title)}</b><button class="lv-b on" data-act="piccopy" disabled>${matchMedia("(pointer:coarse)").matches && navigator.share ? "Copy or share" : "Copy image"}</button><button class="lv-b lv-x" data-act="picx" aria-label="Close">✕</button></div><div class="lv-pic-i" aria-live="polite"><div class="lv-load">Drawing the picture…</div></div></div>`;
  ROOT.appendChild(box); document.body.style.overflow = "hidden"; $(".lv-x", box).focus({ preventScroll: true });
  history.pushState({ ...history.state, lvPic: 1 }, "");
  try {
    const blob = await make();
    if (PICT !== me) return;
    me.blob = blob; me.src = URL.createObjectURL(blob);
    $(".lv-pic-i", box).innerHTML = `<img src="${me.src}" alt="${esc(title)}">`; const b = $("[data-act=piccopy]", box); b.disabled = false; b.focus({ preventScroll: true });
  } catch (e) { if (PICT === me) $(".lv-pic-i", box).innerHTML = `<div class="lv-err">${esc((e && e.message) || "The picture didn't draw just now.")}</div>`; }
}
/** Inside the click: the browser only hands over the clipboard then. */
const copyPicture = () => PICT && PICT.blob && SITE.deliver(Promise.resolve(PICT.blob), { name: `packsink-${PICT.name}.png`, copiedMsg: PICT.copied });
const closePicture = () => (history.state && history.state.lvPic ? history.back() : dropPicture());
function dropPicture() {
  const box = $(".lv-pic"), p = PICT;
  if (!box) return false;
  PICT = null; box.remove(); if (p && p.src) URL.revokeObjectURL(p.src);
  if (!$(".lv-pop")) document.body.style.overflow = "";
  if (p && p.from && p.from.isConnected) p.from.focus({ preventScroll: true });
  return true;
}
const bigArt = u => (u ? u.replace("/normal/", "/large/").replace("/small/", "/large/") : null);
/** A deck's cards, the ones it is known by first: the rare, expensive characters it plays the
    most copies of. Each {name, qty, img, art}. */
function faces(deck) {
  const hits = SITE && SITE.find(deck.cards);
  if (!hits) return [];
  return deck.cards.map((c, i) => ({ name: c[0] + (c[1] ? " - " + c[1] : ""), qty: c[2], h: hits[i], score: E.faceScore(c, hits[i] && hits[i].rarity) }))
    .filter(c => c.h && c.h.art).sort((a, b) => b.score - a.score).map(c => ({ name: c.name, qty: c.qty, img: c.h.img, art: c.h.art, full: c.h.full }));
}
const until = async (ok, ms) => { for (const t = Date.now(); !ok() && Date.now() - t < ms;) await new Promise(r => setTimeout(r, 120)); };
async function eventPicture(uid) {
  const id = EV.id, deckId = EV.model.players.get(uid).deck;
  await until(() => EV.id !== id || ((!deckId || EV.decks[deckId] || EV.noList.has(deckId)) && SITE.ready() && (!finished(EV.model.event) || load(`/elo/${id}`, 60) !== "loading")), 8000);
  if (EV.id !== id) throw new Error("left the event");
  const m = EV.model, p = m.players.get(uid), ev = m.event, pair = p.pair || pkPair(uid), deck = deckId && EV.decks[deckId], elo = (eloOf(m) || new Map()).get(uid);
  const [fin, ...rest] = summaryOf(uid), hits = deck && SITE.find(deck.cards), face = deck && faces(deck)[0];
  const days = daysOf(m, p), move = x => ({ t: signed1(x), k: x > 0 ? "w" : x < 0 ? "l" : "" });
  const day = String(ev.start || "").slice(0, 10), sig = !face && p.archetype && artOf(sigOf(pair, p.archetype)), promo = !pair && setCard({ name: ev.name, date: day }); // nothing known of their deck: the promo of that season's set, as on a player report
  // What each opponent was on. The page may still be reading a thousand lists; these few are asked for now.
  const foes = [...new Set(p.hist.map(h => h.opp))].map(u => m.players.get(u)).filter(o => o && o.deck && !o.archetype), read = foes.length ? await Promise.race([fetchLists(foes.map(o => o.deck)).catch(() => ({})), new Promise(r => setTimeout(r, 9000, {}))]) : {};
  const archOf = o => (o ? o.archetype || (read[o.deck] && E.classifyDeck(read[o.deck], day, ev.format).archetype) || "" : "");
  // Our deck image, minus its title row: the report has already said who and where.
  const list = deck && hits ? await SITE.deckShot(posterDeck(uid)).catch(() => null) : null;
  return eventReport({
    event: evShort(ev), when: [fmtDate(day), C.placeOf(ev).text, plural(fieldOf(m), "player")].filter(Boolean).join(" · "),
    name: p.name, inks: pair ? pair.split("-") : [], deck: pair ? (p.archetype ? archKeyLabel(`${pair}|${p.archetype}`) : E.pairLabel(pair)) : "",
    finish: fin, stats: rest.filter(c => rest.length < 6 || !/^Opponents/.test(c.l)).map(c => ({ ...c, mv: c.mv != null ? move(c.mv) : null })),
    hasElo: !!(elo && elo.by), parts: (days || [{ hs: p.hist }]).map(x => ({ l: x.l, rec: x.rec, rounds: x.hs.map(h => {
      const o = h.opp != null ? m.players.get(h.opp) : null, op = (o && o.pair) || h.oppPair, x = elo && elo.by && elo.by.get(h.g);
      return { r: shortRound(roundLabel(m, h.g)), inks: op ? op.split("-") : [], name: h.opp != null ? h.oppName || (o && o.name) || "Unknown" : h.res === "B" ? "Bye" : "No opponent", dim: h.opp == null,
        arch: archOf(o), deck: op ? archKeyLabel(`${op}${archOf(o) ? "|" + archOf(o) : ""}`) : "", res: resText(h), k: h.res === "W" || h.res === "B" ? "w" : h.res === "L" ? "l" : h.res === "D" ? "d" : "", elo: x == null ? null : move(x) };
    }) })),
    list,
    count: deck ? deck.cards.reduce((a, c) => a + c[2], 0) : 0,
    hero: bigArt(face ? face.art : promo ? (SITE.printing(promo.set, promo.num) || {}).art : sig), url: `https://${HERE}/${uid}-${ev.id}`, shown: `${HERE}/${uid}-${ev.id}`, make: MAKE,
  }, PIC);
}

// Browsing decks: the window steps through the list it was opened from (Best Ofs, standings,
// a bracket), so nobody closes, scrolls and taps for each one.
let SEQ = [];
function stepper(uid) {
  const i = SEQ.indexOf(uid);
  if (i < 0 || SEQ.length < 2) return "";
  const b = (d, l, g) => `<button class="lv-b lv-x" data-step="${d}" aria-label="${l}" title="${l}" ${SEQ[i + d] ? "" : "disabled"}>${g}</button>`;
  return `<span class="lv-seq">${b(-1, "Previous", "‹")}<span class="lv-sub">${i + 1} of ${SEQ.length}</span>${b(1, "Next", "›")}</span>`;
}
function step(d) {
  const k = Q().get("e") ? "p" : "l", at = SEQ.indexOf(k === "p" ? Number(Q().get("p")) : Q().get("l")), next = SEQ[at + d];
  if (at < 0 || !next) return;
  go({ ...cur(), [k]: next }, { replace: true, keepScroll: true });
}

/** Highlight missing on the deck image under it. Signed out there is no collection to hold it against. */
const missBtn = () => { if (!SITE || !SITE.signedIn()) return ""; const on = SITE.missing(); return `<button class="lv-b ${on ? "on" : ""}" data-act="missing" aria-pressed="${on}" title="Fade the cards you don't own enough of">Highlight missing</button>`; };
const listText = deck => deck.cards.map(c => `${c[2]} ${c[0]}${c[1] ? ` - ${c[1]}` : ""}`).join("\n");
/** A player's list as the Packs.Ink deck image: every card opens, and the list saves to My Decks. */
function deckCard(uid, deck) {
  const n = deck.cards.reduce((a, c) => a + c[2], 0), page = pkDeckUrl(pkRow(uid)), mine = EV.saved.get(uid);
  const hits = SITE && SITE.find(deck.cards), lost = hits ? deck.cards.filter((c, i) => !hits[i]) : [];
  return `<section class="lv-card"><h2>Decklist<span class="lv-hs">${n} cards</span></h2>
    <div class="lv-acts" style="margin-bottom:12px">${!SITE ? "" : mine ? `<a class="lv-b on" href="/decks?deck=${esc(mine)}">Open in My Decks ›</a>` : `<button class="lv-b on" data-act="savelist" data-uid="${uid}">Save to my decks</button>`}
      <button class="lv-b" data-act="copylist" data-uid="${uid}">Copy list</button>${hits ? `<button class="lv-b" data-act="deckimage" data-uid="${uid}">Full image</button>${missBtn()}` : ""}${page ? `<a class="lv-b" href="${esc(page)}">Deck page ›</a>` : ""}</div>
    ${lost.length ? `<p class="lv-note">Not in our card database, so not in the image: ${esc(lost.map(c => `${c[2]} ${c[0]}${c[1] ? ` - ${c[1]}` : ""}`).join(", "))}.</p>` : ""}
    ${hits ? `<div class="lv-poster" data-uid="${uid}"></div>` : `<div class="lv-load">Loading the cards…</div>`}</section>`;
}
// The deck image is the site's own poster component, drawn by the app into one element that
// outlives refills of the window (a live event refills it every few seconds).
const POSTER = { key: "", el: null, h: 0 };
function posterDeck(uid) {
  const m = EV.model, p = m.players.get(uid), deck = EV.decks[p.deck], hits = SITE.find(deck.cards), T = C.titleOf(m.event);
  const row = pkRow(uid), f = String(m.event.format || "") + " " + m.event.name;
  return { id: p.deck, page: row && row.deck ? { id: row.deck, token: row.token } : null,
    cards: hits.map((h, i) => h && { card_id: h.id, quantity: deck.cards[i][2] }).filter(Boolean),
    ctx: { tournament_name: T.full, place: finished(m.event) && p.place ? ord(p.place) : "", num_players: m.standings.length || null, player_name: p.name,
      tournament_format: /sealed/i.test(f) ? "sealed" : /infinity/i.test(f) ? "infinity" : "core", event_date: String(m.event.start || "").slice(0, 10) } };
}
function placePoster() {
  const slot = $(".lv-pop .lv-poster") || $("#lvPage .lv-poster");
  const under = $("#lvPage .lv-poster");
  if (under && POSTER.h) under.style.minHeight = POSTER.h + "px";
  if (!slot) return dropPoster();
  const compact = slot.clientWidth < 560, d = slot.dataset.avg ? avgPoster(slot.dataset.avg) : slot.dataset.list ? listPoster() : posterDeck(Number(slot.dataset.uid)), key = JSON.stringify([d, compact]);
  if (POSTER.key !== key) {
    if (!POSTER.el) POSTER.el = document.createElement("div");
    POSTER.key = key;
    SITE.poster(POSTER.el, d, compact);
  }
  slot.append(POSTER.el);
}
function dropPoster() { if (POSTER.el) SITE.poster(null); POSTER.key = ""; POSTER.el = null; }
function saveList(uid, el) {
  const m = EV.model, p = m.players.get(uid), saved = EV.saved;
  return saveDeck(el, [p.name, C.titleOf(m.event).full, p.place ? `#${p.place}` : ""].filter(Boolean).join(" - "), listText(EV.decks[p.deck]), id => saved.set(uid, id));
}
async function saveDeck(el, name, text, keepId) {
  if (!SITE.signedIn()) return SITE.signIn();
  if (!SITE.ready()) return toast("The card catalog is still loading. Try again in a moment.");
  el.disabled = true; el.textContent = "Saving…";
  try {
    const out = await SITE.save(name, text);
    keepId(out.id);
    toast(out.missing.length ? `Saved, but ${plural(out.missing.length, "line")} didn't match our catalog: ${esc(out.missing.slice(0, 4).join(", "))}` : `${glyph("check")} Saved to your decks.`,
      { action: { label: "Open", run: () => SITE.openDeck(out.id) } });
  } catch (e) { toast(`Couldn't save the deck: ${esc(e.message || "try again")}`); }
  rerender();
}

// ---------------------------------------------------------------------------------------
// a player's page: circuit first, then Set Championships, then everything else (folded).
const profileOf = (uid, onReady) => keep(`/player/${uid}`, 30, () => getJSON(`/player/${uid}`), onReady);
const recW = s => `${s.w}-${s.l}${s.d ? "-" + s.d : ""}`;
const signed = v => (v > 0 ? "+" : v < 0 ? "−" : "±") + Math.abs(v).toFixed(0);
const moveCls = v => (v > 0 ? "lv-w" : v < 0 ? "lv-l" : "lv-muted");
// Registered and never sat down (0-0) is not an event played. Set Championships often carry a
// place without a record, so those stay.
const playedEvents = evs => evs.filter(e => C.played(e) || (e.place > 0 && C.categoryOf(e) !== "circuit"));
const inCat = (evs, k) => evs.filter(e => C.categoryOf(e) === k);
const kpi = (label, value, note = "", attrs = "") => `<div class="lv-kpi" ${attrs}><div class="lv-kpi-l">${label}</div><div class="lv-kpi-v">${value}</div><div class="lv-kpi-n">${note || "&nbsp;"}</div></div>`;

/** The middle one of a player's circuit finishes, as a share of the field. */
function usualFinish(evs) { const s = inCat(evs, "circuit").map(PS.finishShare).filter(x => x != null).sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : null; }
const bigFinish = evs => (circuitAwards(evs).find(a => a.cut) || {}).e || null;
/** The top of a player's page: what they are known for first. Set Championship players keep their circuit numbers after it. */
function pageHeadline(uid, evs, sc, lead) {
  const all = headline(uid, evs);
  if (lead !== "sets" || !inCat(evs, "circuit").length) return all;
  return [...headline(uid, sc, bigFinish(evs)), ...all.filter(c => /standing$|^Career|^Circuit/.test(c.l))];
}
/** Counts for a heading: "1 title · 4 Top 8s · 6 top cuts · 3 Day 2s". Zero is left out. */
const tally = l => l.filter(([n]) => n).map(([n, one]) => plural(n, one)).join(" · ");
/** Every set they played Set Championships for: how often, the record and the best finish. */
function seasonsTable(seasons) {
  return `<table class="lv-t lv-sbs"><thead><tr><th>Set</th><th class="n">Played</th><th class="n">Record</th><th class="n">Win %</th><th class="n">Best</th></tr></thead><tbody>${seasons.map(s => { const g = s.w + s.l + s.d; return `<tr><td>${esc(s.set)}</td><td class="n">${s.played}</td><td class="n">${g ? recW(s) : "–"}</td><td class="n">${g ? pct(s.w / g) : "–"}</td><td class="n">${s.tops[0] ? timesOf(s.tops[0]) : "–"}</td></tr>`; }).join("")}</tbody></table>`;
}
/** An event in few words. A store's own name for its Set Championship is a sentence, so that is the set and the store. */
const atOf = e => (C.isLcq(e) ? `${C.stopOf(e).name} LCQ` : (e.tier === "setchamp" && [setOf(e), e.store].filter(Boolean).join(" at ")) || evShort(e));
/** The numbers a player's page leads with (the shape summaryOf gives), from the circuit, or from Set
    Championships for someone who only plays those. low: true = left off a picture meant to be shown off.
    big: a finish that outranks these events, so nobody's Top 16 at a DLC hides behind a win at a store. */
function headline(uid, evs, big = null) {
  const n = NOW_SEASON(), all = inCat(evs, "circuit"), store = !all.length, cir = store ? inCat(evs, "setchamp") : all, s = PS.sectionStats(cir), el = store ? null : PS.eloStats(cir), mine = store ? [] : cir.filter(e => C.seasonOf(e) === n), out = [];
  if (!cir.length && !circuitAwards(evs).length) return out;
  const st = standingsOf(n), at = mine.length ? placeIn(n, uid) : null, label = C.seasonByN(n).label, mid = usualFinish(evs);
  const top = big || (circuitAwards(evs)[0] || {}).e || [...cir].filter(e => e.place > 0).sort((a, b) => C.finishScore(b) - C.finishScore(a))[0], run = [...cir].filter(C.played).sort((a, b) => b.w - a.w || a.l - b.l)[0];
  // Nobody's page opens on "489th of 560": below the middle, the best record says more.
  if (top && (PS.finishShare(top) <= 0.5 || !run)) out.push({ k: "main", l: "Best finish", ...(C.isLcq(top) ? { v: circuitAwards([top])[0].label, of: "" } : { v: ord(top.place), of: `of ${fmtN(top.players)}` }), n: atOf(top), href: href({ e: top.id, p: uid }) });
  else if (run) out.push({ k: "main", l: "Best run", v: recW(run), n: atOf(run), href: href({ e: run.id, p: uid }) });
  if (!cir.length) return out; // a Last Chance Qualifier and nothing else
  if (mine.length) { const ok = at && at !== "loading"; out.push({ k: "", l: `${label} standing`, v: at === "loading" ? "…" : ok ? ord(at.rank) : "–", of: ok && st.players ? `of ${fmtN(st.players)}` : "", n: ok ? `Season Elo ${Math.round(at.score)}` : "", low: !ok || at.rank * 2 > st.players }); }
  if (el) out.push({ k: "", l: "Career Elo", v: el.current.toFixed(0), n: `peak ${el.peak.toFixed(0)}`, low: el.current < 1500 });
  out.push({ k: "", l: store ? "Set Champ record" : "Circuit record", v: recW(s), n: s.winPct != null ? `${pct(s.winPct)} win rate` : "", low: !(s.winPct >= 0.5) });
  if (store && s.top8) out.push({ k: "", l: s.wins ? "Set Champ wins" : "Top 8s", v: String(s.wins || s.top8), n: s.wins ? plural(s.top8, "Top 8") : "" });
  if (!store && mid != null && mid <= 0.5) out.push({ k: "", l: "Usual finish", v: topPct(mid).replace("t", "T"), n: s.top8 ? plural(s.top8, "Top 8") : "" });
  return out;
}

// "Top 97%" says nothing: only the better half gets the share.
const shareText = e => (e.place && !C.isLcq(e) && PS.finishShare(e) <= 0.5 ? topPct(PS.finishShare(e)) : "");
function eventsTable(events, uid, { circuit = true } = {}) {
  const elo = events.some(e => e.elo_after != null), pair = events.some(e => e.pair);
  return `<table class="lv-t"><thead><tr><th class="lv-hide-s">Date</th><th>Event</th><th class="lv-hide-s">Where</th>${pair ? `<th><span class="lv-hide-s">Ink pair</span><span class="lv-only-s">Inks</span></th>` : ""}<th>Finish</th><th class="n lv-hide-s">Record</th>${elo ? `<th class="n lv-hide-s">Career Elo</th>` : ""}</tr></thead>
    <tbody>${events.map(e => {
      const t = C.titleOf(e), pl = C.placeOf(e).text, venue = !C.stopOf(e) && e.store ? e.store : "", mv = e.elo_after != null ? e.elo_after - e.elo_before : null;
      return `<tr class="hov"><td class="c-date lv-sub lv-hide-s">${esc(fmtDate(e.date))}</td>
      <td class="c-ev"><a href="${href({ e: e.id, p: uid })}">${esc(t.full)}</a>${circuit ? ` <span class="lv-hide-s">${kindPill(e)}</span>` : ""}<div class="lv-sub lv-only-s">${esc([fmtDate(e.date), pl].filter(Boolean).join(" · "))}</div></td>
      <td class="lv-hide-s">${esc(pl)}${venue ? `<div class="lv-sub">${esc(venue)}</div>` : ""}</td>
      ${pair ? `<td>${e.pair ? `<span class="lv-pair">${inks(e.pair)}<span class="lv-hide-s">${esc(E.pairLabel(e.pair))}</span></span>` : `<span class="lv-muted lv-hide-s">Not posted</span>`}</td>` : ""}
      <td style="white-space:nowrap">${placeOfField(e)}<div class="lv-sub">${shareText(e)}<span class="lv-only-s">${shareText(e) ? " · " : ""}${recW(e)}</span></div></td><td class="n lv-hide-s">${C.played(e) ? recW(e) : "–"}</td>
      ${elo ? `<td class="n lv-hide-s">${mv != null ? `${e.elo_after.toFixed(0)} <span class="${moveCls(mv)}">${signed(mv)}</span>` : "–"}</td>` : ""}</tr>`;
    }).join("")}</tbody></table>`;
}
function moreButton(key, total) { return total > STATE[key] ? `<button class="lv-b" style="margin-top:12px" data-set="${key}=1000">Show all ${total}</button>` : ""; }

// Charts are drawn at the size they are shown, so their text stays readable on a phone.
const chartW = cols => { const w = (ROOT && ROOT.clientWidth) || 360; return Math.round(Math.max(260, w <= 900 || cols === 1 ? w - 34 : (w - 14) / 2 - 34)); };
function eloChart(el) {
  const pts = el.series, n = pts.length;
  if (n < 2) return "";
  const vals = [el.start, ...pts.map(p => p.after)], lo = Math.floor((Math.min(...vals) - 20) / 50) * 50, hi = Math.ceil((Math.max(...vals) + 20) / 50) * 50;
  const W = chartW(2), H = 190, L = 38, R = 12, T = 10, B = 22;
  const x = i => L + (i * (W - L - R)) / (n - 1), y = v => T + (1 - (v - lo) / (hi - lo)) * (H - T - B), step = hi - lo > 300 ? 100 : 50, slot = (W - L - R) / (n - 1);
  const ticks = []; for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) ticks.push(v);
  return `<svg class="lv-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Elo after each rated event, from ${pts[0].after.toFixed(0)} to ${el.current.toFixed(0)}">
    ${ticks.map(v => `<line x1="${L}" x2="${W - R}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" stroke="var(--border)"/><text x="${L - 6}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end">${v}</text>`).join("")}
    <path d="${pts.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.after).toFixed(1)}`).join("")}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round"/>
    ${pts.map((p, i) => `<g data-tip="${esc(`${p.after.toFixed(0)} (${signed(p.after - p.before)})\n${C.titleOf(p).full}\n${fmtDate(p.date)}${p.place ? ` · ${ord(p.place)} of ${fmtN(p.players)}` : ""}`)}">
      <rect class="hit" x="${(x(i) - slot / 2).toFixed(1)}" y="0" width="${slot.toFixed(1)}" height="${H}"/><circle class="pt" cx="${x(i).toFixed(1)}" cy="${y(p.after).toFixed(1)}" r="${n > 40 ? 2.5 : 4}" fill="var(--accent)"/></g>`).join("")}
    <text x="${L}" y="${H - 5}">${esc(monthOf(pts[0].date))}</text><text x="${W - R}" y="${H - 5}" text-anchor="end">${esc(monthOf(pts[n - 1].date))}</text></svg>`;
}
const monthOf = d => new Date(d.slice(0, 7) + "-15T12:00:00Z").toLocaleDateString("en-US", { month: "short", year: "numeric" });
// One bar per circuit event, oldest first: the share of the field finished behind the player.
function formChart(cir) {
  const f = cir.filter(e => e.place > 0).slice(0, chartW(2) < 420 ? 10 : 16).reverse(), n = f.length;
  if (n < 2) return "";
  const W = chartW(2), H = 190, T = 18, B = 6, slot = (W - 8) / n, bw = Math.min(34, slot - 5);
  return `<svg class="lv-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Finishes at the last ${n} circuit events">
    ${f.map((e, i) => {
      const h = Math.max(3, (1 - PS.finishShare(e)) * (H - T - B)), x = 4 + i * slot + (slot - bw) / 2;
      return `<g data-tip="${esc(`${ord(e.place)} of ${fmtN(e.players)} (${topPct(PS.finishShare(e))})\n${C.titleOf(e).full}\n${fmtDate(e.date)} · ${recW(e)}`)}"><rect class="hit" x="${(4 + i * slot).toFixed(1)}" y="0" width="${slot.toFixed(1)}" height="${H}"/>
        <rect class="pt" x="${x.toFixed(1)}" y="${(H - B - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="3" fill="${e.place <= 8 ? "var(--accent)" : "var(--text-muted)"}" opacity="${e.place <= 8 ? 1 : 0.55}"/>
        <text x="${(x + bw / 2).toFixed(1)}" y="${(H - B - h - 5).toFixed(1)}" text-anchor="middle">${e.place}</text></g>`;
    }).join("")}</svg><p class="lv-note">The last ${n} circuit events, oldest first. Taller is better: a full bar beat the whole field. Gold is a Top 8. ${matchMedia("(hover: hover)").matches ? "Hover" : "Tap"} a bar for the event.</p>`;
}
function decksCard(s) {
  if (!s.decks.length) return "";
  return `<section class="lv-card"><h2>Ink pairs played<span class="lv-hs">${s.decksKnown} of ${plural(s.events, "event")}</span></h2><table class="lv-t"><thead><tr><th>Ink pair</th><th class="n">Events</th><th class="n">Record</th><th class="n">Win %</th><th class="lv-hide-s">Best</th></tr></thead><tbody>
    ${s.decks.map(k => { const g = k.w + k.l + k.d; return `<tr><td>${deckLink(k.pair)}</td><td class="n">${k.events}</td><td class="n">${recW(k)}</td><td class="n">${g ? pct(k.w / g) : "–"}</td><td class="lv-hide-s">${k.best ? placeOfField(k.best) : ""}</td></tr>`; }).join("")}</tbody></table></section>`;
}
// ---------- opponents: everyone they have been paired with at the events on record (circuit and Set Championships), and each meeting ----------
const OPP = { uid: 0, q: "", show: 8, open: new Set() };
/** Everyone `uid` has met, most often first: [{uid, handle, w, l, d, m: [{e, round, res, pair}] newest first}]. */
function opponentsOf(uid, got) {
  const d = load(`/opponents/${uid}`);
  if (!ready(d)) return d;
  if (d.rows) return d.rows;
  const by = new Map(got.events.map(e => [e.id, e]));
  return d.rows = d.opponents.map(([u, handle, ms]) => { const c = { w: 0, l: 0, d: 0 }, m = ms.map(([id, round, res, pair]) => { c[res === "x" ? "l" : res]++; return { e: by.get(id), round, res, pair }; }).filter(x => x.e); return { uid: u, handle: handle || `Player ${u}`, ...c, m }; }).filter(r => r.m.length);
}
const meetLine = uid => x => `<li><span class="grow"><a href="${href({ e: x.e.id, p: uid })}">${esc(atOf(x.e))}</a> <span class="lv-sub">${esc(fmtDate(x.e.date))} · round ${x.round}</span></span>${x.pair ? inks(x.pair) : ""}<b class="${RES_TXT[x.res][1]}">${RES_TXT[x.res][0]}</b></li>`;
/** One box for both: opponents by name with every meeting, and anyone else to compare with. */
function opponentsCard(uid, got) {
  if (OPP.uid !== uid) Object.assign(OPP, { uid, q: "", show: 8, open: new Set() });
  const all = opponentsOf(uid, got), k = CMP.q.trim().toLowerCase(), l = Array.isArray(all) ? all.filter(r => !k || r.handle.toLowerCase().includes(k)) : [], met = new Set(Array.isArray(all) ? all.map(r => r.uid) : []);
  const row = r => { const on = OPP.open.has(r.uid), n = r.m.length, one = r.m[0];
    return `<li class="${on ? "on" : ""}"><button class="lv-op" data-act="opp" data-uid="${r.uid}" aria-expanded="${on}"><span class="grow"><b>${esc(r.handle)}</b><span class="lv-sub">${n > 1 ? `${n} matches, last ` : ""}${esc(atOf(one.e))}, ${esc(monthOf(one.e.date))}</span></span><b class="${moveCls(r.w - r.l)}">${recW(r)}</b></button>
      ${on ? `<ul class="lv-meet">${r.m.map(meetLine(uid)).join("")}</ul><p class="lv-acts"><a class="lv-b" href="${href({ player: uid, vs: r.uid })}">Compare the two</a><a class="lv-b" href="${href({ player: r.uid })}">${esc(r.handle)}'s page</a></p>` : ""}</li>`; };
  const others = k.length > 1 && CMP.res ? CMP.res.filter(p => p.uid !== uid && !met.has(p.uid)).slice(0, 5) : [];
  return `<section class="lv-card" id="plOpp"><h2>Opponents<span class="lv-hs">${Array.isArray(all) ? `${fmtN(all.length)} faced` : ""}</span></h2>
    <input class="lv-input" id="cmpQ" type="search" autocomplete="off" placeholder="Find an opponent, or anyone to compare with" value="${esc(CMP.q)}" aria-label="An opponent's name">
    ${all === "loading" ? `<div class="lv-load">Loading their opponents…</div>` : l.length ? `<ul class="lv-list lv-ops">${l.slice(0, OPP.show).map(row).join("")}</ul>${l.length > OPP.show ? `<button class="lv-b" style="margin-top:12px" data-act="oppmore">Show ${l.length > OPP.show + 50 ? "50 more" : `all ${l.length}`}</button>` : ""}` : k && Array.isArray(all) ? `<p class="lv-note">${esc(got.player.handle || "They")} hasn't played anyone by that name in the events on record.</p>` : ""}
    ${others.length ? `<h3 class="lv-h3">Not faced yet</h3><ul class="lv-list">${others.map(p => `<li><a class="lv-li" href="${href({ player: uid, vs: p.uid })}"><span class="grow"><b>${esc(p.handle)}</b></span><span class="lv-sub">${plural(p.circuit, "circuit event")} · Compare</span></a></li>`).join("")}</ul>` : ""}</section>`;
}

// Every meeting of two players (circuit events: the crawl keeps their matches).
const RES_TXT = { w: ["Won", "lv-w"], l: ["Lost", "lv-l"], d: ["Draw", "lv-d"], x: ["Double loss", "lv-l"] };
function h2hBlock(a, b) {
  const d = load(`/h2h/${a.player.uid}/${b.player.uid}`);
  if (d === "loading") return `<h3 class="lv-h3">Head to head</h3><div class="lv-load">Loading…</div>`;
  if (d.error) return "";
  const ms = d.meetings || [], c = { w: 0, l: 0, d: 0 };
  for (const m of ms) c[m.res === "x" ? "l" : m.res]++;
  const pc = p => (p ? inks(p) : `<span class="lv-muted">–</span>`);
  return `<h3 class="lv-h3">Head to head: ${ms.length ? `${esc(a.player.handle)} is ${recW(c)} in ${plural(ms.length, "match", "matches")}` : "never paired in the events on record"}</h3>
    ${ms.length ? `<table class="lv-t"><thead><tr><th>Event</th><th class="n">Round</th><th>${esc(a.player.handle)}</th><th class="n">Inks</th></tr></thead><tbody>
      ${ms.map(m => `<tr><td class="c-ev"><a href="${href({ e: m.event_id, p: a.player.uid })}">${esc(C.titleOf({ ...m, id: m.event_id }).full)}</a><div class="lv-sub">${esc(fmtDate(m.date))}</div></td><td class="n">${m.round}</td>
        <td class="${RES_TXT[m.res][1]}">${RES_TXT[m.res][0]}</td><td class="n">${pc(m.a_pair)} <span class="lv-sub">v</span> ${pc(m.b_pair)}</td></tr>`).join("")}</tbody></table>` : ""}`;
}
function compareCard(a, b) {
  const evA = playedEvents(a.events), evB = playedEvents(b.events), A = PS.profileStats(evA), B = PS.profileStats(evB), sh = PS.sharedEvents(evA, evB), n = NOW_SEASON();
  const sc = p => { const at = placeIn(n, p.player.uid); return at && at !== "loading" ? Math.round(at.score) : null; }, sA = sc(a), sB = sc(b);
  const row = (label, x, y, xv, yv) => `<tr><td class="lv-sub">${label}</td><td class="n ${xv > yv ? "lv-w" : ""}">${x}</td><td class="n ${yv > xv ? "lv-w" : ""}">${y}</td></tr>`;
  const uA = usualFinish(evA), uB = usualFinish(evB), share = u => (u == null ? "–" : topPct(u));
  return `<section class="lv-card"><h2>${esc(a.player.handle)} v ${esc(b.player.handle)}<span class="lv-hs"><a href="${href({ player: a.player.uid })}">Close</a></span></h2>
    <table class="lv-t"><thead><tr><th></th><th class="n">${esc(a.player.handle)}</th><th class="n">${playerLink({ uid: b.player.uid, handle: b.player.handle })}</th></tr></thead><tbody>
      ${sA || sB ? row(`${C.seasonByN(n).label} Elo`, sA || "–", sB || "–", sA || 0, sB || 0) : ""}
      ${A.elo || B.elo ? row("Career Elo", A.elo ? A.elo.current.toFixed(0) : "–", B.elo ? B.elo.current.toFixed(0) : "–", A.elo ? A.elo.current : 0, B.elo ? B.elo.current : 0) : ""}
      ${row("Circuit events", A.circuit.events, B.circuit.events, 0, 0)}
      ${row("Circuit record", `${recW(A.circuit)} · ${pct(A.circuit.winPct)}`, `${recW(B.circuit)} · ${pct(B.circuit.winPct)}`, A.circuit.winPct || 0, B.circuit.winPct || 0)}
      ${row("Usual finish", share(uA), share(uB), -(uA ?? 1), -(uB ?? 1))}
      ${row("Circuit Top 8s", A.circuit.top8, B.circuit.top8, A.circuit.top8, B.circuit.top8)}${row("Circuit wins", A.circuit.wins, B.circuit.wins, A.circuit.wins, B.circuit.wins)}
    </tbody></table>
    ${h2hBlock(a, b)}
    ${sh.rows.length ? `<h3 class="lv-h3">Events both played: ${esc(a.player.handle)} finished ahead at ${sh.aAhead}, ${esc(b.player.handle)} at ${sh.bAhead}</h3>
      <table class="lv-t"><thead><tr><th>Event</th><th class="n">${esc(a.player.handle)}</th><th class="n">${esc(b.player.handle)}</th></tr></thead><tbody>
      ${sh.rows.map(r => `<tr><td class="c-ev"><a href="${href({ e: r.id })}">${esc(C.titleOf(r).full)}</a><div class="lv-sub">${esc(fmtDate(r.date))} · ${plural(r.players, "player")}</div></td>
        ${[[r.a, r.b], [r.b, r.a]].map(([x, y]) => `<td class="n ${x.place && y.place && x.place < y.place ? "lv-w" : ""}">${x.place ? ord(x.place) : "–"}<div class="lv-sub">${recW(x)}</div></td>`).join("")}</tr>`).join("")}</tbody></table>` : ""}</section>`;
}
// The player card's career line, from their page's data.
function careerStrip(uid) {
  const got = profileOf(uid, () => { if (Number(Q().get("p")) === uid) rerender(); });
  if (got === "loading") return `<div class="lv-load">Loading their history…</div>`;
  if (got.error) return got.error === 404 ? `<p class="lv-note">No other circuit events or Set Championships on record.</p>` : "";
  // Only what came before this event (opening an older event must not count later ones).
  const ev = EV.model.event, day = String(ev.start || "").slice(0, 10);
  const cir = inCat(playedEvents(got.events), "circuit").filter(e => e.id !== ev.id && (!day || e.date <= day)), s = PS.sectionStats(cir);
  if (!s.events) return `<p class="lv-note">Their first circuit event on record.</p>`;
  return `<p class="lv-note"><b>Before this:</b> ${plural(s.events, "circuit event")}, ${recW(s)} (${pct(s.winPct)} win rate). Last finishes: ${cir.filter(e => e.place).slice(0, 5).map(e => `<a href="${href({ e: e.id, p: uid })}">${ord(e.place)} of ${fmtN(e.players)}</a>`).join(", ") || "none"}.</p>`;
}

// ---------- the top of a player's page: what they play, and what they have won ----------
/** The lists our Tournaments data holds for a player: Map of event id -> rows, or "loading". One question for a whole career. */
const listsOf = (uid, player, evs) => (SB ? load(`lists/${uid}`, 60, async () => {
  const names = [player.handle, ...(player.handles || []).map(h => h.handle)].filter(Boolean), ask = nameTerms(names);
  if (!ask.length) return new Map();
  const { data, error } = await SB.from("tournament_results_v").select(FIN_COLS).or(ask.map(t => `player_name.ilike.*${t}*`).join(",")).order("event_date", { ascending: false }).limit(1000);
  if (error) throw error;
  return listsByEvent(evs, names, data);
}) : new Map());
/** What a player played, each event with its `lists`; those also tell the ink pair where the Play Hub posted none. `wait`: still asking. */
function eventsOf(uid, got) {
  const evs = playedEvents(got.events), held = listsOf(uid, got.player, evs);
  if (held === "loading") return evs.map(e => ({ ...e, wait: true }));
  return ready(held) ? evs.map(e => { const l = held.get(e.id); return l ? { ...e, lists: l, pair: e.pair || pairOf(l[0].deck_inks) } : e; }) : evs;
}
/** The list a player brought to an event: the one our Tournaments page holds, else the Play Hub's. {id, deck} or {}. */
const deckAt = (e, uid) => e.wait ? "loading" : e.lists ? load(`deckpk/${e.lists[0].deck_id}`, 240, async () => { const id = "pk:" + e.lists[0].deck_id; return { id, deck: (await fetchLists([id]))[id] || null }; }) : load(`deckat/${e.id}/${uid}`, 240, async () => {
  const { event: ev, regs } = await getJSON(`/event/${e.id}`), me = regs.find(r => r[0] === uid);
  let id = me && me[8];
  if (me && !id) {
    const t = pickTournament((await getJSON(`/pklists?date=${e.date}`)).tournaments, { name: `${ev.name} ${(ev.store && ev.store.city) || ""}`, start: ev.start, players: regs.length });
    const row = t && matchPlayers(regs.map(r => ({ uid: r[0], name: r[1], place: r[7] })), t.rows).get(uid);
    if (row && row.deck) id = "pk:" + row.deck;
  }
  return { id, deck: id ? (await fetchLists([id]))[id] || null : null };
});
/** Their latest deck and the one they play most, from circuit events: [{label, pair, e, note, deck, faces}].
    One entry when they are the same ink pair. */
function playerDecks(uid, evs) {
  const cir = inCat(evs, "circuit"), last = cir.find(e => e.pair), top = PS.sectionStats(cir).decks[0];
  if (!last) return [];
  const same = top.pair === last.pair, at = (e, label, note) => {
    const got = deckAt(e, uid), deck = ready(got) ? got.deck : null, cls = deck && E.classifyDeck(deck, e.date, e.lists ? e.lists[0].tournament_format : "core"), named = !deck && got !== "loading" && archsOf().find(a => a.k === e.pair);
    const own = deck ? faces(deck) : [], art = own.length ? null : named && artOf(named.sig); // no list: the card that ink pair's usual deck is known by
    return { label, note, pair: e.pair, e, arch: cls && cls.pair === e.pair ? cls.archetype : null, busy: got === "loading", faces: own.length ? own : art ? [{ name: named.sig, img: art, art }] : [] };
  };
  const often = `${plural(top.events, "event")} · ${recW(top)}`, low = top.l > top.w; // low: a losing record stays off the pictures
  if (same) return [{ ...at(last, top.events > 1 ? "Latest and most played" : "Latest deck", often), low }];
  const e = cir.find(x => x.pair === top.pair);
  return [at(last, "Latest deck", ""), { ...at(e, "Most played", often), low }];
}
// Does the Play Hub show this player's list? A known ink pair doesn't say so: London and Tampa's
// Main Event 2 took their lists down afterwards. False until it has answered.
const hubHas = (e, uid) => { const h = load(`hubhas/${e.id}/${uid}`, 240, async () => { const me = (await getJSON(`/event/${e.id}`)).regs.find(r => r[0] === uid); return { yes: !!(me && me[8]) }; }); return ready(h) && h.yes; };
/** Every list on record, newest first, each a tap away. */
function listsCard(uid, evs) {
  const rows = evs.flatMap(e => e.lists ? e.lists.map(r => ({ e, pair: pairOf(r.deck_inks), id: r.deck_id, l: r.deck_id, f: r.tournament_format })) : e.pair && !e.wait && hubHas(e, uid) ? [{ e, pair: e.pair, l: `${e.id}-${uid}` }] : []);
  if (!rows.length) return "";
  const ids = rows.map(r => r.id).filter(Boolean), of = SITE && SITE.ready() && ids.length ? load(`names/${uid}/${ids.length}`, 240, () => SITE.lists(ids.map(id => "pk:" + id))) : null;
  const row = r => { const d = r.id && ready(of) && of["pk:" + r.id], v = d ? E.classifyDeck(d, r.e.date, r.f).archetype || "" : "", t = r.f && r.f !== "core" ? r.f[0].toUpperCase() + r.f.slice(1) : "";
    return `<li><a class="lv-li" href="${listHref(r.l)}">${r.pair ? inks(r.pair) : ""}<span class="grow"><b>${esc([r.pair ? E.pairLabel(r.pair) : t || "Deck", v].filter(Boolean).join(" "))}</b><span class="lv-sub">${t && r.pair ? `${t} · ` : ""}${esc(r.e.tier === "setchamp" ? atOf(r.e) : evShort(r.e))}, ${esc(monthOf(r.e.date))}</span></span><b>${r.e.place > 0 ? ord(r.e.place) : ""}</b></a></li>`; };
  return `<section class="lv-card"><h2>Decklists<span class="lv-hs">${rows.length}</span></h2><ul class="lv-list lv-dl">${rows.slice(0, STATE.plLi).map(row).join("")}</ul>${moreButton("plLi", rows.length)}</section>`;
}
const inkWash = pair => `linear-gradient(135deg,${pair.split("-").map(i => INK_COLOR[i]).join(",")})`;
/** The picture beside the name: the latest deck's card, slid so whoever is on it stands in the middle. */
const MIDS = new Map(); // art url -> how far its left edge goes, in %
function slideTo(url) {
  if (!MIDS.has(url)) { MIDS.set(url, -26); if (SITE) SITE.image(url).then(im => { if (im) { MIDS.set(url, Math.round(Math.max(-44, Math.min(-8, 50 - 152 * (0.055 + 0.89 * (0.5 + (subject(im) - 0.5) * 1.8)))))); rerender(); } }).catch(() => {}); }
  return MIDS.get(url);
}
const portrait = d => `<div class="lv-av" style="background:${inkWash(d.pair)}" aria-hidden="true"><i>${d.faces[0] ? `<img src="${esc(d.faces[0].art)}" style="left:${slideTo(d.faces[0].art)}%" alt="">` : ""}</i></div>`;
const playerDeck = uid => d => `<a class="lv-pd" href="${href({ e: d.e.id, p: uid })}" style="--a:${INK_COLOR[d.pair.split("-")[0]]};--b:${INK_COLOR[d.pair.split("-")[1]] || INK_COLOR[d.pair.split("-")[0]]}">
    <span class="lv-fan">${d.faces.slice(0, 3).reverse().map(c => `<img src="${esc(c.img || c.art)}" alt="">`).join("")}</span>
    <span class="grow"><span class="lv-sub">${d.label}</span><b>${esc(E.pairLabel(d.pair))}${d.arch ? ` ${esc(d.arch)}` : ""}</b><span class="lv-sub">${inks(d.pair)} ${esc(d.note || `${evShort(d.e)}, ${ord(d.e.place)}`)}</span></span></a>`;
const BADGE = "/Logos/compete/challenge-badge.webp";
const wide = (t, max) => Math.min(max, Math.round(405 / (0.7 * Math.max(1, t.length))));
/** The official Challenge badge with the event's own place and year in it. */
function badgeSvg(e) {
  const b = badgeText(e), top = b.top.toUpperCase(), sub = b.sub.toUpperCase(), z = wide(top, 58);
  return `<svg viewBox="0 0 603 722" aria-hidden="true"><image href="${BADGE}" width="603" height="722"/><text x="306" y="${sub ? 418 : 436}" font-size="${z}" fill="#fff">${esc(top)}</text>${sub ? `<text x="306" y="464" font-size="${wide(sub, 37)}" fill="#fff" letter-spacing="2">${esc(sub)}</text>` : ""}<text x="209" y="528" font-size="40" fill="#e3c88f">${b.year.slice(0, 2)}</text><text x="402" y="528" font-size="40" fill="#e3c88f">${b.year.slice(2)}</text></svg>`;
}
/** Under a badge: how it went in bold (the award, else the place itself), the place, and which event that weekend. */
const wallWords = a => { if (a.pod) return { head: a.label, note: `${recW(a.e)} · ${fmtN(a.e.players)} players`, when: `${C.titleOf(a.e).title.replace("Last Chance Qualifier", "LCQ")} · ${monthOf(a.e.date).split(" ")[0]}` }; const p = a.e.place > 0 ? ord(a.e.place) : "", of = p && `of ${fmtN(a.e.players)}`, t = C.titleOf(a.e), own = a.e.tier !== "ccq" && t.stop && t.title !== t.stop.name && t.title !== "Main Event" ? t.title : "", mon = monthOf(a.e.date); return { head: a.label || p, note: a.label ? `${p} ${of}`.trim() : of, when: own ? `${own} · ${mon.split(" ")[0]}` : mon }; }; // the badge has the year
const wallTile = uid => a => { const w = wallWords(a); return `<li class="${a.tone}"><a href="${href({ e: a.e.id, p: uid })}" title="${esc(evShort(a.e))}" aria-label="${esc([evShort(a.e), w.head, w.note, monthOf(a.e.date)].filter(Boolean).join(", "))}">${badgeSvg(a.e)}<b>${w.head}</b><small>${w.note}</small><small>${esc(w.when)}</small></a></li>`; };
const timesOf = t => t.label + (t.n > 1 ? ` ×${t.n}` : "");
/** One set's Set Championships: the best finish leads, the others follow it. */
const setTile = uid => s => `<li class="${s.tone}"><a href="${href({ e: s.tops[0].e.id, p: uid })}"><span><b>${timesOf(s.tops[0])}</b><span>${esc(s.set)}</span>${s.tops[1] ? `<small>${s.tops.slice(1).map(timesOf).join(" · ")}</small>` : ""}</span></a></li>`;
/** Golden cards and Worlds extras ready to show: + {id, img, where}. */
const trophyCards = evs => goldenCards(evs).map(t => {
  const c = t.set && SITE && SITE.printing(t.set, t.num);
  return { ...t, id: c && !t.gold ? c.id : null, img: c ? c.art : null, where: [...new Set(t.at.map(e => (e.tier === "worlds" ? "Worlds" : e.tier === "championship" ? evShort(e) : C.stopOf(e).name)))].join(", ") };
}).filter(t => t.img || t.k === "hades");
const trophyShelf = l => (l.length ? `<h3 class="lv-h3">Golden cards</h3><ul class="lv-tro">${l.map(t => `<li${t.id ? ` data-card="${esc(t.id)}"` : ""}><span class="pic${t.gold ? " gold" : ""}">${t.img ? `<img src="${esc(t.img)}" alt="" loading="lazy">` : ""}</span><span><b>${esc(t.name)}${t.n > 1 ? ` ×${t.n}` : ""}</b><small>${esc(t.where)}</small></span></li>`).join("")}</ul>` : "");
/** What the player card says, always their best side: {hex, side, facts, rows}. `best` = feats(): what they
    are known for leads, the other side follows; someone with neither gets where they have played, not how it went. */
function cardWords({ evs, S, SC, el, rank, cir, sc, awards, sets, best }) {
  const n = NOW_SEASON(), some = l => l.filter(Boolean), num = (v, l, one = l.slice(0, -1)) => (v ? { v: fmtN(v), l: v === 1 ? one : l } : null);
  const count = (s, cut) => s.tops.filter(t => !cut || t.cut === cut).reduce((a, t) => a + t.n, 0), wins = sets.reduce((a, s) => a + count(s, "win"), 0), tops = sets.reduce((a, s) => a + count(s), 0);
  // Day 2s or top cuts (Top 64 or better), whichever they have more of; not when it only repeats the Top 8s.
  const cuts = awards.filter(a => a.cut && !a.pod).length, d2 = cir.filter(C.madeDay2).length, deep = d2 > cuts ? num(d2, "Day 2s") : cuts > S.top8 ? num(cuts, "Top cuts") : null;
  const elo = el && el.current >= 1500 && { v: el.current.toFixed(0), l: "Career|Elo" }, ranked = rank && rank.rank * 10 <= standingsOf(n).players && { v: ord(rank.rank), l: `${C.seasonByN(n).label} standing` };
  const champs = l => { const w = l.filter(s => s.tops[0].cut === "win"), t = l.flatMap(s => s.tops); return w.length ? { label: `Champion${wins > 1 ? ` ×${wins}` : ""}`, tone: "gold", of: w } : { label: `Top ${Math.max(...t.map(x => x.cut))}${tops > 1 ? ` ×${tops}` : ""}`, tone: "bronze", of: l }; };
  const setRow = s => ({ label: timesOf(s.tops[0]), tone: s.tone, where: `${s.set} Set Championship${s.tops[0].n > 1 ? "s" : ""}` });
  const rows = best.rows.map(r => (r.a ? { label: r.a.label, tone: r.a.tone, where: `${atOf(r.a.e)}, ${monthOf(r.a.e.date)}` } : r.s ? setRow(r.s) : (c => ({ label: c.label, tone: c.tone, where: c.of.length > 2 ? "Set Championships" : `Set Championships: ${c.of.map(s => s.set).join(", ")}` }))(champs(r.all))));
  // One line of numbers for the circuit and one for Set Championships, each saying what it counts; nothing
  // else a player entered is in them. A losing record stays off, and then their match wins stand in.
  const band = (l, evs, S, more) => { const good = S.winPct >= 0.5 && { v: recW(S), l: `Record · ${pct(S.winPct)}` }, st = some([good, ...more]), won = evs.reduce((a, e) => a + (e.w || 0), 0); return evs.length ? { l, n: plural(evs.length, "event"), stats: st.length > 1 ? st : some([...st, !good && num(won, "Match wins", "Match win")]) } : null; };
  const onC = band("Circuit", cir, S, [num(S.wins, "Titles"), num(S.top8, "Top 8s"), deep]), onS = band("Set Champs", sc, SC, [num(wins, "Wins"), SC.top8 > wins ? num(SC.top8, "Top 8s") : null]);
  if (best.lead === "circuit") return { hex: elo || num(cir.length || evs.length, "Events"), side: ranked || null, bands: some([onC, onS]), rows };
  if (best.lead === "sets") return { hex: wins ? { v: fmtN(wins), l: `Set Champ|win${wins > 1 ? "s" : ""}` } : { v: fmtN(SC.top8), l: `Set Champ|Top 8${SC.top8 > 1 ? "s" : ""}` }, side: null, bands: some([onS, onC]), rows };
  const bands = some([onS, onC]);
  // A side event has no kind worth naming, so it goes by its month; the same one played twice is one line.
  const been = new Map(evs.map(e => { const k = C.kindOf(e), mon = monthOf(e.date), r = k === "Other" ? { label: mon, where: atOf(e) } : { label: k, where: `${atOf(e)}, ${mon}` }; return [r.label + r.where, r]; }));
  return { hex: num(evs.length, "Events"), side: null, bands, rows: [...been.values()].slice(0, 5) };
}
/** The player card's one picture: the latest deck's best-known card, in its Enchanted, Iconic or Epic art when one of the top three has it. */
function cardArt(deck, arts) { const f = deck && deck.faces.slice(0, 3).find(c => c.full); return f ? { arts: [bigArt(f.full)], full: true } : { arts: arts.slice(0, 1) }; }
async function playerPicture(uid, draw) {
  await until(() => profileOf(uid) !== "loading", 9000);
  const got = profileOf(uid);
  if (!ready(got)) throw new Error("This player didn't load just now. Try again in a moment.");
  await until(() => listsOf(uid, got.player, playedEvents(got.events)) !== "loading", 6000);
  const evs = eventsOf(uid, got), n = NOW_SEASON(), busy = () => !SITE.ready() || playerDecks(uid, evs).some(d => d.busy || (!d.faces.length && avgOf() === "loading")) || (inCat(evs, "circuit").some(e => C.seasonOf(e) === n) && placeIn(n, uid) === "loading");
  if (!evs.length) throw new Error("No events on record for this player yet.");
  await until(() => !busy(), 9000);
  const cir = inCat(evs, "circuit"), sc = inCat(evs, "setchamp"), S = PS.sectionStats(cir), SC = PS.sectionStats(sc), el = PS.eloStats(cir), decks = playerDecks(uid, evs), at = cir.some(e => C.seasonOf(e) === n) ? placeIn(n, uid) : null, since = monthOf(evs[evs.length - 1].date);
  const awards = circuitAwards(evs), sets = setAwards(evs), best = feats(awards, sets, draw === playerCard ? 5 : 7), trophy = trophyCards(evs), arts = decks.reduce((l, d) => { const f = d.faces.find(c => !l.includes(bigArt(c.art))); return f ? [...l, bigArt(f.art)] : l; }, []), promo = evs.map(setCard).find(Boolean), alt = promo && (SITE.printing(promo.set, promo.num) || {}).art;
  const base = {
    name: got.player.handle || `Player ${uid}`, sub: decks.length ? E.pairLabel(decks[0].pair) + (decks[0].arch ? ` ${decks[0].arch}` : "") : "", since, url: `https://${HERE}/${uid}`, shown: `${HERE}/${uid}`, make: MAKE,
    arts: arts.length ? arts : alt ? [bigArt(alt)] : [], // no list on record: the promo of the last set they played
  };
  if (draw === playerCard) return draw({ ...base, ...cardArt(decks[0], base.arts), inks: decks[0] ? decks[0].pair.split("-") : [], deck: base.sub ? { l: "Latest deck", v: base.sub } : null, ...cardWords({ evs, S, SC, el, rank: at && at !== "loading" ? at : null, cir, sc, awards, sets, best }) }, PIC);
  // Someone known for Set Championships gets a report about those: no list of circuit events. Their Elo stays
  // when they play the circuit too: three rated events and a rating worth showing (Zaven, 2026-12-27).
  const local = best.lead !== "circuit" && sc.length > 0, soft = best.lead === "new" || (!local && !cir.length), // soft: where they played, not how it went
     stats = headline(uid, local ? sc : evs, local ? bigFinish(evs) : null).filter(c => !c.low).map(c => ({ ...c, mv: null }));
  const rated = el && (local ? el.rated >= 3 && el.current >= 1500 : !(soft && el.current < el.start)), lcq = evs.filter(C.isLcq), circuit = cir.length ? evs.filter(e => C.categoryOf(e) === "circuit" || C.isLcq(e)) : evs;
  if (local && rated) stats.push({ l: "Career Elo", v: el.current.toFixed(0), n: `peak ${el.peak.toFixed(0)}` });
  if (stats.length < 4) stats.push({ l: "Events played", v: fmtN(evs.length), n: `since ${since}` });
  const line = e => ({ date: monthOf(e.date), ...(C.podFinish(e) ? { place: C.podFinish(e).v, of: "in pod" } : soft ? { place: "", of: "" } : C.isLcq(e) ? { place: "–", of: "" } : { place: e.place > 0 ? ord(e.place) : "–", of: e.place > 0 ? `of ${fmtN(e.players)}` : "" }), record: C.played(e) && !(soft && e.l > e.w) ? recW(e) : "", inks: e.pair ? e.pair.split("-") : [] });
  return draw({
    ...base, local, counts: [cir.length ? plural(cir.length, "circuit event") : "", lcq.length ? plural(lcq.length, "LCQ") : "", sc.length ? plural(sc.length, "Set Championship") : ""].filter(Boolean),
    decks: decks.map(k => ({ label: k.label, inks: k.pair.split("-"), name: E.pairLabel(k.pair) + (k.arch ? ` ${k.arch}` : ""), note: soft || k.low ? evShort(k.e) : k.note || `${evShort(k.e)}, ${ord(k.e.place)}` })),
    stats, wall: eventWall(evs).slice(0, 12).map(a => ({ tone: a.tone, badge: badgeText(a.e), ...wallWords(a) })), played: eventWall(evs).length,
    sets: sets.map(s => ({ set: s.set, tone: s.tone, label: timesOf(s.tops[0]), rest: s.tops.slice(1).map(timesOf).join(" · ") })), setNote: [`${fmtN(sc.length)} played`, SC.winPct >= 0.5 ? `${pct(SC.winPct)} win rate` : ""].filter(Boolean).join(" · "),
    badge: BADGE, trophies: trophy,
    elo: rated ? { now: Math.round(el.current), peak: Math.round(el.peak), pts: el.series.map(p => p.after), start: el.start, from: monthOf(el.series[0].date), to: monthOf(el.series[el.series.length - 1].date) } : null,
    seasons: local && !soft ? setSeasons(evs).map(s => ({ set: s.set, played: s.played, record: s.w + s.l + s.d && s.w >= s.l ? recW(s) : "", best: s.tops[0] ? timesOf(s.tops[0]) : "", tone: s.tone })) : [],
    pairs: S.decks.slice(0, 5).map(k => { const g = k.w + k.l + k.d; return { inks: k.pair.split("-"), name: E.pairLabel(k.pair), events: k.events, record: soft || k.l > k.w ? "" : recW(k), pct: g && !soft && k.w >= k.l ? k.w / g : null }; }),
    latest: local ? "Latest Set Championships" : cir.length ? "Latest circuit events" : "Latest events",
    recent: local ? sc.slice(0, 8).map(e => ({ ...line(e), name: atOf(e), top: e.place === 1, elo: null }))
      : circuit.slice(0, 8).map(e => ({ ...line(e), name: atOf(e), top: e.place > 0 && e.place <= 8, elo: !soft && e.elo_after != null ? { t: signed1(e.elo_after - e.elo_before), k: e.elo_after > e.elo_before ? "w" : e.elo_after < e.elo_before ? "l" : "" } : null })),
  }, PIC);
}

const CMP = { q: "", res: null, uid: 0 }, MK = { q: "", res: null };
/** A name box that keeps its answer in `S`: comparing on a profile, and the card maker. */
const nameBox = S => async e => {
  const s = S.q = e.target.value, k = s.trim().toLowerCase();
  if (k.length < 2) { S.res = null; return rerender(); }
  await new Promise(r => setTimeout(r, 180));
  if (S.q !== s) return;
  let r = FOUND.get(k);
  if (!r) { try { r = await getJSON(`/find?q=${encodeURIComponent(k.slice(0, 40))}`); FOUND.set(k, r); } catch { r = { players: [] }; } }
  if (S.q !== s) return;
  S.res = r.players; rerender();
};
/** An Ink.Box owner's button: the player's card on their own printer. */
async function printOnBox(el, uid) {
  el.disabled = true;                       // a second tap would use more paper
  try {
    const sent = await SITE.inkboxPrint(uid);
    toast(!sent ? "No Ink.Box is paired with this account yet. Pair it on the Ink.Box page first."
      : sent.online ? "Printing the player card on your Ink.Box." : "Sent. It prints when your Ink.Box is back online.", { ms: 6000 });
  } catch (e) { toast(esc(e.message || "That didn't reach your Ink.Box. Try again."), { ms: 6000 }); }
  setTimeout(() => { el.disabled = false; }, 3000);
}
const picButtons = uid => `<button class="lv-b on" data-act="pcard" data-uid="${uid}" title="A card of this player, to post">${glyph("cards")} Player card</button><button class="lv-b" data-act="preport" data-uid="${uid}" title="The whole record in one picture">${glyph("image")} Player report</button>${SITE && SITE.inkbox() ? `<button class="lv-b" data-act="boxprint" data-uid="${uid}">Print on Ink.Box</button>` : ""}`;
/** /player: where every shared picture sends people to make their own. */
function renderMaker(app) {
  const row = (uid, name, sub) => `<li class="lv-mk"><span class="grow"><b>${playerLink({ uid, handle: name })}</b><span class="lv-sub">${sub}</span></span><span class="lv-acts">${picButtons(uid)}</span></li>`;
  app.innerHTML = `${playerViews("player")}<header class="lv-head"><h1>Make a player card</h1><p class="lv-lede">Find yourself by your Play Hub name, then copy your card or your full report and post it.</p></header>
    <section class="lv-card">${ME ? `<ul class="lv-list">${row(ME.uid, ME.name, "You")}</ul>` : ""}<input class="lv-input" id="mkQ" type="search" autocomplete="off" placeholder="${ME ? "Or find another player" : "Start typing your name"}" value="${esc(MK.q)}" aria-label="A player's name">
      ${MK.res ? `<ul class="lv-list">${MK.res.slice(0, 10).map(p => row(p.uid, p.handle, plural(p.events || p.circuit || 0, "event"))).join("") || `<li class="lv-muted">Nobody by that name. Only players with a circuit event or a Set Championship are here.</li>`}</ul>` : ""}</section>`;
  $("#mkQ").addEventListener("input", nameBox(MK));
}
/** ?name=: from a page that knows a player by name alone (Tournaments). One player by exactly that name is
    their page; otherwise whoever it may be. */
function renderNamed(app, name) {
  const k = name.trim().toLowerCase(), r = load(`/find?q=${encodeURIComponent(k.slice(0, 40))}`);
  if (r === "loading") { app.innerHTML = `<div class="lv-load">Finding ${esc(name)}…</div>`; return; }
  const got = ready(r) ? r.players : [], same = got.filter(p => [p.handle, p.aka].some(h => String(h || "").trim().toLowerCase() === k)), list = same.length ? same : got;
  if (same.length === 1) { history.replaceState(history.state, "", href({ player: same[0].uid })); return renderPage(); }
  document.title = `${name} — Packs.Ink`;
  app.innerHTML = `<section class="lv-card"><h2>${esc(name)}</h2>${r.error && r.error !== 400 ? `<div class="lv-err">Search didn't answer just now. Try again in a moment.</div>`
    : !list.length ? `<div class="lv-empty">No player page under this name. Only players with a circuit event or a Set Championship have one.</div>`
    : `<p class="lv-note">${same.length ? `${same.length} players go by this name.` : "Nobody by exactly this name. Close ones:"}</p><ul class="lv-list">${list.map(p => `<li><a class="lv-li" href="${href({ player: p.uid })}"><span class="grow"><b>${esc(p.handle)}</b><span class="lv-sub">${esc([p.aka ? `also ${p.aka}` : "", plural(p.events, "event"), `last ${fmtDate(p.last_seen)}`].filter(Boolean).join(" · "))}</span></span></a></li>`).join("")}</ul>`}</section>`;
}
/** The store they play at most (supabase/234), or nothing. */
const homeLine = h => {
  if (!h) return "";
  const at = [h.city, h.state].filter(x => /\p{L}/u.test(x || "")).join(", "); // some stores have "0" as their state
  return `<p class="lv-lede">Home store: <a href="/stores?sid=${Number(h.id)}">${esc(h.name)}</a>${at ? ` · ${esc(at)}` : ""}</p>`;
};
/** The day an event is on where it is played. */
const dayAt = (iso, tz) => { const on = z => new Date(iso).toLocaleDateString("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: z || undefined }); try { return on(tz); } catch { return on(); } };
const isCcq = e => /\bCCQ\b|challenge championship qualifier/i.test(e.name) && !C.otherLeague({ title: e.name });
// "Saturday Morning Hyperia City Set Championship": the Play Hub's own lead-in, and the date is beside it.
const noDayPart = s => s.replace(/^(mon|tues|wednes|thurs|fri|satur|sun)day (early )?(morning|afternoon|evening|night) (?=\S)/i, "");
/** The events they are signed up for (supabase/235), soonest first. */
const comingUp = got => (got.upcoming || []).map(e => ({ ...e, date: dayAt(e.start, e.tz) })).filter(e => e.date >= today())
  .map(e => ({ ...e, title: isCcq(e) ? C.ccqTitle(e).name : noDayPart(C.titleOf(e).full) }));
const upLi = e => `<li><a class="lv-li" href="${href({ e: e.id })}"><span class="lv-day"><b>${esc(fmtDay(e.date)[1])}</b>${esc(fmtDay(e.date)[0])}</span><span class="grow"><b>${esc(e.title)}</b><span class="lv-sub">${esc([e.store, C.placeOf(e).text].filter(Boolean).join(" · "))}</span></span><span class="lv-sub r">${e.date === today() ? "today" : esc(inDays(e.date))}</span></a></li>`;
const upCard = l => (l.length ? `<section class="lv-card"><h2>Coming up<span class="lv-hs">${plural(l.length, "event")}</span></h2><ul class="lv-list lv-cols">${l.slice(0, STATE.plUp).map(upLi).join("")}</ul>${moreButton("plUp", l.length)}</section>` : "");
function renderProfile(app, uid) {
  if (CMP.uid !== uid) Object.assign(CMP, { q: "", res: null, uid }); // the name typed on someone else's page
  const got = profileOf(uid), f = follows.find(x => x.uid === uid);
  if (got === "loading") { app.innerHTML = `<div class="lv-load">Loading player…</div>`; return; }
  if (got.error) {
    const p = EV.model && EV.model.players.get(uid);
    const name = (f || p || {}).name || NAMES.get(uid) || "";
    app.innerHTML = `<section class="lv-card"><h2>${esc(name || "Player")}</h2><div class="lv-empty">${got.error === 501 ? "Player pages aren't switched on."
      : got.error === 404 ? "No circuit events or Set Championships on record for this player yet." : "This player didn't load just now. Try again in a moment."}</div>${name && got.error === 404 ? `<button class="lv-b ${f ? "on" : ""}" data-follow="${uid}" data-name="${esc(name)}">${f ? "★ Following" : "☆ Follow"}</button>` : ""}</section>`;
    return;
  }
  const { player } = got, evs = eventsOf(uid, got), name = player.handle || `Player ${uid}`;
  document.title = `${name} — Packs.Ink`;
  const cir = inCat(evs, "circuit"), sc = inCat(evs, "setchamp"), other = inCat(evs, "else"), S = PS.sectionStats(cir), SC = PS.sectionStats(sc), el = PS.eloStats(cir);
  const seasons = [...new Set(cir.map(C.seasonOf))].sort((a, b) => b - a), pick = seasons.includes(STATE.plSeason) ? STATE.plSeason : 0;
  const cirShown = pick ? cir.filter(e => C.seasonOf(e) === pick) : cir;
  const vsUid = Number(Q().get("vs")) || null, vs = vsUid && vsUid !== uid ? profileOf(vsUid) : null;
  const awards = circuitAwards(evs), sets = setAwards(evs), decks = playerDecks(uid, evs), { lead } = feats(awards, sets, 7), sum = pageHeadline(uid, evs, sc, lead), bySet = setSeasons(evs);
  const cuts = awards.filter(a => a.cut && !a.pod).length, h3 = (t, side) => `<h3 class="lv-h3">${t}${side ? ` <span class="lv-sub">${side}</span>` : ""}</h3>`;
  const wall = eventWall(evs), won = [wall.length ? `${h3("Circuit", tally([[S.wins, "title"], [S.top8, "Top 8"], [cuts > S.top8 ? cuts : 0, "top cut"], [cir.filter(C.madeDay2).length, "Day 2"], [awards.filter(a => a.pod && a.cut === "win").length, "LCQ pod win"]]))}<ul class="lv-wall">${wall.slice(0, STATE.plAw).map(wallTile(uid)).join("")}</ul>${moreButton("plAw", wall.length)}` : "",
    sets.length ? `${h3("Set Championships", tally([[SC.wins, "win"], [SC.top8, "Top 8"]]))}<ul class="lv-aws">${sets.map(setTile(uid)).join("")}</ul>` : ""];
  if (lead === "sets") won.reverse();
  const best = awards.length ? [] : cir.filter(e => e.place > 0).sort((a, b) => C.finishScore(b) - C.finishScore(a)).slice(0, 5); // the awards already say it
  const form = formChart(cir), elo = el && eloChart(el);
  const cirBlock = cir.length ? `<section class="lv-card"><h2>Circuit events <span class="lv-sub">${[recW(S), S.winPct != null ? `${pct(S.winPct)} win rate` : ""].filter(Boolean).join(" · ")}</span><span class="lv-sp"></span>${seasons.length > 1 ? `<span class="lv-chips"><button class="lv-b ${pick ? "" : "on"}" data-set="plSeason=0">All ${cir.length}</button>${seasons.map(k => `<button class="lv-b ${pick === k ? "on" : ""}" data-set="plSeason=${k}">Season ${k}</button>`).join("")}</span>` : ""}</h2>
    ${eventsTable(cirShown.slice(0, STATE.plCir), uid)}${moreButton("plCir", cirShown.length)}</section>` : "";
  const cells = [elo ? `<section class="lv-card"><h2>Career Elo<span class="lv-hs">${plural(el.rated, "rated event")}</span></h2>${elo}<p class="lv-note">By <a href="https://elorcana.com" target="_blank" rel="noopener">eLorcana</a>, an independent rating of the circuit, matched by name and record. ${matchMedia("(hover: hover)").matches ? "Hover" : "Tap"} the line for each event.</p></section>` : "",
    decksCard(S), best.length > 1 ? `<section class="lv-card"><h2>Best finishes</h2><ul class="lv-list">${best.map(resultLi(uid)).join("")}</ul></section>` : "", form ? `<section class="lv-card"><h2>Finishes</h2>${form}</section>` : "", listsCard(uid, evs)].filter(Boolean);
  // Two columns, filled so the decklists end up under the ink pairs, beside the finishes.
  const right = cells.filter(c => /<h2>(Ink pairs|Decklists)/.test(c)), left = cells.filter(c => !right.includes(c));
  const facts = left.length && right.length ? `<div class="lv-grid"><div>${left.join("")}</div><div>${right.join("")}</div></div>` : cells.join("");
  const setBlock = sc.length ? `<section class="lv-card"><h2>Set Championships<span class="lv-hs">${[recW(SC), SC.winPct != null ? `${pct(SC.winPct)} win rate` : "", SC.wins ? plural(SC.wins, "win") : "", plural(SC.top8, "Top 8")].filter(Boolean).join(" · ")}</span></h2>${bySet.length > 1 ? seasonsTable(bySet) : ""}${eventsTable(sc.slice(0, STATE.plSc), uid, { circuit: false })}${moreButton("plSc", sc.length)}</section>` : "";
  const ahead = comingUp(got);
  const aka = (player.handles || []).slice(1, 6).map(h => esc(h.handle)).join(", ");
  app.innerHTML = `<header class="lv-head lv-pf">${decks.length ? portrait(decks[0]) : ""}<div class="lv-pf-b"><h1>${esc(name)}${isMe(uid) ? ` <span class="lv-pill gold">you</span>` : ""}</h1>
      <p class="lv-lede">${esc([cir.length ? plural(cir.length, "circuit event") : "", sc.length ? plural(sc.length, "Set Championship") : "", evs.length ? `playing since ${monthOf(evs[evs.length - 1].date)}` : ""].filter(Boolean).join(" · "))}${aka ? ` · also played as ${aka}` : ""}</p>${homeLine(got.home)}${invitePills(uid)}
      <div class="lv-acts">${SITE && evs.length ? picButtons(uid) : ""}
        ${isMe(uid) ? "" : `<button class="lv-b ${f ? "on" : ""}" data-follow="${uid}" data-name="${esc(name)}">${f ? "★ Following" : "☆ Follow"}</button>`}
        ${ME && !isMe(uid) && !vsUid ? `<a class="lv-b" href="${href({ player: uid, vs: ME.uid })}">Compare with me</a>` : ""}<button class="lv-b" data-act="copy">Copy link</button></div></div>
      ${decks.length ? `<div class="lv-pds">${decks.map(playerDeck(uid)).join("")}</div>` : ""}</header>
  ${sum.length ? sumBar(sum) : ""}
  ${upCard(ahead)}
  ${vs === "loading" ? `<section class="lv-card"><div class="lv-load">Loading the other player…</div></section>` : ready(vs) ? compareCard(got, vs) : ""}
  ${wall.length || sets.length ? `<section class="lv-card lv-won"><h2>Awards</h2>${won.join("")}${trophyShelf(trophyCards(evs))}</section>` : ""}
  ${facts}
  ${opponentsCard(uid, got)}
  ${lead === "circuit" || !sc.length ? cirBlock + setBlock : setBlock + cirBlock}
  ${other.length ? `<details class="lv-card" ${STATE.plOther ? "open" : ""} id="plOther"><summary>Everything else (${other.length}): last chance qualifiers and other events of 64 or more players</summary>${eventsTable(other, uid, { circuit: false })}</details>` : ""}
  <p class="lv-note">From the Play Hub's public results. Circuit events are the ones eLorcana rates: Worlds, championships, DLCs and CCQs. Results from weeklies and other store events aren't listed here.${ahead.length ? " Coming up: every event they are signed up for on the Play Hub, updated once a day." : ""}${got.home ? " Home store: where they played the most events in the last 12 months, weeklies included." : ""}</p>`;
  const cq = $("#cmpQ"); if (cq) cq.addEventListener("input", nameBox(CMP));
  const od = $("#plOther"); if (od) od.addEventListener("toggle", () => { STATE.plOther = od.open; });
}
