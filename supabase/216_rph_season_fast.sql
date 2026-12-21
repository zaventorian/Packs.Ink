-- 216_rph_season_fast.sql — circuit_season (215) rewritten for speed; same output, same order.
--
-- 215 looked up each leader's latest handle, latest Elo and best finish with a correlated
-- subquery for EVERY player with 2+ circuit events, before cutting to the top 200. On the loaded
-- data (12/21: 320k results) that took 2.6-3.6 s, past anon's 3 s statement_timeout, so the
-- Season leaderboard would fail on a cold edge cache. Here the top 200 are picked first and the
-- three lookups are one DISTINCT ON pass each: ~0.13-0.19 s. Output checked equal to 215 on four
-- windows on production before applying, and live/tools/check_215_pglite.mjs applies 216 after
-- 215 and compares against live/profiles_local.mjs season().
--
-- SECURITY DEFINER with a pinned search_path, as in 215. Idempotent; requires 213.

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
  top as (
    select a.*, case when a.w + a.l + a.d > 0 then round(100.0 * a.w / (a.w + a.l + a.d), 1) end win_pct
      from agg a
     order by a.top8 desc, a.wins desc,
              case when a.w + a.l + a.d > 0 then round(100.0 * a.w / (a.w + a.l + a.d), 1) end desc nulls last,
              a.uid
     limit 200
  ),
  rt as (select r.* from r join top t on t.uid = r.uid),
  hl as (select distinct on (uid) uid, handle from rt where handle is not null
          order by uid, start_date desc, event_id desc),
  el as (select distinct on (uid) uid, elo_after from rt where elo_after is not null
          order by uid, start_date desc, event_id desc),
  bs as (select distinct on (uid) uid,
                jsonb_build_object('place', place, 'players', players, 'event_id', event_id) best
           from rt where place > 0
          order by uid, place::numeric / greatest(players, 1), players desc, start_date desc, event_id desc),
  ld as (select t.*, hl.handle, el.elo_after elo, bs.best
           from top t
           left join hl on hl.uid = t.uid
           left join el on el.uid = t.uid
           left join bs on bs.uid = t.uid),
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
