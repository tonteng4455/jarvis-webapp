'use client';
// app/dashboard/_paged.jsx — a list that loads bit by bit: the first page at once, the next one when the person scrolls near the end.
// Used by tasks, money and past appointments (the API side: lib/paging.js).

import { useCallback, useEffect, useRef, useState } from 'react';
import { apiGet, pendingDeletes } from './_ui';
import { MAX_LIMIT, PAGE_SIZE, addNew } from '../../lib/paging';

const staying = (rows, keyOf) => rows.filter(r => !pendingDeletes.has(String(r.id)) && !pendingDeletes.has(String(keyOf(r))));      // not the ones just deleted (still undo-able)

// path   '/api/tasks'          field  the list's name in the answer ('tasks')
// scope  the filter, as query text ('archived=false')      sort  the chosen order
// enabled false = wait (the saved sort has not been read yet, or this list is not on screen)
// covers(loaded, wanted) → the rows of `loaded` include all rows of `wanted` (then nothing is fetched when everything is already here)
// keep(loaded, wanted) → keep showing the old rows until the new ones arrive (else: the skeleton)
// onPage(data, first)          every answer from the server
export function usePagedList({ path, field, scope, sort, enabled = true, keyOf = r => r.id, covers = (a, b) => a === b, keep = (a, b) => a === b, onPage }) {
  const [items, setItems] = useState(null);
  const [error, setError] = useState(false);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);          // the next page is on its way
  const [stuck, setStuck] = useState(false);        // …and it failed: ask for a tap instead of trying for ever
  const cur = useRef({}); cur.current = { path, field, scope, sort, keyOf, covers, keep, onPage };
  const st = useRef({ loaded: 0, scope: null, more: false, dirty: false, ticket: 0, first: false, next: false }).current;
  const url = (offset, limit) => { const c = cur.current; return `${c.path}?${c.scope ? c.scope + '&' : ''}sort=${c.sort}&offset=${offset}&limit=${limit}`; };
  const setHasMore = v => { st.more = v; setMore(v); };

  // the list from its start, as far as it had been scrolled
  const refresh = useCallback(async () => {
    const mine = ++st.ticket, c = cur.current;
    st.first = true; st.next = false; setBusy(false); setStuck(false); setError(false);
    try {
      const d = await apiGet(url(0, Math.min(MAX_LIMIT, Math.max(PAGE_SIZE, st.loaded))));
      if (mine !== st.ticket) return;
      const rows = staying(d[c.field], c.keyOf);
      st.loaded = d[c.field].length; st.scope = c.scope; st.dirty = rows.length < d[c.field].length;       // (one of them is about to be deleted: the rows after it will move up)
      setItems(rows); setHasMore(!!d.more);
      c.onPage?.(d, true);
    } catch (e) { if (mine === st.ticket && e.message !== 'unauthorized') setError(true); }
    finally { if (mine === st.ticket) st.first = false; }
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps

  const loadMore = useCallback(async () => {
    if (st.first || st.next || !st.more) return;
    const mine = st.ticket, c = cur.current;
    st.next = true; setBusy(true); setStuck(false);
    try {
      // something here was changed since the last page (a task ticked, an entry deleted…): rows may have moved up past the place we
      // stopped at, so read again from the start and add whatever is not on screen yet — nothing gets skipped
      const again = st.dirty && st.loaded + PAGE_SIZE <= MAX_LIMIT;
      if (again) st.dirty = false;
      const d = await apiGet(again ? url(0, st.loaded + PAGE_SIZE) : url(st.loaded, PAGE_SIZE));
      if (mine !== st.ticket) return;
      st.loaded = again ? d[c.field].length : st.loaded + d[c.field].length;
      const rows = staying(d[c.field], c.keyOf);
      if (rows.length < d[c.field].length) st.dirty = true;
      setItems(prev => addNew(prev, rows, c.keyOf));
      setHasMore(!!d.more && d[c.field].length > 0);
      c.onPage?.(d, false);
    } catch (e) { if (mine === st.ticket && e.message !== 'unauthorized') { st.dirty = true; setStuck(true); } }
    finally { if (mine === st.ticket) { st.next = false; setBusy(false); } }
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!enabled) return;
    const c = cur.current;
    if (st.scope !== null && !st.more && !st.first && c.covers(st.scope, scope)) return;       // everything is here already: the page re-orders it itself
    if (st.scope !== null && !c.keep(st.scope, scope)) setItems(null);
    st.loaded = 0; setHasMore(false);
    refresh();
  }, [enabled, scope, sort, refresh]);   // eslint-disable-line react-hooks/exhaustive-deps

  // a change made on this page: shown at once, and remembered so that the next page does not skip anything
  // (moves = false: only what a row carries is filled in, its place in the list stays the same)
  const mutate = useCallback((fn, moves = true) => { if (moves) st.dirty = true; setItems(fn); }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  const retry = useCallback(() => { setItems(null); refresh(); }, [refresh]);

  return { items, mutate, error, refresh, retry, more, busy, stuck, loadMore };
}

// put at the end of the list: asks for the next page a little before the person gets there
export function ScrollMore({ list }) {
  const ref = useRef(null);
  const { more, busy, stuck, loadMore, items } = list;
  const count = items?.length || 0;
  useEffect(() => {
    const el = ref.current;
    if (!el || !more || stuck || typeof IntersectionObserver === 'undefined') return undefined;
    const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) loadMore(); }, { rootMargin: '600px 0px' });
    io.observe(el);                                  // (made again after every page: it also fires when the end is still on screen)
    return () => io.disconnect();
  }, [more, stuck, busy, count, loadMore]);
  if (!more) return null;
  return (
    <div ref={ref} data-act="scroll-more" className="muted" style={{ textAlign: 'center', padding: '0.9rem 0', minHeight: 44 }} aria-live="polite">
      {stuck ? <button type="button" className="glass-btn-outline" onClick={loadMore}>โหลดต่อไม่สำเร็จ — แตะเพื่อลองอีกครั้ง</button> : busy ? 'กำลังโหลดเพิ่ม…' : ''}
    </div>
  );
}
