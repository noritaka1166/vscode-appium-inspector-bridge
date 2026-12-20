import type * as VSCode from 'vscode';
import type { AppiumServerController } from './appium-server';
import {
  type ConnectionMonitor,
  normalizeServerUrl,
  probeServer,
  serverKey,
} from './connection';
import type { Device } from './devices';
import type { EnvironmentReport } from './environment';
import { SetupRequired } from './experience';
import { t } from './i18n';
import type {
  InspectorOptions,
  InspectorPanelManager,
} from './inspector-panel-manager';
import { inspectorUrl } from './official';
import { choosePort, StartupError } from './recovery';

export function createInspectorLauncher({
  vscode,
  post,
  appiumServer,
  connectionMonitor,
  inspectorPanels,
  inspectEnvironment,
  confirmDiscovery,
  selectedDevice,
  portInUse,
  fetch,
  hasView,
}: {
  vscode: Pick<typeof VSCode, 'workspace' | 'window'>;
  post: (message: unknown) => void;
  appiumServer: Pick<AppiumServerController, 'isReachable' | 'start'>;
  connectionMonitor: Pick<ConnectionMonitor, 'watch'>;
  inspectorPanels: Pick<
    InspectorPanelManager,
    'open' | 'revealExisting' | 'switchTab'
  >;
  inspectEnvironment: () => Promise<EnvironmentReport>;
  confirmDiscovery: () => Promise<boolean>;
  selectedDevice: (id: string) => Device;
  portInUse: (url: string) => Promise<boolean>;
  fetch: typeof globalThis.fetch;
  hasView: () => boolean;
}) {
  let officialServer = 'http://127.0.0.1:4723';
  let currentUrl = officialServer;
  let pendingProfile: string | undefined;
  interface LaunchRequest {
    serverUrl: string;
    serverOnly: boolean;
    deviceId?: string;
  }
  let failedLaunch:
    | (LaunchRequest & { reason: StartupError['reason'] })
    | undefined;

  async function checkLocalPort(raw: string) {
    let url: string;
    try {
      url = serverKey(raw);
    } catch {
      return;
    }
    const occupied =
      !(await appiumServer.isReachable(url)) && (await portInUse(url));
    if (raw === currentUrl)
      post({
        type: 'portCheck',
        text: occupied ? new StartupError('occupied', raw).message : '',
      });
  }

  async function reconnect(serverUrl: string): Promise<void> {
    const url = serverKey(serverUrl);
    connectionMonitor.watch(url);
    if (!(await probeServer(url, fetch)))
      throw new Error(
        t(
          'Appium Server に接続できません。拡張管理サーバーは「起動して公式 Inspector を開く」、外部サーバーは起動元で起動後に再接続してください。',
          'Cannot connect to Appium Server. Start an extension-managed server with “Start and Open Official Inspector”; start external servers at their original source, then reconnect.',
        ),
      );
    const result = await inspectorPanels.revealExisting(url);
    if (result === 'cancelled') return;
    if (result === 'missing') await openOfficial(serverUrl);
    else officialServer = serverUrl;
    post({
      type: 'notice',
      level: 'success',
      text: t(
        'サーバーへの接続を確認しました。セッションは自動復元しません。',
        'Server connection verified. Sessions are not restored automatically.',
      ),
    });
  }

  async function startOfficial(
    serverUrl: string,
    device?: Device,
  ): Promise<void> {
    return launch({ serverUrl, deviceId: device?.id, serverOnly: false });
  }

  function selectServer(serverUrl: string) {
    failedLaunch = undefined;
    currentUrl = serverUrl;
    officialServer = serverUrl;
    if (!hasView()) {
      pendingProfile = serverUrl;
      connectionMonitor.watch(serverUrl);
    } else post({ type: 'profileSelected', serverUrl });
  }

  async function retryLaunch(action: 'choosePort' | 'retryStartup') {
    const previous = failedLaunch;
    if (
      !previous ||
      previous.reason !== (action === 'choosePort' ? 'occupied' : 'timeout')
    )
      return;
    const url =
      action === 'choosePort'
        ? await choosePort(vscode.window, previous.serverUrl)
        : previous.serverUrl;
    if (!url || previous !== failedLaunch) return;
    if (url !== previous.serverUrl) selectServer(url);
    await launch({ ...previous, serverUrl: url });
  }

  async function launch(request: LaunchRequest) {
    failedLaunch = undefined;
    const { serverUrl, deviceId, serverOnly } = request;
    const device = deviceId ? selectedDevice(deviceId) : undefined;
    try {
      await ensureServer(serverUrl);
    } catch (error) {
      if (error instanceof StartupError)
        failedLaunch = { ...request, reason: error.reason };
      throw error;
    }
    if (!serverOnly) return openOfficial(serverUrl, { device });
    connectionMonitor.watch(serverUrl);
    void vscode.window.showInformationMessage(
      t('Appium Server に接続しました。', 'Connected to Appium Server.'),
    );
  }

  async function ensureServer(serverUrl: string) {
    connectionMonitor.watch(serverUrl);
    if (await appiumServer.isReachable(serverKey(serverUrl))) return;
    if (vscode.workspace.isTrusted && (await portInUse(serverUrl)))
      throw new StartupError('occupied', serverUrl);
    const report = await inspectEnvironment();
    if (!report.canStart) {
      const problem = report.items.find(
        (item) => item.status === 'error' && item.remediation,
      );
      const fix = problem?.remediation;
      throw new SetupRequired(
        problem
          ? `${problem.name}: ${problem.detail}`
          : t(
              '起動前チェックで問題が見つかりました。環境チェック結果の対処方法を確認してください。',
              'Preflight found an issue. Review the Environment Check results for next steps.',
            ),
        fix === 'installAppium' || fix === 'installOfficial' ? fix : undefined,
      );
    }
    post({
      type: 'loading',
      active: true,
      label: t('Appium Server を起動しています…', 'Starting Appium Server…'),
    });
    await appiumServer.start(serverUrl, await confirmDiscovery());
  }

  async function openOfficial(
    rawUrl: string,
    options: InspectorOptions = {},
  ): Promise<void> {
    const url = inspectorUrl(rawUrl);
    let response: Response;
    try {
      response = await fetch(url, {
        signal: AbortSignal.timeout(5000),
        redirect: 'error',
      });
    } catch {
      throw new Error(
        t(
          'Appium に接続できません。「起動して公式 Inspector を開く」を押すか、Server URL を確認してください。',
          'Cannot connect to Appium. Start it with “Start and Open Official Inspector” or check the Server URL.',
        ),
      );
    }
    if (!response.ok || !(await response.text()).includes('Appium Inspector')) {
      throw new SetupRequired(
        t(
          '公式 Inspector が有効になっていません。初回セットアップでプラグインを導入し、Server を --use-plugins=inspector 付きで再起動してください。外部で起動した Server はそのターミナルで停止してください。',
          'Official Inspector is not enabled. Install the plugin in Initial Setup, then restart the server with --use-plugins=inspector. Stop externally started servers in their original terminal.',
        ),
      );
    }
    officialServer = rawUrl;
    const normalizedServerUrl = normalizeServerUrl(rawUrl);
    await inspectorPanels.open(url, normalizedServerUrl, options);
  }

  function watch(serverUrl: string) {
    if (currentUrl !== serverUrl) failedLaunch = undefined;
    currentUrl = serverUrl;
    connectionMonitor.watch(serverUrl);
  }

  function rememberServer(url: string) {
    officialServer = url;
  }

  function replay() {
    if (pendingProfile) {
      post({ type: 'profileSelected', serverUrl: pendingProfile });
      pendingProfile = undefined;
    }
  }

  async function changePort() {
    const original = currentUrl;
    const url = await choosePort(vscode.window, original, false);
    if (url && original === currentUrl) selectServer(url);
  }

  return {
    get currentUrl() {
      return currentUrl;
    },
    get officialServer() {
      return officialServer;
    },
    get failedLaunch() {
      return failedLaunch;
    },
    watch,
    rememberServer,
    replay,
    changePort,
    checkLocalPort,
    startOfficial,
    selectServer,
    retryLaunch,
    launch,
    reconnect,
    openTab(serverUrl: string, options?: InspectorOptions) {
      connectionMonitor.watch(serverUrl);
      return openOfficial(serverUrl, options);
    },
    switchTab: () => inspectorPanels.switchTab(),
  };
}
