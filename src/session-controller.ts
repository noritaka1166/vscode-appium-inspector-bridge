import type * as VSCode from 'vscode';
import type { AppiumServerController } from './appium-server';
import { serverKey } from './connection';
import { t } from './i18n';
import type { InspectorOptions } from './inspector-panel-manager';
import { SessionDiscoveryError, type SessionReport } from './sessions';
import type { LauncherMessage } from './webview-protocol';

export function createSessionController({
  vscode,
  post,
  clipboardEnabled,
  appiumServer,
  discoveryEnabled,
  listRunningSessions,
  openTab,
}: {
  vscode: Pick<typeof VSCode, 'workspace' | 'window' | 'env'>;
  post: (message: unknown) => void;
  clipboardEnabled: () => boolean;
  appiumServer: Pick<AppiumServerController, 'sessionDiscovery' | 'manages'>;
  discoveryEnabled: () => boolean;
  listRunningSessions: (
    url: string,
    signal: AbortSignal,
  ) => Promise<SessionReport>;
  openTab: (url: string, options: InspectorOptions) => Promise<void>;
}) {
  let sessionReport: SessionReport | undefined;
  let sessionRequest: AbortController | undefined;

  async function loadSessions(
    serverUrl: string,
    background: boolean,
  ): Promise<void> {
    sessionRequest?.abort();
    const request = new AbortController();
    sessionRequest = request;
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
      const report = await listRunningSessions(serverUrl, request.signal);
      if (request !== sessionRequest) return;
      sessionReport = report;
      post({ type: 'sessions', report, requestedUrl: serverUrl });
    } catch (error) {
      if (request !== sessionRequest) return;
      sessionReport = undefined;
      post({ type: 'sessionsFailed', requestedUrl: serverUrl });
      throw error;
    } finally {
      if (request === sessionRequest) sessionRequest = undefined;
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
    await openTab(message.serverUrl, {
      attachSessionId: message.sessionId,
      label: [session.platformName, session.deviceName]
        .filter(Boolean)
        .join(' · '),
    });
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

  function invalidate() {
    sessionRequest?.abort();
    sessionRequest = undefined;
    sessionReport = undefined;
  }

  return { loadSessions, attachSession, postAttachResult, invalidate };
}
