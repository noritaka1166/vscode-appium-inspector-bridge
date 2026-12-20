import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { createServer, request } from 'node:http';

import { validateLocalServerUrl } from './official';

// A loopback-only relay injects the clipboard adapter without changing installed plugin files.
export async function startInspectorProxy(
  upstream: URL,
  adapter: string,
  bootstrap?: (token: string) => string,
  unavailableMessage = 'Could not connect to Appium Server.',
  viaSsh = false,
): Promise<{ url: URL; token: string; close(): void }> {
  validateLocalServerUrl(upstream);
  // Pin the socket destination before accepting requests. Do not resolve a request path as a URL.
  const hostname = upstream.hostname === '[::1]' ? '::1' : '127.0.0.1';
  const port = Number(upstream.port || 80);
  const upstreamHost = upstream.host;
  const token = randomUUID();
  const server = createServer((req, res) => {
    const address = server.address();
    if (!address || typeof address === 'string') {
      res.writeHead(503).end();
      return;
    }
    const host = `127.0.0.1:${address.port}`;
    if (
      req.headers.host !== host ||
      (req.headers.origin && req.headers.origin !== `http://${host}`)
    ) {
      res.writeHead(403).end();
      return;
    }
    const path = req.url;
    if (
      !path?.startsWith('/') ||
      path.startsWith('//') ||
      path.includes('\\')
    ) {
      res.writeHead(400).end();
      return;
    }
    const target = new URL(path, `http://${host}`);
    if (
      target.origin !== `http://${host}` ||
      target.pathname.startsWith('//')
    ) {
      res.writeHead(403).end();
      return;
    }
    if (target.pathname === '/inspector') target.searchParams.delete('state');
    const headers = { ...req.headers, host: upstreamHost };
    delete headers.origin;
    if (viaSsh) {
      // A loopback cookie can belong to a different service on this machine.
      delete headers.cookie;
      delete headers.authorization;
      delete headers['proxy-authorization'];
    }
    // The local Inspector URL can contain the selected device's capabilities.
    delete headers.referer;
    delete headers['accept-encoding'];
    const failRelay = (): void => {
      if (res.destroyed || res.writableEnded) return;
      if (!res.headersSent) {
        res.writeHead(502);
        res.end(unavailableMessage);
        return;
      }
      res.destroy();
    };
    const forward = request(
      {
        hostname,
        port,
        path: target.pathname + target.search,
        method: req.method,
        headers,
      },
      (incoming) => {
        incoming.once('error', failRelay);
        const responseHeaders = { ...incoming.headers };
        delete responseHeaders['access-control-allow-origin'];
        if (viaSsh) {
          delete responseHeaders['set-cookie'];
          delete responseHeaders['www-authenticate'];
          delete responseHeaders['proxy-authenticate'];
          delete responseHeaders.location;
        }
        const html =
          target.pathname === '/inspector' && incoming.statusCode === 200;
        if (html) {
          delete responseHeaders['content-length'];
          delete responseHeaders.etag;
          responseHeaders['cache-control'] = 'no-store';
          const chunks: Buffer[] = [];
          incoming.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
          incoming.on('end', () => {
            if (res.destroyed) return;
            const injection = `<script>${adapter.replace('__BRIDGE_TOKEN__', JSON.stringify(token))}</script>`;
            res.writeHead(200, responseHeaders);
            let html = Buffer.concat(chunks).toString('utf8');
            if (bootstrap)
              html = html.replace(
                /<head\b[^>]*>/i,
                (head) => `${head}<script>${bootstrap(token)}</script>`,
              );
            res.end(html.replace('</body>', `${injection}</body>`));
          });
        } else {
          res.writeHead(incoming.statusCode || 502, responseHeaders);
          incoming.pipe(res);
        }
      },
    );
    forward.once('error', failRelay);
    forward.setTimeout(180000, () => forward.destroy());
    req.once('aborted', () => forward.destroy());
    res.once('close', () => {
      if (!res.writableFinished) forward.destroy();
    });
    req.pipe(forward);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Inspector relay failed');
  return {
    url: new URL(`http://127.0.0.1:${address.port}/inspector`),
    token,
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}
