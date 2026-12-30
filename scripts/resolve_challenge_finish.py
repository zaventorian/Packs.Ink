"""
resolve_challenge_finish.py — put Challenge promo graded sales on the right
finish, by reading the slab label.

Season 2+ Challenge promos print the foil and the non-foil as separate cards
(challenge_finish.py), and a season 1 card holds both in `printing`. Titles
often say neither, so the evidence is, in order:

  1. challenge_finish_rulings.json -- the listing photo was looked at
     ("leave": it settles nothing, so the row stays as it is);
  2. the slab label (saved slab_ocr, else OCR of the photo);
  3. the title.

With none of those the row is left alone and listed.

    python scripts/resolve_challenge_finish.py                  # DRY RUN
    python scripts/resolve_challenge_finish.py --commit
    python scripts/resolve_challenge_finish.py --unattributed --commit
                                     # only card_id IS NULL: the daily routine
    python scripts/resolve_challenge_finish.py --undo FILE [--commit]

Never overwrites a row a person may have set: one with a sale report, a private
sale, exclude_reason 'manual', or a card / printing the matcher would not have
produced itself (the admin editor leaves no other mark). Those are listed when
the evidence disagrees. Excluded rows are never touched: they price nothing.

Label reads are kept in ~/packsink-backups/challenge_finish_labels.json, so the
--commit run judges from the same text the dry run showed (and takes seconds).

Every --commit first writes the old values to ~/packsink-backups/ (outside the
repo), which --undo restores.
"""
from __future__ import annotations

import argparse
import collections
import concurrent.futures
import datetime
import json
import os
import re
import statistics
import sys
from pathlib import Path

import requests

from sql import load_env

load_env()  # scripts/.env, or the main checkout's copy from a worktree

import challenge_finish as cf  # noqa: E402
import terapeak_match as tm  # noqa: E402
from classify_c1_printing import C1_SET, classify_text as c1_label  # noqa: E402
from ocr_slab_audit import HEAD, SB_URL, UA, crop_label, ocr_tesseract  # noqa: E402
from terapeak_load import exclude_reason_for, printing_for  # noqa: E402

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

HERE = Path(__file__).resolve().parent
RULINGS_FILE = HERE / "challenge_finish_rulings.json"
BACKUP_DIR = Path.home() / "packsink-backups"
LABEL_CACHE = BACKUP_DIR / "challenge_finish_labels.json"
os.environ.setdefault("OMP_THREAD_LIMIT", "1")  # one core per tesseract, many at once
FINISH_LABEL = {"foil": "Foil", "normal": "Non-Foil"}
# The season 1 cards with a slab-readable non-foil and foil. Dragon Fire, Invited
# to the Ball, Let It Go, Elsa's Ice Palace and Mickey exist only as the foil, so
# "PARTICIPATION" there is no finish. A Whole New World has both, but its labels
# say "World Championship", which does not tell them apart (graded-pricing.md).
C1_TWO_SIDED = {"Kuzco", "Baymax", "Cinderella", "Rapunzel"}
# A Japanese slab is a different market: don't put it in an English finish's tier.
JA_RE = re.compile(r"japan|tsutaya|\b(jpn?|ja)\b", re.I)
SELECT = ("item_id,card_id,printing,title,excluded,exclude_reason,sale_price,sold_date,"
          "grader,grade,image_url,slab_ocr,source_query,match_confidence,cn_conflict")


def get_all(table, **params):
    out, off = [], 0
    while True:
        r = requests.get(f"{SB_URL}/rest/v1/{table}", headers=HEAD, timeout=90,
                         params={**params, "offset": off, "limit": 1000})
        r.raise_for_status()
        batch = r.json()
        out.extend(batch)
        if len(batch) < 1000:
            return out
        off += 1000


def read_label(row, cache):
    if row.get("slab_ocr"):
        return row["slab_ocr"]
    if row["item_id"] in cache:
        return cache[row["item_id"]]
    if not row.get("image_url"):
        return ""
    try:
        r = requests.get(row["image_url"], headers=UA, timeout=30)
        r.raise_for_status()
        cache[row["item_id"]] = " ".join(ocr_tesseract(crop_label(r.content)).split())
        return cache[row["item_id"]]
    except Exception as e:
        print(f"  WARN {row['item_id']}: label not read ({str(e)[:80]})")
        return ""


