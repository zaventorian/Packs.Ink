"""Roll every Ravensburger Play store up into public.rph_store_stats (supabase/227), and what its own
page shows into rph_store_pages / rph_store_champs (supabase/228).

    python scripts/elo/build_store_stats.py            # dry run: totals and a sample, writes nothing
    python scripts/elo/build_store_stats.py --commit   # upsert, then drop stores no longer in the set
    python scripts/elo/build_store_stats.py --json out.json

Source: the local RPH archive (Duels/meta/rph_db/rph.sqlite, override with --db or $RPH_DB).
It holds who played where, so it stays on this machine. Per-store totals and event sizes leave it, and
one name per Set Championship: the winner's public display name.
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
# A Set Championship by its title, in the languages shops use. RPH's template says it outright, but the
# archive doesn't hold it. Against lorcana_events.kind on 2026-12-26: 3,291 of 3,329 caught, 10 extra;
# the English words alone caught 2,987.
SC_SAID = re.compile(r"\bset\s*[-#]?\s*\d*\s*champ|champion?nat\s+(de\s+)?set|tournoi\s+de\s+set|set\s*-?\s*meisterschaft"
                     r"|\b(store|shop)\s*champ|champ\w*\s+(store|shop)\b|campeonato\s+de(l)?\s+(set|tienda)"
                     r"|campionato\s+(di|del)\s+(set|negozio)|店家冠軍|店舗選手権", re.I)
SC_WORD = re.compile(r"\bchampionship|\bchampion?nat|meisterschaft|campeonato|campionato|mistrzostwa", re.I)
SC_SET = re.compile(r"first chapter|floodborn|inklands|ursula|shimmering|azurite|archazia|jafar|fabled|fabuleux|whispers|lueurs"
                    r"|winterspell|givresort|wilds|contrées inconnues|vine|hyp[eé]ria|\b(set|chapitre|chapter|kapitel)\s*#?\s*\d+", re.I)
SC_NOT = re.compile(r"\bworlds?\b|celebration|\basia|europ|regional|national|continental|challenge|\bccq\b|\bdlc\b|practice"
                    r"|prep\b|prépa|preparation|vorbereit|testing|entra[iî]n|training|訓練|\bpre[\s-]*set|\bkids?\b|weekly"
                    r"|league night|second chance|side event|trial|road to|after ?party", re.I)
WINDOW_SETS = 4
TEST_STORES = {2}                                     # Ravensburger HQ
TEST_NAME = re.compile(r"\btest(ing)? store\b", re.I)
US_STATE = re.compile(r",\s*([A-Z]{2})\s+\d{5}")

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from load_rph_profiles import hide_emails, tier_of  # noqa: E402  what Compete already publishes (live/profile_tier.json)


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


def is_set_champ(title):
    t = title or ""
    return bool((SC_SAID.search(t) or (SC_WORD.search(t) and SC_SET.search(t))) and not SC_NOT.search(t))


def set_for(day, sets):
    return next((name for rel, name in sets if rel <= day), sets[-1][1])


def load_cuts(db):
    """What read_cuts.py learned about each Set Championship's top cut: {event: (cut, winner, players)}."""
    con = sqlite3.connect(f"file:{Path(db).with_name('rph_circuit.sqlite').as_posix()}?mode=ro", uri=True, timeout=60)
    return {e: (cut, w, set(json.loads(p))) for e, cut, w, p in con.execute("SELECT event_id,cut,winner,players FROM cuts")}


def winner_of(first, cut):
    """The winner's user id, or None when nobody can say. RPH's 1st place is only the Swiss leader when the
    top cut was never entered, and now and then it contradicts the final. Same rule as the event page."""
    state, won, players = cut or (0, None, ())
    if state == 1:
        return None
    return won or (first if state == 0 or first in players else None)


