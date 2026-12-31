"""test_load_rph_prune.py: load_rph_profiles.py lists published events that fell out of the
selection in a dry run and deletes them only with --commit --prune, after the upsert. Offline: the
database calls are replaced, the source is a tiny sqlite built here.

    python scripts/test_load_rph_prune.py
"""
import contextlib, io, os, sqlite3, sys, tempfile

os.environ.setdefault("SUPABASE_URL", "http://stub")
os.environ.setdefault("SUPABASE_SERVICE_KEY", "stub")
sys.path.insert(0, os.path.dirname(__file__))
import load_rph_profiles as M

fails = 0


def ok(name, got, want):
    global fails
    if got == want:
        print("  ok   " + name)
    else:
        fails += 1
        print(f"  FAIL {name}\n        got  {got!r}\n        want {want!r}")


tmp = tempfile.mkdtemp()
dbp = os.path.join(tmp, "rph.sqlite")
con = sqlite3.connect(dbp)
con.executescript("""
create table events(id integer, name text, start text, starting int, n_regs int, store text, city text, state text,
  country text, fetch_status text, is_test int, store_id int, online int);
create table registrations(event_id int, user_id int, handle text, w int, l int, d int, place int);
""")
# 1 and 2 qualify (a DLC, a 70-player event); 3 is a 10-player weekly (never qualifies)
for i, (name, n) in enumerate([("Disney Lorcana Challenge - Chicago", 40), ("Friday Night Big One", 70), ("Weekly Play", 10)], 1):
    con.execute("insert into events values (?,?,?,?,?,?,?,?,?,?,0,5,0)", (i, name, "2026-01-01", n, n, "S", "C", "IL", "US", "ok"))
    con.execute("insert into registrations values (?,?,?,?,?,?,?)", (i, 100 + i, "h" + str(i), 3, 1, 0, 1))
con.commit(); con.close()

state = {"published": None, "upserts": [], "deleted": []}
M.published_events = lambda: state["published"]
M.post = lambda table, rows, on_conflict, chunk: state["upserts"].append((table, len(rows)))
M.delete_events = lambda ids: state["deleted"].append(list(ids))
M.refresh_season_elo = lambda: state.update(elo=(len(state["upserts"]), len(state["deleted"])))  # what was done before it


def run(*args, published=None):
    state.update(published=published, upserts=[], deleted=[], elo=None)
    out, code = io.StringIO(), 0
    try:
        with contextlib.redirect_stdout(out):
            M.main(["--db", dbp, *args])
    except SystemExit as e:
        code = e.code if isinstance(e.code, int) else 1
        out.write(str(e.code))
    return out.getvalue(), code


def pub(*ids):
    return {i: {"id": i, "name": f"E{i}", "start_date": "2026-01-01", "tier": "major"} for i in ids}


out, code = run(published=pub(1, 2, 3, 4))
ok("dry run lists the stale events", ("would delete: 3 " in out and "would delete: 4 " in out and "2 outside" in out), True)
ok("dry run does not list a selected event", "would delete: 1 " in out or "would delete: 2 " in out, False)
ok("dry run writes and deletes nothing", (state["upserts"], state["deleted"], state["elo"], code), ([], [], None, 0))

out, code = run("--commit", published=pub(1, 2, 3, 4))
ok("--commit alone upserts and does NOT delete", (len(state["upserts"]) == 4, state["deleted"]), (True, []))
ok("--commit alone says the stale events remain", "2 stale event(s) left published" in out, True)

out, code = run("--commit", "--prune", published=pub(1, 2, 3, 4))
ok("--commit --prune deletes exactly the stale ids", state["deleted"], [[3, 4]])
ok("the upsert came first", len(state["upserts"]), 4)
ok("season ratings are worked out last", state["elo"], (4, 1))

out, code = run("--commit", "--prune", published=pub(1, 2))
ok("nothing stale: nothing deleted", state["deleted"], [])

out, code = run("--prune")
ok("--prune without --commit is refused", (code != 0, state["upserts"], state["deleted"]), (True, [], []))

out, code = run("--commit", "--prune", published=None)
ok("no way to read the table: upsert only, nothing deleted", (len(state["upserts"]), state["deleted"], "skipped" in out), (4, [], True))

big = pub(*range(1, 11))  # 10 published vs a selection of 2: under half
out, code = run(published=big)
ok("dry run flags a refusal", "[REFUSED]" in out and code == 0, True)
out, code = run("--commit", "--prune", published=big)
ok("a truncated-looking selection refuses to prune, before writing anything", (code != 0, state["upserts"], state["deleted"]), (True, [], []))
out, code = run("--commit", "--prune", "--prune-force", published=big)
ok("--prune-force overrides", (code, state["deleted"]), (0, [list(range(3, 11))]))

