import { type LocalGet, localGet } from './local-http';
import { parseServerUrl } from './official';

export function normalizeServerUrl(raw: string): string {
  const url = parseServerUrl(raw);
  let pathname = url.pathname;
  while (pathname.endsWith('/')) pathname = pathname.slice(0, -1);
  return `http://${url.hostname}:${url.port || '80'}${pathname}`;
}
export function serverKey(raw: string): string {
  return normalizeServerUrl(raw).replace(
    /^http:\/\/localhost:/,
    'http://127.0.0.1:',
  );
}

export interface ConnectionState {
  url: string;
  status: 'checking' | 'connected' | 'disconnected';
  owner: 'managed' | 'external' | 'unknown';
}

export async function probeServer(
  url: string,
  request: LocalGet = localGet,
  signal?: AbortSignal,
): Promise<boolean> {
  if (signal?.aborted) return false;
  const deadline = new AbortController();
  const active = signal
    ? AbortSignal.any([signal, deadline.signal])
    : deadline.signal;
  const timer = setTimeout(() => deadline.abort(), 2000);
  const check = async () => {
    const response = await request(`${url}/status`, {
      signal: active,
      redirect: 'error',
    });
    if (!response.ok || active.aborted) return false;
    const body = (await response.json()) as { value?: { ready?: unknown } };
    // ready=false still means that the server is reachable (not session-ready).
    return typeof body?.value?.ready === 'boolean';
  };
  // Bound both headers and body even when the transport ignores cancellation.
  let abort!: () => void;
  const cancelled = new Promise<false>((resolve) => {
    abort = () => resolve(false);
    active.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([check(), cancelled]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    active.removeEventListener('abort', abort);
  }
}

export class ConnectionMonitor {
  private timer?: ReturnType<typeof setTimeout>;
  private controller?: AbortController;
  private generation = 0;
  private failures = 0;
  private focused = true;
  private state?: ConnectionState;
  constructor(
    private readonly publish: (state: ConnectionState) => void,
    private readonly managed: (url: string) => boolean,
    private readonly probe: (
      url: string,
      signal?: AbortSignal,
    ) => Promise<boolean> = (url, signal) => probeServer(url, localGet, signal),
    private readonly interval?: number,
  ) {}

  watch(raw: string): void {
    this.dispose();
    const url = serverKey(raw);
    this.state = {
      url,
      status: 'checking',
      owner: this.managed(url) ? 'managed' : 'unknown',
    };
    this.publish({ ...this.state });
    void this.poll(this.generation);
  }
  setFocused(focused: boolean): void {
    if (this.focused === focused) return;
    this.focused = focused;
    if (!this.state || this.controller) return;
    if (focused) this.refresh();
    else this.schedule();
  }

  refresh(): void {
    if (!this.state) return;
    // A poll started before the managed process exited can still report success.
    if (this.state.owner === 'managed' && !this.managed(this.state.url)) {
      this.watch(this.state.url);
      return;
    }
    if (this.controller) return;
    if (this.timer) clearTimeout(this.timer);
    void this.poll(this.generation);
  }

  // A foreground status request also supplies the next monitoring result.
  record(raw: string, connected: boolean): void {
    if (!this.state || this.state.url !== serverKey(raw)) return;
    this.generation++;
    this.controller?.abort();
    this.controller = undefined;
    this.update(connected);
  }

  private async poll(generation: number): Promise<void> {
    if (!this.state || generation !== this.generation) return;
    const controller = new AbortController();
    this.controller = controller;
    const connected = await this.probe(this.state.url, controller.signal).catch(
      () => false,
    );
    if (generation !== this.generation) return;
    this.controller = undefined;
    this.update(connected);
  }

  private update(connected: boolean): void {
    if (!this.state) return;
    this.failures = connected ? 0 : Math.min(3, this.failures + 1);
    const owner = this.managed(this.state.url)
      ? 'managed'
      : connected
        ? 'external'
        : 'unknown';
    const status = connected ? 'connected' : 'disconnected';
    if (this.state.status !== status || this.state.owner !== owner) {
      this.state = { ...this.state, status, owner };
      this.publish({ ...this.state });
    }
    if (this.state) this.schedule();
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    const generation = this.generation;
    const delay = this.focused
      ? [5000, 15000, 30000, 60000][this.failures]
      : 60000;
    this.timer = setTimeout(
      () => void this.poll(generation),
      this.interval ?? delay,
    );
    // Extension hosts run on Node.js. Do not keep VS Code or the test process alive
    // solely for a background health check.
    const timer = this.timer;
    timer.unref?.();
  }
  dispose(): void {
    this.state = undefined;
    this.failures = 0;
    this.generation++;
    this.controller?.abort();
    this.controller = undefined;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }
}