class Catalog:
    def __init__(self):
        self.by_cn, self.inv, _, _ = tm.build_index()
        self.cards = {c["id"]: c for group in self.by_cn.values() for c in group}
        self.c1 = {i for i, c in self.cards.items() if c.get("set_id") == C1_SET}
        self.c1_split = {i for i in self.c1 if self.cards[i]["name"] in C1_TWO_SIDED}

    def name(self, card_id):
        c = self.cards.get(card_id)
        if not c:
            return "(unattributed)"
        v = f" - {c['version']}" if c.get("version") else ""
        return f"{c['name']}{v} #{c.get('collector_number')}"

    def original(self, row):
        """What the title-only matcher picks: best_match is the step BEFORE the
        pair rule, so this is what put an untouched row where it is."""
        best = tm.best_match(row.get("title") or "", self.by_cn, self.inv, row.get("sold_date"))[0]
        return best


def evidence(row, pair, rulings, labels):
    """-> (finish or None, source)."""
    ruled = rulings.get(row["item_id"])
    if ruled and "finish" in ruled:
        return ruled["finish"], "ruling"
    return cf.decide(row.get("title") or "", labels.get(row["item_id"], ""), None, pair)


def plan(rows, cat, rulings, labels, reported):
    """Pure given its inputs. -> (changes, notes). A change is (row, new_values, why)."""
    changes, notes = [], collections.defaultdict(list)
    for row in rows:
        iid, cid, title = row["item_id"], row.get("card_id"), row.get("title") or ""
        by_hand = (iid in reported or iid.startswith("priv_")
                   or row.get("source_query") == "private_sale"
                   or row.get("exclude_reason") == "manual")
        ruled = rulings.get(iid, {})
        if ruled.get("leave"):
            if cid and not row.get("excluded"):
                notes["cannot-tell"].append(row)
            continue

        if not cid:
            if by_hand or row.get("exclude_reason") or exclude_reason_for(title) or tm.is_nonsingle(title):
                continue
            seen = []

            def pick(pair, row=row):
                f, src = evidence(row, pair, rulings, labels)
                seen.append(src)
                return f

            card = tm.match_one(title, cat.by_cn, cat.inv, row.get("sold_date"), pick=pick)[0]
            if not seen:
                continue  # not a pair card: rematch_graded_unmatched's job
            if not card:
                notes["cannot-tell (unattributed)"].append(row)
                continue
            new = {"card_id": card["id"], "printing": printing_for(card["id"], title)
                   or FINISH_LABEL[cf.FINISH_BY_NUMBER[card["_set"]][card["_cn"]]],
                   "cn_conflict": False}
            if row.get("grade") is not None and row.get("sale_price") is not None:
                new["excluded"] = False
            changes.append((row, new, "attribute:" + seen[-1]))
            continue

        card = cat.cards.get(cid)
        if not card:
            continue
        if row.get("excluded"):
            continue

        if ruled.get("exclude") or ruled.get("card"):  # a lot, or another card's slab
            if by_hand:
                notes["hand-set, evidence disagrees"].append(row)
            elif ruled.get("exclude"):
                changes.append((row, {"excluded": True, "exclude_reason": ruled["exclude"]},
                                "exclude:ruling"))
            elif ruled["card"] != cid:
                target = cat.cards[ruled["card"]]
                printing = ruled.get("printing") or FINISH_LABEL[
                    cf.FINISH_BY_NUMBER[target["_set"]][target["_cn"]]]
                changes.append((row, {"card_id": ruled["card"], "printing": printing},
                                "move:ruling"))
            continue

        pair = card.get("_pair")
        if pair:
            finish, src = evidence(row, pair, rulings, labels)
            if not finish:
                notes["cannot-tell"].append(row)
                continue
            target = pair[finish]
            if target["id"] != cid:
                original = cat.original(row)
                if by_hand or (original and original["id"] != cid):
                    notes["hand-set, evidence disagrees"].append(row)
                    continue
                changes.append((row, {"card_id": target["id"], "printing": FINISH_LABEL[finish]},
                                "move:" + src))
            elif row.get("printing") not in (None, FINISH_LABEL[finish]) and not by_hand:
                # Right card, but the label on the row says the other finish.
                changes.append((row, {"printing": FINISH_LABEL[finish]}, "relabel:" + src))
            else:
                notes["right"].append(row)
            continue

        if cid in cat.c1_split:  # one card, two printings
            if "printing" in ruled:
                want, src = ruled["printing"], "ruling"
            else:
                want, src = c1_label(labels.get(iid, "")), "label"
            have = row.get("printing")
            if src != "ruling" and JA_RE.search(f"{title} {labels.get(iid, '')}"):
                notes["Japanese slab, left"].append(row)
            elif not want:
                notes["C1 label unread"].append(row)
            elif want == have:
                notes["right"].append(row)
            elif by_hand or (src != "ruling" and have is not None
                             and have != printing_for(cid, title)
                             and have != c1_label(row.get("slab_ocr"))):
                notes["hand-set, evidence disagrees"].append(row)
            else:
                changes.append((row, {"printing": want},
                                ("fill" if have is None else "flip") + ":" + src))
    return changes, notes


