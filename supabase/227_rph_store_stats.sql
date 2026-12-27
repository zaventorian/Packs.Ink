-- 227_rph_store_stats.sql - Store Status for every Ravensburger Play store.
--
-- One row per store, TOTALS ONLY: no person, no roster, no event list. The
-- numbers are rolled up on Zaven's machine from the local RPH archive
-- (scripts/elo/build_store_stats.py), which also holds UNLISTED events. Those
-- never appear in any RPH list or store feed, so the tab could not see them when
-- it was built from lorcana_events_history. They are counted here and stay
-- unlisted: do not copy them into lorcana_events_history, which anon can read.
--
-- pro = Sept 1 - Oct 31 2026 in the store's own time zone (the pro-rated offer)
-- l4  = the four newest FINISHED sets; c4 = the four newest including the current
-- *_reg = tickets counted from registrations because the store entered no results
-- seasons = [[set, events, fans, tickets, ran a prerelease (0/1)], ...] newest first
create table if not exists public.rph_store_stats (
  store_id    integer primary key,
  store_name  text not null,
  city        text,
  state       text,
  country     text,
  latitude    double precision,
  longitude   double precision,
  pro_events  integer not null default 0,
  pro_fans    integer not null default 0,
  pro_tickets integer not null default 0,
  pro_reg     integer not null default 0,
  pro_pre     boolean not null default false,
  l4_events   integer not null default 0,
  l4_fans     integer not null default 0,
  l4_tickets  integer not null default 0,
  l4_reg      integer not null default 0,
  l4_pre      integer not null default 0,
  c4_events   integer not null default 0,
  c4_fans     integer not null default 0,
  c4_tickets  integer not null default 0,
  c4_reg      integer not null default 0,
  c4_pre      integer not null default 0,
  seasons     jsonb not null default '[]'::jsonb,
  updated_at  timestamptz not null default now()
);

alter table public.rph_store_stats enable row level security;

drop policy if exists "public read rph_store_stats" on public.rph_store_stats;
create policy "public read rph_store_stats"
  on public.rph_store_stats for select using (true);

revoke all on public.rph_store_stats from anon, authenticated;
grant select on public.rph_store_stats to anon, authenticated;
grant select, insert, update, delete on public.rph_store_stats to service_role;

notify pgrst, 'reload schema';
