// app/api/tasks/route.js
//
// GET  — list tasks (archived hidden by default, same pattern as notes)
//        ?limit=&offset=&sort=   one page of light rows (details = first 200 characters) → { tasks, more }
//        ?ids=a,b                those tasks with their whole details
//        ?q=word                 search names and details in the database → light rows
//        ?open=N                 the N open tasks that are due first + how many are open (Today)
//        ?due=1                  the "ครบกำหนด" banner
//        (nothing)               every task with its whole details, like before pages existed (an old copy of the app in an open tab)
// POST — create a new task. There is no cap on how many tasks a person may have.

import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { getSpaceSession as getPremiumSession, attachCreators } from '../../../lib/space';
import { supabaseAdmin } from '../../../lib/supabaseAdmin';
import { askWithout, cut, readPage, rowsByIds } from '../../../lib/paging';
import { toLightTask } from '../../../lib/taskLight';
import { searchTerm } from '../../../lib/noteLight';
import { allRows } from '../../../lib/noteTreeDb';

const BASE = 'id, task_name, category, priority, is_done, archived, recurrence, recurrence_time, google_event_id, created_at';
// Columns that come from .sql files the owner runs by hand (tasks_due · tasks_details · updated_at · tasks_done_at · list_light).
// Whatever this database does not have is left out, so the page keeps working without them.
const OPTIONAL = ['details_preview', 'details_checks', 'due_at', 'due_all_day', 'details', 'updated_at', 'done_at'];
const missing = new Set();
const FULL = ['due_at', 'due_all_day', 'details', 'updated_at', 'done_at'];
const LIGHT = ['due_at', 'due_all_day', 'details_preview', 'details_checks', 'updated_at', 'done_at'];
const colsOf = (names, gone) => {
  const list = names === LIGHT && (gone.has('details_preview') || gone.has('details_checks')) ? FULL : names;       // list_light.sql not run yet
  return [BASE, ...list.filter(c => !gone.has(c))].join(', ');
};
const ask = run => askWithout(missing, OPTIONAL, run);

// open tasks first in every order; the same orders as the page (app/dashboard/tasks/page.jsx)
function ordered(q, sort, gone) {
  q = q.order('is_done', { ascending: true });
  if (sort === 'due') { if (!gone.has('due_at')) q = q.order('due_at', { ascending: true, nullsFirst: false }); q = q.order('created_at', { ascending: false }); }
  else {
    const ascending = sort === 'oldest';
    if (!gone.has('updated_at')) q = q.order('updated_at', { ascending, nullsFirst: false });
    q = q.order('created_at', { ascending });
  }
  return q.order('id', { ascending: true });
}

// → { due_at: ISO string | null, due_all_day } or null when the input isn't a usable date
function validDue(due_at, due_all_day) {
  if (!due_at) return null;
  const ms = Date.parse(due_at);
  if (Number.isNaN(ms)) return null;
  return { due_at: new Date(ms).toISOString(), due_all_day: due_all_day === true };
}

