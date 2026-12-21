import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { env, platform as nodePlatform } from 'node:process';
import { type AndroidApp, readForegroundApp } from './android-app';
import { t } from './i18n';
import type { AndroidIssue } from './recovery';

export interface Device {
  id: string;
  platform: 'Android' | 'iOS';
  udid: string;
  name: string;
  state: string;
  booted?: boolean;
  osVersion?: string;
  avd?: string;
  runningAvd?: string;
  foregroundApp?: AndroidApp;
}
export interface DeviceReport {
  devices: Device[];
  notes: string[];
  issue?: AndroidIssue;
  offline?: number;
  androidFailed?: boolean;
  iosFailed?: boolean;
}
export type DeviceRunner = (
  command: string,
  args: string[],
  signal?: AbortSignal,
) => Promise<string>;

export const runDeviceCommand: DeviceRunner = (command, args, signal) =>
  new Promise((resolve, reject) => {
    const run = (file: string, fallback?: string): void => {
      execFile(
        file,
        args,
        {
          signal,
          timeout: 15_000,
          maxBuffer: 4 * 1024 * 1024,
          encoding: 'utf8',
        },
        (error, stdout, stderr) => {
          if (!error) {
            resolve(stdout);
            return;
          }
          if ((error as { code?: string }).code === 'ENOENT' && fallback) {
            run(fallback);
            return;
          }
          if (command === 'adb' && error.code === 'ENOENT') {
            reject(error);
            return;
          }
          reject(
            new Error(
              error.killed
                ? t(
                    `${command}: 確認が15秒でタイムアウトしました。`,
                    `${command}: check timed out after 15 seconds.`,
                  )
                : `${command}: ${String(stderr || error.message).slice(0, 1000)}`,
            ),
          );
        },
      );
    };
    const sdk = env.ANDROID_HOME || env.ANDROID_SDK_ROOT;
    let fallbackPath: string | undefined;
    if (command === 'adb' && sdk) {
      const executable = nodePlatform === 'win32' ? 'adb.exe' : 'adb';
      fallbackPath = join(sdk, 'platform-tools', executable);
    }
    if (command === 'emulator') fallbackPath = emulatorPath();
    run(command, fallbackPath);
  });

export function emulatorPath() {
  const sdk = env.ANDROID_HOME || env.ANDROID_SDK_ROOT;
  return sdk
    ? join(
        sdk,
        'emulator',
        nodePlatform === 'win32' ? 'emulator.exe' : 'emulator',
      )
    : undefined;
}

export function parseAndroid(output: string): DeviceReport {
  const devices: Device[] = [],
    notes: string[] = [];
  let unauthorized = false;
  if (!output.includes('List of devices attached'))
    throw new Error(
      t(
        'adb の端末一覧形式を読み取れませんでした。',
        'Could not parse the adb device list.',
      ),
    );
  let offline = 0;
  for (const line of output.split(/\r?\n/)) {
    const match =
      /^(\S+)\s+(device|offline|unauthorized|no permissions)(?:\s|$)(.*)/.exec(
        line.trim(),
      );
    if (!match) continue;
    const [, udid, state, properties] = match;
    if (state !== 'device') {
      let guidance = t(
        'USBアクセス権を確認してください。',
        'Check USB access permissions.',
      );
      if (state === 'unauthorized') {
        unauthorized = true;
        guidance = t(
          '端末のUSBデバッグ許可を確認してください。',
          'Allow USB debugging on the device.',
        );
      } else if (state === 'offline') {
        offline++;
        guidance = t(
          '端末の接続・起動状態を確認してください。',
          'Check the device connection and boot state.',
        );
      }
      notes.push(
        t(`${udid}: ${state}。${guidance}`, `${udid}: ${state}. ${guidance}`),
      );
      continue;
    }
    const model = /(?:^|\s)model:(\S+)/
      .exec(properties)?.[1]
      .replaceAll('_', ' ');
    devices.push({
      id: `Android:${udid}`,
      platform: 'Android',
      udid,
      name: model || udid,
      state: udid.startsWith('emulator-')
        ? t('エミュレーター・接続中', 'Emulator · connected')
        : t('端末・接続中', 'Device · connected'),
    });
  }
  return {
    devices,
    notes,
    offline,
    ...(unauthorized ? { issue: 'authorizeDevice' as const } : {}),
  };
}

