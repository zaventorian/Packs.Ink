"""A row the CCQ scan made follows its listing: venue, date, cancellation.

Offline. The listings below are the real ones that went wrong (2026-12-11):
InkFest and Wichita were published at the organising shop and were really held
26 km and 5.7 km away; La Competència moved from Dec 19 to Jan 23 and the row
did not; Wauwatosa's listing was canceled and the row stayed public.
    python scripts/test_scan_ccq_in_step.py
"""
import os, sys

os.environ.setdefault("SUPABASE_URL", "https://example.invalid")
os.environ.setdefault("SUPABASE_SERVICE_KEY", "stub")
sys.path.insert(0, os.path.dirname(__file__))
import scan_ccq_candidates as s  # noqa: E402


def listing(**kw):
    ev = {"event_id": 1, "name": "Some CCQ", "start_datetime": "2099-03-20T08:30:00+00:00",
          "end_datetime": "2099-03-20T23:10:00+00:00", "timezone": "Europe/Brussels",
          "store_name": "Shop", "city": "X", "state": None, "country": "BE",
          "latitude": 1.0, "longitude": 2.0, "capacity": 208,
          "url": "https://example.invalid", "full_address": "1 Street, X",
          "display_status": "upcoming"}
    ev.update(kw)
    return ev


INKFEST = listing(name="InkFest | 1st Edition - CCQ", store_name="Sod Games Bois-de-Villers",
                  city="Profondeville", state="Région wallonne",
                  full_address="Rue du Charniat 32, 6042 Charleroi, Belgium",
                  latitude=50.4337372, longitude=4.4542815)
WICHITA = listing(name="Wichita GEEKSPHERE $5k CCQ", store_name="Geeksphere", city="Wichita",
                  state="KS", country="US", timezone="America/Chicago",
                  full_address="4900 N Woodlawn Blvd, Bel Aire, KS 67220, USA",
                  latitude=37.7726147, longitude=-97.2618502)
GLIMMER = listing(name="Glimmer Showdown - Season of Villainy - CCQ", city="Bladel", state="NB",
                  country="NL", full_address="Markt 6, 5531 BA Bladel, Netherlands")
COMPETENCIA = listing(name="CCQ", store_name="La Competència", city="Barberà del Vallès",
                      state="CT", country="ES", timezone="Europe/Madrid", capacity=64,
                      start_datetime="2099-01-23T09:30:00+00:00",
                      end_datetime="2099-01-23T21:30:00+00:00",
                      full_address="local 6, 47, Carrer dels Marquesos de Barberà, Barberà del Vallès, CT, 08210, ES",
                      latitude=41.5191033, longitude=2.1191908)

checks = []


def check(what, ok):
    checks.append(ok)
    if not ok:
        print("FAIL:", what)


# A listing held away from the shop is filed under its own address.
check("InkFest is filed under the hall's address",
      s.to_row(INKFEST)["location"] == "Sod Games Bois-de-Villers · Rue du Charniat 32, 6042 Charleroi, Belgium")
check("Wichita is filed under the gym's address",
      s.to_row(WICHITA)["location"] == "Geeksphere · 4900 N Woodlawn Blvd, Bel Aire, KS 67220, USA")
check("a listing in the shop's own town keeps city, state, country",
      s.to_row(GLIMMER)["location"] == "Shop · Bladel, NB, NL")
check("no address at all still gives city, country",
      s.to_row(listing(full_address=None))["location"] == "Shop · X, BE")

# The row was published at the shop; the organiser added the hall afterwards.
at_shop = {"id": "a", "source": "ccq-scan-auto", "confirmed": True, "starts_on": "2099-03-20",
           "title": "InkFest | 1st Edition - CCQ", "latitude": 50.3921803, "longitude": 4.8146515}
p = s.step_patch(at_shop, s.to_row(INKFEST))
check("a moved map point rewrites location and coordinates, nothing else",
      set(p) == {"location", "latitude", "longitude"} and p["latitude"] == 50.4337372)

# Once the row is at the listing's point, a hand-written venue name is left alone.
in_step = dict(at_shop, latitude=50.4337372, longitude=4.4542815)
check("a row already in step is not written to", s.step_patch(in_step, s.to_row(INKFEST)) == {})
check("a shop pin 0.1 km from its street address is not a move",
      s.step_patch(dict(in_step, latitude=50.4346), s.to_row(INKFEST)) == {})

# A confirmed 'ccq-scan' row: the date follows, the person's title does not change.
ruled = {"id": "b", "source": "ccq-scan", "confirmed": True, "starts_on": "2098-12-19",
         "title": "La Competència CCQ", "latitude": 41.5191033, "longitude": 2.1191908}
p = s.step_patch(ruled, s.to_row(COMPETENCIA))
check("a moved date is followed on a confirmed row",
      p.get("starts_on") == "2099-01-23" and p.get("starts_at") == "2099-01-23T09:30:00+00:00"
      and "ends_on" in p)
check("a confirmed row keeps the title a person gave it", "title" not in p)

# An auto row or an unconfirmed proposal still takes the store's new title.
check("an auto row follows a retitled listing",
      s.step_patch(dict(in_step, title="InkFest CCQ"), s.to_row(INKFEST)).get("title")
      == "InkFest | 1st Edition - CCQ")
check("an unconfirmed proposal follows a retitled listing",
      s.step_patch(dict(ruled, confirmed=False, starts_on="2099-01-23"),
                   s.to_row(COMPETENCIA)) == {"title": "CCQ"})

# A canceled listing is never published, however large.
gone = listing(display_status="canceled")
check("canceled is recognised", s.is_canceled(gone) and not s.is_canceled(INKFEST))
check("a canceled listing does not auto-publish", s.to_row(gone)["confirmed"] is False)
check("a live listing of the same size does", s.to_row(listing())["confirmed"] is True)

print(f"{sum(checks)}/{len(checks)} ok")
sys.exit(0 if all(checks) else 1)
