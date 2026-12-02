import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
const smtp = vi.hoisted(() => ({
  sendMail: vi.fn(),
  createTransport: vi.fn(),
}));
vi.mock('nodemailer', () => ({ createTransport: smtp.createTransport }));
import { MemoryLogger } from '@oicunt/logging';
import { accountsPage, accountsScript, accountsStyle } from '../src/accounts.js';
import { identityMigrationOptions } from '../src/auth.js';
import { loadIdentityConfig } from '../src/config.js';
import { createEmailDelivery, emailContent } from '../src/email.js';
import { createIdentityHttp } from '../src/http.js';
import { isLiveIntrospection, mapEntitlement } from '../src/policy.js';
import { checkSchemas, FRAMEWORK_REVISION, POLICY_REVISION } from '../src/schema.js';

const env = {
  NODE_ENV: 'test',
  IDENTITY_DB_URL: 'postgresql://test_auth:fixture@127.0.0.1/oicunt_identity_test_unit',
  IDENTITY_POLICY_DB_URL: 'postgresql://test_policy:fixture@127.0.0.1/oicunt_identity_test_unit',
  IDENTITY_SECRET: 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG',
  IDENTITY_GATEWAY_RESOURCE: 'https://gateway.example.test',
  IDENTITY_BILLY_CLIENT_ID: 'billy-test-client',
  IDENTITY_BILLY_REDIRECT_URI: 'http://127.0.0.1:8092/callback',
  IDENTITY_BILLY_LOGOUT_URI: 'http://127.0.0.1:8092/signed-out',
};
const config = loadIdentityConfig(env);
const tenant = '6b7709ca-800f-4bcc-97bc-a21445b09643';

afterEach(() => vi.unstubAllGlobals());

