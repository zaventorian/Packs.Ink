"""Publish the /live meta feed (live/tools/build_meta.mjs) to Supabase (table live_meta, migration 223).

    node live/tools/build_meta.mjs                # rebuild the JSON from the local databases
    python scripts/load_live_meta.py              # dry run: what is in it
    python scripts/load_live_meta.py --commit     # write the one row (service key from scripts/.env)
"""
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

from load_rph_profiles import DEFAULT_DB, post

path = Path(os.environ.get("LIVE_META") or Path(os.environ.get("RPH_DB") or DEFAULT_DB).with_name("live_meta.json"))
data = json.loads(path.read_text(encoding="utf-8"))
if data.get("v") != 1 or not data.get("events"):
    raise SystemExit(f"{path} is not a meta feed")
print(f"{path}: built {data['built']}, {len(data['events'])} events, newest {data['events'][-1]['name']} ({data['events'][-1]['date']})")
for k, c in (data.get("ladder") or {}).items():
    print(f"  {k}: week {c['week']['from']} to {c['week']['to']}, {c['n']} {c['unit']}(es), {len(c['pairs'])} pairs")
if "--commit" in sys.argv[1:]:
    post("live_meta", [{"id": 1, "data": data, "updated_at": datetime.now(timezone.utc).isoformat()}], "id", 1)
else:
    print("dry run: nothing written")
