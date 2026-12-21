-- 213_rph_profiles.sql — player profiles: every COMPETITIVE Ravensburger Play
-- (RPH) Lorcana event a player took part in, one page per RPH user id.
--
-- Source: the local RPH database (Duels/meta/rph_db), loaded by
-- scripts/load_rph_profiles.py. Only competitive events are ever uploaded
-- (Challenges/DLC, CCQ, championships, Worlds, or any event with >= 64
-- players) so a profile can never reveal a home store. The rule lives in
-- live/profile_tier.json; rph_event_tier() below is its SQL copy and
-- scripts/test_live_profiles.mjs fails if the two drift. RPH account names
-- are never loaded; `handle` is the public event display name.
--
-- Idempotent; safe to re-run. Tables are written only by the service role.
--
-- PRIVACY: the three tables hold every uid <-> handle <-> result row, so anon and authenticated get
-- NO table grants (PostgREST would otherwise serve the whole set, with or without the LIVE_PROFILES
-- flag). Reads go only through the SECURITY DEFINER functions below, each of which answers one
-- question about one player (or a capped handle search). The functions pin search_path and are the
-- only EXECUTE grants.

create table if not exists public.rph_events (
  id          bigint primary key,            -- RPH event id
  name        text not null,
  start_date  date not null,
  store_name  text,
  city        text,
  state       text,
  country     text,
  players     int  not null default 0,
  tier        text not null check (tier in ('worlds','championship','dlc','ccq','setchamp','major'))
);

create table if not exists public.rph_results (
  event_id bigint not null references public.rph_events(id) on delete cascade,
  uid      bigint not null,                  -- RPH user id (= "uid" in the live layer)
  handle   text,
  w        int not null default 0,
  l        int not null default 0,
  d        int not null default 0,
  place    int,                              -- null = no final place (dropped etc.)
  pair     text check (pair is null or pair ~ '^[a-z]+-[a-z]+$'),  -- ink pair brought (circuit events; live/tools/crawl_circuit.mjs)
  primary key (event_id, uid)
);
alter table public.rph_results add column if not exists pair text;
-- eLorcana's Elo (elorcana.com, third-party) going in and coming out, linked by handle + record
-- (scripts/link_elorcana_elo.py). Shown with credit on profiles: Zaven's OK 12/21.
alter table public.rph_results add column if not exists elo_before numeric(6,1);
alter table public.rph_results add column if not exists elo_after  numeric(6,1);

-- Every finished match at a circuit event (live/tools/crawl_circuit.mjs), for head-to-head and
-- most-played opponents. res: 'a' / 'b' = that side won, 'd' draw, 'i' intentional draw,
-- 'x' double loss. Byes and unpaired rows are not stored. Published on Zaven's OK (12/21).
create table if not exists public.rph_matches (
  event_id bigint not null references public.rph_events(id) on delete cascade,
  round    int    not null,                  -- 1-based across the event's phases (Swiss, then top cut)
  a        bigint not null,
  b        bigint not null,
  res      text   not null check (res in ('a','b','d','i','x')),
  primary key (event_id, round, a, b),
  check (a <> b)
);
create index if not exists rph_matches_a on public.rph_matches (a);
create index if not exists rph_matches_b on public.rph_matches (b);

create index if not exists rph_results_uid on public.rph_results (uid);
create index if not exists rph_results_handle_lower on public.rph_results (lower(handle) text_pattern_ops);
create index if not exists rph_events_start on public.rph_events (start_date);

alter table public.rph_events  enable row level security;
alter table public.rph_results enable row level security;
alter table public.rph_matches enable row level security;

-- No anon / authenticated policy and no grant: RLS denies them by default and the revoke below is
-- the second lock. service_role has an explicit policy so its writes work under RLS too.
drop policy if exists rph_events_read  on public.rph_events;
drop policy if exists rph_results_read on public.rph_results;
drop policy if exists rph_matches_read on public.rph_matches;
drop policy if exists rph_events_service  on public.rph_events;
drop policy if exists rph_results_service on public.rph_results;
drop policy if exists rph_matches_service on public.rph_matches;
create policy rph_events_service  on public.rph_events  for all to service_role using (true) with check (true);
create policy rph_results_service on public.rph_results for all to service_role using (true) with check (true);
create policy rph_matches_service on public.rph_matches for all to service_role using (true) with check (true);

