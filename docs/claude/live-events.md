# Compete (`/compete`; `/live` until v596)

Live since v582 (2026-12-21). The v586 section below wins wherever an older section disagrees.

Live coverage of ANY Ravensburger Play Hub Lorcana event: pairings, standings with the Play
Hub's exact tiebreakers, cut and Day 2 odds with a what-if, meta by ink pair and by deck,
matchups, decklists and card stats, the top-cut bracket, the rest of the weekend at the same
store, followed players with alerts, player profiles, and a Discord follow/feed bot. Zaven's
brief: recreate the DLC Tampa coverage site (Ryan's, d17gu69hfiuatc.cloudfront.net/tampa.html),
make it better, make it work for any event, add profiles and a Discord tracker.

Branch `live/events` (merges `live/profiles` and `live/discord`). Nothing pushed, deployed or
applied.

## Coming up on player pages (v629, 2026-12-31)

- Zaven's ask and his pick, "Everything, public": every sign-up, weeklies and prereleases included, for anyone who opens the page. It reverses 232's rule that only the linked account sees its own.
- `player_upcoming(uid)` (migration 235) reads `rph_signups`, one player at a time; the table itself still has no grant. The Worker adds it to `/live-api/player/<uid>` as `upcoming`; no answer means no card, so 235 and the deploy can go in either order. The local dev server doesn't send it.
- Page: "Coming up" under the headline numbers, six rows, then "Show all". The day is the event's own (`dayAt`), never a slice of the UTC start: a Friday night in Boise is Saturday in UTC.
- Page only: never on the player card or report pictures. v629 put a "Next up" line on the card and Zaven had it out the same day (v630).
- Card wording (v630): results in three or more sets read "Set Championships", not "Set Championships across 3 sets"; he found "across" and "sets" awkward, and the label beside it has the count.
- A player with sign-ups but no results still has no page.
- `KITS` (live/awards.mjs) knows Into the Inkdark's Set Championships from March 19, 2027 (to April 11), so results from then on count for that set. Its promo is still to add.

## Home store on player pages (v627, 2026-12-30)

- Zaven's ask; it reverses 213's "a profile never reveals a home store". `collect_homes` (scripts/load_rph_profiles.py) picks the store with the most events in the last 12 months, weeklies included: three or more, circuit, 64+ and online events left out, a tie goes to the latest visit.
- `rph_home_stores` + `player_home(uid)` (migration 234), one player at a time, no table grant. **Apply 234 before merging**: the Mon/Fri refresh runs main's loader and stops without the table. The Worker adds it to `/live-api/player/<uid>` as `home`; no answer means no line. The local dev server doesn't send it.

## v618: a Last Chance Qualifier's own page (2026-12-28)

An LCQ has no Swiss, so the page built for Swiss and a top cut said 0 played, had no standings, called everyone who lost round 1 a no-show, and drew eight brackets as one.

- **`pods(model)`** (engine.mjs): the Play Hub never says who shares a pod, and tables don't either. Each pod is followed back from its final, round by round, which also puts every round in bracket order. All four LCQs come out as eight pods, the same as grouping everyone who met. The few players who never had an opponent (2 to 9 an event) belong to no pod.
- **Overview** = the eight pod winners. **Brackets** (`t=top`, `pod=<winner's uid>`, `all=1` for every round) = one pod at a time, from its quarterfinals. **Standings** and the download = grouped by pod finish, no place. **Pairings** = records going into the round.
- `settlePlaces` leaves LCQs alone (no champion, no missing final), the no-show rule needs a Swiss round 1, and someone knocked out isn't "dropped".

## v616: ink pairs from earlier events, and every name opens a profile (2026-12-28)

- **`/live-api/pairs`** = `player_last_pairs()` (**233 must be applied**; until then it answers 502 and the
  page simply shows no faded inks): the newest pair on record per player, events of the last 180 days.
  Same rows `player_profile` already publishes. Never fed from team-recorded decks.
- Shown **faded** beside a name only where this event has no pair of its own, only while the event isn't
  over, with a one-line note under the list. It is NOT this event's deck: it never enters `p.pair`, so
  ink-pair shares, matchups, "Most played" and downloads don't see it.
- **The inks are a column, not part of the name** (Zaven, 12/28): `who()` puts them in `.lv-ic`, which every row
  of a list keeps, empty or not, once any row has inks. On a phone's round tables the two are stacked.
- Ink icons are stylesheet backgrounds (`.lv-ink i`), not `<img>`: a live page is redrawn on every update and
  new images blinked out each time (missing in 26 of 47 filmed frames, now none).
- Sign-up names link to `/compete?player=<uid>`; someone with no record gets a short page with their name
  (`NAMES` in rph.mjs, filled by the lists that were shown).
- **`/compete?name=<name>`**: for the Tournaments pages, whose results carry a name and no player id. One
  player by exactly that name goes to their page; several are listed; none says so. Measured 12/28: 9,586
  of 10,907 results match exactly one player. `TourneyPlayer` in Index.html is the button.
  For 9,142 of those the archive has that player at an event the same weekend; most of the rest are
  tournaments the Play Hub never had, so a same-named stranger is possible there.

## v616: before round 1 (2026-12-28)

`signedUp(EV.data)` (live/rph.mjs) is the sign-up list until a round exists, then null. While it is a
list, Overview is `beforeStart`: count and spots, start, entry, address, who is signed up (Season Elo
beside the players who have one), and what the store wrote. Pairings, Standings and Meta are hidden.
It turns into the normal event page by itself on the poll that first carries a round.

While a round is on, Overview leads with it: `roundKpis` (round clock, round, results in) and
`roundCard` (that round's tables and scores, 12 of them at a big event, 8 on a phone; the same
`tableRows` as Pairings). The clock leaves the page head on that tab only. A paused clock shows what
was left when it stopped.

## v611: report art, Elo for circuit regulars, Last Chance Qualifiers (2026-12-27)

- **Report top** (`heroArt`; replaces v604's "two pictures only when both subjects stand near the middle"): two decks = two pictures, always. `focus()` finds the part of each worth showing (what looks unlike the picture's edges and has detail in it), so nobody ends up cut by the seam. Zaven: the pictures "looked weird" because of the crop, and a single one left the left side blank. The first card's colours, out of focus, now fill the whole top behind the words. The printed cost is cropped out. Two decks known by one card show two different cards. `subject()` stays for the page's round portrait only.
- **Career Elo on every circuit player's report**: someone led by Set Championships gets it too, with three rated events and 1500 or more. Full width there, because "Set by set" has the column.
- **Last Chance Qualifiers** (`podCut` in circuit.mjs): each is eight knockout pods of up to 64, so eight players go 6-0 and the Play Hub numbers them 1 to 8. **Never print an LCQ place; the record says how far they went.** `podFinish` words it everywhere (event report, event window, tables), `POD_ROUNDS` names the rounds. "Pod winner", "Pod runner-up", "Pod Top 4", "Pod Top 8" are awards with a badge; an earlier exit shows only in the counts and the latest events. A pod won ranks by a CCQ win and under a DLC's Top 8 (Zaven: "like a dlc lite / ccq almost"). Still in no circuit record, top-cut count or Elo: eLorcana rates none of them.
- **Event report with no known deck**: the promo of that season's set, as the player report does, not an empty top.
- Someone with an LCQ and no circuit event keeps the `new` rules: where they played, not how it went.

## v604: the card redrawn, pictures on screen first, opponents (2026-12-26)

From Zaven's notes on v603. Migration **231** (`player_opponents`) goes in BEFORE the deploy.

- **A picture button shows the picture** (`showPicture`, `.lv-pic`): drawn, opened over the page with its own history entry, then "Copy image" (or "Copy or share" on a phone) hands it over inside that click.
- **Player card**: one picture, never two. The latest deck's best-known card, in its Enchanted, Iconic or Epic art when one of its top three has it (`SITE.find().full`, `cardArt`). "Latest deck" is written by the deck. Dark ground, gold and parchment lettering, no white. **One line of numbers for the circuit and one for Set Championships, each with its own record; last chance qualifiers, drafts and anything else are in neither** (`band` in `cardWords`). Five finishes at most. QR bottom right, logo in the footer, never on the art. The corner number says what it counts ("Set Champ wins").
- **No medals or numbered circles** beside a finish that already says "Top 16": the word carries the colour, on the pictures and the page.
- **Report banner**: two pictures only when both subjects stand near the middle of their art (`subject()`: where the edges are); otherwise the latest deck's alone. The footer has the player's own address beside "Create your own". Event report rounds name each opponent's archetype under the name when their list is public (fetched for those few opponents).
- **Best finish**: a top cut at a circuit event beats any store win (`bigFinish`), also for someone known for Set Championships, and every one at a DLC or bigger gets a line on the card before a set's store wins do; with one line left, the Set Championships share it (`feats`, 2026-12-27).
- **Player page**: one portrait, decklists as a small box under the ink pairs, and **Opponents**: everyone they have met in the events on record, most often first, each opening to every meeting; the same box finds anyone else to compare with. `/live-api/opponents/<uid>` (profiles switch).
- **Opening an event from a player's page**: an event nobody opened lately takes the Play Hub ~8 s, so `earlyPlayer` shows the window at once from the archive (finish, record, Elo, rounds) and `showPlayer` replaces it. The roster also loads faster (details and pages side by side).
- **Audit 2026-12-27** (35 players and 26 events drawn on the live site; 33 cards' records, wins and Top 8s matched against `rph_results`, the other two have side events only): the pictures use the 19 KB logo, not the 870 KB one; canvases are freed as soon as they are used (a report kept ~57 MB); the full season board (150 KB) is asked for only when the player has a circuit event this season; a player with only side events gets those listed by month; a losing ink-pair or set record stays off (the "Latest" list keeps every result); a straight knockout (the Last Chance Qualifiers) has an event report too; a second click while a picture draws no longer closes it.
- **Email addresses as names (v605)**: seven players registered with one. `noEmail` (live/rph.mjs) runs on every `/live-api` answer in `reply()`, so rosters straight from the Play Hub are covered; profiles and link previews use another of their names; the loader (`hide_emails`) publishes none.
- **Event overview** has its own search over the standings (`#ovQ`); the bar on top is the site-wide one.

## v603: event report, player report, player card; the player page (2026-12-26)

- **Zaven's asks**: a picture of a player's event to post (no ink-pair record, no points graph), Career Elo before / after and per round, "#X of Y" for the ink pair, a prettier stat bar; a player page led by their decks and awards, and two exports. "Points by round" is gone everywhere.
- **Needs supabase/230 applied before the deploy** (`event_elo`: everyone's Career Elo around one event). Without it `/live-api/elo/<id>` answers 502 and the Elo cell and column stay away; nothing else changes.
- **Elo per round is computed, not fetched** (`E.eloByRound`): eLorcana's own rule is K 36, scale 1135.77, draw = half, byes and intentional draws nothing (1,341 of its matches: no misses). Everyone's rating before the event is replayed through the rounds. One opponent without a rating = that round is what the published total leaves over; two or more = a dash for those; a player whose rounds don't add up to the total (1.5 points) gets the total only.
- **`E.deckPlace`**: place among the same ink pair, only when 80% of the field's pairs are known; the named deck's own rank only when 80% of that pair's lists are.
- **Pictures** (`live/report.mjs`, drawing only; `eventPicture` / `playerPicture` in app.mjs put the words together). Canvas by hand, 1.5x, fixed packs.ink colours. The QR uses whole pixels per module, or a copy shrunk by a chat app stops scanning. The link in it is always packs.ink. `sharePicture` must run inside the click (clipboard). Hero art is the deck's best-known card (`faces` / `faceScore` in engine.mjs, shared with the link previews: rare, expensive characters, many copies); no list = the pair's usual deck; no pair = the promo of the last set they played.
- **Awards** (`live/awards.mjs`): the circuit and Set Championships are separate. `circuitAwards` = one per event; `setAwards` = one tile per set, newest first, best finish leading with its count ("Champion ×3", then "Runner-up ×2 · Top 4").
- **No prize cards** (Zaven, 12/26: prizes differ by event, records tie, some of Asia paid half as many; the finish is the point). The only exception is **Golden cards** (`goldenCards`, `goldenTop` in awards.mjs): the golden Mickey (2025-26) and golden Hades (2026-27), nothing else, not even the Worlds extras. Top 8 at a North American or European DLC main event, at the NA and European Championships and at Worlds; Top 4 in Asia, Australia and Brazil; none at a Season 3 Main Event 2. **The Asia and Brazil championships never said, so they show nothing.** A new DLC country outside NA/EU goes in `TOP4`.
- **Player card and report follow the accomplishments** (Zaven's round 3, 12/26). `feats(awards, sets, 7)` in awards.mjs weighs circuit finishes against Set Championship finishes and returns who leads (`circuit` | `sets` | `new`) and which lines fit; the other side always keeps a line. The lead is internal: **never print a label for the kind of player** (no "Circuit Player"). Card: no prize cards, no source line, no strip; fewer lines = taller art. Facts: titles, Top 8s, Day 2s or top cuts (whichever they have more of), Set Champ wins, win rate. Report: led by Set Championships = set by set and the latest Set Championships instead of Elo and circuit events. `new` = where they played, never a place or a losing record. A number that isn't flattering is left off.
- **Making Day 2 is an award.** `C.madeDay2`: more matches on record than Day 1 had rounds (`DAY1`, by event id; add each new DLC with a second Swiss phase). Checked against the pairings of all 15 events, 2,512 players: no misses. Worlds' three Swiss phases aren't days.
- **Day 1 / Day 2 / Top cut records** (`daysOf` in app.mjs) on the event report and in the event window, for events with exactly two Swiss phases. A lost cut round reads as the finish ("Top 8"), never "Lost in the quarterfinals".
- **Challenge badges** (`eventWall`, `badgeText`): every DLC, championship and Worlds they played, and CCQs with an award. The event is **inside** the badge like the organisers' own (city, state or country, year); under it the result in bold (the award, else the place), then "of N" and the month. No pill (Zaven: "too AI"), and every event says its place. `Logos/compete/challenge-badge.webp` is the official colour badge the organiser posted for DLC Milwaukee and Richmond with the city and year cleared out; the words are drawn live (`badgeSvg` on the page, `circuit` in report.mjs, same 603 x 722 units), so a new event needs no new file. A new US state goes in `US` in awards.mjs.
- **Decklists on the player page** (`listsCard`, `listsOf`, `listsByEvent`): lists our Tournaments data holds (day, size within 2%, finish and handle must all agree) and the Play Hub's own, each opening in the list window. **A known ink pair does not mean the list is public** (London and Tampa's Main Event 2 took theirs down), so `hubHas` asks the event before offering one.
- **Everything a picture says is on the player page too** (`pageHeadline`, the counts beside each Awards heading, `seasonsTable`), in the same order: what they are known for first. No picture names its source (Zaven); the pages still credit eLorcana and the Play Hub.
- **The event report's decklist is the real deck image**: `SITE.deckShot(deck)` runs `DeckPosterModal`'s headless copy path inside `.deck-shot`, whose CSS (live.css) hides the title row and footer. Nothing inside the DECK-POSTER-LAYOUT markers changed, so the Discord bot's drawing still matches.
- **Short addresses**: `/<player id>`, `/<player id>-<event id>`, `/player` (find a player, copy their card or report; "Create your own" on every report). Three readers, change them together: `SHORT` in app.mjs, `COMPETE_SHORT` in Index.html, `competeUrl` in worker/previews.mjs. `href({player})` gives the short form, so every link, Copy link and the address bar use it; `/compete?player=` still opens.
- **Small words**: Zaven, 12/26: explanations in Nunito under a Cinzel number "look tacked on". A label is 10px capitals, a note beside or under a title or number is Cinzel (`.lv-hs`, `.lv-sum .n`, `cap` / `note` in report.mjs). This replaces v596's "a `.lv-sub` inside a heading stays Nunito". Prefer no note at all.
- Off the player page: "Events a month", and "Best finishes" for anyone with an award (it said the same thing).

## v598: decklists by placement, side by side, use my location (2026-12-25)

- **Zaven's asks**: an event's lists in finish order ("best Blue Steel, see them in order"; it "was hard to navigate, search, filter"), and lists compared the way Ayyad does in a sheet (common and uncommon cards across every list of a deck).
- **Decklists tab** (`?e=…&t=lists`, `listsTab`): every public list, best finish first, with one search box (player, deck or card; "blue steel" and "BY" work), a deck select (`dk`, its counts follow the other filters) and a finish select. **Finish, not record**: over two days "X-3 or better" kept a 5-3 who missed Day 2 and dropped 18th place at 11-3-1. It covers lists the Play Hub publishes and lists Packs.Ink holds (`pkRow`), so most CCQs have it. A link straight to it waits for our own lists (`listsPending`). Hidden when there are none.
- **Side by side** (`sideBySide`, maths in `live/compare.mjs`): `&cmp=<uids>` inside an event, `?v=compare&cmp=<deck ids>` across events. Grouped as in every list / most / some / one; highlighted = a different number of copies than most of these lists. "Copy for a spreadsheet" pastes as the same table. Up to 40 lists; the button takes the top 16 unless lists are ticked. Also on a deck's page (Best lists) and on Tournaments ("Compare top 16", the filters on the page apply).
- **Seeds**: no "seed 52" where the row already says 52nd. It stays where the two differ, or where no place is shown.
- **Use my location** (`scLocate`, `ScHereButton` in Index.html): event finder, calendar map, Elo's upcoming list, and "Nearest to me" on CCQs coming up. Asked only on a click, rounded to ~1 km, named after the nearest town in `lorcana_events` ("Chicago, IL"). That name goes in the place box and in shared links; the coordinates stay in `packsink:scHere`. `scLookupPlaces` reads "Town, ST" so the link works for whoever opens it. Needs `geolocation=(self)` in `_headers` (it was `()`, which blocks the prompt outright). Off in the native app, which declares no location permission.
- **From the audits** (three read-only sessions, 12/25), each reproduced first: "Records" counts only players who finished what they could be asked to (Tampa ME1 1 / 5 / 27 / 226 / 553, was 9 with no losses); closing a card steps back over its history entries (`popState`), so Back doesn't bring it up again; a redraw keeps keyboard focus (`focusMark`), and Tab stays in an open window; a failed load asks again after 20 s; an event's search text stays with that event; sideways strips keep the chosen chip in view and fade where there is more; "Usual finish" is the median in both places; the live overview no longer says Made Day 2 and Undefeated twice, or shows leaders before round 1 is in.
- **Lists whose names match nobody** (`loosePk`, `looseLists`): when we hold an event's lists under names its roster doesn't have (Desert Valley, Barcelona), the Decklists tab shows them as published, by place, tickable to compare, and never tied to a player. Mostly unmatched = all of them together; a few unmatched = a second card under the matched ones. Not used once the Play Hub has posted lists itself.
- **Share figures need most of the field**: under half the played field with a known deck, the event overview drops "Most played" and the ink-pair table (one known deck read "100%").
- `/compete?v=decks` prints the averages window's real start (`SITE.averagesFrom`), not the archetype rules' date; `paperName` says our tournament names the way Compete does.

## v597: standings by Season Elo (2026-12-22)

- **Zaven's call**: the best-five score rewarded playing more; he wanted "who's doing the most well this season", "more akin to elo". Everyone starts a season at 1500; each circuit match is replayed in order (date, event id, round), K = 32, a draw is half a win, intentional draws / double losses / byes are skipped. No bonus for winning an event or for Worlds.
- **Tested on Seasons 2 and 3** (later matches called by the higher-ranked player): best five 58.5%, Season Elo 58.7%, eLorcana 58.6%. Not more accurate, a different thing rewarded: the rank correlation with events played falls from 0.39 to 0.19.
- **One rule, two copies**: `C.seasonElo` (circuit.mjs, local dev) and `rph_season_elo` (**supabase/225, must be applied before the deploy**). `live/tools/check_219_pglite.mjs` compares them for every player of both seasons. Stored in `rph_season_ratings`; `load_rph_profiles.py --commit` calls `refresh_season_elo()` last. **A load done any other way must call it too**, or the standings keep the old ratings. (Working it out per request took 1.5 s and up to 15 s on a busy database; anon's limit is 3 s.)
- `season_standings` and `season_board` replace `circuit_standings` and `circuit_board`, which stay for a rollback. Same shapes: `score` holds the Season Elo. The edge cache key carries `by=elo`, so an old copy is never shown as an Elo.
- Two ratings are on screen, so both are named: **Season Elo** (ours) and **Career Elo** (eLorcana's).

## v596: /compete, one set of fonts (2026-12-22, live)

- **Address**: `/compete`. Every `/live` link still works: `PATH_TO_VIEW["/live"]` opens the same page and the view sync rewrites the address, query kept. The files (`/live/app.mjs`), the API (`/live-api/`), the view key (`live`) and the bot's `/live` command keep their names. `?t=` is a tab on BOTH addresses (`getTradeShareToken` asks which view the path is; checking only the new path sent old event links to Trade Compare). No redirect in the Worker: a cached 301 would outlive a rollback.
- **Type**: Cinzel for the title of a page, box or tile (`h1`-`h3`, `.lv-stop b`, `.lv-dk-b b`, `.lv-champ .n`); Nunito Sans for everything else. Column heads are the site's own `th`; number labels follow `.stat-card-lbl` (10px capitals); buttons 12px. A `.lv-sub` inside a heading stays Nunito.
- **Naming a CCQ**: `C.ccqTitle(e)` for a played one ("Barcelona CCQ" + town), `C.aheadOf(row)` for a calendar row. Zaven, 12/22: a row that shows only a town doesn't say what the event is. Another league's qualifier keeps its own words and is not called a CCQ; `C.otherLeague` keeps it off "CCQs coming up" and Home's Coming Up (v597), and it stays on `/calendar`.
- **A CCQ's breakdown** has the winner, key numbers and Best Ofs a DLC has. Names come from the event's own roster by final place (`rosterOf`), so the meta feed still carries no players.
- **Link previews** for bots: `competePreview` (worker/previews.mjs) names the page, event, player, finish or ink pair. **Every preview that has a card shows it**: a deck's best-known card, the winner's for a tournament or an event, a player's latest list (or that finish's), a news story's first picture (`newsPreview`, `/news?na=`). Anything not in within 1.1 s is left out and the title still goes. Home, the section pages, and players or events with no list keep `og-image.png` (logo only: Zaven dropped the tagline 12/26 as "looks AI"; don't write slogans into previews). A composed picture (several cards, text) would need an image library in the Worker.

## v595: Zaven's second round (2026-12-22, live)

Where this disagrees with a section below, this wins.

- **Nav**: Compete is one chip as tall as both rows, left of them (`.nav-tab--tall`). Calendar moved to row 1 and Scan to row 2 so both rows are one length; the nav is no taller. At 375px there is 0px to spare in English.
- **A list opens over the page** (`?l=<eventId>-<uid>` or `?l=<deck id>`, `showList`): Back, Esc or a click outside returns to the same scroll spot; arrows step through the list it came from. A row is a stretched link (`cover()`, `.lv-cv`) with the player's name as its own link on top (`playerLink`, `nameBtn`). **Every name of a player should be clickable**; use those two.
- **Standings for everyone**: `/live-api/board?season=N` = `season_board` (**225 must be applied**), one short array per player. Only the standings page and a page that needs someone outside the 300 ask for it (`boardOf`, `placeIn`); without it they keep the 300. Top 8s and Wins are gone from the table (Zaven: bad metrics), so players on one score share a place (`C.ranked`, used by both). `check_219_pglite.mjs` compares every player of both seasons.
- **"This is me" is in the settings menu** (`CompetePlayer` in Index.html, calling `setMe` in app.mjs), not on player pages. Cleared is saved to the account as uid 0, because the account drops a null key.
- **Which set**: `CORE_SETS` in `live/meta.mjs` names the set the feed is about. `build_meta.mjs` moves to the newest set once it has a qualifying event. Per set, still by hand: the deck names (`ARCHETYPES`) and the duels.ink pull. `test_live_circuit.mjs` fails when the site has a dated set that `CORE_SETS` lacks.
- **Breakdowns**: `?v=meta&ev=tampa-26` (a whole DLC, both main events) or `&ev=<event id>`: winner, Best Ofs with lists, then the same tables for that event alone. The DLC's CCQ is another format and stays out. Every section names what it counts, and Matchups says whether the event pick changes it (events yes, duels.ink no).
- **Matchup grid** (`grid`): inks centred over a small name, Overall first; the event page uses the same one.
- **Deck page** leads with Best lists (by finish, by the player's standing, or newest) and marks a Best Of. Deep runs come from events of 250+ players.
- **Home**: three tiles in Cinzel capitals; decks stay in Decklists.

## v613: the Meta tab redone, Decks folded in (2026-12-28)

Zaven: "not clean, looks ugly, not all the info we have"; he picked the mockup. Where this disagrees with a section below, this wins.

- **No Decks tab.** Meta starts with "Decks to beat": tiles of the named decks (`archsOf`), and the one picked opens under them (`deckPanel`): matchups, going first and second, cards people swap, and a button to its page. `?v=decks` still works: the same page with every deck out.
- **On now** (`runningCard`): while an event of 32+ players shows ink pairs, it sits on top: share of the field beside share of the current top 8, 16 or 32 (`M.runningRows`). Smaller ones are links. The Live tab puts a Meta button on every row that shows pairs. The mark is `pairs` on `/live-api/now`: only an event's own page says it, so `loadLiveNow` asks for the 20 biggest.
- **One ink pair table** replaces the chart (still on Home), "Every deck" and "Decks on duels.ink": field and Top 8 share on one line, then win rates from both sources.
- **Matchups** has three sources. Decks on duels.ink leads; an event picked switches to its own pairs until someone chooses.
- **Event by event**: one bar per event, tap to count only it. A Main Event 2 "led the Swiss", never "won".
- **Feed additions** (`build_meta.mjs`, still `v: 1`): `decks[].fp/sp` = [games, won] going first and second, `dm["i|j"]` = [games, won by i] for places i < j in `decks`, `decks[].swaps` = [card, points over the deck's rate, share of lists]. Decks are joined by NAME across the 4 weeks, since duels.ink's ids change weekly; the builder stops if a matchup reads differently from its two sides. Deck matchups count games even in Bo3. Swaps exist for every rank only. With an older feed the page uses the ink pairs at events.
- **Highlight missing** (`missBtn`) is on every decklist in the section, signed in only. It shares the deck editor's switch (`packsink:deckview:highlight`) and never reaches a copied image.

## v592: "Compete" (2026-12-22, live)

Zaven's review of v591: the button was huge, the name wrong, too much text, and he couldn't find qualified players, decklists or Live. Where this disagrees with a section below, this wins.

- **Name and nav**: an ordinary nav chip, **Compete**, in row 1 after Decks. No big button, no phone bar, no subtext. The path was `/live` until v596. Row 1 has five chips, so they are narrower on phones (styles.css, `.tabs-row:first-child`).
- **Tabs**: Home / Live (`?v=now`, green dot while a big event is on) / Meta / Decks (`?v=decks`) / Events / Players. Players has two views: Standings (`?v=season`) and Qualified players (`?v=qualified`).
- **Decks**: one tile per archetype. A deck page has a tab per version (`&a=Songs`): the standard list as the site's deck image, card by card (Core 90%+, Flex, Also played), then its Top 8 lists. Counts come from `archetype_card_counts` (**220 must be applied**). A deck needs 20 lists.
- **Meta chart**: popularity against win rate. Marks that would overlap step apart; a dot keeps the true spot.
- **Qualified, Season 2** is who PLAYED each championship (the event's own roster), not an invite list. Season 3 is `/live-api/qualified` (**221 must be applied**).
- **Calendar links**: `calendarEventId(ev)` in `live/qualify.mjs` turns a calendar row into its Play Hub event (own `event_id`, else `STOPS` / `EVENTS` by date and place). The calendar's event window then shows "Results and standings" or "Event page". No match (Kobe, Osaka, Nanjing, Beijing) means no button. **A new DLC in `STOPS` or CCQ in `EVENTS` gets its link by itself.**
- **Timeline** on Events is the calendar's own `CalendarTimelineView` (`LiveTimeline` in Index.html, slot `#lvTimeline`), DLCs only until "Show CCQs" is ticked. An event opens its page here, or the calendar window when it has none.

## v591: the hub (2026-12-21, live since 12/22)

Four parts: **Home**, **Meta** (`?v=meta`), **Events** (`?v=events&s=N`: the tour, circuit events), **Players** (`?v=season&s=N`: standings), plus My page. An ink pair's own page is `?v=deck&k=amber-emerald`; every pair name in the section links to it (`deckLink`), and search finds it by ink, colour or deck name.

- **Feed**: `node live/tools/build_meta.mjs` (local files only) writes `Duels/meta/rph_db/live_meta.json`; `python scripts/load_live_meta.py --commit` publishes it to `live_meta` (migration 223); the Worker serves it at `/live-api/meta`. The dev server reads the JSON. `live/meta.mjs` turns it into rows.
- **Two sources, never one number.** `ev` = Core circuit events since `ARCHETYPES.since` with 80%+ of decks known, counted as `engine.metaTable` does (checked equal on both Main Event 2s). `ld` = duels.ink's last whole week (matchups: last 4), by queue and rank.
- **duels.ink deck ids get re-issued**: only ids in its own `profiles` count, and the builder stops if a pair's decks add up to more than the pair.
- **No feed, no harm**: 404 or an error hides every meta block and shows "What's winning now". `build_meta.mjs --no-ladder` drops duels.ink everywhere.
- **Before publishing the ladder half**: duels.ink's robots.txt disallows `/api/` and names AI crawlers. Zaven decides whether we have its OK to republish.
- A decklist opened from here is one history step (`deckJump` in Index.html), so Back returns here.

## v586: part of the site, not its own page (2026-12-21)

Zaven's review of v585: "lots of data but no good way to use it". What changed, and the rules to keep:

- **It is a view of the app.** `LiveView` in Index.html (the big **Competitive** button in the nav. Zaven, 12/21: "Live" is a bad name for the section, it is only the real-time feature. The path stays `/live`; NOT under Decks, which Zaven called an "awful idea", 12/21) imports `live/app.mjs` on first use and calls `mount(el, {sb, user})`; `unmount()` stops polling, the odds worker, listeners, toasts and any open card. `live.html` is gone. CSS is `live/live.css`, every class `lv-`, every colour a styles.css token. Text inside app.mjs is English only; the tab, title and error state are translated.
- **`live/circuit.mjs` is the one place that says what an event is.** Circuit = what eLorcana rates (Worlds, championships, DLCs, CCQs; not last chance qualifiers). Set Championships are their own category. Everything else is folded away. Also: season (DLC Season 2 or 3, never "last 12 months"), real place and title for tour stops (the Play Hub gives the ORGANISER's address), and the score. **Add each new DLC's event ids to `STOPS`** or it shows its Play Hub name and the organiser's city. No Season 1 data exists. ASSUMPTION: Worlds 2026 closes Season 2.
- **Season Elo, not Top 8 counts** (v597; until then a best-five finish score, SQL 219 and 224). Rule and reasons: "v597" below the title. `finishScore` = log2(players / place), doubled when everyone had to qualify, now only picks someone's best finish.
- **219 must be applied before the deploy**: `rph_find` (search box). Without them those parts show an error line.
- **Two parts (v587, Zaven; four since v591): Events and Players & Stats**, plus My page once "This is me" is set.
  - **Events** (`/live`): live tracking first and always there (the big events on now, 64+ players or a tour stop; else one line with what is next), the last major event with every main event's Top 8, recent CCQs, coming up. Store events sit behind a link (`?v=now`). No player tables here.
  - **Players & Stats** (`?v=season`): you, standings with what's winning beside them (above them on a phone), circuit events, the tour. Player pages belong to it.
- **"Last major" and "recent CCQs" are rules in circuit.mjs** (`lastMajor`, `recentCcqs`, `ccqName`, `awaited`, `needsLastSeason`), shared with the homepage's Majors & CCQs panel (`HomeEventsPanel`). A stop that has begun but has no published Top 8 leads as "On this weekend" / "Just played" from `STOPS`, so **add a DLC to `STOPS` before it starts**. The homepage asks `/live-api/now` only on days the calendar has a DLC or CCQ.
- **"This is me"** is a default display, not an edit right: `packsink:live:me` on the device, `live_me` in the account's own metadata when signed in.
- **First paint**: `/event` alone draws the header and final places; rounds fill in after. Finished events are kept a week at the edge and refreshed behind the answer.
- **Cards** live inside the page's element and `render()` drops one whenever the URL no longer asks for it. Before, the Profile link left a card that could not be closed.
- **Undefeated** needs every finished Swiss round played (0-0-1 and gone used to count). **Dropped** ignores the Play Hub's flag when the player sat down for the last Swiss round.
- **Season data expires** (`keep()` in app.mjs: 1 min for what's live, 30 for standings and profiles) and refreshes behind what is on screen. A round that fails to load shows a line and retries; it never passes as complete standings.
- **China and Japan stops aren't on the Play Hub.** A finished stop with nothing there links to its Tournaments page when we have one (Nanjing), else says "No results here" (Kobe).
- Phones: no `.lv-tw` table may scroll sideways except the matchup grid. Check with decklists loaded: junk lists with five or six inks once pushed Share and Win % off screen.
- **No winner without a final.** `C.isSwissOnly` (this season's DLC Main Event 2, plus qualifiers listed by id in `SWISS_ONLY`): `winnerOf` is null there, so no page or home row names a winner. `hasResults` decides whether an event counts as played. A CCQ whose cut never reached the Play Hub is NOT Swiss-only: check its phases before adding an id. **Wins** follow the same list (`C.isWin`): profiles count in the page, and `C.boardWins` corrects the season board in the Worker, because `circuit_standings` (SQL) still counts every 1st. So a new id goes in `SWISS_ONLY` only, never in SQL. Ink-pair Wins (`paper.mjs`, the bot's `/meta`) go by the Tournaments tab's name, `C.isSwissOnlyTab`.
- **Best Ofs** (`bestCard`) sit on every event overview: the top finisher on each ink pair by FINAL place (Zaven, 12/21; `E.bestOfPairs` too, and the bot's final post lists them; its mid-event alerts pass one round's standings). Meta's "Best" column uses the same order (`metaTable` ranks by `finalOrder`).
- **Archetypes or ink pairs** is one choice (`STATE.by`, remembered). It needs 95% of the published lists loaded and lists for half the field (`deckCover`); with fewer, the Cards tab says "21 of 383" and drops its win rates; one opened list used to turn everyone else into "other". Finished events load their lists quietly by themselves, also where nobody revealed ink pairs (Ghent). Amber/Emerald names are Zaven's: Songs = Circle of Life, Yelinor = Elinor, Aggro Songs.
- **Lists belong to Packs.Ink.** `LiveView` passes `site` to `mount`: `find` (names to catalog cards, by `parseDeckText`), `openCard` (CardDetailModal over the player card), `save` (My Decks, encrypted; a line that didn't match is named, never dropped quietly), `lists` (`pk:<deck id>`: lists our Tournaments page holds when the Play Hub hides them, e.g. Tampa ME2's 21).
- A finished event never says "Out": the round someone lost in is their finish (Top 4, Top 8).
- Tests: `scripts/test_live_awards.mjs` (v603), `scripts/test_live_circuit.mjs` plus the four older live ones; `scripts/test_live_compare.mjs` for the comparison (v598).

## Test it locally (no deploy, no database)

```
node live/tools/dev.mjs --port 8790 --replay live/test/fixtures/me2_1254365.json --speed 0.05
```
then open http://localhost:8790/live . The dev server serves the repo's files and `/live-api/*`:

- **Any real event, live from the Play Hub:** `http://localhost:8790/live?e=<eventId>`, or paste
  a Play Hub link / search a store name on the hub. Finished events work too
  (`?e=1323660` Tampa ME1, `?e=1325866` the Tampa CCQ, `?e=1325863` ME2).
- **Replay** (`--replay <fixture>`, repeatable): a finished event plays back under its real id
  as if live, one table reported per `--speed` seconds, records and lists hidden until they
  would have been public. Jump: `GET /live-api/_replay?event=<id>&g=<round>&frac=<0..1>&pause=1`.
  Committed fixtures: `live/test/fixtures/me2_1254365.json` (London ME2, 345 players, 11 Swiss,
  no cut) and `ccq_1325866.json` (Tampa CCQ, top 8). Build more with `live/tools/fixture.mjs`
  from a `Duels/meta/london_dlc/out_<id>` pull (`--anon` to strip names).
- **Profiles** come from the local `Duels/meta/rph_db/rph.sqlite` (`--no-profiles` to see the
  page as prod has it while profiles are switched off). The DB was last refreshed 12/16, so
  Tampa is not in profiles yet.
- **Things to try:** follow a player (☆ on their card), then step the replay: tiles, toasts,
  the "Alerts on" browser notification (fires while the tab is hidden). Open a player in a live
  round for the win / draw / loss what-if. Standings → Top 8/16/32/64 chips. Meta → Decks once
  lists are out (Decks tab loads them). Share a player link (`?follow=<uid>`) to another browser.

Tests: `node scripts/test_live_engine.mjs` (tiebreakers vs the Play Hub on two fixtures, routes,
image proxy shape, archetype rules equal to Index.html), `node scripts/test_live_worker.mjs
[--live]` (the Worker route with a stubbed edge cache), `node scripts/test_live_profiles.mjs`,
`node scripts/test_live_discord.mjs`, plus the existing `test_csp_headers.mjs`,
`test_sw_shell_pages.mjs`, `test_discord_bot.mjs`.

## How it fits together

| Piece | File | Notes |
|---|---|---|
| Play Hub → slim JSON, routes, TTLs | `live/rph.mjs` | Shared by the Worker, the dev server and the bot. Account names (`user.best_identifier`) are dropped here; only the event handle leaves. |
| Standings / odds / meta engine | `live/engine.mjs` | Pure. Tiebreakers checked exact against the Play Hub on 7 events (floor 0.33, byes, "no opponent" = played loss). Top 32 identical in order on all 7. |
| Page | `live/app.mjs` + `live/live.css`, mounted by `LiveView` in Index.html | No React inside. Every view is a query on `/live`, so it works as a Workers Assets pretty URL with no route. |
| Cut odds off the main thread | `live/odds_worker.mjs` | ~1 s per 400 runs for 1,500 players on a laptop; 250 runs above 800 players. |
| Edge-cached API | `worker/live_api.mjs` | `/live-api/*` in `worker/index.js`. One RPH fetch per canonical URL per TTL per colo: running round 15 s, event 30 s, finished round 1 h, decklist 7 d. Keys are rebuilt from what the route reads, so junk query strings can't bust the cache. Errors are not cached, and a round or roster with a failed page is an error (502), never a short "complete" answer. Hub lists (`now`, `upcoming`, `recent`, `search`) are served stale-while-revalidate: past their TTL the last copy answers and one background fetch replaces it. The stored copy carries `Cache-Control: public, max-age=<keep>` plus `X-Live-Fresh-Until`; browsers get `no-cache`. |
| "Live now" | `isRunning()` in `live/rph.mjs` | RPH's `inProgress` is not "running": stores leave events open for days (two thirds of the list on 12/20). Running = started in the last 4 days AND (started in the last 4 h, or round clock / update stamp in the last 4 h, or between phases, e.g. a DLC overnight before Day 2, within 2 days of the start). RPH carries no Day 2 date (`day_2_start_datetime` null, `number_of_days` 1 even for DLCs). |
| Card art | `/rph-img/<sha1>.webp` in `worker/index.js` | Proxies the Play Hub's `storage.googleapis.com/spicerack_media/cards/disney-lorcana/` bucket, EXACT shape only (a `../` path would reach any GCS bucket). Keeps the CSP unchanged. |
| Service worker | `sw.js` | `/live-api/` bypasses the SW (its same-origin branch is cache-first and would pin the first standings until a deploy); `/live` is in `NON_SHELL_PAGES`. |
| Discord | `discord/src/live*.js` | `/live event|follow|unfollow|following|feed|unfeed`, a `* * * * *` cron poller. Links are `packs.ink/live?e=<id>` (`/live/<id>` is not a route). Full notes in `docs/claude/discord-bot.md`. |
| Profiles | see below | OFF in prod until `LIVE_PROFILES = "1"`. |

## To ship (Zaven's calls in bold)

1. **Where /live is linked from.** Nothing in Index.html links to it yet (a nav entry needs
   ja/de/fr/it strings and a version bump past the live one). Suggest: a "Live" chip on the
   Tournaments page and the Home DLC tile.
2. `sw.js` changed → bump the cache version in lockstep with the shell (`/bump-cache`).
3. Deploy the site Worker (the normal push chain). Check `https://packs.ink/live-api/now` and
   `/live?e=1325866`.
4. **Discord:** apply migration 212, `cd discord && npx wrangler secret put DISCORD_BOT_TOKEN`
   (the Worker has never held it; posting needs it), deploy the bot (re-registers commands).
   Until then the cron runs and does nothing.
5. **Profiles (privacy call):** 213 changed on 12/21 (still never applied; run
   `node live/tools/check_213_pglite.mjs <folder with PGlite installed>` again right before):
   `setchamp` tier and floor, `rph_event_tier(text, int, bigint)`, `rph_matches`, `player_h2h`,
   rivals, `pair` and `elo_before/elo_after` on `rph_results`. Then, **in this order** (the
   loader treats rph_circuit.sqlite as optional, so a run without it quietly publishes no pairs,
   matches or Elo):
   1. refresh the RPH DB (`Duels/meta/rph_db`);
   2. `node live/tools/crawl_circuit.mjs` (resumes; new circuit events only);
   3. `python -I scripts/link_elorcana_elo.py`;
   4. `python -I scripts/load_rph_profiles.py` (dry run) and check the counts (12/21:
      with_pair ~13.5k, with_elo ~30k, matches ~129k);
   5. the same with `--commit`; then set `LIVE_PROFILES = "1"` in `wrangler.toml` `[vars]`.
   The loader only upserts: an event that later falls out of the rules stays published until it
   is deleted by hand. Read "Decisions" first: **applying 213
   and loading is what publishes the data**, not the flag (see there).
6. **Check prod-only paths with `npx wrangler@4 dev` before deploying** (the dev server papers
   over all of them): `/live` pretty URL with a `live/` folder beside `live.html` (gone since v586: `/live` is now an app route like `/decks`); `.mjs`
   served as JavaScript under `nosniff`; `_headers` applying on `/live`; `/live-api/*` reaching
   the Worker; `/rph-img/<sha1>.webp`. And whether the bot Worker can fetch
   `packs.ink/live-api` (same-zone Worker-to-Worker fetches can be refused; a service binding
   avoids it). And the edge cache itself, which Cloudflare's docs leave open: hit
   `/live-api/now` twice and check the second is a cache hit (no upstream fetch), and that the
   cached copy still carries `X-Live-Fresh-Until`. If that header is dropped, hub lists fall
   back to plain TTL expiry (served up to `keep` old, never refreshed early): safe, but stale.
   **Checked 12/20 under wrangler 4.153 (local):** every path above behaved (`/live` 200,
   `/live.html` 307 to `/live`, `.mjs` as text/javascript, CSP/nosniff/DENY on `/live`,
   `/rph-img` 200 and refusals 400/404, `/live-api` cache hits ~10 ms, a junk query still a hit).
   Stale-while-revalidate fired: past the `now` TTL the request came back in 19 ms (stale copy)
   and the Worker's spans showed one cache match, two puts (the one-minute bump, then the
   refreshed copy) and the upstream fetches; the next request was a plain hit. So the header
   survives `caches.default` locally. Still unchecked: the real edge, and the bot fetching
   `packs.ink/live-api` from its own Worker.
7. **Plan limits:** a 1,500-player event fetch is ~17 subrequests, a round ~8 to 16, the
   "recent" list up to 41 (free plan: 50). The bot's tick costs 6-14 ms CPU on a 345-player
   event; Workers Free allows ~10 ms, so a DLC-size event likely needs Workers Paid for the bot.

## 12/21 evening pass (branches and checks)

Work split three ways, all local, nothing pushed or applied:
- **`live/events`** (this branch): emoji out of /live (`scripts/test_no_emoji.mjs` now covers
  `live/*.mjs`; inline glyphs are the site's own paths via `glyph()` in app.mjs);
  a compact hero on every tab but Event; bye rows show no table; QF/SF/F in narrow columns;
  Tournaments page links to `/live` and `/live?v=season` (ja/de/fr/it); the Season hub (below);
  **Packs.Ink lists in /live** (`live/pklists.mjs`, `/live-api/pklists?date=`): the event is
  matched to a Packs.Ink tournament (inkDecks import / uploads) by day, distinctive name words
  (the store city is added to the RPH name) and size; players by handle with team tags stripped,
  ambiguous handles skipped. The player card then shows the pair and "list on Packs.Ink" when the
  Play Hub hid the list. Real weekend: Tampa ME1 1,372 of 1,388, ME2 21/21, Conflux 119/120, the
  CCQ (never imported) no match. Tests: `scripts/test_live_pklists.mjs`.
  A stored date up to two days after the start counts too (v593): DLC London ME1 started Friday
  and is stored under Sunday, so its 16 lists were never read. That far out the size must match
  within 2%. A changed or missing team prefix (`HLC_Naijul` / `IKO_Naijul`) matches when one row
  and one player share the bare handle and the finish agrees. Real names (Dortmund) stay unmatched.
  `live/tools/check_215_pglite.mjs` runs 213 + 215 on PGlite over all 112 circuit events and
  matches `season()` on four windows (it reports anon-readable tables until the RPC-only 213 from
  `live/data-pipeline` is merged).
- **`live/discord-teams`**: bulk follow, saved teams, team recap, best-of-pair alerts, mig 214
  (`docs/claude/discord-bot.md`).
- **`live/data-pipeline`**: 213 RPC-only, loader `--commit --prune`, `live/tools/refresh_profiles.ps1`,
  opt-in `--setchamps` crawl (`docs/claude/live-data-pipeline.md`). Merging it needs a CLAUDE.md
  link to that doc or `test_claude_docs.mjs` fails, and step 5 above gains `--prune`.
- A trial merge of all three passed every live/discord/guard test plus both PGlite checks.
- **Merged into `live/events` 12/21** (Zaven's OK): discord-teams through 271af1c (bulk-follow
  confirmation now posted in the channel) and data-pipeline 0d673db. All tests green; 213 PGlite
  check passes on the merge. Re-run `check_215_pglite.mjs` after the Set Championship crawl
  (started 12/21 13:13 in the data session) releases `rph_circuit.sqlite`.

**Service worker:** `/live/*.mjs` is a same-origin static file, so `sw.js` serves it cache-first
until `CACHE_VERSION` changes: every /live change ships with the usual cache bump. (Opening
Index.html on the dev server's port registers the SW there too and pins old /live files: unregister
it in devtools when testing.)

## Profiles published 12/21

213, 215 and 216 applied to production; `load_rph_profiles.py --commit` loaded 17,784 events, 320,768
results (56,902 players) and 664,774 matches (Set Championship matches included, Zaven's call).
`LIVE_PROFILES = "1"` in `wrangler.toml`. Lessons: the loader must not send one match key twice in a
batch (the Play Hub lists some pairings twice; conflicting copies are dropped), and `circuit_season`
has to stay under anon's 3 s `statement_timeout` (216 picks the top 200 first: ~0.2 s). Timed as anon
on prod: profile of the busiest player 0.18 s, head-to-head 0.02 s, search "ma" 1.2 s.

## Known and left alone (12/20 audit)

- **Event-id enumeration:** each distinct `/live-api/event/<id>` costs ~17 Play Hub fetches
  the first time per colo, unthrottled. Canonical keys stopped cache-busting, not walking ids.
  A per-IP rate limit (Cloudflare rule) is the fix if it is ever abused.
- **Search is case-sensitive in the cache key** (`Pastimes` and `pastimes` are two entries).
- **`/live follow` needs no channel permission:** any member can add up to 25 follows per event
  to a channel.
- **`?follow=<uid>&n=<name>` links can carry any name**; it is replaced by the real handle
  once that player's event loads (escaped, so spoofing only, not script).
- **Migration 213 has never been run** (no PGlite here; installing it needs Zaven's OK).
- **The production paths ran only under local `wrangler dev`** (step 6), not the real edge.

## Decisions taken while Zaven was away (ASSUMPTIONS, all reversible)

- Standalone page at `/live` (like /swiss), not a tab inside Index.html: no i18n or version
  lockstep needed to test, and it loads fast. Can be embedded or linked later.
- Follows are per device (localStorage), keyed by Play Hub user id, not by name.
- Profiles list competitive events only (tier rules in `live/profile_tier.json`). Since 12/21
  that includes Set Championships of 8+ players, which are store events, so a profile CAN show
  where someone plays (Zaven's call); weeklies and leagues stay out. The Play Hub shows a player's history only to logged-in users, so
  **turning profiles on publicly is Zaven's call**. ⚠ `LIVE_PROFILES` gates only the Worker
  route: migration 213 as written grants anon SELECT on `rph_events` / `rph_results`, so the
  moment 213 is applied AND the loader runs, every uid↔handle↔result row is readable straight
  from PostgREST with the publishable key, flag or no flag. The tighter option: no table grants
  to anon, and `player_profile` / `player_search` as SECURITY DEFINER RPCs as the only way in
  (one edit to 213 before applying it).
- The "Championship invites" card applies the usual DLC main-event rule (Top 32 + ties with a
  top cut of 8, Top 8 without) and says so; Bangkok-style events may differ.
- No analytics beacons, no name tracking ("most tracked"), no third-party pixels.

## Compared with the Tampa coverage site

(Ryan's feature inventory: what the page does, ours vs theirs.)

| Their feature | Ours |
|---|---|
| Main 1 / Main 2 / CCQ / Side tabs, Tampa only | Any event by link, id or name search; search (tour stops answer by their real names, "tampa main event"), the season's stops on the home page; chips for the weekend's other events |
| Round clock, reported x/y, Live/Paused | Same, plus a progress bar, round label with Day 1/Day 2 |
| Pairings with search, your tables first | Same, plus feature-match ★, records before the round, every round of the bracket |
| Standings from the Play Hub (lag) | Our own standings from each reported result with the Play Hub's tiebreakers (OMW/GW/OGW shown), ahead of the Play Hub's page; Day 2 and cut lines drawn; CSV download |
| Cut chance = coin-flip binomial on losses, no tiebreakers, draws ignored | Monte Carlo on points with real pairings, Swiss pairing by record, the event's draw rate, Day 2 elimination, drops, OMW recomputed every run; any cut size (8/16/32/64/128); projected cut line; Day 2 odds; per-player **what if I win / draw / lose** |
| Undefeated, records by losses | Same (one consistent loss rule everywhere: draws never count as losses except for the Day 2 line, where the Play Hub's rule counts them) |
| Meta by pair / archetype, win % with ≥20 games | Same plus 95% ranges, Day 2 and top-cut conversion per deck, ink share, best finish per pair; bracket matches never leak into Swiss stats (round type comes from the phase, not a label regex) |
| Matchup matrix (pairs/archetypes), faded under 12 | Same with a 6/12/25 sample switch and tap-for-record |
| Decklists per player, inkdecks archetype map by name | Every list from the Play Hub, classified by Packs.Ink's own archetype rules; card table: play rate, average copies, win % with vs without; top cut lists; cost curve + card grid in the player card |
| Top 8 page with seeds, bracket, champion | Same for any cut size; cut rounds named by players seated. Top cut tab: champion banner, title odds while the cut runs, decks left, the matchups on the table with this event's win rate, Top N cards with live status (In the Semis / Out · Quarters), "X is on N of the M decks" and who missed in 9th. Before the cut it says "if the Swiss ended now" |
| Track by name (collides), tiles for 3 pinned, toasts | Follow by Play Hub id (no collisions, survives renames), a tile for every followed player, toasts, **browser notifications**, share links, Discord follow/feed posts |
| Player card per event | Same plus OMW/GW/OGW, points-by-round vs cut pace, record vs pairs, and a link to a cross-event **profile** |
| Meta tab: Worlds / duels.ink / paper weekend / forecast / brief | Not rebuilt here: Packs.Ink already has the Tournaments and Analytics meta pages. A link from /live to them is the cheap win. |
| Tap a deck row (theirs does nothing) | Deck card (`k=`): players and share, match win %, Day 2 and top-cut conversion, best against / struggles against, decks on that pair, best finishes, who is still X-3 or better |
| Best finish per pair with Open / Locked / Top cut decides | Same states; once a cut starts the order is the final placing (cut wins first), not Swiss seed |
| Side-event list per weekend | "Side events · N" chip → the whole weekend by day, with live / final state and players by format |
| Beacons with player names, no consent | None |
| Known bugs there (dead deck card, Top 8 games in Swiss stats, three loss rules, name collisions, `players: 1`) | Not present; each has a guard in the code or a test |

## Going in (paper meta), 12/21

`/live-api/paper?f=core|infinity&before=YYYY-MM-DD` (`live/paper.mjs`, Worker + dev server) reads
`tournament_results_v` (anon-readable, the Tournaments page's data) for the 6 weeks before an
event and returns aggregates only: each ink pair's share of Top 8 finishes, trend (last 3 weeks
minus the 3 before, in points), wins, and Top 8 conversion (Top 8 share / field share) from the
events that list at least half their field (shown at 20+ players on the pair). Edge-cached 6 h,
stale-while-revalidate for a day. Meta → Field shows it as "Going in" beside this event's own
field share ("Here"), also before round 1. Most results there are top cuts only, which is why
share is "of Top 8s", not of fields. Archetypes are left out (the view's archetype column is
sparse manual overrides).

## Groups (Following tab), 12/21

A follow carries a group: Team, Friends or Watching (default; old follows read as Watching).
The Following tab filters by group, sets a group per player, bulk-adds every search match to a
group (search a team tag), shares a group as one link (`?follow=a,b,c&g=team`, up to 50 ids,
junk ignored), and shows a recap of the latest round with results (result, opponent, record,
rank after the round and the move). When a round completes, a toast (and a notification when
Alerts are on) gives each group's results: "Round 7 done · Team 3-1-1 · Friends 1-1".

## Player profiles

One page per RPH (Ravensburger Play) user id: every competitive event the player took part in.

- **Circuit vs Other (12/21)**: Circuit = Worlds, championships, DLC main events, CCQs (the
  events eLorcana tracks); Other = Set Championships (8+ players since 12/21) and other events of 64+.
  `live/profile_stats.mjs` derives everything from the event list the RPC already returns, so
  the RPC shape did not change: per section record, Top 8 rate, wins, average finish (share of
  the field at or above them), best, by-type table; form (last 12 circuit finishes), trophy
  case, months (gaps filled), travel; `?vs=<uid>` compares two players and who finished ahead
  at shared events (final places only: the archive has no round-by-round matches). The event
  player card shows a Career box (both sections, before this event) from the same profile.
- **Decks played (12/21)**: `node live/tools/crawl_circuit.mjs` crawls every circuit event's
  rounds (same loaders as /live) into `Duels/meta/rph_db/rph_circuit.sqlite` (person-level,
  local, never committed; resumable, skips events not started yet). A player's pair = the one
  their opponents saw most; where the event hid pairs, the two inks of their submitted deck
  (inks only). First run 12/21: 113 events in 8 min, pairs known at 32 of them (13.5k of 36.8k
  entries: 4.2k seen, 9.3k from decks); most CCQs neither show pairs nor collect lists. Profiles
  read it beside the archive (`RPH_CIRCUIT_DB` overrides); the loader sends `pair` in
  `rph_results` (213): both the pairs opponents saw and the deck-read ones from events that
  hid pairs (accurate, 200/200 against shown pairs at Tampa ME1; publishing them anyway was
  Zaven's call, 12/21). Only
  events marked complete are marked crawled. Re-run the crawl, then the loader, after each big
  weekend.
- **Only events that happened**: profiles take events started by today (upcoming registrations
  would say where someone will be) where someone has a game or a place (drops shells like
  Worlds' "Infinity Deck Submission" and never-run events). Dry run after both: 746 events,
  88,703 results, 25,186 players. The crawl
  also keeps every match locally (`matches`), unused so far: head-to-head and an own rating
  would come from it, **but publishing match rows is a bigger privacy step (Zaven's call)**.
- **Set Championships from 8 players (12/21, Zaven's call)**: a tier can carry its own `min`
  (setchamp 8; the rest keep 32). Profiles: 17,784 events, 320,768 results, 56,902 players.
- **Head-to-head + most-played opponents (12/21, Zaven's OK to publish match rows)**: 213 adds
  `rph_matches` (every finished circuit match from the crawl; 129,176), `player_h2h(a, b)` and
  `rivals` (met 2+ times, top 8) in `player_profile`. `/live-api/h2h/<a>/<b>` (profiles switch). Everyone met: `player_opponents` (231).
  Compare lists every meeting (round, result, both decks); the Circuit view lists most-played
  opponents. Set Championships have no match rows (not crawled), so H2H is circuit-only.
- **Top cuts the Play Hub never got (12/26)**: DLC Singapore 2025, DLC Hong Kong 2026 and the Stone
  Mountain CCQ finished with no bracket there, so its "final" places are the Swiss order and the
  site crowned the Swiss leader. `link_elorcana_elo.py` finds such events itself and writes the real places to
  `final_places.json` beside the archive (only when the whole cut matched by name and Swiss
  record); the loader applies them to `rph_results` and sets `final_from` / `final_cut` (229). The
  event page asks `/live-api/final/<id>` only when a finished cut has no matches, credits eLorcana,
  and without an answer says "Standings after the Swiss" and names no winner. Stockholm Open 3 is
  the other kind: the bracket is there but an empty last phase scrambled the places, so
  `settlePlaces` (engine) goes by the bracket. The GenCon 2026 CCQ is a third: its final was opened and closed in the
  same second with no result, so the Play Hub ranked the finalists itself and put TCGPenguin over
  Elrathion, who eLorcana has winning 9-1. Such a final takes eLorcana's places, else says so (`finalOpen`). Guards: `scripts/test_missing_cut.py`,
  `test_live_engine.mjs`, `test_live_worker.mjs`.
- **eLorcana Elo (12/21, Zaven's OK, credited)**: `python -I scripts/link_elorcana_elo.py`
  pulls every RPH-sourced eLorcana event (Elo before/after per player), maps it to its RPH
  event (elo_event_map.json, else the RPH event within 2 days sharing the most name+record
  rows: Tampa's three auto-mapped), links players by squashed handle + W-L-D, then a unique
  untagged-name match inside a record group, then an eLorcana id already linked elsewhere; an
  eLorcana id on two RPH accounts is dropped. 12/21: 98 of 103 events mapped, 29,974 of 32,881
  players linked; Tampa agrees with the 12/20 analysis join on 1,725 of 1,729 (the one
  difference is two accounts both named PidgeyPotPie, where the record and the Elo chain back
  this link). Writes `elo` into rph_circuit.sqlite; 213 adds `elo_before/elo_after` on
  `rph_results`. Profiles show latest, peak, a line over rated events, an Elo column and a
  compare row. Re-run after each big weekend (eLorcana imports within about a day), then the
  loader. `--cached` re-links without fetching.
- **213 runs on real Postgres (PGlite) and matches the local implementation (12/21)**:
  `live/tools/check_213_pglite.mjs` applies 213 twice (re-runnable, keeps data), loads a real
  slice (4 players + their most-played opponents: 409 events, 593 results, 1,628 matches),
  and diffs `player_profile` (player, summary, events, rivals) and `player_h2h` against
  live/profiles_local.mjs, runs `rph_event_tier` over ~38k real event names against the JS
  rule, and checks anon can read but not write. All equal. Not covered: `player_search`.
  PGlite is not a repo dependency: `npm install @electric-sql/pglite` in a scratch folder.
- **CCQ before DLC**: "Disney Lorcana Challenge Championship Qualifier" matched the DLC
  pattern; the ccq rule now runs first (JSON, Python, SQL).
- **Tier rule changes (12/21)**: a DLC is "Disney Lorcana (TCG) Challenge" or "DLC <city> ...
  Main Event / <year>". Before, any "DLC" in a name counted, so 80 of 104 "DLCs" were weekend
  side events (Ink Sprint, Promo Quest, Sealed, 2v2); they now fall to `major` at 64+. "TCG
  Challenge" (Manila, Bangkok) was missed before. "challenge qualifier" is a CCQ. `ids` in the
  JSON lists eLorcana CCQs whose names miss every pattern (opens), checked against
  `Duels/meta/rph_db/elorcana/elo_event_map.json`. New `setchamp` tier (32-player floor at first; 8 since 12/21, below).
  Events dated more than a year ahead are dropped (RPH has one in 2569). Dry run 12/21: 768
  events, 91,399 results, 25,053 players (19 DLC, 83 CCQ, 10 championship, 2 Worlds, 371 Set
  Championships, 283 major).

- **Data source**: `Duels/meta/rph_db/rph.sqlite` (local, person-level, never committed; `RPH_DB` overrides the path). `user_id` there is the live layer's `uid`. `account_name` (often a real name) is never read, loaded or returned; only the event display `handle`.
- **Privacy filter** (one definition, `live/profile_tier.json`): only competitive events are ever uploaded (Set Championships of 8+ included since 12/21, so a home store can show). Tier = first match in priority order worlds, championship, dlc, ccq; otherwise `major` at >= 64 players. Names matching `exclude` (weekly, practice, watch party, locals, road to, prepara, trial, side event, celebration, decklist) never get a name tier, but still count as `major` at >= 64 players. Named events also need >= 32 players (Set Championships: 8, their own `min`): store-run events borrow DLC/CCQ/Worlds words (about 1,500 such events of <32 players, from ~1,100 stores, would otherwise have been included). Players = RPH `starting`, falling back to the registration count. Test events (store 2, `is_test`, the two HQ test names) are dropped.
- **Three copies, kept equal by `scripts/test_live_profiles.mjs`**: the JSON (read at runtime by `live/profiles_local.mjs` and `scripts/load_rph_profiles.py`), and the patterns pasted into `rph_event_tier()` in `supabase/213_rph_profiles.sql`. Change the rule: edit the JSON, copy the patterns into the SQL function, rerun the test. Patterns avoid `\b`/lookarounds so JS, Python and Postgres read them identically. A tightened rule needs `truncate rph_results, rph_events` before reloading (the loader only upserts).
- **Tables** (mig 213): `rph_events(id, name, start_date, store_name, city, state, country, players, tier)`, `rph_results(event_id, uid, handle, w, l, d, place)`, public SELECT (anon + authenticated), writes service-role only.
- **RPCs**: `player_profile(p_uid)` returns the profile jsonb (null when the uid has no competitive results); `player_search(p_q, p_limit)` is a handle prefix search (>= 2 chars, <= 50 rows; matches any handle the player used). Shape: `{player:{uid,handle,handles[]}, summary:{events,w,l,d,win_pct,top8,top32,best,first_seen,last_seen,countries[]}, events[] newest first}`. `win_pct` = w / (w+l+d), 1 dp. `best` = smallest place/players (ties: bigger field, newer). Search rows: `{uid, handle, events, last_seen}`, events desc then last_seen desc.
- **Consumers**: `live/profiles_local.mjs` (local dev server, reads the sqlite) and `worker/live_profiles.mjs` (Worker, calls the RPCs through `sbRpc`). Both return identical shapes.
- **Refresh**: refresh the sqlite (`python Duels/meta/rph_db/rph_db.py list` then `fetch`), then `python scripts/load_rph_profiles.py` (dry run: counts and masked samples), then `--commit` (service key from `scripts/.env`). First time: apply `supabase/213_rph_profiles.sql` first. Not scheduled.
- **Test**: `node scripts/test_live_profiles.mjs` (real-data checks skip with a note when the sqlite is absent).

## Season hub (before v586: date windows. The page now uses `/live-api/standings?season=N`; `/season` stays for old tabs)

`/live?v=season` (`&s=12m|<year>|all`, default 12m): the "go back and analyse" view, next to the live one; a Live / Season switch sits at the top of the hub and of this page (no bottom nav).

- **Data**: circuit tiers only (worlds, championship, dlc, ccq), events by start date inside `from..to`. `season(from, to)` in `live/profiles_local.mjs` (local), `season(from, to, sbRpc)` in `worker/live_profiles.mjs` (calls `circuit_season(p_from, p_to)`, `supabase/215_rph_season.sql`, SECURITY DEFINER, needs 213; **215 is not applied**). Same shape and order: `{from, to, leaders[{uid, handle, events, w, l, d, win_pct, top8, wins, best{place, players, event_id}, elo}], events[{id, date, name, tier, players, winner|null}]}`. Leaders: 2+ circuit events in the window, top8 desc, wins desc, win_pct desc, uid; 200 max; `elo` = latest eLorcana `elo_after` in the window. Events newest first, 100 max.
- **API**: `/live-api/season?from=&to=` behind `LIVE_PROFILES` (501 off), dates validated by `seasonDates()` in `live/profile_stats.mjs` (from >= 2023-01-01, not past tomorrow, <= ~5 years, else 400 before any cache or RPC), canonical cache key, 1 h edge cache. `live/tools/dev.mjs` serves it locally (`--no-profiles` = 501). `seasonWindow()` turns `s` into dates (UTC today).
- **Page** (`renderSeason`, `lv-` styles): window chips; sortable, searchable leaderboard (first 50, then Show all; the table only ever holds the top 200); circuit events list; "Meta going in" = the same `/live-api/paper` data as the event Meta tab (core, before today) plus links to `/decks?s=tournaments` and `/analytics`. With profiles off, the leaderboard says so and the meta stays.
- **Tests**: `scripts/test_live_profiles.mjs` (windows, dates, 215 shape, real-data season checks) and `scripts/test_live_worker.mjs` (gate, 400s, cache key). 215 has not been run on Postgres (PGlite): extend `live/tools/check_213_pglite.mjs` to diff `circuit_season` against `season()` before applying.

## The player window (12/21, v589)

- Order: name and result, then the deck beside their rounds (one column under 1180px: deck, rounds, pairs faced, points, earlier events).
- **The decklist IS the site's deck image**: `DeckPosterModal` with `embed` (`compact` under 560px: 4 a row, no prices or donuts), portaled by LiveView into one element that `placePoster()` moves back after every refill. It sits outside the `DECK-POSTER-LAYOUT` markers, so the bot's copy is unaffected. Cards are found by their `alt`. "Full image" opens the viewOnly poster over the window; only that one asks for a short link.
- `SEQ` = the players in the list the window was opened from; previous/next and the arrow keys step through it with `replaceState`, so one Back still closes.
- A deck with no named archetype shows its ink pair, nothing else (no ", other"). "Most played" on the overview is always the ink pair.
- Lists kept as "Real Name (Handle)" (Indianapolis) match on either part; two entrants on one handle: the list goes to the one whose finish it names (`matchPlayers`). Known gap: Dortmund's 16 lists carry real names only, so 14 stay unmatched; never guess a person from a place.

## Qualified players (2026-12-21)

`/live?v=qualified` (`&rg=worlds|na|eu|asia|oce|jp|cn`): who earned a championship invite in the 2026-27 season, and where. Also gold "Qualified: <region>" pills on player profiles.

- **`live/qualify.mjs` is the list**: every event that hands out invites, its region and rule. It is hand-kept on purpose. Tier + date would let in side events (Sevilla's "PARALELO", 35 players; "Saturday Afternoon CCQ") and get regions wrong (the Play Hub's country is the organiser's: DLC London says BE).
- **⚠ After each CCQ / DLC, add its line there and move `UPDATED`.** Nothing does it automatically. No Play Hub results (Japan, China, Paisley, Mexico City, Ridgecrest, Taipei)? Give the tracker's winners as the 6th entry; they show by name only and are never matched to a profile. Once the Play Hub has results for an id, those win over the 6th entry.
- **Rules are unofficial.** No official page was found (12/21); they follow Lorcana Player's season tracker. ME1 = Top 32 + everyone level on points with 32nd (Tampa 52, London 38); ME2 = Top 8, no ties; CCQ = winner, but some invite both finalists (rule `final2`: Iconic Tour, Lorca-Breizh), so check the tracker's row for "also invited" and the Play Hub description when adding one; Bangkok = Top 16; Brisbane = Top 8; Osaka = 4 block winners; an ME1 / Asian DLC winner also goes to Worlds. Nanjing's and Kobe's cut goes deeper than the one name we have ("winner only").
- **Pass-downs are not tracked**, so the numbers are invites earned, not seats.
- **Data**: `circuit_invites(p_events)` (`supabase/221`) returns the finishers inside each cut; `buildQualified()` turns them into players. Local twin: `qualified()` in `live/profiles_local.mjs`. Route `/live-api/qualified`, behind `LIVE_PROFILES`, no parameters, 1 h at the edge. Until 221 is applied it answers 502 and the page says it couldn't load.

### 2027-01-01: last-seen inks, the pinned event, "On now" in search (v636)

- **Last-seen inks** (`fadedInks`) are gray with a clock on the corner; at 60% strength alone they read as this
  event's. The line that explains them (`fadedNote`) sits ABOVE the list, and says "No decks posted yet" only while
  `ANY_DECK` is false. The player window adds the event and date (`seenAt`, from `/live-api/player/<uid>`); it
  shows them only when that page's newest pair matches `/live-api/pairs`.
- **Pinned event**: localStorage `packsink:live:pin` = `{id, name, start}`, one per device. `PIN`/`renderPin` in
  live/app.mjs draw the bar on every Compete page but the event's own, with its own poll (event + current round, once a
  minute, only while visible). `eventOver` takes it off: finished, or a day old with no activity, because stores leave
  events open. `HomePinnedEvent` in Index.html reads the same key: the installed app opens on the home page.
- **The Compete tab opens the pinned event** (`tab` in `mount`, `home`); pressed again there it goes to the front page.
  Back, links and Compete's own Home tab never jump to it.
- **Search** lists matching running events first ("On now"), from the same `/now` answer the Live tab uses.
