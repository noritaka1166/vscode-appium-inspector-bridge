const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {
  InspectorSettingsStore,
  settingKeys,
  validateSettings,
  withAttachServer,
} = require('../out/settings');

function frame(
  values,
  port,
  device,
  temporary = false,
  upstream = new URL('http://127.0.0.1:4723'),
) {
  let pageUrl = new URL(`http://127.0.0.1:${port}/inspector`);
  class Storage {
    constructor() {
      this.data = new Map();
    }
    setItem(k, v) {
      this.data.set(String(k), String(v));
    }
    getItem(k) {
      return this.data.get(k) ?? null;
    }
    removeItem(k) {
      this.data.delete(k);
    }
    clear() {
      this.data.clear();
    }
  }
  const localStorage = new Storage(),
    messages = [];
  vm.runInNewContext(
    fs
      .readFileSync('media/storage-frame.js', 'utf8')
      .replace(
        '__INSPECTOR_STORAGE__',
        JSON.stringify({
          values,
          temporary,
          device,
          keys: settingKeys,
          token: 'test',
          upstreamHostname: upstream.hostname,
          upstreamPort: upstream.port || '80',
        }),
      )
      .replace('__BRIDGE_LANGUAGE__', '"ja"'),
    {
      Storage,
      window: { sessionStorage: localStorage },
      URL,
      location: pageUrl,
      history: {
        replaceState: (_, __, url) => {
          pageUrl = url;
        },
      },
      parent: { postMessage: (m) => messages.push(m) },
    },
  );
  return { localStorage, messages, Storage, pageUrl };
}

test('settings restore before app startup across relay ports; saved capabilities untouched', () => {
  const first = frame({}, '50001');
  const caps = [{ name: 'appium:password', value: '</script>secret' }];
  first.localStorage.setItem(
    'SAVED_SESSIONS',
    JSON.stringify([
      {
        name: 'Android',
        caps,
        server: {
          remote: { hostname: '127.0.0.1', port: '50001' },
          cloud: { port: '50001' },
        },
      },
    ]),
  );
  first.localStorage.setItem('PREFERRED_THEME', '"dark"');
  const stored = Object.assign({}, ...first.messages.map((m) => m.values));
  assert.equal(JSON.parse(stored.SAVED_SESSIONS)[0].server.remote.port, '4723');
  const second = frame(stored, '50002');
  const restored = JSON.parse(second.localStorage.getItem('SAVED_SESSIONS'))[0];
  assert.equal(restored.server.remote.port, '50002');
  assert.equal(restored.server.cloud.port, '50001');
  assert.deepEqual(restored.caps, caps);
  assert.equal(second.localStorage.getItem('PREFERRED_THEME'), '"dark"');
  assert.equal(second.messages.length, 0);
  second.localStorage.removeItem('PREFERRED_THEME');
  assert.equal(second.messages.at(-1).values.PREFERRED_THEME, null);
  second.localStorage.clear();
  assert.equal(second.messages.at(-1).values.SAVED_SESSIONS, null);
});

test('only approved localStorage keys persist; unrelated storage is ignored', () => {
  const page = frame({}, '50001');
  page.localStorage.setItem('session-id', 'do not persist');
  new page.Storage().setItem('PREFERRED_THEME', '"dark"');
  assert.equal(page.messages.length, 0);
  assert.throws(() => validateSettings({ unknown: '"value"' }));
  assert.throws(() => validateSettings({ PREFERRED_THEME: 'bad json' }));
  assert.throws(() => validateSettings({ PREFERRED_THEME: 42 }));
  assert.deepEqual(validateSettings({ PREFERRED_THEME: '"dark"' }), {
    PREFERRED_THEME: '"dark"',
  });
});

