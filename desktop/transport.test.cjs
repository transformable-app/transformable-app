const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { profileArgs } = require('./transport.cjs');

test('background SSH requires known hosts and authentication without prompts', () => {
  const args = profileArgs({ host: 'example.test' });
  assert.ok(args.includes('StrictHostKeyChecking=yes'));
  assert.ok(args.includes('BatchMode=yes'));
  assert.ok(!args.includes('StrictHostKeyChecking=ask'));
  assert.ok(!args.includes('BatchMode=no'));
});

test('interactive SSH asks for host verification and permits login prompts', () => {
  const args = profileArgs({ host: 'example.test', user: 'forge', port: 2222 }, { interactive: true });
  assert.ok(args.includes('StrictHostKeyChecking=ask'));
  assert.ok(args.includes('BatchMode=no'));
  assert.ok(!args.includes('StrictHostKeyChecking=yes'));
  assert.ok(!args.includes('BatchMode=yes'));
  assert.ok(args.includes('User=forge'));
  assert.ok(args.includes('Port=2222'));
  assert.ok(args.includes('ForwardAgent=no'));
});

function harness({ spawn, run } = {}) {
  const filename = path.join(__dirname, 'transport.cjs');
  const localRequire = createRequire(filename);
  const controls = { launches: [], commands: [] };
  const context = { module: { exports: {} }, process, controls,
    require(name) {
      if (name === 'node-pty') return { spawn(binary, args, options) {
        controls.launches.push({ binary, args, options, batch: fs.readFileSync(args.at(-2), 'utf8') });
        if (spawn) return spawn(binary, args, options);
        throw new Error('posix_spawnp failed.');
      } };
      return localRequire(name);
    },
    fakeRun: async (binary, args, options) => {
      controls.commands.push({ binary, args, options });
      return run ? run(binary, args, options) : { code: 0, stdout: '', stderr: '' };
    }
  };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8') + `
    run = fakeRun;
    module.exports.copy = sftpCopy;
  `, context, { filename });
  return { ...context.module.exports, controls };
}

test('falls back to batch SFTP when the progress terminal cannot start', async () => {
  const app = harness();
  const progress = [];
  const signal = new AbortController().signal;
  const command = 'get "/remote file" "/local file"';
  await app.copy({ host: 'example.test' }, command, { signal, onProgress: event => progress.push(event) });
  assert.equal(app.controls.launches.length, 1);
  const launch = app.controls.launches[0];
  assert.equal(launch.batch, 'progress\n' + command + '\n');
  assert.equal(launch.options.cwd, require('node:os').tmpdir());
  assert.equal(fs.existsSync(path.dirname(launch.args.at(-2))), false);
  assert.equal(app.controls.commands.length, 1);
  const fallback = app.controls.commands[0];
  assert.equal(fallback.binary, '/usr/bin/sftp');
  assert.equal(fallback.options.input, command + '\n');
  assert.equal(fallback.options.signal, signal);
  assert.ok(fallback.args.includes('BatchMode=yes'));
  assert.ok(fallback.args.includes('StrictHostKeyChecking=yes'));
  assert.equal(progress.at(-1).percent, 100);
});

test('reports actual SFTP errors after a terminal launch failure', async () => {
  const app = harness({ run: () => ({ code: 1, stdout: '', stderr: 'remote open: Permission denied' }) });
  const progress = [];
  await assert.rejects(app.copy({ host: 'example.test' }, 'put "/local" "/remote"', {
    onProgress: event => progress.push(event)
  }), /Permission denied/);
  assert.equal(progress.length, 0);
  assert.equal(app.controls.commands.length, 1);
});

test('does not retry an SFTP transfer that already started', async () => {
  const app = harness({ spawn: () => ({
    onData(listener) { listener('Connection lost\r\n'); },
    onExit(listener) { listener({ exitCode: 1 }); }
  }) });
  await assert.rejects(app.copy({ host: 'example.test' }, 'put "/local" "/remote"', {
    onProgress() {}
  }), /Connection lost/);
  assert.equal(app.controls.commands.length, 0);
  assert.equal(fs.existsSync(path.dirname(app.controls.launches[0].args.at(-2))), false);
});

test('retains terminal progress when the launcher works', async () => {
  const app = harness({ spawn: () => ({
    onData(listener) { listener('file  50%  512KB  1.2MB/s  00:01\r\n'); },
    onExit(listener) { listener({ exitCode: 0 }); }
  }) });
  const progress = [];
  await app.copy({ host: 'example.test' }, 'get "/remote" "/local"', {
    onProgress: event => progress.push(event)
  });
  assert.equal(progress[0].percent, 50);
  assert.equal(progress[0].speed, '1.2MB/s');
  assert.equal(app.controls.commands.length, 0);
});

test('does not start a fallback if canceled during terminal launch', async () => {
  const controller = new AbortController();
  const app = harness({ spawn() { controller.abort(); throw new Error('posix_spawnp failed.'); } });
  await assert.rejects(app.copy({ host: 'example.test' }, 'get "/remote" "/local"', {
    signal: controller.signal, onProgress() {}
  }), /aborted/i);
  assert.equal(app.controls.commands.length, 0);
});

test('cancellation reaches the SFTP fallback without reporting completion', async () => {
  const controller = new AbortController();
  const app = harness({ run: (_binary, _args, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    controller.abort();
  }) });
  const progress = [];
  await assert.rejects(app.copy({ host: 'example.test' }, 'get "/remote" "/local"', {
    signal: controller.signal, onProgress: event => progress.push(event)
  }), /aborted/i);
  assert.equal(app.controls.commands.length, 1);
  assert.equal(progress.length, 0);
  assert.equal(fs.existsSync(path.dirname(app.controls.launches[0].args.at(-2))), false);
});
