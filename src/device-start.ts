import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { type Device, parseAndroid, runDeviceCommand } from './devices';
import { resolveEmulatorExecutable } from './environment';
import { t } from './i18n';

async function bootSimulator(udid: string, signal: AbortSignal) {
  await promisify(execFile)('xcrun', ['simctl', 'bootstatus', udid, '-b'], {
    signal,
  });
}

async function startEmulator(name: string): Promise<ChildProcess> {
  const file = await resolveEmulatorExecutable();
  return new Promise((resolve, reject) => {
    const child = spawn(file, ['-avd', name], {
      detached: true,
      stdio: 'ignore',
    });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve(child);
    });
  });
}

const tools = { run: runDeviceCommand, startEmulator, bootSimulator };

async function findEmulator(
  name: string,
  run: typeof tools.run,
  signal: AbortSignal,
) {
  const report = parseAndroid(await run('adb', ['devices', '-l']));
  let lookupError: unknown;
  for (const device of report.devices) {
    if (!/^emulator-\d+$/.test(device.udid)) continue;
    try {
      const result = await run('adb', [
        '-s',
        device.udid,
        'emu',
        'avd',
        'name',
      ]);
      if (result.trim().split(/\r?\n/)[0] === name) return device.udid;
    } catch (error) {
      signal.throwIfAborted();
      lookupError ??= error;
    }
  }
  // An unidentified emulator could already be running the requested AVD.
  if (lookupError) throw lookupError;
  return undefined;
}

async function waitForAndroid(
  device: Device,
  serial: string | undefined,
  run: typeof runDeviceCommand,
  signal: AbortSignal,
): Promise<Device> {
  const { avd } = device;
  while (true) {
    signal.throwIfAborted();
    if (!serial && avd) serial = await findEmulator(avd, run, signal);
    if (serial) {
      const booted = await run('adb', [
        '-s',
        serial,
        'shell',
        'getprop',
        'sys.boot_completed',
      ]);
      signal.throwIfAborted();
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
}

export async function prepareDevice(
  device: Device,
  cancellation: AbortSignal,
  commands = tools,
  onWaiting?: () => void,
): Promise<Device> {
  const failure = new AbortController();
  const signal = AbortSignal.any([
    cancellation,
    failure.signal,
    AbortSignal.timeout(180000),
  ]);
  const run: typeof runDeviceCommand = (cmd, args) =>
    commands.run(cmd, args, signal);
  let child: ChildProcess | undefined;
  function onExit(code: number | null, reason: NodeJS.Signals | null) {
    if (code === 0) return;
    const detail = reason ?? code;
    failure.abort(
      new Error(
        t(
          `「${device.name}」の起動中にエミュレーターが異常終了しました（${detail}）。Android Studio の Device Manager で起動できるか確認してください。`,
          `Emulator "${device.name}" exited during startup (${detail}). Check that it starts in Android Studio Device Manager.`,
        ),
      ),
    );
  }
  try {
    signal.throwIfAborted();
    if (device.platform === 'iOS') {
      const boot = commands.bootSimulator(device.udid, signal);
      onWaiting?.();
      await boot;
      return { ...device, booted: true };
    }
    const { avd } = device;
    const serial = avd ? await findEmulator(avd, run, signal) : device.udid;
    if (avd && !serial) {
      signal.throwIfAborted();
      child = await commands.startEmulator(avd);
      child.once('exit', onExit);
      if (child.exitCode != null || child.signalCode != null)
        onExit(child.exitCode, child.signalCode);
    }
    onWaiting?.();
    return await waitForAndroid(device, serial, run, signal);
  } catch (error) {
    cancellation.throwIfAborted();
    failure.signal.throwIfAborted();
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
  } finally {
    child?.off('exit', onExit);
  }
}
