import test from 'node:test';
import assert from 'node:assert/strict';
import { selectFile, selectedFileEntries } from './fileSelection.js';

const entries = [
  { name: 'z.txt', kind: '-' },
  { name: 'a.txt', kind: '-' },
  { name: 'Folder', kind: 'd' },
  { name: 'b.txt', kind: '-' }
];

test('plain clicks replace selection; Command, Control and checkboxes toggle individual items', () => {
  let selection = selectFile(entries, null, 'a.txt');
  selection = selectFile(entries, selection, 'z.txt', { metaKey: true });
  assert.deepEqual(selection.names, ['a.txt', 'z.txt']);
  selection = selectFile(entries, selection, 'b.txt', { ctrlKey: true });
  selection = selectFile(entries, selection, 'a.txt', { toggle: true });
  assert.deepEqual(selection.names, ['z.txt', 'b.txt']);
  assert.deepEqual(selectFile(entries, selection, 'Folder').names, ['Folder']);
});

test('Shift selects ranges in visible folder-first order and retains the anchor', () => {
  let selection = selectFile(entries, null, 'Folder');
  selection = selectFile(entries, selection, 'b.txt', { shiftKey: true });
  assert.deepEqual(selection.names, ['Folder', 'a.txt', 'b.txt']);
  selection = selectFile(entries, selection, 'a.txt', { shiftKey: true });
  assert.deepEqual(selection.names, ['Folder', 'a.txt']);
  selection = selectFile(entries, null, 'z.txt');
  assert.deepEqual(selectFile(entries, selection, 'a.txt', { shiftKey: true }).names, ['a.txt', 'b.txt', 'z.txt']);
});

test('Command-Shift adds a range without losing separate selections', () => {
  let selection = selectFile(entries, null, 'Folder');
  selection = selectFile(entries, selection, 'b.txt', { metaKey: true });
  selection = selectFile(entries, selection, 'z.txt', { metaKey: true, shiftKey: true });
  assert.deepEqual(selection.names, ['Folder', 'b.txt', 'z.txt']);
});

test('a missing range anchor falls back to selecting the clicked item', () => {
  assert.deepEqual(selectFile(entries, null, 'b.txt', { shiftKey: true }).names, ['b.txt']);
  assert.deepEqual(selectFile(entries, { names: ['gone.txt'], anchor: 'gone.txt' }, 'a.txt', { shiftKey: true }).names, ['a.txt']);
});

test('selected entries are unique, current, and returned in visible order', () => {
  assert.deepEqual(selectedFileEntries(entries, { names: ['z.txt', 'Folder', 'z.txt', 'gone.txt'] }), [entries[2], entries[0]]);
  assert.deepEqual(selectedFileEntries(entries, null), []);
});