def summary(rows, cat, card_ids):
    """(card, C1 printing) -> [visible sales, PSA 10 median]."""
    out = collections.defaultdict(list)
    for r in rows:
        cid = r.get("card_id")
        if cid in card_ids and not r.get("excluded"):
            bucket = (r.get("printing") or "unlabelled") if cid in cat.c1 else ""
            out[(cid, bucket)].append(r)
    res = {}
    for key, group in out.items():
        tens = [float(r["sale_price"]) for r in group
                if r.get("grader") == "PSA" and r.get("grade") == "10" and r.get("sale_price")]
        res[key] = (len(group), statistics.median(tens) if tens else None, len(tens))
    return res


def print_table(before, after, changes, cat):
    """Challenge cards only: a booster card's other sales were never read here,
    so a median for one would be made of the moved rows alone."""
    challenge = {i for i, c in cat.cards.items() if c.get("_pair")} | cat.c1
    wrong = collections.Counter()
    for r, new, why in changes:
        if why.startswith(("move", "flip", "exclude")):
            bucket = (r.get("printing") or "unlabelled") if r.get("card_id") in cat.c1 else ""
            wrong[(r.get("card_id"), bucket)] += 1
    print(f"\n{'card':46s} {'printing':10s} {'wrong':>5s} {'sales':>11s}   PSA 10 median (n)")
    keys = sorted((k for k in set(before) | set(after) if k[0] in challenge),
                  key=lambda k: (cat.name(k[0]).split(" #")[0],
                                                          cat.name(k[0]), k[1]))
    fmt = lambda t: "-" if not t or t[1] is None else f"${t[1]:,.0f} ({t[2]})"
    for k in keys:
        b, a = before.get(k), after.get(k)
        print(f"{cat.name(k[0])[:46]:46s} {k[1]:10s} {wrong[k]:5d} "
              f"{(b or (0,))[0]:4d} -> {(a or (0,))[0]:4d}   {fmt(b)} -> {fmt(a)}")
    elsewhere = collections.Counter(new["card_id"] for r, new, why in changes
                                    if new.get("card_id") and new["card_id"] not in challenge)
    if elsewhere:
        print("slabs of ordinary cards, moved off a Challenge card: "
              + ", ".join(f"{cat.name(c)} ({n})" for c, n in elsewhere.most_common()))


def patch(item_id, expect, body):
    """Write only if the row still reads as it did when it was judged."""
    params = {"item_id": "eq." + str(item_id)}
    for col in ("card_id", "printing"):
        params[col] = "is.null" if expect.get(col) is None else "eq." + expect[col]
    r = requests.patch(f"{SB_URL}/rest/v1/graded_sales", timeout=30, params=params, json=body,
                       headers={**HEAD, "Content-Type": "application/json",
                                "Prefer": "return=representation"})
    r.raise_for_status()
    return len(r.json())


def refresh():
    r = requests.post(f"{SB_URL}/rest/v1/rpc/refresh_graded_sales_rollup",
                      headers={**HEAD, "Content-Type": "application/json"}, json={}, timeout=330)
    print(f"rollup refresh HTTP {r.status_code}")


