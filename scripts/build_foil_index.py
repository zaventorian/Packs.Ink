"""
build_foil_index.py - which part of each card shines, for the enlarged card's Foil button.

Writes foil/<set_id>.json (card id -> entry) from two public sources (no keys needed, nothing is uploaded):
  * cards.disneylorcana.com/en-US/ - the official gallery. Every foil variant carries a mask
    (grayscale: bright = foil), a foil type (Silver, Satin, Magma ...) and, on hot-foil and
    varnished cards, a second mask plus its colour.
  * lorcanajson.org - same card ids as the gallery, with the TCGplayer product id we join on.

Only the KEYS are stored; the masks load from ravensburger.cloud when somebody turns Foil on.

New cards take care of themselves: the daily Localized cards workflow runs --late --commit,
which puts every card foil/ lacks into discord-reports/foil/late.json in storage, where the site
looks next. --write folds them into foil/ (then bump FOIL_INDEX_VER in Index.html and
deploy); worth doing now and then, never urgent.

  python scripts/build_foil_index.py                   # report only
  python scripts/build_foil_index.py --write
  python scripts/build_foil_index.py --late [--commit]
"""
import argparse, collections, io, json, os, re, sys, zipfile
import requests
from dotenv import load_dotenv

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
OUT = os.path.normpath(os.path.join(HERE, "..", "foil"))
GALLERY = "https://cards.disneylorcana.com/en-US/"
LORCANAJSON = "https://lorcanajson.org/files/current/en/allCards.json.zip"
CDN = "https://ravensburger.cloud/ci/"
# The gallery names a mask for these, but the picture host answers 404 (all 3,431 masks
# were fetched 2026-12-27). Listed, they would show a Foil switch that does nothing.
# --late asks again every day, so they appear once the picture does.
NO_MASK = {
    "crd_0d38ed42e8f14a299f6efefb250350d3",  # Belle #217 enchanted
    "crd_1cda76d2cbe84ccda25bd2dc1b21844b",  # Jafar #210 enchanted
    "crd_6a4c5fe1b3b74110acd16d725f8cc3f6",  # Devil's Eye Diamond #218 enchanted
}


def parse_gallery(html):
    """gallery card id -> its variants, in the page's order."""
    out = {}
    for m in re.finditer(r'card_identifier:"[^"]+"', html):
        end = re.compile(r'card_type:"[^"]*"').search(html, m.end())
        w = html[m.start():end.end()]
        cid = re.search(r"culture_invariant_id:(\d+)", w)
        if not cid:
            continue
        vs = []
        for v in re.findall(r"\{detail_image_url:\"[^{}]*\}", w):
            f = dict(re.findall(r'(\w+):"([^"]*)"', v))
            vs.append(f)
        out[int(cid.group(1))] = vs
    return out


def pick(variants):
    """The ordinary foil: the first variant with a mask and a real foil type. A card can list
    a hot-foil-only print (no mask) before it, or a Rainbow Pillars print after it."""
    return next((v for v in variants if v.get("foil_mask_url") and v.get("foil_type") not in (None, "None")), None)


def key(url):
    if not url:
        return None
    if not (url.startswith(CDN) and url.endswith("/")):
        raise SystemExit(f"unexpected mask address: {url}")
    return url[len(CDN):-1]


def entry(v):
    """[type, mask, top, topColour, top2, top2Colour], trailing blanks dropped."""
    e = [v["foil_type"], key(v["foil_mask_url"]),
         key(v.get("foil_top_layer_mask_url")), v.get("hot_foil_color"),
         key(v.get("second_foil_top_layer_mask_url")), v.get("second_hot_foil_color")]
    while e[-1] is None:
        e.pop()
    return e


def fetch():
    html = requests.get(GALLERY, timeout=60).content.decode("utf-8")
    z = zipfile.ZipFile(io.BytesIO(requests.get(LORCANAJSON, timeout=60).content))
    lj = json.loads(z.read("allCards.json"))["cards"]
    from supabase_client import Supabase
    load_dotenv(os.path.join(HERE, ".env"))
    ours = Supabase().select("cards", columns="id,set_id,name,tcgplayer_product_id")
    return parse_gallery(html), lj, ours


