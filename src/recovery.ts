import { access } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { env, platform } from 'node:process';
import type * as vscode from 'vscode';
import { normalizeServerUrl, serverKey } from './connection';
import { t } from './i18n';

export class StartupError extends Error {
  constructor(
    readonly reason: 'occupied' | 'timeout',
    readonly serverUrl: string,
  ) {
    const port = new URL(serverUrl).port || '80';
    super(
      reason === 'occupied'
        ? t(
            `ポート ${port} は使用中です。Server URL とベースパスを確認するか、別のポートを選択してください。`,
            `Port ${port} is in use. Check the server URL and base path or choose another port.`,
          )
        : t(
            'Appium Server の起動がタイムアウトしました。出力パネルのログを確認してください。',
            'Starting Appium Server timed out. Check Logs.',
          ),
    );
  }
}

// Called only after the Appium status check fails. Never stop the existing listener.
export function portInUse(raw: string, signal?: AbortSignal): Promise<boolean> {
  const url = new URL(serverKey(raw));
  return new Promise((resolve) => {
    const socket = createConnection({
      host: url.hostname.replace(/^\[|\]$/g, ''),
      port: Number(url.port || 80),
      signal,
    });
    const finish = (used: boolean) => {
      socket.destroy();
      resolve(used);
    };
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.setTimeout(1000, () => finish(false));
  });
}

export async function choosePort(
  window: typeof vscode.window,
  raw: string,
  restart = true,
) {
  const address = normalizeServerUrl(raw);
  const url = new URL(address);
  const previous = Number(url.port || 80);
  const validateInput = (value: string) => {
    if (
      !/^[1-9]\d{0,4}$/.test(value) ||
      Number(value) > 65535 ||
      Number(value) === previous
    )
      return t(
        '現在と異なる 1～65535 のポート番号を入力してください。',
        'Enter a different port from 1 to 65535.',
      );
    return undefined;
  };
  const port = await window.showInputBox({
    title: restart
      ? t('別のポートで起動', 'Start on Another Port')
      : t('接続先ポートを変更', 'Change Server Port'),
    prompt: address,
    value: String(previous === 65535 ? 4723 : previous + 1),
    validateInput,
  });
  if (!port || validateInput(port)) return;
  return `http://${url.hostname}:${port}${url.pathname === '/' ? '' : url.pathname}`;
}

export type AndroidIssue = 'authorizeDevice' | 'checkSdk';
export function androidAction(issue: AndroidIssue) {
  return {
    type: issue,
    label:
      issue === 'authorizeDevice'
        ? t('USB デバッグの許可方法', 'USB Debugging Instructions')
        : t('SDK 設定を確認', 'Check SDK Settings'),
  };
}

export async function androidHelp(
  window: typeof vscode.window,
  issue: AndroidIssue,
) {
  let detail: string;
  if (issue === 'authorizeDevice') {
    detail = t(
      '端末のロックを解除し、開発者向けオプションで USB デバッグを有効にします。USB ケーブルを接続し直し、信頼できる PC の場合だけ端末の許可ダイアログを承認してください。',
      'Unlock the device and enable USB debugging in Developer options. Reconnect the USB cable and approve the prompt on the device only if you trust this computer.',
    );
  } else {
    const root = env.ANDROID_HOME || env.ANDROID_SDK_ROOT;
    const found =
      root &&
      (await access(
        join(root, 'platform-tools', platform === 'win32' ? 'adb.exe' : 'adb'),
      ).then(
        () => true,
        () => false,
      ));
    const sdkStatus = found
      ? t('SDK 内に adb があります。', 'Found adb in the SDK.')
      : t('SDK 内に adb が見つかりません。', 'No adb found in the SDK.');
    const status = root
      ? sdkStatus
      : t(
          'ANDROID_HOME と ANDROID_SDK_ROOT が未設定です。',
          'ANDROID_HOME and ANDROID_SDK_ROOT are unset.',
        );
    detail =
      status +
      '\n' +
      t(
        'SDK Manager で Android SDK Platform-Tools を導入し、ANDROID_HOME を SDK の場所に、PATH に platform-tools を設定してください。VS Code を再起動して adb version を確認します。',
        'Install Android SDK Platform-Tools in SDK Manager. Set ANDROID_HOME to the SDK directory and add platform-tools to PATH. Restart VS Code and run adb version.',
      );
  }
  const retry = t('端末を再確認', 'Refresh Devices');
  return (
    (await window.showInformationMessage(
      androidAction(issue).label,
      { modal: true, detail },
      retry,
    )) === retry
  );
}
