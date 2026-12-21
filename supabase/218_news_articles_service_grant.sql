-- 218_news_articles_service_grant.sql
--
-- 217 revoked news_articles from anon/authenticated and granted the public
-- columns back, but this project's default privileges do not grant new tables
-- to service_role, so scripts/news_draft.py (the intake's loader, service
-- key) got 42501 on its first run. It reads, inserts and updates; it never
-- deletes (a story is denied, not removed).

grant select, insert, update on public.news_articles to service_role;

notify pgrst, 'reload schema';
