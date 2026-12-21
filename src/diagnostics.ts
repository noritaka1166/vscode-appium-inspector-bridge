import { release } from 'node:os';
import type * as VSCode from 'vscode';
import { normalizeServerUrl, probeServer } from './connection';
import { type DeviceReport, listDevices } from './devices';
import type { EnvironmentReport } from './environment';
import type { LogHistory } from './experience';
import { t } from './i18n';

const publicDrivers = new Set([
  'uiautomator2',
  'xcuitest',
  'espresso',
  'mac2',
  'windows',
  'safari',
  'gecko',
  'chromium',
]);
function version(input?: string) {
  return input?.match(/^\d{1,6}\.\d{1,6}(?:\.\d{1,6})?/)?.[0] ?? 'unknown';
}

// Only emit fixed categories. Redacted free text may still contain paths or personal data.
function errors(log: string) {
  const entries: string[] = [];
  for (const line of log.split('\n')) {
    const code =
      /\b(EADDRINUSE|ECONNREFUSED|ECONNRESET|ENOENT|EACCES|ETIMEDOUT|ENOTFOUND|EPIPE)\b/i.exec(
        line,
      );
    if (code) entries.push(code[1].toUpperCase());
    else if (/timeout|timed out|タイムアウト/i.test(line))
      entries.push('Timeout');
    else if (/\berror\b|エラー|失敗/i.test(line)) entries.push('Error');
  }
  return (
    entries
      .slice(-20)
      .map((entry) => `- ${entry}`)
      .join('\n') || '- No matching entries'
  );
}

function deviceSummary(report: DeviceReport) {
  const android = report.devices.filter(
    (d) => d.platform === 'Android' && !d.avd,
  );
  const emulators = android.filter((d) =>
    d.udid.startsWith('emulator-'),
  ).length;
  const ios = report.devices.filter((d) => d.platform === 'iOS');
  const booted = ios.filter((d) => d.booted).length;
  const androidFailure =
    report.issue === 'checkSdk' ? 'adb unavailable' : 'check failed';
  const authorized = report.issue === 'authorizeDevice' ? 'yes' : 'no';
  const androidState = report.androidFailed
    ? androidFailure
    : `connected: ${android.length} (emulators: ${emulators}); offline: ${report.offline ?? 0}; unauthorized: ${authorized}`;
  const simulators = report.iosFailed
    ? 'check failed'
    : `${booted} booted of ${ios.length} available`;
  const iosState =
    process.platform === 'darwin' ? simulators : 'not supported on this OS';
  return `- Android: ${androidState}\n- iOS simulators: ${iosState}`;
}

export function diagnosticMarkdown(data: {
  extension: string;
  vscode: string;
  environment: EnvironmentReport;
  devices: DeviceReport;
  connected: boolean | undefined;
  managed: boolean;
  log: string;
}) {
  const [appium, plugin, drivers] = data.environment.items;
  const driverList =
    drivers.drivers
      ?.map(
        ({ id, version: v }) =>
          `${publicDrivers.has(id) ? id : 'other'} ${version(v)}`,
      )
      .join(', ') ?? (drivers.status === 'warning' ? 'none' : 'unknown');
  const unavailable =
    plugin.remediation === 'installOfficial' ? 'not installed' : 'unknown';
  const reachability = data.connected ? 'reachable' : 'unreachable';
  const inspector =
    plugin.status === 'ok'
      ? `installed ${version(plugin.version)}`
      : unavailable;
  return `## Appium Inspector Bridge diagnostics

- OS (extension host): ${process.platform} release ${version(release())} (${process.arch})
- VS Code: ${version(data.vscode)}
- Appium Inspector Bridge: ${version(data.extension)}
- Node.js (extension host): ${version(process.versions.node)}
- Appium CLI: ${version(appium.version)} (check: ${appium.status})
- Managed server: ${data.managed ? 'running' : 'stopped'}
- Selected server: ${data.connected === undefined ? 'invalid URL' : reachability}
- Inspector plugin: ${inspector}
- Installed drivers: ${driverList}
${deviceSummary(data.devices)}

### Recent error log (categories only, last 20 matches)

${errors(data.log)}
`;
}

async function reachable(url: string) {
  try {
    return await probeServer(normalizeServerUrl(url));
  } catch {
    return undefined;
  }
}

export async function exportDiagnostics(
  api: typeof VSCode,
  extension: string,
  inspect: () => Promise<EnvironmentReport>,
  url: string,
  history: LogHistory,
  managed: boolean,
) {
  if (!api.workspace.isTrusted)
    throw new Error(
      t(
        '診断にはワークスペースの信頼が必要です。',
        'Trust this workspace to run diagnostics.',
      ),
    );
  const file = await api.window.showSaveDialog({
    title: t('診断レポートを保存', 'Save Diagnostic Report'),
    filters: { Markdown: ['md'] },
  });
  if (!file) return;
  const log = history.snapshot();
  const [environment, devices, connected] = await Promise.all([
    inspect(),
    listDevices(),
    reachable(url),
  ]);
  const report = diagnosticMarkdown({
    extension,
    vscode: api.version,
    environment,
    devices,
    connected,
    managed,
    log,
  });
  await api.workspace.fs.writeFile(file, Buffer.from(report, 'utf8'));
  void api.window.showInformationMessage(
    t(
      '診断レポートを保存しました。共有前に内容を確認してください。',
      'Diagnostic report saved. Review it before sharing.',
    ),
  );
}
