import test from 'node:test';
import assert from 'node:assert/strict';
import { fileDropPlan } from './fileDrag.js';

const source = { side: 'local', serverId: 'test', directory: '/work', items: [
  { name: 'folder', kind: 'd' }, { name: 'file.txt', kind: '-' }
] };

test('same-pane folder and parent drops move; cross-pane drops copy', () => {
  for (const side of ['local', 'remote']) {
    const drag = { ...source, side };
    for (const destination of ['/work/destination', '/']) {
      assert.deepEqual(fileDropPlan(drag, side, destination, 'test'), { operation: 'move', from: side });
    }
    const otherSide = side === 'local' ? 'remote' : 'local';
    // Identical path names on different filesystems are still copy destinations.
    assert.deepEqual(fileDropPlan(drag, otherSide, '/work', 'test'), { operation: 'copy', from: side });
    assert.deepEqual(fileDropPlan(drag, otherSide, '/work/folder', 'test'), { operation: 'copy', from: side });
  }
});

test('rejects current folder, self and descendant targets for the entire selection', () => {
  for (const directory of ['/work', '/work/', '/work/destination/..', '/work/folder', '/work/folder/child']) {
    assert.equal(fileDropPlan(source, 'local', directory, 'test'), null);
  }
  assert.ok(fileDropPlan(source, 'local', '/work/folder-other', 'test'));
});

test('rejects unrelated drags, unresolved paths, and unsafe or unsupported selections', () => {
  assert.equal(fileDropPlan(null, 'local', '/destination', 'test'), null);
  assert.equal(fileDropPlan(source, 'local', '/destination', 'other-server'), null);
  assert.equal(fileDropPlan(source, 'remote', '.', 'test'), null);
  assert.equal(fileDropPlan({ ...source, directory: '.' }, 'remote', '/destination', 'test'), null);
  for (const items of [[], [{ name: '../file', kind: '-' }], [{ name: 'link', kind: 'l' }],
    [{ name: 'bad\\name', kind: '-' }], [source.items[0], source.items[0]]]) {
    assert.equal(fileDropPlan({ ...source, items }, 'local', '/destination', 'test'), null);
  }
});
