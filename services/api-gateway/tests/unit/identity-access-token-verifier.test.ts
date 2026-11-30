import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { loadServiceConfig } from '../../src/config.js';
import { IdentityAccessTokenVerifier } from '../../src/infrastructure/jwt/identity-access-token-verifier.js';
import { GatewayServiceInstance } from '../../src/service.js';

const issuer = 'https://accounts.example.test/api/auth';
const profile = {
  issuer,
  jwksUri: issuer + '/jwks',
  resource: 'https://gateway.example.test',
  userInfoAudience: issuer + '/oauth2/userinfo',
  clientId: 'billy-client',
  deniedKids: [],
};
const iat = 1_800_000_000;
const sub = '17fdcb34-0802-4a87-8b00-b1b1dc0f0b01';
const tenant = '8ba04350-a214-45b5-bc74-de1b90fbc601';
const claims = {
  iss: issuer,
  aud: [profile.resource, profile.userInfoAudience],
  sub,
  tenant_id: tenant,
  sid: 'synthetic-session',
  azp: profile.clientId,
  client_id: profile.clientId,
  product_id: 'billy',
  permissions: ['ai:use'],
  iat,
  exp: iat + 300,
};
let fixture: Awaited<ReturnType<typeof keys>>;
let rotated: Awaited<ReturnType<typeof keys>>;
async function keys(kid: string) {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  return { jwk: { ...(await exportJWK(publicKey)), kid, alg: 'RS256', use: 'sig' }, privateKey };
}
beforeAll(async () => {
  [fixture, rotated] = await Promise.all([keys('first'), keys('second')]);
});
function token(
  overrides: Record<string, unknown> = {},
  typ = 'at+jwt',
  kid = 'first',
  signer = fixture,
) {
  return new SignJWT({ ...claims, ...overrides })
    .setProtectedHeader({ alg: 'RS256', typ, kid })
    .sign(signer.privateKey);
}

