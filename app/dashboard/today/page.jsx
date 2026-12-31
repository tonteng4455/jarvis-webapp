'use client';
// app/dashboard/today/page.jsx — the landing page: what matters today
// (next appointments, open tasks, today's spending, recent notes) plus
// quick-add buttons and one search box across everything.

import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { DashNav } from '../_components';
import { apiGet, ErrorState, ListSkeleton, useRefreshOnReturn, useToast } from '../_ui';
import { DueChip } from '../_due';
import SetupChecklist from '../_setup';
import { useSpace } from '../_space';
import { readShare } from '../../../lib/sharePending';
import { sortTasks } from '../../../lib/taskDue';
import { TaskProgress, useProgressStyle } from '../_taskProgress';

const LINE_OA_URL = process.env.NEXT_PUBLIC_LINE_OA_URL || '';
const money = n => Number(n).toLocaleString('th-TH', { maximumFractionDigits: 2 });
const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

function greeting() {
  const h = new Date().getHours();
  return h < 5 ? 'ดึกแล้วนะครับ' : h < 12 ? 'สวัสดีตอนเช้า' : h < 17 ? 'สวัสดีตอนบ่าย' : h < 21 ? 'สวัสดีตอนเย็น' : 'สวัสดีตอนค่ำ';
}

function whenLabel(iso, endIso) {
  const d = new Date(iso), t = new Date(), tm = new Date(t); tm.setDate(t.getDate() + 1);
  let time = d.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
  const e = endIso ? new Date(endIso) : null;                                     // "10:00–11:30" when it ends later the same day
  if (e && e > d && sameDay(e, d)) time += `–${e.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })}`;
  if (sameDay(d, t)) return `วันนี้ ${time}`;
  if (sameDay(d, tm)) return `พรุ่งนี้ ${time}`;
  return `${d.toLocaleDateString('th-TH', { weekday: 'short', day: 'numeric', month: 'short' })} ${time}`;
}

function Card({ title, href, hrefLabel = 'ดูทั้งหมด', children }) {
  return (
    <section className="glass-card today-card">
      <div className="today-card-head">
        <h2>{title}</h2>
        {href && <Link href={href} className="today-link">{hrefLabel} ›</Link>}
      </div>
      {children}
    </section>
  );
}

