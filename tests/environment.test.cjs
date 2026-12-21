const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  chmod,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  writeFile,
} = require('node:fs/promises');
const { join } = require('node:path');
const {
  checkEnvironment,
  commandInvocation,
  resolveWorkspaceAppiumExecutable,
} = require('../out/environment');

function runner({
  version = '3.6.0',
  plugins = { inspector: { installed: true, version: '2026.7.1' } },
  drivers = { uiautomator2: { installed: true, version: '6.0.0' } },
} = {}) {
  return async (args) => {
    if (args[0] === '--version') return version;
    return JSON.stringify(args[0] === 'plugin' ? plugins : drivers);
  };
}
async function fixture(t, source = 'export class TestDriver {}') {
  const installPath = await mkdtemp(join(__dirname, '.driver-'));
  t.after(() => rm(installPath, { recursive: true, force: true }));
  const mainClass = 'TestDriver';
  const pkgName = 'test-driver';
  await writeFile(
    join(installPath, 'package.json'),
    JSON.stringify({
      name: pkgName,
      main: 'driver.mjs',
      appium: { mainClass },
    }),
  );
  await writeFile(join(installPath, 'driver.mjs'), source);
  return { installPath, pkgName, mainClass, installed: true, version: '6.0.0' };
}

test('a missing Appium dependency warns without blocking other drivers', async (t) => {
  const drivers = {
    uiautomator2: await fixture(t),
    xcuitest: await fixture(
      t,
      "import 'appium/driver.js'; export class TestDriver {}",
    ),
    invalid: await fixture(t, 'export const TestDriver = 1'),
    broken: await fixture(t, "throw new Error('secret-value')"),
    incomplete: { installed: true, version: '1.0.0' },
  };
  const report = await checkEnvironment(runner({ drivers }));
  assert.ok(report.canStart);
  const item = report.items[2];
  assert.equal(item.status, 'warning');
  assert.equal(item.remediation, 'showDriverGuide');
  assert.match(item.detail, /uiautomator2 .*読み込み成功/);
  assert.match(item.detail, /xcuitest .*appium パッケージ/);
  assert.match(item.detail, /invalid .*読み込み失敗/);
  assert.match(item.detail, /broken .*読み込み失敗/);
  assert.match(item.detail, /incomplete .*未確認/);
  assert.doesNotMatch(JSON.stringify(report), /secret-value|\.driver-/);
});

