import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, request as httpRequest } from 'node:http';
import os from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { loadIdentityConfig } from '../dist/config.js';
import { identityMigrationOptions } from '../dist/auth.js';
import { createPool } from '../dist/database.js';
import { createIdentityHttp } from '../dist/http.js';
import { migrateFramework } from '../dist/migrations.js';
import { checkSchemas, migratePolicy } from '../dist/schema.js';
import { assembleIdentity } from '../dist/service.js';

let step = 'execution authorization';
function check(condition, description) {
  if (!condition) throw new Error(description);
}

function fixturePassword() {
  return randomUUID() + randomUUID();
}

async function verifyGateway(config, jose, accounts) {
  const { GatewayServiceInstance, loadServiceConfig } =
    await import('../../api-gateway/dist/index.js');
  let refusedDevelopment = false;
  try {
    loadServiceConfig({
      environment: 'production',
      authProfile: 'development',
      enableUsageAdmission: false,
    });
  } catch {
    refusedDevelopment = true;
  }
  check(refusedDevelopment, 'Production Gateway accepted the development authentication profile');
  const secret = fixturePassword();
  const calls = [];
  const downstream = createServer((req, res) => {
    calls.push({ path: req.url, headers: req.headers });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, data: { conversations: [] } }));
  });
  let gateway;
  try {
    downstream.listen(0, '127.0.0.1');
    await once(downstream, 'listening');
    gateway = new GatewayServiceInstance({
      config: loadServiceConfig({
        environment: 'test',
        host: '127.0.0.1',
        port: 0,
        authProfile: 'identity',
        identityAuth: {
          issuer: config.issuer,
          jwksUri: config.issuer + '/jwks',
          resource: config.gatewayResource,
          userInfoAudience: config.issuer + '/oauth2/userinfo',
          clientId: config.clientId,
          deniedKids: [],
        },
        allowIdentityLoopbackHttp: true,
        orchestratorBaseUrl: 'http://127.0.0.1:' + downstream.address().port,
        orchestratorInternalSecret: secret,
        enableUsageAdmission: false,
      }),
    });
    const base = 'http://127.0.0.1:' + (await gateway.start());
    const get = (path, token) =>
      fetch(base + path, {
        headers: {
          Authorization: 'Bearer ' + token,
          'X-User-ID': 'spoofed',
          'X-Tenant-ID': 'spoofed',
        },
        signal: AbortSignal.timeout(5000),
      });
    const resource = '/api/v1/ai/conversations?limit=2';
    for (const [tokens, account] of accounts) {
      const result = await get('/api/v1/context', tokens.access_token);
      check(result.ok, 'Gateway context rejected an Identity access token');
      const { data } = await result.json();
      check(
        data.userId === account.accountId &&
          data.tenantId === account.tenantId &&
          data.permissions.join(',') === 'ai:use' &&
          !data.roles.length &&
          !data.scopes.length,
        'Gateway context did not map the Identity access token',
      );
      check((await get(resource, tokens.id_token)).status === 401, 'Gateway accepted an ID token');
      const [headerPart, payloadPart, signaturePart] = tokens.access_token.split('.');
      const tampered = `${headerPart}.${payloadPart}.${signaturePart[0] === 'A' ? 'B' : 'A'}${signaturePart.slice(1)}`;
      check((await get(resource, tampered)).status === 401, 'Gateway accepted a tampered token');
      check(
        (await get(resource, 'opaque-token')).status === 401,
        'Gateway accepted an opaque token',
      );
      check((await get(resource, tokens.access_token)).ok, 'Gateway resource request failed');
      const forwarded = calls.at(-1);
      const signed = forwarded.headers.authorization?.slice(7);
      check(signed && signed !== tokens.access_token, 'Missing separate internal JWT');
      const { payload } = await jose.jwtVerify(signed, new TextEncoder().encode(secret), {
        algorithms: ['HS256'],
        issuer: 'api-gateway',
        audience: 'ai-orchestrator',
      });
      check(
        forwarded.path === '/internal/v1/orchestrator/conversations?limit=2' &&
          payload.userId === account.accountId &&
          payload.tenantId === account.tenantId &&
          forwarded.headers['x-user-id'] === account.accountId &&
          forwarded.headers['x-tenant-id'] === account.tenantId,
        'Gateway downstream context or pagination mismatch',
      );
    }
    check(calls.length === accounts.length, 'Rejected requests reached the mock downstream');
    console.log(
      'PASS real Identity tokens through Gateway context and resources with signed mock downstream context',
    );
  } finally {
    try {
      await gateway?.stop();
    } finally {
      if (downstream.listening) {
        const closed = once(downstream, 'close');
        downstream.close();
        downstream.closeAllConnections();
        await closed;
      }
    }
  }
}

