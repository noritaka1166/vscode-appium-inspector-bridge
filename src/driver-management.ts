import type * as VSCode from 'vscode';
import type { AppiumRuntime, EnvironmentReport } from './environment';
import { t } from './i18n';

export function driverChoices(
  report: EnvironmentReport,
  platform = process.platform,
) {
  const [appium, , drivers] = report.items;
  if (
    appium?.status !== 'ok' ||
    (drivers?.status !== 'ok' && drivers?.status !== 'warning')
  ) {
    throw new Error(
      t(
        'Appium 3 とドライバー一覧を確認できません。環境チェック結果を確認してください。',
        'Cannot verify Appium 3 and installed drivers. Review Environment Check.',
      ),
    );
  }
  const supported = [{ id: 'uiautomator2', label: 'Android · UiAutomator2' }];
  if (platform === 'darwin')
    supported.push({ id: 'xcuitest', label: 'iOS · XCUITest' });
  return supported.map(({ id, label }) => {
    const installed = drivers.drivers?.find((driver) => driver.id === id);
    const operation = installed ? 'update' : 'install';
    const action = installed
      ? t('更新', 'Update')
      : t('インストール', 'Install');
    const args = ['driver', operation, id];
    return {
      label,
      id,
      action,
      args,
      description: installed ? `${action} · ${installed.version}` : action,
      detail: `appium ${args.join(' ')}`,
      previous: installed?.version,
    };
  });
}

export async function chooseDriver(
  window: typeof VSCode.window,
  runtime: AppiumRuntime,
  report: EnvironmentReport,
  copyEnabled: boolean,
) {
  const driver = await window.showQuickPick(driverChoices(report), {
    title: t('Appium ドライバーを管理', 'Manage Appium Drivers'),
    placeHolder: t('対象のドライバーを選択してください', 'Choose a driver'),
  });
  if (!driver) return;
  const copy = t('コマンドをコピー', 'Copy Command');
  const choice = await window.showWarningMessage(
    `${driver.action} · ${driver.label}`,
    {
      modal: true,
      detail: [
        driver.detail,
        runtime.executable,
        runtime.cwd,
        t(
          'この Appium 環境のパッケージを変更します。外部 Server も停止してから実行してください。',
          'This modifies packages in the selected Appium environment. Stop external servers before continuing.',
        ),
      ]
        .filter(Boolean)
        .join('\n'),
    },
    driver.action,
    ...(copyEnabled ? [copy] : []),
  );
  if (choice === copy && copyEnabled) return { driver, copy: true };
  if (choice === driver.action) return { driver, copy: false };
}

export function driverResult(
  report: EnvironmentReport,
  driver: ReturnType<typeof driverChoices>[number],
) {
  const version = report.items[2]?.drivers?.find(
    (item) => item.id === driver.id,
  )?.version;
  if (!version)
    throw new Error(
      t(
        '実行後にドライバーを確認できません。ログと環境チェック結果を確認してください。',
        'Could not verify the driver after execution. Review Logs and Environment Check.',
      ),
    );
  return driver.previous === version
    ? t(
        `${driver.label} は ${version} のままです。`,
        `${driver.label} remains at ${version}.`,
      )
    : t(
        `${driver.label} ${version} を確認しました。`,
        `Verified ${driver.label} ${version}.`,
      );
}
