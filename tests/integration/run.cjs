const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { runTests } = require('@vscode/test-electron');
const {
  html,
  verifyInspector,
  verifyPresets,
  verifyRemoteCancel,
} = require('./inspector.cjs');
const { chromium } = require('playwright-core');

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return server.address().port;
}

async function findSidebar(browser, deadline, signal) {
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    const frames = browser
      .contexts()
      .flatMap((context) => context.pages())
      .flatMap((page) => page.frames());
    for (const frame of frames) {
      if (
        await frame
          .locator('#server-url')
          .count()
          .catch(() => 0)
      )
        return frame;
    }
    await delay(200, undefined, { signal });
  }
  throw new Error('Sidebar webview was not rendered');
}

async function focusWorkbench(browser, page) {
  await page.bringToFront();
  // CDP can select the page without activating the macOS application.
  if (process.platform === 'darwin') {
    const cdp = await browser.newBrowserCDPSession();
    const { processInfo } = await cdp.send('SystemInfo.getProcessInfo');
    await cdp.detach();
    const pid = processInfo.find((process) => process.type === 'browser')?.id;
    assert.ok(Number.isSafeInteger(pid) && pid > 0);
    require('node:child_process').execFileSync('/usr/bin/osascript', [
      '-l',
      'JavaScript',
      '-e',
      `ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid}).activateWithOptions(2)`,
    ]);
  }
  await page.waitForFunction(() => document.hasFocus(), null, {
    timeout: 5000,
  });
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
    const frame = await findSidebar(browser, deadline, signal);
    await focusWorkbench(browser, frame.page());
    const input = frame.locator('#server-url');
    assert.ok(await frame.locator('#connect-device').isVisible());
    assert.ok(await input.isHidden());
    assert.ok(await frame.locator('#device-caps').isHidden());
    await frame.locator('#server-shortcut').click();
    await frame.locator('#remote').waitFor({ timeout: 10000 });
    const picker = frame
      .page()
      .locator('.quick-input-widget input:visible')
      .first();
    await verifyRemoteCancel(frame, picker);
    const tools = frame.locator('#diagnostic-tools summary');
    await tools.press('Enter');
    await frame.locator('#manage-drivers').waitFor({ timeout: 10000 });
    await frame.locator('#export-diagnostics').waitFor({ timeout: 10000 });
    await tools.press('Space');
    assert.ok(await frame.locator('#export-diagnostics').isHidden());
    console.log('PASS keyboard navigation of diagnostic tools');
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
    await frame.locator('#advanced > summary').click();
    await frame.locator('#storage summary').click();
    await frame
      .locator('#storage-state')
      .filter({ hasText: /Temporary mode|一時利用/ })
      .waitFor({ timeout: 10000 });
    assert.ok(await frame.locator('#clear-server').isVisible());
    assert.ok(await frame.locator('#clear-all').isVisible());
    await frame.locator('#storage summary').click();
    console.log('PASS temporary mode and storage controls');
    await frame.locator('#capabilities > summary').click();
    const check = frame.locator('#capability-check summary');
    await check.click();
    assert.ok(await frame.locator('#preset-tools').isHidden());
    const capsInput = frame.locator('#validation-input');
    await capsInput.fill(
      '{"platformName":"Android","automationName":"UiAutomator2"}',
    );
    await frame.locator('#validate-caps').click();
    await frame
      .locator('#validation-result[data-valid="false"]')
      .filter({ hasText: 'appium:automationName' })
      .waitFor({ timeout: 5000 });
    await capsInput.fill(
      '{"platformName":"Android","appium:options":{"automationName":"UiAutomator2"}}',
    );
    await frame.locator('#validate-caps').click();
    await frame
      .locator('#validation-result[data-valid="true"]')
      .waitFor({ timeout: 5000 });
    assert.equal(await capsInput.getAttribute('aria-invalid'), 'false');
    await frame.locator('#clear-validation').click();
    assert.equal(await capsInput.inputValue(), '');
    assert.equal(await frame.locator('#validation-result').textContent(), '');
    await check.click();
    console.log('PASS capability validation and clearing');
    const state = frame.locator('#connection-state');
    assert.ok(await input.isVisible(), 'Server URL field is not visible');
    assert.equal(
      await frame.locator('h1').innerText(),
      'Appium Inspector Bridge',
    );
    assert.equal(await input.inputValue(), 'http://127.0.0.1:4723');
    assert.ok(await frame.locator('#stop').isDisabled());
    await input.fill('http://test:dummy-password@127.0.0.1:4723');
    await input.press('Tab');
    await state.waitFor({ state: 'visible', timeout: 10000 });
    await frame.waitForFunction(
      () =>
        document.querySelector('#connection-state')?.dataset.status ===
        'invalid',
      null,
      { timeout: 10000 },
    );
    assert.equal(await input.getAttribute('aria-invalid'), 'true');
    assert.doesNotMatch(await state.innerText(), /dummy-password/);
    assert.equal(await frame.evaluate(() => vscode.getState()), null);
    console.log(
      'PASS rejected credentials stay out of Webview state and feedback',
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
    assert.ok((await state.innerText()).includes(serverUrl));
    assert.deepEqual(await frame.evaluate(() => vscode.getState()), {
      serverUrl,
    });
    await frame
      .page()
      .locator('.statusbar-item')
      .filter({ hasText: /Appium.*(Connected|接続済み)/ })
      .first()
      .waitFor({ timeout: 5000 });
    console.log('PASS status bar reports the connected test server');
    assert.ok(await frame.locator('#auto-devices').isChecked());
    const selection = await frame.evaluate(() => {
      const select = document.querySelector('#device-select');
      const caps = document.querySelector('#device-caps');
      const update = (ids) =>
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              type: 'devices',
              report: {
                devices: ids.map((id) => ({
                  id,
                  name: id,
                  platform: 'Android',
                  state: 'device',
                  udid: id,
                })),
                notes: [],
              },
            },
          }),
        );
      update(['A']);
      select.value = 'A';
      const detect = document.querySelector('#detect-app');
      caps.value = 'sample';
      update(['A', 'B']);
      const androidVisible = !detect.hidden;
      const retained = [select.value, caps.value];
      update(['B']);
      return [
        androidVisible,
        detect.hidden,
        ...retained,
        select.value,
        caps.value,
        document.querySelector('#open-device').disabled,
      ];
    });
    assert.deepEqual(selection, [true, true, 'A', 'sample', '', '', true]);
    console.log(
      'PASS device refresh retains selection until the selected device disappears',
    );
    const filters = await frame.evaluate(() => {
      const platform = document.querySelector('#device-platform');
      const version = document.querySelector('#device-version');
      const select = document.querySelector('#device-select');
      const devices = ['18.6', '26.0', '16'].map((osVersion, i) => ({
        id: String(i),
        udid: `long-id-${i}`,
        name: i === 2 ? 'Pixel' : 'iPhone',
        platform: i === 2 ? 'Android' : 'iOS',
        state: 'Shutdown',
        osVersion,
      }));
      const refresh = () =>
        window.dispatchEvent(
          new MessageEvent('message', {
            data: { type: 'devices', report: { devices, notes: [] } },
          }),
        );
      refresh();
      platform.value = 'iOS';
      platform.dispatchEvent(new Event('change'));
      const versions = Array.from(version.options, (o) => o.value);
      version.value = 'iOS 18.6';
      version.dispatchEvent(new Event('change'));
      select.value = '0';
      refresh();
      const result = [
        versions,
        select.options.length,
        select.value,
        select.selectedOptions[0].textContent,
      ];
      platform.value = 'Android';
      platform.dispatchEvent(new Event('change'));
      return [...result, select.value, select.options[1].value];
    });
    assert.deepEqual(filters, [
      ['', 'iOS 26.0', 'iOS 18.6'],
      2,
      '0',
      'iPhone · Shutdown',
      '',
      '2',
    ]);
    await frame.locator('#profiles').click();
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
    assert.match(await session.getAttribute('aria-label'), /phone-1/);
    const auto = frame.locator('#auto-sessions');
    assert.equal(await auto.isChecked(), false);
    await focusWorkbench(browser, frame.page());
    await frame.waitForFunction(
      () => !document.hidden && !document.querySelector('main').inert,
      null,
      { timeout: 5000 },
    );
    await auto.check();
    await frame
      .locator('#session-list strong')
      .filter({ hasText: 'phone-2' })
      .waitFor({ timeout: 5000 });
    await frame
      .locator('#session-list strong')
      .filter({ hasText: 'phone-3' })
      .waitFor({ timeout: 16000 });
    await session.focus();
    const refreshed = await frame.evaluate(() => {
      const update = (sessions) =>
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              type: 'sessions',
              requestedUrl: document.querySelector('#server-url').value,
              report: { sessions },
            },
          }),
        );
      const items = [{ id: 'x'.repeat(256) }, { id: 'phone-3' }];
      update(items);
      const selected = document.activeElement;
      update(items);
      const stable = selected === document.activeElement;
      const fits =
        document.documentElement.scrollWidth <=
        document.documentElement.clientWidth;
      update(items.slice(0, 1));
      return {
        stable,
        fits,
        selected: selected.getAttribute('aria-label'),
        fallback: document.activeElement.id,
      };
    });
    assert.ok(refreshed.stable && refreshed.fits);
    assert.match(refreshed.selected, /phone-3/);
    assert.equal(refreshed.fallback, 'list-sessions');
    console.log('PASS focus retention and long session identifiers');
    await input.fill(`${serverUrl}/other`);
    assert.equal(await auto.isChecked(), false);
    assert.equal(await session.count(), 0);
    console.log('PASS session listing and invalidation on URL change');
    await input.press('Tab');
    await frame.locator('#launch').click();
    const changePort = frame.locator('#recovery button').first();
    await changePort.waitFor({ timeout: 5000 });
    assert.match(await changePort.innerText(), /別ポート|Another Port/);
    await changePort.click();
    await picker.waitFor({ state: 'visible', timeout: 5000 });
    await picker.press('Escape');
    await picker.waitFor({ state: 'hidden', timeout: 5000 });
    assert.equal(await input.inputValue(), `${serverUrl}/other`);
    console.log(
      'PASS occupied port offers a new port and cancellation keeps the original URL',
    );
    await input.fill(`${serverUrl}/slow`);
    await input.press('Tab');
    await frame.locator('#launch').press('Enter');
    await frame.waitForFunction(
      () => document.activeElement?.id === 'cancel-startup',
      null,
      { timeout: 5000 },
    );
    await frame.locator('#cancel-startup').press('Escape');
    await frame.locator('#loading').waitFor({ state: 'hidden', timeout: 5000 });
    assert.match(
      await frame.locator('#notice').innerText(),
      /起動をキャンセル|Startup cancelled/,
    );
    assert.ok(await frame.locator('#launch').isEnabled());
    assert.equal(
      await frame.evaluate(() => document.activeElement?.id),
      'launch',
    );
    await input.fill(serverUrl);
    await input.press('Tab');
    console.log(
      'PASS cancellation releases the startup overlay during a slow status request',
    );
    console.log('PASS sidebar rendering and connection message round trip');

    await verifyInspector({ frame, serverUrl, readyFile, signal, picker });
    await verifyPresets(frame, picker);
  } finally {
    await browser.close();
  }
}

