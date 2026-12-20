const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  validateCapabilities: validate,
} = require('../out/capability-validation');
const { capabilitiesFor } = require('../out/devices');
const { registerCommands } = require('../out/command-registration');
const { setLanguage } = require('../out/i18n');
const { parseLauncherMessage } = require('../out/webview-protocol');
const base = {
  platformName: 'Android',
  'appium:automationName': 'UiAutomator2',
};
const check = (extra) => validate(JSON.stringify({ ...base, ...extra }));
test('generated templates and vendor options pass', () => {
  for (const platform of ['Android', 'iOS'])
    assert.ok(
      validate(capabilitiesFor({ platform, name: 'Phone', udid: '123' })).valid,
    );
  assert.ok(
    check({
      browserName: 'Chrome',
      'vendor:options': {},
      'appium:noReset': 'bad',
      'appium:options': { noReset: false },
    }).valid,
  );
  assert.ok(
    check({
      'appium:automationName': undefined,
      'appium:options': { automationName: 'Espresso' },
    }).valid,
  );
});
test('malformed input and request wrappers are rejected without values', () => {
  for (const raw of [
    'null',
    '[]',
    '{"secret":"private",}',
    ' '.repeat(262145),
    '{"capabilities":{}}',
    '{"alwaysMatch":{}}',
    JSON.stringify({ ...base, 'appium:noReset': 'private' }),
  ]) {
    const result = validate(raw);
    assert.equal(result.valid, false);
    assert.doesNotMatch(result.message, /private/);
  }
});
test('mandatory names, prefixes and known types are checked', () => {
  for (const [key, value] of Object.entries({
    platformName: '  ',
    'appium:automationName': undefined,
    'appium:platformName': 'Android',
    udid: 'x',
    'appium:udid': 12,
    'appium:options': [],
    'appium:noReset': 'true',
    'appium:newCommandTimeout': -1,
    'appium:systemPort': 65536,
    proxy: 1,
  })) {
    const result = check({ [key]: value });
    assert.equal(result.valid, false, key);
    assert.ok(result.message.includes(key), key);
  }
  assert.equal(
    check({ 'appium:options': { 'appium:udid': 'x' } }).valid,
    false,
  );
});
test('incompatible resets and drivers are rejected', () => {
  assert.equal(
    check({ 'appium:noReset': true, 'appium:options': { fullReset: true } })
      .valid,
    false,
  );
  assert.equal(check({ platformName: 'iOS' }).valid, false);
  assert.equal(check({ 'appium:automationName': 'XCUITest' }).valid, false);
});
test('validation protocol requires text and a revision', () => {
  const request = { type: 'validateCapabilities', revision: 1, text: '{}' };
  assert.deepEqual(
    parseLauncherMessage({ ...request, serverUrl: 'ignored' }),
    request,
  );
  assert.equal(parseLauncherMessage({ ...request, text: {} }), undefined);
  assert.equal(parseLauncherMessage({ ...request, revision: 1.5 }), undefined);
});
test('editor command validates selection or document with localized feedback', async () => {
  const commands = new Map();
  const selection = { isEmpty: false };
  const notices = [];
  const window = {
    activeTextEditor: {
      selection,
      document: {
        getText: (range) => (range === selection ? JSON.stringify(base) : '{}'),
      },
    },
    showInformationMessage: (message) => notices.push(message),
    showWarningMessage: (_, options) => notices.push(options.detail),
  };
  registerCommands(
    { commands: { registerCommand: (id, fn) => commands.set(id, fn) }, window },
    { subscriptions: [] },
  );
  const run = commands.get('appiumInspectorBridge.validateCapabilities');
  setLanguage('en');
  await run();
  assert.match(notices.pop(), /passed/);
  selection.isEmpty = true;
  setLanguage('ja');
  await run();
  assert.match(notices.pop(), /必須項目/);
});
