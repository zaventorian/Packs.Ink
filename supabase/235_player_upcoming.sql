-- 235_player_upcoming.sql: the events a player is signed up for, for their Compete page and card.
--
-- Zaven's call, 2026-12-31: every sign-up, for everyone, weeklies included. It reverses 232's rule
-- that only the linked account sees its own. Rows come from scripts/elo/sync_signups.py, once a day.
--
-- PRIVACY: rph_signups still has no anon / authenticated grant: a readable one is a bulk list of
-- who will be where. player_upcoming() answers for one player at a time. Idempotent; needs 113 and 232.

-- Soonest first; [] when there are none. A day of slack, because the page decides what is over by
-- the event's own calendar day.
create or replace function public.player_upcoming(p_uid bigint)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', e.event_id, 'name', e.name, 'kind', e.kind, 'start', e.start_datetime, 'tz', e.timezone,
           'store', e.store_name, 'city', e.city, 'state', e.state, 'country', e.country)
         order by e.start_datetime, e.event_id), '[]'::jsonb)
    from public.rph_signups s
    join public.lorcana_events e on e.event_id = s.event_id
   where s.uid = p_uid
     and e.start_datetime > now() - interval '1 day';
$$;
revoke all on function public.player_upcoming(bigint) from public;
grant execute on function public.player_upcoming(bigint) to anon, authenticated;

notify pgrst, 'reload schema';
