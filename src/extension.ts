import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import * as vscode from 'vscode';
import { AppiumServerController } from './appium-server';
import { runLoggedCommand } from './command-runner';
import {
  ConnectionMonitor,
  normalizeServerUrl,
  probeServer,
  serverKey,
} from './connection';
import {
  capabilitiesFor,
  type Device,
  type DeviceReport,
  listDevices,
} from './devices';
import {
  type AppiumRuntime,
  checkEnvironment,
  createAppiumRunner,
  type EnvironmentReport,
  resolveAppiumExecutable,
  resolveNpmExecutable,
  resolveWorkspaceAppiumExecutable,
} from './environment';
import {
  DeviceIssue,
  LogHistory,
  recoveryActions,
  runSetup,
  SetupRequired,
  showStatus,
} from './experience';
import { setLanguage, t } from './i18n';
import {
  type InspectorOptions,
  InspectorPanelManager,
} from './inspector-panel-manager';
import { startInspectorProxy } from './inspector-proxy';
import { LauncherController } from './launcher-controller';
import { redactLogLine } from './log-redaction';
import { inspectorUrl, launcherHtml, officialHtml } from './official';
import {
  androidAction,
  androidHelp,
  choosePort,
  portInUse,
  StartupError,
} from './recovery';
import { chooseServerProfile } from './server-profiles';
import {
  listRunningSessions,
  SessionDiscoveryError,
  type SessionReport,
} from './sessions';
import { InspectorSettingsStore } from './settings';
import { type LauncherMessage, parseLauncherMessage } from './webview-protocol';

let output: Pick<
  vscode.OutputChannel,
  'show' | 'append' | 'appendLine' | 'dispose'
>;
const views = new Set<vscode.Webview>();
let officialServer = 'http://127.0.0.1:4723';
let extensionUri: vscode.Uri;
let environmentReport: EnvironmentReport | undefined;
let connectionMonitor: ConnectionMonitor;
let appiumServer: AppiumServerController;
let deviceReport: DeviceReport | undefined;
let sessionReport: SessionReport | undefined;
let sessionRequest = 0;
let displayLanguage = 'ja';
let launcherController: LauncherController;
let inspectorPanels: InspectorPanelManager;
let settings: InspectorSettingsStore;
let statusBar: vscode.StatusBarItem | undefined;
let history: LogHistory;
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
let sidebar: vscode.WebviewView | undefined;

async function resolveAppiumRuntime(): Promise<AppiumRuntime> {
  if (vscode.workspace.isTrusted) {
    const folders = vscode.workspace.workspaceFolders ?? [];
    const activeUri = vscode.window.activeTextEditor?.document.uri;
    const active = activeUri
      ? vscode.workspace.getWorkspaceFolder(activeUri)
      : undefined;
    const ordered = active
      ? [active, ...folders.filter((folder) => folder !== active)]
      : folders;
    for (const folder of ordered) {
      const executable = await resolveWorkspaceAppiumExecutable(
        folder.uri.fsPath,
      );
      if (executable)
        return {
          executable,
          cwd: folder.uri.fsPath,
          source: 'workspace',
        };
    }
  }
  return { executable: await resolveAppiumExecutable(), source: 'path' };
}

const discoveryKey = 'appiumInspectorBridge.sessionDiscovery.enabled';
const discoveryConsent = 'sessionDiscovery.explained.v1';
let globalState: vscode.Memento;

function discoveryEnabled(): boolean {
  return (
    vscode.workspace
      .getConfiguration('appiumInspectorBridge')
      .get<boolean>('sessionDiscovery.enabled', false) === true
  );
}

function showDiscoveryState(): void {
  const enabled = discoveryEnabled();
  const active = appiumServer.sessionDiscovery;
  const state = (value: boolean) =>
    value ? t('有効', 'On') : t('無効', 'Off');
  const status =
    active === undefined
      ? t(
          `拡張管理のセッション検出（次回起動）: ${state(enabled)}`,
          `Managed session discovery (next start): ${state(enabled)}`,
        )
      : t(
          `拡張管理のセッション検出: ${state(active)}`,
          `Managed session discovery: ${state(active)}`,
        );
  const restart =
    active !== undefined && active !== enabled
      ? t(
          `設定は${state(enabled)}です。セッションを終了し、Serverを停止して再起動してください。`,
          `Setting: ${state(enabled)}. End sessions, then stop and restart the server.`,
        )
      : '';
  post({ type: 'discovery', status, restart });
}

