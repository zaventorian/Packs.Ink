"""news_draft.py - load news stories into public.news_articles (migration 217).

    python scripts/news_draft.py drafts/news/2026-12-11-tokyo-ccq.md [...]   # upsert as DRAFT
    python scripts/news_draft.py --dry-run drafts/news/*.md                  # parse + validate only
    python scripts/news_draft.py --pending                                   # what needs work
    python scripts/news_draft.py --i18n drafts/news/i18n/<slug>.json         # attach translations

Nothing this script writes is public. A story goes live only when an admin
presses Approve on /news (news_review(), migration 217). Zaven, 2026-12-21:
"I should vet and approve/deny/request edits ... an admin thing in app I can
see and click buttons on".

THE DRAFT FORMAT (what the daily intake writes, drafts/news/<date>-<slug>.md):

    ---
    date: 2026-12-11                  # when the NEWS happened (news_date)
    slug: tokyo-ccq-lottery           # [a-z0-9-], stable: it is the story's address
    kicker: Events                    # short label above the title
    tags: events, promos              # from NEWS_TAGS below
    ---
    # Headline
    **Summary.** One or two sentences: the dek, and what a home tile shows.
    ## A section
    A paragraph. **bold** and [links](https://...) are kept as written.
    - a bullet
    ![alt text](Logos/news/file.jpg "optional caption")
    ::cards slug-one, slug-two         # Format Coconut card renders
    Source: [Disney Lorcana](https://...)   # the public footnote, one line
    ## Sources and what is not confirmed
    - one bullet per source or caveat (reviewers only, never on the site)

Pictures on consecutive lines sit side by side. The first picture in the story
is the one the /news front page uses.

Rules it enforces, so a bad draft fails here and not on the site:
- a photo/data credit in PUBLIC text (test_no_photo_credits.mjs's pattern) is
  loaded but FLAGGED, and a flagged story cannot be approved. The "Sources"
  notes are reviewer-only and exempt;
- links are http(s) only;
- images are Logos/... or a host the site's CSP allows (IMG_HOSTS): anything else
  loads in a local test and is blocked on packs.ink;
- the story is short and has a picture (Zaven, 2026-12-21: "most of the stories
  are wayy too long", "most need images"). --dry-run and the load both WARN over
  MAX_WORDS or with no picture; they do not refuse;
- a PUBLISHED row is never overwritten (unpublish it in the app first);
- revising a "changes requested" draft puts it back to "draft" for review and
  keeps the reviewer's note, so the next review can see what was asked.

Translations (every story is translated, Zaven 2026-12-21) live beside the
drafts as drafts/news/i18n/<slug>.json:
    {"ja": {"kicker": "...", "title": "...", "dek": "...", "body": [blocks]}, "de": {...}, ...}
Each is stamped with the row's current en_hash; the site shows a translation
only while that hash still matches the English, so editing the English falls
back to English until it is translated again. --pending lists those.
"""
from __future__ import annotations

import argparse
import datetime
import hashlib
import json
import os
import re
import sys
import urllib.request

LANGS = ("ja", "de", "fr", "it")
NEWS_TAGS = ("products", "promos", "events", "lorecast", "prices", "coconut")
SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{2,119}$")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
# Same phrasings as scripts/test_no_photo_credits.mjs: the site never credits
# where a photo came from (Zaven, 2026-09-13).
CREDIT_RE = re.compile(r"\b(on instagram|on x\b|on twitter|shared by|courtesy of|photo by|(?<!product )photo:|(?<!product )image:|via @|lorcana ?player\b)", re.I)
LINK_RE = re.compile(r"\[([^\]]+)\]\(([^)\s]+)\)")
# The https hosts in _headers' img-src a story picture may use.
IMG_HOSTS = ("umwqowkiatjjltologrd.supabase.co", "cards.lorcast.io", "tcgplayer-cdn.tcgplayer.com", "ravensburger.cloud")
MAX_WORDS = 130  # summary + body, the longest a story should run
SRC_RE = re.compile(r"^source:\s*(.+)$", re.I)
IMG_RE = re.compile(r'^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)\s*$')
SOURCES_RE = re.compile(r"^sources\b", re.I)


