const assert = require('node:assert/strict');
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
}

module.exports = { run };
