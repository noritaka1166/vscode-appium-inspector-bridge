import type * as VSCode from 'vscode';
import type { AppiumServerController } from './appium-server';
import {
  type ConnectionMonitor,
  normalizeServerUrl,
  probeServer,
  serverKey,
} from './connection';
import { prepareDevice } from './device-start';
import type { Device } from './devices';
import type { EnvironmentReport } from './environment';
import { SetupRequired } from './experience';
import { t } from './i18n';
import type {
  InspectorOptions,
  InspectorPanelManager,
} from './inspector-panel-manager';
import type { LocalGet } from './local-http';
import { inspectorUrl } from './official';
import { choosePort, StartupError } from './recovery';
import { openRemoteInspector } from './remote-inspector';

export function createInspectorLauncher({
  output,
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
  output: Pick<VSCode.OutputChannel, 'appendLine'>;
  vscode: Pick<typeof VSCode, 'workspace' | 'window'>;
  post: (message: unknown) => void;
  appiumServer: Pick<AppiumServerController, 'isReachable' | 'start'>;
  connectionMonitor: Pick<ConnectionMonitor, 'watch' | 'record'>;
  inspectorPanels: Pick<
    InspectorPanelManager,
    'open' | 'revealExisting' | 'switchTab'
  >;
  inspectEnvironment: (signal?: AbortSignal) => Promise<EnvironmentReport>;
  confirmDiscovery: () => Promise<boolean>;
  selectedDevice: (id: string) => Device;
  portInUse: (url: string, signal?: AbortSignal) => Promise<boolean>;
  fetch: LocalGet;
  hasView: () => boolean;
}) {
  // Only explicit selection changes the endpoint. Async operations keep their own URL.
  let currentUrl = 'http://127.0.0.1:4723';
  let pendingProfile = false;
  const lifetime = new AbortController();
  let startup: AbortController | undefined;

  function cancelStartup() {
    if (!startup) return false;
    startup.abort();
    return true;
  }

  function publishStartup() {
    post({ type: 'startupState', active: Boolean(startup) });
  }

  function dispose() {
    lifetime.abort();
    cancelStartup();
  }

  interface LaunchRequest {
    serverUrl: string;
    serverOnly: boolean;
    deviceId?: string;
    autoStart?: boolean;
  }
  let failedLaunch:
    | (LaunchRequest & { reason: StartupError['reason']; sourceAvd?: Device })
    | undefined;

  async function checkLocalPort(raw: string) {
    let url: string;
    try {
      url = serverKey(raw);
    } catch {
      return;
    }
    const reachable = await appiumServer.isReachable(url, lifetime.signal);
    if (lifetime.signal.aborted) return;
    connectionMonitor.record(url, reachable);
    const occupied = !reachable && (await portInUse(url, lifetime.signal));
    if (raw === currentUrl)
      post({
        type: 'portCheck',
        text: occupied ? new StartupError('occupied', raw).message : '',
      });
  }

  async function reconnect(serverUrl: string): Promise<void> {
    const url = serverKey(serverUrl);
    const reachable = await probeServer(url, fetch, lifetime.signal);
    if (lifetime.signal.aborted) return;
    connectionMonitor.record(url, reachable);
    if (!reachable)
      throw new Error(
        t(
          'Appium Server に接続できません。拡張管理サーバーは「起動して公式 Inspector を開く」、外部サーバーは起動元で起動後に再接続してください。',
          'Cannot connect to Appium Server. Start an extension-managed server with “Start and Open Official Inspector”; start external servers at their original source, then reconnect.',
        ),
      );
    const result = await inspectorPanels.revealExisting(url);
    if (result === 'cancelled') return;
    if (result === 'missing') await openOfficial(serverUrl);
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
    pendingProfile = !hasView();
    if (pendingProfile) connectionMonitor.watch(currentUrl);
    else post({ type: 'profileSelected', serverUrl: currentUrl });
  }

  async function retryLaunch(action: 'choosePort' | 'retryStartup') {
    const previous = failedLaunch;
    if (previous?.reason !== (action === 'choosePort' ? 'occupied' : 'timeout'))
      return;
    const url =
      action === 'choosePort'
        ? await choosePort(vscode.window, previous.serverUrl)
        : previous.serverUrl;
    if (!url || previous !== failedLaunch) return;
    if (url !== previous.serverUrl) selectServer(url);
    await launch({ ...previous, serverUrl: url }, previous.sourceAvd);
  }

  function resolveLaunchDevice(deviceId?: string, retryAvd?: Device) {
    // A refresh replaces AVD:<name> with Android:<serial>. Resolve by name on retry.
    if (retryAvd && vscode.workspace.isTrusted) return retryAvd;
    return deviceId ? selectedDevice(deviceId) : undefined;
  }

  async function startDevice(
    serverUrl: string,
    device: Device,
    signal: AbortSignal,
  ) {
    serverKey(serverUrl);
    progress(
      device.avd || (device.platform === 'iOS' && !device.booted)
        ? t('端末を起動しています…', 'Starting device…')
        : t('端末を確認しています…', 'Checking device…'),
      1,
    );
    return prepareDevice(device, signal, undefined, () => {
      progress(
        t('端末の起動完了を待っています…', 'Waiting for device startup…'),
        2,
      );
    });
  }

  function wasCancelled(signal: AbortSignal, error: unknown) {
    if (!signal.aborted || error !== signal.reason) return false;
    if (!lifetime.signal.aborted)
      post({
        type: 'notice',
        level: 'info',
        text: t('起動をキャンセルしました。', 'Startup cancelled.'),
      });
    return true;
  }

  async function launch(request: LaunchRequest, retryAvd?: Device) {
    failedLaunch = undefined;
    const { serverUrl, deviceId, serverOnly } = request;
    const selected = resolveLaunchDevice(deviceId, retryAvd);
    const sourceAvd = request.autoStart && selected?.avd ? selected : undefined;
    let device = selected;
    if (startup || lifetime.signal.aborted) return;
    const selection = currentUrl;
    startup = new AbortController();
    const { signal } = startup;
    publishStartup();
    try {
      if (request.autoStart && device) {
        device = await startDevice(serverUrl, device, signal);
        signal.throwIfAborted();
      }
      await ensureServer(serverUrl, signal, request.autoStart);
      signal.throwIfAborted();
    } catch (error) {
      if (wasCancelled(signal, error)) return;
      if (error instanceof StartupError && currentUrl === selection)
        failedLaunch = { ...request, sourceAvd, reason: error.reason };
      throw error;
    } finally {
      startup = undefined;
      publishStartup();
    }
    if (request.autoStart)
      progress(t('Inspector に接続しています…', 'Connecting to Inspector…'), 4);
    if (!serverOnly)
      return openOfficial(serverUrl, { device, autoStart: request.autoStart });
    void vscode.window.showInformationMessage(
      t('Appium Server に接続しました。', 'Connected to Appium Server.'),
    );
  }

  function progress(label: string, step?: number) {
    output.appendLine(label);
    post({ type: 'loading', active: true, label, step });
  }

  async function needsServer(serverUrl: string, signal: AbortSignal) {
    progress(
      t(
        'Appium Server への接続を確認しています…',
        'Checking Appium Server connectivity…',
      ),
    );
    const reachable = await appiumServer.isReachable(
      serverKey(serverUrl),
      signal,
    );
    signal.throwIfAborted();
    connectionMonitor.record(serverUrl, reachable);
    if (reachable) return false;
    progress(
      t('ポートの使用状況を確認しています…', 'Checking port availability…'),
    );
    const occupied =
      vscode.workspace.isTrusted && (await portInUse(serverUrl, signal));
    signal.throwIfAborted();
    if (occupied) throw new StartupError('occupied', serverUrl);
    progress(
      t('Appium の実行環境を確認しています…', 'Checking the Appium runtime…'),
    );
    const report = await inspectEnvironment(signal);
    signal.throwIfAborted();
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
    return true;
  }

  async function ensureServer(
    serverUrl: string,
    signal: AbortSignal,
    autoStart = false,
  ) {
    if (autoStart)
      progress(
        t('Appium Server を準備しています…', 'Preparing Appium Server…'),
        3,
      );
    // Allow two 15s CLI stages plus the status and port probes.
    const deadline = new AbortController();
    const checks = AbortSignal.any([signal, deadline.signal]);
    const timer = setTimeout(
      () => deadline.abort(new StartupError('timeout', serverUrl)),
      35000,
    );
    let abort!: () => void;
    const stopped = new Promise<never>((_, reject) => {
      abort = () => reject(checks.reason);
      checks.addEventListener('abort', abort, { once: true });
    });
    try {
      checks.throwIfAborted();
      if (!(await Promise.race([needsServer(serverUrl, checks), stopped])))
        return;
      checks.throwIfAborted();
    } finally {
      clearTimeout(timer);
      checks.removeEventListener('abort', abort);
    }
    progress(
      t(
        'セッション検出の設定を確認しています…',
        'Checking session discovery settings…',
      ),
    );
    const discovery = await confirmDiscovery();
    signal.throwIfAborted();
    progress(t('Appium Server を起動しています…', 'Starting Appium Server…'));
    await appiumServer.start(serverUrl, discovery, signal);
    connectionMonitor.record(serverUrl, true);
  }

  async function openOfficial(
    rawUrl: string,
    options: InspectorOptions = {},
  ): Promise<void> {
    const url = inspectorUrl(rawUrl);
    let valid: boolean;
    try {
      const response = await fetch(url, {
        signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(5000)]),
        redirect: 'error',
      });
      valid =
        response.ok && (await response.text()).includes('Appium Inspector');
    } catch {
      if (lifetime.signal.aborted) return;
      if (options.tunnel)
        throw new Error(
          t(
            'リモートの Inspector に接続できません。SSH とプラグインの状態を確認してください。',
            'Cannot reach remote Inspector. Check SSH and the remote plugin.',
          ),
        );
      throw new Error(
        t(
          'Appium に接続できません。「起動して公式 Inspector を開く」を押すか、Server URL を確認してください。',
          'Cannot connect to Appium. Start it with “Start and Open Official Inspector” or check the Server URL.',
        ),
      );
    }
    if (lifetime.signal.aborted) return;
    if (options.tunnel && !valid)
      throw new Error(
        t(
          'リモートの Inspector プラグインを有効にしてください。',
          'Enable the Inspector plugin on the remote Appium server.',
        ),
      );
    if (!valid) {
      throw new SetupRequired(
        t(
          '公式 Inspector が有効になっていません。初回セットアップでプラグインを導入し、Server を --use-plugins=inspector 付きで再起動してください。外部で起動した Server はそのターミナルで停止してください。',
          'Official Inspector is not enabled. Install the plugin in Initial Setup, then restart the server with --use-plugins=inspector. Stop externally started servers in their original terminal.',
        ),
      );
    }
    const normalizedServerUrl = normalizeServerUrl(rawUrl);
    await inspectorPanels.open(url, normalizedServerUrl, options);
  }

  function watch(serverUrl: string) {
    if (currentUrl !== serverUrl) failedLaunch = undefined;
    currentUrl = serverUrl;
    connectionMonitor.watch(currentUrl);
  }

  function refreshMonitor(serverUrl: string) {
    if (serverUrl === currentUrl) connectionMonitor.watch(currentUrl);
  }

  function replay() {
    publishStartup();
    if (pendingProfile) {
      post({ type: 'profileSelected', serverUrl: currentUrl });
      pendingProfile = false;
    } else post({ type: 'restoreServer' });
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
    get failedLaunch() {
      return failedLaunch;
    },
    watch,
    cancelStartup,
    dispose,
    replay,
    changePort,
    checkLocalPort,
    startOfficial,
    selectServer,
    retryLaunch,
    launch: (request: LaunchRequest) => launch(request),
    reconnect,
    openRemote: () =>
      openRemoteInspector(vscode, lifetime.signal, openOfficial),
    async restoreTab(
      serverUrl: string,
      restore: NonNullable<InspectorOptions['restore']>,
    ) {
      if (!(await probeServer(serverUrl, fetch, lifetime.signal)))
        throw new Error('Appium offline');
      if (restore.active()) await openOfficial(serverUrl, { restore });
    },
    openTab(serverUrl: string, options?: InspectorOptions) {
      refreshMonitor(serverUrl);
      return openOfficial(serverUrl, options);
    },
    switchTab: () => inspectorPanels.switchTab(),
  };
}
