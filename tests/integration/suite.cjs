const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const vscode = require('vscode');
const manifest = require('../../package.json');

async function run() {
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
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    try {
      const result = JSON.parse(
        await fs.readFile(process.env.AIB_TEST_RESULT, 'utf8'),
      );
      assert.ok(result.success, result.error);
      return;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  assert.fail('Timed out waiting for sidebar UI verification');
}

module.exports = { run };
