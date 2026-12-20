import type * as VSCode from 'vscode';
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
}: {
  vscode: Pick<typeof VSCode, 'workspace' | 'window' | 'env'>;
  post: (message: unknown) => void;
  clipboardEnabled: () => boolean;
  listDevices: () => Promise<DeviceReport>;
}) {
  let deviceReport: DeviceReport | undefined;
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
          '端末一覧の取得には adb / xcrun を実行します。ワークスペースを信頼してから実行してください。',
          'Trust this workspace before listing devices with adb or xcrun.',
        ),
      );
    if (!scanning) {
      scanning = scan(background).finally(() => {
        scanning = undefined;
      });
    }
    return scanning;
  }

  async function scan(background: boolean) {
    const report = await listDevices();
    if (background && JSON.stringify(report) === JSON.stringify(deviceReport))
      return;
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
    return device;
  }

  async function copyCapabilities(
    message: Extract<
      LauncherMessage,
      { type: 'deviceCapabilities' | 'copyCapabilities' }
    >,
  ): Promise<void> {
    const device = selectedDevice(message.deviceId);
    const text = capabilitiesFor(device);
    post({ type: 'capabilitiesTemplate', text, deviceId: device.id });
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
    const pick = await vscode.window.showQuickPick(
      devices.map((device) => ({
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
    if (deviceReport) publishDevices(deviceReport);
  }

  return {
    loadDevices,
    selectedDevice,
    copyCapabilities,
    selectDevice,
    help,
    replay,
  };
}