revoke all on public.rph_events, public.rph_results, public.rph_matches from public, anon, authenticated;
grant all  on public.rph_events, public.rph_results, public.rph_matches to service_role;

-- The privacy filter. Mirror of live/profile_tier.json: null = not competitive.
create or replace function public.rph_event_tier(p_name text, p_players int, p_id bigint default null)
returns text
language sql
immutable
set search_path = public
as $$
  select coalesce(
    -- eLorcana-tracked events the name patterns miss (profile_tier.json "ids")
    case p_id when 169420 then 'ccq' when 198044 then 'ccq' when 225430 then 'ccq' when 239359 then 'ccq' when 319723 then 'ccq' end,
    -- name tiers: not excluded, and big enough that it is not a store's own event
    case
      when p_name ~* 'weekly|practice|watch party|locals|road to|prepara|trial|side event|celebration|decklist|mini dlc|youth' then null
      when p_name ~* 'world championship|(^|[^a-z0-9])worlds([^a-z0-9]|$)' then case when coalesce(p_players, 0) >= 32 then 'worlds' end
      when p_name ~* 'regional|continental|national championship|(north american|european|asia|brazil|latin american) championship' then case when coalesce(p_players, 0) >= 32 then 'championship' end
      when p_name ~* '(^|[^a-z0-9])ccq([^a-z0-9]|$)|championship qualifier|challenge qualifier' then case when coalesce(p_players, 0) >= 32 then 'ccq' end
      when p_name ~* 'disney lorcana (tcg )?challenge|(^|[^a-z0-9])dlc[^a-z0-9]+[a-z :]*(main event|20[0-9][0-9])' then case when coalesce(p_players, 0) >= 32 then 'dlc' end
      when p_name ~* 'set championship' then case when coalesce(p_players, 0) >= 8 then 'setchamp' end
    end,
    case when coalesce(p_players, 0) >= 64 then 'major' end);
$$;

-- One player's profile; null when the uid has no competitive results.
create or replace function public.player_profile(p_uid bigint)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with r as (
    select e.id, e.start_date, e.name, e.store_name, e.city, e.state, e.country,
           e.players, e.tier, x.w, x.l, x.d, x.place, x.handle, x.pair, x.elo_before, x.elo_after
      from public.rph_results x
      join public.rph_events e on e.id = x.event_id
     where x.uid = p_uid
  ),
  tot as (
    select count(*)::int n,
           coalesce(sum(w), 0)::int w, coalesce(sum(l), 0)::int l, coalesce(sum(d), 0)::int d,
           (count(*) filter (where place between 1 and 8))::int top8,
           (count(*) filter (where place between 1 and 32))::int top32,
           min(start_date) first_seen, max(start_date) last_seen
      from r
  ),
  best as (
    -- best finish = smallest place / players; ties: bigger field, then newest
    select id, name, start_date, place, players from r
     where place > 0
     order by place::numeric / greatest(players, 1), players desc, start_date desc, id desc
     limit 1
  ),
  hs as (
    select handle, max(start_date) last_seen, max(id) mx from r
     where handle is not null group by handle
  ),
  ct as (
    select country, count(*) c from r where coalesce(country, '') <> '' group by country
  ),
  -- most-played opponents: met at least twice, top 8 (most meetings, then latest meeting, then uid)
  mm as (
    select case when m.a = p_uid then m.b else m.a end opp, e.start_date,
           case when m.res in ('d', 'i') then 'd'
                when m.res = 'x' then 'l'
                when (m.res = 'a') = (m.a = p_uid) then 'w' else 'l' end o
      from public.rph_matches m
      join public.rph_events e on e.id = m.event_id
     where m.a = p_uid or m.b = p_uid
  ),
  riv as (
    select opp, count(*)::int n, (count(*) filter (where o = 'w'))::int w,
           (count(*) filter (where o = 'l'))::int l, (count(*) filter (where o = 'd'))::int d,
           max(start_date) last_met
      from mm group by opp having count(*) >= 2
     order by count(*) desc, max(start_date) desc, opp
     limit 8
  )
  select case when (select n from tot) = 0 then null else jsonb_build_object(
    'player', jsonb_build_object(
      'uid', p_uid,
      'handle', (select handle from hs order by last_seen desc, mx desc limit 1),
      'handles', coalesce((select jsonb_agg(jsonb_build_object('handle', handle, 'last_seen', last_seen)
                                            order by last_seen desc, mx desc) from hs), '[]'::jsonb)),
    'summary', jsonb_build_object(
      'events', (select n from tot),
      'w', (select w from tot), 'l', (select l from tot), 'd', (select d from tot),
      'win_pct', (select case when w + l + d > 0 then round(100.0 * w / (w + l + d), 1) end from tot),
      'top8', (select top8 from tot), 'top32', (select top32 from tot),
      'best', (select jsonb_build_object('event_id', id, 'name', name, 'date', start_date,
                                         'place', place, 'players', players) from best),
      'first_seen', (select first_seen from tot), 'last_seen', (select last_seen from tot),
      'countries', coalesce((select jsonb_agg(country order by c desc, country) from ct), '[]'::jsonb)),
    'events', (select jsonb_agg(jsonb_build_object(
                 'id', id, 'date', start_date, 'name', name, 'store', store_name, 'city', city,
                 'state', state, 'country', country, 'players', players, 'tier', tier,
                 'w', w, 'l', l, 'd', d, 'place', place, 'pair', pair,
                 'elo_before', elo_before, 'elo_after', elo_after)
               order by start_date desc, id desc) from r),
    'rivals', coalesce((select jsonb_agg(jsonb_build_object(
                 'uid', riv.opp,
                 'handle', (select x.handle from public.rph_results x join public.rph_events e on e.id = x.event_id
                             where x.uid = riv.opp and x.handle is not null order by e.start_date desc, e.id desc limit 1),
                 'n', riv.n, 'w', riv.w, 'l', riv.l, 'd', riv.d, 'last_met', riv.last_met)
               order by riv.n desc, riv.last_met desc, riv.opp) from riv), '[]'::jsonb)
  ) end;