async function confirmDiscovery(): Promise<boolean> {
  if (!discoveryEnabled()) return false;
  if (globalState.get<boolean>(discoveryConsent)) return true;
  const accept = t('有効にして起動', 'Start with Discovery');
  const choice = await vscode.window.showWarningMessage(
    t('セッション検出を有効にしますか？', 'Enable session discovery?'),
    {
      modal: true,
      detail: t(
        '起動中セッションの一覧取得とAttachに使います。同じコンピューター上の他のクライアントもセッションIDや端末情報を取得できます。',
        'Listing sessions lets you choose one to attach to. Other clients on this computer can also read session IDs and device metadata.',
      ),
    },
    accept,
  );
  if (choice !== accept)
    throw new Error(
      t('Serverの起動をキャンセルしました。', 'Server startup cancelled.'),
    );
  await globalState.update(discoveryConsent, true);
  return discoveryEnabled();
}

function storagePolicy() {
  const config = vscode.workspace.getConfiguration(
    'appiumInspectorBridge.storage',
  );
  return {
    temporary: config.get<boolean>('temporaryMode', false),
    capabilities: config.get<boolean>('persistCapabilities', true),
  };
}

function showStorageState(): void {
  const { temporary, capabilities } = storagePolicy();
  let text: string;
  if (temporary)
    text = t(
      '一時利用中です。Inspector設定の読み込み・保存は行いません。',
      'Temporary mode. Inspector settings are not loaded or saved.',
    );
  else if (capabilities)
    text = t(
      '接続先ごとにInspector設定とCapabilitiesを保存します。',
      'Inspector settings and capabilities are saved per URL.',
    );
  else
    text = t(
      'Capabilitiesを除くInspector設定を保存します。',
      'Inspector settings are saved except for capabilities.',
    );
  post({ type: 'storageState', text });
}

async function clearInspectorSettings(rawUrl?: string): Promise<void> {
  const url = rawUrl === undefined ? undefined : normalizeServerUrl(rawUrl);
  if (!url && !settings.canClearAll)
    throw new Error(
      t(
        '一括削除にはVS Codeの更新が必要です。接続先ごとの削除も利用できます。',
        'Update VS Code to delete all data or delete one URL at a time.',
      ),
    );
  const confirm = t('削除する', 'Delete');
  const title = url
    ? t(
        `${url} のInspector保存データを削除しますか？`,
        `Delete saved Inspector data for ${url}?`,
      )
    : t(
        '全接続先のInspector保存データを削除しますか？',
        'Delete saved Inspector data for all servers?',
      );
  const choice = await vscode.window.showWarningMessage(
    title,
    {
      modal: true,
      detail: t(
        'Capabilities、ジェスチャー、接続設定、表示設定を削除します。元に戻せません。接続先プロファイルと実行中のセッションは残ります。対象のタブでは保存を停止します。',
        'Deletes capability sets, gestures, connection settings and preferences permanently. Profiles and active sessions remain. Affected open tabs will stop saving.',
      ),
    },
    confirm,
  );
  if (choice !== confirm) return;
  await settings.clear(url);
  post({
    type: 'notice',
    level: 'success',
    text: t(
      '保存データを削除しました。対象のInspectorタブを開き直してください。',
      'Saved data deleted. Reopen the affected Inspector tabs.',
    ),
  });
}

function clipboardEnabled(): boolean {
  return vscode.workspace
    .getConfiguration('appiumInspectorBridge')
    .get<boolean>('clipboard.enabled', true);
}

