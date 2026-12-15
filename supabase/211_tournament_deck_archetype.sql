-- 211_tournament_deck_archetype.sql — an admin-set archetype label per
-- tournament result ("Circle", "Detectives").
--
-- The site names most decks from card rules in the browser (Index.html,
-- TOURNEY_ARCHETYPES). This column is only the override: null = use the rule.
-- It sits on tournament_decks, not decks, because it describes this result;
-- decks.name stays the player's own title.
--
-- Written through its own RPC so admin_update_tournament_deck keeps its
-- 5-argument signature (the live client calls that one).
-- Idempotent; safe to re-run.

alter table public.tournament_decks
  add column if not exists archetype text;

do $$ begin
  alter table public.tournament_decks
    add constraint tournament_decks_archetype_len check (archetype is null or char_length(archetype) between 1 and 40);
exception when duplicate_object then null; end $$;

-- Same view, one column appended at the end (create or replace allows that).
create or replace view public.tournament_results_v
with (security_invoker = on) as
 select td.id as result_id,
    td.tournament_id,
    t.name as tournament_name,
    t.event_date,
    t.format as tournament_format,
    t.num_players,
    td.place,
    td.place_rank,
    td.player_name,
    td.inserted_at as result_inserted_at,
    d.id as deck_id,
    d.name as deck_name,
    d.user_id as deck_owner_id,
    d.visibility as deck_visibility,
    d.inks as deck_inks,
    d.share_token as deck_share_token,
    d.updated_at as deck_updated_at,
    td.archetype
   from public.tournament_decks td
     join public.tournaments t on t.id = td.tournament_id
     left join public.decks d on d.id = td.deck_id;

grant select on public.tournament_results_v to anon, authenticated;

-- '' or null clears the override (back to the rule's label).
create or replace function public.admin_set_tournament_deck_archetype(p_result_id uuid, p_archetype text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or not public.is_tournament_admin(v_uid) then
    raise exception 'not authorized';
  end if;
  update public.tournament_decks
     set archetype = nullif(left(btrim(coalesce(p_archetype, '')), 40), '')
   where id = p_result_id;
end;
$$;

revoke all on function public.admin_set_tournament_deck_archetype(uuid, text) from public, anon;
grant execute on function public.admin_set_tournament_deck_archetype(uuid, text) to authenticated;

notify pgrst, 'reload schema';
