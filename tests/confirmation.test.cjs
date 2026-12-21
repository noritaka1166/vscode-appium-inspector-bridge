const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const { EventEmitter } = require('node:events');

function host(
  listRunningSessions = async (serverUrl) => ({
    serverUrl,
    sessions: [{ id: 'phone' }],
  }),
) {
  const occupied = new Set();
  const bootstraps = [];
  const clipboard = [],
    commands = new Map();
  const launches = [],
    state = new Map();
  let discovery = false;
  let enabled = true,
    change,
    reads = 0;
  let provider,
    panel,
    dispose,
    choose = async () => undefined,
    spawned = false,
    kills = 0;
  const panels = [],
    signals = [],
    closed = [];
  const dialogs = [],
    events = [],
    requests = [];
  const child = new EventEmitter();
  Object.assign(child, {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    exitCode: null,
    kill() {
      kills++;
      queueMicrotask(() => {
        spawned = false;
        child.exitCode = 0;
        child.emit('close', 0);
      });
      return true;
    },
  });
  const logs = [];
  const view = () => ({
    asWebviewUri: (x) => x,
    cspSource: 'test:',
    onDidReceiveMessage(cb) {
      this.receive = cb;
    },
    postMessage: (m) => {
      events.push(m);
      return Promise.resolve(true);
    },
  });
  const vscode = {
    env: {
      clipboard: {
        readText: async () => {
          reads++;
          return 'sample';
        },
        writeText: async (text) => clipboard.push(text),
      },
    },
    workspace: {
      getConfiguration: () => ({
        get: (key, fallback) =>
          key === 'sessionDiscovery.enabled'
            ? discovery
            : key === 'clipboard.enabled'
              ? enabled
              : fallback,
      }),
      onDidChangeConfiguration(cb) {
        change = cb;
      },
      isTrusted: true,
    },
    commands: {
      registerCommand(name, cb) {
        commands.set(name, cb);
      },
    },
    ViewColumn: { One: 1, Beside: 2 },
    Uri: {
      joinPath: (...parts) => ({
        fsPath: parts.join('/'),
        toString: () => parts.join('/'),
      }),
    },
    window: {
      createOutputChannel: () => ({
        appendLine: (text) => logs.push(text),
        append: (text) => logs.push(text),
      }),
      registerWebviewViewProvider: (_, p) => {
        provider = p;
      },
      showQuickPick: (items) => choose(items),
      createWebviewPanel: (_, title) => {
        panel = {
          title,
          active: true,
          webview: view(),
          reveal() {
            this.revealed = true;
          },
          onDidDispose(cb) {
            dispose = cb;
          },
        };
        panels.push(panel);
        return panel;
      },
      showWarningMessage: (...args) => {
        dialogs.push(args);
        return choose(...args);
      },
      showErrorMessage() {},
    },
  };
  const exports = {};
  const localGet = async (url, options) => {
    if (String(url).endsWith('/status')) signals.push(options.signal);
    requests.push(String(url));
    return {
      ok: String(url).endsWith('/status') ? spawned : true,
      json: async () => ({ value: { ready: true } }),
      text: async () => 'Appium Inspector',
    };
  };
  vm.runInNewContext(fs.readFileSync('out/extension.js', 'utf8'), {
    exports,
    URL,
    AbortSignal,
    fetch: localGet,
    setTimeout,
    clearTimeout,
    require: (name) => {
      if (name === './local-http') return { localGet };
      if (name === './recovery')
        return {
          ...require('../out/recovery'),
          portInUse: async (url) => occupied.has(new URL(url).port),
        };
      if (name === './sessions')
        return { ...require('../out/sessions'), listRunningSessions };
      if (name === 'vscode') return vscode;
      if (name === './devices')
        return {
          ...require('../out/devices'),
          detectForegroundApp: async (device) => {
            assert.equal(device.udid, 'serial-A');
            return { appPackage: 'org.sample', appActivity: 'org.sample.Main' };
          },
          listDevices: async () => ({
            devices: [
              {
                id: 'ios-1',
                name: 'iPhone Test',
                platform: 'iOS',
                udid: 'udid-1',
              },
              {
                id: 'android-1',
                platform: 'Android',
                name: 'Pixel',
                udid: 'serial-A',
              },
            ],
            notes: [],
          }),
        };
      if (name === './environment')
        return {
          checkEnvironment: async () => ({ canStart: true, items: [] }),
          createAppiumRunner: () => async () => '',
          resolveAppiumExecutable: async () => '/trusted/appium',
          resolveWorkspaceAppiumExecutable: async () => undefined,
        };
      if (name === 'node:child_process')
        return {
          spawn: (_, args) => {
            launches.push(args);
            spawned = true;
            return child;
          },
        };
      if (name === 'node:fs/promises')
        return { readFile: async () => '__INSPECTOR_STORAGE__' };
      if (name === './inspector-proxy')
        return {
          startInspectorProxy: async (_, __, bootstrap) => {
            bootstraps.push(bootstrap);
            return {
              url: new URL('http://127.0.0.1:5000/inspector'),
              token: 'token',
              close() {
                closed.push(true);
              },
            };
          },
        };
      return name.startsWith('./')
        ? require(`../out/${name.slice(2)}`)
        : require(name);
    },
  });
  exports.activate({
    subscriptions: [],
    globalState: {
      get: (key) => state.get(key),
      update: async (key, value) => state.set(key, value),
    },
    extensionUri: 'extension',
    secrets: { get: async () => undefined },
  });
  const sidebar = view();
  provider.resolveWebviewView({ webview: sidebar, onDidDispose() {} });
  return {
    events,
    occupied,
    logs,
    launches,
    setDiscovery(value) {
      discovery = value;
      change({
        affectsConfiguration: (key) =>
          key === 'appiumInspectorBridge.sessionDiscovery.enabled',
      });
    },
    discoveryState: () => events.filter((e) => e.type === 'discovery').at(-1),
    child,
    dialogs,
    clipboard,
    reads: () => reads,
    command: (name) => commands.get(`appiumInspectorBridge.${name}`)(),
    setEnabled: (value) => {
      enabled = value;
      change({
        affectsConfiguration: (key) =>
          key === 'appiumInspectorBridge.clipboard.enabled',
      });
    },
    send: (message) => sidebar.receive(message),
    requests,
    kills: () => kills,
    choose: (cb) => {
      choose = cb;
    },
    reconnect: () =>
      sidebar.receive({
        type: 'reconnect',
        serverUrl: 'http://127.0.0.1:4723',
      }),
    open: (serverUrl = 'http://127.0.0.1:4723') =>
      sidebar.receive({ type: 'openOfficial', serverUrl }),
    panels: () => panels,
    config: () => JSON.parse(bootstraps.at(-1)('token')),
    signals,
    closed,
    window: vscode.window,
    html: () => panel.webview.html,
    start: () =>
      sidebar.receive({
        type: 'startOfficial',
        serverUrl: 'http://127.0.0.1:4723',
      }),
    stop: () => sidebar.receive({ type: 'stopServer' }),
    close: () => dispose(),
  };
}

