# Live data pipeline: profiles refresh, 213 privacy, loader prune (2026-12-21)

Branch `live/data-pipeline` (cut from `live/events`). Nothing here is pushed, applied, scheduled or
committed to the database. Companion to `docs/claude/live-events.md` (Profiles, "To ship" step 5).

## 1. Migration 213 no longer exposes the person-level tables

`rph_events`, `rph_results`, `rph_matches` hold every uid <-> handle <-> result row. The first 213
granted anon/authenticated `select` on all three, so PostgREST would have served the whole set
(`/rest/v1/rph_results?select=*`) whether or not `LIVE_PROFILES` is on. Now:

- RLS stays enabled; **no anon/authenticated policy and no grant** (`revoke all ... from public, anon,
  authenticated`). `service_role` has an explicit `for all` policy plus `grant all` (the loader writes
  with the service key).
- Reads go only through `player_profile(bigint)`, `player_search(text, int)`, `player_h2h(bigint, bigint)`:
  **SECURITY DEFINER**, `set search_path = public, pg_temp`, `revoke execute ... from public`, then
  `grant execute ... to anon, authenticated`. Those three are everything `worker/live_profiles.mjs` calls
  (`sbRpc("player_profile" | "player_h2h" | "player_search")`). `rph_event_tier` is pure (no table access)
  and stays invoker.
- The three RPCs answer one question about one player (search is a prefix match, capped at 50 rows,
  needs 2+ characters). They are the same shape the page already read, so `worker/` and `live/` did not change.
- ends with `notify pgrst, 'reload schema'`. Still idempotent: old `rph_*_read` policies are dropped.

