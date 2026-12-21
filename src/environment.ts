import { execFile } from 'node:child_process';
import { realpath, stat } from 'node:fs/promises';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { platform as nodePlatform } from 'node:process';
import { promisify } from 'node:util';
import type { DriverMetadata, LoadResult } from './driver-probe';
import { t } from './i18n';

export interface CommandInvocation {
  command: string;
  args: string[];
}

export interface AppiumRuntime {
  executable: string;
  cwd?: string;
  source: 'workspace' | 'path';
}

type RemediationAction =
  'installAppium' | 'installOfficial' | 'showDriverGuide';

interface CheckItem {
  name: string;
  status: 'ok' | 'warning' | 'error' | 'skipped';
  detail: string;
  action?: string;
  remediation?: RemediationAction;
  version?: string;
  drivers?: { id: string; version: string }[];
}
export interface EnvironmentReport {
  items: CheckItem[];
  canStart: boolean;
}
export type AppiumRunner = (args: string[]) => Promise<string>;

function commandNotFound(command: string): Error & { code: string } {
  const error = new Error(`${command} command was not found.`) as Error & {
    code: string;
  };
  error.code = 'ENOENT';
  return error;
}

function hasTrustedPermissions(
  entry: { mode: number; uid: number },
  uid: number | undefined,
): boolean {
  return (
    (entry.mode & 0o022) === 0 &&
    (uid === undefined || entry.uid === 0 || entry.uid === uid)
  );
}

async function trustedExecutable(
  candidate: string,
  uid: number | undefined,
  platform: NodeJS.Platform,
): Promise<string | undefined> {
  try {
    const executable = await realpath(candidate);
    const file = await stat(executable);
    if (
      !file.isFile() ||
      (platform !== 'win32' && !hasTrustedPermissions(file, uid))
    )
      return undefined;
    for (let directory = dirname(executable); ; ) {
      const entry = await stat(directory);
      if (
        !entry.isDirectory() ||
        (platform !== 'win32' && !hasTrustedPermissions(entry, uid))
      )
        return undefined;
      const parent = dirname(directory);
      if (parent === directory) return executable;
      directory = parent;
    }
  } catch {
    // An unreadable candidate must not prevent checking later PATH entries.
    return undefined;
  }
}

/** Resolve a verified absolute Appium executable instead of passing a bare command to PATH lookup. */
async function resolveTrustedCommand(
  command: string,
  pathValue = process.env.PATH ?? '',
  uid = process.getuid?.(),
  platform = nodePlatform,
): Promise<string> {
  const candidates =
    platform === 'win32' && !command.endsWith('.exe')
      ? [`${command}.cmd`, `${command}.exe`, `${command}.bat`, command]
      : [command];
  const pathDelimiter = platform === 'win32' ? ';' : delimiter;
  for (const directory of pathValue.split(pathDelimiter)) {
    if (!isAbsolute(directory)) continue;
    for (const candidate of candidates) {
      const executable = await trustedExecutable(
        join(directory, candidate),
        uid,
        platform,
      );
      if (executable) return executable;
    }
  }
  throw commandNotFound(command);
}

/** Finds the Appium launcher installed by the currently trusted workspace. */
export async function resolveWorkspaceAppiumExecutable(
  workspacePath: string,
  uid = process.getuid?.(),
  platform = nodePlatform,
): Promise<string | undefined> {
  const candidates =
    platform === 'win32'
      ? ['appium.cmd', 'appium.exe', 'appium.bat', 'appium']
      : ['appium'];
  for (const candidate of candidates) {
    const executable = await trustedExecutable(
      join(workspacePath, 'node_modules', '.bin', candidate),
      uid,
      platform,
    );
    if (executable) return executable;
  }
  return undefined;
}

export async function resolveEmulatorExecutable(
  sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT,
  pathValue = process.env.PATH ?? '',
) {
  const command = nodePlatform === 'win32' ? 'emulator.exe' : 'emulator';
  if (sdk && isAbsolute(sdk)) {
    const candidate = await trustedExecutable(
      join(sdk, 'emulator', command),
      process.getuid?.(),
      nodePlatform,
    );
    if (candidate) return candidate;
  }
  return resolveTrustedCommand(command, pathValue);
}

export async function resolveSshExecutable() {
  return resolveTrustedCommand(nodePlatform === 'win32' ? 'ssh.exe' : 'ssh');
}

export async function resolveAppiumExecutable(
  pathValue = process.env.PATH ?? '',
  uid = process.getuid?.(),
  platform = nodePlatform,
): Promise<string> {
  return resolveTrustedCommand('appium', pathValue, uid, platform);
}

export async function resolveNpmExecutable(
  pathValue = process.env.PATH ?? '',
  uid = process.getuid?.(),
  platform = nodePlatform,
): Promise<string> {
  return resolveTrustedCommand('npm', pathValue, uid, platform);
}

