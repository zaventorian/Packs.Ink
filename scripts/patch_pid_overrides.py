"""
patch_pid_overrides.py — push the client-side TCG_PID_OVERRIDES into the
cards table so the card_prices_latest matview's INNER JOIN picks them up.

Client-side overrides in Index.html are great for hot-fixing display, but
the matview can't see them — its JOIN on cards.tcgplayer_product_id only
fires when the column is populated in the DB. After this script runs:

  1. cards.tcgplayer_product_id gets set/overwritten for each (name, cn)
     entry in OVERRIDES below.
  2. We refresh card_prices_latest so prices_daily rows for those pids
     start joining through.

Re-run anytime the OVERRIDES list in Index.html changes.

Every block runs even when an earlier one fails (one bad block must not cost
the others their pids), and the script then exits NON-ZERO. It used to swallow
every failure and exit 0 — and since load_lorcast.py nulls these pids nightly,
a failed patch left those cards priceless on a green run.

Usage:
    python scripts/patch_pid_overrides.py
"""
from __future__ import annotations

import os
import sys

from dotenv import load_dotenv

sys.path.insert(0, os.path.dirname(__file__))
from official_art import keep_official
from supabase_client import Supabase

# Keep in sync with TCG_PID_OVERRIDES in Index.html.
OVERRIDES = {
    "A Whole New World|10": 654595,
    "Mad Hatter - Unruly Eccentric|16": 679565,
    "Stitch - High Badness Level|35": 673336,
    "Scrooge McDuck - S.H.U.S.H. Agent|36": 683650,
    "Belle - Apprentice Inventor|37": 651391,
    "Mulan - Disguised Soldier|38": 661852,
    "Goofy - Set for Adventure|39": 678645,
    "Beast - Gracious Prince|40": 651393,
    "Belle - Accomplished Mystic|41": 647598,
    "Stitch - Carefree Snowboarder|42": 683651,
    "Ariel - Curious Traveler|43": 692413,
    "Maleficent - Imperious Traveler|44": 692476,
    "Cruella De Vil - Judgmental Traveler|45": 692477,
    "Queen of Hearts - Impatient Traveler|46": 692478,
    "Cinderella - Resourceful Traveler|47": 692479,
    "Pocahontas - Steadfast Traveler|48": 692480,
    "Lenny - Toy Binoculars|49": 692481,
    "Zipper - Tiny Helper|50": 692482,
    "Will o' the Wisp - Forest Spirit|51": 692483,
    # Promo Set 3 #52-55 — Wilds Unknown SC promos that Lorcast NOW indexes
    # (with tcgplayer_id null). Apply the pid to the Lorcast-indexed row instead
    # of minting a duplicate crd_custom_ row. The old crd_custom_ #52-55 rows
    # were deleted in supabase/107; #56 (Buzz - On the Way) stays a synthetic
    # card below because Lorcast still doesn't index it.
    "Dash Parr - Lava Runner|52": 692484,
    "Woody - Jungle Guide|53": 692485,          # SC Participant (Normal)
    "Woody - Jungle Guide|54": 692486,          # SC Championship (Holofoil)
    "Violet Parr - Learning New Powers|55": 692487,
    # Promo Set 3 #57 — Lorcast indexes it now (pid null). Was a REPRINT_PROMOS
    # crd_custom_ row; that duplicate was retired 2026-08-12 (same dance as
    # supabase/107 for #52-55).
    "Buzz Lightyear - Space Ranger|57": 692489,
    # PD1 #2-#8 (printed N/PD1, checked off the card faces 2026-09-18). Lorcast
    # indexes them with a null pid, so link them for prices.
    "Rapunzel - Ethereal Protector|2": 711443,       # Collection Starter Set promo
    "Pocahontas - Guiding the Tribe|3": 705068,
    "Vixey - Expert Fisher|4": 705072,
    "Buzz Lightyear - Providing Cover|5": 705073,
    "Boo - Energetic Child|6": 702706,
    "Merlin - Envisioning the Future|7": 705074,
    "Maximus - Relentless Stallion|8": 702707,
    # Promo Set 4 #9-#16 (printed N/P4). Lorcast indexed P4 on 2026-09-18 with
    # null pids. #12/#15/#16 used to be hand-built rows in a made-up
    # "Attack of the Vine! Promos" set under invented numbers (Tigger sat at #10,
    # which is really Meilin Lee's number) - retired by supabase/160.
    "Morph - Little Imitator|9": 705078,
    "Meilin Lee - Lead Vocalist|10": 705080,
    "Randall Boggs - Scary Smart|11": 705079,
    "Tigger - Hunny Barbarian|12": 705083,
    "Belle - Always Reading|13": 705082,
    "If I Didn't Have You|14": 705081,
    "Rapunzel - Escaping the Tower|15": 705084,     # Set Championship participant
    "Rapunzel - Escaping the Tower|16": 705085,     # Set Championship (Top 8, foil)
    "Mickey Mouse - Playful Sorcerer|7": 559564,
    "Iago - Out of Reach|8": 630086,
    "Mickey Mouse - True Friend|36": 653906,            # Promo Set 2 — Puzzle Promo
    "Tinker Bell - Snowflake Collector|33": 673334,     # Promo Set 3 — SC Participant
    "Tinker Bell - Snowflake Collector|34": 673333,     # Promo Set 3 — SC Championship (foil)
    "Hiro Hamada - Armor Designer|24":  620277,
    "Hiro Hamada - Armor Designer|24B": 620276,
    # Lorcana Challenge Year 3 (C2) — Lorcast indexes the card but leaves
    # tcgplayer_product_id null, so the Holofoil promo had no price. 695330 is
    # the (Foil) SKU. Without this the weekly Lorcast load reverts it to null.
    "Simba - Pride Protector|4": 695330,
    "Dragon Fire|9": 693401,                          # Lorcana Challenge Y3 (C2) — Lorcast pid null
    "Stitch - Carefree Snowboarder|207": 675380,      # Winterspell Epic — Lorcast pid null
    # D23 Collection #13 (the 2026 drop). TCGplayer lists it as "Hector" with no
    # accent (D23 Promos #13), so link_preorder_pids never matched the name and the
    # card sat priceless while the catalog watch reported it twice: once as a card
    # with no pid and once as a missing single.
    "Héctor Rivera - Gone to Pieces|13": 711361,
    # Lorcana Challenge Year 3 (C2) #15-#18. Lorcast indexes them with a null
    # pid; TCGplayer listed all four on 2026-09-01 in "Disney Lorcana Promo
    # Cards" under the same numbers, and the printed lines (15/C2 .. 18/C2)
    # were read off its photos. Note Lorcast's capital "In".
    "Stand Out|15": 712024,
    "Down In New Orleans|16": 712025,
    "The Headless Horseman - Cursed Rider|17": 712026,
    "Tinker Bell - Insistent Fairy|18": 712027,
    # Illumineer's Quest: The Great Hunny Rescue (Q3) foils numbered above their booster range;
    # Lorcast files them under the booster set with a null pid. Name + printed number read off TCGplayer 2026-10-04.
    "Christopher Robin - Hunny Sage|246": 721876,
    "Mr. Incredible - Super Strong|243": 721882,
    "Sven - Leaping Reindeer|243": 721891,
    "Violet Parr - Super Resilient|247": 721878,
    # PD1 #17 (printed 17/PD1, sold in The Great Hunny Rescue) and Q3 #19-#27, the
    # Vine encounter cards; TCGplayer listed them 2026-10-05, numbers read off its photos.
    "The Beanstalk - Onward and Upward|17": 722667,
    "Ming Lee - Made by the Vine|19": 722672,
    "Vine Cluster - Aggressive Chomper|20": 722673,
    "Vine Sprout - Flicker|21": 722674,
    "4*Town - Made by the Vine|22": 722675,
    "Vine Sprout - Bruiser|23": 722676,
    "Accelerated Growth|24": 722678,
    "Overwhelm|25": 722680,
    "Catastrophic Rupture|26": 722681,
    "Wild Growth|27": 722682,
    # Hyperia City: Lorcast misspells these two ("Russel", "Magical Markey") and has no pid
    # for either. load_lorcast.py CARD_CORRECTIONS writes the printed spelling, so these
    # keys use it too. 2026-10-05, re-keyed 2026-10-07.
    "Russell - Finding Adventure|20": 722370,
    "Merlin's Shop and Smithy - Magical Market|68": 722418,
    # PD1 #9-#14, the Hyperia City product promos. TCGplayer listed them 2026-10-16
    # (Disney Lorcana Promo Cards); printed 9/PD1 .. 14/PD1, read off its photos 2026-10-17.
    "Nick Wilde - Inquisitive Harbormaster|9": 722990,
    "Merlin - Ink Drop Tinkerer|10": 722992,
    "Above the Crowd|11": 722993,
    "Goofy - Dancing Superstar|12": 722994,
    "Judy Hopps - Day Camp Instructor|13": 722995,
    "Berlioz - Tiny Rascal|14": 722996,
    # Play Hub promos 1-5/RPH, Baymax 5/DIS and the Worlds 2026 Minnie 20/C2;
    # printed numbers read off TCGplayer's photos 2026-10-27 (intake).
    "Everyone Knows Juanita|1":             722997,
    "Tramp - Quick on His Feet|2":          722998,
    "Arthur - Novice Blacksmith|3":         722999,
    "Minnie Mouse - Urban Visionary|4":     723000,
    "Nick Wilde - Providing Backup|5":      723002,
    "Baymax - Lab Assistant|5":             723001,
    "Minnie Mouse - Amethyst Champion|20":  718568,
    # Beast 1/PD1, the prerelease promo; TCGplayer listed it 2026-11-11, number read off its photo (intake).
    "Beast - Snowfield Troublemaker|1":     732601,
    # Promo Set 4 #1, printed 1/P4 · EN · 14, read off TCGplayer's photo 2026-12-01 (intake).
    "Donald Duck - Taxi Driver|1":          735906,
    # Magical Places promos, printed 9/DIS, 11/DIS and 13/DIS, read off TCGplayer's
    # photos 2026-12-04 (intake). Moana 10/DIS and Lilo 12/DIS followed below.
    "Tamatoa - So Shiny!|9":                732638,
    "Maui - Stubborn Trickster|11":         732635,
    "Stitch - Little Trickster|13":         732637,
    # Moana 10/DIS and Lilo 12/DIS, read off TCGplayer's photos 2026-12-09 (intake).
    "Moana - Kakamora Leader|10":           732634,
    "Lilo - Patient Weaver|12":             732636,
}


