import type * as VSCode from 'vscode';
import { t } from './i18n';
import type { InspectorOptions } from './inspector-panel-manager';
import { listRunningSessions } from './sessions';
import { connectTunnel, validDestination, validPort } from './ssh-tunnel';

type Api = Pick<typeof VSCode, 'workspace' | 'window'>;

async function promptRemote(window: Api['window']) {
  const destination = await window.showInputBox({
    title: t('SSH 接続先', 'SSH destination'),
    prompt: t(
      '信頼済みの接続先を user@host 形式で入力してください。SSH はポート 22、鍵認証を使用します。',
      'Enter a trusted user@host. SSH uses port 22 and key authentication.',
    ),
    validateInput: (value) =>
      validDestination(value)
        ? undefined
        : t(
            'ホスト名または user@host を指定してください。',
            'Enter a hostname or user@host.',
          ),
  });
  if (!destination) return;
  const port = await window.showInputBox({
    title: t('リモート Appium のポート', 'Remote Appium port'),
    value: '4723',
    validateInput: (value) =>
      validPort(value)
        ? undefined
        : t(
            '1～65535 の整数を入力してください。',
            'Enter an integer from 1 to 65535.',
          ),
  });
  if (!port) return;
  const open = t('Inspector を開く', 'Open Inspector');
  const attach = t('セッションを選択', 'Select Session');
  const choice = await window.showWarningMessage(
    t(
      `${destination} の Appium に SSH で接続しますか？`,
      `Connect to Appium on ${destination} via SSH?`,
    ),
    {
      modal: true,
      detail: t(
        `リモートの 127.0.0.1:${port} をローカルに転送し、リモートの Inspector を一時タブで開きます。同じ PC の他のプロセスも転送ポートに接続できます。タブを閉じると切断します。`,
        `Forward remote 127.0.0.1:${port} to loopback and load the remote Inspector in a temporary tab. Other local processes can access this port. Closing the tab disconnects SSH.`,
      ),
    },
    open,
    attach,
  );
  if (choice === open || choice === attach)
    return { destination, port, attach: choice === attach };
}

export async function openRemoteInspector(
  api: Api,
  lifetime: AbortSignal,
  open: (url: string, options: InspectorOptions) => Promise<void>,
  connect = connectTunnel,
  list = listRunningSessions,
) {
  if (!api.workspace.isTrusted)
    throw new Error(
      t(
        'SSH 接続には信頼済みワークスペースが必要です。',
        'Trust this workspace before connecting over SSH.',
      ),
    );
  const target = await promptRemote(api.window);
  if (!target || !api.workspace.isTrusted || lifetime.aborted) return;
  const tunnel = await connect(target.destination, target.port, lifetime);
  let opened = false;
  try {
    let attachSessionId: string | undefined;
    if (target.attach) {
      const report = await list(tunnel.url, fetch, tunnel.signal);
      if (!report.sessions.length)
        throw new Error(
          t('起動中のセッションがありません。', 'No running sessions.'),
        );
      const choice = await api.window.showQuickPick(
        report.sessions.map((session, index) => ({
          label: `${index + 1} · ${session.platformName ?? 'Appium'}`,
          description: session.deviceName,
          detail: session.automationName,
          id: session.id,
        })),
        { title: t('接続するセッションを選択', 'Select a session to attach') },
      );
      if (!choice) return;
      attachSessionId = choice.id;
    }
    tunnel.signal.throwIfAborted();
    await open(tunnel.url, { tunnel, label: 'SSH', attachSessionId });
    opened = true;
  } finally {
    if (!opened) tunnel.close();
  }
}
