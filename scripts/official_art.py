"""
official_art.py - the official app's card pictures, in three sizes, from our own storage.

    python scripts/official_art.py                    # report only
    python scripts/official_art.py --upload           # copy the pictures, cards untouched
    python scripts/official_art.py --commit           # copy the pictures and point the cards at them
    python scripts/official_art.py --only crd_a,crd_b --commit

Last step of the daily metadata job, so a new card gets its picture the day the official gallery
lists it. Cards are tied to the gallery by intl_cards.match_gallery_en; one it does not list keeps
the picture it has.

  * Files - card-art/official/<size>/<culture_invariant_id>-<hash of the source address>.webp?v=1.
            Keyed on Ravensburger's id, so a stand-in retired onto Lorcast's id keeps its files.
            ?v= is required: the service worker treats storage art as final only when it has one.
  * Rows  - a card already on the address we would write is skipped, so a daily run only copies
            what is new or was replaced at the source.
  * keep_official() - load_lorcast.py and patch_pid_overrides.py rewrite image_* every day and
            must pass their rows through it, or they put the old picture back.
"""
import argparse, collections, concurrent.futures as cf, hashlib, io, os, re, sys, time
import requests

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from build_foil_index import fetch, pick
from intl_cards import Catalog, match_gallery_en

FOLDER = "/card-art/official/"
FIELDS = ("image_small", "image_normal", "image_large")
# Small and normal are the sizes the site was laid out for (and the scanner's reference check).
SIZES = {"small": (146, 80), "normal": (488, 82), "large": (1100, 80)}  # width, WebP quality
WORKERS = 12
HTTP = requests.Session()  # kept connections: opening one can take seconds, and a card needs four
HTTP.mount("https://", requests.adapters.HTTPAdapter(pool_maxsize=WORKERS))
GALLERY_ART = re.compile(r"https://ravensburger\.cloud/ci/lorcana_en_([a-z0-9]+)_(.+)_([0-9a-f]{40})/(?:card)?")


def keep_official(sb, rows):
    """Give each row that already has an official picture that picture back. By the row's OWN id: a
    promo cloned from another printing arrives carrying the other card's pictures."""
    have = {r["id"]: r for r in sb.select("cards", columns="id," + ",".join(FIELDS),
                                          filters={"image_normal": f"like.*{FOLDER}*"})}
    for row in rows:
        if row["id"] in have:
            row.update({f: have[row["id"]][f] for f in FIELDS})
    return rows


def source(card):
    """The app server's address for a gallery card (1468x2048 JPEG), None if it has no English one."""
    m = GALLERY_ART.fullmatch((pick(card["variants"]) or card["variants"][0]).get("detail_image_url") or "") \
        if card["variants"] else None
    return m and "https://api.lorcana.ravensburger.com/images/en/{}/{}_{}.jpg".format(*m.groups())


def plan(gallery, ours, codes, base):
    """{our card id: (source address, {column: our address}, how it was matched)}."""
    match, out = match_gallery_en(gallery, Catalog(ours, codes)), {}
    for g in gallery:
        m, src = match.get(g["culture_invariant_id"]), source(g)
        # "name" = same card, other number: the first Challenge promos print 25/P1, the gallery's 1/C1.
        if m and src and m["how"] != "name":
            # The sizes are part of the hash: change one and every file gets a new address.
            v = hashlib.sha1(f"{src}{SIZES}".encode()).hexdigest()[:10]
            urls = {f"image_{s}": f"{base}{FOLDER}{s}/{g['culture_invariant_id']}-{v}.webp?v=1" for s in SIZES}
            out.setdefault(m["card_id"], (src, urls, m["how"]))  # first wins, as in build_foil_index
    return out


def render(data):
    from PIL import Image
    im = Image.open(io.BytesIO(data)).convert("RGB")
    if im.width < 1100 or not 0.70 < im.width / im.height < 0.73:
        raise ValueError(f"not a card picture: {im.size}")
    out = {}
    for size, (w, q) in SIZES.items():
        b = io.BytesIO()
        im.resize((w, round(w * im.height / im.width)), Image.LANCZOS).save(b, "WEBP", quality=q, method=5)
        out[size] = b.getvalue()
    return out


