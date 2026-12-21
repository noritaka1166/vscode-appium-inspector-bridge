const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createSidebar } = require('../out/sidebar');
const { launcherMessageTypes } = require('../out/webview-protocol');

const source = fs.readFileSync('media/launcher.js', 'utf8');
function sidebar(state) {
  const writes = [],
    requests = [],
    responses = [];
  let receive, provider, host;
  const vscode = {
    window: {
      registerWebviewViewProvider: (_, p) => {
        provider = p;
      },
    },
    Uri: { joinPath: (_, dir, file) => `${dir}/${file}` },
  };
  const webview = {
    asWebviewUri: (value) => value,
    cspSource: 'test:',
    postMessage: (message) => responses.push(message),
    onDidReceiveMessage: (listener) => {
      host = listener;
    },
  };
  createSidebar(vscode, '', 'en').register(
    async (message) => {
      requests.push(message);
    },
    () => {},
  );
  provider.resolveWebviewView({ webview, onDidDispose() {} }, { state });
  const createElement = () => ({
    value: '',
    dataset: {},
    children: [],
    replaceChildren() {
      this.children = [];
      this.value = '';
    },
    append(child) {
      this.children.push(child);
    },
    get selectedOptions() {
      return this.children
        .flatMap((node) => node.children)
        .filter((node) => node.value === this.value);
    },
  });
  const elements = new Map();
  const getElementById = (id) => {
    if (!elements.has(id)) elements.set(id, createElement());
    return elements.get(id);
  };
  const input = getElementById('server-url');
  input.value = /id="server-url" value="([^"]*)"/.exec(webview.html)[1];
  vm.runInNewContext(source, {
    document: { createElement, getElementById, addEventListener() {} },
    window: {
      appiumInspectorBridgeProtocol: launcherMessageTypes,
      addEventListener: (type, listener) => {
        if (type === 'message') receive = (data) => listener({ data });
      },
    },
    acquireVsCodeApi: () => ({
      getState: () => state,
      setState: (next) => writes.push(structuredClone(next)),
      postMessage: host,
    }),
    clearTimeout,
    clearInterval,
  });
  return {
    element: getElementById,
    writes,
    requests,
    responses,
    input,
    html: webview.html,
    receive,
    change(value) {
      input.value = value;
      input.oninput();
      input.onchange();
    },
  };
}

test('sidebar rejects credentials, query strings, fragments and remote URLs before saving or echoing them', () => {
  const h = sidebar();
  for (const raw of [
    'http://user:private@localhost:4723',
    'http://localhost/?token=private',
    'http://localhost/#private',
    'https://localhost',
    'http://example.invalid',
    '',
  ]) {
    h.change(raw);
    assert.equal(h.requests.at(-1).serverUrl, '');
    assert.equal(h.responses.length, 0);
    assert.equal(h.writes.at(-1), null);
  }
  assert.ok(h.writes.every((value) => value === null));
});

test('only validated canonical URLs persist and a stale reply cannot overwrite newer input', () => {
  const h = sidebar();
  h.change('http://localhost/wd/hub/');
  assert.deepEqual(h.writes, [null]);
  const old = h.responses.pop();
  h.change('http://[::1]:80/');
  h.receive(h.responses.pop());
  h.receive(old);
  assert.deepEqual(h.writes, [null, null, { serverUrl: 'http://[::1]:80' }]);
  h.change('http://localhost/wd/hub/');
  h.receive(h.responses.pop());
  assert.deepEqual(h.writes.at(-1), {
    serverUrl: 'http://localhost:4723/wd/hub',
  });
  h.change('http://test:private@localhost');
  assert.equal(h.writes.at(-1), null);
});

test('previously persisted input is revalidated before rendering or watching it', () => {
  for (const [raw, expected] of [
    ['http://user:private@localhost', 'http://127.0.0.1:4723'],
    ['http://localhost:4724/wd/hub/', 'http://localhost:4724/wd/hub'],
  ]) {
    const h = sidebar({ serverUrl: raw });
    assert.doesNotMatch(h.html, /private/);
    assert.equal(h.input.value, expected);
    assert.deepEqual(h.writes, [null]);
    h.receive({ type: 'restoreServer' });
    assert.equal(h.requests.at(-1).serverUrl, expected);
    h.receive(h.responses.pop());
    assert.deepEqual(h.writes.at(-1), { serverUrl: expected });
  }
});

test('device choice survives a sidebar restart, serial changes and rejected server URLs', () => {
  const avd = {
    platform: 'Android',
    osVersion: '16',
    avd: 'Pixel',
    name: 'Pixel',
    id: 'AVD:Pixel',
    state: 'stopped',
    udid: '',
  };
  const active = {
    ...avd,
    avd: undefined,
    runningAvd: 'Pixel',
    udid: 'emulator-5556',
    id: 'Android:emulator-5556',
  };
  const list = (host, devices) =>
    host.receive({ type: 'devices', report: { devices, notes: [] } });
  const h = sidebar();
  list(h, [avd]);
  for (const [field, value] of [
    ['platform', 'Android'],
    ['version', 'Android 16'],
    ['select', avd.id],
  ]) {
    const input = h.element(`device-${field}`);
    input.value = value;
    input.onchange();
  }
  h.change('http://user:private@localhost');
  assert.deepEqual(h.writes.at(-1), {
    deviceChoice: {
      platform: 'Android',
      version: 'Android 16',
      key: 'AVD:Pixel',
    },
  });
  const next = sidebar(h.writes.at(-1));
  list(next, []);
  list(next, [active]);
  assert.equal(next.element('device-platform').value, 'Android');
  assert.equal(next.element('device-version').value, 'Android 16');
  assert.equal(next.element('device-select').value, active.id);
  assert.equal(next.requests.at(-1).type, 'deviceCapabilities');
  list(next, [{ ...active, runningAvd: 'Other' }]);
  assert.equal(next.element('device-select').value, '');
  assert.ok(!next.requests.some((m) => m.type === 'connectDevice'));
});

test('ready devices precede stopped devices across platform and version groups', () => {
  const h = sidebar();
  const devices = [
    {
      id: 'a',
      name: 'Android',
      platform: 'Android',
      avd: 'a',
      state: 'stopped',
    },
    {
      id: 'b',
      name: 'iPad',
      platform: 'iOS',
      osVersion: '26',
      state: 'Shutdown',
      booted: false,
    },
    {
      id: 'c',
      name: 'iPhone',
      platform: 'iOS',
      osVersion: '18',
      state: 'Booted',
      booted: true,
    },
    { id: 'd', name: 'Pixel', platform: 'Android', state: 'connected' },
  ];
  h.receive({ type: 'devices', report: { devices, notes: [] } });
  assert.deepEqual(
    h
      .element('device-select')
      .children.flatMap((g) => g.children.map((o) => o.value)),
    ['d', 'c', 'a', 'b'],
  );
});
