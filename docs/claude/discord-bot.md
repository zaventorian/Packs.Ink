# Discord bot (`discord/`) — 2026-09-27

*Moved out of CLAUDE.md on 2026-09-30; CLAUDE.md keeps the pointer and the rules that bite.*

Zaven's ask: call a card in Discord and get its picture and price history, plus
trend reports, with **plain-English, typo-tolerant lookup as the main
requirement** — "people will say mowgli and not know the subtitle, but there is
one main one that is played, or spell mowgli slightly wrong". `/card`, `/price`,
`/set`, `/open`, `/new`, `/meta`, `/events` (which took in `/calendar` on 2026-11-18), `/help` and `/reports`
(v2 additions below; what changed on 2026-09-29 is in its own section).
Setup (the steps only Zaven can do) is `discord/README.md`.
Guarded by `node scripts/test_discord_bot.mjs` (~3,100 checks) and
`python scripts/test_discord_reports.py`.

- **LIVE since 2026-09-28** (PR #149, site v493) at
  `https://packs-ink-discord.packs-ink-app.workers.dev` (`/` is a health check,
  `/invite` a server install). Discord app **packs.ink**, application id
  `1553932826980782282`; install link
  `https://discord.com/oauth2/authorize?client_id=1553932826980782282`. User and
  Guild install are both on; Guild Install brings the bot with View Channels,
  Send Messages and Embed Links, which `/reports` needs to post.
- **A SEPARATE Worker, `packs-ink-discord`, on workers.dev.** Deploying it
  cannot touch packs.ink, and it adds no route to the site's zone.
  `.github/workflows/discord_bot.yml` deploys it **on a daily schedule (21:45
  UTC)** — the one scheduled deploy in the repo, and deliberately: the card
  index lives inside the Worker and has to follow the catalog. A Workers deploy
  costs nothing; the push policy is about the SITE. Until the `DISCORD_*`
  secrets exist the job builds, tests and stops, green.
- **Slash commands, not @mentions.** Reading ordinary messages needs a 24/7
  gateway connection — a server — which this deliberately is not. Discord
  interactions over HTTP are all a Worker can answer.
- **The card index is built by running the SITE's catalog code.**
  `discord/tools/sitecode.mjs` parses Index.html's app script with acorn, takes
  the transitive closure of the declarations a function needs, and runs it in a
  Node vm; `build_index.mjs` feeds `transformSupabaseData` live rows, so every
  catalog rule (Holofoil mislabel, connecting foils, C2 ghosts, regional
  exclusives, variant clones, `printingBadge`) applies with no copy of it.
  `card-index.json` is NOT committed; `check_index.mjs` refuses a build that
  came out small. Popularity (the resolver's prior) is recency-weighted tournament top-cut appearances
  (half-life 120 days) grouped by `cardFamilyKey`; collector words (a chase
  rarity, a grade) switch the tiebreak to graded sale volume.
- **⚠ `discord/src/site.generated.js` is Index.html code copied VERBATIM**
  (`computeSeriesDeltas`, `priceStanding`, `tcgUrl`, `amazonForSealed`, the
  calendar derivation, the postal-code walk, `gradedSlotBucket`, `rawSaleMatch`
  and their closure). The guard fails the moment a copied statement stops
  matching Index.html, so **changing any of those functions on the site turns
  the Discord guard red until you run `node discord/tools/extract_site.mjs`**.
  That is the point: the bot must never say a different "1W" or "Cheapest in 12
  months" than the site. The deploy workflow regenerates it from the commit it
  ships, too.
- **Every database read is DEFERRED.** Discord gives an interaction 3 seconds;
  the Worker answers "thinking…" (type 5, or 6 for a button) at once and PATCHes
  `@original` from `waitUntil`. Autocomplete and `/help` are local and answer
  directly. **`allowed_mentions: {parse: []}` on every payload** — a reply can
  echo what somebody typed, and that could be `@everyone`.
- **Keys are `c|<card_id>|<N|C|H|F>` and `s|<pid>`** — pipes, because card ids
  carry colons (`extras:647652`, `<base>::variant::text-error`). A button's
  custom_id is `r|<range>|<view>|<grade|->|<key>`, key LAST; the grade token is
  how a graded reply's buttons remember the slab. All fit Discord's 100 chars
  (the guard checks every card in the fixture).
- **Charts are drawn by the Worker** (`src/chart.js` rasteriser, glyphs baked
  from Nunito Sans by `tools/bake_font.py`, `src/png.js` with its own fixed-
  Huffman deflate, ~5 ms per 800×340 chart). The image URL carries `?d=<price
  date>`: Discord caches by URL, so a new day needs a new URL.
- **Card art is TCGplayer's JPEG** (`<pid>_in_1000x1000.jpg`) **or art baked for
  the Worker — never Lorcast's AVIF.** Discord shows no AVIF, and it REJECTS a
  whole reply whose image is a `data:` URI or a relative path, so the reply
  never arrives. Until 2026-09-28 every printing TCGplayer hasn't listed (all of
  Hyperia City before release, regional promos: 84 printings) came back with no
  picture. `tools/bake_art.mjs` (sharp) converts them to WebP at deploy time
  into `discord/public/art/` (gitignored), which wrangler's `[assets]` serves at
  `/art/<id>.webp?v=<hash>` WITHOUT running the Worker; `cardImage()` in
  embeds.js is the one accessor, and `check_index.mjs` refuses an index that
  points at a missing file or an image Discord can't show. The `?v=` hash busts
  Discord's image cache when Lorcast re-renders a card.
- **`/card` shows the SITE's card tile** (2026-09-28, Zaven: *"if someone calls a
  card, id like it to basically spit out this image from our site"*), drawn once a
  day at deploy time because the Worker has no canvas. `tools/bake_tiles.mjs`
  runs the site's own `drawCardTileCanvas` (via sitecode.mjs, like the catalog
  transform) on `@napi-rs/canvas`, for every priced finish (~5,800, ~275 MB of
  WebP at 450px), in the velvet palette read out of styles.css, with Low / Market
  and the 1D / 1W / 1M changes from the site's `computeSeriesDeltas` as of the
  index's price date. Files go to `public/tile/` (gitignored, served as static
  assets); the index marks each printing's drawn finishes in `tl`, and
  `src/tile.js` is the one naming rule both sides use.
  - **⚠ Not on a graded reply or a raw-eBay promo** (the tile carries TCGplayer's
    raw price, which those replies call secondary), not for a named variant with
    no SKU, and not in the chart view. Anything without a tile shows the plain
    picture it always did, so **nothing about tiles can fail a build**: the whole
    step is try/caught, and `check_index.mjs` only fails on a tile the index
    names that is missing from disk.
  - **The tile URL carries `?d=<price date>`** — Discord caches by URL, and the
    footer date changes daily, so every tile is re-uploaded each day (wrangler
    skips unchanged files, so a second deploy the same day uploads nothing).
  - **⚠ The tile is UPLOADED with the reply, not linked** (2026-09-29). Linked,
    Discord dropped it from the FIRST edit of a deferred `/card` reply — the
    stored message had no image at all, even after a reload — and showed it on
    every later edit of the same message (a button, a foil switch), which is
    how it read as "no picture until you mess with it". TCGplayer and Supabase
    pictures in the same first edit were fine, so it is our workers.dev assets
    in particular; the cause on Discord's side was not pinned down, and the
    upload sidesteps it. `withUploads` (interactions.js) reads any embed
    picture under `<origin>/tile/` or `/art/` through the **`ASSETS` binding**
    (wrangler.toml) and sends it as `files[n]` with `attachment://` in the embed.
    Every plain edit carries `attachments: []`, or switching to the chart would
    leave the tile hanging loose under the embed. A refused upload (any
    status) is re-sent once with the link, then the plain-text fallback as
    before; a file the asset store can't produce stays a link.
  - **⚠ Charts are uploaded too** (same day, Zaven: *"now when I click over to
    price graph, that wont load unless I click through all the options"*).
    `withUploads` draws them in-process with `chartResponse` — the very route
    Discord would have fetched, so the picture is identical — and a chart whose
    database read fails keeps its link. A live tail showed Discord downloads a
    linked chart THREE times (~2 s after the edit, three different IPs, GET
    with a Discordbot UA, never HEAD), each a fresh Supabase read and redraw
    at 27–35 ms of CPU, not the ~5 ms the render alone costs. TCGplayer
    thumbnails and the instant `/set` / `/open` replies stay links.
  - History is fetched per product for 45 days, then a year for the few whose
    1M reference (or latest price) sits further back (`needsLonger`), so the
    numbers match the site's card page. The art is cached between runs in
    `.tile-art-cache/` (actions/cache, keyed by month so a re-rendered card is
    picked up within a month); a cold cache costs ~8 minutes.
  - `tools/tile_rules.mjs` holds the pure rules (which finishes, how much
    history) so the offline guard can test them without the native canvas.
  - **The bot also deploys when an ETL run finishes** (`workflow_run`), so new
    cards and the day's prices reach it the same evening rather than after the
    late-running 21:45 schedule.
- **Every TCGplayer link is the affiliate link** (`buyUrl()`: `tcgUrl` for a
  listed printing, `tcgSetSearchUrl` — a TCGplayer search for the name — for one
  that isn't). Card titles, the Buy/Find button and /meta's card list all go
  through it, and every message carrying one ends its footer with
  "Links may earn packs.ink a commission". The guard fails a reply with a
  non-affiliate TCGplayer link or without that line.
- **On a promo TCGplayer cannot price, eBay leads** — the site's raw-sales
  rule (see "Raw eBay sales"): Last sold + Avg of last N come first, TCGplayer
  Low / Mkt second, and the chart draws each eBay sale as a DOT over the Market
  line with Low left off (`/chart/p/...?r=<card>&rb=<bucket>`), or the sales
  alone (`/chart/r/...`) for a card with no TCGplayer product. The split bucket
  goes through `gradedSlotBucket` / `rawSaleMatch`, copied from the site, so a
  Challenge card's Top Prize and Prize Wall sales never share a chart.
- **`/reports`** stores (server, channel, cadence) in
  `discord_report_subscriptions` (**migration 173, APPLIED 2026-09-28**) through the service
  key; `scripts/discord_reports.py` posts the report through the bot token,
  daily in the evening and weekly on Monday mornings. The movers data, the standing maths and the
  freshness rules come from `discord_digest.py`; the LAYOUT is the report's
  own (see "The channel report's layout" below). It drops a mover whose
  "today" is not today (`drop_stale`). A 403/404 is written to `last_error`, which
  `/reports status` shows.
  - **⚠ It runs when an ETL run FINISHES** (`workflow_run` on "ETL", which
    cron-job.org dispatches on time), with the 21:20 / 23:20 UTC schedule kept
    only as a fallback. GitHub has started this repo's evening schedules 2-3
    hours late — the 21:15 digest ran at 23:35-23:56 UTC every day that week —
    so on the schedule alone the report landed near midnight, and the old
    "newest prices must be dated today" rule skipped the whole day whenever a
    run crossed it. Found 2026-09-28, the first day a report was due, when none
    had arrived by 22:45 UTC.
  - **A day's report may post until noon UTC the next day** (`LATE_GRACE_HOURS`),
    never later, and `last_posted_on` holds the PRICE date a channel got — so the
    many runs a day are safe: nothing posts twice, and no day-old report is sent
    the next evening. The embed title carries its date, so a post after midnight
    is still clearly that day's.
  - **The weekly posts Monday MORNING, 9 AM - 3 PM Chicago** (`weekly_open`, Zaven
    2026-10-05: "I don't want it to overlap w/the daily one"), on Sunday's prices, so
    it covers Monday-Sunday. Monday crons at 14:05 / 15:05 UTC hit 9:05 in CDT and in
    CST; 17:05 is a retry. The window shuts before Monday's prices land, and the
    evening runs only open the daily, so the two never post together. A Monday with
    no run inside the window posts no weekly: Actions -> Discord reports ->
    `force_weekly` (and `dry_run` off) sends it now to every weekly channel, even
    ones that already had it.
    **⚠ Those Monday crons have never fired inside the window** (checked 2026-11-18:
    no scheduled run on 11/2, 11/9 or 11/16 in 14:00-21:00 UTC). Each weekly went out
    from an ETL-triggered run that happened to land ~16:20-16:47 UTC. Delivery needs
    a cron-job.org dispatch of `discord_reports.yml` (`dry_run=false`) on Mondays
    ~15:10 and ~17:10 UTC, like the ETL's. A miss is no longer silent: see the
    missed-weekly alarm below.
- **Secrets live in GitHub**: `DISCORD_APPLICATION_ID`, `DISCORD_PUBLIC_KEY`,
  `DISCORD_BOT_TOKEN` (all set 2026-09-28). The deploy syncs the first two into
  the Worker, plus, for `/reports`, the repo's own `SUPABASE_SERVICE_KEY`, reused
  so nobody copies a service key by hand (Zaven, 2026-09-28; a
  `DISCORD_BOT_SUPABASE_KEY` secret overrides it). **The bot token is NOT in the
  Worker** — it stays in GitHub, used only to register commands and by
  `discord_reports.yml` — and is never logged or pasted anywhere else.
- **`node discord/tools/simulate.mjs` runs the real Worker in `wrangler dev`**
  with a throwaway Ed25519 key pair, signs requests the way Discord does, and
  captures the follow-ups into `discord/.wrangler/sim/`. That is how every reply
  shape was checked before any Discord app existed.

### v2 (2026-09-28): /trade, /set, /open, /meta, boards you browse

- **The free plan's 10 ms of CPU is the binding constraint, and v1 was over it
  on two paths**: a cold first lookup (~11 ms) and Price check (since retired)
  on a long chat message (~15–17 ms) — over the limit the reply simply never
  arrives. The
  resolver now precomputes the popularity priors and each character's versions,
  skips an edit distance when the two tokens' LETTER SETS differ by more than
  2 per allowed edit (exact: one edit changes the set by at most two symbols —
  property-tested in the guard), and `findInText` skips a message window whose
  best possible coverage is under the 0.9 a clean match needs. The isolate is
  warmed at startup. Lookup ~0.98 → ~0.12 ms, long message ~15 → ~4 ms, cold
  lookup ~11 → ~4 ms. **Proven answer-identical**: 22,612 answers over the
  live index (every card name, typos, rarity/foil/grade phrasings, autocomplete
  prefixes, 810 chat messages, 40 decklists) diffed before and after, 0
  changes. Re-run that kind of harness before touching the resolver's speed.
- **A reply Discord refuses (400) is re-sent as plain text** (`plainFallback`);
  a button's failed update goes to the clicker as a private follow-up.
- **⚠ Every component in a message needs a DIFFERENT custom_id** — Discord
  refuses the message otherwise. The boards highlight the current state on
  several controls at once, so each control carries a letter:
  `e|<k|r>|…` (events near a place), `cl|<k|p|r>|<kind>|<region>[|<page>]` (the calendar),
  and a second card menu is `o|card|1` beside the first's `o|card`.
  `checkMessage` in the guard asserts uniqueness on every reply.
- **Box EV and play shares are computed in the daily index build** with the
  site's own code: `processData` + `calcEV` (the EV tool's defaults — nothing
  excluded, Low and NM Market), and `playDecks` (the recency-weighted count of top-cut decks, so a card's `pl`
  reads as "in 38% of decks"). An unreleased set shows no box EV — its prices
  are pre-sale.
- **`/open` is the site's `simPack` with `getPull`** (copied by
  `extract_site.mjs`), over pools built from the index; named variants are not
  a pack slot. Averaged over 200 simulated boxes it reproduces the site's pull
  rates (e.g. 6.12 Legendaries / 2.52 Epics / 0.32 Enchanteds per Attack of the
  Vine! box against 6 / 2.5 / 0.333). A pack's pictures are up to four embeds
  sharing one `url`, which Discord draws as one image grid.
