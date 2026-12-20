const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { AppiumServerController } = require('../out/appium-server');
const { serverKey } = require('../out/connection');
const { inspectorUrl } = require('../out/official');

test('omitted ports default to 4723 and explicit port 80 survives normalization', () => {
  for (const [input, port] of [
    ['localhost', 4723],
    ['[::1]', 4723],
    ['localhost:80', 80],
    ['localhost:4725', 4725],
  ]) {
    const url = `http://${input}/wd/hub/`;
    const key = serverKey(url);
    assert.ok(key.endsWith(`:${port}/wd/hub`));
    assert.equal(serverKey(key), key);
    assert.equal(inspectorUrl(url).port || '80', String(port));
  }
});

test('startup timeout stops the owned child and permits retry on the same endpoint', async (t) => {
  const events = [],
    signals = [];
  let running = false,
    ready = false;
  const server = new AppiumServerController(
    { appendLine() {} },
    (m) => events.push(m),
    async () => 'appium',
    (_, args) => {
      assert.equal(args[args.indexOf('--port') + 1], '4723');
      running = true;
      const child = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(),
        stderr: new EventEmitter(),
        exitCode: null,
        kill(signal) {
          signals.push(signal);
          queueMicrotask(() => {
            running = false;
            child.emit('close', null, signal);
          });
          return true;
        },
      });
      return child;
    },
    undefined,
    async (url) => {
      assert.equal(url, 'http://127.0.0.1:4723/status');
      return {
        ok: running && ready,
        json: async () => ({ value: { ready: true } }),
      };
    },
  );
  const now = t.mock.method(Date, 'now', () => 0);
  now.mock.mockImplementationOnce(() => -16000);
  await assert.rejects(
    server.start('http://localhost'),
    /timed out|タイムアウト/,
  );
  assert.deepEqual(signals, ['SIGTERM']);
  assert.equal(server.isRunning, false);
  assert.equal(server.url, undefined);
  assert.equal(events.filter((m) => m.type === 'server').at(-1).running, false);
  ready = true;
  await server.start('http://localhost');
  assert.ok(server.manages('http://127.0.0.1:4723'));
  server.dispose();
});

test('managed server checks require the same status shape as monitoring', async () => {
  for (const [body, expected] of [
    [{}, false],
    [{ value: { ready: 'true' } }, false],
    [{ value: { ready: false } }, true],
  ]) {
    const controller = new AppiumServerController(
      {},
      () => {},
      undefined,
      undefined,
      undefined,
      async () => ({ ok: true, json: async () => body }),
    );
    assert.equal(
      await controller.isReachable('http://localhost:4723'),
      expected,
    );
  }
});

test('shutdown during startup aborts status fetch and waits for exactly one process close', async () => {
  const waiting = Promise.withResolvers();
  let spawned = false,
    kills = 0;
  const child = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    exitCode: null,
    kill(signal) {
      assert.equal(signal, 'SIGTERM');
      kills++;
      return true;
    },
  });
  const controller = new AppiumServerController(
    { appendLine() {} },
    () => {},
    async () => 'appium',
    () => {
      spawned = true;
      return child;
    },
    undefined,
    async (_, options) => {
      if (!spawned) return { ok: false };
      waiting.resolve(options.signal);
      return new Promise((_, reject) =>
        options.signal.addEventListener(
          'abort',
          () => reject(options.signal.reason),
          { once: true },
        ),
      );
    },
  );
  const starting = assert.rejects(controller.start('http://localhost'), {
    name: 'AbortError',
  });
  const signal = await waiting.promise;
  let finished = false;
  controller.dispose();
  const closing = controller.shutdown().then(() => {
    finished = true;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(signal.aborted, true);
  assert.equal(finished, false);
  assert.equal(kills, 1);
  child.emit('close', null, 'SIGTERM');
  await Promise.all([starting, closing]);
  assert.equal(controller.isRunning, false);
  assert.equal(finished, true);
});
