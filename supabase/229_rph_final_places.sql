-- 229_rph_final_places.sql: events whose top cut never reached the Play Hub.
--
-- DLC Singapore 2025, DLC Hong Kong 2026 and the Stone Mountain CCQ finished with no bracket on the
-- Play Hub, so its "final" places are the Swiss order. scripts/link_elorcana_elo.py takes the real
-- places from eLorcana and scripts/load_rph_profiles.py writes them to rph_results.
--   final_from = who those places are from (null: the Play Hub)    final_cut = size of that top cut
-- event_final() gives the event page one such event's places; null for every other event, so it is
-- no way to list the locked tables (213). Idempotent.

alter table public.rph_events add column if not exists final_from text;
alter table public.rph_events add column if not exists final_cut  integer;

create or replace function public.event_final(p_event_id bigint)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object('source', e.final_from, 'cut', e.final_cut,
           'places', (select jsonb_agg(jsonb_build_array(r.uid, r.place, r.w, r.l, r.d) order by r.place)
                        from public.rph_results r where r.event_id = e.id and r.place > 0))
    from public.rph_events e
   where e.id = p_event_id and e.final_from is not null;
$$;
revoke all on function public.event_final(bigint) from public;
grant execute on function public.event_final(bigint) to anon, authenticated, service_role;
