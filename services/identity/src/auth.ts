import {
  oauthProvider,
  oauthProviderAuthServerMetadata,
  oauthProviderOpenIdConfigMetadata,
} from '@better-auth/oauth-provider';
import { APIError, betterAuth, type BetterAuthOptions } from 'better-auth';
import { admin, jwt } from 'better-auth/plugins';
import type { Pool } from 'pg';
import { AUTH_PATH, type IdentityConfig } from './config.js';
import type { DeliverEmail } from './email.js';
import { isLiveIntrospection, UUID, type EntitlementReader } from './policy.js';

export const SCOPES = ['openid', 'profile', 'email'] as const;

export interface IdentityAuth {
  handle(request: Request): Promise<Response>;
  openidMetadata(request: Request): Promise<Response>;
  oauthMetadata(request: Request): Promise<Response>;
  bootstrapOperator(email: string, name: string, password: string): Promise<string>;
  operatorSession(email: string, password: string): Promise<Headers>;
  closeOperatorSession(headers: Headers): Promise<void>;
  requireOperator(headers: Headers): Promise<string>;
  resolveEnrollment(
    headers: Headers,
    data: { email: string; name: string; password: string; enrollmentId: string },
  ): Promise<string>;
  sendVerification(email: string): Promise<void>;
  registerBilly(headers: Headers): Promise<{ clientId: string; secret: string }>;
  rotateBillySecret(headers: Headers): Promise<{ clientId: string; secret: string }>;
  revokeAccountSessions(headers: Headers, accountId: string, suspend: boolean): Promise<void>;
}

function authOptions(
  config: IdentityConfig,
  database: Pool,
  policy: EntitlementReader,
  deliverEmail?: DeliverEmail,
) {
  const productionCookies = config.publicOrigin.startsWith('https:');
  return {
    appName: 'OICUNT Accounts',
    baseURL: config.issuer,
    basePath: AUTH_PATH,
    secret: config.secret,
    trustedOrigins: config.trustedOrigins,
    database,
    disabledPaths: ['/token'],
    telemetry: { enabled: false },
    logger: { disabled: true },
    onAPIError: { errorURL: config.publicOrigin + '/auth-error' },
    advanced: {
      database: { generateId: 'uuid' },
      useSecureCookies: productionCookies,
      trustedProxyHeaders: false,
      ipAddress: { ipAddressHeaders: ['x-identity-client-ip'] },
      defaultCookieAttributes: { httpOnly: true, sameSite: 'lax', secure: productionCookies },
    },
    session: {
      expiresIn: config.sessionSeconds,
      disableSessionRefresh: true,
      cookieCache: { enabled: false },
    },
    rateLimit: {
      enabled: true,
      storage: 'database',
      window: 60,
      max: 240,
      customRules: {
        '/sign-in/email': { window: 60, max: 10 },
        '/request-password-reset': { window: 60, max: 5 },
        '/send-verification-email': { window: 60, max: 5 },
        // The relying party introspects per request and during streams. The ingress
        // limits this path independently of the cookie-authenticated endpoints.
        '/oauth2/introspect': { window: 60, max: 300 },
      },
    },
    user: {
      additionalFields: {
        enrollmentRef: {
          type: 'string',
          required: false,
          input: false,
          returned: false,
          unique: true,
        },
      },
    },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      requireEmailVerification: true,
      minPasswordLength: 12,
      maxPasswordLength: 128,
      revokeSessionsOnPasswordReset: true,
      ...(deliverEmail
        ? {
            async sendResetPassword({ user, url }) {
              await deliverEmail({ kind: 'password-reset', to: user.email, url });
            },
          }
        : {}),
    },
    ...(deliverEmail
      ? {
          emailVerification: {
            expiresIn: 1800,
            async sendVerificationEmail({ user, url }) {
              await deliverEmail({ kind: 'verification', to: user.email, url });
            },
          },
        }
      : {}),
    plugins: [
      admin(),
      jwt({
        disableSettingJwtHeader: true,
        jwks: {
          keyPairConfig: { alg: 'RS256', modulusLength: 2048 },
          rotationInterval: config.rotationSeconds,
          gracePeriod: config.keyGraceSeconds,
        },
        jwt: { issuer: config.issuer },
      }),
      oauthProvider({
        loginPage: '/sign-in',
        consentPage: '/consent',
        scopes: [...SCOPES],
        requireOpenId: true,
        grantTypes: ['authorization_code'],
        allowDynamicClientRegistration: false,
        allowUnauthenticatedClientRegistration: false,
        generateClientId: () => config.clientId,
        codeExpiresIn: 60,
        accessTokenExpiresIn: config.tokenSeconds,
        idTokenExpiresIn: 600,
        enforcePerClientResources: true,
        resources: [
          {
            identifier: config.gatewayResource,
            allowedScopes: [...SCOPES],
            accessTokenTtl: config.tokenSeconds,
            signingAlgorithm: 'RS256',
          },
        ],
        validateRedirectUri: (uri, registeredUris, allowed) =>
          allowed && uri === config.redirectUri && registeredUris.includes(uri),
        allowInsecureRedirectUri: (uri) =>
          !productionCookies && (uri.href === config.redirectUri || uri.href === config.logoutUri),
        clientPrivileges: ({ user }) => user?.role === 'admin',
        resourcePrivileges: ({ user }) => user?.role === 'admin',
        customTokenResponseFields({ verificationValue }) {
          const bound = verificationValue?.resource;
          if (bound?.length !== 1 || bound[0] !== config.gatewayResource) {
            throw new APIError('BAD_REQUEST', { error: 'invalid_target' });
          }
          return {};
        },
        extensions: [
          {
            claims: {
              async accessToken({ user, client, resources, sessionId, grantType }) {
                if (
                  !user?.emailVerified ||
                  !UUID.test(user.id) ||
                  !sessionId ||
                  client.clientId !== config.clientId ||
                  grantType !== 'authorization_code' ||
                  resources?.length !== 1 ||
                  resources[0] !== config.gatewayResource
                ) {
                  throw new APIError('FORBIDDEN', { error: 'access_denied' });
                }
                const entitlement = await policy.entitlement(user.id);
                if (!entitlement) throw new APIError('FORBIDDEN', { error: 'access_denied' });
                return { ...entitlement };
              },
            },
          },
        ],
      }),
    ],
  } satisfies BetterAuthOptions;
}

