import type * as VSCode from 'vscode';
import { normalizeServerUrl } from './connection';
import { t } from './i18n';
import type { InspectorSettingsStore, StoragePolicy } from './settings';

export function createStorageController({
  vscode,
  post,
  settings,
  storagePolicy,
  hasPanels,
}: {
  vscode: Pick<typeof VSCode, 'window'>;
  post: (message: unknown) => void;
  settings: Pick<
    InspectorSettingsStore,
    'invalidate' | 'canClearAll' | 'clear'
  >;
  storagePolicy: () => StoragePolicy;
  hasPanels: () => boolean;
}) {
  function showStorageState(): void {
    const { temporary, capabilities } = storagePolicy();
    let text: string;
    if (temporary)
      text = t(
        '一時利用中です。Inspector設定の読み込み・保存は行いません。',
        'Temporary mode. Inspector settings are not loaded or saved.',
      );
    else if (capabilities)
      text = t(
        '接続先ごとにInspector設定とCapabilitiesを保存します。',
        'Inspector settings and capabilities are saved per URL.',
      );
    else
      text = t(
        'Capabilitiesを除くInspector設定を保存します。',
        'Inspector settings are saved except for capabilities.',
      );
    post({
      type: 'storageState',
      text,
      presetsEnabled: !temporary && capabilities,
    });
  }

  async function clearInspectorSettings(rawUrl?: string): Promise<void> {
    const url = rawUrl === undefined ? undefined : normalizeServerUrl(rawUrl);
    if (!url && !settings.canClearAll)
      throw new Error(
        t(
          '一括削除にはVS Codeの更新が必要です。接続先ごとの削除も利用できます。',
          'Update VS Code to delete all data or delete one URL at a time.',
        ),
      );
    const confirm = t('削除する', 'Delete');
    const title = url
      ? t(
          `${url} のInspector保存データを削除しますか？`,
          `Delete saved Inspector data for ${url}?`,
        )
      : t(
          '全接続先のInspector保存データを削除しますか？',
          'Delete saved Inspector data for all servers?',
        );
    const choice = await vscode.window.showWarningMessage(
      title,
      {
        modal: true,
        detail: t(
          'Capabilities、プリセット、ジェスチャー、接続設定、表示設定を削除します。元に戻せません。接続先プロファイルと実行中のセッションは残ります。対象のタブでは保存を停止します。',
          'Deletes capability sets, presets, gestures, connection settings and preferences permanently. Profiles and active sessions remain. Affected open tabs will stop saving.',
        ),
      },
      confirm,
    );
    if (choice !== confirm) return;
    await settings.clear(url);
    post({
      type: 'notice',
      level: 'success',
      text: t(
        '保存データを削除しました。対象のInspectorタブを開き直してください。',
        'Saved data deleted. Reopen the affected Inspector tabs.',
      ),
    });
  }

  function onStorageChange() {
    settings.invalidate();
    showStorageState();
    if (hasPanels())
      void vscode.window.showInformationMessage(
        t(
          '保存設定を変更しました。開いているInspectorタブは保存を停止しました。新しい設定を使うにはタブを開き直してください。',
          'Open Inspector tabs have stopped saving. Reopen them to use the new storage settings.',
        ),
      );
  }

  return { showStorageState, clearInspectorSettings, onStorageChange };
}
