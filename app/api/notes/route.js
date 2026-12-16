// app/api/notes/route.js
//
// GET  — list notes (Keep-style: pinned first, archived hidden by default)
// POST — create a new note (optionally under another note: parent_id — see note_tree.sql). There is no cap on how many notes a person
// may have: the old "free tier" limit went away with Premium (the bot's requireNoteQuota() allows everything too).

import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { getSpaceSession as getPremiumSession, attachCreators } from '../../../lib/space';
import { supabaseAdmin } from '../../../lib/supabaseAdmin';
import { registerNoteImages, binImages } from '../../../lib/noteImageIndex';
import { sanitizeNoteImages, replacedIds } from '../../../lib/noteImages';
import { allRows, loadTreeRows, isMissingParentColumn } from '../../../lib/noteTreeDb';
import { indexNotes } from '../../../lib/noteTree';
import { toLightNote, searchTerm } from '../../../lib/noteLight';

const LIST_COLS = 'id, title, content, category, color, images, pinned, archived, sort_order, created_at, updated_at';
// The list carries only a preview of each note's text (content_preview = first 200 characters, computed in the database by
// note_preview.sql) — the full text is asked for when a note is opened. Egress: a list of 300 long notes used to be megabytes.
const LIGHT_COLS = 'id, title, content_preview, category, color, images, pinned, archived, sort_order, created_at, updated_at';
// Which column sets this database can answer, newest first. A missing column (a .sql not run yet) is skipped and remembered for
// the life of this worker, so the page keeps working exactly as before until the SQL is run.
const missing = { preview: false, parent: false };
const colsToTry = () => {
  const out = [];
  if (!missing.preview) { if (!missing.parent) out.push(`${LIGHT_COLS}, parent_id`); out.push(LIGHT_COLS); }
  if (!missing.parent) out.push(`${LIST_COLS}, parent_id`);
  out.push(LIST_COLS);
  return out;
};
// run `ask(cols)` (→ { data, error }) with the best column set the database has
async function askLight(ask) {
  let last = { data: null, error: { message: 'no columns' } };
  for (const cols of colsToTry()) {
    last = await ask(cols);
    if (!last.error) return last;
    const msg = `${last.error.message || ''} ${last.error.details || ''}`;
    const noPreview = /content_preview/.test(msg), noParent = isMissingParentColumn(last.error);
    if (!noPreview && !noParent) return last;
    if (noPreview) missing.preview = true;
    if (noParent) missing.parent = true;
  }
  return last;
}
const lightRows = rows => (rows || []).map(toLightNote);

// fingerprint of a list of notes — the same value from the full list and from the light ?stamp=1 call
function notesStamp(rows) {
  const s = rows.map(r => `${r.id}|${r.updated_at}|${r.sort_order}|${r.pinned}|${r.color}|${r.category}|${r.parent_id ?? ''}`).sort().join(';');
  return `${rows.length}:${hashString(s)}`;
}

// small, stable string hash (FNV-1a) — only used to compare "same / different" between two polls
function hashString(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}