- **`/new` is the site's reveal reel** (`revealRotation`: `added_at` within 96
  hours, capped at `REVEAL_MAX_CARDS` 36, Extras and reprints left out), **run
  when someone asks, not at build time** (2026-09-28). Reveals land all day
  (prestaged art through the afternoon, Lorcast's load in the evening) and the
  index is built once, so a reel frozen in the index ran up to a day behind the
  site's. The build stores the reel's INPUTS in `index.reveals` — every card
  inside the window, uncapped, `{id, t, n, s, no, f?}`, where `f` is when the
  card's NAME was first seen (a card leaves the site's reel once its name is
  older than the window) — plus `index.catalogAt`. The Worker runs the site's
  `revealRotation` over those plus any card inserted since `catalogAt - 2h`
  (`freshRevealRows`: one read of `cards` with `sets(name)`, put through the
  transform's rules — display names, promo rarity, suppressed rows, pid
  overrides, companion and Extras-only products), so /new is DEFERRED.
  **⚠ The reprint check is a second read, and if it fails nothing just added is
  shown** (fail closed); if the first read fails the reply comes from the index.
  `revealInputs` (set.js) is the one derivation; the build warns if its entries
  stop reproducing the site's reel, and the guard proves they give the site's
  reel at the build moment and at every later moment. A just-added card is
  listed but kept out of the menus until the next build. Headings are DAYS back
  from the moment of asking ("Added in the last 24 hours", "Added 1–2 days
  ago"): reveals trickle in one or two at a time, so a heading per load was a
  heading per card. Newest first, a picture grid of up to four, and two menus
  past 25 cards. **⚠ A name links to TCGplayer only when that
  printing has its own listing** (`f[1] && !f[6]`): a card of a set still being
  revealed has none, and a ~250-character search link per line fit 13 of 36.
  **⚠ `newRank` reads `RANK` at CALL time** — `RANK` is declared further down
  set.js, and a module-level copy of it is a TDZ error at import.
- **`/events` asks the RPC once PER KIND.** It returns the soonest series first,
  capped, so in a busy metro "everything" was sixty weekly nights and the Set
  Championship three weeks out never made the list. Prereleases sort nearest
  first (they share a weekend); weekly play is one line per store.
- **`/set`'s chase list is its own embed's description, not a field**: every
  name is a ~220-character affiliate link and a field's 1,024 clipped the list
  mid-link.
- **Commands are registered BEFORE the deploy** (`register_commands.mjs --ids
  src/command-ids.json`) so their ids are bundled and /help shows them as
  clickable `</name:id>` mentions; the interactions endpoint is set AFTER
  (`--endpoint-only`). A failed registration still deploys the day's index,
  then a last step turns the run red. `build_index.mjs` leaves `{}` for local runs.
- **No `-#` subtext inside embeds** — it isn't reliably drawn there; secondary
  lines are italics. Plain message content (the fallback) keeps it.
- **The channel report has its own layout** (see the next section); the
  digest's embed (`build_embed`, shared with the site's never-configured
  webhook) is untouched.

