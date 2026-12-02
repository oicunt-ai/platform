# OICUNT Identity Service

Accounts provides public registration, sign-in, email verification and password recovery using Better Auth, with system typography, appearance controls, keyboard focus and live status messages. Public registration is disabled by default. Product identity is never inferred from browser query parameters. The OAuth Provider validates signed authorization continuations and redirects. Duplicate registration and email-help responses do not reveal account existence.

Enable registration explicitly with `IDENTITY_PUBLIC_REGISTRATION=true` and configured email delivery. In production and staging, first smoke-test verification and password recovery through the real delivery service, then set `IDENTITY_EMAIL_DELIVERY_VERIFIED=true` as the operator's acknowledgement. Startup refuses public registration without these prerequisites. Delivery errors fail registration; users can recover using resend.

Verified public accounts receive a unique personal tenant through Identity policy. Provisioning uses the stable account UUID and database uniqueness constraints. Identity asks the Usage service to create an account allowance grant, then grants BILLY entitlement; if Usage provisioning fails, entitlement stays absent and a retry or reconciliation can finish the operation. Suspended and withdrawn accounts are never reactivated. The Gateway must have `ENABLE_USAGE_ADMISSION=true` and a working Usage service; Usage admits up to `USAGE_FREE_DAILY_REQUESTS` AI message requests per authenticated account per UTC day (50 by default). The counter resets at midnight UTC. Existing grants and historical counters remain untouched; existing entitled accounts need no grant backfill. Exhausted daily allowances fail closed. Inference remains separately controlled by the operator.

Set `IDENTITY_FREE_USAGE_ENDPOINT` to the Usage service's `/internal/v1/usage/free-allowances` URL and use the same 32-character or longer shared secret in `IDENTITY_FREE_USAGE_SECRET` and `USAGE_FREE_PROVISION_SECRET`. Set `USAGE_FREE_DAILY_REQUESTS` to a strict positive integer to override the default. The provision endpoint is internal, authenticated and idempotent.

