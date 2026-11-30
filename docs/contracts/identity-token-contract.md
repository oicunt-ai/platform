# OICUNT Identity access-token contract

**Proposed in Phase 06A.** Applies to the production OICUNT Identity issuer and public Platform Gateway. [Architecture](../identity-service.md) · [Engine decision](../decisions/identity-authentication-engine.md).

## Token profile

| Field               | Rule                                                                                                                                                                                                                                                                                                                                           |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Transport           | HTTPS `Authorization: Bearer` from a product BFF. Reject missing, malformed or oversized tokens. Keep payload personal data to a minimum.                                                                                                                                                                                                      |
| `iss`               | Exact configured realm issuer, illustrated by `https://accounts.oicunt.ai/realms/oicunt`. Pin discovery/JWKS to the operator-configured origin. Separate realms, clients and keys by environment.                                                                                                                                              |
| `aud`               | Exact Gateway resource identifier, illustrated by `https://api.oicunt.ai`. Accept a string or a singleton string array containing that identifier. Remove default audience resolution and extra audience mappers on this client.                                                                                                               |
| `azp`               | Keycloak authorized party. Require the registered and enabled product client for this resource. Initial allowlist contains `billy-web`. Use `azp` as the pinned engine's contract. Require equality if a `client_id` claim is also emitted.                                                                                                    |
| `sub`               | Immutable realm-native OICUNT account UUID. Require a canonical UUID string.                                                                                                                                                                                                                                                                   |
| `tenant_id`         | Canonical UUID for the active personal tenant. Keycloak maps a server-managed, user-inaccessible attribute into access tokens only. Reject missing, malformed or conflicting legacy aliases.                                                                                                                                                   |
| `iat`, `exp`, `nbf` | Finite integer NumericDates. Require `iat` and `exp`, enforce `0 < exp - iat <= 300` seconds and reject future `iat` beyond tolerance. Validate `nbf` if present. Initial tolerance is at most 15 seconds with synchronized clocks.                                                                                                            |
| JOSE header         | Require `alg: RS256`, a nonempty bounded `kid` and `typ: at+jwt`. Enable Keycloak's access-token header option. Reject ID tokens, refresh tokens, opaque strings and session JWTs. Ignore token-supplied key locations and require an eligible trusted RSA signing key. Header selection does not certify full RFC 9068 payload compatibility. |
| `scope`             | Space-delimited OAuth scopes. Allowlist known values by issuer/client. Standard OIDC scopes such as `openid` grant no Gateway permissions. No legacy `scopes` array in this profile.                                                                                                                                                           |
| `resource_access`   | Accept only a well-formed `resource_access.oicunt-gateway.roles` list as a Gateway permission source. Map the single approved client role `ai:use`. No authorization from realm roles, generic roles or caller-provided permission claims.                                                                                                     |
| `jti`, `sid`        | Keep engine-generated IDs where emitted. `jti` is useful for targeted incident investigation subject to redaction. The authenticated OIDC session ID binds BFF sessions to back-channel logout. A JWT ID alone provides no replay protection.                                                                                                  |

Illustrative JWT header and payload with invented identifiers and timestamps.

```json
{
  "alg": "RS256",
  "kid": "example-signing-key-2026",
  "typ": "at+jwt"
}
```

```json
{
  "iss": "https://accounts.oicunt.ai/realms/oicunt",
  "aud": "https://api.oicunt.ai",
  "azp": "billy-web",
  "sub": "17fdcb34-0802-4a87-8b00-b1b1dc0f0b01",
  "tenant_id": "8ba04350-a214-45b5-bc74-de1b90fbc601",
  "iat": 1795996800,
  "exp": 1795997100,
  "scope": "openid",
  "resource_access": {
    "oicunt-gateway": { "roles": ["ai:use"] }
  }
}
```

## Mapping and authorization

Use `AuthenticateTokenUseCase` and its existing port. Replace or harden the production adapter using maintained JOSE verification. Exact issuer, HTTPS JWKS, audience, client and explicit clock skew are mandatory. The current verifier has compatible RSA and ID claim primitives but permissive token-type, claim and key-cache behavior. Treat the production profile separately from the local development issuer. Raw static verifier injection stays limited to tests and fixtures.

After verification, set `IdentityContext.userId = sub` and `tenantId = tenant_id`. Set `permissions` from the approved Gateway role mapping. Copy only explicitly supported API scopes into `scopes` (none needed initially) and set `roles = []`. The existing helper treats scopes, permissions and roles as alternatives, so arbitrary upstream role names must never be copied. A well-formed authorized client token without `ai:use` receives 403 on AI routes. A malformed or untrusted token receives 401. Gateway `GET /api/v1/context` can be used by BILLY server-side during sign-in to confirm the mapped account and entitlement without touching Orchestrator or inference. Enforce `ai:use` again on every AI route.

Restrict the client role scope and audience mapper to registered clients, turn Full Scope Allowed off, remove broad default role and audience mappers, and assign the role through approved provisioning. A scope request cannot create an assignment. Limit client grants to code and session-bound refresh. Disable service accounts for BILLY. Admin-only tenant attributes and permissions originate in provisioning. Preserve existing internal HS256 service credentials, separate audiences and signed request/tenant/user context. Gateway constructs those credentials after admission and authorization as applicable. It never forwards the public JWT to AI Platform or Usage.

## JWKS, outages and revocation

Cache validated keys atomically per issuer, with a proposed five-minute refresh cadence and ten-minute hard last-known-good age. A previously unseen `kid` can trigger one coalesced refresh even during normal freshness, subject to a short per-issuer cooldown and negative caching. Use bounded time, response size, key count and redirect policy. Fail closed for an unknown key, invalid set without a usable prior cache, exceeded hard age, or a cold cache when the issuer is unreachable. Prevent refresh storms and surface degraded readiness or alerting. Accept a still-valid known-key token within cache policy during a brief outage. Require signing key use, algorithm, unique `kid`, suitable RSA modulus and key-set integrity. [Keycloak realm administration](https://www.keycloak.org/docs/26.8.2/server_admin/).

For scheduled rotation, publish the new public key before promotion, observe it across Gateway replicas and retain the old public key until old tokens and configured verification caches have drained. A ten-minute cache plus the 315-second acceptance envelope implies a conservative 16-minute overlap after last issuance under the old key. Test staged key availability against the pinned image. For compromise, stop signing with the affected key, distribute an emergency `kid` deny rule and invalidate affected cached sets across replicas immediately, rotate, revoke sessions and investigate. Private signing material never leaves the issuer boundary except encrypted backup or an approved signing backend.

Local sign-out invalidates the BFF's session immediately once its revocation transaction commits. Central sign-out ends the IdP session and outstanding session-bound refresh per the configured policy. Suspension disables the Keycloak account and terminates its sessions, then reconciles the provisioning record. Loss of product access removes the role and terminates product sessions through the release procedure. Local verification does not consult session state. A previously signed token may start requests through expiry plus tolerance, at most 315 seconds after issuance under this policy. The suspension window is measured after issuance stops. Already admitted streams follow the separately bounded stream policy. Emergency key denial is for key compromise. If the operator requires immediate per-user Gateway revocation, evaluate session introspection or a replicated deny mechanism with explicit availability and latency tradeoffs. [Revocation](https://www.keycloak.org/securing-apps/oidc-layers) · [OAuth security BCP](https://www.rfc-editor.org/rfc/rfc9700.html) · [JWT access-token profile](https://www.rfc-editor.org/rfc/rfc9068.html).
