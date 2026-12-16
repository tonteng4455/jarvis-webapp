-- note_preview.sql — lets the notes LIST download only the first 200 characters of each note instead of the whole text
-- (much less data out of Supabase = less "egress"). The full text is fetched when a note is opened, exported or converted.
-- Run once in Supabase → SQL editor, in EACH Supabase project (safe to run again). Until it is run the app works exactly as before.
--
-- It is a computed column (a function on the notes row), so it does not exist inside the table: `select *`, the undo / trash
-- snapshots and the bot are not affected in any way.
create or replace function public.content_preview(n public.notes)
returns text
language sql
stable
as $$ select left(coalesce(n.content, ''), 200) $$;

grant execute on function public.content_preview(public.notes) to anon, authenticated, service_role;

-- make PostgREST (the API) notice the new function right away
notify pgrst, 'reload schema';
