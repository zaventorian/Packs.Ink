"""Propose Challenge Championship Qualifiers for the curated calendar.

    python scripts/scan_ccq_candidates.py            # dry run (default)
    python scripts/scan_ccq_candidates.py --apply    # write candidates

WHY THIS IS A PROPOSER AND NOT A CLASSIFIER
===========================================
Set Championships are detectable because Ravensburger Play stamps
`phase_template_group` f6a76808-… on every event made from the official SC
template, whatever the store titled it (see discover_wu_scs.is_sc).

**There is no such marker for a CCQ, and this was measured, not assumed**
(2026-09-12). Of the 11 CCQ-ish events on RPH at the time, two shared template
7ffe1457-…; a 992-event sample showed that template also covers Set
Championships and "Sunday Evening Weekly Play" — 10 hits, mixed. It is a generic
Swiss template, not a CCQ signal. RPH's own `event_type` is no help either: it
reads LOCALS for ~99% of all events.

So a CCQ is only findable by what a store typed, and stores type things like:

    Lorcana X Brainwash Cards 2K CCQ
    Tournament Lorcana Core - possible CCQ          <- "possible"
    Woodzshacktcg multi case  ccq
    Charlie's Collectible Show $10,000 Weekend & Official CCQ
    Legendz League German Championship Qualifier    <- a GERMAN championship

That last pair is the whole problem: the name net cannot tell an official
Challenge Championship Qualifier from a store saying "possible" or from a
national qualifier for something else. Judging them is a human call.

So the default is: write rows with **confirmed = false**, which migration 139
keeps out of everyone's calendar but an admin's, and a person rules on them in
the editor on /calendar. Same shape as the acks in scripts/catalog_watch.json.

AUTO-PUBLISH (2026-10-02, Zaven's call: qualifiers should appear on their own).
A listing is published straight away (confirmed = true, source 'ccq-scan-auto',
note saying so) ONLY when every gate holds -- see auto_publish_ok():
  * the title says CCQ / championship qualifier, with no hedge, no exclude word
    and no national/other-championship word ("German Championship Qualifier");
  * capacity >= AUTO_MIN_CAPACITY. Both qualifiers confirmed by hand that day
    from Ravensburger's own graphics ran capacity 128; a store's own weekly
    "Saturday CCQ" runs 20-64. Capacity is the one field that separates them;
  * it has coordinates and a country (the calendar's region filter and map need
    them; an ungeocoded row falls into "Elsewhere");
  * it has not already started.
Everything else stays an unconfirmed proposal for a person. An auto row is
distinguishable (source) so it can be audited, and a person overriding one
should set source to something else, which freezes it against this script.

KEPT IN STEP (2026-12-11). Every upcoming row this script made (source
'ccq-scan' or 'ccq-scan-auto'), published or not, is re-read against its
listing on each run -- see step_patch():
  * the listing's day moved -> the row's dates follow (La Competència sat on
    Dec 19 for weeks after the shop moved it to Jan 23);
  * the listing's map point moved -> location and coordinates follow. Organisers
    add the hall AFTER listing the event: InkFest and the Wichita CCQ were both
    published at the shop and were really 26 km and 5.7 km away;
  * the listing says canceled -> the row is hidden (confirmed = false), and a
    canceled listing is never proposed or published;
  * the listing is gone from the feed -> reported only. Absence is weaker
    evidence than a cancellation, so a person decides.
A title a person confirmed is never overwritten (the intake renames bare "CCQ"
listings), and location text is only rewritten when the map point moves, so a
hand-written venue name survives.

IDEMPOTENT: rows are keyed on calendar_events.event_id (unique), which is the
RPH event id, so re-running proposes nothing twice, and a row already in step
with its listing is not written to.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import urllib.parse
import urllib.request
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

# Positive net. Deliberately broad — a missed CCQ is invisible, while a false
# positive costs one glance in the review queue.
INCLUDE = (
    "ccq",
    "championship qualifier",
    "challenge qualifier",
)
# Words that mean this is NOT the official qualifier track, even though the
# title matched. Checked against the lowercased title.
# Side events run AT a CCQ ("Big Sunday Core Constructed (RHS-CCQ-SIDE)",
# "CCQ - PARALELO 1") carry the word CCQ but qualify nobody. Zaven, 2026-10-03:
# not CCQs, never add them. Dropped here so they are not even proposed.
EXCLUDE = (
    "paralelo",
    "parallel",
    "practice",
    "mock",
    "watch party",
)
# "side" as a WORD: "(RHS-CCQ-SIDE)", "CCQ Side Event", "side-event". A bare
# substring test ("-side", "side)") also matched a real qualifier at a store
# called Westside, Seaside or Bayside, and dropped it unseen (review, 2026-10-06).
SIDE_RE = re.compile(r"\bside\b")
# Titles that hedge. Kept (they are usually real) but flagged in the note, so
# whoever reviews knows the STORE was unsure, not us.
HEDGES = ("possible", "maybe", "tentative", "tbc", "tbd")
# Titles naming some OTHER championship's qualifier (a national league, not the
# official Challenge track). Blocks auto-publish only; still proposed.
NOT_OFFICIAL = ("german championship", "national championship", "league championship",
                "legendz")
AUTO_MIN_CAPACITY = 128
# Rows this script made and therefore keeps in step with their listings.
SCAN_SOURCES = ("ccq-scan", "ccq-scan-auto")
# A listing's map point further than this from the row's means the venue moved
# (a shop's own pin and its street address differ by ~0.1 km).
MOVED_KM = 0.5


def http_json(url: str, method: str = "GET", body=None, extra_headers=None):
    if not (SUPABASE_URL and SERVICE_KEY):
        raise SystemExit("SUPABASE_URL / SUPABASE_SERVICE_KEY not set (scripts/.env)")
    headers = {
        "apikey": SERVICE_KEY,
        "Authorization": f"Bearer {SERVICE_KEY}",
        "Content-Type": "application/json",
        "Accept": "application/json",
    }
    headers.update(extra_headers or {})
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=60) as r:
        raw = r.read().decode("utf-8", "ignore")
    return json.loads(raw) if raw.strip() else []


LISTING_COLS = ("event_id,name,start_datetime,end_datetime,timezone,store_name,"
                "city,state,country,latitude,longitude,capacity,url,gameplay_format,"
                "full_address,display_status,cost_cents,currency")


def fetch_candidates():
    """Upcoming lorcana_events whose title trips the CCQ net."""
    ors = ",".join(f"name.ilike.*{urllib.parse.quote(term)}*" for term in INCLUDE)
    url = (
        f"{SUPABASE_URL}/rest/v1/lorcana_events"
        f"?select={LISTING_COLS}"
        f"&or=({ors})"
        "&start_datetime=gte.now()"
        "&order=start_datetime.asc&limit=500"
    )
    return http_json(url)


def fetch_existing():
    """Everything already proposed or ruled on, keyed by RPH event id."""
    url = (
        f"{SUPABASE_URL}/rest/v1/calendar_events"
        "?select=id,event_id,confirmed,source,starts_on,title,latitude,longitude"
        "&event_id=not.is.null&limit=2000"
    )
    try:
        return {r["event_id"]: r for r in http_json(url)}
    except Exception as e:
        # Migration 139 not applied yet — say so plainly instead of dying with a
        # PostgREST stack trace.
        raise SystemExit(f"could not read calendar_events ({e}) — is migration 139 applied?")


def fetch_listings(event_ids):
    """The feed's rows for these event ids, whatever their titles say now."""
    if not event_ids:
        return {}
    ids = ",".join(str(i) for i in sorted(event_ids))
    url = (f"{SUPABASE_URL}/rest/v1/lorcana_events?select={LISTING_COLS}"
           f"&event_id=in.({ids})&limit=2000")
    return {r["event_id"]: r for r in http_json(url)}


