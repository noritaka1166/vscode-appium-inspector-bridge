const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createSessionController } = require('../out/session-controller');
const { createDeviceController } = require('../out/device-controller');
const { createStorageController } = require('../out/storage-controller');
const { createConfiguration } = require('../out/configuration');
const {
  createEnvironmentController,
} = require('../out/environment-controller');

const url = 'http://127.0.0.1:4723';

test('session requests and invalidation are scoped to each controller', async () => {
  const pending = Promise.withResolvers();
  const opened = [];
  const create = (listRunningSessions) =>
    createSessionController({
      vscode: { workspace: { isTrusted: true } },
      post: () => {},
      appiumServer: { manages: () => false },
      listRunningSessions,
      openTab: async (server, options) =>
        opened.push([server, options.attachSessionId]),
    });
  const report = { serverUrl: url, sessions: [{ id: 'session' }] };
  const first = create(() => pending.promise);
  const second = create(async () => report);
  const loading = first.loadSessions(url, false);
  await second.loadSessions(url, false);
  first.invalidate();
  pending.resolve(report);
  await loading;
  const message = {
    type: 'attachSession',
    serverUrl: url,
    sessionId: 'session',
  };
  await assert.rejects(first.attachSession(message));
  await second.attachSession(message);
  assert.deepEqual(opened, [[url, 'session']]);
});

test('device selection and cached device reports stay local to one controller', async () => {
  const create = (id, post) =>
    createDeviceController({
      vscode: {
        workspace: { isTrusted: true },
        window: { showQuickPick: async (items) => items[0] },
      },
      listDevices: async () => ({
        devices: [
          { id, name: id, platform: 'Android', udid: id, state: 'ready' },
        ],
        notes: [],
      }),
      post,
      clipboardEnabled: () => false,
    });
  const events = [];
  const first = create('one', (event) => events.push(event));
  const second = create('two', () => {});
  assert.equal((await first.selectDevice()).id, 'one');
  await second.loadDevices();
  assert.throws(() => second.selectedDevice('one'));
  await first.loadDevices(true);
  assert.equal(events.length, 1);
  first.replay();
  assert.equal(events.at(-1).report.devices[0].id, 'one');
});

test('storage changes invalidate the affected store and reread the current configuration', () => {
  let change,
    temporary = false,
    invalidated = 0;
  const events = [];
  const vscode = {
    workspace: {
      getConfiguration: () => ({
        get: (key, fallback) =>
          key === 'temporaryMode' ? temporary : fallback,
      }),
      onDidChangeConfiguration(cb) {
        change = cb;
        return {
          dispose() {
            change = undefined;
          },
        };
      },
    },
  };
  const post = (message) => events.push(message);
  const configuration = createConfiguration({ vscode, post });
  const storage = createStorageController({
    vscode,
    post,
    settings: {
      invalidate() {
        invalidated++;
      },
    },
    storagePolicy: configuration.storagePolicy,
    hasPanels: () => false,
  });
  const watcher = configuration.watch(storage.onStorageChange);
  change({ affectsConfiguration: (key) => key.endsWith('clipboard.enabled') });
  assert.equal(invalidated, 0);
  temporary = true;
  change({ affectsConfiguration: (key) => key.endsWith('.storage') });
  assert.equal(invalidated, 1);
  assert.equal(events.at(-1).type, 'storageState');
  assert.equal(configuration.storagePolicy().temporary, true);
  watcher.dispose();
  assert.equal(change, undefined);
});