export default function TodayPage() {
  const toast = useToast();
  const { space } = useSpace();
  const [data, setData] = useState(null);
  const [me, setMe] = useState(null);
  const [error, setError] = useState(false);
  const [q, setQ] = useState('');
  const [pstyle] = useProgressStyle();
  const [pendingShare, setPendingShare] = useState(false);   // text shared in from another app is waiting
  useEffect(() => { setPendingShare(!!readShare()); }, []);

  // Opening Today used to download every note, task, appointment, expense and file (hundreds of KB). It now loads only
  // what the cards show; the full lists are fetched once, the first time something is typed in the search box.
  const [full, setFull] = useState(false);
  const [searching, setSearching] = useState(false);
  const load = useCallback(async () => {
    setError(false); setFull(false);
    try {
      const d0 = new Date(); d0.setHours(0, 0, 0, 0);
      const [notes, tasks, cal, exp, meRes] = await Promise.all([
        apiGet('/api/notes?recent=3'), apiGet('/api/tasks?open=12'), apiGet('/api/calendar?past=false&limit=10'),
        apiGet(`/api/expenses?from=${encodeURIComponent(d0.toISOString())}`), apiGet('/api/me').catch(() => null),
      ]);
      setMe(meRes);
      setData({ notes: notes.notes, tasks: tasks.tasks, open: tasks.open ?? tasks.tasks.length, events: cal.events, expenses: exp.expenses, files: [] });
    } catch (e) { if (e.message !== 'unauthorized') setError(true); }
  }, []);
  const loadFull = useCallback(async () => {
    setSearching(true);
    try {
      // (notes, tasks and money are searched in the database — see hits — so those lists are never downloaded here)
      const [cal, files] = await Promise.all([apiGet('/api/calendar?past=false'), apiGet('/api/files')]);
      setData(d => d && ({ ...d, events: cal.events, files: files.files }));
      setFull(true);
    } catch (e) { if (e.message !== 'unauthorized') toast.show('❌ ค้นหาไม่สำเร็จ ลองอีกครั้ง', { tone: 'error' }); }
    setSearching(false);
  }, [toast]);
  useEffect(() => { load(); }, [load]);
  useRefreshOnReturn(load);
  useEffect(() => { if (q.trim() && data && !full && !searching) loadFull(); }, [q, data, full, searching, loadFull]);
  // notes, tasks, money: the database looks through their whole text and sends back the matches (light rows)
  const [hits, setHits] = useState({ q: '' });
  useEffect(() => {
    const t = q.trim();
    if (t.length < 2) { setHits(h => (h.q ? { q: '' } : h)); return undefined; }
    let live = true;
    const timer = setTimeout(async () => {
      const ask = (path, field) => apiGet(`${path}?q=${encodeURIComponent(t)}&limit=6`).then(d => d[field] || []).catch(() => []);      // (a failure is shown as "not found")
      const [notes, tasks, expenses] = await Promise.all([ask('/api/notes', 'notes'), ask('/api/tasks', 'tasks'), ask('/api/expenses', 'expenses')]);
      if (live) setHits({ q: t, notes, tasks, expenses });
    }, 300);
    return () => { live = false; clearTimeout(timer); };
  }, [q]);

  async function toggleTask(t) {
    setData(d => ({ ...d, open: d.open - 1, tasks: d.tasks.map(x => x.id === t.id ? { ...x, is_done: true } : x) }));      // (only open tasks are shown here; the server also ticks its open sub-checkboxes)
    const res = await fetch(`/api/tasks/${t.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ is_done: true }) }).catch(() => ({ ok: false }));
    if (!res.ok) { toast.show('❌ บันทึกไม่สำเร็จ', { tone: 'error' }); load(); }
    else if (openTasks.length <= 5 && data.open > openTasks.length) load();      // more are waiting than were fetched
  }

  const name = me?.displayName ? `, ${me.displayName}` : '';
  const query = q.trim().toLowerCase();

  // ---- search across everything ----
  let results = null;
  if (data && query) {
    const has = (...f) => f.some(x => String(x || '').toLowerCase().includes(query));
    results = {
      notes: (hits.q === q.trim() ? hits.notes : data.notes.filter(n => has(n.title, n.content))).slice(0, 6),
      tasks: (hits.q === q.trim() ? hits.tasks : data.tasks.filter(t => has(t.task_name, t.details))).slice(0, 6),
      events: data.events.filter(e => has(e.title, e.location, e.description)).slice(0, 6),
      expenses: (hits.q === q.trim() ? hits.expenses : data.expenses.filter(e => has(e.memo, e.category))).slice(0, 6),
      files: data.files.filter(f => has(f.file_name)).slice(0, 6),
    };
  }
  const resultCount = results ? Object.values(results).reduce((n, a) => n + a.length, 0) : 0;

  const now = new Date();
  const todaySpend = data ? data.expenses.filter(e => sameDay(new Date(e.created_at), now)) : [];
  const spent = todaySpend.filter(e => e.type !== 'income').reduce((s, e) => s + parseFloat(e.amount), 0);
  const earned = todaySpend.filter(e => e.type === 'income').reduce((s, e) => s + parseFloat(e.amount), 0);
  const openTasks = data ? sortTasks(data.tasks.filter(t => !t.is_done)) : [];
  const recentNotes = data ? [...data.notes].sort((a, b) => (b.pinned - a.pinned) || String(b.updated_at).localeCompare(String(a.updated_at))).slice(0, 3) : [];

  return (
    <main className="page">
      <DashNav />
      <h1 className="page-title" style={{ marginBottom: '0.2rem' }}>{greeting()}{name} 👋</h1>
      <p className="muted" style={{ marginBottom: '0.9rem' }}>
        {now.toLocaleDateString('th-TH', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
      </p>

      <input className="glass-input" type="search" placeholder="🔍 ค้นหาทุกอย่าง — โน้ต งาน นัดหมาย เงิน ไฟล์" value={q}
        onChange={e => setQ(e.target.value)} style={{ marginBottom: '0.8rem' }} />

      {!query && pendingShare && (
        <Link href="/dashboard/share" className="glass-card" style={{ display: 'flex', alignItems: 'center', gap: '0.7rem', textDecoration: 'none', marginBottom: '0.8rem', borderLeft: '3px solid var(--accent)' }}>
          <span style={{ fontSize: '1.4rem' }}>📥</span>
          <span style={{ flex: 1 }}><b>มีข้อความที่แชร์เข้ามารออยู่</b><br /><span className="muted">แตะเพื่อเก็บเป็นโน้ต งาน หรือนัดหมาย</span></span>
          <span className="today-link">เปิด ›</span>
        </Link>
      )}
      {!query && space !== 'group' && <SetupChecklist />}

      {!query && (
        <div className="quick-row">
          <Link href="/dashboard?new=1" className="quick-btn"><span>📝</span>จดโน้ต</Link>
          <Link href="/dashboard/tasks?new=1" className="quick-btn"><span>✅</span>เพิ่มงาน</Link>
          <Link href="/dashboard/calendar?new=1" className="quick-btn"><span>📅</span>เพิ่มนัด</Link>
          <Link href="/dashboard/expenses?new=1" className="quick-btn"><span>💰</span>บันทึกเงิน</Link>
        </div>
      )}

      {error && <ErrorState onRetry={() => { setData(null); load(); }} />}
      {!error && !data && <ListSkeleton rows={4} height={110} />}

      {results && (
        resultCount === 0
          ? <div className="glass-card"><p className="muted" style={{ margin: 0 }}>{full && (q.trim().length < 2 || hits.q === q.trim()) ? `ไม่พบ “${q.trim()}” ครับ` : 'กำลังค้นหา…'}</p></div>
          : (
            <div className="list-stack">
              {results.notes.length > 0 && <Card title="📝 โน้ต">{results.notes.map(n => <Link key={n.id} href={`/dashboard?id=${n.id}`} className="result-row"><b>{n.title || '(ไม่มีหัวข้อ)'}</b><span className="muted">{(n.content || '').slice(0, 60)}</span></Link>)}</Card>}
              {results.tasks.length > 0 && <Card title="✅ งาน">{results.tasks.map(t => <Link key={t.id} href={`/dashboard/tasks?id=${t.id}`} className="result-row"><b>{t.task_name}</b></Link>)}</Card>}
              {results.events.length > 0 && <Card title="📅 นัดหมาย">{results.events.map(e => <Link key={e.key || e.id} href={`/dashboard/calendar?id=${e.id}`} className="result-row"><b>{e.is_series ? '🔁 ' : ''}{e.title}</b><span className="muted">{whenLabel(e.start_time, e.end_time)}</span></Link>)}</Card>}
              {results.expenses.length > 0 && <Card title="💰 รายรับ-รายจ่าย">{results.expenses.map(e => <Link key={e.id} href={`/dashboard/expenses?id=${e.id}`} className="result-row"><b>{e.memo || e.category}</b><span className="muted">{e.type === 'income' ? '+' : '-'}{money(e.amount)} บาท</span></Link>)}</Card>}
              {results.files.length > 0 && <Card title="📁 ไฟล์">{results.files.map(f => <Link key={f.id} href="/dashboard/files" className="result-row"><b>{f.file_name}</b></Link>)}</Card>}
            </div>
          )
      )}

      {data && !query && (
        <div className="list-stack">
          <Card title="📅 นัดหมายถัดไป" href="/dashboard/calendar">
            {data.events.length === 0 && <p className="muted" style={{ margin: 0 }}>ไม่มีนัดหมายที่กำลังจะถึง</p>}
            {data.events.slice(0, 3).map(e => (
              <Link key={e.key || e.id} href={`/dashboard/calendar?id=${e.id}`} className="result-row">
                <b>{e.is_series ? '🔁 ' : ''}{e.title}</b><span className="muted">{whenLabel(e.start_time, e.end_time)}{e.location ? ` · 📍 ${e.location}` : ''}</span>
              </Link>
            ))}
          </Card>

          <Card title={`✅ งานที่ค้าง${data.open ? ` (${data.open})` : ''}`} href="/dashboard/tasks">
            {openTasks.length === 0 && <p className="muted" style={{ margin: 0 }}>ไม่มีงานค้าง 🎉</p>}
            {openTasks.slice(0, 5).map(t => (
              <div key={t.id} className="task-line">
                <input type="checkbox" className="big-check" aria-label={`ทำเสร็จแล้ว: ${t.task_name}`} checked={!!t.is_done} onChange={() => toggleTask(t)} />
                {/* only the box marks it done — the name opens the task's details */}
                <Link href={`/dashboard/tasks?id=${t.id}`} className="task-line-name" data-act="open-task">{t.task_name}</Link>
                {t.details && <TaskProgress task={t} variant={pstyle} />}
                {t.due_at && <DueChip task={t} />}
              </div>
            ))}
          </Card>

          <Card title="💰 วันนี้" href="/dashboard/expenses">
            <div className="summary-split" style={{ marginTop: 0 }}>
              <div><span className="muted">จ่าย</span><b style={{ color: 'var(--danger)' }}>-{money(spent)}</b></div>
              <div><span className="muted">รับ</span><b style={{ color: 'var(--success)' }}>+{money(earned)}</b></div>
            </div>
            {todaySpend.length === 0 && <p className="muted" style={{ margin: '0.5rem 0 0' }}>วันนี้ยังไม่มีรายการ</p>}
          </Card>

          <Card title="📝 โน้ตล่าสุด" href="/dashboard">
            {recentNotes.length === 0 && <p className="muted" style={{ margin: 0 }}>ยังไม่มีโน้ต</p>}
            {recentNotes.map(n => (
              <Link key={n.id} href={`/dashboard?id=${n.id}`} className="result-row">
                <b>{n.pinned ? '📌 ' : ''}{n.title || '(ไม่มีหัวข้อ)'}</b>
                <span className="muted" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{(n.content || '').replace(/\s+/g, ' ').slice(0, 70)}</span>
              </Link>
            ))}
          </Card>

          <Link href="/dashboard/guide" className="glass-card" style={{ display: 'flex', alignItems: 'center', gap: '0.7rem', textDecoration: 'none' }}>
            <span style={{ fontSize: '1.5rem' }}>📖</span>
            <span style={{ flex: 1 }}><b>คู่มือการใช้งาน</b><br /><span className="muted">ตัวอย่างคำสั่งที่พิมพ์ได้ และวิธีใช้ทุกฟีเจอร์</span></span>
            <span className="today-link">เปิด ›</span>
          </Link>

          {LINE_OA_URL && <a href={LINE_OA_URL} className="glass-btn" style={{ textAlign: 'center', textDecoration: 'none', padding: '0.8rem' }}>💬 เปิดแชท Jarvis ใน LINE</a>}
        </div>
      )}
    </main>
  );
}
