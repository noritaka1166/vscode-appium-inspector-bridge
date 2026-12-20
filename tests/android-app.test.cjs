const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseForegroundApp, readForegroundApp } = require('../out/android-app');
const { createDeviceController } = require('../out/device-controller');
const { parseLauncherMessage } = require('../out/webview-protocol');
const phone = {
  id: 'Android:serial',
  platform: 'Android',
  udid: 'serial',
  name: 'Pixel',
};
const app = { appPackage: 'org.sample', appActivity: 'org.sample.Main' };

test('only foreground Android components are used, preferring the focused window', () => {
  for (const line of [
    'mCurrentFocus=Window{f01 u0 org.sample/.Main}',
    'mFocusedApp=ActivityRecord{ab u10 org.sample/org.sample.Main t5}',
    'topResumedActivity=ActivityRecord{aa u0 org.sample/.Main t23}',
    'mResumedActivity: ActivityRecord{ab u0 org.sample/.Main t1}',
    'ResumedActivity: ActivityRecord{ab u0 org.sample/.Main t1}',
  ])
    assert.deepEqual(
      parseForegroundApp(`Hist #1: org.old/.Old\n  ${line}`),
      app,
    );
  assert.deepEqual(
    parseForegroundApp(
      'mFocusedApp=ActivityRecord{ff u0 com.old/.Other t5}\nmCurrentFocus=Window{f01 u0 org.sample/.Main}',
    ),
    app,
  );
  for (const entry of [
    'mCurrentFocus=null',
    'mCurrentFocus=Window{0 u0 org.sample/.Main;bad}',
    'Hist #0: ActivityRecord{ff u0 org.old/.Old t5}',
  ])
    assert.equal(parseForegroundApp(entry), undefined);
});

test('adb targets only the selected serial, with activity fallback and sanitized errors', async () => {
  const args = [];
  const detected = await readForegroundApp(phone, async (command, argv) => {
    assert.equal(command, 'adb');
    args.push(argv);
    return args.length === 1
      ? 'mCurrentFocus=null'
      : 'mResumedActivity: ActivityRecord{abc u0 org.sample/.Main t1}';
  });
  assert.deepEqual(detected, app);
  assert.deepEqual(args, [
    ['-s', 'serial', 'shell', 'dumpsys', 'window', 'windows'],
    ['-s', 'serial', 'shell', 'dumpsys', 'activity', 'activities'],
  ]);
  await assert.rejects(
    readForegroundApp(phone, async () => {
      throw Error('private-data');
    }),
    (error) => !error.message.includes('private-data'),
  );
});
test('untrusted workspaces, unknown IDs and iOS never invoke Android detection', async () => {
  const workspace = { isTrusted: true };
  let calls = 0;
  const controller = createDeviceController({
    vscode: { workspace },
    post: () => {},
    listDevices: async () => ({
      devices: [phone, { ...phone, id: 'ios', platform: 'iOS' }],
      notes: [],
    }),
    detectForegroundApp: async () => {
      calls++;
      return app;
    },
  });
  await controller.loadDevices();
  await assert.rejects(controller.detectApp('other'));
  await assert.rejects(controller.detectApp('ios'));
  workspace.isTrusted = false;
  await assert.rejects(controller.detectApp(phone.id));
  assert.equal(calls, 0);
  assert.equal(
    parseLauncherMessage({ type: 'detectApp', deviceId: ' ' }),
    undefined,
  );
});
test('switching or disconnecting devices discards stale detection results', async () => {
  const pending = Promise.withResolvers();
  let devices = [phone, { ...phone, id: 'second', udid: 'second' }];
  const controller = createDeviceController({
    vscode: { workspace: { isTrusted: true } },
    post: () => {},
    listDevices: async () => ({ devices, notes: [] }),
    detectForegroundApp: () => pending.promise,
  });
  await controller.loadDevices();
  const detecting = controller.detectApp(phone.id);
  await controller.copyCapabilities({
    type: 'deviceCapabilities',
    deviceId: 'second',
  });
  pending.resolve(app);
  await detecting;
  assert.equal(controller.selectedDevice(phone.id).foregroundApp, undefined);
  await controller.detectApp(phone.id);
  await controller.loadDevices(true);
  assert.deepEqual(controller.selectedDevice(phone.id).foregroundApp, app);
  devices = [];
  await controller.loadDevices(true);
  devices = [phone];
  await controller.loadDevices(true);
  assert.equal(controller.selectedDevice(phone.id).foregroundApp, undefined);
});
