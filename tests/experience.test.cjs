const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  showStatus,
  runSetup,
  LogHistory,
  recoveryActions,
  SetupRequired,
} = require('../out/experience');
const { parseLauncherMessage } = require('../out/webview-protocol');

test('status bar shows the monitored address, opens the sidebar and hides invalid input', () => {
  const item = { show() {} };
  for (const [status, pattern] of [
    ['checking', /sync/],
    ['connected', /plug/],
    ['disconnected', /disconnect/],
  ]) {
    showStatus(item, { status, url: 'http://localhost:4723' });
    assert.match(item.text, pattern);
    assert.match(item.tooltip, /4723/);
    assert.equal(item.command, 'appiumInspectorBridge.open');
  }
  showStatus(item, { status: 'invalid', url: 'secret' });
  assert.doesNotMatch(item.tooltip, /secret/);
});
test('log export is bounded, redacted, and writes only after file selection', async () => {
  const log = new LogHistory(1024);
  const writes = [];
  const api = {
    window: {
      showSaveDialog: async () => undefined,
      showInformationMessage() {},
    },
    workspace: {
      fs: { writeFile: async (_, bytes) => writes.push(bytes.toString()) },
    },
  };
  log.record('expired'.repeat(200));
  log.record('password=secret123\nAuthorization: Bearer hidden');
  log.record('sessionId=abc123\nappium:udid=phone123');
  await log.export(api);
  assert.equal(writes.length, 0);
  api.window.showSaveDialog = async () => ({ path: 'logs.txt' });
  await log.export(api);
  assert.equal(writes.length, 1);
  assert.match(writes[0], /REDACTED/);
  assert.doesNotMatch(writes[0], /expired|secret123|hidden|abc123|phone123/);
});
test('recovery offers only protocol actions and distinguishes plugin failure from offline', () => {
  for (const [type, trust, cause, action] of [
    ['openOfficial', true, undefined, 'startOfficial'],
    ['openOfficial', true, new SetupRequired(), 'setupWizard'],
    ['listDevices', false, undefined, 'manageTrust'],
    ['listSessions', true, undefined, 'listSessions'],
  ]) {
    const choices = recoveryActions(type, trust, cause);
    assert.equal(choices[0].type, action);
    for (const item of choices)
      assert.ok(
        parseLauncherMessage({ ...item, serverUrl: 'http://localhost' }),
      );
  }
});
test('wizard requires plugin confirmation, rechecks prerequisites and allows cancellation before launch', async () => {
  const calls = [];
  let installed = false,
    approve = false,
    launch = false;
  const window = {
    showQuickPick: async (items, { title }) =>
      title.startsWith('3/') && !launch ? undefined : items[0],
    showWarningMessage: async (_, __, accept) => (approve ? accept : undefined),
  };
  const steps = {
    check: async () => {
      calls.push('check');
      return {
        canStart: installed,
        items: installed
          ? []
          : [{ remediation: 'installOfficial', detail: 'missing' }],
      };
    },
    installOfficial: async () => {
      calls.push('install');
      installed = true;
    },
    launch: async () => calls.push('launch'),
  };
  await runSetup(window, steps);
  assert.deepEqual(calls, ['check']);
  approve = true;
  await runSetup(window, steps);
  assert.deepEqual(calls, ['check', 'check', 'install', 'check']);
  launch = true;
  await runSetup(window, steps);
  assert.deepEqual(calls.slice(-2), ['check', 'launch']);
});

test('device polling runs only while expanded, enabled and visible, and skips busy intervals', () => {
  const vm = require('node:vm');
  const fs = require('node:fs');
  const elements = new Map(),
    messages = [];
  const getElementById = (id) => {
    if (!elements.has(id)) elements.set(id, { value: '', checked: true });
    return elements.get(id);
  };
  let tick, visibility, receive;
  const main = { inert: false };
  const document = {
    getElementById,
    querySelector: () => main,
    addEventListener: (name, cb) => {
      if (name === 'visibilitychange') visibility = cb;
    },
  };
  vm.runInNewContext(fs.readFileSync('media/launcher.js', 'utf8'), {
    document,
    window: {
      appiumInspectorBridgeProtocol: ['pollDevices'],
      addEventListener(_, callback) {
        receive = callback;
      },
    },
    acquireVsCodeApi: () => ({
      getState: () => undefined,
      postMessage: (m) => messages.push(m),
    }),
    setInterval(cb, ms) {
      assert.equal(ms, 5000);
      tick = cb;
      return 1;
    },
    clearInterval() {
      tick = undefined;
    },
  });
  const tools = getElementById('device-tools'),
    auto = getElementById('auto-devices');
  assert.equal(messages.length, 0);
  tools.open = true;
  tools.ontoggle();
  assert.equal(messages.length, 1);
  main.inert = true;
  tick();
  assert.equal(messages.length, 1);
  main.inert = false;
  tick();
  assert.equal(messages.length, 2);
  document.hidden = true;
  visibility();
  assert.equal(tick, undefined);
  document.hidden = false;
  visibility();
  assert.equal(messages.length, 3);
  receive({ data: { type: 'windowFocus', focused: false } });
  assert.equal(tick, undefined);
  receive({ data: { type: 'windowFocus', focused: true } });
  assert.equal(messages.length, 4);
  auto.checked = false;
  auto.onchange();
  assert.equal(tick, undefined);
  auto.checked = true;
  auto.onchange();
  tools.open = false;
  tools.ontoggle();
  assert.equal(tick, undefined);
});

test('port selection validates input and preserves localhost, IPv6 and explicit port 80', async () => {
  const { choosePort } = require('../out/recovery');
  for (const host of ['localhost', '[::1]']) {
    const window = {
      showInputBox: async ({ validateInput }) => {
        for (const bad of ['0', '4723', '65536', '1e3', '-1', '80/path'])
          assert.ok(validateInput(bad));
        return '80';
      },
    };
    assert.equal(
      await choosePort(window, `http://${host}:4723/wd/hub/`),
      `http://${host}:80/wd/hub`,
    );
  }
});

test('Android dialogs show relevant guidance and refresh only on confirmation', async () => {
  const { androidHelp } = require('../out/recovery');
  for (const [issue, pattern] of [
    ['checkSdk', /platform-tools/],
    ['authorizeDevice', /USB/],
  ]) {
    let approve = false;
    const window = {
      showInformationMessage: async (_, options, button) => {
        assert.ok(options.modal);
        assert.match(options.detail, pattern);
        return approve ? button : undefined;
      },
    };
    assert.equal(await androidHelp(window, issue), false);
    approve = true;
    assert.equal(await androidHelp(window, issue), true);
  }
});

test('log compaction preserves the newest 5000 entries in order', async () => {
  const history = new LogHistory();
  for (let i = 0; i < 6500; i++) history.record(`line-${i}`);
  let content;
  await history.export({
    window: { showSaveDialog: async () => ({}), showInformationMessage() {} },
    workspace: {
      fs: {
        writeFile: async (_, bytes) => {
          content = bytes.toString();
        },
      },
    },
  });
  const lines = content.trim().split('\n');
  assert.equal(lines.length, 5000);
  assert.equal(lines[0], 'line-1500');
  assert.equal(lines.at(-1), 'line-6499');
});
