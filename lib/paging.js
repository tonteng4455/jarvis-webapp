// lib/paging.js — lists that load bit by bit as the person scrolls (tasks, money, past appointments). Pure: no React / DOM / network.

export const PAGE_SIZE = 50;
export const MAX_LIMIT = 900;          // below Supabase's 1000 rows per request (one extra row is read to know whether there is more)

// ?offset=&limit=&sort= → { offset, limit, sort }, or null when the caller did not ask for a page (an older copy of the app that is
// still open in a tab: it gets the list exactly as before)
export function readPage(searchParams) {
  const limit = parseInt(searchParams.get('limit') || '', 10);
  if (!Number.isFinite(limit)) return null;
  const offset = parseInt(searchParams.get('offset') || '0', 10);
  return { limit: Math.min(MAX_LIMIT, Math.max(1, limit)), offset: Number.isFinite(offset) ? Math.max(0, offset) : 0, sort: searchParams.get('sort') || '' };
}

// limit+1 rows were asked for: the extra one only says that there is more
export const cut = (rows, limit) => ({ rows: (rows || []).slice(0, limit), more: (rows || []).length > limit });

// the next page added to what is on screen. Rows already there are kept as they are (they may carry a change that is still being saved).
export function addNew(prev, next, keyOf = r => r.id) {
  const have = new Set((prev || []).map(keyOf));
  const fresh = [];
  for (const r of next || []) { const k = keyOf(r); if (!have.has(k)) { have.add(k); fresh.push(r); } }
  return fresh.length ? [...(prev || []), ...fresh] : prev || [];
}

// full rows for these ids, in this order. `ask(ids)` → { data, error }; asked in small groups so the address never gets too long.
export async function rowsByIds(ask, ids, group = 100) {
  const by = new Map();
  for (let i = 0; i < ids.length; i += group) {
    const { data, error } = await ask(ids.slice(i, i + group));
    if (error) return { data: null, error };
    for (const r of data || []) by.set(r.id, r);
  }
  return { data: ids.map(id => by.get(id)).filter(Boolean), error: null };
}

// Run a query whose optional columns may not exist yet (a .sql file that has not been run). `missing` is a Set that remembers, for the
// life of this worker, what the database said it does not have; `ask(missing)` → { data, error } builds the query without those.
export async function askWithout(missing, optional, ask) {
  for (;;) {
    const r = await ask(missing);
    if (!r.error) return r;
    const msg = `${r.error.message || ''} ${r.error.details || ''}`;            // not the hint: it suggests OTHER columns ("perhaps you meant …")
    const name = optional.find(c => !missing.has(c) && new RegExp(`\\b${c}\\b`).test(msg));
    if (!name) return r;
    missing.add(name);
  }
}

// [from, to) of the calendar month `now` is in, in Thai time (UTC+7, no DST)
export function thaiMonth(now = Date.now()) {
  const t = new Date(now + 7 * 3600e3), y = t.getUTCFullYear(), m = t.getUTCMonth();
  return { from: new Date(Date.UTC(y, m, 1) - 7 * 3600e3).toISOString(), to: new Date(Date.UTC(y, m + 1, 1) - 7 * 3600e3).toISOString() };
}

// the same totals as expense_totals() in list_light.sql, from rows { type, amount, category, created_at }
export function sumExpenses(rows, { from, to }) {
  const lo = Date.parse(from), hi = Date.parse(to), cats = new Set();
  const out = { count: 0, net: 0, monthIn: 0, monthOut: 0 };
  for (const e of rows || []) {
    const a = parseFloat(e.amount) || 0, at = Date.parse(e.created_at), inMonth = at >= lo && at < hi;
    out.count += 1;
    if (e.category) cats.add(e.category);
    if (e.type === 'income') { out.net += a; if (inMonth) out.monthIn += a; } else { out.net -= a; if (inMonth) out.monthOut += a; }
  }
  return { ...out, categories: [...cats].sort() };
}
