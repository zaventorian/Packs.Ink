-- 215_rph_season.sql — the Season hub (/live?v=season): one jsonb answer for a date window
-- over CIRCUIT events only (worlds, championship, dlc, ccq), from the 213 tables.
--
--   {from, to,
--    leaders: [{uid, handle, events, w, l, d, win_pct, top8, wins, best:{place, players, event_id}, elo}],
--    events:  [{id, date, name, tier, players, winner:{uid, handle}|null}]}
--
-- Leaders: players with >= 2 circuit events in the window, ordered top8 desc, wins desc,
-- win_pct desc, uid; at most 200. `handle` = their latest handle in the window, `elo` = their
-- latest eLorcana elo_after in the window (null when none). `best` = smallest place / players
-- (ties: bigger field, then newest), as in player_profile. Events newest first, at most 100.
-- Same output and ordering as live/profiles_local.mjs season(); the page reads it through
-- /live-api/season (worker/live_profiles.mjs), behind the LIVE_PROFILES switch.
--
-- SECURITY DEFINER with a pinned search_path; it reads only what anon can already SELECT on
-- rph_events / rph_results and returns no account names. Idempotent; safe to re-run.
-- Requires 213 (apply it first).

create or replace function public.circuit_season(p_from date, p_to date)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with r as (
    select x.uid, x.handle, x.w, x.l, x.d, x.place, x.elo_after,
           e.id event_id, e.start_date, e.players
      from public.rph_results x
      join public.rph_events e on e.id = x.event_id
     where e.tier in ('worlds', 'championship', 'dlc', 'ccq')
       and e.start_date between p_from and p_to
  ),
  agg as (
    select uid, count(*)::int events,
           sum(w)::int w, sum(l)::int l, sum(d)::int d,
           (count(*) filter (where place between 1 and 8))::int top8,
           (count(*) filter (where place = 1))::int wins
      from r
     group by uid
    having count(*) >= 2
  ),
  ld as (
    select a.uid, a.events, a.w, a.l, a.d, a.top8, a.wins,
           case when a.w + a.l + a.d > 0 then round(100.0 * a.w / (a.w + a.l + a.d), 1) end win_pct,
           (select x.handle from r x where x.uid = a.uid and x.handle is not null
             order by x.start_date desc, x.event_id desc limit 1) handle,
           (select x.elo_after from r x where x.uid = a.uid and x.elo_after is not null
             order by x.start_date desc, x.event_id desc limit 1) elo,
           (select jsonb_build_object('place', x.place, 'players', x.players, 'event_id', x.event_id)
              from r x where x.uid = a.uid and x.place > 0
             order by x.place::numeric / greatest(x.players, 1), x.players desc, x.start_date desc, x.event_id desc
             limit 1) best
      from agg a
     order by a.top8 desc, a.wins desc,
              case when a.w + a.l + a.d > 0 then round(100.0 * a.w / (a.w + a.l + a.d), 1) end desc nulls last,
              a.uid
     limit 200
  ),
  ev as (
    select e.id, e.start_date, e.name, e.tier, e.players,
           (select jsonb_build_object('uid', x.uid, 'handle', x.handle)
              from public.rph_results x where x.event_id = e.id and x.place = 1
             order by x.uid limit 1) winner
      from public.rph_events e
     where e.tier in ('worlds', 'championship', 'dlc', 'ccq')
       and e.start_date between p_from and p_to
       and exists (select 1 from public.rph_results x where x.event_id = e.id)
     order by e.start_date desc, e.id desc
     limit 100
  )
  select jsonb_build_object(
    'from', p_from, 'to', p_to,
    'leaders', coalesce((select jsonb_agg(jsonb_build_object(
                 'uid', uid, 'handle', handle, 'events', events, 'w', w, 'l', l, 'd', d,
                 'win_pct', win_pct, 'top8', top8, 'wins', wins, 'best', best, 'elo', elo)
               order by top8 desc, wins desc, win_pct desc nulls last, uid) from ld), '[]'::jsonb),
    'events', coalesce((select jsonb_agg(jsonb_build_object(
                 'id', id, 'date', start_date, 'name', name, 'tier', tier, 'players', players, 'winner', winner)
               order by start_date desc, id desc) from ev), '[]'::jsonb));
$$;

revoke all on function public.circuit_season(date, date) from public;
grant execute on function public.circuit_season(date, date) to anon, authenticated;
