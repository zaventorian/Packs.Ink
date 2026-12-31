"""Load competitive RPH events + results into rph_events / rph_results (supabase/213).

    python scripts/load_rph_profiles.py             # dry run: counts + 3 masked sample rows, writes nothing
    python scripts/load_rph_profiles.py --commit    # upsert into Supabase (service key from scripts/.env)
    python scripts/load_rph_profiles.py --commit --prune   # ...and delete published events that no longer qualify

Source: the local RPH database (Duels/meta/rph_db/rph.sqlite, override with --db or $RPH_DB).
It is person-level data: this script only ever sends rows that pass the privacy filter in
live/profile_tier.json (Challenges/DLC, CCQ, championships, Worlds, or >= 64 players) and never
reads or sends account_name. Re-running is safe (merge-duplicates upsert). The upsert never
deletes. An event that later falls out of the rules stays published, so every run (with the key in
scripts/.env) LISTS the published events outside the current selection, and `--commit --prune`
deletes them (rph_results / rph_matches go with them, ON DELETE CASCADE) after the upsert succeeds.
A selection under half the size of what is published is refused (a truncated source database
would otherwise wipe the table); `--prune-force` overrides.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sqlite3
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

try:
    from dotenv import load_dotenv
    load_dotenv(Path(__file__).resolve().parent / ".env")
except Exception:
    pass
try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass

SUPABASE_URL = os.environ.get("SUPABASE_URL", "").rstrip("/")
SERVICE_KEY = os.environ.get("SUPABASE_SERVICE_KEY", "")
DEFAULT_DB = r"C:\Users\zaven\Desktop\Duels\meta\rph_db\rph.sqlite"

RULES = json.loads((Path(__file__).resolve().parent.parent / "live" / "profile_tier.json").read_text(encoding="utf-8"))
_EXCLUDE = re.compile(RULES["exclude"], re.I)
_TIERS = [(t["tier"], re.compile(t["pattern"], re.I), t.get("min", RULES["min_players_named"])) for t in RULES["tiers"]]


def tier_of(name, players, eid=None):
    """Tier string, or None when the event is not competitive. Same rule as live/profiles_local.mjs
    tierOf() and the SQL rph_event_tier()."""
    if eid is not None and str(eid) in RULES.get("ids", {}):
        return RULES["ids"][str(eid)]
    name = name or ""
    # The first tier whose pattern matches decides; below its floor the event is not named.
    if not _EXCLUDE.search(name):
        for tier, rx, floor in _TIERS:
            if rx.search(name):
                if (players or 0) >= floor:
                    return tier
                break
    return RULES["fallback_tier"] if (players or 0) >= RULES["min_players"] else None


# Only events that have started (by today): an upcoming registration is not a result, and
# publishing it would say where someone will be. Also drops RPH's impossible dates (year 2569).
FUTURE_CUTOFF = (date.today() + timedelta(days=1)).isoformat()


PAIR_RE = re.compile(r"^[a-z]+-[a-z]+$")
EMAIL_RE = re.compile(r"[^\s@]+@[^\s@]+\.[a-z]{2,}", re.I)


def hide_emails(results):
    """A few players registered with an email address as their name: publish another of their names, else "Player"."""
    known = {r["uid"]: r["handle"] for r in results if r["handle"] and not EMAIL_RE.search(r["handle"])}
    for r in results:
        if EMAIL_RE.search(r["handle"] or ""):
            r["handle"] = known.get(r["uid"], "Player")
    return results


def load_pairs(circuit_path):
    """(event_id, uid) -> ink pair, from live/tools/crawl_circuit.mjs's rph_circuit.sqlite (optional).

    Both kinds: pairs the player's opponents saw (src 'match') and, at events that hid pairs, the
    inks of their submitted deck (src 'deck'; 200/200 against shown pairs at Tampa ME1).
    Publishing the deck-read ones too was Zaven's call (12/21).
    """
    if not circuit_path or not Path(circuit_path).exists():
        return {}
    con = sqlite3.connect(f"file:{circuit_path}?mode=ro", uri=True)
    try:
        return {(e, u): p for e, u, p in con.execute("select event_id, user_id, pair from pairs where pair <> ''") if PAIR_RE.match(p or "")}
    finally:
        con.close()


def load_elo(circuit_path):
    """(event_id, uid) -> (before, after): eLorcana Elo, from scripts/link_elorcana_elo.py (optional)."""
    if not circuit_path or not Path(circuit_path).exists():
        return {}
    con = sqlite3.connect(f"file:{circuit_path}?mode=ro", uri=True)
    try:
        if not con.execute("select 1 from sqlite_master where name='elo'").fetchone():
            return {}
        return {(e, u): (b, a) for e, u, b, a in con.execute("select event_id, user_id, before, after from elo")}
    finally:
        con.close()


def load_final_places(db_path):
    """{event id: {source, cut, places: {uid: [place, w, l, d]}}} from scripts/link_elorcana_elo.py (optional)."""
    p = Path(db_path).with_name("final_places.json")
    return {int(e): {**f, "places": {int(u): r for u, r in f["places"].items()}}
            for e, f in (json.loads(p.read_text(encoding="utf-8")) if p.exists() else {}).items()}


def load_cuts(circuit_path):
    """{Set Championship id: (cut, winner)} from scripts/elo/read_cuts.py (optional)."""
    if not Path(circuit_path).exists():
        return {}
    con = sqlite3.connect(f"file:{circuit_path}?mode=ro", uri=True)
    try:
        return {e: (cut, w) for e, cut, w in con.execute("select event_id, cut, winner from cuts")}
    except sqlite3.OperationalError:            # never read yet
        return {}
    finally:
        con.close()


def true_place(uid, place, cut, winner, won_at):
    """The Play Hub's place, unless its own top cut says otherwise: no places when the cut was never entered
    (they are the Swiss order), and the final's winner first (won_at = where it put them)."""
    if cut == 1:
        return None
    if not winner or won_at == 1:
        return place
    return 1 if uid == winner else place + 1 if place and (not won_at or place < won_at) else place


