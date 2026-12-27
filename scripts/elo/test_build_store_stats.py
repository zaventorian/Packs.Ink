"""Guards the store rollup behind the Store Status tab.

    python scripts/elo/test_build_store_stats.py

Every rule here fails silently: a wrong total looks like a quiet or a busy shop.
"""
from __future__ import annotations
import datetime, sqlite3, sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_store_stats as b  # noqa: E402

fails = 0


def check(name, got, want):
    global fails
    fails += got != want
    print(("  ok   " if got == want else "  FAIL ") + name + ("" if got == want else f": got {got!r}, want {want!r}"))


SETS = [("2026-10-16", "Hyperia City"), ("2026-07-17", "Vine"), ("2026-05-08", "Wilds"), ("2026-02-13", "Winterspell"),
        ("2025-11-07", "Whispers"), ("2025-08-29", "Fabled")]
NOW = datetime.datetime(2026, 12, 26, tzinfo=datetime.timezone.utc)


def run(events, regs, hidden=(), cuts=None):
    con = sqlite3.connect(":memory:")
    con.execute("""CREATE TABLE events(id,start,display_status,event_type,store_id,store,city,state,country,
        store_lat,store_lng,address,tz,is_test,name,fmt,event_status,starting)""")
    con.execute("CREATE TABLE probed(id,status)")
    con.executemany("INSERT INTO probed VALUES(?,'lorcana')", [(h,) for h in hidden])
    con.execute("CREATE TABLE registrations(event_id,user_id,status,w,l,d,place,handle)")
    for e in events:
        d = {"display_status": "complete", "event_type": "LOCALS", "store_id": 10, "store": "Shop", "city": "Town", "state": "IL",
             "country": "US", "store_lat": 41, "store_lng": -88, "address": None, "tz": "America/Chicago", "is_test": 0, "name": "Locals", "fmt": "Core Constructed", "event_status": None, "starting": None, **e}
        con.execute("INSERT INTO events VALUES(:id,:start,:display_status,:event_type,:store_id,:store,:city,:state,:country,"
                    ":store_lat,:store_lng,:address,:tz,:is_test,:name,:fmt,:event_status,:starting)", d)
    con.executemany("INSERT INTO registrations VALUES(?,?,?,?,?,?,?,?)", [(*r, f"handle{r[1]}") for r in regs])
    rows, pages, run.champs = b.rollup(con, SETS, NOW, cuts)
    run.pages = {p["store_id"]: p["events"] for p in pages}
    return {r["store_id"]: r for r in rows}


played = lambda e, *u: [(e, x, "COMPLETE", 1, 0, 0, None) for x in u]
signed = lambda e, *u: [(e, x, "COMPLETE", 0, 0, 0, None) for x in u]
SEP = "2026-09-10T23:00:00+00:00"

r = run([{"id": 1, "start": SEP}, {"id": 2, "start": SEP}], played(1, 1, 2) + played(2, 1, 3))[10]
check("a regular is one fan and two tickets", (r["pro_events"], r["pro_fans"], r["pro_tickets"]), (2, 3, 4))

r = run([{"id": 1, "start": SEP}, {"id": 2, "start": "2026-05-20T23:00:00+00:00"}], played(1, 1) + played(2, 1))[10]
check("fans are a union across sets, never a sum", (r["l4_fans"], r["l4_tickets"]), (1, 2))

r = run([{"id": 1, "start": SEP}], played(1, 1) + signed(1, 2, 3))[10]
check("with results, no-shows don't count", (r["pro_tickets"], r["pro_reg"]), (1, 0))
r = run([{"id": 1, "start": SEP}], signed(1, 1, 2) + [(1, 3, "DROPPED", 0, 0, 0, None)])[10]
check("without results, complete sign-ups count and are marked", (r["pro_tickets"], r["pro_reg"]), (2, 2))

r = run([{"id": 1, "start": SEP}, {"id": 2, "start": SEP, "display_status": "canceled"},
         {"id": 3, "start": SEP, "display_status": "canceled"}], played(1, 1) + signed(2, 2) + played(3, 3))[10]