export function activate(context: vscode.ExtensionContext): void {
  displayLanguage = vscode.env?.language ?? 'ja';
  setLanguage(displayLanguage);
  extensionUri = context.extensionUri;
  globalState = context.globalState;
  const channel = vscode.window.createOutputChannel('Appium Inspector Bridge');
  history = new LogHistory();
  statusBar = vscode.window.createStatusBarItem?.(
    'appiumInspectorBridge.connection',
    vscode.StatusBarAlignment.Right,
    50,
  );
  if (statusBar) {
    statusBar.name = 'Appium Inspector Bridge';
    context.subscriptions.push(statusBar);
  }
  output = {
    append: (text) => channel.append(history.record(text)),
    appendLine: (text) => channel.appendLine(history.record(text)),
    show: () => channel.show(true),
    dispose: () => channel.dispose(),
  };
  settings = new InspectorSettingsStore(
    context.secrets ?? {
      get: () => Promise.resolve(undefined),
      store: () => Promise.resolve(),
    },
  );
  context.subscriptions.push(settings);
  appiumServer = new AppiumServerController(
    output,
    (message) => {
      post(message);
      if (message.type === 'server') showDiscoveryState();
    },
    resolveAppiumRuntime,
    spawn,
    async (title, detail, accept) =>
      (await vscode.window.showWarningMessage(
        title,
        { modal: true, detail },
        accept,
      )) === accept,
    fetch,
  );
  connectionMonitor = new ConnectionMonitor(
    (state) => {
      if (statusBar) showStatus(statusBar, state);
      post({ type: 'connection', ...state });
    },
    (url) => appiumServer.manages(url),
    (url, signal) => probeServer(url, fetch, signal),
  );
  inspectorPanels = new InspectorPanelManager(
    {
      vscode,
      extensionUri,
      language: displayLanguage,
      readFile,
      startProxy: startInspectorProxy,
      createHtml: officialHtml,
      post,
      onAttachResult: postAttachResult,
      storagePolicy,
      clipboardEnabled,
      onInvalidSettings: () =>
        void vscode.window.showErrorMessage(
          t(
            'Inspector の保存設定が不正、またはサイズ上限（5 MB）を超えています。初期設定で開きます。',
            'Inspector settings are invalid or exceed the 5 MB limit. Opening with defaults.',
          ),
        ),
      onClipboardError: () =>
        void vscode.window.showErrorMessage(
          t(
            'クリップボードを操作できませんでした。',
            'Could not access the clipboard.',
          ),
        ),
      onWebviewWarning: (text) => void vscode.window.showWarningMessage(text),
      copyFailureMessage: t(
        'クリップボードへコピーできませんでした。',
        'Could not copy to the clipboard.',
      ),
    },
    settings,
  );
  launcherController = new LauncherController(
    post,
    output,
    handlePassiveMessage,
    (message) => dispatchMessage(message, context.globalState),
    getLoadingLabel,
    reportFailure,
  );
  if (statusBar) connectionMonitor.watch(currentUrl);
  const commands = [
    'startServer',
    'stopServer',
    'selectDevice',
    'switchTab',
    'exportLogs',
    'serverProfiles',
    'setupWizard',
    'reconnect',
  ] as const;
  for (const type of commands) {
    context.subscriptions.push(
      vscode.commands.registerCommand(`appiumInspectorBridge.${type}`, () =>
        launcherController.handle({
          type,
          serverUrl: currentUrl,
        }),
      ),
    );
  }
  context.subscriptions.push(
    connectionMonitor,
    appiumServer,
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('appiumInspectorBridge.storage')) {
        settings.invalidate();
        showStorageState();
        if (inspectorPanels.hasPanels)
          void vscode.window.showInformationMessage(
            t(
              '保存設定を変更しました。開いているInspectorタブは保存を停止しました。新しい設定を使うにはタブを開き直してください。',
              'Open Inspector tabs have stopped saving. Reopen them to use the new storage settings.',
            ),
          );
      }
      if (event.affectsConfiguration(discoveryKey)) showDiscoveryState();
      if (event.affectsConfiguration('appiumInspectorBridge.clipboard.enabled'))
        post({ type: 'clipboardState', enabled: clipboardEnabled() });
    }),
    vscode.commands.registerCommand('appiumInspectorBridge.paste', async () => {
      if (!clipboardEnabled()) return;
      const inspector = inspectorPanels.active();
      if (inspector) {
        const text = await vscode.env.clipboard.readText();
        if (
          !clipboardEnabled() ||
          inspectorPanels.active()?.panel !== inspector.panel
        )
          return;
        await inspector.panel.webview.postMessage({
          bridge: inspector.state.relay.token,
          type: 'pasteText',
          text,
        });
      }
    }),
    vscode.commands.registerCommand('appiumInspectorBridge.copy', async () => {
      if (!clipboardEnabled()) return;
      const inspector = inspectorPanels.active();
      if (inspector)
        await inspector.panel.webview.postMessage({
          bridge: inspector.state.relay.token,
          type: 'copy',
        });
    }),
    output,
    vscode.window.registerWebviewViewProvider(
      'appiumInspectorBridge.sidebar',
      new InspectorSidebarProvider(context.extensionUri),
      { webviewOptions: { retainContextWhenHidden: true } },
    ),
    vscode.commands.registerCommand(
      'appiumInspectorBridge.open',
      openInspector,
    ),
    vscode.commands.registerCommand('appiumInspectorBridge.workspace', () =>
      launcherController.handle({
        type: 'openOfficial',
        serverUrl: officialServer,
      }),
    ),
  );
}

