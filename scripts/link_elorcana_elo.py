"""Link eLorcana Elo (elorcana.com, third-party) to RPH players, per event, for profiles.

    python -I scripts/link_elorcana_elo.py [--db rph.sqlite] [--cached]

eLorcana rates the circuit (DLCs, CCQs, championships, Worlds) and publishes each player's Elo
before and after every event, but carries no RPH user ids. So, per event:
  1. map the eLorcana event to its RPH event: Duels/meta/rph_db/elorcana/elo_event_map.json, else
     the RPH event within 2 days whose roster shares the most (name, W-L-D) with it;
  2. link players: same squashed handle and same W-L-D; then, inside one W-L-D group, a unique
     name containment (team tags, renames); then an eLorcana id already linked to an RPH uid
     elsewhere, when that uid is in this event with the same record.
Writes elo(event_id, user_id, elo_id, before, after) into rph_circuit.sqlite beside the archive
(person-level, local; scripts/load_rph_profiles.py publishes before/after per result).
Also writes final_places.json beside the archive: the final places of events whose top cut never
reached the Play Hub (DLC Singapore 2025: three finished cut rounds without one match, so its own
places are the Swiss order). eLorcana has those results. A cut player is matched by name and Swiss
record, else by a name only one player there has, and an event is used only when its whole cut matched.
--cached re-links from the last pull (elorcana/elo_pull_latest.json) without fetching.
"""
import argparse, json, math, re, sqlite3, sys, time, urllib.request
from collections import Counter, defaultdict
from datetime import datetime, timedelta
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
API = "https://api.elorcana.com"
DEFAULT_DB = r"C:\Users\zaven\Desktop\Duels\meta\rph_db\rph.sqlite"


def get(url):
    for attempt in range(5):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (packs.ink elo link)", "Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.loads(r.read())
        except Exception as e:  # noqa: BLE001 - retry anything, then give up loudly
            print("  retry", url[-70:], e)
            time.sleep(3 + attempt * 5)
    raise RuntimeError(url)


def unmojibake(s):
    """eLorcana stores some handles as UTF-8 bytes read as cp1252 ("â–¶" for "▶"): undo that."""
    try:
        return s.encode("cp1252", errors="strict").decode("utf-8", errors="strict")
    except (UnicodeEncodeError, UnicodeDecodeError):
        return s


TAG = re.compile(r"^\s*(\[[^\]]*\]|\([^)]*\)|[A-Za-z0-9]{2,5}\s*[|_]\s*)|\s*(\[[^\]]*\]|\([^)]*\))\s*$")


def squash(s):
    return re.sub(r"[\W_]+", "", (s or "").lower())


def core(s):
    """The name without a leading/trailing team tag ([DSC] x, (OTR) x, FPG_x, IRN | x)."""
    s = s or ""
    for _ in range(2):
        s = TAG.sub("", s)
    return squash(s)


def pull(cache):
    tours = [t for t in get(f"{API}/tournaments") if t.get("source") == "RPH"]
    out = {}
    for t in sorted(tours, key=lambda t: t["date"]):
        rows, page = [], 0
        while True:
            got = get(f"{API}/tournaments/{t['id']}/players?page={page}&size=500")
            rows += got
            if len(got) < 500:
                break
            page += 1
        out[t["code"]] = {"meta": t, "players": [
            {"id": r["player"]["id"], "r": r.get("rank"), "u": unmojibake(r["player"].get("username") or ""),
             "w": (r.get("roundRecord") or {}).get("nbWins") or 0, "l": (r.get("roundRecord") or {}).get("nbLosses") or 0,
             "d": (r.get("roundRecord") or {}).get("nbDraws") or 0,
             "eb": r.get("playerEloBefore"), "ea": r.get("playerEloAfter")} for r in rows]}
        print(f"  {t['date'][:10]} {t['code']:14} {len(rows)} players")
        time.sleep(0.3)
    cache.write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
    return out


def swiss_record(p, cut):
    """A cut player's record before the cut, from their final rank and full record."""
    rounds, r = round(math.log2(cut)), p["r"]
    won = rounds if r == 1 else rounds - math.ceil(math.log2(r))
    return p["w"] - won, p["l"] - (r > 1), p["d"]


