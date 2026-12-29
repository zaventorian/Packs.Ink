# What runs by itself, and what still starts with a chat

Written 2026-09-30, after Zaven asked which manual workflows could be streamlined.
One row per workflow: what notices the change, what acts on it, and what is left
for a person. "Routine" means a scheduled Claude task on Zaven's desktop (it has
the browser, the residential IP and the database); "CI" means GitHub Actions.

## The map

| Workflow | Notices | Acts | Left for Zaven |
|---|---|---|---|
| Card and sealed prices | CI, three times a day | CI | nothing |
| New sealed product on TCGplayer | CI (daily loader) | CI | nothing |
| New single or promo on TCGplayer | CI catalog watch, tracking issue | **Intake routine** prepares the fix | say "push" |
| New set group on TCGplayer | CI catalog watch | Intake routine writes the set-row migration and applies it | nothing |
| Spoilers: official gallery, duels.ink renders | CI source watch | Intake routine runs the importers | check the art once |
| Pins and lore counters | CI source watch (lorcanaplayer) | Intake routine prepares the entry and the photo cut | approve the photo, say "push" |
| Calendar: Challenges, qualifiers | CI calendar watch + CCQ scan | Intake routine fills in venue, map point and link, and confirms every row that checks out | nothing (it reports what it confirmed and what it left) |
| Graded eBay sales | Routine, daily (also reads slab labels for Challenge promos whose title names no finish) | Routine | rule on held outliers |
| Raw eBay sales (the promos TCGplayer can't price) | Routine, daily | Routine | rule on held outliers |
| PSA population | Routine, weekly (new 2026-09-30) | Routine | sign in to collectors.com when the session lapses |
| Elo ratings, store status | CI, weekly and hourly | CI | merges and one-off events |
| Tournament decklists (inkDecks) | nobody | chat | still a chat: needs Zaven's browser profile |
| News and articles | **Intake routine** drafts from the day's changes | Routine stages a draft and translates it | Approve / Request edits / Deny in the review queue on `/news` |
| Discord daily and weekly report | CI | CI | nothing |
| Feedback inbox | site badge | chat | reply |
| Amazon stock and price check | nobody | a person, by hand | see below |
| Japan Core legality, brand art bundle | dated reviews in the catalog watch | chat | hand over the bundle link |

## The intake routine

`packs-ink-intake`, daily at 8:30 AM. It reads what CI already found overnight
(the "Catalog watch: open findings" issue, the source watch and the calendar
watch) and works the list.

It may do on its own, because each is already guarded and reversible:

- link a TCGplayer product to a card when the name and the printed number both match exactly one card;
- apply a set-row migration for a new TCGplayer group;
- run `import_duels_art.py --commit`, `import_official_set.py`, `link_calendar_events.py`;
- add venue, coordinates and registration link to a calendar row;
- confirm a calendar row that checks out (Zaven, 2026-10-03: *"if it looks legit, add it. I cannot manually approve these. If the listing changes, we can remove it."*). Checks out = the Ravensburger Play listing (or the organiser's page) is live and upcoming, names a qualifier or Challenge, and the date matches. Left unconfirmed, and named in the report: a side event at a CCQ (`SIDE`, `paralelo`, a prize-pack tournament on the same day as the main event), a duplicate of a row already on the calendar, a listing that is gone or cancelled. An event the official Challenge page lists that the calendar lacks is ADDED confirmed;
- write a news draft.

It prepares, and stops, for anything that changes the site's code or publishes
something: a new promo row, a new pin or counter. That
work lands as commits on a local `intake/<date>` branch with the guards run, and
the report says what is waiting. Nothing is pushed or deployed until Zaven says
"push".

## News

Stories live in `public.news_articles` (migration 217) and show on `/news`
(a newspaper front page, search, section links, one address per story at
`/news?na=<slug>`) and as tiles in the home News box for 21 days. Since 2026-12-21.

The intake writes each story as Markdown in `drafts/news/<date>-<slug>.md` (the
format is in the header of `scripts/news_draft.py`) and stages it with
`python scripts/news_draft.py <file>`: a DRAFT, which nobody but an admin can
see. Zaven reviews it in the queue at the top of `/news` (an admin also gets a
"N news stories to review" tile in the home News box) and presses Approve,
Request edits (with a note) or Deny. Nothing goes live without that click.

What makes a story, and what it looks like (Zaven, 2026-12-21, after 26 long
drafts piled up: "most of the stories are wayy too long", "most need images",
"if a promo is announced, sure, but not just that tcg player added it"):

- **A TCG Player listing is not a story.** An announcement, a release, a ban, a
  result, an event with a date or a real price move is. Check the official page
  first (disneylorcana.com/en/news): the Core ban of November 3 and the World
  Championship were never drafted because only our own diffs were read.
- **A finished big event is a story** (Zaven, 2026-12-22, after DLC Tampa had
  none): one story for the weekend, with who won Main Event 1, who finished first
  in Main Event 2 (no "winner": it has no top cut) and who won the qualifier held
  there. Lead picture: the winning list's own Packs.Ink deck image.
- **A qualifier getting a date or a venue is not a story** (Zaven, 2026-12-22:
  put it on the calendar with all the details). It goes on the calendar,
  with format, seats, fee, times, rounds and cut, prizes and the real venue in
  `notes`, which visitors read: write it for them, never "auto-published" or
  "proposed by". An entry window players must act on can be one story.
- **Short, but it answers the obvious questions.** A promo is a headline, a
  one-sentence Summary and one or two lines: how it is handed out, its number,
  what differs from the normal card. An event or product is about 60 to 110 words. The loader warns over
  130. Plain headline, no numbers dump.
- **A picture on every story**, first in the body, from `Logos/` or a host the
  CSP allows (`IMG_HOSTS`; the loader refuses others). The front page uses the
  first one.
- **A public source only when it is official** (Ravensburger, Disney Lorcana,
  Ravensburger Play, the event's organiser), as one `Source: [name](url)` line,
  which renders as a small footnote. Never Lorcana Player or another fan site:
  what came from one goes in the reviewer notes, marked unconfirmed.
- One story per event: later news about the same thing revises that draft.

- A credit to a photo source in the public text is FLAGGED by the loader and
  the server will not approve it (`test_no_photo_credits.mjs`).
- `python scripts/news_draft.py --pending` lists stories sent back for edits
  (revise the Markdown and re-run the script: it goes back to "draft" with the
  note kept) and every draft or published story missing a translation.
- Every story is translated into ja/de/fr/it: `drafts/news/i18n/<slug>.json`,
  attached with `--i18n`. A translation is shown only while it matches the
  current English (`en_hash`), so an edit falls back to English until it is
  translated again.
- The script needs the service key: `scripts/.env` in the main checkout, or
  `PACKSINK_ENV=<path to that .env>` from a worktree.

## Amazon

The stock and price check was built as a checklist for a signed-in admin at the
top of `/gear` (migration 137) and has never been run. Each listing is opened by
hand and marked In / Out / Over; "Over" means more than 20% above the MSRP typed
in for that product. Hidden listings leave the home row and `/gear`.

It is not a routine because reading Amazon's pages with a program or an agent is
what Amazon's Conditions of Use prohibit, and the Associates account is what is
at risk. The licensed way to know stock and price is the Creators API, which
opens at 10 qualifying sales in 30 days.
