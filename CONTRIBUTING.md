# Contributing to Appium Inspector Bridge

[日本語の手順](#日本語)

## Report a problem or suggest a feature

Search the [issues](https://github.com/noritaka1166/vscode-appium-inspector-bridge/issues) first. For a bug, include the OS, VS Code and extension versions, Appium and Inspector plugin versions, how the server was started, and steps to reproduce the problem. See [SUPPORT.md](SUPPORT.md) for details. Remove credentials, session IDs, and other private information from logs and screenshots. Report potential security vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

## Set up the project

Install Git, Node.js 24.x and npm (see [.nvmrc](.nvmrc)), and VS Code 1.96 or later. Fork and clone the repository, then run:

```sh
git switch -c my-change
npm ci --ignore-scripts
npm test
```

The tests compile TypeScript and include a local HTTP server. Manual testing of Inspector connections also requires Appium 3, the official Inspector plugin, and the relevant driver; see the [README](README.md#requirements).

## Debug in VS Code

1. Open the project in VS Code, select **Appium Inspector Bridge をデバッグ起動** in Run and Debug, and press F5. The launch task compiles the extension and opens an Extension Development Host.
2. In the new window, open the Appium Inspector Bridge activity bar view. To check an Inspector connection, prepare a local Appium Server and the official Inspector plugin as described in the [README](README.md).
3. Set breakpoints in `src/`. After changing TypeScript, rebuild and restart the debug session. The `npm run watch` command can rebuild automatically.

## Check changes

GitHub runs CodeQL through default setup and provides secret scanning and push protection. Keep these repository settings enabled. Dependency Review checks new PR dependencies. It and npm audit fail on high or critical findings, including development dependencies. Review lower-severity findings in the audit log. The security suite also runs as part of the full test suite.

Run the same checks as [CI](.github/workflows/ci.yml):

```sh
npm run check
npm audit --include=dev --audit-level=high
npm run test:security
npm run package
npm run test:integration
```

`check` runs Biome. Packaging runs `check:l10n` to validate translation keys and runtime message placeholders, then runs the unit tests, which compile the extension. It creates a local VSIX only if both checks succeed. The integration tests launch VS Code using an isolated temporary profile and workspace; they download stable VS Code on first use unless `VSCODE_EXECUTABLE_PATH` points to an existing executable. On headless Linux, run `xvfb-run -a npm run test:integration`.

The integration tests use Playwright and a loopback HTTP fixture in an isolated VS Code profile. They exercise sidebar controls, missing-plugin recovery, the Inspector relay, Attach, switching and closing split tabs, temporary storage, preset persistence and cancellation before SSH connects. The fixture supplies a minimal Inspector page. No device, installed Appium server or SSH credentials are required. Keep the test window in the foreground during session polling.

Run `npm run test:coverage` to report coverage for the unit tests. This report does not include the VS Code integration tests and may not capture code executed inside test mocks or VM contexts.

CI runs on Ubuntu, Windows, and macOS. Add or update tests for behavior changes. Keep `package.nls.json` and `package.nls.ja.json` in sync, and update both [README.md](README.md) and [README.ja.md](README.ja.md) for user-facing changes. Do not commit generated `out/`, `.vscode-test/`, or VSIX files.

## Open a pull request

Target `main`, explain the change, link related issues, and list the checks you ran. Review [SECURITY.md](SECURITY.md) when modifying security-sensitive behavior.

## Release a version (maintainers)

1. Update the package and lockfile versions with `npm version patch --no-git-tag-version` (or `minor` or `major`), update [CHANGELOG.md](CHANGELOG.md), and merge the changes into `main`.
2. On the intended release commit, run the following in Bash or Zsh. **Pushing the tag starts the release workflow, which publishes a GitHub Release after validation and CI succeed.**

```sh
tag="v$(node -p "require('./package.json').version")"
git tag -a "$tag" -m "$tag"
git push origin "refs/tags/$tag"
```

The [release workflow](.github/workflows/release.yml) checks that the tag matches `package.json`, runs CI on all three platforms, and attaches the tested Ubuntu VSIX to a GitHub Release with generated notes. Publishing to the VS Code Marketplace is separate and is not performed by this workflow.

## 日本語

### 不具合の報告・機能の提案

まず [Issue](https://github.com/noritaka1166/vscode-appium-inspector-bridge/issues) で類似の報告を検索してください。不具合の報告には、OS、VS Code・拡張機能・Appium・Inspector プラグインのバージョン、サーバーの起動方法、再現手順を添えてください。詳細は [SUPPORT.md](SUPPORT.md) を参照してください。ログや画像から認証情報、セッション ID などの非公開情報を取り除き、セキュリティ上の問題は [SECURITY.md](SECURITY.md) の手順に従って非公開で報告してください。

### 開発環境の準備

Git、Node.js 24.x と npm（[.nvmrc](.nvmrc) 参照）、VS Code 1.96 以降を用意します。リポジトリをフォークしてクローンし、次のコマンドを実行します。

```sh
git switch -c my-change
npm ci --ignore-scripts
npm test
```

テストでは TypeScript をコンパイルし、ローカル HTTP サーバーを使用します。Inspector への接続を手動で試す場合は、Appium 3、公式 Inspector プラグイン、対象プラットフォームのドライバーも必要です。[README の必要環境](README.ja.md#必要環境)を参照してください。

### VS Code でデバッグする

1. プロジェクトを VS Code で開き、「実行とデバッグ」から **Appium Inspector Bridge をデバッグ起動** を選んで F5 を押します。起動タスクが拡張機能をコンパイルし、拡張機能開発ホストを開きます。
2. 新しいウィンドウのアクティビティバーから Appium Inspector Bridge を開きます。Inspector 接続を確認する場合は、[README](README.ja.md) に従ってローカル Appium Server と公式 Inspector プラグインを準備してください。
3. `src/` にブレークポイントを設定します。TypeScript を変更したら再ビルドしてデバッグを再起動してください。`npm run watch` で自動ビルドもできます。

### 変更を検証する

GitHubのリポジトリ設定でCodeQLのデフォルトセットアップ、Secret Scanning、プッシュ保護を有効にしています。Dependency ReviewはPRで追加した依存関係を、npm auditはロックファイル全体を確認します。開発用依存関係も含め、高・重大で失敗します。中以下も監査ログで確認してください。セキュリティ回帰テストは通常のテストにも含まれます。

[CI](.github/workflows/ci.yml) と同じチェックを実行します。

```sh
npm run check
npm audit --include=dev --audit-level=high
npm run test:security
npm run package
npm run test:integration
```

`check` は Biome を実行します。パッケージ作成時は `check:l10n` で翻訳キーと実行時メッセージの差し込み値を確認し、拡張機能をコンパイルして単体テストを実行します。両方が成功するとローカルに VSIX が生成されます。統合テストは一時的な専用プロファイルとワークスペースで VS Code を起動します。初回は安定版 VS Code をダウンロードしますが、`VSCODE_EXECUTABLE_PATH` に既存の実行ファイルを指定することもできます。画面のない Linux では `xvfb-run -a npm run test:integration` を実行してください。

統合テストでは、Playwright とループバック上の模擬 Inspector を使います。サイドバー操作、プラグイン未導入時の復旧案内、プロキシ経由の表示、Attach、分割タブの切り替えと終了、一時利用、プリセットの保存・読み込み、SSH 接続前のキャンセルを確認します。Appium、実機、SSH 認証情報は不要です。セッション自動更新のテスト中は、テスト用の VS Code ウィンドウを前面に保ってください。

`npm run test:coverage` で単体テストのカバレッジを確認できます。VS Code 統合テストの実行結果は含まれず、モックや VM 内で実行されたコードは計測されない場合があります。

CI は Ubuntu、Windows、macOS で実行します。動作を変更する場合はテストを追加・更新してください。`package.nls.json` と `package.nls.ja.json` を同期し、利用者に影響する変更は [README.md](README.md) と [README.ja.md](README.ja.md) の両方に反映してください。生成された `out/`、`.vscode-test/`、VSIX はコミットしないでください。

### プルリクエストを作成する

`main` を対象に、変更内容、関連する Issue、実行したチェックを記載してください。セキュリティに関わる動作を変更する場合は [SECURITY.md](SECURITY.md) も確認してください。

### リリース手順（メンテナー向け）

1. `npm version patch --no-git-tag-version`（必要に応じて `minor` または `major`）でパッケージとロックファイルのバージョンを更新し、[CHANGELOG.md](CHANGELOG.md) を更新して `main` にマージします。
2. 公開対象のコミットで以下を Bash または Zsh から実行します。**タグを push するとリリースワークフローが開始し、検証と CI の成功後に GitHub Release が公開されます。**

```sh
tag="v$(node -p "require('./package.json').version")"
git tag -a "$tag" -m "$tag"
git push origin "refs/tags/$tag"
```

[リリースワークフロー](.github/workflows/release.yml) はタグと `package.json` のバージョンを照合し、3 環境で CI を実行します。成功後、Ubuntu で検証した VSIX と自動生成したリリースノートを GitHub Release に添付します。VS Code Marketplace への公開は別途行う必要があります。
