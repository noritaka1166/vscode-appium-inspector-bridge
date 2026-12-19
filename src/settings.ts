import type * as vscode from 'vscode';

export const settingsPrefix = 'appiumInspectorBridge.settings.v1:';
export interface StoragePolicy {
  temporary: boolean;
  capabilities: boolean;
}

export const settingKeys = [
  'PREFERRED_LANGUAGE',
  'PREFERRED_THEME',
  'SAVED_SESSIONS',
  'SET_SAVED_GESTURES',
  'SERVER_ARGS',
  'SESSION_SERVER_PARAMS',
  'SESSION_SERVER_TYPE',
  'SAVED_FRAMEWORK',
  'VISIBLE_PROVIDERS',
];

export function validateSettings(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid Inspector settings');
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!settingKeys.includes(key) || typeof entry !== 'string')
      throw new Error('Invalid Inspector setting');
    JSON.parse(entry);
    result[key] = entry;
  }
  if (JSON.stringify(result).length > 5_000_000)
    throw new Error('Inspector settings exceed 5 MB');
  return result;
}

export interface LoadedSettings {
  values: Record<string, string>;
  recovered: boolean;
}

/** Serializes SecretStorage writes and recovers safely from stale saved values. */
export class InspectorSettingsStore {
  private writes: Promise<void> = Promise.resolve();
  private readonly generations = new Map<string, symbol>();

  // Invalidate open tabs before queueing deletion. They must never repopulate cleared data.
  invalidate(key?: string): void {
    if (key === undefined) this.generations.clear();
    else this.generations.delete(key);
  }

  async clear(serverUrl?: string): Promise<void> {
    const key =
      serverUrl === undefined ? undefined : settingsPrefix + serverUrl;
    this.invalidate(key);
    const deletion = this.writes.then(async () => {
      if (key) return this.secrets.delete(key);
      const keys = await this.secrets.keys();
      for (const name of keys) {
        if (name.startsWith(settingsPrefix)) await this.secrets.delete(name);
      }
    });
    this.writes = deletion.catch(() => undefined);
    return deletion;
  }

  get canClearAll(): boolean {
    return typeof this.secrets.keys === 'function';
  }

  async open(serverUrl: string, policy: StoragePolicy) {
    const key = settingsPrefix + serverUrl;
    const generation = this.generations.get(key) ?? Symbol();
    this.generations.set(key, generation);
    const current = () => this.generations.get(key) === generation;
    const keys = policy.capabilities
      ? settingKeys
      : settingKeys.filter((name) => name !== 'SAVED_SESSIONS');
    const loaded = policy.temporary
      ? { values: {}, recovered: false }
      : await this.load(key);
    const visible = (values: Record<string, string>) =>
      Object.fromEntries(
        Object.entries(values).filter(([name]) => keys.includes(name)),
      );
    return {
      current,
      keys,
      recovered: loaded.recovered,
      values: current() ? visible(loaded.values) : {},
      save: async (values: unknown) => {
        if (!current() || policy.temporary) return;
        if (!values || typeof values !== 'object' || Array.isArray(values))
          throw new Error('Invalid Inspector settings');
        const changes = Object.entries(values).filter(
          ([name]) => policy.capabilities || name !== 'SAVED_SESSIONS',
        );
        if (!changes.length) return;
        const saved = await this.save(key, Object.fromEntries(changes));
        if (current()) return visible(saved);
      },
    };
  }

  constructor(private readonly secrets: vscode.SecretStorage) {}

  async load(key: string): Promise<LoadedSettings> {
    await this.writes;
    return this.read(key);
  }

  private async read(key: string): Promise<LoadedSettings> {
    const saved = await this.secrets.get(key);
    if (!saved) return { values: {}, recovered: false };
    try {
      return { values: validateSettings(JSON.parse(saved)), recovered: false };
    } catch {
      return { values: {}, recovered: true };
    }
  }

  async save(key: string, values: unknown): Promise<Record<string, string>> {
    if (!values || typeof values !== 'object' || Array.isArray(values))
      throw new Error('Invalid Inspector settings');
    const changes = Object.entries(values);
    // Read inside the queue so simultaneous tabs merge against the last committed write.
    const write = this.writes.then(async () => {
      const { values: current } = await this.read(key);
      for (const [name, value] of changes) {
        if (
          !settingKeys.includes(name) ||
          (value !== null && typeof value !== 'string')
        )
          throw new Error('Invalid Inspector setting');
        if (value === null) delete current[name];
        else current[name] = value;
      }
      const merged = validateSettings(current);
      await this.secrets.store(key, JSON.stringify(merged));
      return merged;
    });
    this.writes = write.then(
      () => undefined,
      () => undefined,
    );
    return write;
  }

  async flush(): Promise<void> {
    await this.writes;
  }
}

/** Adds the endpoint used by Inspector's Attach to Session flow without trusting stale JSON. */
export function withAttachServer(
  values: Record<string, string>,
  serverUrl: string,
): Record<string, string> {
  let previous: Record<string, unknown> = {};
  try {
    if (values.SESSION_SERVER_PARAMS) {
      const parsed: unknown = JSON.parse(values.SESSION_SERVER_PARAMS);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
        previous = parsed as Record<string, unknown>;
    }
  } catch {
    // The surrounding settings are valid, but this individual Inspector value is stale.
  }
  const existingRemote = previous.remote;
  const remote =
    existingRemote &&
    typeof existingRemote === 'object' &&
    !Array.isArray(existingRemote)
      ? (existingRemote as Record<string, unknown>)
      : {};
  const server = new URL(serverUrl);
  return {
    ...values,
    SESSION_SERVER_PARAMS: JSON.stringify({
      ...previous,
      remote: {
        ...remote,
        hostname: server.hostname,
        port: server.port || '80',
        path: server.pathname || '/',
      },
    }),
    SESSION_SERVER_TYPE: JSON.stringify('remote'),
  };
}
