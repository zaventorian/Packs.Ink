"""
load_lorcast.py — one-shot loader for Lorcana card + set metadata from Lorcast.

Idempotent: re-run any time Lorcast adds a new set or card. Existing rows are
upserted on primary key.

Usage:
    pip install -r requirements.txt
    cp .env.example .env   # then edit .env with your Supabase URL + secret key
    python load_lorcast.py

What it loads:
    - public.sets:   one row per Lorcana set
    - public.cards:  one row per unique card (with tcgplayer_product_id when present)

What it does NOT load:
    - prices_daily — that's TCGCSV's job (separate script)
"""
from __future__ import annotations

import time
from typing import Any

import requests
from dotenv import load_dotenv

from official_art import keep_official
from supabase_client import Supabase

LORCAST_BASE = "https://api.lorcast.com/v0"

# Lorcast publishes rarity as "Super_rare" (snake_case). Every UI surface
# expects "Super Rare" (titled, space). Normalize on insert so the rare-leg
# movers banner + screener rarity filters don't silently miss SR rows.
_RARITY_CANONICAL = {
    "common":     "Common",
    "uncommon":   "Uncommon",
    "rare":       "Rare",
    "super_rare": "Super Rare",
    "super rare": "Super Rare",
    "legendary":  "Legendary",
    "enchanted":  "Enchanted",
    "epic":       "Epic",
    "iconic":     "Iconic",
    "promo":      "Promo",
}


def _normalize_rarity(r: str | None) -> str | None:
    if not r:
        return r
    return _RARITY_CANONICAL.get(str(r).lower(), r)


# An Illumineer's Quest (set codes Q1, Q2, Q3 ...) is a co-op board game in a
# box; its cards are scenario components, not promos. Lorcast files them as
# Promo, which put them in every promo list on the site. Their rarity is
# "Quest" (migration 179), and this keeps the daily load from reverting it.
def _is_quest_code(code: str | None) -> bool:
    c = (code or "").strip().upper()
    return len(c) > 1 and c[0] == "Q" and c[1:].isdigit()


# Lorcast's own typos, corrected against the printed card. Lorcast owns these
# rows and this load runs daily, so a fix made in the database is undone the
# next evening; it has to live here. Keyed on Lorcast's card id. Each field
# names the value it REPLACES, so once Lorcast fixes the typo (or changes the
# field to anything else) the entry stops applying and the run says it can go,
# instead of overwriting a value it never saw. A correction to a NAME must be
# matched by the TCG_PID_OVERRIDES keys (Index.html + patch_pid_overrides.py),
# which are built from name + version.
CARD_CORRECTIONS: dict[str, dict[str, tuple[str, str]]] = {
    # Hyperia City #20: the card reads RUSSELL.
    "crd_fa5f0ceced414c31a886670d84e5a6c7": {"name": ("Russel", "Russell")},
    # Hyperia City #68: the card reads Magical Market.
    "crd_ac48e83f0cec4636ae8d4db35632ba27": {"version": ("Magical Markey", "Magical Market")},
    # Attack of the Vine! #239 Rapunzel & Flynn Rider (Enchanted): Lorcast's English
    # record serves the GERMAN scan. The official gallery's English print is in the
    # card-art bucket (uploaded 2026-11-25).
    "crd_c9705013eab04705818153d8e3419f5b": {
        f"image_{size}": (f"https://cards.lorcast.io/card/digital/{size}/crd_c9705013eab04705818153d8e3419f5b.avif?1783190969",
                          "https://umwqowkiatjjltologrd.supabase.co/storage/v1/object/public/card-art/lorcast-fix/13-239.jpg?v=974c5372")
        for size in ("small", "normal", "large")
    },
}


def apply_corrections(row: dict, stale: list[str] | None = None) -> dict:
    """Apply CARD_CORRECTIONS to one transformed row, in place. A field that no
    longer holds the value being corrected is left as Lorcast has it and
    reported in `stale`."""
    for field, (wrong, right) in (CARD_CORRECTIONS.get(row.get("id")) or {}).items():
        if row.get(field) == wrong:
            row[field] = right
        elif stale is not None:
            stale.append(f"{row['id']} {field}: Lorcast now says {row.get(field)!r} (we would write {right!r})")
    return row


def get_json(url: str) -> Any:
    last_err: Exception | None = None
    for attempt in range(3):
        try:
            r = requests.get(url, timeout=30)
            r.raise_for_status()
            return r.json()
        except requests.RequestException as e:
            last_err = e
            if attempt == 2:
                break
            wait = 2 ** attempt
            print(f"  retry in {wait}s ({e})")
            time.sleep(wait)
    raise last_err  # type: ignore[misc]


def transform_set(s: dict) -> dict:
    return {
        "id": s["id"],
        "code": s.get("code"),
        "name": s["name"],
        "released_at": s.get("released_at"),
        "card_count": s.get("card_count"),
    }


