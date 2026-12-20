import type * as VSCode from 'vscode';
import { normalizeServerUrl } from './connection';
import { launcherHtml } from './official';
import { type LauncherMessage, parseLauncherMessage } from './webview-protocol';

function validatedUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return;
  try {
    return normalizeServerUrl(raw);
  } catch {
    return;
  }
}

export function createSidebar(
  vscode: Pick<typeof VSCode, 'window' | 'Uri'>,
  extensionUri: VSCode.Uri,
  displayLanguage: string,
) {
  const views = new Set<VSCode.Webview>();
  let sidebar: VSCode.WebviewView | undefined;

  function post(message: unknown): void {
    for (const view of views) {
      void view.postMessage(message);
    }
  }

  function register(
    handle: (message: LauncherMessage) => Promise<void>,
    onEmpty: () => void,
  ) {
    return vscode.window.registerWebviewViewProvider(
      'appiumInspectorBridge.sidebar',
      {
        resolveWebviewView(
          webviewView: VSCode.WebviewView,
          context: VSCode.WebviewViewResolveContext,
        ): void {
          const saved = context?.state;
          const initialUrl = validatedUrl(
            saved && typeof saved === 'object' && 'serverUrl' in saved
              ? saved.serverUrl
              : undefined,
          );
          sidebar = webviewView;
          const webview = webviewView.webview;
          views.add(webview);
          webview.options = { enableScripts: true };
          webview.html = launcherHtml(
            webview
              .asWebviewUri(
                vscode.Uri.joinPath(extensionUri, 'media', 'launcher.js'),
              )
              .toString(),
            webview
              .asWebviewUri(
                vscode.Uri.joinPath(extensionUri, 'media', 'launcher.css'),
              )
              .toString(),
            webview.cspSource,
            displayLanguage,
            initialUrl,
          );
          webview.onDidReceiveMessage(
            (value: unknown): Thenable<void> | undefined => {
              const message = parseLauncherMessage(value);
              if (!message) return;
              if (message.type === 'watchServer') {
                const serverUrl = validatedUrl(message.serverUrl);
                // Invalidate the old monitor without echoing rejected credentials.
                if (!serverUrl)
                  return handle({ type: 'watchServer', serverUrl: '' });
                void webview.postMessage({
                  type: 'serverUrlValidated',
                  requestedUrl: message.serverUrl,
                  serverUrl,
                });
              }
              return handle(message);
            },
          );
          webviewView.onDidDispose(() => {
            views.delete(webview);
            if (sidebar === webviewView) sidebar = undefined;
            if (!views.size) onEmpty();
          });
        },
      },
      { webviewOptions: { retainContextWhenHidden: true } },
    );
  }
  return {
    register,
    post,
    visible: () => Boolean(sidebar?.visible),
    hasView: () => views.size > 0,
  };
}
