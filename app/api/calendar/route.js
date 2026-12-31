// app/api/calendar/route.js
import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { getSpaceSession as getPremiumSession, attachCreators } from '../../../lib/space';
import { supabaseAdmin } from '../../../lib/supabaseAdmin';
import { callBotInternal } from '../../../lib/botWorker';
import { askWithout, cut, readPage, rowsByIds } from '../../../lib/paging';
import { allRows } from '../../../lib/noteTreeDb';
import { SERIES_SELECT, BASE_SELECT, expandSeries, ruleFromForm, localDate, externalFromToday } from '../../../lib/calendarSeries';

// Mirrors reconcileWithGoogle() in the bot Worker exactly — a row is
// only ever hidden (never deleted, always reversible) if the calendar
// it was synced to was actually checked this round; otherwise there's
// no evidence either way, so it stays visible rather than risking a
// false hide. See the bot's jarvis-line-bot.js for the full rationale.
function reconcileWithGoogle(localRows, googleEventIds, checkedCalendarIds, targetCalendarId) {
  const remoteIds = new Set(googleEventIds);
  const checkedSet = new Set(checkedCalendarIds);
  return localRows.filter(r => {
    if (!r.google_event_id) return true;
    const cal = r.calendar_id || targetCalendarId;
    if (!cal || !checkedSet.has(cal)) return true;
    return remoteIds.has(r.google_event_id);
  });
}

const pastMissing = new Set();        // columns this database does not have yet (event_recurrence.sql, updated_at.sql)

// Repeating appointments are one row each but many dates, so the database cannot page this list by itself: the order is worked out here
// from a tiny index (id, date, title, stamps), and only the rows of the page asked for are read in full.
async function pastPage(supabase, session, { offset, limit, sort }, nowIso) {
  const failed = () => NextResponse.json({ error: 'db_error' }, { status: 500 });
  const ask = run => askWithout(pastMissing, ['recurrence_rule', 'updated_at'], run);
  const mine = cols => supabase.from('calendar_events').select(cols).eq('user_id', session.lineUserId).neq('status', 'cancelled');
  const stamps = gone => `, created_at${gone.has('updated_at') ? '' : ', updated_at'}`;
  const index = await ask(gone => allRows(() => { let q = mine(`id, title, start_time${stamps(gone)}`).lt('start_time', nowIso); if (!gone.has('recurrence_rule')) q = q.is('recurrence_rule', null); return q.order('id'); }));
  if (index.error) return failed();
  let dates = [];
  if (!pastMissing.has('recurrence_rule')) {
    const r = await ask(gone => mine(SERIES_SELECT + stamps(gone)).not('recurrence_rule', 'is', null).order('start_time', { ascending: true }).limit(500));
    if (!r.error) dates = expandSeries(r.data || [], new Date(Date.now() - 365 * 86400e3).toISOString(), nowIso, { max: 5000 });
  }
  const stamp = e => Date.parse(e.updated_at || e.created_at || '') || 0, th = new Intl.Collator('th');
  const newest = (a, b) => (Date.parse(b.start_time) - Date.parse(a.start_time)) || String(a.key || a.id).localeCompare(String(b.key || b.id));
  const by = sort === 'title' ? (a, b) => th.compare(String(a.title || '').trim(), String(b.title || '').trim()) || newest(a, b)
    : sort === 'updated' ? (a, b) => (stamp(b) - stamp(a)) || newest(a, b) : newest;
  const want = cut([...index.data, ...dates].sort(by).slice(offset, offset + limit + 1), limit);
  const plain = want.rows.filter(e => !e.key).map(e => e.id);
  const full = await rowsByIds(group => ask(gone => mine((gone.has('recurrence_rule') ? BASE_SELECT : SERIES_SELECT) + stamps(gone)).in('id', group)), plain);
  if (full.error) return failed();
  const rows = new Map((await attachCreators(supabase, 'calendar_events', full.data, session)).map(r => [r.id, r]));
  return NextResponse.json({ events: want.rows.map(e => (e.key ? e : rows.get(e.id))).filter(Boolean), more: want.more });
}

