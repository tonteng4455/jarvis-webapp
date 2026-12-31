-- list_light.sql — lighter lists for the web app: tasks and money (less data out of Supabase = less "egress").
-- Run once in Supabase → SQL editor, in EACH Supabase project (safe to run again). Until it is run the app keeps working: tasks are
-- sent with their whole details, and the money totals are added up from small rows instead of inside the database.
--
-- The first two are computed columns (functions on the tasks row), so nothing is added to the table itself: `select *`, the undo / trash
-- snapshots and the bot are not affected.

alter table public.tasks add column if not exists details text;          -- (tasks_details.sql, in case it was never run)

-- the first 200 characters of a task's details; the full text is fetched when the task is opened or converted
create or replace function public.details_preview(t public.tasks)
returns text
language sql
stable
as $$ select left(coalesce(t.details, ''), 200) $$;

-- how far the checklist is, counted over the WHOLE details: '2/5', or null when there is no checklist. Top-level boxes only —
-- the same rule as checkCounts() in lib/taskChecks.js ("[ ] x", "[x] x", "[] x", "- [ ] x"; indented ones are sub-items).
create or replace function public.details_checks(t public.tasks)
returns text
language sql
stable
as $$
  select case when count(*) = 0 then null else count(*) filter (where m[1] ~ '\[[xX]\]') || '/' || count(*) end
  from regexp_matches(
    case when t.details like '%[%' then replace(replace(t.details, E'\r\n', E'\n'), E'\r', E'\n') else '' end,
    '^ ?([-*•][ \t]+\[[ xX]\]|\[[ xX]?\])', 'gn') as m
$$;

grant execute on function public.details_preview(public.tasks), public.details_checks(public.tasks) to anon, authenticated, service_role;

-- the money page's totals over ALL of a person's entries (the page itself loads the entries bit by bit)
create or replace function public.expense_totals(p_user text, p_from timestamptz, p_to timestamptz)
returns jsonb
language sql
stable
as $$
  select jsonb_build_object(
    'count', count(*),
    'net', coalesce(sum(case when type = 'income' then amount::numeric else -(amount::numeric) end), 0),
    'monthIn', coalesce(sum(amount::numeric) filter (where type = 'income' and created_at >= p_from and created_at < p_to), 0),
    'monthOut', coalesce(sum(amount::numeric) filter (where type is distinct from 'income' and created_at >= p_from and created_at < p_to), 0),
    'categories', coalesce(jsonb_agg(distinct category) filter (where coalesce(category, '') <> ''), '[]'::jsonb))
  from public.expenses where user_id = p_user
$$;
-- only the web server (service role) may ask for somebody's totals
revoke execute on function public.expense_totals(text, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.expense_totals(text, timestamptz, timestamptz) to service_role;

-- make PostgREST (the API) notice the new functions right away
notify pgrst, 'reload schema';
