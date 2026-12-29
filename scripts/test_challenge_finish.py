"""Guard for Challenge promo foil / non-foil pairs. No network — synthetic catalog,
titles and label text verbatim from graded_sales and its listing photos.

Run: python scripts/test_challenge_finish.py

From season 2 on the two finishes are two cards (Pegasus 1/C2 foil, 5/C2
non-foil). A title naming no number used to land on whichever the catalog listed
first, which was the non-foil: foil slabs priced it. Both directions are pinned,
and so is the refusal -- a title that says neither must name no card.
"""
import collections
import json
import os
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
os.environ.setdefault("SUPABASE_URL", "https://example.invalid")
os.environ.setdefault("SUPABASE_SERVICE_KEY", "test-key")
import challenge_finish as cf  # noqa: E402
import terapeak_match as tm  # noqa: E402

C2 = "Lorcana Challenge Year 3"
# Catalog order matters: the non-foil comes FIRST, as it does live (crd_6da < crd_6fd).
CARDS = [
    ("peg5", "Pegasus", "Gift for Hercules", "5", C2),
    ("peg1", "Pegasus", "Gift for Hercules", "1", C2),
    ("dino16", "Down In New Orleans", None, "16", C2),
    ("dino12", "Down in New Orleans", None, "12", C2),
    ("fire9", "Dragon Fire", None, "9", C2),
]


def build():
    by_cn = collections.defaultdict(list)
    inv = collections.defaultdict(list)
    cat = []
    for cid, name, version, cn, setname in CARDS:
        c = {"id": cid, "name": name, "version": version, "collector_number": cn,
             "rarity": "Promo", "_set": setname, "_rarity": "Promo",
             "_cn": tm.norm_cn(cn), "_tok": tm.toks(name) | tm.toks(version)}
        cat.append(c)
        by_cn[c["_cn"]].append(c)
        for tk in c["_tok"]:
            inv[tk].append(c)
    cf.link_pairs(cat)
    return by_cn, inv, {c["id"]: c for c in cat}


PEG = "2025 DISNEY LORCANA EN C2-LORCANA CHALLENGE PROMO PEGASUS - GIFT FOR HERCULES PSA 10"

TITLES = [
    ("Disney Lorcana Pegasus Gift for Hercules #1 Participation Foil PSA 10", "peg1", "number"),
    ("Disney Lorcana Pegasus Gift For Hercules Challenge Promo 1 C2 Foil PSA 10", "peg1", "finish word"),
    ("Disney Lorcana Pegasus Gift For Hercules Prize Wall Promo #5/C2 PSA 10 Gem Mint", "peg5", "number"),
    ("Disney Lorcana BGS 9.5 Pegasus Gift For Hercules Prize Wall Promo #5/C2 Foil", "peg5",
     "the number outranks a wrong finish word"),
    ("2025 DISNEY LORCANA CHALLENGE NON-FOIL PROMO PEGASUS - GIFT FOR HERCULES PSA 9", "peg5", "non-foil"),
    ("2025 LORCANA CHALLENGE PROMO TOP PRIZE #1/C2 PEGASUS GIFT FOR HERCULES TAG 9", "peg1", "number"),
    ("2025 DISNEY LORCANA CHALL TOP PRIZE PROMO PEGASUS GIFT FOR HERCULES TAG 9", "peg1", "top prize"),
    (PEG, None, "names neither: refuse"),
    ("2025 DISNEY LORCANA EN C2 PARTICIPATION PROMO PEGASUS GIFT FOR HERCULES PSA 10", None,
     "PSA prints PARTICIPATION on the FOIL, sellers use it for both"),
    ("Lorcana C2 Down in New Orleans Foil Challenge Promo PSA 10", "dino12",
     "the two rows capitalise the name differently"),
    ("Lorcana C2 Dragon Fire Challenge Promo PSA 10", "fire9", "no foil twin: unchanged"),
]

# (title, slab label OCR, stored cn, finish, source)
LABELS = [
    (PEG, "2025 DISNEY LORCANA EN C2 #1 PEGASUS GEM MT PARTICIPATION 10 157284239", "5", "foil", "label"),
    (PEG, "2025 DISNEY LORCANA EN C2 #5 PEGASUS GEM MT PRIZE WALL EXCLUSIVE 10 158376452", "1",
     "normal", "label"),
    (PEG, "PEGASUS PRIZE WALL EXCLUSIVE GEM MT 10", "1", "normal", "label"),
    # the number is mangled; the words under it are what is left
    (PEG, "2025 DISNEY LORCANA EN C2 71 PEGASUS GEM MT PARTICIPATION 10", "5", "foil", "label"),
    (PEG, "2025 DISNEY LORCANA EN C2 a1 PEGASUS GEM MT RTICIPATION", "5", "foil", "label"),
    (PEG, "2025 DISNEY LORCANA EN C2 PEGASUS TOP 32 GEM MT 10", "5", "foil", "label"),
    (PEG, "2024 DISNEY LORCANA EN C1 PEGASUS PARTICIPATION GEM MT 10", "5", None, "unknown"),
    ("Pegasus Foil Promo 1/C2 PSA 10", "2025 DISNEY LORCANA EN C2 #5 PEGASUS", "1", "normal",
     "label-over-title"),
    (PEG, "2025 DISNEY LORCANA EN C2 PEGASUS GEM MT 10 157284239", "5", None, "unknown"),
    ("Pegasus Foil PSA 10", "", "5", "foil", "title"),
]