export async function GET(request) {
  const { session } = await getPremiumSession(await cookies());
  if (!session) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  // ?past=true switches to the "ผ่านมาแล้ว" (archive) view — same
  // toggle pattern as /api/notes?archived=. Without this split, every
  // event ever created (up to 500, oldest-first) showed in one long
  // list forever, burying anything actually upcoming at the bottom —
  // and there was no way to see just what's already happened either.
  const { searchParams } = new URL(request.url);
  const past = searchParams.get('past') === 'true';
  const nowIso = new Date().toISOString();
  // ?from=ISO&to=ISO — every event in a window (the month view), past
  // and future together, ordered by time. Takes precedence over ?past.
  const from = searchParams.get('from');
  const to = searchParams.get('to');
  const ranged = !!(from && to && !Number.isNaN(Date.parse(from)) && !Number.isNaN(Date.parse(to)));

  const supabase = supabaseAdmin();
  // ?past=true&offset=&limit=&sort= — one page of what is over ("ผ่านมาแล้ว" grows for ever) → { events, more }
  const page = past && !ranged && searchParams.has('offset') ? readPage(searchParams) : null;
  if (page) return pastPage(supabase, session, page, nowIso);
  const limitParam = parseInt(searchParams.get('limit') || '', 10);
  const limitN = Number.isFinite(limitParam) ? Math.min(500, Math.max(1, limitParam)) : 500;
  // withSeries: false when event_recurrence.sql has not been run yet — then this is exactly the list from before repeating appointments
  const STAMPS = ', created_at, updated_at';          // for "edited most recently first" in the list (updated_at: updated_at.sql)
  const build = (withSeries, stamps = false) => {
    let q = supabase.from('calendar_events').select((withSeries ? SERIES_SELECT : BASE_SELECT) + (stamps ? STAMPS : '')).eq('user_id', session.lineUserId).neq('status', 'cancelled');
    if (withSeries) q = q.is('recurrence_rule', null);
    if (ranged) q = q.gte('start_time', from).lt('start_time', to).order('start_time', { ascending: true });
    else q = past ? q.lt('start_time', nowIso).order('start_time', { ascending: false }) : q.gte('start_time', nowIso).order('start_time', { ascending: true });
    return q.limit(limitN);
  };
  let withSeries = true, stamps = true;
  let { data, error } = await build(true, true);
  if (error) { stamps = false; ({ data, error } = await build(true)); }
  if (error) { withSeries = false; ({ data, error } = await build(false)); }
  if (error) return NextResponse.json({ error: 'db_error' }, { status: 500 });

  // repeating appointments: one row each, shown once per date inside the window (never hidden by the Google reconcile below)
  let seriesRows = [], seriesEvents = [];
  if (withSeries) {
    const r = await supabase.from('calendar_events').select(SERIES_SELECT + (stamps ? STAMPS : '')).eq('user_id', session.lineUserId).neq('status', 'cancelled').not('recurrence_rule', 'is', null).order('start_time', { ascending: true }).limit(100);
    seriesRows = r.error ? [] : r.data || [];
    const lo = ranged ? from : past ? new Date(Date.now() - 365 * 86400e3).toISOString() : nowIso;
    const hi = ranged ? to : past ? nowIso : new Date(Date.now() + 120 * 86400e3).toISOString();
    seriesEvents = expandSeries(seriesRows, lo, hi);
  }

  // Same fix as the bot's own calendar views: a row deleted directly
  // in Google Calendar (not through the bot/webapp) never disappears
  // here on its own — one-way sync (bot→Google) has no way to hear
  // about a Google-side delete. Reconciling on every load hides it
  // instead (never actually deletes the row — reversible). Only
  // applied to the upcoming view; see the bot Worker's handler for why
  // the archive view is skipped.
  let events = data;
  if (!past || ranged) {
    // For a ranged (month) view only the not-yet-started events are
    // reconciled — same rule as the archive view: past rows are never
    // hidden by it.
    const toCheck = ranged ? data.filter(e => e.start_time >= nowIso) : data;
    const reconcile = await callBotInternal('/internal/calendar-reconcile', { userId: session.lineUserId });
    if (reconcile?.googleEventIds) {
      const kept = reconcileWithGoogle(toCheck, reconcile.googleEventIds, reconcile.checkedCalendarIds || [], reconcile.targetCalendarId || null);
      events = ranged ? data.filter(e => e.start_time < nowIso || kept.includes(e)) : kept;
    }

    // If the reconcile call itself failed (Worker unreachable, secret
    // misconfigured, etc.) events just falls back to the unfiltered
    // list — same as before this feature existed, not a hard failure.
  }

  if (seriesEvents.length) {
    events = [...events, ...seriesEvents].sort((a, b) => (past && !ranged ? String(b.start_time).localeCompare(String(a.start_time)) : String(a.start_time).localeCompare(String(b.start_time))));
    if (events.length > limitN) events = events.slice(0, limitN);
  }

  // ?include=google: events that exist ONLY in Google Calendar (made in the Google app, or by someone who shares the
  // calendar) for the calendars chosen for display — shown read-only, merged by time with the ones saved here.
  if (searchParams.get('include') === 'google' && !past) {
    const rangeFrom = ranged ? from : nowIso;
    const rangeTo = ranged ? to : new Date(Date.now() + 90 * 86400e3).toISOString();
    const g = await Promise.race([
      callBotInternal('/internal/calendar-google-events', { userId: session.lineUserId, from: rangeFrom, to: rangeTo }).catch(() => null),
      new Promise(r => setTimeout(() => r(null), 7000)),
    ]);
    if (g?.ok && Array.isArray(g.events)) {
      const have = new Set([...events, ...seriesRows].map(e => e.google_event_id).filter(Boolean));
      // a Google event that is only the copy of an appointment saved here (same title, same start minute) is not listed a second time
      const minute = e => { const t = Date.parse(e.start_time); return Number.isNaN(t) ? String(e.start_time) : String(Math.floor(t / 60000)); };
      const title = e => String(e.title || '').trim().toLowerCase().replace(/\s+/g, ' ');
      const mine = new Set(events.map(e => `${title(e)}|${minute(e)}`));
      const extra = externalFromToday(g.events, nowIso, ranged).filter(e => !have.has(e.google_event_id) && !(e.recurring_event_id && have.has(e.recurring_event_id)) && !mine.has(`${title(e)}|${minute(e)}`)).map(e => ({
        id: `g:${e.calendar_id}:${e.google_event_id}`, title: e.title, start_time: e.start_time, end_time: e.end_time, location: e.location,
        description: null, status: 'scheduled', reminder_minutes: null, google_event_id: e.google_event_id, calendar_id: e.calendar_id,
        external: true, all_day: !!e.all_day, htmlLink: e.htmlLink || null,
      }));
      events = [...events, ...extra].sort((a, b) => String(a.start_time).localeCompare(String(b.start_time)));
    }
  }

  return NextResponse.json({ events: await attachCreators(supabase, 'calendar_events', events.filter(e => !e.external && !String(e.id).startsWith('g:')), session).then(rows => { const by = new Map(rows.map(r => [r.id, r])); return events.map(e => by.get(e.id) || e); }) });
}

