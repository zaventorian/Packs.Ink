"""Roll every Ravensburger Play store up into public.rph_store_stats (supabase/227).

    python scripts/elo/build_store_stats.py            # dry run: totals and a sample, writes nothing
    python scripts/elo/build_store_stats.py --commit   # upsert, then drop stores no longer in the set
    python scripts/elo/build_store_stats.py --json out.json

Source: the local RPH archive (Duels/meta/rph_db/rph.sqlite, override with --db or $RPH_DB).
It holds who played where, so it stays on this machine; only per-store totals leave it.
It also holds UNLISTED events (rph_db.py sweep), which no RPH list or store feed returns.

The counting rules are the Store Status tab's own:
  * played = a final standing or any recorded match. If nobody at an event has either, the
    store never entered results, and its COMPLETE registrations count instead (`reg`).
  * tickets = one per person per event; fans = distinct people over the window (a union).
  * a canceled event counts only if it has results; an event counts once it has started.
  * a hidden event nobody signed up for doesn't count: nothing shows it ran.
  * a prerelease is RPH's PRERELEASE type, or a title that says so near a release. French and
    Spanish shops mostly file theirs as LOCALS ("Avant-Première"), 1,300+ of them since May 2025.
  * a store is its RPH store_id, never its name.
Dates are the store's local dates, so an Oct 31 evening event is October everywhere.
"""
from __future__ import annotations
import argparse, collections, datetime, json, os, re, sqlite3, sys, time, urllib.error, urllib.request
from pathlib import Path
from zoneinfo import ZoneInfo

try:
    from dotenv import load_dotenv
    load_dotenv(Path(__file__).resolve().parents[1] / ".env")
except ImportError:
    pass
try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass

SUPABASE_URL = os.environ.get("SUPABASE_URL", "").rstrip("/")
SERVICE_KEY = os.environ.get("SUPABASE_SERVICE_KEY", "")
DEFAULT_DB = os.environ.get("RPH_DB") or r"C:\Users\zaven\Desktop\Duels\meta\rph_db\rph.sqlite"

PRO_START, PRO_END = "2026-09-01", "2026-11-01"      # local dates, end exclusive
PRO_PRE = ("2026-10-01", "2026-12-01")               # when a prerelease can only be Hyperia City's
PRE_LEAD_DAYS = 10                                    # a prerelease runs this long before its set, at most
PRE_TITLE = re.compile(r"\bpre[\s\-.]?rel|\bavant[\s\-]*premi|\bpr[eé][\s\-]?lan[cç]amento|\bpresentaci[oó]n"
                       r"|\bvorab|\bprelancio|\banteprima|プレリ|先行", re.I)
PRE_TITLE_DAYS = 28                                   # a title only counts this soon after a release
WINDOW_SETS = 4
TEST_STORES = {2}                                     # Ravensburger HQ
TEST_NAME = re.compile(r"\btest(ing)? store\b", re.I)
US_STATE = re.compile(r",\s*([A-Z]{2})\s+\d{5}")


def rest(path, method="GET", body=None, extra=None):
    h = {"apikey": SERVICE_KEY, "Authorization": f"Bearer {SERVICE_KEY}", "Content-Type": "application/json", **(extra or {})}
    for attempt in range(5):
        try:
            req = urllib.request.Request(f"{SUPABASE_URL}/rest/v1/{path}", headers=h, method=method,
                                         data=None if body is None else json.dumps(body).encode())
            with urllib.request.urlopen(req, timeout=90) as r:
                return r.headers, json.loads(r.read().decode() or "[]")
        except urllib.error.HTTPError as e:
            raise SystemExit(f"{method} {path.split('?')[0]} failed [{e.code}]: {e.read().decode('utf-8', 'ignore')[:300]}")
        except Exception:
            if attempt == 4:
                raise
            time.sleep(1.5 * (attempt + 1))


