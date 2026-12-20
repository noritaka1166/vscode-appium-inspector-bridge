const assert = require('node:assert/strict');
const fs = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');

// Minimal upstream DOM. The extension supplies the real relay, Webview and adapters.
const html = `<!doctype html>
<html><head><title>Appium Inspector</title></head>
<body>
<button id="select-attach">Attach to Session</button>
<form hidden>
<input name="sessionId" aria-label="Session ID">
<button type="submit">Attach</button>
</form>
<output id="result">idle</output>
<script>
 const form=document.querySelector('form');
 document.querySelector('#select-attach').onclick=()=>{form.hidden=false;};
 form.onsubmit=event=>{
   event.preventDefault();
   document.querySelector('#result').textContent=form.elements.sessionId.value;
 };
</script>
</body></html>`;

async function inspectorFrame(page, excluded, signal) {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    const inspector = page
      .frames()
      .find(
        (frame) =>
          /^http:\/\/127\.0\.0\.1:\d+\/inspector$/.test(frame.url()) &&
          frame.url() !== excluded,
      );
    if (inspector) {
      await inspector.locator('#result').waitFor({ timeout: 8000 });
      return inspector;
    }
    await delay(100, undefined, { signal });
  }
  throw new Error('The Inspector relay did not render a new frame');
}

async function verifyInspector({
  frame,
  serverUrl,
  readyFile,
  signal,
  picker,
}) {
  const page = frame.page();
  await frame.locator('#open').click();
  const setup = frame
    .locator('#recovery button')
    .filter({ hasText: /Setup Wizard|セットアップ/ });
  await setup.waitFor({ timeout: 8000 });
  assert.match(await frame.locator('#notice').innerText(), /Inspector/);
  assert.ok(!page.frames().some((item) => item.url().endsWith('/inspector')));
  await setup.click();
  await picker.waitFor({ timeout: 5000 });
  await picker.press('Escape');
  await frame.locator('#loading').waitFor({ state: 'hidden', timeout: 5000 });
  console.log(
    'PASS missing Inspector offers setup and cancellation permits another attempt',
  );

  await frame.locator('#open').click();
  const first = await inspectorFrame(page, `${serverUrl}/inspector`, signal);
  assert.equal(await first.locator('#result').textContent(), 'idle');
  assert.ok(
    await first.evaluate(() => window.localStorage === window.sessionStorage),
  );
  await first.evaluate(() => localStorage.setItem('PREFERRED_THEME', '"dark"'));
  console.log(
    'PASS Inspector renders through a loopback relay with tab-scoped storage',
  );

  await frame.locator('#list-sessions').click();
  const attach = frame.locator('#session-list button');
  await attach.waitFor({ timeout: 8000 });
  const expected = await frame.locator('#session-list strong').innerText();
  await attach.click();
  const second = await inspectorFrame(page, first.url(), signal);
  await second
    .locator('#result')
    .filter({ hasText: expected })
    .waitFor({ timeout: 8000 });
  assert.equal(await second.locator('#result').textContent(), expected);
  const remote = await second.evaluate(
    () => JSON.parse(localStorage.getItem('SESSION_SERVER_PARAMS')).remote,
  );
  assert.deepEqual(remote, {
    hostname: '127.0.0.1',
    port: new URL(second.url()).port,
    path: '/',
    ssl: false,
  });
  console.log('PASS Attach uses the current HTTP relay endpoint');
  assert.equal(await first.locator('#result').textContent(), 'idle');
  assert.equal(
    await second.evaluate(() => localStorage.getItem('PREFERRED_THEME')),
    null,
  );
  console.log(
    'PASS Attach populates only the selected Inspector and temporary settings stay isolated',
  );

  await frame.locator('#switch-tab').click();
  await picker.waitFor({ timeout: 5000 });
  const tabs = page.locator('.quick-input-widget .monaco-list-row:visible');
  await tabs.nth(1).waitFor({ timeout: 5000 });
  assert.equal(await tabs.count(), 2);
  await tabs.first().click();
  await picker.waitFor({ state: 'hidden', timeout: 5000 });
  const urls = [first.url(), second.url()];
  fs.writeFileSync(`${readyFile}.close`, 'close');
  await frame.waitForFunction(
    () => !document.querySelector('#preset-tools').hidden,
    null,
    { timeout: 15000 },
  );
  for (const url of urls)
    await assert.rejects(
      fetch(url, { signal: AbortSignal.timeout(3000), redirect: 'manual' }),
      (error) => error.cause?.code === 'ECONNREFUSED',
    );
  console.log(
    'PASS switching and closing same-server tabs releases both relay ports',
  );
}

async function verifyPresets(frame, picker) {
  const json = JSON.stringify({
    platformName: 'Android',
    'appium:automationName': 'UiAutomator2',
    'appium:noReset': true,
  });
  await frame.locator('#capability-check summary').click();
  const input = frame.locator('#validation-input');
  await input.fill(json);
  await frame.locator('#save-preset').click();
  await picker.fill('E2E phone', { timeout: 5000 });
  await picker.press('Enter');
  await frame
    .locator('#notice')
    .filter({ hasText: /Presets updated|プリセットを更新/ })
    .waitFor({ timeout: 10000 });
  await frame.locator('#clear-validation').click();
  assert.equal(await input.inputValue(), '');
  await frame.locator('#manage-presets').click();
  const options = frame
    .page()
    .locator('.quick-input-widget .monaco-list-row:visible');
  await options.filter({ hasText: 'E2E phone' }).click({ timeout: 5000 });
  await options
    .filter({ hasText: /Load into validation|検証欄に読み込む/ })
    .click({ timeout: 5000 });
  await frame.waitForFunction(
    (expected) =>
      document.querySelector('#validation-input').value === expected,
    json,
    { timeout: 5000 },
  );
  await frame.locator('#validate-caps').click();
  await frame
    .locator('#validation-result[data-valid="true"]')
    .waitFor({ timeout: 5000 });
  console.log(
    'PASS save, clear, load and validate a preset using VS Code SecretStorage',
  );
}

async function verifyRemoteCancel(frame, picker) {
  await frame.locator('#remote').click();
  const prompt = frame.page().locator('.quick-input-widget:visible');
  await prompt
    .filter({ hasText: /SSH destination|SSH 接続先/ })
    .waitFor({ timeout: 5000 });
  await picker.fill('-invalid', { timeout: 5000 });
  // Wait for native input validation before moving on to the port prompt.
  await prompt.locator('.monaco-inputbox.error').waitFor({ timeout: 5000 });
  assert.equal(await picker.inputValue(), '-invalid');
  await picker.fill('lab.example.invalid');
  await prompt
    .locator('.monaco-inputbox.error')
    .waitFor({ state: 'hidden', timeout: 5000 });
  await picker.press('Enter');
  await prompt
    .filter({ hasText: /Remote Appium port|リモート Appium のポート/ })
    .waitFor({ timeout: 5000 });
  assert.equal(await picker.inputValue(), '4723');
  await picker.press('Escape');
  await picker.waitFor({ state: 'hidden', timeout: 5000 });
  await frame.locator('#loading').waitFor({ state: 'hidden', timeout: 5000 });
  assert.ok(await frame.locator('#open').isEnabled());
  console.log(
    'PASS invalid SSH destination and cancellation return control to the sidebar',
  );
}
module.exports = { html, verifyInspector, verifyPresets, verifyRemoteCancel };
