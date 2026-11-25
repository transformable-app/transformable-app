import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scriptPermissions } from './remotePermissions.js';

const servers = [{ key: 'a/server', owner: 'a' }, { key: 'b/server', owner: 'b' }];
const script = (owner, id) => ({ key: `${owner}/${id}`, owner, name: `${id}.sh`, version: 'v1' });
const scripts = [script('a', 'preflight'), script('a', 'disk'), script('b', 'preflight'), script('b', 'disk'), script('b', 'docker')];
const catalog = { servers, scripts };
const grant = script => ({ key: script.key, version: script.version });

test('shows one available approval and explains two approvals for an account without shared servers', () => {
  const result = scriptPermissions(catalog, ['b/server'], [scripts[0], scripts[1], scripts[4]].map(grant));
  assert.deepEqual(result.available, [scripts[4]]);
  assert.deepEqual(result.unavailable, [scripts[0], scripts[1]]);
  assert.deepEqual(result.choices, scripts.slice(2));
  assert.deepEqual(result.stale, []);
});

test('keeps all current approved scripts for shared accounts, including identical script names', () => {
  const result = scriptPermissions(catalog, servers.map(server => server.key), scripts.map(grant));
  assert.deepEqual(result.available, scripts);
  assert.deepEqual(result.choices, scripts);
  assert.deepEqual(result.unavailable, []);
});

test('separates expired approvals and never matches by script name or forged server key', () => {
  const result = scriptPermissions(catalog, ['missing/server'], [{ ...grant(scripts[0]), version: 'old' }, grant(scripts[2])]);
  assert.deepEqual(result.available, []);
  assert.deepEqual(result.choices, []);
  assert.deepEqual(result.unavailable, [scripts[2]]);
  assert.deepEqual(result.stale, [{ ...grant(scripts[0]), version: 'old' }]);
});
