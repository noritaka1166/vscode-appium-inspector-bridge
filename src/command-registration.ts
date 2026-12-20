import type * as VSCode from 'vscode';
import { validateCapabilities } from './capability-validation';
import { t } from './i18n';
import type { InspectorPanelManager } from './inspector-panel-manager';
import type { LauncherController } from './launcher-controller';

export function registerCommands(
  vscode: Pick<typeof VSCode, 'commands' | 'env' | 'window'>,
  context: Pick<VSCode.ExtensionContext, 'subscriptions'>,
  launcherController: Pick<LauncherController, 'handle'>,
  inspectorPanels: Pick<InspectorPanelManager, 'active'>,
  clipboardEnabled: () => boolean,
  endpoint: { readonly currentUrl: string },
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
    'showDriverGuide',
    'exportDiagnostics',
    'exportLogs',
    'openRemote',
    'serverProfiles',
    'setupWizard',
    'reconnect',
  ] as const;
  for (const type of commands) {
    context.subscriptions.push(
      vscode.commands.registerCommand(`appiumInspectorBridge.${type}`, () =>
        launcherController.handle({
          type,
          serverUrl: endpoint.currentUrl,
        }),
      ),
    );
  }
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'appiumInspectorBridge.validateCapabilities',
      async () => {
        const editor = vscode.window.activeTextEditor;
        if (!editor) {
          await vscode.window.showInformationMessage(
            t(
              '検証する JSON をエディターで開いてください。',
              'Open the JSON to validate in an editor.',
            ),
          );
          return;
        }
        const text = editor.document.getText(
          editor.selection.isEmpty ? undefined : editor.selection,
        );
        const result = validateCapabilities(text);
        if (result.valid)
          await vscode.window.showInformationMessage(result.message);
        else
          await vscode.window.showWarningMessage(
            t('Capabilities を修正してください。', 'Review your capabilities.'),
            { modal: true, detail: result.message },
          );
      },
    ),
    vscode.commands.registerCommand('appiumInspectorBridge.paste', async () => {
      if (!clipboardEnabled()) return;
      const inspector = inspectorPanels.active();
      if (inspector && !inspector.state.tunnel) {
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
      if (inspector && !inspector.state.tunnel)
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
        serverUrl: endpoint.currentUrl,
      }),
    ),
  );
}