/** Execute trusted Windows .cmd/.bat launchers through cmd.exe without a shell. */
export function commandInvocation(
  executable: string,
  args: string[],
  platform = nodePlatform,
  commandProcessor = process.env.ComSpec ||
    String.raw`C:\Windows\System32\cmd.exe`,
): CommandInvocation {
  if (platform !== 'win32' || !/\.(?:cmd|bat)$/i.test(executable))
    return { command: executable, args };
  const quote = (value: string): string => `"${value.replaceAll('"', '""')}"`;
  return {
    command: commandProcessor,
    args: ['/d', '/s', '/c', [executable, ...args].map(quote).join(' ')],
  };
}

const runAppium: AppiumRunner = async (args) => {
  const executable = await resolveAppiumExecutable();
  const invocation = commandInvocation(executable, args);
  return new Promise((resolve, reject) => {
    execFile(
      invocation.command,
      invocation.args,
      { timeout: 15_000, maxBuffer: 1024 * 1024, encoding: 'utf8' },
      (error, stdout, stderr) => {
        if (error) {
          const code = (error as { code?: string }).code;
          let detail: string;
          if (code === 'ENOENT')
            detail = t(
              'appium コマンドが見つかりません。',
              'appium command was not found.',
            );
          else if (error.killed)
            detail = t(
              '確認が15秒でタイムアウトしました。',
              'Check timed out after 15 seconds.',
            );
          else
            detail = t(
              `コマンドの実行に失敗しました: ${String(stderr || error.message).slice(0, 1500)}`,
              `Command failed: ${String(stderr || error.message).slice(0, 1500)}`,
            );
          reject(new Error(detail));
        } else resolve(stdout.trim());
      },
    );
  });
};

/** Creates a runner that consistently uses the selected global or workspace Appium. */
export function createAppiumRunner(
  runtime: () => Promise<AppiumRuntime>,
  signal?: AbortSignal,
): AppiumRunner {
  return async (args) => {
    const selected = await runtime();
    signal?.throwIfAborted();
    const invocation = commandInvocation(selected.executable, args);
    return new Promise((resolve, reject) => {
      execFile(
        invocation.command,
        invocation.args,
        {
          cwd: selected.cwd,
          signal,
          timeout: 15_000,
          maxBuffer: 1024 * 1024,
          encoding: 'utf8',
        },
        (error, stdout, stderr) => {
          if (error)
            reject(
              error instanceof Error ? error : new Error(JSON.stringify(error)),
            );
          else resolve(`${stdout}${stderr}`.trim());
        },
      );
    });
  };
}

interface InstalledEntry extends DriverMetadata {
  version: string;
  installed: boolean;
}

async function driverReport(
  name: string,
  drivers: [string, InstalledEntry][],
  runtime?: AppiumRuntime,
  signal?: AbortSignal,
): Promise<CheckItem> {
  const labels: Record<LoadResult, string> = {
    loaded: t('読み込み成功', 'Loaded'),
    missingAppium: t(
      '読み込み失敗（appium パッケージが見つかりません）',
      'Load failed (appium package not found)',
    ),
    failed: t('読み込み失敗', 'Load failed'),
    unknown: t('読み込み未確認', 'Load not verified'),
  };
  let results: unknown;
  try {
    const nodeCommand = nodePlatform === 'win32' ? 'node.exe' : 'node';
    const node = process.versions.electron
      ? await resolveTrustedCommand(nodeCommand)
      : process.execPath;
    const metadata = drivers.map(([, { installPath, mainClass, pkgName }]) => ({
      installPath,
      mainClass,
      pkgName,
    }));
    const { stdout } = await promisify(execFile)(
      node,
      [join(__dirname, 'driver-probe.js'), JSON.stringify(metadata)],
      {
        cwd: runtime?.cwd,
        signal,
        timeout: 8000,
        killSignal: 'SIGKILL',
        encoding: 'utf8',
        maxBuffer: 1024 * 1024,
      },
    );
    results = JSON.parse(stdout.trim().split('\n').at(-1) ?? '');
  } catch {
    signal?.throwIfAborted();
    // Do not expose driver output, which can contain local paths or credentials.
  }
  const checks = drivers.map(([id, entry], index) => {
    const result = Array.isArray(results) ? results[index] : undefined;
    const state: LoadResult =
      typeof result === 'string' && Object.hasOwn(labels, result)
        ? (result as LoadResult)
        : 'unknown';
    return { id, version: entry.version, state };
  });
  const warning = checks.some((check) => check.state !== 'loaded');
  return {
    name,
    status: warning ? 'warning' : 'ok',
    drivers: checks.map(({ id, version }) => ({ id, version })),
    detail: checks
      .map(({ id, version, state }) => `${id} ${version} — ${labels[state]}`)
      .join('\n'),
    ...(warning
      ? {
          action: t(
            '使用中の Node.js と APPIUM_HOME を確認し、該当ドライバーの依存関係を修復または再インストールしてから、Server を再起動してください。',
            'Check the active Node.js and APPIUM_HOME. Repair the affected driver dependencies or reinstall the driver, then restart the server.',
          ),
          remediation: 'showDriverGuide' as const,
        }
      : {}),
  };
}

