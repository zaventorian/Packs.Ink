"""Guard for sync_signups.py: which sign-ups are kept, and when old ones may be removed. Offline."""
import os
import sys
from pathlib import Path

os.environ.setdefault("SUPABASE_URL", "https://example.supabase.co")
os.environ.setdefault("SUPABASE_SERVICE_KEY", "stub")
sys.path.insert(0, str(Path(__file__).resolve().parent))
from sync_signups import prune_filter, signup_rows  # noqa: E402

regs = [
    {"rph_user_id": 7, "registration_status": "COMPLETE"},
    {"rph_user_id": 7, "registration_status": "COMPLETE"},   # listed twice: one row, or the upsert fails
    {"rph_user_id": 8, "registration_status": "CANCELED"},
    {"rph_user_id": None, "registration_status": "COMPLETE"},
    {"rph_user_id": 3, "registration_status": "COMPLETE"},
]
assert signup_rows(55, regs, "T") == [{"uid": 3, "event_id": 55, "seen_at": "T"}, {"uid": 7, "event_id": 55, "seen_at": "T"}]
assert signup_rows(55, [], "T") == []

assert prune_filter("T", [], 100) == {"seen_at": "lt.T"}
assert prune_filter("T", [1, 2], 100) == {"seen_at": "lt.T", "event_id": "not.in.(1,2)"}, "an unread event keeps its rows"
assert prune_filter("T", list(range(6)), 100) is None, "a bad pull must not remove anything"
assert prune_filter("T", [], 0) is None, "no events found is a broken read, not an empty season"
print("sync_signups: all checks passed")
