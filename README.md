# Appium Inspector Bridge

[![CI](https://img.shields.io/github/actions/workflow/status/noritaka1166/vscode-appium-inspector-bridge/ci.yml?branch=main&label=CI)](https://github.com/noritaka1166/vscode-appium-inspector-bridge/actions/workflows/ci.yml)
[![Marketplace version](https://vsmarketplacebadges.dev/version/noritaka1166.appium-inspector-bridge.svg)](https://marketplace.visualstudio.com/items?itemName=noritaka1166.appium-inspector-bridge)
[![Installs](https://vsmarketplacebadges.dev/installs/noritaka1166.appium-inspector-bridge.svg)](https://marketplace.visualstudio.com/items?itemName=noritaka1166.appium-inspector-bridge)
[![Marketplace rating](https://vsmarketplacebadges.dev/rating/noritaka1166.appium-inspector-bridge.svg)](https://marketplace.visualstudio.com/items?itemName=noritaka1166.appium-inspector-bridge&ssr=false#review-details)
[![License](https://img.shields.io/github/license/noritaka1166/vscode-appium-inspector-bridge)](LICENSE)

[Install from Marketplace](https://marketplace.visualstudio.com/items?itemName=noritaka1166.appium-inspector-bridge) · [日本語版 README](README.ja.md) · [Changelog](CHANGELOG.md) · [Report an issue](https://github.com/noritaka1166/vscode-appium-inspector-bridge/issues)

Appium Inspector Bridge is an unofficial VS Code extension that opens the official Appium Inspector in an editor tab. Select a device and choose **Start and Connect** to boot an emulator or simulator, start Appium if needed, and open a session.

![Select an Android 16 device in VS Code and inspect the Network & internet element in Appium Inspector](docs/demo/inspector.gif)

[Watch the 13-second demo in MP4](docs/demo/inspector.mp4) · [View a screenshot](media/inspector-hero.png)

## Features

- Filter Android devices, Android virtual devices (AVDs), and iOS simulators by platform and OS version. Restore the last selection when you reopen the workspace.
- Boot stopped emulators and simulators and follow startup through four stages.
- Generate capabilities, detect the foreground Android app, validate JSON, and save presets per server.
- Manage local Appium servers and drivers, and switch between named server profiles.
- Attach to running sessions, compare Inspector tabs side by side, or connect to a remote server over SSH.
- Save Inspector settings in VS Code SecretStorage or use temporary mode.
- Use English or Japanese controls and copy and paste in Inspector.

## Quick start

1. In a trusted workspace, open **Appium Inspector Bridge** from the Activity Bar. The shortcut is `⌘⌥A` on macOS or `Ctrl+Alt+A` on Windows and Linux.
2. Choose **Initial Setup → Start Setup Wizard** to check Appium 3, the official Inspector plugin, and your driver. After setup, look under **Advanced Settings** for the wizard.
3. Under **Devices**, filter by platform and version and select a device.
4. Choose **Start and Connect**. Follow device startup, readiness, server startup, and connection in the sidebar. End the session in Inspector when you finish.

| Goal | Sidebar action |
| --- | --- |
| Set an app or edit capabilities before starting a session | **Capabilities → Edit in Inspector** |
| Open Inspector without selecting a device | **Server Settings → Start and Open a New Inspector Tab** |
| Open Inspector on an existing server | **Server Settings → Open in a New Inspector Tab** |
| Use an existing session | **Running Sessions → Refresh Sessions → Attach** |

The gear icon opens **Server Settings**. If you run Appium externally, start it with `--use-plugins=inspector`. The UI lives at `/inspector` even with a base path such as `/wd/hub`. Enter the actual base path in Inspector’s Server Details.

## Requirements

### Required for every platform

- Desktop VS Code 1.96 or later. The Server URL field accepts loopback HTTP only. For a remote server, use the separate SSH command. VS Code Remote - SSH, browser VS Code and automatic container forwarding are unsupported.
- A supported Node.js version and npm 10 or later. Appium 3 supports Node.js `^20.19.0`, `^22.12.0`, or `>=24.0.0`; an active LTS release is recommended. Start VS Code from an environment where both `node` and `npm` are available on `PATH`.
- Appium 3, the official Inspector plugin, and an Appium driver for the platform you intend to inspect.

The extension checks these Appium components and can install Appium 3 and the official Inspector plugin from **Initial Setup** after confirmation. It does not bundle them in the VSIX, so they remain compatible with your Node.js installation and can be updated independently.

### Workspace-local Appium

In a trusted workspace, the extension first looks for `node_modules/.bin/appium` in the active editor's workspace folder, then in the other workspace folders. When found, it uses that local Appium for Environment Check, starting the server, and installing the Inspector plugin. This lets a repository keep its Appium and driver versions in `package.json`; run your package manager's install step before opening the Inspector. If no workspace-local launcher exists, the extension falls back to `appium` on `PATH`.

### Android

- Android SDK Platform-Tools, including `adb` on `PATH` (or configured with `ANDROID_HOME` / `ANDROID_SDK_ROOT`).
- A connected Android device or a configured AVD. Install Android Emulator from the Android SDK to list and start AVDs.
- The UiAutomator2 driver: `appium driver install uiautomator2`.

### iOS

- macOS with Xcode and Xcode Command Line Tools installed.
- An available iOS Simulator, or an iOS device configured for Xcode development and code signing.
- The XCUITest driver: `appium driver install xcuitest`.

The extension can list iOS simulators through `xcrun simctl`, but it cannot bundle Xcode, the Android SDK, device images, or signing credentials. Install those platform tools before creating a session.

On Windows, the extension supports the npm `.cmd` launchers used by standard Node.js installations.

## Connections and sessions

### Server profiles

Enter a local server URL and choose **Save or Switch Server** to give it a name. Use the same button to select, add, rename, edit URLs, reorder or delete profiles. Names and URLs are stored in local VS Code extension state. Switching checks the new endpoint and leaves existing Inspector tabs connected to their original servers.

### Attach to a running session

Enable **Refresh every 10 seconds** to refresh the list while it is visible. Changing the URL or encountering a discovery error turns off automatic refresh.

Open **Running Sessions** in the sidebar and select **Refresh Sessions**. Choose **Attach** for the target session to open a new Inspector tab. If Inspector cannot fill in the ID, choose **Copy Session ID** in the VS Code notification and paste it into **Attach to Session**. Attach never copies the ID automatically.

Appium 3 protects the session list behind its `session_discovery` insecure feature. Discovery is off by default for managed servers. Go to **Running Sessions → Session Discovery Settings**, enable `appiumInspectorBridge.sessionDiscovery.enabled` in user settings and confirm the first start with discovery enabled. The sidebar shows the launch setting and whether a restart is needed. End active sessions, then stop and start the server to apply changes. The extension does not restart it automatically.

For an externally started local server, add `--allow-insecure=*:session_discovery` to its start command. This makes session metadata visible to local clients, so do not use it on an untrusted network interface.

### Remote Inspector over SSH

1. On a trusted remote host, run Appium with the Inspector plugin on `127.0.0.1` using the default base path `/`. Session selection also requires session discovery on that server.
2. In a trusted local workspace, choose **Open Remote Inspector via SSH** from **Server Settings** in the sidebar or from the Command Palette. Enter a DNS name or IPv4 address, optionally prefixed with `user@`, and the remote Appium port (default 4723).
3. Confirm **Open Inspector** or **Select Session**. Closing the temporary tab disconnects SSH. End any sessions you created before closing. The local server controls and selected URL remain unchanged.

Requires OpenSSH on PATH, port 22, a verified host key in known_hosts, public-key authentication via a default key or agent, and local forwarding permission. SSH configuration files and interactive prompts are disabled. Only connect to trusted servers. Other local processes can use the forwarded port while connected. These tabs do not restore, persist Inspector settings or support the clipboard bridge.

### Clipboard integration

The extension reads the clipboard only through the VS Code paste command in an active Inspector tab (`Cmd+V` on macOS or `Ctrl+V` elsewhere). Turn off the user setting `appiumInspectorBridge.clipboard.enabled` to disable clipboard integration for Inspector, session IDs, capabilities and driver commands. It is enabled by default.

### Commands and connection status

Search for `Appium Inspector Bridge` in the Command Palette. **Setup Wizard** checks the environment, guides installation and offers to launch Inspector.

Open **Manage Appium Drivers** from the sidebar or Command Palette to install UiAutomator2 for Android or XCUITest for iOS (macOS only). Installed drivers show the current version and an update action. Stop your servers and review the Appium executable and command before confirming in a trusted workspace. Updates omit `--unsafe`. The extension verifies installed versions after execution. If clipboard integration is enabled, you can choose **Copy Command** instead of running it.

- Click the connection indicator in the status bar to open the sidebar. A connected server may still be unable to start a session.
- **Start Server** checks the selected endpoint and starts Appium if needed without opening Inspector. **Stop Server** only stops an extension-managed server.
- Use **Select Device and Open**, **Switch Inspector Tab**, **Manage Server Profiles** or **Reconnect** to move between devices and servers.
- Errors include recovery actions. **Export Redacted Logs** saves recent output from the current extension host. Review the file before sharing.
- **Create Diagnostic Report** in the sidebar or Command Palette saves a Markdown file for GitHub Issues in a trusted workspace. It checks the selected server, local Appium tools and connected devices. The report includes extension host OS and Node.js versions, VS Code and extension versions, device counts and the last 20 matching error categories. It omits raw logs, server URLs, device names, identifiers and custom driver names. Review before sharing. Nothing is posted automatically.

### Sidebar navigation

Open **Environment & Diagnostics** to check the environment, manage drivers or export logs and reports. Use Tab to move between controls and Enter or Space to toggle sections. Press Escape while Cancel Startup is available to cancel. Session refreshes preserve focus on the same session or return it to Refresh Sessions if that session disappears.

### Background refresh

The extension checks connected servers every five seconds. After consecutive failures it waits 15, 30 and then 60 seconds between checks. During managed server startup, a separate readiness check runs once per second.

When the VS Code window loses focus, connection checks slow to once per minute and automatic device and session refreshes pause. Returning to the window refreshes the connection and visible lists with automatic refresh enabled. Choose **Reconnect** to check immediately after starting an external server.

Preflight reuses successful environment checks for 30 seconds for the same Appium executable and working directory. Manual **Environment Check** and post-installation checks always run fresh.

Environment Check loads installed driver modules in a separate Node.js process and checks their exported classes without starting a session. A failed or unverified driver shows a warning. Other drivers remain usable.

### Cancel startup

While waiting for a device, running preflight checks, or waiting for the server to respond, choose **Cancel Startup** in the sidebar or **Stop Server** in the Command Palette. The extension waits for any Appium Server it just started to exit. Emulators and simulators stay running. External servers remain running. Stopping an already running managed server still requires confirmation.

### Recovering from errors

**Environment Check** also checks the device list and selected server port.

- Install missing Appium 3 or Inspector components directly from the results.
- If the port is occupied, verify the URL and base path. **Choose Another Port** in the check results only updates the endpoint. After a failed launch, it retries with the selected device and original base path.
- For unauthorized Android devices, use **USB Debugging Instructions**. If adb is missing, use **Check SDK Settings**. After following the guidance, choose **Refresh Devices**.
- After a startup timeout, choose **Retry** or **Show Logs**. If session discovery is disabled, open its settings. Configure external servers where they were started.

## Devices and capabilities

In trusted workspaces, the device list refreshes every five seconds while its section is visible. To pause updates, uncheck **Advanced Settings → Refresh devices every 5 seconds**. Disconnecting the selected device clears the selection and JSON preview.

Running devices appear first. Reopening the workspace restores the last platform, version and device when available, without starting a session. The connection dialog tracks device startup, readiness, server startup and connection.

Open **Devices** and select the refresh icon. The extension lists connected Android devices, configured Android virtual devices (AVDs), and available iOS simulators, then generates a JSON template with `platformName`, `appium:automationName`, `appium:udid`, and `appium:deviceName`.

Filter by **Platform** and **Version**. Devices are grouped by platform and version, newest first. Only duplicate names in the same group show an ID suffix.

When the Android SDK command `emulator -list-avds` is available, the list includes stopped AVDs. Unverified states appear as unknown. Unconnected AVDs use `appium:avd` instead of `appium:udid`. Refreshing or selecting a device does not start it.

Choose **Start and Connect** to boot the selected Android emulator or iOS simulator, wait up to 180 seconds for readiness, start Appium Server if needed, and automatically start a session in the official Inspector. Physical Android devices must already be powered on and authorized for debugging. Cancelling does not shut down a started device.

On an Android device or emulator, bring the target app to the foreground. Select that device in the sidebar and choose **Capabilities → Detect Current App**. The extension queries only the selected device through adb and adds `appium:appPackage` and `appium:appActivity` to the JSON preview. Detection does not start a server or session.

Detect again after switching apps or screens. Use **Clear App Details** to return to device-only capabilities. If the foreground activity cannot be launched directly, edit the activity in Inspector to use the app’s launcher activity.

Choose **Capabilities → Edit in Inspector** to start Appium Server if needed and open a new tab with the endpoint and capabilities filled in. Device and Attach tabs show the platform and device name when available. Use **Copy JSON** if your plugin does not support prefilling. Review the capabilities and add any target application details before starting the session in Inspector.

- Android: `appium:app`, `appium:appPackage`, and `appium:appActivity`
- iOS: `appium:app` or `appium:bundleId`

Android uses `adb devices -l`; configure `PATH`, `ANDROID_HOME`, or `ANDROID_SDK_ROOT` if needed. iOS simulator listing uses `xcrun simctl` on macOS. Refreshing the list does not start devices or install apps.

## Validate capabilities

Enter one JSON capability set under **Capabilities → Validate Capabilities & Presets** in the sidebar, or select JSON in the editor and run **Appium Inspector Bridge: Validate Capabilities**. With no selection the command checks the entire file. Validation alone does not save input or send it to Inspector or Appium Server.

Device templates are checked automatically. Checks cover the required `platformName` and `appium:automationName`, prefixes, common value types and conflicting settings. Inside `appium:options`, omit the prefix as in `automationName`. Full request wrappers and exhaustive driver-specific validation are outside the scope of these checks.

### Manage presets

1. Choose **Save as Preset** to name a validated JSON capability set, or **Save Device JSON as Preset** to save a generated template.
2. Use **Manage Presets** to select a preset for the current server. Load it into the validation field, edit it and save under the same name to confirm replacement or use another name for a copy. You can also rename or delete a preset.
3. Choose **Copy JSON** and paste into the official Inspector JSON editor. This action is hidden when clipboard integration is disabled.

Presets use VS Code SecretStorage per server URL in trusted workspaces. Temporary mode and disabled capability persistence suspend reads and writes without removing existing presets. Clearing saved Inspector data also removes presets for the selected server or all servers.

## Restore Inspector tabs

When VS Code reopens editors in a trusted workspace, the extension checks each endpoint and loads Inspector in the original tab. If the server is offline, start Appium with the Inspector plugin enabled and select **Reconnect** in that tab. Restoration does not start a server, create or attach to sessions, or recover unsaved edits. The sidebar restores device selection separately.

The webview state contains only a reference ID. The endpoint URL stays in SecretStorage after the tab closes. Clearing saved data for one or all endpoints invalidates the corresponding references. Temporary tabs are excluded.

## Saved Inspector data

Open **Advanced Settings → Saved Inspector Data** in the sidebar to check the current policy. Choose **Storage Settings and Temporary Mode** to change these user settings.

| Setting | Default | Behavior |
|---|---|---|
| `appiumInspectorBridge.storage.restoreTabs` | On | Restore Inspector tabs when VS Code restarts. |
| `appiumInspectorBridge.storage.persistCapabilities` | On | Turn off to skip loading and saving capability sets. Existing sets remain available when you turn it back on. |
| `appiumInspectorBridge.storage.temporaryMode` | Off | Turn on to skip reading and writing all Inspector settings in SecretStorage. This takes precedence over capability persistence. Tabs are labeled Temporary. |

Changing either setting stops writes from existing tabs. Reopen Inspector to apply the new policy. Temporary mode covers Inspector settings only. Server profiles, logs, clipboard access and Appium sessions are managed separately.

Choose **Delete Data for Current URL** to target the Server URL field or **Delete Data for All Servers** for every endpoint. After confirmation, the extension permanently deletes saved capability sets, gestures, connection settings and preferences from SecretStorage. Named server profiles remain. Affected tabs across windows sharing SecretStorage stop saving and may display old data until closed. Reopen the tabs to resume saving. If your VS Code version cannot list SecretStorage keys, delete one URL at a time or update VS Code.

## Settings and safety

The extension replaces recognized passwords, access tokens, API keys, Authorization values, session IDs and device UDIDs with `[REDACTED]` in its Output channel. Unlabeled values or custom formats may remain. Review logs before sharing them in an issue. This does not change files written by Appium itself.

The official Inspector's saved capability sets, preferences, saved gestures, and server details are saved per Server URL in VS Code SecretStorage. Save capability sets with **Save As** in the official UI, then select them from **Saved Capability Sets** later. Unsaved edits and active sessions are not restored.

Stopping a server requires confirmation. The connection monitor only checks server reachability and does not guarantee device or session health.

The extension does not bundle Appium Inspector. Its available features follow the installed official plugin version. This is not an Appium team product. The official plugin is Apache-2.0; this extension is MIT licensed.