const simulatorFormatError = (): Error =>
  new Error(
    t(
      'simctl の端末一覧形式を読み取れませんでした。',
      'Could not parse the simctl device list.',
    ),
  );

function simulatorRuntimeName(runtime: string): string | undefined {
  return runtime.includes('.iOS-')
    ? runtime.split('.iOS-')[1].replaceAll('-', '.')
    : undefined;
}

function simulatorState(state: string): string {
  if (state === 'Booted') return t('起動中', 'Booted');
  if (state === 'Shutdown') return t('停止中', 'Shutdown');
  return state;
}

function parseSimulatorEntry(
  entry: unknown,
  runtime: string,
): Device | undefined {
  if (
    !entry ||
    typeof entry !== 'object' ||
    !('isAvailable' in entry) ||
    entry.isAvailable !== true
  )
    return undefined;
  if (
    !('udid' in entry) ||
    !('name' in entry) ||
    !('state' in entry) ||
    typeof entry.udid !== 'string' ||
    typeof entry.name !== 'string' ||
    typeof entry.state !== 'string'
  ) {
    throw new Error(
      t(
        'シミュレーターの情報が不正です。',
        'Simulator information is invalid.',
      ),
    );
  }
  return {
    id: `iOS:${entry.udid}`,
    platform: 'iOS',
    udid: entry.udid,
    name: entry.name,
    osVersion: runtime,
    booted: entry.state === 'Booted',
    state: t(
      `${runtime}・${simulatorState(entry.state)}`,
      `${runtime} · ${simulatorState(entry.state)}`,
    ),
  };
}

export function parseSimulators(output: string): DeviceReport {
  const value = JSON.parse(output);
  if (
    !value?.devices ||
    typeof value.devices !== 'object' ||
    Array.isArray(value.devices)
  )
    throw simulatorFormatError();
  const devices: Device[] = [];
  for (const [runtime, entries] of Object.entries(value.devices)) {
    const runtimeName = simulatorRuntimeName(runtime);
    if (!runtimeName) continue;
    if (!Array.isArray(entries)) throw simulatorFormatError();
    for (const entry of entries) {
      const device = parseSimulatorEntry(entry, runtimeName);
      if (device) devices.push(device);
    }
  }
  return { devices, notes: [] };
}

const releases: Record<string, string> = {
  26: '8.0',
  27: '8.1',
  28: '9',
  29: '10',
  30: '11',
  31: '12',
  32: '12L',
  33: '13',
  34: '14',
  35: '15',
  36: '16',
  37: '17',
};

export function avdVersion(ini: string) {
  const api = /^target=android-(\d+)(?:\.\d+)?\s*$/m.exec(ini)?.[1];
  return api ? (releases[api] ?? `API ${api}`) : undefined;
}

async function androidVersion(device: Device, run: DeviceRunner) {
  try {
    if (device.avd) {
      const home =
        env.ANDROID_AVD_HOME ||
        join(
          env.ANDROID_USER_HOME ||
            env.ANDROID_EMULATOR_HOME ||
            join(homedir(), '.android'),
          'avd',
        );
      return avdVersion(
        await readFile(join(home, `${device.avd}.ini`), 'utf8'),
      );
    }
    const release = (
      await run('adb', [
        '-s',
        device.udid,
        'shell',
        'getprop',
        'ro.build.version.release',
      ])
    ).trim();
    return /^\d+(?:\.\d+)*[A-Za-z]?$/.test(release) ? release : undefined;
  } catch {
    return undefined;
  }
}