### 2026-09-29: four commands retired, /meta by ink pair, send now, card text

Zaven: *"lets kill trade, deck, price check, movers"*. `/trade`, `/deck`,
`/movers` and the **Price check** message menu are gone, with `trade.js`,
`deck.js`, the movers board, the deck modal and `tcgplayer_names` in the index.
Registration is a bulk PUT, so the next deploy removes them from Discord; a
client still showing one gets "Unknown command." (guarded). The resolver's
`findInText` stays: it is tested, and cheap.

- **`/meta` leads with the ink pairs of every top-8 deck** (Zaven: *"what decks
  are meta"*). One read of `tournament_results_v` (`place_rank <= 8`) since the
  newest booster set already ON SHELVES (`metaSet`: `main` and `date <= today`,
  so an announced set's empty window is never used), Core only, grouped by ink
  pair in ink order. `deck_name` is empty on most tournament decks, so the pair
  is the only exact archetype. Under three events since the set it widens to
  the last 45 days and says so. Each line: the marks, a ten-cell bar **scaled
  to the leading pair** (an absolute bar gave every pair two or three cells, and
  two pairs both at "25%" came out a cell apart on rounding), the share, decks,
  top 4s and wins. Measured on the day: 224 decks from 31 Core events since
  Attack of the Vine!, Amber/Emerald 25% and 11 wins.
- **"Latest big events" is chosen, not just the newest three** (*"decide recent
  tournaments better"*): the three with the most players in the last three
  weeks that recorded at least four decks, shown newest first; under three, it
  reaches back 45 days. A winner-only record (a single row) is a stub and
  skipped. Infinity events can appear and say so. The breakdown, the most
  played cards and the events come to ~4,300 of the 6,000 characters.
- **`/reports send`** (server managers) posts the latest daily or weekly report
  in the channel, now. `discord_reports.py` keeps each one when it may post it, with
  `--post`, **whether or not any channel subscribes** (`store_latest`) — the daily
  each evening, the weekly ONLY in its Monday window, so `/reports send weekly` is
  exactly the last Monday report (until 2026-10-05 it was seven days rebuilt every
  evening). Kept in
  `discord_report_latest` (**migration 175, APPLIED 2026-09-30**), built once a day per
  cadence. Its pictures go to the public `discord-reports` bucket under
  `<cadence>/<price date>/`, because Discord caches an image by URL; yesterday's
  are deleted once today's are kept. If a picture fails to store, the kept
  report is the plain one rather than a broken image. The Worker reads the row
  and `withUploads` uploads those pictures with the reply (`REPORT_PICTURE`),
  like every other picture. **A refusal (not a manager, not switched on) is
  answered privately and at once**, before any read; only the report itself,
  or "no report yet", is public. Storing can never cost a subscriber their
  post: it is wrapped, and it runs before the subscriber loop.
- **`/card` shows the card's rules text and stats** (*"the text of the card
  under the name above the image"*). The index carries `x` (the NEWEST booster
  printing's wording), `st` (strength / willpower / lore / move) and `ik`
  (inkable). `rulesText`: one quoted line per ability, the printed ALL-CAPS
  ability name bold (three capitals at least, so "A character…" stays plain), a
  keyword the card has bold with its number and the ink it's paid in ("Shift 6
  ink"), reminder text italic, `{I}` / `{E}` / `{L}`… as words (Discord has no
  glyph for them), markdown escaped. Checked over all 3,195 catalog texts: no
  odd output, the longest 428 characters. An uninkable card says so.
- **Card pickers show the card's stats** (Zaven: *"a small sub line under each
  option saying the stats … amethyst 6c inkable 5/6 2lore and any keywords"*).
  `src/stats.js` builds them once for every surface: ink, cost, inkable, S/W
  (a Location's move + willpower, an action's type), lore, keywords with their
  numbers read off the card's own line ("Shift 6", "Resist +1").
  - **⚠ Discord's `/card` suggestions have NO sub-line** — one line of ≤100
    characters is all an autocomplete choice can show — so the stats go ON
    that line: `Demona - Scourge of the Wyvern Clan — 🟪 6c · inkable · 5/6 ·
    2 lore | Legendary · Non-foil · $39.14`. Too long, the set name goes
    first, then "inkable", the last keywords, "uninkable", the word
    "Location", then "willpower" → "wp", and last the stats trim behind a
    "…" (`fitParts`'s `trim` group) so **the finish and price are never cut**.
    Measured over all 6,252 printings: none over 100, none lose the price, 20
    trim with "…". The guard checks every fixture printing.
  - **Select menus DO have a sub-line** (`description`), so every card menu
    carries the stats in words there, before what it already said (rank,
    rarity, price): "Did you mean", `/meta`'s card list, `/set`'s chase list,
    `/new`, `/open`. In the versions menu only ANOTHER version gets them — the
    card's own printings share the stats already shown above.
- **Every event links to its page on packs.ink** (`eventPageUrl` →
  `/calendar?ce=<id>`), which links on to the organiser: `/events` uses
  `ev:<rph event id>` (the calendar fetches one the reader doesn't follow),
  `/calendar` the entry's own id (a curated uuid, `set:…`, `product:…`).
  Before, an RPH row linked straight to RPH and a curated one to its
  registration page or nowhere.

### 2026-09-30: what a reply LEADS with

A read of every reply from the user's seat (Zaven: *"think about how a user would use
it, what they would want"*). The replies were correct and answered the wrong question
first. Guarded by section 13 of `test_discord_bot.mjs`.

- **`/price` leaves the rules text and stats to `/card`.** The two commands were one
  reply with a different picture: eight lines of rules text sat above every chart and
  pushed the chart, the changes and the graded tiers below the fold. `/price` keeps the
  set line, the ink / cost / type line, the play line and the numbers.
- **The other finish is on the reply** ("Foil **$7.93**" under the non-foil's price, and
  the reverse), from the index's prices like the versions menu. "And the foil?" is the
  follow-up every price reply got, and it cost a menu pick.
- **A played base-rarity card prices its playset** (`playset $8.84`, 4 × NM Market) on the
  price line — competitive players buy four. Never on a chase card.
- **A grade asked for is the HEADLINE.** `/price elsa psa 10` led with the raw price and its
  1D/1W changes and put the PSA 10 sale fourth, in a grid of six tiers, with no date.
  Now: "**$3,000** last PSA 10 sale (Sep 12) · avg of last 5 $3,095", the count of sales,
  then "Raw: $951 NM Market · $855 Low" plain; the raw change line and standing are off
  (they judge the raw price, the same rule the eBay-led promos follow); that tier is not
  repeated as a field. Every tier field now carries its last-sale date, and counts read
  "1,056 sales".
- **A booster box says whether to open it**: "Box EV **$58.91** at NM Market — the cards
  inside are worth about **50%** of the box" (the daily build's `set.ev`, `/set`'s
  number), plus **Open a box** (`packId`, moved into embeds.js — set.js re-exports it) and
  **Set at a glance** (`setId` → `st|<si>`, an instant new message via `setReplyAt`). A
  pack reply offers Open a pack. Neither opener on a set not yet out, no EV on it either
  (pre-sale prices), and nothing of this on a trove or gift set.
- A no-match with nothing to suggest points at `/help`; help and the command
  descriptions now tell `/card` and `/price` apart.
- `simulate.mjs` no longer tries to fetch an `attachment://` chart at the end of a run.

### 2026-10-04: Low leads, /card trusts its tile, play share is per set

Zaven: *"lets use low, like we do on the site"*, and on /card: the price lines are
*"in the photo already"*. Guarded in `test_discord_bot.mjs`.

- **Low is the headline price everywhere in the bot**: `/price` (`**$1.49** Low · $2.29
  NM Market`), the change line (Low's deltas, Market's only when there is no Low), the
  other finish, the playset (4 × Low), the versions menu, `/meta`'s card list, `/set`
  (chase list, box, box EV, sealed lines), `/open` (pull values and the pack/box cost)
  and sealed replies. The chart draws Low as the gold line and Market as the second;
  on an eBay-led promo Low is still left off and Market takes the gold.
  - **The standing chip still judges `market_price`** — that is the site's own
    `priceStanding` rule, and a phantom Low must never read "Cheapest in 12 months".
    Beside a Low change line it is tagged "(Market)" (`standingLine`, 2026-11-18):
    Ursula - Deceiver read "1Y ▼80%" over an untagged "Near its 12-month high". A
    chip pointing the other way from the Low line's longest change (1Y, else 1M,
    else 1W) is left off: the tag alone still read as a contradiction.
  - **The channel reports switched too (same day)**: `discord_reports.py` ranks and
    quotes Low (`REPORT_PRICE_COL` / `REPORT_PCT_PREFIX` / `REPORT_DAILY_COL`), the
    stale check compares today's `low_price`, and the weekly picture strips draw the
    Low trend. **⚠ A section's price floor now holds at BOTH ends of the window**
    (`qualifies`), the home banners' rule: on Low, a $0.50 -> $6.00 card read "+1100%"
    and led the base section in the first preview. The shared digest
    (`discord_digest.PRICE_COL`) stays on Market.
  - **⚠ A promo we track eBay sales for never moves by TCGplayer in a report**
    (2026-10-05, Zaven: *"for those cards, we should use the ebay sales data and ignore
    the tcgp for changes in price"*). Any card in `raw_sales_rollup` leaves the
    TCGplayer candidates (`fetch_ebay`); it comes back only when NEW eBay sales of it
    reached us since the last report, moved by the average of its last 5 eBay sales now
    against the same average before them (`ebay_moves`, the site's "Avg of last 5"), and
    the line says "eBay avg of last 5 sales · N new sales".
    **⚠ "New" is by `scraped_at`, not `sold_date`** (2026-10-06): Terapeak lists a sale a
    day or more late, so "sold on the price date" left the daily with almost no eBay
    moves. The window (`ebay_window`) opens at the previous report of the same cadence
    (`discord_report_latest.built_at`; a same-day rebuild reuses that report's window;
    nothing kept → the last day / week; never more than 2 days past that), and a sale
    sold more than `EBAY_FRESH_DAYS` (14) before the price date is never new, so a
    backfill can't read as this week's market. A split card's unlabelled
    ("Unknown") sales never stand for either printing, a baseline needs 3 sales, and
    no standing note is judged for these rows. What prompted it: Golden Mickey's single
    $200,000 TCGplayer listing led the Promos section at "+1233%".
  - **⚠ A report's standing note must hold on BOTH Low and Market**
    (`agreed_standing`, 2026-10-05). Judged on Market alone beside a quoted Low, the
    first weekly printed "Cruella ... -48.2% ... near 12-mo high" (Low $299.99 ->
    $155.33 while Market sat flat at $200.16), and a reader asked how that could be.
    Requiring Low to agree makes the note true of the price beside it; requiring
    Market keeps one phantom Low listing out of "cheapest in 12 months" and Worth a
    look. A note against the move says so: "still near 12-mo high" on a faller.
- **`/card` with a drawn tile prints no prices** — no Low/Market line, no 1D/1W/1M, no
  other finish. The tile carries them. Without a tile (no TCGplayer listing, a graded
  ask, an eBay-led promo) the text lines are still there.
- **The 🏆 play line counts the CURRENT set only**: "In 14% of Attack of the Vine!
  top-cut decks · #39 most played". The index build stores `ps` per card (Core top-cut
  decks from events on or after the newest released booster set's LGS date, unweighted)
  and `index.playSet {n, since, decks}`. Under `PLAY_SET_MIN_DECKS` (8) decks there is
  no line at all, so the first week of a set says nothing rather than quoting the old
  meta. `/meta`'s card list ("Most played in <set>") reads the same counts.
  - **`pl` (recency-weighted, every format) stays the resolver's popularity prior** —
    it decides which Mowgli "mowgli" means, and it must not go empty on release day.

### 2026-10-04 (later): /card is the picture, and the picture is WIDE

Zaven: *"people mostly want to see the card nothing else for /card"*, and *"make the
card art tile much bigger"*.

- **The card view drops the ink / cost / type line, the stats line and the rules
  text** — all printed on the card. It keeps the set line and the 🏆 play line.
  `/price` keeps the ink line. `rulesText` stays (tested) but no reply uses it now.
- **⚠ Discord fits an embed image inside a ~400 x 300 box**, so the site's portrait
  tile (about 1:2) rendered ~150 px wide. `bake_tiles.mjs` `compactTile()` draws a
  portrait card for Discord as the art at ~248 of the 300 px (was ~190), with a
  two-row price table UNDER it: LOW / MKT, price, 1D / 1W / 1M — the site's own
  `fmt`, `fmtPct`, `posterPctColor` and `drawImageCover`. Name, rarity and date are
  left out of the picture: the embed already says them. A first cut put the prices
  BESIDE the art (4:3, art ~283 px); Zaven wanted them back under it. The canvas
  may be wider than the art (the box is height-bound below 4:3, so width is free).
  A Location's tile (already landscape art) keeps the site's `drawCardTileCanvas`.
  - Nothing tests the drawing in CI (no canvas there) — render one tile and LOOK,
    including a four-figure price and a `+15x` change.
  - **Same night, round three** (*"card bigger, price %s smaller, lined up under
    card"*): the canvas is now exactly the card's width plus a 5 px rim, the art
    ~261 of the 300 px, and the table spans the card's width exactly — columns
    MEASURED (price column = the wider price, three change cells share the rest,
    values right-aligned so the last one ends on the card's right edge), the type
    stepping down together only when a four-figure price would not fit.
- **⚠ `/card` replies in Components V2, not an embed (2026-10-05)** — `src/layout.js`.
  An embed caps its picture at ~400 x 300, so the card topped out ~200 px wide with
  grey space beside it however the tile was drawn. A side-by-side test in a real
  channel (embed / the picture as a loose attachment / V2) picked V2: the embed is
  converted to a container (title + text block, fields as a text block, the picture
  as a media gallery, the footer as `-#` text, the buttons and menus as rows inside
  it), sent with `flags: 32768`. `patchOriginal` applies it AFTER `withUploads`, so the
  gallery item points at the uploaded `attachment://` file.
  - **Which replies:** the `/card` command, "Look at a card" menus with the card view,
    and /help's Try it for /card. `/price` stays an embed (a chart is wide; an embed
    fits it). A button keeps the layout of the message it is on (`layoutOfMessage`
    reads the V2 flag off `it.message`), because a V2 message can never become an
    embed again — so "Price chart" on a /card reply answers as V2.
  - A `content` note above the reply becomes its own text block (V2 has no content).
  - If Discord refuses the V2 edit, the existing retry sends the plain embed, which
    works on a first edit; on a button update of a V2 message it cannot (the flag
    sticks), and the old message stands.
- **PSA tiers on `/card` only for chase cards and promos** (`GRADED_ON_CARD`:
  Enchanted / Epic / Iconic / Promo). A base-rarity card's two PSA 9 sales were noise
  beside the picture. `/price`, and any reply where a grade was asked for, keep every
  tier; the footer's "Sales from eBay" follows what is shown.

### The channel report's layout (2026-09-28)

Zaven, on the first live report: *"foil prices aren't super important, base
cards and chase cards are relevant, foil can be its own section."* One list
ranked by percent was mostly $5 foils jumping 30% on one sale, and it called
Epics and promos "(foil)". Mocked up, then built. Guarded by
`python scripts/test_discord_reports.py`, which reads `TCG_AFFILIATE_BASE`,
`tcgUrl` and `SET_DISPLAY_NAMES` back out of Index.html.

- **Sections by kind of card** (`SECTIONS`): **Chase** (Enchanted / Epic /
  Iconic) and **Promos** rank by DOLLARS — a $2,839 Iconic up $145 is +5.4%
  and ranked 19th by percent; **Base cards** (non-foil) and **Foils**
  (base-rarity foils only) rank by percent. `bucket_of` never files a chase or
  promo card as a foil: it is one printing (the `printingBadge` rule).
- **Every section has a price floor AND a minimum dollar move** ($10/$2 for
  chase and promos, $5/$1 for base and foils): "raise the floor" (Zaven). A
  quiet day's base section can be one line, which is the honest answer.
- **The weekly adds the bigger trends**: the header's pulse (whole market,
  chase cards, sealed — week and month; hottest and coolest set; the rarity
  that moved most) from `market_index_daily`, a chart since the newest set came
  out, a picture strip of the top 4 chase and base movers, and **Worth a look**
  (fell this week AND at a multi-month low, pulled out of the other sections).
  **⚠ No pulse when the index is not current for the price date** — the ETL
  refreshes it with the prices, but optionally, and a stale index would report
  yesterday's market as today's. A set index narrower than 100 cards is a promo
  run, not a set, and stays out of hottest/coolest.
- **The pictures are drawn by `scripts/discord_report_art.py` (Pillow) and
  ATTACHED** (multipart, `attachment://<name>.png`). Fonts are committed under
  `scripts/fonts/` (SIL OFL), so CI never downloads them. Every drawing
  function returns None instead of raising, and a multipart post Discord
  refuses (400) is re-sent as text: a picture must never cost the post.
- **⚠ Every card link is ~160 characters** (the affiliate URL), and a message's
  embeds may hold 6,000 in total, so `fit_embeds` trims lines from the LAST
  sections (foils first) until it fits. The header is never trimmed and the
  disclosure footer moves to whatever embed ends up last.
- **Two short sections close the report** (2026-09-30): **New cards** (daily: names first added in the
  last day; weekly: the last seven; a new printing of an existing name is not a reveal) and, weekly
  only, **This week on the calendar** (confirmed `calendar_events` rows starting in the next seven
  days, plus the set and product dates parsed out of Index.html's `SET_RELEASE_DATES` /
  `PRODUCT_RELEASE_DATES`, which a curated row replaces). Both are `_keep`, so trimming for length
  takes price lines first, and every read is wrapped: a failure leaves the section out, never the
  report. Calendar links go to `packs.ink/calendar?ce=<id>`, the one non-affiliate link allowed.
- **Links go to TCGplayer through the affiliate link** (`tcg_url`, the site's
  `tcgUrl` exactly), never to packs.ink card pages (Zaven, 2026-09-28).
- `python scripts/discord_reports.py --preview <dir>` builds both reports from
  live data (read-only) and writes the JSON and pictures to `<dir>`.

### 2026-11-25: the daily reports only moves that held; drawn pictures

A reader said daily price moves weren't the most useful thing to see. A one-day Low
move is usually one listing (Low changes on ~9% of cards a day): the daily of
11/25 led with "+109%" on a $20 Cold Foil and a "-16.7%" that was $1.05.

- **The daily's rule** (`confirmed_moves`, pure, guarded): now = median Low of the
  last 3 price days, was = median of the 7 before; section floors at both ends,
  `DAILY_MIN_PCT` (chase 10, promo 15, base 15, foil 20), Market measured the same
  way moving the same direction by ≥ `MARKET_AGREE_PCT` (5), and **once per move**:
  a card that qualified the same way on any of the previous 7 price days stays out
  (no table: it reruns the rule on the history it already read). A median of 3
  means a new price counts once it has held **two days in a row**. Calibrated
  through the production code on Oct 23 – Nov 25 2026: median 2 cards a day,
  mean 2.4, max 6, no empty day (Low alone, no Market check: ~9 a day; the old
  daily showed ~14 lines).
- **Quiet days post nothing.** `build_report` returns None for a daily with no
  confirmed move and no new cards; nothing is recorded, `/reports send daily` keeps
  the last one. `/reports daily`'s reply, its command description, /help and the
  README say so (the 9/28 "it didn't send" lesson).
- Each daily line reads `−19.9% Card · $49.91 → $40.00`: the two medians the
  percent is made of, never today's Low beside a median percent.
- eBay-tracked promos keep their own rule (new sales since the last report) and
  face the same floors and minimum percent.
- **The weekly's foils** need `mkt_pct_7d` to agree (same sign, ≥5%); the other
  weekly sections are unchanged.
- **Pictures** (house style of promo/graphics_src: #160c22, gold kicker, Cinzel,
  `Logos/packs-ink-logo-sm.png`): the daily leads with `daily.png`
  (`daily_board`: per card the art, the % pill, was → now, and its Low over 21
  price days with the "was" and "now" windows shaded); the weekly's `market.png`
  is now `week_poster` (whole market / chase / sealed for the week and month,
  every booster set's week as a bar, then the market chart). Daily sections carry
  no thumbnails beside the board. The fonts carry no ▲ ▼ →, so those are drawn.

### 2026-12-06: /decks draws the site's deck poster

Zaven: share a deck as the packs.ink deck image, including a deck made five
minutes ago, so the bot DRAWS the poster from live data when asked (no
browser, no pre-baked images). "New drawing is fine, since we can make it match
the site (write some rule somewhere that if we ever change one we change both)."

- **⚠ ONE POSTER, TWO DRAWINGS.** `DeckPosterModal` (Index.html) and
  `discord/src/deckimage.js` draw the same poster. Two tripwires keep them
  together:
  - the maths is shared top-level code (`posterDeckCards`, `posterDeckCosts`,
    `posterInkSlices`, `posterDeckStats`, `posterLegendShape`,
    `posterTitleSize`, `posterMetaLine`, `deckDisplayTitle`, `displayUrl`,
    `groupLandscapeRuns`…) copied verbatim by `extract_site.mjs`, so the copy
    guard fails when it drifts;
  - the LAYOUT (sizes, colours, spacing) between the two pairs of
    `DECK-POSTER-LAYOUT` markers is fingerprinted: the guard fails until
    `deckimage.js` is redrawn and `POSTER_LAYOUT_FINGERPRINT` refreshed.
    Comment-only lines don't count. **Before refreshing, compare a side-by-side
    of the site's export and the bot's drawing.**
- **It matches the EXPORT, not the live preview.** html2canvas draws SVG
  `<text>` without web fonts, so the donut numbers come out in the browser's
  fallback sans: the bot bakes Arimo (Arial's metric clone) for them. The
  site's export (Windows Chrome) shows the centre numbers a touch heavier and
  wider than Arimo Bold, likely a heavier fallback face for weight 800; it
  differs by platform, so the bot does not chase it. The swatches' 1px box-shadow ring does not survive html2canvas either,
  so neither draws one.
- A portrait card's `<img>` is INLINE, so each portrait row is 1.4W plus the
  14px body font's descent (~5px): the bot adds it, or a 4-row deck comes out
  ~40px short.
- The QR is `createDataURL(4, 4)`: 4px modules in a 4 PIXEL (one-module)
  margin, not a 4-module quiet zone. The link is the site's short link
  (`deck_short_code` RPC → `packs.ink/?d=<code>`), the same code the site gets.
- Card pictures: `tools/bake_thumbs.mjs` bakes one 255x357 256-colour PNG per
  printing (a Location turned a quarter clockwise, as the site's CSS turns it)
  into `public/thumb/` from the tile baker's art cache. The baked PNGs are
  cached there too (`thumb-<hash>.png`): quantising all ~3,600 takes ~14 min,
  a warm deploy only copies. The Worker inflates them with
  `DecompressionStream`; a missing one draws an empty box.
- Fonts: `tools/bake_poster_font.py` (Cinzel, Nunito Sans, Arimo; 4-bit alpha
  at 2x) → `src/posterfont.generated.js`.
- **Who draws: a Supabase Edge Function, not the Worker** (decided 2026-12-07:
  Zaven would rather not pay for Workers Paid). A poster is 0.3-0.7 s of CPU
  (measured in the function: a Worlds deck ~0.3 s, a 60-card Coconut deck
  ~0.7 s, ~1 s a request with the reads); the Worker's free plan allows 10 ms,
  the function 2 s a request. `supabase/functions/deck-poster/index.ts` is a
  thin wrapper (shared-secret check, input check) around `src/posterjob.js`
  (`drawAndPost`: re-read, draw, post the follow-up). Its `lib/` is a copy of
  the modules `index.ts` imports and everything they import, plus the day's
  card index, written by `tools/build_poster_fn.mjs` (never committed; qrcode
  gains an `export default`, the index becomes a JS module). The bot workflow
  deploys it after the Worker on every run, so both carry the same poster and
  catalog; card pictures come from the Worker's `/thumb/` static files.
  - The 2 s is per function WORKER, which can serve several requests: 3 tall
    posters in one request were cut off (546 WORKER_RESOURCE_LIMIT), and 2 of 8
    sent at once. So the Worker (`postDecks`) asks for ONE deck a request, one
    after another, retries a 546/503 once (almost always nothing was posted; a
    busy function worker can rarely be stopped just after), never retries
    its own timeout (it may have posted; a duplicate also spends one of the 5
    follow-ups), and stops at `POSTER_BUDGET_MS` (25 s, inside waitUntil's 30).
  - Secrets: GitHub `DECK_POSTER_SECRET` (synced to the Worker and the
    function) and `SUPABASE_ACCESS_TOKEN` (the CLI deploy). Without them the
    step skips with a notice and a pick says posters aren't switched on. The
    function builds the webhook URL from its own `DISCORD_APPLICATION_ID`, so
    a caller names a token, never a URL; it never logs the token.
  - Memory: pixels are 25 MB; `encodePNGNative` streams scanlines into zlib 64
    rows at a time (peak ~39 MB above the index, was ~130 MB). The function
    has 256 MB.
- **Picking a deck (Zaven, 12/21: "it wont even show you the lists unless you
  search a card"; 12/22: event optional, search by colors or name, more than
  one at a time).** `/decks tournament` has one REQUIRED box, `deck`: Discord
  opens a required box's suggestions by itself, which it does not do for
  optional ones. It searches every event (`deckChoices`, `whoParams`): inks, a
  format, a finish ("5th", "top 8"), and words that each match the player or
  the event ("tampa bob"). The optional `event` narrows it; the words then
  match players only. The FIRST choice opens the list (post up to 4) and its
  value is the typed text, so the list is the same search. After a command's
  options change, a Discord client open since before says "Loading options
  failed" until it reloads (Ctrl+R): that is not the bot. A picked deck is
  posted at once through `postDecks`. The private reply is a whole message
  (type 4), never a deferred one: Discord turns the first follow-up after a
  deferred reply into that reply, so the poster would come out private.
  `/decks search` is the same search with a `card` filter. The list has an ink menu
  (`di|…`, the filter under its own prefix).
- `/decks search`, `/decks public` and "Pick up to 4 from a list" (`src/decks.js`): an
  ephemeral list, 25 a page, from `tournament_results_v` / public non-tournament `decks` with
  the publishable key. `search` reads format words (core, infinity, sealed,
  coconut) and ink names or colours ("red green" = decks with Ruby AND
  Emerald); the rest matches the player (tournaments) or the deck's name,
  maker or Coconut leader (public, filtered after decoding: names are
  encrypted). `card` joins `deck_cards` over every printing of the card (plain
  and `encDeckDet` ids). Worlds Swiss rows have no `place` (rank = field
  size), so no rank is printed and they sort by ink pair, then player. The
  filter rides in the page buttons' `custom_id` (`dk|…`, uuids as base64url).
  Picking (up to 4, `dp|…`) acknowledges the list and posts each poster as its
  OWN public follow-up (a poster is 2-5 MB; Discord's limit is 20 MiB per
  file), re-reading each deck with the public key first; what couldn't go out
  is told to the picker alone. A user-installed app used in a server that
  hasn't added it gets 5 follow-ups per interaction: 4 posters + 1 note fit.
  `/decks mine` and `favorites` wait for linking (migration 207).
- The bot's index used to run the site's transform WITHOUT `is_stale` and the
  raw-sales rollup, so a stale or absurd Low stayed the raw TCGplayer Low
  (Elsa - Snow Queen's promo: $5,999.99 where the site shows its $2,357.80
  eBay average). Fixed 2026-12-06; `/card`'s headline Low still comes from
  the daily history, as before.
- The "Not tournament legal" banner IS drawn: its issues come from the site's own `checkDeckLegality` (copied verbatim), given the event's format, so a Super Sealed deck has none (the site's fix, v564). Its sizes were measured in the site's export; the issue text needs each card's text and classifications, which the index already carries (`x`, `k`), for Christopher Robin - Hunny Sage's ink exemption.
- The Coconut leader tile IS drawn: it takes the grid's first 2x2 cells and the cards flow around it (sparse auto-placement, at least 2 rows; a row the leader holds alone is a portrait row). Its art is the site's `coconutArtUrl` picture; a leader with a bonus card (Robin Hood - Sneaky Sleuth) draws at 78% width with the bonus card tilted 8 degrees behind it and the "+ BONUS" tag. `bake_thumbs.mjs` bakes both (`coconut-NNN[-b].png`, `coconut-bonus-<slug>.png`) at the sizes `leaderBakeSize`/`bonusBakeSize` give.
- No box-shadows anywhere on the bot's poster: the site's html2canvas export draws none (not on cards, the qty badge, the leader, the bonus card or its tag; checked in exported PNGs 2026-12-06), even though the page on screen shows them. Match the export, not the screen.

### 2026-10-06: review fixes

Each is guarded (section 10 of `test_discord_bot.mjs`, and `test_discord_reports.py`).

- **A card opens on its listed finish** (`defaultFinish`): the first finish with a
  TCGplayer id or a price. A foil-only Challenge Promo (Let It Go, Dragon Fire,
  Invited to the Ball, Elsa's Ice Palace) carries a pid-less non-foil row FIRST
  (on Let It Go and Dragon Fire it is the Chinese-exclusive non-foil, labelled
  "Prize Wall" by `printingBadge` as on the site), and "/card let it go c1" opened on
  it. The row is kept in the index (it is a real catalog printing); it is just never
  the default.
- **"top prize" / "prize wall" name a VERSION** (`NAMED_FINISH_WORDS`): they narrow to
  the printing whose finish carries that label, else fall back to plain foil /
  non-foil with a "No Top Prize printing of …" note.
- **Graded tiers follow the site's split rule**: `gradedRowsFor` runs the site's
  `gradedCatalogBuckets` / `gradedSplitTiers` / `makeGradedPrintingLookup` (copied by
  the extractor). A foil-only C1 card is one market whatever a seller wrote, so its
  mislabelled tiers show (Invited to the Ball PSA 9); on a split tier "Unknown" still
  counts for neither printing (stricter than the site, which shows the blend with a
  note); a named variant keeps only its own sales. `gradedChartBucket` draws the whole
  tier where it is one market. The base of a named-variant card reads "Normal"
  (`canonicalGradedSlot`): base Genie #209 found 2 "Foil" sales instead of 370.
- **Discord's limits**: `/events` lists reserve room for their "…and N more" tail (they
  reached ~1,037 of a field's 1,024); `/meta`'s card list takes what the breakdown and
  events leave under 5,900, and past that the last events give way.
- **A refused V2 reply gets the embed retry** even when nothing was uploaded.
- **Typed text is escaped** (`escMd`; backticks swapped inside an example's code span)
  wherever a public reply echoes it.
- **Reports**: the weekly never runs on Monday's own prices (from November the ETL
  lands inside the Monday window); weeklies need 3 days of prices between them, not 6
  (a forced Tuesday weekly used to cost the next Monday's); a card in a
  `PROMO_RARITY_SETS` set is a Promo whatever was printed (copied, pinned to
  Index.html); one channel's timeout no longer ends the run, `last_posted_on` writes
  are retried, and every post carries a per (channel, cadence, price date) `nonce` with
  `enforce_nonce`.

### 2026-11-18: audit fixes

Found by an audit (three reviewers: the Worker code, the reports, ~60 real commands
through the simulator). Each is guarded: section 14 of `test_discord_bot.mjs`, and
`test_discord_reports.py`.

**Bot**
- **Sets are exact.** "set 15" showed The First Chapter (a missing number fell back
  to set 1), `/price set 15 box` matched the card Weight Set, `/set inkdark` said no
  such set. A set number that doesn't exist matches nothing; a DATED set with no
  cards (from the copied `SET_RELEASE_DATES`, numbered by date) says "isn't out
  yet — it releases <date>"; a named `/open` honours `released`; no select menu is
  ever sent with 0 options; `handleInteraction` turns a throw on an instant (type 4)
  reply into a private apology. The build still drops sets with no cards. Into the
  Inkdark has `sets.code` NULL in the DB (proposed: `'15'`, not applied).
- **Grades.** A grader with no grade ("elsa psa") leads with that grader's
  best-selling tier; "gem mint" makes a missing grade 10; "psa 11" says PSA tops out
  at 10. "No PSA null sales" is gone.
- **Autocomplete keeps the grade**: a card value may end `|PSA10` or `|PSA`
  (`c|<id>|<fin>|PSA10`). Every older key still parses; a value that would pass 100
  characters falls back to the bare key.
- **Range words** ("last year", "1 month") choose the chart when the `range` option
  is absent (`opt()`, not `optVal`'s default). "6 months" → 1Y (no sixth button: five
  per row).
- **Sealed Lows are cleaned with the site's `fixSealedLows`** (copied) — in the
  build's sealed snapshot and deltas, and in `/price`'s sealed history and chart.
  Hyperia City's box carried a $1.00 Low 11/06-11/10 and read "1W 120x". ⚠ The
  site's sealed CHART still draws TCGplayer's raw history; the bot's does not.
- **/events**: a failed town lookup retries once, then says "try again" instead of
  blaming the input; an ambiguous bare town (Elgin → TX) hints `Elgin, IL`; a list at
  the RPC's cap reads "15+" / "40+ stores"; weekly play merges every radius up to the
  chosen one (the RPC keeps the SOONEST series, not the nearest), so a wider radius
  never drops a nearer store; store names are escaped.
- Smaller: display names through `escMd` (Kaylee, /open); a stale `r|`/`p|` control
  answers privately and leaves the message; sealed suggestions quote Low; no arrow on
  0.0%; /new's empty title says four days; /open box collapses repeats to ×N; a blank
  name asks for one; "elsa 42" = "elsa #42"; /help, the /card description and the
  README stop promising rules text and stats; `/price` charts reuse the reply's
  400-day history read (one Supabase read, not two; "All" still reads its own).
- **Not done**: caching `/chart/*` — the Cache API does nothing on `*.workers.dev`.
  The chart render alone measured ~11-14 ms locally against the free plan's 10 ms;
  it works live, so the plan is either paid or lenient — check `exceededCpu` in
  Workers observability if replies ever hang on "thinking…".
- **`/calendar` folded into `/events`** (Zaven 11/18: "they should be just 1"). With
  no `near:` (or `kind:` DLCs / CCQs / DLCs + CCQs / releases) it is the calendar:
  EVERY upcoming event, 15 a page with Previous/Next (it used to stop at 12), a busy
  month continuing in a "(cont.)" field instead of "…and N more". `region:` narrows
  DLCs and CCQs (releases come out everywhere); a `near:` place given for those picks
  its region. With `near:` and Everything / Set Championships / prereleases / weekly
  play it is the store board, unchanged; those kinds without `near:` ask for one.
  Labels follow the site: DLCs, CCQs. `/calendar` is gone from the registered set;
  the handler stays for clients that still list it, and old `cl|` buttons still parse.

**Reports**
- **Movers must be current**: unless `price_movers`' newest `low_date` is the price
  date, the run warns and posts/records/keeps nothing (`movers_current`);
  `drop_stale` drops a row whose Low isn't the price date's. The workflow reacts only
  to SUCCESSFUL ETL runs.
- **Nonce retry**: a timeout or 5xx is retried once, 2 s later, with the same nonce,
  so Discord's dedupe can work (it remembers a nonce for minutes, not hours).
- **Dead channels** (no migration): a row whose `last_error` is a 403/404 text in
  `DEAD_REASONS` and whose `updated_at` is under 20 h old is skipped before building;
  a repeat refusal only warns. A first refusal, another status, or a 401 stay red.
  `/reports` in that channel clears `last_error`.
- **No token** with `--post` and at least one subscription: `::error::`, exit 1.
- **413 is treated like 400**: re-sent without pictures.
- **"New cards"** opens at the previous report's `built_at` (`ebay_window`), not
  now − 24 h, so posts landing 21:50-02:13 neither repeat nor skip a card.
- **Missed-weekly alarm** (`--post` runs only): for the most recent Monday whose
  9 AM-3 PM Chicago window has closed, a weekly row created before that window,
  whose `last_posted_on` is older than Monday − `WEEKLY_MAX_LAG_DAYS` and whose
  `last_error` is empty (or an OLDER week's marker), fails the run (`::error::`,
  exit 1) and writes `missed the weekly of <Mon dd>…` into `last_error`. Later runs
  that week see the marker and stay quiet, so it is red ONCE; a posted weekly clears
  it. The marker shows in `/reports status`.
- Not done: a cheap gate before `pip install` — it would copy `due`/`fresh_enough`/
  `weekly_open`/the alarm into shell, and drift there would hide a post (~25 s/run).

### 2026-12-20: /live follow, /live feed and the cron (branch live/discord, NOT deployed)

Zaven's ask: a live event tracker for packs.ink, with a Discord side: follow a player and
have a channel told their table and result every round, and a feed of round summaries.
The site side (`live/*.mjs`, `/live-api`) is on branch `live/events`; this is the bot.

- **Files**: `src/live.js` (read `/live-api`, build the model with `live/engine.mjs`, build
  every message), `src/livepoll.js` (the cron poller; pure core), `src/livestore.js`
  (Supabase + Discord adapters, `liveTick`), `src/livecmd.js` (the `/live` subcommands and
  the player autocomplete). `index.js` gained `scheduled()`; `db.js` gained `insertIgnore`.
  Migration `supabase/212_live_tracking.sql`. Guard: `scripts/test_live_discord.mjs`.
- **Imports `../../live/engine.mjs`** (standings with RPH's tiebreakers, cut line): the
  bot's standings are the site's, not a copy. A change to `live/*.mjs` rides the next bot
  deploy; the deploy workflow's trigger list is untouched.
- **Posts are claimed, then sent.** Every message has keys in `live_posts`
  (`live:<event>:<kind>:<channel>:<roundId>[:<uid>]`, kinds pair, res, sum, final). The poller
  INSERTs them `on conflict do nothing` and posts only for the rows it really inserted, so a
  retry or two overlapping ticks never double-post. A retryable failure (network, 429, 5xx)
  deletes the claim again; a refusal (403/404: the bot can't see the channel) keeps it, so
  it isn't retried every minute. A crash between claim and send loses that one post
  (at-most-once, on purpose). `live:<event>:done` marks an event finished or abandoned.
- **Results are batched.** A channel's followed players' results go out together once all of
  them in that round have reported, or the round is complete, or the oldest waiting result
  is 3 minutes old (`BATCH_MS`). The rest follow in a later message. A bye is announced in
  the pairing post and never gets a result post. Results only post for players whose pairing
  was announced, so following mid-event doesn't replay old rounds.
- **Cost per tick**: the follows, feeds, done-markers, then per active event (max 4): the event,
  its posted keys, and the CURRENT and PREVIOUS round only. Only when something is due does it
  read every started round (standings need them; finished rounds are cached 10 minutes per
  isolate) and build the model. At most 8 messages per tick, at most 4 events (rotated by the
  minute). `liveTick` counts every subrequest and the poller holds work it can't afford
  (`LIVE_SUBREQUESTS`, default 45 of the free plan's 50). Measured on the replay: ~7
  subrequests when idle, ~14 the first time an 11-round event has something due. CPU of a due
  tick (parse 11 rounds + model + message), 345 players: ~6-14 ms; the free plan's cron limit
  is about 10 ms, so a big event (1,500 players) wants **Workers Paid**. Idle ticks are cheap.
- **Real RPH (checked 12/20 on live events)**: round statuses are `IN_PROGRESS`/`COMPLETE`/
  `UPCOMING`; a cut round can be listed only once paired, so cut rounds are named by how many
  players are seated (`seated()`: 1 = Final, 2 = Semifinals, 4 = Quarterfinals), never by
  position. `posted()` reads only the current + previous round's keys and the finals (a big
  event's keys pass PostgREST's 1,000-row page).
- **Names are RPH event handles** only (live/rph.mjs drops the account name).
- **Refusals are known up front** (ephemeral): follow/feed outside a server, a user-installed
  bot (no guild install, so no REST posting), no Manage Channels for `feed`, no service key.
- Cron + this feature switch on harmlessly: with no `DISCORD_BOT_TOKEN`/`SUPABASE_SERVICE_KEY`
  or without migration 212, `scheduled()` returns quietly. Setup steps: `discord/README.md`.

### 2026-12-21: /live bulk follow, saved teams, team recap, best-of-pair (branch live/discord-teams, NOT deployed)

Zaven: name the people you want to track (search the list, pick teammates, tick as many as you
want), get end-of-round updates with how they are doing and who they lost to, and per-match
insight as soon as a result is in. Needs migration `supabase/214_live_teams.sql` (NOT applied,
needs 212) and a re-register of the commands (`discord/tools/register_commands.mjs`).

- **Bulk follow**: `/live follow event:<id> players:<text>`. A select menu cannot search and holds
  25 options, so the search is the `players:` text: names or a team tag separated by commas, matched
  against the event roster (per term an exact handle wins, else every handle containing it).
  The reply is PRIVATE and carries one multi-select (custom_id `lv|f|<event>`, NONE pre-ticked: Discord sends a multi-select only when the
  selection changed, so a pre-ticked list could not be confirmed; at most 25, "N more matched" asks to narrow); submitting it follows the ticked players
  (`liveComponent`, routed from `interactions.js` by `parseLiveId`). It re-reads the event, so only
  registered uids are followed, and keeps the 25-per-channel-per-event cap (`MAX_FOLLOWS_PER_EVENT`,
  now defined in `live.js`; the left-out names are listed). The CONFIRMATION is public (Zaven, 12/21): the component payload
  carries `_announce`, which `patchOriginal` POSTs to the interaction webhook with no ephemeral flag, then edits the private picker
  to "Done. Posted in the channel." If that POST is refused the picker shows the confirmation instead. Nothing added = no public post.
  ⚠ Unverified against live Discord: whether a follow-up to an ephemeral picker comes out public. If it does not, post it as the bot
  (`discordSender`, needs `DISCORD_BOT_TOKEN` in the interaction deps). `player:` (autocomplete, one player)
  is unchanged and now optional.
- **Teams** (`/live team save | watch | unwatch | list | delete`, a subcommand GROUP; `liveSub()`
  is the one place that resolves `{name: "team save", options}`). Teams are per SERVER
  (`live_teams`, unique on `name_key = lower(name)`, 10 a server, 25 members): any member can save
  one, only its creator or someone with Manage Channels can replace or delete it. `save` takes
  `players:` through the same picker (custom_id `lv|s|<event>|<name>`; the name is validated to
  `TEAM_NAME_RE`, no `|`, so it can ride in the id and no empty team is created if the menu is
  abandoned) or, with no `players:`, saves who the channel follows in that event.
- **Attach**: `/live team watch team event [recap]` writes a `live_team_watches` row and follows
  every member registered in that event (`teamFollowRows`, pure, shared with the poller; follows
  carry `team_id`). `unwatch` removes the watch and only the follows the team added (a player
  someone followed by hand keeps their row: the insert is insert-if-absent). `/live event` does
  not attach anything (it is read-only and works in DMs).
- **No cheap "which events is this player in"** (probed 12/21): the Play Hub's `events/` list
  ignores every user filter (`registered_user`, `user_id`, `participant`... all returned the full
  count) and `users/<id>/...` and registration routes 404 unauthenticated. So there is no
  auto-attach from a player lookup, and the bot does NOT scan running events (an event roster is
  ~17 Play Hub calls inside the site Worker). Instead the poller reads each WATCHED event's roster
  anyway (`api.event`, one bot subrequest, edge-cached 30 s) and follows any member who has
  registered since (`store.attach`, one insert only when someone new appears), before the
  event-started check so round 1's pairing reaches them. Never after the event is over.
- **Recap** (`recapMessage`): a channel with a team watch (`options.recap`, default on) gets ONE
  post when a round completes: per team a tally ("this round 5 won, 2 lost"), then each member:
  `Lost 0-2 to **Opp** (Ruby/Steel) · 4-1 · #12 (down 3)`; cut rounds say advances/out. Members with
  no table are listed as not in that round. Key `live:<ev>:recap:<ch>:<round>`. In a channel that
  also has a feed the summary DROPS its "Followed here" block, since the recap carries it.
- **Per-match insight**: `resultsMessage` (posts as results come in) now adds the opponent's ink
  pair and the record they came in with: `vs **Opp** (Ruby/Steel, 4-1)`.
- **Best of each ink pair** (`/live feed ... best_pairs:true`, default OFF, an opt-in read as
  `=== true` because an old feed row has no key and `on()` reads a missing key as on): after a
  Swiss round completes, `bestPairsMessage` posts the pairs whose best finisher changed, using the
  engine's `bestOfPairs` on the standings through round g and g-1 (the engine is untouched).
  The first Swiss round is the baseline and posts nothing; an event that hides ink pairs says
  nothing. **A builder that returns nothing is CLAIMED, not retried**: the recap and best-of-pair
  items are `quiet`, so a "no change" round claims its key (`live:<ev>:best:<ch>:<round>`) and the
  next tick doesn't plan it again (otherwise the whole event would be re-read every minute).
- **Cost per tick** vs the 12/20 numbers: +1 Supabase read (the watches, embedded team + members,
  `[]` if 214 is missing so a bot on 212 alone keeps working). A due round adds NO Play Hub
  calls (recap/best share the memoised standings of the summary); a new member adds one insert; a
  message is still claim + send + record. CPU on the 345-player replay, cold: recap ~17 ms (it
  builds the standings through g and g-1, which the summary and best-of-pair then reuse), best-of-pair
  ~3 ms; the free plan's ~10 ms cron limit was already exceeded by a due tick, so the "big events
  want Workers Paid" note stands.
- Guard: `scripts/test_live_discord.mjs` sections J (bulk follow), K (teams), L (poller: attach, late
  registrant, recap, best-of-pair), M (results line) and the adapter checks.
- Open for Zaven: emoji in the existing result/final posts (left as they were; nothing new uses any),
  whether `/live feed` should also attach watched teams, and whether to auto-watch a team on events
  matched by a store or name pattern.

### 2026-12-07: /events near a place pages through everything

Zaven: "it says and X more but you can't click and see more" (Set Championships near him stopped at ~10). The RPC was asked for 15 SCs / 15 prereleases / 40 weekly series, and a list stopped at 12 lines or 1,000 characters with a dead-end "…and N more". Now `EVENT_MAX_SERIES` is 400 per kind (Chicago at 100 mi: 39 SC, 56 prerelease, 117 weekly, ~200 KB in all), one query per kind at the chosen radius (the nearer-radius rings existed only because of the 40 cap), and one kind alone is paged `EVENT_PAGE` (10) at a time with Previous/Next: custom_id `e|p|…|<kind>|<page>|<label>` (page before the free-text label; `k`/`r` ids are unchanged). Everything stays a summary whose "…and N more" names the button with the rest. A page that runs past 1,024 characters continues in a field with an invisible name. Guard: walking Next reaches every event once. The calendar (DLCs/CCQs, no place) was already paged; with `near:` it narrows to that place's region, and (Zaven 12/10: "Region, labeled") a region that hides some now says so: "Showing North America: 5 of 14 DLCs — pick Everywhere in Region for all" (`calendarMessage`'s `everywhere` count).

### 2027-01-01: events by name, /live setup, buttons under live posts

- **Every `event` option autocompletes** (`findEvents` in livecmd.js): running events first, then the Play Hub search
  (3+ characters, yesterday to a week out). Text sent without picking goes through the same lookup in `loadEvent`: one
  match is used, several are listed. Suggestions use a 2 s timeout, because Discord drops them after 3.
- **`/live setup`** (src/livepanel.js) replaced unfollow, following, feed and unfeed in the command list. It can't be bare
  `/live`: Discord won't run a command that has subcommands. The old handlers stay for clients with the old list.
- Rights are checked on every press, not only when the panel is drawn. Members can stop only their own follows.
- ⚠ Stopping deletes team watches BEFORE follows: the poller puts a watched team's players back each minute.
- **All results** (`all_results`, opt-in like best_pairs): every table when a round completes, one message, about 80
  tables, then a link to the round on packs.ink.
- Buttons under PUBLIC posts answer with a new private message (`fresh` in `panelAction`), never `deferredUpdate`, which
  would overwrite the post for everyone.
- A form (modal) must be the immediate answer, so the follow button carries the roster size in its id: up to 100 players
  open as menus, more ask for names.
- The commands must be re-registered (discord/tools) for any of this to show.
