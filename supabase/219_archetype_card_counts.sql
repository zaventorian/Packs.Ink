-- 219_archetype_card_counts.sql — copy counts per card for every labelled tournament archetype.
--
-- Decks > Tournaments > Average lists needs "how many <archetype> decks run k copies of this
-- card" over ~2,000 lists (~39,000 deck_cards rows): far too much to send a browser, so the
-- counting happens here and the page turns the counts into a 60-card list.
--
-- p_rules is Index.html's TOURNEY_ARCHETYPES.rules, passed in, so the archetype rules live in
-- one place: [[ink pair, label, signature card key], ...]; a deck in that pair with 2+ copies of
-- the card has that label, first match wins. tournament_decks.archetype (211) beats the rule.
-- Card key = the page's cardFamilyKey: English name, accents, quotes, spaces and case folded.
--
-- Returns one jsonb value (a rowset would be cut at PostgREST's row cap):
--   decks/events: Core lists in the window, labelled or not
--   field: {events, decks}, only events where we hold at least 75% of the players' lists
--          (top-cut-only imports would bias a meta share)
--   archetypes: [{pair, label, decks, events, top8, wins, field, cards: {key: {copies: decks}}}]
--
-- SECURITY DEFINER with a pinned search_path (per-row RLS on deck_cards is slow over a whole
-- event), so it repeats that policy's test itself: public decks only. The window and the rule
-- list are capped so nobody can ask for all of history. Idempotent.

create or replace function public.archetype_card_counts(p_rules jsonb, p_from date, p_to date)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with rules as (
    select r.v->>0 pair, r.v->>1 label, r.v->>2 sig, r.o ord
      from jsonb_array_elements(case when jsonb_typeof(p_rules) = 'array' and jsonb_array_length(p_rules) <= 60
                                     then p_rules else '[]'::jsonb end) with ordinality r(v, o)
  ),
  nm as materialized (
    select id, btrim(regexp_replace(translate(lower(regexp_replace(
             normalize(name || coalesce(' - ' || nullif(version, ''), ''), NFD), '[\u0300-\u036f]', '', 'g')),
             U&'\2018\2019`\00b4', ''''''''''), '\s+', ' ', 'g')) k
      from public.cards
  ),
  d as materialized (
    select td.deck_id, td.archetype, td.place_rank, t.id tid, t.num_players,
           (select string_agg(initcap(i), '/' order by initcap(i) collate "C") from unnest(dk.inks) i) pair,
           count(*) over (partition by t.id) held
      from public.tournaments t
      join public.tournament_decks td on td.tournament_id = t.id
      join public.decks dk on dk.id = td.deck_id and dk.visibility = 'public'
     where t.format = 'core'
       and t.event_date >= p_from and t.event_date < p_to
       and p_to - p_from <= 200
  ),
  q as materialized (
    select dc.deck_id, nm.k, sum(dc.quantity)::int q
      from d
      join public.deck_cards dc on dc.deck_id = d.deck_id
      join nm on nm.id = dc.card_id
     group by 1, 2
  ),
  hit as (
    select distinct on (d.deck_id) d.deck_id, r.label
      from d
      join rules r on r.pair = d.pair
      join q on q.deck_id = d.deck_id and q.k = r.sig and q.q >= 2
     order by d.deck_id, r.ord
  ),
  l as materialized (
    select d.*, coalesce(d.archetype, hit.label) label,
           coalesce(d.held >= 0.75 * d.num_players, false) whole
      from d left join hit on hit.deck_id = d.deck_id
     where exists (select 1 from q where q.deck_id = d.deck_id)
  ),
  a as (
    select pair, label, count(*)::int decks, count(distinct tid)::int events,
           (count(*) filter (where place_rank between 1 and 8))::int top8,
           (count(*) filter (where place_rank = 1))::int wins,
           (count(*) filter (where whole))::int field
      from l where label is not null group by 1, 2
  ),
  c as (
    select pair, label, k, jsonb_object_agg(q, n) m
      from (select l.pair, l.label, q.k, q.q, count(*)::int n
              from l join q on q.deck_id = l.deck_id
             where l.label is not null group by 1, 2, 3, 4) x
     group by 1, 2, 3
  ),
  cs as (select pair, label, jsonb_object_agg(k, m) cards from c group by 1, 2)
  select jsonb_build_object(
    'decks', (select count(*) from l),
    'events', (select count(distinct tid) from l),
    'field', (select jsonb_build_object('events', count(distinct tid), 'decks', count(*)) from l where whole),
    'archetypes', coalesce((select jsonb_agg(jsonb_build_object(
        'pair', a.pair, 'label', a.label, 'decks', a.decks, 'events', a.events,
        'top8', a.top8, 'wins', a.wins, 'field', a.field, 'cards', cs.cards)
      order by a.decks desc, a.pair, a.label)
      from a join cs on cs.pair = a.pair and cs.label = a.label), '[]'::jsonb));
$$;

revoke all on function public.archetype_card_counts(jsonb, date, date) from public;
grant execute on function public.archetype_card_counts(jsonb, date, date) to anon, authenticated;
