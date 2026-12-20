const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startInspectorProxy } = require('../out/inspector-proxy');

test('relay injects only Inspector HTML, forwards session bodies, rejects other origins', async () => {
  const seen = [];
  const upstream = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    seen.push({ path: req.url, body, referrer: req.headers.referer });
    res.setHeader(
      'Content-Type',
      req.url === '/inspector' ? 'text/html' : 'application/json',
    );
    res.end(
      req.url === '/inspector'
        ? '<html><head><script src="app.js"></script></head><body>Appium Inspector</body></html>'
        : JSON.stringify({ value: 'ok' }),
    );
  });
  await new Promise((resolve, reject) => {
    upstream.once('error', reject);
    upstream.listen(0, '127.0.0.1', resolve);
  });
  let relay;
  try {
    let theme = 'dark';
    relay = await startInspectorProxy(
      new URL(`http://127.0.0.1:${upstream.address().port}/inspector`),
      'const token = __BRIDGE_TOKEN__;',
      () => `const theme = '${theme}';`,
    );
    const reload = new URL(relay.url);
    reload.searchParams.set('state', 'device-info');
    const html = await (
      await fetch(reload, { headers: { referer: reload.href } })
    ).text();
    assert.equal(seen[0].path, '/inspector');
    assert.equal(seen[0].referrer, undefined);
    assert.ok(html.includes(relay.token));
    assert.ok(
      html.indexOf("const theme = 'dark'") < html.indexOf('src="app.js"'),
    );
    theme = 'light';
    assert.match(
      await (await fetch(relay.url)).text(),
      /const theme = 'light'/,
    );
    const body = '{"capabilities":{}}';
    const response = await fetch(new URL('/session', relay.url), {
      method: 'POST',
      headers: { origin: relay.url.origin },
      body,
    });
    assert.equal(response.status, 200);
    assert.equal(seen.at(-1).body, body);
    assert.equal(seen.at(-1).path, '/session');
    const blocked = await fetch(relay.url, {
      headers: { origin: 'http://example.org' },
    });
    assert.equal(blocked.status, 403);
  } finally {
    relay?.close();
    upstream.closeAllConnections();
    await new Promise((resolve) => upstream.close(resolve));
  }
});

test('relay validates its upstream before listening', async () => {
  for (const url of [
    'https://localhost:4723/inspector',
    'http://example.invalid/inspector',
    'http://user:pass@localhost:4723/inspector',
  ]) {
    await assert.rejects(startInspectorProxy(new URL(url), ''));
  }
});

test('relay pins the selected server and forwards only a local path and query', async (t) => {
  const seen = [];
  const upstream = http.createServer((req, res) => {
    seen.push([req.headers.host, req.url]);
    res.end('ok');
  });
  await new Promise((resolve, reject) => {
    upstream.once('error', reject);
    upstream.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => upstream.close());
  const address = `localhost:${upstream.address().port}`;
  const endpoint = new URL(`http://${address}/inspector`);
  const relay = await startInspectorProxy(endpoint, '');
  t.after(() => relay.close());
  endpoint.port = '1';
  const path = '/wd/hub/status?detail=one%20two&lang=ja';
  const response = await fetch(new URL(path, relay.url));
  assert.equal(await response.text(), 'ok');
  for (const invalid of ['//invalid-path', '/bad\\path']) {
    const status = await new Promise((resolve, reject) => {
      http
        .get(relay.url, { path: invalid }, (res) => {
          res.resume();
          resolve(res.statusCode);
        })
        .on('error', reject);
    });
    assert.equal(status, 400);
  }
  assert.deepEqual(seen, [[address, path]]);
});

test('closing the relay interrupts an upstream response even after the request body finished', {
  timeout: 5000,
}, async (t) => {
  const received = Promise.withResolvers(),
    closed = Promise.withResolvers();
  const upstream = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.once('close', () => closed.resolve());
      res.write('partial');
      received.resolve();
    });
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    upstream.close();
    upstream.closeAllConnections();
  });
  const relay = await startInspectorProxy(
    new URL(`http://127.0.0.1:${upstream.address().port}/inspector`),
    '',
  );
  const client = assert.rejects(
    fetch(relay.url).then((response) => response.text()),
  );
  await received.promise;
  relay.close();
  await Promise.all([client, closed.promise]);
});
