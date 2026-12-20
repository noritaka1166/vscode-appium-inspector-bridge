import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { probeServer } from './connection';
import { resolveSshExecutable } from './environment';
import { t } from './i18n';

export interface Tunnel {
  url: string;
  signal: AbortSignal;
  close(): void;
}

export function validDestination(value: string) {
  const parts = value.split('@');
  const host = parts.pop() ?? '';
  return (
    parts.length <= 1 &&
    (!parts.length || /^\w[\w.-]{0,63}$/.test(parts[0])) &&
    host.length <= 253 &&
    host
      .split('.')
      .every(
        (label) =>
          /^[a-zA-Z0-9][a-zA-Z0-9-]{0,62}$/.test(label) && !label.endsWith('-'),
      )
  );
}

export function validPort(value: string) {
  return /^[1-9]\d{0,4}$/.test(value) && Number(value) <= 65535;
}

export function sshArgs(
  destination: string,
  remotePort: string,
  localPort: number,
) {
  if (
    !validDestination(destination) ||
    !validPort(remotePort) ||
    !validPort(String(localPort))
  )
    throw new Error('Invalid SSH destination');
  return [
    '-F',
    'none',
    '-N',
    '-T',
    '-a',
    '-x',
    '-o',
    'BatchMode=yes',
    '-o',
    'PreferredAuthentications=publickey',
    '-o',
    'StrictHostKeyChecking=yes',
    '-o',
    'UpdateHostKeys=no',
    '-o',
    'ExitOnForwardFailure=yes',
    '-o',
    'ConnectTimeout=10',
    '-o',
    'ServerAliveInterval=15',
    '-o',
    'ServerAliveCountMax=2',
    '-L',
    `127.0.0.1:${localPort}:127.0.0.1:${remotePort}`,
    destination,
  ];
}

async function freePort(): Promise<number> {
  const server = createServer();
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => {
        if (address && typeof address === 'object') resolve(address.port);
        else reject(new Error('No local port available'));
      });
    });
  });
}

const defaultTools = {
  resolve: resolveSshExecutable,
  port: freePort,
  spawn,
  probe: probeServer,
};
export async function connectTunnel(
  destination: string,
  remotePort: string,
  lifetime: AbortSignal,
  tools = defaultTools,
): Promise<Tunnel> {
  const executable = await tools.resolve().catch(() => {
    throw new Error(
      t(
        'OpenSSH の ssh が見つかりません。PATH を確認してください。',
        'OpenSSH client not found. Check PATH.',
      ),
    );
  });
  const port = await tools.port();
  lifetime.throwIfAborted();
  const child = tools.spawn(
    executable,
    sshArgs(destination, remotePort, port),
    { shell: false, stdio: 'ignore' },
  );
  const stopped = new AbortController();
  const url = `http://127.0.0.1:${port}`;
  function close() {
    if (stopped.signal.aborted) return;
    lifetime.removeEventListener('abort', close);
    stopped.abort();
    if (child.exitCode === null && !child.killed) child.kill();
  }
  lifetime.addEventListener('abort', close, { once: true });
  child.once('error', close);
  child.once('exit', close);
  const signal = AbortSignal.any([stopped.signal, AbortSignal.timeout(15000)]);
  try {
    while (!signal.aborted) {
      await delay(300, undefined, { signal });
      if ((await tools.probe(url, fetch, signal)) && !signal.aborted)
        return { url, signal: stopped.signal, close };
    }
  } catch {
    // Do not expose SSH diagnostics containing user and host information.
  }
  close();
  throw new Error(
    t(
      'SSH 接続に失敗しました。ホスト鍵、鍵認証、転送許可、Appium のポートと起動状態を確認してください。',
      'SSH connection failed. Check the known host key, key authentication, forwarding permissions and Appium port and status.',
    ),
  );
}