ok("plan_prune: equal sets", M.plan_prune(pub(1, 2), {1, 2}), ([], None))

# collect_matches: a pairing listed twice in one round is published once when the copies agree,
# and not at all when they disagree (an upsert batch can't hold one key twice).
cdb = os.path.join(tmp, "rph_circuit.sqlite")
c2 = sqlite3.connect(cdb)
c2.execute("create table matches(event_id integer, g integer, tbl integer, a integer, b integer, a_pair text, b_pair text, res text)")
c2.executemany("insert into matches values (?,?,?,?,?,?,?,?)", [
    (1, 1, 7, 10, 20, "", "", "d"), (1, 1, 8, 10, 20, "", "", "d"),        # same result twice
    (1, 2, 3, 10, 30, "", "", "a"), (1, 2, None, 10, 30, "", "", "b"),     # contradicting copies
    (1, 3, 1, 10, 40, "", "", "a"), (9, 1, 1, 10, 50, "", "", "a"),        # normal; unselected event
])
c2.commit(); c2.close()
got = sorted((m["round"], m["a"], m["b"], m["res"]) for m in M.collect_matches(cdb, {1}))
ok("collect_matches: agreeing duplicates once, conflicting dropped, unselected skipped", got, [(1, 10, 20, "d"), (3, 10, 40, "a")])

# collect_homes: most events at a store in the last year, three or more, big and online events left out.
from datetime import date
hdb = os.path.join(tmp, "homes.sqlite")
c3 = sqlite3.connect(hdb)
c3.executescript("""
create table events(id integer, name text, start text, starting int, n_regs int, fetch_status text, is_test int, store_id int, online int);
create table registrations(event_id int, user_id int, w int, l int, d int);
""")
n = 0
def played(uid, store, days, name="Weekly Play", size=10, online=0, w=1):
    global n
    for d in days:
        n += 1
        c3.execute("insert into events values (?,?,?,?,?,'ok',0,?,?)", (n, name, d + "T18:00:00+00:00", size, size, store, online))
        c3.execute("insert into registrations values (?,?,?,0,0)", (n, uid, w))
D = lambda m, k: [f"2026-{m:02}-{i:02}" for i in range(1, k + 1)]
played(1, 50, D(5, 3)); played(1, 60, D(6, 2)); played(1, 60, D(7, 1), "Hyperia City Set Championship"); played(1, 60, D(8, 1))   # 4 at 60 beats 3 at 50
played(2, 50, D(5, 2))                                                            # too few
played(3, 50, D(5, 3)); played(3, 60, D(6, 3))                                    # a tie: the latest visit
played(4, 50, D(5, 3)); played(4, 60, D(6, 5), "Disney Lorcana Challenge - Chicago", 900); played(4, 70, D(7, 5), online=1)
played(5, 50, ["2025-01-01", "2025-01-02", "2025-01-03"]); played(6, 50, D(5, 3), w=0)  # too long ago; never played
played(7, 50, D(5, 3))                                                            # no page
c3.commit(); c3.close()
ok("collect_homes", sorted((h["uid"], h["store_id"], h["events"]) for h in M.collect_homes(hdb, {1, 2, 3, 4, 5, 6}, date(2026, 12, 30))),
   [(1, 60, 4), (3, 60, 3), (4, 50, 3)])

# true_place: Set Championship places against the event's own top cut.
T = lambda cut, winner, places: {u: M.true_place(u, p, cut, winner, places.get(winner)) for u, p in places.items()}
P = {1: 1, 2: 2, 3: 3, 4: 4}
ok("true_place: no cut, or the final agrees: untouched", (T(0, None, P), T(2, 1, P), T(2, None, P)), (P, P, P))
ok("true_place: the final's winner moves up, those above move down", T(2, 3, P), {1: 2, 2: 3, 3: 1, 4: 4})
ok("true_place: a cut never entered leaves no places", T(1, None, P), {1: None, 2: None, 3: None, 4: None})

H = lambda *hs: [r["handle"] for r in M.hide_emails([{"uid": u, "handle": h} for u, h in hs])]
ok("hide_emails: another of their names, else Player", H((1, "a.b@example.com"), (1, "Pat"), (2, "c@example.org D"), (3, "Bo@home"), (4, None)), ["Pat", "Pat", "Player", "Bo@home", None])

print("FAILED" if fails else "ok")
sys.exit(1 if fails else 0)