def missing_cut(el, cut, regs, linked, who, played=False, tied=()):
    """Final places for an event whose Play Hub places leave the top cut out.

    played = the Play Hub has the cut's matches; then only its places can be wrong (Stockholm Open 3: an
    empty "Grand finals" phase put the finalist 21st), and its records already include the cut.

    tied = the finalists' uids when the Play Hub has no winner for the final (GenCon 2026: opened and closed
    in the same second). It ranks the two itself, so eLorcana's winner counts.

    el = eLorcana players, regs = [(uid, handle, w, l, d, place)], linked / who = elo id -> uid, here / anywhere.
    -> None when the Play Hub already has the winner, else ({uid: [place, w, l, d, elo id]}, [names not matched]).
    """
    top = sorted((p for p in el if p.get("r") and p["r"] <= cut), key=lambda p: p["r"])
    first = next(((u, h) for u, h, *_, place in regs if place == 1), None)
    if not top or not first:
        return None
    won = []
    if played:
        at = {r[0]: r[5] or 0 for r in regs}
        won = [u for u, h, *_ in regs if u in tied and core(h) == core(top[0]["u"])]
        if not any(at.get(linked.get(p["id"]), 0) > cut for p in top) and (not won or won[0] == first[0]):
            return None
    elif linked.get(top[0]["id"]) == first[0] or core(top[0]["u"]) == core(first[1]):
        return None
    out, lost = {}, []
    for p in top:
        rec, c = (p["w"], p["l"], p["d"]) if played else swiss_record(p, cut), core(p["u"])
        same = [(u, h) for u, h, w, l, d, _ in regs if (w or 0, l or 0, d or 0) == rec and u not in out]
        hit = ([u for u, h in same if squash(h) == squash(p["u"])] or [u for u, h in same if len(c) >= 3 and core(h) == c]
               or [u for u, _ in same if u == who.get(p["id"])]
               or [u for u, h in same if len(c) >= 3 and len(core(h)) >= 3 and (c in core(h) or core(h) in c)]
               or [u for u, h, *_ in regs if squash(h) and squash(h) == squash(p["u"]) and u not in out])   # one result counted differently
        if won and p is top[0]:
            hit = won
        if len(hit) == 1:
            out[hit[0]] = [p["r"], p["w"], p["l"], p["d"], p["id"]]
        else:
            lost.append(p["u"])
    rest = sorted((r for r in regs if r[0] not in out and r[5]), key=lambda r: r[5])
    for i, (u, _, w, l, d, _) in enumerate(rest):
        out[u] = [len(top) + 1 + i, w or 0, l or 0, d or 0, None]
    return out, lost


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--db", default=DEFAULT_DB)
    ap.add_argument("--cached", action="store_true")
    args = ap.parse_args()
    root = Path(args.db).parent
    cache = root / "elorcana" / "elo_pull_latest.json"
    data = json.loads(cache.read_text(encoding="utf-8")) if args.cached else pull(cache)
    emap = json.loads((root / "elorcana" / "elo_event_map.json").read_text(encoding="utf-8"))["emap"]

    con = sqlite3.connect(f"file:{args.db}?mode=ro", uri=True)
    regs_of = {}

    def regs(eid):
        if eid not in regs_of:
            regs_of[eid] = con.execute("select user_id, handle, w, l, d from registrations where event_id=? and user_id is not null",
                                       (eid,)).fetchall()
        return regs_of[eid]

    # 1. event mapping
    mapped = {}
    for code, t in data.items():
        if code in emap:
            mapped[code] = emap[code]
            continue
        day = datetime.fromisoformat(t["meta"]["date"][:10])
        cands = con.execute("select id from events where fetch_status='ok' and start >= ? and start < ? and coalesce(starting, n_regs, 0) >= 32",
                            ((day - timedelta(days=2)).date().isoformat(), (day + timedelta(days=3)).date().isoformat())).fetchall()
        keys = Counter((squash(p["u"]), p["w"], p["l"], p["d"]) for p in t["players"])
        best = max(((sum(1 for u, h, w, l, d in regs(c) if keys[(squash(h), w or 0, l or 0, d or 0)]), c) for (c,) in cands), default=(0, None))
        if best[1] and best[0] >= max(10, 0.3 * len(t["players"])):
            mapped[code] = best[1]
            print(f"  auto-mapped {code} -> RPH {best[1]} ({best[0]} of {len(t['players'])} name+record matches)")
        else:
            print(f"  unmapped {code} ({t['meta']['name']}, {t['meta']['date'][:10]}): best {best}")

    # 2. player links, per event
    links = {}  # (rph event, elo id) -> uid
    for code, eid in mapped.items():
        el = data[code]["players"]
        rs = regs(eid)
        by_key = defaultdict(list)
        for u, h, w, l, d in rs:
            by_key[(squash(h), w or 0, l or 0, d or 0)].append(u)
        taken = set()
        for p in el:
            us = by_key.get((squash(p["u"]), p["w"], p["l"], p["d"]), [])
            if len(us) == 1 and us[0] not in taken:
                links[(eid, p["id"])] = us[0]
                taken.add(us[0])
        # within a record group: unique name containment on the untagged core
        free_r = defaultdict(list)
        for u, h, w, l, d in rs:
            if u not in taken:
                free_r[(w or 0, l or 0, d or 0)].append((u, core(h)))
        for p in el:
            if (eid, p["id"]) in links:
                continue
            c = core(p["u"])
            if len(c) < 3:
                continue
            hits = [u for u, hc in free_r[(p["w"], p["l"], p["d"])] if len(hc) >= 3 and (c in hc or hc in c) and u not in taken]
            if len(hits) == 1:
                links[(eid, p["id"])] = hits[0]
                taken.add(hits[0])

    # 3. an eLorcana id linked elsewhere, in this event with the same record
    votes = defaultdict(Counter)
    for (eid, pid), u in links.items():
        votes[pid][u] += 1
    who = {pid: c.most_common(1)[0][0] for pid, c in votes.items() if c.most_common(1)[0][1] >= 1 and len(c) == 1}
    for code, eid in mapped.items():
        rec = {u: (w or 0, l or 0, d or 0) for u, h, w, l, d in regs(eid)}
        taken = {u for (e, _), u in links.items() if e == eid}
        for p in data[code]["players"]:
            u = who.get(p["id"])
            if (eid, p["id"]) not in links and u is not None and u not in taken and rec.get(u) == (p["w"], p["l"], p["d"]):
                links[(eid, p["id"])] = u
                taken.add(u)

    # an eLorcana id on two RPH accounts is a doubt we can't settle: show neither
    owners = defaultdict(set)
    for (eid, pid), u in links.items():
        owners[pid].add(u)
    split = {pid for pid, us in owners.items() if len(us) > 1}
    links = {k: u for k, u in links.items() if k[1] not in split}
    if split:
        print(f"  dropped {len(split)} eLorcana ids linked to 2+ RPH accounts")

    # 4. top cuts the Play Hub never got
    fixed = {}
    side = sqlite3.connect(str(root / "rph_circuit.sqlite"))
    last_round = dict(side.execute("select event_id, max(g) from matches group by 1"))
    ends = defaultdict(list)
    for eid, a, b, res in side.execute("select event_id, a, b, res from matches m where g=(select max(g) from matches where event_id=m.event_id)"):
        ends[eid].append((a, b, res))
    side.close()
    for code, eid in mapped.items():
        cut = data[code]["meta"].get("topCut")
        if not cut:
            continue
        played = (last_round.get(eid) or 0) > (data[code]["meta"].get("nbSwissRounds") or 0)
        tied = ends[eid][0][:2] if played and len(ends[eid]) == 1 and ends[eid][0][2] not in ("a", "b") else ()
        rs = con.execute("select user_id, handle, w, l, d, place from registrations where event_id=? and user_id is not null", (eid,)).fetchall()
        got = missing_cut(data[code]["players"], cut, rs, {pid: u for (e, pid), u in links.items() if e == eid}, who, played, tied)
        if not got:
            continue
        rows, lost = got
        print(f"  {'no winner for the final' if tied else 'top cut misplaced' if played else 'no top cut'} on the Play Hub: {code} -> RPH {eid}, Top {cut}, {cut - len(lost)} matched" + (f"; NOT USED, unmatched: {lost}" if lost else ""))
        if lost:
            continue
        links = {k: u for k, u in links.items() if k[0] != eid or u not in rows or rows[u][4] in (None, k[1])}
        links.update({(eid, r[4]): u for u, r in rows.items() if r[4]})
        fixed[eid] = {"source": "eLorcana", "cut": cut, "places": {u: r[:4] for u, r in rows.items()}}
    (root / "final_places.json").write_text(json.dumps(fixed), encoding="utf-8")

    # write
    out = sqlite3.connect(str(root / "rph_circuit.sqlite"))
    out.execute("create table if not exists elo(event_id integer, user_id integer, elo_id text, before real, after real, primary key(event_id, user_id))")
    out.execute("delete from elo")
    ep = {(mapped[c], p["id"]): p for c in mapped for p in data[c]["players"]}
    n = 0
    for (eid, pid), u in links.items():
        p = ep[(eid, pid)]
        if p["eb"] is None or p["ea"] is None:
            continue
        out.execute("insert or replace into elo values (?,?,?,?,?)", (eid, u, pid, round(p["eb"], 1), round(p["ea"], 1)))
        n += 1
    out.commit()
    out.close()
    tot = sum(len(data[c]["players"]) for c in mapped)
    print(f"events: {len(data)} pulled, {len(mapped)} mapped to RPH; players linked: {n} of {tot} ({100 * n / max(tot, 1):.1f}%)")
    for c in sorted(mapped, key=lambda c: data[c]["meta"]["date"])[-6:]:
        k = sum(1 for (e, _) in links if e == mapped[c])
        print(f"  {data[c]['meta']['date'][:10]} {c:12} {k}/{len(data[c]['players'])}")


if __name__ == "__main__":
    main()
