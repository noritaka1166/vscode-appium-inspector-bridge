# Changelog

All notable changes to this project will be documented in this file.

## [0.2.0] - Unreleased

### Added

- Open a prefilled Inspector tab from a device and show platform and device names on device and Attach tabs.
- Save, switch and delete named local server profiles.
- Optionally refresh visible running sessions every 10 seconds.

## [0.1.2] - 2026-12-20

### Fixed

- Merge Inspector settings by key so edits in another tab preserve unrelated saved capabilities.
- Restore session listing and discard stale sessions when switching servers.
- Use port 4723 consistently when omitted and preserve explicit port 80.
- Stop the managed Appium process after a startup timeout so the user can retry.

## [0.1.1] - 2026-09-21

### Added

- Prefer a workspace-local Appium launcher for environment checks, server startup, and Inspector plugin installation; fall back to the Appium command on `PATH` when none is available.

### Fixed

- Improve Appium command-runner error handling.

## [0.1.0] - 2026-09-20

Initial public release.

### Added

- Embed the official Appium Inspector plugin UI in a VS Code editor tab.
- Install the Inspector plugin and start or stop an extension-managed local Appium Server.
- Check the local Appium version, Inspector plugin, and installed drivers before starting a server.
- Offer guided remediation for Appium, the Inspector plugin, and platform drivers from Environment Check.
- Show server connection state and reconnect without creating a new session.
- Open multiple independent Inspector tabs for side-by-side sessions.
- List running Appium sessions and attach the selected session in a new Inspector tab.
- List Android devices and iOS simulators, and generate capability JSON templates.
- Persist approved Inspector settings per Server URL in VS Code SecretStorage.
- Bridge copy and paste between VS Code and the embedded Inspector, including Selected Element values.
- Support English and Japanese according to VS Code's display language.
- Support the standard Windows Node.js `.cmd` launchers for environment checks, Appium startup, and Inspector plugin installation.
- Require confirmation before stopping a managed server or reloading Inspector.

## 日本語

### [0.2.0] - 未リリース

### 追加

- 端末を選んでCapabilities入力済みのInspectorを開き、端末選択・Attach時のタブにOSと端末名を表示
- 名前付きのローカル接続先を保存・切り替え・削除
- 起動中セッションの一覧を表示中に10秒間隔で自動更新できるオプション

### [0.1.2] - 2026-12-20

### 修正

- 複数タブで設定を変更しても、別のタブで保存したCapabilitiesが消えないようキー単位で保存
- セッション一覧の取得を修正し、接続先変更時に古い一覧を無効化
- ポート省略時は4723に統一し、明示的な80番指定を維持
- 起動タイムアウト時に拡張管理のAppiumを停止し、再試行できるように修正

### [0.1.1] - 2026-09-21

### 追加

- 環境チェック・Server起動・Inspectorプラグイン導入で、ワークスペース内のAppiumランチャーを優先して利用し、存在しない場合は`PATH`上のAppiumへフォールバック

### 修正

- Appiumコマンドランナーのエラーハンドリングを改善

### [0.1.0] - 2026-09-20

初回の一般公開リリースです。

### 追加

- 公式 Appium Inspector プラグインUIのVS Codeエディタータブ内表示
- Inspectorプラグインの導入と、拡張管理ローカルAppium Serverの起動・停止
- Appium・Inspectorプラグイン・ドライバーの起動前チェック
- 環境チェックからのAppium・Inspectorプラグイン・プラットフォームドライバーの対処導線
- セッションを作り直さない接続状態表示と再接続
- 複数の独立したInspectorタブを開く、セッションの並列確認
- 起動中のAppiumセッション一覧と、選択したセッションへの新しいInspectorタブからのAttach
- Android端末・iOSシミュレーター一覧とCapabilities JSONひな形生成
- Server URL単位で承認済みInspector設定をVS Code SecretStorageへ保存
- Selected Elementを含む、VS Codeと埋め込みInspector間のコピー・貼り付け連携
- VS Codeの表示言語に応じた日本語・英語対応
- 環境チェック・Appium起動・Inspectorプラグイン導入で、Windows標準のNode.js `.cmd` ランチャーに対応
- 管理中Serverの停止前の確認
