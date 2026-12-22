-- 222_promo_sets_p5_rav.sql
-- Set rows for two promo codes Lorcast has not indexed (checked 2026-12-21:
-- /v0/sets/P5 and /v0/sets/RAV are both "not found"):
--   P5  = the 2026-27 promo set. 1/P5 is the Ink Pair Prizing promo, first
--         handed out at DLC London (2026-11-13).
--   RAV = Ravensburger's holiday promo, sent to Play Hub stores 2026-12-18.
-- code is NULL for the reason 166 and 178 give: a claimed code would make
-- load_lorcast skip the real set, and every card in it, the day Lorcast
-- publishes it. The cards are REPRINT_PROMOS rows in
-- scripts/patch_pid_overrides.py; apply this first or that upsert fails.
insert into public.sets (id, code, name, released_at, card_count, tcgplayer_group_id)
values ('set_promo_p5',  null, 'Promo Set 5',               '2026-11-13', null, null),
       ('set_promo_rav', null, 'Ravensburger Promos (RAV)', '2026-12-18', null, null)
on conflict (id) do update
  set name = excluded.name, released_at = excluded.released_at;
notify pgrst, 'reload schema';
