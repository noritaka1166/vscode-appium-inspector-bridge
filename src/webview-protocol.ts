/**
 * Messages accepted from the launcher webview.
 *
 * Webview messages are untrusted runtime values. Keep the parser here rather
 * than relying on TypeScript casts at the VS Code extension boundary.
 */
export const launcherMessageTypes = [
  'savePreset',
  'managePresets',
  'validateCapabilities',
  'detectApp',
  'deviceCapabilities',
  'copyCapabilities',
  'connectDevice',
  'openDevice',
  'listDevices',
  'listSessions',
  'pollSessions',
  'openRemote',
  'serverProfiles',
  'attachSession',
  'startOfficial',
  'openOfficial',
  'watchServer',
  'reconnect',
  'installOfficial',
  'installAppium',
  'showDriverGuide',
  'checkEnvironment',
  'ready',
  'stopServer',
  'cancelStartup',
  'pollDevices',
  'switchTab',
  'exportDiagnostics',
  'exportLogs',
  'setupWizard',
  'manageTrust',
  'authorizeDevice',
  'checkSdk',
  'retryStartup',
  'choosePort',
  'changePort',
  'showOutput',
  'discoverySettings',
  'storageSettings',
  'clearServerSettings',
  'clearAllSettings',
] as const;

type LauncherMessageType = (typeof launcherMessageTypes)[number];
type ServerMessageType = Extract<
  LauncherMessageType,
  | 'managePresets'
  | 'startOfficial'
  | 'openOfficial'
  | 'watchServer'
  | 'reconnect'
  | 'listSessions'
  | 'pollSessions'
  | 'clearServerSettings'
  | 'serverProfiles'
>;
type DeviceMessageType = Extract<
  LauncherMessageType,
  'deviceCapabilities' | 'copyCapabilities'
>;
type AttachMessageType = Extract<LauncherMessageType, 'attachSession'>;

export type LauncherMessage =
  | { type: 'startServer' | 'selectDevice'; serverUrl: string }
  | {
      type: 'connectDevice' | 'openDevice';
      deviceId: string;
      serverUrl: string;
    }
  | { type: 'savePreset'; serverUrl: string; text: string }
  | { type: 'validateCapabilities'; text: string; revision: number }
  | { type: 'detectApp'; deviceId: string }
  | { type: DeviceMessageType; deviceId: string }
  | { type: AttachMessageType; serverUrl: string; sessionId: string }
  | { type: ServerMessageType; serverUrl: string }
  | {
      type: Exclude<
        LauncherMessageType,
        | 'savePreset'
        | 'validateCapabilities'
        | 'detectApp'
        | DeviceMessageType
        | ServerMessageType
        | AttachMessageType
        | 'connectDevice'
        | 'openDevice'
      >;
    };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const nonEmptyString = (
  value: Record<string, unknown>,
  key: 'deviceId' | 'serverUrl' | 'sessionId',
): string | undefined => {
  const candidate = value[key];
  return typeof candidate === 'string' && candidate.trim().length > 0
    ? candidate
    : undefined;
};

/** Returns undefined for malformed or unsupported messages. */
export function parseLauncherMessage(
  value: unknown,
): LauncherMessage | undefined {
  if (!isRecord(value) || typeof value.type !== 'string') return undefined;
  switch (value.type) {
    case 'savePreset': {
      const serverUrl = nonEmptyString(value, 'serverUrl');
      return serverUrl && typeof value.text === 'string'
        ? { type: value.type, serverUrl, text: value.text }
        : undefined;
    }
    case 'validateCapabilities':
      return typeof value.text === 'string' &&
        typeof value.revision === 'number' &&
        Number.isSafeInteger(value.revision)
        ? { type: value.type, text: value.text, revision: value.revision }
        : undefined;
    case 'connectDevice':
    case 'openDevice':
    case 'detectApp':
    case 'deviceCapabilities':
    case 'copyCapabilities':
      return parseDeviceMessage(value.type, value);
    case 'watchServer':
    case 'serverProfiles':
      return typeof value.serverUrl === 'string'
        ? { type: value.type, serverUrl: value.serverUrl }
        : undefined;
    case 'managePresets':
    case 'clearServerSettings':
    case 'pollSessions':
    case 'listSessions':
    case 'startOfficial':
    case 'openOfficial':
    case 'reconnect': {
      const serverUrl = nonEmptyString(value, 'serverUrl');
      return serverUrl ? { type: value.type, serverUrl } : undefined;
    }
    case 'attachSession': {
      const serverUrl = nonEmptyString(value, 'serverUrl');
      const sessionId = nonEmptyString(value, 'sessionId');
      return serverUrl && sessionId
        ? { type: value.type, serverUrl, sessionId }
        : undefined;
    }
    case 'installOfficial':
    case 'installAppium':
    case 'showDriverGuide':
    case 'checkEnvironment':
    case 'listDevices':
    case 'ready':
    case 'cancelStartup':
    case 'stopServer':
    case 'storageSettings':
    case 'clearAllSettings':
    case 'discoverySettings':
    case 'pollDevices':
    case 'openRemote':
    case 'switchTab':
    case 'exportDiagnostics':
    case 'exportLogs':
    case 'setupWizard':
    case 'manageTrust':
    case 'authorizeDevice':
    case 'checkSdk':
    case 'retryStartup':
    case 'choosePort':
    case 'changePort':
    case 'showOutput':
      return { type: value.type };
    default:
      return undefined;
  }
}

function parseDeviceMessage(
  type:
    | 'connectDevice'
    | 'openDevice'
    | 'detectApp'
    | 'deviceCapabilities'
    | 'copyCapabilities',
  value: Record<string, unknown>,
): LauncherMessage | undefined {
  const deviceId = nonEmptyString(value, 'deviceId');
  if (!deviceId) return undefined;
  if (type !== 'connectDevice' && type !== 'openDevice')
    return { type, deviceId };
  const serverUrl = nonEmptyString(value, 'serverUrl');
  return serverUrl ? { type, deviceId, serverUrl } : undefined;
}
