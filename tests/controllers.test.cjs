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
      rememberServer: () => {},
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
