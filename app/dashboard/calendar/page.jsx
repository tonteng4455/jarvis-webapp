'use client';
// app/dashboard/calendar/page.jsx — appointments.
// Two views of the same data: a month grid (like Google Calendar —
// dots on days that have something, tap a day to see/add its events,
// swipe to change month) and the original upcoming/past list. Events
// can be created, edited and cancelled here; saving syncs to Google
// Calendar through the bot Worker (see /api/calendar).

import { useState, useEffect, useRef, useCallback, Suspense } from 'react';
import { BY_EDITED, BY_TITLE, SortSolo, useSortPref, stampOf, thCompare } from '../_sort';

const CAL_SORTS = [BY_EDITED, { key: 'date', icon: '📅', label: 'ตามวันที่นัด' }, BY_TITLE];
// list view only (the month grid is always by day). Rows with no stamp (Google-only events) come after the stamped ones, by date.
function orderEvents(list, key, past) {
  if (!list || (key === 'date' && !past)) return list;
  if (key === 'date') return [...list].sort((a, b) => Date.parse(b.start_time) - Date.parse(a.start_time));       // what is over: the latest first
  const stamped = e => !!(e.updated_at || e.created_at);
  const by = key === 'title' ? (a, b) => thCompare(a.title, b.title) : (a, b) => (Number(stamped(b)) - Number(stamped(a))) || (stampOf(b) - stampOf(a));
  return [...list].sort(by);
}
import { consumeDeepLinkId } from '../../../lib/deepLink';
import { useSearchParams } from 'next/navigation';
import { DashNav, formatDate } from '../_components';
import { ConvertToTaskSheet } from '../_taskEditor';
import { ConvertChooser, convertItem, eventToNotePayload } from '../_convert';
import { dueInputs } from '../../../lib/taskDue';
import { RepeatPicker, ScopeSheet, EMPTY_REPEAT, repeatPayload, repeatSummary } from '../_repeat';
import { parseRRule, spanTh, dateTh } from '../../../lib/recur';
import { ScrollMore, usePagedList } from '../_paged';
import { apiGet, DraftNote, ResumeDraft, ErrorState, Fab, ListSkeleton, useDraft, useRefreshOnReturn, useToast, withoutPending } from '../_ui';
import { AddedBy } from '../_space';
import { ActionSheet } from '../_actionSheet';

const kOf = e => e.key || e.id;   // a repeating appointment has one entry per date: same id, a key per date

const REMINDER_OPTIONS = [
  { value: '', label: '⚙️ ค่าเริ่มต้นของปฏิทิน' },
  { value: '-1', label: '🔕 ไม่เตือน' },
  { value: '10', label: '⏰ 10 นาทีก่อน' },
  { value: '30', label: '⏰ 30 นาทีก่อน' },
  { value: '60', label: '⏰ 1 ชม.ก่อน' },
  { value: '1440', label: '⏰ 1 วันก่อน' },
];

const WEEKDAYS = ['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'];
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const timeLabel = iso => { const d = new Date(iso); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
// when the appointment ends LATER THE SAME DAY: "11:30" (an all-day / multi-day / no-end appointment shows only its start)
const endTail = e => {
  if (!e.end_time || e.all_day) return '';
  const a = new Date(e.start_time), b = new Date(e.end_time);
  return b > a && ymd(a) === ymd(b) ? timeLabel(e.end_time) : '';
};
const timeRange = e => { const t = endTail(e); return t ? `${timeLabel(e.start_time)}–${t}` : timeLabel(e.start_time); };      // "10:00–11:30"
const whenFull = e => { const t = endTail(e); return t ? `${formatDate(e.start_time)}–${t}` : formatDate(e.start_time); };         // "16 ธ.ค. 2569 10:00–11:30"
const addMinutes = (hhmm, min) => {                              // "10:00" + 90 → "11:30"; '' when it passes midnight
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm || ''); if (!m) return '';
  const t = (+m[1]) * 60 + (+m[2]) + min;
  return t > 0 && t < 24 * 60 ? `${pad(Math.floor(t / 60))}:${pad(t % 60)}` : '';
};

function reminderLabel(minutes) {
  if (minutes === null || minutes === undefined) return null;
  if (minutes === -1) return '🔕 ไม่เตือน';
  if (minutes >= 1440 && minutes % 1440 === 0) return `⏰ เตือน ${minutes / 1440} วันก่อน`;
  if (minutes >= 60 && minutes % 60 === 0) return `⏰ เตือน ${minutes / 60} ชม.ก่อน`;
  return `⏰ เตือน ${minutes} นาทีก่อน`;
}

function splitDateTime(iso) {
  if (!iso) return { date: '', time: '' };
  const d = new Date(iso);
  return { date: ymd(d), time: `${pad(d.getHours())}:${pad(d.getMinutes())}` };
}

// The 5–6 week grid for a month, starting on the Sunday on/before the 1st.
function monthGrid(cursor) {
  const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
  const start = new Date(first); start.setDate(1 - first.getDay());
  const last = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0);
  const weeks = Math.ceil((first.getDay() + last.getDate()) / 7);
  const days = Array.from({ length: weeks * 7 }, (_, i) => { const d = new Date(start); d.setDate(start.getDate() + i); return d; });
  const end = new Date(start); end.setDate(start.getDate() + weeks * 7);
  return { days, start, end };
}

// ---- several Google calendars (own + shared ones, e.g. the work calendar shared into the personal account) ----
const calBy = (cals, id) => cals?.calendars?.find(c => c.id === id) || null;
const evCal = (cals, e) => calBy(cals, e.calendar_id || cals?.targetCalendarId);
const multi = cals => !!cals?.connected && (cals.calendars?.length || 0) > 1;

function CalTag({ cal }) {
  if (!cal) return null;
  return <span className="cal-tag" title={cal.name}><i style={{ background: cal.color || 'var(--accent)' }} />{cal.name}</span>;
}