test('Server stop cancellation preserves process; approval terminates it once', async () => {
  const h = host();
  await h.start();
  await h.stop();
  assert.equal(h.kills(), 0);
  assert.equal(h.dialogs[0][1].modal, true);
  assert.equal(h.events.at(-1).active, false);
  h.choose(async () => '停止する');
  await h.stop();
  assert.equal(h.kills(), 1);
});
test('reconnect preserves Inspector and session; unreachable server is not started', async () => {
  const offline = host();
  await offline.reconnect();
  assert.equal(
    offline.requests.some((url) => url.endsWith('/inspector')),
    false,
  );
  assert.ok(
    offline.events.some((m) => m.type === 'notice' && m.level === 'error'),
  );
  const online = host();
  await online.start();
  const html = online.html();
  await online.reconnect();
  assert.equal(online.html(), html);
  assert.equal(online.kills(), 0);
  assert.ok(
    online.events.some(
      (m) => m.type === 'notice' && m.text.includes('接続を確認'),
    ),
  );
  assert.equal(
    online.requests.some((url) => url.includes('/session')),
    false,
  );
});
test('opening an Inspector again creates an independent editor tab', async () => {
  const h = host();
  await h.start();
  const first = h.panels()[0];
  await h.open();
  assert.equal(h.panels().length, 2);
  assert.notEqual(h.panels()[1].webview, first.webview);
  assert.match(h.panels()[1].title, /Appium Inspector Bridge/);
});

