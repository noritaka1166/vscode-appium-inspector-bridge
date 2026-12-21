const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const vscode = require('vscode');
const manifest = require('../../package.json');

async function verifyAndCloseInspectorTabs() {
  const tabs = vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .filter(
      (tab) =>
        tab.input instanceof vscode.TabInputWebview &&
        tab.input.viewType.endsWith('appiumInspectorBridge.official'),
    );
  assert.equal(tabs.length, 2);
  // Each split group has an active tab. Verify which group was actually revealed.
  assert.notEqual(tabs[0].group.viewColumn, tabs[1].group.viewColumn);
  const expected = tabs[0].group.viewColumn;
  const until = Date.now() + 5000;
  while (
    vscode.window.tabGroups.activeTabGroup.viewColumn !== expected &&
    Date.now() < until
  )
    await delay(50);
  assert.equal(vscode.window.tabGroups.activeTabGroup.viewColumn, expected);
  assert.ok(tabs[0].isActive);
  assert.ok(await vscode.window.tabGroups.close(tabs));
}

// The UI tests inject their own device reports. Keep automatic discovery
// from starting a persistent adb server in the temporary test workspace.
function isolateAndroidTools() {
  const adb = process.platform === 'win32' ? 'adb.exe' : 'adb';
  delete process.env.ANDROID_HOME;
  delete process.env.ANDROID_SDK_ROOT;
  process.env.PATH = (process.env.PATH ?? '')
    .split(path.delimiter)
    .filter((dir) => !existsSync(path.join(dir, adb)))
    .join(path.delimiter);
}

async function run() {
  isolateAndroidTools();
  const extension = vscode.extensions.getExtension(
    `${manifest.publisher}.${manifest.name}`,
  );
  assert.ok(extension, 'Extension was not loaded');

  await vscode.commands.executeCommand('appiumInspectorBridge.open');
  assert.ok(extension.isActive, 'Opening the extension did not activate it');

  const commands = new Set(await vscode.commands.getCommands(true));
  for (const { command } of manifest.contributes.commands) {
    assert.ok(commands.has(command), `Missing command: ${command}`);
  }

  assert.ok(commands.has('appiumInspectorBridge.sidebar.focus'));
  await vscode.commands.executeCommand('appiumInspectorBridge.sidebar.focus');
  console.log('PASS sidebar activation and command registration');

  const config = vscode.workspace.getConfiguration('appiumInspectorBridge');
  assert.equal(config.get('storage.restoreTabs'), true);
  assert.equal(config.get('storage.persistCapabilities'), true);
  assert.equal(config.get('storage.temporaryMode'), false);
  await config.update(
    'storage.temporaryMode',
    true,
    vscode.ConfigurationTarget.Global,
  );
  assert.equal(config.get('sessionDiscovery.enabled'), false);
  assert.equal(config.get('clipboard.enabled'), true);
  await config.update(
    'clipboard.enabled',
    false,
    vscode.ConfigurationTarget.Global,
  );
  await fs.writeFile(process.env.AIB_TEST_READY, 'ready');
  const closeMarker = `${process.env.AIB_TEST_READY}.close`;
  const deadline = Date.now() + 150000;
  while (Date.now() < deadline) {
    if (existsSync(closeMarker)) {
      await fs.unlink(closeMarker);
      await verifyAndCloseInspectorTabs();
      await config.update(
        'storage.temporaryMode',
        false,
        vscode.ConfigurationTarget.Global,
      );
    }
    try {
      const result = JSON.parse(
        await fs.readFile(process.env.AIB_TEST_RESULT, 'utf8'),
      );
      assert.ok(result.success, result.error);
      return;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      await delay(100);
    }
  }
  assert.fail('Timed out waiting for sidebar UI verification');
}

module.exports = { run };