class InspectorSidebarProvider implements vscode.WebviewViewProvider {
  constructor(private readonly extensionUri: vscode.Uri) {}

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    sidebar = webviewView;
    const webview = webviewView.webview;
    views.add(webview);
    webview.options = { enableScripts: true };
    webview.html = launcherHtml(
      webview
        .asWebviewUri(
          vscode.Uri.joinPath(this.extensionUri, 'media', 'launcher.js'),
        )
        .toString(),
      webview
        .asWebviewUri(
          vscode.Uri.joinPath(this.extensionUri, 'media', 'launcher.css'),
        )
        .toString(),
      webview.cspSource,
      displayLanguage,
    );
    webview.onDidReceiveMessage(
      (value: unknown): Thenable<void> | undefined => {
        const message = parseLauncherMessage(value);
        return message ? launcherController.handle(message) : undefined;
      },
    );
    webviewView.onDidDispose(() => {
      views.delete(webview);
      if (sidebar === webviewView) sidebar = undefined;
      if (!views.size && !statusBar) connectionMonitor.dispose();
    });
  }
}

async function openInspector(): Promise<void> {
  await vscode.commands.executeCommand(
    'workbench.view.extension.appiumInspectorBridge',
  );
}

function handlePassiveMessage(message: LauncherMessage): boolean {
  if (message.type === 'watchServer') {
    if (currentUrl !== message.serverUrl) failedLaunch = undefined;
    currentUrl = message.serverUrl;
    sessionRequest++;
    sessionReport = undefined;
    try {
      connectionMonitor.watch(message.serverUrl);
    } catch {
      if (statusBar) showStatus(statusBar, { status: 'invalid', url: '' });
      post({
        type: 'connection',
        url: message.serverUrl,
        status: 'invalid',
        owner: 'unknown',
      });
    }
    return true;
  }
  if (message.type !== 'ready') return false;
  if (pendingProfile) {
    post({ type: 'profileSelected', serverUrl: pendingProfile });
    pendingProfile = undefined;
  }
  showStorageState();
  showDiscoveryState();
  post({ type: 'clipboardState', enabled: clipboardEnabled() });
  post({
    type: 'server',
    running: appiumServer.isRunning,
    url: appiumServer.url,
  });
  if (environmentReport)
    post({ type: 'environment', report: environmentReport });
  if (deviceReport) publishDevices(deviceReport);

  post({ type: 'loading', active: launcherController.isBusy });
  return true;
}