test('attach requires a current session on the selected server without copying its ID', async () => {
  const h = host();
  const serverUrl = 'http://127.0.0.1:4723';
  const other = 'http://127.0.0.1:4725';
  const attach = { type: 'attachSession', sessionId: 'phone', serverUrl };
  await h.send({ type: 'listSessions', serverUrl });
  assert.ok(
    h.events.some((m) => m.type === 'sessions' && m.requestedUrl === serverUrl),
  );
  await h.send({ ...attach, serverUrl: other });
  await h.send({ ...attach, sessionId: 'unknown' });
  assert.deepEqual(h.clipboard, []);
  await h.send(attach);
  assert.equal(h.panels().length, 1);
  await h.send({ type: 'watchServer', serverUrl: other });
  await h.send(attach);
  assert.deepEqual(h.clipboard, []);
  assert.equal(h.panels().length, 1);
});

test('late session results are discarded after changing the server', async () => {
  const pending = Promise.withResolvers();
  let sessionSignal;
  const h = host((_, __, signal) => {
    sessionSignal = signal;
    return pending.promise;
  });
  const serverUrl = 'http://127.0.0.1:4723';
  const request = h.send({ type: 'listSessions', serverUrl });
  await h.send({ type: 'watchServer', serverUrl: 'http://127.0.0.1:4724' });
  assert.equal(sessionSignal.aborted, true);
  pending.resolve({ serverUrl, sessions: [{ id: 'old' }] });
  await request;
  assert.ok(!h.events.some((m) => m.type === 'sessions'));
});

test('openDevice uses a listed device and does not copy capabilities', async () => {
  const h = host();
  const message = {
    type: 'openDevice',
    deviceId: 'ios-1',
    serverUrl: 'http://127.0.0.1:4723',
  };
  await h.send(message);
  assert.equal(h.panels().length, 0);
  await h.send({ type: 'listDevices' });
  await h.send({ ...message, deviceId: 'missing' });
  assert.equal(h.panels().length, 0);
  await h.send(message);
  assert.equal(h.panels().length, 1);
  assert.match(h.panels()[0].title, /iOS · iPhone Test/);
  assert.deepEqual(h.clipboard, []);
});
test('session polling leaves the launcher interactive and stops on failure', async () => {
  const h = host(async () => {
    throw new Error('offline');
  });
  await h.send({ type: 'pollSessions', serverUrl: 'http://localhost:4723' });
  assert.ok(h.events.some((e) => e.type === 'sessionsFailed'));
  assert.ok(h.events.some((e) => e.actions?.[0].type === 'listSessions'));
  assert.ok(!h.events.some((e) => e.type === 'loading' && e.active));
});

test('only an explicit VS Code paste command can read the clipboard', async () => {
  const h = host();
  await h.open();
  const webview = h.panels()[0].webview;
  await webview.receive({ bridge: 'token', type: 'paste' });
  assert.equal(h.reads(), 0);
  await h.command('paste');
  assert.equal(h.reads(), 1);
  assert.ok(
    h.events.some((e) => e.type === 'pasteText' && e.text === 'sample'),
  );
  h.setEnabled(false);
  await h.command('paste');
  await webview.receive({
    bridge: 'token',
    type: 'copyText',
    id: 1,
    text: 'disabled',
  });
  assert.equal(h.reads(), 1);
  assert.deepEqual(h.clipboard, []);
  assert.ok(h.events.some((e) => e.type === 'copyResult' && e.error));
  await h.send({ type: 'listDevices' });
  await h.send({ type: 'copyCapabilities', deviceId: 'ios-1' });
  assert.deepEqual(h.clipboard, []);
});

