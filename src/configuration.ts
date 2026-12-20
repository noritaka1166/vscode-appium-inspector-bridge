import type * as VSCode from 'vscode';
import { t } from './i18n';

export const discoveryKey = 'appiumInspectorBridge.sessionDiscovery.enabled';
const discoveryConsent = 'sessionDiscovery.explained.v1';

export function createConfiguration({
  vscode,
  post,
  globalState,
  serverDiscovery,
}: {
  vscode: Pick<typeof VSCode, 'workspace' | 'window'>;
  post: (message: unknown) => void;
  globalState: VSCode.Memento;
  serverDiscovery: () => boolean | undefined;
}) {
  function discoveryEnabled(): boolean {
    return (
      vscode.workspace
        .getConfiguration('appiumInspectorBridge')
        .get<boolean>('sessionDiscovery.enabled', false) === true
    );
  }

  function showDiscoveryState(): void {
    const enabled = discoveryEnabled();
    const active = serverDiscovery();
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

  function clipboardEnabled(): boolean {
    return vscode.workspace
      .getConfiguration('appiumInspectorBridge')
      .get<boolean>('clipboard.enabled', true);
  }

  function watch(onStorageChange: () => void) {
    return vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('appiumInspectorBridge.storage'))
        onStorageChange();
      if (event.affectsConfiguration(discoveryKey)) showDiscoveryState();
      if (event.affectsConfiguration('appiumInspectorBridge.clipboard.enabled'))
        post({ type: 'clipboardState', enabled: clipboardEnabled() });
    });
  }

  return {
    discoveryEnabled,
    showDiscoveryState,
    confirmDiscovery,
    storagePolicy,
    clipboardEnabled,
    watch,
  };
}
