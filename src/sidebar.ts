import type * as VSCode from 'vscode';
import { launcherHtml } from './official';
import { type LauncherMessage, parseLauncherMessage } from './webview-protocol';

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
        resolveWebviewView(webviewView: VSCode.WebviewView): void {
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
          );
          webview.onDidReceiveMessage(
            (value: unknown): Thenable<void> | undefined => {
              const message = parseLauncherMessage(value);
              return message ? handle(message) : undefined;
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
