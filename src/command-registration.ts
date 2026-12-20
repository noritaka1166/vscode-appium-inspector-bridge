import type * as VSCode from 'vscode';
import type { InspectorPanelManager } from './inspector-panel-manager';
import type { LauncherController } from './launcher-controller';

export function registerCommands(
  vscode: Pick<typeof VSCode, 'commands' | 'env'>,
  context: Pick<VSCode.ExtensionContext, 'subscriptions'>,
  launcherController: Pick<LauncherController, 'handle'>,
  inspectorPanels: Pick<InspectorPanelManager, 'active'>,
  clipboardEnabled: () => boolean,
  endpoints: { readonly currentUrl: string; readonly officialServer: string },
) {
  async function openInspector(): Promise<void> {
    await vscode.commands.executeCommand(
      'workbench.view.extension.appiumInspectorBridge',
    );
  }

  const commands = [
    'startServer',
    'stopServer',
    'selectDevice',
    'switchTab',
    'exportLogs',
    'serverProfiles',
    'setupWizard',
    'reconnect',
  ] as const;
  for (const type of commands) {
    context.subscriptions.push(
      vscode.commands.registerCommand(`appiumInspectorBridge.${type}`, () =>
        launcherController.handle({
          type,
          serverUrl: endpoints.currentUrl,
        }),
      ),
    );
  }
  context.subscriptions.push(
    vscode.commands.registerCommand('appiumInspectorBridge.paste', async () => {
      if (!clipboardEnabled()) return;
      const inspector = inspectorPanels.active();
      if (inspector) {
        const text = await vscode.env.clipboard.readText();
        if (
          !clipboardEnabled() ||
          inspectorPanels.active()?.panel !== inspector.panel
        )
          return;
        await inspector.panel.webview.postMessage({
          bridge: inspector.state.relay.token,
          type: 'pasteText',
          text,
        });
      }
    }),
    vscode.commands.registerCommand('appiumInspectorBridge.copy', async () => {
      if (!clipboardEnabled()) return;
      const inspector = inspectorPanels.active();
      if (inspector)
        await inspector.panel.webview.postMessage({
          bridge: inspector.state.relay.token,
          type: 'copy',
        });
    }),
    vscode.commands.registerCommand(
      'appiumInspectorBridge.open',
      openInspector,
    ),
    vscode.commands.registerCommand('appiumInspectorBridge.workspace', () =>
      launcherController.handle({
        type: 'openOfficial',
        serverUrl: endpoints.officialServer,
      }),
    ),
  );
}
