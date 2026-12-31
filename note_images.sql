-- note_images.sql — the "image library": every picture of a note (photo or drawing) gets a row in user_files, so the Files page and
-- the LINE bot can find it, and it can be kept after it leaves a note.
-- Run once in Supabase → SQL editor (safe to run again).
alter table user_files add column if not exists source  text not null default 'chat';   -- 'chat' (sent to the bot) | 'note' (made in a note)
alter table user_files add column if not exists note_id bigint;                          -- the note it is in now (null = in the library only)
-- An earlier version of this file made note_id a uuid, but notes.id is a bigint: pictures of notes could not be saved into the library.
-- No real note number can be in such a column, so nothing is lost; the Files page fills it in again the next time it is opened.
do $$ begin
  if (select format_type(atttypid, null) from pg_attribute where attrelid = 'public.user_files'::regclass and attname = 'note_id' and not attisdropped) = 'uuid' then
    alter table public.user_files alter column note_id type bigint using null;
  end if;
end $$;
create index if not exists user_files_note on user_files (note_id) where note_id is not null;
create index if not exists user_files_user_source on user_files (user_id, source);