function installed(output: string): Record<string, InstalledEntry> {
  const value: unknown = JSON.parse(output);
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(
      t(
        '一覧のJSON形式を確認できませんでした。',
        'Could not parse the list JSON.',
      ),
    );
  for (const entry of Object.values(value)) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      typeof entry.installed !== 'boolean' ||
      typeof entry.version !== 'string'
    ) {
      throw new Error(
        t(
          '一覧のJSON形式を確認できませんでした。',
          'Could not parse the list JSON.',
        ),
      );
    }
  }
  return value as Record<string, InstalledEntry>;
}

export async function checkEnvironment(
  run: AppiumRunner = runAppium,
  _platform = nodePlatform,
  runtime?: AppiumRuntime,
  signal?: AbortSignal,
): Promise<EnvironmentReport> {
  let items: CheckItem[] = [];
  try {
    const version = await run(['--version']);
    const match = /^(\d+)\.\d+\.\d+(?:[-+][\w.+-]+)?$/.exec(version);
    if (!match)
      throw new Error(
        t(
          'Appium のバージョンを読み取れませんでした。',
          'Could not read the Appium version.',
        ),
      );
    if (Number(match[1]) < 3) {
      items.push({
        name: 'Appium',
        version,
        status: 'error',
        detail: t(
          `${version}（この拡張は Appium 3 以降が必要です）`,
          `${version} (this extension requires Appium 3 or later)`,
        ),
        action: t(
          '既存テストとの互換性を確認してから npm install -g appium@3 を実行してください。',
          'Check compatibility with existing tests, then run `npm install -g appium@3`.',
        ),
        remediation: 'installAppium',
      });
    } else
      items.push({ name: 'Appium', status: 'ok', version, detail: version });
  } catch (error) {
    items.push({
      name: 'Appium',
      status: 'error',
      detail: String(error instanceof Error ? error.message : error),
      action: t(
        'ターミナルで appium --version を確認してください。未導入なら npm install -g appium@3 を実行し、PATH が通った環境から VS Code を再起動してください。',
        'Run `appium --version` in a terminal. If it is not installed, run `npm install -g appium@3`, then restart VS Code from an environment with Appium on PATH.',
      ),
      remediation: 'installAppium',
    });
    items = [
      ...items,
      {
        name: t('Inspector プラグイン', 'Inspector plugin'),
        status: 'skipped',
        detail: t(
          'Appium CLI を確認できないため未確認です。',
          'Not checked because the Appium CLI could not be verified.',
        ),
      },
      {
        name: t('ドライバー', 'Drivers'),
        status: 'skipped',
        detail: t(
          'Appium CLI を確認できないため未確認です。',
          'Not checked because the Appium CLI could not be verified.',
        ),
      },
    ];
    return { items, canStart: false };
  }
  const results = await Promise.all(
    (['plugin', 'driver'] as const).map(async (kind): Promise<CheckItem> => {
      const name =
        kind === 'plugin'
          ? t('Inspector プラグイン', 'Inspector plugin')
          : t('ドライバー', 'Drivers');
      try {
        const entries = installed(
          await run([kind, 'list', '--installed', '--json']),
        );
        if (kind === 'plugin') {
          return entries.inspector?.installed
            ? {
                name,
                status: 'ok',
                version: entries.inspector.version,
                detail: `inspector ${entries.inspector.version}`,
              }
            : {
                name,
                status: 'error',
                detail: t('未導入です。', 'Not installed.'),
                action: t(
                  '「初回セットアップ」→「公式プラグインをインストール」、または appium plugin install inspector を実行してください。',
                  'Select “Install Official Plugin” in Initial Setup, or run `appium plugin install inspector`.',
                ),
                remediation: 'installOfficial',
              };
        }
        const drivers = Object.entries(entries).filter(
          ([, entry]) => entry.installed,
        );
        return drivers.length
          ? await driverReport(name, drivers, runtime, signal)
          : {
              name,
              status: 'warning',
              detail: t(
                'ドライバーがありません。Inspector は開けますが、セッション開始には対象ドライバーが必要です。',
                'No drivers are installed. Inspector can open, but starting a session requires a driver.',
              ),
              action: t(
                'Android: appium driver install uiautomator2\niOS（macOS）: appium driver install xcuitest\n「Appium ドライバーを管理」から導入できます。',
                'Android: appium driver install uiautomator2\niOS (macOS): appium driver install xcuitest\nChoose Manage Appium Drivers to install a driver.',
              ),
              remediation: 'showDriverGuide',
            };
      } catch (error) {
        return {
          name,
          status: 'error',
          detail: t(
            `導入状況を確認できませんでした（未導入とは限りません）。\n${error instanceof Error ? error.message : String(error)}`,
            `Could not check installation status (it may still be installed).\n${error instanceof Error ? error.message : String(error)}`,
          ),
          action: t(
            `ターミナルで appium ${kind} list --installed --json を実行し、PATH・APPIUM_HOME とそのアクセス権を確認してください。`,
            `Run appium ${kind} list --installed --json in a terminal, then check PATH, APPIUM_HOME, and access permissions.`,
          ),
        };
      }
    }),
  );
  items = [...items, ...results];
  return { items, canStart: !items.some((item) => item.status === 'error') };
}
