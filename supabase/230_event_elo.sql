-- 230_event_elo.sql — /compete: everyone's Career Elo before and after one event.
--
-- eLorcana rates an event as a whole here (rph_results.elo_before / elo_after, 213). With every
-- player's starting rating the page works out what each round moved (eloByRound, live/engine.mjs),
-- so nothing per match is stored. player_profile already returns the same two numbers per event.
--
-- row = [uid, before, after]. An event eLorcana hasn't rated is an empty list. Idempotent; needs 213.

create or replace function public.event_elo(p_event bigint)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(jsonb_agg(jsonb_build_array(uid, elo_before, elo_after) order by uid), '[]'::jsonb)
    from public.rph_results
   where event_id = p_event and elo_before is not null and elo_after is not null;
$$;

revoke all on function public.event_elo(bigint) from public;
grant execute on function public.event_elo(bigint) to anon, authenticated;

notify pgrst, 'reload schema';
