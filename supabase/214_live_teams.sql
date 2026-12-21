-- 214_live_teams.sql — saved teams for the Discord /live tracker.
--
-- A team is a named list of Ravensburger Play Hub players a Discord SERVER saves once.
-- `/live team watch` points a team at an event in a channel: every member registered in
-- that event is followed there (live_follows rows, team_id set), and the cron poller
-- keeps looking, so a member who registers later is picked up too.
--   live_teams          one per (server, lower(name)); max 10 a server, enforced by the bot
--   live_team_members   the players: uid + the handle last seen for them (a label; the
--                       handle an event shows is read from that event's roster)
--   live_team_watches   "this team in this event in this channel"; options.recap=false
--                       turns the end-of-round recap off
--   live_follows.team_id  which watch's team added a follow, so an unwatch removes only
--                       what the team added (a person followed by hand stays)
--
-- Ids are text where a Discord snowflake is involved (they exceed 2^53), like 212.
-- RLS on with NO policies: anon and authenticated read and write nothing; the bot's
-- Worker uses the service key. Idempotent; safe to re-run. Needs 212 first.

create table if not exists public.live_teams (
  id          bigint generated always as identity primary key,
  guild_id    text   not null,
  name        text   not null check (char_length(name) between 1 and 24),
  name_key    text   not null,   -- lower(name): the upsert target (an index on an expression can't be one)
  created_by  text   not null,
  created_at  timestamptz not null default now()
);
create unique index if not exists live_teams_guild_name_idx on public.live_teams (guild_id, name_key);

create table if not exists public.live_team_members (
  team_id       bigint not null references public.live_teams (id) on delete cascade,
  player_uid    bigint not null,
  player_handle text   not null,
  primary key (team_id, player_uid)
);

create table if not exists public.live_team_watches (
  id           bigint generated always as identity primary key,
  team_id      bigint not null references public.live_teams (id) on delete cascade,
  guild_id     text   not null,
  channel_id   text   not null,
  rph_event_id bigint not null,
  options      jsonb  not null default '{}'::jsonb,
  created_by   text   not null,
  created_at   timestamptz not null default now(),
  unique (channel_id, rph_event_id, team_id)
);
create index if not exists live_team_watches_event_idx on public.live_team_watches (rph_event_id);
create index if not exists live_team_watches_team_idx on public.live_team_watches (team_id);  -- covers the FK (team delete cascades)

alter table public.live_follows add column if not exists team_id bigint;

alter table public.live_teams        enable row level security;
alter table public.live_team_members enable row level security;
alter table public.live_team_watches enable row level security;

revoke all on public.live_teams        from anon, authenticated;
revoke all on public.live_team_members from anon, authenticated;
revoke all on public.live_team_watches from anon, authenticated;
grant select, insert, update, delete on public.live_teams        to service_role;
grant select, insert, update, delete on public.live_team_members to service_role;
grant select, insert, update, delete on public.live_team_watches to service_role;

notify pgrst, 'reload schema';
