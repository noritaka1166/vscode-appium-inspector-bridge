import type * as VSCode from 'vscode';
import type { runLoggedCommand } from './command-runner';
import type { AppiumRuntime, EnvironmentReport } from './environment';
import { runSetup } from './experience';
import { t } from './i18n';

export function createEnvironmentController({
  vscode,
  post,
  clipboardEnabled,
  tools,
  run,
  running,
  visible,
  output,
}: {
  vscode: Pick<typeof VSCode, 'workspace' | 'window' | 'env'>;
  post: (message: unknown) => void;
  clipboardEnabled: () => boolean;
  tools: Pick<
    typeof import('./environment'),
    | 'checkEnvironment'
    | 'createAppiumRunner'
    | 'resolveAppiumExecutable'
    | 'resolveNpmExecutable'
    | 'resolveWorkspaceAppiumExecutable'
  >;
  run: typeof runLoggedCommand;
  running: () => boolean;
  visible: () => boolean;
  output: Pick<VSCode.OutputChannel, 'show' | 'append' | 'appendLine'>;
}) {
  const {
    checkEnvironment,
    createAppiumRunner,
    resolveAppiumExecutable,
    resolveNpmExecutable,
    resolveWorkspaceAppiumExecutable,
  } = tools;
  let environmentReport: EnvironmentReport | undefined;
  let cached:
    | { runtime: AppiumRuntime; expires: number; report: EnvironmentReport }
    | undefined;
  let revision = 0;

  function invalidate() {
    revision++;
    cached = undefined;
  }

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

  async function installOfficial(): Promise<void> {
    if (running())
      throw new Error(
        t(
          'プラグインのインストール前に Server を停止してください。',
          'Stop the server before installing the plugin.',
        ),
      );
    invalidate();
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
    if (running())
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
    invalidate();
    await run(npm, ['install', '-g', 'appium@3'], {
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
    if (!visible() || !copy)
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

  async function inspectEnvironment(
    signal?: AbortSignal,
    allowCached = false,
  ): Promise<EnvironmentReport> {
    if (!vscode.workspace.isTrusted)
      throw new Error(
        t(
          '環境チェックには Appium コマンドを実行します。このワークスペースを信頼してから実行してください。',
          'Trust this workspace before checking the Appium environment.',
        ),
      );
    const runtime = await resolveAppiumRuntime().catch(() => undefined);
    signal?.throwIfAborted();
    if (
      allowCached &&
      runtime &&
      cached &&
      cached.expires > Date.now() &&
      runtime.executable === cached.runtime.executable &&
      runtime.cwd === cached.runtime.cwd &&
      runtime.source === cached.runtime.source
    ) {
      return cached.report;
    }
    invalidate();
    const checkRevision = revision;
    post({
      type: 'loading',
      active: true,
      label: t(
        'Appium・プラグイン・ドライバーを確認しています…',
        'Checking Appium, plugins, and drivers…',
      ),
    });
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
    signal?.throwIfAborted();
    const report = await checkEnvironment(
      createAppiumRunner(
        runtime ? () => Promise.resolve(runtime) : resolveAppiumRuntime,
        signal,
      ),
    );
    signal?.throwIfAborted();
    if (checkRevision !== revision) return report;
    if (runtime && report.canStart)
      cached = { runtime, report, expires: Date.now() + 30000 };
    environmentReport = report;
    post({ type: 'environment', report: environmentReport });
    for (const item of environmentReport.items)
      output.appendLine(
        `[環境チェック] ${item.name}: ${item.status}\n${item.detail}\n${item.action || ''}`,
      );
    return environmentReport;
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
    await run(runtime.executable, ['plugin', 'install', 'inspector'], {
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
    });
  }

  function replay() {
    if (environmentReport)
      post({ type: 'environment', report: environmentReport });
  }

  function setup(launch: () => Promise<void>) {
    return runSetup(vscode.window, {
      check: inspectEnvironment,
      installAppium,
      installOfficial,
      showDriverGuide,
      launch,
    });
  }

  return {
    resolveAppiumRuntime,
    inspectEnvironment,
    preflight: (signal?: AbortSignal) => inspectEnvironment(signal, true),
    installOfficial,
    installAppium,
    showDriverGuide,
    setup,
    replay,
  };
}