test('only a confirmed manual Attach fallback can copy the original ID once', async () => {
  for (const result of [
    'attached',
    'prepared',
    'manual',
    'cancel',
    'disabled',
    'disableDuringPrompt',
  ]) {
    const h = host();
    const serverUrl = 'http://127.0.0.1:4723';
    await h.send({ type: 'listSessions', serverUrl });
    await h.send({ type: 'attachSession', sessionId: 'phone', serverUrl });
    if (result === 'disabled') h.setEnabled(false);
    h.choose(async (_, copy) => {
      if (result === 'disableDuringPrompt') h.setEnabled(false);
      return result === 'cancel' ? undefined : copy;
    });
    const webview = h.panels()[0].webview;
    const notify = (text) =>
      webview.receive({
        bridge: 'token',
        type: 'attachResult',
        text,
        sessionId: 'wrong',
      });
    await notify(['attached', 'prepared'].includes(result) ? result : 'manual');
    await notify('manual');
    assert.equal(
      h.dialogs.length,
      ['attached', 'prepared', 'disabled'].includes(result) ? 0 : 1,
    );
    assert.deepEqual(h.clipboard, result === 'manual' ? ['phone'] : []);
  }
});

test('managed Appium masks both streams before writing to the output channel', async () => {
  const h = host();
  await h.start();
  h.child.stdout.emit('data', '[HTTP] GET /session/secret/source 200\n');
  h.child.stderr.emit('data', 'appium:ud');
  h.child.stderr.emit('data', 'id=secret\n');
  const logs = h.logs.join('');
  assert.ok(!logs.includes('secret'));
  assert.ok(logs.includes('GET /session/[REDACTED]/source 200'));
  assert.ok(logs.includes('appium:udid=[REDACTED]'));
});

test('managed discovery defaults off and pending changes never stop the server', async () => {
  const h = host();
  await h.start();
  assert.equal(h.dialogs.length, 0);
  assert.equal(h.launches.length, 1);
  assert.ok(!h.launches[0].some((arg) => arg.includes('allow-insecure')));
  assert.match(h.discoveryState().status, /無効/);
  h.setDiscovery(true);
  assert.match(h.discoveryState().status, /無効/);
  assert.match(h.discoveryState().restart, /再起動/);
  await h.send({ type: 'listSessions', serverUrl: 'http://localhost:4723' });
  assert.ok(h.events.some((e) => e.type === 'sessionsFailed'));
  assert.ok(h.events.some((e) => e.actions?.[0].type === 'discoverySettings'));
  assert.equal(h.kills(), 0);
  h.setDiscovery(false);
  assert.equal(h.discoveryState().restart, '');
});

test('discovery requires explicit first launch consent, including after cancellation', async () => {
  const h = host();
  h.setDiscovery(true);
  await h.start();
  assert.equal(h.launches.length, 0);
  assert.match(h.dialogs[0][1].detail, /セッションID/);
  h.choose(async (_, __, accept) => accept);
  await h.start();
  assert.equal(h.dialogs.length, 2);
  assert.ok(h.launches[0].includes('--allow-insecure=*:session_discovery'));
  assert.match(h.discoveryState().status, /有効/);
  h.setDiscovery(false);
  assert.match(h.discoveryState().restart, /再起動/);
  assert.equal(h.kills(), 0);
  await h.stop();
  assert.equal(h.discoveryState().restart, '');
  assert.match(h.discoveryState().status, /次回起動/);
});

test('reconnect targets the active matching editor or asks without opening another tab', async () => {
  const h = host();
  await h.start();
  await h.open('http://localhost:4723/');
  const [first, second] = h.panels();
  first.active = false;
  await h.reconnect();
  assert.ok(second.revealed);
  second.active = false;
  second.revealed = false;
  const successes = () =>
    h.events.filter((m) => m.text?.includes('接続を確認')).length;
  const count = successes();
  await h.reconnect();
  assert.equal(successes(), count);
  assert.equal(h.panels().length, 2);
  assert.ok(!first.revealed && !second.revealed);
  h.choose((items) => items[1]);
  await h.reconnect();
  assert.ok(second.revealed && !first.revealed);
});

