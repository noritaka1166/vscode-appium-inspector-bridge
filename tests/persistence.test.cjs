const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

test('extension persists hidden-panel settings in secrets and reloads after activation', async () => {
  const data = new Map();
  const savedCount = () =>
    [...data.keys()].filter((key) =>
      key.startsWith(require('../out/settings').settingsPrefix),
    ).length;
  let writeCount = 0;
  function host(approve = false) {
    let provider, panel, bootstrap;
    const messages = [];
    const webview = () => ({
      asWebviewUri: (x) => x,
      cspSource: 'test:',
      postMessage() {},
      onDidReceiveMessage(cb) {
        this.receive = cb;
      },
    });
    const vscode = {
      workspace: {
        getConfiguration: () => ({ get: (_, fallback) => fallback }),
        onDidChangeConfiguration() {},
      },
      window: {
        createOutputChannel: () => ({ appendLine() {} }),
        registerWebviewViewProvider: (_, p) => {
          provider = p;
        },
        createWebviewPanel: (_, title) =>
          (panel = {
            title,
            active: false,
            webview: webview(),
            onDidDispose() {},
          }),
        showWarningMessage: async (title, options, action) => {
          assert.equal(options.modal, true);
          messages.push(title);
          return approve ? action : undefined;
        },
        showErrorMessage: (m) => messages.push(m),
      },
      commands: { registerCommand() {} },
      ViewColumn: { One: 1 },
      Uri: {
        joinPath: (...parts) => ({
          fsPath: parts.join('/'),
          toString: () => parts.join('/'),
        }),
      },
    };
    const exports = {};
    const localGet = async () => ({
      ok: true,
      text: async () => 'Appium Inspector',
    });
    vm.runInNewContext(fs.readFileSync('out/extension.js', 'utf8'), {
      exports,
      URL,
      AbortSignal,
      require: (name) => {
        if (name === './local-http') return { localGet };
        if (name === 'vscode') return vscode;
        if (name === 'node:fs/promises')
          return {
            readFile: async (path) =>
              path.includes('storage-frame') ? '__INSPECTOR_STORAGE__' : '',
          };
        if (name === './inspector-proxy')
          return {
            startInspectorProxy: async (_, _adapter, callback) => {
              bootstrap = callback;
              return {
                url: new URL('http://127.0.0.1:51000/inspector'),
                token: 'secret-token',
                close() {},
              };
            },
          };
        return name.startsWith('./')
          ? require(`../out/${name.slice(2)}`)
          : require(name);
      },
    });
    exports.activate({
      extensionUri: 'extension',
      subscriptions: [],
      secrets: {
        get: async (key) => data.get(key),
        keys: async () => [...data.keys()],
        delete: async (key) => data.delete(key),
        store: async (key, value) => {
          writeCount++;
          await Promise.resolve();
          data.set(key, value);
        },
      },
    });
    const view = webview();
    provider.resolveWebviewView({ webview: view, onDidDispose() {} });
    return {
      send: (message) => view.receive(message),
      open: (url) => view.receive({ type: 'openOfficial', serverUrl: url }),
      receive: (m) => panel.webview.receive(m),
      config: () => JSON.parse(bootstrap('secret-token')),
      stop: exports.deactivate,
      messages,
    };
  }
  const first = host();
  await first.open('http://127.0.0.1:4723');
  const payload = {
    type: 'saveSettings',
    bridge: 'secret-token',
    values: {
      PREFERRED_THEME: '"dark"',
      SAVED_SESSIONS: '[{"name":"</script>"}]',
    },
  };
  await first.receive({ ...payload, bridge: 'wrong' });
  assert.equal(writeCount, 0);
  await first.receive(payload);
  assert.equal(writeCount, 1);
  assert.equal(first.config().values.PREFERRED_THEME, '"dark"');
  await first.stop();
  const restarted = host();
  await restarted.open('http://127.0.0.1:4723');
  assert.deepEqual(restarted.config().values, payload.values);
  await restarted.receive({ ...payload, values: { unexpected: '{}' } });
  assert.equal(writeCount, 1);
  assert.equal(restarted.messages.length, 1);
  await restarted.stop();
  const different = host();
  await different.open('http://127.0.0.1:4725');
  assert.deepEqual(different.config().values, {});
  await different.send({ type: 'clearAllSettings' });
  assert.equal(savedCount(), 1);
  await different.stop();
  const confirmed = host(true);
  await confirmed.open('http://127.0.0.1:4723');
  await confirmed.send({
    type: 'clearServerSettings',
    serverUrl: 'http://127.0.0.1:4723/',
  });
  assert.match(confirmed.messages[0], /127.0.0.1:4723/);
  await confirmed.receive(payload);
  assert.deepEqual(confirmed.config().values, {});
  assert.equal(savedCount(), 0);
  await confirmed.open('http://127.0.0.1:4725');
  await confirmed.receive(payload);
  assert.equal(savedCount(), 1);
  await confirmed.send({ type: 'clearAllSettings' });
  assert.equal(savedCount(), 0);
  await confirmed.stop();
});