def is_canceled(ev) -> bool:
    return (ev.get("display_status") or "").lower() in ("canceled", "cancelled")


def venue_text(ev) -> str:
    """Where the event is held. city/state are the organising SHOP's; a listing
    held somewhere else (a school gym, a hall) says so only in full_address."""
    city = (ev.get("city") or "").strip()
    addr = (ev.get("full_address") or "").strip()
    if city and addr and city.casefold() not in addr.casefold():
        return addr
    return ", ".join(x for x in (city, ev.get("state"), ev.get("country")) if x)


def km_apart(lat1, lon1, lat2, lon2) -> float:
    import math
    p = math.pi / 180
    a = (math.sin((lat2 - lat1) * p / 2) ** 2
         + math.cos(lat1 * p) * math.cos(lat2 * p) * math.sin((lon2 - lon1) * p / 2) ** 2)
    return 12742 * math.asin(math.sqrt(a))


def step_patch(prior, row) -> dict:
    """What to write so a row this script made matches its listing again.
    `prior` is the calendar row, `row` is to_row() of the listing today."""
    patch = {}
    if prior.get("starts_on") != row["starts_on"]:
        patch.update(starts_on=row["starts_on"], starts_at=row["starts_at"],
                     ends_on=row.get("ends_on"))
    lat, lon = row.get("latitude"), row.get("longitude")
    if lat is not None and lon is not None:
        plat, plon = prior.get("latitude"), prior.get("longitude")
        if plat is None or plon is None or km_apart(plat, plon, lat, lon) > MOVED_KM:
            patch.update(location=row["location"], latitude=lat, longitude=lon)
    # A confirmed 'ccq-scan' row was ruled on by a person, who may have renamed it.
    person_ruled = prior.get("source") == "ccq-scan" and prior.get("confirmed")
    if not person_ruled and prior.get("title") != row["title"]:
        patch["title"] = row["title"]
    return patch


