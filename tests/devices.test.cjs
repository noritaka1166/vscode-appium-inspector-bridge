const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  parseAndroid,
  parseSimulators,
  listDevices,
  capabilitiesFor,
} = require('../out/devices');
const { setLanguage } = require('../out/i18n');

test('Android includes ready devices only and explains unavailable states', () => {
  const report = parseAndroid(
    'List of devices attached\nserial1 device product:p model:Pixel_9 device:p\nemulator-5554 device model:SDK\na unauthorized\nb offline\nc no permissions (user)\n',
  );
  assert.equal(report.devices.length, 2);
  assert.equal(report.devices[0].name, 'Pixel 9');
  assert.match(report.devices[1].state, /エミュレーター/);
  assert.equal(report.notes.length, 3);
  assert.match(report.notes[0], /USBデバッグ/);
  assert.throws(() => parseAndroid('not adb output'));
  assert.equal(parseAndroid('List of devices attached\n').devices.length, 0);
});
test('iOS includes available iOS runtimes, including shutdown devices, but not tvOS', () => {
  const report = parseSimulators(
    JSON.stringify({
      devices: {
        'com.apple.CoreSimulator.SimRuntime.iOS-18-5': [
          { name: 'iPhone', udid: 'abc', state: 'Booted', isAvailable: true },
          { name: 'iPad', udid: 'def', state: 'Shutdown', isAvailable: true },
          { name: 'old', udid: 'old', state: 'Shutdown', isAvailable: false },
        ],
        'com.apple.CoreSimulator.SimRuntime.tvOS-18-5': [{ isAvailable: true }],
      },
    }),
  );
  assert.equal(report.devices.length, 2);
  assert.match(report.devices[0].state, /18.5・起動中/);
  assert.match(report.devices[1].state, /停止中/);
  assert.throws(() => parseSimulators('{}'));
});
test('partial enumeration failures preserve working platforms and provide guidance', async () => {
  const calls = [];
  const report = await listDevices(async (cmd, args) => {
    calls.push([cmd, args]);
    if (cmd === 'adb')
      return 'List of devices attached\nx device model:Pixel\n';
    throw Error('missing xcrun');
  }, 'darwin');
  assert.equal(report.devices.length, 1);
  assert.match(report.notes[0], /Xcode/);
  assert.deepEqual(calls[0], ['adb', ['devices', '-l']]);
  assert.deepEqual(calls[1], [
    'xcrun',
    ['simctl', 'list', 'devices', 'available', '--json'],
  ]);
  const linux = await listDevices(async (cmd) => {
    assert.equal(cmd, 'adb');
    throw Error('missing');
  }, 'linux');
  assert.equal(linux.notes.length, 2);
  assert.match(linux.notes[0], /ANDROID_HOME/);
});
test('capability templates select driver and safely encode device names and ids', () => {
  for (const platform of ['Android', 'iOS']) {
    const result = JSON.parse(
      capabilitiesFor({
        platform,
        udid: 'id"\\',
        name: '<name>"',
        state: '',
        id: 'id',
      }),
    );
    assert.equal(result.platformName, platform);
    assert.equal(
      result['appium:automationName'],
      platform === 'Android' ? 'UiAutomator2' : 'XCUITest',
    );
    assert.equal(result['appium:udid'], 'id"\\');
    assert.equal(result['appium:deviceName'], '<name>"');
    assert.equal(Object.keys(result).length, 4);
  }
});

test('English device messages use English separators', () => {
  setLanguage('en');
  try {
    const android = parseAndroid('List of devices attached\na unauthorized\n');
    assert.match(android.notes[0], /^a: unauthorized\. Allow USB debugging/);
    const ios = parseSimulators(
      JSON.stringify({
        devices: {
          'com.apple.CoreSimulator.SimRuntime.iOS-18-5': [
            { name: 'iPhone', udid: 'abc', state: 'Booted', isAvailable: true },
          ],
        },
      }),
    );
    assert.equal(ios.devices[0].state, '18.5 · Booted');
  } finally {
    setLanguage('ja');
  }
});

test('Android recovery distinguishes unauthorized devices, missing adb and other command failures', async () => {
  const auth = await listDevices(
    async () =>
      'List of devices attached\na unauthorized\nb device model:Pixel',
    'linux',
  );
  assert.equal(auth.issue, 'authorizeDevice');
  assert.equal(auth.devices.length, 1);
  for (const code of ['ENOENT', 'EACCES']) {
    const report = await listDevices(async () => {
      throw Object.assign(new Error('adb'), { code });
    }, 'linux');
    assert.equal(report.issue, code === 'ENOENT' ? 'checkSdk' : undefined);
  }
});

test('lists stopped AVDs once and excludes connected emulator names', async () => {
  const report = await listDevices(async (cmd, args) => {
    if (cmd === 'emulator') return 'Pixel_7\r\nMedium_Phone\r\nPixel_7\r\n';
    if (args[0] === 'devices')
      return 'List of devices attached\nemulator-5554 device model:SDK\n';
    assert.deepEqual(args, ['-s', 'emulator-5554', 'emu', 'avd', 'name']);
    return 'Medium_Phone\r\nOK\r\n';
  }, 'linux');
  assert.equal(report.devices.length, 2);
  assert.equal(report.devices[0].runningAvd, 'Medium_Phone');
  const avd = report.devices[1];
  assert.match(avd.state, /停止中|stopped/);
  const caps = JSON.parse(capabilitiesFor(avd));
  assert.equal(caps['appium:avd'], 'Pixel_7');
  assert.ok(!('appium:udid' in caps));
});

