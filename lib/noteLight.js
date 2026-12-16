// lib/noteLight.js — "light" notes for the list pages (less data out of Supabase = less egress).
//
// The notes LIST used to download every note's full text on every load. Now the list carries only the first PREVIEW_CHARS
// characters of each note (a computed column `content_preview`, see note_preview.sql) and says so with `partial: true`;
// the full text is fetched when a note is opened, exported or converted. Pure functions — no React / DOM / network.

export const PREVIEW_CHARS = 200;

// one database row → what the list API sends.
//  · row with `content_preview` (note_preview.sql has been run): { …, content: <first 200 chars>, partial: <maybe more> }
//  · row with the full `content` (the SQL has not been run yet): sent as it always was, partial: false
export function toLightNote(row) {
  if (!row) return row;
  const { content_preview: preview, content, ...rest } = row;
  if (preview !== undefined && preview !== null) return { ...rest, content: String(preview), partial: String(preview).length >= PREVIEW_CHARS };
  return { ...rest, content: content ?? '', partial: false };
}

// a search term made safe for a PostgREST ilike filter (no wildcards, quotes, commas or brackets), or '' when it is too short to search for
export function searchTerm(q) {
  const t = String(q ?? '').replace(/[%_\\",()*]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  return t.length >= 2 ? t : '';
}

// A reloaded list is all previews again. Keep the full text we already fetched while the note is unchanged
// (same updated_at) or open in an editor (`keep`), so a background refresh never throws a note's text away
// — and never hands an editor a truncated copy.
export function mergeKeepFull(prev, next, keep = new Set()) {
  if (!Array.isArray(prev) || !prev.length) return next;
  const old = new Map(prev.map(n => [n.id, n]));
  return next.map(n => {
    const o = old.get(n.id);
    if (!o || o.partial) return n;
    if (keep.has(n.id) || o.updated_at === n.updated_at) return { ...n, content: o.content, partial: false };
    return n;
  });
}

// a note's text is whole only when it is not a preview
export const isWhole = n => !!n && n.partial !== true;