async function addVirtualDevices(report: DeviceReport, run: DeviceRunner) {
  let output: string;
  try {
    output = await run('emulator', ['-list-avds']);
  } catch {
    // The emulator SDK package is optional for physical devices.
    return;
  }
  const names = new Set(
    output
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((name) => /^[\w.-]+$/.test(name)),
  );
  if (!names.size) return;
  let uncertain = report.androidFailed || Boolean(report.offline);
  await Promise.all(
    report.devices
      .filter((d) => /^emulator-\d+$/.test(d.udid))
      .map(async (device) => {
        try {
          const result = await run('adb', [
            '-s',
            device.udid,
            'emu',
            'avd',
            'name',
          ]);
          const name = result.trim().split(/\r?\n/)[0];
          if (!name || name === 'OK' || name.startsWith('KO:'))
            uncertain = true;
          else {
            device.runningAvd = name;
            names.delete(name);
          }
        } catch {
          uncertain = true;
        }
      }),
  );
  for (const name of names) {
    report.devices.push({
      id: `AVD:${name}`,
      platform: 'Android',
      name,
      avd: name,
      udid: '',
      state: uncertain
        ? t('エミュレーター・状態不明', 'Emulator · unknown')
        : t('エミュレーター・停止中', 'Emulator · stopped'),
    });
  }
}

export async function listDevices(
  run: DeviceRunner = runDeviceCommand,
  platform = nodePlatform,
): Promise<DeviceReport> {
  const android = async (): Promise<DeviceReport> => {
    try {
      return parseAndroid(await run('adb', ['devices', '-l']));
    } catch (error) {
      return {
        devices: [],
        androidFailed: true,
        issue:
          (error as NodeJS.ErrnoException)?.code === 'ENOENT'
            ? 'checkSdk'
            : undefined,
        notes: [
          t(
            `Android一覧を取得できません。Android SDK Platform-Toolsを導入し、PATHまたはANDROID_HOMEを確認してください。\n${String(error)}`,
            `Could not list Android devices. Install Android SDK Platform-Tools and check PATH or ANDROID_HOME.\n${String(error)}`,
          ),
        ],
      };
    }
  };
  const ios = async (): Promise<DeviceReport> => {
    if (platform !== 'darwin')
      return {
        devices: [],
        notes: [
          t(
            'iOSシミュレーターの一覧はmacOSのみ対応しています。',
            'iOS simulator listing is supported on macOS only.',
          ),
        ],
      };
    try {
      return parseSimulators(
        await run('xcrun', [
          'simctl',
          'list',
          'devices',
          'available',
          '--json',
        ]),
      );
    } catch (error) {
      return {
        iosFailed: true,
        devices: [],
        notes: [
          t(
            `iOS一覧を取得できません。Xcode・Simulatorランタイムと、xcode-select -p の選択先を確認してください。\n${String(error)}`,
            `Could not list iOS simulators. Check Xcode, Simulator runtimes, and xcode-select -p.\n${String(error)}`,
          ),
        ],
      };
    }
  };
  const reports = await Promise.all([android(), ios()]);
  await addVirtualDevices(reports[0], run);
  await Promise.all(
    reports[0].devices.map(async (device) => {
      device.osVersion = await androidVersion(device, run);
    }),
  );
  return {
    issue: reports[0].issue,
    offline: reports[0].offline,
    androidFailed: reports[0].androidFailed,
    iosFailed: reports[1].iosFailed,
    devices: reports.flatMap((r) => r.devices),
    notes: reports.flatMap((r) => r.notes),
  };
}

export function detectForegroundApp(device: Device) {
  return readForegroundApp(device, runDeviceCommand);
}

export function deviceCapabilities(device: Device) {
  return {
    platformName: device.platform,
    'appium:automationName':
      device.platform === 'Android' ? 'UiAutomator2' : 'XCUITest',
    ...(device.avd
      ? { 'appium:avd': device.avd }
      : { 'appium:udid': device.udid }),
    'appium:deviceName': device.name,
    ...(device.platform === 'Android' && device.foregroundApp
      ? {
          'appium:appPackage': device.foregroundApp.appPackage,
          'appium:appActivity': device.foregroundApp.appActivity,
        }
      : {}),
  };
}

export function capabilitiesFor(device: Device): string {
  return JSON.stringify(deviceCapabilities(device), null, 2);
}
