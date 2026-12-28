"""Who is signed up for which upcoming event, into public.rph_signups (migration 232).

The Play Hub lists sign-ups per event and has no lookup by player, so "my events" on the site needs
every upcoming event's list. About 4,500 of the ~27,000 upcoming events have anyone on them
(2026-12-27), one page each. Runs after discover_events.py, which refreshes the counts read here.

    python sync_signups.py              # read and write
    python sync_signups.py --dry-run    # read only
    python sync_signups.py --limit 50   # the 50 soonest, never prunes
"""
from __future__ import annotations

import argparse
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from supabase_client import Supabase  # noqa: E402
from scrape_event_attendance import scrape_one  # noqa: E402

WORKERS = 6
MAX_FAILED = 0.05   # past this the pull is not trusted: nothing is pruned and the run goes red


def signup_rows(event_id: int, regs: list[dict], seen_at: str) -> list[dict]:
    """One row per player with a completed registration. Guests have no account to link."""
    uids = {r["rph_user_id"] for r in regs if r.get("rph_user_id") and r.get("registration_status") == "COMPLETE"}
    return [{"uid": u, "event_id": event_id, "seen_at": seen_at} for u in sorted(uids)]


def prune_filter(seen_at: str, failed: list[int], n_events: int) -> dict | None:
    """What to delete after a run: every row it did not see again, except at events it could not
    read. None = do not prune."""
    if not n_events or len(failed) > n_events * MAX_FAILED:
        return None
    f = {"seen_at": f"lt.{seen_at}"}
    if failed:
        f["event_id"] = f"not.in.({','.join(map(str, failed))})"
    return f


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--limit", type=int)
    a = ap.parse_args()
    sb = Supabase()
    seen_at = datetime.now(timezone.utc).isoformat()
    events = sb.select("lorcana_events", "event_id", order="start_datetime.asc,event_id.asc", limit=a.limit,
                       filters={"registered_user_count": "gt.0", "start_datetime": f"gte.{seen_at}"})
    ids = [e["event_id"] for e in events]
    rows, failed = [], []
    with ThreadPoolExecutor(WORKERS) as pool:
        for n, (eid, regs) in enumerate(zip(ids, pool.map(scrape_one, ids)), 1):
            if regs is None:
                failed.append(eid)
            else:
                rows += signup_rows(eid, regs, seen_at)
            if n % 500 == 0:
                print(f"  {n}/{len(ids)} events, {len(rows)} sign-ups", flush=True)
    print(f"{len(ids)} events, {len(rows)} sign-ups, {len({r['uid'] for r in rows})} players, {len(failed)} unreadable")
    if a.dry_run:
        return 0
    if rows:
        sb.upsert("rph_signups", rows, on_conflict="uid,event_id", batch=1000)
    if a.limit:
        return 0
    prune = prune_filter(seen_at, failed, len(ids))
    if prune is None:
        print("::error::Too many sign-up lists could not be read. Saved what was; removed nothing.")
        return 1
    print(f"{len(sb.delete('rph_signups', prune))} old sign-ups removed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
