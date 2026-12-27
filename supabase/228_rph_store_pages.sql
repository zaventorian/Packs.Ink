-- 228_rph_store_pages.sql: what a store's own page shows, beside its totals (227).
--
-- rph_store_pages: one row per store, its past events as one compact list, so a page is one read.
--   events: [[id, local date, name, kind, format, players, note, set], ...]
--   newest first
--     kind 'sc' | 'pre' | ''    note '' counted | 'reg' counted on sign-ups | 'empty' counted, nobody
--     in it | 'canceled' not counted | 'open' counted, but the final has no result: the winner is RPH's own 1st
--   An UNLISTED event the site doesn't already publish has null for id and name: the store hid it, so
--   the page says only that it ran, when, and how many played. It still counts.
-- rph_store_champs: who won each Set Championship, any size (Zaven, 2026-12-26). Handles are the
--   public event display names, never account names.
--
-- PRIVACY: champs has no anon / authenticated grant, like 213's tables: a readable table is a bulk
-- list of who plays where. store_champions() answers for one store at a time.
-- Written by scripts/elo/build_store_stats.py (service role). Idempotent.

create table if not exists public.rph_store_pages (
  store_id    integer primary key references public.rph_store_stats(store_id) on delete cascade,
  address     text,
  events      jsonb not null default '[]'::jsonb,
  updated_at  timestamptz not null default now()
);
alter table public.rph_store_pages enable row level security;
drop policy if exists "rph_store_pages public read" on public.rph_store_pages;
create policy "rph_store_pages public read" on public.rph_store_pages for select using (true);
revoke all on public.rph_store_pages from anon, authenticated;
grant select on public.rph_store_pages to anon, authenticated;
grant all on public.rph_store_pages to service_role;

create table if not exists public.rph_store_champs (
  event_id    bigint primary key,
  store_id    integer not null references public.rph_store_stats(store_id) on delete cascade,
  uid         bigint not null,
  handle      text,
  w           integer not null default 0,
  l           integer not null default 0,
  d           integer not null default 0,
  updated_at  timestamptz not null default now()
);
create index if not exists rph_store_champs_store on public.rph_store_champs (store_id);
alter table public.rph_store_champs enable row level security;
drop policy if exists rph_store_champs_service on public.rph_store_champs;
create policy rph_store_champs_service on public.rph_store_champs for all to service_role using (true) with check (true);
revoke all on public.rph_store_champs from public, anon, authenticated;
grant all on public.rph_store_champs to service_role;

-- profile = the player has a page on Compete (their results are already published by 213's rules).
create or replace function public.store_champions(p_store_id integer)
returns table (event_id bigint, uid bigint, handle text, w integer, l integer, d integer, profile boolean)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select c.event_id, c.uid, c.handle, c.w, c.l, c.d,
         exists (select 1 from public.rph_results r where r.uid = c.uid)
    from public.rph_store_champs c
   where c.store_id = p_store_id;
$$;
revoke all on function public.store_champions(integer) from public;
grant execute on function public.store_champions(integer) to anon, authenticated, service_role;
