import type * as VSCode from 'vscode';
import { validateCapabilities } from './capability-validation';
import type { createConfiguration } from './configuration';
import { normalizeServerUrl } from './connection';
import { t } from './i18n';
import type { InspectorSettingsStore } from './settings';

interface Dependencies {
  vscode: Pick<typeof VSCode, 'window' | 'workspace' | 'env'>;
  settings: Pick<InspectorSettingsStore, 'presetSnapshot'>;
  configuration: Pick<
    ReturnType<typeof createConfiguration>,
    'storagePolicy' | 'clipboardEnabled'
  >;
  post: (message: unknown) => void;
}

function parse(raw?: string): Map<string, string> {
  if (raw === undefined) return new Map();
  try {
    const entries: unknown = JSON.parse(raw);
    if (
      Array.isArray(entries) &&
      entries.every(
        (pair) =>
          Array.isArray(pair) &&
          pair.length === 2 &&
          typeof pair[0] === 'string' &&
          typeof pair[1] === 'string',
      )
    )
      return new Map(entries);
  } catch {
    // Never expose JSON parser excerpts from SecretStorage.
  }
  throw new Error(
    t('プリセットを読み取れません。', 'Cannot read saved presets.'),
  );
}

async function promptName(
  window: typeof VSCode.window,
  url: string,
  initial?: string,
) {
  return (
    await window.showInputBox({
      title: t(`プリセット名 · ${url}`, `Preset name · ${url}`),
      value: initial,
      validateInput: (value) =>
        value.trim() && value.trim().length <= 80
          ? undefined
          : t('1～80文字で入力してください。', 'Enter 1–80 characters.'),
    })
  )?.trim();
}

async function confirm(
  window: typeof VSCode.window,
  name: string,
  action: string,
) {
  return (
    (await window.showWarningMessage(
      t(`「${name}」を${action}しますか？`, `${action} “${name}”?`),
      { modal: true },
      action,
    )) === action
  );
}

async function chooseAction(
  window: typeof VSCode.window,
  name: string,
  copy: boolean,
) {
  const actions = [
    {
      id: 'load',
      label: t(
        '検証欄に読み込む（入力を置換）',
        'Load into validation field (replace input)',
      ),
    },
    ...(copy ? [{ id: 'copy', label: t('JSON をコピー', 'Copy JSON') }] : []),
    { id: 'rename', label: t('名前を変更', 'Rename') },
    { id: 'delete', label: t('削除', 'Delete') },
  ];
  return (await window.showQuickPick(actions, { title: name }))?.id;
}

export async function managePresets(
  { vscode, settings, configuration, post }: Dependencies,
  serverUrl: string,
  text?: string,
) {
  const allowed = () => {
    const policy = configuration.storagePolicy();
    return (
      vscode.workspace.isTrusted && !policy.temporary && policy.capabilities
    );
  };
  if (!allowed())
    throw new Error(
      t(
        '信頼済みのワークスペースで一時利用を解除し、Capabilities の保存を有効にしてください。',
        'Trust the workspace, disable temporary mode and enable capability storage.',
      ),
    );
  const url = normalizeServerUrl(serverUrl);
  const { window } = vscode;
  const notice = (message: string) =>
    post({ type: 'notice', level: 'success', text: message });
  if (text !== undefined && !validInput(window, text)) return;
  const snapshot = await settings.presetSnapshot(url);
  const presets = parse(snapshot.raw);
  if (!allowed()) return;
  if (text !== undefined) {
    const name = await promptName(window, url);
    if (!name) return;
    if (
      presets.has(name) &&
      !(await confirm(window, name, t('上書き', 'Overwrite')))
    )
      return;
    presets.set(name, text);
  } else {
    if (
      !(await editPreset(
        { vscode, configuration, post },
        presets,
        url,
        serverUrl,
        async () => (await snapshot.current()) && allowed(),
      ))
    )
      return;
  }
  const serialized = JSON.stringify([...presets]);
  if (serialized.length > 5000000)
    throw new Error(
      t(
        'プリセットの合計サイズが上限を超えています。',
        'Preset storage limit exceeded.',
      ),
    );
  if (!(await snapshot.commit(presets.size ? serialized : undefined, allowed)))
    throw staleError();
  notice(t('プリセットを更新しました。', 'Presets updated.'));
}

function staleError() {
  return new Error(
    t(
      '保存状態が変更されました。もう一度お試しください。',
      'Storage changed. Please try again.',
    ),
  );
}
function validInput(window: typeof VSCode.window, text: string) {
  const result = validateCapabilities(text);
  if (!result.valid)
    void window.showWarningMessage(
      t(
        '保存前に Capabilities を修正してください。',
        'Fix capabilities before saving.',
      ),
      { modal: true, detail: result.message },
    );
  return result.valid;
}
async function editPreset(
  { vscode, configuration, post }: Omit<Dependencies, 'settings'>,
  presets: Map<string, string>,
  url: string,
  serverUrl: string,
  current: () => Promise<boolean>,
) {
  const { window } = vscode;
  if (!presets.size) {
    void window.showInformationMessage(
      t(
        'この接続先にはプリセットがありません。',
        'No presets for this server.',
      ),
    );
    return;
  }
  const name = await window.showQuickPick([...presets.keys()], {
    title: t(`プリセット · ${url}`, `Presets · ${url}`),
  });
  if (!name) return;
  const action = await chooseAction(
    window,
    name,
    configuration.clipboardEnabled(),
  );
  if (!action) return;
  if (!(await current())) throw staleError();
  const value = presets.get(name);
  if (value === undefined) return;
  if (action === 'load') {
    post({ type: 'presetLoaded', serverUrl, text: value });
    return;
  }
  if (action === 'copy') {
    if (!configuration.clipboardEnabled()) return;
    await vscode.env.clipboard.writeText(value);
    post({
      type: 'notice',
      level: 'success',
      text: t('プリセットをコピーしました。', 'Preset copied.'),
    });
    return;
  }
  if (action === 'rename') {
    const next = await promptName(window, url, name);
    if (!next || next === name) return;
    if (presets.has(next))
      throw new Error(
        t('同じ名前が存在します。', 'This name is already in use.'),
      );
    presets.set(next, value);
  } else if (!(await confirm(window, name, t('削除', 'Delete')))) return;
  presets.delete(name);
  return true;
}
