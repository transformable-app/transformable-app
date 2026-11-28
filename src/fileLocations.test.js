import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileLocationKey, readFileLocations, rememberFileLocation } from './fileLocations.js';

function storage() {
  const values = new Map();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
}

test('restores both panes after reopening and keeps servers and accounts separate', () => {
  const saved = storage();
  const server = { id: '123', ip_address: 'example.com' };
  const key = fileLocationKey('account-a', server);
  rememberFileLocation(saved, key, 'local', '/Users/nick/projects');
  rememberFileLocation(saved, key, 'remote', '/var/www/site');
  assert.deepEqual(readFileLocations(saved, key, '/Users/nick'), {
    local: '/Users/nick/projects', remote: '/var/www/site',
  });
  for (const otherKey of [fileLocationKey('account-b', server),
    fileLocationKey('account-a', { ...server, id: '456' }),
    fileLocationKey('account-a', { ...server, ip_address: 'other.example.com' })]) {
    assert.deepEqual(readFileLocations(saved, otherKey, '/Users/nick'), { local: '/Users/nick', remote: '.' });
  }
});

test('local SSH servers retain folders across account switches', () => {
  const server = { id: 'local:123', local: true, ip_address: 'example.com' };
  assert.equal(fileLocationKey('account-a', server), fileLocationKey('account-b', server));
});

test('invalid or unavailable storage does not stop file navigation', () => {
  const saved = storage();
  saved.setItem('key', '{');
  assert.deepEqual(readFileLocations(saved, 'key', '/home/nick'), { local: '/home/nick', remote: '.' });
  rememberFileLocation(saved, 'key', 'remote', '/srv');
  assert.deepEqual(readFileLocations(saved, 'key', '/home/nick'), { local: '/home/nick', remote: '/srv' });
  saved.setItem('key', JSON.stringify({ local: '../bad', remote: 42 }));
  assert.deepEqual(readFileLocations(saved, 'key', '/home/nick'), { local: '/home/nick', remote: '.' });
  const unavailable = { getItem() { throw new Error('Unavailable'); }, setItem() { throw new Error('Unavailable'); } };
  assert.deepEqual(readFileLocations(unavailable, 'key', '/home/nick'), { local: '/home/nick', remote: '.' });
  assert.doesNotThrow(() => rememberFileLocation(unavailable, 'key', 'local', '/tmp'));
});
