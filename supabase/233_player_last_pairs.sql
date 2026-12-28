-- 233_player_last_pairs.sql — event pages: the ink pair each player was last seen on.
--
-- A store event's pairings almost never carry ink pairs. The archive (213) knows what thousands of
-- players brought to an earlier event, so the event page shows that, faded, until this event's own
-- pair is posted. player_profile already publishes each of these; this is the newest one for every
-- player in one answer, so a page asks once instead of once per name.
--
-- {"amber-steel": [uid, ...], ...}, from events of the last 180 days. Idempotent; needs 213.

create or replace function public.player_last_pairs()
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with l as (
    select distinct on (x.uid) x.uid, x.pair
      from public.rph_results x
      join public.rph_events e on e.id = x.event_id
     where x.pair is not null and x.w + x.l + x.d > 0 and e.start_date >= current_date - 180
     order by x.uid, e.start_date desc, e.id desc
  )
  select coalesce(jsonb_object_agg(pair, uids), '{}'::jsonb)
    from (select pair, jsonb_agg(uid order by uid) uids from l group by pair) g;
$$;

revoke all on function public.player_last_pairs() from public;
grant execute on function public.player_last_pairs() to anon, authenticated;

notify pgrst, 'reload schema';