test('changing or clearing the watched URL aborts the previous fetch', async () => {
  const h = host();
  const watch = (serverUrl) => h.send({ type: 'watchServer', serverUrl });
  const pending = watch('http://localhost:4723');
  const first = h.signals.at(-1);
  const next = watch('http://localhost:4724');
  const second = h.signals.at(-1);
  await watch('');
  await Promise.all([pending, next]);
  assert.ok(first.aborted && second.aborted);
});

test('failed panel setup releases the relay and partial editor exactly once', async () => {
  const h = host();
  h.window.createWebviewPanel = () => {
    throw new Error('creation failed');
  };
  await h.open();
  assert.equal(h.closed.length, 1);
  let disposed = 0;
  h.window.createWebviewPanel = () => ({
    onDidDispose(cb) {
      this.cleanup = cb;
    },
    dispose() {
      disposed++;
      this.cleanup();
    },
    webview: {
      onDidReceiveMessage() {},
      set html(_) {
        throw new Error('render failed');
      },
    },
  });
  await h.open();
  assert.equal(disposed, 1);
  assert.equal(h.closed.length, 2);
});

test('palette starts only the server, opens a chosen device, switches tabs and confirms stop', async () => {
  const h = host();
  h.window.showInformationMessage = () => {};
  await h.send({ type: 'watchServer', serverUrl: 'http://localhost:4723' });
  await h.command('startServer');
  assert.equal(h.launches.length, 1);
  assert.equal(h.panels().length, 0);
  h.choose((items) => items.find((item) => item.id === 'ios-1'));
  await h.command('selectDevice');
  h.choose((items) => items[0]);
  assert.match(h.panels()[0].title, /iPhone Test/);
  await h.open();
  await h.command('switchTab');
  assert.equal(h.panels()[0].revealed, true);
  h.choose(async () => undefined);
  await h.command('stopServer');
  assert.equal(h.kills(), 0);
  h.choose(async () => '停止する');
  const connection = () =>
    h.events.filter((event) => event.type === 'connection').at(-1);
  assert.equal(connection().owner, 'managed');
  await h.command('stopServer');
  assert.equal(h.kills(), 1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(connection().status, 'disconnected');
  assert.equal(connection().owner, 'unknown');
});

test('port conflict recovery preserves the chosen device and base path and is single-use', async () => {
  const h = host();
  h.occupied.add('4723');
  await h.send({ type: 'listDevices' });
  await h.send({
    type: 'openDevice',
    serverUrl: 'http://localhost:4723/wd/hub',
    deviceId: 'ios-1',
  });
  assert.equal(h.launches.length, 0);
  assert.equal(h.events.find((e) => e.actions)?.actions[0].type, 'choosePort');
  h.window.showInputBox = async () => undefined;
  await h.send({ type: 'choosePort' });
  assert.equal(h.launches.length, 0);
  h.window.showInputBox = async () => '4725';
  await h.send({ type: 'choosePort' });
  assert.equal(h.launches.length, 1);
  assert.ok(h.launches[0].includes('4725'));
  assert.ok(h.launches[0].includes('/wd/hub'));
  assert.match(h.panels()[0].title, /iPhone Test/);
  await h.send({ type: 'choosePort' });
  assert.equal(h.panels().length, 1);
});

test('timeout offers logs and retries only the failed start operation', async (t) => {
  const { AppiumServerController } = require('../out/appium-server');
  const { StartupError } = require('../out/recovery');
  const h = host();
  const start = t.mock.method(AppiumServerController.prototype, 'start');
  start.mock.mockImplementationOnce(async (url) => {
    throw new StartupError('timeout', url);
  });
  await h.start();
  const actions = h.events.find((e) => e.actions).actions;
  assert.deepEqual(
    actions.map((item) => item.type),
    ['retryStartup', 'showOutput'],
  );
  await h.send({ type: 'retryStartup' });
  assert.equal(h.panels().length, 1);
  await h.send({ type: 'retryStartup' });
  assert.equal(h.panels().length, 1);
});

test('workspace follows manual URL changes even when a previous Inspector finishes opening later', async () => {
  const h = host();
  const first = 'http://127.0.0.1:4723';
  const second = 'http://127.0.0.1:4730/wd/hub';
  const previous = h.open(first);
  await h.send({ type: 'watchServer', serverUrl: second });
  await previous;
  await h.command('workspace');
  assert.deepEqual(
    h.requests.filter((url) => url.endsWith('/inspector')),
    [`${first}/inspector`, 'http://127.0.0.1:4730/inspector'],
  );
  assert.ok(h.requests.includes(`${second}/status`));
  assert.match(h.panels()[0].title, /4723/);
  assert.match(h.panels()[1].title, /4730/);
});

test('workspace never falls back to the last valid URL after clearing or invalidating input', async () => {
  const h = host();
  await h.open();
  for (const serverUrl of ['', 'https://example.org']) {
    await h.send({ type: 'watchServer', serverUrl });
    const before = h.requests.length;
    await h.command('workspace');
    assert.equal(h.requests.length, before);
    assert.equal(h.panels().length, 1);
  }
});

test('cancel during preflight prevents spawn, clears loading and permits retry', async () => {
  const h = host();
  const start = h.start();
  await h.send({ type: 'cancelStartup' });
  await start;
  assert.equal(h.launches.length, 0);
  assert.equal(h.panels().length, 0);
  assert.deepEqual(
    h.events.filter((m) => m.type === 'startupState').map((m) => m.active),
    [true, false],
  );
  assert.equal(
    h.events.filter((m) => m.type === 'loading').at(-1).active,
    false,
  );
  assert.ok(!h.events.some((m) => m.level === 'error'));
  await h.start();
  assert.equal(h.launches.length, 1);
  await h.send({ type: 'cancelStartup' });
  assert.equal(h.kills(), 0);
});

test('stop command cancels startup while the owned process is waiting for status', async (t) => {
  const { AppiumServerController } = require('../out/appium-server');
  const waiting = Promise.withResolvers();
  const h = host();
  t.mock.method(
    AppiumServerController.prototype,
    'isReachable',
    async function (_, signal) {
      if (!this.isRunning) return false;
      waiting.resolve(signal);
      return new Promise((resolve) =>
        signal.addEventListener('abort', () => resolve(false), { once: true }),
      );
    },
  );
  const start = h.start();
  const signal = await waiting.promise;
  await h.command('stopServer');
  await start;
  assert.equal(signal.aborted, true);
  assert.equal(h.kills(), 1);
  assert.equal(h.panels().length, 0);
  assert.ok(!h.events.some((m) => m.level === 'error'));
});

test('Android foreground app is previewed, copied on request and prefilled in the Inspector tab', async () => {
  const h = host();
  const deviceId = 'android-1';
  await h.send({ type: 'listDevices' });
  await h.send({
    type: 'detectApp',
    deviceId,
    udid: 'forged',
    appPackage: 'forged',
  });
  const template = h.events
    .filter((m) => m.type === 'capabilitiesTemplate')
    .at(-1);
  const caps = JSON.parse(template.text);
  assert.equal(caps['appium:appPackage'], 'org.sample');
  assert.equal(caps['appium:appActivity'], 'org.sample.Main');
  assert.deepEqual(h.clipboard, []);
  assert.equal(h.launches.length, 0);
  await h.send({ type: 'copyCapabilities', deviceId });
  assert.equal(h.clipboard[0], template.text);
  await h.send({
    type: 'openDevice',
    deviceId,
    serverUrl: 'http://localhost:4723',
  });
  assert.deepEqual(h.config().device.caps, caps);
  await h.send({ type: 'deviceCapabilities', deviceId });
  assert.equal(h.events.at(-1).hasApp, false);
  assert.equal(h.config().device.caps['appium:appPackage'], 'org.sample');
});
