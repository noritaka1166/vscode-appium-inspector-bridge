import { createHash, randomUUID } from 'node:crypto';
import type * as vscode from 'vscode';

export const settingsPrefix = 'appiumInspectorBridge.settings.v1:';
const tabPrefix = 'appiumInspectorBridge.tab.v1:';
function tabId(version: string) {
  return createHash('sha256').update(version).digest('hex');
}
const presetPrefix = 'appiumInspectorBridge.presets.v1:';
function presetKey(version: string) {
  return presetPrefix + createHash('sha256').update(version).digest('hex');
}
const revisionKey = 'appiumInspectorBridge.deletionRevision';
function endpointRevision(key: string): string {
  return `${revisionKey}:${createHash('sha256').update(key).digest('hex')}`;
}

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

  private readonly versions = new Map<string, string>();
  private readonly listener?: vscode.Disposable;

  constructor(private readonly secrets: vscode.SecretStorage) {
    this.listener = secrets.onDidChange?.(({ key: changed }) => {
      if (!changed.startsWith(revisionKey)) return;
      for (const [key, version] of this.versions) {
        if (changed === revisionKey || changed === endpointRevision(key))
          void this.checkVersion(key, version).catch(() =>
            this.invalidate(key),
          );
      }
    });
  }

  dispose(): void {
    this.listener?.dispose();
  }

  // Separate generations prevent an in-flight write from overwriting a newly opened tab.
  private async dataKey(key: string): Promise<string> {
    const [all, endpoint] = await Promise.all([
      this.secrets.get(revisionKey),
      this.secrets.get(endpointRevision(key)),
    ]);
    return all || endpoint ? `${key}#${all ?? ''}:${endpoint ?? ''}` : key;
  }

  private async checkVersion(key: string, version: string): Promise<boolean> {
    if ((await this.dataKey(key)) === version) return true;
    if (this.versions.get(key) === version) this.invalidate(key);
    return false;
  }

  // Invalidate open tabs before queueing deletion. They must never repopulate cleared data.
  invalidate(key?: string): void {
    if (key === undefined) {
      this.generations.clear();
      this.versions.clear();
    } else {
      this.generations.delete(key);
      this.versions.delete(key);
    }
  }

  async clear(serverUrl?: string): Promise<void> {
    const key =
      serverUrl === undefined ? undefined : settingsPrefix + serverUrl;
    this.invalidate(key);
    const deletion = this.writes.then(async () => {
      if (key) {
        const previous = await this.dataKey(key);
        await this.secrets.store(endpointRevision(key), randomUUID());
        await this.secrets.delete(tabPrefix + tabId(previous));
        await this.secrets.delete(presetKey(previous));
        return this.secrets.delete(previous);
      }
      const keys = await this.secrets.keys();
      await this.secrets.store(revisionKey, randomUUID());
      for (const name of keys) {
        if (
          name.startsWith(tabPrefix) ||
          name.startsWith(presetPrefix) ||
          name.startsWith(settingsPrefix) ||
          name.startsWith(`${revisionKey}:`)
        )
          await this.secrets.delete(name);
      }
    });
    this.writes = deletion.catch(() => undefined);
    return deletion;
  }

  // Presets never enter the Inspector localStorage bridge.
  async presetSnapshot(url: string) {
    await this.writes;
    const base = settingsPrefix + url;
    const version = await this.dataKey(base);
    const key = presetKey(version);
    const raw = await this.secrets.get(key);
    const current = async () =>
      version === (await this.dataKey(base)) &&
      raw === (await this.secrets.get(key));
    return {
      raw,
      current,
      commit: (next: string | undefined, allowed: () => boolean) => {
        const write = this.writes.then(async () => {
          if (!(await current()) || !allowed()) return false;
          if (next === undefined) await this.secrets.delete(key);
          else await this.secrets.store(key, next);
          if (version === (await this.dataKey(base))) return true;
          await this.secrets.delete(key);
          return false;
        });
        this.writes = write.then(
          () => undefined,
          () => undefined,
        );
        return write;
      },
    };
  }

  async tabEndpoint(id: string) {
    if (!/^[a-f0-9]{64}$/.test(id)) return;
    await this.writes;
    const url = await this.secrets.get(tabPrefix + id);
    if (url && tabId(await this.dataKey(settingsPrefix + url)) === id)
      return url;
  }

  get canClearAll(): boolean {
    return typeof this.secrets.keys === 'function';
  }

  async open(serverUrl: string, policy: StoragePolicy) {
    const key = settingsPrefix + serverUrl;
    if (!policy.temporary) await this.writes;
    const generation = this.generations.get(key) ?? Symbol();
    this.generations.set(key, generation);

    const keys = policy.capabilities
      ? settingKeys
      : settingKeys.filter((name) => name !== 'SAVED_SESSIONS');
    const version = policy.temporary ? key : await this.dataKey(key);
    if (!policy.temporary && this.generations.get(key) === generation)
      this.versions.set(key, version);
    const current = () =>
      this.generations.get(key) === generation &&
      (policy.temporary || this.versions.get(key) === version);
    const loaded = policy.temporary
      ? { values: {}, recovered: false }
      : await this.load(version);
    if (!policy.temporary) await this.checkVersion(key, version);
    const visible = (values: Record<string, string>) =>
      Object.fromEntries(
        Object.entries(values).filter(([name]) => keys.includes(name)),
      );
    return {
      current,
      keys,
      restoreId: policy.temporary ? undefined : tabId(version),
      rememberTab: async () => {
        if (policy.temporary || !current()) return;
        const id = tabId(version);
        const write = this.writes.then(async () => {
          if (!current() || !(await this.checkVersion(key, version))) return;
          const ref = tabPrefix + id;
          if ((await this.secrets.get(ref)) !== serverUrl)
            await this.secrets.store(ref, serverUrl);
          if (!(await this.checkVersion(key, version))) {
            await this.secrets.delete(ref);
            return;
          }
          return id;
        });
        this.writes = write.then(
          () => undefined,
          () => undefined,
        );
        return write;
      },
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
        const saved = await this.save(
          version,
          Object.fromEntries(changes),
          key,
        );
        if (current()) return visible(saved);
      },
    };
  }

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

  async save(
    key: string,
    values: unknown,
    base?: string,
  ): Promise<Record<string, string>> {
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
      if (base && !(await this.checkVersion(base, key))) return {};
      await this.secrets.store(key, JSON.stringify(merged));
      if (base && !(await this.checkVersion(base, key))) {
        await this.secrets.delete(key);
        return {};
      }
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
        ssl: false,
        port: server.port || '80',
        path: server.pathname || '/',
      },
    }),
    SESSION_SERVER_TYPE: JSON.stringify('remote'),
  };
}
