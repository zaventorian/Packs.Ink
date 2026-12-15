---
name: inkdecks-import
description: Import new 3-star inkDecks tournaments into packs.ink Bulk Upload — find every event newer than the last one added, pull every top-cut decklist inkDecks has (top 8, 16, 32, 64…), and upload them. Use when Zaven says "import the tournaments", "add the new tournaments", "run the inkdecks import", or asks what 3-star events are missing from packs.ink.
---

# inkDecks → packs.ink tournament import

Pull every `relevance=3` (3-star) tournament on inkdecks.com that is newer than the newest tournament already on packs.ink, and bulk-upload its **top-cut placements, as deep as inkDecks publishes them** (see Stage 3) to the Tournaments tab.

**Collecting from inkDecks (Stages 2–3) must run through Claude in Chrome. Not a script, not a fetcher — Zaven's explicit rule, and Cloudflare enforces it anyway** (a non-browser client eats a challenge on request one). This skill IS the routine. Since 2026-11-26 it also runs unattended as the scheduled task `tourney-scan-weekly` (Monday ~6 AM; prompt in `~/.claude/scheduled-tasks/tourney-scan-weekly/SKILL.md`), which adds a 10-day lookback (candidates dated on/after cutoff − 10 days, deduped against the DB by date + name/players) so late-posted weekend events aren't lost. **Uploading (Stage 4) does NOT use the browser:** it goes straight to the database over the Supabase connection (Zaven, 2026-11-04).

**Zaven's browser is Brave — the extension runs there, not in Chrome** (2026-09-28). If `list_connected_browsers` comes back empty, Brave simply isn't open: ask him to open it. Don't launch Chrome to "fix" it — its Default profile has the extension installed but never connects, and the only Chrome that should be running is the burner Terapeak one (`--remote-debugging-port=9222`, the graded scrape). Never touch that one.

**When Zaven says "run it": execute Stages 1→5 end-to-end without asking.** The only thing that might need him is clearing a Cloudflare checkbox once (Stage 3).

## Stage 0 — Check RPH first: whole fields beat inkDecks top 8s

Some events publish **every** decklist on Ravensburger Play (RPH), with no login needed. When an event does, upload its whole field from RPH, not its top 8 from inkDecks. On 2026-11-04, 109 of 201,350 completed events had published lists, 22 of them with 100+ players. Most majors never publish: Indianapolis, both Dortmund DLCs, NACC and the European Championship did not.

- **Recent events only (the normal run):** the completed list ends with the newest events, so scan from the LAST page backwards and stop once a page has nothing on or after the cutoff. On 2026-11-10, pages 820→687 covered 10/30 onward (~5 min). Ch'Nordcana Days 4 was the one 3-star event with published lists.
- **Finding them:** the events list ignores every filter on completed events, so scan it all: `/events/?game_slug=disney-lorcana&display_statuses=completed&page_size=250&ordering=id&page=N`, 806 pages, about 10 minutes. Keep rows whose `settings.decklist_status == "PUBLISHED"`. For a single new event, just read `/events/<id>/`.
- **Building the payload:** `python scripts/rph_event_payload.py <rph_id> <scratch_dir>` writes `<id>.event.json`.
  - Places come from RPH: the top cut from the elimination matches (1st, 2nd, Top 4…), everyone else by final rank ("129th").
  - Names are the event handles. `NAME_ALIASES` fixes RPH names the catalog spells differently; add one only after matching the card itself.
  - Read `<id>.meta.json` for skipped (empty) lists and notes.
- **Upload:** use `scripts/upload_tournament.py`, the same way as Stage 4.
- **Upgrading an event already on the site** (top 8 from inkDecks), as done for 16 events on 2026-11-04:
  1. Back up the old entry.
  2. Rename it (append " [replacing]").
  3. Upload the full field under the site's name and date.
  4. Verify every deck's fingerprint.
  5. In one transaction: pair each old deck with a **card-identical** new deck (prefer the same placement bucket, then the same name), move `deck_short_links` and `share_token` across, then delete the old decks and the old tournament.
  - Move links only between identical lists. A link that opens a different list is worse than a broken one.
- **inkDecks' specific places are not real.** "3rd" and "5th"–"8th" in a single-elimination top cut are invented; RPH's buckets (Top 4, Top 8) are correct.

## Stage 1 — Find the cutoff

`select max(event_date) from public.tournaments;` over the Supabase MCP (or open `https://packs.ink/decks`, Tournaments tab, newest card first). **That date is the cutoff.** Everything strictly newer than it gets imported.

## Stage 2 — List the candidates

