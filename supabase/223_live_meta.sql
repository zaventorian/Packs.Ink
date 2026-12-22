-- 223_live_meta.sql: the meta feed behind /live (Home, Meta and the deck pages).
--
-- One row, one JSON: totals per ink pair at circuit events and in duels.ink's ranked queues,
-- built offline by live/tools/build_meta.mjs and written by scripts/load_live_meta.py with the
-- service key. No player, handle or deck id is in it. The Worker reads it with the public key
-- (/live-api/meta, edge-cached); nobody but the service key can write it.
-- This project's default privileges do not grant new tables to service_role (see 218).
-- Idempotent; safe to re-run.

create table if not exists public.live_meta (
  id         smallint primary key default 1 check (id = 1),
  data       jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.live_meta enable row level security;
drop policy if exists live_meta_read on public.live_meta;
create policy live_meta_read on public.live_meta for select to anon, authenticated using (true);

revoke all on public.live_meta from anon, authenticated;
grant select on public.live_meta to anon, authenticated;
grant select, insert, update on public.live_meta to service_role;

notify pgrst, 'reload schema';
