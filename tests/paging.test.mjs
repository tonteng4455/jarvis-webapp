import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_LIMIT, addNew, askWithout, cut, readPage, rowsByIds, sumExpenses, thaiMonth } from '../lib/paging.js';
import { taskCounts, toLightTask } from '../lib/taskLight.js';

test('readPage: without limit there is no page (an older copy of the app gets the whole list); values are kept in range', () => {
  assert.equal(readPage(new URLSearchParams('archived=false')), null);
  assert.deepEqual(readPage(new URLSearchParams('limit=50&offset=100&sort=due')), { limit: 50, offset: 100, sort: 'due' });
  assert.deepEqual(readPage(new URLSearchParams('limit=99999&offset=-5')), { limit: MAX_LIMIT, offset: 0, sort: '' });
});

test('cut: the extra row only says there is more', () => {
  assert.deepEqual(cut([1, 2, 3], 2), { rows: [1, 2], more: true });
  assert.deepEqual(cut([1, 2], 2), { rows: [1, 2], more: false });
  assert.deepEqual(cut(null, 2), { rows: [], more: false });
});

test('addNew: rows already on screen are kept as they are, repeated ones are not added twice', () => {
  const prev = [{ id: 1, done: true }, { id: 2 }];
  assert.deepEqual(addNew(prev, [{ id: 1, done: false }, { id: 3 }, { id: 3 }]), [{ id: 1, done: true }, { id: 2 }, { id: 3 }]);
  assert.equal(addNew(prev, [{ id: 2 }]), prev);
  assert.equal(addNew([{ id: 1, key: '1@a' }], [{ id: 1, key: '1@b' }], e => e.key).length, 2);
});

test('rowsByIds: small groups, the order asked for, rows that are gone are left out', async () => {
  const asked = [];
  const r = await rowsByIds(async ids => { asked.push(ids.length); return { data: ids.filter(i => i !== 2).map(id => ({ id })).reverse(), error: null }; }, [3, 1, 2, 5], 3);
  assert.deepEqual(asked, [3, 1]);
  assert.deepEqual(r.data.map(x => x.id), [3, 1, 5]);
});

test('askWithout: drops exactly the column the database names — not the one its hint suggests — and remembers it', async () => {
  const missing = new Set(); let calls = 0;
  const run = gone => { calls++; return Promise.resolve(gone.has('done_at') ? { data: 'ok', error: null } : { data: null, error: { message: 'column tasks.done_at does not exist', hint: 'Perhaps you meant to reference the column "tasks.due_at".' } }); };
  assert.equal((await askWithout(missing, ['due_at', 'done_at'], run)).data, 'ok');
  assert.deepEqual([...missing], ['done_at']); assert.equal(calls, 2);
  const other = await askWithout(new Set(), ['due_at'], () => Promise.resolve({ data: null, error: { message: 'connection lost' } }));
  assert.equal(other.error.message, 'connection lost');
  // "details_preview" missing must not be read as "details" missing
  const m2 = new Set();
  await askWithout(m2, ['details', 'details_preview'], gone => Promise.resolve(gone.has('details_preview') ? { data: 1 } : { error: { message: 'column tasks.details_preview does not exist' } }));
  assert.deepEqual([...m2], ['details_preview']);
});

test('thaiMonth: the month in Thai time, also across the end of a year', () => {
  assert.deepEqual(thaiMonth(Date.parse('2026-12-31T16:59:00Z')), { from: '2026-11-30T17:00:00.000Z', to: '2026-12-31T17:00:00.000Z' });
  assert.deepEqual(thaiMonth(Date.parse('2026-12-31T17:00:00Z')), { from: '2026-12-31T17:00:00.000Z', to: '2027-01-31T17:00:00.000Z' });
});

test('sumExpenses: net over everything, this month apart, categories once each', () => {
  const m = { from: '2026-11-30T17:00:00.000Z', to: '2026-12-31T17:00:00.000Z' };
  const t = sumExpenses([{ type: 'income', amount: '100', category: 'a', created_at: '2026-12-05T00:00:00Z' }, { type: 'expense', amount: 30, category: 'b', created_at: '2026-12-06T00:00:00Z' }, { type: 'expense', amount: 5, category: 'b', created_at: '2026-01-01T00:00:00Z' }], m);
  assert.deepEqual(t, { count: 3, net: 65, monthIn: 100, monthOut: 30, categories: ['a', 'b'] });
});

test('light tasks: cut details are flagged, and the checklist progress comes from the database count', () => {
  const long = toLightTask({ id: 1, details_preview: 'ก'.repeat(200), details_checks: '2/5' });
  assert.equal(long.partial, true); assert.ok(!('details_preview' in long));
  assert.deepEqual(taskCounts(long), { done: 2, total: 5, pct: 40 });
  const short = toLightTask({ id: 2, details_preview: '[x] a\n[ ] b', details_checks: '1/2' });
  assert.equal(short.partial, false); assert.deepEqual(taskCounts(short), { done: 1, total: 2, pct: 50 });
  assert.deepEqual(toLightTask({ id: 3, details: 'whole' }), { id: 3, details: 'whole', partial: false });
  assert.equal(taskCounts({ partial: true, details: 'x' }).total, 0);
});