describe('Identity configuration', () => {
  const smtpEnv = {
    IDENTITY_SMTP_HOST: 'smtp.gmail.com',
    IDENTITY_SMTP_PORT: '465',
    IDENTITY_SMTP_SECURE: 'true',
    IDENTITY_SMTP_USER: 'accounts@example.test',
    IDENTITY_SMTP_PASSWORD: 'app-password-fixture',
    IDENTITY_SMTP_FROM_NAME: 'OICUNT Accounts',
  };

  it('selects TLS SMTP when credentials are filled and tolerates blank local placeholders', () => {
    expect(
      loadIdentityConfig({ ...env, ...smtpEnv, IDENTITY_SMTP_USER: '', IDENTITY_SMTP_PASSWORD: '' })
        .email,
    ).toBeUndefined();
    expect(loadIdentityConfig({ ...env, ...smtpEnv }).email).toEqual({
      smtp: {
        host: 'smtp.gmail.com',
        port: 465,
        secure: true,
        user: 'accounts@example.test',
        password: 'app-password-fixture',
        fromName: 'OICUNT Accounts',
      },
    });
    expect(() => loadIdentityConfig({ ...env, ...smtpEnv, IDENTITY_SMTP_PASSWORD: '' })).toThrow(
      'IDENTITY_SMTP_PASSWORD',
    );
    expect(() => loadIdentityConfig({ ...env, ...smtpEnv, IDENTITY_SMTP_SECURE: 'false' })).toThrow(
      'IDENTITY_SMTP_SECURE',
    );
    expect(
      loadIdentityConfig({
        ...env,
        ...smtpEnv,
        IDENTITY_SMTP_PORT: '587',
        IDENTITY_SMTP_SECURE: 'false',
      }).email,
    ).toBeDefined();
    expect(
      loadIdentityConfig({
        ...env,
        ...smtpEnv,
        NODE_ENV: 'production',
        IDENTITY_PUBLIC_ORIGIN: 'https://accounts.example.test',
        IDENTITY_BILLY_REDIRECT_URI: 'https://billy.example.test/callback',
        IDENTITY_BILLY_LOGOUT_URI: 'https://billy.example.test/signed-out',
      }).email,
    ).toHaveProperty('smtp');
  });

  it('sends both email kinds over validated TLS SMTP and rejects internal delivery failures', async () => {
    smtp.createTransport.mockReturnValue({ sendMail: smtp.sendMail });
    const deliver = createEmailDelivery(loadIdentityConfig({ ...env, ...smtpEnv }));
    expect(smtp.createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        host: 'smtp.gmail.com',
        port: 465,
        secure: true,
        requireTLS: true,
        tls: expect.objectContaining({ rejectUnauthorized: true, minVersion: 'TLSv1.2' }),
        logger: false,
        debug: false,
      }),
    );
    const verification = {
      kind: 'verification' as const,
      to: 'recipient@example.test',
      url: 'http://127.0.0.1:8091/api/auth/verify-email?token=a&callbackURL=b',
    };
    smtp.sendMail.mockResolvedValueOnce({ accepted: [verification.to], rejected: [] });
    await expect(deliver?.(verification)).resolves.toBeUndefined();
    expect(smtp.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        from: { name: 'OICUNT Accounts', address: 'accounts@example.test' },
        to: verification.to,
        subject: 'Verify your OICUNT account',
        text: expect.stringContaining(verification.url),
        html: expect.stringContaining('token=a&amp;callbackURL=b'),
      }),
    );
    const recovery = {
      kind: 'password-reset' as const,
      to: verification.to,
      url: 'http://127.0.0.1:8091/api/auth/reset-password/token',
    };
    smtp.sendMail.mockResolvedValueOnce({ accepted: [recovery.to], rejected: [] });
    await expect(deliver?.(recovery)).resolves.toBeUndefined();
    expect(emailContent(recovery).html).toContain('Reset your password');
    smtp.sendMail.mockRejectedValueOnce(new Error('private-value'));
    await expect(deliver?.(verification)).rejects.toThrow(/^Identity email delivery failed$/);
    smtp.sendMail.mockResolvedValueOnce({ accepted: [], rejected: [verification.to] });
    await expect(deliver?.(verification)).rejects.toThrow(/^Identity email delivery failed$/);
  });
  it('requires explicit public registration and configured, verified deployed delivery', () => {
    expect(config.publicRegistration).toBe(false);
    expect(() => loadIdentityConfig({ ...env, IDENTITY_PUBLIC_REGISTRATION: 'true' })).toThrow(
      'IDENTITY_PUBLIC_REGISTRATION',
    );
    expect(() => loadIdentityConfig({ ...env, IDENTITY_PUBLIC_REGISTRATION: 'yes' })).toThrow(
      'IDENTITY_PUBLIC_REGISTRATION',
    );
    const delivery = {
      IDENTITY_EMAIL_ENDPOINT: 'https://mail.example.test/send',
      IDENTITY_EMAIL_SECRET: 'x'.repeat(40),
      IDENTITY_FREE_USAGE_ENDPOINT: 'https://usage.example.test/internal/v1/usage/free-allowances',
      IDENTITY_FREE_USAGE_SECRET: 'y'.repeat(40),
    };
    expect(
      loadIdentityConfig({ ...env, ...delivery, IDENTITY_PUBLIC_REGISTRATION: 'true' })
        .publicRegistration,
    ).toBe(true);
    const deployed = {
      ...env,
      ...delivery,
      NODE_ENV: 'production',
      IDENTITY_PUBLIC_REGISTRATION: 'true',
      IDENTITY_PUBLIC_ORIGIN: 'https://accounts.example.test',
      IDENTITY_BILLY_REDIRECT_URI: 'https://billy.example.test/callback',
      IDENTITY_BILLY_LOGOUT_URI: 'https://billy.example.test/signed-out',
    };
    expect(() => loadIdentityConfig(deployed)).toThrow('IDENTITY_EMAIL_DELIVERY_VERIFIED');
    expect(
      loadIdentityConfig({ ...deployed, IDENTITY_EMAIL_DELIVERY_VERIFIED: 'true' })
        .publicRegistration,
    ).toBe(true);
  });

  it('only exposes registration pages when enabled and preserves signed navigation', () => {
    expect(accountsPage('/sign-up', true)).toBeUndefined();
    const registration = accountsPage('/sign-up', true, true) ?? '';
    expect(registration).toContain('passwordConfirmation');
    expect(registration.match(/minlength="8" maxlength="128"/g)).toHaveLength(2);
    expect(registration).toContain('Use 8–128 characters.');
    const reset = accountsPage('/reset-password', true) ?? '';
    expect(reset).toContain('minlength="8" maxlength="128"');
    expect(reset).toContain('Use 8–128 characters.');
    expect(accountsScript).toContain("PASSWORD_TOO_SHORT: 'Use at least 8 characters.'");
    expect(accountsPage('/sign-in', true, true)).toContain('data-account-link href="/sign-up"');
    expect(accountsScript).toContain("'/api/auth/oauth2/continue'");
  });
  it('defaults to a loopback listener and a canonical issuer', () => {
    expect(config.host).toBe('127.0.0.1');
    expect(config.port).toBe(8091);
    expect(config.issuer).toBe('http://127.0.0.1:8091/api/auth');
    expect(config.tokenSeconds).toBe(300);
  });

  it.each([
    ['IDENTITY_DB_URL', 'postgresql://role:password@127.0.0.1/application'],
    ['IDENTITY_SECRET', 'private-value'],
    ['IDENTITY_PORT', '8091invalid'],
    ['IDENTITY_TOKEN_SECONDS', '301'],
    ['IDENTITY_TRUSTED_ORIGINS', 'https://*.example.test'],
    ['IDENTITY_BILLY_REDIRECT_URI', 'http://127.0.0.1:8092/callback#'],
    ['IDENTITY_PUBLIC_ORIGIN', 'https://user:private-value@accounts.example.test'],
  ])('rejects invalid %s without including its value', (key, value) => {
    expect(() => loadIdentityConfig({ ...env, [key]: value })).toThrow(
      `Invalid or missing identity configuration: ${key}`,
    );
  });

  it('rejects a reused database role and insecure deployed mode', () => {
    expect(() =>
      loadIdentityConfig({ ...env, IDENTITY_POLICY_DB_URL: env.IDENTITY_DB_URL }),
    ).toThrow('IDENTITY_POLICY_DB_URL');
    const deployed = {
      ...env,
      NODE_ENV: 'production',
      IDENTITY_PUBLIC_ORIGIN: 'https://accounts.example.test',
      IDENTITY_BILLY_REDIRECT_URI: 'https://billy.example.test/callback',
      IDENTITY_BILLY_LOGOUT_URI: 'https://billy.example.test/signed-out',
    };
    expect(() => loadIdentityConfig({ ...deployed, IDENTITY_DB_TLS: 'false' })).toThrow(
      'IDENTITY_DB_TLS',
    );
    expect(() => loadIdentityConfig(deployed)).toThrow('IDENTITY_EMAIL_ENDPOINT');
    expect(
      loadIdentityConfig({
        ...deployed,
        IDENTITY_EMAIL_ENDPOINT: 'https://mail.example.test/send',
        IDENTITY_EMAIL_SECRET: 'a'.repeat(40),
      }).dbTls,
    ).toBe(true);
  });

  it('redacts transport errors from the email adapter', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('private-value')));
    const send = createEmailDelivery({
      ...config,
      email: { endpoint: 'https://mail.example.test/send', secret: 'private-value' },
    });
    await expect(
      send?.({
        kind: 'verification',
        to: 'fixture@example.test',
        url: 'https://accounts.example.test/verify',
      }),
    ).rejects.toThrow(/^Identity email delivery failed$/);
  });
  it('formats configured provider email without exposing the action URL in logs', async () => {
    const sent = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', sent);
    const deliver = createEmailDelivery({
      ...config,
      email: {
        endpoint: 'https://api.resend.com/emails',
        secret: 'provider-key',
        from: 'accounts@example.test',
      },
    });
    await deliver?.({
      kind: 'verification',
      to: 'recipient@example.test',
      url: 'https://accounts.example.test/verify?a=1&b=2',
    });
    const payload = JSON.parse(sent.mock.calls[0]![1].body as string);
    expect(payload).toMatchObject({
      from: 'accounts@example.test',
      to: ['recipient@example.test'],
      subject: 'Verify your OICUNT account',
    });
    expect(payload.html).toContain('a=1&amp;b=2');
  });
});