check("a canceled event counts only with results", (r["pro_events"], r["pro_tickets"]), (2, 2))

E = [{"id": 1, "start": "2026-11-01T04:30:00+00:00"}, {"id": 2, "start": "2026-09-01T04:30:00+00:00"}]
check("Oct 31 11:30pm in Chicago is in, Aug 31 11:30pm is out", run(E, [])[10]["pro_events"], 1)
T = [{**e, "tz": "Asia/Tokyo", "country": "JP", "state": None} for e in E]
check("the same instants in Tokyo: Nov 1 is out, Sept 1 is in", run(T, [])[10]["pro_events"], 1)
check("no time zone falls back to longitude", run([{**E[0], "tz": None}], [])[10]["pro_events"], 1)

r = run([{"id": 1, "start": "2026-10-16T23:00:00+00:00", "event_type": "PRERELEASE"},
         {"id": 2, "start": "2026-07-10T23:00:00+00:00", "event_type": "PRERELEASE"}], [])[10]
check("a prerelease belongs to the set it is for, even before release day", (r["pro_pre"], r["l4_pre"], r["c4_pre"]), (True, 1, 2))
check("no Hyperia prerelease from another set's", run([{"id": 1, "start": SEP}, {"id": 2, "start": "2026-07-10T23:00:00+00:00", "event_type": "PRERELEASE"}], [])[10]["pro_pre"], False)

FR = {"id": 1, "start": "2026-10-17T18:00:00+00:00", "name": "Avant-Première Hyperia City"}
check("a prerelease filed as LOCALS counts by its title", run([FR], [])[10]["pro_pre"], True)
check("...but not long after the release", run([{**FR, "start": "2026-11-20T18:00:00+00:00"}], [])[10]["c4_pre"], 0)
check("a release party is not a prerelease", run([{**FR, "name": "Hyperia City Release Event"}], [])[10]["pro_pre"], False)

r = run([{"id": i, "start": SEP} for i in (1, 2, 3, 4)], played(1, 1) + signed(2, 2), hidden=(1, 2, 3))[10]
check("a hidden event counts with anyone in it, not when empty; a listed one always does", r["pro_events"], 3)

r = run([{"id": 1, "start": "2025-11-08T23:00:00+00:00"}, {"id": 2, "start": "2026-11-20T23:00:00+00:00"}], [])[10]
check("last-4-finished skips the current set, last-4-current skips the oldest", (r["l4_events"], r["c4_events"]), (1, 1))

out = run([{"id": 1, "start": SEP, "store_id": 2}, {"id": 2, "start": SEP, "is_test": 1}, {"id": 3, "start": SEP, "store_id": 4, "store": "A Test Store"},
           {"id": 4, "start": "2027-01-05T23:00:00+00:00"}, {"id": 5, "start": SEP, "store_id": 6}, {"id": 6, "start": SEP, "store_id": 7}], [])
check("HQ, test stores, test events and future events are out; same-named branches stay apart", sorted(out), [6, 7])
check("a missing US state is read from the address", run([{"id": 1, "start": SEP, "state": None, "address": "1 Main St, Town, OH 44101, USA"}], [])[10]["state"], "OH")
check("only totals leave the machine", set(r) - {"store_id", "store_name", "city", "state", "country", "latitude", "longitude", "seasons"}
      - {f"{w}_{k}" for w in ("pro", "l4", "c4") for k in ("events", "fans", "tickets", "reg", "pre")}, set())

