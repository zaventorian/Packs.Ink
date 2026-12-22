-- 219_rph_standings_and_find.sql — /live: the season board ranked by finish against field size,
-- and one search box over players and events. Additive: 213/215/216 stay as they are, so the
-- page version before this one keeps working.
--
-- Why a new board: circuit_season (216) cuts to the top 200 by Top 8 COUNT, so a Top 8 of 128
-- beat 9th of 2,000, and its date windows cannot hold a DLC season (Season 3's qualifiers began
-- before Season 2's championships were played). Rules mirror live/circuit.mjs; the pair is
-- compared on every event by live/tools/check_219_pglite.mjs.
--
-- Everything stays SECURITY DEFINER with a pinned search_path over tables anon cannot read
-- (213). Idempotent; requires 213.

create extension if not exists pg_trgm with schema extensions;
create index if not exists rph_results_handle_trgm on public.rph_results using gin (lower(handle) extensions.gin_trgm_ops);

-- Circuit = the events eLorcana rates. The four Last Chance Qualifiers are not (LCQ_IDS).
create or replace function public.rph_is_circuit(p_id bigint, p_tier text)
returns boolean language sql immutable set search_path = public
as $$ select p_tier in ('worlds', 'championship', 'dlc', 'ccq') and p_id not in (886050, 886069, 924485, 924486) $$;

-- The DLC season an event counts for (seasonOf). 943122 = Brazil's championship, named like a DLC.
create or replace function public.rph_season(p_id bigint, p_tier text, p_date date)
returns int language sql immutable set search_path = public
as $$
  select case
    when p_date < date '2025-09-01' then 1
    when p_id = 943122 or p_tier in ('worlds', 'championship') then case when p_date < date '2027-01-01' then 2 else 3 end
    when p_tier = 'ccq' then case when p_date >= date '2026-08-15' then 3 else 2 end
    else case when p_date >= date '2026-09-06' then 3 else 2 end end
$$;

-- Finish score (finishScore): log2(field / place), doubled where the whole field had to qualify.
create or replace function public.rph_finish_score(p_id bigint, p_tier text, p_name text, p_players int, p_place int)
returns double precision language sql immutable set search_path = public
as $$
  select case when p_place > 0 and p_players > 0 then
    ln(greatest(p_players, p_place)::double precision / p_place) / ln(2::double precision)
    * case when p_id = 943122 or (p_tier in ('worlds', 'championship') and p_name !~* 'qualifier') then 2 else 1 end end
$$;

-- One season: the top 300 players by their best five finishes, and every circuit event with its
-- winner (and its Top 8 for the bigger ones). Entries that never played a match don't count.
create or replace function public.circuit_standings(p_season int)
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
           public.rph_finish_score(e.id, e.tier, e.name, e.players, x.place) score
      from ev e join public.rph_results x on x.event_id = e.id
     where x.w + x.l + x.d > 0
  ),
  k as (select uid, score, row_number() over (partition by uid order by score desc nulls last) rn from r),
  sc as (select uid, round(coalesce(sum(score) filter (where rn <= 5), 0)::numeric, 1) score from k group by uid),
  agg as (
    select r.uid, sc.score, count(*)::int events, sum(r.w)::int w, sum(r.l)::int l, sum(r.d)::int d,
           (count(*) filter (where place between 1 and 8))::int top8,
           (count(*) filter (where place = 1))::int wins
      from r join sc on sc.uid = r.uid group by r.uid, sc.score
  ),
  top as (select * from agg order by score desc, wins desc, top8 desc, uid limit 300),
  rt as (select r.* from r join top t on t.uid = r.uid),
  hl as (select distinct on (uid) uid, handle from rt where handle is not null order by uid, start_date desc, event_id desc),
  el as (select distinct on (uid) uid, elo_after from rt where elo_after is not null order by uid, start_date desc, event_id desc),
  bs as (select distinct on (uid) uid, jsonb_build_object('place', place, 'players', players, 'event_id', event_id) best
           from rt where place > 0 order by uid, score desc, players desc, start_date desc, event_id desc)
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

-- One search: players whose handle (any they have used) contains the text, and events whose name,
-- town, store or country contains every word of it. Two characters match the start of a handle
-- only; three or more match anywhere, on the trigram index.
create or replace function public.rph_find(p_q text)
returns jsonb
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  with q as (select lower(btrim(left(coalesce(p_q, ''), 40))) s),
  p as (select s, char_length(s) n, replace(replace(replace(s, '\', '\\'), '%', '\%'), '_', '\_') e from q),
  hit as (
    select x.uid, min(x.handle) handle, max(case when lower(x.handle) = p.s then 1 else 0 end) fit
      from public.rph_results x, p
     where p.n >= 2 and lower(x.handle) like (case when p.n = 2 then '' else '%' end) || p.e || '%'
     group by x.uid
  ),
  pl as (
    select h.uid, h.fit, h.handle hit, count(*)::int events,
           (count(*) filter (where public.rph_is_circuit(e.id, e.tier) and coalesce(x.w, 0) + coalesce(x.l, 0) + coalesce(x.d, 0) > 0))::int circuit, max(e.start_date) last_seen,
           (array_agg(x.handle order by e.start_date desc, e.id desc) filter (where x.handle is not null))[1] handle
      from hit h join public.rph_results x on x.uid = h.uid join public.rph_events e on e.id = x.event_id
     group by h.uid, h.fit, h.handle
     order by h.fit desc, circuit desc, events desc, last_seen desc, h.uid
     limit 12
  ),
  w as (select t, replace(replace(replace(t, '\', '\\'), '%', '\%'), '_', '\_') e from p, regexp_split_to_table(p.s, '\s+') t where p.n >= 3 and t <> ''),
  ev as (
    select e.id, e.start_date, e.name, e.tier, e.players, e.store_name, e.city, e.state, e.country
      from public.rph_events e
     where exists (select 1 from w)
       and not exists (select 1 from w where lower(concat_ws(' ', e.name, e.city, e.store_name, e.state, e.country, e.start_date::text)) not like '%' || w.e || '%')
     order by public.rph_is_circuit(e.id, e.tier) desc, e.start_date desc, e.players desc, e.id desc
     limit 12
  )
  select jsonb_build_object(
    'players', coalesce((select jsonb_agg(jsonb_build_object('uid', uid, 'handle', handle, 'events', events, 'circuit', circuit, 'last_seen', last_seen,
                 'aka', case when lower(coalesce(handle, '')) not like '%' || p.e || '%' then hit end)
               order by fit desc, circuit desc, events desc, last_seen desc, uid) from pl, p), '[]'::jsonb),
    'events', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'date', start_date, 'name', name, 'tier', tier, 'players', players,
                 'store', store_name, 'city', city, 'state', state, 'country', country)
               order by public.rph_is_circuit(id, tier) desc, start_date desc, players desc, id desc) from ev), '[]'::jsonb));
$$;

revoke all on function public.circuit_standings(int), public.rph_find(text) from public;
grant execute on function public.circuit_standings(int), public.rph_find(text) to anon, authenticated;

notify pgrst, 'reload schema';
