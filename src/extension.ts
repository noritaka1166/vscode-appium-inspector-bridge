import { localGet } from './local-http';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import * as vscode from 'vscode';
import { AppiumServerController } from './appium-server';
import { registerCommands } from './command-registration';
import { runLoggedCommand } from './command-runner';
import { createConfiguration } from './configuration';
import { ConnectionMonitor, probeServer } from './connection';
import { createDeviceController } from './device-controller';
import { detectForegroundApp, listDevices } from './devices';
import * as tools from './environment';
import { createEnvironmentController } from './environment-controller';
import { LogHistory, showStatus } from './experience';
import { setLanguage, t } from './i18n';
import { createInspectorLauncher } from './inspector-launcher';
import { InspectorPanelManager } from './inspector-panel-manager';
import { startInspectorProxy } from './inspector-proxy';
import { createLauncherRouter } from './launcher-router';
import { officialHtml } from './official';
import { portInUse } from './recovery';
import { createSessionController } from './session-controller';
import { listRunningSessions } from './sessions';
import { InspectorSettingsStore } from './settings';
import { createSidebar } from './sidebar';
import { createStorageController } from './storage-controller';
import { createTabSerializer } from './tab-restoration';

let shutdown: (() => Promise<void>) | undefined;

export function activate(context: vscode.ExtensionContext): void {
  const { extensionUri, globalState } = context;
  const displayLanguage = vscode.env?.language ?? 'ja';
  setLanguage(displayLanguage);
  const { register, post, visible, hasView } = createSidebar(
    vscode,
    extensionUri,
    displayLanguage,
  );
  const channel = vscode.window.createOutputChannel('Appium Inspector Bridge');
  const history = new LogHistory();
  const statusBar = vscode.window.createStatusBarItem?.(
    'appiumInspectorBridge.connection',
    vscode.StatusBarAlignment.Right,
    50,
  );
  if (statusBar) {
    statusBar.name = 'Appium Inspector Bridge';
    context.subscriptions.push(statusBar);
  }
  const output: Pick<
    vscode.OutputChannel,
    'append' | 'appendLine' | 'show' | 'dispose'
  > = {
    append: (text) => channel.append(history.record(text)),
    appendLine: (text) => channel.appendLine(history.record(text)),
    show: () => channel.show(true),
    dispose: () => channel.dispose(),
  };
  const settings = new InspectorSettingsStore(
    context.secrets ?? {
      get: () => Promise.resolve(undefined),
      store: () => Promise.resolve(),
    },
  );
  context.subscriptions.push(settings);

  const configuration = createConfiguration({
    vscode,
    globalState,
    post,
    serverDiscovery: () => appiumServer.sessionDiscovery,
  });
  const {
    clipboardEnabled,
    storagePolicy,
    confirmDiscovery,
    discoveryEnabled,
    showDiscoveryState,
  } = configuration;
  const environment = createEnvironmentController({
    vscode,
    post,
    tools,
    run: runLoggedCommand,
    output,
    clipboardEnabled,
    visible,
    running: () => appiumServer.isRunning,
  });
  const { resolveAppiumRuntime } = environment;
  const devices = createDeviceController({
    vscode,
    post,
    listDevices,
    detectForegroundApp,
    clipboardEnabled,
  });
  const appiumServer: AppiumServerController = new AppiumServerController(
    output,
    (message) => {
      post(message);
      if (message.type === 'server') {
        showDiscoveryState();
        if (!message.running) connectionMonitor.refresh();
      }
    },
    resolveAppiumRuntime,
    spawn,
    async (title, detail, accept) =>
      (await vscode.window.showWarningMessage(
        title,
        { modal: true, detail },
        accept,
      )) === accept,
    localGet,
  );
  const connectionMonitor = new ConnectionMonitor(
    (state) => {
      if (statusBar) showStatus(statusBar, state);
      post({ type: 'connection', ...state });
    },
    (url) => appiumServer.manages(url),
    (url, signal) => probeServer(url, localGet, signal),
  );
  const restoreEnabled = () =>
    Boolean(
      typeof vscode.window.registerWebviewPanelSerializer === 'function' &&
        vscode.workspace.isTrusted &&
        !storagePolicy().temporary &&
        vscode.workspace
          .getConfiguration('appiumInspectorBridge.storage')
          .get('restoreTabs', true),
    );
  const inspectorPanels: InspectorPanelManager = new InspectorPanelManager(
    {
      vscode,
      extensionUri,
      language: displayLanguage,
      readFile,
      startProxy: startInspectorProxy,
      createHtml: officialHtml,
      restoreEnabled,
      post,
      onAttachResult: (result, id) => sessions.postAttachResult(result, id),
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

  const inspector = createInspectorLauncher({
    output,
    vscode,
    post,
    appiumServer,
    connectionMonitor,
    inspectorPanels,
    inspectEnvironment: environment.preflight,
    confirmDiscovery,
    selectedDevice: devices.selectedDevice,
    portInUse,
    fetch: localGet,
    hasView,
  });
  if (vscode.window.registerWebviewPanelSerializer)
    context.subscriptions.push(
      vscode.window.registerWebviewPanelSerializer(
        'appiumInspectorBridge.official',
        createTabSerializer(settings, restoreEnabled, inspector.restoreTab),
      ),
    );
  const sessions = createSessionController({
    vscode,
    post,
    appiumServer,
    discoveryEnabled,
    clipboardEnabled,
    listRunningSessions: (url, signal) =>
      listRunningSessions(url, fetch, signal),
    openTab: inspector.openTab,
  });
  const storageController = createStorageController({
    vscode,
    post,
    settings,
    storagePolicy,
    hasPanels: () => inspectorPanels.hasPanels,
  });
  const router = createLauncherRouter({
    settings,
    extensionVersion: context.extension?.packageJSON.version,
    vscode,
    post,
    visible,
    output,
    globalState,
    statusBar,
    appiumServer,
    history,
    configuration,
    environment,
    devices,
    sessions,
    storageController,
    inspector,
  });
  if (vscode.window.onDidChangeWindowState) {
    connectionMonitor.setFocused(vscode.window.state.focused);
    context.subscriptions.push(
      vscode.window.onDidChangeWindowState(({ focused }) => {
        connectionMonitor.setFocused(focused);
        post({ type: 'windowFocus', focused });
      }),
    );
  }
  if (statusBar) connectionMonitor.watch(inspector.currentUrl);
  registerCommands(
    vscode,
    context,
    router,
    inspectorPanels,
    clipboardEnabled,
    inspector,
  );
  context.subscriptions.push(
    connectionMonitor,
    appiumServer,
    output,
    configuration.watch(storageController.onStorageChange),
    register(router.handle, () => {
      sessions.invalidate();
      if (!statusBar) connectionMonitor.dispose();
    }),
  );
  shutdown = async () => {
    connectionMonitor.dispose();
    inspectorPanels.dispose();
    sessions.invalidate();
    inspector.dispose();
    await Promise.all([appiumServer.shutdown(), settings.flush()]);
  };
}

export async function deactivate(): Promise<void> {
  const stop = shutdown;
  shutdown = undefined;
  await stop?.();
}