def mainline_sets():
    """[(release date, name)] newest first, released only. A booster set's code is a bare number."""
    rows = rest(f"sets?select=name,code,released_at&released_at=lte.{datetime.date.today()}&order=released_at.desc")[1]
    return [(r["released_at"][:10], r["name"]) for r in rows if str(r.get("code") or "").isdigit()]


def set_for(day, sets):
    return next((name for rel, name in sets if rel <= day), sets[-1][1])


def rollup(con, sets, now=None):
    """-> one dict per store with activity in any window. `sets` is newest first."""
    now = now or datetime.datetime.now(datetime.timezone.utc)
    names = [n for _, n in sets]
    l4, c4 = set(names[1:1 + WINDOW_SETS]), set(names[:WINDOW_SETS])
    evs = con.execute("""SELECT id,start,display_status,event_type,store_id,store,city,state,country,
        store_lat,store_lng,address,tz,name FROM events
        WHERE is_test=0 AND store_id IS NOT NULL AND start>='2025-05' AND start<=? ORDER BY start""",
                      (now.isoformat(),)).fetchall()

    tz_votes = collections.defaultdict(collections.Counter)
    for e in evs:
        if e[12]:
            tz_votes[e[4]][e[12]] += 1
    zones = {}

    def local_day(start, sid, lng):
        t = datetime.datetime.fromisoformat(start.replace("Z", "+00:00"))
        if sid not in zones:
            zones[sid] = datetime.timezone(datetime.timedelta(hours=round((lng or 0) / 15)))
            if tz_votes[sid]:
                try:
                    zones[sid] = ZoneInfo(tz_votes[sid].most_common(1)[0][0])
                except Exception:
                    pass
        return t.astimezone(zones[sid]).date()

    played, regs = collections.defaultdict(list), collections.defaultdict(list)
    for eid, uid, status, hit in con.execute("""SELECT event_id,user_id,upper(coalesce(status,'COMPLETE')),
            coalesce(place,0)>0 OR coalesce(w,0)+coalesce(l,0)+coalesce(d,0)>0 FROM registrations"""):
        if hit:
            played[eid].append(uid)
        elif status == "COMPLETE":
            regs[eid].append(uid)

    hidden = {r[0] for r in con.execute("SELECT id FROM probed WHERE status='lorcana'")}   # no list ever returned these
    rel_days = [datetime.date.fromisoformat(rel) for rel, _ in sets]

    def titled_prerelease(title, day):
        return bool(PRE_TITLE.search(title or "")) and any(-PRE_LEAD_DAYS <= (day - r).days < PRE_TITLE_DAYS for r in rel_days)

    stores = {}
    for eid, start, status, etype, sid, name, city, state, country, lat, lng, addr, _, title in evs:
        if sid in TEST_STORES or (status == "canceled" and eid not in played) \
                or (eid in hidden and eid not in played and eid not in regs):
            continue
        day = local_day(start, sid, lng)
        iso = day.isoformat()
        s = stores.setdefault(sid, {"info": {}, "win": {}, "pre": set(), "pro_pre": False})
        for k, v in (("store_name", name), ("city", city), ("state", state), ("country", country),
                     ("latitude", lat), ("longitude", lng)):
            if v not in (None, ""):
                s["info"][k] = v                      # events are oldest first: the newest value wins
        if country == "US" and not state and "state" not in s["info"]:
            m = US_STATE.search(addr or "")
            if m:
                s["info"]["state"] = m.group(1)
        people, reg = (played[eid], 0) if eid in played else (regs.get(eid, []), len(regs.get(eid, [])))
        season = set_for(iso, sets)
        wins = [("s", season)]
        if season in l4:
            wins.append("l4")
        if season in c4:
            wins.append("c4")
        if PRO_START <= iso < PRO_END:
            wins.append("pro")
        for w in wins:
            c = s["win"].setdefault(w, {"events": 0, "fans": set(), "tickets": 0, "reg": 0})
            c["events"] += 1
            c["fans"].update(people)
            c["tickets"] += len(people)
            c["reg"] += reg
        if etype == "PRERELEASE" or titled_prerelease(title, day):
            s["pre"].add(set_for((day + datetime.timedelta(days=PRE_LEAD_DAYS)).isoformat(), sets))
            if PRO_PRE[0] <= iso < PRO_PRE[1]:
                s["pro_pre"] = True

    out, empty = [], {"events": 0, "fans": (), "tickets": 0, "reg": 0}
    for sid, s in sorted(stores.items()):
        i, w = s["info"], s["win"]
        if not i.get("store_name") or TEST_NAME.search(i["store_name"]) or not ({"pro", "l4", "c4"} & set(w)):
            continue
        row = {"store_id": sid, **{k: i.get(k) for k in ("store_name", "city", "state", "country", "latitude", "longitude")}}
        for k in ("pro", "l4", "c4"):
            c = w.get(k, empty)
            row.update({f"{k}_events": c["events"], f"{k}_fans": len(c["fans"]), f"{k}_tickets": c["tickets"], f"{k}_reg": c["reg"]})
        row.update({"pro_pre": s["pro_pre"], "l4_pre": len(s["pre"] & l4), "c4_pre": len(s["pre"] & c4)})
        row["seasons"] = [[n, w[("s", n)]["events"], len(w[("s", n)]["fans"]), w[("s", n)]["tickets"], int(n in s["pre"])]
                          for n in names if ("s", n) in w]
        out.append(row)
    return out


