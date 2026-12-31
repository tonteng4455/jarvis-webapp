-- check_schema.sql — ตรวจว่าฐานข้อมูลนี้รัน .sql ครบหรือยัง (อ่านอย่างเดียว ไม่แก้อะไร) รันใน Supabase → SQL editor ทีละโปรเจกต์
with want(file, kind, tbl, name) as (values
  ('(ตารางพื้นฐาน)','table','users',''), ('(ตารางพื้นฐาน)','table','notes',''), ('(ตารางพื้นฐาน)','table','tasks',''),
  ('(ตารางพื้นฐาน)','table','expenses',''), ('(ตารางพื้นฐาน)','table','calendar_events',''), ('(ตารางพื้นฐาน)','table','user_files',''),
  ('(ตารางพื้นฐาน)','table','google_accounts',''), ('(ตารางพื้นฐาน)','table','contacts',''), ('(ตารางพื้นฐาน)','table','ai_usage',''),
  ('(ตารางพื้นฐาน)','table','bot_messages',''), ('(ตารางพื้นฐาน)','table','pending_texts',''), ('(ตารางพื้นฐาน)','table','user_states',''),
  ('(ตารางพื้นฐาน)','table','webhook_events',''), ('(ตารางพื้นฐาน)','table','intent_logs',''), ('(ตารางพื้นฐาน)','table','waitlist',''),
  ('note_preview.sql','function','','content_preview'),
  ('left_users.sql','column','users','left_at'),
  ('list_light.sql','function','','details_preview'), ('list_light.sql','function','','details_checks'), ('list_light.sql','function','','expense_totals'),
  ('updated_at.sql','column','tasks','updated_at'), ('updated_at.sql','column','calendar_events','updated_at'),
  ('updated_at.sql','column','expenses','updated_at'), ('updated_at.sql','column','user_files','updated_at'),
  ('updated_at.sql','trigger','tasks','tasks_touch_updated_at'), ('updated_at.sql','trigger','calendar_events','calendar_events_touch_updated_at'),
  ('updated_at.sql','trigger','expenses','expenses_touch_updated_at'), ('updated_at.sql','trigger','user_files','user_files_touch_updated_at'),
  ('tasks_done_at.sql','column','tasks','done_at'), ('tasks_done_at.sql','trigger','tasks','tasks_touch_done_at'),
  ('note_tree.sql','column','notes','parent_id'),
  ('tasks_due.sql','column','tasks','due_at'), ('tasks_due.sql','column','tasks','due_all_day'), ('tasks_due.sql','column','users','last_digest_date'),
  ('tasks_details.sql','column','tasks','details'),
  ('event_recurrence.sql','column','calendar_events','recurrence_rule'), ('event_recurrence.sql','column','calendar_events','recur_exdates'), ('event_recurrence.sql','column','calendar_events','series_id'),
  ('note_images.sql','column','user_files','source'), ('note_images.sql','column','user_files','note_id'),
  ('file_rename.sql','column','user_files','original_name'), ('file_rename.sql','column','user_files','description'),
  ('card_theme.sql','column','users','card_theme'),
  ('push_notifications.sql','table','push_subscriptions',''), ('push_notifications.sql','column','users','push_prefs'),
  ('push_notifications.sql','column','users','last_push_morning'), ('push_notifications.sql','column','tasks','remind_state'),
  ('group_created_by.sql','column','notes','created_by'), ('group_created_by.sql','column','tasks','created_by'), ('group_created_by.sql','column','calendar_events','created_by'),
  ('group_trash.sql','table','group_trash',''), ('group_trash.sql','table','group_push_optin',''), ('group_trash.sql','table','group_push_log',''), ('group_trash.sql','column','notes','updated_by'),
  ('accounts.sql','table','user_identities',''), ('accounts.sql','function','','merge_accounts'),
  ('user_lexicon.sql','table','user_lexicon',''),
  ('undo_snapshots.sql','table','undo_snapshots',''),
  ('purge_old_rows.sql','function','','purge_old_rows')
), typ as (
  select (select format_type(atttypid, null) from pg_attribute where attrelid = to_regclass('public.notes') and attname = 'id') as notes_id,
         (select format_type(atttypid, null) from pg_attribute where attrelid = to_regclass('public.user_files') and attname = 'note_id' and not attisdropped) as file_note_id
), res as (
  select file, case kind when 'table' then 'ตาราง ' || tbl when 'column' then 'คอลัมน์ ' || tbl || '.' || name when 'trigger' then 'trigger ' || name else 'ฟังก์ชัน ' || name end as item,
    case kind
      when 'table' then to_regclass('public.' || tbl) is not null
      when 'column' then exists (select 1 from pg_attribute where attrelid = to_regclass('public.' || tbl) and attname = want.name and not attisdropped)
      when 'trigger' then exists (select 1 from pg_trigger where tgrelid = to_regclass('public.' || tbl) and tgname = want.name)
      else exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = want.name) end as ok, '' as note
  from want
  union all
  select 'user_lexicon_kind.sql', 'user_lexicon รับคำที่สอนแบบ create',
    exists (select 1 from pg_constraint where conrelid = to_regclass('public.user_lexicon') and conname = 'user_lexicon_kind_check' and pg_get_constraintdef(oid) like '%create%'), ''
  union all
  select 'purge_old_rows.sql', 'ตั้งเวลาลบข้อมูลเก่าทุกคืน (pg_cron)',
    case when to_regclass('cron.job') is null then false
      else (xpath('//n/text()', query_to_xml('select count(*) as n from cron.job where jobname = ''purge-old-rows''', true, false, '')))[1]::text::int > 0 end, ''
  union all
  select 'note_images.sql', 'ชนิดของ user_files.note_id ตรงกับ notes.id', coalesce(notes_id = file_note_id, false),
    'notes.id = ' || coalesce(notes_id, '-') || ' · note_id = ' || coalesce(file_note_id, 'ไม่มี') from typ
)
select case when ok then '✅ มีแล้ว' else '❌ ยังขาด' end as "สถานะ", file as "ไฟล์", item as "รายการ", note as "หมายเหตุ"
from res order by ok, file, item;
