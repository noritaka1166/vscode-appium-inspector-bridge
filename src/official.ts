import { randomUUID } from 'node:crypto';
import { t } from './i18n';
import { launcherMessageTypes } from './webview-protocol';

export interface UiText {
  selectDevice: string;
  noDevices: string;
  allDevices: string;
  unknownVersion: string;
  checking: string;
  connected: string;
  disconnected: string;
  invalidUrl: string;
  managed: string;
  external: string;
  unknown: string;
  verified: string;
  warning: string;
  actionRequired: string;
  notChecked: string;
  working: string;
  managedProcess: string;
  running: string;
  stopped: string;
  fix: string;
  installAppium: string;
  installOfficial: string;
  showDriverGuide: string;
  noSessions: string;
  attach: string;
  copied: string;
}
const japanese = (language?: string): boolean =>
  language?.toLowerCase().startsWith('ja') ?? false;

export function webviewText(language?: string): UiText {
  return japanese(language)
    ? {
        selectDevice: '端末を選択してください',
        allDevices: 'すべて',
        unknownVersion: 'バージョン不明',
        noDevices: '選択できる端末がありません',
        checking: '確認中',
        connected: '接続中',
        disconnected: '切断',
        invalidUrl: 'URLを確認してください（ローカルHTTPのみ対応）',
        managed: '拡張管理',
        external: '外部起動',
        unknown: '起動元未確認',
        verified: '確認済み',
        warning: '注意',
        actionRequired: '要対応',
        notChecked: '未確認',
        working: '処理しています…',
        managedProcess: '拡張管理プロセス',
        running: '起動中',
        stopped: '停止中',
        fix: '対処する',
        installAppium: 'Appium 3 をインストール',
        installOfficial: 'Inspector プラグインをインストール',
        showDriverGuide: 'Appium ドライバーを管理',
        noSessions: '起動中セッションはありません',
        attach: 'Attach',
        copied: '✓ コピーしました',
      }
    : {
        selectDevice: 'Select a device',
        allDevices: 'All',
        unknownVersion: 'Unknown version',
        noDevices: 'No selectable devices found',
        checking: 'Checking',
        connected: 'Connected',
        disconnected: 'Disconnected',
        invalidUrl: 'Check the URL (local HTTP only)',
        managed: 'Extension-managed',
        external: 'External',
        unknown: 'Unknown origin',
        verified: 'Verified',
        warning: 'Warning',
        actionRequired: 'Action required',
        notChecked: 'Not checked',
        working: 'Working…',
        managedProcess: 'Extension-managed process',
        running: 'Running',
        stopped: 'Stopped',
        fix: 'Fix',
        installAppium: 'Install Appium 3',
        installOfficial: 'Install Inspector plugin',
        showDriverGuide: 'Manage Appium Drivers',
        noSessions: 'No running sessions found',
        attach: 'Attach',
        copied: '✓ Copied',
      };
}

export function validateLocalServerUrl(url: URL): void {
  if (
    url.protocol !== 'http:' ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      t(
        '公式 Inspector の埋め込みには http://127.0.0.1:4723 のようなローカル HTTP URL を指定してください。',
        'Use a local HTTP URL such as http://127.0.0.1:4723 to embed the official Inspector.',
      ),
    );
  }
}

