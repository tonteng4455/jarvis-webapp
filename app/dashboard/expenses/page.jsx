'use client';
// app/dashboard/expenses/page.jsx — income/expense ledger as cards
// grouped by day (a wide table cut off the amount column on phones),
// with add / edit / delete-with-undo. Supports ?id=... (auto-open from
// a LIFF link) and ?new=1 (open the add form).

import { useState, useEffect, useRef, Suspense } from 'react';
import { consumeDeepLinkId } from '../../../lib/deepLink';
import { useSearchParams } from 'next/navigation';
import { BY_EDITED, BY_OLDEST, SortSolo, useSortPref, stampOf } from '../_sort';
import { DashNav, CategorySelect, EXPENSE_CATEGORIES } from '../_components';
import { ActionSheet } from '../_actionSheet';
import { apiGet, DraftNote, ResumeDraft, ErrorState, Fab, ListSkeleton, pendingDeletes, useDraft, useRefreshOnReturn, useToast } from '../_ui';
import { ScrollMore, usePagedList } from '../_paged';
import { addNew, sumExpenses, thaiMonth } from '../../../lib/paging';

const EXP_SORTS = [
  BY_EDITED,
  { key: 'newest', icon: '📅', label: 'วันที่ ใหม่ → เก่า' },
  { key: 'oldest', icon: '🕰️', label: 'วันที่ เก่า → ใหม่' },
  { key: 'big', icon: '⬆️', label: 'จำนวนเงินมากสุดก่อน' },
  { key: 'small', icon: '⬇️', label: 'จำนวนเงินน้อยสุดก่อน' },
];
const GROUPED_SORTS = ['newest', 'oldest'];       // the others are one flat list (a day header would repeat)

export default function ExpensesPage() {
  return (
    <Suspense fallback={<main className="page"><ListSkeleton /></main>}>
      <ExpensesPageInner />
    </Suspense>
  );
}

const CAT_ICON = Object.fromEntries(EXPENSE_CATEGORIES.map(c => [c.key, c.label.split(' ')[0]]));
const catIcon = (cat, type) => CAT_ICON[cat] || (type === 'income' ? '💵' : '💸');
const money = n => Number(n).toLocaleString('th-TH', { maximumFractionDigits: 2 });
const dayKey = iso => { const d = new Date(iso); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };

function dayLabel(iso) {
  const d = new Date(iso), t = new Date();
  const y = new Date(t); y.setDate(t.getDate() - 1);
  if (dayKey(iso) === dayKey(t.toISOString())) return 'วันนี้';
  if (dayKey(iso) === dayKey(y.toISOString())) return 'เมื่อวาน';
  return d.toLocaleDateString('th-TH', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}

// the totals without these entries
function without(totals, entries) {
  if (!totals || !entries.length) return totals;
  const off = sumExpenses(entries, thaiMonth());
  return { ...totals, count: totals.count - off.count, net: totals.net - off.net, monthIn: totals.monthIn - off.monthIn, monthOut: totals.monthOut - off.monthOut };
}

function ExpenseEditor({ expense, categories, onSave, onCancel, onDelete }) {
  const isNew = !expense.id;
  const [type, setType] = useState(expense.type || 'expense');
  const [amount, setAmount] = useState(isNew ? '' : String(expense.amount ?? ''));
  const [category, setCategory] = useState(expense.category || (type === 'income' ? 'salary' : 'food'));
  const [memo, setMemo] = useState(expense.memo || '');
  const [saving, setSaving] = useState(false);
  const valid = parseFloat(amount) > 0;
  // what is typed here survives a pause, an app switch, or the phone discarding the tab (see useDraft)
  const draft = useDraft(isNew ? 'expense:new' : `expense:${expense.id}`, { type, amount, category, memo },
    d => { setType(d.type === 'income' ? 'income' : 'expense'); setAmount(String(d.amount ?? '')); if (d.category) setCategory(d.category); setMemo(d.memo ?? ''); });

  async function save() {
    if (!valid || saving) return;
    setSaving(true);
    let ok = false;
    try { ok = await onSave(expense.id, { type, amount: parseFloat(amount), category, memo: memo || null }); } finally { setSaving(false); }
    if (ok) draft.clear();
  }

  return (
    <div className="glass-panel">
      <DraftNote show={draft.restored} />
      <div style={{ display: 'flex', gap: '0.4rem', marginBottom: '0.6rem' }}>
        {[['expense', '💸 รายจ่าย'], ['income', '💵 รายรับ']].map(([val, label]) => (
          <button key={val} type="button" onClick={() => setType(val)}
            style={{ flex: 1, padding: '0.5rem', minHeight: 44, borderRadius: 10, border: type === val ? '2px solid var(--accent)' : '1px solid var(--border-strong)', background: type === val ? 'var(--accent-soft)' : 'var(--surface-muted)', color: 'var(--text-primary)', fontSize: '0.85rem', fontWeight: type === val ? 'bold' : 'normal', cursor: 'pointer' }}>
            {label}
          </button>
        ))}
      </div>
      <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.5rem', flexWrap: 'wrap' }}>
        <input type="number" inputMode="decimal" className="glass-input" value={amount} onChange={e => setAmount(e.target.value)} placeholder="จำนวนเงิน" autoFocus={isNew} style={{ flex: 1, minWidth: 100 }} />
        <div style={{ flex: 1, minWidth: 140 }}>
          <CategorySelect options={categories} value={category} onChange={setCategory} />
        </div>
      </div>
      <input className="glass-input" value={memo} onChange={e => setMemo(e.target.value)} placeholder="รายละเอียด (ไม่บังคับ)" style={{ width: '100%', marginBottom: '0.6rem' }} />
      <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'space-between' }}>
        {isNew ? <span /> : <button className="note-icon-btn" onClick={() => onDelete(expense)}>🗑️ ลบ</button>}
        <div style={{ display: 'flex', gap: '0.5rem' }}>
          <button className="glass-btn-outline" onClick={() => { draft.clear(); onCancel(); }}>ยกเลิก</button>
          <button className="glass-btn" onClick={save} disabled={saving || !valid}>{saving ? 'กำลังบันทึก...' : isNew ? '➕ เพิ่มรายการ' : '✅ บันทึก'}</button>
        </div>
      </div>
    </div>
  );
}

