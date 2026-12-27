-- 231_player_opponents.sql — /compete: everyone a player has been paired with, and each meeting.
--
-- The opponents box on a player's page. player_profile (213) has only the eight met most often and
-- player_h2h answers for one opponent at a time. The matches are rph_matches, which player_h2h already
-- publishes; the page has the events' names and dates from player_profile, so only ids are sent.
--
-- [[uid, handle, [[event_id, round, res, their ink pair], ...] newest first], ...] most met first.
-- res is from p_uid's side: w, l, d, x (double loss). Idempotent; needs 213.

create or replace function public.player_opponents(p_uid bigint)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with mm as (
    select case when m.a = p_uid then m.b else m.a end opp, m.event_id, m.round, e.start_date,
           case when m.res in ('d', 'i') then 'd' when m.res = 'x' then 'x'
                when (m.res = 'a') = (m.a = p_uid) then 'w' else 'l' end res
      from public.rph_matches m
      join public.rph_events e on e.id = m.event_id
     where m.a = p_uid or m.b = p_uid
  ),
  o as (
    -- the name they played under when last met: their newest one anywhere took seconds to look up
    select mm.opp, count(*) n, max(mm.start_date) last_met,
           (array_agg(r.handle order by mm.start_date desc, mm.event_id desc) filter (where r.handle is not null))[1] handle,
           jsonb_agg(jsonb_build_array(mm.event_id, mm.round, mm.res, r.pair)
                     order by mm.start_date desc, mm.event_id desc, mm.round desc) meetings
      from mm
      left join public.rph_results r on r.event_id = mm.event_id and r.uid = mm.opp
     group by mm.opp
  )
  select coalesce(jsonb_agg(jsonb_build_array(o.opp, o.handle, o.meetings)
                            order by o.n desc, o.last_met desc, o.opp), '[]'::jsonb)
    from o;
$$;

revoke all on function public.player_opponents(bigint) from public;
grant execute on function public.player_opponents(bigint) to anon, authenticated;

notify pgrst, 'reload schema';
