"""The daily foil pickup (build_foil_index.py --late): which cards it publishes. Offline."""
import build_foil_index as b

U = b.CDN + "lorcana_en_set15_%s_abc/"

def page(n, name, sub, kind="Silver", ident=None):
    foil = '{detail_image_url:"x",foil_mask_url:"%s",foil_type:"%s"}' % (U % n, kind) if kind else ""
    return ('{card_identifier:"%s",card_sets:$R[1]=[$R[2]={id:"set15",name:"Into the Inkdark"}],culture_invariant_id:%d,'
            'name:"%s",rarity:"COMMON",%svariants:$R[3]=[$R[4]={detail_image_url:"x",foil_type:"None"},$R[5]=%s],card_type:"Character"}'
            % (ident or f"{n}/204 EN 15", n, name, f'subtitle:"{sub}",' if sub else "", foil))

html = "".join([page(1, "Elsa", "Snow Queen"), page(2, "Owen Burnett", "Xanatos\\'s Assistant", "Lore"),
                page(3, "Goofy", "Ghost Hunter"), page(4, "Simba", "Cub", None), page(5, "Be Our Guest", None),
                page(6, "Belle", "Not Ours")])
gallery = b.parse_gallery(html)
assert [g["name"] for g in gallery[:2]] == ["Elsa", "Owen Burnett"], gallery   # not the set's name
assert gallery[1]["subtitle"] == "Xanatos's Assistant" and gallery[4]["subtitle"] is None

row = lambda n, name, version: {"id": f"crd_{n}", "set_id": "set_new", "name": name, "version": version, "collector_number": str(n)}
ours = [row(1, "Elsa", "Snow Queen"), row(2, "Owen Burnett", "Xanatos's Assistant"), row(3, "Goofy", "Ghost Hunter"),
        row(4, "Simba", "Cub"), row(5, "Be Our Guest", None), row(6, "Jafar", "Somebody Else")]
sets = b.build(gallery, ours, [{"id": "set_new", "code": "15"}])
asked = []
got = b.late(sets, {"crd_1": []}, lambda k: asked.append(k) or "_3_" not in k)
# 1 is shipped, 3 has no picture yet, 4 has no foil, 6 is a different card under that number
assert got == {"crd_2": ["Lore", "lorcana_en_set15_2_abc"], "crd_5": ["Silver", "lorcana_en_set15_5_abc"]}, got
assert len(asked) == 3, asked                                      # a shipped card's mask is not fetched again
assert len(b.shipped()) > 3000
# the ink label sits last, whatever is missing before it
assert b.entry({"foil_type": "Magma", "foil_mask_url": U % 7, "foil_top_layer_mask_url": U % 8, "foil_top_layer": "SnowHotFoil"}) \
    == ["Magma", "lorcana_en_set15_7_abc", "lorcana_en_set15_8_abc", None, None, None, "SnowHotFoil"]
# what it asks a person for: an unknown foil or ink, a missing ink picture, a relabelled or dead shipped card
names = dict(a="A", b="B", c="C", d="D", e="E", f="F", g="G")
new = {"a": ["Silver", "ma"], "b": ["Prism", "mb", "tb", None, None, None, "NewInk"],
       "f": ["Silver", "mf", "tf", "#112233"], "g": ["Silver", "mg", "tg", "#112233", "tb", "#112233", "HighGloss"]}
have = {"c": ["Silver", "mc"], "d": ["Magma", "dead"], "e": ["Magma", "me", "te", None, None, None, "HighGloss"]}
told = b.todo({"s": {**new, "c": ["Silver", "mc2"], "d": ["Magma", "md"], "e": have["e"][:6] + ["SnowHotFoil"]}},
              have, new, {"Silver", "Magma", "HighGloss"}, names, lambda k, size="mask": k not in ("tb", "dead"))
assert [t.split(":")[0].split(" has")[0] for t in told] == ["foil `Prism`", "ink `NewInk`", "B", "F", "G", "D", "E"], told
print("foil late OK")