def rollup(con, sets, now=None, cuts=None):
    """-> (totals, pages, champs): one dict per store with activity in any window, one page row for each,
    and one row per Set Championship winner. `sets` is newest first."""
    now = now or datetime.datetime.now(datetime.timezone.utc)
    names = [n for _, n in sets]
    l4, c4 = set(names[1:1 + WINDOW_SETS]), set(names[:WINDOW_SETS])
    evs = con.execute("""SELECT id,start,display_status,event_type,store_id,store,city,state,country,
        store_lat,store_lng,address,tz,name,fmt,event_status,starting FROM events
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

    first = dict(con.execute("SELECT event_id,user_id FROM registrations WHERE place=1 ORDER BY event_id,user_id DESC"))

    played, regs = collections.defaultdict(list), collections.defaultdict(list)
    for eid, uid, status, hit in con.execute("""SELECT event_id,user_id,upper(coalesce(status,'COMPLETE')),
            coalesce(place,0)>0 OR coalesce(w,0)+coalesce(l,0)+coalesce(d,0)>0 FROM registrations"""):
        if hit:
            played[eid].append(uid)
        elif status == "COMPLETE":
            regs[eid].append(uid)

    # Found by id and not plainly public (SCHEDULED). The sweep also meets public events before the list does.
    hidden = {r[0] for r in con.execute("""SELECT p.id FROM probed p JOIN events e ON e.id=p.id
        WHERE p.status='lorcana' AND coalesce(e.event_status,'')<>'SCHEDULED'""")}
    rel_days = [datetime.date.fromisoformat(rel) for rel, _ in sets]

    def titled_prerelease(title, day):
        return bool(PRE_TITLE.search(title or "")) and any(-PRE_LEAD_DAYS <= (day - r).days < PRE_TITLE_DAYS for r in rel_days)

    stores = {}
    for eid, start, status, etype, sid, name, city, state, country, lat, lng, addr, _, title, fmt, estatus, starting in evs:
        off = status == "canceled" and eid not in played
        if sid in TEST_STORES or (eid in hidden and eid not in played and eid not in regs):
            continue
        day = local_day(start, sid, lng)
        iso = day.isoformat()
        season = set_for(iso, sets)
        sc = is_set_champ(title)
        pre = etype == "PRERELEASE" or titled_prerelease(title, day)
        people, reg = (played[eid], 0) if eid in played else (regs.get(eid, []), len(regs.get(eid, [])))
        s = stores.setdefault(sid, {"info": {}, "win": {}, "pre": set(), "pro_pre": False, "events": [], "champs": []})
        # The store hid an UNLISTED event: no name or link, unless Compete publishes it anyway.
        secret = (estatus == "UNLISTED" or (estatus is None and eid in hidden)) and not sc and not tier_of(title, starting or len(people), eid)
        s["events"].append([None if secret else eid, iso, None if secret else (title or "").strip()[:120],
                            "sc" if sc else "pre" if pre else "", fmt or "", 0 if off else len(people),
                            "canceled" if off else "reg" if reg else "" if people else "empty", season])
        if off:
            continue
        uid = winner_of(first[eid], (cuts or {}).get(eid)) if sc and eid in first and eid in played else None
        who = uid and con.execute("SELECT handle,w,l,d FROM registrations WHERE event_id=? AND user_id=?", (eid, uid)).fetchone()
        if who:
            state, won, _ = (cuts or {}).get(eid) or (0, None, ())
            if state > 1 and not won:
                s["events"][-1][6] = "open"           # a top cut was played, but nobody recorded who won the final
            s["champs"] += hide_emails([{"event_id": eid, "store_id": sid, "uid": uid, "handle": who[0], **dict(zip("wld", (x or 0 for x in who[1:])))}])
        for k, v in (("store_name", name), ("city", city), ("state", state), ("country", country), ("address", addr),
                     ("latitude", lat), ("longitude", lng)):
            if v not in (None, ""):
                s["info"][k] = v                      # events are oldest first: the newest value wins
        if country == "US" and not state and "state" not in s["info"]:
            m = US_STATE.search(addr or "")
            if m:
                s["info"]["state"] = m.group(1)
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
        if pre:
            s["pre"].add(set_for((day + datetime.timedelta(days=PRE_LEAD_DAYS)).isoformat(), sets))
            if PRO_PRE[0] <= iso < PRO_PRE[1]:
                s["pro_pre"] = True

    pages, champs = [], []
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
        pages.append({"store_id": sid, "address": i.get("address"), "events": s["events"][::-1]})
        champs += s["champs"]
    return out, pages, champs


def summary(rows):
    pro = [r for r in rows if r["pro_events"]]
    bars = [r for r in pro if r["pro_events"] >= 8 and r["pro_fans"] >= 8 and r["pro_tickets"] >= 80]
    tier = lambda r, k, n: r[k + "_events"] >= n and r[k + "_fans"] >= n and r[k + "_tickets"] >= n * 10
    print(f"{len(rows)} stores in {len({r['country'] for r in rows})} countries")
    print(f"  Sept-Oct: {len(pro)} active, {len(bars)} clear 8/8/80, {sum(r['pro_pre'] for r in bars)} of those ran the prerelease")
    for k in ("l4", "c4"):
        leg = sum(tier(r, k, 50) for r in rows)
        print(f"  {k}: {leg} Legendary, {sum(tier(r, k, 25) for r in rows) - leg} Standard")


def publish(table, rows, stamp, batch):
    count = lambda: int(rest(f"{table}?select=store_id&limit=1", extra={"Prefer": "count=exact"})[0]["Content-Range"].split("/")[1])
    have = count()
    for i in range(0, len(rows), batch):
        rest(table, "POST", [{**r, "updated_at": stamp} for r in rows[i:i + batch]],
             {"Prefer": "resolution=merge-duplicates,return=minimal"})
    rest(f"{table}?updated_at=lt.{stamp.replace('+', '%2B')}", "DELETE", extra={"Prefer": "return=minimal"})
    print(f"published {table}: {have} rows before, {count()} after")


def commit(rows, pages, champs):
    have = int(rest("rph_store_stats?select=store_id&limit=1", extra={"Prefer": "count=exact"})[0]["Content-Range"].split("/")[1])
    if len(rows) < have / 2:
        raise SystemExit(f"refused: {len(rows)} stores to publish, {have} live. The archive looks truncated.")
    stamp = datetime.datetime.now(datetime.timezone.utc).isoformat()
    publish("rph_store_stats", rows, stamp, 500)       # first: the other two reference it
    publish("rph_store_pages", pages, stamp, 200)
    publish("rph_store_champs", champs, stamp, 1000)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", default=DEFAULT_DB)
    ap.add_argument("--commit", action="store_true", help="write to Supabase (default: dry run)")
    ap.add_argument("--json", help="also write the rows to this file")
    a = ap.parse_args()
    if not (SUPABASE_URL and SERVICE_KEY):
        raise SystemExit("SUPABASE_URL / SUPABASE_SERVICE_KEY not set (scripts/.env)")
    con = sqlite3.connect(f"file:{Path(a.db).as_posix()}?mode=ro", uri=True, timeout=60)
    rows, pages, champs = rollup(con, mainline_sets(), cuts=load_cuts(a.db))
    summary(rows)
    small = {e[0] for p in pages for e in p["events"] if e[3] == "sc" and e[5] < 8}
    print(f"  pages: {sum(len(p['events']) for p in pages):,} events; {len(champs):,} Set Championship winners, "
          f"{sum(c['event_id'] in small for c in champs)} of them at events under 8 players")
    if a.json:
        Path(a.json).write_text(json.dumps({"rows": rows, "pages": pages, "champs": champs}, ensure_ascii=False), encoding="utf-8")
    if a.commit:
        commit(rows, pages, champs)
    else:
        print("dry run: nothing written (pass --commit)")


if __name__ == "__main__":
    main()
