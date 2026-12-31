-- 234_player_home_store.sql: the store a player plays at most, for their Compete page.
--
-- Zaven's call, 2026-12-30. It reverses 213's rule that a profile never reveals a home store. Only the
-- store and a count are kept: never which weeklies someone played, or when.
-- Rule and rows: collect_homes() in scripts/load_rph_profiles.py (Mon + Fri): most events in the last
-- 12 months, three or more, circuit and online events left out. Only players who already have a page.
--
-- PRIVACY: no anon / authenticated grant on the table, like 213's: a readable one is a bulk list of
-- who plays where. player_home() answers for one player at a time. Idempotent; needs 213 and 227.

create table if not exists public.rph_home_stores (
  uid         bigint primary key,
  store_id    integer not null,
  events      integer not null,
  updated_at  timestamptz not null default now()
);
alter table public.rph_home_stores enable row level security;
drop policy if exists rph_home_stores_service on public.rph_home_stores;
create policy rph_home_stores_service on public.rph_home_stores for all to service_role using (true) with check (true);
revoke all on public.rph_home_stores from public, anon, authenticated;
grant all on public.rph_home_stores to service_role;

-- Null without a home store, or when the store has no page to link to.
create or replace function public.player_home(p_uid bigint)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object('id', s.store_id, 'name', s.store_name, 'city', s.city, 'state', s.state)
    from public.rph_home_stores h
    join public.rph_store_stats s on s.store_id = h.store_id
   where h.uid = p_uid;
$$;
revoke all on function public.player_home(bigint) from public;
grant execute on function public.player_home(bigint) to anon, authenticated;

notify pgrst, 'reload schema';