test('Appium, Inspector and installed drivers are reported', async (t) => {
  const report = await checkEnvironment(
    runner({ drivers: { uiautomator2: await fixture(t) } }),
    'darwin',
  );
  assert.equal(report.canStart, true);
  assert.deepEqual(
    report.items.map((x) => x.status),
    ['ok', 'ok', 'ok'],
  );
  assert.match(report.items[2].detail, /uiautomator2 6.0.0/);
});
test('missing Appium stops checks and provides PATH and installation guidance', async () => {
  let calls = 0;
  const report = await checkEnvironment(async () => {
    calls++;
    throw Error('appium コマンドが見つかりません。');
  }, 'darwin');
  assert.equal(calls, 1);
  assert.equal(report.canStart, false);
  assert.match(report.items[0].action, /PATH/);
  assert.equal(report.items[0].remediation, 'installAppium');
  assert.deepEqual(
    report.items.map((x) => x.status),
    ['error', 'skipped', 'skipped'],
  );
});
test('missing Inspector blocks launch; missing drivers warn but permit Inspector', async () => {
  const missingPlugin = await checkEnvironment(
    runner({ plugins: {} }),
    'darwin',
  );
  assert.equal(missingPlugin.canStart, false);
  assert.match(
    missingPlugin.items[1].action,
    /appium plugin install inspector/,
  );
  assert.equal(missingPlugin.items[1].remediation, 'installOfficial');
  const noDrivers = await checkEnvironment(runner({ drivers: {} }), 'darwin');
  assert.equal(noDrivers.canStart, true);
  assert.equal(noDrivers.items[2].status, 'warning');
  assert.match(noDrivers.items[2].action, /uiautomator2/);
  assert.equal(noDrivers.items[2].remediation, 'showDriverGuide');
});
test('old or invalid version is rejected', async () => {
  for (const version of ['2.19.0', 'not a version']) {
    assert.equal(
      (await checkEnvironment(runner({ version }), 'darwin')).canStart,
      false,
    );
  }
});
test('malformed JSON and execution failures remain unknown, not missing', async () => {
  for (const output of ['bad json', '[]', '{"inspector":{}}']) {
    const report = await checkEnvironment(
      async (args) => (args[0] === '--version' ? '3.6.0' : output),
      'darwin',
    );
    assert.equal(report.canStart, false);
    assert.match(report.items[1].detail, /未導入とは限りません/);
  }
  const report = await checkEnvironment(async (args) => {
    if (args[0] === '--version') return '3.6.0';
    throw Error('permission denied');
  }, 'darwin');
  assert.match(report.items[2].action, /APPIUM_HOME/);
});
test('Windows checks the Appium environment like other desktop platforms', async (t) => {
  const report = await checkEnvironment(
    runner({ drivers: { uiautomator2: await fixture(t) } }),
    'win32',
  );
  assert.equal(report.canStart, true);
  assert.deepEqual(
    report.items.map((item) => item.status),
    ['ok', 'ok', 'ok'],
  );
});
test('Windows .cmd launchers use cmd.exe without enabling a shell', () => {
  assert.deepEqual(
    commandInvocation(
      'C:\\Users\\test\\AppData\\Roaming\\npm\\appium.cmd',
      ['--version'],
      'win32',
      'C:\\Windows\\System32\\cmd.exe',
    ),
    {
      command: 'C:\\Windows\\System32\\cmd.exe',
      args: [
        '/d',
        '/s',
        '/c',
        '"C:\\Users\\test\\AppData\\Roaming\\npm\\appium.cmd" "--version"',
      ],
    },
  );
});

test('workspace-local Appium launchers are discovered before PATH fallback', async () => {
  // The resolver checks every ancestor. Shared /tmp is writable by other users.
  const workspace = await mkdtemp(join(__dirname, '.appium-workspace-'));
  try {
    const bin = join(workspace, 'node_modules', '.bin');
    await mkdir(bin, { recursive: true });
    const appium = join(bin, 'appium');
    await writeFile(appium, '#!/usr/bin/env node\n');
    await chmod(appium, 0o755);
    assert.equal(
      await resolveWorkspaceAppiumExecutable(workspace),
      await realpath(appium),
    );

    const appiumCmd = join(bin, 'appium.cmd');
    await writeFile(appiumCmd, '@echo off\n');
    assert.equal(
      await resolveWorkspaceAppiumExecutable(workspace, undefined, 'win32'),
      await realpath(appiumCmd),
    );
    if (process.platform !== 'win32') {
      await chmod(bin, 0o777);
      assert.equal(
        await resolveWorkspaceAppiumExecutable(workspace),
        undefined,
      );
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('emulator uses a verified SDK binary or an absolute trusted PATH entry', async (t) => {
  const { resolveEmulatorExecutable } = require('../out/environment');
  const sdk = await mkdtemp(join(__dirname, '.emulator-sdk-'));
  t.after(() => rm(sdk, { recursive: true, force: true }));
  const bin = join(sdk, 'emulator');
  await mkdir(bin);
  const binary = join(
    bin,
    process.platform === 'win32' ? 'emulator.exe' : 'emulator',
  );
  await writeFile(binary, '', { mode: 0o755 });
  const expected = await realpath(binary);
  assert.equal(await resolveEmulatorExecutable(sdk, ''), expected);
  assert.equal(await resolveEmulatorExecutable('', bin), expected);
  await assert.rejects(resolveEmulatorExecutable('relative-sdk', '.'), {
    code: 'ENOENT',
  });
  if (process.platform !== 'win32') {
    await chmod(bin, 0o777);
    await assert.rejects(resolveEmulatorExecutable(sdk, bin), {
      code: 'ENOENT',
    });
  }
});
