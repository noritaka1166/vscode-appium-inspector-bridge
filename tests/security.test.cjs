const assert = require('node:assert/strict');
const { test } = require('node:test');
const { contributes } = require('../package.json');
const { inspectorUrl, officialHtml } = require('../out/official');

test('workspace settings cannot override clipboard, discovery or storage choices', () => {
  const properties = contributes.configuration.properties;
  for (const key of [
    'clipboard.enabled',
    'sessionDiscovery.enabled',
    'storage.persistCapabilities',
    'storage.temporaryMode',
  ]) {
    const setting = properties[`appiumInspectorBridge.${key}`];
    assert.equal(setting.scope, 'application', key);
    assert.equal(setting.type, 'boolean', key);
  }
  assert.equal(
    properties['appiumInspectorBridge.sessionDiscovery.enabled'].default,
    false,
  );
});

test('Inspector denies direct clipboard access and omits iframe paste requests', () => {
  const html = officialHtml(
    inspectorUrl('http://127.0.0.1:4723'),
    'test-token',
  );
  assert.match(html, /clipboard-read 'none'/);
  assert.match(html, /clipboard-write 'none'/);
  const allowed = html.match(
    /const messagesFromInspector = new Set\((\[.*?\])\)/,
  );
  assert.ok(allowed);
  assert.deepEqual(JSON.parse(allowed[1]).sort(), [
    'attachResult',
    'copyText',
    'error',
    'saveSettings',
  ]);
});
