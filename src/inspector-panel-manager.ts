import type { readFile as readFileType } from 'node:fs/promises';
import type * as vscode from 'vscode';
import { serverKey } from './connection';
import { type Device, deviceCapabilities } from './devices';
import { t } from './i18n';
import type { startInspectorProxy } from './inspector-proxy';
import type { officialHtml } from './official';
import {
  type InspectorSettingsStore,
  type StoragePolicy,
  withAttachServer,
} from './settings';

type InspectorRelay = Awaited<ReturnType<typeof startInspectorProxy>>;
type Post = (message: unknown) => void;

interface InspectorMessage {
  bridge?: unknown;
  type?: unknown;
  values?: unknown;
  text?: unknown;
  id?: unknown;
}

export interface InspectorOptions {
  attachSessionId?: string;
  label?: string;
  device?: Device;
  autoStart?: boolean;
  tunnel?: import('./ssh-tunnel').Tunnel;
  restore?: { panel: vscode.WebviewPanel; id: string; active: () => boolean };
}

interface InspectorPanelState {
  current: () => boolean;
  relay: InspectorRelay;
  tunnel?: NonNullable<InspectorOptions['tunnel']>;
  serverUrl: string;
}

export interface InspectorPanelDependencies {
  vscode: typeof vscode;
  extensionUri: vscode.Uri;
  language: string;
  readFile: typeof readFileType;
  startProxy: typeof startInspectorProxy;
  createHtml: typeof officialHtml;
  post: Post;
  onAttachResult: (result: unknown, sessionId: string) => Promise<void>;
  storagePolicy: () => StoragePolicy;
  restoreEnabled: () => boolean;
  clipboardEnabled: () => boolean;
  onInvalidSettings: () => void;
  onClipboardError: () => void;
  onWebviewWarning: (text: string) => void;
  copyFailureMessage: string;
}

/** Owns Inspector editor tabs, relays, clipboard bridge, and persisted Inspector settings. */
export class InspectorPanelManager implements vscode.Disposable {
  private disposed = false;
  private readonly panels = new Map<vscode.WebviewPanel, InspectorPanelState>();

  constructor(
    private readonly dependencies: InspectorPanelDependencies,
    private readonly settings: InspectorSettingsStore,
  ) {}

  get hasPanels(): boolean {
    return this.panels.size > 0;
  }

  active():
    | { panel: vscode.WebviewPanel; state: InspectorPanelState }
    | undefined {
    for (const [panel, state] of this.panels) {
      if (panel.active) return { panel, state };
    }
    return undefined;
  }

  private async pickTab(
    entries: [vscode.WebviewPanel, InspectorPanelState][],
    title: string,
  ) {
    const pick = await this.dependencies.vscode.window.showQuickPick(
      entries.map((entry, index) => {
        const [panel, state] = entry;
        const group = panel.viewColumn ?? '-';
        return {
          label: panel.title,
          description: t(
            `タブ ${index + 1} ・ グループ ${group}`,
            `Tab ${index + 1} · Group ${group}`,
          ),
          detail: state.serverUrl,
          entry,
        };
      }),
      { title, matchOnDetail: true },
    );
    return pick?.entry;
  }

  async switchTab(): Promise<void> {
    if (!this.panels.size) {
      void this.dependencies.vscode.window.showInformationMessage(
        t(
          '開いている Inspector タブはありません。',
          'No Inspector tabs are open.',
        ),
      );
      return;
    }
    const selected = await this.pickTab(
      [...this.panels],
      t('Inspector タブを切り替え', 'Switch Inspector Tab'),
    );
    if (selected && this.panels.has(selected[0]))
      selected[0].reveal(selected[0].viewColumn);
  }

