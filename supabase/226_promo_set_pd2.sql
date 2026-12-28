-- 226_promo_set_pd2.sql
-- Set row for PD2, the product-promo series after PD1. Lorcast has not indexed
-- it. Its first card is Mickey Mouse - Expedition Leader 1/PD2, packed in the
-- book "A Visual Guide Through the Magical Realm", on sale from 2027-01-15 at
-- the EPCOT International Festival of the Arts.
-- code is NULL for the reason 222 gives: a claimed code would make load_lorcast
-- skip the real set the day Lorcast publishes it. The card is a REPRINT_PROMOS
-- row in scripts/patch_pid_overrides.py; apply this first or that upsert fails.
insert into public.sets (id, code, name, released_at, card_count, tcgplayer_group_id)
values ('set_promo_pd2', null, 'PD2', '2027-01-15', null, null)
on conflict (id) do update
  set name = excluded.name, released_at = excluded.released_at;
notify pgrst, 'reload schema';
