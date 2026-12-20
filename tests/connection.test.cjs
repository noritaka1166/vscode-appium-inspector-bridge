const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  ConnectionMonitor,
  probeServer,
  serverKey,
} = require('../out/connection');
const tick = () => new Promise((resolve) => setImmediate(resolve));

test('status probes require Appium status JSON, preserve base path and reject redirects', async () => {
  assert.equal(
    serverKey('http://localhost:4723/wd/hub/'),
    'http://127.0.0.1:4723/wd/hub',
  );
  assert.throws(() => serverKey('http://example.org'));
  for (const ready of [true, false]) {
    assert.equal(
      await probeServer(
        'http://127.0.0.1:4723/wd/hub',
        async (url, options) => {
          assert.equal(url, 'http://127.0.0.1:4723/wd/hub/status');
          assert.equal(options.redirect, 'error');
          return { ok: true, json: async () => ({ value: { ready } }) };
        },
      ),
      true,
    );
  }
  assert.equal(
    await probeServer('http://localhost', async () => ({
      ok: true,
      json: async () => ({}),
    })),
    false,
  );
  assert.equal(
    await probeServer('http://localhost', async () => {
      throw Error('timeout');
    }),
    false,
  );
});

test('polling detects disconnection and recovery without overlap; disposal stops it', async () => {
  const states = [],
    pending = [];
  let owned = true;
  const monitor = new ConnectionMonitor(
    (s) => states.push(s),
    () => owned,
    () => new Promise((resolve) => pending.push(resolve)),
    5,
  );
  monitor.watch('http://localhost:4723');
  assert.equal(states.at(-1).status, 'checking');
  pending.shift()(true);
  await tick();
  assert.equal(states.at(-1).owner, 'managed');
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(pending.length, 1);
  pending.shift()(false);
  await tick();
  assert.equal(states.at(-1).status, 'disconnected');
  owned = false;
  await new Promise((resolve) => setTimeout(resolve, 15));
  pending.shift()(true);
  await tick();
  assert.equal(states.at(-1).status, 'connected');
  assert.equal(states.at(-1).owner, 'external');
  monitor.dispose();
  const count = states.length;
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(states.length, count);
});

test('switching URL, invalid URL and disposal discard stale probe responses', async () => {
  const states = [],
    pending = [];
  const monitor = new ConnectionMonitor(
    (s) => states.push(s),
    () => false,
    () => new Promise((r) => pending.push(r)),
  );
  monitor.watch('http://localhost:4723');
  monitor.watch('http://localhost:4725');
  pending.shift()(true);
  await tick();
  assert.equal(states.length, 2);
  pending.shift()(false);
  await tick();
  assert.equal(states.at(-1).owner, 'unknown');
  assert.equal(states.at(-1).url, 'http://127.0.0.1:4725');
  monitor.watch('http://localhost:4723');
  assert.throws(() => monitor.watch('file:///tmp'));
  const count = states.length;
  pending.shift()(true);
  await tick();
  assert.equal(states.length, count);
  monitor.dispose();
});

test('disposing aborts an in-flight health check', async () => {
  let aborted = false;
  const monitor = new ConnectionMonitor(
    () => {},
    () => false,
    (_, signal) =>
      new Promise((resolve) => {
        signal.addEventListener('abort', () => {
          aborted = true;
          resolve(false);
        });
      }),
  );
  monitor.watch('http://localhost:4723');
  monitor.dispose();
  await tick();
  assert.equal(aborted, true);
});

test('polling backs off, skips unchanged notifications and resumes immediately on focus', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const states = [];
  let calls = 0,
    connected = false;
  const monitor = new ConnectionMonitor(
    (s) => states.push(s),
    () => false,
    async () => {
      calls++;
      return connected;
    },
  );
  const advance = async (ms) => {
    t.mock.timers.tick(ms);
    await tick();
  };
  monitor.watch('http://localhost');
  await tick();
  for (const delay of [15000, 30000, 60000, 60000]) {
    const before = calls;
    await advance(delay - 1);
    assert.equal(calls, before);
    await advance(1);
    assert.equal(calls, before + 1);
  }
  assert.deepEqual(
    states.map((s) => s.status),
    ['checking', 'disconnected'],
  );
  connected = true;
  monitor.setFocused(false);
  const before = calls;
  await advance(59999);
  assert.equal(calls, before);
  monitor.setFocused(true);
  await tick();
  assert.equal(calls, before + 1);
  assert.equal(states.at(-1).status, 'connected');
  await advance(5000);
  assert.equal(calls, before + 2);
  monitor.setFocused(false);
  await advance(60000);
  assert.equal(calls, before + 3);
  monitor.dispose();
  monitor.setFocused(true);
  await advance(60000);
  assert.equal(calls, before + 3);
});

