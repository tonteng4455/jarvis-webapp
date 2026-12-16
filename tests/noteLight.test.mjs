import test from 'node:test';
import assert from 'node:assert/strict';
import { PREVIEW_CHARS, toLightNote, searchTerm, mergeKeepFull, isWhole } from '../lib/noteLight.js';

const long = 'ก'.repeat(PREVIEW_CHARS);

test('a row with content_preview becomes a light note: text = the preview, flagged partial only when it may be cut', () => {
  assert.deepEqual(toLightNote({ id: 1, title: 't', content_preview: 'short' }), { id: 1, title: 't', content: 'short', partial: false });
  const l = toLightNote({ id: 2, content_preview: long });
  assert.equal(l.content, long); assert.equal(l.partial, true); assert.ok(!('content_preview' in l));
});

test('before note_preview.sql is run the row carries the whole text and nothing changes: partial is false', () => {
  assert.deepEqual(toLightNote({ id: 3, content: 'a whole note' }), { id: 3, content: 'a whole note', partial: false });
  assert.deepEqual(toLightNote({ id: 4, content: null }), { id: 4, content: '', partial: false });
});

test('searchTerm: wildcards / quotes / commas / brackets are removed, a 1-character term is not searched', () => {
  assert.equal(searchTerm('  ไวไฟ  '), 'ไวไฟ');
  assert.equal(searchTerm('50%_off,"x"(y)*'), '50 off x y');
  assert.equal(searchTerm('a'), '');
  assert.equal(searchTerm(null), '');
  assert.equal(searchTerm('x'.repeat(200)).length, 60);
});

test('mergeKeepFull: a refresh keeps the full text already fetched while the note is unchanged', () => {
  const prev = [{ id: 1, updated_at: 'u1', content: 'WHOLE TEXT', partial: false }, { id: 2, updated_at: 'u1', content: 'pre', partial: true }];
  const next = [{ id: 1, updated_at: 'u1', content: 'WHO', partial: true }, { id: 2, updated_at: 'u1', content: 'pre', partial: true }, { id: 3, updated_at: 'u9', content: 'new', partial: false }];
  const out = mergeKeepFull(prev, next);
  assert.equal(out[0].content, 'WHOLE TEXT'); assert.equal(out[0].partial, false);
  assert.equal(out[1].partial, true);
  assert.equal(out[2].id, 3);
});

test('mergeKeepFull: a note changed elsewhere (new updated_at) is a preview again — unless it is open in an editor', () => {
  const prev = [{ id: 1, updated_at: 'u1', content: 'MY WHOLE TEXT', partial: false }];
  const next = [{ id: 1, updated_at: 'u2', content: 'MY', partial: true }];
  assert.equal(mergeKeepFull(prev, next)[0].partial, true);
  const kept = mergeKeepFull(prev, next, new Set([1]))[0];
  assert.equal(kept.content, 'MY WHOLE TEXT'); assert.equal(kept.partial, false);
});

test('mergeKeepFull with nothing before it returns the new list; isWhole tells a preview from a whole note', () => {
  const next = [{ id: 1, partial: true }];
  assert.equal(mergeKeepFull(null, next), next);
  assert.equal(isWhole({ partial: false }), true); assert.equal(isWhole({}), true); assert.equal(isWhole({ partial: true }), false); assert.equal(isWhole(null), false);
});
