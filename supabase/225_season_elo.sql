-- 225_season_elo.sql — /compete: the season standings ranked by a Season Elo.
--
-- Zaven, 2026-12-22: the best-five score (219, 224) rewarded playing more. Season Elo starts
-- everyone at 1500 and replays the season's circuit matches in order, 32 points at stake in each:
-- a draw is half a win; intentional draws, double losses and byes are not matches played.
-- seasonElo() in live/circuit.mjs is the same rule; live/tools/check_219_pglite.mjs compares the
-- two for every player of every season.
--
-- New functions, so the page before this one keeps circuit_standings and circuit_board. Same
-- shapes: `score` is now the Season Elo, `elo` is still eLorcana's.
-- Replaying a season takes a second, and far longer on a busy database, against anon's 3 s limit.
-- So the ratings are stored (rph_season_ratings) and scripts/load_rph_profiles.py calls
-- refresh_season_elo() after every load.
--
-- SECURITY DEFINER over tables anon cannot read (213), pinned search_path. Idempotent; needs 219.

create or replace function public.rph_season_elo(p_season int)
returns table (uid bigint, elo numeric)
language plpgsql
stable
set search_path = public, pg_temp
as $$
declare
  ids bigint[];
  r   double precision[];
  m   record;
  x   double precision;
begin
  select array_agg(t.u order by t.u), array_agg(1500::double precision) into ids, r
    from (select distinct z.u from public.rph_events e
            join public.rph_matches q on q.event_id = e.id cross join lateral (values (q.a), (q.b)) z(u)
           where public.rph_is_circuit(e.id, e.tier) and public.rph_season(e.id, e.tier, e.start_date) = p_season) t;
  if ids is null then return; end if;
  for m in
    with ix as materialized (select t.u, t.i::int i from unnest(ids) with ordinality t(u, i))
    select ia.i, ib.i j, case q.res when 'a' then 1 when 'b' then 0 else 0.5 end::double precision s
      from public.rph_events e join public.rph_matches q on q.event_id = e.id
      join ix ia on ia.u = q.a join ix ib on ib.u = q.b
     where public.rph_is_circuit(e.id, e.tier) and public.rph_season(e.id, e.tier, e.start_date) = p_season
       and q.res in ('a', 'b', 'd')
     order by e.start_date, e.id, q.round, q.a, q.b
  loop
    x := 32 * (m.s - 1 / (1 + power(10::double precision, (r[m.j] - r[m.i]) / 400)));
    r[m.i] := r[m.i] + x;
    r[m.j] := r[m.j] - x;
  end loop;
  return query select t.u, round(t.v::numeric, 1) from unnest(ids, r) t(u, v);
end $$;

create table if not exists public.rph_season_ratings (
  season int     not null,
  uid    bigint  not null,
  elo    numeric not null,
  primary key (season, uid)
);
-- Person-level, locked like the other rph tables (213): the functions below are the only way in.
alter table public.rph_season_ratings enable row level security;
revoke all on public.rph_season_ratings from public, anon, authenticated;
grant all on public.rph_season_ratings to service_role;
drop policy if exists rph_season_ratings_service on public.rph_season_ratings;
create policy rph_season_ratings_service on public.rph_season_ratings for all to service_role using (true) with check (true);

-- Replace every season's ratings from the matches now loaded. Returns {season: players}.
create or replace function public.refresh_season_elo()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
set statement_timeout = '120s'
as $$
begin
  delete from public.rph_season_ratings where season > 0;
  insert into public.rph_season_ratings (season, uid, elo)
    select n.s, e.uid, e.elo
      from (select distinct public.rph_season(id, tier, start_date) s from public.rph_events where public.rph_is_circuit(id, tier)) n
      cross join lateral public.rph_season_elo(n.s) e;
  return (select jsonb_object_agg(season, n) from (select season, count(*) n from public.rph_season_ratings group by season) q);
end $$;

