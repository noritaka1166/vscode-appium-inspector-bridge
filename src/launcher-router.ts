import type * as VSCode from 'vscode';
import type { AppiumServerController } from './appium-server';
import { validateCapabilities } from './capability-validation';
import { type createConfiguration, discoveryKey } from './configuration';
import type { createDeviceController } from './device-controller';
import { exportDiagnostics } from './diagnostics';
import type { createEnvironmentController } from './environment-controller';
import { type LogHistory, recoveryActions, showStatus } from './experience';
import type { createInspectorLauncher } from './inspector-launcher';
import { getLoadingLabel, LauncherController } from './launcher-controller';
import { redactLogLine } from './log-redaction';
import { managePresets } from './presets';
import { StartupError } from './recovery';
import { chooseServerProfile } from './server-profiles';
import type { createSessionController } from './session-controller';
import type { InspectorSettingsStore } from './settings';
import type { createStorageController } from './storage-controller';
import { type LauncherMessage, parseLauncherMessage } from './webview-protocol';

export function createLauncherRouter({
  settings,
  extensionVersion,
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
}: {
  settings: Pick<InspectorSettingsStore, 'presetSnapshot'>;
  extensionVersion: string;
  vscode: typeof VSCode;
  post: (message: unknown) => void;
  visible: () => boolean;
  output: Pick<VSCode.OutputChannel, 'show' | 'appendLine'>;
  globalState: VSCode.Memento;
  statusBar?: VSCode.StatusBarItem;
  appiumServer: Pick<AppiumServerController, 'isRunning' | 'url' | 'stop'>;
  history: LogHistory;
  configuration: ReturnType<typeof createConfiguration>;
  environment: ReturnType<typeof createEnvironmentController>;
  devices: ReturnType<typeof createDeviceController>;
  sessions: ReturnType<typeof createSessionController>;
  storageController: ReturnType<typeof createStorageController>;
  inspector: ReturnType<typeof createInspectorLauncher>;
}) {
  function handlePassiveMessage(message: LauncherMessage): boolean {
    if (message.type === 'validateCapabilities') {
      post({
        type: 'capabilitiesValidated',
        revision: message.revision,
        ...validateCapabilities(message.text),
      });
      return true;
    }
    if (message.type === 'watchServer') {
      sessions.invalidate();
      try {
        inspector.watch(message.serverUrl);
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
    post({
      type: 'windowFocus',
      focused: vscode.window.state?.focused ?? true,
    });
    inspector.replay();
    storageController.showStorageState();
    configuration.showDiscoveryState();
    post({ type: 'clipboardState', enabled: configuration.clipboardEnabled() });
    post({
      type: 'server',
      running: appiumServer.isRunning,
      url: appiumServer.url,
    });
    environment.replay();
    devices.replay();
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
    const original = inspector.failedLaunch;
    post({ type: 'notice', level: 'error', text, actions });
    if (visible() || !vscode.window.showErrorMessage) return;
    void Promise.resolve(
      vscode.window.showErrorMessage(
        text,
        ...actions.map((action) => action.label),
      ),
    ).then((label) => {
      const choice = actions.find((action) => action.label === label);
      if (!choice) return;
      if (cause instanceof StartupError && original !== inspector.failedLaunch)
        return;
      const followup = parseLauncherMessage({
        type: choice.type,
        serverUrl: inspector.currentUrl,
      });
      if (followup) return launcherController.handle(followup);
    });
  }

  function refreshDiagnostics(message: LauncherMessage) {
    const failed = (error: unknown) => {
      const text = error instanceof Error ? error.message : String(error);
      output.appendLine(redactLogLine(text));
      reportFailure(message, text, error);
    };
    // Neither supplemental check should keep the environment report behind the overlay.
    void devices.loadDevices().catch(failed);
    void inspector.checkLocalPort(inspector.currentUrl).catch(failed);
  }

  async function dispatchMessage(message: LauncherMessage): Promise<void> {
    switch (message.type) {
      case 'manageTrust':
        await vscode.commands.executeCommand('workbench.trust.manage');
        return;

      case 'selectDevice': {
        const device = await devices.selectDevice();
        if (device) await inspector.startOfficial(message.serverUrl, device);
        return;
      }
      case 'switchTab':
        return inspector.switchTab();
      case 'savePreset':
      case 'managePresets':
        return managePresets(
          { vscode, settings, configuration, post },
          message.serverUrl,
          message.type === 'savePreset' ? message.text : undefined,
        );
      case 'exportDiagnostics':
        return exportDiagnostics(
          vscode,
          extensionVersion,
          environment.inspectEnvironment,
          inspector.currentUrl,
          history,
          appiumServer.isRunning,
        );
      case 'exportLogs':
        return history.export(vscode);
      case 'pollDevices':
        if (
          !vscode.workspace.isTrusted ||
          !visible() ||
          vscode.window.state?.focused === false
        )
          return;
        return devices.loadDevices(true);
      case 'listDevices':
        return devices.loadDevices();
      case 'clearServerSettings':
        return storageController.clearInspectorSettings(message.serverUrl);
      case 'clearAllSettings':
        return storageController.clearInspectorSettings();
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
          globalState,
          message.serverUrl,
        );
        if (serverUrl) inspector.selectServer(serverUrl);
        return;
      }
      case 'pollSessions':
      case 'listSessions':
        if (
          message.type === 'pollSessions' &&
          vscode.window.state?.focused === false
        )
          return;
        return sessions.loadSessions(
          message.serverUrl,
          message.type === 'pollSessions',
        );
      case 'attachSession':
        return sessions.attachSession(message);
      case 'connectDevice':
        return inspector.launch({
          serverUrl: message.serverUrl,
          deviceId: message.deviceId,
          serverOnly: false,
          autoStart: true,
        });
      case 'openDevice':
        return inspector.startOfficial(
          message.serverUrl,
          devices.selectedDevice(message.deviceId),
        );
      case 'detectApp':
        return devices.detectApp(message.deviceId);
      case 'deviceCapabilities':
      case 'copyCapabilities':
        return devices.copyCapabilities(message);
      case 'reconnect':
        return inspector.reconnect(message.serverUrl);
      case 'checkEnvironment':
        await environment.inspectEnvironment();
        refreshDiagnostics(message);
        return;
      case 'installOfficial':
        return environment.installOfficial();
      case 'installAppium':
        return environment.installAppium();
      case 'showDriverGuide':
        return environment.showDriverGuide();
      case 'startOfficial':
        return inspector.startOfficial(message.serverUrl);
      case 'openOfficial':
        return inspector.openTab(message.serverUrl);
      case 'cancelStartup':
        inspector.cancelStartup();
        return;
      case 'stopServer':
        if (!inspector.cancelStartup()) await appiumServer.stop();
        return;
      case 'showOutput':
        output.show(true);
        return;
      default:
        return dispatchStartup(message);
    }
  }

  async function dispatchStartup(message: LauncherMessage): Promise<void> {
    switch (message.type) {
      case 'setupWizard':
        return environment.setup(() =>
          inspector.startOfficial(inspector.currentUrl),
        );
      case 'openRemote':
        return inspector.openRemote();
      case 'checkSdk':
      case 'authorizeDevice':
        return devices.help(message.type);
      case 'changePort':
        return inspector.changePort();
      case 'choosePort':
      case 'retryStartup':
        return inspector.retryLaunch(message.type);
      case 'startServer':
        return inspector.launch({
          serverUrl: message.serverUrl,
          serverOnly: true,
        });
    }
  }

  const launcherController = new LauncherController(
    post,
    output,
    handlePassiveMessage,
    dispatchMessage,
    getLoadingLabel,
    reportFailure,
  );

  return {
    handle: (message: LauncherMessage) => launcherController.handle(message),
  };
}
