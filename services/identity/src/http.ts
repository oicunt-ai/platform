import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { toNodeHandler } from 'better-auth/node';
import type { Logger } from '@oicunt/logging';
import { NoopTracer, type Tracer } from '@oicunt/observability';
import type { IdentityAuth } from './auth.js';
import { accountsPage, accountsScript, accountsStyle } from './accounts.js';
import { AUTH_PATH, type IdentityConfig } from './config.js';

const MAX_BODY_BYTES = 16 * 1024;
const EMAIL_ROUTES = new Set([
  '/send-verification-email',
  '/verify-email',
  '/request-password-reset',
  '/reset-password',
]);

const PUBLIC_AUTH_ROUTES: Readonly<Record<string, readonly string[]>> = {
  '/sign-up/email': ['POST'],
  '/sign-in/email': ['POST'],
  '/sign-out': ['POST'],
  '/update-user': ['POST'],
  '/change-password': ['POST'],
  '/send-verification-email': ['POST'],
  '/verify-email': ['GET'],
  '/request-password-reset': ['POST'],
  '/reset-password': ['POST'],
  '/oauth2/authorize': ['GET'],
  '/oauth2/consent': ['POST'],
  '/oauth2/continue': ['POST'],
  '/oauth2/token': ['POST'],
  '/oauth2/introspect': ['POST'],
  '/oauth2/revoke': ['POST'],
  '/oauth2/userinfo': ['GET', 'POST'],
  '/oauth2/end-session': ['GET', 'POST'],
  '/oauth2/end-session/confirm': ['POST'],
  '/jwks': ['GET'],
};

const BACKEND_POST = new Set([
  '/oauth2/token',
  '/oauth2/introspect',
  '/oauth2/revoke',
  '/oauth2/userinfo',
]);

function json(res: ServerResponse, status: number, payload: object): void {
  if (status >= 400 && !res.req.complete) res.setHeader('Connection', 'close');
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function validateBody(req: IncomingMessage, backend: boolean): number {
  const length = req.headers['content-length'];
  if (req.headers['transfer-encoding'] || !length) return 411;
  if (!/^\d+$/.test(length)) return 400;
  if (Number(length) > MAX_BODY_BYTES) return 413;
  const type = req.headers['content-type']?.split(';')[0]?.trim().toLowerCase();
  if (type !== 'application/x-www-form-urlencoded' && (backend || type !== 'application/json'))
    return 415;
  return 200;
}

export function createIdentityHttp(
  config: IdentityConfig,
  auth: Pick<IdentityAuth, 'handle' | 'openidMetadata' | 'oauthMetadata'>,
  logger: Pick<Logger, 'error'>,
  ready: () => Promise<boolean>,
  tracer: Tracer = new NoopTracer(),
  emailEnabled = config.email !== undefined,
): Server {
  const canonical = new URL(config.publicOrigin);
  const authHandler = toNodeHandler(auth.handle);
  const openid = toNodeHandler(auth.openidMetadata);
  const oauth = toNodeHandler(auth.oauthMetadata);

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method;
    const raw = req.url ?? '';
    const path = raw.split('?', 1)[0] ?? '';
    if (
      !raw.startsWith('/') ||
      raw.startsWith('//') ||
      raw.includes('\\') ||
      raw.length > 8192 ||
      new URL(raw, canonical).pathname !== path
    ) {
      json(res, 400, { error: 'invalid_request' });
      return;
    }
    if (method === 'GET' && path === '/healthz') {
      json(res, 200, { status: 'ok', service: config.serviceName });
      return;
    }
    if (method === 'GET' && path === '/readyz') {
      const available = await ready().catch(() => false);
      json(res, available ? 200 : 503, { status: available ? 'ready' : 'unavailable' });
      return;
    }
    if (req.headers.host !== canonical.host) {
      json(res, 400, { error: 'invalid_host' });
      return;
    }
    if (method === 'GET' && (path === '/accounts.js' || path === '/accounts.css')) {
      const script = path.endsWith('.js');
      res.writeHead(200, {
        'Content-Type': script ? 'text/javascript; charset=utf-8' : 'text/css; charset=utf-8',
      });
      res.end(script ? accountsScript : accountsStyle);
      return;
    }
    const page = method === 'GET' && accountsPage(path, emailEnabled, config.publicRegistration);
    if (page) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(page);
      return;
    }

    // The Node adapter builds the WHATWG URL using this header. Only the
    // configured public origin determines scheme and host.
    delete req.headers.forwarded;
    delete req.headers['x-forwarded-host'];
    delete req.headers['x-forwarded-for'];
    delete req.headers[':authority'];
    req.headers['x-forwarded-proto'] = canonical.protocol.slice(0, -1);
    req.headers['x-identity-client-ip'] = req.socket.remoteAddress ?? '127.0.0.1';
    if (method === 'GET' && path === AUTH_PATH + '/.well-known/openid-configuration') {
      await openid(req, res);
      return;
    }
    if (
      method === 'GET' &&
      (path === '/.well-known/oauth-authorization-server' + AUTH_PATH ||
        path === AUTH_PATH + '/.well-known/oauth-authorization-server')
    ) {
      await oauth(req, res);
      return;
    }

    const endpoint = path.startsWith(AUTH_PATH + '/') ? path.slice(AUTH_PATH.length) : '';
    const resetLink = /^\/reset-password\/[A-Za-z0-9_-]{1,256}$/.test(endpoint);
    const methods = resetLink
      ? ['GET']
      : Object.hasOwn(PUBLIC_AUTH_ROUTES, endpoint)
        ? PUBLIC_AUTH_ROUTES[endpoint]
        : undefined;
    if (
      !methods ||
      (endpoint === '/sign-up/email' && !config.publicRegistration) ||
      (!emailEnabled && (EMAIL_ROUTES.has(endpoint) || resetLink))
    ) {
      json(res, 404, { error: 'not_found' });
      return;
    }
    if (!method || !methods.includes(method)) {
      res.setHeader('Allow', methods.join(', '));
      json(res, 405, { error: 'method_not_allowed' });
      return;
    }
    if (method === 'POST') {
      const backend = BACKEND_POST.has(endpoint);
      if ((!backend || req.headers.origin) && req.headers.origin !== config.publicOrigin) {
        json(res, 403, { error: 'invalid_origin' });
        return;
      }
      const validation = validateBody(req, backend);
      if (validation !== 200) {
        json(res, validation, { error: 'invalid_request_body' });
        return;
      }
    } else if (
      req.headers['transfer-encoding'] ||
      Number(req.headers['content-length'] ?? 0) !== 0
    ) {
      json(res, 400, { error: 'invalid_request_body' });
      return;
    }

    await authHandler(req, res);
  }

  const server = createServer(
    { requestTimeout: 15000, headersTimeout: 10000, keepAliveTimeout: 5000, maxHeaderSize: 8192 },
    (req, res) => {
      const requestId = randomUUID();
      res.setHeader('X-Request-ID', requestId);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader(
        'Content-Security-Policy',
        `default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' ${new URL(config.redirectUri).origin}`,
      );
      void tracer
        .withSpan('identity.http', async (span) => {
          await route(req, res);
          span.setStatus(res.statusCode >= 500 ? 'error' : 'ok');
        })
        .catch(() => {
          logger.error('Identity request failed', undefined, { requestId });
          if (res.headersSent) res.destroy();
          else json(res, 503, { error: 'temporarily_unavailable' });
        });
    },
  );
  server.setTimeout(20000);
  server.on('checkContinue', (_req, res) => {
    res.writeHead(417, { Connection: 'close' });
    res.end();
  });
  return server;
}