def local_day(row) -> str | None:
    """The event's own calendar day. The client does exactly this (calTzYmd);
    a UTC slice would move a 7pm Friday event in Los Angeles to Saturday."""
    ts = row.get("start_datetime")
    if not ts:
        return None
    try:
        from datetime import datetime
        from zoneinfo import ZoneInfo
        dt = datetime.fromisoformat(ts.replace("Z", "+00:00"))
        tz = row.get("timezone")
        if tz:
            try:
                dt = dt.astimezone(ZoneInfo(tz))
            except Exception:
                pass
        return dt.date().isoformat()
    except Exception:
        return ts[:10]


def local_end_day(ev, start_day):
    """Last day of a multi-day event, or None. An event that runs past midnight
    into the small hours (ends before 06:00 local) is still one day."""
    ts = ev.get("end_datetime")
    if not ts:
        return None
    try:
        from datetime import datetime
        from zoneinfo import ZoneInfo
        dt = datetime.fromisoformat(ts.replace("Z", "+00:00"))
        tz = ev.get("timezone")
        if tz:
            try:
                dt = dt.astimezone(ZoneInfo(tz))
            except Exception:
                pass
        day = dt.date().isoformat()
        return day if day > start_day and dt.hour >= 6 else None
    except Exception:
        return None


def auto_publish_ok(ev, row) -> bool:
    low = (ev.get("name") or "").lower()
    if any(h in low for h in HEDGES) or any(n in low for n in NOT_OFFICIAL) or SIDE_RE.search(low):
        return False
    if is_canceled(ev):
        return False
    if (ev.get("capacity") or 0) < AUTO_MIN_CAPACITY:
        return False
    if ev.get("latitude") is None or ev.get("longitude") is None or not ev.get("country"):
        return False
    return bool(ev.get("start_datetime")) and ev["start_datetime"] > _now_iso()


def _now_iso():
    from datetime import datetime, timezone
    return datetime.now(timezone.utc).isoformat()


def public_notes(ev) -> str:
    """What a visitor reads on the calendar row: only what the listing states.
    The intake adds rounds, check-in and prizes from the description."""
    bits = [ev.get("gameplay_format"),
            f"{ev['capacity']} seats" if ev.get("capacity") else "",
            f"{ev['cost_cents'] / 100:g} {ev.get('currency') or ''}".strip() if ev.get("cost_cents") else ""]
    where = ", ".join((ev.get("full_address") or "").split("\n"))
    return " ".join(x + "." for x in (", ".join(b for b in bits if b), where) if x)