$$;

-- Handle prefix search (>= 2 chars, <= 50 rows). Matches any handle the player
-- has used; returns their most recent one.
create or replace function public.player_search(p_q text, p_limit int default 20)
returns table (uid bigint, handle text, events int, last_seen date)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with q as (
    select lower(btrim(coalesce(p_q, ''))) s
  ),
  pat as (
    select replace(replace(replace(s, '\', '\\'), '%', '\%'), '_', '\_') || '%' p,
           char_length(s) n
      from q
  ),
  m as (
    select distinct x.uid
      from public.rph_results x, pat
     where pat.n >= 2 and lower(x.handle) like pat.p
  )
  select x.uid,
         (array_agg(x.handle order by e.start_date desc, e.id desc) filter (where x.handle is not null))[1] handle,
         count(*)::int events,
         max(e.start_date) last_seen
    from public.rph_results x
    join m on m.uid = x.uid
    join public.rph_events e on e.id = x.event_id
   group by x.uid
   order by count(*) desc, max(e.start_date) desc, x.uid
   limit least(greatest(coalesce(p_limit, 20), 1), 50);
$$;

-- Every meeting of two players, newest first, from p_a's side: res 'w' / 'l' / 'd' (draws and
-- intentional draws) / 'x' (double loss), each player's ink pair at that event when known.
create or replace function public.player_h2h(p_a bigint, p_b bigint)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'event_id', e.id, 'date', e.start_date, 'name', e.name, 'tier', e.tier, 'round', m.round,
           'res', case when m.res in ('d', 'i') then 'd' when m.res = 'x' then 'x'
                       when (m.res = 'a') = (m.a = p_a) then 'w' else 'l' end,
           'a_pair', ra.pair, 'b_pair', rb.pair)
         order by e.start_date desc, e.id desc, m.round desc), '[]'::jsonb)
    from public.rph_matches m
    join public.rph_events e on e.id = m.event_id
    left join public.rph_results ra on ra.event_id = m.event_id and ra.uid = p_a
    left join public.rph_results rb on rb.event_id = m.event_id and rb.uid = p_b
   where p_a <> p_b and ((m.a = p_a and m.b = p_b) or (m.a = p_b and m.b = p_a));
$$;

revoke execute on function public.player_profile(bigint), public.player_search(text, int),
                           public.player_h2h(bigint, bigint) from public;
grant execute on function public.rph_event_tier(text, int, bigint) to anon, authenticated;
grant execute on function public.player_h2h(bigint, bigint) to anon, authenticated;
grant execute on function public.player_profile(bigint)    to anon, authenticated;
grant execute on function public.player_search(text, int)  to anon, authenticated;

notify pgrst, 'reload schema';
