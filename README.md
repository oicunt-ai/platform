# OICUNT Platform

OICUNT Platform supplies identity, the public API boundary, and usage control for BILLY. It is a locally demonstrated application and has not been publicly deployed.

## Runtime architecture

| Service     | Responsibility                                                                                                                                   |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Identity    | Account registration, email verification, password recovery, OAuth 2.0/OIDC, PKCE, sessions, tenant provisioning and token issuance              |
| API Gateway | Validates user access tokens, enforces tenant context, exposes the public chat and catalog APIs, and forwards authorized requests to AI Platform |
| Usage       | Enforces daily admission and concurrent stream leases, consumes metering events, and maintains the authoritative usage ledger                    |

BILLY calls the Gateway through its server-side BFF. The Gateway calls AI Platform using signed internal service tokens. PostgreSQL stores identity and usage records. RabbitMQ carries durable completion usage events from AI Platform's Model Gateway outbox to Usage. Request admission occurs before inference; completed requests are attributed to the authenticated tenant and user.

Identity and Usage have separate database schemas and migration commands. Neither application startup nor the root launcher runs database migrations. Local services bind to loopback addresses. API details are in [architecture](docs/architecture.md), [identity](docs/identity-service.md), and the [usage contract](docs/contracts/usage.md).

## Security boundaries

Identity issues signed tokens. Gateway verifies issuer, audience, signature and claims against Identity JWKS. Internal requests use separately scoped signed service tokens. The Gateway derives tenant and user identity from verified credentials. Usage enforces admission and ledger deduplication; client-supplied tenant identifiers are not authoritative. The application has validation, rate limiting and safe error responses. Local readiness is evidence of dependency health, not a public production security assessment.

## Local development

Place this repository beside ai-platform and billy in one OICUNT directory. Install Node.js and pnpm, Docker Desktop, and the dependencies documented in [development](docs/development.md). Configure the ignored .env file from .env.example. Do not commit credentials.

```powershell
pnpm install --frozen-lockfile
pnpm build
pnpm type-check
pnpm lint
pnpm test
pnpm format:check
```

The launcher source is tracked at `billy/scripts/oicunt-dev.ps1`; copy it into the parent OICUNT directory before use. It starts the full local stack in dependency order and reuses PostgreSQL and RabbitMQ containers and their volumes. See the sibling BILLY [local startup guide](../../billy/docs/local-startup.md) for the exact Windows commands, environment configuration and explicit migration steps. Model registration is performed through AI Platform's signed Model Registry API, not by editing Platform database records.

## Status

The current source and production build have been checked locally. This repository also contains infrastructure templates and future-facing documentation; their presence does not mean those environments have been deployed. CI runs formatting, linting, type checking, tests and builds on pull requests. See [.github/workflows/ci.yml](.github/workflows/ci.yml).
