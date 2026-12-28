import type * as VSCode from 'vscode';
import type { AndroidApp } from './android-app';
import { validateCapabilities } from './capability-validation';
import { capabilitiesFor, type Device, type DeviceReport } from './devices';
import { DeviceIssue } from './experience';
import { t } from './i18n';
import { type AndroidIssue, androidAction, androidHelp } from './recovery';
import type { LauncherMessage } from './webview-protocol';

export function createDeviceController({
  vscode,
  post,
  clipboardEnabled,
  listDevices,
  detectForegroundApp,
}: {
  vscode: Pick<typeof VSCode, 'workspace' | 'window' | 'env'>;
  post: (message: unknown) => void;
  clipboardEnabled: () => boolean;
  listDevices: () => Promise<DeviceReport>;
  detectForegroundApp: (device: Device) => Promise<AndroidApp>;
}) {
  let deviceReport: DeviceReport | undefined;
  let detected:
    | { deviceId: string; runningAvd?: string; app?: AndroidApp }
    | undefined;
  let scanning: Promise<void> | undefined;

  function publishDevices(report: DeviceReport) {
    post({
      type: 'devices',
      report,
      action: report.issue ? androidAction(report.issue) : undefined,
      warning: report.issue ? new DeviceIssue(report.issue).message : undefined,
    });
  }

  async function loadDevices(background = false): Promise<void> {
    if (!vscode.workspace.isTrusted)
      throw new Error(
        t(
          '端末一覧の取得には adb / emulator / xcrun を実行します。ワークスペースを信頼してから実行してください。',
          'Trust this workspace before listing devices with adb, emulator or xcrun.',
        ),
      );
    scanning ??= scan(background).finally(() => {
      scanning = undefined;
    });
    return scanning;
  }

  async function scan(background: boolean) {
    const report = await listDevices();
    if (background && JSON.stringify(report) === JSON.stringify(deviceReport))
      return;
    if (
      detected &&
      !report.devices.some(
        (device) =>
          device.id === detected?.deviceId &&
          device.runningAvd === detected?.runningAvd,
      )
    )
      detected = undefined;
    deviceReport = report;
    publishDevices(deviceReport);
  }

  function selectedDevice(deviceId: string): Device {
    const device = deviceReport?.devices.find((item) => item.id === deviceId);
    if (!vscode.workspace.isTrusted || !device)
      throw new Error(
        t(
          '端末一覧を更新し、端末を選択してください。',
          'Refresh the device list and select a device.',
        ),
      );
    return detected?.deviceId === deviceId && detected.app
      ? { ...device, foregroundApp: detected.app }
      : device;
  }

  function preview(device: Device) {
    const text = capabilitiesFor(device);
    post({
      type: 'capabilitiesTemplate',
      validation: validateCapabilities(text),
      text,
      deviceId: device.id,
      hasApp: Boolean(device.foregroundApp),
    });
    return text;
  }

  async function detectApp(deviceId: string) {
    const device = selectedDevice(deviceId);
    if (device.platform !== 'Android' || device.avd)
      throw new Error(
        t('Android 端末を選択してください。', 'Select an Android device.'),
      );
    const request = { deviceId, runningAvd: device.runningAvd };
    detected = request;
    if (device.foregroundApp) preview(selectedDevice(deviceId));
    const app = await detectForegroundApp(device);
    if (detected !== request) return;
    const current = selectedDevice(deviceId);
    detected = { ...request, app };
    preview({ ...current, foregroundApp: app });
  }

  async function copyCapabilities(
    message: Extract<
      LauncherMessage,
      { type: 'deviceCapabilities' | 'copyCapabilities' }
    >,
  ): Promise<void> {
    if (message.type === 'deviceCapabilities') detected = undefined;
    const text = preview(selectedDevice(message.deviceId));
    if (message.type === 'copyCapabilities' && clipboardEnabled()) {
      await vscode.env.clipboard.writeText(text);
      post({ type: 'capabilitiesCopied' });
      post({
        type: 'notice',
        level: 'success',
        text: t(
          'Capabilities をコピーしました。公式InspectorのJSON編集欄に貼り付けてください。',
          'Capabilities copied. Paste them into the JSON editor in the official Inspector.',
        ),
      });
    }
  }

  async function selectDevice() {
    await loadDevices();
    const devices = deviceReport?.devices ?? [];
    if (!devices.length && deviceReport?.issue)
      throw new DeviceIssue(deviceReport.issue);
    if (!devices.length)
      throw new Error(
        t(
          '端末がありません。USB 接続やエミュレーターを確認してください。',
          'No devices found. Check USB connections and emulators.',
        ),
      );
    const ready = (device: Device) =>
      device.platform === 'Android' ? !device.avd : device.booted === true;
    const pick = await vscode.window.showQuickPick(
      [...devices]
        .sort((a, b) => Number(ready(b)) - Number(ready(a)))
        .map((device) => ({
          label: device.name,
          description: `${device.platform} · ${device.state}`,
          detail: device.udid,
          id: device.id,
        })),
      { title: t('端末を選択', 'Select Device') },
    );

    return pick ? selectedDevice(pick.id) : undefined;
  }

  async function help(issue: AndroidIssue) {
    if (await androidHelp(vscode.window, issue)) await loadDevices();
  }

  function replay() {
    detected = undefined;
    if (deviceReport) publishDevices(deviceReport);
  }

  return {
    loadDevices,
    detectApp,
    selectedDevice,
    copyCapabilities,
    selectDevice,
    help,
    replay,
  };
}