async function cleanupTestDirectory(temp, runnerTemp) {
  try {
    await fs.promises.rm(temp, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 200,
    });
  } catch (error) {
    // On hosted Windows runners a VS Code helper can outlive the main process.
    // Only defer lock errors for files in the job's disposable temp directory.
    if (!runnerTemp || !['EPERM', 'EBUSY'].includes(error.code)) throw error;
    console.warn(
      `::warning::Temporary VS Code files remain locked (${error.code}). Deferring cleanup to the runner.`,
    );
  }
}

async function main() {
  const runnerTemp =
    process.platform === 'win32' && process.env.GITHUB_ACTIONS === 'true'
      ? process.env.RUNNER_TEMP
      : undefined;
  const base = process.platform === 'darwin' ? '/tmp' : os.tmpdir();
  const temp = fs.realpathSync.native(
    fs.mkdtempSync(path.join(runnerTemp || base, 'aib-')),
  );
  let requestCount = 0;
  let inspectorEnabled = false;
  const server = http.createServer((request, response) => {
    if (request.url === '/inspector') {
      // The first attempt exercises recovery before the plugin becomes available.
      if (!inspectorEnabled) {
        inspectorEnabled = true;
        response.writeHead(404).end();
        return;
      }
      response
        .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        .end(html);
      return;
    }
    if (request.url === '/slow/status') {
      // Leave the response pending until the client aborts its status check.
      return;
    }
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
      JSON.stringify({
        success: !uiError,
        error: uiError?.stack ?? uiError?.message,
      }),
    );
    fs.renameSync(temporaryResult, resultFile);
    await run;
    if (uiError) throw uiError;
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await cleanupTestDirectory(temp, runnerTemp);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
