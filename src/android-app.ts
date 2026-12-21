import type { Device, DeviceRunner } from './devices';
import { t } from './i18n';

export interface AndroidApp {
  appPackage: string;
  appActivity: string;
}

// Match foreground records only. History and task lists may contain unrelated apps.
export function parseForegroundApp(output: string): AndroidApp | undefined {
  const lines = output.split(/\r?\n/).map((line) => line.trim());
  for (const marker of [
    'mCurrentFocus',
    'topResumedActivity',
    'mResumedActivity',
    'ResumedActivity',
    'mFocusedApp',
  ]) {
    const app = findComponent(lines, marker);
    if (app) return app;
  }
  return undefined;
}

function findComponent(lines: string[], marker: string) {
  for (const line of lines) {
    if (!line.startsWith(marker)) continue;
    const record = line.slice(marker.length).trimStart();
    if (!record.startsWith('=') && !record.startsWith(':')) continue;
    const app = parseComponent(record.slice(1).trim());
    if (app) return app;
  }
  return undefined;
}

function parseComponent(record: string) {
  for (const token of record.split(/\s+/)) {
    const component =
      /^([a-zA-Z]\w*(?:\.[a-zA-Z]\w*)*)\/(\.?[a-zA-Z_$][\w$]*(?:\.[a-zA-Z_$][\w$]*)*)(?=\}|$)/.exec(
        token,
      );
    if (!component) continue;
    const [, appPackage, activity] = component;
    return {
      appPackage,
      appActivity: activity.startsWith('.') ? appPackage + activity : activity,
    };
  }
  return undefined;
}

export async function readForegroundApp(
  device: Device,
  run: DeviceRunner,
): Promise<AndroidApp> {
  if (device.platform !== 'Android' || device.avd)
    throw new Error(
      t('Android 端末を選択してください。', 'Select an Android device.'),
    );
  for (const args of [
    ['window', 'windows'],
    ['activity', 'activities'],
  ]) {
    try {
      const output = await run('adb', [
        '-s',
        device.udid,
        'shell',
        'dumpsys',
        ...args,
      ]);
      const app = parseForegroundApp(output);
      if (app) return app;
    } catch {
      // Device diagnostics may include private data. Never forward them to the log.
    }
  }
  throw new Error(
    t(
      '現在のアプリを取得できません。端末の接続と USB デバッグの許可を確認し、ロックを解除して対象アプリを開いてから再試行してください。',
      'Could not detect the current app. Check the connection and USB debugging authorization, unlock the device, open the target app and try again.',
    ),
  );
}