export async function GET(request) {
  const { session } = await getPremiumSession(await cookies());
  if (!session) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const { searchParams } = new URL(request.url);
  const showArchived = searchParams.get('archived') === 'true';

  const supabase = supabaseAdmin();

  // ?due=1 — only what the "ครบกำหนด" banner needs: open tasks due within ~2 days (or already overdue), a few columns.
  // The banner used to download the whole task list (with details) on every page change.
  if (searchParams.get('due') === '1') {
    const soon = new Date(Date.now() + 2 * 86400000).toISOString();
    const { data: due, error: dueErr } = await supabase
      .from('tasks')
      .select('id, task_name, due_at, due_all_day, is_done, archived')
      .eq('user_id', session.lineUserId)
      .eq('is_done', false).eq('archived', false)
      .not('due_at', 'is', null).lt('due_at', soon)
      .order('due_at', { ascending: true })
      .limit(100);
    if (dueErr) return NextResponse.json({ tasks: [] });          // due columns not created yet → no banner
    return NextResponse.json({ tasks: due });
  }

  const mine = (cols, opts) => supabase.from('tasks').select(cols, opts).eq('user_id', session.lineUserId);
  const reply = async (rows, extra) => NextResponse.json({ tasks: await attachCreators(supabase, 'tasks', (rows || []).map(toLightTask), session), ...extra });
  const failed = () => NextResponse.json({ error: 'db_error' }, { status: 500 });

  const ids = (searchParams.get('ids') || '').split(',').map(x => x.trim()).filter(Boolean).slice(0, 40);
  if (ids.length) {
    const { data, error } = await ask(gone => mine(colsOf(FULL, gone)).in('id', ids));
    return error ? failed() : reply(data);
  }

  if (searchParams.has('q')) {
    const term = searchTerm(searchParams.get('q'));
    if (!term) return NextResponse.json({ tasks: [] });
    const { data, error } = await ask(gone => ordered(mine(colsOf(LIGHT, gone)).eq('archived', false)
      .or(`task_name.ilike."%${term}%"${gone.has('details') ? '' : `,details.ilike."%${term}%"`}`), 'updated', gone).limit(Math.min(20, Math.max(1, parseInt(searchParams.get('limit') || '20', 10) || 20))));
    return error ? failed() : reply(data);
  }

  const open = parseInt(searchParams.get('open') || '', 10);
  if (open > 0) {
    const { data, error, count } = await ask(gone => ordered(mine(colsOf(LIGHT, gone), { count: 'exact' }).eq('archived', false).eq('is_done', false), 'due', gone).limit(Math.min(50, open)));
    return error ? failed() : reply(data, { open: count ?? data.length });
  }

  const page = readPage(searchParams);
  if (page) {
    const { limit, offset, sort } = page;
    if (sort === 'title') {
      // the database does not know Thai dictionary order (เ แ โ …): sort just the names here, then fetch the rows of this page
      const names = await allRows(() => mine('id, task_name, is_done').eq('archived', showArchived).order('id'));
      if (names.error) return failed();
      const th = new Intl.Collator('th');
      const all = names.data.sort((a, b) => (Number(!!a.is_done) - Number(!!b.is_done)) || th.compare(String(a.task_name || '').trim(), String(b.task_name || '').trim()));
      const want = cut(all.slice(offset, offset + limit + 1), limit);
      const { data, error } = await rowsByIds(group => ask(gone => mine(colsOf(LIGHT, gone)).in('id', group)), want.rows.map(r => r.id));
      return error ? failed() : reply(data, { more: want.more });
    }
    const { data, error } = await ask(gone => ordered(mine(colsOf(LIGHT, gone)).eq('archived', showArchived), sort, gone).range(offset, offset + limit));
    if (error) return failed();
    const got = cut(data, limit);
    return reply(got.rows, { more: got.more });
  }

  const { data, error } = await ask(gone => mine(colsOf(FULL, gone)).eq('archived', showArchived)
    .order('is_done', { ascending: true }).order('created_at', { ascending: false }).limit(500));
  return error ? failed() : reply(data);
}

export async function POST(request) {
  const { session } = await getPremiumSession(await cookies());
  if (!session) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const { task_name, priority, category, due_at, due_all_day, details } = await request.json();
  if (!task_name?.trim()) return NextResponse.json({ error: 'empty_task' }, { status: 400 });

  const supabase = supabaseAdmin();

  const row = {
    user_id: session.lineUserId,
    ...(session.space === 'group' ? { created_by: session.actorId } : {}),          // "added by" (group_created_by.sql)
    task_name: task_name.trim(),
    priority: priority || 'medium',
    category: category || 'general',
  };
  const due = validDue(due_at, due_all_day);
  const text = typeof details === 'string' && details.trim() ? details.slice(0, 20000) : null;
  let { data, error } = await supabase.from('tasks').insert({ ...row, ...(due || {}), ...(text ? { details: text } : {}) }).select().single();
  let dropped = null;
  if (error && row.created_by && /created_by/.test(error.message || '')) { delete row.created_by; ({ data, error } = await supabase.from('tasks').insert({ ...row, ...(due || {}), ...(text ? { details: text } : {}) }).select().single()); }
  if (error && (due || text)) {                      // columns not created yet → saved without them, and we say so
    ({ data, error } = await supabase.from('tasks').insert(row).select().single());
    dropped = [...(due ? ['due_at'] : []), ...(text ? ['details'] : [])];
  }

  if (error) return NextResponse.json({ error: 'db_error' }, { status: 500 });
  return NextResponse.json({ task: data, ...(dropped ? { dropped } : {}) });
}
