"""Final places for events whose top cut never reached the Play Hub (scripts/link_elorcana_elo.py).

    python scripts/test_missing_cut.py
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from link_elorcana_elo import missing_cut, swiss_record  # noqa: E402

fails = 0


def check(name, got, want):
    global fails
    fails += got != want
    print(f"{'  ok  ' if got == want else '  FAIL'} {name}" + ("" if got == want else f": got {got}, want {want}"))


def el(r, name, w, l, d=0):
    return {"id": f"e{r}", "r": r, "u": name, "w": w, "l": l, "d": d}


# A Top 4 after five Swiss rounds. The Swiss winner (Ann) lost the semi; Cyrus won it all.
EL = [el(1, "[TAG] Cyrus", 6, 1), el(2, "Bo", 5, 2), el(3, "Ann", 5, 1), el(4, "Di", 3, 2, 1), el(5, "Ed", 3, 2)]
RPH = [(1, "Ann", 5, 0, 0, 1), (2, "Bo", 4, 1, 0, 2), (3, "Cyrus", 4, 1, 0, 3), (4, "Di", 3, 1, 1, 4), (5, "Ed", 3, 2, 0, 5), (6, "Flo", 0, 5, 0, 6)]

check("Swiss record of the winner, finalist and a semifinalist", [swiss_record(p, 4) for p in EL[:3]], [(4, 1, 0), (4, 1, 0), (5, 0, 0)])
rows, lost = missing_cut(EL, 4, RPH, {}, {})
check("the cut takes its real places, the rest keep the Swiss order", {u: r[0] for u, r in rows.items()}, {3: 1, 2: 2, 1: 3, 4: 4, 5: 5, 6: 6})
check("everyone matched, records include the cut", (lost, rows[3][1:4]), ([], [6, 1, 0]))
check("a name found nowhere is reported, not guessed", missing_cut([el(1, "Nobody", 6, 1)] + EL[1:], 4, RPH, {}, {})[1], ["Nobody"])
check("one Swiss result counted differently: a unique name still matches", missing_cut([el(1, "Cyrus", 7, 0)] + EL[1:], 4, RPH, {}, {})[1], [])
check("the Play Hub already has the winner: nothing to fix", missing_cut([el(1, "Ann", 7, 0)] + EL[1:], 4, RPH, {}, {}), None)
link = {f"e{i}": u for i, u in ((1, 3), (2, 2), (3, 1), (4, 4))}
check("cut played and places inside it: nothing to fix", missing_cut(EL, 4, RPH, link, {}, played=True), None)
bent = [(1, "Ann", 5, 1, 0, 3), (2, "Bo", 5, 2, 0, 6), (3, "Cyrus", 6, 1, 0, 1), (4, "Di", 3, 2, 1, 4), (5, "Ed", 3, 2, 0, 5), (6, "Flo", 0, 5, 0, 2)]
check("cut played, finalist placed outside it: fixed", {u: r[0] for u, r in missing_cut(EL, 4, bent, link, {}, played=True)[0].items()}, {3: 1, 2: 2, 1: 3, 4: 4, 6: 5, 5: 6})

# The final has no result: the Play Hub ranked Bo over Cyrus itself.
tie = [(1, "Ann", 5, 1, 0, 3), (2, "Bo", 5, 1, 1, 1), (3, "Cyrus", 5, 1, 1, 2), (4, "Di", 3, 2, 1, 4), (5, "Ed", 3, 2, 0, 5)]
check("a final without a winner: eLorcana's counts", {u: r[0] for u, r in missing_cut(EL, 4, tie, link, {}, True, (2, 3))[0].items()}, {3: 1, 2: 2, 1: 3, 4: 4, 5: 5})
check("...but only when the final really is undecided", missing_cut(EL, 4, tie, link, {}, True), None)

print(f"\n{fails} FAILED" if fails else "\nall passed")
sys.exit(1 if fails else 0)