// POST — create an event from the web: insert the row, then ask the
// bot Worker to sync it to Google Calendar (same call PATCH uses; the
// Worker creates the Google event when the row has no google_event_id).
export async function POST(request) {
  const { session } = await getPremiumSession(await cookies());
  if (!session) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const body = await request.json().catch(() => ({}));
  const title = String(body.title || '').trim();
  const start = Date.parse(body.start_time);
  if (!title || Number.isNaN(start)) return NextResponse.json({ error: 'title_and_start_time_required' }, { status: 400 });
  const endParsed = body.end_time ? Date.parse(body.end_time) : NaN;
  const end = !Number.isNaN(endParsed) && endParsed > start ? endParsed : start + 60 * 60 * 1000;      // an end that is not AFTER the start makes Google refuse the event ("time range is empty")
  const reminder = Number.isInteger(body.reminder_minutes) ? body.reminder_minutes : null;
  // a repeating appointment: the first row is its first date (on/after the date chosen); the rule does the rest
  let startMs = start, endMs = end, recur = null;
  if (body.repeat && body.repeat.freq) {
    const startDate = localDate(new Date(start).toISOString());
    const r = ruleFromForm(body.repeat, startDate);
    if (r.error) return NextResponse.json({ error: r.error }, { status: 400 });
    const hhmm = new Date(start + 7 * 3600e3).toISOString().slice(11, 16);
    startMs = Date.parse(`${r.first}T${hhmm}:00+07:00`);
    endMs = startMs + (end - start);
    recur = r.rule;
  }
  let calendarId = null;
  if (typeof body.calendar_id === 'string' && body.calendar_id.trim()) {
    const cals = await callBotInternal('/internal/calendar-calendars', { userId: session.lineUserId }).catch(() => null);
    const c = cals?.ok && cals.connected ? (cals.calendars || []).find(x => x.id === body.calendar_id) : null;
    if (!c || !c.writable) return NextResponse.json({ error: 'calendar_not_writable' }, { status: 400 });
    calendarId = c.id;
  }

  const supabase = supabaseAdmin();
  const evRow = {
      user_id: session.lineUserId,
      title: title.slice(0, 200),
      start_time: new Date(startMs).toISOString(),
      end_time: new Date(endMs).toISOString(),
      location: body.location ? String(body.location).slice(0, 300) : null,
      description: body.description ? String(body.description).slice(0, 8000) : null,
      reminder_minutes: reminder,
      ...(calendarId ? { calendar_id: calendarId } : {}),
      ...(recur ? { recurrence_rule: recur, recur_exdates: [] } : {}),
      status: 'scheduled', // same value the LINE bot writes for a created event
  };
  // a group's appointment remembers who added it (group_created_by.sql; retried without the column until that has been run)
  let { data, error } = await supabase.from('calendar_events').insert(session.space === 'group' ? { ...evRow, created_by: session.actorId } : evRow).select().single();
  if (error && session.space === 'group' && /created_by/.test(error.message || '')) ({ data, error } = await supabase.from('calendar_events').insert(evRow).select().single());

  if (error) {
    console.error('calendar insert failed:', error);
    if (recur) return NextResponse.json({ error: 'recurrence_not_ready', detail: 'run event_recurrence.sql in Supabase first' }, { status: 409 });
    return NextResponse.json({ error: 'db_error', detail: error.message }, { status: 500 });
  }

  const syncResult = await callBotInternal('/internal/calendar-sync', { userId: session.lineUserId, eventId: data.id });
  return NextResponse.json({ event: data, syncResult });
}
