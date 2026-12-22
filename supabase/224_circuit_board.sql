-- 224_circuit_board.sql — /live: the season standings for EVERY player, not the top 300.
--
-- circuit_standings (219) stays as it is: Home, the event lists and pages opened before this one
-- use it, and nobody should download 14,000 rows to see five. This one returns the board alone,
-- one short array per player, and the page asks for it when it shows the standings or needs the
-- place of someone outside the 300. Same scoring as 219 (best five finishes); the pair is
-- compared for every player of every season by live/tools/check_219_pglite.mjs.
--
-- SECURITY DEFINER over tables anon cannot read (213), pinned search_path. Idempotent; needs 219.
--
-- row = [uid, handle, score, events, w, l, d, best place, best event id, elo]; `fields` = the
-- size of every event a row points at.
create or replace function public.circuit_board(p_season int)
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
    select x.uid, x.handle, x.w, x.l, x.d, x.place, x.elo_after, e.id event_id, e.start_date, e.players,
           public.rph_finish_score(e.id, e.tier, e.name, e.players, x.place) score
      from ev e join public.rph_results x on x.event_id = e.id
     where x.w + x.l + x.d > 0
  ),
  k as (select r.*, row_number() over (partition by uid order by score desc nulls last, players desc, start_date desc, event_id desc) rn from r),
  agg as (
    select uid, round(coalesce(sum(score) filter (where rn <= 5), 0)::numeric, 1) score,
           count(*)::int events, sum(w)::int w, sum(l)::int l, sum(d)::int d,
           max(place) filter (where rn = 1 and place > 0) place, max(event_id) filter (where rn = 1 and place > 0) event_id,
           (array_agg(handle order by start_date desc, event_id desc) filter (where handle is not null))[1] handle,
           (array_agg(elo_after order by start_date desc, event_id desc) filter (where elo_after is not null))[1] elo
      from k group by uid
  )
  select jsonb_build_object(
    'season', p_season,
    'rows', coalesce((select jsonb_agg(jsonb_build_array(uid, handle, score, events, w, l, d, place, event_id, elo) order by score desc, uid) from agg), '[]'::jsonb),
    'fields', coalesce((select jsonb_object_agg(e.id, e.players) from ev e where exists (select 1 from agg a where a.event_id = e.id)), '{}'::jsonb));
$$;

revoke all on function public.circuit_board(int) from public;
grant execute on function public.circuit_board(int) to anon, authenticated;

notify pgrst, 'reload schema';
