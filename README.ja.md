# Appium Inspector Bridge

[![CI](https://img.shields.io/github/actions/workflow/status/noritaka1166/vscode-appium-inspector-bridge/ci.yml?branch=main&label=CI)](https://github.com/noritaka1166/vscode-appium-inspector-bridge/actions/workflows/ci.yml)
[![Marketplace バージョン](https://vsmarketplacebadges.dev/version/noritaka1166.appium-inspector-bridge.svg)](https://marketplace.visualstudio.com/items?itemName=noritaka1166.appium-inspector-bridge)
[![インストール数](https://vsmarketplacebadges.dev/installs/noritaka1166.appium-inspector-bridge.svg)](https://marketplace.visualstudio.com/items?itemName=noritaka1166.appium-inspector-bridge)
[![Marketplace 評価](https://vsmarketplacebadges.dev/rating/noritaka1166.appium-inspector-bridge.svg)](https://marketplace.visualstudio.com/items?itemName=noritaka1166.appium-inspector-bridge&ssr=false#review-details)
[![ライセンス](https://img.shields.io/github/license/noritaka1166/vscode-appium-inspector-bridge)](LICENSE)

[Marketplace からインストール](https://marketplace.visualstudio.com/items?itemName=noritaka1166.appium-inspector-bridge) · [English README](README.md) · [変更履歴](CHANGELOG.md) · [Issue を報告](https://github.com/noritaka1166/vscode-appium-inspector-bridge/issues)

Appium Inspector Bridge は、公式 Appium Inspector を VS Code のエディタータブで使える非公式拡張機能です。サイドバーで端末を選び、**起動して接続** を押すと、仮想端末の起動からセッション開始まで進められます。

![VS Code で Android 16 の端末を選び、公式 Inspector で「Network & internet」の属性を確認するデモ](docs/demo/inspector.gif)

[デモを MP4 で見る（約13秒・英語字幕）](docs/demo/inspector.mp4) · [静止画を見る](media/inspector-hero.png)

## 主な機能

- Android 実機、Android 仮想端末（AVD）、iOS シミュレーターを OS とバージョンで絞り込み、前回の選択を復元
- 停止中の仮想端末を起動し、接続までの進捗を4段階で表示
- 端末から Capabilities を生成し、Android の前面アプリを検出。JSON の検証と接続先ごとのプリセット保存にも対応
- ローカルの Appium Server とドライバーを管理し、接続先をプロファイルで切り替え
- 既存セッションへの接続、複数の Inspector タブの並列表示、SSH 経由のリモート接続
- VS Code の SecretStorage に Inspector の設定を保存。必要に応じて一時利用モードに切り替え可能
- 日本語・英語の表示と、Inspector 内のコピー・貼り付けに対応

## 使い方

1. 信頼済みのワークスペースで、アクティビティバーの **Appium Inspector Bridge** を開きます。ショートカットは macOS で `⌘⌥A`、Windows / Linux で `Ctrl+Alt+A` です。
2. 初回は **初回セットアップ → セットアップを開始** で Appium 3、公式 Inspector プラグイン、ドライバーを確認します。セットアップ済みの場合は **詳細設定** から開けます。
3. **端末** で OS とバージョンを絞り込み、対象の端末を選びます。
4. **起動して接続** を押します。端末の起動、起動完了待ち、Server の起動、Inspector への接続の順に進みます。使用後は Inspector でセッションを終了してください。

| やりたいこと | サイドバーの操作 |
| --- | --- |
| セッション開始前にアプリや設定を指定する | **Capabilities → Inspector で編集** |
| 端末を指定せずに Inspector を開く | **サーバー設定 → 起動して新しい Inspector タブを開く** |
| 起動済みの Server で Inspector を開く | **サーバー設定 → 新しい Inspector タブで開く** |
| 既存のセッションを使う | **起動中セッション → セッション一覧を更新 → Attach** |

右上の歯車から **サーバー設定** を開けます。外部で起動する Appium では `--use-plugins=inspector` を指定してください。ベースパスが `/wd/hub` の場合も UI は `/inspector` にあります。Inspector の Server Details には実際のベースパスを設定します。

## 必要環境

### 全プラットフォーム共通

- デスクトップ版VS Code 1.96 以上。Server URL 欄はループバック HTTP 専用です。リモート接続には SSH 専用コマンドを使用します。VS Code Remote - SSH、ブラウザー版 VS Code、コンテナへの自動転送は対象外です。
- Appium 3が対応するNode.jsとnpm 10以上。Appium 3は Node.js `^20.19.0`、`^22.12.0`、または `>=24.0.0` をサポートしており、現行LTSの利用を推奨します。`node` と `npm` の両方をPATHから実行できる環境でVS Codeを起動してください。
- Appium 3、公式Inspectorプラグイン、および利用するプラットフォーム用のAppiumドライバー。

拡張機能はこれらのAppium関連コンポーネントを環境チェックで確認し、確認後に **Initial Setup / 初回セットアップ** からAppium 3と公式Inspectorプラグインを導入できます。VSIXには同梱しないため、利用中のNode.js環境との整合性を保ち、個別に更新できます。

### ワークスペースローカルのAppium

信頼済みワークスペースでは、まずアクティブなエディターが属するワークスペースフォルダーの `node_modules/.bin/appium` を探し、見つからない場合は他のワークスペースフォルダーも確認します。見つかった場合は、環境チェック・Server起動・Inspectorプラグイン導入でそのローカルAppiumを使用します。これにより、リポジトリの `package.json` でAppiumやドライバーのバージョンを管理できます。Inspectorを開く前に、パッケージマネージャーの依存関係導入を完了してください。ローカルランチャーがない場合は、従来どおりPATH上の `appium` を使用します。

### Android

- `adb` を含むAndroid SDK Platform-Tools。`adb` をPATHへ設定するか、`ANDROID_HOME` / `ANDROID_SDK_ROOT` を設定してください。
- 接続済みの Android 実機、または作成済みの AVD。AVD の一覧取得と起動には Android SDK の Android Emulator が必要です。
- UiAutomator2ドライバー: `appium driver install uiautomator2`

### iOS

- XcodeおよびXcode Command Line Toolsを導入したmacOS。
- 利用可能なiOSシミュレーター、またはXcode開発・コード署名を設定したiOS実機。
- XCUITestドライバー: `appium driver install xcuitest`

拡張機能は `xcrun simctl` でiOSシミュレーターを一覧表示できますが、Xcode、Android SDK、端末イメージ、署名用認証情報は同梱できません。セッション開始前にこれらのプラットフォーム用ツールを導入してください。

Windowsの標準的なNode.js環境で使われる npm の `.cmd` ランチャーにも対応します。

## 接続とセッション

### 接続先プロファイル

右上の歯車で **サーバー設定** を開き、ローカルのServer URLを入力し、**接続先を保存・切り替え** から名前を付けて保存します。次回からは同じボタンで接続先の選択・追加・名前とURLの編集・並び替え・削除ができます。名前とURLはVS Codeの拡張機能のローカル設定領域に保存されます。切り替えると接続状態を確認し、開いているタブは元の接続先を維持します。

### 起動中セッションへのAttach

**10秒ごとに更新** を有効にすると、一覧を表示中のみ自動更新します。接続先の変更や取得エラーで自動更新はオフになります。

サイドバーの **Running Sessions / 起動中セッション** で **Refresh Sessions / セッション一覧を更新** を押し、対象の **Attach** を選びます。新しい公式Inspectorタブが開き、対象セッションIDを使ってAttachを開始します。自動入力できない場合だけ、VS Codeの通知に **セッションIDをコピー** が表示されます。選択するとIDがコピーされ、公式Inspectorの **Attach to Session** で使えます。

Appium 3ではセッション一覧の取得に `session_discovery` の有効化が必要です。拡張機能が起動するServerでは既定で無効です。**起動中セッション → セッション検出の設定** からユーザー設定 `appiumInspectorBridge.sessionDiscovery.enabled` をオンにしてください。初めて有効にして起動するときに確認が表示されます。サイドバーには起動時の設定と再起動の要否が表示されます。変更を反映するには実行中のセッションを終了し、Serverを停止してから起動し直してください。自動再起動は行いません。

外部から起動するローカルサーバーは `--allow-insecure=*:session_discovery` を付けて起動してください。この設定によりローカルクライアントからセッションのメタデータが見えるため、信頼できないネットワークインターフェースでは使用しないでください。

### SSH でリモート Inspector を開く

1. 信頼できるリモートホストで、Inspector プラグインを有効にした Appium を `127.0.0.1`、標準ベースパス `/` で起動します。既存セッションの選択には、リモート側でセッション検出も有効にしてください。
2. 信頼済みワークスペースで、サイドバーの **サーバー設定** またはコマンドパレットの **SSH でリモート Inspector を開く** を選びます。接続先（DNS 名または IPv4、必要なら先頭に `user@`）とリモートの Appium ポート（既定 4723）を入力します。
3. **Inspector を開く** または **セッションを選択** で接続します。作成したセッションは必要に応じて終了してからタブを閉じてください。タブを閉じると SSH のみ切断します。通常の接続先やローカル Server の操作は変わりません。

PATH 上の OpenSSH、SSH ポート 22、known_hosts に登録済みの確認済みホスト鍵、既定の鍵またはエージェントによる公開鍵認証、ポート転送の許可が必要です。SSH 設定ファイルと対話入力は使用しません。接続中は同じ PC の他のプロセスも転送ポートを利用できます。SSH タブは一時利用専用で、タブ復元、Inspector 設定の保存、クリップボード連携は無効です。

### クリップボード連携

貼り付けはInspectorタブでVS Codeの貼り付けコマンド（Macは `⌘V`、その他は `Ctrl+V`）を実行したときにだけクリップボードを読み取ります。ユーザー設定の `appiumInspectorBridge.clipboard.enabled` をオフにすると、Inspector、セッションID、Capabilities、ドライバーコマンドを含む拡張機能のコピー・貼り付け連携が停止します。既定はオンです。

### コマンドと接続状態

コマンドパレットで `Appium Inspector Bridge` を検索します。**初回セットアップ** では環境チェック、必要なツールの導入案内、起動の順に進みます。

**Appium ドライバーを管理** をサイドバーまたはコマンドパレットから開くと、Android の UiAutomator2 と、macOS の場合は iOS の XCUITest が選べます。未導入ならインストール、導入済みなら現在のバージョンと更新操作が表示されます。信頼済みのワークスペースで Server を停止し、対象の Appium とコマンドを確認して実行してください。更新では `--unsafe` を指定しません。処理後に導入バージョンを再確認します。クリップボード連携が有効なら、コマンドのコピーだけも可能です。

- ステータスバーで接続状態を確認できます。クリックするとサイドバーが開きます。接続済みでもセッションが開始できるとは限りません。
- **Server を起動** はInspectorを開かずに接続先を確認し、必要な場合に起動します。停止できるのは拡張機能が起動したServerだけです。
- **端末を選択して開く** と **Inspector タブを切り替え** で端末やセッションを切り替えられます。**接続先を管理** と **再接続** も利用できます。
- エラー時には対処ボタンが表示されます。**マスキング済みログを保存** で今回の起動中に記録した直近のログを保存できます。共有前に内容を確認してください。
- 信頼済みのワークスペースで、サイドバーまたはコマンドパレットの **診断レポートを作成** から、GitHub Issues 用の英語の Markdown を保存できます。接続先の応答状況、ローカルの Appium・プラグイン・ドライバー、拡張機能ホストの OS と Node.js、VS Code と拡張機能のバージョン、端末の状態別台数、直近のエラー分類（最大20件）を記載します。ログ原文、接続先 URL、端末名、識別子、独自ドライバー名は記載しません。自動投稿は行いません。共有前に内容を確認してください。

### サイドバーの操作

環境チェック、ドライバー管理、診断レポートとログの保存は **環境チェック・診断** にあります。Tab キーで項目を移動し、Enter または Space でセクションを開閉できます。起動キャンセルボタンが表示されている間は Esc でもキャンセルできます。セッション一覧の更新後も同じセッションの接続ボタンにフォーカスを残し、対象がなくなった場合は一覧更新ボタンに戻します。

### バックグラウンドでの更新

接続中は5秒ごとに状態を確認します。未接続が続くと確認間隔を15秒、30秒、60秒に延ばします。拡張機能が Server の起動を待っている間は、別途1秒ごとに応答を確認します。

VS Code ウィンドウがフォーカスを失うと、接続確認は60秒間隔になり、端末とセッションの自動更新は休止します。フォーカスが戻ると接続を確認し、表示中で自動更新が有効な一覧を更新します。外部 Server を起動した直後など、すぐに確認したい場合は **再接続** を選んでください。

起動前チェックでは、同じ Appium 実行ファイルと作業ディレクトリで成功した環境チェック結果を30秒間再利用します。手動の **環境チェック** とインストール後の確認は毎回実行します。

環境チェックでは別の Node.js プロセスでインストール済みドライバーを読み込み、指定のクラスが利用できるか確認します。セッションは作成しません。読み込みに失敗した場合や確認できない場合は警告を表示し、ほかのドライバーは引き続き利用できます。

### 起動をキャンセルする

端末の起動待ち、起動前チェック、Server の応答待ち中は、サイドバーの **起動をキャンセル** またはコマンドパレットの **Server を停止** で中断できます。今回起動した Appium Server は終了を待ちます。起動済みの仮想端末は停止しません。外部 Server は停止しません。起動済みの管理対象 Server を停止するときは、従来どおり確認画面が表示されます。

### 問題が見つかったとき

**環境チェック** は Appium とプラグインのほか、端末一覧と接続先ポートも確認します。

- Appium 3 または Inspector プラグインが不足している場合は、結果から対象をインストールできます。
- ポート使用中の場合は、まず URL とベースパスを確認してください。環境チェックの **別ポートを選択** は接続先だけを変更します。起動失敗時の同じ操作は選択端末とベースパスを維持して起動を再試行します。
- 未承認の Android 端末には **USB デバッグの許可方法**、adb が見つからない場合には **SDK 設定を確認** を表示します。案内に沿って対応し、**端末を再確認** を選びます。
- 起動タイムアウト時は **再試行** または **ログを表示** を選べます。セッション検出が無効な場合は設定を開けます。外部 Server の設定は起動元で変更してください。

## 端末とCapabilities

信頼済みワークスペースで端末欄を開いている間、5秒ごとに一覧を更新します。自動更新は **詳細設定 → 5秒ごとに端末を更新** で停止できます。選択した端末が一覧から消えると選択とJSON表示が解除されます。

起動中の端末を先に表示します。同じワークスペースを開くと、前回選んだ OS、バージョン、端末を一覧から復元します。復元だけでは接続しません。接続時には端末起動、起動待機、Server 起動、接続の進捗を表示します。

**端末** で端末一覧を更新し、端末を選ぶと `platformName`、`appium:automationName`、`appium:udid`、`appium:deviceName` を含むJSONを生成できます。

**OS** と **バージョン** で端末を絞り込めます。端末はOSごとに新しいバージョンから並び、同じグループ内で端末名が重複するときだけIDの末尾を表示します。

Android SDK の `emulator -list-avds` が利用できる場合、停止中の仮想端末（AVD）も表示します。接続状態を確認できない場合は「状態不明」と表示します。未接続の AVD では `appium:udid` の代わりに `appium:avd` を生成します。端末一覧の更新や選択だけでは起動しません。

**起動して接続** を押すと、選択した Android 仮想端末または iOS シミュレーターの起動を最大180秒待ち、必要に応じて Appium Server を起動して、公式 Inspector でセッションを自動開始します。Android 実機は電源を入れて USB デバッグを許可しておいてください。キャンセルしても起動済みの端末は停止しません。

Android 端末またはエミュレーターで対象アプリを前面に表示し、サイドバーでその端末を選んで **Capabilities → 現在のアプリを取得** を押します。選択した端末にだけ adb で問い合わせ、`appium:appPackage` と `appium:appActivity` を JSON に追加します。取得だけでは Server やセッションは起動しません。

アプリや画面を切り替えたら、もう一度取得してください。**アプリ情報をクリア** で端末情報だけに戻せます。現在の Activity が直接起動できない場合は、Inspector でアプリの起動用 Activity に変更してください。

**Capabilities → Inspector で編集** を押すと、必要に応じてAppium Serverを起動し、端末情報と接続先を入力した新しいタブを開きます。端末選択やAttachで開いたタブには、取得できたOSと端末名が表示されます。自動入力に対応しないプラグインでは **JSONをコピー** を使えます。公式Inspectorで対象アプリに応じて次を追加し、セッションを開始してください。

- Android: `appium:app`、`appium:appPackage`、`appium:appActivity`
- iOS: `appium:app` または `appium:bundleId`

Androidは `adb devices -l`、iOSシミュレーターはmacOSの `xcrun simctl` を使います。一覧の更新が端末を起動したり、アプリをインストールしたりすることはありません。

## Capabilities の検証

サイドバーの **Capabilities → Capabilities の検証・プリセット** に JSON を 1 組入力するか、エディターで JSON を選択して **Appium Inspector Bridge: Capabilities を検証** を実行します。選択範囲がない場合はファイル全体が対象です。検証だけでは入力は保存されず、Inspector や Appium Server にも送信されません。

端末から生成した JSON は自動で検証します。必須項目の `platformName` と `appium:automationName`、接頭辞、主要な項目の型や組み合わせを確認します。`appium:options` 内では `automationName` のように接頭辞を省略します。リクエスト全体やドライバー固有のすべての制約は検証対象外です。

### プリセットの管理

1. **プリセットとして保存** で検証済みの JSON に名前を付けます。端末から生成した JSON も **端末の JSON をプリセットに保存** から保存できます。
2. **プリセットを管理** から、現在の接続先のプリセットを選びます。検証欄に読み込んで編集し、同名で保存すると上書き確認が表示されます。別名での保存、名前変更、削除もできます。
3. Inspector で使うには、管理メニューの **JSON をコピー** から公式 Inspector の JSON 編集欄に貼り付けます。クリップボード連携が無効な場合、この操作は表示されません。

信頼済みのワークスペースで、接続先 URL ごとに VS Code の SecretStorage に保存します。一時利用中や Capabilities の永続化が無効なときは、既存のプリセットを残したまま読み書きを停止します。Inspector の保存データを削除すると対象のプリセットも削除されます。

## Inspector タブの復元

VS Code が前回のエディターを開き直すと、信頼済みのワークスペースでは各タブの接続先を確認し、同じタブに Inspector を表示します。Server が停止中の場合は、Inspector プラグインを有効にして Server を起動し、タブ内の **再接続** を押してください。Server の起動、セッションの作成や再 Attach は自動で行いません。未保存の編集内容は復元されません。サイドバーの端末選択はタブとは別に復元されます。

タブの復元情報には参照 ID のみを記録し、接続先 URL は SecretStorage に保存します。タブを閉じても URL は保持されます。接続先ごとまたは全接続先の保存データを削除すると、対応する復元情報も無効になります。一時利用中のタブは復元されません。

## Inspectorの保存データ

サイドバーの **詳細設定 → Inspectorの保存データ** で現在の保存方針を確認できます。**保存設定・一時利用モード** から次のユーザー設定を変更できます。

| 設定 | 既定値 | 動作 |
|---|---|---|
| `appiumInspectorBridge.storage.restoreTabs` | オン | VS Code 再起動時に Inspector タブを復元します。 |
| `appiumInspectorBridge.storage.persistCapabilities` | オン | オフにすると保存済みのCapability Setsを読み込まず、新しい変更も保存しません。以前のセットは再びオンにすると利用できます。 |
| `appiumInspectorBridge.storage.temporaryMode` | オフ | オンにすると、他の保存設定にかかわらず、Inspectorの設定をSecretStorageから読み込まず、変更も保存しません。タブ名に「一時利用」と表示されます。 |

保存設定の変更後は、開いているタブからの保存を停止します。新しい設定を適用するにはInspectorタブを開き直してください。一時利用モードはInspectorの設定だけが対象です。接続先プロファイル、ログ、クリップボード、Appium側のセッションは別に管理されます。

**入力中の接続先のデータを削除** はServer URL欄の接続先だけを、**全接続先のデータを削除** はすべての接続先を対象にします。確認後、SecretStorage内のCapability Sets、ジェスチャー、接続設定、表示設定を削除します。この操作は取り消せません。接続先プロファイルは残ります。SecretStorageを共有する全ウィンドウの対象タブは保存を停止しますが、表示中のデータはタブを閉じるまで残ります。保存を再開するにはタブを開き直してください。SecretStorageのキー一覧取得に未対応のVS Codeでは、接続先ごとの削除を使うか、VS Codeを更新してください。

## 保存と注意点

拡張機能の出力パネルでは、検出したパスワード、アクセストークン、APIキー、Authorizationヘッダーの値、セッションID、端末のUDIDを `[REDACTED]` に置き換えます。項目名のない値や独自形式のログは検出できないことがあります。Issueに貼り付ける前に内容を確認してください。Appium自体が保存するログファイルは対象外です。

公式Inspectorの **Save As** で保存したCapability Sets、設定、保存済みジェスチャーは、Server URLごとにVS Code SecretStorageへ保存されます。未保存の編集内容や実行中セッションは復元されません。

Server停止時には確認ダイアログを表示します。

本拡張はAppiumチームの公式製品ではありません。公式プラグインはApache-2.0、本拡張はMITライセンスです。
