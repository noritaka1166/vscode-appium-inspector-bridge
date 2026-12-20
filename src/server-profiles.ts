import type * as vscode from 'vscode';
import { normalizeServerUrl } from './connection';
import { t } from './i18n';

interface Profile {
  name: string;
  url: string;
}

type ProfileEntry = { label: string; description: string };
type ProfileWindow = Pick<
  typeof vscode.window,
  'showInputBox' | 'showQuickPick' | 'showWarningMessage'
>;
const key = 'appiumInspectorBridge.serverProfiles.v1';

export async function chooseServerProfile(
  window: ProfileWindow,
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
  const edit = {
    label: t('名前・URL を編集…', 'Edit Name and URL…'),
    description: '',
  };
  const move = {
    label: t('表示順を変更…', 'Reorder Profiles…'),
    description: '',
  };
  const remove = {
    label: t('接続先を削除…', 'Delete Profile…'),
    description: '',
  };
  const choice = profiles.length
    ? await window.showQuickPick(
        [...entries, save, edit, ...(entries.length > 1 ? [move] : []), remove],
        {
          title: t('接続先プロファイル', 'Server Profiles'),
        },
      )
    : save;
  if (!choice) return;
  if (choice === remove) {
    await deleteProfile(window, storage, profiles, entries);
    return;
  }
  if (choice === move) {
    const source = await window.showQuickPick(entries, { title: move.label });
    if (!source) return;
    const destination = await window.showQuickPick(
      entries.map((entry, index) => ({
        label: `${index + 1}. ${entry.label}`,
        index,
      })),
      { title: t('移動先の順番', 'New Position') },
    );
    if (!destination) return;
    const reordered = [...profiles];
    const [profile] = reordered.splice(entries.indexOf(source), 1);
    reordered.splice(destination.index, 0, profile);
    await storage.update(key, reordered);
    return;
  }
  if (choice !== save && choice !== edit)
    return normalizeServerUrl(choice.description);
  return editProfile(
    window,
    storage,
    profiles,
    entries,
    rawUrl,
    choice === edit ? edit.label : undefined,
  );
}
async function editProfile(
  window: ProfileWindow,
  storage: vscode.Memento,
  profiles: Profile[],
  entries: ProfileEntry[],
  rawUrl: string,
  editTitle?: string,
) {
  const target = editTitle
    ? await window.showQuickPick(entries, { title: editTitle })
    : undefined;
  if (editTitle && !target) return;
  const index = target ? entries.indexOf(target) : -1;
  const address = target
    ? await window.showInputBox({
        title: 'Appium Server URL',
        value: target.description,
        validateInput(input) {
          try {
            normalizeServerUrl(input);
            return undefined;
          } catch {
            return t(
              'ローカル HTTP の URL を入力してください。',
              'Enter a local HTTP URL.',
            );
          }
        },
      })
    : rawUrl;
  if (address === undefined) return;
  const url = normalizeServerUrl(address);
  const name = (
    await window.showInputBox({
      title: t('接続先の名前', 'Server Profile Name'),
      prompt: url,
      value: target?.label,
      validateInput: (input) => {
        const name = input.trim();
        if (!name) return t('名前を入力してください。', 'Enter a name.');
        if (profiles.some((item, i) => i !== index && item.name === name))
          return t('この名前は使用中です。', 'This name is already in use.');
        return undefined;
      },
    })
  )?.trim();
  if (!name) return;
  const updated = [...profiles];
  updated.splice(index < 0 ? profiles.length : index, index < 0 ? 0 : 1, {
    name,
    url,
  });
  await storage.update(key, updated);
  return url;
}

async function deleteProfile(
  window: ProfileWindow,
  storage: vscode.Memento,
  profiles: Profile[],
  entries: ProfileEntry[],
) {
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
}