def to_row(ev) -> dict | None:
    title = (ev.get("name") or "").strip()
    low = title.lower()
    if any(bad in low for bad in EXCLUDE) or SIDE_RE.search(low):
        return None
    day = local_day(ev)
    if not day:
        return None
    where = venue_text(ev)
    note_bits = ["Proposed by scan_ccq_candidates.py from the Ravensburger Play listing."]
    if any(h in low for h in HEDGES):
        note_bits.append("⚠ The store's own title hedges — confirm before publishing.")
    row = {
        "kind": "ccq",
        "title": title,
        "subtitle": ev.get("store_name") or None,
        "starts_on": day,
        "starts_at": ev.get("start_datetime"),
        "timezone": ev.get("timezone"),
        "location": " · ".join(x for x in (ev.get("store_name"), where) if x) or None,
        "url": ev.get("url"),
        "source": "ccq-scan",
        "event_id": ev.get("event_id"),
        "confirmed": False,
        "notes": " ".join(note_bits),
        "country": ev.get("country"),
        "latitude": ev.get("latitude"),
        "longitude": ev.get("longitude"),
    }
    end = local_end_day(ev, day)
    if end:
        row["ends_on"] = end
    if auto_publish_ok(ev, row):
        row["confirmed"] = True
        row["source"] = "ccq-scan-auto"
        row["notes"] = public_notes(ev) or None
    return row


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--apply", action="store_true",
                    help="write candidates (default is a dry run)")
    args = ap.parse_args()

    events = fetch_candidates()
    existing = fetch_existing()
    print(f"RPH upcoming events matching the CCQ net: {len(events)}")

    new_rows, promote, skipped, canceled = [], [], 0, 0
    for ev in events:
        row = to_row(ev)
        if row is None:
            skipped += 1
            continue
        prior = existing.get(row["event_id"])
        if prior is None:
            if is_canceled(ev):
                canceled += 1
            else:
                new_rows.append(row)
        elif prior.get("source") == "ccq-scan" and not prior.get("confirmed") and row["confirmed"]:
            promote.append((prior["id"], row))

    # Keep every upcoming row this script made in step with its listing.
    today = _now_iso()[:10]
    promoted = {_id for _id, _ in promote}
    tracked = {eid: r for eid, r in existing.items()
               if r.get("source") in SCAN_SOURCES and (r.get("starts_on") or "") >= today
               and r["id"] not in promoted}
    listings = fetch_listings(tracked)
    refresh, unpublish, gone = [], [], []
    for eid, prior in tracked.items():
        ev = listings.get(eid)
        if ev is None:
            if prior["starts_on"] > today:   # the feed drops a listing once it has run
                gone.append(prior)
        elif is_canceled(ev):
            if prior.get("confirmed"):
                unpublish.append(prior)
        else:
            row = to_row(ev)
            patch = step_patch(prior, row) if row else {}
            if patch:
                refresh.append((prior, patch))

    print(f"  rejected by the exclude list: {skipped}")
    if canceled:
        print(f"  canceled listings, not proposed: {canceled}")
    print(f"  already ruled on or proposed: {len(events) - skipped - canceled - len(new_rows)}")
    print(f"  NEW candidates: {len(new_rows)}")
    for r in new_rows:
        flag = " ⚠hedged" if "hedges" in (r["notes"] or "") else ""
        print(f"    {r['starts_on']}  {r['title'][:58]}{flag}")
    if promote:
        print(f"  PROMOTED to the public calendar (auto-publish gates passed): {len(promote)}")
        for _id, r in promote:
            print(f"    {r['starts_on']}  {r['title'][:58]}")
    if refresh:
        print(f"  rows out of step with their listing: {len(refresh)}")
        for prior, patch in refresh:
            print(f"    {prior['starts_on']}  {prior['title'][:44]}  -> {', '.join(sorted(patch))}")
    if unpublish:
        print(f"  published rows whose listing is CANCELED (hidden on --apply): {len(unpublish)}")
        for prior in unpublish:
            print(f"    {prior['starts_on']}  {prior['title'][:58]}")
    if gone:
        print(f"  ⚠ rows whose listing is GONE from the feed (left as they are; check by hand): {len(gone)}")
        for prior in gone:
            print(f"    {prior['starts_on']}  {prior['title'][:44]}  event {prior['event_id']}")

    if not args.apply:
        print("\nDRY RUN — nothing written. Re-run with --apply.")
        print("Proposals land UNCONFIRMED (admin-only); rows passing auto_publish_ok publish.")
        return 0

    for _id, row in promote:
        patch = {k: row[k] for k in ("title", "starts_on", "starts_at", "timezone", "location",
                                      "url", "source", "confirmed", "notes", "country",
                                      "latitude", "longitude")}
        patch["ends_on"] = row.get("ends_on")
        http_json(f"{SUPABASE_URL}/rest/v1/calendar_events?id=eq.{_id}", "PATCH",
                  patch, {"Prefer": "return=minimal"})
    if promote:
        print(f"published {len(promote)} qualifier(s)")
    if new_rows:
        http_json(f"{SUPABASE_URL}/rest/v1/calendar_events", "POST", new_rows,
                  {"Prefer": "resolution=ignore-duplicates,return=minimal"})
        print(f"proposed {len(new_rows)} candidate(s)")
    for prior, patch in refresh:
        http_json(f"{SUPABASE_URL}/rest/v1/calendar_events?id=eq.{prior['id']}", "PATCH",
                  patch, {"Prefer": "return=minimal"})
    if refresh:
        print(f"refreshed {len(refresh)} changed listing(s)")
    for prior in unpublish:
        http_json(f"{SUPABASE_URL}/rest/v1/calendar_events?id=eq.{prior['id']}", "PATCH",
                  {"confirmed": False,
                   "notes": f"Hidden {today} by scan_ccq_candidates.py: the Ravensburger Play "
                            "listing shows canceled. Re-confirm only if the listing is live again."},
                  {"Prefer": "return=minimal"})
    if unpublish:
        print(f"hid {len(unpublish)} canceled qualifier(s)")
    if not new_rows and not refresh and not promote and not unpublish:
        print("nothing to do")
    return 0

if __name__ == "__main__":
    sys.exit(main())
