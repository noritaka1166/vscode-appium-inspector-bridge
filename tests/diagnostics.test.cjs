const { test } = require('node:test');
const assert = require('node:assert/strict');
const { diagnosticMarkdown, exportDiagnostics } = require('../out/diagnostics');
const { checkEnvironment } = require('../out/environment');
const devices = require('../out/devices');
const { LogHistory } = require('../out/experience');
const { parseLauncherMessage } = require('../out/webview-protocol');

const installed = { version: '2.1.0-private', installed: true };
const inspect = () =>
  checkEnvironment(async ([command]) => {
    if (command === '--version') return '3.0.0-private';
    return JSON.stringify(
      command === 'plugin'
        ? { inspector: installed }
        : { uiautomator2: installed, 'private driver': installed },
    );
  });
const phones = () =>
  devices.parseAndroid(
    'List of devices attached\nprivate device model:private\nemulator-1234 device model:private\nprivate2 offline\nprivate3 unauthorized\n',
  );
test('report contains only public versions, device counts and bounded error categories', async () => {
  const report = diagnosticMarkdown({
    extension: '1.0.0',
    vscode: '1.99.0',
    environment: await inspect(),
    devices: phones(),
    managed: true,
    connected: true,
    log: `${'Error: /Users/private\n'.repeat(23)}EADDRINUSE Authorization: Bearer private /session/private\n`,
  });
  for (const text of [
    'Appium CLI: 3.0.0',
    'installed 2.1.0',
    'uiautomator2 2.1.0',
    'other 2.1.0',
    'connected: 2 (emulators: 1)',
    'offline: 1',
    'unauthorized: yes',
    'EADDRINUSE',
    'Selected server: reachable',
  ])
    assert.ok(report.includes(text), text);
  assert.equal(report.match(/^- Error$/gm).length, 19);
  assert.doesNotMatch(report, /private|1234|Bearer|Users/);
});
test('unavailable tools produce a partial report without raw exceptions', async () => {
  const fail = async () => {
    throw Object.assign(Error('private'), { code: 'ENOENT' });
  };
  const report = diagnosticMarkdown({
    environment: await checkEnvironment(fail),
    devices: await devices.listDevices(fail, 'darwin'),
    log: 'private',
    managed: false,
    connected: false,
  });
  assert.match(report, /adb unavailable/);
  assert.match(report, /Inspector plugin: unknown/);
  assert.doesNotMatch(report, /private/);
});
test('trust and save cancellation precede diagnostic collection', async () => {
  const api = {
    workspace: { isTrusted: false },
    window: { showSaveDialog: () => undefined },
  };
  await assert.rejects(exportDiagnostics(api), /信頼|Trust/);
  api.workspace.isTrusted = true;
  await exportDiagnostics(api);
});
test('save uses a host-selected file and strips webview parameters', async (t) => {
  const message = { type: 'exportDiagnostics' };
  assert.deepEqual(
    parseLauncherMessage({ ...message, path: 'private', serverUrl: 'private' }),
    message,
  );
  t.mock.method(devices, 'listDevices', async () => phones());
  const history = new LogHistory();
  history.record('Error: /Users/private');
  const file = { path: 'test.md' };
  let written;
  const api = {
    version: '1.99.0',
    workspace: {
      isTrusted: true,
      fs: {
        writeFile: (uri, content) => {
          assert.equal(uri, file);
          written = content.toString();
        },
      },
    },
    window: { showSaveDialog: () => file, showInformationMessage: () => {} },
  };
  await exportDiagnostics(api, '0.2.0', inspect, 'invalid', history, false);
  assert.match(written, /^## Appium Inspector Bridge diagnostics/);
  assert.match(written, /Selected server: invalid URL/);
  assert.doesNotMatch(written, /private/);
});