def check_plan(by_cn, inv, cards):
    """What the correction script may and may not overwrite."""
    import resolve_challenge_finish as rc

    class Cat:
        def original(self, row):
            return tm.best_match(row["title"], by_cn, inv)[0]

    cat = Cat()
    cat.by_cn, cat.inv = by_cn, inv
    cat.cards = {**cards, "cin": {"id": "cin"}, "fire": {"id": "fire"}}
    cat.c1, cat.c1_split = {"cin", "fire"}, {"cin"}

    def row(iid, cid, **kw):
        return {"item_id": iid, "card_id": cid, "title": PEG, "printing": None, "excluded": False,
                "exclude_reason": None, "source_query": "", "slab_ocr": None, **kw}

    foil = "EN C2 #1 PEGASUS PARTICIPATION"
    rows = [row("wrong", "peg5"), row("reported", "peg5"), row("priv_1", "peg5"),
            row("manual", "peg5", exclude_reason="manual"), row("gone", "peg5", excluded=True),
            row("lot", "peg5"), row("fill", "cin", title="x"), row("foilonly", "fire", title="x"),
            row("ja", "cin", title="x"),
            row("unsure", "peg5"), row("new", None, excluded=True, grade="10", sale_price=1), row("detached", None, excluded=True)]
    labels = {r["item_id"]: foil for r in rows}
    labels.update({"fill": "EN C1 PRIZE WALL", "foilonly": "EN C1 PARTICIPATION",
                   "ja": "LORCANA JA C1 SIDE EVENT"})
    changes, _ = rc.plan(rows, cat, {"lot": {"exclude": "lot"}, "unsure": {"leave": "no"}}, labels, {"reported", "detached"})
    got = {r["item_id"]: new for r, new, _why in changes}
    want = {"wrong": {"card_id": "peg1", "printing": "Foil"},
            "lot": {"excluded": True, "exclude_reason": "lot"},
            "fill": {"printing": "Non-Foil"},
            "new": {"card_id": "peg1", "printing": "Foil", "cn_conflict": False, "excluded": False}}
    return [] if got == want else [f"  plan(): want={want}\n          got={got}"]


C1_LABELS = [
    ("2024 DISNEY LORCANA EN C1 CINDERELLA TOP PRIZE", "Foil"),
    ("Tournament Promos - 3/C1 Lorcana Challenge - Top Placement", "Foil"),
    ("CHALLENGE EVENT CINDERELLA TOP 32 PRIZE", "Foil"),
    ("CHALLENGE EVENT CINDERELLA - STOUTHEARTED P PRIZE WALL", "Non-Foil"),
    ("#9/C1 BAYMAX CHAMP. TURBO ZONE PRIZE", "Non-Foil"),
    ("2024 DISNEY LORCANA EN C1 BAYMAX SIDE EVENT", "Non-Foil"),
    ("Tournament Promos - 3/C1 Lorcana Challenge", None),
]


def check_c1_labels():
    import resolve_challenge_finish as rc

    return [f"  c1_label({t!r}) want={w} got={rc.c1_label(t)}"
            for t, w in C1_LABELS if rc.c1_label(t) != w]


def check_rulings():
    rulings = json.loads((HERE / "challenge_finish_rulings.json").read_text(encoding="utf-8"))["rulings"]
    bad = [i for i, v in rulings.items()
           if not (v.get("finish") in ("foil", "normal") or v.get("exclude") or v.get("card") or v.get("leave")
                   or v.get("printing") in ("Foil", "Non-Foil"))]
    return [f"  unreadable ruling(s): {bad}"] if bad else []


def main():
    by_cn, inv, cards = build()
    fails = []
    for title, want, note in TITLES:
        got, _conf, cnc = tm.match_one(title, by_cn, inv)
        gid = got["id"] if got else None
        if gid != want or cnc:
            fails.append(f"  {title[:76]}\n     want={want} got={gid} cn_conflict={cnc}  ({note})")

    pair = cards["peg1"]["_pair"]
    for title, ocr, cn, want, src in LABELS:
        got = cf.decide(title, ocr, cn, pair)
        if got != (want, src):
            fails.append(f"  decide({title[:40]!r}, {ocr[:50]!r}) want={(want, src)} got={got}")
    if "_pair" in cards["fire9"]:
        fails.append("  Dragon Fire 9/C2 has no foil twin and must not be paired")

    # The finish of each number is stated twice: here and on the site.
    src = (HERE.parent / "Index.html").read_text(encoding="utf-8")

    def js_map(body):
        return {n: f for n, f in re.findall(r'(\d+)\s*:\s*"(foil|normal)"', body)}

    year3 = js_map(re.search(r"const YEAR3_PRINTING_BY_NUMBER = \{(.*?)\n\};", src, re.S).group(1))
    block = re.search(r"const CHALLENGE_FINISH_BY_NUMBER = \{(.*?)\n\};", src, re.S).group(1)
    c2_line, c3_body = block.split('"Lorcana Challenge Promo (C3)"')
    site = {
        "Lorcana Challenge Year 3": {**year3, **js_map(c2_line)},
        "Lorcana Challenge Promo (C3)": js_map(c3_body),
    }
    for setname, want in site.items():
        have = cf.FINISH_BY_NUMBER.get(setname)
        if have != want:
            fails.append(f"  FINISH_BY_NUMBER[{setname!r}] drifted from Index.html: {have} != {want}")

    fails += check_plan(by_cn, inv, cards) + check_c1_labels() + check_rulings()

    if fails:
        print("FAIL")
        print("\n".join(fails))
        sys.exit(1)
    print(f"ok: {len(TITLES)} titles, {len(LABELS)} labels, finish map matches Index.html, "
          "hand-set rows are left alone")


if __name__ == "__main__":
    main()