function snapshot(label) {
  const memory = process.memoryUsage();
  console.log(
    JSON.stringify({
      label,
      availableHostMiB: Math.round(os.freemem() / 1048576),
      rssMiB: Math.round(memory.rss / 1048576),
      heapUsedMiB: Math.round(memory.heapUsed / 1048576),
    }),
  );
}

async function main() {
  check(
    process.env.NODE_ENV === 'test' && process.env.IDENTITY_RUN_PG_TESTS === '1',
    'Explicit test database permission required',
  );
  const base = loadIdentityConfig();
  for (const value of [base.authDbUrl, base.policyDbUrl]) {
    const db = new URL(value);
    check(
      db.hostname === '127.0.0.1' && /^\/oicunt_identity_test_[a-z0-9_]+$/.test(db.pathname),
      'Use a dedicated test database',
    );
  }
  check(
    base.publicOrigin === `http://127.0.0.1:${base.port}` &&
      new URL(base.redirectUri).hostname === '127.0.0.1' &&
      new URL(base.logoutUri).hostname === '127.0.0.1',
    'Use loopback URLs for the test',
  );
  const rotation = process.env.IDENTITY_TEST_ROTATION === '1';
  const config = rotation
    ? { ...base, rotationSeconds: 8, keyGraceSeconds: 20 }
    : { ...base, sessionSeconds: 120 };
  snapshot('before startup');

  step = 'OIDC integration dependency imports';
  const rp = await import('openid-client');
  const jose = await import('jose');

  step = 'empty PostgreSQL schemas and repeatable framework and policy migrations';
  const authPool = createPool(config, 'identity_auth');
  const policyPool = createPool(config, 'identity_policy');
  try {
    for (const [pool, schema] of [
      [authPool, 'identity_auth'],
      [policyPool, 'identity_policy'],
    ]) {
      const result = await pool.query(
        'SELECT current_schema() AS schema, (SELECT count(*)::int FROM pg_tables WHERE schemaname = $1) AS tables',
        [schema],
      );
      check(
        result.rows[0]?.schema === schema && result.rows[0].tables === 0,
        'Test schemas must exist and be empty',
      );
    }
    await migrateFramework(authPool, identityMigrationOptions(config, authPool));
    await migratePolicy(policyPool);
    await migrateFramework(authPool, identityMigrationOptions(config, authPool));
    await migratePolicy(policyPool);
    check(await checkSchemas(authPool, policyPool), 'Migration revision checks failed');
    const version = await policyPool.query('SHOW server_version');
    console.log('PostgreSQL version', version.rows[0].server_version);
  } finally {
    await Promise.all([authPool.end(), policyPool.end()]);
  }

  const mail = new Map();
  const logger = { error: () => {} };
  function assemble() {
    return assembleIdentity(config, logger, async (message) => {
      if (message.kind === 'verification') mail.set(message.to, message.url);
    });
  }
  let service = assemble();
  let server;
  async function close() {
    if (server?.listening) {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    }
    await service.close();
  }
  async function request(path, options = {}) {
    const url = new URL(path, config.publicOrigin);
    const init = { ...options, redirect: 'manual', signal: AbortSignal.timeout(12000) };
    try {
      return await fetch(url, init);
    } catch (error) {
      // The harness restarts the service on the same port. Retry once when a
      // keep-alive socket from the previous listener was reset.
      if (error instanceof TypeError && error.cause?.code === 'ECONNRESET') return fetch(url, init);
      throw error;
    }
  }
  // Undici rewrites Sec-Fetch-Mode to "cors", which makes Better Auth answer
  // top-level authorization requests with a JSON navigation hint. Use the core
  // HTTP client so the harness behaves like a browser document navigation.
  function navigate(path, headers = {}) {
    return new Promise((resolve, reject) => {
      const req = httpRequest(
        new URL(path, config.publicOrigin),
        { method: 'GET', headers, signal: AbortSignal.timeout(12000) },
        (response) => {
          let body = '';
          response.setEncoding('utf8');
          response.on('data', (chunk) => {
            body += chunk;
          });
          response.on('end', () => {
            const normalized = new Headers();
            for (const [name, value] of Object.entries(response.headers)) {
              if (value !== undefined)
                normalized.set(name, Array.isArray(value) ? value.join(', ') : String(value));
            }
            resolve({
              status: response.statusCode ?? 500,
              headers: normalized,
              text: async () => body,
            });
          });
          response.on('error', reject);
        },
      );
      req.on('error', reject);
      req.end();
    });
  }
  async function start() {
    const started = performance.now();
    server = createIdentityHttp(
      config,
      service.auth,
      logger,
      () => checkSchemas(service.frameworkPool, service.policyPool),
      undefined,
      true,
    );
    server.listen(config.port, config.host);
    await once(server, 'listening');
    const listeningMs = Math.round(performance.now() - started);
    check((await request('/readyz')).ok, 'Readiness failed');
    console.log(JSON.stringify({ listeningMs, readyMs: Math.round(performance.now() - started) }));
  }

  try {
    step = 'startup and PostgreSQL readiness';
    await start();
    snapshot('ready');

    step = 'operator-provisioned BILLY registration and distinct enabled accounts';
    const operatorEmail = 'operator@example.test';
    const operatorPassword = fixturePassword();
    await service.auth.bootstrapOperator(operatorEmail, 'Synthetic Operator', operatorPassword);
    let operator = await service.auth.operatorSession(operatorEmail, operatorPassword);
    await service.auth.requireOperator(operator);
    const product = await service.auth.registerBilly(operator);
    const fixture = (name) => ({
      email: `${name}@example.test`,
      name,
      password: fixturePassword(),
      enrollmentId: randomUUID(),
    });
    const a = fixture('account-a');
    const b = fixture('account-b');
    const noGrant = fixture('no-grant');
    const provision = (data) =>
      service.policy.provision(data.enrollmentId, data.email, () =>
        service.auth.resolveEnrollment(operator, data),
      );
    const [userA, duplicate] = await Promise.all([provision(a), provision(a)]);
    const userB = await provision(b);
    const unentitledId = await service.auth.resolveEnrollment(operator, noGrant);
    check(
      userA.accountId === duplicate.accountId && userA.tenantId === duplicate.tenantId,
      'Concurrent enrollment returned different identities',
    );
    check(
      userA.accountId !== userB.accountId && userA.tenantId !== userB.tenantId,
      'Ownership IDs are shared',
    );
    check(!(await service.policy.entitlement(unentitledId)), 'Unexpected entitlement');
    for (const account of [a, b, noGrant]) {
      await service.auth.sendVerification(account.email);
      const link = mail.get(account.email);
      check(link && new URL(link).origin === config.publicOrigin, 'Verification message missing');
      const verified = await request(link);
      check(verified.status >= 200 && verified.status < 400, 'Verification failed');
      mail.delete(account.email);
    }
    console.log(
      'PASS repeatable migrations, verification delivery, unique personal tenants and concurrent provisioning',
    );

    step = 'OIDC discovery and confidential client configuration';
    const rpConfig = await rp.discovery(
      new URL(config.issuer),
      product.clientId,
      undefined,
      rp.ClientSecretBasic(product.secret),
      {
        execute: [rp.allowInsecureRequests, rp.enableNonRepudiationChecks],
      },
    );
    const meta = rpConfig.serverMetadata();
    check(
      meta.issuer === config.issuer &&
        meta.code_challenge_methods_supported?.includes('S256') &&
        meta.grant_types_supported?.length === 1 &&
        meta.grant_types_supported[0] === 'authorization_code',
      'Unexpected discovery policy',
    );
    check(
      meta.authorization_endpoint === config.issuer + '/oauth2/authorize' &&
        meta.token_endpoint === config.issuer + '/oauth2/token' &&
        meta.jwks_uri === config.issuer + '/jwks',
      'Unexpected discovery URLs',
    );

    async function begin(
      account,
      { cookie, scope = 'openid profile email', redirectUri = config.redirectUri } = {},
    ) {
      const pkceCodeVerifier = rp.randomPKCECodeVerifier();
      const expectedState = rp.randomState();
      const expectedNonce = rp.randomNonce();
      const codeChallenge = await rp.calculatePKCECodeChallenge(pkceCodeVerifier);
      const authorization = rp.buildAuthorizationUrl(rpConfig, {
        redirect_uri: redirectUri,
        scope,
        resource: config.gatewayResource,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        state: expectedState,
        nonce: expectedNonce,
      });
      const response = await navigate(authorization, {
        Accept: 'text/html',
        'Sec-Fetch-Mode': 'navigate',
        'Sec-Fetch-Dest': 'document',
        ...(cookie ? { Cookie: cookie } : {}),
      });
      const location = response.headers.get('location');
      check(location, 'Authorization did not redirect');
      let callback = new URL(location, config.publicOrigin);
      let sessionCookie = cookie;
      if (callback.origin === config.publicOrigin && callback.pathname === '/sign-in' && account) {
        const login = await request(config.issuer + '/sign-in/email', {
          method: 'POST',
          headers: {
            Origin: config.publicOrigin,
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            email: account.email,
            password: account.password,
            oauth_query: callback.searchParams.toString(),
          }),
        });
        const body = await login.json();
        check(
          login.ok && typeof body.url === 'string' && !('token' in body),
          'Interactive account login failed',
        );
        sessionCookie = login.headers
          .getSetCookie()
          .find((item) => /better-auth\.session_token=/.test(item))
          ?.split(';')[0];
        check(sessionCookie, 'Central session cookie missing');
        callback = new URL(body.url, config.publicOrigin);
      }
      return {
        callback,
        sessionCookie,
        checks: { pkceCodeVerifier, expectedState, expectedNonce, idTokenExpected: true },
      };
    }

    const exchange = (attempt, checks = attempt.checks, configured = rpConfig) =>
      rp.authorizationCodeGrant(configured, attempt.callback, checks);
    async function rejectsExchange(attempt, expectedError, checks, configured) {
      try {
        await exchange(attempt, checks, configured);
      } catch (error) {
        check(expectedError(error), 'Unexpected rejection type');
        return;
      }
      check(false, 'The relying party accepted an invalid transaction');
    }
    const oauthError = (expected) => (error) =>
      error instanceof rp.ResponseBodyError && error.error === expected;
    const relyingPartyError = (field) => (error) =>
      error instanceof rp.ClientError &&
      (error.message.includes(field) || String(error.cause?.message ?? '').includes(field));

    async function jwks() {
      const response = await request(meta.jwks_uri);
      check(response.ok, 'JWKS unavailable');
      return response.json();
    }
    async function access(token, expected, keys) {
      const result = await jose.jwtVerify(token, jose.createLocalJWKSet(keys ?? (await jwks())), {
        issuer: config.issuer,
        audience: config.gatewayResource,
        algorithms: ['RS256'],
        typ: 'at+jwt',
        requiredClaims: [
          'sub',
          'sid',
          'iat',
          'exp',
          'azp',
          'client_id',
          'tenant_id',
          'product_id',
          'permissions',
        ],
      });
      const { payload, protectedHeader } = result;
      check(
        protectedHeader.kid &&
          payload.azp === product.clientId &&
          payload.client_id === product.clientId &&
          payload.sub === expected.accountId &&
          payload.tenant_id === expected.tenantId &&
          payload.product_id === 'billy' &&
          JSON.stringify(payload.permissions) === '["ai:use"]' &&
          payload.exp > payload.iat &&
          payload.exp - payload.iat <= config.tokenSeconds &&
          Array.isArray(payload.aud) &&
          payload.aud.length === 2 &&
          payload.aud.includes(config.issuer + '/oauth2/userinfo'),
        'Access-token profile mismatch',
      );
      return result;
    }

    async function introspect(token) {
      return rp.tokenIntrospection(rpConfig, token);
    }

    step = 'genuine code flow, JWT and ID token checks';
    const loginA = await begin(a);
    const tokensA = await exchange(loginA);
    check(
      !tokensA.refresh_token && tokensA.claims()?.sub === userA.accountId,
      'Unexpected token response',
    );
    const oldKeys = await jwks();
    const initial = await access(tokensA.access_token, userA, oldKeys);
    const live = await introspect(tokensA.access_token);
    check(
      live.active === true && live.sid === initial.payload.sid,
      'Expected a live central session',
    );
    snapshot('interactive authorization');
    console.log(
      'PASS interactive S256 grant, relying-party nonce and signature, and exact access JWT profile',
    );

    if (rotation) {
      step = 'signing key overlap and retirement';
      await delay((config.rotationSeconds + 1) * 1000);
      step = 'signing key rotation: authorization';
      const attempt = await begin(a, { cookie: loginA.sessionCookie });
      step = 'signing key rotation: discovery refresh and code exchange';
      // oauth4webapi caches JWKS for up to 300 seconds per discovery object and
      // only retries after 60 seconds when a kid is unknown. Re-run discovery to
      // select the new key immediately, as a bounded client refresh would.
      const refreshed = await rp.discovery(
        new URL(config.issuer),
        product.clientId,
        undefined,
        rp.ClientSecretBasic(product.secret),
        {
          execute: [rp.allowInsecureRequests, rp.enableNonRepudiationChecks],
        },
      );
      const rotated = await exchange(attempt, attempt.checks, refreshed);
      step = 'signing key rotation: JWKS refresh';
      const newKeys = await jwks();
      const newer = await access(rotated.access_token, userA, newKeys);
      check(
        newer.protectedHeader.kid !== initial.protectedHeader.kid,
        'Signing key did not rotate',
      );
      await access(tokensA.access_token, userA, newKeys);
      await delay((config.keyGraceSeconds + 1) * 1000);
      check(
        !(await jwks()).keys.some((key) => key.kid === initial.protectedHeader.kid),
        'Old key is still published',
      );
      console.log('PASS new signing key, overlap, and old-key retirement');
      return;
    }

    step = 'scope, redirect, PKCE, state, nonce, client authentication and code reuse';
    await rejectsExchange(loginA, oauthError('invalid_grant'));
    let refusedIdToken = false;
    try {
      await access(tokensA.id_token, userA);
    } catch (error) {
      refusedIdToken = error instanceof jose.errors.JWTClaimValidationFailed;
    }
    check(refusedIdToken, 'ID token was not rejected by the access-token profile');
    let refusedJwtRevocation = false;
    try {
      await rp.tokenRevocation(rpConfig, tokensA.access_token);
    } catch (error) {
      refusedJwtRevocation = oauthError('unsupported_token_type')(error);
    }
    check(refusedJwtRevocation, 'Unexpected offline JWT revocation response');
    const userInfo = await rp.fetchUserInfo(rpConfig, tokensA.access_token, userA.accountId);
    check(userInfo.sub === userA.accountId, 'Unexpected UserInfo subject');
    const invalidRedirect = await begin(undefined, {
      cookie: loginA.sessionCookie,
      redirectUri: config.redirectUri + '/unregistered',
    });
    check(
      invalidRedirect.callback.origin === config.publicOrigin,
      'Unregistered redirect was accepted',
    );
    const invalidScope = await begin(undefined, {
      cookie: loginA.sessionCookie,
      scope: 'openid admin',
    });
    check(
      invalidScope.callback.searchParams.get('error') === 'invalid_scope',
      'Unexpected requested scope was accepted',
    );
    const wrongPkce = await begin(undefined, { cookie: loginA.sessionCookie });
    await rejectsExchange(wrongPkce, oauthError('invalid_grant'), {
      ...wrongPkce.checks,
      pkceCodeVerifier: rp.randomPKCECodeVerifier(),
    });
    const wrongState = await begin(undefined, { cookie: loginA.sessionCookie });
    await rejectsExchange(wrongState, relyingPartyError('state'), {
      ...wrongState.checks,
      expectedState: rp.randomState(),
    });
    const wrongNonce = await begin(undefined, { cookie: loginA.sessionCookie });
    await rejectsExchange(wrongNonce, relyingPartyError('nonce'), {
      ...wrongNonce.checks,
      expectedNonce: rp.randomNonce(),
    });
    const wrongClient = new rp.Configuration(
      meta,
      product.clientId,
      undefined,
      rp.ClientSecretBasic(fixturePassword()),
    );
    rp.allowInsecureRequests(wrongClient);
    await rejectsExchange(
      await begin(undefined, { cookie: loginA.sessionCookie }),
      (error) =>
        oauthError('invalid_client')(error) || error instanceof rp.WWWAuthenticateChallengeError,
      undefined,
      wrongClient,
    );
    await rejectsExchange(await begin(noGrant), oauthError('access_denied'));

    step = 'profile ownership and separate account issuance';
    const updated = await request(config.issuer + '/update-user', {
      method: 'POST',
      headers: {
        Origin: config.publicOrigin,
        Cookie: loginA.sessionCookie,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Changed name',
        tenant_id: userB.tenantId,
        permissions: ['admin'],
        enrollmentRef: randomUUID(),
      }),
    });
    check(updated.status < 500, 'Unexpected profile request failure');
    await access(
      (await exchange(await begin(undefined, { cookie: loginA.sessionCookie }))).access_token,
      userA,
    );
    const loginB = await begin(b);
    const tokensB = await exchange(loginB);
    await access(tokensB.access_token, userB);
    if (process.env.IDENTITY_TEST_GATEWAY === '1') {
      step = 'real Identity access tokens through Gateway';
      await verifyGateway(config, jose, [
        [tokensA, userA],
        [tokensB, userB],
      ]);
    }

    step = 'RP-initiated logout, policy withdrawal and suspension';
    const logoutState = rp.randomState();
    const endSession = rp.buildEndSessionUrl(rpConfig, {
      id_token_hint: tokensA.id_token,
      post_logout_redirect_uri: config.logoutUri,
      state: logoutState,
    });
    const loggedOut = await navigate(endSession, {
      Cookie: loginA.sessionCookie,
      Accept: 'text/html',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Dest': 'document',
    });
    const returnUrl = new URL(
      loggedOut.headers.get('location') ?? config.publicOrigin,
      config.publicOrigin,
    );
    check(
      returnUrl.origin + returnUrl.pathname === config.logoutUri &&
        returnUrl.searchParams.get('state') === logoutState,
      'Logout return mismatch',
    );
    check(
      (await introspect(tokensA.access_token)).active === false,
      'JWT remained active after central logout',
    );
    await access(tokensA.access_token, userA);
    // Commit withdrawal first. The service must report inactive even before session deletion.
    await service.policy.deny(userB.accountId, 'withdraw');
    check(
      (await introspect(tokensB.access_token)).active === false,
      'Withdrawn entitlement remained active',
    );
    await rejectsExchange(
      await begin(undefined, { cookie: loginB.sessionCookie }),
      oauthError('access_denied'),
    );
    await service.auth.revokeAccountSessions(operator, userB.accountId, false);

    const suspend = fixture('suspended');
    const userC = await provision(suspend);
    await service.auth.sendVerification(suspend.email);
    check((await request(mail.get(suspend.email))).status < 400, 'Verification failed');
    const loginC = await begin(suspend);
    const tokensC = await exchange(loginC);
    await service.policy.deny(userC.accountId, 'suspend');
    check(
      (await introspect(tokensC.access_token)).active === false,
      'Suspended entitlement remained active',
    );
    await service.auth.revokeAccountSessions(operator, userC.accountId, true);
    check(
      (await introspect(tokensC.access_token)).active === false,
      'Suspended session remained active',
    );
    console.log('PASS OAuth rejection cases, account isolation, logout, withdrawal and suspension');

    step = 'database persistence across a service restart';
    const beforeRestart = await jwks();
    await service.auth.closeOperatorSession(operator);
    await close();
    service = assemble();
    await start();
    operator = await service.auth.operatorSession(operatorEmail, operatorPassword);
    check(
      (await service.policy.entitlement(userA.accountId))?.tenant_id === userA.tenantId &&
        !(await service.policy.entitlement(userB.accountId)),
      'Account policy did not persist',
    );
    check(
      beforeRestart.keys.every((key) => typeof key.kid === 'string') &&
        (await jwks()).keys.some((key) =>
          beforeRestart.keys.some((previous) => previous.kid === key.kid),
        ),
      'No signing key persisted across restart',
    );
    const persisted = await begin(a);
    const persistedTokens = await exchange(persisted);
    const expiring = await begin(undefined, { cookie: persisted.sessionCookie });
    await service.auth.closeOperatorSession(operator);

    step = 'expired code while the central account session remains live';
    await delay(61000);
    check(
      (await introspect(persistedTokens.access_token)).active === true,
      'Central session ended before code check',
    );
    await rejectsExchange(expiring, oauthError('invalid_grant'));

    step = 'expired central session and residual access JWT signature';
    await delay((config.sessionSeconds - 59) * 1000);
    check(
      (await introspect(persistedTokens.access_token)).active === false,
      'Expired central session remained active',
    );
    await access(persistedTokens.access_token, userA);
    snapshot('after session checks');
    console.log('PASS PostgreSQL persistence, code expiry and central session expiry');
  } finally {
    await close();
  }
}

try {
  await main();
} catch {
  console.error('FAIL Identity integration at ' + step);
  process.exitCode = 1;
}