-- One season: the top 300 players, and every circuit event with its winner (and its Top 8 for the
-- bigger ones). Entries that never played a match don't count.
create or replace function public.season_standings(p_season int)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with ev as materialized (
    select e.* from public.rph_events e
     where public.rph_is_circuit(e.id, e.tier) and public.rph_season(e.id, e.tier, e.start_date) = p_season
  ),
  r as materialized (
    select x.uid, x.handle, x.w, x.l, x.d, x.place, x.pair, x.elo_after,
           e.id event_id, e.start_date, e.players, e.tier,
           public.rph_finish_score(e.id, e.tier, e.name, e.players, x.place) fin
      from ev e join public.rph_results x on x.event_id = e.id
     where x.w + x.l + x.d > 0
  ),
  agg as (
    select r.uid, count(*)::int events, sum(r.w)::int w, sum(r.l)::int l, sum(r.d)::int d,
           (count(*) filter (where place between 1 and 8))::int top8,
           (count(*) filter (where place = 1))::int wins
      from r group by r.uid
  ),
  top as (select a.*, coalesce(s.elo, 1500.0) score from agg a left join public.rph_season_ratings s on s.season = p_season and s.uid = a.uid
           order by score desc, wins desc, top8 desc, a.uid limit 300),
  rt as (select r.* from r join top t on t.uid = r.uid),
  hl as (select distinct on (uid) uid, handle from rt where handle is not null order by uid, start_date desc, event_id desc),
  el as (select distinct on (uid) uid, elo_after from rt where elo_after is not null order by uid, start_date desc, event_id desc),
  bs as (select distinct on (uid) uid, jsonb_build_object('place', place, 'players', players, 'event_id', event_id) best
           from rt where place > 0 order by uid, fin desc, players desc, start_date desc, event_id desc)
  select jsonb_build_object(
    'season', p_season,
    'players', (select count(*) from agg),
    'leaders', coalesce((select jsonb_agg(jsonb_build_object(
                 'uid', t.uid, 'handle', hl.handle, 'score', t.score, 'events', t.events, 'w', t.w, 'l', t.l, 'd', t.d,
                 'top8', t.top8, 'wins', t.wins, 'best', bs.best, 'elo', el.elo_after)
               order by t.score desc, t.wins desc, t.top8 desc, t.uid)
               from top t left join hl on hl.uid = t.uid left join el on el.uid = t.uid left join bs on bs.uid = t.uid), '[]'::jsonb),
    'events', coalesce((select jsonb_agg(jsonb_build_object(
                 'id', e.id, 'date', e.start_date, 'name', e.name, 'tier', e.tier, 'players', e.players,
                 'city', e.city, 'state', e.state, 'country', e.country,
                 'top', coalesce((select jsonb_agg(jsonb_build_object('uid', x.uid, 'handle', x.handle, 'place', x.place, 'pair', x.pair)
                                  order by x.place, x.uid)
                                  from r x where x.event_id = e.id and x.place between 1 and case when e.tier = 'ccq' then 1 else 8 end), '[]'::jsonb))
               order by e.start_date desc, e.players desc, e.id desc)
               from ev e where exists (select 1 from r x where x.event_id = e.id)), '[]'::jsonb));
$$;

-- The same season for every player.
-- row = [uid, handle, Season Elo, events, w, l, d, best place, best event id, eLorcana Elo];
-- `fields` = the size of every event a row points at.
create or replace function public.season_board(p_season int)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with ev as materialized (
    select e.* from public.rph_events e
     where public.rph_is_circuit(e.id, e.tier) and public.rph_season(e.id, e.tier, e.start_date) = p_season
  ),
  k as (
    select x.uid, x.handle, x.w, x.l, x.d, x.place, x.elo_after, e.id event_id, e.start_date,
           row_number() over (partition by x.uid order by public.rph_finish_score(e.id, e.tier, e.name, e.players, x.place) desc nulls last,
                              e.players desc, e.start_date desc, e.id desc) rn
      from ev e join public.rph_results x on x.event_id = e.id
     where x.w + x.l + x.d > 0
  ),
  agg as (
    select k.uid, count(*)::int events, sum(w)::int w, sum(l)::int l, sum(d)::int d,
           max(place) filter (where rn = 1 and place > 0) place, max(event_id) filter (where rn = 1 and place > 0) event_id,
           (array_agg(handle order by start_date desc, event_id desc) filter (where handle is not null))[1] handle,
           (array_agg(elo_after order by start_date desc, event_id desc) filter (where elo_after is not null))[1] elo
      from k group by k.uid
  ),
  b as (select a.*, coalesce(s.elo, 1500.0) score from agg a left join public.rph_season_ratings s on s.season = p_season and s.uid = a.uid)
  select jsonb_build_object(
    'season', p_season,
    'rows', coalesce((select jsonb_agg(jsonb_build_array(uid, handle, score, events, w, l, d, place, event_id, elo) order by score desc, uid) from b), '[]'::jsonb),
    'fields', coalesce((select jsonb_object_agg(e.id, e.players) from ev e where exists (select 1 from b where b.event_id = e.id)), '{}'::jsonb));
$$;

-- Supabase grants new functions to anon by default, so these are revoked by name.
revoke all on function public.rph_season_elo(int), public.refresh_season_elo() from public, anon, authenticated;
grant execute on function public.refresh_season_elo() to service_role;
revoke all on function public.season_standings(int), public.season_board(int) from public;
grant execute on function public.season_standings(int), public.season_board(int) to anon, authenticated;

select public.refresh_season_elo();
notify pgrst, 'reload schema';
