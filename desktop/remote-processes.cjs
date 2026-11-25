const pollIntervalMs = 4000;
const leaseMs = 15000;
const maxPerDevice = 4;
const maxMonitors = 16;
const responseByteLimit = 2 * 1024 * 1024;
const publicError = 'The process monitor stopped. Reconnect to try again.';
const oversizedError = 'The process response exceeds the 2 MiB limit. Reconnect to try again.';
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const fitsResponse = value => Buffer.byteLength(JSON.stringify(value), 'utf8') <= responseByteLimit;

function createRemoteProcesses({ authorize, startMonitor, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const monitors = new Map();
  const keyFor = (deviceId, serverKey) => JSON.stringify([deviceId, serverKey]);
  function stopSSH(entry) {
    clearTimer(entry.timer);
    entry.timer = undefined;
    if (entry.adapter && !entry.sshStopped) {
      entry.sshStopped = true;
      try { entry.adapter.stop(); } catch { /* Cleanup must still stop other monitors. */ }
    }
  }
  function dispose(entry) {
    if (monitors.get(entry.key) === entry) monitors.delete(entry.key);
    stopSSH(entry);
  }
  function errored(entry, error = publicError) {
    entry.status = 'error';
    entry.error = error;
    stopSSH(entry);
  }
  function oversized(entry) {
    entry.sample = null;
    errored(entry, oversizedError);
  }
  function renew(entry) {
    clearTimer(entry.timer);
    entry.timer = setTimer(() => {
      // Error records are tombstones: polling must not silently reconnect a
      // failed SSH monitor. DELETE is the explicit recovery boundary.
      if (entry.status === 'error') stopSSH(entry);
      else dispose(entry);
    }, leaseMs);
    entry.timer?.unref?.();
  }
  function checked(deviceId, serverKey, entry) {
    try { return authorize(deviceId, serverKey); }
    catch (error) { if (entry) dispose(entry); throw error; }
  }
  return {
    get(deviceId, serverKey) {
      const key = keyFor(deviceId, serverKey);
      let entry = monitors.get(key);
      const target = checked(deviceId, serverKey, entry);
      if (!entry) {
        if (monitors.size >= maxMonitors || [...monitors.values()].filter(item => item.deviceId === deviceId).length >= maxPerDevice) {
          fail(409, 'Too many remote process monitors. Close another monitor first.');
        }
        entry = { key, deviceId, serverKey, status: 'connecting', sample: null, adapter: null, sshStopped: false };
        monitors.set(key, entry);
        renew(entry);
        try {
          entry.adapter = startMonitor(target, update => {
            if (monitors.get(key) !== entry || entry.status === 'error') return;
            try { checked(deviceId, serverKey, entry); }
            catch { return; }
            try { entry.adapter?.validate(); }
            catch { entry.sample = null; errored(entry); return; }
            if (update.error) errored(entry);
            else if (update.sample) {
              // Bound the complete JSON body, including UTF-8, escaping and the
              // response envelope, before retaining or returning the sample.
              if (!fitsResponse({ status: 'live', sample: update.sample })) oversized(entry);
              else { entry.status = 'live'; entry.sample = update.sample; }
            }
          });
          if (monitors.get(key) !== entry || entry.status === 'error') stopSSH(entry);
          else entry.adapter.validate();
        } catch { entry.sample = null; errored(entry); }
      } else {
        try { entry.adapter?.validate(); }
        catch { entry.sample = null; errored(entry); }
        renew(entry);
      }
      // A synchronous collector callback can revoke authorization during start.
      checked(deviceId, serverKey, entry);
      const result = { status: entry.status, sample: entry.sample, ...(entry.error ? { error: entry.error } : {}) };
      // A formerly fitting live sample can exceed the limit once an error field
      // is added. Never return that larger error envelope or silently trim rows.
      if (!fitsResponse(result)) {
        oversized(entry);
        return { status: entry.status, sample: null, error: entry.error };
      }
      return result;
    },
    delete(deviceId, serverKey) {
      const entry = monitors.get(keyFor(deviceId, serverKey));
      checked(deviceId, serverKey, entry);
      if (entry) dispose(entry);
      return { stopped: true };
    },
    stopDevice(deviceId) {
      for (const entry of monitors.values()) if (!deviceId || entry.deviceId === deviceId) dispose(entry);
    }
  };
}

module.exports = { createRemoteProcesses, pollIntervalMs, leaseMs, maxPerDevice, maxMonitors, responseByteLimit };
