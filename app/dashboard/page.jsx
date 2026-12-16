'use client';
// app/dashboard/page.jsx — Google Keep-style notes (now the dashboard's landing page).
//
// Everything auto-saves — no explicit "Save" required for most actions,
// but title/content edits wait until you click "เสร็จสิ้น" or click
// away before hitting the network (local state only until then).

import { useState, useEffect, useRef, useCallback, useMemo, createContext, useContext, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { DashNav, NOTE_CATEGORIES } from './_components';
import { BY_EDITED, BY_OLDEST, BY_TITLE, SortMenu, useSortPref, thCompare } from './_sort';
import { NoteEditorPanel, EditorOverlay, useNoteImages, DownloadSheet, COLORS, colorBg } from './_noteEditor';
import { ConvertToTaskSheet, ConvertToEventSheet, noteSource } from './_taskEditor';
import { ConvertChooser, convertItem } from './_convert';
import { previewText } from '../../lib/noteBlocks';
import { noteToMarkdown, notesToMarkdownFiles, notesToCombinedMarkdown, safeFileName } from '../../lib/noteMarkdown';
import { notesToPdf } from '../../lib/notePdf';
import { createZip } from '../../lib/zip';
import { apiGet, ErrorState, Fab, ListSkeleton, useToast, withoutPending } from './_ui';
import { AddedBy, useSpace } from './_space';
import { consumeDeepLinkId } from '../../lib/deepLink';
import { mergeKeepFull } from '../../lib/noteLight';
import { indexNotes, parentOf, pathOf, descendantIds, noteLabel } from '../../lib/noteTree';
import { Crumbs, TreePanel, MoveSheet, DeleteWithKidsSheet } from './_noteTree';


const localDay = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

function categoryLabel(key) {
  return NOTE_CATEGORIES.find(c => c.key === key)?.label || key || 'ทั่วไป';
}

// --- New-note composer: opened ONLY by a deliberate tap on the list page (the "＋ จดโน้ตใหม่"
// bar, the round ＋ button, or the one-shot ?new=1 shortcut) — never as a side effect of coming
// back to this page. Saves on ✓ or when you click away. ---
function Composer({ onCreate, onUpdate, onDiscard, onEditingChange, categories, openSignal }) {
  const [open, setOpen] = useState(false);
  // Open when the signal CHANGES while this is mounted. The old version opened whenever the signal
  // was non-zero, so remounting the composer (e.g. leaving the archive view) popped a new note open.
  const seenSignal = useRef(openSignal);
  useEffect(() => {
    if (openSignal !== seenSignal.current) { seenSignal.current = openSignal; setOpen(true); }
  }, [openSignal]);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [category, setCategory] = useState('general');
  const [pinned, setPinned] = useState(false);
  const [color, setColor] = useState('default');
  const imgState = useNoteImages([], 'composer');
  const { images, setImages, uploadingRef } = imgState;
  const ref = useRef(null);

  useEffect(() => { onEditingChange(open); }, [open, onEditingChange]);

  const draft = useRef({});
  draft.current = { title, content, category, images, pinned, color };

  // The draft is saved ONCE (POST) the first time it has something in it, and every later save is an update (PATCH) of that
  // same note — so the autosave timer, "page went to the background", ✓ and click-away can all fire in any order without
  // ever making a second copy. Saves run one after another (never two creates racing each other).
  const created = useRef(null);          // { id, sent } once the note exists on the server
  const leaving = useRef(false), leaveTried = useRef(false);
  const chain = useRef(Promise.resolve());
  const snapshot = d => ({ title: d.title, content: d.content, category: d.category, pinned: d.pinned, color: d.color, images: JSON.stringify(d.images) });
  const isEmpty = d => !d.title.trim() && !d.content.trim() && d.images.length === 0;
  function persistDraft({ quiet = true } = {}) {
    chain.current = chain.current.then(async () => {
      const d = draft.current;
      if (uploadingRef.current) return;                      // wait for the in-flight photo upload
      if (!created.current) {
        if (isEmpty(d)) return;
        // While the page is being closed / left, the one create request that goes out may report "failed" to this page even
        // though the server received it — sending it again would make a second copy. So: one attempt only.
        if (leaving.current) { if (leaveTried.current) return; leaveTried.current = true; }
        const note = await onCreate(d, { quiet });
        if (note?.id) created.current = { id: note.id, sent: snapshot(d) };
        return;
      }
      const now = snapshot(d), sent = created.current.sent, patch = {};
      for (const k of ['title', 'content', 'category', 'pinned', 'color']) if (now[k] !== sent[k]) patch[k] = d[k];
      if (now.images !== sent.images) patch.images = d.images;
      if (Object.keys(patch).length === 0) return;
      created.current.sent = now;
      await onUpdate(created.current.id, patch);
    }).catch(() => {});
    return chain.current;
  }

  const committing = useRef(false);
  const resetUi = () => { setTitle(''); setContent(''); setCategory('general'); setPinned(false); setColor('default'); setImages([]); setOpen(false); };
  async function commit() {
    if (uploadingRef.current || committing.current) return;       // a second click-away / double tap must not save twice
    committing.current = true;
    try {
      if (isEmpty(draft.current)) {                               // nothing left (or emptied after it was auto-saved)
        await chain.current;
        if (created.current) await onDiscard(created.current.id);
      } else await persistDraft({ quiet: false });
      created.current = null;
      resetUi();
    } finally { committing.current = false; }
  }
  function discard() {                                              // 🗑️ "ทิ้งร่างนี้" — also removes a copy that was already auto-saved
    resetUi();
    chain.current = chain.current.then(async () => { const c = created.current; created.current = null; if (c) await onDiscard(c.id); }).catch(() => {});
  }

  // Like Keep: saved shortly after you stop typing, and when the page is hidden / closed / Back is pressed.
  const persistRef = useRef(null);
  persistRef.current = () => { if (!committing.current) persistDraft(); };
  useEffect(() => {
    if (!open) return undefined;
    const t = setTimeout(() => persistRef.current(), 1500);
    return () => clearTimeout(t);
  }, [open, title, content, category, images, pinned, color]);
  useEffect(() => {
    if (!open) return undefined;
    const flush = () => persistRef.current();
    const onVis = () => { if (document.visibilityState === 'hidden') flush(); };
    const onHide = () => { leaving.current = true; flush(); };
    const onShow = () => { leaving.current = false; leaveTried.current = false; };   // came back from the back/forward cache
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', onHide);
    window.addEventListener('pageshow', onShow);
    return () => { document.removeEventListener('visibilitychange', onVis); window.removeEventListener('pagehide', onHide); window.removeEventListener('pageshow', onShow); };
  }, [open]);
  // leaving the page (Back, navigating away) with a draft open: it is saved, never thrown away
  const openRef = useRef(false); openRef.current = open;
  useEffect(() => () => { if (openRef.current) { leaving.current = true; persistRef.current(); } }, []);

  useEffect(() => {
    if (!open) return;
    function onClickOutside(e) {
      if (ref.current && !ref.current.contains(e.target)) commit();
    }
    document.addEventListener('mousedown', onClickOutside);
    return () => document.removeEventListener('mousedown', onClickOutside);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, title, content, category, images, pinned, color]);

  if (!open) {
    return (
      <div className="add-bar" onClick={() => setOpen(true)} role="button" tabIndex={0}
        onKeyDown={e => { if (e.key === 'Enter') setOpen(true); }}>
        <span className="add-bar-plus">＋</span><span>จดโน้ตใหม่...</span>
      </div>
    );
  }
  return (
    <EditorOverlay>
      <div className="note-editor-modal note-composer" ref={ref} style={{ '--tint': colorBg(color) }}>
        <NoteEditorPanel isNew
          titleValue={title} onTitle={setTitle} initialContent="" onContent={setContent}
          imgState={imgState} categories={categories} category={category} onCategory={setCategory}
          pinned={pinned} onPin={() => setPinned(v => !v)} color={color} onColor={setColor}
          onDelete={discard} onDone={commit} doneDisabled={imgState.uploading > 0} />
      </div>
    </EditorOverlay>
  );
}

// --- One note: collapsed = a compact horizontal row (same idea as a
// calendar-list card) with a color accent bar and a drag handle.
// Clicking it EXPANDS into the same prominent "note-composer" look
// used for creating a new note — big title input, auto-grow textarea,
// category select, full toolbar — instead of editing cramped inside
// the small row. Saves on "เสร็จสิ้น" or clicking away. ---
// The list holds only a PREVIEW of each note's text (note.partial === true). Anything that needs the whole text — opening the editor,
// export, copying — calls ensureFull first. Provided by NotesPageInner.
const FullCtx = createContext(null);

function NoteCard({ note, onUpdate, onDelete, onConvert, onEditingChange, onHandlePointerDown, isDragging, autoEditId, categories, selection, tree, isHead }) {
  const [editing, setEditing] = useState(false);
  const ensureFull = useContext(FullCtx);
  const [opening, setOpening] = useState(false);        // fetching the whole text of a note that the list only has a preview of
  const [converting, setConverting] = useState(null);   // null | 'choose' | 'task' | 'event'
  const press = useRef(null);
  const longFired = useRef(false);
  const [title, setTitle] = useState(note.title);
  const [content, setContent] = useState(note.content);
  const [category, setCategory] = useState(note.category || 'general');
  const imgState = useNoteImages(note.images || [], note.id);
  const { images, setImages, uploadingRef } = imgState;
  const ref = useRef(null);

  // Coming from a LIFF link (bot card's "✏️ แก้ไข" button) with
  // ?id=... — jump straight into editing this one note, scrolled into
  // view, instead of making someone find it in the list first.
  // The editor never opens on a preview: the whole text is fetched first, so what is typed is never saved over a truncated copy.
  async function openEditor() {
    if (!note.partial) { setEditing(true); return; }
    if (opening) return;
    setOpening(true);
    const ok = ensureFull ? await ensureFull(note.id) : false;
    setOpening(false);
    if (ok) setEditing(true);
  }
  useEffect(() => {
    if (autoEditId && String(note.id) === String(autoEditId)) {
      openEditor();
      ref.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      consumeDeepLinkId();                                   // used once: reloading / coming back never re-opens it
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoEditId]);

  useEffect(() => { if (!editing) { setTitle(note.title); setContent(note.content); setCategory(note.category || 'general'); setImages(note.images || []); } }, [note.title, note.content, note.category, note.images, editing]);
  useEffect(() => { onEditingChange(note.id, editing); }, [editing, note.id, onEditingChange]);
  useEffect(() => () => onEditingChange(note.id, false), [note.id, onEditingChange]);   // a card that unmounts while editing (converted away) must not pause the auto-refresh forever

  // What was last sent to the server, so ✓, click-away, the autosave timer and "page is going away"
  // can all call persist() without ever sending the same edit twice.
  const sent = useRef(null);
  const latest = useRef({});
  latest.current = { title, content, category, images };
  useEffect(() => {
    if (editing && !note.partial) {
      sent.current = { title: note.title, content: note.content, category: note.category || 'general', images: JSON.stringify(note.images || []) };
      setContent(note.content);                               // (the whole text, never the list's preview)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, note.partial]);

  function persist() {
    if (!sent.current || uploadingRef.current || note.partial) return false;   // wait for the in-flight photo upload; never save while all we have is a preview
    const cur = latest.current;
    const imagesJson = JSON.stringify(cur.images);
    const patch = {};
    if (cur.title !== sent.current.title) patch.title = cur.title;
    if (cur.content !== sent.current.content) patch.content = cur.content;
    if (cur.category !== sent.current.category) patch.category = cur.category;
    if (imagesJson !== sent.current.images) patch.images = cur.images;
    if (Object.keys(patch).length === 0) return true;
    const before = sent.current;
    sent.current = { title: cur.title, content: cur.content, category: cur.category, images: imagesJson };
    // if it could not be sent, mark it unsent again so the next save retries it
    Promise.resolve(onUpdate(note.id, { title: cur.title, content: cur.content, category: cur.category, ...(patch.images ? { images: cur.images } : {}) }))
      .then(okSent => { if (okSent === false && sent.current && sent.current.title === cur.title && sent.current.content === cur.content) sent.current = before; })
      .catch(() => { sent.current = before; });
    return true;
  }
  const persistRef = useRef(persist); persistRef.current = persist;

  function saveEdit() {
    if (uploadingRef.current) return;
    persist();
    setEditing(false);
  }

  // Like Keep: nothing typed is lost — saved shortly after you stop typing, and when the page is
  // hidden/closed or you press Back (the editor is full-screen on a phone, there is no "outside" to tap).
  useEffect(() => {
    if (!editing) return undefined;
    const t = setTimeout(() => persistRef.current(), 1500);
    return () => clearTimeout(t);
  }, [editing, title, content, category, images]);
  useEffect(() => {
    if (!editing) return undefined;
    const flush = () => persistRef.current();
    const onVis = () => { if (document.visibilityState === 'hidden') flush(); };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', flush);
    window.addEventListener('online', flush);            // the connection came back: send what could not go out
    return () => { document.removeEventListener('visibilitychange', onVis); window.removeEventListener('pagehide', flush); window.removeEventListener('online', flush); flush(); };
  }, [editing]);

  useEffect(() => {
    if (!editing) return;
    function onClickOutside(e) {
      if (ref.current && !ref.current.contains(e.target)) saveEdit();
    }
    document.addEventListener('mousedown', onClickOutside);
    return () => document.removeEventListener('mousedown', onClickOutside);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, title, content, category, images]);

  const isArchived = note.archived;

  // Long-press a row (or use the "เลือก" button) to select several notes; while selecting, a tap toggles.
  function rowDown(e) {
    longFired.current = false;                                   // a long-press whose click never came (Android context menu) must not swallow the next tap
    if (!selection || selection.active || (e.pointerType === 'mouse' && e.button !== 0)) return;
    press.current = { x: e.clientX, y: e.clientY, t: setTimeout(() => { longFired.current = true; press.current = null; setTimeout(() => { longFired.current = false; }, 800); try { navigator.vibrate?.(18); } catch { /* ignore */ } selection.start(note); }, 450) };
  }
  function rowMove(e) { const p = press.current; if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 10) rowCancel(); }
  function rowCancel() { if (press.current) { clearTimeout(press.current.t); press.current = null; } }
  useEffect(() => rowCancel, []);
  function rowClick() {
    if (longFired.current) { longFired.current = false; return; }
    if (selection?.active) selection.toggle(note); else openEditor();
  }

  if (editing && !note.partial) {
    return (
      <EditorOverlay>
        <div className="note-editor-modal note-composer" ref={ref} data-note-id={note.id} style={{ '--tint': colorBg(note.color) }}>
          <NoteEditorPanel
            titleValue={title} onTitle={setTitle} initialContent={note.content || ''} onContent={setContent}
            imgState={imgState} categories={categories} category={category} onCategory={setCategory}
            pinned={!!note.pinned} onPin={() => onUpdate(note.id, { pinned: !note.pinned })}
            archived={!!isArchived} onArchive={() => onUpdate(note.id, { archived: !isArchived })}
            onDelete={() => onDelete(note.id)}
            onMove={tree ? () => { persist(); setEditing(false); tree.move(note); } : undefined}
            onAddChild={tree ? () => { persist(); setEditing(false); tree.addChild(note.id); } : undefined}
            onConvert={onConvert ? () => { persist(); setConverting('choose'); } : undefined}
            color={note.color || 'default'} onColor={key => onUpdate(note.id, { color: key })}
            onDone={saveEdit} doneDisabled={imgState.uploading > 0} />
        </div>
        {converting === 'choose' && (
          <ConvertChooser from="note" onCancel={() => setConverting(null)} onPick={to => setConverting(to)} />
        )}
        {converting === 'task' && (
          <ConvertToTaskSheet source={noteSource({ ...note, title, content })} onCancel={() => setConverting(null)}
            onConfirm={async payload => { const ok = await onConvert(note, 'task', payload, payload.task_name); if (ok) { setConverting(null); setEditing(false); } }} />
        )}
        {converting === 'event' && (() => {
          const src = noteSource({ ...note, title, content });
          return (
            <ConvertToEventSheet source={{ title: src.name, details: src.details, due: { date: '', time: '' } }}
              heading="📅 เปลี่ยนโน้ตเป็นนัดหมาย" detailsLabel="รายละเอียด (จากเนื้อหาโน้ต)"
              footnote="โน้ตเดิมจะถูกลบหลังสร้างนัด (กด “เลิกทำ” ได้ 6 วินาที) และนัดจะถูกส่งไป Google Calendar"
              onCancel={() => setConverting(null)}
              onConfirm={async payload => { const ok = await onConvert(note, 'event', payload, payload.title); if (ok) { setConverting(null); setEditing(false); } }} />
          );
        })()}
      </EditorOverlay>
    );
  }

  return (
    <div className={`note-row${selection?.ids?.has(note.id) ? ' is-selected' : ''}`} ref={ref} data-note-id={note.id}
      onPointerDown={rowDown} onPointerMove={rowMove} onPointerUp={rowCancel} onPointerCancel={rowCancel} onPointerLeave={rowCancel}
      onContextMenu={e => { if (selection) e.preventDefault(); }}
      onClick={rowClick} role="button" tabIndex={0} aria-pressed={selection?.active ? !!selection.ids.has(note.id) : undefined}
      onKeyDown={e => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); rowClick(); } }} style={{ opacity: isDragging ? 0.4 : opening ? 0.65 : 1 }} aria-busy={opening || undefined}>
      {selection?.active
        ? <span className="note-drag-handle is-check" aria-hidden><span className={`note-check${selection.ids.has(note.id) ? ' on' : ''}`}>{selection.ids.has(note.id) ? '✓' : ''}</span></span>   /* same box as the drag handle, so the row does not change size */
        : onHandlePointerDown ? <span className="note-drag-handle" title="ลากเพื่อสลับตำแหน่ง"
        onPointerDown={e => { e.stopPropagation(); rowCancel(); onHandlePointerDown(e); }} onClick={e => e.stopPropagation()}>⠿</span> : null}
      <div className="note-row-accent" style={{ background: colorBg(note.color) === 'var(--note-default)' ? 'var(--border-strong)' : colorBg(note.color) }} />
      <div style={{ flex: 1, minWidth: 0 }}>
        {tree?.showPath && tree.pathText(note.id) && <span className="note-path">📂 {tree.pathText(note.id)}</span>}
        {note.title && <div style={{ fontWeight: 'bold', fontSize: '0.9rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{note.title}</div>}
        <AddedBy item={note} />
        <div className="muted" style={{ fontSize: '0.78rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {previewText(note.content) || (note.images?.length ? 'รูปภาพ' : 'โน้ตว่างเปล่า')}
        </div>
      </div>
      {note.images?.length > 0 && <span title={`มีรูป ${note.images.length} รูป`} style={{ fontSize: '0.75rem', flex: '0 0 auto' }}>📷{note.images.length}</span>}
      {note.pinned && <span title="ปักหมุด">📌</span>}
      <span className="muted note-row-meta">{categoryLabel(note.category)}{note.updated_at ? <><br />{shortDate(note.updated_at)}</> : null}</span>
      {tree && !isHead && !selection?.active && tree.count(note.id) > 0 && (
        <button type="button" className="note-sub-btn" data-act="open-subpages" title="เปิดหน้าย่อย" aria-label={`เปิดหน้าย่อย ${tree.count(note.id)} หน้า`}
          onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); tree.open(note.id); }}>📄 {tree.count(note.id)} ›</button>
      )}
    </div>
  );
}

// A vertical list whose rows can be dragged to reorder among each
// other. Built on POINTER EVENTS (not native HTML5 drag-and-drop) —
// the old implementation used draggable/dragstart/dragover/drop, which
// is a MOUSE-ONLY spec that most mobile browsers don't fire at all for
// touch gestures. That's why dragging on a phone just snapped back to
// the original position: the drop event never fired, so nothing ever
// actually reordered. Pointer Events (pointerdown/pointermove/pointerup)
// unify mouse AND touch, so the same code now works on both. A single
// vertical stack (rather than the earlier masonry grid) also makes
// target-index detection unambiguous — no column-jumping to reason
// about, just "which row am I closest to vertically".
const SORT_OPTIONS = [
  BY_EDITED, BY_OLDEST, BY_TITLE,
  { key: 'manual', icon: '✋', label: 'เรียงเอง (ลากสลับได้)' },
];
// → a new array. `frozen(id)` gives a note's earlier stamp while it is open in the editor (autosave would otherwise move it under the cursor).
function shortDate(iso) {
  try { return new Intl.DateTimeFormat('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short' }).format(new Date(iso)); } catch { return ''; }
}
function sortNotes(list, key, frozen) {
  if (key === 'manual') return list;
  const stamp = n => Date.parse(frozen?.(n.id) || n.updated_at || n.created_at || 0) || 0;
  const by = key === 'oldest' ? (a, b) => stamp(a) - stamp(b)
    : key === 'title' ? (a, b) => thCompare(a.title || a.content, b.title || b.content)
    : (a, b) => stamp(b) - stamp(a);
  return [...list].sort(by);
}
function DraggableSection({ notes, onUpdate, onDelete, onConvert, onEditingChange, onReorder, onDragStateChange, autoEditId, categories, selection, tree, canDrag = true }) {
  const containerRef = useRef(null);
  const [draggingId, setDraggingId] = useState(null);
  const dragState = useRef(null); // { fromIndex, pointerId }
  // React state updates are async/batched — during a fast drag, several
  // pointermove events can fire before a re-render lands, so reading
  // the `notes` PROP directly risked handlePointerUp saving a stale
  // array (the reorder shown on screen and the reorder actually saved
  // could silently diverge). A ref updated synchronously on every move
  // sidesteps that entirely — always reads/writes the true latest order.
  const notesRef = useRef(notes);
  useEffect(() => { notesRef.current = notes; }, [notes]);

  function handlePointerDown(e, index) {
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    dragState.current = { fromIndex: index, pointerId: e.pointerId };
    setDraggingId(notesRef.current[index].id);
    onDragStateChange(true);
  }

  function findTargetIndex(clientY) {
    if (!containerRef.current) return null;
    const cards = Array.from(containerRef.current.querySelectorAll('[data-note-id]'));
    let closestIndex = null;
    let closestDist = Infinity;
    cards.forEach((cardEl, i) => {
      const rect = cardEl.getBoundingClientRect();
      const midY = rect.top + rect.height / 2;
      const dist = Math.abs(clientY - midY);
      if (dist < closestDist) { closestDist = dist; closestIndex = i; }
    });
    return closestIndex;
  }

  function handlePointerMove(e) {
    if (!dragState.current || e.pointerId !== dragState.current.pointerId) return;
    e.preventDefault();
    const targetIndex = findTargetIndex(e.clientY);
    const fromIndex = dragState.current.fromIndex;
    if (targetIndex === null || targetIndex === fromIndex) return;
    const reordered = [...notesRef.current];
    const [moved] = reordered.splice(fromIndex, 1);
    reordered.splice(targetIndex, 0, moved);
    dragState.current.fromIndex = targetIndex;
    notesRef.current = reordered; // update immediately — don't wait for the prop round-trip
    onReorder(reordered, { silent: true });
  }

  function handlePointerUp(e) {
    if (!dragState.current || e.pointerId !== dragState.current.pointerId) return;
    dragState.current = null;
    setDraggingId(null);
    onDragStateChange(false);
    onReorder(notesRef.current, { silent: false }); // always the latest order, never stale
  }

  return (
    <div className="list-stack" ref={containerRef}
      onPointerMove={handlePointerMove} onPointerUp={handlePointerUp} onPointerCancel={handlePointerUp}>
      {notes.map((n, i) => (
        <NoteCard onConvert={onConvert} selection={selection} tree={tree}
          key={n.id}
          note={n}
          onUpdate={onUpdate}
          onDelete={onDelete}
          onEditingChange={onEditingChange}
          isDragging={draggingId === n.id}
          autoEditId={autoEditId}
          categories={categories}
          onHandlePointerDown={canDrag ? (e) => handlePointerDown(e, i) : null}
        />
      ))}
    </div>
  );
}

export default function NotesPage() {
  return (
    <Suspense fallback={<main className="page"><ListSkeleton /></main>}>
      <NotesPageInner />
    </Suspense>
  );
}

function NotesPageInner() {
  const [notes, setNotes] = useState(null);
  const { space } = useSpace();
  const notesRef = useRef(null);
  const [conflict, setConflict] = useState(null);      // a group note somebody else saved while this person was editing: { id, patch, by, current }
  notesRef.current = notes;
  const [search, setSearch] = useState('');
  const [hits, setHits] = useState({ q: '', ids: new Set() });          // ids of the notes whose WHOLE text matches `search` (asked from the database)
  const [showArchived, setShowArchived] = useState(false);
  const [viewMode, setViewMode] = useState('all'); // 'all' | 'grouped'
  const lastStamp = useRef(new Map());                 // id → updated_at as last shown, so a note being edited keeps its place until it is closed
  const [sortKey, pickSort] = useSortPref('jarvis_notes_sort', SORT_OPTIONS);   // 'updated' (newest first, the default) | 'oldest' | 'title' | 'manual' (the order the person dragged)
  const [composerEditing, setComposerEditing] = useState(false);
  const [status, setStatus] = useState(null);
  const editingIds = useRef(new Set());
  const draggingRef = useRef(false);
  const searchParams = useSearchParams();
  const autoEditId = searchParams.get('id');
  const router = useRouter();
  // ---- notes inside notes: ?p=<note id> is the page being looked at (none = the top level) ----
  const curId = searchParams.get('p') || null;
  const { byId, kids } = useMemo(() => indexNotes(notes || []), [notes]);
  const cur = curId && byId.has(curId) ? byId.get(curId) : null;       // a stale / archived id just shows the top level
  const curRef = useRef(null);
  curRef.current = cur ? cur.id : null;
  const curPath = cur ? pathOf(cur.id, byId) : [];
  const [moving, setMoving] = useState(null);          // the note being moved ("📂 ย้ายไปที่…")
  const [kidsDel, setKidsDel] = useState(null);        // { note, count } — deleting a note that has sub-notes
  const [addIn, setAddIn] = useState(null);            // "＋ หน้าย่อย": go into this note, then open the composer
  const goTo = useCallback(id => { setSearch(''); router.push(id ? `/dashboard?p=${encodeURIComponent(id)}` : '/dashboard'); }, [router]);
  const treeCmp = useCallback((a, b) => thCompare(a.title || a.content, b.title || b.content), []);

  // NOTE_CATEGORIES is a fixed default list, not read from the
  // database — same underlying gap as expenses' EXPENSE_CATEGORIES
  // (see that page's comment on this exact bug). Deriving the actual
  // dropdown options from the defaults plus whatever categories this
  // user has already used on a note fixes it without a new API call.
  const categoryOptions = (() => {
    const defaults = new Set(NOTE_CATEGORIES.map(c => c.key));
    const used = [...new Set((notes || []).map(n => n.category).filter(Boolean))]
      .filter(cat => !defaults.has(cat));
    return [...NOTE_CATEGORIES, ...used.map(cat => ({ key: cat, label: `🏷️ ${cat}` }))];
  })();

  const toast = useToast();
  const [error, setError] = useState(false);
  const [openSignal, setOpenSignal] = useState(0);

  const stampRef = useRef(null);       // fingerprint of the list on screen (see /api/notes?stamp=1)
  const load = useCallback(async (archived = showArchived) => {
    try {
      const data = await apiGet(`/api/notes?archived=${archived}`);
      setError(false);
      stampRef.current = data.stamp ?? null;
      const next = withoutPending(data.notes);
      setNotes(prev => mergeKeepFull(prev, next, editingIds.current));       // a refresh brings previews again: keep the full text already fetched
    } catch (e) {
      // A failed background refresh must not wipe notes already on screen.
      if (e.message !== 'unauthorized') setNotes(prev => { if (prev === null) setError(true); return prev; });
    }
  }, [showArchived]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const t = search.trim();
    if (t.length < 2) { setHits(h => (h.q ? { q: '', ids: new Set() } : h)); return undefined; }
    let live = true;
    const timer = setTimeout(async () => {
      try {
        const d = await apiGet(`/api/notes?q=${encodeURIComponent(t)}&archived=${showArchived}&limit=50`);
        if (live) setHits({ q: t, ids: new Set((d.notes || []).map(n => n.id)) });
      } catch { /* the page still matches what it has */ }
    }, 350);
    return () => { live = false; clearTimeout(timer); };
  }, [search, showArchived]);
  // "＋ หน้าย่อย": once the page of that note is open, the composer opens on it
  useEffect(() => {
    if (addIn && notes !== null && curId === addIn) { setAddIn(null); setOpenSignal(n => n + 1); }
  }, [addIn, curId, notes]);
  // a link from the bot to a note that sits inside another note opens that page first (so the note is on screen to open)
  const deepDone = useRef(null);
  useEffect(() => {
    if (!autoEditId || notes === null || deepDone.current === autoEditId) return;
    deepDone.current = autoEditId;
    const n = byId.get(autoEditId); const pid = n ? parentOf(n, byId) : null;
    if (pid != null && String(pid) !== String(curId)) router.replace(`/dashboard?p=${encodeURIComponent(pid)}&id=${encodeURIComponent(autoEditId)}`);
  }, [autoEditId, notes, byId, curId, router]);
  // One-time (per device) clean-up: photos attached before photos became private lose their "anyone with the link" access.
  const privacyRan = useRef(false);
  useEffect(() => {
    if (notes === null || privacyRan.current) return;
    privacyRan.current = true;
    (async () => {
      try {
        if (localStorage.getItem('jarvis-photos-private-v1') === '1') return;
        let offset = 0;
        for (let i = 0; i < 100; i++) {
          const res = await fetch('/api/notes/images/privatize', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ offset }) });
          if (!res.ok) return;                                    // not connected to Google / offline: try again next visit
          const d = await res.json();
          if (d.done) { if (!d.failed) localStorage.setItem('jarvis-photos-private-v1', '1'); return; }
          offset = d.next;
        }
      } catch { /* try again next visit */ }
    })();
  }, [notes]);
  // ?new=1 (Today's quick-add button, the installed app's "จดโน้ต" shortcut) opens the composer ONCE and
  // is then removed from the address, so reloading / coming back never re-opens it.
  useEffect(() => {
    if (searchParams.get('new') !== '1') return;
    setOpenSignal(n => n + 1);
    window.history.replaceState(null, '', '/dashboard');
  }, [searchParams]);

  // Auto-refresh — a note added via the LINE bot shows up here without
  // a manual reload. Paused while the composer or any card is being
  // edited, or a drag is in progress — a poll mid-drag or mid-typing
  // would clobber unsaved local state.
  // Egress: this used to re-download EVERY note (text included) every 8 s. Now it asks for a tiny fingerprint (ids +
  // timestamps only), reloads the list only when that changed, and does nothing while the tab is in the background.
  useEffect(() => {
    let busy = false;
    const check = async () => {
      if (busy || document.visibilityState !== 'visible') return;
      if (composerEditing || editingIds.current.size > 0 || draggingRef.current) return;
      busy = true;
      try {
        const { stamp } = await apiGet(`/api/notes?stamp=1&archived=${showArchived}`);
        if (stampRef.current === null) stampRef.current = stamp;                       // (old server without a stamp) just remember it
        else if (stamp !== stampRef.current) await load();
      } catch { /* offline / signed out: try again next time */ }
      busy = false;
    };
    const timer = setInterval(check, 10000);
    const onVis = () => { if (document.visibilityState === 'visible') check(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', onVis); };
  }, [load, composerEditing, showArchived]);

  const setCardEditing = useCallback((id, isEditing) => {
    if (isEditing) editingIds.current.add(id); else editingIds.current.delete(id);
  }, []);

  // The list only has a PREVIEW of each note (partial: true). This fetches the whole text of those notes (→ Map id → note, or null if the
  // request failed) and puts it into the list, so the editor, export and copy never work from a truncated text.
  async function fetchFull(ids) {
    const need = [...new Set(ids)].filter(id => (notesRef.current || []).find(n => n.id === id)?.partial);
    const got = new Map();
    try {
      for (let i = 0; i < need.length; i += 30) {
        const d = await apiGet(`/api/notes?ids=${need.slice(i, i + 30).map(encodeURIComponent).join(',')}`);
        for (const n of d.notes || []) got.set(n.id, n);
      }
    } catch (e) {
      if (e.message !== 'unauthorized') toast.show('❌ เปิดโน้ตไม่สำเร็จ ตรวจอินเทอร์เน็ตแล้วลองอีกครั้ง', { tone: 'error' });
      return null;
    }
    if (got.size) setNotes(prev => prev?.map(n => (got.has(n.id) && n.partial ? { ...n, content: got.get(n.id).content, partial: false } : n)));
    return got;
  }
  // → true when this note's whole text is now in the list (already was, or fetched)
  async function ensureFull(id) {
    const n = (notesRef.current || []).find(x => x.id === id);
    if (!n) return false;
    if (!n.partial) return true;
    const got = await fetchFull([id]);
    if (!got?.has(id)) { if (got) toast.show('โน้ตนี้ไม่อยู่แล้ว (ถูกลบหรือย้ายไป)', { tone: 'error' }); return false; }
    return true;
  }
  // → the same notes with their whole text (export): null if it could not be fetched
  async function withFull(list) {
    if (!list.some(n => n.partial)) return list;
    const got = await fetchFull(list.filter(n => n.partial).map(n => n.id));
    if (!got) return null;
    return list.map(n => (got.has(n.id) ? { ...n, content: got.get(n.id).content, partial: false } : n));
  }

  // → the created note (so the composer can keep updating THAT note instead of making another), or null.
  // quiet: an automatic save in the background does not pop up errors on every pause in typing.
  async function createNote({ title, content, category, images, pinned, color }, { quiet = false } = {}) {
    let res;
    try {
      const body = JSON.stringify({ title, content, category, images, pinned, color, ...(curRef.current ? { parent_id: curRef.current } : {}) });
      res = await fetch('/api/notes', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
        keepalive: body.length < 60000,           // still delivered if the page is being closed / left (the draft is saved on pagehide)
      });
    } catch { if (!quiet) toast.show('❌ บันทึกไม่สำเร็จ', { tone: 'error' }); return null; }
    if (res.ok) { const d = await res.json().catch(() => ({})); load(); return d.note || null; }
    const data = await res.json().catch(() => ({}));
    if (quiet) return null;
    if (data.error === 'tree_not_ready') {
      toast.show('📄 ยังสร้างหน้าย่อยไม่ได้ — ผู้ดูแลต้องรัน note_tree.sql ในฐานข้อมูลก่อน', { tone: 'error', duration: 7000 });
    } else if (data.error === 'bad_parent') {
      toast.show('📄 หน้าแม่ถูกลบหรือย้ายไปแล้ว ลองเปิดหน้านี้ใหม่', { tone: 'error' });
    } else {
      toast.show('❌ บันทึกไม่สำเร็จ', { tone: 'error' });
    }
    return null;
  }

  // A draft that was already auto-saved and then thrown away (🗑️, or everything deleted): remove that copy too.
  async function discardNote(id) {
    setNotes(prev => prev?.filter(n => n.id !== id));
    try { await fetch(`/api/notes/${id}`, { method: 'DELETE', keepalive: true }); } catch { load(); }
  }

  // → true when the server has it. false when it could not be sent (connection dropped) — the caller keeps the change
  // marked "unsent" so the next save (✓, click-away, the connection coming back) sends it again instead of losing it.
  const offlineToastAt = useRef(0);
  async function updateNote(id, patch, force = false) {
    setNotes(prev => prev?.map(n => n.id === id ? { ...n, ...patch, ...('content' in patch ? { partial: false } : null) } : n));
    // in a group the editor says which version it opened, so a save over somebody else's newer one is caught (409) instead of overwriting it
    const base = space === 'group' && !force ? (notesRef.current || []).find(n => n.id === id)?.updated_at : null;
    const body = JSON.stringify(base ? { ...patch, base_updated_at: base } : force ? { ...patch, force: true } : patch);
    let res;
    try {
      res = await fetch(`/api/notes/${id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body,
        keepalive: body.length < 60000,
      });
    } catch {
      if (Date.now() - offlineToastAt.current > 20000) { offlineToastAt.current = Date.now(); toast.show('📶 อินเทอร์เน็ตหลุด — ที่แก้ไว้ยังอยู่ในหน้านี้ จะบันทึกให้เมื่อกลับมาออนไลน์ (หรือกด ✓)', { tone: 'warn', duration: 6000 }); }
      return false;
    }
    if (res.status === 409) {
      const j = await res.json().catch(() => ({}));
      if (j.error === 'conflict') { setConflict(c => c || { id, patch, by: j.by, current: j.current }); return true; }        // asked; the sheet decides what happens to this change
    }
    if (!res.ok) { load(); return false; }
    if (space === 'group' && ('content' in patch || 'title' in patch)) {
      const j = await res.clone().json().catch(() => null);
      if (j?.note?.updated_at) setNotes(prev => prev?.map(n => n.id === id ? { ...n, updated_at: j.note.updated_at } : n));
    }
    if ('archived' in patch || 'pinned' in patch) load();
    return true;
  }
  async function resolveConflict(choice) {
    const c = conflict; setConflict(null); if (!c) return;
    if (choice === 'mine') { await updateNote(c.id, c.patch, true); toast.show('บันทึกทับแล้ว'); return; }
    if (choice === 'copy') {
      let mine = (notesRef.current || []).find(n => n.id === c.id);
      if (mine?.partial && c.patch.content === undefined) {          // only a preview on screen: get the whole text before copying it
        const got = await fetchFull([mine.id]);
        if (!got?.has(mine.id)) { toast.show('❌ คัดลอกไม่สำเร็จ ลองอีกครั้งครับ', { tone: 'error' }); return; }
        mine = { ...mine, content: got.get(mine.id).content };
      }
      await fetch('/api/notes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: `${c.patch.title ?? mine?.title ?? ''} (ของฉัน)`.trim(), content: c.patch.content ?? mine?.content ?? '', category: mine?.category }) }).catch(() => {});
    }
    window.location.reload();                          // theirs: the page shows the saved version (and, for "copy", my version as a new note)
  }

  function deleteNote(id) {
    const note = (notes || []).find(n => n.id === id);
    if (!note) return;
    const below = descendantIds(id, kids).length;
    if (below > 0) { setKidsDel({ note, count: below }); return; }          // ask what happens to its sub-notes first
    runDelete(note, 'lift');
  }
  // mode 'lift': the sub-notes move up one level · 'delete': they go too. Either way: 6 seconds to undo.
  function runDelete(note, mode) {
    const id = note.id;
    const below = new Set(mode === 'delete' ? descendantIds(id, kids) : []);
    const goneKids = (notes || []).filter(n => below.has(n.id));
    const liftedIds = new Set(mode === 'lift' ? (kids.get(id) || []).map(k => k.id) : []);
    const up = note.parent_id && byId.has(note.parent_id) ? note.parent_id : null;
    const sorter = (a, b) => (b.pinned - a.pinned) || ((a.sort_order ?? 1e9) - (b.sort_order ?? 1e9));
    toast.undoableDelete({
      id,
      label: `ลบโน้ต${note.title ? ` “${note.title.slice(0, 24)}”` : ''}${below.size ? ` และหน้าย่อย ${below.size} หน้า` : ''}แล้ว`,
      remove: () => { setNotes(prev => prev?.filter(n => n.id !== id && !below.has(n.id)).map(n => (liftedIds.has(n.id) ? { ...n, parent_id: up } : n))); if (curRef.current === id || below.has(curRef.current)) goTo(up); },
      commit: async () => {
        try {
          const res = await fetch(`/api/notes/${id}?children=${mode}`, { method: 'DELETE', keepalive: true });
          if (!res.ok) throw new Error(String(res.status));
          load();
        } catch (e) { toast.show('❌ ลบไม่สำเร็จ', { tone: 'error' }); load(); }
      },
      restore: () => setNotes(prev => prev ? [...prev.map(n => (liftedIds.has(n.id) ? { ...n, parent_id: id } : n)), note, ...goneKids].sort(sorter) : prev),
    });
  }

  // 📂 move a note under another one (or back to the top level)
  async function moveNote(note, parentId) {
    setMoving(null);
    if ((parentId ?? null) === (note.parent_id ?? null)) return;
    setNotes(prev => prev?.map(n => (n.id === note.id ? { ...n, parent_id: parentId } : n)));
    let res = null;
    try { res = await fetch(`/api/notes/${note.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ parent_id: parentId }) }); } catch { /* offline */ }
    if (res?.ok) {
      const target = parentId ? byId.get(parentId) : null;
      toast.show(target ? `📂 ย้ายไปไว้ใต้ “${noteLabel(target).slice(0, 24)}” แล้ว` : '📂 ย้ายไประดับบนสุดแล้ว');
    } else {
      const j = await res?.json().catch(() => ({})) || {};
      toast.show(j.error === 'tree_not_ready' ? '📂 ยังย้ายไม่ได้ — ผู้ดูแลต้องรัน note_tree.sql ในฐานข้อมูลก่อน' : j.error === 'cycle' ? '📂 ย้ายไปไว้ใต้หน้าย่อยของตัวเองไม่ได้' : '❌ ย้ายไม่สำเร็จ', { tone: 'error', duration: 6000 });
    }
    load();
  }

  // Note → task / appointment: create the new item, then remove the note with the usual 6-second undo —
  // undoing brings the note back AND removes what was just created.
  function convertNote(note, toKind, payload, title) {
    return convertItem({
      toast, fromKind: 'note', toKind, item: note, title, payload,
      removeLocal: () => setNotes(prev => prev?.filter(n => n.id !== note.id)),
      restoreLocal: () => setNotes(prev => prev ? [...prev, note].sort((a, b) => (b.pinned - a.pinned) || ((a.sort_order ?? 1e9) - (b.sort_order ?? 1e9))) : prev),
      reload: load,
    });
  }

  // ---- select several notes → download as .md / delete ----
  const [sel, setSel] = useState(null);          // null = normal; Set of ids = select mode
  const [dlOpen, setDlOpen] = useState(false);       // the "download as .md / PDF" dialog
  const [pdfBusy, setPdfBusy] = useState(false);
  const selButton = useRef(false);
  const selection = {
    active: sel !== null, ids: sel,
    start: note => { selButton.current = !note; setSel(new Set(note ? [note.id] : [])); },
    toggle: note => setSel(prev => { const next = new Set(prev); next.has(note.id) ? next.delete(note.id) : next.add(note.id); return next.size === 0 && !selButton.current ? null : next; }),
  };
  const exitSelect = () => { selButton.current = false; setSel(null); setDlOpen(false); };
  useEffect(() => {                                   // Escape: close the download dialog first, then leave select mode
    if (sel === null) return undefined;
    const k = e => { if (e.key !== 'Escape') return; if (dlOpen) setDlOpen(false); else { selButton.current = false; setSel(null); } };
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, [sel === null, dlOpen]);   // eslint-disable-line react-hooks/exhaustive-deps
  const chosenNotes = () => filtered.filter(n => sel?.has(n.id));   // only what is on screen: never act on hidden (archived / filtered-out) selections

  function saveBlob(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
  }
  async function downloadMd(mode) {
    const picked = chosenNotes(); if (!picked.length) return;
    const list = await withFull(picked); if (!list) return;
    const enc = new TextEncoder();
    if (list.length === 1) {
      const f = notesToMarkdownFiles(list)[0];
      saveBlob(new Blob([f.text], { type: 'text/markdown;charset=utf-8' }), f.name);
    } else if (mode === 'zip') {
      const files = notesToMarkdownFiles(list).map(f => ({ name: f.name, data: enc.encode(f.text) }));
      saveBlob(new Blob([createZip(files)], { type: 'application/zip' }), `jarvis-notes-${localDay()}.zip`);
    } else {
      saveBlob(new Blob([notesToCombinedMarkdown(list)], { type: 'text/markdown;charset=utf-8' }), `jarvis-notes-${localDay()}.md`);
    }
    toast.show(`⬇️ ดาวน์โหลด ${list.length} โน้ตเป็น Markdown แล้ว`);
    exitSelect();
  }
  // the PDF is drawn here in the browser (pictures placed between rows come out between the rows)
  async function downloadPdf(mode) {
    const picked = chosenNotes(); if (!picked.length || pdfBusy) return;
    setDlOpen(false); setPdfBusy(true); toast.show('⏳ กำลังสร้าง PDF…');
    try {
      const list = await withFull(picked); if (!list) throw new Error('fetch');
      const imageUrl = id => `/api/notes/images/${encodeURIComponent(id)}`;
      if (list.length > 1 && mode === 'zip') {
        const files = [], names = new Map();
        for (const n of list) {
          const base = safeFileName(n.title || String(n.content || '').split('\n').find(l => l.trim()) || 'โน้ต'), k = names.get(base) || 0; names.set(base, k + 1);
          files.push({ name: `${k ? `${base} (${k + 1})` : base}.pdf`, data: await notesToPdf([n], { imageUrl }) });
        }
        saveBlob(new Blob([createZip(files)], { type: 'application/zip' }), `jarvis-notes-pdf-${localDay()}.zip`);
      } else {
        const bytes = await notesToPdf(list, { imageUrl });
        const one = list.length === 1;
        saveBlob(new Blob([bytes], { type: 'application/pdf' }), one ? `${safeFileName(list[0].title || String(list[0].content || '').split('\n').find(l => l.trim()) || 'โน้ต')}.pdf` : `jarvis-notes-${localDay()}.pdf`);
      }
      toast.show(`📕 ดาวน์โหลด ${list.length} โน้ตเป็น PDF แล้ว`);
      exitSelect();
    } catch { toast.show('สร้าง PDF ไม่สำเร็จ ลองอีกครั้งครับ'); } finally { setPdfBusy(false); }
  }
  async function deleteSelected() {
    const ids = chosenNotes().map(n => n.id); if (!ids.length) return;
    if (!confirm(`ลบ ${ids.length} โน้ตใช่ไหมครับ? (ลบแล้วกู้คืนไม่ได้)`)) return;
    const done = [];
    for (let i = 0; i < ids.length; i += 3) {
      await Promise.all(ids.slice(i, i + 3).map(async id => {
        try { const r = await fetch(`/api/notes/${id}`, { method: 'DELETE' }); if (r.ok) done.push(id); } catch { /* counted as failed */ }
      }));
    }
    setNotes(prev => prev?.filter(n => !done.includes(n.id)));
    exitSelect();
    load();                                           // sub-notes of a deleted note moved up one level
    toast.show(done.length === ids.length ? `🗑️ ลบ ${done.length} โน้ตแล้ว` : `ลบได้ ${done.length} จาก ${ids.length} โน้ต — ที่เหลือลบไม่สำเร็จ`, done.length === ids.length ? undefined : { tone: 'error' });
  }

  async function reorderSection(reordered, sectionIds, opts = {}) {
    // `reordered` is the new order for just the items in ONE section
    // (pinned-only, or one category group) — rebuild the notes array
    // with those items sitting in the SAME slots they originally
    // occupied, but filled in in their new relative order; anything
    // outside this section stays exactly where it was.
    //
    // This used to only tag each note with its new `sort_order` VALUE
    // without ever touching the array's actual element order — so
    // every derived view (`pinned`/`others`/`grouped`, all plain
    // .filter() calls that preserve whatever order the source array
    // is already in) kept rendering the OLD order every time, making
    // the drag look like it had no effect at all, live or after
    // release, even though the field value itself was being updated
    // correctly under the hood.
    const reorderedIter = reordered[Symbol.iterator]();
    setNotes(prev => prev?.map(n => sectionIds.has(n.id) ? reorderedIter.next().value : n));
    if (opts.silent) return; // live drag feedback only — don't hit the network on every pixel of movement
    await Promise.all(reordered.map((n, i) =>
      fetch(`/api/notes/${n.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sort_order: i }),
      })
    ));
  }

  // the page being looked at shows its own sub-notes; searching looks through ALL notes (each result shows where it lives)
  const searching = !!search.trim();
  const level = (notes || []).filter(n => parentOf(n, byId) === (cur ? cur.id : null));
  // the list holds only previews of long notes, so the database searches the whole text (`hits`) and the page also matches what it has at once
  const hitIds = hits.q === search.trim() ? hits.ids : null;
  const filtered = (searching ? (notes || []) : level).filter(n =>
    !searching || `${n.title} ${n.content}`.toLowerCase().includes(search.toLowerCase()) || !!hitIds?.has(n.id)
  );
  const treeApi = {
    count: id => (kids.get(id) || []).length, open: goTo, showPath: searching,
    pathText: id => pathOf(id, byId).slice(0, -1).map(n => noteLabel(n).slice(0, 22)).join(' › '),
    move: setMoving, addChild: id => { setAddIn(id); goTo(id); },
  };
  const visibleSelCount = sel ? filtered.filter(n => sel.has(n.id)).length : 0;
  const ordered = sortNotes(filtered, sortKey, id => (editingIds.current.has(id) ? lastStamp.current.get(id) : undefined));
  for (const n of filtered) if (!editingIds.current.has(n.id)) lastStamp.current.set(n.id, n.updated_at);
  const pinned = ordered.filter(n => n.pinned);
  const others = ordered.filter(n => !n.pinned);

  const grouped = {};
  for (const n of ordered) {
    const key = n.category || 'general';
    (grouped[key] = grouped[key] || []).push(n);
  }

  return (
    <FullCtx.Provider value={ensureFull}>
    <main className="page page-wide">
      <DashNav />
      <h1 className="page-title">📝 โน้ตของฉัน</h1>
      {status && <p className="text-white-muted" style={{ marginBottom: '0.8rem' }}>{status}</p>}

      <div className="notes-split">
      <TreePanel notes={notes || []} curId={cur ? cur.id : null} onGo={goTo} cmp={treeCmp} />
      <div className="notes-main">
          {cur && !searching && <Crumbs path={curPath} onGo={goTo} />}
          <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '1rem', flexWrap: 'wrap', alignItems: 'center' }}>
            <div className="note-search-wrap">
              <input className="glass-input" placeholder="🔍 ค้นหาโน้ต..." value={search}
                onChange={e => setSearch(e.target.value)} style={{ width: '100%', paddingRight: '2.6rem' }} />
              <SortMenu inField options={SORT_OPTIONS} value={sortKey} onChange={pickSort} />
            </div>
            <div className="dash-nav" style={{ margin: 0, padding: 0 }}>
              <span className={`dash-nav-item${viewMode === 'all' ? ' active' : ''}`} style={{ cursor: 'pointer' }} onClick={() => setViewMode('all')}>📌 ทั้งหมด</span>
              <span className={`dash-nav-item${viewMode === 'grouped' ? ' active' : ''}`} style={{ cursor: 'pointer' }} onClick={() => setViewMode('grouped')}>🗂️ แยกตามหมวด</span>
            </div>
            {(notes?.length || 0) > 0 && <button className="glass-btn-outline" style={sel !== null ? { visibility: 'hidden' } : undefined} tabIndex={sel !== null ? -1 : 0} aria-hidden={sel !== null} onClick={() => selection.start(null)}>☑️ เลือก</button>}   {/* hidden, not removed: removing it would re-wrap this row and shift the list under a finger that is still down */}
            <button className="glass-btn-outline" onClick={() => { const v = !showArchived; setShowArchived(v); load(v); }}>
              {showArchived ? '⬅️ กลับไปโน้ตปกติ' : '🗄️ ดูคลังเก็บ'}
            </button>
          </div>

          {sel !== null && (
            <div className="file-selbar" role="toolbar" aria-label="เลือกหลายโน้ต">
              <button type="button" className="fsb-x" onClick={exitSelect} aria-label="ยกเลิกการเลือก">✕</button>
              <b className="fsb-count">เลือก {visibleSelCount}</b>
              <button type="button" className="fsb-btn" onClick={() => setSel(prev => { const next = new Set(prev); const all = filtered.length > 0 && filtered.every(n => next.has(n.id)); filtered.forEach(n => (all ? next.delete(n.id) : next.add(n.id))); return next; })}>{filtered.length > 0 && filtered.every(n => sel.has(n.id)) ? 'ไม่เลือกเลย' : 'ทั้งหมด'}</button>
              <span style={{ flex: 1 }} />
              <button type="button" className="fsb-btn" disabled={!visibleSelCount || pdfBusy} onClick={() => setDlOpen(true)}>{pdfBusy ? '⏳' : '⬇️'} ดาวน์โหลด</button>
              <button type="button" className="fsb-btn danger" disabled={!visibleSelCount} onClick={deleteSelected}>🗑️ ลบ</button>
            </div>
          )}
          {dlOpen && <DownloadSheet count={visibleSelCount} onClose={() => setDlOpen(false)} onPick={(fmt, pack) => (fmt === 'pdf' ? downloadPdf(pack) : downloadMd(pack))} />}

          {cur && !searching && (
            <>
              <div className="note-level-label">📄 หน้านี้</div>
              <div className="note-page-head">
                <NoteCard note={cur} isHead tree={treeApi} onUpdate={updateNote} onDelete={deleteNote} onConvert={convertNote} selection={null} onEditingChange={setCardEditing} autoEditId={autoEditId} categories={categoryOptions} />
              </div>
              <div className="note-level-label">หน้าย่อย <span className="count">({level.length})</span></div>
              {level.length === 0 && <p className="note-empty-sub">ยังไม่มีหน้าย่อย — กดปุ่ม ＋ ด้านล่างเพื่อเพิ่มหน้าย่อยในหน้านี้</p>}
            </>
          )}
          {searching && <div className="note-level-label">🔍 ผลค้นหาจากทุกหน้า <span className="count">({filtered.length})</span></div>}

          {!showArchived && <Composer onCreate={createNote} onUpdate={updateNote} onDiscard={discardNote} onEditingChange={setComposerEditing} categories={categoryOptions} openSignal={openSignal} />}

          {error && <ErrorState onRetry={() => { setError(false); load(); }} />}
          {!error && notes === null && <ListSkeleton rows={4} height={72} />}
          {notes?.length === 0 && !cur && <p className="text-white-muted">{showArchived ? 'ยังไม่มีโน้ตในคลังเก็บ' : 'ยังไม่มีโน้ตครับ ลองจดดูได้เลย'}</p>}

          {viewMode === 'all' && (
            <>
              {pinned.length > 0 && (
                <>
                  <div className="text-white-muted" style={{ marginBottom: '0.5rem', fontWeight: 600 }}>📌 ปักหมุด</div>
                  <DraggableSection tree={treeApi} canDrag={sortKey === 'manual'} notes={pinned} onUpdate={updateNote} onDelete={deleteNote} onConvert={convertNote} selection={selection} onEditingChange={setCardEditing} autoEditId={autoEditId} categories={categoryOptions}
                    onDragStateChange={(v) => { draggingRef.current = v; }}
                    onReorder={(r, opts) => reorderSection(r, new Set(pinned.map(n => n.id)), opts)} />
                  {others.length > 0 && <div className="text-white-muted" style={{ margin: '1rem 0 0.5rem', fontWeight: 600 }}>อื่นๆ</div>}
                </>
              )}
              <DraggableSection tree={treeApi} canDrag={sortKey === 'manual'} notes={others} onUpdate={updateNote} onDelete={deleteNote} onConvert={convertNote} selection={selection} onEditingChange={setCardEditing} autoEditId={autoEditId} categories={categoryOptions}
                onDragStateChange={(v) => { draggingRef.current = v; }}
                onReorder={(r, opts) => reorderSection(r, new Set(others.map(n => n.id)), opts)} />
            </>
          )}

          {viewMode === 'grouped' && Object.entries(grouped).map(([category, catNotes]) => (
            <div key={category} style={{ marginBottom: '1.5rem' }}>
              <div className="text-white-muted" style={{ marginBottom: '0.5rem', fontWeight: 600 }}>
                🏷️ {categoryLabel(category)} <span style={{ opacity: 0.7 }}>({catNotes.length})</span>
              </div>
              <DraggableSection tree={treeApi} canDrag={sortKey === 'manual'} notes={catNotes} onUpdate={updateNote} onDelete={deleteNote} onConvert={convertNote} selection={selection} onEditingChange={setCardEditing} autoEditId={autoEditId} categories={categoryOptions}
                onDragStateChange={(v) => { draggingRef.current = v; }}
                onReorder={(r, opts) => reorderSection(r, new Set(catNotes.map(n => n.id)), opts)} />
            </div>
          ))}
      </div>
      </div>
      {moving && <MoveSheet notes={notes || []} moving={moving} cmp={treeCmp} onPick={pid => moveNote(moving, pid)} onClose={() => setMoving(null)} />}
      {kidsDel && <DeleteWithKidsSheet note={kidsDel.note} count={kidsDel.count} onClose={() => setKidsDel(null)} onLift={() => { const n = kidsDel.note; setKidsDel(null); runDelete(n, 'lift'); }} onAll={() => { const n = kidsDel.note; setKidsDel(null); runDelete(n, 'delete'); }} />}
      {conflict && (
        <div className="space-overlay" style={{ zIndex: 5000 }} role="dialog" aria-label="มีคนแก้โน้ตนี้ไปแล้ว" data-act="conflict-sheet">
          <div className="space-sheet" onClick={e => e.stopPropagation()}>
            <div className="space-title">⚠️ {conflict.by} แก้โน้ตนี้ไปก่อนแล้ว</div>
            <p className="muted" style={{ margin: '0 0 0.6rem' }}>ถ้าบันทึกทับ ที่เขาแก้จะหายไป เลือกวิธีที่ต้องการ</p>
            <button type="button" className="space-opt" data-act="conflict-copy" onClick={() => resolveConflict('copy')}><span>📄</span><span><b>เก็บของฉันเป็นโน้ตใหม่</b><small>ไม่มีอะไรหาย — โน้ตเดิมเป็นฉบับของเขา</small></span></button>
            <button type="button" className="space-opt" data-act="conflict-theirs" onClick={() => resolveConflict('theirs')}><span>↩️</span><span><b>ใช้ฉบับของเขา</b><small>ทิ้งที่ฉันแก้ในโน้ตนี้</small></span></button>
            <button type="button" className="space-opt" data-act="conflict-mine" onClick={() => resolveConflict('mine')}><span>✍️</span><span><b>บันทึกทับด้วยของฉัน</b><small>ที่เขาแก้จะถูกแทนที่</small></span></button>
          </div>
        </div>
      )}
      {!showArchived && <Fab onClick={() => setOpenSignal(n => n + 1)} label="จดโน้ตใหม่" />}
    </main>
    </FullCtx.Provider>
  );
}
