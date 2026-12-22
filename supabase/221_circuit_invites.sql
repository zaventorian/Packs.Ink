-- 221_circuit_invites.sql — the finishers who earned an invite at a given list of events.
--
-- live/qualify.mjs holds the season's events and each one's rule; this only answers "who placed
-- inside the cut". p_events = [[event id, cut, ties], ...]: everyone placed 1..cut, plus, with
-- ties = true, everyone level on match points (3 a win, 1 a draw) with the last place in the cut.
-- Events with no results loaded are simply absent. Reads rph_events / rph_results (213), which
-- anon cannot read directly, hence SECURITY DEFINER with a pinned search_path. The list and the
-- cut are capped so this can't be used to dump results. Idempotent; requires 213.

create or replace function public.circuit_invites(p_events jsonb)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with want as (
    select distinct on (1) (v->>0)::bigint id, least((v->>1)::int, 32) cut, coalesce((v->>2)::boolean, false) ties
      from jsonb_array_elements(case when jsonb_typeof(p_events) = 'array' and jsonb_array_length(p_events) <= 200
                                     then p_events else '[]'::jsonb end) v
  ),
  line as (
    select w.id, w.cut, case when w.ties then min(3 * r.w + r.d) end pts
      from want w join public.rph_results r on r.event_id = w.id and r.place = w.cut
     group by w.id, w.cut, w.ties
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'date', e.start_date, 'players', e.players,
           'rows', x.rows) order by e.start_date desc, e.id desc), '[]'::jsonb)
    from want w
    join public.rph_events e on e.id = w.id
    left join line on line.id = w.id
    cross join lateral (
      select jsonb_agg(jsonb_build_object('uid', r.uid, 'handle', r.handle, 'place', r.place)
                       order by r.place, r.uid) rows
        from public.rph_results r
       where r.event_id = w.id
         and (r.place between 1 and w.cut or (r.place > w.cut and 3 * r.w + r.d >= line.pts))
    ) x
   where x.rows is not null;
$$;

revoke all on function public.circuit_invites(jsonb) from public;
grant execute on function public.circuit_invites(jsonb) to anon, authenticated;
