# OICUNT Platform: Identity Service

Centralized identity provider for the OICUNT platform, built on the Better
Auth candidate stack. The service is not implemented yet; this package
currently contains only the workspace scaffold and pinned dependencies.

## Status

- Phase: 06B dependency preparation only.
- Better Auth core, OAuth Provider, JWT plugin, PostgreSQL adapter, HTTP
  endpoints, provisioning and Accounts pages are **not** wired.
- No database, migrations, environment secrets or running service.

## Dependencies

| Package                       | Version  | Purpose                              |
| ----------------------------- | -------- | ------------------------------------ |
| `better-auth`                 | `1.7.29` | Authentication engine and JWT plugin |
| `@better-auth/oauth-provider` | `1.7.29` | Official OIDC / OAuth provider       |

The PostgreSQL driver (`pg`) is intentionally deferred until persistence
work starts; the existing workspace version (`pg` 8.x) satisfies the
optional Better Auth peer range `^8.0.0`.

## Architecture

- [Identity service architecture](../../docs/identity-service.md)
- [Access-token contract](../../docs/contracts/identity-token-contract.md)
- [Engine decision](../../docs/decisions/identity-authentication-engine.md)
- [Better Auth proof of concept](../../docs/decisions/identity-better-auth-proof-of-concept.md)

## Local layout

```text
services/identity/
├── src/
│   └── index.ts       # Placeholder barrel (no auth logic yet)
├── package.json
└── tsconfig.json
```

Follows the hexagonal service conventions in
[`templates/service`](../../templates/service/README.md). Add `domain/`,
`application/`, `infrastructure/` and `interfaces/` when implementation
begins.
