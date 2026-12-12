const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { appSpec, bootstrap, runner, deployStages, domain, createManagedSSH } = require('./managed-ssh.cjs');

test('validates domains and prevents shell interpolation', () => {
  for (const input of ['x;reboot', '$(id).com', '-a.example', 'https://example.com', 'a.example/']) assert.throws(() => domain(input));
  assert.equal(domain('apps.example.com'), 'apps.example.com');
  assert.throws(() => appSpec({ name: '../bad', compose: 'services: {}' }));
  assert.throws(() => appSpec({ name: 'app', compose: 'services: {}', domain: 'a.example', port: 22, email: 'a@b.com' }));
});
test('validates generated bootstrap and deployment shell without executing it', () => {
  for (const manager of ['portainer','komodo']) {
    const spec = appSpec({ name: 'demo', compose: 'services:\n  web:\n    image: nginx:stable\n', env: "TOKEN='$(id)'", domain: 'a.example', port: 8080, email: 'admin@example.com' });
    const source = runner('123', [...bootstrap(manager), ...deployStages({ id: '123', stack: 'td-123' }, spec, manager)]);
    const result = spawnSync('/bin/bash', ['-n'], { input: source, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(source.includes('flock -n 9'));
    assert.ok(source.includes('stage-0.done'));
    assert.ok(!source.includes('ufw allow 22'));
    assert.ok(!source.includes('authorized_keys'));
    assert.ok(!source.includes('pkill'));
  }
});
test('removal retains named volumes and does not delete app directories', () => {
  const source = deployStages({ id: '123', stack: 'td-123', domain: '' }, {}, 'portainer', true)[0].source;
  assert.ok(source.includes(' down'));
  assert.ok(!source.includes('down -v'));
  assert.ok(!source.includes('rm -rf'));
});
function fixture(t, overrides = {}) {
  const directory = mkdtempSync(path.join(tmpdir(), 'td-managed-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const calls = [], profile = { host: 'host.example', user: 'root', port: '22' };
  const ref = { id: 'local:123', owner: '' };
  let response = 'running\nPrerequisites\n';
  const args = { directory, connection: () => ({ profile }), encrypt: value => Buffer.from(value).toString('base64'), decrypt: value => Buffer.from(value, 'base64').toString(), approve: async () => true,
    executeSSH: async (_profile, command, options) => { calls.push({ command, ...options }); return { code: 0, stdout: response }; }, ...overrides };
  return { service: createManagedSSH(args), args, profile, ref, calls, respond: value => { response = value; } };
}
const provision = f => f.service.provision({ ref: f.ref, manager: 'portainer', managerDomain: 'apps.example.com', managerEmail: 'admin@example.com', managerPassword: 'a-strong-password' });
test('Apps credentials persist privately, remain owner scoped and authenticate inspection and submission', async t => {
  const f = fixture(t);
  const auth = { user: 'ubuntu', method: 'password', password: 'ssh-secret', sudoPassword: 'sudo-secret' };
  await f.service.saveConnection({ ref: f.ref, ...auth });
  const list = await f.service.list({ ref: f.ref });
  assert.deepEqual(list.login, { user: 'ubuntu', method: 'password', keyPath: '', saved: true });
  const raw = require('node:fs').readFileSync(path.join(f.args.directory, 'inventory.json'), 'utf8');
  assert.ok(!raw.includes('ssh-secret')); assert.ok(!raw.includes('sudo-secret'));
  const restored = createManagedSSH(f.args);
  await restored.inspect(f.ref);
  assert.equal(f.calls[0].authentication.password, 'ssh-secret');
  await restored.inspect({ ...f.ref, owner: 'other-account' });
  assert.equal(f.calls[1].authentication, undefined);
  await restored.provision({ ref: f.ref, manager: 'portainer', managerDomain: 'apps.example.com', managerEmail: 'admin@example.com', managerPassword: 'manager-secret' });
  assert.equal(f.calls[2].authentication.user, 'ubuntu');
  await restored.saveConnection({ ref: f.ref, ...auth, password: 'updated-secret' });
  await restored.inspect(f.ref);
  assert.equal(f.calls[3].authentication.password, 'updated-secret');
  await restored.saveConnection({ ref: f.ref, user: 'ubuntu', method: 'agent' });
  await restored.inspect(f.ref);
  assert.equal(f.calls[4].authentication.method, 'agent');
  await assert.rejects(restored.saveConnection({ ref: f.ref, ...auth, user: 'another-user' }), /active host/);
});
test('Apps login must be saved again after a base connection changes and password login cannot disable itself', async t => {
  const f = fixture(t);
  await f.service.saveConnection({ ref: f.ref, user: 'ubuntu', method: 'password', password: 'secret' });
  await assert.rejects(f.service.provision({ ref: f.ref, services: { sshHardening: true } }), /key or agent/);
  f.profile.host = 'changed.example';
  await assert.rejects(f.service.inspect(f.ref), /connection changed/);
  assert.equal((await f.service.list({ ref: f.ref })).login.saved, false);
  assert.equal(f.calls.length, 0);
});
test('authentication failures surface from operation polling instead of retrying indefinitely', async t => {
  const f = fixture(t); const op = await provision(f);
  const restored = createManagedSSH({ ...f.args, executeSSH: async () => ({ code: 255, authenticationFailed: true }) });
  await assert.rejects(restored.status({ ref: f.ref, operationId: op.id }), /authentication failed/);
});
test('submission authentication refusal is terminal and permits correcting the login', async t => {
  const f = fixture(t, { executeSSH: async () => ({ code: 1, authenticationFailed: true }) });
  await assert.rejects(provision(f), /authentication failed/);
  assert.equal((await f.service.list({ ref: f.ref })).operations[0].status, 'failed');
  assert.equal(f.service.hasActive(f.profile), false);
  await f.service.saveConnection({ ref: f.ref, user: 'ubuntu', method: 'agent' });
});
test('persists an operation before submission, recovers after restart, and blocks overlapping work', async t => {
  const f = fixture(t);
  const op = await provision(f);
  assert.equal(f.calls.length, 1);
  assert.ok(f.calls[0].input.includes('systemctl enable'));
  assert.ok(f.service.hasActive(f.profile));
  await assert.rejects(provision(f), /active operation/);
  const restored = createManagedSSH(f.args);
  assert.ok(restored.hasActive(f.profile));
  f.respond('succeeded\nVerification\nDone');
  assert.equal((await restored.status({ ref: f.ref, operationId: op.id })).status, 'succeeded');
  assert.ok(!restored.hasActive(f.profile));
  assert.ok(!JSON.stringify(await restored.list({ ref: f.ref })).includes('a-strong-password'));
});
test('denied approval executes nothing', async t => {
  const f = fixture(t, { approve: async () => false });
  await assert.rejects(provision(f), /canceled/);
  assert.equal(f.calls.length, 0);
});
test('submission loss is not automatically retried', async t => {
  const f = fixture(t, { executeSSH: async () => { throw new Error('lost'); } });
  const op = await provision(f);
  const list = await f.service.list({ ref: f.ref });
  assert.equal(list.operations[0].status, 'reconnecting');
  assert.equal((await f.service.status({ ref: f.ref, operationId: op.id })).status, 'reconnecting');
  await assert.rejects(provision(f), /active operation/);
});
test('changed connection cannot inspect or cancel a previous operation', async t => {
  const f = fixture(t), op = await provision(f);
  f.profile.host = 'other.example';
  await assert.rejects(f.service.status({ ref: f.ref, operationId: op.id, cancel: true }), /Connection changed/);
  assert.equal(f.calls.length, 1);
});
test('both manager operation bundles have valid shell and secrets remain out of inventory', async t => {
  for (const manager of ['portainer', 'komodo']) {
    const f = fixture(t);
    await f.service.provision({ ref: f.ref, manager, managerDomain: 'manager.example.com', managerEmail: 'admin@example.com', managerPassword: 'secret-with-$-and-quote' });
    const uploaded = [...f.calls[0].input.matchAll(/printf %s '([^']+)' \| base64 -d/g)].map(m => Buffer.from(m[1], 'base64').toString()).find(source => source.startsWith('#!/bin/bash'));
    assert.ok(uploaded);
    const result = spawnSync('/bin/bash', ['-n'], { input: uploaded, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(!JSON.stringify(await f.service.list({ ref: f.ref })).includes('secret-with'));
  }
});
test('unknown submissions cannot be retried', async t => {
  const f = fixture(t, { executeSSH: async () => { throw new Error('lost'); } });
  const op = await provision(f);
  await assert.rejects(f.service.retry({ ref: f.ref, operationId: op.id }), /Unknown work/);
});
test('inspection reports non-root blockers without attempting provisioning', async t => {
  const f = fixture(t, { executeSSH: async (_profile, command, options) => {
    assert.equal(command, 'bash -s');
    assert.ok(options.input.includes('blocked=0'));
    assert.ok(!options.input.includes('status --wait'));
    assert.ok(!options.input.includes('apt-get'));
    assert.ok(!options.input.includes('systemctl start'));
    assert.equal(spawnSync('/bin/bash', ['-n'], { input: options.input }).status, 0);
    return { code: 0, stdout: 'BLOCKED: Provisioning requires a root SSH profile.', stderr: '' };
  } });
  const result = await f.service.inspect(f.ref);
  assert.match(result.output, /BLOCKED/);
  assert.equal((await f.service.list({ ref: f.ref })).operations.length, 0);
});
test('inspection falls back to a terminal only for SSH authentication failures', async t => {
  let opened = 0;
  const f = fixture(t, { executeSSH: async () => ({ code: 255, stderr: 'root@host: Permission denied (publickey,password).', stdout: '' }), inspectInteractive: async (ref, source) => {
    opened++; assert.equal(ref.id, 'local:123'); assert.ok(source.includes('Read-only inspection')); return { output: 'Initial checks passed.', interactive: true };
  } });
  assert.equal((await f.service.inspect(f.ref)).interactive, true);
  assert.equal(opened, 1);
});
test('inspection never falls back past changed host keys', async t => {
  const f = fixture(t, { executeSSH: async () => ({ code: 255, stderr: 'REMOTE HOST IDENTIFICATION HAS CHANGED! Host key verification failed.', stdout: '' }), inspectInteractive: async () => assert.fail('must not open fallback') });
  await assert.rejects(f.service.inspect(f.ref), /host-key verification failed/);
});
test('inspection exposes remote diagnostics instead of a generic SSH failure', async t => {
  const f = fixture(t, { executeSSH: async () => ({ code: 20, stdout: 'Package database needs attention', stderr: '' }) });
  await assert.rejects(f.service.inspect(f.ref), /exit 20.*\nPackage database needs attention/);
});
test('inspection explains timeout separately', async t => {
  const f = fixture(t, { executeSSH: async () => { throw Object.assign(new Error('aborted'), { name: 'TimeoutError' }); } });
  await assert.rejects(f.service.inspect(f.ref), /inspection timed out/);
});
async function readyApp(t) {
  const f=fixture(t), setup=await provision(f);
  f.respond('succeeded\nVerification\nDone'); await f.service.status({ref:f.ref,operationId:setup.id});
  const install=await f.service.install({ref:f.ref,name:'demo',compose:'services:\n  web:\n    image: nginx:stable\n',env:'PASSWORD="secret-value"'});
  await f.service.status({ref:f.ref,operationId:install.id});
  const app=(await f.service.list({ref:f.ref})).apps[0];
  return {...f,app};
}
test('backup completion enables restore only for that application',async t=>{
 const f=await readyApp(t);
 const backup=await f.service.appAction({ref:f.ref,appId:f.app.id,action:'backup'});
 let app=(await f.service.list({ref:f.ref})).apps[0];
 assert.equal(app.backups[0].status,'pending');
 assert.ok(!JSON.stringify(app).includes('secret-value'));
 await f.service.status({ref:f.ref,operationId:backup.id});
 app=(await f.service.list({ref:f.ref})).apps[0];
 assert.equal(app.backups[0].status,'ready');
 await assert.rejects(f.service.appAction({ref:f.ref,appId:f.app.id,action:'restore',backupId:'other'}),/completed backup/);
 const restore=await f.service.appAction({ref:f.ref,appId:f.app.id,action:'restore',backupId:app.backups[0].id});
 assert.ok(restore.id);
});
test('configuration edits preserve write-only saved values until verified success',async t=>{
 const f=await readyApp(t);
 const editor=await f.service.appConfig({ref:f.ref,appId:f.app.id});
 assert.equal(editor.env,''); assert.equal(editor.compose,'');
 const op=await f.service.configure({ref:f.ref,appId:f.app.id,...editor,port:'',compose:'',env:''});
 assert.ok(!JSON.stringify(await f.service.list({ref:f.ref})).includes('pendingSpec'));
 await f.service.status({ref:f.ref,operationId:op.id});
 assert.equal((await f.service.list({ref:f.ref})).apps[0].status,'ready');
});
test('host options remain private and known passwords are redacted in output',async t=>{
 const f=fixture(t);
 const op=await f.service.provision({ref:f.ref,manager:'portainer',managerDomain:'apps.example.com',managerEmail:'admin@example.com',managerPassword:'a-strong-password',services:{mysql:true,databasePassword:'database-secret-value'}});
 f.respond('failed\nMySQL\ndatabase-secret-value a-strong-password');
 const result=await f.service.status({ref:f.ref,operationId:op.id});
 assert.ok(!result.output.includes('database-secret-value'));
 const list=JSON.stringify(await f.service.list({ref:f.ref}));
 assert.ok(!list.includes('databasePassword')); assert.ok(!list.includes('encryptedSecrets'));
});
test('service actions reject arbitrary command and unit input',async t=>{
 const f=fixture(t);
 await assert.rejects(f.service.serviceAction({ref:f.ref,service:'nginx; id',action:'restart'}),/Invalid service/);
 await assert.rejects(f.service.serviceAction({ref:f.ref,service:'nginx',action:'restart; id'}),/Invalid service/);
 assert.equal(f.calls.length,0);
});
test('systemd operation preserves the actual remote SSH port without shell quote artifacts',async t=>{
 const f=fixture(t); await provision(f);
 const line=f.calls[0].input.split('\n').find(line=>line.includes('TD_SSH_PORT='));
 const command=line.slice(0,line.lastIndexOf(' > '));
 const result=spawnSync('/bin/bash',['-c',command],{encoding:'utf8',env:{...process.env,SSH_CONNECTION:'192.0.2.1 50000 10.0.0.1 2222'}});
 assert.equal(result.status,0,result.stderr);
 assert.equal(result.stdout,'TD_SSH_PORT=2222\n');
});
test('cancel requests remain visible until the remote stage reaches its safe checkpoint',async t=>{
 const f=fixture(t),op=await provision(f);
 f.respond('running\nInstalling\n');
 const result=await f.service.status({ref:f.ref,operationId:op.id,cancel:true});
 assert.equal(result.status,'cancel_requested');
 assert.ok(f.service.hasActive(f.profile));
 f.respond('canceled\nInstalling\n');
 assert.equal((await f.service.status({ref:f.ref,operationId:op.id})).status,'canceled');
 assert.ok(!f.service.hasActive(f.profile));
});
test('interrupted systemd jobs require explicit retry and failed backups do not change app readiness',async t=>{
 const f=await readyApp(t),backup=await f.service.appAction({ref:f.ref,appId:f.app.id,action:'backup'});
 f.respond('interrupted\nBackup\nHost rebooted');
 await f.service.status({ref:f.ref,operationId:backup.id});
 const app=(await f.service.list({ref:f.ref})).apps[0];
 assert.equal(app.status,'ready'); assert.equal(app.backups[0].status,'interrupted');
 assert.ok(!f.service.hasActive(f.profile));
});
test('app identity and configuration persist before a lost deployment submission',async t=>{
 const f=await readyApp(t);
 const disconnected=createManagedSSH({...f.args,executeSSH:async()=>{throw new Error('connection lost');}});
 const op=await disconnected.install({ref:f.ref,name:'second',compose:'services:\n  web:\n    image: nginx:stable\n'});
 const recovered=createManagedSSH(f.args);
 const list=await recovered.list({ref:f.ref});
 assert.ok(list.apps.some(app=>app.name==='second' && app.operationId===op.id));
 assert.equal(list.operations.find(item=>item.id===op.id).status,'reconnecting');
});
