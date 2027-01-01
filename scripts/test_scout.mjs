// test_scout.mjs — guards the team scouting feature (migration 143).
//
//     node scripts/test_scout.mjs
//
// Three classes of silent failure live here, and none of them raise anything a
// reader would see:
//
//   1. ACCESS. Scouting notes are the team's own intel. A gate that quietly
//      widens — a surface re-gated on canViewStore (the broader store-report
//      allowlist), or an RPC that forgets its can_scout() check — shows one
//      team's notes to another with no error anywhere.
//   2. SCOPE. Every read and write is meant to be confined to stores the
//      Chicagoland Elo board tracks. Drop the `tracked` test and pasting an
//      event id starts logging notes on shops in another state.
//   3. THE TAB ROW. The reported bug was the Elo strip WRAPPING on a phone and
//      orphaning the fifth tab, which happened to be Scout. A `flex-wrap:wrap`
//      reintroduced later brings the bug back and nothing fails.
//
// Plus the usual migration/client contract: an RPC the client calls that the
// migration never defines (or never grants) reads to the user exactly like
// "scouting isn't set up yet".
import { readFileSync } from "node:fs";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const src = read("../Index.html");
const css = read("../styles.css");
const sql = read("../supabase/143_scout_team.sql");
const sql144 = read("../supabase/144_scout_off_roster.sql");
const sql147 = read("../supabase/147_scout_window_24h.sql");
const sql148 = read("../supabase/148_scout_any_event.sql");
const fn = read("../supabase/functions/refresh-elo-rosters/index.ts");
const NL = "\n";

function grab(start, end) {
  const a = src.indexOf(start);
  if (a < 0) throw new Error("missing start marker: " + start);
  const b = src.indexOf(end, a);
  if (b < 0) throw new Error("missing end marker: " + end);
  return src.slice(a, b + end.length);
}

const moduleSrc = [
  grab("const scoutErrText = (e) => {", NL + "};"),
  grab("const edgeErrText = async (e) => {", NL + "};"),
  grab("const scoutShortDate = (iso, tz) => {", NL + "};"),
  grab("const SCOUT_LIVE_HOURS = 24;",
       "return `Started ${Math.floor(mins / 60)}h ago`;" + NL + "};"),
  "export {scoutErrText, edgeErrText, scoutShortDate, SCOUT_LIVE_HOURS, scoutStartedAgo};",
].join(NL);
const m = await import("data:text/javascript," + encodeURIComponent(moduleSrc));

let failed = 0;
const check = (name, got, want) => {
  const pass = JSON.stringify(got) === JSON.stringify(want);
  if (!pass) failed++;
  console.log((pass ? "PASS  " : "FAIL  ") + name +
    (pass ? "" : "  (got " + JSON.stringify(got) + ", want " + JSON.stringify(want) + ")"));
};
const ok = (name, cond) => check(name, !!cond, true);

// ── error copy ────────────────────────────────────────────────────────────
// A pre-143 database and a real refusal are different situations and must not
// read the same: one is a deploy step, the other is "you aren't on the team".
ok("pre-143 reads as a deploy step",
  /migration 143/.test(m.scoutErrText({code: "PGRST202", message: 'Could not find the function public.get_scout_event'})));
// ⚠ …and names the RIGHT migration. "Apply 143" on a site that already has 143
// sends whoever reads it to check the wrong thing.
ok("a missing 148 names 148",
  /migration 148/.test(m.scoutErrText({code: "PGRST202", message: 'Could not find the function public.scout_event_add(p_event_id)'})));
ok("a refusal reads as team-only",
  /team-only/.test(m.scoutErrText({message: "not authorized"})));
ok("a postgres permission denial reads as team-only too",
  /team-only/.test(m.scoutErrText("permission denied for function get_roster_scout")));
// ⚠ Since 148 this is no longer a dead end — an out-of-scope event is one a
// scout can ADD — so the copy has to name the way out rather than just the wall.
ok("an out-of-scope event names the way out",
  /scouting list/i.test(m.scoutErrText({message: "event 12345 is not one we scout"})) &&
  /Add this event/i.test(m.scoutErrText({message: "event 12345 is not one we scout"})));
ok("an unresolvable event says there is nothing to scout",
  /nothing to scout/i.test(m.scoutErrText({message: "we have no event 12345 on file"})));
ok("a plain string error survives", m.scoutErrText("boom") === "boom");

// ── the roster refresh's own failures ─────────────────────────────────────
// Reported from the floor: "Couldn't refresh the roster: Edge Function returned
// a non-2xx status code" — supabase-js's FIXED message, identical for every one
// of the five ways that call can fail. The reason is in the response body, which
// invoke() leaves unread on error.context, so each of these must come back
// naming a different thing to go and do.
const edgeErr = (status, body) => ({
  message: "Edge Function returned a non-2xx status code",
  context: {status, text: async () => body},
});
// ⚠ A 403 here is NOT "you aren't on the team" — this panel only renders after
// can_scout() already said yes in the database, so the function refusing means
// the DEPLOYED copy predates 143 and still gates on can_view_store_report().
// Saying "team-only" would send the reader to check the one thing known fine.
{
  const t = await m.edgeErrText(edgeErr(403, '{"ok":false,"error":"not authorized"}'));
  ok("an edge 403 names the redeploy", /redeploy refresh-elo-rosters/.test(t));
  ok("an edge 403 does NOT read as team-only", !/team-only/i.test(t));
}
ok("an untracked store names the way out",
  /Add this event to scouting/i.test(
    await m.edgeErrText(edgeErr(403, '{"ok":false,"error":"that event is not at a store we track"}'))));