def summary(rows):
    pro = [r for r in rows if r["pro_events"]]
    bars = [r for r in pro if r["pro_events"] >= 8 and r["pro_fans"] >= 8 and r["pro_tickets"] >= 80]
    tier = lambda r, k, n: r[k + "_events"] >= n and r[k + "_fans"] >= n and r[k + "_tickets"] >= n * 10
    print(f"{len(rows)} stores in {len({r['country'] for r in rows})} countries")
    print(f"  Sept-Oct: {len(pro)} active, {len(bars)} clear 8/8/80, {sum(r['pro_pre'] for r in bars)} of those ran the prerelease")
    for k in ("l4", "c4"):
        leg = sum(tier(r, k, 50) for r in rows)
        print(f"  {k}: {leg} Legendary, {sum(tier(r, k, 25) for r in rows) - leg} Standard")


def commit(rows):
    have = int(rest("rph_store_stats?select=store_id&limit=1", extra={"Prefer": "count=exact"})[0]["Content-Range"].split("/")[1])
    if len(rows) < have / 2:
        raise SystemExit(f"refused: {len(rows)} stores to publish, {have} live. The archive looks truncated.")
    stamp = datetime.datetime.now(datetime.timezone.utc).isoformat()
    for i in range(0, len(rows), 500):
        rest("rph_store_stats", "POST", [{**r, "updated_at": stamp} for r in rows[i:i + 500]],
             {"Prefer": "resolution=merge-duplicates,return=minimal"})
    rest(f"rph_store_stats?updated_at=lt.{stamp.replace('+', '%2B')}", "DELETE", extra={"Prefer": "return=minimal"})
    now = rest("rph_store_stats?select=store_id&limit=1", extra={"Prefer": "count=exact"})[0]["Content-Range"].split("/")[1]
    print(f"published: {have} stores before, {now} after")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", default=DEFAULT_DB)
    ap.add_argument("--commit", action="store_true", help="write to Supabase (default: dry run)")
    ap.add_argument("--json", help="also write the rows to this file")
    a = ap.parse_args()
    if not (SUPABASE_URL and SERVICE_KEY):
        raise SystemExit("SUPABASE_URL / SUPABASE_SERVICE_KEY not set (scripts/.env)")
    con = sqlite3.connect(f"file:{Path(a.db).as_posix()}?mode=ro", uri=True, timeout=60)
    rows = rollup(con, mainline_sets())
    summary(rows)
    if a.json:
        Path(a.json).write_text(json.dumps(rows), encoding="utf-8")
    if a.commit:
        commit(rows)
    else:
        print("dry run: nothing written (pass --commit)")


if __name__ == "__main__":
    main()
