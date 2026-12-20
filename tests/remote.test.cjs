const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { openRemoteInspector } = require('../out/remote-inspector');
const { sshArgs, connectTunnel } = require('../out/ssh-tunnel');
const { parseLauncherMessage } = require('../out/webview-protocol');
const { InspectorPanelManager } = require('../out/inspector-panel-manager');
const { InspectorSettingsStore } = require('../out/settings');
const { officialHtml } = require('../out/official');
const url = 'http://127.0.0.1:50112';
test('only VS Code prompts supply SSH arguments, forwarding stays on loopback', () => {
  assert.deepEqual(
    parseLauncherMessage({ type: 'openRemote', host: 'ignored', port: 80 }),
    { type: 'openRemote' },
  );
  const args = sshArgs('test@lab.example', '4723', 50112);
  assert.deepEqual(args.slice(-3), [
    '-L',
    '127.0.0.1:50112:127.0.0.1:4723',
    'test@lab.example',
  ]);
  for (const option of [
    'StrictHostKeyChecking=yes',
    'BatchMode=yes',
    'ExitOnForwardFailure=yes',
    '-N',
    '-a',
    '-F',
    'none',
  ])
    assert.ok(args.includes(option));
  for (const target of [
    '-V',
    'x@-bad',
    'app@host:22',
    'host bad',
    'user:pass@host',
    'a;b',
    'host\n',
    '@host',
    'a@b@c',
  ])
    assert.throws(() => sshArgs(target, '4723', 50112));
  for (const port of ['0', '-1', '65536', '22:23', '123x'])
    assert.throws(() => sshArgs('lab', port, 50112));
});
function fixture() {
  const lifetime = new AbortController(),
    closed = new AbortController();
  const h = {
    lifetime,
    closed,
    inputs: ['lab', '4723'],
    choice: 0,
    connections: 0,
  };
  h.tunnel = { url, signal: closed.signal, close: () => closed.abort() };
  h.api = {
    workspace: { isTrusted: true },
    window: {
      showInputBox: async () => h.inputs.shift(),
      showWarningMessage: async (_, options, ...actions) => {
        assert.ok(options.modal);
        return actions[h.choice];
      },
      showQuickPick: async (items) => items[1],
    },
  };
  h.open = async (target, options) => {
    h.opened = { target, options };
  };
  h.launch = () =>
    openRemoteInspector(
      h.api,
      lifetime.signal,
      h.open,
      async () => {
        h.connections++;
        return h.tunnel;
      },
      async (target) => {
        assert.equal(target, url);
        return { sessions: [{ id: 'first' }, { id: 'second' }] };
      },
    );
  return h;
}
test('trust and confirmation precede connecting', async () => {
  const h = fixture();
  h.api.workspace.isTrusted = false;
  await assert.rejects(h.launch());
  h.api.workspace.isTrusted = true;
  h.choice = -1;
  await h.launch();
  assert.equal(h.connections, 0);
});
test('Attach uses only the selected remote session, closing on cancellation or open failure', async () => {
  const h = fixture();
  h.choice = 1;
  await h.launch();
  assert.equal(h.opened.options.attachSessionId, 'second');
  const cancelled = fixture();
  cancelled.choice = 1;
  cancelled.api.window.showQuickPick = async () => undefined;
  await cancelled.launch();
  assert.ok(cancelled.closed.signal.aborted);
  const failed = fixture();
  failed.open = async () => {
    throw Error('offline');
  };
  await assert.rejects(failed.launch());
  assert.ok(failed.closed.signal.aborted);
});
test('tunnel probes Appium and terminates its own process on shutdown', async () => {
  const h = fixture(),
    child = new EventEmitter();
  child.exitCode = null;
  let kills = 0;
  child.kill = () => kills++;
  const tools = {
    resolve: async () => '/usr/bin/ssh',
    port: async () => 50112,
    spawn: (file, args, options) => {
      assert.deepEqual(args, sshArgs('lab', '4723', 50112));
      assert.equal(options.shell, false);
      assert.equal(file, '/usr/bin/ssh');
      return child;
    },
    probe: async (address) => address === url,
  };
  const tunnel = await connectTunnel('lab', '4723', h.lifetime.signal, tools);
  assert.equal(tunnel.url, url);
  h.lifetime.abort();
  tunnel.close();
  assert.equal(kills, 1);
  assert.ok(tunnel.signal.aborted);
});
test('remote tabs are temporary, isolated from SecretStorage and release both relay and tunnel', async () => {
  for (const disconnect of [true, false]) {
    const h = fixture();
    let closed = 0,
      disposed = 0,
      dispose,
      receive;
    const panel = {
      active: true,
      webview: {
        onDidReceiveMessage(fn) {
          receive = fn;
        },
      },
      onDidDispose(fn) {
        dispose = fn;
      },
      dispose() {
        disposed++;
        dispose();
      },
    };
    const manager = new InspectorPanelManager(
      {
        language: 'en',
        vscode: {
          Uri: { joinPath: () => ({ fsPath: '' }) },
          ViewColumn: { One: 1 },
          window: { createWebviewPanel: () => panel },
        },
        readFile: async () => '',
        storagePolicy: () => ({ temporary: false, capabilities: true }),
        restoreEnabled: () => true,
        onWebviewWarning: () => {},
        createHtml: officialHtml,
        startProxy: async () => ({
          url: new URL(url),
          token: 'token',
          close: () => closed++,
        }),
      },
      new InspectorSettingsStore({ get: assert.fail, store: assert.fail }),
    );
    await manager.open(new URL(url), url, { tunnel: h.tunnel });
    assert.match(panel.webview.html, /setState\(null\)/);
    await receive({ bridge: 'token', type: 'copyText', text: 'test' });
    if (disconnect) h.tunnel.close();
    else panel.dispose();
    assert.equal(disposed, 1);
    assert.equal(closed, 1);
    assert.ok(h.closed.signal.aborted);
    assert.ok(!manager.hasPanels);
  }
});
test('SSH relay isolates local cookies, authorization and remote response headers', async (t) => {
  const { createServer } = require('node:http');
  const { startInspectorProxy } = require('../out/inspector-proxy');
  let seen;
  const server = createServer((req, res) => {
    seen = req.headers;
    res
      .writeHead(200, {
        'set-cookie': 'x=1',
        location: 'https://example.invalid/',
      })
      .end('ok');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const upstream = new URL(
    `http://127.0.0.1:${server.address().port}/inspector`,
  );
  const relay = await startInspectorProxy(
    upstream,
    '',
    undefined,
    undefined,
    true,
  );
  t.after(() => relay.close());
  const res = await fetch(relay.url, {
    headers: { cookie: 'local=1', authorization: 'Bearer example' },
  });
  assert.equal(await res.text(), 'ok');
  assert.equal(seen.cookie, undefined);
  assert.equal(seen.authorization, undefined);
  assert.equal(res.headers.get('set-cookie'), null);
  assert.equal(res.headers.get('location'), null);
});