def undo(path, commit):
    records = json.loads(Path(path).read_text(encoding="utf-8"))
    print(f"{len(records)} row(s) in {path}")
    if not commit:
        print("DRY RUN - add --commit to restore.")
        return
    done = sum(patch(rec["item_id"], {**rec["old"], **rec["new"]}, rec["old"]) for rec in records)
    print(f"restored {done} of {len(records)} (the rest changed again since, and were left)")
    refresh()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--commit", action="store_true")
    ap.add_argument("--unattributed", action="store_true",
                    help="only rows with no card: safe to run after every load")
    ap.add_argument("--undo", metavar="BACKUP_JSON")
    ap.add_argument("--workers", type=int, default=10)
    ap.add_argument("--sample", type=int, default=20)
    args = ap.parse_args()
    if args.undo:
        return undo(args.undo, args.commit)

    cat = Catalog()
    rulings = {}
    if RULINGS_FILE.exists():
        rulings = json.loads(RULINGS_FILE.read_text(encoding="utf-8"))["rulings"]
    pair_ids = {i for i, c in cat.cards.items() if c.get("_pair")}
    ruled_ids = {i for i, v in rulings.items() if v.get("card")}

    rows = get_all("graded_sales", select=SELECT, order="item_id", card_id="is.null")
    if not args.unattributed:
        wanted = ",".join(sorted(pair_ids | cat.c1))
        rows += get_all("graded_sales", select=SELECT, order="item_id", card_id=f"in.({wanted})")
        extra = sorted(ruled_ids - {r["item_id"] for r in rows})
        if extra:
            rows += get_all("graded_sales", select=SELECT, order="item_id",
                            item_id=f"in.({','.join(extra)})")
    reported = {r["item_id"] for r in get_all("graded_sale_reports", select="item_id",
                                               order="report_id")}

    # Read a label only where it can decide something.
    need = []
    for r in rows:
        if r["item_id"] in rulings:
            continue
        cid = r.get("card_id")
        if cid:
            if not r.get("excluded") and (cid in pair_ids or cid in cat.c1_split):
                need.append(r)
        elif not r.get("exclude_reason"):
            best = cat.original(r)
            if best and best.get("_pair"):
                need.append(r)
    cache = json.loads(LABEL_CACHE.read_text(encoding="utf-8")) if LABEL_CACHE.exists() else {}
    saved = sum(1 for r in need if r.get("slab_ocr") or r["item_id"] in cache)
    print(f"{len(rows)} rows considered; labels: {saved} saved, {len(need) - saved} to read", flush=True)
    labels = {}
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, args.workers)) as ex:
        for i, (r, text) in enumerate(zip(need, ex.map(lambda r: read_label(r, cache), need)), 1):
            labels[r["item_id"]] = text
            if i % 100 == 0 or i == len(need):
                LABEL_CACHE.write_text(json.dumps(dict(cache)), encoding="utf-8")
                print(f"  {i}/{len(need)}", flush=True)

    changes, notes = plan(rows, cat, rulings, labels, reported)

    print("\n" + "=" * 72)
    for why, n in sorted(collections.Counter(w for _, _, w in changes).items()):
        print(f"  {n:5d}  {why}")
    for k, v in sorted(notes.items()):
        print(f"  {len(v):5d}  (unchanged) {k}")
    print(f"  {len(changes):5d}  ROWS TO CHANGE")
    print("=" * 72)

    touched = {r.get("card_id") for r, _, _ in changes} | {n.get("card_id") for _, n, _ in changes}
    touched.discard(None)
    after_rows = {r["item_id"]: r for r in rows}
    for r, new, _ in changes:
        after_rows[r["item_id"]] = {**r, **new}
    if not args.unattributed:
        print_table(summary(rows, cat, touched), summary(after_rows.values(), cat, touched),
                    changes, cat)

    print(f"\nsample (highest priced {args.sample}):")
    for r, new, why in sorted(changes, key=lambda c: -float(c[0].get("sale_price") or 0))[:args.sample]:
        dest = cat.name(new.get("card_id") or r.get("card_id"))
        print(f"  {r['item_id']:>13s} ${float(r.get('sale_price') or 0):>8,.0f} {why:22s} "
              f"{cat.name(r.get('card_id'))[-26:]:>26s}/{r.get('printing') or '-':8s} -> "
              f"{dest[-26:]}/{new.get('printing', r.get('printing'))}")
    for key in ("hand-set, evidence disagrees", "cannot-tell", "cannot-tell (unattributed)"):
        if notes.get(key):
            print(f"\n{key} ({len(notes[key])}):")
            for r in sorted(notes[key], key=lambda r: -float(r.get("sale_price") or 0))[:40]:
                print(f"  {r['item_id']:>13s} ${float(r.get('sale_price') or 0):>8,.0f} "
                      f"{cat.name(r.get('card_id'))[-28:]:28s} {(r.get('title') or '')[:70]}")

    if not args.commit:
        print(f"\nDRY RUN - nothing written. Re-run with --commit to apply {len(changes)} changes.")
        return
    if not changes:
        return
    stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
    backup = BACKUP_DIR / f"challenge_finish_{stamp}.json"
    backup.write_text(json.dumps([
        {"item_id": r["item_id"], "why": why, "new": new,
         "old": {k: r.get(k) for k in {"card_id", "printing", *new}}}
        for r, new, why in changes], indent=1), encoding="utf-8")
    print(f"\nold values saved to {backup}")
    done = sum(patch(r["item_id"], r, new) for r, new, _ in changes)
    print(f"changed {done} of {len(changes)} (any other row changed since it was read)")
    refresh()

    if not args.unattributed:
        ids = [r["item_id"] for r, _, _ in changes]
        fresh = {r["item_id"]: r for r in rows}
        for i in range(0, len(ids), 100):
            for r in get_all("graded_sales", select=SELECT, order="item_id",
                             item_id=f"in.({','.join(ids[i:i + 100])})"):
                fresh[r["item_id"]] = r
        print("\nAFTER (read back from the database):")
        print_table(summary(rows, cat, touched), summary(fresh.values(), cat, touched), changes, cat)


if __name__ == "__main__":
    main()