describe('Entitlement and schema checks', () => {
  it('maps only database-owned tenant identity and the approved permission', () => {
    const entitlement = mapEntitlement(tenant);
    expect(entitlement).toEqual({
      tenant_id: tenant,
      product_id: 'billy',
      permissions: ['ai:use'],
    });
    expect(() => mapEntitlement('editable-metadata')).toThrow();
    expect(isLiveIntrospection({ ...entitlement }, entitlement)).toBe(true);
    expect(
      isLiveIntrospection({ ...entitlement, tenant_id: 'editable-metadata' }, entitlement),
    ).toBe(false);
    expect(
      isLiveIntrospection({ ...entitlement, permissions: ['ai:use', 'admin'] }, entitlement),
    ).toBe(false);
    expect(isLiveIntrospection({ ...entitlement }, undefined)).toBe(false);
  });

  it('requires both schema revisions and their tables', async () => {
    const auth = new pg.Pool();
    const policy = new pg.Pool();
    vi.spyOn(auth, 'query').mockImplementation(
      vi.fn().mockResolvedValue({ rows: [{ revision: FRAMEWORK_REVISION, available: true }] }),
    );
    const query = vi
      .fn()
      .mockResolvedValue({ rows: [{ version: POLICY_REVISION, available: true }] });
    vi.spyOn(policy, 'query').mockImplementation(query);
    try {
      await expect(checkSchemas(auth, policy)).resolves.toBe(true);
      query.mockResolvedValue({ rows: [{ version: POLICY_REVISION, available: false }] });
      await expect(checkSchemas(auth, policy)).resolves.toBe(false);
    } finally {
      await Promise.all([auth.end(), policy.end()]);
    }
  });
});

