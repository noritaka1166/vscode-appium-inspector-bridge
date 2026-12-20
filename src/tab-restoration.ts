import { randomUUID } from 'node:crypto';
import type * as VSCode from 'vscode';
import { normalizeServerUrl } from './connection';
import { t } from './i18n';
import type { InspectorOptions } from './inspector-panel-manager';
import type { InspectorSettingsStore } from './settings';

function retryHtml(id: string, host: string) {
  const nonce = randomUUID();
  return `<!doctype html>
<html lang="${t('ja', 'en')}"><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'">
<style nonce="${nonce}">
body{padding:2rem;color:var(--vscode-foreground)}
button{padding:.6em 1em;color:var(--vscode-button-foreground);background:var(--vscode-button-background);border:none;cursor:pointer}
button:hover{background:var(--vscode-button-hoverBackground)}
</style></head>
<body><h2>Appium Inspector Bridge · ${host}</h2>
<p role="status">${t('Inspector に接続できません。Inspector プラグインを有効にして Appium Server を起動し、再接続してください。', 'Cannot reach Inspector. Start Appium Server with the Inspector plugin enabled, then reconnect.')}</p>
<button>${t('再接続', 'Reconnect')}</button>
<script nonce="${nonce}">
const api=acquireVsCodeApi();
api.setState({restoreId:'${id}'});
document.querySelector('button').onclick=()=>api.postMessage({type:'retryRestore'});
</script></body></html>`;
}

export function createTabSerializer(
  settings: Pick<InspectorSettingsStore, 'tabEndpoint'>,
  enabled: () => boolean,
  open: (
    url: string,
    restore: NonNullable<InspectorOptions['restore']>,
  ) => Promise<void>,
): VSCode.WebviewPanelSerializer {
  return {
    async deserializeWebviewPanel(panel, state: unknown) {
      const candidate =
        state && typeof state === 'object' && 'restoreId' in state
          ? state.restoreId
          : undefined;
      if (
        !enabled() ||
        typeof candidate !== 'string' ||
        !/^[a-f0-9]{64}$/.test(candidate)
      ) {
        panel.dispose();
        return;
      }
      const id = candidate;
      panel.webview.options = { enableScripts: true, localResourceRoots: [] };
      let closed = false;
      let busy = false;
      const active = () => !closed && enabled();
      const disposal = panel.onDidDispose(() => {
        closed = true;
      });
      const retry = panel.webview.onDidReceiveMessage((message) => {
        if (message?.type === 'retryRestore' && panel.active) void attempt();
      });
      async function attempt() {
        if (closed || busy) return;
        busy = true;
        let url: string | undefined;
        try {
          const stored = await settings.tabEndpoint(id);
          if (closed) return;
          if (!stored || !active()) {
            panel.dispose();
            return;
          }
          url = normalizeServerUrl(stored);
          await open(url, { panel, id, active });
          if (!closed && !enabled()) panel.dispose();
          retry.dispose();
          disposal.dispose();
        } catch {
          if (closed) return;
          if (!url || !active()) {
            panel.dispose();
            return;
          }
          const host = new URL(url).host;
          panel.title = `Appium Inspector Bridge · ${host}`;
          panel.webview.html = retryHtml(id, host);
        } finally {
          busy = false;
        }
      }
      await attempt();
    },
  };
}