ok("an unknown event says RPH has no such event",
  /no event on file/i.test(await m.edgeErrText(edgeErr(404, '{"ok":false,"error":"unknown event"}'))));
// A 404 with no body of ours is the PLATFORM saying the function isn't there —
// a different missing thing from an event RPH never heard of.
ok("a missing deployment is named as one",
  /isn.t deployed/i.test(await m.edgeErrText(edgeErr(404, '{"code":"NOT_FOUND"}'))));
// The pre-143 deployment ignores {event_id} and scrapes every tracked upcoming
// SC instead, which is how one event's refresh runs long enough to be killed.
{
  const t = await m.edgeErrText(edgeErr(504, ""));
  ok("a timeout says so", /timed out|504/.test(t));
  ok("a timeout points at the redeploy too", /redeploy/i.test(t));
}
// Whatever happens, never fall back to the string that started this.
for (const e of [edgeErr(500, "upstream boom"), edgeErr(403, "not json at all"), edgeErr(418, "")]) {
  ok("no failure re-emits supabase's fixed message",
    !/non-2xx status code/.test(await m.edgeErrText(e)));
}
// ⚠ A gateway can answer with an HTML error page; half of one in a toast is
// worse than the bare status.
{
  const t = await m.edgeErrText(edgeErr(502, "<!DOCTYPE html><html><body>Bad gateway</body></html>"));
  ok("an HTML error page never reaches the toast", !/<|DOCTYPE/i.test(t));
  ok("and the status survives it", /502/.test(t));
}
// An error that is not an edge-function error at all still reads as before.
check("a plain error falls back to scoutErrText",
  await m.edgeErrText({message: "not authorized"}), m.scoutErrText({message: "not authorized"}));

// ⚠ The ELO CELL: the rating is DATA, the click is an AFFORDANCE. Tested in one
// branch (`p.matched && onPlayerClick`), every rated player renders "NR" on the
// two surfaces that mount this panel without a callback — the calendar and the
// Near-me finder — while the header's Avg/Top Elo, aggregated server-side over
// the same rows, prints real numbers. Nothing errors; the sheet is just wrong
// about the one column it exists for.
{
  const cell = grab('<td class="ss-elo">', "</td>");
  ok("NR is decided by the rating, not by the callback",
    /p\.current_rating == null\s*\n?\s*\? html`<span class="muted">NR<\/span>`/.test(cell));
  ok("a rating still renders with no onPlayerClick",
    /:\s*html`<span>\$\{Math\.round\(p\.current_rating\)\}<\/span>`/.test(cell));
}
// ── a sheet for an event that already happened ────────────────────────────
// Reported by a scout 2026-09-13: "when I try to open a previous tournament it
// just shows the tournament results". Nothing server-side ever refused — the
// Scout tab's slate stops 24h after an event starts (147), so the only way IN
// expired with it while the sheet itself stayed perfectly willing.
//
// ⚠ That willingness is the whole feature, and it is one `and` away from being
// deleted by somebody "tidying up" a window. `get_roster_scout` is the ONLY
// scouting function allowed a date filter.
{
  const windowish = /start_datetime\s*[<>]|now\(\)\s*-\s*interval/;
  const body = (sql, name) => {
    const a = sql.indexOf("function public." + name);
    if (a < 0) throw new Error("missing " + name);
    const b = sql.indexOf("\n$$;", a);
    return sql.slice(a, b);
  };
  ok("get_scout_event has no date window",
    !windowish.test(body(sql148, "get_scout_event")));
  ok("save_scout_note has no date window",
    !windowish.test(body(sql, "save_scout_note")));
  ok("scout_event_add has no date window",
    !windowish.test(body(sql148, "scout_event_add")));
  // …and the check is doing work: the slate's own function DOES carry one.
  ok("the slate is the one that does", windowish.test(sql147));
  // A past event resolves only because scout_event_meta reads the ARCHIVE.
  ok("scout_event_meta resolves a past event from the archive",
    /from public\.lorcana_events_history/.test(body(sql148, "scout_event_meta")));
}
// So the fix is a DOOR, not a gate change: the past-event view (Elo » Tournament
// Results → an event) opens the same sheet.
{
  const detail = grab("function EloEventDetail(", '<h3 class="elo-event-h3">Final Standings</h3>');
  ok("the past-event view offers the scouting sheet",
    /elo-scout-link/.test(detail) && /onOpenScout\(\{event_id: ev\.event_id/.test(detail));
  // ⚠ canScout, never canViewStore — the documented access-widening trap.
  ok("it is gated on canScout",
    /canScout && onOpenScout && html/.test(detail));
  ok("and not on the store-report allowlist",
    !/canViewStore[^\n]*elo-scout-link/.test(detail));
  // The button vanishes silently if the props stop arriving, so pin the wiring.
  ok("EloEventDetail accepts both props",
    /function EloEventDetail\(\{[^}]*canScout[^}]*onOpenScout[^}]*\}\)/.test(src));
  ok("EloView passes both to it",
    /<\$\{EloEventDetail\}[^`]*canScout=\$\{canScout\}[^`]*onOpenScout=\$\{onScoutEvent\}/.test(src));
}