export function parseServerUrl(server: string): URL {
  const url = new URL(server);
  validateLocalServerUrl(url);
  // URL strips an explicit HTTP port 80. Only default an omitted port.
  if (!url.port && !/^http:\/\/[^/?#]+:0*80(?:[/?#]|$)/i.test(server.trim()))
    url.port = '4723';
  return url;
}

export function inspectorUrl(server: string): URL {
  return new URL('/inspector', parseServerUrl(server).origin);
}

const htmlEntities: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (char) => htmlEntities[char] ?? char);

const serializeForScript = (value: unknown): string =>
  JSON.stringify(value).replaceAll('<', String.raw`\u003c`);

const inspectorFrameStyle = `
  html, body {
    width: 100%;
    height: 100%;
    margin: 0 !important;
    padding: 0 !important;
    overflow: hidden;
    background: var(--vscode-editor-background);
  }
  iframe {
    display: block;
    width: 100%;
    height: 100%;
    margin: 0;
    border: 0;
    background: white;
  }
`;

const messagesFromInspector = [
  'copyText',
  'error',
  'saveSettings',
  'attachResult',
];

const messagesFromVsCode = ['pasteText', 'copy', 'copyResult'];

function inspectorBridgeScript(
  bridgeToken: string,
  origin: string,
  attachSessionId: string | undefined,
  restoreId?: string,
): string {
  return `
    const vscode = acquireVsCodeApi();
    vscode.setState(${serializeForScript(restoreId ? { restoreId } : null)});
    const token = ${serializeForScript(bridgeToken)};
    const frame = document.getElementById('inspector');
    const origin = ${serializeForScript(origin)};
    const attachSessionId = ${serializeForScript(attachSessionId ?? '')};
    const messagesFromInspector = new Set(${serializeForScript(messagesFromInspector)});
    const messagesFromVsCode = new Set(${serializeForScript(messagesFromVsCode)});

    if (attachSessionId) {
      frame.addEventListener('load', () => {
        frame.contentWindow.postMessage(
          { bridge: token, type: 'prepareAttach', sessionId: attachSessionId },
          origin,
        );
      });
    }

    window.addEventListener('message', (event) => {
      const message = event.data;
      if (!message || message.bridge !== token) return;

      if (event.source === frame.contentWindow && event.origin === origin) {
        if (messagesFromInspector.has(message.type)) vscode.postMessage(message);
        return;
      }
      if (event.source !== frame.contentWindow && messagesFromVsCode.has(message.type)) {
        frame.contentWindow.postMessage(message, origin);
      }
    });
  `;
}

function inspectorCsp(origin: string, nonce: string): string {
  return [
    "default-src 'none'",
    `frame-src ${origin}`,
    `style-src 'nonce-${nonce}'`,
    `script-src 'nonce-${nonce}'`,
  ].join('; ');
}

export function officialHtml(
  url: URL,
  bridgeToken = '',
  language?: string,
  attachSessionId?: string,
  restoreId?: string,
): string {
  const nonce = randomUUID();
  const origin = escapeHtml(url.origin);
  const documentLanguage = japanese(language) ? 'ja' : 'en';
  const csp = inspectorCsp(origin, nonce);
  const bridge = inspectorBridgeScript(
    bridgeToken,
    url.origin,
    attachSessionId,
    restoreId,
  );
  return `<!doctype html>
<html lang="${documentLanguage}">
  <head>
    <meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="${csp}">
    <style nonce="${nonce}">${inspectorFrameStyle}</style>
  </head>
  <body>
    <iframe
      id="inspector"
      title="Appium Inspector"
      src="${escapeHtml(url.href)}"
      allow="clipboard-read 'none'; clipboard-write 'none'; fullscreen"
      sandbox="allow-scripts allow-same-origin allow-forms allow-downloads allow-modals allow-popups"
    ></iframe>
    <script nonce="${nonce}">${bridge}</script>
  </body>
</html>`;
}

export function launcherHtml(
  script: string,
  style: string,
  cspSource: string,
  language?: string,
  initialUrl = 'http://127.0.0.1:4723',
): string {
  const nonce = randomUUID(),
    ja = japanese(language),
    text = webviewText(language);
  const localize = (japaneseText: string, englishText: string) =>
    ja ? japaneseText : englishText;
  const serializedText = JSON.stringify(text).replaceAll(
    '<',
    String.raw`\u003c`,
  );
  const serializedProtocol = JSON.stringify(launcherMessageTypes).replaceAll(
    '<',
    String.raw`\u003c`,
  );
  const labels = ja
    ? {
        launch: '起動して新しい Inspector タブを開く',
        open: '新しい Inspector タブで開く',
        stop: 'Server 停止',
        logs: 'ログ',
        state: '拡張管理プロセス: 停止中',
        connection: '接続状態: 未確認',
        reconnect: '再接続',
        check: '環境チェック',
        devices: '端末',
        sessions: '起動中セッション',
        sessionHelp:
          '選択したセッションを新しい公式 Inspector タブへ接続します。',
        storage: 'Inspectorの保存データ',
        storageSettings: '保存設定・一時利用モード',
        clearServer: '入力中の接続先のデータを削除',
        clearAll: '全接続先のデータを削除',
        discoverySettings: 'セッション検出の設定',
        discoveryHelp:
          '一覧取得を有効にすると、他のローカルクライアントもセッションIDや端末情報を取得できます。外部起動のServerには適用されません。',
        profiles: '接続先を保存・切り替え',
        autoRefresh: '10秒ごとに更新',
        refreshSessions: 'セッション一覧を更新',
        deviceHelp:
          'ローカル端末を選んでJSONを生成します。「起動して接続」でセッションを開始します。',
        refresh: '端末一覧を更新',
        device: '端末',
        update: '端末一覧を更新してください',
        openDevice: 'Inspector で編集',
        copyJson: 'JSONをコピー',
        environment: '環境チェック結果',
        setup: '初回セットアップ',
        install: '公式プラグインをインストール',
        usage: '使い方',
      }
    : {
        launch: 'Start and Open a New Inspector Tab',
        open: 'Open in a New Inspector Tab',
        stop: 'Stop Server',
        logs: 'Logs',
        state: 'Extension-managed process: Stopped',
        connection: 'Connection: Not checked',
        reconnect: 'Reconnect',
        check: 'Check Environment',
        devices: 'Devices',
        sessions: 'Running Sessions',
        sessionHelp:
          'Attach the selected session in a new official Inspector tab.',
        storage: 'Saved Inspector Data',
        storageSettings: 'Storage Settings and Temporary Mode',
        clearServer: 'Delete Data for Current URL',
        clearAll: 'Delete Data for All Servers',
        discoverySettings: 'Session Discovery Settings',
        discoveryHelp:
          'Discovery lets other local clients read session IDs and device metadata. This setting does not affect external servers.',
        profiles: 'Save or Switch Server',
        autoRefresh: 'Refresh every 10 seconds',
        refreshSessions: 'Refresh Sessions',
        deviceHelp:
          'Generate JSON from a local device. Choose Start and Connect to start a session.',
        refresh: 'Refresh Devices',
        device: 'Device',
        update: 'Refresh devices first',
        openDevice: 'Edit in Inspector',
        copyJson: 'Copy JSON',
        environment: 'Environment Check Results',
        setup: 'Initial Setup',
        install: 'Install Official Plugin',
        usage: 'Usage',
      };
  const details = ja
    ? {
        device:
          'Android では対象アプリを開いて「現在のアプリを取得」を押すと、パッケージ名と Activity を入力できます。新しいタブで内容を確認し、必要に応じて appium:app や iOS の appium:bundleId を追加してください。保存には Save As を使います。',
        env: 'ローカルの Appium 環境を確認します。手動チェックでは端末一覧と接続先ポートも確認します。',
        setup:
          'Appium 3 と Inspector プラグインが必要です。下のボタンは現在の Appium 環境に公式プラグインをインストールします。',
        drivers: 'Android / iOS ドライバーは別途必要です。',
        usage:
          'Capabilities の編集・セッションの開始／終了は、開いた公式 Inspector 内で行います。「新しい Inspector タブで開く」を使うと複数セッションを並べて確認できます。Server を停止する前にセッションを終了してください。',
      }
    : {
        device:
          'On Android, open your app and select Detect Current App to fill in the package and activity. Review the new tab and add appium:app or iOS appium:bundleId as needed. Use Save As to save.',
        env: 'Checks local Appium tools. Manual checks also inspect devices and the selected server port.',
        setup:
          'Appium 3 and the Inspector plugin are required. This installs the official plugin in the current Appium environment.',
        drivers: 'Install Android / iOS drivers separately.',
        usage:
          'Edit capabilities and start or end sessions in the official Inspector. Use Open in a New Inspector Tab to inspect multiple sessions side by side. End sessions before stopping the server.',
      };
  return `<!doctype html>
<html lang="${localize('ja', 'en')}">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource}; script-src 'nonce-${nonce}';">
    <link rel="stylesheet" href="${style}">
  </head>
  <body>
    <main>
      <h1 class="sr-only">Appium Inspector Bridge</h1>
      <div class="status-bar">
        <p id="connection-state" role="status" aria-atomic="true">${labels.connection}</p>
        <button id="server-shortcut" class="icon" aria-controls="server-tools" title="${localize('サーバー設定', 'Server Settings')}" aria-label="${localize('サーバー設定', 'Server Settings')}">⚙</button>
      </div>
      <p id="notice" role="status"></p>
      <div id="recovery"></div>
      <p id="discovery-restart" role="status" hidden></p>
      <section id="port-check" data-status="warning" hidden>
        <p id="port-note"></p>
        <button id="change-port">${localize('別ポートを選択', 'Choose Another Port')}</button>
      </section>
      <section id="android-check" data-status="warning" hidden>
        <p id="android-note"></p>
        <button id="android-help"></button>
      </section>
      <details id="device-tools" open>
        <summary title="${labels.deviceHelp}">${labels.devices}</summary>
        <div class="device-filters">
          <label>${localize('OS', 'Platform')}<select id="device-platform" disabled><option value="">${localize('すべて', 'All')}</option></select></label>
          <label>${localize('バージョン', 'Version')}<select id="device-version" disabled><option value="">${localize('すべて', 'All')}</option></select></label>
        </div>
        <div class="device-row">
          <select aria-label="${labels.device}" id="device-select" aria-describedby="device-notes" disabled><option value="">${labels.update}</option></select>
          <button id="list-devices" class="icon" title="${labels.refresh}" aria-label="${labels.refresh}">↻</button>
        </div>
        <button id="connect-device" disabled title="${labels.deviceHelp}">${localize('起動して接続', 'Start and Connect')}</button>
        <p id="device-validation" class="validation" role="status"></p>
        <details id="device-info" hidden>
          <summary>${localize('端末の検出情報', 'Device discovery details')}</summary>
          <p id="device-notes" role="status"></p>
        </details>
      </details>
      <details id="capabilities">
        <summary>Capabilities</summary>
        <button id="detect-app" hidden>${localize('現在のアプリを取得', 'Detect Current App')}</button>
        <button id="clear-app" hidden>${localize('アプリ情報をクリア', 'Clear App Details')}</button>
        <button id="open-device" disabled>${labels.openDevice}</button>
        <label>Capabilities JSON<textarea id="device-caps" rows="8" readonly spellcheck="false"></textarea></label>
        <button id="device-preset" hidden disabled>${localize('端末の JSON をプリセットに保存', 'Save Device JSON as Preset')}</button>
        <button id="copy-caps" disabled>${labels.copyJson}</button>
        <details id="capability-check">
          <summary>${localize('Capabilities の検証・プリセット', 'Validate Capabilities &amp; Presets')}</summary>
          <p>${localize('JSON を 1 組入力してください。検証だけでは保存されません。', 'Enter one JSON capability set. Validation alone does not save it.')}</p>
          <label>Capabilities JSON<textarea id="validation-input" aria-describedby="validation-result" rows="8" spellcheck="false" autocomplete="off"></textarea></label>
          <div class="row">
            <button id="validate-caps">${localize('検証する', 'Validate')}</button>
            <button id="clear-validation">${localize('クリア', 'Clear')}</button>
          </div>
          <div id="preset-tools" hidden>
            <button id="save-preset">${localize('プリセットとして保存', 'Save as Preset')}</button>
            <button id="manage-presets">${localize('プリセットを管理', 'Manage Presets')}</button>
          </div>
          <p id="validation-result" class="validation" role="status"></p>
        </details>
      </details>
      <details id="running-sessions">
        <summary title="${labels.sessionHelp}">${labels.sessions}</summary>
        <p id="discovery-state" role="status"></p>
        <p>${labels.discoveryHelp}</p>
        <button id="discovery-settings">${labels.discoverySettings}</button>
        <button id="list-sessions">${labels.refreshSessions}</button>
        <label class="auto-refresh"><input type="checkbox" id="auto-sessions">${labels.autoRefresh}</label>
        <div id="session-list" role="status" aria-live="polite"></div>
      </details>
      <details id="server-tools">
        <summary>${localize('サーバー設定', 'Server Settings')}</summary>
        <label>Appium Server URL<input id="server-url" value="${escapeHtml(initialUrl)}" autocomplete="off" spellcheck="false" aria-describedby="connection-state"></label>
        <div class="row">
          <button id="profiles">${labels.profiles}</button>
          <button id="reconnect">${labels.reconnect}</button>
        </div>
        <button id="launch">${labels.launch}</button>
        <button id="open">${labels.open}</button>
        <button id="remote">${localize('SSH でリモート Inspector を開く', 'Open Remote Inspector via SSH')}</button>
        <button id="switch-tab">${localize('タブを切り替え', 'Switch Tab')}</button>
        <p id="server-state" role="status">${labels.state}</p>
        <div class="row">
          <button id="stop" disabled>${labels.stop}</button>
          <button id="logs">${labels.logs}</button>
        </div>
      </details>
      <details id="diagnostic-tools">
        <summary>${localize('環境チェック・診断', 'Environment &amp; Diagnostics')}</summary>
        <button id="check-environment">${labels.check}</button>
        <button id="manage-drivers">${text.showDriverGuide}</button>
        <button id="export-diagnostics">${localize('診断レポートを作成', 'Create Diagnostic Report')}</button>
        <button id="export-logs">${localize('ログを保存', 'Export Logs')}</button>
      </details>
      <details id="environment" hidden>
        <summary>${labels.environment}</summary>
        <p>${details.env}</p>
        <div id="environment-results" role="status" aria-live="polite"></div>
      </details>
      <details id="advanced">
        <summary>${localize('詳細設定', 'Advanced Settings')}</summary>
        <label class="auto-refresh"><input type="checkbox" id="auto-devices" checked>${localize('5秒ごとに端末を更新', 'Refresh devices every 5 seconds')}</label>
        <details id="storage">
          <summary>${labels.storage}</summary>
          <p id="storage-state" role="status"></p>
          <button id="storage-settings">${labels.storageSettings}</button>
          <button id="clear-server">${labels.clearServer}</button>
          <button id="clear-all">${labels.clearAll}</button>
        </details>
        <details>
          <summary>${labels.usage}</summary>
          <p>${details.device}</p>
          <p>${details.usage}</p>
        </details>
      </details>
      <details id="setup">
        <summary>${labels.setup}</summary>
        <button id="wizard">${localize('セットアップを開始', 'Start Setup Wizard')}</button>
        <p>${details.setup}</p>
        <button id="install">${labels.install}</button>
        <p>${details.drivers}</p>
      </details>
    </main>
    <div id="loading" hidden role="dialog" aria-modal="true" aria-labelledby="loading-label" tabindex="-1"><div>
      <ol id="startup-steps" hidden>
        <li>${localize('端末起動', 'Start device')}</li>
        <li>${localize('起動待機', 'Wait for device')}</li>
        <li>${localize('Server 起動', 'Start server')}</li>
        <li>${localize('接続', 'Connect')}</li>
      </ol>
      <span id="loading-label" role="status">${text.working}</span><button id="cancel-startup" aria-keyshortcuts="Escape" hidden>${localize('起動をキャンセル', 'Cancel Startup')}</button></div></div>
    <script nonce="${nonce}">window.appiumInspectorBridgeText=${serializedText};window.appiumInspectorBridgeProtocol=${serializedProtocol};</script>
    <script nonce="${nonce}" src="${script}"></script>
  </body>
</html>`;
}
