import { createBaseConfig, isEnvironment, type BaseServiceConfig } from '@oicunt/config';
import { LOG_LEVEL_PRIORITIES, type LogLevel } from '@oicunt/logging';

export const AUTH_PATH = '/api/auth';
export const IDENTITY_SERVICE_NAME = 'identity';

export interface IdentityConfig extends BaseServiceConfig {
  readonly authDbUrl: string;
  readonly policyDbUrl: string;
  readonly dbTls: boolean;
  readonly publicOrigin: string;
  readonly issuer: string;
  readonly trustedOrigins: string[];
  readonly secret: string;
  readonly gatewayResource: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly logoutUri: string;
  readonly sessionSeconds: number;
  readonly tokenSeconds: number;
  readonly rotationSeconds: number;
  readonly keyGraceSeconds: number;
  readonly logLevel: LogLevel;
  readonly email?: { readonly endpoint: string; readonly secret: string };
}

export class IdentityConfigError extends Error {
  constructor(variable: string) {
    super(`Invalid or missing identity configuration: ${variable}`);
  }
}

function isLoopback(host: string): boolean {
  return host === '127.0.0.1' || host === '[::1]' || host === 'localhost';
}

export function loadIdentityConfig(env: NodeJS.ProcessEnv = process.env): IdentityConfig {
  function required(name: string): string {
    const value = env[name];
    if (!value || value.trim() !== value) throw new IdentityConfigError(name);
    return value;
  }

  function number(name: string, fallback: number, min: number, max: number): number {
    const value = env[name] ?? String(fallback);
    const parsed = Number(value);
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
      throw new IdentityConfigError(name);
    }
    return parsed;
  }

  const environment = env['NODE_ENV'] ?? 'development';
  if (!isEnvironment(environment)) throw new IdentityConfigError('NODE_ENV');
  const deployed = environment === 'production' || environment === 'staging';

  function url(name: string, value: string, protocol: 'http' | 'postgres'): URL {
    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      throw new IdentityConfigError(name);
    }
    if (
      value.includes('#') ||
      value.includes('?') ||
      parsed.hostname.includes('*') ||
      !parsed.hostname
    ) {
      throw new IdentityConfigError(name);
    }
    if (protocol === 'postgres') {
      if (
        parsed.protocol !== 'postgresql:' ||
        !/^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/.test(parsed.username) ||
        !parsed.password ||
        !/^\/oicunt_identity(?:_[a-z0-9][a-z0-9_]*)?$/.test(parsed.pathname)
      ) {
        throw new IdentityConfigError(name);
      }
    } else if (
      parsed.username ||
      parsed.password ||
      (parsed.protocol !== 'https:' &&
        (deployed || parsed.protocol !== 'http:' || !isLoopback(parsed.hostname))) ||
      (value !== parsed.href && value !== parsed.origin)
    ) {
      throw new IdentityConfigError(name);
    }
    return parsed;
  }

  const port = number('IDENTITY_PORT', 8091, 1, 65535);
  const host = env['IDENTITY_HOST'] ?? '127.0.0.1';
  if (host !== '127.0.0.1' && host !== '::1' && (host !== '0.0.0.0' || !deployed)) {
    throw new IdentityConfigError('IDENTITY_HOST');
  }
  const defaultOrigin = `http://${host === '::1' ? '[::1]' : host}:${port}`;
  const publicOrigin = env['IDENTITY_PUBLIC_ORIGIN'] ?? (deployed ? '' : defaultOrigin);
  if (url('IDENTITY_PUBLIC_ORIGIN', publicOrigin, 'http').origin !== publicOrigin) {
    throw new IdentityConfigError('IDENTITY_PUBLIC_ORIGIN');
  }
  const authDbUrl = required('IDENTITY_DB_URL');
  const policyDbUrl = required('IDENTITY_POLICY_DB_URL');
  const authDb = url('IDENTITY_DB_URL', authDbUrl, 'postgres');
  const policyDb = url('IDENTITY_POLICY_DB_URL', policyDbUrl, 'postgres');
  if (
    authDb.host !== policyDb.host ||
    authDb.pathname !== policyDb.pathname ||
    authDb.username === policyDb.username
  ) {
    throw new IdentityConfigError('IDENTITY_POLICY_DB_URL');
  }
  const tls = env['IDENTITY_DB_TLS'] ?? String(deployed);
  if (
    (tls !== 'true' && tls !== 'false') ||
    (tls === 'false' && (deployed || !isLoopback(authDb.hostname)))
  ) {
    throw new IdentityConfigError('IDENTITY_DB_TLS');
  }

  const secret = required('IDENTITY_SECRET');
  if (!/^[A-Za-z0-9_-]{43,}$/.test(secret) || new Set(secret).size < 16) {
    throw new IdentityConfigError('IDENTITY_SECRET');
  }
  const clientId = required('IDENTITY_BILLY_CLIENT_ID');
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(clientId)) {
    throw new IdentityConfigError('IDENTITY_BILLY_CLIENT_ID');
  }
  const redirectUri = required('IDENTITY_BILLY_REDIRECT_URI');
  const logoutUri = required('IDENTITY_BILLY_LOGOUT_URI');
  const redirect = url('IDENTITY_BILLY_REDIRECT_URI', redirectUri, 'http');
  const logout = url('IDENTITY_BILLY_LOGOUT_URI', logoutUri, 'http');
  if (logout.origin !== redirect.origin || redirect.origin === publicOrigin) {
    throw new IdentityConfigError('IDENTITY_BILLY_REDIRECT_URI / IDENTITY_BILLY_LOGOUT_URI');
  }
  const gatewayResource = required('IDENTITY_GATEWAY_RESOURCE');
  const gateway = url('IDENTITY_GATEWAY_RESOURCE', gatewayResource, 'http');
  if (gateway.origin === publicOrigin || gateway.origin === redirect.origin) {
    throw new IdentityConfigError('IDENTITY_GATEWAY_RESOURCE');
  }

  const trustedOrigins = (env['IDENTITY_TRUSTED_ORIGINS'] ?? '').split(',').filter(Boolean);
  for (const origin of trustedOrigins) {
    if (url('IDENTITY_TRUSTED_ORIGINS', origin, 'http').origin !== origin) {
      throw new IdentityConfigError('IDENTITY_TRUSTED_ORIGINS');
    }
  }

  const logLevel = env['IDENTITY_LOG_LEVEL'] ?? 'info';
  if (!Object.hasOwn(LOG_LEVEL_PRIORITIES, logLevel)) {
    throw new IdentityConfigError('IDENTITY_LOG_LEVEL');
  }

  let email: IdentityConfig['email'];
  if (deployed || env['IDENTITY_EMAIL_ENDPOINT'] || env['IDENTITY_EMAIL_SECRET']) {
    const endpoint = required('IDENTITY_EMAIL_ENDPOINT');
    if (url('IDENTITY_EMAIL_ENDPOINT', endpoint, 'http').protocol !== 'https:') {
      throw new IdentityConfigError('IDENTITY_EMAIL_ENDPOINT');
    }
    const emailSecret = required('IDENTITY_EMAIL_SECRET');
    if (emailSecret.length < 32 || /[^\x21-\x7e]/.test(emailSecret)) {
      throw new IdentityConfigError('IDENTITY_EMAIL_SECRET');
    }
    email = { endpoint, secret: emailSecret };
  }

  return {
    ...createBaseConfig(IDENTITY_SERVICE_NAME, { environment, host, port }),
    authDbUrl,
    policyDbUrl,
    dbTls: tls === 'true',
    publicOrigin,
    issuer: publicOrigin + AUTH_PATH,
    trustedOrigins: [...new Set([publicOrigin, ...trustedOrigins])],
    secret,
    gatewayResource,
    clientId,
    redirectUri,
    logoutUri,
    sessionSeconds: number('IDENTITY_SESSION_SECONDS', 28800, 300, 86400),
    tokenSeconds: number('IDENTITY_TOKEN_SECONDS', 300, 15, 300),
    rotationSeconds: number('IDENTITY_KEY_ROTATION_SECONDS', 2592000, 3600, 31536000),
    keyGraceSeconds: number('IDENTITY_KEY_GRACE_SECONDS', 86400, 960, 31536000),
    logLevel: logLevel as LogLevel,
    ...(email ? { email } : {}),
  };
}