describe('Identity HTTP boundary', () => {
  it('renders restrained Accounts pages without trusting browser branding or exposing enrollment', () => {
    const signIn = accountsPage('/sign-in', true) ?? '';
    expect(signIn).toContain('autocomplete="username"');
    expect(signIn).toContain('aria-controls="password"');
    expect(signIn).toContain('href="/email-help"');
    expect(signIn).not.toContain('sign-up');
    expect(signIn).not.toContain('<script>');
    expect(accountsPage('/sign-in', false)).toContain('Contact the team that invited you');
    expect(accountsPage('/email-help', false)).toBeUndefined();
    expect(accountsPage('/reset-password', false)).toBeUndefined();
    expect(accountsPage('/auth-error', true)).toContain('invalid or has expired');
    expect(accountsPage('/signed-out', true)).toContain('Signed out');
    expect(accountsPage('/consent', true)).not.toContain('BILLY');
    expect(accountsScript).toContain('input.oauth_query = params.toString()');
    expect(accountsScript).toContain("input.token = params.get('token')");
    expect(accountsStyle).toContain('prefers-color-scheme:dark');
    expect(signIn).toContain('aria-label="Appearance"');
    expect(accountsScript).toContain("localStorage.getItem('oicunt-appearance')");
    expect(accountsStyle).toContain(':focus-visible');
  });

  it('protects routes, handles readiness and redacts failures', async () => {
    const logger = new MemoryLogger();
    const handle = vi.fn(async (request: Request) => {
      if (request.url.endsWith('/jwks')) throw new Error('private-value');
      return Response.json({ origin: new URL(request.url).origin });
    });
    const metadata = async (): Promise<Response> => Response.json({ issuer: config.issuer });
    const readiness = vi.fn<() => Promise<boolean>>().mockResolvedValue(false);
    const server = createIdentityHttp(
      config,
      { handle, openidMetadata: metadata, oauthMetadata: metadata },
      logger,
      readiness,
    );
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const headers = { Host: new URL(config.publicOrigin).host };
    function send(
      path: string,
      requestHeaders: Record<string, string>,
      body?: string,
    ): Promise<Response> {
      return new Promise((resolve, reject) => {
        const options = { method: body === undefined ? 'GET' : 'POST', headers: requestHeaders };
        const req = httpRequest(url + path, options, (message) => {
          message.setEncoding('utf8');
          let data = '';
          message.on('data', (chunk: string) => {
            data += chunk;
          });
          message.on('end', () =>
            resolve(new Response(data, { status: message.statusCode ?? 500 })),
          );
          message.on('error', reject);
        });
        req.on('error', reject);
        req.end(body);
      });
    }
    const post = (path: string, body: string, origin?: string) =>
      send(
        path,
        {
          ...headers,
          'Content-Type': 'application/json',
          'Content-Length': String(Buffer.byteLength(body)),
          ...(origin ? { Origin: origin } : {}),
        },
        body,
      );
    try {
      expect((await fetch(url + '/healthz')).status).toBe(200);
      expect(readiness).not.toHaveBeenCalled();
      expect((await fetch(url + '/readyz')).status).toBe(503);
      readiness.mockResolvedValue(true);
      expect((await fetch(url + '/readyz')).status).toBe(200);
      expect((await fetch(url + '/api/auth/jwks')).status).toBe(400);
      expect((await post('/api/auth/admin/create-user', '{}', config.publicOrigin)).status).toBe(
        404,
      );
      expect((await post('/api/auth/sign-up/email', '{}', config.publicOrigin)).status).toBe(404);
      expect((await post('/api/auth/oauth2/register', '{}', config.publicOrigin)).status).toBe(404);
      expect((await post('/api/auth/sign-in/email', '{}')).status).toBe(403);
      expect(
        (await post('/api/auth/sign-in/email', 'a'.repeat(17_000), config.publicOrigin)).status,
      ).toBe(413);
      expect(
        (await post('/api/auth/request-password-reset', '{}', config.publicOrigin)).status,
      ).toBe(404);
      expect(handle).not.toHaveBeenCalled();
      const forwarded = await send('/api/auth/oauth2/authorize', {
        ...headers,
        'x-forwarded-proto': 'https',
        'x-forwarded-host': 'example.test',
      });
      expect(await forwarded.json()).toEqual({ origin: config.publicOrigin });
      const response = await send('/api/auth/jwks', headers);
      expect(response.status).toBe(503);
      expect(await response.text()).not.toContain('private-value');
      expect(JSON.stringify(logger.getEntries())).not.toContain('private-value');
    } finally {
      server.close();
      await once(server, 'close');
    }
  });

  it('builds the installed provider and migration options without opening a database connection', async () => {
    const pool = new pg.Pool();
    const connect = vi
      .spyOn(pool, 'connect')
      .mockRejectedValue(new Error('No database in this test'));
    try {
      const options = identityMigrationOptions(config, pool);
      expect(options).toMatchObject({
        baseURL: config.issuer,
        telemetry: { enabled: false },
        disabledPaths: ['/token'],
        emailAndPassword: {
          disableSignUp: true,
          requireEmailVerification: true,
          minPasswordLength: 8,
          maxPasswordLength: 128,
          revokeSessionsOnPasswordReset: true,
        },
        user: { additionalFields: { enrollmentRef: { input: false, returned: false } } },
      });
      expect(options.plugins?.map((plugin) => plugin.id)).toEqual([
        'admin',
        'jwt',
        'oauth-provider',
      ]);
      expect(connect).not.toHaveBeenCalled();
    } finally {
      await pool.end();
    }
  });
});