test('foreground status replaces a pending poll only for the current endpoint', async () => {
  const pending = Promise.withResolvers(),
    states = [];
  let signal;
  const monitor = new ConnectionMonitor(
    (s) => states.push(s),
    () => false,
    (_, s) => {
      signal = s;
      return pending.promise;
    },
  );
  monitor.watch('http://localhost:4723');
  monitor.record('http://localhost:4724', true);
  assert.equal(signal.aborted, false);
  monitor.record('http://127.0.0.1:4723', true);
  assert.equal(signal.aborted, true);
  pending.resolve(false);
  await tick();
  assert.equal(states.at(-1).status, 'connected');
  monitor.dispose();
});

test('loss of ownership clears managed and external labels even when already offline', () => {
  const url = 'http://localhost:4723';
  const states = [];
  let managed = true;
  const monitor = new ConnectionMonitor(
    (s) => states.push(s),
    () => managed,
    async () => false,
  );
  monitor.watch(url);
  monitor.record(url, false);
  assert.equal(states.at(-1).owner, 'managed');
  managed = false;
  monitor.record(url, false);
  assert.equal(states.at(-1).owner, 'unknown');
  monitor.record(url, true);
  assert.equal(states.at(-1).owner, 'external');
  monitor.record(url, false);
  assert.equal(states.at(-1).owner, 'unknown');
  monitor.dispose();
});

test('stopping during a poll rejects stale success and rechecks the same endpoint', async () => {
  const states = [],
    pending = [];
  let managed = true;
  const monitor = new ConnectionMonitor(
    (s) => states.push(s),
    () => managed,
    (url, signal) =>
      new Promise((resolve) => pending.push({ url, signal, resolve })),
  );
  monitor.watch('http://localhost:4723/wd/hub');
  managed = false;
  monitor.refresh();
  assert.equal(pending[0].signal.aborted, true);
  assert.equal(states.at(-1).owner, 'unknown');
  assert.equal(pending[1].url, pending[0].url);
  pending[1].resolve(false);
  await tick();
  pending[0].resolve(true);
  await tick();
  assert.deepEqual(states.at(-1), {
    url: 'http://127.0.0.1:4723/wd/hub',
    status: 'disconnected',
    owner: 'unknown',
  });
  monitor.refresh();
  pending[2].resolve(true);
  await tick();
  assert.equal(states.at(-1).owner, 'external');
  monitor.dispose();
});

for (const phase of ['headers', 'body']) {
  test(
    'status deadline releases a stalled ' +
      phase +
      ' even if cancellation is ignored',
    async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const pending = Promise.withResolvers();
      let signal;
      const result = probeServer(
        'http://127.0.0.1:4723',
        async (_, options) => {
          signal = options.signal;
          return phase === 'headers'
            ? pending.promise
            : { ok: true, json: () => pending.promise };
        },
      );
      await tick();
      t.mock.timers.tick(2000);
      assert.equal(await result, false);
      assert.ok(signal.aborted);
      pending.resolve({ value: { ready: true } });
    },
  );
}

test('local probes read Appium JSON and close an incomplete body on cancellation', async (t) => {
  const { createServer } = require('node:http');
  const started = Promise.withResolvers();
  const closed = Promise.withResolvers();
  const server = createServer((req, res) => {
    if (req.url === '/status') return res.end('{"value":{"ready":true}}');
    res.once('close', closed.resolve);
    res.write('{"value":');
    started.resolve();
  });
  await new Promise((resolve, reject) =>
    server.once('error', reject).listen(0, '127.0.0.1', resolve),
  );
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port;
  assert.equal(await probeServer(url), true);
  const controller = new AbortController();
  const result = probeServer(url + '/slow', undefined, controller.signal);
  await started.promise;
  controller.abort();
  assert.equal(await result, false);
  await closed.promise;
});