function reportFailure(
  message: LauncherMessage,
  error: string,
  cause: unknown,
) {
  const text = redactLogLine(error);
  const actions = recoveryActions(
    message.type,
    vscode.workspace.isTrusted,
    cause,
  );
  const original = failedLaunch;
  post({ type: 'notice', level: 'error', text, actions });
  if (sidebar?.visible || !vscode.window.showErrorMessage) return;
  void Promise.resolve(
    vscode.window.showErrorMessage(
      text,
      ...actions.map((action) => action.label),
    ),
  ).then((label) => {
    const choice = actions.find((action) => action.label === label);
    if (!choice) return;
    if (cause instanceof StartupError && original !== failedLaunch) return;
    const followup = parseLauncherMessage({
      type: choice.type,
      serverUrl: currentUrl,
    });
    if (followup) return launcherController.handle(followup);
  });
}

async function dispatchMessage(
  message: LauncherMessage,
  storage: vscode.Memento,
): Promise<void> {
  switch (message.type) {
    case 'manageTrust':
      await vscode.commands.executeCommand('workbench.trust.manage');
      return;
    case 'checkSdk':
    case 'authorizeDevice':
      if (await androidHelp(vscode.window, message.type)) await loadDevices();
      return;
    case 'changePort': {
      const original = currentUrl;
      const url = await choosePort(vscode.window, original, false);
      if (url && original === currentUrl) selectServer(url);
      return;
    }
    case 'choosePort':
    case 'retryStartup':
      return retryLaunch(message.type);
    case 'startServer':
      return launch({ serverUrl: message.serverUrl, serverOnly: true });
    case 'selectDevice': {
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
      if (pick) await startOfficial(message.serverUrl, selectedDevice(pick.id));
      return;
    }
    case 'setupWizard':
      return runSetup(vscode.window, {
        check: inspectEnvironment,
        installAppium,
        installOfficial,
        showDriverGuide,
        launch: () => startOfficial(currentUrl),
      });
    case 'switchTab':
      return inspectorPanels.switchTab();
    case 'exportLogs':
      return history.export(vscode);
    case 'pollDevices':
      if (!vscode.workspace.isTrusted || !sidebar?.visible) return;
      return loadDevices(true);
    case 'listDevices':
      return loadDevices();
    case 'clearServerSettings':
      return clearInspectorSettings(message.serverUrl);
    case 'clearAllSettings':
      return clearInspectorSettings();
    case 'storageSettings':
      await vscode.commands.executeCommand(
        'workbench.action.openSettings',
        'appiumInspectorBridge.storage',
      );
      return;
    case 'discoverySettings':
      await vscode.commands.executeCommand(
        'workbench.action.openSettings',
        discoveryKey,
      );
      return;
    case 'serverProfiles': {
      const serverUrl = await chooseServerProfile(
        vscode.window,
        storage,
        message.serverUrl,
      );
      if (serverUrl) selectServer(serverUrl);
      return;
    }
    case 'pollSessions':
    case 'listSessions':
      return loadSessions(message.serverUrl, message.type === 'pollSessions');
    case 'attachSession':
      return attachSession(message);
    case 'openDevice':
      return startOfficial(message.serverUrl, selectedDevice(message.deviceId));
    case 'deviceCapabilities':
    case 'copyCapabilities':
      return copyCapabilities(message);
    case 'reconnect':
      return reconnect(message.serverUrl);
    case 'checkEnvironment':
      await inspectEnvironment();
      await Promise.all([loadDevices(), checkLocalPort(currentUrl)]);
      return;
    case 'installOfficial':
      return installOfficial();
    case 'installAppium':
      return installAppium();
    case 'showDriverGuide':
      return showDriverGuide();
    case 'startOfficial':
      return startOfficial(message.serverUrl);
    case 'openOfficial':
      connectionMonitor.watch(message.serverUrl);
      return openOfficial(message.serverUrl);
    case 'stopServer':
      return appiumServer.stop();
    case 'showOutput':
      output.show(true);
      return;
  }
}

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
  const report = await listDevices();
  if (background && JSON.stringify(report) === JSON.stringify(deviceReport))
    return;
  deviceReport = report;
  publishDevices(deviceReport);
}