test('AVDs remain visible with unknown state when adb fails', async () => {
  const report = await listDevices(async (cmd) => {
    if (cmd === 'emulator') return 'Pixel_7';
    throw Error('missing adb');
  }, 'linux');
  assert.match(report.devices[0].state, /状態不明|unknown/);
  assert.equal(report.androidFailed, true);
});

const { EventEmitter } = require('node:events');
const { prepareDevice } = require('../out/device-start');
const avd = {
  id: 'AVD:Pixel',
  platform: 'Android',
  name: 'Pixel',
  avd: 'Pixel',
  udid: '',
};

test('startup waits for the selected AVD and uses its serial even with other devices', async () => {
  let starts = 0;
  const child = new EventEmitter();
  const commands = {
    async startEmulator(name) {
      assert.equal(name, 'Pixel');
      starts++;
      return child;
    },
    async run(cmd, args) {
      assert.equal(cmd, 'adb');
      if (args[0] === 'devices')
        return (
          'List of devices attached\nemulator-5554 device\n' +
          (starts ? 'emulator-5556 device\n' : '')
        );
      if (args[2] === 'emu')
        return args[1] === 'emulator-5554' ? 'Other\nOK' : 'Pixel\nOK';
      assert.deepEqual(args, [
        '-s',
        'emulator-5556',
        'shell',
        'getprop',
        'sys.boot_completed',
      ]);
      return '1\n';
    },
  };
  for (let i = 0; i < 2; i++) {
    const ready = await prepareDevice(
      avd,
      new AbortController().signal,
      commands,
    );
    const caps = JSON.parse(capabilitiesFor(ready));
    assert.equal(caps['appium:udid'], 'emulator-5556');
    assert.ok(!('appium:avd' in caps));
  }
  assert.equal(starts, 1);
  assert.equal(child.listenerCount('exit'), 0);
});

test('cancelling during boot prevents device readiness', async () => {
  const controller = new AbortController();
  await assert.rejects(
    prepareDevice(
      { ...avd, avd: undefined, udid: 'emulator-5554' },
      controller.signal,
      {
        async run() {
          controller.abort();
          return '0';
        },
      },
    ),
    { name: 'AbortError' },
  );
});

test('iOS waits for bootstatus on the selected simulator', async () => {
  const device = { platform: 'iOS', udid: 'test', booted: false };
  const ready = await prepareDevice(device, new AbortController().signal, {
    async bootSimulator(id, signal) {
      assert.equal(id, 'test');
      assert.equal(signal.aborted, false);
    },
  });
  assert.equal(ready.booted, true);
});

test('version filters use the AVD target, Android release and iOS runtime', async () => {
  const { avdVersion } = require('../out/devices');
  assert.equal(avdVersion('target=android-36\r\n'), '16');
  assert.equal(avdVersion('target=android-99'), 'API 99');
  assert.equal(avdVersion(''), undefined);
  const report = await listDevices(async (cmd, args) => {
    if (cmd === 'adb' && args[0] === 'devices')
      return 'List of devices attached\nx device model:Pixel';
    if (cmd === 'adb') {
      assert.deepEqual(args, [
        '-s',
        'x',
        'shell',
        'getprop',
        'ro.build.version.release',
      ]);
      return '15\n';
    }
    if (cmd === 'xcrun')
      return JSON.stringify({
        devices: {
          'runtime.iOS-18-6': [
            { udid: 'y', name: 'iPhone', isAvailable: true, state: 'Shutdown' },
          ],
        },
      });
    return '';
  }, 'darwin');
  assert.deepEqual(
    report.devices.map((d) => d.osVersion),
    ['15', '18.6'],
  );
});

test('emulator exit interrupts an active adb check and reports the exit code', {
  timeout: 2000,
}, async () => {
  const child = new EventEmitter();
  let started = false;
  await assert.rejects(
    prepareDevice(avd, new AbortController().signal, {
      async startEmulator() {
        started = true;
        return child;
      },
      async run(_cmd, _args, signal) {
        if (!started) return 'List of devices attached\n';
        return new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), {
            once: true,
          });
          child.emit('exit', 17, null);
        });
      },
    }),
    /Pixel.*17.*Device Manager/,
  );
  assert.equal(child.listenerCount('exit'), 0);
});

test('an emulator already terminated by a signal does not enter polling', async () => {
  const child = Object.assign(new EventEmitter(), {
    exitCode: null,
    signalCode: 'SIGABRT',
  });
  await assert.rejects(
    prepareDevice(avd, new AbortController().signal, {
      async startEmulator() {
        return child;
      },
      async run() {
        return 'List of devices attached\n';
      },
    }),
    /Pixel.*SIGABRT/,
  );
  assert.equal(child.listenerCount('exit'), 0);
});

test('an unresponsive emulator does not hide a later running AVD', async () => {
  const commands = {
    async run(_cmd, args) {
      if (args[0] === 'devices')
        return 'List of devices attached\nemulator-5554 device\nemulator-5556 device';
      if (args[1] === 'emulator-5554') throw new Error('console unavailable');
      return args[2] === 'emu' ? 'Pixel\nOK' : '1';
    },
    async startEmulator() {
      assert.fail('Do not start another emulator');
    },
  };
  const signal = new AbortController().signal;
  const ready = await prepareDevice(avd, signal, commands);
  assert.equal(ready.udid, 'emulator-5556');
  await assert.rejects(
    prepareDevice({ ...avd, avd: 'Tablet' }, signal, commands),
    /console unavailable/,
  );
});
