-- 212_live_tracking.sql — Discord side of the /live event tracker.
--
-- Three tables the Discord bot Worker (packs-ink-discord) reads and writes with
-- the SERVICE key; nothing on the site touches them:
--   live_follows  "tell this channel about this player in this event" (/live follow)
--   live_feeds    "post round summaries + the final for this event here" (/live feed)
--   live_posts    one row per message the cron poller has posted (or claimed), keyed
--                 so a retry, an overlapping cron run or a re-run never posts twice.
--                 The poller INSERTs the key first (on conflict do nothing) and posts
--                 only when its insert won; a failed post deletes the key again.
--
-- Ids are text, like 173: Discord snowflakes exceed 2^53. player_handle is the
-- handle the player shows at the event (RPH best_identifier), never an account name.
-- RLS on with NO policies: anon and authenticated can read and write nothing.
-- Idempotent; safe to re-run.

create table if not exists public.live_follows (
  id              bigint generated always as identity primary key,
  discord_user_id text   not null,
  guild_id        text,
  channel_id      text   not null,
  rph_event_id    bigint not null,
  player_uid      bigint not null,
  player_handle   text   not null,
  created_at      timestamptz not null default now(),
  unique (channel_id, rph_event_id, player_uid)
);
create index if not exists live_follows_event_idx on public.live_follows (rph_event_id);

create table if not exists public.live_feeds (
  id           bigint generated always as identity primary key,
  guild_id     text   not null,
  channel_id   text   not null,
  rph_event_id bigint not null,
  -- {round_summary, top_tables, cut_line, final}: booleans, a missing key means true
  options      jsonb  not null default '{}'::jsonb,
  created_by   text,
  created_at   timestamptz not null default now(),
  unique (channel_id, rph_event_id)
);
create index if not exists live_feeds_event_idx on public.live_feeds (rph_event_id);

create table if not exists public.live_posts (
  key        text primary key,
  channel_id text,
  message_id text,
  posted_at  timestamptz not null default now()
);

alter table public.live_follows enable row level security;
alter table public.live_feeds   enable row level security;
alter table public.live_posts   enable row level security;

revoke all on public.live_follows from anon, authenticated;
revoke all on public.live_feeds   from anon, authenticated;
revoke all on public.live_posts   from anon, authenticated;
grant select, insert, update, delete on public.live_follows to service_role;
grant select, insert, update, delete on public.live_feeds   to service_role;
grant select, insert, update, delete on public.live_posts   to service_role;

notify pgrst, 'reload schema';
