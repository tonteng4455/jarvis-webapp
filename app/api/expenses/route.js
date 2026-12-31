// app/api/expenses/route.js
import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { getPremiumSession } from '../../../lib/premium';
import { supabaseAdmin } from '../../../lib/supabaseAdmin';
import { askWithout, cut, readPage, sumExpenses, thaiMonth } from '../../../lib/paging';
import { searchTerm } from '../../../lib/noteLight';
import { allRows } from '../../../lib/noteTreeDb';

const missing = new Set();            // optional columns this database does not have (updated_at: updated_at.sql)
const cols = gone => `id, type, amount, category, memo, created_at${gone.has('updated_at') ? '' : ', updated_at'}`;
const ask = run => askWithout(missing, ['updated_at'], run);
let noTotalsFn = false;               // list_light.sql has not been run yet

// net / this month / categories used, over ALL entries (the page only holds the ones scrolled to so far)
async function totalsOf(supabase, userId) {
  const month = thaiMonth();
  if (!noTotalsFn) {
    const { data, error } = await supabase.rpc('expense_totals', { p_user: userId, p_from: month.from, p_to: month.to });
    if (!error && data) return data;
    if (/expense_totals/.test(`${error?.message || ''}`)) noTotalsFn = true;
  }
  const { data, error } = await allRows(() => supabase.from('expenses').select('type, amount, category, created_at').eq('user_id', userId).order('id'), 50000);
  return error ? null : sumExpenses(data, month);
}

// the same orders as the page (app/dashboard/expenses/page.jsx)
function ordered(q, sort, gone) {
  if (sort === 'big' || sort === 'small') q = q.order('amount', { ascending: sort === 'small' });
  else if (sort === 'updated' && !gone.has('updated_at')) q = q.order('updated_at', { ascending: false, nullsFirst: false });
  return q.order('created_at', { ascending: sort === 'oldest' }).order('id', { ascending: true });
}

export async function GET(request) {
  const { session } = await getPremiumSession(await cookies());
  if (!session) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const { searchParams } = new URL(request.url);
  const supabase = supabaseAdmin();
  const mine = gone => supabase.from('expenses').select(cols(gone)).eq('user_id', session.lineUserId);
  const failed = () => NextResponse.json({ error: 'db_error' }, { status: 500 });

  // ?ids=a,b — those entries (a link straight to one that is not on the first page)
  const ids = (searchParams.get('ids') || '').split(',').map(x => x.trim()).filter(Boolean).slice(0, 40);
  if (ids.length) {
    const { data, error } = await ask(gone => mine(gone).in('id', ids));
    return error ? failed() : NextResponse.json({ expenses: data });
  }

  // ?q=word — search in the database (Today's search box)
  if (searchParams.has('q')) {
    const term = searchTerm(searchParams.get('q'));
    if (!term) return NextResponse.json({ expenses: [] });
    const { data, error } = await ask(gone => ordered(mine(gone).or(`memo.ilike."%${term}%",category.ilike."%${term}%"`), 'newest', gone).limit(Math.min(20, Math.max(1, parseInt(searchParams.get('limit') || '20', 10) || 20))));
    return error ? failed() : NextResponse.json({ expenses: data });
  }

  // ?limit=&offset=&sort=&type= — one page → { expenses, more }; the first page also brings the totals
  const page = readPage(searchParams);
  if (page) {
    const type = searchParams.get('type');
    const [{ data, error }, totals] = await Promise.all([
      ask(gone => { let q = mine(gone); if (type === 'income') q = q.eq('type', 'income'); else if (type === 'expense') q = q.neq('type', 'income'); return ordered(q, page.sort, gone).range(page.offset, page.offset + page.limit); }),
      page.offset === 0 ? totalsOf(supabase, session.lineUserId) : null,
    ]);
    if (error || (page.offset === 0 && !totals)) return failed();
    const got = cut(data, page.limit);
    return NextResponse.json({ expenses: got.rows, more: got.more, ...(totals ? { totals } : {}) });
  }

  // ?from=ISO — only entries since then (Today's "วันนี้" card needs just today's). Without it: the newest 500, as before pages existed.
  const from = searchParams.get('from');
  const fromOk = from && !Number.isNaN(Date.parse(from));
  const { data, error } = await ask(gone => { let q = mine(gone); if (fromOk) q = q.gte('created_at', new Date(Date.parse(from)).toISOString()); return ordered(q, 'newest', gone).limit(500); });
  if (error) return failed();
  let net = 0;
  for (const e of data) net += (e.type === 'income' ? 1 : -1) * parseFloat(e.amount);
  return NextResponse.json({ expenses: data, net });
}

// POST — add an income/expense entry from the web.
export async function POST(request) {
  const { session } = await getPremiumSession(await cookies());
  if (!session) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const body = await request.json().catch(() => ({}));
  const amount = Number(body.amount);
  const type = body.type === 'income' ? 'income' : 'expense';
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1e9) {
    return NextResponse.json({ error: 'invalid_amount' }, { status: 400 });
  }

  const supabase = supabaseAdmin();
  const { data, error } = await supabase
    .from('expenses')
    .insert({
      user_id: session.lineUserId,
      type,
      amount,
      category: String(body.category || 'general').slice(0, 60),
      memo: body.memo ? String(body.memo).slice(0, 300) : null,
    })
    .select('id, type, amount, category, memo, created_at')
    .single();

  if (error) {
    console.error('expense insert failed:', error);
    return NextResponse.json({ error: 'db_error', detail: error.message }, { status: 500 });
  }
  return NextResponse.json({ item: data });
}
