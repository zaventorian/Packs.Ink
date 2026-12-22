# Tournaments

*Moved out of CLAUDE.md on 2026-09-30; CLAUDE.md keeps the pointer and the rules that bite.*

Admin-gated bulk-upload. N player rows → N public decks linked to tournament. Tournament decks have **`user_id = null`** (ownerless) so they don't pollute uploader's My Decks / Following.

- Migrations 35/37: tables + `tournament_results_v` view (security_invoker on).
- Admin gate: `is_tournament_admin(uuid)` SECURITY DEFINER helper. **⚠ It answers only for the caller (migration 191, 2026-10-06)**, and so does `is_elo_admin(uuid)`: asked from anon / authenticated about any id but `auth.uid()`, it returns false (service_role, the SQL editor and other server code can still ask about anyone; the API role comes from the `role` setting, which a SECURITY DEFINER call leaves alone). Before 191 any signed-in account could ask "is <user> an admin" for any user id, and user ids are public. Every caller already passed its own id — 12 RLS policies `(select auth.uid())`, the admin RPCs `v_uid := auth.uid()`, `can_scout` / `can_view_store_report` / `scout_member_*`, and the client `user.id` — so nothing moved. **A new caller must pass the caller's own id too**, or it silently gets false. Guarded by `node scripts/test_admin_checks_caller.mjs`, which checks every SQL and client call site.
- Bulk upload RPC: `bulk_upload_tournament(p_name, p_event_date, p_format, p_num_players, p_rows jsonb) returns uuid`. One transactional round-trip.
- **Whole fields, not just top 8s (v549, 2026-11-04).** Events can carry every published list. DLC Bangkok has 706, DLC Ghent about 1,800. They are imported with `scripts/upload_tournament.py` from RPH (migrations 201/202). So **nothing may load every tournament deck up front**:
  - The Decks tab loads each event's top 8 (`place_rank <= 8` or null) plus `tournament_decks(count)`.
  - An event's field loads when it opens (`loadTournamentField`). View all decks loads everything only when it opens. Both render `TOURNEY_TILE_PAGE` (200) tiles at a time.
  - `fullTournamentIds` says which arrays are complete. Edit all opens only on a complete one.
  - A field deck opened from a link or favorites gets its trophy line from `ensureTournamentCtx`.
  - **Discover reads `discover_decks_v`** (migration 203): decks minus tournament decks ranked past 8. Before it, 706 Bangkok decks filled the whole 200-deck window.
  - The home banner and the Discord bot's play index (`discord/tools/build_index.mjs`) read top 8s only.
  - Any new reader of tournament decks needs the same rank filter, or a whole field swamps it.
  - **Edit all builds one row per deck**, so on a whole field (Ghent, ~1,800) it is heavy. Fix single decks with the per-deck ✎ Edit instead.
  - View all decks still downloads every row when it opens; only the rendering is paged. If it feels slow, page it server-side.
- Admin ops: `admin_delete_tournament`, `admin_update_tournament_meta`, `admin_update_tournament_deck`, `admin_replace_tournament_deck_cards`, `admin_add_tournament_deck`, `admin_delete_tournament_deck`. All SECURITY DEFINER, gated on admin.
- **`TournamentBulkEditModal`** is the canonical editor (replaces meta-only `TournamentEditModal`).
- **Discover tile**: when `tournamentByDeckId[d.id]` is set, byline swaps to player name and prepends 🏆 strip. Don't show "Unfollow {creator}" for ownerless decks.
- **CSS gotcha**: tournament-result row grid layout lives on `.tournament-result-open` (inner button), NOT `.tournament-result-row` (outer wrapper).
- `decks.user_id` nullable (migration 37). "My decks" / "Following" / creator-profile queries filter on `user_id = X` and naturally exclude tournament decks.
- Per-row inks computed client-side from `parseDeckText` + catalog meta, sent in row payload.
- **Deck detail tournament badge**: `DeckEditor` accepts `tournamentContext` + `onOpenTournament`. Builds lookup once via `tournamentByDeckId = useMemo(... )`.
- **Home Tournament Results banner.** Top 8 decks for each of the 4 most-recent non-empty events, newest first. **ONE mount site as of 2026-08-04** — it's a configurable home panel (`tournaments`, default column `left`) like every other, so there is no breakpoint-dependent mount and no `useMaxWidth` / `isNarrow` gate any more. Always rendered `collapsible`, so the `home-feed-collapse-btn` chevron works on desktop too; state persists in `packsink:home:tourneyCollapsed`. List caps at `max-height:560px`, dropping to 340px at ≤1100px where the panel is half a column wide.
  - The dead `.home-tourney-col` / `.home-tourney-col--desktop` wrapper classes and the `chaseStyleTitle` mobile styling are gone; the modifier class is now `.home-feed--tourney` (was `--tourney-mobile`, which stopped being true once the desktop mount used it too).
  - **Two earlier side-by-side attempts were ripped out** (`ChaseRowWithTourney`, pairing it with Rare–Legendary in a 2-col mobile grid height-locked via `position:absolute;inset:0`). The current pairing is NOT that: it's a plain `grid-template-columns:repeat(2,minmax(0,1fr))` with `align-items:start` on `.home-left-col` at ≤1100px, so Following and Tournament Results sit at their natural heights with nothing absolutely positioned. Falls back to one panel per row at ≤360px. If you touch it, keep it height-lock-free — that's what broke both predecessors.

## Average lists (2026-12-21)

Decks > Tournaments > **Average lists**: one 60-card list per archetype, built from our own tournament lists.

- **Method** = Karsten's aggregate deck (`averageDeck`): each copy is its own slot, scored by how many decks run at least that many copies; the best 60 slots are the list. Always 60 cards, never over a copy limit. Do not replace it with rounded averages: those don't add up to 60.
- **Counting is server-side**: `archetype_card_counts(p_rules, p_from, p_to)` (`supabase/219`, ~0.7 s on 2,052 lists; anon has 3 s). The page passes `TOURNEY_ARCHETYPES.rules`, so the rules still live in one place. It returns ONE jsonb value on purpose: as rows it would be cut at PostgREST's 1,000-row cap.
- **Window** opens on the newest Core ban (`BANNED_CARDS.core`) or the archetype rules' `since`, whichever is later, and closes at the rules' `until`. A new ban therefore restarts the lists, and a new set needs new rules before anything shows.
- **Unlabelled decks get no list.** Never average by ink pair: Amethyst/Steel, Amber/Steel and Amber/Ruby hold several different decks.
- **Share** counts only events where we hold 75%+ of the lists; top-8 imports would skew it. It is mostly DLC Tampa ME1 for now (1,388 of 1,768).
- Rows need 20 decks (`AVG_LIST_MIN_DECKS`).
- **Guard**: `scripts/test_average_lists.mjs`; `--live` recounts every real list with the page's own classifier and compares it with the RPC (3 s). Run it after changing the rules or 219.