  async revealExisting(
    url: string,
  ): Promise<'missing' | 'cancelled' | 'revealed'> {
    const key = serverKey(url);
    const matches = [...this.panels].filter(
      ([, state]) => state.current() && serverKey(state.serverUrl) === key,
    );
    if (!matches.length) return 'missing';
    const active = matches.find(([panel]) => panel.active);
    const selection =
      active ??
      (matches.length === 1
        ? matches[0]
        : await this.pickTab(
            matches,
            t(
              '再接続する Inspector タブを選択',
              'Select the Inspector tab to reconnect',
            ),
          ));
    if (!selection) return 'cancelled';
    const [panel, state] = selection;
    if (!this.panels.has(panel) || !state.current()) return 'cancelled';
    panel.reveal(panel.viewColumn);
    return 'revealed';
  }

  async open(
    upstream: URL,
    normalizedServerUrl: string,
    {
      attachSessionId,
      device,
      label,
      restore,
      tunnel,
      autoStart,
    }: InspectorOptions = {},
  ): Promise<void> {
    const language = this.dependencies.language.toLowerCase().startsWith('ja')
      ? 'ja'
      : 'en';
    const adapter = (
      await this.dependencies.readFile(
        this.dependencies.vscode.Uri.joinPath(
          this.dependencies.extensionUri,
          'media',
          'clipboard-frame.js',
        ).fsPath,
        'utf8',
      )
    ).replace('__BRIDGE_LANGUAGE__', JSON.stringify(language));
    const storageAdapter = (
      await this.dependencies.readFile(
        this.dependencies.vscode.Uri.joinPath(
          this.dependencies.extensionUri,
          'media',
          'storage-frame.js',
        ).fsPath,
        'utf8',
      )
    ).replace('__BRIDGE_LANGUAGE__', JSON.stringify(language));
    const policy = tunnel
      ? { temporary: true, capabilities: false }
      : this.dependencies.storagePolicy();
    const loaded = await this.settings.open(normalizedServerUrl, policy);
    const restoreId = await this.resolveRestoreId(
      loaded,
      policy.temporary,
      Boolean(restore),
    );
    if (restore && (!restore.active() || restoreId !== restore.id)) {
      if (restore.active()) restore.panel.dispose();
      return;
    }
    if (loaded.recovered) this.dependencies.onInvalidSettings();
    let values = attachSessionId
      ? withAttachServer(loaded.values, normalizedServerUrl)
      : loaded.values;
    // Only the first Inspector document may start a session.
    let pendingStart = autoStart;
    const relay = await this.dependencies.startProxy(
      upstream,
      adapter,
      (token) => {
        const start = pendingStart;
        pendingStart = false;
        return storageAdapter.replace('__INSPECTOR_STORAGE__', () =>
          JSON.stringify({
            token,
            keys: loaded.keys,
            temporary: policy.temporary || !loaded.current(),
            values: loaded.current() ? values : {},
            device: device
              ? {
                  caps: deviceCapabilities(device),
                  autoStart: start,
                  path: new URL(normalizedServerUrl).pathname,
                }
              : undefined,
            upstreamHostname: upstream.hostname,
            upstreamPort: upstream.port || '80',
          }).replaceAll('<', String.raw`\u003c`),
        );
      },
      'Could not connect to Appium Server.',
      Boolean(tunnel),
    );
    if (
      this.disposed ||
      tunnel?.signal.aborted ||
      (restore && (!restore.active() || !loaded.current()))
    ) {
      relay.close();
      tunnel?.close();
      if (restore?.active()) restore.panel.dispose();
      return;
    }
    let created: vscode.WebviewPanel | undefined;
    try {
      const panel = this.createPanel(upstream, language, policy.temporary, {
        device,
        label,
        restore,
      });
      created = panel;
      this.panels.set(panel, {
        current: loaded.current,
        tunnel,
        relay,
        serverUrl: normalizedServerUrl,
      });
      const disconnected = () => {
        panel.dispose();
        if (!this.disposed)
          this.dependencies.onWebviewWarning(
            t('SSH 接続が切断されました。', 'SSH connection lost.'),
          );
      };
      tunnel?.signal.addEventListener('abort', disconnected, { once: true });
      panel.onDidDispose(() => {
        tunnel?.signal.removeEventListener('abort', disconnected);
        tunnel?.close();
        if (this.panels.delete(panel)) relay.close();
      });
      let pendingAttach = attachSessionId;
      panel.webview.onDidReceiveMessage(async (message: InspectorMessage) => {
        if (message?.bridge !== relay.token) return;
        if (message.type === 'saveSettings') {
          try {
            values = (await loaded.save(message.values)) ?? values;
          } catch {
            this.dependencies.onInvalidSettings();
          }
          return;
        }
        if (message.type === 'attachResult') {
          if (
            !pendingAttach ||
            typeof message.text !== 'string' ||
            !['manual', 'prepared', 'attached'].includes(message.text)
          )
            return;
          const sessionId = pendingAttach;
          pendingAttach = undefined;
          await this.dependencies.onAttachResult(message.text, sessionId);
          return;
        }
        if (tunnel || !panel.active) return;
        await this.handleClipboardMessage(message, panel, relay);
      });
      panel.webview.html = this.dependencies.createHtml(
        relay.url,
        relay.token,
        this.dependencies.language,
        attachSessionId,
        restoreId,
      );
    } catch (error) {
      if (!created || this.panels.delete(created)) relay.close();
      created?.dispose();
      throw error;
    }
  }

