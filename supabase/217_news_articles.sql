-- 217_news_articles.sql
--
-- News moves out of Index.html into a table (Zaven, 2026-12-21). While it was
-- a const, every story needed a site deploy, so the daily intake wrote drafts
-- to drafts/news/*.md that nobody published: 27 piled up between September
-- and December, and the home box went stale.
--
-- Lifecycle, driven by in-app buttons on /news (admins only):
--   draft ──approve──▶ published ──unpublish──▶ draft
--     │  └─request_changes─▶ changes_requested ──(intake revises)──▶ draft
--     └─deny──▶ denied
-- The intake (scripts/news_draft.py, service role) only ever writes drafts and
-- translations; nothing it writes is public until an admin approves it.
--
-- news_date is when the NEWS happened, published_at when it was approved.
-- Kept apart so approving the September backlog in December doesn't push
-- three-month-old stories onto the home box as if they were new.
--
-- body is the block list the page already rendered from NEWS_ARTICLES:
--   {type:"h2"|"p", text} | {type:"ul", items[]} | {type:"img", src, alt, caption?}
--   | {type:"cards", slugs[]}   (Format Coconut renders)
-- sources is [{text}] - the "Sources and what is not confirmed" notes. They are
-- for the REVIEWER only: they routinely name fan sites, and the site never
-- credits a photo or data source (test_no_photo_credits.mjs). So the public
-- roles get a COLUMN grant that leaves out sources, review_note, flags and
-- reviewed_by; admins read those through news_admin_list().
-- flags is what news_draft.py found wrong in the PUBLIC text (a photo/data
-- credit). news_review() refuses to approve a flagged story: deny it or ask
-- for edits, and the intake's revision clears the flag.
--
-- Every story is translated (Zaven, 2026-12-21). i18n is
--   {"ja": {kicker, title, dek, body, en_hash}, "de": {...}, ...}
-- and a translation is shown only while its en_hash equals the row's en_hash
-- (sha256 of the English kicker/title/dek/body, written by news_draft.py), so
-- an edit to the English silently falls back to English until re-translated.
-- Same contract as the card machine translations' en_hash.
--
-- Reads: anon/authenticated see published rows (public columns only); graded
-- admins (the is_graded_admin() allowlist that already gates the feedback
-- inbox) see everything through news_admin_list().
-- Writes: only news_review() for admins, and the service role for the intake.

create table if not exists public.news_articles (
  slug         text primary key check (slug ~ '^[a-z0-9][a-z0-9-]{2,119}$'),
  status       text not null default 'draft'
               check (status in ('draft', 'changes_requested', 'published', 'denied')),
  news_date    date not null,
  published_at timestamptz,
  kicker       text not null default '',
  tags         text[] not null default '{}',
  title        text not null,
  dek          text,
  body         jsonb not null default '[]'::jsonb check (jsonb_typeof(body) = 'array'),
  sources      jsonb not null default '[]'::jsonb check (jsonb_typeof(sources) = 'array'),
  en_hash      text not null default '',
  i18n         jsonb not null default '{}'::jsonb check (jsonb_typeof(i18n) = 'object'),
  flags        text[] not null default '{}',
  review_note  text,
  reviewed_at  timestamptz,
  reviewed_by  uuid references auth.users(id) on delete set null,
  origin       text not null default 'intake',
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create index if not exists news_articles_status_date_idx
  on public.news_articles (status, news_date desc);
create index if not exists news_articles_reviewed_by_idx
  on public.news_articles (reviewed_by);

alter table public.news_articles enable row level security;

drop policy if exists news_articles_read on public.news_articles;
create policy news_articles_read on public.news_articles
  for select to anon, authenticated
  using (status = 'published');

revoke all on public.news_articles from anon, authenticated;
grant select (slug, status, news_date, published_at, kicker, tags, title, dek, body, en_hash, i18n)
  on public.news_articles to anon, authenticated;

-- The review queue: every story, every column, newest first. Admins only.
create or replace function public.news_admin_list()
returns setof public.news_articles
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.is_graded_admin() then raise exception 'not authorized'; end if;
  return query select * from public.news_articles order by news_date desc, slug;
end
$$;
revoke all on function public.news_admin_list() from public, anon;
grant execute on function public.news_admin_list() to authenticated;

-- The review buttons. A note is required to request changes (it is what the
-- intake reads to revise the draft); approving clears it.
create or replace function public.news_review(p_slug text, p_action text, p_note text default null)
returns public.news_articles
language plpgsql
security definer
set search_path = public
as $$
declare r public.news_articles;
begin
  if not public.is_graded_admin() then raise exception 'not authorized'; end if;
  if p_action not in ('approve', 'request_changes', 'deny', 'unpublish') then
    raise exception 'unknown action %', p_action;
  end if;
  if p_action = 'request_changes' and coalesce(btrim(p_note), '') = '' then
    raise exception 'say what to change';
  end if;
  if p_action = 'approve' and exists (select 1 from public.news_articles
      where slug = p_slug and cardinality(flags) > 0) then
    raise exception 'flagged: deny it or request edits';
  end if;
  update public.news_articles set
    status = case p_action when 'approve' then 'published'
                           when 'request_changes' then 'changes_requested'
                           when 'deny' then 'denied'
                           else 'draft' end,
    published_at = case p_action when 'approve' then coalesce(published_at, now())
                                 when 'unpublish' then null
                                 else published_at end,
    review_note = case when p_action = 'approve' then null
                       else coalesce(nullif(btrim(p_note), ''), review_note) end,
    reviewed_at = now(),
    reviewed_by = auth.uid(),
    updated_at = now()
  where slug = p_slug
  returning * into r;
  if not found then raise exception 'no such article'; end if;
  return r;
end
$$;
revoke all on function public.news_review(text, text, text) from public, anon;
grant execute on function public.news_review(text, text, text) to authenticated;

notify pgrst, 'reload schema';
