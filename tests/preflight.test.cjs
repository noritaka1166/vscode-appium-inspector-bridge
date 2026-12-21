const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

function setup({
  trusted = true,
  reachable = false,
  canStart = false,
  remediation,
  issue,
  occupied = false,
  scanGate,
} = {}) {
  let provider,
    checks = 0,
    spawns = 0,
    scans = 0,
    copied,
    outputShows = 0;
  const events = [],
    requests = [];
  const report = {
    canStart,
    items: [
      {
        name: 'Appium',
        status: canStart ? 'ok' : 'error',
        detail: 'test',
        remediation,
      },
    ],
  };
  const vscode = {
    env: {
      clipboard: {
        writeText: async (text) => {
          copied = text;
        },
      },
    },
    workspace: {
      getConfiguration: () => ({ get: (_, fallback) => fallback }),
      onDidChangeConfiguration() {},
      isTrusted: trusted,
    },
    window: {
      createOutputChannel: () => ({
        appendLine() {},
        show() {
          outputShows++;
        },
      }),
      registerWebviewViewProvider: (_, p) => {
        provider = p;
      },
    },
    commands: { registerCommand() {} },
    Uri: { joinPath: (...parts) => parts.join('/') },
  };
  const exports = {};
  const localGet = async (url) => {
    requests.push(String(url));
    return {
      ok: String(url).endsWith('/status') && reachable,
      json: async () => ({ value: { ready: true } }),
      text: async () => '',
    };
  };
  vm.runInNewContext(fs.readFileSync('out/extension.js', 'utf8'), {
    exports,
    URL,
    AbortSignal,
    require: (name) => {
      if (name === './local-http') return { localGet };
      if (name === 'vscode') return vscode;
      if (name === './recovery')
        return {
          ...require('../out/recovery'),
          portInUse: async () => occupied,
        };
      if (name === './devices')
        return {
          ...require('../out/devices'),
          listDevices: async () => {
            scans++;
            if (scanGate) await scanGate;
            return {
              devices: [
                {
                  id: 'Android:test',
                  udid: 'test',
                  name: 'Pixel',
                  platform: 'Android',
                  state: 'device',
                },
              ],
              notes: [],
              issue,
            };
          },
        };
      if (name === './environment')
        return {
          checkEnvironment: async () => {
            checks++;
            return report;
          },
          createAppiumRunner: () => async () => '',
          resolveAppiumExecutable: async () => '/trusted/appium',
          resolveWorkspaceAppiumExecutable: async () => undefined,
        };
      if (name === 'node:child_process')
        return {
          spawn: () => {
            spawns++;
            throw Error('test: stop before real spawn');
          },
        };
      return name.startsWith('./')
        ? require(`../out/${name.slice(2)}`)
        : require(name);
    },
  });
  exports.activate({ extensionUri: 'extension', subscriptions: [] });
  const view = {
    cspSource: 'test:',
    asWebviewUri: (x) => x,
    postMessage: (m) => events.push(m),
    onDidReceiveMessage(cb) {
      this.receive = cb;
    },
  };
  provider.resolveWebviewView({ webview: view, onDidDispose() {} });
  return {
    view,
    events,
    requests,
    checks: () => checks,
    spawns: () => spawns,
    scans: () => scans,
    copied: () => copied,
    outputShows: () => outputShows,
  };
}
test('manual check posts results, replays them on ready, and clears loading', async () => {
  const host = setup();
  assert.match(host.view.html, /check-environment/);
  await host.view.receive({ type: 'checkEnvironment' });
  assert.equal(host.checks(), 1);
  assert.ok(host.events.some((m) => m.type === 'environment'));
  assert.equal(
    host.events.filter((m) => m.type === 'loading').at(-1).active,
    false,
  );
  await host.view.receive({ type: 'ready' });
  assert.equal(host.events.filter((m) => m.type === 'environment').length, 2);
});
test('failed preflight prevents spawn; successful preflight proceeds to spawn', async () => {
  for (const canStart of [false, true]) {
    const host = setup({ canStart });
    await host.view.receive({
      type: 'startOfficial',
      serverUrl: 'http://127.0.0.1:4723',
    });
    assert.equal(host.checks(), 1);
    assert.equal(host.spawns(), canStart ? 1 : 0);
    assert.equal(host.events.at(-1).active, false);
  }
});
test('existing server bypasses local preflight and tries Inspector endpoint', async () => {
  const host = setup({ reachable: true });
  await host.view.receive({
    type: 'startOfficial',
    serverUrl: 'http://127.0.0.1:4723',
  });
  assert.equal(host.checks(), 0);
  assert.equal(host.spawns(), 0);
  assert.ok(host.requests.some((url) => url.endsWith('/inspector')));
});
test('untrusted workspace never executes diagnostic or server commands', async () => {
  const host = setup({ trusted: false });
  await host.view.receive({ type: 'checkEnvironment' });
  await host.view.receive({ type: 'listDevices' });
  assert.equal(host.scans(), 0);
  await host.view.receive({
    type: 'startOfficial',
    serverUrl: 'http://127.0.0.1:4723',
  });
  assert.equal(host.checks(), 0);
  assert.equal(host.spawns(), 0);
  assert.ok(
    host.events.some((m) => m.type === 'notice' && m.text.includes('信頼')),
  );
});
test('device selection generates and copies only enumerated device capabilities', async () => {
  const host = setup();
  await host.view.receive({ type: 'listDevices' });
  assert.equal(host.scans(), 1);
  assert.ok(host.events.some((m) => m.type === 'devices'));
  await host.view.receive({
    type: 'deviceCapabilities',
    deviceId: 'Android:test',
  });
  const template = host.events.find(
    (m) => m.type === 'capabilitiesTemplate',
  ).text;
  assert.equal(JSON.parse(template)['appium:udid'], 'test');
  assert.equal(host.copied(), undefined);
  await host.view.receive({ type: 'copyCapabilities', deviceId: 'invalid' });
  assert.equal(host.copied(), undefined);
  await host.view.receive({
    type: 'copyCapabilities',
    deviceId: 'Android:test',
  });
  assert.equal(host.copied(), template);
  assert.equal(host.spawns(), 0);
});
test('showing logs does not leave the launcher loading', async () => {
  const host = setup();
  const loadingEvents = host.events.filter(
    (event) => event.type === 'loading',
  ).length;
  await host.view.receive({ type: 'showOutput' });
  assert.equal(host.outputShows(), 1);
  assert.equal(
    host.events.filter((event) => event.type === 'loading').length,
    loadingEvents,
  );
});

