const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  createEnvironmentController,
} = require('../out/environment-controller');
const { driverChoices } = require('../out/driver-management');
const { checkEnvironment } = require('../out/environment');
const { parseLauncherMessage } = require('../out/webview-protocol');
const { setLanguage } = require('../out/i18n');
setLanguage('en');
function report(drivers = {}) {
  return checkEnvironment(async ([cmd]) =>
    cmd === '--version'
      ? '3.1.0'
      : JSON.stringify(cmd === 'driver' ? drivers : {}),
  );
}
const installed = { installed: true, version: '6.0.0' };
test('driver choices are platform-specific and never execute arbitrary driver identifiers', async () => {
  const state = await report({ uiautomator2: installed, 'bad;arg': installed });
  assert.deepEqual(
    driverChoices(state, 'darwin').map((item) => item.args),
    [
      ['driver', 'update', 'uiautomator2'],
      ['driver', 'install', 'xcuitest'],
    ],
  );
  assert.equal(driverChoices(state, 'win32').length, 1);
  assert.deepEqual(
    parseLauncherMessage({
      type: 'showDriverGuide',
      args: ['--unsafe'],
      driver: 'bad',
    }),
    { type: 'showDriverGuide' },
  );
  state.items[2].status = 'error';
  assert.throws(() => driverChoices(state));
});
function host() {
  const h = {
    calls: [],
    events: [],
    checks: 0,
    enabled: true,
    trusted: true,
    choice: 0,
    versions: {},
  };
  const environment = createEnvironmentController({
    vscode: {
      workspace: {
        get isTrusted() {
          return h.trusted;
        },
        workspaceFolders: [{ uri: { fsPath: '/project' } }],
      },
      window: {
        showQuickPick: async (items) => items[0],
        showWarningMessage: async (_, options, ...actions) => {
          assert.ok(options.modal);
          assert.match(options.detail, /project\/appium/);
          h.actions = actions;
          return actions[h.choice];
        },
      },
      env: {
        clipboard: {
          writeText: async (text) => {
            h.copied = text;
          },
        },
      },
    },
    running: () => h.running,
    visible: () => true,
    clipboardEnabled: () => h.enabled,
    post: (event) => h.events.push(event),
    output: { show() {}, appendLine() {} },
    tools: {
      resolveWorkspaceAppiumExecutable: async () => '/project/appium',
      resolveAppiumExecutable: assert.fail,
      createAppiumRunner: (get) => get,
      checkEnvironment: async (get) => {
        h.checks++;
        assert.equal((await get()).cwd, '/project');
        return report(h.versions);
      },
    },
    run: async (file, args, { cwd }) => {
      h.calls.push([file, args, cwd]);
      if (!h.skip) h.versions.uiautomator2 = installed;
    },
  });
  h.manage = environment.showDriverGuide;
  return h;
}
test('confirmed install and update pin workspace runtime and verify the result', async () => {
  const h = host();
  await h.manage();
  await h.manage();
  assert.equal(h.checks, 4);
  assert.deepEqual(h.calls, [
    ['/project/appium', ['driver', 'install', 'uiautomator2'], '/project'],
    ['/project/appium', ['driver', 'update', 'uiautomator2'], '/project'],
  ]);
  assert.match(h.events.at(-1).text, /remains at 6.0.0/);
});
test('copy, cancellation and disabled clipboard never install', async () => {
  const h = host();
  h.choice = 1;
  await h.manage();
  assert.equal(h.copied, 'appium driver install uiautomator2');
  h.enabled = false;
  await h.manage();
  assert.equal(h.actions.length, 1);
  h.choice = -1;
  await h.manage();
  assert.deepEqual(h.calls, []);
});
test('untrusted workspace and running server block modifications', async () => {
  const h = host();
  h.trusted = false;
  await assert.rejects(h.manage(), /Trust/);
  assert.equal(h.checks, 0);
  h.trusted = true;
  h.running = true;
  await assert.rejects(h.manage(), /Stop/);
  assert.deepEqual(h.calls, []);
});
test('missing driver after command is not reported as success', async () => {
  const h = host();
  h.skip = true;
  await assert.rejects(h.manage(), /verify/);
  assert.ok(!h.events.some((e) => e.level === 'success'));
});