async function loadSessions(
  serverUrl: string,
  background: boolean,
): Promise<void> {
  const request = ++sessionRequest;
  if (!background) sessionReport = undefined;
  try {
    if (!vscode.workspace.isTrusted)
      throw new Error(
        t(
          '起動中セッションの一覧にはセッションIDが含まれます。ワークスペースを信頼してから実行してください。',
          'Running session lists include session IDs. Trust this workspace before continuing.',
        ),
      );
    if (
      appiumServer.manages(serverKey(serverUrl)) &&
      !appiumServer.sessionDiscovery
    )
      throw new SessionDiscoveryError(
        discoveryEnabled()
          ? t(
              'セッション検出を適用するには、セッションを終了してServerを再起動してください。',
              'End sessions and restart the server to apply session discovery.',
            )
          : t(
              '一覧を取得するには、セッション検出を設定で有効にしてServerを再起動してください。',
              'Enable session discovery in Settings and restart the server to list sessions.',
            ),
      );
    const report = await listRunningSessions(serverUrl);
    if (request !== sessionRequest) return;
    sessionReport = report;
    if (!background) officialServer = serverUrl;
    post({ type: 'sessions', report, requestedUrl: serverUrl });
  } catch (error) {
    if (request !== sessionRequest) return;
    sessionReport = undefined;
    post({ type: 'sessionsFailed', requestedUrl: serverUrl });
    throw error;
  }
}