Checks that bite:
- `node live/tools/check_213_pglite.mjs <folder>`: applies 213 twice on PGlite, loads a slice of real rows,
  diffs `player_profile` / `player_h2h` / **`player_search`** (new: 81 prefixes incl. LIKE metacharacters,
  case, 1 char, null; 60 comparable ones compared) against `live/profiles_local.mjs`, then asserts that
  as `anon` and as `authenticated` every table `select` / `count` / insert / update / delete is denied while
  the RPCs answer, that the three functions are definer with a pinned path executable by anon, and that
  `service_role` can still write. Mutation-tested: appending `grant select on rph_results to anon` fails it.
  **PGlite scratch install:** `C:\Users\zaven\AppData\Local\Temp\claude\s\128182679177\scratchpad\pg`
  (`npm install` from 12/21; a reboot or temp cleanup can remove it, then reinstall in a scratch folder
  with Zaven's OK). Run time ~30 s.
- `scripts/test_live_profiles.mjs` asserts the same facts on the SQL text (no public read policy, no
  table grant, definer + pinned path on the three functions, execute grants).

## 2. Loader prune

`scripts/load_rph_profiles.py` only upserted, so an event that later left the tier rules stayed
published. Now every run that has the service key **lists** published events outside the current
selection ("prune check: N published, M outside the current selection", first 15 named). Without a key,
or before 213 is applied, it says the check was skipped. `--commit --prune` deletes them AFTER the
upsert succeeded (`DELETE rph_events?id=in.(...)`, `rph_results` / `rph_matches` cascade). `--prune`
without `--commit` is refused. A selection under half of what is published is refused (a truncated
`rph.sqlite` must not wipe the table); `--prune-force` overrides. Only whole events are pruned:
a single player dropping out of a still-published event is not (not seen happening).
Guard: `python -I scripts/test_load_rph_prune.py` (fake DB calls, tiny sqlite; 14 checks).

## 3. The refresh runner (local only: the data is person-level)

```powershell
powershell -File live\tools\refresh_profiles.ps1              # refresh + dry run + report. Publishes nothing.
powershell -File live\tools\refresh_profiles.ps1 -Full        # re-list every window since 2025-05 (monthly)
powershell -File live\tools\refresh_profiles.ps1 -SetChamps   # also crawl Set Championships (section 5)
powershell -File live\tools\refresh_profiles.ps1 -Commit [-Prune]   # PUBLISH (needs 213 applied)
```

Steps (all output to `Duels\meta\rph_db\refresh_<date>.log`, timings at the end):
backup `rph.sqlite` -> `rph_prerefresh.sqlite` (rolling) -> `rph_db.py list <Days>` -> `rph_db.py fetch`
-> `crawl_circuit.mjs` (resumes) -> `link_elorcana_elo.py` (soft: a failure warns, since its data is
optional) -> `load_rph_profiles.py` dry run -> `live/tools/refresh_report.py` -> `scripts/elo/read_cuts.py` (soft)
-> `scripts/elo/build_store_stats.py` dry run (the report: counts vs
`refresh_last.json`, new events, how many circuit events have pairs / Elo, `!!` warnings).
`-Commit` is off by default and is **refused when the report prints a `!!` line** (selection shrank by
2%+, fewer circuit events with pairs or Elo than last time).

- `rph_db.py` (in `Duels\meta\rph_db`, **not in git, no backup**) got one change (so it is recorded here):
  docstring line `python rph_db.py list 28   # ...only the last 28 days ...`; `def list_events(days=None):` with
  `windows, t = [], (max(START, now - timedelta(days=days)) if days else START)`; and in `__main__` a branch
  `elif sys.argv[1] == "list": list_events(days=int(sys.argv[2]) if len(sys.argv) > 2 else None)` before the
  `pin` branch. Details of that change: `list [days]` lists only the last N
  days. The runner uses 28, not 7: stores leave events open for days, and an event is only listed once
  RPH calls it complete. `-Full` is the old behaviour (86 windows).
- Real run 12/21 (28-day window): list 1.4 min, fetch 0.1 min (34 events), crawl 0.1 min (1 event: the
  Worlds deck-submission shell, "no matches yet", **printed as a failure on every run; it is expected**),
  Elo link 2.1 min, loader dry run 0.4 min, report 0.5 min. About 4.5 min. It found nothing new for
  profiles because the archive had been refreshed that morning.
- Elo lags: eLorcana posts a weekend's events a day or two later, so a Monday run can miss the weekend's
  Elo and a Tuesday run picks it up. The next run links it (the link is rebuilt from scratch each time).
- Dry-run counts (12/21, unchanged by the run): events=17,784 results=320,768 players=56,902
  tiers setchamp 17,403 / major 269 / ccq 80 / dlc 21 / championship 10 / worlds 1; with_pair=13,521
  with_elo=29,974 matches=129,176. 98 of 112 circuit events have Elo (81.7% of circuit results); 32 of 112
  have pairs (36.9%). 98% of published events are Set Championships.
- The prune check printed "skipped": this worktree has no service key. Run once from a checkout whose
  `scripts/.env` holds it, after 213 is applied.

## 4. Proposed schedules (NOT created; the main session creates them)

Both depend on this branch being merged or the path pointing at this worktree
(`C:\Users\zaven\Desktop\Packs.Ink\.claude\worktrees\live-data`); after merge use
`C:\Users\zaven\Desktop\Packs.Ink`.

**(a) New task `profiles-refresh`** (`create_scheduled_task`):
- `taskId`: `profiles-refresh`, `title`: `Profiles refresh (RPH archive + circuit + Elo)`
- `cronExpression`: **`0 7 * * 1,5`** (local): Friday morning and **Monday** morning (after
  `tourney-scan-weekly`). "After DLC weekends" is the Monday run. **Option, a deviation from the brief:**
  `0 7 * * 1,2,5` adds a Tuesday run, because eLorcana posts a weekend's Elo a day or two late and events
  can close late; the incremental run is ~5 minutes and a no-op when nothing changed. Or trigger by hand
  (`run_scheduled_task`) after a big DLC.
- `description`: `Refresh the local RPH archive, crawl circuit rounds, link eLorcana Elo, dry-run the profiles loader, report. Publishes nothing.`
- `prompt`:
  > Unattended run: nobody can answer. Run `powershell -NoProfile -ExecutionPolicy Bypass -File C:\Users\zaven\Desktop\Packs.Ink\.claude\worktrees\live-data\live\tools\refresh_profiles.ps1` (about 5 minutes; allow 15). Do NOT pass -Commit or -Prune, do not push, do not touch Supabase, do not edit files. If it exits non-zero, read the tail of `C:\Users\zaven\Desktop\Duels\meta\rph_db\refresh_<today>.log` and report which step failed (a failed Elo link is only a warning). Report in five lines or fewer: new events (count and the biggest three), events/results/players/matches vs last run, circuit events with pairs and with Elo, any `!!` warning, and the log path. The known line "1294133 ... no matches yet" is expected, ignore it. Label guesses ASSUMPTION.

  When Zaven has applied 213 and approved publishing, a second version of the prompt may add
  `-Commit -Prune` (the script refuses on any `!!` warning); that is his call, not part of this proposal.

**(b) Change `tourney-scan-weekly` to run Fri-Mon** (`update_scheduled_task`, taskId `tourney-scan-weekly`):
- `cronExpression`: `0 6 * * 0,1,5,6` (Fri, Sat, Sun, Mon at 06:00 plus the usual dispatch jitter, which is why the list shows 06:06; was `0 6 * * 1`)
- `title`: `Tourney scan (event season: Fri-Mon)`
- `description`: `Fri-Mon 6 AM: import new 3-star inkDecks tournaments (full top cut, as deep as inkDecks has it) and any RPH published whole fields into Packs.Ink, verify every deck, report.`
- `prompt` edits to `SKILL.md` (current text read; only these change):
  1. First line: `Weekly Packs.Ink "tourney scan"` -> `Packs.Ink "tourney scan" (runs Fri, Sat, Sun and Mon mornings)`.
  2. In "Stage 1", replace `Monday runs land while weekend events are still being posted` with
     `Runs land while weekend events are still being posted (Fri-Sun runs mostly find the previous weekend's stragglers and mid-event RPH lists; Monday finds the weekend)`.
  3. Add to "Finish": `If nothing new was found on any source, make no memory-file update: reply with a one-line "nothing new" report (cutoff, candidates checked) and stop.`
- Cost note: each run drives Claude in Chrome through inkDecks, and Fri-Sat runs will often find nothing, so
  rule 3 keeps them cheap. "During event season" cannot be expressed in cron: leave it enabled
  year-round, or pause it with `update_scheduled_task enabled:false` in a dead stretch. The existing
  10-day lookback and the same-date duplicate check make extra runs idempotent.

## 5. Set Championship matches for head-to-head (assessed; mode added, not run in full)

Head-to-head is circuit-only because Set Championships are not crawled. From `rph.sqlite` (12/21):
**17,559 events with 8+ players** (17,403 of them have results and are published as `setchamp`), 247,442
registrations, mean 14, median 13, max 73 players; roughly 31 matches and 6 rounds each, so about **550k
matches** (today 129k).

Measured on 60 random Set Championships into a scratch database (the real `rph_circuit.sqlite` untouched):
59 crawled, 1 failed (not finished). 4 workers: 30 s for 59 events (0.5 s/event, **~2.5 h** for all);
12 workers: 12 s (0.2 s/event, **~1 h, a floor**: extrapolated from 60 events, and sustained load may hit 429s, whose backoff makes it slower, not wrong; no 429s in the sample). Local size ~2 KB/event, about 40 MB.
Set Championships show no ink pairs (0 of 820 players), so the mode does matches only and skips the
per-player deck reads (that would add ~14 requests per event).

`node live/tools/crawl_circuit.mjs --setchamps [--workers 12]` (also `refresh_profiles.ps1 -SetChamps`,
which passes 12). Resumable like the circuit crawl; later runs only fetch new events. **Not run in full.**
Before anyone does: the loader publishes whatever `rph_circuit.sqlite` holds for published events, so after
this crawl `rph_matches` grows from 129k to ~680k rows (about 60 MB incl. indexes) and every Set Championship
profile page gains rivals and head-to-head. That is Zaven's privacy/size call, not a side effect.

## Open questions for Zaven

1. Publish Set Championship matches (~550k rows, rivals and H2H for ~everyone) or keep head-to-head
   circuit-only? If yes, run `-SetChamps` once overnight, then dry-run.
2. Schedule shape: is `0 7 * * 1,2,5` right for the refresh, and Fri-Mon for the tourney scan year-round?
3. After 213 is applied, run the loader once from a checkout with the service key to see the prune
   check against the real table before the first `--commit`.
4. `docs/claude/live-events.md` step 5 still says the loader only upserts and shows no `--prune`; it is the
   main session's file, so it needs the lines from sections 1-3 here.
5. The PGlite scratch install lives in a temp folder; reinstall (needs OK) if it disappears.
6. `node scripts/test_claude_docs.mjs` fails until CLAUDE.md links this file (every `docs/claude/` file must be
   linked there, and this task did not touch CLAUDE.md). Suggested line under "Live events": `Profiles refresh /
   213 privacy / loader prune: docs/claude/live-data-pipeline.md. Read before changing it.`