def transform_card(c: dict, set_id: str, set_code: str | None = None,
                   stale: list[str] | None = None) -> dict:
    imgs = (c.get("image_uris") or {}).get("digital") or {}
    raw_type = c.get("type")
    if isinstance(raw_type, list):
        # Lorcana songs come back as ["Action", "Song"] — keep both so the
        # client can bucket them as Songs separately from plain Actions. We
        # store the joined form "Action - Song" (also what TCGCSV uses).
        if raw_type:
            non_song = [t for t in raw_type if t != "Song"]
            if "Song" in raw_type and non_song:
                card_type = non_song[0] + " - Song"
            else:
                card_type = raw_type[0]
        else:
            card_type = None
    else:
        card_type = raw_type
    # Inks: Lorcast returns `inks: ["Emerald", "Sapphire"]` for dual-ink
    # cards (with `ink: null`) and `inks: ["Amber"]` (or similar) for
    # single-ink. We store the full array under `inks` and keep the
    # legacy scalar `ink` populated with the first entry for backwards
    # compatibility with code that hasn't migrated yet.
    inks = c.get("inks")
    if not inks:
        single = c.get("ink")
        inks = [single] if single else None
    primary_ink = inks[0] if inks else None

    illustrators = c.get("illustrators")
    if illustrators and not isinstance(illustrators, list):
        illustrators = [illustrators]

    return apply_corrections({
        "id": c["id"],
        "set_id": set_id,
        "name": c["name"],
        "version": c.get("version"),
        "collector_number": c.get("collector_number"),
        "rarity": "Quest" if _is_quest_code(set_code) else _normalize_rarity(c.get("rarity")),
        "ink": primary_ink,
        "inks": inks,
        "cost": c.get("cost"),
        "inkable": c.get("inkwell"),  # Lorcast's field name; we store it as `inkable`
        "card_type": card_type,
        "strength":  c.get("strength"),
        "willpower": c.get("willpower"),
        "lore":      c.get("lore"),
        "move_cost": c.get("move_cost"),
        "classifications": c.get("classifications"),
        "illustrators": illustrators,
        "text": c.get("text"),
        "flavor_text": c.get("flavor_text"),
        "tcgplayer_product_id": c.get("tcgplayer_id"),
        "image_small": imgs.get("small"),
        "image_normal": imgs.get("normal"),
        "image_large": imgs.get("large"),
    }, stale)


def main() -> None:
    load_dotenv()
    sb = Supabase()

    print("Fetching sets from Lorcast...")
    sets_resp = get_json(f"{LORCAST_BASE}/sets")
    sets = sets_resp.get("results") if isinstance(sets_resp, dict) and "results" in sets_resp else sets_resp
    print(f"  found {len(sets)} sets")

    set_rows = [transform_set(s) for s in sets]

    # `sets.code` carries its own UNIQUE constraint on top of the `id` PK this
    # upsert conflicts on. That's normally harmless — Lorcast's id is stable —
    # but a hand-minted set (e.g. set_curators_cc1, migration 107, made before
    # Lorcast indexed Curator's Collection) can collide on `code` once Lorcast
    # later publishes the same physical set under ITS OWN id. On_conflict=id
    # then tries an INSERT for a "new" id and 23505s on the code index, which
    # crashed this whole daily job (see catalog_watch.json's missing_set ack
    # for CC1 — converging the two ids is a deliberate call for the
    # promo-printing-policy review, not something this loader should do on
    # its own). Detect + skip any such incoming row rather than let one
    # collision take down every other set's card refresh.
    existing = sb.select("sets", columns="id,code")
    existing_by_code: dict[str, str] = {
        r["code"]: r["id"] for r in existing if r.get("code")
    }
    skipped_ids: set[str] = set()
    filtered_set_rows = []
    for row in set_rows:
        code = row.get("code")
        existing_id = existing_by_code.get(code) if code else None
        if existing_id and existing_id != row["id"]:
            print(
                f"  SKIP set {row['id']} ({row.get('name')}): code {code!r} "
                f"already used by {existing_id} — see catalog_watch.json missing_set ack"
            )
            skipped_ids.add(row["id"])
            continue
        filtered_set_rows.append(row)
    sb.upsert("sets", filtered_set_rows, on_conflict="id")

    all_card_rows: list[dict] = []
    missing_tcg = 0
    stale: list[str] = []

    for s in sets:
        sid = s["id"]
        sname = s.get("name", sid)
        if sid in skipped_ids:
            # cards.set_id references sets(id) — the set row above was never
            # inserted, so its cards would FK-violate. Skip them too; they
            # stay reachable under our own hand-minted set id until the
            # promo-printing-policy review decides whether to converge.
            print(f"  SKIP cards for {sname} (set row skipped above)")
            continue
        print(f"Fetching cards for set: {sname}")
        cards_resp = get_json(f"{LORCAST_BASE}/sets/{sid}/cards")
        cards = cards_resp.get("results") if isinstance(cards_resp, dict) and "results" in cards_resp else cards_resp
        print(f"  {len(cards)} cards")
        for c in cards:
            row = transform_card(c, sid, s.get("code"), stale)
            if row["tcgplayer_product_id"] is None:
                missing_tcg += 1
            all_card_rows.append(row)

    for line in stale:
        print(f"  CARD_CORRECTIONS entry no longer applies, remove it: {line}")
    print(f"\nTotal cards: {len(all_card_rows)} (missing tcgplayer_id: {missing_tcg})")
    sb.upsert("cards", keep_official(sb, all_card_rows), on_conflict="id")

    print("\nDone.")


if __name__ == "__main__":
    main()