describe('Identity token profile', () => {
  it('blocks unauthorized HTTP requests before forwarding or Usage admission', async () => {
    const httpFetch = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async () => Response.json({ keys: [fixture.jwk] })),
    );
    const forwardResource = vi.fn().mockResolvedValue({
      statusCode: 200,
      headers: {},
      bodyData: { success: true, data: { conversations: [] } },
    });
    const forwardCompletion = vi.fn();
    const acquire = vi.fn();
    const gateway = new GatewayServiceInstance({
      config: loadServiceConfig({
        environment: 'test',
        host: '127.0.0.1',
        port: 0,
        authProfile: 'identity',
        identityAuth: profile,
        enableUsageAdmission: true,
      }),
      orchestratorClient: { forwardResource, forwardCompletion },
      usageAdmissionClient: { acquire, release: vi.fn() },
    });
    try {
      const base = 'http://127.0.0.1:' + (await gateway.start());
      const now = Math.floor(Date.now() / 1000);
      const timed = { iat: now, exp: now + 300 };
      const allowed = await token(timed);
      const denied = await token({ ...timed, permissions: [], scope: 'ai:use', roles: ['admin'] });
      const development = await token(timed, 'JWT');
      const resource = '/api/v1/ai/conversations?limit=2';
      const headers = (value: string) => ({
        Authorization: 'Bearer ' + value,
        'X-User-ID': 'spoofed',
        'X-Tenant-ID': 'spoofed',
      });
      expect((await httpFetch(base + resource, { headers: headers(development) })).status).toBe(
        401,
      );
      expect((await httpFetch(base + resource, { headers: headers(denied) })).status).toBe(403);
      expect(
        (
          await httpFetch(base + '/api/v1/ai/completions', {
            method: 'POST',
            headers: { ...headers(denied), 'Content-Type': 'application/json' },
            body: '{}',
          })
        ).status,
      ).toBe(403);
      expect(forwardResource).not.toHaveBeenCalled();
      expect(forwardCompletion).not.toHaveBeenCalled();
      expect(acquire).not.toHaveBeenCalled();
      expect((await httpFetch(base + resource, { headers: headers(allowed) })).status).toBe(200);
      expect(forwardResource).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: sub,
          tenantId: tenant,
          path: '/internal/v1/orchestrator/conversations?limit=2',
        }),
      );
    } finally {
      vi.unstubAllGlobals();
      await gateway.stop();
    }
  });

  it.each(['production', 'staging'] as const)(
    'requires explicit trusted authentication in %s',
    (environment) => {
      const base = { environment, enableUsageAdmission: false };
      expect(() => loadServiceConfig({ ...base, authProfile: 'development' })).toThrow(
        /GATEWAY_AUTH_PROFILE/,
      );
      expect(() =>
        loadServiceConfig({
          ...base,
          authProfile: 'identity',
          identityAuth: { ...profile, issuer: 'http://127.0.0.1:8091' },
        }),
      ).toThrow();
      expect(() =>
        loadServiceConfig({
          ...base,
          authProfile: 'identity',
          identityAuth: profile,
          allowIdentityLoopbackHttp: true,
        }),
      ).toThrow();
    },
  );

  it('maps trusted fields and only designated permissions', async () => {
    const verifier = new IdentityAccessTokenVerifier(
      profile,
      async () => Response.json({ keys: [fixture.jwk] }),
      () => iat * 1000,
    );
    expect(
      await verifier.verifyToken(await token({ roles: ['admin'], scope: 'openid ai:use' })),
    ).toMatchObject({
      userId: sub,
      tenantId: tenant,
      roles: [],
      scopes: [],
      permissions: ['ai:use'],
    });
    expect(
      await verifier.verifyToken(await token({ permissions: [], scope: 'ai:use' })),
    ).toMatchObject({ permissions: [], scopes: [] });
  });

  it('rejects invalid signed profiles and token substitutions with the same safe error', async () => {
    const verifier = new IdentityAccessTokenVerifier(
      profile,
      async () => Response.json({ keys: [fixture.jwk] }),
      () => iat * 1000,
    );
    const malformed: Record<string, unknown>[] = [
      { iss: 'https://unexpected.example.test' },
      { aud: profile.resource },
      { aud: undefined },
      { aud: [profile.resource, profile.resource] },
      { aud: [profile.resource, profile.userInfoAudience, 'extra'] },
      { client_id: 'wrong-client' },
      { azp: undefined },
      { sub: undefined },
      { sub: 'not-a-uuid' },
      { tenant_id: undefined },
      { tenant_id: 'not-a-uuid' },
      { sid: undefined },
      { sid: {} },
      { tenantId: tenant },
      { user_id: sub },
      { cnf: {} },
      { product_id: 'other' },
      { permissions: ['admin'] },
      { permissions: ['ai:use', 'ai:use'] },
      { permissions: undefined },
      { iat: iat - 316, exp: iat - 16 },
      { iat: iat + 16 },
      { exp: iat + 301 },
      { exp: iat + 0.5 },
      { iat: undefined },
      { exp: undefined },
      { nbf: iat + 16 },
    ];
    const wrongAlgorithm = await generateKeyPair('RS384');
    const rejected = await Promise.all([
      ...malformed.map((patch) => token(patch)),
      token({}, 'JWT'),
      token({}, 'id+jwt'),
      token({}, 'at+jwt', 'first', rotated),
      new SignJWT(claims)
        .setProtectedHeader({ alg: 'RS384', typ: 'at+jwt', kid: 'first' })
        .sign(wrongAlgorithm.privateKey),
    ]);
    for (const value of [...rejected, 'opaque', 'a'.repeat(8193)]) {
      await expect(verifier.verifyToken(value)).rejects.toThrow(/^Invalid access token$/);
    }
  });

  it('coalesces refreshes, bounds unknown-key floods and replaces keys atomically through rotation', async () => {
    let elapsed = 0;
    let keys = [fixture.jwk];
    let outage = false;
    const transport = vi.fn<typeof fetch>(async () =>
      outage ? new Response(null, { status: 503 }) : Response.json({ keys }),
    );
    const verifier = new IdentityAccessTokenVerifier(
      profile,
      transport,
      () => iat * 1000,
      () => elapsed,
    );
    const first = await token();
    const second = await token({}, 'at+jwt', 'second', rotated);
    await Promise.all(Array.from({ length: 8 }, () => verifier.verifyToken(first)));
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport.mock.calls[0]?.[1]).toMatchObject({ redirect: 'error' });
    elapsed = 11_000;
    keys = [fixture.jwk, rotated.jwk];
    await verifier.verifyToken(second);
    await verifier.verifyToken(first);
    const unknown = await Promise.all(
      Array.from({ length: 140 }, (_, i) => token({}, 'at+jwt', 'unknown-' + i)),
    );
    expect(
      (await Promise.allSettled(unknown.map((value) => verifier.verifyToken(value)))).every(
        (result) => result.status === 'rejected',
      ),
    ).toBe(true);
    expect(transport).toHaveBeenCalledTimes(2);
    elapsed += 300_000;
    keys = [rotated.jwk];
    await expect(verifier.verifyToken(first)).rejects.toThrow();
    await verifier.verifyToken(second);
    elapsed += 300_000;
    outage = true;
    await verifier.verifyToken(second);
    elapsed += 300_000;
    await expect(verifier.verifyToken(second)).rejects.toThrow();
    const cold = new IdentityAccessTokenVerifier(profile, transport, () => iat * 1000);
    await expect(cold.verifyToken(second)).rejects.toThrow();
  });

  it('fails closed on malformed key sets and denies emergency keys before fetching', async () => {
    const value = await token();
    for (const keys of [
      [fixture.jwk, fixture.jwk],
      [{ ...fixture.jwk, kty: 'EC' }],
      [{ ...fixture.jwk, d: 'private' }],
      [{ ...fixture.jwk, use: 'enc' }],
      [{ ...fixture.jwk, n: 'AQ' }],
      Array.from({ length: 33 }, () => fixture.jwk),
    ]) {
      await expect(
        new IdentityAccessTokenVerifier(
          profile,
          async () => Response.json({ keys }),
          () => iat * 1000,
        ).verifyToken(value),
      ).rejects.toThrow();
    }
    const transport = vi.fn<typeof fetch>();
    const denied = new IdentityAccessTokenVerifier(
      { ...profile, deniedKids: ['first'] },
      transport,
    );
    await expect(denied.verifyToken(value)).rejects.toThrow();
    expect(transport).not.toHaveBeenCalled();
  });
});
