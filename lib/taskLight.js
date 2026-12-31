// lib/taskLight.js — "light" tasks for the lists (see list_light.sql): only the first 200 characters of the details, flagged
// `partial: true`, plus how far the whole checklist is (`checks`: "2/5"). The full text is fetched before a task is opened or converted.
import { checkCounts } from './taskChecks.js';
import { PREVIEW_CHARS } from './noteLight.js';

export function toLightTask(row) {
  if (!row) return row;
  const { details_preview: preview, details_checks: checks, ...rest } = row;
  if (preview === undefined || preview === null) return { ...rest, partial: false };
  return { ...rest, details: preview, partial: preview.length >= PREVIEW_CHARS, ...(checks ? { checks } : null) };
}

// → { done, total, pct }: counted from the text when we have all of it, else what the database counted
export function taskCounts(task) {
  if (!task?.partial) return checkCounts(task?.details);
  const m = /^(\d+)\/(\d+)$/.exec(task.checks || '');
  const done = m ? Number(m[1]) : 0, total = m ? Number(m[2]) : 0;
  return { done, total, pct: total ? Math.round((done / total) * 100) : 0 };
}