test('saved settings recover from corrupt storage and serialize writes', async () => {
  const data = new Map([['broken', '{']]);
  const store = new InspectorSettingsStore({
    get: async (key) => data.get(key),
    store: async (key, value) => data.set(key, value),
  });
  assert.deepEqual(await store.load('broken'), { values: {}, recovered: true });
  await Promise.all([
    store.save('one', { PREFERRED_THEME: '"dark"' }),
    store.save('two', { PREFERRED_LANGUAGE: '"en"' }),
  ]);
  await store.flush();
  assert.deepEqual(JSON.parse(data.get('one')), { PREFERRED_THEME: '"dark"' });
  assert.deepEqual(JSON.parse(data.get('two')), { PREFERRED_LANGUAGE: '"en"' });
});

test('attach settings ignore a malformed prior server block', () => {
  const values = withAttachServer(
    { SESSION_SERVER_PARAMS: 'not-json' },
    'http://127.0.0.1:4723/wd/hub',
  );
  assert.deepEqual(JSON.parse(values.SESSION_SERVER_PARAMS), {
    remote: {
      hostname: '127.0.0.1',
      port: '4723',
      path: '/wd/hub',
      ssl: false,
    },
  });
  assert.equal(values.SESSION_SERVER_TYPE, '"remote"');
});

test('Attach clears stale SSL and maps loopback hosts to the relay and back', () => {
  for (const hostname of ['[::1]', 'localhost', '127.0.0.1']) {
    const upstream = new URL(`http://${hostname}:80/wd/hub`);
    const cloud = { hostname: 'grid.example', port: '80', ssl: true };
    const values = withAttachServer(
      {
        SESSION_SERVER_PARAMS: JSON.stringify({
          remote: {
            hostname: 'old.example',
            ssl: true,
            port: '443',
            path: '/old',
          },
          cloud,
        }),
      },
      upstream.href,
    );
    const page = frame(values, '50001', undefined, false, upstream);
    const params = JSON.parse(
      page.localStorage.getItem('SESSION_SERVER_PARAMS'),
    );
    assert.deepEqual(params.remote, {
      hostname: '127.0.0.1',
      port: '50001',
      ssl: false,
      path: '/wd/hub',
    });
    assert.deepEqual(params.cloud, cloud);
    params.remote.path = '/new';
    page.localStorage.setItem('SESSION_SERVER_PARAMS', JSON.stringify(params));
    const saved = JSON.parse(page.messages.at(-1).values.SESSION_SERVER_PARAMS);
    assert.deepEqual(saved.remote, {
      hostname,
      port: '80',
      ssl: false,
      path: '/new',
    });
    assert.deepEqual(saved.cloud, cloud);
  }
});

test('IPv6 Attach reaches the upstream through the IPv4 relay in temporary mode', async (t) => {
  const http = require('node:http');
  const { startInspectorProxy } = require('../out/inspector-proxy');
  let receivedPath;
  const server = http.createServer((request, response) => {
    receivedPath = request.url;
    response.writeHead(204).end();
  });
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '::1', resolve);
    });
  } catch (error) {
    if (['EADDRNOTAVAIL', 'EAFNOSUPPORT'].includes(error.code))
      return t.skip('IPv6 loopback unavailable');
    throw error;
  }
  t.after(() => server.close());
  const upstream = new URL(`http://[::1]:${server.address().port}/wd/hub`);
  const relay = await startInspectorProxy(new URL('/inspector', upstream), '');
  t.after(() => relay.close());
  const page = frame(
    withAttachServer({}, upstream.href),
    relay.url.port,
    undefined,
    true,
    upstream,
  );
  const { remote } = JSON.parse(
    page.localStorage.getItem('SESSION_SERVER_PARAMS'),
  );
  const endpoint = new URL(
    `${remote.ssl ? 'https' : 'http'}://${remote.hostname}:${remote.port}${remote.path}/status`,
  );
  assert.equal(endpoint.origin, relay.url.origin);
  const response = await fetch(endpoint, { signal: AbortSignal.timeout(3000) });
  assert.equal(response.status, 204);
  assert.equal(await response.text(), '');
  assert.equal(receivedPath, '/wd/hub/status');
  assert.deepEqual(page.messages, []);
});

