"""The daily foil pickup (build_foil_index.py --late): which cards it publishes. Offline."""
import build_foil_index as b

U = b.CDN + "lorcana_en_set15_%s_abc/"
def variant(n, kind="Silver"):
    return [{"foil_type": "None"}, {"foil_type": kind, "foil_mask_url": U % n}]

gallery = {1: variant(1), 2: variant(2, "Lore"), 3: variant(3), 4: [{"foil_type": "None"}]}
lj = [{"id": i, "externalLinks": {"tcgPlayerId": 100 + i}} for i in (1, 2, 3, 4)]
ours = [{"id": f"crd_{i}", "set_id": "set_new", "tcgplayer_product_id": 100 + i} for i in (1, 2, 3, 4)]
ours.append({"id": "crd_5", "set_id": "set_new", "tcgplayer_product_id": None})

sets = b.build(gallery, lj, ours)
asked = []
got = b.late(sets, {"crd_1"}, lambda k: asked.append(k) or "_3_" not in k)
assert got == {"crd_2": ["Lore", "lorcana_en_set15_2_abc"]}, got   # 1 is shipped, 3 has no picture, 4 no foil, 5 no id
assert len(asked) == 2, asked                                      # a shipped card's mask is not fetched again
bad = next(iter(b.NO_MASK))
row = [{"id": bad, "set_id": "s", "tcgplayer_product_id": 101}]
assert not b.build(gallery, lj, row)["s"] and bad in b.build(gallery, lj, row, skip=())["s"]
assert len(b.shipped()) > 3000
print("foil late OK")