class DraftError(ValueError):
    pass


def parse_front_matter(text: str) -> tuple[dict, str]:
    text = text.replace("\r\n", "\n").lstrip("\ufeff")
    if not text.startswith("---\n"):
        raise DraftError("missing front matter (--- ... ---)")
    end = text.find("\n---\n", 4)
    if end < 0:
        raise DraftError("front matter is not closed")
    meta = {}
    for line in text[4:end].split("\n"):
        line = line.split("#", 1)[0].rstrip() if not line.strip().startswith("#") else ""
        if not line.strip():
            continue
        k, _, v = line.partition(":")
        meta[k.strip().lower()] = v.strip()
    return meta, text[end + 5:]


def parse_body(md: str) -> dict:
    """Markdown subset -> {title, dek, body:[blocks], sources:[{text}]}."""
    title, dek = None, None
    blocks, sources = [], []
    in_sources = False
    para: list[str] = []
    items: list[str] | None = None
    in_dek = False  # a Summary may wrap onto more lines, up to the blank one

    def flush():
        nonlocal para, items
        if para:
            t = " ".join(s.strip() for s in para).strip()
            if t:
                (sources.append({"text": t}) if in_sources else blocks.append({"type": "p", "text": t}))
            para = []
        if items is not None:
            if in_sources:
                sources.extend({"text": t} for t in items)
            elif items:
                blocks.append({"type": "ul", "items": items})
            items = None

    for raw in md.split("\n"):
        line = raw.rstrip()
        s = line.strip()
        if not s:
            in_dek = False
            flush()
            continue
        if in_dek:
            dek += " " + s
            continue
        if s.startswith("# ") and title is None:
            flush()
            title = s[2:].strip()
            continue
        if s.startswith("## "):
            flush()
            head = s[3:].strip()
            in_sources = bool(SOURCES_RE.match(head))
            if not in_sources:
                blocks.append({"type": "h2", "text": head})
            continue
        if dek is None and not blocks and s.lower().startswith("**summary.**"):
            flush()
            dek = s[len("**summary.**"):].strip()
            in_dek = True
            continue
        m = IMG_RE.match(s)
        if m:
            flush()
            b = {"type": "img", "src": m.group(2), "alt": m.group(1)}
            if m.group(3):
                b["caption"] = m.group(3)
            blocks.append(b)
            continue
        m = None if in_sources else SRC_RE.match(s)
        if m:
            flush()
            blocks.append({"type": "src", "text": m.group(1).strip()})
            continue
        if s.startswith("::cards "):
            flush()
            blocks.append({"type": "cards", "slugs": [x.strip() for x in s[8:].split(",") if x.strip()]})
            continue
        if s.startswith("- ") or s.startswith("* "):
            if para:
                flush()
            if items is None:
                items = []
            items.append(s[2:].strip())
            continue
        if items is not None and raw.startswith("  "):
            items[-1] += " " + s  # wrapped bullet
            continue
        if items is not None:
            flush()
        para.append(s)
    flush()
    if not title:
        raise DraftError("no '# Title' line")
    return {"title": title, "dek": dek, "body": blocks, "sources": sources}