def attempt(call):
    for n in range(4):
        try:
            r = call()
            if r.ok or r.status_code == 404:
                return r
            err = f"HTTP {r.status_code} {r.text[:150]}"
        except requests.RequestException as e:
            err = repr(e)[:150]
        time.sleep(2 ** n)
    raise RuntimeError(err)


def copied(sb):
    """File names already in storage. `large` is uploaded last, so it stands for all three."""
    names = []
    while True:
        r = attempt(lambda: requests.post(f"{sb.url}/storage/v1/object/list/card-art", headers=sb.auth_headers(),
                                          json={"prefix": "official/large", "limit": 1000, "offset": len(names),
                                                "sortBy": {"column": "name", "order": "asc"}}, timeout=60))
        r.raise_for_status()
        names += [f["name"] for f in r.json()]
        if len(r.json()) < 1000:
            return set(names)


def copy(sb, src, urls):
    """Copy one picture into storage. False = the app server does not have it (yet)."""
    r = attempt(lambda: HTTP.get(src, timeout=60))
    if r.status_code == 404:
        return False
    for size, data in render(r.content).items():
        path = urls[f"image_{size}"].split("/public/")[1].split("?")[0]
        up = attempt(lambda: HTTP.post(
            f"{sb.url}/storage/v1/object/{path}", data=data, timeout=60,
            headers={**sb.auth_headers(), "Content-Type": "image/webp", "x-upsert": "true",
                     "Cache-Control": "max-age=31536000"}))
        up.raise_for_status()
    return True


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--upload", action="store_true", help="copy the pictures, leave the cards alone")
    ap.add_argument("--commit", action="store_true", help="copy the pictures and point the cards at them")
    ap.add_argument("--only", help="comma-separated card ids")
    args = ap.parse_args()

    gallery, ours, codes = fetch()
    from supabase_client import Supabase
    sb = Supabase()
    want = plan(gallery, ours, codes, sb.url + "/storage/v1/object/public")
    now = {r["id"]: r for r in sb.select("cards", columns="id," + ",".join(FIELDS))}
    print(f"gallery {len(gallery)}, ours {len(ours)}, with an official picture {len(want)} "
          f"{dict(collections.Counter(h for _, _, h in want.values()))}")
    if len(want) < 3000:
        raise SystemExit("far fewer pictures than expected - the gallery's format has probably changed; stopping")
    todo = {i: w for i, w in want.items() if any(now[i][f] != u for f, u in w[1].items())}
    if args.only:
        todo = {i: todo[i] for i in args.only.split(",") if i in todo}
    print(f"already on it {sum(FOLDER in (r['image_normal'] or '') for r in now.values())}, to do {len(todo)}", flush=True)
    if not (args.upload or args.commit):
        return

    stored = copied(sb)

    def one(i):
        src, urls, _ = todo[i]
        return urls["image_large"].split("/")[-1].split("?")[0] in stored or copy(sb, src, urls)

    done, waiting, failed = [], [], []
    with cf.ThreadPoolExecutor(WORKERS) as ex:
        jobs = {ex.submit(one, i): i for i in todo}
        for n, j in enumerate(cf.as_completed(jobs), 1):
            try:
                (done if j.result() else waiting).append(jobs[j])
            except Exception as e:
                failed.append(f"{jobs[j]}: {repr(e)[:200]}")
            if n % 250 == 0:
                print(f"  {n}/{len(todo)}", flush=True)
    print(f"copied {len(done)}, not at the source yet {len(waiting)} {waiting}, failed {len(failed)}")
    for f in failed:
        print("::warning::" + f)
    if args.commit and done:
        row = {r["id"]: r for r in ours}
        # set_id and name only because an upsert has to carry the required columns.
        sb.upsert("cards", [{"id": i, "set_id": row[i]["set_id"], "name": row[i]["name"], **todo[i][1]} for i in done],
                  on_conflict="id")
        for fn in ("refresh_card_prices_latest", "refresh_price_movers"):  # both carry image_*
            sb.rpc(fn)
    if failed:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