test('independent tabs merge changes and clear only their own stored keys', async () => {
  let latest;
  const store = new InspectorSettingsStore({
    get: async () => latest,
    store: async (_, value) => {
      latest = value;
    },
  });
  const a = frame({}, '50001');
  const b = frame({}, '50002');
  a.localStorage.setItem('SAVED_SESSIONS', '[{"name":"phone"}]');
  b.localStorage.setItem('PREFERRED_THEME', '"dark"');
  await Promise.all(
    [a, b].map((tab) => store.save('server', tab.messages.at(-1).values)),
  );
  assert.deepEqual(JSON.parse(latest), {
    SAVED_SESSIONS: '[{"name":"phone"}]',
    PREFERRED_THEME: '"dark"',
  });
  b.localStorage.clear();
  await store.save('server', b.messages.at(-1).values);
  assert.deepEqual(JSON.parse(latest), {
    SAVED_SESSIONS: '[{"name":"phone"}]',
  });
  await assert.rejects(store.save('server', { unknown: null }));
});

test('device opens an editable local session builder without starting or saving', () => {
  const device = {
    path: '/wd/hub',
    caps: {
      platformName: 'iOS',
      'appium:deviceName': 'iPhone & <Test>',
      'appium:udid': 'abc',
    },
  };
  const { pageUrl, messages } = frame({}, '51234', device);
  const state = JSON.parse(pageUrl.searchParams.get('state'));
  assert.equal(pageUrl.searchParams.has('autoStart'), false);
  assert.deepEqual(state.server.remote, {
    hostname: '127.0.0.1',
    port: '51234',
    path: '/wd/hub',
    ssl: false,
  });
  assert.deepEqual(
    Object.fromEntries(state.caps.map((cap) => [cap.name, cap.value])),
    device.caps,
  );
  assert.equal(messages.length, 0);
});

const normal = { temporary: false, capabilities: true };
const { settingsPrefix } = require('../out/settings');
const firstUrl = 'http://localhost:4723';
const secondUrl = 'http://localhost:4725/wd/hub';

function memoryStore() {
  const data = new Map([['unrelated', 'keep']]);
  const secrets = {
    keys: async () => [...data.keys()],
    get: async (key) => data.get(key),
    store: async (key, value) => data.set(key, value),
    delete: async (key) => data.delete(key),
  };
  return { data, store: new InspectorSettingsStore(secrets), secrets };
}

test('deletion is ordered after pending writes and old tabs cannot resurrect settings', async () => {
  const { data, store } = memoryStore();
  const a = await store.open(firstUrl, normal);
  const b = await store.open(secondUrl, normal);
  const pending = a.save({ PREFERRED_THEME: '"dark"' });
  const deletion = store.clear(firstUrl);
  await Promise.all([
    pending,
    deletion,
    a.save({ PREFERRED_LANGUAGE: '"ja"' }),
  ]);
  assert.ok(!data.has(settingsPrefix + firstUrl));
  assert.deepEqual((await store.open(firstUrl, normal)).values, {});
  await a.save({ PREFERRED_LANGUAGE: '"ja"' });
  assert.ok(!data.has(settingsPrefix + firstUrl));
  await b.save({ PREFERRED_LANGUAGE: '"ja"' });
  assert.ok(data.has(settingsPrefix + secondUrl));
  data.set(`${settingsPrefix}legacy`, 'bad JSON');
  await store.clear();
  await b.save({ PREFERRED_LANGUAGE: '"en"' });
  assert.equal(data.get('unrelated'), 'keep');
  assert.equal(data.size, 2);
  assert.ok(data.has('appiumInspectorBridge.deletionRevision'));
});

