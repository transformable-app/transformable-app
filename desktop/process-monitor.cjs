const fs = require('node:fs');
const path = require('node:path');
const { ssh } = require('./transport.cjs');

const source = fs.readFileSync(path.join(__dirname, 'process-monitor.py'), 'utf8');
const frameLimit = 8 * 1024 * 1024;
const nonnegative = value => Number.isFinite(value) && value >= 0;
const readings = (values, count) => Array.isArray(values) && values.length === count && values.every(nonnegative);

function validSample(sample) {
  return sample && (sample.cpu === null || nonnegative(sample.cpu)) && nonnegative(sample.cores) &&
    readings(sample.memory, 2) && readings(sample.swap, 2) && readings(sample.load, 3) &&
    nonnegative(sample.uptime) && Array.isArray(sample.processes) && sample.processes.every(row =>
      row && nonnegative(row.pid) && nonnegative(row.started) && (row.cpu === null || nonnegative(row.cpu)) &&
      nonnegative(row.rss) && nonnegative(row.memory) && [row.user, row.state, row.command].every(value => typeof value === 'string'));
}

function startProcessMonitor(profile, emit) {
  const controller = new AbortController();
  let timeout;
  let buffer = '';
  function stop() {
    clearTimeout(timeout);
    controller.abort();
  }
  function fail(error) {
    if (controller.signal.aborted) return;
    stop();
    emit({ error });
  }
  function waitForSample(ms) {
    clearTimeout(timeout);
    timeout = setTimeout(() => fail('The SSH monitor stopped sending samples.'), ms);
  }
  waitForSample(25000);
  ssh(profile, 'exec python3 -IS -', {
    input: source, signal: controller.signal, limit: 8192,
    output(chunk, isError) {
      if (isError || controller.signal.aborted) return;
      const lines = (buffer + chunk).split('\n');
      buffer = lines.pop();
      if (buffer.length > frameLimit || lines.some(line => line.length > frameLimit)) {
        fail('The server returned a process sample that was too large.');
        return;
      }
      for (const line of lines) {
        let sample;
        try { sample = JSON.parse(line); } catch {}
        if (!validSample(sample)) {
          fail('The server returned an invalid process sample.');
          return;
        }
        waitForSample(15000);
        emit({ sample: { ...sample, receivedAt: Date.now() } });
      }
    }
  }).then(({ code, stderr }) => {
    const detail = stderr.trim().split('\n').at(-1);
    fail(detail || (code === 0 ? 'The SSH monitor closed.' : `The SSH monitor exited with status ${code}.`));
  }).catch(error => fail(error.message));
  return stop;
}

module.exports = { startProcessMonitor };