// The finder opens the calendar's popup, whose Scout tab is the panel with nowhere to navigate
// to. If that ever gains a callback, this still has to hold.
ok("the finder opens the shared popup, not a scouting window of its own",
  /<\$\{CalendarDetailModal\} subs=\$\{calSubs\}[\s\S]{0,60}\n\s*ev=\$\{finderEntry\(sel\.series, sel\.occ \|\| \{\}\)\}\/>/.test(src)
  && !/setScoutEv\b/.test(src));

// The reminder shape Zaven asked for is "9/12 <store> <deck>", so the date has
// to render month/day, not an ISO prefix.
check("history dates read as 9/12", m.scoutShortDate(`${new Date().getFullYear()}-09-12T18:00:00Z`, "UTC"), "9/12");
check("a missing date renders nothing", m.scoutShortDate(null), "");
// Two "9/12"s a year apart would read as a duplicate entry, so an older season
// carries its year — and the current one does not, or every row pays for it.
const slashes = (x) => (String(x).match(/\//g) || []).length;
check("a previous season carries its year", slashes(m.scoutShortDate("2025-09-12T18:00:00Z", "UTC")), 2);
check("this season does not", slashes(m.scoutShortDate(`${new Date().getFullYear()}-06-15T18:00:00Z`, "UTC")), 1);

// ── 1. ACCESS ─────────────────────────────────────────────────────────────
const created = new Map();
{
  const re = /create (?:or replace )?function public\.([a-z_0-9]+)\(([^)]*)\)([\s\S]*?)\n\$\$;/g;
  let mm;
  while ((mm = re.exec(sql))) created.set(mm[1], {args: mm[2], body: mm[3]});
}
ok("143 defines can_scout", created.has("can_scout"));

// Every scout RPC the client calls must exist in 143 and be granted.
const clientRpcs = [...src.matchAll(/sbClient\.rpc\("([a-z_0-9]+)"/g)].map((x) => x[1]);
const scoutRpcs = ["can_scout", "get_scout_event", "save_scout_note", "get_scout_player",
  "scout_members_list", "scout_member_add", "scout_member_remove"];
for (const name of scoutRpcs) {
  ok(`client calls ${name}`, clientRpcs.includes(name));
  ok(`143 defines ${name}`, created.has(name));
  ok(`${name} is granted to authenticated`,
    new RegExp(`grant execute on function public\\.${name}\\(`).test(sql));
  ok(`${name} is revoked from anon`,
    new RegExp(`revoke all on function public\\.${name}\\([^)]*\\)\\s+from public, anon;`).test(sql));
}

// Every scout RPC gates itself. The client's ScoutContext only decides what to
// OFFER — it is not a security boundary, and must never be treated as one.
for (const name of ["get_scout_event", "save_scout_note", "get_scout_player"]) {
  ok(`${name} checks can_scout() itself`,
    /if not public\.can_scout\(\) then\s*\n\s*raise exception 'not authorized';/.test(created.get(name).body));
}
for (const name of ["scout_members_list", "scout_member_add", "scout_member_remove"]) {
  ok(`${name} is admin-only`, created.get(name).body.includes("is_tournament_admin"));
}

// The tables are definer-only: RLS on, no policies. A policy here would expose
// one team's notes through PostgREST directly, bypassing every check above.
for (const t of ["scout_notes", "scout_members"]) {
  ok(`${t} has RLS on`, sql.includes(`alter table public.${t} enable row level security;`));
  ok(`${t} has no RLS policy`, !new RegExp(`create policy[^;]*on public\\.${t}`).test(sql));
  ok(`${t} is not granted to anon or authenticated`,
    !new RegExp(`grant [^;]*on public\\.${t} to [^;]*(anon|authenticated)`).test(sql));
}

// ⚠ The scout surfaces are gated on canScout, NEVER on canViewStore — those are
// two different allowlists and the store report's is the wider one.
ok("the Scout tab renders on canScout", /\$\{tab==="scout" && canScout &&/.test(src));
ok("the Scout tab button renders on canScout", /\$\{canScout && html`<button class=\$\{"elo-tab-scout"/.test(src));
ok("the scout modal renders on canScout", /\$\{scoutEvent && canScout && html`<\$\{ScoutEventModal\}/.test(src));
ok("the calendar's Scout tab renders on canScout",
  /const canScout = useContext\(ScoutContext\);\n  const scoutable = !!\(canScout && given && given\.event_id != null\);/.test(src));
ok("no scout surface is gated on canViewStore",
  !/(scout|Scout)[^\n]*\bcanViewStore\b[^\n]*ScoutEvent/.test(src));

// can_view_store_report is deliberately untouched — the store report keeps its
// own, wider gate.
ok("143 never redefines can_view_store_report",
  !/create (or replace )?function public\.can_view_store_report/.test(sql));

// ── 2. SCOPE ──────────────────────────────────────────────────────────────
ok("scout_event_meta reports whether the store is tracked",
  /exists \(select 1 from public\.elo_tracked_stores t where t\.store_id = s\.store_id\)/.test(sql));
ok("get_scout_event refuses an untracked store",
  /if not v_meta\.tracked then[\s\S]{0,200}untracked_store/.test(created.get("get_scout_event").body));
ok("save_scout_note refuses an untracked store",
  /if v_meta\.event_id is null or not v_meta\.tracked then[\s\S]{0,120}raise exception/.test(created.get("save_scout_note").body));
ok("the edge function refuses an untracked store for a single event",
  /meta\.tracked !== true/.test(fn));
ok("the edge function resolves a single event through scout_event_meta",
  /rpc\("scout_event_meta", \{ p_event_id: onlyEventId \}\)/.test(fn));
// ⚠ …with its SERVICE key, and service_role does NOT inherit the `authenticated`
// grant. Miss this and the per-event refresh fails with "permission denied for
// function scout_event_meta" — the matview-grant trap, in function form.
ok("scout_event_meta is executable by service_role",
  /grant execute on function public\.scout_event_meta\(bigint\) to service_role;/.test(sql));
ok("the edge function accepts either credential",
  /gate\("can_view_store_report"\), gate\("can_scout"\)/.test(fn));

// One row per (event, player): a deck is a fact about the table, not an opinion,
// so a teammate amending yours is the wanted behaviour. Losing the constraint
// would silently start stacking duplicate rows and the panel would show one at
// random.
ok("one note per player per event",
  /constraint scout_notes_one_per_player unique \(event_id, player_key\)/.test(sql));
ok("saving upserts onto that key",
  /on conflict \(event_id, player_key\) do update/.test(created.get("save_scout_note").body));

// ⚠ The event label is denormalised on purpose — lorcana_events prunes what has
// already happened, and a note you read next month must still say where it came
// from. Normalising these away is the tempting cleanup that breaks the feature.
for (const col of ["event_name", "event_date", "store_name"]) {
  ok(`scout_notes stores ${col} on the row`, new RegExp(`\\n  ${col} +\\w`).test(sql));
}
ok("the history read touches only scout_notes",
  !/from public\.(lorcana_events|set_championships)/.test(created.get("get_scout_player").body));

// Emptying both fields DELETES rather than storing two blanks — an empty note
// would still count toward "you have seen this player before", which is the one
// thing the prior-notes badge must not lie about.
ok("clearing both fields deletes the row",
  /if v_deck is null and v_note is null then\s*\n\s*delete from public\.scout_notes/.test(created.get("save_scout_note").body));

// The player key: RPH's account id when there is one, the lowercased name when
// there is not. Computed SERVER-side in both directions so it cannot drift.
ok("scout_player_key prefers the RPH account id",
  /when p_rph_user_id is not null then 'rph:' \|\| p_rph_user_id::text/.test(sql));
ok("scout_player_key falls back to a folded name",
  /else 'name:' \|\| lower\(btrim\(coalesce\(p_identifier, ''\)\)\)/.test(sql));
ok("the client never computes a player key", !/['"]rph:['"]\s*\+/.test(src));

// ── 3. THE TAB ROW ────────────────────────────────────────────────────────
const block = (sel) => {
  const i = css.indexOf(sel + "{");
  if (i < 0) throw new Error("missing CSS rule: " + sel);
  return css.slice(i, css.indexOf("}", i));
};
// ⚠ This is the reported bug. Five tabs wrapped to a third row on a narrow
// phone and Scout was the one that fell off it.
ok("the Elo tab row never wraps", /flex-wrap:nowrap/.test(block(".elo-innertabs")));
ok("the Elo tab row scrolls instead", /overflow-x:auto/.test(block(".elo-innertabs")));
ok("its trailing gutter is on a CHILD (container padding is dropped at the end of a scroll range)",
  css.includes(".elo-innertabs::after{content:\"\";flex:0 0 6px;}"));
ok("the active Elo tab is scrolled into view",
  /tabsRef\.current\.querySelector\("button\.active"\)[\s\S]{0,200}scrollIntoView/.test(src));
ok("the active Analytics tab is scrolled into view",
  /subtabsRef\.current\.querySelector\("\.market-subtab\.active"\)[\s\S]{0,200}scrollIntoView/.test(src));
ok("the Analytics strip still scrolls on a phone",
  /@media \(max-width:640px\)\{\s*\n\s*\.market-subtabs\{flex-wrap:nowrap;overflow-x:auto/.test(css));

// Renames Zaven asked for — pinned because the tab label is the only place the
// distinction between "results" and "status" is made.
ok("Tournaments reads Tournament Results", src.includes(">Tournament Results</button>"));
ok("Stores reads Store Status", src.includes(">Store Status</button>"));

// ── the rest of the contract ──────────────────────────────────────────────
ok("the roster FK to set_championships is dropped (a league night can carry a roster)",
  /alter table public\.elo_event_roster drop constraint if exists elo_event_roster_event_id_fkey;/.test(sql));
ok("get_roster_scout LEFT JOINs the roster, so an unpulled event is still listed",
  /left join public\.elo_event_roster r on r\.event_id = sc\.event_id/.test(created.get("get_roster_scout").body));
ok("get_roster_scout accepts a scout as well as a report viewer",
  /public\.can_view_store_report\(\) or public\.can_scout\(\)/.test(created.get("get_roster_scout").body));
ok("every definer function pins search_path",
  [...created.values()].every((f) => /set search_path/.test(f.body) || /search_path to/.test(f.body)));
ok("ends by reloading PostgREST's schema", sql.trimEnd().endsWith("notify pgrst, 'reload schema';"));

// ── 144: a note is never invisible on its own event ───────────────────────
// ⚠ The roster scrape is delete-then-insert, so a dropped registration removes
// the member row. 143 listed the roster and nothing else, which meant every note
// written about that player STOPPED RENDERING on the event it described — with
// the row still in the table and still in their history. No error, nothing to
// notice. The union is the fix; losing it brings the silence back.
ok("144 re-creates get_scout_event",
  /create or replace function public\.get_scout_event\(p_event_id bigint\)/.test(sql144));
ok("the panel unions the roster with this event's notes",
  /mem as \(\s*\n\s*select \* from roster union all select \* from extra/.test(sql144));
ok("the off-roster half is exactly the notes with no roster row",
  /from public\.scout_notes n\s*\n\s*where n\.event_id = p_event_id\s*\n\s*and not exists \(select 1 from roster r where r\.player_key = n\.player_key\)/.test(sql144));
ok("each player says which side it came from", /'off_roster',\s+r\.off_roster/.test(sql144));
// "Signed up" is RPH's number. Folding our own hand-added rows into it would
// quietly restate a fact about their roster as something it is not.
ok("Signed up still counts only the roster",
  /'n_signed_up', count\(\*\) filter \(where not r\.off_roster\)/.test(sql144));
ok("off-roster players are counted separately",
  /'n_off_roster',count\(\*\) filter \(where r\.off_roster\)/.test(sql144));
ok("144 keeps the scout gate", /if not public\.can_scout\(\) then/.test(sql144));
ok("144 keeps the tracked-store scope", /untracked_store/.test(sql144));
ok("144 re-grants get_scout_event after replacing it",
  /grant execute on function public\.get_scout_event\(bigint\) to authenticated;/.test(sql144));
ok("144 ends by reloading PostgREST's schema", sql144.trimEnd().endsWith("notify pgrst, 'reload schema';"));

// The client can add a player RPH never recorded; the key is the folded name,
// which is what scout_player_key produces when there is no RPH id.
ok("the panel can add an off-roster player", /const addPlayer = async \(\) => \{/.test(src));
ok("adding one passes no RPH id", /p_player_name: nm, p_rph_user_id: null/.test(src));
ok("an off-roster row is marked, not hidden", /class="scout-offroster"/.test(src));

// ⚠ The refresh toast must not report a site-wide total as this event's count.
// An edge function deployed before 143 ignores {event_id} and refreshes every
// tracked SC; it echoes event_id back only when it understood us.
ok("the refresh distinguishes per-event from refresh-everything",
  /const perEvent = d && d\.event_id != null;/.test(src));
ok("the edge function echoes the event id back", /event_id: onlyEventId \?\? undefined,/.test(fn));
ok("an un-redeployed function says so", /Redeploy refresh-elo-rosters/.test(src));

// Removing a member added by user_id — 143 could only remove by email, so that
// row carried a button that silently did nothing.
ok("144 can remove a member by id",
  /create or replace function public\.scout_member_delete\(p_id uuid\)/.test(sql144));
ok("scout_member_delete is admin-only and granted",
  /is_tournament_admin/.test(sql144) &&
  /grant execute on function public\.scout_member_delete\(uuid\) to authenticated;/.test(sql144));
ok("the client falls back to removing by email pre-144",
  /scout_member_remove", \{p_email: m2\.email\}/.test(src));

// ── the sheet ─────────────────────────────────────────────────────────────
// Type, Tab, saved. No Edit/Save/Cancel — logging 24 people one modal at a time
// is what makes a scouting tool go unused.
ok("a cell commits on blur", /const commit = \(\) => \{[\s\S]{0,800}onCommit\(v\)/.test(src));
// ⚠ A cell re-seeds from the server value only when that VALUE changes, never
// because focus left — re-seeding on blur put the old text back mid-save.
ok("blur does not re-seed a cell from the stale prop", !/if\(!focus\)\{ setV\(value/.test(src) && /nv === lastProp\.current/.test(src));
ok("a failed save lets the next blur retry", /if\(ok === false\) base\.current = lastProp\.current/.test(src));
// An unchanged cell writes nothing, but shows a server value that moved while
// it had focus (the re-seed skips a focused cell).
ok("an unchanged cell writes nothing", /if\(v === base\.current\)\{[^}]*\}\s*return;/.test(src)
  && /if\(lastProp\.current !== base\.current\)\{ base\.current = lastProp\.current; setV\(lastProp\.current\); \}/.test(src));
ok("there is no Save button left in the sheet", !/ScoutNoteEditor|scout-btn--log/.test(src));

// ⚠ save_scout_note writes BOTH fields, and each save triggers a reload. Tab from
// Deck into Notes fast enough and the second save is built from the pre-save row,
// sending the OLD deck back and undoing the edit. Verified against a 600ms server:
// without `inflight` the second write carries deck:"".
ok("a cell edit sends its sibling back", /field === "deck"  \? value :/.test(src));
ok("the in-flight value beats the last loaded row",
  /const inflight = useRef\(new Map\(\)\);/.test(src) &&
  /held\.deck  != null \? held\.deck/.test(src));
ok("and is dropped once its reload lands", /inflight\.current\.delete\(p\.player_key\)/.test(src));

// ⚠ There is a GLOBAL button{border;background;padding;border-radius} rule, so
// anything meant to read as plain text in the sheet must unset all of it — this
// is exactly what broke when the old card-row styles were swapped out.
ok("the name and Elo buttons reset the global button chrome",
  /\.scout-namebtn,\.scout-elobtn\{background:none;border:none;padding:0/.test(css));
// The sheet SCROLLS sideways on a phone rather than collapsing to stacked cards
// (the site's usual mobile-table pattern) — collapsing puts you back at one
// player per screenful, which is the thing the sheet exists to fix.
ok("the sheet scrolls rather than collapsing", /\.scout-sheet-wrap\{overflow-x:auto/.test(css));
ok("the player column pins only where it scrolls",
  /@media \(max-width:760px\)\{\s*\n\s*\.scout-sheet \.ss-name\{position:sticky/.test(css));

// The event row IS the way in now — no intermediate expand, no separate button.
ok("the Scout tab's event row opens the sheet",
  /class="elo-scout-ev-row" onClick=\$\{\(\)=>onOpenScout && onOpenScout\(\{/.test(src));
ok("the old inline expand is gone", !/elo-scout-ev-roster|toggleEvent|openEvents/.test(src));

// One master refresh, in the Scout tab where you look for it.
ok("the master refresh lives in the Scout tab", /const refreshAll = async \(\) => \{/.test(src));
ok("it is admin-only", /\$\{isEloAdmin && html`<button class="scout-btn scout-btn--refresh"/.test(src));
ok("it is not duplicated on Upcoming SCs", !/refreshingRosters/.test(src));

// Removed outright — no orphan state, props, RPC args or CSS left behind.
ok("exclude-org is gone from the client", !/excludeOrg|eloExcludeOrg/.test(src));
ok("exclude-org is gone from the styles", !/elo-exclude-toggle|elo-scout-orgtoggle/.test(css));

// ── 147: the slate keeps an event for 24 hours past its start ─────────────
// Reported from the floor 2026-09-12: three 3:00 PM Set Championships were on
// the Scout tab at 2:59 and gone at 3:00. 143 scoped the slate to
// `start_datetime >= now()`, so an event left the list at the exact moment it
// became the one you were standing in — and a sheet is filled in DURING the
// event and finished on the drive home.
const rosterBody = (sqlText) => {
  const a = sqlText.indexOf("create or replace function public.get_roster_scout(");
  if (a < 0) throw new Error("missing get_roster_scout");
  return sqlText.slice(a, sqlText.indexOf(NL + "$$;", a));
};
ok("147 re-creates get_roster_scout", /create or replace function public\.get_roster_scout\(/.test(sql147));
ok("the slate keeps an event for 24 hours past its start",
  /where sc\.start_datetime >= now\(\) - interval '24 hours'/.test(rosterBody(sql147)));
ok("the start-line cutoff is gone", !/start_datetime >= now\(\)\s*$/m.test(rosterBody(sql147)));
// ⚠ The window is the ONLY thing 147 may change. Re-typing a 120-line function
// to move one predicate is exactly how a gate, a join or an aggregate quietly
// goes missing, and every one of those failures is silent: a widened gate shows
// one team's slate to another, a dropped LEFT JOIN hides every event whose
// roster has not been pulled yet.
check("nothing else about 143's body changed",
  rosterBody(sql147).replace(" - interval '24 hours'", ""), rosterBody(sql));
ok("147 keeps the grant it needs",
  /grant execute on function public\.get_roster_scout\(boolean\) to authenticated;/.test(sql147));
ok("147 reloads PostgREST's schema", sql147.trimEnd().endsWith("notify pgrst, 'reload schema';"));

// ⚠ The BULK sweep is deliberately NOT widened to match. It replaces a roster
// delete-then-insert, so pointing the automatic pull at events that have already
// been played risks overwriting the roster of the very sheet somebody is filling
// in. What makes that safe is the PER-EVENT refresh — the ↻ inside the sheet —
// which has never had a date filter and is how you re-pull the event you are
// sitting in. Put one there and the in-room workflow dies with no error.
{
  const i = fn.indexOf("if (onlyEventId != null) {");
  ok("the edge function has a single-event branch", i > 0);
  ok("the per-event refresh is not date-filtered",
    !/start_datetime/.test(fn.slice(i, fn.indexOf("} else {", i))));
}

// The chip that says a row has already begun. Before 147 the slate was all
// future, so the list needed no marker; now it does, or a Sunday-morning tab
// headed "Saturday, Sep 12" reads as stale data rather than as the event you
// were just at.
const ago = (mins) => m.scoutStartedAgo(new Date(Date.now() - mins * 60000).toISOString());
check("an event that has not started carries no chip", ago(-90), null);
check("the first hour just says it started", ago(30), "Started");
check("on the hour it starts counting", ago(60), "Started 1h ago");
check("after that it says how long ago", ago(190), "Started 3h ago");
check("a junk timestamp renders nothing", m.scoutStartedAgo("not a date"), null);
check("a missing timestamp renders nothing", m.scoutStartedAgo(null), null);
// The chip explains a window the database enforces. Two numbers, one fact.
ok("the client's stated window is the one the migration enforces",
  m.SCOUT_LIVE_HOURS === 24 && /interval '24 hours'/.test(sql147));
ok("the Scout row marks an event that has already begun",
  /began=scoutStartedAgo\(ev\.start_datetime\)/.test(src) && /class="elo-scout-began"/.test(src));
// It sits inside the .muted meta line, so it has to take its colour back or the
// one thing separating a live row from a listing is the grey of the address.
ok("the chip is not muted grey", /\.elo-scout-began\{color:var\(--accent\)/.test(css));

// ── 148: scouting an event outside the tracked bubble ────────────────────
// Zaven's ask: some of the team lives outside Chicagoland, and the event they
// are actually going to is exactly the one with no sheet. The constraint that
// came with it — "don't auto add any more to our main scouting tab" — is what
// most of this section pins: the AUTOMATIC slate is still elo_tracked_stores
// and nothing here may widen it. Only an explicit, attributed opt-in does.
const created148 = new Map();
{
  const re = /create (?:or replace )?function public\.([a-z_0-9]+)\(([^)]*)\)([\s\S]*?)\n\$\$;/g;
  let mm;
  while ((mm = re.exec(sql148))) created148.set(mm[1], {args: mm[2], body: mm[3]});
}

// The ledger is definer-only, like every other scouting table.
ok("148 creates the opt-in ledger", /create table if not exists public\.scout_events \(/.test(sql148));
ok("scout_events has RLS on", sql148.includes("alter table public.scout_events enable row level security;"));
ok("scout_events has no RLS policy", !/create policy[^;]*on public\.scout_events/.test(sql148));
ok("scout_events is not granted to anon or authenticated",
  !/grant [^;]*on public\.scout_events to [^;]*(anon|authenticated)/.test(sql148));
// ⚠ Same durability rule as scout_notes: lorcana_events is an UPCOMING feed that
// prunes what has happened, so a hand-added event that ages out of every feed
// must still resolve off its own stored label or the sheet stops opening.
for (const col of ["event_name", "start_datetime", "event_tz", "store_name"]) {
  ok(`scout_events stores ${col} on the row`, new RegExp(`\\n  ${col} +\\w`).test(sql148));
}
ok("the ledger is a resolution source of its own",
  /from public\.scout_events a where a\.event_id = p_event_id/.test(created148.get("scout_event_meta").body));

// ⚠ REVERSIBILITY. Removing an aged-out event must not orphan its sheet: without
// scout_notes as a last-resort source, scout_event_add refuses an event nothing
// can name, the notes survive only in each player's own history, and the sheet
// can never be opened again. That is the exact failure the graded view's
// per-card Hide was killed for — and this harness caught it being rebuilt.
ok("a note's own label can resolve an event",
  /from public\.scout_notes n where n\.event_id = p_event_id/.test(created148.get("scout_event_meta").body));
ok("remove reports the notes it leaves behind",
  /notes_kept/.test(created148.get("scout_event_remove").body));

// ⚠ The gate WIDENS IN PLACE rather than being renamed. Every caller — both
// versions of get_scout_event, save_scout_note, and the edge function — reads
// scout_event_meta's `tracked` and means "may we scout this". A new column plus
// a re-gate of every caller would mean 144 and 148 both re-create
// get_scout_event, so pasting 144 AFTER 148 would silently revert the gate and
// an added event would stop opening, blaming the store. Widening the flag the
// callers already read makes the paste order stop mattering.
ok("scout_event_meta must be dropped before it is re-created",
  /drop function if exists public\.scout_event_meta\(bigint\);\s*\ncreate function public\.scout_event_meta\(/.test(sql148));
ok("tracked now means tracked-store OR opted-in",
  /\(t\.store_id is not null or a\.event_id is not null\)/.test(created148.get("scout_event_meta").body));
ok("the narrow facts are still reported separately",
  /store_tracked boolean, opted_in boolean/.test(sql148));
ok("get_scout_event still gates on v_meta.tracked",
  /if not v_meta\.tracked then[\s\S]{0,200}untracked_store/.test(created148.get("get_scout_event").body));
// The drop takes the grants with it, and service_role's is what the edge
// function needs — the matview-grant trap in function form, a second time.
for (const role of ["authenticated", "service_role"]) {
  ok(`148 re-grants scout_event_meta to ${role}`,
    new RegExp(`grant execute on function public\\.scout_event_meta\\(bigint\\) to ${role};`).test(sql148));
}

// The two new RPCs: gated, granted, revoked, and refusing an event nothing can
// name (a ledger row pointing at a bare number is worse than no row).
for (const name of ["scout_event_add", "scout_event_remove"]) {
  ok(`client calls ${name}`, new RegExp(`sbClient\\.rpc\\("${name}"`).test(src));
  ok(`148 defines ${name}`, created148.has(name));
  ok(`${name} checks can_scout() itself`,
    /if not public\.can_scout\(\) then\s*\n\s*raise exception 'not authorized';/.test(created148.get(name).body));
  ok(`${name} is granted to authenticated`,
    new RegExp(`grant execute on function public\\.${name}\\(bigint\\) to authenticated;`).test(sql148));
  ok(`${name} is revoked from anon`,
    new RegExp(`revoke all on function public\\.${name}\\(bigint\\) from public, anon;`).test(sql148));
}
ok("adding refuses an event we cannot name",
  /if v_meta\.event_id is null then[\s\S]{0,120}raise exception/.test(created148.get("scout_event_add").body));
ok("re-adding keeps whoever added it first",
  !/added_by\s*=\s*excluded\.added_by/.test(created148.get("scout_event_add").body));

// ⚠ ZAVEN'S CONSTRAINT. The automatic half of the slate must stay exactly what
// 147 shipped: set_championships joined to elo_tracked_stores. The only new rows
// come from the ledger, and they are MARKED, so the tab never quietly grows.
const rosterBody148 = rosterBody(sql148);
ok("the automatic slate still comes from the tracked stores alone",
  /from public\.set_championships sc\n      join public\.elo_tracked_stores t on t\.store_id = sc\.store_id/.test(rosterBody148));
ok("the added rows come from the ledger", /from public\.scout_events a/.test(rosterBody148));
ok("an added row is marked", /'added',\s+e\.added/.test(rosterBody148));
ok("and says who added it", /'added_by',\s+e\.added_by/.test(rosterBody148));
// An added SC at a tracked store is already on the automatic half; without this
// it lists twice and the tab reads as a duplicate-rows bug.
ok("an added tracked SC cannot list twice",
  /not exists \(select 1 from tracked_ev te where te\.event_id = a\.event_id\)/.test(rosterBody148));
// 148 supersedes 147, so pasting 148 alone still gets the 24-hour window — on
// BOTH halves, or a hand-added event would vanish the moment it started.
check("148 carries 147's window on both halves",
  (rosterBody148.match(/>= now\(\) - interval '24 hours'/g) || []).length, 2);
// …and supersedes 144's get_scout_event, so pasting 144 afterwards can only cost
// the "added by" line, never the roster/notes union it exists for.
for (const marker of ["extra as (", "true as off_roster", "'n_off_roster'"]) {
  ok(`148 carries 144's union (${marker})`, created148.get("get_scout_event").body.includes(marker));
}
ok("148 reloads PostgREST's schema", sql148.trimEnd().endsWith("notify pgrst, 'reload schema';"));

// ── 148: the client ──────────────────────────────────────────────────────
// The tracked-store gate used to sit on the calendar and the near-me finder as
// well, which made the out-of-bubble events a scout most wants a sheet for the
// exact ones with no way in. get_scout_event is the scope now, and its refusal
// is where you add the event.
ok("no client surface pre-filters on the tracked-store list",
  !/useTrackedStoreIds|scoutTracked/.test(src));
ok("the finder offers scouting on any listing",
  /const finderEntry = \(s, o\) => calendarStoreEntry\(\{\.\.\.s, \.\.\.o, event_id: o\.event_id/.test(src) && !/scoutTracked\.has/.test(src));
ok("the refusal offers the add", /class="scout-btn scout-btn--add"[\s\S]{0,120}onClick=\$\{addEvent\}/.test(src));
// Adding and then hunting for a second button is two steps for one intention,
// and the roster is the whole reason you added it.
ok("adding pulls the roster when we have never seen one",
  /if\(after && after\.event && !after\.event\.scraped_at\) await refresh\(\);/.test(src));
// ⚠ A chip inside .elo-scout-ev-store is simply GONE on a long store name — that
// span ellipses — with nothing on screen to say it existed.
ok("the Scout row's Added chip is a sibling of the ellipsing store name",
  /<span class="elo-scout-ev-storeline">\s*\n\s*<span class="elo-scout-ev-store">\$\{ev\.store_name\}<\/span>/.test(src));
ok("the storeline lets the name ellipse and the chip keep its width",
  /\.elo-scout-ev-storeline\{display:flex/.test(css) &&
  /\.elo-scout-added\{flex:0 0 auto/.test(css) &&
  /\.elo-scout-ev-store\{[^}]*min-width:0/.test(css));
// An added event at a TRACKED store is on the tab either way, so "Added" would
// name the wrong reason and Remove would appear to do nothing.
check("the Added chip and Remove need an untracked store",
  (src.match(/ev\.added && !ev\.store_tracked/g) || []).length, 2);
ok("removing is two-tap", /if\(!armedRemove\)\{ setArmedRemove\(true\); return; \}/.test(src));
ok("and says the notes are kept", /kept in \$\{kept===1\?"that player's":"those players'"\} history/.test(src));
ok("the empty Scout tab says the tab can be filled by hand",
  /add it to scouting\.<\/div><\/div>`/.test(src));

// The behaviour harness. The SQL above is text; these run it. Not wired into CI
// (no Postgres there), so the guard is that they exist and still cover the one
// case that was actually found broken.
{
  const fixture = read("../supabase/diagnostics/scout_any_event_fixture.sql");
  const checks = read("../supabase/diagnostics/scout_any_event_checks.sql");
  ok("the fixture builds a stub auth schema", /create schema if not exists auth;/.test(fixture));
  ok("the fixture warns it is not for a real database", /NEVER point this at a real database/.test(fixture));
  ok("the checks cover reversibility", /must still RESOLVE, so the UI can offer Add again/.test(checks));
  ok("the checks cover the 24-hour window on added events", /40-day-old added event is on the slate/.test(checks));
  ok("the checks cover the de-dupe", /listed % times/.test(checks));
  ok("the checks cover the gate", /let a stranger in/.test(checks));
  ok("the checks end on a verdict", /ALL SCOUT CHECKS PASSED/.test(checks));
}

console.log(failed ? `\n${failed} FAILED` : "\nall passed");
process.exit(failed ? 1 : 0);
