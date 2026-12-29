"""
build_foil_index.py - which part of each card shines, for the enlarged card's Foil button.

Writes foil/<set_id>.json (card id -> entry) from cards.disneylorcana.com/en-US/, the official gallery.
Every foil variant there carries a mask (grayscale: bright = foil), a foil type (Silver, Satin,
Magma ...) and, on hot-foil and varnished cards, a second mask plus its colour. Cards are tied to
ours by set, number and name (intl_cards.match_gallery_en).

Only the KEYS are stored; the masks load from ravensburger.cloud when somebody turns Foil on.

New cards take care of themselves: the daily Localized cards workflow runs --late --commit,
which puts every card foil/ lacks into discord-reports/foil/late.json in storage, where the site
looks next. --write folds them into foil/ (then bump FOIL_INDEX_VER in Index.html and
deploy); worth doing now and then, never urgent. What the job cannot do by itself (a foil or an
ink we have no look for, a picture that went missing) it writes to --todo, and the workflow
puts that in a GitHub issue.

  python scripts/build_foil_index.py                   # report only
  python scripts/build_foil_index.py --write
  python scripts/build_foil_index.py --late [--commit] [--todo todo.md]
"""
import argparse, collections, json, os, re, sys
import requests
from dotenv import load_dotenv

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from intl_cards import Catalog, match_gallery_en
OUT = os.path.normpath(os.path.join(HERE, "..", "foil"))
GALLERY = "https://cards.disneylorcana.com/en-US/"
CDN = "https://ravensburger.cloud/ci/"


def text(w, key):
    # Not the set's name, which closes its object: card_sets:[{id:"set14",name:"Hyperia City"}]
    m = re.search(r"[,{]" + key + r':"((?:[^"\\]|\\.)*)"(?!\})', w)
    return json.loads('"' + m[1].replace("\\'", "'").replace("\\x", "\\u00") + '"') if m else None


def parse_gallery(html):
    """The gallery's cards, with the fields match_gallery_en reads and their variants in page order."""
    out = []
    for m in re.finditer(r'card_identifier:"([^"]+)"', html):
        end = re.compile(r'card_type:"[^"]*"').search(html, m.end())
        w = html[m.start():end.end()]
        cid = re.search(r"culture_invariant_id:(\d+)", w)
        if not cid:
            continue
        out.append({"culture_invariant_id": int(cid[1]), "card_identifier": m[1],
                    "name": text(w, "name"), "subtitle": text(w, "subtitle"),
                    "variants": [dict(re.findall(r'(\w+):"([^"]*)"', v))
                                 for v in re.findall(r"\{detail_image_url:\"[^{}]*\}", w)]})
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
    """[type, mask, top, topColour, top2, top2Colour, ink], trailing blanks dropped. `ink` is the
    gallery's name for what the top layer is (MetallicHotFoil, SnowHotFoil ...); colour does not tell."""
    e = [v["foil_type"], key(v["foil_mask_url"]),
         key(v.get("foil_top_layer_mask_url")), v.get("hot_foil_color"),
         key(v.get("second_foil_top_layer_mask_url")), v.get("second_hot_foil_color"),
         v.get("foil_top_layer")]
    while e[-1] is None:
        e.pop()
    return e


def fetch():
    html = requests.get(GALLERY, timeout=60).content.decode("utf-8")
    from supabase_client import Supabase
    load_dotenv(os.path.join(HERE, ".env"))
    sb = Supabase()
    return (parse_gallery(html), sb.select("cards", columns="id,set_id,name,version,collector_number"),
            sb.select("sets", columns="id,code"))


def build(gallery, ours, codes):
    """set_id -> {card id: entry}. A set with no masks still gets an (empty) file: asked for a
    missing one, the site answers with its whole HTML page."""
    sets = {r["set_id"]: {} for r in ours}
    set_of = {r["id"]: r["set_id"] for r in ours}
    match = match_gallery_en(gallery, Catalog(ours, codes))
    for g in gallery:
        i = match.get(g["culture_invariant_id"], {}).get("card_id")
        v = pick(g["variants"])
        if v and i:
            sets[set_of[i]].setdefault(i, entry(v))  # first wins: P2 26 is listed again as Vaiana
    return sets


def shipped():
    """{card id: entry} for everything in foil/."""
    have = {}
    for f in os.listdir(OUT):
        if f.endswith(".json"):
            with open(os.path.join(OUT, f), encoding="utf-8") as fh:
                have.update(json.load(fh))
    return have