def collect(db_path, circuit_path=None):
    """-> (events, results): lists of dicts ready for upsert."""
    side = circuit_path if circuit_path is not None else str(Path(db_path).with_name("rph_circuit.sqlite"))
    pairs, elo, fixes, cuts = load_pairs(side), load_elo(side), load_final_places(db_path), load_cuts(side)
    con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    ids = ",".join(str(int(i)) for i in RULES["test_store_ids"])
    events, results = [], []
    rows = con.execute(
        "select id,name,start,starting,n_regs,store,city,state,country from events "
        f"where fetch_status='ok' and coalesce(is_test,0)=0 and coalesce(store_id,-1) not in ({ids}) "
        "and start is not null and start < ? order by id", (FUTURE_CUTOFF,)).fetchall()
    for id_, name, start, starting, n_regs, store, city, state, country in rows:
        if name in RULES["test_names"]:
            continue
        players = starting or n_regs or 0
        tier = tier_of(name, players, id_)
        if not tier:
            continue
        regs = con.execute(
            "select user_id,handle,w,l,d,place from registrations where event_id=? and user_id is not null", (id_,)).fetchall()
        # Nobody played (a deck-submission shell, a not-yet-run event): not a result.
        if not any((w or 0) + (l or 0) + (d or 0) > 0 or place for _, _, w, l, d, place in regs):
            continue
        fix = fixes.get(id_, {})
        events.append({"id": id_, "name": name or "(unnamed event)", "start_date": start[:10], "store_name": store, "city": city,
                       "state": state, "country": country, "players": players, "tier": tier,
                       "final_from": fix.get("source"), "final_cut": fix.get("cut")})
        cut, winner = cuts.get(id_, (0, None)) if tier == "setchamp" else (0, None)
        won_at = next((r[5] for r in regs if r[0] == winner), None)
        for uid, handle, w, l, d, place in regs:
            place = true_place(uid, place, cut, winner, won_at)
            place, w, l, d = fix.get("places", {}).get(uid, (place, w, l, d))
            # every row carries the same keys (PostgREST bulk upsert, PGRST102)
            results.append({"event_id": id_, "uid": uid, "handle": handle, "w": w or 0, "l": l or 0, "d": d or 0,
                            "place": place if place else None, "pair": pairs.get((id_, uid)),
                            "elo_before": (elo.get((id_, uid)) or (None, None))[0],
                            "elo_after": (elo.get((id_, uid)) or (None, None))[1]})
    con.close()
    return events, hide_emails(results)


HOME_MIN = 3       # events at the store
HOME_DAYS = 365


