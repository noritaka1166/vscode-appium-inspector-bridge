import type * as vscode from 'vscode';
import type { ConnectionState } from './connection';
import type { EnvironmentReport } from './environment';
import { t } from './i18n';
import { redactLogLine } from './log-redaction';
import { type AndroidIssue, androidAction, StartupError } from './recovery';
import { SessionDiscoveryError } from './sessions';
import type { LauncherMessage } from './webview-protocol';

export function showStatus(
  item: vscode.StatusBarItem,
  state: ConnectionState | { status: 'invalid'; url: string },
) {
  const labels = {
    checking: `$(sync~spin) ${t('確認中', 'Checking')}`,
    connected: `$(plug) ${t('接続済み', 'Connected')}`,
    disconnected: `$(debug-disconnect) ${t('未接続', 'Disconnected')}`,
    invalid: `$(warning) ${t('URL を確認', 'Invalid URL')}`,
  };
  item.text = `Appium ${labels[state.status]}`;
  item.tooltip =
    state.status === 'invalid'
      ? t('接続先を修正してください', 'Edit the server URL')
      : state.url +
        '\n' +
        t('クリックしてサイドバーを開く', 'Click to open the sidebar');
  item.command = 'appiumInspectorBridge.open';
  item.show();
}

// Only retain complete, redacted lines for the current extension host.
export class LogHistory {
  private lines: string[] = [];
  private size = 0;
  private head = 0;
  constructor(private readonly limit = 512 * 1024) {}
  record(text: string) {
    const safe = text.split('\n').map(redactLogLine).join('\n');
    const line = safe.endsWith('\n') ? safe : `${safe}\n`;
    this.lines.push(line);
    this.size += line.length;
    while (this.size > this.limit || this.lines.length - this.head > 5000) {
      this.size -= this.lines[this.head].length;
      this.lines[this.head++] = '';
    }
    // Release discarded entries immediately and compact in batches.
    if (this.head >= 1024) {
      this.lines = this.lines.slice(this.head);
      this.head = 0;
    }
    return safe;
  }
  snapshot(): string {
    return this.lines.slice(this.head).join('');
  }
  async export(api: typeof vscode) {
    if (this.lines.length === this.head) {
      await api.window.showInformationMessage(
        t('保存できるログはありません。', 'No logs to export.'),
      );
      return;
    }
    const file = await api.window.showSaveDialog({
      title: t('マスキング済みログを保存', 'Save Redacted Logs'),
      filters: { Logs: ['log', 'txt'] },
    });
    if (!file) return;
    await api.workspace.fs.writeFile(
      file,
      Buffer.from(this.snapshot(), 'utf8'),
    );
    void api.window.showInformationMessage(
      t(
        'ログを保存しました。共有前に内容を確認してください。',
        'Logs saved. Review them before sharing.',
      ),
    );
  }
}

export class SetupRequired extends Error {
  constructor(
    message: string,
    readonly fix?: 'installAppium' | 'installOfficial',
  ) {
    super(message);
  }
}
export class DeviceIssue extends Error {
  constructor(readonly issue: AndroidIssue) {
    super(
      issue === 'authorizeDevice'
        ? t('Android 端末が未承認です。', 'Android device is unauthorized.')
        : t('adb が見つかりません。', 'adb was not found.'),
    );
  }
}

