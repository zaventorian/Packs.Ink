-- 209_lorcana_events_until_end.sql — the event finder lists an event until it
-- ENDS, instead of from UTC midnight.
--
-- get_nearby_lorcana_events is what Home's "Events near me" and the Discord
-- bot's /events read. Its floor was UTC midnight, so west of UTC yesterday
-- evening's events stayed listed as upcoming until 6 PM the next day (found
-- 2026-12-11: at 9:23 AM in Chicago the first rows were Thursday's 6 PM events).
--
-- Only that one predicate changes. `create or replace` with the RETURNS TABLE
-- unchanged, the 164 / 208 pattern, so migration 134's grants survive; they are
-- re-asserted below anyway.
-- Idempotent; safe to re-run.

create or replace function public.get_nearby_lorcana_events(
  p_lat double precision,
  p_lng double precision,
  p_radius_mi double precision default 50,
  p_kind text default null,               -- null / 'all' = every kind
  p_max_series integer default 400,
  p_max_occurrences integer default 24
)
returns table (
  series_key       text,
  kind             text,
  name             text,
  set_name         text,
  store_id         bigint,
  store_name       text,
  store_website    text,
  city             text,
  state            text,
  country          text,
  full_address     text,
  latitude         double precision,
  longitude        double precision,
  timezone         text,
  gameplay_format  text,
  distance_mi      double precision,
  dow              smallint,
  local_time       text,
  occurrence_count integer,
  next_start       timestamptz,
  occurrences      jsonb
)
language sql
stable
security invoker
set search_path = public, pg_catalog
as $$
  with p as (
    select
      greatest(1, least(500, coalesce(p_radius_mi, 50)))                             as r,
      greatest(1, least(500, coalesce(p_radius_mi, 50))) / 69.0                      as d_la,
      greatest(1, least(500, coalesce(p_radius_mi, 50)))
        / (69.0 * greatest(0.15, cos(radians(p_lat))))                               as d_lo,
      nullif(lower(coalesce(p_kind, '')), '')                                        as want_kind
  ),
  near as (
    select
      e.*,
      3958.8 * 2 * asin(least(1, sqrt(
        power(sin(radians(e.latitude - p_lat) / 2), 2)
        + cos(radians(p_lat)) * cos(radians(e.latitude))
          * power(sin(radians(e.longitude - p_lng) / 2), 2)
      ))) as dist_mi,
      public.safe_local_ts(e.start_datetime, e.timezone) as local_ts
    from public.lorcana_events e
    where e.latitude  between p_lat - (select d_la from p) and p_lat + (select d_la from p)
      and e.longitude between p_lng - (select d_lo from p) and p_lng + (select d_lo from p)
      -- Until it ends, in real time. This was `start_datetime >=
      -- date_trunc('day', now())`, and that day is UTC's: in Chicago it turns
      -- over at 6 PM, so last night's 6 PM league still led the list the next
      -- morning. All but 51 of 43k rows carry an end (median 4 h after the
      -- start); the coalesce gives those 51 the median.
      and coalesce(e.end_datetime, e.start_datetime + interval '4 hours') > now()
      and ((select want_kind from p) is null
           or (select want_kind from p) = 'all'
           or e.kind = (select want_kind from p))
  ),
  inr as (
    select
      n.*,
      extract(dow from n.local_ts)::smallint as ev_dow,
      to_char(n.local_ts, 'HH24:MI')         as ev_time,
      -- A "series" is one store running one recurring slot: same venue, same
      -- kind, same format, same local weekday + start time. Deliberately NOT
      -- keyed on the title — stores stamp the date into it ("7/30/26 Lake Forest
      -- Lorcana Core Constructed Thursday"), which would split every weekly into
      -- one-offs. A genuine one-off just becomes a series of length 1.
      coalesce(n.store_id::text,
               'addr:' || coalesce(n.full_address, '') || '|' || coalesce(n.city, ''))
        || '|' || n.kind
        || '|' || coalesce(n.gameplay_format, '-')
        || '|' || extract(dow from n.local_ts)::smallint
        || '|' || to_char(n.local_ts, 'HH24:MI')
        -- An LQ is its own series even at a store running a plain SC in the
        -- same slot. Appended only when true, so every existing key (and every
        -- pinned series in packsink:scPinned) is unchanged.
        || case when n.is_lq then '|lq' else '' end as skey
    from near n
    where n.dist_mi <= (select r from p)
  ),
  grp as (
    select
      i.skey                                                          as series_key,
      (array_agg(i.kind            order by i.start_datetime))[1]     as kind,
      (array_agg(i.name            order by i.start_datetime))[1]     as name,
      (array_agg(i.set_name        order by i.start_datetime))[1]     as set_name,
      (array_agg(i.store_id        order by i.start_datetime))[1]     as store_id,
      (array_agg(i.store_name      order by i.start_datetime))[1]     as store_name,
      (array_agg(i.store_website   order by i.start_datetime))[1]     as store_website,
      (array_agg(i.city            order by i.start_datetime))[1]     as city,
      (array_agg(i.state           order by i.start_datetime))[1]     as state,
      (array_agg(i.country         order by i.start_datetime))[1]     as country,
      (array_agg(i.full_address    order by i.start_datetime))[1]     as full_address,
      (array_agg(i.latitude        order by i.start_datetime))[1]     as latitude,
      (array_agg(i.longitude       order by i.start_datetime))[1]     as longitude,
      (array_agg(i.timezone        order by i.start_datetime))[1]     as timezone,
      (array_agg(i.gameplay_format order by i.start_datetime))[1]     as gameplay_format,
      min(i.dist_mi)                                                  as distance_mi,
      (array_agg(i.ev_dow          order by i.start_datetime))[1]     as dow,
      (array_agg(i.ev_time         order by i.start_datetime))[1]     as local_time,
      count(*)::integer                                               as occurrence_count,
      min(i.start_datetime)                                           as next_start,
      jsonb_agg(jsonb_build_object(
        'event_id',              i.event_id,
        'name',                  i.name,
        'start_datetime',        i.start_datetime,
        'end_datetime',          i.end_datetime,
        'url',                   i.url,
        'capacity',              i.capacity,
        'cost_cents',            i.cost_cents,
        'currency',              i.currency,
        'registered_user_count', i.registered_user_count,
        -- ⚠ TRUNCATED here, stored whole. A dense metro returns ~2k occurrences
        -- and this field runs to 4,009 characters in the wild, so the untruncated
        -- form is a multi-megabyte response for a field whose MEDIAN is 121
        -- characters. The calendar path reads the column directly and gets all of
        -- it; this is the one place that pays per row.
        'description',           left(i.description, 1000),
        'is_lq',                 i.is_lq
      ) order by i.start_datetime)                                    as occurrences
    from inr i
    group by i.skey
  )
  select
    g.series_key, g.kind, g.name, g.set_name, g.store_id, g.store_name,
    g.store_website, g.city, g.state, g.country, g.full_address,
    g.latitude, g.longitude, g.timezone, g.gameplay_format,
    g.distance_mi, g.dow, g.local_time, g.occurrence_count, g.next_start,
    -- Cap the expanded date list; occurrence_count stays the true total.
    case when jsonb_array_length(g.occurrences) > greatest(1, coalesce(p_max_occurrences, 24))
      then (select jsonb_agg(x)
              from (select x from jsonb_array_elements(g.occurrences) x
                     limit greatest(1, coalesce(p_max_occurrences, 24))) s)
      else g.occurrences
    end as occurrences
  from grp g
  order by g.next_start, g.distance_mi
  limit greatest(1, least(2000, coalesce(p_max_series, 400)));
$$;

-- Re-assert 134's grants. A `create or replace` does not disturb them; this is
-- here so that converting the statement above into a drop + create cannot
-- silently re-open the function to PUBLIC.
revoke all on function public.get_nearby_lorcana_events(
  double precision, double precision, double precision, text, integer, integer) from public;
grant execute on function public.get_nearby_lorcana_events(
  double precision, double precision, double precision, text, integer, integer) to anon, authenticated;

notify pgrst, 'reload schema';
