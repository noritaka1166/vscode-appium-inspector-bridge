import type * as vscode from 'vscode';
import { normalizeServerUrl } from './connection';
import { t } from './i18n';

interface Profile {
  name: string;
  url: string;
}

const key = 'appiumInspectorBridge.serverProfiles.v1';

export async function chooseServerProfile(
  window: Pick<
    typeof vscode.window,
    'showInputBox' | 'showQuickPick' | 'showWarningMessage'
  >,
  storage: vscode.Memento,
  rawUrl: string,
): Promise<string | undefined> {
  const profiles = storage.get<Profile[]>(key, []);
  const entries = profiles.map(({ name, url }) => ({
    label: name,
    description: url,
  }));
  const save = {
    label: t('現在の接続先を保存…', 'Save Current Server…'),
    description: rawUrl,
  };
  const remove = {
    label: t('接続先を削除…', 'Delete Profile…'),
    description: '',
  };
  const choice = profiles.length
    ? await window.showQuickPick([...entries, save, remove], {
        title: t('接続先プロファイル', 'Server Profiles'),
      })
    : save;
  if (!choice) return;
  if (choice === remove) {
    const target = await window.showQuickPick(entries, {
      title: t('削除する接続先', 'Profile to Delete'),
    });
    if (!target) return;
    const accept = t('削除', 'Delete');
    if (
      (await window.showWarningMessage(
        t(
          `「${target.label}」を削除しますか？`,
          `Delete profile “${target.label}”?`,
        ),
        { modal: true },
        accept,
      )) === accept
    )
      await storage.update(
        key,
        profiles.filter((item) => item.name !== target.label),
      );
    return;
  }
  if (choice !== save) return normalizeServerUrl(choice.description);
  const url = normalizeServerUrl(rawUrl);
  const name = (
    await window.showInputBox({
      title: t('接続先の名前', 'Server Profile Name'),
      prompt: url,
      validateInput: (input) => {
        const name = input.trim();
        if (!name) return t('名前を入力してください。', 'Enter a name.');
        if (profiles.some((item) => item.name === name))
          return t('この名前は使用中です。', 'This name is already in use.');
        return undefined;
      },
    })
  )?.trim();
  if (!name) return;
  await storage.update(key, [...profiles, { name, url }]);
  return url;
}