test('disabling capabilities preserves stored sets and still saves other preferences', async () => {
  const { store } = memoryStore();
  const a = await store.open(firstUrl, normal);
  await a.save({ SAVED_SESSIONS: '[{"name":"phone"}]' });
  store.invalidate();
  await a.save({ SAVED_SESSIONS: null });
  const b = await store.open(firstUrl, { ...normal, capabilities: false });
  assert.deepEqual(b.values, {});
  assert.ok(!b.keys.includes('SAVED_SESSIONS'));
  assert.deepEqual(
    await b.save({ SAVED_SESSIONS: '[]', PREFERRED_THEME: '"dark"' }),
    { PREFERRED_THEME: '"dark"' },
  );
  assert.deepEqual((await store.open(firstUrl, normal)).values, {
    SAVED_SESSIONS: '[{"name":"phone"}]',
    PREFERRED_THEME: '"dark"',
  });
});

test('temporary tabs never read or write SecretStorage', async () => {
  const store = new InspectorSettingsStore({
    get: assert.fail,
    store: assert.fail,
  });
  const tab = await store.open(firstUrl, { ...normal, temporary: true });
  assert.deepEqual(tab.values, {});
  await tab.save({ SAVED_SESSIONS: '[]', PREFERRED_THEME: '"dark"' });
});

test('temporary frame keeps changes inside its own tab', () => {
  const tab = frame({}, '51111', undefined, true);
  tab.localStorage.setItem('PREFERRED_LANGUAGE', '"ja"');
  assert.equal(tab.localStorage.getItem('PREFERRED_LANGUAGE'), '"ja"');
  assert.equal(tab.messages.length, 0);
});

test('cross-window deletion isolates late writes from reopened tabs even without notifications', async () => {
  const { store, secrets, data } = memoryStore();
  const remote = new InspectorSettingsStore(secrets);
  const old = await remote.open(firstUrl, normal);
  const other = await remote.open(secondUrl, normal);
  const started = Promise.withResolvers(),
    resume = Promise.withResolvers();
  const write = secrets.store;
  secrets.store = async (key, value) => {
    if (key === settingsPrefix + firstUrl) {
      started.resolve();
      await resume.promise;
    }
    await write(key, value);
  };
  const late = old.save({ PREFERRED_THEME: '"old"' });
  await started.promise;
  await store.clear(firstUrl);
  const fresh = await store.open(firstUrl, normal);
  await fresh.save({ PREFERRED_THEME: '"new"' });
  resume.resolve();
  await late;
  assert.ok(!old.current());
  assert.ok(!data.has(settingsPrefix + firstUrl));
  assert.equal(
    (await store.open(firstUrl, normal)).values.PREFERRED_THEME,
    '"new"',
  );
  await other.save({ PREFERRED_LANGUAGE: '"en"' });
  assert.ok(data.has(settingsPrefix + secondUrl));
  await store.clear();
  await other.save({ PREFERRED_LANGUAGE: '"ja"' });
  assert.ok(!other.current());
  assert.deepEqual((await store.open(secondUrl, normal)).values, {});
});

test('shared storage notifications invalidate only affected editors before saving', async () => {
  const { store, secrets } = memoryStore();
  let listener;
  const remote = new InspectorSettingsStore({
    ...secrets,
    onDidChange(callback) {
      listener = callback;
      return {
        dispose() {
          listener = undefined;
        },
      };
    },
  });
  const write = secrets.store;
  secrets.store = async (key, value) => {
    await write(key, value);
    listener?.({ key });
  };
  const a = await remote.open(firstUrl, normal);
  const b = await remote.open(secondUrl, normal);
  await store.clear(firstUrl);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(a.current(), false);
  assert.equal(b.current(), true);
  const fresh = await remote.open(firstUrl, normal);
  await store.clear();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fresh.current(), false);
  assert.equal(b.current(), false);
  remote.dispose();
  assert.equal(listener, undefined);
});

test('explicit device connection enables official Inspector autoStart', () => {
  const { pageUrl } = frame({}, '51234', {
    path: '/',
    autoStart: true,
    caps: { 'appium:udid': 'emulator-5556' },
  });
  assert.equal(pageUrl.searchParams.get('autoStart'), '1');
  assert.equal(
    JSON.parse(pageUrl.searchParams.get('state')).caps[0].value,
    'emulator-5556',
  );
});
