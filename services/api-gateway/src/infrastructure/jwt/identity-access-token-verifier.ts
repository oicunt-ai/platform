import { createPublicKey, type KeyObject } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { decodeProtectedHeader, jwtVerify } from 'jose';
import type { TokenVerifierPort } from '../../application/ports/token-verifier.port.js';
import {
  AuthenticationError,
  createIdentityContext,
  type IdentityContext,
} from '../../domain/index.js';

export interface IdentityTokenProfile {
  readonly issuer: string;
  readonly jwksUri: string;
  readonly resource: string;
  readonly userInfoAudience: string;
  readonly clientId: string;
  readonly deniedKids: readonly string[];
}

const REFRESH_MS = 300_000;
const HARD_EXPIRY_MS = 600_000;
const COOLDOWN_MS = 10_000;
const MAX_BYTES = 65_536;
const MAX_KEYS = 32;
const MAX_NEGATIVE = 128;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const validKid = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(value);

function invalid(): never {
  throw new AuthenticationError('Invalid access token');
}

async function readKeys(response: Response): Promise<Map<string, KeyObject>> {
  if (
    !response.ok ||
    !response.body ||
    Number(response.headers.get('content-length')) > MAX_BYTES
  ) {
    await response.body?.cancel();
    return invalid();
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BYTES) return invalid();
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const document = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { keys?: unknown };
  if (!Array.isArray(document?.keys) || document.keys.length > MAX_KEYS) return invalid();
  const result = new Map<string, KeyObject>();
  for (const item of document.keys as unknown[]) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return invalid();
    const key = item as Record<string, unknown>;
    const kid = key['kid'];
    const n = key['n'];
    const e = key['e'];
    if (
      !validKid(kid) ||
      result.has(kid) ||
      key['kty'] !== 'RSA' ||
      (key['alg'] !== undefined && key['alg'] !== 'RS256') ||
      (key['use'] !== undefined && key['use'] !== 'sig') ||
      (key['key_ops'] !== undefined &&
        (!Array.isArray(key['key_ops']) ||
          key['key_ops'].length !== 1 ||
          key['key_ops'][0] !== 'verify')) ||
      ['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'k'].some((field) => Object.hasOwn(key, field)) ||
      typeof n !== 'string' ||
      !/^[A-Za-z0-9_-]{1,1366}$/.test(n) ||
      typeof e !== 'string' ||
      !/^[A-Za-z0-9_-]{1,8}$/.test(e)
    )
      return invalid();
    const publicKey = createPublicKey({ format: 'jwk', key: { kty: 'RSA', n, e } });
    const strength = publicKey.asymmetricKeyDetails?.modulusLength ?? 0;
    if (
      strength < 2048 ||
      strength > 8192 ||
      (publicKey.asymmetricKeyDetails?.publicExponent ?? 0n) < 65537n
    )
      return invalid();
    result.set(kid, publicKey);
  }
  return result;
}

export class IdentityAccessTokenVerifier implements TokenVerifierPort {
  private keys = new Map<string, KeyObject>();
  private readonly negative = new Map<string, number>();
  private readonly denied: ReadonlySet<string>;
  private updated = -Infinity;
  private nextAttempt = -Infinity;
  private refreshing?: Promise<void> | undefined;

  constructor(
    private readonly profile: IdentityTokenProfile,
    private readonly fetchKeys: typeof fetch = fetch,
    private readonly wallClock: () => number = Date.now,
    private readonly elapsedClock: () => number = () => performance.now(),
  ) {
    this.denied = new Set(profile.deniedKids);
  }

  private refresh(): Promise<void> | undefined {
    if (this.refreshing) return this.refreshing;
    if (this.elapsedClock() < this.nextAttempt) return;
    this.nextAttempt = this.elapsedClock() + COOLDOWN_MS;
    this.refreshing = (async () => {
      // Yield before executing injected transports that can throw synchronously.
      await Promise.resolve();
      try {
        const response = await this.fetchKeys(this.profile.jwksUri, {
          redirect: 'error',
          signal: AbortSignal.timeout(3000),
          headers: { Accept: 'application/json' },
        });
        this.keys = await readKeys(response);
        this.updated = this.elapsedClock();
        this.negative.clear();
      } catch {
        // Retain the last validated set only within its hard expiry.
      } finally {
        this.refreshing = undefined;
      }
    })();
    return this.refreshing;
  }

  private async resolve(kid: string): Promise<KeyObject> {
    if (this.denied.has(kid)) return invalid();
    const now = this.elapsedClock();
    const negativeUntil = this.negative.get(kid) ?? -Infinity;
    if (now - this.updated >= REFRESH_MS || (!this.keys.has(kid) && now >= negativeUntil)) {
      await this.refresh();
    }
    if (this.elapsedClock() - this.updated >= HARD_EXPIRY_MS) return invalid();
    const key = this.keys.get(kid);
    if (key) return key;
    if (this.negative.size >= MAX_NEGATIVE) {
      const oldest = this.negative.keys().next().value;
      if (oldest !== undefined) this.negative.delete(oldest);
    }
    if (this.elapsedClock() >= negativeUntil)
      this.negative.set(kid, this.elapsedClock() + COOLDOWN_MS);
    return invalid();
  }

  async verifyToken(token: string): Promise<IdentityContext> {
    try {
      if (token.length > 8192 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) return invalid();
      const header = decodeProtectedHeader(token);
      if (header.alg !== 'RS256' || header.typ !== 'at+jwt' || !validKid(header.kid))
        return invalid();
      const key = await this.resolve(header.kid);
      const now = this.wallClock();
      const { payload } = await jwtVerify(token, key, {
        algorithms: ['RS256'],
        issuer: this.profile.issuer,
        audience: this.profile.resource,
        clockTolerance: 15,
        currentDate: new Date(now),
      });
      const { aud, sub, iat, exp, nbf, tenant_id: tenant, sid, permissions } = payload;
      if (
        !Array.isArray(aud) ||
        aud.length !== 2 ||
        !aud.includes(this.profile.resource) ||
        !aud.includes(this.profile.userInfoAudience) ||
        payload['azp'] !== this.profile.clientId ||
        payload['client_id'] !== this.profile.clientId ||
        typeof sub !== 'string' ||
        !UUID.test(sub) ||
        typeof tenant !== 'string' ||
        !UUID.test(tenant) ||
        typeof sid !== 'string' ||
        !/^[!-~]{1,128}$/.test(sid) ||
        payload['product_id'] !== 'billy' ||
        !Array.isArray(permissions) ||
        permissions.length > 1 ||
        permissions.some((permission: unknown) => permission !== 'ai:use') ||
        ['userId', 'user_id', 'tenantId', 'account_id', 'accountId', 'cnf'].some((field) =>
          Object.hasOwn(payload, field),
        ) ||
        typeof iat !== 'number' ||
        !Number.isSafeInteger(iat) ||
        iat < 0 ||
        typeof exp !== 'number' ||
        !Number.isSafeInteger(exp) ||
        exp <= iat ||
        exp - iat > 300 ||
        iat > Math.floor(now / 1000) + 15 ||
        (nbf !== undefined && (!Number.isSafeInteger(nbf) || nbf < 0 || nbf >= exp))
      )
        return invalid();
      return createIdentityContext({
        userId: sub,
        tenantId: tenant,
        roles: [],
        scopes: [],
        permissions,
      });
    } catch {
      return invalid();
    }
  }
}