def collect_homes(db_path, uids, today=None):
    """The store each published player played at most in the last year (rph_home_stores, supabase/234).
    Weeklies and Set Championships count; circuit and other big events don't (people travel to those),
    nor do online ones. Under HOME_MIN events there is no home store; a tie goes to the latest visit."""
    today = today or date.today()
    ids = ",".join(str(int(i)) for i in RULES["test_store_ids"])
    con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    seen = {}
    for uid, store, name, players, eid, day in con.execute(
            "select r.user_id,e.store_id,e.name,coalesce(e.starting,e.n_regs,0),e.id,substr(e.start,1,10) "
            "from registrations r join events e on e.id=r.event_id "
            f"where e.fetch_status='ok' and coalesce(e.is_test,0)=0 and coalesce(e.online,0)=0 and e.store_id is not null and e.store_id not in ({ids}) "
            "and e.start>=? and e.start<? and coalesce(r.w,0)+coalesce(r.l,0)+coalesce(r.d,0)>0",
            ((today - timedelta(days=HOME_DAYS)).isoformat(), (today + timedelta(days=1)).isoformat())):
        if uid not in uids or name in RULES["test_names"] or tier_of(name, players, eid) not in (None, "setchamp"):
            continue
        n, last = seen.setdefault(uid, {}).get(store, (0, ""))
        seen[uid][store] = (n + 1, max(last, day))
    con.close()
    out = []
    for uid, stores in seen.items():
        (n, _), store = max((v, k) for k, v in stores.items())
        if n >= HOME_MIN:
            out.append({"uid": uid, "store_id": store, "events": n})
    return out


def collect_matches(circuit_path, event_ids):
    """Finished matches at published events (rph_matches; byes and unpaired rows are not stored)."""
    if not circuit_path or not Path(circuit_path).exists():
        return []
    con = sqlite3.connect(f"file:{circuit_path}?mode=ro", uri=True)
    try:
        rows = con.execute("select event_id, g, a, b, res from matches where a is not null and b is not null "
                           "and a <> b and res in ('a','b','d','i','x')").fetchall()
    finally:
        con.close()
    # The Play Hub sometimes lists one pairing twice in a round (two tables, or a row without one).
    # One upsert batch cannot hold a key twice, so keep one copy when the copies agree and drop the
    # match when they disagree (no way to tell which result is real): 12 keys / 3 dropped on 12/21.
    by_key = {}
    for e, g, a, b, r in rows:
        if e in event_ids:
            by_key.setdefault((e, g, a, b), set()).add(r)
    return [{"event_id": e, "round": g, "a": a, "b": b, "res": next(iter(rs))}
            for (e, g, a, b), rs in by_key.items() if len(rs) == 1]


def mask(h):
    h = h or ""
    return (h[:1] + "***") if h else ""


def post(table, rows, on_conflict, chunk):
    if not (SUPABASE_URL and SERVICE_KEY):
        raise SystemExit("SUPABASE_URL / SUPABASE_SERVICE_KEY not set (scripts/.env)")
    endpoint = f"{SUPABASE_URL}/rest/v1/{table}?on_conflict={on_conflict}"
    headers = {"apikey": SERVICE_KEY, "Authorization": f"Bearer {SERVICE_KEY}", "Content-Type": "application/json",
               "Prefer": "resolution=merge-duplicates,return=minimal"}
    done = 0
    for i in range(0, len(rows), chunk):
        body = json.dumps(rows[i:i + chunk]).encode()
        for attempt in range(5):
            try:
                req = urllib.request.Request(endpoint, data=body, headers=headers, method="POST")
                with urllib.request.urlopen(req, timeout=60) as r:
                    r.read()
                break
            except urllib.error.HTTPError as e:
                msg = e.read().decode("utf-8", "ignore")[:400]
                # 5xx = the gateway, re-sending is safe (merge upsert); 4xx = the payload, fails every time.
                if e.code < 500 or attempt == 4:
                    raise SystemExit(f"{table} upsert failed [{e.code}]: {msg}")
                print(f"\n  ! {e.code}, retrying ({attempt + 1}/4): {msg[:120]}")
                time.sleep(1.5 * (attempt + 1))
            except Exception as e:
                if attempt == 4:
                    raise SystemExit(f"{table} batch failed after retries: {e}")
                time.sleep(1.5 * (attempt + 1))
        done += min(chunk, len(rows) - i)
        sys.stdout.write(f"\r  {table}: {done}/{len(rows)}")
        sys.stdout.flush()
    print()


def _rest(method, path, headers=None, timeout=60):
    h = {"apikey": SERVICE_KEY, "Authorization": f"Bearer {SERVICE_KEY}", **(headers or {})}
    req = urllib.request.Request(f"{SUPABASE_URL}/rest/v1/{path}", headers=h, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read() or b"null")


def refresh_season_elo():
    """The standings' ratings, worked out again from the matches just loaded (supabase/225)."""
    for attempt in range(3):
        try:
            return _rest("POST", "rpc/refresh_season_elo", {"Content-Type": "application/json"}, timeout=150)
        except Exception as e:
            if attempt == 2:
                raise SystemExit(f"results are loaded, but refresh_season_elo failed: the standings still show the last ratings ({e})")
            time.sleep(5)