r = run([{"id": 1, "start": SEP, "event_status": "SCHEDULED"}, {"id": 2, "start": SEP, "event_status": "UNLISTED"}, {"id": 3, "start": SEP}], played(1, 1)[:0] + played(9, 1), hidden=(1, 2, 3))
check("an empty event found by id counts only when it is public", r[10]["pro_events"], 1)
W = b.winner_of
check("no top cut: 1st place won", W(7, (0, None, set())), 7)
check("a top cut nobody entered: 1st place only led the Swiss, so no winner", W(7, (1, None, set())), None)
check("the final beats a 1st place that contradicts it", W(7, (2, 8, {7, 8})), 8)
check("no decided final: 1st place stands if they made the cut", (W(7, (2, None, {7, 8})), W(9, (2, None, {7, 8}))), (7, None))
import read_cuts as rc  # noqa: E402
check("one decided match in the last cut round is the final", rc.judge([[(1, 4, 1), (2, 3, 3)], [(1, 3, 3)]]), (2, 3, [1, 2, 3, 4]))
check("a last round of two matches is a semifinal, not a final", rc.judge([[(1, 4, 1), (2, 3, 3)]]), (2, None, [1, 2, 3, 4]))
check("one match beside a bye is a semifinal too", rc.judge([[(1, None, None), (2, 3, 3)]]), (2, None, [1, 2, 3]))
check("a last match won by someone already out is not the final", rc.judge([[(1, 2, 2), (3, 4, 3)], [(1, 3, 1)]]), (2, None, [1, 2, 3, 4]))
check("cut rounds without players were never entered", (rc.judge([[], []]), rc.judge([])), ((1, None, []), (1, None, [])))
M = {"status": "COMPLETE", "winning_player": 5, "player_match_relationships": [{"player_order": 2, "player": {"id": 5}}, {"player_order": 1, "player": {"id": 4}}]}
check("a match reads in seat order, and an unfinished one has no winner", (rc.seats(M), rc.seats({**M, "status": "IN_PROGRESS"})), ((4, 5, 5), (4, 5, None)))
won = lambda e, u: [(e, u, "COMPLETE", 3, 0, 0, 1)]
r = run([{"id": 1, "start": SEP}, {"id": 2, "start": SEP, "display_status": "canceled"}, {"id": 3, "start": SEP},
         {"id": 4, "start": SEP, "event_status": "UNLISTED", "name": "Private night"},
         {"id": 5, "start": SEP, "event_status": "UNLISTED", "name": "Vine Set Championship"}, {"id": 6, "start": SEP}],
        played(1, 1, 2) + signed(3, 1) + played(4, 1) + won(5, 9) + played(5, 1), hidden=(4, 5))[10]
page = {i: e for i, e in enumerate(run.pages[10])}
counted = [e for e in page.values() if e[6] != "canceled"]
check("the page's counted events and players are the totals", (len(counted), sum(e[5] for e in counted)), (r["pro_events"], r["pro_tickets"]))
check("every event says how it counted", sorted(e[6] for e in page.values()), ["", "", "", "canceled", "empty", "reg"])
check("an unlisted event keeps its date and size, never its name or id", [e[:3] + e[5:6] for e in page.values() if e[0] is None], [[None, "2026-09-10", None, 1]])
check("a Set Championship under 8 players has its winner, and only the winner", [(c["event_id"], c["uid"], c["handle"]) for c in run.champs], [(5, 9, "handle9")])
run([{"id": i, "start": SEP, "name": "Vine Set Championship"} for i in (1, 2, 3, 4)], [x for i in (1, 2, 3, 4) for x in won(i, 9) + played(i, 1)],
    cuts={1: (2, None, {9, 1}), 2: (2, 9, {9, 1}), 3: (1, None, set()), 4: (0, None, set())})
check("a winner is marked only where a top cut was played and its final has no result", {e[0]: e[6] for e in run.pages[10]}, {1: "open", 2: "", 3: "", 4: ""})
check("...and a cut nobody entered still names nobody", sorted(c["event_id"] for c in run.champs), [1, 2, 4])
check("Set Championships by title, any language", [b.is_set_champ(t) for t in ("Hyperia City Set Championship", "Championnat de set 14", "SETMEISTERSCHAFT - Hyperia", "Fabled Store Championship", "Winterspell Championship")], [True] * 5)
check("...and what is not one", [b.is_set_champ(t) for t in ("World Championship Celebration: Infinity", "Set Champ Prep", "Lorcana CCQ - Championship Qualifier", "Friday Locals", None)], [False] * 5)

print(f"\n{fails} FAILED" if fails else "\nall passed")
sys.exit(1 if fails else 0)