// Which calendars the month/list views show, and which one NEW appointments (from LINE and from here) go to.
function CalendarSettings({ cals, onChange, busy }) {
  const shown = new Set(cals.displayCalendarIds);
  return (
    <div className="glass-panel" style={{ marginBottom: '0.8rem' }} aria-label="ตั้งค่าปฏิทิน">
      <div style={{ fontWeight: 700, marginBottom: '0.2rem' }}>🗂️ ปฏิทินของคุณ</div>
      <p className="muted" style={{ margin: '0 0 0.6rem' }}>ติ๊ก “แสดง” เพื่อดูนัดจากปฏิทินนั้นรวมในหน้านี้ และเลือก “นัดใหม่ไปที่นี่” เพื่อกำหนดว่านัดที่สร้างใหม่ (ทั้งจาก LINE และจากเว็บ) จะลงปฏิทินไหน</p>
      <div className="cal-set-head"><span /><span>แสดง</span><span>นัดใหม่ไปที่นี่</span></div>
      {cals.calendars.map(c => (
        <div key={c.id} className="cal-set-row">
          <span className="cal-set-name"><i style={{ background: c.color || 'var(--accent)' }} />{c.name}{c.primary ? ' ⭐' : ''}{!c.writable && <small className="muted"> · อ่านอย่างเดียว</small>}</span>
          <input type="checkbox" aria-label={`แสดง ${c.name}`} checked={shown.has(c.id)} disabled={busy || (shown.has(c.id) && shown.size === 1)}
            onChange={e => onChange({ displayCalendarIds: e.target.checked ? [...shown, c.id] : [...shown].filter(x => x !== c.id) })} />
          <input type="radio" name="cal-target" aria-label={`นัดใหม่ไปที่ ${c.name}`} checked={cals.targetCalendarId === c.id} disabled={busy || !c.writable}
            onChange={() => onChange({ targetCalendarId: c.id })} />
        </div>
      ))}
    </div>
  );
}

// Shown when only ONE Google calendar is connected: how to bring the work calendar in (Jarvis links one Google account, so
// the work calendar is shared INTO it). Dismissible; "ตรวจใหม่" re-reads the account's calendars.
const TIP_KEY = 'jarvis-work-cal-tip-hidden';
function WorkCalendarTip({ onRecheck, onHide, checking }) {
  return (
    <div className="glass-panel" style={{ marginBottom: '0.8rem' }} aria-label="วิธีเพิ่มปฏิทินที่ทำงาน">
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
        <div style={{ fontWeight: 700, flex: 1 }}>💼 มีปฏิทินที่ทำงานด้วยไหม? เพิ่มเข้า Jarvis ได้</div>
        <button type="button" className="note-icon-btn" aria-label="ซ่อนคำแนะนำ" onClick={onHide}>✕</button>
      </div>
      <p className="muted" style={{ margin: '0.3rem 0 0.5rem' }}>Jarvis ผูกบัญชี Google ได้บัญชีเดียว จึงใช้วิธี “แชร์ปฏิทินที่ทำงานเข้ามาในบัญชีที่ผูกไว้” (ใช้ได้แม้บัญชีที่ทำงานเป็น Gmail ธรรมดา) ทำครั้งเดียว:</p>
      <ol style={{ margin: '0 0 0.6rem', paddingLeft: '1.2rem', lineHeight: 1.7, fontSize: '0.9rem' }}>
        <li>เปิด <b>calendar.google.com</b> บนคอมพิวเตอร์ ล็อกอินบัญชีที่ทำงาน (แอปมือถือแชร์ปฏิทินไม่ได้)</li>
        <li>ชี้ที่ชื่อปฏิทินทางซ้าย กด <b>⋮ → การตั้งค่าและการแชร์</b></li>
        <li>ที่ “แชร์กับบุคคลหรือกลุ่มที่ระบุ” กด <b>เพิ่มบุคคลและกลุ่ม</b> ใส่อีเมลส่วนตัวที่ผูกกับ Jarvis</li>
        <li>ตั้งสิทธิ์ <b>“ทำการเปลี่ยนแปลงกับกิจกรรม”</b> (เลือกแค่ดูก็เห็นนัดได้ แต่สร้างนัดลงปฏิทินนั้นไม่ได้) แล้วกด ส่ง</li>
        <li>เปิดอีเมลส่วนตัว กดรับคำเชิญจากอีเมลของ Google</li>
        <li>กลับมาที่นี่ กด <b>ตรวจใหม่</b> — ปฏิทินที่ทำงานจะขึ้นให้เลือก</li>
      </ol>
      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
        <button type="button" className="glass-btn" disabled={checking} onClick={onRecheck}>{checking ? 'กำลังตรวจ…' : '🔄 ตรวจใหม่'}</button>
        <a className="glass-btn-outline" style={{ textDecoration: 'none' }} href="https://calendar.google.com" target="_blank" rel="noopener noreferrer">เปิด Google Calendar</a>
      </div>
      <p className="muted" style={{ margin: '0.5rem 0 0' }}>ถ้าที่ทำงานใช้ Google Workspace ของบริษัทแล้วแชร์ออกนอกองค์กรไม่ได้ ให้ถามผู้ดูแลระบบ</p>
    </div>
  );
}