  private async resolveRestoreId(
    loaded: Awaited<ReturnType<InspectorSettingsStore['open']>>,
    temporary: boolean,
    restoring: boolean,
  ) {
    if (!this.dependencies.restoreEnabled() || temporary) return undefined;
    if (restoring) return loaded.restoreId;
    return loaded.rememberTab().catch(() => undefined);
  }

  private createPanel(
    upstream: URL,
    language: string,
    temporary: boolean,
    { device, label, restore }: InspectorOptions,
  ) {
    const display = device ? `${device.platform} · ${device.name}` : label;
    const temporaryLabel = language === 'ja' ? '一時利用' : 'Temporary';
    const panel =
      restore?.panel ??
      this.dependencies.vscode.window.createWebviewPanel(
        'appiumInspectorBridge.official',
        [
          temporary ? temporaryLabel : undefined,
          display,
          'Appium Inspector Bridge',
          upstream.host,
        ]
          .filter(Boolean)
          .join(' · '),
        this.panels.size
          ? this.dependencies.vscode.ViewColumn.Beside
          : this.dependencies.vscode.ViewColumn.One,
        {
          enableScripts: true,
          retainContextWhenHidden: true,
          localResourceRoots: [],
        },
      );

    if (restore) panel.title = `Appium Inspector Bridge · ${upstream.host}`;
    return panel;
  }
  dispose(): void {
    this.disposed = true;
    for (const [panel, { relay, tunnel }] of this.panels) {
      this.panels.delete(panel);
      relay.close();
      tunnel?.close();
    }
    this.panels.clear();
  }

  private async handleClipboardMessage(
    message: InspectorMessage,
    panel: vscode.WebviewPanel,
    relay: InspectorRelay,
  ): Promise<void> {
    try {
      if (message.type === 'copyText' && typeof message.text === 'string') {
        if (!this.dependencies.clipboardEnabled()) {
          await panel.webview.postMessage({
            bridge: relay.token,
            type: 'copyResult',
            id: message.id,
            error: this.dependencies.copyFailureMessage,
          });
          return;
        }
        await this.dependencies.vscode.env.clipboard.writeText(message.text);
        await panel.webview.postMessage({
          bridge: relay.token,
          type: 'copyResult',
          id: message.id,
        });
      }
      if (message.type === 'error' && typeof message.text === 'string')
        this.dependencies.onWebviewWarning(message.text);
    } catch {
      if (message.type === 'copyText')
        await panel.webview.postMessage({
          bridge: relay.token,
          type: 'copyResult',
          id: message.id,
          error: this.dependencies.copyFailureMessage,
        });
      this.dependencies.onClipboardError();
    }
  }
}