test('plugin installation uses the active trusted workspace and injected runner', async () => {
  const calls = [];
  const folders = ['first', 'active'].map((fsPath) => ({ uri: { fsPath } }));
  const environment = createEnvironmentController({
    vscode: {
      workspace: {
        isTrusted: true,
        workspaceFolders: folders,
        getWorkspaceFolder: () => folders[1],
      },
      window: { activeTextEditor: { document: { uri: folders[1].uri } } },
    },
    running: () => false,
    post: () => {},
    output: { appendLine() {}, show() {} },
    tools: {
      resolveWorkspaceAppiumExecutable: async (folder) => `${folder}/appium`,
      resolveAppiumExecutable: assert.fail,
      createAppiumRunner: () => async () => '',
      checkEnvironment: async () => ({ canStart: true, items: [] }),
    },
    run: async (file, args, { cwd }) => calls.push([file, args, cwd]),
  });
  await environment.installOfficial();
  assert.deepEqual(calls, [
    ['active/appium', ['plugin', 'install', 'inspector'], 'active'],
  ]);
});

test('concurrent device requests share a scan and the next manual refresh runs again', async () => {
  let scans = 0;
  const events = [];
  const devices = createDeviceController({
    vscode: { workspace: { isTrusted: true } },
    post: (m) => events.push(m),
    listDevices: async () => {
      scans++;
      return { devices: [], notes: [] };
    },
  });
  await Promise.all([
    devices.loadDevices(true),
    devices.loadDevices(),
    devices.loadDevices(true),
  ]);
  assert.equal(scans, 1);
  assert.equal(events.length, 1);
  await devices.loadDevices();
  assert.equal(scans, 2);
});

test('preflight reuses only recent successful checks of the same runtime and manual checks always run', async (t) => {
  let now = 100,
    checks = 0,
    folder = 'one',
    canStart = true;
  t.mock.method(Date, 'now', () => now);
  const environment = createEnvironmentController({
    vscode: {
      workspace: {
        isTrusted: true,
        get workspaceFolders() {
          return [{ uri: { fsPath: folder } }];
        },
      },
      window: {},
    },
    output: { appendLine() {} },
    post: () => {},
    tools: {
      resolveWorkspaceAppiumExecutable: async () => '/appium',
      createAppiumRunner: () => async () => '',
      checkEnvironment: async () => {
        checks++;
        return { items: [], canStart };
      },
    },
  });
  await environment.inspectEnvironment();
  await environment.preflight();
  assert.equal(checks, 1);
  now += 30000;
  await environment.preflight();
  assert.equal(checks, 2);
  folder = 'two';
  await environment.preflight();
  assert.equal(checks, 3);
  canStart = false;
  await environment.inspectEnvironment();
  await environment.preflight();
  assert.equal(checks, 5);
});

test('device picker puts connected and booted devices before stopped devices', async () => {
  const devices = [
    { id: 'stopped', platform: 'Android', avd: 'Pixel' },
    { id: 'booted', platform: 'iOS', booted: true },
    { id: 'connected', platform: 'Android' },
  ];
  const controller = createDeviceController({
    vscode: {
      workspace: { isTrusted: true },
      window: {
        showQuickPick: async (items) => {
          assert.deepEqual(
            items.map((item) => item.id),
            ['booted', 'connected', 'stopped'],
          );
          return items[0];
        },
      },
    },
    listDevices: async () => ({ devices, notes: [] }),
    post() {},
  });
  assert.equal((await controller.selectDevice()).id, 'booted');
  assert.equal(devices[0].id, 'stopped');
});

test('a different AVD on the same serial does not inherit the detected app', async () => {
  const id = 'Android:emulator-5554';
  let runningAvd = 'Pixel';
  const controller = createDeviceController({
    vscode: { workspace: { isTrusted: true } },
    post() {},
    listDevices: async () => ({
      devices: [{ id, platform: 'Android', udid: 'emulator-5554', runningAvd }],
      notes: [],
    }),
    detectForegroundApp: async () => ({
      appPackage: 'com.example',
      appActivity: 'com.example.Main',
    }),
  });
  await controller.loadDevices();
  await controller.detectApp(id);
  await controller.loadDevices();
  assert.ok(controller.selectedDevice(id).foregroundApp);
  runningAvd = 'Tablet';
  await controller.loadDevices(true);
  assert.equal(controller.selectedDevice(id).foregroundApp, undefined);
});
