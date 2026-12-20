const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: tick } = require('node:timers/promises');
const { createTabSerializer } = require('../out/tab-restoration');
const { InspectorSettingsStore } = require('../out/settings');
const { InspectorPanelManager } = require('../out/inspector-panel-manager');
const { createInspectorLauncher } = require('../out/inspector-launcher');
const { officialHtml } = require('../out/official');
const url = 'http://127.0.0.1:4723/wd/hub';
const policy = { temporary: false, capabilities: true };
function panel() {
  const listeners = new Set();
  const messages = new Set();
  return {
    active: true,
    webview: {
      onDidReceiveMessage(callback) {
        messages.add(callback);
        return { dispose: () => messages.delete(callback) };
      },
    },
    send(message) {
      for (const fn of messages) fn(message);
    },
    onDidDispose(callback) {
      listeners.add(callback);
      return { dispose: () => listeners.delete(callback) };
    },
    dispose() {
      this.closed = true;
      for (const fn of listeners) fn();
    },
  };
}
async function fixture() {
  const data = new Map();
  const secrets = {
    store: async (k, v) => data.set(k, v),
    get: async (k) => data.get(k),
    keys: async () => [...data.keys()],
    delete: async (k) => data.delete(k),
  };
  const first = new InspectorSettingsStore(secrets);
  const restoreId = await (await first.open(url, policy)).rememberTab();
  const settings = new InspectorSettingsStore(secrets);
  const h = {
    settings,
    first,
    restoreId,
    requests: [],
    closed: 0,
    enabled: true,
    online: true,
  };
  h.panels = new InspectorPanelManager(
    {
      vscode: {
        Uri: { joinPath: () => ({ fsPath: 'fake' }) },
        window: { createWebviewPanel: assert.fail },
      },
      language: 'en',
      readFile: async () => '',
      storagePolicy: () => policy,
      restoreEnabled: () => h.enabled,
      startProxy: async () => {
        await h.wait;
        return {
          url: new URL('http://localhost:51000/inspector'),
          token: 'relay-token',
          close: () => h.closed++,
        };
      },
      createHtml: officialHtml,
    },
    settings,
  );
  const launcher = createInspectorLauncher({
    inspectorPanels: h.panels,
    fetch: async (target) => {
      h.requests.push(String(target));
      return {
        ok: h.online,
        json: async () => ({ value: { ready: true } }),
        text: async () => 'Appium Inspector',
      };
    },
  });
  const serializer = createTabSerializer(
    settings,
    () => h.enabled,
    launcher.restoreTab,
  );
  h.restore = (p, state = { restoreId }) =>
    serializer.deserializeWebviewPanel(p, state);
  return h;
}
test('only the endpoint reference enters webview state, including Attach tabs', async () => {
  const h = await fixture();
  const html = officialHtml(
    new URL('http://localhost:51000/inspector'),
    'relay-token',
    'en',
    'session-id',
    h.restoreId,
  );
  const state = JSON.parse(/vscode.setState\((.+)\);/.exec(html)[1]);
  assert.deepEqual(state, { restoreId: h.restoreId });
  assert.match(state.restoreId, /^[a-f0-9]{64}$/);
  assert.equal(await h.settings.tabEndpoint(state.restoreId), url);
  const temp = await h.first.open(url, { temporary: true, capabilities: true });
  assert.equal(await temp.rememberTab(), undefined);
});
test('same endpoint restores independent existing panels without starting a session', async () => {
  const h = await fixture();
  const a = panel(),
    b = panel();
  await Promise.all([
    h.restore(a, { restoreId: h.restoreId, attachSessionId: 'do-not-attach' }),
    h.restore(b),
  ]);
  for (const p of [a, b]) {
    assert.match(p.webview.html, /attachSessionId = ""/);
    assert.doesNotMatch(p.webview.html, /do-not-attach/);
    assert.deepEqual(p.webview.options.localResourceRoots, []);
  }
  assert.deepEqual(
    h.requests.sort(),
    [
      `${url}/status`,
      `${url}/status`,
      'http://127.0.0.1:4723/inspector',
      'http://127.0.0.1:4723/inspector',
    ].sort(),
  );
  a.dispose();
  assert.equal(h.closed, 1);
  assert.ok(h.panels.hasPanels);
  b.dispose();
  assert.equal(h.closed, 2);
  assert.ok(!h.panels.hasPanels);
});
test('offline tab offers retry, suppresses duplicate requests and replaces retry handler', async () => {
  const h = await fixture();
  h.online = false;
  const p = panel();
  await h.restore(p);
  assert.match(p.webview.html, /retryRestore/);
  assert.doesNotMatch(p.webview.html, /iframe/);
  h.online = true;
  const retry = { type: 'retryRestore' };
  p.send(retry);
  p.send(retry);
  await tick();
  assert.match(p.webview.html, /iframe/);
  p.send(retry);
  await tick();
  assert.equal(h.requests.length, 3);
});
test('disabled, malformed, deleted or unknown references do not initiate requests', async () => {
  const h = await fixture();
  for (const state of [
    null,
    { serverUrl: url },
    { restoreId: 'a'.repeat(64) },
    { restoreId: '<script>' },
  ]) {
    const p = panel();
    await h.restore(p, state);
    assert.ok(p.closed);
  }
  h.enabled = false;
  await h.restore(panel());
  h.enabled = true;
  await h.first.clear(url);
  await h.restore(panel());
  const restoreId = await (await h.first.open(url, policy)).rememberTab();
  await h.first.clear();
  await h.restore(panel(), { restoreId });
  assert.deepEqual(h.requests, []);
});
test('closing a panel during proxy creation releases the pending relay', async () => {
  const h = await fixture();
  const p = panel();
  let release;
  h.wait = new Promise((resolve) => {
    release = resolve;
  });
  const pending = h.restore(p);
  await tick();
  p.dispose();
  release();
  await pending;
  assert.equal(h.closed, 1);
  assert.ok(!h.panels.hasPanels);
});