export async function GET(request) {
  const { session } = await getPremiumSession(await cookies());
  if (!session) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const { searchParams } = new URL(request.url);
  const showArchived = searchParams.get('archived') === 'true';

  const supabase = supabaseAdmin();

  // ?stamp=1 — "has anything changed?" for the open Notes page, which used to re-download every note every 8 s.
  // Returns a short fingerprint built from the tiny columns only (no note text, no images).
  if (searchParams.get('stamp') === '1') {
    const run = cols => allRows(() => supabase.from('notes').select(cols).eq('user_id', session.lineUserId).eq('archived', showArchived).order('id'));
    let { data: rows, error: stampErr } = await run('id, updated_at, sort_order, pinned, color, category, parent_id');
    if (stampErr && isMissingParentColumn(stampErr)) ({ data: rows, error: stampErr } = await run('id, updated_at, sort_order, pinned, color, category'));
    if (stampErr) return NextResponse.json({ error: 'db_error' }, { status: 500 });
    return NextResponse.json({ stamp: notesStamp(rows) });
  }

  // ?ids=a,b,c — the FULL text of those notes (the list only has previews): opening a note, export, convert
  const idsParam = (searchParams.get('ids') || '').split(',').map(x => x.trim()).filter(Boolean).slice(0, 40);
  if (idsParam.length) {
    const { data: rows, error: idsErr } = await askLight(cols => supabase.from('notes').select(cols.replace('content_preview', 'content')).eq('user_id', session.lineUserId).in('id', idsParam));
    if (idsErr) return NextResponse.json({ error: 'db_error' }, { status: 500 });
    return NextResponse.json({ notes: (rows || []).map(r => ({ ...r, content: r.content ?? '', partial: false })) });
  }

  // ?q=word — search the FULL text in the database; answers with light rows (the page matches them by id)
  if (searchParams.has('q')) {
    const term = searchTerm(searchParams.get('q'));
    if (!term) return NextResponse.json({ notes: [] });
    const lim = Math.min(50, Math.max(1, parseInt(searchParams.get('limit') || '30', 10) || 30));
    const { data: rows, error: qErr } = await askLight(cols => supabase.from('notes').select(cols).eq('user_id', session.lineUserId).eq('archived', showArchived)
      .or(`title.ilike."%${term}%",content.ilike."%${term}%"`).order('updated_at', { ascending: false }).limit(lim));
    if (qErr) return NextResponse.json({ error: 'db_error' }, { status: 500 });
    return NextResponse.json({ notes: lightRows(rows) });
  }

  // ?recent=N — only the N most recent notes (pinned first), for Today's "latest notes" card.
  const recent = Math.min(20, Math.max(0, parseInt(searchParams.get('recent') || '0', 10) || 0));
  if (recent > 0) {
    const { data: rows, error: recentErr } = await askLight(cols => supabase.from('notes').select(cols.replace(', parent_id', ''))
      .eq('user_id', session.lineUserId).eq('archived', false)
      .order('pinned', { ascending: false }).order('updated_at', { ascending: false }).limit(recent));
    if (recentErr) return NextResponse.json({ error: 'db_error' }, { status: 500 });
    return NextResponse.json({ notes: await attachCreators(supabase, 'notes', lightRows(rows), session), partial: true });
  }

  const { data, error } = await askLight(cols => allRows(() => supabase.from('notes').select(cols)
    .eq('user_id', session.lineUserId).eq('archived', showArchived)
    .order('pinned', { ascending: false }).order('sort_order', { ascending: true, nullsFirst: false }).order('updated_at', { ascending: false }).order('id')));

  if (error) return NextResponse.json({ error: 'db_error' }, { status: 500 });
  const light = lightRows(data);
  return NextResponse.json({ notes: await attachCreators(supabase, 'notes', light, session), stamp: notesStamp(light) });
}

export async function POST(request) {
  const { session } = await getPremiumSession(await cookies());
  if (!session) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const { title, content, category, color, images, pinned, parent_id } = await request.json();
  const cleanImages = sanitizeNoteImages(images);
  const replaced = replacedIds(images);
  if (!title?.trim() && !content?.trim() && cleanImages.length === 0) {
    return NextResponse.json({ error: 'empty_note' }, { status: 400 });
  }

  const supabase = supabaseAdmin();

  // under another note? it must be one of this owner's notes (a stale or foreign id is refused, never silently ignored)
  let parentId = null;
  if (parent_id) {
    const { rows, ready } = await loadTreeRows(supabase, session.lineUserId);
    if (!ready) return NextResponse.json({ error: 'tree_not_ready' }, { status: 409 });
    if (!indexNotes(rows).byId.has(parent_id)) return NextResponse.json({ error: 'bad_parent' }, { status: 400 });
    parentId = parent_id;
  }

  // New notes always land at the very top of the list — one less than
  // whatever the current lowest sort_order is (GET orders sort_order
  // ASC, nulls last) — until the user drags something else above it or
  // moves this one elsewhere themselves. Mirrors the bot's own
  // getTopSortOrder() in jarvis-line-bot.js so a note jotted via LINE
  // and one created here behave identically.
  const { data: topRow } = await supabase
    .from('notes')
    .select('sort_order')
    .eq('user_id', session.lineUserId)
    .order('sort_order', { ascending: true, nullsFirst: false })
    .limit(1)
    .maybeSingle();
  const sortOrder = typeof topRow?.sort_order === 'number' ? topRow.sort_order - 1 : 0;

  const noteRow = {
    user_id: session.lineUserId,
    title: title?.trim() || '',
    content: content?.trim() || '',
    category: category || 'general',
    color: color || 'default',
    pinned: pinned === true,
    images: cleanImages,
    sort_order: sortOrder,
    ...(parentId ? { parent_id: parentId } : {}),
  };
  // a group's note remembers who added it (group_created_by.sql; retried without the column until that has been run)
  let { data, error } = await supabase.from('notes').insert(session.space === 'group' ? { ...noteRow, created_by: session.actorId } : noteRow).select().single();
  if (error && session.space === 'group' && /created_by/.test(error.message || '')) ({ data, error } = await supabase.from('notes').insert(noteRow).select().single());

  if (error) return NextResponse.json({ error: 'db_error' }, { status: 500 });
  try {                                                                    // the image library is best-effort: it never fails the save
    if (cleanImages.length) await registerNoteImages(supabase, session.lineUserId, data);
    if (replaced.length) await binImages(supabase, session.lineUserId, replaced);
  } catch (e) { console.error('image library:', e?.message); }
  return NextResponse.json({ note: data });
}
