# OICUNT Identity access-token contract

**Phase 06B.1 configures this issuance profile. Exact emitted issuer, header and claims remain pending PostgreSQL/OIDC verification.** Applies to the Platform Gateway and the Better Auth OAuth Provider. [Identity architecture](../identity-service.md) · [Engine decision](../decisions/identity-authentication-engine.md) · [Runtime harness](../services/identity/README.md#validation-and-authorized-runtime-test).

## Token profile

| Field                          | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Transport                      | HTTPS `Authorization: Bearer` from an approved BFF. Reject malformed or oversized tokens.                                                                                                                                                                                                                                                                                                                                                                         |
| `iss`                          | Exact configured discovery issuer, illustrated by `https://accounts.oicunt.ai/api/auth`. Configure the pinned public mount and JWT issuer coherently. Never derive a trusted issuer or JWKS location from an incoming token.                                                                                                                                                                                                                                      |
| `aud`                          | For BILLY's `openid` flow, require exactly the Gateway resource and the pinned issuer's UserInfo audience as a two-member set. Illustrative values are `https://api.oicunt.ai` and `https://accounts.oicunt.ai/api/auth/oauth2/userinfo`. Require distinct strings and reject all other audiences. The documented Better Auth UserInfo audience replaces the Phase 06A singleton assumption. Any future flow with another audience set needs an explicit profile. |
| `azp` and `client_id`          | Require both to match each other and the provisioned BILLY client ID. `billy-web` is the logical registration name. Use the actual issued client ID in the verify configuration.                                                                                                                                                                                                                                                                                  |
| `sub`, `tenant_id`             | Require canonical UUID strings. `sub` is the immutable Better Auth account ID. `tenant_id` is the OICUNT personal tenant from authoritative persistence. Reject legacy aliases that introduce a second identity source.                                                                                                                                                                                                                                           |
| `product_id` and `permissions` | Require the configured product for the client and a well-formed allowlisted permission array. The first product is `billy`, with `ai:use` granted only from the entitlement lookup. Browser input, profile metadata and generic provider roles never contribute to this claim.                                                                                                                                                                                    |
| `scope`                        | Use a space-delimited OAuth scope string. Standard scopes such as `openid`, `profile` and `email` have no Gateway authorization effect. An arbitrary requested scope can never confer `ai:use`.                                                                                                                                                                                                                                                                   |
| `iat`, `exp`, `nbf`            | Require finite integer NumericDates, with `0 < exp - iat <= 300` seconds and at most 15 seconds of tolerance. Validate `nbf` if present and reject future `iat` beyond tolerance.                                                                                                                                                                                                                                                                                 |
| JOSE                           | Require `alg: RS256`, a bounded nonempty `kid`, and `typ: at+jwt`. Configure explicit RSA signing in the JWT plugin and Gateway resource policy. Reject ID tokens, session JWTs, opaque access tokens and refresh tokens. Reject sender-constrained tokens in this bearer-only profile. Ignore token-provided key locations.                                                                                                                                      |
| `sid`, `jti`                   | Require a bounded nonempty central `sid` for BILLY's session-backed grant and check its correspondence at the BFF. Verify the pinned issuance and introspection behavior. `jti` supports correlation with redaction and provides no replay prevention by itself.                                                                                                                                                                                                  |

Source and documentation review support the expected `at+jwt`, `azp`, `client_id` and resource audience behavior. Confirm exact issuer, algorithm, key, audiences, and all claim shapes with real tokens. [Tagged issuance code](https://raw.githubusercontent.com/better-auth/better-auth/v1.7.29/packages/oauth-provider/src/token.ts) · [Resources and token claims](https://better-auth.com/docs/plugins/oauth-provider/tokens) · [Resource verification](https://better-auth.com/docs/plugins/oauth-provider/resource-server).

Illustrative header and payload using invented identifiers. These are expected values, not captured tokens.

```json
{
  "alg": "RS256",
  "kid": "example-key-01",
  "typ": "at+jwt"
}
```

```json
{
  "iss": "https://accounts.oicunt.ai/api/auth",
  "aud": ["https://api.oicunt.ai", "https://accounts.oicunt.ai/api/auth/oauth2/userinfo"],
  "azp": "example-confidential-client",
  "client_id": "example-confidential-client",
  "sub": "17fdcb34-0802-4a87-8b00-b1b1dc0f0b01",
  "tenant_id": "8ba04350-a214-45b5-bc74-de1b90fbc601",
  "product_id": "billy",
  "permissions": ["ai:use"],
  "scope": "openid",
  "sid": "example-central-session",
  "iat": 1795996800,
  "exp": 1795997100
}
```

## Mapping and authorization

Use the existing `AuthenticateTokenUseCase` and `TokenVerifierPort`. A strict production adapter at Phase 06C should use maintained JOSE verification and environment-pinned issuer, HTTPS JWKS, audience set and client binding. The current adapter has compatible RSA, subject and tenant primitives, but does not enforce the full production profile. The development verifier fixtures stay separate.

Map `sub` and `tenant_id` to `IdentityContext.userId` and `tenantId`, and only the trusted allowlisted claim to `permissions`. Keep Gateway roles and API scopes empty for BILLY 1.0. A malformed/untrusted token is 401. A valid trusted token without the required API permission is 403. The issuer should normally deny issuance for an unentitled BILLY account. `GET /api/v1/context` offers a BFF-side confirmation without calling inference. Preserve the existing distinct signed HS256 context for Orchestrator and Usage. The public token stays at the Gateway.

Enforce per-client resource links, register clients privately, enable the authorization code grant only for launch, and disable the generic session-JWT endpoint, response header and arbitrary signing. Better Auth 1.7's own introspection and UserInfo checks have documented type limitations. The BFF validates the access JWT profile before introspecting it, and the Gateway independently enforces `at+jwt`. Introspection is a session-state check, with the access-token signature, purpose and claims checked separately. [JWT provider mode](https://better-auth.com/docs/plugins/jwt#oauth-provider-mode).

## Keys, revocation and outages

The service uses Better Auth's supported introspection handler and then requires a central `sid`, the configured BILLY client, and a current OICUNT entitlement that matches the signed product, tenant and permissions. A committed suspension or withdrawal must make online introspection inactive even if framework session cleanup is pending. Runtime verification is still required. The installed JWT plugin publishes RSA public key material with `alg` and `kid`. The Gateway should check signing use if the optional JWK `use` is present. Keys are selected by the pinned algorithm, trusted source and RSA key strength.

Use database-backed encrypted signing keys and an operator-approved rotation interval. Use a five-minute normal JWKS refresh and ten-minute hard last-known-good limit, with bounded coalesced refresh for unseen `kid`, timeouts, negative caching and a per-issuer cooldown. Recover an unknown key only from pinned JWKS; cold or stale caches fail closed. Validate key purpose, algorithm, uniqueness and RSA strength before replacing cached keys. Set a grace period of at least 16 minutes (longer if the issuer's ID or logout token dependencies require it), and verify actual generation timing, shared-store behavior, old-key overlap and retirement. The framework documents interval/grace rotation, with no demonstrated prepublication workflow. For compromise, stop issuance with the key, distribute emergency `kid` denial and purge verification caches. [JWT key rotation](https://better-auth.com/docs/plugins/jwt#key-rotation).

Omit `offline_access` and refresh grants for launch. OICUNT sign-out ends the central Accounts session, with authenticated BFF introspection expected to reject the linked JWT on subsequent work. BILLY local sign-out ends only its own server-managed session. Suspension and product revocation deny future issuance and terminate relevant central sessions through supported APIs. A previously issued JWT can pass direct Gateway verification through expiry plus tolerance, at most 315 seconds after issuance. Existing streams follow their separate cancellation limits. Immediate per-user Gateway revocation would require an online control and separate approval. [Introspection](https://better-auth.com/docs/plugins/oauth-provider/resource-server#introspection) · [Revocation and refresh](https://better-auth.com/docs/plugins/oauth-provider/tokens) · [OAuth security BCP](https://www.rfc-editor.org/rfc/rfc9700.html).
