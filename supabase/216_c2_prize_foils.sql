-- 216_c2_prize_foils.sql
--
-- The two Lorcana Challenge Year 3 (C2) prize FOILS the catalog never had
-- (Zaven, 2026-12-21: "the top worlds prize isn't [listed]" / "I see Stand
-- Out, but not Headless Horseman"). Neither Lorcast nor TCGplayer lists
-- either one, so they are manual rows, the same shape as migration 156.
--
--   #19 Minnie Mouse - Amethyst Champion, FOIL: given to every competitor at
--       the 2026 World Championship (the winner gets a second). LorcanaPlayer's
--       card page gives "Card ID 19/C2" and its official image is named
--       "19-C2-EN-10". #20 (migration 156) is the non-foil LGS copy.
--   #13 The Headless Horseman - Cursed Rider, FOIL: the Top 32 prize at the
--       2026 Disney Lorcana Challenge Championships (disneylorcana.com's
--       Championships information page). ⚠ The NUMBER is inferred, not read:
--       the four prize foils are 11/12/13/14 for the non-foils 15/16/17/18
--       (11 Stand Out, 12 Down in New Orleans, 14 Tinker Bell were read off
--       TCGplayer photos), so Horseman is 13. Re-check when a photo appears;
--       only collector_number would change, never the id.
--
-- Both rows copy text and stats from their non-foil partner and borrow its
-- art (a foil of the same picture) until a real scan exists. No
-- tcgplayer_product_id: there is no listing to price them. Lorcast does not
-- know these ids, so load_lorcast never touches them. Idempotent.

insert into public.cards (
  id, set_id, name, version, collector_number, rarity, ink, inks, cost,
  inkable, card_type, classifications, text, flavor_text, illustrators,
  strength, willpower, lore, move_cost, tcgplayer_product_id,
  image_small, image_normal, image_large
)
select v.new_id, c.set_id, c.name, c.version, v.cn, c.rarity, c.ink, c.inks, c.cost,
  c.inkable, c.card_type, c.classifications, c.text, c.flavor_text, c.illustrators,
  c.strength, c.willpower, c.lore, c.move_cost, null,
  c.image_small, c.image_normal, c.image_large
from (values
  ('crd_c2_13_headless_horseman_cursed_rider_foil', '13', 'crd_f64c2b670af947f8bca5f1ce7a5a88d9'),
  ('crd_c2_19_minnie_amethyst_champion_foil',       '19', 'crd_c2minniewc2026amethystchamp20')
) as v(new_id, cn, base_id)
join public.cards c on c.id = v.base_id
on conflict (id) do nothing;

notify pgrst, 'reload schema';
