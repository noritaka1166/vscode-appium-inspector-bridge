const { test } = require('node:test');
const assert = require('node:assert/strict');
const { InspectorSettingsStore } = require('../out/settings');
const { managePresets } = require('../out/presets');
const { parseLauncherMessage } = require('../out/webview-protocol');
const url = 'http://127.0.0.1:4723';
const other = 'http://127.0.0.1:4725';
const caps = JSON.stringify({
  platformName: 'Android',
  'appium:automationName': 'UiAutomator2',
  'appium:udid': 'secret',
});
function host() {
  const data = new Map();
  const secrets = {
    keys: async () => [...data.keys()],
    get: async (key) => data.get(key),
    store: async (key, value) => data.set(key, value),
    delete: async (key) => data.delete(key),
  };
  const settings = new InspectorSettingsStore(secrets);
  const h = {
    action: 'load',
    name: 'phone',
    confirm: true,
    policy: { temporary: false, capabilities: true },
    clipboard: true,
    events: [],
    secrets,
    settings,
  };
  h.window = {
    showInputBox: async () => h.name,
    showQuickPick: async (choices) =>
      typeof choices[0] === 'string'
        ? choices[0]
        : choices.find((item) => item.id === h.action),
    showWarningMessage: async (_, _options, confirm) =>
      h.confirm ? confirm : undefined,
    showInformationMessage: async () => {},
  };
  h.workspace = { isTrusted: true };
  h.run = (text, endpoint = url) =>
    managePresets(
      {
        vscode: {
          window: h.window,
          workspace: h.workspace,
          env: {
            clipboard: {
              writeText: async (value) => {
                h.copied = value;
              },
            },
          },
        },
        settings,
        configuration: {
          storagePolicy: () => h.policy,
          clipboardEnabled: () => h.clipboard,
        },
        post: (event) => h.events.push(event),
      },
      endpoint,
      text,
    );
  h.read = async (endpoint = url) =>
    JSON.parse((await settings.presetSnapshot(endpoint)).raw ?? '[]');
  return h;
}
test('explicit save, load, rename and confirmed delete remain scoped to a server', async () => {
  const h = host();
  await h.run(caps, `${url}/`);
  assert.doesNotMatch(JSON.stringify(h.events), /secret/);
  assert.deepEqual(await h.read(other), []);
  assert.deepEqual((await h.settings.open(url, h.policy)).values, {});
  await h.run();
  assert.deepEqual(h.events.at(-1), {
    type: 'presetLoaded',
    serverUrl: url,
    text: caps,
  });
  h.action = 'rename';
  h.name = 'Pixel';
  await h.run();
  assert.deepEqual(await h.read(), [['Pixel', caps]]);
  h.action = 'delete';
  h.confirm = false;
  await h.run();
  assert.equal((await h.read()).length, 1);
  h.confirm = true;
  await h.run();
  assert.deepEqual(await h.read(), []);
});
test('validation, overwrite confirmation and clipboard policy', async () => {
  const h = host();
  await h.run('{}');
  assert.deepEqual(await h.read(), []);
  await h.run(caps);
  h.confirm = false;
  await h.run(`${caps} `);
  assert.equal((await h.read())[0][1], caps);
  h.confirm = true;
  await h.run(`${caps} `);
  assert.equal((await h.read())[0][1], `${caps} `);
  h.action = 'copy';
  h.clipboard = false;
  await h.run();
  assert.equal(h.copied, undefined);
  h.clipboard = true;
  await h.run();
  assert.equal(h.copied, `${caps} `);
});
test('trust, temporary mode and persistence block access including mid-prompt changes', async () => {
  const h = host();
  h.workspace.isTrusted = false;
  await assert.rejects(h.run(caps));
  h.workspace.isTrusted = true;
  h.policy.temporary = true;
  await assert.rejects(h.run());
  h.policy.temporary = false;
  h.policy.capabilities = false;
  await assert.rejects(h.run(caps));
  h.policy.capabilities = true;
  h.window.showInputBox = async () => {
    h.policy.temporary = true;
    return 'old';
  };
  await assert.rejects(h.run(caps));
  assert.deepEqual(await h.read(), []);
});
test('endpoint and global clear invalidate pending writes from another window', async () => {
  const h = host();
  await h.run(caps);
  await h.run(caps, other);
  const peer = new InspectorSettingsStore(h.secrets);
  const old = await peer.presetSnapshot(url);
  await h.settings.clear(url);
  assert.equal(await old.commit(old.raw, () => true), false);
  assert.deepEqual(await h.read(), []);
  assert.equal((await h.read(other)).length, 1);
  await h.settings.clear();
  assert.deepEqual(await h.read(other), []);
});
test('preset messages do not authorize actions or bypass the host picker', () => {
  assert.equal(
    parseLauncherMessage({ type: 'savePreset', serverUrl: url, text: 1 }),
    undefined,
  );
  assert.deepEqual(
    parseLauncherMessage({
      type: 'managePresets',
      serverUrl: url,
      action: 'delete',
    }),
    { type: 'managePresets', serverUrl: url },
  );
});
