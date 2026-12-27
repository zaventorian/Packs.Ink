"""What each Set Championship's top cut says about its winner, kept beside the local RPH archive.

    python scripts/elo/read_cuts.py [--workers 12]

RPH ranks a finished event even when the store never entered its top cut, and then "1st place" is only
whoever led the Swiss. build_store_stats.py needs to tell the two apart, by the event page's own rule
(champion / settlePlaces in live/engine.mjs). Writes cuts(event_id, cut, winner, players, at) to
rph_circuit.sqlite:
    cut 0 = no top cut   1 = a top cut with no matches   2 = a top cut that was played
    winner = who won the final, when the last cut round is one decided match
    players = everyone seen in the cut, as JSON
Resumes: an event is read once, except that an empty cut is asked again for three weeks.
"""
from __future__ import annotations
import argparse, datetime, json, sqlite3, sys, time, urllib.error, urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_store_stats import DEFAULT_DB, is_set_champ  # noqa: E402

API = "https://api.ravensburgerplay.com/api/v2"
AGAIN_DAYS = 21


def get(url):
    for n in range(5):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0", "Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=40) as r:
                return json.loads(r.read())
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return {}
            if e.code in (401, 403):
                return None
            time.sleep(15 * (n + 1) if e.code == 429 else 2 + 3 * n)
        except Exception:
            time.sleep(2 + 3 * n)
    return None


def side(rel):
    return (rel.get("player") or {}).get("id") or ((rel.get("user_event_status") or {}).get("user") or {}).get("id")


def seats(m):
    """-> (a, b, winner) of one RPH match; winner is None when it wasn't decided."""
    rel = sorted(m.get("player_match_relationships") or [], key=lambda x: x.get("player_order") or 0)
    a, b = (side(rel[i]) if len(rel) > i else None for i in (0, 1))
    decided = m.get("status") == "COMPLETE" and not m.get("match_is_bye") and m.get("winning_player") in (a, b)
    return a, b, m.get("winning_player") if decided else None


def judge(rounds):
    """rounds = the cut's rounds in order, each a list of (a, b, winner). -> (cut, winner, players)"""
    players = sorted({p for r in rounds for m in r for p in m[:2] if p})
    if not players:
        return 1, None, []
    last = [m for m in rounds[-1] if m[0] or m[1]]       # one match alone = the final; a second one, or a bye, = a semifinal
    won = last[0][2] if len(last) == 1 and last[0][0] and last[0][1] else None
    if any(won in m[:2] and m[2] and m[2] != won for r in rounds[:-1] for m in r):
        won = None                                       # already out of the cut: a third-place match, or a stand-in
    return 2, won, players


def read(eid, kept):
    """One event -> (cut, winner, players), or None to ask again next time. `kept` = its crawled matches by round."""
    e = get(f"{API}/events/{eid}/")
    if not e or e.get("display_status") != "complete":
        return None
    n, cut, has = 0, [], False
    for ph in sorted(e.get("tournament_phases") or [], key=lambda p: p.get("order_in_phases") or 0):
        is_cut = ph.get("round_type") != "SWISS"
        has = has or is_cut
        for r in sorted(ph.get("rounds") or [], key=lambda r: r.get("round_number") or 0):
            n += 1
            if is_cut:
                cut.append((n, r["id"]))
    if not has:
        return 0, None, []
    if kept is not None:
        return judge([kept.get(g, []) for g, _ in cut])
    rounds = []
    for _, rid in cut:
        d = get(f"{API}/tournament-rounds/{rid}/matches/paginated/?page_size=100&page=1")
        if d is None:                        # (a round RPH no longer has answers 404: nothing in it)
            return None
        rounds.append([seats(m) for m in d.get("results") or []])
    return judge(rounds)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", default=DEFAULT_DB)
    ap.add_argument("--workers", type=int, default=12)
    a = ap.parse_args()
    con = sqlite3.connect(f"file:{Path(a.db).as_posix()}?mode=ro", uri=True, timeout=60)
    out = sqlite3.connect(Path(a.db).with_name("rph_circuit.sqlite"), timeout=60)
    out.execute("CREATE TABLE IF NOT EXISTS cuts(event_id INTEGER PRIMARY KEY, cut INTEGER, winner INTEGER, players TEXT, at TEXT)")
    since = (datetime.date.today() - datetime.timedelta(days=AGAIN_DAYS)).isoformat()
    evs = con.execute("""SELECT id,name,start FROM events WHERE is_test=0 AND display_status='complete' AND start>='2025-05'
        AND id IN (SELECT event_id FROM registrations WHERE place=1) ORDER BY start""").fetchall()
    known = dict(out.execute("SELECT event_id,cut FROM cuts"))
    todo = [e for e, name, start in evs if is_set_champ(name) and (e not in known or (known[e] == 1 and start >= since))]
    crawled = {r[0] for r in out.execute("SELECT event_id FROM crawled")}
    kept = {e: {} for e in todo if e in crawled}
    for e, g, x, y, res in out.execute("SELECT event_id,g,a,b,res FROM matches"):
        if e in kept:
            kept[e].setdefault(g, []).append((x, y, x if res == "a" else y if res == "b" else None))
    # A recent empty cut may have been filled in since it was crawled: ask RPH, not the crawl.
    kept = {e: m for e, m in kept.items() if e not in known}
    print(f"top cuts: {len(todo)} Set Championships to read", flush=True)
    t, missed = time.time(), 0
    with ThreadPoolExecutor(a.workers) as pool:
        for n, (eid, r) in enumerate(zip(todo, pool.map(lambda i: read(i, kept.get(i)), todo)), 1):
            if r is None:
                missed += 1
            else:
                out.execute("INSERT OR REPLACE INTO cuts VALUES(?,?,?,?,?)", (eid, r[0], r[1], json.dumps(r[2]), datetime.date.today().isoformat()))
            if n % 1000 == 0:
                out.commit()
                print(f"  {n}/{len(todo)}  {(time.time() - t) / 60:.1f} min", flush=True)
    out.commit()
    c = dict(out.execute("SELECT cut,count(*) FROM cuts GROUP BY 1"))
    print(f"top cuts: {c.get(0, 0)} events without one, {c.get(2, 0)} played, {c.get(1, 0)} never entered; {missed} unreadable, asked again next run")


if __name__ == "__main__":
    main()
