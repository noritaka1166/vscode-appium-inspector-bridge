import { get } from 'node:http';
import { validateLocalServerUrl } from './official';

export type LocalGet = (
  target: string | URL,
  options: { signal: AbortSignal; redirect: 'error' },
) => Promise<Response>;

// Only used for loopback Appium probes. Never follow redirects.
export const localGet: LocalGet = async (target, { signal }) => {
  const url = new URL(target);
  validateLocalServerUrl(url);
  signal.throwIfAborted();
  return new Promise<Response>((resolve, reject) => {
    const request = get(url, { agent: false, signal }, (response) => {
      const status = response.statusCode ?? 500;
      if (status < 200 || status >= 300) {
        response.destroy();
        if (status >= 400 && status <= 599)
          resolve(new Response(null, { status }));
        else reject(new Error('HTTP ' + status));
        return;
      }
      const chunks: Buffer[] = [];
      response.on('error', reject);
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.once('end', () => resolve(new Response(Buffer.concat(chunks))));
    });
    request.once('error', reject);
    const abort = () => {
      reject(signal.reason);
      request.destroy();
    };
    signal.addEventListener('abort', abort, { once: true });
    request.once('close', () => signal.removeEventListener('abort', abort));
  });
};