function ExpensesPageInner() {
  const [sortKey, pickSort, sortReady] = useSortPref('jarvis_expenses_sort', EXP_SORTS);
  const toast = useToast();
  const searchParams = useSearchParams();
  const [editingId, setEditingId] = useState(searchParams.get('id'));
  useEffect(() => { consumeDeepLinkId(); }, []);
  const [adding, setAdding] = useState(searchParams.get('new') === '1');
  const [filter, setFilter] = useState('all'); // all | expense | income
  const [exporting, setExporting] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);               // phone: the "⋯" menu

  // The entries come page by page, so the totals are counted by the server over ALL of them. An entry on its way out (deleted, still
  // undo-able) is still in those totals: `leaving` holds such rows, and they are taken off again when the totals are shown.
  const [totals, setTotals] = useState(null);
  const [leaving, setLeaving] = useState({});
  const list = usePagedList({
    path: '/api/expenses', field: 'expenses', scope: filter === 'all' ? '' : `type=${filter}`, sort: sortKey, enabled: sortReady,
    covers: (have, want) => have === want || have === '', keep: () => true,
    onPage: (d, first) => {
      if (first) setTotals(d.totals);
      setLeaving(prev => { const next = {}; for (const e of [...Object.values(prev), ...d.expenses]) if (pendingDeletes.has(String(e.id))) next[e.id] = e; return next; });
    },
  });
  const { items: expenses, mutate: setExpenses, error, refresh: load } = list;
  useRefreshOnReturn(load);

  // a link straight to an entry (?id=) that is not on the first page: fetch it by itself
  const wanted = useRef(editingId);
  useEffect(() => {
    const id = wanted.current;
    if (!id || !expenses) return;
    wanted.current = null;
    if (expenses.some(e => String(e.id) === String(id))) return;
    apiGet(`/api/expenses?ids=${encodeURIComponent(id)}`).then(d => { if (d.expenses?.length) setExpenses(prev => addNew(prev, d.expenses), false); }).catch(() => {});
  }, [expenses, setExpenses]);

  async function exportToSheet() {
    setExporting(true);
    try {
      const res = await fetch('/api/expenses/export-sheet', { method: 'POST' });
      const data = await res.json();
      if (data.url) {
        window.open(data.url, '_blank', 'noopener,noreferrer');
        toast.show(`✅ ส่งออก ${data.count} รายการไปที่ Google Sheets แล้วครับ`);
      } else if (data.error === 'not_connected' && data.connectUrl) {
        if (confirm('ต้องเชื่อมต่อ Google ก่อนถึงจะส่งออกได้ครับ ไปเชื่อมต่อตอนนี้เลยไหม?')) window.location.href = data.connectUrl;
      } else {
        toast.show('❌ ส่งออกไม่สำเร็จ ลองอีกครั้งครับ', { tone: 'error' });
      }
    } catch (e) {
      toast.show('❌ ส่งออกไม่สำเร็จ ลองอีกครั้งครับ', { tone: 'error' });
    } finally { setExporting(false); }
  }

  // Dropdown options = defaults + any custom category this user already
  // used (so a custom one stays selectable next time).
  const categoryOptions = (() => {
    const defaults = new Set(EXPENSE_CATEGORIES.map(c => c.key));
    const used = [...new Set([...(totals?.categories || []), ...(expenses || []).map(e => e.category)].filter(Boolean))].filter(cat => !defaults.has(cat));
    return [...EXPENSE_CATEGORIES, ...used.map(cat => ({ key: cat, label: `🏷️ ${cat}` }))];
  })();

  async function saveExpense(id, payload) {
    const isNew = !id;
    let res;
    try {
      res = await fetch(isNew ? '/api/expenses' : `/api/expenses/${id}`, {
        method: isNew ? 'POST' : 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      });
    } catch {
      toast.show('📶 ส่งไม่สำเร็จ (อินเทอร์เน็ตหลุด) ข้อมูลที่พิมพ์ยังอยู่ ลองกดบันทึกอีกครั้ง — ถ้าไม่แน่ใจ ดูในรายการก่อนว่าบันทึกไปแล้วหรือยัง', { tone: 'warn', duration: 7000 });
      return false;
    }
    if (!res.ok) {
      console.error('saveExpense failed:', await res.json().catch(() => ({})));
      toast.show(res.status === 401 ? '🔐 เซสชันหมดอายุ ข้อมูลที่พิมพ์ยังอยู่ — เข้าสู่ระบบใหม่แล้วเปิดฟอร์มเดิมจะกู้คืนให้' : isNew ? '❌ เพิ่มรายการไม่สำเร็จ' : '❌ บันทึกไม่สำเร็จ', { tone: 'error', duration: 6000 });
      return false;
    }
    toast.show(isNew ? '✅ เพิ่มรายการแล้วครับ' : '✅ บันทึกเรียบร้อยแล้วครับ');
    setEditingId(null); setAdding(false);
    load();
    return true;
  }

  function deleteExpense(exp) {
    toast.undoableDelete({
      id: exp.id,
      label: `ลบรายการ ${money(exp.amount)} บาทแล้ว`,
      remove: () => { setExpenses(prev => prev?.filter(x => x.id !== exp.id)); setLeaving(l => ({ ...l, [exp.id]: exp })); setEditingId(null); },
      commit: async () => {
        try {
          const res = await fetch(`/api/expenses/${exp.id}`, { method: 'DELETE', keepalive: true });
          if (!res.ok) throw new Error(String(res.status));
          setTotals(t => without(t, [exp]));                  // gone for good: off the totals themselves
          setLeaving(({ [exp.id]: _, ...rest }) => rest);
        } catch (e) { toast.show('❌ ลบไม่สำเร็จ', { tone: 'error' }); setLeaving(({ [exp.id]: _, ...rest }) => rest); load(); }
      },
      restore: () => { setLeaving(({ [exp.id]: _, ...rest }) => rest); setExpenses(prev => prev ? addNew(prev, [exp]) : prev); },
    });
  }

  // ---- derived numbers ----
  const rows = expenses || [];
  const { count, net, monthIn, monthOut } = without(totals, Object.values(leaving)) || { count: rows.length, net: 0, monthIn: 0, monthOut: 0 };
  const made = e => Date.parse(e.created_at) || 0, amt = e => parseFloat(e.amount) || 0;
  const by = { updated: (a, b) => stampOf(b) - stampOf(a), newest: (a, b) => made(b) - made(a), oldest: (a, b) => made(a) - made(b), big: (a, b) => amt(b) - amt(a), small: (a, b) => amt(a) - amt(b) }[sortKey] || ((a, b) => stampOf(b) - stampOf(a));
  const shown = [...(filter === 'all' ? rows : rows.filter(e => (e.type === 'income') === (filter === 'income')))].sort(by);
  const flat = !GROUPED_SORTS.includes(sortKey);
  const groups = [];
  if (flat) { if (shown.length) groups.push({ k: 'flat', label: null, items: shown }); }
  else for (const e of shown) {
    const k = dayKey(e.created_at);
    if (!groups.length || groups[groups.length - 1].k !== k) groups.push({ k, label: dayLabel(e.created_at), items: [] });
    groups[groups.length - 1].items.push(e);
  }

  return (
    <main className="page">
      <DashNav />
      <div className="page-head">
        <h1 className="page-title" style={{ marginBottom: 0 }}>💰 รายรับ-รายจ่าย</h1>
        <button type="button" className="glass-btn" onClick={() => { setEditingId(null); setAdding(true); }}>➕ เพิ่ม</button>
      </div>

      <ResumeDraft draftKey="expense:new" active={adding} onResume={() => setAdding(true)} label="มีรายการรายรับ-รายจ่ายที่พิมพ์ค้างไว้" />
      {error && <ErrorState onRetry={list.retry} />}
      {!error && expenses === null && <ListSkeleton />}

      {expenses && (
        <>
          <div className="glass-panel" style={{ textAlign: 'center', marginBottom: '0.8rem' }}>
            <div className="muted">ยอดสุทธิทั้งหมด</div>
            <div style={{ fontSize: '1.7rem', fontWeight: 700, color: net >= 0 ? 'var(--success)' : 'var(--danger)' }}>
              {net >= 0 ? '' : '-'}{money(Math.abs(net))} <span style={{ fontSize: '0.9rem', fontWeight: 600 }}>บาท</span>
            </div>
            <div className="summary-split">
              <div><span className="muted">เดือนนี้ รับ</span><b style={{ color: 'var(--success)' }}>+{money(monthIn)}</b></div>
              <div><span className="muted">เดือนนี้ จ่าย</span><b style={{ color: 'var(--danger)' }}>-{money(monthOut)}</b></div>
            </div>
          </div>

          <div className="chip-row">
            {[['all', 'ทั้งหมด'], ['expense', '💸 รายจ่าย'], ['income', '💵 รายรับ']].map(([k, l]) => (
              <button key={k} type="button" className={`chip${filter === k ? ' active' : ''}`} onClick={() => setFilter(k)}>{l}</button>
            ))}
            <button type="button" className="chip desk-only" onClick={exportToSheet} disabled={exporting} style={{ marginLeft: 'auto' }}>
              {exporting ? 'กำลังส่งออก...' : '📊 ส่งออก Sheets'}
            </button>
            <span className="phone-only" style={{ marginLeft: 'auto' }} />
            <SortSolo options={EXP_SORTS} value={sortKey} onChange={pickSort} />
            <button type="button" className="more-btn" aria-label="เมนู" title="เมนู" onClick={() => setMenuOpen(true)}>⋯</button>
            {menuOpen && (
              <ActionSheet title="รายรับ-รายจ่าย" onClose={() => setMenuOpen(false)} items={[
                { key: 'export', icon: exporting ? '⏳' : '📊', label: 'ส่งออก Sheets', disabled: exporting, onClick: exportToSheet },
              ]} />
            )}
          </div>

          {adding && <div style={{ marginBottom: '0.8rem' }}><ExpenseEditor key="new" expense={{}} categories={categoryOptions} onSave={saveExpense} onCancel={() => setAdding(false)} /></div>}
          {count === 0 && !adding && <div className="glass-card"><p className="muted" style={{ margin: 0 }}>ยังไม่มีรายการครับ กด ➕ เพิ่ม หรือพิมพ์บอก Jarvis ในแชท LINE ได้เลย</p></div>}

          {groups.map(g => (
            <section key={g.k} style={{ marginBottom: '0.9rem' }}>
              {g.label && <div className="group-label">{g.label}</div>}
              <div className="list-stack">
                {g.items.map(e => editingId === String(e.id)
                  ? <ExpenseEditor key={e.id} expense={e} categories={categoryOptions} onSave={saveExpense} onCancel={() => setEditingId(null)} onDelete={deleteExpense} />
                  : (
                    <div key={e.id} className="glass-card exp-row" onClick={() => { setAdding(false); setEditingId(String(e.id)); }}>
                      <span className="exp-icon">{catIcon(e.category, e.type)}</span>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="exp-memo">{e.memo || e.category || '-'}</div>
                        <div className="muted">{e.category}{' · '}{flat ? new Date(e.created_at).toLocaleDateString('th-TH', { day: 'numeric', month: 'short' }) + ' ' : ''}{new Date(e.created_at).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })}</div>
                      </div>
                      <div className="exp-amount" style={{ color: e.type === 'income' ? 'var(--success)' : 'var(--danger)' }}>
                        {e.type === 'income' ? '+' : '-'}{money(e.amount)}
                      </div>
                    </div>
                  ))}
              </div>
            </section>
          ))}
          <ScrollMore list={list} />
        </>
      )}
      {!adding && !editingId && <Fab onClick={() => { setEditingId(null); setAdding(true); }} label="เพิ่มรายการ" />}
    </main>
  );
}