For deployment, configure a real HTTPS email relay with `IDENTITY_EMAIL_ENDPOINT` and `IDENTITY_EMAIL_SECRET`. The built-in relay contract sends `{kind,to,url}` as JSON with Bearer authentication. For direct Resend delivery, set `IDENTITY_EMAIL_ENDPOINT=https://api.resend.com/emails`, `IDENTITY_EMAIL_SECRET` to the API key and `IDENTITY_EMAIL_FROM` to a verified sender address. This sends verification and recovery messages with escaped HTML and plain text. Test a real inbox before setting `IDENTITY_EMAIL_DELIVERY_VERIFIED=true` in production. [Resend's official API example](https://resend.com/aws-lambda) documents the HTTP fields and Bearer authentication.

For Gmail SMTP, set `IDENTITY_SMTP_HOST=smtp.gmail.com`, `IDENTITY_SMTP_PORT=465`, `IDENTITY_SMTP_SECURE=true`, `IDENTITY_SMTP_USER` to the Gmail address, `IDENTITY_SMTP_PASSWORD` to its App Password, and optionally `IDENTITY_SMTP_FROM_NAME`. Set the credentials in the ignored local `platform/.env` or in protected deployment environment variables; never commit them. The local `pnpm identity` launch reads `platform/.env` through `--env-file=.env`. Other direct launches need these values in the process environment (for example, Node's `--env-file` option). SMTP is selected when either credential is filled, and both must then be valid. Empty local placeholders leave SMTP inactive. SMTP takes priority if HTTPS relay settings also exist. Port 587 is supported with `IDENTITY_SMTP_SECURE=false` and mandatory STARTTLS. Certificate validation is always on. Nodemailer 10 includes its TypeScript definitions. The sender address is the configured SMTP user. The adapter awaits SMTP acceptance before reporting delivery; failed sends return a retryable error and can be retried through Accounts. [Nodemailer SMTP settings](https://nodemailer.com/smtp) describe TLS behavior.

Registration accepts full name, email, password and matching confirmation (8–128 characters). It is limited to five attempts per IP per hour; sign-in and email requests have separate database-backed IP budgets. Verification and recovery also share a five-delivery-per-recipient rolling hour budget across IPs, using hashed recipient keys in the framework limiter store. The pinned framework handles duplicate emails and rejects privileged user fields. Keep a public ingress rate limit in front of Identity; only socket addresses are trusted by this service.

BILLY's Sign up action uses OIDC `prompt=create`. Links and verification callbacks retain the signed continuation. After verified sign-in, `/oauth2/continue` clears the create prompt through the provider. State, nonce, PKCE, callback allowlists and browser binding remain enforced. Application continuations expire after five minutes; the verification link remains valid for 30 minutes. After a delayed verification, restart Log in from BILLY.

Phase 06B.1 implements the first Identity Service candidate under `services/identity`. One Node process mounts Better Auth core, the official OAuth Provider and JWT plugins, Accounts login and recovery pages, and Platform health endpoints. PostgreSQL owns both framework and OICUNT state, under different schemas and roles. Live PostgreSQL and OIDC behavior are release gates. See [service architecture](../../docs/identity-service.md), [token contract](../../docs/contracts/identity-token-contract.md), and the [Better Auth evidence report](../../docs/decisions/identity-better-auth-proof-of-concept.md).

## Configuration

Supply secrets through a protected process environment. The service uses its dedicated variables and does not read sibling service environment files.

Identity requires Node.js 22 or newer because of its resolved Kysely version. The offline checks ran on Node.js 26.13.1.

| Variable                                                                               | Purpose                                                                                                                                                                                                                                                                                                                          |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                                                                             | `development`, `test`, `staging` or `production`. Staging follows production transport and email requirements.                                                                                                                                                                                                                   |
| `IDENTITY_HOST`, `IDENTITY_PORT`                                                       | Local defaults are `127.0.0.1` and `8091`. Deployed listeners can explicitly bind `0.0.0.0` behind trusted ingress.                                                                                                                                                                                                              |
| `IDENTITY_PUBLIC_ORIGIN`                                                               | Canonical origin with no trailing slash. Defaults to the local listener outside deployed environments. HTTPS is required in staging and production. The issuer is this origin plus `/api/auth`.                                                                                                                                  |
| `IDENTITY_DB_URL`, `IDENTITY_POLICY_DB_URL`                                            | Explicit credential-bearing `postgresql://` URLs for the same dedicated `oicunt_identity` or `oicunt_identity_*` database, with separate users. URL query overrides are rejected.                                                                                                                                                |
| `IDENTITY_DB_TLS`                                                                      | Verified PostgreSQL TLS. Required in deployed modes and for non-loopback database hosts.                                                                                                                                                                                                                                         |
| `IDENTITY_SECRET`                                                                      | Base64url-encoded random secret, at least 32 generated bytes. Protect it separately from PostgreSQL backups. Do not replace it casually because it protects framework data including signing keys.                                                                                                                               |
| `IDENTITY_TRUSTED_ORIGINS`                                                             | Optional comma-separated exact trusted origins. The Accounts origin is always included. Browser mutations on the public Identity listener additionally require the Accounts origin.                                                                                                                                              |
| `IDENTITY_GATEWAY_RESOURCE`                                                            | Exact resource URI on an origin distinct from Accounts and BILLY.                                                                                                                                                                                                                                                                |
| `IDENTITY_BILLY_CLIENT_ID`, `IDENTITY_BILLY_REDIRECT_URI`, `IDENTITY_BILLY_LOGOUT_URI` | Environment-specific ID, one exact callback and one exact logout return on the same BILLY origin.                                                                                                                                                                                                                                |
| `IDENTITY_SESSION_SECONDS`, `IDENTITY_TOKEN_SECONDS`                                   | Central session expiry (28,800 seconds default) and access-token lifetime (300 seconds default and maximum). Authorization codes expire after 60 seconds.                                                                                                                                                                        |
| `IDENTITY_KEY_ROTATION_SECONDS`, `IDENTITY_KEY_GRACE_SECONDS`                          | Default rotation every 30 days and grace of one day, using Better Auth's documented signing lifecycle. Grace is at least 960 seconds.                                                                                                                                                                                            |
| `IDENTITY_EMAIL_ENDPOINT`, `IDENTITY_EMAIL_SECRET`                                     | HTTPS transactional email adapter and Bearer credential. POST body contains `kind`, `to` and `url`. Supply a receiver with bounded delivery, audited sender configuration and redacted request logs. Required in deployed environments. Local deployments without email leave verification and recovery HTTP routes unavailable. |
| `IDENTITY_SMTP_HOST`, `IDENTITY_SMTP_PORT`, `IDENTITY_SMTP_SECURE`                     | SMTP server, port and implicit TLS setting. Defaults to Gmail port 465 and TLS when SMTP credentials are supplied. Port 587 requires STARTTLS.                                                                                                                                                                                   |
| `IDENTITY_SMTP_USER`, `IDENTITY_SMTP_PASSWORD`, `IDENTITY_SMTP_FROM_NAME`              | Gmail address, App Password and optional sender name. Credentials are required together; empty placeholders do not activate SMTP.                                                                                                                                                                                                |
| `IDENTITY_LOG_LEVEL`                                                                   | Shared Platform level, default `info`. Internal framework logging and telemetry are disabled.                                                                                                                                                                                                                                    |

At TLS ingress preserve the canonical Accounts `Host`, strip untrusted forwarding headers, and apply distributed per-source limits in addition to the service's database-backed limits. The service counts the direct socket source. When traffic arrives via one proxy, database rate limits are an aggregate backstop. Exclude query strings, cookies, credentials, request bodies and authorization headers from proxy and email-adapter logs.

## Database and explicit migration

Database allocation, migrations and accounts require separate operator approval. Use an administrator-provisioned dedicated database with `identity_auth` and `identity_policy` schemas. Use independent schema-owner/migration roles, then grant application roles only database CONNECT, their schema USAGE and the required CRUD. Do not grant runtime DDL or cross-schema access. The framework needs table DML in its own schema. The policy role needs SELECT on its revision/table data, INSERT and UPDATE on enrollment and entitlements, INSERT only on security audit, and its insert sequence permissions. Configure default privileges or grant them after reviewed migrations. The DSNs point only to dedicated resources.

Run from the Platform root with the authorized DDL credentials in the respective environment variables:

```powershell
pnpm.cmd install --frozen-lockfile
pnpm.cmd build
pnpm.cmd --filter @oicunt/service-identity migrate framework
pnpm.cmd --filter @oicunt/service-identity migrate policy
```

The framework command uses `getMigrations` from the installed Better Auth version against the pinned plugin configuration, verifies the resulting plan, and records its revision. The policy command applies versioned schema DDL for enrollment, personal tenancy, product entitlements and audit. Both serialize migration attempts. Provisioning runs after both. Restore the restricted runtime DSNs before running the private operator commands or starting the service. Startup checks both revisions and table availability. It never applies DDL. OAuth Provider seeds its configured resource through its supported PostgreSQL adapter when runtime initialization needs it.

```powershell
pnpm.cmd --filter @oicunt/service-identity start
curl.exe -fsS http://127.0.0.1:8091/healthz
curl.exe -fsS http://127.0.0.1:8091/readyz
curl.exe -fsS http://127.0.0.1:8091/api/auth/.well-known/openid-configuration
```

## Private operator actions

Use an authorized administrative shell with the runtime DSNs. The CLI reads a JSON record on stdin. Use a protected input channel or synthesize JSON from `Read-Host -AsSecureString` and trusted secret-store values. Keep its contents out of console history, source files and logs.

| Command after `pnpm.cmd --filter @oicunt/service-identity operator` | JSON keys                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bootstrap-operator`                                                | `email`, `name`, `password`. OS-trusted bootstrap only. This marks the preverified operator email as verified.                                                                                                                                      |
| `register-billy`, `rotate-billy-secret`                             | `operatorEmail`, `operatorPassword`, `secretFile`. Use a new filename in an ACL-restricted directory. The credential is written once and never printed. Transfer it to the product secret store and remove that file.                               |
| `provision-account`                                                 | `operatorEmail`, `operatorPassword`, `email`, `name`, `password`, `enrollmentId` (operator-generated UUID reused on retry). Delivers the account and tenant UUIDs. The operator supplies the initial credential through an approved secure channel. |
| `send-verification`                                                 | `operatorEmail`, `operatorPassword`, `email`. Requires a configured receiver.                                                                                                                                                                       |
| `suspend-account`, `withdraw-billy`                                 | `operatorEmail`, `operatorPassword`, `accountId`. Commits the policy denial before attempting framework ban or session removal. Retry the same action if cleanup fails.                                                                             |

Example input piping without a credential in the command line:

```powershell
$operatorEmail = Read-Host 'Operator email'
$operatorPassword = [pscredential]::new($operatorEmail, (Read-Host 'Operator password' -AsSecureString)).GetNetworkCredential().Password
try {
  @{
    operatorEmail = $operatorEmail
    operatorPassword = $operatorPassword
    secretFile = (Read-Host 'New protected output path')
  } | ConvertTo-Json -Compress | pnpm.cmd --filter @oicunt/service-identity operator register-billy
} finally {
  Remove-Variable operatorPassword
}
```

## HTTP and security boundaries

- Framework endpoints are under `/api/auth`. The allowlist includes sign-in, sign-out, selected profile and email flows, OAuth authorize/token/UserInfo/introspection/revocation/end-session, and JWKS. OIDC metadata is at `/api/auth/.well-known/openid-configuration` and RFC 8414 metadata is at `/.well-known/oauth-authorization-server/api/auth`.
- Private administration stays in the CLI. Public account sign-up is configuration gated and carries a bounded free allowance. Dynamic client registration, generic session JWT issuance, offline refresh, social provider and client-credentials grants remain unavailable. BILLY registration requires confidential authentication, S256, the exact callback, and the single Gateway resource. Consent is preapproved for this first-party client.
- Account creation reserves a personal tenant before framework enrollment. Retry uses the same protected unique enrollment reference and converges on the same account and tenant. A pending, unverified, suspended or unentitled account cannot receive a usable AI token. Ordinary profile updates never write authorization state.
- Authenticated introspection applies the framework's JWT and central session check, then independently checks live OICUNT policy. It returns inactive once suspension or withdrawal commits, including while framework session cleanup is pending. Phase 06B.1 verified this behavior against disposable PostgreSQL. BILLY's durable local session and stream checks are Phase 06D. A stolen previously issued JWT can remain valid to an offline Gateway verifier through expiry plus the proposed 15-second tolerance, at most 315 seconds after issuance.
- Configured signing is RS256, with encrypted persisted private keys and a published JWKS. Practice overlap, retirement and incident response before deploying. See the [Phase 06C Gateway profile and verification status](../../docs/gateway-authentication.md).
- Liveness is process-only. Readiness checks database connectivity, required tables and schema revisions. Signing keys are created lazily by the provider. HTTP applies exact origin checks to browser POSTs, an endpoint allowlist, deadlines and a 16 KiB body limit. The process closes the listener and drains pools on shutdown.

## Validation and authorized runtime test

The root `pnpm.cmd identity` launcher rebuilds Identity before loading `dist/start.js`, so registration, reset-page copy and Better Auth validation use the same compiled release. A running process still needs an operator-controlled restart to load a rebuilt artifact.

```powershell
pnpm.cmd --filter @oicunt/service-identity build
pnpm.cmd --filter @oicunt/service-identity test
pnpm.cmd type-check
pnpm.cmd lint
pnpm.cmd build
pnpm.cmd test --maxWorkers 1
pnpm.cmd format:check
```

On this Windows checkout the workspace-wide format check reports existing CRLF line-ending differences across the repository. Format the files you touch; the changed Identity harness and documentation pass `prettier --check`.

The relying-party and verifier dependencies are already declared in the Identity package: `openid-client@6.9.1`, `jose@6.2.18`, `pg@8.23.1` and `@types/pg@8.23.1`. A frozen install is sufficient; the harness needs no additional registry access.

Use another operator-authorized, empty loopback database named `oicunt_identity_test_*`, with separate owner roles for the two empty schemas. This is the only situation where test credentials are intentionally allowed to run DDL and create accounts. Set both DSNs and the other config variables above with synthetic values. Set the BILLY redirect and logout return to one unused loopback origin, such as `http://127.0.0.1:8092/callback` and `http://127.0.0.1:8092/signed-out`. The harness handles those callback URLs directly and starts only the Identity listener. It captures framework email in memory, tests OAuth using `openid-client` and JOSE, and reports sanitized results.

The harness drives top-level authorization and end-session requests through Node's core HTTP client. Node's `fetch` marks requests as CORS fetches, which makes Better Auth return a JSON navigation hint instead of a redirect. After the accelerated rotation, the harness reruns OIDC discovery before the code exchange so the relying party resolves the new `kid` instead of reusing its cached JWKS.

```powershell
$env:NODE_ENV = 'test'
$env:IDENTITY_DB_URL = '<auth-role test DSN>'
$env:IDENTITY_POLICY_DB_URL = '<policy-role test DSN>'
$env:IDENTITY_SECRET = '<generated base64url secret>'
$env:IDENTITY_PUBLIC_ORIGIN = 'http://127.0.0.1:8091'
$env:IDENTITY_GATEWAY_RESOURCE = 'https://gateway.example.test'
$env:IDENTITY_BILLY_CLIENT_ID = 'billy-06b1-test'
$env:IDENTITY_BILLY_REDIRECT_URI = 'http://127.0.0.1:8092/callback'
$env:IDENTITY_BILLY_LOGOUT_URI = 'http://127.0.0.1:8092/signed-out'
$env:IDENTITY_RUN_PG_TESTS = '1'
pnpm.cmd --filter @oicunt/service-identity test:postgres
```

For key rotation, point both DSNs at a second independently approved empty test database before rerunning with the accelerated key policy. The normal run takes about two minutes because it waits for real code and session expiry.

```powershell
$env:IDENTITY_TEST_ROTATION = '1'
pnpm.cmd --filter @oicunt/service-identity test:postgres
Remove-Item Env:IDENTITY_TEST_ROTATION, Env:IDENTITY_RUN_PG_TESTS
```

To include the Phase 06C Gateway verifier in the normal profile, build the workspace and set `IDENTITY_TEST_GATEWAY=1`. The harness starts the built Gateway on an ephemeral port with the Identity profile, a mock Orchestrator and Usage disabled, then sends both real access tokens through Gateway context and protected resources:

```powershell
pnpm.cmd build
$env:IDENTITY_TEST_GATEWAY = '1'
pnpm.cmd --filter @oicunt/service-identity test:postgres
Remove-Item Env:IDENTITY_TEST_GATEWAY
```

### Recorded runtime evidence (2026-11-30)

Two isolated profiles ran against disposable PostgreSQL 16.16 databases on a random loopback port. Each database had empty `identity_auth` and `identity_policy` schemas owned by separate login roles. The runs used only synthetic loopback origins and generated credentials.

- `PASS repeatable migrations, verification delivery, unique personal tenants and concurrent provisioning`
- `PASS interactive S256 grant, relying-party nonce and signature, and exact access JWT profile`
- `PASS OAuth rejection cases, account isolation, logout, withdrawal and suspension`
- `PASS PostgreSQL persistence, code expiry and central session expiry`
- Rotation profile: `PASS new signing key, overlap, and old-key retirement`
- Gateway profile: `PASS real Identity tokens through Gateway context and resources with signed mock downstream context`

Readiness completed in 60-117 ms. Combined service and test process samples ranged from 99 to 128 MiB RSS and 30 to 44 MiB heap; these are not production capacity measurements. Close the test process, remove the test opt-in variables and have the authorized database administrator remove only these named test databases and roles. The disposable container, both databases, the test roles and the temporary credentials were removed after this run.
