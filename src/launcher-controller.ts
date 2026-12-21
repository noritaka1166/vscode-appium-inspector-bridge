import { t } from './i18n';
import type { LauncherMessage } from './webview-protocol';

type Post = (message: unknown) => void;
type Output = { appendLine(data: string): void };

export class LauncherController {
  private readonly activeOperations = new Map<string, string | undefined>();

  constructor(
    private readonly post: Post,
    private readonly output: Output,
    private readonly passive: (message: LauncherMessage) => boolean,
    private readonly dispatch: (message: LauncherMessage) => Promise<void>,
    private readonly loadingLabel: (
      message: LauncherMessage,
    ) => string | undefined,
    private readonly onError?: (
      message: LauncherMessage,
      text: string,
      cause: unknown,
    ) => void,
  ) {}

  get isBusy(): boolean {
    return [...this.activeOperations.values()].some(Boolean);
  }

  async handle(message: LauncherMessage): Promise<void> {
    if (this.passive(message)) return;
    const operation = this.operationKey(message);
    if (this.activeOperations.has(operation)) return;
    const label = this.loadingLabel(message);
    this.activeOperations.set(operation, label);
    if (label) this.post({ type: 'loading', active: true, label });
    try {
      await this.dispatch(message);
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      this.output.appendLine(text);
      if (this.onError) this.onError(message, text, error);
      else this.post({ type: 'notice', level: 'error', text });
    } finally {
      this.activeOperations.delete(operation);
      if (label) {
        const remainingLabel = [...this.activeOperations.values()].find(
          Boolean,
        );
        this.post(
          remainingLabel
            ? { type: 'loading', active: true, label: remainingLabel }
            : { type: 'loading', active: false },
        );
      }
    }
  }

  private operationKey(message: LauncherMessage): string {
    switch (message.type) {
      case 'pollDevices':
      case 'listDevices':
        return 'devices';
      case 'deviceCapabilities':
      case 'copyCapabilities':
        return `${message.type}:${message.deviceId}`;
      case 'attachSession':
        return `${message.type}:${message.serverUrl}:${message.sessionId}`;
      case 'pollSessions':
      case 'listSessions':
        return `sessions:${message.serverUrl}`;
      // Setup and startup share the same Appium installation.
      case 'setupWizard':
      case 'showDriverGuide':
      case 'installAppium':
      case 'installOfficial':
      case 'choosePort':
      case 'retryStartup':
      case 'startServer':
      case 'selectDevice':
      case 'connectDevice':
      case 'openDevice':
      case 'startOfficial':
        return 'startOfficial';
      case 'openOfficial':
      case 'reconnect':
        return `${message.type}:${message.serverUrl}`;
      default:
        return message.type;
    }
  }
}

export function getLoadingLabel(message: LauncherMessage): string | undefined {
  switch (message.type) {
    case 'openRemote':
      return t('SSH 接続を準備しています…', 'Connecting via SSH…');
    case 'exportDiagnostics':
      return t('診断レポートを作成しています…', 'Creating diagnostic report…');
    case 'choosePort':
    case 'retryStartup':
    case 'setupWizard':
    case 'startServer':
      return t('Appium の準備中…', 'Preparing Appium…');
    case 'detectApp':
      return t('現在のアプリを取得しています…', 'Detecting the current app…');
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
      return t('ドライバーを確認しています…', 'Preparing driver options…');
    case 'connectDevice':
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