def en_hash(row: dict) -> str:
    payload = json.dumps([row.get("kicker") or "", row["title"], row.get("dek") or "", row["body"]],
                         ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()[:16]


def public_text(row: dict) -> list[str]:
    """Everything a visitor sees. NOT the sources: those are reviewer-only."""
    out = [row.get("kicker") or "", row["title"], row.get("dek") or ""]
    for b in row["body"]:
        out += [b.get("text") or "", b.get("alt") or "", b.get("caption") or ""] + list(b.get("items") or [])
    return [t for t in out if t]


def credit_flags(row: dict) -> list[str]:
    """Public text that names a photo/data source. Loaded, but flagged: the
    database refuses to approve a flagged story (news_review)."""
    return [f"names a source in public text: {t[:120]}" for t in public_text(row) if CREDIT_RE.search(t)]


def validate(row: dict) -> None:
    if not SLUG_RE.match(row["slug"]):
        raise DraftError(f"bad slug {row['slug']!r}")
    if not DATE_RE.match(row["news_date"]):
        raise DraftError(f"bad date {row['news_date']!r}")
    bad_tags = [t for t in row["tags"] if t not in NEWS_TAGS]
    if bad_tags:
        raise DraftError(f"unknown tags {bad_tags} (allowed: {', '.join(NEWS_TAGS)})")
    for t in public_text(row) + [s.get("text") or "" for s in row["sources"]]:
        for _, url in LINK_RE.findall(t):
            if not re.match(r"^https?://", url):
                raise DraftError(f"link is not http(s): {url!r}")
    for b in row["body"]:
        if b["type"] == "img" and not b["src"].startswith("Logos/") \
                and not any(b["src"].startswith(f"https://{h}/") for h in IMG_HOSTS):
            raise DraftError(f"image must be under Logos/ or on {', '.join(IMG_HOSTS)}: {b['src']!r}")


def length_warnings(row: dict) -> list[str]:
    words = len((row.get("dek") or "").split())
    for b in row["body"]:
        if b["type"] in ("p", "h2", "ul"):
            words += len(" ".join([b.get("text") or ""] + list(b.get("items") or [])).split())
    out = [f"{words} words (keep it under {MAX_WORDS})"] if words > MAX_WORDS else []
    if not any(b["type"] in ("img", "cards") for b in row["body"]):
        out.append("no picture")
    return out


def row_from_file(path: str) -> dict:
    meta, md = parse_front_matter(open(path, encoding="utf-8").read())
    parsed = parse_body(md)
    row = {
        "slug": meta.get("slug") or "",
        "news_date": meta.get("date") or "",
        "kicker": meta.get("kicker") or "",
        "tags": [t.strip().lower() for t in (meta.get("tags") or "").split(",") if t.strip()],
        **parsed,
    }
    validate(row)
    row["en_hash"] = en_hash(row)
    row["flags"] = credit_flags(row)
    return row


# --- Supabase (service role; scripts/.env, the same as every loader) ---------

def _env():
    here = os.path.dirname(os.path.abspath(__file__))
    for p in (os.path.join(here, ".env"), os.environ.get("PACKSINK_ENV", "")):
        if p and os.path.exists(p):
            for line in open(p, encoding="utf-8"):
                k, _, v = line.strip().partition("=")
                if k and v and k not in os.environ:
                    os.environ[k] = v.strip().strip('"')
    url, key = os.environ.get("SUPABASE_URL"), os.environ.get("SUPABASE_SERVICE_KEY")
    if not url or not key:
        sys.exit("SUPABASE_URL / SUPABASE_SERVICE_KEY missing (scripts/.env, or PACKSINK_ENV=<path>)")
    return url.rstrip("/"), key


def _req(method: str, path: str, body=None, prefer: str | None = None):
    url, key = _env()
    h = {"apikey": key, "Authorization": "Bearer " + key, "Content-Type": "application/json"}
    if prefer:
        h["Prefer"] = prefer
    data = json.dumps(body).encode("utf-8") if body is not None else None
    r = urllib.request.Request(url + "/rest/v1/" + path, data=data, method=method, headers=h)
    with urllib.request.urlopen(r, timeout=60) as resp:
        raw = resp.read()
        return json.loads(raw) if raw else None


def existing(slug: str) -> dict | None:
    rows = _req("GET", "news_articles?select=slug,status,en_hash&slug=eq." + slug)
    return rows[0] if rows else None


def upsert(row: dict, origin: str) -> str:
    cur = existing(row["slug"])
    if cur and cur["status"] == "published":
        if cur["en_hash"] == row["en_hash"]:
            return "unchanged (published)"
        raise DraftError("is PUBLISHED; unpublish it on /news before replacing it")
    if cur and cur["status"] == "denied":
        return "skipped (denied)"
    fields = {k: row[k] for k in ("news_date", "kicker", "tags", "title", "dek", "body", "sources", "en_hash", "flags")}
    if cur:
        if cur["en_hash"] == row["en_hash"] and cur["status"] == "draft":
            return "unchanged"
        fields["status"] = "draft"  # a revision goes back to the queue; review_note stays
        fields["updated_at"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
        _req("PATCH", "news_articles?slug=eq." + row["slug"], fields)
        return "revised -> draft" if cur["status"] == "changes_requested" else "updated"
    _req("POST", "news_articles", {"slug": row["slug"], "status": "draft", "origin": origin, **fields},
         prefer="return=minimal")
    return "inserted as draft"


def attach_i18n(path: str) -> str:
    slug = os.path.splitext(os.path.basename(path))[0]
    tr = json.load(open(path, encoding="utf-8"))
    rows = _req("GET", "news_articles?select=slug,en_hash,i18n,title,body&slug=eq." + slug)
    if not rows:
        raise DraftError(f"no article {slug!r}")
    cur = rows[0]
    out = dict(cur.get("i18n") or {})
    for lang, t in tr.items():
        if lang not in LANGS:
            raise DraftError(f"unknown language {lang!r}")
        if not t.get("title"):
            raise DraftError(f"{lang}: no title")
        if len(t.get("body") or []) != len(cur["body"]):
            raise DraftError(f"{lang}: body has {len(t.get('body') or [])} blocks, English has {len(cur['body'])}")
        for a, b in zip(t["body"], cur["body"]):
            if a.get("type") != b.get("type"):
                raise DraftError(f"{lang}: block types differ ({a.get('type')} vs {b.get('type')})")
        for s in [t.get("title", ""), t.get("dek") or ""] + [x.get("text") or "" for x in t["body"]]:
            if CREDIT_RE.search(s):
                raise DraftError(f"{lang}: photo credit in {s[:60]!r}")
        out[lang] = {**{k: t.get(k) for k in ("kicker", "title", "dek", "body")}, "en_hash": cur["en_hash"]}
    _req("PATCH", "news_articles?slug=eq." + slug, {"i18n": out})
    return f"{slug}: {', '.join(sorted(tr))} attached at en_hash {cur['en_hash']}"


def pending() -> None:
    rows = _req("GET", "news_articles?select=slug,status,news_date,en_hash,i18n,review_note&order=news_date.desc")
    asked = [r for r in rows if r["status"] == "changes_requested"]
    stale = [(r["slug"], [l for l in LANGS if (r.get("i18n") or {}).get(l, {}).get("en_hash") != r["en_hash"]])
             for r in rows if r["status"] in ("published", "draft")]
    stale = [(s, ls) for s, ls in stale if ls]
    print(f"{len(rows)} stories: " + ", ".join(f"{k} {sum(1 for r in rows if r['status'] == k)}"
                                              for k in ("draft", "changes_requested", "published", "denied")))
    print("\nChanges requested (revise the draft, then re-run this script on it):")
    for r in asked:
        print(f"  {r['slug']}: {r['review_note']}")
    print("\nNeeds translation (missing or out of date):")
    for s, ls in stale:
        print(f"  {s}: {', '.join(ls)}")


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("files", nargs="*")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--pending", action="store_true")
    ap.add_argument("--i18n", action="append", default=[])
    ap.add_argument("--origin", default="intake")
    a = ap.parse_args(argv)
    fails = 0
    if a.pending:
        pending()
    for f in a.files:
        try:
            row = row_from_file(f)
            msg = "ok (dry run)" if a.dry_run else upsert(row, a.origin)
            print(f"{row['slug']}: {msg} [{len(row['body'])} blocks, {len(row['sources'])} sources, tags {row['tags']}]")
            for fl in row["flags"]:
                print(f"  FLAG {fl}")
            for wn in length_warnings(row):
                print(f"  WARN {wn}")
        except (DraftError, OSError) as e:
            fails += 1
            print(f"FAIL {f}: {e}")
    for f in a.i18n:
        try:
            print(attach_i18n(f) if not a.dry_run else f"{f}: dry run")
        except (DraftError, OSError, json.JSONDecodeError) as e:
            fails += 1
            print(f"FAIL {f}: {e}")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
