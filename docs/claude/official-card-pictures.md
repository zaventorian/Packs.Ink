# Card pictures come from the official app (2026-12-29)

Compared on all 3,549 cards that could be scored, about 104 of our pictures were clearly worse than the official ones:
recompressed, tinted foil scans, photos, one in French. So the picture on nearly every card is now
our own copy of the one the official app shows.

- **Source**: `api.lorcana.ravensburger.com/images/en/<set>/<cn>_<hash>.jpg`, 1468x2048. The address is
  derived from the gallery page's `detail_image_url`. The website's own copy (`ravensburger.cloud/.../card`)
  is smaller and missing for about 20 cards the app server does have.
- **Ours**: `card-art/official/{small,normal,large}/<Ravensburger id>-<hash>.webp?v=1`, 146/488/1100 px wide.
  small and normal are the sizes Lorcast served. The hash covers the source address and the sizes, so a
  replaced picture (or a changed size) gets a new file and no cache can serve the old one.
- **Daily**: `scripts/official_art.py --commit`, last step of the ETL metadata job. It only copies what is new.
  By hand: no flag = report, `--upload` = files only, `--only <ids>`.
- **Who could undo it**: `load_lorcast.py` and `patch_pid_overrides.py` rewrite `image_*` every day. Both go
  through `keep_official()`, which goes by the row's OWN id (promo rows are clones of another card).
- **Cards the gallery lacks keep the picture they have** (Coconut, regional promos, a few variants).
- **Not used**: the gallery's picture when only the NAME matches. The first Challenge promos (`cp` 25, 41-43)
  print 25/P1 ... and the gallery's print 1/C1 ....: same card, other printing.
- **Discord index**: `build_index.mjs` stores no official address for a card with Lorcast's id (it derives those),
  otherwise ~3,500 URLs go into the Worker.
- Still on Lorcast by id, and unaffected: scanner thumbnails, the bot's fallback, `box.html`.
  `bake_proxy_blank_mask.py` selects rows by their Lorcast address, so it needs changing before its next run.
- **Undo**: the addresses from before the switch are in `PacksInkBackup/card_images_2026-12-29/`.
