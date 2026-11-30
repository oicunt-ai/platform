# Gateway authentication

Set `GATEWAY_AUTH_PROFILE=identity` explicitly in production and staging. Startup rejects the development profile or missing and invalid Identity configuration in either environment. Development and test retain the legacy development profile by default so the local issuer and launchers continue working. The Identity profile never falls back to the development issuer. For Identity tests over loopback HTTP, set `GATEWAY_IDENTITY_ALLOW_LOOPBACK_HTTP=true` in development or test only.

| Setting                              | Example                                               |
| ------------------------------------ | ----------------------------------------------------- |
| `GATEWAY_IDENTITY_ISSUER`            | `https://accounts.oicunt.ai/api/auth`                 |
| `GATEWAY_IDENTITY_JWKS_URI`          | `https://accounts.oicunt.ai/api/auth/jwks`            |
| `GATEWAY_IDENTITY_RESOURCE`          | `https://api.oicunt.ai`                               |
| `GATEWAY_IDENTITY_USERINFO_AUDIENCE` | `https://accounts.oicunt.ai/api/auth/oauth2/userinfo` |
| `GATEWAY_IDENTITY_BILLY_CLIENT_ID`   | Actual registered BILLY client ID                     |
| `GATEWAY_IDENTITY_DENIED_KIDS`       | Optional comma-separated list of compromised key IDs  |

The verifier checks the [access-token contract](contracts/identity-token-contract.md) with JOSE. It maps the signed subject and tenant to internal identity, and only `ai:use` can appear in permissions. Roles and API scopes stay empty. Invalid credentials yield a generic 401. Authenticated requests without the required AI permission receive 403 on protected AI routes before any Usage admission. The context endpoint returns authenticated identity. Orchestrator and Usage continue to receive separate signed internal credentials.

Each Gateway process caches the pinned JWKS. Requests trigger normal refresh five minutes after the last successful fetch. Refreshes share one in-flight request with a three-second deadline, a 64 KiB body limit, and a limit of 32 keys. The per-process cooldown is ten seconds and the negative cache holds at most 128 missing key IDs. Requests can use validated cached keys during a fetch outage until ten minutes after the last success. A cold or hard-expired cache fails closed. A valid set replaces the previous set atomically, including key retirement. Publish overlapping keys before retiring the old key where the issuer supports it, and retain old keys through the issuer's configured grace interval.

For a compromised key, stop issuance with that key, add its ID to `GATEWAY_IDENTITY_DENIED_KIDS`, and restart or replace all Gateway instances to apply the denial and purge their in-memory caches. Keep the denial in place while any instance can receive the compromised key. If deny-list rollout cannot complete safely, close ingress until it does.

Gateway validates the signature and claims offline with respect to session state. An unexpired token can be accepted for up to 315 seconds from issuance, subject to key trust. BILLY will check online session liveness through confidential introspection in Phase 06D and owns its local sessions and stream handling. Launch still omits refresh grants.

## Evidence

- PASS from Phase 06B.1 for Identity issuance, online session invalidation, and issuer key rotation.
- PASS for Phase 06C signed-token and JWKS fixture tests, including HTTP rejection before forwarding or admission. Existing HTTP regression tests cover mocked Usage admission, pagination, and streaming. The full Platform suite passed 451 tests.
- PASS for real Identity-issued tokens through Gateway on 2026-11-30 against disposable PostgreSQL 16.16. The opt-in standard PostgreSQL harness ran two genuine OIDC identities through Gateway context and protected resources, verified signed mock Orchestrator propagation and pagination, rejected ID tokens, tampered tokens and opaque tokens, ignored spoofed user and tenant headers, and confirmed production rejects the development authentication profile. Docker 29.9.3 was available with 851 MiB free host memory and readiness took 117 ms. The real-token profile disables Usage; separate mocked Gateway tests cover Usage admission.
- PASS for a fresh `pnpm audit --prod` with no known vulnerabilities; the lockfile also passed the supply-chain policy check.