export function recoveryActions(
  type: LauncherMessage['type'],
  trusted: boolean,
  cause?: unknown,
) {
  const logs = { type: 'showOutput', label: t('ログを表示', 'Show Logs') };
  const setup = {
    type: 'setupWizard',
    label: t('セットアップ', 'Setup Wizard'),
  };
  if (!trusted)
    return [
      {
        type: 'manageTrust',
        label: t('信頼設定を確認', 'Manage Workspace Trust'),
      },
      logs,
    ];
  if (cause instanceof StartupError)
    return cause.reason === 'occupied'
      ? [
          {
            type: 'choosePort',
            label: t('別ポートを選択', 'Choose Another Port'),
          },
          logs,
        ]
      : [{ type: 'retryStartup', label: t('再試行', 'Retry') }, logs];
  if (cause instanceof SessionDiscoveryError)
    return [
      {
        type: 'discoverySettings',
        label: t(
          'セッション検出の設定を開く',
          'Open Session Discovery Settings',
        ),
      },
      logs,
    ];
  if (cause instanceof DeviceIssue)
    return [
      androidAction(cause.issue),
      { type: 'listDevices', label: t('端末を更新', 'Refresh Devices') },
    ];
  if (cause instanceof SetupRequired) {
    if (cause.fix)
      return [
        {
          type: cause.fix,
          label:
            cause.fix === 'installAppium'
              ? t('Appium 3 をインストール', 'Install Appium 3')
              : t(
                  'Inspector プラグインをインストール',
                  'Install Inspector Plugin',
                ),
        },
        logs,
      ];
    return [setup, logs];
  }
  switch (type) {
    case 'openOfficial':
    case 'reconnect':
      return [
        { type: 'startOfficial', label: t('起動して開く', 'Start and Open') },
        { type: 'serverProfiles', label: t('接続先を変更', 'Switch Server') },
        logs,
      ];
    case 'pollSessions':
    case 'listSessions':
    case 'attachSession':
      return [
        {
          type: 'listSessions',
          label: t('セッションを更新', 'Refresh Sessions'),
        },
        {
          type: 'discoverySettings',
          label: t('検出設定', 'Discovery Settings'),
        },
        logs,
      ];
    case 'selectDevice':
    case 'listDevices':
    case 'connectDevice':
    case 'openDevice':
    case 'detectApp':
    case 'deviceCapabilities':
      return [
        { type: 'listDevices', label: t('端末を更新', 'Refresh Devices') },
        setup,
        logs,
      ];
    case 'startServer':
    case 'startOfficial':
    case 'checkEnvironment':
    case 'installAppium':
    case 'showDriverGuide':
    case 'installOfficial':
      return [setup, logs];
    default:
      return [logs];
  }
}

interface SetupSteps {
  check: () => Promise<EnvironmentReport>;
  installAppium: () => Promise<void>;
  installOfficial: () => Promise<void>;
  showDriverGuide: () => Promise<void>;
  launch: () => Promise<void>;
}

export async function runSetup(
  window: typeof vscode.window,
  steps: SetupSteps,
) {
  const title = t('Appium 初回セットアップ', 'Appium Setup');
  const check = t('環境をチェック', 'Check Environment');
  if (
    !(await window.showQuickPick([check], {
      title: `1/3 · ${title}`,
      placeHolder: t(
        'Appium 3、Inspector、ドライバーを確認します',
        'Check Appium 3, Inspector and drivers',
      ),
    }))
  )
    return;
  for (;;) {
    const report = await steps.check();
    const choices = report.items.flatMap((item) => {
      const action = item.remediation;
      if (!action) return [];
      const labels = {
        installAppium: t('Appium 3 を導入', 'Install Appium 3'),
        installOfficial: t(
          'Inspector プラグインを導入',
          'Install Inspector Plugin',
        ),
        showDriverGuide: t('Appium ドライバーを管理', 'Manage Appium Drivers'),
      };
      return [
        { label: labels[action], detail: item.detail, run: steps[action] },
      ];
    });
    const next = {
      label: t('起動に進む', 'Continue to Launch'),
      detail: t(
        'Appium と Inspector を利用できます',
        'Appium and Inspector are available',
      ),
      run: steps.launch,
    };
    if (report.canStart) choices.push(next);
    const retry = {
      label: t('再チェック', 'Check Again'),
      detail:
        report.items.find((item) => item.status === 'error')?.detail ?? '',
      run: undefined,
    };
    const pick = await window.showQuickPick([...choices, retry], {
      title: `2/3 · ${title}`,
      placeHolder: t(
        '必要な項目を選び、導入後に再チェックします',
        'Choose a step to address, then check again',
      ),
    });
    if (!pick) return;
    if (!pick.run) continue;
    if (pick === next) break;
    if (
      pick.run === steps.installOfficial &&
      !(await confirmInspectorInstall(window))
    )
      return;
    await pick.run();
  }
  if (
    await window.showQuickPick(
      [t('起動して Inspector を開く', 'Start and Open Inspector')],
      { title: `3/3 · ${title}` },
    )
  )
    await steps.launch();
}

async function confirmInspectorInstall(window: typeof vscode.window) {
  const accept = t('インストール', 'Install');
  return (
    (await window.showWarningMessage(
      t(
        '現在の Appium 環境に Inspector プラグインを導入しますか？',
        'Install the Inspector plugin in the current Appium environment?',
      ),
      { modal: true },
      accept,
    )) === accept
  );
}