def build(gallery, lj, ours, skip=NO_MASK):
    by_pid = {int(c["externalLinks"]["tcgPlayerId"]): c["id"] for c in lj
              if (c.get("externalLinks") or {}).get("tcgPlayerId")}
    """set_id -> {card id: entry}. A set with no masks still gets an (empty) file: asked for a
    missing one, the site answers with its whole HTML page."""
    sets = {r["set_id"]: {} for r in ours}
    for r in ours:
        if r["id"] in skip or not r["tcgplayer_product_id"]:
            continue
        v = pick(gallery.get(by_pid.get(int(r["tcgplayer_product_id"])), []))
        if v:
            sets[r["set_id"]][r["id"]] = entry(v)
    return sets


def shipped():
    ids = set()
    for f in os.listdir(OUT):
        if f.endswith(".json"):
            with open(os.path.join(OUT, f), encoding="utf-8") as fh:
                ids |= set(json.load(fh))
    return ids


def late(sets, have, mask_ok):
    """{card id: entry} for the cards foil/ lacks whose mask picture really exists."""
    return {i: e for cards in sets.values() for i, e in sorted(cards.items()) if i not in have and mask_ok(e[1])}


def mask_ok(k):
    r = requests.get(f"{CDN}{k}/mask", headers={"Accept": "image/*"}, timeout=60)
    if r.status_code != 404:
        r.raise_for_status()  # the host being down is a failed run, not "no foil"
    return r.ok


def publish(cards):
    # discord-reports, not card-art: card-art accepts pictures only.
    from supabase_client import Supabase
    sb = Supabase()
    r = requests.post(f"{sb.url}/storage/v1/object/discord-reports/foil/late.json",
                      headers={**sb.auth_headers(), "Content-Type": "application/json", "x-upsert": "true",
                               "Cache-Control": "max-age=3600"},
                      data=json.dumps(cards, separators=(",", ":"), sort_keys=True), timeout=60)
    r.raise_for_status()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--write", action="store_true")
    ap.add_argument("--late", action="store_true", help="only the cards foil/ lacks, for the daily job")
    ap.add_argument("--commit", action="store_true", help="with --late: upload them")
    args = ap.parse_args()
    gallery, lj, ours = fetch()
    sets = build(gallery, lj, ours, skip=() if args.late else NO_MASK)
    entries = [e for cards in sets.values() for e in cards.values()]
    print(f"gallery {len(gallery)} cards, ours {len(ours)}, with a foil mask {len(entries)} in {len(sets)} sets")
    print(collections.Counter(e[0] for e in entries).most_common())
    if len(entries) < 3000:
        raise SystemExit("far fewer masks than expected - the gallery's format has probably changed; not writing")
    if args.late:
        new = late(sets, shipped(), mask_ok)
        names = {r["id"]: r["name"] for r in ours}
        print(f"foils since the last deploy: {len(new)}")
        for i, e in new.items():
            print(f"  {names[i]} ({e[0]})")
        with open(os.path.join(HERE, "..", "Index.html"), encoding="utf-8") as f:
            looks = f.read().split("const FOIL_LOOK = {")[1].split("};")[0]
        for t in sorted({e[0] for e in new.values()}):
            if f"{t}:" not in looks:
                print(f"::warning::new foil type {t}: shown as a plain rainbow until FOIL_LOOK has a look for it")
        if args.commit:
            publish(new)
            print("uploaded discord-reports/foil/late.json")
        return
    if args.write:
        os.makedirs(OUT, exist_ok=True)
        for old in os.listdir(OUT):
            if old.endswith(".json") and old[:-5] not in sets:
                os.remove(os.path.join(OUT, old))
        for set_id, cards in sets.items():
            with open(os.path.join(OUT, set_id + ".json"), "w", encoding="utf-8", newline="\n") as f:
                json.dump(cards, f, separators=(",", ":"), sort_keys=True)
        print("wrote", len(sets), "files to", OUT)


if __name__ == "__main__":
    main()
