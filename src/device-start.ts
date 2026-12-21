import { execFile, spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import {
  type Device,
  emulatorPath,
  parseAndroid,
  runDeviceCommand,
} from './devices';
import { t } from './i18n';

async function bootSimulator(udid: string, signal: AbortSignal) {
  await promisify(execFile)('xcrun', ['simctl', 'bootstatus', udid, '-b'], {
    signal,
  });
}

function startEmulator(name: string, file = 'emulator'): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, ['-avd', name], {
      detached: true,
      stdio: 'ignore',
    });
    child.once('error', (error: NodeJS.ErrnoException) => {
      const fallback = emulatorPath();
      if (file === 'emulator' && error.code === 'ENOENT' && fallback)
        resolve(startEmulator(name, fallback));
      else reject(error);
    });
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

const tools = { run: runDeviceCommand, startEmulator, bootSimulator };

async function findEmulator(name: string, run: typeof tools.run) {
  const report = parseAndroid(await run('adb', ['devices', '-l']));
  for (const device of report.devices) {
    if (!/^emulator-\d+$/.test(device.udid)) continue;
    const result = await run('adb', ['-s', device.udid, 'emu', 'avd', 'name']);
    if (result.trim().split(/\r?\n/)[0] === name) return device.udid;
  }
  return undefined;
}

export async function prepareDevice(
  device: Device,
  cancellation: AbortSignal,
  commands = tools,
): Promise<Device> {
  const signal = AbortSignal.any([cancellation, AbortSignal.timeout(180000)]);
  try {
    signal.throwIfAborted();
    if (device.platform === 'iOS') {
      await commands.bootSimulator(device.udid, signal);
      return { ...device, booted: true };
    }
    const { avd } = device;
    let serial = avd ? await findEmulator(avd, commands.run) : device.udid;
    if (avd && !serial) {
      signal.throwIfAborted();
      await commands.startEmulator(avd);
    }
    while (true) {
      signal.throwIfAborted();
      if (!serial && avd) serial = await findEmulator(avd, commands.run);
      if (serial) {
        const booted = await commands.run('adb', [
          '-s',
          serial,
          'shell',
          'getprop',
          'sys.boot_completed',
        ]);
        if (booted.trim() === '1')
          return {
            ...device,
            id: `Android:${serial}`,
            udid: serial,
            avd: undefined,
            booted: true,
          };
      }
      await sleep(1500, undefined, { signal });
    }
  } catch (error) {
    cancellation.throwIfAborted();
    if (signal.aborted)
      throw new Error(
        t(
          '端末が180秒以内に起動しませんでした。',
          'Device startup timed out after 180 seconds.',
        ),
      );
    throw new Error(
      t(
        `端末の起動を確認できませんでした。 ${String(error)}`,
        `Device startup failed. ${String(error)}`,
      ),
    );
  }
}