async function attachSession(
  message: Extract<LauncherMessage, { type: 'attachSession' }>,
): Promise<void> {
  if (!vscode.workspace.isTrusted)
    throw new Error(
      t(
        '既存セッションへの接続にはワークスペースを信頼してください。',
        'Trust this workspace before attaching to an existing session.',
      ),
    );
  const session = sessionReport?.sessions.find(
    (item) => item.id === message.sessionId,
  );
  if (!session || sessionReport?.serverUrl !== serverKey(message.serverUrl))
    throw new Error(
      t(
        '接続先のセッション一覧を更新してください。',
        'Refresh the session list for this server.',
      ),
    );
  connectionMonitor.watch(message.serverUrl);
  await openOfficial(message.serverUrl, {
    attachSessionId: message.sessionId,
    label: [session.platformName, session.deviceName]
      .filter(Boolean)
      .join(' · '),
  });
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

async function installOfficial(): Promise<void> {
  if (appiumServer.isRunning)
    throw new Error(
      t(
        'プラグインのインストール前に Server を停止してください。',
        'Stop the server before installing the plugin.',
      ),
    );
  await installOfficialPlugin();
  await inspectEnvironment();
  post({
    type: 'notice',
    level: 'success',
    text: t(
      '公式プラグインをインストールしました。「起動して公式 Inspector を開く」を押してください。',
      'Official plugin installed. Select “Start and Open Official Inspector”.',
    ),
  });
}

async function installAppium(): Promise<void> {
  if (!vscode.workspace.isTrusted)
    throw new Error(
      t(
        'Appium の導入には npm を実行します。このワークスペースを信頼してから実行してください。',
        'Trust this workspace before installing Appium with npm.',
      ),
    );
  if (appiumServer.isRunning)
    throw new Error(
      t(
        'Appium の更新前に Server を停止してください。',
        'Stop the server before updating Appium.',
      ),
    );
  const install = t('インストールする', 'Install');
  const choice = await vscode.window.showWarningMessage(
    t(
      'Appium 3 をグローバルにインストールしますか？',
      'Install Appium 3 globally?',
    ),
    {
      modal: true,
      detail: t(
        '`npm install -g appium@3` を実行し、現在のNode.js環境のグローバルパッケージを変更します。既存のAppiumやテストへの影響を確認してから続行してください。',
        '`npm install -g appium@3` will change global packages in the current Node.js environment. Check the impact on existing Appium installations and tests before continuing.',
      ),
    },
    install,
  );
  if (choice !== install) return;
  output.show(true);
  output.appendLine(t('Appium 3 を導入します。', 'Installing Appium 3.'));
  let npm: string;
  try {
    npm = await resolveNpmExecutable();
  } catch {
    throw new Error(
      t(
        'npm コマンドが見つかりません。Appium 3対応のNode.jsとnpm 10以上を導入し、npm が PATH にある環境から VS Code を再起動してください。',
        'npm command was not found. Install an Appium 3-supported Node.js version and npm 10 or later, then restart VS Code from an environment where npm is on PATH.',
      ),
    );
  }
  await runLoggedCommand(npm, ['install', '-g', 'appium@3'], {
    output,
    failure: t(
      'Appium 3 の導入に失敗しました。出力パネルのログを確認してください。',
      'Appium 3 installation failed. Check Logs.',
    ),
  });
  await inspectEnvironment();
  post({
    type: 'notice',
    level: 'success',
    text: t(
      'Appium 3 を導入しました。環境チェック結果を確認してから起動してください。',
      'Appium 3 installed. Review Environment Check results before starting.',
    ),
  });
}

async function showDriverGuide(): Promise<void> {
  const choices = [
    {
      label: t('Android（UiAutomator2）', 'Android (UiAutomator2)'),
      description: 'appium driver install uiautomator2',
    },
    ...(process.platform === 'darwin'
      ? [
          {
            label: t('iOS（XCUITest）', 'iOS (XCUITest)'),
            description: 'appium driver install xcuitest',
          },
        ]
      : []),
  ];
  const choice = await vscode.window.showQuickPick(choices, {
    placeHolder: t(
      '導入する対象プラットフォームを選択してください',
      'Choose the target platform to install',
    ),
  });
  if (!choice) return;
  const copy = clipboardEnabled();
  if (copy) await vscode.env.clipboard.writeText(choice.description);
  if (!sidebar?.visible || !copy)
    void vscode.window.showInformationMessage(
      t(
        `ターミナルで実行してください: ${choice.description}`,
        `Run in a terminal: ${choice.description}`,
      ),
    );
  output.appendLine(
    `${t('ドライバー導入コマンド', 'Driver installation command')}: ${choice.description}`,
  );
  post({
    type: 'notice',
    level: 'success',
    text: !copy
      ? choice.description
      : t(
          `コマンドをクリップボードへコピーしました: ${choice.description}`,
          `Command copied to clipboard: ${choice.description}`,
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
  if (!views.size) {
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

function getLoadingLabel(message: LauncherMessage): string | undefined {
  switch (message.type) {
    case 'choosePort':
    case 'retryStartup':
    case 'setupWizard':
    case 'startServer':
      return t('Appium の準備中…', 'Preparing Appium…');
    case 'selectDevice':
    case 'listDevices':
      return t(
        'Android端末・iOSシミュレーターを確認しています…',
        'Checking Android devices and iOS simulators…',
      );
    case 'listSessions':
      return t(
        'Appium Server の起動中セッションを確認しています…',
        'Checking running Appium sessions…',
      );
    case 'attachSession':
      return t(
        '既存セッションへ接続しています…',
        'Attaching to the existing session…',
      );
    case 'reconnect':
      return t(
        'Appium Server に再接続しています…',
        'Reconnecting to Appium Server…',
      );
    case 'checkEnvironment':
      return t(
        'Appium の導入状況を確認しています…',
        'Checking Appium installation…',
      );
    case 'installOfficial':
      return t(
        '公式 Inspector プラグインをインストールしています…',
        'Installing official Inspector plugin…',
      );
    case 'installAppium':
      return t('Appium 3 をインストールしています…', 'Installing Appium 3…');
    case 'showDriverGuide':
      return t(
        'ドライバーの導入方法を準備しています…',
        'Preparing driver options…',
      );
    case 'openDevice':
    case 'startOfficial':
      return t(
        '公式 Inspector を起動しています…',
        'Starting official Inspector…',
      );
    case 'openOfficial':
      return t(
        '公式 Inspector の接続を確認しています…',
        'Checking official Inspector connection…',
      );
    case 'stopServer':
      return t('Appium Server を停止しています…', 'Stopping Appium Server…');
    default:
      return undefined;
  }
}

async function inspectEnvironment(): Promise<EnvironmentReport> {
  if (!vscode.workspace.isTrusted)
    throw new Error(
      t(
        '環境チェックには Appium コマンドを実行します。このワークスペースを信頼してから実行してください。',
        'Trust this workspace before checking the Appium environment.',
      ),
    );
  post({
    type: 'loading',
    active: true,
    label: t(
      'Appium・プラグイン・ドライバーを確認しています…',
      'Checking Appium, plugins, and drivers…',
    ),
  });
  const runtime = await resolveAppiumRuntime().catch(() => undefined);
  if (runtime)
    output.appendLine(
      runtime.source === 'workspace'
        ? t(
            `ワークスペースの Appium を使用します: ${runtime.executable}`,
            `Using workspace Appium: ${runtime.executable}`,
          )
        : t(
            `PATH の Appium を使用します: ${runtime.executable}`,
            `Using PATH Appium: ${runtime.executable}`,
          ),
    );
  environmentReport = await checkEnvironment(
    createAppiumRunner(
      runtime ? () => Promise.resolve(runtime) : resolveAppiumRuntime,
    ),
  );
  post({ type: 'environment', report: environmentReport });
  for (const item of environmentReport.items)
    output.appendLine(
      `[環境チェック] ${item.name}: ${item.status}\n${item.detail}\n${item.action || ''}`,
    );
  return environmentReport;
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

async function postAttachResult(
  result: unknown,
  sessionId: string,
): Promise<void> {
  let level = result === 'manual' ? 'warning' : 'success';
  let message: string;
  if (result === 'attached') {
    message = t(
      '既存セッションへ接続しています。公式 Inspector の表示を確認してください。',
      'Attaching to the existing session. Check the official Inspector.',
    );
  } else if (result === 'prepared') {
    message = t(
      'Attach タブにセッションIDを入力しました。Attach を押して接続してください。',
      'The session ID is entered in the Attach tab. Select Attach to connect.',
    );
  } else {
    message = t(
      '起動中セッションのIDを公式 Inspector の Attach to Session に入力してください。',
      'Enter the running session ID in Attach to Session in the official Inspector.',
    );
    if (clipboardEnabled()) {
      const copy = t('セッションIDをコピー', 'Copy Session ID');
      const selected = await vscode.window.showWarningMessage(message, copy);
      if (
        selected === copy &&
        clipboardEnabled() &&
        vscode.workspace.isTrusted
      ) {
        try {
          await vscode.env.clipboard.writeText(sessionId);
          level = 'success';
          message = t('セッションIDをコピーしました。', 'Session ID copied.');
        } catch {
          level = 'error';
          message = t(
            'セッションIDをコピーできませんでした。',
            'Could not copy the session ID.',
          );
        }
      }
    }
  }
  post({
    type: 'notice',
    level,
    text: message,
  });
}

async function installOfficialPlugin(): Promise<void> {
  if (!vscode.workspace.isTrusted) {
    throw new Error(
      t(
        'このワークスペースを信頼してから実行してください。',
        'Trust this workspace before running this command.',
      ),
    );
  }
  output.show(true);
  const runtime = await resolveAppiumRuntime();
  await runLoggedCommand(
    runtime.executable,
    ['plugin', 'install', 'inspector'],
    {
      output,
      cwd: runtime.cwd,
      failure: t(
        'プラグイン導入に失敗しました。ログを確認してください。導入済みの場合はそのまま起動できます。',
        'Plugin installation failed. Check Logs; if it is already installed, you can start normally.',
      ),
      startFailure: (error) =>
        new Error(
          t(
            `Appium を実行できません: ${error.message}`,
            `Cannot run Appium: ${error.message}`,
          ),
        ),
    },
  );
}

function post(message: unknown): void {
  for (const view of views) {
    void view.postMessage(message);
  }
}

export async function deactivate(): Promise<void> {
  connectionMonitor?.dispose();
  inspectorPanels?.dispose();
  appiumServer?.dispose();
  await settings?.flush();
}