def late(sets, have, mask_ok):
    """{card id: entry} for the cards foil/ lacks whose mask picture really exists. The gallery
    names some it does not have yet (404); listed, they would show a Foil switch that does nothing."""
    return {i: e for cards in sets.values() for i, e in sorted(cards.items()) if i not in have and mask_ok(e[1])}


def todo(sets, have, new, looks, names, ok):
    """What needs a person, one line each. `looks` = the gallery names Index.html has a look for."""
    out = []
    for what, slot, instead in (("foil", 0, "a plain rainbow"), ("ink", 6, "plain gloss, or metal if it has a colour")):
        for t in sorted({e[slot] for e in new.values() if len(e) > slot} - looks):
            cards = [names[i] for i, e in new.items() if len(e) > slot and e[slot] == t]
            out.append(f"{what} `{t}` has no look yet, so it shows as {instead}: {', '.join(cards)}")
    for i, e in new.items():
        if 2 < len(e) < 7:
            out.append(f"{names[i]}: has ink but the gallery does not say which, so its look is a guess")
        if any(not ok(k, "foil") for k in e[2:6:2] if k):
            out.append(f"{names[i]}: the picture of its ink is missing at the gallery")
    for cards in sets.values():
        for i, e in sorted(cards.items()):
            old = have.get(i, e)
            if (e[0], e[6:]) != (old[0], old[6:]):
                out.append(f"{names[i]}: the gallery now calls it {e[0]} {''.join(e[6:])}; run --write")
            elif e[1:3] != old[1:3] and not (ok(old[1]) and (len(old) < 3 or ok(old[2], "foil"))):
                out.append(f"{names[i]}: its mask moved and the address we ship is dead; run --write")
    return out


def mask_ok(k, size="mask"):
    r = requests.get(f"{CDN}{k}/{size}", headers={"Accept": "image/*"}, timeout=60)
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
    ap.add_argument("--todo", help="write what needs a person to this file")
    args = ap.parse_args()
    gallery, ours, codes = fetch()
    sets = build(gallery, ours, codes)
    entries = [e for cards in sets.values() for e in cards.values()]
    print(f"gallery {len(gallery)} cards, ours {len(ours)}, with a foil mask {len(entries)} in {len(sets)} sets")
    print(collections.Counter(e[0] for e in entries).most_common())
    if len(entries) < 3000:
        raise SystemExit("far fewer masks than expected - the gallery's format has probably changed; not writing")
    have = shipped()
    if args.late or args.write:
        new = late(sets, have, mask_ok)
        names = {r["id"]: f"{r['name']} #{r['collector_number']}" for r in ours}
        print(f"foils since the last deploy: {len(new)}")
        wait = [names[i] for cards in sets.values() for i in cards if i not in have and i not in new]
        print(f"no picture at the gallery yet, tried again every day: {len(wait)} {', '.join(sorted(wait))}")
        for i, e in new.items():
            print(f"  {names[i]} ({e[0]})")
        with open(os.path.join(HERE, "..", "Index.html"), encoding="utf-8") as f:
            html = f.read()
        looks = {k for m in ("FOIL_LOOK", "INK_LOOK")
                 for k in re.findall(r"(\w+):\"", html.split(f"const {m} = {{")[1].split("};")[0])}
        lines = todo(sets, have, new, looks, names, mask_ok)
        for t in lines:
            print("::warning::" + t)
        if args.todo:
            with open(args.todo, "w", encoding="utf-8") as f:
                f.write("".join(f"- {t}\n" for t in lines))
        if args.late and args.commit:
            publish(new)
            print("uploaded discord-reports/foil/late.json")
    if args.write:
        os.makedirs(OUT, exist_ok=True)
        for old in os.listdir(OUT):
            if old.endswith(".json") and old[:-5] not in sets:
                os.remove(os.path.join(OUT, old))
        for set_id, found in sets.items():
            # A shipped card the gallery match misses keeps the entry it has.
            cards = {r["id"]: have[r["id"]] for r in ours if r["set_id"] == set_id and r["id"] in have}
            cards.update({i: e for i, e in found.items() if i in have or i in new})
            with open(os.path.join(OUT, set_id + ".json"), "w", encoding="utf-8", newline="\n") as f:
                json.dump(cards, f, separators=(",", ":"), sort_keys=True)
        print("wrote", len(sets), "files to", OUT)


if __name__ == "__main__":
    main()
