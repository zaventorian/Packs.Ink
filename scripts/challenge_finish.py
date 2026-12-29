"""
challenge_finish.py — which of a Challenge promo's two cards a graded sale is.

From Lorcana Challenge season 2 on, the foil and the non-foil of one promo are
separate cards at separate collector numbers (Pegasus: 1/C2 foil, 5/C2
non-foil), with the same name, version and set. So the usual evidence cannot
tell them apart, and a title that named no number landed on whichever card the
catalog listed first -- which was the non-foil, so foil slabs priced it.

This module is the one place that decides. It refuses rather than guesses:

  title  a number that is one of the pair's ("5/C2", "#1"), else a word that
         names the finish (foil, top prize, prize wall, non-foil)
  slab   the number PSA prints on the label ("EN C2  #1"), else the words
         under it: PRIZE WALL, TOP n, or (season 2 only) PARTICIPATION

"PARTICIPATION" is deliberately NOT a title word: PSA prints it on the FOIL
1/C2 slabs, and sellers use it for either. Every label that could be read with
both a number and that word said #1 (31 of 31, 2026-12-28), and tesseract
often mangles the "#1" itself ("71", "a1"), so the word is what is left.

Season 1 is different (one card, two printings) and is not handled here; it is
read off `printing` by terapeak_load.printing_of.

Pure: no network, no environment. Guarded by scripts/test_challenge_finish.py.
"""
from __future__ import annotations

import collections
import re


# Shared with terapeak_load.printing_of, which explains each of them.
TOP_PRIZE_RE = re.compile(r"\btop\s*(?:prize|4|8|16|32|64)\b|\bcontinentals\b", re.I)
PRIZE_WALL_RE = re.compile(r"\bprize\s*wall\b|\bside\s*event\b", re.I)
NON_FOIL_RE = re.compile(r"\b(?:non?|not|n/)[\s\-./]*foil")

# Catalog set name -> {collector number: finish}. Mirrors
# CHALLENGE_FINISH_BY_NUMBER in Index.html; the guard fails if they drift.
FINISH_BY_NUMBER = {
    "Lorcana Challenge Year 3": {
        "1": "foil", "2": "foil", "3": "foil", "4": "foil",
        "5": "normal", "6": "normal", "7": "normal", "8": "normal",
        "9": "normal", "10": "normal",
        "11": "foil", "12": "foil", "13": "foil", "14": "foil", "19": "foil",
        "15": "normal", "16": "normal", "17": "normal", "18": "normal",
        "20": "normal",
    },
    "Lorcana Challenge Promo (C3)": {
        "1": "normal", "2": "normal", "3": "normal", "4": "normal",
        "5": "normal", "11": "normal",
        "13": "foil", "14": "foil", "15": "foil", "16": "foil", "17": "foil",
        "23": "foil",
    },
}

# PSA's own season 2 label, where PARTICIPATION means the foil.
C2_PARTICIPATION_RE = re.compile(r"\bEN\s*C2\b.*TICIPAT", re.I)
FOIL_WORD_RE = re.compile(r"foil|\bholo", re.I)


def link_pairs(cards):
    """Give each card of a foil/non-foil pair a "_pair" = {finish: card} entry.

    `cards` are the matcher's index dicts (name, version, _set, _cn). A pair is
    two cards of one Challenge set with the same name and version and one finish
    each; anything else (Dragon Fire 9/C2, which has no foil) is left alone."""
    groups = collections.defaultdict(list)
    for c in cards:
        if c.get("_set") in FINISH_BY_NUMBER:
            key = (c["_set"], (c.get("name") or "").lower(), (c.get("version") or "").lower())
            groups[key].append(c)
    for (setname, _, _), group in groups.items():
        finishes = {FINISH_BY_NUMBER[setname].get(c["_cn"]): c for c in group}
        if len(group) == 2 and set(finishes) == {"foil", "normal"}:
            for c in group:
                c["_pair"] = finishes


def _by_number(numbers, pair):
    hits = {f for f, c in pair.items() if c["_cn"] in numbers}
    return hits.pop() if len(hits) == 1 else None


def _title_numbers(title):
    """Numbers written as a collector number: "5/C2", "#4C2", "#1". A serial
    ("#033/500") or a PSA cert number is not one."""
    out = set()
    for m in re.finditer(r"(?<![\d.])(\d{1,2})\s*/\s*c\s*\d", title, re.I):
        out.add(str(int(m.group(1))))
    for m in re.finditer(r"#\s*(\d{1,2})(?![\d]|\s*/\s*\d)", title):
        out.add(str(int(m.group(1))))
    return out


def title_finish(title, pair):
    """"foil", "normal" or None (the title does not say)."""
    t = title or ""
    hit = _by_number(_title_numbers(t), pair)
    if hit:
        return hit
    if NON_FOIL_RE.search(t.lower()) or PRIZE_WALL_RE.search(t):
        return "normal"
    if FOIL_WORD_RE.search(t) or TOP_PRIZE_RE.search(t):
        return "foil"
    return None


def label_finish(ocr_text, pair):
    """The same question asked of the slab's printed label.

    PSA prints "... LORCANA EN C2   #1" on the label's first line. The card
    under it can be read too ("5/C2"), so both forms count, but they must agree.
    A grade is never read as a number: it has neither "#" nor "/C"."""
    t = " ".join((ocr_text or "").split())
    if not t:
        return None
    hit = _by_number(_title_numbers(t), pair)
    if hit:
        return hit
    if PRIZE_WALL_RE.search(t):
        return "normal"
    if TOP_PRIZE_RE.search(t) or C2_PARTICIPATION_RE.search(t):
        return "foil"
    return None


def decide(title, ocr_text, current_cn, pair):
    """-> (finish, source). The slab label outranks the title; a title that
    contradicts the label is reported as source "label-over-title"."""
    lab = label_finish(ocr_text, pair)
    tit = title_finish(title, pair)
    if lab:
        return lab, ("label-over-title" if tit and tit != lab else "label")
    if tit:
        return tit, "title"
    return None, "unknown"