def main() -> None:
    load_dotenv(os.path.join(os.path.dirname(__file__), ".env"))
    sb = Supabase()

    # Every block below records into this and carries on; main() exits non-zero
    # at the end if anything is in it.
    failed: list[str] = []

    print(f"Applying {len(OVERRIDES)} pid override(s)…")
    applied = 0
    already = 0
    missing = 0
    for key, pid in OVERRIDES.items():
        name, cn = key.rsplit("|", 1)
        # cards.name + cards.version recompose the override key. Search by
        # collector_number and either full name or "base|version".
        candidates = []
        if " - " in name:
            base, version = name.split(" - ", 1)
            candidates.append((base, version))
        else:
            candidates.append((name, None))

        matched_rows = []
        for cand_name, cand_version in candidates:
            filters = {
                "name": f"eq.{cand_name}",
                "collector_number": f"eq.{cn}",
            }
            if cand_version is not None:
                filters["version"] = f"eq.{cand_version}"
            try:
                rows = sb.select("cards", columns="id,name,version,collector_number,tcgplayer_product_id", filters=filters)
            except Exception as e:
                print(f"  ERR select {cand_name} #{cn}: {e}")
                failed.append(f"override select {name} #{cn}")
                rows = []
            if rows:
                matched_rows = rows
                break

        if not matched_rows:
            print(f"  skip (no card row): {name} #{cn}")
            missing += 1
            continue

        for row in matched_rows:
            if row.get("tcgplayer_product_id") == pid:
                already += 1
                continue
            try:
                sb.update("cards", match={"id": row["id"]}, patch={"tcgplayer_product_id": pid})
                print(f"  {row['id'][:18]}..  {name} #{cn}  -> {pid}  (was {row.get('tcgplayer_product_id')})")
                applied += 1
            except Exception as e:
                print(f"  ERR update {row['id']}: {repr(e)[:200]}")
                failed.append(f"override update {name} #{cn}")

    print(f"\nApplied {applied}, already correct {already}, missing {missing}.")

    # Custom cards that need real cards rows so the matview JOIN fires.
    # Each Extras/Promo card Lorcast doesn't index goes here so prices_daily
    # entries flow into card_prices_latest via the cards JOIN.
    print("\nUpserting synthetic cards rows for Lorcast-missing products...")
    CHALLENGE_PROMO_SET = "set_e0eb34fc0fbb446886f84c34381d4dce"
    def tcg_img(pid, w):
        return f"https://tcgplayer-cdn.tcgplayer.com/product/{pid}_{w}w.jpg"
    synthetic_cards = [
        {  # Elsa - Queen Regent — Promo Set 2 #16 (Launch Location Exclusive,
           # Lorcast-unindexed). Stats mirror the base Elsa - Queen Regent.
            "id": "crd_custom_647091_elsa_queen_regent",
            "set_id": "set_1fd69818f6e44dd79e922f403aa4f6d9",  # Promo Set 2
            "name": "Elsa", "version": "Queen Regent",
            "rarity": "Promo", "ink": "Amethyst", "inks": ["Amethyst"],
            "collector_number": "16", "cost": 4, "inkable": True,
            "card_type": "Character",
            "classifications": ["Storyborn","Hero","Queen","Sorcerer"],
            "text": None, "flavor_text": None,
            "image_small": tcg_img(647091, 200), "image_normal": tcg_img(647091, 400), "image_large": tcg_img(647091, 400),
            "tcgplayer_product_id": 647091,
        },
        {  # Golden Mickey — Challenge Promo (C1) #5 (serial numbered)
            "id": "crd_custom_554628_golden_mickey",
            "set_id": CHALLENGE_PROMO_SET,
            "name": "Mickey Mouse", "version": "Brave Little Tailor",
            "rarity": "Promo", "ink": "Ruby", "inks": ["Ruby"],
            "collector_number": "5", "cost": 8, "inkable": False,
            "card_type": "Character",
            "classifications": ["Storyborn","Hero","King"],
            "text": None, "flavor_text": None,
            "image_small": tcg_img(554628, 200), "image_normal": tcg_img(554628, 400), "image_large": tcg_img(554628, 400),
            "tcgplayer_product_id": 554628,
        },
        # Illumineer's Quest: Palace Heist (Bolt 634262 / Goofy 634263 / Pinocchio
        # 634264 / Elsa 634265) — REMOVED. Lorcast now indexes all four (under
        # Archazia's Island / Reign of Jafar), so the crd_custom_* rows here were
        # duplicates sharing the same pid (double matview rows). Deleted in
        # supabase/82_quest_card_piglet.sql follow-up; EXTRAS_MAP renders them via
        # the real Lorcast card_id now.
        # --- Promo Set 3 #56: Buzz Lightyear - On the Way. Lorcast does NOT
        # index it (its P3 feed stops just short of it), so it stays a
        # synthetic row. #52-55 used to live here too, and #57 in
        # REPRINT_PROMOS below — Lorcast now indexes those, so their pids
        # moved to OVERRIDES above (applied to the Lorcast row) and the old
        # crd_custom_ rows were deleted to kill the duplicate tiles (#52-55 in
        # supabase/107, #57 on 2026-08-12).
        {  # Buzz Lightyear - On the Way — P3 #56 (Holofoil promo)
            "id": "crd_custom_692488_buzz_on_the_way",
            "set_id": "set_1e6669367c7a4a208ce51fd8bd7d2c41",
            "name": "Buzz Lightyear", "version": "On the Way",
            "rarity": "Promo", "ink": "Emerald", "inks": ["Emerald"],
            "collector_number": "56", "cost": 3, "inkable": True,
            "card_type": "Character",
            "classifications": ["Storyborn", "Hero", "Toy", "Captain"],
            "text": None, "flavor_text": None,
            "image_small": tcg_img(692488, 200), "image_normal": tcg_img(692488, 400), "image_large": tcg_img(692488, 400),
            "tcgplayer_product_id": 692488,
        },
    ]
    try:
        sb.upsert("cards", keep_official(sb, synthetic_cards), on_conflict="id")
        print(f"  upserted {len(synthetic_cards)} synthetic card(s).")
    except Exception as e:
        print(f"  upsert failed: {repr(e)[:300]}")
        failed.append("synthetic cards upsert")

    # Connecting-art foils: the foil printing is a SEPARATE TCGPlayer SKU that
    # Lorcast doesn't index. Each needs a cards row carrying the FOIL pid so its
    # price flows through card_prices_latest; the client's CONNECTING_FOILS map
    # then renders it under the base card's foil slot and suppresses the
    # standalone tile (FOIL_COMPANION_PIDS). {foil_pid: base_pid} — mirror of the
    # Wilds Unknown + Winterspell half of CONNECTING_FOILS in Index.html. (The
    # Reign of Jafar foils are Lorcast-indexed already, so they're not here.)
    CONNECTING_FOIL_ROWS = {
        692015: 692014, 692017: 692016, 692019: 692018, 692021: 692020,
        692023: 692022, 692025: 692024, 692027: 692026, 692029: 692028,
        692041: 692040, 692093: 692050, 692180: 692179, 692061: 692060,
        692063: 692062, 692082: 692081, 692097: 690212, 678861: 675499,
        678862: 675500, 678863: 676217, 678864: 676218,
        # Attack of the Vine! — Cold Foil printings sold as a separate TCGPlayer
        # SKU (foil_pid: base_pid). Prices sit in prices_daily under the foil pid
        # but were never shown until these rows exist + Index.html CONNECTING_FOILS.
        702683: 702684,   # Carl Fredricksen - Loving Husband (#74)
        702685: 702686,   # Ellie Fredricksen - Loving Wife (#75)
        704618: 704619,   # Yzma - Choosy Customer (#110)
        704620: 704621,   # Kuzco - Picky Customer (#111)
        704655: 704656,   # Maid Marian - Created by the Vine (#158)
        704657: 704658,   # Robin Hood - Created by the Vine (#159)
    }
    print("\nBuilding connecting-foil companion rows (clone base, carry foil pid)...")
    base_pids = sorted(set(CONNECTING_FOIL_ROWS.values()))
    clone_cols = ("tcgplayer_product_id,set_id,name,version,collector_number,rarity,ink,"
                  "inks,cost,inkable,card_type,classifications,text,flavor_text,strength,"
                  "willpower,lore,move_cost,image_small,image_normal,image_large,illustrators")
    try:
        base_rows = sb.select("cards", columns=clone_cols,
                              filters={"tcgplayer_product_id": f"in.({','.join(str(p) for p in base_pids)})"})
        by_pid = {r["tcgplayer_product_id"]: r for r in base_rows}
        foil_rows = []
        for foil_pid, base_pid in CONNECTING_FOIL_ROWS.items():
            b = by_pid.get(base_pid)
            if not b:
                print(f"  skip foil {foil_pid}: base {base_pid} not in cards")
                continue
            row = {k: v for k, v in b.items() if k != "tcgplayer_product_id"}
            row["id"] = f"crd_custom_{foil_pid}_foil"
            row["tcgplayer_product_id"] = foil_pid
            row["collector_number"] = f"{b.get('collector_number') or ''}f"
            foil_rows.append(row)
        if foil_rows:
            sb.upsert("cards", keep_official(sb, foil_rows), on_conflict="id")
            print(f"  upserted {len(foil_rows)} connecting-foil row(s).")
    except Exception as e:
        print(f"  connecting-foil upsert failed: {repr(e)[:300]}")
        failed.append("connecting-foil rows")

    # Gift-set oversized jumbo cards. Each carries the oversized TCGPlayer pid so
    # its Cold-Foil price flows through the matview; EXTRAS_MAP in Index.html
    # lifts it into the "Gift Set Oversized Cards" Extras bucket and suppresses
    # the base-set duplicate. {oversized_pid: base_pid}
    OVERSIZED_EXTRAS = {516778: 485365, 516775: 485364, 539145: 539083, 539148: 536268}
    print("\nBuilding gift-set oversized companion rows...")
    try:
        over_base = sb.select("cards", columns=clone_cols,
                             filters={"tcgplayer_product_id": f"in.({','.join(str(p) for p in OVERSIZED_EXTRAS.values())})"})
        over_by_pid = {r["tcgplayer_product_id"]: r for r in over_base}
        over_rows = []
        for over_pid, base_pid in OVERSIZED_EXTRAS.items():
            b = over_by_pid.get(base_pid)
            if not b:
                print(f"  skip oversized {over_pid}: base {base_pid} not in cards")
                continue
            row = {k: v for k, v in b.items() if k != "tcgplayer_product_id"}
            row["id"] = f"crd_custom_{over_pid}_oversized"
            row["tcgplayer_product_id"] = over_pid
            row["collector_number"] = f"{b.get('collector_number') or ''}O"
            over_rows.append(row)
        if over_rows:
            sb.upsert("cards", keep_official(sb, over_rows), on_conflict="id")
            print(f"  upserted {len(over_rows)} oversized row(s).")
    except Exception as e:
        print(f"  oversized upsert failed: {repr(e)[:300]}")
        failed.append("oversized rows")

    # Promo reprints Lorcast doesn't index as a separate printing, but each is a
    # reprint of a Lorcast-indexed card. Clone the base row (by pid) and override
    # set / collector# / id / rarity / pid + swap to the promo's TCGplayer art.
    #   (base_pid, set_id, collector_number, new_id, promo_pid[, art])
    # promo_pid may be None for a promo TCGplayer has not listed yet -- the row
    # is then unpriced, which the client already handles (NUMBERED_PROMO_SETS
    # emits one placeholder printing). `art` is an optional repo-local image
    # for that case; without it the row would silently keep the BOOSTER
    # printing's picture, which is the wrong art on a promo tile.
    P3_SET  = "set_1e6669367c7a4a208ce51fd8bd7d2c41"  # Promo Set 3
    CC1_SET = "set_curators_cc1"       # Curator's Collection: Heroines
    CC2_SET = "set_curators_cc2"       # Curator's Collection: Beauty and the Beast
    # PD1 is Lorcast's own rolling promo set (#1-#8 today). A promo that ships
    # inside a product hangs off PD1 by its PRINTED number - the product is the
    # packaging, not a set. That is why Illumineer's Quest Q3 gets no set row of
    # its own: its foils are PD1 cards (Zaven, 2026-09-16).
    PD1_SET = "set_b55bc6fc08484b40841f6956ba416fb2"
    # DIS is a separate series from PD1 and P4 (promo-printing-policy
    # Step 1, 2026-09-10/17) — Disney Parks exclusives ("Magical Places"), printed
    # N/DIS. We already held it as a real Lorcast set, id set_cc126d2d050b406aa
    # 0bbbc18268fb119, name "EPCOT Festival of the Arts" (code DIS), holding
    # Rapunzel - Appreciative Artist #1 / Donald Duck - Pie Slinger #2 / Stitch -
    # Rock Star #3 — Maleficent (#294 below) had been mis-filed into AVP_SET as a
    # fabricated #9 instead of her real 4/DIS. #5 is still unaccounted for.
    DIS_SET = "set_cc126d2d050b406aa0bbbc18268fb119"
    C2_SET = "set_dacbe79496a14ffa99567e4ae8577e49"  # Lorcana Challenge Year 3
    C3_SET = "set_challenge_c3"  # our own row (migration 178); Lorcast has no C3 yet
    P5_SET = "set_promo_p5"    # our own rows (migration 222); Lorcast has neither yet
    RAV_SET = "set_promo_rav"
    PD2_SET = "set_promo_pd2"  # our own row (migration 226)
    REPRINT_PROMOS = [
        # Printed 1/P5 (EN 9) and 1/RAV (EN 11), read off TCGplayer's photos
        # 2026-12-21. Mickey is the Ink Pair Prizing promo of DLC London and
        # Tampa, with new art (see REPRINT_ILLUSTRATORS); base is Fabled #111.
        # Scrooge is the "2026"-stamped holiday promo sent to Play Hub stores;
        # RAV is its own code, not RPH. Base is Winterspell #152.
        (650047, P5_SET,  "1", "crd_p5_1_mickey_mouse_brave_little_prince",   735908),
        (672433, RAV_SET, "1", "crd_rav_1_scrooge_mcduck_reformed_ebenezer", 739418),
        # Printed 1/PD2 (EN 12), read off the card image 2026-12-23: the glimmer
        # foil packed in the book "A Visual Guide Through the Magical Realm".
        # Same art as the base, Wilds Unknown #26. TCGplayer has not listed it.
        (690520, PD2_SET, "1", "crd_pd2_1_mickey_mouse_expedition_leader", None,
         "Logos/cards/mickey-mouse-expedition-leader-pd2-1.jpg"),
        # C2 #11 / #12 / #14: the FOIL printings of C2 #15 / #16 / #18, which
        # Lorcast does not index. Printed 11/C2, 12/C2 and 14/C2 (read off
        # TCGplayer's photos 2026-09-30). Bases are the booster printings:
        # Stand Out = Fabled #94, Down in New Orleans = Reign of Jafar #177,
        # Tinker Bell - Insistent Fairy = Reign of Jafar #136.
        # NOT #13: the "Mother Knows Best (Foil) #13" listed beside them is
        # printed 13/C3 - see the C3 rows below.
        (647675, C2_SET, "11", "crd_c2_11_stand_out_foil",                  714566),
        (631845, C2_SET, "12", "crd_c2_12_down_in_new_orleans_foil",        715979),
        (631842, C2_SET, "14", "crd_c2_14_tinker_bell_insistent_fairy_foil", 715981),
        # C3: Mother Knows Best, the 2026-27 season's CCQ prize. Printed 1/C3
        # (non-foil) and 13/C3 (foil), read off TCGplayer's photos 2026-09-30.
        # Base is the Fabled printing (#99).
        (650037, C3_SET, "1",  "crd_c3_1_mother_knows_best",       711519),
        (650037, C3_SET, "13", "crd_c3_13_mother_knows_best_foil", 711520),
        # More C3 printings, listed on TCGplayer 2026-11-14. Number read off each
        # photo (N/C3); the base is the booster printing named by the photo's
        # "EN . <set>" digit. 733378 and 718571 have no Number on TCGplayer, so
        # the catalog watch filed them as sealed; a cards row resolves that.
        (704551, C3_SET, "4",  "crd_c3_4_gaston_superior_archer",             718584),  # AotV #15 (EN 13)
        (722409, C3_SET, "5",  "crd_c3_5_madam_mim_resourceful_trickster",    733378),  # Hyperia City #59 (EN 14)
        (650029, C3_SET, "14", "crd_c3_14_ursula_deceiver_foil",              718571),  # foil of 2/C3; Fabled #90 (EN 9), not the ITI #90 / D23 #3 printings
        (506077, C3_SET, "15", "crd_c3_15_be_prepared_foil",                  718574),  # foil of 3/C3; The First Chapter #128 (EN 1)
        (722409, C3_SET, "17", "crd_c3_17_madam_mim_resourceful_trickster_foil", 733373),  # foil of 5/C3; TCGplayer titles it "(Foil)"
        # The non-foil/foil partners, listed 2026-11-19 (foil = N+12). Read off the photos.
        (650029, C3_SET, "2",  "crd_c3_2_ursula_deceiver",                    734014),  # Fabled #90 (EN 9)
        (506077, C3_SET, "3",  "crd_c3_3_be_prepared",                        734009),  # The First Chapter #128 (EN 1)
        (704551, C3_SET, "16", "crd_c3_16_gaston_superior_archer_foil",       733751),  # foil of 4/C3; AotV #15 (EN 13)
        # Listed 2026-12-22 with no price yet. Printed 11/C3 and 23/C3 (EN 12), same artist as the base.
        (692191, C3_SET, "11", "crd_c3_11_syndrome_out_for_revenge",          739583),  # Wilds Unknown #172, not the Enchanted #238
        (692191, C3_SET, "23", "crd_c3_23_syndrome_out_for_revenge_foil",     739584),  # foil of 11/C3
        (702677, DIS_SET, "4",  "crd_avp_9_maleficent_exultant",      705086),  # Magical Places promo, 4/DIS (was mis-filed AVP #9 — id kept so owned collection refs don't orphan)
        (659628, DIS_SET, "6",  "crd_dis_6_mickey_mouse_amber_champion",  712042),  # Magical Places promo, 6/DIS
        (555245, DIS_SET, "7",  "crd_dis_7_elsa_the_fifth_spirit",        712044),  # Magical Places promo, 7/DIS
        (704593, DIS_SET, "8",  "crd_dis_8_buzz_lightyear_providing_cover", 712043),  # Magical Places promo, 8/DIS — base is the AotV mainline printing (#77), not the existing 5/PD1 promo of the same card (Zaven, 2026-09-17)
        # Promo Set 3 #58 / #60 — Attack of the Vine!-era event promos Lorcast's
        # P3 feed doesn't carry (it stops at #57, plus our #59). Printed 58/P3
        # and 60/P3.
        (690201, P3_SET,  "58", "crd_p3_58_sulley_the_new_boss",      692490),  # base AotV #24
        (702669, P3_SET,  "60", "crd_p3_60_woody_helping_a_friend",   692491),  # base AotV #1
        # 63/P3 — Japan-exclusive Buzz, but TCGplayer sells it (714954), so it
        # is priced; Index.html stamps "Japanese Exclusive" by card_id. Clone of
        # the English 57/P3. #61/#62 (Japan SC Maleficent pair) have no SKU and
        # are plain rows from supabase/160.
        (692489, P3_SET,  "63", "crd_p3_63_buzz_space_ranger_ja",     714954),
        # Printed 15/PD1 — the promo packed with Quest of Wonders: An
        # Illumineer's Lorebook. Base is Wilds Unknown #106.
        (692050, PD1_SET, "15", "crd_pd1_15_pegasus_searching_high_and_low", 711485),
        (504451, CC1_SET, "1",  "crd_cc1_1_ariel_spectacular_singer", 702517),
        (619434, CC1_SET, "2",  "crd_cc1_2_elsa_trusted_sister",      702518),
        (586172, CC1_SET, "3",  "crd_cc1_3_jasmine_royal_seafarer",   702519),
        (544494, CC1_SET, "4",  "crd_cc1_4_mulan_elite_archer",       702520),
        (631455, CC1_SET, "5",  "crd_cc1_5_anna_trusting_sister",     702521),
        (503357, CC1_SET, "6",  "crd_cc1_6_tinker_bell_giant_fairy",  702603),
        # Printed 16/PD1, the foil packed in Illumineer's Quest: The Great Hunny
        # Rescue. Base is Attack of the Vine! #65 (pid 704583); the promo is pid
        # 709896, which prices_daily had already been collecting for 33 days with
        # no cards row to join against, so card_prices_latest could never show it.
        # NOT cn "16" inside Attack of the Vine! - AotV has a real #16 and runs to
        # #245, so that collides. Q1/Q2 quest cards dodge this only because they
        # are numbered above their booster range (223-225); Q3 renumbers from 1.
        (704583, PD1_SET, "16", "crd_pd1_16_with_a_few_good_friends",  709896),
        # Printed 18/PD1 and 19/PD1 -- the two promos packed in the Costco-
        # exclusive Best Buddies Bundle (Sep 2026, TCGplayer 719823).
        # Bases are the Attack of the Vine! printings: Sulley - Protective
        # Monster #128 (702691) and Violet Parr - Super Resilient #176
        # (704672). Cost / ink / stats / lore / classifications / ability text
        # on the real cards were read off the announcement photo and match
        # those two rows exactly, which is what makes cloning them safe.
        # TCGplayer listed both on 2026-09-24 (719967 / 719968, Disney Lorcana
        # Promo Cards #18 / #19), which retired the repo-local photo crops they
        # carried until then; same card_ids, so no collection mark moved.
        (702691, PD1_SET, "18", "crd_pd1_18_sulley_protective_monster",   719967),
        (704672, PD1_SET, "19", "crd_pd1_19_violet_parr_super_resilient", 719968),
        # Curator's Collection: Beauty and the Beast (CC2) — announced at D23
        # 2026, six premium foil reprints sold ~$99.99 at a handful of Disney
        # locations starting 2026-10-01. TCGplayer listed all six on
        # 2026-10-16 (Disney Lorcana Promo Cards #1-#6); printed 1/CC2 ..
        # 6/CC2, read off its photos 2026-10-17. Until then each carried a
        # repo-local art crop from the D23 reveal video; the rows updated in
        # place (same card_id), so nobody's collection mark moved.
        # Bases confirmed against Lorcast (cost/ink/stats/text
        # match exactly): Be Our Guest = Fabled #31, Mrs. Potts = Ursula's
        # Return #52, Belle - Hidden Archer / Gaston - Intellectual
        # Powerhouse / Beast - Tragic Hero = Rise of the Floodborn
        # #72/#147/#173, Lumiere - Fiery Friend = Fabled #121.
        (649978, CC2_SET, "1", "crd_cc2_1_be_our_guest",                    723031),
        (549620, CC2_SET, "2", "crd_cc2_2_mrs_potts_enchanted_teapot",      723034),
        (516417, CC2_SET, "3", "crd_cc2_3_belle_hidden_archer",             723035),
        (650056, CC2_SET, "4", "crd_cc2_4_lumiere_fiery_friend",            723036),
        (516406, CC2_SET, "5", "crd_cc2_5_gaston_intellectual_powerhouse",  723037),
        (527629, CC2_SET, "6", "crd_cc2_6_beast_tragic_hero",               723038),
        # === AUTO-RESOLVED — lines below this point are written by
        # scripts/apply_catalog_resolutions.py from a "resolution" block in
        # catalog_watch.json, keyed by the trailing `# auto:<promo_pid>` comment.
        # Hand-edit above the marker; don't hand-edit below it, or the next run
        # can't tell your line from one it owns and may overwrite it.
    ]
    # A promo with new art prints a different artist than the base it is cloned from.
    REPRINT_ILLUSTRATORS = {
        "crd_p5_1_mickey_mouse_brave_little_prince": ["Jochem van Gool"],
    }
    print("\nBuilding promo-reprint rows (clone base, carry promo pid + set/cn)...")
    try:
        rp_base_pids = sorted({b for b, *_ in REPRINT_PROMOS})
        rp_base = sb.select("cards", columns=clone_cols,
                            filters={"tcgplayer_product_id": f"in.({','.join(str(p) for p in rp_base_pids)})"})
        rp_by_pid = {r["tcgplayer_product_id"]: r for r in rp_base}
        rp_rows = []
        for entry in REPRINT_PROMOS:
            base_pid, set_id, cn, new_id, promo_pid = entry[:5]
            art = entry[5] if len(entry) > 5 else None
            b = rp_by_pid.get(base_pid)
            if not b:
                print(f"  skip reprint {new_id}: base {base_pid} not in cards")
                continue
            row = dict(b)
            row["id"] = new_id
            row["set_id"] = set_id
            row["collector_number"] = cn
            row["rarity"] = "Promo"
            row["tcgplayer_product_id"] = promo_pid
            if new_id in REPRINT_ILLUSTRATORS:
                row["illustrators"] = REPRINT_ILLUSTRATORS[new_id]
            if art:
                row["image_small"] = row["image_normal"] = row["image_large"] = art
            elif promo_pid:
                row["image_small"]  = tcg_img(promo_pid, 200)
                row["image_normal"] = tcg_img(promo_pid, 400)
                row["image_large"]  = tcg_img(promo_pid, 400)
            else:
                print(f"  note {new_id}: no promo pid and no art -- keeping the base printing's image")
            rp_rows.append(row)
        if rp_rows:
            sb.upsert("cards", keep_official(sb, rp_rows), on_conflict="id")
            print(f"  upserted {len(rp_rows)} promo-reprint row(s).")
    except Exception as e:
        print(f"  promo-reprint upsert failed: {repr(e)[:300]}")
        failed.append("promo-reprint rows")

    print("\nRefreshing card_prices_latest matview...")
    try:
        sb.rpc("refresh_card_prices_latest")
        print("  matview refreshed.")
    except Exception as e:
        print(f"  refresh failed: {e}\n  → run `select public.refresh_card_prices_latest();` in the Supabase SQL editor.")
        failed.append("card_prices_latest refresh")

    if failed:
        msg = f"{len(failed)} step(s) failed: {', '.join(failed[:12])}" + (" ..." if len(failed) > 12 else "")
        print(f"\nFAIL: {msg}")
        print(f"::error title=patch_pid_overrides::{msg}")
        sys.exit(1)
    print("\nDone.")


if __name__ == "__main__":
    main()