export function identityMigrationOptions(
  config: IdentityConfig,
  database: Pool,
): BetterAuthOptions {
  return authOptions(config, database, { entitlement: async () => undefined });
}

export function createIdentityAuth(
  config: IdentityConfig,
  database: Pool,
  policy: EntitlementReader,
  deliverEmail?: DeliverEmail,
): IdentityAuth {
  const auth = betterAuth(authOptions(config, database, policy, deliverEmail));
  const openidMetadata = oauthProviderOpenIdConfigMetadata(auth);
  const oauthMetadata = oauthProviderAuthServerMetadata(auth);

  return {
    openidMetadata,
    oauthMetadata,
    async handle(request) {
      const path = new URL(request.url).pathname;
      const response = await auth.handler(request);
      if (
        (path === AUTH_PATH + '/send-verification-email' ||
          path === AUTH_PATH + '/request-password-reset') &&
        response.status !== 429
      ) {
        await response.body?.cancel();
        return Response.json({ status: true });
      }
      if (response.status >= 500) {
        await response.body?.cancel();
        return Response.json({ error: 'temporarily_unavailable' }, { status: 503 });
      }
      if (path === AUTH_PATH + '/oauth2/introspect' && response.ok) {
        const payload = (await response.json()) as Record<string, unknown>;
        // The provider has already authenticated the client, verified the JWT and checked its
        // central session. Check current OICUNT policy even if session deletion is delayed.
        if (
          payload['active'] !== true ||
          payload['azp'] !== config.clientId ||
          typeof payload['sub'] !== 'string' ||
          typeof payload['sid'] !== 'string' ||
          !payload['sid'] ||
          !isLiveIntrospection(payload, await policy.entitlement(payload['sub']))
        ) {
          return Response.json(
            { active: false },
            { status: 200, headers: { 'Cache-Control': 'no-store' } },
          );
        }
        return Response.json(payload, { headers: { 'Cache-Control': 'no-store' } });
      }
      if (path === AUTH_PATH + '/sign-in/email' && response.ok) {
        // Use the native cookie and authorized navigation. Do not echo the central session credential.
        const payload = (await response.json()) as { redirect?: unknown; url?: unknown };
        const headers = new Headers(response.headers);
        headers.delete('content-length');
        return Response.json(
          typeof payload.url === 'string'
            ? { url: payload.url, redirect: true }
            : { redirect: false },
          { status: response.status, headers },
        );
      }
      return response;
    },
    async bootstrapOperator(email, name, password) {
      const { user } = await auth.api.createUser({
        body: { email, name, password, role: 'admin', data: { emailVerified: true } },
      });
      return user.id;
    },
    async operatorSession(email, password) {
      const output = await auth.api.signInEmail({ body: { email, password }, returnHeaders: true });
      const session = output.headers
        .getSetCookie()
        .find((cookie) => /^(?:__Secure-)?better-auth\.session_token=/.test(cookie))
        ?.split(';')[0];
      if (!session) throw new Error('Identity operator authentication failed');
      return new Headers({ cookie: session, origin: config.publicOrigin });
    },
    async closeOperatorSession(headers) {
      await auth.api.signOut({ headers });
    },
    async requireOperator(headers) {
      const session = await auth.api.getSession({ headers });
      if (session?.user.role !== 'admin')
        throw new Error('Identity operator authorization required');
      return session.user.id;
    },
    async resolveEnrollment(headers, data) {
      const existing = await auth.api.listUsers({
        headers,
        query: {
          filterField: 'enrollmentRef',
          filterValue: data.enrollmentId,
          filterOperator: 'eq',
          limit: 2,
        },
      });
      if (existing.users.length > 1) throw new Error('Nonunique enrollment reference');
      const previous = existing.users[0];
      if (previous) {
        if (previous.email !== data.email || previous.role !== 'user')
          throw new Error('Enrollment account mismatch');
        // A previous framework call may have created its user before linking the credential.
        await auth.api.setUserPassword({
          headers,
          body: { userId: previous.id, newPassword: data.password },
        });
        return previous.id;
      }
      const { user } = await auth.api.createUser({
        headers,
        body: {
          email: data.email,
          name: data.name,
          password: data.password,
          data: { enrollmentRef: data.enrollmentId },
        },
      });
      return user.id;
    },
    async sendVerification(email) {
      if (!deliverEmail) throw new Error('Identity email delivery is not configured');
      await auth.api.sendVerificationEmail({
        body: { email, callbackURL: config.publicOrigin + '/sign-in' },
      });
    },
    async registerBilly(headers) {
      const client = await auth.api.adminCreateOAuthClient({
        headers,
        body: {
          client_name: 'BILLY',
          application_type: 'web',
          subject_type: 'public',
          redirect_uris: [config.redirectUri],
          post_logout_redirect_uris: [config.logoutUri],
          token_endpoint_auth_method: 'client_secret_basic',
          client_secret_expires_at: 0,
          response_types: ['code'],
          grant_types: ['authorization_code'],
          scope: SCOPES.join(' '),
          resources: [config.gatewayResource],
          enable_end_session: true,
          skip_consent: true,
          require_pkce: true,
        },
      });
      if (client.client_id !== config.clientId || !client.client_secret) {
        throw new Error('Unexpected BILLY registration');
      }
      return { clientId: client.client_id, secret: client.client_secret };
    },
    async rotateBillySecret(headers) {
      const client = await auth.api.rotateClientSecret({
        headers,
        body: { client_id: config.clientId },
      });
      if (client.client_id !== config.clientId || !client.client_secret) {
        throw new Error('Unexpected BILLY registration');
      }
      return { clientId: client.client_id, secret: client.client_secret };
    },
    async revokeAccountSessions(headers, accountId, suspend) {
      if (suspend) {
        await auth.api.banUser({
          headers,
          body: { userId: accountId, banReason: 'OICUNT operator suspension' },
        });
      } else {
        await auth.api.revokeUserSessions({ headers, body: { userId: accountId } });
      }
    },
  };
}
