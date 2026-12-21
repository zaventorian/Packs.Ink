"""Short report after a profiles refresh (live/tools/refresh_profiles.ps1): what the loader WOULD publish,
against the last run, and how well the circuit data linked. Reads only the local databases.

    python -I live/tools/refresh_report.py [--db rph.sqlite] [--state refresh_last.json] [--no-save]

State (--state, default beside the database) holds the last run's counts and event ids; it is rewritten
at the end so the next run reports what is new.
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent / "scripts"))
import load_rph_profiles as L  # noqa: E402

try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass

CIRCUIT = {"worlds", "championship", "dlc", "ccq"}


def summarize(db):
    events, results = L.collect(db)
    matches = L.collect_matches(str(Path(db).with_name("rph_circuit.sqlite")), {e["id"] for e in events})
    by_tier = {}
    for e in events:
        by_tier[e["tier"]] = by_tier.get(e["tier"], 0) + 1
    circuit = {e["id"] for e in events if e["tier"] in CIRCUIT}
    cres = [r for r in results if r["event_id"] in circuit]
    elo_events = {r["event_id"] for r in cres if r["elo_after"] is not None}
    pair_events = {r["event_id"] for r in cres if r["pair"]}
    return events, {
        "events": len(events), "results": len(results), "players": len({r["uid"] for r in results}),
        "matches": len(matches), "with_pair": sum(1 for r in results if r["pair"]),
        "with_elo": sum(1 for r in results if r["elo_after"] is not None), "tiers": by_tier,
        "circuit_events": len(circuit), "circuit_results": len(cres),
        "circuit_events_with_pair": len(pair_events), "circuit_events_with_elo": len(elo_events),
        "circuit_results_with_elo": sum(1 for r in cres if r["elo_after"] is not None),
        "circuit_results_with_pair": sum(1 for r in cres if r["pair"]),
    }


def delta(now, then, key):
    if then is None or key not in then:
        return ""
    d = now[key] - then[key]
    return f" ({d:+d})" if d else " (=)"


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--db", default=L.DEFAULT_DB)
    ap.add_argument("--state", default=None)
    ap.add_argument("--no-save", action="store_true")
    a = ap.parse_args(argv)
    state_path = Path(a.state) if a.state else Path(a.db).with_name("refresh_last.json")
    last = json.loads(state_path.read_text(encoding="utf-8")) if state_path.exists() else None
    prev = last["counts"] if last else None
    events, c = summarize(a.db)
    print(f"report vs {last['at'] if last else 'no earlier run'}")
    for k in ("events", "results", "players", "matches", "with_pair", "with_elo"):
        print(f"  {k:<10} {c[k]:>8}{delta(c, prev, k)}")
    print("  tiers      " + ", ".join(f"{t} {n}" for t, n in sorted(c["tiers"].items(), key=lambda x: -x[1])))
    seen = set(last["ids"]) if last else set()
    new = [e for e in events if e["id"] not in seen] if last else []
    gone = sorted(seen - {e["id"] for e in events})
    if last:
        print(f"  new events {len(new)}; no longer selected {len(gone)}" + (f" ({gone[:10]})" if gone else ""))
        for e in sorted(new, key=lambda e: (e["start_date"], e["id"]), reverse=True)[:20]:
            print(f"    {e['start_date']} {e['tier']:<12} {e['players']:>5}p  {e['id']}  {e['name'][:70]}")
        if len(new) > 20:
            print(f"    ... and {len(new) - 20} more")
    ce, cr = c["circuit_events"], c["circuit_results"]
    print(f"  circuit data: {c['circuit_events_with_pair']}/{ce} circuit events have pairs, {c['circuit_events_with_elo']}/{ce} have Elo; "
          f"{100 * c['circuit_results_with_elo'] / max(cr, 1):.1f}% of circuit results carry Elo, {100 * c['circuit_results_with_pair'] / max(cr, 1):.1f}% a pair")
    # circuit events with no matches crawled yet are the ones a rerun of crawl_circuit would still pick up
    if prev:
        if c["events"] < prev["events"] * 0.98:
            print(f"  !! the selection SHRANK ({prev['events']} -> {c['events']}): check the source before committing anything")
        if c["circuit_events_with_pair"] < prev.get("circuit_events_with_pair", 0):
            print("  !! fewer circuit events with pairs than last run")
        if c["circuit_events_with_elo"] < prev.get("circuit_events_with_elo", 0):
            print("  !! fewer circuit events with Elo than last run (eLorcana unreachable, or the link failed?)")
    if not a.no_save:
        state_path.write_text(json.dumps({"at": datetime.now().isoformat(timespec="seconds"), "counts": c,
                                          "ids": sorted(e["id"] for e in events)}), encoding="utf-8")


if __name__ == "__main__":
    main()