def published_events():
    """{id: row} of the events in the database, or None when they cannot be read (no key, 213 not applied)."""
    if not (SUPABASE_URL and SERVICE_KEY):
        return None
    out, offset = {}, 0
    try:
        while True:
            rows = _rest("GET", f"rph_events?select=id,name,start_date,tier&order=id&limit=1000&offset={offset}")
            out.update({r["id"]: r for r in rows})
            if len(rows) < 1000:
                return out
            offset += 1000
    except urllib.error.HTTPError as e:
        if e.code == 404:  # PGRST205: the table is not there (213 not applied)
            return None
        raise SystemExit(f"reading rph_events failed [{e.code}]: {e.read().decode('utf-8', 'ignore')[:300]}")


def delete_events(ids):
    for i in range(0, len(ids), 200):
        _rest("DELETE", "rph_events?id=in.(" + ",".join(str(int(x)) for x in ids[i:i + 200]) + ")", {"Prefer": "return=minimal"})


def plan_prune(published, selected_ids, force=False):
    """-> (stale ids, refusal or None). Stale = published but no longer selected."""
    stale = sorted(set(published) - set(selected_ids))
    if stale and not force and len(selected_ids) * 2 < len(published):
        return stale, (f"refusing to prune: the selection ({len(selected_ids)} events) is under half of what is "
                       f"published ({len(published)}); is the source database truncated? --prune-force overrides")
    return stale, None


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--db", default=os.environ.get("RPH_DB") or DEFAULT_DB)
    ap.add_argument("--commit", action="store_true", help="upsert into Supabase (default is a dry run)")
    ap.add_argument("--prune", action="store_true", help="with --commit: delete published events outside the current selection")
    ap.add_argument("--prune-force", action="store_true", help="prune even when the selection is under half of what is published")
    args = ap.parse_args(argv)
    if args.prune and not args.commit:
        raise SystemExit("--prune only acts together with --commit (a dry run lists what would go)")
    if not Path(args.db).exists():
        raise SystemExit(f"RPH database not found: {args.db}")
    events, results = collect(args.db)
    matches = collect_matches(str(Path(args.db).with_name("rph_circuit.sqlite")), {e["id"] for e in events})
    uids = {r["uid"] for r in results}
    players = len(uids)
    homes = collect_homes(args.db, uids)
    by_tier = {}
    for e in events:
        by_tier[e["tier"]] = by_tier.get(e["tier"], 0) + 1
    print(f"events={len(events)} results={len(results)} players={players} tiers={by_tier} "
          f"with_pair={sum(1 for r in results if r['pair'])} with_elo={sum(1 for r in results if r['elo_after'] is not None)} "
          f"matches={len(matches)} home_stores={len(homes)}")
    for r in results[:: max(1, len(results) // 3)][:3]:
        print("  sample:", {**r, "handle": mask(r["handle"])})
    published = published_events()
    stale, refusal = [], None
    if published is None:
        print("prune check: skipped (no service key, or the tables are not applied yet)")
    else:
        stale, refusal = plan_prune(published, {e["id"] for e in events}, args.prune_force)
        print(f"prune check: {len(published)} published, {len(stale)} outside the current selection" + (" [REFUSED]" if refusal else ""))
        for i in stale[:15]:
            r = published[i]
            print(f"  would delete: {i} {r.get('start_date')} {r.get('tier')} {r.get('name')!r}")
        if len(stale) > 15:
            print(f"  ... and {len(stale) - 15} more")
        if refusal:
            print("  " + refusal)
    if not args.commit:
        print("dry run: nothing written (pass --commit to upsert" + ("; --prune to delete the events listed" if stale else "") + ")")
        return
    if args.prune and refusal:
        raise SystemExit(refusal)
    post("rph_events", events, "id", 500)
    post("rph_results", results, "event_id,uid", 1000)
    post("rph_matches", matches, "event_id,round,a,b", 2000)
    stamp = datetime.now(timezone.utc).isoformat()
    post("rph_home_stores", [{**h, "updated_at": stamp} for h in homes], "uid", 1000)
    if homes:  # whoever no longer has one
        _rest("DELETE", "rph_home_stores?updated_at=lt." + urllib.parse.quote(stamp), {"Prefer": "return=minimal"})
    if args.prune and stale:
        delete_events(stale)
        print(f"pruned {len(stale)} event(s)")
    elif stale:
        print(f"{len(stale)} stale event(s) left published (pass --prune to delete)")
    print(f"season elo: {refresh_season_elo()}")
    print("committed")


if __name__ == "__main__":
    main()