function EventEditor({ event, cals, onSave, onCancel, onConvert, onExtend }) {
  const toast = useToast();
  const initial = splitDateTime(event.start_time);
  const [title, setTitle] = useState(event.title || '');
  const [date, setDate] = useState(initial.date);
  const [time, setTime] = useState(initial.time);
  // end time: shown as start + the appointment's length until the person touches it; only a touched value is sent (the server keeps the length otherwise)
  const [endTouched, setEndTouched] = useState(false);
  const [endTime, setEndTime] = useState(() => (endTail(event) || ''));
  const lengthMin = (() => { const a = Date.parse(event.start_time), b = Date.parse(event.end_time); return b > a ? Math.round((b - a) / 60000) : 60; })();
  const multiDay = !!event.end_time && !event.all_day && Date.parse(event.end_time) > Date.parse(event.start_time) && !endTail(event);   // ends on another day: this form cannot edit that
  const endShown = endTouched ? endTime : addMinutes(time, lengthMin);
  const [reminder, setReminder] = useState(event.reminder_minutes === null || event.reminder_minutes === undefined ? '' : String(event.reminder_minutes));
  const [location, setLocation] = useState(event.location || '');
  const [description, setDescription] = useState(event.description || '');
  const [saving, setSaving] = useState(false);
  const [repeat, setRepeat] = useState(EMPTY_REPEAT);
  const isNew = !event.id;
  const writable = (cals?.calendars || []).filter(c => c.writable);
  const originalCal = event.calendar_id || cals?.targetCalendarId || '';
  const [calendar, setCalendar] = useState(originalCal);

  // what is typed here survives a pause, an app switch, or the phone discarding the tab (see useDraft)
  const draft = useDraft(isNew ? 'event:new' : `event:${event.id}`, { title, date, time, endTime, endTouched, reminder, location, description, calendar, repeat },
    d => { if (d.repeat) setRepeat({ ...EMPTY_REPEAT, ...d.repeat }); setTitle(d.title ?? ''); setDate(d.date ?? ''); setTime(d.time ?? ''); if (d.endTouched) { setEndTouched(true); setEndTime(d.endTime ?? ''); } setReminder(d.reminder ?? ''); setLocation(d.location ?? ''); setDescription(d.description ?? ''); if (d.calendar) setCalendar(d.calendar); });

  const repeatBad = isNew && !!repeat.freq && !!repeatSummary(repeat, date)?.error;
  async function save() {
    if (!title.trim() || saving || repeatBad) return;
    setSaving(true);
    const start_time = date && time ? new Date(`${date}T${time}:00`).toISOString() : event.start_time;
    let end_time;
    if (endTouched && endTime && date) {
      end_time = new Date(`${date}T${endTime}:00`).toISOString();
      if (!(Date.parse(end_time) > Date.parse(start_time))) { toast.show('🙏 เวลาจบต้องหลังเวลาเริ่ม', { tone: 'error' }); setSaving(false); return; }
    }
    let ok = false;
    try { ok = await onSave(event.id, {
      title: title.trim(), start_time, ...(end_time ? { end_time } : {}), location: location || null, description: description || null,
      reminder_minutes: reminder === '' ? null : parseInt(reminder, 10),
      ...(multi(cals) && calendar && (isNew || calendar !== originalCal) ? { calendar_id: calendar } : {}),   // new: where it goes · existing: only when moved
      ...(isNew && repeat.freq ? { repeat: repeatPayload(repeat) } : {}),
    }, event); } finally { setSaving(false); }
    if (ok) draft.clear();
  }

  return (
    <div className="glass-panel">
      <DraftNote show={draft.restored} />
      <div style={{ marginBottom: '0.6rem' }}>
        <label className="muted" style={{ display: 'block', marginBottom: '0.25rem' }}>หัวเรื่อง</label>
        <input className="glass-input" value={title} onChange={e => setTitle(e.target.value)} autoFocus={isNew} placeholder="เช่น ประชุมทีม" />
      </div>
      <div style={{ display: 'flex', gap: '0.6rem', marginBottom: '0.6rem', flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 140 }}>
          <label className="muted" style={{ display: 'block', marginBottom: '0.25rem' }}>วันที่</label>
          <input type="date" className="glass-input" value={date} onChange={e => setDate(e.target.value)} />
        </div>
        <div style={{ flex: 1, minWidth: 110 }}>
          <label className="muted" style={{ display: 'block', marginBottom: '0.25rem' }}>เวลาเริ่ม</label>
          <input type="time" className="glass-input" value={time} onChange={e => setTime(e.target.value)} />
        </div>
        <div style={{ flex: 1, minWidth: 110 }}>
          <label className="muted" style={{ display: 'block', marginBottom: '0.25rem' }}>เวลาจบ</label>
          {multiDay
            ? <div className="muted" style={{ paddingTop: '0.55rem' }} title="นัดนี้ข้ามวัน">ข้ามวัน ({formatDate(event.end_time)})</div>
            : <input type="time" className="glass-input" data-act="end-time" value={endShown} onChange={e => { setEndTouched(true); setEndTime(e.target.value); }} />}
        </div>
      </div>
      {isNew && <RepeatPicker value={repeat} onChange={setRepeat} date={date} />}
      {event.is_series && (
        <div className="muted" style={{ marginBottom: '0.6rem' }} role="note">
          🔁 นัดนี้ซ้ำ: {event.series_text} — ตอนบันทึกจะถามว่าแก้เฉพาะครั้งนี้ / ครั้งนี้เป็นต้นไป / ทั้งชุด
          {onExtend && parseRRule(event.recurrence_rule)?.until && (
            <div style={{ marginTop: '0.4rem' }}><button type="button" className="glass-btn-outline" data-act="extend" onClick={() => onExtend(event)}>➕ ต่ออายุอีก {spanTh(parseRRule(event.recurrence_rule).freq)} (ตอนนี้ถึง {dateTh(parseRRule(event.recurrence_rule).until)})</button></div>
          )}
        </div>
      )}
      {multi(cals) && writable.length > 1 && !event.is_series && (
        <div style={{ marginBottom: '0.6rem' }}>
          <label className="muted" style={{ display: 'block', marginBottom: '0.25rem' }}>ปฏิทิน{!isNew && ' (เปลี่ยนเพื่อย้ายนัดนี้)'}</label>
          <select className="glass-input" value={calendar} onChange={e => setCalendar(e.target.value)}>
            {writable.map(c => <option key={c.id} value={c.id}>{c.primary ? '⭐ ' : '🗂️ '}{c.name}</option>)}
            {calendar && !writable.some(c => c.id === calendar) && <option value={calendar}>{calBy(cals, calendar)?.name || calendar} (อ่านอย่างเดียว)</option>}
          </select>
        </div>
      )}
      <div style={{ marginBottom: '0.6rem' }}>
        <label className="muted" style={{ display: 'block', marginBottom: '0.25rem' }}>การแจ้งเตือน</label>
        <select className="glass-input" value={reminder} onChange={e => setReminder(e.target.value)}>
          {REMINDER_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </div>
      <div style={{ marginBottom: '0.6rem' }}>
        <label className="muted" style={{ display: 'block', marginBottom: '0.25rem' }}>สถานที่</label>
        <input className="glass-input" value={location} onChange={e => setLocation(e.target.value)} placeholder="ไม่บังคับ" />
      </div>
      <div style={{ marginBottom: '0.8rem' }}>
        <label className="muted" style={{ display: 'block', marginBottom: '0.25rem' }}>รายละเอียด</label>
        <textarea className="glass-input" rows={3} maxLength={8000} value={description} onChange={e => setDescription(e.target.value)} placeholder="ไม่บังคับ" style={{ resize: 'vertical' }} />
      </div>
      <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
        {!isNew && onConvert && !event.is_series && <button className="glass-btn-outline" style={{ marginRight: 'auto' }} onClick={() => onConvert(event)}>🔄 เปลี่ยนเป็น…</button>}
        <button className="glass-btn-outline" onClick={() => { draft.clear(); onCancel(); }}>ยกเลิก</button>
        <button className="glass-btn" onClick={save} disabled={saving || !title.trim() || repeatBad}>{saving ? 'กำลังบันทึก...' : isNew ? '➕ เพิ่มนัดหมาย' : '✅ บันทึก'}</button>
      </div>
    </div>
  );
}

function EventCard({ e, cals, onEdit, onCancel, onConvert, showDate }) {
  const [menuOpen, setMenuOpen] = useState(false);               // phone: the "⋯" menu
  if (e.external) {
    return (
      <div className="glass-card" style={{ borderLeft: `3px solid ${evCal(cals, e)?.color || 'var(--border-strong)'}` }}>
        <div style={{ fontWeight: 'bold', fontSize: '0.95rem' }}>{e.title}</div>
        <div style={{ fontSize: '0.8rem', marginTop: '0.2rem' }}>{e.all_day ? `${showDate ? formatDate(e.start_time) + ' · ' : ''}ทั้งวัน` : (showDate ? whenFull(e) : `🕐 ${timeRange(e)}`)}</div>
        {e.location && <div className="muted">📍 {e.location}</div>}
        <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.4rem', flexWrap: 'wrap', alignItems: 'center' }}>
          <CalTag cal={evCal(cals, e)} />
          <span className="muted">อยู่ใน Google Calendar เท่านั้น (ดูอย่างเดียว)</span>
          {e.htmlLink && <a className="note-icon-btn" style={{ marginLeft: 'auto', textDecoration: 'none' }} href={e.htmlLink} target="_blank" rel="noopener noreferrer">🔗 เปิดใน Google</a>}
        </div>
      </div>
    );
  }
  return (
    <div className="glass-card" style={{ opacity: e.status === 'pending' ? 0.7 : 1, cursor: 'pointer' }} onClick={() => onEdit(kOf(e))}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.4rem' }}>
        <div style={{ flex: 1, minWidth: 0, fontWeight: 'bold', fontSize: '0.95rem' }}>{e.is_series ? '🔁 ' : ''}{e.title} <AddedBy item={e} /></div>
        <button type="button" className="more-btn" aria-label="เมนูนัดหมาย" title="เมนู" onClick={ev => { ev.stopPropagation(); setMenuOpen(true); }}>⋯</button>
      </div>
      {menuOpen && (
        <ActionSheet title={e.title} onClose={() => setMenuOpen(false)} items={[
          { key: 'edit', icon: '✏️', label: 'แก้ไข', onClick: () => onEdit(kOf(e)) },
          !e.is_series && { key: 'convert', icon: '🔄', label: 'เปลี่ยนเป็น…', onClick: () => onConvert(e) },
          { key: 'cancel', icon: '🗑️', label: 'ยกเลิกนัด', danger: true, onClick: () => onCancel(e) },
        ]} />
      )}
      <div style={{ fontSize: '0.8rem', color: 'var(--text-primary)', marginTop: '0.2rem' }}>
        {showDate ? whenFull(e) : `🕐 ${timeRange(e)}`}
      </div>
      {e.is_series && <div className="muted">🔁 {e.series_text}</div>}
      {e.location && <div className="muted">📍 {e.location}</div>}
      {e.description && <div className="muted" style={{ whiteSpace: 'pre-wrap' }}>{e.description}</div>}
      <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.4rem', flexWrap: 'wrap', alignItems: 'center' }}>
        {e.status === 'pending' && <span className="muted">⏳ รอยืนยัน</span>}
        {reminderLabel(e.reminder_minutes) && <span className="muted">{reminderLabel(e.reminder_minutes)}</span>}
        {multi(cals) && <CalTag cal={evCal(cals, e)} />}
        {e.google_event_id && <span className="muted">🔗 ซิงก์ Google Calendar แล้ว</span>}
        {!e.is_series && <button className="note-icon-btn desk-only" style={{ marginLeft: 'auto' }}
          onClick={(ev) => { ev.stopPropagation(); onConvert(e); }}>🔄 เปลี่ยนเป็น…</button>}
        <button className="note-icon-btn desk-only" style={e.is_series ? { marginLeft: 'auto' } : undefined}
          onClick={(ev) => { ev.stopPropagation(); onCancel(e); }}>🗑️ ยกเลิก</button>
      </div>
    </div>
  );
}

export default function CalendarPage() {
  return (
    <Suspense fallback={<main className="page"><ListSkeleton /></main>}>
      <CalendarPageInner />
    </Suspense>
  );
}

function CalendarPageInner() {
  const toast = useToast();
  const searchParams = useSearchParams();
  const deepLinkId = useRef(searchParams.get('id')).current;          // what the link asked for at load time (the address itself is cleaned below)
  useEffect(() => { if (deepLinkId) consumeDeepLinkId(); }, [deepLinkId]);
  const wantsNew = searchParams.get('new') === '1';

  const today = new Date();
  const [view, setView] = useState(deepLinkId ? 'list' : 'month'); // 'month' | 'list'
  const [cursor, setCursor] = useState(new Date(today.getFullYear(), today.getMonth(), 1));
  const [selected, setSelected] = useState(ymd(today));
  const [coming, setComing] = useState(null);
  const [comingError, setError] = useState(false);
  const [editingId, setEditingId] = useState(deepLinkId || null);
  const [creating, setCreating] = useState(wantsNew);
  const [showPast, setShowPast] = useState(false);
  const [listMenu, setListMenu] = useState(false);              // phone: the "⋯" menu of the list view
  const [sortKey, pickSort, sortReady] = useSortPref('jarvis_calendar_sort', CAL_SORTS);
  // "ที่ผ่านมาแล้ว" grows for ever, so it comes page by page as the person scrolls; the month and what is ahead come whole
  const isPast = view === 'list' && showPast;
  const past = usePagedList({ path: '/api/calendar', field: 'events', scope: 'past=true', sort: sortKey, enabled: isPast && sortReady, keyOf: kOf, covers: () => false });
  const events = isPast ? past.items : coming, setEvents = isPast ? past.mutate : setComing, error = isPast ? past.error : comingError;
  const [cals, setCals] = useState(null);          // { connected, calendars, targetCalendarId, displayCalendarIds }
  const [showCals, setShowCals] = useState(false);
  const [calsBusy, setCalsBusy] = useState(false);
  const [tipHidden, setTipHidden] = useState(true);   // true until localStorage says otherwise (no flash)
  const [rechecking, setRechecking] = useState(false);
  useEffect(() => { try { setTipHidden(localStorage.getItem(TIP_KEY) === '1'); } catch { setTipHidden(false); } }, []);
  const [convert, setConvert] = useState(null);   // { ev, to: null | 'task' } — the "เปลี่ยนเป็น…" flow
  const [scopeAsk, setScopeAsk] = useState(null);   // { title, verb, resolve } — "which dates?" for a repeating appointment
  const askScope = (title, verb) => new Promise(resolve => setScopeAsk({ title, verb, resolve }));
  const touch = useRef(null);

  // Remember the user's preferred view across visits.
  useEffect(() => {
    if (deepLinkId) return;
    try { const v = localStorage.getItem('jarvis-cal-view'); if (v === 'list' || v === 'month') setView(v); } catch (e) { /* ignore */ }
  }, [deepLinkId]);
  function chooseView(v) { setView(v); setEditingId(null); setCreating(false); try { localStorage.setItem('jarvis-cal-view', v); } catch (e) { /* ignore */ } }

  const { refresh: refreshPast } = past;
  const load = useCallback(async () => {
    if (isPast) return refreshPast();
    setError(false);
    try {
      let url;
      if (view === 'month') {
        const { start, end } = monthGrid(cursor);
        url = `/api/calendar?from=${encodeURIComponent(start.toISOString())}&to=${encodeURIComponent(end.toISOString())}&include=google`;
      } else {
        url = '/api/calendar?past=false&include=google';
      }
      const data = await apiGet(url);
      setComing(withoutPending(data.events));
    } catch (e) {
      if (e.message !== 'unauthorized') setError(true);
    }
  }, [view, cursor, isPast, refreshPast]);

  useEffect(() => { if (!isPast) { setComing(null); load(); } }, [load, isPast]);          // (the past list starts itself)
  useRefreshOnReturn(load);
  useEffect(() => { apiGet('/api/calendar/calendars').then(setCals).catch(() => {}); }, []);

  async function recheckCalendars() {
    setRechecking(true);
    try {
      const fresh = await apiGet('/api/calendar/calendars');
      setCals(fresh);
      if (fresh.calendars?.length > 1) { setShowCals(true); toast.show(`✅ เจอ ${fresh.calendars.length} ปฏิทินแล้ว เลือกที่จะแสดง/ปลายทางนัดใหม่ได้เลย`); }
      else toast.show('ยังเห็นปฏิทินเดียว ลองรอ 1–2 นาทีและกดรับคำเชิญในอีเมลส่วนตัว แล้วตรวจใหม่', { tone: 'warn', duration: 6000 });
    } catch { toast.show('❌ ตรวจปฏิทินไม่สำเร็จ ลองอีกครั้ง', { tone: 'error' }); }
    setRechecking(false);
  }
  function hideTip() { setTipHidden(true); try { localStorage.setItem(TIP_KEY, '1'); } catch {} }

  async function changeCalendarSettings(patch) {
    setCalsBusy(true);
    const res = await fetch('/api/calendar/calendars', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) });
    const data = await res.json().catch(() => ({}));
    setCalsBusy(false);
    if (!res.ok) { toast.show(data.error === 'not_writable' ? '❌ ปฏิทินนี้เขียนไม่ได้ (อ่านอย่างเดียว) เลือกเป็นปลายทางไม่ได้' : data.error === 'need_one_calendar' ? '❌ ต้องแสดงอย่างน้อย 1 ปฏิทิน' : '❌ บันทึกการตั้งค่าไม่สำเร็จ', { tone: 'error' }); return; }
    setCals(prev => ({ ...prev, targetCalendarId: data.targetCalendarId, displayCalendarIds: data.displayCalendarIds }));
    if (patch.targetCalendarId) toast.show(`✅ นัดใหม่จะไปที่ปฏิทิน “${calBy(cals, patch.targetCalendarId)?.name || ''}”`);
    if (patch.displayCalendarIds) { setEvents(null); load(); }
  }

  // → true when saved (the editor closes and its draft is dropped), false when not (the editor stays open with everything typed)
  async function saveEvent(id, patch, src) {
    const isNew = !id;
    if (src?.is_series) {                                 // a repeating appointment: which dates does the change apply to?
      const scope = await askScope(src.title, 'แก้ไข');
      if (!scope) return false;
      patch = { ...patch, scope, occ: src.occ_date };
    }
    let res;
    try {
      res = await fetch(isNew ? '/api/calendar' : `/api/calendar/${id}`, {
        method: isNew ? 'POST' : 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
      });
    } catch {
      toast.show('📶 ส่งไม่สำเร็จ (อินเทอร์เน็ตหลุด) ข้อมูลที่พิมพ์ยังอยู่ ลองกดบันทึกอีกครั้ง — ถ้าไม่แน่ใจ ดูในรายการก่อนว่าบันทึกไปแล้วหรือยัง', { tone: 'warn', duration: 7000 });
      return false;
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      console.error('saveEvent failed:', data);
      toast.show(res.status === 401 ? '🔐 เซสชันหมดอายุ ข้อมูลที่พิมพ์ยังอยู่ — เข้าสู่ระบบใหม่แล้วเปิดฟอร์มเดิมจะกู้คืนให้'
        : data.error === 'recurrence_not_ready' ? '❌ ยังตั้งนัดซ้ำไม่ได้ — ต้องรันไฟล์ event_recurrence.sql ใน Supabase ก่อน (ดูคู่มือ)'
        : data.error === 'multi_day' ? '🙏 นัดนี้ซ้ำหลายวัน เปลี่ยน “วัน” ของทั้งชุด/ครั้งนี้เป็นต้นไปไม่ได้ (เปลี่ยนเวลาได้) เลือก “เฉพาะครั้งนี้”' : isNew ? '❌ เพิ่มนัดหมายไม่สำเร็จ' : '❌ บันทึกไม่สำเร็จ', { tone: 'error', duration: 6000 });
      return false;
    }
    if (data.moveError) {
      toast.show('⚠️ บันทึกแล้ว แต่ย้ายไปปฏิทินนั้นไม่ได้ (อาจไม่มีสิทธิ์เขียน) นัดยังอยู่ที่ปฏิทินเดิม', { tone: 'warn', duration: 7000 });
    } else if (data.moved) {
      toast.show(`✅ ย้ายไปปฏิทิน “${calBy(cals, data.event?.calendar_id)?.name || ''}” แล้ว`);
    } else if (data.syncResult?.synced === false || data.syncResult?.ok === false) {
      // Show the ACTUAL reason: "not_configured" = webapp is missing
      // WORKER_URL/INTERNAL_API_SECRET, a number = the Worker rejected
      // the request, anything else is Google's own error.
      toast.show(`⚠️ บันทึกแล้ว แต่ sync ไป Google ไม่สำเร็จ: ${data.syncResult?.error || 'unknown'}`, { tone: 'warn', duration: 6000 });
    } else {
      toast.show(isNew ? '✅ เพิ่มนัดหมายและ sync ไป Google แล้ว' : '✅ บันทึกและ sync ไป Google แล้ว');
    }
    if (isNew && data.event?.start_time) {
      const d = new Date(data.event.start_time);
      setSelected(ymd(d));
      setCursor(new Date(d.getFullYear(), d.getMonth(), 1));
    }
    setEditingId(null);
    setCreating(false);
    load();
    return true;
  }

  async function extendSeries(ev) {
    try {
      const res = await fetch(`/api/calendar/${ev.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ extend: true }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { toast.show(data.error === 'has_count' ? '🙏 นัดนี้กำหนดเป็นจำนวนครั้ง ต่ออายุไม่ได้' : '❌ ต่ออายุไม่สำเร็จ', { tone: 'error' }); return; }
      toast.show(`✅ ต่ออายุแล้ว — ซ้ำถึง ${dateTh(data.until)}`);
      setEditingId(null); load();
    } catch { toast.show('📶 ต่ออายุไม่สำเร็จ (อินเทอร์เน็ตหลุด)', { tone: 'warn' }); }
  }

  async function cancelEvent(ev) {
    let scope = null;
    if (ev.is_series) { scope = await askScope(ev.title, 'ยกเลิก'); if (!scope) return; }
    // which entries on screen go with it: this date · this date on · every date of the series
    const goes = x => !ev.is_series ? x.id === ev.id : x.id === ev.id && (scope === 'all' || (scope === 'one' ? x.occ_date === ev.occ_date : x.occ_date >= ev.occ_date));
    const gone = (events || []).filter(goes);   // what leaves the screen (taken now, outside the state updater, so a double call cannot collect it twice)
    toast.undoableDelete({
      id: kOf(ev),
      label: ev.is_series ? `ยกเลิกนัดซ้ำ “${ev.title}” ${scope === 'one' ? 'ครั้งนี้' : scope === 'all' ? 'ทั้งชุด' : 'ครั้งนี้เป็นต้นไป'} แล้ว` : `ยกเลิกนัด “${ev.title}” แล้ว`,
      remove: () => { setEvents(prev => prev?.filter(x => !goes(x))); setEditingId(null); },
      commit: async () => {
        try {
          const res = await fetch(ev.is_series ? `/api/calendar/${ev.id}?scope=${scope}&occ=${ev.occ_date}` : `/api/calendar/${ev.id}`, { method: 'DELETE', keepalive: true });
          if (!res.ok) throw new Error(String(res.status));
        } catch (e) {
          console.error('cancelEvent failed:', e);
          toast.show('❌ ยกเลิกนัดหมายไม่สำเร็จ', { tone: 'error' });
          load();
        }
      },
      restore: () => setEvents(prev => prev ? [...prev, ...(gone.length ? gone : [ev])].sort((a, b) => a.start_time.localeCompare(b.start_time)) : prev),
    });
  }

  // Appointment → task / note: create the new item, then cancel the appointment (also from Google Calendar)
  // with the usual 6-second undo — undoing brings the appointment back AND removes what was just created.
  function convertEvent(ev, toKind, payload, title) {
    return convertItem({
      toast, fromKind: 'event', toKind, item: ev, title, payload,
      removeLocal: () => { setEvents(prev => prev?.filter(x => x.id !== ev.id)); setEditingId(null); },
      restoreLocal: () => setEvents(prev => prev ? [...prev, ev].sort((a, b) => a.start_time.localeCompare(b.start_time)) : prev),
      reload: load,
    });
  }
  const eventAsTask = ev => ({
    name: ev.title || '',
    details: [ev.location && `📍 ${ev.location}`, ev.description].filter(Boolean).join('\n'),
  });

  function shiftMonth(delta) {
    setCursor(c => new Date(c.getFullYear(), c.getMonth() + delta, 1));
    setEditingId(null); setCreating(false);
  }
  function goToday() {
    const t = new Date();
    setCursor(new Date(t.getFullYear(), t.getMonth(), 1)); setSelected(ymd(t));
  }

  // ---- month view ----
  const { days } = monthGrid(cursor);
  const byDay = {};
  for (const e of events || []) (byDay[ymd(new Date(e.start_time))] ||= []).push(e);
  const todayKey = ymd(today);
  const dayEvents = byDay[selected] || [];
  const selectedDate = new Date(`${selected}T00:00:00`);
  const monthTitle = cursor.toLocaleDateString('th-TH', { month: 'long', year: 'numeric' });
  const selectedTitle = selectedDate.toLocaleDateString('th-TH', { weekday: 'long', day: 'numeric', month: 'long' });

  function onTouchStart(e) { const t = e.touches[0]; touch.current = { x: t.clientX, y: t.clientY }; }
  function onTouchEnd(e) {
    if (!touch.current) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - touch.current.x, dy = t.clientY - touch.current.y;
    touch.current = null;
    if (Math.abs(dx) > 60 && Math.abs(dy) < 40) shiftMonth(dx < 0 ? 1 : -1);
  }

  function startCreate() {
    setEditingId(null);
    const base = view === 'month' ? new Date(`${selected}T09:00:00`) : (() => { const d = new Date(); d.setHours(d.getHours() + 1, 0, 0, 0); return d; })();
    setCreating({ start_time: base.toISOString() });
  }
  const createDraft = creating === true ? { start_time: new Date(`${selected}T09:00:00`).toISOString() } : creating;

  return (
    <main className="page page-wide">
      <DashNav />
      <div className="page-head">
        <h1 className="page-title" style={{ marginBottom: 0 }}>📅 นัดหมาย</h1>
        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
        {multi(cals) && <button type="button" className="glass-btn-outline" style={{ padding: '0.4rem 0.8rem', fontSize: '0.8rem' }} aria-expanded={showCals} onClick={() => setShowCals(v => !v)}>🗂️ ปฏิทิน ({cals.displayCalendarIds.length}/{cals.calendars.length})</button>}
        <div className="seg">
          <button type="button" className={view === 'month' ? 'active' : ''} onClick={() => chooseView('month')}>🗓️ เดือน</button>
          <button type="button" className={view === 'list' ? 'active' : ''} onClick={() => chooseView('list')}>📋 รายการ</button>
        </div>
        </div>
      </div>

      {cals?.connected && cals.calendars?.length === 1 && !tipHidden && <WorkCalendarTip onRecheck={recheckCalendars} onHide={hideTip} checking={rechecking} />}

      {showCals && multi(cals) && <CalendarSettings cals={cals} onChange={changeCalendarSettings} busy={calsBusy} />}

      <ResumeDraft draftKey="event:new" active={!!creating} onResume={startCreate} label="มีนัดหมายที่พิมพ์ค้างไว้" />
      {error && <ErrorState onRetry={isPast ? past.retry : () => { setEvents(null); load(); }} />}

      {!error && view === 'month' && (
        <>
          <div className="cal-head">
            <button type="button" className="cal-nav-btn" onClick={() => shiftMonth(-1)} aria-label="เดือนก่อนหน้า">‹</button>
            <div className="cal-title">{monthTitle}</div>
            <button type="button" className="cal-nav-btn" onClick={() => shiftMonth(1)} aria-label="เดือนถัดไป">›</button>
            <button type="button" className="glass-btn-outline cal-today-btn" onClick={goToday}>วันนี้</button>
          </div>
          <div className="glass-card cal-card" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
            <div className="cal-grid cal-weekdays">{WEEKDAYS.map((w, i) => <div key={w} className={i === 0 ? 'sun' : ''}>{w}</div>)}</div>
            <div className="cal-grid" style={{ opacity: events === null ? 0.5 : 1, transition: 'opacity .15s' }}>
              {days.map(d => {
                const key = ymd(d);
                const list = byDay[key] || [];
                const cls = ['cal-day', d.getMonth() !== cursor.getMonth() && 'other', key === todayKey && 'today', key === selected && 'selected'].filter(Boolean).join(' ');
                return (
                  <button type="button" key={key} className={cls} onClick={() => { setSelected(key); setEditingId(null); setCreating(false); }}
                    aria-label={`${d.toLocaleDateString('th-TH', { day: 'numeric', month: 'long' })}${list.length ? ` มี ${list.length} นัด` : ''}`}>
                    <span className="cal-num">{d.getDate()}</span>
                    <span className="cal-dots">{list.slice(0, 3).map(e => <i key={kOf(e)} className={e.status === 'pending' ? 'pending' : ''} style={multi(cals) && evCal(cals, e)?.color ? { background: evCal(cals, e).color } : undefined} />)}</span>
                    {list.slice(0, 2).map(e => <span key={kOf(e)} className="cal-chip" style={multi(cals) && evCal(cals, e)?.color ? { boxShadow: `inset 3px 0 0 ${evCal(cals, e).color}` } : undefined}>{e.is_series ? '🔁 ' : ''}{e.title}</span>)}
                    {list.length > 2 && <span className="cal-more">+{list.length - 2}</span>}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="page-head" style={{ marginTop: '1rem' }}>
            <h2 className="cal-day-title">{selectedTitle}{selected === todayKey ? ' · วันนี้' : ''}</h2>
            <button type="button" className="glass-btn" onClick={startCreate}>➕ เพิ่มนัด</button>
          </div>
          {creating && <div style={{ marginBottom: '0.6rem' }}><EventEditor key="new" cals={cals} event={createDraft} onSave={saveEvent} onCancel={() => setCreating(false)} /></div>}
          {events === null && !creating && <ListSkeleton rows={2} height={72} />}
          {events && dayEvents.length === 0 && !creating && <div className="glass-card"><p className="muted" style={{ margin: 0 }}>ไม่มีนัดหมายในวันนี้ครับ</p></div>}
          <div className="list-stack">
            {dayEvents.map(e => editingId === kOf(e)
              ? <EventEditor key={kOf(e)} cals={cals} event={e} onSave={saveEvent} onCancel={() => setEditingId(null)} onConvert={ev => setConvert({ ev, to: null })} onExtend={extendSeries} />
              : <EventCard key={kOf(e)} cals={cals} e={e} onEdit={setEditingId} onCancel={cancelEvent} onConvert={ev => setConvert({ ev, to: null })} />)}
          </div>
        </>
      )}

      {!error && view === 'list' && (
        <>
          <div className="page-head">
            <h2 className="cal-day-title">{showPast ? 'ที่ผ่านมาแล้ว' : 'ที่กำลังจะถึง'}</h2>
            <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
              <SortSolo options={CAL_SORTS} value={sortKey} onChange={pickSort} />
              <button className="glass-btn-outline desk-only" onClick={() => { setShowPast(v => !v); setEditingId(null); }}>
                {showPast ? '⬅️ ดูที่จะถึง' : '🕘 ดูที่ผ่านมาแล้ว'}
              </button>
              <button type="button" className="glass-btn desk-only" onClick={startCreate}>➕ เพิ่ม</button>
              <button type="button" className="more-btn" aria-label="เมนู" title="เมนู" onClick={() => setListMenu(true)}>⋯</button>
            </div>
          </div>
          {listMenu && (
            <ActionSheet title="นัดหมาย" onClose={() => setListMenu(false)} items={[
              { key: 'add', icon: '➕', label: 'เพิ่มนัด', onClick: startCreate },
              { key: 'past', icon: showPast ? '⬅️' : '🕘', label: showPast ? 'ดูที่จะถึง' : 'ดูที่ผ่านมาแล้ว', onClick: () => { setShowPast(v => !v); setEditingId(null); } },
            ]} />
          )}
          {creating && <div style={{ marginBottom: '0.6rem' }}><EventEditor key="new" cals={cals} event={createDraft} onSave={saveEvent} onCancel={() => setCreating(false)} /></div>}
          {events === null && <ListSkeleton />}
          {events?.length === 0 && <div className="glass-card"><p className="muted" style={{ margin: 0 }}>{showPast ? 'ยังไม่มีนัดหมายที่ผ่านมาแล้วครับ' : 'ไม่มีนัดหมายที่กำลังจะถึงครับ'}</p></div>}
          <div className="list-stack">
            {orderEvents(events, sortKey, showPast)?.map(e => editingId === kOf(e)
              ? <EventEditor key={kOf(e)} cals={cals} event={e} onSave={saveEvent} onCancel={() => setEditingId(null)} onConvert={ev => setConvert({ ev, to: null })} onExtend={extendSeries} />
              : <EventCard key={kOf(e)} cals={cals} e={e} showDate onEdit={setEditingId} onCancel={cancelEvent} onConvert={ev => setConvert({ ev, to: null })} />)}
          </div>
          {isPast && <ScrollMore list={past} />}
        </>
      )}

      {convert && !convert.to && (
        <ConvertChooser from="event" onCancel={() => setConvert(null)}
          onPick={async to => {
            if (to === 'note') { const ok = await convertEvent(convert.ev, 'note', eventToNotePayload(convert.ev), convert.ev.title); setConvert(null); return ok; }
            setConvert({ ...convert, to });
          }} />
      )}
      {convert?.to === 'task' && (
        <ConvertToTaskSheet source={eventAsTask(convert.ev)} initialDue={dueInputs({ due_at: convert.ev.start_time, due_all_day: false })}
          heading="✅ เปลี่ยนนัดหมายเป็นงาน" detailsLabel="รายละเอียด (จากนัดหมาย)"
          footnote="นัดเดิมจะถูกยกเลิก (รวมถึงใน Google Calendar) หลังสร้างงาน — กด “เลิกทำ” ได้ 6 วินาที"
          onCancel={() => setConvert(null)}
          onConfirm={async payload => { const ok = await convertEvent(convert.ev, 'task', payload, payload.task_name); if (ok) setConvert(null); return ok; }} />
      )}
      {scopeAsk && <ScopeSheet title={scopeAsk.title} verb={scopeAsk.verb} onChoose={c => { scopeAsk.resolve(c); setScopeAsk(null); }} onClose={() => { scopeAsk.resolve(null); setScopeAsk(null); }} />}
      {!creating && !editingId && <Fab onClick={startCreate} label="เพิ่มนัดหมาย" />}
    </main>
  );
}