test('failed prerequisites point directly to the relevant installer', async () => {
  for (const remediation of ['installAppium', 'installOfficial']) {
    const h = setup({ remediation });
    await h.view.receive({
      type: 'startOfficial',
      serverUrl: 'http://localhost:4723',
    });
    assert.equal(
      h.events.find((e) => e.type === 'notice').actions[0].type,
      remediation,
    );
    assert.equal(h.spawns(), 0);
  }
});

test('manual diagnostics expose port and Android guidance without launching anything', async () => {
  const h = setup({ issue: 'checkSdk', occupied: true });
  await h.view.receive({ type: 'checkEnvironment' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(h.events.find((e) => e.type === 'portCheck').text.includes('4723'));
  assert.equal(
    h.events.find((e) => e.type === 'devices').action.type,
    'checkSdk',
  );
  assert.equal(h.spawns(), 0);
});

test('hung preflight times out and a late result cannot start a server', async (t) => {
  const { createInspectorLauncher } = require('../out/inspector-launcher');
  const { StartupError } = require('../out/recovery');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = Promise.withResolvers();
  const entered = Promise.withResolvers();
  const events = [];
  let starts = 0;
  const launcher = createInspectorLauncher({
    output: { appendLine() {} },
    vscode: {
      workspace: { isTrusted: true },
      window: { showInformationMessage() {} },
    },
    post: (m) => events.push(m),
    connectionMonitor: { record() {} },
    appiumServer: {
      isReachable: async () => false,
      start: async () => {
        starts++;
      },
    },
    portInUse: async () => false,
    inspectEnvironment: async (signal) => {
      entered.resolve(signal);
      return pending.promise;
    },
    confirmDiscovery: async () => false,
  });
  const launch = launcher.launch({
    serverUrl: launcher.currentUrl,
    serverOnly: true,
  });
  const signal = await entered.promise;
  t.mock.timers.tick(35000);
  await assert.rejects(
    launch,
    (e) => e instanceof StartupError && e.reason === 'timeout',
  );
  assert.equal(signal.aborted, true);
  assert.deepEqual(events.at(-1), { type: 'startupState', active: false });
  pending.resolve({ canStart: true });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(starts, 0);
  await launcher.retryLaunch('retryStartup');
  assert.equal(starts, 1);
});

for (const blocked of ['devices', 'portCheck']) {
  test(
    'manual check unlocks the sidebar while waiting for ' + blocked,
    async () => {
      const gate = Promise.withResolvers();
      const h = setup(
        blocked === 'devices'
          ? { scanGate: gate.promise }
          : { occupied: gate.promise },
      );
      const check = h.view.receive({ type: 'checkEnvironment' });
      await new Promise((resolve) => setImmediate(resolve));
      const before = h.events.slice();
      gate.resolve(true);
      await check;
      await new Promise((resolve) => setImmediate(resolve));
      assert.ok(before.some((m) => m.type === 'environment'));
      assert.equal(
        before.filter((m) => m.type === 'loading').at(-1).active,
        false,
      );
      assert.ok(!before.some((m) => m.type === blocked));
      assert.ok(h.events.some((m) => m.type === blocked));
    },
  );
}

for (const reason of ['occupied', 'timeout']) {
  test(`AVD retry after ${reason} resolves the same name after device list refresh`, async (t) => {
    const { createInspectorLauncher } = require('../out/inspector-launcher');
    const { StartupError } = require('../out/recovery');
    const startup = require('../out/device-start');
    const prepare = startup.prepareDevice;
    let refreshed = false;
    const opened = [];
    const steps = [];
    const original = {
      id: 'AVD:Pixel',
      name: 'Pixel',
      avd: 'Pixel',
      platform: 'Android',
      udid: '',
    };
    t.mock.method(startup, 'prepareDevice', (device, signal, _, waiting) =>
      prepare(
        device,
        signal,
        {
          async run(_, args) {
            if (args[0] === 'devices')
              return 'List of devices attached\nemulator-5554 device\nemulator-5556 device\n';
            if (args[2] === 'emu')
              return (args[1] === 'emulator-5554') !== refreshed
                ? 'Pixel\nOK'
                : 'Other\nOK';
            return '1';
          },
          async startEmulator() {
            assert.fail('must reuse the running AVD');
          },
        },
        waiting,
      ),
    );
    const launcher = createInspectorLauncher({
      output: { appendLine() {} },
      post(message) {
        if (message.step) steps.push(message.step);
      },
      hasView: () => true,
      vscode: {
        workspace: { isTrusted: true },
        window: { showInputBox: async () => '4724' },
      },
      selectedDevice(id) {
        assert.equal(refreshed, false);
        assert.equal(id, original.id);
        return original;
      },
      connectionMonitor: { record() {} },
      appiumServer: {
        async isReachable(url) {
          if (!refreshed) {
            refreshed = true;
            throw new StartupError(reason, url);
          }
          return true;
        },
      },
      fetch: async () => ({ ok: true, text: async () => 'Appium Inspector' }),
      inspectorPanels: {
        async open(_, url, options) {
          opened.push({ url, options });
        },
      },
    });
    await assert.rejects(
      launcher.launch({
        serverUrl: launcher.currentUrl,
        deviceId: original.id,
        autoStart: true,
        serverOnly: false,
      }),
      StartupError,
    );
    const action = reason === 'occupied' ? 'choosePort' : 'retryStartup';
    await launcher.retryLaunch(action);
    await launcher.retryLaunch(action);
    assert.deepEqual(steps, [1, 2, 3, 1, 2, 3, 4]);
    assert.equal(opened.length, 1);
    assert.equal(opened[0].options.device.udid, 'emulator-5556');
    assert.equal(opened[0].options.autoStart, true);
    assert.equal(
      new URL(opened[0].url).port,
      reason === 'occupied' ? '4724' : '4723',
    );
  });
}
