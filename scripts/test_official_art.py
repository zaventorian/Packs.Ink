"""test_official_art.py: the official pictures and the daily writers that could undo them.
Offline (no network, no .env).    python scripts/test_official_art.py
"""
import io, os, re, sys

os.environ.setdefault("SUPABASE_URL", "http://stub")
os.environ.setdefault("SUPABASE_SERVICE_KEY", "stub")
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import official_art as O
from PIL import Image

fails = 0


def ok(name, got, want):
    global fails
    fails += got != want
    print(("  ok   " if got == want else "  FAIL ") + name + ("" if got == want else f"\n        got  {got!r}\n        want {want!r}"))


H = "0123456789abcdef0123456789abcdef01234567"


def card(cid, ident, name):
    return {"culture_invariant_id": cid, "card_identifier": ident, "name": name, "subtitle": "X",
            "variants": [{"detail_image_url": f"https://ravensburger.cloud/ci/lorcana_en_14_{cid}_{H}/"}]}


ours = [{"id": "crd_1", "set_id": "s", "name": "Mickey", "version": "X", "collector_number": "1"},
        {"id": "crd_2", "set_id": "s", "name": "Goofy", "version": "X", "collector_number": "2"}]
sets = [{"id": "s", "code": "14"}]
g1, g2 = card(11, "1/204 EN 14", "Mickey"), card(12, "2/204 EN 14", "Goofy")
g2["variants"][0]["detail_image_url"] = g2["variants"][0]["detail_image_url"].replace("_en_", "_de_")
want = O.plan([g1, g2], ours, sets, "https://b")
ok("a German picture is never used", list(want), ["crd_1"])
src, urls, _ = want["crd_1"]
ok("app server address", src, f"https://api.lorcana.ravensburger.com/images/en/14/11_{H}.jpg")
ok("three sizes, versioned for the service worker",
   [bool(re.fullmatch(rf"https://b/card-art/official/{s}/11-[0-9a-f]{{10}}\.webp\?v=1", urls[f"image_{s}"])) for s in O.SIZES], [True] * 3)
ok("another printing's picture (other number) is not used",
   O.plan([card(11, "7/204 EN 14", "Mickey")], ours, sets, "https://b"), {})
g1["variants"][0]["detail_image_url"] = g1["variants"][0]["detail_image_url"].replace(H, H[::-1])
ok("a replaced picture gets a new file", O.plan([g1], ours, sets, "https://b")["crd_1"][1] != urls, True)

buf = io.BytesIO()
Image.new("RGB", (1468, 2048)).save(buf, "JPEG")
ok("sizes", [Image.open(io.BytesIO(b)).size for b in O.render(buf.getvalue()).values()], [(146, 204), (488, 681), (1100, 1535)])
buf = io.BytesIO()
Image.new("RGB", (2048, 1468)).save(buf, "JPEG")
try:
    O.render(buf.getvalue())
    ok("a sideways picture is refused", "accepted", "refused")
except ValueError:
    ok("a sideways picture is refused", 1, 1)


class SB:
    def select(self, *a, **k):
        return [{"id": "crd_1", **urls}]


other = {f: "https://cards.lorcast.io/x" for f in O.FIELDS}
rows = O.keep_official(SB(), [{"id": "crd_1", **other}, {"id": "crd_3", **other}])
ok("the daily load keeps an official picture", {f: rows[0][f] for f in O.FIELDS}, urls)
ok("a card without one is left alone", {f: rows[1][f] for f in O.FIELDS}, other)

for f in ("load_lorcast.py", "patch_pid_overrides.py"):
    code = open(os.path.join(HERE, f), encoding="utf-8").read()
    ok(f"{f}: every cards upsert goes through keep_official",
       (len(re.findall(r'upsert\("cards", keep_official\(sb, ', code)) > 0, re.findall(r'upsert\("cards", (?!keep_official)', code)), (True, []))
etl = open(os.path.join(HERE, "..", ".github", "workflows", "etl.yml"), encoding="utf-8").read()
ok("the daily job syncs pictures after the stand-ins retire",
   0 < etl.index("retire_prestaged.py --commit") < etl.index("official_art.py --commit"), True)

print("OK" if not fails else f"FAILED ({fails})")
sys.exit(1 if fails else 0)
