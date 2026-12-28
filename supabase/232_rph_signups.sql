-- 232_rph_signups.sql: which upcoming events each Play Hub player is signed up for.
--
-- The Play Hub lists sign-ups per event and has no lookup by player, so
-- scripts/elo/sync_signups.py reads every upcoming event's list once a day and keeps it here.
--
-- PRIVATE on purpose: "where will this person be on Saturday" is not something the site should
-- answer about anybody but you. No policies, no anon or authenticated grants. The one way in is
-- my_signups(), which takes no player id: it reads the player the signed-in account linked
-- (live_me in the account's own metadata, set by setMe in live/app.mjs).
--
-- Idempotent. Needs 113 (lorcana_events).

create table if not exists public.rph_signups (
  uid      bigint not null,
  event_id bigint not null,
  seen_at  timestamptz not null default now(),
  primary key (uid, event_id)
);
alter table public.rph_signups enable row level security;
revoke all on public.rph_signups from public, anon, authenticated;
grant select, insert, update, delete on public.rph_signups to service_role;

create or replace function public.my_signups()
returns setof public.lorcana_events
language sql
stable
security definer
set search_path = ''
as $$
  select e.*
    from auth.users u
    join public.rph_signups s
      on s.uid = case when u.raw_user_meta_data #>> '{live_me,uid}' ~ '^[0-9]{1,15}$'
                      then (u.raw_user_meta_data #>> '{live_me,uid}')::bigint end
    join public.lorcana_events e on e.event_id = s.event_id
   where u.id = (select auth.uid())
     and e.start_datetime > now() - interval '1 day'
   order by e.start_datetime, e.event_id;
$$;
revoke all on function public.my_signups() from public, anon;
grant execute on function public.my_signups() to authenticated;
