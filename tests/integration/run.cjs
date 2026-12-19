const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { runTests } = require('@vscode/test-electron');
const { chromium } = require('playwright-core');

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return server.address().port;
}

async function verifySidebar(port, readyFile, serverUrl, signal) {
  const deadline = Date.now() + 60000;
  while (!fs.existsSync(readyFile)) {
    if (Date.now() > deadline)
      throw new Error('Timed out waiting for extension activation');
    await delay(100, undefined, { signal });
  }
  let browser;
  while (!browser && Date.now() < deadline) {
    signal.throwIfAborted();
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, {
        timeout: 2000,
      });
    } catch {
      await delay(200, undefined, { signal });
    }
  }
  if (!browser)
    throw new Error('Could not connect to VS Code browser debugging');
  try {
    let frame;
    while (!frame && Date.now() < deadline) {
      signal.throwIfAborted();
      for (const context of browser.contexts()) {
        for (const page of context.pages()) {
          for (const candidate of page.frames()) {
            if (
              await candidate
                .locator('#server-url')
                .count()
                .catch(() => 0)
            ) {
              frame = candidate;
              break;
            }
          }
        }
      }
      if (!frame) await delay(200, undefined, { signal });
    }
    if (!frame) throw new Error('Sidebar webview was not rendered');
    const input = frame.locator('#server-url');
    await frame.waitForFunction(
      () => document.querySelector('#copy-caps')?.hidden === true,
      null,
      { timeout: 10000 },
    );
    console.log('PASS disabled clipboard integration hides the copy action');
    await frame.waitForFunction(
      () => document.querySelector('#discovery-state')?.textContent.length > 0,
      null,
      { timeout: 10000 },
    );
    assert.ok(await frame.locator('#discovery-restart').isHidden());
    await frame.locator('#storage summary').click();
    await frame
      .locator('#storage-state')
      .filter({ hasText: /Temporary mode|一時利用/ })
      .waitFor({ timeout: 10000 });
    assert.ok(await frame.locator('#clear-server').isVisible());
    assert.ok(await frame.locator('#clear-all').isVisible());
    await frame.locator('#storage summary').click();
    console.log('PASS temporary mode and storage controls');
    const state = frame.locator('#connection-state');
    assert.ok(await input.isVisible(), 'Server URL field is not visible');
    assert.equal(
      await frame.locator('h1').innerText(),
      'Appium Inspector Bridge',
    );
    assert.equal(await input.inputValue(), 'http://127.0.0.1:4723');
    assert.ok(await frame.locator('#stop').isDisabled());
    await input.fill('http://example.com');
    await input.press('Tab');
    await state.waitFor({ state: 'visible', timeout: 10000 });
    await frame.waitForFunction(
      () =>
        document.querySelector('#connection-state')?.dataset.status ===
        'invalid',
      null,
      { timeout: 10000 },
    );
    await input.fill(serverUrl);
    await input.press('Tab');
    await frame.waitForFunction(
      () =>
        document.querySelector('#connection-state')?.dataset.status ===
        'connected',
      null,
      { timeout: 10000 },
    );
    assert.match(
      await state.innerText(),
      new RegExp(serverUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
    );
    await frame.locator('#profiles').click();
    const picker = frame
      .page()
      .locator('.quick-input-widget input:visible')
      .first();
    await picker.fill('Test server', { timeout: 10000 });
    await picker.press('Enter');
    await picker.waitFor({ state: 'hidden', timeout: 10000 });
    await input.fill(`${serverUrl}/other`);
    await frame.locator('#profiles').click();
    await picker.waitFor({ state: 'visible', timeout: 10000 });
    await picker.press('Enter');
    await frame.waitForFunction(
      (url) => document.querySelector('#server-url').value === url,
      serverUrl,
      { timeout: 10000 },
    );
    console.log('PASS save and switch server profiles');
    await frame.locator('#running-sessions summary').click();
    await frame.locator('#list-sessions').click();
    const session = frame.locator('#session-list button');
    await session.waitFor({ state: 'visible', timeout: 10000 });
    const auto = frame.locator('#auto-sessions');
    assert.equal(await auto.isChecked(), false);
    await auto.check();
    await frame
      .locator('#session-list strong')
      .filter({ hasText: 'phone-2' })
      .waitFor({ timeout: 5000 });
    await frame
      .locator('#session-list strong')
      .filter({ hasText: 'phone-3' })
      .waitFor({ timeout: 16000 });
    await input.fill(`${serverUrl}/other`);
    assert.equal(await auto.isChecked(), false);
    assert.equal(await session.count(), 0);
    console.log('PASS session listing and invalidation on URL change');
    console.log('PASS sidebar rendering and connection message round trip');
  } finally {
    await browser.close();
  }
}

async function main() {
  const temp = fs.realpathSync.native(
    fs.mkdtempSync(
      path.join(process.platform === 'darwin' ? '/tmp' : os.tmpdir(), 'aib-'),
    ),
  );
  let requestCount = 0;
  const server = http.createServer((request, response) => {
    if (request.url === '/appium/sessions') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({ value: [{ id: `phone-${++requestCount}` }] }),
      );
      return;
    }
    if (request.url !== '/status') {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ value: { ready: true } }));
  });
  try {
    const serverPort = await listen(server);
    const reservedPort = net.createServer();
    const debugPort = await listen(reservedPort);
    await new Promise((resolve, reject) =>
      reservedPort.close((error) => (error ? reject(error) : resolve())),
    );
    const workspace = path.join(temp, 'workspace');
    const readyFile = path.join(temp, 'ready');
    const resultFile = path.join(temp, 'result.json');
    fs.mkdirSync(workspace);
    const run = runTests({
      vscodeExecutablePath: process.env.VSCODE_EXECUTABLE_PATH,
      extensionDevelopmentPath: path.resolve(__dirname, '../..'),
      extensionTestsPath: require.resolve('./suite.cjs'),
      extensionTestsEnv: {
        ELECTRON_RUN_AS_NODE: undefined,
        AIB_TEST_READY: readyFile,
        AIB_TEST_RESULT: resultFile,
      },
      launchArgs: [
        workspace,
        '--disable-extensions',
        '--disable-telemetry',
        '--disable-gpu',
        `--remote-debugging-port=${debugPort}`,
        `--user-data-dir=${path.join(temp, 'profile')}`,
        `--extensions-dir=${path.join(temp, 'extensions')}`,
      ],
    });
    let uiError;
    const controller = new AbortController();
    try {
      await Promise.race([
        verifySidebar(
          debugPort,
          readyFile,
          `http://127.0.0.1:${serverPort}`,
          controller.signal,
        ),
        run.then(() => {
          throw new Error('VS Code exited before UI verification');
        }),
      ]);
    } catch (error) {
      uiError = error;
    } finally {
      controller.abort();
    }
    const temporaryResult = `${resultFile}.tmp`;
    fs.writeFileSync(
      temporaryResult,
      JSON.stringify({ success: !uiError, error: uiError?.message }),
    );
    fs.renameSync(temporaryResult, resultFile);
    await run;
    if (uiError) throw uiError;
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