Open `https://inkdecks.com/lorcana-tournaments?relevance=3`. `get_page_text` gives date / set / format / name / organizer / players / country per row. Take every row dated after the cutoff.

Then `read_page` (filter `interactive`) to get each event's href — **you must scroll the table into view first**, the rows are not in the a11y tree until then. URLs look like
`https://inkdecks.com/lorcana-tournaments/<slug>-tournament-decks-<id>`.
Faster, and no scrolling: `javascript_tool` on the same page —
`[...document.querySelectorAll('a[href*="/lorcana-tournaments/"]')].map(a=>a.textContent.trim()+' -> '+a.href)`. It is still the real browser reading its own DOM, not a fetcher.

## Stage 3 — Per event: collect the decks

Open the event page. `get_page_text` gives **players, date, format** (use these, not the list page's) and the RANK table. Scroll down, then `read_page` for the deck hrefs (`/lorcana-metagame/deck-<slug>-<id>`).

**Take every top-cut tier inkDecks has, as deep as the data is complete (Zaven, 2026-12-15; replaces the old top-8-only rule).** Tiers run `1st`, `2nd`, `3rd`, `Top4`, `Top8`, `Top16`, `Top32`, `Top64`. A 60-player event with a Top 16 gets all 16; a 2,000-player DLC can go to Top 64. **Gate per tier: include a tier below Top 8 only if every row in it has a deck list.** If a deeper tier is spotty (rows with no list, Cloudflare-gated lists you couldn't get), stop at the last complete tier, and never go below Top 8 for that reason. A row absent from inkDecks entirely doesn't break the gate (Fall League 2026 had 31 Top-32 rows). Use the ranks exactly as published: if inkDecks only has Top 4 / Top 8, that's what goes in; never invent in-between places. Expect fewer than 8 sometimes — some events publish no winner's list, some rows are "Hidden Deck" with no list at all (skip those; don't create an empty placeholder).

**⚠️ Placement comes from the event table's RANK column, NEVER the deck page.** Deck pages expand the buckets into invented specifics — one event read "4th, 4th, 8th, 8th" for two Top4s and two Top8s. Write `1st` / `2nd` / `3rd` / `Top 4` / `Top 8` / `Top 16` / `Top 32` / `Top 64` (with the space; the RPC accepts all of them).

**The first deck page you open may trigger a Cloudflare Turnstile.** You cannot solve it. Stop, tell Zaven which tab to look at, and wait for him to click "Verify you are human". One clearance covered ~45 consecutive deck loads in testing — it will not re-fire mid-run. (On 2026-09-28 in Brave it never fired at all, across 33 deck pages.)

**Do NOT use the Export-this-Deck button.** `get_page_text` on the deck page already renders the list as `4 Card Name - Version` per line — exactly what `parseDeckText` wants. Export only offers image/Pixelborn/TXT/QR downloads, which is strictly worse.

**Faster: extract with `javascript_tool`, which also does the sum check for you.** The event table renders TWICE (desktop + mobile copy), so dedupe rows by href; a row with no deck link is a list-less placeholder ("Submit Deck"). On the deck page, `innerText` separates quantity and name with a **non-breaking space + tab**, so a literal `' '` in the pattern matches nothing — use `\s+`:

```js
(() => { const t=document.body.innerText; const s=t.search(/(CHARACTERS|ACTIONS|SONGS|ITEMS|LOCATIONS) \(\d+\)/); let e=t.indexOf('BUY THIS DECK', s); if (e<0) e=t.length;
  const secs=[], cards=[]; let cur=null;
  for (const l of t.slice(s,e).split('\n').map(x=>x.trim()).filter(Boolean)) {
    let m=l.match(/^(CHARACTERS|ACTIONS|SONGS|ITEMS|LOCATIONS)\s*\((\d+)\)$/); if(m){cur={n:m[1],st:+m[2],sum:0};secs.push(cur);continue;}
    m=l.match(/^(\d+)\s+(\S.*)$/); if(m&&cur){cur.sum+=+m[1];cards.push(m[1]+' '+m[2].replace(/\s+/g,' ').trim());} }
  return secs.map(x=>x.n+' '+x.sum+'/'+x.st).join(', ')+'\n'+cards.join('\n'); })()
```

**⚠ Put a 1-second `wait` between each `navigate` and the `javascript_tool` after it.** Without it the extension detaches ("Debugger is not attached to the tab") on roughly every fourth page of a batch. With it, 4 decks per batch ran clean every time.

Verify each list sums to the type counts the page states (`CHARACTERS (52)` + `ITEMS (5)` + `ACTIONS (3)` = 60) before using it. Genuine anomalies exist — lists of 61 have shown up three times now (Conflux/Andries; PimpCon 2026-09-20 had two, both from the same reporter, and the page itself said "61 Cards"). 61 is legal — Lorcana is a 60-card MINIMUM — so upload as published and flag it.

**inkDecks stores some emoji as a literal letter `n`** (U+006E, checked by code point): `CZARO nn nn`, `[Q2W] EvilBunny nnnn` — a flag emoji is two code points, hence `nn`. The emoji can't be recovered; on 2026-09-28 the trailing n-runs were stripped (`CZARO`, `[Q2W] EvilBunny`) and the report said so.

**inkDecks swaps Latin `a` for Cyrillic `а` (U+0430) in some player names** (DLC Nanjing 2026-11-21: "Askа Rögnudóttir", "Hаruki Usui"). Replace U+0430 with `a` before upload (done 2026-11-26).

**Two lessons from 2026-11-10.** First, on some deck pages "BUY THIS DECK" comes BEFORE the list, so search for it from the section header onward (the extractor above does), or the deck comes back empty. Second, don't load deck pages in a hidden iframe: Cloudflare challenges the frame. Normal navigation never needed a click that run, and one "Just a moment…" page cleared on its own after about 5 s. To get 50+ lists out of the browser without the tool's ~1 KB truncation, store each list in `localStorage` on inkdecks.com, write the JSON into the page as `<article><pre>`, and read it with `get_page_text`. Clear the key when you're done.

Keep what you collect in a scratchpad file as you go — ~35 lists is more than you want to reconstruct if the context compacts mid-run.

## Stage 4 — Upload (database, no browser)

**Do not open the Bulk Upload modal.** Upload each event with `public.admin_import_tournament(event jsonb, commit boolean default false)` (migrations 201 and 202).

**The usual way is the script.** Write the event JSON (shape below) to a scratchpad file, then:
`python scripts/upload_tournament.py <event.json> --report <dry.json>` for the dry run, then the same command with `--commit`.
It uses the service key in the gitignored `scripts/.env`, so the decklist text never goes through the MCP; a worktree needs that `.env` copied in. It prints the deck-total distribution, any unmatched or over-cap rows, and the problems. A 706-deck field (DLC Bangkok, 2026-11-04) dry-ran in 5 s and uploaded in 6 s. The MCP `execute_sql` call below still works for one small event, but anything past a few decks is too much text to pass through it. Its card matcher is a SQL copy of the app's `parseDeckText`; on 2026-11-04 it gave back the stored card ids for all 500 tournament decks then on file. On commit it hands the rows to the same `bulk_upload_tournament` RPC the modal uses, running as the tournament admin, so decks come out ownerless and public with inks filled in. Site users cannot call it (execute is revoked from anon and authenticated).

The event is one JSON object. Keep the `$j$` dollar quotes so apostrophes and newlines in names and lists need no escaping:

```sql
select public.admin_import_tournament($j${
  "name": "Lorcana Challenge — Somewhere", "event_date": "2026-10-31",
  "format": "core", "num_players": 412,
  "rows": [
    {"place": "1st",   "player_name": "Name", "decklist": "4 Card - Version\n4 Other Card\n..."},
    {"place": "Top 8", "player_name": "Name", "decklist": "..."}
  ]}$j$::jsonb);
```

1. **Dry run first** (no second argument). Nothing is written. It returns `problems` plus one report per row: `total`, `lines`, `cards`, `inks`, `unmatched`, `over_cap`. Check every row's `total` and `lines` against the source list (the section-count sum from Stage 3). `problems` must be `[]`.
2. **Commit** with the same JSON and `, true)` as the second argument. It raises, and writes nothing, if anything in `problems` is set: a card line it could not match, an unreadable place, an empty list, a format other than `core`/`infinity`, or a tournament already stored under the same name and date. The duplicate check is what makes a retry safe. It returns `tournament_id`.

Rules that still apply. Places are `1st` / `2nd` / `3rd` / `Top 4` / `Top 8` / `Top 16` / `Top 32` / `Top 64`. **Leave out `deck_name`**, because blank is the intent (Zaven, 2026-08-22): a nameless tournament deck renders as "<Event> — <Place>". Upload the oldest event first. Hidden-deck rows with no list stay out.

An `unmatched` line usually means one of three things. It may be a section header the extractor kept (`CHARACTERS (52)`). It may be a Dreamborn-style `(2-205)` suffix, which the SQL copy does not read, so drop the suffix. Or the card may be missing from the catalog, a brand-new card for example. Fix the text and dry-run again. If the card really is missing, stop and tell Zaven; don't drop the line. `over_cap` (more than 4 of one card) is a warning only. `bulk_upload_tournament` clamps each quantity to 4, except Dalmatian Puppy - Tail Wagger and Microbots, which get 99 (migration 204). Two DLC Manila lists are 60 Dalmatian Puppy.

Every list of an event is resolved in one pass (202): 500 decks take under a second. Keep each call to one event.

**Verifying over REST with the service key fails:** `tournaments` returns 403, because that role was only ever granted what it needed. Check the stored decks over the MCP instead. Compare an md5 of the sorted `player|place|total|distinct cards` lines on both sides. Count *distinct* cards, not lines, because a list that names one card on two lines (base + Enchanted, as on 6 Bangkok RPH lists) is stored as one row.

**The `decklist` is the card lines only.** The Stage 3 extractor's first output line is its summary (`CHARACTERS 52/52, ITEMS 5/5, …`). Use it for the sum check, then leave it out of `decklist`; otherwise it lands in `unmatched` and blocks the commit.

**If the app's matcher changes** (`parseDeckText` or `scoreRow` in Index.html, `SUPPRESSED_CARD_IDS`, or the foil-companion rules), re-run this replay before you trust the SQL copy. It rebuilds every stored tournament deck as text and resolves it again, then compares the card ids, quantities and inks with what is stored. On 2026-11-04 it came back 500/500 on both, in 0.75 s. Keep the `materialized` keywords: without them Postgres re-runs the resolver once per deck and the call times out.

```sql
with decks as materialized (
  select td.deck_id, row_number() over (order by td.deck_id) n,
    string_agg(dc.quantity || ' ' || c.name || coalesce(' - '||nullif(c.version,''),''), E'\n' order by c.name) txt,
    jsonb_object_agg(dc.card_id, dc.quantity) stored
  from tournament_decks td join deck_cards dc on dc.deck_id=td.deck_id join cards c on c.id=dc.card_id
  group by td.deck_id),
allres as materialized (select public.import_resolve_decklists(array(select txt from decks order by n)) a),
cmp as (select d.stored, to_jsonb(dk.inks) stored_inks, r->'inks' got_inks, r->'unmatched' um,
   (select jsonb_object_agg(e->>'card_id', (e->>'quantity')::int) from jsonb_array_elements(r->'entries') e) got
   from decks d join public.decks dk on dk.id=d.deck_id cross join allres, lateral (select allres.a->(d.n::int-1) r) x)
select count(*) decks, count(*) filter (where got=stored and jsonb_array_length(um)=0) cards_exact,
  count(*) filter (where got_inks=stored_inks) inks_exact from cmp;
```
`select … into strict` from `tournament_admins` fails loudly if a second admin is ever added. If that happens, pick the uploader explicitly in `admin_import_tournament`.

## Stage 5 — Verify

Confirm the new card reads the right date / deck count / player count, then open one deck and check its card count + per-ink split against inkDecks. Report per event: name, date, players, decks uploaded, and **why** any event came in under 8.

**The stronger check is REST, and it covers every deck, not one.** Tournament decks are public and ownerless, so `deck_cards` is anon-readable: pull `tournament_results_v?tournament_id=in.(…)` for the deck ids, then `deck_cards?deck_id=in.(…)`, and per deck compare **sum(quantity)** to the source total and **row count** to the source's line count. A card name `parseDeckText` failed to resolve is dropped silently at upload — the deck just comes in at 56 — and a one-deck spot check will usually miss it. Also confirm each tournament exists exactly once (the renderer freeze is exactly when a double-click would happen).

## Gotchas that cost time before

- **"Untitled deck" appearing anywhere means migration 116 got reverted.** It was applied 2026-08-22; before it, all three RPCs coalesced a NULL name to that literal. Check `bulk_upload_tournament`, `admin_update_tournament_deck`, `admin_add_tournament_deck`.
- **Fixing names after the fact:** use the tournament's **✎ Edit all** modal, not the per-deck ✎ Edit. Edit-all only calls the meta RPC when a name actually changed and only rewrites cards when the decklist text changed — per-deck Edit always replaces the cards.
- **Edit-all is flaky to drive.** The first click after a page load often doesn't register (click again), and the Save button's ref can go stale between `find` and click — screenshot first, then click Save by coordinate in the same batch.
- **Reading data back:** `tournament_results_v` is anon-readable. The publishable key is in Index.html (`grep -oE 'sb_publishable_[A-Za-z0-9_-]+' Index.html | head -1`), which makes a REST probe the fastest way to confirm what actually got stored.

## Not this skill's job

Backfilling events older than the cutoff. If Zaven wants a missed one (they do exist — 3-star events that were never added), he'll name it.
